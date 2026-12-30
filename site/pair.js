// @ts-check
import { answerBatch, makeCancel, sendAnswer } from "./answer.js";
import { readLink } from "./batch.js";
import { decode, encode } from "./bytes.js";
import { TextError } from "./i18n.js";

// Pairs this phone with lata. The secret in lata's QR code proves that this is
// the phone in front of the Mac, and hides what it sends from hilo.
//
// The user reads "connect". The code says "pair", because the link, the answer
// and the keys do, and lata and hilo have to agree on those.

/** @import { DisconnectKey } from "./saved.js" */
/** @typedef {{ host: string, secret: string, pushKey: string }} Pairing */

const IV_BYTES = 12;
/** ES256, which every passkey on a phone can use. */
const ALGORITHM = -7;

/**
 * @param {string} text A whole link, or the part from the "#".
 * @returns {Pairing | null}
 */
export function readPairing(text) {
  const found = /#pair\/1\/([^/\s]+)\/([\w-]{43})\/([\w-]{87})$/.exec(
    text.trim(),
  );
  const [, host = "", secret = "", pushKey = ""] = found ?? [];
  // The same rule for the host as in other links.
  const isValid =
    found && !("kind" in readLink(`#2/${host}/${secret}/${secret}`));
  return isValid ? { host, secret, pushKey } : null;
}

/** @param {string} secret @param {"id" | "key" | "result"} purpose */
async function derive(secret, purpose) {
  const base = await crypto.subtle.importKey(
    "raw",
    decode(secret),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const info = new TextEncoder().encode(`lata pairing ${purpose}`);
  return crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info },
    base,
    256,
  );
}

/**
 * Must run right after a tap, or iOS doesn't ask the user. Returns null if they
 * don't allow it.
 *
 * A phone can have only one subscription. lata uses the same key when it pairs
 * the same phone again, so the one it has can stay, and still works if the user
 * stops halfway. Another key means that it has to go.
 *
 * @param {Pairing} pairing
 * @param {() => Promise<ServiceWorkerRegistration>} ready
 * @param {() => Promise<unknown>} onDrop Runs before the old one goes.
 */
export async function subscribe({ pushKey }, ready, onDrop) {
  if ((await Notification.requestPermission()) !== "granted") return null;
  const { pushManager } = await ready();
  const applicationServerKey = decode(pushKey);
  const existing = await pushManager.getSubscription();
  const existingKey = existing?.options?.applicationServerKey;
  if (existing && (!existingKey || encode(existingKey) !== pushKey)) {
    await onDrop();
    await existing.unsubscribe();
  }
  const { endpoint, keys } = (
    await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
  ).toJSON();
  return { endpoint, p256dh: keys?.p256dh, auth: keys?.auth };
}

/**
 * Asks lata to remove this phone. It works like cancelling a batch. Turning off
 * notifications isn't enough, because Apple goes on accepting them, so lata
 * would think that they arrive.
 *
 * @param {string} host
 * @param {DisconnectKey} key
 */
export const disconnect = async (host, { id, key }) =>
  answerBatch({ host, id, key }, await makeCancel({ key }), "cancelled");

/**
 * Turns off notifications. Returns whether they are off. That matters unless lata
 * proved that it removed the phone, because it sends nothing more then.
 *
 * @param {() => Promise<ServiceWorkerRegistration>} ready
 */
export async function unsubscribe(ready) {
  try {
    const { pushManager } = await ready();
    await (await pushManager.getSubscription())?.unsubscribe();
    return (await pushManager.getSubscription()) === null;
  } catch {
    return false;
  }
}

/** @param {Pairing} pairing */
export async function createPasskey({ host }) {
  const made = /** @type {PublicKeyCredential} */ (
    await navigator.credentials.create({
      publicKey: {
        // lata trusts the secret, not a signature made here.
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { id: location.hostname, name: "lata" },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: host,
          displayName: host,
        },
        pubKeyCredParams: [{ type: "public-key", alg: ALGORITHM }],
        authenticatorSelection: {
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
        attestation: "none",
      },
    })
  );
  const { response } = made;
  const publicKey = /** @type {AuthenticatorAttestationResponse} */ (
    response
  ).getPublicKey();
  if (!publicKey) throw new TextError("pair.badPasskey");
  return { id: encode(made.rawId), public_key: encode(publicKey) };
}

/**
 * lata's test notification has the same, to say which connection it is for.
 *
 * @param {Pick<Pairing, "secret">} pairing
 */
export const pairingId = async ({ secret }) =>
  encode(await derive(secret, "id"));

/**
 * @param {Pairing} pairing
 * @param {object} phone The subscription and the passkey.
 * @param {Parameters<typeof sendAnswer>[3]} [options] For tests.
 */
export async function sendPairing({ host, secret }, phone, options) {
  const key = await crypto.subtle.importKey(
    "raw",
    await derive(secret, "key"),
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(phone)),
  );
  const sealed = encode(new Uint8Array([...iv, ...new Uint8Array(encrypted)]));
  const id = await pairingId({ secret });
  /** @type {import("./answer.js").Expected} */
  const expected = { result: "paired", key: await derive(secret, "result") };
  return sendAnswer(
    { host, id },
    { action: "pair", sealed },
    expected,
    options,
  );
}

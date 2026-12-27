import { decode, encode, readBytes } from "./bytes.js";

// Sends what the user chose to lata, through hilo. hilo can lose it, but can't
// make one up: approving takes the user's passkey, and cancelling the batch's
// key.

/** @import { Approval } from "./batch.js" */

/** @typedef {{ result: "approved" | "cancelled" | "paired", key: BufferSource }} Expected The result that means success, and the key of lata's proof. */

/** Longer than hilo waits for lata. */
const TIMEOUT_MS = 40_000;

/**
 * "try_again" means that lata certainly didn't act on it, and "unknown" that it
 * may have.
 *
 * @typedef {{ kind: "done", count: number } | { kind: "gone" | "refused" | "try_again" | "unknown" }} Outcome
 */

/**
 * @param {{ host: string, id: string }} to
 * @param {object} body
 * @param {{ fetch?: typeof globalThis.fetch, timeoutMs?: number, path?: string }} options
 */
export const post = (
  { host, id },
  body,
  { fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS, path = "" },
) =>
  fetch(`https://${host}/approval/${id}${path}`, {
    method: "POST",
    // Another type would make the browser ask hilo first.
    headers: { "content-type": "text/plain" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(timeoutMs),
  });

/** Far more than any of lata's replies here. */
const MAX_REPLY_BYTES = 16 * 1024;

/** @param {Response} response @returns {Promise<any>} */
export const readReply = async (response) =>
  JSON.parse(
    new TextDecoder().decode(await readBytes(response, MAX_REPLY_BYTES)),
  );

/**
 * @param {{ host: string, id: string }} to
 * @param {object} answer
 * @param {Expected} expected
 * @param {{ onSend?: () => void, fetch?: typeof fetch, timeoutMs?: number }} [options] `onSend` runs just before it goes out, and can throw to stop it. The rest is for tests.
 * @returns {Promise<Outcome>}
 */
export async function sendAnswer(to, answer, expected, options = {}) {
  options.onSend?.();
  try {
    const response = await post(to, answer, options);
    if (response.status === 404) return { kind: "gone" };
    if (response.status === 403) return { kind: "refused" };
    if (response.status === 503) return { kind: "try_again" };
    if (response.status !== 200) return { kind: "unknown" };
    const { count, proof } = await readReply(response);
    // hilo could make up the rest, or change the count.
    const isProved = await hasProof(expected, count, proof);
    return isProved ? { kind: "done", count: count ?? 0 } : { kind: "unknown" };
  } catch {
    // Sending it again is safe, because lata takes only the first.
    return { kind: "unknown" };
  }
}

/** @param {BufferSource} key @param {"sign" | "verify"} use */
const importHmac = (key, use) =>
  crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    [use],
  );

/** @param {string} key @param {string} purpose */
export const hmac = async (key, purpose) =>
  crypto.subtle.sign(
    "HMAC",
    await importHmac(decode(key), "sign"),
    new TextEncoder().encode(purpose),
  );

/** @param {Expected} expected @param {unknown} count @param {unknown} proof */
const hasProof = ({ result, key }, count, proof) =>
  isSigned(key, result === "paired" ? result : `${result} ${count}`, proof);

/**
 * @param {BufferSource} key
 * @param {string} text
 * @param {unknown} proof
 */
export async function isSigned(key, text, proof) {
  if (typeof proof !== "string") return false;
  return crypto.subtle.verify(
    "HMAC",
    await importHmac(key, "verify"),
    decode(proof),
    new TextEncoder().encode(text),
  );
}

/**
 * Sends an answer about a batch. Only lata and this page have what proves the
 * result.
 *
 * @param {{ host: string, id: string, key: string }} batch
 * @param {object} answer
 * @param {"approved" | "cancelled"} result
 * @param {() => void} [onSend]
 */
export const answerBatch = async (batch, answer, result, onSend) =>
  sendAnswer(
    batch,
    answer,
    { result, key: await hmac(batch.key, "result") },
    { onSend },
  );

/**
 * Asks for the user's passkey. It signs the batch's ID, which is the hash of
 * what this page showed.
 *
 * @param {Approval} approval
 * @param {AbortSignal} signal Closes the request, if the batch is withdrawn.
 */
export async function signApproval({ id, credential }, signal) {
  const made = /** @type {PublicKeyCredential} */ (
    await navigator.credentials.get({
      signal,
      publicKey: {
        challenge: decode(id),
        rpId: location.hostname,
        allowCredentials: [{ type: "public-key", id: decode(credential) }],
        userVerification: "required",
      },
    })
  );
  const response = /** @type {AuthenticatorAssertionResponse} */ (
    made.response
  );
  return {
    action: "approve",
    credential: encode(made.rawId),
    client_data: encode(response.clientDataJSON),
    authenticator_data: encode(response.authenticatorData),
    signature: encode(response.signature),
  };
}

/**
 * Tells lata that the user saw how many more texts approving allows. Without
 * it, lata allows only the ones in the batch.
 *
 * @param {{ key: string }} approval @param {number} alsoAllows
 */
export const proveTold = async ({ key }, alsoAllows) =>
  encode(
    await hmac(encode(await hmac(key, "result")), `also allows ${alsoAllows}`),
  );

/** @param {{ key: string }} approval */
export const makeCancel = async ({ key }) => ({
  action: "cancel",
  proof: encode(await hmac(key, "cancel")),
});

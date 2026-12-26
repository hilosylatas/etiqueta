import { decode, encode } from "./bytes.js";

// Gets the texts that are waiting from the user's hilo, and opens them. hilo
// isn't trusted: the link from lata says what the encrypted batch must hash to,
// and holds the key.

/**
 * @typedef {{ name: string | null, handle: string }} Person Null if the user's contacts don't have them.
 * @typedef {{ kind: "group", members: Person[], last_used: string | null, title: string | null }} Group
 * @typedef {({ kind: "person" } & Person) | Group | { kind: "missing_group" }} Recipient
 * @typedef {{ to: Recipient, text: string }} Text
 * @typedef {{ format: string, host: string, id: string, key: string }} Link
 * @typedef {{ host: string, id: string, key: string, credential: string }} Approval What it takes to answer here, with the passkey that lata expects.
 * @typedef {{ expiresAt: Date, texts: Text[] }} Content
 * @typedef {{ kind: "batch", host: string } & Content & ({ code: string } | { approval: Approval })} Batch With a code, the user answers in Messages instead.
 * @typedef {{ kind: "gone" | "try_again" | "warning" | "update" | "bad_link" }} Problem
 */

/**
 * The versions of the link and the batch that this page can open. lata texts
 * the first to the user, and sends the second to the app on a paired phone.
 */
const FORMATS = ["1", "2"];
/** The same rule as lata's, so that nothing but a hostname fits. */
const HOST = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
/** 32 bytes as base64url. */
const BYTES_32 = /^[\w-]{43}$/;
const IV_BYTES = 12;
/** The most that lata answers with. */
const MAX_BYTES = 16 * 1024 * 1024;
/** Longer than hilo allows for a delivery, which is 60 seconds. */
const TIMEOUT_MS = 90_000;

/** hilo sent something other than what lata sealed. */
class Mismatch extends Error {}

/**
 * @param {string} hash
 * @returns {Link | Problem}
 */
export function readLink(hash) {
  // First, because another version may look different after this.
  const version = /^#(\d+)\//.exec(hash)?.[1];
  if (version === undefined) return { kind: "bad_link" };
  if (!FORMATS.includes(version)) return { kind: "update" };
  const [, host = "", id = "", key = "", ...rest] = hash.split("/");
  const isValid =
    HOST.test(host) &&
    BYTES_32.test(id) &&
    BYTES_32.test(key) &&
    rest.length === 0;
  return isValid ? { format: version, host, id, key } : { kind: "bad_link" };
}

/**
 * @param {string} hash The part of the address from the "#".
 * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [options] For tests.
 * @returns {Promise<Batch | Problem>}
 */
export async function openBatch(hash, options = {}) {
  const { fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS } = options;
  const link = readLink(hash);
  if ("kind" in link) return link;
  /** @type {Uint8Array<ArrayBuffer>} */
  let sealed;
  try {
    const response = await fetch(`https://${link.host}/approval/${link.id}`, {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Only this means that it is gone. The rest can pass.
    if (response.status === 404) return { kind: "gone" };
    if (response.status !== 200) return { kind: "try_again" };
    sealed = await readBytes(response);
  } catch (error) {
    return { kind: error instanceof Mismatch ? "warning" : "try_again" };
  }
  try {
    return { kind: "batch", host: link.host, ...(await unseal(sealed, link)) };
  } catch {
    return { kind: "warning" };
  }
}

/**
 * @param {Response} response
 * @returns {Promise<Uint8Array<ArrayBuffer>>}
 */
async function readBytes(response) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > MAX_BYTES) {
      reader.cancel().catch(() => {});
      throw new Mismatch();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * @param {Uint8Array<ArrayBuffer>} sealed The IV, then the encrypted content and its tag.
 * @param {Link} link
 */
async function unseal(sealed, link) {
  const { format, host, id, key } = link;
  const digest = await crypto.subtle.digest("SHA-256", sealed);
  if (encode(new Uint8Array(digest)) !== id) throw new Mismatch();
  const imported = await crypto.subtle.importKey(
    "raw",
    decode(key),
    "AES-GCM",
    false,
    ["decrypt"],
  );
  const opened = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: sealed.subarray(0, IV_BYTES) },
    imported,
    sealed.subarray(IV_BYTES),
  );
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const content = JSON.parse(decoder.decode(opened));
  const { expiresAt, texts } = readContent(content);
  if (format === "1") return { code: readCode(content), expiresAt, texts };
  const credential = readCredential(content);
  return { approval: { host, id, key, credential }, expiresAt, texts };
}

/** @param {any} content */
function readCode({ code }) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) throw new Mismatch();
  return code;
}

/** @param {any} content */
function readCredential({ credential }) {
  const isValid =
    typeof credential === "string" && /^[\w-]{1,1400}$/.test(credential);
  if (!isValid) throw new Mismatch();
  return credential;
}

/**
 * Refuses anything unexpected, so that the user never approves something that
 * the page left out.
 *
 * @param {any} content
 * @returns {Content}
 */
function readContent(content) {
  const { expires_at, texts } = content;
  const expiresAt = new Date(expires_at);
  const isValid =
    typeof expires_at === "string" &&
    !Number.isNaN(expiresAt.getTime()) &&
    Array.isArray(texts) &&
    texts.length > 0 &&
    texts.every(
      (item) => typeof item?.text === "string" && isRecipient(item.to),
    );
  if (!isValid) throw new Mismatch();
  return {
    expiresAt,
    texts: texts.map(({ to, text }) => ({ to, text })),
  };
}

/** @param {any} value */
const isTextOrNull = (value) => value === null || typeof value === "string";

/** @param {any} value */
const isPerson = (value) =>
  isTextOrNull(value?.name) && typeof value.handle === "string";

/** @param {any} to */
function isRecipient(to) {
  if (to?.kind === "person") return isPerson(to);
  if (to?.kind === "missing_group") return true;
  return (
    to?.kind === "group" &&
    Array.isArray(to.members) &&
    to.members.every(isPerson) &&
    isTextOrNull(to.last_used) &&
    isTextOrNull(to.title)
  );
}

// @ts-check
import { decode, encode, readBytes, TooLong } from "./bytes.js";

// Gets what is waiting from the user's hilo, and opens it: a batch of texts, or a
// sender that an agent asked to allow. hilo isn't trusted: the link from lata says
// what the encrypted content must hash to, and holds the key.

/**
 * @typedef {{ name: string | null, handle: string }} Person Null if the user's contacts don't have them.
 * @typedef {{ kind: "group", members: Person[], last_used: string | null, title: string | null }} Group
 * @typedef {({ kind: "person" } & Person) | Group | { kind: "missing_group" }} Recipient
 * @typedef {{ to: Recipient, text: string }} Text
 * @typedef {{ host: string, id: string, key: string, isSender: boolean }} Link
 * @typedef {{ host: string, id: string, key: string, credential: string }} Approval What it takes to answer here, with the passkey that lata expects.
 * @typedef {{ expiresAt: Date, texts: Text[], alsoAllows: number | null, offersAllow: boolean, language: string | null }} Content How many more texts approving allows, or null if only these. Whether the user can choose to allow the recipient from now on. And the language that lata uses, or null if it is too old to say.
 * @typedef {{ kind: "batch", host: string } & Content & { approval: Approval }} Batch
 * @typedef {{ direct: number, groups: number, lastAt: Date | null }} History How many texts someone sent the user, and to groups that the user is in.
 * @typedef {{ expiresAt: Date, sender: string, history: History, language: string | null }} SenderContent
 * @typedef {{ kind: "sender", host: string } & SenderContent & { approval: Approval }} SenderRequest
 * @typedef {{ kind: "gone" | "try_again" | "warning" | "update" | "bad_link" }} Problem
 */

/** The versions of the link that this page can open. */
const BATCH_FORMAT = "2";
const SENDER_FORMAT = "3";
/**
 * The same rules as lata's: a phone number, a plain email or a short code. So
 * nothing else can appear where the user looks for who it is.
 */
const SENDER =
  /^(?:\+[1-9]\d{6,14}|[a-z0-9._%+'-]{1,64}@[a-z0-9.-]{1,190}|\d{3,6})$/;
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
  const isSender = version === SENDER_FORMAT;
  if (!isSender && version !== BATCH_FORMAT) return { kind: "update" };
  const [, host = "", id = "", key = "", ...rest] = hash.split("/");
  const isValid =
    HOST.test(host) &&
    BYTES_32.test(id) &&
    BYTES_32.test(key) &&
    rest.length === 0;
  return isValid ? { host, id, key, isSender } : { kind: "bad_link" };
}

/**
 * @param {string} hash The part of the address from the "#".
 * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [options] For tests.
 * @returns {Promise<Batch | SenderRequest | Problem>}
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
    sealed = await readBytes(response, MAX_BYTES);
  } catch (error) {
    return { kind: error instanceof TooLong ? "warning" : "try_again" };
  }
  try {
    const { host } = link;
    const { content, approval } = await unseal(sealed, link);
    return link.isSender
      ? { kind: "sender", host, approval, ...readSender(content) }
      : { kind: "batch", host, approval, ...readContent(content) };
  } catch {
    return { kind: "warning" };
  }
}

/**
 * @param {Uint8Array<ArrayBuffer>} sealed The IV, then the encrypted content and its tag.
 * @param {Link} link
 */
async function unseal(sealed, link) {
  const { host, id, key } = link;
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
  const credential = readCredential(content);
  return { content, approval: { host, id, key, credential } };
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
  const { expires_at, texts, also_allows, offers_allow, language } = content;
  const expiresAt = new Date(expires_at);
  const isValid =
    typeof expires_at === "string" &&
    !Number.isNaN(expiresAt.getTime()) &&
    Array.isArray(texts) &&
    texts.length > 0 &&
    texts.every(
      (item) => typeof item?.text === "string" && isRecipient(item.to),
    ) &&
    // lata leaves it out if approving allows only these texts.
    (also_allows === undefined || isAllowance(also_allows)) &&
    (offers_allow === undefined || isOffer(content)) &&
    isLanguage(language);
  if (!isValid) throw new Mismatch();
  return {
    expiresAt,
    texts: texts.map(({ to, text }) => ({ to, text })),
    alsoAllows: also_allows ?? null,
    offersAllow: offers_allow ?? false,
    language: language ?? null,
  };
}

/** An older lata leaves it out. @param {any} value */
const isLanguage = (value) => value === undefined || typeof value === "string";

/** @param {any} value */
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/** @param {any} value */
const isDate = (value) =>
  typeof value === "string" && !Number.isNaN(new Date(value).getTime());

/**
 * As strict as for a batch.
 *
 * @param {any} content
 * @returns {SenderContent}
 */
function readSender({ kind, expires_at, sender, texts, language }) {
  const isValid =
    kind === "sender" &&
    isDate(expires_at) &&
    typeof sender === "string" &&
    SENDER.test(sender) &&
    isCount(texts?.direct) &&
    isCount(texts.groups) &&
    (texts.last_at === null || isDate(texts.last_at)) &&
    isLanguage(language);
  if (!isValid) throw new Mismatch();
  const { direct, groups, last_at } = texts;
  const lastAt = last_at === null ? null : new Date(last_at);
  return {
    expiresAt: new Date(expires_at),
    sender,
    history: { direct, groups, lastAt },
    language: language ?? null,
  };
}

/** At most lata's highest hourly limit. @param {any} value */
const isAllowance = (value) =>
  Number.isInteger(value) && value >= 1 && value <= 1000;

/**
 * Only for one recipient, and never together with allowing more texts, because
 * the two are easy to confuse.
 *
 * @param {any} content
 */
const isOffer = ({ texts, also_allows, offers_allow }) =>
  offers_allow === true &&
  also_allows === undefined &&
  texts.length === 1 &&
  texts[0].to.kind !== "missing_group";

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

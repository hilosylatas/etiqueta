// @ts-check
import { readLink } from "./batch.js";

/** @import { Texts } from "./i18n.js" */
/** @import { Account, Code, Details } from "./saved.js" */

/** The versions of the notification, which are also those of its link. */
const BATCH_VERSION = 2;
const SENDER_VERSION = 3;

/** What lata uses. An older one doesn't say. @param {any} message */
export const languageOf = (message) =>
  typeof message?.language === "string" ? message.language : null;

/** Far more than lata sends. */
const MAX_LENGTH = 300;
const MAX_ADDRESSES = 20;

const TOKEN = /^[\w-]{43}$/;

/** @param {any} account @returns {account is Account} */
function isAccount(account) {
  const { name, addresses } = account ?? {};
  const isText = (/** @type {unknown} */ value) =>
    typeof value === "string" && value !== "" && value.length <= MAX_LENGTH;
  return (
    (name === null || isText(name)) &&
    Array.isArray(addresses) &&
    addresses.length <= MAX_ADDRESSES &&
    addresses.every(isText) &&
    (name !== null || addresses.length > 0)
  );
}

/**
 * What a test brings for the settings. Null if it brings nothing, such as from
 * an older lata. What makes no sense is left out, as if lata hadn't said it.
 *
 * @param {any} message
 * @returns {Details | null}
 */
export function detailsOf(message) {
  if (message?.test !== true || !Number.isInteger(message.at)) return null;
  const { host, at, connected_at, account } = message;
  if (typeof host !== "string") return null;
  const { id, key } = message.disconnect ?? {};
  const hasKey = [id, key].every(
    (each) => typeof each === "string" && TOKEN.test(each),
  );
  return {
    host,
    at,
    ...(Number.isInteger(connected_at) ? { connectedAt: connected_at } : {}),
    // Null means that the user no longer has one.
    ...(account === null ? { account } : {}),
    ...(isAccount(account)
      ? { account: { name: account.name, addresses: account.addresses } }
      : {}),
    ...(hasKey ? { disconnectKey: { id, key } } : {}),
  };
}

/**
 * The code that the user types on the Mac, to show that this is their phone.
 *
 * @param {any} message
 * @returns {Code | null}
 */
export function codeOf(message) {
  const { code, pairing, passkey } = message ?? {};
  const isValid =
    [code, pairing, passkey?.id, passkey?.public_key].every(
      (each) => typeof each === "string",
    ) &&
    /^\d{6}$/.test(code) &&
    TOKEN.test(pairing);
  if (!isValid) return null;
  const { id, public_key } = passkey;
  return { code, pairing, passkey: { id, public_key } };
}

/**
 * The pairing that is over, because lata stopped waiting for this phone's code or
 * connected another phone, and whether it was the second. With `connection`, that
 * is over too. Null if the message is about something else.
 *
 * @param {any} message
 * @returns {{ pairing: string, isReplaced: boolean, connection: string | null } | null}
 */
export function stoppedOf(message) {
  const { stopped, pairing, another, connection } = message ?? {};
  const isValid =
    stopped === true && typeof pairing === "string" && TOKEN.test(pairing);
  if (!isValid) return null;
  const isKnown = typeof connection === "string" && TOKEN.test(connection);
  return {
    pairing,
    isReplaced: another === true,
    connection: isKnown ? connection : null,
  };
}

/**
 * What to show for a notification from lata, and the link to keep. It must
 * always be something: iOS stops notifications from an app that shows nothing.
 *
 * @param {any} message
 * @param {Texts} texts
 * @returns {{ title: string, body: string, link: { hash: string, at: number } | null, host: string | null, isTest: boolean }} `host` is where lata says the phone is paired.
 */
export function readNotification(message, { t }) {
  if (message?.test === true) {
    return {
      title: t("notification.testTitle"),
      body: t("notification.testBody"),
      link: null,
      host: typeof message.host === "string" ? message.host : null,
      isTest: true,
    };
  }
  if (codeOf(message)) {
    return {
      title: t("notification.codeTitle"),
      // Not the code, because others may see the screen.
      body: t("notification.codeBody"),
      link: null,
      host: null,
      isTest: false,
    };
  }
  const stopped = stoppedOf(message);
  if (stopped) {
    const { isReplaced } = stopped;
    return {
      title: isReplaced
        ? t("notification.anotherTitle")
        : t("notification.stoppedTitle"),
      body: isReplaced
        ? t("notification.anotherBody")
        : t("notification.stoppedBody"),
      link: null,
      host: null,
      isTest: false,
    };
  }
  const { v, at, host, id, key, count } = message ?? {};
  const hash = `#${v}/${host}/${id}/${key}`;
  const isSender = v === SENDER_VERSION;
  const isValid =
    (isSender || (v === BATCH_VERSION && Number.isInteger(count))) &&
    !("kind" in readLink(hash)) &&
    Number.isInteger(at);
  if (!isValid) {
    return {
      title: t("notification.unreadableTitle"),
      body: t("notification.unreadableBody"),
      link: null,
      host: null,
      isTest: false,
    };
  }
  if (isSender) {
    return {
      title: t("notification.senderTitle"),
      // Not who, because others may see the screen.
      body: t("notification.senderBody"),
      link: { hash, at },
      host,
      isTest: false,
    };
  }
  return {
    title: t("notification.batchTitle", { count }),
    body: t("notification.batchBody"),
    link: { hash, at },
    host,
    isTest: false,
  };
}

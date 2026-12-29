// @ts-check
import { readLink } from "./batch.js";

/** @import { Texts } from "./i18n.js" */

/** The versions of the notification, which are also those of its link. */
const BATCH_VERSION = 2;
const SENDER_VERSION = 3;

/** What lata uses. An older one doesn't say. @param {any} message */
export const languageOf = (message) =>
  typeof message?.language === "string" ? message.language : null;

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

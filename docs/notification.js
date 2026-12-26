import { readLink } from "./batch.js";

/** The version of the notification, which is also that of its link. */
const VERSION = 2;

/**
 * What to show for a notification from lata, and the link to keep. It must
 * always be something: iOS stops notifications from an app that shows nothing.
 *
 * @param {any} message
 * @returns {{ title: string, body: string, link: { hash: string, at: number } | null, host: string | null, isTest: boolean }} `host` is where lata says the phone is paired.
 */
export function readNotification(message) {
  if (message?.test === true) {
    return {
      title: "Notifications work",
      body: "You'll get one when an agent wants to send something.",
      link: null,
      host: typeof message.host === "string" ? message.host : null,
      isTest: true,
    };
  }
  const { v, at, host, id, key, count } = message ?? {};
  const hash = `#${VERSION}/${host}/${id}/${key}`;
  const isValid =
    v === VERSION &&
    !("kind" in readLink(hash)) &&
    Number.isInteger(count) &&
    Number.isInteger(at);
  if (!isValid) {
    return {
      title: "Something is waiting for approval",
      body: "This app can't open it. Check it on your Mac.",
      link: null,
      host: null,
      isTest: false,
    };
  }
  return {
    title: count === 1 ? "1 text to approve" : `${count} texts to approve`,
    body: "An agent wants to send this from your Mac.",
    link: { hash, at },
    host,
    isTest: false,
  };
}

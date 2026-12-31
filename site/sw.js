// @ts-check
import { createTexts } from "./i18n.js";
import {
  codeOf,
  detailsOf,
  languageOf,
  readNotification,
} from "./notification.js";
import {
  confirmHost,
  putCodeFirst,
  saveCode,
  saveDetails,
  saveLanguage,
  saveLink,
  saveTest,
} from "./saved.js";

// Shows lata's notifications, also while the app is closed.

const worker = /** @type {any} */ (self);

const CODE_TAG = "code";

worker.addEventListener("install", () => worker.skipWaiting());
worker.addEventListener("activate", (/** @type {any} */ event) =>
  event.waitUntil(worker.clients.claim()),
);

/** @param {any} data */
function parse(data) {
  try {
    return data.json();
  } catch {
    return null;
  }
}

/**
 * @param {ReturnType<typeof readNotification>} notification
 * @param {any} message
 */
async function save({ link, host, isTest }, message) {
  const language = languageOf(message);
  const details = detailsOf(message);
  // First, because it clears what an earlier pairing left.
  const id = details?.disconnectKey?.id;
  const isNew =
    host !== null &&
    id !== undefined &&
    (await confirmHost(host, id, details?.connectedAt).catch(() => false));
  if (link) await saveLink(link.hash, link.at);
  // It matters less than the rest.
  if (language) await saveLanguage(language).catch(() => {});
  if (details) await saveDetails(details).catch(() => {});
  if (isTest) await saveTest();
  const code = codeOf(message);
  const isCode = code !== null && (await saveCode(code));
  if (!isNew && !isTest && !isCode) return;
  // The app may be open, and still say that it is waiting for this.
  const open = await worker.clients.matchAll({ type: "window" });
  for (const client of open) client.postMessage("arrived");
}

/** @param {any} message */
async function receive(message) {
  const language = languageOf(message);
  // Not the saved one, because nothing may delay the notification.
  const texts = createTexts([language ?? "", ...navigator.languages]);
  const notification = readNotification(message, texts);
  const { title, body } = notification;
  await Promise.allSettled([
    save(notification, message),
    worker.registration.showNotification(title, {
      body,
      lang: texts.language,
      // Only one batch waits at a time, so a new one takes the old one's place.
      // A code must not, because the batch goes on waiting.
      tag: codeOf(message) ? CODE_TAG : "approval",
      renotify: true,
      icon: "icon-192.png",
    }),
  ]);
}

worker.addEventListener("push", (/** @type {any} */ event) =>
  event.waitUntil(receive(parse(event.data))),
);

/**
 * The app shows the latest batch by itself, because iOS doesn't always open the
 * address that it is given here.
 */
async function openApp(/** @type {boolean} */ isCode) {
  // Whatever the app shows, or would show first.
  if (isCode) await putCodeFirst(true).catch(() => {});
  const [open] = await worker.clients.matchAll({ type: "window" });
  if (!open) return worker.clients.openWindow("./");
  open.postMessage(isCode ? "code" : "opened");
  return open.focus();
}

worker.addEventListener("notificationclick", (/** @type {any} */ event) => {
  event.notification.close();
  event.waitUntil(openApp(event.notification.tag === CODE_TAG));
});

import { readNotification } from "./notification.js";
import { confirmHost, saveLink, saveTest } from "./saved.js";

// Shows lata's notifications, also while the app is closed.

const worker = /** @type {any} */ (self);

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
 */
async function save({ link, host, isTest }) {
  // First, because it clears what an earlier pairing left.
  const isNew = host !== null && (await confirmHost(host).catch(() => false));
  if (link) await saveLink(link.hash, link.at);
  if (isTest) await saveTest();
  if (!isNew && !isTest) return;
  // The app may be open, and still say that it is waiting for this.
  const open = await worker.clients.matchAll({ type: "window" });
  for (const client of open) client.postMessage("arrived");
}

worker.addEventListener("push", (/** @type {any} */ event) => {
  const notification = readNotification(parse(event.data));
  const { title, body } = notification;
  event.waitUntil(
    Promise.allSettled([
      save(notification),
      // Only one batch waits at a time, so a new one takes the old one's place.
      worker.registration.showNotification(title, {
        body,
        tag: "approval",
        renotify: true,
        icon: "icon-192.png",
      }),
    ]),
  );
});

/**
 * The app shows the latest batch by itself, because iOS doesn't always open the
 * address that it is given here.
 */
async function openApp() {
  const [open] = await worker.clients.matchAll({ type: "window" });
  if (!open) return worker.clients.openWindow("./");
  open.postMessage("opened");
  return open.focus();
}

worker.addEventListener("notificationclick", (/** @type {any} */ event) => {
  event.notification.close();
  event.waitUntil(openApp());
});

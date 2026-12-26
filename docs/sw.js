import { readNotification } from "./notification.js";
import { confirmHost, saveLink } from "./saved.js";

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
 * @param {{ hash: string, at: number } | null} link
 * @param {string | null} host
 */
async function save(link, host) {
  // First, because it clears what an earlier pairing left.
  const isNew = host !== null && (await confirmHost(host).catch(() => false));
  if (link) await saveLink(link.hash, link.at);
  if (!isNew) return;
  // The app may be open, and still say that it doesn't know.
  const open = await worker.clients.matchAll({ type: "window" });
  for (const client of open) client.postMessage("paired");
}

worker.addEventListener("push", (/** @type {any} */ event) => {
  const { title, body, link, host } = readNotification(parse(event.data));
  event.waitUntil(
    Promise.allSettled([
      save(link, host),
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

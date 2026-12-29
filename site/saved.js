// @ts-check
// What the app on a paired phone keeps: the latest batch it was notified about,
// so that it can show it however the app is opened, which hilo it is paired
// through, and the language. A page in a browser keeps nothing.

/**
 * @template T
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest<T> | void} use
 * @returns {Promise<T | undefined>}
 */
function withStore(mode, use) {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("etiqueta", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("saved");
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const db = opening.result;
      const change = db.transaction("saved", mode);
      const request = use(change.objectStore("saved"));
      change.oncomplete = () => {
        db.close();
        resolve(request?.result);
      };
      change.onabort = () => {
        db.close();
        reject(change.error);
      };
    };
  });
}

/**
 * `at` is when lata sent it, and `savedAt` when it arrived. Once the link is
 * forgotten, the rest stays, so that an older one can't take its place.
 *
 * @typedef {{ hash: string | null, at: number, savedAt: number }} Saved
 */

/** lata's requests expire after a day, so an older link leads nowhere. */
const KEEP_MS = 25 * 60 * 60 * 1000;

/** @returns {Promise<string | null>} The part of a link from the "#". */
export async function latestLink() {
  /** @type {Saved | undefined} */
  const saved = await withStore("readonly", (store) => store.get("link"));
  const isRecent = saved && Date.now() - saved.savedAt < KEEP_MS;
  return isRecent ? saved.hash : null;
}

/**
 * Keeps a link, unless a later one is here already. Notifications can arrive
 * out of order.
 *
 * @param {string} hash
 * @param {number} at
 */
export const saveLink = (hash, at) =>
  withStore("readwrite", (store) => {
    const saved = store.get("link");
    saved.onsuccess = () => {
      if (saved.result?.at > at) return;
      store.put({ hash, at, savedAt: Date.now() }, "link");
    };
  });

/**
 * Forgets a link, unless a newer one has arrived.
 *
 * @param {string} hash
 */
export const forgetLink = (hash) =>
  withStore("readwrite", (store) => {
    const saved = store.get("link");
    saved.onsuccess = () => {
      if (saved.result?.hash !== hash) return;
      store.put({ ...saved.result, hash: null }, "link");
    };
  });

/** @returns {Promise<string | undefined>} */
export const pairedHost = () =>
  withStore("readonly", (store) => store.get("host"));

/**
 * The user's Mac may have accepted this pairing without the phone hearing of
 * it. An earlier pairing still counts until this one is confirmed.
 *
 * @returns {Promise<string | undefined>}
 */
export const unconfirmedHost = () =>
  withStore("readonly", (store) => store.get("unconfirmed"));

/** @param {string} host */
export const saveUnconfirmedHost = (host) =>
  withStore("readwrite", (store) => store.put(host, "unconfirmed"));

export const forgetUnconfirmedHost = () =>
  withStore("readwrite", (store) => store.delete("unconfirmed"));

/**
 * lata said so, or sent a notification, which only a paired Mac can. Both can
 * happen, so the second changes nothing. Returns whether this was the first.
 *
 * @param {string} host
 */
export async function confirmHost(host) {
  let isNew = false;
  await withStore("readwrite", (store) => {
    const waiting = store.get("unconfirmed");
    waiting.onsuccess = () => {
      if (waiting.result !== host) return;
      isNew = true;
      // From an earlier pairing, perhaps with a Mac whose clock differs.
      store.delete("link");
      store.delete("unconfirmed");
      store.put(host, "host");
    };
  });
  return isNew;
}

/**
 * The language that lata used last, for what the app says before it has a
 * request. Only the worker saves it.
 *
 * @returns {Promise<string | null>}
 */
export const savedLanguage = async () =>
  (await withStore("readonly", (store) => store.get("language"))) ?? null;

/** @param {string} language */
export const saveLanguage = (language) =>
  withStore("readwrite", (store) => store.put(language, "language"));

/** A test that arrived long ago isn't news. */
const TEST_MS = 60 * 60 * 1000;

export const saveTest = () =>
  withStore("readwrite", (store) => store.put(Date.now(), "test"));

export async function hasTest() {
  const at = await withStore("readonly", (store) => store.get("test"));
  return at !== undefined && Date.now() - at < TEST_MS;
}

export const forgetTest = () =>
  withStore("readwrite", (store) => store.delete("test"));

/** The phone can't get notifications for that pairing any more. */
export const forgetPairing = () =>
  withStore("readwrite", (store) => {
    store.delete("link");
    store.delete("host");
    store.delete("unconfirmed");
  });

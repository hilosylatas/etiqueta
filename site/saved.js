// @ts-check
// What the app on a paired phone keeps: the latest batch it was notified about,
// so that it can show it however the app is opened, which hilo it is paired
// through, whose account that is, and the language. A page in a browser keeps nothing.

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
      // Only one request waits at a time, so the missed one no longer does.
      store.delete("missed");
    };
  });

/**
 * Drops the link of an earlier connection, whose passkey lata no longer takes.
 * Remembers it if it was still waiting, because the user has to hear of that.
 *
 * @param {IDBObjectStore} store
 */
function dropLink(store) {
  const saved = store.get("link");
  saved.onsuccess = () => {
    const { hash, savedAt } = saved.result ?? {};
    if (hash) store.put(savedAt, "missed");
    store.delete("link");
  };
}

/** Whether a request was dropped that may still be waiting on the Mac. */
export async function hasMissed() {
  const at = await withStore("readonly", (store) => store.get("missed"));
  return at !== undefined && Date.now() - at < KEEP_MS;
}

export const forgetMissed = () =>
  withStore("readwrite", (store) => store.delete("missed"));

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

/**
 * Runs before lata is asked. If it accepts, the key for disconnecting is out of
 * date, and lata would say that it doesn't know this phone. So the key is only
 * put aside, for if lata refuses. If the app never hears which it was, only a
 * test brings a key again.
 *
 * @param {string} host
 * @param {string} id Of this pairing.
 */
export const saveUnconfirmedHost = (host, id) =>
  withStore("readwrite", (store) => {
    const waiting = store.get("unconfirmed");
    const key = store.get("disconnect");
    key.onsuccess = () => {
      // lata may have accepted the one that is still waiting.
      if (waiting.result !== undefined) store.delete("old_disconnect");
      else if (key.result) store.put(key.result, "old_disconnect");
      store.delete("disconnect");
      store.put(host, "unconfirmed");
      store.put(id, "expected");
    };
  });

/** lata certainly refused, so the earlier connection is still the one. */
export const forgetUnconfirmedHost = () =>
  withStore("readwrite", (store) => {
    const key = store.get("disconnect");
    const old = store.get("old_disconnect");
    old.onsuccess = () => {
      // A test may have brought a newer one since.
      if (old.result && !key.result) store.put(old.result, "disconnect");
      store.delete("old_disconnect");
      store.delete("unconfirmed");
    };
  });

/**
 * lata said so, or sent a notification, which only a paired Mac can. Both can
 * happen, so the second changes nothing. Returns whether this was the first.
 *
 * @param {string} host
 * @param {string} [id] The pairing that it is about. Only a test says it.
 */
export async function confirmHost(host, id) {
  let isNew = false;
  await withStore("readwrite", (store) => {
    // They finish in order, so this one is known when the next one is.
    const before = store.get("host");
    const expected = store.get("expected");
    const waiting = store.get("unconfirmed");
    waiting.onsuccess = () => {
      if (waiting.result !== host) return;
      const isExpected = id !== undefined && id === expected.result;
      // The same Mac may still be using the earlier pairing. Only a test for
      // this one, or lata's reply, says otherwise.
      if (before.result === host && !isExpected) return;
      isNew = true;
      // From an earlier pairing, perhaps with a Mac whose clock differs.
      dropLink(store);
      // The same Mac has the same account. But the key may be from before, and
      // lata would say that it doesn't know that phone. A test brings a new one.
      if (before.result !== host) store.delete("account");
      // The clock of the Mac can differ from before, also with the same name.
      if (before.result !== host || isExpected) store.delete("details_at");
      if (isExpected) store.put(id, "connection");
      else store.delete("connection");
      store.delete("disconnect");
      store.delete("old_disconnect");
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

/**
 * Whose account the phone is connected to. Null until lata says.
 *
 * @typedef {{ name: string | null, addresses: string[] }} Account
 * @returns {Promise<Account | null>}
 */
export const savedAccount = async () =>
  (await withStore("readonly", (store) => store.get("account"))) ?? null;

/**
 * What proves to lata that this phone asks to be disconnected. It can do
 * nothing else.
 *
 * @typedef {{ id: string, key: string }} DisconnectKey
 * @returns {Promise<DisconnectKey | null>}
 */
export const savedDisconnectKey = async () =>
  (await withStore("readonly", (store) => store.get("disconnect"))) ?? null;

/**
 * Keeps what a test brought, unless a later one is here already, or the phone was
 * disconnected or connected again since. An older one has a key that lata no
 * longer knows.
 *
 * @typedef {{ host: string, at: number, account?: Account | null, disconnectKey?: DisconnectKey }} Details `at` is when lata sent it. Without an account, the saved one stays.
 * @param {Details} details
 */
export const saveDetails = ({ host, at, account, disconnectKey }) =>
  withStore("readwrite", (store) => {
    // They finish in order, so all are known when the last one is.
    const connected = store.get("host");
    const expected = store.get("expected");
    const connection = store.get("connection");
    const saved = store.get("details_at");
    saved.onsuccess = () => {
      if (connected.result !== host) return;
      const id = disconnectKey?.id;
      const isExpected = id !== undefined && id === expected.result;
      const isKnown = connection.result !== undefined;
      if (isExpected && connection.result !== id) {
        // The first from this pairing, so the time of others means nothing.
        store.put(id, "connection");
      } else if (
        (isKnown && connection.result === expected.result && !isExpected) ||
        saved.result > at
      ) {
        return;
      }
      store.put(at, "details_at");
      if (account) store.put(account, "account");
      if (account === null) store.delete("account");
      if (disconnectKey) store.put(disconnectKey, "disconnect");
    };
  });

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

/** The phone can't get notifications for that pairing any more, or the user disconnected it. */
export const forgetPairing = () =>
  withStore("readwrite", (store) => {
    dropLink(store);
    store.delete("host");
    store.delete("account");
    store.delete("disconnect");
    store.delete("old_disconnect");
    store.delete("details_at");
    store.delete("expected");
    store.delete("connection");
    store.delete("test");
    store.delete("unconfirmed");
  });

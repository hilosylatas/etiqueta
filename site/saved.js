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

/** As long as lata's QR code works. */
const CODE_MS = 15 * 60 * 1000;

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
      // The user chose the code before this came. The newer one is first again.
      const attempts = store.get("attempts");
      attempts.onsuccess = () => {
        const latest = attempts.result?.at(-1);
        if (!latest?.code?.isFirst) return;
        const { isFirst: _, ...code } = latest.code;
        const others = attempts.result.slice(0, -1);
        store.put([...others, { ...latest, code }], "attempts");
      };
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

/** Which pairing lata confirmed last. @returns {Promise<string | undefined>} */
export const savedConnection = () =>
  withStore("readonly", (store) => store.get("connection"));

/**
 * What the app keeps while the user connects this phone. An earlier connection
 * still counts until lata confirms this one, because the user may give up.
 *
 * @typedef {{ id: string, public_key: string }} Passkey
 * @typedef {object} Attempt
 * @property {string} host
 * @property {string} id Of the pairing.
 * @property {Passkey} passkey What lata's code must be for.
 * @property {number} [startedAt]
 * @property {{ digits: string, savedAt: number, isFirst?: boolean }} [code] `isFirst` is whether the user chose to see it before a request.
 */

/** Far more than anyone needs, but the list must end. */
const MAX_ATTEMPTS = 5;

/**
 * Changes the attempts that lata hasn't confirmed, the latest last. The user may
 * start another before the phone hears that one worked.
 *
 * @param {(attempts: Attempt[]) => Attempt[]} change
 */
const changeAttempts = (change) =>
  withStore("readwrite", (store) => {
    const saved = store.get("attempts");
    saved.onsuccess = () => {
      store.put(change(saved.result ?? []).slice(-MAX_ATTEMPTS), "attempts");
    };
  });

/**
 * The latest one, or the one for this pairing. After a day, lata's test won't arrive by itself any more, so
 * the user has most likely given up. A test still confirms it then.
 *
 * @param {string} [id]
 * @returns {Promise<Attempt | null>}
 */
export async function savedAttempt(id) {
  /** @type {Attempt[] | undefined} */
  const attempts = await withStore("readonly", (store) =>
    store.get("attempts"),
  );
  const found =
    id === undefined
      ? attempts?.at(-1)
      : attempts?.find((each) => each.id === id);
  const isRecent = found && Date.now() - (found.startedAt ?? 0) < KEEP_MS;
  return isRecent ? found : null;
}

/**
 * Runs before lata is asked, because the app may be closed before it answers. If
 * the user went back to an earlier QR code, that is the latest again, with its
 * code.
 *
 * @param {Attempt} attempt
 */
export const saveAttempt = (attempt) =>
  changeAttempts((attempts) => [
    ...attempts.filter(({ id }) => id !== attempt.id),
    {
      ...attempts.find(({ id }) => id === attempt.id),
      ...attempt,
      startedAt: Date.now(),
    },
  ]);

/** lata certainly didn't take it, or stopped waiting. @param {string} id */
export const forgetAttempt = (id) =>
  changeAttempts((attempts) => without(attempts, id));

/**
 * If that was the latest, an earlier one's code doesn't come up in its place. The
 * user can still ask for it.
 *
 * @param {Attempt[]} attempts
 * @param {string} id
 */
function without(attempts, id) {
  const others = attempts.filter((each) => each.id !== id);
  const latest = others.at(-1);
  if (attempts.at(-1)?.id !== id || !latest?.code) return others;
  const code = { ...latest.code, isFirst: false };
  return [...others.slice(0, -1), { ...latest, code }];
}

/**
 * Keeps the code for the user to type, only if lata got this phone's own passkey.
 * Someone who saw the QR code could have put theirs in its place, and the user
 * would connect that. Returns whether it was kept.
 *
 * @typedef {{ code: string, pairing: string, passkey: Passkey }} Code
 * @param {Code} code
 */
export async function saveCode({ code, pairing, passkey }) {
  let isKept = false;
  await changeAttempts((attempts) => {
    const latest = attempts.at(-1);
    isKept =
      latest?.id === pairing &&
      latest.passkey.id === passkey.id &&
      latest.passkey.public_key === passkey.public_key;
    if (!latest || !isKept) return attempts;
    const kept = { digits: code, savedAt: Date.now() };
    return [...attempts.slice(0, -1), { ...latest, code: kept }];
  });
  return isKept;
}

/**
 * The user chose to see the code, or something else. Otherwise the app shows
 * whichever came last.
 *
 * @param {boolean} isFirst
 */
export const putCodeFirst = (isFirst) =>
  changeAttempts((attempts) => {
    const latest = attempts.at(-1);
    if (!latest?.code) return attempts;
    const code = { ...latest.code, isFirst };
    return [...attempts.slice(0, -1), { ...latest, code }];
  });

/**
 * When lata has certainly stopped waiting for this phone's code, in case its
 * message about that was lost. Null if the user isn't connecting.
 */
export async function attemptEnd() {
  const attempt = await savedAttempt();
  if (!attempt) return null;
  const { code, startedAt = 0 } = attempt;
  return (code?.savedAt ?? startedAt) + CODE_MS;
}

/**
 * The code to type on the Mac, whether to show it before a request, and whether
 * the user chose to leave it.
 *
 * @returns {Promise<{ digits: string, isFirst: boolean, isLeft: boolean } | null>}
 */
export async function savedCode() {
  const code = (await savedAttempt())?.code;
  if (!code || Date.now() - code.savedAt >= CODE_MS) return null;
  /** @type {Saved | undefined} */
  const link = await withStore("readonly", (store) => store.get("link"));
  const isLatest = !link?.hash || link.savedAt <= code.savedAt;
  return {
    digits: code.digits,
    isFirst: code.isFirst ?? isLatest,
    isLeft: code.isFirst === false,
  };
}

/**
 * lata sent a test, which only a connected phone gets. Returns whether that says
 * that a new connection worked.
 *
 * @param {string} host
 * @param {string} id The pairing that it is about.
 * @param {number} [connectedAt] When the user typed the code, by the Mac's clock.
 */
export async function confirmHost(host, id, connectedAt = Infinity) {
  let isNew = false;
  await withStore("readwrite", (store) => {
    // They finish in order, so all are known when the last one is.
    const before = store.get("host");
    const link = store.get("link");
    const saved = store.get("attempts");
    saved.onsuccess = () => {
      /** @type {Attempt[]} */
      const attempts = saved.result ?? [];
      const index = attempts.findIndex((each) => each.id === id);
      // The same Mac may still be using the earlier pairing. Another one can't.
      const isOther =
        before.result !== host && attempts.some((each) => each.host === host);
      if (index === -1 && !isOther) return;
      isNew = true;
      store.delete("replaced");
      // One from the earlier connection needs a passkey that lata no longer
      // takes. But a request can also arrive before the test does.
      const { hash, at } = link.result ?? {};
      const isOfThis = hash?.split("/")[1] === host && at >= connectedAt;
      if (!isOfThis) dropLink(store);
      // The same Mac has the same account.
      if (before.result !== host) store.delete("account");
      store.delete("details_at");
      // lata no longer knows it. The test brings a new one.
      store.delete("disconnect");
      // The user may have started another since, which can still work.
      store.put(index === -1 ? [] : attempts.slice(index + 1), "attempts");
      store.put(id, "connection");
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
 * @typedef {{ host: string, at: number, connectedAt?: number, account?: Account | null, disconnectKey?: DisconnectKey }} Details `at` is when lata sent it. Without an account, the saved one stays.
 * @param {Details} details
 */
export const saveDetails = ({ host, at, account, disconnectKey }) =>
  withStore("readwrite", (store) => {
    // They finish in order, so all are known when the last one is.
    const connected = store.get("host");
    const connection = store.get("connection");
    const saved = store.get("details_at");
    saved.onsuccess = () => {
      if (connected.result !== host) return;
      const id = disconnectKey?.id;
      // An app from before this was kept doesn't know which it has.
      const isKnown = connection.result !== undefined;
      if ((isKnown && connection.result !== id) || saved.result > at) return;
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

/** @param {IDBObjectStore} store */
function dropConnection(store) {
  dropLink(store);
  store.delete("host");
  store.delete("account");
  store.delete("disconnect");
  store.delete("details_at");
  store.delete("connection");
  store.delete("test");
}

/** The phone can't get notifications for that pairing any more, or the user disconnected it. */
export const forgetPairing = () =>
  withStore("readwrite", (store) => {
    dropConnection(store);
    store.delete("attempts");
  });

/**
 * lata connected another phone. That ends this phone's connection to the same Mac,
 * but not a later attempt.
 *
 * @param {{ pairing: string, connection: string | null }} over The attempt or the connection that is over, and the connection too if both are.
 */
export const saveReplaced = ({ pairing: id, connection: ended }) =>
  withStore("readwrite", (store) => {
    // They finish in order, so all are known when the last one is.
    const host = store.get("host");
    const connection = store.get("connection");
    const key = store.get("disconnect");
    const saved = store.get("attempts");
    saved.onsuccess = () => {
      /** @type {Attempt[]} */
      const attempts = saved.result ?? [];
      const lost = attempts.find((each) => each.id === id);
      // An app from before the first was kept may know it from the second.
      const current = connection.result ?? key.result?.id;
      const isConnection = current && [id, ended].includes(current);
      // Such as if the user has connected this phone again since.
      if (!lost && !isConnection) return;
      store.put(without(attempts, id), "attempts");
      store.put(true, "replaced");
      if (isConnection || host.result === lost?.host) dropConnection(store);
    };
  });

/** Whether to warn that another phone is connected and not this one. */
export const isReplaced = async () =>
  (await withStore("readonly", (store) => store.get("replaced"))) === true;

export const forgetReplaced = () =>
  withStore("readwrite", (store) => store.delete("replaced"));

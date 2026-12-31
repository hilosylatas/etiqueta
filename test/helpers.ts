import {
  createCipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";
import type { Recipient, Text } from "../site/batch.js";
import { createTexts, type Translation } from "../site/i18n.js";
import en from "../site/locales/en.json" with { type: "json" };
import type { Progress } from "../site/progress.js";
import settings from "./fixtures/from-lata-disconnect.json" with {
  type: "json",
};

export const HOST = "mac.example.com";

export const english = createTexts(["en-US"]);

/**
 * Stands in for a translation, whichever ones there are: the English text in
 * marks, so that a test can tell what isn't translated. For a language with the
 * plural forms of Spanish.
 */
export const marked: Translation = Object.fromEntries(
  Object.entries(en).map(([file, entries]) => [
    file,
    Object.fromEntries(
      Object.entries(entries).flatMap(([key, text]) => {
        const entry = [key, `«${text}»`];
        return key.endsWith("_other")
          ? [entry, [key.replace(/other$/, "many"), `«${text}»`]]
          : [entry];
      }),
    ),
  ]),
);

export const person = (
  name: string | null = "Ana Example",
  handle = "+15550100001",
): Recipient => ({ kind: "person", name, handle });

/** A made-up passkey's ID. */
export const CREDENTIAL = Buffer.from("made-up passkey").toString("base64url");

export const content = (
  texts: Text[] = [{ to: person(), text: "hola" }],
  credential = CREDENTIAL,
) => ({ credential, expires_at: "2030-01-02T03:04:05.000Z", texts });

/** What lata says about a sender that an agent asked to allow. */
export const senderContent = (
  sender = "+15550100009",
  credential = CREDENTIAL,
) => ({
  kind: "sender",
  credential,
  expires_at: "2030-01-02T03:04:05.000Z",
  sender,
  texts: { direct: 3, groups: 0, last_at: "2026-01-02T03:04:05.000Z" },
});

const hmac = (secret: Uint8Array, text: string) =>
  createHmac("sha256", secret).update(text).digest();
export const prove = (key: string, text: string) =>
  hmac(hmac(Buffer.from(key, "base64url"), "result"), text).toString(
    "base64url",
  );

/** lata's answer about a batch, with its proof. */
export function resultFor(
  { key }: { key: string },
  result: "approved" | "cancelled",
  count: number,
  isAllowed = false,
) {
  const signed = `${result} ${count}${isAllowed ? " allowed" : ""}`;
  const proof = prove(key, signed);
  return Buffer.from(JSON.stringify({ result, count, proof }));
}

/** lata's reply to the question how sending goes. */
export function progressFor(
  { key }: { key: string },
  question: string,
  changes: Partial<Progress>,
) {
  const { nonce, proof } = JSON.parse(question);
  if (proof !== prove(key, `ask ${nonce}`)) throw new Error("Wrong proof");
  const progress = {
    sent: 0,
    failed: 0,
    unclear: 0,
    waiting: 0,
    is_paused: false,
    ...changes,
  };
  const signed = ["progress", nonce, ...Object.values(progress)].join(" ");
  const body = { result: "progress", progress, proof: prove(key, signed) };
  return Buffer.from(JSON.stringify(body));
}

export const isQuestion = (sent: string) => sent.includes('"nonce"');

/** What lata says to an approval, and then about the texts: all were sent. */
export const sentBy = (
  batch: { key: string },
  answer: string,
  count: number,
  isAllowed = false,
) =>
  isQuestion(answer)
    ? progressFor(batch, answer, { sent: count })
    : resultFor(batch, "approved", count, isAllowed);

/** Does what lata's seal() does. A string is encrypted as it is. */
export function seal(from: unknown, host = HOST, format = 2) {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const sealed = Buffer.concat([
    iv,
    cipher.update(typeof from === "string" ? from : JSON.stringify(from)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const id = createHash("sha256").update(sealed).digest("base64url");
  return {
    sealed,
    host,
    id,
    key: key.toString("base64url"),
    hash: `#${format}/${host}/${id}/${key.toString("base64url")}`,
  };
}

/**
 * Makes the page think that it was opened from the Home Screen. It can't show
 * what Apple does, such as with an address after unsubscribe().
 */
export const APP = `
  {
    // The app asks every 4 seconds, which is long for a test.
    const wait = window.setTimeout;
    window.setTimeout = (act, ms, ...rest) => wait(act, ms === 4000 ? 40 : ms, ...rest);
  }
  Object.defineProperty(navigator, "standalone", { value: true });
  window.fake = { permission: "granted", subscription: null, clipboard: "" };
  Object.defineProperty(navigator, "clipboard", { value: {
    readText: async () => fake.clipboard,
  } });
  Object.defineProperty(window, "Notification", { value: {
    get permission() { return fake.permission; },
    requestPermission: async () => fake.permission,
  } });
  const pushManager = {
    getSubscription: async () => fake.subscription,
    subscribe: async ({ applicationServerKey }) => {
      fake.pushKey = applicationServerKey.length;
      fake.subscription ??= {
        options: { applicationServerKey: applicationServerKey.buffer },
        unsubscribe: async () => {
          if (fake.stuck) throw new Error("no");
          fake.subscription = null;
          return true;
        },
        toJSON: () => ({
          endpoint: "https://web.push.apple.com/x",
          keys: { p256dh: "P", auth: "A" },
        }),
      };
      return fake.subscription;
    },
  };
  const worker = new EventTarget();
  worker.register = async (address) => {
    if (fake.isBroken) throw new Error("no worker");
    fake.worker = String(address);
  };
  worker.ready = Promise.resolve({ pushManager });
  Object.defineProperty(navigator, "serviceWorker", { value: worker });
`;

/** What lata sends in a test, so that the phone can disconnect itself. */
export const DISCONNECT = {
  id: settings.notification.disconnect.id,
  key: "e".repeat(43),
};

/** Begins to connect the phone, as the page does before it asks lata. */
export const attempt = (id: string, host = HOST) =>
  JSON.stringify({ host, id, passkey: { id: "a", public_key: "b" } });

/** With what the phone keeps once it is connected, for the page's console. */
export const connected = (account: object | null, language = "en") => `
  Promise.all([import("./saved.js"), navigator.serviceWorker.ready]).then(
    async ([saved, { pushManager }]) => {
      await pushManager.subscribe({ applicationServerKey: new Uint8Array(65) });
      await saved.saveLanguage(${JSON.stringify(language)});
      await saved.saveAttempt(${attempt(DISCONNECT.id)});
      await saved.confirmHost(${JSON.stringify(HOST)}, ${JSON.stringify(DISCONNECT.id)});
      const account = ${JSON.stringify(account)};
      if (account) {
        const disconnectKey = ${JSON.stringify(DISCONNECT)};
        await saved.saveDetails({ host: ${JSON.stringify(HOST)}, at: 1, account, disconnectKey });
      }
    },
  )`;

/** Has notifications on from the start, unlike APP alone. */
export const CONNECTED_APP = `${APP}
  void pushManager.subscribe({ applicationServerKey: new Uint8Array(65) });`;

export const account = {
  name: "Sam Example",
  addresses: ["+16175550109", "sam@example.com"],
};

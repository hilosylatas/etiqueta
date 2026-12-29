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

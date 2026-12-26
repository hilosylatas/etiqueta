import {
  createCipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";
import type { Recipient, Text } from "../docs/batch.js";

export const HOST = "mac.example.com";
export const CODE = "123456";

export const person = (
  name: string | null = "Ana Example",
  handle = "+15550100001",
): Recipient => ({ kind: "person", name, handle });

export const content = (texts: Text[] = [{ to: person(), text: "hola" }]) => ({
  code: CODE,
  expires_at: "2030-01-02T03:04:05.000Z",
  texts,
});

/** A made-up passkey's ID. */
export const CREDENTIAL = Buffer.from("made-up passkey").toString("base64url");

/** What lata seals for the app on a paired phone. */
export function pushContent(texts?: Text[], credential = CREDENTIAL) {
  const { code: _, ...rest } = content(texts);
  return { ...rest, credential };
}

/** lata's answer about a batch, with its proof. */
export function resultFor(
  { key }: { key: string },
  result: "approved" | "cancelled",
  count: number,
) {
  const hmac = (secret: Uint8Array, text: string) =>
    createHmac("sha256", secret).update(text).digest();
  const resultKey = hmac(Buffer.from(key, "base64url"), "result");
  const proof = hmac(resultKey, `${result} ${count}`).toString("base64url");
  return Buffer.from(JSON.stringify({ result, count, proof }));
}

/** Does what lata's seal() does. A string is encrypted as it is. */
export function seal(from: unknown, host = HOST, format = 1) {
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

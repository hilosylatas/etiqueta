import { createCipheriv, createHash, randomBytes } from "node:crypto";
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

/** Does what lata's seal() does. A string is encrypted as it is. */
export function seal(from: unknown, host = HOST) {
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
    hash: `#1/${host}/${id}/${key.toString("base64url")}`,
  };
}

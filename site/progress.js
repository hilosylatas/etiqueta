// @ts-check
import { hmac, isSigned, post, readReply } from "./answer.js";
import { encode } from "./bytes.js";

/** @import { Texts } from "./i18n.js" */

// Asks lata how sending goes, while the user looks at the batch they approved.
// Nothing of this is kept: lata has the record, and the user's agent can ask it.

/**
 * How many texts are in each state. "sent" means that Messages sent it, not
 * that it was delivered.
 *
 * @typedef {{ sent: number, failed: number, unclear: number, waiting: number, is_paused: boolean }} Progress
 */

/** What a hilo without this address says, and one with an older lata. */
const UNSUPPORTED = new Set([404, 405, 501]);
/** The next question comes soon anyway. */
const TIMEOUT_MS = 8_000;

/**
 * "gone" means that lata has nothing to tell this phone about it, "no_reply"
 * that it is worth asking again, and "unsupported" that hilo or lata may be
 * older than this question.
 *
 * @param {{ host: string, id: string, key: string }} batch
 * @param {{ fetch?: typeof fetch, timeoutMs?: number }} [options] For tests.
 * @returns {Promise<Progress | "gone" | "no_reply" | "unsupported">}
 */
export async function askProgress(batch, options = {}) {
  const resultKey = await hmac(batch.key, "result");
  const nonce = encode(crypto.getRandomValues(new Uint8Array(16)));
  const proof = encode(await hmac(encode(resultKey), `ask ${nonce}`));
  try {
    const response = await post(
      batch,
      { nonce, proof },
      { timeoutMs: TIMEOUT_MS, path: "/progress", ...options },
    );
    if (UNSUPPORTED.has(response.status)) return "unsupported";
    if (response.status !== 200) return "no_reply";
    const { result, progress, proof: signature } = await readReply(response);
    if (result === "gone") return "gone";
    const { sent, failed, unclear, waiting, is_paused } = progress;
    // In the signed text, "0" looks the same as 0.
    const isValid =
      [sent, failed, unclear, waiting].every(
        (count) => Number.isSafeInteger(count) && count >= 0,
      ) && typeof is_paused === "boolean";
    if (!isValid) return "no_reply";
    // hilo could make it up, or repeat an earlier reply.
    const signed = `progress ${nonce} ${sent} ${failed} ${unclear} ${waiting} ${is_paused}`;
    return (await isSigned(resultKey, signed, signature))
      ? { sent, failed, unclear, waiting, is_paused }
      : "no_reply";
  } catch {
    return "no_reply";
  }
}

/** @param {Progress} progress */
const total = ({ sent, failed, unclear, waiting }) =>
  sent + failed + unclear + waiting;

/** @param {Progress} progress @param {Texts} texts */
function problems({ failed, unclear }, { t }) {
  const lines = [];
  if (failed > 0) lines.push(t("progress.failed", { count: failed }));
  if (unclear > 0) lines.push(t("progress.unclear", { count: unclear }));
  return lines;
}

/**
 * While some still wait. A sentence on each line.
 *
 * @param {Progress} progress
 * @param {Texts} texts
 */
export function progressText(progress, texts) {
  const { t } = texts;
  const counts = { sent: progress.sent, total: total(progress) };
  const lines = progress.is_paused
    ? [
        t("progress.paused", counts),
        ...problems(progress, texts),
        t("progress.checkMac"),
      ]
    : [t("progress.sending", counts), ...problems(progress, texts)];
  return lines.join("\n");
}

/**
 * @param {Progress} progress
 * @param {Texts} texts
 * @returns {{ title: string, text: string }}
 */
export function finalText(progress, texts) {
  const { t } = texts;
  const { sent } = progress;
  const all = total(progress);
  if (sent === all) {
    return {
      title: t("progress.sentTitle"),
      text: t("progress.allSent", { count: all }),
    };
  }
  const isUnclear = progress.unclear > 0;
  const title =
    sent > 0 ? t("progress.notAllSentTitle") : t("progress.notSentTitle");
  const count = t("progress.sentCount", { sent, total: all });
  return {
    // "Not sent" could lead the user to have a text sent twice.
    title: isUnclear ? t("progress.checkMacTitle") : title,
    text: [count, ...problems(progress, texts)].join("\n"),
  };
}

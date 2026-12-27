import { hmac, isSigned, post, readReply } from "./answer.js";
import { encode } from "./bytes.js";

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

/** @param {Progress} progress */
function problems({ failed, unclear }) {
  const parts = [];
  if (failed > 0) parts.push(` ${failed} didn't go out.`);
  if (unclear > 0) {
    parts.push(
      ` Your Mac can't tell whether ${unclear} went out, so check there before sending again.`,
    );
  }
  return parts.join("");
}

/** While some still wait. @param {Progress} progress */
export function progressText(progress) {
  const count = `${progress.sent} of ${total(progress)} sent.`;
  return progress.is_paused
    ? `Paused. ${count}${problems(progress)} Check your Mac.`
    : `Sending. ${count}${problems(progress)}`;
}

/** @param {Progress} progress @returns {{ title: string, text: string }} */
export function finalText(progress) {
  const { sent } = progress;
  const all = total(progress);
  if (sent === all) {
    const texts =
      ["The text was", "Both texts were"][all - 1] ?? `All ${all} texts were`;
    return { title: "Sent", text: `${texts} sent from your Mac.` };
  }
  const isUnclear = progress.unclear > 0;
  const title = sent > 0 ? "Not everything was sent" : "Not sent";
  return {
    // "Not sent" could lead the user to have a text sent twice.
    title: isUnclear ? "Check your Mac" : title,
    text: `${sent} of ${all} sent.${problems(progress)}`,
  };
}

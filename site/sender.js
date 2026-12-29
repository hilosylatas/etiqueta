// @ts-check
// Says who an agent asked to allow, and what is known about them.

/** @import { History } from "./batch.js" */
/** @import { Texts } from "./i18n.js" */

/** US and Canadian numbers in groups, because long ones are hard to compare. */
export const formatSender = (/** @type {string} */ sender) =>
  sender.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 $1 $2 $3");

/**
 * A sentence on each line.
 *
 * @param {History} history
 * @param {Texts} texts
 */
export function historyText({ direct, groups, lastAt }, { t, language }) {
  if (direct + groups === 0) return t("sender.noTexts");
  const lines = [];
  if (direct > 0) lines.push(t("sender.directTexts", { count: direct }));
  if (groups > 0) lines.push(t("sender.groupTexts", { count: groups }));
  if (lastAt) {
    // Never "today", because this can stay on the screen past midnight.
    const date = lastAt.toLocaleString(language, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    lines.push(t("sender.lastText", { date }));
  }
  return lines.join("\n");
}

// Says who an agent asked to allow, and what is known about them.

/** @import { History } from "./batch.js" */

/** The same as lata says on the Mac. */
export const ALLOWING =
  "AI agents will be able to read this sender's texts, including those already received, and reply to a message from them without asking you.";

/** US and Canadian numbers in groups, because long ones are hard to compare. */
export const formatSender = (/** @type {string} */ sender) =>
  sender.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 $1 $2 $3");

/** @param {number} count */
const times = (count) => (count === 1 ? "once" : `${count} times`);

/**
 * Never "today", because this can stay on the screen past midnight.
 *
 * @param {Date} date
 */
function when(date) {
  const day = date.toLocaleDateString([], { dateStyle: "medium" });
  const time = date.toLocaleTimeString([], { timeStyle: "short" });
  return `on ${day} at ${time}`;
}

/** @param {History} history */
export function historyText({ direct, groups, lastAt }) {
  const total = direct + groups;
  if (total === 0) return "No texts from them on this Mac.";
  const inGroups = `${times(groups)} in groups you're in`;
  let text = `Texted you ${times(direct)}`;
  if (direct === 0) text = `Wrote ${inGroups}`;
  else if (groups > 0) text += `, and wrote ${inGroups}`;
  if (lastAt) text += `, ${total === 1 ? "" : "last "}${when(lastAt)}`;
  return `${text}.`;
}

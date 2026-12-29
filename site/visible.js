// @ts-check
/**
 * Finds what a browser would show as nothing, or use to reorder what is around
 * it. A person can't approve what they can't see. Emoji come first, because
 * many need such characters. It also finds accents after the fifth in a row:
 * they pile up until the card cuts them off, which can't be measured.
 */
const EMOJI_OR_HIDDEN =
  /\p{RGI_Emoji}|(?<hidden>[[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u{2800}\u{FFFC}]--[\n\t]]|(?<=[\p{Mn}\p{Me}]{5})[\p{Mn}\p{Me}])/gv;

/**
 * Splits a text into what can be shown as it is, and names for characters that
 * can't be seen.
 *
 * @param {string} text
 * @returns {{ text: string, isHidden: boolean }[]}
 */
export function makeVisible(text) {
  const lines = text.replaceAll(/\r\n?/g, "\n");
  const parts = [];
  let end = 0;
  for (const { 0: found, index, groups } of lines.matchAll(EMOJI_OR_HIDDEN)) {
    if (!groups?.hidden) continue;
    if (index > end) {
      parts.push({ text: lines.slice(end, index), isHidden: false });
    }
    const number = found.codePointAt(0)?.toString(16).toUpperCase() ?? "";
    parts.push({ text: `U+${number.padStart(4, "0")}`, isHidden: true });
    end = index + found.length;
  }
  if (end < lines.length) {
    parts.push({ text: lines.slice(end), isHidden: false });
  }
  return parts;
}

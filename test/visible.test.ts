import assert from "node:assert/strict";
import { test } from "node:test";
import { makeVisible } from "../site/visible.js";

/** Puts what is hidden in brackets. */
const show = (text: string) =>
  makeVisible(text)
    .map((part) => (part.isHidden ? `[${part.text}]` : part.text))
    .join("");

test("leaves ordinary text alone", () => {
  for (const text of [
    "",
    "hola",
    "one\ntwo\n\n\tthree",
    "¿Qué tal? 10 € — “sí” l’été\u{a0}!",
    "שלום مرحبا 你好 नमस्ते สวัสดี",
    "e\u{301}",
    // A heart, a keycap, a skin tone, a flag, a family and Wales.
    "👋 \u{2764}\u{fe0f} 1\u{fe0f}\u{20e3} 👍🏽 🇪🇸",
    "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}",
    "\u{1f3f4}\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}",
  ]) {
    assert.equal(show(text), text);
  }
});

test("names characters that can't be seen", () => {
  for (const [text, expected] of [
    ["a\u{202e}b", "a[U+202E]b"],
    ["\u{200b}\u{200b}", "[U+200B][U+200B]"],
    ["a\u{200d}b", "a[U+200D]b"],
    ["a\u{fe0f}", "a[U+FE0F]"],
    ["hi\u{e0068}\u{e0069}", "hi[U+E0068][U+E0069]"],
    ["\u{0}\u{1b}\u{7f}", "[U+0000][U+001B][U+007F]"],
    ["\u{2028}\u{2029}\u{2066}", "[U+2028][U+2029][U+2066]"],
    ["\u{feff}\u{ad}", "[U+FEFF][U+00AD]"],
    ["\u{3164}\u{2800}\u{e000}", "[U+3164][U+2800][U+E000]"],
    ["a\u{fffc}b", "a[U+FFFC]b"],
    [`a${"\u{301}".repeat(7)}`, `a${"\u{301}".repeat(5)}[U+0301][U+0301]`],
    // Half of a character.
    ["👋".slice(0, 1), "[U+D83D]"],
    // Hidden after an emoji, rather than part of it.
    ["👋\u{e0061}", "👋[U+E0061]"],
  ] as const) {
    assert.equal(show(text), expected);
  }
});

test("shows every kind of line break as one", () => {
  assert.equal(show("a\r\nb\rc\nd"), "a\nb\nc\nd");
});

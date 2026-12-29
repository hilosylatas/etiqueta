import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBatch, makeCancel } from "../site/answer.js";
import { openBatch } from "../site/batch.js";
import { readNotification } from "../site/notification.js";
import { formatSender, historyText } from "../site/sender.js";
import fixture from "./fixtures/from-lata-sender.json" with { type: "json" };
import { content, english, HOST, seal, senderContent } from "./helpers.ts";

const open = (hash: string, sealed: Uint8Array) =>
  openBatch(hash, { fetch: async () => new Response(Uint8Array.from(sealed)) });

test("opens a sender that lata's own code sealed, and believes its result", async (t) => {
  const { link, title, body } = readNotification(fixture.notification, english);
  assert.equal(title, "Allow a sender?");
  // Others may see the notification.
  assert.doesNotMatch(title + body, /555/);
  assert.ok(link);
  const result = await open(link.hash, Buffer.from(fixture.sealed, "base64"));
  const { host, id, key } = fixture.notification;
  const { credential, sender, expires_at, texts } = fixture.content;
  assert.deepEqual(result, {
    kind: "sender",
    host,
    approval: { host, id, key, credential },
    expiresAt: new Date(expires_at),
    sender,
    history: { direct: 3, groups: 1, lastAt: new Date(texts.last_at) },
    language: null,
  });
  const { proof } = await makeCancel({ key });
  assert.equal(proof, fixture.cancel_proof);
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(fixture.approved),
  );
  const outcome = await answerBatch({ host, id, key }, {}, "approved");
  assert.deepEqual(outcome, { kind: "done", count: 1, isAllowed: false });
});

test("a batch can't pass for a sender, or a sender for a batch", async () => {
  const both = { ...content(), ...senderContent() };
  for (const [from, format] of [
    [content(), 3],
    [senderContent(), 2],
    [{ ...both, texts: content().texts }, 3],
    [{ ...both, texts: senderContent().texts }, 2],
  ] as const) {
    const { sealed, hash } = seal(from, HOST, format);
    assert.deepEqual(await open(hash, sealed), { kind: "warning" });
  }
});

test("warns if anything about a sender is unexpected", async () => {
  const good = senderContent();
  const kindOf = async (from: unknown) => {
    const { sealed, hash } = seal(from, HOST, 3);
    return (await open(hash, sealed)).kind;
  };
  for (const sender of ["+442079460000", "ana@example.com", "555", "123456"]) {
    assert.equal(await kindOf({ ...good, sender }), "sender", sender);
  }
  for (const sender of [
    undefined,
    null,
    1,
    "",
    "HSBC",
    "12",
    "+15550100009 (your bank)",
    "+15550100009\n",
    "\u{430}na@example.com",
    "ana\u{200b}@example.com",
    "55501\u{3164}",
  ]) {
    assert.equal(await kindOf({ ...good, sender }), "warning", String(sender));
  }
  const { texts } = good;
  for (const wrong of [
    null,
    {},
    { ...good, kind: "batch" },
    { ...good, credential: "" },
    { ...good, expires_at: "soon" },
    { ...good, texts: null },
    { ...good, texts: { ...texts, direct: -1 } },
    { ...good, texts: { ...texts, groups: "2" } },
    { ...good, texts: { ...texts, last_at: "soon" } },
    { ...good, texts: { ...texts, last_at: undefined } },
  ]) {
    assert.equal(await kindOf(wrong), "warning", JSON.stringify(wrong));
  }
});

test("says how often someone wrote, and when", () => {
  const lastAt = new Date();
  // Also if that is today, because the screen can stay open past midnight.
  const date = lastAt.toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const last = `Last text: ${date}.`;
  const say = (direct: number, groups: number, at: Date | null = lastAt) =>
    historyText({ direct, groups, lastAt: at }, english).split("\n");
  assert.deepEqual(say(3, 0), ["Texted you 3 times.", last]);
  assert.deepEqual(say(1, 0), ["Texted you once.", last]);
  assert.deepEqual(say(0, 3), ["Wrote 3 times in groups you're in.", last]);
  assert.deepEqual(say(2, 1), [
    "Texted you 2 times.",
    "Wrote once in groups you're in.",
    last,
  ]);
  assert.deepEqual(say(2, 0, null), ["Texted you 2 times."]);
  assert.deepEqual(say(0, 0, null), ["No texts from them on this Mac."]);
});

test("groups the digits of a US number, and leaves the rest alone", () => {
  assert.equal(formatSender("+16175550123"), "+1 617 555 0123");
  for (const same of ["+442079460000", "55501", "ana@example.com"]) {
    assert.equal(formatSender(same), same);
  }
});

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { openBatch } from "../docs/batch.js";
import fixture from "./fixtures/from-lata.json" with { type: "json" };
import { content, HOST, person, pushContent, seal } from "./helpers.ts";

type Answer = () => Response | Promise<Response>;

/** Opens a link with a hilo that gives this answer. */
async function open(hash: string, answer: Answer) {
  const calls: { url: string; init: RequestInit }[] = [];
  const result = await openBatch(hash, {
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return answer();
    },
  });
  return { result, calls };
}

const bytes = (from: Uint8Array) => () => new Response(Uint8Array.from(from));

test("opens what lata's own code sealed", async () => {
  const { hash } = new URL(fixture.link);
  const sealed = Buffer.from(fixture.sealed, "base64");
  const { result } = await open(hash, bytes(sealed));
  const { code, expires_at, texts } = fixture.content;
  const expiresAt = new Date(expires_at);
  assert.deepEqual(result, {
    kind: "batch",
    host: HOST,
    code,
    expiresAt,
    texts,
    // From before lata said this, so the page must still open it.
    alsoAllows: null,
  });
});

test("reads how many more texts approving allows", async () => {
  for (const [from, format] of [
    [content(), 1],
    [pushContent(), 2],
  ] as const) {
    for (const also_allows of [1, 10, 1000]) {
      const { sealed, hash } = seal({ ...from, also_allows }, HOST, format);
      const { result } = await open(hash, bytes(sealed));
      assert.ok(result.kind === "batch");
      assert.equal(result.alsoAllows, also_allows);
    }
  }
});

test("asks only the user's hilo, and tells it nothing else", async () => {
  const { sealed, hash, id } = seal(content());
  const { calls } = await open(hash, bytes(sealed));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, `https://${HOST}/approval/${id}`);
  const { signal, ...init } = calls[0]?.init ?? {};
  assert.ok(signal);
  assert.deepEqual(init, {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
});

test("opens a batch that arrives in pieces", async () => {
  const texts = Array.from({ length: 100 }, (_, index) => ({
    to: person(null, `+1555010${index}`),
    text: "é👋".repeat(1000),
  }));
  const { sealed, hash } = seal(content(texts));
  const { result } = await open(hash, () => {
    let offset = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (offset >= sealed.length) return controller.close();
        const piece = sealed.subarray(offset, offset + 1001);
        controller.enqueue(Uint8Array.from(piece));
        offset += piece.length;
      },
    });
    return new Response(body);
  });
  assert.ok(result.kind === "batch");
  assert.deepEqual(result.texts, texts);
});

test("warns if hilo sends anything but what lata sealed", async () => {
  const { sealed, hash } = seal(content());
  const changed = Buffer.from(sealed);
  changed[20] = (changed[20] ?? 0) ^ 1;
  for (const wrong of [
    changed,
    sealed.subarray(1),
    Buffer.concat([sealed, Buffer.alloc(1)]),
    seal(content()).sealed,
    Buffer.from("<!doctype html>"),
    Buffer.alloc(0),
  ]) {
    const { result } = await open(hash, bytes(wrong));
    assert.deepEqual(result, { kind: "warning" });
  }
});

test("the hash alone catches a swap by someone who has the key", async () => {
  const mine = seal(content());
  const theirs = seal(content([{ to: person("Ana"), text: "swapped" }]));
  const [, , , key] = theirs.hash.split("/");
  const { result } = await open(
    `#1/${HOST}/${mine.id}/${key}`,
    bytes(theirs.sealed),
  );
  assert.deepEqual(result, { kind: "warning" });
});

test("warns if the key doesn't fit, or there is nothing to decrypt", async () => {
  const { sealed, id } = seal(content());
  const key = randomBytes(32).toString("base64url");
  const wrongKey = await open(`#1/${HOST}/${id}/${key}`, bytes(sealed));
  assert.deepEqual(wrongKey.result, { kind: "warning" });
  for (const short of [Buffer.alloc(0), Buffer.alloc(5), Buffer.alloc(12)]) {
    const hash = createHash("sha256").update(short).digest("base64url");
    const { result } = await open(`#1/${HOST}/${hash}/${key}`, bytes(short));
    assert.deepEqual(result, { kind: "warning" });
  }
});

test("warns if anything about the content is unexpected", async () => {
  const good = content();
  for (const wrong of [
    "not JSON",
    "null",
    [],
    {},
    { ...good, code: "12345" },
    { ...good, code: "1234567" },
    { ...good, code: 123456 },
    { ...good, expires_at: "soon" },
    { ...good, expires_at: null },
    { ...good, texts: [] },
    { ...good, texts: {} },
    { ...good, texts: [null] },
    // The user must not approve a text that can't be shown.
    { ...good, texts: [...good.texts, { to: person("Ana"), text: null }] },
    { ...good, texts: [{ to: person("Ana") }] },
    { ...good, texts: [{ to: "Ana", text: "hola" }] },
    // The user must not approve more than the page says.
    ...[0, -1, 1.5, 1001, "10", null, true].map((also_allows) => ({
      ...good,
      also_allows,
    })),
  ]) {
    const { sealed, hash } = seal(wrong);
    const { result } = await open(hash, bytes(sealed));
    assert.deepEqual(result, { kind: "warning" }, JSON.stringify(wrong));
  }
});

test("warns if a recipient isn't what lata sends", async () => {
  const member = { name: "Ana", handle: "+15550100001" };
  const group = {
    kind: "group",
    members: [member],
    last_used: null,
    title: null,
  };
  const openTo = async (to: unknown) => {
    const { sealed, hash } = seal({ ...content(), texts: [{ to, text: "x" }] });
    return (await open(hash, bytes(sealed))).result.kind;
  };
  assert.equal(await openTo(group), "batch");
  assert.equal(await openTo({ kind: "missing_group" }), "batch");
  for (const wrong of [
    null,
    {},
    member,
    { ...member, kind: "other" },
    { kind: "person", handle: "x" },
    { kind: "person", name: "Ana" },
    { kind: "person", name: "Ana", handle: null },
    { ...group, members: null },
    { ...group, members: [member, "Ben"] },
    { ...group, members: [member, null] },
    { ...group, last_used: 1 },
    { kind: "group", members: [member], last_used: null },
  ]) {
    assert.equal(await openTo(wrong), "warning", JSON.stringify(wrong));
  }
});

test("only a 404 means that the batch is gone", async () => {
  const { hash } = seal(content());
  const status = (code: number) => () => new Response("", { status: code });
  assert.deepEqual((await open(hash, status(404))).result, { kind: "gone" });
  for (const code of [201, 206, 400, 403, 405, 410, 429, 500, 502, 503]) {
    const { result } = await open(hash, status(code));
    assert.deepEqual(result, { kind: "try_again" }, String(code));
  }
});

test("says to try again if the connection fails or is cut off", async () => {
  const { sealed, hash } = seal(content());
  const failed = await open(hash, () => {
    throw new TypeError("Failed to fetch");
  });
  assert.deepEqual(failed.result, { kind: "try_again" });
  const cutOff = await open(hash, () => {
    let isFirst = true;
    const body = new ReadableStream({
      pull(controller) {
        if (!isFirst) return controller.error(new TypeError("network error"));
        isFirst = false;
        controller.enqueue(Uint8Array.from(sealed.subarray(0, 50)));
      },
    });
    return new Response(body);
  });
  assert.deepEqual(cutOff.result, { kind: "try_again" });
});

test("gives up on a hilo that never finishes", async () => {
  const { hash } = seal(content());
  // Unlike the timeout's own timer, this keeps the test running.
  const running = setTimeout(() => {}, 5_000);
  const result = await openBatch(hash, {
    timeoutMs: 50,
    fetch: (_, init) =>
      new Promise((_, reject) => {
        const { signal } = init ?? {};
        signal?.addEventListener("abort", () => reject(signal.reason));
      }),
  });
  clearTimeout(running);
  assert.deepEqual(result, { kind: "try_again" });
});

test("stops reading an endless answer", async () => {
  const { hash } = seal(content());
  const piece = new Uint8Array(1024 * 1024);
  let sent = 0;
  let wasCancelled = false;
  const { result } = await open(hash, () => {
    const body = new ReadableStream({
      pull(controller) {
        sent += 1;
        controller.enqueue(piece);
      },
      cancel() {
        wasCancelled = true;
      },
    });
    return new Response(body);
  });
  assert.deepEqual(result, { kind: "warning" });
  assert.ok(wasCancelled);
  assert.ok(sent < 20);
});

test("a bad link never leads to a request", async () => {
  const { id, hash } = seal(content());
  const [, , , key] = hash.split("/");
  const expectNoRequest = async (link: string, kind: string) => {
    const { result, calls } = await open(link, () => new Response());
    assert.deepEqual(result, { kind }, link);
    assert.equal(calls.length, 0);
  };
  for (const link of [
    "",
    "#",
    "#1",
    "#1/",
    hash.slice(1),
    `#1/${HOST}/${id}`,
    `#1/${HOST}/${id}/`,
    hash.slice(0, -1),
    `${hash}A`,
    `${hash}/`,
    `${hash}/more`,
    `${hash}\n`,
    `#1/${HOST}/${id.slice(1)}./${key}`,
    ...[
      "",
      "localhost",
      "mac.example.com:8443",
      "user@mac.example.com",
      "mac.example.com?",
      "mac.example.com#",
      "mac.example.com\\x",
      "mac.example.com%2f",
      "mac..example.com",
      "[::1]",
      `${"a".repeat(250)}.com`,
    ].map((host) => `#1/${host}/${id}/${key}`),
  ]) {
    await expectNoRequest(link, "bad_link");
  }
  for (const version of ["0", "3", "10", "01"]) {
    await expectNoRequest(`#${version}/anything`, "update");
  }
});

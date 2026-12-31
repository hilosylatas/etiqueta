import assert from "node:assert/strict";
import {
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  hkdfSync,
  verify,
} from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  allowChallenge,
  answerBatch,
  hmac,
  makeCancel,
  sendAnswer,
} from "../site/answer.js";
import { openBatch } from "../site/batch.js";
import { detailsOf, readNotification } from "../site/notification.js";
import { disconnect, readPairing, sendPairing } from "../site/pair.js";
import {
  askProgress,
  finalText,
  type Progress,
  progressText,
} from "../site/progress.js";
import { type Hilo, hasChrome, launch, PAGE } from "./browser.ts";
import offer from "./fixtures/from-lata-allow.json" with { type: "json" };
import settings from "./fixtures/from-lata-disconnect.json" with {
  type: "json",
};
import fixture from "./fixtures/from-lata-push.json" with { type: "json" };
import {
  APP,
  account,
  CONNECTED_APP,
  connected,
  content,
  DISCONNECT,
  english,
  HOST,
  isQuestion,
  person,
  progressFor,
  prove,
  resultFor,
  seal,
  senderContent,
  sentBy,
} from "./helpers.ts";

/** Does what lata does with a pairing, to check what the page sent. */
function openPairing(secret: string, answer: string) {
  const { action, sealed } = JSON.parse(answer);
  assert.equal(action, "pair");
  const bytes = Buffer.from(sealed, "base64url");
  const key = hkdfSync(
    "sha256",
    Buffer.from(secret, "base64url"),
    "",
    "lata pairing key",
    32,
  );
  const decipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(key),
    bytes.subarray(0, 12),
  );
  decipher.setAuthTag(bytes.subarray(-16));
  const opened = Buffer.concat([
    decipher.update(bytes.subarray(12, -16)),
    decipher.final(),
  ]);
  return JSON.parse(opened.toString());
}

const lataPairing = readPairing(fixture.pairing.link);
assert.ok(lataPairing);

test("opens what lata sends to a paired phone", async () => {
  const { link, title } = readNotification(fixture.notification, english);
  assert.equal(title, "3 texts to approve");
  assert.ok(link);
  assert.equal(link.at, fixture.notification.at);
  const sealed = Buffer.from(fixture.sealed, "base64");
  const result = await openBatch(link.hash, {
    fetch: async () => new Response(Uint8Array.from(sealed)),
  });
  assert.ok(result.kind === "batch");
  const { host, id, key } = fixture.notification;
  const { credential, texts } = fixture.content;
  assert.deepEqual(result.approval, { host, id, key, credential });
  assert.deepEqual(result.texts, texts);
  const { proof } = await makeCancel(result.approval);
  assert.equal(proof, fixture.cancel_proof);
});

test("reads lata's offer to allow the recipient, and signs what it expects", async () => {
  const { link } = readNotification(offer.notification, english);
  assert.ok(link);
  const sealed = Buffer.from(offer.sealed, "base64");
  const result = await openBatch(link.hash, {
    fetch: async () => new Response(Uint8Array.from(sealed)),
  });
  assert.ok(result.kind === "batch");
  assert.equal(result.offersAllow, true);
  assert.deepEqual(result.texts, offer.content.texts);
  const challenge = Buffer.from(await allowChallenge(result.approval.id));
  assert.equal(challenge.toString("base64url"), offer.allow_challenge);
  const { count } = offer.approved;
  const key = await hmac(result.approval.key, "result");
  const outcome = await sendAnswer(
    result.approval,
    {},
    { result: "approved", key },
    { fetch: async () => Response.json(offer.approved) },
  );
  assert.deepEqual(outcome, { kind: "done", count, isAllowed: true });
  // hilo moves a part of what is signed into the count, to hide it.
  const hidden = await sendAnswer(
    result.approval,
    {},
    { result: "approved", key },
    {
      fetch: async () =>
        Response.json({ ...offer.approved, count: `${count} allowed` }),
    },
  );
  assert.deepEqual(hidden, { kind: "unknown" });
});

test("warns if lata doesn't say which passkey to use", async () => {
  for (const credential of [undefined, "", 1, "a b"]) {
    const { hash, sealed } = seal({ ...content(), credential });
    const result = await openBatch(hash, {
      fetch: async () => new Response(Uint8Array.from(sealed)),
    });
    assert.deepEqual(result, { kind: "warning" });
  }
});

test("always has something to show for a notification", () => {
  const working = readNotification({ test: true, host: HOST }, english);
  assert.equal(working.link, null);
  assert.equal(working.host, HOST);
  assert.equal(readNotification({ test: true }, english).host, null);
  const good = fixture.notification;
  assert.equal(
    readNotification({ ...good, count: 1 }, english).title,
    "1 text to approve",
  );
  for (const bad of [
    null,
    "text",
    {},
    { ...good, v: 4 },
    { ...good, host: "mac.example.com/x" },
    { ...good, id: "short" },
    { ...good, count: "<b>" },
    { ...good, at: undefined },
  ]) {
    const { title, body, link } = readNotification(bad, english);
    assert.equal(link, null);
    assert.ok(title && body);
    assert.doesNotMatch(title, /<b>/);
  }
});

test("takes details only from a test, and only if they make sense", () => {
  const test = { test: true, at: 5, host: HOST };
  const whole = { ...test, account, disconnect: DISCONNECT };
  assert.deepEqual(detailsOf(whole), {
    host: HOST,
    at: 5,
    account,
    disconnectKey: DISCONNECT,
  });
  const unnamed = { name: null, addresses: ["sam@example.com"] };
  assert.deepEqual(detailsOf({ ...test, account: unnamed }), {
    host: HOST,
    at: 5,
    account: unnamed,
  });
  assert.deepEqual(detailsOf({ ...test, account: null }), {
    host: HOST,
    at: 5,
    account: null,
  });
  for (const bad of [
    undefined,
    "Sam",
    {},
    { name: "Sam" },
    { name: null, addresses: [] },
    { name: 1, addresses: [] },
    { name: "x".repeat(1000), addresses: [] },
    { name: "Sam", addresses: [{}] },
    { name: "Sam", addresses: Array(50).fill("a@example.com") },
  ]) {
    // Not null, which would make the app forget the one it has.
    assert.deepEqual(detailsOf({ ...test, account: bad }), {
      host: HOST,
      at: 5,
    });
    // It never gets in the way of the notification.
    const { title } = readNotification({ ...test, account: bad }, english);
    assert.equal(title, "Notifications work");
  }
  for (const bad of [{}, { ...DISCONNECT, key: "short" }, { id: 1 }]) {
    assert.deepEqual(detailsOf({ ...test, disconnect: bad }), {
      host: HOST,
      at: 5,
    });
  }
  for (const other of [
    null,
    { ...whole, at: undefined },
    { ...whole, host: undefined },
    { ...whole, test: undefined },
  ]) {
    assert.equal(detailsOf(other), null);
  }
});

test("understands lata's test notification, and disconnects as it expects", async (t) => {
  const { notification, cancel, disconnected } = settings;
  assert.equal(readNotification(notification, english).host, HOST);
  const details = detailsOf(notification);
  assert.deepEqual(details?.account, notification.account);
  const key = details?.disconnectKey;
  assert.ok(key);
  let reply: object = disconnected;
  let sent: unknown;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, `https://${HOST}/approval/${key.id}`);
    sent = JSON.parse(String(init.body));
    return Response.json(reply);
  });
  assert.equal((await disconnect(HOST, key)).kind, "done");
  assert.deepEqual(sent, cancel);
  reply = { ...disconnected, proof: fixture.cancelled.proof };
  assert.equal((await disconnect(HOST, key)).kind, "unknown");
});

test("reads only a whole link for pairing", () => {
  const { link } = fixture.pairing;
  assert.equal(lataPairing.host, HOST);
  assert.deepEqual(readPairing(` ${link}\n`), lataPairing);
  for (const bad of [
    "",
    link.slice(0, -1),
    `${link}A`,
    link.replace("#pair/1", "#pair/2"),
    link.replace(HOST, "localhost"),
    link.replace(HOST, "user@mac.example.com"),
    seal(content()).hash,
  ]) {
    assert.equal(readPairing(bad), null, bad);
  }
});

test("only the Mac can read what a new phone sends", async () => {
  const phone = { subscription: { endpoint: "MARKER" }, credential: {} };
  const calls: { url: string; init: RequestInit }[] = [];
  const outcome = await sendPairing(lataPairing, phone, {
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return Response.json(fixture.pairing.paired);
    },
  });
  assert.equal(outcome.kind, "done");
  const forged = await sendPairing(lataPairing, phone, {
    fetch: async () => Response.json({ result: "paired", proof: "AAAA" }),
  });
  assert.equal(forged.kind, "unknown");
  const { url, init } = calls[0] ?? {};
  assert.equal(url, `https://${HOST}/approval/${fixture.pairing.id}`);
  const body = String(init?.body);
  assert.ok(!body.includes("MARKER") && !body.includes(lataPairing.secret));
  assert.deepEqual(openPairing(lataPairing.secret, body), phone);
});

test("believes a result only with lata's own proof", async (t) => {
  const batch = fixture.notification;
  const { cancelled } = fixture;
  const send = async (
    body: object,
    expected: "approved" | "cancelled" = "cancelled",
  ) => {
    t.mock.method(globalThis, "fetch", async () => Response.json(body));
    return answerBatch(batch, {}, expected);
  };
  assert.deepEqual(await send(cancelled), {
    kind: "done",
    count: 3,
    isAllowed: false,
  });
  const other = seal(content());
  for (const wrong of [
    { ...cancelled, proof: undefined },
    { ...cancelled, proof: "" },
    { ...cancelled, proof: "not base64!" },
    { ...cancelled, proof: fixture.cancel_proof },
    { ...cancelled, count: 2 },
    JSON.parse(resultFor(other, "cancelled", 3).toString()),
    JSON.parse(resultFor(batch, "approved", 3).toString()),
  ]) {
    assert.deepEqual(await send(wrong), { kind: "unknown" });
  }
  // The user approved, so "cancelled" can't be what happened.
  assert.deepEqual(await send(cancelled, "approved"), { kind: "unknown" });
});

test("believes only a fresh reply about how sending goes", async () => {
  const batch = seal(content());
  const questions: string[] = [];
  const ask = (respond: (question: string) => Response) =>
    askProgress(batch, {
      fetch: async (_, init) => {
        questions.push(String(init?.body));
        return respond(String(init?.body));
      },
    });
  const reply = (question: string, changes = {}, from = batch) =>
    new Response(
      progressFor(from, question, { sent: 1, waiting: 1, ...changes }),
    );
  assert.deepEqual(await ask((question) => reply(question)), {
    sent: 1,
    failed: 0,
    unclear: 0,
    waiting: 1,
    is_paused: false,
  });
  const [earlier = ""] = questions;
  const faked = async (question: string) => {
    const body = await reply(question).json();
    return Response.json({ ...body, progress: { ...body.progress, sent: 2 } });
  };
  const changed = await faked(earlier);
  // In the signed text, these look the same as numbers.
  const asText = async (question: string) => {
    const body = await reply(question).json();
    const entries = Object.entries(body.progress).map(([name, value]) => [
      name,
      String(value),
    ]);
    return { ...body, progress: Object.fromEntries(entries) };
  };
  const textual = await askProgress(batch, {
    fetch: async (_, init) => Response.json(await asText(String(init?.body))),
  });
  assert.equal(textual, "no_reply");
  for (const respond of [
    () => reply(earlier),
    () => changed.clone(),
    () => Response.json({ result: "progress" }),
    () => Response.json({ result: "approved", count: 2 }),
    () => new Response("", { status: 503 }),
    () => {
      throw new TypeError("Failed to fetch");
    },
  ]) {
    assert.equal(await ask(respond), "no_reply");
  }
  assert.equal(await ask(() => Response.json({ result: "gone" })), "gone");
  // An older hilo has no such address, and an older lata no such question.
  for (const status of [404, 501]) {
    const answer = await ask(() => new Response("", { status }));
    assert.equal(answer, "unsupported");
  }
  assert.equal(new Set(questions).size, questions.length);
});

test("says plainly how sending went", () => {
  const progress = (changes: Partial<Progress>) => ({
    sent: 0,
    failed: 0,
    unclear: 0,
    waiting: 0,
    is_paused: false,
    ...changes,
  });
  assert.equal(
    progressText(progress({ sent: 1, waiting: 1 }), english),
    "Sending. 1 of 2 sent.",
  );
  assert.equal(
    progressText(progress({ failed: 1, waiting: 2, is_paused: true }), english),
    "Paused. 0 of 3 sent.\n1 didn't go out.\nCheck your Mac.",
  );
  for (const [changes, title, text] of [
    [{ sent: 1 }, "Sent", "The text was sent from your Mac."],
    [{ sent: 2 }, "Sent", "All 2 texts were sent from your Mac."],
    [{ sent: 3 }, "Sent", "All 3 texts were sent from your Mac."],
    [
      { sent: 1, failed: 1 },
      "Not everything was sent",
      "1 of 2 sent.\n1 didn't go out.",
    ],
    [{ failed: 2 }, "Not sent", "0 of 2 sent.\n2 didn't go out."],
  ] as const) {
    assert.deepEqual(finalText(progress(changes), english), { title, text });
  }
  const { title, text } = finalText(progress({ unclear: 1 }), english);
  // "Not sent" could have the user send it twice.
  assert.equal(title, "Check your Mac");
  assert.match(text, /can't tell .* check there before sending again/);
});

test("stops reading an endless reply", async () => {
  const batch = seal(content());
  let sent = 0;
  let cancelled = 0;
  const endless = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          sent += 1;
          // Fails the test, and not the computer that runs it.
          if (sent > 1000) controller.close();
          else controller.enqueue(new Uint8Array(1024).fill(0x20));
        },
        cancel() {
          cancelled += 1;
        },
      }),
    );
  assert.equal(await askProgress(batch, { fetch: endless }), "no_reply");
  const expected = { result: "approved" as const, key: new Uint8Array(32) };
  const outcome = await sendAnswer(batch, {}, expected, { fetch: endless });
  assert.deepEqual(outcome, { kind: "unknown" });
  assert.equal(cancelled, 2);
});

test("tells apart what became of an answer", async () => {
  const expected = { result: "approved" as const, key: new Uint8Array(32) };
  const send = (respond: () => Response) =>
    sendAnswer({ host: HOST, id: "x" }, {}, expected, {
      fetch: async () => respond(),
    });
  const status = (code: number) => () => new Response("", { status: code });
  assert.deepEqual(await send(status(404)), { kind: "gone" });
  assert.deepEqual(await send(status(403)), { kind: "refused" });
  // Only this means that lata certainly didn't act on it.
  assert.deepEqual(await send(status(503)), { kind: "try_again" });
  for (const code of [200, 204, 400, 500, 502, 504]) {
    assert.deepEqual(await send(status(code)), { kind: "unknown" });
  }
  const failed = await send(() => {
    throw new TypeError("Failed to fetch");
  });
  assert.deepEqual(failed, { kind: "unknown" });
});

const skip = hasChrome ? false : "Chrome isn't installed. Set CHROME_PATH.";

describe("the app, in Chrome", { skip }, () => {
  let chrome: Awaited<ReturnType<typeof launch>>;
  before(async () => {
    chrome = await launch({ headless: true });
  });
  after(() => chrome?.close());

  type Page = Awaited<ReturnType<typeof chrome.open>>;
  const tap = (page: Page, label: string) =>
    page.evaluate(
      `void [...document.querySelectorAll("button")].find((each) => each.textContent === ${JSON.stringify(label)}).click()`,
    );
  let sentAt = 0;
  const saveLink = (page: Page, link: string, at = ++sentAt) =>
    page.evaluate(
      `import("./saved.js").then(({ saveLink }) => saveLink(${JSON.stringify(link)}, ${at}))`,
    );
  const latest = (page: Page) =>
    page.evaluate(
      `import("./saved.js").then(({ latestLink }) => latestLink())`,
    );
  /** The user leaves the app, and comes back. */
  const comeBack = (page: Page) =>
    page.evaluate("void document.dispatchEvent(new Event('visibilitychange'))");

  /** Goes through pairing, and returns the app with its passkey. */
  async function pairedApp() {
    let hilo: Hilo = () => ({ status: 404 });
    const page = await chrome.open("", (...args) => hilo(...args), {
      before: APP,
      passkeys: true,
    });
    await page.heading("Connect this phone");
    await page.evaluate("void (fake.clipboard = 'something else')");
    await tap(page, "Paste");
    await page.until(
      "document.querySelector('.status').textContent.includes('Scan the QR code')",
    );
    await page.evaluate(
      `void (fake.clipboard = ${JSON.stringify(fixture.pairing.link)})`,
    );
    await tap(page, "Paste");
    await page.heading("1. Turn on notifications");
    await tap(page, "Turn on notifications");
    await page.heading("2. Create a passkey");
    const sent: string[] = [];
    // The first doesn't arrive, and must not lead to a second passkey.
    hilo = (_, answer = "") => {
      sent.push(answer);
      return sent.length === 1
        ? { status: 503 }
        : {
            status: 200,
            body: Buffer.from(JSON.stringify(fixture.pairing.paired)),
          };
    };
    await tap(page, "Create a passkey");
    await page.until(
      "document.querySelector('.status').textContent.includes('hilo is running')",
    );
    await tap(page, "Create a passkey");
    await page.heading("Connected");
    const [first, second] = sent.map((answer) =>
      openPairing(lataPairing?.secret ?? "", answer),
    );
    assert.deepEqual(first, second);
    assert.deepEqual(first.subscription, {
      endpoint: "https://web.push.apple.com/x",
      p256dh: "P",
      auth: "A",
    });
    assert.equal(await page.evaluate("fake.pushKey"), 65);
    assert.equal(await page.evaluate("fake.worker"), "sw.js");
    return {
      page,
      credential: first.credential as { id: string; public_key: string },
      answerWith: (next: Hilo) => {
        hilo = next;
      },
    };
  }

  test("pairs, then approves a batch with a signature of exactly that", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const texts = [
      { to: person("Ana"), text: "first" },
      { to: person("Ben", "+15550100002"), text: "second" },
    ];
    const batch = seal(content(texts, credential.id));
    const answers: string[] = [];
    answerWith((_, answer) => {
      if (answer === undefined) return { status: 200, body: batch.sealed };
      answers.push(answer);
      return { status: 200, body: sentBy(batch, answer, 2) };
    });
    // A notification arrived while the app was in the background.
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("2 texts to approve");
    const text = await page.text();
    assert.ok(text.indexOf("Approve 2 texts") > text.indexOf("second"));
    assert.doesNotMatch(text, /Messages|reply/);

    await tap(page, "Approve 2 texts");
    await page.heading("Sent");
    const approvals = answers.filter((each) => each.includes('"approve"'));
    assert.equal(approvals.length, 1);
    const sent = JSON.parse(approvals[0] ?? "");
    assert.equal(sent.action, "approve");
    assert.equal(sent.credential, credential.id);
    assert.ok(!("also_allows_proof" in sent));
    const clientData = Buffer.from(sent.client_data, "base64url");
    const client = JSON.parse(clientData.toString());
    assert.equal(client.type, "webauthn.get");
    assert.equal(client.challenge, batch.id);
    assert.equal(client.origin, new URL(PAGE).origin);
    const signed = Buffer.concat([
      Buffer.from(sent.authenticator_data, "base64url"),
      createHash("sha256").update(clientData).digest(),
    ]);
    const key = createPublicKey({
      key: Buffer.from(credential.public_key, "base64url"),
      format: "der",
      type: "spki",
    });
    const signature = Buffer.from(sent.signature, "base64url");
    assert.ok(verify("sha256", signed, key, signature));

    assert.equal(await latest(page), null);
    await page.evaluate("void location.reload()");
    await page.heading("Notifications are off");
    assert.deepEqual(page.problems, []);
  });

  for (const [label, heading, action, result] of [
    ["Allow", "Allowed", "approve", "approved"],
    ["Don't allow", "Not allowed", "cancel", "cancelled"],
  ] as const) {
    test(`answers "${label}" about a sender`, async () => {
      const { page, credential, answerWith } = await pairedApp();
      const from = senderContent("+16175550123", credential.id);
      const request = seal(from, HOST, 3);
      const answers: string[] = [];
      answerWith((_, answer) => {
        if (answer === undefined) return { status: 200, body: request.sealed };
        answers.push(answer);
        return { status: 200, body: resultFor(request, result, 1) };
      });
      await saveLink(page, request.hash);
      await comeBack(page);
      await page.heading("Allow this sender?");
      const text = await page.text();
      const allowing =
        "AI agents will be able to read this sender's texts, including those already received, and reply to a message from them without asking you.";
      const parts = ["+1 617 555 0123", "Texted you 3 times", allowing, HOST];
      const places = parts.map((part) => text.indexOf(part));
      assert.ok(places.every((place, i) => place > (places[i - 1] ?? 0)));

      await tap(page, label);
      await page.heading(heading);
      // It doesn't go on to ask how sending goes.
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(answers.length, 1);
      const sent = JSON.parse(answers[0] ?? "");
      assert.equal(sent.action, action);
      if (action === "approve") {
        const data = Buffer.from(sent.client_data, "base64url").toString();
        assert.equal(JSON.parse(data).challenge, request.id);
      }
      assert.equal(await latest(page), null);
      assert.deepEqual(page.problems, []);
    });
  }

  test("a sender that was replaced isn't called allowed", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const from = senderContent("+16175550123", credential.id);
    const request = seal(from, HOST, 3);
    answerWith((_, answer) =>
      answer === undefined
        ? { status: 200, body: request.sealed }
        : { status: 404 },
    );
    await saveLink(page, request.hash);
    await comeBack(page);
    await page.heading("Allow this sender?");
    await tap(page, "Allow");
    await page.heading("Nothing to approve here");
  });

  test("says what else approving allows, above the button", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const from = content(undefined, credential.id);
    const batch = seal({ ...from, also_allows: 10 });
    const answers: string[] = [];
    answerWith((_, answer) => {
      if (answer === undefined) return { status: 200, body: batch.sealed };
      answers.push(answer);
      return { status: 200, body: sentBy(batch, answer, 1) };
    });
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    const text = await page.text();
    const note = text.indexOf("also lets AI agents send 10 more texts");
    assert.ok(note > text.indexOf("hola"));
    assert.ok(text.indexOf("Approve 1 text") > note);
    // lata allows more only with this proof that the user was told.
    await tap(page, "Approve 1 text");
    await page.heading("Sent");
    const { also_allows_proof } = JSON.parse(answers[0] ?? "");
    assert.equal(also_allows_proof, prove(batch.key, "also allows 10"));
  });

  for (const isChecked of [true, false]) {
    test(`signs whether the user allows the recipient: ${isChecked}`, async () => {
      const { page, credential, answerWith } = await pairedApp();
      const from = content(undefined, credential.id);
      const batch = seal({ ...from, offers_allow: true });
      const answers: string[] = [];
      answerWith((_, answer) => {
        if (answer === undefined) return { status: 200, body: batch.sealed };
        answers.push(answer);
        // First without lata's proof, as if hilo made it up.
        const body =
          answers.length === 1
            ? Buffer.from('{"result":"approved","count":1}')
            : sentBy(batch, answer, 1, isChecked);
        return { status: 200, body };
      });
      await saveLink(page, batch.hash);
      await comeBack(page);
      await page.heading("1 text to approve");
      if (isChecked) {
        await page.evaluate("document.querySelector('.allow label').click()");
      }
      await tap(page, "Approve 1 text");
      await page.until(
        "document.querySelector('.status').textContent.includes('may have gone through')",
      );
      assert.doesNotMatch(await page.text(), /AI agents can now/);
      await tap(page, "Approve 1 text");
      await page.heading("Sent");
      const sent = JSON.parse(answers[1] ?? "");
      const data = Buffer.from(sent.client_data, "base64url").toString();
      const expected = isChecked
        ? createHash("sha256")
            .update(`allow recipient ${batch.id}`)
            .digest("base64url")
        : batch.id;
      assert.equal(JSON.parse(data).challenge, expected);
      // hilo passes on only the fields it knows.
      assert.deepEqual(Object.keys(sent).sort(), [
        "action",
        "authenticator_data",
        "client_data",
        "credential",
        "signature",
      ]);
      const text = await page.text();
      const line =
        "AI agents can now text Ana Example without asking. You can undo this on your Mac.";
      assert.equal(text.includes(line), isChecked);
      assert.deepEqual(page.problems, []);
    });
  }

  const CAN_NOW = "AI agents can now text Ana Example without asking.";
  const MAY_NOW = "AI agents may now be able to text this recipient";

  /** Shows a text whose recipient can be allowed. `replies` are to approvals. */
  async function offered(
    replies: ((
      batch: ReturnType<typeof seal>,
      answer: string,
    ) => { status: number; body?: Buffer })[],
  ) {
    const { page, credential, answerWith } = await pairedApp();
    const from = content(undefined, credential.id);
    const batch = seal({ ...from, offers_allow: true });
    answerWith((_, answer) => {
      if (answer === undefined) return { status: 200, body: batch.sealed };
      if (isQuestion(answer)) {
        return { status: 200, body: sentBy(batch, answer, 1) };
      }
      return replies.shift()?.(batch, answer) ?? { status: 404 };
    });
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    return {
      page,
      tapBox: () =>
        page.evaluate("document.querySelector('.allow input').click()"),
      says: (text: string) =>
        page.until(
          `document.querySelector('.status').textContent.includes(${JSON.stringify(text)})`,
        ),
    };
  }

  test("says what lata allowed, not what was tapped last", async () => {
    // hilo keeps the first answer, and delivers it instead of the second.
    const { page, tapBox, says } = await offered([
      () => ({ status: 503 }),
      (batch) => ({
        status: 200,
        body: resultFor(batch, "approved", 1, true),
      }),
    ]);
    await tapBox();
    await tap(page, "Approve 1 text");
    await says("busy or offline");
    await tapBox();
    await tap(page, "Approve 1 text");
    await page.heading("Sent");
    assert.ok((await page.text()).includes(CAN_NOW));
  });

  test("says so if checking the box came too late", async () => {
    const { page, tapBox, says } = await offered([
      () => ({ status: 504 }),
      (batch) => ({ status: 200, body: resultFor(batch, "approved", 1) }),
    ]);
    await tap(page, "Approve 1 text");
    await says("may have gone through");
    await tapBox();
    await tap(page, "Approve 1 text");
    await page.heading("Sent");
    const text = await page.text();
    assert.match(text, /still be asked about messages to Ana Example\./);
    assert.doesNotMatch(text, /AI agents can now/);
  });

  for (const isChecked of [true, false]) {
    test(`warns that a lost answer may have allowed: ${isChecked}`, async () => {
      const { page, tapBox, says } = await offered([() => ({ status: 504 })]);
      if (isChecked) await tapBox();
      await tap(page, "Approve 1 text");
      await says("may have gone through");
      // Unchecking it now doesn't take back what was sent.
      if (isChecked) await tapBox();
      await tap(page, "Approve 1 text");
      await page.heading("This isn't waiting any more");
      assert.equal((await page.text()).includes(MAY_NOW), isChecked);
    });
  }

  test("can approve without the box if lata can't save the recipient", async () => {
    const { page, tapBox, says } = await offered([
      () => ({ status: 403 }),
      (batch) => ({ status: 200, body: resultFor(batch, "approved", 1) }),
    ]);
    await tapBox();
    await tap(page, "Approve 1 text");
    await says("uncheck the box and try again");
    await tapBox();
    await tap(page, "Approve 1 text");
    await page.heading("Sent");
    assert.doesNotMatch(await page.text(), /AI agents can now|may now/);
  });

  for (const isChecked of [true, false]) {
    test(`says what cancelling means for the box: ${isChecked}`, async () => {
      const { page, tapBox } = await offered([
        (batch) => ({ status: 200, body: resultFor(batch, "cancelled", 1) }),
      ]);
      if (isChecked) await tapBox();
      await tap(page, "Cancel");
      await page.heading("Cancelled");
      const text = await page.text();
      const line =
        "1 text won't be sent and you will still need to confirm before sending messages to Ana Example.";
      assert.equal(text.includes(line), isChecked);
      assert.equal(text.includes("1 text won't be sent."), !isChecked);
    });
  }

  test("asks for the passkey right after the tap, also with the box checked", async () => {
    const { page, tapBox } = await offered([]);
    await tapBox();
    // Safari may refuse if anything is awaited first, but Chrome doesn't.
    const isAsked = await page.evaluate(`(() => {
      let isAsked = false;
      navigator.credentials.get = () => {
        isAsked = true;
        return new Promise(() => {});
      };
      document.querySelector(".actions button").click();
      return isAsked;
    })()`);
    assert.equal(isAsked, true);
  });

  test("cancels without the passkey, and can try again", async () => {
    const { page, answerWith } = await pairedApp();
    const batch = seal(content());
    const answers: string[] = [];
    answerWith((_, answer) => {
      if (answer === undefined) return { status: 200, body: batch.sealed };
      answers.push(answer);
      // A result that hilo made up, then lata's own.
      const body =
        answers.length === 1
          ? Buffer.from('{"result":"cancelled","count":1}')
          : resultFor(batch, "cancelled", 1);
      return { status: 200, body };
    });
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    await tap(page, "Cancel");
    await page.until(
      "document.querySelector('.status').textContent.includes('may have gone through')",
    );
    await tap(page, "Cancel");
    await page.heading("Cancelled");
    const { proof } = await makeCancel(batch);
    for (const answer of answers) {
      assert.deepEqual(JSON.parse(answer), { action: "cancel", proof });
    }
  });

  test("a lost reply never looks like a failure", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const batch = seal(content(undefined, credential.id));
    // Busy, then approved with the reply lost, then busy, then not waiting.
    const statuses = [503, 504, 503, 404];
    answerWith((_, answer) =>
      answer === undefined
        ? { status: 200, body: batch.sealed }
        : { status: statuses.shift() ?? 500 },
    );
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    const status = "document.querySelector('.status').textContent";
    const isIdle =
      "document.querySelector('.actions button').ariaDisabled !== 'true'";
    for (const expected of [
      "didn't go through",
      "may have gone through",
      // The second answer may still have arrived.
      "may have gone through",
    ]) {
      await tap(page, "Approve 1 text");
      await page.until(
        `${isIdle} && ${status}.includes(${JSON.stringify(expected)})`,
      );
    }
    await tap(page, "Approve 1 text");
    await page.heading("This isn't waiting any more");
    assert.match(await page.text(), /probably went through/);
    assert.deepEqual(statuses, []);
  });

  test("nothing changes on screen until the user comes back", async () => {
    const { page, answerWith } = await pairedApp();
    const [first, second] = ["first", "second"].map((text) =>
      seal(content([{ to: person(), text }])),
    ) as [ReturnType<typeof seal>, ReturnType<typeof seal>];
    answerWith((url) => {
      const found = [first, second].find(({ id }) => url.endsWith(id));
      return { status: 200, body: found?.sealed ?? Buffer.alloc(0) };
    });
    await saveLink(page, first.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    await saveLink(page, second.hash);
    assert.match(await page.text(), /first/);
    await comeBack(page);
    await page.until("document.body.innerText.includes('second')");
    // An answer about the first must not forget the second.
    await page.evaluate(
      `import("./saved.js").then(({ forgetLink }) => forgetLink(${JSON.stringify(first.hash)}))`,
    );
    assert.equal(await latest(page), second.hash);
  });

  test("a batch that can't be shown can be cancelled, but not approved", async () => {
    const { page, answerWith } = await pairedApp();
    const batch = seal(content());
    const other = seal(content());
    answerWith(() => ({ status: 200, body: other.sealed }));
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("Don't approve this");
    const labels =
      "[...document.querySelectorAll('button')].map((each) => each.textContent)";
    assert.deepEqual(await page.evaluate(labels), ["Cancel"]);
  });

  /** Joined letters that a browser can't break into lines. */
  const wide = "\u{915}\u{94d}".repeat(30);
  /** Makes Face ID wait, and ignore being told to stop. */
  const HOLD = `{
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = async ({ publicKey, signal }) => {
      window.asked = signal;
      await new Promise((resolve) => { window.release = resolve; });
      return get({ publicKey });
    };
  }`;

  test("a batch that no longer fits can't be approved, even after Face ID", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const texts = [{ to: person(), text: wide }];
    const batch = seal(content(texts, credential.id));
    const answers: string[] = [];
    answerWith((_, answer) => {
      if (answer !== undefined) answers.push(answer);
      return { status: 200, body: batch.sealed };
    });
    await page.resize(700);
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    await page.evaluate(HOLD);
    await tap(page, "Approve 1 text");
    await page.until("window.asked");
    await page.resize(320);
    await page.heading("Don't approve this");
    assert.equal(await page.evaluate("asked.aborted"), true);
    await page.evaluate("release()");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(answers, []);
    assert.match(await page.text(), /Don't approve this/);
  });

  /** The app with a batch that fits only until the screen turns. */
  async function wideApp() {
    const { page, credential, answerWith } = await pairedApp();
    const texts = [{ to: person(), text: wide }];
    const batch = seal(content(texts, credential.id));
    // No answer gets a reply.
    answerWith((_, answer) =>
      answer === undefined
        ? { status: 200, body: batch.sealed }
        : { status: 504 },
    );
    await page.resize(700);
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    return page;
  }
  const LABELS =
    "[...document.querySelectorAll('button')].map((each) => each.textContent)";

  test("the app can try again once a batch fits", async () => {
    const page = await wideApp();
    await page.resize(320);
    await page.heading("Don't approve this");
    assert.deepEqual(await page.evaluate(LABELS), ["Try again", "Cancel"]);
    await page.resize(700);
    await tap(page, "Try again");
    await page.heading("1 text to approve");
    assert.ok((await page.text()).includes(wide));
  });

  test("trying again never hides that an answer may have gone through", async () => {
    // Answered before it stopped fitting.
    const page = await wideApp();
    const answered =
      "document.body.innerText.includes('may have gone through')";
    await tap(page, "Approve 1 text");
    await page.until(answered);
    await page.resize(320);
    await page.heading("Don't approve this");
    assert.deepEqual(await page.evaluate(LABELS), ["Cancel"]);
    assert.match(await page.text(), /You answered this before/);
    assert.doesNotMatch(await page.text(), /Try again/);
    // Answered after.
    const other = await wideApp();
    await other.resize(320);
    await other.heading("Don't approve this");
    await tap(other, "Cancel");
    await other.until(answered);
    await other.resize(700);
    await tap(other, "Try again");
    await other.until(
      "document.querySelector('.status').textContent.includes('You answered this before')",
    );
    await other.heading("Don't approve this");
  });

  test("a newer batch waits until the user knows the result", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const [first, second] = ["first", "second"].map((text) =>
      seal(content([{ to: person(), text }], credential.id)),
    ) as [ReturnType<typeof seal>, ReturnType<typeof seal>];
    answerWith((url, answer) => {
      if (answer !== undefined) {
        return { status: 200, body: sentBy(first, answer, 1) };
      }
      const found = [first, second].find(({ id }) => url.endsWith(id));
      return { status: 200, body: found?.sealed ?? Buffer.alloc(0) };
    });
    await saveLink(page, first.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    await page.evaluate(HOLD);
    await tap(page, "Approve 1 text");
    await page.until("window.asked");
    // Tapping a notification does both of these.
    await saveLink(page, second.hash);
    await comeBack(page);
    await page.evaluate(
      "void navigator.serviceWorker.dispatchEvent(new Event('message'))",
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    await page.evaluate("release()");
    await page.heading("Sent");
    await comeBack(page);
    await page.until("document.querySelectorAll('.newer').length === 1");
    assert.match(await page.text(), /^Sent/);
    await tap(page, "Show the newer request");
    await page.until("document.body.innerText.includes('second')");
  });

  /** Makes the page wait for the reply to an answer that has arrived. */
  const HOLD_REPLY = `{
    const send = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const reply = await send(...args);
      if (args[1]?.method !== "POST") return reply;
      await new Promise((resolve) => { window.release = resolve; });
      window.release = null;
      return reply;
    };
  }`;

  /** Makes the next question wait before it goes out. */
  const HOLD_QUESTION = `{
    const send = window.fetch.bind(window);
    window.fetch = async (...args) => {
      await new Promise((resolve) => { window.release = resolve; });
      return send(...args);
    };
  }`;
  /** Makes the storage answer only when the test says so. */
  const SLOW_STORAGE = `{
    const { open } = IDBFactory.prototype;
    window.late = [];
    window.answerLate = () => {
      IDBFactory.prototype.open = open;
      for (const answer of late) answer();
    };
    IDBFactory.prototype.open = function (...args) {
      const request = open.apply(this, args);
      const slow = { get result() { return request.result; } };
      request.onsuccess = () => late.push(() => slow.onsuccess());
      return slow;
    };
  }`;

  /** The app with a batch to approve, whose progress the test controls. */
  async function waitingApp(count = 2) {
    const { page, credential, answerWith } = await pairedApp();
    const texts = Array.from({ length: count }, () => ({
      to: person(),
      text: "hola",
    }));
    const batch = seal(content(texts, credential.id));
    let progress: Partial<Progress> | number | "gone" = { waiting: count };
    let approval = 200;
    let isWaiting = true;
    let asked = 0;
    answerWith((_, answer) => {
      if (answer === undefined) {
        return isWaiting
          ? { status: 200, body: batch.sealed }
          : { status: 404 };
      }
      if (!isQuestion(answer)) {
        const result = answer.includes('"cancel"') ? "cancelled" : "approved";
        return { status: approval, body: resultFor(batch, result, count) };
      }
      asked += 1;
      if (typeof progress === "number") return { status: progress };
      const body =
        progress === "gone"
          ? Buffer.from('{"result":"gone"}')
          : progressFor(batch, answer, progress);
      return { status: 200, body };
    });
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading(`${count} texts to approve`);
    return {
      page,
      approve: () => tap(page, `Approve ${count} texts`),
      asked: () => asked,
      /** Waits for this many more questions. */
      askedAgain: async (count: number) => {
        const enough = asked + count;
        const deadline = Date.now() + 10_000;
        while (asked < enough) {
          if (Date.now() > deadline) throw new Error("It stopped asking.");
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      },
      setProgress: (next: typeof progress) => {
        progress = next;
      },
      setApproval: (next: number) => {
        approval = next;
      },
      stopWaiting: () => {
        isWaiting = false;
      },
      says: (text: string) =>
        page.until(
          `[...document.querySelectorAll(".status")].some((each) => each.textContent.includes(${JSON.stringify(text)}))`,
        ),
      setHidden: (value: boolean) =>
        page.evaluate(`{
          Object.defineProperty(document, "hidden", { value: ${value}, configurable: true });
          document.dispatchEvent(new Event("visibilitychange"));
        }`),
    };
  }
  const pause = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

  test("shows how sending goes until all is sent, and keeps nothing", async () => {
    const app = await waitingApp();
    const { page } = app;
    const stored = () =>
      page.evaluate(
        "new Promise((resolve) => { const opening = indexedDB.open('etiqueta', 1); opening.onsuccess = () => { const db = opening.result; const keys = db.transaction('saved').objectStore('saved').getAllKeys(); keys.onsuccess = () => { db.close(); resolve(keys.result); }; }; })",
      );
    const before = await stored();
    await app.approve();
    await app.says("Sending. 0 of 2 sent.");
    assert.match(await page.text(), /^Approved/);
    app.setProgress({ sent: 1, waiting: 1 });
    await app.says("Sending. 1 of 2 sent.");
    app.setProgress({ sent: 2 });
    await page.heading("Sent");
    assert.match(await page.text(), /All 2 texts were sent from your Mac/);
    assert.deepEqual(await stored(), before);
    const asked = app.asked();
    await pause();
    assert.equal(app.asked(), asked);
    assert.deepEqual(page.problems, []);
  });

  test("stops following once the app is closed", async () => {
    const app = await waitingApp();
    await app.approve();
    await app.says("0 of 2");
    await app.page.evaluate("void location.reload()");
    await app.page.heading("Notifications are off");
    const asked = app.asked();
    await pause();
    assert.equal(app.asked(), asked);
  });

  test("goes on while the user is somewhere else only once they are back", async () => {
    const app = await waitingApp();
    await app.approve();
    await app.says("0 of 2");
    await app.setHidden(true);
    await pause(100);
    const asked = app.asked();
    app.setProgress({ sent: 1, waiting: 1 });
    await pause();
    assert.equal(app.asked(), asked);
    await app.setHidden(false);
    await app.says("1 of 2");
  });

  test("a failure stays on the screen, and a success moves on", async () => {
    for (const [progress, heading, next] of [
      [{ sent: 2 }, "Sent", "Notifications are off"],
      [
        { sent: 1, failed: 1 },
        "Not everything was sent",
        "Not everything was sent",
      ],
      [{ sent: 1, unclear: 1 }, "Check your Mac", "Check your Mac"],
    ] as const) {
      const app = await waitingApp();
      app.setProgress(progress);
      await app.approve();
      await app.page.heading(heading);
      await app.setHidden(true);
      await app.setHidden(false);
      await pause();
      await app.page.heading(next);
      if (next === heading) {
        await tap(app.page, "Done");
        await app.page.heading("Notifications are off");
      }
    }
  });

  test("keeps trying if replies are lost, or hilo restarts", async () => {
    const app = await waitingApp();
    await app.approve();
    await app.says("0 of 2");
    for (const status of [503, 404]) {
      app.setProgress(status);
      await app.says("isn't answering now");
      app.setProgress({ sent: 1, waiting: 1 });
      await app.says("1 of 2 sent.");
    }
    app.setProgress({ sent: 1, waiting: 1, is_paused: true });
    await app.page.heading("Paused");
    app.setProgress("gone");
    await app.says("nothing more to say");
    await tap(app.page, "Done");
    await app.page.heading("Notifications are off");
  });

  for (const status of [404, 501]) {
    test(`an older ${status === 404 ? "hilo" : "lata"} doesn't look offline`, async () => {
      const app = await waitingApp();
      app.setProgress(status);
      await app.approve();
      await app.says("update hilo and lata");
      assert.match(await app.page.text(), /^Approved/);
      // The app isn't stuck there.
      await tap(app.page, "Done");
      await app.page.heading("Notifications are off");
    });
  }

  test("hints at lata only if nothing happens for long", async () => {
    const app = await waitingApp();
    /** Time passes, with a reply every 10 seconds. */
    const later = async (seconds: number) => {
      for (let passed = 0; passed < seconds; passed += 10) {
        await jump(10);
        await app.askedAgain(2);
      }
    };
    const jump = (seconds: number) =>
      app.page.evaluate(
        `{ const now = performance.now.bind(performance); performance.now = () => now() + ${seconds * 1000}; }`,
      );
    const hint = /check that lata is running/;
    await app.approve();
    await app.says("0 of 2");
    // lata may still be finding out about the first text.
    await later(130);
    assert.doesNotMatch(await app.page.text(), hint);
    // Time that the user spent somewhere else doesn't count.
    await app.setHidden(true);
    await pause();
    await jump(1000);
    await app.setHidden(false);
    await later(20);
    assert.doesNotMatch(await app.page.text(), hint);
    // Nor does an outage, or time that iOS stopped the app.
    app.setProgress(503);
    await app.says("isn't answering now");
    await jump(1000);
    app.setProgress({ waiting: 2 });
    await app.says("0 of 2");
    await jump(1000);
    await later(20);
    assert.doesNotMatch(await app.page.text(), hint);
    await later(200);
    await app.says("check that lata is running");
  });

  test("a lost approval never sounds safe after the app was closed", async () => {
    const app = await waitingApp();
    const { page } = app;
    app.setApproval(504);
    await app.approve();
    await app.says("may have gone through");
    await page.evaluate("window.isOld = true, void location.reload()");
    await page.until("!window.isOld");
    // The approval may still arrive.
    await page.heading("2 texts to approve");
    app.setApproval(503);
    await app.approve();
    await app.says("this didn't go through");
    assert.doesNotMatch(await page.text(), /nothing changed|Nothing goes out/);
    app.stopWaiting();
    await page.evaluate("void location.reload()");
    await page.heading("Nothing to approve here");
    assert.match(await page.text(), /before anything is sent again/);
  });

  test("a newer request doesn't replace a page that is sending an answer", async () => {
    const app = await waitingApp();
    const { page } = app;
    app.setApproval(504);
    await page.evaluate(HOLD_REPLY);
    await app.approve();
    await page.until("window.release");
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await pause(100);
    await page.evaluate("release()");
    await page.until("document.querySelector('.newer')");
    assert.equal(
      await page.evaluate("document.querySelector('.notice').textContent"),
      "A newer request is waiting.",
    );
    // Answers again, now that the button is there.
    await app.approve();
    await page.until("window.release");
    await tap(page, "Show the newer request");
    await page.until(
      "document.querySelector('.newer .status').textContent.includes('Wait until you know')",
    );
    await page.evaluate("release()");
    await app.says("may have gone through");
  });

  test("a newer request is announced once the user is back, and only once", async () => {
    const app = await waitingApp();
    const { page } = app;
    app.setApproval(504);
    await page.evaluate(HOLD_REPLY);
    await app.approve();
    await page.until("window.release");
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await pause(100);
    await page.evaluate(`{
      window.notices = [];
      const notice = document.querySelector(".notice");
      new MutationObserver(() => notices.push(notice.textContent))
        .observe(notice, { childList: true, characterData: true, subtree: true });
    }`);
    await app.setHidden(true);
    await page.evaluate("release()");
    await page.until("document.querySelector('.newer')");
    await app.says("may have gone through");
    // A screen reader may not read what changes while the app is hidden.
    assert.deepEqual(await page.evaluate("notices"), []);
    await app.setHidden(false);
    await page.until("notices.length > 0");
    await app.setHidden(true);
    await app.setHidden(false);
    await pause();
    assert.deepEqual(await page.evaluate("notices"), [
      "A newer request is waiting.",
    ]);
    const offers = "document.querySelectorAll('.newer').length";
    assert.equal(await page.evaluate(offers), 1);
    assert.deepEqual(page.problems, []);
  });

  test("a button keeps the focus while it works, and works only once", async () => {
    const app = await waitingApp();
    const { page } = app;
    app.setApproval(504);
    await page.evaluate(HOLD_REPLY);
    await page.evaluate(`{
      const send = window.fetch;
      window.posts = 0;
      window.fetch = (...args) => {
        if (args[1]?.method === "POST") posts += 1;
        return send(...args);
      };
    }`);
    await page.evaluate("document.querySelector('.actions button').focus()");
    await app.approve();
    await page.until("window.release");
    await app.says("Working…");
    await app.approve();
    await tap(page, "Cancel");
    // Two frames, because Chrome moves the focus only when it draws.
    await page.evaluate(
      "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))",
    );
    const focused = "document.activeElement.textContent";
    assert.equal(await page.evaluate(focused), "Approve 2 texts");
    await page.evaluate("release()");
    await app.says("may have gone through");
    assert.equal(await page.evaluate(focused), "Approve 2 texts");
    assert.equal(await page.evaluate("posts"), 1);
    assert.deepEqual(page.problems, []);
  });

  test("a newer request doesn't hide what failed", async () => {
    const app = await waitingApp();
    const { page } = app;
    await app.approve();
    await app.says("0 of 2");
    await app.setHidden(true);
    await saveLink(page, seal(content()).hash);
    app.setProgress({ sent: 1, failed: 1 });
    await app.setHidden(false);
    await page.heading("Not everything was sent");
    await page.until("document.querySelector('.newer')");
    await app.setHidden(true);
    await app.setHidden(false);
    await pause();
    await page.heading("Not everything was sent");
    // hilo above has the same texts for every link, so they don't match it.
    await tap(page, "Show the newer request");
    await page.heading("Don't approve this");
  });

  test("an outage that looked like an older hilo can end", async () => {
    const app = await waitingApp();
    app.setProgress(404);
    await app.approve();
    await app.says("update hilo and lata");
    app.setProgress(503);
    await app.says("isn't answering now");
    await app.setHidden(true);
    await app.setHidden(false);
    await pause();
    assert.match(await app.page.text(), /isn't answering now/);
    app.setProgress({ sent: 1, waiting: 1 });
    await app.says("1 of 2 sent.");
  });

  test("only lata's word replaces what lata said", async () => {
    const app = await waitingApp(3);
    const { page } = app;
    for (const [known, heading, text] of [
      [
        { sent: 1, failed: 1, waiting: 1 },
        "Approved",
        "1 of 3 sent.\n1 didn't go out.",
      ],
      [
        { sent: 1, failed: 1, unclear: 1 },
        "Check your Mac",
        "check there before sending again",
      ],
    ] as const) {
      app.setProgress(known);
      if (heading === "Approved") await app.approve();
      await app.says(text);
      for (const [reply, note] of [
        ["gone", "nothing more to say"],
        [503, "may be out of date"],
        [404, "may be out of date"],
      ] as const) {
        app.setProgress(reply);
        await app.says(note);
        await app.setHidden(true);
        await app.setHidden(false);
        await app.askedAgain(2);
        await app.says(text);
        await page.heading(heading);
        // The note goes away once lata answers.
        app.setProgress(known);
        await page.until(
          `!document.body.innerText.includes(${JSON.stringify(note)})`,
        );
      }
    }
    // lata itself can correct it.
    app.setProgress({ sent: 3 });
    await page.heading("Sent");
  });

  test("asks at once when the user comes back", async () => {
    const app = await waitingApp();
    // So long that only coming back can lead to another question.
    await app.page.evaluate(
      "{ const wait = window.setTimeout; window.setTimeout = (act, ms, ...rest) => wait(act, ms === 4000 ? 60_000 : ms, ...rest); }",
    );
    await app.approve();
    await app.says("0 of 2");
    await app.setHidden(true);
    app.setProgress({ sent: 1, waiting: 1 });
    await app.setHidden(false);
    await app.says("1 of 2 sent.");
    app.setProgress({ sent: 2 });
    await app.setHidden(true);
    await app.setHidden(false);
    await app.page.heading("Sent");
  });

  test("a correction that came while the user was away isn't skipped", async () => {
    const app = await waitingApp();
    const { page } = app;
    app.setProgress({ sent: 1, unclear: 1 });
    await app.approve();
    await page.heading("Check your Mac");
    // The next question is on its way when the user leaves.
    await page.evaluate(HOLD_QUESTION);
    await page.until("window.release");
    await app.setHidden(true);
    await saveLink(page, seal(content()).hash);
    app.setProgress({ sent: 2 });
    await page.evaluate("release()");
    await page.heading("Sent");
    await app.setHidden(false);
    await page.until("document.querySelector('.newer')");
    assert.match(await page.text(), /^Sent/);
  });

  test("a result that arrives as the user comes back isn't skipped", async () => {
    for (const [label, heading] of [
      ["Approve 2 texts", "Approved"],
      ["Cancel", "Cancelled"],
    ] as const) {
      const { page } = await waitingApp();
      await page.evaluate(HOLD_REPLY);
      await tap(page, label);
      await page.until("window.release");
      await saveLink(page, seal(content()).hash);
      await page.evaluate(SLOW_STORAGE);
      await comeBack(page);
      await page.until("late.length > 0");
      await page.evaluate("release()");
      await page.heading(heading);
      await page.evaluate("answerLate()");
      await page.until("document.querySelector('.newer')");
      await page.heading(heading);
    }

    // The same for the last reply about sending.
    const app = await waitingApp();
    const { page } = app;
    await app.approve();
    await app.says("0 of 2");
    await page.evaluate(HOLD_QUESTION);
    await page.until("window.release");
    await app.setHidden(true);
    await saveLink(page, seal(content()).hash);
    app.setProgress({ sent: 2 });
    await page.evaluate(SLOW_STORAGE);
    await app.setHidden(false);
    await page.until("late.length > 0");
    await page.evaluate("release()");
    await page.heading("Sent");
    await page.evaluate("answerLate()");
    await page.until("document.querySelector('.newer')");
    await page.heading("Sent");
  });

  test("a newer request takes the place of a result that was seen", async () => {
    const app = await waitingApp();
    app.setProgress({ sent: 2 });
    await app.approve();
    await app.page.heading("Sent");
    await app.setHidden(true);
    await saveLink(app.page, seal(content()).hash);
    await app.setHidden(false);
    // hilo above has the same texts for every link, so they don't match it.
    await app.page.heading("Don't approve this");
  });

  test("the user can always leave, whatever the Mac says", async () => {
    for (const progress of [
      // Such as when lata answers, but nothing is sending.
      { waiting: 2 },
      { waiting: 2, is_paused: true },
      { sent: 1, failed: 1 },
      { sent: 2 },
      "gone",
      404,
      503,
    ] as const) {
      const app = await waitingApp();
      app.setProgress(progress);
      await app.approve();
      await app.askedAgain(1);
      await tap(app.page, "Done");
      await app.page.heading("Notifications are off");
    }
  });

  test("a page in a browser shows progress, and stores nothing", async () => {
    const batch = seal(content());
    const page = await chrome.open(
      batch.hash,
      (_, answer) => ({
        status: 200,
        body: answer ? sentBy(batch, answer, 1) : batch.sealed,
      }),
      {
        // Signs with nothing, because hilo above doesn't check.
        before: `{
          const bytes = new ArrayBuffer(8);
          navigator.credentials.get = async () => ({ rawId: bytes, response: {
            clientDataJSON: bytes, authenticatorData: bytes, signature: bytes,
          } });
        }`,
      },
    );
    await page.heading("1 text to approve");
    await tap(page, "Approve 1 text");
    await page.heading("Sent");
    const stored = "indexedDB.databases().then((all) => all.length)";
    assert.equal(await page.evaluate(stored), 0);
  });

  test("says that notifications work once the test arrives", async () => {
    const { page } = await pairedApp();
    // What the worker does, while the app is still open.
    const arrive = () =>
      page.evaluate(
        "import('./saved.js').then(({ saveTest }) => saveTest()).then(() => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: 'arrived' })))",
      );
    await arrive();
    await page.heading("Notifications work");
    assert.match(await page.text(), /all set/);
    // It is only news once.
    await page.evaluate("void location.reload()");
    await page.heading("Notifications are off");
    assert.deepEqual(page.problems, []);
  });

  test("a test that arrives doesn't replace a batch or a result", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const batch = seal(content(undefined, credential.id));
    answerWith((_, answer) => ({
      status: 200,
      body: answer ? sentBy(batch, answer, 1) : batch.sealed,
    }));
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    const arrive = async () => {
      await page.evaluate(
        "import('./saved.js').then(({ saveTest }) => saveTest()).then(() => void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: 'arrived' })))",
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
    };
    await arrive();
    assert.match(await page.text(), /^1 text to approve/);
    await tap(page, "Approve 1 text");
    await page.heading("Sent");
    await arrive();
    assert.match(await page.text(), /^Sent/);
  });

  test("moves on from a result once the user has seen it", async () => {
    const setHidden = (page: Page, value: boolean) =>
      page.evaluate(`{
        Object.defineProperty(document, "hidden", { value: ${value}, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      }`);
    const tapNotification = (page: Page) =>
      page.evaluate(
        "void navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: 'opened' }))",
      );
    // The made-up subscription is lost with the reload, so this is the page
    // that says "Nothing to approve" on a real phone.
    const idle = "Notifications are off";

    // Left, and came back.
    const { page } = await pairedApp();
    await setHidden(page, true);
    await setHidden(page, false);
    await page.heading(idle);

    // Tapped a notification without leaving.
    const { page: open } = await pairedApp();
    await tapNotification(open);
    await open.heading(idle);

    // Got the result while away, and came back by tapping a notification.
    const { page: away, credential, answerWith } = await pairedApp();
    const batch = seal(content(undefined, credential.id));
    answerWith((_, answer) => ({
      status: 200,
      body: answer ? sentBy(batch, answer, 1) : batch.sealed,
    }));
    await saveLink(away, batch.hash);
    await comeBack(away);
    await away.heading("1 text to approve");
    await away.evaluate(HOLD);
    await tap(away, "Approve 1 text");
    await away.until("window.asked");
    await setHidden(away, true);
    await away.evaluate("release()");
    await away.heading("Approved");
    await setHidden(away, false);
    await tapNotification(away);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.match(await away.text(), /^(Approved|Sent)/);
    await away.heading("Sent");
    // Now they have seen it.
    await setHidden(away, true);
    await setHidden(away, false);
    await away.heading(idle);
  });

  test("a result that came while the user was away stays until seen", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const batch = seal(content(undefined, credential.id));
    answerWith((_, answer) => ({
      status: 200,
      body: answer ? sentBy(batch, answer, 1) : batch.sealed,
    }));
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("1 text to approve");
    const setHidden = (value: boolean) =>
      page.evaluate(
        `void Object.defineProperty(document, "hidden", { value: ${value}, configurable: true })`,
      );
    await setHidden(true);
    await tap(page, "Approve 1 text");
    await page.heading("Approved");
    await saveLink(page, seal(content()).hash);
    await setHidden(false);
    await comeBack(page);
    await page.until("document.querySelector('.newer')");
    assert.match(await page.text(), /^(Approved|Sent)/);
  });

  /** Goes as far as the last step of pairing, with these answers from hilo. */
  async function pairing(statuses: number[]) {
    let sent = 0;
    const created = "window.created ?? 0";
    const page = await chrome.open(
      "",
      () => {
        sent += 1;
        return { status: statuses.shift() ?? 500 };
      },
      {
        before: `${APP} fake.clipboard = ${JSON.stringify(fixture.pairing.link)};
          const create = navigator.credentials.create.bind(navigator.credentials);
          navigator.credentials.create = (options) => {
            window.created = (window.created ?? 0) + 1;
            return create(options);
          };`,
        passkeys: true,
      },
    );
    const paste = async () => {
      await page.heading("Connect this phone");
      await tap(page, "Paste");
      await page.heading("1. Turn on notifications");
      await tap(page, "Turn on notifications");
      await page.heading("2. Create a passkey");
    };
    await paste();
    const create = async (expected: string) => {
      const before = sent;
      await tap(page, "Create a passkey");
      await page.until(
        `document.querySelector('button').ariaDisabled !== 'true' && document.querySelector('.status').textContent.includes(${JSON.stringify(expected)})`,
      );
      assert.equal(sent, before + 1);
    };
    /** What the worker does when a notification says where it is from. */
    const confirm = (host: string) =>
      page.evaluate(
        `import("./saved.js").then(({ confirmHost }) => confirmHost(${JSON.stringify(host)}))`,
      );
    return { page, paste, create, confirm, created };
  }

  test("a code that stopped working isn't offered again", async () => {
    const first = await pairing([404]);
    await first.create("didn't accept this QR code");
    await first.page.evaluate("void location.reload()");
    await first.page.heading("Connect this phone");

    const { page, paste, create, created } = await pairing([504, 403, 504]);
    await create("Tap again to find out");
    await create("get a new QR code");
    await tap(page, "Use a new QR code");
    await paste();
    await create("Tap again to find out");
    // One passkey does for both codes.
    assert.equal(await page.evaluate(created), 1);
  });

  test("a pairing without a reply is confirmed by a notification", async () => {
    const { page, create, confirm } = await pairing([504]);
    await create("Tap again to find out");
    await page.evaluate("void location.reload()");
    await page.heading("This phone may be connected");
    assert.ok((await page.text()).includes(HOST));
    assert.equal(await confirm("other.example.com"), false);
    await comeBack(page);
    await page.heading("This phone may be connected");
    assert.equal(await confirm(HOST), true);
    await page.evaluate(
      "void navigator.serviceWorker.dispatchEvent(new Event('message'))",
    );
    // The made-up subscription is lost with the reload.
    await page.heading("Notifications are off");
    assert.equal(await confirm(HOST), false);
  });

  test("coming back while pairing again keeps the page", async () => {
    const { page, create } = await pairing([504]);
    await page.evaluate(
      "import('./saved.js').then(async ({ saveUnconfirmedHost, confirmHost }) => { await saveUnconfirmedHost('old.example.com', ''); await confirmHost('old.example.com'); })",
    );
    await create("Tap again to find out");
    await comeBack(page);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.match(await page.text(), /Tap again to find out/);
  });

  test("an older notification that arrives late changes nothing", async () => {
    const { page } = await pairedApp();
    const [older, newer] = ["#older", "#newer"];
    await saveLink(page, newer, 1000);
    await saveLink(page, older, 999);
    assert.equal(await latest(page), newer);
    // Also once the newer one was answered.
    await page.evaluate(
      `import("./saved.js").then(({ forgetLink }) => forgetLink("${newer}"))`,
    );
    await saveLink(page, older, 999);
    assert.equal(await latest(page), null);
    // One that must have expired isn't worth showing.
    await saveLink(page, "#next", 1001);
    await page.evaluate(
      "{ const now = Date.now; Date.now = () => now() + 26 * 3_600_000; }",
    );
    assert.equal(await latest(page), null);
  });

  test("a hilo that never answers doesn't stop the user from pairing", async () => {
    const { page, answerWith } = await pairedApp();
    answerWith(() => null);
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await page.heading("Couldn't get the request");
    await tap(page, "Connect again");
    await page.heading("Connect this phone");
  });

  test("pairing again keeps notifications, unless the key changed", async () => {
    const { link } = fixture.pairing;
    const { pushKey } = lataPairing;
    const other = link.replace(pushKey, `${pushKey.slice(0, -2)}AA`);
    assert.notEqual(other, link);
    for (const [next, expected] of [
      [link, { isKept: true, host: HOST }],
      // The app must not go on saying that it is paired.
      [other, { isKept: false, host: null }],
    ] as const) {
      const { page } = await pairedApp();
      await page.evaluate(`void (window.old = fake.subscription)`);
      await page.evaluate(`void (fake.clipboard = ${JSON.stringify(next)})`);
      // Without a reload, which would lose the made-up subscription.
      await page.evaluate(`Promise.all([
        import("./pair.js"), import("./saved.js"),
      ]).then(([{ readPairing, subscribe }, { forgetPairing }]) => subscribe(
        readPairing(fake.clipboard),
        () => navigator.serviceWorker.ready,
        forgetPairing,
      )).then(() => {})`);
      // The user stops here, before the Mac hears of it.
      const isKept = await page.evaluate("fake.subscription === old");
      const host = await page.evaluate(
        "import('./saved.js').then(({ pairedHost }) => pairedHost()).then((host) => host ?? null)",
      );
      assert.deepEqual({ isKept, host }, expected);
    }
  });

  test("says so if the part for notifications can't start", async () => {
    const link = JSON.stringify(fixture.pairing.link);
    const page = await chrome.open("", () => ({ status: 404 }), {
      before: `${APP} fake.isBroken = true; fake.clipboard = ${link};`,
    });
    await page.heading("Connect this phone");
    await tap(page, "Paste");
    await page.heading("1. Turn on notifications");
    await tap(page, "Turn on notifications");
    await page.until(
      "document.querySelector('.status').textContent.includes('Check your internet connection')",
    );
    await page.evaluate("void (fake.isBroken = false)");
    await tap(page, "Turn on notifications");
    await page.heading("2. Create a passkey");
  });

  test("says so if it can't read its storage", async () => {
    const page = await chrome.open("", () => ({ status: 404 }), {
      before: `${APP} IDBFactory.prototype.open = () => { throw new Error("x"); };`,
    });
    await page.heading("This app can't start");
    assert.match(await page.text(), /approve texts on your Mac/);
  });

  /** The app on a connected phone, with notifications on. */
  async function connectedApp(
    whose: object | null = account,
    hilo: Hilo = () => ({ status: 404 }),
  ) {
    const page = await chrome.open("", hilo, {
      before: CONNECTED_APP,
    });
    await page.heading("Connect this phone");
    await page.evaluate(connected(whose));
    await page.evaluate("void location.reload()");
    await page.heading("Nothing to approve");
    return page;
  }
  const saved = (
    page: Page,
    name: "pairedHost" | "savedAccount" | "savedDisconnectKey",
  ) =>
    page.evaluate(
      `import("./saved.js").then(({ ${name} }) => ${name}()).then((value) => value ?? null)`,
    );
  const status = (page: Page, text: string) =>
    page.until(
      `document.querySelector('.status').textContent.includes(${JSON.stringify(text)})`,
    );

  test("only the settings say what the phone is connected to", async () => {
    const page = await connectedApp();
    assert.doesNotMatch(await page.text(), /example|onnect/);
    await tap(page, "Settings");
    await page.heading("Settings");
    const text = await page.text();
    for (const part of [
      "Sam Example",
      "+1 617 555 0109",
      "sam@example.com",
      HOST,
    ]) {
      assert.ok(text.includes(part), part);
    }
    await tap(page, "Back");
    await page.heading("Nothing to approve");
    assert.deepEqual(page.problems, []);
  });

  test("shows a hostile name as text, and says so if there is no account", async () => {
    const name = "<img src=x>\u{200b}\u{5d3}\u{5e0}";
    const page = await connectedApp({ name, addresses: [] });
    await tap(page, "Settings");
    await page.heading("Settings");
    assert.match(await page.text(), /<img src=x>U\+200B/);
    assert.equal(await page.evaluate("document.images.length"), 0);

    const older = await connectedApp(null);
    await tap(older, "Settings");
    await older.heading("Settings");
    assert.match(await older.text(), /npm run phone -- test/);
    // The user runs it, and the account appears here.
    await older.evaluate(
      `import("./saved.js").then(async ({ saveDetails, saveTest }) => {
        await saveDetails({ host: ${JSON.stringify(HOST)}, at: 2, account: ${JSON.stringify(account)} });
        await saveTest();
        navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: "arrived" }));
      })`,
    );
    await older.until("document.body.innerText.includes('Sam Example')");
    assert.match(await older.text(), /^Settings/);
  });

  /** Runs the real worker in the page, which shares its storage with the app. */
  const push = (page: Page, message: object, isOpen = true) =>
    page.evaluate(`(async () => {
      window.isOpen = ${isOpen};
      if (!window.worker) {
        window.worker = Object.assign(new EventTarget(), {
          registration: { showNotification: async () => {} },
          clients: { matchAll: async () => !window.isOpen ? [] : [{ postMessage: (data) =>
            navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data })) }] },
        });
        Object.defineProperty(window, "self", { value: window.worker, configurable: true });
        await import("./sw.js");
        Object.defineProperty(window, "self", { value: window, configurable: true });
      }
      const event = new Event("push");
      event.data = { json: () => (${JSON.stringify(message)}) };
      let done;
      event.waitUntil = (promise) => { done = promise; };
      window.worker.dispatchEvent(event);
      await done;
    })()`);

  test("lata's test notification brings what the settings need", async () => {
    const { notification, disconnected } = settings;
    const page = await connectedApp(null, () => ({
      status: 200,
      body: Buffer.from(JSON.stringify(disconnected)),
    }));
    await tap(page, "Settings");
    await page.heading("Settings");
    await push(page, notification);
    await page.until("document.body.innerText.includes('Sam Example')");
    // One from an older lata doesn't take it away.
    await push(page, { test: true, host: HOST });
    assert.deepEqual(await saved(page, "savedAccount"), notification.account);
    await tap(page, "Disconnect this phone");
    await page.heading("Disconnect this phone?");
    await tap(page, "Disconnect this phone");
    await page.heading("Phone disconnected");
    assert.doesNotMatch(await page.text(), /phone -- status/);
  });

  test("connecting again to the same Mac keeps the account, but not the key", async () => {
    const page = await connectedApp();
    // No reply came, and then an ordinary request arrived from that Mac.
    const requestFrom = async (host: string) => {
      await page.evaluate(
        `import("./saved.js").then(({ saveUnconfirmedHost }) => saveUnconfirmedHost(${JSON.stringify(host)}, "")).then(() => {})`,
      );
      // The app doesn't hear of it, or it would load again meanwhile.
      await push(page, { ...fixture.notification, host }, false);
    };
    await requestFrom(HOST);
    assert.deepEqual(await saved(page, "savedAccount"), account);
    assert.equal(await saved(page, "savedDisconnectKey"), null);
  });

  test("a test that arrives late changes nothing, and one without a card forgets it", async () => {
    const page = await connectedApp();
    const { notification } = settings;
    const { at } = notification;
    const details = async () => [
      await saved(page, "savedAccount"),
      await saved(page, "savedDisconnectKey"),
    ];
    const late = {
      ...notification,
      at: at - 1,
      account: { name: "Old", addresses: [] },
      disconnect: DISCONNECT,
    };
    await push(page, notification, false);
    await push(page, late, false);
    const kept = [notification.account, notification.disconnect];
    assert.deepEqual(await details(), kept);
    // Connecting again takes the key away, but the old one still can't return.
    await page.evaluate(
      `import("./saved.js").then(({ saveUnconfirmedHost }) => saveUnconfirmedHost(${JSON.stringify(HOST)}, "${"n".repeat(43)}")).then(() => {})`,
    );
    await push(page, late, false);
    assert.deepEqual(await details(), [notification.account, null]);
    // lata couldn't read Contacts, and then the user has no card any more.
    const { account: _, ...unread } = notification;
    await push(page, { ...unread, at: at + 1 }, false);
    assert.deepEqual(await details(), kept);
    await push(page, { ...notification, at: at + 2, account: null }, false);
    assert.deepEqual(await details(), [null, notification.disconnect]);
  });

  test("never disconnects with a key from before connecting again", async () => {
    const answers: string[] = [];
    const page = await chrome.open(
      "",
      (_, answer = "") => {
        answers.push(answer);
        return { status: 504 };
      },
      { before: CONNECTED_APP, passkeys: true },
    );
    await page.heading("Connect this phone");
    await page.evaluate(connected(account));
    await page.evaluate("void location.reload()");
    await page.heading("Nothing to approve");
    await tap(page, "Settings");
    await page.heading("Settings");
    await tap(page, "Connect to a different account");
    await page.heading("Connect this phone");
    // The same Mac keeps the push key, so the old connection stays.
    await page.evaluate(`{
      fake.clipboard = ${JSON.stringify(fixture.pairing.link)};
      const key = ${JSON.stringify(lataPairing?.pushKey)};
      const bytes = Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (each) => each.charCodeAt(0));
      fake.subscription.options.applicationServerKey = bytes.buffer;
    }`);
    await tap(page, "Paste");
    await page.heading("1. Turn on notifications");
    await tap(page, "Turn on notifications");
    await page.heading("2. Create a passkey");
    // Neither lata's reply nor its test arrives.
    await tap(page, "Create a passkey");
    await status(page, "Tap again to find out");
    assert.equal(answers.length, 1);
    await page.evaluate("void location.reload()");
    await page.heading("Nothing to approve");
    await askToDisconnect(page);
    await tap(page, "Disconnect this phone");
    await page.until("document.body.innerText.includes('phone -- test')");
    assert.equal(answers.length, 1);
    assert.equal(await saved(page, "pairedHost"), HOST);
    // The test brings a key that works, whichever connection lata has.
    await push(page, settings.notification, false);
    await tap(page, "Try again");
    await page.heading("Your Mac didn't confirm this");
    assert.deepEqual(JSON.parse(answers[1] ?? ""), settings.cancel);
  });

  test("the phone can let go of a Mac that is gone for good", async () => {
    const page = await connectedApp(account, () => ({ status: 503 }));
    await askToDisconnect(page);
    await tap(page, "Disconnect this phone");
    await page.heading("Your Mac didn't confirm this");
    assert.equal(await saved(page, "pairedHost"), HOST);
    await tap(page, "Disconnect only on this phone");
    await page.heading("Phone disconnected");
    assert.match(await page.text(), /phone -- status/);
    assert.equal(await page.evaluate("fake.subscription"), null);
    assert.equal(await saved(page, "savedAccount"), null);
    // A test that was on its way mustn't bring the user's details back.
    await push(page, settings.notification, false);
    for (const name of ["pairedHost", "savedAccount", "savedDisconnectKey"]) {
      assert.equal(await saved(page, name as "pairedHost"), null);
    }
  });

  test("takes details only for the connection that lata has now", async () => {
    const page = await connectedApp();
    const { notification } = settings;
    const { at, disconnect: current } = notification;
    const from = (id: string, sentAt: number) => ({
      ...notification,
      at: sentAt,
      account: { name: id.slice(0, 1), addresses: [] },
      disconnect: { ...current, id },
    });
    const start = (id: string) =>
      page.evaluate(
        `import("./saved.js").then(({ saveUnconfirmedHost }) => saveUnconfirmedHost(${JSON.stringify(HOST)}, "${id}")).then(() => {})`,
      );
    const name = async () => (await saved(page, "savedAccount"))?.name;
    const unconfirmed = () =>
      page.evaluate(
        "import('./saved.js').then(({ unconfirmedHost }) => unconfirmedHost()).then((host) => host ?? null)",
      );
    const [a, b, c] = ["a", "b", "c"].map((each) => each.repeat(43)) as [
      string,
      string,
      string,
    ];
    await start(a);
    await push(page, from(a, at), false);
    assert.equal(await name(), "a");
    assert.equal(await unconfirmed(), null);

    // The first one's test comes late. It says nothing about the second.
    await start(b);
    await push(page, from(a, at + 1), false);
    assert.equal(await unconfirmed(), HOST);
    // The Mac was set up again, and its clock is behind what it was.
    await push(page, from(b, 1000), false);
    assert.equal(await name(), "b");
    assert.equal(await unconfirmed(), null);
    await push(page, from(a, at + 2), false);
    assert.equal(await name(), "b");
    await push(page, from(b, 999), false);
    await push(page, from(b, 1001), false);
    assert.equal(await name(), "b");

    // An ordinary request doesn't say which it is for.
    await start(c);
    await push(page, fixture.notification, false);
    assert.equal(await unconfirmed(), HOST);
    await push(page, from(c, 500), false);
    assert.equal(await unconfirmed(), null);
    assert.equal(await name(), "c");
    await push(page, from(b, at), false);
    assert.equal(await name(), "c");
    assert.equal((await saved(page, "savedDisconnectKey"))?.id, c);
  });

  test("connecting to another Mac forgets the account", async () => {
    const page = await connectedApp();
    const names = ["savedAccount", "savedDisconnectKey", "pairedHost"] as const;
    const left = await page.evaluate(
      `import("./saved.js").then(async (saved) => {
        await saved.saveUnconfirmedHost("other.example.com", "");
        await saved.confirmHost("other.example.com");
        return Promise.all(${JSON.stringify(names)}.map((name) => saved[name]()));
      })`,
    );
    assert.deepEqual(left, [null, null, "other.example.com"]);
  });

  const askToDisconnect = async (page: Page) => {
    await tap(page, "Settings");
    await page.heading("Settings");
    await tap(page, "Disconnect this phone");
    await page.heading("Disconnect this phone?");
    assert.match(await page.text(), /npm run phone -- remove/);
  };

  test("disconnects only once the Mac has removed the phone", async () => {
    const confirmed = resultFor(DISCONNECT, "cancelled", 1);
    const forged = resultFor({ key: "f".repeat(43) }, "cancelled", 1);
    let reply: ReturnType<Hilo> = null;
    const sent: [string, string][] = [];
    const page = await connectedApp(account, (id, answer = "") => {
      sent.push([id, answer]);
      return reply;
    });
    await askToDisconnect(page);
    await tap(page, "Back");
    await page.heading("Nothing to approve");
    await askToDisconnect(page);
    for (const next of [
      { status: 503 },
      { status: 504 },
      { status: 403 },
      // hilo can't make it up.
      { status: 200, body: forged },
    ]) {
      reply = next;
      const before = sent.length;
      await tap(page, before ? "Try again" : "Disconnect this phone");
      while (sent.length === before) await pause(20);
      await page.heading("Your Mac didn't confirm this");
      await page.until(
        "[...document.querySelectorAll('button')].every((each) => each.ariaDisabled !== 'true')",
      );
      assert.equal(sent.length, before + 1);
      assert.equal(await saved(page, "pairedHost"), HOST);
      assert.ok(await page.evaluate("fake.subscription !== null"));
    }
    const { action, proof } = JSON.parse(sent[0]?.[1] ?? "");
    assert.equal(action, "cancel");
    assert.equal(
      proof,
      createHmac("sha256", Buffer.from(DISCONNECT.key, "base64url"))
        .update("cancel")
        .digest("base64url"),
    );
    assert.ok(sent[0]?.[0].includes(DISCONNECT.id));

    // The Mac sends nothing more, so it doesn't matter if this fails.
    await page.evaluate("void (fake.stuck = true)");
    // A request that arrives now doesn't stop it halfway.
    await page.evaluate(HOLD_REPLY);
    reply = { status: 200, body: confirmed };
    await tap(page, "Try again");
    await page.until("window.release");
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await pause(100);
    await page.evaluate("release()");
    await page.heading("Phone disconnected");
    assert.doesNotMatch(await page.text(), /phone -- status/);
    assert.equal(await saved(page, "pairedHost"), null);
    assert.equal(await saved(page, "savedAccount"), null);
    assert.equal(await latest(page), null);
    await page.evaluate("void location.reload()");
    await page.heading("Connect this phone");
    assert.deepEqual(page.problems, []);
  });

  test("a phone that the Mac doesn't know can still disconnect", async () => {
    const page = await connectedApp();
    await askToDisconnect(page);
    await tap(page, "Disconnect this phone");
    await page.heading("Phone disconnected");
    // hilo could have made that up, so the app doesn't say what the Mac knows.
    const text = await page.text();
    assert.match(text, /may not know.*phone -- remove.*phone -- status/s);
    assert.doesNotMatch(text, /Your Mac says/);
    assert.equal(await page.evaluate("fake.subscription"), null);
    // The user locks the phone to go to the Mac, and still needs the commands.
    await page.evaluate(`{
      window.stayed = true;
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }`);
    await pause();
    assert.equal(await page.evaluate("window.stayed"), true);
    assert.match(await page.text(), /phone -- status/);
  });

  test("doesn't say it is disconnected if notifications may go on", async () => {
    // The Mac says that it doesn't know the phone, without proof.
    const page = await connectedApp();
    await askToDisconnect(page);
    await page.evaluate("void (fake.stuck = true)");
    await tap(page, "Disconnect this phone");
    await status(page, "couldn't be turned off");
    assert.equal(await saved(page, "pairedHost"), HOST);
    await page.evaluate("void (fake.stuck = false)");
    await tap(page, "Disconnect this phone");
    await page.heading("Phone disconnected");
  });

  test("a request can't interrupt the phone while it connects", async () => {
    const { page } = await pairing([504]);
    await page.evaluate(HOLD_REPLY);
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await page.until("document.querySelector('.newer')");
    await page.evaluate("void (window.stayed = true)");
    await tap(page, "Create a passkey");
    await page.until("window.release");
    await tap(page, "Show the request");
    await page.until(
      "document.querySelector('.newer .status').textContent === 'Working…'",
    );
    await page.evaluate("release()");
    await status(page, "Tap again to find out");
    assert.equal(await page.evaluate("window.stayed"), true);
    await tap(page, "Show the request");
    await page.until("!window.stayed");
  });

  test("waits for lata's reply, whatever arrives meanwhile", async () => {
    const { page, confirm } = await pairing([504]);
    await page.evaluate(HOLD_REPLY);
    await page.evaluate("void (window.stayed = true)");
    await tap(page, "Create a passkey");
    await page.until("window.release");
    // A notification says that it worked, before the reply does.
    assert.equal(await confirm(HOST), true);
    await comeBack(page);
    await pause();
    assert.equal(await page.evaluate("window.stayed"), true);
    await page.evaluate("release()");
    // The made-up subscription is lost with the reload.
    await page.heading("Notifications are off");
  });

  test("a request during a failed disconnect is offered afterwards", async () => {
    const page = await connectedApp(account, () => ({ status: 503 }));
    await askToDisconnect(page);
    await page.evaluate(HOLD_REPLY);
    await tap(page, "Disconnect this phone");
    await page.until("window.release");
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await pause();
    await page.evaluate("release()");
    await page.heading("Your Mac didn't confirm this");
    await page.until("document.querySelector('.newer')");
    await tap(page, "Show the request");
    await page.heading("Couldn't get the request");
  });

  test("a request from before says nothing about connecting again", async () => {
    const page = await connectedApp();
    const change = (call: string) =>
      page.evaluate(`import("./saved.js").then((saved) => saved.${call})`);
    const isWaiting = () => change("unconfirmedHost()");
    await change(`saveUnconfirmedHost("${HOST}", "x")`);
    await push(page, fixture.notification, false);
    // Nor does a test from before, also if the app never knew its pairing.
    const { disconnect: _, ...test } = settings.notification;
    await push(page, test, false);
    assert.equal(await isWaiting(), HOST);
    // lata refuses. The request and the key still work.
    await change("forgetUnconfirmedHost()");
    assert.deepEqual(await saved(page, "savedDisconnectKey"), DISCONNECT);
    assert.ok(await latest(page));

    // This time it accepts, and that request needs the old passkey.
    await change(`saveUnconfirmedHost("${HOST}", "y")`);
    await change(`confirmHost("${HOST}", "y")`);
    assert.equal(await latest(page), null);
    assert.equal(await change("hasMissed()"), true);
  });

  test("a request stays on offer while the phone disconnects", async () => {
    const page = await connectedApp(account, () => ({
      status: 200,
      body: resultFor(DISCONNECT, "cancelled", 1),
    }));
    await askToDisconnect(page);
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await page.until("document.querySelector('.newer')");
    await page.evaluate(HOLD_REPLY);
    await tap(page, "Disconnect this phone");
    await page.until("window.release");
    await tap(page, "Show the request");
    await page.until(
      "document.querySelector('.newer .status').textContent === 'Working…'",
    );
    await page.evaluate("release()");
    await page.heading("Phone disconnected");
    assert.equal(await saved(page, "pairedHost"), null);

    const older = await connectedApp(null);
    await askToDisconnect(older);
    await saveLink(older, seal(content()).hash);
    await comeBack(older);
    await older.until("document.querySelector('.newer')");
    await tap(older, "Disconnect this phone");
    await older.until("document.body.innerText.includes('phone -- test')");
    await older.until("document.querySelector('.newer')");
  });

  test("a refused code leaves the earlier connection as it was", async () => {
    const page = await connectedApp();
    const change = (calls: string) =>
      page.evaluate(`import("./saved.js").then(async (saved) => { ${calls} })`);
    const start = `await saved.saveUnconfirmedHost("${HOST}", "x");`;
    const refuse = "await saved.forgetUnconfirmedHost();";
    const key = () => saved(page, "savedDisconnectKey");
    await change(start);
    assert.equal(await key(), null);
    await change(refuse);
    assert.deepEqual(await key(), DISCONNECT);
    // lata may have accepted the first of two, so the old key can't be trusted.
    await change(start + start + refuse);
    assert.equal(await key(), null);
  });

  test("opens a new request at once after connecting again", async () => {
    const link = JSON.stringify(fixture.pairing.link);
    const page = await chrome.open(
      "",
      (_, answer) =>
        answer === undefined
          ? { status: 404 }
          : {
              status: 200,
              body: Buffer.from(JSON.stringify(fixture.pairing.paired)),
            },
      { before: `${APP} fake.clipboard = ${link};`, passkeys: true },
    );
    await page.heading("Connect this phone");
    await tap(page, "Paste");
    await page.heading("1. Turn on notifications");
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await page.until("document.querySelector('.newer')");
    await tap(page, "Turn on notifications");
    await page.heading("2. Create a passkey");
    await tap(page, "Create a passkey");
    await page.heading("Connected");
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await page.heading("Nothing to approve here");
  });

  test("a phone from an older lata needs a test to disconnect", async () => {
    const page = await connectedApp(null);
    await askToDisconnect(page);
    await tap(page, "Disconnect this phone");
    await page.until("document.body.innerText.includes('phone -- test')");
    await tap(page, "Try again");
    await status(page, "hasn't arrived");
    assert.equal(await saved(page, "pairedHost"), HOST);
    // It may never come, such as if the phone was removed on the Mac.
    await page.evaluate("void (fake.stuck = true)");
    await tap(page, "Disconnect only on this phone");
    await status(page, "couldn't be turned off");
    assert.equal(await saved(page, "pairedHost"), HOST);
    await page.evaluate("void (fake.stuck = false)");
    await tap(page, "Disconnect only on this phone");
    await page.heading("Phone disconnected");
    assert.match(await page.text(), /phone -- status/);
    assert.equal(await saved(page, "pairedHost"), null);
    assert.equal(await page.evaluate("fake.subscription"), null);
  });

  test("says so if connecting again dropped a request", async () => {
    const missed = /may have dropped a request.*Check on your Mac/;
    const connectAgain = async (page: Page) => {
      await page.evaluate(
        `import("./saved.js").then(async (saved) => {
          await saved.saveUnconfirmedHost(${JSON.stringify(HOST)}, "x");
          await saved.confirmHost(${JSON.stringify(HOST)}, "x");
        })`,
      );
      await page.evaluate("void location.reload()");
      await page.heading("Nothing to approve");
    };
    const page = await connectedApp();
    await connectAgain(page);
    assert.doesNotMatch(await page.text(), missed);
    await saveLink(page, seal(content()).hash);
    await connectAgain(page);
    assert.match(await page.text(), missed);
    // Once is enough, but only once it was really there.
    await page.until(
      "import('./saved.js').then(({ hasMissed }) => hasMissed()).then((value) => !value)",
    );
    await page.evaluate("void location.reload()");
    await page.heading("Nothing to approve");
    await page.until(
      "import('./saved.js').then(({ hasMissed }) => hasMissed()).then((value) => !value)",
    );

    // The whole way, with a request that arrives in between.
    const link = JSON.stringify(fixture.pairing.link);
    const whole = await chrome.open(
      "",
      () => ({
        status: 200,
        body: Buffer.from(JSON.stringify(fixture.pairing.paired)),
      }),
      { before: `${APP} fake.clipboard = ${link};`, passkeys: true },
    );
    await whole.heading("Connect this phone");
    await tap(whole, "Paste");
    await whole.heading("1. Turn on notifications");
    await tap(whole, "Turn on notifications");
    await whole.heading("2. Create a passkey");
    await saveLink(whole, seal(content()).hash);
    await tap(whole, "Create a passkey");
    await whole.heading("Connected");
    assert.match(await whole.text(), missed);
    // The test arrives a moment later, and must not hide it.
    await push(whole, { test: true, host: HOST });
    await whole.heading("Notifications work");
    assert.match(await whole.text(), missed);
    // A new request makes it old news.
    await saveLink(whole, seal(content()).hash);
    assert.equal(
      await whole.evaluate(
        "import('./saved.js').then(({ hasMissed }) => hasMissed())",
      ),
      false,
    );
  });

  test("looking at the steps for another account changes nothing", async () => {
    const page = await connectedApp();
    await tap(page, "Settings");
    await page.heading("Settings");
    await tap(page, "Connect to a different account");
    await page.heading("Connect this phone");
    assert.match(await page.text(), /replaces the current connection/);
    await page.evaluate(
      `void (fake.clipboard = ${JSON.stringify(fixture.pairing.link)})`,
    );
    await tap(page, "Paste");
    await page.heading("1. Turn on notifications");
    await tap(page, "Back");
    await page.heading("Nothing to approve");
    assert.equal(await saved(page, "pairedHost"), HOST);
    assert.deepEqual(await saved(page, "savedAccount"), account);
  });

  test("a request takes the place of the settings, but not of connecting", async () => {
    const page = await connectedApp();
    await tap(page, "Settings");
    await page.heading("Settings");
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await page.heading("Nothing to approve here");

    const other = await connectedApp();
    await tap(other, "Settings");
    await other.heading("Settings");
    await tap(other, "Connect to a different account");
    await other.heading("Connect this phone");
    await saveLink(other, seal(content()).hash);
    await comeBack(other);
    await other.until("document.querySelector('.newer')");
    assert.match(await other.text(), /^Connect this phone/);
    assert.equal(
      await other.evaluate("document.querySelector('.notice').textContent"),
      "A request is waiting.",
    );
    // It is still offered in the next step.
    await other.evaluate(
      `void (fake.clipboard = ${JSON.stringify(fixture.pairing.link)})`,
    );
    await tap(other, "Paste");
    await other.heading("1. Turn on notifications");
    await other.until("document.querySelector('.newer')");
    await tap(other, "Show the request");
    await other.heading("Nothing to approve here");
  });

  test("a batch that is gone is forgotten", async () => {
    const { page, answerWith } = await pairedApp();
    answerWith(() => ({ status: 404 }));
    await saveLink(page, seal(content()).hash);
    await comeBack(page);
    await page.heading("Nothing to approve here");
    await page.until(
      "import('./saved.js').then(({ latestLink }) => latestLink()).then((link) => link === null)",
    );
  });

  test("a browser only explains how to install, and stores nothing", async () => {
    const { hash } = new URL(fixture.pairing.link);
    const page = await chrome.open(hash, () => ({ status: 404 }));
    await page.heading("Approve texts on this phone");
    assert.match(await page.text(), /Add to Home Screen/);
    assert.equal(page.lookups.length, 0);
    const stored = "indexedDB.databases().then((all) => all.length)";
    assert.equal(await page.evaluate(stored), 0);
    assert.deepEqual(page.problems, []);
  });

  test("shows nothing inside another page", async () => {
    const batch = seal(content([{ to: person(), text: "MARKER" }]));
    const page = await chrome.open(batch.hash, () => ({
      status: 200,
      body: batch.sealed,
    }));
    await page.heading("1 text to approve");
    // Any address of the site without the page's policy, which forbids frames.
    await page.evaluate("void (location.href = 'style.css')");
    await page.until("location.pathname === '/style.css' && document.body");
    await page.evaluate(`{
      const frame = document.createElement("iframe");
      frame.src = ${JSON.stringify(PAGE + batch.hash)};
      document.body.append(frame);
    }`);
    const inFrame = "document.querySelector('iframe').contentDocument";
    await page.until(
      `${inFrame}.querySelector("h1")?.textContent === "Open this page by itself"`,
    );
    const text = `${inFrame}.body.textContent`;
    assert.doesNotMatch(await page.evaluate(text), /MARKER|Approve \d/);
    assert.equal(page.lookups.length, 1);
  });
});

import assert from "node:assert/strict";
import {
  createDecipheriv,
  createHash,
  createPublicKey,
  hkdfSync,
  verify,
} from "node:crypto";
import { after, before, describe, test } from "node:test";
import { answerBatch, makeCancel, sendAnswer } from "../docs/answer.js";
import { openBatch } from "../docs/batch.js";
import { readNotification } from "../docs/notification.js";
import { readPairing, sendPairing } from "../docs/pair.js";
import { type Hilo, hasChrome, launch, PAGE } from "./browser.ts";
import fixture from "./fixtures/from-lata-push.json" with { type: "json" };
import { HOST, person, pushContent, resultFor, seal } from "./helpers.ts";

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
  const { link, title } = readNotification(fixture.notification);
  assert.equal(title, "3 texts to approve");
  assert.ok(link);
  assert.equal(link.at, fixture.notification.at);
  const sealed = Buffer.from(fixture.sealed, "base64");
  const result = await openBatch(link.hash, {
    fetch: async () => new Response(Uint8Array.from(sealed)),
  });
  assert.ok(result.kind === "batch" && "approval" in result);
  const { host, id, key } = fixture.notification;
  const { credential, texts } = fixture.content;
  assert.deepEqual(result.approval, { host, id, key, credential });
  assert.deepEqual(result.texts, texts);
  const { proof } = await makeCancel(result.approval);
  assert.equal(proof, fixture.cancel_proof);
});

test("warns if lata doesn't say which passkey to use", async () => {
  for (const credential of [undefined, "", 1, "a b"]) {
    const { hash, sealed } = seal({ ...pushContent(), credential }, HOST, 2);
    const result = await openBatch(hash, {
      fetch: async () => new Response(Uint8Array.from(sealed)),
    });
    assert.deepEqual(result, { kind: "warning" });
  }
});

test("always has something to show for a notification", () => {
  const working = readNotification({ test: true, host: HOST });
  assert.equal(working.link, null);
  assert.equal(working.host, HOST);
  assert.equal(readNotification({ test: true }).host, null);
  const good = fixture.notification;
  assert.equal(
    readNotification({ ...good, count: 1 }).title,
    "1 text to approve",
  );
  for (const bad of [
    null,
    "text",
    {},
    { ...good, v: 3 },
    { ...good, host: "mac.example.com/x" },
    { ...good, id: "short" },
    { ...good, count: "<b>" },
    { ...good, at: undefined },
  ]) {
    const { title, body, link } = readNotification(bad);
    assert.equal(link, null);
    assert.ok(title && body);
    assert.doesNotMatch(title, /<b>/);
  }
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
    seal(pushContent()).hash,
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
  assert.deepEqual(await send(cancelled), { kind: "done", count: 3 });
  const other = seal(pushContent(), HOST, 2);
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

/** Makes the page think that it was opened from the Home Screen. */
const APP = `
  Object.defineProperty(navigator, "standalone", { value: true });
  window.fake = { permission: "granted", subscription: null, clipboard: "" };
  Object.defineProperty(navigator, "clipboard", { value: {
    readText: async () => fake.clipboard,
  } });
  Object.defineProperty(window, "Notification", { value: {
    get permission() { return fake.permission; },
    requestPermission: async () => fake.permission,
  } });
  const pushManager = {
    getSubscription: async () => fake.subscription,
    subscribe: async ({ applicationServerKey }) => {
      fake.pushKey = applicationServerKey.length;
      fake.subscription ??= {
        options: { applicationServerKey: applicationServerKey.buffer },
        unsubscribe: async () => { fake.subscription = null; },
        toJSON: () => ({
          endpoint: "https://web.push.apple.com/x",
          keys: { p256dh: "P", auth: "A" },
        }),
      };
      return fake.subscription;
    },
  };
  const worker = new EventTarget();
  worker.register = async (address) => {
    if (fake.isBroken) throw new Error("no worker");
    fake.worker = String(address);
  };
  worker.ready = Promise.resolve({ pushManager });
  Object.defineProperty(navigator, "serviceWorker", { value: worker });
`;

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
    await page.heading("Pair this phone");
    await page.evaluate("void (fake.clipboard = 'something else')");
    await tap(page, "Paste");
    await page.until(
      "document.querySelector('.status').textContent.includes('Scan the code')",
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
    await page.heading("Paired");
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
    const batch = seal(pushContent(texts, credential.id), HOST, 2);
    const answers: string[] = [];
    answerWith((_, answer) => {
      if (answer === undefined) return { status: 200, body: batch.sealed };
      answers.push(answer);
      return { status: 200, body: resultFor(batch, "approved", 2) };
    });
    // A notification arrived while the app was in the background.
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("2 texts to approve");
    const text = await page.text();
    assert.ok(text.indexOf("Approve 2 texts") > text.indexOf("second"));
    assert.doesNotMatch(text, /Messages|reply/);

    await tap(page, "Approve 2 texts");
    await page.heading("Approved");
    assert.equal(answers.length, 1);
    const sent = JSON.parse(answers[0] ?? "");
    assert.equal(sent.action, "approve");
    assert.equal(sent.credential, credential.id);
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

  test("cancels without the passkey, and can try again", async () => {
    const { page, answerWith } = await pairedApp();
    const batch = seal(pushContent(), HOST, 2);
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
    const batch = seal(pushContent(undefined, credential.id), HOST, 2);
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
    const isIdle = "!document.querySelector('.actions button').disabled";
    for (const expected of [
      "nothing changed",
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
      seal(pushContent([{ to: person(), text }]), HOST, 2),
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
    const batch = seal(pushContent(), HOST, 2);
    const other = seal(pushContent(), HOST, 2);
    answerWith(() => ({ status: 200, body: other.sealed }));
    await saveLink(page, batch.hash);
    await comeBack(page);
    await page.heading("Don't approve this");
    const labels =
      "[...document.querySelectorAll('button')].map((each) => each.textContent)";
    assert.deepEqual(await page.evaluate(labels), ["Cancel"]);
    assert.doesNotMatch(await page.text(), /reply c/);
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
    const batch = seal(pushContent(texts, credential.id), HOST, 2);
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

  test("a newer batch waits until the user knows the result", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const [first, second] = ["first", "second"].map((text) =>
      seal(pushContent([{ to: person(), text }], credential.id), HOST, 2),
    ) as [ReturnType<typeof seal>, ReturnType<typeof seal>];
    answerWith((url, answer) => {
      if (answer !== undefined) {
        return { status: 200, body: resultFor(first, "approved", 1) };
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
    await page.heading("Approved");
    await comeBack(page);
    await page.until("document.querySelectorAll('.newer').length === 1");
    assert.match(await page.text(), /^Approved/);
    await tap(page, "Show the newer request");
    await page.until("document.body.innerText.includes('second')");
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
    assert.ok((await page.text()).includes(HOST));
    // It is only news once.
    await page.evaluate("void location.reload()");
    await page.heading("Notifications are off");
    assert.deepEqual(page.problems, []);
  });

  test("a test that arrives doesn't replace a batch or a result", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const batch = seal(pushContent(undefined, credential.id), HOST, 2);
    answerWith((_, answer) => ({
      status: 200,
      body: answer ? resultFor(batch, "approved", 1) : batch.sealed,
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
    await page.heading("Approved");
    await arrive();
    assert.match(await page.text(), /^Approved/);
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
    const batch = seal(pushContent(undefined, credential.id), HOST, 2);
    answerWith((_, answer) => ({
      status: 200,
      body: answer ? resultFor(batch, "approved", 1) : batch.sealed,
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
    assert.match(await away.text(), /^Approved/);
    // Now they have seen it.
    await setHidden(away, true);
    await setHidden(away, false);
    await away.heading(idle);
  });

  test("a result that came while the user was away stays until seen", async () => {
    const { page, credential, answerWith } = await pairedApp();
    const batch = seal(pushContent(undefined, credential.id), HOST, 2);
    answerWith((_, answer) => ({
      status: 200,
      body: answer ? resultFor(batch, "approved", 1) : batch.sealed,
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
    await saveLink(page, seal(pushContent(), HOST, 2).hash);
    await setHidden(false);
    await comeBack(page);
    await page.until("document.querySelector('.newer')");
    assert.match(await page.text(), /^Approved/);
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
      await page.heading("Pair this phone");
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
        `!document.querySelector('button').disabled && document.querySelector('.status').textContent.includes(${JSON.stringify(expected)})`,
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
    await first.create("didn't accept this code");
    await first.page.evaluate("void location.reload()");
    await first.page.heading("Pair this phone");

    const { page, paste, create, created } = await pairing([504, 403, 504]);
    await create("Tap again to find out");
    await create("get a new code");
    await tap(page, "Use a new code");
    await paste();
    await create("Tap again to find out");
    // One passkey does for both codes.
    assert.equal(await page.evaluate(created), 1);
  });

  test("a pairing without a reply is confirmed by a notification", async () => {
    const { page, create, confirm } = await pairing([504]);
    await create("Tap again to find out");
    await page.evaluate("void location.reload()");
    await page.heading("This phone may be paired");
    assert.ok((await page.text()).includes(HOST));
    assert.equal(await confirm("other.example.com"), false);
    await comeBack(page);
    await page.heading("This phone may be paired");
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
      "import('./saved.js').then(async ({ saveUnconfirmedHost, confirmHost }) => { await saveUnconfirmedHost('old.example.com'); await confirmHost('old.example.com'); })",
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
    await saveLink(page, seal(pushContent(), HOST, 2).hash);
    await comeBack(page);
    await page.heading("Couldn't get the texts");
    await tap(page, "Pair again");
    await page.heading("Pair this phone");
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
    await page.heading("Pair this phone");
    await tap(page, "Paste");
    await page.heading("1. Turn on notifications");
    await tap(page, "Turn on notifications");
    await page.until(
      "document.querySelector('.status').textContent.includes('Check your connection')",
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

  test("a batch that is gone is forgotten", async () => {
    const { page, answerWith } = await pairedApp();
    answerWith(() => ({ status: 404 }));
    await saveLink(page, seal(pushContent(), HOST, 2).hash);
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
    const batch = seal(
      pushContent([{ to: person(), text: "MARKER" }]),
      HOST,
      2,
    );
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

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import type { Recipient } from "../site/batch.js";
import { TRANSLATIONS } from "../site/i18n.js";
import en from "../site/locales/en.json" with { type: "json" };
import { type Hilo, hasChrome, launch } from "./browser.ts";
import {
  APP,
  attempt,
  CONNECTED_APP,
  connected,
  content,
  HOST,
  marked,
  person,
  resultFor,
  seal,
  senderContent,
} from "./helpers.ts";

const read = (name: string) => readFileSync(`site/${name}`, "utf8");
const replace = (name: string, from: string | RegExp, to: string) => {
  const source = read(name);
  const replaced = source.replace(from, () => to);
  assert.notEqual(replaced, source, name);
  return replaced;
};

/** The page as it would be with only this translation next to English. */
const withSpanish = (es: object) => ({
  "i18n.js": replace(
    "i18n.js",
    /TRANSLATIONS = \{[^}]*\}/,
    `TRANSLATIONS = { en, es: ${JSON.stringify(es)} }`,
  ),
});
const files = withSpanish(marked);

const holding =
  (batch: ReturnType<typeof seal>): Hilo =>
  (_, answer) =>
    answer === undefined
      ? { status: 200, body: batch.sealed }
      : { status: 200, body: resultFor(batch, "cancelled", 1) };

const LANG = "document.documentElement.lang";
/** What the page itself says, a line each. Not what others wrote, or commands. */
const LINES = `[...document.querySelectorAll("main :is(h1, p, button, span, li:not(:has(p)), div.to:not(:has(p)))")]
  .filter((each) => !each.matches(".text, .code, .who"))
  .flatMap((each) => each.textContent.split("\\n"))
  .filter((line) => line !== "")`;

const skip = hasChrome ? false : "Chrome isn't installed. Set CHROME_PATH.";

describe("the language, in Chrome", { skip }, () => {
  let chrome: Awaited<ReturnType<typeof launch>>;
  before(async () => {
    chrome = await launch({ headless: true });
  });
  after(() => chrome?.close());

  type Page = Awaited<ReturnType<typeof chrome.open>>;
  const assertAllMarked = async (page: Page) => {
    const lines: string[] = await page.evaluate(LINES);
    assert.ok(lines.length > 0);
    for (const line of lines) assert.match(line, /^«.*»$/);
  };

  const group: Recipient = {
    kind: "group",
    members: [
      { name: "Ana", handle: "+15550100001" },
      { name: null, handle: "+15550100002" },
    ],
    last_used: "2026-12-01",
    title: "Weekend",
  };

  test("a request is in lata's language, whatever the browser's is", async () => {
    const texts = [
      { to: person("Ana"), text: "hola" },
      { to: person(null), text: "hola" },
      { to: group, text: "hola" },
      { to: { kind: "missing_group" } as const, text: "hola" },
    ];
    const from = { ...content(texts), also_allows: 10, language: "es-MX" };
    const batch = seal(from);
    const page = await chrome.open(batch.hash, holding(batch), { files });
    await page.heading("«4 texts to approve»");
    await assertAllMarked(page);
    assert.equal(await page.evaluate(LANG), "es-MX");
    assert.equal(await page.evaluate("document.title"), "«Texts to approve»");
    const text = await page.text();
    // Mexico's date, and not the day before in any time zone.
    assert.match(text, /«Last used 1 dic 2026»/);
    assert.match(text, /Expires .*\bene\b.*2030/);
    // A name is still kept apart from what is around it.
    const names =
      "[...document.querySelectorAll('.to bdi')].map((each) => each.textContent)";
    assert.deepEqual(await page.evaluate(names), [
      "Ana",
      "+15550100001",
      "+15550100001",
      "Ana",
      "+15550100001",
      "+15550100002",
      "1 dic 2026",
      "Weekend",
    ]);
    assert.deepEqual(page.problems, []);
  });

  test("so are the choice to allow someone, and the answer", async () => {
    for (const to of [person("Ana"), person(null), group]) {
      const texts = [{ to, text: "hola" }];
      const batch = seal({
        ...content(texts),
        offers_allow: true,
        language: "es",
      });
      const page = await chrome.open(batch.hash, holding(batch), { files });
      await page.heading("«1 text to approve»");
      await assertAllMarked(page);
      await page.evaluate("document.querySelector('.allow input').click()");
      await page.evaluate("document.querySelector('.secondary').click()");
      await page.heading("«Cancelled»");
      await assertAllMarked(page);
      assert.match(await page.text(), /still need to confirm/);
    }
  });

  test("so is a sender", async () => {
    const texts = { direct: 2, groups: 1, last_at: "2026-01-02T03:04:05.000Z" };
    const from = { ...senderContent(), texts, language: "es" };
    const request = seal(from, HOST, 3);
    const page = await chrome.open(request.hash, holding(request), { files });
    await page.heading("«Allow this sender?»");
    await assertAllMarked(page);
    assert.match(await page.text(), /Last text: .*\bene\b.*2026/);
  });

  test("before that it is the browser's, or else English", async () => {
    for (const [languages, heading, lang] of [
      ["de,es-ES,en", "«Nothing to show here»", "es-ES"],
      ["de", "Nothing to show here", "en"],
      ["zh-TW", "Nothing to show here", "en"],
    ] as const) {
      const page = await chrome.open("", () => null, { files, languages });
      await page.heading(heading);
      assert.equal(await page.evaluate(LANG), lang);
    }
  });

  test("a request from an older lata is in the browser's language", async () => {
    const batch = seal(content());
    const options = { files, languages: "es" };
    const page = await chrome.open(batch.hash, holding(batch), options);
    await page.heading("«1 text to approve»");
  });

  test("the app remembers the language that lata used last", async () => {
    const page = await chrome.open("", () => null, { files, before: APP });
    await page.heading("Connect this phone");
    await page.evaluate(
      `import("./saved.js").then(({ saveLanguage }) => saveLanguage("es-MX")).then(() => location.reload())`,
    );
    await page.heading("«Connect this phone»");
    await assertAllMarked(page);
    assert.equal(await page.evaluate(LANG), "es-MX");
  });

  test("is all in English if a translation lacks something", async () => {
    const { pair: _, ...es } = marked;
    const batch = seal({ ...content(), language: "es" });
    const page = await chrome.open(batch.hash, holding(batch), {
      files: withSpanish(es),
    });
    await page.heading("1 text to approve");
    assert.doesNotMatch(await page.text(), /«/);
    assert.equal(await page.evaluate(LANG), "en-US");
  });

  test("every language fits on a small screen", async () => {
    for (const [language, texts] of Object.entries(TRANSLATIONS)) {
      const batch = seal({
        ...content([{ to: group, text: "hola" }]),
        offers_allow: true,
        language,
      });
      const more = seal({ ...content(), also_allows: 10, language });
      const sender = seal({ ...senderContent(), language }, HOST, 3);
      const other = seal(content());
      const pairing = `#pair/2/${HOST}/${"a".repeat(43)}/${"b".repeat(87)}`;
      const titles = texts.page ?? {};
      const forOne = titles.batchTitle_one ?? titles.batchTitle_other ?? "";
      const one = forOne.replace("{{count}}", "1");
      for (const [hash, hilo, heading] of [
        [batch.hash, holding(batch), one],
        [more.hash, holding(more), one],
        [sender.hash, holding(sender), titles.senderTitle],
        [batch.hash, holding(other), titles.dontApproveTitle],
        [pairing, holding(other), titles.installTitle],
      ] as const) {
        const page = await chrome.open(hash, hilo, { languages: language });
        await page.heading(heading ?? "");
        await page.resize(320);
        await page.until("innerWidth === 320");
        // It would be withdrawn if it didn't fit.
        await page.heading(heading ?? "");
        const width = "document.documentElement.scrollWidth";
        assert.equal(
          await page.evaluate(width),
          320,
          `${language}: ${heading}`,
        );
        assert.deepEqual(page.problems, []);
      }
    }
  });

  test("so does the app, in every language", async () => {
    // Long, as a real email can be, and with nowhere to break the line.
    const long = {
      name: "Maximiliana Example-Longname",
      addresses: ["+16175550109", `${"sam".repeat(20)}@example.com`],
    };
    await Promise.all(
      Object.entries(TRANSLATIONS).map(async ([language, { page: titles }]) => {
        const page = await chrome.open("", () => ({ status: 404 }), {
          before: CONNECTED_APP,
          languages: language,
        });
        const check = async (heading = "") => {
          await page.heading(heading);
          const width = "document.documentElement.scrollWidth";
          assert.equal(
            await page.evaluate(width),
            320,
            `${language}: ${heading}`,
          );
        };
        const tap = (label = "") =>
          page.evaluate(
            `void [...document.querySelectorAll("button")].find((each) => each.textContent === ${JSON.stringify(label)}).click()`,
          );
        await page.heading(titles?.connectTitle ?? "");
        await page.resize(320);
        await page.until("innerWidth === 320");
        await check(titles?.connectTitle);
        await page.evaluate(connected(long, language));
        await page.evaluate("void location.reload()");
        await check(titles?.idleTitle);
        await tap(titles?.settings);
        await check(titles?.settings);
        await tap(titles?.connectOther);
        await check(titles?.connectTitle);
        await tap(titles?.back);
        await check(titles?.idleTitle);
        await tap(titles?.settings);
        await check(titles?.settings);
        await tap(titles?.disconnect);
        await check(titles?.disconnectTitle);
        // Without a key, which is the longer way.
        await page.evaluate(
          `import("./saved.js").then(({ forgetPairing, saveAttempt, confirmHost }) => forgetPairing().then(() => saveAttempt(${attempt("p")})).then(() => confirmHost("${HOST}", "p"))).then(() => {})`,
        );
        await tap(titles?.disconnect);
        await page.until(
          `document.body.innerText.includes(${JSON.stringify(titles?.disconnectOnly)})`,
        );
        await check(titles?.disconnectTitle);
        await tap(titles?.disconnectOnly);
        await check(titles?.disconnectedTitle);
        // The code for the Mac, also with text three times as large.
        await page.evaluate(
          `import("./saved.js").then(async ({ saveCode, saveAttempt }) => {
            const passkey = { id: "a", public_key: "b" };
            await saveAttempt({ host: "x.example.com", id: "p", passkey });
            await saveCode({ code: "482913", pairing: "p", passkey });
          })`,
        );
        await page.evaluate("void location.reload()");
        await check(titles?.codeTitle);
        await page.evaluate(
          "void (document.documentElement.style.fontSize = '300%')",
        );
        assert.ok(
          await page.evaluate(
            "[...document.querySelectorAll('.digits span')].every((each) => each.getBoundingClientRect().right <= 320)",
          ),
          language,
        );
        assert.deepEqual(page.problems, []);
      }),
    );
  });

  /** The titles of what is there for browsers that can't run the page. */
  const failed = Object.values(TRANSLATIONS).map(
    (texts) => texts.index?.failedTitle ?? "",
  );

  test("says in every language that it can't open", async () => {
    const batch = seal(content());
    const cases: Record<string, string | null>[] = [
      { "page.js": null },
      { "i18next.js": null },
      { "locales/en.json": null },
      { "page.js": "const = ;" },
      // An older copy, which lacks a text.
      { "locales/en.json": JSON.stringify({ ...en, page: {} }) },
    ];
    for (const broken of cases) {
      const page = await chrome.open(batch.hash, holding(batch), {
        files: broken,
      });
      await page.until("document.querySelector('.failed.now')");
      const text = await page.text();
      for (const title of failed) assert.ok(text.includes(title));
      assert.doesNotMatch(text, /Opening|hola/);
    }
  });

  test("says so after a moment if start.js can't run", async () => {
    const style = { "style.css": replace("style.css", "10s", "1s") };
    const shown = `getComputedStyle(document.querySelector(".failed")).visibility`;
    // One at a time, because Chrome doesn't animate a page behind another.
    for (const options of [
      { noScripts: true, files: style },
      { files: { ...style, "start.js": null } },
    ]) {
      const page = await chrome.open("", () => null, options);
      // Only once the stylesheet is there.
      await page.until(`${shown} === "hidden"`);
      await page.until(`${shown} === "visible"`);
      const text = await page.text();
      for (const title of failed) assert.ok(text.includes(title));
    }
  });

  const isFailedHidden = "document.querySelector('.failed').hidden";

  test("says so if loading never ends, until the page opens", async () => {
    const loaded = Promise.withResolvers<string>();
    const page = await chrome.open("", () => null, {
      files: {
        "page.js": loaded.promise,
        "start.js": replace("start.js", "30000", "1000"),
        // The style sheet alone would show it at once.
        "style.css": replace("style.css", "10s", "0s"),
      },
    });
    await page.until(isFailedHidden);
    assert.match(await page.text(), /Opening/);
    await page.until(`!${isFailedHidden}`);
    const text = await page.text();
    for (const title of failed) assert.ok(text.includes(title));
    loaded.resolve(read("page.js"));
    await page.heading("Nothing to show here");
    assert.equal(await page.evaluate(isFailedHidden), true);
  });

  test("says so if the storage never answers", async () => {
    const page = await chrome.open("", () => null, {
      before: `${APP} IDBFactory.prototype.open = () => ({});`,
      files: { "start.js": replace("start.js", "30000", "300") },
    });
    await page.until(`!${isFailedHidden}`);
    assert.match(await page.text(), /Opening/);
  });

  test("waits longer for the request, which has its own limit", async () => {
    const batch = seal(content());
    const page = await chrome.open(batch.hash, holding(batch), {
      before: `{
        const get = fetch;
        const held = new Promise((resolve) => { window.release = resolve; });
        window.fetch = async (...args) => { await held; return get(...args); };
      }`,
      files: { "start.js": replace("start.js", "30000", "300") },
    });
    await page.until("document.querySelector('main.loading')");
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 600))");
    assert.equal(await page.evaluate(isFailedHidden), true);
    await page.evaluate("window.release()");
    await page.heading("1 text to approve");
  });

  test("doesn't say so if the page works", async () => {
    const page = await chrome.open("", () => null);
    await page.heading("Nothing to show here");
    const height = "document.querySelector('.failed').offsetHeight";
    assert.equal(await page.evaluate(height), 0);
  });
});

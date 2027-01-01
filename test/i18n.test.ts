import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { test } from "node:test";
import { createTexts, TRANSLATIONS, type Translation } from "../site/i18n.js";
import en from "../site/locales/en.json" with { type: "json" };
import { languageOf, readNotification } from "../site/notification.js";
import confirming from "./fixtures/from-lata-code.json" with { type: "json" };
import { english, HOST, marked } from "./helpers.ts";
import notes from "./notes.json" with { type: "json" };

/** Every translation, also one that isn't used yet. */
const languages = globSync("site/locales/*.json").map((path) =>
  basename(path, ".json"),
);
const read = (language: string): Translation =>
  JSON.parse(readFileSync(`site/locales/${language}.json`, "utf8"));

const PLURAL = /_(zero|one|two|few|many|other)$/;
const flatten = (texts: Translation) =>
  Object.entries(texts).flatMap(([file, entries]) =>
    Object.entries(entries).map(
      ([key, text]) => [`${file}.${key}`, text] as const,
    ),
  );
const withoutPlural = (texts: Translation) =>
  [...new Set(flatten(texts).map(([key]) => key.replace(PLURAL, "")))].sort();
const placeholders = (text: string) =>
  [...text.matchAll(/{{(\w+)}}/g)].map(([, name]) => name).sort();

test("the copy of i18next is exactly the package, with its license", () => {
  for (const [copy, original] of [
    ["i18next.js", "dist/esm/i18next.js"],
    ["i18next-LICENSE.txt", "LICENSE"],
  ]) {
    assert.ok(
      readFileSync(`site/${copy}`).equals(
        readFileSync(`node_modules/i18next/${original}`),
      ),
      copy,
    );
  }
  const { devDependencies } = JSON.parse(readFileSync("package.json", "utf8"));
  assert.match(devDependencies.i18next, /^\d+\.\d+\.\d+$/);
});

test("every language has the same texts as English", () => {
  const source = new Map<string, string>(flatten(en));
  for (const language of languages) {
    const texts = read(language);
    assert.deepEqual(withoutPlural(texts), withoutPlural(en), language);
    const forms = new Intl.PluralRules(language)
      .resolvedOptions()
      .pluralCategories.toSorted();
    const found = new Map<string, string[]>();
    for (const [key, text] of flatten(texts)) {
      const where = `${language}: ${key}`;
      assert.notEqual(text.trim(), "", where);
      const base = key.replace(PLURAL, "");
      const form = PLURAL.exec(key)?.[1];
      if (form) found.set(base, [...(found.get(base) ?? []), form]);
      const wanted = placeholders(
        source.get(form ? `${base}_other` : key) ?? "",
      ).filter(
        // "Texted you once" needs no number.
        (name) =>
          form !== "one" || name !== "count" || text.includes("{{count}}"),
      );
      assert.deepEqual(placeholders(text), wanted, where);
    }
    for (const [base, some] of found) {
      assert.deepEqual(some.sort(), forms, `${language}: ${base}`);
    }
  }
});

test("a group's name stays in quotes that it can't close", () => {
  for (const language of languages) {
    // lata takes only these quotes out of the name.
    assert.ok(read(language).page?.groupName?.includes('"{{title}}"'));
  }
});

test("follows the glossary's punctuation", () => {
  for (const [key, text] of flatten(read("fr"))) {
    assert.doesNotMatch(text, /'|[^\xa0][:;?!»]|«[^\xa0]/, key);
  }
  const mixed = /[,;:?!()]|\p{Script=Han}[a-z\d]|[a-z\d]\p{Script=Han}/iu;
  for (const [key, text] of flatten(read("zh-Hans"))) {
    assert.doesNotMatch(text.replaceAll(/{{\w+}}/g, "x"), mixed, key);
  }
  for (const [key, text] of flatten(read("es"))) {
    const count = (mark: string) => text.split(mark).length;
    assert.equal(count("¿"), count("?"), key);
    assert.equal(count("¡"), count("!"), key);
  }
});

test("uses no wording that the glossary rules out", () => {
  // Apple's names for Undo Send, its word for a filter in Chinese, and
  // "pair" for connecting a phone.
  const never: Record<string, RegExp> = {
    en: /\bpair/i,
    es: /deshacer envío|cancelar envío|enl[aá]z/i,
    fr: /annuler l[’']envoi|jumel/i,
    "zh-Hans": /撤回|过滤器|配对/,
  };
  // A button has to name what it cancels.
  const bareCancel = /^(cancelar|annuler|取消)$/i;
  for (const [language, pattern] of Object.entries(never)) {
    const texts = Object.values(TRANSLATIONS[language] ?? {});
    assert.ok(texts.length > 0);
    for (const [key, text] of texts.flatMap((file) => Object.entries(file))) {
      const where = `${language}: ${key}`;
      assert.doesNotMatch(text, pattern, where);
      assert.doesNotMatch(text.trim(), bareCancel, where);
    }
  }
});

test("each file uses only its own texts, and all of them", () => {
  const files = Object.keys(en).join("|");
  const used = globSync("site/*.js")
    .filter((path) => basename(path) !== "i18next.js")
    .flatMap((path) => {
      const source = readFileSync(path, "utf8");
      const keys = source.matchAll(
        new RegExp(`"((?:${files})\\.(?!js")\\w+)"`, "g"),
      );
      return [...keys].map(([, key = ""]) => {
        const [file] = key.split(".");
        // page.js puts together what the others only have texts for.
        const isOwn = file === basename(path, ".js");
        assert.ok(isOwn || basename(path) === "page.js", `${path}: ${key}`);
        return key;
      });
    });
  const inHtml = Object.keys(en.index).map((key) => `index.${key}`);
  assert.deepEqual(
    [...new Set([...used, ...inHtml])].sort(),
    withoutPlural(en),
  );
  assert.deepEqual(withoutPlural(notes), withoutPlural(en));
});

test("index.html says in every language that it can't open", () => {
  const html = readFileSync("site/index.html", "utf8").replaceAll(/\s+/g, " ");
  const sections = [...html.matchAll(/<section lang="([^"]+)">/g)];
  assert.deepEqual(
    sections.map(([, language]) => language).sort(),
    Object.keys(TRANSLATIONS).sort(),
  );
  for (const [language, texts] of Object.entries(TRANSLATIONS)) {
    const { failedTitle, failedText } = texts.index ?? {};
    const section = `<section lang="${language}"> <h2>${failedTitle}</h2> <p>${failedText}</p> </section>`;
    assert.ok(html.includes(section), language);
  }
});

const translations = {
  en,
  es: marked,
  fr: marked,
  // It has one form for every number.
  "zh-Hans": Object.fromEntries(
    Object.entries(marked).map(([file, entries]) => [
      file,
      Object.fromEntries(
        Object.entries(entries).filter(([key]) => !/_(one|many)$/.test(key)),
      ),
    ]),
  ),
};

test("chooses the first language that has a translation", () => {
  for (const [preferred, language, isMarked] of [
    [["en-US", "es"], "en-US", false],
    [["es-MX"], "es-MX", true],
    [["de-DE", "fr-CA", "en"], "fr-CA", true],
    [["zh-CN"], "zh-CN", true],
    // The phone's region, but only for the same language.
    [["en", "es-MX", "en-GB"], "en-GB", false],
    [["zh-Hans", "zh-TW", "zh-SG"], "zh-SG", true],
    [["es", "en-GB"], "es", true],
    [["en-US", "en-GB"], "en-US", false],
    // Traditional, which is not the same.
    [["zh-TW", "es"], "es", true],
    [["zh-Hant-US"], "en", false],
    [["", "not a tag", "fr"], "fr", true],
    [["de"], "en", false],
    [[], "en", false],
    // Another calendar or other digits could mislead.
    [["es-MX-u-ca-buddhist-nu-thai"], "es-MX", true],
  ] as const) {
    const texts = createTexts(preferred, translations);
    assert.equal(texts.language, language);
    assert.equal(texts.t("page.allow"), isMarked ? "«Allow»" : "Allow");
  }
});

test("uses the plural forms of the language", () => {
  const { t } = createTexts(["es"], translations);
  assert.equal(t("page.approve", { count: 1 }), "«Approve 1 text»");
  assert.equal(t("page.approve", { count: 2 }), "«Approve 2 texts»");
  const chinese = createTexts(["zh-CN"], translations);
  assert.equal(chinese.t("page.approve", { count: 1 }), "«Approve 1 texts»");
});

test("never shows a language that lacks something", () => {
  const { page, ...others } = marked;
  const { warningText: _, ...withoutText } = page ?? {};
  const { approve_many: __, ...withoutForm } = page ?? {};
  for (const es of [
    others,
    { ...marked, page: withoutText },
    { ...marked, page: withoutForm },
    { ...marked, page: { ...page, warningText: "" } },
  ]) {
    const { t, language } = createTexts(["es", "fr"], { en, es, fr: marked });
    assert.equal(language, "fr");
    assert.equal(t("page.allow"), "«Allow»");
    assert.equal(createTexts(["es"], { en, es }).language, "en");
  }
});

test("fails instead of showing a key or a placeholder", () => {
  const { allow: _, ...page } = en.page;
  const { t } = createTexts(["en"], { en: { ...en, page } });
  assert.throws(() => t("page.allow"), /No text/);
  assert.throws(() => t("page.person", { name: "Ana" }), /No handle/);
});

test("names are shown as they are, whatever they contain", () => {
  for (const name of [
    "{{handle}}",
    "{{count}}",
    "$t(page.allow)",
    "$t(page.person, {'name': 'Mom'})",
    "$& $1 $$",
    "<b>&amp;</b>",
    "",
  ]) {
    const values = { name, handle: "+15550100001" };
    assert.equal(
      english.t("page.toPerson", values),
      `To: ${name} (+15550100001)`,
    );
    assert.deepEqual(english.sentence("page.toPerson", values), [
      "To: ",
      name,
      " (",
      "+15550100001",
      ")",
    ]);
  }
});

test("a notification is in the language that lata sent", () => {
  const spanish = createTexts(["es"], translations);
  for (const message of [
    { test: true, host: HOST },
    { v: 3, at: 1, host: HOST, id: "a".repeat(43), key: "b".repeat(43) },
    { v: 9 },
    confirming.notification,
    { stopped: true, pairing: confirming.id },
    { stopped: true, another: true, pairing: confirming.id },
  ]) {
    const { title, body } = readNotification(message, spanish);
    assert.match(title, /^«.*»$/);
    assert.match(body, /^«.*»$/);
  }
  assert.equal(languageOf({ language: "es-MX" }), "es-MX");
  for (const message of [null, {}, "text", { language: 1 }]) {
    assert.equal(languageOf(message), null);
  }
});

test("shows a notification even if nothing can be stored", async () => {
  const listeners = new Map<string, (event: object) => void>();
  const shown: { title: string; lang: string }[] = [];
  // Node has no indexedDB, so all that is saved fails.
  Object.assign(globalThis, {
    self: {
      addEventListener: (type: string, act: (event: object) => void) =>
        listeners.set(type, act),
      registration: {
        showNotification: async (title: string, { lang }: { lang: string }) =>
          shown.push({ title, lang }),
      },
    },
  });
  await import("../site/sw.js");
  const push = async (json: () => unknown) => {
    let done: unknown;
    const waitUntil = (promise: unknown) => {
      done = promise;
    };
    listeners.get("push")?.({ data: { json }, waitUntil });
    await done;
    return shown.pop();
  };
  const test = { test: true, host: HOST };
  const title = "Notifications work";
  assert.deepEqual(await push(() => ({ ...test, language: "en-GB" })), {
    title,
    lang: "en-GB",
  });
  assert.equal((await push(() => test))?.title, title);
  const damaged = await push(() => {
    throw new SyntaxError("x");
  });
  assert.equal(damaged?.title, "Something is waiting for approval");
  // Storage that never answers must not hold it up either.
  Object.assign(globalThis, { indexedDB: { open: () => ({}) } });
  listeners.get("push")?.({ data: { json: () => test }, waitUntil() {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shown.pop()?.title, title);
});

test("lists a translation for someone to check", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["test/translations.ts", ...args], {
      encoding: "utf8",
    });
  for (const language of languages) {
    const { status, stdout } = run(language);
    assert.equal(status, 0);
    const rows = stdout.trim().split("\n").length - 2;
    assert.equal(rows, flatten(read(language)).length, language);
    assert.doesNotMatch(stdout, /\*\*Missing/, language);
  }
  assert.equal(run("../en").status, 2);
  assert.equal(run("xx").status, 1);
});

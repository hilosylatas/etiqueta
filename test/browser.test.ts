import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Recipient } from "../site/batch.js";
import { type Hilo, hasChrome, launch } from "./browser.ts";
import { content, HOST, person, seal, senderContent } from "./helpers.ts";

/** A hilo that has these batches and no others. */
const holding =
  (...batches: ReturnType<typeof seal>[]): Hilo =>
  (url) => {
    const found = batches.find(
      ({ host, id }) => url === `https://${host}/approval/${id}`,
    );
    return found ? { status: 200, body: found.sealed } : { status: 404 };
  };

const skip = hasChrome ? false : "Chrome isn't installed. Set CHROME_PATH.";

describe("in Chrome", { skip }, () => {
  let chrome: Awaited<ReturnType<typeof launch>>;
  before(async () => {
    chrome = await launch({ headless: true });
  });
  after(() => chrome?.close());

  /** The names and texts, as the user sees them. */
  const SHOWN = `[...document.querySelectorAll("ol > li")].map((card) => ({
    to: card.querySelector(".to").innerText,
    text: card.querySelector(".text").innerText,
  }))`;

  test("shows every recipient and text, then how to answer", async () => {
    const texts = Array.from({ length: 100 }, (_, index) => ({
      to: person(`Person ${index}`, `+1555010${index}`),
      text: `one ${index}\n\n  two`,
    }));
    const batch = seal(content(texts));
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("100 texts to approve");
    const expected = texts.map(({ text }, index) => ({
      to: `To: Person ${index} (+1555010${index})`,
      text,
    }));
    assert.deepEqual(await page.evaluate(SHOWN), expected);
    const text = await page.text();
    assert.match(text, /100 of 100/);
    assert.ok(text.includes(HOST));
    assert.ok(text.indexOf("Approve 100 texts") > text.indexOf("one 99"));
    assert.match(text, /Expires .*2030/);
    assert.equal(page.lookups.length, 1);
    assert.deepEqual(page.problems, []);
  });

  test("says what else approving allows, before how to answer", async () => {
    const text = "last text";
    for (const [also_allows, expected] of [
      [undefined, null],
      [
        1,
        "Approving this also lets AI agents send 1 more text without asking you.",
      ],
      [
        10,
        "Approving this also lets AI agents send 10 more texts without asking you.",
      ],
    ] as const) {
      const from = content([{ to: person(), text }]);
      const batch = seal({ ...from, also_allows });
      const page = await chrome.open(batch.hash, holding(batch));
      await page.heading("1 text to approve");
      const shown = await page.text();
      if (expected === null) {
        assert.doesNotMatch(shown, /also lets/);
        continue;
      }
      assert.ok(shown.indexOf(expected) > shown.indexOf(text));
      assert.ok(shown.indexOf("Approve 1 text") > shown.indexOf(expected));
    }
  });

  const DONT_ASK = "Don't ask me again when sending messages to";

  test("offers to allow the recipient, off and before how to answer", async () => {
    const group: Recipient = {
      kind: "group",
      members: [{ name: "Ana", handle: "+15550100001" }],
      last_used: null,
      title: "Not to be trusted",
    };
    for (const [to, label, note] of [
      [
        person("Ana Ruiz"),
        "Ana Ruiz",
        "If you check the box, any AI agent will be able to text +1 555 010 0001 without your approval.",
      ],
      [
        person(null),
        "+1 555 010 0001",
        "Not in your contacts. If you check the box, any AI agent will be able to text this number without your approval.",
      ],
      [
        person(null, "ana@example.com"),
        "ana@example.com",
        "Not in your contacts. If you check the box, any AI agent will be able to text this address without your approval.",
      ],
      [
        person(""),
        "+1 555 010 0001",
        "Not in your contacts. If you check the box, any AI agent will be able to text this number without your approval.",
      ],
      [
        group,
        "this group",
        "If you check the box, any AI agent will be able to text this group without your approval, even if someone new joins.",
      ],
    ] as const) {
      const from = content([{ to, text: "last text" }]);
      const batch = seal({ ...from, offers_allow: true });
      const page = await chrome.open(batch.hash, holding(batch));
      await page.heading("1 text to approve");
      const shown = await page.text();
      const parts = [
        "last text",
        `${DONT_ASK} ${label}`,
        note,
        "Approve 1 text",
      ];
      const places = parts.map((part) => shown.indexOf(part));
      assert.ok(places.every((place, i) => place > (places[i - 1] ?? 0)));
      const box = "document.querySelector('.allow input')";
      assert.equal(await page.evaluate(`${box}.checked`), false);
      const described = `document.getElementById(${box}.getAttribute("aria-describedby")).textContent`;
      assert.equal(await page.evaluate(described), note);
      assert.deepEqual(page.problems, []);
    }
  });

  test("offers nothing if lata doesn't", async () => {
    const batch = seal(content());
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("1 text to approve");
    assert.ok(!(await page.text()).includes(DONT_ASK));
    assert.equal(await page.evaluate("document.querySelector('input')"), null);
  });

  test("refuses the text if whom it would allow is cut off", async () => {
    const batch = seal({ ...content(), offers_allow: true });
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("1 text to approve");
    await page.evaluate(
      "void (document.querySelector('.allow span').style.cssText = 'white-space: nowrap; font-size: 60px')",
    );
    await page.heading("Don't approve this");
  });

  test("HTML in a name or text stays text", async () => {
    const html = `</p></li></ol><img src=x onerror=alert(1)><script>alert(1)</script><a href="javascript:alert(1)">x</a>&lt;`;
    const batch = seal(content([{ to: person(html), text: html }]));
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("1 text to approve");
    assert.deepEqual(await page.evaluate(SHOWN), [
      { to: `To: ${html} (+15550100001)`, text: html },
    ]);
    const added =
      "document.querySelectorAll('main :is(img, script, a)').length";
    assert.equal(await page.evaluate(added), 0);
    assert.deepEqual(page.problems, []);
  });

  test("the policy blocks HTML and other sites, even if the page is wrong", async () => {
    const page = await chrome.open("", holding());
    await page.heading("Nothing to show here");
    await assert.rejects(
      page.evaluate("document.body.innerHTML = '<b>x</b>'"),
      /TrustedHTML/,
    );
    const blocked = await page.evaluate(`new Promise((resolve) => {
      addEventListener("securitypolicyviolation", (event) =>
        resolve(event.effectiveDirective));
      const image = document.createElement("img");
      image.src = "https://elsewhere.example/x";
      document.body.append(image);
    })`);
    assert.equal(blocked, "img-src");
    assert.ok(!page.problems.some((each) => /Unexpected/.test(each)));
  });

  test("marks characters that can't be seen", async () => {
    const family = "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}";
    const batch = seal(
      content([
        {
          to: person("Ana \u{202e}(1000)"),
          text: `hi\u{e0068}\u{200b} ${family}`,
        },
      ]),
    );
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("1 text to approve");
    const marks = `[...document.querySelectorAll("mark")].map((mark) => mark.textContent)`;
    assert.deepEqual(await page.evaluate(marks), [
      "U+202E",
      "U+E0068",
      "U+200B",
    ]);
    // What a screen reader says instead.
    const labels = `[...document.querySelectorAll("mark[role=img]")].map((mark) => mark.ariaLabel)`;
    assert.deepEqual(await page.evaluate(labels), [
      "hidden character U+202E",
      "hidden character U+E0068",
      "hidden character U+200B",
    ]);
    const shown: string = await page.evaluate("document.body.textContent");
    for (const hidden of ["\u{202e}", "\u{e0068}", "\u{200b}"]) {
      assert.ok(!shown.includes(hidden));
    }
    assert.ok(shown.includes(family));
  });

  test("one text can't cover another, or widen the page", async () => {
    const batch = seal(
      content([
        { to: person("Ana"), text: `a${"\u{301}".repeat(500)}` },
        { to: person("x".repeat(500)), text: "W".repeat(2000) },
      ]),
    );
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("2 texts to approve");
    const { scrollWidth, innerWidth } = await page.evaluate(
      "({ scrollWidth: document.documentElement.scrollWidth, innerWidth })",
    );
    assert.ok(scrollWidth <= innerWidth);
    const overflow = `getComputedStyle(document.querySelector("li")).overflow`;
    assert.equal(await page.evaluate(overflow), "hidden");
  });

  test("shows a group's members before the name that anyone can set", async () => {
    const to: Recipient = {
      kind: "group",
      members: [
        { name: "Ana Example", handle: "+15550100001" },
        { name: null, handle: "+15550100002" },
      ],
      last_used: "2026-01-02",
      title: "Mom (+15550100009)",
    };
    const batch = seal(
      content([
        { to, text: "a" },
        { to: { ...to, last_used: null, title: null }, text: "b" },
        { to: { kind: "missing_group" }, text: "c" },
      ]),
    );
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("3 texts to approve");
    const shown: { to: string }[] = await page.evaluate(SHOWN);
    const members =
      "To: a group of 2\nAna Example (+15550100001)\n+15550100002 (not in Contacts)\n";
    assert.deepEqual(
      shown.map(({ to }) => to.replaceAll(/\n+/g, "\n")),
      [
        `${members}Last used Jan 2, 2026\nName, which any member can change: "Mom (+15550100009)"`,
        `${members}Never used`,
        "To: a group that no longer exists",
      ],
    );
  });

  test("a number stays next to its own name in any script", async () => {
    const names = [
      "\u{5d3}\u{5e0}",
      "\u{5e8}\u{5d5}\u{5ea}",
      "\u{639}\u{644}\u{64a}",
      "Ana",
    ];
    const people = names.map((name, index) => ({
      name,
      handle: `+1555010000${index}`,
    }));
    const batch = seal(
      content([
        ...people.map((each) => ({
          to: person(each.name, each.handle),
          text: "a",
        })),
        {
          to: { kind: "group", members: people, last_used: null, title: null },
          text: "b",
        },
      ]),
    );
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("5 texts to approve");
    // Where each one is drawn, which can differ from the order in the page.
    const boxes: { text: string; left: number; right: number; top: number }[] =
      await page.evaluate(`[...document.querySelectorAll("bdi")].map((each) => {
        const { left, right, top } = each.getBoundingClientRect();
        return { text: each.textContent, left, right, top: Math.round(top) };
      })`);
    assert.equal(boxes.length, 16);
    const tops = new Set<number>();
    for (let index = 0; index < boxes.length; index += 2) {
      const [name, handle] = boxes.slice(index, index + 2);
      assert.ok(name && handle);
      const expected = people[(index / 2) % 4];
      assert.equal(name.text, expected?.name);
      assert.equal(handle.text, expected?.handle);
      assert.ok(name.right < handle.left);
      assert.ok(Math.abs(name.top - handle.top) < 5);
      tops.add(handle.top);
    }
    // Nobody shares a line.
    assert.equal(tops.size, 8);
  });

  /** Joined letters that a browser can't break into lines. */
  const chain = (length: number) => "\u{915}\u{94d}".repeat(length);

  test("refuses a batch if any of it would be cut off", async () => {
    const long = chain(300);
    for (const texts of [
      [{ to: person("Ana"), text: long }],
      [{ to: person(long), text: "hola" }],
      [
        { to: person("Ana"), text: "hola" },
        { to: person("Ben"), text: `one\n${long}\ntwo` },
        { to: person("Eva"), text: "hola" },
      ],
      [{ to: person("Ana"), text: `\u{5d0} ${long}` }],
    ]) {
      const batch = seal(content(texts));
      const page = await chrome.open(batch.hash, holding(batch));
      await page.heading("Don't approve this");
      const text = await page.text();
      assert.match(text, /doesn't fit/);
      assert.doesNotMatch(text, /hola|123456|\u{915}/u);
      assert.deepEqual(page.problems, []);
    }
  });

  test("refuses a sender that would be cut off, but can still decline", async () => {
    const request = seal(senderContent(), HOST, 3);
    const page = await chrome.open(request.hash, holding(request));
    await page.heading("Allow this sender?");
    await page.evaluate(
      "void (document.querySelector('.who').style.cssText = 'white-space: nowrap; font-size: 200px')",
    );
    await page.heading("Don't approve this");
    const text = await page.text();
    assert.doesNotMatch(text, /555/);
    assert.match(text, /Don't allow/);
  });

  test("checks again when the screen gets narrower", async () => {
    const batch = seal(content([{ to: person("Ana"), text: chain(30) }]));
    const page = await chrome.open(batch.hash, holding(batch));
    await page.resize(700);
    await page.evaluate("void location.reload()");
    await page.until("innerWidth === 700");
    await page.heading("1 text to approve");
    await page.resize(320);
    await page.heading("Don't approve this");
    assert.deepEqual(page.problems, []);
  });

  test("shows all of it after trying again on a wider screen", async () => {
    const text = chain(30);
    const batch = seal(content([{ to: person("Ana"), text }]));
    const page = await chrome.open(batch.hash, holding(batch));
    await page.resize(320);
    await page.heading("Don't approve this");
    assert.match(await page.text(), /then tap Try again/);
    const retry = "document.querySelector('button')";
    assert.equal(await page.evaluate(`${retry}.textContent`), "Try again");
    // It still doesn't fit, so none of it may appear.
    await page.evaluate("void (window.isOld = true)");
    await page.evaluate(`${retry}.click()`);
    await page.until("!window.isOld");
    await page.heading("Don't approve this");
    assert.doesNotMatch(await page.text(), /\u{915}/u);
    await page.resize(700);
    await page.until("innerWidth === 700");
    await page.heading("Don't approve this");
    await page.evaluate(`${retry}.click()`);
    await page.heading("1 text to approve");
    assert.deepEqual(await page.evaluate(SHOWN), [
      { to: "To: Ana (+15550100001)", text },
    ]);
    assert.deepEqual(page.problems, []);
  });

  test("checks again when the text gets larger", async () => {
    const batch = seal(content([{ to: person("Ana"), text: chain(20) }]));
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("1 text to approve");
    await page.evaluate(
      "void (document.documentElement.style.fontSize = '40px')",
    );
    await page.heading("Don't approve this");
  });

  test("ordinary texts fit at every width", async () => {
    const texts = [
      "Hola, ¿qué tal? ".repeat(20),
      "x".repeat(500),
      "\u{5e9}\u{5dc}\u{5d5}\u{5dd} (+15550100001), ".repeat(20),
      "\u{645}\u{631}\u{62d}\u{628}\u{627} ".repeat(40),
      "\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947} ".repeat(40),
      "\u{4f60}\u{597d}".repeat(100),
      "👋🏽".repeat(100),
      `trailing${" ".repeat(300)}`,
      "\u{200b}".repeat(100),
      "https://example.com/a/very/long/address?with=things&and=more".repeat(3),
    ].map((text) => ({ to: person(text), text }));
    const batch = seal(content(texts));
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("10 texts to approve");
    for (let width = 300; width <= 700; width += 7) {
      await page.resize(width);
      await page.until(`innerWidth === ${width}`);
      // Two frames, so that the page has had time to check.
      await page.evaluate(
        "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))",
      );
      const title = "document.querySelector('h1').textContent";
      assert.equal(
        await page.evaluate(title),
        "10 texts to approve",
        `${width}`,
      );
    }
  });

  test("another link in the same tab replaces the texts", async () => {
    const first = seal(content([{ to: person("Ana"), text: "first" }]));
    const second = seal(
      content([
        { to: person("Ana"), text: "second" },
        { to: person("Ben"), text: "second" },
      ]),
    );
    const page = await chrome.open(first.hash, holding(first, second));
    await page.heading("1 text to approve");
    await page.evaluate(
      `void (location.hash = ${JSON.stringify(second.hash)})`,
    );
    await page.heading("2 texts to approve");
    assert.doesNotMatch(await page.text(), /first/);
    assert.deepEqual(page.problems, []);
  });

  test("texts that were still loading don't appear under another link", async () => {
    const first = seal(content([{ to: person("Ana"), text: "first" }]));
    const second = seal(content([{ to: person("Ben"), text: "second" }]));
    // Holds the first answer until the address has changed, and keeps a record
    // of every heading, which survives the reload.
    const page = await chrome.open(first.hash, holding(first, second), {
      before: `{
          const get = fetch;
          const held = new Promise((resolve) => { window.release = resolve; });
          if (location.hash === ${JSON.stringify(first.hash)}) {
            window.fetch = async (...args) => {
              const answer = await get(...args);
              window.isHeld = true;
              await held;
              return answer;
            };
          }
          new MutationObserver(() => {
            const text = document.querySelector("main")?.textContent ?? "";
            sessionStorage.seen = (sessionStorage.seen ?? "") + text;
          }).observe(document, { childList: true, subtree: true });
          // Gives the old page time to show something it shouldn't.
          addEventListener("hashchange", (event) => {
            event.stopImmediatePropagation();
            window.release();
            setTimeout(() => location.reload(), 200);
          });
        }`,
    });
    await page.until("window.isHeld");
    await page.evaluate(
      `void (location.hash = ${JSON.stringify(second.hash)})`,
    );
    await page.until("document.body.innerText.includes('second')");
    assert.doesNotMatch(await page.evaluate("sessionStorage.seen"), /first/);
  });

  test("the tab says what kind of page it is, in fixed words", async () => {
    const batch = seal(content());
    const sender = seal(senderContent(), HOST, 3);
    const swapped: Hilo = () => ({ status: 200, body: batch.sealed });
    for (const [hash, hilo, heading, title] of [
      [batch.hash, holding(batch), "1 text to approve", "Texts to approve"],
      [sender.hash, holding(sender), "Allow this sender?", "Sender to allow"],
      [sender.hash, swapped, "Don't approve this", "Don't approve this"],
    ] as const) {
      const page = await chrome.open(hash, hilo);
      await page.heading(heading);
      assert.equal(await page.evaluate("document.title"), title);
    }
  });

  test("the texts are still a list without numbers", async () => {
    const batch = seal(content());
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("1 text to approve");
    const role = "document.querySelector('ol').getAttribute('role')";
    assert.equal(await page.evaluate(role), "list");
  });

  test("a warning shows nothing from the batch", async () => {
    const mine = seal(content());
    const theirs = seal(content([{ to: person("Ben"), text: "swapped" }]));
    const page = await chrome.open(mine.hash, () => ({
      status: 200,
      body: theirs.sealed,
    }));
    await page.heading("Don't approve this");
    const text = await page.text();
    assert.doesNotMatch(text, /swapped|hola/);
    assert.match(text, /Cancel/);
    assert.doesNotMatch(text, /Approve/);
    assert.equal(await page.evaluate("document.querySelector('ol')"), null);
  });

  test("trying again works once hilo answers", async () => {
    const batch = seal(content());
    const answers: ReturnType<Hilo>[] = [
      { status: 503 },
      null,
      { status: 200, body: batch.sealed },
    ];
    const page = await chrome.open(batch.hash, () => answers.shift());
    for (const count of [1, 2]) {
      await page.heading("Couldn't get the request");
      assert.equal(page.lookups.length, count);
      // So that this waits for the next result, not the one on screen.
      await page.evaluate(
        "document.querySelector('main').setAttribute('aria-busy', 'true')",
      );
      await page.evaluate("document.querySelector('button').click()");
    }
    await page.heading("1 text to approve");
    assert.deepEqual(page.problems, []);
  });

  test("a batch that is gone, and links it can't open, look different", async () => {
    const { hash } = seal(content());
    for (const [link, heading] of [
      [hash, "Nothing to approve here"],
      ["#4/anything", "This page can't open that link"],
      [hash.slice(0, -5), "Nothing to show here"],
    ] as const) {
      const page = await chrome.open(link, holding());
      await page.heading(heading);
      assert.deepEqual(page.problems, []);
    }
  });

  test("keeps the link, and stores nothing", async () => {
    const batch = seal(content());
    const page = await chrome.open(batch.hash, holding(batch));
    await page.heading("1 text to approve");
    assert.equal(await page.evaluate("location.hash"), batch.hash);
    assert.equal(await page.evaluate("document.title"), "Texts to approve");
    const stored = await page.evaluate(
      "indexedDB.databases().then((all) => all.length + localStorage.length + sessionStorage.length + document.cookie.length)",
    );
    assert.equal(stored, 0);
  });
});

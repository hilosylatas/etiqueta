import { launch } from "./browser.ts";
import confirming from "./fixtures/from-lata-code.json" with { type: "json" };
import {
  APP,
  account,
  CONNECTED_APP,
  connected,
  content,
  HOST,
  person,
  seal,
  senderContent,
} from "./helpers.ts";

// Opens the page in Chrome with made-up texts, without a server or network. With
// "sender", it shows a sender to allow instead, and with "allow", a text to
// someone whom the user can allow. "settings" shows the app on a connected phone,
// whose account is in its settings. "code" shows the code while connecting a
// phone, "wait" the page before it arrives, and "unsure" the same if no reply
// came. A language can follow, such as "batch es".

const [kind = "", language] = process.argv.slice(2);
const expires_at = new Date(Date.now() + 86_400_000).toISOString();
const batch = seal({
  ...content([
    { to: person(), text: "Hola 👋\nDinner at 7?" },
    { to: person(null, "+15550100002"), text: "<b>Not bold</b>" },
    {
      to: {
        kind: "group",
        members: [
          { name: "Ana Example", handle: "+15550100001" },
          { name: "\u{5d3}\u{5e0}", handle: "+15550100003" },
          { name: "\u{5e8}\u{5d5}\u{5ea}", handle: "+15550100004" },
          { name: null, handle: "+15550100005" },
        ],
        last_used: "2026-12-01",
        title: "Weekend",
      },
      text: "Something is hidden here:\u{200b}\u{e0068}\u{e0069}",
    },
  ]),
  expires_at,
  also_allows: 10,
  language,
});

const last_at = new Date().toISOString();
const texts = { direct: 3, groups: 0, last_at };
const sender = seal(
  { ...senderContent("+16175550123"), expires_at, texts, language },
  HOST,
  3,
);

const allow = seal({ ...content(), expires_at, offers_allow: true, language });

const shown = { sender, allow }[kind] ?? batch;
const chrome = await launch({ headless: false });
if (kind === "settings") {
  const page = await chrome.open("", () => null, { before: CONNECTED_APP });
  await page.until("document.querySelector('main:not([aria-busy]) h1')");
  await page.evaluate(connected(account, language));
  await page.evaluate("void location.reload()");
} else if (["code", "wait", "unsure"].includes(kind)) {
  const reply = Buffer.from(JSON.stringify(confirming.waiting));
  const page = await chrome.open(
    "",
    () => (kind === "unsure" ? null : { status: 200, body: reply }),
    {
      before: `${APP} fake.clipboard = ${JSON.stringify(confirming.link)};`,
      passkeys: true,
      languages: language,
    },
  );
  // The first button of each step goes on to the next.
  for (const step of [1, 2, 3]) {
    await page.until(
      `document.querySelector("main:not([aria-busy]) h1") && window.step !== document.querySelector("h1").textContent`,
    );
    await page.evaluate(
      `window.step = document.querySelector("h1").textContent;
      void document.querySelector(".actions button").click(); ${step}`,
    );
  }
  await page.until("window.step !== document.querySelector('h1').textContent");
  if (kind === "code") {
    await page.evaluate(`import("./saved.js").then(async ({ saveCode, savedAttempt }) => {
      const pairing = ${JSON.stringify(confirming.id)};
      const { passkey } = await savedAttempt();
      await saveCode({ code: "482913", pairing, passkey });
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: "arrived" }));
    })`);
  }
} else {
  await chrome.open(shown.hash, () => ({ status: 200, body: shown.sealed }));
}
console.log("Quit this Chrome, or press Ctrl-C, when you're done.");
process.once("SIGINT", () => chrome.close());
await chrome.closed;
await chrome.close();

import { openBatch } from "./batch.js";
import { makeVisible } from "./visible.js";

/** @import { Batch, Person, Problem, Recipient } from "./batch.js" */

/**
 * Text is only ever added as text, never as HTML.
 *
 * @param {string} tag
 * @param {string | (Node | string)[]} content
 * @param {string} [className]
 */
function element(tag, content, className) {
  const made = document.createElement(tag);
  made.append(...(typeof content === "string" ? [content] : content));
  if (className) made.className = className;
  return made;
}

/** @param {string} text */
const visible = (text) =>
  makeVisible(text).map((part) =>
    part.isHidden ? element("mark", part.text) : part.text,
  );

/**
 * Isolated, so that text in Hebrew or Arabic can't change the order of what is
 * around it, such as by putting a number next to someone else's name.
 *
 * @param {string} text
 */
const isolated = (text) => element("bdi", visible(text));

/** @param {Person} person */
const personView = ({ name, handle }) =>
  name
    ? [isolated(name), " (", isolated(handle), ")"]
    : [isolated(handle), " (not in Contacts)"];

/** @param {Recipient} to */
function recipientView(to) {
  if (to.kind === "person")
    return element("div", ["To: ", ...personView(to)], "to");
  if (to.kind === "missing_group") {
    return element("div", "To: a group that no longer exists", "to");
  }
  const { members, last_used, title } = to;
  const view = [
    element("p", `To: a group of ${members.length}`),
    element(
      "ul",
      members.map((member) => element("li", personView(member))),
    ),
    element(
      "p",
      last_used ? ["Last used ", isolated(last_used)] : "Never used",
      "quiet",
    ),
  ];
  // Last, so that it can't pass for a member.
  if (title) {
    view.push(
      element("p", ["Name, set by any member: ", isolated(title)], "quiet"),
    );
  }
  return element("div", view, "to");
}

/** @param {string} text */
function textView(text) {
  const made = element("p", visible(text), "text");
  made.dir = "auto";
  return made;
}

/** @param {Batch} batch */
function batchView({ host, code, expiresAt, texts }) {
  const count = texts.length;
  const cards = texts.map(({ to, text }, index) =>
    element("li", [
      element("p", `${index + 1} of ${count}`, "quiet"),
      recipientView(to),
      textView(text),
    ]),
  );
  const expiry = expiresAt.toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return [
    element(
      "h1",
      count === 1 ? "1 text to approve" : `${count} texts to approve`,
    ),
    element(
      "p",
      "An agent wants to send this from your Mac. Nothing goes out until you approve it.",
    ),
    element("ol", cards),
    // Last, so that everything there is to check comes before it.
    element("p", [
      "To approve, go back to Messages and reply ",
      element("span", code, "code"),
      " to lata. To cancel, reply ",
      element("span", "c", "code"),
      ".",
    ]),
    element("p", `From ${host}. Expires ${expiry}.`, "quiet"),
  ];
}

/** @type {Record<Problem["kind"] | "cut_off", [title: string, text: string]>} */
const PROBLEMS = {
  gone: [
    "Nothing to approve here",
    "This was already approved or cancelled, or it expired, or another request replaced it.",
  ],
  try_again: [
    "Couldn't get the texts",
    "Your Mac may be asleep, offline or busy. Try again in a minute.",
  ],
  warning: [
    "Don't approve this",
    "What arrived isn't what lata sent, so this page isn't showing it. Something between your Mac and this page may have changed it. Reply c to lata to cancel.",
  ],
  cut_off: [
    "Don't approve this",
    "Part of it doesn't fit on this screen, so this page isn't showing any of it. Check it on your Mac, or reply c to lata to cancel.",
  ],
  update: [
    "This page can't open that link",
    "The link comes from a different version of lata. Reload this page. If you host your own copy, update it.",
  ],
  bad_link: [
    "Open the link from lata's text",
    "This page shows texts that an agent wants to send, so that you can check them. It needs the whole link that lata texted you.",
  ],
};

/** @param {keyof typeof PROBLEMS} kind */
function problemView(kind) {
  const [title, text] = PROBLEMS[kind];
  const view = [element("h1", title), element("p", text)];
  if (kind === "try_again") {
    const button = element("button", "Try again");
    button.addEventListener("click", () => location.reload());
    view.push(button);
  }
  return view;
}

const main = /** @type {HTMLElement} */ (document.querySelector("main"));

// Opening another link here changes only the part after the "#", which doesn't
// load the page again. The old texts must not stay under the new link.
addEventListener("hashchange", () => {
  main.replaceChildren();
  location.reload();
});

/** @param {string} kind @param {Node[]} view */
function show(kind, view) {
  main.className = kind;
  main.replaceChildren(...view);
  main.removeAttribute("aria-busy");
  // So that a screen reader starts with the result.
  const title = main.querySelector("h1");
  title?.setAttribute("tabindex", "-1");
  title?.focus({ preventScroll: true });
}

/**
 * Some text can't be broken into lines, such as a long chain of joined letters
 * in Hindi. What is past the edge would be cut off without a sign.
 */
const isCutOff = () =>
  [...main.querySelectorAll(".to, .text")].some(
    ({ scrollWidth, clientWidth }) => scrollWidth > clientWidth,
  );

// Runs before the first paint, and again when the screen turns or the text
// size changes.
const observer = new ResizeObserver(() => {
  if (!isCutOff()) return;
  observer.disconnect();
  show("warning", problemView("cut_off"));
});

const { hash } = location;
const result = await openBatch(hash);
if (location.hash === hash) {
  if (result.kind === "batch") {
    show(result.kind, batchView(result));
    observer.observe(main);
  } else {
    show(result.kind, problemView(result.kind));
  }
}

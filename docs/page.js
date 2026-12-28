import {
  allowChallenge,
  answerBatch,
  makeCancel,
  proveTold,
  signApproval,
} from "./answer.js";
import { openBatch, readLink } from "./batch.js";
import { createPasskey, readPairing, sendPairing, subscribe } from "./pair.js";
import { askProgress, finalText, progressText } from "./progress.js";
import {
  confirmHost,
  forgetLink,
  forgetPairing,
  forgetTest,
  forgetUnconfirmedHost,
  hasTest,
  latestLink,
  pairedHost,
  saveUnconfirmedHost,
  unconfirmedHost,
} from "./saved.js";
import { ALLOWING, formatSender, historyText } from "./sender.js";
import { makeVisible } from "./visible.js";

/** @import { Outcome } from "./answer.js" */
/** @import { Approval, Batch, Person, Problem, Recipient, SenderRequest } from "./batch.js" */
/** @import { Pairing } from "./pair.js" */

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
    part.isHidden ? hiddenView(part.text) : part.text,
  );

/**
 * Highlighting alone says nothing to a screen reader, which could read the
 * number as a part of the text.
 *
 * @param {string} number
 */
function hiddenView(number) {
  const mark = element("mark", number);
  // A plain mark can't have a label.
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", `hidden character ${number}`);
  return mark;
}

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

/**
 * A line that says what became of a tap. It is there from the start, so that a
 * screen reader notices the change.
 */
function statusLine() {
  const line = element("p", "", "status");
  line.setAttribute("role", "status");
  return line;
}

/**
 * Buttons that work one at a time. If one doesn't lead anywhere else, it says
 * why, and the user can try again.
 *
 * They are never really disabled, because that would take the focus away from
 * someone who uses a keyboard or a screen reader.
 *
 * @param {{ label: string, className?: string, act: () => Promise<string | void> }[]} actions
 */
function actionsView(actions) {
  const status = statusLine();
  let isWorking = false;
  const setWorking = (/** @type {boolean} */ value) => {
    isWorking = value;
    for (const each of buttons) each.setAttribute("aria-disabled", `${value}`);
  };
  const buttons = actions.map(({ label, className, act }) => {
    const button = /** @type {HTMLButtonElement} */ (
      element("button", label, className)
    );
    button.addEventListener("click", async () => {
      if (isWorking) return;
      setWorking(true);
      status.textContent = "Working…";
      try {
        status.textContent = (await act()) ?? "";
      } catch (error) {
        status.textContent = problemWith(error);
      }
      setWorking(false);
    });
    return button;
  });
  return [element("div", buttons, "actions"), status];
}

/** @param {unknown} error */
function problemWith(error) {
  const { name, message } = /** @type {Error} */ (error);
  return name === "NotAllowedError"
    ? "That was cancelled, or isn't allowed on this phone."
    : `That didn't work: ${message}`;
}

/** @param {number} count */
const countTexts = (count) => (count === 1 ? "1 text" : `${count} texts`);

/** Whether an earlier answer about what is shown may have reached lata. */
let mayHaveArrived = false;
/** Whether an answer that also allows the recipient was sent. */
let mayHaveAllowed = false;

/** @param {Outcome} outcome @param {() => void} showDone */
function showOutcome(outcome, showDone) {
  if (outcome.kind === "unknown") mayHaveArrived = true;
  if (outcome.kind === "unknown" || outcome.kind === "try_again") {
    return mayHaveArrived
      ? "Your answer may have gone through, but no reply came back. Tap again to find out, or check on your Mac. Until you know, don't have your agent send or ask for this again."
      : "Your Mac is busy or not connected, so this didn't go through. Try again in a minute.";
  }
  if (outcome.kind === "refused") {
    return "Your Mac refused this. If you paired another phone since, use that one, or approve on your Mac.";
  }
  // Even forgetting would create the storage, in a browser.
  if (isInstalled) forgetLink(currentLink).catch(() => {});
  if (outcome.kind === "done") return showDone();
  const view = problemView(mayHaveArrived ? "answered" : "gone");
  if (mayHaveAllowed) {
    view.push(
      element(
        "p",
        "You also checked the box, so agents may now be able to text this recipient without asking. To find out, run this in the lata folder on your Mac:",
      ),
      element("p", "npm run recipients -- list", "code"),
    );
  }
  show("gone", view);
}

/** How often to ask. lata allows twice as many. */
const PROGRESS_MS = 4000;
/** lata can take 2 minutes to find out about one text, and then waits a bit. */
const STUCK_MS = 180_000;
/** Longer than this between two replies, and some were lost or never asked for. */
const MAX_GAP_MS = 40_000;
/** Said only after a few, because one lost reply means nothing. */
const MAX_LOST = 3;

/**
 * Shows how sending goes, for as long as this is on the screen. Nothing is
 * kept, because lata has the record.
 *
 * What lata signed is replaced only by something newer that it signed. Anything
 * else, which hilo could make up, only adds a note below that.
 *
 * @param {Approval} approval
 * @param {number} count
 * @param {Node | null} line What became of allowing the recipient, if anything.
 */
async function showProgress(approval, count, line) {
  const heading = element("h1", "");
  const facts = statusLine();
  const note = statusLine();
  // Set only when it changes, or a screen reader would repeat it.
  const say = (
    /** @type {HTMLElement} */ where,
    /** @type {string} */ text,
  ) => {
    if (where.textContent !== text) where.textContent = text;
  };
  say(heading, "Approved");
  say(facts, `Your Mac is sending ${countTexts(count)}, one at a time.`);
  // Always, because the app can't know whether this will ever change. In a
  // browser, the user can close the page.
  const done = isInstalled ? [doneView()] : [];
  show("progress", [heading, facts, note, ...(line ? [line] : []), ...done]);
  const { signal } = shown;
  let heardAt = performance.now();
  let changedAt = heardAt;
  /** @type {number | null} */
  let waiting = null;
  let lost = 0;
  while (!signal.aborted) {
    const reply = document.hidden ? null : await askProgress(approval);
    if (signal.aborted) return;
    if (typeof reply === "string") {
      lost += 1;
      if (lost >= MAX_LOST) {
        const isOld = reply === "unsupported" && waiting === null;
        say(note, isOld ? NOTES.old : NOTES[reply]);
      }
    } else if (reply) {
      const now = performance.now();
      // Nothing is known about the time when nobody asked or answered.
      const isGap = now - heardAt > MAX_GAP_MS;
      if (reply.is_paused || reply.waiting !== waiting || isGap) {
        changedAt = now;
      }
      heardAt = now;
      lost = 0;
      const { title, text } =
        reply.waiting === 0
          ? finalText(reply)
          : {
              title: reply.is_paused ? "Paused" : "Approved",
              text: progressText(reply),
            };
      const isStuck = reply.waiting > 0 && now - changedAt > STUCK_MS;
      if (facts.textContent !== text) isUnread = true;
      say(heading, title);
      say(facts, text);
      say(note, isStuck ? NOTES.stuck : "");
      waiting = reply.waiting;
      if (reply.sent === count) {
        // Only this moves on by itself, once the user has seen it. Otherwise
        // this keeps asking, because lata may correct a result.
        main.className = "done";
        return;
      }
    }
    await untilNextQuestion();
  }
}

const OUT_OF_DATE =
  "Your Mac isn't answering now, so this may be out of date. This keeps trying.";
const NOTES = {
  no_reply: OUT_OF_DATE,
  // Something else may have answered while hilo restarts. If lata never said
  // anything, hilo or lata may really be older.
  unsupported: OUT_OF_DATE,
  old: "Your Mac can't tell this phone how sending goes. If that doesn't change, update hilo and lata.",
  gone: "Your Mac has nothing more to say about these texts. To find out how it went, check there or ask your agent.",
  stuck:
    "Nothing has changed for a few minutes. Your Mac may be sending other texts first. If not, check that lata is running there.",
};

/** Only closes the screen. Sending goes on. */
function doneView() {
  const action = {
    label: "Done",
    className: "secondary",
    act: async () => reload(),
  };
  return element("div", actionsView([action]), "finish");
}

/** Waits a moment, or until the user comes back. */
const untilNextQuestion = () =>
  new Promise((resolve) => {
    const stop = new AbortController();
    const go = () => {
      stop.abort();
      clearTimeout(timer);
      resolve(null);
    };
    const timer = setTimeout(go, PROGRESS_MS);
    const back = () => {
      if (!document.hidden) go();
    };
    document.addEventListener("visibilitychange", back, {
      signal: stop.signal,
    });
  });

/** Whether an answer is being signed or sent. */
let isAnswering = false;
/** A newer batch came, but the user hasn't seen what became of this one. */
let hasNewer = false;
/**
 * Whether the page has said something new since the user last left, such as what
 * became of an answer. Nothing may take its place until they have seen it.
 */
let isUnread = false;

/** Leaves the result on the screen until the user has seen it. */
function offerNewer() {
  announceNewer();
  if (main.querySelector(".newer")) return;
  const action = {
    label: "Show the newer request",
    // Otherwise the user could miss that their answer may have gone through.
    act: async () =>
      isAnswering
        ? "Wait until you know what became of your answer."
        : reload(),
  };
  main.append(element("div", actionsView([action]), "newer"));
}

/**
 * Only while the user is here, because a screen reader may not read what
 * changed before. Coming back offers the request again, and so gets here again.
 */
function announceNewer() {
  // Setting it again could repeat it.
  if (document.hidden || notice.textContent) return;
  notice.textContent = "A newer request is waiting.";
}

/**
 * Nothing may replace the page until the user knows the result. Otherwise they
 * could have the same texts sent twice.
 *
 * @param {() => Promise<string | void>} act
 */
async function answering(act) {
  isAnswering = true;
  try {
    return await act();
  } finally {
    isAnswering = false;
    isUnread = true;
    if (hasNewer) offerNewer();
    // Paused while it was sent. The user may need the texts again.
    observer.observe(main);
  }
}

/**
 * @param {{ host: string, id: string, key: string, isSender: boolean }} link
 * @param {{ to: Recipient, box: HTMLInputElement } | null} offer
 */
const cancelAction = (link, offer = null) => ({
  label: link.isSender ? "Don't allow" : "Cancel",
  className: "secondary",
  act: () =>
    answering(async () => {
      // Checking the box means nothing without approving, so say so.
      const to = offer?.box.checked ? offer.to : null;
      const outcome = await answerBatch(
        link,
        await makeCancel(link),
        "cancelled",
        () => observer.disconnect(),
      );
      const count = outcome.kind === "done" ? outcome.count : 0;
      return showOutcome(outcome, () =>
        show(
          "done",
          link.isSender
            ? [
                element("h1", "Not allowed"),
                element(
                  "p",
                  "Agents still can't read this sender's texts, and can't ask you again for a day.",
                ),
              ]
            : [
                element("h1", "Cancelled"),
                element(
                  "p",
                  to
                    ? [
                        `${countTexts(count)} won't be sent and you will still need to confirm before sending messages to `,
                        allowedView(to),
                        ".",
                      ]
                    : `${countTexts(count)} won't be sent.`,
                ),
              ],
        ),
      );
    }),
});

/** Runs just before an approval goes out. @param {AbortSignal} signal */
function checkStillShown(signal) {
  // The screen may have turned while the user was asked for Face ID.
  if (isCutOff()) withdraw();
  signal.throwIfAborted();
  // From here on, only the result matters.
  observer.disconnect();
}

/** @param {Approval} approval @param {string} sender */
const allowAction = (approval, sender) => ({
  label: "Allow",
  act: () =>
    answering(async () => {
      const { signal } = shown;
      const signed = await signApproval(approval, signal);
      const outcome = await answerBatch(approval, signed, "approved", () =>
        checkStillShown(signal),
      );
      return showOutcome(outcome, () =>
        show("done", [
          element("h1", "Allowed"),
          element("p", [
            "Agents can now read texts from ",
            isolated(formatSender(sender)),
            ". You can undo this on your Mac.",
          ]),
        ]),
      );
    }),
});

/** Who agents can text from now on, in the middle of a sentence. @param {Recipient} to */
const allowedView = (to) =>
  to.kind === "person"
    ? isolated(to.name || formatSender(to.handle))
    : "this group";

/**
 * If it wasn't allowed although the box was checked, an earlier answer without
 * it arrived first.
 *
 * @param {Recipient} to @param {boolean} isAllowed
 */
const allowedLine = (to, isAllowed) =>
  element(
    "p",
    isAllowed
      ? [
          "Agents can now text ",
          allowedView(to),
          " without asking. You can undo this on your Mac.",
        ]
      : [
          "Your earlier answer, without the box checked, went through first. So you'll still be asked about messages to ",
          allowedView(to),
          ".",
        ],
  );

/** @param {Recipient} to */
function allowNote(to) {
  if (to.kind !== "person") {
    return [
      "Any agent can then text this group without your approval, even if someone new joins.",
    ];
  }
  if (to.name) {
    return [
      "Any agent can then text ",
      isolated(formatSender(to.handle)),
      " without your approval.",
    ];
  }
  const kind = to.handle.includes("@") ? "address" : "number";
  return [
    `Not in your contacts. Any agent can then text this ${kind} without your approval.`,
  ];
}

/**
 * Lets the user stop being asked about this recipient. Off until they tap it.
 *
 * @param {Recipient} to
 */
function allowView(to) {
  const box = /** @type {HTMLInputElement} */ (element("input", ""));
  box.type = "checkbox";
  // Not after the passkey was asked for, because it signs the choice.
  box.addEventListener("click", (event) => {
    if (isAnswering) event.preventDefault();
  });
  const label = element("label", [
    box,
    element("span", [
      "Don't ask me again when sending messages to ",
      allowedView(to),
    ]),
  ]);
  const note = element("p", allowNote(to), "quiet");
  note.id = "allow-note";
  box.setAttribute("aria-describedby", note.id);
  return { box, view: element("div", [label, note], "allow") };
}

/**
 * @param {Approval} approval
 * @param {number} count
 * @param {number | null} alsoAllows
 * @param {{ to: Recipient, box: HTMLInputElement, challenge: BufferSource } | null} offer
 */
const approveAction = (approval, count, alsoAllows, offer) => ({
  label: `Approve ${countTexts(count)}`,
  act: () =>
    answering(async () => {
      const { signal } = shown;
      const challenge = offer?.box.checked ? offer.challenge : undefined;
      const signed = await signApproval(approval, signal, challenge);
      // An older lata refuses fields it doesn't know, but never allows more.
      const answer =
        alsoAllows === null
          ? signed
          : {
              ...signed,
              also_allows_proof: await proveTold(approval, alsoAllows),
            };
      const outcome = await answerBatch(approval, answer, "approved", () => {
        checkStillShown(signal);
        if (challenge) mayHaveAllowed = true;
      });
      if (challenge && outcome.kind === "refused") {
        return "Your Mac refused this. It may not have been able to save the recipient, so uncheck the box and try again. If you paired another phone since, use that one.";
      }
      return showOutcome(outcome, () => {
        // What lata did, which may not be what was tapped last.
        const isAllowed = outcome.kind === "done" && outcome.isAllowed;
        const line =
          offer && (isAllowed || challenge)
            ? allowedLine(offer.to, isAllowed)
            : null;
        showProgress(approval, count, line).catch(() => {});
      });
    }),
});

/** @param {string} host @param {Date} expiresAt */
function originView(host, expiresAt) {
  const expiry = expiresAt.toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return element("p", `From ${host}. Expires ${expiry}.`, "quiet");
}

/** @param {SenderRequest} request */
function senderView({ host, expiresAt, sender, history, approval }) {
  return [
    element("h1", "Allow this sender?"),
    element("div", [isolated(formatSender(sender))], "to who"),
    element("p", `Not in your contacts. ${historyText(history)}`),
    element("p", ALLOWING),
    ...actionsView([
      allowAction(approval, sender),
      cancelAction({ ...approval, isSender: true }),
    ]),
    originView(host, expiresAt),
  ];
}

/** @param {Batch} batch @param {BufferSource} challenge */
function batchView(batch, challenge) {
  const { host, expiresAt, texts, alsoAllows, offersAllow } = batch;
  const count = texts.length;
  const to = offersAllow ? texts[0]?.to : undefined;
  const offer = to ? { to, challenge, ...allowView(to) } : null;
  const cards = texts.map(({ to, text }, index) =>
    element("li", [
      element("p", `${index + 1} of ${count}`, "quiet"),
      recipientView(to),
      textView(text),
    ]),
  );
  const list = element("ol", cards);
  // Safari doesn't call it a list without its numbers.
  list.setAttribute("role", "list");
  return [
    element(
      "h1",
      count === 1 ? "1 text to approve" : `${count} texts to approve`,
    ),
    element(
      "p",
      "An agent wants to send this from your Mac, and needs your approval.",
    ),
    list,
    ...(alsoAllows === null
      ? []
      : [
          element(
            "p",
            `Approving this also allows ${alsoAllows} more ${alsoAllows === 1 ? "text" : "texts"} without asking.`,
          ),
        ]),
    ...(offer ? [offer.view] : []),
    // Last, so that everything there is to check comes before it.
    ...actionsView([
      approveAction(batch.approval, count, alsoAllows, offer),
      cancelAction({ ...batch.approval, isSender: false }, offer),
    ]),
    originView(host, expiresAt),
  ];
}

/** @type {Record<Problem["kind"] | "answered" | "cut_off" | "framed" | "broken", [title: string, text: string]>} */
const PROBLEMS = {
  gone: [
    "Nothing to approve here",
    "This was already approved or cancelled, or it expired, or another request replaced it. If you approved it, check on your Mac or ask your agent before anything is sent again.",
  ],
  answered: [
    "This isn't waiting any more",
    "Your first answer probably went through. To be sure, check on your Mac, or ask your agent before anything is sent again.",
  ],
  try_again: [
    "Couldn't get the request",
    "Your Mac may be asleep, offline or busy. Try again in a minute.",
  ],
  warning: [
    "Don't approve this",
    "What arrived isn't what lata sent, so this page isn't showing it. Something between your Mac and this page may have changed it.",
  ],
  cut_off: [
    "Don't approve this",
    "Part of it doesn't fit on this screen, so this page isn't showing any of it. You can check it on your Mac.",
  ],
  broken: [
    "This app can't start",
    "Close it, and open it again. If that doesn't help, remove it from your Home Screen, add it again, and pair this phone again. Until then, you can approve texts on your Mac.",
  ],
  framed: [
    "Open this page by itself",
    "Another site is showing this page inside its own, where it could cover part of it.",
  ],
  update: [
    "This page can't open that link",
    "The link comes from a different version of lata. Reload this page, and update lata on your Mac. If you host your own copy of this page, update that too.",
  ],
  bad_link: [
    "Nothing to show here",
    "This page shows what an agent is asking for, such as texts it wants to send, so that you can check and approve it. To use it, pair your phone with lata, and open lata from your Home Screen.",
  ],
};

/**
 * What the tab is called. Always fixed words, because the browser keeps it in
 * its history. A problem is called what its heading says.
 *
 * @type {Record<string, string>}
 */
const TITLES = {
  ...Object.fromEntries(
    Object.entries(PROBLEMS).map(([kind, [title]]) => [kind, title]),
  ),
  batch: "Texts to approve",
  sender: "Sender to allow",
  progress: "Approved texts",
  done: "Request answered",
  pairing: "Pair this phone",
  paired: "Phone paired",
};

const ANSWERED_BEFORE =
  "You answered this before, and that may have gone through. Check on your Mac before your agent sends it again.";

/** @type {{ label: string, className?: string, act: () => Promise<string | void> }} */
const retryAction = {
  label: "Try again",
  // The user may have tapped Cancel since, without getting a reply.
  act: async () => (mayHaveArrived ? ANSWERED_BEFORE : reload()),
};

/** @param {keyof typeof PROBLEMS} kind */
function problemView(kind) {
  const [title, text] = PROBLEMS[kind];
  const view = [element("h1", title), element("p", text)];
  if (kind === "try_again" || kind === "broken") {
    const button = element("button", "Try again");
    button.addEventListener("click", reload);
    view.push(button);
  }
  // Otherwise the app would be stuck if that hilo never comes back.
  if (kind === "try_again" && isInstalled) {
    view.push(
      element("p", "If your hilo has moved, pair this phone again.", "quiet"),
      ...actionsView([pairAgainAction]),
    );
  }
  // Loading the page again would forget that an answer may have arrived, and
  // offer to approve without saying so.
  const canRetry = kind === "cut_off" && !mayHaveArrived;
  if (kind === "cut_off") {
    view.push(
      element(
        "p",
        canRetry
          ? "It may fit if you turn the phone or make the text smaller, then tap Try again."
          : ANSWERED_BEFORE,
      ),
    );
  }
  if (kind === "warning" || kind === "cut_off") {
    const link = readLink(currentLink);
    const actions = canRetry ? [retryAction] : [];
    if (!("kind" in link)) actions.push(cancelAction(link));
    if (actions.length > 0) view.push(...actionsView(actions));
  }
  return view;
}

const main = /** @type {HTMLElement} */ (document.querySelector("main"));

/**
 * Says what appears without a tap, only to a screen reader. It is outside what
 * is replaced, because a line that is new itself may not be read.
 */
const notice = statusLine();
notice.className = "notice";
main.after(notice);

const openedWith = location.hash;
let isReloading = false;
/** Ends when something else takes the place of what is shown. */
let shown = new AbortController();

/** Nothing may appear after this, such as texts that were still loading. */
function reload() {
  isReloading = true;
  shown.abort();
  main.replaceChildren();
  notice.textContent = "";
  location.reload();
}

// Opening another link here changes only the part after the "#", which doesn't
// load the page again. The old texts must not stay under the new link.
addEventListener("hashchange", reload);

/** @param {string} kind @param {Node[]} view */
function show(kind, view) {
  // The address changes a moment before the event above.
  if (isReloading || location.hash !== openedWith) return;
  shown.abort();
  shown = new AbortController();
  document.title = TITLES[kind] ?? "lata";
  main.className = kind;
  main.replaceChildren(...view);
  notice.textContent = "";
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
  [...main.querySelectorAll(".to, .text, .allow")].some(
    ({ scrollWidth, clientWidth }) => scrollWidth > clientWidth,
  );

// Runs before the first paint, and again when the screen turns or the text
// size changes.
const observer = new ResizeObserver(() => {
  if (isCutOff()) withdraw();
});

/** Takes the batch away, and any request for the passkey with it. */
function withdraw() {
  observer.disconnect();
  show("warning", problemView("cut_off"));
}

/** The link to what is shown, which can come from a notification. */
let currentLink = location.hash;

/** @param {string} link */
async function showBatch(link) {
  currentLink = link;
  const result = await openBatch(link);
  if (result.kind === "batch" || result.kind === "sender") {
    const view =
      result.kind === "batch"
        ? batchView(result, await allowChallenge(result.approval.id))
        : senderView(result);
    show(result.kind, view);
    observer.observe(main);
  } else {
    show(result.kind, problemView(result.kind));
  }
  return result.kind;
}

const isInstalled =
  /** @type {any} */ (navigator).standalone === true ||
  matchMedia("(display-mode: standalone)").matches;

/** In a browser, after scanning lata's QR code. */
function installView() {
  return [
    element("h1", "Approve texts on this phone"),
    element(
      "p",
      "When an agent wants to send a text that needs your approval, this phone will notify you.",
    ),
    element(
      "ol",
      [
        "Tap Copy below.",
        "Tap Share, then Add to Home Screen.",
        "Open lata from your Home Screen, and tap Paste there.",
      ].map((step) => element("li", step)),
      "steps",
    ),
    ...actionsView([
      {
        label: "Copy",
        act: async () => {
          await navigator.clipboard.writeText(location.href);
          return "Copied. Next, add this page to your Home Screen.";
        },
      },
    ]),
  ];
}

/** The first step in the app, because it can't see what the browser opened. */
function pasteView() {
  return [
    element("h1", "Pair this phone"),
    element("p", [
      "In the lata folder on your Mac, run this command, with the hostname of your hilo. Then scan the code it shows.",
    ]),
    element("p", "npm run phone -- pair mac.example.com", "code"),
    element("p", "If you copied the link from there, tap Paste."),
    ...actionsView([
      {
        label: "Paste",
        act: async () => {
          const pairing = readPairing(await navigator.clipboard.readText());
          if (!pairing) {
            return "That isn't the link from your Mac's code. Scan the code again, and tap Copy on the page it opens.";
          }
          show("pairing", notificationsView(pairing));
        },
      },
    ]),
  ];
}

const pairAgainAction = {
  label: "Pair again",
  className: "secondary",
  act: async () => show("pairing", pasteView()),
};

/** Each step needs its own tap, or iOS doesn't ask. @param {Pairing} pairing */
function notificationsView(pairing) {
  return [
    element("h1", "1. Turn on notifications"),
    element("p", ["This pairs the phone with ", isolated(pairing.host), "."]),
    ...actionsView([
      {
        label: "Turn on notifications",
        act: async () => {
          const subscription = await subscribe(
            pairing,
            workerReady,
            forgetPairing,
          );
          if (!subscription) {
            return "They aren't allowed. You can change that in the phone's settings, under Notifications.";
          }
          show("pairing", passkeyView(pairing, subscription));
        },
      },
    ]),
  ];
}

/**
 * Made for each host, and kept, so that trying again doesn't create another,
 * even with a new code.
 *
 * @type {Map<string, object>}
 */
const credentials = new Map();

/** Whether the app is waiting to hear that it is paired. */
let awaitsHost = false;

/** @param {Pairing} pairing @param {object} subscription */
function passkeyView(pairing, subscription) {
  const { host } = pairing;
  let mayBePaired = false;
  return [
    element("h1", "2. Create a passkey"),
    element("p", "You'll use it to approve texts, with Face ID or Touch ID."),
    ...actionsView([
      {
        label: "Create a passkey",
        act: async () => {
          const credential =
            credentials.get(host) ?? (await createPasskey(pairing));
          credentials.set(host, credential);
          // Before sending, because the reply may never arrive. The app may
          // also be closed by then. A notification can confirm it later.
          await saveUnconfirmedHost(host);
          awaitsHost = true;
          const { kind } = await sendPairing(pairing, {
            subscription,
            credential,
          });
          if (kind === "done") {
            awaitsHost = false;
            // It is paired even if this fails.
            await confirmHost(host).catch(() => {});
            show("paired", [
              element("h1", "Paired"),
              element("p", "Your Mac is sending a test notification now."),
            ]);
            return;
          }
          if (kind === "unknown") mayBePaired = true;
          const isFinal = kind === "gone" || kind === "refused";
          if (mayBePaired && isFinal) {
            return "This code doesn't work any more. Look at your Mac: if it says Paired, it may be this phone, so run npm run phone -- test there. If a notification arrives here, you're done. Otherwise, get a new code and tap Use a new code.";
          }
          if (mayBePaired) {
            return "This phone may be paired already, but no reply came back. Tap again to find out, or look at your Mac.";
          }
          // This phone certainly isn't paired with that code.
          awaitsHost = false;
          await forgetUnconfirmedHost().catch(() => {});
          return isFinal
            ? "Your Mac didn't accept this code. Each one works once, for 15 minutes. Get a new one, then tap Use a new code."
            : "Couldn't reach your Mac. Check that hilo is running, then tap again.";
        },
      },
      {
        label: "Use a new code",
        className: "secondary",
        act: async () => show("pairing", pasteView()),
      },
    ]),
  ];
}

async function canNotify() {
  try {
    if (Notification.permission !== "granted") return false;
    const { pushManager } = await workerReady();
    return (await pushManager.getSubscription()) !== null;
  } catch {
    return false;
  }
}

/** @param {string} host */
const workingView = (host) => [
  element("h1", "Notifications work"),
  element("p", [
    "The test from your Mac arrived, so you're all set. This phone is paired through ",
    isolated(host),
    ", and will let you know when an agent wants to send something.",
  ]),
];

/** @param {string} host */
async function idleView(host) {
  const isOn = await canNotify();
  return [
    element("h1", isOn ? "Nothing to approve" : "Notifications are off"),
    element(
      "p",
      isOn
        ? ["Paired through ", isolated(host), "."]
        : "This phone won't hear about texts to approve. Turn them on in the phone's settings, or pair it again.",
    ),
    ...actionsView([pairAgainAction]),
  ];
}

/** @param {string} host */
function unconfirmedView(host) {
  awaitsHost = true;
  return [
    element("h1", "This phone may be paired"),
    element("p", [
      "No reply came back from ",
      isolated(host),
      ". If your Mac says Paired, run this in the lata folder there. A notification here will confirm it.",
    ]),
    element("p", "npm run phone -- test", "code"),
    element("p", "Otherwise, pair it again."),
    ...actionsView([pairAgainAction]),
  ];
}

/** Lets the worker's script load, and no other. */
function allowWorker() {
  const { trustedTypes } = /** @type {any} */ (globalThis);
  if (!trustedTypes) return "sw.js";
  const policy = trustedTypes.createPolicy("worker", {
    createScriptURL: () => "sw.js",
  });
  return policy.createScriptURL("");
}

/** The browser allows making it only once. @type {any} */
let workerAddress;

const registerWorker = async () => {
  workerAddress ??= allowWorker();
  return navigator.serviceWorker.register(workerAddress, {
    type: "module",
    updateViaCache: "none",
  });
};

const WORKER_MS = 10_000;
/** A tapped notification reaches the app this soon after it comes back. */
const BACK_MS = 1000;

/**
 * The browser's own promise for this never fails: if the worker can't start, it
 * waits forever.
 *
 * @returns {Promise<ServiceWorkerRegistration>}
 */
async function workerReady() {
  const problem = "The part that gets notifications didn't start.";
  await registerWorker().catch(() => {
    throw new Error(`${problem} Check your connection.`);
  });
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(problem)), WORKER_MS);
    }),
  ]);
}

async function startApp() {
  // A batch can be shown without it, and pairing says so if it fails.
  registerWorker().catch(() => {});
  const link = await latestLink();
  // Notifications may arrive, or be tapped, while the app is open. Look only
  // when the user comes back, so that nothing changes under their finger.
  /** Whether the user has seen a result, and then left or tapped something. */
  let isFinished = false;
  let cameBackAt = -Infinity;
  const finish = () => {
    if (isAnswering) return;
    isUnread = false;
    isFinished ||= ["done", "paired"].includes(main.className);
  };
  const refresh = async () => {
    const [latest, isTested, unconfirmed] = await Promise.all([
      latestLink(),
      hasTest(),
      unconfirmedHost(),
    ]);
    // Nothing below waits, because a result can arrive at any moment, and must
    // not be replaced before the user sees it.
    const isNewer = latest !== null && latest !== currentLink;
    // These have nothing that the user could be reading or answering.
    const isIdle = ["app", "paired"].includes(main.className);
    // Texts are still going out, or some weren't sent.
    const isFollowing = main.className === "progress";
    if (isAnswering) hasNewer ||= isNewer;
    else if (isNewer && (isUnread || hasNewer || isFollowing)) {
      hasNewer = true;
      offerNewer();
    } else if (
      isNewer ||
      isFinished ||
      (isIdle && isTested) ||
      (awaitsHost && !unconfirmed)
    ) {
      reload();
    }
  };
  const tryRefresh = () => refresh().catch(() => {});
  navigator.serviceWorker.addEventListener("message", ({ data }) => {
    // A tap can also bring the app back. Then the user hasn't seen it yet.
    const wasHere =
      !document.hidden && performance.now() - cameBackAt > BACK_MS;
    if (data === "opened" && wasHere) finish();
    tryRefresh();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return finish();
    cameBackAt = performance.now();
    tryRefresh();
  });
  if (link) {
    const kind = await showBatch(link);
    if (kind === "gone") await forgetLink(link).catch(() => {});
    return;
  }
  const host = await pairedHost();
  if (host && (await hasTest())) {
    await forgetTest();
    return show("paired", workingView(host));
  }
  if (host) return show("app", await idleView(host));
  const unconfirmed = await unconfirmedHost();
  show("app", unconfirmed ? unconfirmedView(unconfirmed) : pasteView());
}

async function start() {
  const { hash } = location;
  // Someone could cover part of a batch, or make the user tap something else.
  if (window.top !== window) show("framed", problemView("framed"));
  else if (isInstalled && !/^#\d/.test(hash)) await startApp();
  else if (readPairing(hash)) show("pairing", installView());
  else await showBatch(hash);
}
await start().catch(() => show("broken", problemView("broken")));

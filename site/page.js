// @ts-check
import {
  allowChallenge,
  answerBatch,
  makeCancel,
  proveTold,
  signApproval,
} from "./answer.js";
import { openBatch, readLink } from "./batch.js";
import { createTexts, TextError } from "./i18n.js";
import {
  createPasskey,
  disconnect,
  pairingId,
  readPairing,
  sendPairing,
  subscribe,
  unsubscribe,
} from "./pair.js";
import { askProgress, finalText, progressText } from "./progress.js";
import {
  attemptEnd,
  forgetAttempt,
  forgetLink,
  forgetMissed,
  forgetPairing,
  forgetReplaced,
  forgetTest,
  hasMissed,
  hasTest,
  isReplaced,
  latestLink,
  pairedHost,
  putCodeFirst,
  saveAttempt,
  savedAccount,
  savedAttempt,
  savedCode,
  savedConnection,
  savedDisconnectKey,
  savedLanguage,
} from "./saved.js";
import { formatSender, historyText } from "./sender.js";
import { makeVisible } from "./visible.js";

/** @import { Outcome } from "./answer.js" */
/** @import { Approval, Batch, Person, Problem, Recipient, SenderRequest } from "./batch.js" */
/** @import { Key, Texts } from "./i18n.js" */
/** @import { Pairing } from "./pair.js" */

/** The languages to use, the preferred one first. */
let preferred = [...navigator.languages];
/** What the page says, in one of them. */
let texts = createTexts(preferred);
/** @type {Texts["t"]} */
const t = (key, values) => texts.t(key, values);
/** @param {Key} key @param {Record<string, Node | string | number>} values */
const sentence = (key, values) => texts.sentence(key, values);

/** Only before something is shown, so that it is never in two languages. @param {string | null} language */
function prefer(language) {
  if (!language) return;
  preferred = [language, ...preferred];
  texts = createTexts(preferred);
}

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
  mark.setAttribute("aria-label", t("page.hiddenCharacter", { number }));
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
    ? sentence("page.person", {
        name: isolated(name),
        handle: isolated(handle),
      })
    : sentence("page.unknownPerson", { handle: isolated(handle) });

/** The same, for a text to only them. @param {Person} person */
const toPersonView = ({ name, handle }) =>
  name
    ? sentence("page.toPerson", {
        name: isolated(name),
        handle: isolated(handle),
      })
    : sentence("page.toUnknown", { handle: isolated(handle) });

/**
 * lata sends only a day, which would be the one before in some time zones.
 *
 * @param {string} day
 */
function formatDay(day) {
  const date = new Date(day);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString(texts.language, {
    dateStyle: "medium",
    timeZone: "UTC",
  });
}

/** @param {Recipient} to */
function recipientView(to) {
  if (to.kind === "person") return element("div", toPersonView(to), "to");
  if (to.kind === "missing_group") {
    return element("div", t("page.toMissingGroup"), "to");
  }
  const { members, last_used, title } = to;
  const view = [
    element("p", t("page.toGroup", { count: members.length })),
    element(
      "ul",
      members.map((member) => element("li", personView(member))),
    ),
    element(
      "p",
      last_used
        ? sentence("page.lastUsed", { date: isolated(formatDay(last_used)) })
        : t("page.neverUsed"),
      "quiet",
    ),
  ];
  // Last, so that it can't pass for a member.
  if (title) {
    view.push(
      element(
        "p",
        sentence("page.groupName", { title: isolated(title) }),
        "quiet",
      ),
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
      status.textContent = t("page.working");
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
  if (error instanceof TextError) return t(error.key);
  // The browser wrote the message, so it can be in another language.
  const { name, message } = /** @type {Error} */ (error);
  return name === "NotAllowedError"
    ? t("page.notAllowed")
    : t("page.notWorked", { message });
}

/** Whether an earlier answer about what is shown may have reached lata. */
let mayHaveArrived = false;
/** Whether an answer that also allows the recipient was sent. */
let mayHaveAllowed = false;

/** @param {Outcome} outcome @param {() => void} showDone */
function showOutcome(outcome, showDone) {
  if (outcome.kind === "unknown") mayHaveArrived = true;
  if (outcome.kind === "unknown" || outcome.kind === "try_again") {
    return mayHaveArrived ? t("page.mayHaveArrived") : t("page.busy");
  }
  if (outcome.kind === "refused") {
    return t("page.refused");
  }
  // Even forgetting would create the storage, in a browser.
  if (isInstalled) forgetLink(currentLink).catch(() => {});
  if (outcome.kind === "done") return showDone();
  const view = problemView(mayHaveArrived ? "answered" : "gone");
  if (mayHaveAllowed) {
    view.push(
      element("p", t("page.mayBeAllowed")),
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
  say(heading, t("page.approvedTitle"));
  say(facts, t("page.sending", { count }));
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
        say(note, t(isOld ? NOTES.old : NOTES[reply]));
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
          ? finalText(reply, texts)
          : {
              title: reply.is_paused
                ? t("progress.pausedTitle")
                : t("page.approvedTitle"),
              text: progressText(reply, texts),
            };
      const isStuck = reply.waiting > 0 && now - changedAt > STUCK_MS;
      if (facts.textContent !== text) isUnread = true;
      say(heading, title);
      say(facts, text);
      say(note, isStuck ? t(NOTES.stuck) : "");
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

/** @satisfies {Record<string, Key>} */
const NOTES = {
  no_reply: "page.noteOutOfDate",
  // Something else may have answered while hilo restarts. If lata never said
  // anything, hilo or lata may really be older.
  unsupported: "page.noteOutOfDate",
  old: "page.noteOld",
  gone: "page.noteGone",
  stuck: "page.noteStuck",
};

/** Only closes the screen. Sending goes on. */
function doneView() {
  const action = {
    label: t("page.done"),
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
/** Whether a passkey is being made and sent to lata, to connect the phone. */
let isSendingPairing = false;
/** Whether something arrived while the phone was connecting or disconnecting. */
let hasSkipped = false;
/** Looks for what arrived. The app sets it. */
let refreshNow = () => {};

/** Once connecting or disconnecting is done, and the user can see the result. */
function catchUp() {
  if (!hasSkipped) return;
  hasSkipped = false;
  refreshNow();
}

/** A newer batch came, but the user hasn't finished with what is shown. */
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
    label: t(isConnecting() ? "page.showRequest" : "page.showNewer"),
    // Otherwise the user could miss that their answer may have gone through.
    act: async () => {
      if (isAnswering) return t("page.waitForAnswer");
      // Loading the page again would lose lata's reply.
      if (isSendingPairing || isDisconnecting) return t("page.working");
      // Or the page would open with that again.
      await putCodeFirst(false).catch(() => {});
      if (main.className === "replaced") await forgetReplaced();
      reload();
    },
  };
  main.append(element("div", actionsView([action]), "newer"));
}

/**
 * The way back to the code for the Mac, below a request or what became of it.
 * Nothing changes by itself, because the user may be reading a warning.
 */
async function offerCode() {
  const { signal } = shown;
  const [action] = await codeActions();
  if (!action || signal.aborted || main.querySelector(".code-offer")) return;
  main.append(element("div", actionsView([action]), "finish code-offer"));
}

/**
 * Only while the user is here, because a screen reader may not read what
 * changed before. Coming back offers the request again, and so gets here again.
 */
function announceNewer() {
  // Setting it again could repeat it.
  if (document.hidden || notice.textContent) return;
  notice.textContent = t(
    isConnecting() ? "page.requestWaiting" : "page.newerWaiting",
  );
}

/** Whether the user is connecting or disconnecting, where no request is shown. */
const isConnecting = () =>
  ["pairing", "disconnecting"].includes(main.className);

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
  label: link.isSender ? t("page.dontAllow") : t("page.cancel"),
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
                element("h1", t("page.notAllowedSenderTitle")),
                element("p", t("page.notAllowedSender")),
              ]
            : [
                element("h1", t("page.cancelledTitle")),
                element("p", cancelledText(count, to)),
              ],
        ),
      );
    }),
});

/** @param {number} count @param {Recipient | null} to Whom the user will still be asked about, if they checked the box. */
function cancelledText(count, to) {
  if (!to) return t("page.cancelledText", { count });
  return to.kind === "person"
    ? sentence("page.cancelledAskPerson", { count, name: shortName(to) })
    : t("page.cancelledAskGroup", { count });
}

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
  label: t("page.allow"),
  act: () =>
    answering(async () => {
      const { signal } = shown;
      const signed = await signApproval(approval, signal);
      const outcome = await answerBatch(approval, signed, "approved", () =>
        checkStillShown(signal),
      );
      return showOutcome(outcome, () =>
        show("done", [
          element("h1", t("page.allowedSenderTitle")),
          element(
            "p",
            sentence("page.allowedSender", {
              sender: isolated(formatSender(sender)),
            }),
          ),
        ]),
      );
    }),
});

/** Someone in the middle of a sentence. @param {Person} person */
const shortName = ({ name, handle }) => isolated(name || formatSender(handle));

/**
 * If it wasn't allowed although the box was checked, an earlier answer without
 * it arrived first.
 *
 * @param {Recipient} to @param {boolean} isAllowed
 */
function allowedLine(to, isAllowed) {
  if (to.kind === "person") {
    const key = isAllowed ? "page.allowedPerson" : "page.stillAskedPerson";
    return element("p", sentence(key, { name: shortName(to) }));
  }
  return element(
    "p",
    t(isAllowed ? "page.allowedGroup" : "page.stillAskedGroup"),
  );
}

/** @param {Recipient} to */
function allowNote(to) {
  if (to.kind !== "person") return t("page.allowGroupNote");
  if (to.name) {
    return sentence("page.allowPersonNote", {
      handle: isolated(formatSender(to.handle)),
    });
  }
  return to.handle.includes("@")
    ? t("page.allowUnknownAddressNote")
    : t("page.allowUnknownNumberNote");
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
    element(
      "span",
      to.kind === "person"
        ? sentence("page.allowPerson", { name: shortName(to) })
        : t("page.allowGroup"),
    ),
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
  label: t("page.approve", { count }),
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
        return t("page.refusedRecipient");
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
  const date = expiresAt.toLocaleString(texts.language, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return element("p", t("page.origin", { host, date }), "quiet");
}

/** @param {SenderRequest} request */
function senderView({ host, expiresAt, sender, history, approval }) {
  return [
    element("h1", t("page.senderTitle")),
    element("div", [isolated(formatSender(sender))], "to who"),
    element(
      "p",
      `${t("page.notInContacts")}\n${historyText(history, texts)}`,
      "lines",
    ),
    element("p", t("sender.allowing")),
    ...actionsView([
      allowAction(approval, sender),
      cancelAction({ ...approval, isSender: true }),
    ]),
    originView(host, expiresAt),
  ];
}

/** @param {Batch} batch @param {BufferSource} challenge */
function batchView(batch, challenge) {
  const { host, expiresAt, alsoAllows, offersAllow } = batch;
  const count = batch.texts.length;
  const to = offersAllow ? batch.texts[0]?.to : undefined;
  const offer = to ? { to, challenge, ...allowView(to) } : null;
  const cards = batch.texts.map(({ to, text }, index) =>
    element("li", [
      element(
        "p",
        t("page.cardNumber", { number: index + 1, total: count }),
        "quiet",
      ),
      recipientView(to),
      textView(text),
    ]),
  );
  const list = element("ol", cards);
  // Safari doesn't call it a list without its numbers.
  list.setAttribute("role", "list");
  return [
    element("h1", t("page.batchTitle", { count })),
    element("p", t("page.batchIntro")),
    list,
    ...(alsoAllows === null
      ? []
      : [element("p", t("page.alsoAllows", { count: alsoAllows }))]),
    ...(offer ? [offer.view] : []),
    // Last, so that everything there is to check comes before it.
    ...actionsView([
      approveAction(batch.approval, count, alsoAllows, offer),
      cancelAction({ ...batch.approval, isSender: false }, offer),
    ]),
    originView(host, expiresAt),
  ];
}

/** @type {Record<Problem["kind"] | "answered" | "cut_off" | "framed" | "broken", [title: Key, text: Key]>} */
const PROBLEMS = {
  gone: ["page.goneTitle", "page.goneText"],
  answered: ["page.answeredTitle", "page.answeredText"],
  try_again: ["page.tryAgainTitle", "page.tryAgainText"],
  warning: ["page.dontApproveTitle", "page.warningText"],
  cut_off: ["page.dontApproveTitle", "page.cutOffText"],
  broken: ["page.brokenTitle", "page.brokenText"],
  framed: ["page.framedTitle", "page.framedText"],
  update: ["page.updateTitle", "page.updateText"],
  bad_link: ["page.badLinkTitle", "page.badLinkText"],
};

/**
 * What the tab is called. Always fixed words, because the browser keeps it in
 * its history. A problem is called what its heading says.
 *
 * @type {Record<string, Key>}
 */
const TITLES = {
  ...Object.fromEntries(
    Object.entries(PROBLEMS).map(([kind, [title]]) => [kind, title]),
  ),
  batch: "page.batchPage",
  sender: "page.senderPage",
  progress: "page.progressPage",
  done: "page.donePage",
  pairing: "page.connectPage",
  paired: "page.connectedPage",
  settings: "page.settings",
  disconnecting: "page.settings",
  disconnected: "page.disconnectedTitle",
  unproven: "page.disconnectedTitle",
  replaced: "page.anotherTitle",
};

/** @returns {{ label: string, className?: string, act: () => Promise<string | void> }} */
const retryAction = () => ({
  label: t("page.tryAgain"),
  // The user may have tapped Cancel since, without getting a reply.
  act: async () => (mayHaveArrived ? t("page.answeredBefore") : reload()),
});

/** @param {keyof typeof PROBLEMS} kind */
function problemView(kind) {
  const [title, text] = PROBLEMS[kind];
  const view = [element("h1", t(title)), element("p", t(text))];
  if (kind === "try_again" || kind === "broken") {
    const button = element("button", t("page.tryAgain"));
    button.addEventListener("click", reload);
    view.push(button);
  }
  // Otherwise the app would be stuck if that hilo never comes back.
  if (kind === "try_again" && isInstalled) {
    view.push(
      element("p", t("page.connectAgainMoved"), "quiet"),
      ...actionsView([connectAgainAction()]),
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
          ? t("page.cutOffTry", { button: t("page.tryAgain") })
          : t("page.answeredBefore"),
      ),
    );
  }
  if (kind === "warning" || kind === "cut_off") {
    const link = readLink(currentLink);
    const actions = canRetry ? [retryAction()] : [];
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
  const name = TITLES[kind];
  document.title = name ? t(name) : "lata";
  document.documentElement.lang = texts.language;
  main.className = kind;
  onCode = null;
  codeStep = null;
  main.replaceChildren(...view);
  notice.textContent = "";
  main.removeAttribute("aria-busy");
  // It may have taken so long that start.js gave up.
  document.querySelector(".failed")?.setAttribute("hidden", "");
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
  // For start.js: this ends by itself, however long it takes.
  main.className = "loading";
  const result = await openBatch(link);
  if (result.kind === "batch" || result.kind === "sender") {
    prefer(result.language);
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
    element("h1", t("page.installTitle")),
    element("p", t("page.installIntro")),
    element(
      "ol",
      [
        t("page.installCopy", { button: t("page.copy") }),
        t("page.installShare"),
        t("page.installOpen", { button: t("page.paste") }),
      ].map((step) => element("li", step)),
      "steps",
    ),
    ...actionsView([
      {
        label: t("page.copy"),
        act: async () => {
          await navigator.clipboard.writeText(location.href);
          return t("page.copied");
        },
      },
    ]),
  ];
}

/** Leaves the steps for connecting. Whatever is still connected stays so. */
const backAction = () => ({
  label: t("page.back"),
  className: "secondary",
  act: async () => {
    // Or the page would open with that again.
    await putCodeFirst(false).catch(() => {});
    reload();
  },
});

/**
 * The first step in the app, because it can't see what the browser opened.
 *
 * @param {"first" | "again" | "other"} reason
 */
function pasteView(reason) {
  return [
    element("h1", t("page.connectTitle")),
    ...(reason === "other" ? [element("p", t("page.connectOtherNote"))] : []),
    element("p", t("page.pasteText")),
    element("p", "npm run phone -- connect mac.example.com", "code"),
    element("p", t("page.pasteCopied", { button: t("page.paste") })),
    ...actionsView([
      {
        label: t("page.paste"),
        act: async () => {
          const pairing = readPairing(await navigator.clipboard.readText());
          if (!pairing) {
            return t("page.linkAgain", { button: t("page.copy") });
          }
          await showStep(notificationsView(pairing));
        },
      },
      ...(reason === "first" ? [] : [backAction()]),
    ]),
  ];
}

/**
 * Keeps offering a request that came during an earlier step.
 *
 * @param {Node[]} view
 * @param {"pairing" | "disconnecting" | "replaced"} [kind]
 */
async function showStep(view, kind = "pairing") {
  show(kind, view);
  // Connecting to another account forgets what the old one asked.
  if (hasNewer && (await latestLink().catch(() => null))) offerNewer();
}

const connectAgainAction = () => ({
  label: t("page.connectAgain"),
  className: "secondary",
  act: () => showStep(pasteView("again")),
});

/** Each step needs its own tap, or iOS doesn't ask. @param {Pairing} pairing */
function notificationsView(pairing) {
  return [
    element("h1", t("page.notificationsTitle")),
    element(
      "p",
      sentence("page.notificationsText", { host: isolated(pairing.host) }),
    ),
    ...actionsView([
      {
        label: t("page.turnOnNotifications"),
        act: async () => {
          const subscription = await subscribe(
            pairing,
            workerReady,
            forgetPairing,
          );
          if (!subscription) {
            return t("page.notificationsOff");
          }
          // Here, because Safari may refuse to make a passkey if anything else
          // is awaited after the tap for that.
          const { host } = pairing;
          const id = await pairingId(pairing);
          const attempt = await savedAttempt(id).catch(() => null);
          const wasSent = attempt !== null;
          // A new passkey would look like another phone to lata.
          if (attempt) credentials.set(host, attempt.passkey);
          await showStep(passkeyView(pairing, subscription, id, wasSent));
        },
      },
      backAction(),
    ]),
  ];
}

/**
 * Made for each host, and kept, so that trying again doesn't create another,
 * even with a new code.
 *
 * @type {Map<string, import("./saved.js").Passkey>}
 */
const credentials = new Map();

const TEST_COMMAND = "npm run phone -- test";
const STATUS_COMMAND = "npm run phone -- status";
const REMOVE_COMMAND = "npm run phone -- remove";

/**
 * Shows the code for the Mac once it arrives. Null while the user isn't waiting
 * for one, so that nothing else is replaced.
 *
 * @type {(() => Promise<void>) | null}
 */
let onCode = null;
/**
 * The pairing whose code the page shows or waits for.
 *
 * @type {string | null}
 */
let codeStep = null;

/**
 * @typedef {{ pairing: Pairing, phone: object }} Sent
 * @param {Sent | null} sent What to send again. Null if the app was closed since.
 * @param {boolean} [isUnsure] Whether no reply came, so that lata may not know this phone.
 */
async function showCodeStep(sent, isUnsure = false) {
  awaitsHost = true;
  const [attempt, saved] = await Promise.all([savedAttempt(), savedCode()]);
  // lata stopped waiting, or connected this phone, before its reply came.
  if (!attempt) return reload();
  await showStep(saved ? codeView(saved.digits) : codeWaitView(sent, isUnsure));
  codeStep = attempt.id;
  if (!saved) onCode = () => showCodeStep(sent);
  leaveInTime(shown.signal);
}

/**
 * Leaves the code once the Mac no longer waits for it. If the app isn't open
 * then, it does so when the user comes back.
 *
 * @param {AbortSignal} signal
 */
async function leaveInTime(signal) {
  const end = await attemptEnd().catch(() => null);
  if (signal.aborted) return;
  // Without one, lata has said since the page read it that this is over.
  const left = (end ?? 0) - Date.now();
  if (left <= 0) refreshNow();
  else setTimeout(() => leaveInTime(signal), left);
}

const newCodeAction = () => ({
  label: t("page.useNewCode"),
  className: "secondary",
  act: () => showStep(pasteView("again")),
});

/** @param {string} code */
function codeView(code) {
  // In two parts, which a large text size can put below each other.
  const parts = [code.slice(0, 3), code.slice(3)];
  const digits = element(
    "p",
    parts.map((part) => element("span", part)),
    "digits",
  );
  digits.setAttribute("aria-hidden", "true");
  return [
    element("h1", t("page.codeTitle")),
    digits,
    // Otherwise a screen reader would say it as a number.
    element("p", [...code].join(" "), "spoken"),
    element("p", t("page.codeText")),
    element(
      "p",
      t("page.codeEnded", { button: t("page.useNewCode") }),
      "quiet",
    ),
    ...actionsView([newCodeAction(), backAction()]),
  ];
}

/** Because the user may have typed the code, and the test didn't arrive. */
const stoppedText = () =>
  t("page.codeStopped", {
    command: TEST_COMMAND,
    button: t("page.useNewCode"),
  });

/** @param {Sent | null} sent @param {boolean} isUnsure */
function codeWaitView(sent, isUnsure) {
  const again = {
    label: t("page.sendCodeAgain"),
    act: async () => {
      if (!sent) return;
      isSendingPairing = true;
      try {
        const { kind } = await sendPairing(sent.pairing, sent.phone);
        // Now lata certainly knows this phone.
        if (kind === "waiting" && isUnsure) return showCodeStep(sent);
        if (kind === "waiting") return t("page.codeSentAgain");
        if (kind === "unknown") {
          return t("page.codeUnsure", { button: t("page.sendCodeAgain") });
        }
        return kind === "gone" || kind === "refused"
          ? stoppedText()
          : t("page.unreachable");
      } finally {
        isSendingPairing = false;
        catchUp();
      }
    },
  };
  return [
    element("h1", t("page.codeWaitTitle")),
    element(
      "p",
      isUnsure
        ? t("page.codeUnsure", { button: t("page.sendCodeAgain") })
        : t("page.codeWaitText"),
    ),
    ...actionsView([...(sent ? [again] : []), newCodeAction(), backAction()]),
  ];
}

/** Whether the app is waiting to hear that it is paired. */
let awaitsHost = false;

/**
 * @param {Pairing} pairing
 * @param {object} subscription
 * @param {string} id Of the pairing.
 * @param {boolean} wasSent Whether lata may already know this phone, from before the app was closed.
 */
function passkeyView(pairing, subscription, id, wasSent) {
  const { host } = pairing;
  return [
    element("h1", t("page.passkeyTitle")),
    element("p", t("page.passkeyText")),
    ...actionsView([
      {
        label: t("page.createPasskey"),
        act: async () => {
          isSendingPairing = true;
          try {
            const passkey =
              credentials.get(host) ?? (await createPasskey(pairing));
            credentials.set(host, passkey);
            await saveAttempt({ host, id, passkey });
            const phone = { subscription, credential: passkey };
            const { kind } = await sendPairing(pairing, phone);
            // Without a reply the code may still come, such as with an older
            // hilo, which doesn't pass on that lata waits. So the app has to
            // look out for it, but says that it isn't sure.
            if (kind === "waiting" || kind === "unknown") {
              return showCodeStep({ pairing, phone }, kind === "unknown");
            }
            const isFinal = kind === "gone" || kind === "refused";
            if (wasSent) return isFinal ? stoppedText() : t("page.unreachable");
            // This phone certainly isn't connected with that code.
            await forgetAttempt(id).catch(() => {});
            // Or coming back would look as if it had worked.
            awaitsHost = (await savedAttempt().catch(() => null)) !== null;
            return isFinal
              ? t("page.codeRefused", { button: t("page.useNewCode") })
              : t("page.unreachable");
          } finally {
            isSendingPairing = false;
            catchUp();
          }
        },
      },
      newCodeAction(),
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

const workingView = () => [
  element("h1", t("page.workingTitle")),
  element("p", t("page.workingText")),
];

/** Says so if connecting again dropped a request, which needs the old passkey. */
const missedView = async () =>
  (await hasMissed().catch(() => false))
    ? [element("p", t("page.missedRequest"))]
    : [];

/** The way back to a code that the user left. */
const codeActions = async () =>
  (await savedCode().catch(() => null))
    ? [
        {
          label: t("page.showCode"),
          className: "secondary",
          act: async () => {
            if (isAnswering) return t("page.waitForAnswer");
            await putCodeFirst(true);
            reload();
          },
        },
      ]
    : [];

async function idleView() {
  const missed = await missedView();
  const code = await codeActions();
  const settings = {
    label: t("page.settings"),
    className: "link",
    act: showSettings,
  };
  if (await canNotify()) {
    return [
      element("h1", t("page.idleTitle")),
      ...missed,
      ...actionsView([...code, settings]),
    ];
  }
  return [
    element("h1", t("page.idleOffTitle")),
    element("p", t("page.idleOffText")),
    ...missed,
    ...actionsView([...code, connectAgainAction(), settings]),
  ];
}

/** Whose account the phone is connected to, and how to change that. */
async function showSettings() {
  const { signal } = shown;
  const [host, account] = await Promise.all([pairedHost(), savedAccount()]);
  // The user may have tapped something else since.
  if (signal.aborted) return;
  if (!host) return reload();
  const { name, addresses } = account ?? { name: null, addresses: [] };
  const accountView = account
    ? [
        element("p", t("page.accountIntro")),
        ...(name ? [element("p", [isolated(name)], "to who")] : []),
        ...addresses.map((address) =>
          element("p", [isolated(formatSender(address))], "address"),
        ),
      ]
    : [
        element("p", t("page.accountUnknown")),
        element("p", TEST_COMMAND, "code"),
      ];
  show("settings", [
    element("h1", t("page.settings")),
    ...accountView,
    element(
      "p",
      sentence("page.connectedThrough", { host: isolated(host) }),
      "quiet",
    ),
    ...actionsView([
      {
        label: t("page.connectOther"),
        className: "secondary",
        act: () => showStep(pasteView("other")),
      },
      {
        label: t("page.disconnect"),
        className: "secondary",
        act: async () => show("disconnecting", disconnectView(host)),
      },
      backAction(),
    ]),
  ]);
}

/** Nothing may load the page again halfway. */
let isDisconnecting = false;

/**
 * Asks lata to remove this phone, unless there is no key to ask with. Returns
 * whether lata proved that it did, or what went wrong.
 *
 * @param {string} host
 * @param {import("./saved.js").DisconnectKey | null} key
 */
async function disconnectPhone(host, key) {
  isDisconnecting = true;
  try {
    const kind = key ? (await disconnect(host, key)).kind : "gone";
    // "gone" is also what lata says if its first reply was lost, or if the user
    // removed the phone on the Mac.
    if (key && kind !== "done" && kind !== "gone") {
      await showStep(failedView(host, key), "disconnecting");
      return;
    }
    // The user began to connect again since, and that may have worked.
    if (key && kind === "gone" && (await savedAttempt())) {
      await showStep(noKeyView(host, key), "disconnecting");
      return;
    }
    const isProven = kind === "done";
    // Otherwise notifications could go on for a phone that says it is
    // disconnected.
    if (!(await unsubscribe(workerReady)) && !isProven) {
      return t("page.disconnectOnlyFailed");
    }
    await forgetPairing();
    await forgetMissed();
    hasNewer = false;
    showDisconnected(isProven);
  } finally {
    isDisconnecting = false;
    catchUp();
  }
}

/** @param {boolean} isProven Without lata's proof, hilo could have made it up. */
function showDisconnected(isProven) {
  // The second stays when the user comes back, because it says what to do on
  // the Mac.
  show(isProven ? "disconnected" : "unproven", [
    element("h1", t("page.disconnectedTitle")),
    element("p", t("page.disconnectedText")),
    ...(isProven
      ? []
      : [
          element(
            "p",
            t("page.disconnectedCheck", { command: REMOVE_COMMAND }),
          ),
          element("p", STATUS_COMMAND, "code"),
        ]),
    ...actionsView([connectAgainAction()]),
  ]);
}

/** Asks first, because connecting again takes the Mac. @param {string} host */
function disconnectView(host) {
  return [
    element("h1", t("page.disconnectTitle")),
    element("p", t("page.disconnectText")),
    element("p", t("page.disconnectLost")),
    element("p", REMOVE_COMMAND, "code"),
    ...actionsView([
      {
        label: t("page.disconnect"),
        act: async () => {
          const key = await savedDisconnectKey();
          if (key) return disconnectPhone(host, key);
          await showStep(noKeyView(host), "disconnecting");
        },
      },
      backAction(),
    ]),
  ];
}

/**
 * The Mac didn't answer, or something else did. It may be gone for good, and the
 * phone mustn't be stuck with it.
 *
 * @param {string} host
 * @param {import("./saved.js").DisconnectKey} key
 */
function failedView(host, key) {
  return [
    element("h1", t("page.disconnectFailedTitle")),
    element("p", t("page.disconnectFailed")),
    element("p", t("page.disconnectMacGone")),
    ...actionsView([
      {
        label: t("page.tryAgain"),
        act: () => disconnectPhone(host, key),
      },
      {
        label: t("page.disconnectOnly"),
        className: "secondary",
        act: () => disconnectPhone(host, null),
      },
      backAction(),
    ]),
  ];
}

/**
 * A test brings the key. That can't help if the Mac no longer knows this phone,
 * or if lata is too old, so the user can go on without the Mac.
 *
 * @param {string} host
 * @param {import("./saved.js").DisconnectKey | null} [failed] The key that the Mac didn't know.
 */
function noKeyView(host, failed = null) {
  return [
    element("h1", t("page.disconnectTitle")),
    element("p", t("page.disconnectNeedsTest")),
    element("p", TEST_COMMAND, "code"),
    element("p", t("page.disconnectNoHelp")),
    ...actionsView([
      {
        label: t("page.tryAgain"),
        act: async () => {
          const key = await savedDisconnectKey();
          return key && key.id !== failed?.id
            ? disconnectPhone(host, key)
            : t("page.disconnectNoTest");
        },
      },
      {
        label: t("page.disconnectOnly"),
        className: "secondary",
        act: () => disconnectPhone(host, null),
      },
      backAction(),
    ]),
  ];
}

/**
 * Another phone was connected, in place of this one or with the same QR code. It
 * may be someone else's, so this stays until the user connects this one or goes on.
 *
 * @param {boolean} isConnected Whether this phone is still connected to another Mac.
 */
async function replacedView(isConnected) {
  awaitsHost = true;
  const goOn = {
    ...backAction(),
    act: async () => {
      await forgetReplaced();
      reload();
    },
  };
  return [
    element("h1", t("page.anotherTitle")),
    element("p", t("page.anotherText")),
    element("p", t("page.anotherUndo")),
    element("p", REMOVE_COMMAND, "code"),
    ...actionsView([
      ...(await codeActions()),
      connectAgainAction(),
      ...(isConnected ? [goOn] : []),
    ]),
  ];
}

/** @param {string} host */
async function unconfirmedView(host) {
  awaitsHost = true;
  return [
    element("h1", t("page.unconfirmedTitle")),
    element("p", sentence("page.unconfirmedText", { host: isolated(host) })),
    element("p", TEST_COMMAND, "code"),
    element("p", t("page.unconfirmedElse")),
    ...actionsView([...(await codeActions()), connectAgainAction()]),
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
  await registerWorker().catch(() => {
    throw new TextError("page.workerOffline");
  });
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => {
      setTimeout(() => reject(new TextError("page.workerFailed")), WORKER_MS);
    }),
  ]);
}

/** The app was closed while the user was connecting, and the code may still come. */
function awaitCode() {
  onCode = () => showCodeStep(null);
}

async function startApp() {
  // A batch can be shown without it, and pairing says so if it fails.
  registerWorker().catch(() => {});
  prefer(await savedLanguage().catch(() => null));
  sayOpening();
  const [link, code, connection] = await Promise.all([
    latestLink(),
    savedCode(),
    savedConnection(),
  ]);
  // Notifications may arrive, or be tapped, while the app is open. Look only
  // when the user comes back, so that nothing changes under their finger.
  /** Whether the user has seen a result, and then left or tapped something. */
  let isFinished = false;
  let cameBackAt = -Infinity;
  const finish = () => {
    if (isAnswering) return;
    isUnread = false;
    isFinished ||= ["done", "paired", "disconnected"].includes(main.className);
  };
  const refresh = async () => {
    const [latest, isTested, attempt, code, end, confirmed, isLost] =
      await Promise.all([
        latestLink(),
        hasTest(),
        savedAttempt(),
        savedCode(),
        attemptEnd(),
        savedConnection(),
        isReplaced(),
      ]);
    // Nothing below waits, because a result can arrive at any moment, and must
    // not be replaced before the user sees it.
    const isNewer = latest !== null && latest !== currentLink;
    const isOver = end !== null && Date.now() >= end;
    // These have nothing that the user could be reading or answering.
    const isIdle = ["app", "paired"].includes(main.className);
    // Texts are still going out, or some weren't sent.
    const isFollowing = main.className === "progress";
    // A notification said that the phone is connected after all, or that lata
    // stopped waiting. The second mustn't interrupt the steps for a new QR code.
    const isNewHost = confirmed !== undefined && confirmed !== connection;
    const isSettled =
      awaitsHost && !attempt && (isNewHost || codeStep !== null || isIdle);
    if (isDisconnecting || isSendingPairing) {
      hasSkipped = true;
      return;
    }
    if (isAnswering) hasNewer ||= isNewer;
    else if (isSettled) reload();
    // Not during the steps for a new QR code. Going back from there shows it.
    else if (isLost && (isIdle || main.className === "settings")) reload();
    else if (codeStep && (isOver || attempt?.id !== codeStep)) {
      // lata stopped waiting, and an earlier attempt may be the latest again.
      await putCodeFirst(false);
      reload();
    } else if (code && !code.isLeft && onCode) await onCode();
    else if (code?.isFirst && main.className === "settings") reload();
    else if (
      isNewer &&
      (isUnread || hasNewer || isFollowing || isConnecting())
    ) {
      hasNewer = true;
      offerNewer();
    } else if (isNewer || isFinished || (isIdle && isTested)) {
      reload();
    } else if (main.className === "settings" && isTested) {
      // The user may have just run it to have the account shown here.
      showSettings()
        .then(forgetTest)
        .catch(() => {});
    }
  };
  const tryRefresh = () => refresh().catch(() => {});
  refreshNow = tryRefresh;
  navigator.serviceWorker.addEventListener("message", ({ data }) => {
    // A tap can also bring the app back. Then the user hasn't seen it yet.
    const wasHere =
      !document.hidden && performance.now() - cameBackAt > BACK_MS;
    if (data === "opened" && wasHere) finish();
    // The user tapped it, so it may take the place of anything but an answer.
    // It must not take away that an answer may have gone through either.
    const isAbout = { code: savedCode, replaced: isReplaced }[String(data)];
    if (isAbout && !isSendingPairing && !isDisconnecting) {
      const isWarning = isAnswering || isUnread || mayHaveArrived;
      isAbout()
        .then((isThere) => {
          if (isThere && !isWarning) return reload();
          tryRefresh();
          return offerCode();
        })
        .catch(() => {});
      return;
    }
    tryRefresh();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return finish();
    cameBackAt = performance.now();
    tryRefresh();
  });
  // The app was closed before the user typed it.
  if (code?.isFirst) {
    hasNewer = link !== null;
    return showCodeStep(null);
  }
  const host = await pairedHost();
  if (await isReplaced()) {
    // A request can only be from another Mac then.
    hasNewer = link !== null;
    await showStep(await replacedView(host !== undefined), "replaced");
    if (await savedAttempt()) awaitCode();
    return;
  }
  if (link) {
    const kind = await showBatch(link);
    await offerCode();
    if (kind === "gone") await forgetLink(link).catch(() => {});
    return;
  }
  if (host && (await hasTest())) {
    await forgetTest();
    show("paired", [...workingView(), ...(await missedView())]);
    if (await savedAttempt()) awaitCode();
    return offerCode();
  }
  if (host) {
    show("app", await idleView());
    if (await savedAttempt()) awaitCode();
    // Only here, because the screens before this one come and go by themselves.
    return forgetMissed().catch(() => {});
  }
  const attempt = await savedAttempt();
  show(
    "app",
    attempt ? await unconfirmedView(attempt.host) : pasteView("first"),
  );
  if (attempt) awaitCode();
}

/** In the page's language, once it is known. */
function sayOpening() {
  document.title = t("page.batchPage");
  document.documentElement.lang = texts.language;
  main.replaceChildren(element("h1", t("page.opening")));
}

async function start() {
  const { hash } = location;
  sayOpening();
  // Someone could cover part of a batch, or make the user tap something else.
  if (window.top !== window) show("framed", problemView("framed"));
  else if (isInstalled && !/^#\d/.test(hash)) await startApp();
  else if (readPairing(hash)) show("pairing", installView());
  else await showBatch(hash);
}
await start().catch(() => show("broken", problemView("broken")));

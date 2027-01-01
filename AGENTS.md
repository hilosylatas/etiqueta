# AGENTS.md

Standing rules for any coding agent working in this repo. Read [Approval from a phone](https://github.com/hilosylatas/lata/blob/main/docs/design.md#approval-from-a-phone) in lata's design doc first.

## What this is

A static page that shows what an agent is asking for through [lata](https://github.com/hilosylatas/lata): texts it wants to send, or a sender whose texts it wants to read. It gets that, encrypted, from [hilo](https://github.com/hilosylatas/hilo). It is also an app for the Home Screen, called lata there: once connected to lata, it gets notifications, and the user approves there with a passkey.
- `site/` is the published site, exactly as it is. Put nothing else in it.
  - `batch.js`: reads the link, then gets, checks and decrypts the texts or the sender. No DOM.
  - `sender.js`: the wording about a sender. No DOM.
  - `visible.js`: finds characters that can't be seen. No DOM.
  - `answer.js`: signs and sends the user's answer. `pair.js`: connects and disconnects a phone. No DOM.
  - `progress.js`: asks lata how sending goes, only while the user is looking. Don't keep it: lata has the record. No DOM.
  - `notification.js` and `sw.js`: show lata's notifications.
  - `saved.js`: the little that the app keeps.
  - `page.js`: shows the result, the settings, and the steps for connecting a phone.
  - `start.js`: opens `page.js`, or says that it can't. Keep it to what much older browsers can run.
  - `i18n.js`: picks the language and the texts, which are in `locales/`. No DOM.
  - `i18next.js`: an exact copy from npm, with its license. Never edit it. To update it, change the version in `package.json` and copy both files again.
- `test/browser.ts` runs the page in Chrome without a server or network.
- `.github/workflows/site.yml` checks every pull request, and publishes `site/` when main changes and the checks pass. Use only GitHub's own actions there, pinned to a commit.

## Hard rules

1. **Never show anything that failed a check.** Show a warning alone.
2. **Never leave anything out.** If part of a batch can't be shown, or doesn't fit on the screen, refuse all of it.
3. **Everything from hilo and in the link is hostile,** and so are names and texts. Add them to the page only as text, never as HTML.
4. **No dependencies in the page, and nothing from other sites.** The only exception is the copy of i18next, for plurals. Don't loosen the content security policy.
5. **Never log or send** what the page opens, or any part of the link except the ID, which goes to hilo. **Store only** what `saved.js` does, and only in the installed app: the latest link, until it is answered or gone, the times of its notification and of the last test, the hostname that it is connected through, also while it isn't confirmed, the account's name, phone numbers and emails, the key that only disconnects the phone, which connection that is, for the last few attempts to connect that lata hasn't confirmed, when they began, the code to type on the Mac, and the ID and public key of the passkey that it is for, whether connecting again dropped a request, whether lata connected another phone and not this one, and the language that lata used last. A page in a browser stores nothing.
6. **A change must not break links from the lata people already run.** The format belongs to lata's `src/send/approval.ts`. Format 2 is a batch of texts, and format 3 a sender. A breaking change needs a new version number there, and the page must open both until lata has stopped sending the old one. Connecting and answers belong to lata's `src/phone/`, and `test/fixtures/` has examples from its real code.
7. **Never offer to approve** a batch unless all of it is on the screen, and sign only the ID of that batch. If the user checked the box to allow the recipient, sign the hash that `answer.js` makes from that ID instead, never anything else. The same goes for a sender, which has no such box. Never replace what is shown unless the user just came back or tapped a notification.
8. **How sending goes is a convenience, not a record.** The app shows it only while it is open. lata has the record, and the agent can ask for it. Only what lata signed may change the result on the screen, or let the app move on from it. Anything else only adds a note. "Sent" means that Messages sent it, not that it was delivered, and the app stops asking then.
9. Tests use made-up names, numbers and texts.

## Stack and conventions

- Plain JavaScript that browsers run directly, with types in comments. Tests are TypeScript, run by Node 26. No build step.
- Small, focused modules. Comments say why, not what.
- Start each script in `site/` with `// @ts-check`, or its types aren't checked.
- The page needs iOS 17.2, or Safari 17.2 on a Mac. If a change needs a newer one, ask first, and change it in the README and in `index.failedText` in every language. A test in Chrome doesn't show what an older Safari can run.

## Wording

- What the user reads is in `site/locales/`, as whole sentences with `{{placeholders}}`. Never put a sentence together from pieces. A key is the file that uses it, then a name: `t("page.allow")` in `page.js`. Use `sentence()` for a name or number that needs its own element.
- Give each key a note in `test/notes.json`, and follow the [glossary](https://github.com/hilosylatas/.github/blob/main/docs/glossary.md). Where lata says the same thing, use the same words.
- Add a language to `i18n.js` only once a fluent speaker has checked it, and add its `index` texts to `index.html`. `npm run translations -- es` lists the texts to check.
- If you change what an English text means, change every translation in the same pull request. List each changed translation in its description, so that a fluent speaker can check it.
- lata says which language to use, in the encrypted request and the notification. It only picks from the list, and never brings its own wording.
- If a translation lacks anything, the whole page is in English, so that a warning is never half translated.

## Commands

- Install: `npm ci`
- Test: `npm test`
- See it in Chrome: `npm run preview`, `npm run preview -- sender`, `npm run preview -- allow`, `npm run preview -- settings`, or for connecting a phone `npm run preview -- code`, `wait` or `unsure`, and a language after that, such as `npm run preview -- batch es`
- Typecheck: `npm run typecheck`
- Lint and check formatting: `npm run lint` (fix with `npm run format`)

## When unsure

Stop and ask, especially about publishing, the domain or the content security policy.

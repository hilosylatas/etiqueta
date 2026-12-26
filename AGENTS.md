# AGENTS.md

Standing rules for any coding agent working in this repo. Read [Approval from a phone](https://github.com/hilosylatas/lata/blob/main/docs/design.md#approval-from-a-phone) in lata's design doc first.

## What this is

A static page that shows the texts an agent wants to send through [lata](https://github.com/hilosylatas/lata). It gets them, encrypted, from [hilo](https://github.com/hilosylatas/hilo). The user approves by replying to lata's text, not here.

- `docs/` is the published site, exactly as it is. Put nothing else in it.
  - `batch.js`: reads the link, then gets, checks and decrypts the texts. No DOM.
  - `visible.js`: finds characters that can't be seen. No DOM.
  - `page.js`: shows the result.
- `test/browser.ts` runs the page in Chrome without a server or network.

## Hard rules

1. **Never show anything that failed a check.** Show a warning alone.
2. **Never leave anything out.** If part of a batch can't be shown, or doesn't fit on the screen, refuse all of it.
3. **Everything from hilo and in the link is hostile,** and so are names and texts. Add them to the page only as text, never as HTML.
4. **No dependencies in the page, and nothing from other sites.** Don't loosen the content security policy.
5. **Never store, log or send** what the page opens, or any part of the link except the ID, which goes to hilo.
6. **Old links must keep working.** The format belongs to lata's `src/send/approval.ts`. A breaking change needs a new version number there, and the page must open both.
7. Tests use made-up names, numbers and texts.

## Stack and conventions

- Plain JavaScript that browsers run directly, with types in comments. Tests are TypeScript, run by Node 26. No build step.
- Small, focused modules. Comments say why, not what.

## Commands

- Install: `npm ci`
- Test: `npm test`
- See it in Chrome: `npm run preview`
- Typecheck: `npm run typecheck`
- Lint and check formatting: `npm run lint` (fix with `npm run format`)

## When unsure

Stop and ask, especially about publishing, the domain or the content security policy.

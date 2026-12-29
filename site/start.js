// @ts-check
// Opens the page, or says that it can't. Keep to what much older browsers can
// run: this has to work where the rest doesn't.

const main = document.querySelector("main");
const failed = /** @type {HTMLElement | null} */ (
  document.querySelector(".failed")
);
// The style sheet shows it after a while, but the rest may only be slow.
if (failed) failed.hidden = true;

function showFailed() {
  if (!failed) return;
  failed.className = "failed now";
  failed.hidden = false;
}

import("./page.js").catch(() => {
  // Whatever is there may not be all of it.
  if (main) main.remove();
  document.title = "lata";
  showFailed();
});

// A file or the storage may never answer, and then nothing fails. Getting the
// request has a time limit of its own. If the page opens after all, it hides this.
setTimeout(() => {
  if (!main) return;
  const isOpening = main.hasAttribute("aria-busy");
  if (isOpening && main.className !== "loading") showFailed();
}, 30000);

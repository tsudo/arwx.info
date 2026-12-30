// Pictures that other sites draw again and again: radar, warnings, outlooks.
// The rules this must never break:
//   1. Every picture on screen says when it was asked for.
//   2. A picture that cannot be renewed stays, and says so, but not past MAX_AGE_MS.
//   3. A slow answer is used for as long as nothing newer has been asked for.
// It has no timers: the page calls tick(), and everything goes by the clock, so that
// it is right again as soon as a computer wakes up.
// This file touches no page elements, so tests/pictures.test.js can run it in Node.

export const MAX_AGE_MS = 60 * 60_000;
export const TIMEOUT_MS = 3 * 60_000; // a picture can take more than a minute on a weak line
export const RETRY_MS = 60_000;

/** Whether `ms` have gone by since `since`. A time that lies ahead counts too: the
 *  computer's clock was set back, and nothing can be said about the age. */
export const past = (since, ms, now = Date.now()) => now < since || now - since >= ms;

/** `load(url, signal)` gives a promise of the loaded picture. `render` gets { kind, at, picture }:
 *  kind is loading, shown, failed (an older picture stays) or none (nothing to show). */
export function createPicture({ url, every, load, render, now = Date.now }) {
  let picture = null;
  let at = 0; // when the picture on screen was asked for, 0 for none
  let tried = -Infinity;
  let running = null; // the request under way
  let failed = false;

  const show = (kind) => render({ kind: picture || kind === 'loading' ? kind : 'none', at, picture });

  async function renew() {
    running?.abort();
    const mine = running = new AbortController();
    const asked = tried = now();
    if (!picture && !failed) show('loading');
    let next = null;
    try {
      // A new address each time: a browser may hand out its saved copy for the old one.
      next = await load(`${url}${url.includes('?') ? '&' : '?'}t=${Math.floor(asked / 1000)}`, mine.signal);
    } catch { /* said below */ }
    if (mine !== running) return;
    running = null;
    failed = !next;
    if (next) { picture = next; at = asked; } else tried = now();
    dropOld(); // an answer that slept with the computer can be too old already
    show(failed ? 'failed' : 'shown');
  }

  function dropOld() {
    if (!picture || !past(at, MAX_AGE_MS, now())) return false;
    picture = null;
    at = 0;
    return true;
  }

  /** Call this every few seconds. */
  function tick(mayAsk = true) {
    if (dropOld()) show(failed ? 'none' : 'loading');
    if (running && past(tried, TIMEOUT_MS, now()) && !failed) { failed = true; show('failed'); }
    if (mayAsk && past(tried, running ? TIMEOUT_MS : failed ? RETRY_MS : every, now())) renew();
  }

  return { tick };
}

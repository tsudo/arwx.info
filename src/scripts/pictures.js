// Pictures that other sites draw again and again: radar, warnings, outlooks.
// The rules this must never break:
//   1. Every picture on screen says when it was loaded.
//   2. A picture that cannot be renewed stays, and says so, but not past MAX_AGE_MS.
//   3. An answer that comes after a newer request is ignored.
// This file touches no page elements, so tests/pictures.test.js can run it in Node.

export const MAX_AGE_MS = 60 * 60_000;
export const TIMEOUT_MS = 60_000;
export const RETRY_MS = 60_000;

/** `load(url)` gives a promise of the loaded picture. `render` gets { kind, at, picture }:
 *  kind is loading, shown, failed (an older picture stays) or none (nothing to show). */
export function createPicture({ url, every, load, render, now = Date.now, setTimeout, clearTimeout }) {
  let picture = null;
  let at = 0; // when the picture on screen was asked for, 0 for none
  let tried = -Infinity;
  let turn = 0;
  let busy = false;
  let failed = false;

  const show = (kind) => render({ kind: picture || kind === 'loading' ? kind : 'none', at, picture });

  async function renew() {
    const mine = ++turn;
    const asked = now();
    tried = asked;
    busy = true;
    if (!picture) show('loading');
    let timer;
    let next = null;
    try {
      next = await Promise.race([
        // A new address each time: a browser may hand out its saved copy for the old one.
        load(`${url}${url.includes('?') ? '&' : '?'}t=${Math.floor(asked / 1000)}`),
        new Promise((_, fail) => { timer = setTimeout(fail, TIMEOUT_MS, new Error('no answer')); }),
      ]);
    } catch { /* said below */ }
    clearTimeout(timer);
    if (mine !== turn) return;
    busy = false;
    failed = !next;
    if (next) { picture = next; at = asked; } else tried = now();
    show(failed ? 'failed' : 'shown');
    tick(false); // an answer that slept with the computer can be too old already
  }

  /** Call this often. After sleep, no timer has run, so it goes by the clock. */
  function tick(mayAsk = true) {
    if (picture && now() - at >= MAX_AGE_MS) { picture = null; at = 0; show(busy ? 'loading' : 'none'); }
    if (!mayAsk) return;
    if (now() - tried >= (busy ? TIMEOUT_MS : failed ? RETRY_MS : every)) renew();
  }

  return { tick };
}

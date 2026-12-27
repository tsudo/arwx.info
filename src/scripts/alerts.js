// The alert line. The rules it must never break:
//   1. It says "no alerts" only when the National Weather Service answered, for
//      this exact point, less than FRESH_MS ago.
//   2. A warning already on screen survives a failed check until it ends.
//   3. An answer for a place the visitor has left is ignored.
// This file touches no page elements, so tests/alerts.test.js can run it in Node.

export const POLL_MS = 60_000;
export const FRESH_MS = 3 * 60_000;
export const TIMEOUT_MS = 10_000;

const SEVERITY = ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown'];
const KIND = [/\bwarning$/i, /\bwatch$/i, /\badvisory$/i];

const rankIn = (list, test) => {
  const i = list.findIndex(test);
  return i === -1 ? list.length : i;
};

/** The NWS marks its gravest warnings only in the headline or the text. */
export function emergencyOf(alert) {
  const [, kind] = /\b(tornado|flash\s+flood)\s+emergency\b/i.exec(`${alert.nwsHeadline} ${alert.description}`) ?? [];
  if (!kind) return '';
  return /tornado/i.test(kind) ? 'Tornado Emergency' : 'Flash Flood Emergency';
}

function rank(alert) {
  const tornado = (/^tornado warning$/i.test(alert.event) ? 0 : 2) - (emergencyOf(alert) ? 1 : 0);
  return [tornado, rankIn(KIND, (k) => k.test(alert.event)), rankIn(SEVERITY, (s) => s === alert.severity)];
}

const time = (value) => {
  const ms = Date.parse(value ?? '');
  return Number.isNaN(ms) ? null : ms;
};

/** Reads an NWS answer. Throws when it is not one, so that a bad answer counts as a failed check. */
export function parseAlerts(data) {
  if (!data || !Array.isArray(data.features)) throw new Error('not an NWS alert answer');
  return data.features
    .map((feature) => {
      const p = feature?.properties;
      if (!p || typeof p.event !== 'string') throw new Error('an alert without an event');
      return p;
    })
    .filter((p) => p.messageType !== 'Cancel' && (p.status ?? 'Actual') === 'Actual')
    .map((p) => ({
      id: p.id,
      event: p.event,
      severity: p.severity,
      headline: p.headline ?? '',
      nwsHeadline: [p.parameters?.NWSheadline ?? []].flat().join(' '),
      instruction: p.instruction ?? '',
      description: p.description ?? '',
      starts: time(p.onset ?? p.effective),
      ends: time(p.ends),
      expires: time(p.expires),
    }))
    .sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
    });
}

export function isOver(alert, now) {
  const end = alert.ends ?? alert.expires;
  return end !== null && end <= now;
}

/**
 * What the visitor may be told right now.
 *   checking  nothing known yet, or the last answer is too old to stand on
 *   unknown   the last check failed
 *   none      the NWS answered recently: nothing active at this point
 *   alerts    alerts to show. status: confirmed; checking (too old, or the visitor
 *             moved, and a new check is under way); failed (the last check failed).
 *             checked is the place the alerts are for, which may be one just left
 */
export function viewOf(state, now) {
  const { alerts, lastOk, failed, hidden, unsure, checked } = state;
  const age = lastOk === null ? Infinity : now - lastOk;
  const fresh = !unsure && age >= 0 && age < FRESH_MS;

  if (alerts.length) {
    // The NWS decides what is active. The visitor's own clock is trusted to
    // retire an alert only when the NWS cannot be reached.
    if (fresh && !failed) return { kind: 'alerts', alerts, status: 'confirmed', lastOk, checked };
    const kept = alerts.filter((a) => !isOver(a, now));
    if (kept.length) return { kind: 'alerts', alerts: kept, status: failed ? 'failed' : 'checking', lastOk, checked };
  }
  if (failed) return { kind: 'unknown' };
  if (!fresh || hidden || alerts.length) return { kind: 'checking' };
  return { kind: 'none', lastOk };
}

export function alertsUrl({ lat, lng }) {
  return `https://api.weather.gov/alerts/active?status=actual&point=${lat.toFixed(4)},${lng.toFixed(4)}`;
}

/** Watches one point at a time. render(view, place) runs whenever the view may have changed. */
export function createWatcher({ render, fetch, now = Date.now, setTimeout, clearTimeout }) {
  let place = null;
  let turn = 0;
  let pollTimer = null;
  let abort = null;
  let state = blank();

  // unsure: the last good answer may not hold for here and now, so it cannot support "none"
  function blank() {
    return { alerts: [], lastOk: null, failed: false, hidden: false, unsure: false, checked: null };
  }

  const show = () => place && render(viewOf(state, now()), place);

  async function check() {
    if (!place) return;
    const mine = ++turn;
    clearTimeout(pollTimer);
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    let giveUp;
    try {
      const timeout = new Promise((_, reject) => {
        giveUp = setTimeout(() => {
          reject(new Error('timeout'));
          controller.abort();
        }, TIMEOUT_MS);
      });
      const answer = (async () => {
        const res = await fetch(alertsUrl(place), {
          headers: { Accept: 'application/geo+json' },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`NWS ${res.status}`);
        return parseAlerts(await res.json());
      })();
      const alerts = await Promise.race([answer, timeout]);
      if (mine !== turn) return;
      state = { ...state, alerts, lastOk: now(), failed: false, unsure: false, checked: place };
    } catch {
      if (mine !== turn) return;
      state = { ...state, failed: true };
    } finally {
      clearTimeout(giveUp);
    }
    show();
    pollTimer = setTimeout(check, POLL_MS);
  }

  return {
    watch(next) {
      place = next;
      state = { ...blank(), hidden: state.hidden };
      show();
      return check();
    },
    /** The same visitor, a little further on: a warning on screen stays until the new point is checked. */
    move(next) {
      place = next;
      state = { ...state, unsure: true, failed: false };
      show();
      return check();
    },
    /** No point is known any more, for example while the browser looks for one. */
    stop() {
      turn++;
      clearTimeout(pollTimer);
      abort?.abort();
      place = null;
    },
    /** Call often: it retires what has become too old, even when no answer arrives. */
    tick: show,
    setHidden(hidden) {
      // Coming back starts a new check. An earlier failure no longer describes now,
      // but nor does the good answer from before it.
      if (!hidden && state.failed) state = { ...state, failed: false, unsure: true };
      state = { ...state, hidden };
      show();
      return hidden ? undefined : check();
    },
    check,
  };
}

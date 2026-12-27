import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWatcher, parseAlerts, emergencyOf, alertsUrl, POLL_MS, FRESH_MS, TIMEOUT_MS } from '../src/scripts/alerts.js';

const T0 = Date.parse('2026-04-01T08:00:00Z');
const MIN = 60_000;
const FAYETTEVILLE = { name: 'central Fayetteville', lat: 36.0726, lng: -94.1574 };
const BENTONVILLE = { name: 'your location', lat: 36.3729, lng: -94.2088 };

const alert = (over = {}) => ({
  properties: {
    id: over.id ?? 'a1', status: 'Actual', messageType: 'Alert', event: 'Tornado Warning', severity: 'Extreme',
    headline: 'Tornado Warning issued', instruction: 'TAKE COVER NOW!', description: 'At 3 AM...',
    ends: new Date(T0 + 30 * MIN).toISOString(), expires: new Date(T0 + 30 * MIN).toISOString(), ...over,
  },
});
const ok = (...features) => ({ ok: true, status: 200, json: async () => ({ features }) });

/** A pretend browser: its own clock, timers and network. */
function setup(answer) {
  let clock = T0;
  let nextId = 1;
  const timers = new Map();
  const views = [];
  const calls = [];
  const net = { answer };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const watcher = createWatcher({
    render: (view, place) => views.push({ ...view, place: place.name }),
    fetch: (url, options) => { calls.push(url); return net.answer(url, options); },
    now: () => clock,
    setTimeout: (fn, ms) => { timers.set(nextId, { at: clock + ms, fn }); return nextId++; },
    clearTimeout: (id) => timers.delete(id),
  });
  return {
    watcher, net, calls, views, flush,
    last: () => views.at(-1),
    sleep: (ms) => { clock += ms; }, // time passes, but no timer runs, as on a sleeping phone
    async pass(ms) {
      const end = clock + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        clock = Math.max(clock, due[1].at);
        due[1].fn();
        await flush();
      }
      clock = end;
      watcher.tick();
    },
  };
}
const down = async () => { throw new TypeError('Failed to fetch'); };

test('an active warning is shown, confirmed, in the words of the NWS', async () => {
  const b = setup(async () => ok(alert()));
  await b.watcher.watch(FAYETTEVILLE);
  assert.equal(b.last().kind, 'alerts');
  assert.equal(b.last().status, 'confirmed');
  assert.equal(b.last().alerts[0].instruction, 'TAKE COVER NOW!');
});

test('it says nothing definite before the first answer', () => {
  const b = setup(() => new Promise(() => {}));
  b.watcher.watch(FAYETTEVILLE);
  assert.equal(b.last().kind, 'checking');
});

test('"none" appears only after an empty answer', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  assert.equal(b.last().kind, 'none');
  assert.ok(!b.views.slice(0, -1).some((v) => v.kind === 'none'));
});

test('an updated warning is kept; a cancelled or test message is not', () => {
  const list = parseAlerts({ features: [
    alert({ id: 'u', messageType: 'Update' }), alert({ id: 'c', messageType: 'Cancel' }), alert({ id: 't', status: 'Test' }),
  ] });
  assert.deepEqual(list.map((a) => a.id), ['u']);
});

test('several at once: the tornado warning leads, then warnings, watches, advisories', () => {
  const list = parseAlerts({ features: [
    alert({ id: 1, event: 'Wind Advisory', severity: 'Moderate' }), alert({ id: 2, event: 'Tornado Watch', severity: 'Extreme' }),
    alert({ id: 3, event: 'Flood Warning', severity: 'Severe' }), alert({ id: 4, event: 'Special Weather Statement', severity: 'Moderate' }),
    alert({ id: 5, severity: 'Severe' }),
  ] });
  assert.deepEqual(list.map((a) => a.event),
    ['Tornado Warning', 'Flood Warning', 'Tornado Watch', 'Wind Advisory', 'Special Weather Statement']);
});

for (const [name, answer] of Object.entries({
  'no network': down,
  'a server error': async () => ({ ok: false, status: 503 }),
  'an answer that is not alerts': async () => ({ ok: true, json: async () => ({ title: 'Busy' }) }),
  'an answer that is not JSON': async () => ({ ok: true, json: async () => JSON.parse('<html>') }),
  'an alert that cannot be read': async () => ok({ properties: null }),
})) {
  test(`a failed check never says "none": ${name}`, async () => {
    const b = setup(answer);
    await b.watcher.watch(FAYETTEVILLE);
    assert.equal(b.last().kind, 'unknown');
    assert.ok(!b.views.some((v) => v.kind === 'none'));
  });
}

test('a check that hangs is given up on, and the next one can succeed', async () => {
  const b = setup(() => new Promise(() => {}));
  b.watcher.watch(FAYETTEVILLE);
  await b.pass(TIMEOUT_MS + 1);
  assert.equal(b.last().kind, 'unknown');
  b.net.answer = async () => ok(alert());
  await b.pass(POLL_MS + 1);
  assert.equal(b.last().kind, 'alerts');
});

test('"none" is withdrawn as soon as a later check fails', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = down;
  await b.pass(POLL_MS + 1);
  assert.equal(b.last().kind, 'unknown');
});

test('a warning survives failed checks, marked unconfirmed, and goes when it ends', async () => {
  const b = setup(async () => ok(alert()));
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = down;
  await b.pass(20 * MIN);
  assert.equal(b.last().kind, 'alerts');
  assert.equal(b.last().status, 'failed');
  assert.equal(b.last().lastOk, T0);
  await b.pass(11 * MIN);
  assert.equal(b.last().kind, 'unknown');
});

test('a wrong clock on the phone cannot hide a warning the NWS says is active', async () => {
  const b = setup(async () => ok(alert({ ends: new Date(T0 - 60 * MIN).toISOString() })));
  await b.watcher.watch(FAYETTEVILLE);
  assert.equal(b.last().kind, 'alerts');
});

test('a warning without an end time stays through a failure until it expires', async () => {
  const b = setup(async () => ok(alert({ ends: null, expires: new Date(T0 + 10 * MIN).toISOString() })));
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = down;
  await b.pass(5 * MIN);
  assert.equal(b.last().kind, 'alerts');
  await b.pass(6 * MIN);
  assert.equal(b.last().kind, 'unknown');
});

test('a new warning appears within one poll', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = async () => ok(alert());
  await b.pass(POLL_MS + 1);
  assert.equal(b.last().kind, 'alerts');
});

test('a page put in the background stops saying "none", and checks at once on return', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.watcher.setHidden(true);
  assert.equal(b.last().kind, 'checking');
  b.sleep(60 * MIN);
  b.net.answer = async () => ok(alert({ ends: new Date(T0 + 90 * MIN).toISOString() }));
  const seen = b.views.length;
  await b.watcher.setHidden(false);
  assert.equal(b.last().kind, 'alerts');
  assert.ok(!b.views.slice(seen).some((v) => v.kind === 'none'));
});

test('an old "none" is withdrawn even if the browser never says the page was hidden', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.sleep(FRESH_MS);
  b.watcher.tick();
  assert.equal(b.last().kind, 'checking');
});

test('a clock that jumps backwards does not keep an old "none" alive', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.sleep(-60 * MIN);
  b.watcher.tick();
  assert.equal(b.last().kind, 'checking');
});

test('a warning in Bentonville is not hidden by a clear answer for Fayetteville', async () => {
  const b = setup(async (url) => (url === alertsUrl(BENTONVILLE) ? ok(alert()) : ok()));
  await b.watcher.watch(FAYETTEVILLE);
  assert.deepEqual([b.last().kind, b.last().place], ['none', 'central Fayetteville']);
  await b.watcher.watch(BENTONVILLE);
  assert.deepEqual([b.last().kind, b.last().place], ['alerts', 'your location']);
});

test('changing place during a check: the late answer for the old place is ignored', async () => {
  let late;
  const b = setup((url) => (url === alertsUrl(FAYETTEVILLE) ? new Promise((r) => { late = r; }) : Promise.resolve(ok(alert()))));
  b.watcher.watch(FAYETTEVILLE);
  await b.watcher.watch(BENTONVILLE);
  late(ok());
  await b.flush();
  assert.deepEqual([b.last().kind, b.last().place], ['alerts', 'your location']);
  assert.ok(!b.views.some((v) => v.kind === 'none'));
});

test('changing place clears the old place at once', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = () => new Promise(() => {});
  b.watcher.watch(BENTONVILLE);
  assert.deepEqual([b.last().kind, b.last().place], ['checking', 'your location']);
});

test('after stop, nothing more is shown or asked', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.watcher.stop();
  const [v, c] = [b.views.length, b.calls.length];
  await b.pass(10 * MIN);
  assert.deepEqual([b.views.length, b.calls.length], [v, c]);
});

test('a tornado emergency leads, and its headline and start time are kept', () => {
  const list = parseAlerts({ features: [
    alert({ id: 'plain' }),
    alert({ id: 'emergency', onset: new Date(T0).toISOString(), parameters: { NWSheadline: ['TORNADO EMERGENCY FOR LITTLE ROCK'] } }),
  ] });
  assert.equal(list[0].id, 'emergency');
  assert.equal(list[0].nwsHeadline, 'TORNADO EMERGENCY FOR LITTLE ROCK');
  assert.equal(list[0].starts, T0);
});

test('coming back to an old warning says "checking", not "failed", until the check fails', async () => {
  const b = setup(async () => ok(alert()));
  await b.watcher.watch(FAYETTEVILLE);
  b.watcher.setHidden(true);
  b.sleep(10 * MIN);
  let fail;
  b.net.answer = () => new Promise((_, reject) => { fail = reject; });
  b.watcher.setHidden(false);
  assert.deepEqual([b.last().kind, b.last().status], ['alerts', 'checking']);
  fail(new Error('down'));
  await b.flush();
  assert.deepEqual([b.last().kind, b.last().status], ['alerts', 'failed']);
});

test('moving keeps a warning on screen, unconfirmed, until the new point answers', async () => {
  const b = setup(async () => ok(alert()));
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = down;
  const seen = b.views.length;
  await b.watcher.move(BENTONVILLE);
  assert.deepEqual(b.views.slice(seen).map((v) => v.status), ['checking', 'failed']);
  b.net.answer = async () => ok();
  await b.watcher.check();
  assert.deepEqual([b.last().kind, b.last().place], ['none', 'your location']);
});

test('moving withdraws "none" until the new point answers', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = down;
  const seen = b.views.length;
  await b.watcher.move(BENTONVILLE);
  assert.deepEqual(b.views.slice(seen).map((v) => v.kind), ['checking', 'unknown']);
});

test('coming back after a failed check does not revive an earlier "none"', async () => {
  const b = setup(async () => ok());
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = down;
  await b.pass(POLL_MS + 1);
  assert.equal(b.last().kind, 'unknown');
  b.watcher.setHidden(true);
  b.net.answer = () => new Promise(() => {});
  const seen = b.views.length;
  b.watcher.setHidden(false);
  b.watcher.tick();
  assert.deepEqual([...new Set(b.views.slice(seen).map((v) => v.kind))], ['checking']);
});

test('after moving, a kept warning still names the place it was checked for', async () => {
  const b = setup(async () => ok(alert()));
  await b.watcher.watch(FAYETTEVILLE);
  b.net.answer = down;
  await b.watcher.move(BENTONVILLE);
  assert.equal(b.last().checked, FAYETTEVILLE);
  b.net.answer = async () => ok(alert());
  await b.watcher.check();
  assert.equal(b.last().checked, BENTONVILLE);
});

test('an emergency is found in the headline or the text, even across a line break', () => {
  const of = (o) => emergencyOf(parseAlerts({ features: [alert(o)] })[0]);
  assert.equal(of({ description: '...TORNADO\nEMERGENCY for Little Rock...' }), 'Tornado Emergency');
  assert.equal(of({ event: 'Flash Flood Warning', parameters: { NWSheadline: ['FLASH FLOOD EMERGENCY FOR BENTON'] } }), 'Flash Flood Emergency');
  assert.equal(of({}), '');
});

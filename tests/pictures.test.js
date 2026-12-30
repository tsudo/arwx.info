import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPicture, MAX_AGE_MS, TIMEOUT_MS, RETRY_MS } from '../src/scripts/pictures.js';

const T0 = Date.parse('2026-04-01T08:00:00Z');
const MIN = 60_000;
const EVERY = 5 * MIN;

/** A pretend browser: its own clock, timers and picture server. */
function setup(answer) {
  let clock = T0;
  const views = [];
  const asked = [];
  const signals = [];
  const net = { answer };
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const picture = createPicture({
    url: 'https://weather.example/radar.gif',
    every: EVERY,
    load: (url, signal) => { asked.push(url); signals.push(signal); return net.answer(url, asked.length); },
    render: (view) => views.push(view),
    now: () => clock,
  });
  return {
    net, views, asked, signals, flush, now: () => clock,
    last: () => views.at(-1),
    sleep: (ms) => { clock += ms; }, // time passes, but no timer runs
    async tick(mayAsk) { picture.tick(mayAsk); await flush(); },
    async pass(ms) { // awake: the page ticks every 5 seconds
      for (const end = clock + ms; clock < end;) {
        clock += 5000;
        picture.tick();
        await flush();
      }
    },
  };
}
const good = async (url, n) => `picture ${n}`;
const down = async () => { throw new Error('error'); };

test('the first picture is asked for at once and shows its time', async () => {
  const b = setup(good);
  await b.tick();
  assert.deepEqual(b.views.map((v) => v.kind), ['loading', 'shown']);
  assert.deepEqual(b.last(), { kind: 'shown', at: T0, picture: 'picture 1' });
});

test('it is renewed when due, each time from a new address, with a new time', async () => {
  const b = setup(good);
  await b.tick();
  await b.pass(EVERY - 5000);
  assert.equal(b.asked.length, 1);
  await b.pass(5000);
  assert.deepEqual(b.last(), { kind: 'shown', at: T0 + EVERY, picture: 'picture 2' });
  assert.equal(new Set(b.asked).size, 2);
});

test('a failed renewal keeps the picture with its old time, and tries again each minute', async () => {
  const b = setup(good);
  await b.tick();
  b.net.answer = down;
  await b.pass(EVERY);
  assert.deepEqual(b.last(), { kind: 'failed', at: T0, picture: 'picture 1' });
  await b.pass(RETRY_MS);
  assert.equal(b.asked.length, 3);
  b.net.answer = good;
  await b.pass(RETRY_MS);
  assert.equal(b.last().kind, 'shown');
  assert.equal(b.last().at, T0 + EVERY + 2 * RETRY_MS);
});

test('a picture that cannot be renewed goes after an hour', async () => {
  const b = setup(good);
  await b.tick();
  b.net.answer = down;
  await b.pass(MAX_AGE_MS - 5000);
  assert.equal(b.last().picture, 'picture 1');
  await b.pass(5000);
  assert.equal(b.last().picture, null);
  assert.equal(b.last().kind, 'none');
});

test('after sleep an old picture goes at once, before the new one is here', async () => {
  const b = setup(good);
  await b.tick();
  b.net.answer = () => new Promise(() => {});
  b.sleep(8 * 60 * MIN);
  await b.tick();
  assert.equal(b.last().picture, null);
  assert.equal(b.last().kind, 'loading');
});

test('no answer counts as a failure, is asked again, and does not replace a newer one', async () => {
  const b = setup(good);
  await b.tick();
  let late;
  b.net.answer = () => new Promise((done) => { late = done; });
  await b.pass(EVERY + TIMEOUT_MS - 5000);
  assert.equal(b.last().kind, 'shown');
  b.net.answer = good;
  await b.pass(5000);
  assert.ok(b.views.some((v) => v.kind === 'failed' && v.at === T0));
  assert.deepEqual(b.signals.map((s) => s.aborted), [false, true, false]);
  const now = b.last();
  assert.equal(now.kind, 'shown');
  late('late picture');
  await b.flush();
  assert.deepEqual(b.last(), now);
});

test('on a weak line a picture that takes 100 seconds is shown, with the time it was asked for', async () => {
  let b;
  const slow = () => { const due = b.now() + 100_000; return new Promise((done) => { b.waiting = { due, done }; }); };
  b = setup(slow);
  await b.tick();
  for (let i = 0; i < 12 * 60; i++) { // an hour
    await b.pass(5000);
    if (b.waiting && b.now() >= b.waiting.due) { b.waiting.done('slow picture'); b.waiting = null; await b.flush(); }
  }
  assert.equal(b.last().picture, 'slow picture');
  assert.ok(b.now() - b.last().at <= EVERY + 100_000);
  assert.equal(b.asked.length, 13);
  assert.ok(!b.signals.some((s) => s.aborted));
});

test('an answer that slept with the computer is not shown as new', async () => {
  let done;
  const b = setup(() => new Promise((d) => { done = d; }));
  await b.tick();
  b.sleep(2 * MAX_AGE_MS);
  done('old picture');
  await b.flush();
  assert.equal(b.last().picture, null);
});

test('a hidden page asks for nothing, but still drops an old picture', async () => {
  const b = setup(good);
  await b.tick();
  b.sleep(MAX_AGE_MS);
  await b.tick(false);
  assert.equal(b.asked.length, 1);
  assert.equal(b.last().picture, null);
});

test('a first failure says that there is no picture, and tries again', async () => {
  const b = setup(down);
  await b.tick();
  assert.equal(b.last().kind, 'none');
  await b.pass(RETRY_MS);
  assert.equal(b.asked.length, 2);
});

test('when the clock is set back, a picture from the time ahead goes and a new one is asked for', async () => {
  const b = setup(good);
  await b.tick();
  b.sleep(-3 * 60 * MIN);
  b.net.answer = down;
  await b.pass(5000);
  assert.equal(b.last().picture, null);
  b.net.answer = good;
  await b.pass(RETRY_MS + 5000);
  assert.equal(b.last().kind, 'shown');
  assert.ok(b.last().at <= b.now());
});

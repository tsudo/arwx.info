// The weather page: one place at a time, its alerts, its conditions, its radar.
import { createWatcher, emergencyOf } from './alerts.js';

const RADAR = 'https://radar.weather.gov/ridge/standard/SOUTHMISSVLY';
const RADAR_MAX_AGE = 5 * 60_000;
const STORAGE_KEY = 'arwx-weather-location';
const $ = (id) => document.getElementById(id);
const locations = JSON.parse($('locations').textContent);
const select = $('place');

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function clock(ms) {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  const thisWeek = Math.abs(ms - Date.now()) < 6 * 86_400_000;
  return d.toLocaleString('en-US', { ...(sameDay ? {} : thisWeek ? { weekday: 'short' } : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
}

/* ── Remembering the place. Storage can be blocked; the page works without it. ── */
const memory = {
  get() { try { return localStorage.getItem(STORAGE_KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(STORAGE_KEY, v); } catch { /* not remembered */ } },
};

/* ── Alerts ── */
const box = $('alerts');
const words = $('alerts-words');
const meta = $('alerts-meta');
const note = el('p', '', 'alert-stale');
const list = el('div');
let shown = '';

function titleOf(alert) {
  const starts = alert.starts > Date.now() ? ` from ${clock(alert.starts)}` : '';
  const ends = alert.ends ? ` until ${clock(alert.ends)}` : '';
  const emergency = emergencyOf(alert);
  return alert.event + starts + ends + (emergency && `: ${emergency}`);
}

function fold(title, ...texts) {
  const node = el('details');
  node.append(el('summary', title), ...texts.filter(Boolean).map((text) => el('p', text, 'nws-text')));
  return node;
}

function alertNode(alert, first) {
  const { nwsHeadline, instruction, description, headline } = alert;
  if (!first) return fold(titleOf(alert), nwsHeadline, instruction, description || headline);
  const node = el('div');
  node.append(el('h2', titleOf(alert), 'alert-title'));
  if (nwsHeadline) node.append(el('p', nwsHeadline, 'nws-headline'));
  if (instruction || !nwsHeadline) node.append(el('p', instruction || headline, 'nws-text'));
  if (description) node.append(fold('Read the full text', description));
  return node;
}

function say(node, text) {
  if (node.textContent !== text) node.textContent = text;
  node.hidden = !text;
}

const MOVED = {
  checking: 'Checking your new location. This alert is from the last place checked.',
  failed: 'Could not check your new location. This alert is from the last place checked. Use weather.gov or a weather radio.',
};
const NOTES = {
  confirmed: '',
  checking: 'Checking again. This is the last alert the National Weather Service sent.',
  failed: 'Could not reach the National Weather Service just now. This is the last alert it sent.',
};

function renderAlerts(view, place) {
  $('alerts-link').href = `https://forecast.weather.gov/MapClick.php?lat=${place.lat}&lon=${place.lng}`;
  const isWarning = view.kind === 'alerts' && view.alerts.some((a) => /warning$/i.test(a.event));
  box.dataset.level = view.kind === 'alerts' ? (isWarning ? 'warning' : 'notice') : view.kind;

  if (view.kind === 'alerts') {
    say(note, (view.checked === place ? NOTES : MOVED)[view.status]);
    // Rebuilt only when the alerts themselves change, so that text someone has
    // opened stays open and is not read aloud again.
    const key = JSON.stringify(view.alerts.map((a) => [a, titleOf(a)]));
    if (key !== shown) {
      shown = key;
      list.replaceChildren(...view.alerts.map((a, i) => alertNode(a, i === 0)));
    }
  } else {
    if (shown) list.replaceChildren();
    shown = '';
    say(note, {
      none: `No NWS alerts at ${place.point}.`,
      unknown: `Could not check alerts for ${place.point}. Use weather.gov or a weather radio.`,
      checking: `Checking alerts for ${place.point}…`,
    }[view.kind]);
  }
  note.className = view.kind === 'alerts' || view.kind === 'unknown' ? 'alert-stale' : '';
  const prefix = view.kind === 'alerts' ? `For ${view.checked.point}, checked` : 'As of';
  meta.textContent = view.lastOk ? `${prefix} ${clock(view.lastOk)}. ` : '';
}
words.replaceChildren(note, list);

const watcher = createWatcher({
  render: renderAlerts,
  fetch: (...args) => fetch(...args),
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (id) => clearTimeout(id),
});

/* ── Conditions and the next three periods ── */
const toF = (c) => (c === null || c === undefined ? null : Math.round((c * 9) / 5 + 32));
const toMph = (kmh) => (kmh === null || kmh === undefined ? null : Math.round(kmh / 1.609344));
const DIRS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

const WEATHER_MAX_AGE = 15 * 60_000;
const READING_MAX_AGE = 3 * 3_600_000;

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`NWS ${res.status}`);
  return res.json();
}

async function observation(stationsUrl) {
  const station = (await getJson(stationsUrl)).features?.[0];
  if (!station) return null;
  const { properties } = await getJson(`${station.id}/observations/latest`);
  if (!(Date.now() - Date.parse(properties.timestamp) < READING_MAX_AGE)) return null;
  return { ...properties, station: station.properties?.name };
}

function showWeather(point, periods, obs, waiting) {
  const temp = toF(obs?.temperature?.value);
  $('temp').textContent = temp === null ? `${periods[0].temperature}°` : `${temp}°`;
  $('sky').textContent = (temp !== null && obs?.textDescription) || periods[0].shortForecast;

  const facts = [];
  const wind = toMph(obs?.windSpeed?.value);
  const from = obs?.windDirection?.value;
  if (wind !== null) facts.push(['Wind', wind === 0 ? 'Calm' : `${typeof from === 'number' ? `${DIRS[Math.round(from / 22.5) % 16]} ` : ''}${wind} mph`]);
  if (typeof obs?.relativeHumidity?.value === 'number') facts.push(['Humidity', `${Math.round(obs.relativeHumidity.value)}%`]);
  if (toF(obs?.dewpoint?.value) !== null) facts.push(['Dewpoint', `${toF(obs.dewpoint.value)}°`]);
  $('facts').replaceChildren(...facts.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));
  $('source').textContent = temp === null
    ? `Forecast for ${periods[0].name.toLowerCase()}, NWS ${point.cwa}. ${waiting ? 'Waiting for the current reading.' : 'No current reading nearby.'}`
    : `Observed at ${obs.station ?? 'the nearest station'}, ${clock(Date.parse(obs.timestamp))}. NWS ${point.cwa}`;
  $('periods').replaceChildren(...periods.map((p) => {
    const row = el('li');
    row.append(el('span', p.name), el('b', `${p.isDaytime ? 'Hi' : 'Lo'} ${p.temperature}°`), el('span', p.shortForecast, 'soft'));
    return row;
  }));
  $('weather-status').hidden = true;
  $('weather').hidden = false;
}

let turn = 0;
let weatherAt = null; // when the weather on screen was loaded
let weatherTried = 0;
async function loadWeather(place, refresh = false) {
  const mine = ++turn;
  weatherTried = Date.now();
  if (!refresh) {
    weatherAt = null;
    $('weather-status').textContent = 'Loading weather…';
    $('weather').hidden = true;
    $('weather-status').hidden = false;
  }
  try {
    const { properties: point } = await getJson(`https://api.weather.gov/points/${place.lat.toFixed(4)},${place.lng.toFixed(4)}`);
    const reading = observation(point.observationStations).catch(() => null);
    const forecast = await getJson(point.forecast);
    const periods = forecast.properties.periods.filter((p) => !(Date.parse(p.endTime) <= Date.now())).slice(0, 3);
    if (!periods.length) throw new Error('no current forecast');
    // A slow reading must not hold up the forecast.
    const late = Symbol('late');
    const obs = await Promise.race([reading, new Promise((r) => setTimeout(r, 3000, late))]);
    if (mine !== turn) return;
    if (obs !== late || !refresh) showWeather(point, periods, obs === late ? null : obs, obs === late);
    weatherAt = Date.now();
    if (obs === late) {
      const slow = await reading;
      if (mine === turn) showWeather(point, periods, slow, false);
    }
  } catch {
    if (mine !== turn) return;
    $('weather-status').textContent = weatherAt
      ? `Could not refresh the weather. This was loaded at ${clock(weatherAt)}.`
      : 'Could not load the weather. Check your connection, or use weather.gov.';
    $('weather-status').hidden = false;
  }
}

function refreshWeather() {
  const due = weatherAt === null ? 60_000 : WEATHER_MAX_AGE;
  const last = weatherAt ?? weatherTried;
  if (place && Date.now() - last > due && Date.now() - weatherTried > 60_000) loadWeather(place, weatherAt !== null);
}

/* ── Choosing a place ── */
const MILE = 1609.344;
const ROUGH = 1 * MILE; // beyond this, say how rough the position is
const TOO_ROUGH = 10 * MILE; // beyond this, alerts could be for the wrong county
const POSITION_MAX_AGE = 5 * 60_000;
let place = null;
let search = 0; // a location found late must not replace a place chosen since

function go(next) {
  search++;
  place = next;
  $('place-name').textContent = next.title;
  watcher.watch(next);
  loadWeather(next);
}

function goTo(index) {
  const loc = locations[index] ?? locations[0];
  select.value = String(locations.indexOf(loc));
  select.dataset.last = select.value;
  go({ title: `${loc.label} weather`, point: loc.point, lat: loc.lat, lng: loc.lng });
}

function hereFrom({ coords }) {
  const rough = coords.accuracy > ROUGH ? `, known to within ${Math.ceil(coords.accuracy / MILE)} miles` : '';
  return { here: true, foundAt: Date.now(), title: 'Weather at your location', point: `your location${rough}`, lat: coords.latitude, lng: coords.longitude };
}

const tooRough = ({ coords }) => coords.accuracy > TOO_ROUGH;

/** The place already on screen stays, and stays checked, until a position arrives. */
function goHere() {
  const mine = ++search;
  const failed = (message) => {
    if (mine !== search) return;
    $('place-message').textContent = `${message} Showing ${place.here ? 'your last known location' : locations[Number(select.dataset.last)].label}.`;
  };
  select.value = select.dataset.last;
  if (!navigator.geolocation) return failed('This browser cannot share a location.');
  $('place-message').textContent = 'Finding your location…';
  // The browser's own time limit does not run while its permission question is open.
  const slow = setTimeout(() => failed('No location yet.'), 12_000);
  navigator.geolocation.getCurrentPosition(
    (position) => {
      clearTimeout(slow);
      if (mine !== search) return;
      if (tooRough(position)) return failed(`Your device only knows your location to within ${Math.ceil(position.coords.accuracy / MILE)} miles. Choose the nearest place.`);
      $('place-message').textContent = '';
      select.querySelector('[value="here"]').hidden = false;
      select.value = 'here';
      select.dataset.last = 'here';
      memory.set('geo');
      go(hereFrom(position));
    },
    () => { clearTimeout(slow); failed('Could not get your location. Check the browser’s permission.'); },
    { timeout: 10_000 },
  );
}

/** Someone may be driving with the page open. */
let locating = 0;
function refreshPosition(returning) {
  if (!place?.here || Date.now() - place.foundAt < POSITION_MAX_AGE) return;
  if (Date.now() - locating < 60_000) return;
  locating = Date.now();
  const from = place;
  const old = () => { from.point = `your location as of ${clock(from.foundAt)}`; watcher.tick(); };
  // Someone coming back may be miles away, so say at once when this position was
  // true. On a page that stayed open, only if no new one comes soon.
  if (returning || Date.now() - from.foundAt > 2 * POSITION_MAX_AGE) old();
  const slow = setTimeout(old, 5000);
  navigator.geolocation.getCurrentPosition((position) => {
    clearTimeout(slow);
    if (place !== from) return;
    old();
    if (tooRough(position)) return;
    place = hereFrom(position);
    watcher.move(place);
    loadWeather(place, weatherAt !== null);
  }, () => { clearTimeout(slow); old(); }, { timeout: 10_000, maximumAge: 0 });
}

select.addEventListener('change', () => {
  if (select.value === 'here') return goHere();
  $('place-message').textContent = '';
  memory.set(select.value);
  goTo(Number(select.value));
});
$('here').addEventListener('click', () => goHere());

/* ── Radar: a still picture until someone asks for the loop ── */
const radar = $('radar');
const loopButton = $('radar-loop');
let looping = false;
let radarAt = Date.now();
function drawRadar() {
  radarAt = Date.now();
  radar.src = `${RADAR}_${looping ? 'loop' : '0'}.gif?t=${Math.floor(radarAt / 60_000)}`;
}
loopButton.addEventListener('click', () => {
  looping = !looping;
  loopButton.textContent = looping ? 'Stop the loop' : 'Play the loop';
  drawRadar();
});

/* ── Coming back, going away, and time passing ── */
function freshen(returning = false) {
  if (document.hidden) return;
  refreshPosition(returning);
  refreshWeather();
  if (Date.now() - radarAt > RADAR_MAX_AGE) drawRadar();
}
document.addEventListener('visibilitychange', () => { watcher.setHidden(document.hidden); freshen(true); });
window.addEventListener('pageshow', (e) => { if (e.persisted) { watcher.setHidden(false); freshen(true); } });
window.addEventListener('online', () => { watcher.check(); weatherTried = 0; freshen(); });
setInterval(() => { watcher.tick(); freshen(); }, 5000);

const saved = memory.get();
goTo(Number.parseInt(saved ?? '0', 10) || 0);
if (saved === 'geo') goHere();

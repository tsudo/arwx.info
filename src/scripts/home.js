// The weather page: one place at a time, its alerts, its conditions, its radar.
import { createWatcher } from './alerts.js';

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
  return d.toLocaleString('en-US', { ...(sameDay ? {} : { weekday: 'short' }), hour: 'numeric', minute: '2-digit' });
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
let shown = '';

function alertNode(alert, first) {
  const title = alert.event + (alert.ends ? ` until ${clock(alert.ends)}` : '');
  const text = [alert.instruction, alert.description].filter(Boolean).join('\n\n') || alert.headline;
  if (!first) {
    const more = el('details');
    more.append(el('summary', title), el('p', text, 'nws-text'));
    return more;
  }
  const node = el('div');
  node.append(el('h2', title, 'alert-title'), el('p', alert.instruction || alert.headline, 'nws-text'));
  if (alert.instruction && alert.description) {
    const more = el('details');
    more.append(el('summary', 'Read the full text'), el('p', alert.description, 'nws-text'));
    node.append(more);
  }
  return node;
}

function renderAlerts(view, place) {
  const link = `https://forecast.weather.gov/MapClick.php?lat=${place.lat}&lon=${place.lng}`;
  $('alerts-link').href = link;
  const isWarning = view.kind === 'alerts' && view.alerts.some((a) => /warning$/i.test(a.event));
  box.dataset.level = view.kind === 'alerts' ? (isWarning ? 'warning' : 'notice') : view.kind;

  // The words are read aloud when they change, so they are touched only when they do.
  const key = JSON.stringify([view.kind, place.point, view.alerts, view.confirmed]);
  if (key !== shown) {
    shown = key;
    if (view.kind === 'alerts') {
      const nodes = view.alerts.map((a, i) => alertNode(a, i === 0));
      if (!view.confirmed) nodes.unshift(el('p', 'Could not reach the National Weather Service just now. This is the last alert it sent.', 'alert-stale'));
      words.replaceChildren(...nodes);
    } else if (view.kind === 'none') {
      words.replaceChildren(el('p', `No NWS alerts at ${place.point}.`));
    } else if (view.kind === 'unknown') {
      words.replaceChildren(el('p', `Could not check alerts for ${place.point}. Use weather.gov or a weather radio.`, 'alert-stale'));
    } else {
      words.replaceChildren(el('p', `Checking alerts for ${place.point}…`));
    }
  }
  const prefix = view.kind === 'alerts' ? `For ${place.point}, as of` : 'As of';
  meta.textContent = view.lastOk ? `${prefix} ${clock(view.lastOk)}. ` : '';
}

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

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`NWS ${res.status}`);
  return res.json();
}

async function observation(stationsUrl) {
  const station = (await getJson(stationsUrl)).features?.[0];
  if (!station) return null;
  const { properties } = await getJson(`${station.id}/observations/latest`);
  return { ...properties, station: station.properties?.name };
}

let turn = 0;
async function loadWeather(place) {
  const mine = ++turn;
  $('weather-status').textContent = 'Loading weather…';
  $('weather').hidden = true;
  $('weather-status').hidden = false;
  try {
    const { properties: point } = await getJson(`https://api.weather.gov/points/${place.lat.toFixed(4)},${place.lng.toFixed(4)}`);
    const [forecast, obs] = await Promise.all([
      getJson(point.forecast),
      observation(point.observationStations).catch(() => null),
    ]);
    if (mine !== turn) return;
    const periods = forecast.properties.periods.slice(0, 3);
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
      ? `Forecast for ${periods[0].name.toLowerCase()}, NWS ${point.cwa}. No current reading nearby.`
      : `Observed at ${obs.station ?? 'the nearest station'}, ${clock(Date.parse(obs.timestamp))}. NWS ${point.cwa}`;
    $('periods').replaceChildren(...periods.map((p) => {
      const row = el('li');
      row.append(el('span', p.name), el('b', `${p.isDaytime ? 'Hi' : 'Lo'} ${p.temperature}°`), el('span', p.shortForecast, 'soft'));
      return row;
    }));
    $('weather-status').hidden = true;
    $('weather').hidden = false;
  } catch {
    if (mine !== turn) return;
    $('weather-status').textContent = 'Could not load the weather. Check your connection, or use weather.gov.';
  }
}

/* ── Choosing a place ── */
let search = 0; // a location found late must not replace a place chosen since
function go(next) {
  search++;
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

function goHere(fallback) {
  const mine = ++search;
  const failed = (message) => {
    if (mine !== search) return;
    if (fallback) goTo(0);
    select.value = select.dataset.last ?? '0';
    $('place-message').textContent = fallback ? `${message} Showing ${locations[0].label}.` : message;
  };
  if (!navigator.geolocation) return failed('This browser cannot share a location.');
  $('place-message').textContent = 'Finding your location…';
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      if (mine !== search) return;
      $('place-message').textContent = '';
      select.querySelector('[value="here"]').hidden = false;
      select.value = 'here';
      select.dataset.last = 'here';
      memory.set('geo');
      go({ title: 'Weather at your location', point: 'your location', lat: coords.latitude, lng: coords.longitude });
    },
    () => failed('Could not get your location. Check the browser’s permission.'),
    { timeout: 10_000 },
  );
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
document.addEventListener('visibilitychange', () => watcher.setHidden(document.hidden));
window.addEventListener('pageshow', (e) => { if (e.persisted) watcher.setHidden(false); });
window.addEventListener('online', () => watcher.check());
setInterval(() => {
  watcher.tick();
  if (!document.hidden && Date.now() - radarAt > RADAR_MAX_AGE) drawRadar();
}, 5000);

const saved = memory.get();
if (saved === 'geo') goHere(true);
else goTo(Number.parseInt(saved ?? '0', 10) || 0);

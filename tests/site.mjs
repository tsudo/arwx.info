// Checks the finished site in dist/. `pnpm run build`, then `node tests/site.mjs`.
// It opens each page once in the Chrome that GitHub's machines already have (or CHROME=<path>),
// with every other address cut off, so it never calls the weather service.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const SITE = 'https://arwx.info';
const DIST = 'dist';
const problems = [];
const bad = (where, what) => problems.push(`${where}: ${what}`);
const files = new Set(fs.readdirSync(DIST, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
  .map((f) => path.relative(DIST, path.join(f.parentPath, f.name)).replaceAll('\\', '/')));
const read = (file) => fs.readFileSync(path.join(DIST, file));

/** The built file that answers an address, the way GitHub Pages finds it. Exact case. */
function fileFor(pathname) {
  const p = decodeURIComponent(pathname).slice(1);
  return [p, `${p}.html`, path.posix.join(p, 'index.html')].find((f) => files.has(f));
}

/* ── Links and files ── */
const pages = [...files].filter((f) => f.endsWith('.html'));
const ids = new Map(pages.map((f) => [f, new Set([...read(f).toString().matchAll(/\sid="([^"]*)"/g)].map((m) => m[1]))]));
let links = 0;
function check(from, value, base) {
  let url, file;
  try { url = new URL(value.replaceAll('&amp;', '&'), base); if (url.origin !== SITE) return; file = fileFor(url.pathname); }
  catch { return bad(from, `address cannot be read: ${value}`); }
  links++;
  const id = decodeURIComponent(url.hash.slice(1));
  if (!file) bad(from, `nothing at ${value}`);
  else if (id && ids.has(file) && !ids.get(file).has(id)) bad(from, `no place called #${id} at ${value}`);
  return file;
}

/** Width x height of a PNG, or nothing if it is not one. */
const pngSize = (file) => {
  const b = read(file);
  return b.subarray(1, 4).toString() === 'PNG' ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : undefined;
};

for (const page of pages) {
  const base = `${SITE}/${page.replace(/index\.html$/, '')}`;
  const html = read(page).toString().split('<!--').map((part, i) => (i ? part.split('-->').slice(1).join('-->') : part)).join(''); // without comments
  const markup = html.replace(/(<(script|style)\b[^>]*>)[\s\S]*?<\/\2>/g, '$1');
  for (const [, value] of markup.matchAll(/\s(?:href|src|poster)="([^"]*)"/g)) check(page, value, base);
  for (const [, set] of markup.matchAll(/\ssrcset="([^"]*)"/g)) for (const part of set.split(/,\s+/)) check(page, part.trim().split(/\s/)[0], base);
  for (const [, css] of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) for (const [, , url] of css.matchAll(/url\((["']?)([^#].*?)\1\)/g)) check(page, url, base);

  const linked = (rel) => [...markup.matchAll(/<link\b[^>]*>/g)].map(([t]) => t).filter((t) => t.includes(`rel="${rel}"`)).map((t) => t.match(/href="([^"]*)"/)?.[1]);
  for (const rel of ['icon', 'apple-touch-icon', 'manifest']) if (!linked(rel).length) bad(page, `no ${rel}`);
  for (const name of ['og:image', 'twitter:image']) {
    const image = markup.match(new RegExp(`(?:property|name)="${name}" content="([^"]*)"`))?.[1];
    const file = image?.startsWith(`${SITE}/`) && fileFor(new URL(image).pathname);
    if (!file || pngSize(file) !== '1200x630') bad(page, `${name} is not a 1200x630 PNG on this site: ${image ?? 'missing'}`);
  }
}
for (const file of [...files].filter((f) => /\.css$|^sitemap.*\.xml$/.test(f)))
  for (const [, , a, b] of read(file).toString().matchAll(/url\((["']?)([^#].*?)\1\)|<loc>(.*?)<\/loc>/g)) check(file, a ?? b, `${SITE}/${file}`);
for (const file of [...files].filter((f) => f.endsWith('.js')))
  for (const [, , url] of read(file).toString().matchAll(/(["'`])(\/_astro\/[^"'`]+)\1/g)) check(file, url, SITE);

try {
  const { icons } = JSON.parse(read('site.webmanifest'));
  if (!icons?.length) bad('site.webmanifest', 'no icons');
  for (const { src, sizes } of icons ?? []) {
    const file = check('site.webmanifest', src, SITE);
    if (file && pngSize(file) !== sizes) bad('site.webmanifest', `${src} is not a ${sizes} PNG`);
  }
} catch (e) { bad('site.webmanifest', `cannot be read: ${e.message}`); }

/* ── The plan prompt: the page shows the checked file, word for word ── */
const shown = files.has('plan/index.html') && read('plan/index.html').toString().match(/<pre id="prompt"[^>]*>([\s\S]*?)<\/pre>/)?.[1]
  .replace(/&(lt|gt|quot|#34|#39|amp);/g, (_, c) => ({ lt: '<', gt: '>', quot: '"', '#34': '"', '#39': "'", amp: '&' })[c]);
if (shown !== fs.readFileSync('src/content/plan-prompt.md', 'utf8')) bad('plan/index.html', 'the prompt is not the same as src/content/plan-prompt.md');

/* ── Scripts: each page opened once ── */
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', webmanifest: 'application/manifest+json', pdf: 'application/pdf' };
const server = http.createServer((q, r) => {
  const file = fileFor(new URL(q.url, SITE).pathname);
  r.writeHead(file ? 200 : 404, { 'content-type': TYPES[file?.split('.').pop()] ?? 'application/octet-stream' }).end(file ? read(file) : '');
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;

const chrome = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((f) => f && fs.existsSync(f));
let opened = 0;
if (!chrome) bad('scripts', 'no Chrome found, so the pages were not opened');
else {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'arwx-'));
  const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-extensions',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const address = await new Promise((done, fail) => {
      let out = '';
      browser.stderr.on('data', (d) => { out += d; const m = out.match(/ws:\/\/\S+/); if (m) done(m[0]); });
      browser.on('error', fail).on('exit', () => fail(new Error('Chrome stopped')));
      setTimeout(fail, 30_000, new Error('Chrome did not start')).unref();
    });
    const socket = new WebSocket(address);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    let next = 0;
    const waiting = new Map(), sessions = new Map();
    socket.onmessage = ({ data }) => {
      const { id, result, error, sessionId, method, params } = JSON.parse(data);
      const answer = waiting.get(id), heard = sessions.get(sessionId);
      if (typeof answer === 'function') answer(error, result);
      else if (typeof heard === 'function') heard(method, params);
    };
    const send = (method, params = {}, sessionId) => new Promise((done, fail) => { waiting.set(++next, (error, result) => (error ? fail(new Error(error.message)) : done(result))); socket.send(JSON.stringify({ id: next, method, params, sessionId })); });

    for (const page of pages) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const loaded = new Promise((done, fail) => {
        setTimeout(fail, 30_000, new Error(`${page} did not finish loading`)).unref();
        sessions.set(sessionId, (method, p) => {
          if (method === 'Page.loadEventFired') done();
          if (method === 'Runtime.exceptionThrown') bad(page, `script error: ${(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).split('\n')[0]}`);
          if (method === 'Network.responseReceived' && p.response.url.startsWith(origin) && p.response.status >= 400) bad(page, `asked for ${p.response.url.slice(origin.length)}, which is not there`);
        });
      });
      for (const domain of ['Page', 'Runtime', 'Network']) await send(`${domain}.enable`, {}, sessionId);
      await send('Page.navigate', { url: `${origin}/${page.replace(/index\.html$/, '')}` }, sessionId);
      await loaded;
      await new Promise((done) => setTimeout(done, 1000)); // for work that starts after the page has loaded
      await send('Target.closeTarget', { targetId });
      opened++;
    }
    await send('Browser.close').catch(() => {});
  } catch (e) { bad('scripts', e?.message ?? 'lost the connection to Chrome'); } finally {
    if (browser.exitCode === null) { browser.kill(); await new Promise((done) => { browser.once('exit', done); setTimeout(done, 3000); }); }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* a leftover temporary folder is harmless */ }
  }
}
server.close();

if (!pages.length || !links) bad(DIST, 'nothing to check');
for (const p of problems) console.error(`✗ ${p}`);
console.log(`${pages.length} pages, ${links} internal links, ${opened} pages opened: ${problems.length || 'no'} problems`);
process.exit(problems.length ? 1 : 0);

// Brings an approved version from the private copy into this public project. Runs nothing from the copy.
//   look              is VERSION new, and is every file in it allowed?
//   fetch <folder>    writes the allowed files of exactly VERSION into a folder
//   take <folder>     puts them in place of this project's files and saves one change
// The log is public: it may show the version's number and a fixed sentence, never a file name or Git's own words.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const OURS = '.github/';
const NOTE = '.github/site/version'; // the copy's version that this project holds now
const { COPY_URL, VERSION, TREE, GITHUB_OUTPUT } = process.env;
const [job, folder] = process.argv.slice(2);

const stop = (why) => { console.log(`stopped: ${why}`); process.exit(1); };
const git = (where, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: where, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const tell = (values) => { for (const [k, v] of Object.entries(values)) { console.log(`${k}: ${v}`); if (GITHUB_OUTPUT) fs.appendFileSync(GITHUB_OUTPUT, `${k}=${v}\n`); } };
const isNumber = (v) => /^[0-9a-f]{40}$/.test(v ?? '');

const rules = fs.readFileSync(new URL('allowed.txt', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
const stays = new Set(rules.filter((l) => l.startsWith('stays ')).map((l) => l.slice(6)));
const exact = new Set(rules.filter((l) => !l.startsWith('stays ') && !l.includes('/** ')));
const folders = rules.filter((l) => l.includes('/** ')).map((l) => { const [at, ends] = l.split('/** '); return [`${at}/`, ends.split(' ')]; });

/** Git's list of files as { mode, hash, name }, in one fixed order. */
const parse = (out) => out.toString('utf8').split('\0').filter(Boolean).map((l) => {
  const tab = l.indexOf('\t');
  const [mode, a, b] = l.slice(0, tab).split(' ');
  return { mode, hash: a.length === 40 ? a : b, name: l.slice(tab + 1) };
}).sort((a, b) => (a.name < b.name ? -1 : 1));
const digest = (files) => createHash('sha256').update(JSON.stringify(files.map((f) => [f.mode, f.hash, f.name]))).digest('hex');

/** The files of one version of the copy that may go public. Stops at the first that may not. */
function allowed(store, version) {
  const files = parse(git(store, 'ls-tree', '-r', '-z', '--full-tree', version)).filter((f) => !stays.has(f.name));
  const seen = new Set();
  for (const { mode, name } of files) {
    if (mode !== '100644' && mode !== '100755') stop('a link or another project stands among the files');
    if (!/^[A-Za-z0-9._/-]+$/.test(name) || name.split('/').some((p) => ['', '.', '..', '.git'].includes(p.toLowerCase()))) stop('a path leads elsewhere or has signs that are not allowed');
    const end = name.slice(name.lastIndexOf('.') + 1);
    if (name.startsWith(OURS) || !(exact.has(name) || folders.some(([at, ends]) => name.startsWith(at) && ends.includes(end)))) stop('a file is not on the list');
    if (seen.has(name.toLowerCase())) stop('two files differ only in capitals');
    seen.add(name.toLowerCase());
  }
  if (!files.length) stop('the version is empty');
  return files;
}

/** An empty store that holds only the versions asked for. */
function storeWith(...versions) {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-'));
  git(store, 'init', '-q', '--bare');
  for (const v of versions) git(store, 'fetch', '-q', '--depth=1', '--no-tags', COPY_URL, v);
  return store;
}

try {
  if (job === 'look') {
    const before = fs.readFileSync(NOTE, 'utf8').trim();
    const version = VERSION; // the one that was offered, never what main of the copy holds by now
    if (!isNumber(before) || !isNumber(version)) stop('a version number cannot be read');
    if (version === before) { console.log('nothing new'); process.exit(0); }
    const store = storeWith(before, version);
    const old = allowed(store, before);
    const here = parse(git('.', 'ls-tree', '-r', '-z', '--full-tree', 'HEAD')).filter((f) => !f.name.startsWith(OURS));
    if (digest(old) !== digest(here)) stop('this project has something the copy lacks');
    const files = allowed(store, version);
    const tests = (list) => digest(list.filter((f) => f.name.startsWith('tests/')));
    tell({ status: tests(old) === tests(files) ? 'ready' : 'tests changed', version, number: version.slice(0, 12).replace(/(.{4})(?=.)/g, '$1 ') });
  } else if (job === 'fetch') {
    if (!isNumber(VERSION)) stop('the version number is wrong');
    const store = storeWith(VERSION);
    if (git(store, 'rev-parse', 'FETCH_HEAD').toString().trim() !== VERSION) stop('another version arrived');
    const files = allowed(store, VERSION);
    for (const { mode, hash, name } of files) {
      const to = path.join(folder, name);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, git(store, 'cat-file', 'blob', hash), { flag: 'wx', mode: mode === '100755' ? 0o755 : 0o644 });
    }
    tell({ tree: digest(files) });
  } else if (job === 'take') {
    if (!isNumber(VERSION) || !TREE) stop('the version number is wrong');
    for (const f of parse(git('.', 'ls-files', '-s', '-z'))) if (!f.name.startsWith(OURS)) fs.rmSync(f.name);
    fs.cpSync(folder, '.', { recursive: true });
    fs.writeFileSync(NOTE, `${VERSION}\n`);
    git('.', 'add', '-A', '-f', '.');
    const now = parse(git('.', 'ls-files', '-s', '-z'));
    if (digest(now.filter((f) => !f.name.startsWith(OURS))) !== TREE) stop('what would be saved is not what was approved');
    git('.', 'commit', '-q', '-m', `Site version ${VERSION.slice(0, 12)}`);
    console.log('saved');
  } else stop('say look, fetch or take');
} catch { stop('Git or a file did not answer'); }

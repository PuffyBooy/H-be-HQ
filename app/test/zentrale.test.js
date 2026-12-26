import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import zlib from 'node:zlib';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-test-'));
const repos = path.join(tmp, 'github', 'vater');
const www = path.join(tmp, 'www');
const daten = path.join(tmp, 'daten');
process.env.GITHUB_GIT = `file://${tmp}/github`;

const githubApi = http.createServer((req, res) => {
  const da = req.url.startsWith('/users/vater/');
  res.writeHead(da ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(da ? [{ full_name: 'vater/platten', name: 'platten', pushed_at: '2026-12-01T10:00:00Z', private: false }] : {}));
});

let basis, zentrale, neuerStartcode, dateien, alsAdresse, cookie = '';

function git(repo, ...args) {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: path.join(repos, `${repo}.git`), stdio: 'pipe' });
}
function pushe(repo, inhalt, text = 'Änderung') {
  const o = path.join(repos, `${repo}.git`);
  if (!fs.existsSync(o)) {
    fs.mkdirSync(o, { recursive: true });
    git(repo, 'init', '-q');
  }
  for (const [name, wert] of Object.entries(inhalt)) {
    fs.mkdirSync(path.dirname(path.join(o, name)), { recursive: true });
    fs.writeFileSync(path.join(o, name), wert);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', text);
}

async function api(methode, pfad, body, kopf = {}) {
  const r = await fetch(`${basis}/api/${pfad}`, {
    method: methode,
    headers: { cookie, origin: 'https://hq.xn--hbe-sna.at', ...kopf },
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const neu = r.headers.get('set-cookie');
  if (neu) cookie = neu.split(';')[0];
  return { status: r.status, daten: await r.json() };
}
const live = (host, datei = 'index.html') => fs.readFileSync(path.join(www, 'live', host, datei), 'utf8');

function zip(eintraege) {
  const lokal = [], zentral = [];
  let ab = 0;
  for (const [name, text] of eintraege) {
    const n = Buffer.from(name), d = zlib.deflateRawSync(Buffer.from(text));
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50); l.writeUInt16LE(8, 8); l.writeUInt32LE(d.length, 18); l.writeUInt16LE(n.length, 26);
    const z = Buffer.alloc(46);
    z.writeUInt32LE(0x02014b50); z.writeUInt16LE(0x800, 8); z.writeUInt16LE(8, 10); z.writeUInt32LE(d.length, 20); z.writeUInt16LE(n.length, 28); z.writeUInt32LE(ab, 42);
    lokal.push(l, n, d); zentral.push(z, n);
    ab += 30 + n.length + d.length;
  }
  const e = Buffer.alloc(22), zb = Buffer.concat(zentral);
  e.writeUInt32LE(0x06054b50); e.writeUInt16LE(eintraege.length, 10); e.writeUInt32LE(zb.length, 12); e.writeUInt32LE(ab, 16);
  return Buffer.concat([...lokal, zb, e]);
}

before(async () => {
  await new Promise((ok) => githubApi.listen(0, '127.0.0.1', ok));
  process.env.GITHUB_API = `http://127.0.0.1:${githubApi.address().port}`;
  const { erstelleServer } = await import('../server.js');
  ({ neuerStartcode } = await import('../lib/anmeldung.js'));
  dateien = await import('../lib/dateien.js');
  ({ alsAdresse } = await import('../lib/seiten.js'));
  zentrale = erstelleServer({ domain: 'höbe.at', daten, www });
  await new Promise((ok) => zentrale.server.listen(0, '127.0.0.1', ok));
  basis = `http://127.0.0.1:${zentrale.server.address().port}`;
});
after(() => {
  zentrale.server.close();
  githubApi.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('ohne Anmeldung geht nichts', async () => {
  assert.equal((await api('GET', 'seiten')).status, 401);
  assert.equal((await api('POST', 'seiten', {})).status, 401);
  assert.equal((await api('POST', 'start', { code: 'falsch', passwort: 'langes passwort' })).status, 403);
});

test('Startlink setzt das Passwort genau einmal', async () => {
  const code = neuerStartcode(daten);
  assert.equal((await api('POST', 'start', { code, passwort: 'kurz' })).status, 400);
  assert.equal((await api('POST', 'start', { code, passwort: 'langes passwort' })).status, 200);
  assert.equal((await api('POST', 'start', { code, passwort: 'anderes passwort' })).status, 403);
  assert.equal((await api('GET', 'seiten')).status, 200);
});

test('Anfragen von gehosteten Seiten werden abgelehnt', async () => {
  assert.equal((await api('POST', 'abmelden', {}, { origin: 'https://platten.xn--hbe-sna.at' })).status, 403);
  assert.equal((await api('GET', 'seiten')).status, 200);
});

test('GitHub-Profil verbinden', async () => {
  assert.equal((await api('POST', 'einstellungen/github', { name: 'gibtsnicht' })).status, 404);
  assert.deepEqual((await api('POST', 'einstellungen/github', { name: '@vater' })).daten, { anzahl: 1 });
  assert.equal((await api('GET', 'projekte')).daten[0].repo, 'vater/platten');
});

test('Lebenslauf einer Seite von GitHub', async () => {
  pushe('platten', { 'index.html': 'eins', 'bild/a.txt': 'a' }, 'Erste Version');
  fs.symlinkSync('/etc/passwd', path.join(repos, 'platten.git', 'geheim.txt'));
  pushe('platten', {}, 'Mit Verknüpfung');

  const { status, daten: s } = await api('POST', 'seiten', { name: 'Platten', sub: 'platten', repo: 'vater/platten' });
  assert.equal(status, 200);
  const host = 'platten.xn--hbe-sna.at';
  assert.equal(s.adresse, 'platten.höbe.at');
  assert.equal(live(host), 'eins');
  assert.equal(fs.existsSync(path.join(www, 'live', host, '.git')), false);
  assert.equal(fs.existsSync(path.join(www, 'live', host, 'geheim.txt')), false);
  assert.equal(zentrale.seiten.erlaubt(host), true);
  assert.equal(zentrale.seiten.erlaubt('hq.xn--hbe-sna.at'), true);
  assert.equal(zentrale.seiten.erlaubt('fremd.xn--hbe-sna.at'), false);

  assert.equal((await api('POST', 'seiten', { sub: 'platten', repo: 'vater/platten' })).status, 409);
  assert.equal((await api('POST', 'seiten', { sub: 'hq', repo: 'vater/platten' })).status, 400);
  assert.equal((await api('POST', 'seiten', { sub: '../x', repo: 'vater/platten' })).status, 400);
  assert.equal((await api('POST', 'seiten', { sub: 'x', repo: '--upload-pack=x/y' })).status, 400);

  pushe('platten', { 'index.html': 'zwei' }, 'Zweite');
  await zentrale.seiten.nachsehen();
  assert.equal(live(host), 'zwei');

  // Zurückgeholt bleibt zurückgeholt, bis es auf GitHub etwas Neues gibt
  const alt = (await api('GET', `seiten/${s.id}`)).daten.versionen.at(-1).id;
  assert.equal((await api('POST', `seiten/${s.id}/zurueckholen`, { version: alt })).status, 200);
  await zentrale.seiten.nachsehen();
  assert.equal(live(host), 'eins');
  assert.equal((await api('POST', `seiten/${s.id}/aktualisieren`, {})).daten.neu, true);
  assert.equal(live(host), 'zwei');
  assert.equal((await api('POST', `seiten/${s.id}/aktualisieren`, {})).daten.neu, false);

  // Eine kaputte Änderung lässt die alte Version online
  fs.rmSync(path.join(repos, 'platten.git', 'index.html'));
  pushe('platten', {}, 'Kaputt');
  await zentrale.seiten.nachsehen();
  assert.equal(live(host), 'zwei');
  assert.match((await api('GET', `seiten/${s.id}`)).daten.fehler, /HTML-Datei/);

  await api('POST', `seiten/${s.id}/adresse`, { sub: 'vinyl' });
  assert.equal(live('vinyl.xn--hbe-sna.at'), 'zwei');
  assert.equal(fs.existsSync(path.join(www, 'live', host)), false);

  await api('POST', 'einstellungen/startseite', { seite: s.id });
  assert.equal(live('xn--hbe-sna.at'), 'zwei');

  await api('POST', `seiten/${s.id}/offline`, {});
  assert.deepEqual(fs.readdirSync(path.join(www, 'live')), []);
  await api('POST', `seiten/${s.id}/online`, {});
  assert.equal(live('vinyl.xn--hbe-sna.at'), 'zwei');

  await api('DELETE', `seiten/${s.id}`);
  assert.deepEqual(fs.readdirSync(path.join(www, 'live')), []);
  assert.deepEqual(fs.readdirSync(path.join(www, 'versionen')), []);
  assert.deepEqual(fs.readdirSync(path.join(www, 'eingang')), []);
});

test('Hochladen vom Computer', async () => {
  const { id } = (await api('POST', 'hochladen', {})).daten;
  assert.equal((await api('PUT', `hochladen/${id}?pfad=${encodeURIComponent('../../boese.txt')}`, Buffer.from('x'))).status, 400);
  assert.equal((await api('PUT', `hochladen/${id}?pfad=${encodeURIComponent('Garten/index.html')}`, Buffer.from('garten'))).status, 200);
  assert.equal((await api('POST', 'seiten', { sub: 'garten', upload: id })).status, 200);
  assert.equal(live('garten.xn--hbe-sna.at'), 'garten');

  const zwei = (await api('POST', 'hochladen', {})).daten.id;
  assert.equal((await api('PUT', `hochladen/${zwei}?zip`, zip([['Ordner/index.html', 'aus zip'], ['__MACOSX/x', 'müll']]))).status, 200);
  assert.equal((await api('POST', 'seiten', { sub: 'zip', upload: zwei })).status, 200);
  assert.equal(live('zip.xn--hbe-sna.at'), 'aus zip');

  const drei = (await api('POST', 'hochladen', {})).daten.id;
  assert.equal((await api('PUT', `hochladen/${drei}?zip`, zip([['../../raus.html', 'x']]))).status, 400);
  assert.equal((await api('PUT', `hochladen/${drei}?zip`, Buffer.from('kein zip'))).status, 400);
  assert.equal((await api('POST', 'seiten', { sub: 'leer', upload: drei })).status, 400);
  assert.equal(zentrale.seiten.alle.some((s) => s.sub === 'leer'), false);
});

test('Startordner wird gefunden', () => {
  const mit = (inhalt) => {
    const o = fs.mkdtempSync(path.join(tmp, 'o-'));
    for (const [n, w] of Object.entries(inhalt)) {
      fs.mkdirSync(path.dirname(path.join(o, n)), { recursive: true });
      fs.writeFileSync(path.join(o, n), w);
    }
    return o;
  };
  const finde = (i) => dateien.findeStartordner(mit(i));
  assert.equal(finde({ 'index.html': '' }), '.');
  assert.equal(finde({ 'public/index.html': '', 'README.md': '' }), 'public');
  assert.equal(finde({ 'netlify.toml': '[build]\n publish = "raus/"', 'raus/index.html': '' }), 'raus/');
  assert.equal(finde({ 'schallplatten.html': 'x' }), '.');
  assert.equal(finde({ 'package.json': '{"scripts":{"build":"vite"}}', 'index.html': '', 'dist/index.html': '' }), 'dist');
  assert.throws(() => finde({ 'package.json': '{"scripts":{"build":"vite"}}', 'index.html': '<script src="/src/main.js">' }), /gebaut/);
  assert.throws(() => finde({ 'a.html': '', 'b.html': '' }), /index\.html/);
});

test('Adressen aus Namen', () => {
  assert.equal(alsAdresse('Höbes Schöne Straße!'), 'hoebes-schoene-strasse');
  assert.equal(alsAdresse('Café & Bar'), 'cafe-bar');
});

test('Zu viele falsche Passwörter sperren', async () => {
  const antworten = [];
  for (let i = 0; i < 12; i++) antworten.push((await api('POST', 'anmelden', { passwort: 'falsch' }, { 'x-forwarded-for': '203.0.113.9' })).status);
  assert.equal(antworten[0], 403);
  assert.equal(antworten.at(-1), 429);
  assert.equal((await api('POST', 'anmelden', { passwort: 'langes passwort' }, { 'x-forwarded-for': '203.0.113.8' })).status, 200);
});

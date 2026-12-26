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

// Merkt sich nur, was das Werk tun sollte. Mit echtem Docker prüft das der große Testlauf.
const auftraege = [];
let werkFehler = null;
async function werk(aktion, daten) {
  auftraege.push([aktion, daten]);
  if (werkFehler?.aktion === aktion) throw werkFehler.fehler;
  return '';
}
const ruhe = async (seiten) => { while (seiten.laufend.size) await new Promise((ok) => setTimeout(ok, 10)); };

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
  zentrale = erstelleServer({ domain: 'höbe.at', daten, www, arbeit: path.join(tmp, 'arbeit'), werk });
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
  assert.equal((await api('POST', `seiten/${s.id}/aktualisieren`, {})).daten.ergebnis, 'neu');
  assert.equal(live(host), 'zwei');
  assert.equal((await api('POST', `seiten/${s.id}/aktualisieren`, {})).daten.ergebnis, 'aktuell');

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

test('Code vom Handy', async () => {
  const { codeFuer, jetzigerSchritt } = await import('../lib/code.js');
  // Prüfwert aus RFC 6238 (Geheimnis "12345678901234567890", Zeit 59 s)
  assert.equal(codeFuer('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082');

  const { geheimnis } = (await api('POST', 'einstellungen/code-start', {})).daten;
  assert.equal((await api('POST', 'einstellungen/code-an', { code: '000000' })).status, 403);
  const code = codeFuer(geheimnis, jetzigerSchritt());
  assert.equal((await api('POST', 'einstellungen/code-an', { code })).status, 200);

  const ip = { 'x-forwarded-for': '203.0.113.7' };
  const passwort = 'langes passwort';
  cookie = '';
  assert.deepEqual((await api('POST', 'anmelden', { passwort }, ip)).daten, { codeNoetig: true });
  assert.equal((await api('GET', 'seiten')).status, 401);
  assert.equal((await api('POST', 'anmelden', { passwort, code }, ip)).status, 403, 'ein Code gilt nur einmal');
  assert.equal((await api('POST', 'anmelden', { passwort, code: codeFuer(geheimnis, jetzigerSchritt() + 1) }, ip)).status, 200);
  assert.equal((await api('GET', 'einstellungen')).daten.anmeldungen[0].ip, '203.0.113.7');
  cookie = '';
  for (let i = 0; i < 11; i++) await api('POST', 'anmelden', { passwort, code: '000000' }, ip);
  assert.equal((await api('POST', 'anmelden', { passwort, code: '000000' }, ip)).status, 429);

  assert.equal((await api('POST', 'start', { code: neuerStartcode(daten), passwort })).status, 200);
  assert.equal((await api('GET', 'einstellungen')).daten.code, false, 'der Startlink hilft auch bei verlorenem Handy');
});

test('Projekte werden erkannt', async () => {
  const { erkenne, dockerfile, gueltigerBau } = await import('../lib/bauplan.js');
  const mit = (inhalt) => {
    const o = fs.mkdtempSync(path.join(tmp, 'p-'));
    for (const [n, w] of Object.entries(inhalt)) {
      fs.mkdirSync(path.dirname(path.join(o, n)), { recursive: true });
      fs.writeFileSync(path.join(o, n), typeof w === 'string' ? w : JSON.stringify(w));
    }
    return erkenne(o);
  };
  assert.equal(mit({ 'index.html': '' }).bau.art, 'statisch');
  const vite = mit({ 'ordner/package.json': { scripts: { build: 'vite build' }, devDependencies: { vite: '7' } }, 'ordner/index.html': '' });
  assert.deepEqual([vite.bau.art, vite.bau.bauen, vite.bau.ordner], ['gebaut', 'npm run build', 'dist']);
  const express = mit({ 'package.json': { scripts: { start: 'node x.js' }, dependencies: { express: '5', pg: '8' }, engines: { node: '>=20' } }, 'package-lock.json': '{}', '.env.example': 'DATABASE_URL=\nMAIL_KEY="abc"\nPORT=1' });
  assert.deepEqual([express.bau.art, express.bau.start, express.bau.version, express.bau.installieren, express.datenbank], ['node', 'npm start', '20', 'npm ci', 'postgres']);
  assert.deepEqual(express.variablen, { MAIL_KEY: 'abc' });
  const next = mit({ 'package.json': { scripts: { build: 'next build', start: 'next start' }, dependencies: { next: '16' } } });
  assert.equal(next.bau.art, 'node');
  const php = mit({ 'index.php': '<?php new mysqli();', 'uploads/x': '' });
  assert.deepEqual([php.bau.art, php.datenbank, php.bau.behalten], ['php', 'mariadb', ['uploads']]);
  assert.equal(mit({ 'app.py': '', 'requirements.txt': 'flask' }).bau.start, 'gunicorn app:app -b 0.0.0.0:$PORT');
  assert.equal(mit({ Dockerfile: 'FROM x\nEXPOSE 8123' }).bau.port, 8123);
  assert.throws(() => mit({ 'liesmich.txt': '' }), /HTML-Datei/);

  assert.match(dockerfile(gueltigerBau(express.bau)), /^CMD \["sh","-c","npm start"\]$/m);
  assert.throws(() => gueltigerBau({ ...express.bau, start: 'a\nRUN b' }), /eine Zeile/);
  assert.throws(() => gueltigerBau({ ...express.bau, behalten: ['../x'] }), /kein gültiger Ordner/);
  assert.throws(() => gueltigerBau({ ...express.bau, version: '24 AS x' }), /Version/);
});

test('Lebenslauf einer App mit Datenbank', async () => {
  const db = (await api('POST', 'datenbanken', { name: 'platten', art: 'supabase' })).daten;
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal((await api('GET', `datenbanken/${db.id}`)).daten.bereit, true);
  assert.equal(zentrale.seiten.erlaubt('db-platten.xn--hbe-sna.at'), true);
  assert.equal((await api('POST', 'datenbanken', { name: 'postgres', art: 'postgres' })).status, 400);
  assert.equal((await api('POST', 'datenbanken', { name: "x'; drop", art: 'postgres' })).status, 400);

  pushe('laden', { 'package.json': JSON.stringify({ scripts: { start: 'node s.js' } }), 's.js': "createClient('https://abcdefghijklmnopqrst.supabase.co', 'sb_publishable_abc')" });
  const v = (await api('POST', 'pruefen', { repo: 'vater/laden' })).daten;
  assert.deepEqual([v.bau.art, v.datenbank], ['node', 'supabase']);

  auftraege.length = 0;
  const s = (await api('POST', 'seiten', { sub: 'laden', repo: 'vater/laden', bau: v.bau, datenbank: db.id, variablen: { MAIL: 'x' } })).daten;
  assert.equal(s.aktuell, null);
  assert.equal((await api('DELETE', `seiten/${s.id}`)).status, 409, 'während des Bauens gesperrt');
  await ruhe(zentrale.seiten);
  const start = auftraege.find(([a]) => a === 'starte')[1];
  assert.equal(start.env.MAIL, 'x');
  assert.equal(start.env.SUPABASE_URL, 'https://db-platten.xn--hbe-sna.at');
  assert.match(fs.readFileSync(path.join(www, 'caddy', 'apps.caddy'), 'utf8'), new RegExp(`host laden.xn--hbe-sna.at\nhandle @app_${s.id} {\n\treverse_proxy hoebe-app-${s.id}-${start.version}:3000`));

  // Scheitert der Start einer neuen Version, bleibt die alte eingestellt
  pushe('laden', { 's.js': 'kaputt' });
  const { Hinweis } = await import('../lib/fehler.js');
  werkFehler = { aktion: 'starte', fehler: new Hinweis('startet nicht') };
  await zentrale.seiten.nachsehen();
  werkFehler = null;
  const nachher = (await api('GET', `seiten/${s.id}`)).daten;
  assert.deepEqual([nachher.aktuell, nachher.fehler, nachher.versionen.length], [start.version, 'startet nicht', 1]);

  assert.equal((await api('DELETE', `datenbanken/${db.id}`)).status, 409, 'wird noch benutzt');
  assert.equal((await api('DELETE', `seiten/${s.id}`)).status, 200);
  assert.equal((await api('DELETE', `datenbanken/${db.id}`)).status, 200);
  assert.equal(fs.readFileSync(path.join(www, 'caddy', 'apps.caddy'), 'utf8'), '');
});

test('Supabase-Zugang wird ersetzt', async () => {
  const { supabaseErsetzen, schluesselFuer } = await import('../lib/supabase.js');
  const o = fs.mkdtempSync(path.join(tmp, 's-'));
  const alt = schluesselFuer('anon', 'alt'), fremd = 'eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJhbmRlcnMifQ.abc';
  fs.writeFileSync(path.join(o, 'index.html'), `createClient("https://abcdefghijklmnopqrst.supabase.co","${alt}") ${fremd}`);
  supabaseErsetzen(o, { url: 'https://db-x.at', anon: 'NEU', service: 'S' });
  assert.equal(fs.readFileSync(path.join(o, 'index.html'), 'utf8'), `createClient("https://db-x.at","NEU") ${fremd}`);
});

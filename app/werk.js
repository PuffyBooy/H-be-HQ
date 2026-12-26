// Das Werk darf als einziger Teil Docker bedienen: Es baut Apps, startet sie und verwaltet Datenbanken.
// Es ist nur im inneren Netz erreichbar und verlangt einen Schlüssel, den nur die Zentrale lesen kann.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as datenbank from './lib/datenbankwerk.js';
import { docker, laeuft, pause, starte, still } from './lib/docker.js';
import { Hinweis } from './lib/fehler.js';

const ARBEIT = process.env.ARBEIT ?? '/srv/arbeit';
const WWW = process.env.WWW ?? '/srv/www';
const NUTZER = 1000; // der Benutzer "node", unter dem die Zentrale läuft

for (const o of ['protokolle', 'sicherungen', 'import']) {
  fs.mkdirSync(path.join(ARBEIT, o), { recursive: true });
  fs.chownSync(path.join(ARBEIT, o), NUTZER, NUTZER);
}
const schluessel = crypto.randomBytes(32).toString('hex');
fs.writeFileSync(path.join(ARBEIT, 'schluessel'), schluessel, { mode: 0o400 });
fs.chownSync(path.join(ARBEIT, 'schluessel'), NUTZER, NUTZER);

const id = (x) => {
  if (!/^[a-f0-9]{12,24}$/.test(x)) throw new Error('Ungültige Kennung');
  return x;
};
const dbGeprueft = (db) => {
  if (!['postgres', 'mariadb'].includes(db?.art) || !/^[a-z][a-z0-9]{1,29}$/.test(db.name) || !/^[A-Za-z0-9]{20,}$/.test(db.passwort)) throw new Error('Ungültige Datenbank');
  return db;
};
const inArbeit = (rel) => {
  const voll = path.resolve(ARBEIT, String(rel));
  if (!voll.startsWith(ARBEIT + path.sep)) throw new Error('Ungültiger Pfad');
  return voll;
};
const protokoll = (seite) => path.join(ARBEIT, 'protokolle', `${id(seite)}.log`);
const bild = (seite, version) => `hoebe-app-${id(seite)}:${id(version)}`;
const behaelter = (seite, version) => `hoebe-app-${id(seite)}-${id(version)}`;

// Eine offene Verbindung reicht nicht: manche Server nehmen sie an, obwohl die App dahinter abgestürzt ist.
const antwortet = (host, port) => fetch(`http://${host}:${port}/`, { redirect: 'manual', signal: AbortSignal.timeout(15000) })
  .then(async (r) => { await r.body?.cancel(); return true; }, () => false);

let bauschlange = Promise.resolve();
const aktionen = {
  // Baut nacheinander, damit ein kleiner Server nicht in die Knie geht.
  baue({ seite, version, eingang, eigenes, ausgabe }) {
    const arbeit = async () => {
      const ordner = path.resolve(WWW, 'eingang', String(eingang));
      if (!ordner.startsWith(path.join(WWW, 'eingang') + path.sep)) throw new Error('Ungültiger Pfad');
      const log = protokoll(seite);
      try {
        await docker(['build', '--progress', 'plain', '-t', bild(seite, version), '-f', path.join(ordner, eigenes ? 'Dockerfile' : '.hq.Dockerfile'), ordner], { protokoll: log, minuten: 20, env: { DOCKER_BUILDKIT: '1' } });
      } catch {
        throw new Hinweis('Das Bauen hat nicht geklappt. Im Protokoll steht, woran es liegt.');
      } finally {
        still(docker(['builder', 'prune', '-f', '--filter', 'until=168h']));
      }
      if (ausgabe) {
        const ziel = path.join(WWW, 'versionen', id(seite), id(version));
        const kopie = `${behaelter(seite, version)}-kopie`;
        fs.mkdirSync(path.dirname(ziel), { recursive: true });
        await docker(['create', '--name', kopie, bild(seite, version)]);
        try {
          await docker(['cp', `${kopie}:/app/${ausgabe}`, ziel]);
        } catch {
          throw new Hinweis(`Nach dem Bauen gibt es keinen Ordner „${ausgabe}“. Trage unter „Bauplan“ den richtigen ein.`);
        } finally {
          await still(docker(['rm', '-f', kopie]));
          await still(docker(['image', 'rm', bild(seite, version)]));
        }
        const uebergib = (o) => {
          fs.lchownSync(o, NUTZER, NUTZER);
          if (fs.lstatSync(o).isDirectory()) for (const e of fs.readdirSync(o)) uebergib(path.join(o, e));
        };
        fs.chownSync(path.dirname(ziel), NUTZER, NUTZER);
        uebergib(ziel);
      }
    };
    const lauf = bauschlange.then(arbeit);
    bauschlange = lauf.catch(() => {});
    return lauf;
  },

  async starte({ seite, version, port, env, ordner, speicher }) {
    const name = behaelter(seite, version);
    const volumes = ordner.map((o) => `hoebe-daten-${id(seite)}-${crypto.createHash('sha256').update(o).digest('hex').slice(0, 8)}:${o}`);
    await starte({ name, bild: bild(seite, version), env, volumes, speicher, label: 'app' });
    const ende = Date.now() + 90000;
    while (Date.now() < ende) {
      await pause(1000);
      if (await antwortet(name, port)) return;
      const { zustand, neustarts } = await laeuft(name);
      if (neustarts > 1 || zustand === 'exited') break;
    }
    const ausgabe = await still(docker(['logs', '--tail', '100', name]).then((t) => t));
    const fehler = await docker(['logs', '--tail', '100', name], { protokoll: protokoll(seite) }).then(() => '', () => '');
    fs.appendFileSync(protokoll(seite), `\nDie App hat auf Port ${port} nicht geantwortet.\n${ausgabe ? '' : fehler}`);
    await still(docker(['rm', '-f', name]));
    throw new Hinweis('Die App ist gebaut, startet aber nicht. Im Protokoll steht, woran es liegt.');
  },

  // Räumt alle Behälter einer App weg, außer dem genannten.
  async stoppe({ seite, ausser }) {
    const alle = (await docker(['ps', '-a', '--format', '{{.Names}}', '--filter', `name=^hoebe-app-${id(seite)}-`])).split('\n').filter(Boolean);
    for (const n of alle) if (!ausser || n !== behaelter(seite, ausser)) await still(docker(['rm', '-f', n]));
  },

  async vergiss({ seite, versionen }) {
    for (const v of versionen) await still(docker(['image', 'rm', '-f', bild(seite, v)]));
  },

  async entferne({ seite }) {
    await aktionen.stoppe({ seite });
    const zeilen = async (args) => (await still(docker(args))).split('\n').filter(Boolean);
    for (const b of await zeilen(['images', '--format', '{{.Repository}}:{{.Tag}}', `hoebe-app-${id(seite)}`])) await still(docker(['image', 'rm', '-f', b]));
    for (const v of await zeilen(['volume', 'ls', '-q', '--filter', `name=^hoebe-daten-${id(seite)}-`])) await still(docker(['volume', 'rm', v]));
    fs.rmSync(protokoll(seite), { force: true });
  },

  async ausgabe({ seite, version }) {
    const datei = path.join(ARBEIT, 'protokolle', `${id(seite)}.app`);
    fs.rmSync(datei, { force: true });
    await still(docker(['logs', '--tail', '300', '--timestamps', behaelter(seite, version)], { protokoll: datei }));
    const text = fs.existsSync(datei) ? fs.readFileSync(datei, 'utf8') : '';
    fs.rmSync(datei, { force: true });
    return text.split('\n').sort().join('\n').slice(-60000);
  },

  zustand: ({ seite, version }) => laeuft(behaelter(seite, version)),

  dbAnlegen: ({ db, haupt }) => datenbank.anlegen(dbGeprueft(db), haupt),
  dbLoeschen: ({ db, haupt }) => datenbank.loeschen(dbGeprueft(db), haupt),
  dbDienste: ({ db }) => datenbank.supabaseStarten(dbGeprueft(db)),
  dbSichern: ({ db, datei }) => datenbank.sichern(dbGeprueft(db), inArbeit(datei)),
  dbEinspielen: ({ db, datei, haupt, eigene }) => datenbank.einspielen(dbGeprueft(db), inArbeit(datei), haupt, eigene),
  dbSql: ({ db, sql }) => datenbank.sql(dbGeprueft(db), sql),
  dbTabellen: ({ db }) => datenbank.tabellen(dbGeprueft(db)),
  dbUmziehen: ({ db, umzug }) => {
    const datei = path.join(ARBEIT, 'protokolle', `umzug-${dbGeprueft(db).name}`);
    return datenbank.umziehen(db, umzug, (t) => fs.writeFileSync(datei, t)).finally(() => fs.rmSync(datei, { force: true }));
  },
};

http.createServer(async (req, res) => {
  const antworte = (status, wert) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(wert ?? null));
  try {
    const mit = Buffer.from(String(req.headers['x-schluessel'] ?? ''));
    if (mit.length !== schluessel.length || !crypto.timingSafeEqual(mit, Buffer.from(schluessel))) return antworte(403, { fehler: 'Kein Zugang' });
    const teile = [];
    for await (const t of req) teile.push(t);
    const name = req.url.slice(1);
    if (!Object.hasOwn(aktionen, name)) return antworte(404, { fehler: 'Unbekannt' });
    antworte(200, await aktionen[name](JSON.parse(Buffer.concat(teile).toString() || '{}')));
  } catch (e) {
    if (!(e instanceof Hinweis)) console.error(req.url, e.message);
    antworte(e instanceof Hinweis ? 422 : 500, { fehler: e instanceof Hinweis ? e.message : null });
  }
}).listen(4000, () => console.log('Das Werk läuft.'));
process.on('SIGTERM', () => process.exit(0));

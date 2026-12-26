import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { domainToASCII, domainToUnicode } from 'node:url';
import { ARTEN, VERSIONEN } from './lib/bauplan.js';
import { Anmeldung } from './lib/anmeldung.js';
import { Caddy } from './lib/caddy.js';
import { Datenbanken } from './lib/datenbanken.js';
import { GRENZE, entpacke, sichererPfad } from './lib/dateien.js';
import { Hinweis } from './lib/fehler.js';
import * as github from './lib/github.js';
import { Seiten, istApp } from './lib/seiten.js';
import { Speicher } from './lib/speicher.js';
import { werkVerbindung } from './lib/werk.js';

const ZIP_GRENZE = 200 * 1024 * 1024;
const TYPEN = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const SQL_GRENZE = 2 * 1024 * 1024 * 1024;
const OEFFENTLICH = path.join(import.meta.dirname, 'public');

export function erstelleServer({ domain: roh, daten, www, arbeit, werk, caddyfile, caddySocket }) {
  const domain = domainToASCII(roh ?? '');
  if (!domain.includes('.')) throw new Error('DOMAIN fehlt oder ist ungültig.');
  const ursprung = `https://hq.${domain}`;
  const speicher = new Speicher(daten);
  const anmeldung = new Anmeldung(speicher, daten);
  for (const o of ['protokolle', 'sicherungen', 'import']) fs.mkdirSync(path.join(arbeit, o), { recursive: true });
  const caddy = new Caddy({ www, caddyfile, socket: caddySocket });
  const seiten = new Seiten({ speicher, www, domain, arbeit, werk, caddy });
  const datenbanken = new Datenbanken({ speicher, werk, arbeit, domain, geaendert: () => seiten.fertig() });
  seiten.datenbanken = datenbanken;
  const eingangsGroesse = new Map();

  const koepfe = {
    'content-security-policy': `default-src 'self'; frame-src https://${domain} https://*.${domain}; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
  };

  const zeigen = (s) => ({
    id: s.id, name: s.name, sub: s.sub, online: s.online, quelle: s.quelle, fehler: s.fehler, aktuell: s.aktuell,
    adresse: `${s.sub}.${domainToUnicode(domain)}`,
    url: `https://${seiten.host(s)}/`,
    startseite: speicher.daten.startseite === s.id,
    app: istApp(s), bau: s.bau, variablen: s.variablen ?? {}, datenbank: s.datenbank ?? null, laeuft: seiten.laufend.get(s.id) ?? null,
    versionen: s.versionen.map(({ id, text, zeit }) => ({ id, text, zeit })),
  });

  const einstellungen = () => ({
    domain: domainToUnicode(domain),
    github: { name: speicher.daten.github.name, token: Boolean(speicher.daten.github.token) },
    startseite: speicher.daten.startseite,
    code: anmeldung.mitCode,
    anmeldungen: speicher.daten.anmeldungen,
  });

  async function githubSetzen({ name, token }) {
    const neu = { name: String(name ?? '').trim().replace(/^@|^https:\/\/github\.com\//g, '').replace(/\/$/, ''), token: speicher.daten.github.token };
    if (!github.gueltigerName(neu.name)) throw new Hinweis('Das ist kein gültiger GitHub-Name.');
    if (typeof token === 'string') neu.token = token.trim();
    if (/\s/.test(neu.token)) throw new Hinweis('Der Zugangsschlüssel darf keine Leerzeichen enthalten.');
    const gefunden = await github.projekte(neu);
    speicher.daten.github = neu;
    speicher.sichern();
    return { anzahl: gefunden.length };
  }

  // Wer diese Oberfläche sieht, hat hq.<domain> erreicht. Zeigen die anderen Adressen auf
  // denselben Server, ist die Domain richtig eingestellt.
  async function domainPruefen() {
    const ips = async (h) => (await Promise.all([dns.resolve4(h), dns.resolve6(h)].map((p) => p.catch(() => [])))).flat().sort().join();
    const [hq, haupt, stern] = await Promise.all([`hq.${domain}`, domain, `pruefung-${Date.now()}.${domain}`].map(ips));
    return { haupt: Boolean(hq) && haupt === hq, unteradressen: Boolean(hq) && stern === hq };
  }

  async function lies(req, grenze) {
    const teile = [];
    let laenge = 0;
    for await (const t of req) {
      laenge += t.length;
      if (laenge > grenze) throw new Hinweis('Die Datei ist zu groß.', 413);
      teile.push(t);
    }
    return Buffer.concat(teile);
  }

  async function json(req) {
    try {
      const wert = JSON.parse((await lies(req, 100000)).toString() || '{}');
      if (wert && typeof wert === 'object') return wert;
    } catch (e) {
      if (e instanceof Hinweis) throw e;
    }
    throw new Hinweis('Ungültige Anfrage.');
  }

  async function hochladen(req, id, url) {
    const ordner = seiten.eingangsPfad(id);
    const bisher = eingangsGroesse.get(id) ?? 0;
    if (url.searchParams.has('zip')) {
      entpacke(await lies(req, ZIP_GRENZE), ordner);
      return {};
    }
    const teile = sichererPfad(url.searchParams.get('pfad') ?? '');
    const inhalt = await lies(req, GRENZE - bisher);
    if (!teile) return {};
    eingangsGroesse.set(id, bisher + inhalt.length);
    const datei = path.join(ordner, ...teile);
    fs.mkdirSync(path.dirname(datei), { recursive: true });
    fs.writeFileSync(datei, inhalt);
    return {};
  }

  // Nimmt eine SQL-Datei entgegen und ersetzt damit den Inhalt der Datenbank.
  async function sqlDatei(req, id) {
    const datei = path.join(arbeit, 'import', crypto.randomUUID());
    try {
      let laenge = 0;
      const zaehler = new Transform({ transform(t, _, weiter) { laenge += t.length; weiter(laenge > SQL_GRENZE ? new Hinweis('Die Datei ist zu groß.', 413) : null, t); } });
      await pipeline(req, zaehler, fs.createWriteStream(datei));
      await datenbanken.sichern(id);
      await datenbanken.einspielen(id, datei, false);
    } finally {
      fs.rmSync(datei, { force: true });
    }
  }

  async function datenbankApi(req, res, id, aktion, url) {
    if (req.method === 'GET') {
      if (!id) return datenbanken.alle.map((d) => datenbanken.zeigen(d));
      const db = datenbanken.finde(id);
      if (aktion === 'tabellen') return werk('dbTabellen', { db: datenbanken.fuersWerk(db) });
      if (aktion === 'sicherungen') return datenbanken.sicherungen(db);
      if (aktion === 'herunterladen') {
        const datei = datenbanken.sicherungsDatei(id, url.searchParams.get('datei'));
        res.writeHead(200, { ...koepfe, 'content-type': 'application/gzip', 'content-length': fs.statSync(datei).size, 'content-disposition': `attachment; filename="${db.name}-${path.basename(datei)}"` });
        await pipeline(fs.createReadStream(datei), res);
        return;
      }
      if (!aktion) return datenbanken.zeigen(db);
    }
    if (req.method === 'DELETE') return datenbanken.loeschen(id);
    if (req.method === 'PUT' && aktion === 'sql') return sqlDatei(req, id);
    if (req.method === 'POST') {
      const k = await json(req);
      if (!id) return datenbanken.zeigen(datenbanken.anlegen(k));
      if (aktion === 'sichern') return datenbanken.sichern(id);
      if (aktion === 'zurueckholen') return datenbanken.einspielen(id, datenbanken.sicherungsDatei(id, k.datei), true);
      if (aktion === 'anmeldung') return datenbanken.anmeldung(id, k.an);
      if (aktion === 'abfrage') return werk('dbSql', { db: datenbanken.fuersWerk(datenbanken.finde(id)), sql: String(k.sql ?? '') });
    }
    throw new Hinweis('Das gibt es nicht.', 404);
  }

  const cookie = (wert, dauer) => `__Host-hq=${wert}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${dauer}`;

  async function api(req, res, url) {
    const [, , bereich, id, aktion] = url.pathname.split('/');
    const weg = `${req.method} ${bereich}`;
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress).split(',').at(-1).trim();
    const schluessel = /(?:^|;\s*)__Host-hq=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];

    // Die gehosteten Seiten liegen auf derselben Domain, SameSite allein schützt also nicht.
    if (req.method !== 'GET' && req.headers.origin !== ursprung) throw new Hinweis('Diese Anfrage kam nicht aus der Zentrale.', 403);

    if (weg === 'GET status') {
      const angemeldet = anmeldung.gueltig(schluessel);
      return { eingerichtet: anmeldung.eingerichtet, angemeldet, domain: domainToUnicode(domain), ...(angemeldet && { code: anmeldung.mitCode }) };
    }
    if (weg === 'POST start') {
      const k = await json(req);
      const neu = await anmeldung.start(k.code, k.passwort, ip);
      res.setHeader('set-cookie', cookie(neu, 30 * 86400));
      return {};
    }
    if (weg === 'POST anmelden') {
      const k = await json(req);
      const neu = await anmeldung.anmelden(k.passwort, k.code, ip);
      if (!neu) return { codeNoetig: true };
      res.setHeader('set-cookie', cookie(neu, 30 * 86400));
      return {};
    }
    if (!anmeldung.gueltig(schluessel)) throw new Hinweis('Bitte melde dich an.', 401);

    if (bereich === 'datenbanken') return datenbankApi(req, res, id, aktion, url);

    switch (weg) {
      case 'POST abmelden':
        anmeldung.abmelden(schluessel);
        res.setHeader('set-cookie', cookie('', 0));
        return {};
      case 'GET projekte':
        return github.projekte(speicher.daten.github);
      case 'GET einstellungen':
        return einstellungen();
      case 'GET domainpruefung':
        return domainPruefen();
      case 'POST einstellungen': {
        const k = await json(req);
        if (id === 'github') return githubSetzen(k);
        if (id === 'startseite') return seiten.startseite(k.seite);
        if (id === 'code-start') {
          const geheimnis = anmeldung.codeVorbereiten();
          return { geheimnis, adresse: `otpauth://totp/${encodeURIComponent(`HQ:${domainToUnicode(domain)}`)}?secret=${geheimnis}&issuer=HQ` };
        }
        if (id === 'code-an') {
          res.setHeader('set-cookie', cookie(anmeldung.codeEinschalten(k.code, ip), 30 * 86400));
          return {};
        }
        if (id === 'code-aus') return anmeldung.codeAusschalten(k.passwort, k.code, ip);
        if (id === 'passwort') {
          await anmeldung.pruefePasswort(k.alt, ip);
          await anmeldung.setzePasswort(k.neu);
          res.setHeader('set-cookie', cookie(anmeldung.neueSitzung(ip), 30 * 86400));
          return {};
        }
        break;
      }
      case 'GET auswahl':
        return { arten: ARTEN, versionen: VERSIONEN };
      case 'POST pruefen':
        return seiten.pruefen(await json(req));
      case 'POST hochladen':
        return { id: seiten.neuerEingang() };
      case 'PUT hochladen':
        return hochladen(req, id, url);
      case 'GET seiten':
        if (aktion === 'protokoll') return { text: await seiten.protokoll(id, url.searchParams.get('art')) };
        return id ? zeigen(seiten.finde(id)) : seiten.alle.map(zeigen);
      case 'DELETE seiten':
        return seiten.loeschen(id);
      case 'POST seiten': {
        const k = await json(req);
        if (!id) return zeigen(await seiten.anlegen(k));
        if (aktion === 'aktualisieren') return { ergebnis: await seiten.aktualisieren(id, k.upload) };
        if (aktion === 'einrichten') return { ergebnis: await seiten.einrichten(id, k) };
        if (aktion === 'neustart') return seiten.neustart(id);
        if (aktion === 'adresse') return seiten.adresse(id, k.sub);
        if (aktion === 'name') return seiten.umbenennen(id, k.name);
        if (aktion === 'online') return seiten.schalten(id, true);
        if (aktion === 'offline') return seiten.schalten(id, false);
        if (aktion === 'zurueckholen') return seiten.zurueckholen(id, k.version);
      }
    }
    throw new Hinweis('Das gibt es nicht.', 404);
  }

  function statisch(res, pfad) {
    const datei = path.join(OEFFENTLICH, pfad === '/' ? 'index.html' : path.basename(pfad));
    if (!fs.existsSync(datei)) {
      res.writeHead(404, koepfe).end('Nicht gefunden');
      return;
    }
    res.writeHead(200, { ...koepfe, 'cache-control': 'no-cache', 'content-type': TYPEN[path.extname(datei)] ?? 'application/octet-stream' });
    fs.createReadStream(datei).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://hq');
      if (url.pathname === '/intern/erlaubt') {
        res.writeHead(seiten.erlaubt(url.searchParams.get('domain')) ? 200 : 404).end();
      } else if (url.pathname.startsWith('/api/')) {
        const antwort = await api(req, res, url);
        if (res.headersSent) return;
        res.writeHead(200, { ...koepfe, 'content-type': 'application/json' }).end(JSON.stringify(antwort ?? {}));
      } else {
        statisch(res, url.pathname);
      }
    } catch (e) {
      if (!(e instanceof Hinweis)) console.error(e);
      if (res.headersSent) return res.destroy();
      res.writeHead(e.status ?? 500, { ...koepfe, 'content-type': 'application/json' })
        .end(JSON.stringify({ fehler: e instanceof Hinweis ? e.message : 'Da ist etwas schiefgegangen. Versuche es noch einmal.' }));
    }
  });
  // Große Uploads über langsame Leitungen dürfen länger dauern als die üblichen 5 Minuten.
  server.requestTimeout = 60 * 60 * 1000;
  return { server, seiten, datenbanken, caddy };
}

if (process.argv[1] === import.meta.filename) {
  const { DOMAIN, DATEN = '/data', WWW = '/srv/www', ARBEIT = '/srv/arbeit', WERK = 'werk:4000', CADDYFILE = '/etc/caddy/Caddyfile', CADDY_SOCKET = '/run/caddy/admin.sock', PORT = 3000, PRUEFEN_SEKUNDEN = 120 } = process.env;
  const { server, seiten, datenbanken, caddy } = erstelleServer({ domain: DOMAIN, daten: DATEN, www: WWW, arbeit: ARBEIT, werk: werkVerbindung(WERK, ARBEIT), caddyfile: CADDYFILE, caddySocket: CADDY_SOCKET });
  server.listen(PORT, () => console.log('Zentrale läuft.'));
  const runde = async () => {
    try {
      await seiten.nachsehen();
      await datenbanken.taeglich();
    } catch (e) {
      console.error(e);
    }
    setTimeout(runde, Number(PRUEFEN_SEKUNDEN) * 1000);
  };
  // Caddy startet nach der Zentrale. Sobald es da ist, bekommt es den aktuellen Stand.
  const beginn = async (versuch = 0) => {
    try {
      await seiten.fertig();
      await caddy.laden();
    } catch (e) {
      if (versuch < 30) return void setTimeout(beginn, 2000, versuch + 1);
      console.error(e);
    }
    runde();
  };
  beginn();
  process.on('SIGTERM', () => process.exit(0));
}

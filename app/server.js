import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { domainToASCII, domainToUnicode } from 'node:url';
import { Anmeldung } from './lib/anmeldung.js';
import { GRENZE, entpacke, sichererPfad } from './lib/dateien.js';
import { Hinweis } from './lib/fehler.js';
import * as github from './lib/github.js';
import { Seiten } from './lib/seiten.js';
import { Speicher } from './lib/speicher.js';

const ZIP_GRENZE = 200 * 1024 * 1024;
const TYPEN = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const OEFFENTLICH = path.join(import.meta.dirname, 'public');

export function erstelleServer({ domain: roh, daten, www }) {
  const domain = domainToASCII(roh ?? '');
  if (!domain.includes('.')) throw new Error('DOMAIN fehlt oder ist ungültig.');
  const ursprung = `https://hq.${domain}`;
  const speicher = new Speicher(daten);
  const anmeldung = new Anmeldung(speicher, daten);
  const seiten = new Seiten(speicher, www, domain);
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
    versionen: s.versionen.map(({ id, text, zeit }) => ({ id, text, zeit })),
  });

  const einstellungen = () => ({
    domain: domainToUnicode(domain),
    github: { name: speicher.daten.github.name, token: Boolean(speicher.daten.github.token) },
    startseite: speicher.daten.startseite,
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

  const cookie = (wert, dauer) => `__Host-hq=${wert}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${dauer}`;

  async function api(req, res, url) {
    const [, , bereich, id, aktion] = url.pathname.split('/');
    const weg = `${req.method} ${bereich}`;
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress).split(',').at(-1).trim();
    const schluessel = /(?:^|;\s*)__Host-hq=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];

    // Die gehosteten Seiten liegen auf derselben Domain, SameSite allein schützt also nicht.
    if (req.method !== 'GET' && req.headers.origin !== ursprung) throw new Hinweis('Diese Anfrage kam nicht aus der Zentrale.', 403);

    if (weg === 'GET status') {
      return { eingerichtet: anmeldung.eingerichtet, angemeldet: anmeldung.gueltig(schluessel), domain: domainToUnicode(domain) };
    }
    if (weg === 'POST start') {
      const k = await json(req);
      const neu = await anmeldung.start(k.code, k.passwort, ip);
      res.setHeader('set-cookie', cookie(neu, 90 * 86400));
      return {};
    }
    if (weg === 'POST anmelden') {
      await anmeldung.pruefePasswort((await json(req)).passwort, ip);
      res.setHeader('set-cookie', cookie(anmeldung.neueSitzung(), 90 * 86400));
      return {};
    }
    if (!anmeldung.gueltig(schluessel)) throw new Hinweis('Bitte melde dich an.', 401);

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
        if (id === 'passwort') {
          await anmeldung.pruefePasswort(k.alt, ip);
          await anmeldung.setzePasswort(k.neu);
          res.setHeader('set-cookie', cookie(anmeldung.neueSitzung(), 90 * 86400));
          return {};
        }
        break;
      }
      case 'POST hochladen':
        return { id: seiten.neuerEingang() };
      case 'PUT hochladen':
        return hochladen(req, id, url);
      case 'GET seiten':
        return id ? zeigen(seiten.finde(id)) : seiten.alle.map(zeigen);
      case 'DELETE seiten':
        return seiten.loeschen(id);
      case 'POST seiten': {
        const k = await json(req);
        if (!id) return zeigen(await seiten.anlegen(k));
        if (aktion === 'aktualisieren') return { neu: await seiten.aktualisieren(id, k.upload) };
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
  return { server, seiten };
}

if (process.argv[1] === import.meta.filename) {
  const { server, seiten } = erstelleServer({ domain: process.env.DOMAIN, daten: process.env.DATEN ?? '/data', www: process.env.WWW ?? '/srv/www' });
  server.listen(process.env.PORT ?? 3000, () => console.log('Zentrale läuft.'));
  const runde = async () => {
    try {
      await seiten.nachsehen();
    } catch (e) {
      console.error(e);
    }
    setTimeout(runde, Number(process.env.PRUEFEN_SEKUNDEN ?? 120) * 1000);
  };
  runde();
  process.on('SIGTERM', () => process.exit(0));
}

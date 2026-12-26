import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hinweis } from './fehler.js';
import { behalteneOrdner, dockerfile, erkenne, gueltigerBau, gueltigeVariablen, wurzel } from './bauplan.js';
import { findeStartordner, saeubere } from './dateien.js';
import * as github from './github.js';
import { supabaseErsetzen, supabaseSpuren } from './supabase.js';

const BEHALTEN = 6;
const BEHALTEN_APP = 3; // Abbilder von Apps sind groß
const RESERVIERT = new Set(['hq', 'www']);

export function alsAdresse(text) {
  return String(text ?? '').toLowerCase().trim()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
}

// Eine App läuft dauerhaft in einem eigenen Behälter, alles andere sind Dateien.
export const istApp = (seite) => !['statisch', 'gebaut'].includes(seite.bau?.art ?? 'statisch');

export class Seiten {
  constructor({ speicher, www, domain, arbeit, werk, caddy }) {
    Object.assign(this, { speicher, www, domain, arbeit, werk, caddy });
    this.laufend = new Map();
    for (const o of ['live', 'versionen', 'eingang']) fs.mkdirSync(path.join(www, o), { recursive: true });
    // Reste eines Absturzes entfernen
    const eingang = path.join(www, 'eingang');
    for (const e of fs.readdirSync(eingang)) fs.rmSync(path.join(eingang, e), { recursive: true, force: true });
    for (const s of this.alle) s.bau ??= gueltigerBau({ art: 'statisch' });
    this.verweiseSetzen();
  }

  get alle() {
    return this.speicher.daten.seiten;
  }

  // Pro Seite passiert immer nur eines: Während eine App baut, sind andere Änderungen an ihr gesperrt.
  async mit(seite, was, arbeit) {
    if (this.laufend.has(seite.id)) throw new Hinweis('Hier passiert gerade schon etwas. Warte, bis es fertig ist.', 409);
    this.laufend.set(seite.id, was);
    try {
      return await arbeit();
    } finally {
      this.laufend.delete(seite.id);
    }
  }

  finde(id) {
    const seite = this.alle.find((s) => s.id === id);
    if (!seite) throw new Hinweis('Diese Seite gibt es nicht mehr.', 404);
    return seite;
  }

  host(seite) {
    return `${seite.sub}.${this.domain}`;
  }

  // Fragt Caddy, bevor es für eine Adresse ein Zertifikat holt.
  erlaubt(host) {
    if (host === `hq.${this.domain}`) return true;
    if (host === this.domain || host === `www.${this.domain}`) return Boolean(this.speicher.daten.startseite);
    return this.alle.some((s) => s.online && this.host(s) === host)
      || this.speicher.daten.datenbanken.some((d) => d.supabase && d.bereit && `db-${d.name}.${this.domain}` === host);
  }

  pruefeAdresse(sub, ausser) {
    if (!sub || sub !== alsAdresse(sub)) throw new Hinweis('Die Adresse darf nur Buchstaben, Zahlen und Bindestriche enthalten.');
    if (RESERVIERT.has(sub)) throw new Hinweis(`„${sub}“ ist für die Zentrale reserviert.`);
    if (sub.startsWith('db-')) throw new Hinweis('Adressen mit „db-“ am Anfang sind für Datenbanken reserviert.');
    if (this.alle.some((s) => s.sub === sub && s.id !== ausser)) throw new Hinweis('Diese Adresse ist schon vergeben.', 409);
  }

  // Bringt den Ordner live/ auf den Stand der Daten. Jeder Verweis wird in einem Schritt getauscht,
  // Besucher sehen also immer entweder die alte oder die neue Version.
  verweiseSetzen() {
    const live = path.join(this.www, 'live');
    const soll = new Map();
    for (const s of this.alle) {
      const v = s.versionen.find((x) => x.id === s.aktuell);
      if (!s.online || !v || istApp(s)) continue;
      const ziel = path.join('..', 'versionen', s.id, v.id, v.ordner);
      soll.set(this.host(s), ziel);
      if (this.speicher.daten.startseite === s.id) soll.set(this.domain, ziel);
    }
    for (const [host, ziel] of soll) {
      const neu = path.join(live, `.neu-${host}`);
      fs.rmSync(neu, { force: true });
      fs.symlinkSync(ziel, neu);
      fs.renameSync(neu, path.join(live, host));
    }
    for (const e of fs.readdirSync(live)) if (!soll.has(e)) fs.rmSync(path.join(live, e), { force: true });
  }

  async fertig() {
    this.speicher.sichern();
    this.verweiseSetzen();
    const apps = this.alle.filter((s) => istApp(s) && s.online && s.aktuell).map((s) => ({
      name: s.id,
      hosts: [this.host(s), ...(this.speicher.daten.startseite === s.id ? [this.domain] : [])],
      ziel: `hoebe-app-${s.id}-${s.aktuell}:${s.versionen.find((v) => v.id === s.aktuell).port}`,
    }));
    await this.caddy.setze(apps, this.speicher.daten.datenbanken.filter((d) => d.supabase && d.bereit).map((d) => ({ name: d.name, host: `db-${d.name}.${this.domain}` })));
  }

  umgebung(seite) {
    return { ...this.datenbanken.variablen(seite.datenbank), ...seite.variablen };
  }

  startauftrag(seite, version) {
    return { seite: seite.id, version, port: seite.versionen.find((v) => v.id === version)?.port ?? seite.bau.port, env: this.umgebung(seite), ordner: behalteneOrdner(seite.bau), speicher: seite.bau.speicher };
  }

  // Übernimmt einen Ordner aus dem Eingang als neue Version und stellt sie online.
  // Schlägt etwas fehl, bleibt die alte Version unverändert in Betrieb.
  async uebernehmen(seite, eingang, { text, stand }) {
    saeubere(eingang);
    const id = crypto.randomBytes(6).toString('hex');
    const version = { id, ordner: '.', text, stand, zeit: new Date().toISOString() };
    const ziel = path.join(this.www, 'versionen', seite.id, id);
    const { art } = seite.bau;
    const db = seite.datenbank && this.datenbanken.finde(seite.datenbank);
    if (db?.supabase) supabaseErsetzen(eingang, this.datenbanken.zugang(db));

    if (art === 'statisch') {
      version.ordner = findeStartordner(eingang);
      fs.mkdirSync(path.dirname(ziel), { recursive: true });
      fs.renameSync(eingang, ziel);
    } else {
      const quelle = wurzel(eingang);
      fs.writeFileSync(path.join(this.arbeit, 'protokolle', `${seite.id}.log`), '');
      const anleitung = dockerfile(seite.bau);
      if (anleitung) {
        fs.writeFileSync(path.join(quelle, '.hq.Dockerfile'), anleitung);
        fs.writeFileSync(path.join(quelle, '.hq.Dockerfile.dockerignore'), '.hq.Dockerfile*\n**/node_modules\n**/.git\n');
        // Vite, Next und Create React App brauchen ihre Einstellungen schon beim Bauen und lesen sie hieraus.
        if (art === 'gebaut' || art === 'node') {
          const env = Object.entries(this.umgebung(seite)).filter(([k]) => /^(VITE_|NEXT_PUBLIC_|REACT_APP_|PUBLIC_|NUXT_PUBLIC_)/.test(k));
          if (env.length) fs.writeFileSync(path.join(quelle, '.env.production.local'), env.map(([k, v]) => `${k}=${JSON.stringify(v)}\n`).join(''));
        }
      }
      await this.werk('baue', { seite: seite.id, version: id, eingang: path.relative(path.join(this.www, 'eingang'), quelle), eigenes: art === 'docker', ausgabe: art === 'gebaut' ? seite.bau.ordner : null });
      if (art === 'gebaut') {
        // Manche Baukästen legen das Ergebnis noch einen Ordner tiefer ab.
        version.ordner = findeStartordner(ziel);
      } else {
        version.port = seite.bau.port;
        if (seite.online) {
          seite.versionen.unshift(version);
          try {
            await this.werk('starte', this.startauftrag(seite, id));
          } catch (e) {
            await this.werk('vergiss', { seite: seite.id, versionen: [id] }).catch(() => {});
            throw e;
          } finally {
            seite.versionen.shift();
          }
        }
      }
    }
    seite.versionen.unshift(version);
    seite.aktuell = id;
    seite.fehler = null;
    const weg = seite.versionen.splice(istApp(seite) ? BEHALTEN_APP : BEHALTEN);
    await this.fertig();
    if (istApp(seite)) {
      await this.werk('stoppe', { seite: seite.id, ausser: seite.online ? id : null });
      await this.werk('vergiss', { seite: seite.id, versionen: weg.map((v) => v.id) });
    }
    for (const v of weg) fs.rmSync(path.join(this.www, 'versionen', seite.id, v.id), { recursive: true, force: true });
  }

  neuerEingang() {
    const id = crypto.randomBytes(12).toString('hex');
    fs.mkdirSync(path.join(this.www, 'eingang', id));
    return id;
  }

  eingangsPfad(id) {
    const ordner = path.join(this.www, 'eingang', String(id));
    if (!/^[a-f0-9]{24}$/.test(id) || !fs.existsSync(ordner)) throw new Hinweis('Das Hochladen wurde unterbrochen. Versuche es noch einmal.');
    return ordner;
  }

  async befuellen(seite, uploadId) {
    if (seite.quelle.art === 'github') {
      const ordner = path.join(this.www, 'eingang', this.neuerEingang());
      try {
        const { stand, text } = await github.lade(seite.quelle.repo, ordner, this.speicher.daten.github.token);
        // Auch bei unbrauchbarem Inhalt merken, sonst lädt jede Prüfung dasselbe erneut.
        seite.gesehen = stand;
        await this.uebernehmen(seite, ordner, { text, stand });
      } finally {
        fs.rmSync(ordner, { recursive: true, force: true });
      }
    } else {
      const ordner = this.eingangsPfad(uploadId);
      try {
        await this.uebernehmen(seite, ordner, { text: 'Vom Computer hochgeladen', stand: null });
      } finally {
        fs.rmSync(ordner, { recursive: true, force: true });
      }
    }
  }

  // Sieht sich ein Projekt an, bevor es angelegt wird, und macht einen Vorschlag.
  async pruefen({ repo, upload }) {
    if (repo && !github.gueltigesRepo(repo)) throw new Hinweis('Wähle ein GitHub-Projekt aus.');
    const ordner = repo ? path.join(this.www, 'eingang', this.neuerEingang()) : this.eingangsPfad(upload);
    try {
      if (repo) await github.lade(repo, ordner, this.speicher.daten.github.token);
      saeubere(ordner);
      const vorschlag = erkenne(ordner);
      const supabase = supabaseSpuren(ordner);
      return { ...vorschlag, supabase, datenbank: supabase ? 'supabase' : vorschlag.datenbank };
    } finally {
      if (repo) fs.rmSync(ordner, { recursive: true, force: true });
    }
  }

  // Fertige Webseiten sind sofort da. Bei allem, was gebaut wird, läuft die Arbeit im Hintergrund weiter.
  async anlegen({ name, sub, repo, upload, bau, datenbank, variablen }) {
    this.pruefeAdresse(sub);
    if (repo && !github.gueltigesRepo(repo)) throw new Hinweis('Wähle ein GitHub-Projekt aus.');
    if (!repo && !upload) throw new Hinweis('Wähle zuerst eine Seite aus.');
    if (upload) this.eingangsPfad(upload);
    const seite = {
      id: crypto.randomBytes(8).toString('hex'),
      name: String(name || sub).trim().slice(0, 80),
      sub,
      online: true,
      quelle: repo ? { art: 'github', repo } : { art: 'upload' },
      bau: gueltigerBau(bau ?? { art: 'statisch' }),
      variablen: gueltigeVariablen(variablen),
      datenbank: this.pruefeDatenbank(datenbank),
      versionen: [],
      aktuell: null,
      gesehen: null,
      fehler: null,
    };
    this.alle.push(seite);
    if (seite.bau.art !== 'statisch') {
      this.speicher.sichern();
      this.imHintergrund(seite, 'wird gebaut', () => this.befuellen(seite, upload));
      return seite;
    }
    try {
      await this.mit(seite, 'wird angelegt', () => this.befuellen(seite, upload));
    } catch (e) {
      this.speicher.daten.seiten = this.alle.filter((s) => s !== seite);
      fs.rmSync(path.join(this.www, 'versionen', seite.id), { recursive: true, force: true });
      throw e;
    }
    return seite;
  }

  pruefeDatenbank(id) {
    if (!id) return null;
    if (!this.datenbanken.finde(id).bereit) throw new Hinweis('Die Datenbank ist noch nicht fertig. Warte einen Moment.');
    return id;
  }

  imHintergrund(seite, was, arbeit) {
    this.mit(seite, was, arbeit).catch((e) => this.merkeFehler(seite, e));
  }

  merkeFehler(seite, e) {
    if (!(e instanceof Hinweis)) console.error(e);
    seite.fehler = e instanceof Hinweis ? e.message : 'Da ist etwas schiefgegangen. Versuche es noch einmal.';
    this.speicher.sichern();
  }

  async aktualisieren(id, upload) {
    const seite = this.finde(id);
    if (this.laufend.has(id)) throw new Hinweis('Hier passiert gerade schon etwas. Warte, bis es fertig ist.', 409);
    if (seite.quelle.art === 'github') {
      const stand = await github.neuesterStand(seite.quelle.repo, this.speicher.daten.github.token);
      const jetzt = seite.versionen.find((v) => v.id === seite.aktuell);
      if (jetzt?.stand === stand && !seite.neuBauen) {
        seite.fehler = null;
        this.speicher.sichern();
        return 'aktuell';
      }
    } else this.eingangsPfad(upload);
    return this.neuBauen(seite, upload);
  }

  async neuBauen(seite, upload) {
    const arbeit = async () => {
      await this.befuellen(seite, upload);
      seite.neuBauen = false;
      this.speicher.sichern();
    };
    if (seite.bau.art === 'statisch') {
      await this.mit(seite, 'wird aktualisiert', arbeit);
      return 'neu';
    }
    this.imHintergrund(seite, 'wird gebaut', arbeit);
    return 'baut';
  }

  // Ändert Bauplan, Einstellungen oder Datenbank und baut gleich neu, soweit die Dateien von GitHub kommen.
  async einrichten(id, { bau, variablen, datenbank }) {
    const seite = this.finde(id);
    if (this.laufend.has(id)) throw new Hinweis('Hier passiert gerade schon etwas. Warte, bis es fertig ist.', 409);
    const neu = { bau: gueltigerBau(bau), variablen: gueltigeVariablen(variablen), datenbank: this.pruefeDatenbank(datenbank) };
    if (istApp(seite) !== istApp(neu) && seite.versionen.length) throw new Hinweis('Aus einer laufenden App wird keine Webseite und umgekehrt. Lege dafür eine neue Seite an.');
    if (seite.quelle.art === 'upload' && (JSON.stringify(neu.bau) !== JSON.stringify(seite.bau) || !istApp(seite) || !seite.aktuell)) {
      Object.assign(seite, neu);
      this.speicher.sichern();
      return 'hochladen';
    }
    const nurNeustart = istApp(seite) && seite.aktuell && JSON.stringify(neu.bau) === JSON.stringify(seite.bau) && !(neu.datenbank !== seite.datenbank) && seite.bau.art !== 'node';
    Object.assign(seite, neu);
    this.speicher.sichern();
    if (nurNeustart || seite.quelle.art === 'upload') {
      if (seite.online) await this.neustart(id);
      return 'neu';
    }
    seite.neuBauen = true;
    return this.neuBauen(seite);
  }

  async neustart(id) {
    const seite = this.finde(id);
    if (!istApp(seite) || !seite.aktuell) throw new Hinweis('Hier gibt es nichts neu zu starten.');
    await this.mit(seite, 'startet neu', () => this.werk('starte', this.startauftrag(seite, seite.aktuell)));
    seite.fehler = null;
    this.speicher.sichern();
  }

  async adresse(id, sub) {
    const seite = this.finde(id);
    this.pruefeAdresse(sub, id);
    seite.sub = sub;
    await this.fertig();
  }

  umbenennen(id, name) {
    const neu = String(name ?? '').trim().slice(0, 80);
    if (!neu) throw new Hinweis('Gib einen Namen ein.');
    this.finde(id).name = neu;
    this.speicher.sichern();
  }

  schalten(id, online) {
    const seite = this.finde(id);
    return this.mit(seite, online ? 'startet' : 'stoppt', async () => {
      if (istApp(seite) && online && seite.aktuell) await this.werk('starte', this.startauftrag(seite, seite.aktuell));
      seite.online = online;
      await this.fertig();
      if (istApp(seite) && !online) await this.werk('stoppe', { seite: id });
    });
  }

  // "gesehen" bleibt unverändert: Erst eine neue Änderung auf GitHub löst die zurückgeholte Version ab.
  zurueckholen(id, version) {
    const seite = this.finde(id);
    if (!seite.versionen.some((v) => v.id === version)) throw new Hinweis('Diese Version gibt es nicht mehr.', 404);
    return this.mit(seite, 'wechselt die Version', async () => {
      if (istApp(seite) && seite.online) await this.werk('starte', this.startauftrag(seite, version));
      seite.aktuell = version;
      await this.fertig();
      if (istApp(seite)) await this.werk('stoppe', { seite: id, ausser: seite.online ? version : null });
    });
  }

  loeschen(id) {
    const seite = this.finde(id);
    return this.mit(seite, 'wird gelöscht', async () => {
      this.speicher.daten.seiten = this.alle.filter((s) => s !== seite);
      if (this.speicher.daten.startseite === id) this.speicher.daten.startseite = null;
      await this.fertig();
      fs.rmSync(path.join(this.www, 'versionen', id), { recursive: true, force: true });
      if (seite.bau?.art && seite.bau.art !== 'statisch') await this.werk('entferne', { seite: id });
    });
  }

  async startseite(id) {
    if (id) this.finde(id);
    this.speicher.daten.startseite = id || null;
    await this.fertig();
  }

  async protokoll(id, art) {
    const seite = this.finde(id);
    if (art === 'app') return seite.aktuell && istApp(seite) ? this.werk('ausgabe', { seite: id, version: seite.aktuell }) : '';
    const datei = path.join(this.arbeit, 'protokolle', `${id}.log`);
    return fs.existsSync(datei) ? fs.readFileSync(datei, 'utf8').slice(-100000) : '';
  }

  // Fragt bei GitHub nach, ob es Neues gibt.
  async nachsehen() {
    for (const { id, quelle } of [...this.alle]) {
      if (quelle.art !== 'github') continue;
      try {
        const stand = await github.neuesterStand(quelle.repo, this.speicher.daten.github.token);
        const seite = this.alle.find((s) => s.id === id);
        if (!seite || seite.gesehen === stand || this.laufend.has(id)) continue;
        await this.mit(seite, seite.bau?.art === 'statisch' ? 'wird aktualisiert' : 'wird gebaut', () => this.befuellen(seite));
      } catch (e) {
        const seite = this.alle.find((s) => s.id === id);
        if (seite) this.merkeFehler(seite, e);
      }
    }
    this.eingangAufraeumen();
  }

  eingangAufraeumen() {
    const eingang = path.join(this.www, 'eingang');
    for (const e of fs.readdirSync(eingang)) {
      const voll = path.join(eingang, e);
      try {
        if (Date.now() - fs.statSync(voll).mtimeMs > 6 * 3600 * 1000) fs.rmSync(voll, { recursive: true, force: true });
      } catch {}
    }
  }
}

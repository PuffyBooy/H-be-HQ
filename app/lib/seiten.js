import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hinweis } from './fehler.js';
import { findeStartordner, saeubere } from './dateien.js';
import * as github from './github.js';

const BEHALTEN = 6;
const RESERVIERT = new Set(['hq', 'www']);

export function alsAdresse(text) {
  return String(text ?? '').toLowerCase().trim()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/, '');
}

export class Seiten {
  constructor(speicher, www, domain) {
    this.speicher = speicher;
    this.www = www;
    this.domain = domain;
    this.schlange = Promise.resolve();
    for (const o of ['live', 'versionen', 'eingang']) fs.mkdirSync(path.join(www, o), { recursive: true });
    // Reste eines Absturzes entfernen
    const eingang = path.join(www, 'eingang');
    for (const e of fs.readdirSync(eingang)) fs.rmSync(path.join(eingang, e), { recursive: true, force: true });
    this.verweiseSetzen();
  }

  get alle() {
    return this.speicher.daten.seiten;
  }

  // Änderungen laufen nacheinander, damit sich zwei Klicks nie in die Quere kommen.
  nacheinander(arbeit) {
    const lauf = this.schlange.then(arbeit);
    this.schlange = lauf.catch(() => {});
    return lauf;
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
    return this.alle.some((s) => s.online && this.host(s) === host);
  }

  pruefeAdresse(sub, ausser) {
    if (!sub || sub !== alsAdresse(sub)) throw new Hinweis('Die Adresse darf nur Buchstaben, Zahlen und Bindestriche enthalten.');
    if (RESERVIERT.has(sub)) throw new Hinweis(`„${sub}“ ist für die Zentrale reserviert.`);
    if (this.alle.some((s) => s.sub === sub && s.id !== ausser)) throw new Hinweis('Diese Adresse ist schon vergeben.', 409);
  }

  // Bringt den Ordner live/ auf den Stand der Daten. Jeder Verweis wird in einem Schritt getauscht,
  // Besucher sehen also immer entweder die alte oder die neue Version.
  verweiseSetzen() {
    const live = path.join(this.www, 'live');
    const soll = new Map();
    for (const s of this.alle) {
      const v = s.versionen.find((x) => x.id === s.aktuell);
      if (!s.online || !v) continue;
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

  fertig() {
    this.speicher.sichern();
    this.verweiseSetzen();
  }

  // Übernimmt einen Ordner aus dem Eingang als neue Version und stellt sie online.
  uebernehmen(seite, eingang, { text, stand }) {
    saeubere(eingang);
    const ordner = findeStartordner(eingang);
    const id = crypto.randomBytes(6).toString('hex');
    const ziel = path.join(this.www, 'versionen', seite.id, id);
    fs.mkdirSync(path.dirname(ziel), { recursive: true });
    fs.renameSync(eingang, ziel);
    seite.versionen.unshift({ id, ordner, text, stand, zeit: new Date().toISOString() });
    seite.aktuell = id;
    seite.fehler = null;
    const weg = seite.versionen.splice(BEHALTEN);
    this.fertig();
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
        this.uebernehmen(seite, ordner, { text, stand });
      } finally {
        fs.rmSync(ordner, { recursive: true, force: true });
      }
    } else {
      const ordner = this.eingangsPfad(uploadId);
      try {
        this.uebernehmen(seite, ordner, { text: 'Vom Computer hochgeladen', stand: null });
      } finally {
        fs.rmSync(ordner, { recursive: true, force: true });
      }
    }
  }

  anlegen({ name, sub, repo, upload }) {
    return this.nacheinander(async () => {
      this.pruefeAdresse(sub);
      if (repo && !github.gueltigesRepo(repo)) throw new Hinweis('Wähle ein GitHub-Projekt aus.');
      if (!repo && !upload) throw new Hinweis('Wähle zuerst eine Seite aus.');
      const seite = {
        id: crypto.randomBytes(8).toString('hex'),
        name: String(name || sub).trim().slice(0, 80),
        sub,
        online: true,
        quelle: repo ? { art: 'github', repo } : { art: 'upload' },
        versionen: [],
        aktuell: null,
        gesehen: null,
        fehler: null,
      };
      this.alle.push(seite);
      try {
        await this.befuellen(seite, upload);
      } catch (e) {
        this.speicher.daten.seiten = this.alle.filter((s) => s !== seite);
        fs.rmSync(path.join(this.www, 'versionen', seite.id), { recursive: true, force: true });
        throw e;
      }
      return seite;
    });
  }

  aktualisieren(id, upload) {
    return this.nacheinander(async () => {
      const seite = this.finde(id);
      if (seite.quelle.art === 'github') {
        const stand = await github.neuesterStand(seite.quelle.repo, this.speicher.daten.github.token);
        const jetzt = seite.versionen.find((v) => v.id === seite.aktuell);
        if (jetzt?.stand === stand) {
          seite.fehler = null;
          this.speicher.sichern();
          return false;
        }
      }
      await this.befuellen(seite, upload);
      return true;
    });
  }

  adresse(id, sub) {
    return this.nacheinander(() => {
      const seite = this.finde(id);
      this.pruefeAdresse(sub, id);
      seite.sub = sub;
      this.fertig();
    });
  }

  umbenennen(id, name) {
    return this.nacheinander(() => {
      const neu = String(name ?? '').trim().slice(0, 80);
      if (!neu) throw new Hinweis('Gib einen Namen ein.');
      this.finde(id).name = neu;
      this.speicher.sichern();
    });
  }

  schalten(id, online) {
    return this.nacheinander(() => {
      this.finde(id).online = online;
      this.fertig();
    });
  }

  // "gesehen" bleibt unverändert: Erst eine neue Änderung auf GitHub löst die zurückgeholte Version ab.
  zurueckholen(id, version) {
    return this.nacheinander(() => {
      const seite = this.finde(id);
      if (!seite.versionen.some((v) => v.id === version)) throw new Hinweis('Diese Version gibt es nicht mehr.', 404);
      seite.aktuell = version;
      this.fertig();
    });
  }

  loeschen(id) {
    return this.nacheinander(() => {
      const seite = this.finde(id);
      this.speicher.daten.seiten = this.alle.filter((s) => s !== seite);
      if (this.speicher.daten.startseite === id) this.speicher.daten.startseite = null;
      this.fertig();
      fs.rmSync(path.join(this.www, 'versionen', id), { recursive: true, force: true });
    });
  }

  startseite(id) {
    return this.nacheinander(() => {
      if (id) this.finde(id);
      this.speicher.daten.startseite = id || null;
      this.fertig();
    });
  }

  // Fragt bei GitHub nach, ob es Neues gibt.
  async nachsehen() {
    for (const { id, quelle } of [...this.alle]) {
      if (quelle.art !== 'github') continue;
      try {
        const stand = await github.neuesterStand(quelle.repo, this.speicher.daten.github.token);
        await this.nacheinander(async () => {
          const seite = this.alle.find((s) => s.id === id);
          if (!seite || seite.gesehen === stand) return;
          await this.befuellen(seite);
        });
      } catch (e) {
        const seite = this.alle.find((s) => s.id === id);
        if (seite) {
          seite.fehler = e instanceof Hinweis ? e.message : 'Beim Aktualisieren ist etwas schiefgegangen.';
          this.speicher.sichern();
        }
        if (!(e instanceof Hinweis)) console.error(e);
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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { datenbankVariablen } from './bauplan.js';
import { Hinweis } from './fehler.js';
import { schluesselFuer, supabaseVariablen } from './supabase.js';

const TAG = 24 * 3600 * 1000;
const BEHALTEN = 14;
const VERBOTEN = new Set(['postgres', 'mysql', 'mariadb', 'root', 'sys', 'anon', 'authenticated', 'template0', 'template1', 'public', 'auth', 'storage', 'extensions']);
const zufall = (n) => crypto.randomBytes(n * 2).toString('base64').replace(/[^A-Za-z0-9]/g, '').slice(0, n);

export class Datenbanken {
  constructor({ speicher, werk, arbeit, domain, geaendert }) {
    Object.assign(this, { speicher, werk, arbeit, domain, geaendert });
    this.beschaeftigt = new Map();
  }

  get alle() {
    return this.speicher.daten.datenbanken;
  }

  finde(id) {
    const db = this.alle.find((d) => d.id === id);
    if (!db) throw new Hinweis('Diese Datenbank gibt es nicht mehr.', 404);
    return db;
  }

  host(db) {
    return `db-${db.name}.${this.domain}`;
  }

  // So, wie das Werk eine Datenbank braucht
  fuersWerk(db) {
    const s = db.supabase;
    return { art: db.art, name: db.name, passwort: db.passwort, supabase: s && {
      ...s, url: `https://${this.host(db)}`, seite: `https://${this.domain}`, erlaubt: `https://${this.domain},https://*.${this.domain}/**`,
    } };
  }

  zugang(db) {
    return db.supabase && { url: `https://${this.host(db)}`, anon: db.supabase.anon, service: db.supabase.service };
  }

  variablen(id) {
    const db = id && this.alle.find((d) => d.id === id && d.bereit);
    return db ? { ...datenbankVariablen(db), ...(db.supabase && supabaseVariablen(this.zugang(db))) } : {};
  }

  async mit(db, was, arbeit) {
    if (this.beschaeftigt.has(db.id)) throw new Hinweis('Mit dieser Datenbank passiert gerade schon etwas. Warte einen Moment.', 409);
    this.beschaeftigt.set(db.id, was);
    try {
      return await arbeit();
    } finally {
      this.beschaeftigt.delete(db.id);
    }
  }

  haupt(art) {
    const p = this.speicher.daten.hauptPasswoerter;
    p[art] ??= zufall(32);
    return p[art];
  }

  anlegen({ name, art, umzug }) {
    if (!['postgres', 'mariadb', 'supabase'].includes(art)) throw new Hinweis('Wähle eine Art von Datenbank aus.');
    if (!/^[a-z][a-z0-9]{1,29}$/.test(name ?? '')) throw new Hinweis('Der Name besteht aus 2 bis 30 Kleinbuchstaben und Zahlen und beginnt mit einem Buchstaben.');
    if (VERBOTEN.has(name)) throw new Hinweis('Dieser Name ist reserviert.');
    if (this.alle.some((d) => d.name === name)) throw new Hinweis('Eine Datenbank mit diesem Namen gibt es schon.', 409);
    const db = { id: crypto.randomBytes(8).toString('hex'), name, art: art === 'mariadb' ? art : 'postgres', passwort: zufall(28), bereit: false, fehler: null, angelegt: new Date().toISOString() };
    if (art === 'supabase') {
      const geheimnis = zufall(48);
      db.supabase = { geheimnis, passwort: zufall(28), anon: schluesselFuer('anon', geheimnis), service: schluesselFuer('service_role', geheimnis), anmeldung: true };
    }
    this.haupt(db.art);
    this.alle.push(db);
    this.speicher.sichern();
    this.mit(db, umzug ? 'zieht um' : 'wird angelegt', async () => {
      await this.werk('dbAnlegen', { db: this.fuersWerk(db), haupt: this.haupt(db.art) });
      if (umzug) await this.werk('dbUmziehen', { db: this.fuersWerk(db), umzug });
      db.bereit = true;
      this.speicher.sichern();
      await this.geaendert();
    }).catch((e) => {
      if (!(e instanceof Hinweis)) console.error(e);
      db.fehler = e instanceof Hinweis ? e.message : 'Beim Anlegen ist etwas schiefgegangen.';
      this.speicher.sichern();
    });
    return db;
  }

  async loeschen(id) {
    const db = this.finde(id);
    const app = this.speicher.daten.seiten.find((s) => s.datenbank === id);
    if (app) throw new Hinweis(`„${app.name}“ benutzt diese Datenbank noch. Trenne sie zuerst dort.`, 409);
    await this.mit(db, 'wird gelöscht', () => this.werk('dbLoeschen', { db: this.fuersWerk(db), haupt: this.haupt(db.art) }));
    this.speicher.daten.datenbanken = this.alle.filter((d) => d !== db);
    this.speicher.sichern();
    fs.rmSync(this.ordner(db), { recursive: true, force: true });
    await this.geaendert();
  }

  // Dürfen sich neue Benutzer selbst registrieren?
  async anmeldung(id, an) {
    const db = this.finde(id);
    if (!db.supabase) throw new Hinweis('Diese Datenbank hat keinen Login.');
    db.supabase.anmeldung = Boolean(an);
    this.speicher.sichern();
    await this.mit(db, 'wird umgestellt', () => this.werk('dbDienste', { db: this.fuersWerk(db) }));
  }

  // ---------- Sicherungen ----------

  ordner(db) {
    return path.join(this.arbeit, 'sicherungen', db.id);
  }

  sicherungen(db) {
    if (!fs.existsSync(this.ordner(db))) return [];
    return fs.readdirSync(this.ordner(db)).filter((n) => /^\d{4}-.*\.sql\.gz$/.test(n)).sort().reverse()
      .map((datei) => ({ datei, zeit: datei.replace(/^(.{10})T(..)-(..)-(..)Z.*/, '$1T$2:$3:$4Z'), groesse: fs.statSync(path.join(this.ordner(db), datei)).size }));
  }

  sicherungsDatei(id, datei) {
    const db = this.finde(id);
    if (!this.sicherungen(db).some((s) => s.datei === datei)) throw new Hinweis('Diese Sicherung gibt es nicht mehr.', 404);
    return path.join(this.ordner(db), datei);
  }

  async sichern(id) {
    const db = this.finde(id);
    const datei = `${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}Z.sql.gz`;
    await this.mit(db, 'wird gesichert', async () => {
      fs.mkdirSync(this.ordner(db), { recursive: true });
      await this.werk('dbSichern', { db: this.fuersWerk(db), datei: path.join('sicherungen', db.id, datei) });
    });
    for (const alt of this.sicherungen(db).slice(BEHALTEN)) fs.rmSync(path.join(this.ordner(db), alt.datei), { force: true });
  }

  einspielen(id, voll, eigene) {
    const db = this.finde(id);
    return this.mit(db, 'wird eingespielt', () => this.werk('dbEinspielen', { db: this.fuersWerk(db), datei: path.relative(this.arbeit, voll), haupt: this.haupt(db.art), eigene }));
  }

  async taeglich() {
    for (const db of this.alle) {
      if (!db.bereit || this.beschaeftigt.has(db.id)) continue;
      const letzte = this.sicherungen(db)[0];
      if (letzte && Date.now() - new Date(letzte.zeit) < TAG) continue;
      await this.sichern(db.id).catch((e) => console.error('Sicherung', db.name, e.message));
    }
  }

  zeigen(db) {
    let schritt = this.beschaeftigt.get(db.id) ?? null;
    if (schritt === 'zieht um') {
      try {
        schritt = fs.readFileSync(path.join(this.arbeit, 'protokolle', `umzug-${db.name}`), 'utf8') || schritt;
      } catch {}
    }
    const hosts = { postgres: ['postgres', 5432], mariadb: ['mariadb', 3306] }[db.art];
    return {
      id: db.id, name: db.name, art: db.supabase ? 'supabase' : db.art, bereit: db.bereit, fehler: db.fehler, schritt, angelegt: db.angelegt,
      apps: this.speicher.daten.seiten.filter((s) => s.datenbank === db.id).map((s) => ({ id: s.id, name: s.name })),
      letzteSicherung: this.sicherungen(db)[0]?.zeit ?? null,
      zugang: { host: hosts[0], port: hosts[1], name: db.name, benutzer: db.name, passwort: db.passwort },
      supabase: db.supabase ? { ...this.zugang(db), anmeldung: db.supabase.anmeldung } : null,
    };
  }
}

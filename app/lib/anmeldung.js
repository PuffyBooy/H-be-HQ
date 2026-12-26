import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { neuesGeheimnis, pruefeCode } from './code.js';
import { Hinweis } from './fehler.js';

const scrypt = promisify(crypto.scrypt);
const SITZUNG = 30 * 24 * 3600 * 1000;
const SPERRE = 15 * 60 * 1000;
const VERSUCHE = 10;
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const gleich = (a, b) => crypto.timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));

const codeDatei = (ordner) => path.join(ordner, 'startcode');

// Der Startcode steckt im Link, den das Installationsskript ausgibt. Er gilt einmal
// und dient auch dazu, ein vergessenes Passwort neu zu setzen.
export function neuerStartcode(ordner) {
  const code = crypto.randomBytes(18).toString('base64url');
  fs.writeFileSync(codeDatei(ordner), code, { mode: 0o600 });
  return code;
}

export class Anmeldung {
  constructor(speicher, ordner) {
    this.speicher = speicher;
    this.ordner = ordner;
    this.fehlversuche = new Map();
  }

  get eingerichtet() {
    return Boolean(this.speicher.daten.passwort);
  }

  bremse(ip) {
    const jetzt = Date.now();
    for (const [k, v] of this.fehlversuche) if (v.bis < jetzt) this.fehlversuche.delete(k);
    if ((this.fehlversuche.get(ip)?.zahl ?? 0) >= VERSUCHE) {
      throw new Hinweis('Zu viele Versuche. Bitte warte eine Viertelstunde.', 429);
    }
  }

  fehlversuch(ip) {
    const v = this.fehlversuche.get(ip) ?? { zahl: 0, bis: Date.now() + SPERRE };
    v.zahl++;
    this.fehlversuche.set(ip, v);
  }

  async start(code, passwort, ip) {
    this.bremse(ip);
    let erwartet = '';
    try {
      erwartet = fs.readFileSync(codeDatei(this.ordner), 'utf8').trim();
    } catch {}
    if (!erwartet || typeof code !== 'string' || !gleich(code, erwartet)) {
      this.fehlversuch(ip);
      throw new Hinweis('Dieser Link gilt nicht mehr. Erstelle auf dem Server mit ./passwort-vergessen.sh einen neuen.', 403);
    }
    await this.setzePasswort(passwort);
    // Wer am Server einen neuen Link erzeugt, hat vielleicht auch das Handy verloren.
    this.speicher.daten.code = null;
    fs.rmSync(codeDatei(this.ordner), { force: true });
    return this.neueSitzung(ip);
  }

  get mitCode() {
    return Boolean(this.speicher.daten.code?.aktiv);
  }

  async anmelden(passwort, code, ip) {
    await this.pruefePasswort(passwort, ip);
    if (this.mitCode) {
      if (!code) return null;
      this.pruefeEinmalcode(code, ip);
    }
    return this.neueSitzung(ip);
  }

  pruefeEinmalcode(code, ip) {
    this.bremse(`code ${ip}`);
    const c = this.speicher.daten.code;
    const schritt = c && pruefeCode(c.geheimnis, code, c.zuletzt);
    if (!schritt) {
      this.fehlversuch(`code ${ip}`);
      throw new Hinweis('Der Code stimmt nicht. Nimm den, der gerade am Handy steht.', 403);
    }
    this.fehlversuche.delete(`code ${ip}`);
    c.zuletzt = schritt;
    this.speicher.sichern();
  }

  codeVorbereiten() {
    if (this.mitCode) throw new Hinweis('Der Code vom Handy ist schon eingeschaltet.');
    this.speicher.daten.code = { geheimnis: neuesGeheimnis(), aktiv: false, zuletzt: 0 };
    this.speicher.sichern();
    return this.speicher.daten.code.geheimnis;
  }

  codeEinschalten(code, ip) {
    this.pruefeEinmalcode(code, ip);
    this.speicher.daten.code.aktiv = true;
    this.speicher.daten.sitzungen = {};
    return this.neueSitzung(ip);
  }

  async codeAusschalten(passwort, code, ip) {
    await this.pruefePasswort(passwort, ip);
    this.pruefeEinmalcode(code, ip);
    this.speicher.daten.code = null;
    this.speicher.sichern();
  }

  async setzePasswort(passwort) {
    if (typeof passwort !== 'string' || passwort.length < 10) {
      throw new Hinweis('Das Passwort braucht mindestens 10 Zeichen.');
    }
    const salz = crypto.randomBytes(16).toString('hex');
    const wert = (await scrypt(passwort, salz, 64)).toString('hex');
    this.speicher.daten.passwort = { salz, wert };
    this.speicher.daten.sitzungen = {};
    this.speicher.sichern();
  }

  async pruefePasswort(passwort, ip) {
    this.bremse(ip);
    // Vor dem Rechnen zählen, damit gleichzeitige Versuche die Sperre nicht umgehen.
    this.fehlversuch(ip);
    const p = this.speicher.daten.passwort;
    const wert = p && typeof passwort === 'string' ? (await scrypt(passwort, p.salz, 64)).toString('hex') : '';
    if (!p || !gleich(wert, p.wert)) throw new Hinweis('Das Passwort stimmt nicht.', 403);
    this.fehlversuche.delete(ip);
  }

  neueSitzung(ip) {
    const schluessel = crypto.randomBytes(32).toString('base64url');
    const s = this.speicher.daten.sitzungen;
    for (const k of Object.keys(s)) if (s[k] < Date.now()) delete s[k];
    const a = this.speicher.daten.anmeldungen;
    a.unshift({ zeit: new Date().toISOString(), ip });
    a.splice(10);
    s[hash(schluessel)] = Date.now() + SITZUNG;
    this.speicher.sichern();
    return schluessel;
  }

  gueltig(schluessel) {
    return Boolean(schluessel) && (this.speicher.daten.sitzungen[hash(schluessel)] ?? 0) > Date.now();
  }

  abmelden(schluessel) {
    if (!schluessel) return;
    delete this.speicher.daten.sitzungen[hash(schluessel)];
    this.speicher.sichern();
  }
}

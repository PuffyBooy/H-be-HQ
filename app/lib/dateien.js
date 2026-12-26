import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Hinweis } from './fehler.js';

export const GRENZE = 500 * 1024 * 1024;
const MAX_DATEIEN = 10000;
const MUELL = new Set(['__MACOSX', '.DS_Store', '.git', 'Thumbs.db', 'node_modules']);

// Liefert die Teile eines Pfads, null für Unwichtiges, und wirft bei Pfaden, die ausbrechen wollen.
export function sichererPfad(roh) {
  const teile = String(roh).split(/[\\/]+/).filter((t) => t && t !== '.');
  if (!teile.length || teile.some((t) => t === '..' || t.includes('\0') || /^[a-z]:$/i.test(t))) {
    throw new Hinweis(`Diese Datei hat einen ungültigen Namen: ${roh}`);
  }
  return teile.some((t) => MUELL.has(t)) ? null : teile;
}

export function entpacke(zip, ziel) {
  const kaputt = () => new Hinweis('Diese ZIP-Datei lässt sich nicht lesen.');
  let ende = zip.length - 22;
  while (ende >= 0 && zip.readUInt32LE(ende) !== 0x06054b50) ende--;
  if (ende < 0) throw kaputt();
  const anzahl = zip.readUInt16LE(ende + 10);
  let p = zip.readUInt32LE(ende + 16);
  if (anzahl > MAX_DATEIEN) throw new Hinweis('Die ZIP-Datei enthält zu viele Dateien.');
  let rest = GRENZE;
  try {
    for (let i = 0; i < anzahl; i++) {
      if (zip.readUInt32LE(p) !== 0x02014b50) throw kaputt();
      const flags = zip.readUInt16LE(p + 8);
      const methode = zip.readUInt16LE(p + 10);
      const gepackt = zip.readUInt32LE(p + 20);
      const nameLaenge = zip.readUInt16LE(p + 28);
      const start = zip.readUInt32LE(p + 42);
      const name = zip.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLaenge);
      p += 46 + nameLaenge + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
      if (/[\\/]$/.test(name)) continue;
      const teile = sichererPfad(name);
      if (!teile) continue;
      if (flags & 1) throw new Hinweis('Die ZIP-Datei ist mit einem Passwort geschützt.');
      const ab = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
      const roh = zip.subarray(ab, ab + gepackt);
      let inhalt;
      if (methode === 0) inhalt = roh;
      else if (methode === 8) inhalt = zlib.inflateRawSync(roh, { maxOutputLength: Math.max(rest, 1) });
      else throw kaputt();
      rest -= inhalt.length;
      if (rest < 0) throw new Hinweis('Der Inhalt der ZIP-Datei ist zu groß.');
      const datei = path.join(ziel, ...teile);
      fs.mkdirSync(path.dirname(datei), { recursive: true });
      fs.writeFileSync(datei, inhalt);
    }
  } catch (e) {
    throw e instanceof Hinweis ? e : kaputt();
  }
}

// Verknüpfungen könnten auf fremde Dateien am Server zeigen, .git gehört nicht ins Netz.
export function saeubere(ordner) {
  for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
    const voll = path.join(ordner, e.name);
    if (e.isSymbolicLink() || MUELL.has(e.name)) fs.rmSync(voll, { recursive: true, force: true });
    else if (e.isDirectory()) saeubere(voll);
  }
}

const liste = (o) => fs.readdirSync(o, { withFileTypes: true });
const hatIndex = (o) => fs.existsSync(path.join(o, 'index.html'));

// Findet den Ordner mit der Startseite und gibt ihn relativ zu "ordner" zurück.
// Mit "nurSchauen" bleibt der Ordner dabei unverändert.
export function findeStartordner(ordner, nurSchauen = false) {
  const netlify = path.join(ordner, 'netlify.toml');
  if (fs.existsSync(netlify)) {
    const wunsch = /^\s*publish\s*=\s*["']([^"']+)["']/m.exec(fs.readFileSync(netlify, 'utf8'))?.[1];
    if (wunsch && !wunsch.split(/[\\/]/).includes('..')) {
      const rel = path.normalize(wunsch).replace(/^\/+/, '') || '.';
      if (hatIndex(path.join(ordner, rel))) return rel;
    }
  }

  const muss_gebaut_werden = () => {
    try {
      return Boolean(JSON.parse(fs.readFileSync(path.join(ordner, 'package.json'), 'utf8')).scripts?.build);
    } catch {
      return false;
    }
  };
  const gebaut = muss_gebaut_werden();
  if (gebaut) {
    for (const o of ['dist', 'build', 'out']) if (hatIndex(path.join(ordner, o))) return o;
  }
  const bauHinweis = () => new Hinweis('Dieses Projekt muss erst gebaut werden (zum Beispiel React oder Vite). Wähle beim Bauplan „Webseite, die erst gebaut wird“.');

  if (hatIndex(ordner)) {
    if (gebaut && /src=["']\/?src\//.test(fs.readFileSync(path.join(ordner, 'index.html'), 'utf8'))) throw bauHinweis();
    return '.';
  }

  const html = liste(ordner).filter((e) => e.isFile() && /\.html?$/i.test(e.name)).map((e) => e.name);
  const start = html.find((n) => /^index\.html?$/i.test(n)) ?? (html.length === 1 ? html[0] : null);
  if (start) {
    if (!nurSchauen) fs.copyFileSync(path.join(ordner, start), path.join(ordner, 'index.html'));
    return '.';
  }

  for (const o of ['public', 'dist', 'docs', 'build', 'site', 'www', 'htdocs', 'html']) {
    if (hatIndex(path.join(ordner, o))) return o;
  }
  // Ein einziger Unterordner, wie er beim Einpacken als ZIP oft entsteht
  const unter = liste(ordner).filter((e) => e.isDirectory() && !e.name.startsWith('.'));
  if (!html.length && unter.length === 1) return path.join(unter[0].name, findeStartordner(path.join(ordner, unter[0].name), nurSchauen));

  if (gebaut) throw bauHinweis();
  throw new Hinweis(html.length
    ? 'Es gibt mehrere HTML-Dateien, aber keine Startseite. Nenne die Startseite index.html.'
    : 'Es wurde keine HTML-Datei gefunden. Die Startseite muss index.html heißen.');
}

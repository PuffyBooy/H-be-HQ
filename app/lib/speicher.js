import fs from 'node:fs';
import path from 'node:path';

const LEER = { passwort: null, code: null, sitzungen: {}, anmeldungen: [], github: { name: '', token: '' }, startseite: null, seiten: [], datenbanken: [], hauptPasswoerter: {} };

// Der gesamte Zustand liegt in einer JSON-Datei. Für ein paar hundert Seiten reicht das leicht.
export class Speicher {
  constructor(ordner) {
    this.datei = path.join(ordner, 'zustand.json');
    fs.mkdirSync(ordner, { recursive: true });
    this.daten = structuredClone(LEER);
    if (fs.existsSync(this.datei)) Object.assign(this.daten, JSON.parse(fs.readFileSync(this.datei, 'utf8')));
  }

  sichern() {
    const neu = this.datei + '.neu';
    fs.writeFileSync(neu, JSON.stringify(this.daten, null, 2), { mode: 0o600 });
    fs.renameSync(neu, this.datei);
  }
}

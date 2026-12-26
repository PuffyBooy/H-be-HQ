// Verbindung von der Zentrale zum Werk.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Hinweis } from './fehler.js';

export function werkVerbindung(adresse, arbeit) {
  const [host, port] = adresse.split(':');
  return (aktion, daten = {}) => new Promise((ok, nein) => {
    let schluessel;
    try {
      schluessel = fs.readFileSync(path.join(arbeit, 'schluessel'), 'utf8');
    } catch {
      return nein(new Hinweis('Das Werk startet gerade noch. Versuche es in einer Minute wieder.', 503));
    }
    // http statt fetch, weil ein Bau länger dauern darf als dessen Zeitlimit.
    const req = http.request({ host, port, path: `/${aktion}`, method: 'POST', headers: { 'x-schluessel': schluessel } }, (res) => {
      const teile = [];
      res.on('data', (t) => teile.push(t));
      res.on('error', nein);
      res.on('end', () => {
        let wert;
        try {
          wert = JSON.parse(Buffer.concat(teile).toString());
        } catch {
          return nein(new Error('Unlesbare Antwort vom Werk'));
        }
        if (res.statusCode === 200) return ok(wert);
        nein(wert?.fehler && res.statusCode === 422 ? new Hinweis(wert.fehler) : new Error(`Werk: ${aktion} ${res.statusCode}`));
      });
    });
    req.on('error', () => nein(new Hinweis('Das Werk antwortet nicht. Versuche es in einer Minute wieder.', 503)));
    req.end(JSON.stringify(daten));
  });
}

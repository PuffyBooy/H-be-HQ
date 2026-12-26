// Sagt Caddy, welche Adressen zu Apps und Datenbank-Schnittstellen gehören.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export class Caddy {
  constructor({ www, caddyfile, socket }) {
    this.datei = path.join(www, 'caddy', 'apps.caddy');
    this.caddyfile = caddyfile;
    this.socket = socket;
    fs.mkdirSync(path.dirname(this.datei), { recursive: true });
  }

  setze(apps, schnittstellen) {
    const text = [
      ...apps.map(({ hosts, name, ziel }) => `@app_${name} host ${hosts.join(' ')}\nhandle @app_${name} {\n\treverse_proxy ${ziel}\n}\n`),
      ...schnittstellen.map(({ host, name }) => `@db_${name} host ${host}\nhandle @db_${name} {\n\timport supabase ${name}\n}\n`),
    ].join('');
    const alt = fs.existsSync(this.datei) ? fs.readFileSync(this.datei, 'utf8') : '';
    if (alt === text) return Promise.resolve();
    fs.writeFileSync(this.datei, text);
    return this.laden();
  }

  laden() {
    if (!this.socket) return Promise.resolve();
    return new Promise((ok, nein) => {
      const req = http.request({ socketPath: this.socket, path: '/load', method: 'POST', headers: { 'content-type': 'text/caddyfile', host: '127.0.0.1' } }, (res) => {
        let text = '';
        res.on('data', (t) => { text += t; });
        res.on('end', () => (res.statusCode === 200 ? ok() : nein(new Error(`Caddy: ${text}`))));
      });
      req.on('error', nein);
      req.end(fs.readFileSync(this.caddyfile));
    });
  }
}

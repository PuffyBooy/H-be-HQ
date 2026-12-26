// Schaut in ein Projekt und schlägt vor, wie es gebaut und gestartet wird.
import fs from 'node:fs';
import path from 'node:path';
import { Hinweis } from './fehler.js';
import { findeStartordner } from './dateien.js';

export const ARTEN = {
  statisch: 'Fertige Webseite',
  gebaut: 'Webseite, die erst gebaut wird',
  node: 'Node.js-App',
  php: 'PHP-App',
  python: 'Python-App',
  docker: 'Eigenes Dockerfile',
};
export const VERSIONEN = {
  gebaut: ['24', '22', '20', '18'],
  node: ['24', '22', '20', '18'],
  php: ['8.4', '8.3', '8.2', '7.4'],
  python: ['3.13', '3.12', '3.11', '3.10'],
};
const STANDARD_PORT = { node: 3000, python: 8000, php: 80, docker: 3000 };

const lies = (ordner, datei) => {
  try {
    return fs.readFileSync(path.join(ordner, datei), 'utf8');
  } catch {
    return '';
  }
};
const gibt = (ordner, datei) => fs.existsSync(path.join(ordner, datei));

// Beim Hochladen steckt oft alles in einem einzigen Unterordner.
export function wurzel(ordner) {
  const inhalt = fs.readdirSync(ordner, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
  return inhalt.length === 1 && inhalt[0].isDirectory() ? wurzel(path.join(ordner, inhalt[0].name)) : ordner;
}

function phpDateien(ordner, tiefe = 2) {
  const alle = [];
  for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'vendor') continue;
    if (e.isDirectory() && tiefe) alle.push(...phpDateien(path.join(ordner, e.name), tiefe - 1));
    else if (/\.php$/i.test(e.name)) alle.push(path.join(ordner, e.name));
  }
  return alle.slice(0, 200);
}

function paketbefehle(ordner) {
  if (gibt(ordner, 'pnpm-lock.yaml')) return ['pnpm install --frozen-lockfile', 'pnpm'];
  if (gibt(ordner, 'yarn.lock')) return ['yarn install --frozen-lockfile', 'yarn'];
  return [gibt(ordner, 'package-lock.json') ? 'npm ci' : 'npm install', 'npm'];
}

function datenbankAus(text) {
  if (/postgres|psycopg|asyncpg|pgsql|\bpg\b|pg_connect/i.test(text)) return 'postgres';
  if (/mysql|mariadb/i.test(text)) return 'mariadb';
  return null;
}

// Namen aus .env.example, die der Vater noch ausfüllen muss. Zugangsdaten zur Datenbank setzt die Zentrale.
function variablen(ordner) {
  const text = ['.env.example', '.env.sample', '.env.dist'].map((d) => lies(ordner, d)).find(Boolean) ?? '';
  const gefunden = {};
  for (const zeile of text.split(/\r?\n/)) {
    const t = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i.exec(zeile);
    if (t && !istDatenbankVariable(t[1]) && !['PORT', 'HOST', 'NODE_ENV'].includes(t[1])) gefunden[t[1]] = t[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return { gefunden, text };
}

const leer = { installieren: '', bauen: '', start: '', ordner: '', version: '', port: null, behalten: [], speicher: 512 };

export function erkenne(eingang) {
  const ordner = wurzel(eingang);
  const { gefunden, text: beispiel } = variablen(ordner);
  const plan = (art, rest, spuren = '') => ({
    bau: { ...leer, art, port: STANDARD_PORT[art] ?? null, version: VERSIONEN[art]?.[0] ?? '', ...rest },
    datenbank: art === 'statisch' || art === 'gebaut' ? null : datenbankAus(spuren + '\n' + beispiel),
    variablen: art === 'statisch' ? {} : gefunden,
  });

  if (gibt(ordner, 'Dockerfile')) {
    const d = lies(ordner, 'Dockerfile');
    const alles = ['package.json', 'requirements.txt', 'composer.json', 'docker-compose.yml', 'compose.yml'].map((x) => lies(ordner, x)).join('\n');
    return plan('docker', { port: Number([...d.matchAll(/^\s*EXPOSE\s+(\d+)/gim)].at(-1)?.[1]) || 3000 }, d + alles);
  }

  const php = phpDateien(ordner);
  const composer = lies(ordner, 'composer.json');
  if (gibt(ordner, 'index.php') || gibt(ordner, 'public/index.php') || (php.length && !gibt(ordner, 'package.json'))) {
    return plan('php', {
      ordner: !gibt(ordner, 'index.php') && gibt(ordner, 'public/index.php') ? 'public' : '',
      installieren: composer ? 'composer install --no-dev --optimize-autoloader --no-interaction' : '',
      behalten: ['uploads', 'upload', 'storage'].filter((o) => gibt(ordner, o)),
    }, composer + php.map((d) => fs.readFileSync(d, 'utf8')).join('\n'));
  }

  if (gibt(ordner, 'package.json')) {
    let paket = {};
    try {
      paket = JSON.parse(lies(ordner, 'package.json'));
    } catch {
      throw new Hinweis('Die Datei package.json ist fehlerhaft.');
    }
    const teile = { ...paket.dependencies, ...paket.devDependencies };
    const [installieren, werkzeug] = paketbefehle(ordner);
    const bauen = paket.scripts?.build ? `${werkzeug} run build` : '';
    const wunsch = /\d+/.exec(paket.engines?.node ?? lies(ordner, '.nvmrc'))?.[0];
    const version = VERSIONEN.node.includes(wunsch) ? wunsch : VERSIONEN.node[0];
    const serverseitig = ['next', 'nuxt', 'express', 'fastify', 'koa', '@nestjs/core', 'hono', 'socket.io', '@remix-run/node', '@sveltejs/adapter-node'].some((t) => teile[t]);
    const baukasten = Object.entries({ 'react-scripts': 'build', '@angular/cli': 'dist', gatsby: 'public', '@11ty/eleventy': '_site', vite: 'dist', astro: 'dist', parcel: 'dist', '@vue/cli-service': 'dist' }).find(([t]) => teile[t]);
    if (bauen && !serverseitig && (baukasten || !paket.scripts?.start)) {
      return plan('gebaut', { installieren, bauen, version, ordner: baukasten?.[1] ?? 'dist' });
    }
    const haupt = ['server.js', 'index.js', 'app.js'].find((d) => gibt(ordner, d)) ?? paket.main;
    if (paket.scripts?.start || (serverseitig && haupt)) {
      return plan('node', {
        installieren, bauen, version,
        start: teile.next ? 'npx next start -H 0.0.0.0' : paket.scripts?.start ? `${werkzeug} start` : `node ${haupt}`,
        behalten: ['uploads', 'data'].filter((o) => gibt(ordner, o)),
      }, Object.keys(teile).join('\n') + lies(ordner, 'prisma/schema.prisma'));
    }
  }

  const py = ['app.py', 'main.py', 'server.py', 'wsgi.py'].find((d) => gibt(ordner, d));
  if (gibt(ordner, 'requirements.txt') || gibt(ordner, 'manage.py') || py) {
    const braucht = lies(ordner, 'requirements.txt').toLowerCase();
    const modul = py?.replace('.py', '');
    const django = gibt(ordner, 'manage.py') && fs.readdirSync(ordner).find((o) => gibt(ordner, `${o}/wsgi.py`));
    const start = /^web:\s*(.+)$/m.exec(lies(ordner, 'Procfile'))?.[1].trim()
      ?? (django ? `python manage.py migrate --noinput && gunicorn ${django}.wsgi -b 0.0.0.0:$PORT`
        : braucht.includes('fastapi') ? `uvicorn ${modul}:app --host 0.0.0.0 --port $PORT`
        : braucht.includes('streamlit') ? `streamlit run ${py} --server.address 0.0.0.0 --server.port $PORT`
        : braucht.includes('flask') ? `gunicorn ${modul}:app -b 0.0.0.0:$PORT`
        : `python ${py ?? 'main.py'}`);
    const extra = [start.includes('gunicorn') && 'gunicorn', start.startsWith('uvicorn') && 'uvicorn'].filter((x) => x && !braucht.includes(x));
    const installieren = [braucht && 'pip install --no-cache-dir -r requirements.txt', extra.length && `pip install --no-cache-dir ${extra.join(' ')}`].filter(Boolean).join(' && ');
    return plan('python', { installieren, start }, braucht + lies(ordner, `${django}/settings.py`));
  }

  findeStartordner(ordner, true);
  return plan('statisch', {});
}

const zeile = (wert, was, max = 500) => {
  const t = String(wert ?? '').trim();
  if (/[\r\n\0]/.test(t) || t.length > max) throw new Hinweis(`Bitte schreibe „${was}“ in eine Zeile.`);
  return t;
};

// Prüft einen Bauplan aus der Oberfläche und bringt ihn in eine feste Form.
export function gueltigerBau(k) {
  if (!k || !Object.hasOwn(ARTEN, k.art)) throw new Hinweis('Wähle aus, was für ein Projekt das ist.');
  const { art } = k;
  if (art === 'statisch') return { ...leer, art };
  const pfad = (p) => {
    const t = zeile(p, 'Ordner', 200).replace(/^\.\//, '').replace(/\/+$/, '');
    if (t && !/^\/?[\w@.-]+(\/[\w@.-]+)*$/.test(t) || t.split('/').includes('..')) throw new Hinweis(`„${t}“ ist kein gültiger Ordner.`);
    return t;
  };
  const bau = {
    art,
    version: VERSIONEN[art] ? String(k.version) : '',
    installieren: zeile(k.installieren, 'Installieren'),
    bauen: zeile(k.bauen, 'Bauen'),
    start: zeile(k.start, 'Starten'),
    ordner: pfad(k.ordner),
    port: art === 'gebaut' ? null : art === 'php' ? 80 : Number(k.port),
    behalten: (Array.isArray(k.behalten) ? k.behalten : []).map(pfad).filter(Boolean).slice(0, 10),
    speicher: [256, 512, 1024, 2048].includes(Number(k.speicher)) ? Number(k.speicher) : 512,
  };
  if (VERSIONEN[art] && !VERSIONEN[art].includes(bau.version)) throw new Hinweis('Diese Version gibt es nicht.');
  if (art !== 'gebaut' && !(Number.isInteger(bau.port) && bau.port > 0 && bau.port < 65536)) throw new Hinweis('Der Port ist eine Zahl zwischen 1 und 65535.');
  if (['node', 'python'].includes(art) && !bau.start) throw new Hinweis('Gib an, mit welchem Befehl die App startet.');
  if (art === 'gebaut' && !bau.ordner) throw new Hinweis('Gib an, in welchem Ordner die fertige Webseite landet.');
  if (art === 'docker' && bau.behalten.some((o) => !o.startsWith('/'))) throw new Hinweis('Bei einem eigenen Dockerfile beginnen Ordner, die erhalten bleiben, mit einem Schrägstrich.');
  return bau;
}

const heim = { node: '/app', gebaut: '/app', python: '/app', php: '/var/www/html' };
export const behalteneOrdner = (bau) => bau.behalten.map((o) => (o.startsWith('/') ? o : `${heim[bau.art]}/${o}`));

// Schreibt die Bauanleitung für Docker. Bei einem eigenen Dockerfile gibt es nichts zu schreiben.
export function dockerfile(bau) {
  const { art, version, installieren, bauen, start, port } = bau;
  const lauf = (b) => (b ? [`RUN ${b}`] : []);
  const ordner = (wer) => behalteneOrdner(bau).flatMap((o) => [`RUN mkdir -p ${o} && chown -R ${wer} ${o}`]);
  const paketmanager = /\b(pnpm|yarn)\b/.test(installieren + bauen + start) ? ['RUN corepack enable', 'ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0'] : [];
  const zeilen = {
    gebaut: () => [`FROM node:${version}`, ...paketmanager, 'WORKDIR /app', 'COPY . .', ...lauf(installieren), ...lauf(bauen)],
    node: () => [`FROM node:${version}`, ...paketmanager, 'WORKDIR /app', 'RUN chown node:node /app', ...ordner('node:node'), 'USER node', 'COPY --chown=node:node . .',
      ...lauf(installieren), ...lauf(bauen), `ENV NODE_ENV=production HOST=0.0.0.0 PORT=${port}`, `CMD ${JSON.stringify(['sh', '-c', start])}`],
    python: () => [`FROM python:${version}`, 'WORKDIR /app', 'RUN useradd -m app && chown app /app', ...ordner('app'), 'COPY --chown=app . .', ...lauf(installieren), ...lauf(bauen),
      'USER app', `ENV PYTHONUNBUFFERED=1 PORT=${port}`, `CMD ${JSON.stringify(['sh', '-c', start])}`],
    php: () => [`FROM php:${version}-apache`, 'COPY --from=mlocati/php-extension-installer:2 /usr/bin/install-php-extensions /usr/local/bin/',
      `RUN install-php-extensions pdo_mysql mysqli pdo_pgsql pgsql gd intl zip${installieren.startsWith('composer') ? ' @composer' : ''}`,
      'RUN a2enmod rewrite headers && mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini"',
      "RUN printf 'upload_max_filesize=64M\\npost_max_size=64M\\n' > /usr/local/etc/php/conf.d/hq.ini",
      ...(bau.ordner ? [`RUN sed -ri 's#/var/www/html#/var/www/html/${bau.ordner}#' /etc/apache2/sites-available/000-default.conf`] : []),
      'COPY . .', ...lauf(installieren), ...lauf(bauen), ...ordner('www-data:www-data')],
  }[art];
  return zeilen ? zeilen().join('\n') + '\n' : null;
}

const DB_NAMEN = /^(DATABASE_URL|DB_(CONNECTION|HOST|PORT|NAME|DATABASE|USER|USERNAME|PASS|PASSWORD)|MYSQL_(HOST|PORT|DATABASE|USER|PASSWORD)|PG(HOST|PORT|DATABASE|USER|PASSWORD)|POSTGRES_(HOST|PORT|DB|USER|PASSWORD))$/;
export const istDatenbankVariable = (n) => DB_NAMEN.test(n);

// Zugangsdaten unter allen Namen, die in der Praxis üblich sind.
export function datenbankVariablen({ art, name, passwort }) {
  const pg = art === 'postgres';
  const host = art, port = pg ? '5432' : '3306';
  return {
    DATABASE_URL: `${pg ? 'postgresql' : 'mysql'}://${name}:${passwort}@${host}:${port}/${name}`,
    DB_CONNECTION: pg ? 'pgsql' : 'mysql', DB_HOST: host, DB_PORT: port, DB_NAME: name, DB_DATABASE: name, DB_USER: name, DB_USERNAME: name, DB_PASS: passwort, DB_PASSWORD: passwort,
    ...(pg ? { PGHOST: host, PGPORT: port, PGDATABASE: name, PGUSER: name, PGPASSWORD: passwort, POSTGRES_HOST: host, POSTGRES_PORT: port, POSTGRES_DB: name, POSTGRES_USER: name, POSTGRES_PASSWORD: passwort }
      : { MYSQL_HOST: host, MYSQL_PORT: port, MYSQL_DATABASE: name, MYSQL_USER: name, MYSQL_PASSWORD: passwort }),
  };
}

export function gueltigeVariablen(k) {
  const v = {};
  for (const [name, wert] of Object.entries(k ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new Hinweis(`„${name}“ ist kein gültiger Name für eine Einstellung.`);
    if (/[\r\n\0]/.test(String(wert))) throw new Hinweis(`Der Wert von ${name} darf nur eine Zeile lang sein.`);
    v[name] = String(wert);
  }
  return v;
}

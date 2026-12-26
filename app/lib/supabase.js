// Hilfen rund um Supabase: eigene Schlüssel ausstellen und alte Adressen in Projekten ersetzen.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const b64 = (x) => Buffer.from(x).toString('base64url');

export function schluesselFuer(rolle, geheimnis) {
  const jetzt = Math.floor(Date.now() / 1000);
  const text = `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64(JSON.stringify({ role: rolle, iss: 'supabase', iat: jetzt, exp: jetzt + 10 * 365 * 86400 }))}`;
  return `${text}.${crypto.createHmac('sha256', geheimnis).update(text).digest('base64url')}`;
}

const TEXT = /\.(html?|js|mjs|cjs|jsx|ts|tsx|vue|svelte|astro|json|py|php|toml|ya?ml)$|^\.env[\w.]*$/i;
const ADRESSE = /https:\/\/[a-z0-9]{20}\.supabase\.co/g;
const JWT = /eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g;

function* textdateien(ordner) {
  for (const e of fs.readdirSync(ordner, { withFileTypes: true })) {
    const voll = path.join(ordner, e.name);
    if (e.isDirectory() && e.name !== 'node_modules' && e.name !== 'vendor') yield* textdateien(voll);
    else if (e.isFile() && TEXT.test(e.name) && fs.statSync(voll).size < 5e6) yield voll;
  }
}

// Schaut nach, ob ein Projekt Supabase benutzt und welche Teile davon hier fehlen.
export function supabaseSpuren(ordner) {
  let nutzt = false, echtzeit = false, funktionen = false;
  for (const d of textdateien(ordner)) {
    const t = fs.readFileSync(d, 'utf8');
    if (!/supabase/i.test(t)) continue;
    nutzt ||= /[a-z0-9]{20}\.supabase\.co|supabase-js|createClient\s*\(|SUPABASE_URL/.test(t);
    echtzeit ||= /\.channel\s*\(/.test(t);
    funktionen ||= /\.functions\s*\.\s*invoke/.test(t);
  }
  return nutzt ? { echtzeit, funktionen } : null;
}

// Tauscht Adresse und Schlüssel des alten Supabase-Projekts gegen die eigene Datenbank.
export function supabaseErsetzen(ordner, { url, anon, service }) {
  for (const d of textdateien(ordner)) {
    const alt = fs.readFileSync(d, 'utf8');
    const neu = alt.replace(ADRESSE, url)
      .replace(JWT, (ganz, inhalt) => {
        try {
          const k = JSON.parse(Buffer.from(inhalt, 'base64url'));
          if (k.iss === 'supabase') return k.role === 'service_role' ? service : k.role === 'anon' ? anon : ganz;
        } catch {}
        return ganz;
      })
      .replace(/sb_publishable_[\w-]+/g, anon)
      .replace(/sb_secret_[\w-]+/g, service);
    if (neu !== alt) fs.writeFileSync(d, neu);
  }
}

export function supabaseVariablen({ url, anon, service }) {
  const v = { SUPABASE_URL: url, SUPABASE_ANON_KEY: anon, SUPABASE_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service };
  for (const vor of ['VITE_', 'NEXT_PUBLIC_', 'REACT_APP_', 'PUBLIC_', 'NUXT_PUBLIC_']) {
    for (const [n, w] of [['SUPABASE_URL', url], ['SUPABASE_ANON_KEY', anon], ['SUPABASE_KEY', anon], ['SUPABASE_PUBLISHABLE_KEY', anon], ['SUPABASE_PUBLISHABLE_DEFAULT_KEY', anon]]) v[vor + n] = w;
  }
  return v;
}

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Hinweis } from './fehler.js';

const ausfuehren = promisify(execFile);
const API = process.env.GITHUB_API ?? 'https://api.github.com';
const GIT = process.env.GITHUB_GIT ?? 'https://github.com';

export const gueltigerName = (n) => typeof n === 'string' && /^[a-z0-9][a-z0-9-]{0,38}$/i.test(n);
export const gueltigesRepo = (r) => typeof r === 'string' && /^[a-z0-9][a-z0-9-]*\/[\w.-]+$/i.test(r) && !/\/\.{1,2}$/.test(r);

async function api(pfad, token) {
  let antwort;
  try {
    antwort = await fetch(API + pfad, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'hosting-zentrale', ...(token && { authorization: `Bearer ${token}` }) },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new Hinweis('GitHub ist gerade nicht erreichbar.', 502);
  }
  if (antwort.status === 401) throw new Hinweis('GitHub nimmt den Zugangsschlüssel nicht an. Trage in den Einstellungen einen neuen ein.', 502);
  if (antwort.status === 404) throw new Hinweis('Dieses GitHub-Profil gibt es nicht.', 404);
  if (antwort.status === 403 || antwort.status === 429) throw new Hinweis('GitHub macht gerade Pause. Versuche es in einer Stunde wieder.', 502);
  if (!antwort.ok) throw new Hinweis('GitHub hat mit einem Fehler geantwortet.', 502);
  return antwort.json();
}

export async function projekte({ name, token }) {
  if (!name) throw new Hinweis('Trage zuerst in den Einstellungen dein GitHub-Profil ein.');
  const alle = [];
  for (let seite = 1; seite <= 10; seite++) {
    const teil = await api(token
      ? `/user/repos?affiliation=owner&sort=pushed&per_page=100&page=${seite}`
      : `/users/${name}/repos?sort=pushed&per_page=100&page=${seite}`, token);
    alle.push(...teil);
    if (teil.length < 100) break;
  }
  return alle.map((r) => ({ repo: r.full_name, name: r.name, geaendert: r.pushed_at, privat: r.private }));
}

async function git(args, token) {
  const env = { PATH: process.env.PATH, HOME: '/tmp', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
  // Der Schlüssel kommt über die Umgebung, damit er weder in der Prozessliste noch in Dateien steht.
  if (token) {
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = `http.${GIT}/.extraheader`;
    env.GIT_CONFIG_VALUE_0 = 'Authorization: Basic ' + Buffer.from(`x-access-token:${token}`).toString('base64');
  }
  for (const k of ['HTTPS_PROXY', 'SSL_CERT_FILE', 'GIT_SSL_CAINFO']) if (process.env[k]) env[k] = process.env[k];
  try {
    return (await ausfuehren('git', args, { env, timeout: 180000, maxBuffer: 10 * 1024 * 1024 })).stdout;
  } catch (e) {
    console.error('git', args[0], e.stderr || e.message);
    throw new Hinweis('Das Projekt lässt sich nicht von GitHub laden. Gibt es das Projekt noch, und ist es öffentlich?', 502);
  }
}

const adresse = (repo) => `${GIT}/${repo}.git`;

export async function neuesterStand(repo, token) {
  const stand = (await git(['ls-remote', adresse(repo), 'HEAD'], token)).split(/\s/)[0];
  if (!stand) throw new Hinweis('Dieses GitHub-Projekt ist noch leer.');
  return stand;
}

export async function lade(repo, ziel, token) {
  await git(['clone', '--quiet', '--depth', '1', adresse(repo), ziel], token);
  const [stand, text] = (await git(['-C', ziel, 'log', '-1', '--format=%H%n%s'], token)).split('\n');
  return { stand, text };
}

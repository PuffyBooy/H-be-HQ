// Dünne Hülle um das Docker-Programm. Wird nur vom Werk benutzt.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const NETZ = 'hoebe-apps';

// Startet docker und sammelt die Ausgabe. "ein" ist Text, Buffer oder ein Lesestrom,
// "aus" ein Schreibstrom für große Ausgaben, "protokoll" eine Datei zum Mitschreiben.
export function docker(args, { ein, aus, protokoll, env, minuten = 5 } = {}) {
  return new Promise((ok, nein) => {
    const kind = spawn('docker', args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const halt = setTimeout(() => kind.kill('SIGKILL'), minuten * 60000);
    const datei = protokoll && fs.openSync(protokoll, 'a');
    const text = [], fehler = [];
    let laenge = 0;
    const merke = (liste) => (t) => {
      if (datei) fs.writeSync(datei, t);
      laenge += t.length;
      if (laenge < 20e6) liste.push(t);
    };
    if (aus) kind.stdout.pipe(aus);
    else kind.stdout.on('data', merke(text));
    kind.stderr.on('data', merke(fehler));
    kind.stdin.on('error', () => {});
    if (ein?.pipe) ein.pipe(kind.stdin);
    else kind.stdin.end(ein ?? '');
    kind.on('error', nein);
    kind.on('close', (code) => {
      clearTimeout(halt);
      if (datei) fs.closeSync(datei);
      const stderr = Buffer.concat(fehler).toString();
      if (code === 0) return ok(Buffer.concat(text).toString());
      nein(Object.assign(new Error(stderr.trim().slice(-2000) || `docker ${args[0]} endete mit ${code}`), { stderr }));
    });
  });
}

export const still = (p) => p.catch(() => '');

// Startet einen Dauerläufer. Geheimes geht über eine Datei, damit es nicht in der Prozessliste steht.
export async function starte({ name, bild, env = {}, volumes = [], alias, speicher = 512, befehl = [], label = 'dienst' }) {
  const datei = path.join(os.tmpdir(), crypto.randomBytes(8).toString('hex'));
  fs.writeFileSync(datei, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(''), { mode: 0o600 });
  try {
    await still(docker(['network', 'create', NETZ]));
    await still(docker(['rm', '-f', name]));
    await docker(['run', '-d', '--name', name, '--network', NETZ, ...(alias ? ['--network-alias', alias] : []), '--restart', 'unless-stopped',
      '--memory', `${speicher}m`, '--pids-limit', '512', '--security-opt', 'no-new-privileges', '--log-opt', 'max-size=10m', '--log-opt', 'max-file=2',
      '--label', `hoebe=${label}`, '--env-file', datei, ...volumes.flatMap((v) => ['-v', v]), bild, ...befehl], { minuten: 15 });
  } finally {
    fs.rmSync(datei, { force: true });
  }
}

export async function laeuft(name) {
  const [zustand, neustarts] = (await still(docker(['inspect', '-f', '{{.State.Status}} {{.RestartCount}}', name]))).trim().split(' ');
  return { zustand: zustand || 'fehlt', neustarts: Number(neustarts || 0) };
}

export const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

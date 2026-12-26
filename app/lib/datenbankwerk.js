// Alles, was im Werk mit Datenbanken passiert: ein PostgreSQL und ein MariaDB für alle,
// dazu auf Wunsch pro Datenbank die drei Dienste, die Supabase-Apps erwarten.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { docker, laeuft, pause, starte, still } from './docker.js';
import { Hinweis } from './fehler.js';

const BILDER = {
  postgres: 'postgres:17-alpine',
  mariadb: 'mariadb:11.8',
  rest: 'postgrest/postgrest:v14.18',
  auth: 'supabase/gotrue:v2.200.0',
  storage: 'supabase/storage-api:v1.112.8',
};
const PG = 'hoebe-db-postgres';
const MY = 'hoebe-db-mariadb';
const dienst = (art, db) => `hoebe-${art}-${db.name}`;

const psql = (db, sql, wahl = {}) => docker(['exec', '-i', PG, 'psql', '-X', '-q', '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', ...(wahl.args ?? [])], { ein: sql, minuten: 60, ...wahl });
// Als Benutzer der Datenbank, der nur diese eine sehen darf.
const psqlAls = (db, sql, wahl = {}) => docker(['exec', '-i', '-e', 'PGPASSWORD', PG, 'psql', '-X', '-q', '-h', '127.0.0.1', '-U', db.name, '-d', db.name, '-v', 'ON_ERROR_STOP=1', ...(wahl.args ?? [])], { ein: sql, minuten: 60, ...wahl, env: { PGPASSWORD: db.passwort } });
const mysql = (hauptPasswort, sql) => docker(['exec', '-i', '-e', 'MYSQL_PWD', MY, 'mariadb', '-uroot'], { ein: sql, env: { MYSQL_PWD: hauptPasswort } });
const mysqlAls = (db, sql, wahl = {}) => docker(['exec', '-i', '-e', 'MYSQL_PWD', MY, 'mariadb', '--sandbox', `-u${db.name}`, ...(wahl.args ?? []), db.name], { ein: sql, minuten: 60, ...wahl, env: { MYSQL_PWD: db.passwort } });

async function warte(pruefung, was, sekunden = 120) {
  for (let i = 0; i < sekunden; i++) {
    if (await pruefung()) return;
    await pause(1000);
  }
  throw new Hinweis(`${was} startet nicht. Hat der Server noch genug Speicher frei?`);
}

async function server(art, hauptPasswort) {
  const pg = art === 'postgres';
  const name = pg ? PG : MY;
  const { zustand } = await laeuft(name);
  if (zustand === 'fehlt') {
    await starte({
      name, bild: BILDER[art], alias: art, speicher: 1024,
      env: pg ? { POSTGRES_PASSWORD: hauptPasswort } : { MARIADB_ROOT_PASSWORD: hauptPasswort, MARIADB_AUTO_UPGRADE: '1' },
      volumes: pg ? ['hoebe-postgres:/var/lib/postgresql/data'] : ['hoebe-mariadb:/var/lib/mysql'],
      befehl: pg ? ['-c', 'max_connections=300'] : [],
    });
  } else if (zustand !== 'running') await docker(['start', name]);
  await warte(() => docker(pg ? ['exec', name, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres'] : ['exec', name, 'healthcheck.sh', '--connect', '--innodb_initialized']).then(() => true, () => false), 'Die Datenbank');
}

async function leereDatenbank(db, hauptPasswort) {
  if (db.art === 'mariadb') {
    await mysql(hauptPasswort, `DROP DATABASE IF EXISTS \`${db.name}\`; CREATE DATABASE \`${db.name}\` CHARACTER SET utf8mb4;`);
    return;
  }
  await psql('postgres', `DROP DATABASE IF EXISTS "${db.name}" WITH (FORCE);`);
  await psql('postgres', `CREATE DATABASE "${db.name}" OWNER "${db.name}";`);
  await psql('postgres', `REVOKE ALL ON DATABASE "${db.name}" FROM PUBLIC;`);
  await psql(db.name, `ALTER SCHEMA public OWNER TO "${db.name}";`);
  if (db.supabase) {
    await psql('postgres', `
      GRANT ALL ON DATABASE "${db.name}" TO "${db.name}_dienst";
      ALTER DATABASE "${db.name}" SET search_path = "$user", public, extensions;
      ALTER ROLE "${db.name}_dienst" IN DATABASE "${db.name}" SET search_path = auth, public, extensions;`);
  }
}

export async function anlegen(db, hauptPasswort) {
  await server(db.art, hauptPasswort);
  if (db.art === 'mariadb') await mysql(hauptPasswort, `CREATE OR REPLACE USER '${db.name}'@'%' IDENTIFIED BY '${db.passwort}'; GRANT ALL ON \`${db.name}\`.* TO '${db.name}'@'%';`);
  else await psql('postgres', `CREATE ROLE "${db.name}" LOGIN PASSWORD '${db.passwort}';`);
  if (db.supabase) await supabaseRollen(db);
  await leereDatenbank(db, hauptPasswort);
  if (db.supabase) {
    await supabaseSchemas(db);
    await supabaseStarten(db);
  }
}

export async function loeschen(db, hauptPasswort) {
  await supabaseStoppen(db);
  await still(docker(['volume', 'rm', `hoebe-dateien-${db.name}`]));
  if (db.art === 'mariadb') await mysql(hauptPasswort, `DROP DATABASE IF EXISTS \`${db.name}\`; DROP USER IF EXISTS '${db.name}'@'%';`);
  else {
    await psql('postgres', `DROP DATABASE IF EXISTS "${db.name}" WITH (FORCE);`);
    await psql('postgres', `DROP ROLE IF EXISTS "${db.name}"; DROP ROLE IF EXISTS "${db.name}_dienst";`);
  }
}

// ---------- Supabase-Schnittstelle ----------

const DIENSTE = ['rest', 'auth', 'storage'];
const supabaseStoppen = async (db) => {
  for (const d of DIENSTE) await still(docker(['rm', '-f', dienst(d, db)]));
};

async function supabaseRollen(db) {
  const d = `"${db.name}_dienst"`;
  await psql('postgres', `
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${db.name}_dienst') THEN CREATE ROLE ${d} LOGIN NOINHERIT PASSWORD '${db.supabase.passwort}'; END IF;
    END $$;
    GRANT anon, authenticated, service_role TO ${d};`);
}

async function supabaseSchemas(db) {
  const d = `"${db.name}_dienst"`, n = `"${db.name}"`;
  await psql(db.name, `
    CREATE SCHEMA extensions; CREATE SCHEMA auth AUTHORIZATION ${d}; CREATE SCHEMA storage AUTHORIZATION ${d};
    CREATE EXTENSION "uuid-ossp" SCHEMA extensions; CREATE EXTENSION pgcrypto SCHEMA extensions;
    GRANT USAGE ON SCHEMA public, extensions, auth, storage TO anon, authenticated, service_role, ${n};
    GRANT ALL ON SCHEMA public TO ${d};
    ALTER DEFAULT PRIVILEGES FOR ROLE ${n} IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE ${n} IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE ${n} IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE ${d} IN SCHEMA auth GRANT ALL ON TABLES TO ${n};
    ALTER DEFAULT PRIVILEGES FOR ROLE ${d} IN SCHEMA storage GRANT ALL ON TABLES TO ${n}, service_role;
    -- Neue Tabellen sollen ohne Neustart in der Schnittstelle auftauchen.
    CREATE FUNCTION extensions.hq_neu_laden() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN NOTIFY pgrst, 'reload schema'; END $$;
    CREATE EVENT TRIGGER hq_neu_laden ON ddl_command_end EXECUTE FUNCTION extensions.hq_neu_laden();`);
}

export async function supabaseStarten(db) {
  const s = db.supabase;
  const uri = (schema) => `postgres://${db.name}_dienst:${s.passwort}@postgres:5432/${db.name}${schema ? `?search_path=${schema}` : ''}`;
  await starte({ name: dienst('auth', db), bild: BILDER.auth, speicher: 256, env: {
    GOTRUE_API_HOST: '0.0.0.0', GOTRUE_API_PORT: '9999', API_EXTERNAL_URL: `${s.url}/auth/v1`,
    GOTRUE_DB_DRIVER: 'postgres', GOTRUE_DB_DATABASE_URL: uri('auth'), GOTRUE_DB_NAMESPACE: 'auth',
    GOTRUE_SITE_URL: s.seite || s.url, GOTRUE_URI_ALLOW_LIST: s.erlaubt, GOTRUE_DISABLE_SIGNUP: String(!s.anmeldung),
    GOTRUE_JWT_SECRET: s.geheimnis, GOTRUE_JWT_EXP: '3600', GOTRUE_JWT_AUD: 'authenticated', GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role',
    GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED: 'false',
    // Ohne Mailserver kann niemand eine Bestätigung bekommen.
    GOTRUE_MAILER_AUTOCONFIRM: 'true',
  } });
  await warte(async () => (await still(psql(db.name, `SELECT to_regclass('auth.identities') IS NOT NULL AND to_regprocedure('auth.uid()') IS NOT NULL;`, { args: ['-At'] }))).trim() === 't', 'Der Login-Dienst');
  await psql(db.name, `
    CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO PUBLIC;
    GRANT ALL ON ALL TABLES IN SCHEMA auth TO "${db.name}";`);
  await starte({ name: dienst('storage', db), bild: BILDER.storage, speicher: 384, volumes: [`hoebe-dateien-${db.name}:/var/lib/storage`], env: {
    ANON_KEY: s.anon, SERVICE_KEY: s.service, AUTH_JWT_SECRET: s.geheimnis, DATABASE_URL: uri(), DB_SEARCH_PATH: 'storage,public,extensions',
    POSTGREST_URL: `http://${dienst('rest', db)}:3000`, PGRST_JWT_SECRET: s.geheimnis, DB_INSTALL_ROLES: 'false',
    STORAGE_BACKEND: 'file', FILE_STORAGE_BACKEND_PATH: '/var/lib/storage', STORAGE_FILE_BACKEND_PATH: '/var/lib/storage', FILE_SIZE_LIMIT: '104857600', UPLOAD_FILE_SIZE_LIMIT: '104857600',
    TENANT_ID: 'hq', REGION: 'hq', GLOBAL_S3_BUCKET: 'hq', STORAGE_S3_REGION: 'hq', ENABLE_IMAGE_TRANSFORMATION: 'false', REQUEST_ALLOW_X_FORWARDED_PATH: 'true', STORAGE_PUBLIC_URL: s.url,
  } });
  await warte(async () => (await still(psql(db.name, `SELECT to_regclass('storage.objects') IS NOT NULL AND to_regclass('storage.buckets') IS NOT NULL;`, { args: ['-At'] }))).trim() === 't', 'Der Dateispeicher');
  await starte({ name: dienst('rest', db), bild: BILDER.rest, speicher: 256, env: {
    PGRST_DB_URI: uri(), PGRST_DB_SCHEMAS: 'public', PGRST_DB_EXTRA_SEARCH_PATH: 'public,extensions', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: s.geheimnis, PGRST_DB_POOL: '5',
  } });
  const bereit = (art, pfad) => () => fetch(`http://${dienst(art, db)}:${pfad}`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
  await warte(bereit('rest', '3000/'), 'Die Schnittstelle der Datenbank');
  await warte(bereit('auth', '9999/health'), 'Der Login-Dienst');
  await warte(bereit('storage', '5000/status'), 'Der Dateispeicher');
}

// ---------- Umzug von Supabase ----------

const literal = (t) => `'${String(t).replace(/'/g, "''")}'`;

export function supabaseRef(quelle) {
  let url;
  try {
    url = new URL(quelle);
  } catch {}
  if (!url || !/^postgres(ql)?:$/.test(url.protocol) || !url.password) throw new Hinweis('Das ist keine vollständige Verbindungsadresse. Sie beginnt mit postgresql:// und enthält das Datenbank-Passwort.');
  return /^db\.([a-z0-9]+)\.supabase\.co$/.exec(url.hostname)?.[1] ?? /^postgres\.([a-z0-9]+)$/.exec(decodeURIComponent(url.username))?.[1] ?? null;
}

export async function umziehen(db, { quelle, dienstSchluessel, quellUrl }, melde) {
  const ref = supabaseRef(quelle);
  const drueben = (befehl, wahl = {}) => docker(['exec', '-i', '-e', 'QUELLE', PG, 'sh', '-c', befehl], { minuten: 60, ...wahl, env: { QUELLE: quelle } });
  const frage = async (sql) => (await drueben('psql -X -q -At -v ON_ERROR_STOP=1 "$QUELLE"', { ein: sql })).trim();

  melde('Verbinde mit Supabase …');
  try {
    await frage('SELECT 1;');
  } catch (e) {
    throw new Hinweis(/password|authentication/i.test(e.message) ? 'Supabase nimmt das Passwort nicht an.'
      : 'Supabase ist unter dieser Adresse nicht erreichbar. Nimm in Supabase unter „Connect“ die Adresse „Session pooler“, und wecke das Projekt auf, falls es pausiert ist.');
  }
  await psql(db.name, `GRANT REFERENCES ON ALL TABLES IN SCHEMA auth TO "${db.name}";`);

  melde('Übernehme Benutzer …');
  // Nur Spalten kopieren, die es auf beiden Seiten gibt: Supabase ist oft eine Fassung weiter.
  for (const tabelle of ['auth.users', 'auth.identities']) {
    const spalten = `SELECT string_agg(quote_ident(column_name), ',' ORDER BY column_name) FROM information_schema.columns WHERE table_schema || '.' || table_name = '${tabelle}' AND is_generated = 'NEVER';`;
    const hier = new Set((await psql(db.name, spalten, { args: ['-At'] })).trim().split(','));
    const beide = (await frage(spalten)).split(',').filter((x) => hier.has(x)).join(',');
    const daten = await drueben(`psql -X -q -v ON_ERROR_STOP=1 "$QUELLE" -c ${JSON.stringify(`COPY (SELECT ${beide} FROM ${tabelle}) TO STDOUT`).replace(/\$/g, '\\$')}`);
    await psql(db.name, `SET session_replication_role = replica;\nCOPY ${tabelle} (${beide}) FROM STDIN;\n${daten}\\.\n`);
  }

  melde('Übernehme Tabellen und Inhalte …');
  const erweiterungen = (await frage(`SELECT extname FROM pg_extension e JOIN pg_namespace n ON n.oid = extnamespace WHERE extname NOT IN ('plpgsql','uuid-ossp','pgcrypto','pg_graphql','supabase_vault','pg_stat_statements','pgjwt','pgsodium','pg_net','pg_cron');`)).split('\n').filter(Boolean);
  const fehlend = [];
  for (const e of erweiterungen) {
    const schema = await frage(`SELECT nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = extnamespace WHERE extname = ${literal(e)};`);
    await psql(db.name, `CREATE EXTENSION IF NOT EXISTS "${e.replace(/"/g, '')}" SCHEMA ${schema === 'public' ? 'public' : 'extensions'};`).catch(() => fehlend.push(e));
  }
  if (fehlend.length) throw new Hinweis(`Diese Datenbank benutzt Erweiterungen, die es hier nicht gibt: ${fehlend.join(', ')}.`);

  const dump = `/tmp/umzug-${db.name}.sql`;
  await drueben(`pg_dump -n public --no-owner --no-publications --no-subscriptions --no-security-labels -f ${dump} "$QUELLE" && sed -i -E '/^(CREATE SCHEMA public;|COMMENT ON SCHEMA public |ALTER DEFAULT PRIVILEGES |GRANT .* TO (postgres|supabase_[a-z_]+|dashboard_user)[ ;]|SET transaction_timeout)/d' ${dump}`);
  try {
    // Der Superuser spielt ein, damit auch Zugriffe auf auth.users klappen. Danach gehört alles dem Benutzer.
    await psql(db.name, `SET ROLE "${db.name}";\n\\i ${dump}\n`);
  } finally {
    await still(drueben(`rm -f ${dump}`));
  }

  // Viele Apps legen bei der Registrierung per Trigger ein Profil an. Der hängt an auth.users.
  const ausloeser = await frage(`SELECT pg_get_triggerdef(t.oid) || ';' FROM pg_trigger t JOIN pg_proc p ON p.oid = tgfoid JOIN pg_namespace n ON n.oid = p.pronamespace WHERE tgrelid = 'auth.users'::regclass AND NOT tgisinternal AND nspname = 'public';`);
  if (ausloeser) await psql(db.name, ausloeser);

  const buckets = JSON.parse(await frage(`SELECT coalesce(json_agg(json_build_object('id', id, 'name', name, 'public', public, 'file_size_limit', file_size_limit, 'allowed_mime_types', allowed_mime_types)), '[]') FROM storage.buckets;`));
  if (buckets.length) await dateienUmziehen(db, { buckets, frage, ref, dienstSchluessel, quellUrl }, melde);
  await psql(db.name, `NOTIFY pgrst, 'reload schema';`);
}

async function dateienUmziehen(db, { buckets, frage, ref, dienstSchluessel, quellUrl }, melde) {
  melde('Übernehme Dateien …');
  const objekte = JSON.parse(await frage(`SELECT coalesce(json_agg(json_build_object('b', bucket_id, 'n', name, 't', metadata->>'mimetype', 'c', metadata->>'cacheControl', 'o', owner_id)), '[]') FROM storage.objects;`));
  if (objekte.length && !dienstSchluessel) throw new Hinweis(`In Supabase liegen ${objekte.length} Dateien. Dafür braucht die Zentrale auch den Schlüssel „service_role“ (oder „Secret key“).`);
  const hier = `http://${dienst('storage', db)}:5000`;
  const kopf = { authorization: `Bearer ${db.supabase.service}`, apikey: db.supabase.service };
  for (const b of buckets) {
    const r = await fetch(`${hier}/bucket`, { method: 'POST', headers: { ...kopf, 'content-type': 'application/json' }, body: JSON.stringify(b) });
    if (!r.ok) throw new Hinweis(`Der Ordner „${b.name}“ lässt sich nicht anlegen: ${(await r.text()).slice(0, 200)}`);
  }
  const drueben = quellUrl ?? `https://${ref}.supabase.co`;
  const pfad = (o) => [o.b, ...o.n.split('/')].map(encodeURIComponent).join('/');
  let fertig = 0;
  const hole = async (o) => {
    const r = await fetch(`${drueben}/storage/v1/object/authenticated/${pfad(o)}`, { headers: { authorization: `Bearer ${dienstSchluessel}`, apikey: dienstSchluessel }, signal: AbortSignal.timeout(600000) });
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new Hinweis('Supabase nimmt den Schlüssel „service_role“ nicht an.');
    if (!r.ok) throw new Hinweis(`Die Datei ${o.b}/${o.n} lässt sich nicht herunterladen.`);
    const h = await fetch(`${hier}/object/${pfad(o)}`, { method: 'POST', headers: { ...kopf, 'content-type': o.t || 'application/octet-stream', 'cache-control': o.c || 'max-age=3600', 'x-upsert': 'true' }, body: Buffer.from(await r.arrayBuffer()) });
    if (!h.ok) throw new Hinweis(`Die Datei ${o.b}/${o.n} lässt sich nicht speichern: ${(await h.text()).slice(0, 200)}`);
    melde(`Übernehme Dateien: ${++fertig} von ${objekte.length}`);
  };
  const schlange = [...objekte];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (schlange.length) await hole(schlange.shift());
  }));
  const mitBesitzer = objekte.filter((o) => o.o);
  for (let i = 0; i < mitBesitzer.length; i += 500) {
    await psql(db.name, mitBesitzer.slice(i, i + 500).map((o) => `UPDATE storage.objects SET owner_id = ${literal(o.o)} WHERE bucket_id = ${literal(o.b)} AND name = ${literal(o.n)};`).join('\n'));
  }
  const regeln = await frage(`SELECT format('CREATE POLICY %I ON storage.%I AS %s FOR %s TO %s%s%s;', policyname, tablename, permissive, cmd, array_to_string(roles, ','), ' USING (' || qual || ')', ' WITH CHECK (' || with_check || ')') FROM pg_policies WHERE schemaname = 'storage';`);
  if (regeln) await psql(db.name, regeln);
}

// ---------- Sichern, einspielen, ansehen ----------

export async function sichern(db, datei) {
  const teil = `${datei}.teil`;
  fs.mkdirSync(path.dirname(datei), { recursive: true });
  try {
    const gzip = zlib.createGzip();
    const fertig = pipeline(gzip, fs.createWriteStream(teil, { mode: 0o640 }));
    const [args, env] = db.art === 'mariadb'
      ? [['exec', '-e', 'MYSQL_PWD', MY, 'mariadb-dump', '--single-transaction', '--routines', `-u${db.name}`, db.name], { MYSQL_PWD: db.passwort }]
      : [['exec', PG, 'pg_dump', '-U', 'postgres', '--clean', '--if-exists', ...(db.supabase ? [] : ['--no-owner', '--no-privileges']), db.name], {}];
    await docker(args, { aus: gzip, env, minuten: 60 });
    await fertig;
    fs.chownSync(teil, 1000, 1000);
    fs.renameSync(teil, datei);
  } finally {
    fs.rmSync(teil, { force: true });
  }
}

const gzipt = (datei) => {
  const kopf = Buffer.alloc(2);
  const f = fs.openSync(datei, 'r');
  fs.readSync(f, kopf);
  fs.closeSync(f);
  return kopf[0] === 0x1f && kopf[1] === 0x8b;
};
const strom = (datei) => (gzipt(datei) ? fs.createReadStream(datei).pipe(zlib.createGunzip()) : fs.createReadStream(datei));

// Ersetzt den Inhalt. Geht dabei etwas schief, kommt der alte Stand zurück.
// "eigene" Sicherungen stammen von hier und laufen mit vollen Rechten, fremde Dateien nur als Benutzer der Datenbank.
export async function einspielen(db, datei, hauptPasswort, eigene) {
  const vorher = path.join(path.dirname(datei), `.vorher-${crypto.randomBytes(4).toString('hex')}.sql.gz`);
  await sichern(db, vorher);
  const los = async (quelle, voll) => {
    if (db.art === 'mariadb') {
      await leereDatenbank(db, hauptPasswort);
      // phpMyAdmin schreibt den alten Namen der Datenbank in die Datei.
      await docker(['exec', '-i', '-e', 'MYSQL_PWD', MY, 'sh', '-c', `LC_ALL=C sed -E '/^(CREATE DATABASE|USE) /d' | mariadb --sandbox -u${db.name} ${db.name}`], { ein: strom(quelle), env: { MYSQL_PWD: db.passwort }, minuten: 60 });
    } else if (voll) {
      await supabaseStoppen(db);
      await leereDatenbank(db, hauptPasswort);
      await psql(db.name, strom(quelle), db.supabase ? {} : { args: ['-c', `SET ROLE "${db.name}"`, '-f', '-'] });
      if (db.supabase) await supabaseStarten(db);
    } else {
      if (!db.supabase) await leereDatenbank(db, hauptPasswort);
      await psqlAls(db, strom(quelle));
    }
  };
  try {
    await los(datei, eigene);
  } catch (e) {
    await los(vorher, true);
    throw new Hinweis(`Die Datei ließ sich nicht einspielen, es bleibt alles beim Alten. Meldung der Datenbank: ${(e.stderr ?? e.message).trim().split('\n')[0].slice(0, 300)}`);
  } finally {
    fs.rmSync(vorher, { force: true });
  }
}

export async function sql(db, text) {
  if (/^\s*\\/m.test(text)) throw new Hinweis('Zeilen dürfen nicht mit einem umgekehrten Schrägstrich beginnen.');
  try {
    return db.art === 'mariadb'
      ? { trenner: '\t', text: await mysqlAls(db, text, { args: ['--batch'], minuten: 1 }) }
      : { trenner: ',', text: await psqlAls(db, `SET statement_timeout = '50s';\n${text}`, { args: ['--csv'], minuten: 1 }) };
  } catch (e) {
    throw new Hinweis((e.stderr ?? e.message).trim().split('\n').slice(0, 3).join(' ').slice(0, 500) || 'Die Abfrage hat zu lange gedauert.');
  }
}

export async function tabellen(db) {
  if (db.art === 'mariadb') {
    const zeilen = (await mysqlAls(db, `SELECT table_name, coalesce(table_rows, 0) FROM information_schema.tables WHERE table_schema = '${db.name}' ORDER BY 1;`, { args: ['--batch', '--skip-column-names'] })).trim();
    return zeilen ? zeilen.split('\n').map((z) => z.split('\t')).map(([name, zahl]) => ({ name, zahl: Number(zahl), offen: false })) : [];
  }
  const roh = await psql(db.name, `SELECT coalesce(json_agg(json_build_object('name', relname, 'zahl', greatest(reltuples, 0), 'offen', NOT relrowsecurity) ORDER BY relname), '[]') FROM pg_class c JOIN pg_namespace n ON n.oid = relnamespace WHERE nspname = 'public' AND relkind IN ('r', 'p');`, { args: ['-At'] });
  return JSON.parse(roh).map((t) => ({ ...t, offen: Boolean(db.supabase) && t.offen }));
}

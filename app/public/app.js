import qrcode from './qr.mjs';

const app = document.getElementById('app');
let status;
let hoster; // beendet Beobachter der letzten Ansicht

// Baut ein Element. Texte landen immer als Text im Dokument, nie als HTML.
function h(tag, attr = {}, ...kinder) {
  const [name, ...klassen] = tag.split('.');
  const el = document.createElement(name);
  if (klassen.length) el.className = klassen.join(' ');
  for (const [k, v] of Object.entries(attr)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v; // als Attribut würde es die CSP sperren
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...kinder.flat().filter((x) => x != null && x !== false));
  return el;
}

async function api(methode, pfad, daten) {
  const roh = daten instanceof Blob;
  let antwort;
  try {
    antwort = await fetch('/api/' + pfad, { method: methode, body: daten === undefined ? undefined : roh ? daten : JSON.stringify(daten) });
  } catch {
    throw new Error('Keine Verbindung zum Server. Prüfe dein Internet und versuche es noch einmal.');
  }
  const inhalt = await antwort.json().catch(() => ({ fehler: 'Der Server antwortet gerade nicht.' }));
  if (antwort.status === 401) {
    status.angemeldet = false;
    zeige();
  }
  if (!antwort.ok) throw new Error(inhalt.fehler ?? 'Da ist etwas schiefgegangen.');
  return inhalt;
}

function wann(iso) {
  const d = new Date(iso);
  const minuten = Math.round((Date.now() - d) / 60000);
  if (minuten < 1) return 'gerade eben';
  if (minuten < 60) return minuten === 1 ? 'vor 1 Minute' : `vor ${minuten} Minuten`;
  const tag = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const tage = Math.round((tag(new Date()) - tag(d)) / 86400000);
  const uhr = d.toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit' });
  if (tage === 0) return `heute um ${uhr}`;
  if (tage === 1) return `gestern um ${uhr}`;
  return 'am ' + d.toLocaleDateString('de-AT', { day: 'numeric', month: 'long', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
}

const alsAdresse = (t) => t.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 63);
const alsName = (t) => { const s = t.replace(/\.(zip|html?)$/i, '').replace(/[-_]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };

const meldung = () => h('p.meldung', { role: 'alert' });

// Sperrt den Knopf, solange etwas läuft, und zeigt Fehler dort an, wo geklickt wurde.
async function mache(knopf, text, platz, arbeit) {
  const vorher = knopf.textContent;
  knopf.disabled = true;
  knopf.textContent = text;
  platz.className = 'meldung';
  platz.textContent = '';
  try {
    await arbeit();
  } catch (e) {
    platz.textContent = e.message;
  } finally {
    knopf.disabled = false;
    knopf.textContent = vorher;
  }
}

function vorschau(seite) {
  const da = seite.online && seite.aktuell;
  const bild = h('div.bild', {}, da ? '' : seite.laeuft ? 'Einen Moment …' : seite.online ? 'Noch nicht online' : 'Offline');
  if (!da) return bild;
  const rahmen = h('iframe', { title: `Vorschau von ${seite.name}`, loading: 'lazy', tabindex: '-1', sandbox: 'allow-scripts allow-same-origin', src: seite.url });
  bild.append(rahmen);
  hoster.observe(bild);
  return bild;
}

function stand(seite, lang = true) {
  if (!seite.online) return h('span.stand.aus.leise', {}, 'Offline');
  if (seite.laeuft && !seite.aktuell) return h('span.stand.arbeitet', {}, `${seite.laeuft.charAt(0).toUpperCase()}${seite.laeuft.slice(1)} …`);
  if (!seite.aktuell) return h('span.stand.warnung.rot', {}, 'Noch nicht online');
  if (seite.fehler) return h('span.stand.warnung.rot', {}, 'Online, aber die letzte Änderung fehlt');
  const v = seite.versionen.find((x) => x.id === seite.aktuell);
  return h('span.stand.leise', {}, lang && v ? `Online, aktualisiert ${wann(v.zeit)}` : 'Online');
}

function rahmen(aktiv, inhalt, hell = false) {
  const punkt = (text, ziel) => h('a', { href: ziel, 'aria-current': text === aktiv && 'page' }, text);
  app.replaceChildren(
    h(hell ? 'header.hell' : 'header', {}, h('a.name', { href: '#/' }, `HQ ${status.domain}`), punkt('Seiten', '#/'), punkt('Datenbanken', '#/datenbanken'), punkt('Einstellungen', '#/einstellungen')),
    ...[inhalt].flat().filter(Boolean));
  const titel = app.querySelector('h1');
  document.title = `${titel?.textContent ?? 'Zentrale'} | HQ ${status.domain}`;
  if (titel) {
    titel.tabIndex = -1;
    titel.focus({ preventScroll: true });
  }
  scrollTo(0, 0);
}

function rueckfrage(titel, text, knopf, arbeit) {
  const platz = meldung();
  const d = h('dialog', { onclose: () => d.remove() },
    h('div.stapel', {}, h('h2', {}, titel), h('p', {}, text), platz,
      h('div.reihe', {},
        h('button.knopf', { type: 'button', onclick: () => d.close() }, 'Abbrechen'),
        h('button.knopf.rot', { type: 'button', onclick: (e) => mache(e.target, 'Moment …', platz, async () => { await arbeit(); d.close(); }) }, knopf))));
  document.body.append(d);
  d.showModal();
}

// ---------- Übersicht ----------

async function uebersicht() {
  const seiten = await api('GET', 'seiten');
  const online = seiten.filter((s) => s.online && s.aktuell).length;
  const titel = !seiten.length ? 'Hier entstehen deine Seiten.'
    : online === seiten.length ? (online === 1 ? 'Deine Seite ist online.' : `Deine ${online} Seiten sind online.`)
    : `${online} von ${seiten.length} Seiten sind online.`;
  seiten.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return () => rahmen('Seiten', [
    h('section.hell.oben', {}, h('h1', {}, titel), h('a.knopf.haupt', { href: '#/neu' }, 'Neue Seite anlegen')),
    !status.code && h('p.hinweisband', {}, 'Dein Zugang ist nur mit einem Passwort geschützt. ', h('a', { href: '#/einstellungen' }, 'Schalte den Code vom Handy ein.')),
    h('main.regal', {}, seiten.length ? seiten.map((s) => h('a.karte', { href: `#/seite/${s.id}` },
      vorschau(s), h('div', {}, h('strong', {}, s.name), h('span.adresse', {}, s.adresse), stand(s))))
      : h('p', {}, 'Klicke auf „Neue Seite anlegen“, wähle ein Projekt von GitHub oder einen Ordner von deinem Computer, und schon ist die Seite im Netz.')),
  ], true);
}

// ---------- Dateien vom Computer ----------

async function ausAblage(daten) {
  const eintraege = [...daten.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const dateien = [];
  async function lies(e, pfad) {
    if (e.isFile) {
      dateien.push({ pfad: pfad + e.name, datei: await new Promise((ok, nein) => e.file(ok, nein)) });
    } else {
      const leser = e.createReader();
      for (let teil; (teil = await new Promise((ok, nein) => leser.readEntries(ok, nein))).length;) {
        for (const k of teil) await lies(k, `${pfad}${e.name}/`);
      }
    }
  }
  for (const e of eintraege) await lies(e, '');
  return dateien;
}

function ablage(gewaehlt) {
  const anzeige = h('p', {}, 'Ziehe einen Ordner, eine ZIP-Datei oder eine HTML-Datei hierher.');
  const nimm = (dateien) => {
    if (!dateien.length) return;
    const name = dateien[0].pfad.split('/')[0];
    anzeige.replaceChildren(h('strong', {}, name), dateien.length > 1 ? ` mit ${dateien.length} Dateien` : '');
    gewaehlt(dateien, name);
  };
  const ordner = h('input', { type: 'file', webkitdirectory: true, hidden: true, onchange: () => nimm([...ordner.files].map((datei) => ({ pfad: datei.webkitRelativePath, datei }))) });
  const einzeln = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => nimm([...einzeln.files].map((datei) => ({ pfad: datei.name, datei }))) });
  const feld = h('div.ablage', {
    ondragover: (e) => { e.preventDefault(); feld.classList.add('drueber'); },
    ondragleave: () => feld.classList.remove('drueber'),
    ondrop: async (e) => { e.preventDefault(); feld.classList.remove('drueber'); nimm(await ausAblage(e.dataTransfer)); },
  }, anzeige, h('div.reihe', {},
    h('button.knopf', { type: 'button', onclick: () => ordner.click() }, 'Ordner wählen'),
    h('button.knopf', { type: 'button', onclick: () => einzeln.click() }, 'Datei wählen')), ordner, einzeln);
  return feld;
}

async function schickeDateien(dateien, melde) {
  const { id } = await api('POST', 'hochladen', {});
  let fertig = 0;
  for (const { pfad, datei } of dateien) {
    melde(`Lade hoch: ${fertig++} von ${dateien.length}`);
    const zip = dateien.length === 1 && /\.zip$/i.test(pfad);
    await api('PUT', `hochladen/${id}?${zip ? 'zip' : 'pfad=' + encodeURIComponent(pfad)}`, new Blob([datei]));
  }
  melde('Stelle online …');
  return id;
}

// ---------- Bauplan ----------

const DB_ARTEN = { supabase: 'PostgreSQL mit Supabase-Schnittstelle', postgres: 'PostgreSQL', mariadb: 'MySQL / MariaDB' };
let auswahlListen;

// Formular für Bauplan, Datenbank und Einstellungen. "lies" liefert den Stand der Felder.
function bauformular({ bau, datenbank, variablen, datenbanken, neueDb, offen }) {
  const { arten, versionen } = auswahlListen;
  let nr = 0;
  const feld = (text, el, hinweis) => { el.id ||= `bau-${++nr}-${Math.random().toString(36).slice(2, 6)}`; return h('div.feld', {}, h('label', { for: el.id }, text), el, hinweis && h('p.leise', {}, hinweis)); };
  const eingabe = (wert, attr) => h('input', { value: wert ?? '', autocapitalize: 'none', autocomplete: 'off', spellcheck: false, ...attr });
  const art = h('select', { onchange: () => fuelle() }, Object.entries(arten).map(([k, v]) => h('option', { value: k, selected: k === bau.art }, v)));
  const f = {
    version: h('select'), installieren: eingabe(bau.installieren), bauen: eingabe(bau.bauen), start: eingabe(bau.start), ordner: eingabe(bau.ordner),
    port: eingabe(bau.port, { inputmode: 'numeric' }), behalten: eingabe(bau.behalten.join(', ')),
    speicher: h('select', {}, [256, 512, 1024, 2048].map((m) => h('option', { value: m, selected: m === bau.speicher }, m < 1024 ? `${m} MB` : `${m / 1024} GB`))),
  };
  const teile = {
    version: feld('Version', f.version), installieren: feld('Installieren', f.installieren), bauen: feld('Bauen', f.bauen), start: feld('Starten', f.start),
    ordner: feld('Ordner der fertigen Webseite', f.ordner), port: feld('Port', f.port, 'Unter dieser Nummer antwortet die App. Sie bekommt sie auch als PORT.'),
    behalten: feld('Ordner, die erhalten bleiben', f.behalten, 'Für hochgeladene Bilder und Ähnliches, zum Beispiel: uploads. Alles andere wird bei jeder neuen Version ersetzt.'),
    speicher: feld('Arbeitsspeicher', f.speicher),
  };
  const sichtbar = {
    statisch: [], gebaut: ['version', 'installieren', 'bauen', 'ordner'], node: ['version', 'installieren', 'bauen', 'start', 'port', 'behalten', 'speicher'],
    python: ['version', 'installieren', 'start', 'port', 'behalten', 'speicher'], php: ['version', 'ordner', 'behalten', 'speicher'], docker: ['port', 'behalten', 'speicher'],
  };
  const variablenListe = h('div.stapel');
  const variable = (k = '', v = '') => variablenListe.append(h('div.variable', {}, eingabe(k, { 'aria-label': 'Name', placeholder: 'NAME' }), eingabe(v, { 'aria-label': `Wert von ${k || 'neuer Einstellung'}`, placeholder: 'Wert' }),
    h('button.link.rot', { type: 'button', 'aria-label': `${k || 'Einstellung'} entfernen`, onclick: (e) => e.target.parentElement.remove() }, 'Entfernen')));
  Object.entries(variablen).forEach(([k, v]) => variable(k, v));
  const db = h('select', {}, h('option', { value: '' }, 'Keine'), neueDb && h('option', { value: NEUE_DB, selected: true }, `Neue anlegen (${DB_ARTEN[neueDb]})`), datenbanken.filter((d) => d.bereit).map((d) => h('option', { value: d.id, selected: d.id === datenbank }, `${d.name} (${DB_ARTEN[d.art]})`)));
  const einstellungen = h('div.stapel', {}, h('strong', {}, 'Eigene Einstellungen der App'), h('p.leise', {}, 'Zum Beispiel Schlüssel für andere Dienste. Die Zugangsdaten der Datenbank kommen von selbst dazu.'), variablenListe,
    h('button.knopf.klein', { type: 'button', style: 'align-self: flex-start', onclick: () => variable() }, 'Einstellung hinzufügen'));
  function fuelle() {
    for (const [k, el] of Object.entries(teile)) el.hidden = !sichtbar[art.value].includes(k);
    f.version.replaceChildren(...(versionen[art.value] ?? []).map((v) => h('option', { value: v, selected: v === bau.version }, v)));
    einstellungen.hidden = art.value === 'statisch';
  }
  fuelle();
  const mehr = h('details', { open: offen }, h('summary', {}, 'Bauplan ansehen und anpassen'), h('div.stapel', {}, feld('Was ist das für ein Projekt?', art), Object.values(teile), einstellungen));
  return {
    datenbankFeld: feld('Datenbank', db), mehr, db,
    lies: () => ({
      bau: { ...bau, art: art.value, ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])), behalten: f.behalten.value.split(',').map((x) => x.trim()).filter(Boolean) },
      datenbank: db.value || null,
      variablen: Object.fromEntries([...variablenListe.children].map((z) => [...z.querySelectorAll('input')].map((i) => i.value)).filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v])),
    }),
  };
}

// ---------- Neue Seite ----------

const NEUE_DB = 'neu';

// Legt eine Datenbank mit dem Namen der Seite an und wartet, bis sie läuft. Ist der Name vergeben, wird durchgezählt.
async function legeDatenbankAn(sub, art) {
  const vergeben = new Set((await api('GET', 'datenbanken')).map((d) => d.name));
  const wort = sub.replace(/[^a-z0-9]/g, '').replace(/^[^a-z]+/, '').slice(0, 20);
  const stamm = wort.length < 2 ? 'seite' : wort;
  let name = stamm;
  for (let i = 2; vergeben.has(name); i++) name = stamm + i;
  let db = await api('POST', 'datenbanken', { name, art });
  while (db.schritt) {
    await new Promise((weiter) => setTimeout(weiter, 1000));
    db = await api('GET', `datenbanken/${db.id}`);
  }
  if (db.fehler) throw new Error(`Die Datenbank ließ sich nicht anlegen. ${db.fehler}`);
  return db.id;
}

async function neu() {
  const [vorhandene, projekte, datenbanken] = await Promise.all([api('GET', 'seiten'), api('GET', 'projekte').catch((e) => e), api('GET', 'datenbanken')]);
  auswahlListen ??= await api('GET', 'auswahl');
  const schonDa = new Set(vorhandene.map((s) => s.quelle.repo));
  const adressen = new Set([...vorhandene.map((s) => s.sub), 'hq', 'www']);
  const vonGithub = !(projekte instanceof Error);
  let github = vonGithub, quelle = null, formular = null, neueDb = null, name = '', selbstGetippt = false, wahl = 0;

  const adresse = h('input', { id: 'adresse', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxlength: '63', oninput: () => { selbstGetippt = true; const p = adresse.selectionStart, l = adresse.value.length; adresse.value = alsAdresse(adresse.value); const n = p + adresse.value.length - l; adresse.setSelectionRange(n, n); pruefe(); } });
  const frei = h('p', { 'aria-live': 'polite' });
  const platz = meldung();
  const vorschlag = h('div.stapel', { 'aria-live': 'polite' });
  const los = h('button.knopf.haupt', { type: 'button', onclick: () => mache(los, 'Einen Moment …', platz, async () => {
    const sub = adresse.value.replace(/-+$/, ''), angaben = formular.lies();
    if (angaben.datenbank === NEUE_DB) {
      los.textContent = 'Die Datenbank wird angelegt …';
      angaben.datenbank = await legeDatenbankAn(sub, neueDb);
      // Klappt danach etwas nicht, soll der zweite Versuch dieselbe Datenbank nehmen.
      formular.db.selectedOptions[0].value = angaben.datenbank;
    }
    const seite = await api('POST', 'seiten', { name, sub, ...quelle, ...angaben });
    if (seite.aktuell) geschafft(seite);
    else location.hash = `#/seite/${seite.id}`;
  }) }, 'Seite online stellen');

  function pruefe() {
    const wert = adresse.value.replace(/-+$/, '');
    const besetzt = adressen.has(wert) || wert.startsWith('db-');
    frei.className = !wert ? 'leise' : besetzt ? 'stand warnung rot' : 'stand';
    frei.textContent = !wert ? 'Zum Beispiel: schallplatten' : besetzt ? 'Diese Adresse ist schon vergeben.' : 'Diese Adresse ist frei.';
    los.disabled = !wert || besetzt || !formular;
  }

  // Nach der Auswahl schaut sich die Zentrale das Projekt an und schlägt vor, wie es online geht.
  async function waehle(n, hole) {
    const diese = ++wahl;
    name = alsName(n);
    formular = quelle = null;
    if (!selbstGetippt || !adresse.value) adresse.value = alsAdresse(name).replace(/-+$/, '');
    pruefe();
    vorschlag.replaceChildren(h('p.stand.arbeitet', {}, 'Ich sehe mir das Projekt an …'));
    try {
      const q = await hole();
      const v = await api('POST', 'pruefen', q);
      if (diese !== wahl) return;
      quelle = q;
      // Eine App bekommt ihre eigene, frische Datenbank. Bei Supabase stecken die Daten in der umgezogenen, die muss es schon geben.
      const umgezogen = v.supabase ? datenbanken.filter((d) => d.bereit && d.art === 'supabase') : [];
      neueDb = v.supabase ? null : v.datenbank;
      formular = bauformular({ ...v, datenbanken, neueDb, datenbank: umgezogen.length === 1 ? umgezogen[0].id : null });
      const fehlt = v.supabase && [v.supabase.echtzeit && 'Live-Aktualisierung (Realtime)', v.supabase.funktionen && 'Edge Functions'].filter(Boolean).join(' und ');
      vorschlag.replaceChildren(...[
        h('p.fund', {}, h('strong', {}, auswahlListen.arten[v.bau.art]), v.supabase ? ', benutzt Supabase' : v.datenbank ? `, braucht eine Datenbank (${DB_ARTEN[v.datenbank]})` : ''),
        v.supabase && h('p', {}, 'Wähle deine umgezogene Datenbank aus. Adresse und Schlüssel von Supabase werden dann in den Dateien von selbst ersetzt, auf GitHub ändert sich nichts.'),
        fehlt && h('p.meldung', {}, `Dieses Projekt benutzt auch ${fehlt} von Supabase. Das kann die Zentrale nicht, dieser Teil wird nicht funktionieren.`),
        v.supabase && !umgezogen.length && h('p.meldung', {}, 'Hol zuerst die Datenbank von Supabase herüber. ', h('a', { href: '#/neuedatenbank' }, 'Zum Umzug')),
        (v.datenbank || v.bau.art !== 'statisch') && formular.datenbankFeld,
        Object.keys(v.variablen).length > 0 && h('p', {}, 'Das Projekt erwartet eigene Einstellungen. Fülle sie im Bauplan aus.'),
        formular.mehr].filter(Boolean));
      if (Object.keys(v.variablen).length) formular.mehr.open = true;
    } catch (e) {
      if (diese === wahl) vorschlag.replaceChildren(h('p.meldung', {}, e.message));
    }
    pruefe();
  }

  const auswahl = h('div.auswahl', { role: 'radiogroup', 'aria-label': 'GitHub-Projekt' });
  const suche = h('input.suche', { type: 'search', placeholder: 'Projekt suchen', 'aria-label': 'Projekt suchen', oninput: () => fuelle() });
  let gewaehlt = null;
  function fuelle() {
    const treffer = projekte.filter((p) => p.name.toLowerCase().includes(suche.value.toLowerCase().trim()));
    auswahl.replaceChildren(...treffer.map((p) => h('label', {},
      h('input', { type: 'radio', name: 'projekt', checked: p.repo === gewaehlt, onchange: () => { gewaehlt = p.repo; waehle(p.name, () => ({ repo: p.repo })); } }),
      h('span', {}, h('strong', {}, p.name), h('small', {}, `${p.geaendert ? `Geändert ${wann(p.geaendert)}` : 'Noch leer'}${schonDa.has(p.repo) ? ', schon online' : ''}`)))));
    if (!treffer.length) auswahl.append(h('p.leise', {}, projekte.length ? 'Kein Projekt mit diesem Namen.' : 'In deinem GitHub-Profil gibt es noch keine Projekte.'));
  }
  const githubTeil = h('div.stapel');
  if (!vonGithub) githubTeil.append(h('p.meldung', {}, projekte.message), h('a', { href: '#/einstellungen' }, 'Zu den Einstellungen'));
  else {
    if (projekte.length > 6) githubTeil.append(suche);
    githubTeil.append(auswahl);
    fuelle();
  }
  const computer = ablage((dateien, n) => waehle(n, async () => ({ upload: await schickeDateien(dateien, (t) => vorschlag.replaceChildren(h('p.stand.arbeitet', {}, t))) })));
  const hinweis = h('p.leise', {}, 'Wenn du die Dateien später auf GitHub änderst, übernimmt die Seite das von selbst.');
  const knoepfe = [['Von GitHub', true], ['Vom Computer', false]].map(([text, wert]) => h('button', { type: 'button', onclick: () => { github = wert; reiter(); } }, text));
  function reiter() {
    knoepfe[0].setAttribute('aria-pressed', github);
    knoepfe[1].setAttribute('aria-pressed', !github);
    githubTeil.hidden = hinweis.hidden = !github;
    computer.hidden = github;
    pruefe();
  }
  reiter();

  return () => rahmen('Seiten', h('main', {}, h('h1', {}, 'Neue Seite anlegen'), h('div.spalten', { style: 'margin-top: 36px' },
    h('section', {}, h('h2', {}, 'Welche Seite?'), h('div.reiter', {}, knoepfe), githubTeil, computer),
    h('section.stapel', {}, h('label', { for: 'adresse' }, h('h2', { style: 'margin: 0' }, 'Unter welcher Adresse?')),
      h('div.adressfeld', {}, adresse, h('span', {}, '.' + status.domain)), frei, vorschlag, los, platz, hinweis))));
}

function geschafft(seite) {
  rahmen('Seiten', h('main', {}, h('div.hell.geschafft', {}, h('h1', {}, seite.adresse, h('br'), 'ist online.'),
    h('p', {}, 'Beim allerersten Öffnen kann es ein paar Sekunden dauern, weil das Sicherheitszertifikat geholt wird.'),
    h('div.reihe', {}, h('a.knopf.haupt', { href: seite.url, target: '_blank', rel: 'noopener' }, 'Seite öffnen'),
      h('a.knopf', { href: `#/seite/${seite.id}` }, 'Verwalten'), h('button.knopf', { type: 'button', onclick: () => zeige() }, 'Noch eine anlegen')))));
}

// ---------- Eine Seite ----------

// Schaut alle zwei Sekunden nach, bis die Arbeit fertig ist, und zeigt dabei das Protokoll.
function spaeter(id) {
  const ort = location.hash;
  const schau = async () => {
    if (location.hash !== ort || !status.angemeldet) return;
    try {
      const s = await api('GET', `seiten/${id}`);
      if (location.hash !== ort) return;
      if (!s.laeuft) return zeige();
      const p = document.querySelector('.protokoll');
      const unten = p && p.scrollHeight - p.scrollTop - p.clientHeight < 40;
      const { text } = await api('GET', `seiten/${id}/protokoll?art=bau`);
      if (p && p.textContent !== text.trim()) {
        p.textContent = text.trim() || 'Gleich geht es los …';
        if (unten) p.scrollTop = p.scrollHeight;
      }
    } catch {}
    setTimeout(schau, 2000);
  };
  setTimeout(schau, 1500);
}

async function einzeln(id) {
  const [s, datenbanken] = await Promise.all([api('GET', `seiten/${id}`), api('GET', 'datenbanken')]);
  auswahlListen ??= await api('GET', 'auswahl');
  if (s.laeuft) spaeter(id);
  const platz = meldung();
  const pfad = `seiten/${id}`;
  const sag = (t) => { const m = app.querySelector('main .meldung'); m.className = 'meldung gut'; m.textContent = t; };
  const github = s.quelle.art === 'github';

  const formular = h('form.stapel', { hidden: true, onsubmit: (e) => {
    e.preventDefault();
    mache(e.submitter, 'Speichere …', platz, async () => {
      if (name.value.trim() !== s.name) await api('POST', `${pfad}/name`, { name: name.value });
      if (sub.value !== s.sub) await api('POST', `${pfad}/adresse`, { sub: sub.value.replace(/-+$/, '') });
      await zeige();
      sag('Gespeichert.');
    });
  } });
  const name = h('input', { id: 'name', value: s.name, maxlength: '80', required: true });
  const sub = h('input', { id: 'sub', value: s.sub, maxlength: '63', required: true, autocapitalize: 'none', spellcheck: false, onchange: () => { sub.value = alsAdresse(sub.value); } });
  formular.append(h('div.feld', {}, h('label', { for: 'name' }, 'Name'), name),
    h('div.feld', {}, h('label', { for: 'sub' }, 'Adresse'), h('div.adressfeld', {}, sub, h('span', {}, '.' + status.domain))),
    h('p.leise', {}, 'Die alte Adresse funktioniert danach nicht mehr.'), h('button.knopf', {}, 'Speichern'));

  const hochladen = ablage((dateien) => rueckfrage('Neue Dateien online stellen?', 'Sie ersetzen den jetzigen Stand. Den kannst du unter „Frühere Versionen“ zurückholen.', 'Online stellen', async () => {
    const upload = await schickeDateien(dateien, () => {});
    const { ergebnis } = await api('POST', `${pfad}/aktualisieren`, { upload });
    await zeige();
    if (ergebnis === 'neu') sag('Die neuen Dateien sind online.');
  }));
  hochladen.hidden = true;

  const aktualisieren = h('button.knopf', { type: 'button', onclick: () => {
    if (!github) { hochladen.hidden = !hochladen.hidden; return; }
    mache(aktualisieren, 'Schaue nach …', platz, async () => {
      const { ergebnis } = await api('POST', `${pfad}/aktualisieren`, {});
      await zeige();
      if (ergebnis !== 'baut') sag(ergebnis === 'neu' ? 'Die Seite ist jetzt auf dem neuesten Stand.' : 'Es gibt nichts Neues, die Seite ist aktuell.');
    });
  } }, github ? 'Jetzt aktualisieren' : 'Neue Dateien hochladen');

  const schalter = h('button.knopf', { type: 'button', onclick: () => mache(schalter, 'Moment …', platz, async () => {
    await api('POST', `${pfad}/${s.online ? 'offline' : 'online'}`, {});
    await zeige();
  }) }, s.online ? 'Offline nehmen' : 'Wieder online stellen');

  const neustart = s.app && s.online && s.aktuell && h('button.knopf', { type: 'button', onclick: () => mache(neustart, 'Startet neu …', platz, async () => {
    await api('POST', `${pfad}/neustart`, {});
    await zeige();
    sag('Die App läuft wieder.');
  }) }, 'Neu starten');

  const plan = bauformular({ ...s, datenbanken });
  const planPlatz = meldung();
  const planForm = h('form.stapel', { onsubmit: (e) => {
    e.preventDefault();
    mache(e.submitter, 'Speichere …', planPlatz, async () => {
      const { ergebnis } = await api('POST', `${pfad}/einrichten`, plan.lies());
      await zeige();
      if (ergebnis !== 'baut') sag(ergebnis === 'hochladen' ? 'Gespeichert. Lade die Dateien noch einmal hoch, damit es wirkt.' : 'Gespeichert und übernommen.');
    });
  } }, plan.datenbankFeld, plan.mehr, planPlatz, h('button.knopf', { style: 'align-self: flex-start' }, 'Speichern und übernehmen'));

  const protokoll = h('pre.protokoll', { tabindex: '0' });
  const zeigeProtokoll = async (art) => {
    protokoll.hidden = false;
    const { text } = await api('GET', `${pfad}/protokoll?art=${art}`);
    protokoll.textContent = text.trim() || 'Noch nichts aufgezeichnet.';
    protokoll.scrollTop = protokoll.scrollHeight;
  };
  protokoll.hidden = true;
  if (s.laeuft || (s.fehler && s.bau.art !== 'statisch')) zeigeProtokoll('bau').catch(() => {});
  const protokolle = s.bau.art !== 'statisch' && h('section.breit', {}, h('h2', {}, 'Protokoll'), h('div.reihe', { style: 'margin-bottom: 16px' },
    h('button.knopf.klein', { type: 'button', onclick: () => zeigeProtokoll('bau') }, 'Vom Bauen'),
    s.app && h('button.knopf.klein', { type: 'button', onclick: () => zeigeProtokoll('app') }, 'Von der App')), protokoll);

  const versionen = s.versionen.map((v) => h('li', {}, h('div.zeile', {},
    h('span', {}, h('strong', {}, wann(v.zeit).replace(/^./, (c) => c.toUpperCase())), h('br'), h('span.leise', {}, v.text)),
    v.id === s.aktuell ? h('strong', {}, s.online ? 'Jetzt online' : 'Ausgewählt')
      : h('button.knopf.klein', { type: 'button', onclick: (e) => mache(e.target, 'Moment …', platz, async () => {
        await api('POST', `${pfad}/zurueckholen`, { version: v.id });
        await zeige();
        sag('Diese Version ist jetzt eingestellt.');
      }) }, 'Zurückholen'))));

  return () => rahmen('Seiten', h('main', {},
    h('div.spalten', {}, h('div.breit', {}, vorschau(s)),
      h('div.stapel', {}, h('h1', {}, s.name), h('a', { href: s.url, target: '_blank', rel: 'noopener', style: 'font-size: 21px; font-weight: 700; overflow-wrap: anywhere' }, s.adresse),
        stand(s), platz, s.laeuft && s.aktuell && h('p.stand.arbeitet', {}, `Die Seite ${s.laeuft} …`), !s.laeuft && s.fehler && h('p.meldung', {}, `${s.aktuell ? 'Die letzte Änderung konnte nicht übernommen werden. ' : ''}${s.fehler}`),
        s.online && s.aktuell && h('a.knopf.haupt', { href: s.url, target: '_blank', rel: 'noopener' }, 'Seite öffnen'),
        aktualisieren, hochladen, h('button.knopf', { type: 'button', onclick: () => { formular.hidden = !formular.hidden; if (!formular.hidden) name.focus(); } }, 'Name oder Adresse ändern'), formular, neustart, s.aktuell && schalter)),
    protokolle && h('div.spalten', {}, protokolle),
    h('div.spalten', {}, h('div.breit.stapel', { style: 'gap: 40px' }, h('section', {}, h('h2', {}, 'Frühere Versionen'), versionen.length ? h('ul.liste', {}, versionen) : h('p.leise', {}, 'Noch keine.')), h('section', {}, h('h2', {}, 'Technik'), planForm)),
      h('section', {}, h('h2', {}, 'Herkunft'),
        github ? h('p', {}, 'Die Dateien kommen von GitHub aus ', h('a', { href: `https://github.com/${s.quelle.repo}`, target: '_blank', rel: 'noopener' }, s.quelle.repo), '. Änderungen dort erscheinen nach etwa zwei Minuten hier.')
          : h('p', {}, 'Die Dateien hast du von deinem Computer hochgeladen.'),
        h('button.link.rot', { type: 'button', onclick: () => rueckfrage(`„${s.name}“ löschen?`, `${s.adresse} ist danach nicht mehr erreichbar, und alle Versionen hier sind weg.${s.app ? ' Auch in der App hochgeladene Dateien gehen verloren.' : ''}${github ? ' Das Projekt auf GitHub bleibt erhalten.' : ''}`, 'Ja, löschen', async () => {
          await api('DELETE', pfad);
          location.hash = '#/';
        }) }, 'Seite löschen')))));
}

// ---------- Datenbanken ----------

const groesse = (b) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toLocaleString('de-AT', { maximumFractionDigits: 1 })} MB`);

function dbStand(d) {
  if (d.schritt) return h('span.stand.arbeitet', {}, d.bereit ? `Datenbank ${d.schritt} …` : /…$|\d$/.test(d.schritt) ? d.schritt : `${d.schritt.charAt(0).toUpperCase()}${d.schritt.slice(1)} …`);
  if (!d.bereit) return h('span.stand.warnung.rot', {}, 'Nicht fertig geworden');
  return h('span.stand.leise', {}, d.letzteSicherung ? `Läuft, gesichert ${wann(d.letzteSicherung)}` : 'Läuft');
}

function dbSpaeter() {
  const ort = location.hash;
  setTimeout(() => { if (location.hash === ort && status.angemeldet && !document.querySelector('dialog')) zeige(true); }, 2000);
}

async function datenbankListe() {
  const alle = await api('GET', 'datenbanken');
  if (alle.some((d) => d.schritt)) dbSpaeter();
  return () => rahmen('Datenbanken', h('main', {}, h('div.reihe', { style: 'justify-content: space-between; margin-bottom: 32px' }, h('h1', {}, 'Datenbanken'), h('a.knopf.haupt', { href: '#/neuedatenbank' }, 'Neue Datenbank')),
    alle.length ? h('ul.liste', {}, alle.map((d) => h('li', {}, h('a.zeile.dbzeile', { href: `#/datenbank/${d.id}` }, h('span', {}, h('strong', {}, d.name), h('br'), h('span.leise', {}, `${DB_ARTEN[d.art]}${d.apps.length ? `, benutzt von ${d.apps.map((a) => a.name).join(', ')}` : ''}`)), dbStand(d)))))
      : h('p', {}, 'Hier legst du Datenbanken für deine Apps an, oder du holst bestehende von Supabase herüber.')));
}

async function neueDatenbank() {
  const platz = meldung();
  const name = h('input', { id: 'dbname', required: true, maxlength: '30', autocapitalize: 'none', autocomplete: 'off', spellcheck: false, oninput: () => { name.value = alsAdresse(name.value).replace(/-/g, ''); } });
  const wahl = (wert, titel, text, an) => h('label', {}, h('input', { type: 'radio', name: 'art', value: wert, checked: an, onchange: () => { umzug.hidden = wert !== 'umzug'; } }), h('span', {}, h('strong', {}, titel), h('small', {}, text)));
  const quelle = h('input', { id: 'quelle', type: 'password', autocomplete: 'off', placeholder: 'postgresql://…' });
  const dienst = h('input', { id: 'dienst', type: 'password', autocomplete: 'off' });
  const umzug = h('div.stapel', {},
    h('div.feld', {}, h('label', { for: 'quelle' }, 'Verbindungsadresse'), quelle, h('p.leise', {}, 'In Supabase oben auf „Connect“ klicken und „Session pooler“ kopieren. Setze statt [YOUR-PASSWORD] das Datenbank-Passwort ein.')),
    h('div.feld', {}, h('label', { for: 'dienst' }, 'Schlüssel „service_role“ oder „Secret key“'), dienst, h('p.leise', {}, 'In Supabase unter Project Settings, API Keys. Nur nötig, wenn dort auch Dateien gespeichert sind.')),
    h('p.leise', {}, 'Übernommen werden Tabellen, Inhalte, Zugriffsregeln, Benutzer mit ihren Passwörtern und Dateien. In Supabase wird nichts verändert oder gelöscht.'));
  const form = h('form.stapel', { onsubmit: (e) => {
    e.preventDefault();
    mache(e.submitter, 'Einen Moment …', platz, async () => {
      const art = new FormData(form).get('art');
      if (art === 'umzug' && /\[YOUR-PASSWORD\]/i.test(quelle.value)) throw new Error('Ersetze [YOUR-PASSWORD] durch das Datenbank-Passwort aus Supabase.');
      const d = await api('POST', 'datenbanken', { name: name.value, art: art === 'umzug' ? 'supabase' : art, ...(art === 'umzug' && { umzug: { quelle: quelle.value.trim(), dienstSchluessel: dienst.value.trim() } }) });
      location.hash = `#/datenbank/${d.id}`;
    });
  } }, h('div.auswahl', { role: 'radiogroup', 'aria-label': 'Art der Datenbank' },
    wahl('umzug', 'Von Supabase herüberholen', 'Kopiert ein bestehendes Projekt samt Benutzern und Dateien', true),
    wahl('supabase', 'Neu, mit Supabase-Schnittstelle', 'Für Apps, die supabase-js benutzen: Datenbank, Login und Dateispeicher'),
    wahl('postgres', 'Neu, PostgreSQL', 'Nur die Datenbank'),
    wahl('mariadb', 'Neu, MySQL / MariaDB', 'Nur die Datenbank, zum Beispiel für PHP')), umzug,
  h('div.feld', {}, h('label', { for: 'dbname' }, 'Name'), name, h('p.leise', {}, 'Kleinbuchstaben und Zahlen, zum Beispiel: schallplatten')), platz, h('button.knopf.haupt', {}, 'Datenbank anlegen'));
  return () => rahmen('Datenbanken', h('main', { style: 'max-width: 760px' }, h('h1', { style: 'margin-bottom: 32px' }, 'Neue Datenbank'), form));
}

function csv(text, trenner) {
  if (trenner === '\t') return text.trimEnd().split('\n').map((z) => z.split('\t'));
  const zeilen = [[]];
  let feld = '', drin = false;
  for (let i = 0; i < text.length; i++) {
    const z = text[i];
    if (drin) { if (z !== '"') feld += z; else if (text[i + 1] === '"') { feld += z; i++; } else drin = false; }
    else if (z === '"') drin = true;
    else if (z === ',') { zeilen.at(-1).push(feld); feld = ''; }
    else if (z === '\n') { zeilen.at(-1).push(feld); feld = ''; zeilen.push([]); }
    else feld += z;
  }
  return zeilen.slice(0, -1);
}

function geheim(text, wert) {
  const feld = h('code', {}, '••••••••••••');
  const knopf = h('button.knopf.klein', { type: 'button', onclick: async () => {
    feld.textContent = wert;
    try { await navigator.clipboard.writeText(wert); knopf.textContent = 'Kopiert'; } catch { knopf.textContent = 'Sichtbar'; }
  } }, 'Zeigen und kopieren');
  return h('li', {}, h('div.zeile', {}, h('span', {}, h('span.leise', {}, text), h('br'), feld), knopf));
}

async function datenbank(id) {
  const pfad = `datenbanken/${id}`;
  const d = await api('GET', pfad);
  if (d.schritt) dbSpaeter();
  const loeschen = h('button.link.rot', { type: 'button', onclick: () => rueckfrage(`Datenbank „${d.name}“ löschen?`, 'Alle Inhalte und alle Sicherungen auf diesem Server sind danach weg. Das lässt sich nicht rückgängig machen.', 'Ja, löschen', async () => { await api('DELETE', pfad); location.hash = '#/datenbanken'; }) }, 'Datenbank löschen');
  const kopf = [h('h1', {}, d.name), h('p', { style: 'margin: 8px 0' }, DB_ARTEN[d.art]), dbStand(d)];
  if (!d.bereit) return () => rahmen('Datenbanken', h('main.stapel', {}, kopf, !d.schritt && [h('p.meldung', {}, d.fehler ?? 'Das Anlegen wurde unterbrochen.'), h('p', {}, 'Lösche sie und lege sie neu an.'), loeschen]));

  const [tabellen, sicherungen] = d.schritt ? [[], []] : await Promise.all([api('GET', `${pfad}/tabellen`), api('GET', `${pfad}/sicherungen`)]);
  const platz = meldung();
  const ergebnis = h('div.tabelle');
  const sql = h('textarea', { id: 'sql', rows: '5', spellcheck: false, autocapitalize: 'none' });
  const sqlPlatz = meldung();
  const ausfuehren = h('button.knopf.klein', { style: 'align-self: flex-start' }, 'Ausführen');
  const frage = async (text) => {
    const r = await api('POST', `${pfad}/abfrage`, { sql: text });
    const zeilen = r.text.trim() ? csv(r.text.endsWith('\n') ? r.text : r.text + '\n', r.trenner) : [];
    ergebnis.replaceChildren(zeilen.length ? h('table', {}, h('thead', {}, h('tr', {}, zeilen[0].map((x) => h('th', {}, x)))), h('tbody', {}, zeilen.slice(1, 501).map((z) => h('tr', {}, z.map((x) => h('td', {}, x.length > 300 ? x.slice(0, 300) + ' …' : x)))))) : h('p.leise', {}, 'Erledigt, ohne Ergebniszeilen.'));
    if (zeilen.length > 501) ergebnis.append(h('p.leise', {}, `Gezeigt werden 500 von ${zeilen.length - 1} Zeilen.`));
  };
  const q = d.art === 'mariadb' ? (n) => '`' + n.replace(/`/g, '``') + '`' : (n) => '"' + n.replace(/"/g, '""') + '"';
  const offen = tabellen.filter((t) => t.offen);

  const datei = h('input', { type: 'file', accept: '.sql,.gz', hidden: true, onchange: () => {
    const [f] = datei.files;
    if (f) rueckfrage('Datei einspielen?', d.supabase ? `Die Befehle aus „${f.name}“ werden ausgeführt. Vorher wird der jetzige Stand gesichert.` : `„${f.name}“ ersetzt alles, was jetzt in der Datenbank ist. Vorher wird der jetzige Stand gesichert.`, 'Einspielen', async () => { await api('PUT', `${pfad}/sql`, f); await zeige(); });
    datei.value = '';
  } });
  const sichere = h('button.knopf.klein', { type: 'button', onclick: () => mache(sichere, 'Sichere …', platz, async () => { await api('POST', `${pfad}/sichern`, {}); await zeige(); }) }, 'Jetzt sichern');
  const registrierung = d.supabase && h('button.knopf.klein', { type: 'button', onclick: () => mache(registrierung, 'Moment …', platz, async () => { await api('POST', `${pfad}/anmeldung`, { an: !d.supabase.anmeldung }); await zeige(); }) }, d.supabase.anmeldung ? 'Registrierung sperren' : 'Registrierung erlauben');

  return () => rahmen('Datenbanken', h('main', {}, kopf, platz,
    offen.length > 0 && h('p.meldung', { style: 'margin-top: 20px' }, `Ohne Zugriffsregeln (RLS), also für jeden im Internet les- und änderbar: ${offen.map((t) => t.name).join(', ')}.`),
    h('div.spalten', { style: 'margin-top: 40px' },
      h('section.breit', {}, h('h2', {}, 'Tabellen'), tabellen.length ? h('div.reihe', {}, tabellen.map((t) => h('button.knopf.klein', { type: 'button', onclick: () => { sql.value = `SELECT * FROM ${q(t.name)} LIMIT 100;`; mache(ausfuehren, 'Läuft …', sqlPlatz, () => frage(sql.value)); } }, t.name))) : h('p.leise', {}, 'Noch keine.'),
        h('form.stapel', { style: 'margin-top: 24px', onsubmit: (e) => { e.preventDefault(); mache(ausfuehren, 'Läuft …', sqlPlatz, () => frage(sql.value)); } }, h('div.feld', {}, h('label', { for: 'sql' }, 'SQL-Befehl'), sql), sqlPlatz, ausfuehren), ergebnis),
      h('div.stapel', { style: 'gap: 40px' },
        h('section', {}, h('h2', {}, 'Sicherungen'), h('p.leise', { style: 'margin-bottom: 14px' }, `Jeden Tag automatisch, die letzten 14 bleiben.${d.supabase ? ' Dateien aus dem Dateispeicher sind nicht dabei.' : ''}`), h('div.reihe', {}, sichere, h('button.knopf.klein', { type: 'button', onclick: () => datei.click() }, 'SQL-Datei einspielen'), datei),
          h('ul.liste', { style: 'margin-top: 16px' }, sicherungen.map((b) => h('li', {}, h('div.zeile', {}, h('span', {}, wann(b.zeit).replace(/^./, (c) => c.toUpperCase()), h('br'), h('a', { href: `/api/${pfad}/herunterladen?datei=${encodeURIComponent(b.datei)}` }, `Herunterladen (${groesse(b.groesse)})`)),
            h('button.knopf.klein', { type: 'button', onclick: () => rueckfrage('Diese Sicherung zurückholen?', 'Alles, was seitdem dazugekommen ist, geht verloren.', 'Zurückholen', async () => { await api('POST', `${pfad}/zurueckholen`, { datei: b.datei }); await zeige(); }) }, 'Zurückholen')))))),
        d.supabase && h('section', {}, h('h2', {}, 'Login der Apps'), h('p.leise', { style: 'margin-bottom: 14px' }, d.supabase.anmeldung ? 'Neue Benutzer können sich selbst registrieren. E-Mails verschickt die Zentrale nicht, „Passwort vergessen“ in deinen Apps geht daher noch nicht.' : 'Neue Benutzer können sich nicht registrieren, bestehende melden sich normal an.'), registrierung),
        h('section', {}, h('h2', {}, 'Zugangsdaten'), h('p.leise', {}, 'Apps, bei denen du diese Datenbank auswählst, bekommen sie von selbst.'), h('ul.liste', { style: 'margin-top: 14px' },
          d.supabase && [h('li', {}, h('span.leise', {}, 'Supabase-Adresse'), h('br'), h('code', {}, d.supabase.url)), geheim('Schlüssel „anon“', d.supabase.anon), geheim('Schlüssel „service_role“', d.supabase.service)],
          h('li', {}, h('span.leise', {}, 'Server, Port, Name und Benutzer'), h('br'), h('code', {}, `${d.zugang.host}, ${d.zugang.port}, ${d.zugang.name}, ${d.zugang.benutzer}`)), geheim('Passwort', d.zugang.passwort)), loeschen)))));
}

// ---------- Einstellungen ----------

function qrBild(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let pfad = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) pfad += `M${x} ${y}h1v1h-1z`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: `-3 -3 ${n + 6} ${n + 6}`, width: 240, height: 240, role: 'img', 'aria-label': 'QR-Code für die Authenticator-App' })) svg.setAttribute(k, v);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', pfad);
  svg.append(p);
  return svg;
}

async function einstellungen() {
  const [e, seiten] = await Promise.all([api('GET', 'einstellungen'), api('GET', 'seiten')]);
  const zeile = (titel, text, felder, senden, fertig = 'Gespeichert.') => {
    const platz = meldung();
    const form = h('form.stapel', { hidden: true, onsubmit: (ev) => {
      ev.preventDefault();
      mache(ev.submitter, 'Speichere …', platz, async () => {
        const antwort = await senden(Object.fromEntries(new FormData(form)));
        platz.className = 'meldung gut';
        platz.textContent = typeof fertig === 'function' ? fertig(antwort) : fertig;
      });
    } }, felder, platz, h('button.knopf', { style: 'align-self: flex-start' }, 'Speichern'));
    return h('li', {}, h('div.zeile', {}, h('div', {}, h('strong', {}, titel), h('p.leise', {}, text)),
      h('button.knopf', { type: 'button', 'aria-label': `${titel} ändern`, onclick: () => { form.hidden = !form.hidden; } }, 'Ändern')), form);
  };
  const feld = (id, text, attr, hinweis) => h('div.feld', {}, h('label', { for: id }, text), h('input', { id, name: id, ...attr }), hinweis);

  const domain = h('span.leise', { role: 'status' }, 'Wird geprüft …');
  const domainText = h('p.leise', {}, `${e.domain} und alle Adressen darunter.`);
  api('GET', 'domainpruefung').then((d) => {
    const gut = d.haupt && d.unteradressen;
    domain.className = gut ? 'stand' : 'stand warnung rot';
    domain.textContent = gut ? 'Alles in Ordnung' : 'Braucht deine Hilfe';
    if (!gut) domainText.textContent = `Trage beim Anbieter deiner Domain ${[!d.unteradressen && `einen A-Eintrag mit dem Namen *`, !d.haupt && 'einen A-Eintrag für die Domain selbst (Name @)'].filter(Boolean).join(' und ')} ein. Beide zeigen auf dieselbe Adresse wie hq.${e.domain}. Danach kann es eine Stunde dauern.`;
  }).catch(() => { domain.textContent = 'Konnte nicht geprüft werden'; });

  const start = seiten.find((s) => s.id === e.startseite);
  const codeZeile = () => {
    const platz = meldung();
    const inhalt = h('div');
    const knopf = h('button.knopf', { type: 'button', onclick: () => (e.code ? ausschalten() : mache(knopf, 'Moment …', platz, einschalten)) }, e.code ? 'Ausschalten' : 'Einschalten');
    const form = (kinder, text, senden) => {
      const f = h('form.stapel', { onsubmit: (ev) => { ev.preventDefault(); mache(ev.submitter, 'Prüfe …', platz, async () => { await senden(Object.fromEntries(new FormData(f))); status.code = !e.code; await zeige(); }); } }, kinder, h('button.knopf', { style: 'align-self: flex-start' }, text));
      inhalt.replaceChildren(f);
      f.querySelector('input').focus();
    };
    const codeFeld = () => feld('code', 'Code vom Handy', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7', required: true });
    async function einschalten() {
      const { geheimnis, adresse } = await api('POST', 'einstellungen/code-start', {});
      form([h('p', {}, 'Öffne am Handy eine Authenticator-App (zum Beispiel Google Authenticator, oder am iPhone die App „Passwörter“) und scanne dieses Bild. Gib danach den sechsstelligen Code ein, den sie anzeigt.'),
        qrBild(adresse), h('p.leise', {}, 'Ohne Kamera: tippe diesen Schlüssel ein: ', h('code', {}, geheimnis.match(/.{4}/g).join(' '))), codeFeld()], 'Einschalten', (d) => api('POST', 'einstellungen/code-an', d));
    }
    function ausschalten() {
      form([feld('passwort', 'Passwort', { type: 'password', required: true, autocomplete: 'current-password' }), codeFeld()], 'Ausschalten', (d) => api('POST', 'einstellungen/code-aus', d));
    }
    return h('li', {}, h('div.zeile', {}, h('div', {}, h('strong', {}, 'Code vom Handy'), h('p.leise', {}, e.code ? 'Eingeschaltet. Zum Anmelden braucht man Passwort und Handy.' : 'Ausgeschaltet. Mit dem Code kommt niemand hinein, der nur dein Passwort kennt.')), knopf), inhalt, platz);
  };
  return () => rahmen('Einstellungen', h('main.schmal', {}, h('h1', {}, 'Einstellungen'), h('ul.liste.einstellungen', { style: 'margin-top: 32px' },
    h('li', {}, h('div.zeile', {}, h('div', {}, h('strong', {}, 'Domain'), domainText), domain)),
    zeile('GitHub', e.github.name ? `Verbunden mit dem Profil ${e.github.name}.` : 'Noch nicht verbunden.', [
      feld('name', 'Dein GitHub-Name', { value: e.github.name, required: true, autocapitalize: 'none', autocomplete: 'off' }),
      feld('token', 'Zugangsschlüssel (nur für private Projekte)', { type: 'password', autocomplete: 'off', placeholder: e.github.token ? 'Ist gespeichert, leer lassen zum Behalten' : '' },
        h('p.leise', {}, 'Öffentliche Projekte brauchen keinen Schlüssel. Für private erstellst du ihn ', h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'auf GitHub'), ' mit dem Recht „Contents: Read-only“ für alle Projekte.')),
      e.github.token && h('label.reihe', {}, h('input', { type: 'checkbox', name: 'weg', style: 'width: 24px; height: 24px' }), 'Gespeicherten Schlüssel entfernen'),
    ], (d) => api('POST', 'einstellungen/github', { name: d.name, ...(d.weg ? { token: '' } : d.token && { token: d.token }) }),
    (a) => a.anzahl === 1 ? 'Verbunden. 1 Projekt gefunden.' : `Verbunden. ${a.anzahl} Projekte gefunden.`),
    zeile('Startseite', start ? `Wer nur ${e.domain} eingibt, sieht ${start.name}.` : `Wer nur ${e.domain} eingibt, sieht noch nichts.`, [
      h('div.feld', {}, h('label', { for: 'seite' }, `Was soll unter ${e.domain} erscheinen?`),
        h('select', { id: 'seite', name: 'seite' }, h('option', { value: '' }, 'Nichts'), seiten.map((s) => h('option', { value: s.id, selected: s.id === e.startseite }, s.name)))),
    ], (d) => api('POST', 'einstellungen/startseite', d)),
    codeZeile(),
    zeile('Passwort', 'Damit meldest du dich hier an.', [
      feld('alt', 'Jetziges Passwort', { type: 'password', required: true, autocomplete: 'current-password' }),
      feld('neu', 'Neues Passwort (mindestens 10 Zeichen)', { type: 'password', required: true, minlength: '10', autocomplete: 'new-password' }),
    ], (d) => api('POST', 'einstellungen/passwort', d), 'Das neue Passwort gilt ab jetzt. Andere Geräte sind abgemeldet.'),
    h('li', {}, h('strong', {}, 'Letzte Anmeldungen'), h('p.leise', {}, 'Kommt dir eine davon fremd vor, ändere sofort dein Passwort.'), h('ul.liste', { style: 'margin-top: 12px' }, e.anmeldungen.map((a) => h('li', { style: 'padding: 8px 0' }, `${wann(a.zeit).replace(/^./, (c) => c.toUpperCase())}, von ${a.ip}`))))),
    h('button.link', { type: 'button', onclick: async () => { await api('POST', 'abmelden', {}); status.angemeldet = false; location.hash = '#/'; zeige(); } }, 'Abmelden')));
}

// ---------- Anmelden und erster Start ----------

function tor(titel, text, felder, knopf, senden) {
  document.title = titel;
  const platz = meldung();
  const form = h('form.stapel', { onsubmit: (e) => {
    e.preventDefault();
    mache(e.submitter, 'Moment …', platz, async () => {
      await senden(Object.fromEntries(new FormData(form)));
    });
  } }, h('h1', {}, titel), text && h('p', {}, text), felder.map(([id, label, attr]) => h('div.feld', {}, h('label', { for: id }, label), h('input', { id, name: id, required: true, ...attr }))), platz, felder.length && h('button.knopf.haupt', {}, knopf));
  app.replaceChildren(h('div.hell.tor', {}, form));
  form.querySelector('input')?.focus();
}

const anmelden = () => tor(`HQ ${status.domain}`, null, [['passwort', 'Passwort', { type: 'password', autocomplete: 'current-password' }]], 'Anmelden', async ({ passwort }) => {
  const { codeNoetig } = await api('POST', 'anmelden', { passwort });
  if (!codeNoetig) return drin();
  tor('Code vom Handy', 'Öffne die Authenticator-App und gib den sechsstelligen Code ein.', [['code', 'Code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '7' }]], 'Anmelden', async ({ code }) => {
    await api('POST', 'anmelden', { passwort, code });
    await drin();
  });
});

async function drin() {
  status = await api('GET', 'status');
  await zeige();
}

const ersterStart = (code) => tor(status.eingerichtet ? 'Neues Passwort' : 'Willkommen!', 'Denk dir ein Passwort aus. Damit meldest du dich ab jetzt hier an.', [
  ['passwort', 'Passwort (mindestens 10 Zeichen)', { type: 'password', minlength: '10', autocomplete: 'new-password' }],
], 'Speichern', async ({ passwort }) => {
  await api('POST', 'start', { code, passwort });
  status = await api('GET', 'status');
  const { github } = await api('GET', 'einstellungen');
  if (github.name) location.hash = '#/';
  else githubVerbinden();
});

function githubVerbinden() {
  history.replaceState(null, '', '#/');
  tor('Dein GitHub-Profil', 'Von dort holt die Zentrale deine Webseiten.', [['name', 'GitHub-Name', { autocapitalize: 'none', autocomplete: 'off' }]], 'Verbinden', async (d) => {
    await api('POST', 'einstellungen/github', d);
    await zeige();
  });
  app.querySelector('form').append(h('button.link', { type: 'button', onclick: () => zeige() }, 'Später'));
}

// ---------- Wegweiser ----------

let lauf = 0;
async function zeige(ruhig) {
  const dieser = ++lauf;
  const [, ort, id] = location.hash.split('/');
  try {
    status ??= await api('GET', 'status');
    if (ort === 'start') return ersterStart(id);
    if (!status.eingerichtet) return tor('Fast fertig', 'Öffne den Link, den dir die Installation angezeigt hat. Mit ./passwort-vergessen.sh bekommst du am Server einen neuen.', []);
    if (!status.angemeldet) return anmelden();
    const alt = hoster;
    hoster = new ResizeObserver((e) => { for (const { target } of e) target.lastElementChild.style.transform = `scale(${target.clientWidth / 1280})`; });
    const ansicht = await (ort === 'neu' ? neu() : ort === 'seite' ? einzeln(id) : ort === 'einstellungen' ? einstellungen() : ort === 'datenbanken' ? datenbankListe() : ort === 'neuedatenbank' ? neueDatenbank() : ort === 'datenbank' ? datenbank(id) : uebersicht());
    if (dieser !== lauf) return;
    alt?.disconnect();
    const oben = scrollY;
    ansicht();
    if (ruhig === true) scrollTo(0, oben);
  } catch (e) {
    if (dieser !== lauf || (status && !status.angemeldet)) return;
    app.replaceChildren(h('main.stapel', {}, h('h1', {}, 'Das hat nicht geklappt'), h('p.meldung', {}, e.message), h('div.reihe', {}, h('button.knopf', { type: 'button', onclick: () => zeige() }, 'Noch einmal versuchen'), h('a.knopf', { href: '#/' }, 'Zur Übersicht'))));
  }
}
addEventListener('hashchange', () => zeige());
zeige();

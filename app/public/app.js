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
  const bild = h('div.bild', {}, seite.online ? '' : 'Offline');
  if (!seite.online) return bild;
  const rahmen = h('iframe', { title: `Vorschau von ${seite.name}`, loading: 'lazy', tabindex: '-1', sandbox: 'allow-scripts allow-same-origin', src: seite.url });
  bild.append(rahmen);
  hoster.observe(bild);
  return bild;
}

function stand(seite, lang = true) {
  if (!seite.online) return h('span.stand.aus.leise', {}, 'Offline');
  if (seite.fehler) return h('span.stand.warnung.rot', {}, 'Online, aber die letzte Änderung fehlt');
  const v = seite.versionen.find((x) => x.id === seite.aktuell);
  return h('span.stand.leise', {}, lang && v ? `Online, aktualisiert ${wann(v.zeit)}` : 'Online');
}

function rahmen(aktiv, inhalt, hell = false) {
  const punkt = (text, ziel) => h('a', { href: ziel, 'aria-current': text === aktiv && 'page' }, text);
  app.replaceChildren(
    h(hell ? 'header.hell' : 'header', {}, h('a.name', { href: '#/' }, `HQ ${status.domain}`), punkt('Seiten', '#/'), punkt('Einstellungen', '#/einstellungen')),
    ...[inhalt].flat());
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
  const online = seiten.filter((s) => s.online).length;
  const titel = !seiten.length ? 'Hier entstehen deine Seiten.'
    : online === seiten.length ? (online === 1 ? 'Deine Seite ist online.' : `Deine ${online} Seiten sind online.`)
    : `${online} von ${seiten.length} Seiten sind online.`;
  seiten.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return () => rahmen('Seiten', [
    h('section.hell.oben', {}, h('h1', {}, titel), h('a.knopf.haupt', { href: '#/neu' }, 'Neue Seite anlegen')),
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

// ---------- Neue Seite ----------

async function neu() {
  const [vorhandene, projekte] = await Promise.all([api('GET', 'seiten'), api('GET', 'projekte').catch((e) => e)]);
  const schonDa = new Set(vorhandene.map((s) => s.quelle.repo));
  const adressen = new Set([...vorhandene.map((s) => s.sub), 'hq', 'www']);
  let repo = null, dateien = null, name = '', selbstGetippt = false, vonGithub = !(projekte instanceof Error);

  const adresse = h('input', { id: 'adresse', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxlength: '63', oninput: () => { selbstGetippt = true; const p = adresse.selectionStart, l = adresse.value.length; adresse.value = alsAdresse(adresse.value); const n = p + adresse.value.length - l; adresse.setSelectionRange(n, n); pruefe(); } });
  const frei = h('p', { 'aria-live': 'polite' });
  const platz = meldung();
  const los = h('button.knopf.haupt', { type: 'button', onclick: () => mache(los, 'Einen Moment …', platz, async () => {
    const daten = { name, sub: adresse.value.replace(/-+$/, '') };
    if (vonGithub) daten.repo = repo;
    else daten.upload = await schickeDateien(dateien, (t) => { los.textContent = t; });
    geschafft(await api('POST', 'seiten', daten));
  }) }, 'Seite online stellen');

  function pruefe() {
    const wert = adresse.value.replace(/-+$/, '');
    const besetzt = adressen.has(wert);
    frei.className = !wert ? 'leise' : besetzt ? 'stand warnung rot' : 'stand';
    frei.textContent = !wert ? 'Zum Beispiel: schallplatten' : besetzt ? 'Diese Adresse ist schon vergeben.' : 'Diese Adresse ist frei.';
    los.disabled = !wert || besetzt || !(vonGithub ? repo : dateien);
  }
  function waehle(n) {
    name = alsName(n);
    if (!selbstGetippt || !adresse.value) adresse.value = alsAdresse(name).replace(/-+$/, '');
    pruefe();
  }

  const auswahl = h('div.auswahl', { role: 'radiogroup', 'aria-label': 'GitHub-Projekt' });
  const suche = h('input.suche', { type: 'search', placeholder: 'Projekt suchen', 'aria-label': 'Projekt suchen', oninput: () => fuelle() });
  function fuelle() {
    const treffer = projekte.filter((p) => p.name.toLowerCase().includes(suche.value.toLowerCase().trim()));
    auswahl.replaceChildren(...treffer.map((p) => h('label', {},
      h('input', { type: 'radio', name: 'projekt', checked: p.repo === repo, onchange: () => { repo = p.repo; waehle(p.name); } }),
      h('span', {}, h('strong', {}, p.name), h('small', {}, `${p.geaendert ? `Geändert ${wann(p.geaendert)}` : 'Noch leer'}${schonDa.has(p.repo) ? ', schon online' : ''}`)))));
    if (!treffer.length) auswahl.append(h('p.leise', {}, projekte.length ? 'Kein Projekt mit diesem Namen.' : 'In deinem GitHub-Profil gibt es noch keine Projekte.'));
  }
  const github = h('div.stapel');
  if (projekte instanceof Error) github.append(h('p.meldung', {}, projekte.message), h('a', { href: '#/einstellungen' }, 'Zu den Einstellungen'));
  else {
    if (projekte.length > 6) github.append(suche);
    github.append(auswahl);
    fuelle();
  }
  const computer = ablage((d, n) => { dateien = d; waehle(n); });
  const knoepfe = [['Von GitHub', true], ['Vom Computer', false]].map(([text, wert]) => h('button', { type: 'button', onclick: () => { vonGithub = wert; reiter(); } }, text));
  const hinweis = h('p.leise', {}, 'Wenn du die Dateien später auf GitHub änderst, übernimmt die Seite das von selbst.');
  function reiter() {
    hinweis.hidden = !vonGithub;
    knoepfe[0].setAttribute('aria-pressed', vonGithub);
    knoepfe[1].setAttribute('aria-pressed', !vonGithub);
    github.hidden = !vonGithub;
    computer.hidden = vonGithub;
    pruefe();
  }
  reiter();

  return () => rahmen('Seiten', h('main', {}, h('h1', {}, 'Neue Seite anlegen'), h('div.spalten', { style: 'margin-top: 36px' },
    h('section', {}, h('h2', {}, 'Welche Seite?'), h('div.reiter', {}, knoepfe), github, computer),
    h('section.stapel', {}, h('label', { for: 'adresse' }, h('h2', { style: 'margin: 0' }, 'Unter welcher Adresse?')),
      h('div.adressfeld', {}, adresse, h('span', {}, '.' + status.domain)), frei, los, platz, hinweis))));
}

function geschafft(seite) {
  rahmen('Seiten', h('main', {}, h('div.hell.geschafft', {}, h('h1', {}, seite.adresse, h('br'), 'ist online.'),
    h('p', {}, 'Beim allerersten Öffnen kann es ein paar Sekunden dauern, weil das Sicherheitszertifikat geholt wird.'),
    h('div.reihe', {}, h('a.knopf.haupt', { href: seite.url, target: '_blank', rel: 'noopener' }, 'Seite öffnen'),
      h('a.knopf', { href: `#/seite/${seite.id}` }, 'Verwalten'), h('button.knopf', { type: 'button', onclick: zeige }, 'Noch eine anlegen')))));
}

// ---------- Eine Seite ----------

async function einzeln(id) {
  const s = await api('GET', `seiten/${id}`);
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
    await api('POST', `${pfad}/aktualisieren`, { upload });
    await zeige();
    sag('Die neuen Dateien sind online.');
  }));
  hochladen.hidden = true;

  const aktualisieren = h('button.knopf', { type: 'button', onclick: () => {
    if (!github) { hochladen.hidden = !hochladen.hidden; return; }
    mache(aktualisieren, 'Schaue nach …', platz, async () => {
      const { neu } = await api('POST', `${pfad}/aktualisieren`, {});
      await zeige();
      sag(neu ? 'Die Seite ist jetzt auf dem neuesten Stand.' : 'Es gibt nichts Neues, die Seite ist aktuell.');
    });
  } }, github ? 'Jetzt aktualisieren' : 'Neue Dateien hochladen');

  const schalter = h('button.knopf', { type: 'button', onclick: () => mache(schalter, 'Moment …', platz, async () => {
    await api('POST', `${pfad}/${s.online ? 'offline' : 'online'}`, {});
    await zeige();
  }) }, s.online ? 'Offline nehmen' : 'Wieder online stellen');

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
        stand(s), platz, s.fehler && h('p.meldung', {}, `Die letzte Änderung konnte nicht übernommen werden. ${s.fehler}`),
        s.online && h('a.knopf.haupt', { href: s.url, target: '_blank', rel: 'noopener' }, 'Seite öffnen'),
        aktualisieren, hochladen, h('button.knopf', { type: 'button', onclick: () => { formular.hidden = !formular.hidden; if (!formular.hidden) name.focus(); } }, 'Name oder Adresse ändern'), formular, schalter)),
    h('div.spalten', {}, h('section.breit', {}, h('h2', {}, 'Frühere Versionen'), h('ul.liste', {}, versionen)),
      h('section', {}, h('h2', {}, 'Herkunft'),
        github ? h('p', {}, 'Die Dateien kommen von GitHub aus ', h('a', { href: `https://github.com/${s.quelle.repo}`, target: '_blank', rel: 'noopener' }, s.quelle.repo), '. Änderungen dort erscheinen nach etwa zwei Minuten hier.')
          : h('p', {}, 'Die Dateien hast du von deinem Computer hochgeladen.'),
        h('button.link.rot', { type: 'button', onclick: () => rueckfrage(`„${s.name}“ löschen?`, `${s.adresse} ist danach nicht mehr erreichbar, und alle Versionen hier sind weg.${github ? ' Das Projekt auf GitHub bleibt erhalten.' : ''}`, 'Ja, löschen', async () => {
          await api('DELETE', pfad);
          location.hash = '#/';
        }) }, 'Seite löschen')))));
}

// ---------- Einstellungen ----------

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
    zeile('Passwort', 'Damit meldest du dich hier an.', [
      feld('alt', 'Jetziges Passwort', { type: 'password', required: true, autocomplete: 'current-password' }),
      feld('neu', 'Neues Passwort (mindestens 10 Zeichen)', { type: 'password', required: true, minlength: '10', autocomplete: 'new-password' }),
    ], (d) => api('POST', 'einstellungen/passwort', d), 'Das neue Passwort gilt ab jetzt. Andere Geräte sind abgemeldet.')),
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

const anmelden = () => tor(`HQ ${status.domain}`, null, [['passwort', 'Passwort', { type: 'password', autocomplete: 'current-password' }]], 'Anmelden', async (d) => {
  await api('POST', 'anmelden', d);
  status.angemeldet = true;
  await zeige();
});

const ersterStart = (code) => tor(status.eingerichtet ? 'Neues Passwort' : 'Willkommen!', 'Denk dir ein Passwort aus. Damit meldest du dich ab jetzt hier an.', [
  ['passwort', 'Passwort (mindestens 10 Zeichen)', { type: 'password', minlength: '10', autocomplete: 'new-password' }],
], 'Speichern', async ({ passwort }) => {
  await api('POST', 'start', { code, passwort });
  status.angemeldet = true;
  const { github } = await api('GET', 'einstellungen');
  status.eingerichtet = true;
  if (github.name) location.hash = '#/';
  else githubVerbinden();
});

function githubVerbinden() {
  history.replaceState(null, '', '#/');
  tor('Dein GitHub-Profil', 'Von dort holt die Zentrale deine Webseiten.', [['name', 'GitHub-Name', { autocapitalize: 'none', autocomplete: 'off' }]], 'Verbinden', async (d) => {
    await api('POST', 'einstellungen/github', d);
    await zeige();
  });
  app.querySelector('form').append(h('button.link', { type: 'button', onclick: zeige }, 'Später'));
}

// ---------- Wegweiser ----------

let lauf = 0;
async function zeige() {
  const dieser = ++lauf;
  const [, ort, id] = location.hash.split('/');
  try {
    status ??= await api('GET', 'status');
    if (ort === 'start') return ersterStart(id);
    if (!status.eingerichtet) return tor('Fast fertig', 'Öffne den Link, den dir die Installation angezeigt hat. Mit ./passwort-vergessen.sh bekommst du am Server einen neuen.', []);
    if (!status.angemeldet) return anmelden();
    const alt = hoster;
    hoster = new ResizeObserver((e) => { for (const { target } of e) target.lastElementChild.style.transform = `scale(${target.clientWidth / 1280})`; });
    const ansicht = await (ort === 'neu' ? neu() : ort === 'seite' ? einzeln(id) : ort === 'einstellungen' ? einstellungen() : uebersicht());
    if (dieser !== lauf) return;
    alt?.disconnect();
    ansicht();
  } catch (e) {
    if (dieser !== lauf || (status && !status.angemeldet)) return;
    app.replaceChildren(h('main.stapel', {}, h('h1', {}, 'Das hat nicht geklappt'), h('p.meldung', {}, e.message), h('div.reihe', {}, h('button.knopf', { type: 'button', onclick: zeige }, 'Noch einmal versuchen'), h('a.knopf', { href: '#/' }, 'Zur Übersicht'))));
  }
}
addEventListener('hashchange', zeige);
zeige();

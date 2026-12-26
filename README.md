# HQ: deine eigene Hosting-Zentrale

Stellt Webseiten auf deinem eigenen Server online, ohne Netlify. Du bedienst alles im Browser unter `hq.deine-domain.at`. Jede Seite bekommt eine eigene Adresse, zum Beispiel `schallplatten.deine-domain.at`.

## Was du damit machst

- **Neue Seite anlegen:** Projekt aus deinem GitHub-Profil wählen (oder einen Ordner, eine ZIP- oder HTML-Datei vom Computer), Adresse prüfen, auf „Seite online stellen“ klicken.
- **Seite ändern:** Lade die neuen Dateien auf GitHub hoch. Die Zentrale schaut alle zwei Minuten nach und übernimmt sie von selbst.
- **Fehler gemacht?** Unter „Frühere Versionen“ holst du einen der letzten Stände zurück.
- **Apps:** Braucht ein Projekt mehr als fertige Dateien (Node.js, PHP, Python, React, Vite oder ein eigenes Dockerfile), erkennt die Zentrale das und schlägt einen Bauplan vor. Du kannst ihn übernehmen oder ändern.
- **Datenbanken:** PostgreSQL und MySQL/MariaDB anlegen, ansehen, sichern und zurückholen. Braucht eine App eine Datenbank, legt die Zentrale sie beim Anlegen gleich mit an und verbindet beides.
- **Weg von Supabase:** Ein Supabase-Projekt samt Benutzern und Dateien herüberholen, siehe unten.
- Außerdem: Adresse ändern, offline nehmen, löschen, und festlegen, welche Seite unter der Hauptdomain erscheint.

HTTPS richtet sich für jede Adresse automatisch ein.

## Installieren

Du brauchst:

1. **Einen Linux-Server** mit Ubuntu 22.04 oder neuer (oder Debian), auf dem noch kein anderer Webserver läuft. Am einfachsten ist ein kleiner gemieteter Server. Ein Gerät zu Hause geht auch, wenn dein Anschluss eine öffentliche IPv4-Adresse hat und der Router die Ports 80 und 443 dorthin weiterleitet. Für Webseiten reicht 1 GB Arbeitsspeicher, für Apps und Datenbanken nimm mindestens 4 GB.
2. **Eine Domain**, deren DNS-Einträge du ändern kannst.

Ubuntu 20.04 bekommt keine normalen Updates mehr, und Docker unterstützt es nicht mehr. Aktualisiere so einen Server vorher.

Dann auf dem Server:

```bash
git clone https://github.com/PuffyBooy/H-be-HQ.git hq
cd hq
sudo ./installieren.sh
```

Das Skript installiert bei Bedarf Docker, fragt nach der Domain und zeigt dir am Ende zwei Dinge:

- **die zwei DNS-Einträge**, die du beim Anbieter deiner Domain einträgst (`@` und `*`, beide auf die Adresse des Servers),
- **einen Link**, über den du dein Passwort festlegst und dein GitHub-Profil verbindest.

## Regeln für die Webseiten

- Die Startseite heißt `index.html`. Gibt es nur eine einzige HTML-Datei, wird sie automatisch zur Startseite.
- Die Dateien dürfen auch in einem Unterordner wie `public`, `dist` oder `docs` liegen.
- Eine eigene `404.html` wird verwendet, und `/kontakt` öffnet `kontakt.html`.
- Netlify-Extras wie Formulare, Functions und `_redirects` gibt es hier nicht.

Private GitHub-Projekte gehen mit einem Zugangsschlüssel, den du in den Einstellungen einträgst.

## Regeln für Apps

- Eine App muss auf dem Port antworten, der im Bauplan steht. Sie bekommt ihn auch als `PORT`.
- Die Zugangsdaten der gewählten Datenbank bekommt sie von selbst, unter den üblichen Namen (`DATABASE_URL`, `DB_HOST`, `DB_USER`, `DB_PASS`, `DB_NAME` und andere).
- Bei jeder neuen Version wird alles ersetzt. Ordner mit hochgeladenen Dateien trägst du im Bauplan unter „Ordner, die erhalten bleiben“ ein.
- Startet eine neue Version nicht, bleibt die alte online, und im Protokoll steht der Grund.

## Von Supabase umziehen

1. **Datenbanken → Neue Datenbank → Von Supabase herüberholen.** Du brauchst die Verbindungsadresse aus Supabase und, wenn dort Dateien liegen, den Schlüssel `service_role`. Die Zentrale zeigt, wo beides steht.
2. **Neue Seite anlegen**, Projekt wählen und die umgezogene Datenbank dazu. Adresse und Schlüssel von Supabase werden dabei ersetzt, auf GitHub ändert sich nichts.
3. Prüfe die App in Ruhe. In Supabase wird nichts verändert, lösche es dort erst, wenn alles läuft.

Übernommen werden Tabellen, Inhalte, Zugriffsregeln, Benutzer mit ihren Passwörtern und Dateien. Zwischen Umzug und Umstellung Geändertes fehlt, also am besten beides direkt hintereinander machen.

Nicht dabei sind Realtime, Edge Functions, die Anmeldung über Google und Ähnliches, und der E-Mail-Versand. „Passwort vergessen“ in den Apps geht daher nicht.

## Sicherheit

- Ein Passwort mit mindestens 10 Zeichen schützt die Zentrale. Schalte in den Einstellungen zusätzlich den **Code vom Handy** ein, dann reicht ein gestohlenes Passwort nicht.
- Nach 10 falschen Versuchen ist die Anmeldung für 15 Minuten gesperrt. Die letzten Anmeldungen stehen in den Einstellungen.
- Datenbanken sind aus dem Internet nicht direkt erreichbar. Bei Datenbanken mit Supabase-Schnittstelle schützen die Zugriffsregeln (RLS), genau wie bei Supabase. Tabellen ohne Regeln meldet die Zentrale.
- Apps laufen getrennt vom Server und von der Zentrale. Der Code kommt trotzdem auf deinen Rechner, also stell nur Projekte online, denen du vertraust.

## Pflege

| Was | Befehl im Ordner `hq` |
| --- | --- |
| Auf den neuesten Stand bringen | `sudo ./installieren.sh` |
| Passwort vergessen oder Handy verloren | `sudo ./passwort-vergessen.sh` |
| Nachsehen, was los ist | `sudo docker compose logs --tail 50` |
| Einstellungen sichern | `sudo docker compose cp hq:/data/zustand.json .` |

`zustand.json` enthält auch den GitHub-Schlüssel, also gut aufheben. Seiten, die du vom Computer hochgeladen hast, liegen nur auf dem Server. Behalte davon das Original.

Datenbanken werden jeden Tag gesichert, die letzten 14 Stände bleiben. Diese Sicherungen liegen auf demselben Server. Lade wichtige ab und zu herunter. Hochgeladene Dateien der Apps und des Supabase-Dateispeichers sind nicht dabei, dafür brauchst du die Sicherung deines Serveranbieters.

## Für Entwickler

- `app/`: Oberfläche und API, Node.js ohne weitere Pakete. Tests: `cd app && npm test` (braucht Node 22 und git).
- `app/werk.js`: der einzige Teil mit Zugriff auf Docker. Baut Apps und verwaltet Datenbanken, ist nur intern erreichbar.
- `Caddyfile`: liefert die Seiten aus und holt Zertifikate, aber nur für Adressen, die in der Zentrale angelegt sind.
- Jede Änderung wird als neue Version unter `versionen/` abgelegt. `live/<adresse>` ist ein Verweis darauf und wird in einem Schritt getauscht. Fällt die Oberfläche aus, bleiben die Seiten online.
- Die Schrift Hanken Grotesk steht unter der SIL Open Font License (`app/public/schrift-lizenz.txt`). Der QR-Code kommt von qrcode-generator (MIT, Kazuhiko Arase, `app/public/qr.mjs`).

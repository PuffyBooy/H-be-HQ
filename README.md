# HQ: deine eigene Hosting-Zentrale

Stellt Webseiten auf deinem eigenen Server online, ohne Netlify. Du bedienst alles im Browser unter `hq.deine-domain.at`. Jede Seite bekommt eine eigene Adresse, zum Beispiel `schallplatten.deine-domain.at`.

## Was du damit machst

- **Neue Seite anlegen:** Projekt aus deinem GitHub-Profil wählen (oder einen Ordner, eine ZIP- oder HTML-Datei vom Computer), Adresse prüfen, auf „Seite online stellen“ klicken.
- **Seite ändern:** Lade die neuen Dateien auf GitHub hoch. Die Zentrale schaut alle zwei Minuten nach und übernimmt sie von selbst.
- **Fehler gemacht?** Unter „Frühere Versionen“ holst du einen der letzten Stände zurück.
- Außerdem: Adresse ändern, offline nehmen, löschen, und festlegen, welche Seite unter der Hauptdomain erscheint.

HTTPS richtet sich für jede Adresse automatisch ein.

## Installieren

Du brauchst:

1. **Einen Linux-Server** mit Ubuntu oder Debian, auf dem noch kein anderer Webserver läuft. Am einfachsten ist ein kleiner gemieteter Server. Ein Gerät zu Hause geht auch, wenn dein Anschluss eine öffentliche IPv4-Adresse hat und der Router die Ports 80 und 443 dorthin weiterleitet.
2. **Eine Domain**, deren DNS-Einträge du ändern kannst.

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
- Projekte, die erst gebaut werden müssen (React, Vite und Ähnliches), brauchen den fertigen Ordner im Projekt.
- Netlify-Extras wie Formulare, Functions und `_redirects` gibt es hier nicht.

Private GitHub-Projekte gehen mit einem Zugangsschlüssel, den du in den Einstellungen einträgst.

## Pflege

| Was | Befehl im Ordner `hq` |
| --- | --- |
| Auf den neuesten Stand bringen | `sudo ./installieren.sh` |
| Passwort vergessen | `sudo ./passwort-vergessen.sh` |
| Nachsehen, was los ist | `sudo docker compose logs --tail 50` |
| Einstellungen sichern | `sudo docker compose cp hq:/data/zustand.json .` |

`zustand.json` enthält auch den GitHub-Schlüssel, also gut aufheben. Seiten, die du vom Computer hochgeladen hast, liegen nur auf dem Server. Behalte davon das Original.

## Für Entwickler

- `app/`: Oberfläche und API, Node.js ohne weitere Pakete. Tests: `cd app && npm test` (braucht Node 22 und git).
- `Caddyfile`: liefert die Seiten aus und holt Zertifikate, aber nur für Adressen, die in der Zentrale angelegt sind.
- Jede Änderung wird als neue Version unter `versionen/` abgelegt. `live/<adresse>` ist ein Verweis darauf und wird in einem Schritt getauscht. Fällt die Oberfläche aus, bleiben die Seiten online.
- Die Schrift Hanken Grotesk steht unter der SIL Open Font License (`app/public/schrift-lizenz.txt`).

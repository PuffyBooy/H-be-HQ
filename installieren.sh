#!/usr/bin/env bash
# Installiert die Hosting-Zentrale oder bringt sie auf den neuesten Stand.
set -euo pipefail

QUELLE="${QUELLE:-https://github.com/PuffyBooy/H-be-HQ.git}"
ZIEL="${ZIEL:-/opt/hoebe-hq}"

sag() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stopp() { printf '\n\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || stopp "Bitte mit sudo starten: sudo ./installieren.sh"
[ "$(uname -s)" = Linux ] || stopp "Das Skript läuft nur auf einem Linux-Server."

if ! command -v git >/dev/null || ! command -v curl >/dev/null; then
  command -v apt-get >/dev/null || stopp "Bitte installiere zuerst git und curl."
  apt-get update -qq && apt-get install -y -qq git curl ca-certificates
fi

if ! docker compose version >/dev/null 2>&1; then
  sag "Docker wird installiert …"
  curl -fsSL https://get.docker.com -o /tmp/docker-installieren.sh
  sh /tmp/docker-installieren.sh
  rm -f /tmp/docker-installieren.sh
fi

HIER="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")" 2>/dev/null && pwd || true)"
if [ -f "$HIER/docker-compose.yml" ] && [ -d "$HIER/app" ]; then
  cd "$HIER"
elif [ -d "$ZIEL/.git" ]; then
  cd "$ZIEL"
else
  sag "Die Zentrale wird heruntergeladen …"
  git clone --quiet "$QUELLE" "$ZIEL"
  cd "$ZIEL"
fi
if [ -d .git ] && [ -f .env ]; then
  sag "Neueste Fassung wird geholt …"
  git -c safe.directory="$PWD" pull --ff-only --quiet || echo "Das ging nicht, es bleibt bei der vorhandenen Fassung."
fi

if [ ! -f .env ]; then
  # Port 80 und 443 müssen frei sein, sonst kann keine Webseite ausgeliefert werden.
  if command -v ss >/dev/null && ss -Hltn '( sport = :80 or sport = :443 )' | grep -q .; then
    stopp "Auf diesem Server läuft schon ein Webserver (Port 80 oder 443 ist belegt). Bitte schalte ihn zuerst ab."
  fi
  EINGABE="${DOMAIN:-}"
  if [ -z "$EINGABE" ]; then
    sag "Wie heißt deine Hauptdomain? (zum Beispiel meine-domain.at)"
    read -r EINGABE </dev/tty
  fi
  EINGABE="$(printf '%s' "$EINGABE" | sed -E 's#^https?://##; s#/.*$##; s#^www\.##; s#[[:space:]]##g')"
  # Umlaute in die Schreibweise umwandeln, die das Internet versteht
  ASCII="$(docker run --rm -e D="$EINGABE" node:24-alpine node -p 'require("url").domainToASCII(process.env.D)')"
  [[ "$ASCII" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || stopp "„$EINGABE“ ist keine gültige Domain."
  printf 'DOMAIN=%s\n' "$ASCII" > .env
fi
. ./.env

SPEICHER="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
[ "$SPEICHER" -ge 1800 ] || echo "Hinweis: Dieser Server hat nur $SPEICHER MB Arbeitsspeicher. Für Webseiten reicht das, für Apps und Datenbanken sind 4 GB besser."

sag "Die Zentrale wird gestartet …"
docker compose up -d --build --remove-orphans
# Das Caddyfile wird nur beim Start gelesen, nach einer Aktualisierung also neu laden.
docker compose restart caddy hq >/dev/null

# Solange kein Passwort gesetzt ist, fehlt noch die Einrichtung.
if docker compose exec -T hq grep -qs '"salz"' /data/zustand.json; then
  sag "Fertig. Deine Zentrale: https://hq.$DOMAIN"
  exit 0
fi

IP="$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)"
sag "Fast geschafft. Zwei Schritte noch:"
cat <<TEXT

1. Trage beim Anbieter deiner Domain diese zwei Einträge ein:

     Typ   Name   Ziel
     A     @      ${IP:-<IP-Adresse dieses Servers>}
     A     *      ${IP:-<IP-Adresse dieses Servers>}

   Steht der Server bei dir zu Hause, nimm statt dieser Adresse die
   öffentliche Adresse deines Internetanschlusses und leite am Router
   die Ports 80 und 443 an ihn weiter.

2. Öffne diesen Link und denk dir ein Passwort aus:

     $(docker compose exec -T hq node startlink.js)

   Der Link gilt nur einmal. Klappt er nicht gleich, warte ein paar
   Minuten, bis die Domain-Einträge überall angekommen sind.

TEXT

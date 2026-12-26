#!/usr/bin/env bash
# Gibt einen einmaligen Link aus, über den man ein neues Passwort setzt.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
echo "Öffne diesen Link und setze ein neues Passwort:"
docker compose exec -T hq node startlink.js

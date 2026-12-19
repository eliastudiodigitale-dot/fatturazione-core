#!/usr/bin/env bash
# Portale locale con ClickUp VERO in sola lettura (#148): `npm run locale:clickup [owner|amministrazione|assistenza]`.
# Qui il token NON si legge e NON si esporta: lo chiede nascosto il programma (scripts/locale/portale-locale.ts), dopo l'avvio del DB, così non entra
# nell'ambiente di npx, tsx o docker. Mai su disco, mai in argomenti di comando, mai stampato. Ogni scrittura verso ClickUp è bloccata (docs/locale-clickup.md).
set -euo pipefail
cd "$(dirname "$0")/../.."

bash scripts/locale/avvia-db.sh
exec npx tsx scripts/locale/portale-locale.ts --clickup-vero "$@"

#!/usr/bin/env bash
# `npm run misura:proforme`: quanto ci mettono le letture di anteprima e Approva con il ClickUp VERO, in SOLA LETTURA (scripts/locale/misura-proforme.ts).
# Il token NON si legge qui: lo chiede nascosto il programma. Niente database, Docker o altri servizi.
set -euo pipefail
cd "$(dirname "$0")/../.."

versione() { node -v 2> /dev/null | cut -d. -f1; }
if [ "$(versione)" != v24 ]; then
  NVM_SH="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  if [ -s "$NVM_SH" ]; then
    set +eu
    . "$NVM_SH"
    nvm use 24 > /dev/null 2>&1
    set -eu
  fi
fi
if [ "$(versione)" != v24 ]; then
  echo "Serve Node 24 (nvm install 24)."
  echo "ESITO: ERRORE node_24_mancante misura-proforme"
  exit 1
fi
exec node --import tsx scripts/locale/misura-proforme.ts

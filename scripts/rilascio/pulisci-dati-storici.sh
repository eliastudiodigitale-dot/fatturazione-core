#!/usr/bin/env bash
# Pulisce i dati storici dei clienti da payload ed eventi (#63.6, #85). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/pulisci-dati-storici.sh            (anteprima col ruolo dell'app, non scrive)
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/pulisci-dati-storici.sh --scrivi   (ruolo OWNER, chiede di digitare SI)
# Il ruolo `fatturazione_app` non ha UPDATE su documenti.payload: per scrivere serve il ruolo owner (quello del Job di migrazione, #10), che qui si legge
# dal Secret fatturazione-secrets (PG_USER, PG_PASS) solo in variabili d'ambiente, mai stampate. Nessuna migrazione nuova.
# Non lancia il VACUUM: alla fine stampa il comando. Guida: docs/rilascio-storico.md.
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-vps-db.sh
source scripts/rilascio/lib-vps-db.sh
trap chiudi_tunnel EXIT
usa_node_24
apri_tunnel
SCRIVI=0
for a in "$@"; do [ "$a" = "--scrivi" ] && SCRIVI=1; done
if [ "$SCRIVI" = 1 ]; then connessione_owner; else connessione_app; fi
node_modules/.bin/tsx scripts/rilascio/pulisci-dati-storici.ts "$@"

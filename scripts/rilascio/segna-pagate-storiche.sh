#!/usr/bin/env bash
# Segna come pagate le fatture Stripe e GoCardless già emesse (#61). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/segna-pagate-storiche.sh            (anteprima, non scrive)
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/segna-pagate-storiche.sh --scrivi   (chiede di digitare SI)
# Apre il tunnel verso il DB, legge dai Secret le credenziali del ruolo `fatturazione_app` e le chiavi Stripe/GoCardless (solo in variabili d'ambiente,
# mai stampate) e lancia scripts/rilascio/segna-pagate-storiche.ts. Guida: docs/rilascio-storico.md. Richiede la 006 e la 007 già applicate.
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-vps-db.sh
source scripts/rilascio/lib-vps-db.sh
trap chiudi_tunnel EXIT
usa_node_24
apri_tunnel
connessione_app
STRIPE_API_KEY=$(segreto fatturazione-api-secrets STRIPE_API_KEY) || exit 1
GC_API_TOKEN=$(segreto fatturazione-api-secrets GC_API_TOKEN) || exit 1
export STRIPE_API_KEY GC_API_TOKEN
node_modules/.bin/tsx scripts/rilascio/segna-pagate-storiche.ts "$@"

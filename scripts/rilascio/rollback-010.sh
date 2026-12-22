#!/usr/bin/env bash
# ROLLBACK della migrazione 010 sul VPS, col Job owner. Rimette i CHECK di tipo della 001 (solo fattura e proforma). SI RIFIUTA se esiste anche una sola nota di credito
# (documenti o contatori): i numeri fiscali non si cancellano mai.
# Si lancia SOLO su richiesta esplicita di Elia, dopo un pg_dump fresco (docs/migrazione-010.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-010.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
printf 'Il rollback della 010 toglie il tipo nota_credito (si rifiuta da solo se esistono note). Hai fatto il pg_dump? Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }
F="rollback_010.sql"

nuovo_remoto
metti_file "$F" < scripts/rilascio/rollback-010.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
if job_sql rollback_010.sql; then echo "ESITO: OK rollback 010"; else echo "ESITO: FALLITO rollback 010"; exit 1; fi
EOF
lancia_remoto

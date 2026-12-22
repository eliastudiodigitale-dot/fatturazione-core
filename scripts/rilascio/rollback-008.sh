#!/usr/bin/env bash
# ROLLBACK della migrazione 008 sul VPS, col Job owner. Toglie la tabella `avvisi` (gli avvisi salvati si perdono) e la funzione avvisi_blocca().
# Si lancia SOLO su richiesta esplicita di Elia, dopo un pg_dump fresco (docs/migrazione-008.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-008.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
printf 'Il rollback della 008 cancella tutti gli avvisi salvati. Hai fatto il pg_dump? Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }
F="rollback_008.sql"

nuovo_remoto
metti_file "$F" < scripts/rilascio/rollback-008.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
if job_sql rollback_008.sql; then echo "ESITO: OK rollback 008"; else echo "ESITO: FALLITO rollback 008"; exit 1; fi
EOF
lancia_remoto

#!/usr/bin/env bash
# ROLLBACK della migrazione 006 sul VPS, col Job owner. DISTRUGGE i dati nuovi (audit, segreti, pagamenti, sessioni, business, impostazioni).
# Si lancia SOLO dopo un pg_dump fresco (docs/migrazione-006.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-006.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
printf 'Il rollback della 006 CANCELLA i dati nuovi. Hai fatto il pg_dump? Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }
F="rollback_006.sql"

nuovo_remoto
metti_file "$F" < scripts/rilascio/rollback-006.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
if job_sql rollback_006.sql; then echo "ESITO: OK rollback 006"; else echo "ESITO: FALLITO rollback 006"; exit 1; fi
EOF
lancia_remoto

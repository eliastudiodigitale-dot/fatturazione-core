#!/usr/bin/env bash
# ROLLBACK della migrazione 012 sul VPS, col Job owner: toglie l'UPDATE su documenti.business. Nessun dato cambia; il servizio continua a funzionare.
# Si lancia SOLO su richiesta esplicita di Elia (docs/migrazione-012.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-012.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
printf 'Il rollback della 012 toglie il permesso di aggiornare l’attività dei documenti. Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }
F="rollback_012.sql"

nuovo_remoto
metti_file "$F" < scripts/rilascio/rollback-012.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
if job_sql rollback_012.sql; then echo "ESITO: OK rollback 012"; else echo "ESITO: FALLITO rollback 012"; exit 1; fi
EOF
lancia_remoto

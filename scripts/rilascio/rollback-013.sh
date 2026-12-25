#!/usr/bin/env bash
# ROLLBACK della migrazione 013 sul VPS, col Job owner: toglie l'UPDATE su documenti.totale e documenti.data_riserva. Nessun dato cambia; il servizio continua a funzionare.
# Si lancia SOLO su richiesta esplicita di Elia (docs/migrazione-013.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-013.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
printf 'Il rollback della 013 toglie il permesso di aggiornare totale e data dei documenti. Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }
F="rollback_013.sql"

nuovo_remoto
metti_file "$F" < scripts/rilascio/rollback-013.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
if job_sql rollback_013.sql; then echo "ESITO: OK rollback 013"; else echo "ESITO: FALLITO rollback 013"; exit 1; fi
EOF
lancia_remoto

#!/usr/bin/env bash
# Verifica la migrazione 008 (centro avvisi) sul VPS, in SOLA LETTURA (transazione READ ONLY), col Job owner già usato per le migrazioni. Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-008.sh
# Stampa "OK <controllo>" o "KO <controllo>" per ogni controllo. Se il Job fallisce con "does not exist", la 008 non risulta applicata.
# Sostituisce la ConfigMap fatturazione-migrazioni e il Job fatturazione-migrazione (come migra.sh): non cambia nessun dato.
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
F="verifica_008.sql"

nuovo_remoto
metti_file "$F" < scripts/rilascio/verifica-008.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
if verifica_sql verifica_008.sql; then
  echo "ESITO: OK verifica 008"
else
  echo "ESITO: KO verifica 008 (controlli falliti o 008 non applicata)"; exit 1
fi
EOF
lancia_remoto

#!/usr/bin/env bash
# Verifica la migrazione 008 (centro avvisi) sul VPS, in SOLA LETTURA (transazione READ ONLY), col Job owner già usato per le migrazioni. Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-008.sh
# Stampa "OK <controllo>" o "KO <controllo>" per ogni controllo. Se il Job fallisce con "does not exist", la 008 non risulta applicata.
# Sostituisce la ConfigMap fatturazione-migrazioni e il Job fatturazione-migrazione (come migra.sh): non cambia nessun dato.
set -euo pipefail
cd "$(dirname "$0")/../.."
F="verifica_008.sql"
SQL=$(base64 < "scripts/rilascio/verifica-008.sql" | tr -d '\n')
JOB=$(sed "s/DA_IMPOSTARE.sql/$F/" k8s/migrazione-job.yaml | base64 | tr -d '\n')

ssh vps-se 'bash -s' <<EOF
set -euo pipefail
K=kubectl; \$K get ns >/dev/null 2>&1 || K="sudo -n k3s kubectl"
D=\$(mktemp -d); trap 'rm -rf "\$D"' EXIT
echo "$SQL" | base64 -d > "\$D/$F"
echo "$JOB" | base64 -d > "\$D/job.yaml"
\$K -n platform create configmap fatturazione-migrazioni --from-file="\$D/$F" --dry-run=client -o yaml | \$K apply -f -
\$K -n platform delete job fatturazione-migrazione --ignore-not-found
\$K -n platform apply -f "\$D/job.yaml"
\$K -n platform wait --for=condition=complete job/fatturazione-migrazione --timeout=120s || true
LOG=\$(\$K -n platform logs job/fatturazione-migrazione || true)
echo "\$LOG"
if \$K -n platform get job fatturazione-migrazione -o jsonpath='{.status.succeeded}' | grep -q 1 && ! echo "\$LOG" | grep -q '^KO '; then
  echo "ESITO: OK verifica 008"
else
  echo "ESITO: KO verifica 008 (controlli falliti o 008 non applicata)"; exit 1
fi
EOF

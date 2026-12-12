#!/usr/bin/env bash
# ROLLBACK della migrazione 008 sul VPS, col Job owner. Toglie la tabella `avvisi` (gli avvisi salvati si perdono) e la funzione avvisi_blocca().
# Si lancia SOLO su richiesta esplicita di Elia, dopo un pg_dump fresco (docs/migrazione-008.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-008.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
printf 'Il rollback della 008 cancella tutti gli avvisi salvati. Hai fatto il pg_dump? Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }

F="rollback_008.sql"
SQL=$(base64 < "scripts/rilascio/rollback-008.sql" | tr -d '\n')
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
\$K -n platform logs job/fatturazione-migrazione
\$K -n platform get job fatturazione-migrazione -o jsonpath='{.status.succeeded}' | grep -q 1 && echo "ESITO: OK rollback 008" || { echo "ESITO: FALLITO rollback 008"; exit 1; }
EOF

#!/usr/bin/env bash
# ROLLBACK della migrazione 007 sul VPS, col Job owner. Riporta gli id degli spazi alle etichette vecchie, toglie le tre righe di business e la colonna totale (ricalcolabile dal payload) e ripristina riserva_numero a 5 parametri.
# Si lancia SOLO dopo un pg_dump fresco (docs/migrazione-007.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-007.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
printf 'Il rollback della 007 modifica documenti, business e la funzione riserva_numero. Hai fatto il pg_dump? Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }

F="rollback_007.sql"
SQL=$(base64 < "scripts/rilascio/rollback-007.sql" | tr -d '\n')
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
\$K -n platform get job fatturazione-migrazione -o jsonpath='{.status.succeeded}' | grep -q 1 && echo "ESITO: OK rollback 007" || { echo "ESITO: FALLITO rollback 007"; exit 1; }
EOF

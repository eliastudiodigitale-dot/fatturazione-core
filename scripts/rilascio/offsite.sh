#!/usr/bin/env bash
# Riapplica il CronJob della copia dei backup su B2 (k8s/backup-offsite-cronjob.yaml) e lo prova subito con un Job. Richiede il Secret
# fatturazione-offsite-telegram (crea-secret.sh offsite-telegram) e un dump di meno di 48 ore (backup-fresco.sh). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/offsite.sh
# Salva prima il CronJob attuale; in caso di errore stampa il comando per rimetterlo e non lo esegue. Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
metti_file cronjob.yaml < k8s/backup-offsite-cronjob.yaml
cat >> "$CORPO" <<'EOF'
$K -n platform get secret fatturazione-offsite-telegram -o go-template='{{range $k, $v := .data}}{{if $v}}{{$k}}{{"\n"}}{{end}}{{end}}' > "$D/chiavi" \
  && grep -qx TELEGRAM_BOT_TOKEN "$D/chiavi" || { echo "STOP: manca il Secret fatturazione-offsite-telegram. Non ho cambiato nulla."; exit 1; }
B="$HOME/rilascio-backup/$(date +%Y%m%d-%H%M%S)-offsite"
mkdir -p "$B"
$K -n platform get cronjob fatturazione-backup-offsite -o yaml > "$D/salva.yaml"
sed '/^  resourceVersion:/d; /^  uid:/d; /^  creationTimestamp:/d; /^  generation:/d' "$D/salva.yaml" > "$B/cronjob-offsite.yaml"
$K apply -f "$D/cronjob.yaml"
J="fatturazione-backup-offsite-manuale-$(date -u +%Y%m%d-%H%M%S)"
$K -n platform create job --from=cronjob/fatturazione-backup-offsite "$J"
$K -n platform wait --for=condition=complete "job/$J" --timeout=900s || true
LOG=$($K -n platform logs "job/$J" -c offsite --tail=20) || true
echo "$LOG" | cut -c1-300
if [ "$($K -n platform get job "$J" -o jsonpath='{.status.succeeded}')" = 1 ] && grep -q 'copia offsite completata' <<<"$LOG"; then
  echo "ESITO: OK copia offsite. CronJob precedente salvato in $B"
else
  $K -n platform get pods -l "job-name=$J" -o jsonpath='{range .items[*].status.containerStatuses[*]}{.name}{": "}{.state}{"\n"}{end}' || true
  echo "ESITO: KO copia offsite. Per rimettere il CronJob di prima, dal Mac:"
  echo "  ssh -t vps-se 'sudo k3s kubectl apply -f $B/cronjob-offsite.yaml'"
  exit 1
fi
EOF
lancia_remoto

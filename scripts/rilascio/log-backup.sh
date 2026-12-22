#!/usr/bin/env bash
# Perché è fallita la copia del backup fuori VPS? SOLA LETTURA: ultimi Job del CronJob offsite, i loro log e gli eventi.
# Il pod ha due contenitori: `offsite` (rclone, i log che interessano) e `avviso` (Telegram). I log di rclone non contengono chiavi (le password arrivano da variabili d'ambiente). Dal Mac:
#   scripts/rilascio/log-backup.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
cat >> "$CORPO" <<'EOF'
# Qui un comando che non trova nulla non deve fermare la diagnosi.
set +e
echo "== Job della copia offsite"
$K -n platform get jobs -l batch.kubernetes.io/cronjob-name=fatturazione-backup-offsite 2>/dev/null \
  || $K -n platform get jobs | grep -E 'NAME|offsite'
echo "== dump presenti nel backup locale (ultimi 3)"
$K -n platform get jobs -o name | grep 'fatturazione-backup-[0-9]' | tail -1 | xargs -r -I{} $K -n platform logs {} --tail=5 2>/dev/null || true
for p in $($K -n platform get pods -o name | grep fatturazione-backup-offsite | tail -2); do
  echo "== log di $p"
  $K -n platform logs "$p" -c offsite --tail=40 2>&1 | cut -c1-300
  echo "-- stato"
  $K -n platform get "$p" -o jsonpath='{range .status.containerStatuses[*]}{.name}{": "}{.state}{"\n"}{end}' 2>/dev/null
done
echo "== eventi recenti"
$K -n platform get events --sort-by=.lastTimestamp 2>/dev/null | grep -i offsite | tail -10
exit 0
EOF
lancia_remoto

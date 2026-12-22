#!/usr/bin/env bash
# Backup del database ADESSO (dal CronJob fatturazione-backup), con attesa e verifica dell'esito. Non cambia nessun dato. Da fare prima delle migrazioni.
# Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
cat >> "$CORPO" <<'EOF'
INIZIO=$(date -u +%Y%m%d-%H%M%S)
J="fatturazione-backup-manuale-$INIZIO"
$K -n platform create job --from=cronjob/fatturazione-backup "$J"
$K -n platform wait --for=condition=complete "job/$J" --timeout=300s || true
LOG=$($K -n platform logs "job/$J") || true
echo "$LOG" | tail -6
# Vale solo se il Job è riuscito e nell'elenco c'è un dump creato dopo l'avvio di questo comando.
ULTIMO=$(echo "$LOG" | grep -o 'fatturazione-[0-9]\{8\}-[0-9]\{6\}\.dump' | sort | tail -1) || true
if [ "$($K -n platform get job "$J" -o jsonpath='{.status.succeeded}')" = 1 ] && [ -n "$ULTIMO" ] && [[ ! "$ULTIMO" < "fatturazione-$INIZIO" ]]; then
  echo "ESITO: OK backup $ULTIMO"
else
  echo "ESITO: KO backup (nessun dump nuovo verificato). NON applicare le migrazioni."; exit 1
fi
EOF
lancia_remoto

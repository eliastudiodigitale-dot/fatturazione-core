#!/usr/bin/env bash
# Porta le proforme 16 e 17 del 2026 dall'etichetta gazzolaelia.it all'attività visual (90158195857, #187), col Job owner.
# Mostra le righe, chiede SI, cambia in una transazione, mostra il dopo. Si può rilanciare: se sono già a posto non fa nulla.
# Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/sposta-business.sh
# Sostituisce la ConfigMap fatturazione-migrazioni e il Job fatturazione-migrazione (come migra.sh). Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
# Con ESITO SCONOSCIUTO (4 dal Job, 255 da ssh) gli avvisi comuni dicono di non rilanciare le migrazioni: questo script invece è ripetibile.
trap 'r=$?; [ "$r" != 4 ] && [ "$r" != 255 ] || echo "Questo script (sposta-business.sh) si può rilanciare quando il Job non è più in corso: se le righe sono già a posto non fa nulla."; (exit "$r") && pulizia || pulizia' EXIT

nuovo_remoto
metti_file sposta_business_righe.sql < scripts/rilascio/sposta-business-righe.sql
metti_file sposta_business.sql < scripts/rilascio/sposta-business.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
if ! verifica_sql sposta_business_righe.sql; then
  if grep -q '^KO ' <<<"$LOG"; then echo "ESITO: RIFIUTATO le righe non sono quelle attese: non ho cambiato nulla."
  else echo "ESITO: FALLITO non ho letto le righe: non ho cambiato nulla."; fi
  exit 1
fi
if grep -q '^OK righe attese, da spostare: 0$' <<<"$LOG"; then
  echo "ESITO: OK proforme 16 e 17/2026 già su 90158195857: nulla da fare"
else
  printf 'Sposto le proforme 16 e 17/2026 su visual (90158195857). Confermi? (scrivi SI) '
  R=""; read -r R || true
  [ "$R" = "SI" ] || { echo "ESITO: ANNULLATO non ho cambiato nulla"; exit 1; }
  if job_sql sposta_business.sql; then echo "ESITO: OK proforme 16 e 17/2026 su 90158195857"
  else echo "ESITO: FALLITO la transazione non è passata: non è cambiato nulla"; exit 1; fi
fi
EOF
lancia_remoto

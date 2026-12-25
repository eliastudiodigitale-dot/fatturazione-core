#!/usr/bin/env bash
# Dice se si può tornare alla versione di prima: conta, in SOLA LETTURA, le righe che l'aggiornamento da ClickUp ha inserito. Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/conta-storico.sh
# Usa il Job di migrazione (come le verifiche): non cambia nessun dato. Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
metti_file conta_storico.sql < scripts/rilascio/conta-storico.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
N=$(conta_storico) || N=""
if [ "$N" = 0 ]; then
  echo "ESITO: OK nessuna riga importata: se il servizio è fermo, si può rimettere anche un'immagine precedente alla 0.2.2."
else
  avviso_storico "$N"
  exit 1
fi
EOF
lancia_remoto

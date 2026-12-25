#!/usr/bin/env bash
# Mostra cosa c'è nel servizio: ultimi numeri, conteggi per stato, ultimi 20 documenti (solo numeri, stati, attività:
# nessun dato dei clienti). SOLA LETTURA. Dal Mac:
#   scripts/rilascio/documenti.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
cat >> "$CORPO" <<'EOF'
T=$($K -n platform get secret fatturazione-api-secrets -o jsonpath='{.data.DASHBOARD_TOKEN}' | base64 -d)
# `timeout` chiude il port-forward anche se il kill non arriva al processo sotto sudo.
sudo timeout 60 k3s kubectl -n platform port-forward svc/fatturazione-core 18080:8080 >/dev/null 2>&1 & PF=$!
sleep 3
printf 'header = "Authorization: Bearer %s"\n' "$T" | curl -sS --config - http://127.0.0.1:18080/v1/riepilogo \
  | jq -r '
    "servizio bloccato: \(.servizio.bloccato)",
    "== ultimi numeri", (.ultimi[] | "  \(.tipo) \(.anno): \(.ultimo)"),
    "== per stato", (.conteggi[] | "  \(.tipo) \(.anno) \(.stato): \(.n)"),
    "== righe prese da ClickUp", (if .storico == null then "  non disponibile con la versione in funzione" elif (.storico | length) == 0 then "  nessuna" else (.storico[] | "  \(.tipo) \(.anno): \(.n)") end),
    "== ultimi documenti", (.recenti[] | "  \(.tipo) \(.numero)/\(.anno)  \(.stato)  fonte=\(.fonte)  attività=\(.business)  ref=\(.ref)")'
EOF
lancia_remoto

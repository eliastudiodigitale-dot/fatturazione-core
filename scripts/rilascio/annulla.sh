#!/usr/bin/env bash
# Annulla una PROFORMA (es. di test) con il token owner. Il numero resta "annullato" e non torna mai libero.
# Le fatture non si annullano (decisione #9: nota di credito): il servizio rifiuta. Dal Mac:
#   scripts/rilascio/annulla.sh '<ref>' 'motivo'
# La ref si legge con scripts/rilascio/documenti.sh (es. 86c1abcde|proforma|unica).
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
REF="${1:-}"; MOTIVO="${2:-}"
[ -n "$REF" ] && [ "${#MOTIVO}" -ge 5 ] || { echo "uso: annulla.sh '<ref>' 'motivo (almeno 5 caratteri)'"; exit 1; }
[[ "$REF" =~ ^[A-Za-z0-9_.:-]+\|(fattura|proforma)\|[A-Za-z0-9_-]+(\|v[0-9]+)?$ ]] || { echo "ref non valida: copiala esatta dall'elenco di scripts/rilascio/documenti.sh"; exit 1; }
[[ "$REF" =~ \|proforma\| ]] || { echo "è una fattura: le fatture non si annullano, si correggono con nota di credito"; exit 1; }
printf 'Annullo %s con motivo "%s"? Il numero NON tornerà libero. (scrivi SI) ' "$REF" "$MOTIVO"; read -r R
[ "$R" = "SI" ] || { echo "annullato nulla"; exit 1; }
REF_URI=$(jq -rn --arg r "$REF" '$r|@uri')   # solo caratteri sicuri
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
metti_file motivo.json < <(jq -cn --arg m "$MOTIVO" '{motivo: $m}')
printf "REF_URI='%s'\n" "$REF_URI" >> "$CORPO"
cat >> "$CORPO" <<'EOF'
T=$($K -n platform get secret fatturazione-api-secrets -o jsonpath='{.data.OWNER_TOKEN}' | base64 -d)
sudo timeout 60 k3s kubectl -n platform port-forward svc/fatturazione-core 18080:8080 >/dev/null 2>&1 & PF=$!
sleep 3
printf 'header = "Authorization: Bearer %s"\n' "$T" | curl -sS --fail-with-body --config - -X POST -H 'Content-Type: application/json' \
  --data "@$D/motivo.json" "http://127.0.0.1:18080/v1/documenti/$REF_URI/annulla" \
  || { r=$?; echo; echo "ESITO: KO annulla (errore $r): nessun annullo confermato. Controlla con documenti.sh."; exit "$r"; }
echo
echo "ESITO: OK annulla"
EOF
lancia_remoto

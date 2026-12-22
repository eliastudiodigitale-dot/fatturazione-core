#!/usr/bin/env bash
# Porta il contatore di (anno, tipo) a "ultimo numero già usato", col Job owner. Il contatore può solo SALIRE.
# Si usa: prima della prima emissione (numeri già usati a mano in ClickUp / nel cassetto fiscale) e dopo un ripristino.
# Dal Mac, lo lancia Elia:
#   scripts/rilascio/riallinea.sh 2026 fattura 37
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
ANNO="${1:-}"; TIPO="${2:-}"; MAX="${3:-}"
[[ "$ANNO" =~ ^20[0-9]{2}$ ]] || { echo "anno non valido"; exit 1; }
[[ "$TIPO" =~ ^(fattura|proforma|nota_credito)$ ]] || { echo "tipo: fattura, proforma o nota_credito"; exit 1; }
[[ "$MAX" =~ ^[0-9]{1,6}$ ]] || { echo "numero non valido"; exit 1; }
printf 'Il prossimo %s del %s avrà numero %s. Confermi? (scrivi SI) ' "$TIPO" "$ANNO" "$((MAX + 1))"; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }

F="riallinea_${ANNO}_${TIPO}.sql"
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
metti_file "$F" < <(sed -e "s/:anno/$ANNO/g" -e "s/:'tipo'/'$TIPO'/g" -e "s/:max/$MAX/g" scripts/riallinea-contatore.sql)
metti_file job.yaml < k8s/migrazione-job.yaml
printf 'F=%s ANNO=%s TIPO=%s MAX=%s\n' "$F" "$ANNO" "$TIPO" "$MAX" >> "$CORPO"   # tutti già validati sopra
cat >> "$CORPO" <<'EOF'
if job_sql "$F"; then echo "ESITO: OK contatore $ANNO $TIPO >= $MAX"; else echo "ESITO: FALLITO"; exit 1; fi
EOF
lancia_remoto

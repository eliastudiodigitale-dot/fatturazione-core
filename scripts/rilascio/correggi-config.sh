#!/usr/bin/env bash
# Applica SOLO configurazione e ingress (stessa immagine già in esecuzione) e riavvia il servizio. Dal Mac, lo lancia Elia:
#   scripts/rilascio/correggi-config.sh
# SI RIFIUTA se l'immagine in esecuzione sul VPS è diversa da quella scritta in k8s/app.yaml: cambiare versione si fa solo con il rilascio di
# docs/deploy.manifest.md
# (con un'immagine non importata e la strategia Recreate il servizio resterebbe giù).
# Mostra prima l'errore attuale del pod, poi applica, aspetta il riavvio e controlla /readyz e il certificato HTTPS. Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
metti_file app.yaml < k8s/app.yaml
metti_file ingress.yaml < k8s/ingress.yaml
metti_file ingress-crm.yaml < k8s/ingress-crm.yaml
cat >> "$CORPO" <<'EOF'
IN_USO=$($K -n platform get deployment fatturazione-core -o jsonpath='{.spec.template.spec.containers[0].image}')
NEL_REPO=$(sed -n 's/^ *image: *\(fatturazione-core:[^ ]*\).*/\1/p' "$D/app.yaml")
if [ -z "$IN_USO" ] || [ "$IN_USO" != "$NEL_REPO" ]; then
  echo "STOP: sul VPS gira '$IN_USO', k8s/app.yaml dice '$NEL_REPO'. Non applico nulla: per cambiare versione segui docs/deploy.manifest.md (scripts/rilascio/mac.sh)."
  exit 1
fi
echo "== errore attuale (ultime righe del log)"
$K -n platform logs deploy/fatturazione-core --tail=8 2>&1 | cut -c1-300 || true
echo "== applico configurazione e ingress"
$K apply -f "$D/app.yaml"
$K apply -f "$D/ingress.yaml"
$K apply -f "$D/ingress-crm.yaml"
$K -n platform rollout restart deployment/fatturazione-core
$K -n platform rollout status deployment/fatturazione-core --timeout=300s || true
echo "== stato"
$K -n platform get pods -l app=fatturazione-core
# Il pod è pronto anche a numerazione ferma (#210): che non sia ferma lo dice solo /readyz, che si attende fino a 300 s.
echo "== readyz (fino a 5 minuti)"
PRONTO=0
for ((i = 0; i < 60; i++)); do
  if $K -n platform get --raw /api/v1/namespaces/platform/services/fatturazione-core:http/proxy/readyz; then PRONTO=1; echo; break; fi
  sleep 5
done
[ "$PRONTO" = 1 ] || echo "NON PRONTO dopo 300 s: la numerazione è ferma. Vedi le righe del log qui sotto e l'avviso in cima al portale."
echo "== prime righe del log"
$K -n platform logs deploy/fatturazione-core --tail=15 2>&1 | grep -E "avvio|bloccat|sbloccato|ANOMALIA|errore|Error" | cut -c1-300 || true
echo "== certificato HTTPS dei webhook (atteso: Let s Encrypt, poi HTTP 404 a una GET)"
curl -sS -o /dev/null -w "HTTP %{http_code}\n" https://gestione.gazzolaelia.it/webhooks/stripe || echo "certificato non ancora pronto: riprova tra 2 minuti"
[ "$PRONTO" = 1 ] || exit 1
EOF
lancia_remoto

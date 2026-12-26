#!/usr/bin/env bash
# Sostituisce UNA sola chiave nel Secret fatturazione-api-secrets (le altre, compresi i token di n8n, restano uguali)
# e riavvia il servizio. Non ha effetto se la stessa chiave è salvata nel portale (Impostazioni > Variabili): vale quella. Lo lancia ELIA. Il valore si digita (non si vede) e non finisce negli argomenti dei comandi.
# Dal Mac:
#   scp scripts/vps/aggiorna-chiave.sh vps-se:/tmp/aggiorna-chiave.sh && ssh -t vps-se 'bash /tmp/aggiorna-chiave.sh STRIPE_API_KEY; r=$?; rm -f /tmp/aggiorna-chiave.sh; exit $r'
set -euo pipefail
umask 077
NOME="${1:-}"
case "$NOME" in
  STRIPE_API_KEY|STRIPE_WEBHOOK_SECRET|GC_API_TOKEN|GC_WEBHOOK_SECRET|CLICKUP_TOKEN|TELEGRAM_BOT_TOKEN) ;;
  *) echo "uso: aggiorna-chiave.sh STRIPE_API_KEY|STRIPE_WEBHOOK_SECRET|GC_API_TOKEN|GC_WEBHOOK_SECRET|CLICKUP_TOKEN|TELEGRAM_BOT_TOKEN"; exit 1 ;;
esac
sudo -v # il VPS chiede la password (#172)
K="sudo k3s kubectl"
printf 'Nuovo valore per %s (non si vede): ' "$NOME"; IFS= read -rs V; echo
[ -n "$V" ] || { echo "vuoto: annullato"; exit 1; }
if [ "$NOME" = STRIPE_API_KEY ] && ! [[ "$V" =~ ^(rk|sk)_(org_)?live_ ]]; then echo "non sembra una chiave Stripe live: annullato"; exit 1; fi
trap 'unset V' EXIT
# Dallo standard input: nessun file temporaneo col segreto e nulla negli argomenti (printf è interno alla shell).
printf '{"data":{"%s":"%s"}}' "$NOME" "$(printf '%s' "$V" | base64 | tr -d '\n')" | $K -n platform patch secret fatturazione-api-secrets --type merge --patch-file /dev/stdin
$K -n platform rollout restart deployment/fatturazione-core
$K -n platform rollout status deployment/fatturazione-core --timeout=180s
# Il pod è pronto anche a numerazione ferma (#210): l'esito lo dà /readyz, atteso fino a 300 s.
PRONTO=0
for ((i = 0; i < 60; i++)); do
  if $K -n platform get --raw /api/v1/namespaces/platform/services/fatturazione-core:http/proxy/readyz >/dev/null 2>&1; then PRONTO=1; break; fi
  sleep 5
done
echo "Se la stessa chiave è salvata nel portale vale quella: questa modifica sul server non ha effetto (si cambia da Impostazioni > Variabili)."
[ "$PRONTO" = 1 ] || { echo "ATTENZIONE: $NOME sostituita e servizio riavviato, ma la numerazione è ferma (readyz non OK dopo 300 s)."; exit 1; }
echo "Fatto: $NOME sostituita, servizio riavviato e pronto."

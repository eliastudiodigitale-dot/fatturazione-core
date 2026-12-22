#!/usr/bin/env bash
# Aggiunge nel Secret fatturazione-api-secrets le chiavi della dashboard (decisione #45): segreto del client Keycloak e segreto di sessione.
# Lo lancia ELIA. Ogni valore si digita (non si vede) e non finisce negli argomenti dei comandi né sullo schermo.
# Le altre chiavi del Secret restano uguali. Se premi solo Invio:
#   - DASHBOARD_SESSION_SECRET: il valore viene generato a caso sul server (non serve conoscerlo);
#   - KEYCLOAK_CLIENT_SECRET: la chiave viene saltata e resta com'è.
# I TICKET_TOKEN_* e i TICKET_BACKEND_TOKEN_* non servono più (backend dei ticket tolti, #72): quelli già presenti nel Secret sul VPS
# li toglie Elia a mano al rilascio (questo script non li tocca).
#
# Dal Mac (un solo comando):
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/imposta-chiavi-crm.sh vps-se:/tmp/imposta-chiavi-crm.sh && ssh -t vps-se 'bash /tmp/imposta-chiavi-crm.sh; r=$?; rm -f /tmp/imposta-chiavi-crm.sh; exit $r'
set -euo pipefail
umask 077
CHIAVI=(KEYCLOAK_CLIENT_SECRET DASHBOARD_SESSION_SECRET)
sudo -v # il VPS chiede la password (#172)
K="sudo k3s kubectl"
trap 'unset V PARTI' EXIT
PARTI=""
for NOME in "${CHIAVI[@]}"; do
  printf 'Valore per %s (non si vede, Invio = salta%s): ' "$NOME" "$([ "$NOME" = DASHBOARD_SESSION_SECRET ] && echo ' e genera a caso')"; IFS= read -rs V; echo
  if [ -z "$V" ]; then
    if [ "$NOME" = DASHBOARD_SESSION_SECRET ]; then V=$(openssl rand -hex 32); else echo "  saltata: $NOME"; continue; fi
  fi
  case "$NOME" in
    DASHBOARD_SESSION_SECRET) [ "${#V}" -ge 32 ] || { echo "$NOME: servono almeno 32 caratteri, annullato"; exit 1; } ;;
  esac
  [ -n "$PARTI" ] && PARTI="$PARTI,"
  PARTI="$PARTI\"$NOME\":\"$(printf '%s' "$V" | base64 | tr -d '\n')\""
  echo "  impostata: $NOME"
done
[ -n "$PARTI" ] || { echo "nessuna chiave impostata: nulla da fare"; exit 0; }
# Dallo standard input: nessun file temporaneo col segreto e nulla negli argomenti (printf è interno alla shell).
printf '{"data":{%s}}' "$PARTI" | $K -n platform patch secret fatturazione-api-secrets --type merge --patch-file /dev/stdin
echo "Chiavi salvate nel Secret. Il servizio NON è stato riavviato: lo riavvia il rilascio (o, se è già la versione con la dashboard, sudo k3s kubectl -n platform rollout restart deployment/fatturazione-core)."

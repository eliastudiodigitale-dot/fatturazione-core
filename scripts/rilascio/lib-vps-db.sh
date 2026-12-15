#!/usr/bin/env bash
# Funzioni comuni ai due script sui dati storici (segna-pagate-storiche.sh, pulisci-dati-storici.sh). Si include con `source`, non si lancia da solo.
# Dal Mac apre un tunnel verso il Postgres del cluster (port-forward sul pod, nessuna porta aperta sul VPS) e legge i valori dai Secret direttamente
# dentro variabili d'ambiente: non si stampano, non si scrivono su file, non passano da riga di comando.
VPS="vps-se"
PORTA_LOCALE="${PORTA_LOCALE:-55434}"
# Comando kubectl sul VPS: come migra.sh, ripiega su "sudo -n k3s kubectl" se kubectl semplice non basta. Il testo resta letterale ($K si espande sul VPS).
K_REMOTO='K=kubectl; $K get ns >/dev/null 2>&1 || K="sudo -n k3s kubectl"'
PID_TUNNEL=""

# segreto <nome-secret> <chiave>: stampa il valore (solo dentro $(...) del chiamante). Esce con errore, senza mostrare nulla, se è vuoto.
segreto() {
  local v
  v=$(ssh -n "$VPS" "$K_REMOTO; \$K -n platform get secret $1 -o jsonpath='{.data.$2}' | base64 -d") || v=""
  if [ -z "$v" ]; then echo "Impossibile leggere $2 dal Secret $1 (vuoto o accesso negato)." >&2; return 1; fi
  printf '%s' "$v"
}

apri_tunnel() {
  # Il port-forward gira sul VPS al massimo 30 minuti (timeout): se la sessione cade, non resta un processo orfano.
  ssh -n -o ExitOnForwardFailure=yes -L "127.0.0.1:${PORTA_LOCALE}:127.0.0.1:15432" "$VPS" \
    "$K_REMOTO; exec timeout 1800 \$K -n platform port-forward \$(\$K -n platform get pod -l app=services-postgres -o name | head -1) 15432:5432 >/dev/null" &
  PID_TUNNEL=$!
  sleep 3
  if ! kill -0 "$PID_TUNNEL" 2>/dev/null; then echo "Tunnel non riuscito (porta ${PORTA_LOCALE} già in uso o accesso al VPS negato)." >&2; return 1; fi
}

chiudi_tunnel() {
  if [ -n "$PID_TUNNEL" ]; then kill "$PID_TUNNEL" 2>/dev/null || true; fi
  unset PGPASSWORD STRIPE_API_KEY GC_API_TOKEN
}

# connessione_app / connessione_owner: impostano PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD (variabili libpq lette dagli script .ts).
connessione_app() {
  export PGHOST=127.0.0.1 PGPORT="$PORTA_LOCALE"
  PGDATABASE=$(segreto fatturazione-secrets PG_DB) || return 1
  PGUSER=$(segreto fatturazione-secrets APP_PG_USER) || return 1
  PGPASSWORD=$(segreto fatturazione-secrets APP_PG_PASS) || return 1
  export PGDATABASE PGUSER PGPASSWORD
}
connessione_owner() {
  export PGHOST=127.0.0.1 PGPORT="$PORTA_LOCALE"
  PGDATABASE=$(segreto fatturazione-secrets PG_DB) || return 1
  PGUSER=$(segreto fatturazione-secrets PG_USER) || return 1
  PGPASSWORD=$(segreto fatturazione-secrets PG_PASS) || return 1
  export PGDATABASE PGUSER PGPASSWORD
}

usa_node_24() {
  # shellcheck disable=SC1090
  source ~/.nvm/nvm.sh && nvm use 24 >/dev/null
}

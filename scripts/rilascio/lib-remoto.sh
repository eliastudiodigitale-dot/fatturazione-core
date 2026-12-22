#!/usr/bin/env bash
# Funzioni comuni agli script di rilascio che lavorano sul VPS. Si include con `source`, non si lancia da solo.
# Come verifica-011.sh: lo script remoto si scrive in un file temporaneo sul Mac, si copia con scp e si lancia con un terminale vero (ssh -t), così sudo può
# chiedere la password (#172). Sul VPS ogni comando è `sudo k3s kubectl`. I file che servono viaggiano dentro lo script in base64: nessuna shell li interpreta.
#
#   nuovo_remoto                      crea il corpo con il preambolo (cartella $D sul VPS, $K, funzioni job_sql e verifica_sql)
#   metti_file <nome> < file          il file sarà in "$D/<nome>" sul VPS
#   cat >> "$CORPO" <<'EOF' ... EOF   i comandi
#   lancia_remoto                     copia, esegue, pulisce; il codice di uscita è quello dello script remoto
VPS="${VPS:-vps-se}"
CORPO=""
REMOTO=""
CARTELLA_TMP=""

# Toglie i file temporanei anche se qualcosa fallisce; il codice di uscita resta quello dello script.
pulizia() {
  local r=$?
  [ -z "$CORPO" ] || rm -f "$CORPO"
  [ -z "$CARTELLA_TMP" ] || rm -rf "$CARTELLA_TMP"
  if [ -n "$REMOTO" ]; then ssh "$VPS" "rm -f '$REMOTO'" || true; fi
  exit "$r"
}
trap pulizia EXIT

nuovo_remoto() {
  CORPO=$(mktemp)
  cat > "$CORPO" <<'PREAMBOLO'
set -euo pipefail
umask 077
D=$(mktemp -d)
PF=""
LOG=""
trap '[ -z "$PF" ] || kill "$PF" 2>/dev/null || true; rm -rf "$D" "$0"' EXIT
sudo -v
K="sudo k3s kubectl"

# Job di migrazione col ruolo owner: $1 = file SQL in $D, con accanto job.yaml (k8s/migrazione-job.yaml).
# Ogni passo che fallisce ferma la funzione: un Job vecchio rimasto "riuscito" non deve mai valere come esito di questo.
job_sql() {
  LOG=""
  $K -n platform create configmap fatturazione-migrazioni --from-file="$D/$1" --dry-run=client -o yaml > "$D/configmap.yaml" || return 1
  $K apply -f "$D/configmap.yaml" || return 1
  $K -n platform delete job fatturazione-migrazione --ignore-not-found || return 1
  sed "s/DA_IMPOSTARE.sql/$1/" "$D/job.yaml" > "$D/job-$1.yaml" || return 1
  $K -n platform apply -f "$D/job-$1.yaml" || return 1
  $K -n platform wait --for=condition=complete job/fatturazione-migrazione --timeout=120s || true
  LOG=$($K -n platform logs job/fatturazione-migrazione) || true
  echo "$LOG"
  [ "$($K -n platform get job fatturazione-migrazione -o jsonpath='{.status.succeeded}')" = 1 ]
}
# Verifica in sola lettura: vale solo con Job riuscito, almeno un "OK " e nessun "KO ".
verifica_sql() {
  job_sql "$1" || return 1
  grep -q '^OK ' <<<"$LOG" || return 1
  ! grep -q '^KO ' <<<"$LOG"
}
PREAMBOLO
}

metti_file() {
  local contenuto
  contenuto=$(base64 | tr -d '\n')
  printf 'base64 -d > "$D/%s" <<<"%s"\n' "$1" "$contenuto" >> "$CORPO"
}

lancia_remoto() {
  REMOTO=$(ssh "$VPS" mktemp)
  scp -q "$CORPO" "$VPS:$REMOTO"
  ssh -t "$VPS" "bash '$REMOTO'"
  REMOTO="" # lo script remoto si è già cancellato da solo
  rm -f "$CORPO"
  CORPO=""
}

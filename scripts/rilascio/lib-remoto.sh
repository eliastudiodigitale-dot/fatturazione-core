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

# Quando non si sa com'è andata non si dice mai "fallita": si esce da tutto lo script remoto, così nessun chiamante aggiunge un suo verdetto.
ignoto() {
  echo "ESITO: SCONOSCIUTO $1"
  echo "NON rilanciare la migrazione (né il rollback): può essere riuscita o essere ancora in corso. Prima guarda il Job, dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform get job fatturazione-migrazione'"
  echo "Poi, quando il Job non è più in corso, lancia lo script di verifica corrispondente (scripts/rilascio/verifica-NNN.sh)."
  echo "Per la 005 e per il riallineamento del contatore non c'è: fermati e incolla l'output."
  echo "Se il Job resta in corso (per esempio il pod fermo in Pending) non forzare nulla: fermati e incolla l'output di questo comando, in sola lettura, dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform get pods -l job-name=fatturazione-migrazione'"
  exit 4
}

# Job di migrazione col ruolo owner: $1 = file SQL in $D, con accanto job.yaml (k8s/migrazione-job.yaml).
# Ogni passo che fallisce ferma la funzione: un Job vecchio rimasto "riuscito" non deve mai valere come esito di questo.
# Esito: 0 riuscito; 1 fallito davvero (o mai lanciato); altrimenti "ignoto" (ESITO: SCONOSCIUTO, uscita 4).
job_sql() {
  LOG=""
  LOG_LETTO=1
  local attivi riuscito fallito
  # Il Job ha sempre lo stesso nome e più sotto lo si cancella: se è ancora in corso non si tocca (cancellarlo interromperebbe la migrazione).
  attivi=$($K -n platform get job fatturazione-migrazione --ignore-not-found -o jsonpath='{.status.active}') \
    || ignoto "non riesco a leggere se c'è un Job di migrazione in corso: non ho lanciato nulla."
  [ "${attivi:-0}" = 0 ] || ignoto "c'è ancora un Job di migrazione in corso: non l'ho toccato e non ho lanciato nulla."
  $K -n platform create configmap fatturazione-migrazioni --from-file="$D/$1" --dry-run=client -o yaml > "$D/configmap.yaml" || return 1
  $K apply -f "$D/configmap.yaml" || return 1
  $K -n platform delete job fatturazione-migrazione --ignore-not-found || return 1
  sed "s/DA_IMPOSTARE.sql/$1/" "$D/job.yaml" > "$D/job-$1.yaml" || return 1
  $K -n platform apply -f "$D/job-$1.yaml" || ignoto "l'avvio del Job ha dato errore: non so se è partito."
  $K -n platform wait --for=condition=complete job/fatturazione-migrazione --timeout=120s || true
  LOG=$($K -n platform logs job/fatturazione-migrazione) || LOG_LETTO=0
  echo "$LOG"
  riuscito=$($K -n platform get job fatturazione-migrazione -o jsonpath='{.status.succeeded}') || ignoto "non riesco a leggere lo stato del Job."
  [ "$riuscito" != 1 ] || return 0
  fallito=$($K -n platform get job fatturazione-migrazione -o jsonpath='{.status.conditions[?(@.type=="Failed")].status}') \
    || ignoto "non riesco a leggere lo stato del Job."
  [ "$fallito" = True ] || ignoto "il Job non risulta concluso dopo 120 secondi di attesa."
  return 1
}
# Verifica in sola lettura: vale solo con Job riuscito, almeno un "OK " e nessun "KO ".
verifica_sql() {
  job_sql "$1" || return 1
  [ "$LOG_LETTO" = 1 ] || ignoto "il Job di verifica è riuscito ma non riesco a leggerne l'esito: ripeti la verifica."
  grep -q '^OK ' <<<"$LOG" || return 1
  ! grep -q '^KO ' <<<"$LOG"
}
# Righe inserite dall'aggiornamento da ClickUp (conta-storico.sql, sola lettura): stampa il numero, niente se il controllo non riesce. In una sottoshell: un
# "ignoto" di job_sql non deve chiudere lo script che chiede il conteggio.
conta_storico() (
  job_sql conta_storico.sql > /dev/null 2>&1 || exit 1
  [ "$LOG_LETTO" = 1 ] || exit 1
  sed -n 's/^storico=\([0-9][0-9]*\)$/\1/p' <<<"$LOG"
)
# Cosa dire quando non si può tornare indietro. $1 = righe importate; vuoto = controllo non riuscito.
avviso_storico() {
  echo
  if [ -n "$1" ]; then
    echo "== NON TORNARE SOTTO LA 0.2.2: nel database ci sono $1 righe importate da ClickUp, che la 0.2.1 non conosce (creerebbe task doppie in ClickUp)."
  else
    echo "== NON TORNARE SOTTO LA 0.2.2: non sono riuscito a controllare se ci sono righe importate da ClickUp."
  fi
  echo "Si può rimettere la 0.2.2 (conosce quelle righe), mai una versione più vecchia. Altrimenti il servizio resta fermo, o si riaccende la versione nuova per correggere in avanti. Incolla tutto questo output."
  echo "Per fermare il servizio (o lasciarlo fermo) in attesa della correzione, dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=0 && sudo k3s kubectl -n platform get deployment fatturazione-core'"
  echo "Da fermo non funzionano: il portale; l'API dei documenti (n8n non riceve numeri); i webhook di Stripe e GoCardless (gli incassi non arrivano: i due fornitori"
  echo "ritentano solo per un tempo limitato, poi controlla nei loro pannelli); il flusso delle proforme, l'aggiornamento da ClickUp e gli avvisi."
  echo "Per riaccendere il servizio (serve anche subito prima di applicare la correzione), dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=1 && sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s && if sudo timeout 300 sh -c \"until k3s kubectl -n platform get --raw /api/v1/namespaces/platform/services/fatturazione-core:http/proxy/readyz >/dev/null 2>&1; do sleep 5; done\"; then echo PRONTO; else echo NON PRONTO: la numerazione è ferma; false; fi'"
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
  local r=0
  ssh -t "$VPS" "bash '$REMOTO'" || r=$?
  # 255 = errore di ssh: il collegamento è caduto (o non si è aperto) e lo script sul VPS può essere arrivato ovunque.
  if [ "$r" = 255 ]; then
    echo "ESITO: SCONOSCIUTO il collegamento al VPS non ha retto: non so a che punto è lo script remoto."
    echo "Se stavi lanciando una migrazione o un rollback NON rilanciarlo: prima lancia lo script di verifica corrispondente (scripts/rilascio/verifica-NNN.sh)."
  fi
  [ "$r" = 0 ] || return "$r"
  REMOTO="" # lo script remoto si è già cancellato da solo
  rm -f "$CORPO"
  CORPO=""
}

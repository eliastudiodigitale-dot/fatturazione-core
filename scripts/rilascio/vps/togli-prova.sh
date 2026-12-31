#!/usr/bin/env bash
# Toglie i documenti di prova dal database e riporta i contatori (#211), da root, un comando (parte del pacchetto di scripts/rilascio/mac.sh, o da solo con
# scripts/rilascio/mac-togli-prova.sh, senza rilascio):
#   bash togli-prova.sh <anno> <numero proforma> [numero fattura] [numero nota di credito]
#   bash togli-prova.sh esito
# Prima cancella le task in ClickUp (cancellate, non archiviate). Si toglie solo se: i numeri sono gli ultimi assegnati, proforma e fattura stanno sulla
# stessa task, le task non esistono più in ClickUp (un 404 certo, chiesto dal pod) e nessun'altra porta quei numeri; solo documenti nati dal portale
# (mai quelli presi da ClickUp o arrivati da n8n), niente Stripe o GoCardless. La nota di credito si toglie solo se indicata, insieme alla sua fattura.
# Backup, servizio a zero repliche (così non può reimportare da ciò che ha già letto), una sola transazione, servizio riacceso.
OP=togli-prova
# shellcheck source=scripts/rilascio/vps/comune.sh
source "$(dirname "$0")/comune.sh"
SPENTO=0
SCRIVENDO=0       # 1 = il Job che cancella è in ballo
NON_RIACCENDERE=0 # 1 = quel Job può ancora cancellare: il servizio resta fermo

DOPO="In ClickUp, sul progetto di test, togli «pf-creata» (e «proforma» se spuntata) e rimettilo in «da creare pf»."

uso() { echo "uso: bash $0 <anno> <numero proforma> [numero fattura] [numero nota di credito, solo con la fattura]  |  bash $0 esito"; exit 1; }
argomenti() {
  ANNO="${1:-}"
  PF="${2:-}"
  FT="${3:-0}"
  NC="${4:-0}"
  [ "$#" -le 4 ] && [[ "$ANNO" =~ ^20[0-9]{2}$ ]] && [[ "$PF" =~ ^[1-9][0-9]{0,5}$ ]] && [[ "$FT" =~ ^(0|[1-9][0-9]{0,5})$ ]] \
    && [[ "$NC" =~ ^(0|[1-9][0-9]{0,5})$ ]] && { [ "$NC" = 0 ] || [ "$FT" != 0 ]; } || uso
  ARGOMENTI="$ANNO $PF $FT$([ "$NC" = 0 ] || echo " $NC")" # per i comandi da rilanciare
}
# I segnaposto ricevono solo valori già validati (cifre e id di task).
# compila <task proforma> <file> [task nota di credito]
compila() { sed -i.orig "s/__ANNO__/$ANNO/g; s/__PF__/$PF/g; s/__FT__/$FT/g; s/__NC__/$NC/g; s/__TASK__/$1/g; s/__TASKNC__/${3:-}/g" "$D/$2" && rm -f "$D/$2.orig"; }
# Chiede al pod se la task $1 non esiste più e se i numeri sono liberi. Solo un esito certo fa andare avanti.
controlla_task() {
  echo "== la task $1 in ClickUp (chiesto dal pod)"
  $K -n "$NS" exec "deployment/$DEP" -- /nodejs/bin/node dist/verifica-task.js "$1" "$ANNO" "$PF" "$FT" > "$D/pod" 2>/dev/null || ferma "il controllo nel pod non è riuscito (ClickUp non risponde o non è configurato)"
  grep -E '^(TASK|NUMERI|NUMERO) ' "$D/pod" || true
  grep -qx FINE "$D/pod" || ferma "il controllo nel pod non è arrivato in fondo"
  ! grep -qx 'TASK presente' "$D/pod" || ferma "la task $1 esiste ancora in ClickUp: cancellala (non basta archiviarla) e rilancia"
  grep -qx 'TASK assente' "$D/pod" || ferma "ClickUp non dà una risposta certa sulla task: non tolgo nulla"
  grep -qx 'NUMERI liberi' "$D/pod" || ferma "in ClickUp un'altra task porta questi numeri o uno successivo (righe NUMERO): è arrivato altro, o va corretto"
}

riaccendi() {
  $K -n "$NS" scale "deployment/$DEP" --replicas=1 > /dev/null || return 1
  SPENTO=0
}
rimetti_a_posto() {
  [ "$SPENTO" = 0 ] || [ "$NON_RIACCENDERE" = 1 ] || riaccendi
}
# Il Job che cancella è partito (o forse) e non si sa com'è finito: si elimina, si controlla che non ci sia più e si guarda il database. Solo dopo si
# riaccende, altrimenti il servizio tornerebbe su mentre quel Job può ancora cancellare.
prima_di_ignoto() {
  [ "$SCRIVENDO" = 1 ] && [ -e "$D/job-togli_scrivi.sql.yaml" ] || return 0 # non è partito nulla di nostro
  SCRIVENDO=0
  NON_RIACCENDERE=1
  echo "== $1 Elimino il Job e controllo il database."
  if ! $K -n "$NS" delete job fatturazione-migrazione --ignore-not-found --cascade=foreground --wait=true --timeout=60s \
    || ! $K -n "$NS" get pods -l job-name=fatturazione-migrazione -o name > "$D/pods-job" || [ -s "$D/pods-job" ]; then
    esito "ESITO: SCONOSCIUTO $OP $TAG: il Job che toglie i documenti può essere ancora in corso, quindi NON riaccendo il servizio (è FERMO).
Guarda:  k3s kubectl -n platform get job fatturazione-migrazione
         k3s kubectl -n platform get pods -l job-name=fatturazione-migrazione
Quando il Job è concluso (o non c'è più) riaccendi:  $CMD_ACCENDI
Poi rilancia:  bash $PKG/togli-prova.sh $ARGOMENTI   (l'anteprima dice se i documenti ci sono ancora)" 4
  fi
  NON_RIACCENDERE=0
  metti_sql togli_verifica.sql togli-verifica.sql
  compila "" togli_verifica.sql
  local riuscita=0
  (SOFT=1; verifica_sql togli_verifica.sql) > "$D/verifica.out" 2>&1 && riuscita=1
  cat "$D/verifica.out"
  if [ "$riuscita" = 1 ]; then
    esito "ESITO: PARZIALE $OP $TAG: il Job non risultava concluso e l'ho eliminato. Nel database i documenti risultano TOLTI e i contatori a posto. Controlla dal Mac con scripts/rilascio/verifica.sh." 3
  fi
  # Solo una riga KO dice che il controllo è stato fatto davvero: un Job fallito, scaduto sul blocco o non concluso non dice nulla sui documenti.
  if grep -q '^KO ' "$D/verifica.out"; then
    esito "ESITO: PARZIALE $OP $TAG: il Job non risultava concluso e l'ho eliminato. Nel database i documenti NON risultano tolti (righe KO qui sopra).
Rilancia:  bash $PKG/togli-prova.sh $ARGOMENTI   (l'anteprima dice cosa c'è)" 3
  fi
  esito "ESITO: PARZIALE $OP $TAG: il Job non risultava concluso e l'ho eliminato, ma non sono riuscito a controllare il database: non so se i documenti sono stati tolti.
Per ricontrollare:  bash $PKG/togli-prova.sh $ARGOMENTI   (l'anteprima legge il database: \"non esiste\" = tolti; le righe DOC = ancora lì, e prima di TOGLI puoi annullare)" 3
}

prepara() {
  local v replicas task task_nc=""
  radice
  trap chiusura EXIT
  blocca
  programmi k3s python3 sha256sum setsid
  impronte
  prepara_temp
  v=$(versione_di "$(immagine_in_uso)") || ferma "non leggo la versione in funzione"
  ! minore "$v" 0.2.5 || ferma "in funzione c'è la $v: il controllo sulla task c'è dalla 0.2.5"
  replicas=$($K -n "$NS" get deployment "$DEP" -o jsonpath='{.spec.replicas}') || ferma "non leggo le repliche"
  [ "$replicas" = 1 ] || ferma "il servizio ha $replicas repliche invece di 1: rimettilo in funzione prima"

  echo "== che cosa c'è nel database (sola lettura)"
  metti_sql togli_leggi.sql togli-leggi-testa.sql togli-controlli.sql togli-leggi-coda.sql
  compila "" togli_leggi.sql
  job_sql togli_leggi.sql > "$D/job.out" 2>&1 || ferma "non riesco a leggere i documenti"
  [ "$LOG_LETTO" = 1 ] && grep -qx FINE <<<"$LOG" || ferma "non riesco a leggere l'esito del controllo"
  grep -E '^(DOC|COLLEGATE|NO) ' <<<"$LOG" || true
  ! grep -q '^NO ' <<<"$LOG" || ferma "non si toglie: vedi le righe NO qui sopra"
  task=$(sed -n 's/^DOC proforma .* task=\([A-Za-z0-9_-]\{1,40\}\)$/\1/p' <<<"$LOG" | sed -n 1p)
  [ -n "$task" ] || ferma "non ricavo la task della proforma"

  if [ "$NC" != 0 ]; then
    task_nc=$(sed -n 's/^DOC nota_credito .* task=\([A-Za-z0-9_-]\{1,40\}\)$/\1/p' <<<"$LOG" | sed -n 1p)
    [ -n "$task_nc" ] || ferma "non ricavo la task della nota di credito"
  fi
  controlla_task "$task"
  [ "$NC" = 0 ] || controlla_task "$task_nc"

  echo
  if [ "$NC" = 0 ]; then
    echo "Tolgo proforma $PF/$ANNO$([ "$FT" = 0 ] || echo " e fattura $FT/$ANNO") con storico e pagamenti."
  else
    echo "Tolgo proforma $PF/$ANNO, fattura $FT/$ANNO e nota di credito $NC/$ANNO con storico e pagamenti."
  fi
  echo "I contatori tornano a: proforme $((PF - 1))$([ "$FT" = 0 ] || echo ", fatture $((FT - 1))")$([ "$NC" = 0 ] || echo ", note di credito $((NC - 1))"). Il servizio si ferma per circa un minuto."
  conferma TOGLI
  printf '%s' "$task" > "$D/task"
  mkdir -p "$STATO"
  cp "$D/task" "$STATO/togli-prova.task"
  printf '%s' "$task_nc" > "$STATO/togli-prova.task-nc"
  distacca "$ANNO" "$PF" "$FT" "$NC"
}

esegui() {
  local task task_nc="" i
  inizia_esecuzione
  task=$(cat "$STATO/togli-prova.task")
  [[ "$task" =~ ^[A-Za-z0-9_-]{1,40}$ ]] || ferma "task non valida"
  if [ "$NC" != 0 ]; then
    task_nc=$(cat "$STATO/togli-prova.task-nc")
    [[ "$task_nc" =~ ^[A-Za-z0-9_-]{1,40}$ ]] || ferma "task della nota di credito non valida"
  fi
  backup_adesso
  echo "== fermo il servizio"
  SPENTO=1
  $K -n "$NS" scale "deployment/$DEP" --replicas=0 || ferma "non riesco a fermare il servizio"
  for ((i = 0; i < GIRI; i++)); do
    $K -n "$NS" get pods -l app=fatturazione-core -o name > "$D/pods" || ferma "non riesco a leggere i pod"
    [ -s "$D/pods" ] || break
    sleep 3
  done
  [ ! -s "$D/pods" ] || ferma "il servizio non si ferma"
  echo "== tolgo i documenti e riporto i contatori (una sola transazione)"
  metti_sql togli_scrivi.sql togli-scrivi-testa.sql togli-controlli.sql togli-scrivi-coda.sql
  compila "$task" togli_scrivi.sql "$task_nc"
  SCRIVENDO=1
  if ! job_sql togli_scrivi.sql; then
    ferma "non ho tolto nulla (la transazione è annullata). $(grep -o 'RIFIUTO: .*' <<<"$LOG" | sed -n 1p)"
  fi
  SCRIVENDO=0
  CAMBIATO=1
  metti_sql togli_verifica.sql togli-verifica.sql
  compila "$task" togli_verifica.sql "$task_nc"
  if ! (SOFT=1; verifica_sql togli_verifica.sql); then
    esito "ESITO: PARZIALE $OP $TAG: documenti tolti, ma la verifica dopo non è OK. Il servizio si riaccende. Incolla tutto." 3
  fi
  echo "== riaccendo il servizio"
  riaccendi || esito "ESITO: PARZIALE $OP $TAG: documenti tolti e verificati, ma la prima riaccensione non è riuscita: controlla con  k3s kubectl -n platform get deployment fatturazione-core" 3
  INIZIO=$SECONDS
  if ! attendi_pronto "$(versione_di "$(immagine_in_uso)")" "$INIZIO"; then
    case "$BLOCCO" in numeri | campi) esito "$(testo_numerazione "$BLOCCO")" 5 ;; esac
    esito "ESITO: PARZIALE $OP $TAG: documenti tolti e verificati, ma il servizio non risulta pronto. Controlla dal Mac con scripts/rilascio/verifica.sh." 3
  fi
  if [ "$NC" = 0 ]; then
    esito "ESITO: OK togli-prova: tolta la proforma $PF/$ANNO$([ "$FT" = 0 ] || echo " e la fattura $FT/$ANNO"). La prossima proforma sarà la $PF$([ "$FT" = 0 ] || echo ", la prossima fattura la $FT").
$DOPO" 0
  fi
  esito "ESITO: OK togli-prova: tolte la proforma $PF/$ANNO, la fattura $FT/$ANNO e la nota di credito $NC/$ANNO. La prossima proforma sarà la $PF, la prossima fattura la $FT, la prossima nota di credito la $NC.
$DOPO" 0
}

case "${1:-}" in
  esito) mostra_esito ;;
  --esegui) shift; argomenti "$@"; esegui ;;
  *) argomenti "$@"; prepara ;;
esac

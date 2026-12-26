# shellcheck shell=bash
# Funzioni comuni agli script del pacchetto che girano sul VPS da una sessione già root (#208): rilascio, ritorno, pulizia, togli-prova.
# Si include con `source` dopo aver impostato OP; non si lancia da solo. Il pacchetto lo prepara scripts/rilascio/mac.sh.
#
# Regole di tutti:
#  - fino alla conferma nulla cambia; dopo la conferma il lavoro va avanti in un processo staccato (setsid), che scrive solo nel registro su file:
#    se cade il collegamento ssh si interrompe chi guarda, non il lavoro. L'esito si rilegge con "bash <script> esito";
#  - ogni esecuzione finisce con un esito scritto su file: OK, FERMO (prima di cambiare), FERMO PER LA NUMERAZIONE, PARZIALE, SCONOSCIUTO;
#  - a schermo e nel registro mai valori di segreti né dati dei clienti.
set -euo pipefail
umask 077
PKG="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Da dove si leggono i file: nel processo staccato è una copia privata, così ricopiare il pacchetto non tocca un lavoro in corso.
SRC="$PKG"
NS=platform
DEP=fatturazione-core
K="k3s kubectl"
BASE="${FATT_BASE:-/root/fatturazione}"
CHIAVI_DIR="${CHIAVI_DIR:-/root/fatturazione-chiavi}"
GIRI="${FATT_GIRI:-60}"
# Sotto questa versione non si torna mai.
MINIMA=0.2.4
TAG=$(cat "$PKG/VERSIONE")
STATO="$BASE/stato/$TAG"
BLOCCO_FILE="$BASE/stato/blocco" # flock sul descrittore 9, ereditato dal processo staccato: si libera da solo quando finisce o muore
CMD_ACCENDI="k3s kubectl -n $NS scale deployment/$DEP --replicas=1"
CODICE=0
T=""
D=""
CAMBIATO=0      # 1 = qualcosa che gira è già stato toccato
SOFT=0          # 1 = un "non so" di un passo di contorno non diventa l'esito
ESEGUE=0        # 1 = processo staccato: deve sempre lasciare un esito
ESITO_SCRITTO=0
HO_BLOCCO=0
LOG=""
exec 4>&1       # dove vanno gli esiti, anche quando l'uscita di un passo è messa da parte

# shellcheck source=/dev/null
source "$PKG/lib-job.sh" # job_sql e verifica_sql, estratte da scripts/rilascio/lib-remoto.sh

# Prima si rimette a posto ciò che è spento, poi si scrive: l'esito dice com'è il servizio in quel momento.
scrivi_esito() {
  local m="$1"
  if ! rimetti_a_posto; then
    m="ESITO: PARZIALE $OP $TAG: il servizio è FERMO e non si riaccende. Riaccendilo:  $CMD_ACCENDI
Esito del lavoro: ${m#ESITO: }"
    CODICE=3
  fi
  mkdir -p "$STATO" && printf '%s\n' "$m" > "$STATO/$OP.esito"
  ESITO_SCRITTO=1
  printf '\n%s\n' "$m" >&4
}
esito() { CODICE="$2"; scrivi_esito "$1"; exit "$CODICE"; }
ferma() {
  esito "ESITO: FERMO (prima di cambiare) $OP $TAG: $*
Il servizio non è cambiato. Sistema il motivo scritto qui sopra e rilancia lo stesso comando." 1
}
# Usata da job_sql quando non si sa com'è andato un Job.
prima_di_ignoto() { :; } # togli-prova la ridefinisce: un Job che cancella non si lascia in sospeso
ignoto() {
  if [ "$SOFT" = 1 ]; then echo "(non riuscito: $1)"; exit 1; fi
  prima_di_ignoto "$1"
  esito "ESITO: SCONOSCIUTO $OP $TAG: $1
Non forzare nulla. Guarda il Job:  k3s kubectl -n platform get job fatturazione-migrazione
Quando non è più in corso rilancia lo stesso comando: controlla di nuovo tutto da capo." 4
}

# Ogni script può ridefinirla: rimette a posto ciò che ha spento, anche quando si esce per un errore. Falso = non ci è riuscita.
rimetti_a_posto() { :; }
chiusura() {
  local r=$?
  trap - EXIT
  set +e
  # Senza un esito: sempre nel processo staccato; prima della conferma solo se si esce per un errore imprevisto.
  if [ "$ESITO_SCRITTO" = 0 ] && { [ "$ESEGUE" = 1 ] || { [ "$HO_BLOCCO" = 1 ] && [ "$r" != 0 ]; }; }; then
    CODICE=$r
    if [ "$CAMBIATO" = 0 ]; then
      scrivi_esito "ESITO: FERMO (prima di cambiare) $OP $TAG: un comando è fallito (vedi le righe sopra). Il servizio non è cambiato. Rilancia lo stesso comando."
    else
      CODICE=4
      scrivi_esito "ESITO: SCONOSCIUTO $OP $TAG: interrotto a metà. Non fare altro e incolla tutto, con l'output di:  bash $PKG/$OP.sh esito"
    fi
    r=$CODICE
  else
    rimetti_a_posto
  fi
  [ -z "$T" ] || rm -rf "$T"
  exit "$r"
}

radice() { [ "$(id -u)" = 0 ] || { echo "STOP: serve una sessione già aperta come root. Non ho fatto nulla."; exit 1; }; }
programmi() {
  local x
  for x in "$@"; do command -v "$x" >/dev/null 2>&1 || ferma "manca il programma $x"; done
}
# Si gira solo dalla copia di root creata e controllata dal comando del Mac, mai dalla cartella caricata (scrivibile da chi ha fatto ssh), e in quella
# copia c'è solo ciò che IMPRONTE elenca, senza collegamenti.
impronte() {
  local qui attesa
  qui=$(cd "$PKG" && pwd -P)
  attesa=$(cd "$BASE/$TAG" 2>/dev/null && pwd -P) || attesa=""
  [ "$qui" = "$attesa" ] || ferma "gli script si lanciano solo dalla copia di root $BASE/$TAG (quella creata dal comando stampato sul Mac)"
  [ -z "$(cd "$PKG" && find . ! -type f ! -type d)" ] || ferma "nel pacchetto c'è un collegamento simbolico o un file speciale: ricopialo col comando stampato sul Mac"
  diff <(cd "$PKG" && find . -type f ! -path ./IMPRONTE | sed 's|^\./||' | LC_ALL=C sort) <(sed 's/^[0-9a-f]*  //' "$PKG/IMPRONTE" | LC_ALL=C sort) > /dev/null \
    || ferma "nel pacchetto ci sono file non elencati in IMPRONTE (o ne mancano): ricopialo col comando stampato sul Mac"
  (cd "$PKG" && sha256sum -c --quiet IMPRONTE > /dev/null 2>&1) || ferma "le impronte del pacchetto non tornano: ricopialo col comando stampato sul Mac (o rifai mac.sh)"
}
# Una sola operazione alla volta.
blocca() {
  command -v flock > /dev/null 2>&1 || { echo "STOP: manca il programma flock. Non ho fatto nulla."; exit 1; }
  mkdir -p "$BASE/stato"
  exec 9>> "$BLOCCO_FILE"
  flock -n 9 || { echo "STOP: un'altra operazione è in corso. Aspetta che finisca. Non ho fatto nulla."; exit 1; }
  HO_BLOCCO=1
}
in_corso() { [ -e "$BLOCCO_FILE" ] && ! (exec 8>> "$BLOCCO_FILE" && flock -n 8); }
# Cartella di lavoro di questa esecuzione, con il manifest del Job che job_sql si aspetta.
prepara_temp() {
  T=$(mktemp -d)
  D="$T"
  cp "$SRC/k8s/migrazione-job.yaml" "$D/job.yaml"
}
# metti_sql <nome> <file>... : il contenuto del Job è l'unione dei file, in ordine.
metti_sql() {
  local nome="$1" f
  shift
  : > "$D/$nome"
  for f in "$@"; do cat "$SRC/sql/$f" >> "$D/$nome"; done
}

immagine_in_uso() { $K -n "$NS" get deployment "$DEP" -o jsonpath='{.spec.template.spec.containers[0].image}'; }
versione_di() {
  local i="${1##*/}"
  [[ "$i" =~ ^fatturazione-core:([0-9]+\.[0-9]+\.[0-9]+)$ ]] || return 1
  printf '%s' "${BASH_REMATCH[1]}"
}
# Vero se la versione $1 viene prima della $2.
minore() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | sed -n 1p)" = "$1" ]
}
# L'immagine risulta protetta per il CRI (quello che guarda il kubelet). L'etichetta può comparire con un attimo di ritardo.
protetta() {
  local i
  for i in 1 2 3 4 5; do
    if k3s crictl images -o json > "$D/crictl.json" \
      && python3 -I -c 'import json,sys; sys.exit(0 if any(x.get("pinned") is True and sys.argv[2] in (x.get("repoTags") or []) for x in json.load(open(sys.argv[1]))["images"]) else 1)' "$D/crictl.json" "docker.io/library/fatturazione-core:$1"; then
      return 0
    fi
    sleep 2
  done
  return 1
}
# Presente in k3s e protetta (la protegge se serve): sopra il 70% di disco il kubelet cancella le immagini non in uso.
immagine_pronta() {
  k3s ctr -n k8s.io images ls -q > "$D/immagini" || return 1
  grep -qx "docker.io/library/fatturazione-core:$1" "$D/immagini" || return 1
  protetta "$1" && return 0
  k3s ctr -n k8s.io images label "docker.io/library/fatturazione-core:$1" io.cri-containerd.pinned=pinned > /dev/null || return 1
  protetta "$1"
}

pronto() { $K -n "$NS" get --raw "/api/v1/namespaces/$NS/services/$DEP:http/proxy/readyz" > /dev/null 2>&1; }

# Blocco dei numeri (src/index.ts): il servizio parte ma resta "non pronto". Conta l'ultimo messaggio sul tema negli ultimi $1 secondi.
# BLOCCO = campi | numeri | forza | controllo | altro | nessuno | ignoto (log non leggibile).
COPPIA='contatore 20[0-9]{2}\|(fattura|proforma|nota_credito) = [0-9]+ < massimo trovato [0-9]+'
RIGA=""
BLOCCO=ignoto
leggi_blocco() {
  BLOCCO=ignoto
  RIGA=""
  $K -n "$NS" logs "deployment/$DEP" --since="$1s" > "$D/log" 2>/dev/null || return 0
  BLOCCO=nessuno
  RIGA=$(grep -E '"msg":"(modalità bloccata|controllo contatori fallito: resto bloccato|controllo contatori superato: servizio sbloccato)"' "$D/log" | tail -n 1) || return 0
  case "$RIGA" in
    *"servizio sbloccato"*) ;;
    *"controllo contatori fallito"*) BLOCCO=controllo ;;
    *'"motivo":"FORZA_BLOCCO"'*) BLOCCO=forza ;;
    *"campi della numerazione non trovati"*) BLOCCO=campi ;;
    *) if grep -qE "$COPPIA" <<<"$RIGA"; then BLOCCO=numeri; else BLOCCO=altro; fi ;;
  esac
}
# Cosa fare quando il servizio è fermo per la numerazione ($1 = BLOCCO numeri o campi).
testo_numerazione() {
  echo "ESITO: FERMO PER LA NUMERAZIONE $OP $TAG. Il servizio è installato ma non assegna numeri."
  echo "NON tornare alla versione precedente: potrebbe non vedere quel numero ed emettere un doppione."
  passi_numerazione "$1"
}
passi_numerazione() {
  local anno tipo massimo
  if [ "$1" = campi ]; then
    echo "Un campo della numerazione non c'è più nella lista di ClickUp: non riallineare. Incolla tutto, compresa questa riga:"
    echo "$RIGA"
    return 0
  fi
  echo "1) Controlla in ClickUp e presso l'Agenzia delle Entrate che il numero \"massimo trovato\" sia vero. Il contatore può solo salire."
  echo "   Se è un errore di battitura, correggilo in ClickUp: il servizio ricontrolla ogni minuto e riparte da solo."
  echo "2) Solo per i numeri veri, dal Mac:"
  grep -oE "$COPPIA" <<<"$RIGA" | sed -E 's/^contatore ([0-9]+)\|([a-z_]+) = [0-9]+ < massimo trovato ([0-9]+)$/\1 \2 \3/' | while read -r anno tipo massimo; do
    echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/riallinea.sh $anno $tipo $massimo"
  done
  echo "3) Poi, dopo un minuto, dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh"
}
# Fino a GIRI giri. Il solo "rollout status" non basta: a numerazione ferma il pod è pronto lo stesso (#210), serve /readyz.
# $1 = versione che deve risultare in funzione; $2 = secondi di inizio, per leggere il log.
attendi_pronto() {
  local i v
  for ((i = 0; i < GIRI; i++)); do
    if $K -n "$NS" rollout status "deployment/$DEP" --timeout=15s > "$D/rollout" 2>&1; then
      v=$(versione_di "$(immagine_in_uso)") || v=""
      if [ "$v" = "$1" ] && pronto; then return 0; fi
    fi
    leggi_blocco "$((SECONDS - $2 + 5))"
    case "$BLOCCO" in campi | numeri | forza | altro) return 1 ;; esac
    sleep 5
  done
  return 1
}

# Backup del database adesso, con verifica (corpo di scripts/rilascio/backup-fresco.sh).
backup_adesso() {
  echo "== backup fresco del database"
  if ! bash -euo pipefail -c 'K="k3s kubectl"; source "$1"' sh "$SRC/backup.sh" > "$D/backup.out" 2>&1; then
    sed 's/^ESITO: /backup: /' "$D/backup.out"
    ferma "il backup non è riuscito: senza backup non si va avanti"
  fi
  sed 's/^ESITO: /backup: /' "$D/backup.out"
}

# Dopo la conferma: lo stesso script riparte con --esegui in una sessione sua, e qui si guarda soltanto il registro.
stampate=0
stampa_nuove() {
  local tot
  tot=$(($(wc -l < "$STATO/$OP.log")))
  if [ "$tot" -gt "$stampate" ]; then
    sed -n "$((stampate + 1)),${tot}p" "$STATO/$OP.log"
    stampate=$tot
  fi
}
distacca() {
  local figlio r=0
  mkdir -p "$STATO"
  rm -f "$STATO/$OP.esito"
  : > "$STATO/$OP.log"
  echo
  echo "Da qui il lavoro va avanti anche se il collegamento cade. Ctrl-C non ferma il lavoro (chiude solo quello che vedi)."
  echo "Per rileggere com'è andata:  bash $PKG/$OP.sh esito"
  FATT_CONFERMATO="$OP" setsid -w bash "$PKG/$OP.sh" --esegui "$@" < /dev/null >> "$STATO/$OP.log" 2>&1 &
  figlio=$!
  HO_BLOCCO=0 # il blocco passa al processo staccato
  while kill -0 "$figlio" 2>/dev/null; do stampa_nuove; sleep 1; done
  wait "$figlio" || r=$?
  stampa_nuove
  [ -s "$STATO/$OP.esito" ] || { testo_interrotto; r=4; }
  exit "$r"
}
# Processo ucciso o VPS riavviato: nessuna trappola ha girato, il servizio può essere rimasto a zero repliche.
testo_interrotto() {
  echo "ESITO: SCONOSCIUTO $OP $TAG: interrotto senza esito (processo ucciso o VPS riavviato?). Non rilanciare subito e incolla tutto."
  echo "Il servizio può essere rimasto fermo. Prima guarda se c'è ancora un Job di migrazione attivo (se sì aspetta che finisca), poi le repliche:"
  echo "  k3s kubectl -n $NS get job fatturazione-migrazione"
  echo "  k3s kubectl -n $NS get deployment $DEP"
  echo "Se le repliche sono 0 e nessun Job è attivo, riaccendi il servizio:"
  echo "  $CMD_ACCENDI"
}
# Primo passo del processo staccato.
inizia_esecuzione() {
  [ "${FATT_CONFERMATO:-}" = "$OP" ] || { echo "STOP: questa fase si avvia solo dopo la conferma. Lancia:  bash $PKG/$OP.sh"; exit 1; }
  trap '' HUP INT TERM PIPE
  trap chiusura EXIT
  ESEGUE=1
  flock -n 9 || { echo "STOP: blocco assente"; exit 1; }
  HO_BLOCCO=1
  impronte # di nuovo: tra la conferma e adesso la copia di root può essere stata rifatta
  T=$(mktemp -d)
  mkdir "$T/pkg"
  cp -R "$PKG/sql" "$PKG/k8s" "$PKG/backup.sh" "$T/pkg/"
  SRC="$T/pkg"
  D="$T"
  cp "$SRC/k8s/migrazione-job.yaml" "$D/job.yaml"
}
mostra_esito() {
  if [ -s "$STATO/$OP.log" ]; then tail -n 60 "$STATO/$OP.log"; echo; fi
  if in_corso; then echo "Un'operazione è ancora in corso: aspetta e rilancia questo comando."; return 0; fi
  if [ -s "$STATO/$OP.esito" ]; then cat "$STATO/$OP.esito"
  elif [ -s "$STATO/$OP.log" ]; then testo_interrotto; return 4
  else echo "Nessuna esecuzione di $OP $TAG registrata."; fi
}
# Chiede la parola esatta; senza risposta non si fa nulla.
conferma() {
  local r=""
  printf 'Per procedere scrivi %s (qualunque altra risposta annulla): ' "$1"
  read -r r || true
  echo
  [ "$r" = "$1" ] || ferma "annullato: non hai scritto $1"
}

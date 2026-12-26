#!/usr/bin/env bash
# Rilascio manuale di fatturazione-core (lo lancia solo Elia, dal Mac). Senza registry (decisione #23). Guida: docs/deploy.manifest.md.
#   scripts/rilascio/rilascia.sh 0.2.4 prepara     test e build dal contenuto di HEAD, immagine per il VPS, import in k3s e protezione. Non cambia il servizio in funzione.
#   scripts/rilascio/rilascia.sh 0.2.4 invia       solo se l'invio di `prepara` è caduto: rimanda l'immagine già costruita, se porta il commit di HEAD (senza rifare i test).
#   scripts/rilascio/rilascia.sh 0.2.4 controlla   stesso commit, immagini (nuova e in funzione) presenti e protette, Secret presenti. Sola lettura (se CLICKUP_TOKEN non è nel Secret lancia un Job che legge il DB).
#   scripts/rilascio/rilascia.sh 0.2.4 applica     verifica le migrazioni 005, 007, 008, 010, 012, salva la configurazione attuale, applica i manifest, attende /readyz.
# Questo script non tocca il database (nessuna migrazione nuova: la 012 è già applicata) e il ritorno è solo l'immagine precedente.
# Le immagini si proteggono (io.cri-containerd.pinned): sopra il 70% di disco il kubelet cancella quelle non in uso.
# Si usano solo i file del commit HEAD, che deve essere uguale a origin/main: i file non tracciati non contano. In caso di errore stampa i passi di ritorno
# e NON li esegue. Il VPS chiede la password di sudo (#172).
# Uscita 3 = servizio attivo ma Keycloak non raggiunto dal pod (login del portale non funzionante).
set -euo pipefail
cd "$(dirname "$0")/../.."
TAG="${1:-}"
FASE="${2:-}"
uso() { echo "uso: rilascia.sh 0.X.Y prepara|invia|controlla|applica"; exit 1; }
[[ "$TAG" =~ ^0\.[0-9]+\.[0-9]+$ ]] || uso
[[ "$FASE" =~ ^(prepara|invia|controlla|applica)$ ]] || uso
ARCH="${ARCH:-amd64}" # VPS x86_64 (ricognizione del 2026-11-07)
# In "applica" ogni arresto prima dei manifest lascia tutto com'era.
avviso_fermo() {
  echo "Non ho cambiato il servizio: non c'è nulla da annullare."
}
# Se cadono ssh, scp o sudo lo stato del VPS non si conosce: nessun consiglio di ritorno, solo come controllare.
avviso_ignoto() {
  echo "Il collegamento al VPS o sudo non hanno funzionato: non so a che punto è il rilascio."
  echo "NON cambiare nulla adesso. Controlla quale versione è in funzione e incolla l'output:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform get deployment fatturazione-core -o wide'"
}
ferma() { echo "STOP: $*"; [ "$FASE" != applica ] || avviso_fermo; exit 1; }

# Node 24: con la 20 i test si bloccano.
node24() { node -v 2>/dev/null | grep -q '^v24\.'; }
if ! node24 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  set +eu
  source "$HOME/.nvm/nvm.sh"
  nvm use 24 >/dev/null
  set -eu
fi
node24 || ferma "serve Node 24 (nvm install 24)"

git fetch -q origin main || ferma "non riesco a leggere origin/main"
COMMIT=$(git rev-parse HEAD)
[ "$COMMIT" = "$(git rev-parse origin/main)" ] || ferma "HEAD non è uguale a origin/main (prima il push o l'aggiornamento della cartella)"
git diff --quiet HEAD -- scripts/rilascio k8s || ferma "ci sono modifiche non committate in scripts/rilascio o k8s"

# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
CARTELLA_TMP=$(mktemp -d)
S="$CARTELLA_TMP"
git archive HEAD | tar -x -C "$S"

grep -qE "^ +image: fatturazione-core:${TAG//./\\.}( |$)" "$S/k8s/app.yaml" || ferma "k8s/app.yaml non indica fatturazione-core:$TAG"
[ "$(cd "$S" && node -p 'require("./package.json").version')" = "$TAG" ] || ferma "package.json non ha la versione $TAG"
# Le voci BREVO_SMTP_* e BREVO_MITTENTE_* si tolgono con la 0.2.0 (#153).
! grep -qE 'BREVO_(SMTP|MITTENTE)_' "$S/src/config-store.ts" || ferma "il catalogo delle Variabili (src/config-store.ts) contiene ancora BREVO_SMTP_* o BREVO_MITTENTE_* (#153)"
# Il login del portale passa da https://auth.gazzolaelia.it, sullo stesso VPS: dal pod la destinazione finale è Traefik sulla porta 8443.
grep -qE 'port: 8443([^0-9]|$)' "$S/k8s/networkpolicy.yaml" || ferma "k8s/networkpolicy.yaml non ha l'uscita verso Traefik (porta 8443): il login del portale non funzionerebbe"

# Funzione remota comune: l'immagine col tag $1 risulta protetta per il CRI (quello che guarda il kubelet). L'etichetta può comparire con un attimo di ritardo.
corpo_protetta() {
  cat >> "$CORPO" <<'EOF'
protetta() {
  local i
  for i in 1 2 3 4 5; do
    if sudo k3s crictl images -o json > "$D/crictl.json" \
      && python3 -I -c 'import json,sys; sys.exit(0 if any(x.get("pinned") is True and sys.argv[2] in (x.get("repoTags") or []) for x in json.load(open(sys.argv[1]))["images"]) else 1)' "$D/crictl.json" "docker.io/library/fatturazione-core:$1"; then
      return 0
    fi
    sleep 2
  done
  return 1
}
EOF
}

# Il collegamento si apre prima del lavoro lungo: la password della chiave si chiede subito e la chiave resta nell'agente per l'invio, al massimo un'ora.
apri_collegamento() {
  echo "== collegamento al VPS"
  ssh -o AddKeysToAgent=1h "$VPS" true || ferma "non mi collego al VPS (WireGuard acceso?)"
}
suggerisci_invia() {
  echo
  echo "L'immagine fatturazione-core:$TAG è pronta sul Mac (test e build passati). Per riprendere dall'invio, senza rifare i test, dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh $TAG invia"
}
# Invio dell'immagine già costruita, import in k3s e protezione. Se qualcosa cade stampa il comando per riprendere da qui.
invia_e_importa() {
  trap 'r=$?; [ "$r" = 0 ] || suggerisci_invia; (exit "$r") || pulizia; pulizia' EXIT
  echo "== invio dell'immagine al VPS"
  docker save "fatturazione-core:$TAG" | gzip | ssh "$VPS" "umask 077; cat > /tmp/fatturazione-core-$TAG.tar.gz"
  echo "== import in k3s"
  nuovo_remoto
  printf 'TAG=%s COMMIT=%s FASE=%s\n' "$TAG" "$COMMIT" "$FASE" >> "$CORPO"
  corpo_protetta
  cat >> "$CORPO" <<'EOF'
A="/tmp/fatturazione-core-$TAG.tar.gz"
M="$HOME/rilascio-fatturazione/$TAG.commit"
rm -f "$M"
gunzip -c "$A" | sudo k3s ctr -n k8s.io images import - || { rm -f "$A"; echo "STOP: import fallito"; exit 1; }
rm -f "$A"
sudo k3s ctr -n k8s.io images ls -q > "$D/immagini"
grep -qx "docker.io/library/fatturazione-core:$TAG" "$D/immagini" || { echo "STOP: immagine non trovata in k3s dopo l'import"; exit 1; }
# Senza protezione il kubelet può cancellarla prima di "applica": il marcatore si scrive solo se la protezione risulta.
sudo k3s ctr -n k8s.io images label "docker.io/library/fatturazione-core:$TAG" io.cri-containerd.pinned=pinned || { echo "STOP: non sono riuscito a proteggere l'immagine: rifai la fase prepara"; exit 1; }
protetta "$TAG" || { echo "STOP: l'immagine fatturazione-core:$TAG non risulta protetta (crictl, campo pinned): rifai la fase prepara"; exit 1; }
mkdir -p "$HOME/rilascio-fatturazione"
echo "$COMMIT" > "$M"
echo "ESITO: OK $FASE $TAG (commit $COMMIT), immagine protetta. Il servizio in funzione non è cambiato."
EOF
  lancia_remoto
}

# L'etichetta col commit la mette solo la build di `prepara`, che costruisce dopo i test: se è quella di HEAD l'immagine è già verificata.
if [ "$FASE" = prepara ]; then
  apri_collegamento
  echo "== test e build del commit $COMMIT (Docker acceso: i test usano un Postgres di prova)"
  (cd "$S" && npm ci --ignore-scripts >/dev/null && npm run -s typecheck && npm run -s typecheck:test && npm test && npm run -s build) || ferma "test o build falliti"
  echo "== immagine fatturazione-core:$TAG (linux/$ARCH)"
  docker build --platform "linux/$ARCH" --label "fatturazione.commit=$COMMIT" -t "fatturazione-core:$TAG" "$S"
  invia_e_importa
  exit 0
fi

if [ "$FASE" = invia ]; then
  FATTA=$(docker image inspect --format '{{index .Config.Labels "fatturazione.commit"}} {{.Architecture}}' "fatturazione-core:$TAG" 2>/dev/null) \
    || ferma "sul Mac non c'è l'immagine fatturazione-core:$TAG (o Docker è spento): lancia la fase prepara"
  [ "$FATTA" = "$COMMIT $ARCH" ] || ferma "l'immagine fatturazione-core:$TAG sul Mac non porta il commit $COMMIT per $ARCH: lancia la fase prepara"
  apri_collegamento
  invia_e_importa
  exit 0
fi

if [ "$FASE" = applica ]; then
  printf 'Applico fatturazione-core:%s in produzione (il servizio si ferma per circa un minuto). Confermi? (scrivi SI) ' "$TAG"; read -r R
  [ "$R" = "SI" ] || ferma "annullato"
fi

nuovo_remoto
printf 'TAG=%s COMMIT=%s FASE=%s\n' "$TAG" "$COMMIT" "$FASE" >> "$CORPO"
for f in app networkpolicy ingress ingress-crm; do metti_file "$f.yaml" < "$S/k8s/$f.yaml"; done
metti_file job.yaml < "$S/k8s/migrazione-job.yaml"
metti_file conta_storico.sql < "$S/scripts/rilascio/conta-storico.sql"
# Il controllo 7 di verifica-007 pretende heyciar archiviato e reti/visual attivi: era lo stato subito dopo la migrazione, ma le attività si accendono e
# si spengono dal portale (#187). Qui si toglie quel controllo e resta ciò che garantisce lo schema.
sed '/UNION ALL SELECT 7,/,/= ARRAY\[/d' "$S/scripts/rilascio/verifica-007.sql" > "$CARTELLA_TMP/verifica_007.sql"
metti_file verifica_007.sql < "$CARTELLA_TMP/verifica_007.sql"
for n in 008 010 012 013; do metti_file "verifica_$n.sql" < "$S/scripts/rilascio/verifica-$n.sql"; done
# La 005 non ha uno script di verifica proprio: si controlla qui, in sola lettura, che le sue tabelle ci siano.
metti_file verifica_005.sql <<'SQL'
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT CASE WHEN count(*) = 4 THEN 'OK ' ELSE 'KO ' END || 'migrazione 005: tabelle utenti_dashboard, risposte_rapide, sla_business, sla_piani'
  FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('utenti_dashboard', 'risposte_rapide', 'sla_business', 'sla_piani');
SQL
# Usato solo se CLICKUP_TOKEN non è nel Secret (#210): deve essere salvata nel portale. Sola lettura, nessun valore.
metti_file verifica_token.sql <<'SQL'
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT CASE WHEN count(*) = 1 THEN 'OK ' ELSE 'KO ' END || 'Chiave API ClickUp salvata nel portale'
  FROM segreti WHERE chiave = 'CLICKUP_TOKEN' AND left(impostata_da, 2) <> 'r:';
SQL
corpo_protetta
cat >> "$CORPO" <<'EOF'
APPLICATI=0
avviso_fermo() {
  echo "Non ho cambiato il servizio: non c'è nulla da annullare. Incolla tutto questo output."
}
# In "applica" un errore già spiegato qui esce con 20 (3 resta per Keycloak): il Mac capisce che non deve aggiungere altro.
fine() {
  local r=$?
  if [ "$r" != 0 ] && [ "$r" != 3 ] && [ "$FASE" = applica ]; then
    [ "$APPLICATI" = 1 ] || avviso_fermo
    r=20
  fi
  rm -rf "$D" "$0"
  exit "$r"
}
trap fine EXIT
[ "$(cat "$HOME/rilascio-fatturazione/$TAG.commit" 2>/dev/null || true)" = "$COMMIT" ] || { echo "STOP: l'immagine preparata non è quella di questo commit: rifai la fase prepara"; exit 1; }
sudo k3s ctr -n k8s.io images ls -q > "$D/immagini"
# La nuova e quella in funzione (serve per tornare indietro) devono esserci ed essere protette, altrimenti il kubelet può cancellarle.
richiedi_immagine() {
  local v="$1"
  grep -qx "docker.io/library/fatturazione-core:$v" "$D/immagini" || { echo "STOP: immagine fatturazione-core:$v non presente in k3s. $2"; exit 1; }
  protetta "$v" && return 0
  echo "STOP: l'immagine fatturazione-core:$v non è protetta. $2"
  echo "Per proteggerla, dal Mac, poi ripeti questa fase:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s ctr -n k8s.io images label docker.io/library/fatturazione-core:$v io.cri-containerd.pinned=pinned'"
  exit 1
}
richiedi_immagine "$TAG" "Rifai la fase prepara."
IN_USO=$($K -n platform get deployment fatturazione-core -o jsonpath='{.spec.template.spec.containers[0].image}') || IN_USO=""
[[ "${IN_USO##*/}" =~ ^fatturazione-core:[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "STOP: non riesco a leggere quale versione è in funzione"; exit 1; }
richiedi_immagine "${IN_USO##*:}" "È la versione in funzione: senza, non si potrebbe tornare indietro."

# Secret: si leggono solo i NOMI delle chiavi non vuote, mai i valori.
MANCA=0
chiavi() { $K -n platform get secret "$1" -o go-template='{{range $k, $v := .data}}{{if $v}}{{$k}}{{"\n"}}{{end}}{{end}}' > "$D/chiavi"; }
richiedi() {
  local s="$1" k
  shift
  chiavi "$s" || { echo "MANCA il Secret $s"; MANCA=1; return 0; }
  for k in "$@"; do grep -qx "$k" "$D/chiavi" || { echo "MANCA $k nel Secret $s"; MANCA=1; }; done
}
richiedi fatturazione-api-secrets N8N_TOKEN DASHBOARD_TOKEN OWNER_TOKEN KEYCLOAK_CLIENT_SECRET DASHBOARD_SESSION_SECRET
SENZA_TOKEN=0
grep -qx CLICKUP_TOKEN "$D/chiavi" || SENZA_TOKEN=1
for k in STRIPE_API_KEY STRIPE_WEBHOOK_SECRET GC_API_TOKEN GC_WEBHOOK_SECRET TELEGRAM_BOT_TOKEN; do
  grep -qx "$k" "$D/chiavi" || echo "ATTENZIONE: $k non è nel Secret (va bene solo se è già salvata dal portale)"
done
richiedi fatturazione-cifratura cifratura
richiedi fatturazione-secrets PG_DB PG_USER PG_PASS APP_PG_USER APP_PG_PASS
# La copia sul server si può togliere (scripts/vps/togli-chiavi-server.sh): allora la chiave deve essere nel portale.
if [ "$SENZA_TOKEN" = 1 ]; then
  echo "== CLICKUP_TOKEN non è nel Secret: controllo che sia salvata nel portale"
  verifica_sql verifica_token.sql || { echo "MANCA CLICKUP_TOKEN: non è nel Secret fatturazione-api-secrets né salvata nel portale"; MANCA=1; }
fi
[ "$MANCA" = 0 ] || { echo "STOP: mancano dei Secret. Non ho cambiato nulla."; exit 1; }
if [ "$FASE" = controlla ]; then echo "ESITO: OK controlla $TAG (commit, immagini protette e Secret)"; exit 0; fi

for n in 005 007 008 010 012 013; do
  echo "== verifica migrazione $n"
  verifica_sql "verifica_$n.sql" || { echo "STOP: la migrazione $n non risulta applicata e verificata. Non ho cambiato il servizio."; exit 1; }
done

echo "== salvo la configurazione attuale"
salva() {
  $K -n platform get "$1" "$2" -o yaml > "$D/salva.yaml" || return 1
  sed '/^  resourceVersion:/d; /^  uid:/d; /^  creationTimestamp:/d; /^  generation:/d' "$D/salva.yaml" > "$B/$3"
}
# Il primo salvataggio resta quello di riferimento: un secondo "applica" lo riusa, così il ritorno non riapplica mai la versione nuova.
# Chiamata con "||": dentro set -e non vale, ogni passo ha il suo "|| return 1".
salva_precedente() {
  local P="$HOME/rilascio-fatturazione/$TAG.backup" img rep
  B=$(cat "$P" 2>/dev/null || true)
  if [ -n "$B" ] && [ -s "$B/configmap.yaml" ] && [ -s "$B/deployment.yaml" ]; then echo "configurazione precedente già salvata in $B: la riuso"; return 0; fi
  img=$($K -n platform get deployment fatturazione-core -o jsonpath='{.spec.template.spec.containers[0].image}') || return 1
  [ -n "$img" ] || { echo "STOP: non riesco a leggere la versione in funzione"; return 1; }
  if [ "${img##*/}" = "fatturazione-core:$TAG" ]; then echo "STOP: gira già la $TAG e non c'è il salvataggio della versione precedente"; return 1; fi
  rep=$($K -n platform get deployment fatturazione-core -o jsonpath='{.spec.replicas}') || return 1
  [ "$rep" = 1 ] || { echo "STOP: il servizio in funzione ha $rep repliche invece di 1"; return 1; }
  B="$HOME/rilascio-backup/$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$B" || return 1
  salva configmap fatturazione-core-config configmap.yaml || return 1
  salva deployment fatturazione-core deployment.yaml || return 1
  salva networkpolicy fatturazione-core networkpolicy.yaml || echo "(networkpolicy non presente: niente da salvare)"
  salva ingress fatturazione-core-webhooks ingress.yaml || echo "(ingress dei webhook non presente: niente da salvare)"
  mkdir -p "$(dirname "$P")" || return 1
  echo "$B" > "$P" || return 1
  echo "salvata in $B"
}
salva_precedente || exit 1
# La versione a cui tornare si legge dal salvataggio (un secondo "applica" trova già la nuova in funzione).
PREC=$(sed -n 's/^[ -]*image: *\([^ ]*fatturazione-core:[0-9][0-9.]*\) *$/\1/p' "$B/deployment.yaml" | head -n 1)
PREC="${PREC##*/}"
[ -n "$PREC" ] && [ "$PREC" != "fatturazione-core:$TAG" ] || { echo "STOP: nel salvataggio $B non trovo la versione precedente"; exit 1; }
richiedi_immagine "${PREC##*:}" "È la versione a cui tornare in caso di problemi."

ritorno() {
  local n
  echo
  echo "== IL RILASCIO NON È RIUSCITO. Non ho annullato nulla. Manda questo output e NON andare avanti."
  if [ "$SENZA_TOKEN" = 1 ]; then
    case "${PREC##*:}" in
      0.1.* | 0.2.[0-4])
        echo "ATTENZIONE: la versione di prima ($PREC) non parte senza CLICKUP_TOKEN nel Secret. PRIMA di rimetterla, ripristina il Secret dalla copia"
        echo "fatta da togli-chiavi-server.sh (sul VPS, da root: cd /root && bash /root/fatturazione-chiavi/togli-chiavi-server.sh ripristina <file>, file in /root/fatturazione-chiavi)."
        ;;
    esac
  fi
  # Dalla 0.2.2 in poi la versione di prima conosce le righe prese da ClickUp e il database è lo stesso: si rimette l'immagine senza contare nulla.
  case "${PREC##*:}" in
    0.1.* | 0.2.0 | 0.2.1) ;;
    *)
      cat <<RITORNO
La versione di prima ($PREC) va bene anche con le righe già prese da ClickUp. Tutto dal Mac, un passo alla volta.
a) Guarda perché non parte (sola lettura):
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform logs deployment/fatturazione-core --tail=50'
   Se vedi "modalità bloccata" o "controllo contatori", fermati qui: vedi "Se è fermo per la numerazione" in docs/deploy.manifest.md.
b) Solo altrimenti rimetti l'immagine di prima:
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform set image deployment/fatturazione-core app=$PREC && sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s && sudo k3s kubectl -n platform get deployment fatturazione-core -o wide'
   Atteso: READY 1/1 con l'immagine $PREC.
RITORNO
      return 0
      ;;
  esac
  echo "Controllo se l'aggiornamento da ClickUp ha già inserito righe (sola lettura)..."
  n=$(conta_storico) || n=""
  if [ "$n" != 0 ]; then avviso_storico "$n"; return 0; fi
  cat <<RITORNO
Per ora nessuna riga importata. Il database resta com'è (la 012 va bene anche con la versione di prima): per tornare indietro si rimette solo l'immagine di prima ($PREC).
Tutto dal Mac, un passo alla volta e in quest'ordine.
a) Guarda perché non parte (sola lettura):
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform logs deployment/fatturazione-core --tail=50'
   Se vedi "modalità bloccata" o "controllo contatori", fermati qui: vedi "Se è fermo per la numerazione" in docs/deploy.manifest.md.
b) Solo altrimenti ferma il servizio, così non può importare nulla mentre controlli:
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=0 && sudo k3s kubectl -n platform get deployment fatturazione-core'
c) A servizio fermo, controlla le righe importate (sola lettura):
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/conta-storico.sh
d) Solo con "ESITO: OK nessuna riga importata" rimetti l'immagine di prima:
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform set image deployment/fatturazione-core app=$PREC'
   Con righe importate o controllo non riuscito NON farlo: segui quello che stampa il controllo.
e) Riaccendi:
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=1 && sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s && sudo k3s kubectl -n platform get deployment fatturazione-core -o wide'
   Atteso: READY 1/1 con l'immagine $PREC.
RITORNO
}

# Blocco dei numeri (src/index.ts): il servizio parte ma resta "non pronto". Conta l'ultimo messaggio sul tema negli ultimi $1 secondi.
# BLOCCO = campi | numeri | forza | controllo | altro | nessuno | ignoto (log non leggibile).
COPPIA='contatore 20[0-9]{2}\|(fattura|proforma|nota_credito) = [0-9]+ < massimo trovato [0-9]+'
RIGA=""
leggi_blocco() {
  BLOCCO=ignoto
  RIGA=""
  $K -n platform logs deployment/fatturazione-core --since="$1s" > "$D/log" 2>/dev/null || return 0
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

# Cosa dire quando dopo i manifest il servizio non è pronto. Se è fermo per i numeri NON si propone di tornare indietro.
non_pronto() {
  local anno tipo massimo
  leggi_blocco "$((SECONDS - INIZIO + 5))"
  case "$BLOCCO" in
    campi)
      echo "== FERMO: un campo della numerazione configurato non c'è più nella lista di ClickUp. Non riallineare e non tornare indietro: incolla tutto, compresa questa riga:"
      echo "$RIGA"
      ;;
    numeri)
      echo
      echo "== FERMO PER LA NUMERAZIONE. La $TAG è installata ma non assegna numeri: il contatore è indietro rispetto a un numero già presente."
      echo "NON tornare alla versione precedente: potrebbe non vedere quel numero ed emettere un doppione. Incolla questo output."
      echo "1) Controlla in ClickUp e presso l'Agenzia delle Entrate che il numero \"massimo trovato\" sia vero. Il contatore può solo salire."
      echo "   Se è un errore di battitura, correggilo in ClickUp: il servizio ricontrolla ogni minuto e riparte da solo, senza riallineare."
      echo "2) Solo per i numeri veri, dal Mac:"
      grep -oE "$COPPIA" <<<"$RIGA" | sed -E 's/^contatore ([0-9]+)\|([a-z_]+) = [0-9]+ < massimo trovato ([0-9]+)$/\1 \2 \3/' | while read -r anno tipo massimo; do
        echo "   $anno $tipo: massimo trovato $massimo"
        echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/riallinea.sh $anno $tipo $massimo"
      done
      echo "3) Poi, dopo un minuto:"
      echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh"
      ;;
    controllo)
      echo "== IL CONTROLLO DEI CONTATORI NON RIESCE (database o ClickUp non raggiungibili): il servizio ritenta ogni minuto. Non riallineare e non tornare indietro."
      echo "Aspetta qualche minuto, poi controlla; se resta fermo incolla tutto:"
      echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh"
      ;;
    forza)
      echo "== FERMO PER FORZA_BLOCCO: il blocco è acceso a mano nella configurazione. Non riallineare e non tornare indietro: incolla tutto."
      ;;
    altro)
      echo "== SERVIZIO BLOCCATO per un altro motivo. Non riallineare e non tornare indietro: incolla tutto, compresa questa riga:"
      echo "$RIGA"
      ;;
    *)
      $K -n platform logs deployment/fatturazione-core --tail=20 || true
      ritorno
      ;;
  esac
}

# Fino a 300 s, a pezzi di 15: un blocco che non si scioglie da solo (numeri, FORZA_BLOCCO, altro) si riconosce senza aspettare tutto.
attendi_pronto() {
  local i
  for ((i = 0; i < 20; i++)); do
    # Il pod è pronto anche a numerazione ferma (#210): il rollout riuscito non basta, serve /readyz.
    if $K -n platform rollout status deployment/fatturazione-core --timeout=15s > "$D/rollout" 2>&1; then
      if $K -n platform get --raw "/api/v1/namespaces/platform/services/fatturazione-core:http/proxy/readyz" >/dev/null 2>&1; then cat "$D/rollout"; return 0; fi
      sleep 15
    fi
    leggi_blocco "$((SECONDS - INIZIO + 5))"
    case "$BLOCCO" in campi | numeri | forza | altro) break ;; esac
  done
  cat "$D/rollout"
  return 1
}

echo "== applico i manifest"
APPLICATI=1
INIZIO=$SECONDS
$K apply -f "$D/app.yaml" -f "$D/networkpolicy.yaml" -f "$D/ingress.yaml" -f "$D/ingress-crm.yaml" || { ritorno; exit 1; }
echo "== attendo che il servizio sia pronto (fino a 5 minuti)"
attendi_pronto || { non_pronto; exit 1; }
echo "== readyz"
$K -n platform get --raw "/api/v1/namespaces/platform/services/fatturazione-core:http/proxy/readyz" || { echo; non_pronto; exit 1; }
echo
echo "== Keycloak raggiunto dal pod"
KC=0
$K -n platform exec deployment/fatturazione-core -- /nodejs/bin/node -e 'fetch("https://auth.gazzolaelia.it/realms/p-gestione/.well-known/openid-configuration",{signal:AbortSignal.timeout(10000)}).then(r=>{console.log("HTTP "+r.status);process.exit(r.ok?0:1)}).catch(()=>{console.log("non raggiungibile");process.exit(1)})' || KC=1
if [ "$KC" != 0 ]; then
  echo "ESITO: PARZIALE applica $TAG. Il servizio è attivo, ma il pod NON raggiunge Keycloak: il login del portale non funziona. Non tornare indietro da solo, manda questo output. Configurazione precedente in $B"
  exit 3
fi
echo "ESITO: OK applica $TAG. Configurazione precedente in $B"
EOF
if [ "$FASE" = applica ]; then
  fine_locale() {
    local r=$?
    case "$r" in 0 | 3 | 20) ;; *) avviso_ignoto ;; esac
    (exit "$r") || pulizia
    pulizia
  }
  trap fine_locale EXIT
fi
lancia_remoto

#!/usr/bin/env bash
# Rilascio sul VPS, da una sessione già root (#208). Non si lancia dal repo: fa parte del pacchetto di scripts/rilascio/mac.sh, che stampa il comando completo.
#   bash rilascio.sh                        controlli, una sola conferma "SI", poi backup, verifiche delle migrazioni, applica, /readyz, verifica finale
#   bash rilascio.sh --accetto-differenze   come sopra, anche se la configurazione del cluster è diversa da quella del rilascio (dopo averle lette)
#   bash rilascio.sh esito                  com'è andata l'ultima esecuzione (anche dopo una caduta del collegamento)
# Si può rilanciare: ogni volta ricontrolla tutto e non sovrascrive la configurazione salvata per il ritorno.
# Esiti (uscita): OK (0), FERMO prima di cambiare (1), PARZIALE (3), SCONOSCIUTO (4), FERMO PER LA NUMERAZIONE (5).
OP=rilascio
# shellcheck source=scripts/rilascio/vps/comune.sh
source "$(dirname "$0")/comune.sh"
DIFFERENZE_OK="${2:-}"

# Secret: si leggono solo i NOMI delle chiavi non vuote, mai i valori.
chiavi() { $K -n "$NS" get secret "$1" -o go-template='{{range $k, $v := .data}}{{if $v}}{{$k}}{{"\n"}}{{end}}{{end}}' > "$D/chiavi"; }
MANCA=0
richiedi() {
  local s="$1" k
  shift
  chiavi "$s" || { echo "MANCA il Secret $s"; MANCA=1; return 0; }
  for k in "$@"; do grep -qx "$k" "$D/chiavi" || { echo "MANCA $k nel Secret $s"; MANCA=1; }; done
}

controlla_secret() {
  local k senza=0
  echo "== Secret (solo i nomi)"
  richiedi fatturazione-api-secrets N8N_TOKEN DASHBOARD_TOKEN OWNER_TOKEN KEYCLOAK_CLIENT_SECRET DASHBOARD_SESSION_SECRET
  grep -qx CLICKUP_TOKEN "$D/chiavi" 2>/dev/null || senza=1
  for k in STRIPE_API_KEY STRIPE_WEBHOOK_SECRET GC_API_TOKEN GC_WEBHOOK_SECRET BREVO_API_KEY TELEGRAM_BOT_TOKEN; do
    grep -qx "$k" "$D/chiavi" 2>/dev/null || echo "ATTENZIONE: $k non è nel Secret (va bene solo se è già salvata dal portale)"
  done
  richiedi fatturazione-cifratura cifratura
  richiedi fatturazione-secrets PG_DB PG_USER PG_PASS APP_PG_USER APP_PG_PASS
  if [ "$senza" = 1 ]; then
    echo "== CLICKUP_TOKEN non è nel Secret: controllo che sia salvata nel portale"
    metti_sql verifica_chiave_clickup.sql verifica_chiave_clickup.sql
    verifica_sql verifica_chiave_clickup.sql || { echo "MANCA CLICKUP_TOKEN: non è nel Secret fatturazione-api-secrets né salvata nel portale"; MANCA=1; }
  fi
  [ "$MANCA" = 0 ] || ferma "mancano dei Secret (vedi sopra)"
}

controlla_disco() {
  local riga liberi usato
  riga=$(df -Pk /var/lib/rancher 2>/dev/null | sed -n 2p) || riga=""
  [ -n "$riga" ] || riga=$(df -Pk / | sed -n 2p)
  liberi=$(awk '{print $4}' <<<"$riga")
  usato=$(awk '{sub(/%/, "", $5); print $5}' <<<"$riga")
  [[ "$liberi" =~ ^[0-9]+$ ]] || ferma "non riesco a leggere lo spazio su disco"
  echo "== disco: $((liberi / 1024)) MB liberi, usato ${usato}%"
  [ "$liberi" -ge 1572864 ] || ferma "meno di 1,5 GB liberi sul disco"
  [ "$usato" -lt 70 ] 2>/dev/null || echo "ATTENZIONE: disco oltre il 70%: il kubelet cancella le immagini non protette (quelle di questo rilascio lo sono)"
}

controlla_configurazione() {
  echo "== configurazione del cluster contro quella del rilascio (solo nomi)"
  cp "$SRC/cm.yaml" "$D/cm.yaml"
  D="$D" bash -euo pipefail -c 'K="k3s kubectl"; source "$1"' sh "$SRC/confronta.sh" > "$D/confronto" 2>&1 \
    || { cat "$D/confronto"; ferma "non riesco a confrontare la configurazione"; }
  grep -v '^ESITO:' "$D/confronto" || true
  # Un solo cambio è atteso in questo rilascio e non lo ferma: la quota di ClickUp da 40 a 90 richieste al minuto. Con altri valori la riga resta una differenza.
  if grep -qx $'CLICKUP_RPM\t"40"' "$D/cluster" 2>/dev/null && grep -qx $'CLICKUP_RPM\t"90"' "$D/repo" 2>/dev/null; then
    echo "Atteso in questo rilascio: CLICKUP_RPM passa da 40 a 90 (richieste a ClickUp al minuto)."
    sed -i.bak '/^valore diverso: CLICKUP_RPM$/d' "$D/confronto"
  fi
  if grep -qE '^(solo nel cluster|solo nel repo|valore diverso):' "$D/confronto"; then
    [ "$DIFFERENZE_OK" = --accetto-differenze ] || ferma "la configurazione del cluster è diversa da quella del rilascio (righe qui sopra).
Se sono differenze volute da questo rilascio, dopo il quale vale il repo, rilancia:  bash $PKG/rilascio.sh --accetto-differenze"
    echo "Differenze accettate: dopo il rilascio vale la configurazione del repo."
  fi
}

importa_immagine() {
  echo "== import dell'immagine fatturazione-core:$TAG (il servizio non cambia)"
  gunzip -c "$PKG/immagine.tar.gz" | k3s ctr -n k8s.io images import - > "$D/import" 2>&1 || { cat "$D/import"; ferma "import dell'immagine fallito"; }
  immagine_pronta "$TAG" || ferma "l'immagine fatturazione-core:$TAG non risulta presente e protetta dopo l'import"
}

# Voci che dalla 0.2.6 non sono più in Impostazioni > Variabili (#215): se una era stata salvata dal portale non si legge più. Solo i NOMI, mai i valori,
# e solo per informare: se non si legge si va avanti.
voci_non_piu_lette() {
  echo "== voci delle Variabili che non si leggono più dal portale (solo i nomi)"
  metti_sql voci_fuori_pagina.sql voci-fuori-pagina.sql
  if (SOFT=1; job_sql voci_fuori_pagina.sql > "$D/job.out" 2>&1 && [ "$LOG_LETTO" = 1 ] && grep -qx FINE <<<"$LOG" \
      && { grep -E '^VOCE [A-Z0-9_]+$' <<<"$LOG" || true; } > "$D/voci") > /dev/null 2>&1; then
    if [ -s "$D/voci" ]; then
      sed 's/^VOCE /  - /' "$D/voci"
      echo "Erano salvate dal portale: dopo il rilascio vale il valore del server o quello predefinito."
    else
      echo "Nessuna salvata dal portale."
    fi
  else
    echo "Non riesco a leggerle: vado avanti. Se ne avevi salvata una dal portale, dopo il rilascio vale il valore del server o quello predefinito."
  fi
}

fotografa() { # file di destinazione
  metti_sql fotografia.sql fotografia.sql
  job_sql fotografia.sql > "$D/job.out" 2>&1 || return 1
  [ "$LOG_LETTO" = 1 ] || return 1
  grep -E '^(contatore|conteggio|documento) ' <<<"$LOG" > "$1" || true
}

prepara() {
  local img v replicas
  radice
  trap chiusura EXIT
  blocca
  programmi k3s python3 sha256sum gunzip setsid df
  echo "== rilascio $TAG (commit $(cat "$PKG/COMMIT")): controlli, nulla cambia prima della conferma"
  impronte
  prepara_temp

  echo "== contesto"
  img=$(immagine_in_uso) || ferma "non leggo il Deployment $DEP nel namespace $NS: è il VPS giusto?"
  v=$(versione_di "$img") || ferma "non riconosco la versione in funzione"
  echo "in funzione: $v"
  ! minore "$v" "$MINIMA" || ferma "in funzione c'è la $v: questo rilascio parte dalla $MINIMA"
  ! minore "$TAG" "$v" || ferma "in funzione c'è la $v, più nuova di questo pacchetto"
  [ "$v" != "$TAG" ] || [ -s "$STATO/prima/deployment.yaml" ] || ferma "gira già la $TAG e non c'è il salvataggio della versione precedente"
  replicas=$($K -n "$NS" get deployment "$DEP" -o jsonpath='{.spec.replicas}') || ferma "non leggo le repliche"
  [ "$replicas" = 1 ] || ferma "il servizio ha $replicas repliche invece di 1"
  $K -n "$NS" get cronjob fatturazione-backup -o name > /dev/null || ferma "manca il CronJob del backup"

  controlla_disco
  controlla_secret
  controlla_configurazione
  importa_immagine
  # Serve per tornare indietro.
  immagine_pronta "$v" || ferma "l'immagine in funzione ($v) non risulta presente e protetta: senza, non si potrebbe tornare indietro"

  echo "== fotografia dei documenti prima del rilascio"
  fotografa "$D/prima" || ferma "non riesco a leggere i documenti dal database"
  cat "$D/prima"
  mkdir -p "$STATO"
  cp "$D/prima" "$STATO/fotografia-prima-$(date +%Y%m%d-%H%M%S)"
  ! minore "$v" 0.2.6 || voci_non_piu_lette

  cat <<RIEPILOGO

== RIEPILOGO
  versione: $v -> $TAG
  backup del database adesso, verificato: senza, mi fermo
  nessuna migrazione nuova: controllo solo che quelle di prima ci siano
  il servizio si ferma per circa un minuto; la versione di prima resta per il ritorno
  Prima di confermare: in ClickUp nessuna task deve avere la casella fattura spuntata e nr-fattura vuoto.
RIEPILOGO
  conferma SI
  distacca
}

# Il primo salvataggio della versione di prima resta quello di riferimento: un secondo lancio non lo sovrascrive mai con la versione nuova.
salva_oggetto() { # tipo, nome, file
  $K -n "$NS" get "$1" "$2" -o yaml > "$D/salva.yaml" || return 1
  sed '/^  resourceVersion:/d; /^  uid:/d; /^  creationTimestamp:/d; /^  generation:/d' "$D/salva.yaml" > "$STATO/prima.nuovo/$3"
}
salva_precedente() {
  local prima="$STATO/prima" img
  img=$(immagine_in_uso) || ferma "non leggo la versione in funzione"
  if [ -s "$prima/deployment.yaml" ]; then
    # Gira la nuova, o la stessa versione salvata: il salvataggio vale ancora.
    if [ "$(versione_di "$img")" = "$TAG" ] || [ "$(versione_salvata)" = "$(versione_di "$img")" ]; then
      echo "configurazione precedente già salvata in $prima: la riuso"
      return 0
    fi
  fi
  [ "$(versione_di "$img")" != "$TAG" ] || ferma "gira già la $TAG e non c'è il salvataggio della versione precedente"
  rm -rf "$prima.nuovo"
  mkdir -p "$prima.nuovo"
  salva_oggetto configmap fatturazione-core-config configmap.yaml || ferma "non salvo la ConfigMap"
  salva_oggetto deployment "$DEP" deployment.yaml || ferma "non salvo il Deployment"
  salva_oggetto networkpolicy "$DEP" networkpolicy.yaml || ferma "non salvo la NetworkPolicy"
  salva_oggetto ingress fatturazione-core-webhooks ingress.yaml || ferma "non salvo l'ingress dei webhook"
  salva_oggetto ingress fatturazione-core-crm ingress-crm.yaml || ferma "non salvo l'ingress del portale"
  [ ! -d "$prima" ] || mv "$prima" "$prima.$(date +%Y%m%d-%H%M%S)"
  mv "$prima.nuovo" "$prima"
  echo "configurazione precedente salvata in $prima"
}
versione_salvata() {
  local img
  img=$(sed -n 's/^[ -]*image: *\([^ ]*fatturazione-core:[0-9][0-9.]*\) *$/\1/p' "$STATO/prima/deployment.yaml" | sed -n 1p)
  versione_di "$img"
}

comando_ritorno="bash $PKG/ritorno.sh"
non_pronto() {
  leggi_blocco "$((SECONDS - INIZIO + 5))"
  case "$BLOCCO" in
    numeri | campi) esito "$(testo_numerazione "$BLOCCO")" 5 ;;
    controllo)
      esito "ESITO: PARZIALE $OP $TAG: installata, ma il controllo dei numeri non riesce (database o ClickUp): il servizio ritenta ogni minuto.
Non riallineare. Aspetta qualche minuto e rilancia:  bash $PKG/rilascio.sh esito  poi, dal Mac, scripts/rilascio/verifica.sh" 3 ;;
    forza | altro)
      esito "ESITO: PARZIALE $OP $TAG: installata, ma il servizio è bloccato per un motivo che non è la numerazione. Incolla tutto, compresa questa riga:
$RIGA" 3 ;;
    *)
      $K -n "$NS" logs "deployment/$DEP" --tail=20 || true
      esito "ESITO: PARZIALE $OP $TAG: manifest applicati ma il servizio non è pronto. Incolla tutto.
Per tornare alla versione di prima, un comando:  $comando_ritorno" 3 ;;
  esac
}

esegui() {
  local n v
  inizia_esecuzione
  backup_adesso

  for n in 013 005 007 008 010 012; do
    echo "== verifica migrazione $n"
    metti_sql "verifica_$n.sql" "verifica_$n.sql"
    verifica_sql "verifica_$n.sql" || ferma "la migrazione $n non risulta applicata e verificata: questo rilascio non applica migrazioni. Incolla tutto."
  done

  echo "== salvo la configurazione attuale"
  salva_precedente
  v=$(versione_salvata) || ferma "nel salvataggio non trovo la versione precedente"
  [ "$v" != "$TAG" ] || ferma "nel salvataggio c'è la versione nuova invece di quella di prima"
  immagine_pronta "$v" || ferma "l'immagine della versione di prima ($v) non risulta presente e protetta"

  echo "== applico i manifest"
  CAMBIATO=1
  INIZIO=$SECONDS
  $K apply -f "$SRC/k8s/app.yaml" -f "$SRC/k8s/networkpolicy.yaml" -f "$SRC/k8s/ingress.yaml" -f "$SRC/k8s/ingress-crm.yaml" \
    || esito "ESITO: PARZIALE $OP $TAG: applica dei manifest fallita, può essere avvenuta solo in parte. Incolla tutto.
Puoi rilanciare  bash $PKG/rilascio.sh  oppure tornare indietro con:  $comando_ritorno" 3
  echo "== attendo che il servizio sia pronto (/readyz)"
  attendi_pronto "$TAG" "$INIZIO" || non_pronto
  cat "$D/rollout"

  echo "== Keycloak raggiunto dal pod"
  $K -n "$NS" exec "deployment/$DEP" -- /nodejs/bin/node -e 'fetch("https://auth.gazzolaelia.it/realms/p-gestione/.well-known/openid-configuration",{signal:AbortSignal.timeout(10000)}).then(r=>{console.log("HTTP "+r.status);process.exit(r.ok?0:1)}).catch(()=>{console.log("non raggiungibile");process.exit(1)})' \
    || esito "ESITO: PARZIALE $OP $TAG: il servizio è attivo ma il pod NON raggiunge Keycloak: il login del portale non funziona. Non tornare indietro da solo: incolla tutto." 3

  echo "== verifica finale"
  $K -n "$NS" get pods -l app=fatturazione-core -o wide || true
  $K -n "$NS" logs "deployment/$DEP" --since=10m > "$D/log" 2>/dev/null || true
  grep ANOMALIA "$D/log" | tail -10 || true
  pronto || non_pronto

  echo "== fotografia dei documenti dopo il rilascio"
  if (SOFT=1; fotografa "$D/dopo"); then
    cat "$D/dopo"
    cp "$D/dopo" "$STATO/fotografia-dopo-$(date +%Y%m%d-%H%M%S)"
    fotografa_confronto
  else
    echo "Fotografia dopo non riuscita: il rilascio è comunque fatto. Confrontala dal Mac con scripts/rilascio/documenti.sh."
  fi

  # Il popup OTP si installa dalla 0.2.6: lo si chiede solo a chi parte da prima ($v è la versione di partenza salvata).
  local popup=""
  if minore "$v" 0.2.6; then
    popup="
Adesso, da root, per PRIMA cosa il popup OTP (finché non lo lanci, ogni 5 minuti si rifà l'accesso completo):
  popup OTP:            bash $PKG/keycloak-otp/installa.sh"
  fi

  esito "ESITO: OK rilascio $TAG: servizio pronto, login raggiungibile.
Ritorno alla versione di prima (solo se serve):  $comando_ritorno$popup
Poi, quando vuoi:
  chiavi dal server:    bash $PKG/togli-chiavi-server.sh
  togliere le prove:    bash $PKG/togli-prova.sh <anno> <proforma> [fattura] [nota]
I passi dopo, in ordine: docs/guida-dopo-0.2.9.md (nel repo sul Mac)." 0
}
fotografa_confronto() {
  local ultima
  ultima=$(ls -1 "$STATO"/fotografia-prima-* | sort | tail -1)
  if [ "$(grep '^contatore ' "$ultima" || true)" = "$(grep '^contatore ' "$D/dopo" || true)" ]; then
    echo "contatori uguali a prima"
  else
    echo "ATTENZIONE: i contatori sono cambiati rispetto a prima: controlla se è arrivato un documento vero."
  fi
}

case "${1:-}" in
  "") prepara ;;
  --accetto-differenze) DIFFERENZE_OK=--accetto-differenze; prepara ;;
  --esegui) esegui ;;
  esito) mostra_esito ;;
  *) echo "uso: bash $0 [--accetto-differenze | esito]"; exit 1 ;;
esac

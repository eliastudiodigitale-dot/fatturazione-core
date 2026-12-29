#!/usr/bin/env bash
# Ritorno alla versione di prima, da root, un comando (parte del pacchetto di scripts/rilascio/mac.sh):
#   bash ritorno.sh           controlli, conferma "RITORNA", poi ripristino e attesa di /readyz
#   bash ritorno.sh esito     com'è andata l'ultima esecuzione
# Rimette la configurazione salvata da rilascio.sh: il Deployment intero (immagine e prontezza insieme, mai "set image"), ConfigMap, NetworkPolicy e
# ingress. Solo se la versione di prima è più vecchia della 0.2.5 e CLICKUP_TOKEN è stato tolto dal Secret, la rimette prima dalla copia di
# togli-chiavi-server.sh: senza, quella versione non parte.
# Non torna mai sotto la 0.2.4 e si rifiuta se il servizio è fermo per la numerazione.
# Nessuna migrazione da annullare. Le due voci del popup OTP nel Secret restano: le versioni di prima le ignorano.
OP=ritorno
# shellcheck source=scripts/rilascio/vps/comune.sh
source "$(dirname "$0")/comune.sh"
PRIMA="$STATO/prima"
SEC=fatturazione-api-secrets

versione_salvata() {
  local img
  img=$(sed -n 's/^[ -]*image: *\([^ ]*fatturazione-core:[0-9][0-9.]*\) *$/\1/p' "$PRIMA/deployment.yaml" | sed -n 1p)
  versione_di "$img"
}
token_nel_secret() {
  $K -n "$NS" get secret "$SEC" -o go-template='{{range $k, $v := .data}}{{if $v}}{{$k}}{{"\n"}}{{end}}{{end}}' > "$D/nomi" || return 2
  grep -qx CLICKUP_TOKEN "$D/nomi"
}
# La copia più recente di togli-chiavi-server.sh che contiene la chiave. Stampa il percorso, mai il contenuto.
copia_con_token() {
  local f
  for f in $(ls -1 "$CHIAVI_DIR"/secret-prima-*.yaml 2>/dev/null | sort -r); do
    if grep -qE '^  CLICKUP_TOKEN: [A-Za-z0-9+/=]+$' "$f"; then printf '%s' "$f"; return 0; fi
  done
  return 1
}

prepara() {
  local v ora r copia=""
  radice
  trap chiusura EXIT
  blocca
  programmi k3s python3 sha256sum setsid
  impronte
  prepara_temp
  [ -s "$PRIMA/deployment.yaml" ] && [ -s "$PRIMA/configmap.yaml" ] || ferma "non c'è la configurazione salvata da rilascio.sh in $PRIMA: non c'è nulla a cui tornare"
  v=$(versione_salvata) || ferma "nel salvataggio non trovo la versione precedente"
  ! minore "$v" "$MINIMA" || ferma "il salvataggio porta alla $v: non si torna mai sotto la $MINIMA"
  [ "$v" != "$TAG" ] || ferma "nel salvataggio c'è la stessa versione $TAG"
  ora=$(versione_di "$(immagine_in_uso)") || ferma "non leggo la versione in funzione"
  if ! pronto; then
    leggi_blocco 2592000
    case "$BLOCCO" in
      numeri | campi) esito "ESITO: FERMO PER LA NUMERAZIONE $OP $TAG: NON torno alla $v. Con la numerazione ferma quella versione potrebbe non vedere il numero ed emettere un doppione.
Non ho cambiato nulla: resta in funzione la $ora. Sblocca questa versione così:
$(passi_numerazione "$BLOCCO")" 5 ;;
    esac
  fi
  immagine_pronta "$v" || ferma "l'immagine fatturazione-core:$v non c'è più in k3s (o non si protegge)"
  r=0
  if minore "$v" 0.2.5; then token_nel_secret || r=$?; fi
  [ "$r" != 2 ] || ferma "non leggo i nomi del Secret $SEC"
  if [ "$r" = 1 ]; then
    copia=$(copia_con_token) || ferma "CLICKUP_TOKEN non è nel Secret e in $CHIAVI_DIR non c'è una copia che la contenga: la $v non partirebbe.
Va rimessa a mano nel Secret $SEC prima di tornare indietro."
  fi
  echo "== in funzione: $ora. Torno alla: $v (configurazione salvata in $PRIMA)"
  [ -z "$copia" ] || echo "CLICKUP_TOKEN non è nel Secret: la rimetto (solo quella) da $copia"
  if minore "$v" 0.2.6; then
    echo "Se il popup OTP è attivo: nella $v il riquadro del codice resta vuoto e si usa «Apri nella pagina». Per riaverlo, PRIMA di tornare indietro va tolto il popup:"
    echo "  qui sotto rispondi no (o esci con Ctrl-C), lancia il comando che segue e solo dopo rilancia questo script."
    echo "  Finché questo script aspetta la risposta tiene il blocco, e il comando si fermerebbe."
    echo "  bash $PKG/keycloak-otp/installa.sh ritorna"
  fi
  echo "Il servizio si ferma per circa un minuto."
  conferma RITORNA
  distacca
}

esegui() {
  local v f r=0 copia valore i ora=""
  inizia_esecuzione
  v=$(versione_salvata) || ferma "nel salvataggio non trovo la versione precedente"
  if minore "$v" 0.2.5; then token_nel_secret || r=$?; fi
  [ "$r" != 2 ] || ferma "non leggo i nomi del Secret $SEC"
  if [ "$r" = 1 ]; then
    echo "== rimetto CLICKUP_TOKEN nel Secret"
    copia=$(copia_con_token) || ferma "non trovo la copia con CLICKUP_TOKEN"
    # Il valore passa dalla copia di root a kubectl solo per standard input, con comandi interni della shell: mai negli argomenti né in un altro file.
    valore=$(sed -n 's/^  CLICKUP_TOKEN: \([A-Za-z0-9+/=]*\)$/\1/p' "$copia" | sed -n 1p)
    [ -n "$valore" ] || ferma "la copia non contiene CLICKUP_TOKEN"
    CAMBIATO=1
    printf '{"data":{"CLICKUP_TOKEN":"%s"}}' "$valore" | $K -n "$NS" patch secret "$SEC" --type merge --patch-file /dev/stdin > /dev/null \
      || esito "ESITO: PARZIALE $OP $TAG: non sono riuscito a rimettere CLICKUP_TOKEN. Il servizio non è cambiato. Rilancia:  bash $PKG/ritorno.sh" 3
    valore=""
  fi
  echo "== rimetto la configurazione salvata"
  CAMBIATO=1
  for f in configmap networkpolicy ingress ingress-crm deployment; do
    [ -s "$PRIMA/$f.yaml" ] || continue
    $K -n "$NS" replace -f "$PRIMA/$f.yaml" \
      || esito "ESITO: PARZIALE $OP $TAG: non ho rimesso $f (i passi prima sono fatti). Rilancia:  bash $PKG/ritorno.sh" 3
  done
  echo "== attendo che la $v sia pronta (/readyz)"
  INIZIO=$SECONDS
  for ((i = 0; i < GIRI; i++)); do
    if $K -n "$NS" rollout status "deployment/$DEP" --timeout=15s > "$D/rollout" 2>&1; then
      ora=$(versione_di "$(immagine_in_uso)") || ora=""
      if [ "$ora" = "$v" ] && pronto; then
        esito "ESITO: OK ritorno: in funzione la $v e pronta.
Per rimettere la $TAG:  bash $PKG/rilascio.sh" 0
      fi
    fi
    leggi_blocco "$((SECONDS - INIZIO + 5))"
    case "$BLOCCO" in numeri | campi) esito "ESITO: FERMO PER LA NUMERAZIONE $OP $TAG: configurazione della $v rimessa, in funzione la $v, ma la numerazione è ferma: non assegna numeri. Sbloccala così:
$(passi_numerazione "$BLOCCO")" 5 ;; esac
    sleep 5
  done
  $K -n "$NS" logs "deployment/$DEP" --tail=30 || true
  esito "ESITO: PARZIALE $OP $TAG: configurazione della $v rimessa, ma il servizio non risulta pronto. Incolla tutto." 3
}

case "${1:-}" in
  "") prepara ;;
  --esegui) esegui ;;
  esito) mostra_esito ;;
  *) echo "uso: bash $0 [esito]"; exit 1 ;;
esac

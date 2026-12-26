#!/usr/bin/env bash
# Pulizia dei vecchi dati dei clienti (#63.6, #85, #209), da root, un comando (parte del pacchetto di scripts/rilascio/mac.sh):
#   bash pulizia.sh           conta (sola lettura), conferma "PULISCI", backup, cancellazione, VACUUM, controllo
#   bash pulizia.sh esito     com'è andata l'ultima esecuzione
# Toglie SOLO: nel payload dei documenti già abbinati a una task di ClickUp tutto ciò che non è nella lista bianca (righe, cliente, note, progetto),
# e il contenuto degli eventi Stripe/GoCardless già elaborati o più vecchi di 30 giorni. Mai numeri, date, totali, stati, contatori, id degli eventi.
# I dati cancellati restano nei backup: nei dump sul VPS (30 giorni, tolti dal backup successivo alla scadenza), compreso quello fatto qui subito prima,
# e nelle copie cifrate su B2.
OP=pulizia
# shellcheck source=scripts/rilascio/vps/comune.sh
source "$(dirname "$0")/comune.sh"

valore() { sed -n "s/^$1 \([0-9]*\)$/\1/p" <<<"$LOG" | sed -n 1p; }
conta() {
  metti_sql pulizia_conta.sql pulizia-conta-testa.sql pulizia-frammento.sql pulizia-conta-coda.sql
  job_sql pulizia_conta.sql > "$D/job.out" 2>&1 || return 1
  [ "$LOG_LETTO" = 1 ] && grep -qx FINE <<<"$LOG" || return 1
  grep -E '^(documenti|eventi|altri)_[a-z_]+ [0-9]+$|^non_abbinato ' <<<"$LOG"
  DOC=$(valore documenti_da_pulire)
  EV=$(valore eventi_da_svuotare)
  [ -n "$DOC" ] && [ -n "$EV" ]
}
# Come in rilascio.sh: il controllo 7 (attività accese o spente dal portale) non c'è.
verifica_007() {
  metti_sql verifica_007.sql verifica_007.sql
  verifica_sql verifica_007.sql
}

prepara() {
  radice
  trap chiusura EXIT
  blocca
  programmi k3s python3 sha256sum setsid
  impronte
  prepara_temp
  echo "== verifica 007 prima (deve essere OK)"
  verifica_007 || ferma "verifica-007 non è OK già adesso: va capito prima di cancellare qualcosa"
  echo "== conteggio (sola lettura, solo numeri e id)"
  conta || ferma "non riesco a contare"
  if [ "$DOC" = 0 ] && [ "$EV" = 0 ]; then esito "ESITO: OK pulizia: niente da cancellare. Non ho cambiato nulla." 0; fi
  echo
  echo "Cancello le righe e gli altri dati dal payload di $DOC documenti e svuoto il contenuto di $EV eventi. NON si annulla: resta solo il backup."
  conferma PULISCI
  distacca
}

esegui() {
  inizia_esecuzione
  backup_adesso
  echo "== cancellazione (una sola transazione)"
  metti_sql pulizia_scrivi.sql pulizia-scrivi-testa.sql pulizia-frammento.sql pulizia-scrivi-coda.sql
  job_sql pulizia_scrivi.sql || ferma "la cancellazione è fallita e la transazione è annullata: nessun dato cambiato"
  CAMBIATO=1
  echo "== VACUUM"
  # Stesso Job senza "-1": VACUUM non può stare in una transazione.
  mkdir "$D/vuoto"
  sed 's/ -1 -f / -f /' "$SRC/k8s/migrazione-job.yaml" > "$D/vuoto/job.yaml"
  ! grep -q ' -1 -f ' "$D/vuoto/job.yaml" || esito "ESITO: PARZIALE $OP $TAG: dati cancellati, VACUUM non lanciato. Incolla tutto." 3
  cp "$SRC/sql/pulizia-vacuum.sql" "$D/vuoto/pulizia_vacuum.sql"
  if ! (SOFT=1; D="$D/vuoto"; job_sql pulizia_vacuum.sql); then
    esito "ESITO: PARZIALE $OP $TAG: dati cancellati, ma il VACUUM non è riuscito (lo spazio non è ancora liberato). Rilancia più tardi e incolla l'output." 3
  fi
  echo "== controllo dopo"
  conta || esito "ESITO: PARZIALE $OP $TAG: dati cancellati, controllo dopo non riuscito. Rilancia  bash $PKG/pulizia.sh  per contare." 3
  [ "$DOC" = 0 ] && [ "$EV" = 0 ] || esito "ESITO: PARZIALE $OP $TAG: restano $DOC documenti e $EV eventi da pulire. Incolla tutto." 3
  verifica_007 || esito "ESITO: PARZIALE $OP $TAG: dati cancellati ma verifica-007 non è OK. Incolla tutto." 3
  esito "ESITO: OK pulizia: cancellati i vecchi dati, VACUUM fatto, verifica-007 OK.
I dati restano ancora nei backup: nei dump sul VPS (30 giorni), compreso quello di poco fa, e nelle copie cifrate su B2." 0
}

case "${1:-}" in
  "") prepara ;;
  --esegui) esegui ;;
  esito) mostra_esito ;;
  *) echo "uso: bash $0 [esito]"; exit 1 ;;
esac

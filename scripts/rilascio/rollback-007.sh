#!/usr/bin/env bash
# ROLLBACK della migrazione 007 sul VPS, col Job owner. Riporta gli id degli spazi alle etichette vecchie, toglie le tre righe di business e la colonna totale e ripristina riserva_numero a 5 parametri.
# SI RIFIUTA se ci sono documenti il cui totale non si ricava dal payload (per esempio emessi dalla 0.2.0): in quel caso non si torna indietro.
# Si lancia SOLO dopo un pg_dump fresco (docs/migrazione-007.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-007.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
printf 'Il rollback della 007 modifica documenti, business e la funzione riserva_numero. Hai fatto il pg_dump? Confermi? (scrivi SI) '; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }
F="rollback_007.sql"

nuovo_remoto
metti_file "$F" < scripts/rilascio/rollback-007.sql
metti_file job.yaml < k8s/migrazione-job.yaml
cat >> "$CORPO" <<'EOF'
# Il rollback toglie colonna e funzione usate dal codice nuovo: serve solo al ritorno dalla 0.2.0 alla 0.1.4. Vale con la 0.1.4 in funzione, oppure con la
# 0.2.0 spenta (0 repliche). Con ogni altra immagine (0.2.1 e successive) si rifiuta sempre: quelle tornano indietro solo cambiando immagine.
IMG=$($K -n platform get deployment fatturazione-core -o jsonpath='{.spec.template.spec.containers[0].image}') \
  && REP=$($K -n platform get deployment fatturazione-core -o jsonpath='{.spec.replicas}') && [ -n "$IMG" ] && [ -n "$REP" ] \
  || { echo "STOP: non riesco a leggere quale versione è in funzione. Non ho cambiato nulla."; exit 1; }
case "${IMG##*/}" in
  fatturazione-core:0.1.4 | fatturazione-core:0.2.0) ;;
  *) echo "STOP: nel servizio c'è ${IMG##*/}: il rollback della 007 vale solo per 0.1.4 o 0.2.0. Non ho cambiato nulla."; exit 1 ;;
esac
if [ "${IMG##*/}" != "fatturazione-core:0.1.4" ] && [ "$REP" != 0 ]; then
  echo "STOP: è in funzione ${IMG##*/}, non la 0.1.4: il rollback della 007 la romperebbe. Non ho cambiato nulla."
  exit 1
fi
if job_sql rollback_007.sql; then echo "ESITO: OK rollback 007"; else echo "ESITO: FALLITO rollback 007"; exit 1; fi
EOF
lancia_remoto

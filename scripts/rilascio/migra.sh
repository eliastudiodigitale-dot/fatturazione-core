#!/usr/bin/env bash
# Applica UNA migrazione sul VPS col Job owner (decisione #10). Dal Mac, lo lancia Elia:
#   scripts/rilascio/migra.sh 003_lettura_contatori.sql
# File e manifest viaggiano dentro lo script remoto. Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
F="${1:-}"
[[ "$F" =~ ^0(0[3-9]|[1-9][0-9])_[a-z0-9_]+\.sql$ ]] || { echo "file non ammesso (001/002 già applicati): $F"; exit 1; }
[ -f "migrations/$F" ] || { echo "non esiste: migrations/$F"; exit 1; }

# Si applica solo ciò che è committato e inviato: stesso commit di origin/main, file e manifest senza modifiche.
git fetch -q origin main || { echo "STOP: non riesco a leggere origin/main"; exit 1; }
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "STOP: HEAD non è uguale a origin/main (prima il push o l'aggiornamento della cartella)"; exit 1; }
for x in "migrations/$F" k8s/migrazione-job.yaml; do
  { git ls-files --error-unmatch -- "$x" >/dev/null 2>&1 && git diff --quiet HEAD -- "$x"; } || { echo "STOP: $x ha modifiche non committate"; exit 1; }
done

# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
metti_file "$F" < "migrations/$F"
metti_file job.yaml < k8s/migrazione-job.yaml
printf 'F=%s\n' "$F" >> "$CORPO"   # il nome è già validato sopra
cat >> "$CORPO" <<'EOF'
if job_sql "$F"; then echo "ESITO: OK $F"; else echo "ESITO: FALLITA $F"; exit 1; fi
EOF
lancia_remoto

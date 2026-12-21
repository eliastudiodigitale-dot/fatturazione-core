#!/usr/bin/env bash
# ROLLBACK della migrazione 011 sul VPS, col Job owner. Rimette la regola del registro della 006 e toglie colonna txid, tabella export_cursore e funzioni.
# Se l'export è già partito SI RIFIUTA, salvo la seconda conferma (si perde il filo della catena di hash).
# Si lancia SOLO su richiesta esplicita di Elia, dopo un pg_dump fresco (docs/migrazione-011.md). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-011.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
printf "Il rollback della 011 toglie lo stato dell'export del registro. Hai fatto il pg_dump? Confermi? (scrivi SI) "; read -r R
[ "$R" = "SI" ] || { echo "annullato"; exit 1; }
printf "Se l'export è già partito si perde il filo della catena. Solo in quel caso, per procedere lo stesso scrivi PERDO LA CATENA (altrimenti premi Invio) "; read -r C
FORZA=""
if [ "$C" = "PERDO LA CATENA" ]; then FORZA="SET LOCAL fatturazione.rollback_011_perdi_catena = 'si';"; fi

F="rollback_011.sql"
SQL=$({ printf '%s\n' "$FORZA"; cat "scripts/rilascio/rollback-011.sql"; } | base64 | tr -d '\n')
JOB=$(sed "s/DA_IMPOSTARE.sql/$F/" k8s/migrazione-job.yaml | base64 | tr -d '\n')

# Lo script remoto si copia in un file temporaneo e si lancia con un terminale vero (ssh -t), così sudo può chiedere la password.
LOCALE=$(mktemp); REMOTO=""
# Toglie i file temporanei anche se la copia o il lancio falliscono; il codice di uscita resta quello dello script.
pulizia() {
  local r=$?
  rm -f "$LOCALE"
  if [ -n "$REMOTO" ]; then ssh vps-se "rm -f '$REMOTO'" || true; fi
  exit "$r"
}
trap pulizia EXIT
cat > "$LOCALE" <<EOF
set -euo pipefail
D=\$(mktemp -d); trap 'rm -rf "\$D" "\$0"' EXIT
sudo -v
K="sudo k3s kubectl"
echo "$SQL" | base64 -d > "\$D/$F"
echo "$JOB" | base64 -d > "\$D/job.yaml"
\$K -n platform create configmap fatturazione-migrazioni --from-file="\$D/$F" --dry-run=client -o yaml > "\$D/configmap.yaml"
\$K apply -f "\$D/configmap.yaml"
\$K -n platform delete job fatturazione-migrazione --ignore-not-found
\$K -n platform apply -f "\$D/job.yaml"
\$K -n platform wait --for=condition=complete job/fatturazione-migrazione --timeout=120s || true
\$K -n platform logs job/fatturazione-migrazione || true
OK=\$(\$K -n platform get job fatturazione-migrazione -o jsonpath='{.status.succeeded}')
[ "\$OK" = "1" ] && echo "ESITO: OK rollback 011" || { echo "ESITO: FALLITO rollback 011"; exit 1; }
EOF
REMOTO=$(ssh vps-se mktemp)
scp -q "$LOCALE" "vps-se:$REMOTO"
ssh -t vps-se "bash '$REMOTO'"
REMOTO=""   # lo script remoto si è già cancellato da solo

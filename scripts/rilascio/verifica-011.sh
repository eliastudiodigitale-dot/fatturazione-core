#!/usr/bin/env bash
# Verifica la migrazione 011 (export del registro) sul VPS, in SOLA LETTURA (transazione READ ONLY), col Job owner già usato per le migrazioni. Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-011.sh
# Stampa "OK <controllo>" o "KO <controllo>" per ogni controllo. Chiede la password di sudo del VPS (#172).
# Sostituisce la ConfigMap fatturazione-migrazioni e il Job fatturazione-migrazione (come migra.sh): non cambia nessun dato.
set -euo pipefail
cd "$(dirname "$0")/../.."
F="verifica_011.sql"
SQL=$(base64 < "scripts/rilascio/verifica-011.sql" | tr -d '\n')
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
LOG=\$(\$K -n platform logs job/fatturazione-migrazione || true)
echo "\$LOG"
OK=\$(\$K -n platform get job fatturazione-migrazione -o jsonpath='{.status.succeeded}')
if [ "\$OK" = "1" ] && grep -q '^OK ' <<<"\$LOG" && ! grep -q '^KO ' <<<"\$LOG"; then
  echo "ESITO: OK verifica 011"
else
  echo "ESITO: KO verifica 011 (controlli falliti o 011 non applicata)"; exit 1
fi
EOF
REMOTO=$(ssh vps-se mktemp)
scp -q "$LOCALE" "vps-se:$REMOTO"
ssh -t vps-se "bash '$REMOTO'"
REMOTO=""   # lo script remoto si è già cancellato da solo

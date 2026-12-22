#!/usr/bin/env bash
# Confronta la ConfigMap fatturazione-core-config del cluster con quella di k8s/app.yaml. SOLA LETTURA (kubectl create --dry-run non crea nulla).
# Stampa solo i NOMI delle voci, mai i valori (nemmeno TELEGRAM_CHAT_ID). Dal Mac, lo lancia Elia:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/confronta-config.sh
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh
grep -qE '^ +TELEGRAM_CHAT_ID: "[^"]+"' k8s/app.yaml || echo "ATTENZIONE: TELEGRAM_CHAT_ID è vuoto o manca in k8s/app.yaml"

nuovo_remoto
# Solo il documento ConfigMap di app.yaml.
metti_file cm.yaml < <(echo 'apiVersion: v1'; awk '/^---/{p=0} /^kind: ConfigMap$/{p=1} p' k8s/app.yaml)
cat >> "$CORPO" <<'EOF'
FORMA='{{range $k, $v := .data}}{{printf "%s\t%q\n" $k $v}}{{end}}'
$K -n platform get configmap fatturazione-core-config -o go-template="$FORMA" > "$D/cluster"
$K create --dry-run=client -f "$D/cm.yaml" -o go-template="$FORMA" > "$D/repo"
[ -s "$D/cluster" ] && [ -s "$D/repo" ] || { echo "STOP: una delle due configurazioni risulta vuota"; exit 1; }
awk -F '\t' '
  FILENAME == ARGV[1] { c[$1] = $2; next }
  { r[$1] = $2 }
  END {
    for (k in c) if (!(k in r)) print "solo nel cluster: " k; else if (c[k] != r[k]) print "valore diverso: " k; else u++
    for (k in r) if (!(k in c)) print "solo nel repo: " k
    print "voci uguali: " u + 0
  }' "$D/cluster" "$D/repo" | sort
echo "ESITO: OK confronto (sola lettura)"
EOF
lancia_remoto

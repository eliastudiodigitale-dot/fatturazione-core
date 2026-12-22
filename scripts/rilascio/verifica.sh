#!/usr/bin/env bash
# Stato di fatturazione-core sul VPS, in sola lettura. Dal Mac:  scripts/rilascio/verifica.sh
# Mostra pod, readiness, riepilogo (con il token dashboard letto sul VPS, mai stampato) e le ultime anomalie.
# Chiede la password di sudo del VPS (#172).
set -euo pipefail
cd "$(dirname "$0")/../.."
# shellcheck source=scripts/rilascio/lib-remoto.sh
source scripts/rilascio/lib-remoto.sh

nuovo_remoto
cat >> "$CORPO" <<'EOF'
R=0
echo "== pod"; $K -n platform get pods -l app=fatturazione-core -o wide || R=1
echo "== readyz"; $K -n platform get --raw "/api/v1/namespaces/platform/services/fatturazione-core:http/proxy/readyz" || R=1; echo
if $K -n platform logs deployment/fatturazione-core --since=24h > "$D/log"; then
  echo "== ultime anomalie (24h)"; grep ANOMALIA "$D/log" | tail -20 || true
  echo "== errori (24h)"; grep '"level":50' "$D/log" | tail -10 || true
else
  echo "log non leggibili"; R=1
fi
if [ "$R" = 0 ]; then echo "ESITO: OK verifica (servizio pronto e log letti; guarda le righe qui sopra)"; else echo "ESITO: KO verifica"; exit 1; fi
EOF
lancia_remoto

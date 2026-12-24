#!/usr/bin/env bash
# Rilascio manuale di fatturazione-core (lo lancia solo Elia, dal Mac). Senza registry (decisione #23). Guida: docs/deploy.manifest.md.
#   scripts/rilascio/rilascia.sh 0.2.0 prepara     test e build dal contenuto di HEAD, immagine per il VPS, import in k3s. Non cambia il servizio in funzione.
#   scripts/rilascio/rilascia.sh 0.2.0 controlla   stesso commit, immagine e Secret presenti sul VPS. Sola lettura. PRIMA delle migrazioni e subito prima della 007.
#   scripts/rilascio/rilascia.sh 0.2.0 applica     verifica le migrazioni 005, 007, 008, 010, salva la configurazione attuale, applica i manifest, attende /readyz.
# Le fasi sono separate perché dopo la migrazione 007 il codice 0.1.4 non riserva più numeri: test e build (lenti) si fanno prima.
# Si usano solo i file del commit HEAD, che deve essere uguale a origin/main: i file non tracciati non contano. In caso di errore stampa i passi di ritorno
# e NON li esegue. Il VPS chiede la password di sudo (#172).
# Uscita 3 = servizio attivo ma Keycloak non raggiunto dal pod (login del portale non funzionante).
set -euo pipefail
cd "$(dirname "$0")/../.."
TAG="${1:-}"
FASE="${2:-}"
uso() { echo "uso: rilascia.sh 0.X.Y prepara|controlla|applica"; exit 1; }
[[ "$TAG" =~ ^0\.[0-9]+\.[0-9]+$ ]] || uso
[[ "$FASE" =~ ^(prepara|controlla|applica)$ ]] || uso
ARCH="${ARCH:-amd64}" # VPS x86_64 (ricognizione del 2026-11-07)
# In "applica" ogni arresto prima dei manifest ricorda come riprendere la numerazione (dopo la 007 lo 0.1.4 non riserva più numeri).
avviso_fermo() {
  echo "Non ho cambiato il servizio. Se la migrazione 007 è già applicata la numerazione è FERMA finché 'applica' non riesce. Per riprenderla senza rilasciare, solo se in funzione c'è ancora la 0.1.4, dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh && scripts/rilascio/rollback-007.sh"
}
# Se cadono ssh, scp o sudo lo stato del VPS non si conosce: niente consiglio di rollback, solo come controllare.
avviso_ignoto() {
  echo "Il collegamento al VPS o sudo non hanno funzionato: non so a che punto è il rilascio. La numerazione può essere FERMA."
  echo "NON fare il rollback della 007 adesso. Controlla quale versione è in funzione e incolla l'output:"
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

if [ "$FASE" = prepara ]; then
  echo "== test e build del commit $COMMIT (Docker acceso: i test usano un Postgres di prova)"
  (cd "$S" && npm ci --ignore-scripts >/dev/null && npm run -s typecheck && npm run -s typecheck:test && npm test && npm run -s build) || ferma "test o build falliti"
  echo "== immagine fatturazione-core:$TAG (linux/$ARCH)"
  docker build --platform "linux/$ARCH" -t "fatturazione-core:$TAG" "$S"
  echo "== invio dell'immagine al VPS"
  docker save "fatturazione-core:$TAG" | gzip | ssh "$VPS" "umask 077; cat > /tmp/fatturazione-core-$TAG.tar.gz"
  echo "== import in k3s"
  nuovo_remoto
  printf 'TAG=%s COMMIT=%s\n' "$TAG" "$COMMIT" >> "$CORPO"
  cat >> "$CORPO" <<'EOF'
A="/tmp/fatturazione-core-$TAG.tar.gz"
M="$HOME/rilascio-fatturazione/$TAG.commit"
rm -f "$M"
gunzip -c "$A" | sudo k3s ctr -n k8s.io images import - || { rm -f "$A"; echo "STOP: import fallito"; exit 1; }
rm -f "$A"
sudo k3s ctr -n k8s.io images ls -q > "$D/immagini"
grep -qx "docker.io/library/fatturazione-core:$TAG" "$D/immagini" || { echo "STOP: immagine non trovata in k3s dopo l'import"; exit 1; }
mkdir -p "$HOME/rilascio-fatturazione"
echo "$COMMIT" > "$M"
echo "ESITO: OK prepara $TAG (commit $COMMIT). Il servizio in funzione non è cambiato."
EOF
  lancia_remoto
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
for n in 007 008 010; do metti_file "verifica_$n.sql" < "$S/scripts/rilascio/verifica-$n.sql"; done
# La 005 non ha uno script di verifica proprio: si controlla qui, in sola lettura, che le sue tabelle ci siano.
metti_file verifica_005.sql <<'SQL'
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT CASE WHEN count(*) = 4 THEN 'OK ' ELSE 'KO ' END || 'migrazione 005: tabelle utenti_dashboard, risposte_rapide, sla_business, sla_piani'
  FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('utenti_dashboard', 'risposte_rapide', 'sla_business', 'sla_piani');
SQL
cat >> "$CORPO" <<'EOF'
APPLICATI=0
# Il consiglio dipende da cosa è in funzione: con la versione nuova attiva il rollback della 007 le toglierebbe colonna e funzione.
avviso_fermo() {
  local img=""
  echo "Non ho cambiato il servizio."
  img=$($K -n platform get deployment fatturazione-core -o jsonpath='{.spec.template.spec.containers[0].image}') || img=""
  if [ -z "$img" ]; then
    echo "Non riesco a leggere quale versione è in funzione: NON fare il rollback della 007. Controlla dal Mac e incolla l'output:"
    echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform get deployment fatturazione-core -o wide'"
  elif [ "${img##*/}" = "fatturazione-core:$TAG" ]; then
    echo "La $TAG è già in funzione: NON fare il rollback della 007. Incolla questo output."
  else
    echo "Se la migrazione 007 è già applicata la numerazione è FERMA finché 'applica' non riesce. Per riprenderla senza rilasciare, solo con la 0.1.4 in funzione, dal Mac:"
    echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh && scripts/rilascio/rollback-007.sh"
  fi
}
# In "applica" un errore già spiegato qui esce con 20 (3 resta per Keycloak): il Mac capisce che non deve aggiungere altro.
fine() {
  local r=$?
  if [ "$r" != 0 ] && [ "$r" != 3 ] && [ "$FASE" = applica ]; then
    if [ "$APPLICATI" != 1 ]; then
      # 4 = ESITO SCONOSCIUTO di una verifica: niente consiglio di rollback, che contraddirebbe "NON ... né il rollback".
      if [ "$r" = 4 ]; then
        echo "Non ho cambiato il servizio. Se la migrazione 007 è applicata la numerazione è FERMA. Non fare il rollback adesso: incolla tutto questo output."
      else
        avviso_fermo
      fi
    fi
    r=20
  fi
  rm -rf "$D" "$0"
  exit "$r"
}
trap fine EXIT
[ "$(cat "$HOME/rilascio-fatturazione/$TAG.commit" 2>/dev/null || true)" = "$COMMIT" ] || { echo "STOP: l'immagine preparata non è quella di questo commit: rifai la fase prepara"; exit 1; }
sudo k3s ctr -n k8s.io images ls -q > "$D/immagini"
grep -qx "docker.io/library/fatturazione-core:$TAG" "$D/immagini" || { echo "STOP: immagine fatturazione-core:$TAG non presente in k3s"; exit 1; }

# Secret: si leggono solo i NOMI delle chiavi non vuote, mai i valori.
MANCA=0
chiavi() { $K -n platform get secret "$1" -o go-template='{{range $k, $v := .data}}{{if $v}}{{$k}}{{"\n"}}{{end}}{{end}}' > "$D/chiavi"; }
richiedi() {
  local s="$1" k
  shift
  chiavi "$s" || { echo "MANCA il Secret $s"; MANCA=1; return 0; }
  for k in "$@"; do grep -qx "$k" "$D/chiavi" || { echo "MANCA $k nel Secret $s"; MANCA=1; }; done
}
richiedi fatturazione-api-secrets N8N_TOKEN DASHBOARD_TOKEN OWNER_TOKEN CLICKUP_TOKEN KEYCLOAK_CLIENT_SECRET DASHBOARD_SESSION_SECRET
for k in STRIPE_API_KEY STRIPE_WEBHOOK_SECRET GC_API_TOKEN GC_WEBHOOK_SECRET TELEGRAM_BOT_TOKEN; do
  grep -qx "$k" "$D/chiavi" || echo "ATTENZIONE: $k non è nel Secret (va bene solo se è già salvata dal portale)"
done
richiedi fatturazione-cifratura cifratura
richiedi fatturazione-secrets PG_DB PG_USER PG_PASS APP_PG_USER APP_PG_PASS
[ "$MANCA" = 0 ] || { echo "STOP: mancano dei Secret (docs/deploy.manifest.md). Non ho cambiato nulla."; exit 1; }
if [ "$FASE" = controlla ]; then echo "ESITO: OK controlla $TAG (commit, immagine e Secret)"; exit 0; fi

for n in 005 007 008 010; do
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

ritorno() {
  cat <<RITORNO

== IL RILASCIO NON È RIUSCITO. Non ho annullato nulla. Manda questo output e NON andare avanti.
Ritorno alla 0.1.4: un comando alla volta, tutti dal Mac.
1) La $TAG ha già emesso documenti? Se sì, fermati: non si torna indietro. (Se non risponde perché non parte, vai avanti: il passo 3 rifiuta comunque se trova documenti nuovi.)
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/documenti.sh
2) Ferma la $TAG:
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=0 && sudo k3s kubectl -n platform wait --for=delete pod -l app=fatturazione-core --timeout=120s'
3) Backup e rollback della 007:
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh && scripts/rilascio/rollback-007.sh
4) Rimetti programma e impostazioni di prima (salvati in $B; alla fine il puntatore viene rinominato, così non si riusa):
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'B=\$(cat ~/rilascio-fatturazione/$TAG.backup) && sudo k3s kubectl apply -f "\$B/configmap.yaml" -f "\$B/deployment.yaml" && sudo k3s kubectl -n platform delete ingress fatturazione-core-crm --ignore-not-found && sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s && sudo k3s kubectl -n platform get deployment fatturazione-core -o wide && mv ~/rilascio-fatturazione/$TAG.backup ~/rilascio-fatturazione/$TAG.backup.usato-\$(date +%Y%m%d-%H%M%S)'
   Atteso: READY 1/1 con l'immagine precedente.
Se il passo 3 si rifiuta o dà errore, fermati e incolla: il servizio è spento. Per riaccendere la $TAG (solo se NON hai visto "ESITO: OK rollback 007"):
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=1'
RITORNO
}

echo "== applico i manifest"
APPLICATI=1
$K apply -f "$D/app.yaml" -f "$D/networkpolicy.yaml" -f "$D/ingress.yaml" -f "$D/ingress-crm.yaml" || { ritorno; exit 1; }
$K -n platform rollout status deployment/fatturazione-core --timeout=300s || { $K -n platform logs deployment/fatturazione-core --tail=20 || true; ritorno; exit 1; }
echo "== readyz"
$K -n platform get --raw "/api/v1/namespaces/platform/services/fatturazione-core:http/proxy/readyz" || { echo; ritorno; exit 1; }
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

#!/usr/bin/env bash
# Rilascio, parte del Mac (#23, #208). Un comando:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.9
# Controlla il commit, fa test e build, costruisce l'immagine e carica sul VPS (utente elia, senza sudo) in una sola cartella immagine, script,
# verifiche e manifest con le impronte SHA-256. NON cambia nulla di ciò che gira. Alla fine stampa il comando da lanciare sul VPS da root.
# Si usano solo i file del commit HEAD, che deve essere uguale a origin/main.
#   scripts/rilascio/mac.sh 0.2.9 prepara  in anticipo: solo prove, build e immagine, tutto in locale (nessun collegamento, nessun fetch, non serve il push)
#   scripts/rilascio/mac.sh 0.2.9 invia    solo se è caduto il caricamento: ricarica il pacchetto con l'immagine già provata, senza test
# L'immagine porta versione, esito delle prove e IMPRONTA DEL CODICE (tutti i file del commit tranne i quattro percorsi della memoria): se c'è già con
# la stessa impronta e prove riuscite, test e build si saltano. Un commit di sola memoria non li fa rifare; qualunque altro file sì.
set -euo pipefail
cd "$(dirname "$0")/../.."
TAG="${1:-}"
FASE="${2:-tutto}"
[[ "$TAG" =~ ^0\.[0-9]+\.[0-9]+$ ]] && [[ "$FASE" =~ ^(tutto|prepara|invia)$ ]] || { echo "uso: mac.sh 0.X.Y [prepara|invia]"; exit 1; }
ARCH="${ARCH:-amd64}" # VPS x86_64 (ricognizione del 2026-11-07)
VPS="${VPS:-vps-se}"
CASA_VPS=/home/elia
DEST="pacchetto-fatturazione/$TAG"
S=""
pulizia() { local r=$?; [ -z "$S" ] || rm -rf "$S"; exit "$r"; }
trap pulizia EXIT
ferma() { echo "STOP: $*"; echo "Sul VPS non è cambiato nulla di ciò che gira."; exit 1; }

# Il Mac resta sveglio finché questo script è in esecuzione (test, build, caricamento).
if command -v caffeinate > /dev/null 2>&1; then caffeinate -dimsu -w $$ & fi

# Node 24: con la 20 i test si bloccano.
node24() { node -v 2>/dev/null | grep -q '^v24\.'; }
if ! node24 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  set +eu
  source "$HOME/.nvm/nvm.sh"
  nvm use 24 >/dev/null
  set -eu
fi
node24 || ferma "serve Node 24 (nvm install 24)"

COMMIT=$(git rev-parse HEAD)
if [ "$FASE" != prepara ]; then
  git fetch -q origin main || ferma "non riesco a leggere origin/main"
  [ "$COMMIT" = "$(git rev-parse origin/main)" ] || ferma "HEAD non è uguale a origin/main (prima il push o l'aggiornamento della cartella)"
fi
# Cartella pulita: passano solo i file estranei noti, che non entrano nel pacchetto.
SPORCO=$(git status --porcelain | grep -vE '^(.. )(.*/)?\.DS_Store$|^\?\? (\.claude/worktrees/|\.vscode/|a7-shots\.mjs|a7\.out)$' || true)
[ -z "$SPORCO" ] || ferma "la cartella non è pulita:
$SPORCO"

S=$(mktemp -d)
mkdir "$S/repo" "$S/pacchetto"
git archive "$COMMIT" | tar -x -C "$S/repo"
R="$S/repo"
P="$S/pacchetto"

[ "$(cd "$R" && node -p 'require("./package.json").version')" = "$TAG" ] || ferma "package.json non ha la versione $TAG"
[ "$(cd "$R" && node -p 'const l=require("./package-lock.json"); l.version === l.packages[""].version ? l.version : "diverse"')" = "$TAG" ] || ferma "package-lock.json non ha la versione $TAG"
grep -qE "^ +image: fatturazione-core:${TAG//./\\.}( |$)" "$R/k8s/app.yaml" || ferma "k8s/app.yaml non indica fatturazione-core:$TAG"
# Il login del portale passa da https://auth.gazzolaelia.it, sullo stesso VPS: dal pod la destinazione finale è Traefik sulla porta 8443.
grep -qE 'port: 8443([^0-9]|$)' "$R/k8s/networkpolicy.yaml" || ferma "k8s/networkpolicy.yaml non ha l'uscita verso Traefik (porta 8443): il login del portale non funzionerebbe"

docker info > /dev/null 2>&1 || ferma "Docker è spento (serve per i test e per l'immagine)"
IMPRONTA=$(git ls-tree -r "$COMMIT" | awk -F '\t' '$2 != "docs/STATO.md" && $2 != "docs/decisions.md" && $2 != "docs/decisions-archivio.md" && index($2, "docs/diario/") != 1' | shasum -a 256 | cut -d ' ' -f 1) \
  || ferma "non calcolo l'impronta del codice"
FATTA=$(docker image inspect --format '{{index .Config.Labels "fatturazione.impronta"}} {{index .Config.Labels "fatturazione.prove"}} {{index .Config.Labels "fatturazione.versione"}} {{.Architecture}}' "fatturazione-core:$TAG" 2>/dev/null) || FATTA=""
PRONTA=no
[ "$FATTA" != "$IMPRONTA ok $TAG $ARCH" ] || PRONTA=si
[ "$FASE" != invia ] || [ "$PRONTA" = si ] || ferma "sul Mac non c'è l'immagine fatturazione-core:$TAG provata per questo codice: rilancia senza 'invia'"
# Il collegamento si apre prima del lavoro lungo: la password della chiave si chiede subito e la chiave resta nell'agente, al massimo un'ora.
[ "$FASE" = prepara ] || ssh -o AddKeysToAgent=1h "$VPS" true || ferma "non mi collego al VPS (WireGuard acceso?)"

if [ "$FASE" = prepara ] || [ "$PRONTA" = no ]; then
  echo "== test e build del commit $COMMIT"
  (cd "$R" && npm ci --ignore-scripts > /dev/null && npm run -s typecheck && npm run -s typecheck:test && npm test && npm run -s build) || ferma "test o build falliti"
  echo "== immagine fatturazione-core:$TAG (linux/$ARCH)"
  docker build --platform "linux/$ARCH" --label "fatturazione.commit=$COMMIT" --label "fatturazione.versione=$TAG" --label "fatturazione.prove=ok" \
    --label "fatturazione.impronta=$IMPRONTA" -t "fatturazione-core:$TAG" "$R" || ferma "build dell'immagine fallita"
else
  echo "== test e build già fatti per questo codice (impronta ${IMPRONTA:0:12}): li salto e uso l'immagine fatturazione-core:$TAG"
fi

if [ "$FASE" = prepara ]; then
  echo
  echo "ESITO: OK prepara $TAG (commit $COMMIT, impronta ${IMPRONTA:0:12}): prove riuscite e immagine pronta. Non mi sono collegato a nulla."
  echo "Dopo il push, dal Mac:  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh $TAG"
  exit 0
fi

echo "== preparo il pacchetto"
F="$R/scripts/rilascio"
mkdir "$P/sql" "$P/k8s"
printf '%s\n' "$TAG" > "$P/VERSIONE"
printf '%s\n' "$COMMIT" > "$P/COMMIT"
cp "$F/vps/comune.sh" "$F/vps/rilascio.sh" "$F/vps/ritorno.sh" "$F/vps/pulizia.sh" "$F/vps/togli-prova.sh" "$F/vps/tempi-proforme.sh" "$P/"
cp "$R/scripts/vps/togli-chiavi-server.sh" "$P/"
cp -R "$R/scripts/vps/keycloak-tema" "$P/keycloak-tema"
cp -R "$R/scripts/vps/keycloak-otp" "$P/keycloak-otp"
cp "$R/k8s/app.yaml" "$R/k8s/networkpolicy.yaml" "$R/k8s/ingress.yaml" "$R/k8s/ingress-crm.yaml" "$R/k8s/migrazione-job.yaml" "$P/k8s/"
cp "$F/vps/sql/"*.sql "$P/sql/"
for n in 008 010 012 013; do cp "$F/verifica-$n.sql" "$P/sql/verifica_$n.sql"; done
# Il controllo 7 di verifica-007 pretende heyciar archiviato e reti/visual attivi: era lo stato subito dopo la migrazione, ma le attività si accendono e
# si spengono dal portale (#187). Qui si toglie quel controllo e resta ciò che garantisce lo schema.
sed '/UNION ALL SELECT 7,/,/= ARRAY\[/d' "$F/verifica-007.sql" > "$P/sql/verifica_007.sql"
# Le parti già provate si riusano così come sono: le funzioni del Job da lib-remoto.sh, i corpi remoti di backup-fresco.sh e confronta-config.sh.
sed -n '/^job_sql() {/,/^}/p; /^verifica_sql() {/,/^}/p' "$F/lib-remoto.sh" > "$P/lib-job.sh"
corpo_remoto() { awk -v q="'" '$0 == "cat >> \"$CORPO\" <<" q "EOF" q { p = 1; next } $0 == "EOF" { p = 0 } p' "$1"; }
corpo_remoto "$F/backup-fresco.sh" > "$P/backup.sh"
corpo_remoto "$F/confronta-config.sh" > "$P/confronta.sh"
# Solo il documento ConfigMap di app.yaml, per il confronto.
(echo 'apiVersion: v1'; awk '/^---/{p=0} /^kind: ConfigMap$/{p=1} p' "$R/k8s/app.yaml") > "$P/cm.yaml"
for x in lib-job.sh backup.sh confronta.sh; do [ -s "$P/$x" ] && bash -n "$P/$x" || ferma "il pacchetto è venuto male ($x)"; done
docker save "fatturazione-core:$TAG" | gzip > "$P/immagine.tar.gz" || ferma "non salvo l'immagine"
(cd "$P" && find . -type f ! -name IMPRONTE | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r x; do shasum -a 256 "$x"; done > IMPRONTE) || ferma "non calcolo le impronte"
H=$(cd "$P" && shasum -a 256 IMPRONTE | cut -d ' ' -f 1)

echo "== carico sul VPS in $CASA_VPS/$DEST"
# Prima in una cartella nuova, controllata lì, e solo alla fine al posto di quella vecchia: una caduta non lascia un pacchetto a metà con il nome buono.
if ! COPYFILE_DISABLE=1 tar -c -C "$P" . | ssh "$VPS" "set -e; umask 077; rm -rf '$DEST.nuovo'; mkdir -p '$DEST.nuovo'; tar -x -C '$DEST.nuovo'; cd '$DEST.nuovo'; sha256sum -c --quiet IMPRONTE; cd; rm -rf '$DEST'; mv '$DEST.nuovo' '$DEST'"; then
  echo "STOP: caricamento non riuscito. Sul VPS non è cambiato nulla di ciò che gira. Per riprovare senza rifare i test, dal Mac:"
  echo "  cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh $TAG invia"
  exit 1
fi

# La copia in una cartella di root e l'impronta stampata qui: ciò che gira da root è esattamente ciò che è uscito da questo Mac.
cat <<FINE

ESITO: OK pacchetto $TAG (commit $COMMIT) caricato. Il servizio in funzione non è cambiato.

Ora sul VPS, nella sessione già root, UN comando:
install -d -m 700 /root/fatturazione && rm -rf /root/fatturazione/$TAG && cp -RL $CASA_VPS/$DEST /root/fatturazione/$TAG && cd /root/fatturazione/$TAG && echo "$H  IMPRONTE" | sha256sum -c --quiet && sha256sum -c --quiet IMPRONTE && bash rilascio.sh

Attesi: controlli, il riepilogo, la richiesta di scrivere SI e alla fine "ESITO: OK rilascio $TAG".
FINE

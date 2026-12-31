#!/usr/bin/env bash
# Consegna sul VPS il solo togli-prova (#211), senza rilascio. Dal Mac:
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac-togli-prova.sh
# Prepara dal commit HEAD un pacchetto minimo (nessun test, build, immagine o push) e lo carica sul VPS (utente elia, senza sudo). Sul VPS va in una
# cartella sua (/root/fatturazione/togli-prova): la copia di root del rilascio non si tocca. NON cambia nulla di ciò che gira e non toglie nessun
# documento: alla fine stampa il comando di copia da lanciare da root e come si usa togli-prova.sh.
set -euo pipefail
cd "$(dirname "$0")/../.."
VPS="${VPS:-vps-se}"
CASA_VPS=/home/elia
# Il nome della cartella è anche il contenuto di VERSIONE: comune.sh pretende che la copia di root sia $BASE/<VERSIONE>.
NOME=togli-prova
DEST="pacchetto-fatturazione/$NOME"
S=""
pulizia() { local r=$?; [ -z "$S" ] || rm -rf "$S"; exit "$r"; }
trap pulizia EXIT
ferma() { echo "STOP: $*"; echo "Sul VPS non è cambiato nulla di ciò che gira."; exit 1; }
[ "$#" = 0 ] || ferma "uso: mac-togli-prova.sh (senza argomenti)"

# Solo file del commit: una modifica non committata non partirebbe, meglio dirlo.
SPORCO=$(git status --porcelain -- scripts/rilascio/vps/comune.sh scripts/rilascio/vps/togli-prova.sh 'scripts/rilascio/vps/sql/togli-*.sql' \
  k8s/migrazione-job.yaml scripts/rilascio/lib-remoto.sh scripts/rilascio/backup-fresco.sh) || ferma "non riesco a leggere lo stato di git"
[ -z "$SPORCO" ] || ferma "ci sono modifiche non committate nei file del pacchetto:
$SPORCO"
COMMIT=$(git rev-parse HEAD)

S=$(mktemp -d)
mkdir "$S/repo" "$S/pacchetto"
git archive HEAD | tar -x -C "$S/repo"
R="$S/repo"
P="$S/pacchetto"
F="$R/scripts/rilascio"
mkdir "$P/sql" "$P/k8s"
printf '%s\n' "$NOME" > "$P/VERSIONE"
printf '%s\n' "$COMMIT" > "$P/COMMIT"
cp "$F/vps/comune.sh" "$F/vps/togli-prova.sh" "$P/"
cp "$F/vps/sql/"togli-*.sql "$P/sql/"
cp "$R/k8s/migrazione-job.yaml" "$P/k8s/"
# Come in mac.sh: le funzioni del Job da lib-remoto.sh, il corpo remoto del backup da backup-fresco.sh.
sed -n '/^job_sql() {/,/^}/p; /^verifica_sql() {/,/^}/p' "$F/lib-remoto.sh" > "$P/lib-job.sh"
awk -v q="'" '$0 == "cat >> \"$CORPO\" <<" q "EOF" q { p = 1; next } $0 == "EOF" { p = 0 } p' "$F/backup-fresco.sh" > "$P/backup.sh"
for x in lib-job.sh backup.sh comune.sh togli-prova.sh; do [ -s "$P/$x" ] && bash -n "$P/$x" || ferma "il pacchetto è venuto male ($x)"; done
(cd "$P" && find . -type f ! -name IMPRONTE | sed 's|^\./||' | LC_ALL=C sort | while IFS= read -r x; do shasum -a 256 "$x"; done > IMPRONTE) || ferma "non calcolo le impronte"
H=$(cd "$P" && shasum -a 256 IMPRONTE | cut -d ' ' -f 1)

ssh -o AddKeysToAgent=1h "$VPS" true || ferma "non mi collego al VPS (WireGuard acceso?)"
echo "== carico sul VPS in $CASA_VPS/$DEST"
# Prima in una cartella nuova, controllata lì, e solo alla fine al posto di quella vecchia.
if ! COPYFILE_DISABLE=1 tar -c -C "$P" . | ssh "$VPS" "set -e; umask 077; rm -rf '$DEST.nuovo'; mkdir -p '$DEST.nuovo'; tar -x -C '$DEST.nuovo'; cd '$DEST.nuovo'; sha256sum -c --quiet IMPRONTE; cd; rm -rf '$DEST'; mv '$DEST.nuovo' '$DEST'"; then
  ferma "caricamento non riuscito: rilancia lo stesso comando"
fi

# La copia in una cartella di root e l'impronta stampata qui: ciò che gira da root è esattamente ciò che è uscito da questo Mac.
cat <<FINE

ESITO: OK pacchetto $NOME (commit $COMMIT) caricato. Il servizio in funzione non è cambiato.

1) Sul VPS, nella sessione già root, questo comando copia e controlla (non toglie nulla):
install -d -m 700 /root/fatturazione && rm -rf /root/fatturazione/$NOME && cp -RL $CASA_VPS/$DEST /root/fatturazione/$NOME && cd /root/fatturazione/$NOME && echo "$H  IMPRONTE" | sha256sum -c --quiet && sha256sum -c --quiet IMPRONTE && echo "OK copia controllata"

2) Cancella in ClickUp le task dei documenti di prova (cancellate, non archiviate).

3) Poi sul VPS, da root, con i numeri veri al posto di <...> (la nota di credito solo se c'è, sempre con la fattura):
cd /root && bash /root/fatturazione/$NOME/togli-prova.sh <anno> <proforma> <fattura> <nota>
Prima di togliere mostra cosa trova e chiede di scrivere TOGLI. Per rileggere com'è andata:
cd /root && bash /root/fatturazione/$NOME/togli-prova.sh esito

4) In ClickUp, sul progetto di test, togli «pf-creata» (e «proforma» se spuntata) e rimettilo in «da creare pf».
FINE

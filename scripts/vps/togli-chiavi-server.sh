#!/usr/bin/env bash
# Toglie dal server la copia delle chiavi che sono già salvate nel portale (#210). Si lancia sul VPS da una sessione root (#208), dopo il rilascio.
# Arriva sul VPS dentro il pacchetto del rilascio (scripts/rilascio/mac.sh). Nella sessione root, UN comando
# (mostra l'elenco togliere / tenere e perché, chiede conferma, toglie, riavvia e riprova):
#      bash /root/fatturazione/0.2.8/togli-chiavi-server.sh
# Per tornare indietro, sempre da root (il nome esatto del file di copia lo stampa il comando sopra; lo script si copia da solo lì accanto):
#      bash /root/fatturazione-chiavi/togli-chiavi-server.sh ripristina /root/fatturazione-chiavi/<file di copia>
# Tocca solo il Secret fatturazione-api-secrets e solo le chiavi dell'elenco CHIAVI. Mai la chiave di cifratura, il DB, Keycloak o i token di n8n.
# Legge solo i NOMI delle chiavi: nessun valore passa dallo schermo o dagli argomenti dei comandi. La copia di prima contiene segreti (permessi 600).
# Ripetibile: ciò che è già tolto non si tocca. Se dopo il riavvio il servizio non è pronto o una prova non riesce, rimette il Secret di prima da solo.
set -euo pipefail
umask 077
NS=platform
DEP=fatturazione-core
SEC=fatturazione-api-secrets
CHIAVI=(CLICKUP_TOKEN STRIPE_API_KEY STRIPE_WEBHOOK_SECRET GC_API_TOKEN GC_WEBHOOK_SECRET BREVO_API_KEY TELEGRAM_BOT_TOKEN)
DIR="${CHIAVI_DIR:-/root/fatturazione-chiavi}"
GIRI="${CHIAVI_GIRI:-60}"
K="k3s kubectl"
QUESTO="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
# Copia stabile dello script, accanto alle copie del Secret: il ripristino si lancia da qui anche se /tmp è stato svuotato.
FISSO="$DIR/togli-chiavi-server.sh"

[ "$(id -u)" = 0 ] || { echo "STOP: serve una sessione root. Non ho fatto nulla."; exit 1; }
# Una sola operazione alla volta: lo stesso blocco degli script del rilascio (comune.sh), che qui non si include perché lo script gira anche da solo.
BLOCCO_FILE="${FATT_BASE:-/root/fatturazione}/stato/blocco"
command -v flock >/dev/null 2>&1 || { echo "STOP: manca il programma flock. Non ho fatto nulla."; exit 1; }
mkdir -p "${BLOCCO_FILE%/*}"
exec 9>>"$BLOCCO_FILE"
flock -n 9 || { echo "STOP: un'altra operazione è in corso (rilascio, ritorno, chiavi o popup). Aspetta che finisca. Non ho fatto nulla."; exit 1; }
T=$(mktemp -d)
CAMBIATO=0
COPIA=""

pronto() { $K -n "$NS" get --raw "/api/v1/namespaces/$NS/services/$DEP:http/proxy/readyz" >/dev/null 2>&1; }
# Riavvio concluso e servizio pronto (la prontezza arriva dopo il controllo dei numeri).
attendi() {
  local i
  $K -n "$NS" rollout status "deployment/$DEP" --timeout=300s >/dev/null || return 1
  for ((i = 0; i < GIRI; i++)); do
    pronto && return 0
    sleep 5
  done
  return 1
}
# Esiti in $T/esiti ("NOME esito"): vale solo se il controllo nel pod arriva fino in fondo.
controlla_portale() {
  $K -n "$NS" exec "deployment/$DEP" -- /nodejs/bin/node dist/verifica-chiavi.js > "$T/pod" 2>/dev/null || return 1
  grep -qx FINE "$T/pod" || return 1
  sed -n 's/^CHIAVE \([A-Z_]*\) \([a-z_]*\)$/\1 \2/p' "$T/pod" > "$T/esiti"
}
esito_di() { sed -n "s/^$1 //p" "$T/esiti"; }
nomi_nel_secret() { $K -n "$NS" get secret "$SEC" -o go-template='{{range $k, $v := .data}}{{$k}}{{"\n"}}{{end}}' > "$T/nomi"; }
rimetti() {
  sed '/^  resourceVersion:/d; /^  uid:/d; /^  creationTimestamp:/d' "$1" > "$T/rimetti.yaml" || return 1
  $K -n "$NS" replace -f "$T/rimetti.yaml" >/dev/null || return 1
  $K -n "$NS" rollout restart "deployment/$DEP" >/dev/null || return 1
  attendi
}
fine() {
  local r=$?
  trap - EXIT
  # Il ripristino va fino in fondo anche se la sessione è caduta (scrivere sul terminale fallisce) o arrivano altri segnali.
  set +e
  trap '' INT TERM HUP PIPE
  if [ "$CAMBIATO" = 1 ]; then
    echo
    echo "Qualcosa non è andato: rimetto il Secret com'era prima e riavvio."
    if rimetti "$COPIA"; then
      echo "ESITO: RIPRISTINATO. Il Secret è quello di prima e il servizio è pronto. Incolla questo output."
    else
      echo "ESITO: RIPRISTINO NON CONFERMATO. Rilancialo a mano e incolla l'output:"
      echo "  bash $FISSO ripristina $COPIA"
    fi
    [ "$r" != 0 ] || r=1
  fi
  rm -rf "$T"
  exit "$r"
}
trap fine EXIT
trap 'exit 130' INT TERM HUP
# Una riga scritta su una sessione caduta non deve uccidere lo script senza passare dal ripristino.
trap '' PIPE

if [ "${1:-}" = ripristina ]; then
  FILE="${2:-}"
  [ -n "$FILE" ] && [ -s "$FILE" ] || { echo "uso: togli-chiavi-server.sh ripristina <file di copia>"; ls "$DIR" 2>/dev/null || true; exit 1; }
  printf 'Il Secret %s torna com’era in %s (le modifiche fatte dopo si perdono) e il servizio si riavvia. Scrivi RIPRISTINA: ' "$SEC" "$FILE"
  R=""
  read -r R || true
  [ "$R" = RIPRISTINA ] || { echo "annullato"; exit 1; }
  rimetti "$FILE" || { echo "ESITO: KO ripristino non confermato. Incolla questo output."; exit 1; }
  echo "ESITO: OK Secret ripristinato e servizio pronto."
  echo "Se la copia è di prima del popup OTP, il popup torna non configurato: rilancia  bash /root/fatturazione/0.2.8/keycloak-otp/installa.sh"
  exit 0
fi
[ -z "${1:-}" ] || { echo "uso: togli-chiavi-server.sh | togli-chiavi-server.sh ripristina <file>"; exit 1; }

pronto || { echo "STOP: il servizio non è pronto già adesso: sistemalo prima. Non ho cambiato nulla."; exit 1; }
nomi_nel_secret || { echo "STOP: non riesco a leggere i nomi del Secret $SEC. Non ho cambiato nulla."; exit 1; }
echo "== controllo le chiavi salvate nel portale (sola lettura)"
controlla_portale || { echo "STOP: il controllo nel servizio non riesce (la versione in funzione deve essere quella che lo contiene). Non ho cambiato nulla."; exit 1; }

# Chi altro usa lo stesso Secret (CronJob, Job o altri servizi del namespace): quelle chiavi restano. Se non si riesce a leggere, ci si ferma.
$K -n "$NS" get deployment,statefulset,daemonset,cronjob,job -o json > "$T/carichi.json" || { echo "STOP: non riesco a leggere chi usa il Secret. Non ho cambiato nulla."; exit 1; }
python3 -I - "$T/carichi.json" "$SEC" "$DEP" > "$T/altri" <<'PY' || { echo "STOP: non riesco a capire chi usa il Secret. Non ho cambiato nulla."; exit 1; }
import json, sys
dati, segreto, mio = sys.argv[1:4]
for o in json.load(open(dati))["items"]:
    tipo, nome = o["kind"], o["metadata"]["name"]
    if tipo == "Deployment" and nome == mio:
        continue
    spec = o["spec"]
    if tipo == "CronJob":
        spec = spec["jobTemplate"]["spec"]
    pod = spec["template"]["spec"]
    chi = tipo.lower() + "/" + nome
    for c in pod.get("containers", []) + pod.get("initContainers", []):
        for e in c.get("env", []):
            r = (e.get("valueFrom") or {}).get("secretKeyRef") or {}
            if r.get("name") == segreto:
                print(r.get("key"), chi)
        for e in c.get("envFrom", []):
            if (e.get("secretRef") or {}).get("name") == segreto:
                print("*", chi)
    for v in pod.get("volumes", []):
        fonti = [v.get("secret")] + [s.get("secret") for s in (v.get("projected") or {}).get("sources", [])]
        for f in fonti:
            if f and (f.get("secretName") or f.get("name")) == segreto:
                for voce in f.get("items") or [{"key": "*"}]:
                    print(voce["key"], chi)
PY

motivo() {
  case "$1" in
    assente) echo "non è salvata nel portale" ;;
    non_valido) echo "il valore del portale non è accettato" ;;
    non_decifrabile) echo "il valore del portale non si decifra" ;;
    cifratura_assente) echo "manca la chiave di cifratura" ;;
    prova_fallita) echo "la prova con il valore del portale non riesce" ;;
    non_verificabile) echo "non si riesce a provarla (configurazione incompleta)" ;;
    configurazione) echo "i valori del portale non si caricano insieme" ;;
    *) echo "esito non riconosciuto" ;;
  esac
}

TOGLIERE=()
TENERE=()
for c in "${CHIAVI[@]}"; do
  if ! grep -qx "$c" "$T/nomi"; then
    TENERE+=("$c: sul server non c'è già più")
    continue
  fi
  usata=$(awk -v k="$c" '$1 == k || $1 == "*" {print $2}' "$T/altri" | sort -u | tr '\n' ' ')
  e=$(esito_di "$c")
  if [ -n "$usata" ]; then
    TENERE+=("$c: la usa anche ${usata% }")
  elif [ "$e" = ok ] || [ "$e" = salvata ]; then
    TOGLIERE+=("$c")
  else
    TENERE+=("$c: $(motivo "$e")")
  fi
done

echo
echo "DA TOGLIERE dal server (salvate nel portale):"
if [ "${#TOGLIERE[@]}" = 0 ]; then echo "  nessuna"; else for c in "${TOGLIERE[@]}"; do if [ "$(esito_di "$c")" = ok ]; then echo "  - $c (prova riuscita)"; else echo "  - $c (salvata e leggibile; per i webhook non esiste una prova)"; fi; done; fi
echo "DA TENERE:"
if [ "${#TENERE[@]}" = 0 ]; then echo "  nessuna"; else for c in "${TENERE[@]}"; do echo "  - $c"; done; fi
echo
if [ "${#TOGLIERE[@]}" = 0 ]; then
  echo "ESITO: OK niente da togliere. Non ho cambiato nulla."
  exit 0
fi
echo "ATTENZIONE: questi script a mano leggono ancora le chiavi dal Secret e dopo non le troveranno più: scripts/rilascio/segna-pagate-storiche.sh,"
echo "scripts/stripe/tasse-automatiche.sh, scripts/stripe/heyciar-catalogo.mjs. Se ti servono ancora, lanciali PRIMA."
printf 'Tolgo %s chiavi dal Secret %s e riavvio il servizio (fermo circa un minuto). Scrivi TOGLI: ' "${#TOGLIERE[@]}" "$SEC"
R=""
read -r R || true
[ "$R" = TOGLI ] || { echo "annullato: non ho cambiato nulla."; exit 1; }

mkdir -p "$DIR"
chmod 700 "$DIR"
COPIA="$DIR/secret-prima-$(date +%Y%m%d-%H%M%S)-$$.yaml"
$K -n "$NS" get secret "$SEC" -o yaml > "$COPIA" || { echo "STOP: copia di prima non riuscita. Non ho cambiato nulla."; exit 1; }
chmod 600 "$COPIA"
grep -q '^data:' "$COPIA" || { echo "STOP: la copia di prima è vuota. Non ho cambiato nulla."; exit 1; }
echo "Copia di prima: $COPIA (contiene segreti)"
[ "$QUESTO" -ef "$FISSO" ] || cp "$QUESTO" "$FISSO" || { echo "STOP: non riesco a mettere lo script in $DIR. Non ho cambiato nulla."; exit 1; }
chmod 700 "$FISSO"

# Solo nomi negli argomenti. L'annotazione di "kubectl apply" si toglie: può contenere una seconda copia dei valori.
P=""
for c in "${TOGLIERE[@]}"; do P="$P${P:+,}\"$c\":null"; done
CAMBIATO=1
$K -n "$NS" patch secret "$SEC" --type merge -p "{\"data\":{$P},\"metadata\":{\"annotations\":{\"kubectl.kubernetes.io/last-applied-configuration\":null}}}" >/dev/null
echo "== riavvio e attendo che il servizio sia pronto"
$K -n "$NS" rollout restart "deployment/$DEP" >/dev/null
attendi || { echo "Il servizio non è pronto."; exit 1; }
echo "== riprovo le chiavi"
controlla_portale || { echo "Il controllo dopo il riavvio non riesce."; exit 1; }
for c in "${TOGLIERE[@]}"; do
  e=$(esito_di "$c")
  [ "$e" = ok ] || [ "$e" = salvata ] || { echo "$c: $(motivo "$e")"; exit 1; }
done
CAMBIATO=0

echo
echo "ESITO: OK tolte dal server: ${TOGLIERE[*]}. Il servizio è pronto e usa i valori del portale."
echo "Per tornare indietro:"
echo "  cd /root && bash $FISSO ripristina $COPIA"
echo "Questa copia serve per rimettere le chiavi sul server (ripristina) e per tornare alla 0.2.4 (che non parte senza CLICKUP_TOKEN sul server)."
echo "Ricordati di cancellarla tra qualche giorno, quando il portale funziona (contiene segreti):"
echo "  shred -u $COPIA"

#!/usr/bin/env bash
# Tema delle pagine di accesso del realm p-gestione e permesso di incorniciarle dal portale (finestra dell'OTP, #188). Lo lancia ELIA sul VPS,
# da una sessione già aperta come root (#208): niente sudo.
#
# Dal Mac, una volta (copia la cartella con lo script e il tema):
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scp -r scripts/vps/keycloak-tema vps-se:
# Sul VPS, da root, UN comando:
#   bash /home/elia/keycloak-tema/installa.sh
# Per tornare indietro:  bash /home/elia/keycloak-tema/installa.sh ritorna
# Solo controllo:        bash /home/elia/keycloak-tema/installa.sh verifica
#
# Cosa cambia: un ConfigMap col tema, un volume di sola lettura sul Deployment keycloak (riavvio: TUTTI i login fermi per qualche minuto) e, nel solo
# realm p-gestione, tema di accesso, lingua italiana e intestazioni frame-ancestors / X-Frame-Options. Gli altri realm non si toccano (#179).
# Si può rilanciare: ciò che è già a posto resta com'è. Prima di cambiare il realm si salvano i valori di prima (mai sovrascritti).
# Regole: la password dell'amministratore passa solo dallo standard input di curl; a schermo mai segreti, email o nomi utente.
set -uo pipefail
set +x
umask 077

NS=platform
DEP=keycloak
CT=keycloak
PG=deploy/postgres
DB="${KC_TEMA_DB:-keycloak}"
REALM=p-gestione
CLIENT=p-gestione
TEMA=portale
CM=keycloak-tema-portale
VOLUME=tema-portale
MONTAGGIO=/opt/keycloak/themes/portale
ANNOTAZIONE=tema-portale/impronta
DOMINIO=auth.gazzolaelia.it
SORGENTI="$(cd "$(dirname "$0")" && pwd)/tema/login"
DIR="${KC_TEMA_DIR:-/root/keycloak-tema-stato}" # fisso: non dipende da HOME, che cambia a seconda di come si è diventati root
PRIMA="$DIR/realm-prima.json"
GIRI="${KC_TEMA_GIRI:-120}" # attese di 5 secondi: 120 = 10 minuti
# chiave nel ConfigMap : percorso dentro il tema
FILE="theme.properties:theme.properties messages_it.properties:messages/messages_it.properties portale.css:resources/css/portale.css fuoco.js:resources/js/fuoco.js portalesans.woff2:resources/fonts/portalesans.woff2"
TOKEN=""

muori() { echo; echo "STOP: $*"; exit 1; }
kc() { k3s kubectl "$@"; }

# --- letture (le stesse di keycloak-aggiorna.sh) ---
sql() { # database, query (nessun segreto nella query)
  kc -n "$NS" exec "$PG" -- sh -c 'psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "$1" -tA -F "|" -c "$2"' sh "$1" "$2" </dev/null
}
base_http() {
  local ip porta
  ip=$(kc -n "$NS" get svc "$DEP" -o jsonpath='{.spec.clusterIP}' </dev/null) || return 1
  porta=$(kc -n "$NS" get svc "$DEP" -o jsonpath='{.spec.ports[0].port}' </dev/null) || return 1
  [ -n "$ip" ] && [ "$ip" != None ] && [ -n "$porta" ] || return 1
  printf 'http://%s:%s' "$ip" "$porta"
}
curl_kc() { curl -q --noproxy '*' -s --max-time 20 -H "Host: $DOMINIO" -H "X-Forwarded-Host: $DOMINIO" -H 'X-Forwarded-Proto: https' "$@"; }
http_realm() {
  local b; b=$(base_http) || { echo 000; return 0; }
  curl_kc -o /dev/null -w '%{http_code}' "$b/realms/$1/.well-known/openid-configuration" </dev/null || true
}
pagina_login() { # realm: scrive la pagina di accesso; le intestazioni vanno nel file $2
  local enc="${1// /%20}" b
  b=$(base_http) || return 1
  curl_kc -D "$2" -w '\n%{http_code}' "$b/realms/$enc/protocol/openid-connect/auth?client_id=account-console&response_type=code&scope=openid&redirect_uri=https%3A%2F%2F$DOMINIO%2Frealms%2F$enc%2Faccount%2F&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256" </dev/null
}
# Per ogni realm attivo: pagina di accesso vera, foglio di stile del suo tema e intestazioni per la cornice.
# Riempie LOGIN_ROTTI (realm:motivo, uno per riga) e INTESTAZIONI (realm|CSP|X-Frame-Options, uno per riga).
prova_login() {
  local righe base realm tema attivo pagina codice motivo css re c csp xfo h="$DIR/intestazioni.tmp"
  LOGIN_ROTTI=""; INTESTAZIONI=""
  righe=$(sql "$DB" "select r.name, coalesce(r.login_theme, ''), case when exists (select 1 from client c where c.realm_id = r.id and c.client_id = 'account-console' and c.enabled) then 'si' else 'no' end from realm r where r.enabled order by 1") || return 1
  base=$(base_http) || return 1
  echo "Prova delle pagine di accesso (vere, con il loro tema):"
  while IFS='|' read -r realm tema attivo; do
    [ -n "$realm" ] || continue
    if [ "$attivo" != si ]; then echo "  realm $realm: NON PROVATO (client account-console spento o assente)"; continue; fi
    : > "$h"
    pagina=$(pagina_login "$realm" "$h")
    codice="${pagina##*$'\n'}"
    csp=$(grep -i '^content-security-policy:' "$h" | head -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//')
    xfo=$(grep -i '^x-frame-options:' "$h" | head -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ *//')
    INTESTAZIONI="$INTESTAZIONI$realm|$csp|$xfo"$'\n'
    motivo=""
    re="${tema//./\\.}"; [ -n "$re" ] || re='[^/]+'
    css=$(grep -o -E "/resources/[^/\"' ]+/login/$re/[^\"' ?]+\.css" <<<"$pagina" | head -1)
    if [ "$codice" != 200 ]; then motivo="http-$codice"
    elif ! grep -q 'login-actions/' <<<"$pagina"; then motivo=modulo
    elif [ -z "$css" ]; then motivo=tema
    else
      c=$(curl_kc -o /dev/null -w '%{http_code}' "$base$css" </dev/null)
      [ "$c" = 200 ] || motivo="css-$c"
    fi
    if [ -z "$motivo" ]; then echo "  realm $realm: accesso OK (tema ${tema:-predefinito})"
    else echo "  realm $realm: ACCESSO ROTTO ($motivo)"; LOGIN_ROTTI="$LOGIN_ROTTI$realm:$motivo"$'\n'; fi
  done <<<"$righe"
  rm -f "$h"
}
# Confronta con la fotografia di prima: nessun accesso rotto in più e le intestazioni degli altri realm identiche. $1 = rotti di prima, $2 = intestazioni di prima.
confronta_realm() {
  local problemi=0 r
  prova_login || return 1
  while IFS= read -r r; do
    [ -z "$r" ] || grep -q -x -F -- "$r" <<<"$1" || { echo "PROBLEMA: accesso al realm ${r%:*} rotto (${r##*:})"; problemi=1; }
  done <<<"$LOGIN_ROTTI"
  while IFS= read -r r; do
    [ -n "$r" ] && [ "${r%%|*}" != "$REALM" ] || continue
    grep -q -x -F -- "$r" <<<"$INTESTAZIONI" || { echo "PROBLEMA: il realm ${r%%|*} risponde con intestazioni diverse da prima"; problemi=1; }
  done <<<"$2"
  return $problemi
}

# --- amministrazione di Keycloak ---
curl_admin() { # parametri di curl; il token passa solo dallo standard input
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl_kc -K - "$@"
}
esc_curl() { local v="${1//\\/\\\\}"; printf '%s' "${v//\"/\\\"}"; }
accedi() { # chiede utente, password e OTP dell'amministratore del realm master e mette il token in TOKEN
  local base U="" P="" O="" risposta i
  base=$(base_http) || return 1
  for i in 1 2 3; do
    echo "Amministratore del realm master (quello della console). Non si vede quello che scrivi."
    printf 'Utente: '; IFS= read -rs U; echo
    printf 'Password: '; IFS= read -rs P; echo
    printf "Codice OTP (Invio se non ce l'hai): "; IFS= read -rs O; echo
    grep -q -E '^[0-9]{6,8}$' <<<"$O" || O=""
    risposta=$( { printf 'data-urlencode = "grant_type=password"\ndata-urlencode = "client_id=admin-cli"\n'
        printf 'data-urlencode = "username=%s"\n' "$(esc_curl "$U")"
        printf 'data-urlencode = "password=%s"\n' "$(esc_curl "$P")"
        [ -z "$O" ] || printf 'data-urlencode = "totp=%s"\n' "$O"; } | curl_kc -K - "$base/realms/master/protocol/openid-connect/token" )
    U=""; P=""; O=""
    TOKEN=$(python3 -I -c 'import sys,json
try:
    print(json.load(sys.stdin)["access_token"])
except Exception:
    sys.exit(1)' <<<"$risposta") || TOKEN=""
    risposta=""
    [ -z "$TOKEN" ] || return 0
    echo "Accesso non riuscito (utente, password o codice OTP non accettati)."
  done
  return 1
}
# Scrive nel file $2 i soli campi del realm che lo script cambia, presi dalla risposta in $1 (un campo assente vale vuoto: in Keycloak è il predefinito).
campi_realm() {
  python3 -I - "$1" "$2" <<'PY'
import sys, json
d = json.load(open(sys.argv[1]))
assert d.get('realm') == 'p-gestione'
x = {'realm': d['realm'], 'loginTheme': d.get('loginTheme') or '', 'internationalizationEnabled': bool(d.get('internationalizationEnabled')),
     'supportedLocales': d.get('supportedLocales') or [], 'defaultLocale': d.get('defaultLocale') or '', 'browserSecurityHeaders': d.get('browserSecurityHeaders') or {}}
json.dump(x, open(sys.argv[2], 'w'))
PY
}
# L'indirizzo del portale lo dicono gli indirizzi di ritorno del suo client (#192): uno solo e in https.
origine_portale() {
  python3 -I -c 'import sys,json
from urllib.parse import urlsplit
try:
    c=json.load(sys.stdin)[0]
    o={"%s://%s"%(u.scheme,u.netloc) for u in map(urlsplit,c.get("redirectUris") or []) if u.scheme=="https" and u.netloc and "*" not in u.netloc}
    assert len(o)==1
    o=o.pop()
    assert all(ch.isalnum() or ch in ":/.-" for ch in o)
    print(o)
except Exception:
    sys.exit(1)'
}
metti_realm() { # file JSON
  local base codice
  base=$(base_http) || return 1
  codice=$(curl_admin -o /dev/null -w '%{http_code}' -X PUT -H 'Content-Type: application/json' --data-binary "@$1" "$base/admin/realms/$REALM")
  [ "$codice" = 204 ] || { echo "Keycloak ha risposto HTTP $codice alla modifica del realm"; return 1; }
}
leggi_realm() { # file di destinazione
  local base; base=$(base_http) || return 1
  curl_admin -f -o "$1" "$base/admin/realms/$REALM"
}
# Il tema del realm letto dal database: si sa anche con Keycloak fermo.
tema_del_realm() { sql "$DB" "select coalesce(login_theme, '') from realm where name = '$REALM'"; }
# Il realm usa già il tema ma i valori di prima non ci sono: non c'è un "prima" a cui tornare e nessun esito può essere OK.
senza_valori_di_prima() { [ "$1" = "$TEMA" ] && [ ! -s "$PRIMA" ]; }
MSG_SENZA_PRIMA="il realm $REALM usa già il tema $TEMA ma manca $PRIMA (i valori di prima). Non tocco nulla: recupera quel file, oppure rimetti a mano dalla console il Login theme e le intestazioni, poi rilancia"
# Ripristina i valori di prima. Il token dell'amministratore dura poco: se il primo tentativo fallisce si rifà l'accesso e si riprova.
ripristina_realm() {
  metti_realm "$PRIMA" && return 0
  echo "Riprovo con un nuovo accesso (quello di prima può essere scaduto)."
  accedi && metti_realm "$PRIMA"
}
configura_realm() {
  local base origine
  base=$(base_http) || muori "non trovo l'indirizzo interno di Keycloak"
  accedi || muori "senza l'accesso di amministratore il realm non cambia. Rilancia lo stesso comando (il tema è già installato)."
  origine=$(curl_admin -f -G --data-urlencode "clientId=$CLIENT" "$base/admin/realms/$REALM/clients" | origine_portale) ||
    muori "non ricavo l'indirizzo del portale dal client $CLIENT (serve un solo indirizzo https tra i suoi Valid redirect URIs)"
  leggi_realm "$DIR/realm.tmp" || muori "non leggo il realm $REALM"
  campi_realm "$DIR/realm.tmp" "$DIR/realm-ora.json" || muori "risposta del realm non riconosciuta"
  rm -f "$DIR/realm.tmp"
  if [ ! -s "$PRIMA" ]; then cp "$DIR/realm-ora.json" "$PRIMA" && chmod 600 "$PRIMA" || muori "non salvo i valori di prima"; echo "Valori di prima salvati in $PRIMA"; fi
  python3 -I - "$DIR/realm-ora.json" "$DIR/realm-nuovo.json" "$origine" "$TEMA" <<'PY' || muori "non preparo la modifica del realm"
import sys, json
d = json.load(open(sys.argv[1]))
d.update({'loginTheme': sys.argv[4], 'internationalizationEnabled': True, 'supportedLocales': ['it'], 'defaultLocale': 'it'})
d['browserSecurityHeaders'].update({'contentSecurityPolicy': "frame-src 'self'; frame-ancestors 'self' %s; object-src 'none';" % sys.argv[3], 'xFrameOptions': ''})
json.dump(d, open(sys.argv[2], 'w'))
PY
  metti_realm "$DIR/realm-nuovo.json" || muori "realm non modificato. Rilancia lo stesso comando."
  ORIGINE="$origine"
  echo "Realm $REALM: tema $TEMA, lingua italiana, cornice ammessa solo da $origine."
}

# --- cluster ---
impronta() {
  local x
  for x in $FILE; do printf '%s\n' "${x%%:*}"; cat "$SORGENTI/${x#*:}"; done | sha256sum | cut -c1-32
}
montaggi() { kc -n "$NS" get deploy "$DEP" -o jsonpath="{range .spec.template.spec.containers[?(@.name==\"$CT\")].volumeMounts[*]}{.name}={.mountPath};{end}" </dev/null; }
impronta_attuale() { kc -n "$NS" get deploy "$DEP" -o jsonpath="{.spec.template.metadata.annotations.tema-portale/impronta}" </dev/null; }
aspetta_keycloak() {
  local i
  kc -n "$NS" rollout status "deploy/$DEP" --timeout=600s </dev/null >/dev/null || return 1
  for i in $(seq 1 "$GIRI"); do
    [ "$(http_realm master)" != 200 ] || return 0
    sleep 5
  done
  return 1
}
patch_monta() { # impronta
  python3 -I - "$1" "$CT" "$VOLUME" "$CM" "$MONTAGGIO" "$ANNOTAZIONE" $FILE <<'PY'
import sys, json
imp, ct, vol, cm, dove, ann = sys.argv[1:7]
items = [{'key': k, 'path': 'login/' + p} for k, p in (a.split(':', 1) for a in sys.argv[7:])]
print(json.dumps({'spec': {'template': {'metadata': {'annotations': {ann: imp}}, 'spec': {
    'volumes': [{'name': vol, 'configMap': {'name': cm, 'items': items}}],
    'containers': [{'name': ct, 'volumeMounts': [{'name': vol, 'mountPath': dove, 'readOnly': True}]}]}}}}))
PY
}
patch_smonta() {
  printf '{"spec":{"template":{"metadata":{"annotations":{"%s":null}},"spec":{"volumes":[{"name":"%s","$patch":"delete"}],"containers":[{"name":"%s","volumeMounts":[{"mountPath":"%s","$patch":"delete"}]}]}}}}' "$ANNOTAZIONE" "$VOLUME" "$CT" "$MONTAGGIO"
}
# Ripristino del Deployment durante l'installazione: patch inversa (toglie volume, montaggio e annotazione). Una patch non porta resourceVersion,
# quindi non va in conflitto come l'apply di una copia salvata, e non elimina né ricrea il Deployment. Il template torna quello senza tema.
torna_senza_tema() { # motivo
  trap '' INT TERM # il ripristino non si interrompe a metà
  echo
  echo "$1: tolgo il volume del tema."
  kc -n "$NS" patch deploy "$DEP" --type=strategic -p "$(patch_smonta)" </dev/null >/dev/null && aspetta_keycloak ||
    muori "NON sono riuscito a tornare indietro: i login possono essere fermi. Rilancia:  bash $0 ritorna"
  muori "Keycloak è ripartito senza il tema; questa esecuzione non ha modificato il realm. Incolla l'output."
}
avvisa_manifest() {
  grep -rIl 'keycloak/keycloak' /var/lib/rancher/k3s/server/manifests 2>/dev/null | head -5 | while IFS= read -r x; do
    echo "ATTENZIONE: $x installa Keycloak: se k3s lo riapplica il tema sparisce (l'accesso torna all'aspetto standard). Rilancia questo comando."
  done
  return 0
}

prepara() {
  [ "$(id -u)" = 0 ] || muori "lancialo da una sessione già aperta come root (#208)"
  local x
  for x in k3s curl python3 sha256sum; do command -v "$x" >/dev/null 2>&1 || muori "manca il programma $x"; done
  mkdir -p "$DIR" && chmod 700 "$DIR" || muori "non riesco a creare $DIR"
  grep -q -E '^[a-z_][a-z0-9_]*$' <<<"$DB" || muori "nome del database non valido"
}
controlli() { # quello che deve essere vero prima di toccare qualcosa
  local x
  for x in $FILE; do [ -s "$SORGENTI/${x#*:}" ] || muori "manca il file del tema $SORGENTI/${x#*:}: ricopia la cartella keycloak-tema dal Mac"; done
  [ "$(http_realm master)" = 200 ] || muori "Keycloak non risponde sull'indirizzo interno: non tocco nulla"
  [ "$(http_realm "$REALM")" = 200 ] || muori "il realm $REALM non risponde: non tocco nulla"
}

cmd_installa() {
  echo "== installa: tema di accesso del realm $REALM e cornice ammessa solo dal portale."
  prepara; controlli
  local montati imp attuale rotti intest tema R=""
  tema=$(tema_del_realm) || muori "non leggo il tema del realm $REALM: non tocco nulla"
  senza_valori_di_prima "$tema" && muori "$MSG_SENZA_PRIMA"
  montati=$(montaggi) || muori "non trovo il Deployment $DEP"
  tr ';' '\n' <<<"$montati" | grep -q -E "=$MONTAGGIO\$" && ! tr ';' '\n' <<<"$montati" | grep -q -x "$VOLUME=$MONTAGGIO" &&
    muori "in $MONTAGGIO c'è già un altro volume: non tocco nulla"
  prova_login || muori "non riesco a provare le pagine di accesso"
  rotti="$LOGIN_ROTTI"; intest="$INTESTAZIONI"
  imp=$(impronta) || muori "non leggo i file del tema"
  attuale=$(impronta_attuale) || muori "non leggo il Deployment"
  if tr ';' '\n' <<<"$montati" | grep -q -x "$VOLUME=$MONTAGGIO" && [ "$attuale" = "$imp" ]; then
    echo "Il tema è già installato: nessun riavvio."
  else
    echo
    echo "Serve riavviare Keycloak: TUTTI i login (anche degli altri realm) si fermano per qualche minuto."
    printf 'Per procedere scrivi INSTALLA: '; IFS= read -r R
    [ "$R" = INSTALLA ] || muori "annullato, non ho toccato nulla"
    kc -n "$NS" get deploy "$DEP" -o yaml </dev/null > "$DIR/deployment-prima-$(date +%Y%m%d-%H%M%S).yaml" || muori "non salvo il Deployment di prima"
    local -a da=()
    local x
    for x in $FILE; do da+=("--from-file=${x%%:*}=$SORGENTI/${x#*:}"); done
    kc -n "$NS" create configmap "$CM" "${da[@]}" --dry-run=client -o yaml </dev/null | kc -n "$NS" apply -f - >/dev/null || muori "il ConfigMap del tema non si crea: Keycloak non è stato toccato"
    trap 'torna_senza_tema "Interrotto" >&3 2>&3' INT TERM
    kc -n "$NS" patch deploy "$DEP" --type=strategic -p "$(patch_monta "$imp")" </dev/null >/dev/null || muori "il Deployment non accetta il volume: Keycloak non è stato toccato"
    echo "Riavvio di Keycloak in corso..."
    aspetta_keycloak || torna_senza_tema "Keycloak non è ripartito"
    trap - INT TERM
    echo "Keycloak è ripartito."
  fi
  kc -n "$NS" exec "deploy/$DEP" -c "$CT" -- ls "$MONTAGGIO/login/theme.properties" </dev/null >/dev/null || muori "il tema non si vede dentro il pod: il realm non è stato modificato"
  configura_realm
  echo
  if ! confronta_realm "$rotti" "$intest" || ! grep -q -x -F -- "$REALM|frame-src 'self'; frame-ancestors 'self' $ORIGINE; object-src 'none';|" <<<"$INTESTAZIONI"; then
    grep -q -x -F -- "$REALM|frame-src 'self'; frame-ancestors 'self' $ORIGINE; object-src 'none';|" <<<"$INTESTAZIONI" ||
      echo "PROBLEMA: il realm $REALM non manda le intestazioni attese per la cornice"
    echo "Rimetto il realm $REALM com'era."
    ripristina_realm && muori "controllo finale non superato: realm ripristinato. Incolla l'output."
    muori "controllo finale non superato e realm NON ripristinato: lancia  bash $0 ritorna"
  fi
  TOKEN=""
  avvisa_manifest
  echo "ESITO: OK. Prova dal portale: dopo 5 minuti il codice OTP si chiede in un riquadro sopra la pagina."
  echo "Per tornare indietro: bash $0 ritorna"
}

togli_tema() {
  trap 'muori "interrotto: la rimozione del tema può essere già in corso. Controlla con:  bash $0 verifica" >&3' INT TERM
  kc -n "$NS" patch deploy "$DEP" --type=strategic -p "$(patch_smonta)" </dev/null >/dev/null || muori "non tolgo il volume del tema. Rilancia 'ritorna'."
  echo "Riavvio di Keycloak in corso..."
  aspetta_keycloak || muori "volume tolto, ma Keycloak non risulta ripartito: controlla i log del pod"
  kc -n "$NS" delete configmap "$CM" --ignore-not-found </dev/null >/dev/null || echo "ATTENZIONE: il ConfigMap $CM è rimasto"
  trap - INT TERM
}

cmd_ritorna() {
  echo "== ritorna: rimette il realm $REALM com'era e toglie il tema (riavvio di Keycloak)."
  prepara
  local rotti="" intest="" montati tema acceso=no montato=no R=""
  montati=$(montaggi) || muori "non trovo il Deployment $DEP"
  tr ';' '\n' <<<"$montati" | grep -q -x "$VOLUME=$MONTAGGIO" && montato=si
  tema=$(tema_del_realm) || muori "non leggo il tema del realm $REALM: non tocco nulla"
  senza_valori_di_prima "$tema" && muori "$MSG_SENZA_PRIMA"
  [ "$(http_realm master)" = 200 ] && acceso=si
  if [ "$acceso" = no ]; then
    # Con Keycloak fermo il realm non si può cambiare: si toglie solo il volume, e solo se il realm non usa il tema.
    [ "$tema" != "$TEMA" ] || muori "Keycloak non risponde e il realm $REALM risulta modificato: non tocco nulla"
    [ "$montato" = si ] || muori "Keycloak non risponde e il volume del tema non c'è: non ho nulla da togliere"
    echo "Keycloak non risponde; il realm $REALM non usa il tema: tolgo solo il volume."
  else
    prova_login || muori "non riesco a provare le pagine di accesso"
    rotti="$LOGIN_ROTTI"; intest="$INTESTAZIONI"
  fi
  printf 'Per tornare indietro scrivi RITORNA: '; IFS= read -r R
  [ "$R" = RITORNA ] || muori "annullato, non ho toccato nulla"
  if [ "$acceso" = si ] && [ -s "$PRIMA" ]; then
    accedi || muori "senza l'accesso di amministratore non ripristino il realm: non ho toccato nulla"
    ripristina_realm || muori "realm non ripristinato: il tema resta installato. Rilancia 'ritorna'."
    TOKEN=""
    mv "$PRIMA" "$PRIMA.usato-$(date +%Y%m%d-%H%M%S)"
    echo "Realm $REALM rimesso com'era."
  elif [ -s "$PRIMA" ]; then
    echo "I valori di prima restano in $PRIMA: a Keycloak acceso rilancia 'ritorna' per rimettere anche quelli."
  else
    echo "Il realm non risulta modificato da questo script (manca $PRIMA): tolgo solo il tema."
  fi
  if [ "$montato" = si ]; then togli_tema; else echo "Il volume del tema non c'è: nessun riavvio."; fi
  confronta_realm "$rotti" "$intest" || muori "controlla gli accessi segnati sopra"
  echo "ESITO: OK, tema tolto."
}

cmd_verifica() {
  echo "== verifica: non modifica nulla."
  prepara
  local montati
  montati=$(montaggi) || muori "non trovo il Deployment $DEP"
  if tr ';' '\n' <<<"$montati" | grep -q -x "$VOLUME=$MONTAGGIO"; then echo "Volume del tema: presente"; else echo "Volume del tema: assente"; fi
  prova_login || muori "non riesco a provare le pagine di accesso"
  grep "^$REALM|" <<<"$INTESTAZIONI" | awk -F'|' '{print "Intestazioni di " $1 ": CSP [" $2 "], X-Frame-Options [" $3 "]"}'
  [ -z "$LOGIN_ROTTI" ] || muori "ci sono accessi rotti (vedi sopra)"
  echo "ESITO: OK"
}

trap 'rm -f "$DIR/realm.tmp" "$DIR/intestazioni.tmp"; TOKEN=""' EXIT
trap '' HUP PIPE
exec 3>&1 # lo schermo: un segnale può arrivare mentre un comando ha l'uscita buttata via, e il messaggio si perderebbe
case "${1:-installa}" in
  installa) cmd_installa ;;
  ritorna) cmd_ritorna ;;
  verifica) cmd_verifica ;;
  *) echo "uso: bash $0 [installa | ritorna | verifica]"; exit 1 ;;
esac

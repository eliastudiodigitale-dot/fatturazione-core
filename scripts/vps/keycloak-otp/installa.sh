#!/usr/bin/env bash
# Popup OTP del portale (#213, #214): nel realm p-gestione crea il flusso «otp-portale» (utente + OTP, senza password) e il client riservato
# «p-gestione-otp», mette le due credenziali nel Secret del portale, lo riavvia, prova un codice vero e toglie il permesso di incorniciare le
# pagine di accesso (serviva al riquadro di prima). Lo lancia ELIA sul VPS, da una sessione già aperta come root (#208): niente sudo.
#
# Arriva sul VPS dentro il pacchetto del rilascio (scripts/rilascio/mac.sh). Si lancia DOPO il rilascio del portale, con UN comando:
#   bash /root/fatturazione/0.2.8/keycloak-otp/installa.sh
# Per tornare indietro:  bash /root/fatturazione/0.2.8/keycloak-otp/installa.sh ritorna
# Solo controllo:        bash /root/fatturazione/0.2.8/keycloak-otp/installa.sh verifica
#
# Keycloak non si riavvia mai. Il tema di accesso, gli altri realm, il client p-gestione e i flussi di accesso esistenti non si toccano (#179).
# Ogni passo rilegge ciò che ha scritto; al primo dubbio si ferma e toglie ciò che ha creato. Si può rilanciare.
# Regole: password, codici, token, segreto del client e nome utente passano solo da standard input e variabili della shell: mai negli argomenti
# dei comandi, a schermo o su file.
set -uo pipefail
set +x
umask 077

NS=platform
DEP=keycloak
PG=deploy/postgres
DB="${KC_OTP_DB:-keycloak}"
REALM=p-gestione
CLIENT_PORTALE=p-gestione
OTP_CLIENT=p-gestione-otp
FLUSSO=otp-portale
P_UTENTE=direct-grant-validate-username
P_OTP=direct-grant-validate-otp
PORTALE=fatturazione-core
SEC=fatturazione-api-secrets
N_ID=KEYCLOAK_OTP_CLIENT_ID
N_SEG=KEYCLOAK_OTP_CLIENT_SECRET
MINIMA_PORTALE=0.2.6
DOMINIO=auth.gazzolaelia.it
DIR="${KC_OTP_DIR:-/root/keycloak-otp-stato}" # fisso: non dipende da HOME
INTEST_PRIMA="$DIR/intestazioni-prima.json"
TEMA_PRIMA="${KC_TEMA_DIR:-/root/keycloak-tema-stato}/realm-prima.json"
BLOCCO_FILE="${FATT_BASE:-/root/fatturazione}/stato/blocco" # lo stesso degli script del rilascio (comune.sh)
GIRI="${KC_OTP_GIRI:-60}" # attese di 5 secondi
CSP_PREDEFINITA="frame-src 'self'; frame-ancestors 'self'; object-src 'none';"
TOKEN=""
RINNOVO=""
UTENTE=""
SEGRETO=""
BASIC=""

# Cosa ha cambiato QUESTA esecuzione (per rimettere com'era).
FINITO=0
CREATO_FLUSSO=0
CREATO_CLIENT=0
RIACCESO=0
TIENI_SPENTO=0
SEGRETI_CAMBIATI=0
CORNICE=0
CORNICE_PRIMA="" # CSP|X-Frame-Options di un attimo prima della modifica
AVVIATO=0        # 1 = installa o ritorna sono partiti: alla fine si ricorda «verifica»
ATTESA=3         # secondi tra due richieste per lo stesso utente (vedi controlla_realm)
VECCHIO_ID=""
VECCHIO_SEG=""
ROTTI_PRIMA=""
INTEST_ALTRI_PRIMA=""

muori() { echo; echo "STOP: $*"; exit 1; }
kc() { k3s kubectl "$@"; }

# --- letture (le stesse di keycloak-tema/installa.sh) ---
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
# Per ogni realm attivo: pagina di accesso vera e intestazioni per la cornice.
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
# Nessun accesso rotto in più e le intestazioni degli altri realm identiche. $1 = rotti di prima, $2 = intestazioni di prima.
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
# Dalla risposta del token endpoint (standard input): access token e refresh token, una riga ciascuno.
due_token() {
  python3 -I -c 'import sys,json
try:
    d=json.load(sys.stdin)
    print(d["access_token"]); print(d.get("refresh_token") or "")
except Exception:
    sys.exit(1)'
}
accedi() { # chiede utente, password e OTP dell'amministratore del realm master; riempie TOKEN e RINNOVO
  local base U="" P="" O="" risposta righe i
  base=$(base_http) || return 1
  for i in 1 2 3; do
    echo "Amministratore del realm master (quello della console). Non si vede quello che scrivi."
    printf 'Utente: '; IFS= read -rs U || return 1; echo
    printf 'Password: '; IFS= read -rs P || return 1; echo
    printf "Codice OTP dell'amministratore di master (Invio se non ce l'hai): "; IFS= read -rs O || return 1; echo
    grep -q -E '^[0-9]{6,8}$' <<<"$O" || O=""
    risposta=$( { printf 'data-urlencode = "grant_type=password"\ndata-urlencode = "client_id=admin-cli"\n'
        printf 'data-urlencode = "username=%s"\n' "$(esc_curl "$U")"
        printf 'data-urlencode = "password=%s"\n' "$(esc_curl "$P")"
        [ -z "$O" ] || printf 'data-urlencode = "totp=%s"\n' "$O"; } | curl_kc -K - "$base/realms/master/protocol/openid-connect/token" )
    U=""; P=""; O=""
    righe=$(printf '%s' "$risposta" | due_token) || righe=""
    risposta=""
    TOKEN="${righe%%$'\n'*}"
    RINNOVO=""
    case "$righe" in *$'\n'*) RINNOVO="${righe#*$'\n'}" ;; esac
    righe=""
    [ -z "$TOKEN" ] || return 0
    echo "Accesso non riuscito (utente, password o codice OTP non accettati)."
  done
  return 1
}
# Il token dell'amministratore dura circa un minuto: si rinnova prima di ogni gruppo di chiamate; se non si può, si richiede l'accesso.
rinnova() {
  local base risposta righe
  base=$(base_http) || return 1
  if [ -n "$RINNOVO" ]; then
    risposta=$(printf 'data-urlencode = "grant_type=refresh_token"\ndata-urlencode = "client_id=admin-cli"\ndata-urlencode = "refresh_token=%s"\n' "$RINNOVO" |
      curl_kc -K - "$base/realms/master/protocol/openid-connect/token")
    righe=$(printf '%s' "$risposta" | due_token) || righe=""
    risposta=""
    if [ -n "$righe" ]; then
      TOKEN="${righe%%$'\n'*}"
      case "$righe" in *$'\n'*) RINNOVO="${righe#*$'\n'}" ;; esac
      righe=""
      return 0
    fi
    echo "L'accesso di amministratore è scaduto: serve rifarlo."
  fi
  accedi
}
chiudi_admin() {
  local base
  [ -n "$RINNOVO" ] || return 0
  base=$(base_http) || return 0
  printf 'data-urlencode = "client_id=admin-cli"\ndata-urlencode = "refresh_token=%s"\n' "$RINNOVO" |
    curl_kc -o /dev/null -K - "$base/realms/master/protocol/openid-connect/logout" || true
  RINNOVO=""; TOKEN=""
}

# GET amministrativo nel realm (percorso relativo al realm): scrive la risposta su standard output, fallisce se non è 2xx.
leggi() {
  local base; base=$(base_http) || return 1
  curl_admin -f "$base/admin/realms/$REALM$1" </dev/null
}
# Scrittura amministrativa: metodo, percorso, file JSON (facoltativo, senza segreti). Stampa il codice HTTP.
scrivi() {
  local base; base=$(base_http) || { echo 000; return 0; }
  if [ -n "${3:-}" ]; then
    curl_admin -o /dev/null -w '%{http_code}' -X "$1" -H 'Content-Type: application/json' --data-binary "@$3" "$base/admin/realms/$REALM$2"
  else
    curl_admin -o /dev/null -w '%{http_code}' -X "$1" "$base/admin/realms/$REALM$2"
  fi
}

# Gli elenchi letti dall'API: "" = non c'è; fallisce se la risposta non è un elenco (mai dare per assente ciò che non si è letto).
id_in_elenco() { # campo, valore
  python3 -I -c 'import sys,json
d=json.load(sys.stdin)
assert isinstance(d,list)
x=[e for e in d if e.get(sys.argv[1])==sys.argv[2]]
assert len(x)<2
if x:
    assert all(c.isalnum() or c=="-" for c in x[0]["id"])
    print(x[0]["id"])' "$1" "$2" 2>/dev/null
}
id_flusso() { local j; j=$(leggi /authentication/flows) || return 1; printf '%s' "$j" | id_in_elenco alias "$FLUSSO"; }
id_client() { local j; j=$(leggi "/clients?clientId=$1") || return 1; printf '%s' "$j" | id_in_elenco clientId "$1"; }

# Differenze del flusso da quello atteso, una per riga. Nessuna riga = conforme.
differenze_flusso() {
  local elenco passi
  elenco=$(leggi /authentication/flows) || { echo "lettura dei flussi non riuscita"; return 0; }
  passi=$(leggi "/authentication/flows/$FLUSSO/executions") || { echo "lettura delle esecuzioni non riuscita"; return 0; }
  printf '[%s,%s]' "$elenco" "$passi" | python3 -I -c 'import sys,json
elenco,passi=json.load(sys.stdin)
alias,utente,otp=sys.argv[1:4]
f=[x for x in elenco if x.get("alias")==alias][0]
if f.get("providerId")!="basic-flow": print("providerId del flusso: %s" % f.get("providerId"))
if f.get("topLevel") is not True: print("topLevel")
if f.get("builtIn") is not False: print("builtIn")
passi=sorted(passi,key=lambda x:x.get("index",0))
visto=[(x.get("providerId"),x.get("requirement")) for x in passi]
if visto!=[(utente,"REQUIRED"),(otp,"REQUIRED")] or any(x.get("level",0)!=0 or x.get("authenticationFlow") for x in passi):
    print("esecuzioni (attese due, in ordine e REQUIRED): " + ", ".join("%s=%s" % v for v in visto))' "$FLUSSO" "$P_UTENTE" "$P_OTP" 2>/dev/null ||
    echo "flusso non leggibile"
}
# Differenze del client da quello atteso (acceso o spento non conta). $1 = id del client, $2 = id del flusso.
differenze_client() {
  local c d o
  c=$(leggi "/clients/$1") || { echo "lettura del client non riuscita"; return 0; }
  d=$(leggi "/clients/$1/default-client-scopes") || { echo "lettura degli scope non riuscita"; return 0; }
  o=$(leggi "/clients/$1/optional-client-scopes") || { echo "lettura degli scope non riuscita"; return 0; }
  printf '[%s,%s,%s]' "$c" "$d" "$o" | python3 -I -c 'import sys,json
c,d,o=json.load(sys.stdin)
nome,flusso=sys.argv[1:3]
attesi={"clientId":nome,"protocol":"openid-connect","publicClient":False,"bearerOnly":False,"clientAuthenticatorType":"client-secret",
  "directAccessGrantsEnabled":True,"standardFlowEnabled":False,"implicitFlowEnabled":False,"serviceAccountsEnabled":False,
  "consentRequired":False,"fullScopeAllowed":False}
for k,v in attesi.items():
    if c.get(k)!=v: print(k)
if c.get("authorizationServicesEnabled"): print("authorizationServicesEnabled")
for k in ("redirectUris","webOrigins","protocolMappers"):
    if c.get(k): print(k)
a=c.get("attributes") or {}
for k,v in (("access.token.lifespan","60"),("use.refresh.tokens","true"),("client.session.max.lifespan","60")):
    if str(a.get(k))!=v: print("attributo "+k)
for k in ("oauth2.device.authorization.grant.enabled","oidc.ciba.grant.enabled","standard.token.exchange.enabled",
          "oauth2.jwt.authorization.grant.enabled","external.token.enabled"):
    if str(a.get(k,"false")).lower()!="false": print("attributo "+k)
b=c.get("authenticationFlowBindingOverrides") or {}
if b.get("direct_grant")!=flusso or any(v for k,v in b.items() if k!="direct_grant"): print("authenticationFlowBindingOverrides")
if sorted(x.get("name") for x in d)!=["basic"]: print("scope predefiniti (atteso solo basic): " + ", ".join(str(x.get("name")) for x in d))
if o: print("scope facoltativi (attesi nessuno): " + ", ".join(str(x.get("name")) for x in o))' "$OTP_CLIENT" "$2" 2>/dev/null ||
    echo "client non leggibile"
}

crea_flusso() {
  local codice p passi riga
  printf '{"alias":"%s","providerId":"basic-flow","topLevel":true,"builtIn":false,"description":"Popup OTP del portale: utente e codice, senza password"}' "$FLUSSO" > "$DIR/corpo.json"
  CREATO_FLUSSO=1
  codice=$(scrivi POST /authentication/flows "$DIR/corpo.json")
  [ "$codice" = 201 ] || muori "Keycloak non ha creato il flusso $FLUSSO (HTTP $codice)"
  for p in "$P_UTENTE" "$P_OTP"; do
    printf '{"provider":"%s"}' "$p" > "$DIR/corpo.json"
    codice=$(scrivi POST "/authentication/flows/$FLUSSO/executions/execution" "$DIR/corpo.json")
    [ "$codice" = 201 ] || muori "Keycloak non ha aggiunto il passo $p al flusso (HTTP $codice)"
  done
  # Il passo del nome utente nasce già REQUIRED, quello dell'OTP nasce DISABLED (così basterebbe il nome utente): si mettono entrambi REQUIRED e si rilegge.
  passi=$(leggi "/authentication/flows/$FLUSSO/executions") || muori "non rileggo i passi del flusso"
  for p in 0 1; do
    printf '%s' "$passi" | python3 -I -c 'import sys,json
x=sorted(json.load(sys.stdin),key=lambda e:e.get("index",0))[int(sys.argv[1])]
x["requirement"]="REQUIRED"
json.dump(x,sys.stdout)' "$p" > "$DIR/corpo.json" || muori "passi del flusso non riconosciuti"
    codice=$(scrivi PUT "/authentication/flows/$FLUSSO/executions" "$DIR/corpo.json")
    case "$codice" in 202 | 204 | 200) ;; *) muori "Keycloak non ha messo REQUIRED il passo del flusso (HTTP $codice)" ;; esac
  done
  rm -f "$DIR/corpo.json"
}
crea_client() { # id del flusso
  local codice
  python3 -I - "$OTP_CLIENT" "$1" > "$DIR/corpo.json" <<'PY' || muori "non preparo il client"
import sys, json
json.dump({"clientId": sys.argv[1], "name": "Popup OTP del portale", "protocol": "openid-connect", "enabled": False,
  "publicClient": False, "bearerOnly": False, "clientAuthenticatorType": "client-secret", "directAccessGrantsEnabled": True,
  "standardFlowEnabled": False, "implicitFlowEnabled": False, "serviceAccountsEnabled": False, "consentRequired": False,
  "fullScopeAllowed": False, "frontchannelLogout": False, "redirectUris": [], "webOrigins": [],
  "defaultClientScopes": ["basic"], "optionalClientScopes": [],
  "attributes": {"access.token.lifespan": "60", "use.refresh.tokens": "true", "client.session.max.lifespan": "60",
    "oauth2.device.authorization.grant.enabled": "false", "oidc.ciba.grant.enabled": "false", "standard.token.exchange.enabled": "false",
    "oauth2.jwt.authorization.grant.enabled": "false", "external.token.enabled": "false"},
  "authenticationFlowBindingOverrides": {"direct_grant": sys.argv[2]}}, sys.stdout)
PY
  CREATO_CLIENT=1
  codice=$(scrivi POST /clients "$DIR/corpo.json")
  [ "$codice" = 201 ] || muori "Keycloak non ha creato il client $OTP_CLIENT (HTTP $codice)"
  rm -f "$DIR/corpo.json"
}
# Solo per il client appena creato, ancora spento: se Keycloak non ha rispettato gli scope chiesti, si lascia il solo «basic».
correggi_scope() { # id del client
  local tutti predefiniti facoltativi basic x
  tutti=$(leggi /client-scopes) || return 1
  basic=$(printf '%s' "$tutti" | id_in_elenco name basic) && [ -n "$basic" ] || return 1
  predefiniti=$(leggi "/clients/$1/default-client-scopes") || return 1
  facoltativi=$(leggi "/clients/$1/optional-client-scopes") || return 1
  for x in $(printf '%s' "$predefiniti" | python3 -I -c 'import sys,json
print(" ".join(e["id"] for e in json.load(sys.stdin) if e.get("name")!="basic" and all(c.isalnum() or c=="-" for c in e["id"])))'); do
    scrivi DELETE "/clients/$1/default-client-scopes/$x" >/dev/null
  done
  for x in $(printf '%s' "$facoltativi" | python3 -I -c 'import sys,json
print(" ".join(e["id"] for e in json.load(sys.stdin) if all(c.isalnum() or c=="-" for c in e["id"])))'); do
    scrivi DELETE "/clients/$1/optional-client-scopes/$x" >/dev/null
  done
  scrivi PUT "/clients/$1/default-client-scopes/$basic" >/dev/null
}
# Accende o spegne il client e rilegge. $1 = id, $2 = true|false. Il segreto non si rimanda: resta quello che c'è.
accendi_client() {
  local j codice
  j=$(leggi "/clients/$1") || return 1
  printf '%s' "$j" | python3 -I -c 'import sys,json
d=json.load(sys.stdin)
d.pop("secret",None); d.pop("registrationAccessToken",None)
d["enabled"]=sys.argv[1]=="true"
json.dump(d,sys.stdout)' "$2" > "$DIR/corpo.json" || return 1
  j=""
  codice=$(scrivi PUT "/clients/$1" "$DIR/corpo.json")
  rm -f "$DIR/corpo.json"
  [ "$codice" = 204 ] || return 1
  [ "$(stato_client "$1")" = "$2" ]
}
stato_client() { # id: true | false
  local j
  j=$(leggi "/clients/$1") || return 1
  printf '%s' "$j" | python3 -I -c 'import sys,json
print("true" if json.load(sys.stdin).get("enabled") is True else "false")'
}

# --- blocco dei tentativi e politica OTP del realm: si guardano, non si cambiano ---
controlla_realm() {
  local j
  j=$(leggi "") || muori "non leggo il realm $REALM"
  printf '%s' "$j" | python3 -I -c 'import sys,json
d=json.load(sys.stdin)
assert d.get("realm")=="p-gestione"
nomi="bruteForceProtected permanentLockout failureFactor waitIncrementSeconds maxFailureWaitSeconds minimumQuickLoginWaitSeconds quickLoginCheckMilliSeconds maxDeltaTimeSeconds maxSecondaryAuthFailures otpPolicyType otpPolicyDigits otpPolicyPeriod otpPolicyCodeReusable".split()
print("Protezione dai tentativi e codice OTP del realm (nessun valore viene cambiato):")
for n in nomi: print("  %s: %s" % (n, json.dumps(d[n]) if n in d else "assente"))
no=[]
if d.get("bruteForceProtected") is not True: no.append("protezione dai tentativi spenta")
if d.get("permanentLockout") is not False: no.append("blocco permanente acceso (o non leggibile)")
f=d.get("failureFactor")
if not isinstance(f,int) or f<4: no.append("soglia dei tentativi (failureFactor) minore di 4")
if d.get("otpPolicyCodeReusable") is not False: no.append("un codice OTP risulta riusabile (o il valore non è leggibile)")
if d.get("otpPolicyType")!="totp": no.append("il tipo di OTP non è totp")
if d.get("otpPolicyDigits") not in (6,7,8): no.append("le cifre del codice non sono tra 6 e 8")
s=d.get("maxSecondaryAuthFailures")
if isinstance(s,int) and s>0: no.append("maxSecondaryAuthFailures è %d: superata quella soglia di codici sbagliati Keycloak disabilita l’utente in modo permanente. Nella console: realm p-gestione, Realm settings, Security defenses, Brute force detection: metti 0 in «Maximum Secondary Authentication Failures», poi Save" % s)
for x in no: print("NO: "+x)
sys.exit(3 if no else 0)'
  case $? in
    0) ;;
    3) muori "il realm non è pronto per il popup (righe NO qui sopra). Non ho cambiato nulla: si sistema dalla console di Keycloak, poi rilancia." ;;
    *) muori "risposta del realm non riconosciuta: non ho cambiato nulla" ;;
  esac
  # Due richieste troppo vicine fanno scattare l'attesa di Keycloak: si aspetta un secondo più della sua finestra, mai meno di 3.
  ATTESA=$(printf '%s' "$j" | python3 -I -c 'import sys,json
v=json.load(sys.stdin).get("quickLoginCheckMilliSeconds")
print(max(3,(v+999)//1000+1) if isinstance(v,int) and v>0 else 3)') || ATTESA=3
  j=$(leggi "/clients?clientId=$CLIENT_PORTALE") || muori "non leggo il client del portale $CLIENT_PORTALE"
  printf '%s' "$j" | python3 -I -c 'import sys,json
x=[c for c in json.load(sys.stdin) if c.get("clientId")==sys.argv[1]]
sys.exit(0 if len(x)==1 and x[0].get("directAccessGrantsEnabled") is False else 1)' "$CLIENT_PORTALE" ||
    muori "il client $CLIENT_PORTALE ha il direct grant acceso (o non si legge): va spento prima (Direct access grants). Non ho cambiato nulla."
  j=""
}

# --- prove con il client del popup ---
chiedi_token() { # codice OTP (vuoto = senza): stampa la risposta di Keycloak
  local base; base=$(base_http) || return 1
  { printf 'header = "Authorization: Basic %s"\n' "$BASIC"
    printf 'data-urlencode = "grant_type=password"\n'
    printf 'data-urlencode = "username=%s"\n' "$(esc_curl "$UTENTE")"
    [ -z "$1" ] || printf 'data-urlencode = "otp=%s"\n' "$1"; } | curl_kc -K - "$base/realms/$REALM/protocol/openid-connect/token"
}
# Prima riga: OK, oppure «token» (è stato dato un token), oppure il codice d'errore. Seconda riga: il refresh token, se c'è.
esame_token() {
  python3 -I -c 'import sys,json,base64,re
try:
    d=json.load(sys.stdin)
    a=d.get("access_token"); r=d.get("refresh_token") or ""
    if not a and not r:
        print(re.sub("[^a-z_]","",str(d.get("error") or "")) or "illeggibile"); sys.exit(0)
    no=""
    try:
        p=a.split(".")[1]; c=json.loads(base64.urlsafe_b64decode(p+"="*(-len(p)%4)))
        ruoli=(c.get("realm_access") or {}).get("roles") or []
        for x in (c.get("resource_access") or {}).values(): ruoli=ruoli+(x.get("roles") or [])
        if c.get("azp")!=sys.argv[1]: no="azp"
        elif not c.get("sub"): no="senza_sub"
        elif ruoli: no="con_ruoli"
        elif d.get("id_token"): no="con_id_token"
        elif not r: no="senza_refresh_token"
    except Exception:
        no="token_illeggibile"
    print("token_"+no if no else "OK"); print(r)
except Exception:
    print("illeggibile")' "$OTP_CLIENT"
}
chiudi_sessione_otp() { # refresh token: logout della sessione appena nata, atteso 204
  local base c
  base=$(base_http) || return 1
  c=$( { printf 'header = "Authorization: Basic %s"\n' "$BASIC"; printf 'data-urlencode = "refresh_token=%s"\n' "$1"; } |
    curl_kc -o /dev/null -w '%{http_code}' -K - "$base/realms/$REALM/protocol/openid-connect/logout")
  [ "$c" = 204 ]
}

prova_vera() {
  local i codice risposta righe esito rt
  echo
  echo "Nome utente con cui entri nel portale (realm $REALM). Non si vede quello che scrivi."
  printf 'Utente del portale: '; IFS= read -rs UTENTE || muori "nessun nome utente"; echo
  [ -n "$UTENTE" ] || muori "nessun nome utente"
  for i in 1 2; do
    echo
    echo "Codice OTP di $REALM, quello del portale, NON dell'amministratore. Usane uno che non hai già usato."
    printf 'Codice: '; IFS= read -rs codice || muori "nessun codice"; echo
    if grep -q -E '^[0-9]{6,8}$' <<<"$codice"; then
      risposta=$(chiedi_token "$codice") || muori "la richiesta di prova non parte"
      codice=""
      righe=$(printf '%s' "$risposta" | esame_token); risposta=""
      esito="${righe%%$'\n'*}"
      rt=""
      case "$righe" in *$'\n'*) rt="${righe#*$'\n'}" ;; esac
      righe=""
      case "$esito" in
        OK)
          chiudi_sessione_otp "$rt" || muori "la sessione di prova non si chiude (atteso 204 dal logout)"
          rt=""
          echo "Prova con il codice: riuscita, sessione di prova chiusa."
          return 0 ;;
        token_*)
          [ -z "$rt" ] || chiudi_sessione_otp "$rt" || true
          muori "il token del client non è quello atteso (${esito#token_})" ;;
        invalid_grant) echo "Codice non accettato." ;;
        *) muori "Keycloak ha risposto: $esito" ;;
      esac
    else
      echo "Un codice ha da 6 a 8 cifre."
    fi
    [ "$i" = 2 ] || sleep "$ATTESA"
  done
  muori "codice non accettato due volte. Esci dal portale e rientra con password e OTP (azzera i tentativi falliti), poi rilancia.
Controlla anche: nome utente giusto; nessuna azione obbligatoria in sospeso sul tuo utente (per esempio il cambio password); codice non già usato; orologio del telefono."
}

# Dopo la prova con il codice (che azzera i tentativi falliti di Keycloak). Lascia un solo errore a carico dell'utente, sotto la soglia minima (4).
prova_negativa() { # id del client: con il solo nome utente non si deve entrare
  local risposta righe esito rt=""
  sleep "$ATTESA"
  risposta=$(chiedi_token "") || muori "la richiesta di prova non parte"
  righe=$(printf '%s' "$risposta" | esame_token); risposta=""
  esito="${righe%%$'\n'*}"
  case "$righe" in *$'\n'*) rt="${righe#*$'\n'}" ;; esac
  righe=""
  case "$esito" in
    invalid_grant) echo "Prova senza codice: rifiutata, come deve." ;;
    OK | token_*)
      TIENI_SPENTO=1
      [ -z "$rt" ] || chiudi_sessione_otp "$rt" || true
      rt=""
      rinnova && accendi_client "$1" false && echo "Client $OTP_CLIENT spento." ||
        echo "ATTENZIONE: non sono riuscito a spegnere il client $OTP_CLIENT: spegnilo subito dalla console (Enabled OFF)."
      muori "GRAVE: senza codice OTP Keycloak ha dato comunque un token" ;;
    *) muori "senza codice mi aspettavo invalid_grant, Keycloak ha risposto: $esito" ;;
  esac
}
# --- Secret e portale ---
valore_secret() { # nome: il valore in base64, vuoto se non c'è
  kc -n "$NS" get secret "$SEC" -o go-template="{{with index .data \"$1\"}}{{.}}{{end}}" </dev/null
}
metti_secret() { # base64 dell'id e del segreto; vuoto = toglie il nome
  local a=null b=null
  [ -z "$1" ] || a="\"$1\""
  [ -z "$2" ] || b="\"$2\""
  printf '{"data":{"%s":%s,"%s":%s}}' "$N_ID" "$a" "$N_SEG" "$b" | kc -n "$NS" patch secret "$SEC" --type merge --patch-file /dev/stdin >/dev/null
}
vivo() { kc -n "$NS" get --raw "/api/v1/namespaces/$NS/services/$PORTALE:http/proxy/$1" </dev/null >/dev/null 2>&1; }
riavvia_portale() {
  local i
  kc -n "$NS" rollout restart "deployment/$PORTALE" </dev/null >/dev/null || return 1
  kc -n "$NS" rollout status "deployment/$PORTALE" --timeout=300s </dev/null >/dev/null || return 1
  for ((i = 0; i < GIRI; i++)); do
    vivo healthz && return 0
    sleep 5
  done
  return 1
}
# Dal pod, con le variabili che il portale ha davvero: senza nome utente Keycloak deve accettare il client e chiedere l'utente.
# Stampa solo il codice d'errore. Non tocca i tentativi di nessuno.
prova_dal_pod() {
  kc -n "$NS" exec "deployment/$PORTALE" -- /nodejs/bin/node -e 'const e=process.env;(async()=>{const i=e.KEYCLOAK_OTP_CLIENT_ID,s=e.KEYCLOAK_OTP_CLIENT_SECRET;if(!i||!s)return console.log("variabili_assenti");const d=await(await fetch(e.KEYCLOAK_ISSUER+"/.well-known/openid-configuration",{signal:AbortSignal.timeout(10000)})).json();const r=await fetch(d.token_endpoint,{method:"POST",signal:AbortSignal.timeout(10000),headers:{Authorization:"Basic "+Buffer.from(encodeURIComponent(i)+":"+encodeURIComponent(s)).toString("base64")},body:new URLSearchParams({grant_type:"password"})});console.log(String((await r.json()).error||"nessuno").replace(/[^a-z_]/g,""))})().catch(()=>console.log("rete"))' </dev/null 2>/dev/null || echo exec
}

# --- cornice delle pagine di accesso ---
# Stampa «CSP|X-Frame-Options» di un file con browserSecurityHeaders (o della risposta del realm sullo standard input).
coppia() {
  python3 -I -c 'import sys,json
h=json.load(sys.stdin).get("browserSecurityHeaders") or {}
print("%s|%s" % (h.get("contentSecurityPolicy") or "", h.get("xFrameOptions") or ""))'
}
# Cosa rimettere: i valori di prima del tema, se non nominano un indirizzo; altrimenti quelli predefiniti di Keycloak.
coppia_voluta() {
  local c=""
  [ ! -s "$TEMA_PRIMA" ] || c=$(coppia < "$TEMA_PRIMA" 2>/dev/null) || c=""
  case "${c%%|*}" in "" | *://*) c="" ;; esac
  case "$c" in *"|") c="" ;; esac
  printf '%s' "${c:-$CSP_PREDEFINITA|SAMEORIGIN}"
}
# Scrive nel realm le due intestazioni (le altre restano) e rilegge. $1 = CSP|X-Frame-Options.
metti_cornice() {
  local j codice
  j=$(leggi "") || return 1
  printf '%s' "$j" | python3 -I -c 'import sys,json
d=json.load(sys.stdin)
h=d.get("browserSecurityHeaders") or {}
h["contentSecurityPolicy"],h["xFrameOptions"]=sys.argv[1],sys.argv[2]
json.dump({"realm":"p-gestione","browserSecurityHeaders":h},sys.stdout)' "${1%|*}" "${1##*|}" > "$DIR/corpo.json" || return 1
  codice=$(scrivi PUT "" "$DIR/corpo.json")
  rm -f "$DIR/corpo.json"
  [ "$codice" = 204 ] || { echo "Keycloak ha risposto HTTP $codice alla modifica del realm"; return 1; }
  j=$(leggi "") || return 1
  [ "$(printf '%s' "$j" | coppia)" = "$1" ]
}
ripristina_cornice() {
  local c
  c=$(coppia < "$INTEST_PRIMA") || return 1
  rinnova && metti_cornice "$c"
}
# Rimette le intestazioni di un attimo prima, solo se la modifica c'è stata davvero (se non si leggono, le rimette comunque).
sistema_cornice() {
  local j ora
  if [ "$CORNICE" = 1 ] && rinnova && j=$(leggi "") && ora=$(printf '%s' "$j" | coppia) && [ "$ora" = "$CORNICE_PRIMA" ]; then CORNICE=0; fi
  if [ "$CORNICE" = 0 ]; then echo "Intestazioni del realm $REALM: non sono state toccate."
  elif rinnova && metti_cornice "$CORNICE_PRIMA"; then echo "Intestazioni del realm $REALM rimesse com'erano."
  else echo "ATTENZIONE: non sono riuscito a rimettere le intestazioni del realm $REALM (i valori di prima sono in $INTEST_PRIMA)."; fi
  CORNICE=0
}
cornice_fallita() { # motivo: il popup funziona già, quindi non si annulla
  FINITO=1
  echo
  sistema_cornice
  echo "ESITO: PARZIALE ($1). Il popup OTP funziona; resta solo il permesso di cornice sulle pagine di accesso. Incolla tutto, poi rilancia:  bash $0"
  exit 3
}
togli_cornice() {
  local j ora voluta
  rinnova || cornice_fallita "accesso di amministratore non riuscito"
  j=$(leggi "") || cornice_fallita "non leggo il realm"
  ora=$(printf '%s' "$j" | coppia) || cornice_fallita "intestazioni del realm non riconosciute"
  voluta=$(coppia_voluta)
  if [ "$ora" = "$voluta" ]; then echo "Permesso di cornice: già tolto."; return 0; fi
  prova_login || cornice_fallita "non riesco a provare le pagine di accesso"
  ROTTI_PRIMA="$LOGIN_ROTTI"; INTEST_ALTRI_PRIMA="$INTESTAZIONI"
  if [ ! -s "$INTEST_PRIMA" ]; then
    printf '%s' "$j" | python3 -I -c 'import sys,json
h=json.load(sys.stdin).get("browserSecurityHeaders") or {}
json.dump({"browserSecurityHeaders":{k:h.get(k) or "" for k in ("contentSecurityPolicy","xFrameOptions")}},sys.stdout)' > "$INTEST_PRIMA" && chmod 600 "$INTEST_PRIMA" ||
      { rm -f "$INTEST_PRIMA"; cornice_fallita "non salvo le intestazioni di prima"; }
    echo "Intestazioni di prima salvate in $INTEST_PRIMA"
  fi
  rinnova || cornice_fallita "accesso di amministratore non riuscito"
  CORNICE_PRIMA="$ora"
  CORNICE=1
  metti_cornice "$voluta" || cornice_fallita "il realm non ha preso le intestazioni"
  confronta_realm "$ROTTI_PRIMA" "$INTEST_ALTRI_PRIMA" || cornice_fallita "controllo delle pagine di accesso non superato"
  grep -q -x -F -- "$REALM|$voluta" <<<"$INTESTAZIONI" || cornice_fallita "il realm $REALM non manda le intestazioni attese"
  CORNICE=0
  echo "Permesso di cornice tolto dal realm $REALM."
}

# --- uscita e ripristino ---
elimina_creati() { # ciò che ha creato questa esecuzione: prima il client, poi il flusso. Falso = qualcosa è rimasto.
  local cid fid resta=0
  if [ "$CREATO_CLIENT" = 1 ]; then
    if rinnova && cid=$(id_client "$OTP_CLIENT"); then
      [ -z "$cid" ] || [ "$(scrivi DELETE "/clients/$cid")" = 204 ] || resta=1
    else resta=1; fi
  fi
  if [ "$CREATO_FLUSSO" = 1 ] && [ "$resta" = 0 ]; then
    if rinnova && fid=$(id_flusso); then
      [ -z "$fid" ] || [ "$(scrivi DELETE "/authentication/flows/$fid")" = 204 ] || resta=1
    else resta=1; fi
  fi
  return $resta
}
annulla() {
  local ko=0 cid
  echo
  echo "Rimetto le cose com'erano."
  if [ "$SEGRETI_CAMBIATI" = 1 ]; then
    if metti_secret "$VECCHIO_ID" "$VECCHIO_SEG" && riavvia_portale; then echo "Secret $SEC com'era prima; portale riavviato."
    else ko=1; echo "ATTENZIONE: Secret o portale NON ripristinati. Controlla con:  k3s kubectl -n $NS get deployment $PORTALE"; fi
  fi
  if [ "$CREATO_CLIENT" = 1 ] || [ "$CREATO_FLUSSO" = 1 ]; then
    if elimina_creati; then echo "Tolti client e flusso creati da questa esecuzione."
    else ko=1; echo "ATTENZIONE: client $OTP_CLIENT o flusso $FLUSSO non eliminati."; fi
  fi
  if [ "$RIACCESO" = 1 ] && [ "$TIENI_SPENTO" = 0 ]; then
    if rinnova && cid=$(id_client "$OTP_CLIENT") && [ -n "$cid" ] && accendi_client "$cid" false; then echo "Client $OTP_CLIENT spento: il popup non è in uso."
    else ko=1; echo "ATTENZIONE: il client $OTP_CLIENT è rimasto acceso."; fi
  fi
  [ "$ko" = 0 ] || echo "Ripristino NON completo: incolla tutto e poi lancia  bash $0 ritorna"
}
fine() {
  local r=$?
  trap - EXIT
  trap '' INT TERM HUP PIPE # il ripristino non si interrompe a metà
  exec 1>&3 2>&3
  if [ "$CORNICE" = 1 ]; then
    FINITO=1
    echo
    echo "Interrotto durante l'ultimo passo."
    sistema_cornice
    echo "ESITO: PARZIALE. Il popup OTP funziona. Rilancia:  bash $0"
    r=3
  elif [ "$FINITO" = 0 ] && [ "$CREATO_FLUSSO$CREATO_CLIENT$RIACCESO$SEGRETI_CAMBIATI" != 0000 ]; then
    annulla
    [ "$r" != 0 ] || r=1
  fi
  chiudi_admin
  [ "$AVVIATO" = 0 ] || echo "Se cade la connessione, rientra sul VPS da root e lancia:  bash $0 verifica"
  rm -f "$DIR/corpo.json" "$DIR/intestazioni.tmp" 2>/dev/null
  UTENTE=""; SEGRETO=""; BASIC=""; VECCHIO_ID=""; VECCHIO_SEG=""
  exit "$r"
}

prepara() {
  [ "$(id -u)" = 0 ] || muori "lancialo da una sessione già aperta come root (#208)"
  local x
  for x in k3s curl python3 base64; do command -v "$x" >/dev/null 2>&1 || muori "manca il programma $x"; done
  mkdir -p "$DIR" && chmod 700 "$DIR" || muori "non riesco a creare $DIR"
  grep -q -E '^[a-z_][a-z0-9_]*$' <<<"$DB" || muori "nome del database non valido"
}
# Una sola operazione alla volta, come gli script del rilascio. Il blocco si libera da solo quando lo script finisce, anche se interrotto.
blocca() {
  command -v flock >/dev/null 2>&1 || muori "manca il programma flock: non ho cambiato nulla"
  mkdir -p "${BLOCCO_FILE%/*}" && exec 9>>"$BLOCCO_FILE" || muori "non apro il file di blocco $BLOCCO_FILE: non ho cambiato nulla"
  flock -n 9 || muori "un'altra operazione è in corso (rilascio, ritorno, chiavi o popup). Aspetta che finisca. Non ho cambiato nulla."
}
versione_portale() {
  local i
  i=$(kc -n "$NS" get deployment "$PORTALE" -o jsonpath='{.spec.template.spec.containers[0].image}' </dev/null) || return 1
  i="${i##*/}"
  [[ "$i" =~ ^fatturazione-core:([0-9]+\.[0-9]+\.[0-9]+)$ ]] || return 1
  printf '%s' "${BASH_REMATCH[1]}"
}
minore() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | sed -n 1p)" = "$1" ]; }

cmd_installa() {
  echo "== installa: popup OTP del portale (realm $REALM)."
  prepara
  blocca
  AVVIATO=1
  local v fid cid diff righe R="" nuovo_id nuovo_seg
  # 1. controlli, nulla cambia
  [ "$(http_realm master)" = 200 ] || muori "Keycloak non risponde sull'indirizzo interno: non tocco nulla"
  [ "$(http_realm "$REALM")" = 200 ] || muori "il realm $REALM non risponde: non tocco nulla"
  v=$(versione_portale) || muori "non leggo la versione del portale (Deployment $PORTALE): non tocco nulla"
  ! minore "$v" "$MINIMA_PORTALE" || muori "in funzione c'è il portale $v: il popup c'è dalla $MINIMA_PORTALE. Prima il rilascio. Non ho toccato nulla."
  vivo healthz || muori "il portale non risponde (/healthz): non tocco nulla"
  # 2 e 3. accesso e lettura del realm
  accedi || muori "senza l'accesso di amministratore non si fa nulla"
  rinnova || muori "accesso di amministratore non riuscito"
  controlla_realm
  # Ciò che c'è già si riusa solo se è identico a quello atteso.
  fid=$(id_flusso) || muori "non leggo i flussi del realm"
  cid=$(id_client "$OTP_CLIENT") || muori "non leggo i client del realm"
  if [ -n "$fid" ]; then
    diff=$(differenze_flusso)
    [ -z "$diff" ] || muori "il flusso $FLUSSO esiste già ma è diverso, non lo correggo:
$diff
Per ripartire da zero:  bash $0 ritorna  poi rilancia."
  fi
  if [ -n "$cid" ]; then
    diff=$(differenze_client "$cid" "$fid")
    [ -z "$diff" ] || muori "il client $OTP_CLIENT esiste già ma è diverso, non lo correggo:
$diff
Per ripartire da zero:  bash $0 ritorna  poi rilancia."
  fi
  # 4. conferma
  echo
  echo "Cosa succede:"
  if [ -n "$fid" ]; then echo "  - il flusso $FLUSSO c'è già: lo riuso"; else echo "  - creo il flusso $FLUSSO (nome utente e codice OTP, senza password)"; fi
  if [ -n "$cid" ]; then echo "  - il client $OTP_CLIENT c'è già: lo riuso (il suo segreto non cambia)"; else echo "  - creo il client riservato $OTP_CLIENT"; fi
  echo "  - scrivo $N_ID e $N_SEG nel Secret $SEC; il portale si ferma per circa un minuto"
  echo "  - tolgo il permesso di incorniciare le pagine di accesso di $REALM. Keycloak NON si riavvia."
  echo "  - se cade la connessione: rientra sul VPS da root e lancia  bash $0 verifica"
  printf 'Per procedere scrivi ATTIVA: '; IFS= read -r R
  [ "$R" = ATTIVA ] || muori "annullato, non ho toccato nulla"
  # 5. flusso
  rinnova || muori "accesso di amministratore non riuscito"
  if [ -z "$fid" ]; then
    crea_flusso
    fid=$(id_flusso) && [ -n "$fid" ] || muori "il flusso $FLUSSO non risulta creato"
    diff=$(differenze_flusso)
    [ -z "$diff" ] || muori "il flusso creato non è quello atteso:
$diff"
    echo "Flusso $FLUSSO: creato e riletto."
  fi
  # 6. client
  rinnova || muori "accesso di amministratore non riuscito"
  if [ -z "$cid" ]; then
    crea_client "$fid"
    cid=$(id_client "$OTP_CLIENT") && [ -n "$cid" ] || muori "il client $OTP_CLIENT non risulta creato"
    [ "$(stato_client "$cid")" = false ] || muori "il client appena creato non risulta spento"
    diff=$(differenze_client "$cid" "$fid")
    case "$diff" in *scope*) correggi_scope "$cid"; diff=$(differenze_client "$cid" "$fid") ;; esac
    [ -z "$diff" ] || muori "il client creato non è quello atteso:
$diff"
  fi
  if [ "$(stato_client "$cid")" != true ]; then
    [ "$CREATO_CLIENT" = 1 ] || RIACCESO=1
    accendi_client "$cid" true || muori "il client $OTP_CLIENT non si accende"
  elif [ "$CREATO_CLIENT" = 0 ]; then
    # Acceso ma senza le voci nel Secret: un lancio precedente è finito male e il popup non è in uso. Se qui ci si ferma, si spegne.
    VECCHIO_ID=$(valore_secret "$N_ID") || muori "non leggo il Secret $SEC"
    VECCHIO_SEG=$(valore_secret "$N_SEG") || muori "non leggo il Secret $SEC"
    [ -n "$VECCHIO_ID" ] && [ -n "$VECCHIO_SEG" ] || RIACCESO=1
  fi
  echo "Client $OTP_CLIENT: controllato e acceso."
  righe=$(leggi "/clients/$cid/client-secret") || muori "non leggo il segreto del client"
  SEGRETO=$(printf '%s' "$righe" | python3 -I -c 'import sys,json
v=json.load(sys.stdin).get("value") or ""
assert v and all(32<ord(c)<127 and c not in "\\\"" for c in v)
print(v)' 2>/dev/null) || muori "segreto del client assente o non riconosciuto"
  righe=""
  BASIC=$(printf '%s:%s' "$OTP_CLIENT" "$SEGRETO" | base64 | tr -d '\n')
  # 7 e 8. prima la prova con il codice giusto, poi quella senza codice: servono tutte e due
  prova_vera
  prova_negativa "$cid"
  UTENTE=""
  # 9. Secret
  nuovo_id=$(printf '%s' "$OTP_CLIENT" | base64 | tr -d '\n')
  nuovo_seg=$(printf '%s' "$SEGRETO" | base64 | tr -d '\n')
  SEGRETO=""; BASIC=""
  VECCHIO_ID=$(valore_secret "$N_ID") || muori "non leggo il Secret $SEC"
  VECCHIO_SEG=$(valore_secret "$N_SEG") || muori "non leggo il Secret $SEC"
  local uguali=0
  [ "$VECCHIO_ID" != "$nuovo_id" ] || [ "$VECCHIO_SEG" != "$nuovo_seg" ] || uguali=1
  if [ "$uguali" = 0 ]; then
    { [ -z "$VECCHIO_ID" ] || echo "$N_ID"; [ -z "$VECCHIO_SEG" ] || echo "$N_SEG"; } > "$DIR/nomi-gia-presenti"
    SEGRETI_CAMBIATI=1
    metti_secret "$nuovo_id" "$nuovo_seg" || muori "il Secret $SEC non accetta le due voci"
    [ "$(valore_secret "$N_ID")" = "$nuovo_id" ] && [ "$(valore_secret "$N_SEG")" = "$nuovo_seg" ] || muori "le due voci non risultano scritte nel Secret"
    echo "Secret $SEC: scritte $N_ID e $N_SEG."
  fi
  nuovo_id=""; nuovo_seg=""
  # 10 e 11. riavvio e prova dal pod
  if [ "$uguali" = 1 ] && [ "$(prova_dal_pod)" = invalid_request ]; then
    echo "Il portale ha già le credenziali giuste: nessun riavvio."
  else
    echo "Riavvio del portale in corso..."
    riavvia_portale || muori "il portale non riparte"
    righe=$(prova_dal_pod)
    [ "$righe" = invalid_request ] || muori "dal pod del portale il client non funziona (risposta: $(tr -cd 'a-z_' <<<"$righe"), attesa: invalid_request)"
    echo "Prova dal pod del portale: il client è accettato."
  fi
  vivo readyz || echo "ATTENZIONE: il portale risponde ma la numerazione è ferma (/readyz). Il popup funziona lo stesso."
  # 12. cornice, per ultima
  FINITO=1
  togli_cornice
  echo
  echo "ESITO: OK popup OTP attivo. Prova nel portale: esci, rientra, e dopo 5 minuti il codice si chiede in un popup."
  echo "Per tornare indietro:  bash $0 ritorna"
}

cmd_ritorna() {
  echo "== ritorna: toglie il popup OTP (due voci del Secret, client, flusso) e rimette le intestazioni di prima. Il tema non si tocca."
  prepara
  blocca
  AVVIATO=1
  local R="" cid fid a b rotti intest
  printf 'Per tornare indietro scrivi RITORNA: '; IFS= read -r R
  [ "$R" = RITORNA ] || muori "annullato, non ho toccato nulla"
  accedi || muori "senza l'accesso di amministratore non tocco nulla"
  FINITO=1 # da qui si va avanti: rilanciare completa ciò che manca
  a=$(valore_secret "$N_ID") || muori "non leggo il Secret $SEC: non ho toccato nulla"
  b=$(valore_secret "$N_SEG") || muori "non leggo il Secret $SEC: non ho toccato nulla"
  if [ -n "$a$b" ]; then
    a=""; b=""
    metti_secret "" "" || muori "non tolgo le due voci dal Secret. Rilancia 'ritorna'."
    echo "Riavvio del portale in corso..."
    riavvia_portale || muori "voci tolte dal Secret ma il portale non risulta ripartito: controlla i log del pod, poi rilancia 'ritorna'"
    echo "Voci tolte dal Secret e portale riavviato: il popup chiede l'accesso completo."
  else
    echo "Nel Secret le due voci non ci sono già."
    # Un 'ritorna' interrotto tra la modifica del Secret e il riavvio lascia il pod con le voci di prima.
    if [ "$(prova_dal_pod)" != variabili_assenti ]; then
      echo "Il portale in funzione non risulta senza le due voci: riavvio in corso..."
      riavvia_portale || muori "il portale non risulta ripartito: controlla i log del pod, poi rilancia 'ritorna'"
      [ "$(prova_dal_pod)" = variabili_assenti ] || muori "dal pod del portale le due voci non risultano assenti. Rilancia 'ritorna'."
      echo "Portale riavviato: il popup chiede l'accesso completo."
    fi
  fi
  rinnova || muori "accesso di amministratore non riuscito. Rilancia 'ritorna'."
  cid=$(id_client "$OTP_CLIENT") || muori "non leggo i client del realm. Rilancia 'ritorna'."
  [ -z "$cid" ] || [ "$(scrivi DELETE "/clients/$cid")" = 204 ] || muori "il client $OTP_CLIENT non si elimina. Rilancia 'ritorna'."
  [ -z "$cid" ] || echo "Client $OTP_CLIENT eliminato."
  fid=$(id_flusso) || muori "non leggo i flussi del realm. Rilancia 'ritorna'."
  [ -z "$fid" ] || [ "$(scrivi DELETE "/authentication/flows/$fid")" = 204 ] || muori "il flusso $FLUSSO non si elimina. Rilancia 'ritorna'."
  [ -z "$fid" ] || echo "Flusso $FLUSSO eliminato."
  if [ -s "$INTEST_PRIMA" ]; then
    prova_login || muori "non riesco a provare le pagine di accesso. Rilancia 'ritorna'."
    rotti="$LOGIN_ROTTI"; intest="$INTESTAZIONI"
    ripristina_cornice || muori "non rimetto le intestazioni del realm (valori in $INTEST_PRIMA). Rilancia 'ritorna'."
    mv "$INTEST_PRIMA" "$INTEST_PRIMA.usato-$(date +%Y%m%d-%H%M%S)"
    echo "Intestazioni del realm $REALM rimesse com'erano."
    confronta_realm "$rotti" "$intest" || muori "controlla gli accessi segnati sopra"
  else
    echo "Le intestazioni del realm non risultano cambiate da questo script: le lascio."
  fi
  echo "ESITO: OK popup OTP tolto."
}

cmd_verifica() {
  echo "== verifica: non modifica nulla."
  prepara
  local v a b fid cid diff j ko=0
  v=$(versione_portale) || muori "non leggo la versione del portale"
  echo "Portale in funzione: $v"
  a=$(valore_secret "$N_ID") || muori "non leggo il Secret $SEC"
  b=$(valore_secret "$N_SEG") || muori "non leggo il Secret $SEC"
  if [ -n "$a" ] && [ -n "$b" ]; then
    echo "Secret $SEC: le due voci ci sono"
    j=$(prova_dal_pod)
    echo "Dal pod del portale: $(tr -cd 'a-z_' <<<"$j") (atteso invalid_request)"
    [ "$j" = invalid_request ] || ko=1
  else
    echo "Secret $SEC: le due voci NON ci sono"; ko=1
  fi
  a=""; b=""
  accedi || muori "senza l'accesso di amministratore non leggo flusso e client"
  fid=$(id_flusso) || muori "non leggo i flussi del realm"
  cid=$(id_client "$OTP_CLIENT") || muori "non leggo i client del realm"
  if [ -z "$fid" ]; then echo "Flusso $FLUSSO: assente"; ko=1
  else diff=$(differenze_flusso); echo "Flusso $FLUSSO: ${diff:-conforme}"; [ -z "$diff" ] || ko=1; fi
  if [ -z "$cid" ]; then echo "Client $OTP_CLIENT: assente"; ko=1
  else
    diff=$(differenze_client "$cid" "$fid"); echo "Client $OTP_CLIENT: ${diff:-conforme}"; [ -z "$diff" ] || ko=1
    [ "$(stato_client "$cid")" = true ] || { echo "Client $OTP_CLIENT: SPENTO"; ko=1; }
  fi
  j=$(leggi "") || muori "non leggo il realm"
  j=$(printf '%s' "$j" | coppia)
  echo "Intestazioni di $REALM: CSP [${j%|*}], X-Frame-Options [${j##*|}]"
  [ "$ko" = 0 ] || muori "qualcosa non è a posto (vedi sopra)"
  echo "ESITO: OK"
}

exec 3>&1 # lo schermo: un segnale può arrivare mentre un comando ha l'uscita buttata via, e il messaggio si perderebbe
trap fine EXIT
trap 'exit 130' INT TERM
trap '' HUP PIPE
case "${1:-installa}" in
  installa) cmd_installa ;;
  ritorna) cmd_ritorna ;;
  verifica) cmd_verifica ;;
  *) echo "uso: bash $0 [installa | ritorna | verifica]"; exit 1 ;;
esac

#!/usr/bin/env bash
# Aggiornamento guidato di Keycloak da 26.0 a 26.8.4 (#175; passo E di docs/sicurezza/vps-2026-12-19.md). Lo lancia ELIA sul VPS, con un terminale (serve per sudo).
#
# Dal Mac (copia, poi un sottocomando alla volta):
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/keycloak-aggiorna.sh vps-se:keycloak-aggiorna.sh
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'bash ~/keycloak-aggiorna.sh controlla'
#
# Sottocomandi: controlla (non cambia nulla nel cluster) | aggiorna | permessi | verifica | ritorna | segui | pulisci
#
# aggiorna e ritorna girano come UN SOLO processo root dentro tmux (se manca, dentro un'unità di systemd-run): se cade ssh continuano da soli.
# Regole: cluster solo con `sudo k3s kubectl` (#172). Mai segreti, email o nomi utente a schermo. La password dell'amministratore passa solo dallo standard input
# di curl (mai tra i parametri di un comando, mai in un file). Stato, manifest e dump stanno in ~/keycloak-aggiorna (cartella 700, file 600): il manifest e il dump
# sono segreti (possono contenere password, hash e codici OTP), non incollarli e non copiarli nel repo.
set -uo pipefail
set +x
umask 077

NS=platform
DEP=keycloak
CT=keycloak
PG=deploy/postgres
DB="${KC_AGG_DB:-keycloak}"
VERSIONE=26.8.4
NUOVA="quay.io/keycloak/keycloak:$VERSIONE"
DOMINIO=auth.gazzolaelia.it
DIR="$HOME/keycloak-aggiorna"
STATO="$DIR/stato"
KCADM_SCOPE=kc-admin-api
RE_POD='^pod/keycloak-[a-z0-9]+-[a-z0-9]{5}$'
GIRI="${KC_AGG_GIRI:-420}" # attese di 5 secondi: 420 = 35 minuti (la migrazione di Keycloak ha un tempo massimo di 30)
SESSIONE=keycloak-aggiorna
TMUX_BIN="${KC_AGG_TMUX:-tmux}"
SDRUN_BIN="${KC_AGG_SDRUN:-systemd-run}"
# Programmi noti che usano le API di amministrazione (output di Elia, 2026-12-22). Lo script cerca anche quelli non in elenco.
ATTESI="arch/arch-client-portal heyciar/claude-agent heyciar/heyciar-servizio hotspot/hotspot-backend hotspot-staging/hotspot-backend logs/onboard-cli"

RIACCENDI=0 # 1 = Keycloak fermato da noi e la versione nuova non è ancora partita: in uscita si riaccende la vecchia
LOCK=""
PARZIALE=""  # dump incompleto da cancellare in uscita
PROVA_DB=""  # database temporaneo della prova di ripristino da eliminare in uscita
TEE_PID=""

muori() { echo; echo "STOP: $*"; exit 1; }
kc() { sudo k3s kubectl "$@"; }
# Se si gira come root per conto di Elia, i file tornano suoi.
mio() { [ -z "${KC_AGG_UTENTE:-}" ] || chown -R "$KC_AGG_UTENTE" "$DIR" 2>/dev/null || true; }

# --- stato (solo nomi, percorsi e immagini: nessun segreto). Mai `source`: si legge riga per riga. ---
stato_leggi() { [ -f "$STATO" ] && sed -n "s|^$1=||p" "$STATO" | tail -1; return 0; }
stato_scrivi() { # chiave valore
  local t="$STATO.tmp"
  { [ -f "$STATO" ] && grep -v "^$1=" "$STATO"; printf '%s=%s\n' "$1" "$2"; } > "$t"
  mv "$t" "$STATO" && chmod 600 "$STATO" || muori "non riesco a scrivere lo stato in $STATO"
  mio
}

# --- database ---
sql() { # database, query (nessun segreto nella query)
  kc -n "$NS" exec "$PG" -- sh -c 'psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "$1" -tA -F "|" -c "$2"' sh "$1" "$2" </dev/null
}
elenco_db() { sql postgres "select datname from pg_database where not datistemplate"; }
elenco_realm() { sql "$1" "select name from realm order by name"; }
ha_realm_arch() { local r; r=$(elenco_realm "$1") || return 1; grep -q -x arch <<<"$r"; }
solo_in() { # righe (realm) di $1 che non ci sono in $2: nome intero, non una parte (hotspot non è hotspot-staging)
  local r
  while IFS= read -r r; do
    [ -z "$r" ] || grep -q -x -F -- "$r" <<<"$2" || printf '%s\n' "$r"
  done <<<"$1"
}
rinomina_db() { sql postgres "ALTER DATABASE \"$1\" RENAME TO \"$2\""; }

# Proprietario, codifica, ordinamento e permessi del database: servono per ricrearlo uguale. Se c'è qualcosa che non so ricreare, mi fermo.
leggi_proprieta() {
  local riga loc imp
  riga=$(sql postgres "select pg_get_userbyid(datdba), pg_encoding_to_char(encoding), datcollate, datctype, coalesce(to_jsonb(d)->>'datlocprovider', 'c'), (select count(*) from pg_db_role_setting s where s.setdatabase = d.oid) from pg_database d where datname = '$DB'") || muori "non leggo le proprietà del database"
  IFS='|' read -r DBOWNER ENCODING COLLATE CTYPE loc imp <<<"$riga"
  ACL=$(sql postgres "select coalesce(string_agg((case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || ':' || (case when a.is_grantable then 'g' else '-' end), ','), '') from pg_database d, aclexplode(d.datacl) a where d.datname = '$DB'") || muori "non leggo i permessi del database"
  [ "$loc" = c ] || muori "il database usa un ordinamento (ICU o builtin) che lo script non sa ricreare: non aggiorno"
  [ "$imp" = 0 ] || muori "il database ha impostazioni proprie (pg_db_role_setting) che lo script non sa ricreare: non aggiorno"
  proprieta_valide || muori "proprietario, codifica, ordinamento o permessi del database in una forma che non so ricreare: non aggiorno"
}
proprieta_valide() {
  grep -q -E '^[A-Za-z_][A-Za-z0-9_-]*$' <<<"$DBOWNER" && grep -q -E '^[A-Z0-9_]+$' <<<"$ENCODING" &&
    grep -q -E '^[A-Za-z0-9_.@-]+$' <<<"$COLLATE" && grep -q -E '^[A-Za-z0-9_.@-]+$' <<<"$CTYPE" &&
    { [ -z "$ACL" ] || grep -q -E '^((PUBLIC|[A-Za-z_][A-Za-z0-9_-]*):(CONNECT|CREATE|TEMPORARY):[g-](,|$))+$' <<<"$ACL"; }
}
crea_db() { # nome: database vuoto con le stesse proprietà
  local nome="$1" v g p o opz
  sql postgres "CREATE DATABASE \"$nome\" OWNER \"$DBOWNER\" TEMPLATE template0 ENCODING '$ENCODING' LC_COLLATE '$COLLATE' LC_CTYPE '$CTYPE'" >/dev/null || return 1
  [ -n "$ACL" ] || return 0
  sql postgres "REVOKE ALL ON DATABASE \"$nome\" FROM PUBLIC" >/dev/null || return 1
  for v in $(tr ',' ' ' <<<"$ACL"); do
    IFS=: read -r g p o <<<"$v"
    [ "$g" = PUBLIC ] || g="\"$g\""
    opz=""; [ "$o" != g ] || opz=" WITH GRANT OPTION"
    sql postgres "GRANT $p ON DATABASE \"$nome\" TO $g$opz" >/dev/null || return 1
  done
}
ripristina_in() { # database, ruolo, file del dump
  kc -n "$NS" exec -i "$PG" -- sh -c 'pg_restore -U "${POSTGRES_USER:-postgres}" -d "$1" --no-owner --role="$2" --single-transaction' sh "$1" "$2" < "$3"
}
conta_db() { sql "$1" "select (select count(*) from pg_tables where schemaname = 'public'), (select count(*) from realm), (select count(*) from user_entity), (select count(*) from client)"; }
butta_prova() { # elimina SOLO il database temporaneo creato da questo lancio
  [ -n "$PROVA_DB" ] || return 0
  if grep -q -E "^${DB}_prova_[0-9]{14}_[0-9]+$" <<<"$PROVA_DB"; then
    sql postgres "DROP DATABASE IF EXISTS \"$PROVA_DB\"" >/dev/null || echo "ATTENZIONE: non ho eliminato il database temporaneo $PROVA_DB (lo toglie 'pulisci')"
  fi
  PROVA_DB=""
}
prova_ripristino() { # ruolo, dump: ripristina in un database temporaneo e confronta i conteggi con l'originale
  local prima dopo
  prima=$(conta_db "$DB") || return 1
  PROVA_DB="${DB}_prova_$(date +%Y%m%d%H%M%S)_$$"
  crea_db "$PROVA_DB" || return 1
  ripristina_in "$PROVA_DB" "$1" "$2" || return 1
  dopo=$(conta_db "$PROVA_DB") || return 1
  echo "  originale (tabelle|realm|utenti|client): $prima"
  echo "  ripristinato:                            $dopo"
  [ "$prima" = "$dopo" ] || return 1
  butta_prova
}

# Programmi (service account) con ruoli di amministrazione, diretti, da gruppo o compositi, più quelli noti. Righe: realm|client|scope(si/no)|ruoli/elenco
query_clienti() {
  local lista="" x
  for x in $ATTESI; do lista="$lista${lista:+,}'$x'"; done
  cat <<SQL
WITH RECURSIVE diretti AS (
 SELECT user_id, role_id FROM user_role_mapping
 UNION SELECT m.user_id, g.role_id FROM user_group_membership m JOIN group_role_mapping g ON g.group_id = m.group_id
), ruoli(user_id, role_id) AS (
 SELECT user_id, role_id FROM diretti
 UNION SELECT r.user_id, c.child_role FROM ruoli r JOIN composite_role c ON c.composite = r.role_id
), admin AS (
 SELECT DISTINCT u.service_account_client_link AS cid FROM user_entity u
 JOIN ruoli x ON x.user_id = u.id JOIN keycloak_role k ON k.id = x.role_id JOIN realm r ON r.id = u.realm_id LEFT JOIN client rc ON rc.id = k.client
 WHERE u.service_account_client_link IS NOT NULL AND (rc.client_id = 'realm-management'
   OR (r.name = 'master' AND (rc.client_id LIKE '%-realm' OR (NOT k.client_role AND k.name IN ('admin','create-realm')))))
)
SELECT r.name, c.client_id,
 CASE WHEN EXISTS (SELECT 1 FROM client_scope_client l JOIN client_scope s ON s.id = l.scope_id WHERE l.client_id = c.id AND s.name = '$KCADM_SCOPE' AND l.default_scope) THEN 'si' ELSE 'no' END,
 CASE WHEN c.id IN (SELECT cid FROM admin) THEN 'ruoli' ELSE 'elenco' END
FROM client c JOIN realm r ON r.id = c.realm_id
WHERE c.id IN (SELECT cid FROM admin) OR (r.name || '/' || c.client_id) IN ($lista)
ORDER BY 1, 2
SQL
}
elenco_clienti() { sql "$DB" "$(query_clienti)"; }
filtra_clienti() { # $1 = noti | altri, $2 = righe
  local realm client resto e
  while IFS='|' read -r realm client resto; do
    [ -n "$realm" ] || continue
    e=altri; case " $ATTESI " in *" $realm/$client "*) e=noti ;; esac
    [ "$e" != "$1" ] || printf '%s|%s|%s\n' "$realm" "$client" "$resto"
  done <<<"$2"
}
mancanti() { # $1 = righe: programmi in elenco che non esistono
  local x
  for x in $ATTESI; do grep -q "^${x%%/*}|${x#*/}|" <<<"$1" || printf '%s ' "$x"; done
}
mostra_clienti() { # $1 = righe
  local realm client scope origine noti altri m
  noti=$(filtra_clienti noti "$1"); altri=$(filtra_clienti altri "$1"); m=$(mancanti "$1")
  echo "Programmi in elenco (realm / client: scope $KCADM_SCOPE assegnato):"
  while IFS='|' read -r realm client scope origine; do
    [ -z "$realm" ] || echo "  $realm / $client: $scope$([ "$origine" = elenco ] && echo ' (senza ruoli trovati)')"
  done <<<"$noti"
  if [ -n "$altri" ]; then
    echo "Altri programmi trovati, NON in elenco:"
    while IFS='|' read -r realm client scope origine; do echo "  $realm / $client: $scope"; done <<<"$altri"
  fi
  [ -z "$m" ] || echo "ATTENZIONE: programmi in elenco che NON esistono: $m"
}

# --- cluster ---
immagine_attuale() { kc -n "$NS" get deploy "$DEP" -o jsonpath="{.spec.template.spec.containers[?(@.name==\"$CT\")].image}" </dev/null; }
pod_keycloak() { local p; p=$(kc -n "$NS" get pods -o name </dev/null) || return 1; grep -E "$RE_POD" <<<"$p" | head -1; return 0; }
digest_attuale() { # immagine esatta che sta girando: repository@sha256:...
  local p id
  p=$(pod_keycloak) || return 1
  [ -n "$p" ] || return 1
  id=$(kc -n "$NS" get "$p" -o jsonpath="{.status.containerStatuses[?(@.name==\"$CT\")].imageID}" </dev/null) || return 1
  id="${id#docker-pullable://}"
  grep -q -E '^quay\.io/keycloak/keycloak@sha256:[0-9a-f]{64}$' <<<"$id" || return 1
  printf '%s' "$id"
}
aspetta_fermo() {
  local i p
  for i in $(seq 1 60); do
    if p=$(kc -n "$NS" get pods -o name </dev/null) && ! grep -q -E "$RE_POD" <<<"$p"; then return 0; fi
    sleep 3
  done
  return 1
}
base_http() {
  local ip porta
  ip=$(kc -n "$NS" get svc "$DEP" -o jsonpath='{.spec.clusterIP}' </dev/null) || return 1
  porta=$(kc -n "$NS" get svc "$DEP" -o jsonpath='{.spec.ports[0].port}' </dev/null) || return 1
  [ -n "$ip" ] && [ "$ip" != None ] && [ -n "$porta" ] || return 1
  printf 'http://%s:%s' "$ip" "$porta"
}
# curl verso Keycloak dall'interno del VPS (indirizzo del Service), con le intestazioni che metterebbe Traefik. -q per primo: niente file di configurazione di curl.
curl_kc() { curl -q --noproxy '*' -s --max-time 20 -H "Host: $DOMINIO" -H "X-Forwarded-Host: $DOMINIO" -H 'X-Forwarded-Proto: https' "$@"; }
http_realm() { # codice HTTP della pagina di scoperta di un realm
  local b; b=$(base_http) || { echo 000; return 0; }
  curl_kc -o /dev/null -w '%{http_code}' "$b/realms/$1/.well-known/openid-configuration" </dev/null || true
}
# Chiede davvero la pagina di login di ogni realm attivo e un foglio di stile del suo tema. Riempie LOGIN_ROTTI e LOGIN_NON_PROVATI (realm) e LOGIN_MOTIVI (realm:motivo), separati da virgola.
prova_login() {
  local righe base realm tema attivo enc pagina codice motivo chiave css re c
  LOGIN_ROTTI=""; LOGIN_NON_PROVATI=""; LOGIN_MOTIVI=""
  righe=$(sql "$DB" "select r.name, coalesce(r.login_theme, ''), case when exists (select 1 from client c where c.realm_id = r.id and c.client_id = 'account-console' and c.enabled) then 'si' else 'no' end from realm r where r.enabled order by 1") || return 1
  base=$(base_http) || return 1
  echo "Prova delle pagine di login (vere, con il loro tema):"
  while IFS='|' read -r realm tema attivo; do
    [ -n "$realm" ] || continue
    if [ "$attivo" != si ]; then
      echo "  realm $realm: NON PROVATO (il client account-console è spento o assente)"
      LOGIN_NON_PROVATI="$LOGIN_NON_PROVATI${LOGIN_NON_PROVATI:+,}$realm"
      continue
    fi
    enc="${realm// /%20}"
    pagina=$(curl_kc -w '\n%{http_code}' "$base/realms/$enc/protocol/openid-connect/auth?client_id=account-console&response_type=code&scope=openid&redirect_uri=https%3A%2F%2F$DOMINIO%2Frealms%2F$enc%2Faccount%2F&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256" </dev/null)
    codice="${pagina##*$'\n'}"
    motivo=""
    re="${tema//./\\.}"; [ -n "$re" ] || re='[^/]+'
    css=$(grep -o -E "/resources/[^/\"' ]+/login/$re/[^\"' ?]+\.css" <<<"$pagina" | head -1)
    if [ "$codice" != 200 ]; then motivo="la pagina risponde HTTP $codice"; chiave="http-$codice"
    elif ! grep -q 'login-actions/' <<<"$pagina"; then motivo="nella pagina non c'è il modulo di accesso"; chiave=modulo
    elif [ -z "$css" ]; then motivo="la pagina non usa il tema ${tema:-predefinito}"; chiave=tema
    else
      c=$(curl_kc -o /dev/null -w '%{http_code}' "$base$css" </dev/null)
      [ "$c" = 200 ] || { motivo="il foglio di stile del tema risponde HTTP $c"; chiave="css-$c"; }
    fi
    if [ -z "$motivo" ]; then echo "  realm $realm: accesso OK (tema ${tema:-predefinito})"
    else
      echo "  realm $realm: ACCESSO ROTTO, $motivo"
      LOGIN_ROTTI="$LOGIN_ROTTI${LOGIN_ROTTI:+,}$realm"
      LOGIN_MOTIVI="$LOGIN_MOTIVI${LOGIN_MOTIVI:+,}$realm:$chiave"
    fi
  done <<<"$righe"
}
log_kc() { kc -n "$NS" logs "deploy/$DEP" -c "$CT" </dev/null 2>&1; }
# Toglie gli eventi di accesso e maschera email, utenti, segreti e valori delle chiavi del database prima di mostrare righe di log.
pulisci_log() {
  grep -v -E 'org\.keycloak\.events' | sed -E \
    -e 's/(Key \([^=]*\))=\(.*\)/\1=([nascosto])/g' \
    -e 's/[[:alnum:]._%+-]+@[[:alnum:].-]+/[email]/g' \
    -e "s/(([Uu]sername|[Uu]ser_?[Ii]d|[Uu]ser|[Pp]assword|[Ss]ecret|[Tt]oken)[=:] ?)(\"[^\"]*\"|'[^']*'|[^ ,;)]+)/\1[nascosto]/g" \
    -e "s/(([Uu]sername|[Uu]ser) )(\"[^\"]*\"|'[^']*')/\1[nascosto]/g" | cut -c1-220
}
errori_log() { # righe ERROR, eccezioni di avvio, avvisi sui temi e opzioni non riconosciute, già ripulite
  grep -E ' ERROR |^ERROR|Failed to start|[Uu]nrecognized|[Uu]nknown option| WARN .*([Tt]heme|[Tt]emplate|freemarker)' | pulisci_log | tail -25
}
salva_log() {
  local f="$DIR/log-$(date +%Y%m%d%H%M%S).txt"
  log_kc > "$f"; chmod 600 "$f"; mio
  echo "Righe di errore (utenti ed email mascherati):"
  errori_log < "$f"
  echo "Log completo in $f (può contenere nomi di utenti: non incollarlo in chat)."
}
aspetta_avvio() { # $1 = espressione della versione nel messaggio di avvio
  local i log p n
  for i in $(seq 1 "$GIRI"); do
    log=$(log_kc)
    if grep -q -E "Keycloak $1 .*started in" <<<"$log" && [ "$(http_realm master)" = 200 ]; then return 0; fi
    if grep -q 'Failed to start' <<<"$log"; then return 1; fi
    p=$(pod_keycloak)
    if [ -n "$p" ]; then
      n=$(kc -n "$NS" get "$p" -o jsonpath='{.status.containerStatuses[0].restartCount}' </dev/null)
      case "$n" in ''|*[!0-9]*) ;; *) [ "$n" -lt 3 ] || return 1 ;; esac
    fi
    [ $((i % 12)) -ne 0 ] || echo "  ancora in avvio ($((i * 5 / 60)) minuti)..."
    sleep 5
  done
  return 1
}

# Riaccende la versione di prima. Si usa SOLO quando la nuova non è mai partita (il database non è stato toccato).
riaccendi_vecchia() {
  local vecchia tag ora
  vecchia=$(stato_leggi VECCHIA_IMMAGINE); tag=$(stato_leggi VECCHIO_TAG)
  RIACCENDI=0
  echo "Riaccendo la versione di prima (il database non è stato modificato)."
  [ -n "$vecchia" ] && kc -n "$NS" set image "deploy/$DEP" "$CT=$vecchia" </dev/null >/dev/null
  ora=$(immagine_attuale)
  if [ -n "$ora" ] && { [ "$ora" = "$vecchia" ] || [ "$ora" = "$tag" ]; } && kc -n "$NS" scale "deploy/$DEP" --replicas=1 </dev/null >/dev/null; then
    stato_scrivi FASE annullato
    echo "Versione di prima riaccesa. Tra un paio di minuti i login tornano: controlla https://$DOMINIO/realms/arch/.well-known/openid-configuration"
    return 0
  fi
  echo "ATTENZIONE: non sono riuscito a riaccendere Keycloak. I login sono fermi. Rilancia:  bash ~/keycloak-aggiorna.sh ritorna"
  return 1
}

all_uscita() {
  local esito=$?
  trap - EXIT
  trap '' INT TERM HUP
  [ "$RIACCENDI" = 1 ] && riaccendi_vecchia
  butta_prova
  [ -z "$PARZIALE" ] || rm -f "$PARZIALE"
  [ -n "$LOCK" ] && rm -rf "$LOCK"
  echo "== FINE"
  if [ -n "${KC_AGG_PROTETTO:-}" ]; then
    echo "$esito" > "$DIR/esito"
    mio
    exec 1>&3 2>&3
    [ -z "$TEE_PID" ] || wait "$TEE_PID" 2>/dev/null
  fi
  exit "$esito"
}

prepara_cartella() {
  [ "$(id -u)" != 0 ] || [ -n "${KC_AGG_PROTETTO:-}" ] || muori "lancialo senza sudo davanti (lo script chiede sudo da solo)"
  mkdir -p "$DIR" && chmod 700 "$DIR" || muori "non riesco a creare $DIR"
  grep -q -E '^[a-z_][a-z0-9_]*$' <<<"$DB" || muori "nome del database non valido"
}
prepara() { prepara_cartella; sudo -v || muori "serve sudo"; }
blocca() { # un solo lancio alla volta per i comandi che cambiano qualcosa
  if ! mkdir "$DIR/in-corso" 2>/dev/null; then
    local p; p=$(cat "$DIR/in-corso/pid" 2>/dev/null)
    if [ -n "$p" ] && ps -p "$p" >/dev/null 2>&1; then muori "un altro lancio di questo script è in corso (vedi: bash ~/keycloak-aggiorna.sh segui)"; fi
    rm -rf "$DIR/in-corso"; mkdir "$DIR/in-corso" || muori "non riesco a creare il blocco in $DIR"
  fi
  LOCK="$DIR/in-corso"; echo $$ > "$LOCK/pid"; mio
}

# Rilancia aggiorna/ritorna come un solo processo root che non dipende dal terminale di ssh.
in_sessione_protetta() {
  local cmd="$1" script log x esito
  prepara_cartella
  script="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  log="$DIR/output-$(date +%Y%m%d-%H%M%S)-$$.log"
  local -a amb=("HOME=$HOME" "KC_AGG_UTENTE=$(id -un)" "KC_AGG_LOG=$log" "KC_AGG_DB=$DB")
  if command -v "$TMUX_BIN" >/dev/null 2>&1; then
    ! "$TMUX_BIN" has-session -t "=$SESSIONE" 2>/dev/null || muori "c'è già una procedura aperta. Ricollegati con: bash ~/keycloak-aggiorna.sh segui"
    : > "$log"; rm -f "$DIR/esito"
    "$TMUX_BIN" new-session -s "$SESSIONE" "$(printf '%q ' sudo env KC_AGG_PROTETTO=tmux "${amb[@]}" bash "$script" "$cmd")"
    if "$TMUX_BIN" has-session -t "=$SESSIONE" 2>/dev/null; then
      echo "Sei uscito dalla sessione ma la procedura continua. Per rivederla: bash ~/keycloak-aggiorna.sh segui"
      exit 0
    fi
    echo "----- resoconto (puoi copiarlo da qui) -----"
    cat "$log"
  elif command -v "$SDRUN_BIN" >/dev/null 2>&1; then
    : > "$log"; rm -f "$DIR/esito"
    local -a imposta=("--setenv=KC_AGG_PROTETTO=unit")
    for x in "${amb[@]}"; do imposta+=("--setenv=$x"); done
    sudo "$SDRUN_BIN" --unit=keycloak-aggiorna-op --collect --quiet --pty "${imposta[@]}" bash "$script" "$cmd"
  else
    muori "non trovo né tmux né systemd-run: senza una sessione protetta non aggiorno e non torno indietro"
  fi
  trap - EXIT
  [ -s "$DIR/esito" ] || { echo "La procedura non risulta conclusa: bash ~/keycloak-aggiorna.sh segui"; exit 1; }
  esito=$(cat "$DIR/esito"); rm -f "$DIR/esito"
  exit "$esito"
}
diventa_protetto() { # dentro la sessione: ignora la caduta di ssh e scrive tutto anche nel file
  trap '' HUP
  exec 3>&1
  exec > >(tee -i -a "${KC_AGG_LOG:-/dev/null}") 2>&1
  TEE_PID="${!:-}"
}

# Spazio su disco (KB liberi) sul VPS e sul volume di PostgreSQL.
libero_vps() { df -Pk "$DIR" | awk 'NR==2{print $4}'; }
libero_pg() { kc -n "$NS" exec "$PG" -- sh -c 'df -Pk "${PGDATA:-/var/lib/postgresql/data}"' </dev/null | awk 'NR==2{print $4}'; }

controlli_base() { # quello che deve essere vero prima di toccare qualcosa
  local ver v p
  PGVER=$(sql postgres "show server_version_num") || muori "non riesco a interrogare PostgreSQL ($PG)"
  case "$PGVER" in ''|*[!0-9]*) muori "versione di PostgreSQL non leggibile" ;; esac
  [ "$PGVER" -ge 140000 ] || muori "PostgreSQL $((PGVER / 10000)) è troppo vecchio: Keycloak $VERSIONE richiede almeno la 14"
  ver=$(elenco_db) || muori "non riesco a leggere l'elenco dei database"
  grep -q -x "$DB" <<<"$ver" || muori "non trovo il database $DB in $PG"
  ha_realm_arch "$DB" || muori "il database $DB non ha il realm arch: non è quello di Keycloak"
  leggi_proprieta
  KB_DB=$(sql postgres "select pg_database_size('$DB') / 1024") || muori "non riesco a misurare il database"
  case "$KB_DB" in ''|*[!0-9]*) muori "dimensione del database non leggibile" ;; esac
  v=$(libero_vps); p=$(libero_pg)
  case "$v" in ''|*[!0-9]*) muori "spazio libero sul VPS non leggibile" ;; esac
  case "$p" in ''|*[!0-9]*) muori "spazio libero di PostgreSQL non leggibile" ;; esac
  echo "PostgreSQL $((PGVER / 10000)) (richiesta: almeno 14): OK"
  echo "Database di Keycloak: $((KB_DB / 1024)) MiB. Liberi: $((v / 1024)) MiB sul VPS, $((p / 1024)) MiB nel volume di PostgreSQL."
  [ "$v" -gt $((KB_DB + 512000)) ] || muori "spazio insufficiente sul VPS per il dump (servono il database più 500 MiB)"
  [ "$p" -gt $((KB_DB * 2 + 512000)) ] || muori "spazio insufficiente nel volume di PostgreSQL (servono due volte il database più 500 MiB)"
  [ "$(http_realm master)" = 200 ] || muori "adesso, con la versione attuale, Keycloak non risponde 200 sull'indirizzo interno: senza questo non saprei dire se l'aggiornamento è riuscito"
  echo "Keycloak risponde sull'indirizzo interno: OK"
}

scarica_immagine() { # $1 immagine
  sudo k3s crictl pull "$1" </dev/null >/dev/null || muori "l'immagine $1 non si scarica. Keycloak non è stato toccato."
  echo "Scaricata: $1"
}

file_con_immagine_vecchia() { # file YAML che citano un'immagine di Keycloak diversa da quella nuova
  local x
  { sudo grep -rIl --exclude='*.bak' 'keycloak/keycloak' /var/lib/rancher/k3s/server/manifests </dev/null 2>/dev/null
    grep -rIl --include='*.yaml' --include='*.yml' --exclude-dir=keycloak-aggiorna 'keycloak/keycloak' "$HOME" 2>/dev/null; } | head -20 |
    while IFS= read -r x; do
      sudo grep -E 'keycloak/keycloak[:@]' "$x" </dev/null 2>/dev/null | grep -q -v -F "keycloak/keycloak:$VERSIONE" && printf '%s\n' "$x"
    done
  return 0
}
avvisa_manifest() {
  local f x
  f=$(file_con_immagine_vecchia)
  [ -n "$f" ] || return 0
  echo "ATTENZIONE: questi file installano ancora la versione vecchia di Keycloak. Se vengono riapplicati (quelli in server/manifests anche da soli a un riavvio di k3s) la vecchia parte sul database nuovo."
  echo "Vanno corretti subito dopo la verifica, PRIMA di qualunque riavvio. Per ognuno:"
  while IFS= read -r x; do
    echo "  sudo sed -i.bak -E 's#(keycloak/keycloak)[:@][A-Za-z0-9._:@-]+#\\1:$VERSIONE#' $x"
  done <<<"$f"
}

# ---------------------------------------------------------------------------------------------------------------------
cmd_controlla() {
  echo "== controlla: guarda lo stato attuale e scarica l'immagine nuova. Non ferma e non modifica nulla."
  prepara
  local x
  for x in curl python3; do command -v "$x" >/dev/null 2>&1 || muori "manca il programma $x sul VPS"; done
  if command -v "$TMUX_BIN" >/dev/null 2>&1; then echo "Sessione protetta contro la caduta di ssh: tmux presente"
  elif command -v "$SDRUN_BIN" >/dev/null 2>&1; then echo "Sessione protetta contro la caduta di ssh: tmux manca, userò systemd-run"
  else muori "non trovo né tmux né systemd-run: non posso proteggere l'aggiornamento dalla caduta di ssh"; fi
  controlli_base
  local img dig strategia repliche sonde t n realm r smtp tls clienti
  img=$(immagine_attuale) || muori "non trovo il Deployment $DEP"
  [ -n "$img" ] || muori "non trovo il container $CT nel Deployment"
  dig=$(digest_attuale) || muori "non riesco a leggere l'immagine esatta (digest) del pod di Keycloak: è acceso?"
  strategia=$(kc -n "$NS" get deploy "$DEP" -o jsonpath='{.spec.strategy.type}' </dev/null)
  repliche=$(kc -n "$NS" get deploy "$DEP" -o jsonpath='{.spec.replicas}' </dev/null)
  sonde=$(kc -n "$NS" get deploy "$DEP" -o jsonpath='{.spec.template.spec.containers[0].livenessProbe}{.spec.template.spec.containers[0].startupProbe}' </dev/null)
  echo "Immagine: $img"
  echo "Immagine esatta: $dig"
  echo "Strategia: $strategia, copie: $repliche"
  [ -z "$sonde" ] || echo "ATTENZIONE: il Deployment ha una sonda liveness o startup: può riavviare Keycloak mentre aggiorna il database. Dimmelo prima di aggiornare."
  echo "Righe delle tabelle a rischio (oltre 300000 Keycloak non crea gli indici da solo; le sessioni offline allungano il fermo):"
  for t in user_entity user_attribute user_role_mapping credential event_entity admin_event_entity offline_user_session offline_client_session; do
    r=$(sql "$DB" "select to_regclass('public.$t') is not null") || muori "lettura delle tabelle fallita"
    [ "$r" = t ] || continue
    n=$(sql "$DB" "select count(*) from $t") || muori "conteggio fallito su $t"
    echo "  $t: $n$([ "$n" -gt 300000 ] 2>/dev/null && echo '  <-- oltre 300000')"
  done
  realm=$(elenco_realm "$DB") || muori "lettura dei realm fallita"
  echo "Realm: $(grep -c . <<<"$realm") ($(paste -sd' ' - <<<"$realm"))"
  smtp=$(sql "$DB" "select r.name, coalesce((select 'si' from realm_smtp_config s where s.realm_id = r.id and s.name = 'starttls' and s.value = 'true'), 'no') from realm r where exists (select 1 from realm_smtp_config s where s.realm_id = r.id and s.name = 'host') order by 1") || muori "lettura della posta dei realm fallita"
  echo "Posta configurata (realm: StartTLS):"
  if [ -n "$smtp" ]; then while IFS='|' read -r r tls; do echo "  $r: $tls"; done <<<"$smtp"; else echo "  nessun realm"; fi
  clienti=$(elenco_clienti) || muori "lettura dei programmi fallita"
  mostra_clienti "$clienti"
  prova_login || muori "non riesco a provare le pagine di login"
  [ -z "$LOGIN_ROTTI" ] || echo "ATTENZIONE: questi accessi sono rotti GIÀ ADESSO, prima di aggiornare: $LOGIN_ROTTI"
  avvisa_manifest
  scarica_immagine "$NUOVA"
  scarica_immagine "$dig"
  echo "NON provate: le opzioni di avvio della $VERSIONE. Provarle in modo affidabile richiede un secondo Keycloak (memoria in più su questo VPS) e non segnala i nomi di variabili ignorati:"
  echo "lo dirà il primo avvio durante 'aggiorna', e 'ritorna' riporta tutto com'era."
  echo "ESITO: controlli superati. Stato dell'aggiornamento: $(stato_leggi FASE | grep . || echo 'mai avviato')"
}

# ---------------------------------------------------------------------------------------------------------------------
cmd_aggiorna() {
  echo "== aggiorna: ferma Keycloak, copia il database, installa la $VERSIONE. TUTTI i login (anche arch) si fermano per alcuni minuti."
  prepara; blocca
  local fase img dig realm ts dump manifest pgs
  fase=$(stato_leggi FASE)
  case "$fase" in
    nuova_avviata|aggiornato) muori "l'aggiornamento è già stato avviato. Usa 'verifica', oppure 'ritorna' per tornare alla versione di prima." ;;
    ritorno_db|ripristinato) muori "c'è un ritorno a metà: rilancia 'ritorna'." ;;
  esac
  img=$(immagine_attuale) || muori "non trovo il Deployment $DEP"
  [ -n "$img" ] || muori "non trovo il container $CT"
  [ "$img" != "$NUOVA" ] || muori "il Deployment è già alla $VERSIONE: non annoto niente e non tocco niente."
  dig=$(digest_attuale) || muori "non riesco a leggere l'immagine esatta del pod. Se Keycloak è fermo: 'ritorna' (dopo un lancio interrotto) oppure riaccendilo prima."
  controlli_base
  pgs=$(sql "$DB" "select tableowner from pg_tables where schemaname = 'public' and tablename = 'realm'") || muori "non riesco a leggere il proprietario delle tabelle"
  grep -q -E '^[A-Za-z_][A-Za-z0-9_-]*$' <<<"$pgs" || muori "proprietario delle tabelle non riconosciuto"
  realm=$(elenco_realm "$DB") || muori "lettura dei realm fallita"
  prova_login || muori "non riesco a provare le pagine di login"
  [ -z "$LOGIN_ROTTI" ] || echo "ATTENZIONE: questi accessi sono rotti GIÀ ADESSO, prima di aggiornare: $LOGIN_ROTTI"
  avvisa_manifest
  scarica_immagine "$NUOVA"
  scarica_immagine "$dig"
  echo
  printf 'Per procedere (login fermi) scrivi AGGIORNA: '; local R=""; IFS= read -r R
  [ "$R" = AGGIORNA ] || muori "annullato, non ho toccato nulla"

  ts=$(date +%Y%m%d-%H%M%S)
  dump="$DIR/keycloak-prima-$VERSIONE-$ts.dump"
  manifest="$DIR/deployment-prima-$ts.yaml"
  [ ! -e "$dump" ] && [ ! -e "$manifest" ] || muori "i file di questo orario esistono già: riprova tra un secondo"
  kc -n "$NS" get deploy "$DEP" -o yaml </dev/null > "$manifest" && [ -s "$manifest" ] || muori "non riesco a salvare il manifest"
  chmod 600 "$manifest"
  [ -f "$STATO" ] && mv "$STATO" "$STATO.precedente-$ts"
  stato_scrivi VECCHIA_IMMAGINE "$dig"
  stato_scrivi VECCHIO_TAG "$img"
  stato_scrivi DB "$DB"
  stato_scrivi RUOLO "$pgs"
  stato_scrivi DBOWNER "$DBOWNER"
  stato_scrivi ENCODING "$ENCODING"
  stato_scrivi COLLATE "$COLLATE"
  stato_scrivi CTYPE "$CTYPE"
  stato_scrivi ACL "$ACL"
  stato_scrivi REALM "$(paste -sd, - <<<"$realm")"
  stato_scrivi LOGIN_ROTTI_PRIMA "$LOGIN_MOTIVI"
  stato_scrivi VERIFICATA no
  stato_scrivi MANIFEST "$manifest"
  stato_scrivi FASE fermo

  echo "1/5 Fermo Keycloak..."
  RIACCENDI=1
  kc -n "$NS" scale "deploy/$DEP" --replicas=0 </dev/null >/dev/null || muori "arresto fallito"
  aspetta_fermo || muori "il pod di Keycloak non si ferma"
  echo "2/5 Copio il database..."
  PARZIALE="$dump.parziale"
  kc -n "$NS" exec "$PG" -- sh -c 'pg_dump -U "${POSTGRES_USER:-postgres}" -Fc "$1"' sh "$DB" </dev/null > "$PARZIALE" || muori "dump fallito"
  [ -s "$PARZIALE" ] || muori "dump vuoto"
  kc -n "$NS" exec -i "$PG" -- pg_restore -f /dev/null < "$PARZIALE" || muori "il dump non si rilegge per intero"
  mv "$PARZIALE" "$dump" && chmod 600 "$dump" || muori "non riesco a salvare il dump"
  PARZIALE=""
  stato_scrivi DUMP "$dump"
  echo "DUMP OK: $dump"
  echo "3/5 Provo il ripristino del dump in un database temporaneo..."
  prova_ripristino "$pgs" "$dump" || muori "la prova di ripristino non è riuscita: senza un ritorno sicuro non installo la versione nuova"
  echo "PROVA DI RIPRISTINO OK"

  echo "4/5 Installo la $VERSIONE (strategia Recreate: mai due versioni insieme)..."
  kc -n "$NS" patch deploy "$DEP" --type=merge -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}' </dev/null >/dev/null || muori "cambio di strategia fallito"
  kc -n "$NS" set image "deploy/$DEP" "$CT=$NUOVA" </dev/null >/dev/null || muori "cambio di immagine fallito"
  [ "$(immagine_attuale)" = "$NUOVA" ] || muori "l'immagine non risulta cambiata"
  # Da qui il database può cambiare: niente più ritorno automatico.
  stato_scrivi FASE nuova_avviata
  RIACCENDI=0
  echo "5/5 Avvio e aggiornamento del database (può durare diversi minuti)..."
  kc -n "$NS" scale "deploy/$DEP" --replicas=1 </dev/null >/dev/null || muori "avvio non riuscito. Non torno indietro da solo: lancia 'ritorna'."
  if ! aspetta_avvio "${VERSIONE//./\\.}"; then
    salva_log
    echo "La $VERSIONE non risulta avviata. NON torno indietro da solo (la migrazione potrebbe essere in corso o a metà)."
    echo "Se Keycloak è ancora in avvio, aspetta e lancia 'verifica'. Se dà errore:  bash ~/keycloak-aggiorna.sh ritorna"
    exit 1
  fi
  stato_scrivi FASE aggiornato
  echo "ESITO: OK, Keycloak $VERSIONE è partito."
  echo "ORA, subito: bash ~/keycloak-aggiorna.sh permessi   (senza, i programmi ricevono 401), poi: bash ~/keycloak-aggiorna.sh verifica"
}

# ---------------------------------------------------------------------------------------------------------------------
passi_manuali() { # $1 = righe realm|client
  local realm client resto
  echo "Passi a mano nella console (con WireGuard acceso, docs/keycloak-mfa.md passo 0). Per ogni riga:"
  echo "  scegli il realm in alto a sinistra > Clients > il client > Client scopes > Add client scope > $KCADM_SCOPE > Add > Default"
  while IFS='|' read -r realm client resto; do
    [ -n "$realm" ] && echo "    realm $realm, client $client"
  done <<<"$1"
}
curl_admin() { # parametri di curl; il token passa solo dallo standard input
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl_kc -K - "$@"
}
json_id() { # $1 campo, $2 valore: stampa l'id del primo elemento che corrisponde
  python3 -I -c 'import sys,json
try:
    d=json.load(sys.stdin)
    print(next(x["id"] for x in d if x.get(sys.argv[1])==sys.argv[2]))
except Exception:
    sys.exit(1)' "$1" "$2"
}
esc_curl() { local v="${1//\\/\\\\}"; printf '%s' "${v//\"/\\\"}"; }

assegna() { # realm client
  local realm="$1" client="$2" base cid sid attuali codice
  base="$BASE/admin/realms/$realm"
  cid=$(curl_admin -f -G --data-urlencode "clientId=$client" "$base/clients" | json_id clientId "$client") || { echo "  $realm / $client: client non leggibile"; return 1; }
  sid=$(curl_admin -f "$base/client-scopes" | json_id name "$KCADM_SCOPE") || { echo "  $realm / $client: lo scope $KCADM_SCOPE non c'è in questo realm"; return 1; }
  attuali=$(curl_admin -f "$base/clients/$cid/default-client-scopes") || { echo "  $realm / $client: lettura fallita"; return 1; }
  if json_id name "$KCADM_SCOPE" <<<"$attuali" >/dev/null; then echo "  $realm / $client: già assegnato"; return 0; fi
  # Se fosse tra gli opzionali, l'aggiunta come predefinito verrebbe ignorata: prima si toglie da lì (se non c'è, non succede nulla).
  curl_admin -o /dev/null -X DELETE "$base/clients/$cid/optional-client-scopes/$sid"
  codice=$(curl_admin -o /dev/null -w '%{http_code}' -X PUT "$base/clients/$cid/default-client-scopes/$sid")
  case "$codice" in 2??) echo "  $realm / $client: assegnato" ;; *) echo "  $realm / $client: NON assegnato (HTTP $codice)"; return 1 ;; esac
}

cmd_permessi() {
  echo "== permessi: assegna lo scope $KCADM_SCOPE ai programmi che usano le API di amministrazione (dalla 26.8.2 senza scope ricevono 401). Si può ripetere."
  prepara; blocca
  local clienti da_fare noti altri m realm client scope origine scelti="" R U="" P="" O="" risposta falliti=0
  [ "$(immagine_attuale)" = "$NUOVA" ] || muori "Keycloak non è alla $VERSIONE: prima 'aggiorna'"
  clienti=$(elenco_clienti) || muori "lettura dei programmi fallita"
  mostra_clienti "$clienti"
  m=$(mancanti "$clienti")
  da_fare=$(grep '|no|' <<<"$clienti")
  noti=$(filtra_clienti noti "$da_fare"); altri=$(filtra_clienti altri "$da_fare")
  if [ -n "$noti" ]; then
    echo
    echo "Da assegnare (in elenco): $(cut -d'|' -f1,2 <<<"$noti" | tr '|' '/' | paste -sd' ' -)"
    R=""; printf 'Assegno lo scope a tutti questi? scrivi SI (Invio = no): '; IFS= read -r R
    [ "$R" != SI ] || scelti="$noti"$'\n'
  fi
  if [ -n "$altri" ]; then
    echo
    echo "NON in elenco, controlla di conoscerli: $(cut -d'|' -f1,2 <<<"$altri" | tr '|' '/' | paste -sd' ' -)"
    R=""; printf 'Assegno lo scope anche a questi? scrivi ALTRI (Invio = no): '; IFS= read -r R
    [ "$R" != ALTRI ] || scelti="$scelti$altri"$'\n'
  fi
  if [ -z "$scelti" ]; then
    [ -z "$m" ] || muori "mancano dei programmi in elenco: $m"
    if [ -z "$da_fare" ]; then echo "ESITO: OK, non c'è niente da assegnare."; else echo "Non ho modificato nulla."; fi
    return 0
  fi

  echo
  echo "Amministratore del realm master (quello della console). Non si vede quello che scrivi."
  printf 'Utente: '; IFS= read -rs U; echo
  printf 'Password: '; IFS= read -rs P; echo
  printf "Codice OTP (Invio se non ce l'hai): "; IFS= read -rs O; echo
  grep -q -E '^[0-9]{6,8}$' <<<"$O" || O=""
  BASE=$(base_http) || muori "non trovo l'indirizzo interno di Keycloak"
  risposta=$( { printf 'data-urlencode = "grant_type=password"\ndata-urlencode = "client_id=admin-cli"\n'
      printf 'data-urlencode = "username=%s"\n' "$(esc_curl "$U")"
      printf 'data-urlencode = "password=%s"\n' "$(esc_curl "$P")"
      [ -z "$O" ] || printf 'data-urlencode = "totp=%s"\n' "$O"; } | curl_kc -K - "$BASE/realms/master/protocol/openid-connect/token" )
  U=""; P=""; O=""
  TOKEN=$(python3 -I -c 'import sys,json
try:
    print(json.load(sys.stdin)["access_token"])
except Exception:
    sys.exit(1)' <<<"$risposta") || TOKEN=""
  risposta=""
  if [ -z "$TOKEN" ]; then
    echo "Accesso non riuscito (utente, password o codice OTP non accettati)."
    passi_manuali "$scelti"
    exit 1
  fi
  while IFS='|' read -r realm client scope origine; do
    [ -n "$realm" ] || continue
    assegna "$realm" "$client" </dev/null || falliti=$((falliti + 1))
  done <<<"$scelti"
  TOKEN=""
  if [ "$falliti" -gt 0 ]; then
    passi_manuali "$scelti"
    muori "$falliti assegnazioni non riuscite (rilanciare 'permessi' è sicuro)"
  fi
  [ -z "$m" ] || muori "gli altri sono assegnati, ma mancano dei programmi in elenco: $m"
  echo "ESITO: OK. Ora: bash ~/keycloak-aggiorna.sh verifica"
}

# ---------------------------------------------------------------------------------------------------------------------
cmd_verifica() {
  echo "== verifica: controlla che dopo l'aggiornamento sia tutto al suo posto. Non modifica nulla in Keycloak."
  prepara
  # Ogni nuova verifica riparte da zero: solo un esito buono (o la conferma di Elia) la rimette a "si".
  [ ! -f "$STATO" ] || stato_scrivi VERIFICATA no
  local problemi=0 da_vedere="" R="" img prima ora r codice log err indici clienti m rotti_prima gia="" nota=""
  img=$(immagine_attuale) || muori "non trovo il Deployment"
  echo "Immagine: $img"
  [ "$img" = "$NUOVA" ] || { echo "PROBLEMA: non è la $VERSIONE"; problemi=1; }
  ora=$(elenco_realm "$DB") || muori "lettura dei realm fallita"
  prima=$(stato_leggi REALM)
  # I realm creati dopo l'aggiornamento (nuovi) non dicono nulla sull'aggiornamento: se non vanno sono una nota, mai un PROBLEMA.
  local spariti nuovi="" nuovi_rotti="" nuovi_np="" np=""
  if [ -z "$prima" ]; then echo "PROBLEMA: non ho l'elenco dei realm di prima"; problemi=1
  else
    spariti=$(solo_in "$(tr ',' '\n' <<<"$prima")" "$ora")
    nuovi=$(solo_in "$ora" "$(tr ',' '\n' <<<"$prima")")
    if [ -z "$spariti" ]; then echo "Realm presenti come prima: $prima"
    else echo "PROBLEMA: mancano dei realm che c'erano prima: $(paste -sd, - <<<"$spariti")"; problemi=1; fi
    [ -z "$nuovi" ] || echo "Realm nuovi, creati dopo l'aggiornamento: $(paste -sd, - <<<"$nuovi")"
  fi
  while IFS= read -r r; do
    [ -n "$r" ] || continue
    codice=$(http_realm "${r// /%20}")
    echo "  realm $r: HTTP $codice"
    if [ "$codice" = 200 ]; then continue; fi
    if grep -q -x -F -- "$r" <<<"$nuovi"; then nuovi_rotti="$nuovi_rotti$r"$'\n'; else problemi=1; fi
  done <<<"$ora"
  prova_login || muori "non riesco a provare le pagine di login"
  rotti_prima=$(stato_leggi LOGIN_ROTTI_PRIMA)
  while IFS= read -r r; do
    [ -n "$r" ] || continue
    if grep -q -x -F -- "${r%:*}" <<<"$nuovi"; then nuovi_rotti="$nuovi_rotti${r%:*}"$'\n'; continue; fi
    case ",$rotti_prima," in
      *",$r,"*) gia="$gia${gia:+,}${r%:*}" ;; # stesso realm e stesso motivo di prima
      *) echo "PROBLEMA: l'accesso al realm ${r%:*} si è rotto (o è rotto in modo diverso) con l'aggiornamento"; problemi=1 ;;
    esac
  done <<<"$(tr ',' '\n' <<<"$LOGIN_MOTIVI")"
  log=$(log_kc) # dopo le richieste di login: gli errori dei temi compaiono qui
  err=$(errori_log <<<"$log")
  if [ -n "$err" ]; then echo "PROBLEMA: errori nel log (utenti ed email mascherati):"; printf '%s\n' "$err"; problemi=1; else echo "Log: nessun errore"; fi
  indici=$(grep -i 'CREATE INDEX' <<<"$log" | pulisci_log)
  if [ -n "$indici" ]; then echo "PROBLEMA: indici non creati da soli. Non lanciarli di tua iniziativa, incolla queste righe:"; printf '%s\n' "$indici"; problemi=1; fi
  clienti=$(elenco_clienti) || muori "lettura dei programmi fallita"
  mostra_clienti "$clienti"
  m=$(mancanti "$clienti")
  [ -z "$m" ] || { echo "PROBLEMA: mancano dei programmi in elenco: $m"; problemi=1; }
  ! grep -q '|no|' <<<"$(filtra_clienti noti "$clienti")" || { echo "PROBLEMA: ci sono programmi senza lo scope: lancia 'permessi'"; problemi=1; }
  ! grep -q '|no|' <<<"$(filtra_clienti altri "$clienti")" || nota="$nota"$'\n'"  Programmi non in elenco senza lo scope: se li usi, lancia 'permessi'."
  avvisa_manifest
  # Prima dell'eventuale STOP: la nota sui realm nuovi si deve vedere anche quando ci sono altri problemi.
  [ -z "$nuovi_rotti" ] || echo "NOTA, da controllare: realm nuovi con l'accesso che non va: $(sort -u <<<"${nuovi_rotti%$'\n'}" | paste -sd, -). Non dipende dall'aggiornamento: non serve 'ritorna'."
  [ -z "$err" ] || [ -z "$nuovi" ] || echo "ATTENZIONE: gli errori nel log possono venire da un realm nuovo ($(paste -sd, - <<<"$nuovi")), che 'ritorna' toglierebbe dal Keycloak in uso. Incolla l'output PRIMA di lanciare 'ritorna'."
  [ "$problemi" = 0 ] || muori "ci sono problemi: incolla l'output. Se Keycloak non funziona: 'ritorna'."
  [ "$(stato_leggi FASE)" != nuova_avviata ] || stato_scrivi FASE aggiornato
  while IFS= read -r r; do
    [ -n "$r" ] || continue
    if grep -q -x -F -- "$r" <<<"$nuovi"; then nuovi_np="$nuovi_np${nuovi_np:+,}$r"; else np="$np${np:+,}$r"; fi
  done <<<"$(tr ',' '\n' <<<"$LOGIN_NON_PROVATI")"
  [ -z "$np" ] || nota="$nota"$'\n'"  Accessi NON PROVATI (provali a mano): $np"
  [ -z "$nuovi_np" ] || nota="$nota"$'\n'"  Realm nuovi con l'accesso NON PROVATO (da controllare quando vuoi): $nuovi_np"
  [ -z "$gia" ] || nota="$nota"$'\n'"  Accessi rotti GIÀ PRIMA dell'aggiornamento (restano da sistemare): $gia"
  echo
  echo "Prove a mano, da fare tu (finestra privata del browser):"
  echo "  1. arch: pagina di login con il tema heyciar (guarda i pulsanti), accesso con OTP, pagina Account e un'operazione che gestisce utenti (arch-client-portal)."
  echo "  2. heyciar: login e un'operazione che gestisce utenti (heyciar-servizio e claude-agent)."
  echo "  3. hotspot e hotspot-staging: login al portale e gestione di un utente."
  echo "  4. grafana: accesso con Keycloak."
  echo "  5. finanze: tema e un'email di prova (tema keycloak-theme-finanze, posta del realm)."
  echo "  6. Anche wisp-api, hr-accessi e archportal: un accesso ciascuno."
  [ -z "$(file_con_immagine_vecchia)" ] || nota="$nota"$'\n'"  C'è un file con la versione vecchia di Keycloak (vedi ATTENZIONE sopra): correggi il file PRIMA di riavviare."
  da_vedere="$gia${gia:+${np:+,}}$np"
  if [ -z "$da_vedere" ]; then
    [ ! -f "$STATO" ] || stato_scrivi VERIFICATA si
    echo "ESITO: OK i controlli automatici sono passati.$nota"
    return 0
  fi
  echo "ESITO: DA CONTROLLARE A MANO: $da_vedere$nota"
  echo "Prova a mano l'accesso a questi realm. Solo DOPO, se va tutto bene, scrivi PROVATO (se non li hai ancora provati premi Invio e rilancia 'verifica' più tardi)."
  printf 'PROVATO? '; IFS= read -r R
  if [ "$R" = PROVATO ] && [ -f "$STATO" ]; then stato_scrivi VERIFICATA si; echo "Annotato: verifica conclusa con le tue prove a mano."
  else echo "Verifica non ancora conclusa: 'pulisci' resta bloccato."; fi
}

# ---------------------------------------------------------------------------------------------------------------------
# Prima della conferma di 'ritorna': i realm creati dopo il dump spariscono dal Keycloak in uso. Solo un avviso, non blocca mai.
avvisa_realm_nuovi() { # database in uso, fase
  local prima ora="" nuovi
  prima=$(stato_leggi REALM)
  # Ritorno a metà: il database aggiornato può essere già stato messo da parte.
  [ "$2" != ritorno_db ] || ora=$(elenco_realm "$(stato_leggi FALLITA)" 2>/dev/null) || ora=""
  [ -n "$ora" ] || ora=$(elenco_realm "$1") || ora=""
  if [ -z "$prima" ] || [ -z "$ora" ]; then
    echo "ATTENZIONE: non riesco a leggere l'elenco dei realm, quindi non so se ne hai creati dopo l'aggiornamento (per esempio p-gestione). Se ci sono, tornando indietro spariscono dal Keycloak in uso."
    return 0
  fi
  nuovi=$(solo_in "$ora" "$(tr ',' '\n' <<<"$prima")")
  [ -z "$nuovi" ] || echo "ATTENZIONE: tornando indietro questi realm, creati dopo l'aggiornamento, spariscono dal Keycloak in uso: $(paste -sd, - <<<"$nuovi")"
}

# Dopo un ripristino non riuscito: rimette il database di prima del tentativo. Non cancella nulla. Riesce solo se lì c'è il realm arch.
rimetti_database() { # db fallita
  local db="$1" fallita="$2" dbs
  dbs=$(elenco_db) || return 1
  if grep -q -x "$fallita" <<<"$dbs"; then
    if grep -q -x "$db" <<<"$dbs"; then rinomina_db "$db" "${db}_parziale_$(date +%Y%m%d%H%M%S)" >/dev/null || return 1; fi
    rinomina_db "$fallita" "$db" >/dev/null || return 1
  fi
  dbs=$(elenco_db) || return 1
  ! grep -q -x "$fallita" <<<"$dbs" && ha_realm_arch "$db"
}

completa_ritorno() { # vecchia immagine e riaccensione; ripetibile
  local vecchia; vecchia=$(stato_leggi VECCHIA_IMMAGINE)
  kc -n "$NS" set image "deploy/$DEP" "$CT=$vecchia" </dev/null >/dev/null || muori "non riesco a rimettere la vecchia immagine. Keycloak resta fermo: rilancia 'ritorna'."
  [ "$(immagine_attuale)" = "$vecchia" ] || muori "l'immagine non risulta quella vecchia. Keycloak resta fermo: rilancia 'ritorna'."
  kc -n "$NS" scale "deploy/$DEP" --replicas=1 </dev/null >/dev/null || muori "riaccensione fallita: rilancia 'ritorna'."
  echo "Vecchia versione rimessa, attendo l'avvio..."
  if ! aspetta_avvio '[0-9.]+'; then salva_log; muori "la vecchia versione non risulta avviata. Controlla, poi rilancia 'ritorna'."; fi
  stato_scrivi FASE ritornato
  echo "ESITO: OK Keycloak è tornato alla versione di prima. Il database aggiornato è stato rinominato, non cancellato: $(stato_leggi FALLITA)"
}

cmd_ritorna() {
  echo "== ritorna: rimette la versione di prima e il database del dump. Si perde ciò che è cambiato in Keycloak dopo il dump. Login fermi durante l'operazione."
  prepara; blocca
  [ ! -f "$STATO" ] || stato_scrivi VERIFICATA no
  local fase vecchia tag db ruolo dump fallita img dbs ruoli prima R=""
  fase=$(stato_leggi FASE); vecchia=$(stato_leggi VECCHIA_IMMAGINE); tag=$(stato_leggi VECCHIO_TAG)
  db=$(stato_leggi DB); ruolo=$(stato_leggi RUOLO); dump=$(stato_leggi DUMP)
  DBOWNER=$(stato_leggi DBOWNER); ENCODING=$(stato_leggi ENCODING); COLLATE=$(stato_leggi COLLATE); CTYPE=$(stato_leggi CTYPE); ACL=$(stato_leggi ACL)
  case "$fase" in
    '') muori "non risulta nessun aggiornamento (manca $STATO): non faccio nulla" ;;
    annullato) muori "l'aggiornamento era stato annullato prima di toccare il database: non c'è nulla da ripristinare" ;;
    ritornato) echo "Il ritorno è già stato completato. Niente da fare."; return 0 ;;
    fermo)
      img=$(immagine_attuale) || muori "non trovo il Deployment"
      [ "$img" = "$tag" ] || [ "$img" = "$vecchia" ] || [ "$img" = "$NUOVA" ] || muori "immagine inattesa nel Deployment: non tocco nulla"
      echo "La versione nuova non è mai partita: basta riaccendere la vecchia."
      riaccendi_vecchia || exit 1
      if ! aspetta_avvio '[0-9.]+'; then
        stato_scrivi FASE fermo
        muori "la vecchia versione non risulta avviata. Rilancia 'ritorna'."
      fi
      echo "ESITO: OK Keycloak è tornato alla versione di prima (il database non era stato modificato)."
      return 0 ;;
    nuova_avviata|aggiornato|ritorno_db|ripristinato) ;;
    *) muori "stato non riconosciuto: $fase" ;;
  esac
  [ -n "$vecchia" ] && [ -n "$db" ] && [ -n "$ruolo" ] && [ -n "$dump" ] && proprieta_valide || muori "lo stato è incompleto: non faccio nulla"
  if [ "$fase" != ripristinato ]; then
    [ -s "$dump" ] || muori "il dump non c'è o è vuoto: $dump. Non ho fermato né modificato nulla."
    scarica_immagine "$vecchia"
    avvisa_realm_nuovi "$db" "$fase"
  fi
  printf 'Per tornare indietro scrivi RITORNA: '; IFS= read -r R
  [ "$R" = RITORNA ] || muori "annullato, non ho toccato nulla"

  if [ "$fase" = ripristinato ]; then
    echo "Il database è già stato ripristinato: rimetto solo la vecchia versione."
    completa_ritorno; return 0
  fi

  if [ "$fase" = ritorno_db ]; then
    echo "Il tentativo precedente si era fermato a metà: prima rimetto al suo posto il database di allora."
    kc -n "$NS" scale "deploy/$DEP" --replicas=0 </dev/null >/dev/null && aspetta_fermo || muori "Keycloak non risulta fermo: non tocco il database"
    rimetti_database "$db" "$(stato_leggi FALLITA)" || muori "non trovo il database giusto. Keycloak resta fermo: incolla tutto l'output."
    fase=aggiornato
    stato_scrivi FASE "$fase"
  fi

  # Controlli prima di fermare: dump leggibile, database, ruoli e realm arch.
  kc -n "$NS" exec -i "$PG" -- pg_restore -f /dev/null < "$dump" || muori "il dump non si rilegge. Non ho modificato il database."
  dbs=$(elenco_db) || muori "non leggo l'elenco dei database"
  ruoli=$(sql postgres "select rolname from pg_roles") || muori "non leggo i ruoli"
  grep -q -x "$db" <<<"$dbs" && grep -q -x -- "$ruolo" <<<"$ruoli" && grep -q -x -- "$DBOWNER" <<<"$ruoli" && ha_realm_arch "$db" || muori "database, ruoli o realm arch non trovati. Non ho modificato il database."

  echo "1/3 Fermo Keycloak..."
  kc -n "$NS" scale "deploy/$DEP" --replicas=0 </dev/null >/dev/null || muori "arresto fallito, non ho toccato il database"
  aspetta_fermo || muori "Keycloak non risulta fermo: non tocco il database. Controlla e rilancia 'ritorna'."
  fallita="${db}_fallita_$(date +%Y%m%d%H%M%S)"
  prima="$fase"
  stato_scrivi FALLITA "$fallita"
  stato_scrivi FASE ritorno_db
  echo "2/3 Metto da parte il database aggiornato come $fallita e ripristino il dump..."
  if rinomina_db "$db" "$fallita" >/dev/null && crea_db "$db" && ripristina_in "$db" "$ruolo" "$dump" && ha_realm_arch "$db"; then
    stato_scrivi FASE ripristinato
    echo "RIPRISTINO OK"
    echo "3/3 Rimetto la versione di prima..."
    completa_ritorno
    return 0
  fi
  echo "Ripristino NON riuscito. Rimetto il database di prima del tentativo."
  if rimetti_database "$db" "$fallita"; then
    stato_scrivi FASE "$prima"
    kc -n "$NS" scale "deploy/$DEP" --replicas=1 </dev/null >/dev/null || muori "database a posto ma riaccensione fallita: rilancia 'ritorna'"
    muori "ritorno non riuscito: Keycloak è riacceso com'era prima di questo tentativo. Il dump è intatto: incolla l'output."
  fi
  muori "non trovo il database giusto. Keycloak resta fermo, niente è stato cancellato: incolla tutto l'output."
}

# ---------------------------------------------------------------------------------------------------------------------
cmd_segui() {
  echo "== segui: mostra la procedura in corso o l'ultimo resoconto."
  prepara_cartella
  if command -v "$TMUX_BIN" >/dev/null 2>&1 && "$TMUX_BIN" has-session -t "=$SESSIONE" 2>/dev/null; then
    "$TMUX_BIN" attach -t "=$SESSIONE"
    return 0
  fi
  local f p
  f=$(ls -1t "$DIR"/output-*.log 2>/dev/null | while IFS= read -r p; do if [ -s "$p" ]; then printf '%s' "$p"; break; fi; done)
  [ -n "$f" ] || { echo "Non c'è ancora nessun resoconto."; return 0; }
  cat "$f"
  p=$(cat "$DIR/in-corso/pid" 2>/dev/null)
  if [ -n "$p" ] && ps -p "$p" >/dev/null 2>&1; then echo "-----"; echo "La procedura è ANCORA IN CORSO: aspetta un minuto e rilancia 'segui'."; fi
}

cmd_pulisci() {
  echo "== pulisci: cancella copie, resoconti e database messi da parte. Dopo, NON si può più tornare indietro."
  prepara; blocca
  local fase f d n dbs R=""
  local -a file=() basi=()
  fase=$(stato_leggi FASE)
  case "$fase" in ''|aggiornato|ritornato|annullato) ;; *) muori "c'è un aggiornamento o un ritorno a metà ($fase): non cancello nulla" ;; esac
  [ "$fase" != aggiornato ] || [ "$(stato_leggi VERIFICATA)" = si ] || muori "l'aggiornamento non ha una verifica riuscita: non cancello la via di ritorno. Prima lancia 'verifica'."
  for f in "$DIR"/*.dump "$DIR"/*.parziale "$DIR"/deployment-prima-*.yaml "$DIR"/log-*.txt "$DIR"/output-*.log "$DIR"/stato.precedente-*; do
    [ -f "$f" ] && file+=("$f")
  done
  dbs=$(elenco_db) || muori "non leggo l'elenco dei database"
  while IFS= read -r d; do
    grep -q -E "^${DB}_(fallita|parziale|prova)_[0-9]{14}(_[0-9]+)?$" <<<"$d" || continue
    n=$(sql postgres "select count(*) from pg_stat_activity where datname = '$d'") || muori "non riesco a controllare se $d è in uso"
    if [ "$n" = 0 ]; then basi+=("$d"); else echo "Salto $d: è in uso"; fi
  done <<<"$dbs"
  [ $((${#file[@]} + ${#basi[@]})) -gt 0 ] || { echo "ESITO: OK, non c'è niente da cancellare."; return 0; }
  echo "File da cancellare:"; [ ${#file[@]} = 0 ] || printf '  %s\n' "${file[@]}"
  echo "Database da cancellare:"; [ ${#basi[@]} = 0 ] || printf '  %s\n' "${basi[@]}"
  echo "Il database in uso ($DB) non viene toccato."
  printf 'Per cancellare in modo definitivo scrivi CANCELLA: '; IFS= read -r R
  [ "$R" = CANCELLA ] || muori "annullato, non ho cancellato nulla"
  [ ${#file[@]} = 0 ] || rm -f "${file[@]}"
  if [ ${#basi[@]} -gt 0 ]; then
    for d in "${basi[@]}"; do sql postgres "DROP DATABASE \"$d\"" >/dev/null || muori "non ho cancellato il database $d"; done
  fi
  echo "ESITO: OK, cancellato."
}

# ---------------------------------------------------------------------------------------------------------------------
TOKEN=""
BASE=""
trap all_uscita EXIT
trap 'exit 130' INT TERM HUP
trap '' PIPE
case "${1:-}" in
  controlla) cmd_controlla ;;
  permessi) cmd_permessi ;;
  verifica) cmd_verifica ;;
  segui) cmd_segui ;;
  pulisci) cmd_pulisci ;;
  aggiorna|ritorna)
    if [ -z "${KC_AGG_PROTETTO:-}" ]; then in_sessione_protetta "$1"; else diventa_protetto; "cmd_$1"; fi ;;
  *) echo "uso: keycloak-aggiorna.sh controlla | aggiorna | permessi | verifica | ritorna | segui | pulisci"; exit 1 ;;
esac

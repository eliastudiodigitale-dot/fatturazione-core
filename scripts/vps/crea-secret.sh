#!/usr/bin/env bash
# Crea/aggiorna i Secret di fatturazione-core sul VPS. Lo lancia ELIA, in modo interattivo.
# I valori si digitano (non compaiono a schermo), non finiscono negli argomenti dei processi né nella history.
#
# Dal Mac:
#   scp scripts/vps/crea-secret.sh vps-se:/tmp/crea-secret.sh && ssh -t vps-se 'bash /tmp/crea-secret.sh api; rm -f /tmp/crea-secret.sh'
#   (oppure "offsite" al posto di "api" per il backup su Backblaze)
#
# api:     fatturazione-api-secrets  (token delle chiamate + chiavi Stripe/GoCardless/ClickUp/Telegram)
# offsite: fatturazione-offsite-secrets (Backblaze B2 + password di cifratura)
# offsite-telegram: fatturazione-offsite-telegram (solo TELEGRAM_BOT_TOKEN per l'avviso del CronJob offsite, #157.6). Il CronJob lo monta come file 0400 e lo passa a curl
#            dallo standard input: il token non compare mai negli argomenti di un processo. Secret separato da fatturazione-api-secrets, che dopo la 0.2.0 si svuota (#157.2).
# cifratura: fatturazione-cifratura (CHIAVE PRINCIPALE di cifratura, #157.3/#157.4: il servizio la legge da un file montato 0400, non da variabili).
#            Genera da solo una chiave casuale da 32 byte (kid 1) senza mai mostrarla. Rifiuta di sovrascrivere un Secret già esistente:
#            perdere o cambiare la chiave rende illeggibili i segreti salvati dal portale. Poi: scripts/vps/chiave-riserva.sh esporta (dal Mac).
# cifratura-nuova-chiave: aggiunge al Secret fatturazione-cifratura una chiave nuova (kid successivo) lasciando intatte le vecchie e il kid attivo,
#            per la rotazione (#161). Subito dopo rifare la copia di riserva (chiave-riserva.sh esporta) e poi attivare il kid dal portale.
# cifratura-togli-chiave <kid da togliere> <kid attivo del file>: toglie una chiave vecchia, dopo la ri-cifratura completa (il portale dice "Non più usata").
# Un campo lasciato vuoto non viene scritto (il servizio tiene spenta quella parte).
set -euo pipefail
umask 077

K=kubectl
if ! $K get ns >/dev/null 2>&1; then K="sudo k3s kubectl"; fi

TIPO="${1:-}"
case "$TIPO" in
  api) NOME=fatturazione-api-secrets ;;
  offsite) NOME=fatturazione-offsite-secrets ;;
  offsite-telegram) NOME=fatturazione-offsite-telegram ;;
  cifratura|cifratura-nuova-chiave|cifratura-togli-chiave) NOME=fatturazione-cifratura ;;
  *) echo "uso: crea-secret.sh api|offsite|offsite-telegram|cifratura|cifratura-nuova-chiave|cifratura-togli-chiave <kid da togliere> <kid attivo del file>"; exit 1 ;;
esac

# ---------------------------------------------------------------------------------------------------------------------
# Chiave principale: nessun valore stampato, nessun file su disco (solo variabili della shell e pipe), niente nei parametri dei comandi.
# ---------------------------------------------------------------------------------------------------------------------
if [ "$TIPO" = cifratura ] || [ "$TIPO" = cifratura-nuova-chiave ] || [ "$TIPO" = cifratura-togli-chiave ]; then
  if ! $K -n platform get secrets >/dev/null 2>&1; then K="sudo k3s kubectl"; fi
  # Esiste? Solo "not found" vale come "non esiste": ogni altro errore (RBAC, rete, kubectl) ferma lo script, non lo fa credere assente.
  ESISTE=0
  if ESITO=$($K -n platform get secret "$NOME" 2>&1 >/dev/null); then ESISTE=1
  elif ! printf '%s' "$ESITO" | grep -qiE 'notfound|not found'; then echo "impossibile controllare il Secret $NOME: $ESITO"; exit 1; fi
  nuova_chiave() { # 32 byte casuali in base64; si controlla che siano davvero 32. Chiamala sempre come: NK=$(nuova_chiave) || exit 1
    local k; k=$(openssl rand -base64 32) || return 1
    [ "$(printf '%s' "$k" | base64 -d | wc -c | tr -d ' ')" = 32 ] || { echo "generazione della chiave fallita" >&2; return 1; }
    printf '%s' "$k"
  }
  # Stesso formato del servizio (src/config.ts): CIFRATURA_CHIAVI = kid:base64 di 32 byte separati da virgola, CIFRATURA_KID_ATTIVO = uno dei kid. Contenuto nello standard input.
  valida_contenuto() {
    local c l a v n=0
    c=$(cat)
    [ "$(printf '%s\n' "$c" | wc -l | tr -d ' ')" = 2 ] || return 1
    l=$(printf '%s\n' "$c" | sed -n 's/^CIFRATURA_CHIAVI=//p'); a=$(printf '%s\n' "$c" | sed -n 's/^CIFRATURA_KID_ATTIVO=//p')
    [ -n "$l" ] && [ -n "$a" ] || return 1
    printf '%s' "$a" | grep -qE '^(0|[1-9][0-9]{0,9})$' || return 1
    for v in $(printf '%s' "$l" | tr ',' ' '); do
      printf '%s' "$v" | grep -qE '^(0|[1-9][0-9]{0,9}):[A-Za-z0-9+/_-]{43}=?$' || return 1
      n=$((n + 1))
    done
    [ "$n" -ge 1 ] || return 1
    printf '%s' "$l" | tr ',' '\n' | cut -d: -f1 | grep -qx "$a" || return 1
  }
  applica() { # contenuto nello standard input -> Secret (aggiorna); prima lo valida
    local c; c=$(cat)
    printf '%s\n' "$c" | valida_contenuto || { echo "contenuto non valido: annullato, il Secret non è stato toccato" >&2; return 1; }
    printf '%s\n' "$c" | $K -n platform create secret generic "$NOME" --from-file=cifratura=/dev/stdin --dry-run=client -o yaml | $K apply -f - >/dev/null
  }
  if [ "$TIPO" = cifratura ]; then
    if [ "$ESISTE" = 1 ]; then
      echo "Il Secret $NOME esiste già: NON lo sovrascrivo (si perderebbero i segreti salvati dal portale)."
      echo "Per aggiungere una chiave (rotazione): crea-secret.sh cifratura-nuova-chiave"
      echo "Per rimetterlo dalla copia di riserva: scripts/vps/chiave-riserva.sh ripristina (dal Mac)"
      exit 1
    fi
    NK=$(nuova_chiave) || exit 1
    [ -n "$NK" ] || { echo "generazione della chiave fallita"; exit 1; }
    CONT=$(printf 'CIFRATURA_CHIAVI=1:%s\nCIFRATURA_KID_ATTIVO=1\n' "$NK")
    unset NK
    printf '%s\n' "$CONT" | valida_contenuto || { echo "contenuto non valido: annullato, nessun Secret creato"; exit 1; }
    # create (non apply): se nel frattempo il Secret esiste, kubectl rifiuta da solo e non si sovrascrive mai nulla.
    if ! ERR=$(printf '%s\n' "$CONT" | $K -n platform create secret generic "$NOME" --from-file=cifratura=/dev/stdin 2>&1 >/dev/null); then
      echo "Secret non creato: $ERR"; exit 1
    fi
    unset CONT
    echo "Fatto: $NOME creato con la chiave 1 (attiva). La chiave non è stata mostrata."
    echo "ORA, dal Mac, la copia di riserva cifrata: cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh esporta"
    echo "Senza copia di riserva, perdere il Secret significa perdere tutti i segreti salvati dal portale."
  elif [ "$TIPO" = cifratura-togli-chiave ]; then
    # Toglie una chiave già non più usata (il portale dice "Non più usata: puoi toglierla dal file", Impostazioni > Sicurezza) e fissa il kid attivo del file.
    [ "$ESISTE" = 1 ] || { echo "Il Secret $NOME non esiste"; exit 1; }
    DAT="${2:-}"; ATT="${3:-}"
    case "$DAT$ATT" in ''|*[!0-9]*) echo "uso: crea-secret.sh cifratura-togli-chiave <kid da togliere> <kid attivo del file>"; exit 1 ;; esac
    [ -n "$DAT" ] && [ -n "$ATT" ] && [ "$DAT" != "$ATT" ] || { echo "servono due kid diversi: da togliere e attivo del file"; exit 1; }
    ATTUALE=$($K -n platform get secret "$NOME" -o jsonpath='{.data.cifratura}' | base64 -d)
    LISTA=$(printf '%s\n' "$ATTUALE" | sed -n 's/^CIFRATURA_CHIAVI=//p')
    printf '%s' "$LISTA" | tr ',' '\n' | cut -d: -f1 | grep -qx "$DAT" || { echo "il kid $DAT non è nel Secret"; exit 1; }
    RESTA=$(printf '%s' "$LISTA" | tr ',' '\n' | grep -v "^$DAT:" | paste -sd, -)
    printf '%s' "$RESTA" | tr ',' '\n' | cut -d: -f1 | grep -qx "$ATT" || { echo "il kid attivo $ATT non è tra le chiavi che restano"; exit 1; }
    printf 'Togliere la chiave %s dal Secret (kid attivo del file: %s)? Verifica prima nel portale che sia "Non più usata". Scrivi SI: ' "$DAT" "$ATT"; read -r R
    [ "$R" = "SI" ] || { echo "annullato"; exit 1; }
    printf 'CIFRATURA_CHIAVI=%s\nCIFRATURA_KID_ATTIVO=%s\n' "$RESTA" "$ATT" | applica || exit 1
    unset ATTUALE LISTA RESTA
    echo "Fatto: chiave $DAT tolta da $NOME. Il servizio la dimentica al riavvio: kubectl -n platform rollout restart deployment/fatturazione-core"
    echo "Rifai la copia di riserva, dal Mac: cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh esporta"
  else
    [ "$ESISTE" = 1 ] || { echo "Il Secret $NOME non esiste: prima crea-secret.sh cifratura"; exit 1; }
    ATTUALE=$($K -n platform get secret "$NOME" -o jsonpath='{.data.cifratura}' | base64 -d)
    LISTA=$(printf '%s\n' "$ATTUALE" | sed -n 's/^CIFRATURA_CHIAVI=//p')
    ATTIVO=$(printf '%s\n' "$ATTUALE" | sed -n 's/^CIFRATURA_KID_ATTIVO=//p')
    [ -n "$LISTA" ] && [ -n "$ATTIVO" ] || { echo "il Secret non ha la forma attesa: annullato"; exit 1; }
    MAX=$(printf '%s' "$LISTA" | tr ',' '\n' | cut -d: -f1 | sort -n | tail -1)
    case "$MAX" in ''|*[!0-9]*) echo "kid non riconosciuti: annullato"; exit 1 ;; esac
    NUOVO=$((MAX + 1))
    NK=$(nuova_chiave) || exit 1
    [ -n "$NK" ] || { echo "generazione della chiave fallita"; exit 1; }
    printf 'CIFRATURA_CHIAVI=%s,%s:%s\nCIFRATURA_KID_ATTIVO=%s\n' "$LISTA" "$NUOVO" "$NK" "$ATTIVO" | applica || exit 1
    unset ATTUALE LISTA NK
    echo "Fatto: aggiunta la chiave $NUOVO a $NOME (kid attivo del file invariato: $ATTIVO). Le chiavi non sono state mostrate."
    echo "1) SUBITO la copia di riserva, dal Mac: cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh esporta"
    echo "2) Entro circa un minuto il servizio rileva la chiave nuova; poi, dal portale: Impostazioni > Sicurezza > scegli la chiave $NUOVO > Attiva e ri-cifra."
  fi
  exit 0
fi

if $K -n platform get secret "$NOME" >/dev/null 2>&1; then
  printf 'Il secret %s esiste già. Sovrascriverlo? (scrivi SI) ' "$NOME"; read -r R
  [ "$R" = "SI" ] || { echo "annullato"; exit 1; }
fi

F=$(mktemp)
trap 'rm -f "$F"' EXIT

chiedi() { # nome, descrizione
  local v
  printf '%s\n  %s: ' "$1" "$2"
  IFS= read -rs v; echo
  [ -n "$v" ] && printf '%s=%s\n' "$1" "$v" >> "$F"
  return 0
}

if [ "$TIPO" = api ]; then
  for n in N8N_TOKEN DASHBOARD_TOKEN OWNER_TOKEN; do printf '%s=%s\n' "$n" "$(openssl rand -hex 32)" >> "$F"; done
  echo "Token N8N/DASHBOARD/OWNER generati (64 caratteri casuali ciascuno)."
  echo "Ora incolla le chiavi dei servizi. Invio a vuoto = salta."
  chiedi STRIPE_WEBHOOK_SECRET "Stripe > Developers > Webhooks > endpoint > Signing secret (whsec_...)"
  chiedi STRIPE_API_KEY "Stripe > chiave RISTRETTA in sola lettura (rk_live_...)"
  chiedi GC_WEBHOOK_SECRET "GoCardless > Developers > Webhook endpoint > Secret"
  chiedi GC_API_TOKEN "GoCardless > Developers > Access token in sola lettura"
  # Token ClickUp: copiato lato server dal secret già esistente (scelta di Elia), senza mai mostrarlo.
  printf 'CLICKUP_TOKEN\n  Copio il token ClickUp da archportal002/archportal002-secrets? (s = sì, n = lo incollo io) '; read -r R
  if [ "$R" = "s" ]; then
    V=$($K -n archportal002 get secret archportal002-secrets -o jsonpath='{.data.CLICKUP_API_TOKEN}' | base64 -d)
    [ -n "$V" ] && printf 'CLICKUP_TOKEN=%s\n' "$V" >> "$F" && echo "  copiato." || echo "  NON trovato: lo salto."
    unset V
  else
    chiedi CLICKUP_TOKEN "ClickUp > token personale (pk_...)"
  fi
  chiedi TELEGRAM_BOT_TOKEN "Telegram > token dato da @BotFather"
elif [ "$TIPO" = offsite-telegram ]; then
  echo "Token del bot Telegram per l'avviso del backup offsite. Il token è obbligatorio: se non lo vuoi, non creare il Secret (l'avviso resta spento)."
  chiedi TELEGRAM_BOT_TOKEN "Telegram > token dato da @BotFather (lo stesso del servizio, o un bot a parte)"
  [ -s "$F" ] || { echo "token vuoto: nessun Secret creato"; exit 1; }
else
  chiedi B2_ACCOUNT_ID "Backblaze > Application Key > keyID"
  chiedi B2_APP_KEY "Backblaze > Application Key > applicationKey"
  chiedi B2_BUCKET "Backblaze > nome del bucket (es. fatturazione-backup-elia)"
  chiedi CRYPT_PASSWORD "Password di cifratura 1 (salvala nel password manager: senza, i backup sono illeggibili)"
  chiedi CRYPT_SALT "Password di cifratura 2 (idem)"
fi

$K -n platform create secret generic "$NOME" --from-env-file="$F" --dry-run=client -o yaml | $K apply -f -
echo
echo "Fatto: $NOME. Chiavi scritte:"
cut -d= -f1 "$F" | sed 's/^/  - /'

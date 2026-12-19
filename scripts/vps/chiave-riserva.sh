#!/usr/bin/env bash
# Copia di riserva della chiave principale di cifratura (#157.3, #160). Si lancia dal MAC; lavora sul VPS via ssh (alias vps-se, docs/VPS.md).
#
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh esporta
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh verifica  [file]
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh ripristina [file]
#
# esporta    legge il Secret fatturazione-cifratura sul VPS, lo cifra con una passphrase (chiesta nascosta, due volte) e porta sul Mac il file cifrato
#            in ~/chiavi-riserva/ (cartella 0700, file 0600). Poi va caricato anche su B2 (guida docs/sicurezza/chiave-principale.md).
# verifica   decifra il file con la passphrase e controlla che coincida con il Secret del VPS, senza mostrare nulla della chiave. Va fatta dopo ogni esporta e ogni anno.
# ripristina ricrea il Secret fatturazione-cifratura dal file cifrato (chiede la passphrase). Rifiuta di sovrascrivere un Secret diverso senza la scritta SI.
#
# Sicurezza: la chiave in chiaro sta solo in una pipe (RAM), mai in un file né nei parametri di un comando; la passphrase passa da un descrittore di file
# (openssl -pass fd:3), mai dalla riga di comando. La cifratura e la decifratura avvengono sul VPS (il sudo ha bisogno di un terminale per la password),
# il file cifrato viaggia con scp. Il file cifrato è inutile senza la passphrase: custodiscila a mano, nel password manager, MAI nel repo né sul VPS.
# Cifratura: openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt (disponibile su macOS e Ubuntu). Non autenticata: l'integrità la controlla `verifica`.
set -euo pipefail
umask 077

NS=platform
SEGRETO=fatturazione-cifratura
CHIAVE=cifratura          # nome della voce dentro il Secret (il file montato si chiama così)
ITER=600000

# ---------------------------------------------------------------------------------------------------------------------
# Parte che gira SUL VPS: `bash chiave-riserva.sh --vps <azione> <file>`
# ---------------------------------------------------------------------------------------------------------------------
if [ "${1:-}" = "--vps" ]; then
  AZIONE="${2:-}"; FILE="${3:-}"
  K=kubectl
  if ! $K -n "$NS" get secrets >/dev/null 2>&1; then K="sudo k3s kubectl"; fi

  hash256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -c1-64; else shasum -a 256 | cut -c1-64; fi; }
  # Contenuto del Secret (chiave in chiaro: solo in pipe). Fallisce se manca o non ha la forma attesa.
  leggi_secret() { $K -n "$NS" get secret "$SEGRETO" -o jsonpath="{.data.$CHIAVE}" | base64 -d; }
  forma_ok() { # legge tutto lo standard input una volta sola (due grep di fila sullo stesso flusso perderebbero i dati)
    local c; c=$(cat)
    printf '%s\n' "$c" | grep -q '^CIFRATURA_CHIAVI=' && printf '%s\n' "$c" | grep -q '^CIFRATURA_KID_ATTIVO='
  }
  chiedi_passphrase() { # $1 = "conferma" per chiederla due volte
    local a b
    printf 'Passphrase della copia di riserva (non si vede): '; IFS= read -rs a; echo
    [ "${#a}" -ge 12 ] || { echo "troppo corta: almeno 12 caratteri (meglio una frase lunga)"; exit 1; }
    if [ "${1:-}" = conferma ]; then
      printf 'Ripetila: '; IFS= read -rs b; echo
      [ "$a" = "$b" ] || { echo "le due passphrase non coincidono: annullato"; exit 1; }
    fi
    PASS="$a"
  }
  decifra() { openssl enc -d -aes-256-cbc -pbkdf2 -iter "$ITER" -in "$FILE" -pass fd:3 3< <(printf '%s' "$PASS") 2>/dev/null; }

  case "$AZIONE" in
    esporta)
      leggi_secret | forma_ok || { echo "il Secret $SEGRETO non esiste o non ha la forma attesa: annullato"; exit 1; }
      chiedi_passphrase conferma
      leggi_secret | openssl enc -aes-256-cbc -pbkdf2 -iter "$ITER" -salt -pass fd:3 -out "$FILE" 3< <(printf '%s' "$PASS")
      # Prova subito: il file si decifra e coincide con il Secret.
      A=$(printf '%s\n' "$(decifra)" | hash256); B=$(printf '%s\n' "$(leggi_secret)" | hash256)
      [ "$A" = "$B" ] || { rm -f "$FILE"; echo "ERRORE: il file cifrato non coincide con il Secret: annullato"; exit 1; }
      echo "ESITO: OK copia cifrata creata e riletta (impronta ${A:0:12})"
      ;;
    verifica)
      chiedi_passphrase
      CONT=$(decifra) || { echo "ESITO: FALLITO passphrase sbagliata o file danneggiato"; exit 1; }
      printf '%s\n' "$CONT" | forma_ok || { echo "ESITO: FALLITO il file si apre ma non ha la forma di una chiave (passphrase sbagliata?)"; exit 1; }
      A=$(printf '%s\n' "$CONT" | hash256); B=$(printf '%s\n' "$(leggi_secret)" | hash256)
      if [ "$A" = "$B" ]; then echo "ESITO: OK la copia coincide con il Secret del VPS (impronta ${A:0:12})"
      else echo "ESITO: DIVERSA la copia NON coincide con il Secret del VPS (chiave aggiunta o cambiata dopo la copia? rifai: chiave-riserva.sh esporta)"; exit 2; fi
      ;;
    ripristina)
      chiedi_passphrase
      CONT=$(decifra) || { echo "ESITO: FALLITO passphrase sbagliata o file danneggiato"; exit 1; }
      printf '%s\n' "$CONT" | forma_ok || { echo "ESITO: FALLITO il file si apre ma non ha la forma di una chiave (passphrase sbagliata?)"; exit 1; }
      if $K -n "$NS" get secret "$SEGRETO" >/dev/null 2>&1; then
        A=$(printf '%s\n' "$CONT" | hash256); B=$(printf '%s\n' "$(leggi_secret)" | hash256)
        if [ "$A" = "$B" ]; then echo "Il Secret $SEGRETO esiste già ed è identico alla copia: niente da fare."; exit 0; fi
        printf 'Il Secret %s esiste ed è DIVERSO dalla copia. Sovrascriverlo? (scrivi SI) ' "$SEGRETO"; read -r R
        [ "$R" = "SI" ] || { echo "annullato"; exit 1; }
      fi
      printf '%s\n' "$CONT" | $K -n "$NS" create secret generic "$SEGRETO" --from-file="$CHIAVE"=/dev/stdin --dry-run=client -o yaml | $K apply -f - >/dev/null
      echo "ESITO: OK Secret $SEGRETO ripristinato. Riavvia il servizio: kubectl -n $NS rollout restart deployment/fatturazione-core"
      ;;
    *) echo "azione sconosciuta"; exit 1 ;;
  esac
  exit 0
fi

# ---------------------------------------------------------------------------------------------------------------------
# Parte che gira sul MAC: copia lo script sul VPS, lo lancia con un terminale (per sudo e per la passphrase), porta il file e pulisce.
# ---------------------------------------------------------------------------------------------------------------------
VPS="${VPS:-vps-se}"
AZIONE="${1:-}"
CARTELLA="$HOME/chiavi-riserva"
REMOTO_SCRIPT="chiave-riserva-vps.sh"
REMOTO_FILE="chiave-riserva-vps.enc"

uso() { echo "uso: chiave-riserva.sh esporta | verifica [file] | ripristina [file]"; exit 1; }
trovane_una() { ls -1t "$CARTELLA"/fatturazione-cifratura-*.enc 2>/dev/null | head -1 || true; }
pulisci_vps() { ssh "$VPS" "rm -f ~/$REMOTO_SCRIPT ~/$REMOTO_FILE" >/dev/null 2>&1 || true; }

case "$AZIONE" in
  esporta)
    mkdir -p "$CARTELLA"; chmod 700 "$CARTELLA"
    DEST="$CARTELLA/fatturazione-cifratura-$(date +%Y%m%d-%H%M%S).enc"
    scp -q "$0" "$VPS:$REMOTO_SCRIPT"
    trap pulisci_vps EXIT
    ssh -t "$VPS" "bash ~/$REMOTO_SCRIPT --vps esporta ~/$REMOTO_FILE"
    scp -q "$VPS:$REMOTO_FILE" "$DEST"; chmod 600 "$DEST"
    echo
    echo "File cifrato sul Mac: $DEST"
    echo "Prossimi passi (guida docs/sicurezza/chiave-principale.md): 1) scripts/vps/chiave-riserva.sh verifica  2) copia anche su B2  3) segna la passphrase nel password manager."
    ;;
  verifica|ripristina)
    FILE="${2:-$(trovane_una)}"
    [ -n "$FILE" ] && [ -f "$FILE" ] || { echo "nessun file di riserva trovato in $CARTELLA: indicane uno come secondo argomento"; exit 1; }
    scp -q "$0" "$VPS:$REMOTO_SCRIPT"
    scp -q "$FILE" "$VPS:$REMOTO_FILE"
    trap pulisci_vps EXIT
    echo "File: $FILE"
    ssh -t "$VPS" "bash ~/$REMOTO_SCRIPT --vps $AZIONE ~/$REMOTO_FILE"
    ;;
  *) uso ;;
esac

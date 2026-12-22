# Chiave principale di cifratura: file, copia di riserva e rotazione (#157.3-#157.5, #160, #161)

Cosa protegge: tutti i segreti che salvi da Impostazioni > Variabili (chiavi di ClickUp, Stripe, GoCardless, Brevo, Telegram) stanno nel database cifrati con questa chiave. Senza la chiave non si leggono più: per questo esiste la copia di riserva. Niente in questa guida mostra una chiave: i comandi la generano e la spostano senza stamparla.

## Come funziona

- La chiave principale è un file di due righe nel Secret k8s `fatturazione-cifratura` (voce `cifratura`), montato nel pod come file di sola lettura `/run/secrets/fatturazione/cifratura` (permessi 0400, `k8s/app.yaml`). Non è più una variabile d'ambiente.
  ```
  CIFRATURA_CHIAVI=1:<32 byte casuali in base64>[,2:<...>]
  CIFRATURA_KID_ATTIVO=1
  ```
- Ogni chiave ha un numero (kid). Ogni valore cifrato nel DB dichiara con quale kid è stato cifrato. Il file può avere più chiavi insieme (anello): serve alla rotazione.
- All'avvio il servizio controlla i permessi del file. Se il file è leggibile da altri, o scrivibile dal gruppo, **non parte** (fail closed, `src/chiave-file.ts`): non ripiega sulle variabili d'ambiente. Con k8s il file ha gruppo 65532 e permessi 0440 per via di `fsGroup` (serve perché l'utente 65532 non è root): è accettato solo il gruppo del servizio.
- Le variabili `CIFRATURA_CHIAVI` e `CIFRATURA_KID_ATTIVO` nell'ambiente valgono solo se il file non c'è (locale e prove); in produzione il servizio lo scrive nel log come avviso. `CIFRATURA_FILE` cambia il percorso del file (solo se serve).
- Il kid attivo è quello scelto dal portale (Impostazioni > Sicurezza), salvato nella tabella `impostazioni` con la chiave `cifratura.kid_attivo`; se non c'è, vale `CIFRATURA_KID_ATTIVO` del file. Non servono migrazioni.
- Il servizio non scrive sul cluster (#54.1): le chiavi nel Secret le cambi tu, con gli script qui sotto.

## 1. Prima installazione (nel rilascio 0.2.0, PRIMA del deploy)

Il pod non parte se il Secret `fatturazione-cifratura` non esiste: è voluto (nessun avvio senza chiave per sbaglio). Ordine: Secret, copia di riserva, poi deploy.

1. Crea il Secret (VPS; la chiave si genera lì e non viene mostrata). Dal Mac:
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/crea-secret.sh vps-se:/tmp/crea-secret.sh && ssh -t vps-se 'bash /tmp/crea-secret.sh cifratura; rm -f /tmp/crea-secret.sh'
   ```
   Se il Secret esiste già lo script si rifiuta di toccarlo.
2. Copia di riserva cifrata, subito (Mac; chiede due volte la passphrase, almeno 12 caratteri, e la password sudo del VPS se serve):
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh esporta
   ```
   Crea `~/chiavi-riserva/fatturazione-cifratura-<data>.enc` (cartella 0700, file 0600).
3. Prova che la copia si apre e coincide con il Secret (Mac, stessa passphrase):
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh verifica
   ```
   Deve finire con `ESITO: OK la copia coincide con il Secret del VPS`.
4. Metti la passphrase nel password manager (una frase lunga; senza passphrase la copia è inutile). Mai nel repo, mai sul VPS.
5. Copia il file `.enc` anche su B2 (#160): dalla console web di Backblaze, nel bucket dei backup, cartella `chiave-riserva/`, comando "Upload". Il file è già cifrato con la tua passphrase: non serve altro. [DA VERIFICARE: con Object Lock sul bucket il file non si può cancellare per il periodo di blocco; va bene, ma conviene una cartella dedicata.] Tieni una seconda copia fuori dal Mac (chiavetta o disco esterno).
6. Dopo il deploy controlla che il servizio abbia letto il file (VPS, sola lettura):
   ```
   sudo k3s kubectl -n platform logs deploy/fatturazione-core --tail=200 | grep -E '"cifraturaOrigine"|cifratura_da_ambiente|CIFRATURA_FILE'
   ```
   Deve comparire `"cifraturaOrigine":"file"`. Se il pod non parte e il log dice `CIFRATURA_FILE: rifiutato` o `non leggibile`, i permessi del volume non sono quelli attesi: controlla modo e gruppo del file (sola lettura, VPS):
   ```
   sudo sh -c 'ls -lnL /var/lib/kubelet/pods/*/volumes/kubernetes.io~secret/cifratura/'
   ```
   Atteso: `-r--r-----` (0440) con gruppo 65532, oppure `-r--------`. [DA VERIFICARE su k3s: modo e proprietario reali con `fsGroup: 65532`; se il percorso del kubelet è diverso, `ps aux | grep kubelet`.]
7. Dopo il rilascio: nessun segreto con `CIFRATURA_*` deve restare in `fatturazione-api-secrets` (non c'erano).

## 2. Ripristino (se il Secret si perde o si rovina)

Dal Mac, con la passphrase:
```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh ripristina
```
(usa l'ultimo file in `~/chiavi-riserva/`; per un altro file: `scripts/vps/chiave-riserva.sh ripristina /percorso/del/file.enc`, per esempio quello scaricato da B2). Poi riavvia il servizio (VPS):
```
sudo k3s kubectl -n platform rollout restart deployment/fatturazione-core
```
Se il servizio ha avvisato "Chiave principale di cifratura mancante" (avviso critico nel portale e su Telegram), è questa la procedura. I valori non toccati restano nel DB: tornata la chiave, si leggono di nuovo.

Prova di ripristino: una volta all'anno, e dopo ogni rotazione, `chiave-riserva.sh verifica`. Una copia mai provata non è una copia.

## 3. Rotazione della chiave (#161)

Quando: sospetto di fuga, uscita di un collaboratore con accesso al VPS, o a scadenza che deciderai tu (suggerito: una volta l'anno). Il servizio non scrive sul cluster: la chiave nuova la aggiungi tu al file; dal portale la attivi e parte la ri-cifratura.

1. Aggiungi una chiave nuova (VPS, la vecchia e il kid attivo del file restano; la chiave nuova non viene mostrata). Dal Mac:
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/crea-secret.sh vps-se:/tmp/crea-secret.sh && ssh -t vps-se 'bash /tmp/crea-secret.sh cifratura-nuova-chiave; rm -f /tmp/crea-secret.sh'
   ```
2. SUBITO la copia di riserva aggiornata (altrimenti la copia non ha la chiave nuova):
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh esporta
   ```
   poi `chiave-riserva.sh verifica`, e carica il nuovo `.enc` anche su B2 (passo 5 della prima installazione).
3. Nel portale: Impostazioni > Sicurezza. Entro circa un minuto (il kubelet aggiorna il file montato) la chiave nuova compare tra le chiavi disponibili; non serve riavviare. Scegli la chiave nuova e premi "Attiva e ri-cifra" (chiede l'OTP). Da quel momento i segreti nuovi usano la chiave nuova e quelli già salvati vengono convertiti in background, a lotti. La pagina mostra l'avanzamento; se il servizio si riavvia, riprende da solo. A fine lavoro arriva un avviso (Gestione > Avvisi).
4. **Non togliere una chiave che serve ancora per l'archivio su B2.** Ogni copia del registro su Backblaze è chiusa con la chiave che era attiva quel giorno, e resta lì 12 mesi senza che nessuno possa modificarla o riscriverla (Object Lock). La ri-cifratura converte i segreti nel database, non quei file: se togli la chiave vecchia, quelle copie non si aprono più. Per questo la pagina Sicurezza, per una chiave usata dall'archivio, dice "Serve per l'archivio su B2 fino al <data>" (12 mesi più 7 giorni dall'ultimo file): fino a quella data lasciala nel file. Conserva anche la copia di riserva che la contiene.
   Solo quando la pagina dice, per la vecchia chiave, "Non più usata: puoi toglierla dal file" (0 valori e nessun file su B2 da conservare), toglila e fissa il kid attivo del file (VPS). Esempio: togliere il kid 1 e lasciare attivo il 2. Dal Mac:
   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/crea-secret.sh vps-se:/tmp/crea-secret.sh && ssh -t vps-se 'bash /tmp/crea-secret.sh cifratura-togli-chiave 1 2; rm -f /tmp/crea-secret.sh'
   ```
   Poi riavvia il servizio così dimentica la vecchia chiave (VPS):
   ```
   sudo k3s kubectl -n platform rollout restart deployment/fatturazione-core
   ```
5. Rifai la copia di riserva (`chiave-riserva.sh esporta`, `verifica`, B2). Se vuoi tenere anche la vecchia copia, tienila: contiene la chiave tolta e non serve più, ma non fa danni.

Se qualcosa va storto a metà: i valori non convertiti restano leggibili con la vecchia chiave finché non la togli dal file; "Attiva e ri-cifra" si può ripetere (è idempotente: tocca solo i valori che non hanno ancora il kid attivo). Un valore cifrato con una chiave che non è nel file non viene toccato e genera un avviso critico.

## 4. Cosa non è coperto

- Un attaccante con accesso root al VPS legge il file e la memoria: rischio accettato (#155).
- I valori in `impostazioni` (non segrete) non sono cifrati: la ri-cifratura riguarda solo la tabella `segreti`. Nessun valore cifrato vive in `impostazioni` oggi; se un domani ci sarà, la rotazione andrà estesa.
- La cifratura di una copia di riserva con `openssl enc` non è autenticata: l'integrità la dà `verifica` (confronto dell'impronta con il Secret). Passphrase debole = copia debole: usa una frase lunga.
- Due repliche del servizio non sono previste (Deployment con una replica, strategia Recreate): il kid attivo cambiato dal portale vale subito solo nel pod che riceve la richiesta; con una sola replica non è un problema.

## [DA VERIFICARE]

- Modo e proprietario del file montato su k3s con `fsGroup: 65532` (passo 6 della prima installazione).
- `openssl enc -pbkdf2 -iter 600000` sull'openssl del VPS (provato qui su macOS con LibreSSL 3.3.6, round-trip riuscito; Ubuntu 24.04 ha OpenSSL 3).
- `kubectl create secret ... --from-file=cifratura=/dev/stdin` sul k3s del VPS (provato solo con un kubectl finto).
- Ritardo con cui il kubelet aggiorna il file dopo la modifica del Secret (di solito entro 1-2 minuti); se non compare, riavvia il servizio.
- Interfaccia della pagina Sicurezza mai provata in browser.

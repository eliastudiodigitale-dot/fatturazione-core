> STORICO, NON ESEGUIRE: guida del rilascio 0.2.0, concluso il 2026-12-24. Per i rilasci di oggi vale `docs/deploy.manifest.md`.

# Rilascio 0.2.0 di fatturazione-core

Lo esegue solo Elia, dal Mac. Nessun comando parte da solo: niente CI, niente hook. **Un passo alla volta**: lancia il comando, copia tutto l'output in chat, aspetta la risposta, poi il passo dopo. Se qualcosa non è come l'esito atteso, fermati.

Stato di partenza: sul VPS gira `fatturazione-core:0.1.4` (namespace `platform`). Migrazioni applicate: 001-004 e 006. Da applicare: 005, 007, 008 e 010. La 011 non entra in questo rilascio (#170).

**Questa guida e gli script nuovi non sono mai stati eseguiti sul VPS** [DA VERIFICARE]. La prima volta leggi ogni output.

## Regole che valgono sempre
- Tutti i comandi si lanciano dal **Mac**, nel Terminale, così come sono scritti, con **WireGuard acceso** (`ssh vps-se` passa da lì).
- Il VPS chiede la password di `sudo`, anche più volte: è normale. Mentre la scrivi non si vede.
- **Mai** lanciare `crea-secret.sh api`: rigenera i token di n8n, portale e owner e rompe i collegamenti.
- **Mai** incollare in chat chiavi, token o password. Gli script non ne stampano.
- **Dal passo 3 al passo 10 niente commit, pull o modifiche nella cartella del progetto**: l'immagine preparata vale solo per quel commit.
- Dopo il passo 9B (migrazione 007) il programma vecchio (0.1.4) **non assegna più numeri**: dal 9B al passo 10 vai di seguito, senza pause, e nel frattempo non emettere documenti e non premere Inviapf.

## Prima di cominciare (preparazione)
| Cosa | Dove è spiegata |
|---|---|
| Keycloak portato alla 26.8.x (passo E) | `docs/sicurezza/vps-2026-12-19.md` |
| Realm `p-gestione`, utenti, client del portale e prova 12.1 | `docs/keycloak-mfa.md`, passi 0-10, 12.1, 12.1b e 12.2 |
| Realm e client del portale hanno lo stesso nome, `p-gestione`, ma si creano in due punti diversi della console (#181) | `docs/keycloak-mfa.md`, passo 1 (realm) e passo 6.1 (client) |
| Versione 0.2.0 in `package.json`, regola di rete verso Keycloak pubblico in `k8s/networkpolicy.yaml` e voci `BREVO_SMTP_*`/`BREVO_MITTENTE_*` tolte dal catalogo (#153), committate e inviate (`git push`, lo fai tu) | finché mancano, il passo 3 si ferma da solo |
| Docker Desktop acceso sul Mac (per i test e per l'immagine) | |
| La 011 (copia del registro su B2) non entra in questo rilascio (#170): l'export non è pronto e il bucket B2 non esiste ancora | `docs/migrazione-011.md` |

I passi 1, 2, 4, 5 e 6 si possono fare anche prima del passo 3: non dipendono dal commit.

---

## Passo 1. Confrontare la configurazione
- **Cosa fa:** confronta le impostazioni non segrete del VPS con quelle del repo. Sola lettura.
- **Perché:** il rilascio sostituisce quelle del VPS; non devi perdere valori.
- **Rischio:** nessuno.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/confronta-config.sh
```

**Esito atteso** (solo nomi, mai valori): `valore diverso` per `STRIPE_BUSINESS_PER_ACCOUNT` e `GC_BUSINESS_PREDEFINITO` (diventano gli id degli spazi ClickUp; `serrandasu.it` esce); `solo nel repo` per `KEYCLOAK_*`, `DASHBOARD_URL_BASE`, `CLICKUP_LIST_ID_CLIENTI`, `CLICKUP_CLIENTI_CAMPO_*`, `PROFORME_FLUSSO_ATTIVO`, `FATTURE_SCANNER_ATTIVO`; poi `voci uguali: ...` ed `ESITO: OK`. **Nessuna riga `solo nel cluster`** e nessun altro `valore diverso`: se ce ne sono, fermati.

**Cosa incollare:** tutto. **Tornare indietro:** non serve.

## Passo 2. Salvare la configurazione attuale
- **Cosa fa:** copia sul VPS le impostazioni di oggi.
- **Perché:** per poterle rimettere. **Rischio:** nessuno.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'umask 077; mkdir -p ~/rilascio-backup && sudo k3s kubectl -n platform get configmap fatturazione-core-config -o yaml > ~/rilascio-backup/configmap-prima.yaml && ls -l ~/rilascio-backup/configmap-prima.yaml'
```

**Esito atteso:** una riga con il file e una dimensione maggiore di zero. **Tornare indietro:** non serve.

## Passo 3. Preparare la versione nuova (senza attivarla)
- **Cosa fa:** controlla che la cartella sia uguale a quella su GitHub, lancia i test, costruisce l'immagine 0.2.0 e la carica sul VPS. Il servizio in funzione non cambia.
- **Perché:** è la parte lenta; va fatta prima di toccare il database.
- **Rischio:** nessuno per il servizio. Richiede Docker acceso e parecchi minuti.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.0 prepara
```

**Esito atteso:** `ESITO: OK prepara 0.2.0 (commit ...)`. **Cosa incollare:** le ultime 30 righe (o l'errore). **Tornare indietro:** non serve.

## Passo 4. Chiave di cifratura e copia di riserva
- **Cosa fa:** crea sul VPS la chiave che protegge le chiavi salvate dal portale, poi ne fa una copia cifrata con una passphrase scelta da te.
- **Perché:** senza la chiave il programma nuovo non parte (#157, #160).
- **Rischio:** se perdi chiave e copia, i segreti salvati dal portale non si leggono più. La passphrase va nel password manager.

**4A.** Creare la chiave (se esiste già, lo script si rifiuta di toccarla):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/crea-secret.sh vps-se:/tmp/crea-secret.sh && ssh -t vps-se 'bash /tmp/crea-secret.sh cifratura; r=$?; rm -f /tmp/crea-secret.sh; exit $r'
```

**4B.** Copia di riserva (chiede due volte la passphrase, almeno 12 caratteri):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh esporta
```

**4C.** Prova che la copia si apre:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/vps/chiave-riserva.sh verifica
```

**Esito atteso:** `Fatto: fatturazione-cifratura creato...`, poi `ESITO: OK copia cifrata...`, poi `ESITO: OK la copia coincide con il Secret del VPS`. Poi carica il file `.enc` su B2 (`docs/sicurezza/chiave-principale.md`, sezione 1, punto 5). **Cosa incollare:** le righe con `ESITO` o `Fatto`. **Tornare indietro:** la chiave nuova non è usata da nulla finché non fai il passo 10.

## Passo 5. Segreto per l'avviso del backup offsite
- **Cosa fa:** salva a parte il token del bot Telegram, usato solo dall'avviso di backup fallito. Lo scrivi tu, non si vede.
- **Perché:** il token non deve comparire nella riga di comando (#157.6). **Rischio:** basso.
- **Dove si prende il token:** in Telegram, da @BotFather (`/mybots` > il bot > **API Token**). **Non revocarlo** (niente **Revoke current token**): il servizio in funzione smetterebbe di avvisare.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/crea-secret.sh vps-se:/tmp/crea-secret.sh && ssh -t vps-se 'bash /tmp/crea-secret.sh offsite-telegram; r=$?; rm -f /tmp/crea-secret.sh; exit $r'
```

**Esito atteso:** `Fatto: fatturazione-offsite-telegram` e il nome `TELEGRAM_BOT_TOKEN`. **Cosa incollare:** le righe dopo aver scritto il token (il token non compare). **Tornare indietro:** non serve.

## Passo 6. Segreti del login del portale
- **Cosa fa:** aggiunge due valori al Secret esistente, senza toccare gli altri: il segreto del client Keycloak (lo incolli) e il segreto di sessione (premi Invio: lo genera il VPS).
- **Perché:** senza tutti e due il programma nuovo non parte. **Rischio:** un segreto del client sbagliato fa fallire il login, non la numerazione.

Il segreto del client si legge in Keycloak: realm `p-gestione` > Clients > `p-gestione` > Credentials. Per aprire la console servono **WireGuard acceso** e la riga in `/etc/hosts`: `docs/keycloak-mfa.md`, passo 0 (la riga si toglie poi col passo 14).

Lo script chiede due valori, uno alla volta:
1. `KEYCLOAK_CLIENT_SECRET`: incollalo. Qui Invio a vuoto **salta** il valore (resta com'è).
2. `DASHBOARD_SESSION_SECRET`: premi Invio. Qui Invio **genera** un valore a caso sul VPS.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/imposta-chiavi-crm.sh vps-se:/tmp/imposta-chiavi-crm.sh && ssh -t vps-se 'bash /tmp/imposta-chiavi-crm.sh; r=$?; rm -f /tmp/imposta-chiavi-crm.sh; exit $r'
```

**Esito atteso:** `impostata: KEYCLOAK_CLIENT_SECRET`, `impostata: DASHBOARD_SESSION_SECRET`, `Chiavi salvate nel Secret`. **Cosa incollare:** le righe `impostata:` e l'ultima. **Tornare indietro:** lo 0.1.4 ignora questi due valori.

## Passo 7. Controllare che sia tutto pronto
- **Cosa fa:** controlla sul VPS che l'immagine e i segreti ci siano (solo i nomi). Sola lettura.
- **Perché:** dopo le migrazioni non c'è tempo per scoprire che manca qualcosa. **Rischio:** nessuno.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.0 controlla
```

**Esito atteso:** `ESITO: OK controlla 0.2.0`. Se vedi `MANCA ...`, torna al passo che crea quel segreto. **Cosa incollare:** tutto.

## Passo 8. Backup fresco del database
- **Cosa fa:** fa subito un backup e controlla che sia riuscito.
- **Perché:** è il punto di ritorno prima di cambiare il database. **Rischio:** nessuno.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh
```

**Esito atteso:** `ESITO: OK backup fatturazione-AAAAMMGG-HHMMSS.dump`. Con `KO` **non andare avanti**.

Poi annota i numeri di oggi (sola lettura; servono per capire, in caso di ritorno, se la 0.2.0 ha già emesso):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/documenti.sh
```

**Cosa incollare:** la riga `ESITO` del backup e tutto l'elenco dei documenti. **Tornare indietro:** non serve.

## Passo 9. Migrazioni del database
- **Cosa fa:** modifica il database, una migrazione alla volta; ognuna è "tutto o niente".
- **Perché:** il programma nuovo le richiede. **Rischio:** dalla 007 il programma vecchio non assegna più numeri. Fai il 9 e il 10 di seguito, in un momento senza emissioni.
- **Esito atteso:** `ESITO: OK ...` a ogni comando. Con `FALLITA` o `KO` fermati e incolla tutto. Non rilanciare una migrazione già riuscita.
- **`ESITO: SCONOSCIUTO`** vuol dire che non si sa com'è andata: il Job è ancora in corso, il tempo di attesa è finito, lo stato non si legge o è caduto il collegamento. La migrazione può essere riuscita. **Non rilanciarla** e non fare rollback: guarda il Job col comando che lo script stampa (se è caduto il collegamento, ricontrolla prima WireGuard), poi, quando non è più in corso, lancia la verifica della stessa migrazione (`verifica-007.sh`, `-008` o `-010`; per la 005, che non ne ha una, fermati) e incolla tutto. Finché il Job è in corso gli script non lo toccano.
- **Se il Job resta in corso e non finisce** (per esempio il pod fermo in `Pending`): non forzare nulla e non cancellare il Job. Fermati e incolla l'output di questo comando (sola lettura):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform get pods -l job-name=fatturazione-migrazione'
```

- **Cosa incollare:** dopo ogni comando, dall'inizio del Job fino alla riga `ESITO`.
- **Se ti fermi tra il 9B e il 10** la numerazione resta ferma. Per riprenderla senza rilasciare basta il rollback della 007 (chiede `SI`), **solo se in funzione c'è ancora la 0.1.4** (con un'altra versione accesa lo script si rifiuta). Dopo il rollback riaccendi il flusso n8n delle proforme:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh && scripts/rilascio/rollback-007.sh
```

- **Tornare indietro dalle altre**, solo se te lo chiede Claude (ognuno chiede `SI`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-008.sh
```

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-010.sh
```

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-011.sh
```

**9A. 005** (regole SLA, risposte rapide, utenti):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 005_sla_risposte_utenti.sql
```

**Subito prima del 9B** ricontrolla che tutto sia ancora pronto (stesso commit, immagine, segreti). Deve dire `ESITO: OK controlla 0.2.0`; altrimenti **non** fare il 9B:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.0 controlla
```

**Poi, sempre prima del 9B, spegni il flusso n8n delle proforme:** in n8n apri "auto_pro-forma" e metti l'interruttore **Active** su spento. Lo riaccendi alla fine del passo 10B, dopo aver aggiornato le attività. La #171 resta valida (n8n acceso al rilascio, flusso del portale spento): è solo una pausa breve, e col flusso del portale spento non c'è rischio di doppie emissioni. Intanto non premere Inviapf.

**9B. 007** (totale dei documenti e attività). Da qui non si fanno pause:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 007_documenti_totale_attivita.sql
```

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-007.sh
```

**9C. 008** (centro avvisi):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 008_avvisi.sql
```

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-008.sh
```

**9D. 010** (nota di credito):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 010_nota_credito.sql
```

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-010.sh
```

**9E. 011** (copia del registro su B2): **saltare in questo rilascio** (#170: l'export non è pronto, il bucket B2 non esiste). Le istruzioni restano per quando l'export sarà pronto:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 011_export_registro.sql
```

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-011.sh
```

## Passo 10. Attivare la 0.2.0
- **Cosa fa:** ricontrolla le migrazioni, salva la configurazione di oggi, applica i file (programma, impostazioni, regole di rete, indirizzi pubblici compreso `/dashboard`) e aspetta che il servizio sia pronto.
- **Perché:** è il rilascio vero. Il flusso proforme del portale resta **spento** e n8n resta **acceso** (#171); solo il flusso n8n delle proforme è in pausa dal 9B al 10B.
- **Rischio:** il servizio si ferma per circa un minuto. Stripe e GoCardless in genere ritentano; quello che resta lo segnala la riconciliazione.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.0 applica
```

Chiede di scrivere `SI`.

**Esito atteso:** quattro verifiche `OK`, `salvata in ...`, `{"pronto":true}`, `HTTP 200` per Keycloak, `ESITO: OK applica 0.2.0`. **Cosa incollare:** tutto. **Tornare indietro:** se fallisce, lo script stampa i passi e non li esegue; vedi sotto. Con `ESITO: PARZIALE` il servizio è attivo ma il login del portale non funziona: non tornare indietro da solo, incolla tutto. Un secondo `applica` riusa il primo salvataggio.

## Passo 10B. Attività nel flusso n8n
- **Cosa fa:** nel flusso n8n che manda i documenti al servizio sostituisce i vecchi nomi delle attività con i numeri degli spazi ClickUp, poi lo riaccende.
- **Perché:** dalla 0.2.0 l'attività è il numero dello spazio. **Rischio:** il servizio non controlla l'attività mandata da n8n: un errore di copia può far nascere un documento, con il suo numero, con l'attività sbagliata.
- **Progetto senza attività indicata** (Business vuoto): va a visual (#182).

Il flusso è spento da prima del 9B. In n8n apri "auto_pro-forma", nodo **Busta per il servizio**. Cerca la riga che inizia con `const C = {` e sostituisci solo questo pezzo:

    "businessPredefinito":"gazzolaelia.it","aliasBusiness":{"studio digitale di elia gazzola":"gazzolaelia.it"}

Mettici questo (copialo per intero):

    "businessPredefinito":"90158195857","aliasBusiness":{"visual":"90158195857","visual.gazzolaelia.it":"90158195857","reti":"901510121735","reti.gazzolaelia.it":"901510121735","heyciar":"1201170000006998","heyciar.it":"1201170000006998","studio digitale di elia gazzola":"90158195857"}

Salva, poi rimetti l'interruttore **Active** su acceso. [DA VERIFICARE] che il nodo sul tuo n8n sia uguale a quello in `n8n/auto-proforma-servizio.json`: se la riga non c'è, lascia il flusso spento, fermati e dillo.

**Cosa incollare:** la riga `const C = {` dopo la modifica. **Tornare indietro:** spegni il flusso, rimetti il pezzo vecchio, riaccendi.

## Passo 11. Backup offsite
- **Cosa fa:** riapplica il lavoro notturno che copia i backup su B2 e lo prova subito.
- **Perché:** ora manda l'avviso senza mettere il token in vista (#157.6). **Rischio:** se la prova fallisce la copia notturna potrebbe non partire: lo script stampa il comando per rimettere quella di prima.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/offsite.sh
```

**Esito atteso:** `ESITO: OK copia offsite` (può richiedere alcuni minuti). La prova non controlla l'arrivo del messaggio Telegram in caso di errore [DA VERIFICARE]. **Cosa incollare:** tutto. **Tornare indietro:** il comando lo stampa lo script.

## Passo 12. Verifiche
**12A.** Stato del servizio (sola lettura):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh
```

Atteso: pod `Running`, `{"pronto":true}`, `ESITO: OK verifica`, nessuna anomalia nuova. **Cosa incollare:** tutto. **Tornare indietro:** non serve (sola lettura).

**Controllo della chiave di cifratura** (sola lettura; `docs/sicurezza/chiave-principale.md`, sezione 1, punto 6):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform logs deploy/fatturazione-core | grep -E "\"cifraturaOrigine\"|cifratura_da_ambiente|CIFRATURA_FILE"'
```

Atteso: `"cifraturaOrigine":"file"`. Se vedi altro o nessuna riga, fermati e segui quel punto 6. **Cosa incollare:** le righe stampate.

**12B.** Nel browser apri `https://gestione.gazzolaelia.it/dashboard` ed entra con il tuo utente (password e codice). Segui `docs/keycloak-mfa.md`, passo 12.3. Tutti devono rifare il login. **Cosa incollare:** "entrato" oppure il messaggio di errore.

**12C.** Nel portale: la pagina Avvisi si apre; Impostazioni > Variabili mostra gli esiti verdi delle integrazioni.

---

## Dopo il rilascio (con calma, un punto alla volta)

### A. Proforme (#171)
1. Portale > Impostazioni > Proforme: controlla la lista progetti di ogni attività e premi **Salva**.
2. Impostazioni > Fatturazione: dati dello studio, logo, testo fiscale.
3. Spegni il flusso "auto_pro-forma" in n8n.
4. Impostazioni > Variabili, gruppo "Email (Brevo)": `BREVO_API_KEY` (chiave di Brevo), `EMAIL_MITTENTE` (indirizzo mittente verificato in Brevo) e `EMAIL_BCC_AMMINISTRAZIONE` (copia nascosta di ogni email dei documenti). Dopo il riavvio l'esito dell'email deve essere verde.
5. Impostazioni > Variabili: `PROFORME_FLUSSO_ATTIVO` = sì.
6. Prova con un progetto di test. Se non va: rimetti `PROFORME_FLUSSO_ATTIVO` = no e riaccendi n8n.

`FATTURE_SCANNER_ATTIVO` resta spento finché non decidi tu. [DA VERIFICARE] che i flussi n8n ancora accesi funzionino con la 0.2.0 (le attività ora hanno il numero dello spazio al posto del nome).

### B. Archivio del registro su B2 (solo se hai applicato la 011)
1. Bucket B2 nuovo con Object Lock in modalità **compliance**, conservazione predefinita di **365 o 366 giorni, oppure 1 anno**. Il servizio rifiuta valori diversi.
2. Chiave applicativa limitata a quel solo bucket, **senza `deleteFiles`**, con `listBuckets`, `listFiles`, `writeFiles` e `readBucketRetentions`: si crea con lo script `scripts/export/crea-chiave-b2.ts`, seguendo `docs/export-b2.md` passo 2.
3. Portale > Impostazioni > Variabili, gruppo "Archivio su B2": `B2_EXPORT_KEY_ID`, `B2_EXPORT_APP_KEY`, `B2_EXPORT_BUCKET`; per gli accessi anche `KEYCLOAK_EVENTI_URL` (indirizzo interno, `http://keycloak:8080` [DA VERIFICARE]) e `KEYCLOAK_EVENTI_SECRET` (client `gestione-lettura`, `docs/keycloak-mfa.md` passo 10).

### C. Dati storici
Segui `docs/rilascio-storico.md` **prima** del punto D: quegli script leggono `STRIPE_API_KEY` e `GC_API_TOKEN` dal Secret.

### D. Chiavi dei servizi: dal portale, poi fuori dal Secret, poi cambiate (#157.2)
Una chiave alla volta:
1. Inseriscila nel portale (Impostazioni > Variabili). Dopo il riavvio l'esito deve essere verde.
2. Toglila dal Secret. Esempio per `STRIPE_API_KEY` (cambia solo il nome tra le virgolette):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se "sudo k3s kubectl -n platform patch secret fatturazione-api-secrets --type merge -p '{\"data\":{\"STRIPE_API_KEY\":null}}' && sudo k3s kubectl -n platform rollout restart deployment/fatturazione-core && sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s"
```

3. Crea una chiave nuova nel pannello del fornitore, salvala nel portale, controlla il verde, revoca la vecchia.

Si possono togliere: `STRIPE_API_KEY`, `STRIPE_WEBHOOK_SECRET`, `GC_API_TOKEN`, `GC_WEBHOOK_SECRET`, `TELEGRAM_BOT_TOKEN`.

**NON togliere `CLICKUP_TOKEN`**: con il codice di oggi il servizio non parte senza (legge prima il Secret e la ConfigMap, e ClickUp configurato a metà blocca l'avvio). Serve prima una correzione al programma. **Non togliere** nemmeno `N8N_TOKEN`, `DASHBOARD_TOKEN`, `OWNER_TOKEN`, `KEYCLOAK_CLIENT_SECRET`, `DASHBOARD_SESSION_SECRET`: il portale non li gestisce. Il token ClickUp è condiviso con un altro programma (#29): cambiarlo tocca anche quello.

Tornare indietro: rimettere il valore nel Secret (vale per i cinque nomi sopra):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/aggiorna-chiave.sh vps-se:/tmp/aggiorna-chiave.sh && ssh -t vps-se 'bash /tmp/aggiorna-chiave.sh STRIPE_API_KEY; r=$?; rm -f /tmp/aggiorna-chiave.sh; exit $r'
```

---

## Ritorno alla 0.1.4
**Solo finché la 0.2.0 non ha emesso nessun documento.** `rollback-007` toglie i totali dei documenti; dopo il primo documento nuovo **non si torna indietro**: si corregge in avanti con una 0.2.x.

Un comando alla volta, incollando l'output.

**R1.** La 0.2.0 appena parte riprende gli eventi Stripe e GoCardless in coda e può emettere subito. Controlla **prima di tutto** e confronta con l'elenco del passo 8:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/documenti.sh
```

Se c'è un documento nuovo, **fermati**: non si torna indietro. Se il comando non risponde perché la 0.2.0 non parte, vai avanti: R3 rifiuta comunque se trova documenti nuovi.

**R2.** Ferma la 0.2.0:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=0 && sudo k3s kubectl -n platform wait --for=delete pod -l app=fatturazione-core --timeout=120s'
```

**R3.** Backup e annullo della 007 (chiede `SI`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh && scripts/rilascio/rollback-007.sh
```

Se dice `rollback 007 rifiutato`, o con qualunque altro errore, **fermati e incolla: il servizio è spento**. Per riaccendere la 0.2.0 (solo se **non** hai visto `ESITO: OK rollback 007`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform scale deployment/fatturazione-core --replicas=1'
```

**R4.** Guarda quali salvataggi ci sono (sola lettura). Il file `0.2.0.backup` indica quello giusto:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'ls -l ~/rilascio-backup ~/rilascio-fatturazione && cat ~/rilascio-fatturazione/0.2.0.backup'
```

**R5.** Rimetti programma e impostazioni di prima. Alla fine il file `0.2.0.backup` viene rinominato, così un rilascio successivo salva di nuovo la situazione di quel momento:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'B=$(cat ~/rilascio-fatturazione/0.2.0.backup) && sudo k3s kubectl apply -f "$B/configmap.yaml" -f "$B/deployment.yaml" && sudo k3s kubectl -n platform delete ingress fatturazione-core-crm --ignore-not-found && sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s && sudo k3s kubectl -n platform get deployment fatturazione-core -o wide && mv ~/rilascio-fatturazione/0.2.0.backup ~/rilascio-fatturazione/0.2.0.backup.usato-$(date +%Y%m%d-%H%M%S)'
```

Atteso: `READY 1/1` con l'immagine `fatturazione-core:0.1.4`.

**R6.** n8n: se avevi fatto il passo 10B, spegni il flusso "auto_pro-forma" e rimetti il pezzo vecchio nel nodo; in ogni caso lascialo **acceso** alla fine. Poi controlla:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh
```

005, 006, 008, 010 e 011 possono restare: lo 0.1.4 non le usa [DA VERIFICARE]. Il ritorno non è mai stato provato sul VPS.

## Cosa fa ogni script
| Script (in `scripts/rilascio/`) | Cosa fa |
|---|---|
| `rilascia.sh <tag> prepara\|controlla\|applica` | il rilascio, in tre fasi |
| `confronta-config.sh`, `verifica.sh`, `documenti.sh`, `log-backup.sh`, `verifica-006/007/008/010/011.sh` | sola lettura dei dati |
| `backup-fresco.sh`, `offsite.sh` | backup subito; riapplica e prova la copia su B2 |
| `migra.sh`, `rollback-006/007/008/010/011.sh`, `riallinea.sh` | modificano il database |
| `correggi-config.sh` | riapplica impostazioni e indirizzi con la **stessa** versione; si rifiuta se la versione è diversa. Non usarlo prima del passo 10 |
| `annulla.sh` | annulla una proforma |
| `segna-pagate-storiche.sh`, `pulisci-dati-storici.sh` | `docs/rilascio-storico.md`; usano ancora `kubectl` senza `sudo` [DA VERIFICARE: in seguito, password di sudo passata a `sudo -S`] |

## Riferimenti
- L'immagine si costruisce sul Mac e si importa in k3s, senza registry (#23). Deployment `Recreate` con una replica.
- Indirizzi pubblici dopo il rilascio: `https://gestione.gazzolaelia.it/webhooks/stripe`, `/webhooks/gocardless`, `/dashboard`.
- Salute: `/healthz` (vivo), `/readyz` (503 = database non raggiungibile o servizio bloccato).

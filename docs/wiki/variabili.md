# Variabili d'ambiente (solo nomi)

Nomi letti da `src/config.ts` e `src/index.ts`. Mai valori qui. I segreti si leggono solo via codice dalle variabili d'ambiente e non si stampano mai.

Obbligatorie:
- PG_DB, APP_PG_USER, APP_PG_PASS (credenziali del ruolo `fatturazione_app`), PG_SSL (`disable`, `require` o `verify-full`, #17)
- N8N_TOKEN, DASHBOARD_TOKEN, OWNER_TOKEN (min 32 caratteri)

Opzionali (Postgres): PG_HOST (default `services-postgres`), PG_PORT, PG_CA_FILE

Servizio: PORT, BODY_LIMIT, RATE_LIMIT_PER_MIN, FORZA_BLOCCO, AVVIO_SENZA_CLICKUP (solo prove), PAGAMENTI_TIPO_DOCUMENTO (`fattura` o `proforma`, #15), RICONCILIAZIONE_ORA, RISERVATO_MAX_ORE, WORKER_INTERNI_SEC, WORKER_ESTERNI_SEC, WORKER_ATTESA_CLICKUP_MIN (default 45, #35), LOG_LEVEL

Stripe: STRIPE_API_KEY (chiave di organizzazione `sk_org_` oppure chiave ristretta), STRIPE_WEBHOOK_SECRET, STRIPE_LIVEMODE, STRIPE_BUSINESS_PER_ACCOUNT (formato `acct_...=id dello spazio ClickUp`, separati da virgola, #37, #73), STRIPE_BUSINESS_PREDEFINITO (id dello spazio)

GoCardless: GC_WEBHOOK_SECRET, GC_API_TOKEN, GC_TRIGGER_ACTION (`confirmed` o `paid_out`), GC_BUSINESS_PREDEFINITO (id dello spazio ClickUp, #73), GC_API_URL

Telegram: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (senza entrambe le notifiche restano nei log)
Email dei documenti (Brevo, API HTTP, #106; `src/email-brevo.ts`): BREVO_API_KEY (segreto, cifrato, mai rileggibile), EMAIL_MITTENTE (indirizzo del mittente, da verificare in Brevo), EMAIL_BCC_AMMINISTRAZIONE (copia nascosta). Senza BREVO_API_KEY il servizio non invia email.

ClickUp: CLICKUP_TOKEN, CLICKUP_API_URL, CLICKUP_RPM (default 40, #29: mai oltre questo numero di richieste in qualunque 60 secondi), CLICKUP_RAFFICA (default 8: richieste ammesse in raffica), CLICKUP_CACHE_TTL_SEC (180), CLICKUP_CACHE_MAX_VECCHIO_SEC (900), CLICKUP_CACHE_MAX_ELEMENTI (5000), CLICKUP_CACHE_RICARICA_COMPLETA_SEC (600) per la cache in memoria dei dati letti da ClickUp (#65, mai su disco), CLICKUP_LIST_ID_FATTURA, CLICKUP_LIST_ID_PROFORMA, CLICKUP_CAMPO_CHIAVE_ID (obbligatorio se ClickUp è attivo), e gli altri `CLICKUP_CAMPO_*_ID` per anno, numeri, flag, totali, date, email, ragione, progetto, cliente, pagata, metodo, area, rata. ClickUp configurato a metà = errore di avvio.

Proforme (flusso proforme, pezzo P1, #103): PROFORME_FLUSSO_ATTIVO (`true` o `false`, default spento: acceso, ogni 5 minuti il servizio cerca i progetti con la casella proforma e avvisa su Telegram con il solo numero; spento non legge nulla da ClickUp) (spento di default). La variabile PROFORME_LISTE non esiste più (P5, #149): la lista dei progetti di ogni attività si sceglie in Impostazioni > Proforme e sta nel DB (`proforme.lista:<id spazio>`); se la vecchia variabile è ancora nell'ambiente o nelle Variabili viene ignorata con un avviso nel centro avvisi e le sue voci compaiono come suggerimento da confermare. I campi della lista (pubTrackId, proforma, pf-creata, cliente, Firmato per, sconto, extra, spese, inviapf, email lavoro) si trovano per nome, senza variabili (#86); nel dubbio la lista non si legge. In P1 il servizio non scrive su ClickUp. P3 (#110): GOTENBERG_URL (indirizzo interno del servizio che crea il PDF delle proforme, default `http://gotenberg:3000`; solo indirizzi interni del cluster, senza percorso né credenziali): con Approva il servizio scrive su ClickUp (task del documento, relazioni, pf-creata, casella proforma) e chiama Gotenberg; la regola di rete verso la porta 3000 in `k8s/networkpolicy.yaml` la applica Elia dopo aver verificato l'etichetta del pod.

Clienti, SLA e dashboard (#42, #45, #67, #72, dettagli in docs/crm-ticket.md):
- ticket e CRM stanno solo in ClickUp: **nessuna variabile** per le fonti o i backend dei ticket (`TICKET_FONTI`, `TICKET_TOKEN_<FONTE>`, `TICKET_BACKEND_URL_<FONTE>`, `TICKET_BACKEND_TOKEN_<FONTE>`, `TICKET_SYNC_MIN`) né per la sincronizzazione del CRM (`CRM_SYNC_CLIENTI_MIN`, `CRM_CREA_CLIENTI`, `CRM_BUSINESS_PREDEFINITO`, `CRM_BUSINESS_ALIAS`): tolte in S3-A, ignorate se ancora presenti nell'ambiente; quelle già nel Secret sul VPS le toglie Elia a mano al rilascio
- SLA: non sono variabili. Le regole (valori di partenza, SLA standard e piani per attività) stanno nel DB (`sla_business`, `sla_piani`) e si cambiano dal portale, Impostazioni > SLA (#46, #48)
- ClickUp clienti: CLICKUP_LIST_ID_CLIENTI, CLICKUP_CLIENTI_CAMPO_{EMAIL,PIVA,CF,TELEFONO,BUSINESS}_ID (servono a S3, #67)
- dashboard (tutte o nessuna): KEYCLOAK_ISSUER, KEYCLOAK_CLIENT_ID, KEYCLOAK_CLIENT_SECRET, DASHBOARD_SESSION_SECRET (min 32 caratteri), DASHBOARD_URL_BASE, KEYCLOAK_CLAIM_BUSINESS (default `business`), KEYCLOAK_ACR_RICHIESTO (default `mfa`), KEYCLOAK_AMR_AMMESSI (default `otp,hwk,swk,webauthn`)
- cifratura (#54, #58, #157.4): in produzione la chiave principale è nel file di sola lettura `CIFRATURA_FILE` (default `/run/secrets/fatturazione/cifratura`, permessi 0400, due righe `CIFRATURA_CHIAVI=kid:base64,...` e `CIFRATURA_KID_ATTIVO=kid`); le variabili `CIFRATURA_CHIAVI` e `CIFRATURA_KID_ATTIVO` (`kid:base64`, 32 byte per chiave; insieme o nessuna) valgono solo se il file non c'è (locale e prove) e in produzione danno un avviso nel log. Guida: `docs/sicurezza/chiave-principale.md`

## Variabili del portale e variabili di avvio (#91, #99, #100)

Dal pezzo "Variabili attive" i valori salvati in Impostazioni > Variabili (solo owner) sono **usati dal servizio**:
- all'avvio il servizio legge dal DB le impostazioni e i segreti (cifrati, #54.1) e li applica **sopra** l'ambiente (`src/variabili-attive.ts`): il valore del portale prevale. Un valore non segreto "rimosso" (JSON null) e un segreto revocato valgono "non impostata": vale l'ambiente.
- ogni valore del portale passa dalla stessa validazione del salvataggio; uno non valido, un segreto che non si decifra o senza `CIFRATURA_*` si **scarta** (vale l'ambiente) con un avviso nel log (solo il nome della chiave) e una notifica su Telegram senza valori.
- se la configurazione risultante non si carica (per esempio ClickUp a metà), il servizio torna **per intero** all'ambiente, con un errore nel log e la notifica `variabili_ripiego`.
- se il DB non si legge (006 non applicata, permesso negato, errore) il servizio parte con l'ambiente e lo scrive nel log (`variabili_db_non_lette`).
- il servizio non scrive mai nell'ambiente del processo e non ha permessi sul cluster. All'avvio scrive nel log i soli nomi delle chiavi in uso dal DB (`variabili_da_db`).
- **dopo ogni salvataggio, ripristino o revoca riuscito il servizio si riavvia da solo** (`src/riavvio.ts`): attesa di 3 secondi dall'ultima richiesta (una raffica = un solo riavvio), mai prima di 60 secondi dall'avvio, attesa dei lavori e delle emissioni in corso (al massimo 60 secondi), poi arresto ordinato (`src/ciclo-vita.ts`: richieste e lavori finiti, pool chiuso, uscita 0) e Kubernetes lo rialza. Audit `servizio.riavvio_richiesto` (oggetto = nome della chiave, nessun valore) e log `riavvio_per_variabili`. Nessun avviso Telegram per il riavvio.
- la pagina mostra, per ogni variabile, se in uso c'è il valore del portale o quello dell'ambiente, e per ogni integrazione (ClickUp, Stripe, GoCardless, Telegram, Email Brevo) una prova in sola lettura (`GET /dashboard/api/impostazioni/variabili/stato`, solo owner, `src/integrazioni.ts`): esito verde, rosso, non configurata o non verificabile, con un motivo generico. Prove: ClickUp una richiesta (campi della lista dei documenti, corsia interattiva), Stripe `GET /v1/invoices?limit=1` (un endpoint che il servizio usa davvero), nessun reindirizzamento seguito, GoCardless `GET /creditors?limit=1`, Telegram `getMe` (mai `sendMessage`), Brevo `GET /v3/account` (legge l'account, non spedisce nulla).

**Restano solo nell'ambiente** (il servizio ne ha bisogno prima di leggere il DB o per proteggere il portale): PG_*, APP_PG_*, PORT, BODY_LIMIT, RATE_LIMIT_PER_MIN, FORZA_BLOCCO, AVVIO_SENZA_CLICKUP, KEYCLOAK_*, DASHBOARD_*, CIFRATURA_*, N8N_TOKEN, OWNER_TOKEN, LOG_LEVEL. Le altre (elenco in `catalogoVariabili()` di `src/config-store.ts`) si possono impostare dal portale.

Nella pagina (#210) sono in vista, con nomi semplici e le istruzioni, solo le chiavi dei servizi, mittente e copia email, la chat Telegram e i due interruttori; tutto il resto è nel riquadro «Avanzate». CLICKUP_TOKEN può stare solo nel portale: le copie sul server si tolgono con `scripts/vps/togli-chiavi-server.sh` (`docs/portale-convenzioni.md`).

Archivio su B2 (export di registro e accessi, #156, #169; gruppo "Archivio su B2" nelle Variabili): B2_EXPORT_KEY_ID, B2_EXPORT_APP_KEY (segreto), B2_EXPORT_BUCKET (chiave limitata al solo bucket, senza deleteFiles; bucket con Object Lock compliance di 12 mesi esatti: 365 o 366 giorni, oppure 1 anno), KEYCLOAK_EVENTI_URL (indirizzo interno), KEYCLOAK_EVENTI_CLIENT_ID (default `gestione-lettura`), KEYCLOAK_EVENTI_SECRET (segreto). Sono distinte dalle variabili B2 del CronJob di backup e dalle KEYCLOAK_* di login. Con le tre B2 si copia il registro delle operazioni; gli accessi si copiano solo se ci sono anche KEYCLOAK_EVENTI_URL, KEYCLOAK_EVENTI_SECRET e KEYCLOAK_ISSUER (altrimenti avviso non critico). Senza le tre B2 l'export è spento, con un avviso; l'avvio non si ferma.

Secret in k8s: `fatturazione-secrets` (ns `platform`) con PG_USER, PG_PASS, PG_DB (owner, solo migrazioni/backup/pulizia) e APP_PG_USER, APP_PG_PASS (servizio). Secret API da creare con `scripts/vps/crea-secret.sh`.

Incoerenza da sistemare [DA VERIFICARE]: `.env.example` non include 20 nomi letti da `src/config.ts` (tra cui STRIPE_BUSINESS_PER_ACCOUNT, WORKER_ATTESA_CLICKUP_MIN, AVVIO_SENZA_CLICKUP) e contiene CLICKUP_CAMPO_BUSINESS_ID e CLICKUP_CAMPO_NUMERO_ID, che nessun file legge.

Fatture (#111.1, #117): FATTURE_SCANNER_ATTIVO (`true` o `false`, default spento: acceso, ogni 5 minuti il servizio cerca in "proforme e fatture" le task con la casella fattura vera e senza nr-fattura e assegna il numero come "Segna inviata SDI" dal portale; spento non legge nulla da ClickUp). Va acceso solo quando Elia spegne l'automazione o il flusso n8n che assegnano il numero oggi. I campi (fattura, nr-fattura, t-fattura, t-proforma, d-fattura, pagata, d-incasso) si trovano per nome, o con le variabili CLICKUP_CAMPO_*; nel dubbio non si assegna nulla.

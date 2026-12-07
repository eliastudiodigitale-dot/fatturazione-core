# STATO

Aggiornato: 2026-12-07 (U-0, A-F1, U-I1, U-I2, U-H, U-F1, L1 chiusi; decisioni #59-#65 registrate; moduli enterprise in corso). File sovrascritto a ogni chiusura (max 80 righe).

## Fatto
- Specifica: SPEC.md (fb69474). Memoria di progetto installata.
- Fase 1 in produzione: servizio TypeScript/Node 24 (Fastify, `pg`) in `src/`; versione 0.1.4 (65e884d), immagine `fatturazione-core:0.1.4`, namespace `platform`, readyz pronto [riportato da Elia nelle chiusure precedenti]. Rilasci 0.1.0 e 0.1.1 falliti, corretti in 0.1.2 (ba3e016).
- Migrazioni `migrations/001`-`004` applicate sul VPS da Elia. Contatori 2026: fattura 8, proforma 15; prossimi numeri fattura 9, proforma 16.
- Stripe (#37): chiave di organizzazione nel Secret, mappa account in `STRIPE_BUSINESS_PER_ACCOUNT` (reti.gazzolaelia.it #39, serrandasu.it, heyciar.it), webhook unico `/webhooks/stripe`, imposte automatiche spente sui tre account (verificato 2026-11-08). Catalogo heyciar.it (4436c65, 9 prodotti, 17 prezzi, inclusive #40).
- Backup offsite Backblaze B2 (#22) verificato con `rclone cryptcheck` (b6427ee). Riconciliazione: doppioni storici solo nel rapporto (a2a929a).
- n8n (oggi): flusso "auto_pro-forma (servizio fatturazione)" acceso; il vecchio "+subtasks" è spento; "auto_invia copia fattura" attivo; flusso proforme con bozza e OK su Telegram nel repo (de38db7). Con #62 il servizio lo sostituisce (bozza, OK Telegram, riserva, PDF Gotenberg, email, ClickUp, tutto in memoria) e n8n non tratta più dati dei clienti né importi; da costruire.
- Ticket (#47): vivono nel backend di ogni business, il servizio li richiama via API (`docs/ticket-backend-api.md`, `src/ticket-backend.ts`, `src/ticket-ops.ts`; sync ogni 5 min). Senza backend oggi stanno nel DB del servizio; con #59 andranno in ClickUp (da migrare).
- SLA (#46, #48): regole nel DB (migrazione 005), `src/sla.ts`, configurabili dal portale. Heyciar 48h / 3g / 5g / 7g; altre attività 24/72 di partenza.
- CRM (#42, #45): `src/crm-ops.ts`. Scheda cliente su ClickUp, poi copia in cache; contatti, note, attività, trattative, duplicati, viste nel DB. Con #59 niente più copie persistenti (da migrare).
- Avvio locale: `npm run locale` (Postgres Docker porta 55433, finti backend e ClickUp, dati demo; portale http://127.0.0.1:4380/dashboard senza Keycloak, servizio su 4381). `npm run locale:db` solo il database. `.nvmrc` = 24.
- Orchestratore (2abc331): agenti in `.claude/agents/`, comandi /orchestra, /decidi, /chiudi. Che una nuova sessione parta davvero come orchestratore [DA VERIFICARE].
- Portale `/dashboard` nel servizio, NON ancora rilasciato sul VPS: login Keycloak, ruoli owner / amministrazione / assistenza; menu Oggi, Ticket, CRM, Fatturazione (sola lettura, filtri, CSV), Report, Impostazioni (SLA, Risposte rapide, Personalizza). Moduli in `src/ui/` assemblati da `src/dashboard-ui.ts`; CSRF; nessuna risorsa esterna; IBM Plex Sans (#57).
- Home premium P1-P9 completata (con verdetto OK del revisore; vedi `git log`): cruscotto Oggi, pannelli di espansione, filtri di arrivo, polling con indicatore, accessibilità.
- Fatti e non in produzione, sessione 2026-12-02/04: A1 24bb43a (cifratura di campo AES-256-GCM, HKDF, indici HMAC), A5 2329608 (`docs/keycloak-mfa.md`), A2+A4 75487a0 (MFA obbligatoria, blocco, avvisi Telegram), P7 8cf742f, A3 304a8e3 (`Interrogabile`, `conAmbito`), P6 183f6ac, P8 dfa19d1.
- S0 f19c423: impalcatura API per i moduli, permessi #58 D15 per ruolo, `invalid_client` di Keycloak come guasto (502, nessun blocco IP).
- M1 a787500: migrazione 006 in BOZZA, NON applicata (business, impostazioni, segreti cifrati, audit append-only con retention, sessioni, pagamenti, colonne cifrate); guida `docs/migrazione-006.md`, script di verifica e rollback.
- P9 8f31095: accessibilità WCAG 2.2 AA (tastiera, focus, regioni live, contrasti nei due temi, reflow 320 px, tooltip hoverable, scorciatoie spegnibili); guida `docs/accessibilita.md`. Esiti reali: 370 test su 370, typecheck OK, typecheck:test OK, build OK. `tests/dashboard.test.ts` contiene anche i test di S0.
- A-T1 884a83d: ticket con filtri e ordinamenti avanzati, azioni su più ticket con audit, KPI per assegnatario in SQL.
- A-I1 + A-I2 + A-F2 1bcf0f6 (revisore OK, 496 test su 496, typecheck, typecheck:test e build OK; NON in produzione): Impostazioni > Variabili (`src/config-store.ts`, segreti cifrati e mai rileggibili, CIFRATURA_CHIAVI e CIFRATURA_KID_ATTIVO in `src/config.ts`); Business/Utenti/Registro (`src/api-business.ts`, `src/business.ts`, `src/audit.ts`); emissione documenti dal portale (`src/emissione.ts`, `src/api-fatture.ts`) con lock e 409 su proforma già convertita. La UI di Variabili, Business, Utenti e Registro è in U-I1 e U-I2 (sotto).
- U-0 f65f2d2: basi Impostazioni, riautenticazione guidata sul 401 `rifai_login`, `scaricaSicuro`, ritorno alla rotta. A-F1 fa19969: stato pagata, incassi Stripe e GoCardless nella stessa transazione del numero, 503 chiaro se manca la 006.
- U-I2 a2df2a8: UI Business (colore, archivia con conferma), Utenti (sola lettura), Registro (filtri, CSV). U-I1 1ab28a3: UI Variabili (segreti di sola scrittura, revoca e ripristino).
- U-H 8898114: home con fatture da incassare e pagamenti scaduti (filtro di pagamento nei link), colore delle attività da `/filtri` (`colori_business`).
- U-F1 12a60bd: Fatturazione con stato pagata nel portale (filtro, colonna, blocco pagamento con storico, Segna pagata, Togli pagata, Scadenza) e `fattura_collegata` sulle proforme (`docs/portale-convenzioni.md`). Esiti sull'integrazione con main: 690 test su 690 (31 file); typecheck, typecheck:test e build OK. Non in produzione.
- L1 3f528ac: log e avvisi senza dati personali (URL senza valori di query e senza email, IP ridotto, whitelist e pulizia dei dettagli delle anomalie, errori dei backend troncati; #59, #58 D12). Esiti: 706 test su 706, typecheck, typecheck:test e build OK. Non in produzione.

## In corso
- Non committati e da non aggiungere: `.DS_Store`, `n8n/.DS_Store`, `a7-shots.mjs`, `a7.out`.
- [DA VERIFICARE] `.env.example` da completare da Elia anche con CIFRATURA_CHIAVI e CIFRATURA_KID_ATTIVO (solo i nomi).
- [DA VERIFICARE] #31: la conversione da proforma a fattura crea una task ClickUp nuova invece di usare la stessa (worker da correggere).
- [DA VERIFICARE] Payload cliente in chiaro nei documenti: con #59 i dati del cliente non si salvano nel payload (da correggere); nessun indice su `payload->>'rif_proforma'`: servirà una migrazione se i dati crescono.
- Rilascio 0.2.0 (#61): la 006 va applicata prima del deploy (o insieme col Job), altrimenti Stripe e GoCardless non emettono (fail closed). Script per segnare pagate le fatture Stripe e GoCardless già emesse (data dell'incasso dal riferimento esterno): da scrivere, lo approva ed esegue Elia.
- Etichette di Fatturazione decise (#60). [DA VERIFICARE] Nella coda della home le scadute non mostrano la data di scadenza (`COLONNE_DOC` senza `d.scadenza`); avatar e grafici per attività ancora con i colori automatici.
- [DA VERIFICARE] `src/emissione.ts:90` non esclude le fatture annullate nel controllo del doppio collegamento.
- [DA VERIFICARE] Le nuove schermate non sono mai state provate in un browser reale né con un lettore di schermo (l'accessibilità è verificata solo da test automatici); in particolare la chiusura del dettaglio fattura (l'hash deve tornare a #/fatture).
- [DA VERIFICARE] I valori delle Variabili salvati nel portale non sono ancora letti dal servizio.
- Il codice non rispecchia ancora tutto #54-#59: CRM con ClickUp primaria, Fatturazione in sola lettura, RLS non attiva (A3 è solo l'interfaccia) [DA VERIFICARE].
- [DA VERIFICARE] Script `verifica-006` e `rollback-006` mai eseguiti sul VPS; i comandi kubectl di `docs/migrazione-006.md` sono senza sudo; `docs/deploy.manifest.md` da aggiornare con le migrazioni 005 e 006.
- [DA VERIFICARE] #65 su k3s: swap e dump di memoria spenti, container non root e file system in sola lettura.
- [DA VERIFICARE] La grafica della home va approvata da Elia sugli screenshot (banner e popover di P8); il polling non è mai stato provato con backend reali.
- [DA VERIFICARE] Testi "Come risolvere" scritti dall'agente; "Assegna a me" compare anche su ticket già assegnati ad altri; "proforme da fatturare" segnala anche proforme fatturate a mano finché #31 non collega `rif_proforma`.
- [DA VERIFICARE] `trustProxy` e `X-Forwarded-For` di Traefik (il blocco per IP dipende dall'IP reale); login mai provato con Keycloak reale; portale mai provato contro ClickUp o backend ticket veri.
- [DA VERIFICARE] `.env.example` da completare da Elia con KEYCLOAK_ACR_RICHIESTO e KEYCLOAK_AMR_AMMESSI; `docs/keycloak-mfa.md`: avviso sul namespace mancante (~66, ~322), "tutte obbligatorie" imprecisa.

## Decisioni aperte per Elia
- ID della lista clienti ClickUp (lo fornisce Elia o lo trova lo script).
- Dati personali: decisa #59; restano residenza UE di ClickUp, utenti/IP, ticket nei backend. U-F2 (Nuova fattura, Converti) sospesa fino al piano di migrazione.
- Testi secondari a 13 px e assi a 12 px dei grafici, sotto i 14 px della #57.
- Provider SDI: ricerca in sessione dedicata (#25).
- Piani SLA: confermare la prima risposta (metà termine, [ASSUNZIONE NON CONFERMATA]) e i valori per le altre attività.
- jsdom come devDependency per i test dell'interfaccia: non approvata (dipendenza, decide Elia).
- La futura 007 (RLS): la approva e la applica Elia (#54.7, #58); da rivedere dopo #59.

## Prossimo passo
1. Lettura della struttura di ClickUp (script in sola lettura, solo struttura e mai valori, in preparazione; lo esegue Elia), poi i pezzi del piano #63: flusso proforme nel servizio (sostituisce n8n, #62 e #64: controllo del campo proforma ogni 5 minuti, raggruppo per cliente, bozza su Telegram, OK, riserva, PDF, email, ClickUp; liste e campi per attività dal portale; logica n8n da leggere in `n8n/`), migrazione 007, ticket e eventi Stripe ridotti, limite ClickUp 40/min con corsia portale, pulizia n8n e dati storici (script eseguiti da Elia).
2. U-F2 (Nuova fattura, Converti) dopo il piano.
3. Reattività del portale (#65: raffica con precedenza, modifiche ottimistiche, memoria nella pagina, precaricamento). Il resto invariato: il servizio legge le Variabili dal portale; CRM su ClickUp (duplicati/import, UI); Ticket A-T2 e UI.
4. Worker #31; sessioni lato server (D11); 007 RLS; 005 riscritta; DB di test per agente; testo della regola segreti per CLAUDE.md da proporre a Elia (D17).
5. Ordine dei moduli (#55): sicurezza e impostazioni, fatturazione completa (stato pagata, SDI con provider, nota di credito #24), CRM (su ClickUp #59, SMTP Brevo), ticketing (API nei backend), telefonia 3CX e RustDesk.
6. Rilascio 0.2.0 (package.json, package-lock e k8s/app.yaml ancora a 0.1.4): migrazioni 005/006 col Job; `scripts/vps/imposta-chiavi-crm.sh` e `k8s/ingress-crm.yaml`, la lista chiavi deve includere tutti i `TICKET_BACKEND_TOKEN_*` [DA VERIFICARE]. I comandi completi li prepara Claude a rilascio pronto; li esegue Elia.
7. Altro: provare l'orchestratore in una nuova sessione; numeri doppi storici in ClickUp.

## Bloccanti e note
- Push: 6 commit locali non pushati, questo STATO compreso (b32769b, 020e6ca, bda6fa3, f2c2819, 3f528ac e questo), contati con `git log --oneline @{u}..HEAD` senza fetch (il fetch da qui fallisce per chiave SSH) [DA VERIFICARE con `git fetch` dal Mac]. Il push lo esegue Elia (comando proposto da /chiudi).
- La 005 (CRM, ticket, SLA) non è applicata sul VPS; grant a `fatturazione_app` sulle tabelle nuove [DA VERIFICARE]. #30: stato dell'avvio con i numeri storici [DA VERIFICARE con `scripts/rilascio/verifica.sh`]. Permesso di annullare (#44) da rivedere senza n8n.
- Numeri doppi storici in ClickUp (fattura 2026 n.3 x3; proforma 9 e 10 x3): da controllare col commercialista.
- Chiave Stripe di organizzazione: oggi in lettura; per lo script meglio una chiave ristretta [DA VERIFICARE].
- `docs/VPS.md` riflette il 2026-11-07 (0.1.2); `docs/wiki/stack.md` e #11 parlano ancora di dashboard Next.js, il portale è nel servizio [DA VERIFICARE con Elia].
- SPEC sez. 12: ruolo DB proprio per n8n (oggi superutente `services`); SSL di services-postgres (PG_SSL=disable, #17 [DA VERIFICARE]). Rollback delle migrazioni: la 006 ha uno script, le altre nessuna procedura [DA VERIFICARE].

## Link
- Decisioni: `docs/decisions.md` (archivio: `docs/decisions-archivio.md`) · Idee: `docs/idee.md` · Licenze: `docs/licenze-terze-parti.md`
- VPS: `docs/VPS.md` · Deploy: `docs/deploy.manifest.md` · Accessi: `docs/accessi-da-creare.md` · Keycloak MFA: `docs/keycloak-mfa.md`
- Migrazione 006: `docs/migrazione-006.md` · Accessibilità: `docs/accessibilita.md`
- CRM e ticket: `docs/crm-ticket.md` · Contratto ticket: `docs/ticket-backend-api.md` · Stripe heyciar: `docs/heyciar-stripe.md`
- Wiki: `docs/wiki/indice.md` · Specifica: `SPEC.md` · Diario: `docs/diario/2026-12-02-orchestratore.md`

# STATO

Aggiornato: 2026-12-02 (home premium P1-P5 chiusi). File sovrascritto a ogni chiusura (max 80 righe).

## Fatto
- Specifica: SPEC.md (fb69474). Memoria di progetto installata.
- Fase 1 in produzione: servizio TypeScript/Node 24 (Fastify, `pg`) in `src/`; versione 0.1.4 (65e884d), immagine `fatturazione-core:0.1.4`, namespace `platform`, readyz pronto [riportato da Elia nelle chiusure precedenti]. Rilasci 0.1.0 e 0.1.1 falliti, corretti in 0.1.2 (ba3e016).
- Migrazioni `migrations/001`-`004` applicate sul VPS da Elia. Contatori 2026: fattura 8, proforma 15; prossimi numeri fattura 9, proforma 16.
- Stripe, organizzazione (#37): chiave di organizzazione nel Secret, mappa account in `STRIPE_BUSINESS_PER_ACCOUNT` (reti.gazzolaelia.it #39, serrandasu.it, heyciar.it), webhook unico verso `/webhooks/stripe`, imposte automatiche spente su tutti e tre gli account (verificato 2026-11-08). Catalogo heyciar.it creato (4436c65, 9 prodotti, 17 prezzi, inclusive #40).
- Backup offsite Backblaze B2 (#22) verificato con `rclone cryptcheck` (b6427ee). Riconciliazione: doppioni storici solo nel rapporto (a2a929a).
- n8n: flusso "auto_pro-forma (servizio fatturazione)" importato e acceso da Elia; il vecchio "auto_pro-forma (from clickup) +subtasks" è spento; "auto_invia copia fattura" attivo. Flusso proforme con bozza e OK su Telegram (#44) nel repo (de38db7), test OK; esecuzione reale in n8n [DA VERIFICARE].
- Portale `/dashboard`, nel servizio, NON ancora rilasciato sul VPS (solo nel repo, già su origin/main fino a 510d4d1 [DA VERIFICARE]):
  - login Keycloak, ruoli owner / amministrazione / assistenza; menu Oggi, Ticket, CRM (Clienti, Trattative, Da fare, Duplicati), Fatturazione (sola lettura, filtri, somma, dettaglio, CSV), Report, Impostazioni (SLA solo owner, Risposte rapide, Personalizza con tema chiaro/scuro/automatico).
  - sessione 2026-12-01/02: viste ticket con conteggi, ricerca globale, risposte rapide, SLA a rischio, trattative ferme (f1fbee9); stile sobrio e tema (dd98c72, #49); Inter (OFL, poi sostituito da IBM Plex Sans, vedi sotto) e icone Lucide (ISC) incorporati, note in `docs/licenze-terze-parti.md` (b0f7bbd); sidebar con selettore attività, palette comandi (⌘K o /), filtri a chip, card KPI con andamento, grafici, movimento con prefers-reduced-motion (510d4d1, #50). CSP con `font-src data:`.
  - moduli in `src/ui/` (stile, font, icone, nucleo, oggi, ticket, crm, fatture, impostazioni) assemblati da `src/dashboard-ui.ts`.
  - home Oggi rifatta (#51, compatta #52): cruscotto per attività (vista Tutti, pallini colorati); endpoint `GET /dashboard/api/oggi` in `src/cruscotto.ts`, collegato in `src/dashboard-api.ts`; interfaccia in `src/ui/oggi.ts`, `src/ui/nucleo.ts`, `src/ui/stile.ts`; dati demo in `scripts/locale/portale-locale.ts`; test in `tests/cruscotto.test.ts`. Fatturazione nel gruppo Lavoro della sidebar.
  - P1, P2, P4 della home premium (verdetto OK del revisore, non ancora in produzione): carattere IBM Plex Sans (OFL, incorporato, rinominato PortaleSans, #57) al posto di Inter, corpo a 14 px, scala tipografica con contrasti AA; motore dei grafici interattivo in `src/ui/grafici.ts` (note in `docs/licenze-terze-parti.md`). Esiti con Node 24: typecheck OK, typecheck:test OK, 220 test su 220, build OK.
  - P3 (verdetto OK del revisore, non ancora in produzione): home Oggi su griglia a 12 colonne senza scroll a 1280x800 e 1440x900, guscio comune dei widget in `src/ui/widget.ts`. Widget: 4 riquadri "Da risolvere" filtrabili con i tasti 1-4; Fatturato mensile o cumulato; Coda "Da fare adesso"; Ticket con barre SLA; Ticket per stato; Clienti/Per attività; periodo 7/30/90; skeleton. Esiti con Node 24: typecheck OK, typecheck:test OK, 221 test su 221, build OK.
  - [DA VERIFICARE] fino a P7: Espandi, "Vedi tutti" e "Copia link" puntano a `#/oggi/w/<nome>`, che ancora non apre nulla.
  - P5 (verdetto OK del revisore, non ancora in produzione): coda "Da fare adesso" azionabile in `src/ui/oggi.ts`: Prendi, Fatta e Rimanda con Annulla, filtri dai riquadri, tastiera j/k/a/x/c/z. Totali dei riquadri deduplicati lato server (391c835). Esiti con Node 24: typecheck OK, typecheck:test OK, 228 test su 228, build OK.
  - [DA VERIFICARE da Elia] i testi "Come risolvere" per numeri mancanti ed eventi, scritti dall'agente. "Assegna a me" compare anche sui ticket già assegnati ad altri (riassegnazione).
  - Il footer di sincronizzazione è nascosto in Oggi: torna nel popover di "Aggiornato alle" con P8. [DA VERIFICARE] ciambella dei ticket e mesi del fatturato non ancora cliccabili: manca il filtro stato in `src/ui/ticket.ts` (UI in P6).
  - protezione CSRF (intestazione X-Richiesta + origine); nessuna risorsa esterna; nessun dato di esempio nel codice (solo nello script locale, #49).
- Ticket (#47): vivono nel backend di ogni business, servizio li richiama via API (`docs/ticket-backend-api.md`, `src/ticket-backend.ts`, `src/ticket-ops.ts`; sync ogni TICKET_SYNC_MIN=5 min). Senza backend stanno nel DB del servizio.
- SLA (#46, #48): regole nel DB (migrazione 005: `sla_business`, `sla_piani`; `src/sla.ts`), configurabili dal portale. Piani heyciar 48h / 3g / 5g / 7g; altre attività 24/72 di partenza. Il piano è del cliente (`crm_clienti.piano_sla`) e del ticket.
- CRM (#42, #45): `src/crm-ops.ts`. Scheda cliente su ClickUp, poi copia in cache; contatti, note, attività, trattative, duplicati, viste nel DB.
- Avvio locale: `npm run locale` (Postgres Docker porta 55433, DB che si ricrea se cambiano le migrazioni; finti backend e ClickUp, dati demo; portale http://127.0.0.1:4380/dashboard senza Keycloak, servizio su 4381; 8081 evitata perché spesso occupata da Expo). `npm run locale:db` solo il database. `.nvmrc` = 24.
- Orchestratore (2abc331, commit di Elia): agenti in `.claude/agents/` (orchestratore con solo Agent e SendMessage, ricognitore e revisore in sola lettura, implementatore, archivista); comandi /orchestra (nuovo), /decidi e /chiudi riscritti via archivista; sezione «Orchestratore» in CLAUDE.md; `.claude/settings.json` con `"agent": "orchestratore"` e deny per i comandi git di push, reset --hard e lettura file env (modificato a mano da Elia). Che una nuova sessione parta davvero come orchestratore [DA VERIFICARE].

## In corso
- CHIUSO il 2026-12-02: il punto "molto cartino". Elia ha approvato la grafica di 510d4d1; la home Oggi nuova (#51, compatta #52) è realizzata ma la sua grafica va approvata da Elia sugli screenshot [DA VERIFICARE]; nel caso peggiore (chip su due righe) restano solo 4px di margine [DA VERIFICARE].
- [DA VERIFICARE] "proforme da fatturare" segnala anche proforme già fatturate a mano, finché il flusso #31 non collega `rif_proforma`.
- [DA VERIFICARE] "pagamento non tracciato" non è un dato reale di pagamento finché non c'è la migrazione dello stato pagata (#54, da approvare).
- Scelte di Elia applicate il 2026-12-02 (tutti i default proposti approvati; solo decisioni, nessun codice ancora):
  - #54 sicurezza e dati: variabili e chiavi dal portale (segreti cifrati, sola scrittura, solo owner), cifratura dei campi personali e fiscali, un DB con colonna business e Row Level Security, Impostazioni > Business (elimina = archivia), Keycloak self-hosted con MFA obbligatoria, stato pagata con migrazione, ogni migrazione approvata e applicata da Elia.
  - #55 integrazioni: 3CX via API (licenza a carico di Elia), RustDesk self-hosted, email CRM con SMTP Brevo; ordine dei moduli in "Prossimo passo".
  - #56 conflitti sciolti: tetto DB alzato (#8, valore numerico [DA DEFINIRE]), anagrafica nel portale con ClickUp come copia (#42, #45), SDI anticipata con provider esterno (#36, #24; provider: ricerca #25).
  - #57 carattere IBM Plex Sans (OFL, incorporato) al posto di Inter, corpo almeno 14 px, numeri KPI in evidenza: carattere e corpo realizzati (P1, P2); numeri KPI in evidenza con P3/P6 [DA VERIFICARE].
  - Il codice attuale non rispecchia ancora #54-#57: CRM con ClickUp primaria, Fatturazione in sola lettura, nessuna cifratura di campo né RLS [DA VERIFICARE].
- Elia ha chiesto le skill claude.ai "dashboard", "motion", "design": `design` esiste ma solo su invocazione dell'utente (la lancia Elia con /design); `dashboard` e `motion` non risultano disponibili.
- Nessun altro lavoro di codice aperto. Non committati (non toccati): `.DS_Store`, `n8n/.DS_Store`. Configurazione orchestratore già committata (2abc331).
- Portale mai provato contro ClickUp, Keycloak o backend ticket veri [NON VERIFICATO].

## Prossimo passo
Ordine dei moduli (#55): sicurezza e impostazioni, fatturazione completa, CRM, ticketing, telefonia e desktop remoto. Ogni migrazione nuova la approva e la applica Elia.
1. Sicurezza e impostazioni: Impostazioni > Variabili e Business, cifratura dei campi, Row Level Security, MFA Keycloak (acr/amr), log accessi e avvisi Telegram. Piano delle migrazioni da far approvare a Elia prima di scriverle.
2. Fatturazione completa: stato pagata (data pagamento, scadenza), poi SDI con provider esterno (ricerca provider #25 in sessione dedicata) e nota di credito (#24).
3. CRM: anagrafica nel portale, ClickUp come copia (#42); email con SMTP Brevo. Prima: lista ClickUp Clienti (email, P.IVA, CF, telefono, attività) e ruoli e claim business su Keycloak.
4. Ticketing: API ticket (`docs/ticket-backend-api.md`) nei backend di heyciar, serrandasu.it e reti.gazzolaelia.it; confermare la lettura dei piani SLA (termine = risoluzione, prima risposta a metà termine [ASSUNZIONE NON CONFERMATA]).
5. Telefonia (3CX, licenza di Elia) e desktop remoto (RustDesk sul VPS).
6. Rilascio 0.2.0 (package.json, package-lock e k8s/app.yaml ancora a 0.1.4): migrazione 005 col Job; `scripts/vps/imposta-chiavi-crm.sh` e `k8s/ingress-crm.yaml` in repo, la lista chiavi deve includere tutti i `TICKET_BACKEND_TOKEN_*` [DA VERIFICARE]. I comandi completi li prepara Claude a rilascio pronto; li esegue Elia.
7. Home premium, pezzi rimasti: P7 espansione, P6 UI (clic su ciambella e mesi), P8 stati e polling, P9 accessibilità.
8. Altro: far approvare a Elia la grafica della home sugli screenshot; provare l'orchestratore in una nuova sessione; test reale del flusso n8n proforme (#44); flusso "fattura dalla proforma" (#31); numeri doppi storici in ClickUp.

## Bloccanti e domande aperte
- Decisione aperta per Elia: testi secondari a 13 px e assi a 12 px dei grafici, sotto i 14 px della #57.
- Push: 6 commit non pushati, incluso quello di P5 (vedi `git log --oneline @{u}..HEAD`); riferimento locale, nessun fetch eseguito [DA VERIFICARE con `git fetch`].
  Comando per Elia, dal Mac:
  `cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi`
  Cosa fa: invia a origin/main i 6 commit locali (decisioni, API cruscotto, portale P1-P5, STATO). Rischio: basso, codice del portale non ancora in produzione; il filtro fa STOP se un nome file contiene "secret" o simili [DA VERIFICARE dal comando].
- Migrazione 005 (CRM, ticket, SLA): NON applicata sul VPS. Schema DB: serve conferma esplicita di Elia prima del Job. I grant danno SELECT/INSERT/UPDATE a `fatturazione_app` su tabelle nuove [DA VERIFICARE prima dell'applicazione].
- jsdom come devDependency per test dell'interfaccia: non approvata (dipendenza, decide Elia).
- Piani SLA: confermare la prima risposta (metà termine) e i valori per le altre attività (li imposta Elia).
- Da confermare: #30 (i numeri storici bloccano l'avvio; in produzione l'avvio è passato, stato [DA VERIFICARE con `scripts/rilascio/verifica.sh`]); permesso n8n di annullare (#44).
- Chiave Stripe di organizzazione: oggi in lettura. Scrittura solo per lo script, meglio una chiave ristretta se Stripe lo consente [DA VERIFICARE].
- Numeri doppi storici in ClickUp (fattura 2026 n.3 x3; proforma 9 e 10 x3): da controllare col commercialista.
- Keycloak: URL e ruoli/claim business da creare [DA VERIFICARE]. Login mai provato con Keycloak reale.
- Incoerenze da sistemare (non toccate): `.env.example` da riallineare a `src/config.ts` [DA VERIFICARE]; `docs/VPS.md` riflette lo stato del 2026-11-07 (0.1.2), non riletto dopo 0.1.3 e 0.1.4; `docs/wiki/stack.md` e decisione #11 parlavano di dashboard Next.js, il portale è nel servizio [DA VERIFICARE con Elia]; repo heyciar: catalogo sorgente "exclusive", SLA e STRIPE_PRICE_* da togliere lì (docs/idee.md).
- SPEC sez. 12 ancora aperti: ruolo DB proprio per n8n (oggi superutente `services`, `docs/accessi-da-creare.md` voce 6); SSL di services-postgres (PG_SSL=disable, #17 [DA VERIFICARE]).
- Rollback: nessuna procedura documentata per le migrazioni (`docs/wiki/deploy.md`) [DA VERIFICARE].
- SDI (anticipata, #56): oggi la fattura elettronica si emette con programma esterno (#36) finché non c'è il provider. Ricerca provider in sessione separata (#25). Nota di credito insieme all'SDI (#24).
- Nuovo tetto numerico del DB (#8) e tempi del passaggio anagrafica ClickUp > portale (#42): da fissare con Elia [DA DEFINIRE].

## Link
- Decisioni: `docs/decisions.md` (archivio: `docs/decisions-archivio.md`)
- Idee: `docs/idee.md` · Licenze: `docs/licenze-terze-parti.md`
- VPS: `docs/VPS.md` · Deploy: `docs/deploy.manifest.md` · Accessi proposti: `docs/accessi-da-creare.md`
- CRM e ticket: `docs/crm-ticket.md` · Contratto ticket: `docs/ticket-backend-api.md` · Stripe heyciar: `docs/heyciar-stripe.md`
- Wiki: `docs/wiki/indice.md` · Specifica: `SPEC.md`
- Diario: `docs/diario/2026-12-02-orchestratore.md` (precedente: `docs/diario/2026-12-02-1746-portale-interfaccia.md`)

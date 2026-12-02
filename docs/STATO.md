# STATO

Aggiornato: 2026-12-02 (home Oggi compatta #52, decisioni #52 e #53). File sovrascritto a ogni chiusura (max 80 righe).

## Fatto
- Specifica: SPEC.md (fb69474). Memoria di progetto installata.
- Fase 1 in produzione: servizio TypeScript/Node 24 (Fastify, `pg`) in `src/`; versione 0.1.4 (65e884d), immagine `fatturazione-core:0.1.4`, namespace `platform`, readyz pronto [riportato da Elia nelle chiusure precedenti]. Rilasci 0.1.0 e 0.1.1 falliti, corretti in 0.1.2 (ba3e016).
- Migrazioni `migrations/001`-`004` applicate sul VPS da Elia. Contatori 2026: fattura 8, proforma 15; prossimi numeri fattura 9, proforma 16.
- Stripe, organizzazione (#37): chiave di organizzazione nel Secret, mappa account in `STRIPE_BUSINESS_PER_ACCOUNT` (reti.gazzolaelia.it #39, serrandasu.it, heyciar.it), webhook unico verso `/webhooks/stripe`, imposte automatiche spente su tutti e tre gli account (verificato 2026-11-08). Catalogo heyciar.it creato (4436c65, 9 prodotti, 17 prezzi, inclusive #40).
- Backup offsite Backblaze B2 (#22) verificato con `rclone cryptcheck` (b6427ee). Riconciliazione: doppioni storici solo nel rapporto (a2a929a).
- n8n: flusso "auto_pro-forma (servizio fatturazione)" importato e acceso da Elia; il vecchio "auto_pro-forma (from clickup) +subtasks" è spento; "auto_invia copia fattura" attivo. Flusso proforme con bozza e OK su Telegram (#44) nel repo (de38db7), test OK; esecuzione reale in n8n [DA VERIFICARE].
- Portale `/dashboard`, nel servizio, NON ancora rilasciato sul VPS (solo nel repo, già su origin/main fino a 510d4d1 [DA VERIFICARE]):
  - login Keycloak, ruoli owner / amministrazione / assistenza; menu Oggi, Ticket, CRM (Clienti, Trattative, Da fare, Duplicati), Fatturazione (sola lettura, filtri, somma, dettaglio, CSV), Report, Impostazioni (SLA solo owner, Risposte rapide, Personalizza con tema chiaro/scuro/automatico).
  - sessione 2026-12-01/02: viste ticket con conteggi, ricerca globale, risposte rapide, SLA a rischio, trattative ferme (f1fbee9); stile sobrio e tema (dd98c72, #49); Inter (OFL) e icone Lucide (ISC) incorporati, note in `docs/licenze-terze-parti.md` (b0f7bbd); sidebar con selettore attività, palette comandi (⌘K o /), filtri a chip, card KPI con andamento, grafici, movimento con prefers-reduced-motion (510d4d1, #50). CSP con `font-src data:`.
  - moduli in `src/ui/` (stile, font, icone, nucleo, oggi, ticket, crm, fatture, impostazioni) assemblati da `src/dashboard-ui.ts`.
  - home Oggi rifatta secondo #51: cruscotto diviso per attività (vista Tutti, pallini colorati per attività); da risolvere con azione a un clic, poi andamento in lettura. Endpoint `GET /dashboard/api/oggi` in `src/cruscotto.ts`, collegato in `src/dashboard-api.ts`; interfaccia in `src/ui/oggi.ts`, `src/ui/nucleo.ts`, `src/ui/stile.ts`; dati demo in `scripts/locale/portale-locale.ts`; test in `tests/cruscotto.test.ts`. Stile invariato rispetto a 510d4d1.
  - home compatta (#52): sta in una schermata senza scorrere a 1280x800 e 1440x900; di default tutto compatto, con pulsanti "espandi" per liste e grafici. Fatturazione spostata nel gruppo Lavoro della sidebar.
  - protezione CSRF (intestazione X-Richiesta + origine); nessuna risorsa esterna; nessun dato di esempio nel codice (solo nello script locale, #49).
- Ticket (#47): vivono nel backend di ogni business, servizio li richiama via API (`docs/ticket-backend-api.md`, `src/ticket-backend.ts`, `src/ticket-ops.ts`; sync ogni TICKET_SYNC_MIN=5 min). Senza backend stanno nel DB del servizio.
- SLA (#46, #48): regole nel DB (migrazione 005: `sla_business`, `sla_piani`; `src/sla.ts`), configurabili dal portale. Piani heyciar 48h / 3g / 5g / 7g; altre attività 24/72 di partenza. Il piano è del cliente (`crm_clienti.piano_sla`) e del ticket.
- CRM (#42, #45): `src/crm-ops.ts`. Scheda cliente su ClickUp, poi copia in cache; contatti, note, attività, trattative, duplicati, viste nel DB.
- Avvio locale: `npm run locale` (Postgres Docker porta 55433, DB che si ricrea se cambiano le migrazioni; finti backend e ClickUp, dati demo; portale http://127.0.0.1:4380/dashboard senza Keycloak, servizio su 4381; 8081 evitata perché spesso occupata da Expo). `npm run locale:db` solo il database. `.nvmrc` = 24.
- Orchestratore (2abc331, commit di Elia): agenti in `.claude/agents/` (orchestratore con solo Agent e SendMessage, ricognitore e revisore in sola lettura, implementatore, archivista); comandi /orchestra (nuovo), /decidi e /chiudi riscritti via archivista; sezione «Orchestratore» in CLAUDE.md; `.claude/settings.json` con `"agent": "orchestratore"` e deny per i comandi git di push, reset --hard e lettura file env (modificato a mano da Elia). Che una nuova sessione parta davvero come orchestratore [DA VERIFICARE].
- Verifiche del revisore su home compatta e menu (verdetto OK): typecheck OK, typecheck:test OK, 216 test su 216, build OK. Screenshot reali con playwright-core + Brave headless e harness jsdom (sessione precedente), fuori dal repo.

## In corso
- CHIUSO il 2026-12-02: il punto "molto cartino". Elia ha approvato la grafica di 510d4d1; la home Oggi nuova (#51, compatta #52) è realizzata ma la sua grafica va approvata da Elia sugli screenshot [DA VERIFICARE]; nel caso peggiore (chip su due righe) restano solo 4px di margine [DA VERIFICARE].
- [DA VERIFICARE] "proforme da fatturare" segnala anche proforme già fatturate a mano, finché il flusso #31 non collega `rif_proforma`.
- [DA VERIFICARE] "pagamento non tracciato" non è un dato reale di pagamento (dipende dalla scelta 6, aperta).
- Decisioni aperte per Elia (con raccomandazione da presentare):
  - scelte 1-6: 1) variabili/chiavi modificabili dal portale; 2) cifratura nel DB; 3) separazione per business; 4) Impostazioni > Business; 5) MFA/SSO; 6) stato "pagata" dei documenti.
  - integrazioni (#53): 3CX (serve la licenza); desktop remoto (default consigliato RustDesk self-hosted); email CRM (default SMTP Brevo); ordine dei moduli.
  - conflitti da sciogliere con le decisioni attive: #7/#8 (tetto DB, un portale premium richiede più dati); #42/#45 (anagrafica in ClickUp); #36/#24/#25 (SDI anticipata dal livello gestionale).
- Elia ha chiesto le skill claude.ai "dashboard", "motion", "design": `design` esiste ma solo su invocazione dell'utente (la lancia Elia con /design); `dashboard` e `motion` non risultano disponibili.
- Nessun altro lavoro di codice aperto. Non committato (non toccati): `.DS_Store`, `n8n/.DS_Store`. Configurazione orchestratore già committata (2abc331).
- Portale mai provato contro ClickUp, Keycloak o backend ticket veri [NON VERIFICATO].

## Prossimo passo
1. Aprire una nuova sessione e provare l'orchestratore (deve partire come agente orchestratore, delegare con Agent/SendMessage e committare tramite archivista).
2. Impostazioni complete (Business, Variabili, Sicurezza, Ticket, CRM, Fatturazione, Notifiche) dopo le risposte di Elia alle decisioni aperte; far approvare a Elia la grafica della home sugli screenshot.
3. Confermare la lettura dei piani SLA: termine = risoluzione; prima risposta a metà termine [ASSUNZIONE NON CONFERMATA].
4. Implementare l'API ticket (`docs/ticket-backend-api.md`) nei backend di heyciar, serrandasu.it e reti.gazzolaelia.it.
5. Creare la lista ClickUp Clienti (campi: email, P.IVA, CF, telefono, attività), ID in ConfigMap; creare ruoli e claim business su Keycloak.
6. Rilascio 0.2.0 (package.json, package-lock e k8s/app.yaml ancora a 0.1.4): migrazione 005 col Job; `scripts/vps/imposta-chiavi-crm.sh` e `k8s/ingress-crm.yaml` in repo, la lista chiavi deve includere tutti i `TICKET_BACKEND_TOKEN_*` [DA VERIFICARE]. I comandi completi li prepara Claude a rilascio pronto; li esegue Elia.
7. Ancora aperti: test reale del flusso n8n proforme (#44); flusso "fattura dalla proforma" (#31); numeri doppi storici in ClickUp.

## Bloccanti e domande aperte
- Push: a inizio chiusura `git log --oneline @{u}..HEAD` è vuoto; HEAD = origin/main = d10a000 (reflog di origin/main: ultimo "update by push" a d10a000). Riferimento locale, nessun fetch eseguito [DA VERIFICARE con `git fetch`]. Dopo questa sessione restano da pushare i commit locali (decisioni #51-#53, chiusura orchestratore, home Oggi e home compatta): vedi `git log --oneline @{u}..HEAD`.
  Comando per Elia, dal Mac:
  `cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi`
  Cosa fa: invia a origin/main i commit locali (docs e codice del portale, non ancora in produzione). Rischio: basso, nessun tocco al servizio in produzione.
  Nota: il filtro sui nomi fa STOP se tra i commit da inviare c'è `k8s/secret-api.example.yaml` (nome con "secret", file di esempio senza valori [DA VERIFICARE da Elia]); per i commit di questa sessione non scatta (nessun file con quei nomi) [DA VERIFICARE dal comando].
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
- Fase 2 (SDI): oggi la fattura elettronica si emette con programma esterno (#36). Ricerca provider in sessione separata (#25). Nota di credito in Fase 2 (#24).

## Link
- Decisioni: `docs/decisions.md` (archivio: `docs/decisions-archivio.md`)
- Idee: `docs/idee.md` · Licenze: `docs/licenze-terze-parti.md`
- VPS: `docs/VPS.md` · Deploy: `docs/deploy.manifest.md` · Accessi proposti: `docs/accessi-da-creare.md`
- CRM e ticket: `docs/crm-ticket.md` · Contratto ticket: `docs/ticket-backend-api.md` · Stripe heyciar: `docs/heyciar-stripe.md`
- Wiki: `docs/wiki/indice.md` · Specifica: `SPEC.md`
- Diario: `docs/diario/2026-12-02-orchestratore.md` (precedente: `docs/diario/2026-12-02-1746-portale-interfaccia.md`)

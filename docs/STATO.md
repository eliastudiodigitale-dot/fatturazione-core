# STATO

Aggiornato: 2026-12-03 (A1-A5, P6, P7, P8 chiusi). File sovrascritto a ogni chiusura (max 80 righe).

## Fatto
- Specifica: SPEC.md (fb69474). Memoria di progetto installata.
- Fase 1 in produzione: servizio TypeScript/Node 24 (Fastify, `pg`) in `src/`; versione 0.1.4 (65e884d), immagine `fatturazione-core:0.1.4`, namespace `platform`, readyz pronto [riportato da Elia nelle chiusure precedenti]. Rilasci 0.1.0 e 0.1.1 falliti, corretti in 0.1.2 (ba3e016).
- Migrazioni `migrations/001`-`004` applicate sul VPS da Elia. Contatori 2026: fattura 8, proforma 15; prossimi numeri fattura 9, proforma 16.
- Stripe (#37): chiave di organizzazione nel Secret, mappa account in `STRIPE_BUSINESS_PER_ACCOUNT` (reti.gazzolaelia.it #39, serrandasu.it, heyciar.it), webhook unico `/webhooks/stripe`, imposte automatiche spente sui tre account (verificato 2026-11-08). Catalogo heyciar.it (4436c65, 9 prodotti, 17 prezzi, inclusive #40).
- Backup offsite Backblaze B2 (#22) verificato con `rclone cryptcheck` (b6427ee). Riconciliazione: doppioni storici solo nel rapporto (a2a929a).
- n8n: flusso "auto_pro-forma (servizio fatturazione)" acceso da Elia; il vecchio "auto_pro-forma (from clickup) +subtasks" è spento; "auto_invia copia fattura" attivo. Flusso proforme con bozza e OK su Telegram (#44) nel repo (de38db7), test OK; esecuzione reale in n8n [DA VERIFICARE].
- Ticket (#47): vivono nel backend di ogni business, il servizio li richiama via API (`docs/ticket-backend-api.md`, `src/ticket-backend.ts`, `src/ticket-ops.ts`; sync ogni TICKET_SYNC_MIN=5 min). Senza backend stanno nel DB del servizio.
- SLA (#46, #48): regole nel DB (migrazione 005: `sla_business`, `sla_piani`; `src/sla.ts`), configurabili dal portale. Heyciar 48h / 3g / 5g / 7g; altre attività 24/72 di partenza. Il piano è del cliente (`crm_clienti.piano_sla`) e del ticket.
- CRM (#42, #45): `src/crm-ops.ts`. Scheda cliente su ClickUp, poi copia in cache; contatti, note, attività, trattative, duplicati, viste nel DB.
- Avvio locale: `npm run locale` (Postgres Docker porta 55433, finti backend e ClickUp, dati demo; portale http://127.0.0.1:4380/dashboard senza Keycloak, servizio su 4381). `npm run locale:db` solo il database. `.nvmrc` = 24.
- Orchestratore (2abc331): agenti in `.claude/agents/`, comandi /orchestra, /decidi, /chiudi; `.claude/settings.json` con deny per push, reset --hard e lettura env. Che una nuova sessione parta davvero come orchestratore [DA VERIFICARE].
- Portale `/dashboard` nel servizio, NON ancora rilasciato sul VPS: login Keycloak, ruoli owner / amministrazione / assistenza; menu Oggi, Ticket, CRM, Fatturazione (sola lettura, filtri, CSV), Report, Impostazioni (SLA, Risposte rapide, Personalizza). Moduli in `src/ui/` assemblati da `src/dashboard-ui.ts`; CSRF (X-Richiesta + origine); nessuna risorsa esterna. Home Oggi (#51, #52) fino a P5 con IBM Plex Sans (#57), griglia a 12 colonne, coda azionabile (commit precedenti, vedi `git log`); `docs/licenze-terze-parti.md`.
- Fatti e non in produzione (sessione 2026-12-02/03, #54, #53; tutti con verdetto OK del revisore), esiti reali dell'ultimo (P8): 334 test su 334, typecheck OK, typecheck:test OK, build OK:
  - A1 24bb43a: cifratura di campo AES-256-GCM, HKDF, indici HMAC per la ricerca.
  - A5 2329608: guida `docs/keycloak-mfa.md` (acr/amr, console admin chiusa, prova e rollback).
  - A2+A4 75487a0: MFA obbligatoria (acr/amr/auth_time), limite e blocco sul callback, avvisi Telegram, log senza code/state.
  - P7 8cf742f: pannello di espansione dei widget della home (`#/oggi/w/<nome>` ora apre il pannello).
  - A3 304a8e3: interfaccia `Interrogabile` e `conAmbito` (app.business, app.utente) per la futura RLS, senza cambi di comportamento.
  - P6 183f6ac: ciambella e mesi cliccabili con filtri di arrivo in Ticket e Fatturazione, link al ticket corretti.
  - P8 dfa19d1: home Oggi con aggiornamento automatico (polling), indicatore e popover "Aggiornato alle" con il footer di sincronizzazione, stati di errore e sessione scaduta.

## In corso
- Nessun lavoro di codice aperto. Non committati (non toccati): `.DS_Store`, `n8n/.DS_Store`.
- Il codice non rispecchia ancora tutto #54-#57: CRM con ClickUp primaria, Fatturazione in sola lettura, RLS non ancora attiva (A3 è solo l'interfaccia) [DA VERIFICARE].
- [DA VERIFICARE] La grafica della home va approvata da Elia sugli screenshot, in particolare quella di banner e popover di P8.
- [DA VERIFICARE] Il polling di P8 non è mai stato provato con backend reali (solo test e dati locali).
- [DA VERIFICARE] I testi "Come risolvere" per numeri mancanti ed eventi sono scritti dall'agente; "Assegna a me" compare anche sui ticket già assegnati ad altri.
- [DA VERIFICARE] "proforme da fatturare" segnala anche proforme già fatturate a mano finché il flusso #31 non collega `rif_proforma`; "pagamento non tracciato" non è un pagamento reale finché non c'è la migrazione dello stato pagata (#54, da approvare).
- [DA VERIFICARE] `trustProxy` e `X-Forwarded-For` di Traefik: il blocco per IP dipende dall'IP reale.
- [DA VERIFICARE] Login mai provato con Keycloak reale; portale mai provato contro ClickUp o backend ticket veri.
- [DA VERIFICARE] `.env.example` da completare a mano da Elia con KEYCLOAK_ACR_RICHIESTO e KEYCLOAK_AMR_AMMESSI (e riallineare a `src/config.ts`).
- [DA VERIFICARE] Guida Keycloak (`docs/keycloak-mfa.md`): avviso sul namespace mancante alle righe ~66 e ~322; la frase "tutte obbligatorie" è imprecisa.
- [DA VERIFICARE] Sottotitolo della ciambella; le viste salvate non conservano il filtro stato.

## Decisioni aperte per Elia
- Un `invalid_client` di Keycloak oggi conta come rifiuto e blocca l'IP. Raccomandato: trattarlo come guasto (nessun blocco, avviso).
- `owner = '*'` in `app.business` e ambito di servizio esplicito per sync, webhook e n8n, invece di un ruolo che salta la RLS. Raccomandato: sì.
- I 17 punti del gruppo B restano aperti, in attesa delle risposte di Elia.
- Endpoint `/kpi/assegnatari`: consigliato.
- Testi secondari a 13 px e assi a 12 px dei grafici, sotto i 14 px della #57.
- Nuovo tetto numerico del DB (#8) e tempi del passaggio anagrafica ClickUp > portale (#42) [DA DEFINIRE]. Provider SDI: ricerca in sessione dedicata (#25).
- Piani SLA: confermare la prima risposta (metà termine, [ASSUNZIONE NON CONFERMATA]) e i valori per le altre attività.
- jsdom come devDependency per i test dell'interfaccia: non approvata (dipendenza, decide Elia).

## Prossimo passo
1. P9: accessibilità. Poi il gruppo B, dopo le risposte di Elia.
2. Ordine dei moduli (#55): sicurezza e impostazioni (Impostazioni > Variabili e Business, RLS, log accessi), fatturazione completa (stato pagata, SDI con provider, nota di credito #24), CRM (anagrafica nel portale, SMTP Brevo), ticketing (API nei backend), telefonia 3CX e RustDesk. Ogni migrazione nuova la approva e la applica Elia.
3. Rilascio 0.2.0 (package.json, package-lock e k8s/app.yaml ancora a 0.1.4): migrazione 005 col Job; `scripts/vps/imposta-chiavi-crm.sh` e `k8s/ingress-crm.yaml`, la lista chiavi deve includere tutti i `TICKET_BACKEND_TOKEN_*` [DA VERIFICARE]. I comandi completi li prepara Claude a rilascio pronto; li esegue Elia.
4. Altro: provare l'orchestratore in una nuova sessione; test reale del flusso n8n proforme (#44); flusso "fattura dalla proforma" (#31); numeri doppi storici in ClickUp.

## Bloccanti e note
- Push: 9 commit non pushati (7 precedenti, P8 dfa19d1 e quello di questo STATO), contati con `git log --oneline @{u}..HEAD` senza fetch [DA VERIFICARE con `git fetch`].
  Comando per Elia, dal Mac:
  `cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi`
  Cosa fa: invia a origin/main i commit locali (A1-A5, P6, P7, P8, STATO). Rischio: basso, codice del portale non in produzione; il filtro fa STOP se un nome file contiene "secret", "token" o simili [DA VERIFICARE dal comando].
- Migrazione 005 (CRM, ticket, SLA): NON applicata sul VPS; serve conferma esplicita di Elia prima del Job; i grant a `fatturazione_app` su tabelle nuove [DA VERIFICARE].
- #30: i numeri storici bloccano l'avvio; in produzione l'avvio è passato, stato [DA VERIFICARE con `scripts/rilascio/verifica.sh`]. Permesso n8n di annullare (#44) da confermare.
- Numeri doppi storici in ClickUp (fattura 2026 n.3 x3; proforma 9 e 10 x3): da controllare col commercialista.
- Chiave Stripe di organizzazione: oggi in lettura; per lo script meglio una chiave ristretta [DA VERIFICARE].
- `docs/VPS.md` riflette il 2026-11-07 (0.1.2); `docs/wiki/stack.md` e #11 parlano ancora di dashboard Next.js, il portale è nel servizio [DA VERIFICARE con Elia]; repo heyciar: catalogo "exclusive", SLA e STRIPE_PRICE_* da togliere (docs/idee.md).
- SPEC sez. 12: ruolo DB proprio per n8n (oggi superutente `services`); SSL di services-postgres (PG_SSL=disable, #17 [DA VERIFICARE]). Rollback delle migrazioni: nessuna procedura documentata [DA VERIFICARE].

## Link
- Decisioni: `docs/decisions.md` (archivio: `docs/decisions-archivio.md`) · Idee: `docs/idee.md` · Licenze: `docs/licenze-terze-parti.md`
- VPS: `docs/VPS.md` · Deploy: `docs/deploy.manifest.md` · Accessi: `docs/accessi-da-creare.md` · Keycloak MFA: `docs/keycloak-mfa.md`
- CRM e ticket: `docs/crm-ticket.md` · Contratto ticket: `docs/ticket-backend-api.md` · Stripe heyciar: `docs/heyciar-stripe.md`
- Wiki: `docs/wiki/indice.md` · Specifica: `SPEC.md` · Diario: `docs/diario/2026-12-02-orchestratore.md`

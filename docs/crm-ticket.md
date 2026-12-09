# Portale operativo: ticket, CRM, fatturazione (decisioni #42, #45, #46, #47, #59, #67, #72)

Stato: scritto e testato in locale su Node 24, **non ancora rilasciato**. Migrazioni 005-007 da applicare, Keycloak da configurare. Il portale non è mai stato provato contro ClickUp o Keycloak veri [NON VERIFICATO].

**CRM e ticket non hanno tabelle nel DB e non hanno backend dei business** (#59, #72, #74): clienti, contatti, note, attività, trattative e ticket staranno solo in ClickUp (clienti e CRM nello spazio P.Iva con il campo Business, #67; ticket con SLA, ore telefoniche e pacchetti di ore, #72). Oggi sono in costruzione (S3): le liste sono vuote, i dettagli e le scritture rispondono 501 `non_disponibile`, ma ogni scrittura controlla già il ruolo (403 se il ruolo non basta, vedi "Permessi e sicurezza"). Le parti di questo documento sui "backend dei business", sulle copie nel DB e sulla sincronizzazione descrivono il progetto precedente e restano solo come traccia di ciò che il portale dovrà fare quando sarà ricostruito su ClickUp.

## Provarlo in locale (Mac, Node 24, Docker)
```
cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use && npm run locale
```
Apre un Postgres 16 locale in Docker (`fatturazione-locale-pg`, porta 55433, dati in un volume), applica le migrazioni 001-005, inserisce dati di esempio la prima volta e avvia il servizio vero con un finto ClickUp. Poi apri **http://127.0.0.1:4380/dashboard** (nessun login: la sessione la mette lo script, solo su localhost). Altro ruolo: `npm run locale -- assistenza` (o `amministrazione`). Ctrl+C per fermare. Ripartire da zero: `docker rm -f fatturazione-locale-pg && docker volume rm fatturazione-locale-dati`. Il DB dei test è un altro container e non si tocca.

## Come funziona
Il portale (`/dashboard`) è il centro operativo: ogni sezione legge e scrive. Aspetto da prodotto professionale (modello: Linear, Stripe Dashboard, Zendesk, HubSpot): carattere Inter, icone Lucide, card con bordo sottile, un solo colore di marca (rosso, ambra e verde solo per scadenze, priorità ed esiti), movimento discreto (rispetta "riduci movimento"). Barra laterale con selettore dell'attività, barra in alto con briciole, **palette comandi** (`⌘K` o `/`: cerca ticket, clienti e documenti ed esegue azioni), menu **Nuovo** (ticket, cliente, trattativa, attività), filtri a chip, viste salvate, tema chiaro/scuro/automatico e densità (Impostazioni > Personalizza, per browser), scorciatoie da tastiera (`?`). Font e icone sono incorporati: vedi [licenze-terze-parti.md](licenze-terze-parti.md).

| Sezione | Cosa si fa | Dove stanno i dati |
|---|---|---|
| **Oggi** | solo ciò che richiede azione: ticket da prendere, SLA scaduti, SLA a rischio (entro 4 ore), mie attività scadute; elenchi brevi con "Vedi tutti" (ticket da prendere o in scadenza, miei ticket, mie attività di oggi, trattative ferme da 14 giorni, ultimi documenti) | letture dei dati sotto |
| **Ticket** | tre colonne come negli help desk professionali: viste con i numeri (Da prendere, Assegnati a me, Non assegnati, In attesa del cliente, SLA scaduti, SLA a rischio, Tutti gli aperti, Risolti di recente, Tutti) più le tue viste salvate; elenco denso con barra di priorità e countdown SLA; area di lavoro con conversazione, risposta o nota interna, "Invia e risolvi", risposte rapide con segnaposto, proprietà modificabili al volo, cliente e suoi altri ticket; selezione multipla (assegna, cambia stato); `j`/`k`, `a`, `r`, `e` | in **ClickUp** (#72); oggi in costruzione, nessuna tabella nel DB |
| **CRM** | Clienti (elenco con filtri e viste; scheda a tre colonne: informazioni modificabili su ClickUp; note, attività e cronologia filtrabile; contatti, da fare, trattative, ticket, documenti); Trattative (colonne trascinabili, valori per fase, segnale "ferma da N giorni"); Da fare (Scadute, Oggi, Prossimi 7 giorni, Più avanti, inserimento in una riga); Duplicati | in **ClickUp** (#42, #67), nessuna copia nel DB; oggi in costruzione |
| **Fatturazione** | documenti in **sola lettura**: filtri (tipo, stato, origine, anno, date, importo, testo), somma sulla selezione, importi per mese, dettaglio con righe e storico, CSV | DB del servizio (numerazione ufficiale, #1) |
| **Report** | pochi numeri per tab, scelti perché servono a decidere: Ticket (aperti, SLA %, prima risposta mediana, tempo di risoluzione, arrivati/risolti, distribuzioni), Clienti (totali, nuovi, attivi, confronto tra attività), Fatturato (totale, media, serie, primi clienti); periodo a scelta | documenti nel DB; ticket e clienti da ClickUp quando saranno costruiti |
| **Impostazioni** | SLA per attività e Risposte rapide (solo owner); Personalizza: tema chiaro/scuro/automatico e densità (tutti) | DB (`sla_business`, `sla_piani`, `risposte_rapide`); preferenze nel browser |

Chi lavora lì è un utente Keycloak: ogni accesso lo rende assegnabile ai ticket e alle attività.

### Nessun dato di esempio (#49)
Il codice del portale non contiene nomi di clienti, attività, indirizzi o numeri di prova: tutto arriva dall'API e dal DB, e senza integrazioni collegate le pagine mostrano stati vuoti che dicono cosa aspettarsi. Un test lo verifica (`tests/dashboard.test.ts`). I dati di esempio esistono solo nello script di prova locale (`npm run locale`, DB e porta separati), mai in produzione. Valori che cambiano per ambiente stanno in configurazione: attività (spazi ClickUp, Impostazioni > Business), ID ClickUp, Keycloak; SLA e risposte rapide si gestiscono dal portale.

## Ticket (#47, #72)
- I ticket stanno **solo in ClickUp**, costruiti lì con SLA, ore telefoniche e pacchetti di ore (#72); il portale è l'interfaccia di gestione. In coda dopo proforme e CRM.
- Il codice per i backend dei business (`src/ticket-backend.ts`, contratto `ticket-backend-api.md`), le fonti (`TICKET_FONTI`, `TICKET_TOKEN_*`), la sincronizzazione (`TICKET_SYNC_MIN`) e le scritture dalle fonti (`POST /v1/ticket`) sono stati tolti (S3-A): i backend di heyciar e reti non sono più collegati al servizio.
- Nessuna lista ticket del DB: le rotte `/ticket` rispondono liste vuote e 501 finché non sono costruite (le scritture dopo il controllo del ruolo `ticketScrive`).

## SLA a piani, configurabili dal portale (#46, #48)
Ore di calendario, dall'apertura del ticket. Le regole sono **diverse per ogni attività** e stanno nel **DB** (tabelle `sla_business` e `sla_piani`): si cambiano da **Impostazioni > SLA** (solo `owner`), senza toccare file né riavviare. Per ogni attività:
- **SLA standard** (prima risposta e risoluzione, priorità normale; la priorità lo scala: urgente ×0,25, alta ×0,5, bassa ×2). Se non lo imposti vale il **valore di partenza** (24 h / 72 h).
- **Piani a pagamento**: nome libero (es. `48h`), prima risposta e risoluzione. Termini fissi, la priorità non li cambia.
- **Piano dei ticket senza piano indicato**: SLA standard, oppure `nessuno` (senza SLA, best effort), oppure uno dei piani.
La migrazione 005 NON semina i piani di nessuna attività: ha solo la regola generale `'*'` (24 h / 72 h). I piani di **heyciar.it** (confermati da Elia, #79: `48h` il più alto, `3g`, `5g`, `7g`; chi non ha un piano è senza SLA) si inseriscono da **Impostazioni > SLA** dopo aver creato l'attività con l'id dello spazio ClickUp di heyciar (#48, #73): risoluzione 48/72/120/168 h, prima risposta 24/36/60/84 h. Per le altre attività nessun piano: valgono i valori di partenza finché non li imposti.
- Il piano appartiene al **cliente** (si imposta nella scheda) e vale per le attività che lo prevedono; si può anche cambiare per un singolo ticket (le scadenze si ricalcolano dall'apertura).
- Quale piano prende un ticket: quello indicato dal backend o dalla fonte (`piano_sla`), poi quello del cliente, poi il predefinito dell'attività, poi lo SLA standard.
- **Cambiare le impostazioni vale per i ticket nuovi**: i ticket già aperti mantengono le scadenze calcolate. Un piano tolto non si cancella (resta `attivo = false`) e si può rimettere; non si può più assegnare.
- I ticket senza SLA non entrano nelle percentuali SLA dei KPI.

## CRM
- **Clienti**: l'anagrafica è la lista "CLIENTI" di ClickUp, nello spazio P.Iva (#42, #67); i referenti sono subtask. Il portale la leggerà e la scriverà in diretta, con la sola cache in memoria di pochi minuti (#65), senza copie nel DB (S3).
- **Scheda cliente**: anagrafica, piano di assistenza, contatti (uno principale), attività e promemoria, note (anche fissate), trattative, ticket, documenti e cronologia unica ordinata per data.
- **Trattative**: pipeline Nuova → Contattato → Proposta → Trattativa → Vinta/Persa, per cliente o prospect, con valore, scadenza prevista e responsabile; spostare una trattativa la chiude o la riapre.
- **Da fare**: attività (chiamata, email, riunione, promemoria) con scadenza e responsabile; filtri "scadute" e "solo le mie".
- **Duplicati**: schede con la stessa P.IVA o email, da unire a mano in ClickUp.
- Contatti, note, attività, trattative e viste saranno in ClickUp (#59, #74): nessuna tabella nel DB.
- Il documento si collega alla scheda cliente col campo relazione di ClickUp (#42); nel DB nessun riferimento al cliente.

## Fatturazione
Il comportamento attuale della sezione (emissione dal portale, stato pagata, incassi) è in [portale-convenzioni.md](portale-convenzioni.md). Gli importi sono la somma delle righe, prima del bollo. La somma sopra la tabella esclude gli annullati e vale su tutta la selezione, non solo sulla pagina. Solo `owner` e `amministrazione`: `assistenza` non vede la sezione.

## Viste salvate e CSV
Ogni elenco (ticket, clienti, fatturazione) salva i filtri come "vista" personale o condivisa. L'export CSV usa gli stessi filtri e l'ambito dell'utente (Excel italiano: separatore `;`, protezione dalle formule).

## Permessi e sicurezza
| Ruolo Keycloak | Attività | Importi | Ticket | CRM | Fatturazione |
|---|---|---|---|---|---|
| `owner` | tutte | sì | tutto | tutto | sì |
| `amministrazione` | assegnate (claim `business`) | sì | sola lettura | tutto (anagrafica, trattative, note, attività, contatti) | sì |
| `assistenza` | assegnate | **no** | gestisce | note, attività, contatti (non anagrafica né trattative) | no |
- Un ruolo ristretto non vede né tocca ciò che non è della sua attività: risposta 404/403, dati tagliati nel DB.
- Ogni scrittura richiede la sessione, l'intestazione `X-Richiesta: portale` e, se presente, un'origine uguale a `DASHBOARD_URL_BASE` (protezione dalle richieste fatte da altri siti). Nessun token in pagina: solo un cookie di sessione firmato (8 ore, HttpOnly, SameSite=Lax).
- La pagina non carica nulla dall'esterno; la CSP ammette solo il suo script. Ogni testo dei dati passa da `esc()`.
- Controlli di ruolo sulle scritture (S3-A, `src/api-crm-ops.ts`, `src/api-ticket-ops.ts`): prima la sessione e il CSRF, poi il ruolo (403 `il tuo ruolo non può …`), poi la risposta 501 finché il modulo non è costruito. Anagrafica del cliente (crea, modifica, piano SLA) e trattative: `crmAnagrafica` (owner, amministrazione); contatti, note e attività: `crmScrive` (tutti i ruoli); ticket (apri, modifica, rispondi, azioni su più ticket): `ticketScrive` (owner, assistenza); viste salvate: solo sessione. Le letture richiedono solo la sessione: nessun ruolo è escluso dal CRM o dai ticket.
- Segreti (`KEYCLOAK_CLIENT_SECRET`, `DASHBOARD_SESSION_SECRET`) solo da variabili d'ambiente (Secret), mai nei log né nelle risposte.

## Keycloak (da configurare, Fase 3 della SPEC)
1. Client **confidential** con *Standard flow* e PKCE; redirect URI `https://gestione.gazzolaelia.it/dashboard/callback`; post-logout `…/dashboard/login`.
2. Ruoli `owner`, `amministrazione`, `assistenza` (realm o client). Realm come indicato da Elia (`business`).
3. Mapper del claim `business` (attributo utente multivalore → ID token; il nome si cambia con `KEYCLOAK_CLAIM_BUSINESS`). Chi non è owner e non ha attività non entra.
4. MFA obbligatorio sul realm (lo impone Keycloak).
5. Il servizio verifica l'ID token: firma RS256 con le chiavi del realm, emittente, destinatario, scadenza, nonce.

## API di lettura (token owner, dashboard o n8n; la dashboard usa gli stessi percorsi sotto `/dashboard/api`)
Filtri comuni: `business`, `fonte` (elenchi con virgola), periodo `giorni=30` oppure `da`/`a` (`AAAA-MM-GG`, ora di Roma, `a` inclusivo).
| Percorso | Cosa dà |
|---|---|
| `GET /v1/ticket` | oggi elenco vuoto; filtri previsti: `stato`, `priorita`, `assegnato`, `non_assegnati=true`, `piano` (`standard`, `nessuno`, `48h`…), `cliente`, `q`, `scaduti=true`, `ordine`, `limite` (200), `offset` |
| `GET /v1/ticket/<ref>` | oggi 501; previsto: dettaglio con cronologia e scheda cliente |
| `GET /v1/clienti`, `/v1/clienti/<id>` | oggi elenco vuoto e 501; previsti: elenco (`q`, `stato`, `con_ticket_aperti`, `senza_fatture`, `ordine`) e scheda |
| `GET /v1/kpi/panoramica`, `/kpi/serie`, `/kpi/business`, `/kpi/ticket`, `/kpi/clienti` | KPI |
| `GET /v1/filtri` | menu dei filtri (`/v1/sync/stato` è stato tolto: nessuna sincronizzazione, nessuna copia nel DB) |
Solo dal portale (sessione): `/dashboard/api/documenti`, `/documenti/<ref>`, `/documenti-riepilogo`, `/attivita`, `/opportunita`, `/clienti-duplicati`, `/viste`, `/utenti`, `/piani-sla`, `/export/<ticket|clienti|documenti>` e tutte le scritture.

## KPI (definizioni)
- **Backlog** (non risolti/chiusi), da prendere / in lavorazione / in attesa cliente, urgenti e alti aperti, età media.
- **SLA scaduti**: aperti oltre la scadenza di risposta o di risoluzione. **SLA %**: sui ticket **con SLA** (quelli "nessuno" sono esclusi).
- Prima risposta (media, mediana), tempo di risoluzione, arrivati/risolti nel periodo.
- Clienti: totali, nuovi, su più attività, attivi 12 mesi, con ticket aperti. Fatturato: righe delle fatture non annullate (prima del bollo), per attività, primi 10 clienti.

## Messa in produzione (la fa Elia; nulla è stato applicato; i comandi completi li preparo quando tutto è pronto)
Prima di ogni rilascio: commit, push (lo esegue Elia), test in locale su Node 24 sul commit di `origin/main`.
1. **Migrazione 005** (riscritta: solo utenti del portale, risposte rapide e regole SLA, nessuna tabella CRM o ticket, #59, #74) col Job (`scripts/rilascio/migra.sh 005_sla_risposte_utenti.sql`): solo tabelle nuove e permessi; non tocca documenti e contatori.
2. **Chiavi della dashboard**: `scripts/vps/imposta-chiavi-crm.sh` (KEYCLOAK_CLIENT_SECRET e DASHBOARD_SESSION_SECRET; i valori si digitano, non si vedono). I `TICKET_TOKEN_*` e `TICKET_BACKEND_TOKEN_*` già presenti nel Secret li toglie Elia a mano (non servono più).
3. **Rilascio 0.2.0** (versione da aggiornare in `package.json`, `package-lock.json`, `k8s/app.yaml`) con `scripts/rilascio/rilascia.sh`. Con la ConfigMap ancora vuota il servizio parte invariato.
4. **Lista ClickUp**: solo **Clienti** (campi email, P.IVA, CF, telefono, attività); ID in ConfigMap. Poi gli SLA di ogni attività da Impostazioni > SLA.
5. **Esposizione**: `k8s/ingress-crm.yaml` (solo `/dashboard`; il percorso `/v1/ticket` è stato tolto) [DA VERIFICARE].
6. **Keycloak** e variabili `KEYCLOAK_*`, `DASHBOARD_URL_BASE`; riavvio.
Verifica dopo ogni passo: `scripts/rilascio/verifica.sh`.

## Posta unificata (proposta, NON costruita)
Richiesta: un solo posto per leggere le email di più caselle. Valutazione:
- **Leggere le caselle (IMAP) dal servizio**: sconsigliato. Il servizio che ha i numeri fiscali avrebbe le password di tutte le caselle, e vanno gestiti riconnessioni, UIDVALIDITY e provider diversi.
- **Regola di inoltro verso una casella dedicata** (ipotesi di Elia): semplice, ma l'inoltro automatico è un punto d'attacco se una casella viene compromessa, e la casella dedicata deve comunque essere letta.
- **Ricezione per webhook** (proposta): i domini inoltrano a un indirizzo di ingresso gestito da un servizio di posta in ingresso che chiama un URL HTTPS del servizio con il messaggio. Nessuna password di caselle nel servizio, un solo segreto di firma. Da decidere: quale servizio (costo, dove sono i DNS), se i messaggi diventano ticket o restano una sezione "Posta", e per quali indirizzi. Da trattare in una sessione dedicata dopo questa.

## Limiti noti
- Mai provato contro ClickUp o Keycloak veri: formati reali (menu a tendina ClickUp, JWKS) provati solo con finti costruiti sulla documentazione [NON VERIFICATO].
- La pagina è stata eseguita in un DOM simulato (jsdom) con tutti i passaggi principali; **l'aspetto grafico non è stato visto in un browser** (il browser headless non parte in questo ambiente): da guardare a mano in locale.
- SLA in ore di calendario, non lavorative.
- I ticket (quando saranno su ClickUp) dipendono dalla disponibilità di ClickUp: con ClickUp non raggiungibile il portale risponde 502 `clickup_non_disponibile`, salvo la cache in memoria di pochi minuti.

# Migrazione 007: totale nei documenti e attività con l'id dello spazio ClickUp (BOZZA, da approvare)

File: `migrations/007_documenti_totale_attivita.sql`. Decisioni: #54.7, #59, #64, #66, #73, #74, #79. Pezzo M1b.
Stato: scritta e provata solo sul Postgres Docker di prova (`tests/migrazione-007.test.ts`). **Non applicata sul VPS.** La approva e la applica Elia (#54.7).

## Ordine obbligatorio
1. Prima la 005 e la 006 (bozze, non applicate: `docs/migrazione-006.md`), poi la 007. Servono 001-004 già applicate (lo sono).
2. **La 007 non è compatibile col codice 0.1.4.** Elimina la funzione `riserva_numero` a 5 parametri che il codice 0.1.4 chiama: tra la migrazione e il rilascio del codice nuovo (0.2.0) le riserve falliscono (fail closed: nessun numero consumato, Stripe e GoCardless ritentano). Quindi la 007 si applica **subito prima** del deploy del codice nuovo, non settimane prima come la 005 e la 006 (che il codice 0.1.4 ignora).
3. Al rilascio, nello stesso momento, Elia imposta i nuovi valori di `STRIPE_BUSINESS_PER_ACCOUNT` (account=id dello spazio) e `GC_BUSINESS_PREDEFINITO` (id dello spazio): senza, con il codice del pezzo S2 i documenti di Stripe e GoCardless con l'etichetta vecchia NON si emettono (l'attività deve esistere ed essere attiva nella tabella `business`: avviso `stripe_business_non_attivo` / `gc_business_non_attivo`, l'evento resta in coda e si riprova dopo la correzione). Con il portale e `POST /v1/documenti` per le fonti diverse da n8n vale lo stesso (400 `business_non_valido`). La fonte n8n/clickup manda ancora l'alias vecchio e non si controlla: gli alias della Configurazione del flusso n8n e gli attributi business degli utenti Keycloak li aggiorna Elia. Gli id: reti = `901510121735`, visual = `90158195857`, heyciar = `1201170000006998`.
4. **Non rieseguire una 007 già applicata**: non è idempotente (ADD COLUMN, CREATE FUNCTION e INSERT senza controlli) e la seconda esecuzione fallirebbe, senza danni (una sola transazione).
5. La Row Level Security non è qui: è nella 009 (la 008 è il centro avvisi, indipendente da questa: `docs/migrazione-008.md`).

## Cosa fa
1. `documenti.totale numeric(12,2) NOT NULL`: il totale del documento (somma degli importi delle righe, prima del bollo).
   - Backfill dai documenti esistenti: somma di `payload->'righe'->>'importo'` arrotondata a 2 decimali (stessa logica della vecchia `TOT_DOC`). Un documento senza righe (o senza nemmeno la chiave `righe`) vale 0.
   - La migrazione stampa tre NOTICE prima del backfill: documenti senza righe, documenti con una riga senza importo o con più di 2 decimali (totale arrotondato). Un importo non numerico fa fallire tutta la migrazione senza cambiare niente (provato).
2. `riserva_numero(p_ref, p_tipo, p_fonte, p_business, p_payload, p_totale numeric)`: il servizio calcola il totale dalla busta in centesimi interi (`totaleRighe` in `src/documenti.ts`) e la funzione lo scrive nella stessa INSERT del numero. SECURITY DEFINER con `search_path = public, pg_temp`, come nella 004. EXECUTE a `fatturazione_app`, revocato a PUBLIC. La vecchia firma è eliminata.
   - Fail closed (#4): totale nullo, con più di 2 decimali o fuori dai limiti = errore del DB; nel servizio un importo non valido lancia `ErroreTotale` prima di toccare il DB. Nessun numero consumato. Stripe e GoCardless trasformano l'errore in un rifiuto con avviso (`stripe_totale_non_calcolabile`, `gc_totale_non_calcolabile`).
   - Una riserva ripetuta con la stessa `ref` restituisce lo stesso documento e non cambia il totale (idempotenza).
3. `business`: tre righe con l'id dello spazio ClickUp (#66, #73): reti `901510121735` e visual `90158195857` con stato `attivo`, heyciar `1201170000006998` con stato `archiviato` (progetto fermo, #79). Colori della palette del portale (`PALETTE_BUSINESS` in `src/business.ts`): reti `#0f9a93`, visual `#7a6fe0`, heyciar `#2f6fed`. Il CHECK sull'id della 006 accetta già gli id numerici. Il nome non si salva: si legge da ClickUp.
4. Conversione delle etichette vecchie negli id: `documenti.business` `reti.gazzolaelia.it` → `901510121735`, `visual.gazzolaelia.it` → `90158195857`, `heyciar.it` → `1201170000006998`. Stessa conversione, se hanno righe, per `risposte_rapide.business`, `utenti_dashboard.business` (elenco, ordine conservato) e `sla_business`/`sla_piani` (005: nella pratica vuote).
   - I documenti con altre etichette (es. `serrandasu.it`, `gazzolaelia.it`) o senza attività **non si toccano**: la migrazione li conta e li segnala con un NOTICE (visibile nel log del Job), la verifica li elenca per etichetta con il conteggio.
   - `audit_log.business` non si converte: è append-only e racconta cosa c'era scritto allora.
   - Il trigger `documenti_no_delete` (001) blocca solo il DELETE: l'UPDATE della conversione non ne ha bisogno, nessun trigger viene disabilitato (provato dai test) e `fatturazione_app` non riceve nessun UPDATE nuovo (né su `totale` né su `business`).

Nel DB non entra nessun dato di persone o aziende: niente `cliente_task_id` né `rif_proforma` (i collegamenti sono campi relazione in ClickUp, #74). La migrazione non tocca il payload dei documenti già emessi (restano i dati del cliente di allora, da togliere con lo script di pulizia, #63.6). Dal codice del pezzo S2 i documenti nuovi hanno nel payload solo id tecnici e l'impronta HMAC del contenuto: niente cliente, righe, note, nome del progetto, `cliente_task_id`, `rif_proforma`. Nessuna migrazione nuova per questo.

Note operative sul codice S2: (a) l'impronta HMAC del contenuto è derivata da `OWNER_TOKEN` (HKDF, nessuna variabile nuova): dopo una rotazione di quel token il rinvio di una busta già riservata con una ref esistente risponde 409 `ref_con_dati_diversi` invece di restituire lo stesso documento (i documenti emessi prima di S2 si confrontano col payload in chiaro e non sono toccati); (b) le fonti diverse da n8n (Stripe, GoCardless, portale, `POST /v1/documenti` con `fonte` dashboard) richiedono che l'attività sia nella tabella `business` e attiva: senza la 007 (o con l'attività archiviata, come heyciar) non emettono.

## Cosa cambia nel codice
- `src/documenti.ts`: `riserva()` calcola il totale e chiama la nuova firma; `Documento.totale`; `ErroreTotale`.
- `src/sql.ts`: `TOT_DOC` ora legge la colonna `d.totale` (prima sommava le righe del payload). Il totale arriva dal DB con due decimali (`"120.00"`).
- `src/stripe.ts`, `src/gocardless.ts`: `ErroreTotale` diventa un rifiuto con avviso.
- I valori di `STRIPE_BUSINESS_PER_ACCOUNT`, `GC_BUSINESS_PREDEFINITO` e `STRIPE_BUSINESS_PREDEFINITO` diventano gli id degli spazi (`CRM_BUSINESS_ALIAS`, `CRM_BUSINESS_PREDEFINITO` e `TICKET_FONTI` sono state tolte in S3-A): nessuna mappa di traduzione nel codice. Esempi e documenti aggiornati (`docs/wiki/variabili.md`, test, `scripts/locale/portale-locale.ts`). `k8s/app.yaml` e `.env.example` non sono stati toccati: i valori reali li aggiorna Elia al rilascio.

## Scelte oltre il brief, da confermare
- `totale` è `NOT NULL` senza default e senza CHECK sul segno: la busta già rifiuta i totali non positivi, e per i dati storici (Stripe, GoCardless) non si vuole far fallire la migrazione per un segno.
- `p_totale` è l'ultimo parametro e va in euro con al massimo 2 decimali (altrimenti errore).
- Anche `risposte_rapide`, `utenti_dashboard` e `sla_*` sono convertite (se hanno righe), oltre ai documenti.
- Verifica e rollback hanno script propri come per la 006 (vedi sotto).

## Come applicarla
Dal **Mac**, solo dopo la 005 e la 006, subito prima del deploy 0.2.0, con un backup fresco (`scripts/rilascio/log-backup.sh`, sola lettura):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 007_documenti_totale_attivita.sql
```

Esito atteso: `ESITO: OK 007_documenti_totale_attivita.sql`. Nel log del Job compaiono i NOTICE `007: ...`: leggili, in particolare le righe `documenti NON convertiti` (sono i documenti storici con etichette che non sono tra le tre attività).
Se compare `ESITO: FALLITA`: la 007 è una sola transazione, non resta niente a metà. Leggi il motivo con `cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'kubectl -n platform logs job/fatturazione-migrazione'` e controlla con la verifica sotto se per caso era già applicata.

## Verifica dopo l'applicazione
Dal **Mac**, in sola lettura (transazione `READ ONLY`, stesso Job owner):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-007.sh
```

Output atteso: 10 righe `OK ...` e `ESITO: OK verifica 007`, poi righe `INFO`: `documenti per attività` (le etichette non convertite hanno in coda `<- NON convertita`) e due conteggi: i documenti che hanno ancora le righe nel payload (emessi prima di S2, da svuotare con lo script di pulizia) e quelli con totale 0. Una riga `KO` va riferita, non ignorata. Il controllo 2 (totale = somma delle righe del payload) riguarda solo i documenti che hanno ancora le righe nel payload: i documenti nuovi (S2) non le hanno e non sono una differenza.

## Rollback
Solo su richiesta esplicita di Elia, dopo un pg_dump fresco (stessa procedura del passo 1 del rollback in `docs/migrazione-006.md`, con un nome di Job diverso, es. `fatturazione-backup-pre007`). Dal **Mac**:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-007.sh
```

Chiede la conferma `SI`, poi (una transazione): riporta gli id alle etichette vecchie, toglie le tre righe di `business` e la colonna `totale`, ripristina `riserva_numero` a 5 parametri (con i grant della 002). Esito atteso: `ESITO: OK rollback 007`. Provato solo sul DB di prova (`tests/migrazione-007.test.ts`), **mai sul VPS** [DA VERIFICARE]. Dopo il rollback serve il codice 0.1.4 (la funzione a 6 parametri non c'è più).

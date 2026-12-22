# Dati storici: fatture pagate e pulizia (rilascio 0.2.0)

Due script che lanci tu dal Mac, entrambi con **anteprima di default** (non scrivono nulla) e scrittura solo con `--scrivi` più la conferma `SI`. Decisioni: #61 (fatture Stripe e GoCardless già emesse da segnare pagate), #63.6 e #63.7 (pulizia dei dati storici: prima si abbina, poi si cancella), #85 (contenuto degli eventi), #59, #74, #97 (nel DB nessun dato di persone o aziende), #4 (nel dubbio non si scrive), #10 (il servizio usa `fatturazione_app`, le migrazioni e la pulizia l'owner).

| Script | Cosa fa | Ruolo DB | Quando |
|---|---|---|---|
| `scripts/rilascio/segna-pagate-storiche.sh` | segna pagate le fatture Stripe/GoCardless non ancora pagate, rileggendo l'incasso dalle API (sola lettura) | `fatturazione_app` | dopo le migrazioni 006 e 007 |
| `scripts/rilascio/pulisci-dati-storici.sh` | toglie cliente, righe, note e nome del progetto dal payload dei documenti già abbinati a ClickUp, e il contenuto degli eventi già elaborati | anteprima: `fatturazione_app`; scrittura: **owner** | dopo l'abbinamento con ClickUp (#63.6), dopo il primo script e **dopo la migrazione 007 e dopo verifica-007** |

Ordine: 007 applicata e verificata, poi **segna-pagate**, poi **pulisci** (che toglie le righe dal payload). Il totale è nella colonna `documenti.totale` solo dopo la 007: per questo la pulizia non parte senza.

I `.sh` fanno tutto da soli: aprono il tunnel verso Postgres (port-forward sul pod, sul VPS non si apre nessuna porta), leggono dai Secret le credenziali e le chiavi **solo dentro variabili d'ambiente** (non si stampano, non si scrivono su file, non passano da riga di comando) e chiudono il tunnel alla fine. I valori dei Secret non li vedi tu e non li vede Claude.

**Quando**: dopo il rilascio (sezione C di `docs/deploy.manifest.md`) e **prima** di togliere `STRIPE_API_KEY` e `GC_API_TOKEN` dal Secret. Si lanciano dal Mac, mai sul VPS.

**Accesso al VPS**: questi due script usano ancora `kubectl` senza `sudo`. Secondo la nota in `docs/migrazione-011.md` (2026-12-21) l'utente `elia` oggi può farlo; se si fermano per i permessi (per esempio dopo la restrizione prevista in #157.7), non aggirarli e chiedi a Claude l'adattamento [DA VERIFICARE].

## Prima volta (Mac)

Le dipendenze di sviluppo devono essere installate (serve `tsx`, nessun pacchetto nuovo):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && npm ci --ignore-scripts
```

Gli script usano la porta locale 55434 per il tunnel (diversa da 55432 dei test e 55433 del DB locale). Se è occupata: `PORTA_LOCALE=55440 scripts/rilascio/...sh`.

## Script A: segnare pagate le fatture Stripe e GoCardless (#61)

Prerequisito: migrazioni 006 (già applicata il 2026-12-12) e **007** applicate (serve `documenti.totale`); altrimenti lo script si ferma con un messaggio e non fa nulla.

**1. Anteprima** (legge il DB e le API di Stripe e GoCardless in sola lettura, non scrive):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/segna-pagate-storiche.sh
```

Ti stampa conteggi e, per ogni fattura, solo `id` del documento, numero/anno, fonte e esito. Esiti:
- `da_segnare`: l'API conferma l'incasso (invoice `paid`, payment_intent `succeeded`, pagamento GoCardless `paid_out`), in euro, importo uguale al totale: si segna pagata con la data dell'incasso;
- `gia_registrato`: esiste già una riga in `pagamenti` con quel riferimento (anche se una persona ha poi tolto lo stato pagata): **non si rimette pagata**;
- `non_incassato`, `importo_diverso`, `valuta_non_eur`, `data_non_ricavabile`, `riferimento_mancante`, `lettura_fallita`: non si tocca nulla e restano da guardare a mano (nel dubbio non si segna, #4). Per `lettura_fallita` c'è solo un codice (mai il messaggio dell'API).

Date: per le fatture Stripe con invoice la data è quella in cui Stripe ha segnato il pagamento; per i `payment_intent` senza invoice è la **creazione** del pagamento; per GoCardless è la data di **addebito** (`charge_date`), che può precedere di qualche giorno il versamento (con i webhook il servizio usa la data dell'evento `paid_out`, che dall'API del pagamento non si ricava). Le righe approssimate sono contate a parte nell'anteprima.

Chiavi: il `.sh` legge `STRIPE_API_KEY` e `GC_API_TOKEN` dal Secret `fatturazione-api-secrets`. Se le chiavi sono state cambiate dal portale (Variabili, #91), il Secret può essere vecchio o vuoto: in quel caso lo script dà `lettura_fallita` oppure si ferma con "manca STRIPE_API_KEY" (o "manca GC_API_TOKEN") e **non scrive**.

**2. Scrittura**, dopo aver letto l'anteprima. Rifà l'anteprima e chiede di digitare `SI`; qualunque altra risposta annulla senza scrivere. Non esiste un'opzione che salti la conferma:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/segna-pagate-storiche.sh --scrivi
```

Registra gli incassi con la stessa funzione del servizio (`registraPagamento`): una transazione per documento, `pagato_registrato_da` = `servizio:stripe` o `servizio:gocardless`, una riga in `pagamenti` col riferimento esterno (`stripe:<id>`, `gocardless:<id>`) e una riga nel registro delle attività (solo conteggi).

**3. Controllo e idempotenza**: rilancia l'anteprima (punto 1). Dopo una scrittura riuscita non deve più comparire "da segnare pagate". Lanciare di nuovo `--scrivi` non aggiunge niente (non chiede nemmeno la conferma).

## Script B: pulizia dei dati storici (#63.6, #85)

Prerequisiti:
- **migrazione 007 applicata e `verifica-007` con esito OK** (`scripts/rilascio/verifica-007.sh`): il backfill di `documenti.totale` legge le righe dal payload, che la pulizia toglie; senza la 007 i totali resterebbero a 0 in modo irreversibile. Lo script lo controlla (colonna `documenti.totale`) e, se manca, stampa `STOP: migrazione 007 non applicata (...)` ed esce con codice 2, sia in anteprima sia in scrittura. Che la colonna esista non prova che il backfill sia corretto: per questo serve anche `verifica-007`;
- i documenti devono essere **già abbinati alle schede ClickUp** (`clickup_task_id` presente: i dati del cliente vivono lì). Un documento senza task ClickUp non si tocca e viene elencato per `id`.

**1. Anteprima** (solo SELECT, ruolo `fatturazione_app`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/pulisci-dati-storici.sh
```

Mostra: quanti documenti hanno dati nel payload (per categoria: cliente, righe, note, rif_proforma, altri dati di fonte), quanti sono abbinati (da pulire) e quali **non** lo sono (restano intatti, elencati per id), quanti eventi hanno ancora il contenuto, e i permessi del ruolo con cui è connesso. Con `fatturazione_app` leggerai **"UPDATE su documenti.payload NO"**: è normale, vedi sotto.

**2. Scrittura** (ruolo **owner**, quello del Job di migrazione; il `.sh` lo prende da solo con `--scrivi`). Chiede `SI`, pulisce in **una sola transazione** (o tutto o niente) e poi ricontrolla:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/pulisci-dati-storici.sh --scrivi
```

Cosa fa:
- il payload dei documenti abbinati si riduce alla **lista bianca** di ciò che il servizio scrive oggi: `impronta`, `rata`, `versione` e gli id tecnici di `dati_fonte` (ClickUp: `task_progetto_id`, `list_id_documenti`, `campo_relationship_id`; Stripe: `invoice_id`, `payment_intent_id`, `numero_stripe`, `account`; GoCardless: `payment_id`, `subscription_id`). Ogni altra chiave, anche mai vista, si toglie. Numero, data, stato, totale, attività e id della task non cambiano;
- gli eventi si svuotano (`raw` = `{}`) con la stessa regola del servizio (`riprendi`, #85): quelli **già elaborati** o fuori dalla finestra di ripresa di 30 giorni. Gli eventi non elaborati ancora in finestra **tengono** il contenuto, perché servono a riprovarli;
- scrive una riga nel registro delle attività con i soli conteggi.

**3. VACUUM** (lo script **non** lo lancia: lo lanci tu, dopo la pulizia). Un UPDATE lascia le vecchie versioni delle righe nelle pagine del DB finché non si fa il VACUUM; con `FULL` le tabelle (pochi KB) vengono riscritte e i dati cancellati spariscono davvero. Blocca per un attimo le due tabelle, quindi fallo con il servizio fermo da richieste (ad esempio fuori orario):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo -v && P=$(sudo k3s kubectl -n platform get pod -l app=services-postgres -o name | head -1) && sudo k3s kubectl -n platform exec "$P" -- psql -U fatturazione -d fatturazione -c "VACUUM (FULL, ANALYZE) documenti" -c "VACUUM (FULL, ANALYZE) eventi_ricevuti"'
```

(Dal Mac, con la VPN accesa; ti chiede la password di `sudo`. Il comando usa il socket locale del pod come quelli di `docs/migrazione-006.md`. [DA VERIFICARE]: che lo script di pulizia non stampi a video un comando diverso; se lo fa, usa questo.) Alternativa più leggera ma meno radicale: `VACUUM (ANALYZE)` senza `FULL`.

**4. Controllo**: rilancia l'anteprima (punto 1): deve dire "abbinati a una task ClickUp, da pulire: 0" e "da svuotare: 0".

## Perché la pulizia usa il ruolo owner

Il ruolo `fatturazione_app` ha UPDATE su `documenti` solo per `stato`, `clickup_task_id`, `note_annullo` (migrazione 002) e per le quattro colonne di pagamento (006); la 007 e la 008 non aggiungono altro. **Manca UPDATE su `documenti.payload`**: lo script lo verifica con `has_column_privilege` e, se il ruolo non basta, non scrive quella parte, lo dice e esce con codice 1. Su `eventi_ricevuti` l'app ha invece UPDATE completo (002). Nessuna migrazione nuova (#54.7): si usa l'owner, lo stesso del Job di migrazione. Con `--scrivi` il `.sh` legge `PG_USER` e `PG_PASS` da `fatturazione-secrets` (le stesse credenziali del Job) solo in variabili d'ambiente per la durata dello script.

Alternativa più rigida, se preferisci che l'owner non passi mai dal Mac: far girare la pulizia come Job di migrazione (`k8s/migrazione-job.yaml`, `psql -f`) con un file SQL equivalente; oggi non esiste, andrebbe scritto e provato a parte.

## Cosa NON fanno

- Non toccano ClickUp, Stripe e GoCardless in scrittura (solo letture, e solo lo script A).
- Non toccano `storico` e `audit_log` (append-only).
- La pulizia non ricava nulla da ClickUp: "abbinato" significa soltanto `clickup_task_id` presente nel DB.
- I **backup già fatti** (CronJob e copia B2) contengono ancora i dati: scadono in circa 30 giorni (#63.6, #22).
- Dopo la pulizia un ritentativo di una busta n8n con la stessa `ref` di un documento storico non verrebbe più riconosciuto come identico (il contenuto in chiaro non c'è più e i documenti vecchi non hanno l'impronta): darebbe 409 `ref_con_dati_diversi`. Con n8n fuori dal flusso (#62) non dovrebbe capitare.

## Sicurezza e output

Nessuno dei due script stampa nomi, email, P.IVA, righe o importi: solo conteggi, `id` dei documenti, numero/anno/tipo/stato, esiti e codici di errore. I messaggi di errore di Stripe, GoCardless e Postgres non si stampano (solo un codice). Senza terminale interattivo non scrivono mai. Il `.sh` non usa `set -x` e non legge file `.env`.

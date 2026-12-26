# Dati storici: fatture pagate e pulizia

Due script che lanci tu, entrambi con un'anteprima in sola lettura prima di scrivere: il primo dal Mac (scrive solo con `--scrivi` e `SI`), il secondo sul VPS (scrive solo dopo `PULISCI`). Decisioni: #61 (fatture Stripe e GoCardless già emesse da segnare pagate), #63.6 e #63.7 (pulizia dei dati storici: prima si abbina, poi si cancella), #85 (contenuto degli eventi), #59, #74, #97 (nel DB nessun dato di persone o aziende), #4 (nel dubbio non si scrive), #10 (il servizio usa `fatturazione_app`, le migrazioni e la pulizia l'owner).

| Script | Cosa fa | Ruolo DB | Quando |
|---|---|---|---|
| `scripts/rilascio/segna-pagate-storiche.sh` | segna pagate le fatture Stripe/GoCardless non ancora pagate, rileggendo l'incasso dalle API (sola lettura) | `fatturazione_app` | dopo le migrazioni 006 e 007 |
| `pulizia.sh` (sul VPS, nel pacchetto del rilascio) | toglie cliente, righe, note e nome del progetto dal payload dei documenti già abbinati a ClickUp, e il contenuto degli eventi già elaborati | Job con ruolo **owner** | dopo l'abbinamento con ClickUp (#63.6), dopo il primo script e con **verifica-007** OK |

Ordine: **segna-pagate**, poi **pulizia** (che toglie le righe dal payload).

Il primo, dal Mac, fa tutto da solo: apre il tunnel verso Postgres (port-forward sul pod, sul VPS non si apre nessuna porta), legge dai Secret le credenziali e le chiavi **solo dentro variabili d'ambiente** (non si stampano, non si scrivono su file, non passano da riga di comando) e chiude il tunnel alla fine. I valori dei Secret non li vedi tu e non li vede Claude.

**Quando** (script A): dopo il rilascio e **prima** di togliere `STRIPE_API_KEY` e `GC_API_TOKEN` dal Secret. Si lancia dal Mac, mai sul VPS.

**Accesso al VPS**: lo script A usa ancora `kubectl` senza `sudo`. Se si ferma per i permessi (#157.7, #172), non aggirarlo e chiedi a Claude l'adattamento [DA VERIFICARE].

## Prima volta (Mac)

Le dipendenze di sviluppo devono essere installate (serve `tsx`, nessun pacchetto nuovo):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && npm ci --ignore-scripts
```

Lo script usa la porta locale 55434 per il tunnel (diversa da 55432 dei test e 55433 del DB locale). Se è occupata: `PORTA_LOCALE=55440 scripts/rilascio/...sh`.

## Script A: segnare pagate le fatture Stripe e GoCardless (#61)

Prerequisito: migrazioni 006 e 007 applicate (serve `documenti.totale`); altrimenti lo script si ferma con un messaggio e non fa nulla.

**1. Anteprima** (legge il DB e le API di Stripe e GoCardless in sola lettura, non scrive):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/segna-pagate-storiche.sh
```

Ti stampa conteggi e, per ogni fattura, solo `id` del documento, numero/anno, fonte e esito. Esiti:
- `da_segnare`: l'API conferma l'incasso (invoice `paid`, payment_intent `succeeded`, pagamento GoCardless `paid_out`), in euro, importo uguale al totale: si segna pagata con la data dell'incasso;
- `gia_registrato`: esiste già una riga in `pagamenti` con quel riferimento (anche se una persona ha poi tolto lo stato pagata): **non si rimette pagata**;
- `non_incassato`, `importo_diverso`, `valuta_non_eur`, `data_non_ricavabile`, `riferimento_mancante`, `lettura_fallita`: non si tocca nulla e restano da guardare a mano (nel dubbio non si segna, #4). Per `lettura_fallita` c'è solo un codice (mai il messaggio dell'API).

Date: per le fatture Stripe con invoice la data è quella in cui Stripe ha segnato il pagamento; per i `payment_intent` senza invoice è la **creazione** del pagamento; per GoCardless è la data di **addebito** (`charge_date`), che può precedere di qualche giorno il versamento. Le righe approssimate sono contate a parte nell'anteprima.

Chiavi: il `.sh` legge `STRIPE_API_KEY` e `GC_API_TOKEN` dal Secret `fatturazione-api-secrets`. Se le chiavi sono state cambiate dal portale (Variabili, #91) o tolte dal server (`togli-chiavi-server.sh`), lo script dà `lettura_fallita` oppure si ferma con "manca STRIPE_API_KEY" (o "manca GC_API_TOKEN") e **non scrive**.

**2. Scrittura**, dopo aver letto l'anteprima. Rifà l'anteprima e chiede di digitare `SI`; qualunque altra risposta annulla senza scrivere. Non esiste un'opzione che salti la conferma:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/segna-pagate-storiche.sh --scrivi
```

Registra gli incassi con la stessa funzione del servizio (`registraPagamento`): una transazione per documento, `pagato_registrato_da` = `servizio:stripe` o `servizio:gocardless`, una riga in `pagamenti` col riferimento esterno (`stripe:<id>`, `gocardless:<id>`) e una riga nel registro delle attività (solo conteggi).

**3. Controllo e idempotenza**: rilancia l'anteprima (punto 1). Dopo una scrittura riuscita non deve più comparire "da segnare pagate". Lanciare di nuovo `--scrivi` non aggiunge niente (non chiede nemmeno la conferma).

## Script B: pulizia dei dati storici (#63.6, #85, #209)

Sul VPS, nella sessione root, dopo il rilascio (`docs/deploy.manifest.md`):

```
bash /root/fatturazione/0.2.5/pulizia.sh
```

Fa da sé, nell'ordine: verifica-007, conteggio in sola lettura (solo numeri e id; i documenti senza task ClickUp non si toccano e sono elencati per id), conferma `PULISCI`, backup verificato, cancellazione in una sola transazione, `VACUUM (FULL)`, nuovo conteggio e verifica-007.

- Il payload dei documenti abbinati si riduce alla **lista bianca** di ciò che il servizio scrive oggi: `impronta`, `rata`, `versione` e gli id tecnici di `dati_fonte` (ClickUp: `task_progetto_id`, `list_id_documenti`, `campo_relationship_id`; Stripe: `invoice_id`, `payment_intent_id`, `numero_stripe`, `account`; GoCardless: `payment_id`, `subscription_id`).
- Gli eventi si svuotano (`raw` = `{}`) se già elaborati o più vecchi di 30 giorni (#85).
- Numeri, date, totali, stati, contatori e id degli eventi non cambiano: se cambiassero, la transazione si annulla.
- Note di annullo e storico non si toccano: il conteggio dice quanti ne restano con dati (`altri_...`).

Mai eseguito sul VPS [DA VERIFICARE].

## Cosa NON fanno

- Non toccano ClickUp, Stripe e GoCardless in scrittura (solo letture, e solo lo script A).
- Non modificano `storico` né le righe già scritte di `audit_log` (ognuno ne aggiunge una con i soli conteggi).
- La pulizia non ricava nulla da ClickUp: "abbinato" significa soltanto `clickup_task_id` presente nel DB.
- I **backup già fatti** contengono ancora i dati: i dump sul VPS scadono in 30 giorni; le copie su B2 hanno un blocco di 30 giorni e la chiave non può cancellarle, quindi senza una regola di scadenza sul bucket restano [DA VERIFICARE] (#63.6, #22).
- Dopo la pulizia un ritentativo di una busta n8n con la stessa `ref` di un documento storico non verrebbe più riconosciuto come identico: darebbe 409 `ref_con_dati_diversi`. Con n8n fuori dal flusso (#62) non dovrebbe capitare.

## Sicurezza e output

Nessuno dei due stampa nomi, email, P.IVA, righe o importi: solo conteggi, `id` dei documenti, numero/anno/tipo/stato, esiti e codici di errore. I messaggi di errore di Stripe, GoCardless e Postgres non si stampano dallo script A (solo un codice). Senza terminale interattivo lo script A non scrive mai. Non usa `set -x` e non legge file `.env`.

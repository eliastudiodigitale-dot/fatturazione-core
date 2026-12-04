# Migrazione 006: base enterprise (BOZZA, da approvare)

File: `migrations/006_impostazioni_business_pagata.sql`. Decisioni: #54, #58 (D1-D17), #8, #10, #22.
Stato: scritta e provata solo sul Postgres Docker di prova. **Non applicata sul VPS.** La approva e la applica Elia (#54.7).

## Ordine obbligatorio
1. Applicare DOPO la 005 (la 006 modifica tabelle create dalla 005). La 005 oggi non è ancora applicata sul VPS: va applicata prima, con il suo Job.
2. Applicare PRIMA del rilascio del codice che usa le tabelle nuove. Il codice attuale (0.1.4) non le conosce e continua a funzionare.
3. **Non rieseguire una 006 già applicata**: il file non è idempotente (CREATE TABLE senza IF NOT EXISTS) e la seconda esecuzione fallirebbe (senza danni, è una sola transazione). Dopo l'applicazione si verifica e basta.
4. La Row Level Security non è qui: è in una 007 dedicata (#58 D2).

## Cosa cambia
Tabelle nuove:
- `business`: id, nome, etichetta, colore, stato (`attivo`/`archiviato`). Nessun DELETE: "elimina" = archivia. Seed: reti.gazzolaelia.it, visual.gazzolaelia.it, serrandasu.it, heyciar.it, gazzolaelia.it (nomi ed etichette modificabili dal portale).
- `impostazioni`: chiave, valore jsonb, solo valori non segreti.
- `segreti`: valore cifrato; il DB rifiuta tutto ciò che non ha esattamente il formato di `src/cifratura.ts` (`c1`, kid canonico, iv di 16 caratteri, testo cifrato, tag di 22 caratteri) e il kid dichiarato nel testo deve coincidere con la colonna `kid` (obbligatoria). Un segreto in chiaro non si salva per errore. Vista `segreti_meta` (chiave, kid, impostata_il, impostata_da) per l'elenco, senza il cifrato. Nessun DELETE.
- `audit_log`: append-only.
  - UPDATE sempre bloccato (anche per il superutente e per l'owner).
  - DELETE ammesso solo su righe con più di 365 giorni e solo dal proprietario della tabella (retention, D12); l'app non ha il privilegio DELETE.
  - TRUNCATE bloccato da un trigger a livello di istruzione (e l'app non ha il privilegio).
  - L'app può inserire solo le colonne `chi, ruolo, azione, oggetto, business, dettagli, rete`: `id` e `quando` li assegna il DB, quindi nessuna riga si può retrodatare.
  - `rete` accetta solo IP ridotti: esattamente /24 per IPv4 e /48 per IPv6 (D12). Un IP completo o altre maschere (/25, /64, /16...) sono rifiutati; il servizio deve mascherare prima di scrivere. Lo stesso vale per `sessioni.rete`.
- `sessioni`: hash del token, sub, scadenze, acr/amr, ruoli. Unica tabella con DELETE per l'app (pulizia delle scadute). L'app aggiorna solo `ultimo_uso`, `ultima_autenticazione`, `revocata_il`: `scade_il` non si allunga.
- `pagamenti`: singoli incassi, `riferimento_esterno` unico (idempotenza Stripe/GoCardless), importo > 0, nessun UPDATE né DELETE.

Tabelle esistenti:
- `documenti`: nuove colonne `data_pagamento`, `scadenza`, `metodo_pagamento` (bonifico, stripe, gocardless, contanti, altro), `pagato_registrato_da`. L'app ha UPDATE esattamente su 7 colonne: le 3 della 002 (`stato`, `clickup_task_id`, `note_annullo`) più queste 4; mai su id, ref, anno, tipo, numero, data_riserva, fonte, business, payload (verificato dai test con `information_schema.column_privileges`). I trigger esistenti (`documenti_no_delete`, `storico_append_only`) non bloccano questi UPDATE: provato dai test.
- `crm_clienti`, `crm_contatti`, `ticket`, `crm_note`, `ticket_messaggi`: colonne cifrate e indici HMAC (`*_idx`) AFFIANCATI a quelle in chiaro, che non si toccano (#58 D4), più `kid` per riga (rotazione, D8). Un CHECK per tabella (`*_kid_richiesto`) impone che un valore cifrato o un indice abbia sempre il `kid`.
- `crm_note.testo` diventa facoltativo (almeno uno tra `testo` e `testo_cifrato`).

Nessuna tabella dà TRUNCATE all'app.

Scelte oltre il brief iniziale, da confermare:
- `sessioni.ultima_autenticazione` (riautenticazione entro 15 minuti, D11).
- `telefono_idx` su `crm_clienti` e `crm_contatti` (scheda cliente in arrivo dalla telefonia, #55; D4 prevede indici solo per P.IVA, CF ed email).
- `testo_cifrato` su `crm_note`, `ticket`, `ticket_messaggi` (D4 cifra note e corpo dei messaggi).
- Grant ancora più stretti della 005: UPDATE per colonna su `business`, `impostazioni`, `segreti`, `sessioni`; INSERT per colonna su `audit_log`.
- `rete` di tipo `cidr` con maschera obbligatoria esatta (/24 e /48).

## Limiti noti e lavoro futuro
- **Segreti**: con un solo ruolo di app il servizio deve poter leggere `segreti` per decifrare. La vista `segreti_meta` separa solo l'elenco (una `SELECT *` non può far trapelare il cifrato). Una separazione vera richiederebbe un secondo ruolo DB: tocca l'autenticazione, decide Elia. Il cifrato da solo è inutile senza la chiave principale nel Secret k8s.
- **Retention audit**: la 006 consente la cancellazione delle righe oltre 365 giorni, ma il **Job periodico di pulizia non esiste ancora** (lavoro futuro: CronJob come owner con `DELETE FROM audit_log WHERE quando < now() - interval '365 days'`). Non serve prima di un anno di dati.
- **Promemoria per la 007 (RLS)**: `pagamenti`, `impostazioni` e `sessioni` non hanno la colonna `business` (`audit_log` ce l'ha come testo libero, `business` non ha FK da nessuna parte). La 007 dovrà decidere: `pagamenti` si lega al business tramite `documenti.business`; `impostazioni` e `sessioni` sono globali o richiedono una colonna.

## Come approvarla
Leggere `migrations/006_impostazioni_business_pagata.sql` (la testata riassume tutto). Se va bene, rispondere "approvo la 006"; se vuoi cambiare qualcosa, indicare quali delle scelte oltre il brief togliere.

## Come applicarla
Prima la 005, solo se non è già applicata. Poi la 006. Dal **Mac**, uno alla volta (ogni file è una transazione unica: se qualcosa fallisce non cambia nulla). Prima controlla che il backup notturno sia andato a buon fine (`scripts/rilascio/log-backup.sh`, sola lettura) oppure fai un dump fresco (vedi "Rollback", passo 1).

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 005_crm_ticket.sql
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 006_impostazioni_business_pagata.sql
```

Lo script (via SSH, host `vps-se`) carica il file nella ConfigMap `fatturazione-migrazioni`, lancia il Job `fatturazione-migrazione` col ruolo owner e stampa `ESITO: OK <file>` oppure `ESITO: FALLITA <file>`. Non è mai stato provato sul VPS [DA VERIFICARE].

### Se compare `ESITO: FALLITA`
1. Non rilanciare subito. La 006 è una sola transazione: non resta niente a metà.
2. Leggi il motivo dal **Mac**: `cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'kubectl -n platform logs job/fatturazione-migrazione'`
3. Controlla se per caso la 006 era già applicata: `cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-006.sh`.
   - Se la verifica dà tutti `OK`, la 006 **è già applicata**: non rieseguirla. Il messaggio dell'errore era probabilmente `already exists`.
   - Se la verifica fallisce con `does not exist`, la 006 non è applicata: manda il log del passo 2 prima di riprovare. Cause probabili: la 005 non è applicata (colonne o tabelle mancanti), o il Job non è raggiungibile.

## Verifica dopo l'applicazione
Dal **Mac** (sola lettura: transazione `READ ONLY`, stesso Job owner delle migrazioni):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-006.sh
```

Output atteso: 7 righe `OK ...` e `ESITO: OK verifica 006` (business attive, 7 tabelle/vista, 4 colonne di pagamento, 7 colonne UPDATE su `documenti`, DELETE solo su `sessioni`, nessun TRUNCATE, trigger dell'audit). Qualsiasi riga `KO` va riferita, non ignorata. Lo script sostituisce la ConfigMap e il Job di migrazione come `migra.sh` e non cambia dati.

Alternativa a mano, dal **Mac**, senza Job (pod e ruolo [DA VERIFICARE]: etichetta `app=services-postgres` e namespace `platform` da `docs/VPS.md`, ruolo `fatturazione`, autenticazione locale del contenitore non verificata):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'kubectl -n platform exec -i $(kubectl -n platform get pod -l app=services-postgres -o name | head -1) -- psql -U fatturazione -d fatturazione -c "SELECT id, stato FROM business ORDER BY id"'
```

Poi controlla che il servizio 0.1.4 sia ancora pronto (`/readyz`), dal **Mac**:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh
```

## Rollback
Distrugge i dati nuovi (audit, segreti, pagamenti, sessioni, business, impostazioni, colonne cifrate): usarlo solo prima che il codice nuovo scriva dati veri, oppure dopo un dump. Non esiste una procedura generale per le migrazioni (`docs/deploy.manifest.md`): questa è specifica della 006 e **non è mai stata provata sul VPS** [DA VERIFICARE]. È stata provata solo su una copia del DB di prova.

1. **pg_dump fresco**, dal **Mac**: lancia il CronJob di backup una volta sola (nome del CronJob da `docs/VPS.md`, ricostruito e non riletto dal server [DA VERIFICARE]) e controlla che finisca bene (il log elenca il file creato nel PVC `fatturazione-backup`):

   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'kubectl -n platform create job --from=cronjob/fatturazione-backup fatturazione-backup-pre006 && kubectl -n platform wait --for=condition=complete job/fatturazione-backup-pre006 --timeout=180s && kubectl -n platform logs job/fatturazione-backup-pre006'
   ```

   Se il Job fallisce o il dump è scartato (oltre 20 MB), fermati: niente rollback senza dump.
2. **Rollback**, dal **Mac** (chiede conferma scrivendo `SI`; usa `scripts/rilascio/rollback-006.sql`, che rifiuta il rollback se esistono note CRM con solo testo cifrato):

   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-006.sh
   ```

   Esito atteso: `ESITO: OK rollback 006`. Se compare `FALLITO`, la transazione è annullata e lo schema resta quello della 006: leggi il log (`ssh vps-se 'kubectl -n platform logs job/fatturazione-migrazione'`).
3. **Pulizia**, dal **Mac**, quando il dump non serve più: `cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'kubectl -n platform delete job fatturazione-backup-pre006'`. Il file del dump resta nel PVC secondo la retention del backup.
4. Dopo il rollback non rieseguire la 006 senza averla riletta: se serve ripartire, è una nuova applicazione con `migra.sh`.

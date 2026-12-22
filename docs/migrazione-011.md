# Migrazione 011: export del registro su B2 (BOZZA, da approvare)

File: `migrations/011_export_registro.sql`. Decisioni: #151, #156, #164, #169, #161, #54.7, #59, #170.
Stato: scritta e provata solo sul Postgres Docker di prova (`tests/migrazione-011.test.ts`). **Non applicata sul VPS.** La approva e la applica Elia.

## In parole semplici
**Cosa fa.** Il portale tiene un "registro" di chi ha fatto cosa. Questa modifica al database prepara la copia oraria di quel registro (e degli accessi) su Backblaze B2 e permette di tenere nel database solo gli ultimi 30 giorni.

**Perché.** Il registro completo sta su B2, dove per 12 mesi non si può modificare né cancellare. Nel database basta il recente (#156).

**Rischio.** Basso. Aggiunge una colonna e una tabella piccola e non cancella niente quando la applichi. Una riga del registro si cancella solo se ha **più di 30 giorni ed è già stata copiata**: finché la copia non parte, non si cancella nulla. Se l'applicazione fallisce, non cambia nulla.

**Quando.** Entra nel rilascio 0.2.0 insieme alle altre migrazioni, subito prima del deploy. Se la copia su B2 non è pronta, il rilascio si fa senza la 011 (#170). Il programma che copia il registro fa parte del servizio: la copia parte solo con la 011 applicata e le tre variabili B2 impostate (gruppo "Archivio su B2").

## Cosa cambia nel database

| dove | cosa |
| --- | --- |
| `audit_log` (il registro) | colonna `txid` (numero dell'operazione che ha salvato la riga) e indice `(txid, id)`; le righe già presenti ricevono il valore della migrazione |
| `export_cursore` (nuova) | una riga per ognuno dei tre flussi (`operazioni`, `accessi`, `accessi_admin`): a che punto è la copia. Nessun dato personale |
| cancellazione del registro | da "oltre 365 giorni" a "oltre 30 giorni **e** già copiata"; la fa il servizio con `pulisci_audit_log(limite)` |

Permessi del servizio: può leggere e aggiornare lo stato della copia, non crearlo né cancellarlo; non ha il permesso di cancellare il registro. Numero del file e punti di ripresa non possono tornare indietro.

**Limite noto.** Se qualcuno prendesse il controllo del programma, potrebbe far credere che la copia sia avanti. Restano comunque gli ultimi 30 giorni nel database e i file già su B2.

**Ritardo possibile.** La copia salta le righe finché c'è un'operazione ancora aperta nel Postgres (anche di un altro database dello stesso server, che è condiviso). Non si perde niente: le righe escono al giro successivo. Se una riga resta non copiata da oltre 24 ore arriva l'avviso "righe del registro non copiate".

**Accessi arrivati tardi.** Il servizio rilegge ogni volta le ultime 24 ore di accessi. Se Keycloak registrasse un accesso con più di 24 ore di ritardo, quell'accesso non verrebbe copiato su B2 e nessun avviso lo direbbe. Non ce lo aspettiamo (Keycloak scrive gli eventi subito) e il limite è accettato.

**Possibili doppioni.** Quando gli accessi sono molti il servizio li ricorda a gruppi: se in un gruppo già copiato ne arriva uno nuovo, ricopia tutto il gruppo. Nei file può quindi comparire due volte lo stesso accesso, mai uno in meno. L'avviso sugli accessi arrivati tardi conta solo quelli in più (è una stima per difetto).

**Cosa il controllo dei file non vede.** La catena dei file rivela un file mancante in mezzo, alterato o scambiato, ma **non** se mancano gli ultimi file di un flusso, né se manca un flusso intero. Dopo aver letto i file scaricati (`npm run export:leggi`), confronta l'ultimo numero di ogni flusso con le righe `INFO export` di `scripts/rilascio/verifica-011.sh`: devono coincidere (il database può essere avanti solo per file caricati dopo il tuo scaricamento).

## Come applicarla
Un passo alla volta: lancia, incollami l'esito, aspetta.

> **Nota su `migra.sh`.** Verificato sul VPS il 2026-12-21: il passo A (#172) non ha cambiato nulla, `kubectl` dell'utente `elia` funziona senza `sudo` (legge `/home/elia/.kube/config`), quindi `scripts/rilascio/migra.sh` funziona com'è. Gli script verranno comunque adeguati a `sudo` in un lavoro a parte.

**Passo 1, copia di sicurezza** (dal Mac; crea un backup del database adesso, non cambia i dati; ti chiede la password di sudo del VPS):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform create job --from=cronjob/fatturazione-backup fatturazione-backup-prima-011 && sudo k3s kubectl -n platform wait --for=condition=complete job/fatturazione-backup-prima-011 --timeout=300s && sudo k3s kubectl -n platform logs job/fatturazione-backup-prima-011 --tail=5'
```

Incollami tutto l'output.

**Passo 2, applicazione** (dal Mac; modifica il database, tutto o niente):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 011_export_registro.sql
```

Esito atteso: `ESITO: OK 011_export_registro.sql`. Se compare `ESITO: FALLITA`, non è cambiato nulla: incollami l'output. Non rilanciare una 011 già applicata (si ferma con un errore).

**Passo 3, verifica** (dal Mac; sola lettura; ti chiede la password di sudo):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-011.sh
```

Output atteso: 13 righe `OK ...`, alcune righe `INFO` e `ESITO: OK verifica 011`. Incollami tutto. Una riga `KO` va riferita, non ignorata.

## Annullare (rollback)
Solo se lo decidi tu.

**Cosa fa:** rimette la regola di prima (registro conservato 365 giorni) e toglie colonna e tabella nuove. **Rischio:** se la copia su B2 era già partita, si perde il filo che lega un file al successivo; le righe già cancellate dal database restano solo su B2.

**Passo 1, copia di sicurezza fresca** (dal Mac; non cambia i dati; ti chiede la password di sudo del VPS). Incollami tutto l'output e aspetta:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform create job --from=cronjob/fatturazione-backup fatturazione-backup-prima-rollback-011 && sudo k3s kubectl -n platform wait --for=condition=complete job/fatturazione-backup-prima-rollback-011 --timeout=300s && sudo k3s kubectl -n platform logs job/fatturazione-backup-prima-rollback-011 --tail=5'
```

**Passo 2, annullamento** (dal Mac):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-011.sh
```

Chiede `SI`. Poi chiede una seconda conferma, `PERDO LA CATENA`, che serve solo se la copia è già partita: altrimenti premi Invio. Esito atteso: `ESITO: OK rollback 011`. Provato solo sul database di prova, mai sul VPS [DA VERIFICARE].

### Riapplicare la 011 dopo un rollback
La 011 riapplicata riparte da zero, ma su B2 ci sono già dei file (Object Lock): il servizio se ne accorge (B2 è più avanti del database, codice `b2_avanti`), **non carica nulla**, nel registro non cancella nulla e manda l'avviso "database ripristinato". Resta fermo finché il punto di partenza non viene riallineato. Avvisami: preparo i comandi completi. I passi:

**Non togliere nessuna chiave di cifratura dal file** finché questi passi non sono finiti: il database non ricorda più con quali chiavi sono scritti i file su B2.

1. Ferma il servizio `fatturazione-core` (zero repliche).
2. Per ogni flusso che ha file su B2 (`registro/<flusso>/...`) scarica dalla console Backblaze **tutti** i file (servono per le chiavi, passo 4) e guarda quello con il numero più alto. Annota:
   - il numero (le 10 cifre all'inizio del nome);
   - l'hash intero del file: `shasum -a 256 <file>` (i primi 16 caratteri sono quelli del nome);
   - solo per `accessi` e `accessi_admin`, il valore `a` della prima riga, che è leggibile: `head -n1 <file>`.
3. Come ruolo owner `fatturazione`, sostituendo i valori tra `< >`. **Salta la riga `UPDATE` dei flussi che non hanno file su B2** (restano a zero):

<!-- riparti-011 -->
```sql
BEGIN;
UPDATE export_cursore SET sequenza = <numero>, ultimo_hash = '<sha256>', cursore_txid = '0', cursore_id = 0, in_sospeso = NULL WHERE flusso = 'operazioni';
UPDATE export_cursore SET sequenza = <numero>, ultimo_hash = '<sha256>', cursore_ms = (extract(epoch FROM '<a>'::timestamptz) * 1000)::bigint, in_sospeso = NULL WHERE flusso = 'accessi';
UPDATE export_cursore SET sequenza = <numero>, ultimo_hash = '<sha256>', cursore_ms = (extract(epoch FROM '<a>'::timestamptz) * 1000)::bigint, in_sospeso = NULL WHERE flusso = 'accessi_admin';
COMMIT;
```

4. Rimetti le chiavi usate (vedi "Rimettere le chiavi usate" qui sotto).
5. Riaccendi il servizio: entro 5 minuti riparte dal file successivo, legato al precedente. Il registro presente nel database viene ricopiato tutto (`cursore_txid = '0'`) e gli accessi dell'ultimo giorno anche: qualche riga sarà doppia su B2, nessuna persa.

### Rimettere le chiavi usate
La colonna `chiavi` dice alla pagina Sicurezza quali chiavi servono ancora per i file su B2. Dopo un rollback è vuota, dopo un ripristino può essere vecchia. Il numero di chiave (`kid`) è scritto in chiaro nella prima riga di ogni file. Nella cartella con **tutti** i file scaricati di un flusso:

```
find . -name '*.jsonl.enc' -exec head -n1 {} \; | grep -ao '"kid":[0-9]*' | sort | uniq -c
```

Poi, come ruolo owner `fatturazione`, per ogni flusso che ha file, con tutti i `kid` trovati (un paio `'<kid>', adesso` per ognuno). La data è quella di adesso: la chiave verrà tenuta per altri 12 mesi, più del necessario ma mai di meno.

<!-- chiavi-011 -->
```sql
UPDATE export_cursore SET chiavi = chiavi || jsonb_build_object('<kid>', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) WHERE flusso = '<flusso>';
```

Finché la prima copia dopo il riallineamento non riesce, la pagina Sicurezza continua a dire di non togliere chiavi.

## Dopo un ripristino del database
Vale dopo **qualunque** ripristino da backup, anche nello stesso Postgres. Non fare nulla da solo: avvisami prima di riaccendere il servizio, preparo i comandi completi per il momento.

**Sempre: confronto con B2.** Un backup più vecchio dell'ultima copia riporta indietro `sequenza` e `ultimo_hash` di **tutti e tre** i flussi: ripartendo così, la catena dei file si biforcherebbe (due file diversi con lo stesso numero).

**Non togliere nessuna chiave di cifratura dal file** finché i passi non sono finiti e la copia non è ripartita: l'elenco delle chiavi usate nel database ripristinato è vecchio. Dopo il passo 3 esegui anche "Rimettere le chiavi usate" (qui sopra) per ogni flusso che ha file su B2; per i flussi senza file non lanciare nessun `UPDATE`.

1. Tieni fermo il servizio `fatturazione-core` (zero repliche).
2. **Solo su un Postgres nuovo** (cluster nuovo, volume ricreato): riallinea i `txid` con il blocco qui sotto. Nello stesso Postgres salta questo passo.
3. Confronto con B2: per ogni flusso (`operazioni`, `accessi`, `accessi_admin`) guarda l'ultimo file su B2. Se il suo numero è più alto di `sequenza`, porta `sequenza` e `ultimo_hash` a quelli del file e, nello stesso intervento, svuota `in_sospeso` di quel flusso (`NULL`): un file preparato prima del ripristino non va più confermato. Per il punto di ripresa:
   - `accessi` e `accessi_admin`: è un orario, si copia dal file anche su un Postgres nuovo;
   - `operazioni`, stesso Postgres: si copia dal file;
   - `operazioni`, **Postgres nuovo: NON si copia da B2**. Il file contiene `txid` del vecchio cluster e righe mai copiate risulterebbero già copiate. Resta `cursore_txid = '0'`, `cursore_id = 0`; se nel backup era vuoto, va messo a questi due valori insieme a `sequenza` sopra 0.
4. Lancia `verifica-011.sh`: il controllo 13 deve essere `OK`.

**Perché il passo 2.** Su un Postgres nuovo il contatore interno delle operazioni riparte da un numero basso, mentre il database ricaricato contiene quelli vecchi e alti. Le righe nuove sembrerebbero "già copiate": non verrebbero copiate e dopo 30 giorni potrebbero essere cancellate. Finché il contatore è basso la pulizia non cancella niente, ma questa protezione non dura per sempre.

Il blocco si esegue come ruolo owner `fatturazione`, tutto insieme. Non cancella righe: rimette il numero di transazione a tutte quelle presenti (l'ordine tra loro resta quello di `id`), riporta il punto di ripresa all'inizio e scarta l'eventuale file in sospeso. Il prossimo giro ricopia tutto ciò che è nel database: qualche riga sarà doppia su B2, nessuna persa.

<!-- riallinea-011 -->
```sql
BEGIN;
ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only;
ALTER TABLE export_cursore DISABLE TRIGGER export_cursore_avanti;
UPDATE audit_log SET txid = pg_current_xact_id();
UPDATE export_cursore SET cursore_txid = CASE WHEN cursore_txid IS NOT NULL THEN '0'::xid8 END, cursore_id = CASE WHEN cursore_id IS NOT NULL THEN 0 END, in_sospeso = NULL WHERE flusso = 'operazioni';
ALTER TABLE audit_log ENABLE TRIGGER audit_log_append_only;
ALTER TABLE export_cursore ENABLE TRIGGER export_cursore_avanti;
COMMIT;
```

Il controllo 13 segnala il problema solo finché il contatore nuovo non ha superato i numeri vecchi: dopo un ripristino su un server nuovo il riallineamento si fa **sempre e subito**, anche se la verifica dice `OK`. I flussi `accessi` e `accessi_admin` usano l'ora degli eventi e non hanno il problema dei `txid` (il confronto con B2 vale anche per loro).

## Per chi scrive il codice dell'export
- Lettura sicura: `SELECT ... FROM audit_log WHERE txid < pg_snapshot_xmin(pg_current_snapshot()) AND (txid, id) > ($cursore_txid::xid8, $cursore_id) ORDER BY txid, id`. L'`ORDER BY` deve usare la colonna `xid8`: mai un alias di testo chiamato `txid` (`'1000'` verrebbe prima di `'999'`). Senza cursore (sequenza 0) si parte da `('0', 0)`.
- `xid8` arriva da `pg` come stringa: passarlo com'è, con `::xid8`.
- `sequenza`, `ultimo_hash` e i punti di ripresa si aggiornano insieme, dopo la conferma di B2. A sequenza invariata l'hash non si cambia. Un punto di ripresa non si azzera. Il DB rifiuta un `cursore_txid` uguale o superiore a `pg_snapshot_xmin(pg_current_snapshot())`: non si può scavalcare una transazione ancora aperta.
- Un cursore rifiutato con "oltre le transazioni concluse" non è un evento normale: il servizio registra un codice in `ultimo_errore`, lascia `in_sospeso`, riprova al giro dopo e avvisa.
- `cursore_impronte`: elenco di voci di 64 esadecimali minuscoli, al massimo 16 KB; solo per `accessi` e `accessi_admin`. Tre tipi: soglia (ora da cui le voci sono complete), SHA-256 di un evento, riassunto di un gruppo di eventi (quando i singoli non ci stanno). Si rileggono le ultime 24 ore: un evento arrivato più tardi di così non viene copiato.
- `in_sospeso`: oggetto con le sole chiavi `sequenza`, `nome`, `hash`, `sha1`, `kid`, `cursori`.
- Se `cursore_txid >= pg_snapshot_xmax(pg_current_snapshot())` il database è stato ripristinato: fermare l'export e avvisare.

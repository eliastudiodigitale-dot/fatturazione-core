# Migrazione 008: centro avvisi (BOZZA, da approvare)

File: `migrations/008_avvisi.sql`. Decisioni: #101, #102, #54.7, #59, #74, #76, #97. Pezzo "centro avvisi".
Stato: scritta e provata solo sul Postgres Docker di prova (`tests/migrazione-008.test.ts`). **Non applicata sul VPS.** La approva e la applica Elia (#54.7).

## Ordine e compatibilità
1. **È indipendente da 005, 006 e 007**: serve solo il ruolo `fatturazione_app` (creato dalla 002). Si può applicare prima o dopo le altre; il test la applica anche su un DB con le sole 001 e 004.
2. **Senza la 008 il servizio funziona lo stesso**: gli avvisi restano nei log (come prima) e gli avvisi critici vanno su Telegram (con la soluzione). Il portale mostra la campanella a zero e la pagina Avvisi risponde "migrazione 008 non applicata" (503, `migrazione_008_mancante`). Nessun errore ripetuto: il servizio scrive un solo avviso nel log per avvio.
3. La Row Level Security non è qui: slitta alla **009** (#102). I riferimenti nei docs sono aggiornati (`docs/migrazione-006.md`, `docs/migrazione-007.md`); i commenti dentro i file `migrations/006` e `007` dicono ancora "008": non si toccano i file di migrazione già scritti.
4. **Non rieseguire una 008 già applicata**: non è idempotente (CREATE TABLE senza IF NOT EXISTS) e la seconda esecuzione fallirebbe, senza danni (una sola transazione).
5. Non cambia il codice 0.1.4 né nessuna funzione esistente (nessun DROP, nessun ALTER): si può applicare anche settimane prima del deploy 0.2.0.

## Cosa fa
Una tabella nuova, `avvisi`, che raccoglie tutti gli avvisi del servizio (anomalie, rifiuti degli eventi Stripe e GoCardless, riconciliazione, variabili, accessi anomali) e che il portale legge in un solo punto (campanella e pagina Avvisi, solo owner).

| colonna | note |
| --- | --- |
| `id` | `bigserial` |
| `creato_il`, `ultimo_il` | date del DB; `ultimo_il` si aggiorna a ogni ripetizione; CHECK `ultimo_il >= creato_il` |
| `gravita` | CHECK `critico`, `errore`, `normale` |
| `codice` | CHECK `^[a-z0-9_]{1,80}$`; il catalogo è in `src/avvisi-catalogo.ts` |
| `testo` | 1-1000 caratteri, **senza dati personali**: costruito dal codice dal catalogo e da dettagli già ripuliti (`dettagliAnonimi`) |
| `business` | NULL o id dello spazio ClickUp (#73), solo se l'avviso riguarda un'attività |
| `impronta` | hash esadecimale di codice e dettagli ripuliti (deduplica persistente) |
| `ripetizioni` | intero >= 1 |
| `letto_il`, `letto_da` | stato di lettura globale; `letto_da` = sub Keycloak, nessun nome né email (#76); CHECK: o tutte e due o nessuna |

Indici: parziale sui non letti (`avvisi_non_letti`, `WHERE letto_il IS NULL`), per impronta (`avvisi_impronta`) e per data (`avvisi_ultimo`).

**Deduplica persistente.** La stessa impronta entro 6 ore non crea una riga nuova: aumenta `ripetizioni` e aggiorna `ultimo_il`; la decide il DB (`now()`), quindi vale anche dopo un riavvio del servizio. Entro la finestra non parte nemmeno un nuovo Telegram. Un avviso già segnato letto resta letto quando si ripete. Passate 6 ore dall'ultima ripetizione nasce un avviso nuovo (non letto).

**Pulizia.** Il servizio cancella ogni ora (`pianificaPulizia` in `src/avvisi.ts`, registrata con il pianificatore di `src/ciclo-vita.ts`) gli avvisi con `ultimo_il` oltre 90 giorni (#101). Il DB lo impone: il trigger `avvisi_blocca()` (stesso schema di `audit_log_blocca()` della 006) ammette il DELETE solo su righe oltre 90 giorni e rifiuta ogni altro DELETE, anche all'owner; un DELETE che include righe recenti fallisce per intero. TRUNCATE è bloccato da un trigger a livello di istruzione (anche al superutente, che può solo sospendere i trigger).

**Grant a `fatturazione_app`** (minimi):
- `SELECT` sulla tabella;
- `INSERT` solo di `gravita, codice, testo, business, impronta`: id e date li assegna il DB, nessuna riga si può retrodatare;
- `UPDATE` solo di `ultimo_il, ripetizioni, letto_il, letto_da` (mai gravità, codice, testo, impronta);
- `DELETE` (limitato dal trigger alle righe oltre 90 giorni);
- `USAGE, SELECT` sulla sequenza `avvisi_id_seq` (la 006 dà i permessi alle sequenze solo a quelle esistenti allora: la 008 è indipendente e li dà da sé);
- nessun `TRUNCATE`, nessun DDL.

Nota per chi legge i grant della 006: l'unica altra tabella con DELETE per l'app è `sessioni`; con la 008 ce n'è una seconda, `avvisi`, sempre con il limite dei 90 giorni (il test `tests/migrazione-006.test.ts` lo tiene conto).

## Come funziona nel codice
- `src/avvisi-catalogo.ts`: codice -> gravità, titolo e, per i critici, soluzione (dove: Mac / VPS / portale, passi, comando completo con `cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/<script>`). Un codice sconosciuto è un "errore". **Critici** (gli unici anche su Telegram): `contatore`, `avvio_bloccato`, `pagamenti_migrazione_006_mancante`, `variabili_ripiego`. Gli altri (compresi gli avvisi di accesso) si leggono solo nel portale.
- `src/notifiche.ts`: `anomalia()` non aspetta il DB e non fallisce mai. Con l'archivio salva l'avviso; se il DB non risponde, o la 008 manca (42P01), ripiega sul log e, per i critici, su Telegram. Senza archivio (prove) lavora come prima.
- `src/avvisi.ts`: archivio, elenco, conteggio, segna letto, pulizia. `src/api-avvisi.ts`: rotte `GET /dashboard/api/avvisi` (filtri `gravita`, `stato`, paginazione), `GET .../avvisi/conteggio`, `POST .../avvisi/:id/letto`, `POST .../avvisi/letti` (facoltativo `fino_a_id`: solo gli avvisi fino all'`id_massimo` dell'elenco). Solo owner (permesso `avvisi` in `/dashboard/api/me`), CSRF sulle scritture, registro delle attività (`avviso.letto`, `avvisi.letti`) senza valori.
- Interfaccia: `src/ui/avvisi.ts` (campanella in alto con i non letti, voce "Avvisi" in Gestione con badge, pagina `#/avvisi`).
- **Avvisi di accesso**: solo ruolo, rete (/24 o /48) e motivo; mai il nome (#76), né su Telegram né nel portale. Il nome è stato tolto anche dal log di accesso e da `EventoAccesso`.
- Nessuna variabile d'ambiente nuova (#86), nessuna dipendenza nuova.

## Come applicarla
Dal **Mac**, con un backup fresco (`scripts/rilascio/log-backup.sh`, sola lettura):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 008_avvisi.sql
```

Esito atteso: `ESITO: OK 008_avvisi.sql`. Se compare `ESITO: FALLITA`: la 008 è una sola transazione, non resta niente a metà; leggi il motivo con `cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'kubectl -n platform logs job/fatturazione-migrazione'` e controlla con la verifica sotto se per caso era già applicata.

## Verifica dopo l'applicazione
Dal **Mac**, in sola lettura (transazione `READ ONLY`, stesso Job owner):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-008.sh
```

Output atteso: 8 righe `OK ...` e `ESITO: OK verifica 008`, poi due righe `INFO` (avvisi salvati con non letti e critici; avvisi oltre 90 giorni, che la pulizia oraria cancella). Una riga `KO` va riferita, non ignorata. I controlli: colonne attese, CHECK sulla gravità, tre indici (uno parziale), due trigger attivi, grant di INSERT e UPDATE per colonna, SELECT e DELETE ma non TRUNCATE, uso della sequenza.

## Rollback
Solo su richiesta esplicita di Elia (distrugge gli avvisi salvati: solo segnalazioni operative, nessun dato fiscale né personale). Dal **Mac**:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-008.sh
```

Chiede la conferma `SI`, poi (una transazione) `DROP TABLE avvisi` e `DROP FUNCTION avvisi_blocca()`. Esito atteso: `ESITO: OK rollback 008`. Dopo il rollback il servizio torna a usare il log (e Telegram per i critici), senza errori. Provato solo sul DB di prova (`tests/migrazione-008.test.ts`), **mai sul VPS** [DA VERIFICARE].

## Da verificare al rilascio
- Con la 008 applicata, il primo avviso reale compare nella campanella entro un minuto; la pulizia oraria parte un'ora dopo l'avvio del servizio.
- I comandi nelle soluzioni dei critici citano `scripts/rilascio/*.sh`: i test controllano che gli script esistano e che gli argomenti rispettino i controlli degli script, ma nessuno è mai stato lanciato dal portale né provato sul VPS reale.
- Su Telegram arrivano solo i quattro critici: gli altri avvisi (rifiuti di Stripe e GoCardless, riconciliazione, accessi anomali compreso il blocco di una rete) si leggono solo nel portale (#102).

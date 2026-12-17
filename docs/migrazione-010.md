# Migrazione 010: nota di credito (BOZZA, da approvare)

File: `migrations/010_nota_credito.sql`. Decisioni: #9, #24, #115, #124, #132, #142, #54.7, #74. Pezzo "nota di credito".
Stato: scritta e provata solo sul Postgres Docker di prova (`tests/migrazione-010.test.ts`). **Non applicata sul VPS.** La approva e la applica Elia (#54.7).

## Ordine e compatibilità
1. **È indipendente dalla 009 (RLS, non ancora scritta) e da 005, 006, 008**: tocca solo i due CHECK di tipo di `contatori` e `documenti` (creati dalla 001). Si può applicare prima o dopo la 009, in qualunque ordine rispetto a loro. Il numero 009 resta riservato alla RLS (#102, #115).
2. Il codice nuovo (0.2.0) per riservare numeri usa `riserva_numero` a 6 parametri, che arriva con la **007**: questo vale per qualunque documento, non solo per la nota. La 010 stessa non tocca la funzione, che accetta già qualunque tipo.
3. **Senza la 010 il servizio funziona lo stesso** per fatture e proforme. Solo "Emetti nota di credito" risponde **503** `migrazione_010_mancante`, con un avviso nel centro avvisi (`nota_credito_migrazione_010_mancante`) e **senza consumare nessun numero**: la riserva fallisce sul CHECK (errore pg 23514) prima di scrivere. Nessun 500.
4. **Compatibile col codice 0.1.4 sul VPS**: non vede il tipo nuovo e non lo usa. Si può applicare anche prima del deploy 0.2.0.
5. **Non rieseguire una 010 già applicata**: la seconda esecuzione si ferma con un errore (il blocco `DO` non trova più il vecchio CHECK) senza cambiare nulla. Una sola transazione (`psql -1`): se qualcosa fallisce non resta niente a metà.

## Cosa fa
Nessuna colonna, nessuna tabella, nessun grant nuovo. Solo:

| tabella | prima | dopo |
| --- | --- | --- |
| `contatori` | `CHECK (tipo IN ('fattura','proforma'))` | `CHECK (tipo IN ('fattura','proforma','nota_credito'))` |
| `documenti` | `CHECK (tipo IN ('fattura','proforma'))` | `CHECK (tipo IN ('fattura','proforma','nota_credito'))` |

**I nomi dei vincoli non si danno per scontati.** Il blocco `DO` li cerca in `pg_constraint` come l'unico CHECK della tabella che nomina la colonna `tipo` con `fattura` e `proforma` (quello dello stato non nomina `tipo`); poi lo toglie e lo ricrea **con lo stesso nome** (di norma `contatori_tipo_check` e `documenti_tipo_check`). Se su una delle due tabelle i CHECK di tipo trovati non sono esattamente uno, o se ammette già `nota_credito`, la migrazione si ferma con un errore e non cambia nulla.

**Numerazione propria.** Il contatore di `contatori` è per `(anno, tipo)`: la nota ha il suo, parte da 1 a ogni anno (la riga nasce alla prima riserva, come per fatture e proforme); `UNIQUE (anno, tipo, numero)` su `documenti` vale già per il tipo nuovo. Il numero e la data nello stesso ordine (#5) li garantisce `riserva_numero` (004/007).

**Nel DB nessun legame con la fattura** (#74): il collegamento è il ref della nota, `dashboard|nc:<id della fattura>|nota_credito`, che dipende solo dalla fattura e quindi impedisce due note sulla stessa fattura (la seconda richiesta dà 409 `nota_gia_emessa`); in ClickUp è il campo relazione `nota-fatt`. Motivo e nota libera dell'operatore stanno solo nella task della nota in ClickUp, mai nel DB, nel registro, nei log o negli avvisi.

## Come funziona nel codice
- `src/nota-credito.ts`: l'emissione. Solo note **totali** (#132): importo = totale della fattura, mai scelto; la fattura deve essere `inviato_sdi` o `consegnato`. Totale positivo, il segno lo dà il tipo. **Nessun PDF**: Elia emette la nota sulla piattaforma del commercialista con lo stesso numero.
- `src/api-nota-credito.ts`: `POST /dashboard/api/documenti/:ref/nota-credito` con `{motivo, nota?}`. Solo owner (permesso `proforme`, come l'annullo), OTP negli ultimi 5 minuti (#112), servizio non bloccato (#4). Motivo da elenco chiuso (gli stessi dell'annullo della proforma, #122) e nota di al massimo 200 caratteri.
- ClickUp: task nuova in "proforme e fatture" con nome `NC-<numero>-<anno>`, Chiave documento `nota_credito|anno|numero` (#16), `tipo-doc` = nota-credito, `nr-nota`, `t-nota`, `d-nota`, Business, relazione `nota-fatt` verso la task della fattura e `cliente-rif` copiato dalla fattura; per ultimo lo stato `complete` (#142). I campi si trovano **per nome**: se uno manca o è ambiguo la nota si blocca **prima** della riserva (422, nessun numero consumato). Se ClickUp cade dopo la riserva il numero resta (#6) e il clic successivo riprende con lo stesso numero (come Approva, #110.4).
- Il worker (`src/worker.ts`) non tocca le note: le completa solo `src/nota-credito.ts`. La riconciliazione (`src/riconciliazione.ts`) vede il nuovo tipo per i buchi di numerazione e il contatore, ma non allinea né rigenera le task delle note; una nota `creato` senza task è un errore nel rapporto.
- `tipo-doc` (proforma, fattura, nota-credito) lo scrive il servizio anche sulle proforme e fatture nuove (Approva e Segna inviata SDI, #132); se il campo manca lì non blocca, solo un avviso (`documento_tipo_doc_non_scritto`).
- Report: le note si **sottraggono** dal fatturato (KPI, cruscotto, riepilogo mensile, somma di una selezione). Una fattura non pagata che ha la nota non è più "da incassare" né "scaduta". Le note non sono pagamenti e non si pagano. **Nessuno storno automatico** degli incassi di Stripe e GoCardless: se la fattura risulta incassata (fonte Stripe o GoCardless, oppure segnata pagata) il portale lo dice nell'esito dell'emissione ("va rimborsato a mano").
- La busta di `POST /v1/documenti` (n8n e token) **non ammette** `nota_credito`: la nota si emette solo dal portale, mai senza una fattura da stornare.

## Come applicarla
Dal **Mac**, con un backup fresco (`scripts/rilascio/log-backup.sh`, sola lettura):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 010_nota_credito.sql
```

Esito atteso: `ESITO: OK 010_nota_credito.sql`. Se compare `ESITO: FALLITA`: è una sola transazione, non resta niente a metà; leggi il motivo con `cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'kubectl -n platform logs job/fatturazione-migrazione'` e controlla con la verifica sotto se per caso era già applicata.

## Verifica dopo l'applicazione
Dal **Mac**, in sola lettura (transazione `READ ONLY`, stesso Job owner):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-010.sh
```

Output atteso: 6 righe `OK ...` e `ESITO: OK verifica 010`, poi righe `INFO` (note emesse e riservate, contatori, presenza di `riserva_numero` a 6 parametri). Una riga `KO` va riferita, non ignorata. Controlli: un solo CHECK di tipo per tabella e ammette `nota_credito`; CHECK dello stato rimasto; `UNIQUE (anno, tipo, numero)`; chiave primaria `(anno, tipo)` dei contatori; nessuna colonna nuova.

## Rollback
Solo su richiesta esplicita di Elia, dopo un `pg_dump` fresco. Dal **Mac**:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-010.sh
```

Chiede la conferma `SI`, poi (una transazione) rimette i due CHECK della 001 (solo `fattura` e `proforma`), con gli stessi nomi. **Si rifiuta (errore, nessuna modifica) se esiste anche una sola nota di credito** in `documenti` o in `contatori`: i numeri fiscali non si cancellano mai (#6, #9, #43). Esito atteso: `ESITO: OK rollback 010`. Provato solo sul DB di prova (`tests/migrazione-010.test.ts`), **mai sul VPS** [DA VERIFICARE].

## Da verificare al rilascio
- I campi in ClickUp (`tipo-doc` con la voce `nota-credito`, `nr-nota`, `t-nota`, `d-nota`, `nota-fatt`, `cliente-rif`) e lo stato `complete` nella lista "proforme e fatture" esistono (creati da Elia, #142); mai provati con ClickUp vero. Con `tipo-doc` come menu serve la voce `nota-credito`; per proforme e fatture le voci `proforma` e `fattura`.
- `cliente-rif` della nota è copiato dalla fattura leggendo il campo nella lista della nota: funziona perché fatture e note stanno nella stessa lista "proforme e fatture".
- Con `tipo-doc` mancante o senza voce, Approva e Segna inviata SDI vanno avanti e avvisano.
- UI mai provata in browser né con lettore di schermo.

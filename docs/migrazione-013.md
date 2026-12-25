# Migrazione 013: totale e data dei documenti aggiornabili (BOZZA, da approvare)

File: `migrations/013_totale_data_documenti.sql`. Decisioni: #207, #195, #54.7. **Non applicata sul VPS.** La approva e la applica Elia (#54.7).
Provata solo sul Postgres Docker di prova (`tests/allineamento-clickup.test.ts`).

## Cosa fa
Un solo comando: `GRANT UPDATE (totale, data_riserva) ON documenti TO fatturazione_app;`. Nessuna colonna, tabella o funzione nuova; applicandola non cambia nessun dato.
Numero, anno, tipo, ref e payload restano non modificabili dal servizio; nessun DELETE.

## Compatibilità
- Si applica anche col servizio di oggi in funzione: non usa il permesso nuovo.
- Senza la 013 il servizio nuovo funziona: totale e data nel DB restano quelli di prima (stato, incasso e attività si aggiornano lo stesso). Lo dice solo il log (`migrazione_013_mancante`).
- Con la 013 il servizio scrive nel DB totale e data letti in ClickUp: al primo giro si aggiornano anche le differenze che esistono già.
- Ripeterla non cambia nulla.
- Le verifiche 007 e 012 accettano il permesso in più.

## Come applicarla
Dal **Mac**, con un backup fresco (`scripts/rilascio/backup-fresco.sh`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 013_totale_data_documenti.sql
```

Esito atteso: `ESITO: OK 013_totale_data_documenti.sql`.

## Verifica
Dal **Mac**, in sola lettura:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-013.sh
```

Atteso: 3 righe `OK ...` e `ESITO: OK verifica 013`.

## Rollback
Solo su richiesta esplicita di Elia. Dal **Mac**:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-013.sh
```

Chiede la conferma `SI` e toglie il permesso; i valori già aggiornati restano. Mai provato sul VPS [DA VERIFICARE].

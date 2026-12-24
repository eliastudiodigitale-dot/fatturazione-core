# Migrazione 012: attività dei documenti aggiornabile (BOZZA, da approvare)

File: `migrations/012_attivita_documenti.sql`. Decisioni: #187, #191, #54.7. **Non applicata sul VPS.** La approva e la applica Elia (#54.7).
Provata solo sul Postgres Docker di prova (`tests/allineamento-clickup.test.ts`).

## Cosa fa
Un solo comando: `GRANT UPDATE (business) ON documenti TO fatturazione_app;`. Nessuna colonna, tabella o funzione nuova; nessun dato cambia.
Numero, anno, tipo, data e totale restano non modificabili dal servizio; nessun DELETE.

## Compatibilità
- Si applica anche col servizio di oggi in funzione: non usa il permesso nuovo.
- Senza la 012 il servizio nuovo funziona: l'attività letta in ClickUp si vede a schermo, nel DB resta quella di prima (quindi il filtro per attività usa il valore di prima) e c'è un avviso `migrazione_012_mancante`.
- Ripeterla non cambia nulla.
- La verifica 007 accetta il permesso in più.

## Come applicarla
Dal **Mac**, con un backup fresco (`scripts/rilascio/backup-fresco.sh`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/migra.sh 012_attivita_documenti.sql
```

Esito atteso: `ESITO: OK 012_attivita_documenti.sql`.

## Verifica
Dal **Mac**, in sola lettura:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica-012.sh
```

Atteso: 3 righe `OK ...` e `ESITO: OK verifica 012`.

## Rollback
Solo su richiesta esplicita di Elia. Dal **Mac**:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rollback-012.sh
```

Chiede la conferma `SI` e toglie il permesso. Mai provato sul VPS [DA VERIFICARE].

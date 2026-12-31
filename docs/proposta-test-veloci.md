# Test più veloci prima del rilascio: misura e proposta

Data: 2026-12-30. Solo misura e proposta: nulla è stato cambiato. Misurato sull'albero della 0.2.7 (101 file, 2901 test, tutti verdi).

## Dove va il tempo

Fasi di `scripts/rilascio/mac.sh`:

| Fase | Durata | |
|---|---|---|
| typecheck | 2,5 s | misurato |
| typecheck:test | 4,9 s | misurato |
| **test** | **818 s (13 min 38 s)** | misurato |
| npm ci, build, immagine Docker, pacchetto, caricamento | non misurati | [DA VERIFICARE] al prossimo rilascio |

I 15 file più lenti:

| File | Secondi | Test | Usa il database |
|---|---|---|---|
| pacchetto-rilascio | 225,6 | 129 | sì |
| keycloak-otp | 205,9 | 44 | no |
| keycloak-aggiorna | 155,1 | 89 | no |
| keycloak-tema | 31,4 | 22 | no |
| script-rilascio | 20,8 | 157 | no |
| clickup-sola-lettura | 11,0 | 61 | sì |
| togli-chiavi-server | 7,8 | 9 | no |
| allineamento-clickup | 6,9 | 73 | sì |
| scenari | 6,6 | 41 | sì |
| fattura-sdi | 5,9 | 62 | sì |
| dashboard | 5,5 | 108 | sì |
| modifica-documento | 5,3 | 55 | sì |
| clickup-strato | 5,0 | 75 | sì |
| export-registro | 4,5 | 60 | sì |
| proforma-invio | 3,9 | 38 | sì |

- I primi tre file sono 587 s su 791 sommati (74%). Non provano il portale: lanciano per intero gli **script di rilascio e di Keycloak** in un server finto, decine di volte.
- I test del portale (numerazione, invii, sicurezza) stanno quasi tutti negli altri file: circa 200 s in tutto.
- Tutto gira **un file alla volta** (`fileParallelism: false`), perché c'è un solo Postgres di prova. Ma i tre file di Keycloak il database non lo usano: aspettano senza motivo.
- Le attese (`sleep`) sono già finte in quasi tutti i casi. Unica attesa vera notata: circa 16 s in un test di `pacchetto-rilascio` (blocco del database scaduto).
- La suite completa si ripete sullo stesso codice: durante il lavoro, dal revisore e di nuovo in `mac.sh`.

## Proposta, in ordine

| Passo | Guadagno stimato | Rischio |
|---|---|---|
| 1. I tre file di Keycloak girano **in parallelo** agli altri (due gruppi in `vitest.config.ts`) | da 13 min e mezzo a circa 7 | basso: non toccano il database |
| 2. `pacchetto-rilascio` con un suo Postgres di prova, in parallelo | a circa 4 min | medio: il secondo database va creato e isolato bene |
| 3. `mac.sh` non rifà i test se la suite è già passata su **quello stesso commit**, sul Mac | altri 4 min a rilascio | medio: serve una prova legata al commit e alla versione di Node; nel dubbio i test si rifanno |

Le stime suppongono che il Mac regga i gruppi in parallelo senza rallentare: da misurare dopo il passo 1.

**Raccomandazione:** passi 1 e 2. Nessun test tolto o saltato, quindi nessuna copertura persa su numerazione, invii e sicurezza. Il passo 3 solo se dopo i primi due il rilascio è ancora lento.

**Scartato:** saltare i test degli script quando gli script non cambiano. Dipendono anche da manifest, migrazioni e versione: è facile saltarli per errore.

## Fatto

Passi 1 e 2 applicati il 2026-12-31 (approvati da Elia); il passo 3 no. Le sezioni sopra descrivono la situazione di prima.

| Misura (`caffeinate -dimsu npm test`, Node 24.22.2) | Durata | Test |
|---|---|---|
| prima (2026-12-30) | 823,6 s | 2905 in 101 file |
| dopo, primo giro | 248,3 s | 2905 passati, 101 file, 0 saltati |
| dopo, secondo giro | 241,2 s | 2905 passati, 101 file, 0 saltati |

- `npm test` lancia `scripts/test/tutti.mjs`: tre processi vitest insieme, un solo esito. Fallisce se fallisce un gruppo o se i file eseguiti non sono tutti quelli di `tests/`.
- Gruppo `db` (72 file, circa 200 s): un file alla volta, Postgres di prova di sempre (`fatturazione-test-pg`, porta 55432).
- Gruppo `rilascio` (`pacchetto-rilascio`, circa 243 s): Postgres suo, usa e getta, porta libera, tolto a fine prove (provato anche con INT, TERM e KILL).
- Gruppo `senza-db` (28 file, circa 245 s): 3 lavoratori. L'elenco è in `vitest.config.ts`; un file nuovo finisce nel gruppo `db`.
- `npx vitest run tests/x.test.ts` funziona come prima e avvia solo il Postgres che serve (nessuno per i file senza database). `npx vitest run` senza argomenti fa girare i gruppi uno dopo l'altro.

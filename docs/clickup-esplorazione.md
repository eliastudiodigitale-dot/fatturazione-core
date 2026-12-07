# Esplorazione della struttura ClickUp

Script in sola lettura che mappa il workspace ClickUp (spazi, cartelle, liste, stati, campi, conteggi) senza mai estrarre valori. Serve a progettare il passaggio dei dati personali su ClickUp come unica fonte (#59) e il controllo automatico delle proforme senza webhook (#45, #62). Lo lanci tu dal Mac; l'output lo incolli a Claude.

File: `scripts/clickup/esplora-struttura.ts` (Node 24 lo esegue direttamente, nessuna dipendenza nuova). Test: `tests/clickup-esplora.test.ts`.

## Comando da eseguire (Mac)

Il token non finisce nella history né a schermo: `read -s` lo legge nascosto. Il comando è tra parentesi (subshell), quindi il token e il cambio di cartella spariscono da soli a fine esecuzione, senza `unset`.

```
(cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && read -rs "CLICKUP_API_TOKEN?Token ClickUp (non viene mostrato): " && echo && export CLICKUP_API_TOKEN && node scripts/clickup/esplora-struttura.ts --uscita /Users/elia/clickup-struttura)
```

Dopo il comando, lo script mostra la stima e chiede conferma: rispondi `s`.

Tempo: circa 20 minuti per 20 liste e 5000 task (30 richieste al minuto al massimo, e una richiesta ogni 100 task per ogni lista, più una ogni task del campione dei commenti). Per ridurlo aggiungi `--campione 5` (conta i commenti su 5 task per lista invece di 20): meno richieste per lista. La stima esatta compare prima di partire.

Note:
- La sintassi `read -rs "VAR?prompt"` è per zsh (la shell del Mac). In bash si scrive `read -rs -p "Token ClickUp: " CLICKUP_API_TOKEN`.
- In alternativa non impostare nulla: se `CLICKUP_API_TOKEN` manca, lo script chiede il token da solo, nascosto (senza eco), solo in un terminale interattivo.
- Il token si legge solo dalla variabile d'ambiente o dal prompt nascosto, mai da un file; lo script non legge né scrive file `.env` e non accetta il token come opzione (finirebbe nella history).
- `--anonimizza-nomi` (opzionale, non è nel comando principale: l'output è più leggibile senza) sostituisce i nomi di workspace, spazi, cartelle, liste e opzioni dei menu con un hash corto (`lista-3fa9c01b`, `opzione-91c2d0aa`), così se contengono nomi di clienti non escono. Gli id restano, quindi si può sempre ricondurre un hash alla lista aprendola in ClickUp. Aggiungila in fondo al comando se hai dubbi sui nomi.
- Il token incollato viene ripulito (a capo e spazi ai bordi, virgolette che lo racchiudono, marcatori di incolla del terminale). Se dopo la pulizia contiene spazi, a capo o caratteri non ASCII, lo script si ferma prima di ogni richiesta con "il token contiene ... caratteri non ammessi", senza mostrarlo.
- Se compare "Errore: ClickUp GET /team -> ...": con `rete (causa: CODICE)` il codice dice perché (per esempio ENOTFOUND = DNS, ECONNRESET, ETIMEDOUT, CERT_* o UNABLE_TO_VERIFY_* = certificato, UND_ERR_* = errore interno di Node); con `risposta non JSON (HTTP n, content-type ...)` ClickUp ha risposto con altro; con `HTTP 401/403` il token non è accettato. Per vedere subito la causa lancia questo comando sul Mac: fa una sola GET a /team e stampa lunghezza del token (non il token), stato HTTP, content-type e codice dell'errore, mai il corpo.

```
(cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && read -rs "CLICKUP_API_TOKEN?Token ClickUp (non viene mostrato): " && echo && export CLICKUP_API_TOKEN && node scripts/clickup/esplora-struttura.ts --diagnostica)
```

- Altre opzioni: `--diagnostica` (una sola richiesta, vedi sopra), `--si` (non chiede conferma), `--workspace <id>`, `--campione <n>` (task per lista su cui contare i commenti, massimo 20), `--uscita <cartella>` (default `./clickup-struttura/` nella cartella da cui lanci), `--help`.

## Cosa fa

1. Fase 1: elenca workspace, spazi, cartelle e liste (comprese quelle senza cartella): poche richieste.
2. Mostra la stima di richieste e minuti e chiede conferma (`s`); con `--si` salta la conferma. Se rispondi no, non scrive nulla.
3. Fase 2, per ogni lista: stati con il loro tipo; campi personalizzati (id, nome, tipo, nomi delle opzioni dei menu fino a 40, oltre solo il numero; liste collegate dalle relazioni); numero di task attive e archiviate; quante task hanno subtask; solo il conteggio di assegnatari; quante task hanno commenti (solo conteggio, su un campione di massimo 20 task per lista).
4. Per le liste con un campo il cui nome ricorda "proforma", "pro-forma" o "inviapf": il numero di task con quel campo vero (se checkbox) e valorizzato, mai i nomi delle task.
5. Segnala i campi di relazione verso la lista dei contatti e il campo "Business" o il menu delle attività di ogni lista (solo struttura).
6. Prova a leggere il piano del workspace, l'elenco dei webhook (eventi, ambito, salute: l'indirizzo di destinazione è omesso) e segnala che le automazioni non risultano esposte dall'API.

Richieste: solo GET, massimo 30 al minuto (sotto le 40 del servizio, #29, perché il token è condiviso con archportal002), 429 rispettati con la pausa indicata da ClickUp. Con molte liste e task può durare diversi minuti: la stima compare prima della fase 2.

## Cosa produce

Nella cartella di uscita (cartella e file con permessi riservati al tuo utente):
- `struttura.json`: tutto, in forma leggibile da macchina;
- `riepilogo.md`: la stessa cosa in tabelle.

Incolla a Claude `riepilogo.md` (e `struttura.json` se serve il dettaglio).

## Cosa NON contiene

Nessun valore: niente nomi di task, descrizioni, valori dei campi, testi dei commenti, email, indirizzi dei webhook, token. Ci sono solo nomi di struttura (spazi, cartelle, liste, stati, campi, opzioni dei menu) e conteggi; i nomi di workspace, spazi, cartelle e liste si possono anonimizzare. I nomi delle opzioni dei menu restano in chiaro (salvo `--anonimizza-nomi`), ma solo per i menu fino a 40 opzioni: un menu più lungo (tipicamente un elenco di clienti) viene riassunto con il numero di opzioni. Prima di incollare il riepilogo, controlla a occhio la colonna "opzioni / liste collegate" delle tabelle in `riepilogo.md`: se vedi nomi di persone o clienti, rilancia con `--anonimizza-nomi` o cancellali a mano. Lo script rifiuta di scrivere i file se trova il token nell'output; i test verificano con un finto ClickUp che valori, nomi di task, commenti ed email non escano mai.

## Dopo l'uso

Quando hai incollato il riepilogo, cancella tutto (Mac):

```
rm -rf /Users/elia/clickup-struttura
```

Se hai lanciato senza `--uscita`: `rm -rf ./clickup-struttura` nella cartella da cui hai lanciato. La cartella `clickup-struttura/` è in `.gitignore` del repo. Se vuoi, revoca anche il token personale in ClickUp quando hai finito.

## [DA VERIFICARE] (API v2 non certa)

- `/team/{id}/plan` (piano del workspace): noto solo per i piani Enterprise; se risponde errore, il riepilogo lo segna.
- `/team/{id}/webhook`: elenco dei webhook; non è certo che sia leggibile con un token personale.
- Automazioni: l'API v2 pubblica non risulta esporle; non si fa nessuna richiesta, il riepilogo lo scrive. Per il pulsante "inviapf" (#45) restano un webhook sull'evento del campo o un controllo periodico del campo.
- Relazioni: dove sta la lista collegata nella configurazione del campo (`type_config`) non è documentato con certezza; lo script cerca le chiavi plausibili e riporta anche i nomi delle chiavi trovate. Se la lista collegata risulta vuota, servirà un secondo giro.
- Un campo "pulsante" (se esiste come tipo di campo) non ha un valore leggibile: compare nell'elenco dei campi ma senza conteggio.
- Il numero di subtask si ricava dalle task con `parent`; i genitori in un'altra lista contano comunque come "task con subtask".
- Il campione dei commenti è formato dalle prime task restituite dall'API (non casuale) e legge solo la prima pagina di commenti.

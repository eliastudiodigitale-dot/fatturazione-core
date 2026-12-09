# Campo Business sulle task esistenti di ClickUp

Script che riempie il campo a tendina **Business** (voci visual, reti, heyciar) sulle task già esistenti di "proforme e fatture" (lista 901518874514) e CLIENTI (lista 901517949675), deducendo l'attività dallo spazio dei progetti collegati (#67, #80). Lo lanci tu dal Mac. Prima mostra un'anteprima, elenca le task che non sa classificare e scrive solo dopo che hai digitato `SI`.

File: `scripts/clickup/business-esistenti.ts` (Node 24 lo esegue direttamente, nessuna dipendenza nuova, nessuna variabile d'ambiente oltre a `CLICKUP_API_TOKEN`). Test: `tests/clickup-business.test.ts`. Struttura e token come l'esploratore (`docs/clickup-esplorazione.md`).

## Comandi (Mac, zsh)

Il token non finisce nella history né a schermo: `read -s` lo legge nascosto. Ogni comando è tra parentesi (subshell): token e cambio di cartella spariscono da soli a fine esecuzione.

**1. Anteprima** (solo richieste GET, non cambia nulla in ClickUp):

```
(cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && read -rs "CLICKUP_API_TOKEN?Token ClickUp (non viene mostrato): " && echo && export CLICKUP_API_TOKEN && node scripts/clickup/business-esistenti.ts --uscita /Users/elia/clickup-business)
```

Leggi `/Users/elia/clickup-business/riepilogo.md` (solo id di task, voci, motivi e conteggi) e incollalo a Claude se vuoi un parere. Se lo script si ferma con un errore sul campo di relazione di CLIENTI, rilancia aggiungendo `--campo-progetto-clienti <id>` con l'id che ti mostra (vedi "Campi di relazione").

Per vedere anche i conteggi delle liste CRM aggiungi `--conta-crm` (non le scrive mai).

**2. Scrittura**, solo dopo aver letto l'anteprima. Rifà la lettura, mostra di nuovo i conteggi e chiede di digitare `SI`; qualunque altra risposta annulla senza scrivere. Non esiste un'opzione che salti la conferma:

```
(cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && read -rs "CLICKUP_API_TOKEN?Token ClickUp (non viene mostrato): " && echo && export CLICKUP_API_TOKEN && node scripts/clickup/business-esistenti.ts --scrivi --uscita /Users/elia/clickup-business)
```

**3. Controllo**: rilancia il comando dell'anteprima (punto 1). Dopo una scrittura riuscita deve dire "da scrivere 0" e la riga dei conflitti e dei non deducibili deve essere la stessa di prima: il rilancio non scrive nulla di nuovo (anche `--scrivi` dà "Nulla da scrivere" senza chiedere conferma).

**4. Ripristino** (se qualcosa non va): rimette come prima le task scritte, con la stessa conferma `SI`:

```
(cd /Users/elia/offline/REPO-locali/fatturazione-core && source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && read -rs "CLICKUP_API_TOKEN?Token ClickUp (non viene mostrato): " && echo && export CLICKUP_API_TOKEN && node scripts/clickup/business-esistenti.ts --ripristina /Users/elia/clickup-business/annullo.json --uscita /Users/elia/clickup-business)
```

Se in quella cartella ci sono più file `annullo-<data>.json` (giri di scrittura successivi), indica quello che vuoi annullare. Il ripristino rilegge ogni task: toglie il Business solo se è ancora quello scritto dallo script; se nel frattempo qualcuno l'ha cambiato, non lo tocca e lo elenca.

Note:
- La sintassi `read -rs "VAR?prompt"` è per zsh (la shell del Mac). In bash: `read -rs -p "Token ClickUp: " CLICKUP_API_TOKEN`.
- Se `CLICKUP_API_TOKEN` manca, lo script lo chiede da solo, nascosto, in un terminale interattivo. Il token non si passa da riga di comando né da file.
- Opzioni: `--scrivi`, `--ripristina <file>`, `--uscita <cartella>` (default `./clickup-business/`), `--campo-progetto <id>`, `--campo-progetto-clienti <id>`, `--conta-crm`, `--rpm <n>` (può solo abbassare il limite di 30), `--help`.
- Cartella di uscita 0700 se la crea lo script, file 0600. Se la cartella esiste già, mantiene i permessi che aveva.

## Come decide (regole predefinite, da rivedere insieme)

L'attività si ricava dallo **spazio** ClickUp dei progetti collegati (mappa fissa nello script, non è una variabile: #86):

| Spazio | id | Voce |
|---|---|---|
| reti | 901510121735 | reti |
| visual | 90158195857 | visual |
| heyciar (fermo, #79) | 1201170000006998 | heyciar |

Lo spazio P.Iva (1201170000003146) e ogni altro spazio non danno un'attività.

- **Documenti** ("proforme e fatture"): il progetto è nel campo relazione "progetto-rif" (id `ce95ab64-a43b-4a75-bc93-ec8a4cbb8410`, da `n8n/auto-proforma-servizio.json`); si può cambiare con `--campo-progetto`.
- **Clienti** (CLIENTI): attività = spazio dei progetti collegati. Il campo relazione si individua per tipo; se la lista ne ha più di uno lo script si ferma e chiede `--campo-progetto-clienti`.
- Lo spazio di un progetto si legge da `GET /task/{id}` (`space.id`); se manca, dalla sua lista (`GET /list/{id}`). Ogni progetto si legge una volta sola.
- Le task si leggono con paginazione, **attive e archiviate** (le archiviate sono marcate nell'anteprima).
- La voce del menu si trova per nome con la stessa regola di `src/worker.ts` (`norm` e `opzionePerNome`: "reti", "Reti" o "reti.gazzolaelia.it" per reti, e così visual e heyciar); il campo Business si trova per nome in ogni lista. Un test confronta lo script con il worker.

Esito per ogni task:

| Esito | Quando | Cosa succede |
|---|---|---|
| da scrivere | attività dedotta e Business vuoto | si scrive (solo con `--scrivi` e `SI`) |
| già a posto | Business già uguale al dedotto | si salta |
| conflitto | Business già compilato e diverso | si elenca, **non si sovrascrive mai** |
| non deducibile | nessun progetto; progetto non leggibile (cancellato o senza permesso); progetti in più spazi; solo spazio P.Iva; spazio non tra le attività | si elenca con id e motivo, non si scrive |
| subtask | referenti in CLIENTI, righe dei documenti | non si scrivono, si contano soltanto |
| bloccata | campo Business assente, non a tendina o doppio nella lista; voce assente o ambigua (due voci con lo stesso nome) per un'attività che serve | avviso, nessuna scrittura per quella lista |

Dettagli da conoscere:
- Un progetto collegato in P.Iva insieme a uno in reti vale come "progetti in più spazi": non deducibile, non si indovina.
- Il valore 0 di un menu è la prima voce, non "vuoto".
- Le liste CRM sono fuori dalla scrittura: con `--conta-crm` vedi solo quante task hanno il Business compilato o vuoto, per voce.
- Quando le task non deducibili hanno già un Business compilato, l'elenco lo segnala ("Business già compilato"): sono quelle che a mano puoi lasciare com'erano.

## Campi di relazione

Se il campo di relazione non si trova, lo script si ferma prima di leggere le task e stampa gli id e i nomi dei campi di relazione della lista (nomi di campo = struttura, non dati). Scegli quello che collega al progetto e rilancia con `--campo-progetto` (documenti) o `--campo-progetto-clienti` (clienti).

## Tempi e quota ClickUp

Al massimo 30 richieste al minuto (una ogni ~2,1 secondi), 429 rispettati con la pausa indicata da ClickUp, 5xx ripetuti fino a 3 volte. Il token è condiviso con il servizio (che ne usa 40 su 100 al minuto) e con archportal002: lo script non supera 30, ma mentre gira il margine resta di circa 30 richieste al minuto. Conviene lanciarlo fuori dalle ore in cui lavori sul portale.

Ordine di grandezza: pagine di task (una ogni 100) + una richiesta per ogni progetto collegato diverso + una per ogni scrittura. Esempio indicativo: 400 task, 150 progetti, 350 da scrivere → circa 160 richieste di lettura, cioè circa 6 minuti, e 350 scritture, cioè circa 12 minuti. L'anteprima riporta richieste e minuti di scrittura previsti (`stima` in `anteprima.json`); la durata della lettura dipende dal numero di progetti e si vede solo a lettura finita [stima].

Se un errore interrompe la lettura (rete, 401, 429 ripetuti, campo di relazione da indicare), lo script si ferma e **non salva un'anteprima parziale**: i file di anteprima si scrivono solo a lettura completa. Non c'è nulla da pulire né da riprendere: basta rilanciare lo stesso comando (le richieste di lettura si rifanno da capo). Il controllo dei campi di relazione di entrambe le liste avviene prima di leggere le task, quindi l'errore che chiede `--campo-progetto-clienti` arriva subito.

## Cosa produce

Nella cartella di uscita:
- `anteprima.json` e `riepilogo.md`: id di task e di spazi, voce dedotta, motivo, conteggi per voce, stima di richieste e minuti;
- `annullo.json` (solo `--scrivi`): task, campo, valore precedente (`null` = vuoto) e opzione scritta; si aggiorna **prima** di ogni scrittura. Un giro successivo non lo sovrascrive: crea `annullo-<data>.json`;
- `esito-scrittura.json` (scritture fatte, fallite e saltate) ed `esito-ripristino.json`.

Mai nomi di task, descrizioni, email, valori di altri campi né nomi di opzioni diverse da visual, reti, heyciar: un test con un ClickUp finto che li restituisce verifica che non escano. Il token non compare in nessun file (lo script rifiuta di scrivere se lo trova).

## Rischi

- **Nessun annullo automatico di ClickUp**: l'unico annullo è `annullo.json`. Conservalo finché non hai controllato il risultato.
- Le scritture sono `POST /task/{id}/field/{campo}` con l'id dell'opzione: impostano il valore anche su task archiviate e su task con automazioni ClickUp collegate al cambio di campo [DA VERIFICARE: se esistono automazioni o notifiche sul campo Business, partirebbero per ogni task].
- Tra la lettura e la scrittura passano minuti (e il tempo della tua risposta): se nel frattempo qualcuno compila il Business di una task, la scrittura lo sovrascrive. Il ripristino tocca solo le task che hanno ancora il valore scritto dallo script. Per ridurre il rischio, rispondi `SI` subito dopo l'anteprima e non lavorare sulle liste mentre lo script gira.
- Scrittura interrotta (errore, Ctrl+C): le task già scritte restano scritte e sono nell'annullo; rilanciando `--scrivi` lo script riparte da quelle ancora vuote.
- 5 errori di fila o un 401/403 fermano la scrittura.
- Quota condivisa (vedi sopra).
- Il comportamento esatto dell'API (valore di un menu restituito come indice o id, scrittura su task archiviate, `DELETE` del valore di un campo) è stato provato solo con un ClickUp finto [DA VERIFICARE al primo giro: lancia prima l'anteprima, controlla, poi scrivi, poi il controllo].

## Dopo l'uso

Quando hai controllato il risultato (Mac):

```
rm -rf /Users/elia/clickup-business
```

La cartella `clickup-business/` è in `.gitignore`. Cancella `annullo.json` solo dopo aver verificato di non dover tornare indietro.

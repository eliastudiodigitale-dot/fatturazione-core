# Portale locale con ClickUp vero, in sola lettura (#148)

Per vedere clienti, CRM, ticket e proforme con i dati veri di ClickUp senza rischiare di scriverci né di consumare numeri. Solo sul Mac, mai sul VPS.

## Comando

Dove: Mac, terminale.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && PATH=/Users/elia/.nvm/versions/node/v24.22.2/bin:$PATH npm run locale:clickup
```

Per un altro ruolo: `npm run locale:clickup -- amministrazione` (oppure `assistenza`; default `owner`).

Il comando avvia il Postgres Docker locale (porta 55433) e poi il portale, che chiede il token ClickUp **nascosto** sul terminale (non si vede nemmeno come asterischi). Portale: http://127.0.0.1:4380/dashboard, servizio: 4381. `Ctrl+C` per fermare.

Il token:
- lo chiede il programma del portale stesso, dopo l'avvio del DB: non passa da variabili d'ambiente, quindi non entra nell'ambiente di npm, npx, tsx né di Docker;
- vive solo nella memoria del processo del portale; non va su disco, non è un argomento di comando, non si stampa e non entra nei log;
- serve un terminale vero: senza, il portale non parte e lo dice;
- eccezione dichiarata: se hai già `CLICKUP_API_TOKEN` esportato nel terminale, viene usato senza chiedere (in quel caso sta nell'ambiente dei programmi che lanci da quel terminale) e il portale lo toglie dal proprio ambiente subito dopo averlo letto. Per evitarlo, non esportarlo: lascialo chiedere al programma.

## Cosa è vero e cosa è finto

| Parte | Origine |
| --- | --- |
| Clienti, CRM (lead), ticket, pacchetti ore, bozze e proforme da approvare | ClickUp vero, in lettura |
| Fatturazione, Oggi, Report | dati demo del DB locale (55433) |
| Email (Brevo) | finta: non invia nulla |
| PDF (Gotenberg) | finto: PDF segnaposto |
| Login | locale, senza Keycloak (come `npm run locale`) |

Liste e campi sono gli id reali della ConfigMap di `k8s/app.yaml` (un test li confronta). Quota ClickUp: 40 richieste al minuto, raffica 20 (#148; il token è condiviso, tetto di 100 al minuto): usarlo quando il portale vero non è in uso. Se la quota si esaurisce le schermate rallentano o danno 503 `clickup_coda_piena`.

## Cosa è bloccato

Ogni scrittura verso ClickUp, in due punti indipendenti:

1. **Proxy locale** (`scripts/locale/sola-lettura.ts`, lista bianca): ogni richiesta che non è GET, HEAD o OPTIONS riceve `403 {"errore":"locale_sola_lettura"}` prima di arrivare al servizio, quindi Approva, Crea proforma, Segna pagata, Segna inviata SDI, annullo, nota di credito, copia di cortesia, ticket, clienti, CRM, viste, impostazioni e Variabili non riservano numeri nel DB locale né toccano ClickUp. Passano solo tre POST, che non toccano né ClickUp né i numeri: `/dashboard/logout`, `/dashboard/api/avvisi/letti` e `/dashboard/api/avvisi/<id>/letto` (avvisi segnati come letti nel DB locale).
2. **Client ClickUp** (`soloLettura` in `creaClickUp`, `src/clickup.ts`): qualsiasi metodo diverso da GET è rifiutato prima della rete e del limitatore (`locale_sola_lettura`, 403). Vale anche se qualcuno aggira il proxy. In produzione l'opzione non si imposta mai (default falso).

Nessuno scanner né lavoro periodico: il lanciatore locale non li avvia. `FATTURE_SCANNER_ATTIVO` è falso; `PROFORME_FLUSSO_ATTIVO` è vero **solo** perché le pagine Proforme (da approvare, bozze) leggano ClickUp, ma il lavoro ogni 5 minuti non parte.

## Limiti noti

- Il servizio ascolta anche su 127.0.0.1:4381 **senza proxy**: ClickUp resta protetto dal client (`soloLettura`), ma un processo locale che chiami direttamente la porta 4381 potrebbe riservare numeri nel DB demo (il DB locale, mai quello vero). Il portale da usare è http://127.0.0.1:4380/dashboard.
- Le schermate che scrivono mostrano l'errore 403: è voluto.
- Anche Impostazioni e Variabili sono in sola lettura in questa modalità (lista bianca): per cambiarle in locale usa `npm run locale`.
- I dati letti da ClickUp restano solo in RAM nella cache del portale (3 minuti, #65), mai su disco.

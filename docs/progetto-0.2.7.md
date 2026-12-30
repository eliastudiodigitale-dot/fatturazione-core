# Progetto 0.2.7: Approva con email, meno attese con ClickUp, Esci, attività a menu

Data: 2026-12-30. Parte dalla 0.2.6 in produzione. Decisioni: #217, #218, #219 (e #4, #9, #29, #43, #59, #63, #75, #105, #109, #110, #112, #192, #193, #203, #210, #214).
Nessuna migrazione, nessuna modifica a Keycloak, nessuna dipendenza nuova, quota ClickUp invariata.

Legenda: **[L]** letto nel codice; **[D]** documentazione ufficiale; **[S]** supposto; **[DA VERIFICARE]** da provare su servizi veri. Nessun test o build eseguito per questo progetto.

## 1. In breve

| Pezzo | Scelta |
|---|---|
| A. Approva | Una finestra con le note; alla conferma numero, PDF, task già in «pf inviata», email. Segno persistente dell'invio in `storico`. «Riprova email» solo se serve |
| B. Lentezza | Una lettura d'insieme delle sottotask al posto di una GET ciascuna, con controllo incrociato e ripiego; relazioni e stato nella creazione; Approva e invio usano la stessa lettura; avanzamento a passi reali |
| C. Esci | Il server chiude la sessione Keycloak col refresh token tenuto in RAM cifrata; il browser va subito a una pagina «Sei uscito» |
| D. Variabili | Menu con i nomi delle attività per le due voci «predefinito» |
| E. Versione | 0.2.7, elenco dei file in fondo |

Ordine di lavoro: A1 (#217) → B1 (letture) → A2 (approva e invia) → B2 (avanzamento) → C → D → E. A2 dipende da B1. C e D sono indipendenti, ma i test usano un solo Postgres: in sequenza.

## 2. A. Proforme

### 2.1 Com'è oggi [L]
- `approvaProforma` (`src/proforma-approvazione.ts`) crea la task senza stato: nasce bozza. `inviaProforma` (`src/proforma-invio.ts`) è un secondo clic che rilegge tutto, invia e mette «pf inviata».
- «Già inviata» = task in «pf inviata», più `VocePf.inviata` in RAM. Con #219 la task è «pf inviata» **prima** dell'email: quel controllo va tolto, altrimenti l'email non parte mai.
- `segnaPagata` accetta solo task «pf inviata» o pagata: una task in bozza non si può segnare pagata.
- Se il servizio cade dopo la riserva, `src/worker.ts` crea la task (bozza) e mette il documento 'creato', senza toccare rel-ft-pf, pf-creata e casella e senza inviare email. Il progetto resta da approvare e il clic successivo riprende lo stesso ref, quindi lo stesso numero.

### 2.2 Segno persistente: righe in `storico` [L]
`storico` è adatta: il ruolo app ha SELECT e INSERT, è append-only, non ha CHECK su stato e dettaglio e non ha scadenza. `audit_log` no: si pulisce a 365 giorni (30 con la 011).

Riga: `da_stato = a_stato =` stato corrente del documento, `dettaglio`:

```
{ "da": "email", "invio": "iniziato" | "inviata" | "fallita" | "incerta", "codice": "<codice breve, facoltativo>" }
```

La riga che porta il documento a 'creato' aggiunge al suo dettaglio `"invio": "previsto"` (stessa transazione).

- **Solo la chiave `invio`.** Mai chiavi `email`, `note`, `nome`, `cliente`, `righe`, `progetto`: `scripts/rilascio/vps/sql/pulizia-conta-coda.sql` le conta come dati personali [L]. Mai indirizzi, note o importi.
- Vale l'ultima riga (`ORDER BY id DESC`) con chiave `invio`:

| Ultima riga | Significato | Portale | Nuovo invio |
|---|---|---|---|
| `previsto` | approvata, invio mai cominciato (caduta in mezzo) | «Email non partita», Riprova email | sì |
| `iniziato` senza seguito, nessun lavoro in corso | caduta durante Brevo: **incerto** | «Potrebbe essere partita», Riprova email | solo con conferma esplicita |
| `incerta` | Brevo non ha risposto in modo certo | come sopra | solo con conferma esplicita |
| `fallita` | rifiuto certo | motivo, Riprova email | sì |
| `inviata` | partita | niente | mai |
| nessuna | flusso vecchio | vedi 2.5 | vedi 2.5 |

Ordine obbligatorio: `iniziato` è **salvato (commit) prima** di chiamare Brevo; se l'INSERT fallisce non si invia. Dopo Brevo si scrive l'esito; se quell'INSERT fallisce si riprova 3 volte, poi resta `iniziato`, cioè incerto: mai un reinvio automatico.

Certo o incerto, da `ErroreEmail.codice`: certi `dati_non_validi`, `chiave_errata`, `rifiutata`, `troppe_richieste`; incerti `tempo_scaduto`, `non_raggiungibile`, `servizio_non_disponibile` (5xx), `risposta_inattesa`. Un codice nuovo vale incerto. Cambia rispetto a oggi: il 5xx diceva «non è partita».

Brevo: nella pagina ufficiale `IdempotencyKey` compare solo in un esempio del campo `headers`, senza durata né effetto [D]. **Non ci si basa su quello.**

### 2.3 Flusso nuovo
Funzione `approvaEInvia(deps, taskId, chi, { note?, impronta? })`, un solo `conLockDocumento` sul ref per tutto:

1. **Prima del numero** (tutto ciò che può fermare, niente consumato): note valide; Brevo e mittente configurati; studio; progetto; righe; cliente con email valida; campi e relazioni; lo stato «pf inviata» esiste nella lista dei documenti (`statiLista`, nome reale); PDF disponibile; email componibile; impronta uguale (3.3).
2. Riserva del numero (invariata, con audit). PDF in RAM.
3. Task creata **già** «pf inviata», con le relazioni (3.2). Poi rel-ft-pf, pf-creata, casella tolta per ultima. Documento 'creato' con `invio: previsto`.
4. Email: `iniziato` → Brevo → esito. Se `inviata`: audit `proforma.inviata`, note e PDF tolti dalla RAM.
5. **Un errore dell'email non è un errore di Approva**: risposta 200 con `{ numero, email: { esito, messaggio } }`. Un errore dei passi 1-3 resta un errore HTTP come oggi, con `numero_riservato` se il numero c'è.

Separare in due funzioni interne senza lock: `approvaSenzaLock` (restituisce documento e letture `{studio, p, dati}`) e `inviaSenzaLock`. Un lock annidato sullo stesso ref si blocca da solo [L].

**Riprese, sempre con lo stesso numero:**

| Caduta | Clic successivo su Approva |
|---|---|
| dopo la riserva, prima della task | cerca per chiave, poi crea; prosegue |
| il worker ha già creato la task | usa `clickup_task_id`; completa relazioni, pf-creata, casella; invia se l'ultima riga è `previsto` |
| task in bozza (creata dal worker vecchio) | la porta a «pf inviata» solo se il suo significato è bozza; se è pagata, finita o annullata non la tocca e non invia |
| dopo 'creato', prima dell'email | il progetto non è più in elenco: c'è «Riprova email» |
| doppio clic, seconda scheda | si mette in fila, poi trova `inviata`: risponde «già approvata e inviata» |

Worker (`src/worker.ts`): per i ref `dashboard|pf-…|proforma` (anche `|vN`) crea la task «pf inviata» e mette `invio: previsto` nella riga 'creato'. Il worker **non** invia mai email. Se lo stato non esiste, la crea senza stato e avvisa.

### 2.4 Riprova email
`POST /dashboard/api/proforme/:taskId/riprova-email`, corpo `{ note?, ultimo: <id della riga di storico vista, o null>, conferma_incerto?: true }`. Stesse guardie di oggi (`preparaScrittura`: owner, OTP, csrf).
- Sotto lock: se l'ultima riga non è più `ultimo` → 409 `esito_cambiato`, la pagina si aggiorna. È la difesa tra due schede.
- `inviata` → risposta `gia_inviata`, nessun invio. Incerto senza `conferma_incerto` → 409 `conferma_richiesta`.
- Rilegge la task: se annullata, pagata, finita o già fattura → 409, nessun invio. Totale cambiato → 409 come oggi.
- Le note vivono solo in RAM: dopo un riavvio il campo è vuoto e la finestra lo dice.

Rotte tolte: `POST /:id/note`, `POST /:id/invia`. `GET /da-inviare` diventa `GET /email-da-riprovare`: **solo DB** per chi ha righe `invio`; ClickUp serve solo per i documenti vecchi (2.5). I documenti con un lavoro in corso non compaiono.

### 2.5 Approvate col flusso vecchio
Documento 'creato', ref `dashboard|pf-…`, nessuna riga `invio`, nessuna fattura:
- audit `proforma.inviata` presente, oppure task in «pf inviata» o più avanti → **inviata**, nessun pulsante;
- task ancora bozza → in elenco come «Approvata prima della 0.2.7, email non risulta partita», con «Riprova email» e conferma esplicita. La task passa a «pf inviata» dopo l'invio riuscito;
- ClickUp non leggibile → non si mostra il pulsante, si dice «non verificato».

Nessuna scrittura automatica al primo avvio.

### 2.6 Interfaccia
- `src/ui/proforme.ts`: `pf_approva` apre la finestra di `pf_invio` adattata: totale, note facoltative, «Approva e invia», Annulla. Spariscono «Invia email», «Salva note» e la sezione «Approvate da inviare». Al suo posto «Email da riprovare», visibile **solo se non è vuota**.
- Esiti: «Proforma 18/2026 approvata. Email inviata.» / «Proforma 18/2026 approvata, **email non partita**: <motivo>» con Riprova / «… l'email **potrebbe** essere partita: controlla su Brevo prima di riprovare».
- `src/ui/fattura-sdi.ts`: in `sdi_approvate` le righe da pagare hanno **Annulla** e **Segna come pagata**; una volta pagate, **Inviata SDI**. Annulla riusa `sdi_annulla` e le condizioni di `sdi_annullo`. Nel dettaglio «Inviata SDI» resta anche prima dell'incasso (scelta 2 per Elia). `sdi_pulsanti` serve entrambe: aggiungere un parametro, non duplicare.
- `src/fatture.ts` (~280): escludere dallo storico mostrato anche `da = 'email'` quando lo stato non cambia.
- `src/avvisi-catalogo.ts`: riscrivere `proforma_email_non_inviata` (indica «Riprova email») e `proforma_email_stato_non_aggiornato`.

### 2.7 #217
`riga()` in `src/proforma-html.ts` (~165-178): per `tipo === 'progetto'` cella importo **vuota**, non «—». Anteprima e PDF usano la stessa funzione [L]. `righeETotali` non cambia: l'importo serve ancora all'avviso sulla somma.

### 2.8 Effetti di «pf inviata» prima dell'email [L]
- **Avvisi #203**: il promemoria a 10 e 20 giorni parte anche se l'email non è partita. Accettabile, perché la proforma è da incassare; l'avviso «email non inviata» resta a parte.
- **Allineamento** (5 minuti): registra lo stato scritto alla creazione, quindi il portale mostra subito «Da pagare». Salta i 'riservato'.
- **Scanner proforme e fatture**: guardano le caselle, non questo stato. Nessun effetto.
- **Automazioni ClickUp su «pf inviata»**: ora scatterebbero alla creazione [DA VERIFICARE con Elia].
- **togli-prova**: cancella `storico` per id del documento, senza guardare il contenuto. Funziona con le righe nuove, nessuna modifica.

## 3. B. Lentezza

### 3.1 Che cosa dice la documentazione ClickUp [D]
- `GET /task/{id}?include_subtasks=true`: ogni sottotask ha `custom_fields`; lo schema **non** elenca `description` né `markdown_description`.
- `GET /team/{team_Id}/task`: `parent` («Include the parent task ID to return subtasks»), `subtasks`, `include_closed`, `include_markdown_description`, `page`, 100 per pagina; la risposta ha `custom_fields`, `parent`, `markdown_description`.
- `GET /list/{id}/task`: stesse opzioni, ma senza `parent`.
- `POST /list/{id}/task`: `custom_fields` accetta anche «Task Relationship» con `{ "add": [...] }`, e `status`. Per una task esistente i campi si impostano uno per volta.
- Limite per token al minuto; niente sulle richieste contemporanee.
- **Non dicono** se arrivano anche i livelli sotto il secondo, né se la ricerca per workspace è aggiornata all'istante [DA VERIFICARE].

Conseguenza: oggi le descrizioni di 3° livello vengono da `subtasks`, dove la documentazione non le prevede: forse sono già vuote nel PDF [DA VERIFICARE]. Con la lettura d'insieme potrebbero comparire; si vedrebbe nell'anteprima.

### 3.2 Riduzione
**B1. `leggiRighe` (`src/proforma-anteprima.ts`)** usa due letture:
- **P** = `GET /task/{progetto}` (già c'è): fonte di importi, stati e figli.
- **T** = nuovo `sottotaskDi(progettoId)` in `src/clickup.ts` e `src/clickup-cache.ts` (mai in cache): `GET /team/{id}/task?parent=…&subtasks=true&include_closed=true&include_markdown_description=true&page=…`, fino all'ultima pagina. Fonte delle descrizioni. L'id del workspace viene da `GET /team` (oggi già letto da `elencaSpazi`), in cache.

Una sottotask di 2° livello si accetta **senza** GET singola solo se tutte vere:
1. è in P e in T, con lo stesso `parent`;
2. `custom_fields` non vuoto in entrambe, con Firmato per e stato **uguali**;
3. in T c'è la proprietà `markdown_description` (anche vuota: conta che ci sia, non che sia piena);
4. i livelli sotto sono provati: in questo processo almeno una P ha contenuto un nipote (quindi `GET /task` porta tutti i livelli). In alternativa l'elenco della lista progetti, già in cache dalla pagina, contiene nipoti di altri progetti e nessuno sotto questa sottotask;
5. ogni suo figlio visto in una fonte c'è anche nell'altra e supera i punti 1-3.

Altrimenti **GET singola di quella sottotask**, come oggi. Se T fallisce per un rifiuto o una forma inattesa: tutte singole. Se ClickUp non risponde: errore, non ripiego. Archiviate, limite di 30 e regole #193 invariati. Nel log solo quante singole e il motivo a codice.

Caso peggiore: come oggi più una chiamata. Mai una riga persa o un importo diverso in silenzio.

**B2. Creazione.** `progetto-rif`, `cliente-rif`, `pubTrackId` e `status` nella POST. Si considerano scritte solo se la risposta della creazione le mostra con l'id giusto; altrimenti si fanno le chiamate separate di oggi. Serve che `creaTask` restituisca anche i campi: aggiungere un metodo accanto, senza cambiare gli altri usi. Se ClickUp rifiuta la POST con 400, si cerca la task per chiave (che un 400 non la crei è [S]) e, se non c'è, si riprova **una volta** senza relazioni e pubTrackId. Dopo un timeout non si riprova: la ripresa cerca per chiave.

**B3. Una sola lettura per Approva e email.** L'invio usa le letture e il PDF di Approva: spariscono 4+N chiamate.

**B4. Pagina.** All'apertura solo «da approvare» con `fresco=1`; bozze ed email da riprovare dalla cache (3 minuti, invalidata dalle scritture del portale). Tutto fresco solo con «Aggiorna».

**Scartate:** più quota (#29); letture in parallelo: a regime il limite è il gettone ogni 1,5 s, non la coda, e il guadagno non vale il rischio di 429; riusare in Approva i dati dell'anteprima: potrebbero essere vecchi.

### 3.3 Si approva ciò che si è visto
L'anteprima calcola un'impronta HMAC (chiave già in `ContestoEmissione`) su studio, logo, cliente, righe e totali: gli ingressi di `htmlProforma`, senza numero, data e nonce. La restituisce `GET /:id/anteprima/avviso` accanto all'avviso. La pagina la manda con Approva, che la ricalcola sui dati appena letti **prima della riserva**: diversa → 409 `cambiata_dopo_anteprima`, nessun numero, «Il progetto è cambiato: riapri l'anteprima».
Approva senza aver aperto l'anteprima resta possibile come oggi; la finestra lo dice e offre «Apri anteprima» (scelta 3).

### 3.4 Chiamate ClickUp, prima e dopo
Conteggio dal codice, a strutture in cache. A freddo si aggiungono fino a 4-5 chiamate oggi, fino a 6 dopo (stati e workspace).

| Fase | Oggi | N=5 | N=10 | Dopo | N=5 | N=10 | Dopo, ripiego completo |
|---|---|---|---|---|---|---|---|
| Apertura pagina | 3 o più, fresche | 3+ | 3+ | 1 o più fresca, il resto dalla cache | 1+ | 1+ | 3+ |
| Anteprima | 2+N | 7 | 12 | 3 | 3 | 3 | 3+N |
| Approva | 8-9+N | 14 | 19 | 7 | 7 | 7 | 10+N |
| Invio email | 4+N | 9 | 14 | 0 | 0 | 0 | 0 |
| **Approva + email** | **12-13+N** | **23** | **33** | **7** | **7** | **7** | **15 / 20** |

Dopo, Approva = progetto, insieme, cliente, creazione, rel-ft-pf, pf-creata, casella. L'anteprima aggiunge 1 se l'elenco non è in cache.

Tempi **stimati**, senza PDF e Brevo: 0,7 s a chiamata [S], raffica di 8, poi una ogni 1,5 s [L]. Primo valore a raffica piena, secondo a raffica esaurita.

| Fase | Oggi N=5 | Oggi N=10 | Dopo |
|---|---|---|---|
| Anteprima | 5-11 s | 8-18 s | 2-5 s |
| Approva + email | 23-35 s | 38-50 s | 5-11 s |

L'apertura della pagina oggi consuma la raffica proprio prima dell'anteprima: il caso reale è vicino al secondo valore.

### 3.5 Avanzamento reale
- Registro in RAM per taskId (nuovo `src/proforma-avanzamento.ts`): `{ fase, dal, esito? }`, 10 minuti, massimo 100 voci, nessun dato del cliente. Fasi: `letture`, `numero`, `pdf`, `task`, `collegamenti`, `email`, `fine`; per l'anteprima `letture`, `fine`. Le scrive il codice **quando il passo comincia davvero**.
- `GET /dashboard/api/proforme/:taskId/avanzamento`, solo owner, nessuna chiamata a ClickUp. La pagina lo chiede ogni 1,5 s mentre la POST è aperta (limite del portale: 300 richieste al minuto [L]).
- Finestra: elenco dei passi con fatto, in corso, da fare, e i secondi trascorsi. Il numero compare appena assegnato. `aria-live` annuncia solo il cambio di passo.
- Se la connessione cade o si chiude con Esc, il lavoro sul server prosegue e l'esito si legge da questa rotta; se dopo un riavvio non c'è più, la pagina ricarica gli elenchi e lo dice.

## 4. C. Esci

### 4.1 Confronto

| | `id_token_hint` nel browser | Refresh token dal server (**scelta**) |
|---|---|---|
| Conferma Keycloak | no: può esserci solo senza `id_token_hint` [D] | no, il browser non ci va |
| Attesa | un rinvio in più | nessuna |
| Token esposto | ID token in URL, cronologia e log del proxy | nessuno |
| Da conservare | ID token | refresh token |
| Dopo un riavvio del pod | perso | perso, vedi 4.2 |
| Già usato | no | sì: `chiudiSessione` per il popup OTP [L] |
| Limite | è la via standard | per la documentazione è un formato «non-standard legacy» e sconsigliato [D] |

Oggi nessun token è conservato: `completaLogin` usa l'ID token e scarta il resto [L]. Che la risposta contenga il refresh token dipende dal client [DA VERIFICARE]: se manca si va al ripiego, senza errori. Nessuna modifica a Keycloak.

### 4.2 Come funziona
1. **Login**: `completaLogin` restituisce anche `refresh_token`. Si conserva in un `ArchivioTransito` **dedicato** (AES-GCM, chiave del processo), chiave = `Sessione.origine`, 8 h, massimo 200 voci. Mai nel cookie, nel DB o nei log. Un nuovo accesso completo sostituisce e toglie il precedente.
2. **`POST /dashboard/logout`** (csrf invariato): `tentativi.esci(origine)`; azzera i cookie; mette il cookie `dash_uscito` (con `nomeCookie` e `impostaCookie`, quindi `__Host-` in https; 8 h, senza dati); risponde **subito** `{ url: '/dashboard/uscito' }`. Poi, senza attesa, `chiudiSessione` col refresh token e il client del portale, un tentativo, 3 s. Esito solo nel log.
3. **`GET /dashboard/uscito`**: pagina statica come `PERCORSO_ACCESSO_FATTO`: «Sei uscito dal portale.» e «Accedi».
4. **`/dashboard/login` col cookie `uscito`** usa l'accesso completo (`completa: true`, cioè `prompt=login`). Il callback riuscito cancella il cookie. Così, anche se la chiusura su Keycloak fallisce o il pod è ripartito, **non si rientra senza password e OTP**.
5. **Revoca su tutte le rotte**: `sessioneDa` rifiuta le origini in `uscite`. Oggi lo guarda solo il popup [L].
6. **`esci()` in `src/ui/nucleo.ts`**: al clic copre la pagina con «Uscita in corso…», poi `location.replace`. Se la richiesta fallisce: «Uscita non riuscita: sei ancora dentro» con Riprova. Vale anche da `src/ui/otp.ts`.
7. **`CLEAR_SITE_DATA`** diventa `"storage"`. Le risposte hanno già `Cache-Control: no-store` [L], quindi `"cache"` aggiunge poco. Che rallenti Chrome è [S]: una sola segnalazione pubblica su Stack Overflow.
8. **Tasto Indietro**: su `pageshow` con `persisted` la pagina si ricarica e, senza sessione, va al login.

`urlLogout` resta senza usi: toglierla con i suoi test.

### 4.3 Rischi
- **Refresh token in RAM**: chi legge la memoria del processo ha già le chiavi del servizio (rischio root, #155).
- **Altre schede**: alla prima richiesta ricevono 401 e vanno al login.
- **Altri programmi**: la sessione chiusa è del solo realm `p-gestione`, dedicato al portale (#168).
- **Riavvio del pod**: si perdono token e `uscite`. La sessione Keycloak può restare aperta fino alla sua scadenza, ma serve la password (punto 4). Un cookie **copiato prima** torna valido fino alla sua scadenza; per i dati serve comunque l'OTP recente. Limite già presente.
- **CSRF**: `creaCsrf` invariato; `/dashboard/uscito` non cambia nulla.
- **Aggiornamenti di Keycloak**: provare Esci a ogni aggiornamento; se il formato sparisse resta il punto 4.

## 5. D. Variabili

- La riga «Identificativo» **esiste**: Impostazioni > Business > pulsante «Modifica» della riga dell'attività [L]. L'istruzione è esatta ma scomoda, e copiare un id a mano è un rischio.
- **Scelta: menu.** Nuovo tipo di voce `attivita` in `src/config-store.ts` per `STRIPE_BUSINESS_PREDEFINITO` e `GC_BUSINESS_PREDEFINITO`. `src/api-impostazioni.ts` aggiunge `opzioni: [{ valore, nome }]` dalle attività attive della tabella business, con i nomi di `nomiVisibiliAttivita`. `imp_var_controllo` mostra un `select` e salva l'id.
- Se il valore in uso non è tra le attività, il menu lo mostra come «<valore> (non è un'attività del portale)» e non lo cambia da solo. ClickUp giù: si mostrano gli id.
- Salvataggio: il valore deve essere un'attività attiva (400 se no). All'avvio resta il controllo di formato di oggi, così un valore vecchio non blocca nulla.
- `STRIPE_BUSINESS_PER_ACCOUNT` resta testo; la sua (i) elenca le attività con nome e id, presi dal servizio.

**Controllo delle (i)** su `src/variabili-guida.ts`:

| Voce | Esito |
|---|---|
| `STRIPE_BUSINESS_PREDEFINITO`, `GC_BUSINESS_PREDEFINITO` | esatta ma scomoda: diventa «Si sceglie qui.» |
| `STRIPE_BUSINESS_PER_ACCOUNT` | esatta ma scomoda: elenco nella (i) |
| `CLICKUP_CAMPO_PAGATA_ID`, `CLICKUP_CAMPO_DATA_INCASSO_ID` | citano «Pagata»: diventa «Segna come pagata» con questa versione |
| `PROFORME_FLUSSO_ATTIVO` («Crea proforma»), «Inviata SDI», «Modifica», «Attività di riserva per Stripe» | corrispondono |
| `B2_EXPORT_KEY_ID`, `B2_EXPORT_APP_KEY` | rimandano a un file del repo, non a una pagina: lasciate, B2 è rimandato (#209) |

Nessuna (i) indica una pagina del portale inesistente. I percorsi nei siti esterni restano [DA VERIFICARE].

## 6. E. Versione 0.2.7

Aggiornare la versione corrente in: `package.json`, `package-lock.json` (2 punti), `k8s/app.yaml` (righe 1 e 35), `scripts/rilascio/mac.sh` (commenti), `scripts/rilascio/vps/rilascio.sh:249` (guida), `scripts/vps/togli-chiavi-server.sh` (5, 94), `scripts/vps/keycloak-otp/installa.sh` (7-9), `scripts/vps/keycloak-tema/installa.sh` (7-9), `docs/deploy.manifest.md`, `docs/keycloak-mfa.md` (386-415), `tests/pacchetto-rilascio.test.ts`, `tests/script-rilascio.test.ts`.

**Non cambiare**, sono soglie storiche: `rilascio.sh:72,130`, `ritorno.sh:65` (avviso solo per chi torna sotto la 0.2.6: resta giusto), `MINIMA_PORTALE=0.2.6` in `keycloak-otp/installa.sh:33` e i suoi test.

Nuova `docs/guida-dopo-0.2.7.md`, con le parti ancora valide di quella della 0.2.6 (che resta: Elia la sta usando). Nel manifest: nessuna migrazione, si parte dalla 0.2.6, popup OTP già installato (niente passo 4). **Tornare alla 0.2.6**: le righe nuove di storico non danno errori, ma la 0.2.6 vede «pf inviata» come già inviata: prima del ritorno risolvere le «Email da riprovare».

## 7. Brief per l'implementatore

**Repo** `/Users/elia/offline/REPO-locali/fatturazione-core`, ramo `main`, Node 24. **Obiettivo**: sezioni 2-6.

**Pattern**: annotazione in storico → `aggiornaTask` in `src/documenti.ts`; dettaglio e callback nella transazione → `cambiaStato`; lock → `src/lock-documento.ts`; RAM cifrata → `src/transito.ts`; avvisi senza dati → `nonInviata` in `src/proforma-invio.ts`; pagina statica → `PERCORSO_ACCESSO_FATTO` in `src/dashboard.ts`; chiusura sessione → `chiudiSessione` in `src/dashboard-auth.ts`; UI → `docs/portale-convenzioni.md` (`String.raw`: niente backtick né `${`).

| Pezzo | File |
|---|---|
| A1 | `src/proforma-html.ts` |
| B1, B2 | `src/clickup.ts`, `src/clickup-cache.ts`, `src/proforma-anteprima.ts`, `src/proforma-righe.ts` (solo se serve) |
| A2 | nuovo `src/proforma-email-stato.ts` (leggere e scrivere le righe `invio`), `src/proforma-approvazione.ts`, `src/proforma-invio.ts`, `src/api-proforme.ts`, `src/worker.ts`, `src/fatture.ts`, `src/avvisi-catalogo.ts`, `src/ui/proforme.ts`, `src/ui/fattura-sdi.ts` |
| Avanzamento | nuovo `src/proforma-avanzamento.ts`, `src/api-proforme.ts`, `src/ui/proforme.ts` |
| C | `src/dashboard-auth.ts`, `src/dashboard.ts`, `src/otp-popup.ts`, `src/ui/nucleo.ts`, `src/ui/otp.ts` |
| D | `src/config-store.ts`, `src/api-impostazioni.ts`, `src/variabili-guida.ts`, `src/ui/imp-variabili.ts` |
| E | sezione 6 |

Controllare anche la lista bianca di `scripts/locale/sola-lettura.ts`: le rotte nuove che scrivono restano bloccate.

### Criteri di accettazione
**A**
1. Un clic su Approva e una conferma: numero, PDF, task «pf inviata», una email con le note; il PDF senza note. Il documento è subito «Da pagare».
2. Con Brevo spento, email del cliente mancante o stato «pf inviata» assente: nessun numero consumato.
3. Rifiuto certo dopo la riserva: 200, numero tenuto, «Riprova email» visibile, un nuovo invio possibile.
4. Esito incerto o caduta tra `iniziato` ed esito: nessun reinvio senza conferma esplicita, anche dopo un riavvio.
5. Dieci Approva insieme: un numero, una task, una email. Due Riprova insieme con lo stesso `ultimo`: una sola chiamata a Brevo.
6. Caduta dopo la riserva, prima e dopo il giro del worker: stesso numero, progetto completato, una email.
7. INSERT di `iniziato` fallito: Brevo non è chiamato.
8. Nessun dato personale in storico, log, avvisi e avanzamento; nessuna delle chiavi vietate in 2.2.
9. «Invia email» non c'è più nelle proforme (resta nel CRM).
10. Prima riga senza importo, uguale in anteprima e PDF; righe sub e totale invariati.

**B**
11. Con lettura d'insieme completa: 3 chiamate per l'anteprima e 7 per Approva, uguali con N=5 e N=10, contate sul client finto.
12. Per ogni mancanza (sottotask assente in T, campi vuoti, importo o stato diversi, descrizione assente, nipote in una sola fonte, livelli non provati): GET singola di quella sottotask e **stesse righe e totali** di oggi.
13. Progetto cambiato dopo l'anteprima: 409, nessun numero.
14. Relazioni non confermate dalla creazione: scritte a parte. 400 sulla POST: un solo nuovo tentativo, una sola task.
15. I passi mostrati corrispondono a quelli eseguiti; l'esito finale è sempre scritto.

**C**
16. Un clic: risposta senza aspettare Keycloak (test con Keycloak che non risponde), nessuna conferma.
17. Dopo Esci il cookie vecchio riceve 401 su ogni rotta; `/dashboard/login` chiede `prompt=login`; dopo un accesso riuscito il cookie `uscito` sparisce.
18. Nessun token in URL, log, cookie o risposte. Senza refresh token Esci funziona lo stesso.

**D, E**
19. Le due voci sono menu con nomi e salvano l'id; un valore sconosciuto è mostrato e non toccato.
20. Le prove del pacchetto passano con 0.2.7 e quelle di `togli-prova` passano **senza modifiche ai suoi script**, anche con righe `invio` nello storico.

### Test
Aggiornare: `proforma-html`, `proforma-anteprima`, `proforma-approvazione`, `proforma-invio`, `proforma-annullo`, `proforme-api`, `proforme-ui`, `worker`, `fattura-sdi`, `clickup-strato`, `clickup-sola-lettura`, `allineamento-clickup`, `dashboard`, `otp-popup`, `impostazioni-variabili`, `imp-variabili-ui`, `variabili-voci`, `script-rilascio`, `pacchetto-rilascio`. Nuovi: `proforma-email-stato` (tabella 2.2, riavvio, concorrenza), `proforma-letture` (criteri 11-12), `esci`.
Alla fine: `npm test` con `caffeinate -dimsu`, `typecheck`, `typecheck:test`, `build`, con numeri reali nel report.

### Non toccare
`migrations/`, `scripts/rilascio/mac-togli-prova.sh`, `scripts/rilascio/vps/togli-prova.sh`, `scripts/rilascio/vps/sql/togli-*.sql`, `.claude/`, `docs/STATO.md`, `docs/decisions.md`, regole #193 in `righeETotali`, `CLICKUP_RPM` e raffica, email del CRM e copia di cortesia, configurazione Keycloak.

### Divieti
Mai commit, push, `push --force`, `reset --hard`. Mai `.env` o segreti. Mai fuori dalla cartella del progetto. Nessun contatto con VPS, ClickUp, Brevo, Keycloak veri. Se `guard.sh` blocca, fermarsi (eccezione #177).

## 8. Rischi principali

| Rischio | Difesa |
|---|---|
| Doppia email | `iniziato` prima di Brevo, lock, `ultimo`, conferma sull'incerto |
| Email mai partita e non notata | riga `previsto`, elenco «Email da riprovare», avviso |
| Importo o riga sbagliati | importi da P, confronto con T, ripiego singolo, impronta |
| ClickUp diverso dalla documentazione | ripiego uguale a oggi |
| Attesa fino a 15 s di Brevo dentro Approva | passo «Email» visibile, lavoro che prosegue sul server |
| Pod riavviato a metà | ripresa con lo stesso numero, esito dallo storico |

## 9. Da verificare su servizi veri, dopo il rilascio
1. Quante GET singole restano (log) su un progetto con sottotask e sotto-sottotask.
2. Relazioni e stato accettati nella creazione della task.
3. Automazioni ClickUp legate a «pf inviata» o alla creazione.
4. Risposta 204 di Keycloak alla chiusura col client del portale.
5. Tempi reali di anteprima, Approva ed Esci.

## 10. Scelte per Elia
Ognuna ha un default prudente: senza risposta vale quello.

1. **Esci e autenticazione**: tenere il refresh token in RAM cifrata per chiudere la sessione dal server. Alternativa: ID token nell'indirizzo. *Default: refresh token in RAM.*
2. **«Inviata SDI» prima dell'incasso**: in elenco solo dopo «Segna come pagata». *Default: resta nel dettaglio, per le fatture emesse prima del pagamento.*
3. **Approva senza aver aperto l'anteprima**: *default: permesso come oggi, con avviso.* Alternativa: anteprima obbligatoria.
4. **Proforme vecchie approvate e non inviate**: *default: «Riprova email» a mano, nessun invio automatico.*
5. **Promemoria a 10 e 20 giorni anche se l'email non è partita**: *default: sì.*

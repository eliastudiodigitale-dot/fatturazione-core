# Progetto: popup OTP nativo del portale (#213, versione 0.2.6)

**Stato: progetto, niente ancora realizzato né provato su un Keycloak vero.** Sostituisce il riquadro di `docs/progetto-finestra-otp.md` (#188). I numeri di riga sono quelli del 2026-12-29: se non tornano, vale il nome della funzione.

Restano #112 e #185 (solo OTP, ogni 5 minuti), #54.5 (MFA obbligatoria), #59 e #76 (niente dati personali nel DB e nei log), #192 (niente valori fissi nel codice), #208 (un comando da root).

## 1. Come funziona

1. Una richiesta riceve 401 `otp_richiesto`, come oggi. La pagina apre un popup proprio: campo del codice, **Conferma**, **Annulla**.
2. Conferma manda il solo codice a `POST /dashboard/api/otp`. L'utente lo dice la sessione firmata, mai il browser.
3. Il server del portale chiede a Keycloak un token con il client riservato `p-gestione-otp` (direct grant con flusso proprio: utente + OTP, senza password), controlla che la persona sia quella della sessione e chiude subito la sessione Keycloak appena nata.
4. Il server riscrive il cookie di sessione con `auth_time` = adesso. Scadenza, ruoli, attività e persona non cambiano.
5. La richiesta rifiutata riparte da sola, una volta. La pagina sotto non è mai stata toccata.

Quando il popup non può rinnovare (sezione 2.4) mostra **Accedi di nuovo**: password e OTP su Keycloak, a pagina intera ma **in una scheda nuova**. La scheda di partenza resta com'è: quando l'utente ci torna, il popup ricontrolla `/me`, si chiude e l'operazione riprende. Così non si perdono i dati neanche in questo caso.

Vale anche quando la sessione è finita del tutto (8 ore, o uscita da un'altra scheda). Oggi in quel caso `chiama` porta via la pagina, e fuori da Oggi lo fa da solo entro un minuto il conteggio della campanella: va cambiato (4.1, punto 6).

Limite che il portale non può togliere: un telefono a corto di memoria può scartare la scheda lasciata indietro, e allora i dati non salvati si perdono. Riguarda solo l'accesso completo, non il popup normale. **Accedi di nuovo** è un collegamento toccato dall'utente, non una finestra aperta da uno script: il blocco dei popup non lo ferma.

## 2. Contratto e regole

### 2.1 `POST /dashboard/api/otp`

Richiesta: cookie di sessione, `X-Richiesta: portale`, `Content-Type: application/json`, corpo `{"codice":"123456"}`. Schema: solo `codice`, stringa `^[0-9]{6,8}$`, nessun'altra proprietà; `bodyLimit` 1024.

| Stato | Corpo | Quando | Conta come errore |
|---|---|---|---|
| 200 | `{ok:true, otp:{valido:true, residuo_s, attivo:true}}` + `Set-Cookie` | codice accettato | no, azzera i consecutivi |
| 200 | come sopra, senza `Set-Cookie` | l'OTP della sessione vale ancora per almeno 30 s (altra scheda): Keycloak non si chiama | no |
| 400 | errore di validazione standard | formato | no |
| 401 | `{errore:'sessione scaduta o assente'}`, **senza** `rifai_login` | niente sessione | no |
| 403 | errore csrf di oggi | manca l'intestazione o origine diversa | no |
| 403 | `{codice:'accesso_completo', motivo, errore, url_login}` | il popup non può rinnovare (2.4) | no |
| 422 | `{codice:'otp_errato', errore, tentativi_rimasti}` | Keycloak risponde `invalid_grant` e restano tentativi | sì |
| 429 | `{codice:'attendi', errore, attesa_s}` + `Retry-After` | tentativo in corso, meno di 2 s dall'ultimo errore, limite di richieste per `sub` | no |
| 503 | `{codice:'accesso_non_disponibile', errore}` | Keycloak giù, 5xx, 429, timeout, risposta illeggibile | no |

- **Ordine dei controlli:** sessione, csrf, limite di richieste per `sub` (20 al minuto), formato (Fastify anticipa il formato: non cambia nulla). Il limite si conta dopo la sessione e non per IP, così un anonimo non può chiudere il popup a tutti. Poi: OTP ancora valido per almeno 30 s → 200; motivo di 2.4 → 403; tentativo in corso o attesa → 429; poi Keycloak.
- **Dopo la risposta di Keycloak e prima di `Set-Cookie`** si ricontrolla che quell'`origine` non sia uscita nel frattempo: altrimenti un codice inviato un attimo prima del logout rimetterebbe in vita la sessione. In quel caso 403 con motivo `uscita`.
- Il terzo errore consecutivo risponde direttamente 403 `accesso_completo`, motivo `troppi_errori`.
- La rotta non risponde **mai** `rifai_login` né `otp_richiesto`: riaprirebbero il popup.
- Va in `ROTTE_SENZA_OTP`. Non legge né scrive il DB e non guarda `blocco`: funziona a numerazione ferma.
- Si registra solo se `otpAttivo` (in locale senza Keycloak non esiste).
- Keycloak non distingue codice errato, già usato e utente in attesa. Testo del 422: «Codice non accettato. Aspetta che l'app ne mostri uno nuovo e riprova.» più i tentativi rimasti.

### 2.2 `GET /dashboard/api/me`

Si toglie `accesso_origine`. In `otp` si aggiungono `rinnovabile: boolean`, `auth_time` (ora dell'ultimo OTP della sessione, serve al popup per riconoscere un accesso nuovo) e, se falso, `motivo`. È lo stesso controllo della rotta (una funzione sola, 2.4).

### 2.3 Sessione: campi nuovi del cookie firmato, facoltativi

- `utente`: `preferred_username` dell'ID token al login. Il cookie è leggibile da chi lo possiede, ma i nomi utente non sono identificativi (#76). Mai nei log, in `/me` o nel DB.
- `origine`: id casuale creato a ogni login completo dal callback e **conservato** dai rinnovi col popup. Identifica la «famiglia» di cookie. `sid` invece cambia a ogni rinnovo, come oggi.

Le sessioni aperte prima del rilascio non li hanno: alla prima scadenza dell'OTP chiedono una volta l'accesso completo. Nessuna migrazione.

Nel rinnovo si copia la sessione e si cambiano solo `auth_time` (ora del server) e `sid`. `Max-Age` = `exp` meno adesso. **Non usare `sessioneDaClaims`**: il token del popup non porta ruoli, `acr`, `amr` né `auth_time`.

### 2.4 Quando serve l'accesso completo

Una funzione pura restituisce il primo motivo che vale:

| Motivo | Regola |
|---|---|
| `non_configurato` | mancano le variabili del client OTP |
| `sessione_vecchia` | mancano `utente` o `origine` |
| `mfa_mancante` | `acr` diverso da `cfg.acrRichiesto`, nessun `amr` ammesso, o `auth_time` assente |
| `otp_vecchio` | `auth_time` più vecchio di 60 minuti |
| `troppi_errori` | 3 errori consecutivi per `origine`, oppure `sub` oltre il tetto (2.5) |
| `uscita` | con quella `origine` si è fatto logout |

Le 8 ore le garantisce `exp`, che nessun rinnovo sposta. 60 minuti e 8 ore stanno nel cookie firmato: il server li fa rispettare anche dopo un riavvio, e riusare un cookie vecchio dà solo un `auth_time` più vecchio.

Le famiglie uscite (`uscita`) stanno invece in memoria: dopo un riavvio un cookie copiato prima del logout torna rinnovabile, ma solo con un codice OTP valido ed entro 60 minuti dall'ultimo. Accettato: oggi quel cookie vale già fino a 5 minuti anche senza codice.

Se Keycloak rifiuta il **client** (`invalid_client`, `unauthorized_client`) il corpo è 403 `accesso_completo` con motivo `non_configurato`, più un log `error` senza segreti.

### 2.5 Conteggio degli errori

In memoria del processo (una replica, `Recreate`), **mai nel cookie**: un cookie vecchio riporterebbe il contatore a zero.

- Per `origine`: errori consecutivi; un codice giusto azzera, il terzo chiude il popup per quella famiglia fino a un nuovo login. Più schede condividono il conteggio; un altro dispositivo no.
- Per `sub`: 10 errori in un'ora, anche non consecutivi, chiudono il popup per un'ora (`creaBloccoRifiuti`). L'accesso completo resta possibile.
- Richieste: `creaRateLimit(20)` per `sub`, dopo sessione e csrf, separato da `limiteLogin` e `limiteCallback`. Nessun limite per IP su questa rotta.
- Un solo tentativo alla volta per `sub`: si prenota in modo sincrono prima di ogni `await` e si libera in `finally`. Almeno 2 s dopo un errore, perché per Keycloak due errori entro 1 s valgono 60 s di attesa.
- Contano solo gli `invalid_grant` e il `sub` diverso. Guasti, client rifiutato e timeout no.
- Mappe con tetto e `potaTesta`. Un riavvio azzera i conteggi: accettato, chi attacca non può provocarlo e resta il blocco di Keycloak (5 errori).

### 2.6 Chiamate a Keycloak

- Indirizzo **pubblico**, dalla scoperta di `KEYCLOAK_ISSUER`: è la strada del login di oggi, già aperta nella NetworkPolicy e con l'`iss` giusto. Quello interno aggiungerebbe una variabile senza vantaggi.
- `POST token_endpoint`: `grant_type=password`, `username`, `otp`; client in `Authorization: Basic`. **Niente `scope`** e mai `openid`.
- L'esito si legge dal campo `error` del corpo, non dallo stato HTTP. Non riusare `json()` di `creaOidc`, che tratta ogni 401 come guasto e butta via il codice.
- Controlli sull'access token: firma RS256 con le chiavi del realm, `iss`, `exp`, `azp` = client OTP, `sub` = `sub` della sessione. `aud` probabilmente assente: non si pretende. Un eventuale `id_token` si ignora.
- `sub` diverso: nessun rinnovo, conta come errore, log `warn`, risposta 403 `accesso_completo` con motivo `mfa_mancante`.
- Chiusura, sempre, anche se i controlli falliscono: `POST end_session_endpoint` con `refresh_token` e lo stesso Basic, atteso 204, timeout 3 s, un tentativo.
- **Se la chiusura fallisce** il codice resta valido e l'utente prosegue; log `warn` `otp_sessione_non_chiusa`. La sessione rimasta non serve a nessuno: nessun cookie del browser vi è legato, i token si scartano, il refresh token dura 60 s, la sessione scade per inattività.
- **Tempi:** scoperta, chiavi, token e controlli stanno in 15 s complessivi, più al massimo 3 s di chiusura: sempre sotto i 20 s del browser. Se il browser rinuncia prima, il codice risulta già usato e il cookie nuovo va perso.
- Un utente con un'azione obbligatoria in sospeso (per esempio «cambia password») riceve `invalid_grant` anche col codice giusto: dopo tre tentativi passa all'accesso completo, che la risolve.
- Riscontro sul sorgente 26.8.4 (`ValidateUsername`, `ValidateOTP`): il parametro è `otp`; codice mancante o errato, utente sconosciuto, disabilitato o in attesa danno 400 `invalid_grant`; `username` mancante dà 401 `invalid_request`. Un'esecuzione OTP non `REQUIRED` lascia passare chi non ha un OTP.
- I token non escono mai dalla funzione: né in errori, né in log, né in risposte.

### 2.7 Ruoli e attività

Finora ogni rinnovo rileggeva i ruoli da Keycloak. Col popup restano quelli dell'ultimo accesso completo, al massimo 8 ore. Scelta: **nessun meccanismo in più**.

- Utente **disabilitato** in Keycloak: il codice viene rifiutato, quindi è fuori entro 5 minuti. È il modo per togliere subito un accesso.
- Ruolo o attività cambiati: valgono dal successivo accesso completo. Per farli valere subito si disabilita l'utente e lo si riabilita dopo 8 ore, oppure si cambia `DASHBOARD_SESSION_SECRET` (tutti rientrano).
- Scartato: mettere i ruoli nel token del client OTP. Ne aumenta il potere e oggi l'unico utente è l'owner.

### 2.8 Client non configurato

`KEYCLOAK_OTP_CLIENT_ID` e `KEYCLOAK_OTP_CLIENT_SECRET` sono facoltative e stanno **entrambe nel Secret** `fatturazione-api-secrets`, scritte dallo script. Così `k8s/app.yaml` non cambia, il confronto della configurazione del rilascio non segnala differenze e nel codice non ci sono nomi fissi. Con zero o una sola variabile il servizio parte, scrive un avviso nel log e il popup propone subito **Accedi di nuovo**.

### 2.9 Scritture in attesa e uscita

- Una **scrittura** (metodo diverso da GET) rimasta in attesa **più di 15 minuti** dall'apertura del popup non riparte da sola, per prudenza sulla numerazione: il popup si chiude, la pagina resta com'è con i dati inseriti e un messaggio breve dice di ripetere l'operazione. A 15 minuti esatti riparte ancora. Letture e download ripartono sempre. I segreti delle Variabili si comportano come con **Annulla** («Non salvata: riscrivi il valore»).
- **Esci** (menu e velo «sessione finita»): `fetch` POST `/dashboard/logout` senza corpo con `X-Richiesta: portale`. La rotta controlla il csrf, non chiede la sessione, azzera i cookie, segna uscita la famiglia e risponde 200 con `{url}` di uscita di Keycloak; la pagina ci va con `location.href`. Se la richiesta fallisce la pagina lo dice e non finge l'uscita.
- A popup aperto il giro al minuto rilegge `/me` in silenzio: a sessione finita il velo diventa opaco.
- In Oggi la sessione finita apre il popup opaco; l'OTP scaduto resta la fascia con il pulsante.

## 3. Modello delle minacce

| Minaccia | Difesa | Resta |
|---|---|---|
| Cookie del portale rubato | senza OTP non si rinnova; 3 errori, 60 minuti, 8 ore; dopo il logout quella famiglia non si rinnova | fino a 5 minuti d'uso, come oggi |
| Codici provati a caso | 3 consecutivi per famiglia, 10 l'ora per `sub`, uno alla volta; blocco di Keycloak | probabilità trascurabile |
| Entrare nel portale con il solo OTP | il client ha solo il direct grant; il portale accetta solo l'ID token del code flow con `aud` del client `p-gestione`; il popup esige una sessione già valida | nessuna strada nuova (vedi sotto) |
| Rinnovare per un altro | utente dalla sessione, confronto del `sub` | nessuna |
| Segreto del client OTP rubato | serve anche il codice; il token ha solo il `sub`, dura 60 s, nessun ruolo | si può provare un codice contro il blocco di Keycloak |
| Richiesta da un altro sito | csrf, `SameSite=Lax`, JSON | nessuna |
| Codice riusato | Keycloak rifiuta il riuso | nessuna |
| Codice nei log | il corpo non si registra mai; errori senza corpo di richiesta né risposta | passa in chiaro nella RAM del servizio: accettato con #213 |
| XSS nel portale | CSP con nonce, solo nodi di testo | potrebbe leggere il codice digitato. **È il prezzo di #213**: con la pagina di Keycloak non era possibile |
| Blocco dell'utente per dispetto | servono cookie valido o password; attesa temporanea | attesa di 1-15 minuti |
| Blocco permanente | lo script si ferma se `permanentLockout` è acceso o se `maxSecondaryAuthFailures` è maggiore di 0 | [DA VERIFICARE] il valore reale |

**Cosa non chiudono i 60 minuti e i 3 errori.** Sono limiti del popup, cioè di chi ha solo il cookie del portale. Chi ha anche il cookie di Keycloak nello stesso browser può aprire a mano `/dashboard/login`: Keycloak, finché la sua sessione è viva, chiede solo l'OTP. È già così dalla #185, vale il blocco di Keycloak e non si cambia qui. `riautentica=completa` chiede la password con `prompt=login`; il callback può verificare solo che l'accesso sia di pochi istanti fa, non che la password sia stata ridata.

## 4. Brief A: codice del portale

**Obiettivo.** Realizzare le sezioni 1 e 2 e togliere tutto ciò che serve solo all'iframe. Repo `/Users/elia/offline/REPO-locali/fatturazione-core`.

**Quando.** Dopo il commit dei filtri di Fatturazione: quel lavoro tocca `src/dashboard-api.ts`, `src/ui/oggi.ts`, `src/ui/fatture.ts` e `docs/portale-convenzioni.md`. Non annullare né riscrivere modifiche altrui.

### 4.1 File

1. **`src/config.ts`** (429-455, `DashboardConfig` 177-188): `otp?: { clientId: string; clientSecret: string }`, presente solo con entrambe le variabili. Il nome del client deve rispettare `^[A-Za-z0-9._-]{1,128}$`, altrimenti vale come assente. Mai un errore all'avvio, mai in `varDash`. Avviso nel log senza valori. Aggiornare il commento di `src/config-store.ts:78`: non entrano nelle Variabili del portale.
2. **`src/otp-popup.ts`** (nuovo), funzioni senza Fastify:
   - `motivoAccessoCompleto(sessione, cfg, stato, ora)` (2.4), usata da rotta e `/me`;
   - `creaTentativiOtp({ ora })` (2.5), con `potaTesta` e `creaBloccoRifiuti` di `src/ratelimit.ts`; comprende le famiglie uscite, ricordate fino al loro `exp`;
   - `rinnovaSessione(sessione, ora)`: la copia con `auth_time` e `sid` nuovi.
3. **`src/dashboard-auth.ts`**:
   - `Sessione`: `utente?`, `origine?`. `sessioneDaClaims` li valorizza (`utente` solo se `preferred_username` è una stringa di 1-255 caratteri).
   - `verificaIdToken`: estrarre la parte comune (forma, RS256, `chiaveDi`, firma) in una funzione interna. I controlli dell'ID token restano identici.
   - `Oidc.verificaOtp({ utente, sub, codice })` (2.6): esito `'ok' | 'errato' | 'altro_utente' | 'client_rifiutato'`; guasti con `ErroreServizioLogin`.
   - `URL_RIAUTENTICAZIONE = '/dashboard/login?riautentica=completa'`. `urlLogin` con `completa` resta `prompt=login&max_age=0`.
   - Togliere `ErroreOtpNonRifatto`: un `auth_time` oltre 120 s nella riautenticazione diventa un normale `ErroreLogin` con `mfa_mancante`.
   - Togliere il tetto `scadenzaSessione`: serviva ai rinnovi con solo OTP. Dopo password e OTP la sessione dura 8 ore intere. Senza questa modifica, chi rifà l'accesso completo a 7 ore e 55 riceverebbe una sessione di 5 minuti. Via anche il parametro `scadenzaSessione` di `completaLogin`; `riautentica` resta (serve al controllo dei 120 s).
4. **`src/dashboard.ts`**:
   - `ROTTE_SENZA_OTP`: aggiungere la rotta e il perché.
   - Registrare `POST /dashboard/api/otp` con `[richiediSessione, csrf]`. `csrf` oggi è locale a `registraOperativo` (`src/dashboard-api.ts:153-159`): estrarla in `creaCsrf(urlBase)` esportata e usarla in entrambi i posti, senza cambiarne il comportamento.
   - `/dashboard/login`: ogni valore di `riautentica` vale come `completa`; via la scorciatoia «OTP ancora valido», il ripiego e l'eredità dal tentativo precedente (`primo`). In `TentativoLogin` restano `s`, `n`, `v`, `exp`, `r`, `u`, `o` (`o` = 1 se al momento di `/login` la sessione era valida); via `c`, `x`, `f`. Nuovo `scheda=1`, valido solo con `riautentica`, ricordato nel cookie firmato del tentativo al posto di `f`.
   - Callback: restano confronto del `sub` (`tentativo.u` e sessione presente), 120 s, blocchi, avviso `login_owner` solo se non è un rinnovo. Con `scheda` il successo porta a `/dashboard/accesso-fatto`.
   - `GET /dashboard/accesso-fatto`: pagina statica senza script e senza dati: «Accesso riuscito. Torna alla scheda di prima: l'operazione riprende da sola. Puoi chiudere questa.» Usa `pagina()`, resta non incorniciabile. Non afferma nulla di verificato: chi la apre a mano vede solo quel testo.
   - Logout: segna l'`origine` come uscita, letta dal cookie prima di azzerarlo.
   - CSP di `/dashboard`: `frame-src 'self'` (serve all'anteprima delle proforme).
   - Togliere: `PERCORSO_OTP_FATTO` e la rotta `/dashboard/otp-fatto`, `EsitoRiquadro`, `paginaRiquadro`, `inRiquadro` ovunque, `finestra`, `f`, il ramo `tentativo_superato`, `Sec-Fetch-Dest`, `origineAccesso`, `accesso_origine`.
   - Tenere: hook `onSend` delle cornici, `/` e `/dashboard/`.
   - `origine` e `utente` non compaiono in `/me`.
   - Log della rotta: `{evento:'otp', esito, sub, rete}`. Mai codice, `utente`, token o corpo di Keycloak.
5. **`src/ui/otp.ts`**: riscrivere, tenendo i nomi `OTP`, `otp_aperto`, `otp_chiedi`, `otp_fine`, che il resto usa. Restano: una sola promessa per più 401 insieme, `inert` sulla pagina, ritorno del fuoco, ripresa di Oggi (`POLL`), controllo del `sub`, `visibilitychange` con `/me`. Via: iframe, `postMessage`, `A.kc`, `OTP_ATTESA_MS`, «Apri nella pagina», «Riprova».
   - Invio con `chiama('POST','/otp',{codice:…},{senzaLogin:true,timeoutMs:20000})`: `senzaLogin` evita che un 401 porti via la pagina.
   - **Anche ogni `/me` del popup** (`otp_verifica` compresa, che oggi usa `{sfondo:true}`) va fatto con `{sfondo:true,senzaLogin:true}`: a sessione finita, tornare sulla scheda senza aver ancora rifatto l'accesso deve lasciare il popup aperto, non portare via la pagina né riaprire il popup dentro sé stesso.
   - 200: aggiorna `S.otpFino` da `otp.residuo_s`, poi `otp_fine(true)`.
   - 422, 429, 503 e rete: messaggio nel popup, campo svuotato e a fuoco. Dopo 422 e 429 anche un `/me` silenzioso: se l'OTP è già valido grazie a un'altra scheda, si chiude e riprende.
   - 403 `accesso_completo` e 401: vista «accesso completo».
   - Ogni altra risposta (400, 403 csrf, 413, 500): messaggio generico nel popup, che resta aperto. Mai mostrare `dettaglio`.
   - All'apertura un `/me` silenzioso: se `rinnovabile` è falso passa subito a quella vista; se l'OTP è già valido riprende.
   - Vista «accesso completo»: una frase secondo il motivo, collegamento **Accedi di nuovo** (`/dashboard/login?riautentica=completa&scheda=1`, `target="_blank"`, `rel="noopener"`) e **Annulla**. Indirizzo fisso nella pagina: `url_login` ricevuto non si usa.
   - In quella vista c'è anche il pulsante **Ho fatto l'accesso**, che ricontrolla `/me` e, se non è ancora valido, lo dice. Il ricontrollo automatico parte su `visibilitychange` **e** su `focus` della finestra: con due finestre affiancate il primo non scatta.
   - Variante «sessione finita» (punto 6): stessa vista, velo **opaco** (i dati dei clienti non restano visibili), **Esci** al posto di **Annulla**, che porta a `/dashboard/login`; Esc non fa nulla. Se il popup è già aperto sul codice, passa a questa variante.
   - Il codice sta solo nel campo: si svuota dopo ogni invio e alla chiusura.
6. **`src/ui/nucleo.ts`** (84-165, 657): un solo cambiamento di logica in `chiama` e `scaricaSicuro`: il 401 **senza** `rifai_login` (sessione finita), se `S.me` c'è già e non è passato `senzaLogin`, apre il popup nella variante «sessione finita» e, ad accesso rifatto, ripete la richiesta una volta. Vale anche con `sfondo`: è il punto in cui oggi la campanella porta via la pagina. Senza `S.me` (primo caricamento) resta il rimando a `/dashboard/login`. Con `rifai_login` nulla cambia. Aggiornare i commenti. Verificare che «riparte una volta» valga ancora per download e letture. Togliere `salvaRitorno` e `ripristinaRitorno`, la chiamata in `src/dashboard-ui.ts:78` e i loro test (`tests/impostazioni-ui.test.ts:119-161,328`; in `tests/otp-step-up.test.ts:661` si toglie solo `ripristinaRitorno()` dall'elenco): li usava solo «Apri nella pagina», e con la scheda nuova la pagina non si lascia più.
7. **`src/ui/oggi.ts:691`** e **`src/ui/proforme.ts:62-67`**: chiamano `riautentica({... url_login ...})`; togliere solo `url_login`. L'anteprima resta un iframe e non gestisce un 401: tenere il controllo su `S.otpFino` prima di aprirla.
8. **`src/ui/stile.ts:604-612`**: togliere le regole dell'iframe, aggiungere quelle del campo (testo ≥ 16 px: sotto, iOS ingrandisce la pagina; bersagli ≥ 24 px).
9. **`src/dashboard-ui.ts`**: `#otp` resta. **Documenti**: `docs/portale-convenzioni.md` (sezione del riquadro, riga 191), `docs/accessibilita.md`, prima riga di `docs/progetto-finestra-otp.md` («superato da #213»). `docs/STATO.md` e `docs/decisions.md` no: sono dell'archivista.

### 4.2 Accessibilità del popup

- `role="dialog"`, `aria-modal`, titolo collegato, fuoco iniziale nel campo, Tab che non esce (`trappolaTab`), Esc = Annulla (già in `nucleo.ts:657`).
- `<form>` con etichetta visibile «Codice OTP»; Invio conferma. Nessun invio automatico.
- Campo: `type="text"`, `inputmode="numeric"`, `autocomplete="one-time-code"`, `autocapitalize="off"`, `spellcheck="false"`. **Niente `maxlength`**: troncherebbe «123 456» incollato. Si tolgono i caratteri non numerici, poi si tengono al massimo 8 cifre.
- Errore in `role="alert"`, collegato con `aria-describedby`, `aria-invalid="true"`. Attesa in `role="status"`.
- Durante l'invio i pulsanti usano `aria-disabled` e un blocco logico, così il fuoco non si perde e non parte un doppio invio. Annulla resta attivo: se la risposta positiva arriva dopo, l'operazione **non** riparte.

### 4.3 Test richiesti

Pattern: Keycloak finto e DOM finto di `tests/finestra-otp.test.ts` (18-60 e 245-355); regole in `tests/otp-step-up.test.ts`.

**Nuovo `tests/otp-popup.test.ts`, servizio:**
- giro completo: 401, codice giusto, cookie nuovo, stessa richiesta accettata; `exp`, ruoli, attività, `sub`, `utente`, `origine` identici; `sid` e `auth_time` nuovi; `Max-Age` non oltre `exp`;
- richiesta a Keycloak: Basic del client OTP, `username` dalla sessione, `otp`, nessun `scope`, nessuna password; poi logout con il refresh token;
- campi in più nel corpo (`username`, `sub`): 400 e nessuna chiamata a Keycloak;
- 422, 422, poi 403 `troppi_errori`; il quarto invio non arriva a Keycloak; un cookie **precedente** della stessa famiglia non riapre i tentativi; un successo azzera i consecutivi; 10 errori in un'ora chiudono per `sub`;
- 60 minuti: passa a 3600 s, no a 3601. Sessione scaduta: 401 senza `rifai_login`. Più rinnovi di fila non superano le 8 ore d'origine;
- sessione senza `utente` o `origine`, con `acr` sbagliato, o già uscita: 403, nessuna chiamata;
- token con firma, `iss`, `azp`, `exp` o `sub` sbagliati: nessun cookie, sessione Keycloak chiusa comunque;
- `invalid_grant` con stato 400 **e** 401: conta. `invalid_client`: `non_configurato`, non conta. 5xx, timeout, corpo illeggibile: 503, non conta;
- logout che fallisce o va in timeout: 200 con cookie e log `otp_sessione_non_chiusa`;
- due invii contemporanei dello stesso `sub`: una sola chiamata, l'altro 429;
- logout durante l'attesa di Keycloak: 403 `uscita`, nessun `Set-Cookie` di sessione;
- Keycloak lento: risposta entro 18 s con l'orologio finto, mai oltre i 20 s del browser;
- csrf mancante, origine diversa: 403;
- a servizio bloccato e con il DB irraggiungibile la rotta risponde 200;
- nessuna risposta della rotta contiene `rifai_login` o `otp_richiesto`;
- **il client OTP non fa entrare**: nel callback un ID token valido ma con `aud`/`azp` del client OTP è rifiutato, nessun cookie;
- **niente fughe**: catturando log e risposte di tutti gli esiti non compaiono codice, `utente`, token, segreto;
- configurazione: zero, una o due variabili; con una il servizio parte e avvisa senza valori.

**Pagina:** 401 senza `rifai_login` a pagina avviata, da un'azione e dal conteggio della campanella: popup «sessione finita», nessuna navigazione, moduli intatti, ripresa una volta dopo l'accesso; lo stesso 401 senza `S.me`: rimando al login; `/me` che risponde 401 mentre il popup è aperto: resta aperto; «Esci»; ricontrollo su `focus` e dal pulsante; un solo popup per più 401; ripresa una volta sola; modulo sotto intatto e `inert`; Annulla; risposta arrivata dopo Annulla; incolla «123 456»; doppio Invio; errore con fuoco e campo svuotato; `accesso_completo` mostra il collegamento in scheda nuova; ritorno sulla scheda con OTP valido riprende; persona diversa ricarica; codice mai in `localStorage`, `sessionStorage` o nell'indirizzo; download e anteprima riprendono.

**Da aggiornare:**
- `tests/finestra-otp.test.ts`: si tolgono i casi del riquadro. Spostare in `tests/otp-popup.test.ts` indirizzo breve, ingress e cornici, poi eliminare il file. Se `guard.sh` blocca la cancellazione, svuotarlo dei casi superati e segnalarlo;
- `tests/otp-step-up.test.ts`: `ROTTE_SENZA_OTP` sono quattro; rinnovo con solo OTP su Keycloak e ripiego spariscono; restano persona diversa, 120 s, confusione tra cookie, log;
- `tests/dashboard.test.ts`: login con `?riautentica=1` (161: ora è completo, `prompt=login` e `max_age=0`), `/me` (198) e CSP (452-471): `frame-src 'self'` esatto, nessun `https:`;
- chi si aspetta il rimando al login a sessione finita (`grep -rnE "location.href|sessione scaduta" tests`): cambia solo il caso con `S.me` presente;
- `tests/accessi.test.ts:249-250`, `tests/impostazioni-variabili.test.ts:195`, `tests/proforme-ui.test.ts`, `tests/imp-variabili-ui.test.ts`, `tests/impostazioni-ui.test.ts`, `tests/impostazioni-business.test.ts:299,533` e ogni altro con il vecchio indirizzo (`grep -rn "riautentica=1" tests`).

### 4.4 Accettazione

Node 24, `caffeinate -dimsu`, Docker acceso: `npm run typecheck`, `npm run typecheck:test`, `npm test`, `npm run build`, tutti OK e con i numeri nel resoconto. Inoltre `grep -rnE "postMessage|portale-otp|otp-fatto|finestra=1|accesso_origine" src` non trova nulla.

**Non toccare:** migrazioni, numerazione, `k8s/`, `scripts/` (brief B), rotte esistenti, blocco del callback, durata di 5 minuti, schema del DB. Nessuna dipendenza nuova.

**Divieti:** mai push, `push --force`, `reset --hard`; niente commit; mai `.env` o segreti; mai contattare server; mai fuori dal repo; mai modificare o aggirare `guard.sh`.

## 5. Brief B: script Keycloak e pacchetto

**Obiettivo.** Un comando da root che crea flusso e client, mette le credenziali nel Secret, riavvia il portale, prova un codice vero e toglie il permesso di cornice. Più il pacchetto 0.2.6.

### 5.1 `scripts/vps/keycloak-otp/installa.sh` (nuovo)

Modello: `scripts/vps/keycloak-tema/installa.sh`. Copiare da lì `muori`, `kc`, `base_http`, `curl_kc`, `curl_admin`, `esc_curl`, `accedi`, `leggi_realm`, `metti_realm`, `prova_login`, trap e regole; il repo copia già così da `keycloak-aggiorna.sh`. Patch del Secret da stdin: `scripts/vps/aggiorna-chiave.sh`. Attesa e ripristino: `scripts/vps/togli-chiavi-server.sh`.

Sottocomandi: nessuno (`installa`), `verifica` (sola lettura), `ritorna`. Stato in `/root/keycloak-otp-stato` (700, file 600), con variabile per i test come `KC_TEMA_DIR`. Niente `sudo`.

**Token dell'amministratore.** Dura circa un minuto e nel mezzo si aspettano persona e riavvio. `accedi` deve tenere anche il refresh token e una funzione rinnova il token prima di ogni gruppo di chiamate; se non riesce, richiede l'accesso. Alla fine, anche su errore, chiude la sessione dell'amministratore.

**Passi di `installa`:**
1. **Controlli, nulla cambia.** Root e programmi; Keycloak e realm rispondono; la versione in funzione del portale è almeno la 0.2.6 (prima il popup non esiste); `/healthz` risponde.
2. **Accesso amministratore.** Testo esplicito: «codice OTP dell'amministratore di **master**».
3. **Lettura del realm.** Mostra `bruteForceProtected`, `permanentLockout`, `failureFactor`, `waitIncrementSeconds`, `maxFailureWaitSeconds`, `minimumQuickLoginWaitSeconds`, `quickLoginCheckMilliSeconds`, `maxDeltaTimeSeconds`, `maxSecondaryAuthFailures`, `otpPolicyType`, `otpPolicyDigits`, `otpPolicyPeriod`, `otpPolicyCodeReusable`. STOP se: protezione spenta, blocco permanente acceso, `failureFactor` minore di 4, codice riusabile, tipo diverso da `totp`, cifre fuori da 6-8, `maxSecondaryAuthFailures` maggiore di 0 (superata quella soglia Keycloak disabilita l'utente in modo permanente). Non cambia nessuno di questi valori. STOP anche se il client `p-gestione` ha il direct grant acceso.
4. **Conferma.** Riepilogo (crea, scrive 2 nomi nel Secret, portale fermo circa un minuto, nessun riavvio di Keycloak) e parola `ATTIVA`.
5. **Flusso `otp-portale`.** `POST authentication/flows` (`basic-flow`, `topLevel`, non `builtIn`); le due esecuzioni con `POST .../executions/execution` (`provider`), nell'ordine username, OTP; `PUT .../executions` per metterle `REQUIRED`. Rilegge e pretende **esattamente** due esecuzioni, in ordine, entrambe `REQUIRED`: quella OTP nasce `DISABLED`, e così basterebbe il nome utente.
6. **Client `p-gestione-otp`,** creato **spento**: riservato (`client-secret`), solo `directAccessGrantsEnabled`; standard, implicit, service account, device, CIBA, token exchange, JWT authorization grant (`oauth2.jwt.authorization.grant.enabled`) ed `external.token.enabled` spenti (un attributo assente vale spento); nessun redirect né web origin; `fullScopeAllowed` false; `consentRequired` false; scope predefinito solo `basic`, nessun opzionale; `access.token.lifespan` 60, `use.refresh.tokens` true, `client.session.max.lifespan` 60; `authenticationFlowBindingOverrides.direct_grant` = **id** del flusso. Rilegge, confronta campo per campo e solo allora accende.
7. **Prova vera, per prima** (il successo azzera i tentativi falliti di Keycloak). Chiede qui, senza mostrarli, il nome utente del portale e un codice: «codice di **p-gestione**, quello del portale, non dell'amministratore; usane uno che non hai già usato». Controlla access token (`azp` giusto, `sub` presente, nessun ruolo, nessun `id_token`) e refresh token; poi logout, atteso 204. Al massimo 2 tentativi. Se rifiutato: uscire e rientrare nel portale con password e OTP, controllare azioni obbligatorie in sospeso (es. cambio password) e codice già usato, poi rilanciare.
8. **Prova negativa, sempre obbligatoria.** Richiesta con lo stesso utente e senza `otp`. Deve dare `invalid_grant`; se dà un token, spegne subito il client e si ferma. Lascia un solo errore a carico dell'utente (soglia minima ammessa: 4). Tra una richiesta e l'altra per lo stesso utente si aspetta il massimo tra 3 s e `quickLoginCheckMilliSeconds` + 1 s. Nessun `ESITO: OK` senza le due prove.
9. **Secret.** Salva i soli nomi già presenti, poi patch `merge` da stdin di `KEYCLOAK_OTP_CLIENT_ID` e `KEYCLOAK_OTP_CLIENT_SECRET`. Il segreto si legge dall'API di Keycloak in una variabile della shell.
10. **Riavvio del portale**, attesa di rollout e `/healthz`. Se `/readyz` dice numerazione ferma lo segnala senza fallire: il popup funziona lo stesso.
11. **Prova dal pod:** `kubectl exec ... node -e` che usa le due variabili per una richiesta **senza username** e stampa solo il codice d'errore. Atteso `invalid_request` (il client è stato accettato, manca l'utente). Qualunque altro esito, `invalid_client` o rete compresi: STOP. Così si prova segreto e percorso senza toccare i tentativi di nessuno.
12. **Cornice, per ultima.** Salva le intestazioni attuali in `intestazioni-prima.json` (mai sovrascritto), poi nel solo `p-gestione` rimette `contentSecurityPolicy` e `xFrameOptions` di prima: da `/root/keycloak-tema-stato/realm-prima.json` se c'è e non nomina il portale, altrimenti i predefiniti di Keycloak (`frame-src 'self'; frame-ancestors 'self'; object-src 'none';` e `SAMEORIGIN`). Le altre intestazioni restano. Ricontrolla con `prova_login`: nessun accesso rotto in più, altri realm identici. Se fallisce, le rimette solo se la modifica c'è stata davvero; altrimenti scrive che non sono state toccate.
13. `ESITO: OK` e il comando di ritorno.

**Se qualcosa fallisce.** Fino al passo 8 si toglie solo ciò che **questa** esecuzione ha creato. Dopo il 9 si rimettono i due nomi com'erano prima e si riavvia. Un errore al passo 12 non annulla il popup, che funziona già: `ESITO: PARZIALE`. Durante il ripristino INT e TERM si ignorano.

**Ripetibile.** Client e flusso già conformi: si riusano, il segreto non si rigenera. Se il Secret ha già i valori giusti (confronto in memoria, mai a schermo) niente riavvio. Client o flusso esistenti ma **diversi**: si elencano i campi e ci si ferma, senza correggere.

**`ritorna`** (parola `RITORNA`): toglie i due nomi dal Secret, riavvia (anche se i nomi sono già assenti ma il pod in esecuzione non risponde `variabili_assenti`), elimina client e poi flusso, rimette le intestazioni di `intestazioni-prima.json`. Il tema non si tocca.

Installa, `ritorna` e `togli-chiavi-server.sh` usano lo stesso blocco degli script del rilascio (`/root/fatturazione/stato/blocco`): una operazione alla volta. Se cade la connessione: rientrare e lanciare `installa.sh verifica`.

**Regole di segretezza.** Codici, password, token, segreto e nome utente mai negli argomenti dei comandi, a schermo o su file: `curl -K -` e `--patch-file /dev/stdin`. Le risposte che contengono il segreto del client restano in variabili. `set +x`.

### 5.2 `scripts/vps/keycloak-tema/`

- `configura_realm` (199) e il controllo finale (302-308): non scrivono né pretendono più `frame-ancestors`; le intestazioni restano come si trovano. Via `origine_portale` e `ORIGINE`. Aggiornare intestazione e messaggi, senza numeri di versione.
- `ritorna` resta com'è e toglie il tema: **non serve per il popup**.
- Tema: via `fuoco.js`, la riga `scripts=`, la voce in `FILE` e le regole `html.in-riquadro` di `portale.css`; restano aspetto, testi, carattere.
- Sul server la copia installata tiene `fuoco.js`, che fuori da una cornice non fa nulla. **Non rilanciare il tema apposta**: cambierebbe l'impronta e riavvierebbe Keycloak per tutti.

### 5.3 Pacchetto 0.2.6

- `scripts/rilascio/mac.sh:74-76`: aggiungere `scripts/vps/keycloak-otp`. Nessun nome di file deve contenere `token`, `secret`, `credential` (ferma il push).
- Versione 0.2.6 in `package.json`, `package-lock.json`, `k8s/app.yaml` (immagine e intestazione), commenti degli script e test (`grep -rl "0\.2\.5" scripts k8s tests docs/deploy.manifest.md`). Il finto cluster di `tests/pacchetto-rilascio.test.ts` parte dalla 0.2.5. Non sostituire alla cieca: alcuni punti citano la 0.2.5 come storia.
- `scripts/rilascio/vps/rilascio.sh`: nessuna migrazione nuova. La 013 è un `GRANT` ripetibile, già applicato: può restare, ma riepilogo e testi non devono chiederne l'approvazione. Nell'esito finale aggiungere il comando del popup come primo passo dopo il rilascio.
- `scripts/rilascio/vps/ritorno.sh`: oggi pretende `CLICKUP_TOKEN` nel Secret o in una copia, qualunque sia la versione di arrivo. Serve solo sotto la 0.2.5: condizionarlo con `minore "$v" 0.2.5`. Altrimenti, cancellate le copie delle chiavi, il ritorno alla 0.2.5 sarebbe rifiutato senza motivo.
- `k8s/secret-api.example.yaml`: i due nomi, vuoti e «facoltativi, li scrive keycloak-otp/installa.sh».
- `docs/deploy.manifest.md`: ordine della sezione 6. `docs/keycloak-mfa.md`: riscrivere il passo 15 e la prova del rinnovo OTP al passo 12 (riga 352).

### 5.4 Test richiesti

Pattern: `tests/keycloak-tema.test.ts` (k3s, curl e id finti, guasti con `ROTTO`). Nuovo `tests/keycloak-otp.test.ts`:
- esecuzione pulita: flusso con due `REQUIRED` in ordine, client conforme, override con l'**id**, client acceso dopo i controlli, due nomi nel Secret, cornice tolta per ultima;
- esecuzione OTP che resta `DISABLED`, override mancante, prova negativa che dà un token: client spento o tolto, Secret e cornice intatti;
- **segretezza:** password, codici, token, segreto e nome utente mai in uscita, in `argv` o nei file di stato;
- rilancio: niente doppioni, nessun riavvio, stato di prima non sovrascritto; client diverso: STOP;
- blocco spento, permanente o soglia bassa: STOP; STOP anche con `maxSecondaryAuthFailures` maggiore di 0;
- codice sbagliato due volte: si ferma e toglie ciò che ha creato; token amministratore scaduto a metà: rinnovo;
- portale che non riparte, prova dal pod con `invalid_client`, interruzione: Secret di prima e riavvio;
- numerazione ferma: esito OK con avviso; portale 0.2.5: STOP prima di toccare qualcosa;
- `ritorna` e `verifica`; nessuna scrittura su altri realm; niente `sudo`; da utente normale si ferma.

Aggiornare `tests/keycloak-tema.test.ts` (intestazioni invariate dopo `installa`, via il test di `fuoco.js`), `tests/pacchetto-rilascio.test.ts` (elenco script, nomi vietati, contenuto, ritorno alla 0.2.5 senza `CLICKUP_TOKEN` accettato), `tests/script-rilascio.test.ts` (versione, guida, ordine).

**Accettazione, divieti:** come 4.4, più `bash -n` su ogni script toccato. **Non toccare:** `src/`, `migrations/`, flusso browser e flusso direct grant del realm, altri realm, il client `p-gestione`, `keycloak-aggiorna.sh`, `k8s/networkpolicy.yaml`.

## 6. Ordine di rilascio

**Prima il codice, poi il comando di Keycloak.**

1. Push e `mac.sh 0.2.6` dal Mac.
2. `rilascio.sh` sul VPS, da root. Il popup c'è ma non è attivo: ogni 5 minuti chiede l'accesso completo in una scheda nuova. L'OTP resta obbligatorio.
3. Subito dopo, da root: `bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh`.

L'ordine inverso toglierebbe la cornice alla 0.2.5 ancora in funzione e, se il rilascio non riuscisse, la lascerebbe senza riquadro. Se il passo 3 fallisce si resta come al passo 2: più scomodo, non meno sicuro.

**Ritorno alla 0.2.5:** `bash /root/fatturazione/0.2.6/ritorno.sh`. La 0.2.5 ignora le due variabili. Il suo riquadro resta vuoto, ma «Apri nella pagina» funziona e chiede solo l'OTP. Per riavere anche il riquadro: **prima** `keycloak-otp/installa.sh ritorna`, poi `ritorno.sh`.

**Attenzione alle chiavi:** `togli-chiavi-server.sh ripristina` rimette il Secret intero. Se la copia è precedente al passo 3, il popup torna «non configurato»: si rilancia il comando del passo 3.

## 7. Prove a mano per Elia

1. Durante lo script tieni a mano **due** codici diversi: amministratore di `master` e utente del portale. Per il secondo aspetta un codice nuovo.
2. Prima volta dopo il rilascio: accesso completo (le sessioni vecchie non hanno il nome utente).
3. Apri una modifica, scrivi qualcosa, aspetta più di 5 minuti e salva: popup, codice, il salvataggio riprende e il testo c'è ancora.
4. Un codice sbagliato: messaggio e tentativi rimasti. Poi quello giusto.
5. Tre sbagliati, a distanza di qualche secondo: «Accedi di nuovo», scheda nuova, password e OTP, torni alla prima scheda e l'operazione riprende. Keycloak può chiedere di aspettare un minuto.
6. Annulla: non viene eseguito nulla.
7. Dopo 5 minuti: anteprima di una proforma ed esportazione CSV.
8. Due schede: codice in una, l'altra si sblocca da sola.
9. Dal telefono: tastiera numerica, incolla, nessuno zoom.
10. Dopo oltre un'ora senza usare il portale: accesso completo. Provalo una volta con un modulo compilato a metà, anche dal telefono: al ritorno il testo deve esserci ancora.
11. Console Keycloak, `p-gestione` > Sessions: nessuna sessione di `p-gestione-otp` rimasta aperta.

## 8. [DA VERIFICARE]

- Tutto il giro su Keycloak vero: è stato letto solo il sorgente 26.8.4. Lo provano i passi 7, 8 e 11 dello script.
- Valori reali del blocco tentativi e di `maxSecondaryAuthFailures`; se un errore nel popup alimenta quel conteggio.
- Se la richiesta senza `otp` conta come errore per l'utente (il codice giusto successivo dovrebbe azzerare).
- Che la scheda di partenza resti viva su iPhone e Android durante l'accesso completo.
- Effetto di `client.session.max.lifespan` = 60 e nomi esatti degli attributi device, CIBA e token exchange: lo script li rilegge dopo la creazione e si ferma se non risultano.
- Che `defaultClientScopes: ["basic"]` alla creazione sia rispettato; altrimenti si correggono gli scope a client ancora spento.
- Presenza di `preferred_username` nell'ID token (scope `profile`): se manca, il popup chiede sempre l'accesso completo.
- `X-Forwarded-For` di Traefik per il limite per IP.
- Suggerimento del codice da gestori di password e iOS; popup con lettore di schermo.

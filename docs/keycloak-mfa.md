# Keycloak: il realm `p-gestione` del portale, con MFA obbligatoria (guida passo passo)

Per chi: Elia. Si fa a mano nella console di Keycloak. Applica le decisioni #54.5 (solo Keycloak, MFA obbligatoria), #76, #112, #118, #119, #156, #168 e #174.

Un "realm" è uno spazio separato dentro Keycloak, con i suoi utenti e le sue regole. Il portale di fatturazione ne ha uno tutto suo, `p-gestione`. L'indirizzo che il servizio userà è:

```
https://auth.gazzolaelia.it/realms/p-gestione
```

Anche il client del portale (l'applicazione registrata dentro il realm) si chiama `p-gestione`. Stesso nome, ma sono due cose create in due punti diversi della console: il realm al passo 1 (selettore in alto a sinistra), il client al passo 6 (voce **Clients**, dentro il realm).

Il realm `arch` è di un altro progetto: **questa guida non ci cambia nulla**. L'unica modifica prevista lì è il permesso `kc-admin-api` del passo E del documento VPS (#179).

Convenzioni:
- I nomi in **grassetto** sono le voci della console, in inglese. Se la tua versione ha un'etichetta un po' diversa, scegli la più simile e segnalalo.
- `[DA VERIFICARE]` = non l'ho potuto provare sul tuo Keycloak né confermare sulla documentazione mentre scrivevo.
- Nessun valore segreto va incollato in chat, nel repo, nei documenti o nei comandi.
- Ogni passo nel browser si fa sul Mac, nella console di amministrazione. In testa al passo trovi cosa fa, perché, il rischio e cosa devi vedere.

## Ordine

1. Prima: passo E (Keycloak 26.8.x) di `docs/sicurezza/vps-2026-12-19.md`. Il passo C (console admin chiusa da internet) è già fatto (2026-12-22). `p-gestione` si può creare anche se la `verifica` del passo E4 è ancora aperta (non hai ancora scritto `PROVATO`). In quel caso:
   - `pulisci` (E6) resta bloccato finché non scrivi `PROVATO`;
   - `ritorna` (E5) **toglie `p-gestione` dal Keycloak in uso**: rimette il database di prima dell'aggiornamento. Quello aggiornato viene rinominato e sparisce davvero solo con `pulisci`. Lo script avvisa per nome prima di chiedere la conferma;
   - prima di rilanciare `verifica` o di lanciare `ritorna` va ricopiato lo script sul VPS: quello vecchio in `verifica` segnala il realm nuovo come `PROBLEMA`, e in `ritorna` non avvisa dei realm nuovi (Dove: Mac, con WireGuard acceso):

     ```bash
     cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/keycloak-aggiorna.sh vps-se:keycloak-aggiorna.sh
     ```
2. Passi 0-10 di questa guida: si possono fare subito, prima del rilascio 0.2.0.
3. Passi 12.1 e 12.1b: prove di Keycloak da solo, prima del rilascio.
4. Passo 12.2: pulizia delle prove, subito dopo, prima del rilascio.
5. Rilascio 0.2.0.
6. Passo 12.3: prove sul portale.

Dopo ogni passo fermati, controlla "cosa devi vedere" e solo poi vai avanti.

## 0. Entrare nella console di amministrazione

- Cosa fa: apre la console passando dalla VPN. Servono due cose insieme: **WireGuard acceso** e la riga `10.10.0.1 auth.gazzolaelia.it` nel file `hosts` del Mac. Perché: da internet la console e il realm `master` sono chiusi (#174); senza la riga il browser passa da internet e riceve 403. Rischio: nessuna modifica a Keycloak; la riga si toglie alla fine.

Accendi WireGuard sul Mac. Poi (Dove: Mac; chiede la password del Mac). `10.10.0.1` è l'indirizzo del VPS nella VPN.

```bash
cd /Users/elia/offline/REPO-locali/fatturazione-core && echo '10.10.0.1 auth.gazzolaelia.it' | sudo tee -a /etc/hosts
```

Apri `https://auth.gazzolaelia.it/admin/master/console/` ed entra con il tuo utente amministratore. Cosa devi vedere: la console. Lasciala **aperta per tutto il lavoro**; le prove di accesso si fanno in una finestra privata separata.

La riga va tolta solo a fine lavoro, **non adesso**: il comando è al passo 14, in fondo alla guida.

Se la console non si apre pur con WireGuard acceso, ripiego con un tunnel temporaneo. Anche questo richiede WireGuard, perché `ssh vps-se` passa dalla VPN. (Dove: Mac; resta in esecuzione finché lo chiudi con Ctrl+C; chiede la password di `sudo` del VPS):

```bash
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t -L 18080:127.0.0.1:18080 vps-se "sudo k3s kubectl -n platform port-forward --address 127.0.0.1 svc/keycloak 18080:8080"
```

Poi apri `http://127.0.0.1:18080/admin/`. [DA VERIFICARE] Keycloak potrebbe rimandarti all'indirizzo pubblico: in quel caso il tunnel non serve e si torna alla riga nel file `hosts` (o si annulla temporaneamente il blocco: passo C del documento VPS).

## 1. Creare il realm `p-gestione`

- Cosa fa: crea lo spazio del portale. Perché: isola il portale dagli altri progetti (#168). Rischio: basso, è uno spazio nuovo e vuoto. L'unico errore serio è lavorare nel realm sbagliato: controlla sempre il nome in alto a sinistra.

Qui si crea il **realm**. Il client, che ha lo stesso nome, si crea dopo, al passo 6.

1. Selettore del realm (in alto a sinistra) > **Create realm** (in alcune versioni: **Manage realms** > **Create realm**).
2. **Realm name**: `p-gestione` (tutto minuscolo, non si cambia più: fa parte dell'indirizzo). **Enabled** acceso. **Create**.
3. **Realm settings** > **Login**: **User registration** SPENTO, **Forgot password** SPENTO, **Remember me** SPENTO. Se compare un pulsante per salvare, premilo.
4. **Realm settings** > **User profile**: apri `email` e metti **Required field** SPENTO, **Save**; poi fai lo stesso con `lastName`. Serve perché di ogni persona teniamo solo il nome di battesimo (#76).
5. Sempre in **User profile** > **Create attribute**: **Attribute [Name]** `business`, **Multivalued** acceso, **Required field** spento, in **Permission** lascia modificare e vedere **solo Admin** (la casella **User** resta spenta). **Create**. Importante: se l'utente potesse modificarlo, potrebbe darsi da solo altre attività.

Cosa devi vedere: in alto a sinistra `p-gestione`. Poi il controllo dal Mac. Con la riga del passo 0 nel file `hosts` funziona **solo con WireGuard acceso** (senza la riga funziona anche senza VPN, perché le pagine di login sono pubbliche); la riga va tolta a fine lavoro (passo 14).

```bash
cd /Users/elia/offline/REPO-locali/fatturazione-core && curl -s https://auth.gazzolaelia.it/realms/p-gestione/.well-known/openid-configuration | head -c 120; echo
```

Atteso: un testo che inizia con `{"issuer":"https://auth.gazzolaelia.it/realms/p-gestione"`.

Tutti i passi che seguono si fanno **nel realm `p-gestione`**.

## 2. Blocco dei tentativi di accesso

- Cosa fa: dopo più password sbagliate l'utente deve aspettare. Perché: ferma chi prova password a caso (#54.5). Rischio: se sbagli tu, aspetti qualche minuto.

**Realm settings** > **Security defenses** > **Brute force detection**:

1. **Brute force mode** (o interruttore **Enabled**): **Lockout temporarily**. Mai il blocco permanente.
2. **Max login failures** `5`; **Wait increment** `1 Minutes`; **Max wait** `15 Minutes`; **Failure reset time** `12 Hours`. Il resto resta com'è.
3. **Save**.

## 3. Codice OTP e passkey

- Cosa fa: obbliga ogni utente nuovo a configurare il secondo fattore (app di autenticazione; in più, se vuoi, una passkey o chiave di sicurezza). Perché: MFA obbligatoria (#54.5). Rischio: perdere il telefono senza un secondo metodo; per questo al passo 9 ne registri due.

1. **Authentication** > **Required actions**: **Configure OTP** acceso e anche **Set as default action** acceso. **Webauthn Register** acceso, NON come default.
2. **Authentication** > **Policies** > **OTP Policy**: **OTP type** `Time based`, **OTP hash algorithm** `SHA1`, **Number of digits** `6`, **OTP token period** `30`. **Save**.
3. **Authentication** > **Policies** > **Webauthn Policy**: **User verification requirement** `required`. **Save**.

## 4. Il percorso di accesso `browser-mfa` (con lo step-up a 5 minuti)

- Cosa fa: definisce cosa chiede Keycloak quando si entra. Livello 1 = password (vale 8 ore). Livello 2 = codice OTP o passkey (vale 5 minuti). Perché: #112 e #119 (OTP rinfrescato ogni 5 minuti). Rischio: un percorso sbagliato blocca il login di `p-gestione` (non quello della tua console admin, che sta in `master`, né quello di `arch`).

1. **Authentication** > **Flows** > sulla riga **browser**, i tre puntini > **Duplicate** > nome `browser-mfa`.
2. Apri `browser-mfa` e arriva a questa struttura, cancellando le voci copiate che non servono:

```
Cookie                                      Alternative
Identity Provider Redirector                Disabled
(Kerberos)                                  Disabled
Accesso con livelli                         Alternative   (sotto-flusso generico)
   Livello 1 (password)                     Conditional   (sotto-flusso)
      Condition - Level of Authentication   Required      (livello 1, Max age 28800)
      Username Password Form                Required
   Livello 2 (secondo fattore)              Conditional   (sotto-flusso)
      Condition - Level of Authentication   Required      (livello 2, Max age 300)
      Secondo fattore                       Required      (sotto-flusso generico)
         OTP Form                           Alternative
         WebAuthn Authenticator             Alternative
```

[DA VERIFICARE]: con **OTP Form** e **WebAuthn Authenticator** entrambi `Alternative`, un utente che non ha ancora un OTP potrebbe non ricevere il QR code ed essere rifiutato. Se succede alla prova 12.1 (punto 3), ripiego (**chiedimi prima**: la passkey è prevista dalla decisione #58 D13): nel sotto-flusso **Secondo fattore** metti **OTP Form** `Required` e **WebAuthn Authenticator** `Disabled` (si rinuncia alla passkey, resta il codice), **poi ripeti la prova**.

3. Si costruisce con **Add sub-flow** (per i sotto-flussi, tipo **Generic**), **Add condition** e **Add step**; la colonna di destra si sceglie dal menu **Requirement** di ogni riga.
4. Ingranaggio della condizione del livello 1: **Alias** `livello-1`, **Level of Authentication** `1`, **Max age** `28800`. **Save**.
5. Ingranaggio della condizione del livello 2: **Alias** `livello-2`, **Level of Authentication** `2`, **Max age** `300`. **Save**.
6. Ingranaggio di **OTP Form**: **Alias** `otp-mfa`, **Authentication Reference** `otp`, e se c'è **Authentication Reference Max Age** `28800`. **Save**.
7. Ingranaggio di **WebAuthn Authenticator**: **Alias** `webauthn-mfa`, **Authentication Reference** `hwk`, stessa durata. **Save**. Se il campo "Authentication Reference" non c'è, fermati e segnalalo.
8. In alto, **Action** > **Bind flow** > **Browser flow** > **Save**. Si può fare perché il realm è tutto del portale: così nessun client resta senza secondo fattore per dimenticanza.

Cosa devi vedere: nell'elenco dei flussi, `browser-mfa` indicato come usato dal **Browser flow**.

## 5. Ruoli

- Cosa fa: crea i tre profili del portale. Perché: il servizio decide cosa puoi vedere in base a questi nomi, scritti esattamente così. Rischio: nessuno.

**Realm roles** > **Create role**, tre volte: `owner`, `amministrazione`, `assistenza`.

Poi rendili visibili al portale: **Client scopes** > **roles** > **Mappers** > **realm roles** > **Add to ID token** acceso > **Save**. Senza questo il portale risponde che non hai nessun ruolo.

## 6. Il client del portale `p-gestione`

- Cosa fa: registra il portale in Keycloak ("client" = l'applicazione che chiede il login). Il client ha lo stesso nome del realm, `p-gestione` (#181). Perché: solo il portale, con il suo segreto, può completare il login. Rischio: un indirizzo di ritorno sbagliato fa fallire il login; uno troppo largo (con `*`) lo renderebbe attaccabile.

### 6.1 Creazione

Qui si crea il **client**, non il realm: controlla che in alto a sinistra ci sia già il realm `p-gestione` (passo 1), poi nel menu **Clients** > **Create client**:

1. **Client type** `OpenID Connect`, **Client ID** `p-gestione`, **Next**.
2. **Client authentication** ON. **Authorization** OFF. In **Authentication flow**: SOLO **Standard flow** ON. **Implicit flow**, **Direct access grants** e **Service accounts roles** OFF. Se c'è la scelta PKCE, `S256`. **Next**.
3. **Valid redirect URIs**, esattamente: `https://gestione.gazzolaelia.it/dashboard/callback`
4. **Valid post logout redirect URIs**, esattamente: `https://gestione.gazzolaelia.it/dashboard/login`
5. **Web origins**: vuoto. **Save**.

### 6.2 PKCE e livello richiesto

Scheda **Advanced**:

1. **Proof Key for Code Exchange Code Challenge Method**: `S256`.
2. **ACR to LoA Mapping**: chiave `mfa`, valore `2`.
3. **Default ACR Values**: `mfa`. **Minimum ACR value**: `mfa` (se il campo c'è).
4. **Save** (il pulsante della sezione).

### 6.3 Cosa scrive Keycloak nel "tesserino" di accesso (ID token)

Scheda **Client scopes**:

1. Tra gli ambiti **Default** devono esserci `acr`, `basic`, `profile`, `email`, `roles`. Se ne manca uno: **Add client scope** > selezionalo > **Add** > **Default**.
2. Clic su `p-gestione-dedicated` > **Add mapper** > **By configuration** > **Authentication Method Reference (AMR)**: **Name** `amr`, **Add to ID token** acceso. **Save**.
3. Di nuovo **Add mapper** > **By configuration** > **User Attribute**: **Name** `business`, **User Attribute** `business`, **Token Claim Name** `business`, **Claim JSON Type** `String`, **Add to ID token** acceso, **Multivalued** acceso. **Save**.

Scheda **Credentials**: qui c'è il **Client secret**. Per ora non copiarlo da nessuna parte: si inserisce al rilascio, con un comando che non lo mostra, come `KEYCLOAK_CLIENT_SECRET`.

### 6.4 Chiudere le porte secondarie

1. **Clients** > `admin-cli` > **Settings** > **Direct access grants** OFF > **Save** (è un client creato da solo in ogni realm, che accetta la password senza browser).
2. **Clients** > `account-console` (la pagina dove l'utente gestisce password e OTP) > **Advanced**: **ACR to LoA Mapping** `mfa` = `2`, **Default ACR Values** `mfa`, **Minimum ACR value** `mfa` > **Save**. Senza, potrebbe bastare la sola password per cambiare l'OTP. Se la prova 12.1 punto 5 fallisce, spegni il client (**Settings** > **Enabled** OFF): l'OTP lo gestisci tu dalla console.

## 7. Durate delle sessioni

- Cosa fa: decide quanto dura un accesso. Perché: se qualcuno ruba una sessione, scade presto. Rischio: dopo 60 minuti senza attività si rientra.

1. **Realm settings** > **Sessions**: **SSO Session Idle** `60 Minutes`, **SSO Session Max** `8 Hours`. **Save**.
2. **Realm settings** > **Tokens**: **Access Token Lifespan** `5 Minutes`; **Revoke Refresh Token** acceso; **Refresh Token Max Reuse** `0` (ogni refresh token si usa una volta sola). **Save**.

## 8. Registro degli accessi, 30 giorni

- Cosa fa: Keycloak annota chi entra e chi cambia le impostazioni. Perché: #156 (il servizio li esporterà ogni ora su B2). Rischio: nessuno; dopo 30 giorni si cancellano da Keycloak.

**Realm settings** > **Events**:

1. **User events settings**: **Save events** ON, **Expiration** `30 Days`. **Save**. In **Saved types** lascia tutti i tipi già elencati (devono esserci login, errori di login, logout e le modifiche di OTP e credenziali).
2. **Admin events settings**: **Save events** ON, **Include representation** OFF (la "representation" contiene i dati degli utenti), **Expiration** `30 Days` se il campo c'è. **Save**. [DA VERIFICARE]: se il campo per gli eventi admin non c'è, segnalalo, perché resterebbero senza scadenza.
3. In **Event listeners** lascia `jboss-logging`.

## 9. Il tuo utente owner

- Cosa fa: crea il tuo accesso al portale. Perché: nome utente non identificativo e solo il nome di battesimo (#76). Rischio: se perdi l'unico secondo fattore, lo azzeri dalla console admin (utente > **Credentials**).

1. **Users** > **Add user** (o **Create new user**): **Username** `c01`, **First name** solo il nome di battesimo. **Email** e **Last name** vuoti. **Required user actions**: `Configure OTP`. **Create**.
2. **Credentials** > **Set password**: una password lunga, generata dal tuo gestore di password; **Temporary** OFF. La digiti solo nel browser.
3. **Role mapping** > **Assign role** > ruolo `owner`.
4. L'owner non ha bisogno dell'attributo `business`: vede tutto.
5. Configura subito il codice OTP di `c01`: in una finestra privata di un browser diverso da quello della console apri `https://auth.gazzolaelia.it/realms/p-gestione/account/`, entra come `c01` e inquadra il QR con l'app di autenticazione; poi **chiudi la finestra privata**. Se vieni rifiutato senza vedere il QR, applica il ripiego scritto al passo 4 e riprova. Dopo, se vuoi un secondo metodo: utente > **Details** > **Required user actions** > `Webauthn Register`.

Per i collaboratori, in futuro: `c02`, `c03`, ...; ruolo `amministrazione` o `assistenza`; nella scheda **Details** (o **Attributes**) il campo `business` con **il numero dello spazio ClickUp** di ogni attività, non il nome (#73): visual `90158195857`, reti `901510121735`, heyciar `1201170000006998`. Senza attività il loro accesso è rifiutato.

## 10. Il client di sola lettura `gestione-lettura`

- Cosa fa: permette al servizio di leggere gli eventi di Keycloak per copiarli su B2, senza poter modificare nulla. Perché: #156. Rischio: il suo segreto dà accesso in lettura al registro degli accessi, quindi resta segreto.

1. **Clients** > **Create client**: **Client ID** `gestione-lettura`, **Next**. **Client authentication** ON; **Standard flow**, **Implicit flow** e **Direct access grants** OFF; SOLO **Service accounts roles** ON. **Next**, nessun indirizzo, **Save**.
2. Scheda **Service accounts roles** > **Assign role** > filtro **Filter by clients** > `realm-management` > seleziona SOLO `view-events` > **Assign**. Niente `view-users`, `query-users`, `manage-*` o `realm-admin`. Se li avevi già assegnati, toglili (**Unassign**).
3. Scheda **Client scopes**: tra i **Default** deve esserci `kc-admin-api`; se manca, **Add client scope** > `kc-admin-api` > **Add** > **Default**. Perché: le letture passano dalle API di amministrazione e con la 26.8.x, senza questo permesso, `gestione-lettura` riceve un rifiuto (401). [DA VERIFICARE] che lo scope compaia nel realm nuovo.
4. Il **Client secret** (scheda **Credentials**) si inserirà dal portale, in **Impostazioni > Variabili**, quando l'export sarà installato. NON va nel Secret di Kubernetes. Fino ad allora lascialo dov'è. Nel portale il campo è `KEYCLOAK_EVENTI_SECRET`, gruppo **Archivio su B2** (`docs/export-b2.md` passo 3).

Le letture degli eventi useranno l'indirizzo interno di Keycloak nel cluster, non quello pubblico, perché `/admin` è chiuso da internet (#174). La regola che lo permette (verso `app: keycloak`, porta 8080) è già in `k8s/networkpolicy.yaml` e si applica al rilascio; [DA VERIFICARE] resta da provare sul VPS.

## 11. Variabili del servizio

Non sono segrete. Le prepara chi scrive il rilascio nella configurazione del cluster (`k8s/app.yaml`); tu non devi fare nulla adesso.

| Variabile | Valore |
| --- | --- |
| `KEYCLOAK_ISSUER` | `https://auth.gazzolaelia.it/realms/p-gestione` |
| `KEYCLOAK_CLIENT_ID` | `p-gestione` |
| `KEYCLOAK_ACR_RICHIESTO` | `mfa` |
| `KEYCLOAK_AMR_AMMESSI` | `otp,hwk` |
| `DASHBOARD_URL_BASE` | `https://gestione.gazzolaelia.it` |

`KEYCLOAK_CLAIM_BUSINESS` resta `business`. `KEYCLOAK_CLIENT_SECRET` e `DASHBOARD_SESSION_SECRET` sono segreti e vanno nel Secret. Per accendere il portale il servizio vuole tutte e cinque queste variabili insieme: `KEYCLOAK_ISSUER`, `KEYCLOAK_CLIENT_ID`, `DASHBOARD_URL_BASE` (in tabella) e i due segreti `KEYCLOAK_CLIENT_SECRET`, `DASHBOARD_SESSION_SECRET`. Con nessuna delle cinque il portale resta spento; con solo una parte il servizio non parte (`src/config.ts`). Un valore vuoto di ACR o AMR non spegne il controllo: ferma il servizio.

Il servizio accetta un login solo se l'ID token ha `acr = mfa`, se `amr` contiene `otp` o `hwk` e se l'accesso (`auth_time`) non ha più di 8 ore.

## 12. Prove

### 12.0 Utente e client temporanei (in `p-gestione`)

Mai con l'utente owner e mai modificando il client del portale.

1. **Users** > **Add user**: **Username** `prova-mfa`, **First name** `Prova`. **Create**. **Credentials** > **Set password**: casuale, **Temporary** OFF; salvala nel tuo gestore di password, serve ancora per la 12.3. Ruolo `assistenza` e `business` = `90158195857` (servono solo per la prova sul portale).
2. **Clients** > **Create client**: **Client ID** `prova-acr`; **Client authentication** OFF; solo **Standard flow**; **Valid redirect URIs** `http://127.0.0.1:9999/cb`. **Save**. Poi in **Advanced**: PKCE `S256`, **ACR to LoA Mapping** `mfa` = `2`, **Default ACR Values** `mfa`. In **Client scopes** > `prova-acr-dedicated` aggiungi il mapper AMR (passo 6.3, punto 2).

### 12.1 Solo Keycloak (prima del rilascio)

- Cosa fa: controlla blocco, secondo fattore e contenuto del tesserino. Rischio: nessuno sul portale; `prova-mfa` resta bloccato per un paio di minuti.

1. Genera l'indirizzo di prova (Dove: Mac; tieni aperto questo Terminale):

```bash
cd /Users/elia/offline/REPO-locali/fatturazione-core && V=$(openssl rand -hex 32) && C=$(printf %s "$V" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=') && U="https://auth.gazzolaelia.it/realms/p-gestione/protocol/openid-connect/auth?client_id=prova-acr&response_type=code&scope=openid&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb&acr_values=mfa&code_challenge=$C&code_challenge_method=S256&state=prova&nonce=prova" && echo "$U"
```

2. Apri l'indirizzo in una finestra privata. Scrivi `prova-mfa` con una password SBAGLIATA 5 volte, poi quella giusta: deve rifiutare ancora. Il messaggio può restare generico ("Invalid username or password"). Aspetta 2 minuti.
3. Entra con la password giusta. Atteso: ti chiede di configurare l'autenticatore (QR code). Completa. [DA VERIFICARE]: se invece vieni rifiutato senza vedere il QR, applica il ripiego scritto al passo 4 e ripeti. Alla fine il browser va su `127.0.0.1:9999` e dice "connessione rifiutata": è normale. Copia dalla barra degli indirizzi il valore dopo `code=`, fino al primo `&` se c'è. Vale circa un minuto, una volta sola.
4. Nello stesso Terminale (Dove: Mac). Incolla il valore quando richiesto; vengono stampati solo `acr`, `amr` e `auth_time`, mai il token:

```bash
cd /Users/elia/offline/REPO-locali/fatturazione-core && printf 'Incolla il valore di code: ' && read -r CODE && printf 'grant_type=authorization_code&client_id=prova-acr&code=%s&redirect_uri=http%%3A%%2F%%2F127.0.0.1%%3A9999%%2Fcb&code_verifier=%s' "$CODE" "$V" | curl -s -X POST https://auth.gazzolaelia.it/realms/p-gestione/protocol/openid-connect/token --data @- | python3 -I -c 'import sys,json,base64
d=json.load(sys.stdin)
t=d.get("id_token")
if not t:
    print("nessun token:", d.get("error_description") or d.get("error"))
else:
    p=t.split(".")[1]; p+="="*(-len(p)%4)
    c=json.loads(base64.urlsafe_b64decode(p))
    print({k:c.get(k) for k in ("acr","amr","auth_time")})'
```

   Atteso: `acr` = `mfa`, `amr` che contiene `otp`, `auth_time` un numero. Se non è così, fermati e incollami la riga stampata.
5. In un browser **diverso** da quello usato al punto 2 (le finestre private dello stesso browser condividono i cookie: rientreresti senza che ti chieda nulla) apri `https://auth.gazzolaelia.it/realms/p-gestione/account/` ed entra come `prova-mfa`. Atteso: chiede anche l'OTP.
6. In console: **Events** > **User events**: ci sono `LOGIN_ERROR`, `UPDATE_TOTP`, `LOGIN`.

### 12.1b Lo step-up chiede solo l'OTP? (#119)

- Cosa fa: verifica cosa chiede Keycloak dopo 5 minuti. Perché: #119 vorrebbe solo il codice, senza password. Rischio: nessuno.

1. Nella finestra privata del punto 3, con l'accesso ancora valido, aspetta 6 minuti e riapri lo stesso indirizzo `$U` (ristampalo con `echo "$U"` nello stesso Terminale). Atteso: chiede **solo l'OTP**. Questo dimostra che Keycloak è configurato bene. Poi rilancia il comando del punto 4 di 12.1 con il nuovo `code`: `auth_time` deve essere quello di adesso, non quello del primo accesso. Annota anche questo.
2. Aspetta altri 6 minuti e apri l'indirizzo che imita quello che il portale manda oggi:

```bash
cd /Users/elia/offline/REPO-locali/fatturazione-core && echo "$U&prompt=login&max_age=0"
```

   Atteso oggi: chiede **anche la password** [DA VERIFICARE]. Il portale, quando rinnova l'OTP, manda proprio queste due richieste (`src/dashboard-auth.ts`): la sola configurazione di Keycloak potrebbe quindi non bastare per #119, e servirebbe una piccola modifica al codice. Annota cosa hai visto nei due casi e incollamelo.

### 12.2 Pulizia (subito dopo la 12.1 e la 12.1b, prima del rilascio)

Elimina il client `prova-acr`. **Disattiva** l'utente `prova-mfa` (**Users** > `prova-mfa` > **Enabled** OFF): serve ancora per la 12.3, dove lo riattivi. Togli la riga da `/etc/hosts` (comando al passo 14).

### 12.3 Sul portale (dopo il rilascio 0.2.0)

Prima riattiva `prova-mfa`, spento al passo 12.2: entra nella console (passo 0), **Users** > `prova-mfa` > **Enabled** ON, poi togli di nuovo la riga dal file `hosts` (passo 14).

1. Finestra privata, `https://gestione.gazzolaelia.it/dashboard`, entra come `prova-mfa` (password e OTP): il portale si apre. Con la password sbagliata o senza codice non si entra.
2. Aspetta più di 5 minuti e apri una pagina: il portale chiede di nuovo il codice (#112, #118). Premi il pulsante, inserisci ciò che Keycloak chiede: torni nel portale. Il servizio accetta il rinnovo solo se avvenuto da meno di 120 secondi.
3. Poi entra con `c01` e controlla di vedere tutte le sezioni.
4. All'uscita Keycloak può chiedere conferma ("Do you want to log out?"): confermi.

Attenzione: 5 accessi rifiutati in 10 minuti dalla stessa rete bloccano il callback del portale per 15 minuti.

Finite le prove, elimina l'utente `prova-mfa` dalla console (passo 0) e togli di nuovo la riga dal file `hosts` (passo 14).

## 13. Se qualcosa va storto

- Non riesci più a entrare in `p-gestione`: la console admin sta in `master`, quindi resta accessibile. Lì puoi riportare **Browser flow** a `browser` (passo 4, punto 8), ma finché è così il portale rifiuta tutti i login (manca il secondo livello): è voluto.
- Il portale dice "Accesso non consentito": controlla ruolo (passo 5 e 9), `business` per i non owner, mapper AMR (passo 6.3).
- Il portale dice "Accesso non disponibile": il servizio non raggiunge Keycloak o il segreto del client è sbagliato. [DA VERIFICARE] al primo rilascio che il pod raggiunga `auth.gazzolaelia.it`: la NetworkPolicy applicata deve consentire l'uscita verso i pod di Traefik sulla porta 8443 (il DNAT del cluster riscrive lì la 443).
- Copia delle impostazioni del realm, utile come promemoria: **Realm settings** > **Action** > **Partial export**. Non contiene utenti, password, OTP né segreti: il ripristino vero è il backup del database di Keycloak (passo E2 del documento VPS).

## 14. Togliere la riga dal file `hosts`

Si fa per ultimo, quando hai finito di usare la console (e nelle pause tra una prova e l'altra, dove la guida lo dice). Toglie la riga aggiunta al passo 0. (Dove: Mac; chiede la password del Mac):

```bash
cd /Users/elia/offline/REPO-locali/fatturazione-core && sudo sed -i '' '/ auth\.gazzolaelia\.it$/d' /etc/hosts && grep -c auth.gazzolaelia.it /etc/hosts
```

Atteso: `0`.

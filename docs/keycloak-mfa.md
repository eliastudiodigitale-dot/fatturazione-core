# Keycloak: MFA obbligatoria per il portale (guida passo passo)

Per chi: Elia. Si fa a mano nella console di Keycloak. Applica la decisione #54 punto 5 (accesso solo con Keycloak self-hosted e MFA obbligatoria, TOTP o passkey; il servizio controlla `acr`/`amr`; console admin non esposta; blocco dei tentativi; log accessi).

Convenzioni di questa guida:
- I nomi in **grassetto** sono le voci di menu o i campi come compaiono nella console (in inglese). Se la tua versione ha un'etichetta leggermente diversa, cerca quella più simile e segnalalo.
- `[DA VERIFICARE]` = punto che non ho potuto confermare: non avevo accesso né al tuo Keycloak né alla documentazione ufficiale in rete mentre scrivevo. Etichette e valori sono quelli della console di Keycloak 25-26 come li conosco; controllali sul tuo server.
- Nessun valore segreto compare qui, solo i nomi delle variabili.
- Ogni blocco di comandi dice dove si lancia: sempre "Dove: Mac" (quelli che parlano col VPS partono dal Mac con `ssh vps-se`, alias SSH già configurato).
- Nessun comando di questa guida modifica il cluster. Due precisazioni: il `port-forward` del passo 8 apre soltanto un tunnel temporaneo, e il `rollout undo` del passo 10 è l'unico comando che cambia il cluster: è il rollback, lo lancia solo Elia in caso di bisogno.

Nomi assunti, da correggere se diversi [DA VERIFICARE]:
- Realm: `business` (docs/accessi-da-creare.md voce 7).
- Client del portale: quello il cui nome è in `KEYCLOAK_CLIENT_ID` (nella guida "client del portale"; in docs/accessi-da-creare.md si chiama `dashboard`).
- Indirizzo di Keycloak: `https://auth.gazzolaelia.it` (docs/VPS.md: ingress probabile) e pod `keycloak` nel namespace `platform`.
- Indirizzo del portale: `https://gestione.gazzolaelia.it` (decisione #19). Il ritorno dal login è `/dashboard/callback` (src/dashboard.ts).

Quando si fa cosa:
- Passi 0-9: configurazione di Keycloak, si fa subito. Non richiede il rilascio del servizio.
- Passo 11.1: prova eseguibile PRIMA del rilascio 0.2.0 (solo Keycloak, con un client temporaneo).
- Passi 11.2 e 11.3: prove sul portale, DOPO il rilascio 0.2.0 (il controllo `acr`/`amr` lato servizio è nel codice di 0.2.0, non nella versione 0.1.4 in produzione) [DA VERIFICARE].

## 0. Prima di cominciare (non saltare)

Rischio principale: chiudersi fuori da Keycloak. Per evitarlo:

1. Apri la console di amministrazione di Keycloak in una finestra del browser e **lasciala aperta e collegata per tutto il lavoro**. Fai le prove di accesso in una finestra privata separata.
2. Salvataggio della configurazione del realm: selettore del realm (in alto a sinistra) > `business`, poi **Realm settings**, in alto a destra il menu **Action** > **Partial export**. Lascia attive le opzioni su gruppi/ruoli e client, poi **Export**. Attenzione: questo file NON contiene gli utenti, né le loro credenziali (password, OTP), né i segreti dei client. È utile per rifare la configurazione, non è un ripristino. Tienilo fuori dal repo.
3. Il vero ripristino è il backup del database di Keycloak. Verifica che esista e che sia recente [DA VERIFICARE]. Il backup che conosciamo (`fatturazione-backup`, docs/VPS.md) copia solo il database `fatturazione`: il database di Keycloak potrebbe non essere coperto. Per scoprirlo (Dove: Mac, sola lettura):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl get cronjob -A"
```

   Poi, per sapere in quale database sta Keycloak. Il comando stampa solo `nome=valore` delle variabili d'ambiente, filtrate su `KC_DB_URL`: non usa `-o yaml`, perché l'YAML contiene anche l'annotazione `last-applied-configuration`, che può includere valori segreti. Se `platform` non è il namespace in cui hai trovato Keycloak al passo 1, sostituiscilo [DA VERIFICARE]:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n platform get deploy,statefulset -o jsonpath='{range .items[*].spec.template.spec.containers[*].env[*]}{.name}={.value}{\"\\n\"}{end}'" | grep -i -E '^KC_DB_URL'
```

   Se la variabile arriva da un Secret o da un ConfigMap (`valueFrom`), il valore risulta vuoto (`KC_DB_URL=`): vuol dire "non concluso", non "tutto a posto". Lo stesso vale se il comando non stampa nulla. Se nessun backup nominato include il database di Keycloak, o se non sei riuscito a concludere, fermati: dimmelo prima di cambiare i flussi di accesso.
4. Controlla di avere un secondo utente amministratore, oppure di aver annotato dove stanno i codici di recupero del tuo.
5. Lavora quando nessun altro usa il portale: durante i passi 4 e 5 il login del portale può fallire per qualche minuto.

## 1. Versione di Keycloak sul VPS

Versione minima: **Keycloak 25** (consigliata la 26). [DA VERIFICARE]: non ho potuto confermare sulle note di rilascio ufficiali da quale versione esistono il mapper "Authentication Method Reference (AMR)", il campo "Authentication Reference" e "Minimum ACR value"; 25 è la scelta prudente finché non è verificata.

Se la versione è inferiore alla 25: **non proseguire** con i passi 4 e 5. L'aggiornamento di Keycloak è un lavoro a parte, lo decide e lo fa Elia (prima il backup del database del passo 0, poi le note di aggiornamento ufficiali). Finché non è fatto, il login del portale non va attivato in produzione, perché la MFA non sarebbe imposta.

Comando (Dove: Mac, sola lettura): mostra nome del pod e immagine, che contiene la versione (ad esempio `quay.io/keycloak/keycloak:26.0.0`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n platform get pods -o custom-columns=NOME:.metadata.name,IMMAGINE:.spec.containers[*].image" | grep -i keycloak
```

Se non stampa nulla, il comando non ha concluso nulla (non significa che Keycloak non esista): cerca in tutti i namespace (Dove: Mac, sola lettura):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl get pods -A -o custom-columns=NS:.metadata.namespace,NOME:.metadata.name,IMMAGINE:.spec.containers[*].image" | grep -i keycloak
```

Se l'immagine ha il tag `latest` o simile, la versione vera si legge nei log di avvio (Dove: Mac, sola lettura; sostituisci `<nome-pod>` con il nome stampato sopra):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n platform logs <nome-pod> | head -20" | grep -i -E "keycloak|version"
```

[DA VERIFICARE] Anche questo, se non stampa nulla, è "non concluso": la versione si legge allora in console, collegato al realm `master`, nel menu dell'utente in alto a destra (voce di informazioni sul server).

## 2. Blocco dei tentativi (Brute force detection)

1. Selettore realm (in alto a sinistra) > `business`.
2. Menu a sinistra **Realm settings**.
3. Scheda **Security defenses**, poi sotto-scheda **Brute force detection**.
4. Attiva **Enabled**.
5. **Brute force mode** (o **Mode**, a seconda della versione): **Lockout temporarily** [DA VERIFICARE nome]. Non scegliere il blocco permanente: bloccherebbe anche te per un errore.
6. **Max login failures**: `5`.
7. **Wait increment**: `1` **Minutes**. L'attesa parte da 1 minuto e sale a ogni serie di errori.
8. **Max wait**: `15` **Minutes** (tetto dell'attesa).
9. **Failure reset time**: `12` **Hours** (dopo 12 ore senza errori il conteggio riparte da zero).
10. **Quick login check** e **Minimum quick login wait**: lascia i valori predefiniti.
11. **Save**.

Effetto: dopo 5 password sbagliate l'utente aspetta 1 minuto; se sbaglia ancora l'attesa cresce fino a un massimo di 15 minuti.

Nota sul realm `master` (gli amministratori di Keycloak, cioè anche tu quando entri nella console): il realm `master` ha le sue impostazioni, separate. Per i suoi utenti:
- Ripeti questo stesso passo 2 nel realm `master` (selettore realm > `master`). Sempre blocco temporaneo, mai permanente: un blocco permanente dell'unico admin ti chiude fuori.
- La MFA nel realm `master` non è obbligatoria di default: la password da sola basta. Per ogni utente amministratore: selettore realm > `master` > **Users** > utente > **Details** > **Required user actions** > **Configure OTP** > **Save**. Non cambiare il flusso di accesso del realm `master` in fretta: un errore lì chiude fuori dalla console. [DA VERIFICARE] se vuoi renderla obbligatoria per tutto il realm `master`, parlane prima, serve un passo dedicato.

## 3. Azioni richieste (Required actions) e criteri OTP / WebAuthn

### 3.1 Azioni richieste

1. Realm `business`, menu a sinistra **Authentication**, scheda **Required actions**.
2. Riga **Configure OTP**: **Enabled** attivo. Attiva anche **Set as default action**: così ogni utente nuovo dovrà configurare il secondo fattore al primo accesso (vedi passo 6).
3. Riga **Webauthn Register**: **Enabled** attivo. Non metterla "default action": chi sceglie la chiave di sicurezza o la passkey la richiede per sé (passo 6). [DA VERIFICARE] il nome esatto della riga nella tua versione.
4. Variante opzionale (non necessaria per la guida): **Webauthn Register Passwordless** si attiva solo se in futuro vuoi accessi senza password; non serve per la MFA di questo piano.
5. Le altre azioni lasciale come sono.

### 3.2 Criteri OTP

1. **Authentication**, scheda **Policies**, sotto-scheda **OTP Policy**.
2. **OTP type**: **Time-based** (TOTP).
3. **OTP hash algorithm**: **SHA1** (è quello che capiscono tutte le app di autenticazione).
4. **Number of digits**: `6`.
5. **Look around**: lascia il valore predefinito.
6. **OTP token period**: `30` **Seconds**.
7. **Save**.

### 3.3 Criteri WebAuthn (chiave di sicurezza / passkey)

1. **Authentication**, scheda **Policies**, sotto-scheda **Webauthn Policy**.
2. **User verification requirement**: **required** (la chiave chiede PIN o impronta). Il resto resta predefinito.
3. **Save**.
4. Solo se userai la variante Passwordless: stessa cosa nella sotto-scheda **Webauthn Passwordless Policy**.

## 4. Flusso di accesso `browser-mfa` (password, poi OTP o chiave WebAuthn)

Obiettivo: livello 1 = password; livello 2 = password + (OTP oppure WebAuthn). Il flusso si applica al client del portale e alla console account (passo 4.4), non a tutto il realm.

### 4.1 Duplicare il flusso

1. **Authentication**, scheda **Flows**.
2. Sulla riga **browser** premi i tre puntini a destra, **Duplicate**.
3. **Name**: `browser-mfa`. **Description**: a piacere. **Duplicate**.

### 4.2 Ricostruire il flusso

Nel flusso `browser-mfa` la struttura finale deve essere questa (il nome dei sotto-flussi puoi sceglierlo tu):

```
Cookie                                      Alternative
Identity Provider Redirector                Disabled
(Kerberos)                                  Disabled
Accesso con livelli                         Alternative   (sotto-flusso generico)
   Livello 1 (password)                     Conditional   (sotto-flusso)
      Condition - Level of Authentication   Required      (Level of Authentication = 1)
      Username Password Form                Required
   Livello 2 (secondo fattore)              Conditional   (sotto-flusso)
      Condition - Level of Authentication   Required      (Level of Authentication = 2)
      Secondo fattore                       Required      (sotto-flusso generico)
         OTP Form                           Alternative
         WebAuthn Authenticator             Alternative
```

Passi pratici (le voci del duplicato standard, come "forms" e "Browser - Conditional 2FA" o "Browser - Conditional OTP", si possono eliminare o riusare: conta il risultato finale):

1. Nel flusso `browser-mfa`: porta **Identity Provider Redirector** (e **Kerberos** se presente) su **Disabled**. Non usiamo SSO esterno (#54).
2. Elimina i sotto-flussi del duplicato che contengono **Username Password Form**, **OTP Form** ecc. (kebab > **Delete**), lasciando **Cookie**.
3. In fondo al flusso: **Add step** (o **Add flow**, nelle versioni vecchie **Add sub-flow**) > **Add sub-flow**: nome `Accesso con livelli`, **Flow type**: **Generic**. Mettilo su **Alternative**.
4. Dentro `Accesso con livelli`: **Add sub-flow** `Livello 1 (password)`, Generic, requirement **Conditional**.
5. Dentro `Livello 1 (password)`: **Add condition** > **Condition - Level of Authentication**, requirement **Required**. Poi **Add step** > **Username Password Form**, requirement **Required**.
6. Sull'ingranaggio della condizione: **Alias** `livello-1`, **Level of Authentication** `1`, **Max age** `28800`. **Save**.
7. Dentro `Accesso con livelli`: **Add sub-flow** `Livello 2 (secondo fattore)`, Generic, **Conditional**.
8. Dentro: **Add condition** > **Condition - Level of Authentication**, **Required**; ingranaggio: **Alias** `livello-2`, **Level of Authentication** `2`, **Max age** `28800`. **Save**.
9. Sempre in `Livello 2`: **Add sub-flow** `Secondo fattore`, Generic, **Required**. Dentro: **Add step** > **OTP Form** (**Alternative**) e **Add step** > **WebAuthn Authenticator** (**Alternative**). Il tipo di autenticatore deve corrispondere all'azione richiesta del passo 3.1: **Webauthn Register** va con **WebAuthn Authenticator** (è la scelta di questa guida). Alternativa: se in futuro userai la passkey "senza password", al posto di **WebAuthn Authenticator** si usa **WebAuthn Passwordless Authenticator** con l'azione **Webauthn Register Passwordless** [DA VERIFICARE].
10. Sull'ingranaggio di **OTP Form**: **Alias** `otp-mfa`, **Authentication Reference** `otp`. **Save**. (Questo è il valore che il servizio leggerà come `amr`.)
11. Sull'ingranaggio di **WebAuthn Authenticator**: **Alias** `webauthn-mfa`, **Authentication Reference** `hwk`. **Save**. [DA VERIFICARE] se il campo "Authentication Reference" non compare, la versione è troppo vecchia (vedi passo 1).
12. Passo opzionale, solo per avere `pwd` nel risultato: sull'ingranaggio di **Username Password Form** (nel livello 1): **Alias** `password-mfa`, **Authentication Reference** `pwd`. **Save**. Se lo salti, nel token `amr` non comparirà `pwd` e va bene lo stesso: il servizio guarda solo i metodi ammessi (`otp`, `hwk`).
13. Controlla che il flusso non abbia due **Alternative** al livello più alto che si "rubano" l'accesso: in cima ci devono essere solo **Cookie** e `Accesso con livelli`.

Max age 28800 = 8 ore, lo stesso valore della sessione del portale (`DURATA_SESSIONE_S` in `src/dashboard-auth.ts`, che lo invia anche a Keycloak come `max_age`). [DA VERIFICARE] Quando i valori sono più di uno, Keycloak dovrebbe applicare il più stretto (il più basso) tra quello della condizione e quello della richiesta del portale: se un giorno abbassi il Max age nella condizione, il secondo fattore verrebbe chiesto più spesso, mai meno. Con `0` verrebbe chiesto a ogni nuovo accesso. Per le azioni sensibili il servizio manda `prompt=login&max_age=0` e Keycloak chiede di nuovo password e secondo fattore: è il comportamento atteso, non un errore.

### 4.3 Collegarlo al client del portale (non al realm)

Non usare **Bind flow** (cambierebbe il flusso di tutto il realm). Invece:

1. **Clients** > client del portale > scheda **Advanced**.
2. Sezione **Authentication flow overrides** (si apre con la freccia).
3. **Browser Flow**: `browser-mfa`. **Direct Grant Flow**: lascia vuoto.
4. **Save** (il pulsante è dentro la sezione).

### 4.4 Console account del realm (non aggirabile con la sola password)

Il realm `business` ha anche la console in cui ogni utente gestisce le proprie credenziali (client **account-console**, indirizzo `https://auth.gazzolaelia.it/realms/business/account/`). Se resta col flusso `browser` standard, chi ha solo la password potrebbe entrarci e registrare un proprio OTP o togliere quello vero: la MFA sarebbe aggirata. Due strade, scegline una [DA VERIFICARE nelle tue versioni]:

- Consigliata: applicare lo stesso flusso. **Clients** > **account-console** > scheda **Advanced** > **Authentication flow overrides** > **Browser Flow**: `browser-mfa` > **Save**. Poi **Advanced settings**: **ACR to LoA Mapping** `mfa` = `2`, **Default ACR Values** `mfa`, **Minimum ACR value** `mfa` > **Save** (gli stessi tre campi del passo 5.1).
- Alternativa: disattivare la console account: **Clients** > **account-console** > **Settings** > **Enabled** spento > **Save**. Gli utenti non potranno più gestire OTP e password da soli: lo fai tu dalla console admin (**Users** > utente > **Credentials**). Se esiste anche il client **account** (versioni vecchie, console "classica"), vale la stessa cosa.

Controlla in 11.1 che la console account chieda il secondo fattore.

## 5. Client del portale: livello "mfa", claim `amr`, ruoli e attività

### 5.1 Legare il nome "mfa" al livello 2

1. **Clients** > client del portale > scheda **Advanced**.
2. Sezione **Advanced settings**.
3. **ACR to LoA Mapping**: aggiungi una riga con chiave `mfa` e valore `2`. (Significa: il livello chiamato `mfa` è il livello 2 del flusso.)
4. **Default ACR Values**: `mfa`. (Se la richiesta di login non indica un livello, Keycloak usa questo; il servizio lo manda comunque con `acr_values=mfa`.)
5. **Minimum ACR value**: `mfa`. [DA VERIFICARE] che il campo esista e funzioni come penso: dovrebbe impedire che il client ottenga un livello più basso. Se nella tua versione manca, la MFA resta imposta lo stesso dal flusso `browser-mfa` e dal controllo del servizio, ma la prova 11.1 è ancora più importante.
6. **Save** (pulsante della sezione).

### 5.2 Controllare che `acr` e `auth_time` finiscano nel token

1. Stesso client, scheda **Client scopes**.
2. Nell'elenco deve esserci **acr** tra gli ambiti assegnati (**Assigned type**: **Default**). Se manca, **Add client scope** > **acr** > **Add** > **Default**. [DA VERIFICARE]
3. Il mapper di **acr** inserisce `acr` nell'ID token: qui con `acr = mfa`.
4. Il servizio controlla anche `auth_time` (accesso non più vecchio di 8 ore): deve essere nell'ID token. Normalmente lo mette l'ambito **basic** (assegnato di default). [DA VERIFICARE] che l'ambito **basic** sia assegnato; senza `auth_time` il servizio rifiuta il login.

### 5.3 Mapper AMR (`amr` nell'ID token)

1. Stesso client, scheda **Client scopes**, clic sul nome `<nome-client>-dedicated`.
2. **Add mapper** > **By configuration** > **Authentication Method Reference (AMR)** (versione minima: vedi passo 1) [DA VERIFICARE].
3. **Name**: `amr`. **Add to ID token**: attivo. **Add to access token**: attivo (non fa male). **Add to userinfo**: disattivo.
4. **Save**.

Risultato atteso: nell'ID token compaiono `acr: "mfa"` e `amr: ["pwd", "otp"]` oppure `["pwd", "hwk"]`. Senza il passo opzionale 12 del passo 4.2 non c'è `pwd`: `["otp"]` oppure `["hwk"]`. [DA VERIFICARE]

### 5.4 Ruoli e attività nell'ID token

Il servizio legge ruoli e attività dall'ID token (`src/dashboard-auth.ts`): ruoli in `realm_access.roles` (o nei ruoli del client), attività nel claim `business` (nome in `KEYCLOAK_CLAIM_BUSINESS`; lista o testo separato da virgole; l'owner non ne ha bisogno). [DA VERIFICARE] se questi passi sono già stati fatti:

1. Ruoli: nel realm esistono i ruoli `owner`, `amministrazione`, `assistenza` (**Realm roles**). Nell'ID token i ruoli del realm compaiono solo se nell'ambito **roles** il mapper **realm roles** ha **Add to ID token** attivo (**Client scopes** > **roles** > **Mappers** > **realm roles**). [DA VERIFICARE]
2. Attività: mapper sul client del portale, `<nome-client>-dedicated` > **Add mapper** > **By configuration** > **User Attribute**: **Name** `business`, **User Attribute** `business`, **Token Claim Name** `business`, **Claim JSON Type** `String`, **Add to ID token** attivo, **Multivalued** attivo se un utente ha più attività.
3. Per assegnare le attività a un utente: **Users** > utente > scheda **Attributes**: chiave `business`, valore il nome dell'attività in minuscolo (lettere, cifre, `.`, `_`, `-`, es. `heyciar.it`); più valori = più righe con la stessa chiave. [DA VERIFICARE] Nelle versioni recenti la scheda **Attributes** compare solo se in **Realm settings** > **General** **Unmanaged Attributes** è attivo (**Enabled**), oppure se l'attributo `business` è dichiarato in **Realm settings** > **User profile**.

## 6. OTP o chiave WebAuthn a ogni utente al primo accesso

Due livelli, uno non esclude l'altro:

1. **Utenti nuovi**: già a posto per il passo 3.1 (**Configure OTP** è "default action": al primo login Keycloak mostra la configurazione dell'app di autenticazione).
2. **Utenti già esistenti** (compreso il tuo): **Users** > utente > scheda **Details** > **Required user actions**: scegli **Configure OTP** oppure **Webauthn Register** > **Save**. Al prossimo accesso Keycloak obbliga a configurarlo.
3. Anche senza azione richiesta il flusso `browser-mfa` (passo 4) rende obbligatorio il secondo fattore: chi non ne ha uno registrato non entra, Keycloak gli fa configurare l'OTP. [DA VERIFICARE] Se un utente vuole la chiave WebAuthn, assegnagli **Webauthn Register** a mano e togli **Configure OTP**.
4. Consiglio: a configurazione fatta, registra due metodi per il tuo utente (ad esempio l'app OTP e una chiave WebAuthn) e salva i codici di recupero, se li prevedi. Se perdi l'unico metodo devi rientrare da Keycloak con un altro admin.

## 7. Registro degli accessi (Events)

1. Realm `business` > **Realm settings** > scheda **Events**.
2. Sotto-scheda **User events settings**: **Save events** attivo; **Expiration** `90` **Days**; **Event listeners** lascia `jboss-logging`. **Save**.
3. Sotto-scheda **Admin events settings**: **Save events** attivo; **Include representation** disattivo (la rappresentazione può contenere valori sensibili); **Expiration** `90` **Days**. **Save**.
4. Si leggono in **Events** (menu a sinistra, voce **Events**: schede **User events** e **Admin events**).

Gli eventi che interessano: `LOGIN`, `LOGIN_ERROR`, `UPDATE_TOTP`, `REMOVE_TOTP`, `UPDATE_CREDENTIAL`, `REMOVE_CREDENTIAL`, `USER_DISABLED_BY_TEMPORARY_LOCKOUT`. Lasciali tutti salvati. [DA VERIFICARE] i nomi `UPDATE_CREDENTIAL` e `REMOVE_CREDENTIAL` (compaiono quando cambia una credenziale come la chiave WebAuthn) e `USER_DISABLED_BY_TEMPORARY_LOCKOUT`: se non compaiono nell'elenco dei tipi salvabili (**User events settings** > **Saved types**), seleziona quelli con nome simile.

## 8. La console admin non deve essere raggiungibile da internet [DA VERIFICARE]

Obiettivo: da internet si vede solo il login degli utenti (`/realms/business/...` e `/resources/...`), non `/admin` né il realm `master`.

Regola di lettura dei risultati: un comando che non stampa nulla vuol dire "non concluso" (non ho trovato niente, non "tutto a posto"): prova l'altra strada. Un reindirizzamento (301, 302, 303, 307, 308) verso la console, verso `/admin` o verso il login del realm `master` conta come "esposta".

### 8.1 Trovare i nomi giusti (prima di usarli)

Tutti i comandi di questo passo sono di sola lettura. Dove: Mac. Prima ricava namespace e nomi; solo dopo usa i comandi della 8.2 sostituendo i segnaposto.

1. Ingress normali (Kubernetes):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl get ingress -A" | grep -i -E "NAMESPACE|auth|keycloak"
```

2. IngressRoute di Traefik (l'altro modo con cui Traefik espone un servizio; i VPS con Traefik ne hanno spesso):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl get ingressroute -A" | grep -i -E "NAMESPACE|auth|keycloak"
```

   Se risponde "the server doesn't have a resource type", prova `ingressroute.traefik.io` o `ingressroute.traefik.containo.us` al posto di `ingressroute` [DA VERIFICARE].

3. Il Service di Keycloak (serve per il tunnel del punto 8.4):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl get svc -A" | grep -i -E "NAMESPACE|keycloak"
```

Annota `NAMESPACE`, il nome dell'ingress (o IngressRoute), il nome del Service e la sua porta. Se i tre comandi non stampano nulla di utile, non andare avanti con indovinelli: fermati e dimmelo.

### 8.2 Che percorsi espone l'ingress

Dove: Mac, sola lettura. Sostituisci `<namespace>` e `<nome-ingress>` con quello che hai annotato. Per un ingress normale:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n <namespace> get ingress <nome-ingress> -o yaml" | grep -n -i -E "host:|path:|pathType|middleware|entrypoints"
```

Per un IngressRoute di Traefik:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n <namespace> get ingressroute <nome-ingressroute> -o yaml" | grep -n -i -E "match:|middlewares|name:|entryPoints|port:"
```

Nell'ingress devono esserci solo percorsi come `/realms/business` e `/resources`, non `/` intero né `/admin` (`Host(...)` senza `PathPrefix` in un IngressRoute vuol dire: tutto). Un ingress che inoltra tutto (`/`) espone anche la console.

### 8.3 Configurazione di Keycloak: `hostname-admin` e `keycloak.conf`

1. Variabili d'ambiente del Deployment o dello StatefulSet (Dove: Mac, sola lettura). Stampa solo `nome=valore` delle variabili, filtrate su `KC_HOSTNAME*` e `KC_PROXY*`; non usa `-o yaml`, perché l'YAML contiene anche l'annotazione `last-applied-configuration`, che può includere valori segreti. Se `platform` non è il namespace trovato al passo 1 o in 8.1, sostituiscilo [DA VERIFICARE]:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n platform get deploy,statefulset -o jsonpath='{range .items[*].spec.template.spec.containers[*].env[*]}{.name}={.value}{\"\\n\"}{end}'" | grep -i -E '^KC_(HOSTNAME|PROXY)'
```

   Se una variabile arriva da un Secret o da un ConfigMap (`valueFrom`), il valore risulta vuoto (per esempio `KC_HOSTNAME_ADMIN=`): vuol dire "non concluso". Le opzioni passate come argomenti del comando (`--hostname-admin=...`) non compaiono qui: si leggono con il punto 2.

2. File `keycloak.conf` dentro il pod, se la configurazione sta lì (Dove: Mac, sola lettura; sostituisci `<nome-pod>` col nome del pod di Keycloak e, se diverso da `platform`, anche il namespace [DA VERIFICARE]). Il file può contenere altri valori, per questo il comando stampa SOLO le righe di hostname e proxy:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n platform exec <nome-pod> -- grep -i -E 'hostname|proxy' /opt/keycloak/conf/keycloak.conf"
```

   [DA VERIFICARE] il percorso `/opt/keycloak/conf/keycloak.conf` e il permesso di `exec`. Se non stampa nulla, la configurazione sta altrove (variabili `KC_*` del punto 1 o ConfigMap): "non concluso".

3. Come leggerlo: se vedi `KC_HOSTNAME_ADMIN` (o `hostname-admin`) con un indirizzo interno (non `https://auth.gazzolaelia.it`), la console risponde solo lì: bene. Se non c'è, la console risponde anche dall'host pubblico: serve bloccare i percorsi nell'ingress. [DA VERIFICARE]: `hostname-admin` è documentato da Keycloak 25 nella guida "Configuring the hostname".

### 8.4 Prova dall'esterno

Dove: Mac. Non chiede password, mostra per ogni indirizzo il codice HTTP e, se c'è un reindirizzamento, dove porta:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && for P in /admin/ /admin/master/console/ /admin/business/console/ /realms/master/account/ /realms/master/.well-known/openid-configuration /realms/business/.well-known/openid-configuration; do printf '%s -> ' "$P"; curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://auth.gazzolaelia.it$P"; done
```

Come leggerlo:
- `/realms/business/.well-known/openid-configuration`: deve rispondere `200` (è il login degli utenti).
- Le altre righe devono rispondere `403` o `404` (o non rispondere affatto: errore di connessione), con nessun indirizzo dopo il codice.
- Un `200` su `/admin/...` o `/realms/master/account/` = esposta. Un `301`/`302`/`303`/`307`/`308`, anche verso la pagina di login, = esposta: la console esiste e Keycloak ti sta accompagnando dentro.
- `/realms/master/.well-known/openid-configuration` con `200` dà solo informazioni pubbliche, non l'accesso: segnalalo e valutiamo.

Se la console risulta esposta: **non è una modifica da fare a mano di fretta**. Serve (a) limitare l'ingress ai soli percorsi `/realms/business` e `/resources` (con Traefik: regole `PathPrefix` mirate o un middleware che risponde 403 su `/admin` e `/realms/master`), oppure (b) impostare `hostname-admin` su un indirizzo interno. Dimmelo e ti preparo il manifest da approvare: non lo applichi tu alla cieca e non lo applico io (rilascio manuale, decide Elia).

### 8.5 Entrare nella console quando non è esposta

Dove: Mac. Tunnel temporaneo (non modifica il cluster: apre solo un tunnel finché il comando resta in esecuzione). Sostituisci `keycloak` e `8080` con nome e porta del Service annotati in 8.1 [DA VERIFICARE]:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -L 18080:127.0.0.1:18080 vps-se "kubectl -n platform port-forward svc/keycloak 18080:8080"
```

Poi apri `http://127.0.0.1:18080/admin/` nel browser. Lascia il comando in esecuzione finché lavori e chiudilo con Ctrl+C. Se la console reindirizza all'indirizzo pubblico e non si apre, è il caso in cui `hostname-admin` deve puntare all'indirizzo del tunnel: fermati e chiedimi.

## 9. Client di sola lettura `gestione-lettura`

Serve al servizio per leggere utenti ed eventi di Keycloak (per mostrare nel portale chi ha MFA attiva e gli accessi) senza poterli modificare.

1. **Clients** > **Create client**.
2. **Client type**: **OpenID Connect**. **Client ID**: `gestione-lettura`. **Next**.
3. **Capability config**: **Client authentication** attivo; **Authorization** disattivo. In **Authentication flow** lascia attivo SOLO **Service accounts roles**; togli **Standard flow** e **Direct access grants**. **Next**.
4. **Login settings**: lascia vuoto (nessun URL). **Save**.
5. Scheda **Service accounts roles** > **Assign role** > menu **Filter by realm roles** cambia in **Filter by clients** > cerca `realm-management` e seleziona: `view-users`, `query-users`, `view-events`. **Assign**. Non assegnare altro (niente `manage-*`, niente `realm-admin`). Se nell'elenco compaiono anche `default-roles-business` o `offline_access`, toglili se vuoi (**Unassign**), non servono.
6. Scheda **Credentials**: il **Client secret** si copia con l'icona di copia. **Il valore non va incollato in chat, nel repo, nei documenti o nei log.** Il servizio lo leggerà dalla variabile d'ambiente `KEYCLOAK_LETTURA_SECRET`.
7. Dove metterlo: oggi i segreti del servizio stanno nel Secret `fatturazione-api-secrets` (namespace `platform`), impostati con lo script `scripts/vps/imposta-chiavi-crm.sh` (digitazione nascosta). La lista chiavi di quello script NON contiene ancora `KEYCLOAK_LETTURA_SECRET`: va aggiunta (modifica di codice a parte) prima di poterlo usare. Quando il portale gestirà i segreti da Impostazioni (#54) si sposterà lì.

Il client usa `client_credentials` sull'endpoint token del realm `business`; non ha accesso a nessun altro realm.

[DA VERIFICARE] Per l'API admin (le chiamate di `gestione-lettura` a `/admin/realms/business/...` per utenti ed eventi) il servizio dovrà usare l'indirizzo interno del Service di Keycloak (annotato in 8.1, ad esempio `http://keycloak.platform.svc.cluster.local:<porta>`), non l'host pubblico `auth.gazzolaelia.it`: se il passo 8 blocca `/admin` dall'esterno, dall'host pubblico quelle chiamate non passerebbero. Il token si ottiene comunque dall'endpoint del realm; quale indirizzo mettere in configurazione lo decide il pezzo di codice che usa `gestione-lettura`.

## 10. Variabili del servizio collegate

Nel servizio `fatturazione-core` (namespace `platform`) vanno impostate queste variabili d'ambiente. Non sono segrete:

- `KEYCLOAK_ACR_RICHIESTO=mfa`
- `KEYCLOAK_AMR_AMMESSI=otp,hwk` (valore consigliato: i due metodi che questa guida configura, app OTP e chiave WebAuthn).

Il valore predefinito del codice è più largo (`otp,hwk,swk,webauthn`): scrivi comunque `otp,hwk` in modo esplicito nella ConfigMap, così i metodi ammessi sono quelli che hai scelto tu. Se un giorno aggiungi un altro metodo in Keycloak (per esempio `swk`, chiave software) lo aggiungi anche qui.

Significato: il servizio accetta un login solo se l'ID token ha `acr = mfa`, se `amr` contiene almeno uno dei metodi ammessi e se `auth_time` non è più vecchio di 8 ore.

Il controllo non si spegne con un valore vuoto: `KEYCLOAK_AMR_AMMESSI` vuoto, o con valori non validi, fa rifiutare la configurazione e il servizio non parte (`src/config.ts`). Non provare "vuoto" per escludere il controllo. Se dopo un rilascio il login del portale si blocca per colpa di questo controllo, il rollback è tornare all'immagine precedente, non togliere il controllo. Due avvertenze: (a) `rollout undo` riporta solo l'immagine (e la parte del Deployment), NON annulla le modifiche al ConfigMap: se il guasto è un valore sbagliato di `KEYCLOAK_AMR_AMMESSI` o di `KEYCLOAK_ACR_RICHIESTO`, Elia corregge il ConfigMap e riavvia il servizio, senza fare rollback; (b) tornare a 0.1.4 fa sparire il portale, che non esiste in quella versione (solo API e webhook). Dove: Mac, SOLO in caso di necessità, lo lancia Elia (questo comando modifica il cluster; vedi `docs/deploy.manifest.md`, sezione Rollback; il tag precedente deve essere ancora importato in k3s [DA VERIFICARE]):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se "kubectl -n platform rollout undo deployment/fatturazione-core"
```

Stato del codice [DA VERIFICARE]: nella copia di lavoro del repo (modifiche di `src/config.ts` e `src/dashboard-auth.ts`) il servizio legge `KEYCLOAK_ACR_RICHIESTO` e `KEYCLOAK_AMR_AMMESSI`, manda `acr_values` nella richiesta di login e rifiuta l'ID token se `acr` non coincide, se `amr` non contiene un metodo ammesso o se `auth_time` manca o è vecchio. Le due variabili non sono ancora in `k8s/app.yaml` e `KEYCLOAK_LETTURA_SECRET` non è ancora letta dal codice né presente nello script `scripts/vps/imposta-chiavi-crm.sh`. Finché il codice non è rilasciato (0.2.0), la MFA è imposta solo da Keycloak (passi 2-6). Le variabili non segrete vanno nel ConfigMap `k8s/app.yaml` (lo prepara l'implementatore, lo applica Elia); `KEYCLOAK_LETTURA_SECRET` è segreta e va nel Secret (passo 9).

## 11. Prove finali

Le prove si fanno in una finestra privata del browser, con la console admin ancora aperta nell'altra. Per tutte le prove si usa un utente di prova e un client temporaneo: mai l'account owner, mai il client del portale di produzione (non si tolgono né si modificano i suoi controlli per fare una prova).

### 11.0 Preparare utente e client di prova

1. Utente: console admin > **Users** > **Add user**: **Username** `prova-mfa`, **Email** una tua casella, **Email verified** attivo, **Required user actions**: lascia vuoto (le azioni default vengono assegnate da sole). **Create**.
2. Scheda **Credentials** > **Set password**: imposta una password temporanea lunga e casuale. La scegli e la digiti tu direttamente nel browser: non copiarla in file, chat o comandi. **Temporary** disattivo. Alla fine delle prove l'utente si cancella (11.4).
3. Attività e ruolo, solo se farai le prove sul portale (11.2 e 11.3): scheda **Role mapping** > **Assign role**: ruolo `assistenza`; scheda **Attributes**: chiave `business`, valore il nome di un'attività valida (vedi passo 5.4, punti 2 e 3). Senza attività il portale rifiuta il login anche dopo la MFA, e non è un errore di Keycloak.
4. Client temporaneo `prova-acr` (copia di quello del portale, ma pubblico): **Clients** > **Create client** > **Client type** **OpenID Connect**, **Client ID** `prova-acr`, **Next**; **Client authentication** disattivo, **Standard flow** attivo, **Direct access grants** disattivo, **Next**; **Valid redirect URIs** `http://127.0.0.1:9999/cb`, **Save**. Poi, su questo client, ripeti: passo 4.3 (**Browser Flow** `browser-mfa`), passo 5.1 (**ACR to LoA Mapping** `mfa` = `2`, **Default ACR Values** `mfa`, **Minimum ACR value** `mfa`), passo 5.3 (mapper AMR).

### 11.1 Prima del rilascio 0.2.0: solo Keycloak

Non serve il servizio: l'URL di autenticazione con `acr_values=mfa` si apre direttamente su Keycloak. Si prova nell'ordine: blocco, poi configurazione OTP, poi il contenuto del token.

1. Prova del blocco, PRIMA di configurare l'OTP. Dove: Mac. Genera l'indirizzo di prova (lo stesso Terminale va tenuto aperto fino alla fine della prova, perché ricorda il codice di verifica `V`):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && V=$(openssl rand -hex 32) && C=$(printf %s "$V" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=') && echo "https://auth.gazzolaelia.it/realms/business/protocol/openid-connect/auth?client_id=prova-acr&response_type=code&scope=openid&redirect_uri=http%3A%2F%2F127.0.0.1%3A9999%2Fcb&acr_values=mfa&code_challenge=$C&code_challenge_method=S256&state=prova&nonce=prova"
```

   Apri l'indirizzo stampato nella finestra privata. Inserisci `prova-mfa` con una password SBAGLIATA 5 volte: al sesto tentativo, anche con la password giusta, Keycloak deve rifiutare per circa 1 minuto. [DA VERIFICARE] Le versioni recenti mostrano "Invalid username or password" senza dire che l'account è bloccato: è voluto. Aspetta 1-2 minuti.
2. Accesso e configurazione OTP: dalla stessa pagina inserisci la password giusta. Esito atteso: dopo la password compare la richiesta di configurare l'autenticatore (QR code e codice a 6 cifre), non il portale né una pagina finale. Senza completarla non si entra. Completa con l'app di autenticazione.
3. Dopo il secondo fattore il browser va a `http://127.0.0.1:9999/cb?...`: la pagina non si apre ("connessione rifiutata"), ed è normale. Copia dalla barra degli indirizzi il valore che segue `code=` (fino al `&` successivo). Vale poco più di un minuto e una volta sola.
4. Contenuto del token. Dove: Mac, nello STESSO Terminale del punto 1. Chiede di incollare il valore di `code`; stampa solo `acr`, `amr` e `auth_time` (mai il token):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && printf 'Incolla il valore di code: ' && read -r CODE && curl -s -X POST https://auth.gazzolaelia.it/realms/business/protocol/openid-connect/token --data-urlencode grant_type=authorization_code --data-urlencode client_id=prova-acr --data-urlencode "code=$CODE" --data-urlencode "redirect_uri=http://127.0.0.1:9999/cb" --data-urlencode "code_verifier=$V" | python3 -I -c 'import sys,json,base64
d=json.load(sys.stdin)
t=d.get("id_token")
if not t:
    print("nessun token:", d.get("error_description") or d.get("error"))
else:
    p=t.split(".")[1]; p+="="*(-len(p)%4)
    c=json.loads(base64.urlsafe_b64decode(p))
    print({k:c.get(k) for k in ("acr","amr","auth_time")})'
```

   Esito atteso: `acr` uguale a `mfa`, `amr` che contiene `otp` (con `pwd` solo se hai fatto il passo opzionale 12 del passo 4.2), `auth_time` un numero. Se `acr` non è `mfa`, la MFA non è imposta: non proseguire e segnalalo.
5. Console account: apri `https://auth.gazzolaelia.it/realms/business/account/` in una nuova finestra privata e accedi come `prova-mfa`: con la scelta consigliata del passo 4.4 deve chiedere il secondo fattore (non entrare con la sola password); con la scelta "disattivata" non deve aprirsi.
6. Controlla in console admin: **Events** > **User events**: devono comparire `LOGIN_ERROR` (le password sbagliate), `UPDATE_TOTP` e `LOGIN` per `prova-mfa`. [DA VERIFICARE] anche `USER_DISABLED_BY_TEMPORARY_LOCKOUT`.

### 11.2 Dopo il rilascio 0.2.0: accesso al portale

Questa prova si fa solo dopo il rilascio 0.2.0 [DA VERIFICARE]. Con `prova-mfa` (ormai con OTP configurato, attività e ruolo del punto 11.0.3): finestra privata, `https://gestione.gazzolaelia.it/dashboard`, password, codice OTP: il portale si apre. Con la password sbagliata o senza il secondo fattore non si entra. Prova anche un'azione sensibile: il portale manda `prompt=login&max_age=0` e deve chiedere di nuovo password e OTP (comportamento atteso, passo 4.2).

### 11.2b OTP ogni 5 minuti nel portale (#112, #118) [DA VERIFICARE con Keycloak vero]

Il portale non si fida più della sola sessione: ogni operazione (leggere un elenco, aprire una scheda, salvare, approvare) chiede che il codice OTP sia stato inserito negli ultimi 5 minuti. Passati i 5 minuti il servizio risponde 401 `otp_richiesto`; il portale mostra "Inserisci di nuovo il codice OTP" e manda a Keycloak `prompt=login&max_age=0` (come per le azioni sensibili, punto 4.2): Keycloak chiede di nuovo password e secondo fattore, il servizio controlla che `acr` e `amr` siano giusti, che `auth_time` sia di pochi istanti fa (non oltre 120 secondi) e che la persona sia la stessa della sessione, poi rimette `auth_time` nella sessione. Il servizio non gestisce mai l'OTP: lo controlla solo Keycloak. Nessuna impostazione nuova né segreto nuovo: la finestra (5 minuti) è una costante nel codice (`FINESTRA_OTP_MINUTI` in `src/dashboard-auth.ts`).

Prova dopo il rilascio (finestra privata, `prova-mfa` o l'owner): 1) entra nel portale, lavora normalmente per meno di 5 minuti; 2) aspetta più di 5 minuti, poi apri una pagina o clicca un pulsante: compare la finestra dell'OTP; 3) premi "Inserisci il codice", inserisci password e OTP: si torna alla stessa pagina; le pagine si ricaricano da sole, le modifiche vanno ripetute a mano; 4) controlla nel registro eventi di Keycloak che compaia un `LOGIN` a ogni rifacimento. [DA VERIFICARE] che con `prompt=login` Keycloak richieda anche la password (si accetta: è il comportamento più sicuro); se in futuro vorrai solo l'OTP si può usare lo step-up con livelli di Keycloak (condizione "Level of Authentication" con Max age 300 sul livello 2), senza cambiare il servizio. [DA VERIFICARE] se il tempo trascorso su Keycloak (password e OTP) con `auth_time` oltre i 120 secondi dà rifiuti: in quel caso il servizio risponde "Accesso non consentito" e basta riprovare.

### 11.3 Token senza `acr=mfa`: il portale deve rifiutarlo

Anche questa prova solo dopo il rilascio 0.2.0. Non si fa mai toccando il client di produzione, né con l'account owner.

1. Metodo principale, obbligatorio: il test automatico lato servizio. In `tests/dashboard.test.ts` ci sono i casi "senza acr", "acr sbagliato", "amr vuoto", "amr assente", "amr solo con metodi non ammessi", "auth_time assente" e "auth_time più vecchio di 8 ore": il servizio deve rifiutare l'accesso (403, nessuna sessione) in tutti. Prima del rilascio devono passare. Dove: Mac:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && npm test
```

2. Metodo di controllo reale, facoltativo: client temporaneo `prova-senza-mfa` con il servizio in locale sul Mac. In Keycloak crea il client come `prova-acr` (11.0.4) ma SENZA flusso `browser-mfa`, SENZA ACR to LoA Mapping, SENZA **Default ACR Values** e SENZA **Minimum ACR value**; **Client authentication** attivo (il servizio ha bisogno di un segreto del client), **Valid redirect URIs** `http://127.0.0.1:<porta>/dashboard/callback` (la `<porta>` è quella su cui avvii il servizio in locale; `src/config.ts` accetta `http` solo per `localhost` e `127.0.0.1`). Poi avvia il servizio sul Mac con queste variabili, tutte obbligatorie (se ne manca una il portale non parte):
   - `KEYCLOAK_ISSUER`: l'indirizzo del realm, `https://auth.gazzolaelia.it/realms/business` (deve essere https);
   - `KEYCLOAK_CLIENT_ID=prova-senza-mfa`;
   - `KEYCLOAK_CLIENT_SECRET`: il segreto del client temporaneo (scheda **Credentials**); lo digiti tu nel Terminale, senza scriverlo in file, in chat o nella riga di comando;
   - `DASHBOARD_SESSION_SECRET`: almeno 32 caratteri, generato in locale (per esempio con `openssl rand -hex 32`) e mai stampato né salvato;
   - `DASHBOARD_URL_BASE=http://127.0.0.1:<porta>`.
   Come avviare il servizio in locale con queste variabili (porta, database) è un dettaglio di `npm run locale` e della configurazione: se non è chiaro, chiedilo all'implementatore prima di procedere [DA VERIFICARE].
   - Cosa aspettarsi: il flusso `browser` standard NON è "solo password": per un utente che ha già l'OTP (come `prova-mfa`) Keycloak chiede comunque l'OTP (è condizionale); per un utente senza OTP basta la password. In entrambi i casi il flusso standard non ha i livelli, quindi il token non avrà `acr=mfa`. Il portale deve **rifiutare** il login (messaggio di errore, nessuna sessione). Se invece entri, il controllo lato servizio non funziona: NON considerare la MFA a posto, segnalalo.
3. Mai: togliere **Minimum ACR value**, **Default ACR Values** o il flusso dal client di produzione per fare una prova.

### 11.4 Pulizia

Cancella il client `prova-acr` (**Clients** > client > **Action** > **Delete**), eventualmente `prova-senza-mfa`, e l'utente `prova-mfa` (**Users** > utente > **Action** > **Delete**) o disattivalo.

## Riepilogo veloce (lista di controllo)

- [ ] Partial export del realm fatto (solo configurazione, senza utenti né segreti) e backup del database di Keycloak verificato [DA VERIFICARE]
- [ ] Console admin aperta in una finestra, versione di Keycloak controllata (minimo 25) [DA VERIFICARE]
- [ ] Brute force detection: 5 tentativi, attesa 1 min fino a 15, reset 12 h; anche nel realm `master`, con OTP richiesto agli utenti admin del `master`
- [ ] Required actions: Configure OTP (default), Webauthn Register
- [ ] OTP Policy: TOTP, SHA1, 6 cifre, 30 s; Webauthn Policy: user verification required
- [ ] Flusso `browser-mfa` (livello 1 password, livello 2 OTP o WebAuthn, Max age 28800) sul client del portale; stesso flusso (o disattivazione) su `account-console`
- [ ] Client del portale: ACR to LoA Mapping `mfa` = `2`, Default ACR Values `mfa`, Minimum ACR value `mfa` [DA VERIFICARE]
- [ ] Mapper AMR sull'ID token; Authentication Reference `otp` e `hwk` (e `pwd`, opzionale) negli authenticator; ruoli, `business` e `auth_time` nell'ID token
- [ ] Events: User events e Admin events attivi, scadenza 90 giorni
- [ ] Console admin non raggiungibile da internet (nessun 200, nessun reindirizzamento) [DA VERIFICARE]
- [ ] Client `gestione-lettura` con `view-users`, `query-users`, `view-events`; segreto in `KEYCLOAK_LETTURA_SECRET`
- [ ] Variabili `KEYCLOAK_ACR_RICHIESTO=mfa` e `KEYCLOAK_AMR_AMMESSI=otp,hwk` nel servizio; mai vuote; rollback = immagine precedente
- [ ] Prova 11.1 (prima del rilascio 0.2.0); 11.2 e 11.3 dopo il rilascio 0.2.0; pulizia 11.4

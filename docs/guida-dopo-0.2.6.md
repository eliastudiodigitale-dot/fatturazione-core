# Guida dopo il rilascio 0.2.6

Per Elia. Si parte quando `rilascio.sh` e il comando del popup OTP (punti 3 e 4 di `docs/deploy.manifest.md`) sono finiti con `ESITO: OK`.
I comandi «VPS, da root» si incollano nella sessione root aperta come scritto in quella guida. Lancia gli script sul VPS **uno per volta**: se un altro è in corso, si fermano con «un'altra operazione è in corso». I nomi tra «virgolette» sono quelli che vedi sullo schermo.
`[DA VERIFICARE]` = non si può provare leggendo il codice: controllalo mentre lo fai.

| Parte | Cosa | Quando |
|---|---|---|
| 1 | Provare il popup OTP | subito |
| 2 | Salvare le chiavi mancanti | dopo la 1 |
| 3 | Controllare le due chiavi webhook | subito dopo averle salvate |
| 4 | Togliere le chiavi dal server | solo con la 2 e la 3 a posto |
| 5 | Prova completa delle proforme | il 30 dicembre; al più tardi il 31, prima di mezzanotte. Altrimenti a gennaio |
| 6 | Controllo dei documenti | quando vuoi, non durante la parte 5 |

**Attenzione all'anno.** La proforma, la fattura e l'eventuale nota di credito della prova devono avere lo stesso anno: lo script che le toglie accetta un anno solo. Una proforma del 2026 con una fattura o una nota del 2027 non si toglie più. Fai la parte 5 tutta di seguito, meglio il 30 dicembre; il 31 funziona ancora, prima di mezzanotte. Se non ce la fai, rimandala a gennaio, dopo gli addebiti di inizio mese. Se resti a metà, vedi il punto 5.7.

---

## Parte 1. Popup OTP ed «Esci»

Se dopo 5 minuti ti chiede sempre l'accesso completo, il popup non è attivo. **VPS, da root**, controllo che non modifica nulla (chiede utente, password e OTP dell'amministratore di `master`):

```
bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh verifica
```

Atteso `ESITO: OK`. Se scrive `STOP`, incolla l'output.

Se `installa.sh` si ferma per `maxSecondaryAuthFailures` diverso da 0: console Keycloak, realm `p-gestione` > Realm settings > Security defenses > Brute force detection, metti 0 in «Maximum Secondary Authentication Failures», Save, poi rilancia `bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh`.

1. Apri https://gestione.gazzolaelia.it ed entra. La prima volta chiede password e codice: è normale.
2. Apri una modifica, scrivi qualcosa, aspetta più di 5 minuti e salva. Compare «Codice OTP» con il solo campo del codice, «Conferma» e «Annulla». Dopo «Conferma» il salvataggio riprende e il testo c'è ancora.
3. Dopo altri 5 minuti scrivi un codice sbagliato: vedi un messaggio e «Tentativi rimasti». Poi scrivi quello giusto.
4. Premi «Annulla» una volta: non deve essere eseguito nulla.
5. Sbaglia tre volte, a qualche secondo di distanza: compare «Accedi di nuovo». Si apre una scheda nuova, entri con password e codice, torni alla prima e l'operazione riprende. Keycloak può farti aspettare un minuto.
6. Dopo 5 minuti prova l'«Esporta» di Fatturazione. L'anteprima di una proforma la provi nella parte 5.
7. Apri il portale in due schede: metti il codice in una, l'altra si sblocca da sola.
8. Dal telefono: tastiera numerica, incolla che funziona, nessuno zoom.
9. Lascia il portale fermo per più di un'ora con un modulo compilato a metà: chiede l'accesso completo e al ritorno il testo c'è ancora.
10. «Esci», dal menu utente: nella 0.2.5 non funzionava. Dopo «Esci»:
    - riaprendo il portale deve chiedere password e codice;
    - il tasto indietro del browser non deve mostrare dati.
11. Console Keycloak, realm `p-gestione` > Sessions: nessuna sessione di `p-gestione-otp`.

Se qualcosa non va, scrivimi il numero del passo e il messaggio. Mai il codice OTP.

### Togliere il popup, solo se non funziona

**VPS, da root:**

```
bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh ritorna
```

Chiede la parola `RITORNA`, poi l'accesso dell'amministratore di `master`. Il portale si ferma circa un minuto, Keycloak no. Finisce con «ESITO: OK popup OTP tolto.». Il portale resta alla 0.2.6 e ogni 5 minuti chiede l'accesso completo. Per riattivarlo rilancia lo stesso comando senza `ritorna`.

Se invece vuoi tornare alla 0.2.5, lancia **prima** questo, aspetta «ESITO: OK popup OTP tolto.», e **poi** `ritorno.sh` (vedi `docs/deploy.manifest.md`).

---

## Parte 2. Chiavi mancanti

### Come capire quali mancano

1. Portale > Impostazioni > Variabili, filtro «Segreti»: mostra tutte le chiavi, anche quelle mai impostate.
2. Guarda la pillola accanto a ogni chiave:
   - «Attiva dal portale»: già a posto;
   - «Attiva dal server»: funziona, ma va salvata nel portale;
   - «Non impostata»: non c'è da nessuna parte.
3. Nel riquadro «Integrazioni» puoi leggere «Dal portale e dal server» anche quando la chiave è a posto: conta altre voci della stessa integrazione. Per la chiave vale la sua pillola.

### Come salvarne una

1. Premi la (i) accanto al nome: dice dove si trova la chiave e che forma ha.
2. Incolla la chiave in «Nuovo valore (sola scrittura)».
3. Premi «Salva nel portale» (o «Imposta», se era vuota) e conferma.
4. Se compare «Codice OTP», scrivi il codice. Se leggi «Non salvata: riscrivi il valore», incolla di nuovo la chiave.
5. Compare «Riavvio in corso»: aspetta «Servizio riavviato». Se leggi «Riavvio lento», premi «Controlla ora».
6. Nel riquadro «Integrazioni» premi «Verifica»: serve «Funziona».
7. La pillola della chiave deve dire «Attiva dal portale».

Salva una chiave per volta. Il valore del portale vale **da subito** al posto di quello del server.

### Le chiavi

| Voce | Dove si prende | Attenzione |
|---|---|---|
| «Chiave API ClickUp» | ClickUp > avatar > Settings > pagina del token API | Copia il token che c'è. **Non premere «Regenerate»**: lo usa anche archportal002 e smetterebbe di funzionare |
| «Chiave API Stripe» | Stripe, chiavi API dell'organizzazione | Inizia con `sk_org_live_`. Risultava solo sul server. Stripe la mostra una volta sola: se non l'hai più, creane una nuova in sola lettura e non cancellare la vecchia finché la nuova non dà «Funziona» |
| «Chiave API GoCardless» | GoCardless > Developers > Create > Access token | Lascia attivo il token vecchio finché il nuovo non dà «Funziona» |
| «Chiave API Brevo» | Brevo, chiavi API | Inizia con `xkeysib-` |
| «Token del bot Telegram» | BotFather | `/token` può sostituire quello in uso: se hai già il token, riusa quello |
| «Chiave webhook Stripe» | Stripe > Webhook > la destinazione del portale > rivela il segreto | Inizia con `whsec_`. Solo quando puoi fare subito la parte 3 |
| «Chiave webhook GoCardless» | GoCardless > Developers > l'endpoint del portale > secret | Come sopra |

---

## Parte 3. Le due chiavi webhook

«Verifica» prova solo la chiave API, **mai** la chiave webhook. Una chiave webhook sbagliata si salva lo stesso e, da quel momento, i pagamenti veri vengono rifiutati.

### La regola

**Reinvia solo un evento che il portale ha già elaborato.** Un evento mai ricevuto prende un numero di fattura vero.

Un evento va bene solo se, **prima** del reinvio, sono vere tutte e tre le cose:

1. è stato consegnato all'indirizzo del portale, che finisce con `/webhooks/stripe` o `/webhooks/gocardless`;
2. la consegna di allora ha avuto risposta **200** (Stripe) o **204** (GoCardless);
3. se riguarda un pagamento incassato, la sua fattura è già in Fatturazione, con Origine «Stripe» o «GoCardless».

Non usare eventi falliti, mai consegnati, o di pagamenti che hai fatturato a mano. Se hai un dubbio, non reinviare.

**Perché il numero non cambia.** Il portale registra il codice di ogni evento prima di rispondere 200 o 204. Se lo stesso codice torna, risponde ma non lo elabora. C'è anche una seconda barriera: lo stesso pagamento ritrova la sua fattura, non ne crea un'altra.

**Un evento di prova non è meglio.** Quelli di Stripe in modalità di prova sono firmati con un altro segreto, quindi non provano la chiave vera. In GoCardless «Send test webhook» crea un evento nuovo, non uno già elaborato: usalo solo come scritto in `docs/webhook-stripe-gocardless.md`, con risorsa `mandates` e azione `created`, che non emette nulla. **Mai** `payments` con `paid_out`.

### Prima di cominciare

Apri Fatturazione, Anno 2026, Tipo «Fatture», e segna l'ultimo numero.

### Stripe

1. Apri https://dashboard.stripe.com/webhooks (Workbench > Webhook), nell'organizzazione.
2. Apri la destinazione del portale, poi la scheda delle consegne («Event deliveries»).
3. Scegli un evento consegnato, con codice 200, che rispetta la regola. Deve avere **meno di 15 giorni**: dopo, dalla pagina non si reinvia più.
4. Premi «Invia di nuovo» («Resend») e guarda il codice della nuova consegna.

### GoCardless

1. Apri Developers > Webhooks.
2. Scegli un webhook con risposta 204. **Meglio uno senza pagamenti `paid_out`** (per esempio solo mandati o `confirmed`): il portale non ne ricava mai una fattura. Un webhook può contenere più eventi e il reinvio li rimanda tutti: controllali tutti.
3. Premi «Retry» in alto a destra e guarda la nuova risposta.

La documentazione non dice in modo esplicito che «Retry» mantiene gli stessi codici evento `[DA VERIFICARE]`. Per questo è meglio un webhook senza `paid_out`.

### Come leggere la risposta

| Risposta | Significato | Cosa fare |
|---|---|---|
| Stripe **200**, GoCardless **204** | chiave giusta | niente |
| Stripe **400**, GoCardless **498** | chiave sbagliata, niente è stato registrato | ricopia la chiave dalla destinazione giusta, incollala, premi «Sostituisci» e ripeti. Se non si risolve subito premi «Revoca»: torna in uso quella del server, se non l'hai ancora tolta |
| 404 | webhook non configurato | controlla che la chiave ci sia |
| 429 | troppe richieste | aspetta e riprova |
| 503 | servizio bloccato | guarda gli Avvisi |

Alla fine ricontrolla Fatturazione: l'ultimo numero deve essere lo stesso di prima.

### Se con la chiave sbagliata è arrivato un pagamento vero

- **Stripe** riprova da solo per 3 giorni. Se li ha superati, usa «Invia di nuovo».
- **GoCardless non riprova da solo** dopo un 498. Il controllo notturno del portale recupera solo i pagamenti **creati** negli ultimi 7 giorni e già `paid_out`. Per gli altri, e in ogni dubbio, usa «Retry»: lo stesso pagamento non prende due numeri. Unica eccezione: non farlo se quel pagamento lo hai già fatturato a mano.

Questi eventi vanno reinviati apposta: devono creare la loro fattura vera.

### Se non trovi un evento adatto

Non salvare quella chiave webhook nel portale, oppure premi «Revoca» se l'hai già salvata. Resta in uso quella del server e lo script della parte 4 non la toglie. La sistemi dopo il prossimo pagamento.

---

## Parte 4. Togliere le chiavi dal server

Solo se le chiavi API danno «Funziona» e le webhook salvate hanno risposto 200 o 204. Lo script non può provare le webhook: le toglie anche se sono sbagliate.

1. **VPS, da root:**

   ```
   cd /root && bash /root/fatturazione/0.2.6/togli-chiavi-server.sh
   ```

2. Leggi i due elenchi:
   - «DA TOGLIERE dal server»: accanto a ogni chiave c'è «prova riuscita», oppure «salvata e leggibile» per le webhook;
   - «DA TENERE»: con il motivo.
3. Se è tutto giusto scrivi `TOGLI`. Qualunque altra risposta annulla. Il servizio resta fermo circa un minuto.
4. Deve finire con «ESITO: OK tolte dal server: …». Se qualcosa non va, lo script rimette tutto da solo e scrive «ESITO: RIPRISTINATO». Con «ESITO: RIPRISTINO NON CONFERMATO» lancia il comando che stampa e incolla l'output.
5. Nel portale premi di nuovo «Verifica»: le chiavi tolte devono restare «Funziona».

Dopo, questi script non trovano più le chiavi: `scripts/rilascio/segna-pagate-storiche.sh`, `scripts/stripe/tasse-automatiche.sh`, `scripts/stripe/heyciar-catalogo.mjs`. Se ti servono, lanciali prima.

### Tornare indietro

Lo script stampa il comando già completo. Se l'hai perso, **VPS, da root**, prima trova il nome del file:

```
ls -l /root/fatturazione-chiavi/
```

poi, con quel nome al posto di `NOME_DEL_FILE`:

```
cd /root && bash /root/fatturazione-chiavi/togli-chiavi-server.sh ripristina /root/fatturazione-chiavi/NOME_DEL_FILE
```

Chiede la parola `RIPRISTINA` e finisce con «ESITO: OK Secret ripristinato e servizio pronto.». Rimette tutto com'era in quel momento: se la copia è di prima del popup OTP, poi rilancia `bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh`.

### Promemoria: cancellare la copia

La copia in `/root/fatturazione-chiavi` contiene segreti. Cancellala dopo qualche giorno senza problemi. **VPS, da root:**

```
shred -u /root/fatturazione-chiavi/secret-prima-*.yaml
```

Cosa perdi: il ripristino qui sopra e il ritorno alla 0.2.4, che senza la chiave di ClickUp sul server non parte. **Il ritorno alla 0.2.5 resta possibile**: usa le chiavi del portale. Prima di cancellarla aspetta almeno un pagamento vero, Stripe e GoCardless, arrivato bene.

---

## Parte 5. Prova completa delle proforme

La prova fa tutto davvero, tranne l'invio allo SDI: «Inviata SDI» segna solo numero, data e stato. Alla fine i documenti finti si tolgono e i numeri tornano indietro. Non è mai stata fatta con ClickUp, PDF ed email veri: se vedi qualcosa di diverso da quanto scritto qui, fermati e scrivimelo.

### 5.0 Quando, e dove ti puoi fermare

- **Falla oggi, 30 dicembre, tutta di seguito.** Il 31 il portale la permette ancora, con gli stessi numeri del 2026: il 30 è solo prudenza. Il limite vero è la mezzanotte del 31.
- **L'ultimo punto senza conseguenze è prima di «Approva».** Fino a lì nessun numero è usato.
- Da «Approva» in poi si può ancora tornare indietro, ma serve il comando del punto 5.6.
- **Il tratto delicato va da «Inviata SDI» a `TOGLI`: fallo senza pause.** Se lì in mezzo nasce una fattura vera (per esempio un pagamento Stripe o GoCardless), quella finta non si può più togliere.
- Le fatture vere da segnare «Inviata SDI» entro il 31: falle prima della prova o dopo averla tolta, mai in mezzo.

### 5.1 Prima di iniziare

1. Nessun addebito Stripe o GoCardless atteso oggi.
2. n8n: «auto_pro-forma» spento e nessuna esecuzione in attesa.
3. Portale > Avvisi: nessun pagamento in sospeso o in errore. Il portale li ritenta da solo e possono prendere un numero.
4. Impostazioni > Variabili, i due interruttori. Dopo «Salva» il servizio si riavvia: aspetta «Servizio riavviato».
   - «Proforme dal portale»: deve essere «Acceso».
   - «Numero alle fatture da ClickUp»: spegnilo per la prova. Serve solo ai clic fatti in ClickUp: «Inviata SDI» dal portale dà il numero lo stesso. Se era acceso, segnatelo.
5. Impostazioni > Fatturazione: compilati ragione sociale, partita IVA, codice fiscale, indirizzo, città, IBAN e testo fiscale.
6. Impostazioni > Proforme: per visual è scelta la lista «3d e Rendering».
7. Fatturazione, anno 2026: scrivi l'ultimo numero di proforma e l'ultimo di fattura. Se sono ancora 17 e 9, la prova prenderà 18 e 10. Contano quelli che vedi tu.

Ogni 5 minuti compare «Codice OTP»: scrivi il codice e premi «Conferma», l'operazione riprende da sola. Se premi «Annulla» non viene eseguita: ripeti il clic.

Fino alla fine: non approvare altre proforme, non premere «Inviata SDI» o «ft-inviata» su altri documenti, niente note di credito su documenti veri.

### 5.2 Il cliente finto, in ClickUp

Il progetto `CAIO` e il cliente `Charles Prova` restano in ClickUp come dati di test: puoi riusarli al posto di quelli nuovi descritti qui. Finché `CAIO` è tra le proforme da approvare, «Approva» usa un numero di proforma vero.

Lista CLIENTI, task nuova:

| Campo | Valore | Se manca |
|---|---|---|
| Titolo | `PROVA cliente` | obbligatorio |
| Azienda | `PROVA cliente` | si usa il titolo |
| email lavoro | una **tua** email | «Approva» si ferma, nessun numero usato |
| Business | visual | non blocca la prova |
| P.iva, C.F., Indirizzo, pec, sdi, telefono | vuoti | non bloccano |

### 5.3 Il progetto finto, in ClickUp

Lista «3d e Rendering», task principale (non una subtask):

| Campo | Valore | Se manca |
|---|---|---|
| Titolo | `PROVA progetto` | obbligatorio |
| cliente | collega `PROVA cliente` | «Crea proforma» è spento |
| pubTrackId | `PROVA`, se è vuoto | «Crea proforma» è spento |
| Firmato per | `100` | niente anteprima né approvazione |
| valorepf | si calcola da solo: deve essere maggiore di 0. È il totale della proforma | niente anteprima né approvazione |
| Business | visual | non blocca la prova |
| Preventivo, sconto appl., extra, spese | vuoti | valgono 0 |
| proforma, pf-creata | **non** spuntati | |

Se valorepf resta vuoto o a 0, fermati e dimmi che cosa vedi: è una formula di ClickUp.

Poi aggiungi al progetto:

| Task | Firmato per | Stato | Nella proforma |
|---|---|---|---|
| subtask `PROVA riga fatta` | `60` | done | sì |
| subtask `PROVA riga non fatta` | `50` | in corso | no |
| sotto-subtask di `PROVA riga fatta`: `PROVA dettaglio` | `40` | done | sì |

Lo stato deve chiamarsi proprio «done»: «completo» non vale. Le righe buone fanno 60 + 40 = 100, come il progetto.

**Per ultimo** metti `PROVA progetto` nello stato «da creare pf».

### 5.4 Dalla bozza all'email

1. Portale > «Proforme da approvare» > «Aggiorna». In «Bozze da creare» c'è `PROVA progetto`.
2. Premi «Crea proforma», poi di nuovo «Crea proforma» nella finestra. Il progetto passa subito in alto, tra quelle da approvare, con un numero provvisorio tipo B1. In ClickUp la casella «proforma» è spuntata. Può arrivarti un avviso Telegram.
3. Premi «Anteprima». Devi vedere: il cliente, i tuoi dati, il testo fiscale, il totale uguale a valorepf, la riga del progetto (100) e sotto le due righe fatte (60 e 40). `PROVA riga non fatta` non deve esserci. Premi «Chiudi».

   **Ultimo punto senza conseguenze.** Per smettere qui: «Rifiuta», conferma con «Rifiuta», poi togli la spunta della casella «proforma» in ClickUp, se è rimasta. Progetto e cliente di prova si tengono.
4. Premi «Approva», poi «Approva» nella finestra. Compare «Proforma 18/2026 approvata». **Scrivi il numero.** Da ora non toccare più gli importi del progetto.
5. In ClickUp, lista «proforme e fatture», c'è `F-PROVA progetto-2026` in stato «bozza», con nr-proforma, t-proforma, cliente e progetto collegati. Sul progetto «pf-creata» è spuntata e «proforma» no.
6. Nella finestra del portale scrivi una nota, se vuoi, e premi «Invia email». Se l'hai chiusa: «Approvate da inviare» > «Invia email».
7. Compare «Email inviata: la proforma 18/2026 è ora "pf inviata".» Controlla:
   - ti arriva «Hai una nuova fattura proforma 18/2026» con il PDF; la nota è nell'email, non nel PDF;
   - arriva la copia all'amministrazione, se è impostata;
   - in ClickUp lo stato è «pf inviata», in Fatturazione «Da pagare».

### 5.5 Pagata e Inviata SDI

1. Stessa pagina, premi «Aggiorna». In «Approvate, da incassare e fatturare», sulla riga della prova, premi «Pagata». «Data di incasso»: lascia oggi. Premi «Pagata».
2. Compare «Proforma 18/2026 segnata pagata.» In ClickUp: stato «pagata», d-incasso di oggi, «pagata» spuntata. In Fatturazione: «Pagato».
3. **Fermati un momento.** Apri la sessione root sul VPS (punto 5.6, passo 2) e controlla in Fatturazione che non sia arrivata una fattura nuova. Da qui in poi non fare pause.
4. Premi «Inviata SDI». «Data della fattura»: lascia oggi. Premi «Inviata SDI».
5. Compare «Fattura 10/2026 segnata inviata allo SDI.» **Scrivi il numero.**
6. In ClickUp, **sulla stessa task**: stato «complete», nr-fattura 10, d-fattura di oggi, t-fattura uguale a t-proforma, «fattura» spuntata. In Fatturazione la fattura è «Completo».
7. Non usare «Invia copia di cortesia» e non caricare file in doc-allegati. Passa subito al punto 5.6.

### 5.6 Togliere la prova

Lo script `togli-prova.sh` che sta in `/root/fatturazione/0.2.6` è quello vecchio: con una nota di credito emessa si rifiuta, senza cambiare nulla. Usa quello nuovo, in `/root/fatturazione/togli-prova`.

1. **Mac, con WireGuard acceso.** Carica sul VPS solo lo script, senza rilascio:

   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac-togli-prova.sh
   ```

2. **VPS, da root.** Incolla il comando di copia che il Mac stampa alla fine, al suo punto 1). Deve rispondere «OK copia controllata». Se non hai già la sessione root, **dal Mac**:

   ```
   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo -i'
   ```

3. In ClickUp **cancella** la task `F-PROVA progetto-2026` (è la stessa per proforma e fattura) e la task della nota di credito, se l'hai emessa. Archiviarle non basta. Non ripristinarle dal cestino.
4. **VPS, da root.** L'ordine è: anno, proforma, fattura, nota di credito. Per la prova del 30 dicembre 2026, con la nota:

   ```
   cd /root && bash /root/fatturazione/togli-prova/togli-prova.sh 2026 18 10 1
   ```

   Senza nota di credito togli l'ultimo numero (`2026 18 10`). Se non hai premuto «Inviata SDI», solo la proforma (`2026 18`).

5. Controlla le righe `DOC` con i documenti finti, `TASK assente` e `NUMERI liberi`. Se è tutto così scrivi `TOGLI`. Qualunque altra risposta annulla. Lo script fa un backup e ferma il servizio per circa un minuto.
6. Deve finire con «ESITO: OK togli-prova: …» e l'elenco di ciò che ha tolto. Se cade il collegamento, riapri la sessione root e lancia:

   ```
   cd /root && bash /root/fatturazione/togli-prova/togli-prova.sh esito
   ```

7. Il progetto e il cliente di prova si tengono: dopo ogni prova si tolgono solo i documenti, con `togli-prova.sh`. Il cliente finto ha la tua email: un pagamento futuro con la stessa email verrebbe collegato a lui.
8. Riaccendi «Numero alle fatture da ClickUp», se era acceso.
9. In Fatturazione i documenti finti non ci sono più. Restano solo nei backup, fino alla loro scadenza.

**Limiti.**

- I numeri da togliere devono essere gli ultimi assegnati.
- Se un pagamento Stripe o GoCardless ha preso la fattura successiva, la prova non si può più togliere.
- L'anno è uno solo per tutti i documenti: la nota va emessa nello stesso anno degli altri.
- Lo script non controlla le note di credito scritte a mano in ClickUp.

**Il progetto finto è di nuovo tra le proforme da approvare?** Non premere «Approva». Togli la spunta della casella «proforma» in ClickUp. Nessun numero si consuma.

### 5.7 Se ti fermi a metà, anche a cavallo dell'anno

| Ultimo passo fatto | Per chiudere |
|---|---|
| «Crea proforma» | «Rifiuta». Nessun numero usato, va bene in qualunque giorno |
| «Approva», «Invia email» o «Pagata» | cancella la task `F-…`, comando con la **sola proforma** |
| «Inviata SDI» | cancella la task `F-…`, comando con **tutti e due i numeri** |
| Nota di credito | cancella la task `F-…` e quella della nota, comando con **tutti e tre i numeri** |

- **Tra il 30 e il 31** non cambia niente: puoi anche riprendere il 31 da dove eri.
- **Dal 1 gennaio non premere «Inviata SDI» sulla proforma di prova del 2026.** La fattura prenderebbe un numero del 2027 e nessuna delle due si potrebbe più togliere. Chiudi con la sola proforma, come in tabella: il comando funziona anche a gennaio.
- Se «Inviata SDI» è andato a buon fine entro il 31, anche il comando con i due numeri funziona a gennaio, sempre con `2026`. Lo stesso con la nota di credito, se emessa nel 2026.
- Se «Approva» o «Inviata SDI» si è interrotto con il numero già riservato, **prima finiscilo** («Approva» di nuovo, oppure «Riprendi»), poi cancella la task. Senza questo passo il comando si rifiuta.
- «Riprendi» dopo la mezzanotte del 31: scegli tu la data 31/12/2026, quella proposta verrebbe rifiutata.
- Il 31 non premere «Inviata SDI» a ridosso di mezzanotte.

### 5.8 Se qualcosa si blocca

| Che cosa leggi | Che cosa fare |
|---|---|
| «Crea proforma» è spento | mancano il cliente collegato o pubTrackId |
| il progetto non è tra le bozze | stato «da creare pf», task principale, poi «Aggiorna» |
| «Firmato per» vuoto o zero, «valorepf» vuoto o zero | correggi in ClickUp e riprova |
| la somma delle righe non coincide | è solo un avviso: ricontrolla 60 e 40 |
| manca l'email di lavoro | compila «email lavoro» sul cliente. Nessun numero usato |
| mancano nelle liste i campi collegati | incollami il messaggio. Nessun numero usato |
| il servizio dei PDF non risponde | aspetta e riprova. Nessun numero usato |
| il numero … è riservato | premi «Riprova»: usa lo stesso numero. Se la finestra è chiusa, di nuovo «Approva», o «Riprendi» per la fattura |
| il totale del progetto è cambiato | rimetti gli importi com'erano |
| l'email **potrebbe essere partita** | guarda il registro delle email transazionali in Brevo. Se c'è, non ripremere e scrivimi. Se non c'è, riprova |
| l'email è stata inviata, ma lo stato non si è aggiornato | premi «Aggiorna lo stato»: non manda un'altra email |
| si segna pagata solo una proforma "pf inviata" | prima va inviata l'email. Se è già partita, controlla lo stato in ClickUp |
| in ClickUp c'è già una fattura con un numero più alto | fermati e incollami il messaggio. Nessun numero usato |
| la task ha già un numero di fattura | l'ha scritto qualcun altro, forse un'automazione di ClickUp: fermati e scrivimi |
| «Accedi di nuovo» | entra nella scheda nuova, torna qui: l'operazione riprende. Se sono passati più di 15 minuti, ripeti il clic |

Risposte di `togli-prova.sh`:

| Che cosa dice | Che cosa fare |
|---|---|
| FERMO: la task esiste ancora | cancellala davvero (quella di proforma e fattura, o quella della nota) e rilancia |
| FERMO: ClickUp non dà una risposta certa, o il controllo nel pod non è riuscito | aspetta qualche minuto e rilancia |
| FERMO con righe `NO` o `NUMERO` | non forzare, incollami tutto |
| PARZIALE o FERMO PER LA NUMERAZIONE | non rilanciare, incollami tutto |
| SCONOSCIUTO | il portale può essere rimasto **fermo**, pagamenti compresi: incollami subito tutto |

Con «FERMO (prima di cambiare)» non è stato tolto nulla. Non correggere mai i numeri a mano. Se nel frattempo è nata una fattura vera, quella finta resta: ci fermiamo e decidiamo insieme, sentendo il commercialista.

---

## Parte 6. Controllo dei documenti

### Le proforme annullate 10, 11 e 16

1. Fatturazione, premi «Aggiorna».
2. Anno 2026, Tipo «Proforme», Stato «Annullato».
3. Devono essere tre: 10, 11 e 16. Per ognuna guarda in ClickUp se è davvero da annullare.

### Fatturazione contro ClickUp

1. Anno 2026, Tipo «Proforme», Stato «Tutti», Ordine «Numero». Confronta con la lista «proforme e fatture».
2. Ripeti con Tipo «Fatture», poi con l'Anno 2025.
3. Gli stati si leggono così:

   | ClickUp | Portale |
   |---|---|
   | bozza | Bozza |
   | pf inviata | Da pagare |
   | pagata | Pagato |
   | complete | Completo |
   | annullata | Annullato |
   | concluso-cash | non si vede, è voluto |

4. Al rilascio 0.2.5 c'erano 17 proforme (3 annullate) e 9 fatture nel 2026, 7 e 7 nel 2025. Oggi possono essere di più.
5. Guarda anche «Da sistemare in ClickUp» e le righe con «Numero doppio» o «Non verificato».
6. Prova i filtri nuovi: scegli tutti gli stati tranne «Annullato»; Origine deve avere solo Stripe, GoCardless e ClickUp.

### Cosa incollarmi

Una riga per ogni differenza, **senza nomi di clienti**:

```
proforma 12/2026 | portale: Da pagare, 500,00 | ClickUp: pagata, 500,00
```

Se è tutto uguale basta «6 ok», più sì o no per ciascuna delle proforme 10, 11 e 16.

---

Fonti ufficiali per la parte 3: https://docs.stripe.com/webhooks, https://docs.stripe.com/workbench/event-destinations, https://docs.gocardless.com/docs/developer-resources/testing-webhooks-dashboard.md, https://docs.gocardless.com/docs/api-reference/webhooks.md

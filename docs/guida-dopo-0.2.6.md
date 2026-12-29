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
| 5 | Prova completa delle proforme | entro il 30 dicembre, oppure a gennaio |
| 6 | Controllo dei documenti | quando vuoi, non durante la parte 5 |

**Attenzione all'anno.** La proforma e la fattura della prova devono avere lo stesso anno: lo script che le toglie accetta un anno solo. Una proforma del 2026 con una fattura del 2027 non si toglie più. Fai la parte 5 tutta nello stesso giorno, entro il 30 dicembre. Se non ce la fai, rimandala a gennaio, dopo gli addebiti di inizio mese.

**Entro il 31 dicembre** premi «Inviata SDI» sulle fatture vere che devono avere data 2026: dal 1 gennaio il portale rifiuta una data dell'anno prima.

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

**Un evento di prova non è meglio.** Quelli di Stripe in modalità di prova sono firmati con un altro segreto, quindi non provano la chiave vera. In GoCardless non usare «Send test webhook»: crea un evento nuovo, non uno già elaborato.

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

Fa tutto davvero, tranne l'invio allo SDI: «Inviata SDI» segna solo data, numero e stato. Alla fine i documenti finti si tolgono e i numeri tornano indietro.

### 5.1 Prima di iniziare

1. Nessun addebito Stripe o GoCardless atteso oggi. Se ne arriva uno durante la prova prende il numero dopo, e **la fattura finta non si può più togliere**.
2. n8n: «auto_pro-forma» spento e nessuna esecuzione in attesa. Non caricare PDF nel campo doc-allegati: «auto_invia copia fattura» è attivo.
3. Portale > Avvisi: nessun pagamento in sospeso o in errore. Il portale li ritenta da solo e potrebbero prendere un numero durante la prova.
4. Impostazioni > Variabili, gli interruttori:
   - «Proforme dal portale»: acceso;
   - «Numero alle fatture da ClickUp»: **spegnilo per la prova**. Se resta acceso può numerare una fattura vera nel mezzo. Lo riaccendi alla fine.
5. Impostazioni > Fatturazione: compilati ragione sociale, partita IVA, codice fiscale, indirizzo, città, IBAN e testo fiscale.
6. Impostazioni > Proforme: per visual è scelta la lista «3d e Rendering».
7. Fatturazione: segna l'ultima proforma e l'ultima fattura del 2026. Al rilascio 0.2.5 erano 17 e 9, quindi la prova dovrebbe prendere 18 e 10. Contano i numeri che vedi tu.

**Fino alla fine della prova:** non approvare altre proforme, non premere «Inviata SDI» o «ft-inviata» su altri documenti, non emettere note di credito.

### 5.2 Il cliente finto, in ClickUp

Nella lista CLIENTI crea una task:

| Campo | Cosa mettere |
|---|---|
| Titolo | `PROVA cliente` |
| Azienda | `PROVA cliente` |
| email lavoro | una **tua** email: ci arriva la proforma. Obbligatoria |
| Business | visual |
| P.iva, C.F., Indirizzo, pec, sdi, telefono | vuoti, o valori finti |

### 5.3 Il progetto finto, in ClickUp

Nella lista «3d e Rendering» crea una task principale, non una subtask:

| Campo | Cosa mettere |
|---|---|
| Titolo | `PROVA progetto` |
| cliente | collega `PROVA cliente` |
| Firmato per | `100` |
| valorepf | si calcola da solo: deve risultare maggiore di zero `[DA VERIFICARE]` |
| pubTrackId | `PROVA`, se non si compila da solo. Non può restare vuoto |
| Business | visual |
| Sconto appl., Extra, spese | vuoti |
| proforma, pf-creata | **non** spuntati |

Aggiungi due subtask, per provare le righe:

- `PROVA riga fatta`: Firmato per `100`, stato `done`. Deve comparire nella proforma;
- `PROVA riga non fatta`: Firmato per `50`, stato diverso da `done`. Non deve comparire.

Per ultimo metti il progetto nello stato «da creare pf».

### 5.4 Dalla bozza all'email

1. Portale > «Proforme da approvare» > «Bozze da creare». Su `PROVA progetto` premi «Crea proforma». Passa tra quelle da approvare. Nessun numero è ancora usato.
2. Premi «Anteprima». Controlla cliente, importo, i tuoi dati, il testo fiscale, e che ci sia solo la riga fatta.
3. Premi «Approva». **Qui si prende il numero della proforma**: segnalo.
   - Se leggi che il numero è riservato ma qualcosa manca, ripremi: riprende con lo stesso numero.
   - Da qui in poi non cambiare gli importi del progetto.
4. Controlla in ClickUp, lista «proforme e fatture»: c'è una task `F-…` con Anno, nr-proforma, importo e collegamenti a progetto e cliente. Sul progetto «pf-creata» è spuntata e «proforma» no.
5. Nella finestra scrivi una nota, se vuoi, e premi «Invia email».
6. Controlla:
   - ti arriva «Hai una nuova fattura proforma …» con il PDF, uguale all'anteprima. La nota è solo nel testo dell'email;
   - arriva anche la copia all'amministrazione;
   - in ClickUp la task è «pf inviata», nel portale «Da pagare».

   Se leggi che l'email potrebbe essere partita, guarda il registro di Brevo prima di riprovare.

### 5.5 Pagata e Inviata SDI

1. In «Approvate, da incassare e fatturare» premi «Pagata» e lascia la data di oggi. In ClickUp: stato «pagata», «pagata» spuntata, d-incasso di oggi. Nel portale: «Pagato».
2. Controlla ancora che in Fatturazione non sia arrivata una fattura nuova.
3. Premi «Inviata SDI» e lascia la data di oggi. **Qui si prende il numero della fattura**: segnalo. Se si interrompe a metà usa «Riprendi».
4. In ClickUp, **sulla stessa task**: stato «complete», nr-fattura, d-fattura e «fattura» spuntata; t-fattura uguale alla proforma. Nel portale: «Completo».
5. Non usare «Invia copia di cortesia».

Le automazioni di ClickUp sugli stessi campi potrebbero scrivere anche loro qualcosa `[DA VERIFICARE]`: se vedi un valore strano, segnalo prima di continuare.

### 5.6 Togliere la prova, subito dopo

1. In ClickUp **cancella** la task `F-…` in «proforme e fatture». Archiviarla non basta. Non ripristinarla dal cestino.
2. **VPS, da root.** L'esempio vale per la proforma 18 e la fattura 10: metti i numeri che hai segnato, prima la proforma e poi la fattura.

   ```
   cd /root && bash /root/fatturazione/0.2.6/togli-prova.sh 2026 18 10
   ```

   Se ti sei fermato prima di «Inviata SDI» metti solo il numero della proforma:

   ```
   cd /root && bash /root/fatturazione/0.2.6/togli-prova.sh 2026 18
   ```

3. Controlla che i documenti elencati siano quelli finti, poi scrivi `TOGLI`. Il servizio si ferma circa un minuto e lo script fa prima un backup.
4. Deve finire con «ESITO: OK togli-prova», che dice anche quali saranno i prossimi numeri. Se cade il collegamento:

   ```
   cd /root && bash /root/fatturazione/0.2.6/togli-prova.sh esito
   ```

5. In ClickUp cancella `PROVA progetto`, le sue subtask e `PROVA cliente`. Il cliente non va lasciato: ha la tua email e un pagamento futuro con quella email verrebbe collegato a lui.
6. Riaccendi «Numero alle fatture da ClickUp», se prima era acceso.
7. In Fatturazione i due documenti finti non ci sono più.

I dati della prova restano nei backup fino alla loro scadenza.

### 5.7 Se lo script si rifiuta

Con «ESITO: FERMO (prima di cambiare)» non ha tolto nulla. Non forzare e non correggere i numeri a mano.

| Cosa dice | Cosa fare |
|---|---|
| la task esiste ancora in ClickUp | cancellala davvero e rilancia |
| ClickUp non dà una risposta certa, o il controllo nel pod non è riuscito | aspetta qualche minuto e rilancia |
| un'altra task porta questi numeri o uno successivo | incollami l'output |
| righe che iniziano con `NO` | incollami l'output |
| «PARZIALE» o «FERMO PER LA NUMERAZIONE» | non rilanciare, incollami tutto |
| «SCONOSCIUTO» | il portale può essere rimasto **fermo**, pagamenti compresi: incollami subito tutto |

Se nel frattempo è nata una fattura vera, quella finta resta e il suo numero è usato. In quel caso non improvvisare: ci fermiamo e decidiamo insieme, sentendo il commercialista.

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

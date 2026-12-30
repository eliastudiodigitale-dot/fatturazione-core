# Email dei ticket, invio e lettura: piano

2026-12-30. Solo progetto, niente è costruito: serve prima l'ok di Elia. Legenda: **[codice]** letto nel repo; **[doc]** documentazione ufficiale letta il 2026-12-30; **[ricerca]** solo estratto di ricerca, pagina non letta per intero; **[supposto]** ragionamento; **[DA VERIFICARE]** non provato.

## In breve

**Raccomandazione: si invia con Brevo (già in uso) e si legge via IMAP una casella dedicata ai ticket, su VHosting, dove è già la posta del dominio.**

- **Costo: 0 €.** Su VHosting le caselle sono illimitate [confermato da Elia] e IMAP è compreso nei piani in listino [doc].
- **Resend, proposto da Elia, è valido ma non è la prima scelta:** conserva i messaggi negli USA e i 100 al giorno comprendono anche quelli ricevuti. Resta il piano B (sezione 2).
- Nessun fornitore nuovo, nessun MX da cambiare, nessuna porta aperta sul server. Se portale o ClickUp sono fermi, le email aspettano nella casella.
- **Decisioni da cambiare:** la #126 («risposte come commenti interni»). Supera anche il consiglio contro IMAP in `docs/crm-ticket.md`: lì si parlava delle password di *tutte* le caselle, qui di una sola, dedicata.

## Come si gestiscono le risposte, in parole semplici

1. Dal ticket Elia scrive al cliente. L'email parte con Brevo, con un codice nell'oggetto, per esempio `[T-abc123]`.
2. Il cliente preme «Rispondi». La risposta va ad `assistenza@`, una casella normale su VHosting.
3. Ogni 2 minuti il portale apre quella casella da solo, come fa il programma di posta sul telefono (il sistema si chiama IMAP). **È già una casella controllata da un programma: per questo non serve Resend.**
4. Legge il codice, controlla che scriva davvero quel cliente e copia il testo nel ticket in ClickUp. Elia vede l'avviso nel portale e risponde da lì.
5. Se qualcosa non torna, l'email va in «Da smistare» e decide Elia.

Il server SMTP dedicato, che Elia non ha, non serve: serve solo per spedire, e a spedire è Brevo.

## Com'è oggi [codice]

- Ogni messaggio del ticket è un commento interno (`src/api-ticket-ops.ts`, `src/ticket-clickup.ts`). L'email del cliente si legge già dalla scheda.
- L'invio esiste (`src/email-brevo.ts`, `src/crm-email.ts`), senza indirizzo di risposta. Nessun codice legge email.
- La rete in uscita verso internet ammette solo la porta 443 (`k8s/networkpolicy.yaml`): IMAP usa la 993.

## 1. Come si riconosce il ticket

| Segnale | Esempio | Pregio | Limite |
|---|---|---|---|
| Codice nell'oggetto | `[T-<id>]` | funziona ovunque, si legge a occhio | chiunque può scriverlo |
| Intestazioni `In-Reply-To` / `References` | id dell'email inviata | automatico, resiste se cambia l'oggetto | alcuni programmi le perdono |
| Indirizzo per ticket con «+» (facoltativo) | `assistenza+<id>.<firma>@…` | non si indovina | dipende dal server di posta |

**Si usano i primi due; il «+» si aggiunge solo se serve e se la prova riesce.** Bastano, perché la sicurezza non viene dal codice ma dal mittente: deve essere il cliente del ticket ed essere autenticato. Senza «+» si perde solo un aiuto: chi cambia l'oggetto o scrive un'email nuova può finire in «Da smistare».

- **Perché non subito il «+»:** se il server non lo accetta, le risposte dei clienti tornano indietro. Con cPanel funziona, ma di norma crea una cartella per ogni indirizzo [doc]: una per ticket. Con DirectAdmin dipende da come il fornitore configura il server [ricerca]. VHosting non ne parla nelle pagine lette [DA VERIFICARE].
- Brevo restituisce l'id del messaggio inviato, ma non accetta intestazioni standard scelte da noi [doc]. Quindi l'id si annota nel commento ClickUp dell'invio. Che coincida col `Message-ID` visto dal cliente è [DA VERIFICARE].

**Quando entra da sola nel ticket:** codice o intestazione validi **e** mittente uguale al cliente del ticket o a un suo referente **e** mittente autenticato (sezione 3). Tutto il resto va in «Da smistare», mai scartato in silenzio.

## 2. Le strade per ricevere, a confronto

| | **VHosting (IMAP) + Brevo** | Resend | Brevo inbound | Cloudflare + Worker |
|---|---|---|---|---|
| **Costo** | 0 € | 0 € [doc] | non confermato nel piano gratuito [ricerca] | 0 € [ricerca] |
| **Limiti gratuiti** | ricezione: spazio della casella; invio: 300 al giorno di Brevo | 100 al giorno e 3.000 al mese, **inviate più ricevute**; 3 domini, 3 inbox, 1 webhook [doc] | non documentati | 25 MiB a email, 10 ms di CPU [doc] |
| **Se si superano** | casella piena: errore al mittente [supposto] | invio rifiutato, non messo in coda; il testo di un'email ricevuta oltre quota non si può leggere [doc, ricerca] | non documentato | un'email complessa può fallire [doc] |
| **DNS** | nessuna modifica | un MX su un sottodominio, la posta attuale non si tocca [doc] | 2 MX su un sottodominio [doc] | MX di Cloudflare [doc] |
| **Portale fermo** | l'email resta nella casella | 8 tentativi in circa 28 ore [doc]; poi si rilegge via API entro 30 giorni [supposto] | un errore 5xx scarta subito [doc, regola generale] | il mittente riprova [doc] |
| **Dove stanno i dati** | hosting in Italia, posta da confermare | **USA**, anche scegliendo l'Irlanda per l'invio [doc] | UE [ricerca] | fornitore USA |
| **Cancellazione** | quando vogliamo | email ricevute non cancellabili prima di 30 giorni [doc] | non documentata | non conserva [supposto] |
| **Responsabili GDPR in più** | nessuno | uno, con 22 sub-responsabili indicati negli USA [doc] | nessuno | uno |
| **Sicurezza** | solo connessioni in uscita; una password cifrata nel DB | una chiave API; webhook firmato [doc] | indirizzo web pubblico, senza firma [ricerca] | codice fuori dal repo |
| **Dipendenze nuove** | `imapflow` | nessuna | nessuna | codice Worker |
| **Esito** | **scelta** | **piano B** | scartata | scartata |

**Perché VHosting e non Resend.** Resend è più comodo da programmare: niente password di casella, niente porta 993, nessuna libreria nuova. Ma:
- porta i messaggi dei clienti da un fornitore USA in più, quando Elia ha chiesto meno problemi di privacy;
- lo spam consuma gli stessi 100 messaggi al giorno: in una giornata storta le risposte vere non si leggono;
- le sue «inbox» fanno classificare i messaggi a un servizio di intelligenza artificiale e li tengono finché non si cancellano [doc]. Se si usasse Resend, solo la ricezione semplice, mai le inbox.

Il DPA di Resend è già firmato all'iscrizione, con clausole standard e adesione al DPF [doc]: è utilizzabile, solo meno adatto. **Si passa al piano B se** il portale non riesce a leggere la casella: sottodominio dedicato, solo ricezione, invio sempre con Brevo; il resto del lavoro non cambia.

**Scartati anche:** SMTP in proprio sul VPS (porta 25 aperta a tutti, molta manutenzione) ed email dentro ClickUp (un account gratuito [ricerca], ma si lavorerebbe in ClickUp e non nel portale, e ClickUp avrebbe accesso alla casella).

**Limiti dell'invio.** Brevo gratuito: 300 invii al giorno, non cumulabili [ricerca], **in comune con proforme, copie e CRM**. Superato il limite, se l'email venga rifiutata o messa in coda non è documentato [DA VERIFICARE]. Rimedio: i ticket si fermano a 200 invii al giorno, così le proforme hanno sempre spazio. Le email ricevute non contano.

**Scalabilità [supposto].** Il collo di bottiglia è ClickUp (40 richieste al minuto, #29): con circa 4 richieste per email si smaltiscono una decina di email al minuto, le altre aspettano. Il servizio deve restare a una replica.

### VHosting: cosa risulta

- **Spazio email:** da 2 GB (Low Cost) a 40 GB (Professionale) [doc]. **Invio:** 60 email l'ora [doc], non ci riguarda.
- **Sede dei dati:** hosting in Italia; dove sta la posta non è scritto [doc]. Condizioni: dati nel SEE, DPA allegato [ricerca].
- **Non trovati:** limiti di connessioni IMAP e blocco dopo password errate [DA VERIFICARE]. Si usa una sola connessione e ci si ferma al primo accesso rifiutato.

**Dopo l'ok, Elia nel pannello VHosting (5 minuti, senza mandare password a nessuno):**
1. In «Account email» (cPanel) o «E-mail manager» (DirectAdmin) crea `assistenza@`, spazio almeno 1 GB, password lunga usata solo lì.
2. Nell'email di attivazione del servizio cerca il nome del server IMAP (porta 993, SSL).
3. Da un altro indirizzo scrivi alla casella e apri il sorgente del messaggio nella webmail: c'è una riga `Authentication-Results`? Basta sì o no.

**Dipendenze nuove (le approva Elia):**
- `imapflow` 2.15.3, MIT, Node 20 o superiore, 8 dipendenze dirette [doc]. Farne a meno si può, ma non conviene: vuol dire scrivere a mano un protocollo che legge dati di sconosciuti.
- `postal-mime` 4.3.1, MIT-0, nessuna dipendenza [doc]. **Solo se serve:** IMAP permette di scaricare la sola parte di testo; se basta, non si aggiunge [DA VERIFICARE nel primo pezzo].

## 3. Casi difficili

| Caso | Cosa succede |
|---|---|
| Nessun codice, mittente sconosciuto | «Da smistare»: Elia la collega a un ticket, ne apre uno nuovo o la ignora. Nessun ticket nasce da solo |
| Codice valido ma mittente diverso (un collega) | «Da smistare», con il ticket già suggerito |
| Mittente falsificato | si leggono SPF, DKIM e DMARC da `Authentication-Results`, **solo se scritto dal fornitore della casella** [doc: RFC 8601], e il dominio autenticato deve coincidere col mittente. Se manca o non torna: «Da smistare», segnata «non verificata». Se VHosting non lo scrive [DA VERIFICARE], ogni risposta passa da «Da smistare» col ticket già suggerito: un clic in più |
| Spam | filtro del fornitore; la cartella spam non si legge: Elia la guarda ogni tanto, una risposta vera può finirci |
| Allegati | non si scaricano e non vanno in ClickUp (in linea con #130): nel ticket compare «2 allegati, nella casella». Si aprono dalla posta |
| Contenuto pericoloso | solo testo, mai HTML, immagini o link attivi; lunghezza massima |
| Risposte automatiche e cicli | si ignorano `Auto-Submitted` diverso da «no», mittente di ritorno vuoto e liste [doc: RFC 3834]. **Il portale non risponde mai da solo a un'email ricevuta**, quindi il ciclo non può partire |
| Doppioni | nel commento c'è un'impronta del `Message-ID`. Ordine: controllo, commento, spostamento in «Elaborate». Un riavvio a metà non duplica |
| Email inviata, commento non scritto | avviso «partita, traccia non scritta», senza rinvio |
| **Nota interna inviata per errore** (il rischio più grave) | due riquadri distinti, si apre sempre su «nota interna», destinatario visibile, rotta separata |

## 4. Dati personali

| Dove | Cosa resta |
|---|---|
| Portale e DB | nessun testo né indirizzo: solo RAM durante l'elaborazione. Nel registro solo l'id della task |
| Casella ticket | email e allegati, cancellati dopo 30 giorni (da confermare con l'ok) |
| Brevo | registro e anteprime delle email inviate, secondo la durata impostata nel pannello |
| ClickUp (USA) | il testo di domande e risposte: resta |

**Rischio residuo, da non chiamare «nessun problema»:**
- i testi dei clienti finiscono in ClickUp, negli USA: rischio già accettato (#71), che ora cresce perché il cliente può scrivere qualsiasi cosa, anche password o dati sanitari;
- VHosting è italiana e già tratta la posta: nessun responsabile in più, ma ora anche i ticket; il luogo esatto della posta va chiesto all'assistenza;
- Brevo dichiara i server dei dati nell'UE (Francia, Germania, Belgio) [ricerca]; i sub-responsabili sono [DA VERIFICARE] nel suo DPA;
- la password della casella sta cifrata nel DB: chi ha root sul VPS può leggerla (rischio già accettato, #155).

**A carico di Elia:** copia datata del DPA di VHosting e di Brevo; ticket via email nel registro dei trattamenti e nell'informativa; durata breve di log e anteprime in Brevo (#106). In fondo alle email una riga: «Non inviare password né documenti d'identità».

## 5. Cosa si vedrà

- **Elia:** nel ticket una sola conversazione con tre tipi di messaggio (nota interna, inviata al cliente, ricevuta), il pulsante «Rispondi al cliente», l'elenco «Da smistare» e un avviso nel portale per le nuove risposte. Lo stato del ticket non cambia da solo.
- **Il cliente:** email normali dallo studio, con il codice nell'oggetto. Risponde e basta: nessun accesso, nessun link.
- **Limite:** un ticket gestito direttamente in ClickUp non invia email. È voluto.

## 6. Lavoro, in ordine

1. **Prova della casella:** lettura con una casella finta nei test, poi un comando di prova che Elia lancia sulla casella vera. Conferma accesso IMAP, `Authentication-Results` e lettura del solo testo. Se il portale non riesce a leggere la casella si passa al piano B.
2. **Invio dal ticket:** `assistenza@` come indirizzo di risposta, codice nell'oggetto, commento «inviata al cliente», blocco dei doppi invii, tetto giornaliero. Utile già da solo: le risposte arrivano nella casella.
3. **Lettura:** ogni 2 minuti, riconoscimento, commento «ricevuta», «Da smistare», pulizia dopo 30 giorni. Interruttore spento di default.
4. **Schermate**, revisione di sicurezza e prova con il cliente di test (#221).
5. **Rilascio (Elia):** regola di rete in uscita sulla porta 993, server, utente e password della casella in Impostazioni > Variabili (password cifrata, mai rileggibile), accensione. Nessuna migrazione del DB.

## 7. Domande per Elia

**Ok al piano?** Una sola risposta, che comprende:
- note interne più email vere al cliente (cambia la #126) e la libreria gratuita `imapflow`, con `postal-mime` solo se serve;
- la cancellazione delle email dalla casella dopo 30 giorni: il testo resta in ClickUp, gli allegati si perdono se non li salvi prima.

*Consigliato: sì a tutto.* Dopo l'ok crei la casella con i 3 passi della sezione 2.

## Brief per l'implementatore (dopo il sì)

- **Obiettivo:** pezzi 1-4, uno per volta, ognuno con verdetto del revisore.
- **File:** `src/email-brevo.ts` (`replyTo` facoltativo); nuovi `src/ticket-email.ts` (invio), `src/ticket-posta.ts` (lettura), `src/ticket-riconosci.ts` (regole pure); `src/ticket-clickup.ts` (tipo del messaggio in `conversazione`), `src/api-ticket-ops.ts` (rotte nuove, `messaggi` invariata), `src/ui/ticket.ts`, `src/variabili-guida.ts`, `src/config-store.ts`, `k8s/networkpolicy.yaml`, test.
- **Pattern:** `src/crm-email.ts` (ordine dei controlli, destinatario riletto, esito incerto, registro); `src/fattura-copia.ts` (blocco dei doppi invii); `src/transito.ts` (dati in RAM cifrati).
- **Decisioni:** #29, #54, #59, #75, #97, #106, #112, #126 (da precisare), #130, #140, #145, #161, #186, #210, #221.
- **Criteri di accettazione:**
  - `messaggi` non invia mai email; due clic ravvicinati inviano una sola email;
  - codice senza mittente giusto, mittente diverso, autenticazione assente o falsificata: mai nel ticket da sole;
  - stessa email letta due volte, o riavvio tra commento e spostamento: un solo commento. L'API dà 25 commenti per volta [doc]: il controllo deve leggere anche le pagine precedenti fino alla data dell'email;
  - ClickUp o casella fermi: nessuna perdita, nessun blocco di numerazione, proforme o avvio; risposte automatiche ignorate; nessun invio causato da un'email ricevuta;
  - indirizzi, oggetti, testi e password assenti da DB in chiaro, log, avvisi e registro;
  - «Da smistare» rispetta ruoli e attività (senza attività: solo owner, come #90);
  - typecheck, typecheck:test, test e build OK.
- **Non toccare:** numerazione, SLA, pacchetti ore, email di proforme e copie, migrazioni. **Divieti:** push, push --force, reset --hard, `.env` o segreti, `.claude/`, uscita dal progetto, invii o caselle veri.

## Fonti (2026-12-30)

- Brevo **[doc]:** [ricezione](https://developers.brevo.com/docs/inbound-parse-webhooks), [tentativi](https://developers.brevo.com/docs/retry-mechanism), [invio](https://developers.brevo.com/reference/send-transac-email). **[ricerca]:** [piano gratuito](https://help.brevo.com/hc/en-us/articles/208580669), [luogo dei dati](https://help.brevo.com/hc/en-us/articles/360001005510), [piani secondo un sito terzo](https://superdupr.com/blog/brevo-pricing)
- Resend **[doc]:** [prezzi](https://resend.com/pricing), [limiti](https://resend.com/docs/knowledge-base/account-quotas-and-limits), [ricezione](https://resend.com/docs/dashboard/receiving/introduction), [sottodominio](https://resend.com/docs/dashboard/receiving/custom-domains), [elenco via API](https://resend.com/docs/api-reference/emails/list-received-emails), [tentativi](https://resend.com/docs/webhooks/retries-and-replays), [firma](https://resend.com/docs/webhooks/verify-webhooks-requests), [GDPR](https://resend.com/security/gdpr), [DPA](https://resend.com/legal/dpa), [sub-responsabili](https://resend.com/legal/subprocessors). **[ricerca]:** [email oltre quota](https://resend.com/docs/api-reference/errors)
- Cloudflare **[doc]:** [limiti email](https://developers.cloudflare.com/email-routing/limits/), [domini](https://developers.cloudflare.com/email-service/configuration/domains/), [errori](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/), [limiti Worker](https://developers.cloudflare.com/workers/platform/limits/)
- VHosting **[doc]:** [Low Cost](https://www.vhosting.com/hosting-low-cost/), [Professionale](https://www.vhosting.com/hosting-professionale/), [Email Pro](https://www.vhosting.com/mail-server-dedicato-in-cluster-cloud/), [datacenter](https://www.vhosting.com/datacenter/), [guida cPanel](https://www.vhosting.com/blog/cpanel-di-vhosting-la-guida-completa/), [DirectAdmin](https://www.vhosting.com/blog/antispam-come-configurarlo-su-directadmin/). **[ricerca]:** [condizioni](https://www.vhosting.com/moduli/contratto_condizioni_generali_di_servizio.pdf)
- «+» e catch-all: cPanel **[doc]** [caselle](https://docs.cpanel.net/cpanel/email/manage-email-accounts/), [indirizzo predefinito](https://docs.cpanel.net/cpanel/email/default-address/); DirectAdmin **[ricerca]** [guida di terzi](https://www.knownhost.com/kb/how-to-configure-subaddressing-plusaddressing-in-directadmin/)
- ClickUp: [commenti](https://developer.clickup.com/reference/gettaskcomments) **[doc]**, [email](https://help.clickup.com/hc/en-us/articles/6303747270807) **[ricerca]**
- Librerie **[doc]:** [imapflow](https://github.com/postalsys/imapflow), [postal-mime](https://github.com/postalsys/postal-mime)
- Standard **[doc]:** [RFC 5321](https://www.rfc-editor.org/rfc/rfc5321.txt), [RFC 8601](https://www.rfc-editor.org/rfc/rfc8601.txt), [RFC 3834](https://www.rfc-editor.org/rfc/rfc3834.txt)

# Email dei ticket: piano per l'implementatore

2026-12-31. Approvato da Elia; niente è ancora costruito. Origine delle affermazioni: **[codice]** letto nel repo; **[doc]** documentazione ufficiale; **[ricerca]** solo estratto di ricerca; **[supposto]** ragionamento; **[DA VERIFICARE]** non provato. Le regole marcate **(A)** sono scelte dell'agente, non di Elia.

## Per Elia: serve un Outlook sul server?

No. `imapflow` è una libreria, cioè un pezzo di codice dentro il portale: niente programma di posta, niente archivio. Ogni 2 minuti si collega alla casella con connessione cifrata, legge le email nuove, le copia nel ticket in ClickUp e chiude. Il testo e gli allegati passano solo nella memoria, per il tempo della copia. Sul server restano solo la password della casella, cifrata, e degli identificativi: nessun nome, indirizzo o testo.

Le email originali restano nella casella su VHosting per 30 giorni; testo e allegati restano in ClickUp. Il rischio non è zero: chi avesse i permessi di root sul server potrebbe leggere la password (già accettato, #155).

## 1. Decisioni di Elia

| Tema | Decisione (2026-12-31) |
|---|---|
| Casella | `assistenza@gazzolaelia.it`, già creata. IMAP `mx3.vhostingcloud.com` 993, SMTP stesso server 465, solo TLS con certificato verificato |
| Impostazioni | indirizzo, server e porte dal portale, mai nel codice (#192); password come segreto cifrato |
| Mittenti | solo clienti; gli altri nello spam e mai nel portale |
| Allegati | ammessi, letti e mostrati nel portale |
| Cliente che scrive senza rispondere a un ticket | si apre da solo un ticket nuovo |

**Da precisare in `decisions.md` (archivista):** #126 (non più solo commenti interni, né ticket solo da portale e ClickUp) e #222 (ora confermata). **Nessun conflitto con #130:** riguardava il PDF delle fatture, qui si tratta di file mandati dal cliente.

## 2. Cosa succede a un'email

Si applica la prima riga che corrisponde.

| # | Caso | Esito |
|---|---|---|
| 1 | ClickUp non risponde, elenco clienti vuoto o incompleto, campo email non affidabile | **resta in arrivo**, si riprova; mai nello spam. Avviso dopo 1 ora (A) |
| 2 | Mittente = la casella stessa o il nostro mittente | «Elaborate», nessun ticket (A) |
| 3 | Mittente non cliente né referente | cartella spam, nessuna risposta, niente nel portale |
| 4 | Autenticazione **fallita**: `dmarc=fail`, oppure `spf=fail` senza un DKIM valido del dominio del mittente | come non cliente: spam (A) |
| 5 | Risposta automatica, ricevuta, lista | «Elaborate», nessun ticket; solo un conteggio nel log (A) |
| 6 | Autenticazione **assente o senza esito** (manca l'intestazione, `none`, `softfail`, `temperror`) | «Da smistare», segnata «mittente non verificato» (A) |
| 7 | Indirizzo di più clienti, o solo di un cliente archiviato in ClickUp | «Da smistare» (A) |
| 8 | Codice di un ticket di un **altro** cliente, o codice e intestazioni che indicano ticket diversi | «Da smistare», mai agganciata (A) |
| 9 | Oltre 5 ticket nuovi in un'ora dallo stesso cliente | «Da smistare», un solo avviso (A) |
| 10 | Codice o intestazioni di un ticket del cliente | commento nel ticket (stati: sotto) |
| 11 | Nessun ticket indicato, o codice inesistente | **ticket nuovo** |

**Dettagli delle regole (A):**
- **Clienti e referenti:** conta solo l'indirizzo `From`, normalizzato (`normalizzaEmail`). Il referente (subtask) vale per il cliente padre. Più indirizzi in `From` = riga 6. Il codice nell'oggetto non dà mai fiducia da solo.
- **Elenco clienti completo:** si carica solo se c'è posta, fresco in quel giro, poi si scarta (#65). `pagine()` in `src/clickup.ts` si ferma se `last_page` manca **[codice]**: qui una pagina da 100 senza `last_page` è un errore, altrimenti clienti veri finirebbero nello spam.
- **Autenticazione:** si legge solo la prima `Authentication-Results`, e solo se il nome del server coincide con quello atteso (impostazione): le altre può averle scritte il mittente **[doc: RFC 8601]**. Che VHosting la scriva è **[DA VERIFICARE]** nel pezzo 1. **Se manca sempre, ci si ferma e si decide:** tutto finirebbe in «Da smistare».
- **Automatiche:** `Auto-Submitted` diverso da `no`, `Return-Path: <>`, `List-Id`, `Precedence: bulk/list/junk`, `multipart/report`. Il portale non risponde mai da solo.
- **Stati:** ticket «in attesa cliente» → «in lavorazione». «Risolto» e «chiuso»: domanda 2. Le scadenze SLA scritte non si ricalcolano (#145).
- **Ticket nuovo:** stato «aperto», SLA dalla creazione (#145), attività dal Business del cliente. Se è vuoto: ticket senza Business, senza SLA, visibile solo all'owner (#90), con avviso. `crea` oggi pretende il Business **[codice]**: serve un ingresso interno separato, non una rotta più permissiva.

### Cartelle della casella (nessun dato nel DB)

| Cartella | Contenuto | Cancellazione |
|---|---|---|
| In arrivo | da elaborare | mai |
| Spam (quella della casella) | non clienti | dopo 30 giorni |
| Elaborate | già copiate in ClickUp | dopo 30 giorni |
| Da smistare | casi ambigui | mai da sola; avviso dopo 7 giorni |

- «Da smistare» vive **nella casella**: il portale la legge quando si apre la pagina, solo in RAM. Solo owner: l'attività può non essere nota. Azioni: aggancia a un ticket, apri un ticket, sposta nello spam.
- Un cliente messo nello spam dal filtro di VHosting non arriva al portale: Elia controlla la cartella dalla webmail ogni tanto. Per recuperare un'email basta riportarla in arrivo.

## 3. Niente doppioni, niente perdite

**Nessuna migrazione e nessuna riga nel DB (A):** la prova che un'email è stata copiata sta in ClickUp.

- **Impronta** = SHA-256 di `Message-ID` + mittente + data + oggetto. Se `Message-ID` manca: SHA-256 di tutte le intestazioni.
- È nella **prima riga** del commento o della descrizione, scritta da noi. Si cerca solo lì: il cliente non può falsarla dal testo.
- **Una email alla volta**, in quest'ordine:

| Passo | Ticket nuovo | Risposta |
|---|---|---|
| 1. Già fatta? | si leggono i ticket di quel cliente creati dopo l'arrivo dell'email (di norma nessuno) | si leggono i commenti fino alla data di arrivo |
| 2. Testo | crea la task con l'impronta | (al passo 4) |
| 3. Allegati | uno alla volta, nome `<impronta breve>-<n>-<nome>`; si saltano quelli già presenti | uguale |
| 4. Chiusura | commento con l'esito degli allegati, se ce ne sono | commento con impronta, testo ed esito |
| 5. Conferma | si rilegge la task e si controllano gli allegati | uguale |
| 6. Email | si sposta in «Elaborate» | uguale |

- Caduta in qualunque punto: l'email è ancora in arrivo e il giro dopo riprende dal passo mancante.
- **Attenzione [codice]:** `creaTask` e `aggiungiCommento` ritentano anche dopo un timeout, quindi possono duplicare. Usare `creaTaskLetta` (ritenta solo su 429) e una variante uguale per commenti e allegati.
- Dopo 5 giri falliti sulla stessa email: avviso con il solo codice d'errore; si passa alla successiva e la si ritenta ogni ora.

## 4. Testo

- Si prende `text/plain`; `imapflow` scarica la singola parte già in UTF-8 **[doc]**. Se c'è solo HTML: funzione pura che toglie tag, script, stili e immagini. Nessuna risorsa remota viene mai scaricata.
- **Citazioni:** nelle nostre email c'è la riga «Rispondi sopra questa riga». Si taglia solo da lì in giù e solo se sopra c'è testo; altrimenti si tiene tutto. Dove si taglia si scrive «testo citato omesso».
- Oltre 8.000 caratteri: inizio nel ticket e testo completo come allegato `.txt`.
- La descrizione del ticket va scritta come testo semplice: oggi `corpoTask` usa `markdown_description` **[codice]**, che farebbe interpretare a ClickUp link e immagini del cliente.

## 5. Allegati

| Regola | Valore (A) |
|---|---|
| Archivio | allegati della task ClickUp; sul server solo RAM |
| Ammessi | PDF, JPG, PNG, WebP, HEIC, DOCX, XLSX, PPTX, TXT, CSV, DWG, DXF |
| Rifiutati | tutto il resto: eseguibili, script, HTML, SVG, ZIP, email allegate, Office con macro (`.docm`, `.xlsm`, `vbaProject.bin` dentro il file) e vecchi `.doc`/`.xls`, dove le macro non si escludono |
| Controllo | estensione **e** contenuto reale (primi byte) devono coincidere; il tipo dichiarato non conta |
| Limiti | 10 MB a file, 25 MB e 10 file a email |
| Rifiutato | nel ticket: «allegato rifiutato: nome, motivo; l'originale è nella casella per 30 giorni». Il testo entra lo stesso |
| Nome | ripulito: niente percorsi, caratteri di controllo o di inversione; massimo 120 caratteri |

**Nel portale:** elenco dal campo `attachments` della task **[doc]**. Si apre solo passando dal servizio: id dell'allegato (mai un URL dal browser), ticket nell'ambito dell'utente, guardia `lettura`, task riletta ogni volta.
- **Anteprima** solo per immagini e PDF: tipo deciso da noi, `nosniff`, CSP `default-src 'none'; sandbox`, `frame-ancestors 'self'`. Se il browser non mostra i PDF con `sandbox` **[DA VERIFICARE]**, il PDF resta solo scaricabile: non si allenta l'isolamento.
- **Il resto** (HEIC compreso) solo scaricabile, come `application/octet-stream`. Stesse regole per i file caricati a mano in ClickUp.
- **Scaricamento da ClickUp:** solo https verso gli host degli allegati di ClickUp (elenco chiuso, nomi **[DA VERIFICARE]**), nessun rinvio seguito, tetto di 10 MB. Il token ClickUp non va mandato a quegli host, salvo prova che serva.

**ClickUp, limiti verificati:**
- 1 GB a file, nessun limite di tipo **[doc]**; spazio illimitato nel piano Core, 60 MB nel gratuito **[doc]**. Oltre quota: errore `GBUSED_005` **[doc]** → l'email resta in arrivo, con avviso.
- Caricamento: `POST /task/{id}/attachment`, multipart, campo `attachment` **[doc]**.
- **Gli URL possono essere pubblici.** Senza l'opzione «Private Attachment Links» chi ha il link apre il file: scelta voluta, confermata dallo staff ClickUp nel 2024. L'opzione è su tutti i piani e fa scadere i link dopo un'ora **[doc: changelog 2021]**. Se sia già accesa è incerto: le fonti si contraddicono **[ricerca]**. **Va accesa prima della ricezione vera**, ma potrebbe rompere il flusso n8n «auto_invia copia fattura», che usa i PDF di `doc-allegati` (#111.3) **[DA VERIFICARE]**.

**Memoria:** il pod ha un tetto di 256 MiB **[codice]**. Un'email e un allegato alla volta, al massimo 2 scaricamenti insieme, limiti di `imapflow` abbassati (di fabbrica 1 GB **[doc]**). Picco stimato 30-40 MB **[supposto]**: si misura; se il servizio supera 200 MB si propone a Elia 384 MiB.

**Rischio residuo:** nessun antivirus nel portale. Un PDF o un DOCX dannoso può passare: è come riceverlo per posta. VHosting dichiara antivirus e antispam sulla casella **[doc]**.

## 6. Invio

- **Un'interfaccia sola:** `ClienteEmail` di `src/email-brevo.ts`, con `replyTo` e intestazioni facoltative. Il resto del codice non sa chi spedisce.
- Codice `[T-<id>]` nell'oggetto; destinatario riletto dalla scheda; esito incerto mai rimandato da solo; blocco dei doppi clic; commento «Inviata al cliente» con l'id del messaggio.
- **Il rischio più grave è una nota interna spedita per errore:** riquadri distinti, si apre sempre su «Nota interna», destinatario visibile, rotta separata. `messaggi` non invia mai.
- Un commento che inizia con le nostre diciture («Ricevuta dal cliente», «Inviata al cliente») è rifiutato dalla rotta delle note.

### Brevo o SMTP della casella (domanda 1: il piano resta Brevo finché Elia non sceglie)

| | Brevo (oggi) | SMTP di VHosting |
|---|---|---|
| Limite | 300 al giorno **[ricerca]**, in comune con proforme e copie | 60 l'ora **[doc]**, separato |
| Chi vede i messaggi | un fornitore in più | solo chi ha già la casella |
| Risposte agganciate | intestazioni standard non ammesse **[doc]** | `Message-ID` e `In-Reply-To` nostri **[DA VERIFICARE]** |
| DNS | niente da cambiare | VHosting dichiara SPF, DKIM e DMARC automatici **[doc]**; nel DNS del dominio **[DA VERIFICARE]**. SPF resta un solo record con entrambi |
| Recapito | servizio specializzato | IP condivisi dell'hosting **[supposto]**: si prova con Gmail e Outlook |
| Libreria | nessuna | `nodemailer` 11.4.1, MIT-0, nessuna dipendenza **[doc]**; correzioni di sicurezza recenti, quindi da tenere aggiornata; mai configurarla con un URL |
| Rete | 443, già aperta | 465 da aprire |
| Log | registro e anteprime da limitare (#106) | log del fornitore; nessuna copia in «Inviati» se non la scriviamo noi |

**Raccomandazione:** SMTP della casella **solo per i ticket**; proforme e copie restano su Brevo.

**Resend, in una riga per Elia:** farebbe lo stesso lavoro con un fornitore USA in più e 100 email al giorno comprese quelle ricevute; ci si passa solo se la prova mostra che il portale non riesce a leggere la casella.

**Allegati in uscita:** pezzo a parte (pezzo 6). Servono caricamento dal browser, controlli e limiti propri; intanto si mandano dalla webmail.

## 7. Librerie, rete, costi

| Voce | Esito |
|---|---|
| `imapflow` 2.15.3 | MIT, Node ≥ 20, 8 dipendenze, uscita il 29/12/2026 **[doc]**. **Approvata col piano.** Versione esatta e `npm audit` |
| `postal-mime` 4.3.1 | MIT-0, nessuna dipendenza, mantenuta **[doc]**. **Non serve:** `imapflow` dà struttura, singole parti e testo decodificato; `postal-mime` lavora sull'email intera, quindi più RAM |
| Connessione | si apre e si chiude a ogni giro; porte ammesse solo 993 e 465; `rejectUnauthorized` sempre vero; log della libreria spento |
| Password rifiutata | ci si ferma subito con un avviso, fino a un nuovo salvataggio: evita il blocco della casella |

**Richieste a ClickUp** (40 al minuto, #29; corsia in secondo piano):

| Operazione | Richieste [supposto dal codice] |
|---|---|
| Giro senza posta | 0 |
| Giro con posta, una volta sola | circa 5-8 (clienti, ticket, campi) |
| Ticket nuovo senza allegati | 1-2 |
| Risposta senza allegati | 3-6, secondo quanti commenti ha il ticket |
| Ogni allegato | +1, più 2 in tutto per chiusura e conferma |

Massimo 10 email a giro; le altre aspettano nella casella.

**Impostazioni nuove** (gruppo «Posta dei ticket», nome semplice e (i), #210). Prefisso `POSTA_`, perché le vecchie `TICKET_*` sono da togliere dal server:

| Nome | Valore |
|---|---|
| `POSTA_INDIRIZZO`, `POSTA_IMAP_HOST`, `POSTA_IMAP_PORTA` | senza valori predefiniti nel codice |
| `POSTA_SMTP_HOST`, `POSTA_SMTP_PORTA` | solo con la scelta SMTP |
| `POSTA_PASSWORD` | segreto |
| `POSTA_SERVER_AUTENTICAZIONE` | nome del server atteso in `Authentication-Results` |
| `POSTA_RICEZIONE`, `POSTA_INVIO` | `spenta` (predefinito), `prova`, `attiva`: due interruttori distinti |
| `POSTA_INDIRIZZO_PROVA` | in `prova` si elabora solo questo mittente e si scrive solo a lui; **le altre email non si toccano né si spostano** |

## 8. Pezzi di lavoro

Uno per volta, ognuno con verdetto del revisore. Test sempre con casella e ClickUp finti.

| # | Pezzo e file | Fatto quando |
|---|---|---|
| 1 | **Lettura di prova.** `src/posta-imap.ts`, voci in `src/config-store.ts`, `src/variabili-guida.ts`, `src/config.ts`; prova in sola lettura dal portale (`src/integrazioni.ts`, #100); `k8s/networkpolicy.yaml` | la prova dice: accesso riuscito, cartelle trovate, `Authentication-Results` presente e nome del server. Non sposta, non segna come letto, non mostra indirizzi. Certificato non valido o porta diversa: rifiuto. Password errata: un solo tentativo |
| 2 | **Regole pure.** `src/posta-regole.ts` (mittente, autenticazione, automatiche, codice, testo, citazioni, impronta), `src/posta-allegati.ts` (tipi e nomi) | un test per ogni riga della sezione 2 e per ogni tipo rifiutato; intestazione falsa sotto quella vera; codice di un altro cliente; HTML con script; testo sotto la citazione non perso |
| 3 | **Ricezione.** `src/posta-ricezione.ts`, `src/clickup.ts` (carica allegato, commento senza ritentativi, elenco completo, descrizione semplice), `src/ticket-clickup.ts` (ingresso interno), `src/index.ts` (giro ogni 2 minuti) | riavvio simulato dopo **ogni** passo della sezione 3: un solo ticket, un solo commento, nessun allegato doppio. ClickUp giù o pagina mancante: nessuna email spostata. Casella giù: numerazione, proforme e avvio non toccati. In `prova` le altre email restano intatte |
| 4 | **Portale.** `src/api-ticket-ops.ts`, `src/ui/ticket.ts`: conversazione con tre tipi di messaggio, allegati, «Da smistare», avviso di nuova risposta | allegato di un ticket fuori ambito: 404; HTML e SVG mai mostrati; «Da smistare» solo owner; tastiera e lettore di schermo come nel resto |
| 5 | **Invio.** `src/ticket-email.ts`, `src/email-brevo.ts` (e `src/email-smtp.ts` se Elia sceglie SMTP), rotta separata | due clic = una email; `messaggi` non invia mai; in `prova` parte solo verso l'indirizzo di prova; esito incerto non rimandato |
| 6 | **Allegati in uscita**, solo se Elia lo vuole | da progettare |

**Pattern da seguire:** `src/crm-email.ts` (ordine dei controlli, esito incerto, registro), `src/fattura-copia.ts` (doppi invii, file solo in RAM), `src/clienti-pagamenti.ts` (campi affidabili, cliente ambiguo), `src/api-proforme.ts` (anteprima isolata), `pianificatore.ogni` in `src/index.ts`.

**Criteri validi per tutti i pezzi:** nessun indirizzo, oggetto, testo, nome di file o password in DB in chiaro, log, avvisi, registro o Telegram (l'indirizzo della casella e quello di prova sono impostazioni); registro con `servizio:posta`, id della task e conteggi; typecheck, typecheck:test, test e build OK; picco di memoria misurato nel pezzo 3.

**Decisioni:** #29, #54, #59, #65, #74-#76, #90, #96-#98, #112, #126, #130, #138-#145, #186, #192, #210, #221, #222.
**Non toccare:** numerazione, regole SLA, pacchetti ore, email di proforme e copie, `migrations/`.
**Divieti:** push, push --force, reset --hard; `.env` e segreti; `.claude/`; uscire dal progetto; caselle, email o ClickUp veri.

## 9. Cosa fa Elia

1. Rilascio con la regola di rete per la porta 993 (e 465 se sceglie SMTP).
2. In Impostazioni > Variabili: indirizzo, server, porta e password della casella. La password non va mandata in chat.
3. Lancia la prova di lettura e riporta l'esito.
4. In ClickUp, Security & Permissions > Advanced: accende i link privati degli allegati, poi controlla che n8n mandi ancora una copia fattura.
5. Ricezione su `prova` con un proprio indirizzo messo nella scheda del cliente di test (#221): ticket nuovo, risposta, allegato buono, allegato rifiutato. Poi invio su `prova`. Solo dopo `attiva`, uno alla volta.
6. Privacy (#71): ticket e allegati via email nel registro dei trattamenti e nell'informativa; DPA di VHosting. In fondo alle email: «Non inviare password né documenti d'identità».

## 10. Domande per Elia

1. **Le risposte ai ticket partono dalla casella stessa (SMTP) o da Brevo?** Consigliato: dalla casella, solo per i ticket. Comporta la libreria gratuita `nodemailer` e la porta 465 in uscita. Serve solo per il pezzo 5: gli altri possono partire.
2. **Un cliente risponde a un ticket già finito: che si fa?** Consigliato: se è «risolto» torna «in lavorazione»; se è «chiuso» si apre un ticket nuovo che cita il vecchio. Effetto: anche un semplice «grazie» riapre un risolto, e se la scadenza è passata risulta in ritardo. Serve per il pezzo 3.
3. **L'elenco dei file ammessi va bene?** Consigliato: sì, con DWG e DXF e senza ZIP, perché il contenuto di uno ZIP non viene controllato. Se i clienti di visual mandano spesso ZIP, dillo.

## Fonti (2026-12-30 e 31)

- **ClickUp:** [allegati](https://developer.clickup.com/docs/attachments), [caricamento](https://developer.clickup.com/reference/createtaskattachment), [lettura task](https://developer.clickup.com/reference/gettask), [prezzi](https://clickup.com/pricing), [link privati, changelog](https://feedback.clickup.com/changelog/private-attachments-now-available-on-all-plans), [staff sugli URL pubblici](https://feedback.clickup.com/feature-requests/p/security-attachments-are-completely-public-need-private-attachments); [guida ai link privati](https://help.clickup.com/hc/en-us/articles/29573846451991-Private-Attachment-Links) solo [ricerca], pagina non leggibile
- **Librerie:** imapflow [client](https://imapflow.com/docs/api/imapflow-client), [lettura](https://imapflow.com/docs/guides/fetching-messages), [versioni](https://github.com/postalsys/imapflow/releases); [postal-mime](https://github.com/postalsys/postal-mime/releases); nodemailer [SMTP](https://nodemailer.com/smtp), [versioni](https://github.com/nodemailer/nodemailer/releases)
- **VHosting:** [piano Professionale](https://www.vhosting.com/hosting-professionale/), [record DNS](https://www.vhosting.com/blog/record-dns-sicurezza-guida-dominio-ed-email/). Il piano di Elia può essere un altro **[DA VERIFICARE]**
- **Brevo:** [invio](https://developers.brevo.com/reference/send-transac-email), [piano gratuito](https://help.brevo.com/hc/en-us/articles/208580669) [ricerca]. **Resend:** [prezzi](https://resend.com/pricing), [limiti](https://resend.com/docs/knowledge-base/account-quotas-and-limits), [GDPR](https://resend.com/security/gdpr)
- **Standard:** [RFC 8601](https://www.rfc-editor.org/rfc/rfc8601.txt), [RFC 3834](https://www.rfc-editor.org/rfc/rfc3834.txt)

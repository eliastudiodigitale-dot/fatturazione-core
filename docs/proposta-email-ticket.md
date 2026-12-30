# Email al cliente dai ticket: proposta

2026-12-30. Solo analisi, niente è stato costruito. Legenda: **[codice]** letto nel repo, **[doc]** documentazione ufficiale (link in fondo), **[supposto]** ragionamento, **[DA VERIFICARE]** non provato.

## In breve

**Raccomandazione: opzione A, solo uscita con Brevo.** Il cliente riceve le email senza iscriversi a niente. Se risponde, la risposta arriva in una casella che Elia legge già. L'opzione B (risposte dentro il ticket) si valuta dopo qualche settimana d'uso.

**Decisione da cambiare:** la #126 dice «risposte come commenti interni» per la prima versione. Per fare A serve la conferma di Elia.

## Com'è oggi [codice]

- Creare un ticket crea una task in ClickUp e, se scelto, collega il cliente. Nessuna email (`src/ticket-clickup.ts`, `crea`).
- Ogni messaggio scritto nel ticket è un commento interno, sempre (`src/api-ticket-ops.ts`, rotta `messaggi`; `src/ui/ticket.ts`).
- Il dettaglio del ticket legge già l'email dalla scheda cliente.
- L'invio con Brevo esiste già per proforme, copie di fattura e CRM (`src/email-brevo.ts`, `src/crm-email.ts`): dati solo in memoria, esito incerto segnalato, nessun dato nei log.
- **Manca l'indirizzo di risposta** (Reply-To). Il mittente in uso è un «noreply» (da STATO): oggi, se un cliente risponde, Elia rischia di non vederlo.

**Nel frattempo:** dalla scheda cliente nel CRM si può già inviare un'email singola. Non resta traccia nel ticket, solo un commento sulla scheda cliente.

## Le due opzioni

| | A. Solo uscita | B. Uscita ed entrata |
|---|---|---|
| Per Elia | casella «Avvisa il cliente» all'apertura e alla risoluzione, pulsante separato «Scrivi al cliente» | come A, più le risposte dentro il ticket |
| Per il cliente | riceve conferma, risposte e «risolto»; risponde a una casella normale | uguale, ma la risposta entra nel ticket |
| Costo | 0 € nel piano gratuito, entro i limiti | non confermato, vedi sotto |
| DNS | nessun record nuovo se il dominio è già autenticato in Brevo | due record MX su un sottodominio dedicato |
| Superficie esposta | nessuna nuova | un indirizzo pubblico nuovo, oppure la password di una casella |
| Lavoro | 3 pezzi | i 3 di A più altri 4 |

### Limiti di Brevo

- Piano gratuito: 300 invii al giorno, non cumulabili [doc]. **Sono in comune con proforme, copie e CRM** [supposto: stesso account]. Se la copia nascosta conta come un invio in più: [DA VERIFICARE].
- Il piano gratuito aggiunge il marchio «Sent with Brevo» [doc]; se vale anche per le email transazionali è [DA VERIFICARE] guardando una proforma già inviata.
- Il registro e le anteprime si conservano senza limite se non si cambia nulla. In Settings > Transactional emails > Retention rules si può scegliere da 1 mese in su e «Never store previews» [doc].
- L'invio senza pixel di apertura è solo per Enterprise [doc].
- Ricezione (inbound parsing): esiste [doc], ma **non ho trovato conferma che sia nel piano gratuito** [DA VERIFICARE con l'assistenza Brevo].

### B, le due strade

1. **Brevo inbound.** Due record MX su un sottodominio diverso dal dominio che invia [doc]. Brevo manda ogni email al portale con una chiamata web. Le protezioni documentate sono credenziali fisse e lista di indirizzi IP; una guida di terzi dice che non c'è firma, a differenza di Stripe. Serve un percorso nuovo nell'ingress.
2. **Casella dedicata.** Il servizio la legge ogni pochi minuti. Servono una casella (costo secondo il fornitore), la sua password tra le Variabili, probabilmente una dipendenza nuova e una regola di rete in uscita.

In entrambe chiunque può scrivere all'indirizzo. Il campo «Da» si falsifica: non basta per attribuire un messaggio a un cliente.

## Dati personali (#59, #106)

| Dove | Cosa passa | Cosa resta |
|---|---|---|
| Portale | indirizzo, oggetto, testo | niente: solo memoria |
| DB | id della task, tipo di email | solo questo, nel registro operazioni |
| ClickUp | testo inviato, come commento | resta (unica fonte, #59) |
| Brevo | indirizzo, oggetto, testo | registro e anteprime, secondo la durata impostata |
| Casella di Elia | risposte del cliente ed eventuale copia nascosta | resta |

Con B, Brevo riceve anche ciò che scrive il cliente, allegati compresi, che possono contenere password o documenti. La durata di conservazione delle email ricevute non è documentata nella pagina letta [DA VERIFICARE].

## Rischi e rimedi

| Rischio | Rimedio |
|---|---|
| **Commento interno inviato per errore** (il più grave) | due riquadri distinti con colori diversi; si apre sempre su «interno»; rotta separata; conferma con destinatario visibile; i vecchi commenti non si inviano mai |
| Doppio invio | un invio alla volta per ticket; prima di conferma e «risolto» si controlla se il commento di invio c'è già; se Brevo non risponde si segnala «esito incerto» e non si riprova da soli |
| Email inviata, commento in ClickUp fallito | si avvisa «email partita, traccia non scritta», senza rinviare |
| Troppe email | niente email dalle modifiche in blocco; nessuna email per cambi di priorità, assegnatario o piano |
| Spam | dominio autenticato (DKIM e DMARC); testo semplice |
| Mittente falsificato | DMARC protegge il dominio; con B il contenuto in arrivo si segna sempre «non verificato» |
| Cliente sbagliato | l'indirizzo si legge dalla scheda al momento dell'invio e non si scrive a mano |
| Risposte automatiche in ciclo (solo B) | ignorare i messaggi automatici e mettere un tetto per ticket |

**Limite di A:** le email partono solo dalle azioni nel portale. Un ticket creato o risolto direttamente in ClickUp non avvisa nessuno. È voluto: niente invii a sorpresa.

## DNS

Per A: in Brevo > Domains controllare che il dominio risulti autenticato (codice Brevo, DKIM, DMARC). Se lo è, nessuna modifica. Per B: due MX (`inbound1.sendinblue.com` priorità 10, `inbound2.sendinblue.com` priorità 20) **solo sul sottodominio**. Metterli sul dominio principale bloccherebbe la posta normale.

## Lavoro in pezzi

**A:** (1) indirizzo di risposta e testi delle tre email; (2) invio dal ticket con blocco dei doppi e traccia in ClickUp; (3) interfaccia e prove.
**B, in più:** (4) ricezione e autenticazione; (5) abbinamento sicuro al ticket, con un codice non indovinabile nell'indirizzo; (6) allegati, spam e risposte automatiche; (7) DNS, ingress o rete, e rilascio.

Nessuna migrazione per A.

## Domande per Elia

1. **Va bene partire con A** e cambiare la #126? *Consigliato: sì.*
2. **Dove devono arrivare le risposte dei clienti?** *Consigliato: l'email dello studio già salvata in Impostazioni > Fatturazione.*
3. **Conferma di apertura e «risolto»: automatiche o con una casella da spuntare?** *Consigliato: casella visibile, già spuntata se il cliente ha un'email.*
4. **Copia nascosta all'amministrazione anche per i ticket?** *Consigliato: no, il testo resta già nel ticket.*
5. **Chi può scrivere ai clienti?** Oggi le email del CRM sono di owner e amministrazione, i ticket di owner e assistenza. *Consigliato: chi gestisce i ticket.*

Da controllare in Brevo: dominio autenticato e durata di registro e anteprime.

## Brief per l'implementatore (solo A, dopo il sì di Elia)

- **Obiettivo:** tre email dal ticket (apertura, messaggio, risolto) al cliente collegato.
- **File:** `src/email-brevo.ts` (campo facoltativo per `replyTo`), nuovo `src/ticket-email.ts`, `src/api-ticket-ops.ts` (nuova rotta `POST /ticket/:ref/email`), `src/ui/ticket.ts`, collegamento in `src/dashboard-api.ts` e `src/index.ts`, test.
- **Pattern:** `src/crm-email.ts` per ordine dei controlli, destinatario riletto, errori, esito incerto, registro e commento; `src/fattura-copia.ts` per il blocco dei doppi invii.
- **Decisioni:** #59, #75, #97, #106, #112, #126 (da precisare), #140 e #145 (la bozza non è aperta: la conferma parte quando si apre), #186.
- **Criteri di accettazione:**
  - la rotta `messaggi` non invia mai email; un test lo prova;
  - senza cliente, senza email valida o senza Brevo non parte nulla e il ticket resta creato;
  - bozza e modifiche in blocco: nessuna email;
  - due clic ravvicinati: una sola email;
  - indirizzo, oggetto e testo assenti da DB, log, avvisi e registro;
  - il commento in ClickUp distingue «inviato al cliente» da «interno»;
  - typecheck, typecheck:test, test e build OK.
- **Da verificare prima:** se Brevo offre una chiave contro i doppi invii. La pagina cita `IdempotencyKey` solo in un esempio, senza spiegarla.
- **Non toccare:** calcolo SLA, pacchetti ore, migrazioni, email di proforme e copie.
- **Divieti:** push, push --force, reset --hard, `.env` o segreti, `.claude/settings*.json`, `.claude/hooks/`, uscita dalla cartella del progetto, invii veri.

## Fonti

- Invio: https://developers.brevo.com/reference/send-transac-email
- Ricezione: https://developers.brevo.com/docs/inbound-parse-webhooks
- Protezione delle chiamate: https://developers.brevo.com/docs/secured-webhooks e, per l'assenza di firma (terzi), https://hookdeck.com/webhooks/platforms/guide-to-brevo-webhooks-features-and-best-practices
- Letti solo come estratto dalla ricerca, non per intero: limiti del piano gratuito https://help.brevo.com/hc/en-us/articles/208580669, conservazione https://help.brevo.com/hc/en-us/articles/4415743225746, dominio https://help.brevo.com/hc/en-us/articles/12163873383186

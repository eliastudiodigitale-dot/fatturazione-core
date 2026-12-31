# Webhook Stripe e GoCardless: controllo e prova senza fatture

2026-12-30. Solo analisi: niente è stato provato sui servizi veri. Legenda: **[codice]** letto nel repo, **[doc]** documentazione ufficiale (link in fondo), **[supposto]** ragionamento, **[DA VERIFICARE]** non provato.

## In breve

- **Una prova sicura esiste** per tutti e due, secondo il codice: un evento vero e firmato, di un tipo che il portale ignora. Non crea fatture e non usa numeri.
- **L'elenco vuoto non vuol dire per forza guasto.** Compare qualcosa solo se, dopo la creazione della destinazione, succede uno degli eventi scelti.
- **Se il webhook Stripe non arriva, il portale non recupera il pagamento: il controllo giornaliero lo segnala soltanto.** Per GoCardless c'è anche un recupero automatico, ma parziale.
- **Adesso:** solo il passo 1 e i controlli delle impostazioni. Le prove dei passi 2 e 3 dopo aver tolto i documenti di prova. Mai `invoice.paid`, `payment_intent.succeeded` o `payments / paid_out`.

## Passo 1. Il portale risponde? (nessun rischio)

Dal **Mac**, nel Terminale, da qualunque cartella. Sono due richieste senza firma: il portale le rifiuta prima di registrare qualsiasi cosa [codice, `src/app.ts`].

```
curl -s -o /dev/null -w "Stripe: %{http_code}\n" -X POST -H "content-type: application/json" -d '{}' https://gestione.gazzolaelia.it/webhooks/stripe
curl -s -o /dev/null -w "GoCardless: %{http_code}\n" -X POST -H "content-type: application/json" -d '{}' https://gestione.gazzolaelia.it/webhooks/gocardless
```

**Qui il rifiuto è la risposta giusta: Stripe 400, GoCardless 498.** Vuol dire: indirizzo raggiungibile, chiavi presenti, servizio non bloccato. Non dice se la chiave webhook è quella giusta: per quello servono i passi 2 e 3.

## Passo 2. Stripe

### Controlla la destinazione

1. Apri https://dashboard.stripe.com/webhooks e in alto scegli **l'organizzazione**, non un singolo account. Modalità **live**, non test o sandbox.
2. Apri la destinazione del portale e controlla:

| Voce | Valore giusto |
|---|---|
| Indirizzo | `https://gestione.gazzolaelia.it/webhooks/stripe` |
| Ambito | «Account nella tua organizzazione» |
| Formato | **Saliente** (snapshot), non Leggero: il Leggero dà 400 [codice della libreria] |
| Stato | attiva |
| Eventi | `invoice.paid`, `payment_intent.succeeded`, `charge.refunded`, `charge.dispute.created`, `credit_note.created`, `invoice.marked_uncollectible` |

3. Le consegne si vedono nella scheda **«Consegne evento»** («Event deliveries») della destinazione.

**Perché l'organizzazione:** con la chiave `sk_org_` il portale deve sapere quale account ha incassato. Un pagamento arrivato da una destinazione del singolo account non ha questo dato: il portale risponde 200, ma **non emette la fattura** e avvisa «evento senza account» [codice, `src/stripe.ts`]. Se trovi due destinazioni verso il portale, una di organizzazione e una di account, fermati e chiedi.

### La prova

1. In Fatturazione segna l'ultimo numero di fattura.
2. Nella destinazione aggiungi **un solo** evento: `coupon.created`. Lascia gli altri.
3. Entra nell'account di reti, in live, e crea un coupon «PROVA WEBHOOK», 1%, senza codice promozionale. Non applicarlo a nessuno.
4. Torna nella destinazione dell'organizzazione, «Consegne evento», e aggiorna. Deve comparire `coupon.created` con **200**.
5. Cancella il coupon e togli `coupon.created` dalla destinazione.
6. Ricontrolla Fatturazione: stesso ultimo numero.

**Cosa succede nel portale [codice]:** controlla la firma, registra l'id dell'evento, risponde 200, vede un tipo che non usa, lo segna elaborato e svuota il contenuto. Non arriva mai alla parte che riserva i numeri. Nel DB resta una riga tecnica con il solo id. Nessun avviso.

`coupon.created` esiste [doc]; che sia selezionabile in una destinazione di organizzazione è [DA VERIFICARE]. Se non c'è, fermati: non sostituirlo con un evento di pagamento.

## Passo 3. GoCardless

### Controlla l'endpoint

1. Entra nel pannello **live** (non sandbox) > Developers.
2. L'endpoint deve avere indirizzo `https://gestione.gazzolaelia.it/webhooks/gocardless` ed essere attivo.
3. Le consegne si vedono nell'elenco dei webhook, in Developers. Cliccando una riga si vedono la richiesta e la nostra risposta.

Gli eventi non si scelgono: la documentazione letta non prevede un filtro. Il portale crea la fattura solo con `payments / paid_out` (#26) e ignora il resto, tranne storni e rimborsi, che danno un avviso.

### La prova

1. Segna l'ultimo numero di fattura.
2. Developers > **Send test webhook**. Scegli l'endpoint del portale.
3. Risorsa **`mandates`**, azione **`created`**. Rileggi prima di inviare.
4. Aggiorna l'elenco, apri il webhook: deve esserci **204**.
5. Ricontrolla Fatturazione: stesso ultimo numero.

**Cosa succede [codice, `src/gocardless.ts`]:** la risorsa non è `payments`, quindi l'evento è chiuso subito, senza leggere pagamenti né numeri.

**Da non scegliere mai:**

| Scelta | Effetto |
|---|---|
| `payments / paid_out` con un pagamento vero | **può creare una fattura vera** |
| `payments / paid_out` con un id inventato | nessuna fattura, ma l'evento resta in coda e si ritenta ogni 5 minuti fino a 30 giorni |
| `refunds`, `charged_back` e simili | falso avviso «valutare nota di credito» |

La documentazione non dice se lo strumento c'è anche nel pannello live [DA VERIFICARE]. Se non c'è, **per GoCardless non esiste oggi una prova sicura della chiave**: resta il passo 1 e si aspetta un evento vero. La prova in sandbox non serve: usa un'altra chiave.

> La guida `docs/guida-dopo-0.2.6.md`, parte 3, dice di non usare «Send test webhook». È una prudenza giusta per i pagamenti; con `mandates / created` il codice non emette nulla. La guida va precisata.

## Cosa significa ogni risposta

| Risposta | Significato | Cosa fare |
|---|---|---|
| Stripe **200**, GoCardless **204** | firma giusta, evento ricevuto. Non dice che la fattura è stata creata | niente; per i pagamenti veri guarda Fatturazione e Avvisi |
| Stripe **400** | chiave webhook sbagliata, o formato Leggero | ricopia il segreto `whsec_` di quella destinazione nel portale |
| GoCardless **498** | chiave webhook sbagliata. **GoCardless non riprova** [doc] | ricopia il secret di quell'endpoint |
| GoCardless **400** | firma giusta ma contenuto non leggibile | chiedi |
| **401** | il portale non lo usa qui | l'indirizzo è sbagliato, o risponde altro |
| **404** | percorso sbagliato, oppure manca una delle due chiavi (API o webhook) | controlla indirizzo e Variabili |
| **429** | troppe richieste in un minuto | aspetta |
| **503** | servizio bloccato, o in riavvio dopo un salvataggio. Nulla registrato | guarda gli Avvisi, riprova dopo un minuto |

## Evento per evento [codice]

| Evento | Cosa fa il portale | Va bene come prova? |
|---|---|---|
| `invoice.paid`, `payment_intent.succeeded` | può creare fattura e numero | **no** |
| Gli altri quattro eventi Stripe della tabella | avviso «valutare nota di credito» | no, falso allarme |
| Stripe di altro tipo | ignorato, 200 | **sì** |
| Stripe in test o sandbox | altra chiave, quindi 400 | no, non prova la chiave vera |
| Reinvio di un evento già ricevuto | stesso id: 200, non rielaborato | sì, se ne esiste uno |
| Reinvio di un evento **mai** ricevuto | come nuovo: può creare la fattura | **no** |

Oggi, con l'elenco vuoto, non c'è niente di sicuro da reinviare.

## Perché l'elenco può essere vuoto

In ordine di probabilità [supposto]:

1. **Nessun evento di quel tipo** da quando la destinazione esiste. Quelli precedenti non vengono mandati.
2. **Livello sbagliato:** guardi un account, ma la destinazione è nell'organizzazione, o il contrario.
3. **Modalità sbagliata:** test o sandbox invece di live.
4. **Destinazione disattivata.** Stripe non rimanda gli eventi nati mentre era spenta [doc].
5. Filtro o periodo nell'elenco.

**Come distinguere:** se nella pagina Eventi di Stripe c'è un `invoice.paid` live successivo alla creazione della destinazione, ma nessuna consegna, la configurazione è sbagliata. Se in Fatturazione, filtro Origine, ci sono già fatture «Stripe» o «GoCardless», in passato almeno un pagamento è stato elaborato.

## Se il webhook non arriva

**Stripe: nessun recupero nel portale, solo l'avviso** (vedi sotto). La riconciliazione che recupera guarda solo GoCardless [codice, `src/riconciliazione.ts`]. Stripe riprova per 3 giorni in live; dal pannello si può reinviare a mano entro 15 giorni [doc]. Dopo, la fattura non nasce da sola.

**GoCardless: recupero ogni giorno alle 6.** Il portale cerca i pagamenti `paid_out` **creati** negli ultimi 7 giorni e senza fattura, e la crea [codice]. Due punti deboli:

- conta la data di creazione, non quella del versamento. Con festività, o con addebiti programmati in anticipo, possono passare più di 7 giorni e il pagamento sfugge [supposto]. Le tempistiche SEPA indicano circa 4 giorni lavorativi [doc, estratto];
- se il servizio è spento o bloccato alle 6, quel giorno può saltare.

GoCardless riprova anche da solo, 9 tentativi in tutto, ma non dopo un 498 [doc].

**Evento ricevuto ma non elaborato** (per esempio ClickUp fermo): resta in coda e si ritenta ogni 5 minuti per 30 giorni. Appena passa, crea la fattura.

## Controllo giornaliero dei pagamenti senza fattura

Solo avviso, solo lettura [codice, `src/controllo-pagamenti.ts`]. Gira una volta al giorno, dopo la riconciliazione delle 6. Mai provato con i servizi veri [DA VERIFICARE].

- **Cosa legge:** gli eventi che il webhook riceverebbe (Stripe `GET /v1/events`, per ogni account; GoCardless `GET /events` dei pagamenti `paid_out`), tra 14 giorni e 2 ore fa, e li confronta con i documenti e con gli eventi ricevuti.
- **Da quando:** mai prima del primo dato del servizio (primo documento non storico o primo webhook ricevuto); senza dati, dal primo controllo.
- **Avviso** (solo portale, mai Telegram): per servizio e attività, con id del pagamento, id dell'evento e data. Lo stesso pagamento non si ripete (finché l'avviso resta, 90 giorni). «già ricevuto» = l'evento è arrivato ma la fattura non c'è: rimandarlo non serve.
- **Permesso Stripe:** la chiave deve leggere anche **Events**. Senza, c'è l'avviso «non ha il permesso» [DA VERIFICARE: nome del permesso per la chiave di organizzazione].
- **Se non riesce** (rete, troppe pagine: più di 2000 eventi Stripe per account o 10000 GoCardless) per due giorni di fila, c'è un avviso. Il 403 avvisa subito.
- **Cosa non vede:** i pagamenti fatturati a mano risultano «senza fattura» (controlla prima di rimandare); un incasso segnato senza evento non compare.
- **Rimandare l'evento è sicuro rispetto ai doppioni del portale** (stesso id evento e stesso riferimento del documento), **non** rispetto a una fattura fatta a mano.

## Attenzione al 31 dicembre

Le prove dei passi 1, 2 e 3 non toccano i numeri. Ma una fattura nuova può nascere **da sola**, anche senza prove:

- un pagamento vero che arriva da Stripe o GoCardless;
- il recupero GoCardless delle 6 del mattino, anche per un pagamento che hai già fatturato a mano;
- un evento rimasto in coda.

Se succede prima di togliere i documenti di prova, la fattura finta non è più l'ultima e `togli-prova.sh` si ferma (#211). **Quindi: prima togli i documenti di prova, poi fai le prove dei passi 2 e 3.** Subito prima di togliere, controlla che l'ultimo numero di fattura sia ancora quello che ti aspetti.

## Miglioramenti proposti (da decidere, non fatti)

1. **Recupero Stripe** che emette da solo (oggi c'è solo l'avviso del controllo giornaliero).
2. **GoCardless:** finestra più ampia di 7 giorni, per esempio 30. Prima va contato cosa troverebbe: potrebbe fatturare pagamenti già gestiti a mano.
3. **Nel portale:** «ultimo webhook ricevuto il…» per ciascun servizio.

## Domande per Elia

1. Nella destinazione Stripe leggi «organizzazione» o il nome di un account?
2. Da quando esistono le due destinazioni, hai incassato qualcosa in live? Se sì, la fattura c'è in Fatturazione?
3. Vuoi che, oltre ad avvisare, il portale crei da solo la fattura mancante di Stripe? *Consigliato: no, per ora solo avviso (già fatto).*

## Fonti

- Stripe: https://docs.stripe.com/webhooks, https://docs.stripe.com/workbench/event-destinations, https://docs.stripe.com/events/manage-webhook-endpoints, https://docs.stripe.com/api/events/types
- GoCardless: https://docs.gocardless.com/docs/api-reference/webhooks, https://docs.gocardless.com/docs/developer-resources/testing-webhooks-dashboard
- Tempi SEPA (solo estratto dalla ricerca): https://support.gocardless.com/hc/articles/211536409

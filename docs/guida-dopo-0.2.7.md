# Guida dopo il rilascio 0.2.7

Per Elia. Si parte quando `rilascio.sh` (punto 3 di `docs/deploy.manifest.md`) è finito con `ESITO: OK`.
I nomi tra «virgolette» sono quelli che vedi sullo schermo. `[DA VERIFICARE]` = mai provato sui servizi veri: controllalo mentre lo fai.

## 1. Rilascio

Tutto in `docs/deploy.manifest.md`. Il popup OTP è già installato: non rilanciarlo.

## 2. Prova delle proforme

Si fa col progetto `CAIO` e il cliente `Charles Prova`, che tieni in ClickUp come dati di test.

**Attenzione.** «Approva e invia» usa il numero vero successivo (oggi il 18) e manda davvero l'email.

- Falla solo quando non aspetti pagamenti Stripe o GoCardless: se nasce una fattura vera in mezzo, quella finta non si toglie più.
- Falla tutta di seguito e nello stesso anno. Dal 1 gennaio non premere «Inviata SDI» su una proforma di prova del 2026.

### Prima

1. n8n «auto_pro-forma» spento.
2. `Charles Prova` ha in «email lavoro» una **tua** email.
3. Impostazioni > Variabili: «Proforme dal portale» acceso. «Numero alle fatture da ClickUp» spento per la prova (se era acceso, segnatelo).
4. Fatturazione: scrivi l'ultimo numero di proforma e di fattura.
5. Se `CAIO` non compare tra le proforme da approvare, o risulta «Proforma già creata», in ClickUp togli le spunte «pf-creata» e «proforma» e mettilo nello stato «da creare pf».

### I passi

1. «Proforme da approvare»: `CAIO` deve comparire. Se non c'è, premi «Crea proforma» in «Bozze da creare».
2. «Anteprima»: la prima riga, quella del progetto, è **senza importo**; le righe sotto e il totale come prima. Fin qui nessun numero è usato.
3. «Approva»: si apre la finestra con il totale e le note. Scrivi una nota e premi «Approva e invia». Guarda i passi avanzare; puoi annotare quanto ci mette [DA VERIFICARE].
4. Compare «Proforma 18/2026 approvata. Email inviata.» **Scrivi il numero.** Controlla:
   - l'email è arrivata da sola, con il PDF; la nota è nell'email, non nel PDF;
   - in Fatturazione lo stato è subito «Da pagare»;
   - in ClickUp, «proforme e fatture», la task è in «pf inviata» con cliente e progetto collegati [DA VERIFICARE], e nessuna automazione ha fatto altro [DA VERIFICARE].
5. Se invece l'email non parte: «Riprova email», o la sezione «Email da riprovare». Se dice che forse è partita, controlla prima su Brevo.
6. In «Approvate, da incassare e fatturare» la riga ha «Annulla» e «Segna come pagata». **Non premere «Annulla»** se vuoi arrivare alla fattura: annulla la proforma e quel numero non torna libero.
7. «Segna come pagata»: lascia la data di oggi e conferma. Lo stato diventa «Pagato».
8. Prima di continuare apri la sessione root sul VPS (comando in `docs/deploy.manifest.md`) e controlla che non sia arrivata una fattura vera.
9. «Inviata SDI», data di oggi. Segna solo numero, data e stato: allo SDI non parte nulla. **Scrivi il numero della fattura.**

### Pulizia

1. In ClickUp **cancella** (non archiviare) **solo** le task dei documenti in «proforme e fatture». Il progetto `CAIO` e il cliente `Charles Prova` restano.
2. **VPS, da root.** Ordine: anno, proforma, fattura, nota di credito. Metti i numeri veri che hai scritto; qui un esempio con 18 e 10:

   ```
   cd /root && bash /root/fatturazione/0.2.7/togli-prova.sh 2026 18 10
   ```

   Se hai emesso anche una nota di credito, aggiungi il suo numero in fondo (e cancella anche la sua task). Se non hai premuto «Inviata SDI», lascia solo anno e proforma.
3. Controlla quello che mostra e scrivi `TOGLI`. Il servizio si ferma per circa un minuto. Deve finire con «ESITO: OK togli-prova: …».
4. Se cade il collegamento, per rileggere l'esito (**VPS, da root**):

   ```
   cd /root && bash /root/fatturazione/0.2.7/togli-prova.sh esito
   ```

5. Riaccendi «Numero alle fatture da ClickUp», se era acceso.

Se lo script scrive `FERMO`, `PARZIALE` o `SCONOSCIUTO`, non correggere numeri a mano: incollami tutto.

## 3. «Esci»

Un clic dal menu utente, senza conferme: compare «Uscita in corso…» e poi «Sei uscito dal portale.». Controlla:

- premendo «Accedi» chiede password e codice;
- il tasto indietro del browser non mostra dati.

Quanto tempo ci mette con Keycloak vero, e che la sessione si chiuda anche lì (console Keycloak, realm `p-gestione` > Sessions), sono [DA VERIFICARE].

## 4. Menu attività nelle Variabili

Impostazioni > Variabili: l'attività di ripiego di Stripe e quella di GoCardless sono ora menu con i nomi. Controlla che mostrino l'attività giusta; non serve salvare. Un valore che non corrisponde a nessuna attività è scritto com'è, con «non è un’attività del portale».

## 5. Webhook Stripe e GoCardless

Controlli e prove senza fatture: `docs/webhook-stripe-gocardless.md`.

## 6. Copia delle chiavi

La copia in `/root/fatturazione-chiavi` contiene segreti. Cancellala solo dopo qualche giorno senza problemi **e** dopo un webhook vero riuscito. **VPS, da root:**

```
shred -u /root/fatturazione-chiavi/secret-prima-*.yaml
```

Dopo, non si può più ripristinare il Secret da quella copia.

## 7. Ritorno alla 0.2.6

Solo se la 0.2.7 non va. Prima risolvi tutte le «Email da riprovare»: la 0.2.6 le considera già inviate. **VPS, da root:**

```
bash /root/fatturazione/0.2.7/ritorno.sh
```

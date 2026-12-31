# Guida dopo il rilascio 0.2.8

Per Elia. Si parte quando `rilascio.sh` (`docs/deploy.manifest.md`) è finito con `ESITO: OK`. Prove col progetto `CAIO` e il cliente `Charles Prova`.

**Attenzione.** «Approva e invia» usa il numero vero successivo e manda davvero l'email. Falla quando non aspetti pagamenti Stripe o GoCardless.

## 1. Prima

1. n8n «auto_pro-forma» spento; in `Charles Prova` «email lavoro» è una **tua** email; «Proforme dal portale» acceso.
2. Se `CAIO` non è in «Gestione proforme» né in «Bozze da creare», leggi il motivo sotto le bozze e fai quello che dice.

3. Stripe, pagina Chiavi API dell'**organizzazione**: la chiave usata dal portale deve avere **Events: lettura** (se non l'hai già fatto).

Il portale controlla una volta al giorno, verso le 6, se ci sono pagamenti Stripe o GoCardless incassati senza fattura, e in quel caso scrive un avviso in «Avvisi». Legge soltanto: non crea fatture. Senza il permesso Events parte l'avviso «Controllo dei pagamenti senza fattura non eseguito», ma il resto funziona.

## 2. Prove

1. Menu «Gestione proforme». In «Bozze da creare» ci sono solo progetti con il pulsante attivo; quelli a metà sono scritti sotto. Se `CAIO` è lì, «Crea proforma»: la bozza deve sparire da sola.
2. «Anteprima»: segna i secondi. Chiudi e riaprila subito: deve essere quasi immediata.
3. «Approva», poi «Apri anteprima» dentro la finestra: scrivi prima una nota, apri, premi «Torna ad Approva». La nota deve esserci ancora.
4. «Approva e invia»: segna i secondi. Controlla l'email e in ClickUp la task in «pf inviata», con «pf-creata» spuntata e «proforma» tolta.

I tempi dipendono da ClickUp, Gotenberg e Brevo veri: quelli provati finora sono solo simulati [DA VERIFICARE].

## 3. Tempi (VPS, da root)

Sola lettura. Dopo le prove, poi incollami tutto: non contiene nomi, importi né id.

```
bash /root/fatturazione/0.2.8/tempi-proforme.sh
```

## 4. Pulizia

1. In ClickUp **cancella** (non archiviare) **solo** le task dei documenti in «proforme e fatture».
2. **VPS, da root**, con anno e numero veri (esempio con la proforma 18):

   ```
   cd /root && bash /root/fatturazione/0.2.8/togli-prova.sh 2026 18
   ```

   Con fattura e nota di credito di prova aggiungi i loro numeri, in quest'ordine.
3. Controlla quello che mostra e scrivi `TOGLI`.
4. In ClickUp, su `CAIO`, togli «pf-creata» (e «proforma» se spuntata) e rimettilo in «da creare pf».

Se lo script scrive `FERMO`, `PARZIALE` o `SCONOSCIUTO`, non correggere numeri a mano: incollami tutto.

## 5. Ritorno alla 0.2.7 (VPS, da root)

Solo se la 0.2.8 non va.

```
bash /root/fatturazione/0.2.8/ritorno.sh
```

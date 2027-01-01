# Guida dopo il rilascio 0.2.9

Si parte quando il rilascio è finito con `ESITO: OK`. La prova è **la prima proforma vera**, non `CAIO`: nessun numero consumato per prova, niente pulizia.

**Rischio.** «Approva e invia» assegna il numero vero e manda l'email al cliente. Se compare «Il progetto è cambiato: riapri l’anteprima», riapri e riprova: nessun numero consumato.

Se qualcosa si interrompe dopo, **prima riprova**, con lo stesso numero: «Riprova email» se la proforma è approvata ma l'email non è partita, altrimenti di nuovo «Approva». Se l'email potrebbe essere partita, controlla prima su Brevo. «Annulla» solo se il documento è sbagliato: il numero non si riusa e un'email già inviata non si richiama.

**Numero.** È del 2027. Nel riepilogo del rilascio (prima del `SI`): senza la riga `contatore proforma 2027`, sarà la 1/2027; con `contatore proforma 2027 = N`, la successiva a N. Se in ClickUp c'è già un numero 2027 più alto, il portale si ferma e avvisa.

## Passi

1. «Gestione proforme», apri l'anteprima (sempre, prima di approvare): righe e totale devono essere giusti.
2. «Approva», poi «Approva e invia».
3. Controlla l'email e il PDF, e in ClickUp la task in «pf inviata», con «pf-creata» spuntata e «proforma» tolta.
4. Facoltativo, sola lettura (VPS, da root), poi incollami tutto:

```
cd /root && bash /root/fatturazione/0.2.9/tempi-proforme.sh
```

## Appendice: solo se hai usato CAIO

In ClickUp **cancella** (non archiviare) le task dei documenti di prova in «proforme e fatture», poi (VPS, da root) sostituisci `<anno>` (2027) e `<proforma>` coi numeri veri:

```
cd /root && bash /root/fatturazione/0.2.9/togli-prova.sh <anno> <proforma>
```

Controlla quello che mostra e scrivi `TOGLI`. Se scrive `FERMO`, `PARZIALE` o `SCONOSCIUTO`, non correggere numeri a mano: incollami tutto. Poi in ClickUp, su `CAIO`, togli «pf-creata» e rimettilo in «da creare pf».

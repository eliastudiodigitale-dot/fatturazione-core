# Rilascio 0.2.4 di fatturazione-core

Lo esegue solo Elia, dal Mac. **Un passo alla volta**: lancia il comando, copia tutto l'output in chat, aspetta la risposta. Se l'esito non è quello atteso, fermati.

Si parte dalla 0.2.3 in produzione. Cambia solo il programma: **nessuna migrazione**, nessuna modifica a configurazione o segreti. La guida del rilascio 0.2.0 è in `docs/rilascio-0.2.0.md` (storico, non eseguire).

**Questa guida e le modifiche agli script non sono mai state eseguite sul VPS** [DA VERIFICARE]: leggi ogni output.

## Cosa aspettarsi dopo
- In Fatturazione: stati raggruppati, filtri a pulsanti, pulsante "Aggiorna", e i numeri doppi di ClickUp in elenco con l'etichetta "Numero doppio".
- Circa 5 minuti dopo l'avvio può arrivare **un messaggio Telegram** con i promemoria già dovuti (proforme da incassare, documenti da inviare allo SDI).
- La 0.2.4 non cambia le sessioni, quindi non è previsto un nuovo accesso (resta l'OTP di sempre).
- I valori salvati dal portale in Impostazioni > Variabili prevalgono su `k8s/app.yaml`.
- Il servizio continua a inserire da ClickUp i documenti che mancano: **le righe inserite non si cancellano**, per questo il backup del passo 6 è obbligatorio.

## Regole
- Terminale del Mac, **WireGuard acceso**, **Docker Desktop acceso** (per il passo 3). Il VPS chiede la password di `sudo`, anche più volte.
- **Dal passo 3 al passo 7 niente commit, pull o modifiche nella cartella del progetto**: l'immagine preparata vale solo per quel commit.
- Scegli un momento senza emissioni.
- Non rilasciare a ridosso delle 6 di mattina (ora della riconciliazione giornaliera).

## 1. Push
Invia a GitHub i commit del rilascio (il rilascio parte solo da lì). Se trova file sensibili si ferma.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi
```

## 2. Confrontare la configurazione
Sola lettura: la configurazione del cluster contro `k8s/app.yaml`. Stampa solo nomi, mai valori.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/confronta-config.sh
```

Atteso: `voci uguali: ...` e `ESITO: OK confronto (sola lettura)`. Se compare `solo nel cluster`, `solo nel repo` o `valore diverso`, incolla l'output e aspetta.

## 3. Preparare l'immagine
Collegamento al VPS (se la chiave ha una password la chiede subito), test, immagine, invio, protezione. Il servizio in funzione non cambia. Ci vogliono parecchi minuti.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.4 prepara
```

Atteso: `ESITO: OK prepara 0.2.4 (commit ...), immagine protetta`. Se si ferma nei test o nella build, incolla l'output.

### Solo se è caduto l'invio
Se test e build erano passati e si è fermato dopo (invio, import o protezione), lo script stampa questo comando. Rimanda l'immagine già costruita senza rifare i test; si ferma se l'immagine non porta il commit di oggi. Atteso: `ESITO: OK invia 0.2.4 (commit ...)`.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.4 invia
```

## 4. Controllare
Sola lettura: stesso commit, immagine nuova e immagine in funzione presenti e protette, segreti presenti.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.4 controlla
```

Atteso: `ESITO: OK controlla 0.2.4`. Se un'immagine non è protetta, lo script stampa il comando per proteggerla.

## 5. Annotare i documenti
Sola lettura: ultimi numeri, conteggi per stato e righe prese da ClickUp, da confrontare dopo.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/documenti.sh
```

## 6. Backup fresco (obbligatorio)
```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh
```

Atteso: `ESITO: OK backup ...`. Con `KO` non andare avanti.

## 7. Applicare
Il servizio si ferma per circa un minuto. Lo script chiede di scrivere `SI`.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.4 applica
```

Atteso: cinque verifiche `OK`, `salvata in ...`, `{"pronto":true}`, `HTTP 200` per Keycloak, `ESITO: OK applica 0.2.4`.

- Si ferma **prima** di `== applico i manifest`: il servizio non è cambiato, non c'è nulla da annullare.
- `ESITO: PARZIALE`: il servizio è attivo ma il login no. Non tornare indietro, incolla tutto.
- `FERMO PER LA NUMERAZIONE`: vedi sotto. **Non** tornare indietro.
- `ESITO: SCONOSCIUTO` o collegamento caduto: non fare altro, incolla tutto.

## 8. Verificare
```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh
```

Atteso: pod `Running`, `{"pronto":true}`, `ESITO: OK verifica`. Poi entra in `https://gestione.gazzolaelia.it/dashboard`. Le righe nuove entrano circa 5 minuti dopo l'avvio: ricarica la pagina.

## Se è fermo per la numerazione
Il servizio è installato ma non è pronto (`/readyz` 503) e nel log c'è `modalità bloccata` con un motivo come `contatore 2026|fattura = 9 < massimo trovato 12`: esiste un numero 12 che il contatore non conosce.

**Non tornare alla versione precedente**: quel numero potrebbe non vederlo ed emettere un doppione.

1. Controlla in ClickUp e presso l'Agenzia delle Entrate che il 12 sia vero. Il contatore può solo salire: non si corregge all'indietro.
2. Se è un errore di battitura, correggilo in ClickUp. Il servizio ricontrolla ogni minuto e riparte da solo.
3. Se è vero, controlla prima in ClickUp i campi `d-fattura`, `Anno` e `d-documento` della task (se l'anno è sbagliato correggilo lì, perché il contatore non si può riabbassare), poi riallinea. Usa il comando che lo script ha stampato, uno per ogni coppia anno e tipo (questo è un esempio):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/riallinea.sh 2026 fattura 12
```

4. Dopo un minuto lancia la verifica:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh
```

Altri casi, senza riallineo e senza ritorno:
- `controllo contatori fallito`: database o ClickUp non raggiungibili; il servizio ritenta da solo. Aspetta, poi `verifica.sh`.
- `FORZA_BLOCCO`: il blocco è acceso a mano nella configurazione. Incolla l'output.

## Ritorno alla versione di prima
Solo se la 0.2.4 non va e **non** è ferma per la numerazione. La versione di prima è la **0.2.3**: usa lo stesso database, quindi si rimette solo l'immagine. **Mai la 0.2.1 o più vecchie**: non conoscono le righe prese da ClickUp e creerebbero task doppie.

Con la 0.2.3 cambiano due cose:
- un testo fiscale salvato con un a capo risulta **non compilato** (in Impostazioni > Fatturazione va riscritto su una riga);
- lo stato di ClickUp "pagato" **non è riconosciuto** (riconosce solo "pagata").

### a) Guardare il log
Sola lettura. Se vedi `modalità bloccata` o `controllo contatori fallito`, fermati qui.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform logs deployment/fatturazione-core --tail=50'
```

### b) Rimettere l'immagine precedente
La versione si legge dal salvataggio fatto da `applica`.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'P=$(sed -n "s/^[ -]*image: *\([^ ]*fatturazione-core:[0-9][0-9.]*\) *$/\1/p" "$(cat ~/rilascio-fatturazione/0.2.4.backup)/deployment.yaml" | head -n 1) && [ -n "$P" ] && sudo k3s kubectl -n platform set image deployment/fatturazione-core app="${P##*/}"'
```

### c) Attendere che riparta

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s && sudo k3s kubectl -n platform get deployment fatturazione-core -o wide'
```

Atteso: `READY 1/1` con l'immagine 0.2.3.

## Lezioni del 2026-12-24
- **Immagini protette.** Sopra il 70% di disco il kubelet cancella le immagini non in uso: è successo a quella appena importata. `prepara` la protegge; `controlla` e `applica` controllano anche quella in funzione. Non togliere la protezione alla versione precedente finché serve per tornare indietro.
- **Keycloak, ruoli.** Se il portale risponde `forbidden` (`ruolo_mancante` nel log): in Keycloak, realm `p-gestione` > Clients > `p-gestione` > Client scopes > `p-gestione-dedicated` > Scope, controlla **Full scope allowed** (oppure che ci sia un mapper dei ruoli del realm con **Add to ID token**). Poi in Client scopes > **Evaluate**, scegli l'utente e apri **Generated ID token**: deve contenere `realm_access.roles` con il ruolo.
- **n8n.** Prima di spegnere un flusso, in **Executions** controlla che non ci siano esecuzioni in attesa (**Waiting**) di quel flusso: falle finire o annullale, poi spegni.

## Riferimenti
- Immagine costruita sul Mac e importata in k3s, senza registry (#23). Deployment `Recreate` con una replica.
- Salute: `/healthz` (vivo), `/readyz` (503 = database non raggiungibile o servizio bloccato).
- `verifica-007.sh` lanciato a mano controlla anche lo stato delle attività: dà `KO` se heyciar è stato riacceso dal portale. `applica` non guarda quel punto.

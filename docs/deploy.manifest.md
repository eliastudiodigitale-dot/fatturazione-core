# Rilascio 0.2.1 di fatturazione-core (solo codice)

Lo esegue solo Elia, dal Mac. **Un passo alla volta**: lancia il comando, copia tutto l'output in chat, aspetta la risposta. Se l'esito non è quello atteso, fermati.

Si parte dalla 0.2.0 in produzione. Cambia solo il programma: **nessuna migrazione, nessuna modifica a configurazione o segreti**. La guida del rilascio 0.2.0 è in `docs/rilascio-0.2.0.md` (storico, non eseguire).

**Questa guida e le modifiche agli script non sono mai state eseguite sul VPS** [DA VERIFICARE]: leggi ogni output.

## Regole
- Terminale del Mac, **WireGuard acceso**, **Docker Desktop acceso** (per il passo 2). Il VPS chiede la password di `sudo`, anche più volte.
- **Dal passo 2 al passo 6 niente commit, pull o modifiche nella cartella del progetto**: l'immagine preparata vale solo per quel commit.
- Scegli un momento senza emissioni.

## 1. Push
Invia a GitHub i commit del rilascio (il rilascio parte solo da lì). Se trova file sensibili si ferma.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi
```

## 2. Preparare l'immagine
Test, immagine, invio al VPS, protezione. Il servizio in funzione non cambia. Ci vogliono parecchi minuti.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.1 prepara
```

Atteso: `ESITO: OK prepara 0.2.1 (commit ...), immagine protetta`. Se si ferma, rifai questo passo.

## 3. Controllare
Sola lettura: stesso commit, immagine nuova e immagine in funzione presenti e protette, segreti presenti.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.1 controlla
```

Atteso: `ESITO: OK controlla 0.2.1`. Se un'immagine non è protetta, lo script stampa il comando per proteggerla.

## 4. Annotare i documenti
Sola lettura: ultimi numeri e documenti, da confrontare dopo.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/documenti.sh
```

## 5. Backup fresco
```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/backup-fresco.sh
```

Atteso: `ESITO: OK backup ...`. Con `KO` non andare avanti.

## 6. Applicare
Il servizio si ferma per circa un minuto. Lo script chiede di scrivere `SI`.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.1 applica
```

Atteso: quattro verifiche `OK`, `salvata in ...`, `{"pronto":true}`, `HTTP 200` per Keycloak, `ESITO: OK applica 0.2.1`.

- Si ferma **prima** di `== applico i manifest`: il servizio non è cambiato, non c'è nulla da annullare.
- `ESITO: PARZIALE`: il servizio è attivo ma il login no. Non tornare indietro, incolla tutto.
- `FERMO PER LA NUMERAZIONE`: vedi sotto. **Non** tornare indietro.
- `ESITO: SCONOSCIUTO` o collegamento caduto: non fare altro, incolla tutto.

## 7. Verificare
```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh
```

Atteso: pod `Running`, `{"pronto":true}`, `ESITO: OK verifica`. Poi entra in `https://gestione.gazzolaelia.it/dashboard`.

## Se è fermo per la numerazione
Il servizio è installato ma non è pronto (`/readyz` 503) e nel log c'è `modalità bloccata` con un motivo come `contatore 2026|fattura = 9 < massimo trovato 12`: esiste un numero 12 che il contatore non conosce.

**Non tornare alla 0.2.0**: quel numero potrebbe non vederlo ed emettere un doppione.

1. Controlla in ClickUp e presso l'Agenzia delle Entrate che il 12 sia vero. Il contatore può solo salire: non si corregge all'indietro.
2. Se è un errore di battitura, correggilo in ClickUp. Il servizio ricontrolla ogni minuto e riparte da solo.
Prima di riallineare controlla in ClickUp i campi `d-fattura`, `Anno` e `d-documento` della task: se l'anno è sbagliato correggilo lì, perché il contatore non si può riabbassare.

3. Se è vero, riallinea. Usa il comando che lo script ha stampato, uno per ogni coppia anno e tipo (questo è un esempio):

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
Solo se la 0.2.1 non va e **non** è ferma per la numerazione. Si rimette solo l'immagine precedente: il database non si tocca.

Prima guarda il log (sola lettura). Se vedi `modalità bloccata` o `controllo contatori fallito`, fermati:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo k3s kubectl -n platform logs deployment/fatturazione-core --tail=50'
```

Poi torna indietro. La versione si legge dal salvataggio fatto da `applica`:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'P=$(sed -n "s/^[ -]*image: *\([^ ]*fatturazione-core:[0-9][0-9.]*\) *$/\1/p" "$(cat ~/rilascio-fatturazione/0.2.1.backup)/deployment.yaml" | head -n 1) && [ -n "$P" ] && sudo k3s kubectl -n platform set image deployment/fatturazione-core app="${P##*/}" && sudo k3s kubectl -n platform rollout status deployment/fatturazione-core --timeout=300s && sudo k3s kubectl -n platform get deployment fatturazione-core -o wide'
```

Atteso: `READY 1/1` con l'immagine precedente.

## Lezioni del 2026-12-24
- **Immagini protette.** Sopra il 70% di disco il kubelet cancella le immagini non in uso: è successo a quella appena importata. `prepara` la protegge; `controlla` e `applica` controllano anche quella in funzione. Non togliere la protezione alla versione precedente finché serve per tornare indietro.
- **Keycloak, ruoli.** Se il portale risponde `forbidden` (`ruolo_mancante` nel log): in Keycloak, realm `p-gestione` > Clients > `p-gestione` > Client scopes > `p-gestione-dedicated` > Scope, controlla **Full scope allowed** (oppure che ci sia un mapper dei ruoli del realm con **Add to ID token**). Poi in Client scopes > **Evaluate**, scegli l'utente e apri **Generated ID token**: deve contenere `realm_access.roles` con il ruolo.
- **n8n.** Prima di spegnere un flusso, in **Executions** controlla che non ci siano esecuzioni in attesa (**Waiting**) di quel flusso: falle finire o annullale, poi spegni.

## Riferimenti
- Immagine costruita sul Mac e importata in k3s, senza registry (#23). Deployment `Recreate` con una replica.
- Salute: `/healthz` (vivo), `/readyz` (503 = database non raggiungibile o servizio bloccato).
- `verifica-007.sh` lanciato a mano controlla anche lo stato delle attività: dà `KO` se heyciar è stato riacceso dal portale. `applica` non guarda quel punto.

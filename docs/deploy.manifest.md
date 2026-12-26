# Rilascio 0.2.5 di fatturazione-core

Lo esegue solo Elia: **un comando sul Mac e uno sul VPS**, da una sessione già aperta come root (#208). Nessuna password di `sudo`.
Si parte dalla 0.2.4 in produzione. Si applica la **migrazione 013** (solo un permesso: lanciando il rilascio la approvi e la applichi).

**Gli script nuovi non sono mai stati eseguiti sul VPS** [DA VERIFICARE]: leggi l'output; se l'esito non è `OK`, incollalo.

## Aprire la sessione root sul VPS (dal Mac)
Con WireGuard acceso. Una sola password, all'apertura; i comandi "VPS, root" qui sotto si incollano in questa finestra.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo -i'
```

## Prima di cominciare
- **In ClickUp nessuna task deve avere la casella fattura spuntata e `nr-fattura` vuoto.**
- WireGuard e Docker Desktop accesi. Un momento senza emissioni, non a ridosso delle 6 di mattina.
- Al primo giro il servizio nuovo scrive nel database totale e data letti in ClickUp: le differenze che esistono già si applicano tutte insieme (il rilascio fa prima il backup).

## 1. Push (Mac)
Invia a GitHub i commit del rilascio (il rilascio parte solo da lì). Se trova file sensibili si ferma.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi
```

## 2. Preparare e caricare (Mac)
Controlli, test, build, immagine, caricamento sul VPS. Non cambia nulla di ciò che gira. Ci vogliono parecchi minuti; il Mac resta sveglio.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.5
```

Atteso: `ESITO: OK pacchetto 0.2.5 ...` e, sotto, **il comando da lanciare sul VPS**.
Se cade solo il caricamento (i test erano passati):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.5 invia
```

## 3. Rilasciare (VPS, root)
Incolla il comando stampato dal Mac (contiene l'impronta del pacchetto: copia proprio quello).
Fa i controlli, mostra un riepilogo e chiede **una sola volta** `SI`. Poi: backup verificato, migrazione 013 e verifiche, copia della configurazione attuale, applica, attesa di `/readyz`, verifica e fotografia dei documenti. Il servizio si ferma per circa un minuto.

Dopo `SI` il lavoro va avanti anche se cade il collegamento. **Ctrl-C non ferma il lavoro**: chiude solo quello che vedi. Per rileggere l'esito:

```
bash /root/fatturazione/0.2.5/rilascio.sh esito
```

| Esito | Che cosa fare |
|---|---|
| `OK` | finito: entra in `https://gestione.gazzolaelia.it` |
| `FERMO (prima di cambiare)` | il servizio non è cambiato: sistema il motivo scritto e rilancia `bash /root/fatturazione/0.2.5/rilascio.sh` |
| `FERMO PER LA NUMERAZIONE` | **non** tornare indietro: segui i passi stampati |
| `PARZIALE` | manifest applicati ma qualcosa non va: segui quello che dice, incolla l'output |
| `SCONOSCIUTO` | non fare altro, incolla l'output |

Se dice che la configurazione del cluster è diversa da quella del rilascio, mostra i nomi delle voci. Solo se le differenze sono volute:

```
bash /root/fatturazione/0.2.5/rilascio.sh --accetto-differenze
```

## Ritorno alla 0.2.4 (VPS, root)
Solo se la 0.2.5 non va. Rimette tutta la configurazione salvata (immagine e prontezza insieme) e, se `CLICKUP_TOKEN` è stato tolto dal Secret, la rimette prima. Si rifiuta se il servizio è fermo per la numerazione. Non va mai sotto la 0.2.4.

```
bash /root/fatturazione/0.2.5/ritorno.sh
```

La migrazione 013 **resta applicata**: è solo il permesso di aggiornare totale e data, che la 0.2.4 non usa.

## Dopo il rilascio
1. Nel portale, Impostazioni > Variabili: inserisci le chiavi e controlla che risultino funzionanti.
2. Tema della finestra dell'OTP (riavvia Keycloak: **tutti** i login fermi per qualche minuto):
```
bash /root/fatturazione/0.2.5/keycloak-tema/installa.sh
```
3. Togliere dal server le chiavi già salvate nel portale:
```
bash /root/fatturazione/0.2.5/togli-chiavi-server.sh
```
4. Pulire i vecchi dati dei clienti dal database (conta, chiede `PULISCI`, fa il backup, cancella, controlla):
```
bash /root/fatturazione/0.2.5/pulizia.sh
```
I dati cancellati **restano nei backup**: nei dump sul VPS (30 giorni, tolti dal primo backup dopo la scadenza), compreso quello fatto prima di pulire, e nelle copie cifrate su B2. Su B2 il blocco dura 30 giorni ma la chiave non può cancellare: senza una regola di scadenza sul bucket le copie restano [DA VERIFICARE nella console Backblaze].

5. Togliere i documenti di prova (#211): prima **cancella la task in ClickUp** (cancellata, non archiviata), poi indica anno, numero della proforma e, se c'è, della fattura. I numeri qui sotto sono un esempio:
```
bash /root/fatturazione/0.2.5/togli-prova.sh 2026 18 10
```
Toglie solo documenti nati dal portale (mai quelli presi da ClickUp o arrivati da n8n), solo se sono ancora gli ultimi numeri assegnati e la task non esiste più; se nel frattempo è arrivato un documento vero si rifiuta. Chiede `TOGLI`.

Anche per questi l'ultimo esito si rilegge con `esito` (per esempio `bash /root/fatturazione/0.2.5/pulizia.sh esito`).

## Riferimenti
- Immagine costruita sul Mac e importata in k3s, senza registry (#23). Deployment `Recreate` con una replica.
- Salute: `/healthz` (vivo; dalla 0.2.5 è anche la prontezza del pod), `/readyz` (503 = database non raggiungibile o numerazione ferma).
- Il pacchetto sta in `/root/fatturazione/0.2.5`; configurazione salvata, registri ed esiti in `/root/fatturazione/stato/0.2.5`.
- **Keycloak, ruoli.** Se il portale risponde `forbidden` (`ruolo_mancante` nel log): realm `p-gestione` > Clients > `p-gestione` > Client scopes > `p-gestione-dedicated` > Scope, controlla **Full scope allowed** (oppure un mapper dei ruoli del realm con **Add to ID token**).
- La guida del rilascio 0.2.0 è in `docs/rilascio-0.2.0.md` (storico, non eseguire).

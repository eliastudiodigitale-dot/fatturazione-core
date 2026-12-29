# Rilascio 0.2.6 di fatturazione-core

Lo esegue solo Elia: **un comando sul Mac, uno sul VPS** da una sessione già aperta come root (#208), poi **il comando del popup OTP**. Prima di tutto il push.
Si parte dalla 0.2.5 in produzione. **Nessuna migrazione nuova.** Contiene: popup OTP nativo al posto del riquadro, filtri di Fatturazione a scelta multipla, nomi e istruzioni (i) delle Variabili.

**Gli script nuovi non sono mai stati eseguiti sul VPS, e quello del popup mai su un Keycloak vero** [DA VERIFICARE]: leggi l'output; se l'esito non è `OK`, incollalo.

## Aprire la sessione root sul VPS (dal Mac)
Con WireGuard acceso. Una sola password, all'apertura; i comandi "VPS, root" qui sotto si incollano in questa finestra.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo -i'
```

## Prima di cominciare
- **In ClickUp nessuna task deve avere la casella fattura spuntata e `nr-fattura` vuoto.**
- WireGuard e Docker Desktop accesi. Un momento senza emissioni, non a ridosso delle 6 di mattina.
- Tieni a portata di mano il telefono: per il popup servono due codici diversi (amministratore di `master` e il tuo utente del portale).

## 1. Push (Mac)
Invia a GitHub i commit del rilascio (il rilascio parte solo da lì). Se trova file sensibili si ferma.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi
```

## 2. Preparare e caricare (Mac)
Controlli, test, build, immagine, caricamento sul VPS. Non cambia nulla di ciò che gira. Ci vogliono parecchi minuti; il Mac resta sveglio.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.6
```

Atteso: `ESITO: OK pacchetto 0.2.6 ...` e, sotto, **il comando da lanciare sul VPS**.
Se cade solo il caricamento (i test erano passati):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.6 invia
```

## 3. Rilasciare (VPS, root)
Incolla il comando stampato dal Mac (contiene l'impronta del pacchetto: copia proprio quello).
Fa i controlli, elenca i nomi delle voci delle Variabili che non si leggono più (solo informazione), mostra un riepilogo e chiede **una sola volta** `SI`. Poi: backup verificato, verifiche delle migrazioni, copia della configurazione attuale, applica, attesa di `/readyz`, verifica e fotografia dei documenti. Il servizio si ferma per circa un minuto.

Dopo `SI` il lavoro va avanti anche se cade il collegamento. **Ctrl-C non ferma il lavoro**: chiude solo quello che vedi. Per rileggere l'esito (VPS, root):

```
bash /root/fatturazione/0.2.6/rilascio.sh esito
```

| Esito | Che cosa fare |
|---|---|
| `OK` | passa subito al punto 4 |
| `FERMO (prima di cambiare)` | il servizio non è cambiato: sistema il motivo scritto e rilancia `bash /root/fatturazione/0.2.6/rilascio.sh` |
| `FERMO PER LA NUMERAZIONE` | **non** tornare indietro: segui i passi stampati |
| `PARZIALE` | manifest applicati ma qualcosa non va: segui quello che dice, incolla l'output |
| `SCONOSCIUTO` | non fare altro, incolla l'output |

Se dice che la configurazione del cluster è diversa da quella del rilascio, mostra i nomi delle voci. Solo se le differenze sono volute (VPS, root):

```
bash /root/fatturazione/0.2.6/rilascio.sh --accetto-differenze
```

## 4. Popup OTP (VPS, root), subito dopo
Finché non lo lanci il popup non è attivo: ogni 5 minuti il portale chiede l'accesso completo in una scheda nuova (l'OTP resta obbligatorio). Keycloak **non** si riavvia; il portale si ferma per circa un minuto.

```
bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh
```

Chiede, nell'ordine: utente, password e OTP dell'amministratore di `master`; la parola `ATTIVA`; il tuo nome utente del portale; un codice OTP del portale non ancora usato. Cosa fa: crea il flusso `otp-portale` e il client `p-gestione-otp`, prova il codice e poi che senza codice non si entra, scrive due voci nel Secret, riavvia il portale e toglie il permesso di incorniciare le pagine di accesso. Al primo dubbio si ferma e toglie ciò che ha creato. Si può rilanciare. Se il codice è rifiutato: esci e rientra nel portale con password e OTP, poi rilancia. Se cade la connessione: rientra e lancia il controllo `verifica` qui sotto.

Esiti: `OK` finito; `PARZIALE` il popup funziona ma è rimasto il permesso di cornice (incolla e rilancia); `STOP` non è attivo, incolla l'output.

Solo controllo e ritorno (VPS, root):

```
bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh verifica
```

```
bash /root/fatturazione/0.2.6/keycloak-otp/installa.sh ritorna
```

**Non rilanciare il tema di accesso** (`keycloak-tema`): è già installato e rilanciarlo riavvierebbe Keycloak per tutti.

## Ritorno alla 0.2.5 (VPS, root)
Solo se la 0.2.6 non va. Rimette tutta la configurazione salvata (immagine e prontezza insieme). Si rifiuta se il servizio è fermo per la numerazione. Nella 0.2.5 il riquadro del codice resta vuoto ma «Apri nella pagina» funziona; per riaverlo, **prima** lancia `keycloak-otp/installa.sh ritorna`.

```
bash /root/fatturazione/0.2.6/ritorno.sh
```

## Dopo il rilascio
Chiavi nel portale, rimozione delle chiavi dal server e prova delle proforme: **`docs/guida-dopo-0.2.6.md`**. Gli script stanno nel pacchetto, in `/root/fatturazione/0.2.6/`.

Se poi ripristini il Secret da una copia di `togli-chiavi-server.sh` fatta prima del punto 4, rilancia il comando del punto 4.

## Riferimenti
- Immagine costruita sul Mac e importata in k3s, senza registry (#23). Deployment `Recreate` con una replica.
- Salute: `/healthz` (vivo, ed è anche la prontezza del pod), `/readyz` (503 = database non raggiungibile o numerazione ferma).
- Il pacchetto sta in `/root/fatturazione/0.2.6`; configurazione salvata, registri ed esiti in `/root/fatturazione/stato/0.2.6`; lo stato del popup in `/root/keycloak-otp-stato`.
- **Keycloak, ruoli.** Se il portale risponde `forbidden` (`ruolo_mancante` nel log): realm `p-gestione` > Clients > `p-gestione` > Client scopes > `p-gestione-dedicated` > Scope, controlla **Full scope allowed** (oppure un mapper dei ruoli del realm con **Add to ID token**).
- La guida del rilascio 0.2.0 è in `docs/rilascio-0.2.0.md` (storico, non eseguire).

# Rilascio 0.2.7 di fatturazione-core

Lo esegue solo Elia: **un comando sul Mac, uno sul VPS** da una sessione già aperta come root (#208). Prima di tutto il push.
Si parte dalla 0.2.6 in produzione. **Nessuna migrazione nuova.** Contiene: Approva e invia in un passo con l'esito dell'email, anteprima e Approva con meno letture da ClickUp, «Esci» con un clic, menu dell'attività nelle Variabili.

**Questa versione non è mai stata eseguita sul VPS** [DA VERIFICARE]: leggi l'output; se l'esito non è `OK`, incollalo.

## Aprire la sessione root sul VPS (dal Mac)
Con WireGuard acceso. Una sola password, all'apertura; i comandi "VPS, root" qui sotto si incollano in questa finestra.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo -i'
```

## Prima di cominciare
- **In ClickUp nessuna task deve avere la casella fattura spuntata e `nr-fattura` vuoto.**
- WireGuard e Docker Desktop accesi. Un momento senza emissioni, non a ridosso delle 6 di mattina.

## 1. Push (Mac)
Invia a GitHub i commit del rilascio (il rilascio parte solo da lì). Se trova file sensibili si ferma.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi
```

## 2. Preparare e caricare (Mac)
Controlli, test, build, immagine, caricamento sul VPS. Non cambia nulla di ciò che gira. Ci vogliono parecchi minuti; il Mac resta sveglio.

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.7
```

Atteso: `ESITO: OK pacchetto 0.2.7 ...` e, sotto, **il comando da lanciare sul VPS**.
Se cade solo il caricamento (i test erano passati):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.7 invia
```

## 3. Rilasciare (VPS, root)
Incolla il comando stampato dal Mac (contiene l'impronta del pacchetto: copia proprio quello).
Fa i controlli, mostra un riepilogo e chiede **una sola volta** `SI`. Poi: backup verificato, verifiche delle migrazioni, copia della configurazione attuale, applica, attesa di `/readyz`, verifica e fotografia dei documenti. Il servizio si ferma per circa un minuto.

Dopo `SI` il lavoro va avanti anche se cade il collegamento. **Ctrl-C non ferma il lavoro**: chiude solo quello che vedi. Per rileggere l'esito (VPS, root):

```
bash /root/fatturazione/0.2.7/rilascio.sh esito
```

| Esito | Che cosa fare |
|---|---|
| `OK` | il rilascio è finito |
| `FERMO (prima di cambiare)` | il servizio non è cambiato: sistema il motivo scritto e rilancia `bash /root/fatturazione/0.2.7/rilascio.sh` |
| `FERMO PER LA NUMERAZIONE` | **non** tornare indietro: segui i passi stampati |
| `PARZIALE` | manifest applicati ma qualcosa non va: segui quello che dice, incolla l'output |
| `SCONOSCIUTO` | non fare altro, incolla l'output |

Se dice che la configurazione del cluster è diversa da quella del rilascio, mostra i nomi delle voci. Solo se le differenze sono volute (VPS, root):

```
bash /root/fatturazione/0.2.7/rilascio.sh --accetto-differenze
```

**Il popup OTP è già installato: non rilanciarlo**. Non rilanciare neppure il tema di accesso (`keycloak-tema`): riavvierebbe Keycloak per tutti.

## Ritorno alla 0.2.6 (VPS, root)
Solo se la 0.2.7 non va. **Prima** apri «Proforme da approvare» e risolvi tutte le «Email da riprovare»: la 0.2.6 considera già inviata ogni proforma in «pf inviata». Il comando rimette la configurazione salvata e si rifiuta se il servizio è fermo per la numerazione.

```
bash /root/fatturazione/0.2.7/ritorno.sh
```

## Dopo il rilascio
Prova delle proforme, «Esci», menu delle Variabili e webhook: **`docs/guida-dopo-0.2.7.md`**. Gli script stanno nel pacchetto, in `/root/fatturazione/0.2.7/`.

## Riferimenti
- Immagine costruita sul Mac e importata in k3s, senza registry (#23). Deployment `Recreate` con una replica.
- Salute: `/healthz` (vivo, ed è anche la prontezza del pod), `/readyz` (503 = database non raggiungibile o numerazione ferma).
- Il pacchetto sta in `/root/fatturazione/0.2.7`; configurazione salvata, registri ed esiti in `/root/fatturazione/stato/0.2.7`; lo stato del popup in `/root/keycloak-otp-stato`.
- **Keycloak, ruoli.** Se il portale risponde `forbidden` (`ruolo_mancante` nel log): realm `p-gestione` > Clients > `p-gestione` > Client scopes > `p-gestione-dedicated` > Scope, controlla **Full scope allowed** (oppure un mapper dei ruoli del realm con **Add to ID token**).
- La guida del rilascio 0.2.0 è in `docs/rilascio-0.2.0.md` (storico, non eseguire).

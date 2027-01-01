# Rilascio 0.2.9 di fatturazione-core

Lo esegue solo Elia: **un blocco sul Mac, un comando sul VPS** da root (#208).
Si parte dalla 0.2.8 in produzione. **Nessuna migrazione nuova, nessun passo su Keycloak.** Contiene: anteprima della proforma con le righe dalla lettura della lista, Approva più veloce, fino a 90 richieste al minuto a ClickUp (#240).

**Questa versione non è mai stata eseguita sul VPS** [DA VERIFICARE]: se l'esito non è `OK`, incolla l'output.

Prima di cominciare: WireGuard e Docker Desktop accesi; in ClickUp nessuna task deve avere la casella fattura spuntata e `nr-fattura` vuoto; un momento senza emissioni, non verso le 6 di mattina.

## 1. Mac

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ] && git push origin "$B"; then scripts/rilascio/mac.sh 0.2.9; else echo "STOP: file sensibili o push non riuscito, non rilascio"; fi
```

Invia i commit a GitHub e, solo se il push riesce, carica il pacchetto sul VPS. Se prove e immagine ci sono già per questo codice (`mac.sh 0.2.9 prepara`), non le rifà.
Rischio: il push pubblica su GitHub tutti i commit elencati. Sul VPS non cambia nulla di ciò che gira.

Atteso: `ESITO: OK pacchetto 0.2.9 ...` e, sotto, il comando per il VPS. Se cade solo il caricamento:

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/mac.sh 0.2.9 invia
```

## 2. VPS, da root

Aprire la sessione (dal Mac):

```
cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh -t vps-se 'sudo -i'
```

Lì incolla **il comando stampato dal Mac** (contiene l'impronta del pacchetto). Fa i controlli, mostra il riepilogo e chiede una sola volta `SI`; poi backup, verifiche, applica, controllo finale. Il servizio si ferma per circa un minuto.

Atteso nei controlli: `Atteso in questo rilascio: CLICKUP_RPM passa da 40 a 90`. Nel riepilogo guarda anche le righe `contatore` (servono alla prova).

Ctrl-C non ferma il lavoro. Per rileggere l'esito (VPS, root):

```
cd /root && bash /root/fatturazione/0.2.9/rilascio.sh esito
```

| Esito | Che cosa fare |
|---|---|
| `OK` | il rilascio è finito |
| `FERMO (prima di cambiare)` | il servizio non è cambiato: sistema il motivo scritto e rilancia `cd /root && bash /root/fatturazione/0.2.9/rilascio.sh` |
| `FERMO PER LA NUMERAZIONE` | **non** tornare indietro: segui i passi stampati |
| `PARZIALE` o `SCONOSCIUTO` | incolla l'output |

## Ritorno alla 0.2.8 (VPS, root)

Solo se la 0.2.9 non va. Rimette la configurazione salvata, compreso `CLICKUP_RPM` 40; si rifiuta se il servizio è fermo per la numerazione.

```
cd /root && bash /root/fatturazione/0.2.9/ritorno.sh
```

## Dopo il rilascio

**`docs/guida-dopo-0.2.9.md`**.

## Riferimenti
- Immagine costruita sul Mac e importata in k3s, senza registry (#23). Deployment `Recreate` con una replica.
- Salute: `/healthz` (vivo, ed è anche la prontezza del pod), `/readyz` (503 = database non raggiungibile o numerazione ferma).
- Il pacchetto sta in `/root/fatturazione/0.2.9`; configurazione salvata, registri ed esiti in `/root/fatturazione/stato/0.2.9`.
- Non rilanciare il popup OTP né il tema di accesso (`keycloak-tema` riavvierebbe Keycloak per tutti).
- **Keycloak, ruoli.** Se il portale risponde `forbidden` (`ruolo_mancante` nel log): realm `p-gestione` > Clients > `p-gestione` > Client scopes > `p-gestione-dedicated` > Scope, controlla **Full scope allowed** (oppure un mapper dei ruoli del realm con **Add to ID token**).
- La guida del rilascio 0.2.0 è in `docs/rilascio-0.2.0.md` (storico, non eseguire).

# Secret leggibili solo con sudo: permessi Kubernetes ridotti per `elia` (#157.7)

Scopo: chi entra sul VPS come `elia` (o ruba la sua chiave SSH, o il suo `~/.kube/config`) non deve poter leggere i Secret del cluster senza passare da `sudo` (che chiede la password). Oggi `kubectl` di `elia` usa quasi certamente una copia del kubeconfig di amministratore (cluster-admin): legge tutto, anche `fatturazione-cifratura` [DA VERIFICARE al passo 0]. Questa guida lo sostituisce con un kubeconfig personale in sola lettura e senza Secret. Il rischio residuo accettato resta quello di #155: root sul VPS.

I manifest sono in `k8s/rbac-elia.yaml` (NON applicato: lo applichi tu). Niente in questa guida stampa un valore segreto: il token del kubeconfig finisce solo in un file 0600, mai in una riga di comando.

## Cosa cambia per te

| Operazione | Prima | Dopo |
| --- | --- | --- |
| `kubectl get pods/deploy/jobs/cronjobs/svc/events/configmap/netpol/ingress` in `platform` | senza sudo | senza sudo (resta così) |
| Leggere un Secret | senza sudo | solo `sudo k3s kubectl` |
| Log dei pod (`kubectl logs`) | senza sudo | solo `sudo k3s kubectl logs` |
| `exec`, `port-forward` | senza sudo | solo con sudo |
| `kubectl apply`, `rollout restart`, creare un Job (migrazioni 005/007/008/010/011) | senza sudo | solo con sudo |
| `scripts/vps/crea-secret.sh` | senza sudo | passa da solo a `sudo k3s kubectl` (è già previsto nello script) |

Scelta motivata: chi può creare un pod o un Job, o modificare un Deployment, può montare un Secret e leggerlo. Una Role "senza Secret ma con scritture" sarebbe una porta aperta; per questo la Role di `k8s/rbac-elia.yaml` ha solo letture.

### Script del repo che oggi usano `kubectl` semplice e dopo avranno bisogno di sudo

Non li ho modificati (fuori dall'ambito di questa misura). Da adattare in un passo a parte, con `sudo -n` e `ssh -t`, prima del passo 4 se li usi spesso:
- Leggono un Secret: `scripts/rilascio/annulla.sh`, `scripts/rilascio/documenti.sh` (token del servizio via port-forward).
- Scrivono sul cluster: `scripts/rilascio/rilascia.sh` (apply e rollout; l'import dell'immagine usa già sudo), `scripts/rilascio/riallinea.sh`, `scripts/rilascio/correggi-config.sh`, `scripts/vps/aggiorna-chiave.sh`, `scripts/vps/imposta-chiavi-crm.sh`.
- Altri script con `kubectl` semplice: `scripts/stripe/tasse-automatiche.sh`, `scripts/stripe/heyciar-catalogo.mjs`, `scripts/n8n/diagnosi-proforma.sh`.
- Leggono i log: `scripts/rilascio/log-backup.sh`, `scripts/vps/esporta-flusso-*.sh`, `scripts/vps/ricognizione*.sh`.
- Già pronti (ripiegano su `sudo -n k3s kubectl` se `kubectl` non basta): `migra.sh`, `verifica*.sh`, `rollback-*.sh`, `lib-vps-db.sh`, `crea-secret.sh`, `chiave-riserva.sh`, `controllo-sicurezza.sh`. Ricorda che `sudo -n` non chiede la password: va dato prima `sudo -v` nella stessa sessione SSH (con `ssh -t`).

## Passo 0: cosa c'è oggi (sola lettura)

Sul VPS (sessione SSH come `elia`):

```
cd /home/elia && echo "KUBECONFIG=${KUBECONFIG:-non impostata}"; ls -l /etc/rancher/k3s/k3s.yaml /home/elia/.kube/config; kubectl auth can-i get secrets -n platform; kubectl auth can-i '*' '*' --all-namespaces; sudo -l 2>&1 | grep -iE 'NOPASSWD|may run'; sudo grep -rn 'write-kubeconfig-mode' /etc/rancher/k3s/ 2>/dev/null
```

Come leggere l'esito:
- `kubectl auth can-i get secrets` = `yes`: il problema esiste (atteso).
- **`NOPASSWD` nell'output di `sudo -l`: fermati.** Se `elia` può usare sudo senza password, restringere kubectl non serve a niente (chi è `elia` diventa root con un comando). Prima si toglie il NOPASSWD (`sudo visudo -f /etc/sudoers.d/<file>`), poi si procede.
- `ls -l` di `k3s.yaml`: deve essere `-rw------- root root`. Se è `-rw-r--r--` si corregge al passo 4.
- `write-kubeconfig-mode "0644"` in un file di `/etc/rancher/k3s/`: da correggere al passo 4.

## Passo 1: copiare il manifest sul VPS (dal Mac)

```
scp /Users/elia/offline/REPO-locali/fatturazione-core/k8s/rbac-elia.yaml vps-se:/tmp/rbac-elia.yaml
```

## Passo 2: applicare Role e ServiceAccount (VPS, con sudo)

```
cd /home/elia && sudo k3s kubectl apply -f /tmp/rbac-elia.yaml && sudo k3s kubectl -n platform get serviceaccount,role,rolebinding | grep elia-lettura
```

Prova che i permessi sono quelli voluti, ancora senza creare nessun token (VPS, con sudo):

```
cd /home/elia && for c in "get pods" "list jobs" "get cronjobs" "get configmaps" "get secrets" "list secrets" "get pods/log" "create pods/exec" "create pods/portforward" "create jobs" "patch deployments" "delete pods" "create rolebindings" "create serviceaccounts/token"; do printf '%-34s ' "$c"; sudo k3s kubectl auth can-i $c -n platform --as=system:serviceaccount:platform:elia-lettura; done
```

Atteso: `yes` solo per `get pods`, `list jobs`, `get cronjobs`, `get configmaps`; `no` per tutte le altre righe.

## Passo 3: creare il kubeconfig personale (VPS, come `elia`)

Il token vale 90 giorni (per rinnovarlo si rifà solo questo passo). Il comando scrive il file `/home/elia/.kube/config-lettura` con permessi 0600; il token passa solo da variabili della shell e dal file, mai da una riga di comando.

```
cd /home/elia && umask 077 && mkdir -p /home/elia/.kube && CA=$(sudo k3s kubectl config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}') && TK=$(sudo k3s kubectl -n platform create token elia-lettura --duration=2160h) && [ -n "$CA" ] && [ -n "$TK" ] && cat > /home/elia/.kube/config-lettura <<EOF2
apiVersion: v1
kind: Config
clusters:
  - name: k3s
    cluster:
      server: https://127.0.0.1:6443
      certificate-authority-data: ${CA}
users:
  - name: elia-lettura
    user:
      token: ${TK}
contexts:
  - name: elia-lettura
    context: {cluster: k3s, user: elia-lettura, namespace: platform}
current-context: elia-lettura
EOF2
unset CA TK; ls -l /home/elia/.kube/config-lettura
```

(Se `kubectl create token` rifiuta 2160h perché il server ha un tetto più basso, riduci a `--duration=720h`.)

Prova (VPS, come `elia`): i pod si vedono; `can-i get secrets` = `no`; `can-i '*' '*'` = `no`; `get secrets` = `Forbidden`; il namespace `platform` si legge.

```
cd /home/elia && export KUBECONFIG=/home/elia/.kube/config-lettura && kubectl get pods; kubectl auth can-i get secrets -n platform; kubectl auth can-i '*' '*' --all-namespaces; kubectl get secrets 2>&1 | head -2; kubectl get ns platform --show-labels; unset KUBECONFIG
```

## Passo 4: mettere in uso il kubeconfig ridotto e chiudere quello di amministratore (VPS)

Solo dopo che la prova del passo 3 è andata come atteso.

```
cd /home/elia && cp -p /home/elia/.kube/config /home/elia/.kube/config.admin-vecchio 2>/dev/null; mv /home/elia/.kube/config-lettura /home/elia/.kube/config && chmod 600 /home/elia/.kube/config && sudo chmod 600 /etc/rancher/k3s/k3s.yaml && ls -l /home/elia/.kube/ /etc/rancher/k3s/k3s.yaml; kubectl auth can-i get secrets -n platform; sudo k3s kubectl auth can-i get secrets -n platform
```

Atteso: il primo `can-i` = `no`; quello con `sudo k3s kubectl` = `yes`.

Quando hai verificato che tutto va (qualche giorno), togli la copia di amministratore: `cd /home/elia && shred -u /home/elia/.kube/config.admin-vecchio` (se `shred` non c'è: `rm -f /home/elia/.kube/config.admin-vecchio`). Nota: il certificato client del vecchio kubeconfig resta valido finché non scade; se quel file è mai stato copiato altrove (Mac, backup), va considerato esposto. La soluzione radicale è ruotare i certificati di k3s (`sudo k3s certificate rotate` e riavvio di k3s: breve fermo del cluster), da valutare solo in quel caso.

Se `write-kubeconfig-mode` è impostato a 0644 in un file di `/etc/rancher/k3s/` (passo 0), correggilo (VPS, con sudo). Il `chmod 600` di sopra è già efficace; la riga cambiata vale dal prossimo riavvio di k3s, che non serve fare subito:

```
cd /home/elia && sudo grep -rn 'write-kubeconfig-mode' /etc/rancher/k3s/
```

Poi modifica la riga trovata in `write-kubeconfig-mode: "0600"` con `sudo nano <file>`.

## Come si lavora dopo

- Guardare lo stato: `kubectl get pods`, `kubectl get jobs,cronjobs`, `kubectl get events --sort-by=.lastTimestamp` (il namespace `platform` è già nel contesto).
- Log, Secret, apply, Job: sempre `sudo k3s kubectl -n platform ...`. Esempi:
  - `cd /home/elia && sudo k3s kubectl -n platform logs deploy/fatturazione-core --tail=100`
  - `cd /home/elia && sudo k3s kubectl -n platform rollout restart deployment/fatturazione-core`
- Rinnovo del token (ogni 90 giorni): ripeti il passo 3, poi `mv` del file nuovo su `/home/elia/.kube/config`.

## Tornare indietro (VPS)

Se qualcosa non va e ti serve di nuovo l'accesso completo senza sudo (non si perde nessun dato: si rimette il kubeconfig di amministratore e basta):

```
cd /home/elia && sudo cp /etc/rancher/k3s/k3s.yaml /home/elia/.kube/config && sudo chown elia:elia /home/elia/.kube/config && chmod 600 /home/elia/.kube/config && kubectl auth can-i get secrets -n platform
```

Atteso `yes`. Per togliere anche gli oggetti creati: `cd /home/elia && sudo k3s kubectl delete -f /tmp/rbac-elia.yaml` (se il file in /tmp non c'è più, ricopialo dal Mac come al passo 1). Il token emesso smette di valere appena il ServiceAccount è cancellato.

## Controllo periodico

`scripts/vps/controllo-sicurezza.sh` (sezione "7. cluster: RBAC di elia") mostra se `kubectl` semplice può ancora leggere i Secret: dopo questa misura `can-i get secrets` deve dire `no`.

## Punti da verificare [DA VERIFICARE]

- Che la home di `elia` sul VPS sia `/home/elia` e che `kubectl` usi `/home/elia/.kube/config` (passo 0: se `KUBECONFIG` punta a un altro file, usa quello).
- Che k3s accetti `--duration=2160h` per `kubectl create token`.
- Che `elia` non abbia `NOPASSWD` in sudoers: senza password richiesta la misura è solo apparente.
- Quali script del repo adattare (elenco sopra) prima del passo 4.

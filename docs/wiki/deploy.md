# Deploy

- Rilascio manuale, lo esegue solo Elia (CLAUDE.md). Claude verifica test e build in locale sul commit di origin/main e descrive i passi di docs/deploy.manifest.md, senza lanciarli.
- Immagine `fatturazione-core:<versione>`: compilata sul Mac e importata in k3s con `k3s ctr images import`; nessun registry, tag fisso, `imagePullPolicy: Never` (#23).
- Rilascio: `scripts/rilascio/mac.sh <versione>` sul Mac, poi il comando che stampa, sul VPS da root (#208). Verifica dopo: `scripts/rilascio/verifica.sh`.
- Manifest in `k8s/`: `app.yaml` (Deployment, Service, ConfigMap con ID ClickUp), `networkpolicy.yaml`, `ingress.yaml` (solo `/webhooks/stripe` e `/webhooks/gocardless`, certresolver `le`), `migrazione-job.yaml` (ruolo owner), `backup-offsite-cronjob.yaml` (B2, #22), `pulizia-cronjob.yaml`, `backup-cronjob.yaml`, `secret-api.example.yaml` (solo nomi).
- Secret: creato con `scripts/vps/crea-secret.sh`; mai valori nel repo.
- Versione in produzione: 0.2.4 (dal 2026-12-25, commit 8586cf9, solo codice). `package.json`, `package-lock.json` e `k8s/app.yaml` del repo riportano 0.2.5, non ancora rilasciata.
- Ritorno alla versione precedente: `bash /root/fatturazione/<versione>/ritorno.sh` sul VPS da root, che rimette tutta la configurazione salvata (vedi docs/deploy.manifest.md); poi verifica con `scripts/rilascio/verifica.sh`.
- Stato del VPS: [../VPS.md](../VPS.md). Accessi proposti: [../accessi-da-creare.md](../accessi-da-creare.md).
- Rollback: ritorno con `ritorno.sh`, mai provato sul VPS [DA VERIFICARE].

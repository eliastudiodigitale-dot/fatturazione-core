---
description: Chiusura lavoro, aggiorna STATO e fa il commit tramite archivista
argument-hint: <repo>
---
Chiudi il blocco di lavoro del repo: $ARGUMENTS (in questo progetto: /Users/elia/offline/REPO-locali/fatturazione-core).
1. Scrivi un riepilogo breve della sessione: fatto, decisioni prese (con motivo), idee, punti [DA VERIFICARE].
2. Delega all'archivista: aggiorna docs/STATO.md (e diario/idee se serve) con quel riepilogo, poi un commit dei soli file di docs/ toccati (mai .DS_Store, mai file sensibili).
3. Delega al verificatore il controllo delle scritture contro git e docs/VPS.md.
4. Rimuovi il marcatore: rm -f /Users/elia/offline/REPO-locali/fatturazione-core/.claude/state/open-session
5. Se ci sono commit non pushati, proponi UN solo comando da lanciare nel terminale del Mac (non eseguirlo):
   cd /Users/elia/offline/REPO-locali/fatturazione-core && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline origin/"$B"..HEAD; S=$(git diff --name-only origin/"$B"..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi
   Sotto, in due righe: cosa fa e quale rischio ha. Se i commit da inviare sono più di quelli del lavoro appena chiuso, dillo prima del comando.
6. Rispondi in max 3 righe più il comando: file aggiornati, esito del controllo, prossimo passo.

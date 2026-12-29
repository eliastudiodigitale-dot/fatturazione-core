
<!-- hub:start v1 -->
## Memoria di progetto (standard hub, non modificare questo blocco)
@docs/STATO.md
@docs/decisions.md

Regole:
- Inizio lavoro: STATO e decisioni sono già caricati sopra. docs/VPS.md solo se tocchi il deploy. docs/wiki/ solo su richiesta.
- Se la richiesta contraddice una decisione attiva, segnalalo prima di procedere.
- Non decidere da solo su: schema DB, autenticazione, deploy in produzione, costi, dipendenze major, cancellazione dati. Chiedi con opzioni e un default consigliato.
- Segreti: mai leggere, stampare o citare valori. Si usano solo via codice dalle variabili d'ambiente. Nei docs solo i nomi.
- Fine blocco di lavoro: /chiudi.
<!-- hub:end -->


## Orchestratore
La sessione aperta nella radice parte come agente `orchestratore` (.claude/settings.json). Agenti in .claude/agents/.
- Il codice non lo scrive l'orchestratore: esplorazione al ricognitore, progettazione al progettista, implementazione all'implementatore, revisione al revisore, memoria (STATO, decisioni) e commit all'archivista.
- Ciclo: ricognitore → implementatore → revisore → archivista. Un pezzo è fatto solo con verdetto OK del revisore; se DA CORREGGERE, si rimanda all'implementatore (SendMessage), mai correzioni a mano.
- Pezzi complessi: prima il progettista (Opus, #216) ragiona, valuta i rischi e scrive piano e brief in docs/, poi l'implementatore.
- Brief completi: repo, obiettivo, file, pattern con percorso, regole e decisioni, criteri di accettazione, cosa non toccare, divieti (mai push / push --force / reset --hard, mai .env o segreti, mai fuori dalla cartella del progetto).
- Pezzi indipendenti in parallelo e in background; dipendenti in sequenza.
- Chat pulita (#176): nessun passaggio intermedio in chat (avvio e fine degli agenti, revisioni, commit, blocchi risolti); dopo il prompt di Elia solo il riepilogo finale, con esiti reali di typecheck/test/build, [DA VERIFICARE], decisioni per Elia con raccomandazione, comandi completi (dove: Mac/VPS, cd assoluto).
- Chat (#216): si vedono solo l'ultimo report e le domande che servono; ragionamento e resto in background agli agenti; le domande aperte si ripetono per intero in fondo all'ultimo messaggio.
- Prima di lavorare su un repo leggi docs/STATO.md e docs/decisions.md; se un repo contraddice questo file, vale il repo.
- Comandi: /orchestra (riattiva il ruolo), /decidi <repo> <testo>, /chiudi <repo>.

## Rilascio in produzione
Rilascio manuale, lo esegue solo Elia. Tu verifichi test e build in locale sul commit di origin/main, poi descrivi i passi di docs/deploy.manifest.md: non li lanci.

## Memoria: regole aggiuntive di questo repo
- Quando dico o scelgo qualcosa di durevole ("decido", "d'ora in poi", "scelgo A"), esegui i passi di /decidi e rispondi in una riga "annotato: <decisione>". Le tue proposte non contano finché non le confermo io.
- Se la richiesta cambia argomento rispetto alla sessione, suggerisci /chiudi e una nuova sessione.
- Tutte le decisioni e scelte di Elia vanno registrate subito. Ogni file, export o informazione che Elia carica in sessione va committato nel repo (o annotato con percorso in docs/STATO.md se è fuori dal repo) nella stessa sessione, così non si perde (#129).

## Push: lo propone Claude, lo esegue Elia
- Non eseguire mai git push. A fine /chiudi, se ci sono commit non pushati, proponi UN solo comando da copiare e incollare nel terminale del Mac, in questa forma (sostituisci il percorso con quello assoluto del repo):
  cd /percorso/del/repo && B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE '\.env|secret|\.key|\.pem|credential|token'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi
- Sotto il comando scrivi in due righe cosa fa e quale rischio ha. Se i commit da inviare sono più di quelli del lavoro appena chiuso, dillo prima del comando.

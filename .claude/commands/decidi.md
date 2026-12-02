---
description: Registra o sostituisce una decisione in docs/decisions.md (tramite archivista)
argument-hint: <repo> <testo della decisione>
---
Registra questa decisione: $ARGUMENTS
Il primo argomento è il repo (in questo progetto: fatturazione-core, /Users/elia/offline/REPO-locali/fatturazione-core); il resto è il testo.
Delega all'archivista:
1. Leggi docs/decisions.md del repo. Se contraddice una decisione attiva, fermati e riporta quale: chiedo io se sostituirla.
2. Aggiungi o sostituisci con il formato: #N | data | decisione | motivo | chi. La vecchia, se sostituita, va in docs/decisions-archivio.md con una riga.
3. Non toccare altri file. Nessun commit.
Poi rispondi in una riga: "annotato: <decisione>".

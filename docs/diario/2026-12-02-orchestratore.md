# 2026-12-02 · Orchestratore e agenti

- Fatto: sistema orchestratore per Claude Code. Agenti in `.claude/agents/` (orchestratore con solo Agent e SendMessage, ricognitore e revisore in sola lettura, implementatore, archivista); comandi /orchestra (nuovo), /decidi e /chiudi riscritti via archivista; sezione «Orchestratore» in CLAUDE.md.
- `.claude/settings.json`: `"agent": "orchestratore"` e deny per i comandi git di push, reset --hard e lettura file env; modificato a mano da Elia perché il guard globale blocca l'agente. Commit 2abc331 fatto da Elia (10 file).
- Decisioni: nessuna nuova in decisions.md (configurazione di lavoro, non di prodotto).
- [DA VERIFICARE]: che una nuova sessione parta come orchestratore; stato del push (in locale `git log @{u}..HEAD` vuoto, nessun fetch eseguito).

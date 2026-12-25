-- ROLLBACK MANUALE della migrazione 013. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-013.sh, col Job owner.
-- Toglie il permesso di UPDATE su totale e data dei documenti; i dati non cambiano (i valori già presi da ClickUp restano).
REVOKE UPDATE (totale, data_riserva) ON documenti FROM fatturazione_app;

-- ROLLBACK MANUALE della migrazione 012. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-012.sh, col Job owner.
-- Toglie il permesso di UPDATE sull'attività dei documenti; i dati non cambiano.
REVOKE UPDATE (business) ON documenti FROM fatturazione_app;

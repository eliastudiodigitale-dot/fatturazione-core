-- ROLLBACK MANUALE della migrazione 008. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-008.sh,
-- col Job owner, DOPO un pg_dump (vedi docs/migrazione-008.md). Una sola transazione (psql -1): se un passo fallisce non cambia nulla.
-- Cosa fa: elimina la tabella avvisi (con i suoi indici, trigger e grant) e la funzione avvisi_blocca(). Gli avvisi salvati si perdono: sono solo
-- segnalazioni operative, senza dati fiscali né personali. Dopo il rollback il servizio torna a usare i log (e Telegram per i critici): 42P01 è tollerato.
DROP TABLE avvisi;
DROP FUNCTION avvisi_blocca();

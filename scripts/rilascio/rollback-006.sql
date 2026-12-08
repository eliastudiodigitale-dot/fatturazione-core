-- ROLLBACK MANUALE della migrazione 006. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-006.sh,
-- col Job owner, DOPO un pg_dump (vedi docs/migrazione-006.md). Distrugge i dati nuovi: audit, segreti, pagamenti, sessioni, business,
-- impostazioni. La 006 non tocca CRM e ticket (nel DB non ci sono, #59). Una sola transazione (psql -1): se un passo fallisce non cambia nulla.

DROP VIEW segreti_meta;
DROP TABLE sessioni, audit_log, pagamenti, segreti, impostazioni, business;
DROP FUNCTION audit_log_blocca();

ALTER TABLE documenti DROP COLUMN data_pagamento, DROP COLUMN scadenza, DROP COLUMN metodo_pagamento, DROP COLUMN pagato_registrato_da;

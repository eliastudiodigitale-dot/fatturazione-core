-- ROLLBACK MANUALE della migrazione 006. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-006.sh,
-- col Job owner, DOPO un pg_dump (vedi docs/migrazione-006.md). Distrugge i dati nuovi: audit, segreti, pagamenti, sessioni, business,
-- impostazioni e tutte le colonne cifrate. Una sola transazione (psql -1): se un passo fallisce non cambia nulla.

-- Guardia: senza testo in chiaro una nota perderebbe il contenuto (il testo cifrato sparisce con la colonna).
DO $g$
BEGIN
  IF EXISTS (SELECT 1 FROM crm_note WHERE testo IS NULL) THEN
    RAISE EXCEPTION 'rollback 006 rifiutato: esistono note CRM con solo testo cifrato (crm_note.testo NULL)';
  END IF;
END $g$;

DROP VIEW segreti_meta;
DROP TABLE sessioni, audit_log, pagamenti, segreti, impostazioni, business;
DROP FUNCTION audit_log_blocca();

ALTER TABLE documenti DROP COLUMN data_pagamento, DROP COLUMN scadenza, DROP COLUMN metodo_pagamento, DROP COLUMN pagato_registrato_da;

-- Le colonne eliminate si portano via anche i loro indici, i loro CHECK (*_kid_richiesto, crm_note_testo_presente) e i loro grant.
ALTER TABLE crm_clienti
  DROP COLUMN email_cifrata, DROP COLUMN piva_cifrata, DROP COLUMN cf_cifrato, DROP COLUMN telefono_cifrato, DROP COLUMN indirizzo_cifrato,
  DROP COLUMN email_idx, DROP COLUMN piva_idx, DROP COLUMN cf_idx, DROP COLUMN telefono_idx, DROP COLUMN kid;
ALTER TABLE crm_contatti
  DROP COLUMN email_cifrata, DROP COLUMN telefono_cifrato, DROP COLUMN email_idx, DROP COLUMN telefono_idx, DROP COLUMN kid;
ALTER TABLE crm_note DROP CONSTRAINT crm_note_testo_presente, DROP COLUMN testo_cifrato, DROP COLUMN kid;
ALTER TABLE crm_note ALTER COLUMN testo SET NOT NULL;
ALTER TABLE ticket DROP COLUMN cliente_email_cifrata, DROP COLUMN cliente_email_idx, DROP COLUMN testo_cifrato, DROP COLUMN kid;
ALTER TABLE ticket_messaggi DROP COLUMN testo_cifrato, DROP COLUMN kid;

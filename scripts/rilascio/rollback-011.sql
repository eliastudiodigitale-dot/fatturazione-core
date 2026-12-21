-- ROLLBACK MANUALE della migrazione 011. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-011.sh,
-- col Job owner, DOPO un pg_dump (vedi docs/migrazione-011.md). Una sola transazione (psql -1): se un passo fallisce non cambia nulla.
-- Cosa fa: rimette la regola del registro come nella 006 (cancellabile solo oltre 365 giorni e solo dall'owner) e toglie la colonna txid,
-- la tabella export_cursore e le funzioni della 011. Le righe già cancellate dalla pulizia non tornano (restano nei file su B2).
-- SI RIFIUTA se l'export è già partito (un file confermato o in sospeso): togliendo export_cursore si perde il filo della catena di hash.
-- Si forza solo con la conferma esplicita: SET LOCAL fatturazione.rollback_011_perdi_catena = 'si' (la aggiunge lo script, se richiesto).
DO $m$
BEGIN
  IF to_regclass('public.export_cursore') IS NULL THEN
    RAISE EXCEPTION 'rollback 011: la 011 non risulta applicata';
  END IF;
  IF EXISTS (SELECT 1 FROM export_cursore WHERE sequenza > 0 OR in_sospeso IS NOT NULL)
     AND current_setting('fatturazione.rollback_011_perdi_catena', true) IS DISTINCT FROM 'si' THEN
    RAISE EXCEPTION 'rollback 011 rifiutato: l''export è già partito e si perderebbe il filo della catena di hash; serve la conferma esplicita';
  END IF;
END $m$;

DROP FUNCTION pulisci_audit_log(integer);

-- Testo identico a quello della 006.
CREATE OR REPLACE FUNCTION audit_log_blocca() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  -- Unica eccezione: DELETE di una riga più vecchia di 365 giorni da parte del proprietario della tabella (retention, D12).
  IF TG_OP = 'DELETE' THEN
    IF OLD.quando < now() - interval '365 days'
       AND current_user = (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'operazione non consentita su %', TG_TABLE_NAME;
END $f$;

ALTER TABLE audit_log DROP COLUMN txid;    -- toglie anche l'indice audit_log_export
DROP TABLE export_cursore;                 -- toglie anche i suoi trigger
DROP FUNCTION export_cursore_blocca();

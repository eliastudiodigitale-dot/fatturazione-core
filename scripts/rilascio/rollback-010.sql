-- ROLLBACK MANUALE della migrazione 010. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-010.sh,
-- col Job owner, DOPO un pg_dump (vedi docs/migrazione-010.md). Una sola transazione (psql -1): se un passo fallisce non cambia nulla.
-- Cosa fa: rimette i CHECK di tipo di `contatori` e `documenti` come nella 001 (solo 'fattura' e 'proforma').
-- SI RIFIUTA (errore, nessuna modifica) se nel DB c'è anche una sola nota di credito, in `documenti` o in `contatori`: i numeri fiscali non si cancellano mai
-- (#6, #9, #43). In quel caso una nota già emessa resta, e il rollback non si fa.
DO $m$
DECLARE
  v_tabella regclass;
  v_nomi text[];
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM documenti WHERE tipo = 'nota_credito';
  IF v_n > 0 THEN RAISE EXCEPTION 'rollback 010 rifiutato: esistono % note di credito in documenti', v_n; END IF;
  SELECT count(*) INTO v_n FROM contatori WHERE tipo = 'nota_credito';
  IF v_n > 0 THEN RAISE EXCEPTION 'rollback 010 rifiutato: esistono % contatori nota_credito (un numero è già stato riservato)', v_n; END IF;

  FOREACH v_tabella IN ARRAY ARRAY['contatori'::regclass, 'documenti'::regclass] LOOP
    SELECT array_agg(c.conname::text ORDER BY c.conname) INTO v_nomi
      FROM pg_constraint c
     WHERE c.conrelid = v_tabella AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ~ '\mtipo\M' AND pg_get_constraintdef(c.oid) ~ 'nota_credito';
    IF v_nomi IS NULL OR array_length(v_nomi, 1) <> 1 THEN
      RAISE EXCEPTION 'rollback 010: su % i CHECK di tipo con nota_credito sono % invece di 1: la 010 non risulta applicata', v_tabella, COALESCE(array_length(v_nomi, 1), 0);
    END IF;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_tabella, v_nomi[1]);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (tipo IN (''fattura'',''proforma''))', v_tabella, v_nomi[1]);
    RAISE NOTICE 'rollback 010: % ammette di nuovo solo fattura e proforma (vincolo %)', v_tabella, v_nomi[1];
  END LOOP;
END $m$;

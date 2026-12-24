-- Sposta l'attività delle sole proforme 16 e 17 del 2026 da gazzolaelia.it a 90158195857 (visual, #187). Col Job owner (psql -1: una transazione sola).
-- Ricontrolla le righe sotto lock e si rifiuta se non sono le due attese; rilanciato dopo il cambio non fa nulla. Nessuna migrazione, nessun trigger toccato.
DO $$
DECLARE
  v_righe int;
  v_vecchie int;
  v_nuove int;
  v_fatte int;
BEGIN
  PERFORM 1 FROM documenti WHERE anno = 2026 AND tipo = 'proforma' AND numero IN (16, 17) FOR UPDATE;
  SELECT count(*), count(*) FILTER (WHERE business = 'gazzolaelia.it'), count(*) FILTER (WHERE business = '90158195857')
    INTO v_righe, v_vecchie, v_nuove
    FROM documenti WHERE anno = 2026 AND tipo = 'proforma' AND numero IN (16, 17);
  IF v_righe <> 2 OR v_vecchie + v_nuove <> 2 OR NOT EXISTS (SELECT 1 FROM business WHERE id = '90158195857' AND stato = 'attivo') THEN
    RAISE EXCEPTION 'RIFIUTATO: righe non attese, nulla e'' cambiato';
  END IF;
  UPDATE documenti SET business = '90158195857' WHERE anno = 2026 AND tipo = 'proforma' AND numero IN (16, 17) AND business = 'gazzolaelia.it';
  GET DIAGNOSTICS v_fatte = ROW_COUNT;
  IF v_fatte <> v_vecchie THEN
    RAISE EXCEPTION 'RIFIUTATO: righe cambiate diverse dalle attese, nulla e'' cambiato';
  END IF;
END $$;
\pset tuples_only on
\pset format unaligned
SELECT 'DOPO proforma ' || numero || '/' || anno || ' stato=' || stato || ' attivita=' || business
  FROM documenti WHERE anno = 2026 AND tipo = 'proforma' AND numero IN (16, 17) ORDER BY numero;

-- ROLLBACK MANUALE della migrazione 007. NON è una migrazione: non va mai in migrations/. Lo lancia solo Elia, con scripts/rilascio/rollback-007.sh,
-- col Job owner, DOPO un pg_dump (vedi docs/migrazione-007.md). Una sola transazione (psql -1): se un passo fallisce non cambia nulla.
-- Cosa fa:
--   1. riporta gli id degli spazi alle etichette vecchie (documenti, risposte_rapide, utenti_dashboard, sla_business/sla_piani). audit_log non si tocca;
--   2. toglie le tre righe di `business` inserite dalla 007 (anche se nel frattempo sono state modificate dal portale);
--   3. elimina la funzione riserva_numero a 6 parametri e ripristina quella a 5 della 004 (stessi grant della 002);
--   4. elimina documenti.totale (i totali si rileggono di nuovo dal payload: serve il codice 0.1.4 o precedente al pezzo "totale").
-- I documenti storici con altre etichette (serrandasu.it, gazzolaelia.it) non sono mai stati toccati.

-- SI RIFIUTA (errore, nessuna modifica) se anche un solo documento ha un totale che non si ricava più dalle righe del payload: sono i documenti emessi dal
-- codice nuovo (le righe non si salvano) o già ripuliti; togliendo la colonna il loro totale andrebbe perso. Stessa somma del riempimento della 007.
DO $m$
DECLARE
  v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM documenti d
   WHERE d.totale IS DISTINCT FROM COALESCE((
     SELECT round(sum((r->>'importo')::numeric), 2)
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.payload->'righe') = 'array' THEN d.payload->'righe' ELSE '[]'::jsonb END) r), 0);
  IF v_n > 0 THEN RAISE EXCEPTION 'rollback 007 rifiutato: % documenti hanno un totale che non si ricava dal payload (emessi dopo la 007 o ripuliti)', v_n; END IF;
END $m$;

CREATE TEMP TABLE conv_business (vecchio text PRIMARY KEY, nuovo text NOT NULL);
INSERT INTO conv_business (vecchio, nuovo) VALUES
  ('reti.gazzolaelia.it',   '901510121735'),
  ('visual.gazzolaelia.it', '90158195857'),
  ('heyciar.it',            '1201170000006998');

UPDATE documenti d SET business = c.vecchio FROM conv_business c WHERE d.business = c.nuovo;
UPDATE risposte_rapide r SET business = c.vecchio FROM conv_business c WHERE r.business = c.nuovo;
UPDATE utenti_dashboard u SET business = ARRAY(
    SELECT COALESCE(c.vecchio, x.b) FROM unnest(u.business) WITH ORDINALITY AS x(b, i) LEFT JOIN conv_business c ON c.nuovo = x.b ORDER BY x.i)
  WHERE u.business && ARRAY(SELECT nuovo FROM conv_business);
INSERT INTO sla_business (business, prima_risposta_ore, risoluzione_ore, piano_predefinito, aggiornato_il, aggiornato_da)
  SELECT c.vecchio, s.prima_risposta_ore, s.risoluzione_ore, s.piano_predefinito, s.aggiornato_il, s.aggiornato_da
    FROM sla_business s JOIN conv_business c ON c.nuovo = s.business
  ON CONFLICT (business) DO NOTHING;
UPDATE sla_piani p SET business = c.vecchio FROM conv_business c WHERE p.business = c.nuovo;
DELETE FROM sla_business s USING conv_business c WHERE s.business = c.nuovo;

DELETE FROM business WHERE id IN (SELECT nuovo FROM conv_business);
DROP TABLE conv_business;

DROP FUNCTION riserva_numero(text, text, text, text, jsonb, numeric);
ALTER TABLE documenti DROP COLUMN totale;

-- Funzione a 5 parametri: identica alla 004 (clock_timestamp() dopo il lock), con SECURITY DEFINER e grant della 002.
CREATE FUNCTION riserva_numero(p_ref text, p_tipo text, p_fonte text, p_business text, p_payload jsonb)
RETURNS documenti LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp
AS $f$
DECLARE
  v_anno int;
  v_ora timestamptz;
  v_doc documenti;
  v_num int;
BEGIN
  LOOP
    v_anno := EXTRACT(YEAR FROM (clock_timestamp() AT TIME ZONE 'Europe/Rome'))::int;
    INSERT INTO contatori(anno, tipo) VALUES (v_anno, p_tipo) ON CONFLICT DO NOTHING;
    PERFORM 1 FROM contatori WHERE anno = v_anno AND tipo = p_tipo FOR UPDATE;
    SELECT * INTO v_doc FROM documenti WHERE ref = p_ref;
    IF FOUND THEN RETURN v_doc; END IF;
    v_ora := clock_timestamp();
    EXIT WHEN EXTRACT(YEAR FROM (v_ora AT TIME ZONE 'Europe/Rome'))::int = v_anno;
  END LOOP;
  UPDATE contatori SET ultimo = ultimo + 1 WHERE anno = v_anno AND tipo = p_tipo RETURNING ultimo INTO v_num;
  INSERT INTO documenti(ref, anno, tipo, numero, data_riserva, fonte, business, payload)
    VALUES (p_ref, v_anno, p_tipo, v_num, v_ora, p_fonte, p_business, p_payload) RETURNING * INTO v_doc;
  INSERT INTO storico(documento_id, a_stato) VALUES (v_doc.id, 'riservato');
  RETURN v_doc;
END $f$;
REVOKE ALL ON FUNCTION riserva_numero(text, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION riserva_numero(text, text, text, text, jsonb) TO fatturazione_app;

-- 007: documenti con il totale nel DB e attività identificate dall'id dello spazio ClickUp (decisioni #54.7, #59, #64, #66, #73, #74, #79).
-- BOZZA, NON APPLICATA sul VPS: la approva e la applica Elia col Job di migrazione (#54.7).
-- Eseguire come ruolo owner `fatturazione` sul DB `fatturazione` (come 003-006), una sola transazione (psql -1):
-- per questo il file non contiene BEGIN/COMMIT.
--
-- COSA FA
--   1. documenti.totale   nuova colonna numeric(12,2) NOT NULL: il totale del documento (somma degli importi delle righe, prima del bollo).
--                         Backfill dai documenti esistenti come somma di payload->'righe'->>'importo', arrotondata a 2 decimali (stessa logica
--                         della vecchia TOT_DOC di src/sql.ts: un documento senza righe vale 0). Il codice legge questa colonna e non più il payload.
--   2. riserva_numero     nuova firma con p_totale numeric come sesto parametro: il servizio calcola il totale dalla busta (in centesimi interi) e la
--                         funzione lo scrive nella stessa INSERT del numero. Fail closed (#4): totale nullo o con più di 2 decimali = errore, nessun
--                         numero consumato. SECURITY DEFINER con search_path fisso, come nella 004. La VECCHIA firma (5 parametri) è ELIMINATA:
--                         il codice 0.1.4 non può più riservare numeri dopo questa migrazione (vedi PREREQUISITI). `fatturazione_app` NON riceve
--                         nessun UPDATE nuovo su documenti: `totale` si scrive solo dalla funzione (e dall'owner).
--   3. business           tre righe con l'id dello spazio ClickUp (#66, #73): reti = 901510121735 e visual = 90158195857 con stato 'attivo',
--                         heyciar = 1201170000006998 con stato 'archiviato' (progetto fermo, #79). Colori della palette del portale. Il nome non si
--                         salva: si legge da ClickUp. Il CHECK sull'id della 006 accetta già gli id numerici.
--   4. conversione        documenti.business: 'reti.gazzolaelia.it' -> '901510121735', 'visual.gazzolaelia.it' -> '90158195857',
--                         'heyciar.it' -> '1201170000006998'. Stessa conversione, se ci sono righe, per risposte_rapide.business,
--                         utenti_dashboard.business (elenco) e sla_business/sla_piani (005). I documenti con ALTRE etichette (es. serrandasu.it,
--                         gazzolaelia.it) NON si toccano: restano con l'etichetta vecchia e la migrazione li conta e li segnala con RAISE NOTICE.
--                         audit_log.business NON si converte: è append-only e racconta cosa c'era scritto allora.
--
-- IL TRIGGER DI documenti: `documenti_no_delete` (001) blocca solo il DELETE; non blocca l'UPDATE. La conversione e il backfill non hanno quindi
-- bisogno di disabilitare nessun trigger e nessun trigger viene toccato (il test lo verifica). L'UPDATE lo può fare solo l'owner: all'app
-- restano le colonne della 002 e della 006 (stato, clickup_task_id, note_annullo, data_pagamento, scadenza, metodo_pagamento, pagato_registrato_da).
--
-- NEL DB NON ENTRA NESSUN DATO DI PERSONE O AZIENDE (#59, #74): nessun cliente_task_id né rif_proforma (i collegamenti sono campi relazione in
-- ClickUp). Il payload con i dati del cliente resta com'è: si toglie in un pezzo successivo (S2), non qui.
--
-- PREREQUISITI
--   - 001-004, 005 e 006 applicate (la 007 usa `business`, le colonne di pagamento e le tabelle SLA e risposte). Ordine: 005, 006, 007.
--   - Backup recente (CronJob notturno 03:40 + copia offsite B2, #22).
--   - ATTENZIONE, NON è compatibile col codice 0.1.4: elimina la funzione a 5 parametri che quel codice chiama. Va applicata subito prima del
--     rilascio del codice nuovo (0.2.0): tra la migrazione e il rilascio le riserve del codice vecchio falliscono (fail closed, nessun numero
--     consumato) e Stripe/GoCardless ritentano. Con la 007 applicata ma senza i valori nuovi di STRIPE_BUSINESS_PER_ACCOUNT e
--     GC_BUSINESS_PREDEFINITO (id degli spazi, li imposta Elia al rilascio) i documenti nuovi nascerebbero con l'etichetta vecchia.
--   - NON è idempotente (ADD COLUMN, CREATE FUNCTION senza IF NOT EXISTS, INSERT su business): una 007 già applicata NON si riesegue.
--     Il Job la esegue in una sola transazione: se fallisce non resta nulla a metà.
--   - La RLS (Row Level Security) NON è qui: è nella 008.
--
-- COME VERIFICARLA (dopo l'applicazione; dettagli in docs/migrazione-007.md)
--   Dal Mac, in sola lettura: scripts/rilascio/verifica-007.sql (lanciato da scripts/rilascio/verifica-007.sh): stampa OK/KO per ogni controllo e
--   un elenco INFO dei documenti per etichetta di attività (quelle non convertite compaiono con il loro conteggio).
--
-- ROLLBACK: script MANUALE in scripts/rilascio/rollback-007.sql (lanciato da scripts/rilascio/rollback-007.sh col Job owner, SOLO su richiesta
-- esplicita di Elia, dopo un pg_dump): ripristina la funzione a 5 parametri della 004, riporta gli id alle etichette, toglie le 3 righe di
-- business e la colonna totale.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. Totale dei documenti. La colonna nasce senza vincolo, si riempie dal payload e poi diventa NOT NULL.
ALTER TABLE documenti ADD COLUMN totale numeric(12,2);

-- Segnalazioni prima del backfill (solo NOTICE, nessun errore): documenti senza righe (totale 0) e righe con importo mancante o con più di
-- 2 decimali (il totale viene arrotondato a 2 decimali). Un importo non numerico fa fallire la migrazione (fail closed, nessun dato cambiato).
DO $m$
DECLARE
  v_vuoti int;
  v_arrotondati int;
BEGIN
  SELECT count(*) INTO v_vuoti FROM documenti d
    WHERE CASE WHEN jsonb_typeof(d.payload->'righe') = 'array' THEN jsonb_array_length(d.payload->'righe') = 0 ELSE true END;
  SELECT count(*) INTO v_arrotondati FROM documenti d
    WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.payload->'righe') = 'array' THEN d.payload->'righe' ELSE '[]'::jsonb END) r
       WHERE (r->>'importo') IS NULL OR (r->>'importo')::numeric <> round((r->>'importo')::numeric, 2));
  RAISE NOTICE '007: documenti senza righe (totale 0): %', v_vuoti;
  RAISE NOTICE '007: documenti con una riga senza importo o con più di 2 decimali (totale arrotondato): %', v_arrotondati;
END $m$;

UPDATE documenti d SET totale = COALESCE((
  SELECT round(sum((r->>'importo')::numeric), 2)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(d.payload->'righe') = 'array' THEN d.payload->'righe' ELSE '[]'::jsonb END) r), 0);

ALTER TABLE documenti ALTER COLUMN totale SET NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. riserva_numero con il totale. Stessa logica della 004 (data e anno con clock_timestamp() dopo il lock) più p_totale.
--    La firma cambia, quindi non si può usare CREATE OR REPLACE: si elimina la vecchia e si crea la nuova nella stessa transazione.
DROP FUNCTION riserva_numero(text, text, text, text, jsonb);

CREATE FUNCTION riserva_numero(p_ref text, p_tipo text, p_fonte text, p_business text, p_payload jsonb, p_totale numeric)
RETURNS documenti LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp
AS $f$
DECLARE
  v_anno int;
  v_ora timestamptz;
  v_doc documenti;
  v_num int;
BEGIN
  -- Fail closed (#4): il totale lo calcola il servizio dalla busta; se manca o non è in euro e centesimi non si emette niente.
  IF p_totale IS NULL OR p_totale <> round(p_totale, 2) OR abs(p_totale) >= 10000000000 THEN
    RAISE EXCEPTION 'totale del documento non valido' USING ERRCODE = '22023';
  END IF;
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
  INSERT INTO documenti(ref, anno, tipo, numero, data_riserva, fonte, business, payload, totale)
    VALUES (p_ref, v_anno, p_tipo, v_num, v_ora, p_fonte, p_business, p_payload, p_totale) RETURNING * INTO v_doc;
  INSERT INTO storico(documento_id, a_stato) VALUES (v_doc.id, 'riservato');
  RETURN v_doc;
END $f$;

REVOKE ALL ON FUNCTION riserva_numero(text, text, text, text, jsonb, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION riserva_numero(text, text, text, text, jsonb, numeric) TO fatturazione_app;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Attività = id dello spazio ClickUp (#66, #73). Il nome non si salva. heyciar archiviato: progetto fermo (#79).
INSERT INTO business (id, colore, stato, aggiornato_da) VALUES
  ('901510121735',     '#0f9a93', 'attivo',     'migrazione 007'),   -- Wisp-Internet = reti.gazzolaelia.it
  ('90158195857',      '#7a6fe0', 'attivo',     'migrazione 007'),   -- Studio 3D & Render = visual.gazzolaelia.it
  ('1201170000006998', '#2f6fed', 'archiviato', 'migrazione 007');   -- heyciar.it

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. Conversione delle etichette vecchie negli id degli spazi. La tabella di corrispondenza è temporanea (sparisce comunque a fine sessione) e si elimina in fondo.
CREATE TEMP TABLE conv_business (vecchio text PRIMARY KEY, nuovo text NOT NULL);
INSERT INTO conv_business (vecchio, nuovo) VALUES
  ('reti.gazzolaelia.it',   '901510121735'),
  ('visual.gazzolaelia.it', '90158195857'),
  ('heyciar.it',            '1201170000006998');

DO $m$
DECLARE
  v_n int;
  v_riga record;
BEGIN
  -- documenti: l'UPDATE non è bloccato da nessun trigger (documenti_no_delete riguarda solo il DELETE).
  UPDATE documenti d SET business = c.nuovo FROM conv_business c WHERE d.business = c.vecchio;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '007: documenti convertiti agli id degli spazi: %', v_n;

  -- Documenti che restano con un'etichetta che non è un id convertito (es. serrandasu.it, gazzolaelia.it) o senza attività: NON si toccano.
  FOR v_riga IN
    SELECT business, count(*) AS n FROM documenti
     WHERE business IS NOT NULL AND business NOT IN (SELECT nuovo FROM conv_business)
     GROUP BY business ORDER BY business
  LOOP
    RAISE NOTICE '007: documenti NON convertiti, etichetta "%": %', v_riga.business, v_riga.n;
  END LOOP;
  SELECT count(*) INTO v_n FROM documenti WHERE business IS NULL;
  IF v_n > 0 THEN RAISE NOTICE '007: documenti senza attività (business nullo): %', v_n; END IF;

  -- Risposte rapide, utenti e regole SLA: nella pratica vuote (005 e 006 sono appena applicate e nessun codice le ha usate), ma se hanno righe
  -- con le etichette vecchie vanno convertite. audit_log NON si tocca: è append-only.
  UPDATE risposte_rapide r SET business = c.nuovo FROM conv_business c WHERE r.business = c.vecchio;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '007: risposte rapide convertite: %', v_n;

  UPDATE utenti_dashboard u SET business = ARRAY(
      SELECT COALESCE(c.nuovo, x.b) FROM unnest(u.business) WITH ORDINALITY AS x(b, i) LEFT JOIN conv_business c ON c.vecchio = x.b ORDER BY x.i)
   WHERE u.business && ARRAY(SELECT vecchio FROM conv_business);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '007: utenti con attività convertite: %', v_n;

  -- sla_business è la chiave di sla_piani (FK senza ON UPDATE CASCADE): si copia la riga col nuovo id, si spostano i piani e si toglie la vecchia.
  -- Se il nuovo id esiste già vince la riga che c'è (ON CONFLICT DO NOTHING) e un conflitto sui piani fa fallire la migrazione (fail closed).
  INSERT INTO sla_business (business, prima_risposta_ore, risoluzione_ore, piano_predefinito, aggiornato_il, aggiornato_da)
    SELECT c.nuovo, s.prima_risposta_ore, s.risoluzione_ore, s.piano_predefinito, s.aggiornato_il, s.aggiornato_da
      FROM sla_business s JOIN conv_business c ON c.vecchio = s.business
    ON CONFLICT (business) DO NOTHING;
  UPDATE sla_piani p SET business = c.nuovo FROM conv_business c WHERE p.business = c.vecchio;
  DELETE FROM sla_business s USING conv_business c WHERE s.business = c.vecchio;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '007: regole SLA convertite: %', v_n;
END $m$;

DROP TABLE conv_business;

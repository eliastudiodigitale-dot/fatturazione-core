-- Verifica della migrazione 007 (SOLA LETTURA): ogni riga di controllo stampata è "OK <controllo>" oppure "KO <controllo>"; le righe "INFO" sono solo informative.
-- Si esegue col Job owner tramite scripts/rilascio/verifica-007.sh (psql -1: una transazione, qui dichiarata di sola lettura).
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
WITH c(ord, nome, ok) AS (
  SELECT 1, 'documenti.totale: numeric(12,2) NOT NULL',
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'documenti' AND column_name = 'totale'
            AND data_type = 'numeric' AND numeric_precision = 12 AND numeric_scale = 2 AND is_nullable = 'NO')
  -- Dopo S2 i documenti nuovi non hanno righe nel payload (nel DB resta solo il totale, #74): il controllo 2 riguarda solo i documenti che le hanno ancora
  -- (emessi prima di S2, finché lo script di pulizia non le toglie, #63.6). Un payload senza righe non è una differenza.
  -- Dalla 013 un totale corretto in ClickUp arriva nel DB (#207): un documento è fuori dal controllo solo se il totale coincide con l'ultimo annotato da ClickUp
  -- nello storico (quanti hanno un'annotazione lo dice la riga INFO). Ogni altra differenza resta un KO, come prima della 013.
  UNION ALL SELECT 2, 'documenti.totale coincide con la somma delle righe del payload, dove le righe ci sono ancora e il totale non arriva da ClickUp',
    NOT EXISTS (SELECT 1 FROM documenti d
      WHERE jsonb_typeof(d.payload->'righe') = 'array'
        AND d.totale IS DISTINCT FROM COALESCE((SELECT round(sum((r->>'importo')::numeric), 2) FROM jsonb_array_elements(d.payload->'righe') r), 0)
        AND d.totale IS DISTINCT FROM (SELECT (s.dettaglio->>'totale')::numeric FROM storico s
          WHERE s.documento_id = d.id AND s.dettaglio->>'da' = 'clickup' AND s.dettaglio ? 'totale' ORDER BY s.id DESC LIMIT 1))
  UNION ALL SELECT 3, 'riserva_numero: esiste solo la firma a 6 parametri (con totale numeric)',
    (SELECT array_agg(pg_get_function_identity_arguments(p.oid) ORDER BY pg_get_function_identity_arguments(p.oid)) FROM pg_proc p WHERE p.proname = 'riserva_numero' AND p.pronamespace = 'public'::regnamespace)
    = ARRAY['p_ref text, p_tipo text, p_fonte text, p_business text, p_payload jsonb, p_totale numeric']
  UNION ALL SELECT 4, 'riserva_numero: SECURITY DEFINER con search_path fisso (public, pg_temp)',
    (SELECT bool_and(p.prosecdef AND p.proconfig @> ARRAY['search_path=public, pg_temp']) FROM pg_proc p WHERE p.proname = 'riserva_numero' AND p.pronamespace = 'public'::regnamespace)
  UNION ALL SELECT 5, 'riserva_numero: EXECUTE a fatturazione_app e non a PUBLIC',
    has_function_privilege('fatturazione_app', 'riserva_numero(text, text, text, text, jsonb, numeric)', 'EXECUTE')
    AND NOT has_function_privilege('public', 'riserva_numero(text, text, text, text, jsonb, numeric)', 'EXECUTE')
  UNION ALL SELECT 6, 'fatturazione_app: UPDATE su documenti solo nelle 7 colonne attese, più business (012), totale e data_riserva (013) se applicate',
    (SELECT array_remove(array_remove(array_remove(array_agg(column_name::text ORDER BY column_name), 'business'), 'totale'), 'data_riserva') FROM information_schema.column_privileges
       WHERE grantee = 'fatturazione_app' AND table_schema = 'public' AND table_name = 'documenti' AND privilege_type = 'UPDATE')
    = ARRAY['clickup_task_id','data_pagamento','metodo_pagamento','note_annullo','pagato_registrato_da','scadenza','stato']
  UNION ALL SELECT 7, 'business: reti e visual attive, heyciar archiviato, con id degli spazi ClickUp',
    (SELECT array_agg(id || ':' || stato ORDER BY id) FROM business WHERE id IN ('901510121735','90158195857','1201170000006998'))
    = ARRAY['1201170000006998:archiviato','901510121735:attivo','90158195857:attivo']
  UNION ALL SELECT 8, 'documenti: nessuna etichetta vecchia convertibile rimasta (reti.gazzolaelia.it, visual.gazzolaelia.it, heyciar.it)',
    NOT EXISTS (SELECT 1 FROM documenti WHERE business IN ('reti.gazzolaelia.it','visual.gazzolaelia.it','heyciar.it'))
  UNION ALL SELECT 9, 'documenti: trigger documenti_no_delete ancora presente e attivo',
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'documenti'::regclass AND tgname = 'documenti_no_delete' AND tgenabled = 'O')
  UNION ALL SELECT 10, 'documenti: nessuna colonna di dati del cliente (cliente_task_id, rif_proforma) aggiunta (#74)',
    NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'documenti' AND column_name IN ('cliente_task_id','rif_proforma'))
)
SELECT CASE WHEN ok THEN 'OK ' ELSE 'KO ' END || nome FROM c ORDER BY ord;

-- Informazioni (non fanno fallire la verifica): documenti per attività. Le etichette che non sono un id di spazio convertito sono documenti storici
-- NON convertiti dalla 007 (es. serrandasu.it, gazzolaelia.it) o senza attività: vanno guardati a mano.
SELECT 'INFO documenti per attività: ' || COALESCE(business, '(senza attività)') || ' = ' || count(*)
  || CASE WHEN business IN ('901510121735','90158195857','1201170000006998') THEN '' ELSE '  <- NON convertita' END
  FROM documenti GROUP BY business ORDER BY business NULLS LAST;
SELECT 'INFO documenti con righe nel payload (emessi prima di S2, da svuotare con lo script di pulizia): ' || count(*) FROM documenti d
  WHERE jsonb_typeof(d.payload->'righe') = 'array';
SELECT 'INFO documenti con il totale preso da ClickUp: ' || count(DISTINCT documento_id) FROM storico WHERE dettaglio->>'da' = 'clickup' AND dettaglio ? 'totale';
SELECT 'INFO documenti con totale 0: ' || count(*) FROM documenti WHERE totale = 0;

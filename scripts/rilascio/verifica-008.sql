-- Verifica della migrazione 008 (SOLA LETTURA): ogni riga di controllo stampata è "OK <controllo>" oppure "KO <controllo>"; le righe "INFO" sono solo informative.
-- Si esegue col Job owner tramite scripts/rilascio/verifica-008.sh (psql -1: una transazione, qui dichiarata di sola lettura).
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
WITH c(ord, nome, ok) AS (
  SELECT 1, 'tabella avvisi presente con le colonne attese',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'avvisi')
    = ARRAY['business','codice','creato_il','gravita','id','impronta','letto_da','letto_il','ripetizioni','testo','ultimo_il']
  UNION ALL SELECT 2, 'CHECK sulla gravità (critico, errore, normale)',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'avvisi'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%critico%errore%normale%')
  UNION ALL SELECT 3, 'indici: non letti (parziale), impronta, ultimo_il',
    (SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'avvisi' AND indexname IN ('avvisi_non_letti','avvisi_impronta','avvisi_ultimo')) = 3
    AND EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'avvisi' AND indexname = 'avvisi_non_letti' AND indexdef LIKE '%WHERE (letto_il IS NULL)%')
  UNION ALL SELECT 4, 'trigger: DELETE solo oltre 90 giorni e TRUNCATE bloccato, entrambi attivi',
    (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'avvisi'::regclass AND NOT tgisinternal AND tgname IN ('avvisi_solo_vecchi','avvisi_no_truncate') AND tgenabled = 'O') = 2
  UNION ALL SELECT 5, 'fatturazione_app: UPDATE solo su ultimo_il, ripetizioni, letto_il, letto_da',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.column_privileges
       WHERE grantee = 'fatturazione_app' AND table_schema = 'public' AND table_name = 'avvisi' AND privilege_type = 'UPDATE')
    = ARRAY['letto_da','letto_il','ripetizioni','ultimo_il']
  UNION ALL SELECT 6, 'fatturazione_app: INSERT solo su gravita, codice, testo, business, impronta',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.column_privileges
       WHERE grantee = 'fatturazione_app' AND table_schema = 'public' AND table_name = 'avvisi' AND privilege_type = 'INSERT')
    = ARRAY['business','codice','gravita','impronta','testo']
  UNION ALL SELECT 7, 'fatturazione_app: SELECT e DELETE sulla tabella, nessun TRUNCATE',
    has_table_privilege('fatturazione_app', 'avvisi', 'SELECT') AND has_table_privilege('fatturazione_app', 'avvisi', 'DELETE')
    AND NOT has_table_privilege('fatturazione_app', 'avvisi', 'TRUNCATE')
  UNION ALL SELECT 8, 'fatturazione_app: uso della sequenza degli id',
    has_sequence_privilege('fatturazione_app', 'avvisi_id_seq', 'USAGE')
)
SELECT CASE WHEN ok THEN 'OK ' ELSE 'KO ' END || nome FROM c ORDER BY ord;

-- Informazioni (non fanno fallire la verifica).
SELECT 'INFO avvisi salvati: ' || count(*) || ' (non letti: ' || count(*) FILTER (WHERE letto_il IS NULL) || ', critici: ' || count(*) FILTER (WHERE gravita = 'critico') || ')' FROM avvisi;
SELECT 'INFO avvisi più vecchi di 90 giorni (li cancella la pulizia oraria del servizio): ' || count(*) FROM avvisi WHERE ultimo_il < now() - interval '90 days';

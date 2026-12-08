-- Verifica della migrazione 006 (SOLA LETTURA): ogni riga stampata è "OK <controllo>" oppure "KO <controllo>".
-- Si esegue col Job owner tramite scripts/rilascio/verifica-006.sh (psql -1: una transazione, qui dichiarata di sola lettura).
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
WITH c(nome, ok) AS (
  SELECT 'business: solo id, colore, stato e date (nessun nome, nessun seed richiesto)',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'business')
    = ARRAY['aggiornato_da','aggiornato_il','colore','creato_il','id','stato']
  UNION ALL SELECT 'nessuna colonna cifrata o indice HMAC su tabelle di dati di terzi (#59)',
    NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name NOT IN ('segreti', 'segreti_meta')
       AND (column_name LIKE '%\_cifrat%' OR column_name LIKE '%\_idx'))
  UNION ALL SELECT 'tabelle e vista nuove: 7',
    (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'
       AND table_name IN ('business','impostazioni','segreti','segreti_meta','audit_log','sessioni','pagamenti')) = 7
  UNION ALL SELECT 'documenti: 4 colonne di pagamento',
    (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'documenti'
       AND column_name IN ('data_pagamento','scadenza','metodo_pagamento','pagato_registrato_da')) = 4
  UNION ALL SELECT 'fatturazione_app: UPDATE su documenti solo nelle 7 colonne attese',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.column_privileges
       WHERE grantee = 'fatturazione_app' AND table_schema = 'public' AND table_name = 'documenti' AND privilege_type = 'UPDATE')
    = ARRAY['clickup_task_id','data_pagamento','metodo_pagamento','note_annullo','pagato_registrato_da','scadenza','stato']
  UNION ALL SELECT 'fatturazione_app: DELETE solo su sessioni',
    (SELECT array_agg(table_name::text ORDER BY table_name) FROM information_schema.role_table_grants
       WHERE grantee = 'fatturazione_app' AND table_schema = 'public' AND privilege_type = 'DELETE') = ARRAY['sessioni']
  UNION ALL SELECT 'fatturazione_app: nessun TRUNCATE sulle tabelle nuove',
    NOT (has_table_privilege('fatturazione_app', 'business', 'TRUNCATE') OR has_table_privilege('fatturazione_app', 'impostazioni', 'TRUNCATE')
      OR has_table_privilege('fatturazione_app', 'segreti', 'TRUNCATE') OR has_table_privilege('fatturazione_app', 'audit_log', 'TRUNCATE')
      OR has_table_privilege('fatturazione_app', 'sessioni', 'TRUNCATE') OR has_table_privilege('fatturazione_app', 'pagamenti', 'TRUNCATE'))
  UNION ALL SELECT 'audit_log: trigger append-only e anti-TRUNCATE presenti',
    (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'audit_log'::regclass AND tgname IN ('audit_log_append_only','audit_log_no_truncate')) = 2
)
SELECT CASE WHEN ok THEN 'OK ' ELSE 'KO ' END || nome FROM c;

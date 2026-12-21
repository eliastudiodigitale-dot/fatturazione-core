-- Verifica della migrazione 011 (SOLA LETTURA): ogni riga di controllo stampata è "OK <controllo>" oppure "KO <controllo>"; le righe "INFO" sono solo informative.
-- Si esegue col Job owner tramite scripts/rilascio/verifica-011.sh (psql -1: una transazione, qui dichiarata di sola lettura).
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT to_regclass('public.export_cursore') IS NOT NULL
   AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'audit_log' AND column_name = 'txid') AS applicata \gset
\if :applicata
WITH c(ord, nome, ok) AS (
  SELECT 1, 'audit_log: colonna txid (xid8, obbligatoria, valorizzata dal DB)',
    EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = 'audit_log'::regclass AND a.attname = 'txid' AND a.atttypid = 'xid8'::regtype AND a.attnotnull
               AND pg_get_expr(d.adbin, d.adrelid) = 'pg_current_xact_id()')
  UNION ALL SELECT 2, 'audit_log: indice (txid, id) presente',
    EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'audit_log' AND indexname = 'audit_log_export' AND indexdef ~ '\(txid, id\)')
  UNION ALL SELECT 3, 'export_cursore: colonne attese',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'export_cursore')
    = ARRAY['chiavi','cursore_id','cursore_impronte','cursore_ms','cursore_txid','flusso','in_sospeso','sequenza','ultimo_errore','ultimo_hash','ultimo_successo','ultimo_tentativo']
  UNION ALL SELECT 4, 'export_cursore: una riga per operazioni, accessi e accessi_admin',
    (SELECT array_agg(flusso ORDER BY flusso) FROM export_cursore) = ARRAY['accessi','accessi_admin','operazioni']
  UNION ALL SELECT 5, 'export_cursore: trigger solo-avanti e anti-TRUNCATE attivi',
    (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'export_cursore'::regclass AND tgname IN ('export_cursore_avanti','export_cursore_no_truncate') AND tgenabled = 'O') = 2
  UNION ALL SELECT 6, 'audit_log: trigger append-only e anti-TRUNCATE attivi',
    (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'audit_log'::regclass AND tgname IN ('audit_log_append_only','audit_log_no_truncate') AND tgenabled = 'O') = 2
  UNION ALL SELECT 7, 'audit_log: cancellazione solo oltre 30 giorni e solo se esportata',
    (SELECT prosrc ~ '30 days' AND prosrc ~ 'export_cursore' AND prosrc !~ '365' FROM pg_proc WHERE oid = 'audit_log_blocca()'::regprocedure)
  UNION ALL SELECT 8, 'pulisci_audit_log: SECURITY DEFINER dell''owner di audit_log, search_path fisso',
    (SELECT p.prosecdef AND p.proowner = (SELECT relowner FROM pg_class WHERE oid = 'audit_log'::regclass)
        AND array_to_string(p.proconfig, ',') ~ 'search_path=pg_catalog, pg_temp'
       FROM pg_proc p WHERE p.oid = to_regprocedure('pulisci_audit_log(integer)'))
  UNION ALL SELECT 9, 'pulisci_audit_log: la esegue fatturazione_app e non PUBLIC',
    has_function_privilege('fatturazione_app', 'pulisci_audit_log(integer)', 'EXECUTE')
    AND NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) x
                     WHERE p.oid = to_regprocedure('pulisci_audit_log(integer)') AND x.grantee = 0)
  UNION ALL SELECT 10, 'fatturazione_app su export_cursore: legge, non inserisce, non cancella, non svuota',
    has_table_privilege('fatturazione_app', 'export_cursore', 'SELECT')
    AND NOT (has_any_column_privilege('fatturazione_app', 'export_cursore', 'INSERT')
      OR has_table_privilege('fatturazione_app', 'export_cursore', 'DELETE') OR has_table_privilege('fatturazione_app', 'export_cursore', 'TRUNCATE'))
  UNION ALL SELECT 11, 'fatturazione_app su export_cursore: aggiorna solo le colonne dello stato, mai flusso',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.column_privileges
      WHERE grantee = 'fatturazione_app' AND table_schema = 'public' AND table_name = 'export_cursore' AND privilege_type = 'UPDATE')
    = ARRAY['chiavi','cursore_id','cursore_impronte','cursore_ms','cursore_txid','in_sospeso','sequenza','ultimo_errore','ultimo_hash','ultimo_successo','ultimo_tentativo']
  UNION ALL SELECT 12, 'fatturazione_app su audit_log: non cancella, non modifica, non scrive txid, inserisce ancora il registro',
    NOT (has_table_privilege('fatturazione_app', 'audit_log', 'DELETE') OR has_any_column_privilege('fatturazione_app', 'audit_log', 'UPDATE')
      OR has_table_privilege('fatturazione_app', 'audit_log', 'TRUNCATE') OR has_column_privilege('fatturazione_app', 'audit_log', 'txid', 'INSERT'))
    AND (SELECT bool_and(has_column_privilege('fatturazione_app', 'audit_log', col, 'INSERT'))
           FROM unnest(ARRAY['chi','ruolo','azione','oggetto','business','dettagli','rete']) col)
  UNION ALL SELECT 13, 'punto di ripresa e registro coerenti con le transazioni di questo database (KO dopo un ripristino non riallineato)',
    NOT EXISTS (SELECT 1 FROM export_cursore WHERE cursore_txid >= pg_snapshot_xmax(pg_current_snapshot()))
    AND NOT EXISTS (SELECT 1 FROM audit_log WHERE txid >= pg_snapshot_xmax(pg_current_snapshot()))
)
SELECT CASE WHEN COALESCE(ok, false) THEN 'OK ' ELSE 'KO ' END || nome FROM c ORDER BY ord;

-- Informazioni (non fanno fallire la verifica).
SELECT 'INFO export ' || flusso || ': file ' || sequenza || ', ultimo successo ' || COALESCE(ultimo_successo::text, 'mai') || ', ultimo errore ' || COALESCE(ultimo_errore, 'nessuno')
       || CASE WHEN in_sospeso IS NOT NULL THEN ', un file in sospeso' ELSE '' END
  FROM export_cursore ORDER BY flusso;
SELECT 'INFO registro: ' || count(*) || ' righe, di cui ' || count(*) FILTER (WHERE quando < now() - interval '30 days') || ' oltre 30 giorni' FROM audit_log;
\else
SELECT 'KO la migrazione 011 non risulta applicata (manca export_cursore o audit_log.txid)';
\endif

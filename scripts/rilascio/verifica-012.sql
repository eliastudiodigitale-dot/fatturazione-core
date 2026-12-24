-- Verifica della migrazione 012 (SOLA LETTURA): ogni riga di controllo stampata è "OK <controllo>" oppure "KO <controllo>".
-- Si esegue col Job owner tramite scripts/rilascio/verifica-012.sh (psql -1: una transazione, qui dichiarata di sola lettura).
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
WITH c(ord, nome, ok) AS (
  SELECT 1, 'fatturazione_app: UPDATE su documenti.business', has_column_privilege('fatturazione_app', 'documenti', 'business', 'UPDATE')
  UNION ALL SELECT 2, 'fatturazione_app: nessun UPDATE su numero, anno, tipo, totale, data_riserva',
    NOT (has_column_privilege('fatturazione_app', 'documenti', 'numero', 'UPDATE') OR has_column_privilege('fatturazione_app', 'documenti', 'anno', 'UPDATE')
      OR has_column_privilege('fatturazione_app', 'documenti', 'tipo', 'UPDATE') OR has_column_privilege('fatturazione_app', 'documenti', 'totale', 'UPDATE')
      OR has_column_privilege('fatturazione_app', 'documenti', 'data_riserva', 'UPDATE'))
  UNION ALL SELECT 3, 'fatturazione_app: nessun DELETE su documenti', NOT has_table_privilege('fatturazione_app', 'documenti', 'DELETE')
)
SELECT CASE WHEN COALESCE(ok, false) THEN 'OK ' ELSE 'KO ' END || nome FROM c ORDER BY ord;

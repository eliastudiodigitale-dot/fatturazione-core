-- Verifica della migrazione 010 (SOLA LETTURA): ogni riga di controllo stampata è "OK <controllo>" oppure "KO <controllo>"; le righe "INFO" sono solo informative.
-- Si esegue col Job owner tramite scripts/rilascio/verifica-010.sh (psql -1: una transazione, qui dichiarata di sola lettura).
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
WITH c(ord, nome, ok) AS (
  SELECT 1, 'contatori: un solo CHECK di tipo, ammette fattura, proforma e nota_credito',
    (SELECT count(*) FROM pg_constraint WHERE conrelid = 'contatori'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mtipo\M') = 1
    AND (SELECT bool_and(pg_get_constraintdef(oid) ~ 'fattura' AND pg_get_constraintdef(oid) ~ 'proforma' AND pg_get_constraintdef(oid) ~ 'nota_credito')
           FROM pg_constraint WHERE conrelid = 'contatori'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mtipo\M')
  UNION ALL SELECT 2, 'documenti: un solo CHECK di tipo, ammette fattura, proforma e nota_credito',
    (SELECT count(*) FROM pg_constraint WHERE conrelid = 'documenti'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mtipo\M') = 1
    AND (SELECT bool_and(pg_get_constraintdef(oid) ~ 'fattura' AND pg_get_constraintdef(oid) ~ 'proforma' AND pg_get_constraintdef(oid) ~ 'nota_credito')
           FROM pg_constraint WHERE conrelid = 'documenti'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\mtipo\M')
  UNION ALL SELECT 3, 'documenti: il CHECK sullo stato è rimasto (riservato, creato, inviato_sdi, consegnato, annullato)',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'documenti'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ 'riservato' AND pg_get_constraintdef(oid) ~ 'annullato' AND pg_get_constraintdef(oid) !~ '\mtipo\M')
  UNION ALL SELECT 4, 'documenti: UNIQUE (anno, tipo, numero) presente (numerazione propria per tipo)',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'documenti'::regclass AND contype = 'u' AND pg_get_constraintdef(oid) = 'UNIQUE (anno, tipo, numero)')
  UNION ALL SELECT 5, 'contatori: chiave primaria (anno, tipo) presente (un contatore per anno e tipo)',
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'contatori'::regclass AND contype = 'p' AND pg_get_constraintdef(oid) = 'PRIMARY KEY (anno, tipo)')
  UNION ALL SELECT 6, 'nessuna colonna nuova: documenti ha le colonne attese',
    (SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'documenti' AND column_name IN ('ref','tipo','numero','note_annullo'))
    = ARRAY['note_annullo','numero','ref','tipo']
)
SELECT CASE WHEN COALESCE(ok, false) THEN 'OK ' ELSE 'KO ' END || nome FROM c ORDER BY ord;

-- Informazioni (non fanno fallire la verifica).
SELECT 'INFO note di credito emesse: ' || count(*) || ' (stato riservato: ' || count(*) FILTER (WHERE stato = 'riservato') || ')' FROM documenti WHERE tipo = 'nota_credito';
SELECT 'INFO contatore nota_credito ' || anno || ': ' || ultimo FROM contatori WHERE tipo = 'nota_credito' ORDER BY anno;
SELECT 'INFO riserva_numero a 6 parametri (007, serve al codice nuovo): ' || CASE WHEN EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'riserva_numero' AND pronargs = 6) THEN 'presente' ELSE 'MANCA (applicare la 007)' END;

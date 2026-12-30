-- Dopo togli-prova, in sola lettura: documenti assenti, contatori al numero precedente, trigger riaccesi.
SET TRANSACTION READ ONLY;
-- Lo stesso blocco di togli-scrivi-testa.sql: se quella transazione è ancora aperta si aspetta che finisca; oltre il tempo il Job fallisce (non si sa).
SET LOCAL lock_timeout = '15s';
SELECT pg_advisory_xact_lock(hashtext('sdi|ordine-data')) IS NOT NULL;
\pset tuples_only on
\pset format unaligned
WITH c(ord, nome, ok) AS (
  SELECT 1, 'i documenti di prova non ci sono più', NOT EXISTS (SELECT 1 FROM documenti WHERE anno = __ANNO__ AND ((tipo = 'proforma' AND numero = __PF__) OR (tipo = 'fattura' AND numero = __FT__) OR (tipo = 'nota_credito' AND numero = __NC__)))
  UNION ALL SELECT 2, 'contatore proforme __ANNO__ tornato al numero precedente', (SELECT ultimo FROM contatori WHERE anno = __ANNO__ AND tipo = 'proforma') = __PF__ - 1
  UNION ALL SELECT 3, 'contatore fatture __ANNO__ a posto', __FT__ = 0 OR (SELECT ultimo FROM contatori WHERE anno = __ANNO__ AND tipo = 'fattura') = __FT__ - 1
  UNION ALL SELECT 4, 'contatore note di credito __ANNO__ a posto', __NC__ = 0 OR (SELECT ultimo FROM contatori WHERE anno = __ANNO__ AND tipo = 'nota_credito') = __NC__ - 1
  UNION ALL SELECT 5, 'trigger contro le cancellazioni di nuovo attivi',
    (SELECT count(*) FROM pg_trigger WHERE tgname IN ('documenti_no_delete', 'storico_append_only') AND tgenabled = 'O') = 2
)
SELECT CASE WHEN COALESCE(ok, false) THEN 'OK ' ELSE 'KO ' END || nome FROM c ORDER BY ord;

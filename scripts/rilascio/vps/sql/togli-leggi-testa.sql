-- Che cosa toglierebbe togli-prova (#211). SOLA LETTURA: solo numeri, stati, fonte e id.
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT 'DOC ' || tipo || ' ' || numero || '/' || anno || ' stato=' || stato || ' fonte=' || fonte || ' totale=' || totale || ' task=' || COALESCE(clickup_task_id, '-')
  FROM documenti WHERE anno = __ANNO__ AND ((tipo = 'proforma' AND numero = __PF__) OR (tipo = 'fattura' AND numero = __FT__) OR (tipo = 'nota_credito' AND numero = __NC__)) ORDER BY tipo DESC;
SELECT 'COLLEGATE storico=' || (SELECT count(*) FROM storico s JOIN documenti d ON d.id = s.documento_id
         WHERE d.anno = __ANNO__ AND ((d.tipo = 'proforma' AND d.numero = __PF__) OR (d.tipo = 'fattura' AND d.numero = __FT__) OR (d.tipo = 'nota_credito' AND d.numero = __NC__)))
  || ' pagamenti=' || (SELECT count(*) FROM pagamenti g JOIN documenti d ON d.id = g.documento_id
         WHERE d.anno = __ANNO__ AND ((d.tipo = 'proforma' AND d.numero = __PF__) OR (d.tipo = 'fattura' AND d.numero = __FT__) OR (d.tipo = 'nota_credito' AND d.numero = __NC__)));
SELECT 'NO ' || motivo FROM (

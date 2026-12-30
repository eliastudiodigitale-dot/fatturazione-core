  ) m;
  IF v IS NOT NULL THEN RAISE EXCEPTION 'RIFIUTO: %', v; END IF;
END $c$;
INSERT INTO audit_log (chi, azione, oggetto, dettagli)
  SELECT 'servizio:togli-prova', 'documento.prova_rimosso', 'proforma __PF__/__ANNO__',
         jsonb_build_object('anno', __ANNO__, 'proforma', __PF__, 'fattura', __FT__, 'task', clickup_task_id, 'nota', __NC__,
           'task_nota', (SELECT clickup_task_id FROM documenti WHERE anno = __ANNO__ AND tipo = 'nota_credito' AND numero = __NC__))
    FROM documenti WHERE anno = __ANNO__ AND tipo = 'proforma' AND numero = __PF__;
-- I due trigger che vietano le cancellazioni si spengono solo qui dentro: il comando che li riaccende è nella stessa transazione.
ALTER TABLE documenti DISABLE TRIGGER documenti_no_delete;
ALTER TABLE storico DISABLE TRIGGER storico_append_only;
DELETE FROM pagamenti WHERE documento_id IN (SELECT id FROM documenti WHERE anno = __ANNO__ AND ((tipo = 'proforma' AND numero = __PF__) OR (tipo = 'fattura' AND numero = __FT__) OR (tipo = 'nota_credito' AND numero = __NC__)));
DELETE FROM storico WHERE documento_id IN (SELECT id FROM documenti WHERE anno = __ANNO__ AND ((tipo = 'proforma' AND numero = __PF__) OR (tipo = 'fattura' AND numero = __FT__) OR (tipo = 'nota_credito' AND numero = __NC__)));
DELETE FROM documenti WHERE anno = __ANNO__ AND ((tipo = 'proforma' AND numero = __PF__) OR (tipo = 'fattura' AND numero = __FT__) OR (tipo = 'nota_credito' AND numero = __NC__));
ALTER TABLE documenti ENABLE TRIGGER documenti_no_delete;
ALTER TABLE storico ENABLE TRIGGER storico_append_only;
UPDATE contatori SET ultimo = __PF__ - 1 WHERE anno = __ANNO__ AND tipo = 'proforma';
UPDATE contatori SET ultimo = __FT__ - 1 WHERE anno = __ANNO__ AND tipo = 'fattura' AND __FT__ > 0;
UPDATE contatori SET ultimo = __NC__ - 1 WHERE anno = __ANNO__ AND tipo = 'nota_credito' AND __NC__ > 0;
SELECT 'TOLTI';

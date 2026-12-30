-- Motivi per cui i documenti di prova NON si tolgono (#211): nessuna riga = si può. Stessa interrogazione per l'anteprima e dentro la transazione.
WITH p AS (SELECT * FROM documenti WHERE anno = __ANNO__ AND tipo = 'proforma' AND numero = __PF__),
     f AS (SELECT * FROM documenti WHERE anno = __ANNO__ AND tipo = 'fattura' AND numero = __FT__),
     n AS (SELECT * FROM documenti WHERE anno = __ANNO__ AND tipo = 'nota_credito' AND numero = __NC__),
     via AS (SELECT * FROM p UNION ALL SELECT * FROM f UNION ALL SELECT * FROM n)
SELECT motivo FROM (
  SELECT 'la proforma __PF__/__ANNO__ non esiste' AS motivo WHERE NOT EXISTS (SELECT 1 FROM p)
  UNION ALL SELECT 'la fattura __FT__/__ANNO__ non esiste' WHERE __FT__ > 0 AND NOT EXISTS (SELECT 1 FROM f)
  UNION ALL SELECT 'la nota di credito __NC__/__ANNO__ non esiste' WHERE __NC__ > 0 AND NOT EXISTS (SELECT 1 FROM n)
  UNION ALL SELECT 'il contatore delle note di credito non è fermo alla __NC__ (è arrivato un altro documento, o il numero non è l''ultimo)'
    WHERE __NC__ > 0 AND COALESCE((SELECT ultimo FROM contatori WHERE anno = __ANNO__ AND tipo = 'nota_credito'), 0) <> __NC__
  UNION ALL SELECT 'esiste una nota di credito con un numero successivo alla __NC__' WHERE __NC__ > 0 AND EXISTS (SELECT 1 FROM documenti WHERE anno = __ANNO__ AND tipo = 'nota_credito' AND numero > __NC__)
  UNION ALL SELECT 'la nota di credito __NC__/__ANNO__ non si riferisce alla fattura __FT__/__ANNO__' WHERE EXISTS (SELECT 1 FROM n WHERE ref IS DISTINCT FROM 'dashboard|nc:' || (SELECT id FROM f) || '|nota_credito')
  UNION ALL SELECT 'la nota di credito non ha una task di ClickUp' WHERE EXISTS (SELECT 1 FROM n WHERE COALESCE(clickup_task_id, '') = '')
  UNION ALL SELECT 'la nota di credito è sulla stessa task della fattura' WHERE EXISTS (SELECT 1 FROM n, f WHERE n.clickup_task_id = f.clickup_task_id)
  UNION ALL SELECT 'sulla task della nota di credito c''è anche ' || d.tipo || ' ' || d.numero || '/' || d.anno FROM documenti d, n
    WHERE d.clickup_task_id = n.clickup_task_id AND d.id <> n.id
  UNION ALL SELECT 'la task della nota di credito è cambiata dopo il controllo in ClickUp' WHERE '__TASKNC__' <> '' AND EXISTS (SELECT 1 FROM n WHERE clickup_task_id IS DISTINCT FROM '__TASKNC__')
  UNION ALL SELECT 'il contatore delle proforme non è fermo alla __PF__ (è arrivato un altro documento, o il numero non è l''ultimo)'
    WHERE COALESCE((SELECT ultimo FROM contatori WHERE anno = __ANNO__ AND tipo = 'proforma'), 0) <> __PF__
  UNION ALL SELECT 'esiste una proforma con un numero successivo alla __PF__' WHERE EXISTS (SELECT 1 FROM documenti WHERE anno = __ANNO__ AND tipo = 'proforma' AND numero > __PF__)
  UNION ALL SELECT 'il contatore delle fatture non è fermo alla __FT__ (è arrivato un altro documento, o il numero non è l''ultimo)'
    WHERE __FT__ > 0 AND COALESCE((SELECT ultimo FROM contatori WHERE anno = __ANNO__ AND tipo = 'fattura'), 0) <> __FT__
  UNION ALL SELECT 'esiste una fattura con un numero successivo alla __FT__' WHERE __FT__ > 0 AND EXISTS (SELECT 1 FROM documenti WHERE anno = __ANNO__ AND tipo = 'fattura' AND numero > __FT__)
  UNION ALL SELECT 'la proforma non ha una task di ClickUp' WHERE EXISTS (SELECT 1 FROM p WHERE COALESCE(clickup_task_id, '') = '')
  UNION ALL SELECT 'proforma e fattura non sono sulla stessa task' WHERE EXISTS (SELECT 1 FROM p, f WHERE f.clickup_task_id IS DISTINCT FROM p.clickup_task_id)
  UNION ALL SELECT 'la task della proforma è cambiata dopo il controllo in ClickUp' WHERE '__TASK__' <> '' AND EXISTS (SELECT 1 FROM p WHERE clickup_task_id IS DISTINCT FROM '__TASK__')
  UNION ALL SELECT 'sulla stessa task c''è anche ' || d.tipo || ' ' || d.numero || '/' || d.anno || ' (se è la fattura, indicane il numero)' FROM documenti d, p
    WHERE d.clickup_task_id = p.clickup_task_id AND d.id NOT IN (SELECT id FROM via)
      AND NOT (d.tipo = 'proforma' AND d.stato = 'annullato' AND d.anno = p.anno AND d.numero < p.numero)
  UNION ALL SELECT 'dalla proforma è nata un''altra fattura: ' || d.numero || '/' || d.anno FROM documenti d, p
    WHERE d.ref = 'dashboard|conv:' || p.id || '|fattura' AND d.id NOT IN (SELECT id FROM via)
  UNION ALL SELECT 'esiste una nota di credito collegata o successiva alla fattura'
      || CASE WHEN __NC__ = 0 THEN ' (se è quella di prova, indica il suo numero come quarto argomento)' ELSE ' oltre alla __NC__/__ANNO__' END
    WHERE EXISTS (SELECT 1 FROM documenti d, f
    WHERE d.tipo = 'nota_credito' AND d.id NOT IN (SELECT id FROM n) AND (d.ref = 'dashboard|nc:' || f.id || '|nota_credito' OR d.clickup_task_id = f.clickup_task_id OR d.data_riserva >= f.data_riserva))
  UNION ALL SELECT 'la ' || tipo || ' ' || numero || ' arriva da ' || fonte || ': si tolgono solo i documenti nati dal portale' FROM via WHERE fonte <> 'dashboard'
  UNION ALL SELECT 'la ' || tipo || ' ' || numero || ' è legata a Stripe o GoCardless' FROM via WHERE payload->'dati_fonte' ?| ARRAY['stripe', 'gocardless']
  UNION ALL SELECT 'la ' || tipo || ' ' || numero || ' ha un incasso di Stripe o GoCardless' FROM via
    WHERE metodo_pagamento IN ('stripe', 'gocardless') OR pagato_registrato_da IN ('servizio:stripe', 'servizio:gocardless')
  UNION ALL SELECT 'c''è un pagamento di Stripe o GoCardless collegato' FROM pagamenti g JOIN via d ON d.id = g.documento_id
    WHERE g.metodo IN ('stripe', 'gocardless') OR g.riferimento_esterno LIKE 'stripe:%' OR g.riferimento_esterno LIKE 'gocardless:%'
) controlli

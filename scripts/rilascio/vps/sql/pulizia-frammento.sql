-- Payload ridotto alla lista bianca: stessa regola di pulisciPayload (scripts/rilascio/pulisci-dati-storici.ts), confrontata nei test.
-- "pulito" è NULL se il payload non è un oggetto: quel documento non si tocca.
SELECT d.id, d.anno, d.tipo, d.numero, d.clickup_task_id, d.payload,
  CASE WHEN jsonb_typeof(d.payload) = 'object' THEN
    COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(d.payload) e
               WHERE e.key IN ('impronta', 'rata', 'versione') AND jsonb_typeof(e.value) IN ('string', 'number', 'boolean', 'null')), '{}'::jsonb)
    || CASE WHEN jsonb_typeof(d.payload->'dati_fonte') = 'object' THEN
         jsonb_build_object('dati_fonte', COALESCE((
           SELECT jsonb_object_agg(f.key, COALESCE((
                    SELECT jsonb_object_agg(c.key, c.value) FROM jsonb_each(f.value) c
                     WHERE jsonb_typeof(c.value) IN ('string', 'number', 'boolean', 'null')
                       AND ((f.key = 'clickup' AND c.key IN ('task_progetto_id', 'list_id_documenti', 'campo_relationship_id'))
                         OR (f.key = 'stripe' AND c.key IN ('invoice_id', 'payment_intent_id', 'numero_stripe', 'account'))
                         OR (f.key = 'gocardless' AND c.key IN ('payment_id', 'subscription_id')))), '{}'::jsonb))
             FROM jsonb_each(d.payload->'dati_fonte') f
            WHERE f.key IN ('clickup', 'stripe', 'gocardless') AND jsonb_typeof(f.value) = 'object'), '{}'::jsonb))
       ELSE '{}'::jsonb END
  END AS pulito
FROM documenti d

), agg AS (
  UPDATE documenti d SET payload = x.pulito FROM x
   WHERE d.id = x.id AND x.pulito IS NOT NULL AND x.pulito IS DISTINCT FROM d.payload AND COALESCE(d.clickup_task_id, '') <> ''
  RETURNING 1
)
SELECT set_config('pulizia.documenti', count(*)::text, true) IS NOT NULL FROM agg;
WITH agg AS (
  UPDATE eventi_ricevuti SET raw = '{}'::jsonb
   WHERE raw <> '{}'::jsonb AND (elaborato OR ricevuto_il <= now() - make_interval(days => 30))
  RETURNING 1
)
SELECT set_config('pulizia.eventi', count(*)::text, true) IS NOT NULL FROM agg;
DO $c$ BEGIN
  IF current_setting('pulizia.prima') <> md5(
    COALESCE((SELECT string_agg(ROW(id, ref, anno, tipo, numero, data_riserva, stato, totale, business, clickup_task_id, data_pagamento)::text, ';' ORDER BY id) FROM documenti), '') || '#' ||
    COALESCE((SELECT string_agg(ROW(anno, tipo, ultimo)::text, ';' ORDER BY anno, tipo) FROM contatori), '') || '#' ||
    COALESCE((SELECT string_agg(ROW(id, fonte, evento_id, elaborato)::text, ';' ORDER BY id) FROM eventi_ricevuti), ''))
  THEN RAISE EXCEPTION 'RIFIUTO: la pulizia avrebbe cambiato numeri, date, totali, stati, contatori o eventi'; END IF;
END $c$;
INSERT INTO audit_log (chi, azione, dettagli) VALUES ('servizio:pulisci-dati-storici', 'dati_storici.puliti',
  jsonb_build_object('documenti_puliti', current_setting('pulizia.documenti')::int, 'eventi_svuotati', current_setting('pulizia.eventi')::int));
SELECT 'documenti_puliti ' || current_setting('pulizia.documenti');
SELECT 'eventi_svuotati ' || current_setting('pulizia.eventi');

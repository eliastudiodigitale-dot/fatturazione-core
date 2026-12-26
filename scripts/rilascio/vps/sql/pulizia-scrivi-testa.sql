-- Pulizia dei vecchi dati dei clienti (#63.6, #85, #209): una sola transazione (il Job usa psql -1). Numeri, date, totali, stati, contatori e id degli
-- eventi non si toccano: lo controlla l'impronta prima e dopo, e se cambia non resta niente di fatto.
\pset tuples_only on
\pset format unaligned
SET LOCAL lock_timeout = '15s';
LOCK TABLE contatori, documenti, eventi_ricevuti IN SHARE ROW EXCLUSIVE MODE;
SELECT set_config('pulizia.prima', md5(
  COALESCE((SELECT string_agg(ROW(id, ref, anno, tipo, numero, data_riserva, stato, totale, business, clickup_task_id, data_pagamento)::text, ';' ORDER BY id) FROM documenti), '') || '#' ||
  COALESCE((SELECT string_agg(ROW(anno, tipo, ultimo)::text, ';' ORDER BY anno, tipo) FROM contatori), '') || '#' ||
  COALESCE((SELECT string_agg(ROW(id, fonte, evento_id, elaborato)::text, ';' ORDER BY id) FROM eventi_ricevuti), '')), true) IS NOT NULL;
WITH x AS (

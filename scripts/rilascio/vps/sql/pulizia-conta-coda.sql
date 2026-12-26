), stato AS (
  SELECT x.*, (x.pulito IS NULL OR x.pulito IS DISTINCT FROM x.payload) AS sporco,
         (x.pulito IS NOT NULL AND COALESCE(x.clickup_task_id, '') <> '') AS abbinato FROM x
)
SELECT r.riga FROM (
  SELECT 1 AS o, 'documenti_totali ' || count(*) AS riga FROM stato
  UNION ALL SELECT 2, 'documenti_con_dati ' || count(*) FROM stato WHERE sporco
  UNION ALL SELECT 3, 'documenti_con_righe ' || count(*) FROM stato WHERE jsonb_typeof(payload->'righe') = 'array'
  UNION ALL SELECT 4, 'documenti_da_pulire ' || count(*) FROM stato WHERE sporco AND abbinato
  UNION ALL SELECT 5, 'documenti_non_abbinati ' || count(*) FROM stato WHERE sporco AND NOT abbinato
  UNION ALL SELECT 6, 'non_abbinato id=' || id || ' ' || tipo || ' ' || numero || '/' || anno FROM stato WHERE sporco AND NOT abbinato
  UNION ALL SELECT 7, 'eventi_con_contenuto ' || count(*) FROM eventi_ricevuti WHERE raw <> '{}'::jsonb
  UNION ALL SELECT 8, 'eventi_da_svuotare ' || count(*) FROM eventi_ricevuti WHERE raw <> '{}'::jsonb AND (elaborato OR ricevuto_il <= now() - make_interval(days => 30))
  -- Solo contati, mai cancellati da qui: se non sono zero vanno guardati.
  UNION ALL SELECT 9, 'altri_note_annullo ' || count(*) FROM documenti WHERE COALESCE(note_annullo, '') <> ''
  UNION ALL SELECT 10, 'altri_storico_con_dati ' || count(*) FROM storico
      WHERE jsonb_typeof(dettaglio) = 'object' AND dettaglio ?| ARRAY['cliente', 'ragione_sociale', 'nome', 'email', 'piva', 'codice_fiscale', 'indirizzo', 'telefono', 'righe', 'note', 'progetto']
) r ORDER BY r.o, r.riga;
SELECT 'FINE';

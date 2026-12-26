-- Fotografia dei documenti, come documenti.sh ma dal database (vale anche a servizio fermo): contatori, conteggi, ultimi 20. SOLA LETTURA, nessun dato dei clienti.
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT 'contatore ' || tipo || ' ' || anno || ' = ' || ultimo FROM contatori ORDER BY anno, tipo;
SELECT 'conteggio ' || tipo || ' ' || anno || ' ' || stato || ' = ' || count(*) FROM documenti GROUP BY tipo, anno, stato ORDER BY anno, tipo, stato;
SELECT 'documento ' || tipo || ' ' || numero || '/' || anno || ' ' || stato || ' fonte=' || fonte || ' attivita=' || COALESCE(business, '-')
  FROM documenti ORDER BY data_riserva DESC, id DESC LIMIT 20;

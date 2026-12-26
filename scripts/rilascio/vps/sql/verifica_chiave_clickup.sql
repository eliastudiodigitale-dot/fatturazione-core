-- Usato solo se CLICKUP_TOKEN non è nel Secret (#210): deve essere salvata nel portale. Sola lettura, nessun valore.
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT CASE WHEN count(*) = 1 THEN 'OK ' ELSE 'KO ' END || 'Chiave API ClickUp salvata nel portale'
  FROM segreti WHERE chiave = 'CLICKUP_TOKEN' AND left(impostata_da, 2) <> 'r:';

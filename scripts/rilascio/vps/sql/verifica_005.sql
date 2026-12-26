-- La 005 non ha uno script di verifica proprio: si controlla qui, in sola lettura, che le sue tabelle ci siano.
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT CASE WHEN count(*) = 4 THEN 'OK ' ELSE 'KO ' END || 'migrazione 005: tabelle utenti_dashboard, risposte_rapide, sla_business, sla_piani'
  FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('utenti_dashboard', 'risposte_rapide', 'sla_business', 'sla_piani');

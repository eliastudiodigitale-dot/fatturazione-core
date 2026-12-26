-- Libera davvero lo spazio dei contenuti cancellati. Gira col Job SENZA -1: VACUUM non sta in una transazione.
VACUUM (FULL, ANALYZE) documenti;
VACUUM (FULL, ANALYZE) eventi_ricevuti;

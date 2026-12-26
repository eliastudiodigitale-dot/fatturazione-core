-- Conteggio dei vecchi dati dei clienti (#63.6, #209). SOLA LETTURA: solo numeri e id, mai i dati.
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
WITH x AS (

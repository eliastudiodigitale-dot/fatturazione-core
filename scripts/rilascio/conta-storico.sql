-- Sola lettura: quante righe ha inserito l'aggiornamento da ClickUp (fonte 'storico'). Con almeno una riga non si torna alla 0.2.1.
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT 'storico=' || count(*) FROM documenti WHERE fonte = 'storico';

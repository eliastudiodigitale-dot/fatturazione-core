-- SOLA LETTURA: le due righe da spostare (proforme 16 e 17 del 2026, #187) prima del cambio. Lo usa scripts/rilascio/sposta-business.sh.
-- "OK ..." = sono esattamente le due attese; "KO ..." = non si tocca nulla. Nessun dato di persone o aziende: solo numeri, stati e attività.
SET TRANSACTION READ ONLY;
\pset tuples_only on
\pset format unaligned
SELECT 'RIGA proforma ' || numero || '/' || anno || ' stato=' || stato || ' attivita=' || COALESCE(business, '(nessuna)')
  FROM documenti WHERE anno = 2026 AND tipo = 'proforma' AND numero IN (16, 17) ORDER BY numero;
SELECT CASE WHEN count(*) = 2 AND count(*) FILTER (WHERE business IN ('gazzolaelia.it', '90158195857')) = 2
                 AND EXISTS (SELECT 1 FROM business WHERE id = '90158195857' AND stato = 'attivo')
            THEN 'OK righe attese, da spostare: ' || count(*) FILTER (WHERE business = 'gazzolaelia.it')
            ELSE 'KO righe non attese: trovate ' || count(*) || ' (ne servono 2, con attivita gazzolaelia.it o 90158195857, e 90158195857 attiva)' END
  FROM documenti WHERE anno = 2026 AND tipo = 'proforma' AND numero IN (16, 17);

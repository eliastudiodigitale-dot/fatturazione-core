-- Toglie i documenti di prova e riporta i contatori (#211). Una sola transazione (il Job usa psql -1): se qualcosa non va, trigger, righe e contatori
-- restano com'erano. I lock sono quelli di chi assegna i numeri (riserva_numero: riga del contatore; fatture: ordine delle date), presi nello stesso ordine.
\pset tuples_only on
\pset format unaligned
SET LOCAL lock_timeout = '15s';
SELECT pg_advisory_xact_lock(hashtext('sdi|ordine-data')) IS NOT NULL;
SELECT ultimo FROM contatori WHERE anno = __ANNO__ AND tipo IN ('proforma', 'fattura', 'nota_credito') ORDER BY tipo FOR UPDATE;
DO $c$
DECLARE v text;
BEGIN
  SELECT string_agg(motivo, '; ') INTO v FROM (

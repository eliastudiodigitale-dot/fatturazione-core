-- 010: nota di credito, nuovo tipo di documento con numerazione propria (decisioni #9, #24, #115, #124, #132, #142, #54.7, #74).
-- BOZZA, NON APPLICATA sul VPS: la approva e la applica Elia col Job di migrazione (#54.7).
-- Eseguire come ruolo owner `fatturazione` sul DB `fatturazione`, una sola transazione (psql -1): per questo il file non contiene BEGIN/COMMIT.
--
-- COSA FA
--   1. contatori   il CHECK sul tipo ammette anche 'nota_credito': la nota ha un contatore proprio per anno, che parte da 1 (la riga di contatori
--                  nasce da sola alla prima riserva, come per fatture e proforme).
--   2. documenti   il CHECK sul tipo ammette anche 'nota_credito'. Stato e numero seguono le regole degli altri documenti: UNIQUE (anno, tipo, numero)
--                  vale già per il nuovo tipo, quindi una nota non può avere lo stesso numero di un'altra nota.
--   I nomi dei due vincoli NON si danno per scontati: si cercano nel catalogo (pg_constraint) come l'unico CHECK di tipo su ciascuna tabella
--   (quello della 001 si chiama di norma contatori_tipo_check e documenti_tipo_check). Se su una delle due tabelle i CHECK di tipo non sono
--   esattamente uno, la migrazione si ferma con un errore e non cambia nulla (fail closed, #4). I vincoli nuovi riprendono gli stessi nomi.
--
--   NESSUNA colonna nuova, nessuna tabella nuova, nessun grant nuovo: `riserva_numero` (007) accetta già qualunque tipo e va solo dietro ai CHECK.
--   Il legame tra nota e fattura NON sta nel DB (#74): è nel ref della nota (`dashboard|nc:<id fattura>|nota_credito`, che garantisce anche una sola
--   nota per fattura) e, in ClickUp, nel campo relazione nota-fatt. Motivo e nota libera dell'operatore restano in ClickUp, mai nel DB (#59, #97).
--
-- PREREQUISITI
--   - 001-004 applicate e, per il codice 0.2.0, anche 005-008: la 010 NON dipende dalla 009 (RLS, non ancora scritta) né dalla 005, 006 o 008.
--     Tocca solo i CHECK di `contatori` e `documenti` (001) e si può applicare prima o dopo la 009, in qualunque ordine rispetto a loro.
--     La funzione `riserva_numero` a 6 parametri (007) serve al codice nuovo per riservare i numeri; la 010 stessa non la tocca.
--   - Backup recente (CronJob notturno 03:40 + copia offsite B2, #22).
--   - Compatibile col codice che c'è oggi sul VPS (0.1.4): non emette note di credito e non vede il tipo nuovo. Senza la 010 il codice nuovo (0.2.0)
--     funziona lo stesso per fatture e proforme; solo "Emetti nota di credito" risponde 503 (migrazione_010_mancante) con un avviso, senza consumare numeri.
--   - NON è idempotente (i vincoli vengono tolti e ricreati, la ricerca cerca il vecchio CHECK): una 010 già applicata NON si riesegue, e la seconda
--     esecuzione si ferma con un errore senza cambiare nulla. Il Job la esegue in una sola transazione: se fallisce non resta nulla a metà.
--
-- COME VERIFICARLA (dopo l'applicazione; dettagli in docs/migrazione-010.md)
--   Dal Mac, in sola lettura: scripts/rilascio/verifica-010.sh (stampa OK/KO per ogni controllo).
--
-- ROLLBACK: script MANUALE in scripts/rilascio/rollback-010.sql (lanciato da scripts/rilascio/rollback-010.sh col Job owner, SOLO su richiesta
-- esplicita di Elia, dopo un pg_dump). Si RIFIUTA se esistono note di credito nel DB (documenti o contatori): non cancella mai numeri fiscali.
-- Senza note, rimette i CHECK della 001 (solo 'fattura' e 'proforma').

DO $m$
DECLARE
  v_tabella regclass;
  v_nomi text[];
BEGIN
  FOREACH v_tabella IN ARRAY ARRAY['contatori'::regclass, 'documenti'::regclass] LOOP
    -- Il CHECK di tipo: l'unico CHECK della tabella che nomina la colonna tipo e i valori 'fattura' e 'proforma'. Quello dello stato non nomina tipo.
    SELECT array_agg(c.conname::text ORDER BY c.conname) INTO v_nomi
      FROM pg_constraint c
     WHERE c.conrelid = v_tabella AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) ~ '\mtipo\M' AND pg_get_constraintdef(c.oid) ~ 'fattura' AND pg_get_constraintdef(c.oid) ~ 'proforma';
    IF v_nomi IS NULL OR array_length(v_nomi, 1) <> 1 THEN
      RAISE EXCEPTION '010: su % i CHECK di tipo trovati sono % invece di 1 (%): la migrazione non cambia nulla', v_tabella, COALESCE(array_length(v_nomi, 1), 0), COALESCE(array_to_string(v_nomi, ', '), 'nessuno');
    END IF;
    IF pg_get_constraintdef((SELECT c.oid FROM pg_constraint c WHERE c.conrelid = v_tabella AND c.conname = v_nomi[1])) ~ 'nota_credito' THEN
      RAISE EXCEPTION '010: il CHECK di tipo di % ammette già nota_credito: la 010 sembra già applicata', v_tabella;
    END IF;
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_tabella, v_nomi[1]);
    -- Stesso nome del vincolo tolto: i messaggi di errore e gli script di verifica restano gli stessi.
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I CHECK (tipo IN (''fattura'',''proforma'',''nota_credito''))', v_tabella, v_nomi[1]);
    RAISE NOTICE '010: % ora ammette nota_credito (vincolo %)', v_tabella, v_nomi[1];
  END LOOP;
END $m$;

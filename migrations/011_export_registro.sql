-- 011: export del registro su B2: retention di audit_log a 30 giorni solo per le righe già esportate, stato dell'export (decisioni #151, #156, #164, #169, #161, #54.7, #59).
-- BOZZA, NON APPLICATA sul VPS: la approva e la applica Elia col Job di migrazione (#54.7). Il rilascio 0.2.0 può uscire anche senza (#170).
-- Eseguire come ruolo owner `fatturazione` sul DB `fatturazione`, una sola transazione (psql -1): per questo il file non contiene BEGIN/COMMIT.
--
-- COSA FA
--   1. audit_log      colonna `txid` (transazione che ha scritto la riga) e indice (txid, id). `id` e `quando` NON seguono l'ordine di commit: una
--                     transazione lenta può confermare dopo una più veloce con id più alto, e un export "per id" la salterebbe per sempre.
--                     Il servizio esporta solo le righe con txid < pg_snapshot_xmin(pg_current_snapshot()) (cioè di transazioni tutte concluse),
--                     ordinate per (txid, id). L'app non ha INSERT sulla colonna: la valorizza sempre il DB.
--                     Le righe già presenti ricevono tutte il txid di questa migrazione (ordine tra loro: id).
--   2. export_cursore una riga per flusso ('operazioni', 'accessi', 'accessi_admin'): numero dell'ultimo file, ultimo hash della catena, punto di
--                     ripresa, esito dell'ultimo tentativo, file in sospeso, chiavi usate. Sequenza e punti di ripresa non tornano mai indietro;
--                     DELETE e TRUNCATE rifiutati. L'app può solo leggere e aggiornare le colonne dello stato.
--   3. retention      audit_log passa da 365 giorni (006) a 30 giorni, MA solo per le righe già esportate. Se l'export non è mai riuscito
--                     (sequenza 0) non si cancella nulla. Il servizio chiama pulisci_audit_log(limite): l'app continua a non avere DELETE.
--   Limite noto: chi compromette l'app può far avanzare il punto di ripresa senza esportare; restano protette le righe degli ultimi 30 giorni e
--   le copie già su B2 (Object Lock).
--
-- NEL DB NON C'È NESSUN DATO DI PERSONE O AZIENDE (#59): solo numeri, hash, nomi dei file, codici di errore e identificativi delle chiavi.
--
-- PREREQUISITI
--   - 001-004 e 006 applicate (serve audit_log). NON dipende da 005, 007, 008, 010 né dalla 009 (RLS, non ancora scritta).
--   - PostgreSQL 13 o superiore (tipo xid8); sul VPS c'è il 16.
--   - Backup recente (CronJob notturno + copia offsite B2, #22).
--   - Compatibile col codice che non conosce l'export: scrive il registro come prima. Senza il pezzo di export non si cancella mai nulla.
--   - NON è idempotente: una 011 già applicata NON si riesegue (la seconda esecuzione si ferma con un errore senza cambiare nulla).
--     Il Job la esegue in una sola transazione: se fallisce non resta nulla a metà.
--   - DOPO UN RIPRISTINO del DB su un cluster Postgres nuovo il contatore delle transazioni riparte: PRIMA di riavviare il servizio va
--     riallineato il punto di ripresa (docs/migrazione-011.md).
--
-- COME VERIFICARLA (dopo l'applicazione; dettagli in docs/migrazione-011.md)
--   Dal Mac, in sola lettura: scripts/rilascio/verifica-011.sh (stampa OK/KO per ogni controllo).
--
-- ROLLBACK: script MANUALE in scripts/rilascio/rollback-011.sql (lanciato da scripts/rilascio/rollback-011.sh col Job owner, SOLO su richiesta
-- esplicita di Elia, dopo un pg_dump). Rimette la regola della 006 e toglie colonna, tabella e funzioni. Se l'export è già partito si RIFIUTA,
-- salvo conferma esplicita (si perde il filo della catena di hash).

-- ---------------------------------------------------------------------------------------------------------------------
-- 0. Fail closed: la regola append-only della 006 deve esserci, perché qui la si sostituisce.
DO $m$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'audit_log'::regclass AND tgname = 'audit_log_append_only' AND tgenabled = 'O') THEN
    RAISE EXCEPTION '011: il trigger audit_log_append_only (006) manca o è spento: la migrazione non cambia nulla';
  END IF;
END $m$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. audit_log: ordine di esportazione sicuro rispetto ai commit.
ALTER TABLE audit_log ADD COLUMN txid xid8 NOT NULL DEFAULT pg_current_xact_id();
CREATE INDEX audit_log_export ON audit_log (txid, id);
COMMENT ON COLUMN audit_log.txid IS 'Transazione che ha scritto la riga (la mette il DB). L''export legge in ordine (txid, id) e solo sotto lo xmin dello snapshot.';

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Stato dell'export, una riga per flusso.
CREATE TABLE export_cursore (
  flusso            text PRIMARY KEY CHECK (flusso IN ('operazioni','accessi','accessi_admin')),
  sequenza          bigint NOT NULL DEFAULT 0 CHECK (sequenza >= 0),
  ultimo_hash       text CHECK (ultimo_hash ~ '^[0-9a-f]{64}$'),
  cursore_txid      xid8,
  cursore_id        bigint CHECK (cursore_id >= 0),
  cursore_ms        bigint CHECK (cursore_ms >= 0),
  cursore_impronte  jsonb NOT NULL DEFAULT '[]'::jsonb
                    CHECK (cursore_impronte::text ~ '^\[("[0-9a-f]{64}"(, "[0-9a-f]{64}")*)?\]$' AND pg_column_size(cursore_impronte) <= 16384),
  ultimo_successo   timestamptz,
  ultimo_tentativo  timestamptz,
  ultimo_errore     text CHECK (ultimo_errore ~ '^[a-z0-9_]{1,64}$'),
  in_sospeso        jsonb CHECK (jsonb_typeof(in_sospeso) = 'object'
                                 AND in_sospeso - ARRAY['sequenza','nome','hash','sha1','kid','cursori'] = '{}'::jsonb
                                 AND pg_column_size(in_sospeso) <= 32768),
  chiavi            jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(chiavi) = 'object' AND pg_column_size(chiavi) <= 4096),
  CHECK ((sequenza = 0) = (ultimo_hash IS NULL)),                                                    -- nessun file = nessun hash
  CHECK ((cursore_txid IS NULL) = (cursore_id IS NULL)),
  CHECK (flusso = 'operazioni' OR (cursore_txid IS NULL AND cursore_id IS NULL)),
  CHECK (flusso <> 'operazioni' OR (cursore_ms IS NULL AND cursore_impronte = '[]'::jsonb)),
  CHECK (sequenza = 0 OR (CASE WHEN flusso = 'operazioni' THEN cursore_txid IS NOT NULL ELSE cursore_ms IS NOT NULL END))   -- un file ha un punto di ripresa
);
INSERT INTO export_cursore (flusso) VALUES ('operazioni'), ('accessi'), ('accessi_admin');

COMMENT ON TABLE export_cursore IS 'Stato dell''export su B2, una riga per flusso. Nessun dato personale (#59, #164).';
COMMENT ON COLUMN export_cursore.flusso IS 'operazioni (audit_log), accessi (eventi utente Keycloak), accessi_admin (eventi admin Keycloak).';
COMMENT ON COLUMN export_cursore.sequenza IS 'Numero dell''ultimo file confermato; 0 = nessun file. Non torna indietro.';
COMMENT ON COLUMN export_cursore.ultimo_hash IS 'SHA-256 (64 esadecimali) dell''ultimo file confermato, per la catena; NULL solo se sequenza = 0.';
COMMENT ON COLUMN export_cursore.cursore_txid IS 'Solo operazioni: txid dell''ultima riga di audit_log esportata. La retention cancella solo fino a (cursore_txid, cursore_id).';
COMMENT ON COLUMN export_cursore.cursore_id IS 'Solo operazioni: id dell''ultima riga di audit_log esportata.';
COMMENT ON COLUMN export_cursore.cursore_ms IS 'Solo accessi e accessi_admin: ora (epoch in millisecondi) dell''ultimo evento esportato.';
COMMENT ON COLUMN export_cursore.cursore_impronte IS 'Solo accessi e accessi_admin, per non ripetere gli eventi già esportati: voci di 64 esadecimali. Soglia (ora da cui le voci sono complete), SHA-256 di singoli eventi, riassunti di gruppi (ore, quanti, impronta dell''insieme). Solo ore, conteggi e hash, mai dati.';
COMMENT ON COLUMN export_cursore.ultimo_successo IS 'Ultima esportazione riuscita (anche senza righe nuove), per l''avviso se l''export salta.';
COMMENT ON COLUMN export_cursore.ultimo_tentativo IS 'Ultimo tentativo di esportazione.';
COMMENT ON COLUMN export_cursore.ultimo_errore IS 'Codice breve dell''ultimo errore (a-z, 0-9, _), mai messaggi né dati; NULL se l''ultimo tentativo è riuscito.';
COMMENT ON COLUMN export_cursore.in_sospeso IS 'File preparato e non ancora confermato: sequenza, nome, hash, sha1, kid, cursori.';
COMMENT ON COLUMN export_cursore.chiavi IS 'kid -> data dell''ultimo file cifrato con quel kid: una chiave non si toglie prima di 12 mesi (#161, Object Lock).';

-- Sequenza e punti di ripresa solo in avanti; niente DELETE né TRUNCATE. Vale per tutti, owner compreso.
CREATE FUNCTION export_cursore_blocca() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'operazione non consentita su %', TG_TABLE_NAME;
  END IF;
  IF NEW.flusso <> OLD.flusso
     OR NEW.sequenza < OLD.sequenza
     OR (NEW.sequenza = OLD.sequenza AND NEW.ultimo_hash IS DISTINCT FROM OLD.ultimo_hash) THEN
    RAISE EXCEPTION 'export_cursore: flusso, sequenza e hash non si riscrivono';
  END IF;
  IF OLD.cursore_txid IS NOT NULL AND (NEW.cursore_txid IS NULL OR (NEW.cursore_txid, NEW.cursore_id) < (OLD.cursore_txid, OLD.cursore_id)) THEN
    RAISE EXCEPTION 'export_cursore: il punto di ripresa non torna indietro';
  END IF;
  -- L'export legge solo sotto lo xmin: un punto di ripresa da xmin in su scavalcherebbe una transazione ancora aperta (o sarebbe "nel futuro")
  -- e non si potrebbe più correggere: si rifiuta.
  IF NEW.cursore_txid IS DISTINCT FROM OLD.cursore_txid AND NEW.cursore_txid >= pg_snapshot_xmin(pg_current_snapshot()) THEN
    RAISE EXCEPTION 'export_cursore: punto di ripresa oltre le transazioni concluse';
  END IF;
  IF OLD.cursore_ms IS NOT NULL AND (NEW.cursore_ms IS NULL OR NEW.cursore_ms < OLD.cursore_ms) THEN
    RAISE EXCEPTION 'export_cursore: il punto di ripresa non torna indietro';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER export_cursore_avanti BEFORE UPDATE OR DELETE ON export_cursore
  FOR EACH ROW EXECUTE FUNCTION export_cursore_blocca();
CREATE TRIGGER export_cursore_no_truncate BEFORE TRUNCATE ON export_cursore
  FOR EACH STATEMENT EXECUTE FUNCTION export_cursore_blocca();

GRANT SELECT ON export_cursore TO fatturazione_app;
GRANT UPDATE (sequenza, ultimo_hash, cursore_txid, cursore_id, cursore_ms, cursore_impronte, ultimo_successo, ultimo_tentativo, ultimo_errore, in_sospeso, chiavi)
  ON export_cursore TO fatturazione_app;                                    -- mai INSERT, DELETE, né UPDATE di flusso

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Retention di audit_log: 30 giorni E già esportata. Sostituisce la funzione della 006 (i due trigger restano).
--    UPDATE e TRUNCATE sempre rifiutati; DELETE solo del proprietario della tabella. La condizione `cursore_txid < xmax` blocca la cancellazione
--    se il punto di ripresa viene da un altro cluster (ripristino non ancora riallineato).
CREATE OR REPLACE FUNCTION audit_log_blocca() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.quando < now() - interval '30 days'
       AND current_user = (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID)
       AND EXISTS (SELECT 1 FROM public.export_cursore e
                    WHERE e.flusso = 'operazioni' AND e.sequenza > 0
                      AND e.cursore_txid < pg_snapshot_xmax(pg_current_snapshot())
                      AND (OLD.txid, OLD.id) <= (e.cursore_txid, e.cursore_id)) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'operazione non consentita su %', TG_TABLE_NAME;
END $f$;

-- Unica via di cancellazione per il servizio: gira con i diritti dell'owner, cancella a lotti (le più vecchie prima) e dice quante righe ha tolto.
CREATE FUNCTION pulisci_audit_log(limite int) RETURNS int
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $f$
DECLARE
  n int;
BEGIN
  IF limite IS NULL OR limite < 1 OR limite > 10000 THEN
    RAISE EXCEPTION 'pulisci_audit_log: limite tra 1 e 10000';
  END IF;
  DELETE FROM public.audit_log
   WHERE id IN (SELECT a.id
                  FROM public.export_cursore e
                  JOIN public.audit_log a ON (a.txid, a.id) <= (e.cursore_txid, e.cursore_id)
                 WHERE e.flusso = 'operazioni' AND e.sequenza > 0
                   AND e.cursore_txid < pg_snapshot_xmax(pg_current_snapshot())
                   AND a.quando < now() - interval '30 days'
                 ORDER BY a.txid, a.id
                 LIMIT limite);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $f$;
REVOKE ALL ON FUNCTION pulisci_audit_log(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pulisci_audit_log(int) TO fatturazione_app;

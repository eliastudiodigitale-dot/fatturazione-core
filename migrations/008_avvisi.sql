-- 008: centro avvisi del portale (decisioni #101, #102, #54.7, #59, #74, #76, #8, #10).
-- BOZZA, NON APPLICATA sul VPS: la approva e la applica Elia col Job di migrazione (#54.7).
-- Eseguire come ruolo owner `fatturazione` sul DB `fatturazione`, una sola transazione (psql -1): per questo il file non contiene BEGIN/COMMIT.
--
-- COSA FA
--   1. avvisi   tutti gli avvisi del servizio (anomalie, rifiuti degli eventi, accessi anomali...) in una tabella sola, letta dal portale
--               (campanella e pagina Avvisi, solo owner). Una riga per avviso: data, gravità (critico / errore / normale), codice, testo SENZA dati
--               personali (lo costruisce il codice dal catalogo e da dettagli già ripuliti), attività (solo se nota), impronta per la deduplica,
--               numero di ripetizioni, stato letto/non letto (globale: letto_il e letto_da = sub Keycloak, nessun nome né email, #76).
--   2. dedup    persistente: la stessa impronta entro la finestra (6 ore, la decide il codice) non crea una riga nuova ma aumenta `ripetizioni` e
--               aggiorna `ultimo_il`; così un avviso non si ripete dopo un riavvio del servizio.
--   3. pulizia  retention 90 giorni (#101): il servizio cancella ogni ora le righe con `ultimo_il` oltre 90 giorni. Il DELETE è consentito dal DB
--               SOLO su quelle righe (trigger avvisi_blocca, stesso schema di audit_log_blocca della 006); TRUNCATE bloccato.
--   4. grant minimi per `fatturazione_app`: SELECT; INSERT solo di gravita, codice, testo, business, impronta (id e date li assegna il DB: nessuna
--      riga si può retrodatare); UPDATE solo di ultimo_il, ripetizioni, letto_il, letto_da; DELETE (limitato dal trigger). Mai DDL.
--
-- NEL DB NON C'È NESSUN DATO DI PERSONE O AZIENDE (#59, #74, #97): il testo contiene solo codici, conteggi e identificativi tecnici; la
-- ripulitura (nessuna email, nessun nome) avviene nel codice (src/notifiche.ts, dettagliAnonimi) prima di scrivere.
--
-- PREREQUISITI
--   - 001-004 applicate (serve il ruolo fatturazione_app, creato dalla 002). NON dipende dalla 005, dalla 006 né dalla 007: le migrazioni sono
--     indipendenti e la 008 si può applicare in qualunque ordine rispetto a loro. (La RLS non è qui: slitta alla 009, #102.)
--   - Backup recente (CronJob notturno 03:40 + copia offsite B2, #22).
--   - Senza la 008 il servizio funziona lo stesso: gli avvisi restano nei log e quelli critici vanno su Telegram come prima (42P01 tollerato).
--   - NON è idempotente (CREATE TABLE senza IF NOT EXISTS): una 008 già applicata NON si riesegue. Il Job la esegue in una sola transazione:
--     se fallisce non resta nulla a metà.
--
-- COME VERIFICARLA (dopo l'applicazione; dettagli in docs/migrazione-008.md)
--   Dal Mac, in sola lettura: scripts/rilascio/verifica-008.sh (stampa OK/KO per ogni controllo).
--
-- ROLLBACK: script MANUALE in scripts/rilascio/rollback-008.sql (lanciato da scripts/rilascio/rollback-008.sh col Job owner, SOLO su richiesta
-- esplicita di Elia). Distrugge gli avvisi salvati (hanno solo valore operativo, nessun dato fiscale). Contenuto, in una transazione:
--   DROP TABLE avvisi;
--   DROP FUNCTION avvisi_blocca();

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. avvisi
CREATE TABLE avvisi (
  id          bigserial PRIMARY KEY,
  creato_il   timestamptz NOT NULL DEFAULT now(),
  ultimo_il   timestamptz NOT NULL DEFAULT now(),                                  -- ultima volta che l'avviso si è ripetuto (dedup, retention)
  gravita     text NOT NULL CHECK (gravita IN ('critico','errore','normale')),
  codice      text NOT NULL CHECK (codice ~ '^[a-z0-9_]{1,80}$'),                   -- codice dell'anomalia (catalogo in src/avvisi-catalogo.ts)
  testo       text NOT NULL CHECK (length(testo) BETWEEN 1 AND 1000),               -- senza dati personali (lo garantisce il codice)
  business    text CHECK (business IS NULL OR business ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),   -- id dello spazio ClickUp (#73), solo se l'avviso riguarda un'attività
  impronta    text NOT NULL CHECK (impronta ~ '^[0-9a-f]{32,64}$'),                 -- hash del codice e dei dettagli ripuliti: stessa impronta = stesso avviso
  ripetizioni int NOT NULL DEFAULT 1 CHECK (ripetizioni >= 1),
  letto_il    timestamptz,
  letto_da    text CHECK (letto_da IS NULL OR length(letto_da) BETWEEN 1 AND 200),  -- sub Keycloak di chi l'ha segnato letto (#76)
  CHECK ((letto_il IS NULL) = (letto_da IS NULL)),                                  -- letto = data e chi insieme, oppure niente
  CHECK (ultimo_il >= creato_il)
);
-- Non letti (conteggio della campanella e filtro "non letti"), cerca-per-impronta (dedup) e ordinamento per data (elenco, pulizia).
CREATE INDEX avvisi_non_letti ON avvisi (ultimo_il DESC) WHERE letto_il IS NULL;
CREATE INDEX avvisi_impronta ON avvisi (impronta, ultimo_il DESC);
CREATE INDEX avvisi_ultimo ON avvisi (ultimo_il DESC);

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. Pulizia: il DELETE passa solo per le righe oltre 90 giorni (ultimo_il); ogni altro DELETE e il TRUNCATE sono rifiutati, anche all'owner.
--    Stesso schema di audit_log_blocca() della 006, ma qui anche l'app può cancellare (la pulizia oraria la fa il servizio), solo sulle righe vecchie.
CREATE FUNCTION avvisi_blocca() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.ultimo_il < now() - interval '90 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'operazione non consentita su %', TG_TABLE_NAME;
END $f$;
CREATE TRIGGER avvisi_solo_vecchi BEFORE DELETE ON avvisi
  FOR EACH ROW EXECUTE FUNCTION avvisi_blocca();
CREATE TRIGGER avvisi_no_truncate BEFORE TRUNCATE ON avvisi
  FOR EACH STATEMENT EXECUTE FUNCTION avvisi_blocca();

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. Permessi minimi per il ruolo dell'app. La 006 dà i permessi sulle sequenze solo a quelle esistenti allora: qui la sequenza di `avvisi` è esplicita.
GRANT SELECT ON avvisi TO fatturazione_app;
GRANT INSERT (gravita, codice, testo, business, impronta) ON avvisi TO fatturazione_app;   -- id, creato_il, ultimo_il, ripetizioni li assegna il DB
GRANT UPDATE (ultimo_il, ripetizioni, letto_il, letto_da) ON avvisi TO fatturazione_app;   -- mai gravita, codice, testo, impronta
GRANT DELETE ON avvisi TO fatturazione_app;                                                 -- solo righe oltre 90 giorni (trigger)
GRANT USAGE, SELECT ON SEQUENCE avvisi_id_seq TO fatturazione_app;

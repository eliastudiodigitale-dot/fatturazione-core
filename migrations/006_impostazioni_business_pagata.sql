-- 006: base enterprise (decisioni #54, #58 D1-D17, #8, #10, #22, #59, #73, #74, #76).
-- BOZZA, NON APPLICATA sul VPS: la approva e la applica Elia col Job di migrazione (#54.7).
-- Eseguire come ruolo owner `fatturazione` sul DB `fatturazione` (come 003, 004, 005), una sola transazione (psql -1):
-- per questo il file non contiene BEGIN/COMMIT.
--
-- COSA FA
--   1. business         attività = id dello spazio ClickUp (#66, #73) + impostazioni (colore, stato, date). Nessun nome né etichetta: il nome si
--                       legge da ClickUp. "Elimina" = archivia: nessun DELETE. NESSUN seed: gli id degli spazi li fornisce Elia e le righe
--                       (e la conversione di documenti.business, #73) arrivano con una migrazione separata.
--   2. impostazioni     impostazioni NON segrete (chiave -> jsonb), modificabili dal portale.
--   3. segreti          segreti CIFRATI (formato c1.<kid>.<iv>.<ct>.<tag> di src/cifratura.ts), sola scrittura dal portale; vista segreti_meta per l'elenco.
--   4. audit_log        registro append-only delle azioni: UPDATE sempre bloccato; DELETE consentito solo all'owner e solo su righe oltre 365 giorni
--                       (retention D12, #76); TRUNCATE bloccato. IP ridotto a /24 o /48 (D12). L'app può solo leggere e inserire (colonne elencate).
--   5. sessioni         sessioni lato server (D11): si salva l'hash del token, mai il token.
--   6. pagamenti        colonne di pagamento su `documenti` (data_pagamento, scadenza, metodo_pagamento, pagato_registrato_da) + tabella `pagamenti`.
--   7. grant minimi per `fatturazione_app`: mai DELETE (unica eccezione: sessioni), mai DDL.
--
-- NEL DB NON C'È NESSUN DATO DI PERSONE O AZIENDE (#59, #74): niente colonne cifrate o HMAC di clienti, contatti, note o ticket (la vecchia
-- sezione "campi cifrati", D4/D5, è superata e tolta). CRM e ticket stanno solo in ClickUp.
--
-- PREREQUISITI
--   - 001, 002, 003 e 004 applicate. NON dipende dalla 005 (SLA, risposte rapide, utenti): le due migrazioni sono indipendenti.
--   - Backup recente (CronJob notturno 03:40 + copia offsite B2, #22).
--   - Nessun codice dell'app usa ancora le tabelle nuove: va applicata PRIMA del rilascio del codice che le usa.
--   - La RLS (Row Level Security) NON è qui: sarà nella 008 (#58 D2; la 007 è la migrazione dei documenti, #74). Promemoria per la 008:
--     `pagamenti`, `impostazioni` e `sessioni` non hanno la colonna `business` (e `audit_log` ce l'ha solo come testo libero): la 008 dovrà
--     decidere come trattarle.
--   - NON è idempotente (CREATE TABLE senza IF NOT EXISTS): una 006 già applicata NON si riesegue. Il Job la esegue in una sola transazione:
--     se fallisce non resta nulla a metà.
--
-- COME VERIFICARLA (dopo l'applicazione, come owner o superutente; dettagli in docs/migrazione-006.md)
--   SELECT count(*) FROM business;                                                                              -- 0 (nessun seed)
--   SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN
--     ('business','impostazioni','segreti','segreti_meta','audit_log','sessioni','pagamenti') ORDER BY 1;   -- 7 righe
--   SELECT column_name FROM information_schema.columns WHERE table_name = 'documenti'
--     AND column_name IN ('data_pagamento','scadenza','metodo_pagamento','pagato_registrato_da');           -- 4 righe
--   SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
--     WHERE grantee = 'fatturazione_app' AND privilege_type = 'DELETE';                                      -- SOLO sessioni
--   Oppure, in sola lettura dal Mac: scripts/rilascio/verifica-006.sh (stampa OK/KO per ogni controllo).
--
-- ROLLBACK: script MANUALE in scripts/rilascio/rollback-006.sql (lanciato da scripts/rilascio/rollback-006.sh col Job owner, SOLO su richiesta
-- esplicita di Elia). Nel repo non esiste una procedura generale per le migrazioni (docs/deploy.manifest.md). Distrugge i dati nuovi (audit,
-- segreti, pagamenti, sessioni, business, impostazioni): prima si fa un pg_dump (vedi docs/migrazione-006.md).
-- Contenuto, come ruolo owner `fatturazione`, in una transazione:
--   DROP VIEW segreti_meta;
--   DROP TABLE sessioni, audit_log, pagamenti, segreti, impostazioni, business;
--   DROP FUNCTION audit_log_blocca();
--   ALTER TABLE documenti DROP COLUMN data_pagamento, DROP COLUMN scadenza, DROP COLUMN metodo_pagamento, DROP COLUMN pagato_registrato_da;
--   (le colonne eliminate si portano via anche i loro indici, i loro CHECK e i loro grant)
-- RETENTION DELLA audit_log: il Job periodico che cancella le righe oltre 365 giorni (come owner) NON esiste ancora: è lavoro futuro;
-- l'esportazione del registro su B2 prima della cancellazione (#76) è un pezzo futuro.

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. business (#54.4, #66, #73). L'id è l'id dello spazio ClickUp; il nome e l'etichetta si leggono da ClickUp. Qui solo le impostazioni.
--    "Elimina" = archivia (stato = 'archiviato'): i documenti emessi restano. Nessun DELETE.
--    Nessuna FK dalle altre tabelle: business è un testo libero in documenti e nelle regole SLA e resta così finché non serve la RLS (008).
--    Nessun seed: la tabella parte vuota (#73).
CREATE TABLE business (
  id            text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),   -- id dello spazio ClickUp (stessa regex dei nomi attività usata nel codice)
  colore        text CHECK (colore IS NULL OR colore ~ '^#[0-9A-Fa-f]{6}$'),    -- NULL = colore scelto dal portale
  stato         text NOT NULL DEFAULT 'attivo' CHECK (stato IN ('attivo','archiviato')),
  creato_il     timestamptz NOT NULL DEFAULT now(),
  aggiornato_il timestamptz NOT NULL DEFAULT now(),
  aggiornato_da text
);

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. impostazioni: SOLO valori non segreti (i segreti vanno in `segreti`). Un valore sensibile ma non segreto (es. l'IBAN dello
--    studio, #58 D6) si salva già cifrato come stringa c1.… dentro il jsonb.
CREATE TABLE impostazioni (
  chiave        text PRIMARY KEY CHECK (chiave ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  valore        jsonb NOT NULL CHECK (pg_column_size(valore) <= 32768),
  aggiornato_il timestamptz NOT NULL DEFAULT now(),
  aggiornato_da text
);

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. segreti (#54.1): sola scrittura dal portale, mai rileggibili in chiaro (si mostra solo "impostata il …").
--    La CHECK sul formato impedisce di salvare per errore un segreto in chiaro: il valore deve avere la forma di src/cifratura.ts
--    e il kid dichiarato nel testo deve coincidere con la colonna kid (serve alla rotazione, #58 D8).
CREATE TABLE segreti (
  chiave         text PRIMARY KEY CHECK (chiave ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  valore_cifrato text NOT NULL
    -- stesso formato di src/cifratura.ts: versione c1, kid canonico, iv di 12 byte (16 caratteri base64url), testo cifrato, tag di 16 byte (22 caratteri)
    CHECK (valore_cifrato ~ '^c1\.(0|[1-9][0-9]{0,9})\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]{22}$')
    CHECK (valore_cifrato LIKE 'c1.' || kid::text || '.%'),
  kid            int NOT NULL CHECK (kid >= 0),   -- NOT NULL: ogni valore cifrato ha il suo kid
  impostata_il   timestamptz NOT NULL DEFAULT now(),
  impostata_da   text NOT NULL
);
-- Vista per l'ELENCO nel portale: non espone mai il testo cifrato. Con un solo ruolo di app non si può impedire al servizio di
-- leggere `segreti` (deve decifrare), ma l'elenco passa da qui: una SELECT * sulla vista non può far trapelare il cifrato.
-- Il cifrato da solo è inutile senza la chiave principale (unica nel Secret k8s, #58 D7) e l'AAD lega ogni valore alla sua chiave.
-- Separazione vera a livello DB: servirebbe un secondo ruolo per la decifratura (autenticazione/DB: decide Elia, non fatto qui).
CREATE VIEW segreti_meta AS
  SELECT chiave, kid, impostata_il, impostata_da FROM segreti;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. audit_log append-only. `dettagli` NON deve contenere segreti né valori in chiaro (lo garantisce il codice, non il DB).
--    `rete` è l'IP ridotto (#58 D12): ESATTAMENTE /24 per IPv4 e /48 per IPv6. Il tipo cidr rifiuta indirizzi con bit a destra della maschera,
--    quindi il servizio deve mascherare prima di scrivere; un IP completo o una maschera diversa vengono rifiutati dal DB.
--    Conservazione 365 giorni (D12): audit_log_blocca() blocca sempre l'UPDATE; il DELETE passa solo se la riga ha più di 365 giorni E chi
--    lo esegue è il proprietario della tabella (current_user = relowner): l'app non ha comunque il privilegio DELETE. Un trigger BEFORE
--    TRUNCATE a livello di istruzione blocca anche lo svuotamento. Il Job periodico di pulizia è lavoro futuro (non esiste ancora).
CREATE TABLE audit_log (
  id        bigserial PRIMARY KEY,
  quando    timestamptz NOT NULL DEFAULT now(),
  chi       text NOT NULL,                         -- sub Keycloak, oppure "servizio:<fonte>" (sync, webhook, n8n)
  ruolo     text,
  azione    text NOT NULL CHECK (length(azione) BETWEEN 1 AND 100),   -- es. impostazione.modificata, segreto.impostato, accesso.fallito
  oggetto   text,
  business  text,
  dettagli  jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(dettagli) <= 8192),
  rete      cidr CHECK (rete IS NULL OR (family(rete) = 4 AND masklen(rete) = 24) OR (family(rete) = 6 AND masklen(rete) = 48))
);
CREATE INDEX audit_log_quando ON audit_log (quando DESC);
CREATE INDEX audit_log_chi ON audit_log (chi, quando DESC);
CREATE INDEX audit_log_azione ON audit_log (azione, quando DESC);
CREATE FUNCTION audit_log_blocca() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  -- Unica eccezione: DELETE di una riga più vecchia di 365 giorni da parte del proprietario della tabella (retention, D12).
  IF TG_OP = 'DELETE' THEN
    IF OLD.quando < now() - interval '365 days'
       AND current_user = (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID) THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'operazione non consentita su %', TG_TABLE_NAME;
END $f$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_blocca();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_blocca();

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. sessioni lato server (#58 D11): durata massima 8 h (scade_il), inattività 60 min (ultimo_uso), riautenticazione entro 15 min
--    per le azioni sensibili (ultima_autenticazione). Si salva solo l'hash del token.
CREATE TABLE sessioni (
  id_hash              text PRIMARY KEY CHECK (length(id_hash) BETWEEN 32 AND 128),
  sub                  text NOT NULL,
  creata_il            timestamptz NOT NULL DEFAULT now(),
  ultimo_uso           timestamptz NOT NULL DEFAULT now(),
  ultima_autenticazione timestamptz NOT NULL DEFAULT now(),   -- ultimo accesso con MFA (azioni sensibili, D11)
  scade_il             timestamptz NOT NULL,
  revocata_il          timestamptz,
  rete                 cidr CHECK (rete IS NULL OR (family(rete) = 4 AND masklen(rete) = 24) OR (family(rete) = 6 AND masklen(rete) = 48)),
  acr                  text,
  amr                  text[] NOT NULL DEFAULT '{}',
  ruoli                text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX sessioni_sub ON sessioni (sub);
CREATE INDEX sessioni_scade_il ON sessioni (scade_il);

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. Pagamenti (#54.6). I trigger esistenti su documenti (documenti_no_delete, solo DELETE) e storico (solo storico) NON bloccano
--    gli UPDATE delle colonne nuove: verificato dai test. La 002 limita gli UPDATE di `fatturazione_app` a colonne precise
--    (stato, clickup_task_id, note_annullo): qui si aggiungono solo le quattro nuove, mai numero, anno, tipo, ref, payload.
--    documenti.data_pagamento = data in cui il documento risulta pagato per intero; `pagamenti` = singoli incassi (anche parziali).
ALTER TABLE documenti
  ADD COLUMN data_pagamento       date,
  ADD COLUMN scadenza             date,
  ADD COLUMN metodo_pagamento     text CHECK (metodo_pagamento IN ('bonifico','stripe','gocardless','contanti','altro')),
  ADD COLUMN pagato_registrato_da text;       -- sub utente, oppure "servizio:stripe" / "servizio:gocardless" per i pagamenti automatici

CREATE TABLE pagamenti (
  id                  bigserial PRIMARY KEY,
  documento_id        bigint NOT NULL REFERENCES documenti(id),
  importo             numeric(12,2) NOT NULL CHECK (importo > 0),   -- i rimborsi si gestiscono con la nota di credito (#9, #24), non con importi negativi
  data                date NOT NULL,
  metodo              text NOT NULL CHECK (metodo IN ('bonifico','stripe','gocardless','contanti','altro')),
  riferimento_esterno text UNIQUE,                                   -- idempotenza con Stripe/GoCardless (es. stripe:pi_…); NULL ammesso per i pagamenti manuali
  registrato_da       text NOT NULL,
  creato_il           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pagamenti_documento ON pagamenti (documento_id);

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. Permessi minimi per il ruolo dell'app. Mai DELETE, tranne sessioni; mai DDL. Gli UPDATE sono limitati alle colonne
--    modificabili (id e date di creazione restano immutabili), come la 002 fa per `documenti`.
GRANT SELECT, INSERT ON business TO fatturazione_app;
GRANT UPDATE (colore, stato, aggiornato_il, aggiornato_da) ON business TO fatturazione_app;

GRANT SELECT, INSERT ON impostazioni TO fatturazione_app;
GRANT UPDATE (valore, aggiornato_il, aggiornato_da) ON impostazioni TO fatturazione_app;

GRANT SELECT, INSERT ON segreti TO fatturazione_app;           -- SELECT: il servizio deve decifrare
GRANT UPDATE (valore_cifrato, kid, impostata_il, impostata_da) ON segreti TO fatturazione_app;
GRANT SELECT ON segreti_meta TO fatturazione_app;

-- audit_log: l'app legge e inserisce SOLO le colonne elencate: id e quando li assegna il DB (un INSERT su `quando` dà "permission denied",
-- così nessuno può retrodatare una riga). Niente UPDATE, DELETE né TRUNCATE (il trigger li blocca comunque).
GRANT SELECT ON audit_log TO fatturazione_app;
GRANT INSERT (chi, ruolo, azione, oggetto, business, dettagli, rete) ON audit_log TO fatturazione_app;

-- sessioni: UNICA tabella con DELETE. Le sessioni scadute o revocate non hanno valore storico (non sono dati fiscali né di
-- audit: l'audit è in audit_log) e la loro pulizia periodica è fatta dal servizio; tenerle gonfierebbe il DB (#8).
GRANT SELECT, INSERT, DELETE ON sessioni TO fatturazione_app;
GRANT UPDATE (ultimo_uso, ultima_autenticazione, revocata_il) ON sessioni TO fatturazione_app;   -- scade_il non si allunga: la durata massima è fissa (D11)

GRANT SELECT, INSERT ON pagamenti TO fatturazione_app;
GRANT UPDATE (data_pagamento, scadenza, metodo_pagamento, pagato_registrato_da) ON documenti TO fatturazione_app;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fatturazione_app;

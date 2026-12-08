-- 005: impostazioni SLA, testi di risposta rapida, utenti del portale (decisioni #48, #59, #72, #74, #76).
-- BOZZA, NON APPLICATA sul VPS: la approva e la applica Elia col Job di migrazione (#54.7).
-- Eseguire come ruolo owner `fatturazione` sul DB `fatturazione` (come 003, 004), una sola transazione (psql -1):
-- per questo il file non contiene BEGIN/COMMIT.
--
-- COSA FA
--   1. utenti_dashboard   chi ha fatto accesso al portale: SOLO sub Keycloak, ruoli, attività consentite, ultimo accesso (#76).
--                         Nessun nome né email: il portale mostra il sub; ruoli e dati dell'utente restano su Keycloak.
--   2. risposte_rapide    testi di modello per le risposte (con segnaposto), gestiti da Impostazioni: sono testi dello studio,
--                         non dati di persone o aziende. Nessuna cancellazione: una risposta tolta resta con attivo = false.
--   3. sla_business, sla_piani   regole SLA (#46, #48) modificabili da Impostazioni > SLA: sono impostazioni, non dati di terzi.
--                         Seed: solo la riga '*' (valori di partenza per le attività senza regole proprie). Nessuna regola per una
--                         singola attività: chiavi e piani (es. heyciar.it 48h, 3g, 5g, 7g) si impostano dal portale quando le attività
--                         sono identificate dall'id dello spazio ClickUp (#73).
--   4. grant minimi per `fatturazione_app`: mai DELETE, mai DDL; UPDATE solo sulle colonne modificabili.
--
-- CLIENTI, CONTATTI, NOTE, ATTIVITÀ, TRATTATIVE E TICKET NON HANNO TABELLE: stanno solo in ClickUp, unica fonte (#59, #74). Il ticketing
-- si ricostruisce in ClickUp (#72). Nel DB non c'è nessun dato di persone o aziende.
--
-- PREREQUISITI
--   - 001, 002, 003 e 004 applicate. Nessuna dipendenza dalla 006 (e la 006 non dipende da questa).
--   - Backup recente (CronJob notturno 03:40 + copia offsite B2, #22).
--   - NON è idempotente (CREATE TABLE senza IF NOT EXISTS): una 005 già applicata NON si riesegue.
--
-- COME VERIFICARLA (dopo l'applicazione, come owner o superutente)
--   SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
--     AND table_name IN ('utenti_dashboard','risposte_rapide','sla_business','sla_piani') ORDER BY 1;          -- 4 righe
--   SELECT business FROM sla_business;                                                                          -- solo '*'
--
-- ROLLBACK (manuale, come owner, solo su richiesta esplicita di Elia; distrugge utenti, risposte e regole SLA: prima un pg_dump):
--   DROP TABLE sla_piani, sla_business, risposte_rapide, utenti_dashboard;

-- Chi ha fatto accesso al portale: serve per proporre gli assegnatari. Solo identificativo e permessi, nessun dato personale (#76).
CREATE TABLE utenti_dashboard (
  sub            text PRIMARY KEY,
  ruoli          text[] NOT NULL DEFAULT '{}',
  business       text[],                         -- NULL = tutte
  ultimo_accesso timestamptz NOT NULL DEFAULT now()
);

-- Risposte rapide: testi pronti con segnaposto {{cliente}}, {{agente}}, {{rif}}, gestiti da Impostazioni.
CREATE TABLE risposte_rapide (
  id         bigserial PRIMARY KEY,
  nome       text NOT NULL CHECK (length(nome) BETWEEN 1 AND 80),
  testo      text NOT NULL CHECK (length(testo) BETWEEN 1 AND 4000),
  business   text,                                  -- NULL = valida per tutte le attività
  creato_da  text NOT NULL,                         -- sub Keycloak
  creato_il  timestamptz NOT NULL DEFAULT now(),
  attivo     boolean NOT NULL DEFAULT true
);

-- Impostazioni SLA (#46), modificabili dal portale (Impostazioni > SLA) perché cambiano nel tempo e sono diverse per attività.
-- business '*' = valori di partenza per le attività senza regole proprie. Nessuna cancellazione: un piano tolto resta con attivo = false.
CREATE TABLE sla_business (
  business         text PRIMARY KEY CHECK (business = '*' OR business ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  prima_risposta_ore int CHECK (prima_risposta_ore BETWEEN 1 AND 720),    -- SLA standard a priorità normale (NULL = usa '*')
  risoluzione_ore  int CHECK (risoluzione_ore BETWEEN 1 AND 2160),
  piano_predefinito text,                                                  -- 'nessuno' o un piano attivo dell'attività; NULL = SLA standard
  aggiornato_il    timestamptz NOT NULL DEFAULT now(),
  aggiornato_da    text
);
CREATE TABLE sla_piani (
  business         text NOT NULL REFERENCES sla_business(business),
  piano            text NOT NULL CHECK (piano ~ '^[a-z0-9][a-z0-9_-]{0,15}$' AND piano <> 'nessuno' AND piano <> 'standard'),
  prima_risposta_ore int NOT NULL CHECK (prima_risposta_ore BETWEEN 1 AND 720),
  risoluzione_ore  int NOT NULL CHECK (risoluzione_ore BETWEEN 1 AND 2160),
  attivo           boolean NOT NULL DEFAULT true,
  PRIMARY KEY (business, piano)
);
-- Valori di partenza per tutte le attività: 24 h di prima risposta, 72 h di risoluzione, finché non si cambiano dal portale.
INSERT INTO sla_business (business, prima_risposta_ore, risoluzione_ore, piano_predefinito, aggiornato_da) VALUES
  ('*', 24, 72, NULL, 'migrazione 005');

-- Permessi per il ruolo dell'app: mai DELETE, mai DDL. Gli UPDATE sono limitati alle colonne modificabili (chiavi e date di creazione restano immutabili).
GRANT SELECT, INSERT ON utenti_dashboard TO fatturazione_app;
GRANT UPDATE (ruoli, business, ultimo_accesso) ON utenti_dashboard TO fatturazione_app;
GRANT SELECT, INSERT ON risposte_rapide TO fatturazione_app;
GRANT UPDATE (nome, testo, business, attivo) ON risposte_rapide TO fatturazione_app;
GRANT SELECT, INSERT ON sla_business TO fatturazione_app;
GRANT UPDATE (prima_risposta_ore, risoluzione_ore, piano_predefinito, aggiornato_il, aggiornato_da) ON sla_business TO fatturazione_app;
GRANT SELECT, INSERT ON sla_piani TO fatturazione_app;
GRANT UPDATE (prima_risposta_ore, risoluzione_ore, attivo) ON sla_piani TO fatturazione_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fatturazione_app;

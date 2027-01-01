// Migrazione 007 (bozza): documenti.totale, riserva_numero con il totale, attività = id dello spazio ClickUp, conversione delle etichette (#73, #74, #79).
// Due parti: lo schema del DB di prova (001-007 applicate come in produzione) e un DB "storico" separato, costruito con 001-006 e dati con le
// etichette vecchie, su cui si applica la 007 (come il Job: psql -1), si prova la verifica e il rollback. Postgres reale (Docker di prova).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { ErroreTotale, totaleRighe } from '../src/documenti.js';
import { riservaTest as riserva } from './helpers.js';
import { admin, poolApp, svuota } from './helpers.js';
import { CONTAINER, PORTA } from './setup/env.js';

const pool = poolApp();
const file = (percorso: string) => readFileSync(new URL(`../${percorso}`, import.meta.url), 'utf8');
const mig = (f: string) => file(`migrations/${f}`);
const SQL_007 = mig('007_documenti_totale_attivita.sql');
const RETI = '901510121735';
const VISUAL = '90158195857';
const HEYCIAR = '1201170000006998';

afterAll(async () => {
  await pool.end();
  await admin.end();
});

/** Esegue SQL col psql del container, come l'utente indicato; con `unaTransazione` come il Job (psql -1). Restituisce stdout, stderr (i NOTICE) ed esito. */
function psql(db: string, utente: string, sql: string, unaTransazione = true) {
  const r = spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-q', '-U', utente, '-d', db, '-v', 'ON_ERROR_STOP=1', ...(unaTransazione ? ['-1'] : [])], { input: sql, encoding: 'utf8' });
  return { stdout: r.stdout, stderr: r.stderr, ok: r.status === 0 };
}
const psqlOk = (db: string, utente: string, sql: string, unaTransazione = true) => {
  const r = psql(db, utente, sql, unaTransazione);
  if (!r.ok) throw new Error(`psql fallito: ${r.stderr}`);
  return r;
};

describe('migrazione 007: schema del DB di prova (001-007)', () => {
  beforeEach(svuota);

  it('il file è una bozza senza BEGIN/COMMIT (la transazione la fa psql -1) e non inserisce dati di persone', () => {
    expect(SQL_007).toMatch(/BOZZA, NON APPLICATA/);
    expect(SQL_007).not.toMatch(/^\s*(BEGIN|START TRANSACTION|COMMIT)\s*;/im);
    expect(SQL_007).not.toMatch(/ADD COLUMN\s+(cliente_task_id|rif_proforma)/i);
  });

  it('documenti.totale è numeric(12,2) NOT NULL; nessuna colonna cliente_task_id né rif_proforma (#74)', async () => {
    const c = await admin.query(
      `SELECT data_type, numeric_precision AS p, numeric_scale AS s, is_nullable AS n FROM information_schema.columns WHERE table_name = 'documenti' AND column_name = 'totale'`,
    );
    expect(c.rows).toEqual([{ data_type: 'numeric', p: 12, s: 2, n: 'NO' }]);
    const x = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'documenti' AND column_name IN ('cliente_task_id', 'rif_proforma')`);
    expect(x.rows).toEqual([]);
  });

  it('riserva_numero: solo la firma a 6 parametri, SECURITY DEFINER con search_path fisso, EXECUTE a fatturazione_app e non a PUBLIC', async () => {
    const f = await admin.query(
      `SELECT pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) AS proprietario FROM pg_proc p WHERE p.proname = 'riserva_numero'`,
    );
    expect(f.rows).toEqual([
      { args: 'p_ref text, p_tipo text, p_fonte text, p_business text, p_payload jsonb, p_totale numeric', prosecdef: true, proconfig: ['search_path=public, pg_temp'], proprietario: 'fatturazione' },
    ]);
    const g = await admin.query(
      `SELECT has_function_privilege('fatturazione_app', 'riserva_numero(text,text,text,text,jsonb,numeric)', 'EXECUTE') AS app, has_function_privilege('public', 'riserva_numero(text,text,text,text,jsonb,numeric)', 'EXECUTE') AS pubblico`,
    );
    expect(g.rows[0]).toEqual({ app: true, pubblico: false });
    // la vecchia firma non esiste più: il codice 0.1.4 non riserva numeri dopo la 007 (fail closed)
    await expect(pool.query(`SELECT * FROM riserva_numero('x', 'fattura', 'clickup', 'b', '{}'::jsonb)`)).rejects.toThrow(/does not exist/);
  });

  it('fatturazione_app gli UPDATE nuovi sono solo business (012), totale e data_riserva (013): il numero non si modifica dall\'app', async () => {
    const r = await admin.query(
      `SELECT column_name FROM information_schema.column_privileges WHERE grantee = 'fatturazione_app' AND table_name = 'documenti' AND privilege_type = 'UPDATE' ORDER BY column_name`,
    );
    expect(r.rows.map((x) => x.column_name)).toEqual(['business', 'clickup_task_id', 'data_pagamento', 'data_riserva', 'metodo_pagamento', 'note_annullo', 'pagato_registrato_da', 'scadenza', 'stato', 'totale']);
    await riserva(pool, { ref: 'g1', tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { cliente: {}, righe: [{ descrizione: 'r', importo: 5 }] } });
    await expect(pool.query(`UPDATE documenti SET numero = 1`)).rejects.toThrow(/permission denied/);
  });

  it('il trigger documenti_no_delete (001) c\'è ancora e blocca il DELETE, anche per l\'owner', async () => {
    await riserva(pool, { ref: 't1', tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { cliente: {}, righe: [{ descrizione: 'r', importo: 5 }] } });
    const t = await admin.query(`SELECT tgenabled FROM pg_trigger WHERE tgrelid = 'documenti'::regclass AND tgname = 'documenti_no_delete'`);
    expect(t.rows).toEqual([{ tgenabled: 'O' }]);
    await expect(admin.query('DELETE FROM documenti')).rejects.toThrow(/operazione non consentita/);
  });

  it('un documento nuovo scrive il totale (in centesimi, senza errori di virgola mobile) e l\'attività con l\'id dello spazio', async () => {
    const d = await riserva(pool, { ref: 'n1', tipo: 'fattura', fonte: 'dashboard', business: VISUAL, payload: { cliente: { nome: 'x' }, righe: [{ descrizione: 'a', importo: 0.1 }, { descrizione: 'b', importo: 0.2 }, { descrizione: 'c', importo: 1234.56 }] } });
    expect(d.totale).toBe('1234.86');
    expect(d.business).toBe(VISUAL);
    const r = await admin.query(`SELECT totale::text AS t, business FROM documenti WHERE ref = 'n1'`);
    expect(r.rows[0]).toEqual({ t: '1234.86', business: VISUAL });
  });

  it('una riserva ripetuta con la stessa ref restituisce lo stesso documento e non cambia il totale', async () => {
    const a = await riserva(pool, { ref: 'i1', tipo: 'proforma', fonte: 'clickup', business: RETI, payload: { cliente: {}, righe: [{ descrizione: 'a', importo: 10 }] } });
    const b = await riserva(pool, { ref: 'i1', tipo: 'proforma', fonte: 'clickup', business: RETI, payload: { cliente: {}, righe: [{ descrizione: 'a', importo: 10 }] } });
    expect(b.numero).toBe(a.numero);
    expect(b.totale).toBe('10.00');
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(1);
  });

  it('fail closed (#4): totale nullo o con più di 2 decimali = errore dal DB, nessun numero consumato', async () => {
    const chiama = (t: unknown) => pool.query(`SELECT * FROM riserva_numero('f1', 'fattura', 'clickup', $1, '{}'::jsonb, $2)`, [RETI, t]);
    await expect(chiama(null)).rejects.toThrow(/totale del documento non valido/);
    await expect(chiama('10.005')).rejects.toThrow(/totale del documento non valido/);
    await expect(chiama('10000000000')).rejects.toThrow(/totale del documento non valido/);
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM contatori')).rows[0].n).toBe(0);
  });

  it('fail closed nel servizio: importi non validi o righe mancanti = ErroreTotale prima di toccare il DB', async () => {
    const prova = (righe: unknown) => riserva(pool, { ref: 'e1', tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { cliente: {}, righe } as never });
    await expect(prova([{ descrizione: 'a', importo: 10.123 }])).rejects.toBeInstanceOf(ErroreTotale);
    await expect(prova([{ descrizione: 'a', importo: Number.NaN }])).rejects.toBeInstanceOf(ErroreTotale);
    await expect(prova([{ descrizione: 'a', importo: '10' }])).rejects.toBeInstanceOf(ErroreTotale);
    await expect(prova([{ descrizione: 'a' }])).rejects.toBeInstanceOf(ErroreTotale);
    await expect(prova(undefined)).rejects.toBeInstanceOf(ErroreTotale);
    await expect(prova([null])).rejects.toBeInstanceOf(ErroreTotale);
    expect((await admin.query('SELECT count(*)::int AS n FROM contatori')).rows[0].n).toBe(0);
  });

  it('totaleRighe: somma in centesimi; elenco vuoto = 0.00 (calcolabile); importi negativi ammessi dal calcolo (il segno lo controlla la busta)', () => {
    expect(totaleRighe([])).toBe('0.00');
    expect(totaleRighe([{ importo: 19.99 }, { importo: 0.01 }])).toBe('20.00');
    expect(totaleRighe([{ importo: 100 }, { importo: -30.5 }])).toBe('69.50');
    expect(() => totaleRighe([{ importo: 1e15 }])).toThrow(ErroreTotale);
  });

  it('la verifica 007 (sola lettura) non dà nessun KO sul DB di prova', async () => {
    await riserva(pool, { ref: 'v1', tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { cliente: {}, righe: [{ descrizione: 'a', importo: 10 }] } });
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = $1`, [HEYCIAR]); // i test tengono tutte le attività attive; la 007 archivia heyciar (#79)
    const r = psqlOk('fatturazione', 'fatturazione', file('scripts/rilascio/verifica-007.sql'));
    const righe = r.stdout.split('\n').filter(Boolean);
    expect(righe.filter((x) => x.startsWith('KO '))).toEqual([]);
    expect(righe.filter((x) => x.startsWith('OK ')).length).toBe(10);
    expect(righe).toContain(`INFO documenti per attività: ${RETI} = 1`);
    // un documento nuovo (S2) ha il totale ma nessuna riga nel payload: il controllo 2 non lo conta come differenza
    expect(righe.find((x) => x.includes('coincide con la somma delle righe'))).toMatch(/^OK /);
    expect(righe).toContain('INFO documenti con righe nel payload (emessi prima di S2, da svuotare con lo script di pulizia): 0');
  });

  it('verifica 007, controllo 2: fuori solo se il totale coincide con l\'ultimo annotato da ClickUp', async () => {
    await riserva(pool, { ref: 'v2', tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { cliente: {}, righe: [{ descrizione: 'a', importo: 10 }] } });
    // Documento di prima di S2: le righe (10) sono nel payload, il totale è diverso.
    await admin.query(`UPDATE documenti SET totale = 7, payload = '{"righe":[{"importo":10}]}'::jsonb`);
    const controllo = () => psqlOk('fatturazione', 'fatturazione', file('scripts/rilascio/verifica-007.sql')).stdout.split('\n').find((x) => x.includes('coincide con la somma delle righe'))!.slice(0, 2);
    const annota = (totale: number) => admin.query(`INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) SELECT id, stato, stato, $1::jsonb FROM documenti`, [JSON.stringify({ da: 'clickup', totale })]);
    expect(controllo()).toBe('KO');
    await annota(7);
    expect(controllo()).toBe('OK');
    // Un'annotazione più recente con un altro totale: quella di prima non basta più.
    await annota(8);
    expect(controllo()).toBe('KO');
    await admin.query('UPDATE documenti SET totale = 8');
    expect(controllo()).toBe('OK');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// DB storico: 001-006 e dati con le etichette vecchie, poi la 007.
const DB_STORICO = 'fatturazione_m007';
const DB_ERRORE = 'fatturazione_m007e';
const storico = new pg.Pool({ host: '127.0.0.1', port: PORTA, user: 'postgres', password: 'test', database: DB_STORICO, max: 2 });

function creaDbSenza007(db: string) {
  psqlOk('postgres', 'postgres', `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`, false);
  psqlOk('postgres', 'postgres', `CREATE DATABASE ${db} OWNER fatturazione`, false);
  // 001 e 004 (la funzione), 005 e 006: come in produzione, come owner. La 002 (ruolo e grant dell'app) esiste già nel cluster di prova.
  for (const f of ['001_schema.sql', '004_data_riserva_ordinata.sql', '005_sla_risposte_utenti.sql', '006_impostazioni_business_pagata.sql']) psqlOk(db, 'fatturazione', mig(f));
  // grant della 002 sulle tabelle (il ruolo dell'app esiste già nel cluster di prova) e funzione a 5 parametri come nella 002
  psqlOk(
    db,
    'fatturazione',
    `GRANT SELECT, INSERT ON documenti, storico TO fatturazione_app;
     GRANT UPDATE (stato, clickup_task_id, note_annullo) ON documenti TO fatturazione_app;
     REVOKE ALL ON FUNCTION riserva_numero(text,text,text,text,jsonb) FROM PUBLIC;
     GRANT EXECUTE ON FUNCTION riserva_numero(text,text,text,text,jsonb) TO fatturazione_app;`,
  );
}

const righe = (...importi: (number | string)[]) => JSON.stringify({ cliente: { nome: 'x' }, righe: importi.map((importo) => ({ descrizione: 'r', importo })) });

describe('migrazione 007: DB storico con le etichette vecchie', () => {
  let esito007: { stdout: string; stderr: string; ok: boolean };

  beforeAll(async () => {
    creaDbSenza007(DB_STORICO);
    const q = (sql: string, v?: unknown[]) => storico.query(sql, v);
    // documenti storici: tre attività convertibili, due etichette sconosciute, una senza attività, payload senza righe o con più di 2 decimali
    const doc = (ref: string, n: number, business: string | null, payload: string) =>
      q(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, payload) VALUES ($1, 2026, 'fattura', $2, 'stripe', $3, $4)`, [ref, n, business, payload]);
    await doc('d-reti', 1, 'reti.gazzolaelia.it', righe(100.5, 20));
    await doc('d-visual', 2, 'visual.gazzolaelia.it', righe(1500));
    await doc('d-hey', 3, 'heyciar.it', righe(10.005)); // più di 2 decimali: si arrotonda e la migrazione lo segnala
    await doc('d-serr', 4, 'serrandasu.it', righe()); // senza righe: totale 0
    await doc('d-gaz', 5, 'gazzolaelia.it', JSON.stringify({ cliente: {} })); // senza nemmeno la chiave righe
    await doc('d-null', 6, null, righe(7));
    await q(`INSERT INTO storico (documento_id, a_stato) SELECT id, 'creato' FROM documenti WHERE ref = 'd-reti'`);
    await q(`INSERT INTO contatori (anno, tipo, ultimo) VALUES (2026, 'fattura', 6)`);
    // altre tabelle con etichette (005 e 006): vuote in pratica, ma se hanno righe vanno convertite; audit_log no
    await q(`INSERT INTO risposte_rapide (nome, testo, business, creato_da) VALUES ('a', 'ciao', 'heyciar.it', 'sub1'), ('b', 'ciao', NULL, 'sub1'), ('c', 'ciao', 'serrandasu.it', 'sub1')`);
    await q(`INSERT INTO utenti_dashboard (sub, ruoli, business) VALUES ('u1', '{assistenza}', '{reti.gazzolaelia.it,serrandasu.it,heyciar.it}'), ('u2', '{owner}', NULL)`);
    await q(`INSERT INTO sla_business (business, prima_risposta_ore, risoluzione_ore, piano_predefinito) VALUES ('heyciar.it', 48, 72, '48h'), ('serrandasu.it', 12, 36, NULL)`); // la riga '*' c'è già dalla 005
    await q(`INSERT INTO sla_piani (business, piano, prima_risposta_ore, risoluzione_ore) VALUES ('heyciar.it', '48h', 24, 48), ('heyciar.it', '7d', 84, 168)`);
    await q(`INSERT INTO audit_log (chi, azione, business) VALUES ('sub1', 'ticket.risposto', 'heyciar.it')`);
    esito007 = psql(DB_STORICO, 'fatturazione', SQL_007, true);
  });

  afterAll(async () => {
    await storico.end();
    psqlOk('postgres', 'postgres', `DROP DATABASE IF EXISTS ${DB_STORICO} WITH (FORCE)`, false);
    psqlOk('postgres', 'postgres', `DROP DATABASE IF EXISTS ${DB_ERRORE} WITH (FORCE)`, false);
  });

  it('la 007 si applica con psql -1 senza errori e segnala con NOTICE cosa non ha convertito', () => {
    expect(esito007.ok, esito007.stderr).toBe(true);
    expect(esito007.stderr).toContain('documenti senza righe (totale 0): 2');
    expect(esito007.stderr).toContain('più di 2 decimali (totale arrotondato): 1');
    expect(esito007.stderr).toContain('documenti convertiti agli id degli spazi: 3');
    expect(esito007.stderr).toContain('documenti NON convertiti, etichetta "gazzolaelia.it": 1');
    expect(esito007.stderr).toContain('documenti NON convertiti, etichetta "serrandasu.it": 1');
    expect(esito007.stderr).toContain('documenti senza attività (business nullo): 1');
  });

  it('backfill del totale dalle righe del payload: somma, arrotondamento a 2 decimali, documenti senza righe = 0', async () => {
    const r = await storico.query(`SELECT ref, totale::text AS totale FROM documenti ORDER BY numero`);
    expect(r.rows).toEqual([
      { ref: 'd-reti', totale: '120.50' },
      { ref: 'd-visual', totale: '1500.00' },
      { ref: 'd-hey', totale: '10.01' },
      { ref: 'd-serr', totale: '0.00' },
      { ref: 'd-gaz', totale: '0.00' },
      { ref: 'd-null', totale: '7.00' },
    ]);
  });

  it('i documenti delle tre attività passano agli id degli spazi; le altre etichette e il business nullo NON si toccano', async () => {
    const r = await storico.query(`SELECT ref, business FROM documenti ORDER BY numero`);
    expect(r.rows).toEqual([
      { ref: 'd-reti', business: RETI },
      { ref: 'd-visual', business: VISUAL },
      { ref: 'd-hey', business: HEYCIAR },
      { ref: 'd-serr', business: 'serrandasu.it' },
      { ref: 'd-gaz', business: 'gazzolaelia.it' },
      { ref: 'd-null', business: null },
    ]);
  });

  it('numero, data, stato, ref e payload dei documenti sono invariati; storico e contatori pure', async () => {
    const r = await storico.query(`SELECT ref, numero, anno, stato, payload FROM documenti WHERE ref IN ('d-reti', 'd-hey') ORDER BY numero`);
    expect(r.rows[0]).toMatchObject({ ref: 'd-reti', numero: 1, anno: 2026, stato: 'riservato' });
    expect(r.rows[0].payload.righe).toHaveLength(2);
    expect(r.rows[1].payload.righe[0].importo).toBe(10.005); // il payload non si tocca (si toglie in S2)
    expect((await storico.query(`SELECT count(*)::int AS n FROM storico`)).rows[0].n).toBe(1);
    expect((await storico.query(`SELECT ultimo FROM contatori`)).rows[0].ultimo).toBe(6);
  });

  it('il trigger documenti_no_delete non è stato toccato: attivo, il DELETE resta bloccato anche all\'owner', async () => {
    const t = await storico.query(`SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'documenti'::regclass AND NOT tgisinternal ORDER BY tgname`);
    expect(t.rows).toEqual([{ tgname: 'documenti_no_delete', tgenabled: 'O' }]);
    const d = psql(DB_STORICO, 'fatturazione', 'DELETE FROM documenti', false);
    expect(d.ok).toBe(false);
    expect(d.stderr).toMatch(/operazione non consentita/);
  });

  it('business: tre righe con l\'id dello spazio, reti e visual attive, heyciar archiviato, colori della palette del portale', async () => {
    const r = await storico.query(`SELECT id, stato, colore, aggiornato_da FROM business ORDER BY id`);
    expect(r.rows).toEqual([
      { id: HEYCIAR, stato: 'archiviato', colore: '#2f6fed', aggiornato_da: 'migrazione 007' },
      { id: RETI, stato: 'attivo', colore: '#0f9a93', aggiornato_da: 'migrazione 007' },
      { id: VISUAL, stato: 'attivo', colore: '#7a6fe0', aggiornato_da: 'migrazione 007' },
    ]);
  });

  it('risposte rapide, utenti e regole SLA con le etichette vecchie sono convertiti (le sconosciute restano); audit_log non si tocca', async () => {
    const rr = await storico.query(`SELECT nome, business FROM risposte_rapide ORDER BY nome`);
    expect(rr.rows).toEqual([{ nome: 'a', business: HEYCIAR }, { nome: 'b', business: null }, { nome: 'c', business: 'serrandasu.it' }]);
    const u = await storico.query(`SELECT sub, business FROM utenti_dashboard ORDER BY sub`);
    expect(u.rows).toEqual([{ sub: 'u1', business: [RETI, 'serrandasu.it', HEYCIAR] }, { sub: 'u2', business: null }]); // ordine conservato
    const s = await storico.query(`SELECT business, prima_risposta_ore AS p, piano_predefinito AS piano FROM sla_business ORDER BY business`);
    expect(s.rows).toEqual([{ business: '*', p: 24, piano: null }, { business: HEYCIAR, p: 48, piano: '48h' }, { business: 'serrandasu.it', p: 12, piano: null }]);
    const p = await storico.query(`SELECT business, piano FROM sla_piani ORDER BY piano`);
    expect(p.rows).toEqual([{ business: HEYCIAR, piano: '48h' }, { business: HEYCIAR, piano: '7d' }]);
    expect((await storico.query(`SELECT business FROM audit_log`)).rows).toEqual([{ business: 'heyciar.it' }]);
  });

  it('dopo la 007 l\'app può riservare col nuovo parametro e non può modificare totale né business', async () => {
    const c = await storico.connect();
    try {
      await c.query('BEGIN');
      // Il numero è dell'anno di oggi, i dati storici sono del 2026: il contatore dell'anno in corso riparte da 6 (il ROLLBACK lo toglie).
      await c.query(
        `INSERT INTO contatori (anno, tipo, ultimo) VALUES (extract(year FROM now() AT TIME ZONE 'Europe/Rome')::int, 'fattura', 6) ON CONFLICT (anno, tipo) DO UPDATE SET ultimo = 6`,
      );
      await c.query('SET LOCAL ROLE fatturazione_app');
      const d = await c.query(`SELECT * FROM riserva_numero('nuovo', 'fattura', 'dashboard', $1, '{}'::jsonb, 49.9)`, [RETI]);
      expect(d.rows[0]).toMatchObject({ numero: 7, business: RETI, totale: '49.90' });
      await expect(c.query(`UPDATE documenti SET totale = 1`)).rejects.toThrow(/permission denied/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('la verifica 007 non dà KO e mostra per etichetta i documenti NON convertiti', () => {
    const r = psqlOk(DB_STORICO, 'fatturazione', file('scripts/rilascio/verifica-007.sql'));
    const righe = r.stdout.split('\n').filter(Boolean);
    expect(righe.filter((x) => x.startsWith('KO '))).toEqual([]);
    expect(righe).toContain(`INFO documenti per attività: ${RETI} = 1`);
    expect(righe).toContain('INFO documenti per attività: serrandasu.it = 1  <- NON convertita');
    expect(righe).toContain('INFO documenti per attività: gazzolaelia.it = 1  <- NON convertita');
    expect(righe).toContain('INFO documenti per attività: (senza attività) = 1  <- NON convertita');
    // dopo S2 i documenti nuovi non hanno righe nel payload: si contano solo quelli che le hanno ancora (da svuotare con lo script di pulizia)
    expect(righe).toContain('INFO documenti con righe nel payload (emessi prima di S2, da svuotare con lo script di pulizia): 5');
    expect(righe).toContain('INFO documenti con totale 0: 2');
  });

  it('rollback 007 rifiutato, senza cambiare nulla, con un documento senza righe e totale diverso da 0', async () => {
    // d-serr non ha righe nel payload (come i documenti emessi dal codice nuovo): con un totale il rollback lo perderebbe
    await storico.query(`UPDATE documenti SET totale = 5 WHERE ref = 'd-serr'`);
    try {
      const rb = psql(DB_STORICO, 'fatturazione', file('scripts/rilascio/rollback-007.sql'));
      expect(rb.ok).toBe(false);
      expect(rb.stderr).toMatch(/rollback 007 rifiutato: 1 documenti/);
      expect((await storico.query(`SELECT business, totale::text AS t FROM documenti WHERE ref = 'd-serr'`)).rows[0]).toEqual({ business: 'serrandasu.it', t: '5.00' });
      expect((await storico.query(`SELECT business FROM documenti WHERE ref = 'd-reti'`)).rows[0].business).toBe(RETI);
      expect((await storico.query(`SELECT pronargs FROM pg_proc WHERE proname = 'riserva_numero'`)).rows).toEqual([{ pronargs: 6 }]);
    } finally {
      await storico.query(`UPDATE documenti SET totale = 0 WHERE ref = 'd-serr'`);
    }
  });

  it('rollback 007: etichette vecchie, tre righe di business tolte, colonna totale tolta, riserva_numero a 5 parametri; poi la 007 si può riapplicare', async () => {
    const rb = psql(DB_STORICO, 'fatturazione', file('scripts/rilascio/rollback-007.sql'));
    expect(rb.ok, rb.stderr).toBe(true);
    expect((await storico.query(`SELECT ref, business FROM documenti ORDER BY numero`)).rows).toEqual([
      { ref: 'd-reti', business: 'reti.gazzolaelia.it' },
      { ref: 'd-visual', business: 'visual.gazzolaelia.it' },
      { ref: 'd-hey', business: 'heyciar.it' },
      { ref: 'd-serr', business: 'serrandasu.it' },
      { ref: 'd-gaz', business: 'gazzolaelia.it' },
      { ref: 'd-null', business: null },
    ]);
    expect((await storico.query(`SELECT count(*)::int AS n FROM business`)).rows[0].n).toBe(0);
    expect((await storico.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'documenti' AND column_name = 'totale'`)).rows).toEqual([]);
    expect((await storico.query(`SELECT pg_get_function_identity_arguments(oid) AS a, prosecdef FROM pg_proc WHERE proname = 'riserva_numero'`)).rows).toEqual([
      { a: 'p_ref text, p_tipo text, p_fonte text, p_business text, p_payload jsonb', prosecdef: true },
    ]);
    expect((await storico.query(`SELECT business FROM sla_business ORDER BY business`)).rows.map((x) => x.business)).toEqual(['*', 'heyciar.it', 'serrandasu.it']);
    expect((await storico.query(`SELECT business FROM utenti_dashboard WHERE sub = 'u1'`)).rows[0].business).toEqual(['reti.gazzolaelia.it', 'serrandasu.it', 'heyciar.it']);
    const di = await storico.query(`SELECT has_function_privilege('fatturazione_app', 'riserva_numero(text,text,text,text,jsonb)', 'EXECUTE') AS app, has_function_privilege('public', 'riserva_numero(text,text,text,text,jsonb)', 'EXECUTE') AS pubblico`);
    expect(di.rows[0]).toEqual({ app: true, pubblico: false });
    // il DB è tornato com'era prima della 007: la si può riapplicare
    expect(psql(DB_STORICO, 'fatturazione', SQL_007).ok).toBe(true);
    expect((await storico.query(`SELECT totale::text AS t FROM documenti WHERE ref = 'd-reti'`)).rows[0].t).toBe('120.50');
  });

  it('se un importo non è numerico la 007 fallisce e non cambia niente (una sola transazione)', async () => {
    creaDbSenza007(DB_ERRORE);
    psqlOk(DB_ERRORE, 'fatturazione', `INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, payload) VALUES ('ok', 2026, 'fattura', 1, 'stripe', 'heyciar.it', '${righe(10)}'), ('rotto', 2026, 'fattura', 2, 'stripe', 'heyciar.it', '${righe('abc')}')`, false);
    const r = psql(DB_ERRORE, 'fatturazione', SQL_007);
    expect(r.ok).toBe(false);
    expect(r.stderr).toMatch(/invalid input syntax for type numeric/);
    const dopo = psqlOk(DB_ERRORE, 'fatturazione', `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'documenti' AND column_name = 'totale') || ',' || (SELECT string_agg(DISTINCT business, ',') FROM documenti) || ',' || (SELECT count(*) FROM business)`, false);
    expect(dopo.stdout).toMatch(/0,heyciar\.it,0/);
  });
});

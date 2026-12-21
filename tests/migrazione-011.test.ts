// Migrazione 011 (bozza): export del registro (#151, #156, #164). Colonna txid di audit_log, tabella export_cursore, retention a 30 giorni solo
// per le righe esportate, verifica, rollback e riallineamento dopo un ripristino. Due parti: il DB di prova (come lo prepara globalSetup) e un DB
// separato con le sole 001, 004 e 006 e righe già presenti (indipendenza da 005, 007, 008, 010). Postgres reale (Docker di prova).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, poolApp, svuota } from './helpers.js';
import { CONTAINER } from './setup/env.js';

const pool = poolApp();
const file = (percorso: string) => readFileSync(new URL(`../${percorso}`, import.meta.url), 'utf8');
const SQL_011 = file('migrations/011_export_registro.sql');
const VERIFICA = file('scripts/rilascio/verifica-011.sql');
const ROLLBACK = file('scripts/rilascio/rollback-011.sql');
const RIALLINEA = /<!-- riallinea-011 -->\n```sql\n([\s\S]*?)```/.exec(file('docs/migrazione-011.md'))![1]!;
const FORZA = `SET LOCAL fatturazione.rollback_011_perdi_catena = 'si';\n`;
const DB_INDIP = 'fatturazione_prova_011';
const HASH = 'a'.repeat(64);

function psql(db: string, utente: string, sql: string, unaTransazione = true) {
  const r = spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-q', '-U', utente, '-d', db, '-v', 'ON_ERROR_STOP=1', ...(unaTransazione ? ['-1'] : [])], { input: sql, encoding: 'utf8' });
  return { stdout: r.stdout, stderr: r.stderr, ok: r.status === 0 };
}
const psqlOk = (db: string, utente: string, sql: string, unaTransazione = true) => {
  const r = psql(db, utente, sql, unaTransazione);
  if (!r.ok) throw new Error(`psql fallito: ${r.stderr}`);
  return r;
};
const righe = (out: string) => out.split('\n').map((x) => x.trim()).filter(Boolean);
const verifica = (db: string) => {
  const r = righe(psqlOk(db, 'fatturazione', VERIFICA).stdout);
  return { tutte: r, ok: r.filter((x) => x.startsWith('OK ')), ko: r.filter((x) => x.startsWith('KO ')) };
};

afterAll(async () => {
  await pool.end();
  await admin.end();
  psql('postgres', 'postgres', `DROP DATABASE IF EXISTS ${DB_INDIP} WITH (FORCE)`, false);
});

/** Riga di registro di `giorni` fa (scritta come superutente: l'app non può retrodatare). */
const riga = async (chi: string, giorni = 0) => {
  await admin.query(`INSERT INTO audit_log (chi, azione, quando) VALUES ($1, 'prova', now() - make_interval(days => $2))`, [chi, giorni]);
};
/** Come farà il servizio: l'export è arrivato fino alla riga di `chi` compresa. */
const avanzaFino = (chi: string, sequenza = 1) =>
  pool.query(
    `UPDATE export_cursore e SET sequenza = $2, ultimo_hash = $3, cursore_txid = a.txid, cursore_id = a.id, ultimo_successo = now()
       FROM audit_log a WHERE e.flusso = 'operazioni' AND a.chi = $1`,
    [chi, sequenza, HASH],
  );
/** Il cursore si accetta solo sotto lo xmin del cluster: un processo interno può trattenerlo per un istante, quindi si attende. */
const esportataFino = async (chi: string, sequenza = 1) => {
  for (let i = 0; ; i++) {
    try {
      expect((await avanzaFino(chi, sequenza)).rowCount).toBe(1);
      return;
    } catch (e) {
      if (i >= 100 || !/oltre le transazioni concluse/.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
};
const pulisci = async (limite = 1000) => (await pool.query(`SELECT pulisci_audit_log($1) AS n`, [limite])).rows[0].n as number;
const chiRimasti = async () => (await admin.query('SELECT chi FROM audit_log ORDER BY id')).rows.map((r) => r.chi as string);
/** La query di export descritta nella guida. */
const daEsportare = async (txid = '0', id = '0') =>
  (
    await pool.query(
      `SELECT chi FROM audit_log WHERE txid < pg_snapshot_xmin(pg_current_snapshot()) AND (txid, id) > ($1::xid8, $2::bigint) ORDER BY txid, id`,
      [txid, id],
    )
  ).rows.map((r) => r.chi as string);
/** Lo xmin è di tutto il cluster: un processo interno (autovacuum) può trattenerlo per un istante, quindi si attende. */
const attendiExport = (attese: string[]) => expect.poll(() => daEsportare(), { timeout: 10_000 }).toEqual(attese);

describe('migrazione 011: sul DB di prova', () => {
  beforeEach(svuota);

  it('il file è una bozza senza transazione propria, con le sezioni richieste', () => {
    expect(SQL_011).toMatch(/BOZZA, NON APPLICATA/);
    expect(SQL_011).not.toMatch(/^\s*(BEGIN|START TRANSACTION|COMMIT)\s*;/im);
    for (const sezione of ['COSA FA', 'PREREQUISITI', 'COME VERIFICARLA', 'ROLLBACK']) expect(SQL_011, sezione).toContain(sezione);
    expect(SQL_011).not.toMatch(/GRANT[^;]*DELETE/i);
  });

  it('la verifica non dà KO: 13 righe OK e le informazioni per i tre flussi', () => {
    const v = verifica('fatturazione');
    expect(v.ko).toEqual([]);
    expect(v.ok).toHaveLength(13);
    expect(v.tutte.filter((x) => x.startsWith('INFO export '))).toHaveLength(3);
  });

  it("l'app scrive ancora il registro; txid lo mette il DB e non si può scrivere né cambiare", async () => {
    await pool.query(`INSERT INTO audit_log (chi, ruolo, azione, oggetto, business, dettagli, rete) VALUES ('a', 'owner', 'b', 'o', 'x', '{}', '10.0.0.0/24')`);
    const r = await pool.query('SELECT txid::text AS txid FROM audit_log');
    expect(r.rows[0].txid).toMatch(/^[1-9][0-9]*$/);
    await expect(pool.query(`INSERT INTO audit_log (chi, azione, txid) VALUES ('a', 'b', '1')`)).rejects.toThrow(/permission denied/);
    await expect(pool.query(`UPDATE audit_log SET txid = '1'`)).rejects.toThrow(/permission denied/);
    await expect(admin.query(`UPDATE audit_log SET txid = '1'`)).rejects.toThrow(/operazione non consentita/);
  });

  it("concorrenza: una transazione lenta non viene saltata dall'export, anche se una più veloce ha già confermato", async () => {
    const a = await pool.connect();
    try {
      await a.query('BEGIN');
      await a.query(`INSERT INTO audit_log (chi, azione) VALUES ('lenta', 'prova')`);
      await pool.query(`INSERT INTO audit_log (chi, azione) VALUES ('veloce', 'prova')`);
      // La veloce è già confermata ma ha txid più alto della lenta, ancora aperta: l'export non la prende, così il cursore non scavalca la lenta.
      expect(await daEsportare()).toEqual([]);
      await a.query('COMMIT');
    } finally {
      a.release();
    }
    await attendiExport(['lenta', 'veloce']);
  });

  it('retention: senza nessun file esportato non cancella nulla', async () => {
    await riga('vecchia', 400);
    expect(await pulisci()).toBe(0);
    expect(await chiRimasti()).toEqual(['vecchia']);
  });

  it('retention: vecchia ed esportata cancellata; vecchia non esportata e recente esportata restano', async () => {
    await riga('vecchia-esportata', 40);
    await riga('recente-esportata', 10);
    await riga('vecchia-non-esportata', 40);
    await esportataFino('recente-esportata');
    expect(await pulisci()).toBe(1);
    expect(await chiRimasti()).toEqual(['recente-esportata', 'vecchia-non-esportata']);
    expect(await pulisci()).toBe(0);
  });

  it('retention: a lotti, le più vecchie in ordine di export prima; limite non valido rifiutato', async () => {
    for (const c of ['a', 'b', 'c']) await riga(c, 31);
    await esportataFino('c');
    expect(await pulisci(2)).toBe(2);
    expect(await chiRimasti()).toEqual(['c']);
    expect(await pulisci(2)).toBe(1);
    for (const n of [0, -1, 10001, null]) await expect(pool.query('SELECT pulisci_audit_log($1)', [n])).rejects.toThrow(/limite tra 1 e 10000/);
  });

  it("retention: l'app non ha DELETE; l'owner cancella solo ciò che è vecchio ed esportato; il superutente mai", async () => {
    await riga('esportata', 40);
    await riga('non-esportata', 40);
    await esportataFino('esportata');
    await expect(pool.query('DELETE FROM audit_log')).rejects.toThrow(/permission denied/);
    await expect(admin.query(`DELETE FROM audit_log WHERE chi = 'esportata'`)).rejects.toThrow(/operazione non consentita/);
    const c = await admin.connect();
    try {
      await c.query('SET ROLE fatturazione');
      await expect(c.query(`DELETE FROM audit_log WHERE chi = 'non-esportata'`)).rejects.toThrow(/operazione non consentita/);
      expect((await c.query(`DELETE FROM audit_log WHERE chi = 'esportata'`)).rowCount).toBe(1);
      await expect(c.query('TRUNCATE audit_log')).rejects.toThrow(/operazione non consentita/);
    } finally {
      await c.query('RESET ROLE');
      c.release();
    }
  });

  it('cursore: sequenza, hash e punti di ripresa non tornano indietro, per nessuno', async () => {
    await riga('prima');
    await riga('dopo');
    await esportataFino('dopo', 2);
    await pool.query(`UPDATE export_cursore SET sequenza = 5, ultimo_hash = $1, cursore_ms = 1000 WHERE flusso = 'accessi'`, [HASH]);
    for (const db of [pool, admin]) {
      const ko = (sql: string) => expect(db.query(sql), sql).rejects.toThrow(/export_cursore/);
      await ko(`UPDATE export_cursore SET sequenza = 1 WHERE flusso = 'operazioni'`);
      await ko(`UPDATE export_cursore SET ultimo_hash = repeat('b', 64) WHERE flusso = 'operazioni'`);
      await ko(`UPDATE export_cursore SET cursore_id = cursore_id - 1 WHERE flusso = 'operazioni'`);
      await ko(`UPDATE export_cursore SET cursore_txid = '1' WHERE flusso = 'operazioni'`);
      await ko(`UPDATE export_cursore SET cursore_txid = NULL, cursore_id = NULL WHERE flusso = 'operazioni'`);
      await ko(`UPDATE export_cursore SET cursore_txid = '999999999999' WHERE flusso = 'operazioni'`);
      await ko(`UPDATE export_cursore SET cursore_ms = 999 WHERE flusso = 'accessi'`);
      await ko(`UPDATE export_cursore SET cursore_ms = NULL WHERE flusso = 'accessi'`);
    }
    await expect(admin.query('DELETE FROM export_cursore')).rejects.toThrow(/operazione non consentita/);
    await expect(admin.query('TRUNCATE export_cursore')).rejects.toThrow(/operazione non consentita/);
    // Stesso punto, stato nuovo: ammesso (giro senza righe nuove o errore).
    await pool.query(`UPDATE export_cursore SET ultimo_tentativo = now(), ultimo_errore = 'b2_non_raggiungibile' WHERE flusso = 'operazioni'`);
  });

  it('cursore: non scavalca una transazione ancora aperta, anche se la riga più nuova è già confermata', async () => {
    await riga('prima');
    const a = await pool.connect();
    try {
      await a.query('BEGIN');
      await a.query(`INSERT INTO audit_log (chi, azione) VALUES ('lenta', 'prova')`);
      await riga('veloce');
      await expect(avanzaFino('veloce')).rejects.toThrow(/oltre le transazioni concluse/);
      await esportataFino('prima'); // sotto lo xmin si avanza
      await a.query('COMMIT');
    } finally {
      a.release();
    }
    await esportataFino('veloce', 2);
  });

  it('ripristino con il primo file solo in sospeso: il riallineamento lo scarta e il punto di ripresa resta vuoto', async () => {
    await riga('vecchia', 40);
    await pool.query(`UPDATE export_cursore SET in_sospeso = '{"sequenza":1}' WHERE flusso = 'operazioni'`);
    psqlOk('fatturazione', 'fatturazione', RIALLINEA, false);
    const c = (await admin.query(`SELECT sequenza, cursore_txid, cursore_id, in_sospeso FROM export_cursore WHERE flusso = 'operazioni'`)).rows[0];
    expect(c).toEqual({ sequenza: '0', cursore_txid: null, cursore_id: null, in_sospeso: null });
    expect(await chiRimasti()).toEqual(['vecchia']);
  });

  it('permessi su export_cursore: legge e aggiorna lo stato, mai INSERT, DELETE, TRUNCATE né il flusso', async () => {
    expect((await pool.query('SELECT flusso, sequenza, ultimo_hash FROM export_cursore ORDER BY flusso')).rows).toEqual([
      { flusso: 'accessi', sequenza: '0', ultimo_hash: null },
      { flusso: 'accessi_admin', sequenza: '0', ultimo_hash: null },
      { flusso: 'operazioni', sequenza: '0', ultimo_hash: null },
    ]);
    for (const sql of [
      `INSERT INTO export_cursore (flusso) VALUES ('accessi')`,
      'DELETE FROM export_cursore',
      'TRUNCATE export_cursore',
      `UPDATE export_cursore SET flusso = 'accessi' WHERE flusso = 'operazioni'`,
    ])
      await expect(pool.query(sql), sql).rejects.toThrow(/permission denied/);
  });

  it('vincoli: hash, errore, file in sospeso, impronte e chiavi accettano solo dati tecnici', async () => {
    const agg = (colonne: string, v: unknown[] = [], flusso = 'accessi') => pool.query(`UPDATE export_cursore SET ${colonne} WHERE flusso = '${flusso}'`, v);
    await expect(agg(`sequenza = 1, cursore_ms = 1`)).rejects.toThrow(/check/i); // file senza hash
    await expect(agg(`ultimo_hash = $1`, [HASH])).rejects.toThrow(/export_cursore|check/i);
    await expect(agg(`sequenza = 1, ultimo_hash = 'ABC', cursore_ms = 1`)).rejects.toThrow(/check/i);
    await expect(agg(`sequenza = 1, ultimo_hash = $1`, [HASH])).rejects.toThrow(/check/i); // file senza punto di ripresa
    await expect(agg(`ultimo_errore = 'Errore: mario@example.it'`)).rejects.toThrow(/check/i);
    await expect(agg(`ultimo_errore = repeat('a', 65)`)).rejects.toThrow(/check/i);
    await expect(agg(`in_sospeso = '{"email":"x"}'`)).rejects.toThrow(/check/i);
    await expect(agg(`in_sospeso = '[]'`)).rejects.toThrow(/check|cannot delete from/i);
    await expect(agg(`cursore_impronte = '["mario"]'`)).rejects.toThrow(/check/i);
    await expect(agg(`cursore_impronte = $1`, [JSON.stringify(Array(400).fill(HASH))])).rejects.toThrow(/check/i);
    await expect(agg(`cursore_impronte = $1`, [JSON.stringify([HASH])], 'operazioni')).rejects.toThrow(/check/i);
    await expect(agg(`cursore_ms = 1`, [], 'operazioni')).rejects.toThrow(/check/i);
    await expect(agg(`cursore_txid = '1', cursore_id = 1`)).rejects.toThrow(/check/i);
    await expect(agg(`chiavi = '[]'`)).rejects.toThrow(/check/i);
    await agg(`cursore_ms = 5, cursore_impronte = $1, in_sospeso = $2, chiavi = '{"1":"2026-12-21"}'`, [
      JSON.stringify([HASH, 'b'.repeat(64)]),
      JSON.stringify({ sequenza: 1, nome: 'accessi/000001', hash: HASH, sha1: 'c'.repeat(40), kid: 1, cursori: { ms: 5 } }),
    ]);
  });

  it('dopo un ripristino (transazioni "nel futuro") non si cancella nulla, la verifica dà KO e il riallineamento della guida non perde righe', async () => {
    await riga('vecchia', 40);
    await riga('recente');
    await admin.query(`ALTER TABLE audit_log DISABLE TRIGGER USER; ALTER TABLE export_cursore DISABLE TRIGGER USER;
      UPDATE audit_log SET txid = '999999999999';
      UPDATE export_cursore SET sequenza = 3, ultimo_hash = '${HASH}', cursore_txid = '999999999999', cursore_id = 1000 WHERE flusso = 'operazioni';
      ALTER TABLE audit_log ENABLE TRIGGER USER; ALTER TABLE export_cursore ENABLE TRIGGER USER;`);
    expect(await pulisci()).toBe(0);
    expect(verifica('fatturazione').ko).toEqual([expect.stringContaining('ripristino')]);
    // Lo stato dell'export resta aggiornabile (per registrare l'errore).
    await pool.query(`UPDATE export_cursore SET ultimo_errore = 'db_ripristinato' WHERE flusso = 'operazioni'`);

    psqlOk('fatturazione', 'fatturazione', RIALLINEA, false);
    expect(verifica('fatturazione').ko).toEqual([]);
    await attendiExport(['vecchia', 'recente']);
    expect(await pulisci()).toBe(0); // prima si riesporta, poi si cancella
    const c = (await admin.query(`SELECT sequenza, ultimo_hash FROM export_cursore WHERE flusso = 'operazioni'`)).rows[0];
    expect(c).toEqual({ sequenza: '3', ultimo_hash: HASH });
  });

  it('gli script: conferme, sudo con terminale, script remoto valido; nessun "sudo -n"', () => {
    for (const nome of ['verifica-011.sh', 'rollback-011.sh']) {
      const t = file(`scripts/rilascio/${nome}`);
      expect(t.startsWith('#!/usr/bin/env bash'), nome).toBe(true);
      expect(t, nome).toContain('set -euo pipefail');
      expect(t, nome).toContain('K="sudo k3s kubectl"');
      expect(t, nome).not.toMatch(/sudo -n|bash -s/);
      expect(spawnSync('bash', ['-n'], { input: t }).status, nome).toBe(0);
      // Lo script remoto: si espande l'heredoc come farebbe il Mac (valori finti, nessun collegamento) e se ne controlla la sintassi.
      const corpo = /cat > "\$LOCALE" <<EOF\n([\s\S]*?)\nEOF\n/.exec(t)![1]!;
      const remoto = spawnSync('bash', [], { input: `F=x.sql SQL=eA== JOB=eA==\ncat <<EOF\n${corpo}\nEOF\n`, encoding: 'utf8' });
      expect(remoto.status, nome).toBe(0);
      expect(remoto.stdout, nome).toContain('"$D/x.sql"');
      expect(spawnSync('bash', ['-n'], { input: remoto.stdout }).status, nome).toBe(0);
    }
    // Pulizia dei temporanei: con `ssh` sostituito da una funzione (nessun collegamento) toglie il file remoto e conserva il codice di uscita.
    for (const nome of ['verifica-011.sh', 'rollback-011.sh']) {
      const funzione = /^pulizia\(\) \{\n[\s\S]*?\n\}\ntrap pulizia EXIT$/m.exec(file(`scripts/rilascio/${nome}`))![0];
      const prova = (remoto: string) =>
        spawnSync('bash', [], { input: `set -euo pipefail\nssh() { echo "ssh $*"; return 1; }\nLOCALE=$(mktemp); REMOTO="${remoto}"\n${funzione}\n(exit 7)\n`, encoding: 'utf8' });
      expect(prova('/tmp/finto'), nome).toMatchObject({ status: 7, stdout: "ssh vps-se rm -f '/tmp/finto'\n" });
      expect(prova(''), nome).toMatchObject({ status: 7, stdout: '' });
    }
    const rb = file('scripts/rilascio/rollback-011.sh');
    expect(rb).toMatch(/scrivi SI/);
    expect(rb).toContain('PERDO LA CATENA');
    expect(rb).toContain(FORZA.trim());
  });
});

describe('migrazione 011: DB separato con le sole 001, 004 e 006 e righe già presenti', () => {
  const q = (sql: string) => righe(psqlOk(DB_INDIP, 'fatturazione', `\\pset tuples_only on\n\\pset format unaligned\n${sql}`, false).stdout);
  const regola006 = () => q(`SELECT prosrc FROM pg_proc WHERE proname = 'audit_log_blocca';`).join('\n');
  const verifica006 = () => righe(psqlOk(DB_INDIP, 'fatturazione', file('scripts/rilascio/verifica-006.sql')).stdout).sort();

  it('si applica sui dati esistenti, non si riapplica, rollback con e senza export partito, di nuovo applicabile', () => {
    psqlOk('postgres', 'postgres', `DROP DATABASE IF EXISTS ${DB_INDIP} WITH (FORCE)`, false);
    psqlOk('postgres', 'postgres', `CREATE DATABASE ${DB_INDIP} OWNER fatturazione`, false);
    for (const f of ['001_schema.sql', '004_data_riserva_ordinata.sql', '006_impostazioni_business_pagata.sql']) psqlOk(DB_INDIP, 'fatturazione', file(`migrations/${f}`));
    psqlOk(DB_INDIP, 'fatturazione', `INSERT INTO audit_log (chi, azione, quando) VALUES ('uno', 'a', now() - interval '400 days'), ('due', 'a', now() - interval '100 days');`);
    // Regola della 006, senza la 011: l'owner cancella una riga di 400 giorni e non una di 100 (transazione annullata: le righe restano).
    const cancella = (chi: string) => psql(DB_INDIP, 'fatturazione', `\\pset tuples_only on\nBEGIN;\nWITH d AS (DELETE FROM audit_log WHERE chi = '${chi}' RETURNING 1) SELECT count(*) FROM d;\nROLLBACK;`, false);
    const regolaDi365Giorni = () => {
      expect(righe(cancella('uno').stdout)).toEqual(['1']);
      expect(cancella('due').stderr).toMatch(/operazione non consentita/);
    };
    regolaDi365Giorni();
    const originale = regola006();
    const v006 = verifica006();

    // Senza la 011: la verifica dà KO (senza errori) e il rollback si ferma.
    expect(verifica(DB_INDIP).ko).toEqual([expect.stringContaining('non risulta applicata')]);
    expect(psql(DB_INDIP, 'fatturazione', ROLLBACK).stderr).toMatch(/non risulta applicata/);

    const a = psql(DB_INDIP, 'fatturazione', SQL_011);
    expect(a.ok, a.stderr).toBe(true);
    expect(q('SELECT chi FROM audit_log WHERE txid IS NOT NULL ORDER BY txid, id;')).toEqual(['uno', 'due']);
    expect(q('SELECT count(DISTINCT txid) FROM audit_log;')).toEqual(['1']);
    expect(q('SELECT pulisci_audit_log(100);')).toEqual(['0']);
    expect(verifica(DB_INDIP).ko).toEqual([]);
    expect(verifica(DB_INDIP).ok).toHaveLength(13);
    expect(verifica006()).toEqual(v006); // la verifica della 006 dà gli stessi esiti

    const seconda = psql(DB_INDIP, 'fatturazione', SQL_011);
    expect(seconda.ok).toBe(false);
    expect(seconda.stderr).toMatch(/already exists/);
    expect(verifica(DB_INDIP).ko).toEqual([]);

    // Rollback senza export: torna la funzione della 006, identica.
    const rb = psql(DB_INDIP, 'fatturazione', ROLLBACK);
    expect(rb.ok, rb.stderr).toBe(true);
    expect(regola006()).toBe(originale);
    regolaDi365Giorni();
    expect(q(`SELECT concat_ws(',', to_regclass('export_cursore'), to_regprocedure('pulisci_audit_log(integer)'), to_regprocedure('export_cursore_blocca()'));`)).toEqual([]);
    expect(q(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'audit_log' AND column_name = 'txid';`)).toEqual(['0']);
    expect(q('SELECT chi FROM audit_log ORDER BY id;')).toEqual(['uno', 'due']);

    // Di nuovo la 011, con l'export partito: il rollback si rifiuta e non cambia nulla; con la conferma procede.
    psqlOk(DB_INDIP, 'fatturazione', SQL_011);
    psqlOk(DB_INDIP, 'fatturazione', `UPDATE export_cursore SET sequenza = 1, ultimo_hash = '${HASH}', cursore_ms = 1 WHERE flusso = 'accessi';`);
    const rifiuto = psql(DB_INDIP, 'fatturazione', ROLLBACK);
    expect(rifiuto.ok).toBe(false);
    expect(rifiuto.stderr).toMatch(/rollback 011 rifiutato/);
    expect(verifica(DB_INDIP).ko).toEqual([]);
    const forzato = psql(DB_INDIP, 'fatturazione', FORZA + ROLLBACK);
    expect(forzato.ok, forzato.stderr).toBe(true);
    expect(regola006()).toBe(originale);

    // Anche un file solo in sospeso conta come export partito.
    psqlOk(DB_INDIP, 'fatturazione', SQL_011);
    psqlOk(DB_INDIP, 'fatturazione', `UPDATE export_cursore SET in_sospeso = '{"sequenza":1}' WHERE flusso = 'operazioni';`);
    expect(psql(DB_INDIP, 'fatturazione', ROLLBACK).stderr).toMatch(/rollback 011 rifiutato/);
  });
});

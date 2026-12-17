// Migrazione 010 (bozza): tipo nota_credito nei CHECK di contatori e documenti (#115, #124, #132). Verifica e rollback.
// Due parti: il DB di prova (001-008 e 010, come lo prepara globalSetup) e un DB separato con le sole 001 e 004, per provare che la 010 è indipendente da 005-009
// e che senza la 010 il tipo nuovo viene rifiutato dal DB (è il caso che il servizio traduce in 503 `migrazione_010_mancante`). Postgres reale (Docker di prova).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, poolApp, riservaTest, svuota } from './helpers.js';
import { CONTAINER } from './setup/env.js';

const pool = poolApp();
const file = (percorso: string) => readFileSync(new URL(`../${percorso}`, import.meta.url), 'utf8');
const SQL_010 = file('migrations/010_nota_credito.sql');
const VERIFICA = file('scripts/rilascio/verifica-010.sql');
const ROLLBACK = file('scripts/rilascio/rollback-010.sql');
const DB_INDIP = 'fatturazione_prova_010';

afterAll(async () => {
  await pool.end();
  await admin.end();
  psql('postgres', 'postgres', `DROP DATABASE IF EXISTS ${DB_INDIP} WITH (FORCE)`, false);
});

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
const check = (db: string, tabella: string) =>
  righe(psqlOk(db, 'fatturazione', `\\pset tuples_only on\n\\pset format unaligned\nSELECT conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = '${tabella}'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\\mtipo\\M' ORDER BY conname`, false).stdout);

describe('migrazione 010: DB di prova (001-008 e 010)', () => {
  beforeEach(svuota);

  it('il file è una bozza senza BEGIN/COMMIT, non tocca riserva_numero né colonne e non dipende dalla 009', () => {
    expect(SQL_010).toMatch(/BOZZA, NON APPLICATA/);
    expect(SQL_010).not.toMatch(/^\s*(BEGIN|START TRANSACTION|COMMIT)\s*;/im);
    expect(SQL_010).not.toMatch(/CREATE (OR REPLACE )?FUNCTION|ALTER TABLE \w+ ADD COLUMN|CREATE TABLE/i);
    for (const sezione of ['COSA FA', 'PREREQUISITI', 'COME VERIFICARLA', 'ROLLBACK']) expect(SQL_010, sezione).toContain(sezione);
  });

  it('i CHECK di tipo di contatori e documenti ammettono la nota di credito con i nomi di prima', async () => {
    for (const t of ['contatori', 'documenti']) {
      const r = await admin.query(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = '${t}'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ~ '\\mtipo\\M'`);
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].conname).toBe(`${t}_tipo_check`);
      expect(r.rows[0].def).toMatch(/nota_credito/);
    }
  });

  it('la riserva di una nota dà numero 1, contatore separato da fattura e proforma, e un tipo sconosciuto resta rifiutato', async () => {
    const f = await riservaTest(pool, { ref: 'dashboard|a|fattura', tipo: 'fattura', fonte: 'dashboard', business: '90158195857', payload: { righe: [{ importo: 10 }] } });
    expect(f.numero).toBe(1);
    const r = await pool.query(`SELECT numero, tipo, anno FROM riserva_numero('dashboard|nc:x|nota_credito', 'nota_credito', 'dashboard', '90158195857', '{}'::jsonb, 10)`);
    expect(r.rows[0]).toMatchObject({ numero: 1, tipo: 'nota_credito' });
    const r2 = await pool.query(`SELECT numero FROM riserva_numero('dashboard|nc:y|nota_credito', 'nota_credito', 'dashboard', '90158195857', '{}'::jsonb, 10)`);
    expect(r2.rows[0].numero).toBe(2);
    const c = await admin.query(`SELECT tipo, ultimo FROM contatori ORDER BY tipo`);
    expect(c.rows).toEqual([{ tipo: 'fattura', ultimo: 1 }, { tipo: 'nota_credito', ultimo: 2 }]);
    await expect(pool.query(`SELECT * FROM riserva_numero('dashboard|z|altro', 'altro', 'dashboard', '90158195857', '{}'::jsonb, 10)`)).rejects.toMatchObject({ code: '23514' });
  });

  it('la verifica non dà KO sul DB di prova: 6 righe OK', () => {
    const v = psqlOk('fatturazione', 'fatturazione', VERIFICA);
    const r = righe(v.stdout);
    expect(r.filter((x) => x.startsWith('KO '))).toEqual([]);
    expect(r.filter((x) => x.startsWith('OK '))).toHaveLength(6);
    expect(r.some((x) => x.startsWith('INFO riserva_numero a 6 parametri') && x.endsWith('presente'))).toBe(true);
  });

  it('il rollback si rifiuta se esiste una nota e non cambia nulla', async () => {
    await pool.query(`SELECT * FROM riserva_numero('dashboard|nc:x|nota_credito', 'nota_credito', 'dashboard', '90158195857', '{}'::jsonb, 10)`);
    const rb = psql('fatturazione', 'fatturazione', ROLLBACK);
    expect(rb.ok).toBe(false);
    expect(rb.stderr).toMatch(/rollback 010 rifiutato/);
    expect(check('fatturazione', 'documenti')[0]).toMatch(/nota_credito/);
  });

  it('gli script sono coerenti: bash con set -euo pipefail, il rollback chiede SI, nessun valore segreto', () => {
    for (const s of ['verifica-010.sh', 'rollback-010.sh']) {
      const t = file(`scripts/rilascio/${s}`);
      expect(t.startsWith('#!/usr/bin/env bash'), s).toBe(true);
      expect(t, s).toContain('set -euo pipefail');
      expect(t, s).toMatch(/010/);
    }
    expect(file('scripts/rilascio/rollback-010.sh')).toMatch(/scrivi SI/);
  });
});

describe('migrazione 010: DB separato con le sole 001 e 004 (senza 005-009)', () => {
  it('senza la 010 il DB rifiuta la nota; la verifica dà KO; la 010 si applica; non si riapplica; il rollback si fa solo senza note', () => {
    psqlOk('postgres', 'postgres', `DROP DATABASE IF EXISTS ${DB_INDIP} WITH (FORCE)`, false);
    psqlOk('postgres', 'postgres', `CREATE DATABASE ${DB_INDIP} OWNER fatturazione`, false);
    for (const f of ['001_schema.sql', '004_data_riserva_ordinata.sql']) psqlOk(DB_INDIP, 'fatturazione', file(`migrations/${f}`));

    // Senza 010: la riserva di una nota fallisce con l'errore di CHECK sulla relazione contatori, che il servizio traduce in 503.
    const senza = psql(DB_INDIP, 'fatturazione', `SELECT * FROM riserva_numero('dashboard|nc:1|nota_credito', 'nota_credito', 'dashboard', 'b', '{}'::jsonb)`);
    expect(senza.ok).toBe(false);
    expect(senza.stderr).toMatch(/violates check constraint "contatori_tipo_check"/);
    const vPrima = righe(psqlOk(DB_INDIP, 'fatturazione', VERIFICA).stdout);
    expect(vPrima.filter((x) => x.startsWith('KO '))).toHaveLength(2);
    expect(check(DB_INDIP, 'contatori')).toEqual([expect.stringMatching(/^contatori_tipo_check CHECK \(\(tipo = ANY \(ARRAY\['fattura'/)]);

    // Il rollback senza 010 applicata si ferma con un errore chiaro.
    const rbSenza = psql(DB_INDIP, 'fatturazione', ROLLBACK);
    expect(rbSenza.ok).toBe(false);
    expect(rbSenza.stderr).toMatch(/non risulta applicata/);

    // Applicazione (psql -1) e seconda applicazione rifiutata.
    const a = psql(DB_INDIP, 'fatturazione', SQL_010);
    expect(a.ok, a.stderr).toBe(true);
    const seconda = psql(DB_INDIP, 'fatturazione', SQL_010);
    expect(seconda.ok).toBe(false);
    expect(seconda.stderr).toMatch(/nota_credito/);
    const v = righe(psqlOk(DB_INDIP, 'fatturazione', VERIFICA).stdout);
    expect(v.filter((x) => x.startsWith('KO '))).toEqual([]);
    expect(v.filter((x) => x.startsWith('OK '))).toHaveLength(6);

    // Rollback senza note: i vincoli tornano come nella 001, con lo stesso nome; la nota è di nuovo rifiutata.
    const rb = psql(DB_INDIP, 'fatturazione', ROLLBACK);
    expect(rb.ok, rb.stderr).toBe(true);
    expect(check(DB_INDIP, 'documenti')[0]).not.toMatch(/nota_credito/);
    expect(check(DB_INDIP, 'documenti')[0]).toMatch(/^documenti_tipo_check /);
    expect(psql(DB_INDIP, 'fatturazione', `SELECT * FROM riserva_numero('dashboard|nc:1|nota_credito', 'nota_credito', 'dashboard', 'b', '{}'::jsonb)`).ok).toBe(false);

    // Di nuovo la 010, una nota riservata: il rollback si rifiuta e i vincoli restano.
    psqlOk(DB_INDIP, 'fatturazione', SQL_010);
    psqlOk(DB_INDIP, 'fatturazione', `SELECT * FROM riserva_numero('dashboard|nc:1|nota_credito', 'nota_credito', 'dashboard', 'b', '{}'::jsonb)`, false);
    const rifiuto = psql(DB_INDIP, 'fatturazione', ROLLBACK);
    expect(rifiuto.ok).toBe(false);
    expect(rifiuto.stderr).toMatch(/rollback 010 rifiutato/);
    expect(check(DB_INDIP, 'contatori')[0]).toMatch(/nota_credito/);
  });
});

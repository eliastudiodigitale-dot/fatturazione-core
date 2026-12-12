// Migrazione 008 (bozza): tabella avvisi del centro avvisi (#101, #102). Grant per colonna, CHECK, trigger "DELETE solo oltre 90 giorni", verifica e rollback.
// Due parti: lo schema del DB di prova (001-008) e un DB separato con le sole 001 e 004, per provare che la 008 è indipendente da 005-007.
// Postgres reale (Docker di prova).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, poolApp, svuota } from './helpers.js';
import { CONTAINER } from './setup/env.js';

const pool = poolApp();
const file = (percorso: string) => readFileSync(new URL(`../${percorso}`, import.meta.url), 'utf8');
const SQL_008 = file('migrations/008_avvisi.sql');
const DB_INDIP = 'fatturazione_prova_008';
const IMPRONTA = 'a'.repeat(64);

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

/** Inserimento come lo fa l'app: solo le colonne ammesse. */
const inserisci = (o: { gravita?: string; codice?: string; testo?: string; business?: string | null; impronta?: string } = {}) =>
  pool.query(`INSERT INTO avvisi (gravita, codice, testo, business, impronta) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [o.gravita ?? 'errore', o.codice ?? 'prova', o.testo ?? 'avviso di prova', o.business ?? null, o.impronta ?? IMPRONTA]);
/** Riga con date arbitrarie (solo il superutente può: l'app non può scrivere le date). */
const inserisciVecchia = (giorni: number) =>
  admin.query(`INSERT INTO avvisi (creato_il, ultimo_il, gravita, codice, testo, impronta) VALUES (now() - make_interval(days => $1), now() - make_interval(days => $1), 'normale', 'vecchio', 'avviso vecchio', $2) RETURNING id`, [giorni, IMPRONTA]);

describe('migrazione 008: schema del DB di prova (001-008)', () => {
  beforeEach(svuota);

  it('il file è una bozza senza BEGIN/COMMIT, non dipende da 005-007 e non ha colonne di dati di persone', () => {
    expect(SQL_008).toMatch(/BOZZA, NON APPLICATA/);
    expect(SQL_008).not.toMatch(/^\s*(BEGIN|START TRANSACTION|COMMIT)\s*;/im);
    expect(SQL_008).not.toMatch(/REFERENCES|ALTER TABLE documenti|audit_log_blocca\(\)\s+RETURNS/i);
    expect(SQL_008).not.toMatch(/\b(email|nome|cognome|cliente)\b\s+text/i);
  });

  it('colonne attese e valori di partenza (ripetizioni 1, date del DB)', async () => {
    const c = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'avvisi' ORDER BY column_name`);
    expect(c.rows.map((x) => x.column_name)).toEqual(['business', 'codice', 'creato_il', 'gravita', 'id', 'impronta', 'letto_da', 'letto_il', 'ripetizioni', 'testo', 'ultimo_il']);
    const { rows } = await inserisci();
    const r = await admin.query(`SELECT ripetizioni, letto_il, letto_da, creato_il = ultimo_il AS date_uguali, creato_il > now() - interval '1 minute' AS recente FROM avvisi WHERE id = $1`, [rows[0].id]);
    expect(r.rows[0]).toEqual({ ripetizioni: 1, letto_il: null, letto_da: null, date_uguali: true, recente: true });
  });

  it('grant minimi: INSERT su 5 colonne, UPDATE su 4, SELECT e DELETE sulla tabella, nessun TRUNCATE', async () => {
    const col = async (tipo: string) =>
      (await admin.query(`SELECT column_name FROM information_schema.column_privileges WHERE grantee = 'fatturazione_app' AND table_name = 'avvisi' AND privilege_type = $1 ORDER BY column_name`, [tipo])).rows.map((x) => x.column_name);
    expect(await col('INSERT')).toEqual(['business', 'codice', 'gravita', 'impronta', 'testo']);
    expect(await col('UPDATE')).toEqual(['letto_da', 'letto_il', 'ripetizioni', 'ultimo_il']);
    const t = await admin.query(`SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'fatturazione_app' AND table_name = 'avvisi' ORDER BY privilege_type`);
    expect(t.rows.map((x) => x.privilege_type)).toEqual(['DELETE', 'SELECT']);
  });

  it('l\'app non può retrodatare né toccare gravità, codice, testo, impronta, id', async () => {
    const { rows } = await inserisci();
    const id = rows[0].id;
    await expect(pool.query(`INSERT INTO avvisi (gravita, codice, testo, impronta, creato_il) VALUES ('errore','x','t',$1, now() - interval '1 day')`, [IMPRONTA])).rejects.toThrow(/permission denied/);
    await expect(pool.query(`INSERT INTO avvisi (gravita, codice, testo, impronta, ripetizioni) VALUES ('errore','x','t',$1, 9)`, [IMPRONTA])).rejects.toThrow(/permission denied/);
    for (const colonna of ['gravita', 'codice', 'testo', 'impronta', 'creato_il', 'id']) {
      await expect(pool.query(`UPDATE avvisi SET ${colonna} = ${colonna} WHERE id = $1`, [id]), colonna).rejects.toThrow(/permission denied/);
    }
    await pool.query(`UPDATE avvisi SET ultimo_il = now(), ripetizioni = ripetizioni + 1 WHERE id = $1`, [id]);
    await pool.query(`UPDATE avvisi SET letto_il = now(), letto_da = 'sub-1' WHERE id = $1`, [id]);
  });

  it('CHECK: gravità, codice, testo (1-1000), impronta esadecimale, attività, ripetizioni, letto_il e letto_da insieme', async () => {
    await expect(inserisci({ gravita: 'grave' })).rejects.toThrow(/check/i);
    await expect(inserisci({ codice: 'Maiuscolo' })).rejects.toThrow(/check/i);
    await expect(inserisci({ codice: '' })).rejects.toThrow(/check/i);
    await expect(inserisci({ testo: '' })).rejects.toThrow(/check/i);
    await expect(inserisci({ testo: 'x'.repeat(1001) })).rejects.toThrow(/check/i);
    await inserisci({ testo: 'x'.repeat(1000) });
    await expect(inserisci({ impronta: 'non-esadecimale' })).rejects.toThrow(/check/i);
    await expect(inserisci({ impronta: 'a'.repeat(31) })).rejects.toThrow(/check/i);
    await expect(inserisci({ business: 'Spazio Maiuscolo' })).rejects.toThrow(/check/i);
    await inserisci({ business: '901510121735' });
    const { rows } = await inserisci();
    const id = rows[0].id;
    await expect(pool.query(`UPDATE avvisi SET ripetizioni = 0 WHERE id = $1`, [id])).rejects.toThrow(/check/i);
    await expect(pool.query(`UPDATE avvisi SET letto_il = now() WHERE id = $1`, [id])).rejects.toThrow(/check/i);
    await expect(pool.query(`UPDATE avvisi SET letto_da = 'sub-1' WHERE id = $1`, [id])).rejects.toThrow(/check/i);
    await expect(pool.query(`UPDATE avvisi SET letto_il = now(), letto_da = '' WHERE id = $1`, [id])).rejects.toThrow(/check/i);
  });

  it('DELETE: una riga recente (o di 89 giorni) è rifiutata, anche all\'owner; una di oltre 90 giorni passa, all\'app e al superutente', async () => {
    const { rows } = await inserisci();
    await expect(pool.query(`DELETE FROM avvisi WHERE id = $1`, [rows[0].id])).rejects.toThrow(/operazione non consentita/);
    await expect(admin.query(`DELETE FROM avvisi WHERE id = $1`, [rows[0].id])).rejects.toThrow(/operazione non consentita/);
    const r89 = await inserisciVecchia(89);
    await expect(pool.query(`DELETE FROM avvisi WHERE id = $1`, [r89.rows[0].id])).rejects.toThrow(/operazione non consentita/);
    const r91 = await inserisciVecchia(91);
    const del = await pool.query(`DELETE FROM avvisi WHERE id = $1`, [r91.rows[0].id]);
    expect(del.rowCount).toBe(1);
    const r95 = await inserisciVecchia(95);
    expect((await admin.query(`DELETE FROM avvisi WHERE id = $1`, [r95.rows[0].id])).rowCount).toBe(1);
    // un DELETE di massa che include righe recenti fallisce per intero (nessuna riga cancellata)
    await inserisciVecchia(100);
    await expect(pool.query(`DELETE FROM avvisi`)).rejects.toThrow(/operazione non consentita/);
    expect((await admin.query(`SELECT count(*)::int AS n FROM avvisi`)).rows[0].n).toBe(3);
    // la pulizia vera (solo oltre 90 giorni) cancella soltanto la vecchia
    expect((await pool.query(`DELETE FROM avvisi WHERE ultimo_il < now() - interval '90 days'`)).rowCount).toBe(1);
  });

  it('TRUNCATE rifiutato anche al superutente (il trigger è a livello di istruzione)', async () => {
    await inserisci();
    await expect(admin.query('TRUNCATE avvisi')).rejects.toThrow(/operazione non consentita/);
    await expect(pool.query('TRUNCATE avvisi')).rejects.toThrow(/permission denied/);
  });

  it('la verifica 008 (sola lettura) non dà nessun KO sul DB di prova', () => {
    const r = psqlOk('fatturazione', 'fatturazione', file('scripts/rilascio/verifica-008.sql'));
    const righe = r.stdout.split('\n').filter(Boolean);
    expect(righe.filter((x) => x.startsWith('OK ')).length).toBe(8);
    expect(righe.filter((x) => x.startsWith('KO '))).toEqual([]);
    expect(righe.some((x) => x.startsWith('INFO avvisi salvati'))).toBe(true);
  });
});

describe('migrazione 008: indipendente da 005, 006 e 007; verifica e rollback', () => {
  it('si applica su un DB con le sole 001 e 004 (psql -1), la verifica non dà KO, il rollback toglie tabella e funzione e la 008 si riapplica', () => {
    psqlOk('postgres', 'postgres', `DROP DATABASE IF EXISTS ${DB_INDIP} WITH (FORCE)`, false);
    psqlOk('postgres', 'postgres', `CREATE DATABASE ${DB_INDIP} OWNER fatturazione`, false);
    for (const f of ['001_schema.sql', '004_data_riserva_ordinata.sql']) psqlOk(DB_INDIP, 'fatturazione', file(`migrations/${f}`));
    // La 008 presuppone solo il ruolo fatturazione_app (creato dalla 002, già nel cluster di prova): nessuna tabella delle migrazioni 005-007.
    const a = psql(DB_INDIP, 'fatturazione', SQL_008, true);
    expect(a.ok, a.stderr).toBe(true);
    const tabelle = psqlOk(DB_INDIP, 'fatturazione', `SELECT string_agg(table_name, ',' ORDER BY table_name) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`, false);
    expect(tabelle.stdout).not.toMatch(/audit_log|business|impostazioni|sla_/);
    const seconda = psql(DB_INDIP, 'fatturazione', SQL_008, true);
    expect(seconda.ok).toBe(false); // non idempotente, come dichiarato: nessun danno (una transazione)
    const v = psqlOk(DB_INDIP, 'fatturazione', file('scripts/rilascio/verifica-008.sql'));
    expect(v.stdout.split('\n').filter((x) => x.startsWith('KO '))).toEqual([]);
    psqlOk(DB_INDIP, 'fatturazione', `INSERT INTO avvisi (gravita, codice, testo, impronta) VALUES ('critico','x','t','${IMPRONTA}')`);
    const rb = psql(DB_INDIP, 'fatturazione', file('scripts/rilascio/rollback-008.sql'));
    expect(rb.ok, rb.stderr).toBe(true);
    const resto = psqlOk(DB_INDIP, 'fatturazione', `SELECT 'tab=' || (SELECT count(*) FROM pg_class WHERE relname = 'avvisi') || ' fun=' || (SELECT count(*) FROM pg_proc WHERE proname = 'avvisi_blocca')`, false);
    expect(resto.stdout).toContain('tab=0 fun=0');
    const vDopo = psql(DB_INDIP, 'fatturazione', file('scripts/rilascio/verifica-008.sql'));
    expect(vDopo.ok).toBe(false); // senza la tabella la verifica fallisce (come dice lo script)
    const di_nuovo = psql(DB_INDIP, 'fatturazione', SQL_008, true);
    expect(di_nuovo.ok, di_nuovo.stderr).toBe(true);
  });

  it('gli script sono coerenti: .sh eseguibili, nessun valore nei file, il rollback chiede la conferma SI', () => {
    for (const s of ['verifica-008.sh', 'rollback-008.sh']) {
      const t = file(`scripts/rilascio/${s}`);
      expect(t.startsWith('#!/usr/bin/env bash')).toBe(true);
      expect(t).toContain('set -euo pipefail');
      expect(t).not.toMatch(/PASSWORD|TOKEN|SECRET/);
    }
    expect(file('scripts/rilascio/rollback-008.sh')).toContain('scrivi SI');
    expect(file('scripts/rilascio/verifica-008.sh')).toContain('verifica_008.sql');
  });
});

// conAmbito (A3, #54.3): l'ambito dell'utente come parametri locali di transazione, in vista della Row Level Security.
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { conAmbito, serializzaBusiness, type Interrogabile } from '../src/db.js';
import { creaRisposta, elencoRisposte } from '../src/portale.js';
import { AMBITO_TOTALE } from '../src/sql.js';
import { admin, cfgTest, poolApp, svuota } from './helpers.js';

// Un solo client: se conAmbito non lo rilasciasse, la query successiva resterebbe in attesa; e i parametri locali si
// vedrebbero (se mai fossero di sessione) proprio sulla stessa connessione.
const c = cfgTest().pg;
const uno = new pg.Pool({ host: c.host, port: c.port, database: c.database, user: c.user, password: c.password, max: 1, connectionTimeoutMillis: 2000 });
const pool = poolApp();
afterAll(async () => {
  await uno.end();
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const leggi = async (db: Interrogabile) => {
  const r = await db.query<{ b: string | null; u: string | null; n: number }>(
    `SELECT current_setting('app.business', true) AS b, current_setting('app.utente', true) AS u,
            cardinality(string_to_array(COALESCE(current_setting('app.business', true), ''), ','))::int AS n`,
  );
  return r.rows[0]!;
};

describe('conAmbito', () => {
  it('i parametri sono visibili dentro fn e non fuori (stessa connessione)', async () => {
    const dentro = await conAmbito(uno, { business: ['1201170000006998', '900000000001'], soldi: false, utente: 'sub-1' }, leggi);
    expect(dentro).toEqual({ b: '1201170000006998,900000000001', u: 'sub-1', n: 2 });
    const fuori = await leggi(uno); // riusa lo stesso unico client
    expect(fuori.b ?? '').toBe('');
    expect(fuori.u ?? '').toBe('');
    expect(fuori.n).toBe(0);
  });

  it('l\'ambito non passa da una chiamata alla successiva', async () => {
    await conAmbito(uno, { business: ['a'], soldi: true, utente: 'x' }, async () => undefined);
    const r = await conAmbito(uno, { business: [], soldi: true }, leggi);
    expect(r).toEqual({ b: '', u: '', n: 0 });
  });

  it('ambito vuoto: nessuna attività, mai "tutte" (fail closed, #4)', async () => {
    const r = await conAmbito(uno, { business: [], soldi: false, utente: 'sub-2' }, leggi);
    expect(r.b).toBe('');
    expect(r.n).toBe(0);
    expect(r.b).not.toBe('*');
  });

  it('owner (business null): "*", cioè tutte, solo per il valore null', async () => {
    expect((await conAmbito(uno, AMBITO_TOTALE, leggi)).b).toBe('*');
    expect((await conAmbito(uno, { business: null, soldi: true, utente: 'o' }, leggi)).u).toBe('o');
  });

  it('nomi non validi: errore prima di prendere un client, mai un ambito allargato', async () => {
    for (const b of ['*', '', 'a,b', ' x']) {
      await expect(conAmbito(uno, { business: [b], soldi: true }, async () => 1)).rejects.toThrow(/attività non valida/);
    }
    expect(() => serializzaBusiness(['ok', '*'])).toThrow();
    expect(serializzaBusiness(['a', 'a', 'b'])).toBe('a,b');
    expect(uno.idleCount).toBe(1);
    expect(uno.waitingCount).toBe(0);
  });

  it('valori con apici o caratteri speciali restano dati, non SQL', async () => {
    const r = await conAmbito(uno, { business: ['x\'; DROP TABLE documenti; --'], soldi: true, utente: 'u\'"' }, leggi);
    expect(r.b).toBe('x\'; DROP TABLE documenti; --');
    expect(r.u).toBe('u\'"');
    expect((await admin.query(`SELECT to_regclass('documenti') AS t`)).rows[0].t).toBe('documenti');
  });

  it('COMMIT se fn riesce: le scritture restano e fn riceve il risultato', async () => {
    const id = await conAmbito(pool, { business: ['a'], soldi: true, utente: 'u' }, (db) => creaRisposta(db, { nome: 'ok', testo: 'ciao' }, 'u'));
    expect(id).toBeGreaterThan(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM risposte_rapide')).rows[0].n).toBe(1);
  });

  it('ROLLBACK se fn lancia: nessuna scrittura, errore originale propagato, client rilasciato', async () => {
    const errore = new Error('boom');
    await expect(
      conAmbito(uno, { business: ['a'], soldi: true, utente: 'u' }, async (db) => {
        await creaRisposta(db, { nome: 'persa', testo: 'x' }, 'u');
        expect(await db.query('SELECT count(*)::int AS n FROM risposte_rapide').then((r) => r.rows[0].n)).toBe(1); // visibile dentro
        throw errore;
      }),
    ).rejects.toBe(errore);
    expect((await admin.query('SELECT count(*)::int AS n FROM risposte_rapide')).rows[0].n).toBe(0);
    expect(uno.idleCount).toBe(1);
    expect(uno.waitingCount).toBe(0);
    // la connessione non è rimasta in una transazione fallita e senza ambito
    expect((await leggi(uno)).b ?? '').toBe('');
    expect((await uno.query('SELECT 1 AS x')).rows[0].x).toBe(1);
  });

  it('un errore SQL dentro fn (transazione abortita) fa comunque ROLLBACK e rilascia il client', async () => {
    await expect(conAmbito(uno, { business: ['a'], soldi: true }, (db) => db.query('SELECT * FROM tabella_inesistente'))).rejects.toThrow(/tabella_inesistente/);
    expect(uno.idleCount).toBe(1);
    expect((await uno.query('SELECT 1 AS x')).rows[0].x).toBe(1);
  });

  it('il client è rilasciato anche dopo un esito positivo (due chiamate di fila con un solo client)', async () => {
    await conAmbito(uno, { business: ['a'], soldi: true }, async () => 1);
    expect(uno.idleCount).toBe(1);
    await conAmbito(uno, { business: ['b'], soldi: true }, async () => 2);
    expect(uno.idleCount).toBe(1);
    expect(uno.waitingCount).toBe(0);
  });

  it('le funzioni del portale accettano il client dell\'ambito (Interrogabile)', async () => {
    await creaRisposta(pool, { nome: 'r', testo: 't' }, 'u');
    const r = await conAmbito(pool, { business: ['a'], soldi: false }, (db) => elencoRisposte(db, { business: ['a'], soldi: false }));
    expect(r).toHaveLength(1);
  });
});

// Un solo lavoro alla volta su un documento (#110): l'approvazione di una proforma dal portale crea la task in ClickUp e aggiorna il progetto in più passi, e il
// lavoro automatico (src/worker.ts) è il ripiego per i documenti rimasti 'riservato'. Perché non nascano task doppie i due si escludono per ref:
//  - dentro il processo, le richieste del portale sullo stesso ref si mettono in fila (un doppio clic o dieci richieste insieme: una alla volta, le altre
//    trovano il lavoro già fatto), senza tenere una connessione al DB mentre aspettano;
//  - nel DB, un advisory lock di sessione a due argomenti (LOCK_DOCUMENTO, hashtext del ref): vale anche tra due pod e contro il worker, che lo prova e,
//    se è occupato, salta il documento al giro dopo. Il lock cade con la connessione, quindi un crash non lo lascia mai appeso.
import type pg from 'pg';
import { ErroreCrm } from './crm-ops.js';
import { LOCK_DOCUMENTO } from './db.js';

export interface LockDocumento {
  rilascia(): Promise<void>;
}

/** Prova a prendere il lock del documento su una connessione dedicata; undefined se un altro lavoro lo ha già. Chi lo prende deve chiamare `rilascia()`. */
export async function provaLockDocumento(pool: pg.Pool, ref: string): Promise<LockDocumento | undefined> {
  const c = await pool.connect();
  let preso = false;
  try {
    preso = Boolean((await c.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1::int, hashtext($2)) AS ok', [LOCK_DOCUMENTO, ref])).rows[0]?.ok);
  } catch (e) {
    c.release();
    throw e;
  }
  if (!preso) {
    c.release();
    return undefined;
  }
  return {
    async rilascia() {
      try {
        await c.query('SELECT pg_advisory_unlock($1::int, hashtext($2))', [LOCK_DOCUMENTO, ref]);
        c.release();
      } catch (e) {
        c.release(e instanceof Error ? e : new Error('unlock')); // connessione da buttare: il lock cade con lei
      }
    },
  };
}

/** Tra i ref dati, quelli con un lavoro in corso (lock preso, anche da un altro pod). Guarda `pg_locks`: non prende nessun lock, quindi non intralcia nessuno. */
export async function documentiInLavorazione(pool: pg.Pool, refs: string[]): Promise<Set<string>> {
  const r = await pool.query<{ ref: string }>(
    `SELECT x.ref FROM unnest($2::text[]) AS x(ref)
      WHERE EXISTS (SELECT 1 FROM pg_locks l WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2 AND l.classid = $1::int::oid
        AND l.objid = ((hashtext(x.ref)::bigint & 4294967295)::text)::oid AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database()))`,
    [LOCK_DOCUMENTO, refs],
  );
  return new Set(r.rows.map((x) => x.ref));
}

/** Code in-process per ref: ogni voce è la fine dell'ultimo lavoro in fila. */
const code = new Map<string, Promise<void>>();

/**
 * Esegue `fn` da solo su questo documento: prima in fila con le altre richieste dello stesso processo, poi con il lock del DB (se è del worker o di un altro
 * pod: 409 `documento_in_lavorazione`, si riprova tra pochi secondi). Il lock si rilascia sempre, anche se `fn` fallisce.
 */
export async function conLockDocumento<T>(pool: pg.Pool, ref: string, fn: () => Promise<T>): Promise<T> {
  const prima = code.get(ref) ?? Promise.resolve();
  let fine!: () => void;
  const mio = new Promise<void>((ok) => (fine = ok));
  const coda = prima.then(() => mio);
  code.set(ref, coda);
  await prima;
  try {
    const lock = await provaLockDocumento(pool, ref);
    if (!lock) throw new ErroreCrm(409, 'Un altro lavoro sta già lavorando su questo documento: riprova tra qualche secondo.', { codice: 'documento_in_lavorazione' });
    try {
      return await fn();
    } finally {
      await lock.rilascia();
    }
  } finally {
    fine();
    if (code.get(ref) === coda) code.delete(ref);
  }
}

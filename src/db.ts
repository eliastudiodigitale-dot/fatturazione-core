import { readFileSync } from 'node:fs';
import pg from 'pg';
import type { Config } from './config.js';
import type { Ambito } from './sql.js';

export type Pool = pg.Pool;
export type Client = pg.PoolClient;

/**
 * Tutto ciò che sa eseguire query: un Pool o un PoolClient (anche quello di una transazione aperta da conAmbito).
 * Le funzioni di lettura e gli store del portale ricevono questo tipo, non Pool: così un domani ogni query può girare
 * nell'ambito delle attività permesse all'utente (Row Level Security, #54.3) senza cambiare le loro firme.
 * Chi apre transazioni o prende un client (inTransazione, advisory lock, LISTEN) continua a ricevere un Pool.
 */
export type Interrogabile = Pick<pg.Pool, 'query'>;

export function creaPool(c: Config['pg']): pg.Pool {
  let ssl: pg.PoolConfig['ssl'] = false;
  if (c.ssl === 'require') ssl = { rejectUnauthorized: false };
  if (c.ssl === 'verify-full') ssl = { rejectUnauthorized: true, ca: c.caFile ? readFileSync(c.caFile, 'utf8') : undefined };
  return new pg.Pool({
    host: c.host,
    port: c.port,
    database: c.database,
    user: c.user,
    password: c.password,
    ssl,
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 15000,
    application_name: 'fatturazione-core',
  });
}

export async function inTransazione<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Un solo giro di export del registro su B2 alla volta (#156). */
export const LOCK_EXPORT = 7_302_026_004;

/** Nome dei parametri di sessione letti dalle policy RLS (migrazione 009, in attesa di approvazione: la 008 è il centro avvisi). */
export const PARAMETRO_BUSINESS = 'app.business';
export const PARAMETRO_UTENTE = 'app.utente';
/** Valore di app.business per "tutte le attività": solo per Ambito.business === null (owner). Un elenco vuoto non è mai "tutte" (#4). */
export const BUSINESS_TUTTE = '*';

/**
 * Serializza le attività permesse come lista separata da virgole (le policy usano string_to_array(current_setting('app.business', true), ',')).
 * - null (owner) -> '*' (tutte); - [] -> '' (nessuna); - altrimenti i nomi uniti da virgola.
 * Un nome vuoto, con virgola, con spazi ai bordi o uguale a '*' fa fallire la chiamata: fail closed, mai un'attività inventata.
 * Le policy devono trattare NULL e '' (parametro mai impostato, o tornato vuoto dopo la transazione) come "nessuna attività".
 */
export function serializzaBusiness(business: string[] | null): string {
  if (business === null) return BUSINESS_TUTTE;
  for (const b of business) {
    if (typeof b !== 'string' || b === '' || b !== b.trim() || b.includes(',') || b === BUSINESS_TUTTE) throw new Error(`attività non valida nell'ambito: ${JSON.stringify(b)}`);
  }
  return [...new Set(business)].join(',');
}

/**
 * Esegue fn in una transazione con l'ambito dell'utente impostato come parametri locali (set_config(..., true): validi solo fino a COMMIT/ROLLBACK):
 * app.business = attività permesse (vedi serializzaBusiness), app.utente = sub dell'utente ('' se assente).
 * COMMIT se fn riesce, ROLLBACK se lancia; il client è sempre rilasciato. A fn arriva un Interrogabile (non il client: non può rilasciarlo).
 */
export async function conAmbito<T>(pool: Pick<pg.Pool, 'connect'>, ambito: Ambito, fn: (db: Interrogabile) => Promise<T>): Promise<T> {
  const business = serializzaBusiness(ambito.business); // prima di prendere il client: nessun client sprecato se l'ambito è malformato
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT set_config($1, $2, true), set_config($3, $4, true)', [PARAMETRO_BUSINESS, business, PARAMETRO_UTENTE, ambito.utente ?? '']);
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Chiavi degli advisory lock (una sola istanza di worker/riconciliazione alla volta). */
export const LOCK_CLICKUP = 7_302_026_001;
export const LOCK_EVENTI = 7_302_026; // usato con la forma a due argomenti (classe, id evento)
/** Una sola sincronizzazione CRM/ticket alla volta. */
export const LOCK_CRM = 7_302_026_002;
/**
 * Un solo lavoro alla volta su un documento (forma a due argomenti: classe, hashtext del ref): lo prende l'approvazione di una proforma dal portale
 * per tutta la creazione in ClickUp e il lavoro automatico (src/worker.ts) lo salta se è occupato, così non nascono task doppie (#110).
 */
export const LOCK_DOCUMENTO = 7_302_027;

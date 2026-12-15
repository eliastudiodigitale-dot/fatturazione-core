// Parti comuni dei due script sui dati storici (segna-pagate-storiche.ts, pulisci-dati-storici.ts). Guida: docs/rilascio-storico.md.
// Regole fisse (valgono per tutti e due gli script):
//  - la connessione al DB si legge SOLO dalle variabili standard di libpq (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD): nessun file .env, nessun
//    valore da riga di comando; la password non si stampa mai;
//  - a schermo e nei log mai dati di persone o aziende: solo conteggi, id tecnici dei documenti (documenti.id), numeri, nomi di ruolo e codici di errore;
//    i messaggi di errore arrivati da Stripe, GoCardless o Postgres NON si stampano (solo un codice);
//  - nessuna scrittura senza `--scrivi` e senza aver digitato esattamente SI.
import { createInterface } from 'node:readline/promises';
import pg from 'pg';

export interface Console {
  out(riga: string): void;
  /** Vero solo se la persona ha digitato esattamente SI. */
  conferma(domanda: string): Promise<boolean>;
}

export const eSi = (risposta: string): boolean => risposta.trim() === 'SI';

export function consoleReale(): Console {
  return {
    out: (riga) => console.log(riga),
    async conferma(domanda) {
      if (!process.stdin.isTTY) return false; // senza terminale interattivo non si scrive mai
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return eSi(await rl.question(`${domanda} Digita SI per procedere (qualunque altra risposta annulla): `));
      } finally {
        rl.close();
      }
    },
  };
}

export class ErroreConfigurazione extends Error {}

/** Pool verso il DB dalle variabili libpq. Senza SSL (il traffico passa dal tunnel verso il pod, come PG_SSL=disable del servizio, #17). */
export function poolDaEnv(env: Record<string, string | undefined>): pg.Pool {
  const manca = ['PGHOST', 'PGDATABASE', 'PGUSER', 'PGPASSWORD'].filter((k) => !env[k]);
  if (manca.length) throw new ErroreConfigurazione(`variabili mancanti: ${manca.join(', ')}`);
  const porta = Number(env.PGPORT ?? '5432');
  if (!Number.isInteger(porta) || porta < 1 || porta > 65535) throw new ErroreConfigurazione('PGPORT non valida');
  return new pg.Pool({
    host: env.PGHOST,
    port: porta,
    database: env.PGDATABASE,
    user: env.PGUSER,
    password: env.PGPASSWORD,
    ssl: false,
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 60_000,
    application_name: 'fatturazione-script-storico',
  });
}

/** Aspetta che il DB risponda (il tunnel può metterci qualche secondo). Lancia dopo `tentativi` prove. */
export async function attendiDb(pool: pg.Pool, tentativi = 15, attesaMs = 1000, dormi: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (e) {
      if (i >= tentativi) throw new ErroreConfigurazione(`il DB non risponde (${codiceErrore(e)}): controllare il tunnel e le credenziali`);
      await dormi(attesaMs);
    }
  }
}

/**
 * Codice breve di un errore, SENZA il messaggio (potrebbe contenere dati di terzi): codice pg o di rete, stato HTTP o tipo Stripe.
 * Solo caratteri sicuri, al massimo 40.
 */
export function codiceErrore(e: unknown): string {
  const x = (e ?? {}) as { code?: unknown; statusCode?: unknown; type?: unknown; message?: unknown };
  let c: string | undefined;
  if (typeof x.code === 'string' || typeof x.code === 'number') c = String(x.code);
  else if (typeof x.statusCode === 'number') c = `http_${x.statusCode}`;
  else if (typeof x.type === 'string') c = x.type;
  else if (typeof x.message === 'string') {
    const m = /->\s*(\d{3})\s*$/.exec(x.message); // "GoCardless GET /payments -> 404" (creaGc, nessun corpo di risposta)
    if (m) c = `http_${m[1]}`;
  }
  return (c ?? 'errore').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || 'errore';
}

/** Identità con cui lo script è connesso (nomi di ruolo e di DB, non segreti). */
export async function identita(pool: pg.Pool): Promise<{ ruolo: string; db: string }> {
  const r = await pool.query<{ ruolo: string; db: string }>('SELECT current_user AS ruolo, current_database() AS db');
  return r.rows[0]!;
}

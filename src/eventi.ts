import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { LOCK_EVENTI } from './db.js';
import type { Notificatore } from './notifiche.js';

/** 'fatto' marca l'evento come elaborato; 'riprova' lo lascia in coda per il giro successivo. */
export type Esito = 'fatto' | 'riprova';
/** Memoria di un solo giro di `riprendi()`: ciò che basta leggere una volta per tutti gli eventi del giro. */
export type Giro = Map<unknown, unknown>;
export type Elaboratore = (raw: unknown, giro?: Giro) => Promise<Esito>;

/** Errore "fail closed": non si emette e si avvisa (dati mancanti o incoerenti). */
export class Rifiuto extends Error {
  constructor(
    readonly codice: string,
    readonly dettagli: Record<string, string | number | boolean | null> = {},
  ) {
    super(codice);
  }
}

/** Finestra di ripresa degli eventi non elaborati: oltre, non si ritentano più e il contenuto si svuota (#85). */
export const GIORNI_FINESTRA_EVENTI = 30;

export function creaEventi(
  pool: pg.Pool,
  log: FastifyBaseLogger,
  notif: Notificatore,
  elaboratori: Record<string, Elaboratore>,
  bloccato: () => boolean,
) {
  // Nel DB resta solo l'id dell'evento (#59, #85): il contenuto (raw) si svuota a ogni esito definitivo, nella STESSA istruzione che segna l'evento elaborato,
  // così non può restare un evento elaborato con i dati dentro. Gli eventi in riprova tengono il contenuto fino a fine finestra (riprendi lo svuota allora).
  const SEGNA_ELABORATO = `UPDATE eventi_ricevuti SET elaborato = true, raw = '{}'::jsonb WHERE id = $1`;

  /** Dedupe (SPEC 4.6): restituisce l'id della riga nuova, oppure null se l'evento era già stato ricevuto. */
  async function registra(fonte: string, eventoId: string, raw: unknown): Promise<string | null> {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO eventi_ricevuti(fonte, evento_id, raw) VALUES ($1, $2, $3)
       ON CONFLICT (fonte, evento_id) DO NOTHING RETURNING id`,
      [fonte, eventoId, JSON.stringify(raw)],
    );
    return r.rows[0]?.id ?? null;
  }

  /**
   * Le elaborazioni girano UNA alla volta: ognuna tiene una connessione (lock) e ne usa un'altra per la riserva;
   * in parallelo esaurirebbero il pool e bloccherebbero anche le API. Una alla volta basta: sono eventi leggeri.
   */
  let coda: Promise<unknown> = Promise.resolve();
  function elabora(id: string, giro?: Giro): Promise<Esito | 'occupato'> {
    const p = coda.then(() => elaboraOra(id, giro));
    coda = p.catch(() => undefined);
    return p;
  }

  async function elaboraOra(id: string, giro?: Giro): Promise<Esito | 'occupato'> {
    if (bloccato()) return 'riprova'; // modalità bloccata: nessuna riserva, l'evento resta in coda
    const c = await pool.connect();
    try {
      const lock = await c.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1, $2::int) AS ok', [LOCK_EVENTI, id]);
      if (!lock.rows[0]?.ok) return 'occupato';
      try {
        const r = await c.query<{ fonte: string; evento_id: string; raw: unknown; elaborato: boolean }>(
          'SELECT fonte, evento_id, raw, elaborato FROM eventi_ricevuti WHERE id = $1',
          [id],
        );
        const ev = r.rows[0];
        if (!ev) return 'fatto';
        if (ev.elaborato) {
          await c.query(SEGNA_ELABORATO, [id]); // già elaborato: se per qualche motivo ha ancora il contenuto, lo si svuota
          return 'fatto';
        }
        const fn = elaboratori[ev.fonte];
        if (!fn) {
          // Non è un esito definitivo: se l'elaboratore si attiva dopo, l'evento va ancora elaborato. Resta in coda col contenuto;
          // lo svuota riprendi() quando esce dalla finestra di ripresa (#85).
          notif.anomalia('fonte_senza_elaboratore', { fonte: ev.fonte, evento: ev.evento_id });
          return 'riprova';
        }
        let esito: Esito;
        try {
          esito = await fn(ev.raw, giro);
        } catch (e) {
          if (e instanceof Rifiuto) notif.anomalia(e.codice, { fonte: ev.fonte, evento: ev.evento_id, ...e.dettagli });
          else log.error({ fonte: ev.fonte, evento: ev.evento_id, err: (e as Error).message }, 'elaborazione evento fallita');
          return 'riprova';
        }
        if (esito === 'fatto') await c.query(SEGNA_ELABORATO, [id]);
        return esito;
      } finally {
        await c.query('SELECT pg_advisory_unlock($1, $2::int)', [LOCK_EVENTI, id]);
      }
    } finally {
      c.release();
    }
  }

  /** Riprende gli eventi non elaborati (risposta 2xx già data, elaborazione fallita o interrotta). */
  async function riprendi(limite = 100): Promise<number> {
    // Rete di sicurezza (#85): svuota il contenuto degli eventi già elaborati e di quelli usciti dalla finestra di ripresa.
    await pool.query(
      `UPDATE eventi_ricevuti SET raw = '{}'::jsonb WHERE raw <> '{}'::jsonb AND (elaborato OR ricevuto_il <= now() - make_interval(days => $1))`,
      [GIORNI_FINESTRA_EVENTI],
    );
    const r = await pool.query<{ id: string }>(
      `SELECT id FROM eventi_ricevuti WHERE NOT elaborato AND ricevuto_il > now() - make_interval(days => $2) ORDER BY id LIMIT $1`,
      [limite, GIORNI_FINESTRA_EVENTI],
    );
    let fatti = 0;
    const giro: Giro = new Map();
    for (const { id } of r.rows) if ((await elabora(id, giro)) === 'fatto') fatti++;
    return fatti;
  }

  return { registra, elabora, riprendi };
}

export type Eventi = ReturnType<typeof creaEventi>;

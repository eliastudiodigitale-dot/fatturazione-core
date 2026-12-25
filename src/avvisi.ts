// Archivio degli avvisi del servizio (migrazione 008, #101, #102): scrittura con deduplica persistente, lettura per il portale, pulizia.
// Nel DB solo codici, testi già ripuliti (nessuna email, nessun nome, #59) e identificativi tecnici. Se la 008 non è applicata (42P01) il chiamante ripiega sui log.
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { inTransazione, type Interrogabile } from './db.js';
import { GRAVITA, soluzioneDi, titoloDi, type Gravita } from './avvisi-catalogo.js';
import { Condizioni, limiteOffset, DA_VERIFICARE, etichetteIgnote, senzaEtichette } from './sql.js';

/** Retention: gli avvisi con `ultimo_il` oltre questi giorni si cancellano (il trigger della 008 non ne ammette altri). */
export const GIORNI_CONSERVAZIONE = 90;

/** Impronta di un avviso: stesso codice e stessi dettagli = stesso avviso (hash esadecimale, non reversibile). Si calcola sui dettagli GIÀ ripuliti (dettagliAnonimi), mai sui grezzi. */
export function improntaAvviso(codice: string, dettagli: Record<string, unknown>): string {
  const ordinati = Object.keys(dettagli).sort().map((k) => [k, dettagli[k]]);
  return createHash('sha256').update(`${codice}\n${JSON.stringify(ordinati)}`).digest('hex');
}

/** True se l'errore è "tabella inesistente": la migrazione 008 non è stata applicata. */
export const migrazione008Mancante = (e: unknown): boolean => (e as { code?: string })?.code === '42P01';

export interface NuovoAvviso {
  gravita: Gravita;
  codice: string;
  testo: string;
  /** Id dello spazio ClickUp, se l'avviso riguarda un'attività; altrimenti null. */
  business: string | null;
  impronta: string;
}

/** Dove il notificatore salva gli avvisi. `nuovo` = true se è una riga nuova (false = ripetizione di un avviso già visto entro la finestra). */
export interface ArchivioAvvisi {
  registra(v: NuovoAvviso, finestraMs: number): Promise<{ nuovo: boolean }>;
  /** Un avviso che non si ripete finché la sua riga esiste, di qualunque età (promemoria di Fatturazione, #203). */
  registraUnaVolta?(v: NuovoAvviso): Promise<{ nuovo: boolean }>;
}

/** Una riga ancora attuale si rinfresca oltre questi giorni, così la pulizia (90) non la cancella finché la condizione dura. */
const GIORNI_RINFRESCO = 30;

const RE_BUSINESS = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Attività dell'avviso, se i dettagli ne indicano una valida (id dello spazio, #73). */
export function businessDi(dettagli: Record<string, unknown>): string | null {
  for (const k of ['business', 'attivita']) {
    const v = dettagli[k];
    if (typeof v === 'string' && RE_BUSINESS.test(v)) return v;
  }
  return null;
}

/**
 * Un solo comando SQL: se esiste un avviso con la stessa impronta più recente della finestra aumenta ripetizioni e ultimo_il, altrimenti inserisce la riga.
 * Il tempo lo decide il DB (now()): la deduplica vale anche dopo un riavvio del servizio. Un avviso già segnato letto resta letto.
 */
export function creaArchivioAvvisi(db: pg.Pool): ArchivioAvvisi {
  return {
    async registraUnaVolta(v) {
      return inTransazione(db, async (c) => {
        // Il lock sull'impronta serializza due giri concorrenti (anche di due pod): la riga è una sola.
        await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [v.impronta]);
        if ((await c.query('SELECT 1 FROM avvisi WHERE impronta = $1 LIMIT 1', [v.impronta])).rows.length) {
          await c.query('UPDATE avvisi SET ultimo_il = now() WHERE impronta = $1 AND ultimo_il < now() - make_interval(days => $2::int)', [v.impronta, GIORNI_RINFRESCO]);
          return { nuovo: false };
        }
        await c.query('INSERT INTO avvisi (gravita, codice, testo, business, impronta) VALUES ($1, $2, $3, $4, $5)', [v.gravita, v.codice, v.testo, v.business, v.impronta]);
        return { nuovo: true };
      });
    },
    async registra(v, finestraMs) {
      const r = await db.query<{ nuovi: number }>(
        `WITH esistente AS (
           SELECT id FROM avvisi WHERE impronta = $1 AND ultimo_il > now() - make_interval(secs => $2::double precision) ORDER BY ultimo_il DESC, id DESC LIMIT 1
         ), aggiornato AS (
           UPDATE avvisi a SET ultimo_il = now(), ripetizioni = a.ripetizioni + 1 FROM esistente e WHERE a.id = e.id RETURNING a.id
         ), inserito AS (
           INSERT INTO avvisi (gravita, codice, testo, business, impronta)
           SELECT $3, $4, $5, $6, $1 WHERE NOT EXISTS (SELECT 1 FROM esistente) RETURNING id
         )
         SELECT (SELECT count(*) FROM inserito)::int AS nuovi, (SELECT count(*) FROM aggiornato)::int AS agg`,
        [v.impronta, Math.max(0, finestraMs) / 1000, v.gravita, v.codice, v.testo, v.business],
      );
      return { nuovo: (r.rows[0]?.nuovi ?? 0) > 0 };
    },
  };
}

// ------------------------------------------------------------------ lettura per il portale

export type StatoLetto = 'letti' | 'non_letti' | 'tutti';
export interface FiltroAvvisi {
  gravita?: Gravita[];
  stato?: StatoLetto;
  limite?: number;
  offset?: number;
}

interface RigaDb {
  id: string;
  creato_il: Date;
  ultimo_il: Date;
  gravita: Gravita;
  codice: string;
  testo: string;
  business: string | null;
  ripetizioni: number;
  letto_il: Date | null;
  letto_da: string | null;
}

/** Un avviso come lo vede il portale: la gravità e il titolo vengono dal catalogo, la soluzione anche (compilata dal testo, se serve). */
export function avvisoPerPortale(r: RigaDb) {
  return {
    id: Number(r.id),
    creato_il: r.creato_il,
    ultimo_il: r.ultimo_il,
    gravita: r.gravita,
    codice: r.codice,
    titolo: titoloDi(r.codice, r.testo),
    testo: r.testo,
    business: r.business,
    ripetizioni: r.ripetizioni,
    letto: r.letto_il !== null,
    letto_il: r.letto_il,
    letto_da: r.letto_da,
    soluzione: soluzioneDi(r.codice, r.testo) ?? null,
  };
}

export async function elencoAvvisi(db: Interrogabile, f: FiltroAvvisi) {
  const c = new Condizioni();
  if (f.gravita?.length) c.aggiungi('gravita = ANY(?::text[])', f.gravita.filter((g) => GRAVITA.includes(g)));
  if (f.stato === 'non_letti') c.fissa('letto_il IS NULL');
  else if (f.stato === 'letti') c.fissa('letto_il IS NOT NULL');
  const dove = c.where;
  const { limite, offset } = limiteOffset(f.limite, f.offset, 200);
  const paramsFiltri = [...c.params];
  const [tot, righe, massimo] = await Promise.all([
    db.query<{ n: number }>(`SELECT count(*)::int AS n FROM avvisi ${dove}`, paramsFiltri),
    db.query<RigaDb>(
      `SELECT id, creato_il, ultimo_il, gravita, codice, testo,
              CASE WHEN avvisi.business IS NULL OR EXISTS (SELECT 1 FROM business bz WHERE bz.id = avvisi.business) THEN avvisi.business ELSE '${DA_VERIFICARE}' END AS business,
              ripetizioni, letto_il, letto_da
         FROM avvisi ${dove} ORDER BY ultimo_il DESC, id DESC LIMIT ${c.parametro(limite)} OFFSET ${c.parametro(offset)}`,
      c.params,
    ),
    db.query<{ m: string }>(`SELECT COALESCE(max(id), 0)::text AS m FROM avvisi`),
  ]);
  // id_massimo: l'id più alto esistente (senza filtri) quando la lista è stata letta; la pagina lo rimanda a "segna tutti" per non toccare gli avvisi arrivati dopo.
  return { totale: tot.rows[0]!.n, limite, offset, id_massimo: Number(massimo.rows[0]!.m), voci: senzaEtichette(righe.rows.map(avvisoPerPortale), await etichetteIgnote(db)) };
}

/** Quanti avvisi non letti ci sono, e quanti tra questi sono critici (campanella del portale). */
export async function conteggioAvvisi(db: Interrogabile): Promise<{ non_letti: number; critici: number }> {
  const r = await db.query<{ non_letti: number; critici: number }>(
    `SELECT count(*)::int AS non_letti, count(*) FILTER (WHERE gravita = 'critico')::int AS critici FROM avvisi WHERE letto_il IS NULL`,
  );
  return r.rows[0] ?? { non_letti: 0, critici: 0 };
}

/** Segna letto un avviso. `null` = non esiste; altrimenti quanti ne ha cambiati (0 se era già letto). */
export async function segnaLetto(db: Interrogabile, id: number, sub: string): Promise<number | null> {
  const r = await db.query(`UPDATE avvisi SET letto_il = now(), letto_da = $2 WHERE id = $1 AND letto_il IS NULL`, [id, sub]);
  if ((r.rowCount ?? 0) > 0) return r.rowCount ?? 0;
  const c = await db.query(`SELECT 1 FROM avvisi WHERE id = $1`, [id]);
  return c.rowCount ? 0 : null;
}

/**
 * Segna letti i non letti. Restituisce quanti. Con `finoAId` (l'id massimo che la lista mostrata conosceva, `id_massimo` dell'elenco) segna solo gli avvisi fino a quello:
 * un avviso arrivato dopo che la pagina è stata caricata non viene segnato letto senza che nessuno l'abbia visto.
 */
export async function segnaTuttiLetti(db: Interrogabile, sub: string, finoAId?: number): Promise<number> {
  const r =
    finoAId === undefined
      ? await db.query(`UPDATE avvisi SET letto_il = now(), letto_da = $1 WHERE letto_il IS NULL`, [sub])
      : await db.query(`UPDATE avvisi SET letto_il = now(), letto_da = $1 WHERE letto_il IS NULL AND id <= $2`, [sub, finoAId]);
  return r.rowCount ?? 0;
}

/** Pulizia oraria: cancella gli avvisi oltre 90 giorni (il trigger della 008 non ammette altre cancellazioni). Restituisce quanti. Con la 008 mancante dà 0. */
export async function pulisciAvvisi(db: Interrogabile): Promise<number> {
  try {
    const r = await db.query(`DELETE FROM avvisi WHERE ultimo_il < now() - make_interval(days => $1::int)`, [GIORNI_CONSERVAZIONE]);
    return r.rowCount ?? 0;
  } catch (e) {
    if (migrazione008Mancante(e)) return 0;
    throw e;
  }
}

/** Lavoro orario della pulizia (si registra con `ogni` di creaPianificatore, src/ciclo-vita.ts): cancella gli avvisi oltre 90 giorni e lo scrive nel log. */
export function pianificaPulizia(ogni: (sec: number, nome: string, fn: () => Promise<unknown>) => void, db: Interrogabile, log: { info: (o: object, m: string) => void }): void {
  ogni(3600, 'pulizia avvisi', async () => {
    const n = await pulisciAvvisi(db);
    if (n > 0) log.info({ evento: 'pulizia_avvisi', cancellati: n }, 'avvisi vecchi cancellati');
  });
}

import type pg from 'pg';
import type { Tipo } from './config.js';
import { centesimi } from './busta.js';
import { ErroreCrm } from './crm-ops.js';
import { inTransazione, type Interrogabile } from './db.js';
import { transizioneValida, type Stato } from './stati.js';

export interface Documento {
  id: string;
  ref: string;
  anno: number;
  tipo: Tipo;
  numero: number;
  data_riserva: Date;
  stato: Stato;
  fonte: string;
  /** Id dello spazio ClickUp dell'attività (#66, #73); i documenti storici con altre etichette restano come sono (migrazione 007). */
  business: string | null;
  payload: Payload;
  /** Totale in euro, colonna numeric(12,2): pg lo restituisce come stringa (es. "120.00"). Lo scrive riserva_numero (migrazione 007). */
  totale: string;
  clickup_task_id: string | null;
  note_annullo: string | null;
  /** Presente solo se la fattura è pagata (migrazione 006). */
  data_pagamento?: Date | string | null;
}

/**
 * Payload salvato nel DB (S2, #59, #74): nessun dato di persone o aziende, né righe, note o nome del progetto. Solo id tecnici in `dati_fonte`
 * (task del progetto, lista, campo relazione, id esterni Stripe e GoCardless), rata, versione e l'impronta del contenuto della busta.
 * I documenti emessi prima di S2 hanno ancora cliente, righe, note e rif_proforma nel payload: non si leggono più (restano finché non li toglie lo
 * script di pulizia, #63.6); si guardano solo per riconoscere un ritentativo con gli stessi dati (src/busta.ts, contenutoCoincide).
 */
export interface Payload {
  /** HMAC del contenuto della busta (src/busta.ts, improntaBusta). */
  impronta?: string;
  rata?: string;
  versione?: number;
  dati_fonte?: Record<string, unknown>;
}

export const CAMPI_LEGGERI = 'ref, anno, tipo, numero, data_riserva, stato, fonte, (SELECT bz.id FROM business bz WHERE bz.id = documenti.business) AS business, clickup_task_id';

export function vistaLeggera(d: Pick<Documento, 'ref' | 'numero' | 'anno' | 'tipo' | 'stato' | 'data_riserva'>) {
  return { ref: d.ref, numero: d.numero, anno: d.anno, tipo: d.tipo, stato: d.stato, data_riserva: d.data_riserva };
}

/**
 * I documenti presi da ClickUp (fonte `storico`, #189): dal portale si possono modificare, segnare pagati o inviati allo SDI annullare, ricevere la nota di credito e la copia di cortesia (#207); conversione,
 * email, copia, nota di credito, API esterna e scanner no. Da chiamare dopo il controllo di visibilità.
 */
export function rifiutaStorico(d: Pick<Documento, 'fonte'>): void {
  if (d.fonte === 'storico') throw new ErroreCrm(409, 'documento preso da ClickUp: questa azione non è disponibile', { codice: 'documento_storico' });
}

/** Ref della fattura nata dalla conversione di una proforma dal portale (#31): dipende solo dall'id della proforma, quindi non ne nascono due. ':' non è ammesso negli id scelti dal client. */
export const refConversione = (idProforma: string) => `dashboard|conv:${idProforma}|fattura`;

/**
 * Ref della nota di credito di una fattura (#115, #124, #132): dipende solo dall'id della fattura, quindi non ne nascono due e il legame non sta nel DB (#74).
 * Una ref già usata dà 409 `nota_gia_emessa`. ':' non è ammesso negli id scelti dal client: nessuna collisione con le ref del portale.
 */
export const refNotaCredito = (idFattura: string | number) => `dashboard|nc:${idFattura}|nota_credito`;

/** Il totale non si può calcolare dalle righe: non si emette (fail closed, #4). */
export class ErroreTotale extends Error {}

/**
 * Totale del documento in euro con due decimali ("120.00"): somma degli importi delle righe in centesimi interi, senza errori di virgola mobile.
 * Lancia ErroreTotale se le righe non sono un elenco o se un importo non è un numero in euro e centesimi.
 */
export function totaleRighe(righe: unknown): string {
  if (!Array.isArray(righe)) throw new ErroreTotale('righe del documento mancanti: totale non calcolabile');
  let cent = 0;
  for (const r of righe) {
    const importo = (r as { importo?: unknown } | null)?.importo;
    const c = typeof importo === 'number' ? centesimi(importo) : undefined;
    if (c === undefined) throw new ErroreTotale('importo di una riga non valido: totale non calcolabile');
    cent += c;
  }
  if (!Number.isSafeInteger(cent) || Math.abs(cent) >= 1_000_000_000_000) throw new ErroreTotale('totale fuori dai limiti');
  return (cent / 100).toFixed(2);
}

/**
 * Riserva il numero. Il totale lo calcola questa funzione dalle righe (che non entrano nel payload: nel DB resta solo il totale, #74) e lo passa a
 * riserva_numero (migrazione 007).
 */
export async function riserva(
  pool: Interrogabile,
  p: { ref: string; tipo: Tipo; fonte: string; business: string | null; payload: Payload; righe: { importo: number }[] },
): Promise<Documento> {
  const totale = totaleRighe(p.righe);
  const r = await pool.query<Documento>('SELECT * FROM riserva_numero($1, $2, $3, $4, $5, $6)', [
    p.ref,
    p.tipo,
    p.fonte,
    p.business,
    JSON.stringify(p.payload),
    totale,
  ]);
  const d = r.rows[0];
  if (!d) throw new Error('riserva_numero non ha restituito righe');
  return d;
}

export async function perRef(pool: Interrogabile, ref: string): Promise<Documento | undefined> {
  const r = await pool.query<Documento>('SELECT * FROM documenti WHERE ref = $1', [ref]);
  return r.rows[0];
}

export async function elenco(
  pool: pg.Pool,
  f: { stato?: Stato; da?: string; tipo?: Tipo; anno?: number; limite: number },
) {
  const r = await pool.query(
    `SELECT ${CAMPI_LEGGERI} FROM documenti
     WHERE ($1::text IS NULL OR stato = $1)
       AND ($2::timestamptz IS NULL OR data_riserva >= $2)
       AND ($3::text IS NULL OR tipo = $3)
       AND ($4::int IS NULL OR anno = $4)
     ORDER BY anno, tipo, numero LIMIT $5`,
    [f.stato ?? null, f.da ?? null, f.tipo ?? null, f.anno ?? null, f.limite],
  );
  return r.rows;
}

export class ErroreStato extends Error {
  constructor(
    readonly codice: 404 | 409,
    msg: string,
  ) {
    super(msg);
  }
}

/** Cambio di stato con riga in storico nella stessa transazione. */
export async function cambiaStato(
  pool: pg.Pool,
  ref: string,
  a: Stato,
  extra: { clickupTaskId?: string; noteAnnullo?: string; dettaglio?: Record<string, unknown>; /** Solo l'annullo dal portale: vale anche per i documenti presi da ClickUp. */ storico?: boolean; dopo?: (c: pg.PoolClient, d: Documento) => Promise<void> } = {},
): Promise<Documento> {
  return inTransazione(pool, async (c) => {
    const r = await c.query<Documento>('SELECT * FROM documenti WHERE ref = $1 FOR UPDATE', [ref]);
    const d = r.rows[0];
    if (!d) throw new ErroreStato(404, 'documento non trovato');
    if (!extra.storico) rifiutaStorico(d);
    if (!transizioneValida(d.tipo, d.stato, a)) throw new ErroreStato(409, `transizione non consentita: ${d.stato} -> ${a}`);
    const u = await c.query<Documento>(
      `UPDATE documenti SET stato = $2,
         clickup_task_id = COALESCE($3, clickup_task_id),
         note_annullo = COALESCE($4, note_annullo)
       WHERE id = $1 RETURNING *`,
      [d.id, a, extra.clickupTaskId ?? null, extra.noteAnnullo ?? null],
    );
    await c.query('INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) VALUES ($1, $2, $3, $4)', [
      d.id,
      d.stato,
      a,
      extra.dettaglio ? JSON.stringify(extra.dettaglio) : null,
    ]);
    // Es. riga di audit: nella stessa transazione, così il cambio di stato e il suo registro riescono o falliscono insieme.
    if (extra.dopo) await extra.dopo(c, u.rows[0]!);
    return u.rows[0]!;
  });
}

export async function storico(pool: pg.Pool, ref: string) {
  const r = await pool.query(
    `SELECT s.quando, s.da_stato, s.a_stato, s.dettaglio FROM storico s JOIN documenti d ON d.id = s.documento_id
     WHERE d.ref = $1 ORDER BY s.id`,
    [ref],
  );
  return r.rows;
}

/** Riepilogo per la dashboard: conteggi, ultimi numeri, cose che richiedono attenzione. Nessuna PII. */
export async function riepilogo(pool: pg.Pool, riservatoMaxOre: number) {
  const [conteggi, ultimi, vecchi, sospesi, rec, storici] = await Promise.all([
    pool.query(`SELECT anno, tipo, stato, count(*)::int AS n FROM documenti GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3`),
    pool.query(`SELECT anno, tipo, max(numero)::int AS ultimo FROM documenti GROUP BY 1, 2 ORDER BY 1 DESC, 2`),
    pool.query(`SELECT ref, tipo, anno, numero, data_riserva FROM documenti WHERE stato = 'riservato' AND data_riserva < now() - make_interval(hours => $1) ORDER BY id LIMIT 50`, [riservatoMaxOre]),
    pool.query(`SELECT fonte, count(*)::int AS n FROM eventi_ricevuti WHERE NOT elaborato AND ricevuto_il < now() - interval '15 minutes' GROUP BY 1`),
    // Lo storico importato non è "recente" (#189).
    pool.query(`SELECT ${CAMPI_LEGGERI} FROM documenti WHERE fonte <> 'storico' ORDER BY id DESC LIMIT 20`),
    // Righe prese da ClickUp (#189): solo conteggi.
    pool.query(`SELECT anno, tipo, count(*)::int AS n FROM documenti WHERE fonte = 'storico' GROUP BY 1, 2 ORDER BY 1 DESC, 2`),
  ]);
  return { conteggi: conteggi.rows, ultimi: ultimi.rows, riservati_vecchi: vecchi.rows, eventi_in_sospeso: sospesi.rows, recenti: rec.rows, storico: storici.rows };
}

/** Task ClickUp rigenerata: lo stato non cambia, si aggiorna l'ID e si lascia traccia in storico. */
export async function aggiornaTask(pool: pg.Pool, ref: string, taskId: string, dettaglio: Record<string, unknown>) {
  await inTransazione(pool, async (c) => {
    const r = await c.query<Documento>('SELECT id, stato FROM documenti WHERE ref = $1 FOR UPDATE', [ref]);
    const d = r.rows[0];
    if (!d) throw new ErroreStato(404, 'documento non trovato');
    await c.query('UPDATE documenti SET clickup_task_id = $2 WHERE id = $1', [d.id, taskId]);
    await c.query('INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) VALUES ($1, $2, $2, $3)', [
      d.id,
      d.stato,
      JSON.stringify(dettaglio),
    ]);
  });
}

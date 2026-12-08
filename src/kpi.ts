import type { Interrogabile } from './db.js';
import { NON_PAGATA, SCADUTA } from './pagamenti.js';
import { Condizioni, EMAIL_DOC, PIVA_DOC, TOT_DOC, businessEffettivi, type Ambito } from './sql.js';

// CRM e ticket non sono nel DB (#59, #74): i KPI di ticket e clienti tornano a zero (stessa forma di prima) finché non saranno letti
// da ClickUp (S3, #72). Restano calcolati dal DB solo i KPI dei documenti (fatturato, pagamenti) e i clienti attivi ricavati dalle fatture.

export type Granularita = 'giorno' | 'settimana' | 'mese';
const UNITA: Record<Granularita, string> = { giorno: 'day', settimana: 'week', mese: 'month' };
const MAX_PUNTI = 400;

export interface FiltroKpi {
  business?: string[];
  fonte?: string[];
  /** Inizio del periodo (incluso) e fine (esclusa). */
  da: Date;
  a: Date;
}

export class ErroreKpi extends Error {}

const num = (v: unknown): number => Number(v ?? 0);
const euro = (v: unknown): number => Math.round(Number(v ?? 0) * 100) / 100;

/** Condizioni sui documenti (alias d): solo fatture/proforme dell'ambito. */
function perDocumenti(ambito: Ambito, f: FiltroKpi) {
  const c = new Condizioni();
  const b = businessEffettivi(ambito, f.business);
  if (b !== null) c.aggiungi('d.business = ANY(?)', b);
  c.fissa(`d.stato <> 'annullato'`);
  const da = `${c.parametro(f.da.toISOString())}::timestamptz`;
  const a = `${c.parametro(f.a.toISOString())}::timestamptz`;
  return { c, da, a };
}

export function controllaPeriodo(f: FiltroKpi, gran?: Granularita): void {
  if (!(f.da < f.a)) throw new ErroreKpi('periodo non valido: "da" deve precedere "a"');
  const giorni = (f.a.getTime() - f.da.getTime()) / 86_400_000;
  if (giorni > 3660) throw new ErroreKpi('periodo troppo lungo (massimo 10 anni)');
  if (gran) {
    const punti = gran === 'giorno' ? giorni : gran === 'settimana' ? giorni / 7 : giorni / 30;
    if (punti > MAX_PUNTI) throw new ErroreKpi(`troppi punti per la granularità "${gran}": restringi il periodo o usa una granularità più larga`);
  }
}

/** KPI ticket: sempre a zero finché i ticket non sono su ClickUp (S3, #72). */
export async function kpiTicket(_pool: Interrogabile, _ambito: Ambito, _f: FiltroKpi) {
  return {
    da_prendere: 0,
    in_lavorazione: 0,
    in_attesa_cliente: 0,
    backlog: 0,
    backlog_urgenti: 0,
    eta_media_backlog_ore: null as number | null,
    sla_risposta_scaduti: 0,
    sla_risoluzione_scaduti: 0,
    arrivati: 0,
    risolti: 0,
    prima_risposta_media_ore: null as number | null,
    prima_risposta_mediana_ore: null as number | null,
    risoluzione_media_ore: null as number | null,
    sla_risposta_pct: null as number | null,
    sla_risoluzione_pct: null as number | null,
  };
}

/** KPI per assegnatario: nessun ticket nel DB (#74), elenco vuoto finché non sono su ClickUp (S3, #72). */
export async function kpiAssegnatari(_pool: Interrogabile, _ambito: Ambito, _f: FiltroKpi) {
  return {
    assegnatari: [] as {
      assegnato_a: string | null;
      aperti_ora: number;
      risolti: number;
      arrivati: number;
      prima_risposta_mediana_ore: number | null;
      sla_risposta_valutati: number;
      sla_risposta_rispettati: number;
      sla_risposta_pct: number | null;
    }[],
  };
}

/**
 * KPI clienti. L'anagrafica è in ClickUp (#59, #74): totali, nuovi e con ticket aperti sono a zero finché non si leggono da lì (S3).
 * I clienti attivi negli ultimi 12 mesi si ricavano dalle fatture (partita IVA o email del documento, contate una volta sola) e solo
 * per chi vede gli importi.
 */
export async function kpiClienti(pool: Interrogabile, ambito: Ambito, f: FiltroKpi) {
  let attivi: number | null = null;
  if (ambito.soldi) {
    const c = new Condizioni();
    const b = businessEffettivi(ambito, f.business);
    if (b !== null) c.aggiungi('d.business = ANY(?)', b);
    c.fissa(`d.tipo = 'fattura' AND d.stato <> 'annullato' AND d.data_riserva > now() - interval '12 months'`);
    const r = await pool.query(`SELECT count(DISTINCT COALESCE(${PIVA_DOC}, ${EMAIL_DOC}))::int AS n FROM documenti d ${c.where}`, c.params);
    attivi = num(r.rows[0]?.n);
  }
  return { totali: 0, nuovi: 0, multi_business: 0, attivi_12m: attivi, con_ticket_aperti: 0, aggiornato_il: null as Date | null };
}

/** Fatturato per attività nel periodo. Solo per chi vede gli importi. Gli importi sono la somma delle righe, prima del bollo. */
export async function kpiFatturato(pool: Interrogabile, ambito: Ambito, f: FiltroKpi) {
  if (!ambito.soldi) return null;
  const { c, da, a } = perDocumenti(ambito, f);
  c.fissa(`d.data_riserva >= ${da} AND d.data_riserva < ${a}`);
  const per = await pool.query(
    `SELECT COALESCE(d.business, '(senza attività)') AS business,
            count(*) FILTER (WHERE d.tipo = 'fattura')::int AS fatture,
            COALESCE(sum(${TOT_DOC}) FILTER (WHERE d.tipo = 'fattura'), 0) AS fatturato,
            count(*) FILTER (WHERE d.tipo = 'proforma')::int AS proforme,
            COALESCE(sum(${TOT_DOC}) FILTER (WHERE d.tipo = 'proforma'), 0) AS proforme_importo
       FROM documenti d ${c.where} GROUP BY 1 ORDER BY 3 DESC`,
    c.params,
  );
  const per_business = per.rows.map((x) => ({ business: x.business as string, fatture: num(x.fatture), fatturato: euro(x.fatturato), proforme: num(x.proforme), proforme_importo: euro(x.proforme_importo) }));
  const fatture = per_business.reduce((s, x) => s + x.fatture, 0);
  const fatturato = Math.round(per_business.reduce((s, x) => s + x.fatturato, 0) * 100) / 100;
  // Stato di pagamento delle fatture emesse nel periodo (A-F1): pagate = con data di pagamento; da incassare = non pagate (comprese le scadute); scadute = non pagate con scadenza passata.
  const pag = await pool.query(
    `SELECT count(*) FILTER (WHERE d.tipo = 'fattura' AND d.data_pagamento IS NOT NULL)::int AS pagate_n,
            COALESCE(sum(${TOT_DOC}) FILTER (WHERE d.tipo = 'fattura' AND d.data_pagamento IS NOT NULL), 0) AS pagate_importo,
            count(*) FILTER (WHERE ${NON_PAGATA})::int AS da_incassare_n,
            COALESCE(sum(${TOT_DOC}) FILTER (WHERE ${NON_PAGATA}), 0) AS da_incassare_importo,
            count(*) FILTER (WHERE ${SCADUTA})::int AS scadute_n,
            COALESCE(sum(${TOT_DOC}) FILTER (WHERE ${SCADUTA}), 0) AS scadute_importo
       FROM documenti d ${c.where}`,
    c.params,
  );
  const x = pag.rows[0] ?? {};
  const pagamenti = {
    pagate: { n: num(x.pagate_n), importo: euro(x.pagate_importo) },
    da_incassare: { n: num(x.da_incassare_n), importo: euro(x.da_incassare_importo) },
    scadute: { n: num(x.scadute_n), importo: euro(x.scadute_importo) },
  };
  const top = new Condizioni();
  const b = businessEffettivi(ambito, f.business);
  if (b !== null) top.aggiungi('d.business = ANY(?)', b);
  top.fissa(`d.tipo = 'fattura' AND d.stato <> 'annullato'`);
  top.fissa(`d.data_riserva >= ${top.parametro(f.da.toISOString())}::timestamptz AND d.data_riserva < ${top.parametro(f.a.toISOString())}::timestamptz`);
  const t = await pool.query(
    `SELECT COALESCE(${PIVA_DOC}, ${EMAIL_DOC}, d.ref) AS chiave,
            max(COALESCE(d.payload->'cliente'->>'ragione_sociale', d.payload->'cliente'->>'nome', d.payload->'cliente'->>'email')) AS nome,
            count(*)::int AS fatture, sum(${TOT_DOC}) AS fatturato
       FROM documenti d ${top.where} GROUP BY 1 ORDER BY 4 DESC LIMIT 10`,
    top.params,
  );
  return {
    fatture,
    fatturato,
    media_fattura: fatture ? Math.round((fatturato / fatture) * 100) / 100 : null,
    per_business,
    pagamenti,
    top_clienti: t.rows.map((x) => ({ nome: x.nome as string, fatture: num(x.fatture), fatturato: euro(x.fatturato) })),
  };
}

/** Distribuzioni dei ticket (fonte, priorità, categoria, assegnatario, stato): vuote finché i ticket non sono su ClickUp (S3, #72). */
export async function distribuzioni(_pool: Interrogabile, _ambito: Ambito, _f: FiltroKpi) {
  const out: Record<string, { voce: string; n: number }[]> = {};
  for (const nome of ['per_fonte', 'per_priorita', 'per_categoria', 'per_assegnato', 'per_stato']) out[nome] = [];
  return out;
}

/** Confronto fra attività: una riga per attività con il fatturato (se visibile); ticket e clienti a zero finché non sono su ClickUp (S3, #72). */
export async function perBusiness(pool: Interrogabile, ambito: Ambito, f: FiltroKpi) {
  const fat = await kpiFatturato(pool, ambito, f);
  const mappa = new Map<string, Record<string, unknown>>();
  const riga = (nome: string) => {
    if (!mappa.has(nome)) mappa.set(nome, { business: nome, backlog: 0, sla_scaduti: 0, arrivati: 0, risolti: 0, prima_risposta_media_ore: null, clienti: 0, fatture: ambito.soldi ? 0 : null, fatturato: ambito.soldi ? 0 : null });
    return mappa.get(nome)!;
  };
  for (const b of ambito.business ?? []) riga(b); // le attività dell'ambito compaiono anche senza documenti
  for (const x of fat?.per_business ?? []) Object.assign(riga(x.business), { fatture: x.fatture, fatturato: x.fatturato });
  return [...mappa.values()].sort((p, q) => String(p.business).localeCompare(String(q.business)));
}

/** Serie nel tempo (giorno, settimana o mese): fatturato; ticket e nuovi clienti a zero finché non sono su ClickUp (S3, #72). Date nel fuso Europe/Rome. */
export async function serie(pool: Interrogabile, ambito: Ambito, f: FiltroKpi, gran: Granularita) {
  controllaPeriodo(f, gran);
  const u = UNITA[gran];
  const periodi = await pool.query<{ p: string }>(
    `SELECT to_char(g, 'YYYY-MM-DD') AS p FROM generate_series(date_trunc('${u}', $1::timestamptz AT TIME ZONE 'Europe/Rome'), $2::timestamptz AT TIME ZONE 'Europe/Rome', '1 ${u}'::interval) g ORDER BY 1`,
    [f.da.toISOString(), f.a.toISOString()],
  );
  const punti = new Map<string, { periodo: string; ticket_arrivati: number; ticket_risolti: number; nuovi_clienti: number; fatturato: number | null }>();
  for (const x of periodi.rows) punti.set(x.p, { periodo: x.p, ticket_arrivati: 0, ticket_risolti: 0, nuovi_clienti: 0, fatturato: ambito.soldi ? 0 : null });

  const raggruppa = (col: string) => `to_char(date_trunc('${u}', ${col} AT TIME ZONE 'Europe/Rome'), 'YYYY-MM-DD')`;
  if (ambito.soldi) {
    const d = perDocumenti(ambito, f);
    d.c.fissa(`d.tipo = 'fattura' AND d.data_riserva >= ${d.da} AND d.data_riserva < ${d.a}`);
    const fat = await pool.query(`SELECT ${raggruppa('d.data_riserva')} AS p, sum(${TOT_DOC}) AS n FROM documenti d ${d.c.where} GROUP BY 1`, d.c.params);
    for (const x of fat.rows) if (punti.has(x.p)) punti.get(x.p)!.fatturato = euro(x.n);
  }
  return [...punti.values()];
}

/** Tutto ciò che serve alla pagina iniziale della dashboard in una sola chiamata. */
export async function panoramica(pool: Interrogabile, ambito: Ambito, f: FiltroKpi, gran: Granularita) {
  controllaPeriodo(f, gran);
  const [ticket, clienti, fatturato, dist, business, andamento, sync] = await Promise.all([
    kpiTicket(pool, ambito, f),
    kpiClienti(pool, ambito, f),
    kpiFatturato(pool, ambito, f),
    distribuzioni(pool, ambito, f),
    perBusiness(pool, ambito, f),
    serie(pool, ambito, f, gran),
    statoSync(pool),
  ]);
  return { periodo: { da: f.da.toISOString(), a: f.a.toISOString(), granularita: gran }, ticket, clienti, fatturato, distribuzioni: dist, per_business: business, serie: andamento, sync };
}

/** Stato delle sincronizzazioni con ClickUp: non ce ne sono più (nessuna copia nel DB, #59), l'elenco è vuoto. */
export async function statoSync(_pool?: Interrogabile): Promise<{ nome: string; ultimo_inizio: Date | null; ultimo_ok: Date | null; ultimo_errore: string | null; dettaglio: unknown }[]> {
  return [];
}

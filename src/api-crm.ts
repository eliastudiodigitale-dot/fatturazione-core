// API di lettura comuni a token e portale (/v1 e /dashboard/api): KPI, filtri e, per ora vuoti, elenchi di ticket e clienti.
// CRM e ticket NON sono nel DB (#59, #74): le liste dei ticket tornano vuote e le scritture rispondono 501 `non_disponibile` finché non saranno
// ricostruite su ClickUp (S3, #72). I clienti (S3-B, #89) si leggono da ClickUp, solo nel portale e in sola lettura; sulle rotte a token restano vuoti.
import { businessAttivi } from './business.js';
import type { FastifyInstance, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type { Interrogabile } from './db.js';
import { nonDisponibile } from './crm-ops.js';
import type { ClientiCrm } from './clienti-crm.js';
import { ErroreKpi, controllaPeriodo, distribuzioni, kpiClienti, kpiFatturato, kpiTicket, panoramica, perBusiness, serie, type FiltroKpi, type Granularita } from './kpi.js';
import { AMBITO_TOTALE, type Ambito } from './sql.js';
import { PRIORITA, STATI_TICKET, type Priorita, type StatoTicket } from './ticket.js';
import type { FiltroTicket, ServizioTicket } from './ticket-clickup.js';
import type { ClickUpApi } from './clickup.js';
import { nomiVisibiliAttivita } from './business-clickup.js';

/** Errore di una richiesta con parametri sbagliati: diventa un 400 con il messaggio. */
export class ErroreRichiesta extends Error {}

type Query = Record<string, string | undefined>;

// ------------------------------------------------------------------ parametri

const lista = (s?: string): string[] | undefined => {
  const v = s?.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20);
  return v?.length ? v : undefined;
};
const intero = (s: string | undefined, nome: string, min: number, max: number): number | undefined => {
  if (s === undefined || s === '') return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min || n > max) throw new ErroreRichiesta(`${nome} non valido`);
  return n;
};
/** Mezzanotte di Roma del giorno indicato (AAAA-MM-GG), come istante. */
export function mezzanotteRoma(giorno: string): Date {
  const [y, m, d] = giorno.split('-').map(Number) as [number, number, number];
  const utc = Date.UTC(y, m - 1, d);
  const ora = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }).format(new Date(utc)));
  return new Date(utc - ora * 3600_000);
}
const SOLO_DATA = /^\d{4}-\d{2}-\d{2}$/;
const ISO_COMPLETA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/;
function dataParam(s: string | undefined, nome: string, fineGiorno = false): Date | undefined {
  if (s === undefined || s === '') return undefined;
  if (SOLO_DATA.test(s)) {
    const d = mezzanotteRoma(s);
    // Date.UTC "riavvolge" i giorni che non esistono (2026-13-45): si accetta solo la data che torna uguale.
    const [y, m, g] = s.split('-').map(Number) as [number, number, number];
    const reale = new Date(Date.UTC(y, m - 1, g));
    if (Number.isNaN(d.getTime()) || reale.getUTCMonth() !== m - 1 || reale.getUTCDate() !== g) throw new ErroreRichiesta(`${nome} non valida`);
    // "a" con la sola data è inclusiva: arriva alla mezzanotte seguente.
    return fineGiorno ? mezzanotteRoma(new Date(d.getTime() + 36 * 3600_000).toISOString().slice(0, 10)) : d;
  }
  // Solo ISO 8601 (il parser di Date accetta anche testo qualsiasi con dei numeri dentro).
  if (!ISO_COMPLETA.test(s)) throw new ErroreRichiesta(`${nome} non valida (AAAA-MM-GG o data e ora ISO 8601)`);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new ErroreRichiesta(`${nome} non valida`);
  return d;
}

export function periodo(q: Query, ora = new Date()): { da: Date; a: Date } {
  const giorni = intero(q.giorni, 'giorni', 1, 3660);
  const a = dataParam(q.a, 'a', true) ?? ora;
  const da = dataParam(q.da, 'da') ?? new Date(a.getTime() - (giorni ?? 30) * 86_400_000);
  return { da, a };
}

function filtroKpi(q: Query): FiltroKpi {
  return { business: lista(q.business), fonte: lista(q.fonte), ...periodo(q) };
}
function granularita(q: Query): Granularita {
  const g = q.granularita ?? 'giorno';
  if (g !== 'giorno' && g !== 'settimana' && g !== 'mese') throw new ErroreRichiesta('granularita non valida (giorno, settimana, mese)');
  return g;
}
const schemaQuery = (nomi: string[]) => ({
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(nomi.map((n) => [n, { type: 'string', maxLength: 200 }])),
});
const QUERY_CLIENTI = schemaQuery(['q', 'business', 'limite', 'offset']);
const QUERY_KPI = schemaQuery(['business', 'fonte', 'da', 'a', 'giorni', 'granularita']);
const QUERY_TICKET = schemaQuery(['q', 'business', 'stato', 'priorita', 'fonte', 'piano', 'cliente', 'assegnato', 'non_assegnati', 'scaduti', 'a_rischio', 'ordine', 'limite', 'offset']);

const vero = (s: string | undefined, nome: string): boolean => {
  if (s === undefined || s === '' || s === 'false' || s === '0') return false;
  if (s === 'true' || s === '1') return true;
  throw new ErroreRichiesta(`${nome} non valido`);
};

/** Filtri dell'elenco ticket dai parametri della richiesta (valori sconosciuti: 400). `chi` serve a "assegnati a me". */
export function filtroTicket(q: Query, chi: string): FiltroTicket {
  const stati = lista(q.stato);
  for (const x of stati ?? []) if (!(STATI_TICKET as readonly string[]).includes(x)) throw new ErroreRichiesta(`stato non valido: ${x}`);
  const priorita = lista(q.priorita);
  for (const x of priorita ?? []) if (!(PRIORITA as readonly string[]).includes(x)) throw new ErroreRichiesta(`priorita non valida: ${x}`);
  const ordine = q.ordine;
  if (ordine && !['scadenza', 'recenti', 'vecchi', 'priorita'].includes(ordine)) throw new ErroreRichiesta('ordine non valido');
  return {
    chi,
    q: q.q?.trim() || undefined,
    business: lista(q.business),
    stati: stati as StatoTicket[] | undefined,
    priorita: priorita as Priorita[] | undefined,
    piano: q.piano || undefined,
    cliente: q.cliente || undefined,
    assegnato: q.assegnato || undefined,
    nonAssegnati: vero(q.non_assegnati, 'non_assegnati'),
    scaduti: vero(q.scaduti, 'scaduti'),
    aRischio: vero(q.a_rischio, 'a_rischio'),
    ordine: ordine as FiltroTicket['ordine'],
    limite: intero(q.limite, 'limite', 1, 200),
    offset: intero(q.offset, 'offset', 0, 1_000_000),
  };
}

// ------------------------------------------------------------------ opzioni dei filtri

/** Valori per riempire i menu dei filtri (solo attività dell'ambito). Le attività sono quelle attive della tabella `business` (#187), mai le etichette dei documenti. */
export async function opzioniFiltri(pool: Interrogabile, ambito: Ambito, clickup?: Pick<ClickUpApi, 'nomeSpazio'>) {
  const b = ambito.business;
  const business = (await businessAttivi(pool)).filter((x) => b === null || b.includes(x));
  // Le etichette dei documenti servono solo per i nomi (un documento di un'attività archiviata resta visibile in "Tutte").
  const etichette = await pool.query(`SELECT DISTINCT business AS v FROM documenti WHERE business IS NOT NULL AND ($1::text[] IS NULL OR business = ANY($1::text[]))`, [b]);
  const colori = await coloriBusiness(pool, b);
  // Nomi visibili delle attività (id dello spazio -> nome letto da ClickUp, #73, #159): ripiego all'id, mai un errore. Archiviate comprese (hanno un colore).
  const nomi_business = await nomiVisibiliAttivita(clickup, [...business, ...Object.keys(colori), ...etichette.rows.map((x: { v: string }) => x.v)]);
  return { business, fonti: [], assegnati: [], categorie: [], stati_cliente: [], stati_ticket: STATI_TICKET, priorita: PRIORITA, colori_business: colori, nomi_business };
}

/** Colore scelto in Impostazioni > Business, per le attività dell'ambito (archiviate comprese); solo i colori impostati. Senza tabella (006 non applicata): mappa vuota. */
async function coloriBusiness(pool: Interrogabile, b: string[] | null): Promise<Record<string, string>> {
  try {
    const r = await pool.query<{ id: string; colore: string }>(
      `SELECT id, colore FROM business WHERE colore IS NOT NULL AND ($1::text[] IS NULL OR id = ANY($1::text[])) ORDER BY id`,
      [b],
    );
    return Object.fromEntries(r.rows.map((x) => [x.id, x.colore]));
  } catch (e) {
    if ((e as { code?: string }).code === '42P01') return {};
    throw e;
  }
}

// ------------------------------------------------------------------ letture (condivise tra API a token e dashboard)

/** Rotte di sola lettura: stesse risposte per i token (ambito totale) e per la dashboard (ambito della sessione). */
export function registraLetture(
  app: FastifyInstance,
  d: { pool: Interrogabile; /** Ticket letti da ClickUp (solo il portale, come i clienti). */ ticket?: ServizioTicket; /** Identità di chi chiede (email o nome utente), per "assegnati a me". */ identitaDi?: (req: FastifyRequest) => string; /** Clienti letti da ClickUp (solo il portale; le rotte a token non lo ricevono: n8n non tratta dati dei clienti, #62). */ clienti?: ClientiCrm; /** Strato ClickUp del portale, solo per i nomi delle attività in /filtri (ripiego sugli id se manca o non risponde). */ clickup?: Pick<ClickUpApi, 'nomeSpazio'> },
  prefisso: string,
  preHandler: preHandlerAsyncHookHandler[],
  ambitoDi: (req: FastifyRequest) => Ambito,
) {
  const { pool, clienti, ticket } = d;
  const opz = { preHandler };

  // Ticket non sono nel DB (#59, #74): elenco vuoto, dettaglio 501 `non_disponibile` finché non saranno su ClickUp (S3, #72).
  // Con il servizio dei ticket (solo il portale) si leggono da ClickUp, nell'ambito della sessione (S3-E, #126).
  app.get<{ Querystring: Query }>(`${prefisso}/ticket`, { ...opz, schema: { querystring: QUERY_TICKET } }, async (req) => {
    if (!ticket?.attivo) return { totale: 0, ticket: [] };
    const r = await ticket.elenco(ambitoDi(req), filtroTicket(req.query, d.identitaDi?.(req) ?? ''));
    return r;
  });
  app.get<{ Params: { ref: string } }>(`${prefisso}/ticket/:ref`, opz, async (req) => {
    if (!ticket) throw nonDisponibile();
    return ticket.dettaglio(ambitoDi(req), req.params.ref);
  });
  // Clienti (S3-B): dalla lista CLIENTI di ClickUp, con l'ambito della sessione. Senza `clienti` o con il CRM spento: elenco vuoto e dettaglio 501 come prima.
  app.get<{ Querystring: Query }>(`${prefisso}/clienti`, { ...opz, schema: { querystring: QUERY_CLIENTI } }, async (req) => {
    if (!clienti) return { totale: 0, clienti: [] };
    const q = req.query.q?.trim();
    return clienti.elenco(ambitoDi(req), { q: q || undefined, business: lista(req.query.business), limite: intero(req.query.limite, 'limite', 1, 200), offset: intero(req.query.offset, 'offset', 0, 1_000_000) });
  });
  app.get<{ Params: { id: string } }>(`${prefisso}/clienti/:id`, opz, async (req) => {
    if (!clienti) throw nonDisponibile();
    return clienti.scheda(ambitoDi(req), req.params.id);
  });

  app.get<{ Querystring: Query }>(`${prefisso}/kpi/panoramica`, { ...opz, schema: { querystring: QUERY_KPI } }, async (req) =>
    panoramica(pool, ambitoDi(req), filtroKpi(req.query), granularita(req.query)),
  );
  app.get<{ Querystring: Query }>(`${prefisso}/kpi/serie`, { ...opz, schema: { querystring: QUERY_KPI } }, async (req) => ({
    serie: await serie(pool, ambitoDi(req), filtroKpi(req.query), granularita(req.query)),
  }));
  app.get<{ Querystring: Query }>(`${prefisso}/kpi/business`, { ...opz, schema: { querystring: QUERY_KPI } }, async (req) => {
    const f = filtroKpi(req.query);
    controllaPeriodo(f);
    return { per_business: await perBusiness(pool, ambitoDi(req), f) };
  });
  app.get<{ Querystring: Query }>(`${prefisso}/kpi/ticket`, { ...opz, schema: { querystring: QUERY_KPI } }, async (req) => {
    const f = filtroKpi(req.query);
    controllaPeriodo(f);
    const a = ambitoDi(req);
    if (ticket?.attivo) {
      const r = await ticket.kpi(a, { business: f.business, da: f.da, a: f.a });
      return { ticket: r.kpi, distribuzioni: r.distribuzioni };
    }
    return { ticket: await kpiTicket(pool, a, f), distribuzioni: await distribuzioni(pool, a, f) };
  });
  app.get<{ Querystring: Query }>(`${prefisso}/kpi/clienti`, { ...opz, schema: { querystring: QUERY_KPI } }, async (req) => {
    const f = filtroKpi(req.query);
    controllaPeriodo(f);
    const a = ambitoDi(req);
    return { clienti: await kpiClienti(pool, a, f), fatturato: await kpiFatturato(pool, a, f) };
  });

  app.get(`${prefisso}/filtri`, opz, async (req) => opzioniFiltri(pool, ambitoDi(req), d.clickup));
}

export { AMBITO_TOTALE, ErroreKpi };

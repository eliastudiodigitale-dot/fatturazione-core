// Home del portale (#51): cruscotto unico con ciò che va risolto adesso e, in lettura, andamento del fatturato, clienti e ticket.
// Una sola chiamata. Le parti economiche (fatturazione, fatturato, clienti attivi) escono solo se l'ambito vede gli importi.
// La fatturazione con problemi si calcola solo con SQL: nessun dato inventato. "Non pagata" = fattura non annullata con data_pagamento nulla (A-F1, #54.6);
// "scaduta" = non pagata con una scadenza già passata (la scadenza si imposta solo dal portale: senza scadenza non è mai scaduta).
// Attività del CRM, trattative e ticket NON sono nel DB (#59, #74): le loro sezioni tornano vuote (stessa forma di prima) finché non
// saranno lette da ClickUp (S3, #72).
// La chiave `pagamento_non_tracciato` si chiama ancora così perché l'interfaccia la legge con questo nome: ora contiene le fatture non pagate.
import type { Interrogabile } from './db.js';
import { kpiClienti, kpiTicket, perBusiness, type FiltroKpi } from './kpi.js';
import { ErroreClickUpNonDisponibile } from './clickup-cache.js';
import { guasto } from './clienti-documenti.js';
import type { KpiTicketClickUp, RigheHome, ServizioTicket } from './ticket-clickup.js';
import { NON_PAGATA, SCADUTA } from './pagamenti.js';
import { Condizioni, ATTIVITA_DOC, IN_FATTURATO, TOT_DOC, TOT_FIRMATO, businessDocumenti, fatturaDiProforma, type Ambito } from './sql.js';

export const GIORNI_TRATTATIVE_FERME = 14;
export const GIORNI_PROFORMA_DA_FATTURARE = 30;
export const GIORNI_PAGAMENTO_NON_TRACCIATO = 90;
const ORE_EVENTO_IN_SOSPESO = 1;
/** Le proforme più vecchie di un anno non si segnalano più: restano nel registro, ma non sono più "da fatturare" nel lavoro di tutti i giorni. */
const GIORNI_PROFORMA_MAX = 365;
const RIGHE = 5;
const MESI_FINESTRA_STIMA = 3;
export const GIORNI_AMMESSI = [7, 30, 90] as const;
export const ANNI_CONFRONTO_PREDEFINITO = 2;

export interface OpzioniCruscotto {
  /** Chi guarda (email o nome): serve per "le mie attività". */
  chi: string;
  business?: string[];
  riservatoMaxOre: number;
  /** Periodo di confronto di clienti e ticket (giorni): 7, 30 o 90; predefinito 30. */
  giorni?: (typeof GIORNI_AMMESSI)[number];
  /** Anni precedenti da confrontare nel fatturato (1-4); predefinito 2. */
  anni_confronto?: number;
  /** Solo per i test. */
  adesso?: Date;
  /** Cosa risulta in ClickUp (#191): task già fatturate o annullate e task già incassate, per id. */
  clickup?: { nonDaFatturare: string[]; pagate: string[] };
  /** Ticket letti da ClickUp (S3-E): da risolvere, KPI del periodo e del precedente. Assente = sezioni ticket vuote come prima. */
  ticket?: DatiTicketHome;
}

export interface DatiTicketHome {
  da_prendere: RigheHome;
  sla_scaduti: RigheHome;
  sla_a_rischio: RigheHome;
  n_unici: number;
  per_stato: { voce: string; n: number }[];
  aperti: number;
  ora: KpiTicketClickUp;
  prima: KpiTicketClickUp;
}

/** Legge i ticket per la home: un guasto di ClickUp non rompe la home (sezioni ticket vuote, avviso nel log senza dati). */
export async function ticketPerHome(s: ServizioTicket, ambito: Ambito, business: string[] | undefined, giorni: number, log: { warn(o: object, msg: string): void }, adesso = new Date()): Promise<DatiTicketHome | undefined> {
  try {
    const periodo = (da: number, a: number) => ({ business, da: new Date(adesso.getTime() - da * 86_400_000), a: new Date(adesso.getTime() - a * 86_400_000 + 60_000) });
    const [h, ora, prima] = await Promise.all([s.perHome(ambito, business), s.kpi(ambito, periodo(giorni, 0)), s.kpi(ambito, periodo(giorni * 2, giorni))]);
    return { da_prendere: h.ticket_da_prendere, sla_scaduti: h.sla_scaduti, sla_a_rischio: h.sla_a_rischio, n_unici: h.n_unici, per_stato: h.per_stato, aperti: h.aperti, ora: ora.kpi, prima: prima.kpi };
  } catch (e) {
    if (!guasto(e) && !(e instanceof ErroreClickUpNonDisponibile)) throw e;
    log.warn({ evento: 'home_ticket_non_disponibili' }, 'Ticket non letti da ClickUp per la home');
    return undefined;
  }
}

const euro = (v: unknown): number => Math.round(Number(v ?? 0) * 100) / 100;

/** Anno e mese (1-12) a Roma di un istante. */
export function annoMeseRoma(d: Date): { anno: number; mese: number } {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit' }).formatToParts(d);
  return { anno: Number(p.find((x) => x.type === 'year')!.value), mese: Number(p.find((x) => x.type === 'month')!.value) };
}

/**
 * Stima dei mesi a venire con media mobile: ogni mese stimato è la media degli ultimi `finestra` valori (reali o già stimati).
 * `passato` = serie mensile continua dei mesi chiusi, dal primo mese con fatturato. Con meno di `finestra` mesi o senza fatturato recente: nessuna stima.
 */
export function stimaMediaMobile(passato: number[], mesi: number, finestra = MESI_FINESTRA_STIMA): number[] | null {
  if (mesi <= 0 || passato.length < finestra) return null;
  const serie = [...passato];
  const out: number[] = [];
  for (let i = 0; i < mesi; i++) {
    const v = Math.round((serie.slice(-finestra).reduce((s, x) => s + x, 0) / finestra) * 100) / 100;
    serie.push(v);
    out.push(v);
  }
  return out.every((v) => v === 0) ? null : out;
}

// ------------------------------------------------------------------ da risolvere: attività, trattative, ticket (vuoti, S3)

const VUOTO_ATTIVITA = { n: 0, scadute: 0, righe: [] as Record<string, unknown>[] };
const VUOTO_TICKET = { n: 0, righe: [] as Record<string, unknown>[] };

// ------------------------------------------------------------------ da risolvere: fatturazione (solo SQL)

interface RigaDocumento {
  ref: string;
  tipo: string;
  anno: number;
  numero: number;
  stato: string;
  fonte: string;
  business: string | null;
  data_riserva: Date;
  totale: number;
}
const COLONNE_DOC = `d.ref, d.tipo, d.anno, d.numero, d.stato, d.fonte, ${ATTIVITA_DOC} AS business, d.data_riserva, ${TOT_DOC} AS totale`;

interface FiltroDoc {
  /** Frammento con segnaposto $1...$N relativi a `params`. */
  filtro: string;
  params: unknown[];
}

/** Rinumera i segnaposto del filtro ($1...) dopo quelli già presenti. */
function rinumera(filtro: string, base: number): string {
  return filtro.replace(/\$(\d+)/g, (_m, n: string) => `$${Number(n) + base}`);
}

/** Documenti distinti (per ref) che soddisfano almeno uno dei filtri, con lo stesso filtro business delle liste. */
async function documentiUnici(pool: Interrogabile, b: string[] | null, filtri: FiltroDoc[]): Promise<number> {
  const c = new Condizioni();
  if (b !== null) c.aggiungi('d.business = ANY(?)', b);
  const parti = filtri.map(({ filtro, params }) => {
    for (const p of params) c.parametro(p);
    return `(${rinumera(filtro, c.params.length - params.length)})`;
  });
  const r = await pool.query<{ n: number }>(
    `SELECT count(DISTINCT d.ref)::int AS n FROM documenti d ${c.where ? `${c.where} AND` : 'WHERE'} (${parti.join(' OR ')})`,
    c.params,
  );
  return r.rows[0]?.n ?? 0;
}

async function listaDocumenti(pool: Interrogabile, b: string[] | null, { filtro, params }: FiltroDoc, ordine: string) {
  const c = new Condizioni();
  if (b !== null) c.aggiungi('d.business = ANY(?)', b);
  for (const p of params) c.parametro(p);
  // i segnaposto del filtro ($1...) sono dopo quelli dell'ambito: si rinumerano
  const f = rinumera(filtro, c.params.length - params.length);
  const r = await pool.query(
    `SELECT ${COLONNE_DOC}, count(*) OVER()::int AS n FROM documenti d ${c.where ? `${c.where} AND` : 'WHERE'} ${f} ORDER BY ${ordine} LIMIT ${RIGHE}`,
    c.params,
  );
  const x = r.rows as (Omit<RigaDocumento, 'totale'> & { totale: string; n: number })[];
  const righe: RigaDocumento[] = x.map(({ n: _n, totale, ...resto }) => ({ ...resto, totale: euro(totale) }));
  return { n: x[0]?.n ?? 0, righe };
}

async function buchiNumerazione(pool: Interrogabile, anno: number) {
  // Dal primo numero emesso dal servizio (lo storico importato non conta, #189) fino al contatore: i numeri prima sono quelli fatti a mano. Le annullate sono documenti: non sono buchi.
  const r = await pool.query(
    `SELECT c.anno, c.tipo, g AS numero, count(*) OVER()::int AS n
       FROM contatori c
       CROSS JOIN LATERAL generate_series((SELECT min(d.numero) FROM documenti d WHERE d.anno = c.anno AND d.tipo = c.tipo AND d.fonte <> 'storico'), c.ultimo) g
      WHERE c.anno >= $1 AND NOT EXISTS (SELECT 1 FROM documenti d WHERE d.anno = c.anno AND d.tipo = c.tipo AND d.numero = g)
      ORDER BY c.anno DESC, c.tipo, g LIMIT ${RIGHE}`,
    [anno - 1],
  );
  const x = r.rows as { anno: number; tipo: string; numero: number; n: number }[];
  return { n: x[0]?.n ?? 0, righe: x.map(({ n: _n, ...resto }) => resto) };
}

async function eventiInSospeso(pool: Interrogabile) {
  const r = await pool.query(
    `SELECT fonte, evento_id, ricevuto_il, count(*) OVER()::int AS n FROM eventi_ricevuti
      WHERE NOT elaborato AND ricevuto_il < now() - make_interval(hours => $1) ORDER BY ricevuto_il LIMIT ${RIGHE}`,
    [ORE_EVENTO_IN_SOSPESO],
  );
  const x = r.rows as { fonte: string; evento_id: string; ricevuto_il: Date; n: number }[];
  return { n: x[0]?.n ?? 0, ore: ORE_EVENTO_IN_SOSPESO, righe: x.map(({ n: _n, ...resto }) => resto) };
}

async function fatturazioneDaRisolvere(pool: Interrogabile, ambito: Ambito, business: string[] | undefined, riservatoMaxOre: number, adesso: Date, clickup: OpzioniCruscotto['clickup']) {
  const b = await businessDocumenti(pool, ambito, business);
  // i filtri sono condivisi tra le liste (prime righe) e i conteggi dei distinti
  const fRiservati: FiltroDoc = { filtro: `d.stato = 'riservato' AND d.data_riserva < now() - make_interval(hours => $1::int)`, params: [riservatoMaxOre] };
  // proforma non annullata e non riservata (le annullate restano documenti ma non vanno fatturate; le riservate vecchie sono già in "documenti bloccati"), mai collegata a una fattura (ref della conversione o stessa task ClickUp, #83)
  const fDaFatturare: FiltroDoc = {
    filtro: `d.tipo = 'proforma' AND d.fonte <> 'storico' AND d.stato NOT IN ('annullato', 'riservato') AND d.data_riserva < now() - make_interval(days => $1::int) AND d.data_riserva > now() - make_interval(days => $2::int)
       AND NOT EXISTS (SELECT 1 FROM documenti f WHERE ${fatturaDiProforma('d', 'f')})
       AND (d.clickup_task_id IS NULL OR d.clickup_task_id <> ALL($3::text[]))`,
    params: [GIORNI_PROFORMA_DA_FATTURARE, GIORNI_PROFORMA_MAX, clickup?.nonDaFatturare ?? []],
  };
  // fatture non annullate senza data di pagamento, emesse negli ultimi 90 giorni (Stripe e GoCardless la segnano da sole all'incasso, #15; le altre si segnano dal portale).
  // Le fatture emesse prima di questa funzione non sono state ricalcolate (nessun backfill): finché non si segnano, compaiono qui.
  const fNonPagate: FiltroDoc = {
    filtro: `${NON_PAGATA} AND d.data_riserva > now() - make_interval(days => $1::int) AND (d.clickup_task_id IS NULL OR d.clickup_task_id <> ALL($2::text[]))`,
    params: [GIORNI_PAGAMENTO_NON_TRACCIATO, clickup?.pagate ?? []],
  };
  // scadute: non pagate con scadenza già passata, di qualunque età (la scadenza l'ha scelta una persona)
  const fScadute: FiltroDoc = { filtro: `${SCADUTA} AND (d.clickup_task_id IS NULL OR d.clickup_task_id <> ALL($1::text[]))`, params: [clickup?.pagate ?? []] };
  const [riservati, daFatturare, nonTracciati, scadute, buchi, eventi, docFatturazione, docPagamenti] = await Promise.all([
    listaDocumenti(pool, b, fRiservati, 'd.data_riserva, d.id'),
    listaDocumenti(pool, b, fDaFatturare, 'd.data_riserva, d.id'),
    listaDocumenti(pool, b, fNonPagate, 'd.data_riserva DESC, d.id DESC'),
    listaDocumenti(pool, b, fScadute, 'd.scadenza, d.id'),
    // numeri ed eventi non appartengono a un'attività: si mostrano solo quando si guarda tutto
    b === null ? buchiNumerazione(pool, annoMeseRoma(adesso).anno) : Promise.resolve(null),
    b === null ? eventiInSospeso(pool) : Promise.resolve(null),
    documentiUnici(pool, b, [fRiservati, fDaFatturare]),
    documentiUnici(pool, b, [fNonPagate, fScadute]),
  ]);
  const fonti = await pool.query<{ f: string }>(
    `SELECT DISTINCT d.fonte AS f FROM documenti d ${b !== null ? 'WHERE d.business = ANY($2::text[]) AND' : 'WHERE'} ${NON_PAGATA} AND d.data_riserva > now() - make_interval(days => $1::int) ORDER BY 1`,
    b !== null ? [GIORNI_PAGAMENTO_NON_TRACCIATO, b] : [GIORNI_PAGAMENTO_NON_TRACCIATO],
  );
  return {
    dati: {
      riservati_vecchi: { ...riservati, ore: riservatoMaxOre },
      da_fatturare: { ...daFatturare, giorni: GIORNI_PROFORMA_DA_FATTURARE },
      pagamento_non_tracciato: { ...nonTracciati, giorni: GIORNI_PAGAMENTO_NON_TRACCIATO, fonti: fonti.rows.map((x) => x.f), scadute: scadute.n },
      pagamenti_scaduti: scadute,
      buchi_numerazione: buchi,
      eventi_non_elaborati: eventi,
    },
    // documenti distinti per ref; numeri mancanti ed eventi si contano per riga
    unici: { fatturazione: docFatturazione + (buchi?.n ?? 0) + (eventi?.n ?? 0), pagamenti: docPagamenti },
  };
}

// ------------------------------------------------------------------ in lettura: fatturato

async function fatturato(pool: Interrogabile, b: string[] | null, adesso: Date, anniConfronto: number) {
  const { anno, mese } = annoMeseRoma(adesso);
  const c = new Condizioni();
  if (b !== null) c.aggiungi('d.business = ANY(?)', b);
  c.fissa(IN_FATTURATO); // fatture meno note di credito (#124): la nota ha il totale positivo e qui si sottrae
  c.fissa(`d.data_riserva >= make_timestamptz(${c.parametro(anno - anniConfronto)}::int, 1, 1, 0, 0, 0, 'Europe/Rome')`);
  const r = await pool.query<{ a: number; m: number; t: string }>(
    `SELECT extract(year FROM d.data_riserva AT TIME ZONE 'Europe/Rome')::int AS a, extract(month FROM d.data_riserva AT TIME ZONE 'Europe/Rome')::int AS m, sum(${TOT_FIRMATO}) AS t
       FROM documenti d ${c.where} GROUP BY 1, 2`,
    c.params,
  );
  const matrice = new Map<string, number>();
  for (const x of r.rows) matrice.set(`${x.a}-${x.m}`, euro(x.t));
  const anni = [];
  for (let a = anno - anniConfronto; a <= anno; a++) anni.push({ anno: a, mesi: Array.from({ length: 12 }, (_v, i) => (a === anno && i + 1 > mese ? 0 : (matrice.get(`${a}-${i + 1}`) ?? 0))) });

  // serie continua dei mesi chiusi (dal primo mese con fatturato) per la media mobile
  const continua = anni.flatMap((x) => x.mesi).slice(0, anniConfronto * 12 + mese - 1);
  const primo = continua.findIndex((v) => v > 0);
  const stima = primo < 0 ? null : stimaMediaMobile(continua.slice(primo), 13 - mese);

  // totale dell'anno fino a oggi e stesso periodo dell'anno prima
  const t = new Condizioni();
  if (b !== null) t.aggiungi('d.business = ANY(?)', b);
  t.fissa(IN_FATTURATO);
  const ora = t.parametro(adesso.toISOString());
  const inizio = t.parametro(anno);
  const tt = await pool.query<{ cur: string; prec: string }>(
    `SELECT COALESCE(sum(${TOT_FIRMATO}) FILTER (WHERE d.data_riserva >= make_timestamptz(${inizio}::int, 1, 1, 0, 0, 0, 'Europe/Rome') AND d.data_riserva < ${ora}::timestamptz), 0) AS cur,
            COALESCE(sum(${TOT_FIRMATO}) FILTER (WHERE d.data_riserva >= make_timestamptz(${inizio}::int - 1, 1, 1, 0, 0, 0, 'Europe/Rome')
                                               AND d.data_riserva < ((${ora}::timestamptz AT TIME ZONE 'Europe/Rome') - interval '1 year') AT TIME ZONE 'Europe/Rome'), 0) AS prec
       FROM documenti d ${t.where}`,
    t.params,
  );
  const cur = euro(tt.rows[0]!.cur);
  const prec = euro(tt.rows[0]!.prec);
  return {
    anno,
    mese_corrente: mese,
    anni,
    stima,
    stima_dal_mese: mese,
    base_stima: `media mobile a ${MESI_FINESTRA_STIMA} mesi sui mesi chiusi`,
    da_inizio_anno: { corrente: cur, anno_precedente: prec, delta_pct: prec > 0 ? Math.round(((cur - prec) / prec) * 1000) / 10 : null },
  };
}

// ------------------------------------------------------------------ risposta

export async function cruscotto(pool: Interrogabile, ambito: Ambito, o: OpzioniCruscotto) {
  const adesso = o.adesso ?? new Date();
  const b = await businessDocumenti(pool, ambito, o.business);
  const giorni = o.giorni ?? 30;
  const anniConfronto = o.anni_confronto ?? ANNI_CONFRONTO_PREDEFINITO;
  const periodo = (giorniDa: number, giorniA: number): FiltroKpi => ({ business: o.business, da: new Date(adesso.getTime() - giorniDa * 86_400_000), a: new Date(adesso.getTime() - giorniA * 86_400_000 + 60_000) });
  const ultimi = periodo(giorni, 0);
  const precedenti = periodo(giorni * 2, giorni);
  // inizio anno per la ripartizione per attività
  const { anno } = annoMeseRoma(adesso);
  const dalPrimoGennaio: FiltroKpi = { business: o.business, da: new Date(Date.UTC(anno, 0, 1) - 3600_000), a: new Date(adesso.getTime() + 60_000) };

  const [fattura, fatt, clientiOra, clientiPrima, ticketOraDb, ticketPrimaDb, attivita] = await Promise.all([
    ambito.soldi ? fatturazioneDaRisolvere(pool, ambito, o.business, o.riservatoMaxOre, adesso, o.clickup) : Promise.resolve(null),
    ambito.soldi ? fatturato(pool, b, adesso, anniConfronto) : Promise.resolve(null),
    kpiClienti(pool, ambito, ultimi),
    kpiClienti(pool, ambito, precedenti),
    kpiTicket(pool, ambito, ultimi),
    kpiTicket(pool, ambito, precedenti),
    // la ripartizione per attività ha senso solo guardando più attività insieme
    o.business?.length ? Promise.resolve(null) : perBusiness(pool, ambito, dalPrimoGennaio),
  ]);

  const ticketOra = o.ticket?.ora ?? ticketOraDb;
  const ticketPrima = o.ticket?.prima ?? ticketPrimaDb;
  return {
    generato_il: adesso.toISOString(),
    da_risolvere: {
      attivita: VUOTO_ATTIVITA,
      ticket_da_prendere: o.ticket?.da_prendere ?? VUOTO_TICKET,
      sla_scaduti: o.ticket?.sla_scaduti ?? VUOTO_TICKET,
      sla_a_rischio: o.ticket?.sla_a_rischio ?? VUOTO_TICKET,
      trattative_ferme: { n: 0, giorni: GIORNI_TRATTATIVE_FERME, righe: [] as Record<string, unknown>[] },
      fatturazione: fattura?.dati ?? null,
      // totali per gruppo senza doppioni (lo stesso elemento in più liste conta una volta); fatturazione e pagamenti solo con il permesso importi
      gruppi: {
        ticket: { n_unici: o.ticket?.n_unici ?? 0 },
        attivita: { n_unici: 0 },
        fatturazione: fattura ? { n_unici: fattura.unici.fatturazione } : null,
        pagamenti: fattura ? { n_unici: fattura.unici.pagamenti } : null,
      },
    },
    fatturato: fatt,
    clienti: {
      giorni,
      totali: clientiOra.totali,
      nuovi_30g: clientiOra.nuovi,
      nuovi_30g_precedenti: clientiPrima.nuovi,
      attivi_12m: clientiOra.attivi_12m,
      con_ticket_aperti: clientiOra.con_ticket_aperti,
    },
    ticket: {
      giorni,
      aperti: ticketOra.backlog,
      risolti_30g: ticketOra.risolti,
      risolti_30g_precedenti: ticketPrima.risolti,
      prima_risposta_mediana_ore: ticketOra.prima_risposta_mediana_ore,
      prima_risposta_mediana_ore_precedente: ticketPrima.prima_risposta_mediana_ore,
      risoluzione_media_ore: ticketOra.risoluzione_media_ore,
      risoluzione_media_ore_precedente: ticketPrima.risoluzione_media_ore,
      sla_risposta_pct: ticketOra.sla_risposta_pct,
      sla_risoluzione_pct: ticketOra.sla_risoluzione_pct,
      per_stato: o.ticket?.per_stato ?? ([] as { voce: string; n: number }[]),
    },
    per_attivita: attivita
      ? attivita.map((x) => ({ business: x.business as string, fatturato_anno: ambito.soldi ? ((x.fatturato as number | null) ?? 0) : null, ticket_aperti: x.backlog as number }))
      : null,
  };
}

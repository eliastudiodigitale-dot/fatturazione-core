// Home del portale (#51): cruscotto unico con ciò che va risolto adesso e, in lettura, andamento del fatturato, clienti e ticket.
// Una sola chiamata. Le parti economiche (fatturazione, fatturato, clienti attivi) escono solo se l'ambito vede gli importi.
// La fatturazione con problemi si calcola solo con SQL: nessun dato inventato. "Non pagata" = fattura non annullata con data_pagamento nulla (A-F1, #54.6);
// "scaduta" = non pagata con una scadenza già passata (la scadenza si imposta solo dal portale: senza scadenza non è mai scaduta).
// La chiave `pagamento_non_tracciato` si chiama ancora così perché l'interfaccia la legge con questo nome: ora contiene le fatture non pagate.
import type { Interrogabile } from './db.js';
import { elencoOpportunita } from './crm-ops.js';
import { kpiClienti, kpiTicket, perBusiness, type FiltroKpi } from './kpi.js';
import { SLA_A_RISCHIO, SLA_RISOLUZIONE_SCADUTA, SLA_RISPOSTA_SCADUTA, condizioniTicket, elencoTicket } from './ticket.js';
import { NON_PAGATA, SCADUTA } from './pagamenti.js';
import { Condizioni, TOT_DOC, businessEffettivi, perIlike, type Ambito } from './sql.js';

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
}

const num = (v: unknown): number => Number(v ?? 0);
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

// ------------------------------------------------------------------ da risolvere: attività, trattative, ticket

/** Condizioni delle "mie attività" di oggi (le stesse per l'elenco e per il conteggio dei distinti). */
function condizioniAttivitaMie(ambito: Ambito, chi: string, business: string[] | undefined): Condizioni {
  const cond = new Condizioni();
  cond.fissa('NOT a.eliminato AND a.completata_il IS NULL');
  const b = businessEffettivi(ambito, business);
  if (b !== null) cond.aggiungi('(a.business = ANY(?) OR c.businesses && ?::text[])', b);
  cond.aggiungi('a.assegnato_a ILIKE ?', perIlike(chi));
  // scadute o in scadenza entro la fine di oggi (Europe/Rome)
  cond.fissa(`a.scadenza < (date_trunc('day', now() AT TIME ZONE 'Europe/Rome') + interval '1 day') AT TIME ZONE 'Europe/Rome'`);
  return cond;
}

async function attivitaMie(pool: Interrogabile, ambito: Ambito, chi: string, business: string[] | undefined) {
  const cond = condizioniAttivitaMie(ambito, chi, business);
  const r = await pool.query(
    `SELECT a.id, a.cliente_task_id, c.nome AS cliente_nome, a.business, a.tipo, a.titolo, a.scadenza, (a.scadenza < now()) AS scaduta,
            count(*) OVER()::int AS n, (count(*) FILTER (WHERE a.scadenza < now()) OVER())::int AS n_scadute
       FROM crm_attivita a LEFT JOIN crm_clienti c ON c.clickup_task_id = a.cliente_task_id
       ${cond.where} ORDER BY a.scadenza ASC, a.id LIMIT ${cond.parametro(RIGHE)}`,
    cond.params,
  );
  const x = r.rows as (Record<string, unknown> & { n: number; n_scadute: number })[];
  return { n: x[0]?.n ?? 0, scadute: x[0]?.n_scadute ?? 0, righe: x.map(({ n: _n, n_scadute: _s, ...resto }) => resto) };
}

async function ticketElenco(pool: Interrogabile, ambito: Ambito, business: string[] | undefined, f: { stato?: 'aperto'; nonAssegnati?: boolean; scaduti?: boolean; aRischio?: boolean }) {
  const r = await elencoTicket(pool, ambito, { business, stato: f.stato ? [f.stato] : undefined, nonAssegnati: f.nonAssegnati, scaduti: f.scaduti, aRischio: f.aRischio, ordine: 'scadenza', limite: RIGHE });
  return { n: r.totale, righe: r.ticket };
}

// ------------------------------------------------------------------ totali per gruppo senza doppioni

/** Ticket distinti tra "da prendere", SLA scaduti e a rischio: le stesse condizioni delle tre liste, in OR, contate una sola volta. */
async function ticketUnici(pool: Interrogabile, ambito: Ambito, business: string[] | undefined): Promise<number> {
  const cond = condizioniTicket(ambito, { business })!;
  cond.fissa(`((stato = 'aperto' AND assegnato_a IS NULL) OR ${SLA_RISPOSTA_SCADUTA} OR ${SLA_RISOLUZIONE_SCADUTA} OR ${SLA_A_RISCHIO})`);
  const r = await pool.query<{ n: number }>(`SELECT count(DISTINCT ref)::int AS n FROM ticket ${cond.where}`, cond.params);
  return r.rows[0]?.n ?? 0;
}

/** Attività di oggi più trattative ferme: id distinti per tipo, con le condizioni delle due liste. */
async function attivitaUniche(pool: Interrogabile, ambito: Ambito, chi: string, business: string[] | undefined): Promise<number> {
  const a = condizioniAttivitaMie(ambito, chi, business);
  const ra = await pool.query<{ n: number }>(
    `SELECT count(DISTINCT a.id)::int AS n FROM crm_attivita a LEFT JOIN crm_clienti c ON c.clickup_task_id = a.cliente_task_id ${a.where}`,
    a.params,
  );
  const t = new Condizioni();
  const b = businessEffettivi(ambito, business);
  if (b !== null) t.aggiungi('o.business = ANY(?)', b);
  t.fissa(`o.fase NOT IN ('vinta','persa')`);
  t.fissa(`o.aggiornato_il < now() - make_interval(days => ${t.parametro(GIORNI_TRATTATIVE_FERME)}::int)`);
  const rt = await pool.query<{ n: number }>(`SELECT count(DISTINCT o.id)::int AS n FROM crm_opportunita o ${t.where}`, t.params);
  return (ra.rows[0]?.n ?? 0) + (rt.rows[0]?.n ?? 0);
}

// ------------------------------------------------------------------ da risolvere: fatturazione (solo SQL)

const NOME_CLIENTE = `COALESCE(NULLIF(d.payload->'cliente'->>'ragione_sociale', ''), NULLIF(d.payload->'cliente'->>'nome', ''), d.payload->'cliente'->>'email')`;
interface RigaDocumento {
  ref: string;
  tipo: string;
  anno: number;
  numero: number;
  stato: string;
  fonte: string;
  business: string | null;
  data_riserva: Date;
  cliente_nome: string | null;
  totale: number;
}
const COLONNE_DOC = `d.ref, d.tipo, d.anno, d.numero, d.stato, d.fonte, d.business, d.data_riserva, ${NOME_CLIENTE} AS cliente_nome, ${TOT_DOC} AS totale`;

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
  // Dal primo numero emesso dal servizio fino al contatore: i numeri prima sono quelli fatti a mano (riallineamento). Le annullate sono documenti: non sono buchi.
  const r = await pool.query(
    `SELECT c.anno, c.tipo, g AS numero, count(*) OVER()::int AS n
       FROM contatori c
       CROSS JOIN LATERAL generate_series((SELECT min(d.numero) FROM documenti d WHERE d.anno = c.anno AND d.tipo = c.tipo), c.ultimo) g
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

async function fatturazioneDaRisolvere(pool: Interrogabile, ambito: Ambito, business: string[] | undefined, riservatoMaxOre: number, adesso: Date) {
  const b = businessEffettivi(ambito, business);
  // i filtri sono condivisi tra le liste (prime righe) e i conteggi dei distinti
  const fRiservati: FiltroDoc = { filtro: `d.stato = 'riservato' AND d.data_riserva < now() - make_interval(hours => $1::int)`, params: [riservatoMaxOre] };
  // proforma non annullata e non riservata (le annullate restano documenti ma non vanno fatturate; le riservate vecchie sono già in "documenti bloccati"), mai collegata a una fattura da `rif_proforma`
  const fDaFatturare: FiltroDoc = {
    filtro: `d.tipo = 'proforma' AND d.stato NOT IN ('annullato', 'riservato') AND d.data_riserva < now() - make_interval(days => $1::int) AND d.data_riserva > now() - make_interval(days => $2::int)
       AND NOT EXISTS (SELECT 1 FROM documenti f WHERE f.tipo = 'fattura' AND f.payload->>'rif_proforma' = d.ref)`,
    params: [GIORNI_PROFORMA_DA_FATTURARE, GIORNI_PROFORMA_MAX],
  };
  // fatture non annullate senza data di pagamento, emesse negli ultimi 90 giorni (Stripe e GoCardless la segnano da sole all'incasso, #15; le altre si segnano dal portale).
  // Le fatture emesse prima di questa funzione non sono state ricalcolate (nessun backfill): finché non si segnano, compaiono qui.
  const fNonPagate: FiltroDoc = {
    filtro: `${NON_PAGATA} AND d.data_riserva > now() - make_interval(days => $1::int)`,
    params: [GIORNI_PAGAMENTO_NON_TRACCIATO],
  };
  // scadute: non pagate con scadenza già passata, di qualunque età (la scadenza l'ha scelta una persona)
  const fScadute: FiltroDoc = { filtro: SCADUTA, params: [] };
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
  c.fissa(`d.tipo = 'fattura' AND d.stato <> 'annullato'`);
  c.fissa(`d.data_riserva >= make_timestamptz(${c.parametro(anno - anniConfronto)}::int, 1, 1, 0, 0, 0, 'Europe/Rome')`);
  const r = await pool.query<{ a: number; m: number; t: string }>(
    `SELECT extract(year FROM d.data_riserva AT TIME ZONE 'Europe/Rome')::int AS a, extract(month FROM d.data_riserva AT TIME ZONE 'Europe/Rome')::int AS m, sum(${TOT_DOC}) AS t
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
  t.fissa(`d.tipo = 'fattura' AND d.stato <> 'annullato'`);
  const ora = t.parametro(adesso.toISOString());
  const inizio = t.parametro(anno);
  const tt = await pool.query<{ cur: string; prec: string }>(
    `SELECT COALESCE(sum(${TOT_DOC}) FILTER (WHERE d.data_riserva >= make_timestamptz(${inizio}::int, 1, 1, 0, 0, 0, 'Europe/Rome') AND d.data_riserva < ${ora}::timestamptz), 0) AS cur,
            COALESCE(sum(${TOT_DOC}) FILTER (WHERE d.data_riserva >= make_timestamptz(${inizio}::int - 1, 1, 1, 0, 0, 0, 'Europe/Rome')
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

// ------------------------------------------------------------------ in lettura: ticket per stato

async function ticketPerStato(pool: Interrogabile, b: string[] | null, giorni: number) {
  const c = new Condizioni();
  if (b !== null) c.aggiungi('business = ANY(?)', b);
  const g = c.parametro(giorni);
  c.fissa(`(stato NOT IN ('risolto','chiuso') OR risolto_il >= now() - make_interval(days => ${g}::int) OR (risolto_il IS NULL AND aperto_il >= now() - make_interval(days => ${g}::int)))`);
  const r = await pool.query(`SELECT stato AS voce, count(*)::int AS n FROM ticket ${c.where} GROUP BY 1 ORDER BY 2 DESC, 1`, c.params);
  return r.rows.map((x) => ({ voce: String(x.voce), n: num(x.n) }));
}

// ------------------------------------------------------------------ risposta

export async function cruscotto(pool: Interrogabile, ambito: Ambito, o: OpzioniCruscotto) {
  const adesso = o.adesso ?? new Date();
  const b = businessEffettivi(ambito, o.business);
  const giorni = o.giorni ?? 30;
  const anniConfronto = o.anni_confronto ?? ANNI_CONFRONTO_PREDEFINITO;
  const periodo = (giorniDa: number, giorniA: number): FiltroKpi => ({ business: o.business, da: new Date(adesso.getTime() - giorniDa * 86_400_000), a: new Date(adesso.getTime() - giorniA * 86_400_000 + 60_000) });
  const ultimi = periodo(giorni, 0);
  const precedenti = periodo(giorni * 2, giorni);
  // inizio anno per la ripartizione per attività
  const { anno } = annoMeseRoma(adesso);
  const dalPrimoGennaio: FiltroKpi = { business: o.business, da: new Date(Date.UTC(anno, 0, 1) - 3600_000), a: new Date(adesso.getTime() + 60_000) };

  const [mie, daPrendere, slaScaduti, slaRischio, ferme, fattura, nTicketUnici, nAttivitaUniche, fatt, clientiOra, clientiPrima, ticketOra, ticketPrima, perStato, attivita] = await Promise.all([
    attivitaMie(pool, ambito, o.chi, o.business),
    ticketElenco(pool, ambito, o.business, { stato: 'aperto', nonAssegnati: true }),
    ticketElenco(pool, ambito, o.business, { scaduti: true }),
    ticketElenco(pool, ambito, o.business, { aRischio: true }),
    elencoOpportunita(pool, ambito, { business: o.business, ferme: GIORNI_TRATTATIVE_FERME }),
    ambito.soldi ? fatturazioneDaRisolvere(pool, ambito, o.business, o.riservatoMaxOre, adesso) : Promise.resolve(null),
    ticketUnici(pool, ambito, o.business),
    attivitaUniche(pool, ambito, o.chi, o.business),
    ambito.soldi ? fatturato(pool, b, adesso, anniConfronto) : Promise.resolve(null),
    kpiClienti(pool, ambito, ultimi),
    kpiClienti(pool, ambito, precedenti),
    kpiTicket(pool, ambito, ultimi),
    kpiTicket(pool, ambito, precedenti),
    ticketPerStato(pool, b, giorni),
    // la ripartizione per attività ha senso solo guardando più attività insieme
    o.business?.length ? Promise.resolve(null) : perBusiness(pool, ambito, dalPrimoGennaio),
  ]);

  return {
    generato_il: adesso.toISOString(),
    da_risolvere: {
      attivita: mie,
      ticket_da_prendere: daPrendere,
      sla_scaduti: slaScaduti,
      sla_a_rischio: slaRischio,
      trattative_ferme: { n: ferme.opportunita.length, giorni: GIORNI_TRATTATIVE_FERME, righe: ferme.opportunita.slice(0, RIGHE) },
      fatturazione: fattura?.dati ?? null,
      // totali per gruppo senza doppioni (lo stesso elemento in più liste conta una volta); fatturazione e pagamenti solo con il permesso importi
      gruppi: {
        ticket: { n_unici: nTicketUnici },
        attivita: { n_unici: nAttivitaUniche },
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
      per_stato: perStato,
    },
    per_attivita: attivita
      ? attivita.map((x) => ({ business: x.business as string, fatturato_anno: ambito.soldi ? ((x.fatturato as number | null) ?? 0) : null, ticket_aperti: x.backlog as number }))
      : null,
  };
}

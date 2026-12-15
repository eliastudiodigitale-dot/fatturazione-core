#!/usr/bin/env tsx
// Segna come pagate le fatture Stripe e GoCardless GIA' emesse (decisione #61, stato pagata #54.6).
// Lo lancia ELIA dal Mac, di norma tramite scripts/rilascio/segna-pagate-storiche.sh (tunnel verso il DB e lettura delle chiavi dal Secret).
// Guida: docs/rilascio-storico.md. Decisioni: #4 (fail closed), #15, #26, #59, #61, #74, #97.
//
// Modi:
//  - (default) ANTEPRIMA: legge dal DB le fatture di fonte stripe/gocardless non annullate e non ancora pagate, rilegge l'incasso dalle API di Stripe e
//    GoCardless (SOLO letture) e stampa conteggi e id tecnici dei documenti. Non scrive niente (né nel DB né sulle API);
//  - --scrivi: rifà l'anteprima e chiede di digitare SI (non esiste un'opzione che salti la conferma); poi segna pagate con `registraPagamento`
//    (src/pagamenti.ts), una transazione per documento. Idempotente: il riferimento esterno (stripe:<id>, gocardless:<id>) è univoco, quindi un secondo
//    lancio non aggiunge nulla.
//
// Regole fisse:
//  - fail closed (#4): una fattura si segna pagata solo se l'API conferma l'incasso (invoice paid / payment_intent succeeded / payment paid_out),
//    in euro, con importo uguale al totale del documento e con una data ricavabile. Altrimenti resta com'è e compare nel riepilogo con il motivo;
//  - una fattura per cui esiste già una riga in `pagamenti` con lo stesso riferimento NON si rimette pagata (può averla riaperta una persona);
//  - a schermo mai dati di persone o aziende: solo conteggi, documenti.id, anno/numero, fonte, esito e data; mai importi, mai messaggi di errore delle API;
//  - connessione: variabili libpq (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD); chiavi: STRIPE_API_KEY e GC_API_TOKEN (come il servizio), GC_API_URL
//    facoltativa. Nessun .env letto, niente da riga di comando. Il ruolo `fatturazione_app` basta (INSERT su pagamenti, UPDATE delle 4 colonne di pagamento).
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { centesimi } from '../../src/busta.js';
import { inTransazione } from '../../src/db.js';
import { creaGc, type GcApi } from '../../src/gocardless.js';
import { ErroreCrm } from '../../src/crm-ops.js';
import { giornoValido, oggiRoma, registraPagamento } from '../../src/pagamenti.js';
import { creaStripe, type StripeApi } from '../../src/stripe.js';
import { scriviAudit } from '../../src/audit.js';
import { attendiDb, codiceErrore, consoleReale, ErroreConfigurazione, identita, poolDaEnv, type Console } from './lib-storico.js';

export const NOME_SCRIPT = 'segna-pagate-storiche';
export const ESITI = ['da_segnare', 'gia_registrato', 'non_incassato', 'importo_diverso', 'valuta_non_eur', 'data_non_ricavabile', 'riferimento_mancante', 'lettura_fallita'] as const;
export type Esito = (typeof ESITI)[number];
/** Da dove arriva la data dell'incasso: 'incasso' = istante del pagamento registrato da Stripe; le altre due sono approssimazioni da conoscere. */
export type OrigineData = 'incasso' | 'creazione_pagamento_stripe' | 'addebito_gocardless';

export interface Opzioni {
  scrivi: boolean;
}

export function leggiArgomenti(argv: string[]): Opzioni | 'aiuto' {
  const o: Opzioni = { scrivi: false };
  for (const a of argv) {
    if (a === '--help' || a === '-h') return 'aiuto';
    else if (a === '--scrivi') o.scrivi = true;
    else throw new ErroreConfigurazione(`opzione sconosciuta: ${a.slice(0, 30)}`);
  }
  return o;
}

export const AIUTO = `Segna come pagate le fatture Stripe e GoCardless già emesse (#61).
  (nessuna opzione)  anteprima: legge dal DB e dalle API in sola lettura, non scrive nulla
  --scrivi           dopo l'anteprima chiede di digitare SI, poi registra gli incassi
Variabili: PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD, STRIPE_API_KEY, GC_API_TOKEN (e GC_API_URL se serve). Guida: docs/rilascio-storico.md`;

/** Quello che serve dalle API (solo letture). Nei test si sostituisce con finti. */
export interface Fonti {
  stripe?: Pick<StripeApi, 'fattura' | 'paymentIntent'>;
  gc?: Pick<GcApi, 'pagamento'>;
}

export interface Dipendenze extends Console {
  pool: pg.Pool;
  fonti: Fonti;
}

export interface Candidato {
  id: string;
  anno: number;
  numero: number;
  fonte: 'stripe' | 'gocardless';
  /** Riferimento esterno (idempotenza): stripe:<id> o gocardless:<id>. Null se non ricavabile. */
  riferimento: string | null;
  esito: Esito;
  /** AAAA-MM-GG, solo per i da_segnare. */
  data?: string;
  origine?: OrigineData;
  /** Importo in euro, solo per i da_segnare (non si stampa). */
  importo?: number;
  /** Codice breve dell'errore di lettura (mai il messaggio). */
  errore?: string;
  /** Account Stripe dell'organizzazione (acct_...), serve alla lettura. */
  account?: string;
}

interface RigaDb {
  id: string;
  anno: number;
  numero: number;
  fonte: 'stripe' | 'gocardless';
  ref: string;
  totale: string;
  dati_fonte: Record<string, any> | null;
}

const RE_STRIPE_ID = /^(in|pi)_[A-Za-z0-9]{4,80}$/;
const RE_ACCOUNT = /^acct_[A-Za-z0-9]{4,40}$/;
const RE_GC_ID = /^PM[A-Za-z0-9]{4,40}$/;

/** Riferimento esterno e dati di lettura di una riga: prima dati_fonte, poi la ref (`stripe|<id>|fattura`, `gocardless|<id>|fattura`). */
export function riferimentoDi(r: Pick<RigaDb, 'fonte' | 'ref' | 'dati_fonte'>): { id: string; riferimento: string; account?: string } | null {
  if (r.fonte === 'stripe') {
    const f = (r.dati_fonte?.stripe ?? {}) as { invoice_id?: unknown; payment_intent_id?: unknown; account?: unknown };
    const daRef = /^stripe\|([^|]+)\|/.exec(r.ref)?.[1];
    const id = [f.invoice_id, f.payment_intent_id, daRef].find((x): x is string => typeof x === 'string' && RE_STRIPE_ID.test(x));
    if (!id) return null;
    const account = typeof f.account === 'string' && RE_ACCOUNT.test(f.account) ? f.account : undefined;
    return { id, riferimento: `stripe:${id}`, ...(account ? { account } : {}) };
  }
  const f = (r.dati_fonte?.gocardless ?? {}) as { payment_id?: unknown };
  const daRef = /^gocardless\|([^|]+)\|/.exec(r.ref)?.[1];
  const id = [f.payment_id, daRef].find((x): x is string => typeof x === 'string' && RE_GC_ID.test(x));
  return id ? { id, riferimento: `gocardless:${id}` } : null;
}

const secondiAData = (s: unknown): string | undefined => (typeof s === 'number' && Number.isFinite(s) && s > 0 ? oggiRoma(new Date(s * 1000)) : undefined);

type Decisione = Pick<Candidato, 'esito' | 'data' | 'origine' | 'importo'>;

/** Decisione su un oggetto Stripe (invoice o payment_intent) già letto. Pura: nessuna scrittura, nessun I/O. */
export function decidiStripe(id: string, o: Record<string, any>, totaleCent: number): Decisione {
  const eFattura = id.startsWith('in_');
  if (String(o.currency ?? '').toLowerCase() !== 'eur') return { esito: 'valuta_non_eur' };
  if (eFattura) {
    if (o.status !== 'paid') return { esito: 'non_incassato' };
    if (o.amount_paid !== totaleCent) return { esito: 'importo_diverso' };
    const data = secondiAData(o.status_transitions?.paid_at);
    return data ? { esito: 'da_segnare', data, origine: 'incasso', importo: totaleCent / 100 } : { esito: 'data_non_ricavabile' };
  }
  if (o.status !== 'succeeded') return { esito: 'non_incassato' };
  if (o.amount_received !== totaleCent) return { esito: 'importo_diverso' };
  // Il payment_intent non espone l'istante dell'incasso senza leggere la charge: si usa la sua creazione (di norma lo stesso giorno).
  const data = secondiAData(o.created);
  return data ? { esito: 'da_segnare', data, origine: 'creazione_pagamento_stripe', importo: totaleCent / 100 } : { esito: 'data_non_ricavabile' };
}

/** Decisione su un pagamento GoCardless già letto: solo `paid_out` (trigger #26), in euro, importo uguale al totale, data = charge_date. */
export function decidiGc(p: Record<string, any>, totaleCent: number): Decisione {
  if (String(p.currency ?? '').toUpperCase() !== 'EUR') return { esito: 'valuta_non_eur' };
  if (p.status !== 'paid_out') return { esito: 'non_incassato' };
  if (p.amount !== totaleCent) return { esito: 'importo_diverso' };
  if (!giornoValido(p.charge_date)) return { esito: 'data_non_ricavabile' };
  return { esito: 'da_segnare', data: p.charge_date, origine: 'addebito_gocardless', importo: totaleCent / 100 };
}

/** Mancano le migrazioni 006 (pagamenti) o 007 (totale): lo script non può lavorare. */
export async function schemaPronto(pool: pg.Pool): Promise<string | undefined> {
  const r = await pool.query<{ c: string }>(
    `SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'documenti' AND column_name IN ('data_pagamento','totale')`,
  );
  const t = await pool.query<{ ok: boolean }>(`SELECT to_regclass('public.pagamenti') IS NOT NULL AS ok`);
  const colonne = new Set(r.rows.map((x) => x.c));
  if (!colonne.has('data_pagamento') || !t.rows[0]?.ok) return 'migrazione 006 non applicata (colonne e tabella dei pagamenti mancanti)';
  if (!colonne.has('totale')) return 'migrazione 007 non applicata (manca documenti.totale): applicarla prima, vedi docs/migrazione-007.md';
  return undefined;
}

/** Analisi di sola lettura: DB più letture sulle API. Un guasto su un documento lo segna `lettura_fallita` senza fermare gli altri. */
export async function analizza(deps: Pick<Dipendenze, 'pool' | 'fonti'>): Promise<Candidato[]> {
  const r = await deps.pool.query<RigaDb>(
    `SELECT d.id::text AS id, d.anno, d.numero, d.fonte, d.ref, d.totale::text AS totale, d.payload->'dati_fonte' AS dati_fonte
       FROM documenti d
      WHERE d.tipo = 'fattura' AND d.fonte IN ('stripe','gocardless') AND d.stato <> 'annullato' AND d.data_pagamento IS NULL
      ORDER BY d.id`,
  );
  const rif = r.rows.map((x) => riferimentoDi(x)?.riferimento).filter((x): x is string => Boolean(x));
  const giaRegistrati = new Set(
    rif.length ? (await deps.pool.query<{ r: string }>(`SELECT riferimento_esterno AS r FROM pagamenti WHERE riferimento_esterno = ANY($1::text[])`, [rif])).rows.map((x) => x.r) : [],
  );
  const out: Candidato[] = [];
  for (const x of r.rows) {
    const base = { id: x.id, anno: x.anno, numero: x.numero, fonte: x.fonte };
    const rf = riferimentoDi(x);
    if (!rf) {
      out.push({ ...base, riferimento: null, esito: 'riferimento_mancante' });
      continue;
    }
    const c: Pick<Candidato, 'riferimento' | 'account'> = { riferimento: rf.riferimento, ...(rf.account ? { account: rf.account } : {}) };
    if (giaRegistrati.has(rf.riferimento)) {
      out.push({ ...base, ...c, esito: 'gia_registrato' });
      continue;
    }
    const totaleCent = centesimi(Number(x.totale));
    if (totaleCent === undefined || totaleCent <= 0) {
      out.push({ ...base, ...c, esito: 'importo_diverso' });
      continue;
    }
    try {
      let dec: Decisione;
      if (x.fonte === 'stripe') {
        if (!deps.fonti.stripe) throw new ErroreConfigurazione('manca STRIPE_API_KEY');
        const o = rf.id.startsWith('in_') ? await deps.fonti.stripe.fattura(rf.id, rf.account) : await deps.fonti.stripe.paymentIntent(rf.id, rf.account);
        dec = decidiStripe(rf.id, o, totaleCent);
      } else {
        if (!deps.fonti.gc) throw new ErroreConfigurazione('manca GC_API_TOKEN');
        dec = decidiGc(await deps.fonti.gc.pagamento(rf.id), totaleCent);
      }
      out.push({ ...base, ...c, ...dec });
    } catch (e) {
      if (e instanceof ErroreConfigurazione) throw e; // chiave mancante: meglio fermarsi che segnare "lettura fallita" su tutto
      out.push({ ...base, ...c, esito: 'lettura_fallita', errore: codiceErrore(e) });
    }
  }
  return out;
}

export function riepilogo(c: Candidato[]): Record<Esito, number> {
  const n = Object.fromEntries(ESITI.map((e) => [e, 0])) as Record<Esito, number>;
  for (const x of c) n[x.esito]++;
  return n;
}

const ETICHETTA: Record<Esito, string> = {
  da_segnare: 'da segnare pagate',
  gia_registrato: 'incasso già registrato (non si rimette pagata)',
  non_incassato: "l'API non conferma l'incasso (non si tocca)",
  importo_diverso: 'importo diverso dal totale (non si tocca)',
  valuta_non_eur: 'valuta non euro (non si tocca)',
  data_non_ricavabile: 'data dell’incasso non ricavabile (non si tocca)',
  riferimento_mancante: 'riferimento esterno non ricavabile (non si tocca)',
  lettura_fallita: "lettura dall'API fallita (non si tocca)",
};

export function stampaAnteprima(out: (r: string) => void, c: Candidato[]): void {
  const n = riepilogo(c);
  out(`Fatture Stripe/GoCardless non annullate e non pagate: ${c.length}`);
  for (const e of ESITI) if (n[e] > 0) out(`  ${ETICHETTA[e]}: ${n[e]}`);
  const approx = (o: OrigineData) => c.filter((x) => x.esito === 'da_segnare' && x.origine === o).length;
  if (approx('creazione_pagamento_stripe')) out(`  [nota] ${approx('creazione_pagamento_stripe')} date di payment_intent Stripe = creazione del pagamento, non l'istante dell'incasso`);
  if (approx('addebito_gocardless')) out(`  [nota] ${approx('addebito_gocardless')} date GoCardless = data di addebito (charge_date), può precedere di qualche giorno il versamento`);
  for (const x of c) {
    const dettaglio = x.esito === 'da_segnare' ? ` data ${x.data} (${x.origine})` : x.errore ? ` (${x.errore})` : '';
    out(`  id ${x.id}  fattura ${x.numero}/${x.anno}  ${x.fonte}  ${x.esito}${dettaglio}`);
  }
}

export interface EsitoScrittura {
  segnate: number;
  gia_registrate: number;
  incasso_su_gia_pagata: number;
  fallite: { id: string; codice: string }[];
}

/** Scrive gli incassi dei soli `da_segnare`: una transazione per documento, così un errore non annulla gli altri. */
export async function scrivi(pool: pg.Pool, c: Candidato[]): Promise<EsitoScrittura> {
  const e: EsitoScrittura = { segnate: 0, gia_registrate: 0, incasso_su_gia_pagata: 0, fallite: [] };
  for (const x of c) {
    if (x.esito !== 'da_segnare' || !x.riferimento || !x.data || x.importo === undefined) continue;
    try {
      const es = await inTransazione(pool, (db) =>
        registraPagamento(db, x.id, { importo: x.importo!, data: x.data!, metodo: x.fonte, riferimento: x.riferimento!, da: `servizio:${x.fonte}` }),
      );
      if (!es.inserito) e.gia_registrate++;
      else if (es.aggiornato) e.segnate++;
      else e.incasso_su_gia_pagata++;
    } catch (err) {
      e.fallite.push({ id: x.id, codice: err instanceof ErroreCrm ? String(err.extra?.codice ?? `http_${err.codice}`) : codiceErrore(err) });
    }
  }
  return e;
}

/** Ritorna il codice di uscita: 0 ok, 1 documenti falliti in scrittura, 2 configurazione o schema non pronti. */
export async function esegui(opz: Opzioni, deps: Dipendenze): Promise<number> {
  const { out } = deps;
  const chi = await identita(deps.pool);
  out(`${NOME_SCRIPT}: ruolo ${chi.ruolo}, database ${chi.db}, modalità ${opz.scrivi ? 'SCRITTURA (dopo conferma)' : 'ANTEPRIMA (nessuna scrittura)'}`);
  const manca = await schemaPronto(deps.pool);
  if (manca) {
    out(`STOP: ${manca}`);
    return 2;
  }
  let c: Candidato[];
  try {
    c = await analizza(deps);
  } catch (e) {
    if (e instanceof ErroreConfigurazione) {
      out(`STOP: ${e.message} (servono per rileggere gli incassi)`);
      return 2;
    }
    throw e;
  }
  stampaAnteprima(out, c);
  const daSegnare = c.filter((x) => x.esito === 'da_segnare');
  if (!opz.scrivi) {
    out(daSegnare.length ? `Anteprima finita: nulla è stato scritto. Per segnare le ${daSegnare.length} fatture rilancia con --scrivi.` : 'Anteprima finita: nulla da segnare.');
    return 0;
  }
  if (!daSegnare.length) {
    out('Nulla da scrivere.');
    return 0;
  }
  if (!(await deps.conferma(`Segno come pagate ${daSegnare.length} fatture.`))) {
    out('Annullato: nulla è stato scritto.');
    return 0;
  }
  const e = await scrivi(deps.pool, c);
  out(`Scrittura finita: segnate ${e.segnate}, già registrate ${e.gia_registrate}, incasso registrato su fattura già pagata ${e.incasso_su_gia_pagata}, fallite ${e.fallite.length}.`);
  for (const f of e.fallite) out(`  id ${f.id}  fallita (${f.codice})`);
  try {
    await scriviAudit(deps.pool, {
      chi: `servizio:${NOME_SCRIPT}`,
      azione: 'pagamenti.storici_segnati',
      dettagli: { segnate: e.segnate, gia_registrate: e.gia_registrate, incasso_su_gia_pagata: e.incasso_su_gia_pagata, fallite: e.fallite.length },
    });
  } catch (err) {
    out(`Attenzione: registro delle attività non scritto (${codiceErrore(err)}); gli incassi sono comunque registrati.`);
  }
  out('Per controllo rilancia senza --scrivi: deve dire "da segnare pagate" assente.');
  return e.fallite.length ? 1 : 0;
}

/** Fonti reali dalle variabili d'ambiente (le stesse del servizio). Il segreto del webhook non serve: qui non si verificano firme. */
export function fontiDaEnv(env: Record<string, string | undefined>): Fonti {
  const f: Fonti = {};
  if (env.STRIPE_API_KEY) f.stripe = creaStripe(env.STRIPE_API_KEY, 'non-usato');
  if (env.GC_API_TOKEN) f.gc = creaGc(env.GC_API_URL || 'https://api.gocardless.com', env.GC_API_TOKEN);
  return f;
}

async function main(): Promise<number> {
  let opz: Opzioni | 'aiuto';
  try {
    opz = leggiArgomenti(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'argomenti non validi');
    return 2;
  }
  if (opz === 'aiuto') {
    console.log(AIUTO);
    return 0;
  }
  let pool: pg.Pool | undefined;
  try {
    pool = poolDaEnv(process.env);
    await attendiDb(pool);
    return await esegui(opz, { ...consoleReale(), pool, fonti: fontiDaEnv(process.env) });
  } catch (e) {
    console.error(e instanceof ErroreConfigurazione ? e.message : `errore (${codiceErrore(e)})`);
    return 2;
  } finally {
    await pool?.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();

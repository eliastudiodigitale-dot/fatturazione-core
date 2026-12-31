// Controllo giornaliero dei pagamenti incassati senza fattura. Postgres reale, Stripe e GoCardless finti a livello di rete (stessi client del servizio), dati FINTI.
import Stripe from 'stripe';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { creaArchivioAvvisi } from '../src/avvisi.js';
import { creaControlloPagamenti, type DepsControlloPagamenti } from '../src/controllo-pagamenti.js';
import { creaGc } from '../src/gocardless.js';
import { creaStripe } from '../src/stripe.js';
import { admin, poolApp, riservaTest, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});

const RETI = '901510121735';
const VISUAL = '90158195857';
const PII = ['Mario Rossi', 'mario.rossi@example.com', '123456', '1234.56', 'Villa Bianchi'];
const ORE = 3600_000;
const secondiFa = (ore: number) => Math.floor((Date.now() - ore * ORE) / 1000);

beforeEach(async () => {
  await svuota();
  // Il servizio lavora da un mese: senza, il controllo partirebbe da adesso.
  const dal = JSON.stringify({ attivo_dal: new Date(Date.now() - 30 * 24 * ORE).toISOString(), fallito_dal: null });
  await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('controllo-pagamenti.stripe', $1::jsonb), ('controllo-pagamenti.gocardless', $1::jsonb)`, [dal]);
});

const fattura = (id: string, o: Record<string, unknown> = {}, ore = 48) => ({
  id: `evt_${id}`,
  type: 'invoice.paid',
  created: secondiFa(ore),
  livemode: true,
  data: { object: { id, status: 'paid', total: 123456, customer_name: 'Mario Rossi', customer_email: 'mario.rossi@example.com', ...o } },
});
const pi = (id: string, o: Record<string, unknown> = {}) => ({
  id: `evt_${id}`,
  type: 'payment_intent.succeeded',
  created: secondiFa(48),
  livemode: true,
  data: { object: { id, amount_received: 123456, description: 'Villa Bianchi', ...o } },
});

interface Mondo {
  /** Eventi Stripe per account ('' = senza Stripe-Context). */
  eventi: Record<string, ReturnType<typeof fattura | typeof pi>[]>;
  piConFattura: string[];
  piInErrore?: string[];
  stripeStato?: number;
  senzaFine?: boolean;
  perPagina?: number;
  gc: { id: string; created_at: string; links: { payment: string } }[];
  pagamenti: Record<string, Record<string, unknown>>;
  gcStato?: number;
  giu?: boolean;
  chiamate: { metodo: string; url: string; ctx: string | null }[];
}
const mondo = (m: Partial<Mondo> = {}): Mondo => ({ eventi: {}, piConFattura: [], gc: [], pagamenti: {}, chiamate: [], ...m });

function fetchFinto(m: Mondo): typeof fetch {
  return (async (input: unknown, init?: { method?: string; headers?: Record<string, string> }) => {
    const u = new URL(String(input));
    const h = new Headers(init?.headers);
    m.chiamate.push({ metodo: init?.method ?? 'GET', url: u.pathname + u.search, ctx: h.get('stripe-context') });
    if (m.giu) throw new Error('rete giù mario.rossi@example.com');
    const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
    if (u.host === 'api.stripe.com') {
      if (m.stripeStato) return json({ error: { type: 'invalid_request_error', message: "The provided key 'rk_live_***abc' does not have the required permissions. Having the 'rak_event_read' permission would allow this request to continue." } }, m.stripeStato);
      if (u.pathname === '/v1/invoice_payments') {
        const id = u.searchParams.get('payment[payment_intent]')!;
        if (m.piInErrore?.includes(id)) return json({ error: { type: 'api_error', message: 'errore' } }, 500);
        return json({ object: 'list', data: m.piConFattura.includes(id) ? [{ id: 'inpay_1' }] : [], has_more: false });
      }
      const tutti = m.eventi[h.get('stripe-context') ?? ''] ?? [];
      const da = u.searchParams.get('starting_after');
      const inizio = da ? tutti.findIndex((e) => e.id === da) + 1 : 0;
      const n = m.perPagina ?? 100;
      const data = tutti.slice(inizio, inizio + n);
      return json({ object: 'list', data: m.senzaFine ? [{ ...fattura('in_x', { total: 0 }), id: `evt_${m.chiamate.length}` }] : data, has_more: m.senzaFine || inizio + n < tutti.length });
    }
    if (m.gcStato) return json({ error: {} }, m.gcStato);
    if (u.pathname === '/events') return json({ events: m.gc, meta: { cursors: { after: null } } });
    const pagamento = m.pagamenti[u.pathname.split('/').pop()!];
    return pagamento ? json({ payments: pagamento }) : json({ error: {} }, 404);
  }) as typeof fetch;
}

function controllo(m: Mondo, o: { account?: Record<string, string>; fonti?: ('stripe' | 'gocardless')[]; ora?: () => Date } = {}) {
  const account = o.account ?? { acct_A: RETI };
  const fonti = o.fonti ?? ['stripe'];
  const log: string[] = [];
  const scrivi = (obj: unknown, msg?: unknown) => void log.push(JSON.stringify([obj, msg]));
  const f = fetchFinto(m);
  const deps: DepsControlloPagamenti = {
    pool,
    log: { info: scrivi, warn: scrivi } as never,
    archivio: creaArchivioAvvisi(pool),
    tipo: 'fattura',
    ora: o.ora,
    ...(fonti.includes('stripe') ? { stripe: { api: creaStripe('sk_org_test_finta', 'whsec_finto', { httpClient: Stripe.createFetchHttpClient(f), maxNetworkRetries: 0 }), livemode: true, chiaveOrganizzazione: true, businessPerAccount: account } } : {}),
    ...(fonti.includes('gocardless') ? { gc: { api: creaGc('https://gc.finto', 'token', f), trigger: 'paid_out' as const, businessPredefinito: RETI } } : {}),
  };
  return { ...creaControlloPagamenti(deps), log };
}

const avvisi = async () => (await admin.query<{ codice: string; testo: string; business: string | null; gravita: string }>('SELECT codice, testo, business, gravita FROM avvisi ORDER BY id')).rows;
const documento = (ref: string, fonte = 'stripe') => riservaTest(pool, { ref, tipo: 'fattura', fonte, business: RETI, payload: { righe: [{ importo: 10 }] } });
const evento = (id: string, o: { elaborato?: boolean; oreFa?: number; raw?: unknown; fonte?: string } = {}) =>
  admin.query(`INSERT INTO eventi_ricevuti (fonte, evento_id, ricevuto_il, elaborato, raw) VALUES ($1, $2, now() - ($3::int * interval '1 hour'), $4, $5)`, [o.fonte ?? 'stripe', id, o.oreFa ?? 1, o.elaborato ?? false, JSON.stringify(o.raw ?? {})]);

describe('Stripe', () => {
  it('incasso con fattura: niente; senza: un avviso per attività, con id e data, senza dati personali; solo GET', async () => {
    await documento('stripe|in_ok|fattura');
    const m = mondo({ eventi: { acct_A: [fattura('in_ok'), fattura('in_manca'), pi('pi_manca'), pi('pi_abbonamento'), fattura('in_zero', { total: 0 }), fattura('in_test', {}, 48)] }, piConFattura: ['pi_abbonamento'] });
    m.eventi.acct_A!.at(-1)!.livemode = false;
    const c = controllo(m);
    expect(await c.giro()).toEqual({ stripe: { riuscito: true, senzaFattura: 2 } });
    const a = await avvisi();
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ codice: 'stripe_pagamenti_senza_fattura', gravita: 'errore', business: RETI });
    expect(a[0]!.testo).toMatch(/quanti: 2; .*in_manca del \d{4}-\d\d-\d\d \(evt_in_manca\), pi_manca del/);
    for (const escluso of ['in_ok', 'in_zero', 'pi_abbonamento', 'in_test']) expect(a[0]!.testo).not.toContain(escluso);
    for (const x of PII) expect(a[0]!.testo + c.log.join()).not.toContain(x);
    expect(m.chiamate.every((x) => x.metodo === 'GET' && x.ctx === 'acct_A')).toBe(true);
    const lista = new URL(m.chiamate[0]!.url, 'https://x').searchParams;
    expect(Number(lista.get('created[lte]'))).toBeLessThanOrEqual(secondiFa(2));
    expect(Number(lista.get('created[gte]'))).toBeGreaterThanOrEqual(secondiFa(14 * 24) - 5);
  });

  it('una conferma fallita non zittisce gli altri: i pagamenti certi si segnalano e il controllo risulta non riuscito', async () => {
    const m = mondo({ eventi: { acct_A: [pi('pi_rotto'), fattura('in_manca'), pi('pi_manca')] }, piInErrore: ['pi_rotto'] });
    expect(await controllo(m).giro()).toEqual({ stripe: { riuscito: false, senzaFattura: 2 } });
    const a = await avvisi();
    expect(a).toHaveLength(1);
    expect(a[0]!.testo).toContain('in_manca del');
    expect(a[0]!.testo).toContain('pi_manca del');
    expect(a[0]!.testo).not.toContain('pi_rotto');
    const s = await admin.query(`SELECT valore->>'fallito_dal' AS f FROM impostazioni WHERE chiave = 'controllo-pagamenti.stripe'`);
    expect(s.rows[0].f).not.toBeNull();
  });

  it('secondo giro (anche dopo un riavvio): nessuna ripetizione; solo i pagamenti nuovi fanno un altro avviso', async () => {
    const m = mondo({ eventi: { acct_A: [fattura('in_1')] } });
    await controllo(m).giro();
    await controllo(m).giro();
    expect(await avvisi()).toHaveLength(1);
    m.eventi.acct_A!.push(fattura('in_2'));
    await controllo(m).giro();
    const a = await avvisi();
    expect(a).toHaveLength(2);
    expect(a[1]!.testo).toContain('quanti: 1;');
    expect(a[1]!.testo).not.toContain('in_1 ');
  });

  it('evento in lavorazione: niente; in coda da oltre un giorno o già elaborato senza fattura: segnalato come già ricevuto', async () => {
    await evento('evt_in_coda');
    await evento('evt_in_vecchio', { oreFa: 30 });
    await evento('evt_in_fatto', { elaborato: true });
    await evento('evt_altro', { raw: { data: { object: { id: 'in_altro' } } } });
    await controllo(mondo({ eventi: { acct_A: [fattura('in_coda'), fattura('in_vecchio'), fattura('in_fatto'), fattura('in_altro')] } })).giro();
    const testo = (await avvisi()).map((a) => a.testo).join();
    expect(testo).toContain('evt_in_vecchio, già ricevuto');
    expect(testo).toContain('evt_in_fatto, già ricevuto');
    expect(testo).not.toContain('in_coda ');
    expect(testo).not.toContain('in_altro ');
  });

  it('due account: letti tutti e due, un avviso per attività; tanti pagamenti vanno in più avvisi', async () => {
    const m = mondo({ eventi: { acct_A: [fattura('in_a')], acct_B: Array.from({ length: 10 }, (_, i) => fattura(`in_b${i}`)) }, perPagina: 3 });
    expect(await controllo(m, { account: { acct_A: RETI, acct_B: VISUAL } }).giro()).toEqual({ stripe: { riuscito: true, senzaFattura: 11 } });
    const a = await avvisi();
    expect(a.map((x) => x.business)).toEqual([RETI, VISUAL, VISUAL]);
    expect(a[1]!.testo).toContain('quanti: 10;');
    expect(a[1]!.testo.length).toBeLessThan(1000);
    for (let i = 0; i < 10; i++) expect(a[1]!.testo + a[2]!.testo).toContain(`(evt_in_b${i})`);
    expect(m.chiamate.filter((x) => x.ctx === 'acct_B')).toHaveLength(4);
  });

  it('senza dati di partenza si parte dal primo controllo: gli incassi di prima non si segnalano', async () => {
    await admin.query('DELETE FROM impostazioni');
    const m = mondo({ eventi: { acct_A: [fattura('in_1')] } });
    expect(await controllo(m).giro()).toEqual({ stripe: { riuscito: true, senzaFattura: 0 } });
    expect(m.chiamate).toHaveLength(0);
    expect(await avvisi()).toEqual([]);
  });

  it('403: avviso con il nome del permesso, una volta sola, senza parti della chiave', async () => {
    const c = controllo(mondo({ stripeStato: 403 }));
    expect(await c.giro()).toEqual({ stripe: { riuscito: false, senzaFattura: 0 } });
    await c.giro();
    const a = await avvisi();
    expect(a).toHaveLength(1);
    expect(a[0]!.codice).toBe('controllo_pagamenti_permesso');
    expect(a[0]!.testo).toContain('Events, sola lettura (rak_event_read)');
    expect(a[0]!.testo + c.log.join()).not.toContain('rk_live');
  });

  it('rete giù: il primo giorno solo nel log, il secondo di fila un avviso; un giro riuscito azzera', async () => {
    const domani = () => new Date(Date.now() + 24 * ORE);
    const m = mondo({ giu: true });
    const c = controllo(m);
    expect(await c.giro()).toEqual({ stripe: { riuscito: false, senzaFattura: 0 } });
    await controllo(m).giro();
    expect(await avvisi()).toEqual([]);
    expect(c.log.join()).not.toContain('example.com');
    await controllo(m, { ora: domani }).giro();
    await controllo(m, { ora: domani }).giro();
    expect((await avvisi()).map((a) => a.codice)).toEqual(['controllo_pagamenti_non_riuscito']);
    await controllo(mondo(), { ora: domani }).giro();
    const s = await admin.query(`SELECT valore->>'fallito_dal' AS f FROM impostazioni WHERE chiave = 'controllo-pagamenti.stripe'`);
    expect(s.rows[0].f).toBeNull();
  });

  it('oltre il tetto di pagine il controllo non è riuscito', async () => {
    const m = mondo({ senzaFine: true });
    expect(await controllo(m).giro()).toEqual({ stripe: { riuscito: false, senzaFattura: 0 } });
    expect(m.chiamate).toHaveLength(20);
  });
});

describe('GoCardless', () => {
  const ev = (id: string) => ({ id: `EV${id}`, created_at: new Date(Date.now() - 48 * ORE).toISOString(), links: { payment: id } });
  const pagato = (o: Record<string, unknown> = {}) => ({ status: 'paid_out', amount: 123456, description: 'Villa Bianchi', ...o });

  it('segnala solo gli eventi paid_out senza fattura; solo GET; Stripe non configurato = non toccato', async () => {
    await documento('gocardless|PMok|fattura', 'gocardless');
    await evento('riconciliazione:PMcoda', { fonte: 'gocardless', raw: { links: { payment: 'PMcoda' } } });
    const m = mondo({ gc: [ev('PMok'), ev('PMmanca'), ev('PMcoda'), ev('PMzero'), ev('PMstornato')], pagamenti: { PMmanca: pagato({ metadata: { business: VISUAL } }), PMzero: pagato({ amount: 0 }), PMstornato: pagato({ status: 'charged_back' }) } });
    const c = controllo(m, { fonti: ['gocardless'] });
    expect(await c.giro()).toEqual({ gocardless: { riuscito: true, senzaFattura: 1 } });
    await c.giro();
    const a = await avvisi();
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ codice: 'gc_pagamenti_senza_fattura', business: VISUAL });
    expect(a[0]!.testo).toMatch(/PMmanca del .*\(EVPMmanca\)/);
    for (const x of PII) expect(a[0]!.testo + c.log.join()).not.toContain(x);
    expect(m.chiamate.every((x) => x.metodo === 'GET')).toBe(true);
    expect(m.chiamate[0]!.url).toContain('resource_type=payments&action=paid_out');
  });

  it('404 su un pagamento: gli altri si segnalano comunque e il controllo risulta non riuscito', async () => {
    const m = mondo({ gc: [ev('PMsparito'), ev('PMmanca')], pagamenti: { PMmanca: pagato() } });
    expect(await controllo(m, { fonti: ['gocardless'] }).giro()).toEqual({ gocardless: { riuscito: false, senzaFattura: 1 } });
    const a = await avvisi();
    expect(a.map((x) => x.codice)).toEqual(['gc_pagamenti_senza_fattura']);
    expect(a[0]!.testo).toContain('PMmanca del');
    expect(a[0]!.testo).not.toContain('PMsparito');
  });

  it('403: avviso di permesso; l’altra fonte va avanti', async () => {
    const m = mondo({ gcStato: 403, eventi: { acct_A: [fattura('in_1')] } });
    expect(await controllo(m, { fonti: ['stripe', 'gocardless'] }).giro()).toEqual({ stripe: { riuscito: true, senzaFattura: 1 }, gocardless: { riuscito: false, senzaFattura: 0 } });
    expect((await avvisi()).map((a) => a.codice)).toEqual(['stripe_pagamenti_senza_fattura', 'controllo_pagamenti_permesso']);
  });

  it('nessuna fonte configurata: nessuna chiamata e nessun avviso', async () => {
    const m = mondo();
    expect(await controllo(m, { fonti: [] }).giro()).toEqual({});
    expect(m.chiamate).toHaveLength(0);
    expect(await avvisi()).toEqual([]);
  });
});

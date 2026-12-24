// Flusso dei dati in transito (#81, #82, #83): archivio in RAM tra riserva e task, rilettura da Stripe e GoCardless dopo un riavvio,
// task minima con avviso se il dato non c'è più, controllo dell'attività, fattura nella stessa task della proforma. Nel DB mai dati del cliente.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { cambiaStato, refConversione } from '../src/documenti.js';
import { elaboratoreGc, type GcApi } from '../src/gocardless.js';
import { elaboratoreStripe, type StripeApi } from '../src/stripe.js';
import { ArchivioTransito, transitoProcesso } from '../src/transito.js';
import { giroWorker, type DepsWorker } from '../src/worker.js';
import { AUTH, ClickUpFinto, admin, bustaClickup, cfgTest, costruisci, notificheFinte, poolApp, logMuto, riservaTest, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const FONTI_INTERNE = ['clickup', 'dashboard', 'stripe', 'gocardless'];
const nuovoArchivio = () => new ArchivioTransito({ pulizieMs: 0 });
const BUS = '901510121735';
const payloadDi = async (ref: string) => (await admin.query(`SELECT payload FROM documenti WHERE ref = $1`, [ref])).rows[0]?.payload as Record<string, unknown> | undefined;
const nDoc = async () => (await admin.query(`SELECT count(*)::int AS n FROM documenti`)).rows[0].n as number;
const depsW = (api: ClickUpFinto, extra: Partial<DepsWorker> = {}) => ({ pool, api, cfg: cfgTest().clickup!, log: logMuto, ...extra, notif: notificheFinte() });

const fatturaStripe = { id: 'in_1', status: 'paid', amount_paid: 2900, total: 2900, currency: 'eur', customer_name: 'Cliente Stripe', customer_email: 'c@example.com', lines: { data: [{ description: 'Abbonamento', amount: 2900 }], has_more: false } };
const stripeApi = (): StripeApi => ({
  verifica: (() => ({})) as never,
  fattura: async () => fatturaStripe,
  paymentIntent: async () => ({}),
  piHaFattura: async () => false,
  righeFattura: async () => [],
  clienteDaCharge: async () => ({ nome: 'Cliente Stripe', email: 'c@example.com' }),
  businessDaProdotto: async () => undefined,
});
const invoicePaid = (business: string, evId = 'evt_1') => ({
  id: evId, type: 'invoice.paid', livemode: true, created: 1_700_000_999,
  data: { object: { ...fatturaStripe, metadata: { business }, status_transitions: { paid_at: 1_700_000_000 } } },
});

describe('Stripe: dati in transito', () => {
  it('nel DB solo id tecnici e totale; cliente e righe stanno nell archivio in RAM, che il worker svuota a task creata', async () => {
    const transito = nuovoArchivio();
    const el = elaboratoreStripe({ pool, api: stripeApi(), tipo: 'fattura', log: logMuto, notif: notificheFinte(), livemode: true, transito });
    expect(await el(invoicePaid(BUS))).toBe('fatto');
    const ref = 'stripe|in_1|fattura';
    expect(JSON.stringify(await payloadDi(ref))).not.toMatch(/Cliente Stripe|c@example\.com|Abbonamento/);
    expect((await admin.query(`SELECT totale::text AS t FROM documenti WHERE ref = $1`, [ref])).rows[0].t).toBe('29.00');
    expect(transito.leggi(ref)?.cliente).toMatchObject({ nome: 'Cliente Stripe', email: 'c@example.com' });

    const api = new ClickUpFinto();
    expect(await giroWorker(depsW(api, { transito }), FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(api.task.size).toBe(1);
    expect([...api.task.values()][0]!.t!.nome).toMatch(/Cliente Stripe/);
    expect(transito.ha(ref)).toBe(false); // fine procedura: cancellato
    transito.chiudi();
  });

  it('dopo un riavvio (archivio vuoto) il worker rilegge da Stripe: task completa, nessun avviso, stesso numero', async () => {
    const el = elaboratoreStripe({ pool, api: stripeApi(), tipo: 'fattura', log: logMuto, notif: notificheFinte(), livemode: true, transito: nuovoArchivio() });
    await el(invoicePaid(BUS));
    const vuoto = nuovoArchivio(); // processo nuovo: la chiave e i dati di prima non ci sono più
    const api = new ClickUpFinto();
    const d = depsW(api, { transito: vuoto, stripe: stripeApi() });
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect([...api.task.values()][0]!.t!.nome).toMatch(/^Fattura 1\/\d{4} - Cliente Stripe$/);
    expect(d.notif.lista.map((n) => n.codice)).not.toContain('documento_task_minima');
    vuoto.chiudi();
  });

  it('dopo un riavvio con Stripe che non risponde: task minima, avviso, il numero non si blocca né si libera (#4, #6)', async () => {
    const el = elaboratoreStripe({ pool, api: stripeApi(), tipo: 'fattura', log: logMuto, notif: notificheFinte(), livemode: true, transito: nuovoArchivio() });
    await el(invoicePaid(BUS));
    const rotta: StripeApi = { ...stripeApi(), fattura: async () => { throw new Error('rete'); } };
    const vuoto = nuovoArchivio();
    const api = new ClickUpFinto();
    const d = depsW(api, { transito: vuoto, stripe: rotta });
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect([...api.task.values()][0]!.t!.nome).toMatch(/^Fattura 1\/\d{4}$/);
    expect(d.notif.lista.find((n) => n.codice === 'documento_task_minima')?.dettagli).toMatchObject({ motivo: 'rilettura_fallita' });
    expect((await admin.query(`SELECT numero, stato FROM documenti`)).rows).toEqual([{ numero: 1, stato: 'creato' }]);
    vuoto.chiudi();
  });

  it('attività sconosciuta o archiviata: nessun documento, nessun numero, avviso e l evento resta da ritentare', async () => {
    const notif = notificheFinte();
    const el = elaboratoreStripe({ pool, api: stripeApi(), tipo: 'fattura', log: logMuto, notif, livemode: true, transito: nuovoArchivio() });
    await expect(el(invoicePaid('refuso.it'))).rejects.toMatchObject({ codice: 'stripe_business_non_attivo' });
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = '900000000001'`);
    await expect(el(invoicePaid('900000000001', 'evt_2'))).rejects.toMatchObject({ codice: 'stripe_business_non_attivo' });
    expect(await nDoc()).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM contatori`)).rows[0].n).toBe(0);
  });
});

describe('GoCardless: dati in transito', () => {
  const gcApi = (): GcApi => ({
    pagamento: async (id) => ({ id, status: 'paid_out', currency: 'EUR', amount: 5000, charge_date: '2026-04-03', description: 'Rata', metadata: { business: '90158195857' }, links: { mandate: 'MD1' } }),
    mandato: async () => ({ links: { customer: 'CU1' } }),
    cliente: async () => ({ id: 'CU1', given_name: 'Anna', family_name: 'Bianchi', email: 'a@example.com' }),
    abbonamento: async () => ({ metadata: {} }),
    pagamentiPerStato: async () => [],
  });
  const ev = { id: 'EV1', resource_type: 'payments', action: 'paid_out', created_at: '2026-04-07T09:30:00.000Z', links: { payment: 'PM1' } };

  it('nel DB nessun dato del cliente; dopo un riavvio il worker rilegge da GoCardless', async () => {
    const el = elaboratoreGc({ pool, api: gcApi(), tipo: 'fattura', trigger: 'paid_out', notif: notificheFinte(), transito: nuovoArchivio() });
    expect(await el(ev)).toBe('fatto');
    const ref = 'gocardless|PM1|fattura';
    expect(JSON.stringify(await payloadDi(ref))).not.toMatch(/Anna|Bianchi|a@example\.com|Rata/);
    const vuoto = nuovoArchivio();
    const api = new ClickUpFinto();
    const d = depsW(api, { transito: vuoto, gc: gcApi() });
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect([...api.task.values()][0]!.t!.nome).toMatch(/Anna Bianchi/);
    expect(d.notif.lista.map((n) => n.codice)).not.toContain('documento_task_minima');
    vuoto.chiudi();
  });

  it('attività archiviata: rifiuto gc_business_non_attivo, nessun documento', async () => {
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = '90158195857'`);
    const el = elaboratoreGc({ pool, api: gcApi(), tipo: 'fattura', trigger: 'paid_out', notif: notificheFinte(), transito: nuovoArchivio() });
    await expect(el(ev)).rejects.toMatchObject({ codice: 'gc_business_non_attivo' });
    expect(await nDoc()).toBe(0);
  });
});

describe('worker senza dati: task minima', () => {
  it('documento n8n riservato senza dati in RAM: task minima, un avviso, numero intatto', async () => {
    await riservaTest(pool, { ref: 'p1|fattura|unica', tipo: 'fattura', fonte: 'clickup', business: BUS, payload: { righe: [{ importo: 10 }], dati_fonte: { clickup: { task_progetto_id: 'p1', campo_relationship_id: 'campo-rel' } } } });
    const api = new ClickUpFinto();
    const d = depsW(api, { transito: nuovoArchivio() });
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(d.notif.lista.filter((n) => n.codice === 'documento_task_minima')).toHaveLength(1);
    expect([...api.task.values()][0]!.collegati).toEqual(['p1']); // il collegamento al progetto c'è comunque (id tecnici nel payload)
    expect((await admin.query(`SELECT numero, stato FROM documenti`)).rows).toEqual([{ numero: 1, stato: 'creato' }]);
  });
});

describe('POST /v1/documenti: controllo dell attività per fonte', () => {
  const dashboard = (business: string) => ({ ...bustaClickup('p9'), fonte: 'dashboard', ref: 'dashboard|9|fattura', business, dati_fonte: undefined });
  it('fonte dashboard con attività inventata: 400 business_non_valido, nessun documento', async () => {
    const { app } = await costruisci({ pool });
    const r = await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.dashboard, payload: dashboard('refuso.it') });
    expect(r.statusCode).toBe(400);
    expect(r.json().codice).toBe('business_non_valido');
    expect(await nDoc()).toBe(0);
    const ok = await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.dashboard, payload: dashboard(BUS) });
    expect(ok.statusCode).toBe(200);
    expect(await nDoc()).toBe(1);
    await app.close();
  });

  it('fonte clickup (n8n) con alias vecchio: 422, nessun documento (#192)', async () => {
    const { app } = await costruisci({ pool });
    const r = await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: { ...bustaClickup('p8'), business: 'reti.gazzolaelia.it' } });
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('business_non_valido');
    expect(await nDoc()).toBe(0);
    await app.close();
  });

  it('il documento riservato dalla rotta non contiene dati del cliente, e un nuovo invio con gli stessi dati è idempotente', async () => {
    const { app } = await costruisci({ pool });
    const b = bustaClickup('p7');
    const a = await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: b });
    const c = await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: b });
    expect(a.statusCode).toBe(200);
    expect(c.json().numero).toBe(a.json().numero);
    expect(JSON.stringify(await payloadDi(b.ref))).not.toMatch(/Mario|mario\.rossi|Progetto/);
    const diverso = await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: { ...b, righe: [{ descrizione: 'Altro', importo: 5 }] } });
    expect(diverso.statusCode).toBe(409);
    expect(diverso.json().codice).toBe('ref_con_dati_diversi');
    await app.close();
  });
});

describe('POST /v1/documenti/:ref/stato: pulizia dell archivio', () => {
  it('riserva da busta n8n (dati in RAM), poi stato creato: i dati spariscono; con un altro stato non riservato idem', async () => {
    const { app } = await costruisci({ pool });
    const b = bustaClickup('p5');
    expect((await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: b })).statusCode).toBe(200);
    expect(transitoProcesso.ha(b.ref)).toBe(true);
    const url = `/v1/documenti/${encodeURIComponent(b.ref)}/stato`;
    const r = await app.inject({ method: 'POST', url, headers: AUTH.n8n, payload: { a_stato: 'creato', clickup_task_id: 't1' } });
    expect(r.statusCode).toBe(200);
    expect(transitoProcesso.ha(b.ref)).toBe(false);
    await app.close();
  });
});

describe('worker: task già esistente senza dati in RAM', () => {
  it('con la scheda cliente configurata e i dati persi: la task non si ricrea e arriva un avviso sul collegamento', async () => {
    await riservaTest(pool, { ref: 'p1|fattura|unica', tipo: 'fattura', fonte: 'clickup', business: BUS, payload: { righe: [{ importo: 10 }], dati_fonte: { clickup: { task_progetto_id: 'p1', campo_relationship_id: 'campo-rel' } } } });
    const anno = new Date().getFullYear();
    const api = new ClickUpFinto();
    api.opzioni = [...api.opzioni, { id: 'campo-cliente', name: 'cliente-rif', type: 'tasks', options: [] }];
    await api.creaTask('lista-fatture', { nome: 'x', descrizione: '', campi: [{ id: 'campo-chiave', value: `fattura|${anno}|1` }] });
    const cfg = cfgTest({ CLICKUP_CAMPO_CLIENTE_ID: 'campo-cliente' }).clickup!;
    const d = { ...depsW(api, { transito: nuovoArchivio() }), cfg };
    expect(cfg.campi.cliente).toBe('campo-cliente');
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(api.task.size).toBe(1);
    expect(d.notif.lista.map((n) => n.codice)).toEqual(['documento_cliente_non_collegato']);
    expect(d.notif.lista.map((n) => n.codice)).not.toContain('documento_task_minima');
  });
});

describe('fattura nella stessa task della proforma (#31, #83)', () => {
  it('il worker trasforma la task della proforma: nessuna task nuova, chiave aggiunta per ultima, ripetibile senza effetti', async () => {
    const api = new ClickUpFinto();
    const idTask = await api.creaTask('lista-proforme', { nome: 'PF', descrizione: '', campi: [{ id: 'campo-chiave', value: `proforma|2026|16` }] });
    const pf = await riservaTest(pool, { ref: 'dashboard|1|proforma', tipo: 'proforma', fonte: 'dashboard', business: BUS, payload: { righe: [{ importo: 100 }] } });
    await cambiaStato(pool, pf.ref, 'creato', { clickupTaskId: idTask });
    const fatt = await riservaTest(pool, { ref: refConversione(pf.id), tipo: 'fattura', fonte: 'dashboard', business: BUS, payload: { righe: [{ importo: 100 }] } });
    const d = depsW(api, { transito: nuovoArchivio() });
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(api.task.size).toBe(1); // la stessa task
    const chiave = api.task.get(idTask)!.chiave!;
    expect(chiave).toMatch(/^proforma\|\d+\|\d+ fattura\|\d+\|\d+$/);
    const impostati = api.campiImpostati.map((c) => c.campoId);
    expect(impostati.slice(0, 3)).toEqual(['campo-nr-f', 'campo-flag-f', 'campo-tot-f']);
    expect(impostati.at(-1)).toBe('campo-chiave'); // la chiave per ultima: un\'interruzione si ripete da capo
    expect((await admin.query(`SELECT clickup_task_id, stato FROM documenti WHERE id = $1`, [fatt.id])).rows[0]).toEqual({ clickup_task_id: idTask, stato: 'creato' });
  });

  it('se la task della proforma non c è ancora, la fattura resta riservata e si riprova al giro dopo', async () => {
    const pf = await riservaTest(pool, { ref: 'dashboard|1|proforma', tipo: 'proforma', fonte: 'dashboard', business: BUS, payload: { righe: [{ importo: 100 }] } });
    await riservaTest(pool, { ref: refConversione(pf.id), tipo: 'fattura', fonte: 'dashboard', business: BUS, payload: { righe: [{ importo: 100 }] } });
    const api = new ClickUpFinto();
    const d = depsW(api, { transito: nuovoArchivio() });
    // Ordine del giro: anno, tipo, numero (fattura prima di proforma). La fattura non trova la task della proforma e resta riservata; la proforma crea la sua.
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect((await admin.query(`SELECT tipo, stato FROM documenti ORDER BY tipo`)).rows).toEqual([{ tipo: 'fattura', stato: 'riservato' }, { tipo: 'proforma', stato: 'creato' }]);
    // Al giro dopo la task della proforma c'è: la fattura la trasforma, nessuna task nuova.
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(api.task.size).toBe(1);
  });
});

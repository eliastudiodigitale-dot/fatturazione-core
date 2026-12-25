// Fattura scritta a mano sulla task di una proforma (caso reale: chiave proforma 17, nr-fattura 9, contatore 8): l'avvio si blocca e nessuna strada
// riserva un numero di fattura finché il contatore non è riallineato. Postgres reale; ClickUp finto. Dati FINTI.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { controlloContatori, type CampiAssenti } from '../src/blocco.js';
import { campiFacoltativiVerificati, campiNumerazioneAssenti, trova } from '../src/clickup-campi.js';
import { ErroreCodaClickUpPiena, infoTask } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { creaControlloFatture } from '../src/fattura-controllo.js';
import { opDaApi } from '../src/fattura-sdi.js';
import { elaboratoreGc, type GcApi } from '../src/gocardless.js';
import { riconcilia } from '../src/riconciliazione.js';
import { creaStripe, elaboratoreStripe, type StripeApi } from '../src/stripe.js';
import { AUTH, CAMPI_CONFIGURATI, ClickUpFinto, admin, bustaClickup, cfgTest, costruisci, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const ANNO = Number(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date()));
const LISTA = 'lista-unica';
const UNICA = { CLICKUP_LIST_ID_FATTURA: LISTA, CLICKUP_LIST_ID_PROFORMA: LISTA };
const cfg = cfgTest(UNICA);
const listId = { fattura: LISTA, proforma: LISTA };

const contatori = (fattura: number) =>
  admin.query(`INSERT INTO contatori(anno, tipo, ultimo) VALUES ($1, 'fattura', $2), ($1, 'proforma', 17) ON CONFLICT (anno, tipo) DO UPDATE SET ultimo = EXCLUDED.ultimo`, [ANNO, fattura]);
const documenti = async () => (await admin.query(`SELECT ref, numero, tipo FROM documenti ORDER BY id`)).rows as { ref: string; numero: number; tipo: string }[];
const ultimoFattura = async () => (await admin.query(`SELECT ultimo FROM contatori WHERE tipo = 'fattura'`)).rows[0]?.ultimo;

/** La task del caso reale, nelle due letture: `elencaTask` (avvio, riconciliazione) e `elencaTaskCrm` (controllo prima della riserva). */
function casoReale(finto = new ClickUpFinto()) {
  const chiave = `proforma|${ANNO}|17`;
  finto.task.set('T17', {
    lista: LISTA,
    chiave,
    collegati: [],
    numeri: [
      { tipo: 'proforma', anno: ANNO, numero: 17 },
      { tipo: 'fattura', anno: ANNO, numero: 9 },
    ],
  });
  finto.aggiungiCrm(LISTA, { id: 'T17', nome: 'F-lavoro', stato: { nome: 'completato', tipo: 'custom' }, campi: { 'campo-chiave': chiave, 'campo-anno': String(ANNO), 'campo-nr-p': '17', 'campo-nr-f': '9', 'campo-flag-f': 'true' } });
  return finto;
}
const controlloDi = (finto: ClickUpFinto, notif = notificheFinte()) => creaControlloFatture({ pool, notif, cu: cfg.clickup!, ops: opDaApi(finto) });

describe('lettura dei numeri: chiave più campi', () => {
  const campi = { ...cfg.clickup!.campi, dataFattura: 'campo-df' };
  const numeri = (cf: Record<string, unknown>) => infoTask({ id: 'x', custom_fields: Object.entries(cf).map(([id, value]) => ({ id, value })) }, campi).numeri;

  it('chiave della proforma e nr-fattura a mano: entrambi, senza doppioni', () => {
    expect(numeri({ 'campo-chiave': 'proforma|2026|17', 'campo-anno': 2026, 'campo-nr-p': 17, 'campo-flag-p': true, 'campo-nr-f': 9, 'campo-flag-f': true })).toEqual([
      { tipo: 'proforma', anno: 2026, numero: 17 },
      { tipo: 'fattura', anno: 2026, numero: 9 },
    ]);
  });

  it('l’anno della fattura scritta a mano è quello di d-fattura, non quello della proforma; la chiave vale sui campi', () => {
    const gennaio = String(Date.UTC(2027, 0, 10));
    expect(numeri({ 'campo-chiave': 'proforma|2026|17', 'campo-anno': 2026, 'campo-nr-f': 2, 'campo-flag-f': true, 'campo-df': gennaio })).toEqual([
      { tipo: 'proforma', anno: 2026, numero: 17 },
      { tipo: 'fattura', anno: 2027, numero: 2 },
    ]);
    expect(numeri({ 'campo-chiave': 'proforma|2026|17 fattura|2027|2', 'campo-anno': 2026, 'campo-nr-f': 2, 'campo-flag-f': true })).toHaveLength(2);
  });
});

describe('avvio e riconciliazione', () => {
  it('contatore 8 e nr-fattura 9: avvio bloccato; a 9 si sblocca e il prossimo è 10', async () => {
    const finto = casoReale();
    await contatori(8);
    expect(await controlloContatori(pool, { api: finto, listId })).toEqual([`contatore ${ANNO}|fattura = 8 < massimo trovato 9`]);
    await contatori(9);
    expect(await controlloContatori(pool, { api: finto, listId })).toEqual([]);
    const { app } = await costruisci({ pool, cfg, clickup: finto });
    const r = await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: bustaClickup('P1') });
    expect(r.json().numero).toBe(10);
    await app.close();
  });

  it('proforma in chiave e fattura a mano sulla stessa task: nessuna collisione; lo stesso numero dato anche dal servizio sì', async () => {
    const finto = casoReale();
    const riconc = () => riconcilia({ pool, notif: notificheFinte(), log: logMuto, riservatoMaxOre: 24, clickup: { pool, api: finto, cfg: cfg.clickup!, log: logMuto, notif: notificheFinte() } });
    const prima = await riconc();
    expect(prima.collisioni).toEqual([]);
    expect(prima.taskDoppie).toEqual([]);
    finto.task.set('TS', { lista: LISTA, chiave: `fattura|${ANNO}|9`, collegati: [] });
    expect((await riconc()).collisioni).toEqual([`fattura|${ANNO}|9`]);
  });
});

describe('POST /v1/documenti', () => {
  const post = (app: Awaited<ReturnType<typeof costruisci>>['app'], payload: unknown) => app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: payload as object });

  it('fattura: 409 col contatore indietro e nessun numero; la proforma non cambia; una ref già riservata resta idempotente', async () => {
    const finto = new ClickUpFinto();
    await contatori(8);
    const { app, notif } = await costruisci({ pool, cfg, clickup: finto });
    expect((await post(app, bustaClickup('GIA'))).json().numero).toBe(9);
    casoReale(finto);
    await contatori(8);
    const r = await post(app, bustaClickup('NUOVA'));
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('contatore_indietro');
    expect(await ultimoFattura()).toBe(8);
    expect(notif.lista.map((n) => n.codice)).toContain('contatore');
    expect((await post(app, bustaClickup('GIA'))).json().numero).toBe(9);
    expect((await post(app, bustaClickup('PF', { tipo: 'proforma' }))).json().numero).toBe(18);
    await app.close();
  });

  it('ClickUp che non si legge: 502, nessun numero, avviso senza dati', async () => {
    const finto = new ClickUpFinto();
    finto.giu = true;
    const { app, notif } = await costruisci({ pool, cfg, clickup: finto });
    const r = await post(app, bustaClickup('P1'));
    expect(r.statusCode).toBe(502);
    expect(await documenti()).toEqual([]);
    expect(notif.lista.map((n) => n.codice)).toEqual(['fattura_controllo_clickup_fallito']);
    expect(JSON.stringify(notif.lista)).toContain('clickup_non_disponibile');
    expect(JSON.stringify(notif.lista)).not.toContain('Rossi');
    await app.close();
  });

  it('coda ClickUp piena: la causa nell’avviso è il suo codice', async () => {
    const finto = new ClickUpFinto();
    finto.campiLista = async () => {
      throw new ErroreCodaClickUpPiena();
    };
    const notif = notificheFinte();
    await expect(controlloDi(finto, notif)()).rejects.toThrow();
    expect(JSON.stringify(notif.lista)).toContain('coda_clickup_piena');
  });

  it('campo nr-fattura non trovato: causa propria nell’avviso', async () => {
    const notif = notificheFinte();
    const controllo = creaControlloFatture({ pool, notif, cu: cfgTest({ ...UNICA, CLICKUP_CAMPO_NUMERO_FATTURA_ID: '' }).clickup!, ops: opDaApi(new ClickUpFinto()) });
    await expect(controllo()).rejects.toThrow();
    expect(JSON.stringify(notif.lista)).toContain('campo_nr_fattura_mancante');
  });

  it('campo nr-fattura non trovato nella lista: nessun numero', async () => {
    const { app } = await costruisci({ pool, cfg: cfgTest({ ...UNICA, CLICKUP_CAMPO_NUMERO_FATTURA_ID: '' }), clickup: new ClickUpFinto() });
    expect((await post(app, bustaClickup('P1'))).statusCode).toBe(502);
    expect(await documenti()).toEqual([]);
    await app.close();
  });
});

describe('portale: Nuova fattura e Converti', () => {
  const SEGRETO = 's'.repeat(40);
  const URL_BASE = 'https://gestione.example.org';
  const conPortale = cfgTest({
    ...UNICA,
    KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
    KEYCLOAK_CLIENT_ID: 'gestione',
    KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
    DASHBOARD_SESSION_SECRET: SEGRETO,
    DASHBOARD_URL_BASE: URL_BASE,
  });
  const adesso = Math.floor(Date.now() / 1000);
  const headers = {
    cookie: `__Host-dash_sess=${firma({ sub: 'owner', nome: 'owner', email: 'owner@example.org', ruoli: ['owner'], business: null, exp: adesso + 3600, auth_time: adesso - 30 }, SEGRETO)}`,
    'x-richiesta': 'portale',
    origin: URL_BASE,
  };
  const corpo = { cliente: { nome: 'Mario Rossi' }, righe: [{ descrizione: 'Lavoro', importo: 100 }] };
  const monta = (finto: ClickUpFinto) => costruisci({ pool, cfg: conPortale, clickup: finto });
  type M = Awaited<ReturnType<typeof monta>>;
  const nuova = (m: M, id: string, tipo: 'fattura' | 'proforma') =>
    m.app.inject({ method: 'POST', url: '/dashboard/api/documenti', headers, payload: { ...corpo, id_richiesta: id, tipo, business: '901510121735' } });
  const converti = (m: M, ref: string) => m.app.inject({ method: 'POST', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}/converti`, headers, payload: corpo });

  it('Nuova fattura: 409 col contatore indietro; il ritentativo di una già emessa passa', async () => {
    const finto = new ClickUpFinto();
    const m = await monta(finto);
    expect((await nuova(m, 'richiesta-gia', 'fattura')).json().numero).toBe(1);
    casoReale(finto);
    const r = await nuova(m, 'richiesta-nuova', 'fattura');
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('contatore_indietro');
    expect((await nuova(m, 'richiesta-gia', 'fattura')).json()).toMatchObject({ numero: 1, nuovo: false });
    expect(await documenti()).toHaveLength(1);
    await m.app.close();
  });

  it('Nuova fattura con ClickUp giù: 502 e nessun numero; la proforma non è toccata dal controllo', async () => {
    const finto = new ClickUpFinto();
    finto.giu = true;
    const m = await monta(finto);
    expect((await nuova(m, 'richiesta-giu', 'fattura')).statusCode).toBe(502);
    expect(await documenti()).toEqual([]);
    expect((await nuova(m, 'richiesta-pf', 'proforma')).json().numero).toBe(1);
    await m.app.close();
  });

  it('Converti: la task della proforma con nr-fattura non ne riceve un secondo, neanche col contatore allineato; senza, si converte', async () => {
    const m = await monta(casoReale());
    await contatori(9);
    const pf = (await nuova(m, 'richiesta-pf', 'proforma')).json();
    await admin.query(`UPDATE documenti SET clickup_task_id = 'T17' WHERE ref = $1`, [pf.ref]);
    const r = await converti(m, pf.ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('numero_gia_nella_task');
    const busta = { ...bustaClickup('P9'), rif_proforma: pf.ref };
    expect((await m.app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: busta })).json().codice).toBe('numero_gia_nella_task');
    expect(await ultimoFattura()).toBe(9);
    await admin.query(`UPDATE documenti SET clickup_task_id = NULL WHERE ref = $1`, [pf.ref]);
    expect((await converti(m, pf.ref)).json().numero).toBe(10);
    await m.app.close();
  });

  it('Converti: nr-fattura 0 sulla task della proforma non è un numero', async () => {
    const finto = casoReale();
    const m = await monta(finto);
    await contatori(9);
    const pf = (await nuova(m, 'richiesta-pf0', 'proforma')).json();
    finto.aggiungiCrm(LISTA, { id: 'T0', nome: 'F-zero', stato: { nome: 'pf inviata', tipo: 'custom' }, campi: { 'campo-nr-f': '0' } });
    await admin.query(`UPDATE documenti SET clickup_task_id = 'T0' WHERE ref = $1`, [pf.ref]);
    expect((await converti(m, pf.ref)).json().numero).toBe(10);
    await m.app.close();
  });
});

describe('pagamenti Stripe e GoCardless', () => {
  const stripe = creaStripe(ENV_TEST.STRIPE_API_KEY!, ENV_TEST.STRIPE_WEBHOOK_SECRET!);
  const sApi: StripeApi = {
    verifica: stripe.verifica,
    fattura: async () => ({}), paymentIntent: async () => ({}), piHaFattura: async () => false, righeFattura: async () => [],
    clienteDaCharge: async () => ({ nome: 'Cliente Carta' }),
    businessDaProdotto: async () => undefined,
  };
  const gc: GcApi = {
    pagamento: async (id) => ({ id, status: 'confirmed', currency: 'EUR', amount: 4900, description: 'Rata', metadata: { business: '90158195857' }, links: { mandate: 'MD1' } }),
    mandato: async () => ({ links: { customer: 'CU1' }, metadata: {} }),
    cliente: async () => ({ id: 'CU1', given_name: 'Anna', family_name: 'Bianchi', metadata: {} }),
    abbonamento: async () => ({ metadata: {} }),
    pagamentiPerStato: async () => [],
  };
  const invoice = (id: string, evento = `evt_${id}`) =>
    JSON.stringify({ id: evento, type: 'invoice.paid', livemode: true, data: { object: { id, status: 'paid', currency: 'eur', total: 2900, amount_paid: 2900, metadata: { business: '901510121735' }, lines: { data: [{ description: 'Piano', amount: 2900 }], has_more: false } } } });
  const gcEvento = JSON.stringify({ events: [{ id: 'EV1', resource_type: 'payments', action: 'confirmed', links: { payment: 'PM1' } }] });

  async function monta(finto: ClickUpFinto) {
    const notif = notificheFinte();
    const controlloFatture = controlloDi(finto, notif);
    const c = cfg.stripe!;
    const s = await costruisci({
      pool,
      cfg,
      stripe: sApi,
      elaboratori: {
        stripe: elaboratoreStripe({ pool, api: sApi, tipo: 'fattura', log: logMuto, notif, livemode: c.livemode, businessPredefinito: c.businessPredefinito, controlloFatture }),
        gocardless: elaboratoreGc({ pool, api: gc, tipo: 'fattura', trigger: 'confirmed', notif, controlloFatture }),
      },
    });
    // Senza `setImmediate` del webhook: gli eventi si registrano e si elaborano qui, uno alla volta.
    const invia = async (fonte: 'stripe' | 'gocardless', corpo: string) => {
      const b = JSON.parse(corpo) as { id?: string; events?: { id: string }[] };
      const ev = fonte === 'stripe' ? b : b.events![0]!;
      const id = await s.eventi.registra(fonte, ev.id!, ev);
      return s.eventi.elabora(id!);
    };
    return { ...s, avvisi: notif, invia };
  }

  it('contatore 8 e fattura 9 a mano: non emettono e gli eventi restano in coda; a 9 il prossimo è 10', async () => {
    const m = await monta(casoReale());
    await contatori(8);
    expect(await m.invia('stripe', invoice('in_1'))).toBe('riprova');
    expect(await m.invia('gocardless', gcEvento)).toBe('riprova');
    expect(await documenti()).toEqual([]);
    expect(await ultimoFattura()).toBe(8);
    // Il rifiuto lo avvisa il registro eventi, il contatore il controllo.
    expect(m.notif.lista.filter((n) => n.codice === 'fattura_numero_non_verificato')).toHaveLength(2);
    expect(m.avvisi.lista.map((n) => n.codice)).toContain('contatore');
    expect(JSON.stringify([m.avvisi.lista, m.notif.lista])).not.toMatch(/Anna|Bianchi|Cliente/);
    await contatori(9);
    expect(await m.eventi.riprendi()).toBe(2);
    expect((await documenti()).map((d) => d.numero)).toEqual([10, 11]);
    await m.app.close();
  });

  it('ripresa: ClickUp si legge una volta per giro (anche se rifiuta), il contatore si rilegge a ogni evento', async () => {
    const finto = casoReale();
    const m = await monta(finto);
    let letture = 0;
    const elenca = finto.elencaTaskCrm.bind(finto);
    finto.elencaTaskCrm = async (lista, o) => (letture++, elenca(lista, o));
    await contatori(8);
    for (const c of ['in_1', 'in_2']) expect(await m.invia('stripe', invoice(c))).toBe('riprova');
    expect(await m.invia('gocardless', gcEvento)).toBe('riprova');
    letture = 0;
    expect(await m.eventi.riprendi()).toBe(0);
    expect(letture).toBe(1);
    finto.giu = true;
    letture = 0;
    m.avvisi.lista.length = 0;
    expect(await m.eventi.riprendi()).toBe(0);
    expect(letture).toBeLessThanOrEqual(1);
    expect(m.avvisi.lista.filter((n) => n.codice === 'fattura_controllo_clickup_fallito')).toHaveLength(1);
    finto.giu = false;
    await contatori(9);
    letture = 0;
    expect(await m.eventi.riprendi()).toBe(3);
    expect(letture).toBe(1);
    expect((await documenti()).map((d) => d.numero)).toEqual([10, 11, 12]);
    await m.app.close();
  });

  it('ClickUp giù: nessuna riserva; una ref già riservata non si blocca', async () => {
    const finto = new ClickUpFinto();
    const m = await monta(finto);
    expect(await m.invia('stripe', invoice('in_1'))).toBe('fatto');
    finto.giu = true;
    expect(await m.invia('stripe', invoice('in_1', 'evt_bis'))).toBe('fatto');
    expect(await m.invia('stripe', invoice('in_2'))).toBe('riprova');
    expect(await m.invia('gocardless', gcEvento)).toBe('riprova');
    expect((await documenti()).map((d) => d.numero)).toEqual([1]);
    await m.app.close();
  });
});

describe('id configurati contro i campi veri della lista (#192)', () => {
  const campo = (id: string, name: string, type: string) => ({ id, name, type, options: [] });
  const senza = (id: string) => CAMPI_CONFIGURATI.filter((c) => c.id !== id);
  const conCampi = (finto: ClickUpFinto) => Object.assign(finto, { campiConfigurati: cfg.clickup!.campi });

  it('avvio: un campo della numerazione sparito blocca con il motivo, anche se il contatore tornerebbe', async () => {
    await contatori(9);
    const finto = conCampi(casoReale());
    expect(await controlloContatori(pool, { api: finto, listId })).toEqual([]);
    finto.opzioni = senza('campo-nr-f');
    const p = await controlloContatori(pool, { api: finto, listId });
    expect(p).toEqual([expect.stringContaining('nr-fattura')]);
    // Per l'avviso critico: il nome della lista si legge da ClickUp; se non si legge vale l'id.
    for (const [nomeLista, atteso] of [[async () => 'Nome letto', 'Nome letto'], [async () => Promise.reject(new Error('giù')), listId.fattura]] as const) {
      const assenti: CampiAssenti[] = [];
      await controlloContatori(pool, { api: Object.assign(finto, { nomeLista }), listId }, assenti);
      expect(assenti).toEqual([{ lista: atteso, campi: ['nr-fattura'] }]);
    }
    finto.opzioni = senza('campo-email'); // facoltativo: non blocca
    expect(await controlloContatori(pool, { api: finto, listId })).toEqual([]);
  });

  it('prima della riserva: casella fattura sparita = 502 e nessun numero', async () => {
    await contatori(9);
    const finto = casoReale();
    finto.opzioni = senza('campo-flag-f');
    const notif = notificheFinte();
    await expect(controlloDi(finto, notif)()).rejects.toMatchObject({ codice: 502 });
    expect(notif.lista[0]!.dettagli).toEqual({ causa: 'campi_numerazione_mancanti' });
    expect(await ultimoFattura()).toBe(9);
  });

  it('facoltativi: ripiego sul solo campo con lo stesso nome e del tipo giusto, altrimenti saltato; trova non usa un id sparito', () => {
    const c = cfg.clickup!.campi;
    const lista = [...senza('campo-tot-p').filter((x) => x.id !== 'campo-ragione'), campo('nuovo', 't-proforma', 'currency')];
    const v = campiFacoltativiVerificati(lista, c);
    expect(v.campi.totale.proforma).toBe('nuovo');
    expect(v.campi.ragione).toBeUndefined();
    expect([v.ripiegati, v.saltati]).toEqual([['t-proforma'], ['ragione']]);
    expect(trova(lista, ['ragione'], ['short_text'], 'campo-ragione')).toEqual({ problema: 'mancante' });
  });

  it('la configurazione di produzione sta tutta nella struttura reale di "proforme e fatture": nessun blocco indebito', () => {
    const yaml = readFileSync(new URL('../k8s/app.yaml', import.meta.url), 'utf8');
    const id = (k: string) => new RegExp(`${k}: "([^"]*)"`).exec(yaml)?.[1] || undefined;
    const lista = readFileSync(new URL('../docs/clickup/struttura-2026-12-16.md', import.meta.url), 'utf8').split('##### Lista proforme e fatture')[1]!.split('#### cartella')[0]!;
    const veri = [...lista.matchAll(/^\| ([0-9a-f-]{36}) \| ([^|]+?) \| (\w+) \|/gm)].map((m) => campo(m[1]!, m[2]!, m[3]!));
    const prod = {
      chiave: id('CLICKUP_CAMPO_CHIAVE_ID')!,
      anno: id('CLICKUP_CAMPO_ANNO_ID'),
      numero: { fattura: id('CLICKUP_CAMPO_NUMERO_FATTURA_ID'), proforma: id('CLICKUP_CAMPO_NUMERO_PROFORMA_ID') },
      flag: { fattura: id('CLICKUP_CAMPO_FLAG_FATTURA_ID'), proforma: id('CLICKUP_CAMPO_FLAG_PROFORMA_ID') },
      totale: {},
    };
    expect(Object.values(prod.numero).concat(Object.values(prod.flag), prod.chiave, prod.anno).every(Boolean)).toBe(true);
    expect(campiNumerazioneAssenti(veri, prod, ['fattura', 'proforma'])).toEqual([]);
  });
});

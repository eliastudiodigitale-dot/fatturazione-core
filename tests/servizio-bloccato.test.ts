// Servizio bloccato con il pod che riceve traffico (#210, prontezza k8s su /healthz): chiusi /v1, webhook e numerazione; il portale resta usabile per correggere
// la Chiave API ClickUp, che si prova prima di salvarla. Postgres reale (Docker di prova); nessuna rete.
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Stripe from 'stripe';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { messaggioBlocco, motivoControlloFallito, problemaSenzaClickUp } from '../src/blocco.js';
import { ErroreClickUp } from '../src/clickup.js';
import { caricaConfig } from '../src/config.js';
import { creaConfigStore } from '../src/config-store.js';
import { firma } from '../src/dashboard-auth.js';
import { firmaGcValida } from '../src/gocardless.js';
import { creaProvaChiaveClickUp, type EsitoProvaChiave } from '../src/prova-chiave-clickup.js';
import { creaStripe, type StripeApi } from '../src/stripe.js';
import { riavviaSeTornateLeggibili, statoSoloEnv } from '../src/variabili-attive.js';
import { AUTH, ClickUpFinto, admin, bustaClickup, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SESSIONE = 's'.repeat(40);
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SESSIONE,
  DASHBOARD_URL_BASE: URL_BASE,
  CIFRATURA_CHIAVI: `1:${randomBytes(32).toString('base64')}`,
  CIFRATURA_KID_ATTIVO: '1',
};
const adesso = () => Math.floor(Date.now() / 1000);
const owner = () => ({
  cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Prova', email: 'prova@example.org', ruoli: ['owner'], business: null, exp: adesso() + 3600, auth_time: adesso() - 30 }, SESSIONE)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
});
const P = '/dashboard/api/impostazioni/variabili';
const CHIAVE = `${'pk'}_${'valore-di-prova-0123456789'}`;

async function apri(o: { sbloccato?: boolean; prova?: EsitoProvaChiave; inEnv?: string[]; clickup?: ClickUpFinto; logger?: unknown } = {}) {
  const cfg = cfgTest(ENV);
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const store = creaConfigStore(pool, cfg);
  const provate: string[] = [];
  const provaChiaveClickUp = o.prova ? async (t: string) => (provate.push(t), o.prova!) : undefined;
  const inEnv = o.inEnv ?? [];
  const statoVariabili = { ...statoSoloEnv(Object.fromEntries(inEnv.map((k) => [k, 'x'])), inEnv), inUso: new Map<string, string>() };
  const t = await costruisci({ pool, cfg, sbloccato: o.sbloccato, clickup: o.clickup, logger: o.logger, variabili: { configStore: store, statoVariabili, provaChiaveClickUp } });
  return { ...t, store, provate };
}

describe('a servizio bloccato', () => {
  it('tutte le /v1 e i webhook rispondono 503 e nulla entra nel database', async () => {
    const { app } = await apri({ sbloccato: false });
    for (const [method, url] of [['GET', '/v1/riepilogo'], ['GET', '/v1/documenti'], ['POST', '/v1/documenti'], ['GET', '/v1/documenti/x'], ['POST', '/v1/documenti/x/stato'], ['POST', '/v1/documenti/x/annulla']] as const)
      expect((await app.inject({ method, url, headers: AUTH.owner, ...(method === 'POST' ? { payload: {} } : {}) })).statusCode, `${method} ${url}`).toBe(503);
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/readyz' })).statusCode).toBe(503);
    expect((await admin.query('SELECT 1 FROM eventi_ricevuti')).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM documenti')).rowCount).toBe(0);
    await app.close();
  });

  it('webhook con firma valida: 503 e nessuna riga nel database', async () => {
    const vera = creaStripe(ENV_TEST.STRIPE_API_KEY!, ENV_TEST.STRIPE_WEBHOOK_SECRET!);
    const { app } = await costruisci({ pool, sbloccato: false, stripe: { verifica: vera.verifica } as StripeApi });
    const s = JSON.stringify({ id: 'evt_bloccato', type: 'invoice.paid', livemode: true, data: { object: { id: 'in_bloccato' } } });
    const firmaS = Stripe.webhooks.generateTestHeaderString({ payload: s, secret: ENV_TEST.STRIPE_WEBHOOK_SECRET! });
    const g = JSON.stringify({ events: [{ id: 'EVbloccato', resource_type: 'payments', action: 'confirmed', links: { payment: 'PMbloccato' } }] });
    const firmaG = createHmac('sha256', ENV_TEST.GC_WEBHOOK_SECRET!).update(g).digest('hex');
    // le firme sono buone: il 503 non nasce da un rifiuto della firma
    await expect(vera.verifica(Buffer.from(s), firmaS)).resolves.toMatchObject({ id: 'evt_bloccato' });
    expect(firmaGcValida(Buffer.from(g), firmaG, ENV_TEST.GC_WEBHOOK_SECRET!)).toBe(true);
    const json = { 'content-type': 'application/json' };
    expect((await app.inject({ method: 'POST', url: '/webhooks/stripe', headers: { ...json, 'stripe-signature': firmaS }, payload: s })).statusCode).toBe(503);
    expect((await app.inject({ method: 'POST', url: '/webhooks/gocardless', headers: { ...json, 'webhook-signature': firmaG }, payload: g })).statusCode).toBe(503);
    expect((await admin.query('SELECT 1 FROM eventi_ricevuti')).rowCount).toBe(0);
    await app.close();
  });

  it('manca la Chiave API ClickUp: annullo di una proforma 503 e documento invariato', async () => {
    const cfg = { ...cfgTest(ENV), clickup: undefined, clickupSenzaToken: true };
    await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
    const { app, blocco } = await costruisci({ pool, cfg });
    const busta = bustaClickup('PRJbloccata', { tipo: 'proforma' });
    expect((await app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: busta })).statusCode).toBeLessThan(300);
    const leggi = async () => (await admin.query('SELECT * FROM documenti')).rows;
    const prima = await leggi();
    expect(prima).toHaveLength(1);
    blocco.esito(['manca la Chiave API ClickUp']);
    const r = await app.inject({ method: 'POST', url: `/dashboard/api/documenti/${encodeURIComponent(busta.ref)}/annulla`, headers: owner(), payload: { motivo: 'errore_importi' } });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ codice: 'clickup_non_disponibile' });
    expect(await leggi()).toEqual(prima);
    await app.close();
  });

  it('il portale si apre anche con la chiave di ClickUp rifiutata: avviso in cima, Variabili leggibili e salvabili', async () => {
    const clickup = new ClickUpFinto();
    const rifiuta = () => Promise.reject(new ErroreClickUp(401, 'token non valido'));
    const metodi = clickup as unknown as Record<string, { constructor: { name: string } } | (() => Promise<never>)>;
    for (const k of Object.getOwnPropertyNames(ClickUpFinto.prototype)) if (metodi[k]?.constructor.name === 'AsyncFunction') metodi[k] = rifiuta;
    const { app, blocco, store } = await apri({ sbloccato: false, clickup, prova: 'ok' });
    blocco.esito([motivoControlloFallito(new ErroreClickUp(401, 'token non valido')).problema]);
    const h = owner();
    for (const url of ['/dashboard/api/me', '/dashboard/api/filtri', '/dashboard/api/utenti', '/dashboard/api/piani-sla', P]) expect((await app.inject({ method: 'GET', url, headers: h })).statusCode, url).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h })).json().numerazione_ferma).toBe('Numerazione ferma: controlla la Chiave API ClickUp');
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_TOKEN`, headers: h, payload: { valore: CHIAVE } })).statusCode).toBe(200);
    expect(await store.leggiPerUso('CLICKUP_TOKEN')).toBe(CHIAVE);
    blocco.esito([]);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h })).json()).not.toHaveProperty('numerazione_ferma');
    await app.close();
  });

  it.each([
    ['rifiutata', 400, 'rifiuta questa chiave'],
    ['irraggiungibile', 503, 'riprova tra poco'],
  ] as const)('chiave %s da ClickUp: %i, non salvata e il valore non compare nella risposta né nei log', async (prova, stato, testo) => {
    const { righe, logger } = logCatturato();
    const { app, provate } = await apri({ prova, logger });
    const r = await app.inject({ method: 'PUT', url: `${P}/CLICKUP_TOKEN`, headers: owner(), payload: { valore: CHIAVE } });
    expect(r.statusCode).toBe(stato);
    expect(r.body).toContain(testo);
    expect(provate).toEqual([CHIAVE]);
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    expect(r.body + righe.join('')).not.toContain(CHIAVE);
    await app.close();
  });

  it('revoca della chiave ClickUp: 409 senza copia sul server, consentita con la copia', async () => {
    const senza = await apri({ prova: 'ok' });
    await senza.app.inject({ method: 'PUT', url: `${P}/CLICKUP_TOKEN`, headers: owner(), payload: { valore: CHIAVE } });
    const no = await senza.app.inject({ method: 'DELETE', url: `${P}/CLICKUP_TOKEN`, headers: owner() });
    expect(no.statusCode).toBe(409);
    expect(await senza.store.leggiPerUso('CLICKUP_TOKEN')).toBe(CHIAVE);
    await senza.app.close();
    const con = await apri({ inEnv: ['CLICKUP_TOKEN'] });
    expect((await con.app.inject({ method: 'DELETE', url: `${P}/CLICKUP_TOKEN`, headers: owner() })).statusCode).toBe(200);
    await con.app.close();
  });
});

describe('prova della chiave e motivi del blocco', () => {
  it('una sola lettura sulla lista delle fatture; esito dal codice HTTP', async () => {
    const viste: [string, unknown][] = [];
    const con = (stato: number | 'rete') =>
      creaProvaChiaveClickUp({
        apiUrl: 'https://clickup.example.org/api/v2',
        lista: 'lista-fatture',
        fetchFn: (async (u: string, init: RequestInit) => {
          viste.push([u, init.method]);
          if (stato === 'rete') throw new Error('giù');
          return new Response('{}', { status: stato });
        }) as unknown as typeof fetch,
      })(CHIAVE);
    expect(await con(200)).toBe('ok');
    for (const s of [400, 401, 403, 404]) expect(await con(s), String(s)).toBe('rifiutata');
    for (const s of [302, 429, 500, 'rete'] as const) expect(await con(s), String(s)).toBe('irraggiungibile');
    expect(viste[0]).toEqual(['https://clickup.example.org/api/v2/list/lista-fatture/field', undefined]);
    expect(caricaConfig({ ...ENV_TEST, CLICKUP_TOKEN: '' }).clickupProva).toEqual({ apiUrl: 'https://api.clickup.com/api/v2', lista: 'lista-fatture' });
  });

  it('AVVIO_SENZA_CLICKUP non sblocca quando manca solo la chiave: mai numerare senza confronto', () => {
    expect(problemaSenzaClickUp({ avvioSenzaClickup: true, clickupSenzaToken: true }, false, 'manca la Chiave API ClickUp')).toBe('manca la Chiave API ClickUp');
    expect(problemaSenzaClickUp({ avvioSenzaClickup: true }, false)).toBeUndefined();
    expect(problemaSenzaClickUp({}, false)).toContain('ClickUp non configurato');
    expect(problemaSenzaClickUp({ clickupSenzaToken: true }, true)).toBeUndefined();
    const cfg = caricaConfig({ ...ENV_TEST, CLICKUP_TOKEN: '', AVVIO_SENZA_CLICKUP: 'true' });
    expect(problemaSenzaClickUp(cfg, Boolean(cfg.clickup))).toBeDefined();
  });

  it('il testo in cima segue la causa vera', () => {
    const testo = (m: string) => messaggioBlocco(m).replace('Numerazione ferma: ', '');
    expect(testo(motivoControlloFallito(new ErroreClickUp(403, 'x')).problema)).toBe('controlla la Chiave API ClickUp');
    expect(testo(motivoControlloFallito(new Error('ECONNREFUSED')).problema)).toContain('il controllo dei numeri non riesce');
    expect(testo('contatore 2026|fattura = 5 < massimo trovato 9')).toContain('contatore è indietro');
    expect(testo('lista 1: campi della numerazione non trovati in ClickUp (Anno)')).toContain('mancano campi');
    expect(testo('FORZA_BLOCCO')).toContain('a mano');
    expect(testo('la Chiave API ClickUp non è sul server e le variabili del portale non si leggono (database): numerazione bloccata')).toContain('database');
  });

  it('variabili tornate leggibili: chiede il riavvio ordinato senza aspettarlo', async () => {
    const richiedi = vi.fn(() => new Promise<void>(() => undefined));
    await riavviaSeTornateLeggibili({ letturaDb: false }, { valoriAttivi: () => Promise.reject(new Error('giù')) }, { richiedi });
    expect(richiedi).not.toHaveBeenCalled();
    await riavviaSeTornateLeggibili({ letturaDb: false }, creaConfigStore(pool, cfgTest(ENV)), { richiedi });
    expect(richiedi).toHaveBeenCalledExactlyOnceWith('variabili_rilette');
  });

  it('k8s: la prontezza è /healthz, così il portale resta raggiungibile a numerazione ferma', () => {
    const yaml = readFileSync(new URL('../k8s/app.yaml', import.meta.url), 'utf8');
    expect(yaml).toMatch(/readinessProbe:\s+httpGet: \{path: \/healthz, port: http\}/);
  });
});

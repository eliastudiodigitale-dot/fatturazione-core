// Stato pagata delle fatture (A-F1, #54.6). Postgres reale (Docker di prova); la sessione si firma col segreto di prova (il giro di login è in dashboard.test.ts).
// Copre: permessi, ambito, CSRF, accesso recente, 400/404/409, audit nella stessa transazione, idempotenza di Stripe e GoCardless, filtri, stato_pagamento, CSV.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { elaboratoreGc, type GcApi } from '../src/gocardless.js';
import { riconcilia } from '../src/riconciliazione.js';
import { elaboratoreStripe, type StripeApi } from '../src/stripe.js';
import { cruscotto } from '../src/cruscotto.js';
import { kpiFatturato } from '../src/kpi.js';
import { MESSAGGIO_MIGRAZIONE_006, eMigrazione006Mancante, oggiRoma, registraPagamento, traduciErrorePagamenti, ErroreMigrazioneMancante } from '../src/pagamenti.js';
import { AMBITO_TOTALE } from '../src/sql.js';
import { AUTH, admin, cfgTest, costruisci, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
};

type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const adesso = () => Math.floor(Date.now() / 1000);
/** Sessione firmata. `authTime`: undefined = accesso di un minuto fa; null = senza auth_time; numero = secondi Unix. */
const sessione = (ruoli: Ruolo[], o: { sub?: string; business?: string[] | null; authTime?: number | null } = {}) => {
  const s: Record<string, unknown> = { sub: o.sub ?? `u-${ruoli[0]}`, nome: `Utente ${ruoli[0]}`, email: `${ruoli[0]}@example.org`, ruoli, business: o.business ?? null, exp: adesso() + 3600 };
  if (o.authTime !== null) s.auth_time = o.authTime ?? adesso() - 60;
  return { cookie: `__Host-dash_sess=${firma(s as never, SEGRETO)}` };
};
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const OWNER = { ...sessione(['owner']), ...scrive };
const AMM_HEY = { ...sessione(['amministrazione'], { business: ['1201170000006998'], sub: 'amm-hey' }), ...scrive };
const ASS_HEY = { ...sessione(['assistenza'], { business: ['1201170000006998'], sub: 'ass-hey' }), ...scrive };

async function portale() {
  return costruisci({ pool, cfg: cfgTest(ENV_DASH) });
}
type App = Awaited<ReturnType<typeof portale>>['app'];

let seq = 0;
const nuovoId = () => `richiesta-${Date.now()}-${++seq}`;
/** Importo totale: 150.50 */
const corpo = (extra: Record<string, unknown> = {}) => ({
  id_richiesta: nuovoId(),
  tipo: 'fattura',
  business: '1201170000006998',
  cliente: { nome: 'Mario Rossi', email: 'mario.rossi@example.com', partita_iva: '12345678901' },
  righe: [{ descrizione: 'Canone', importo: 100 }, { descrizione: 'Pacchetto ore', importo: 50.5 }],
  ...extra,
});
const emetti = async (app: App, extra: Record<string, unknown> = {}): Promise<string> => {
  const r = await app.inject({ method: 'POST', url: '/dashboard/api/documenti', headers: OWNER, payload: corpo(extra) as never });
  expect(r.statusCode).toBe(200);
  return r.json().ref as string;
};
const U = (ref: string, cosa: 'pagamento' | 'scadenza') => `/dashboard/api/documenti/${encodeURIComponent(ref)}/${cosa}`;
const paga = (app: App, ref: string, payload: unknown = { data: oggiRoma(), metodo: 'bonifico' }, headers: Record<string, string> = OWNER) =>
  app.inject({ method: 'POST', url: U(ref, 'pagamento'), headers, payload: payload as never });
const togli = (app: App, ref: string, headers: Record<string, string> = OWNER) => app.inject({ method: 'DELETE', url: U(ref, 'pagamento'), headers });
const scadenza = (app: App, ref: string, payload: unknown, headers: Record<string, string> = OWNER) =>
  app.inject({ method: 'PATCH', url: U(ref, 'scadenza'), headers, payload: payload as never });
const leggi = (app: App, url: string, headers: Record<string, string> = OWNER) => app.inject({ method: 'GET', url, headers: { cookie: headers.cookie! } });

const colonne = async (ref: string) =>
  (await admin.query(`SELECT to_char(data_pagamento,'YYYY-MM-DD') AS data_pagamento, to_char(scadenza,'YYYY-MM-DD') AS scadenza, metodo_pagamento, pagato_registrato_da FROM documenti WHERE ref = $1`, [ref])).rows[0];
const pagamentiDi = async (ref: string) =>
  (await admin.query(`SELECT p.importo::text AS importo, to_char(p.data,'YYYY-MM-DD') AS data, p.metodo, p.riferimento_esterno, p.registrato_da FROM pagamenti p JOIN documenti d ON d.id = p.documento_id WHERE d.ref = $1 ORDER BY p.id`, [ref])).rows;
const audit = async (azione?: string) => (await admin.query(`SELECT * FROM audit_log ${azione ? `WHERE azione = '${azione}'` : ''} ORDER BY id`)).rows;
const giorno = async (delta: number) => (await admin.query(`SELECT ((now() AT TIME ZONE 'Europe/Rome')::date + $1::int)::text AS g`, [delta])).rows[0].g as string;

describe('permessi, ambito, CSRF e accesso recente', () => {
  it('assistenza: 403 su tutte e tre le rotte e nessuna modifica; senza sessione 401', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    expect((await paga(app, ref, undefined, ASS_HEY)).statusCode).toBe(403);
    expect((await togli(app, ref, ASS_HEY)).statusCode).toBe(403);
    expect((await scadenza(app, ref, { scadenza: '2030-01-01' }, ASS_HEY)).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: U(ref, 'pagamento'), headers: scrive, payload: { data: oggiRoma(), metodo: 'bonifico' } })).statusCode).toBe(401);
    expect(await colonne(ref)).toEqual({ data_pagamento: null, scadenza: null, metodo_pagamento: null, pagato_registrato_da: null });
    expect(await pagamentiDi(ref)).toEqual([]);
    expect(await audit()).toHaveLength(1); // solo l'emissione
    await app.close();
  });

  it('CSRF: senza intestazione x-richiesta o con origine estranea le scritture sono 403', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    const senza = { cookie: OWNER.cookie };
    const estranea = { cookie: OWNER.cookie, 'x-richiesta': 'portale', origin: 'https://altro.example.net' };
    for (const h of [senza, estranea]) {
      expect((await paga(app, ref, undefined, h)).statusCode).toBe(403);
      expect((await togli(app, ref, h)).statusCode).toBe(403);
      expect((await scadenza(app, ref, { scadenza: null }, h)).statusCode).toBe(403);
    }
    expect(await colonne(ref)).toEqual({ data_pagamento: null, scadenza: null, metodo_pagamento: null, pagato_registrato_da: null });
    await app.close();
  });

  it('ambito: un documento di un\'altra attività è 404 (non si rivela che esiste) e non cambia; amministrazione della propria attività può', async () => {
    const { app } = await portale();
    const mia = await emetti(app);
    const altra = await emetti(app, { business: '900000000001' });
    expect((await paga(app, altra, undefined, AMM_HEY)).statusCode).toBe(404);
    expect((await scadenza(app, altra, { scadenza: '2030-01-01' }, AMM_HEY)).statusCode).toBe(404);
    expect((await paga(app, 'non|esiste|fattura', undefined, AMM_HEY)).statusCode).toBe(404);
    expect((await paga(app, altra, undefined, OWNER)).statusCode).toBe(201); // l'owner la vede
    expect((await togli(app, altra, AMM_HEY)).statusCode).toBe(404); // pagata, ma non sua: niente 409, 404
    expect((await colonne(altra)).data_pagamento).not.toBeNull();
    expect((await paga(app, mia, undefined, AMM_HEY)).statusCode).toBe(201);
    expect((await togli(app, mia, AMM_HEY)).statusCode).toBe(200);
    await app.close();
  });

  it('togliere la pagata richiede un accesso recente (auth_time entro 15 minuti): altrimenti 401 con rifai_login e nessuna modifica; registrare e scadenza no', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    const vecchio = { ...sessione(['owner'], { authTime: adesso() - 16 * 60 }), ...scrive };
    const senza = { ...sessione(['owner'], { authTime: null }), ...scrive };
    expect((await paga(app, ref, undefined, vecchio)).statusCode).toBe(201); // registrare non è un'azione sensibile
    expect((await scadenza(app, ref, { scadenza: '2030-01-01' }, senza)).statusCode).toBe(200);
    for (const h of [vecchio, senza]) {
      const r = await togli(app, ref, h);
      expect(r.statusCode).toBe(401);
      expect(r.json()).toMatchObject({ rifai_login: true });
    }
    expect((await colonne(ref)).data_pagamento).not.toBeNull();
    expect(await audit('pagamento.annullato')).toHaveLength(0);
    await app.close();
  });
});

describe('POST /pagamento', () => {
  it('registra il pagamento: colonne del documento, riga in pagamenti (importo = totale), audit senza dati personali', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    const r = await paga(app, ref, { data: '2026-03-10', metodo: 'bonifico' }, AMM_HEY);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ ref, importo: 150.5, data_pagamento: '2026-03-10', metodo_pagamento: 'bonifico', stato_pagamento: 'pagata', scadenza: null });
    expect(await colonne(ref)).toEqual({ data_pagamento: '2026-03-10', scadenza: null, metodo_pagamento: 'bonifico', pagato_registrato_da: 'amm-hey' });
    expect(await pagamentiDi(ref)).toEqual([{ importo: '150.50', data: '2026-03-10', metodo: 'bonifico', riferimento_esterno: null, registrato_da: 'amm-hey' }]);
    const [a] = await audit('pagamento.registrato');
    expect(a).toMatchObject({ chi: 'amm-hey', ruolo: 'amministrazione', oggetto: ref, business: '1201170000006998', dettagli: { importo: 150.5, metodo: 'bonifico', data: '2026-03-10' } });
    expect(Object.keys(a.dettagli).sort()).toEqual(['data', 'importo', 'metodo']);
    expect(JSON.stringify(a)).not.toMatch(/Mario|Rossi|example\.com|12345678901/);
    await app.close();
  });

  it('importo esplicito uguale al totale accettato; contanti e altro ammessi', async () => {
    const { app } = await portale();
    const a = await emetti(app);
    const b = await emetti(app);
    expect((await paga(app, a, { data: oggiRoma(), metodo: 'contanti', importo: 150.5 })).statusCode).toBe(201);
    expect((await paga(app, b, { data: oggiRoma(), metodo: 'altro' })).statusCode).toBe(201);
    expect((await colonne(a)).metodo_pagamento).toBe('contanti');
    expect((await colonne(b)).metodo_pagamento).toBe('altro');
    await app.close();
  });

  it('richieste non valide: 400 e nessuna riga (metodo stripe/gocardless, nota, data non reale o futura, importo parziale o diverso, campi mancanti)', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    const domani = await giorno(1);
    const casi: unknown[] = [
      { data: oggiRoma(), metodo: 'stripe' }, // solo il servizio registra stripe
      { data: oggiRoma(), metodo: 'gocardless' },
      { data: oggiRoma(), metodo: 'carta' },
      { data: oggiRoma(), metodo: 'bonifico', nota: 'pagato a mano' }, // nota non ammessa
      { data: oggiRoma(), metodo: 'bonifico', riferimento: 'x' },
      { data: '2026-02-30', metodo: 'bonifico' },
      { data: '10/03/2026', metodo: 'bonifico' },
      { data: domani, metodo: 'bonifico' }, // futura
      { data: oggiRoma(), metodo: 'bonifico', importo: 100 }, // parziale
      { data: oggiRoma(), metodo: 'bonifico', importo: 999 }, // diverso dal totale
      { data: oggiRoma(), metodo: 'bonifico', importo: 0 },
      { data: oggiRoma(), metodo: 'bonifico', importo: -150.5 },
      { data: oggiRoma(), metodo: 'bonifico', importo: '150.50' },
      { metodo: 'bonifico' },
      { data: oggiRoma() },
      {},
    ];
    for (const c of casi) expect((await paga(app, ref, c)).statusCode, JSON.stringify(c)).toBe(400);
    expect(await pagamentiDi(ref)).toEqual([]);
    expect((await colonne(ref)).data_pagamento).toBeNull();
    expect(await audit('pagamento.registrato')).toHaveLength(0);
    await app.close();
  });

  it('proforma: 400 (le proforme non si pagano); fattura annullata: 400', async () => {
    const { app } = await portale();
    const pf = await emetti(app, { tipo: 'proforma' });
    const r = await paga(app, pf);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ codice: 'non_fattura' });
    expect((await scadenza(app, pf, { scadenza: '2030-01-01' })).statusCode).toBe(400);
    const fa = await emetti(app);
    // Le fatture non si annullano dal servizio (#9): lo stato si forza a mano per provare la guardia.
    await admin.query(`UPDATE documenti SET stato = 'annullato' WHERE ref = $1`, [fa]);
    const r2 = await paga(app, fa);
    expect(r2.statusCode).toBe(400);
    expect(r2.json()).toMatchObject({ codice: 'documento_annullato' });
    expect((await scadenza(app, fa, { scadenza: '2030-01-01' })).statusCode).toBe(400);
    expect((await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows[0].n).toBe(0);
    expect(await audit('pagamento.registrato')).toHaveLength(0);
    await app.close();
  });

  it('già pagata: 409 e una sola riga in pagamenti, anche con due richieste in parallelo', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    expect((await paga(app, ref, { data: '2026-03-10', metodo: 'bonifico' })).statusCode).toBe(201);
    const r = await paga(app, ref, { data: '2026-03-11', metodo: 'contanti' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ codice: 'gia_pagata', data_pagamento: '2026-03-10' });
    const altra = await emetti(app);
    const parallelo = await Promise.all([1, 2, 3, 4].map(() => paga(app, altra)));
    expect(parallelo.map((x) => x.statusCode).sort()).toEqual([201, 409, 409, 409]);
    expect(await pagamentiDi(ref)).toHaveLength(1);
    expect(await pagamentiDi(altra)).toHaveLength(1);
    expect((await colonne(ref)).data_pagamento).toBe('2026-03-10');
    expect(await audit('pagamento.registrato')).toHaveLength(2);
    await app.close();
  });
});

describe('DELETE /pagamento (togliere la pagata)', () => {
  it('riporta a NULL data, metodo e autore, lascia la riga in pagamenti e la scadenza, scrive l\'audit; non pagata: 409', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    expect((await togli(app, ref)).statusCode).toBe(409); // non pagata
    expect((await scadenza(app, ref, { scadenza: '2030-05-01' })).statusCode).toBe(200);
    await paga(app, ref, { data: '2026-03-10', metodo: 'contanti' });
    const r = await togli(app, ref, AMM_HEY);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ref, data_pagamento: null, metodo_pagamento: null, stato_pagamento: 'da_pagare', scadenza: '2030-05-01' });
    expect(await colonne(ref)).toEqual({ data_pagamento: null, scadenza: '2030-05-01', metodo_pagamento: null, pagato_registrato_da: null });
    expect(await pagamentiDi(ref)).toHaveLength(1); // la tabella è append-only
    const [a] = await audit('pagamento.annullato');
    expect(a).toMatchObject({ chi: 'amm-hey', oggetto: ref, business: '1201170000006998', dettagli: { data: '2026-03-10', metodo: 'contanti' } });
    expect((await togli(app, ref)).statusCode).toBe(409); // già tolta
    // si può registrare di nuovo: nuova riga in pagamenti, storia conservata
    expect((await paga(app, ref, { data: '2026-03-12', metodo: 'bonifico' })).statusCode).toBe(201);
    expect(await pagamentiDi(ref)).toHaveLength(2);
    expect((await colonne(ref)).data_pagamento).toBe('2026-03-12');
    await app.close();
  });

  it('il ruolo del servizio applicativo non può modificare né cancellare righe di pagamenti (append-only)', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    await paga(app, ref);
    await expect(pool.query('UPDATE pagamenti SET importo = 1')).rejects.toThrow(/permission denied/);
    await expect(pool.query('DELETE FROM pagamenti')).rejects.toThrow(/permission denied/);
    await app.close();
  });
});

describe('PATCH /scadenza', () => {
  it('imposta, cambia e toglie la scadenza; audit solo se cambia; date non valide 400', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    const r = await scadenza(app, ref, { scadenza: '2027-01-31' }, AMM_HEY);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ref, scadenza: '2027-01-31', stato_pagamento: 'da_pagare' });
    expect((await colonne(ref)).scadenza).toBe('2027-01-31');
    expect((await scadenza(app, ref, { scadenza: '2027-01-31' })).statusCode).toBe(200); // identica: nessun nuovo audit
    expect(await audit('scadenza.modificata')).toHaveLength(1);
    expect((await scadenza(app, ref, { scadenza: '2027-02-28' })).statusCode).toBe(200);
    expect((await scadenza(app, ref, { scadenza: null })).statusCode).toBe(200);
    expect((await colonne(ref)).scadenza).toBeNull();
    const voci = await audit('scadenza.modificata');
    expect(voci.map((v) => v.dettagli)).toEqual([{ prima: null, dopo: '2027-01-31' }, { prima: '2027-01-31', dopo: '2027-02-28' }, { prima: '2027-02-28', dopo: null }]);
    for (const c of [{}, { scadenza: '2027-02-30' }, { scadenza: '31/01/2027' }, { scadenza: 20270131 }, { scadenza: '1999-01-01' }, { scadenza: '2027-01-31', extra: 1 }]) {
      expect((await scadenza(app, ref, c)).statusCode, JSON.stringify(c)).toBe(400);
    }
    expect((await colonne(ref)).scadenza).toBeNull();
    await app.close();
  });

  it('ammessa anche su una fattura già pagata (non cambia lo stato pagata)', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    await paga(app, ref);
    const r = await scadenza(app, ref, { scadenza: '2020-01-01' });
    expect(r.json()).toMatchObject({ scadenza: '2020-01-01', stato_pagamento: 'pagata' });
    await app.close();
  });
});

describe('audit nella stessa transazione: se il registro non si scrive, la modifica non resta', () => {
  /** Rinomina audit_log per la durata di `fn` e lo rimette sempre a posto. */
  async function senzaAudit<T>(fn: () => Promise<T>): Promise<T> {
    await admin.query('ALTER TABLE audit_log RENAME TO audit_log_fuori');
    try {
      return await fn();
    } finally {
      await admin.query('ALTER TABLE audit_log_fuori RENAME TO audit_log');
    }
  }

  it('registrazione, annullo e scadenza: 500 e nessuna colonna né riga in pagamenti cambiate', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    expect((await senzaAudit(() => paga(app, ref))).statusCode).toBe(500);
    expect(await colonne(ref)).toEqual({ data_pagamento: null, scadenza: null, metodo_pagamento: null, pagato_registrato_da: null });
    expect(await pagamentiDi(ref)).toEqual([]);
    expect((await senzaAudit(() => scadenza(app, ref, { scadenza: '2030-01-01' }))).statusCode).toBe(500);
    expect((await colonne(ref)).scadenza).toBeNull();

    expect((await paga(app, ref, { data: '2026-03-10', metodo: 'bonifico' })).statusCode).toBe(201);
    const prima = await colonne(ref);
    expect((await senzaAudit(() => togli(app, ref))).statusCode).toBe(500);
    expect(await colonne(ref)).toEqual(prima); // ancora pagata
    expect(await pagamentiDi(ref)).toHaveLength(1);
    await app.close();
  });

  it('un sub non registrabile (carattere nullo) fa fallire tutto: nessun incasso né audit', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    const rotto = { ...sessione(['owner'], { sub: 'u\u0000x' }), ...scrive };
    expect((await paga(app, ref, undefined, rotto)).statusCode).toBe(500);
    expect(await pagamentiDi(ref)).toEqual([]);
    expect((await colonne(ref)).data_pagamento).toBeNull();
    await app.close();
  });
});

describe('Stripe e GoCardless registrano l\'incasso, una volta sola', () => {
  const stripeApi: StripeApi = {
    verifica: async () => { throw new Error('non usata'); },
    fattura: async () => ({}), paymentIntent: async () => ({}),
    piHaFattura: async () => false,
    righeFattura: async () => [],
    clienteDaCharge: async () => ({ nome: 'Cliente Stripe', email: 'c@example.com' }),
    businessDaProdotto: async () => undefined,
  };
  const elStripe = () => elaboratoreStripe({ pool, api: stripeApi, tipo: 'fattura', log: logMuto, notif: notificheFinte(), livemode: true });
  // 1.700.000.000 = 2023-11-14 22:13:20 UTC = 2023-11-14 a Roma
  const invoicePaid = (evId: string, invId = 'in_1', extra: Record<string, unknown> = {}) => ({
    id: evId, type: 'invoice.paid', livemode: true, created: 1_700_000_999,
    data: { object: { id: invId, status: 'paid', amount_paid: 2900, total: 2900, currency: 'eur', metadata: { business: '901510121735' }, status_transitions: { paid_at: 1_700_000_000 }, customer_name: 'Cliente', customer_email: 'c@example.com', lines: { data: [{ description: 'Abbonamento', amount: 2900 }], has_more: false }, ...extra } },
  });

  it('invoice.paid: pagamento stripe:<invoice>, data dell\'incasso, ritentativi e invoice.paid in parallelo non duplicano', async () => {
    const el = elStripe();
    expect(await el(invoicePaid('evt_1'))).toBe('fatto');
    expect(await el(invoicePaid('evt_1'))).toBe('fatto'); // ritentativo dello stesso evento
    expect(await el(invoicePaid('evt_2'))).toBe('fatto'); // altro evento, stessa invoice
    await Promise.all([el(invoicePaid('evt_3')), el(invoicePaid('evt_4')), el(invoicePaid('evt_5'))]);
    const ref = 'stripe|in_1|fattura';
    expect(await pagamentiDi(ref)).toEqual([{ importo: '29.00', data: '2023-11-14', metodo: 'stripe', riferimento_esterno: 'stripe:in_1', registrato_da: 'servizio:stripe' }]);
    expect(await colonne(ref)).toEqual({ data_pagamento: '2023-11-14', scadenza: null, metodo_pagamento: 'stripe', pagato_registrato_da: 'servizio:stripe' });
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(1);
  });

  it('senza paid_at usa la data dell\'evento; un ritentativo non rimette "pagata" una fattura su cui l\'owner ha tolto il pagamento', async () => {
    const el = elStripe();
    const ev = invoicePaid('evt_a', 'in_2');
    (ev.data.object as Record<string, unknown>).status_transitions = {};
    await el(ev);
    expect((await colonne('stripe|in_2|fattura')).data_pagamento).toBe('2023-11-14'); // created = 1_700_000_999
    const { app } = await portale();
    expect((await togli(app, 'stripe|in_2|fattura')).statusCode).toBe(200);
    await el(invoicePaid('evt_a', 'in_2')); // il webhook arriva di nuovo
    expect((await colonne('stripe|in_2|fattura')).data_pagamento).toBeNull();
    expect(await pagamentiDi('stripe|in_2|fattura')).toHaveLength(1);
    await app.close();
  });

  it('payment_intent.succeeded senza invoice: pagamento stripe:<pi>, una sola riga su ritentativo', async () => {
    const el = elStripe();
    const pi = (evId: string) => ({ id: evId, type: 'payment_intent.succeeded', livemode: true, created: 1_700_000_000, data: { object: { id: 'pi_1', currency: 'eur', amount_received: 5000, metadata: { business: '901510121735' }, latest_charge: 'ch_1' } } });
    await el(pi('evt_p1'));
    await el(pi('evt_p2'));
    expect(await pagamentiDi('stripe|pi_1|fattura')).toEqual([{ importo: '50.00', data: '2023-11-14', metodo: 'stripe', riferimento_esterno: 'stripe:pi_1', registrato_da: 'servizio:stripe' }]);
  });

  it('PAGAMENTI_TIPO_DOCUMENTO=proforma: il documento nasce, nessun pagamento (le proforme non si pagano)', async () => {
    const el = elaboratoreStripe({ pool, api: stripeApi, tipo: 'proforma', log: logMuto, notif: notificheFinte(), livemode: true });
    await el(invoicePaid('evt_pf', 'in_pf'));
    expect((await admin.query('SELECT tipo FROM documenti')).rows).toEqual([{ tipo: 'proforma' }]);
    expect((await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows[0].n).toBe(0);
  });

  it('fattura già pagata dal portale prima del webhook: l\'incasso si registra, lo stato resta e c\'è un\'anomalia', async () => {
    const { app } = await portale();
    const notif = notificheFinte();
    const el = elaboratoreStripe({ pool, api: stripeApi, tipo: 'fattura', log: logMuto, notif, livemode: true });
    const ref = 'stripe|in_9|fattura';
    // il documento esiste già (stessa ref) ed è stato segnato a mano
    await admin.query(`SELECT riserva_numero($1, 'fattura', 'stripe', '901510121735', $2::jsonb, 29)`, [ref, JSON.stringify({ cliente: { nome: 'Cliente', email: 'c@example.com' }, righe: [{ descrizione: 'Abbonamento', importo: 29 }], dati_fonte: { stripe: { invoice_id: 'in_9', numero_stripe: null, account: null } } })]);
    expect((await paga(app, ref, { data: oggiRoma(), metodo: 'bonifico' }, OWNER)).statusCode).toBe(201);
    await el(invoicePaid('evt_9', 'in_9'));
    expect(await pagamentiDi(ref)).toHaveLength(2);
    expect((await colonne(ref)).metodo_pagamento).toBe('bonifico');
    expect(notif.lista.map((n) => n.codice)).toEqual(['stripe_incasso_su_fattura_gia_pagata']);
    await app.close();
  });

  const gcApi = (stato = 'paid_out', recupero: string[] = []): GcApi => ({
    pagamento: async (id) => ({ id, status: stato, currency: 'EUR', amount: 5000, charge_date: '2026-04-03', description: 'Rata', metadata: { business: '90158195857' }, links: { mandate: 'MD1' } }),
    mandato: async () => ({ links: { customer: 'CU1' } }),
    cliente: async () => ({ id: 'CU1', given_name: 'Anna', family_name: 'Bianchi', email: 'a@example.com' }),
    abbonamento: async () => ({ metadata: {} }),
    pagamentiPerStato: async () => recupero.map((id) => ({ id })),
  });
  const evGc = (id: string, pagamento = 'PM1', action = 'paid_out') => ({ id, resource_type: 'payments', action, created_at: '2026-04-07T09:30:00.000Z', links: { payment: pagamento } });

  it('GoCardless paid_out: pagamento gocardless:<id> con la data del versamento; ritentativi e parallelo non duplicano', async () => {
    const el = elaboratoreGc({ pool, api: gcApi(), tipo: 'fattura', trigger: 'paid_out', notif: notificheFinte() });
    await el(evGc('EV1'));
    await el(evGc('EV1'));
    await el(evGc('EV2'));
    await Promise.all([el(evGc('EV3')), el(evGc('EV4'))]);
    const ref = 'gocardless|PM1|fattura';
    expect(await pagamentiDi(ref)).toEqual([{ importo: '50.00', data: '2026-04-07', metodo: 'gocardless', riferimento_esterno: 'gocardless:PM1', registrato_da: 'servizio:gocardless' }]);
    expect(await colonne(ref)).toEqual({ data_pagamento: '2026-04-07', scadenza: null, metodo_pagamento: 'gocardless', pagato_registrato_da: 'servizio:gocardless' });
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(1);
  });

  it('GoCardless con trigger diverso da paid_out (confirmed): il documento nasce ma NON è segnato pagato', async () => {
    const el = elaboratoreGc({ pool, api: gcApi('confirmed'), tipo: 'fattura', trigger: 'confirmed', notif: notificheFinte() });
    await el(evGc('EV1', 'PM1', 'confirmed'));
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(1);
    expect((await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows[0].n).toBe(0);
    expect((await colonne('gocardless|PM1|fattura')).data_pagamento).toBeNull();
  });

  it('riconciliazione GoCardless (paid_out): il pagamento perso crea documento e incasso insieme, una sola volta anche se ripetuta', async () => {
    const api = gcApi('paid_out', ['PMlost']);
    const { eventi } = await costruisci({ pool, elaboratori: { gocardless: elaboratoreGc({ pool, api, tipo: 'fattura', trigger: 'paid_out', notif: notificheFinte() }) } });
    const r = await riconcilia({ pool, notif: notificheFinte(), log: logMuto, riservatoMaxOre: 24, gc: { api, trigger: 'paid_out', tipo: 'fattura', eventi } });
    expect(r.gcRecuperati).toEqual(['PMlost']);
    await riconcilia({ pool, notif: notificheFinte(), log: logMuto, riservatoMaxOre: 24, gc: { api, trigger: 'paid_out', tipo: 'fattura', eventi } });
    // evento sintetico senza created_at: data di addebito del pagamento
    expect(await pagamentiDi('gocardless|PMlost|fattura')).toEqual([{ importo: '50.00', data: '2026-04-03', metodo: 'gocardless', riferimento_esterno: 'gocardless:PMlost', registrato_da: 'servizio:gocardless' }]);
  });

  const contatori = async () => (await admin.query('SELECT anno, tipo, ultimo FROM contatori ORDER BY anno, tipo')).rows;
  /** Toglie al ruolo dell'app il permesso di scrivere in `pagamenti` per la durata di `fn` e lo rimette sempre (anche se `fn` lancia). */
  async function senzaInsertPagamenti<T>(fn: () => Promise<T>): Promise<T> {
    await admin.query('REVOKE INSERT ON pagamenti FROM fatturazione_app');
    try {
      return await fn();
    } finally {
      await admin.query('GRANT INSERT ON pagamenti TO fatturazione_app');
    }
  }

  it('Stripe: se l\'INSERT in pagamenti fallisce il numero non resta bruciato (niente documento, contatore invariato) e l\'evento riuscito dopo prende lo stesso numero', async () => {
    const el = elStripe();
    await el(invoicePaid('evt_0', 'in_0')); // numero 1
    const prima = await contatori();
    expect(prima).toEqual([{ anno: new Date().getFullYear(), tipo: 'fattura', ultimo: 1 }]);
    await expect(senzaInsertPagamenti(() => el(invoicePaid('evt_1', 'in_1')))).rejects.toThrow(/permission denied/); // l'elaboratore lancia: l'evento resta da ritentare
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE ref = 'stripe|in_1|fattura'`)).rows[0].n).toBe(0);
    expect(await contatori()).toEqual(prima);
    expect((await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows[0].n).toBe(1);
    // ritentativo con il permesso ripristinato: stesso numero (2), documento e incasso insieme
    expect(await el(invoicePaid('evt_1', 'in_1'))).toBe('fatto');
    expect((await admin.query(`SELECT numero FROM documenti WHERE ref = 'stripe|in_1|fattura'`)).rows[0].numero).toBe(2);
    expect(await pagamentiDi('stripe|in_1|fattura')).toHaveLength(1);
    expect((await contatori())[0]!.ultimo).toBe(2);
  });

  it('Stripe via coda eventi: l\'elaborazione fallita dà "riprova", l\'evento resta non elaborato e al giro dopo passa', async () => {
    const { eventi } = await costruisci({ pool, elaboratori: { stripe: elStripe() } });
    const id = (await eventi.registra('stripe', 'evt_q', invoicePaid('evt_q', 'in_q')))!;
    expect(await senzaInsertPagamenti(() => eventi.elabora(id))).toBe('riprova');
    expect((await admin.query('SELECT elaborato FROM eventi_ricevuti')).rows).toEqual([{ elaborato: false }]);
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(0);
    expect(await eventi.elabora(id)).toBe('fatto');
    expect((await admin.query('SELECT numero FROM documenti')).rows).toEqual([{ numero: 1 }]);
  });

  it('GoCardless: se l\'INSERT in pagamenti fallisce il numero non resta bruciato e l\'evento riuscito dopo prende lo stesso numero', async () => {
    const el = elaboratoreGc({ pool, api: gcApi(), tipo: 'fattura', trigger: 'paid_out', notif: notificheFinte() });
    await el(evGc('EV0', 'PM0')); // numero 1
    const prima = await contatori();
    await expect(senzaInsertPagamenti(() => el(evGc('EV1', 'PM1')))).rejects.toThrow(/permission denied/);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE ref = 'gocardless|PM1|fattura'`)).rows[0].n).toBe(0);
    expect(await contatori()).toEqual(prima);
    expect(await el(evGc('EV1', 'PM1'))).toBe('fatto');
    expect((await admin.query(`SELECT numero FROM documenti WHERE ref = 'gocardless|PM1|fattura'`)).rows[0].numero).toBe(2);
    expect(await pagamentiDi('gocardless|PM1|fattura')).toHaveLength(1);
  });

  it('Stripe e GoCardless su un documento annullato: l\'incasso non si registra ma parte un\'anomalia (non in silenzio)', async () => {
    const nS = notificheFinte();
    const elS = elaboratoreStripe({ pool, api: stripeApi, tipo: 'fattura', log: logMuto, notif: nS, livemode: true });
    await elS(invoicePaid('evt_a1', 'in_an'));
    await admin.query(`UPDATE documenti SET stato = 'annullato' WHERE ref = 'stripe|in_an|fattura'`); // le fatture non si annullano dal servizio: stato forzato per la prova
    await admin.query('TRUNCATE pagamenti');
    await admin.query(`UPDATE documenti SET data_pagamento = NULL, metodo_pagamento = NULL, pagato_registrato_da = NULL`);
    expect(await elS(invoicePaid('evt_a2', 'in_an'))).toBe('fatto');
    expect(nS.lista.map((n) => n.codice)).toEqual(['stripe_incasso_su_documento_annullato']);
    expect((await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows[0].n).toBe(0);

    const nG = notificheFinte();
    const elG = elaboratoreGc({ pool, api: gcApi(), tipo: 'fattura', trigger: 'paid_out', notif: nG });
    await elG(evGc('EVa1', 'PMan'));
    await admin.query(`UPDATE documenti SET stato = 'annullato' WHERE ref = 'gocardless|PMan|fattura'`);
    await admin.query('TRUNCATE pagamenti');
    await admin.query(`UPDATE documenti SET data_pagamento = NULL, metodo_pagamento = NULL, pagato_registrato_da = NULL`);
    await elG(evGc('EVa2', 'PMan'));
    expect(nG.lista.map((n) => n.codice)).toEqual(['gc_incasso_su_documento_annullato']);
    expect((await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows[0].n).toBe(0);
  });

  it('migrazione 006 mancante nei webhook: errore esplicito, transazione annullata (nessun numero), evento da ritentare e UN solo avviso anche dopo più ritentativi', async () => {
    /** Pool finto: la riserva "riesce", poi ogni altra query dice che la colonna o la tabella non c'è (come con la 006 non applicata). */
    const finto = (code: string, message: string) => {
      const sql: string[] = [];
      const client = {
        release() {},
        query: async (q: string) => {
          sql.push(q.trim().split(/\s+/)[0]!.toUpperCase());
          if (/^\s*(BEGIN|ROLLBACK|COMMIT)/i.test(q)) return { rows: [] };
          if (/FROM business/.test(q)) return { rows: [{ '?column?': 1 }] }; // l'attività è valida (#4)
          if (/riserva_numero/.test(q)) return { rows: [{ id: '1', ref: 'x', tipo: 'fattura', stato: 'riservato', numero: 1, anno: 2026 }] };
          throw Object.assign(new Error(message), { code });
        },
      };
      return { pool: { connect: async () => client, query: client.query } as never, sql };
    };
    const casi: [string, string][] = [['42703', 'column d.data_pagamento does not exist'], ['42P01', 'relation "pagamenti" does not exist']];
    for (const [code, msg] of casi) {
      const f = finto(code, msg);
      const nS = notificheFinte();
      const elS = elaboratoreStripe({ pool: f.pool, api: stripeApi, tipo: 'fattura', log: logMuto, notif: nS, livemode: true });
      for (let i = 0; i < 3; i++) await expect(elS(invoicePaid(`evt_m${i}`, 'in_m'))).rejects.toThrow(MESSAGGIO_MIGRAZIONE_006);
      expect(nS.lista).toHaveLength(1);
      expect(nS.lista[0]!.codice).toBe('pagamenti_migrazione_006_mancante');
      expect(f.sql.includes('ROLLBACK') && !f.sql.includes('COMMIT')).toBe(true);

      const g = finto(code, msg);
      const nG = notificheFinte();
      const elG = elaboratoreGc({ pool: g.pool, api: gcApi(), tipo: 'fattura', trigger: 'paid_out', notif: nG });
      for (let i = 0; i < 3; i++) await expect(elG(evGc(`EVm${i}`, 'PMm'))).rejects.toThrow(MESSAGGIO_MIGRAZIONE_006);
      expect(nG.lista).toHaveLength(1);
      expect(g.sql.includes('ROLLBACK') && !g.sql.includes('COMMIT')).toBe(true);
    }
    // altri errori pg non si travestono da "migrazione mancante"
    const altro = finto('42P01', 'relation "ticket" does not exist');
    await expect(elaboratoreStripe({ pool: altro.pool, api: stripeApi, tipo: 'fattura', log: logMuto, notif: notificheFinte(), livemode: true })(invoicePaid('evt_z', 'in_z'))).rejects.toThrow(/ticket/);
    // via coda eventi (pool reale, colonna tolta davvero): "riprova", evento non elaborato, nessun documento
    const { eventi } = await costruisci({ pool, elaboratori: { stripe: elStripe() } });
    const id = (await eventi.registra('stripe', 'evt_col', invoicePaid('evt_col', 'in_col')))!;
    await admin.query('ALTER TABLE documenti RENAME COLUMN data_pagamento TO data_pagamento_fuori');
    try {
      expect(await eventi.elabora(id)).toBe('riprova');
    } finally {
      await admin.query('ALTER TABLE documenti RENAME COLUMN data_pagamento_fuori TO data_pagamento');
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(0);
    expect((await admin.query('SELECT elaborato FROM eventi_ricevuti')).rows).toEqual([{ elaborato: false }]);
  });

  it('registraPagamento: importi e date non validi, proforma e documento inesistente (400/404), idempotenza sul riferimento', async () => {
    const { app } = await portale();
    const fa = await emetti(app);
    const pf = await emetti(app, { tipo: 'proforma' });
    const id = (ref: string) => admin.query('SELECT id FROM documenti WHERE ref = $1', [ref]).then((r) => r.rows[0].id as string);
    const base = { importo: 10, data: oggiRoma(), metodo: 'stripe' as const, da: 'servizio:stripe' };
    await expect(registraPagamento(pool, await id(fa), { ...base, importo: 0 })).rejects.toMatchObject({ codice: 400 });
    await expect(registraPagamento(pool, await id(fa), { ...base, importo: 1.234 })).rejects.toMatchObject({ codice: 400 });
    await expect(registraPagamento(pool, await id(fa), { ...base, data: '2026-13-01' })).rejects.toMatchObject({ codice: 400 });
    await expect(registraPagamento(pool, await id(pf), base)).rejects.toMatchObject({ codice: 400 });
    await expect(registraPagamento(pool, '999999', base)).rejects.toMatchObject({ codice: 404 });
    expect(await registraPagamento(pool, await id(fa), { ...base, riferimento: 'stripe:x' })).toEqual({ inserito: true, aggiornato: true });
    expect(await registraPagamento(pool, await id(fa), { ...base, riferimento: 'stripe:x' })).toEqual({ inserito: false, aggiornato: false });
    expect(await pagamentiDi(fa)).toHaveLength(1);
    await app.close();
  });
});

describe('letture: stato_pagamento, filtri, CSV, cruscotto e KPI', () => {
  /** Quattro fatture più una proforma e una annullata:
   *  A pagata; B scaduta (ieri); C da pagare con scadenza futura; D da pagare senza scadenza; PF proforma; X annullata. */
  async function scenario(app: App) {
    const ieri = await giorno(-1);
    const fra10 = await giorno(10);
    const A = await emetti(app);
    const B = await emetti(app);
    const C = await emetti(app, { righe: [{ descrizione: 'r', importo: 20 }] });
    const D = await emetti(app, { righe: [{ descrizione: 'r', importo: 30 }] });
    const PF = await emetti(app, { tipo: 'proforma' });
    const X = await emetti(app);
    await paga(app, A, { data: '2026-03-10', metodo: 'bonifico' });
    await scadenza(app, A, { scadenza: ieri }); // pagata con scadenza passata: resta "pagata"
    await scadenza(app, B, { scadenza: ieri });
    await scadenza(app, C, { scadenza: fra10 });
    await admin.query(`UPDATE documenti SET stato = 'annullato', scadenza = $2::date WHERE ref = $1`, [X, ieri]); // annullata con scadenza passata: non conta
    return { A, B, C, D, PF, X, ieri, fra10 };
  }
  const refs = (r: { json: () => { documenti: { ref: string }[] } }) => r.json().documenti.map((d) => d.ref).sort();

  it('ogni riga ha data_pagamento, scadenza, metodo_pagamento e stato_pagamento (pagata, scaduta, da_pagare; null per proforme e annullate)', async () => {
    const { app } = await portale();
    const s = await scenario(app);
    const r = await leggi(app, '/dashboard/api/documenti?limite=100');
    expect(r.statusCode).toBe(200);
    const per = Object.fromEntries(r.json().documenti.map((d: { ref: string }) => [d.ref, d]));
    expect(per[s.A]).toMatchObject({ stato_pagamento: 'pagata', data_pagamento: '2026-03-10', metodo_pagamento: 'bonifico', scadenza: s.ieri });
    expect(per[s.B]).toMatchObject({ stato_pagamento: 'scaduta', data_pagamento: null, scadenza: s.ieri });
    expect(per[s.C]).toMatchObject({ stato_pagamento: 'da_pagare', scadenza: s.fra10 });
    expect(per[s.D]).toMatchObject({ stato_pagamento: 'da_pagare', scadenza: null }); // senza scadenza non è mai scaduta
    expect(per[s.PF].stato_pagamento).toBeNull();
    expect(per[s.X].stato_pagamento).toBeNull();
    const dettaglio = await leggi(app, `/dashboard/api/documenti/${encodeURIComponent(s.A)}`);
    expect(dettaglio.json()).toMatchObject({ stato_pagamento: 'pagata', data_pagamento: '2026-03-10', metodo_pagamento: 'bonifico', pagamenti: [{ importo: '150.50', data: '2026-03-10', metodo: 'bonifico' }] });
    expect((await leggi(app, `/dashboard/api/documenti/${encodeURIComponent(s.B)}`)).json().pagamenti).toEqual([]);
    await app.close();
  });

  it('filtro pagamento (uno o più valori) e intervallo di scadenza', async () => {
    const { app } = await portale();
    const s = await scenario(app);
    const q = async (qs: string) => refs(await leggi(app, `/dashboard/api/documenti?limite=100&${qs}`));
    expect(await q('pagamento=pagata')).toEqual([s.A]);
    expect(await q('pagamento=scaduta')).toEqual([s.B]);
    expect(await q('pagamento=da_pagare')).toEqual([s.C, s.D].sort());
    expect(await q('pagamento=da_pagare,scaduta')).toEqual([s.B, s.C, s.D].sort()); // "non pagate"
    expect(await q(`scadenza_da=${s.fra10}`)).toEqual([s.C]);
    expect(await q(`scadenza_a=${s.ieri}`)).toEqual([s.A, s.B, s.X].sort()); // estremo incluso; il filtro sulla scadenza non guarda lo stato (X è annullata)
    expect(await q(`scadenza_da=${s.ieri}&scadenza_a=${s.ieri}&pagamento=scaduta`)).toEqual([s.B]);
    expect(await q('pagamento=scaduta&stato=annullato')).toEqual([]);
    await app.close();
  });

  it('parametri non validi o ripetuti: 400, mai 500', async () => {
    const { app } = await portale();
    await emetti(app);
    for (const qs of ['pagamento=pagata&pagamento=scaduta', 'pagamento=boh', 'scadenza_da=2026-01-01&scadenza_da=2026-01-02', 'scadenza_a=2026-01-01&scadenza_a=2026-01-02', 'scadenza_da=ieri', 'scadenza_a=2026-02-30', 'scadenza_da=2026-1-1']) {
      expect((await leggi(app, `/dashboard/api/documenti?${qs}`)).statusCode, qs).toBe(400);
    }
    expect((await leggi(app, '/dashboard/api/export/documenti?pagamento=a&pagamento=b')).statusCode).toBe(400);
    await app.close();
  });

  it('l\'assistenza non vede la sezione (403) e un\'amministrazione vede solo la sua attività', async () => {
    const { app } = await portale();
    const s = await scenario(app);
    await emetti(app, { business: '900000000001' });
    expect((await leggi(app, '/dashboard/api/documenti?pagamento=pagata', ASS_HEY)).statusCode).toBe(403);
    const r = await leggi(app, '/dashboard/api/documenti?limite=100&pagamento=da_pagare,scaduta', AMM_HEY);
    expect(refs(r)).toEqual([s.B, s.C, s.D].sort());
    await app.close();
  });

  it('CSV: colonne Pagata il, Scadenza, Metodo; filtri applicati', async () => {
    const { app } = await portale();
    const s = await scenario(app);
    const r = await leggi(app, '/dashboard/api/export/documenti');
    expect(r.statusCode).toBe(200);
    const righe = r.body.replace(/^﻿/, '').trim().split('\r\n');
    const testa = righe[0]!.split(';');
    expect(testa.slice(-3)).toEqual(['Pagata il', 'Scadenza', 'Metodo']);
    const a = righe.find((x) => x.startsWith(`${s.A};`))!.split(';');
    expect(a.slice(-3)).toEqual(['2026-03-10', s.ieri, 'bonifico']);
    const d = righe.find((x) => x.startsWith(`${s.D};`))!.split(';');
    expect(d.slice(-3)).toEqual(['', '', '']);
    const solo = await leggi(app, '/dashboard/api/export/documenti?pagamento=scaduta');
    expect(solo.body.replace(/^﻿/, '').trim().split('\r\n')).toHaveLength(2);
    await app.close();
  });

  it('cruscotto: "non pagata" = data_pagamento nulla (anche Stripe/GoCardless non segnate), più il conteggio delle scadute; i campi usati dall\'interfaccia restano', async () => {
    const { app } = await portale();
    const s = await scenario(app);
    // una fattura Stripe già incassata (con pagamento registrato) non è da incassare
    await elStripePagata();
    const c = await cruscotto(pool, AMBITO_TOTALE, { chi: 'x', riservatoMaxOre: 24 });
    const f = c.da_risolvere.fatturazione!;
    const np = f.pagamento_non_tracciato;
    expect(np.righe.map((x) => x.ref).sort()).toEqual([s.B, s.C, s.D].sort());
    expect(np.n).toBe(3);
    expect(np.giorni).toBe(90);
    expect(np.fonti).toEqual(['dashboard']);
    expect(np.scadute).toBe(1);
    expect(f.pagamenti_scaduti).toMatchObject({ n: 1, righe: [{ ref: s.B }] });
    expect(c.da_risolvere.gruppi.pagamenti).toEqual({ n_unici: 3 });
    await app.close();
  });

  async function elStripePagata() {
    const api: StripeApi = { verifica: async () => { throw new Error('non usata'); },
    fattura: async () => ({}), paymentIntent: async () => ({}), piHaFattura: async () => false, righeFattura: async () => [], clienteDaCharge: async () => ({}), businessDaProdotto: async () => undefined };
    await elaboratoreStripe({ pool, api, tipo: 'fattura', log: logMuto, notif: notificheFinte(), livemode: true })({
      id: 'evt_s', type: 'invoice.paid', livemode: true, created: Math.floor(Date.now() / 1000),
      data: { object: { id: 'in_s', status: 'paid', amount_paid: 1000, total: 1000, currency: 'eur', metadata: { business: '1201170000006998' }, customer_name: 'S', lines: { data: [{ description: 'x', amount: 1000 }], has_more: false } } },
    });
  }

  it('cruscotto: una scaduta più vecchia di 90 giorni resta nelle scadute ma non nelle non pagate', async () => {
    const { app } = await portale();
    const vecchia = await emetti(app);
    await scadenza(app, vecchia, { scadenza: await giorno(-5) });
    await admin.query(`UPDATE documenti SET data_riserva = now() - interval '200 days' WHERE ref = $1`, [vecchia]);
    const f = (await cruscotto(pool, AMBITO_TOTALE, { chi: 'x', riservatoMaxOre: 24 })).da_risolvere.fatturazione!;
    expect(f.pagamento_non_tracciato.n).toBe(0);
    expect(f.pagamento_non_tracciato.scadute).toBe(1);
    expect(f.pagamenti_scaduti.righe.map((x) => x.ref)).toEqual([vecchia]);
    await app.close();
  });

  it('KPI fatturato: pagate, da incassare (comprese le scadute) e scadute nel periodo, con gli importi; chi non vede gli importi non ha nulla', async () => {
    const { app } = await portale();
    const s = await scenario(app);
    const periodo = { da: new Date(Date.now() - 30 * 86_400_000), a: new Date(Date.now() + 86_400_000) };
    const k = (await kpiFatturato(pool, AMBITO_TOTALE, periodo))!;
    expect(k.pagamenti).toEqual({ pagate: { n: 1, importo: 150.5 }, da_incassare: { n: 3, importo: 200.5 }, scadute: { n: 1, importo: 150.5 } });
    expect(k.fatture).toBe(4); // invariato: A, B, C, D (la annullata e la proforma non contano)
    expect(await kpiFatturato(pool, { business: ['1201170000006998'], soldi: false }, periodo)).toBeNull();
    void s;
    await app.close();
  });
});

describe('migrazione 006 non applicata: errore chiaro, 503 nelle rotte', () => {
  it('il traduttore riconosce solo 42703 sulle colonne dei pagamenti e 42P01 sulla tabella pagamenti', () => {
    const pgErr = (code: string, message: string) => Object.assign(new Error(message), { code });
    for (const colonna of ['data_pagamento', 'scadenza', 'metodo_pagamento', 'pagato_registrato_da']) {
      expect(eMigrazione006Mancante(pgErr('42703', `column d.${colonna} does not exist`)), `alias: ${colonna}`).toBe(true);
      expect(eMigrazione006Mancante(pgErr('42703', `column "${colonna}" of relation "documenti" does not exist`)), `relazione: ${colonna}`).toBe(true);
    }
    // `scadenza` esiste anche in crm_attivita (005): senza il contesto di `documenti` non è la 006 mancante
    expect(eMigrazione006Mancante(pgErr('42703', 'column "scadenza" of relation "crm_attivita" does not exist'))).toBe(false);
    expect(eMigrazione006Mancante(pgErr('42703', 'column a.scadenza does not exist'))).toBe(false);
    expect(eMigrazione006Mancante(pgErr('42703', 'column "scadenza" does not exist'))).toBe(false);
    expect(eMigrazione006Mancante(pgErr('42703', 'column d.scadenza_prevista does not exist'))).toBe(false);
    expect(eMigrazione006Mancante(pgErr('42P01', 'relation "pagamenti" does not exist'))).toBe(true);
    expect(eMigrazione006Mancante(pgErr('42P01', 'relation "ticket" does not exist'))).toBe(false);
    expect(eMigrazione006Mancante(pgErr('42703', 'column "altro" does not exist'))).toBe(false);
    expect(eMigrazione006Mancante(pgErr('42501', 'permission denied for table pagamenti'))).toBe(false);
    expect(eMigrazione006Mancante(new Error('relation "pagamenti" does not exist'))).toBe(false); // senza codice pg
    expect(eMigrazione006Mancante(undefined)).toBe(false);
    const t = traduciErrorePagamenti(pgErr('42P01', 'relation "pagamenti" does not exist'));
    expect(t).toBeInstanceOf(ErroreMigrazioneMancante);
    expect((t as Error).message).toBe('migrazione 006 non applicata: colonne dei pagamenti mancanti');
    const altro = new Error('boom');
    expect(traduciErrorePagamenti(altro)).toBe(altro);
  });

  it('colonna mancante (42703): le tre rotte, elenco, dettaglio, home e KPI rispondono 503 col messaggio chiaro e non cambiano nulla', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    const prima = (await admin.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n;
    await admin.query('ALTER TABLE documenti RENAME COLUMN data_pagamento TO data_pagamento_fuori');
    try {
      const risposte = [
        await paga(app, ref),
        await togli(app, ref),
        await scadenza(app, ref, { scadenza: '2030-01-01' }),
        await leggi(app, '/dashboard/api/documenti'),
        await leggi(app, `/dashboard/api/documenti/${encodeURIComponent(ref)}`),
        await leggi(app, '/dashboard/api/oggi'),
        await app.inject({ method: 'GET', url: '/v1/kpi/panoramica', headers: AUTH.owner }),
      ];
      for (const r of risposte) {
        expect(r.statusCode, r.body).toBe(503);
        expect(r.json()).toEqual({ errore: MESSAGGIO_MIGRAZIONE_006, codice: 'migrazione_006_mancante' });
      }
    } finally {
      await admin.query('ALTER TABLE documenti RENAME COLUMN data_pagamento_fuori TO data_pagamento');
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n).toBe(prima);
    expect(await pagamentiDi(ref)).toEqual([]);
    expect((await paga(app, ref)).statusCode).toBe(201); // a migrazione presente tutto torna a funzionare
    await app.close();
  });

  it('tabella mancante (42P01): registrazione e dettaglio rispondono 503; le altre rotte non dipendono dalla tabella', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    await admin.query('ALTER TABLE pagamenti RENAME TO pagamenti_fuori');
    try {
      const a = await paga(app, ref);
      expect(a.statusCode).toBe(503);
      expect(a.json().errore).toBe(MESSAGGIO_MIGRAZIONE_006);
      const d = await leggi(app, `/dashboard/api/documenti/${encodeURIComponent(ref)}`);
      expect(d.statusCode).toBe(503);
      expect((await leggi(app, '/dashboard/api/documenti')).statusCode).toBe(200);
    } finally {
      await admin.query('ALTER TABLE pagamenti_fuori RENAME TO pagamenti');
    }
    expect((await colonne(ref)).data_pagamento).toBeNull();
    await app.close();
  });

  it('un errore pg diverso resta un 500 generico (non si maschera)', async () => {
    const { app } = await portale();
    const ref = await emetti(app);
    await admin.query('ALTER TABLE audit_log RENAME TO audit_log_fuori');
    try {
      expect((await paga(app, ref)).statusCode).toBe(500);
    } finally {
      await admin.query('ALTER TABLE audit_log_fuori RENAME TO audit_log');
    }
    await app.close();
  });
});

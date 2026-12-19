// `fattura_collegata` (U-F1): per una proforma, la fattura nata dalla conversione (#31), nel dettaglio e nell'elenco del portale.
// Postgres reale; stessa sessione firmata di emissione-portale.test.ts.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { admin, cfgTest, costruisci, poolApp, svuota } from './helpers.js';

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
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
});
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const OWNER = { ...cookie(['owner'], null, 'owner'), ...scrive };
const AMM_HEY = { ...cookie(['amministrazione'], ['1201170000006998'], 'amm'), ...scrive };

const portale = () => costruisci({ pool, cfg: cfgTest(ENV_DASH) });
type App = Awaited<ReturnType<typeof portale>>['app'];

let seq = 0;
const proforma = async (app: App, business = '1201170000006998') => {
  const r = await app.inject({
    method: 'POST',
    url: '/dashboard/api/documenti',
    headers: OWNER,
    payload: { id_richiesta: `richiesta-fc-${Date.now()}-${++seq}`, tipo: 'proforma', business, cliente: { nome: 'Mario Rossi', email: 'mario@example.com' }, righe: [{ descrizione: 'Canone', importo: 100 }] },
  });
  expect(r.statusCode).toBe(200);
  return r.json() as { ref: string; numero: number; anno: number };
};
const converti = (app: App, ref: string) => app.inject({ method: 'POST', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}/converti`, headers: OWNER, payload: { cliente: { nome: 'Mario Rossi', email: 'mario@example.com' }, righe: [{ descrizione: 'Canone', importo: 100 }] } });
const dettaglio = (app: App, ref: string, h = OWNER) => app.inject({ method: 'GET', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}`, headers: h });
const elenco = async (app: App, h = OWNER) => (await app.inject({ method: 'GET', url: '/dashboard/api/documenti', headers: h })).json().documenti as { ref: string; tipo: string; fattura_collegata: unknown }[];

describe('fattura_collegata', () => {
  it('proforma non convertita: null, nel dettaglio e nell’elenco', async () => {
    const { app } = await portale();
    const p = await proforma(app);
    expect((await dettaglio(app, p.ref)).json().fattura_collegata).toBeNull();
    expect((await elenco(app)).find((x) => x.ref === p.ref)?.fattura_collegata).toBeNull();
    await app.close();
  });

  it('dopo la conversione: la fattura giusta (ref, numero, anno); la fattura stessa ha null', async () => {
    const { app } = await portale();
    const p1 = await proforma(app);
    const p2 = await proforma(app);
    const f = (await converti(app, p1.ref)).json() as { ref: string; numero: number; anno: number };
    const atteso = { ref: f.ref, numero: f.numero, anno: f.anno, stato: expect.any(String) };
    expect((await dettaglio(app, p1.ref)).json().fattura_collegata).toEqual(atteso);
    const righe = await elenco(app);
    expect(righe.find((x) => x.ref === p1.ref)?.fattura_collegata).toEqual(atteso);
    // l'altra proforma non è toccata
    expect(righe.find((x) => x.ref === p2.ref)?.fattura_collegata).toBeNull();
    expect((await dettaglio(app, p2.ref)).json().fattura_collegata).toBeNull();
    // la fattura non ha una fattura collegata
    expect((await dettaglio(app, f.ref)).json().fattura_collegata).toBeNull();
    expect(righe.find((x) => x.ref === f.ref)?.fattura_collegata).toBeNull();
    await app.close();
  });

  it('una fattura annullata non conta come collegata', async () => {
    const { app } = await portale();
    const p = await proforma(app);
    const f = (await converti(app, p.ref)).json() as { ref: string };
    await admin.query(`UPDATE documenti SET stato = 'annullato' WHERE ref = $1`, [f.ref]);
    expect((await dettaglio(app, p.ref)).json().fattura_collegata).toBeNull();
    await app.close();
  });

  it('fuori ambito non trapela: la proforma di un’altra attività è 404 e non compare; una fattura di un’altra attività non si collega', async () => {
    const { app } = await portale();
    const reti = await proforma(app, '901510121735');
    const hey = await proforma(app, '1201170000006998');
    const fReti = (await converti(app, reti.ref)).json() as { ref: string };
    expect((await dettaglio(app, reti.ref, AMM_HEY)).statusCode).toBe(404);
    expect((await elenco(app, AMM_HEY)).map((x) => x.ref)).toEqual([hey.ref]);
    // dato incoerente: la fattura di reti punta alla proforma di heyciar; l'amministrazione di heyciar non deve vederla
    await admin.query(`UPDATE documenti SET payload = jsonb_set(payload, '{rif_proforma}', to_jsonb($2::text)) WHERE ref = $1`, [fReti.ref, hey.ref]);
    expect((await dettaglio(app, hey.ref, AMM_HEY)).json().fattura_collegata).toBeNull();
    expect((await elenco(app, AMM_HEY))[0]?.fattura_collegata).toBeNull();
    await app.close();
  });

  it('il CSV continua a funzionare (la colonna non si calcola per l’esportazione)', async () => {
    const { app } = await portale();
    const p = await proforma(app);
    await converti(app, p.ref);
    const r = await app.inject({ method: 'GET', url: '/dashboard/api/export/documenti', headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Rif');
    await app.close();
  });
});

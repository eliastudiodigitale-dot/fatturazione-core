// «Esci» (0.2.7): il browser non va su Keycloak; la sessione la chiude il servizio col refresh token tenuto in RAM. Keycloak finto, nessuna rete.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ROTTE_SENZA_OTP } from '../src/dashboard.js';
import { admin, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const ISSUER = 'https://kc.example.org/realms/p-gestione';
const URL_BASE = 'https://gestione.example.org';
const CLIENT_SECRET = 'segreto-keycloak-di-prova';
const REFRESH = 'refresh-token-di-prova';
const ENV = { KEYCLOAK_ISSUER: ISSUER, KEYCLOAK_CLIENT_ID: 'gestione', KEYCLOAK_CLIENT_SECRET: CLIENT_SECRET, DASHBOARD_SESSION_SECRET: 's'.repeat(40), DASHBOARD_URL_BASE: URL_BASE };

const coppia = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...coppia.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64u = (x: object | Buffer) => Buffer.from(Buffer.isBuffer(x) ? x : JSON.stringify(x)).toString('base64url');
const jwt = (claims: object) => {
  const testo = `${b64u({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64u(claims)}`;
  return `${testo}.${b64u(createSign('sha256').update(testo).sign(coppia.privateKey))}`;
};
const adesso = () => Math.floor(Date.now() / 1000);

function keycloakFinto() {
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
  const chiusure: { corpo: Record<string, string>; auth: string }[] = [];
  const stato = {
    refresh: REFRESH as string | undefined,
    authTime: undefined as number | undefined,
    nonce: '',
    logout: (): Promise<Response> => Promise.resolve(new Response(null, { status: 204 })),
  };
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const p = `${ISSUER}/protocol/openid-connect`;
    if (u === `${ISSUER}/.well-known/openid-configuration`)
      return json({ issuer: ISSUER, authorization_endpoint: `${p}/auth`, token_endpoint: `${p}/token`, jwks_uri: `${p}/certs`, end_session_endpoint: `${p}/logout` });
    if (u === `${p}/certs`) return json({ keys: [jwk] });
    if (u === `${p}/token`) {
      const claims = { iss: ISSUER, aud: 'gestione', sub: 'sub-owner-1', preferred_username: 'c01', iat: adesso(), exp: adesso() + 300, auth_time: stato.authTime ?? adesso(), acr: 'mfa', amr: ['pwd', 'otp'], nonce: stato.nonce, realm_access: { roles: ['owner'] } };
      return json({ id_token: jwt(claims), ...(stato.refresh ? { refresh_token: stato.refresh } : {}) });
    }
    if (u === `${p}/logout`) {
      chiusure.push({ corpo: Object.fromEntries(new URLSearchParams(String(init?.body))), auth: String((init?.headers as Record<string, string>).Authorization) });
      return stato.logout();
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { stato, fetchFn, chiusure };
}

async function portale(logger?: unknown) {
  const kc = keycloakFinto();
  const { app } = await costruisci({ pool, cfg: cfgTest(ENV), logger, dashboard: { fetchFn: kc.fetchFn, otpStepUp: true } });
  return { app, kc };
}
type Portale = Awaited<ReturnType<typeof portale>>;
type Risposta = Awaited<ReturnType<Portale['app']['inject']>>;

const cookies = (r: Risposta) => [r.headers['set-cookie'] ?? []].flat().map(String);
const cookie = (r: Risposta, nome: string) => cookies(r).find((c) => c.startsWith(`__Host-${nome}=`));
const valore = (c: string) => c.split(';')[0]!;

/** Il giro di login; `extra` sono i cookie che il browser ha già. */
async function accedi(p: Portale, extra: string[] = []) {
  const login = await p.app.inject({ method: 'GET', url: '/dashboard/login', headers: { cookie: extra.join('; ') } });
  const dest = new URL(String(login.headers.location));
  p.kc.stato.nonce = dest.searchParams.get('nonce')!;
  const cb = await p.app.inject({ method: 'GET', url: `/dashboard/callback?code=c&state=${encodeURIComponent(dest.searchParams.get('state')!)}`, headers: { cookie: [...extra, valore(cookie(login, 'dash_oidc')!)].join('; ') } });
  const s = cookie(cb, 'dash_sess');
  return { login, dest, cb, sessione: s ? valore(s) : '' };
}
const esci = (p: Portale, c: string) => p.app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: c, 'x-richiesta': 'portale', origin: URL_BASE } });
const attendi = async (f: () => boolean) => {
  for (let i = 0; i < 500 && !f(); i++) await new Promise((r) => setTimeout(r, 2));
  expect(f()).toBe(true);
};

describe('uscita', () => {
  it('risponde subito anche se Keycloak non risponde; chiude col refresh token e il client del portale', async () => {
    const p = await portale();
    const a = await accedi(p);
    p.kc.stato.logout = () => new Promise<Response>(() => undefined);
    const t = Date.now();
    const r = await esci(p, a.sessione);
    expect(Date.now() - t).toBeLessThan(2000);
    expect([r.statusCode, r.json()]).toEqual([200, { url: '/dashboard/uscito' }]);
    expect(r.headers['clear-site-data']).toBe('"storage"');
    expect(cookie(r, 'dash_uscito')).toMatch(/^__Host-dash_uscito=1; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure$/);
    await attendi(() => p.kc.chiusure.length === 1);
    expect(p.kc.chiusure[0]).toEqual({ corpo: { refresh_token: REFRESH }, auth: `Basic ${Buffer.from(`gestione:${CLIENT_SECRET}`).toString('base64')}` });
    await p.app.close();
  });

  it('dopo Esci la copia del cookie riceve 401 su ogni rotta, anche quelle senza OTP; la pagina rimanda al login', async () => {
    const p = await portale();
    const a = await accedi(p);
    const h = { cookie: a.sessione, 'x-richiesta': 'portale', origin: URL_BASE };
    const rotte = [...ROTTE_SENZA_OTP, '/dashboard/api/ticket', '/dashboard/api/avvisi', '/dashboard/api/clienti', '/dashboard/api/filtri', '/dashboard/api/impostazioni/variabili'];
    const chiedi = (url: string) => p.app.inject(url === '/dashboard/api/otp' ? { method: 'POST', url, headers: h, payload: { codice: '123456' } } : { method: 'GET', url, headers: h });
    expect((await chiedi('/dashboard/api/me')).statusCode).toBe(200);
    await esci(p, a.sessione);
    for (const url of rotte) expect((await chiedi(url)).statusCode, url).toBe(401);
    const pagina = await chiedi('/dashboard');
    expect([pagina.statusCode, pagina.headers.location]).toEqual([302, '/dashboard/login']);
    await p.app.close();
  });

  it('/dashboard/uscito è una pagina statica con «Accedi»', async () => {
    const p = await portale();
    const r = await p.app.inject({ method: 'GET', url: '/dashboard/uscito' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Sei uscito dal portale.');
    expect(r.body).toContain('<a href="/dashboard/login">Accedi</a>');
    expect(r.body).not.toContain('<script');
    expect(r.headers['cache-control']).toBe('no-store');
    await p.app.close();
  });

  it('dopo Esci il login chiede password e OTP; un accesso vecchio riproposto è rifiutato; quello nuovo toglie il segno', async () => {
    const p = await portale();
    const prima = await accedi(p);
    expect(prima.dest.searchParams.get('prompt')).toBeNull();
    expect(cookie(prima.cb, 'dash_uscito')).toBeUndefined();
    const segno = valore(cookie(await esci(p, prima.sessione), 'dash_uscito')!);
    // La sessione di Keycloak rimasta aperta, con prompt=login tolto dall'indirizzo: auth_time è quello di prima.
    p.kc.stato.authTime = adesso() - 600;
    const vecchio = await accedi(p, [segno]);
    expect([vecchio.dest.searchParams.get('prompt'), vecchio.dest.searchParams.get('max_age')]).toEqual(['login', '0']);
    expect([vecchio.cb.statusCode, vecchio.sessione, cookie(vecchio.cb, 'dash_uscito')]).toEqual([403, '', undefined]);
    p.kc.stato.authTime = undefined;
    const dopo = await accedi(p, [segno]);
    expect(dopo.cb.statusCode).toBe(302);
    expect(cookie(dopo.cb, 'dash_uscito')).toContain('Max-Age=0');
    expect((await p.app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: dopo.sessione } })).statusCode).toBe(200);
    await p.app.close();
  });

  it('nessun token in cookie, indirizzi, risposte o log', async () => {
    const { righe, logger } = logCatturato();
    const p = await portale(logger);
    const a = await accedi(p);
    const r = await esci(p, a.sessione);
    await attendi(() => righe.join('').includes('"chiusa"'));
    const contenuti = a.sessione.split('=')[1]!.split('.')[0]!;
    const tutto = [righe.join(''), JSON.stringify([a.login.headers, a.cb.headers, a.cb.body, r.headers, r.body]), Buffer.from(contenuti, 'base64url').toString('utf8')].join('');
    expect(tutto).not.toContain(REFRESH);
    expect(tutto).not.toContain('refresh_token');
    await p.app.close();
  });

  it.each([
    ['rifiuta', () => Promise.resolve(new Response(null, { status: 400 }))],
    ['è irraggiungibile', () => Promise.reject(new Error('rete'))],
  ] as const)('Keycloak %s: l’uscita riesce lo stesso e nel log resta l’esito', async (_n, logout) => {
    const { righe, logger } = logCatturato();
    const p = await portale(logger);
    const a = await accedi(p);
    p.kc.stato.logout = logout;
    expect((await esci(p, a.sessione)).statusCode).toBe(200);
    await attendi(() => righe.join('').includes('non_chiusa'));
    await p.app.close();
  });

  it('senza refresh token Esci funziona lo stesso, senza chiamare Keycloak', async () => {
    const p = await portale();
    p.kc.stato.refresh = undefined;
    const a = await accedi(p);
    const r = await esci(p, a.sessione);
    expect([r.statusCode, r.json().url]).toEqual([200, '/dashboard/uscito']);
    expect(cookie(r, 'dash_uscito')).toBeDefined();
    expect(p.kc.chiusure).toHaveLength(0);
    await p.app.close();
  });

  it('un nuovo accesso revoca la famiglia sostituita: il cookie vecchio riceve 401, quello nuovo vale', async () => {
    const p = await portale();
    const primo = await accedi(p);
    const secondo = await accedi(p, [primo.sessione]);
    const me = async (c: string) => (await p.app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: c } })).statusCode;
    expect([await me(primo.sessione), await me(secondo.sessione)]).toEqual([401, 200]);
    await p.app.close();
  });

  it('un nuovo accesso completo prende il posto del precedente: si chiude solo l’ultimo', async () => {
    const p = await portale();
    const primo = await accedi(p);
    p.kc.stato.refresh = 'refresh-del-secondo';
    const secondo = await accedi(p, [primo.sessione]);
    await esci(p, secondo.sessione);
    await attendi(() => p.kc.chiusure.length === 1);
    expect(p.kc.chiusure[0]!.corpo.refresh_token).toBe('refresh-del-secondo');
    // Il primo non è più in memoria: uscire con quel cookie non manda nulla a Keycloak.
    await esci(p, primo.sessione);
    await new Promise((r) => setTimeout(r, 20));
    expect(p.kc.chiusure).toHaveLength(1);
    await p.app.close();
  });
});

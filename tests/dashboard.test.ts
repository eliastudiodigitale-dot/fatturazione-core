// Dashboard: login Keycloak (code flow + PKCE) con un Keycloak finto, sessione firmata, ambiti per ruolo e attività.
import { createHash, createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { Script } from 'node:vm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paginaDashboard, _perTest } from '../src/dashboard-ui.js';
import { permessiDiSessione, type Ruolo, type Sessione } from '../src/dashboard-auth.js';
import { AUTH, ClickUpFinto, admin, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';
import type { ClickUpApi } from '../src/clickup.js';
import type { EventoAccesso } from '../src/notifiche.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const ISSUER = 'https://kc.example.org/realms/business';
const URL_BASE = 'https://gestione.example.org';
const CLIENT_ID = 'gestione';
const CLIENT_SECRET = 'segreto-keycloak-di-prova';
const ENV_DASH = {
  KEYCLOAK_ISSUER: ISSUER,
  KEYCLOAK_CLIENT_ID: CLIENT_ID,
  KEYCLOAK_CLIENT_SECRET: CLIENT_SECRET,
  DASHBOARD_SESSION_SECRET: 's'.repeat(40),
  DASHBOARD_URL_BASE: URL_BASE,
};

const coppia = generateKeyPairSync('rsa', { modulusLength: 2048 });
const altra = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkPubblica = { ...coppia.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };

const b64u = (x: object | Buffer) => Buffer.from(Buffer.isBuffer(x) ? x : JSON.stringify(x)).toString('base64url');
function jwt(claims: Record<string, unknown>, o: { chiave?: KeyObject; kid?: string; alg?: string } = {}): string {
  const h = b64u({ alg: o.alg ?? 'RS256', typ: 'JWT', kid: o.kid ?? 'k1' });
  const c = b64u(claims);
  const firma = createSign('sha256').update(`${h}.${c}`).sign(o.chiave ?? coppia.privateKey);
  return `${h}.${c}.${b64u(firma)}`;
}

/** Keycloak finto: discovery, JWKS e token endpoint. `prossimo` decide quali claims restituire al prossimo scambio del codice. */
function keycloakFinto() {
  const stato = {
    chiamateToken: [] as { auth: string; corpo: URLSearchParams }[],
    chiamateJwks: 0,
    risposta: undefined as undefined | ((corpo: URLSearchParams) => unknown),
    /** Codice HTTP del token endpoint (prove di guasto). */
    codiceToken: 200,
    jwks: [jwkPubblica] as unknown[],
  };
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
    if (u === `${ISSUER}/.well-known/openid-configuration`)
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`,
        token_endpoint: `${ISSUER}/protocol/openid-connect/token`,
        jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
        end_session_endpoint: `${ISSUER}/protocol/openid-connect/logout`,
      });
    if (u.endsWith('/certs')) {
      stato.chiamateJwks++;
      return json({ keys: stato.jwks });
    }
    if (u.endsWith('/token')) {
      const corpo = new URLSearchParams(String(init?.body));
      stato.chiamateToken.push({ auth: String((init?.headers as Record<string, string>).Authorization), corpo });
      return stato.risposta ? json(stato.risposta(corpo), stato.codiceToken) : json({ errore: 'nessuna risposta preparata' }, 400);
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { stato, fetchFn };
}

const claimsBase = (extra: Record<string, unknown> = {}, nonce?: string) => {
  const adesso = Math.floor(Date.now() / 1000);
  return { iss: ISSUER, aud: CLIENT_ID, sub: 'utente-1', name: 'Elia Prova', email: 'elia@example.org', iat: adesso, exp: adesso + 300, auth_time: adesso, acr: 'mfa', amr: ['pwd', 'otp'], nonce, realm_access: { roles: ['owner'] }, ...extra };
};

function cookieDa(res: { headers: Record<string, unknown> }, nome: string): string | undefined {
  const raw = res.headers['set-cookie'];
  const lista = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return lista.find((c) => c.startsWith(`${nome}=`));
}
const soloValore = (setCookie: string) => setCookie.split(';')[0]!;

async function costruisciDash(ora?: () => number, extra: { accessi?: EventoAccesso[]; logger?: unknown; clickup?: ClickUpApi; env?: Record<string, string> } = {}) {
  const kc = keycloakFinto();
  const cfg = cfgTest({ ...ENV_DASH, ...extra.env });
  // Il notificatore di prova viene sostituito (variabile, non letterale: costruisci non lo dichiara) per registrare gli avvisi sugli accessi.
  const dashboard = { fetchFn: kc.fetchFn, ora, ...(extra.accessi ? { notif: { anomalia() {}, accesso: (e: EventoAccesso) => void extra.accessi!.push(e) } } : {}) };
  const t = await costruisci({ pool, cfg, dashboard, logger: extra.logger, clickup: extra.clickup });
  return { ...t, kc };
}
type App = Awaited<ReturnType<typeof costruisciDash>>['app'];

/** Esegue tutto il giro di login e restituisce il cookie di sessione (o la risposta del callback se fallisce). */
async function accedi(app: App, kc: ReturnType<typeof keycloakFinto>, claims: (nonce: string) => Record<string, unknown>, o: { chiave?: KeyObject; alg?: string; state?: string; http?: boolean } = {}) {
  const pre = o.http ? '' : '__Host-';
  const login = await app.inject({ method: 'GET', url: '/dashboard/login' });
  expect(login.statusCode).toBe(302);
  const dest = new URL(String(login.headers.location));
  const nonce = dest.searchParams.get('nonce')!;
  kc.stato.risposta = () => ({ id_token: jwt(claims(nonce), { chiave: o.chiave, alg: o.alg }) });
  const cookieLogin = soloValore(cookieDa(login, `${pre}dash_oidc`)!);
  const cb = await app.inject({ method: 'GET', url: `/dashboard/callback?code=codice1&state=${encodeURIComponent(o.state ?? dest.searchParams.get('state')!)}`, headers: { cookie: cookieLogin } });
  const sess = cookieDa(cb, `${pre}dash_sess`);
  return { login, dest, cb, sessione: sess ? soloValore(sess) : undefined, cookieSessioneCompleto: sess };
}

async function datiDiProva() {
  await admin.query(
    `INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, payload, totale) VALUES ('d1', 2026, 'fattura', 1, 'clickup', '1201170000006998', '{"cliente":{"email":"info@rossi.it"},"righe":[{"descrizione":"x","importo":120}]}', 120)`,
  );
}

describe('accesso', () => {
  it('senza sessione: la pagina rimanda al login, le API rispondono 401', async () => {
    const { app } = await costruisciDash();
    const p = await app.inject({ method: 'GET', url: '/dashboard' });
    expect(p.statusCode).toBe(302);
    expect(p.headers.location).toBe('/dashboard/login');
    for (const url of ['/dashboard/api/me', '/dashboard/api/ticket', '/dashboard/api/kpi/panoramica', '/dashboard/api/clienti', '/dashboard/api/filtri']) expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    // i token delle API /v1 non aprono la dashboard
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: AUTH.owner })).statusCode).toBe(401);
    await app.close();
  });

  it('non configurata: nessuna rotta della dashboard', async () => {
    const { app } = await costruisci({ pool });
    expect((await app.inject({ method: 'GET', url: '/dashboard' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me' })).statusCode).toBe(404);
    await app.close();
  });

  it('il login manda a Keycloak con PKCE S256, state e nonce, e imposta un cookie HttpOnly Secure', async () => {
    const { app } = await costruisciDash();
    const r = await app.inject({ method: 'GET', url: '/dashboard/login' });
    const u = new URL(String(r.headers.location));
    expect(u.origin + u.pathname).toBe(`${ISSUER}/protocol/openid-connect/auth`);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: `${URL_BASE}/dashboard/callback`, code_challenge_method: 'S256', scope: 'openid profile email' });
    expect(u.searchParams.get('state')!.length).toBeGreaterThan(10);
    expect(u.searchParams.get('nonce')!.length).toBeGreaterThan(10);
    const c = cookieDa(r, '__Host-dash_oidc')!;
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=Lax/);
    expect(c).toMatch(/Path=\/;/); // __Host-: Path=/ e niente Domain
    expect(c).not.toMatch(/Domain=/);
    // il verifier PKCE non è nell'URL
    expect(String(r.headers.location)).not.toContain('code_verifier');
    // MFA richiesta a Keycloak (#54.5)
    expect(u.searchParams.get('acr_values')).toBe('mfa');
    expect(u.searchParams.get('max_age')).toBe('28800');
    expect(u.searchParams.has('prompt')).toBe(false);
    await app.close();
  });

  it('con ?riautentica=1 il login è quello normale (niente prompt, max_age della sessione): Keycloak chiede solo l\u2019OTP (#119)', async () => {
    const { app } = await costruisciDash();
    const u = new URL(String((await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=1' })).headers.location));
    expect(u.searchParams.has('prompt')).toBe(false);
    expect(u.searchParams.get('max_age')).toBe('28800');
    expect(u.searchParams.get('acr_values')).toBe('mfa');
    await app.close();
  });

  it('con ?riautentica=completa il login chiede a Keycloak di rifare tutto l\u2019accesso (prompt=login, max_age=0)', async () => {
    const { app } = await costruisciDash();
    const u = new URL(String((await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=completa' })).headers.location));
    expect(u.searchParams.get('prompt')).toBe('login');
    expect(u.searchParams.get('max_age')).toBe('0');
    expect(u.searchParams.get('acr_values')).toBe('mfa');
    await app.close();
  });

  it('owner: accesso completo; il codice viene scambiato con client secret e verifier PKCE coerente', async () => {
    const { app, kc } = await costruisciDash();
    await datiDiProva();
    const a = await accedi(app, kc, (nonce) => claimsBase({}, nonce));
    expect(a.cb.statusCode).toBe(302);
    expect(a.cb.headers.location).toBe('/dashboard');
    expect(a.cookieSessioneCompleto).toMatch(/HttpOnly/);
    expect(a.cookieSessioneCompleto).toMatch(/Secure/);

    const t = kc.stato.chiamateToken[0]!;
    expect(t.auth).toBe(`Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`);
    expect(t.corpo.get('grant_type')).toBe('authorization_code');
    expect(t.corpo.get('code')).toBe('codice1');
    expect(t.corpo.get('redirect_uri')).toBe(`${URL_BASE}/dashboard/callback`);
    expect(createHash('sha256').update(t.corpo.get('code_verifier')!).digest('base64url')).toBe(a.dest.searchParams.get('code_challenge'));

    const h = { cookie: a.sessione! };
    const me = (await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h })).json();
    expect(me).toEqual({
      sub: 'utente-1', accesso_origine: new URL(ISSUER).origin, nome: 'Elia Prova', email: 'elia@example.org', ruoli: ['owner'], business: null, soldi: true,
      permessi: {
        ticketScrive: true, crmScrive: true, crmAnagrafica: true, fatture: true, impostazioni: true,
        impostazioniBusiness: true, impostazioniVariabili: true, impostazioniFatturazione: true, impostazioniCrm: true, utenti: true, audit: true, avvisi: true, proforme: true, fattureScrive: true, fatturePagamenti: true,
      },
      otp: { valido: true, residuo_s: expect.any(Number), attivo: false }, // le prove spengono l'OTP step-up (tests/helpers.ts); tests/otp-step-up.test.ts lo prova acceso
    });
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: h })).json().totale).toBe(0); // i ticket non sono più nel DB (#74)
    const kpi = (await app.inject({ method: 'GET', url: '/dashboard/api/kpi/panoramica?giorni=30', headers: h })).json();
    expect(kpi.fatturato.fatturato).toBe(120); // la fattura di prova (120 €, non annullata, data di oggi) rientra nel periodo
    expect(kpi.ticket.backlog).toBe(0);

    const pagina = await app.inject({ method: 'GET', url: '/dashboard', headers: h });
    expect(pagina.statusCode).toBe(200);
    expect(pagina.headers['content-type']).toContain('text/html');
    const csp = String(pagina.headers['content-security-policy']);
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    expect(pagina.body).toContain(`<script nonce="${nonce}">`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    await app.close();
  });

  it('assistenza con una sola attività: vede solo quella e nessun importo', async () => {
    const { app, kc } = await costruisciDash();
    await datiDiProva();
    const a = await accedi(app, kc, (nonce) => claimsBase({ realm_access: { roles: ['assistenza'] }, business: ['1201170000006998'] }, nonce));
    const h = { cookie: a.sessione! };
    const get = async (url: string) => app.inject({ method: 'GET', url, headers: h });
    expect((await get('/dashboard/api/me')).json()).toMatchObject({ ruoli: ['assistenza'], business: ['1201170000006998'], soldi: false });
    expect((await get('/dashboard/api/ticket')).json().ticket).toEqual([]); // i ticket non sono più nel DB (#74)
    // non può allargare l'ambito chiedendo un'altra attività
    expect((await get('/dashboard/api/ticket?business=900000000001')).json().totale).toBe(0);
    const k = (await get('/dashboard/api/kpi/panoramica?giorni=30')).json();
    expect(k.fatturato).toBeNull();
    expect(k.clienti.attivi_12m).toBeNull();
    expect(k.ticket.backlog).toBe(0);
    expect((await get('/dashboard/api/clienti')).json().clienti).toEqual([]); // i clienti sono in ClickUp (#59, S3)
    expect((await get('/dashboard/api/filtri')).json().business).toEqual(['1201170000006998']);
    await app.close();
  });

  it('/filtri: colori_business solo delle attività dell\'ambito (archiviate comprese) e solo i colori impostati', async () => {
    const { app, kc } = await costruisciDash();
    await datiDiProva();
    await admin.query(`DELETE FROM business`);
    await admin.query(`INSERT INTO business (id, colore, aggiornato_da) VALUES ('1201170000006998', '#2f6fed', 'test'), ('900000000001', '#0f9a93', 'test'), ('senza-colore.it', NULL, 'test')`);
    await admin.query(`INSERT INTO business (id, stato, colore, aggiornato_da) VALUES ('arch-colori.it', 'archiviato', '#c97a1f', 'test')`);
    try {
      const ass = await accedi(app, kc, (nonce) => claimsBase({ realm_access: { roles: ['assistenza'] }, business: ['1201170000006998'] }, nonce));
      const f1 = (await app.inject({ method: 'GET', url: '/dashboard/api/filtri', headers: { cookie: ass.sessione! } })).json();
      // un'assistenza con una sola attività non vede i colori delle altre
      expect(f1.colori_business).toEqual({ '1201170000006998': '#2f6fed' });
      // owner: tutte le attività con un colore, archiviate comprese; quelle senza colore non compaiono
      const own = await accedi(app, kc, (nonce) => claimsBase({ realm_access: { roles: ['owner'] } }, nonce));
      const f2 = (await app.inject({ method: 'GET', url: '/dashboard/api/filtri', headers: { cookie: own.sessione! } })).json();
      expect(f2.colori_business).toEqual({ 'arch-colori.it': '#c97a1f', '1201170000006998': '#2f6fed', '900000000001': '#0f9a93' });
      // i campi esistenti non cambiano
      expect(f1.business).toEqual(['1201170000006998']);
    } finally {
      await admin.query(`DELETE FROM business`);
    }
    await app.close();
  });

  it('/filtri e /piani-sla: nomi_business letti da ClickUp; senza ClickUp o con ClickUp giù resta l\'id, mai un errore (#159)', async () => {
    const finto = new ClickUpFinto();
    const { app, kc } = await costruisciDash(undefined, { clickup: finto });
    await datiDiProva(); // un documento di un'attività che poi non è più nella tabella
    await admin.query(`DELETE FROM business`);
    await admin.query(`INSERT INTO business (id, colore, aggiornato_da) VALUES ('900000000001', '#0f9a93', 'test')`); // spazio che ClickUp non conosce (404)
    try {
      const own = await accedi(app, kc, (nonce) => claimsBase({ realm_access: { roles: ['owner'] } }, nonce));
      const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: { cookie: own.sessione! } })).json();
      const f = await get('/dashboard/api/filtri');
      expect(f.nomi_business).toEqual({ '900000000001': '900000000001' }); // solo la tabella, non le etichette dei documenti (#187); spazio non trovato: l'id
      expect(f.business).toEqual(['900000000001']); // le attività vengono dalla tabella, non dai documenti (#187)
      expect(f.colori_business).toEqual({ '900000000001': '#0f9a93' });
      const p = await get('/dashboard/api/piani-sla');
      expect(p.nomi_business['1201170000006998']).toBeUndefined();
      expect(p.business).toEqual(['900000000001']);
      // ClickUp giù: 200 con l'id (le richieste stesse non falliscono)
      finto.giu = true;
      const r = await app.inject({ method: 'GET', url: '/dashboard/api/filtri', headers: { cookie: own.sessione! } });
      expect(r.statusCode).toBe(200);
      expect(r.json().nomi_business['900000000001']).toBe('900000000001');
    } finally {
      await admin.query(`DELETE FROM business`);
    }
    await app.close();
  });

  it('/filtri e /piani-sla: menu dalla tabella business (solo attive), mai dalle etichette dei documenti (#187)', async () => {
    const { app, kc } = await costruisciDash();
    await datiDiProva();
    await admin.query(`UPDATE documenti SET business = 'gazzolaelia.it'`);
    await admin.query(`DELETE FROM business`);
    await admin.query(`INSERT INTO business (id, stato, aggiornato_da) VALUES ('901510121735', 'attivo', 'test'), ('90158195857', 'attivo', 'test'), ('1201170000006998', 'archiviato', 'test')`);
    try {
      const own = await accedi(app, kc, (nonce) => claimsBase({ realm_access: { roles: ['owner'] } }, nonce));
      const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: { cookie: own.sessione! } })).json();
      expect((await get('/dashboard/api/filtri')).business).toEqual(['901510121735', '90158195857']);
      expect((await get('/dashboard/api/piani-sla')).business).toEqual(['901510121735', '90158195857']);
      const ass = await accedi(app, kc, (nonce) => claimsBase({ realm_access: { roles: ['assistenza'] }, business: ['90158195857', '1201170000006998'] }, nonce));
      expect((await app.inject({ method: 'GET', url: '/dashboard/api/filtri', headers: { cookie: ass.sessione! } })).json().business).toEqual(['90158195857']);
      // il documento con l'etichetta che non esiste più resta in "Tutte"
      expect((await get('/dashboard/api/documenti')).documenti).toHaveLength(1);
    } finally {
      await admin.query(`DELETE FROM business`);
    }
    await app.close();
  });

  it('/filtri senza ClickUp (npm run locale): nomi_business con l\'id al posto del nome, 200', async () => {
    const { app, kc } = await costruisciDash();
    await datiDiProva();
    const own = await accedi(app, kc, (nonce) => claimsBase({ realm_access: { roles: ['owner'] } }, nonce));
    const r = await app.inject({ method: 'GET', url: '/dashboard/api/filtri', headers: { cookie: own.sessione! } });
    expect(r.statusCode).toBe(200);
    expect(r.json().nomi_business).toMatchObject({ '1201170000006998': '1201170000006998' });
    await app.close();
  });

  it('amministrazione con attività in un solo claim testuale: vede gli importi, solo delle sue attività', async () => {
    const { app, kc } = await costruisciDash();
    await datiDiProva();
    const a = await accedi(app, kc, (nonce) => claimsBase({ resource_access: { [CLIENT_ID]: { roles: ['amministrazione'] } }, realm_access: undefined, business: '1201170000006998, 900000000001' }, nonce));
    const h = { cookie: a.sessione! };
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h })).json()).toMatchObject({ ruoli: ['amministrazione'], business: ['1201170000006998', '900000000001'], soldi: true });
    const k = (await app.inject({ method: 'GET', url: '/dashboard/api/kpi/panoramica?giorni=30', headers: h })).json();
    expect(k.fatturato).not.toBeNull();
    expect(k.ticket.backlog).toBe(0);
    expect(k.per_business.map((x: { business: string }) => x.business)).toEqual(['1201170000006998', '900000000001']);
    await app.close();
  });
});

describe('accesso negato', () => {
  const casi: [string, (n: string) => Record<string, unknown>, { chiave?: KeyObject; alg?: string }?][] = [
    ['firma di un\'altra chiave', (n) => claimsBase({}, n), { chiave: altra.privateKey }],
    ['nonce diverso', () => claimsBase({}, 'nonce-sbagliato')],
    ['audience diversa', (n) => claimsBase({ aud: 'altra-app' }, n)],
    ['emittente diverso', (n) => claimsBase({ iss: 'https://finto.example.org/realms/x' }, n)],
    ['token scaduto', (n) => claimsBase({ exp: Math.floor(Date.now() / 1000) - 3600 }, n)],
    ['emesso nel futuro', (n) => claimsBase({ iat: Math.floor(Date.now() / 1000) + 3600 }, n)],
    ['nessun ruolo della dashboard', (n) => claimsBase({ realm_access: { roles: ['offline_access'] } }, n)],
    ['assistenza senza attività', (n) => claimsBase({ realm_access: { roles: ['assistenza'] } }, n)],
    ['senza soggetto', (n) => claimsBase({ sub: undefined }, n)],
    ['senza acr', (n) => claimsBase({ acr: undefined }, n)],
    ['acr sbagliato', (n) => claimsBase({ acr: 'password' }, n)],
    ['amr vuoto', (n) => claimsBase({ amr: [] }, n)],
    ['amr assente', (n) => claimsBase({ amr: undefined }, n)],
    ['amr non è una lista', (n) => claimsBase({ amr: 'otp' }, n)],
    ['amr solo con metodi non ammessi', (n) => claimsBase({ amr: ['pwd', 'sms'] }, n)],
    ['auth_time assente', (n) => claimsBase({ auth_time: undefined }, n)],
    ['auth_time non numerico', (n) => claimsBase({ auth_time: 'ora' }, n)],
    ['auth_time più vecchio di 8 ore', (n) => claimsBase({ auth_time: Math.floor(Date.now() / 1000) - 8 * 3600 - 120 }, n)],
    ['auth_time nel futuro', (n) => claimsBase({ auth_time: Math.floor(Date.now() / 1000) + 3600 }, n)],
  ];
  for (const [nome, claims, o] of casi)
    it(`rifiuta: ${nome}`, async () => {
      const { app, kc } = await costruisciDash();
      const a = await accedi(app, kc, claims, o);
      expect(a.cb.statusCode).toBe(403);
      expect(a.sessione).toBeUndefined();
      expect(a.cb.body).not.toContain('kc.example.org'); // i motivi restano nei log, non al browser
      await app.close();
    });

  it('rifiuta algoritmi diversi da RS256 (HS256, none)', async () => {
    const { app, kc } = await costruisciDash();
    for (const alg of ['HS256', 'none']) {
      const a = await accedi(app, kc, (n) => claimsBase({}, n), { alg });
      expect(a.cb.statusCode).toBe(403);
      expect(a.sessione).toBeUndefined();
    }
    await app.close();
  });

  it('state sbagliato, cookie di login assente, errore da Keycloak: nessuna sessione', async () => {
    const { app, kc } = await costruisciDash();
    const sbagliato = await accedi(app, kc, (n) => claimsBase({}, n), { state: 'state-sbagliato' });
    expect(sbagliato.cb.statusCode).toBe(400);
    expect(sbagliato.sessione).toBeUndefined();
    expect(kc.stato.chiamateToken).toHaveLength(0); // senza state valido il codice non viene nemmeno scambiato
    const senzaCookie = await app.inject({ method: 'GET', url: '/dashboard/callback?code=x&state=y' });
    expect(senzaCookie.statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/dashboard/callback?error=access_denied' })).statusCode).toBe(403);
    await app.close();
  });

  it('chiave di firma ruotata: si riscarica il JWKS (al massimo una volta al minuto)', async () => {
    const { app, kc } = await costruisciDash();
    kc.stato.jwks = [{ ...jwkPubblica, kid: 'vecchia' }];
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    expect(a.cb.statusCode).toBe(403); // il token è firmato con k1, il JWKS ha solo "vecchia"
    kc.stato.jwks = [jwkPubblica];
    const b = await accedi(app, kc, (n) => claimsBase({}, n));
    expect(b.cb.statusCode).toBe(403); // entro un minuto non riscarica: protezione da raffiche di chiavi sconosciute
    expect(kc.stato.chiamateJwks).toBe(1);
    await app.close();
  });
});

describe('sessione', () => {
  it('un cookie modificato o firmato con un altro segreto non vale', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({ realm_access: { roles: ['assistenza'] }, business: ['1201170000006998'] }, n));
    const valore = a.sessione!.split('=')[1]!;
    const [corpo, firma] = valore.split('.') as [string, string];
    // promozione a owner senza ricalcolare la firma
    const falso = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(corpo, 'base64url').toString()), ruoli: ['owner'], business: null })).toString('base64url');
    for (const v of [`${falso}.${firma}`, `${corpo}.${firma[0] === 'A' ? 'B' : 'A'}${firma.slice(1)}`, corpo, `${corpo}.${firma}.extra`, 'abc'])
      expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: `__Host-dash_sess=${v}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: a.sessione! } })).statusCode).toBe(200);
    await app.close();
  });

  it('scade dopo 8 ore', async () => {
    let spostamento = 0;
    const { app, kc } = await costruisciDash(() => Date.now() + spostamento);
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const h = { cookie: a.sessione! };
    spostamento = 7 * 3600_000;
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h })).statusCode).toBe(200);
    spostamento = 9 * 3600_000;
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/dashboard', headers: h })).statusCode).toBe(302);
    await app.close();
  });

  it('uscita: azzera il cookie e rimanda al logout di Keycloak', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const r = await app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: a.sessione! } });
    expect(r.statusCode).toBe(302);
    expect(String(r.headers.location)).toContain(`${ISSUER}/protocol/openid-connect/logout`);
    expect(cookieDa(r, '__Host-dash_sess')).toMatch(/Max-Age=0/);
    await app.close();
  });

  it('un segreto o un token non compare mai nelle risposte né nel cookie di sessione', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const tutto = JSON.stringify([a.cb.headers, a.cb.body, a.cookieSessioneCompleto, a.login.headers]);
    for (const segreto of [CLIENT_SECRET, ENV_DASH.DASHBOARD_SESSION_SECRET, 'id_token']) expect(tutto).not.toContain(segreto);
    await app.close();
  });
});

describe('browser: intestazioni, cookie e uscita (#158)', () => {
  const LOCALE = { DASHBOARD_URL_BASE: 'http://127.0.0.1:4380' };

  it('/dashboard: CSP con object-src none senza indebolimenti, e le intestazioni di protezione del browser', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const r = await app.inject({ method: 'GET', url: '/dashboard', headers: { cookie: a.sessione! } });
    const csp = String(r.headers['content-security-policy']);
    for (const d of ["default-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "connect-src 'self'", 'img-src data:', 'font-src data:']) expect(csp, d).toContain(d);
    expect(csp).toMatch(/script-src 'nonce-[^']+';/);
    expect(csp).toMatch(/style-src 'nonce-[^']+';/);
    // Un solo altro sito ammesso, e solo come contenuto del riquadro dell'OTP (#188): il servizio di accesso, dalla configurazione.
    const origine = new URL(ISSUER).origin;
    expect(csp.split('; ')).toContain(`frame-src 'self' ${origine}`);
    const resto = csp.replace(`frame-src 'self' ${origine}`, '');
    for (const vietato of ['unsafe-inline', 'unsafe-eval', '*', 'http:', 'https:']) expect(resto, vietato).not.toContain(vietato);
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    // HSTS: un anno con i sottodomini, senza preload (il preload coinvolge tutto gazzolaelia.it: lo decide Elia)
    expect(r.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');
    expect(r.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(r.headers['cross-origin-resource-policy']).toBe('same-origin');
    const pp = String(r.headers['permissions-policy']);
    for (const f of ['camera', 'microphone', 'geolocation', 'payment', 'usb']) expect(pp, f).toContain(`${f}=()`);
    expect(pp).not.toMatch(/=\*|self/);
    await app.close();
  });

  it('Cache-Control: no-store su pagina, API (anche 401, 400, 404) e login', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const h = { cookie: a.sessione! };
    const risposte = [
      await app.inject({ method: 'GET', url: '/dashboard', headers: h }),
      await app.inject({ method: 'GET', url: '/dashboard', }), // 302 al login
      await app.inject({ method: 'GET', url: '/dashboard/login' }),
      await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h }),
      await app.inject({ method: 'GET', url: '/dashboard/api/me' }), // 401
      await app.inject({ method: 'GET', url: '/dashboard/api/filtri', headers: h }),
      await app.inject({ method: 'GET', url: '/dashboard/api/kpi/panoramica?da=non-una-data', headers: h }), // errore di validazione
      await app.inject({ method: 'GET', url: '/dashboard/api/non-esiste', headers: h }), // 404
      await app.inject({ method: 'POST', url: '/dashboard/logout', headers: h }),
    ];
    expect(risposte.map((r) => r.statusCode)).toContain(401);
    expect(risposte.map((r) => r.statusCode)).toContain(404);
    for (const r of risposte) {
      expect(r.headers['cache-control'], `${r.statusCode}`).toBe('no-store');
      expect(r.headers['strict-transport-security']).toBeDefined();
    }
    await app.close();
  });

  it('uscita: Clear-Site-Data (cache, storage; mai cookies) e redirect a Keycloak intatto', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const r = await app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: a.sessione! } });
    expect(r.statusCode).toBe(302);
    expect(r.headers['clear-site-data']).toBe('"cache", "storage"');
    expect(String(r.headers.location)).toContain(`${ISSUER}/protocol/openid-connect/logout`);
    const c = cookieDa(r, '__Host-dash_sess')!;
    expect(c).toMatch(/Max-Age=0/);
    expect(c).toMatch(/Secure/);
    await app.close();
  });

  it('sessione scaduta o assente su una rotta API: 401 con Clear-Site-Data; una risposta normale non lo ha', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const no = await app.inject({ method: 'GET', url: '/dashboard/api/me' });
    expect(no.statusCode).toBe(401);
    expect(no.headers['clear-site-data']).toBe('"cache", "storage"');
    const si = await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: a.sessione! } });
    expect(si.statusCode).toBe(200);
    expect(si.headers['clear-site-data']).toBeUndefined();
    await app.close();
  });

  it('cookie con https: __Host-, Path=/, Secure, HttpOnly, SameSite=Lax, senza Domain, sia di login sia di sessione', async () => {
    const { app, kc } = await costruisciDash();
    const a = await accedi(app, kc, (n) => claimsBase({}, n));
    const login = cookieDa(a.login, '__Host-dash_oidc')!;
    const sess = a.cookieSessioneCompleto!;
    for (const c of [login, sess]) {
      expect(c).toMatch(/^__Host-/);
      expect(c).toMatch(/; Path=\/;/);
      expect(c).toMatch(/; Secure/);
      expect(c).toMatch(/; HttpOnly/);
      expect(c).toMatch(/; SameSite=Lax/);
      expect(c).not.toMatch(/Domain=/i);
    }
    // il cookie di login si cancella con gli stessi attributi
    expect(cookieDa(a.cb, '__Host-dash_oidc')).toMatch(/^__Host-dash_oidc=; Path=\/;.*Max-Age=0.*Secure/);
    // il nome vecchio (senza prefisso) non apre più la sessione
    const valore = a.sessione!.split('=')[1]!;
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: `dash_sess=${valore}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: a.sessione! } })).statusCode).toBe(200);
    await app.close();
  });

  it('cookie con http (prova locale): nomi semplici, Path=/dashboard, senza Secure', async () => {
    const { app, kc } = await costruisciDash(undefined, { env: LOCALE });
    const a = await accedi(app, kc, (n) => claimsBase({}, n), { http: true });
    const login = cookieDa(a.login, 'dash_oidc')!;
    const c = a.cookieSessioneCompleto!;
    for (const x of [login, c]) {
      expect(x).toMatch(/; Path=\/dashboard;/);
      expect(x).toMatch(/; HttpOnly/);
      expect(x).toMatch(/; SameSite=Lax/);
      expect(x).not.toMatch(/Secure/);
      expect(x).not.toMatch(/__Host-/);
    }
    const r = await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: soloValore(c) } });
    expect(r.statusCode).toBe(200);
    // anche qui un cookie col prefisso non vale
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: `__Host-${soloValore(c)}` } })).statusCode).toBe(401);
    await app.close();
  });

  it('ogni login emette un nuovo identificativo di sessione (niente session fixation), anche nello stesso secondo', async () => {
    const t = Date.now();
    const { app, kc } = await costruisciDash(() => t);
    const a1 = await accedi(app, kc, (n) => claimsBase({}, n));
    const a2 = await accedi(app, kc, (n) => claimsBase({}, n));
    const dati = (v: string) => JSON.parse(Buffer.from(v.split('=')[1]!.split('.')[0]!, 'base64url').toString()) as { sid?: string; sub: string };
    const s1 = dati(a1.sessione!);
    const s2 = dati(a2.sessione!);
    expect(s1.sub).toBe(s2.sub);
    expect(s1.sid).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(s2.sid).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    expect(s1.sid).not.toBe(s2.sid);
    expect(a1.sessione).not.toBe(a2.sessione);
    // un cookie di sessione già presente nel browser non viene riusato dal login: la nuova sessione è un altro valore
    const login = await app.inject({ method: 'GET', url: '/dashboard/login', headers: { cookie: a1.sessione! } });
    const nonce = new URL(String(login.headers.location)).searchParams.get('nonce')!;
    kc.stato.risposta = () => ({ id_token: jwt(claimsBase({}, nonce)) });
    const cb = await app.inject({ method: 'GET', url: `/dashboard/callback?code=c&state=${encodeURIComponent(new URL(String(login.headers.location)).searchParams.get('state')!)}`, headers: { cookie: `${soloValore(cookieDa(login, '__Host-dash_oidc')!)}; ${a1.sessione!}` } });
    expect(cookieDa(cb, '__Host-dash_sess')).toBeDefined();
    expect(soloValore(cookieDa(cb, '__Host-dash_sess')!)).not.toBe(a1.sessione);
    await app.close();
  });
});

describe('MFA e avvisi sugli accessi (#54.5)', () => {
  it('token valido: accettato con qualunque metodo ammesso; la sessione salva acr, amr e auth_time', async () => {
    for (const amr of [['otp'], ['pwd', 'hwk'], ['swk'], ['webauthn'], ['OTP']]) {
      const { app, kc } = await costruisciDash();
      const authTime = Math.floor(Date.now() / 1000) - 3600;
      const a = await accedi(app, kc, (n) => claimsBase({ amr, auth_time: authTime }, n));
      expect(a.cb.statusCode).toBe(302);
      const corpo = JSON.parse(Buffer.from(a.sessione!.split('=')[1]!.split('.')[0]!, 'base64url').toString());
      expect(corpo).toMatchObject({ acr: 'mfa', amr, auth_time: authTime });
      await app.close();
    }
  });

  it('rifiuto per MFA mancante: avviso con ruolo e rete, mai il nome né l’email (#76, #102), e la sessione non nasce', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await costruisciDash(undefined, { accessi });
    const a = await accedi(app, kc, (n) => claimsBase({ amr: ['pwd'] }, n));
    expect(a.cb.statusCode).toBe(403);
    expect(a.sessione).toBeUndefined();
    expect(accessi).toEqual([{ motivo: 'mfa_mancante', sub: 'utente-1', ruolo: 'owner', ip: '127.0.0.1' }]);
    expect(JSON.stringify(accessi)).not.toContain('elia@example.org');
    expect(JSON.stringify(accessi)).not.toContain('Elia Prova');
    await app.close();
  });

  it('rifiuto per ruolo mancante: avviso ruolo_mancante; login di un owner: avviso login_owner', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await costruisciDash(undefined, { accessi });
    await accedi(app, kc, (n) => claimsBase({ realm_access: { roles: ['offline_access'] } }, n));
    await accedi(app, kc, (n) => claimsBase({}, n));
    expect(accessi.map((e) => e.motivo)).toEqual(['ruolo_mancante', 'login_owner']);
    expect(accessi[1]).toMatchObject({ sub: 'utente-1', ruolo: 'owner' });
    await app.close();
  });

  it('login di chi non è owner: nessun avviso', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await costruisciDash(undefined, { accessi });
    await accedi(app, kc, (n) => claimsBase({ realm_access: { roles: ['assistenza'] }, business: ['1201170000006998'] }, n));
    expect(accessi).toEqual([]);
    await app.close();
  });

  it('callback: al massimo 10 al minuto per IP, poi 429', async () => {
    const { app, kc } = await costruisciDash();
    for (let i = 0; i < 10; i++) expect((await accedi(app, kc, (n) => claimsBase({}, n))).cb.statusCode).toBe(302);
    const r = await accedi(app, kc, (n) => claimsBase({}, n));
    expect(r.cb.statusCode).toBe(429);
    expect(r.sessione).toBeUndefined();
    await app.close();
  });

  it('5 callback rifiutate dallo stesso IP bloccano per 15 minuti (anche chi poi ha un token valido) e avvisano una volta', async () => {
    let spostamento = 0;
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await costruisciDash(() => Date.now() + spostamento, { accessi });
    const rifiuto = () => app.inject({ method: 'GET', url: '/dashboard/callback?error=access_denied' });
    for (let i = 0; i < 5; i++) expect((await rifiuto()).statusCode).toBe(403);
    expect(accessi).toEqual([{ motivo: 'tentativi_ripetuti', ip: '127.0.0.1' }]);
    expect((await rifiuto()).statusCode).toBe(429);
    expect((await accedi(app, kc, (n) => claimsBase({}, n))).cb.statusCode).toBe(429);
    expect(kc.stato.chiamateToken).toHaveLength(0);
    spostamento = 14 * 60_000;
    expect((await rifiuto()).statusCode).toBe(429);
    spostamento = 16 * 60_000;
    expect((await rifiuto()).statusCode).toBe(403); // blocco finito: si torna a rifiutare normalmente
    await app.close();
  });

  it('i rifiuti vecchi di oltre 10 minuti non contano per il blocco', async () => {
    let spostamento = 0;
    const { app } = await costruisciDash(() => Date.now() + spostamento);
    const rifiuto = () => app.inject({ method: 'GET', url: '/dashboard/callback?error=x' });
    for (let i = 0; i < 4; i++) await rifiuto();
    spostamento = 11 * 60_000;
    for (let i = 0; i < 4; i++) expect((await rifiuto()).statusCode).toBe(403);
    await app.close();
  });

  it('log strutturato di login, rifiuto e logout: senza email né token', async () => {
    const { righe, logger } = logCatturato();
    const { app, kc } = await costruisciDash(undefined, { logger });
    const ok = await accedi(app, kc, (n) => claimsBase({}, n));
    await accedi(app, kc, (n) => claimsBase({ acr: undefined }, n));
    await app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: ok.sessione! } });
    const log = righe.map((r) => JSON.parse(r) as Record<string, unknown>);
    expect(log.find((l) => l.evento === 'login' && l.esito === 'ok')).toMatchObject({ sub: 'utente-1', ruoli: ['owner'], acr: 'mfa', amr: ['pwd', 'otp'] });
    expect(log.find((l) => l.evento === 'login' && l.esito === 'rifiutato')).toMatchObject({ motivo: 'mfa_mancante', sub: 'utente-1' });
    expect(log.find((l) => l.evento === 'logout')).toMatchObject({ sub: 'utente-1' });
    const testo = righe.join('');
    for (const vietato of ['elia@example.org', 'id_token', CLIENT_SECRET, ENV_DASH.DASHBOARD_SESSION_SECRET]) expect(testo).not.toContain(vietato);
    await app.close();
  });

  it('login rifiutato: nel log resta la rete ridotta, mai l\'IP intero (#58 D12, #59)', async () => {
    const { righe, logger } = logCatturato();
    const { app } = await costruisciDash(undefined, { logger });
    const r = await app.inject({ method: 'GET', url: '/dashboard/callback?error=x&state=abc', remoteAddress: '203.0.113.77' });
    expect(r.statusCode).toBe(403);
    await app.close();
    const testo = righe.join('');
    expect(testo).not.toContain('203.0.113.77');
    const log = righe.map((l) => JSON.parse(l) as Record<string, unknown>);
    const voce = log.find((l) => l.evento === 'login' && l.esito === 'rifiutato');
    expect(voce).toMatchObject({ motivo: 'errore_da_keycloak', rete: '203.0.113.0/24' });
    expect(voce).not.toHaveProperty('ip');
  });
});

describe('permessi per ruolo (#58 D15)', () => {
  const sessione = (ruoli: Ruolo[]): Sessione => ({ sub: 'u', nome: 'Prova', email: null, ruoli, business: ruoli.includes('owner') ? null : ['1201170000006998'], exp: 9_999_999_999 });
  const SOLO_OWNER = ['impostazioni', 'impostazioniBusiness', 'impostazioniVariabili', 'impostazioniFatturazione', 'impostazioniCrm', 'utenti', 'audit', 'avvisi', 'proforme'] as const;
  const OWNER_E_AMMINISTRAZIONE = ['fatture', 'fattureScrive', 'fatturePagamenti', 'crmAnagrafica'] as const;

  it('owner: tutto', () => {
    expect(Object.values(permessiDiSessione(sessione(['owner']))).every((v) => v === true)).toBe(true);
  });
  it('amministrazione: fatturazione scrivibile e pagamenti, ma nessuna impostazione, utenti o audit', () => {
    const p = permessiDiSessione(sessione(['amministrazione']));
    for (const k of SOLO_OWNER) expect(p[k], k).toBe(false);
    for (const k of OWNER_E_AMMINISTRAZIONE) expect(p[k], k).toBe(true);
    expect(p.ticketScrive).toBe(false);
  });
  it('assistenza: solo ticket e CRM operativo, niente fatturazione né impostazioni', () => {
    const p = permessiDiSessione(sessione(['assistenza']));
    for (const k of [...SOLO_OWNER, ...OWNER_E_AMMINISTRAZIONE]) expect(p[k], k).toBe(false);
    expect(p.ticketScrive).toBe(true);
    expect(p.crmScrive).toBe(true);
  });
});

describe('guasti di Keycloak e log degli errori (#54.5)', () => {
  it('Keycloak in errore (5xx) o rete caduta: 502, nessun conteggio per il blocco IP, nome e messaggio dell\u2019errore nei log', async () => {
    const { righe, logger } = logCatturato();
    const { app, kc } = await costruisciDash(undefined, { logger });
    // 6 guasti di fila (più dei 5 rifiuti che bloccano): nessun blocco
    for (let i = 0; i < 3; i++) {
      kc.stato.codiceToken = 503;
      const a = await accedi(app, kc, (n) => claimsBase({}, n));
      expect(a.cb.statusCode).toBe(502);
      expect(a.sessione).toBeUndefined();
    }
    kc.stato.codiceToken = 200;
    for (let i = 0; i < 3; i++) {
      const a = await accedi(app, kc, () => {
        throw new TypeError('fetch failed');
      });
      expect(a.cb.statusCode).toBe(502);
    }
    // un utente legittimo entra ancora
    const ok = await accedi(app, kc, (n) => claimsBase({}, n));
    expect(ok.cb.statusCode).toBe(302);
    const errori = righe.map((r) => JSON.parse(r) as Record<string, unknown>).filter((l) => l.evento === 'login' && l.esito === 'errore');
    expect(errori).toHaveLength(6);
    expect(errori.some((l) => l.errNome === 'ErroreServizioLogin' && String(l.errMsg).includes('503'))).toBe(true);
    expect(errori.some((l) => l.errNome === 'ErroreServizioLogin' && String(l.errMsg).includes('TypeError'))).toBe(true);
    expect(righe.join('')).not.toContain(CLIENT_SECRET);
    await app.close();
  });

  it('errore imprevisto (non ErroreLogin, qui un id_token che non è una stringa): 502, loggato con nome e messaggio, non conta per il blocco', async () => {
    const { righe, logger } = logCatturato();
    const { app, kc } = await costruisciDash(undefined, { logger });
    kc.stato.risposta = () => ({ id_token: 123 });
    for (let i = 0; i < 6; i++) {
      const login = await app.inject({ method: 'GET', url: '/dashboard/login' });
      const state = new URL(String(login.headers.location)).searchParams.get('state')!;
      const cb = await app.inject({ method: 'GET', url: `/dashboard/callback?code=c&state=${encodeURIComponent(state)}`, headers: { cookie: soloValore(cookieDa(login, '__Host-dash_oidc')!) } });
      expect(cb.statusCode).toBe(502);
    }
    const l = righe.map((r) => JSON.parse(r) as Record<string, unknown>).filter((x) => x.esito === 'errore');
    expect(l).toHaveLength(6);
    expect(l[0]!.errNome).toBe('TypeError');
    expect(String(l[0]!.errMsg).length).toBeGreaterThan(0);
    await app.close();
  });

  it('invalid_client o 401 del token endpoint (client rifiutato) è un guasto: 502, nessun conteggio per il blocco IP (#58)', async () => {
    const { app, kc } = await costruisciDash();
    // tentativo con la risposta d'errore scelta dal token endpoint (accedi() imposterebbe invece un id_token)
    const tenta = async (codice: number, corpo: unknown) => {
      kc.stato.codiceToken = codice;
      kc.stato.risposta = () => corpo;
      const login = await app.inject({ method: 'GET', url: '/dashboard/login' });
      const state = new URL(String(login.headers.location)).searchParams.get('state')!;
      const cb = await app.inject({ method: 'GET', url: `/dashboard/callback?code=c&state=${encodeURIComponent(state)}`, headers: { cookie: soloValore(cookieDa(login, '__Host-dash_oidc')!) } });
      return { stato: cb.statusCode, sessione: cookieDa(cb, '__Host-dash_sess') };
    };
    // 6 guasti (più dei 5 che bloccano): 401 con invalid_client, 401 senza corpo utile, 400 con invalid_client
    for (const [codice, corpo] of [[401, { error: 'invalid_client' }], [401, {}], [400, { error: 'invalid_client' }]] as const) {
      for (let i = 0; i < 2; i++) expect(await tenta(codice, corpo)).toEqual({ stato: 502, sessione: undefined });
    }
    // un codice sbagliato (invalid_grant) resta un rifiuto
    expect((await tenta(400, { error: 'invalid_grant' })).stato).toBe(403);
    // nessun blocco accumulato: un utente legittimo entra
    kc.stato.codiceToken = 200;
    const ok = await accedi(app, kc, (n) => claimsBase({}, n));
    expect(ok.cb.statusCode).toBe(302);
    await app.close();
  });

  it('un 400 del token endpoint (codice non valido) è un rifiuto e conta per il blocco', async () => {
    const { app, kc } = await costruisciDash();
    kc.stato.codiceToken = 400;
    for (let i = 0; i < 5; i++) expect((await accedi(app, kc, (n) => claimsBase({}, n))).cb.statusCode).toBe(403);
    expect((await accedi(app, kc, (n) => claimsBase({}, n))).cb.statusCode).toBe(429);
    await app.close();
  });

  it('i log non contengono code e state del callback né il codice di accesso', async () => {
    const { righe, logger } = logCatturato();
    const { app, kc } = await costruisciDash(undefined, { logger });
    const login = await app.inject({ method: 'GET', url: '/dashboard/login' });
    const dest = new URL(String(login.headers.location));
    const state = dest.searchParams.get('state')!;
    kc.stato.risposta = () => ({ id_token: jwt(claimsBase({}, dest.searchParams.get('nonce')!)) });
    const cb = await app.inject({ method: 'GET', url: `/dashboard/callback?code=CODICE-SEGRETO-1&state=${encodeURIComponent(state)}&session_state=SESS-9&iss=x`, headers: { cookie: soloValore(cookieDa(login, '__Host-dash_oidc')!) } });
    expect(cb.statusCode).toBe(302);
    // anche un callback rifiutato (state sbagliato) passa dal log della richiesta
    await app.inject({ method: 'GET', url: '/dashboard/callback?code=CODICE-SEGRETO-2&state=STATE-SBAGLIATO' });
    const testo = righe.join('');
    expect(testo).toContain('/dashboard/callback'); // la richiesta è registrata...
    for (const vietato of ['CODICE-SEGRETO-1', 'CODICE-SEGRETO-2', 'STATE-SBAGLIATO', 'SESS-9', state]) expect(testo).not.toContain(vietato); // ...senza i parametri
    await app.close();
  });
});

describe('pagina', () => {
  it('il JavaScript della pagina è sintatticamente valido e non carica nulla da fuori', () => {
    expect(() => new Script(_perTest.SCRIPT)).not.toThrow();
    const html = paginaDashboard('NONCE');
    // l'unico indirizzo è lo spazio dei nomi di SVG (un identificatore, non una risorsa che si carica)
    expect(html.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+href=/);
    expect(html).toContain('nonce="NONCE"');
  });

  it('i dati non entrano mai come HTML: solo nodi di testo; nessuno stile inline (la CSP li bloccherebbe)', () => {
    // innerHTML compare una volta sola, per le icone costanti
    expect(_perTest.SCRIPT.split('innerHTML').length - 1).toBe(1);
    expect(_perTest.SCRIPT).toContain('function E(');
    // "style:" compare solo nelle opzioni di Intl.NumberFormat (formato valuta), mai come attributo di un elemento
    expect(_perTest.SCRIPT.match(/style:\s*['"]/g)?.length).toBe(2);
    expect(_perTest.SCRIPT).not.toMatch(/setAttribute\(['"]style['"]/);
    expect(paginaDashboard('N')).not.toMatch(/\sstyle="/);
  });

  it('la home Oggi usa il guscio comune dei widget e uno scheletro con la stessa griglia; il vecchio pulsante espandi non esiste più', () => {
    for (const nome of ['function wg(', 'function wgErrore(', 'function segPicc(', 'function caricamentoOggi(', 'function widgetFatturato(', 'function widgetCoda(']) expect(_perTest.SCRIPT).toContain(nome);
    for (const nome of ['btnEspandi', 'CH_OGGI', 'eEspanso']) expect(_perTest.SCRIPT).not.toContain(nome);
    expect(_perTest.CSS).toContain('.oggi-grid');
    expect(_perTest.CSS).not.toMatch(/\.donut\.mini|\.oggi-pg|\.gauge/);
  });

  it('il portale non contiene dati di esempio: nomi di clienti, attività o indirizzi di prova', () => {
    for (const x of [/heyciar/i, /serrandasu/i, /gazzolaelia/i, /example\.org/i, /@locale/i, /\bRossi\b/, /\bVerdi\b/, /\bBianchi\b/, /Mario/, /\bAurora\b/]) expect(_perTest.SCRIPT).not.toMatch(x);
  });
});

describe('coda di Oggi (azioni sulla riga)', () => {
  /** Estrae da SCRIPT il sorgente di una funzione di primo livello (finisce alla prima "}" a inizio riga). */
  const sorgente = (nome: string): string => {
    const i = _perTest.SCRIPT.indexOf(`function ${nome}(`);
    expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
    return _perTest.SCRIPT.slice(i, _perTest.SCRIPT.indexOf('\n}\n', i) + 2);
  };
  afterEach(() => vi.useRealTimers());

  it('ha filtro, azioni, aggiornamento ottimistico e avviso con Annulla; le azioni non ricaricano mai la pagina', () => {
    for (const nome of ['impostaFiltro', 'segnaFiltro', 'azioniRiga', 'cambiaVoci', 'fineDomaniRoma', 'widgetCoda', 'contaFiltro', 'avvisoAzione']) expect(_perTest.SCRIPT).toContain(`function ${nome}(`);
    expect(_perTest.SCRIPT).toContain("new CustomEvent('oggi:filtro'");
    // dalle azioni alla fine del widget Coda niente carica(): la riga cambia sul posto
    const da = _perTest.SCRIPT.indexOf('function azioniRiga(');
    const a = _perTest.SCRIPT.indexOf('// ---- fatturato');
    expect(da).toBeGreaterThan(0);
    expect(a).toBeGreaterThan(da);
    expect(_perTest.SCRIPT.slice(da, a)).not.toMatch(/\bcarica\(/);
    // un'azione dichiara l'effetto sulle voci: "Assegna a me" risolve solo tk:prendere
    expect(sorgente('azioniRiga')).toMatch(/id!==.tk:prendere./);
  });

  it('cambiaVoci: assegnare un ticket che ha anche altre voci toglie solo "da prendere" e lascia il gruppo; con una sola voce il gruppo scende; Annulla rimette tutto', () => {
    const cambiaVoci = new Function(`${sorgente('gruppoDi')}\n${sorgente('cambiaVoci')}\nreturn cambiaVoci;`)() as (Q: unknown, r: { voci: string[] }, n: string[]) => void;
    const crea = () => ({
      voci: { 'tk:scaduti': { n: 2 }, 'tk:prendere': { n: 4 }, 'att:oggi': { n: 1 } } as Record<string, { n: number }>,
      gr: { tk: { n: 6 }, att: { n: 1 } } as Record<string, { n: number }>,
    });
    const Q = crea();
    const doppia = { voci: ['tk:scaduti', 'tk:prendere'] };
    cambiaVoci(Q, doppia, ['tk:scaduti']);
    expect(doppia.voci).toEqual(['tk:scaduti']);
    expect([Q.voci['tk:prendere']!.n, Q.voci['tk:scaduti']!.n, Q.gr.tk!.n]).toEqual([3, 2, 6]);
    cambiaVoci(Q, doppia, ['tk:scaduti', 'tk:prendere']);
    expect([Q.voci['tk:prendere']!.n, Q.voci['tk:scaduti']!.n, Q.gr.tk!.n]).toEqual([4, 2, 6]);
    const sola = { voci: ['tk:prendere'] };
    cambiaVoci(Q, sola, []);
    expect([Q.voci['tk:prendere']!.n, Q.gr.tk!.n, Q.gr.att!.n]).toEqual([3, 5, 1]);
    cambiaVoci(Q, sola, ['tk:prendere']);
    expect([Q.voci['tk:prendere']!.n, Q.gr.tk!.n]).toEqual([4, 6]);
    // mai sotto zero
    const vuoto = { voci: { 'att:oggi': { n: 0 } }, gr: { att: { n: 0 } } };
    cambiaVoci(vuoto, { voci: ['att:oggi'] }, []);
    expect([vuoto.voci['att:oggi'].n, vuoto.gr.att.n]).toEqual([0, 0]);
  });

  it('fineDomaniRoma: fine della giornata di domani a Roma, con l\u2019offset di Roma (ora legale e solare, e dopo la mezzanotte romana)', () => {
    const fine = new Function(`${sorgente('fineDomaniRoma')}\nreturn fineDomaniRoma;`)() as () => string;
    for (const [adesso, atteso] of [
      ['2026-12-02T10:00:00Z', '2026-12-03T23:59:59+01:00'],
      ['2026-07-15T10:00:00Z', '2026-07-16T23:59:59+02:00'],
      ['2026-12-02T23:30:00Z', '2026-12-04T23:59:59+01:00'], // a Roma e' gia' il 3 dicembre
      ['2026-03-28T12:00:00Z', '2026-03-29T23:59:59+02:00'], // il 29 marzo scatta l'ora legale
    ] as const) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(adesso));
      expect(fine()).toBe(atteso);
      vi.useRealTimers();
    }
  });
});

describe('pannello di espansione dei widget (P7)', () => {
  const S = _perTest.SCRIPT;
  const sorgente = (nome: string): string => {
    const i = S.indexOf(`function ${nome}(`);
    expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
    return S.slice(i, S.indexOf('\n}\n', i) + 2);
  };

  it('ha il pannello, il percorso #/oggi/w/<widget>/<parametro>, il contenitore e le cinque viste', () => {
    for (const nome of ['vaiEspanso', 'apriEspanso', 'chiudiEspanso', 'richiediChiusura', 'tastiEspanso', 'focalizzabili', 'flipVerso', 'scaricaCsv', 'csvTesto', 'csvCella', 'costruisciCoda', 'estendiCoda']) expect(S).toContain(`function ${nome}(`);
    expect(paginaDashboard('N')).toContain('id="espanso"');
    for (const v of ['fatturato', 'coda', 'ticket', 'andamento', 'stati', 'clienti']) expect(S).toMatch(new RegExp(`ESPANSI\\.${v}=`));
    expect(S).toContain("aria-modal':'true'");
    expect(S).toContain("'aria-controls':'espanso'");
    expect(S).toContain("$('#app').setAttribute('inert','')");
  });

  it('Esc: prima il menu aperto, poi il pannello, poi il resto', () => {
    // P9: in cima a Esc si nasconde il tooltip mostrato dal fuoco (WCAG 1.4.13), poi vale l'ordine di sempre
    const i = S.indexOf("if(ev.key==='Escape'){\n    tipNascondi();");
    expect(i).toBeGreaterThan(0);
    const blocco = S.slice(i, i + 900);
    const pop = blocco.indexOf('if(popAperto)'), esp = blocco.indexOf("if(espansoAperto()&&$('#modale').hidden)"), modale = blocco.indexOf("var chiuso=");
    expect(pop).toBeGreaterThan(0);
    expect(esp).toBeGreaterThan(pop);
    expect(modale).toBeGreaterThan(esp);
  });

  it('csvCella e csvTesto: virgola decimale, virgolette, protezione dalle formule, separatore ; e righe CRLF', () => {
    const csvCella = new Function(`${sorgente('csvCella')}\nreturn csvCella;`)() as (v: unknown) => string;
    const csvTesto = new Function(`${sorgente('csvCella')}\n${sorgente('csvTesto')}\nreturn csvTesto;`)() as (i: string[], r: unknown[][]) => string;
    expect(csvCella(null)).toBe('');
    expect(csvCella(undefined)).toBe('');
    expect(csvCella(12.5)).toBe('12,5');
    expect(csvCella(Number.NaN)).toBe('');
    expect(csvCella('a;b')).toBe('"a;b"');
    expect(csvCella('dice "ciao"')).toBe('"dice ""ciao"""');
    expect(csvCella('=SOMMA(A1)')).toBe("'=SOMMA(A1)");
    expect(csvCella('-1+2')).toBe("'-1+2");
    expect(csvCella('\tx')).toBe("'\tx");
    expect(csvCella('\rx')).toBe('"\'\rx"');
    expect(csvTesto(['Mese', 'Totale'], [['Gennaio', 1200.5], ['Febbraio', null]])).toBe('Mese;Totale\r\nGennaio;1200,5\r\nFebbraio;\r\n');
  });

  it('Fatturato: griglia fat, grafico a tutta altezza; da_fatturare non esteso sul client; ore(null) e apertura fallita', () => {
    expect(S).toContain("E('div',{class:'es-g fat'}");
    expect(S).toContain("altezzaFill(fill,function(h){");
    expect(S).not.toContain('manca(F.da_fatturare)');
    expect(S).toContain("function ore(h){if(h==null)return '–';");
    expect(S).toContain('ESP_CLIC=false;ESP_ORIG=null;history.replaceState');
  });

  it('il pannello non scrive HTML con dati e non usa stili in linea', () => {
    const da = S.indexOf('// ---------------------------------------------------------------- Fatturato: andamento per mese');
    expect(da).toBeGreaterThan(0);
    expect(S.slice(da)).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    expect(S).not.toContain('eEspanso');
  });
});

describe('clic su ciambella e mesi, filtri di arrivo (P6)', () => {
  const S = _perTest.SCRIPT;
  const blocco = (nome: string): string => {
    const i = S.indexOf(`function ${nome}(`);
    expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
    const fine = S.indexOf('\n', i);
    const riga = S.slice(i, fine);
    // funzione su una riga sola oppure su più righe (si chiude con "}" a inizio riga)
    return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
  };
  // compila le funzioni dello script con le variabili globali che usano (ambiente) e restituisce `ritorno`
  const compila = <T>(nomi: string[], ritorno: string, ambiente: Record<string, unknown> = {}): T =>
    new Function(...Object.keys(ambiente), `${nomi.map(blocco).join('\n')}\nreturn ${ritorno};`)(...Object.values(ambiente)) as T;

  it('rotta legge i parametri dopo il punto interrogativo e conQuery li scrive', () => {
    const rotta = (hash: string) => compila<() => { sez: string; sub: string; id: string; qs: Record<string, string> }>(['rotta'], 'rotta', { location: { hash } })();
    expect(rotta('#/ticket?stato=aperto')).toMatchObject({ sez: 'ticket', sub: '', qs: { stato: 'aperto' } });
    expect(rotta('#/ticket/att%7C12?stato=aperto%2Cin_lavorazione&x=a+b')).toMatchObject({ sez: 'ticket', sub: 'att|12', qs: { stato: 'aperto,in_lavorazione', x: 'a b' } });
    expect(rotta('#/crm/clienti/abc')).toMatchObject({ sez: 'crm', sub: 'clienti', id: 'abc' });
    expect(rotta('#/crm/clienti/abc').qs).toEqual({});
    expect(rotta('').sez).toBe('oggi');
    expect(rotta('').qs).toEqual({});
    expect(rotta('#/ticket?stato=%E0%A4%A').sez).toBe('ticket');
    expect(rotta('#/ticket?stato=%E0%A4%A').qs).toEqual({});
    // nomi come constructor o __proto__ non diventano parametri né proprietà ereditate
    const strano = rotta('#/ticket?__proto__=x&constructor=y').qs;
    expect(Object.getPrototypeOf(strano)).toBeNull();
    expect(Object.keys(strano).sort()).toEqual(['__proto__', 'constructor']);
    expect(rotta('#/ticket').qs.constructor).toBeUndefined();
    const conQuery = compila<(p: string, q: Record<string, string | null | undefined>) => string>(['conQuery'], 'conQuery');
    expect(conQuery('ticket', { stato: 'aperto' })).toBe('ticket?stato=aperto');
    expect(conQuery('ticket', { stato: 'aperto,risolto' })).toBe('ticket?stato=aperto%2Crisolto');
    expect(conQuery('ticket', { stato: '', x: null })).toBe('ticket');
  });

  it('statiDaQuery accetta solo gli stati noti, senza doppioni; etichettaStati li nomina', () => {
    const ST = { aperto: 'Da prendere', in_lavorazione: 'In lavorazione', in_attesa_cliente: 'In attesa cliente', risolto: 'Risolto', chiuso: 'Chiuso' };
    const APERTI = 'aperto,in_lavorazione,in_attesa_cliente';
    const f = compila<{ statiDaQuery: (v: unknown) => string; etichettaStati: (v: string) => string }>(['statiDaQuery', 'etichettaStati'], '{statiDaQuery:statiDaQuery,etichettaStati:etichettaStati}', { ST, APERTI });
    expect(f.statiDaQuery('aperto')).toBe('aperto');
    expect(f.statiDaQuery('aperto,boh,aperto,risolto')).toBe('aperto,risolto');
    expect(f.statiDaQuery('constructor,__proto__,toString')).toBe('');
    expect(f.statiDaQuery('')).toBe('');
    expect(f.statiDaQuery(undefined)).toBe('');
    expect(f.etichettaStati('risolto,chiuso')).toBe('Risolto, Chiuso');
    expect(f.etichettaStati(APERTI)).toBe('Aperti');
  });

  it('intervalloMese dà primo e ultimo giorno, anche a febbraio bisestile', () => {
    const f = compila<(a: number, m: number) => { da: string; a: string }>(['pad2', 'intervalloMese'], 'intervalloMese');
    expect(f(2026, 12)).toEqual({ da: '2026-12-01', a: '2026-12-31' });
    expect(f(2026, 2)).toEqual({ da: '2026-02-01', a: '2026-02-28' });
    expect(f(2028, 2)).toEqual({ da: '2028-02-01', a: '2028-02-29' });
    expect(f(2026, 4)).toEqual({ da: '2026-04-01', a: '2026-04-30' });
  });

  it('Ticket: filtro per stato dall hash, passato all API, chip rimovibile e hash che lo conserva', () => {
    expect(blocco('parametriTicket')).toContain('if(t.stato)p.stato=t.stato;');
    expect(blocco('ticketPagina')).toContain('statiDaQuery(R.qs.stato)');
    expect(blocco('ticketPagina')).toContain("if(st)t.vista='tutti'");
    expect(blocco('ticketPagina')).toContain('if(R.sub)apriTicket(R.sub);'); // #/ticket/<rif>: il rif è il secondo segmento
    expect(blocco('disegnaElencoTicket')).toContain("chipRimovibile('Stato',etichettaStati(t.stato)");
    expect(blocco('hashTicket')).toContain("conQuery('ticket'");
    expect(blocco('selezionaTicket')).toContain('hashTicket(ref)');
    expect(blocco('tastiTicket')).toContain('hashTicket()');
    expect(blocco('menuViste')).toContain("S.t.stato='';");
    expect(blocco('chipRimovibile')).toContain("'aria-label':'Togli il filtro '");
  });

  it('Home: la ciambella dei ticket apre Ticket per stato, il mese del fatturato apre Fatturazione su quel mese', () => {
    expect(blocco('widgetStati')).toContain('onClick:function(r){vaiTicketStato(r.voce);}');
    expect(blocco('vaiTicketStato')).toContain("vai(conQuery('ticket',{stato:v}))");
    expect(blocco('vaiFattureMese')).toContain("vaiFatture({tipo:'fattura',da:r.da,a:r.a})");
    const w = blocco('widgetFatturato');
    expect(w).toContain('vaiFattureMese(f.anno,i+1)');
    expect(w).toContain('cliccabile:function(i){return i<f.mese_corrente;}');
    expect(w).not.toContain("vaiEspanso('fatturato',f.anno");
    // il pannello Ticket per stato porta lo stesso filtro in Ticket
    expect(S).toContain("conQuery('ticket',{stato:fl.tipo==='stato'?fl.v:APERTI})");
    expect(blocco('vaiFatture')).toContain("S.f=Object.assign({anno:''},filtro)");
  });

  it('Fatturazione: chip del periodo rimovibile e testo del mese intero', () => {
    const MESI_L = ['Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno', 'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre'];
    const f = compila<(da?: string, a?: string) => string>(['pad2', 'intervalloMese', 'etichettaDate'], 'etichettaDate', { MESI_L, giorno: (x: string) => x.split('-').reverse().join('/') });
    expect(f('2026-12-01', '2026-12-31')).toBe('Dicembre 2026');
    expect(f('2026-12-05', '2026-12-31')).toBe('05/12/2026 – 31/12/2026');
    expect(f('2026-12-05', '')).toBe('dal 05/12/2026');
    expect(f('', '2026-12-31')).toBe('fino al 31/12/2026');
    expect(blocco('fatture')).toContain("chipRimovibile('Periodo',etichettaDate(f.da,f.a),function(){f.da=f.a='';rifai();})");
  });

  it('grafici: archi focalizzabili con Invio, invito nel tooltip solo dove il clic fa qualcosa', () => {
    const d = blocco('donut');
    expect(d).toContain("c.setAttribute('role','button');c.setAttribute('tabindex',i===0?'0':'-1')");
    expect(d).toContain("if(k==='Enter'||k===' '){ev.preventDefault();o.onClick(r);return;}");
    expect(d).toContain("role:apri?'group':'img'");
    expect(d).toContain("var apri=Boolean(o.onClick),inv=o.invito||'Clic per aprire';");
    expect(d).toContain("anello2=S2('circle',{'class':'foc'");
    expect(d).toContain("c.matches(':focus-visible')");
    // P9: il tooltip da tastiera si ancora all'intero widget (non al solo svg) e l'anello e' scuro, non blu su blu
    expect(d).toContain("svg.closest('.wg,.es-card')");
    expect(d).toContain('tipMostra(contenuto(),0,0,(wgt||svg).getBoundingClientRect())');
    expect(d).toContain('nota:nota');
    expect(blocco('tipMostra')).toContain('if(attorno){');
    expect(blocco('widgetStati')).toContain("sotto:'aperti · risolti'");
    expect(blocco('widgetStati')).toContain("'Aperti ora; risolti e chiusi degli ultimi '+t.giorni+' giorni'");
    expect(blocco('widgetStati')).toContain("r.voce==='risolto'||r.voce==='chiuso'");
    expect(blocco('widgetStati')).toContain('nota:nota');
    expect(blocco('tipDisegna')).toContain("E('div',{class:'tp-i',text:c.invito})");
    const l = blocco('lineChart');
    expect(l).toContain("c.invito=o.invito||'Clic per aprire'");
    expect(l).toContain('function cliccaSu(i){return Boolean(o.onClick)&&(!o.cliccabile||Boolean(o.cliccabile(i)));}');
    expect(l).toContain("(k==='Enter'||k===' ')&&att>=0&&cliccaSu(att)");
    expect(_perTest.CSS).toContain('.tip .tp-i{');
  });

  it('il codice nuovo rispetta le regole del portale: niente innerHTML né stili in linea, nessun nome di attività', () => {
    const pezzi = ['vaiTicketStato', 'vaiFattureMese', 'statiDaQuery', 'hashTicket', 'etichettaDate', 'chipRimovibile', 'conQuery', 'rotta', 'donut'].map(blocco).join('\n');
    expect(pezzi).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|style=/);
    expect(pezzi).not.toMatch(/heyciar|serrandasu|gazzolaelia/i);
  });
});

describe('aggiornamento automatico e stato dei dati (P8)', () => {
  const S = _perTest.SCRIPT;
  // una funzione di primo livello: su una riga sola oppure fino alla "}" a inizio riga
  const blocco = (nome: string): string => {
    const i = S.indexOf(`function ${nome}(`);
    expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
    const riga = S.slice(i, S.indexOf('\n', i));
    return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
  };
  const compila = <T>(nomi: string[], ritorno: string): T => new Function(`${nomi.map(blocco).join('\n')}\nreturn ${ritorno};`)() as T;

  it('backoff: 60 s, poi 60, 120 e 300 s dopo errori di fila; mai oltre 300 s', () => {
    const attesa = compila<(n: number) => number>(['attesaPoll'], 'attesaPoll');
    expect([0, 1, 2, 3, 4, 50].map(attesa)).toEqual([60000, 60000, 120000, 300000, 300000, 300000]);
    expect(attesa(-1)).toBe(60000);
  });

  it('dati vecchi solo oltre 5 minuti; ricarica al ritorno solo oltre 60 s', () => {
    const f = compila<{ v: (o: number | null, a: number) => boolean; r: (o: number | null, a: number) => boolean }>(['datiVecchi', 'daRicaricare'], '{v:datiVecchi,r:daRicaricare}');
    expect([f.v(0, 300000), f.v(0, 300001), f.v(null, 1)]).toEqual([false, true, true]);
    expect([f.r(0, 60000), f.r(0, 60001), f.r(null, 1)]).toEqual([false, true, true]);
  });

  it('confronto dei dati: generato_il non conta; cambia solo la sezione toccata; senza risposta precedente cambia tutto', () => {
    const f = compila<{ c: (a: unknown, b: unknown) => string[]; u: (a: unknown, b: unknown) => boolean }>(['ugualiDati', 'oggiCambi'], '{c:oggiCambi,u:ugualiDati}');
    const base = { generato_il: 'a', da_risolvere: { n: 1, righe: [{ id: 1 }, { id: 2 }] }, fatturato: null, ticket: { aperti: 3 }, clienti: { totali: 9 }, per_attivita: null };
    const copia = JSON.parse(JSON.stringify(base)) as typeof base;
    copia.generato_il = 'b';
    expect(f.c(base, copia)).toEqual([]);
    const t = JSON.parse(JSON.stringify(base)) as typeof base;
    t.ticket.aperti = 4;
    expect(f.c(base, t)).toEqual(['ticket']);
    const r = JSON.parse(JSON.stringify(base)) as typeof base;
    r.da_risolvere.righe.pop();
    expect(f.c(base, r)).toEqual(['da_risolvere']);
    expect(f.c(null, base)).toHaveLength(5);
    expect([f.u([1, 2], [1, 2]), f.u([1, 2], [2, 1]), f.u({ a: 1 }, { a: 1, b: 2 }), f.u(null, undefined), f.u([], {})]).toEqual([true, false, false, false, false]);
  });

  it('pezzi da ricostruire: solo quelli che dipendono dai dati cambiati; struttura diversa = tutto', () => {
    const f = compila<{ s: (c: string[], sx: boolean) => Record<string, boolean>; t: (a: unknown, b: unknown) => boolean }>(['oggiSlot', 'oggiStruttura'], '{s:oggiSlot,t:oggiStruttura}');
    const vero = (q: Record<string, boolean>) => Object.keys(q).filter((k) => q[k]).sort();
    expect(vero(f.s(['da_risolvere'], false))).toEqual(['coda', 'tessere']);
    expect(vero(f.s(['ticket'], false))).toEqual(['stati', 'ticket']);
    expect(vero(f.s(['ticket'], true))).toEqual(['fat', 'stati', 'ticket']);
    expect(vero(f.s(['fatturato'], false))).toEqual(['clienti', 'fat']);
    expect(vero(f.s(['per_attivita'], false))).toEqual(['clienti']);
    expect(vero(f.s([], false))).toEqual([]);
    const con = { fatturato: {}, da_risolvere: { fatturazione: {} } };
    const senza = { fatturato: null, da_risolvere: { fatturazione: null } };
    expect([f.t(con, con), f.t(con, senza), f.t(senza, { fatturato: null, da_risolvere: { fatturazione: {} } })]).toEqual([false, true, true]);
  });

  it('stato dell’indicatore: scaduta, offline, errore di rete, vecchi (oltre 5 min), ok', () => {
    const f = compila<{ st: (o: Record<string, unknown>) => string }>(['datiVecchi', 'statoAgg'], '{st:statoAgg}');
    const ok = { ok: 1000, adesso: 2000 };
    expect(f.st(ok)).toBe('ok');
    expect(f.st({ ok: 0, adesso: 300001 })).toBe('vecchi');
    expect(f.st({ ...ok, errore: new Error('x') })).toBe('rete');
    expect(f.st({ ...ok, errore: true, offline: true })).toBe('offline');
    expect(f.st({ ...ok, errore: true, offline: true, scaduta: true })).toBe('scaduta');
    expect(f.st({ ok: null, adesso: 1 })).toBe('vecchi');
  });

  it('nessun ricaricamento con scheda nascosta, pannello, finestra, palette, pannello laterale o azione in corso', () => {
    const p = compila<(c: Record<string, boolean>) => boolean>(['pollConsentito'], 'pollConsentito');
    expect(p({ visibile: true })).toBe(true);
    for (const k of ['pannello', 'modale', 'palette', 'dettaglio', 'occupato']) expect(p({ visibile: true, [k]: true }), k).toBe(false);
    expect(p({ visibile: false })).toBe(false);
  });

  it('il popover non mostra più sincronizzazioni (nessuna copia nel DB, #59): niente nomeSync né chiamata a /sync/stato', () => {
    expect(S).not.toContain('function nomeSync(');
    expect(S).not.toContain('Sincronizzazione dei dati');
    expect(S).not.toContain('id="sync"');
  });

  it('il ricaricamento usa visibilitychange, 401 senza reindirizzare, un solo timer, tasto r e il popover; l’aggiornamento non passa da carica()', () => {
    expect(S).toContain("document.addEventListener('visibilitychange'");
    expect(S).toContain('senzaLogin:true');
    expect(S).toContain("e.status===401");
    expect(S).toContain('sessioneScaduta()');
    expect(S).toMatch(/ev\.key==='r'\|\|ev\.key==='R'/);
    expect(S).toContain("['r','Aggiorna i dati ora");
    for (const nome of ['oggiAggiorna', 'oggiAggiornaPezzi', 'oggiPopover', 'oggiIndicatore', 'oggiFuoco', 'oggiRipristinaFuoco', 'oggiCostruisci']) expect(S).toContain(`function ${nome}(`);
    expect(S).toContain('Aggiorna ora');
    expect(S).toContain('Dati di ');
    expect(S).not.toContain('/sync/stato');
    // dall'aggiornamento automatico alla fine della testata niente carica() tranne il ripiego su errore di ridisegno
    const sorg = blocco('oggiAggiornaPezzi');
    expect(sorg).not.toMatch(/\bcarica\(/);
    expect(S.split('S.silenzio=true').length - 1).toBe(1);
    expect(_perTest.CSS).toContain('prefers-reduced-motion:no-preference){.ag.agg');
  });
  it('un 401 del badge in Oggi non reindirizza al login: lo gestisce la pagina con il suo invito', () => {
    const sorg = blocco('aggiornaBadge');
    expect(sorg).toContain('senzaLogin:Boolean(S.oggiVivo)');
    expect(sorg.split('{senzaLogin').length - 1).toBe(1);
    expect(sorg.match(/api\(/g)?.length).toBe(2);
    expect(sorg.match(/,opz\)/g)?.length).toBe(2);
    expect(sorg).toContain('segnaScaduta(e)');
    expect(blocco('segnaScaduta')).toContain('POLL.scaduta=true');
  });

  it('una risposta 200 senza le sezioni attese (corpo vuoto o troncato) e\u2019 un errore e passa dal backoff', () => {
    const v = compila<(r: unknown) => boolean>(['rispostaOggiValida'], 'rispostaOggiValida');
    const buona = { generato_il: 'x', da_risolvere: {}, ticket: {}, clienti: {}, fatturato: null };
    expect([v(buona), v({}), v(null), v(undefined), v('{"da_risolvere":'), v({ ...buona, ticket: undefined }), v({ ...buona, generato_il: '' })]).toEqual([true, false, false, false, false, false, false]);
    const sorg = blocco('oggiAggiorna');
    // la validazione viene prima di fine() e le eccezioni del ramo di successo arrivano al ramo d'errore (.catch)
    expect(sorg.indexOf('rispostaOggiValida(r)')).toBeGreaterThan(0);
    expect(sorg.indexOf('rispostaOggiValida(r)')).toBeLessThan(sorg.indexOf('fine();', sorg.indexOf('rispostaOggiValida(r)')));
    expect(sorg).toContain('}).catch(function(e){');
    expect(sorg).not.toMatch(/\},function\(e\)\{/);
  });

  it('"sil" si usa solo sui nodi appena ricostruiti e si toglie dopo l\u2019inserimento; non resta sulla griglia', () => {
    const sorg = blocco('oggiAggiornaPezzi');
    expect(sorg).not.toMatch(/grid\.classList\.add\('sil'\)/);
    expect(sorg).toMatch(/n\.classList\.add\('sil'\)/);
    expect(sorg).toMatch(/n\.classList\.remove\('sil'\)/);
    expect(_perTest.CSS).toContain('.sil,.sil *{animation-duration:0s!important;animation-delay:0s!important}');
    expect(_perTest.CSS).not.toContain('.oggi-grid.sil');
  });

  it('dopo 5 minuti la coda si ricostruisce anche a dati uguali; il motivo della pausa e\u2019 spiegato', () => {
    const f = compila<{ d: (t: number | null, a: number) => boolean; m: (c: Record<string, boolean>) => string | null }>(['daRicostruire', 'motivoPausa'], '{d:daRicostruire,m:motivoPausa}');
    expect([f.d(0, 300000), f.d(0, 300001), f.d(null, 1)]).toEqual([false, true, true]);
    expect(f.m({ pannello: true })).toMatch(/chiudi il pannello/);
    expect(f.m({ modale: true })).toMatch(/chiudi la finestra/);
    expect(f.m({ palette: true })).toMatch(/chiudi la finestra/);
    expect(f.m({ occupato: true, inCorso: true })).toMatch(/azione è in corso/);
    // con la sola finestra "Annulla" aperta nessun messaggio: avviso() cancellerebbe il toast Annulla e il tasto z
    expect(f.m({ occupato: true })).toBeNull();
    expect(f.m({})).toBeNull();
    const sorg = blocco('oggiAggiorna');
    expect(sorg).toContain('daRicostruire(POLL.coda,Date.now())');
    expect(sorg).toContain('motivoPausa(c)');
    expect(blocco('oggiContesto')).toContain('inCorso:oggiAzioneInCorso()');
  });

  it('la sessione scaduta ferma il badge solo in Oggi', () => {
    expect(S).toContain('if(!(S.oggiVivo&&sessioneScaduta()))aggiornaBadge();');
  });

  it('il timer di interruzione di chiama() si cancella; alla chiusura il popover riporta il fuoco sull\u2019indicatore', () => {
    const sorg = blocco('chiama');
    expect(sorg).toContain('clearTimeout(ta)');
    expect(sorg.match(/fin\(\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(blocco('chiudiPop')).toContain('p.rendiFuoco()');
    expect(blocco('oggiPopover')).toContain('p.rendiFuoco=function(){');
  });
});

describe('accessibilità (P9, WCAG 2.2 AA)', () => {
  const S = _perTest.SCRIPT;
  const CSS = _perTest.CSS;
  const html = paginaDashboard('N');
  const blocco = (nome: string): string => {
    const i = S.indexOf(`function ${nome}(`);
    expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
    const riga = S.slice(i, S.indexOf('\n', i));
    return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
  };
  // contrasto WCAG tra due colori #rrggbb
  const lum = (h: string): number => {
    const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
  };
  const contrasto = (a: string, b: string): number => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };
  const token = (blocco: string, nome: string): string => {
    const m = new RegExp(`${nome}:#([0-9a-fA-F]{3,6})[;}]`).exec(blocco);
    expect(m, `manca il token ${nome}`).not.toBeNull();
    const h = m![1]!;
    return '#' + (h.length === 3 ? [...h].map((c) => c + c).join('') : h);
  };
  const chiaro = /:root,html\[data-tema="chiaro"\]\{([^}]*)\}/.exec(CSS)![1]!;
  const scuro = /html\[data-tema="scuro"\]\{([^}]*)\}/.exec(CSS)![1]!;
  // tema automatico con sistema scuro: stessi token del tema scuro ma in un blocco a parte (@media prefers-color-scheme:dark)
  const autoScuro = /@media \(prefers-color-scheme:dark\)\{\s*html\[data-tema="auto"\]\{([^}]*)\}/.exec(CSS)![1]!;

  it('pagina: lingua, salto al contenuto, contenuto focalizzabile, regioni di stato sempre presenti', () => {
    expect(html).toContain('<html lang="it"');
    expect(html).toMatch(/<a class="salta" href="#vista">Vai al contenuto<\/a><div id="app">/);
    expect(html).toContain('<main id="vista" tabindex="-1">');
    expect(html).toContain('<div id="annuncio" class="sr" role="status" aria-live="polite"></div>');
    expect(html).toContain('<div id="allarme" class="sr" role="alert"></div>');
    // il toast non e' piu' una regione live: lo e' #annuncio (una regione che compare col suo testo spesso non si legge)
    expect(html).toContain('<div id="avviso" hidden></div>');
    // il collegamento non deve cambiare l'hash (il router vive li'): si sposta solo il fuoco
    expect(S).toContain("closest('a.salta')");
    expect(S).toMatch(/closest\('a\.salta'\);if\(!a\)return;\s*ev\.preventDefault\(\);var v=\$\('#vista'\);v\.focus\(\)/);
    expect(CSS).toMatch(/\.salta\{position:fixed;[^}]*top:-60px/);
    expect(CSS).toContain('.salta:focus,.salta:focus-visible{top:12px');
  });

  it('titolo della pagina: cambia con la rotta (anche per i pannelli di Oggi) e viene annunciato', () => {
    const pre = S.slice(S.indexOf('var NOMI_SEZ='), S.indexOf('var ULTIMO_TITOLO'));
    const mk = (rotta: unknown, espansi: unknown) =>
      new Function('rotta', 'ESPANSI', `${pre}\n${blocco('titoloRotta')}\nreturn titoloRotta;`)(() => rotta, espansi) as () => string;
    const r = (sez: string, sub = '', id = '') => ({ sez, sub, id, par: '', qs: {} });
    expect(mk(r('oggi'), {})()).toBe('Oggi · Gestione');
    expect(mk(r('ticket', 'ABC-1'), {})()).toBe('Ticket · Gestione');
    expect(mk(r('crm', 'clienti'), {})()).toBe('Clienti · CRM · Gestione');
    expect(mk(r('crm', 'clienti', 'c4'), {})()).toBe('Scheda cliente · CRM · Gestione');
    expect(mk(r('fatture', 'rif'), {})()).toBe('Fatturazione · Gestione');
    expect(mk(r('impostazioni', 'sla'), {})()).toBe('SLA · Impostazioni · Gestione');
    expect(mk(r('impostazioni', 'variabili'), {})()).toBe('Variabili · Impostazioni · Gestione');
    expect(mk(r('impostazioni', 'business'), {})()).toBe('Business · Impostazioni · Gestione');
    expect(mk(r('impostazioni', 'utenti'), {})()).toBe('Utenti · Impostazioni · Gestione');
    expect(mk(r('impostazioni', 'registro'), {})()).toBe('Registro attività · Impostazioni · Gestione');
    expect(mk(r('oggi', 'w', 'coda'), { coda: { titolo: 'Da fare adesso' } })()).toBe('Da fare adesso · Oggi · Gestione');
    const av = blocco('aggiornaTitolo');
    expect(av).toContain('document.title=t');
    expect(av).toContain('annuncia(');
    // chiamato a ogni cambio di rotta, anche quando si apre o si chiude solo il pannello
    const c = _perTest.SCRIPT.slice(_perTest.SCRIPT.indexOf('function carica('));
    expect((c.slice(0, c.indexOf('function piedePagina')).match(/aggiornaTitolo\(true\)/g) ?? []).length).toBe(2);
  });

  it('contrasti AA nei due temi: testi, stati ambra e rosso, controlli (3:1) e colori dei grafici (3:1)', () => {
    for (const [tema, t] of [['chiaro', chiaro], ['scuro', scuro], ['auto scuro', autoScuro]] as const) {
      const sup = token(t, '--sup');
      const fondi = ['--bg', '--sup', '--sup2', '--hov', '--sel', '--gryS'].map((n) => token(t, n));
      for (const f of ['--ink', '--ink2', '--mut'] as const) for (const g of fondi) expect(contrasto(token(t, f), g), `${tema} ${f} su ${g}`).toBeGreaterThanOrEqual(4.5);
      for (const [f, g] of [['--accInk', '--accSoft'], ['--redInk', '--redSoft'], ['--ambInk', '--ambSoft'], ['--grnInk', '--grnSoft'], ['--accInk', '--sup'], ['--redInk', '--sup'], ['--ambInk', '--sup'], ['--grnInk', '--sup'], ['--onacc', '--acc']] as const)
        expect(contrasto(token(t, f), token(t, g)), `${tema} ${f} su ${g}`).toBeGreaterThanOrEqual(4.5);
      // WCAG 1.4.11: bordo dei campi, interruttori spenti, anello del fuoco, serie dei grafici
      for (const f of ['--ctl', '--acc', '--ch1', '--ch2', '--ch3', '--ch4', '--ch5', '--ch6']) expect(contrasto(token(t, f), sup), `${tema} ${f} su --sup`).toBeGreaterThanOrEqual(3);
    }
    // iniziali nei cerchi colorati (testo 12 px): chiaro e scuro
    const coppie = (re: RegExp): Map<string, [string, string]> => new Map([...CSS.matchAll(re)].map((m) => [m[1]!, [m[2]!, m[3]!] as [string, string]]));
    const av = coppie(/(?<=^|\})\.av\.c(\d)\{background:(#[0-9a-f]{6});color:(#[0-9a-f]{6})\}/gm);
    expect(av.size).toBe(8);
    for (const [k, [bg, fg]] of av) expect(contrasto(fg, bg), `avatar chiaro c${k}`).toBeGreaterThanOrEqual(4.5);
    const avS = coppie(/html\[data-tema="scuro"\] \.av\.c(\d)\{background:(#[0-9a-f]{6});color:(#[0-9a-f]{6})\}/g);
    expect(avS.size).toBe(8);
    for (const [k, [bg, fg]] of avS) expect(contrasto(fg, bg), `avatar scuro c${k}`).toBeGreaterThanOrEqual(4.5);
    const avA = coppie(/html\[data-tema="auto"\] \.av\.c(\d)\{background:(#[0-9a-f]{6});color:(#[0-9a-f]{6})\}/g);
    expect(avA.size).toBe(8);
    for (const [k, [bg, fg]] of avA) expect(contrasto(fg, bg), `avatar auto scuro c${k}`).toBeGreaterThanOrEqual(4.5);
    // i campi usano il bordo a 3:1, non quello decorativo
    expect(CSS).toContain('select,input,textarea{background:var(--sup);border:1px solid var(--ctl)');
  });

  it('obiettivi di almeno 24x24 px (WCAG 2.5.8) e interruttori a 40x24', () => {
    expect(CSS).toMatch(/\.tl-mb\{[^}]*height:24px/);
    expect(CSS).toMatch(/\.cd-all\{min-height:24px/);
    expect(CSS).toMatch(/\.es-lnk\{[^}]*min-height:24px/);
    expect(CSS).toMatch(/\.es-ord\{[^}]*min-height:24px/);
    expect(CSS).toMatch(/\.ag-bb\{[^}]*height:24px/);
    expect(CSS).toMatch(/input\.sw\[type=checkbox\]\{[^}]*width:40px;height:24px/);
    expect(CSS).toContain('.es-ct input[type=checkbox]{width:24px;height:24px}');
    expect(CSS).toContain('.tbl td a,.es-tbl td a,.kd a,.li a,.kv a{display:inline-flex;align-items:center;min-height:24px}');
  });

  it('fuoco: anello scuro sull’arco, tooltip da tastiera ancorato al widget e chiudibile con Esc', () => {
    const d = blocco('donut');
    expect(d).toContain("stroke:'var(--ink)'");
    expect(d).not.toContain("stroke:'var(--acc)'");
    expect(d).toContain("svg.closest('.wg,.es-card')");
    expect(d).toContain("if(k==='Escape'){if(TIP&&TIP.classList.contains('on')){ev.stopPropagation();disattiva();}return;}");
    // tooltip "hoverable" (WCAG 1.4.13): il puntatore puo' entrarci, chiusura ritardata di 300 ms annullata da pointerenter
    expect(CSS).toContain('.tip.on{visibility:visible;opacity:1;pointer-events:auto}');
    expect(CSS).toMatch(/\.tip\{[^}]*pointer-events:none/);
    expect(blocco('tipNodo')).toContain("TIP.addEventListener('pointerenter',tipTrattieni);TIP.addEventListener('pointerleave',tipRilascia)");
    expect(blocco('tipRilascia')).toContain('setTimeout(');
    expect(blocco('tipRilascia')).toContain(',300)');
    expect(blocco('tipMostra')).toContain('tipTrattieni()');
    expect(blocco('tipNascondi')).toContain('tipTrattieni()');
    expect(d).toContain("c.addEventListener('pointerleave',function(){disattiva(true);})");
    expect(blocco('lineChart')).toContain("hit.addEventListener('pointerleave',function(){disattiva(true);})");
    expect(blocco('tipSu')).toContain("addEventListener('pointerleave',tipRilascia)");
    expect(S).toContain("el.addEventListener('pointerleave',tipRilascia)");
    // uscite non da puntatore (fuoco perso, Esc, scorrimento, cambio pagina): subito
    expect(S).toContain("window.addEventListener('scroll',tipNascondi,true)");
    expect(blocco('lineChart')).toContain("else if(k==='Escape'){if(TIP&&TIP.classList.contains('on')){ev.stopPropagation();disattiva();}}");
    expect(S).toContain('tipNascondi(); // un tooltip mostrato dal fuoco si toglie con Esc');
    // nessun elemento perde l'indicatore del fuoco con una regola generica
    expect(CSS).toContain(':focus-visible{outline:2px solid var(--acc);outline-offset:1px');
    expect(CSS).not.toMatch(/\*:focus\{outline:\s*(none|0)/);
  });

  it('menu: aria-expanded, fuoco sulla prima voce da tastiera, frecce, Tab ed Esc riportano il fuoco sul pulsante', () => {
    const p = blocco('popover');
    expect(p).toContain("ancora.setAttribute('aria-expanded','true')");
    expect(p).toContain('p.rendiFuoco=function(){if(p.ancora.isConnected)p.ancora.focus');
    // il tipo di popup dipende dal contenuto: menu solo se ci sono voci menuitem, altrimenti dialog
    expect(p).toContain("var isMenu=!!$('[role=menuitem]',p);p.setAttribute('role',isMenu?'menu':'dialog')");
    expect(p).toContain("ancora.setAttribute('aria-haspopup',isMenu?'menu':'dialog')");
    // con un popover aperto sul selettore attivita' o sulla scheda utente, il ridisegno della barra laterale lo riaggancia al pulsante nuovo
    expect(blocco('menu')).toContain('pa.ancora=nu');
    expect(p).toContain("if(k==='Tab'){chiudiPop();return;}");
    expect(p).toContain("k==='Home'");
    expect(p).toContain('if(DA_TASTIERA){var primo=vociDelMenu(p)[0]');
    expect(blocco('chiudiPop')).toContain("p.ancora.setAttribute('aria-expanded','false')");
    expect(blocco('chiudiPop')).toContain('p.rendiFuoco()');
  });

  it('finestre: aria-modal, nome da aria-labelledby, Tab intrappolato, fuoco restituito alla chiusura', () => {
    const m = blocco('modale');
    expect(m).toContain("role:'dialog','aria-modal':'true','aria-labelledby':'modale-t'");
    expect(m).toContain('trappolaTab(ev,dlg)');
    expect(blocco('chiudiModale')).toContain("rendiOrigine('modale',m)");
    expect(blocco('drawer')).toContain("d.setAttribute('role','dialog')");
    expect(blocco('chiudiDrawer')).toContain("rendiOrigine('dettaglio',d)");
    const pal = blocco('paletta');
    expect(pal).toContain("role:'combobox'");
    expect(pal).toContain("role:'dialog','aria-modal':'true'");
    expect(pal).toContain("role:'option'");
    expect(pal).toContain("setAttribute('aria-activedescendant'");
    expect(pal).toContain("rendiOrigine('palette',p)");
    expect(blocco('trappolaTab')).toContain('focalizzabili(contenitore)');
  });

  it('messaggi: regioni live sempre presenti, errori come alert, toast che resta con mouse o fuoco sopra', () => {
    expect(blocco('annuncia')).toContain("$(urgente?'#allarme':'#annuncio')");
    expect(blocco('avviso')).toContain('annuncia(msg,Boolean(err))');
    // con le scorciatoie spente: niente "Premi Z", niente kbd ne' aria-keyshortcuts, durata doppia (WCAG 2.1.4, 2.2.1)
    const az = blocco('avvisoAzione');
    expect(az).toContain("annuncia(tasti?msg+'. Premi Z per annullare.':msg+'. '+etichetta+' è disponibile.',false)");
    expect(az).toContain('timerAvviso((ms||6000)*(tasti?1:2))');
    expect(az).toMatch(/tasti\?E\('button'[^\n]*'aria-keyshortcuts':'z'[^\n]*E\('kbd'[^\n]*:E\('button',\{type:'button',class:'av-az',on:\{click:vai0\}\},etichetta\)/);
    expect(S).toContain("a.addEventListener('mouseenter',fermaAvviso)");
    expect(S).toContain("a.addEventListener('focusin',fermaAvviso)");
    expect(blocco('errVista')).toContain("role:'alert'");
    // caricamento: aria-busy sulla pagina e testo per i lettori; gli scheletri sono nascosti
    expect(blocco('caricamento')).toContain("v.setAttribute('aria-busy','true')");
    expect(blocco('caricamento')).toContain("text:'Caricamento in corso'");
    expect(blocco('pagina')).toContain("v.removeAttribute('aria-busy')");
    expect(blocco('caricamentoOggi')).toContain("'aria-busy':'true'");
    expect(blocco('caricamentoOggi')).toContain("text:'Caricamento in corso'");
  });

  it('nomi accessibili: pulsanti solo icona con nome, avatar con nome, pallino decorativo, campi con etichetta', () => {
    expect(blocco('btn')).toContain('NOMI_ICONE[icona]');
    expect(S).toContain("'ic','scarica','Esporta i ticket in CSV'");
    // l'avatar accanto al nome e' decorativo; da solo (assegnatario in una riga) e' un'immagine col nome
    expect(blocco('av')).toContain("{role:'img','aria-label':nome||'Non assegnato'}:{'aria-hidden':'true'}");
    expect(S).toContain('av(x.assegnato_a,null,true)');
    expect(S).toContain("'aria-label':'Attività: '+(S.business?nomeBiz(S.business):'Tutte le attività')"); // il nome da ClickUp, non l'id (#159)
    expect(blocco('puntoBiz')).toContain("'aria-hidden':'true'");
    expect(S).toContain("'aria-label':'Nuova nota'");
    expect(S).toContain("'aria-label':'Promemoria'");
    expect(S).toContain("'aria-label':'Commento interno'");
    expect(blocco('kv')).toContain("c.setAttribute('aria-labelledby',id)");
    expect(S).toContain("E('h1',{class:'sr',text:'Ticket'})");
    // la sidebar: voce corrente e fuoco conservato quando il menu si ridisegna
    expect(blocco('menu')).toContain("'aria-current':R.sez===v.id");
    expect(blocco('menu')).toContain("l.querySelector('[data-nav=\"'+chiave+'\"]')");
  });

  it('tastiera: righe cliccabili raggiungibili, ordinamento con pulsante e aria-sort, trattative spostabili senza trascinare, frecce nella coda', () => {
    expect(S).toContain("else if(k==='tasto'){");
    expect(S.match(/tasto:'link',on/g)?.length).toBe(2); // documenti nella scheda cliente e schede dei duplicati
    expect(S).toContain("class:'rl',text:(x.tipo==='fattura'");
    expect(S).toContain("E('a',{class:'rl',href:'#/crm/clienti/'");
    expect(S).toContain("E('button',{type:'button',class:'rl','aria-current'");
    expect(S).toContain("E('caption',{class:'sr',text:'Clienti in anagrafica'})");
    expect(S).toContain("E('caption',{class:'sr',text:'Documenti emessi'})");
    // WCAG 2.5.7: alternativa al trascinamento delle trattative
    expect(S).toContain("'aria-label':'Sposta il lead: '+x.nome");
    expect(S).toContain('spostaLead(x.id,s.nome,pi)');
    // coda di Oggi (role=grid): frecce su e giu oltre a j e k, solo con il fuoco dentro l'elenco
    expect(S).toContain("var freccia=(k==='ArrowDown'||k==='ArrowUp')&&ev.target&&lista.contains(ev.target)");
    // ogni intestazione di tabella ha scope; nessun th senza scope, tranne quelli costruiti con scope dinamico
    expect(S.match(/E\('th',\{(?![^}]*scope)[^}]*\}/g) ?? []).toEqual([]);
  });

  it('scorciatoie a un solo tasto: spegnibili (WCAG 2.1.4), Esc e Cmd/Ctrl+K restano', () => {
    expect(blocco('scorciatoieAttive')).toContain("pref('scorciatoie','si')!=='no'");
    const i = S.indexOf('if(!scorciatoieAttive())return;');
    expect(i).toBeGreaterThan(0);
    expect(i).toBeLessThan(S.indexOf("if(ev.key==='/'){"));
    expect(i).toBeGreaterThan(S.indexOf("if(ev.key==='Escape'){"));
    expect(i).toBeGreaterThan(S.indexOf("if((ev.metaKey||ev.ctrlKey)&&(ev.key==='k'"));
    expect(S).toContain("setPref('scorciatoie',ev.target.checked?'si':'no')");
  });

  it('movimento ridotto e schermi stretti: nessuna animazione con prefers-reduced-motion, una colonna sotto i 560 px, contrasto forzato', () => {
    expect(CSS).toContain('@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}');
    expect(S).toContain("window.matchMedia('(prefers-reduced-motion: reduce)')");
    expect(S).toContain("mqRidotto.addEventListener('change'");
    expect(CSS).toContain('@media (max-width:560px){');
    expect(CSS).toContain('.oggi-grid{grid-template-columns:minmax(0,1fr);padding:12px}');
    expect(CSS).toContain('.es-g,.es-g.fat{grid-template-columns:minmax(0,1fr)}');
    expect(CSS).toContain('@media (forced-colors:active){');
  });

  it('regole del portale rispettate: niente style inline, un solo innerHTML, niente dati di esempio', () => {
    expect(S.split('innerHTML').length - 1).toBe(1);
    expect(html).not.toMatch(/\sstyle="/);
    expect(S).not.toMatch(/setAttribute\(['"]style['"]/);
    for (const x of [/heyciar/i, /serrandasu/i, /gazzolaelia/i, /@locale/i, /\bRossi\b/]) expect(S).not.toMatch(x);
  });
});

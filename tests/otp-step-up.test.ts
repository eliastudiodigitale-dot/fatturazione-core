// OTP step-up (#112, #118): anche con la sessione attiva via cookie, ogni operazione del portale (letture e azioni) chiede che l'OTP di Keycloak sia stato inserito
// negli ultimi 5 minuti; altrimenti 401 `otp_richiesto` e il portale apre la riautenticazione: solo OTP (#119), con il login completo (prompt=login, max_age=0)
// come ripiego. Keycloak finto, Postgres di prova.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { FINESTRA_OTP_MINUTI, firma, richiediOtpRecente, statoOtp, type Sessione } from '../src/dashboard-auth.js';
import { ROTTE_SENZA_OTP } from '../src/dashboard.js';
import type { EventoAccesso } from '../src/notifiche.js';
import { admin, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const ISSUER = 'https://kc.example.org/realms/business';
const URL_BASE = 'https://gestione.example.org';
const CLIENT_ID = 'gestione';
const SEGRETO = 's'.repeat(40);
const ENV = {
  KEYCLOAK_ISSUER: ISSUER,
  KEYCLOAK_CLIENT_ID: CLIENT_ID,
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
};

// ------------------------------------------------------------------ Keycloak finto (come tests/dashboard.test.ts)
const coppia = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkPubblica = { ...coppia.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64u = (x: object | Buffer) => Buffer.from(Buffer.isBuffer(x) ? x : JSON.stringify(x)).toString('base64url');
function jwt(claims: Record<string, unknown>): string {
  const h = b64u({ alg: 'RS256', typ: 'JWT', kid: 'k1' });
  const c = b64u(claims);
  return `${h}.${c}.${b64u(createSign('sha256').update(`${h}.${c}`).sign(coppia.privateKey))}`;
}
function keycloakFinto() {
  const stato = { risposta: undefined as undefined | (() => unknown) };
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFn = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === `${ISSUER}/.well-known/openid-configuration`)
      return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`, token_endpoint: `${ISSUER}/protocol/openid-connect/token`, jwks_uri: `${ISSUER}/protocol/openid-connect/certs` });
    if (u.endsWith('/certs')) return json({ keys: [jwkPubblica] });
    if (u.endsWith('/token')) return stato.risposta ? json(stato.risposta()) : json({}, 400);
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { stato, fetchFn };
}
const adesso = () => Math.floor(Date.now() / 1000);
const claims = (nonce: string, extra: Record<string, unknown> = {}) => ({
  iss: ISSUER, aud: CLIENT_ID, sub: 'sub-owner-1', name: 'Elia Prova', email: 'elia@example.org', iat: adesso(), exp: adesso() + 300, auth_time: adesso(), acr: 'mfa', amr: ['pwd', 'otp'], nonce, realm_access: { roles: ['owner'] }, ...extra,
});

// ------------------------------------------------------------------ sessioni
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
/** Cookie di sessione: `eta` = secondi dall'ultimo OTP (auth_time); null = nessun auth_time. */
const cookie = (ruoli: Ruolo[], eta: number | null, sub = 'sub-owner-1') =>
  `__Host-dash_sess=${firma({ sub, nome: 'Elia Prova', email: 'elia@example.org', ruoli, business: ruoli.includes('owner') ? null : ['1201170000006998'], exp: adesso() + 3600, ...(eta === null ? {} : { auth_time: adesso() - eta }) }, SEGRETO)}`;
const scrive = (c: string) => ({ cookie: c, 'x-richiesta': 'portale', origin: URL_BASE });
const soloValore = (setCookie: string) => setCookie.split(';')[0]!;
function cookieDa(res: { headers: Record<string, unknown> }, nome: string): string | undefined {
  const raw = res.headers['set-cookie'];
  const lista = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  return lista.find((c) => c.startsWith(`${nome}=`));
}

async function portale(o: { otp?: boolean; ora?: () => number; accessi?: EventoAccesso[]; logger?: unknown } = {}) {
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const kc = keycloakFinto();
  const dashboard = { fetchFn: kc.fetchFn, otpStepUp: o.otp, ora: o.ora, ...(o.accessi ? { notif: { anomalia() {}, accesso: (e: EventoAccesso) => void o.accessi!.push(e) } } : {}) };
  const t = await costruisci({ pool, cfg: cfgTest(ENV), dashboard, logger: o.logger });
  return { ...t, kc };
}

/** Il codice d'errore del corpo, se la risposta è JSON (le esportazioni e le pagine non lo sono). */
const codiceDi = (res: { body: string }): unknown => {
  try {
    return (JSON.parse(res.body) as { codice?: unknown }).codice;
  } catch {
    return undefined;
  }
};

/** Elenco (metodo, percorso) delle rotte /dashboard/api dall'albero di Fastify: è la fonte vera, non un elenco scritto a mano. */
function rotteDelPortale(albero: string): { metodo: string; percorso: string }[] {
  const out: { metodo: string; percorso: string }[] = [];
  const pila: string[] = [];
  for (const riga of albero.split('\n')) {
    const m = /^((?:[│ ]{3} |    )*)(?:├── |└── )(\S+)(?: \(([^)]*)\))?$/.exec(riga);
    if (!m) continue;
    const livello = m[1]!.length / 4;
    pila.length = livello;
    pila[livello] = m[2]!;
    if (!m[3]) continue;
    const percorso = pila.join('');
    for (const metodo of m[3].split(', ')) if (metodo !== 'HEAD' && percorso.startsWith('/dashboard/api/')) out.push({ metodo, percorso });
  }
  return out;
}

describe('regola dell’OTP recente (funzioni pure)', () => {
  const sessione = (authTime?: number): Sessione => ({ sub: 'u', nome: 'U', email: null, ruoli: ['owner'], business: null, exp: 9_999_999_999, auth_time: authTime });
  const ORA = 1_800_000_000;
  const ORA_MS = ORA * 1000;

  it('la finestra è di 5 minuti, fissata nel codice', () => {
    expect(FINESTRA_OTP_MINUTI).toBe(5);
  });

  it('entro 5 minuti (estremi compresi) passa; oltre, o senza auth_time, 401 otp_richiesto con rifai_login e url_login', () => {
    expect(richiediOtpRecente(sessione(ORA - 10), ORA_MS)).toBeUndefined();
    expect(richiediOtpRecente(sessione(ORA - 300), ORA_MS)).toBeUndefined();
    for (const s of [sessione(ORA - 301), sessione(ORA - 3600), sessione(undefined), sessione(Number.NaN)]) {
      const r = richiediOtpRecente(s, ORA_MS)!;
      expect(r.stato).toBe(401);
      expect(r.corpo).toEqual({ errore: 'inserisci di nuovo il codice OTP', codice: 'otp_richiesto', otp_richiesto: true, rifai_login: true, url_login: '/dashboard/login?riautentica=1' });
    }
  });

  it('statoOtp: validità e secondi che restano', () => {
    expect(statoOtp(sessione(ORA - 100), ORA_MS)).toEqual({ valido: true, residuo_s: 200 });
    expect(statoOtp(sessione(ORA - 300), ORA_MS)).toEqual({ valido: true, residuo_s: 0 });
    expect(statoOtp(sessione(ORA - 301), ORA_MS)).toEqual({ valido: false, residuo_s: 0 });
    expect(statoOtp(sessione(undefined), ORA_MS)).toEqual({ valido: false, residuo_s: 0 });
  });
});

describe('ogni rotta /dashboard/api chiede l’OTP (acceso per default)', () => {
  it('senza OTP recente, TUTTE le rotte tranne le esenti rispondono 401 otp_richiesto (letture e azioni), con qualunque ruolo', async () => {
    const { app } = await portale({ otp: undefined });
    const rotte = rotteDelPortale(app.printRoutes({ commonPrefix: false }));
    expect(rotte.length).toBeGreaterThan(70); // l'elenco vero, non vuoto per un errore di lettura
    expect(rotte.filter((r) => r.metodo === 'GET').length).toBeGreaterThan(30);
    expect(rotte.filter((r) => r.metodo !== 'GET').length).toBeGreaterThan(30);
    for (const e of ROTTE_SENZA_OTP) expect(rotte.some((r) => r.percorso === e), `esenzione senza rotta: ${e}`).toBe(true);
    for (const ruolo of ['owner', 'amministrazione', 'assistenza'] as const) {
      const h = scrive(cookie([ruolo], 3600));
      for (const r of rotte) {
        const url = r.percorso.replace(/:[A-Za-z]+/g, 'x1');
        const res = await app.inject({ method: r.metodo as 'GET', url, headers: h, ...(r.metodo === 'GET' || r.metodo === 'DELETE' ? {} : { payload: {} }) });
        if (ROTTE_SENZA_OTP.has(r.percorso)) {
          expect(codiceDi(res), `${r.metodo} ${r.percorso} è esente`).not.toBe('otp_richiesto');
        } else {
          expect(res.statusCode, `${ruolo} ${r.metodo} ${r.percorso}`).toBe(401);
          expect(res.json(), `${ruolo} ${r.metodo} ${r.percorso}`).toMatchObject({ codice: 'otp_richiesto', otp_richiesto: true, rifai_login: true, url_login: '/dashboard/login?riautentica=1' });
        }
      }
    }
    await app.close();
  });

  it('con l’OTP appena inserito nessuna rotta risponde otp_richiesto (altri esiti, come 400 o 403, sono della rotta)', async () => {
    const { app } = await portale({ otp: undefined });
    const rotte = rotteDelPortale(app.printRoutes({ commonPrefix: false }));
    const h = scrive(cookie(['owner'], 10));
    for (const r of rotte) {
      const url = r.percorso.replace(/:[A-Za-z]+/g, 'x1');
      const res = await app.inject({ method: r.metodo as 'GET', url, headers: h, ...(r.metodo === 'GET' || r.metodo === 'DELETE' ? {} : { payload: {} }) });
      expect(codiceDi(res), `${r.metodo} ${r.percorso}`).not.toBe('otp_richiesto');
    }
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: h })).statusCode).toBe(200);
    await app.close();
  });

  it('esenti: /me (con lo stato dell’OTP), il conteggio avvisi e il servizio; con OTP scaduto /me dice valido false', async () => {
    const { app } = await portale({});
    const h = { cookie: cookie(['owner'], 3600) };
    const me = await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h });
    expect(me.statusCode).toBe(200);
    expect(me.json().otp).toEqual({ valido: false, residuo_s: 0, attivo: true });
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/avvisi/conteggio', headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/impostazioni/variabili/servizio', headers: h })).statusCode).toBe(200);
    const recente = (await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: cookie(['owner'], 60) } })).json().otp;
    expect(recente.valido).toBe(true);
    expect(recente.residuo_s).toBeGreaterThan(230);
    expect(recente.residuo_s).toBeLessThanOrEqual(240);
    await app.close();
  });

  it('le esenzioni sono tre e solo queste (nessuna lettura di dati di clienti o documenti)', () => {
    expect([...ROTTE_SENZA_OTP].sort()).toEqual(['/dashboard/api/avvisi/conteggio', '/dashboard/api/impostazioni/variabili/servizio', '/dashboard/api/me']);
  });

  it('senza sessione resta il 401 di sempre (sessione scaduta o assente), non otp_richiesto; la pagina /dashboard rimanda al login', async () => {
    const { app } = await portale({});
    const r = await app.inject({ method: 'GET', url: '/dashboard/api/ticket' });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toEqual({ errore: 'sessione scaduta o assente' });
    expect((await app.inject({ method: 'GET', url: '/dashboard' })).statusCode).toBe(302);
    await app.close();
  });

  it('non tocca healthz, readyz, /v1 con token e i webhook', async () => {
    const { app } = await portale({});
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    const v1 = await app.inject({ method: 'GET', url: '/v1/riepilogo', headers: { authorization: 'Bearer token-sbagliato' } });
    expect(v1.statusCode).toBe(401);
    expect(codiceDi(v1)).not.toBe('otp_richiesto');
    const wh = await app.inject({ method: 'POST', url: '/webhooks/stripe', payload: '{}' });
    expect(codiceDi(wh)).not.toBe('otp_richiesto');
    await app.close();
  });

  it('il confine è alla finestra: con l’orologio a 299 e 300 secondi passa, a 301 no', async () => {
    const t0 = Date.now();
    let ms = t0;
    const { app } = await portale({ ora: () => ms });
    const h = { cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Elia Prova', email: null, ruoli: ['owner'], business: null, exp: Math.floor(t0 / 1000) + 3600, auth_time: Math.floor(t0 / 1000) }, SEGRETO)}` };
    for (const [aggiunti, atteso] of [[0, 200], [299, 200], [300, 200], [301, 401], [3600, 401]] as const) {
      ms = t0 + aggiunti * 1000;
      const r = await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: h });
      expect(r.statusCode, `dopo ${aggiunti} s`).toBe(atteso);
    }
    await app.close();
  });
});

describe('le azioni senza OTP recente non fanno nulla', () => {
  it('Salva dati dello studio, logo e Approva/Rifiuta proforma: 401 e nessuna scrittura né chiamata', async () => {
    const { app } = await portale({});
    const h = scrive(cookie(['owner'], 3600));
    const dati = { ragione_sociale: 'Studio Prova', partita_iva: '12345678903' };
    expect((await app.inject({ method: 'PUT', url: '/dashboard/api/impostazioni/studio', headers: h, payload: { dati } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/dashboard/api/proforme/p1/approva', headers: h, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/dashboard/api/proforme/p1/rifiuta', headers: h, payload: {} })).statusCode).toBe(401);
    expect((await admin.query(`SELECT count(*)::int AS n FROM impostazioni WHERE chiave LIKE 'studio.%'`)).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti`)).rows[0].n).toBe(0);
    await app.close();
  });

  it('anche con il controllo generale spento (prove), Approva e Rifiuta tengono da sole la finestra di 5 minuti: 10 minuti fa non basta più, 4 sì', async () => {
    const { app } = await portale({ otp: false });
    for (const url of ['/dashboard/api/proforme/p1/approva', '/dashboard/api/proforme/p1/rifiuta']) {
      const vecchio = await app.inject({ method: 'POST', url, headers: scrive(cookie(['owner'], 600)), payload: {} });
      expect(vecchio.statusCode).toBe(401);
      expect(vecchio.json()).toMatchObject({ codice: 'otp_richiesto', rifai_login: true });
      const recente = await app.inject({ method: 'POST', url, headers: scrive(cookie(['owner'], 240)), payload: {} });
      expect(recente.json().codice).not.toBe('otp_richiesto'); // passa il controllo dell'OTP: poi manca ClickUp (409)
      expect(recente.statusCode).toBe(409);
    }
    await app.close();
  });
});

describe('riautenticazione per l’OTP (solo OTP, login completo come ripiego)', () => {
  type App = Awaited<ReturnType<typeof portale>>['app'];
  type Kc = ReturnType<typeof keycloakFinto>;
  const unisci = (...c: (string | undefined)[]) => c.filter(Boolean).join('; ');
  const contenuto = (c: string) => JSON.parse(Buffer.from(c.split('=')[1]!.split('.')[0]!, 'base64url').toString('utf8')) as Record<string, unknown>;

  /**
   * Login e callback. `riautentica`: true = `?riautentica=1`, una stringa = quel valore, false = accesso normale. `cookiePrima` è il cookie di login di un
   * tentativo precedente; `traLoginECallback` cambia ciò che succede mentre si inserisce il codice (restituisce il cookie di sessione ancora presente).
   */
  async function giro(app: App, kc: Kc, sessione: string | undefined, claimsExtra: (nonce: string) => Record<string, unknown>, riautentica: boolean | string, o: { cookiePrima?: string; traLoginECallback?: () => string | undefined } = {}) {
    const valore = riautentica === true ? '1' : riautentica;
    const login = await app.inject({ method: 'GET', url: `/dashboard/login${valore === false ? '' : `?riautentica=${valore}`}`, headers: { cookie: unisci(o.cookiePrima, sessione) } });
    expect(login.statusCode).toBe(302);
    const dest = new URL(String(login.headers.location));
    const nonce = dest.searchParams.get('nonce')!;
    kc.stato.risposta = () => ({ id_token: jwt(claimsExtra(nonce)) });
    const cookieLogin = soloValore(cookieDa(login, '__Host-dash_oidc')!);
    const alCallback = o.traLoginECallback ? o.traLoginECallback() : sessione;
    const cb = await app.inject({
      method: 'GET',
      url: `/dashboard/callback?code=codice1&state=${encodeURIComponent(dest.searchParams.get('state')!)}`,
      headers: { cookie: unisci(cookieLogin, alCallback) },
    });
    const sess = cookieDa(cb, '__Host-dash_sess');
    return { login, dest, cb, sessione: sess ? soloValore(sess) : undefined, cookieLogin };
  }
  const RIPIEGO = '/dashboard/login?riautentica=completa';
  const vecchio = (n: string) => claims(n, { auth_time: adesso() - 600 });
  /** Cookie di sessione con scadenza scelta (secondi Unix). */
  const conScadenza = (exp: number) => `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Elia Prova', email: null, ruoli: ['owner'], business: null, exp, auth_time: exp - 3600 }, SEGRETO)}`;

  it('giro completo: OTP scaduto, 401; si rifà solo l’OTP (niente prompt=login); con il token fresco la stessa richiesta passa', async () => {
    const { app, kc } = await portale({});
    const vecchia = cookie(['owner'], 3600);
    const prima = await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: { cookie: vecchia } });
    expect(prima.statusCode).toBe(401);
    const { url_login } = prima.json();
    const g = await giro(app, kc, vecchia, (n) => claims(n), true);
    expect(url_login).toBe('/dashboard/login?riautentica=1');
    expect(g.dest.searchParams.has('prompt')).toBe(false);
    expect(g.dest.searchParams.get('max_age')).toBe('28800');
    expect(g.dest.searchParams.get('acr_values')).toBe('mfa');
    expect(g.cb.statusCode).toBe(302);
    expect(g.sessione).toBeDefined();
    const dopo = await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: { cookie: g.sessione! } });
    expect(dopo.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: g.sessione! } })).json().otp.valido).toBe(true);
    await app.close();
  });

  it('il tentativo di riautenticazione è marcato nel cookie firmato; un accesso normale no', async () => {
    const { app, kc } = await portale({});
    const a = await giro(app, kc, undefined, (n) => claims(n), true);
    const b = await giro(app, kc, undefined, (n) => claims(n), false);
    expect(contenuto(a.cookieLogin).r).toBe(1);
    expect(contenuto(b.cookieLogin).r).toBeUndefined();
    await app.close();
  });

  it('OTP ancora valido e ?riautentica=1 (due schede): redirect a /dashboard senza andare a Keycloak; con completa invece ci va', async () => {
    const { app } = await portale({});
    const r = await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=1', headers: { cookie: cookie(['owner'], 60) } });
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toBe('/dashboard');
    expect(r.headers['set-cookie']).toBeUndefined();
    const c = await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=completa', headers: { cookie: cookie(['owner'], 60) } });
    const u = new URL(String(c.headers.location));
    expect(u.searchParams.get('prompt')).toBe('login');
    expect(u.searchParams.get('max_age')).toBe('0');
    expect(u.searchParams.get('acr_values')).toBe('mfa');
    await app.close();
  });

  it('un valore sconosciuto o ripetuto di riautentica vale come il rinnovo: niente prompt, tentativo marcato, stessi controlli', async () => {
    const { app, kc } = await portale({});
    for (const valore of ['pippo', '', '1&riautentica=completa']) {
      const g = await giro(app, kc, cookie(['owner'], 3600), (n) => claims(n, { sub: 'altra-persona' }), valore);
      expect(g.dest.searchParams.has('prompt'), valore).toBe(false);
      expect(contenuto(g.cookieLogin), valore).toMatchObject({ r: 1, u: 'sub-owner-1' });
      expect(contenuto(g.cookieLogin).c, valore).toBeUndefined();
      expect(g.cb.statusCode, valore).toBe(403);
    }
    await app.close();
  });

  it('Keycloak risponde con un accesso vecchio (OTP non rifatto): un solo ripiego sul login completo, senza avviso né blocco anche ripetendo', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await portale({ accessi });
    const vecchia = cookie(['owner'], 3600);
    let primo!: Awaited<ReturnType<typeof giro>>;
    // oltre i 5 rifiuti che bloccherebbero l'IP (e sotto il limite di 10 callback al minuto)
    for (let i = 0; i < 7; i++) {
      primo = await giro(app, kc, vecchia, vecchio, true);
      expect(primo.cb.statusCode).toBe(302);
      expect(primo.cb.headers.location).toBe(RIPIEGO);
      expect(primo.sessione).toBeUndefined();
      expect(primo.cb.headers['set-cookie']).toBeUndefined(); // il cookie di login resta: il ripiego ne eredita l'origine
    }
    expect(accessi).toEqual([]);
    const secondo = await giro(app, kc, vecchia, (n) => claims(n), 'completa', { cookiePrima: primo.cookieLogin });
    expect(secondo.dest.searchParams.get('prompt')).toBe('login');
    expect(contenuto(secondo.cookieLogin)).toMatchObject({ r: 1, c: 1, u: 'sub-owner-1' });
    expect(secondo.cb.headers.location).toBe('/dashboard');
    expect(secondo.sessione).toBeDefined();
    expect(accessi).toEqual([]);
    await app.close();
  });

  it('se fallisce anche il login completo è un rifiuto: 403, avviso, nessun altro ripiego e conta per il blocco', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await portale({ accessi });
    const vecchia = cookie(['owner'], 3600);
    for (let i = 0; i < 5; i++) {
      const g = await giro(app, kc, vecchia, vecchio, 'completa');
      expect(g.cb.statusCode).toBe(403);
      expect(g.sessione).toBeUndefined();
    }
    expect(accessi.map((a) => a.motivo)).toEqual(['mfa_mancante', 'mfa_mancante', 'mfa_mancante', 'mfa_mancante', 'mfa_mancante', 'tentativi_ripetuti']);
    expect((await giro(app, kc, vecchia, (n) => claims(n), 'completa')).cb.statusCode).toBe(429);
    await app.close();
  });

  it('auth_time di 119 secondi accettato, di 121 no (orologio fissato)', async () => {
    const t0 = Date.now();
    const { app, kc } = await portale({ ora: () => t0 });
    const eta = (s: number) => (n: string) => claims(n, { auth_time: Math.floor(t0 / 1000) - s });
    const si = await giro(app, kc, cookie(['owner'], 3600), eta(119), true);
    expect(si.cb.headers.location).toBe('/dashboard');
    expect(si.sessione).toBeDefined();
    const no = await giro(app, kc, cookie(['owner'], 3600), eta(121), true);
    expect(no.cb.headers.location).toBe(RIPIEGO);
    expect(no.sessione).toBeUndefined();
    await app.close();
  });

  it('errore di Keycloak durante il rinnovo: nessuna sessione', async () => {
    const { app } = await portale({});
    const vecchia = cookie(['owner'], 3600);
    const login = await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=1', headers: { cookie: vecchia } });
    const stato = new URL(String(login.headers.location)).searchParams.get('state')!;
    const cb = await app.inject({ method: 'GET', url: `/dashboard/callback?error=login_required&state=${encodeURIComponent(stato)}`, headers: { cookie: unisci(soloValore(cookieDa(login, '__Host-dash_oidc')!), vecchia) } });
    expect(cb.statusCode).toBe(403);
    expect(cookieDa(cb, '__Host-dash_sess')).toBeUndefined();
    await app.close();
  });

  it('un’altra persona è rifiutata anche se la sessione d’origine scade o sparisce mentre si inserisce il codice, ripiego compreso', async () => {
    const t0 = Date.now();
    let ms = t0;
    const { app, kc } = await portale({ ora: () => ms });
    const inCorso = conScadenza(Math.floor(t0 / 1000) + 100);
    const altro = (n: string) => claims(n, { sub: 'altra-persona', auth_time: Math.floor(ms / 1000) });
    for (const resta of [inCorso, undefined]) {
      ms = t0;
      const g = await giro(app, kc, inCorso, altro, true, { traLoginECallback: () => ((ms = t0 + 200_000), resta) });
      expect(g.cb.statusCode).toBe(403);
      expect(g.sessione).toBeUndefined();
    }
    // ripiego chiesto a sessione ormai scaduta: l'origine viene dal cookie del primo tentativo
    ms = t0;
    const primo = await giro(app, kc, inCorso, vecchio, true);
    ms = t0 + 200_000;
    const secondo = await giro(app, kc, inCorso, altro, 'completa', { cookiePrima: primo.cookieLogin });
    expect(contenuto(secondo.cookieLogin)).toMatchObject({ u: 'sub-owner-1', x: Math.floor(t0 / 1000) + 100 });
    expect(secondo.cb.statusCode).toBe(403);
    expect(secondo.sessione).toBeUndefined();
    await app.close();
  });

  it('il rinnovo non allunga la scadenza anche se la sessione scade mentre si inserisce il codice: la sessione nuova è già scaduta', async () => {
    const t0 = Date.now();
    let ms = t0;
    const { app, kc } = await portale({ ora: () => ms });
    const exp = Math.floor(t0 / 1000) + 100;
    const g = await giro(app, kc, conScadenza(exp), (n) => claims(n, { auth_time: Math.floor(ms / 1000) }), true, { traLoginECallback: () => ((ms = t0 + 200_000), undefined) });
    expect(g.cb.statusCode).toBe(302);
    expect(contenuto(g.sessione!).exp).toBe(exp);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: g.sessione! } })).statusCode).toBe(401);
    await app.close();
  });

  it('un accesso normale con un accesso vecchio ma valido (entro 8 ore) resta ammesso, ma poi serve comunque l’OTP: 401 otp_richiesto', async () => {
    const { app, kc } = await portale({});
    const g = await giro(app, kc, undefined, (n) => claims(n, { auth_time: adesso() - 3600 }), false);
    expect(g.cb.statusCode).toBe(302);
    const r = await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: { cookie: g.sessione! } });
    expect(r.statusCode).toBe(401);
    expect(r.json().codice).toBe('otp_richiesto');
    await app.close();
  });

  it('la riautenticazione di un’altra persona non prende il posto della sessione in corso', async () => {
    const { app, kc } = await portale({});
    const vecchia = cookie(['owner'], 3600);
    const g = await giro(app, kc, vecchia, (n) => claims(n, { sub: 'altra-persona' }), true);
    expect(g.cb.statusCode).toBe(403);
    expect(g.sessione).toBeUndefined();
    await app.close();
  });

  it('la sessione rinnovata con l\u2019OTP non vive oltre quella in corso (massimo 8 ore, #58 D11); un accesso normale prende le 8 ore intere', async () => {
    const { app, kc } = await portale({});
    const scadenza = (c: string) => (JSON.parse(Buffer.from(c.split('=')[1]!.split('.')[0]!, 'base64url').toString('utf8')) as { exp: number }).exp;
    const inCorso = cookie(['owner'], 3600); // exp = adesso + 3600
    const vecchiaExp = scadenza(inCorso);
    const rinnovata = await giro(app, kc, inCorso, (n) => claims(n), true);
    expect(scadenza(rinnovata.sessione!)).toBe(vecchiaExp);
    expect(scadenza(rinnovata.sessione!)).toBeLessThan(adesso() + 8 * 3600 - 3000);
    // una sessione in corso che scade tra più di 8 ore (non reale) non allunga: vale il minimo
    const normale = await giro(app, kc, undefined, (n) => claims(n), false);
    expect(scadenza(normale.sessione!)).toBeGreaterThan(adesso() + 8 * 3600 - 60);
    // senza sessione precedente anche la riautenticazione prende le 8 ore
    const senza = await giro(app, kc, undefined, (n) => claims(n), true);
    expect(scadenza(senza.sessione!)).toBeGreaterThan(adesso() + 8 * 3600 - 60);
    await app.close();
  });

  it('un OTP rifatto non è un nuovo accesso: nessun nuovo avviso "login owner"; un accesso normale invece lo manda', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await portale({ accessi });
    await giro(app, kc, cookie(['owner'], 3600), (n) => claims(n), true);
    expect(accessi).toEqual([]);
    await giro(app, kc, undefined, (n) => claims(n), false);
    expect(accessi.map((a) => a.motivo)).toEqual(['login_owner']);
    await app.close();
  });

  it('il logout azzera anche il cookie di login: dopo un ripiego e l’uscita, =completa è un accesso nuovo e avvisa', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await portale({ accessi });
    const vecchia = cookie(['owner'], 3600);
    const primo = await giro(app, kc, vecchia, vecchio, true);
    expect(primo.cb.headers.location).toBe(RIPIEGO);
    const uscita = await app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: unisci(primo.cookieLogin, vecchia) } });
    const azzerato = cookieDa(uscita, '__Host-dash_oidc');
    expect(azzerato).toMatch(/Max-Age=0/);
    // come il browser: il cookie azzerato non si rimanda più, altrimenti resterebbe quello del primo tentativo
    const rimasto = /Max-Age=0/.test(azzerato ?? '') ? undefined : primo.cookieLogin;
    const dopo = await giro(app, kc, undefined, (n) => claims(n), 'completa', { cookiePrima: rimasto });
    expect(dopo.sessione).toBeDefined();
    expect(accessi.map((a) => a.motivo)).toEqual(['login_owner']);
    await app.close();
  });

  it('il cookie di login non vale come sessione: 401 (mai 500) su tutte le rotte, esenti da OTP comprese', async () => {
    const { app } = await portale({});
    for (const [percorso, headers] of [['/dashboard/login', {}], ['/dashboard/login?riautentica=1', { cookie: cookie(['owner'], 3600) }], ['/dashboard/login?riautentica=completa', { cookie: cookie(['owner'], 3600) }]] as const) {
      const login = await app.inject({ method: 'GET', url: percorso, headers });
      const valore = soloValore(cookieDa(login, '__Host-dash_oidc')!).split('=')[1]!;
      const h = { cookie: `__Host-dash_sess=${valore}` };
      for (const url of [...ROTTE_SENZA_OTP, '/dashboard/api/ticket']) {
        const r = await app.inject({ method: 'GET', url, headers: h });
        expect(r.statusCode, `${percorso} ${url}`).toBe(401);
        expect(r.json()).toEqual({ errore: 'sessione scaduta o assente' });
      }
      expect((await app.inject({ method: 'GET', url: '/dashboard', headers: h })).headers.location).toBe('/dashboard/login');
      expect((await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=1', headers: h })).statusCode).toBe(302);
    }
    await app.close();
  });

  it('il cookie di sessione non vale come cookie di login: il callback risponde 400 (mai 500), senza chiamare Keycloak per una sessione', async () => {
    const { app, kc } = await portale({});
    kc.stato.risposta = () => ({ id_token: jwt(claims('x')) });
    const valore = cookie(['owner'], 60).split('=')[1]!;
    const cb = await app.inject({ method: 'GET', url: '/dashboard/callback?code=codice1&state=qualsiasi', headers: { cookie: `__Host-dash_oidc=${valore}` } });
    expect(cb.statusCode).toBe(400);
    expect(cookieDa(cb, '__Host-dash_sess')).toBeUndefined();
    // nel ripiego un cookie di sessione messo al posto di quello di login non fa da origine
    const login = await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=completa', headers: { cookie: `__Host-dash_oidc=${valore}` } });
    const nuovo = contenuto(soloValore(cookieDa(login, '__Host-dash_oidc')!));
    expect(nuovo.u).toBeUndefined();
    expect(nuovo.x).toBeUndefined();
    await app.close();
  });

  it('?riautentica=1 o =completa senza sessione d’origine è un accesso nuovo: l’avviso "login owner" parte, senza dati personali', async () => {
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await portale({ accessi });
    for (const valore of ['1', 'completa']) {
      accessi.length = 0;
      expect((await giro(app, kc, undefined, (n) => claims(n), valore)).sessione, valore).toBeDefined();
      expect(accessi, valore).toEqual([{ motivo: 'login_owner', sub: 'sub-owner-1', ruolo: 'owner', ip: '127.0.0.1' }]);
    }
    await app.close();
  });

  it('con la sessione d’origine scaduta al momento di /login l’avviso parte', async () => {
    const t0 = Date.now();
    let ms = t0;
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await portale({ accessi, ora: () => ms });
    const scaduta = conScadenza(Math.floor(t0 / 1000) - 10);
    const fresco = (n: string) => claims(n, { auth_time: Math.floor(ms / 1000) });
    for (const valore of ['1', 'completa']) {
      accessi.length = 0;
      const g = await giro(app, kc, scaduta, fresco, valore);
      expect(g.sessione, valore).toBeDefined();
      expect(accessi.map((a) => a.motivo), valore).toEqual(['login_owner']);
    }
    // ripiego: l'origine era viva al primo /login ma è scaduta al secondo
    accessi.length = 0;
    const inCorso = conScadenza(Math.floor(t0 / 1000) + 100);
    const primo = await giro(app, kc, inCorso, vecchio, true);
    ms = t0 + 200_000;
    const secondo = await giro(app, kc, inCorso, fresco, 'completa', { cookiePrima: primo.cookieLogin });
    expect(contenuto(secondo.cookieLogin).o).toBeUndefined();
    expect(secondo.sessione).toBeDefined();
    expect(accessi.map((a) => a.motivo)).toEqual(['login_owner']);
    await app.close();
  });

  it('con la sessione d’origine viva a /login l’avviso non parte, anche se scade mentre si inserisce il codice', async () => {
    const t0 = Date.now();
    let ms = t0;
    const accessi: EventoAccesso[] = [];
    const { app, kc } = await portale({ accessi, ora: () => ms });
    const g = await giro(app, kc, conScadenza(Math.floor(t0 / 1000) + 100), (n) => claims(n, { auth_time: Math.floor(ms / 1000) }), true, { traLoginECallback: () => ((ms = t0 + 200_000), undefined) });
    expect(g.cb.statusCode).toBe(302);
    expect(accessi).toEqual([]);
    await app.close();
  });

  it('nessun dato personale né token nei log del giro (solo sub, ruoli e metodi), e il log dice che l’OTP è stato rifatto', async () => {
    const { righe, logger } = logCatturato();
    const { app, kc } = await portale({ logger });
    const vecchia = cookie(['owner'], 3600);
    await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: { cookie: vecchia } });
    const g = await giro(app, kc, vecchia, (n) => claims(n), true);
    await app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: { cookie: g.sessione! } });
    await app.close();
    const log = righe.join('\n');
    expect(log).toContain('"otp_rifatto":true');
    for (const vietato of ['elia@example.org', 'Elia Prova', 'segreto-keycloak-di-prova', '__Host-dash_sess', 'id_token']) expect(log, vietato).not.toContain(vietato);
  });
});

describe('portale (script): la UI gestisce l’OTP', () => {
  const S = _perTest.SCRIPT;
  it('la finestra mostra il testo dell’OTP e porta alla riautenticazione, una sola volta anche con più richieste insieme', () => {
    expect(S).toContain('Inserisci di nuovo il codice OTP');
    expect(S).toContain('dati.otp_richiesto');
    expect(S).toContain('if(OTP.att)return OTP.att.promessa;');
    expect(S).toContain('function riautentica(dati){return otp_chiedi(dati);}');
  });
  it('la pagina che non carica per l’OTP lo chiede (errVista), il caricamento iniziale compreso', () => {
    expect(S).toContain('function errVista(e){if(e&&e.dati&&e.dati.rifai_login)riautentica(e.dati).then(function(ok){if(ok)carica();});');
  });
  it('la pagina Proforme e la tabella delle approvate aprono la riautenticazione con l’OTP scaduto, non l’errore generico', () => {
    const gestione = 'if(e&&e.dati&&e.dati.rifai_login){riautentica(e.dati);return;}';
    const catchDi = (inizio: string): string => {
      const i = S.indexOf(inizio);
      expect(i, inizio).toBeGreaterThan(0);
      const c = S.indexOf('\n  }).catch(function(e){', i);
      expect(c, inizio).toBeGreaterThan(i);
      return S.slice(c, c + 500);
    };
    const pagina = catchDi("return api('/proforme/da-approvare',{fresco:'1'})");
    expect(pagina).toContain(gestione);
    expect(pagina.indexOf(gestione)).toBeLessThan(pagina.indexOf('pf_errore'));
    const sdi = catchDi("return api('/documenti',{tipo:'proforma',stato:'creato'");
    expect(sdi).toContain(gestione);
    expect(sdi.indexOf(gestione)).toBeLessThan(sdi.indexOf('Non riesco a caricare le proforme approvate'));
    expect(() => new Function(S)).not.toThrow();
  });
  it('l’aggiornamento in silenzio di Oggi riceve il 401 con i dati e mostra l’invito all’OTP, non "Sessione scaduta"', () => {
    expect(S).toContain('e401.otp=Boolean(j.otp_richiesto)');
    expect(S).toContain('Serve di nuovo il codice OTP (vale 5 minuti). Inseriscilo per continuare.');
    expect(S).toContain("on:{click:function(){riautentica({otp_richiesto:true,rifai_login:true,url_login:'/dashboard/login?riautentica=1'});}}");
  });
  it('l’anteprima in iframe controlla l’OTP prima di aprirsi, con l’orologio della pagina (nessuna richiesta in più)', () => {
    expect(S).toContain("if(typeof S.otpFino==='number'&&Date.now()>=S.otpFino){riautentica(");
    expect(S).toContain('S.otpFino=r[0].otp&&r[0].otp.attivo?');
  });
});

describe('l\u2019OTP non si spegne dalla configurazione', () => {
  it('né src/index.ts né la configurazione né le Variabili conoscono l\u2019interruttore: lo passano solo le prove', () => {
    for (const f of ['src/index.ts', 'src/config.ts', 'src/config-store.ts', 'src/variabili-attive.ts', 'k8s/app.yaml']) {
      const testo = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      expect(testo, f).not.toMatch(/otpStepUp|OTP_STEP_UP|STEP_UP|FINESTRA_OTP/i);
    }
  });
});

describe('portale (script): sintassi e riga di avvio', () => {
  const S = _perTest.SCRIPT;
  /** La parte di codice di una riga, senza il commento `//` finale (le stringhe tra apici non contano). */
  const codice = (riga: string): string => {
    let apice = '';
    for (let i = 0; i < riga.length; i++) {
      const c = riga[i]!;
      if (apice) {
        if (c === '\\') i++;
        else if (c === apice) apice = '';
      } else if (c === "'" || c === '"') apice = c;
      else if (c === '/' && riga[i + 1] === '/') return riga.slice(0, i);
    }
    return riga;
  };

  it('lo script del portale è JavaScript valido (si compila senza eseguirlo)', () => {
    expect(() => new Function(S)).not.toThrow();
  });

  it('avvia: nessuna istruzione finisce dentro un commento `//` (regressione di S.otpFino che nascondeva S.utenti e S.piani)', () => {
    const i = S.indexOf('function avvia(){');
    const blocco = S.slice(i, S.indexOf('\navvia();', i));
    expect(i).toBeGreaterThan(0);
    const eseguibile = blocco.split('\n').map(codice).join('\n');
    for (const istruzione of ['S.me=r[0]', 'S.opz=r[1]', 'S.utenti=r[2].utenti', 'S.piani=r[3]', 'S.otpFino=', 'disegnaBarra()', 'ripristinaRitorno()', 'carica();aggiornaBadge()']) expect(eseguibile, istruzione).toContain(istruzione);
    // le assegnazioni iniziali stanno ciascuna su una riga senza commento `//` nel mezzo
    for (const riga of blocco.split('\n').filter((r) => /S\.(utenti|piani|otpFino)=/.test(r))) expect(riga, riga).not.toMatch(/\/\/.*S\.(utenti|piani|otpFino)=/);
  });
});

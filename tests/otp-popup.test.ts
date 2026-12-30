// Popup OTP nativo del portale (#213), indirizzo breve e cornici. Lato servizio: Keycloak finto e Postgres di prova.
// Lato pagina: le funzioni vere dello script (senza jsdom) su un DOM finto minimo. Nessun browser e nessun Keycloak vero.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { firma, type Sessione } from '../src/dashboard-auth.js';
import { creaTentativiOtp, motivoAccessoCompleto, rinnovaSessione } from '../src/otp-popup.js';
import { OTP } from '../src/ui/otp.js';
import { admin, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);
afterEach(() => vi.useRealTimers());

const ISSUER = 'https://kc.example.org/realms/p-gestione';
const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const BASE = { KEYCLOAK_ISSUER: ISSUER, KEYCLOAK_CLIENT_ID: 'gestione', KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova', DASHBOARD_SESSION_SECRET: SEGRETO, DASHBOARD_URL_BASE: URL_BASE };
const OTP_ID = 'gestione-otp';
const OTP_SEGRETO = 'segreto-del-client-otp-di-prova';
const CON_OTP = { ...BASE, KEYCLOAK_OTP_CLIENT_ID: OTP_ID, KEYCLOAK_OTP_CLIENT_SECRET: OTP_SEGRETO };
const CODICE = '482913';
const UTENTE = 'c01-utente-di-prova';
const REFRESH = 'refresh-token-di-prova';

// ------------------------------------------------------------------ Keycloak finto
const coppia = generateKeyPairSync('rsa', { modulusLength: 2048 });
const altraCoppia = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...coppia.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64u = (x: object | Buffer) => Buffer.from(Buffer.isBuffer(x) ? x : JSON.stringify(x)).toString('base64url');
const jwt = (claims: object, chiave = coppia.privateKey) => {
  const testo = `${b64u({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64u(claims)}`;
  return `${testo}.${b64u(createSign('sha256').update(testo).sign(chiave))}`;
};
const adesso = () => Math.floor(Date.now() / 1000);
const accessClaims = (extra: object = {}) => ({ iss: ISSUER, azp: OTP_ID, sub: 'sub-owner-1', iat: adesso(), exp: adesso() + 60, ...extra });
const idClaims = (nonce: string, extra: object = {}) => ({ iss: ISSUER, aud: 'gestione', sub: 'sub-owner-1', preferred_username: UTENTE, name: 'Elia Prova', iat: adesso(), exp: adesso() + 300, auth_time: adesso(), acr: 'mfa', amr: ['pwd', 'otp'], nonce, realm_access: { roles: ['owner'] }, ...extra });

type Chiamata = { url: string; corpo: URLSearchParams; auth: string };
function keycloakFinto() {
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
  const chiamate: Chiamata[] = [];
  const stato = {
    otp: (): Response | Promise<Response> => json({ access_token: jwt(accessClaims()), refresh_token: REFRESH }),
    logout: (): Response | Promise<Response> => new Response(null, { status: 204 }),
    id: undefined as undefined | object,
  };
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u === `${ISSUER}/.well-known/openid-configuration`)
      return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`, token_endpoint: `${ISSUER}/protocol/openid-connect/token`, jwks_uri: `${ISSUER}/protocol/openid-connect/certs`, end_session_endpoint: `${ISSUER}/protocol/openid-connect/logout` });
    if (u.endsWith('/certs')) return json({ keys: [jwk] });
    const corpo = new URLSearchParams(String(init?.body ?? ''));
    chiamate.push({ url: u, corpo, auth: String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '') });
    if (u.endsWith('/token')) return corpo.get('grant_type') === 'password' ? stato.otp() : stato.id ? json(stato.id) : json({}, 400);
    if (u.endsWith('/logout')) return stato.logout();
    return json({}, 404);
  }) as unknown as typeof fetch;
  const password = () => chiamate.filter((c) => c.corpo.get('grant_type') === 'password');
  const uscite = () => chiamate.filter((c) => c.url.endsWith('/logout'));
  return { stato, fetchFn, chiamate, password, uscite, json };
}

async function portale(o: { variabili?: Record<string, string>; logger?: unknown; pool?: typeof pool; sbloccato?: boolean } = {}) {
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const kc = keycloakFinto();
  const orologio = { ms: Date.now() };
  const { app, blocco } = await costruisci({ pool: o.pool ?? pool, sbloccato: o.sbloccato, cfg: cfgTest(o.variabili ?? CON_OTP), logger: o.logger, dashboard: { fetchFn: kc.fetchFn, ora: () => orologio.ms, otpStepUp: true } });
  return { app, blocco, kc, orologio };
}
type Portale = Awaited<ReturnType<typeof portale>>;
type Risposta = Awaited<ReturnType<Portale['app']['inject']>>;

const sessione = (extra: Partial<Sessione> = {}): Sessione => ({ sub: 'sub-owner-1', nome: 'Elia Prova', email: null, ruoli: ['owner'], business: null, exp: adesso() + 4 * 3600, auth_time: adesso() - 600, acr: 'mfa', amr: ['pwd', 'otp'], sid: 'sid-di-prima', utente: UTENTE, origine: 'famiglia-1', ...extra });
const cookie = (extra: Partial<Sessione> = {}) => `__Host-dash_sess=${firma(sessione(extra), SEGRETO)}`;
const cookieDa = (r: Risposta, nome: string) => [r.headers['set-cookie'] ?? []].flat().find((c) => String(c).startsWith(`${nome}=`))?.toString();
const soloValore = (c: string) => c.split(';')[0]!;
const contenuto = (c: string) => JSON.parse(Buffer.from(soloValore(c).split('=')[1]!.split('.')[0]!, 'base64url').toString('utf8')) as Sessione & Record<string, unknown>;
const invia = (app: Portale['app'], c: string, payload: object = { codice: CODICE }, extra: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/dashboard/api/otp', headers: { cookie: c, 'x-richiesta': 'portale', origin: URL_BASE, ...extra }, payload });
const errata = (p: Portale, status = 400) => {
  p.kc.stato.otp = () => p.kc.json({ error: 'invalid_grant', error_description: 'x' }, status);
};

describe('rotta /dashboard/api/otp', () => {
  it('giro completo: 401, codice giusto, cookie nuovo, stessa richiesta accettata; cambiano solo auth_time e sid', async () => {
    const p = await portale();
    const prima = cookie();
    const rifiutata = await p.app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: { cookie: prima } });
    expect(rifiutata.json()).toMatchObject({ codice: 'otp_richiesto' });
    const r = await invia(p.app, prima);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, otp: { valido: true, residuo_s: 300, attivo: true } });
    const nuovo = cookieDa(r, '__Host-dash_sess')!;
    const a = contenuto(prima);
    const b = contenuto(nuovo);
    const { auth_time: at1, sid: sid1, ...fermi1 } = a;
    const { auth_time: at2, sid: sid2, ...fermi2 } = b;
    expect(fermi2).toEqual(fermi1);
    expect(sid2).not.toBe(sid1);
    expect(at2).toBe(Math.floor(p.orologio.ms / 1000));
    expect(at2).toBeGreaterThan(at1!);
    const maxAge = Number(/Max-Age=(\d+)/.exec(nuovo)![1]);
    expect(maxAge).toBe(a.exp - Math.floor(p.orologio.ms / 1000));
    expect((await p.app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: { cookie: soloValore(nuovo) } })).statusCode).toBe(200);
    await p.app.close();
  });

  it('a Keycloak: Basic del client OTP, username dalla sessione, otp, niente scope né password; poi il logout col refresh token', async () => {
    const p = await portale();
    await invia(p.app, cookie());
    const basic = `Basic ${Buffer.from(`${OTP_ID}:${OTP_SEGRETO}`).toString('base64')}`;
    const [t] = p.kc.password();
    expect(Object.fromEntries(t!.corpo)).toEqual({ grant_type: 'password', username: UTENTE, otp: CODICE });
    expect(t!.auth).toBe(basic);
    const [u] = p.kc.uscite();
    expect(Object.fromEntries(u!.corpo)).toEqual({ refresh_token: REFRESH });
    expect(u!.auth).toBe(basic);
    await p.app.close();
  });

  it('OTP della sessione ancora valido per almeno 30 s: 200 senza cookie e senza Keycloak', async () => {
    const p = await portale();
    const r = await invia(p.app, cookie({ auth_time: adesso() - 100 }));
    expect(r.statusCode).toBe(200);
    expect(r.json().otp.valido).toBe(true);
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(p.kc.chiamate).toEqual([]);
    await p.app.close();
  });

  it('campi in più o formato sbagliato: 400 e nessuna chiamata a Keycloak', async () => {
    const p = await portale();
    for (const corpo of [{ codice: CODICE, username: 'altro' }, { codice: CODICE, sub: 'altro' }, { codice: '12345' }, { codice: '123456789' }, { codice: '12 3456' }, { codice: 123456 }, {}]) {
      expect((await invia(p.app, cookie(), corpo)).statusCode, JSON.stringify(corpo)).toBe(400);
    }
    expect(p.kc.chiamate).toEqual([]);
    await p.app.close();
  });

  it('422, 422, poi 403 troppi_errori; nessun quarto invio a Keycloak, nemmeno con un cookie precedente; altra famiglia libera', async () => {
    const p = await portale();
    errata(p);
    const vecchio = cookie({ auth_time: adesso() - 1200 });
    const esiti: [number, unknown][] = [];
    for (let i = 0; i < 4; i++) {
      const r = await invia(p.app, cookie());
      esiti.push([r.statusCode, r.json().tentativi_rimasti ?? r.json().motivo]);
      p.orologio.ms += 3000;
    }
    expect(esiti).toEqual([[422, 2], [422, 1], [403, 'troppi_errori'], [403, 'troppi_errori']]);
    expect((await invia(p.app, vecchio)).json()).toMatchObject({ codice: 'accesso_completo', motivo: 'troppi_errori', url_login: '/dashboard/login?riautentica=completa' });
    expect(p.kc.password()).toHaveLength(3);
    const me = (await p.app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: vecchio } })).json();
    expect(me.otp).toMatchObject({ rinnovabile: false, motivo: 'troppi_errori' });
    expect((await invia(p.app, cookie({ origine: 'famiglia-2' }))).statusCode).toBe(422);
    await p.app.close();
  });

  it('un successo azzera i consecutivi; 10 errori in un’ora chiudono per persona, anche su un’altra famiglia', async () => {
    const p = await portale();
    const giusta = p.kc.stato.otp;
    for (let giro = 0; giro < 4; giro++) {
      errata(p);
      for (let i = 0; i < 2; i++) {
        expect((await invia(p.app, cookie())).statusCode).toBe(422);
        p.orologio.ms += 3000;
      }
      p.kc.stato.otp = giusta;
      expect((await invia(p.app, cookie())).statusCode).toBe(200);
    }
    // otto errori finora: il nono si accetta ancora, il decimo chiude
    errata(p);
    expect((await invia(p.app, cookie())).statusCode).toBe(422);
    p.orologio.ms += 3000;
    const decimo = await invia(p.app, cookie());
    expect([decimo.statusCode, decimo.json().motivo]).toEqual([403, 'troppi_errori']);
    p.orologio.ms += 3000;
    expect((await invia(p.app, cookie({ origine: 'famiglia-2' }))).json().motivo).toBe('troppi_errori');
    await p.app.close();
  });

  it('dopo un errore servono 2 secondi: subito 429 con Retry-After, senza chiamare Keycloak', async () => {
    const p = await portale();
    errata(p);
    await invia(p.app, cookie());
    const r = await invia(p.app, cookie());
    expect(r.statusCode).toBe(429);
    expect(r.json()).toMatchObject({ codice: 'attendi', attesa_s: 2 });
    expect(r.headers['retry-after']).toBe('2');
    expect(p.kc.password()).toHaveLength(1);
    await p.app.close();
  });

  it('limite dopo sessione e csrf, per persona: anonimi e altri siti non lo consumano; la ventunesima è 429', async () => {
    const p = await portale();
    for (let i = 0; i < 25; i++) expect((await p.app.inject({ method: 'POST', url: '/dashboard/api/otp', payload: { codice: CODICE } })).statusCode).toBe(401);
    const valido = cookie({ auth_time: adesso() - 10 });
    for (let i = 0; i < 25; i++) expect((await invia(p.app, valido, { codice: CODICE }, { origin: 'https://altro.example.org' })).statusCode).toBe(403);
    const codici: number[] = [];
    for (let i = 0; i < 20; i++) codici.push((await invia(p.app, valido)).statusCode);
    expect(codici).toEqual(Array(20).fill(200));
    const troppi = await invia(p.app, valido);
    expect([troppi.statusCode, troppi.json().codice, troppi.headers['retry-after']]).toEqual([429, 'attendi', '60']);
    expect((await invia(p.app, cookie({ auth_time: adesso() - 10, sub: 'altra-persona' }))).statusCode).toBe(200);
    expect(p.kc.chiamate).toEqual([]);
    await p.app.close();
  });

  it('60 minuti: a 3600 s passa, a 3601 no; sessione scaduta: 401 senza rifai_login; più rinnovi non superano le 8 ore d’origine', async () => {
    const p = await portale();
    p.orologio.ms = Math.floor(p.orologio.ms / 1000) * 1000;
    const ora = () => Math.floor(p.orologio.ms / 1000);
    expect((await invia(p.app, cookie({ auth_time: ora() - 3600 }))).statusCode).toBe(200);
    expect((await invia(p.app, cookie({ auth_time: ora() - 3601 }))).json()).toMatchObject({ codice: 'accesso_completo', motivo: 'otp_vecchio' });
    const scaduta = await invia(p.app, cookie({ exp: ora() - 1 }));
    expect(scaduta.statusCode).toBe(401);
    expect(scaduta.json()).toEqual({ errore: 'sessione scaduta o assente' });

    const exp = ora() + 1000;
    let c = cookie({ exp });
    p.kc.stato.otp = () => p.kc.json({ access_token: jwt(accessClaims({ exp: ora() + 60 })), refresh_token: REFRESH });
    for (let i = 0; i < 3; i++) {
      p.orologio.ms += 310_000;
      const r = await invia(p.app, c);
      expect(r.statusCode, `rinnovo ${i}`).toBe(200);
      const nuovo = cookieDa(r, '__Host-dash_sess')!;
      expect(contenuto(nuovo).exp).toBe(exp);
      expect(Number(/Max-Age=(\d+)/.exec(nuovo)![1])).toBe(exp - ora());
      c = soloValore(nuovo);
    }
    p.orologio.ms += 310_000;
    expect((await invia(p.app, c)).statusCode).toBe(401);
    await p.app.close();
  });

  it.each([
    ['senza utente', { utente: undefined }, 'sessione_vecchia'],
    ['senza origine', { origine: undefined }, 'sessione_vecchia'],
    ['acr sbagliato', { acr: 'pwd' }, 'mfa_mancante'],
    ['amr non ammesso', { amr: ['pwd'] }, 'mfa_mancante'],
    ['senza auth_time', { auth_time: undefined }, 'mfa_mancante'],
  ] as const)('%s: 403 e nessuna chiamata', async (_n, extra, motivo) => {
    const p = await portale();
    const r = await invia(p.app, cookie(extra as Partial<Sessione>));
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ codice: 'accesso_completo', motivo });
    expect(p.kc.chiamate).toEqual([]);
    await p.app.close();
  });

  it('dopo il logout quella famiglia non si rinnova (401), senza chiamate', async () => {
    const p = await portale();
    const c = cookie();
    await p.app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: c, 'x-richiesta': 'portale' } });
    expect((await invia(p.app, c)).statusCode).toBe(401);
    expect(p.kc.password()).toEqual([]);
    expect((await invia(p.app, cookie({ origine: 'famiglia-2' }))).statusCode).toBe(200);
    await p.app.close();
  });

  it.each([
    ['firma', () => jwt(accessClaims(), altraCoppia.privateKey), 503],
    ['iss', () => jwt(accessClaims({ iss: 'https://altro.example.org' })), 503],
    ['azp', () => jwt(accessClaims({ azp: 'gestione' })), 503],
    ['exp', () => jwt(accessClaims({ exp: adesso() - 3600 })), 503],
    ['sub', () => jwt(accessClaims({ sub: 'altra-persona' })), 403],
  ] as const)('token con %s sbagliato: nessun cookie, sessione Keycloak chiusa comunque', async (_n, token, codice) => {
    const p = await portale();
    p.kc.stato.otp = () => p.kc.json({ access_token: token(), refresh_token: REFRESH });
    const r = await invia(p.app, cookie());
    expect(r.statusCode).toBe(codice);
    if (codice === 403) expect(r.json()).toMatchObject({ motivo: 'mfa_mancante' });
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(p.kc.uscite()).toHaveLength(1);
    await p.app.close();
  });

  it('invalid_grant con stato 400 e 401 conta', async () => {
    const p = await portale();
    for (const [stato, rimasti] of [[400, 2], [401, 1]] as const) {
      errata(p, stato);
      const r = await invia(p.app, cookie());
      expect([r.statusCode, r.json().tentativi_rimasti]).toEqual([422, rimasti]);
      p.orologio.ms += 3000;
    }
    await p.app.close();
  });

  it('client rifiutato e guasti (5xx, 429, rete, corpo illeggibile, altro errore) non contano e non danno cookie', async () => {
    const p = await portale();
    const casi: [() => Response | Promise<Response>, number, string][] = [
      [() => p.kc.json({ error: 'invalid_client' }, 401), 403, 'accesso_completo'],
      [() => p.kc.json({ error: 'unauthorized_client' }, 400), 403, 'accesso_completo'],
      [() => p.kc.json({ error: 'invalid_grant' }, 500), 503, 'accesso_non_disponibile'],
      [() => p.kc.json({}, 429), 503, 'accesso_non_disponibile'],
      [() => Promise.reject(new TypeError('rete')), 503, 'accesso_non_disponibile'],
      [() => new Response('<html>', { status: 200 }), 503, 'accesso_non_disponibile'],
      [() => p.kc.json({ error: 'invalid_request' }, 401), 503, 'accesso_non_disponibile'],
      [() => p.kc.json({}, 200), 503, 'accesso_non_disponibile'],
    ];
    for (const [risposta, stato, codice] of [...casi, ...casi]) {
      p.kc.stato.otp = risposta;
      const r = await invia(p.app, cookie());
      expect([r.statusCode, r.json().codice]).toEqual([stato, codice]);
      if (stato === 403) expect(r.json().motivo).toBe('non_configurato');
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    errata(p);
    expect((await invia(p.app, cookie())).json().tentativi_rimasti).toBe(2);
    await p.app.close();
  });

  it.each([
    ['risponde 500', () => new Response(null, { status: 500 })],
    ['non risponde alla rete', () => Promise.reject(new TypeError('rete'))],
  ] as const)('logout che %s: 200 con cookie e log otp_sessione_non_chiusa', async (_n, logout) => {
    const { righe, logger } = logCatturato();
    const p = await portale({ logger });
    p.kc.stato.logout = logout;
    const r = await invia(p.app, cookie());
    expect(r.statusCode).toBe(200);
    expect(cookieDa(r, '__Host-dash_sess')).toBeDefined();
    expect(righe.join('')).toContain('otp_sessione_non_chiusa');
    await p.app.close();
  });

  it('due invii insieme della stessa persona: una sola chiamata, l’altro 429', async () => {
    const p = await portale();
    let libera!: () => void;
    const attesa = new Promise<void>((ok) => (libera = ok));
    const giusta = p.kc.stato.otp;
    p.kc.stato.otp = async () => {
      await attesa;
      return giusta();
    };
    const primo = invia(p.app, cookie()).then((r) => r);
    await vi.waitFor(() => expect(p.kc.password()).toHaveLength(1));
    const secondo = await invia(p.app, cookie({ origine: 'famiglia-2' }));
    expect(secondo.statusCode).toBe(429);
    libera();
    expect((await primo).statusCode).toBe(200);
    expect(p.kc.password()).toHaveLength(1);
    await p.app.close();
  });

  it('logout mentre si attende Keycloak: 403 uscita e nessun cookie di sessione', async () => {
    const p = await portale();
    let libera!: () => void;
    const attesa = new Promise<void>((ok) => (libera = ok));
    const giusta = p.kc.stato.otp;
    p.kc.stato.otp = async () => {
      await attesa;
      return giusta();
    };
    const c = cookie();
    const primo = invia(p.app, c).then((r) => r);
    await vi.waitFor(() => expect(p.kc.password()).toHaveLength(1));
    await p.app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: c, 'x-richiesta': 'portale' } });
    libera();
    const r = await primo;
    expect([r.statusCode, r.json().motivo]).toEqual([403, 'uscita']);
    expect(cookieDa(r, '__Host-dash_sess')).toBeUndefined();
    await p.app.close();
  });

  it('Keycloak lento: risposta entro 18 secondi; il timeout del token non conta; col logout in timeout cookie e log', async () => {
    const { righe, logger } = logCatturato();
    const p = await portale({ logger });
    const mai = () => new Promise<Response>(() => undefined);
    const giusta = p.kc.stato.otp;
    for (const caso of ['token', 'logout'] as const) {
      p.kc.chiamate.length = 0;
      let libera: (r: Response) => void = () => undefined;
      p.kc.stato.otp = caso === 'token' ? mai : () => new Promise<Response>((ok) => (libera = ok));
      p.kc.stato.logout = mai;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let esito: Risposta | undefined;
      const fatto = invia(p.app, cookie()).then((r) => (esito = r));
      for (let i = 0; i < 200 && p.kc.password().length === 0; i++) await vi.advanceTimersByTimeAsync(0);
      expect(p.kc.password()).toHaveLength(1);
      if (caso === 'logout') {
        await vi.advanceTimersByTimeAsync(14_900);
        libera(await giusta());
        for (let i = 0; i < 200 && p.kc.uscite().length === 0; i++) await vi.advanceTimersByTimeAsync(0);
        expect(p.kc.uscite()).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(3_000);
      } else await vi.advanceTimersByTimeAsync(18_000);
      for (let i = 0; i < 200 && !esito; i++) await vi.advanceTimersByTimeAsync(0);
      expect(esito?.statusCode, caso).toBe(caso === 'token' ? 503 : 200);
      vi.useRealTimers();
      await fatto;
      if (caso === 'token') {
        expect(righe.join('')).not.toContain('otp_sessione_non_chiusa');
        errata(p);
        p.orologio.ms += 3000;
        expect((await invia(p.app, cookie())).json().tentativi_rimasti).toBe(2);
        p.orologio.ms += 3000;
      } else {
        expect(cookieDa(esito!, '__Host-dash_sess')).toBeDefined();
        expect(righe.join('')).toContain('otp_sessione_non_chiusa');
      }
    }
    await p.app.close();
  });

  it('csrf mancante o origine diversa: 403, nessuna chiamata', async () => {
    const p = await portale();
    const senza = await p.app.inject({ method: 'POST', url: '/dashboard/api/otp', headers: { cookie: cookie() }, payload: { codice: CODICE } });
    expect(senza.statusCode).toBe(403);
    expect((await invia(p.app, cookie(), { codice: CODICE }, { origin: 'https://altro.example.org' })).statusCode).toBe(403);
    expect(p.kc.chiamate).toEqual([]);
    await p.app.close();
  });

  it('a servizio bloccato e con il DB irraggiungibile risponde 200', async () => {
    const rotto = { query: () => Promise.reject(new Error('db giu')), connect: () => Promise.reject(new Error('db giu')), on: () => undefined } as unknown as typeof pool;
    const p = await portale({ pool: rotto, sbloccato: false });
    expect(p.blocco.bloccato).toBe(true);
    expect((await invia(p.app, cookie())).statusCode).toBe(200);
    await p.app.close();
  });

  it('niente fughe: in nessun log né risposta compaiono codice, utente, token o segreto; mai rifai_login né otp_richiesto', async () => {
    const { righe, logger } = logCatturato();
    const p = await portale({ logger });
    const giusta = p.kc.stato.otp;
    const risposte: Risposta[] = [];
    const prova = async (otp: () => Response | Promise<Response>, c = cookie()) => {
      p.kc.stato.otp = otp;
      p.orologio.ms += 3000;
      risposte.push(await invia(p.app, c));
    };
    const access = jwt(accessClaims());
    const altrui = jwt(accessClaims({ sub: 'altra-persona' }));
    await prova(giusta, cookie({ auth_time: adesso() - 700 }));
    await prova(() => p.kc.json({ access_token: access, refresh_token: REFRESH }));
    p.kc.stato.logout = () => new Response(null, { status: 500 });
    await prova(() => p.kc.json({ access_token: access, refresh_token: REFRESH }));
    await prova(() => p.kc.json({ access_token: altrui, refresh_token: REFRESH }));
    await prova(() => p.kc.json({ error: 'invalid_grant', error_description: `${UTENTE} ${CODICE}` }, 400), cookie({ origine: 'f2' }));
    await prova(() => p.kc.json({ error: 'invalid_client' }, 401), cookie({ origine: 'f3' }));
    await prova(() => Promise.reject(new TypeError(`${UTENTE} ${CODICE}`)), cookie({ origine: 'f4' }));
    await prova(() => new Response(`${CODICE} non json`), cookie({ origine: 'f5' }));
    await prova(giusta, cookie({ utente: undefined }));
    risposte.push(await invia(p.app, cookie(), { codice: CODICE, username: UTENTE }));
    risposte.push(await p.app.inject({ method: 'POST', url: '/dashboard/api/otp', headers: { cookie: cookie(), 'x-richiesta': 'portale', 'content-type': 'application/json' }, payload: `{"codice":"${CODICE}"` }));
    await p.app.close();
    const tutto = righe.join('') + risposte.map((r) => r.body).join('');
    for (const vietato of [CODICE, UTENTE, REFRESH, OTP_SEGRETO, BASE.KEYCLOAK_CLIENT_SECRET, access, altrui]) expect(tutto, vietato).not.toContain(vietato);
    for (const r of risposte) expect(r.body).not.toMatch(/rifai_login|otp_richiesto/);
    expect(righe.join('')).toContain('"evento":"otp"');
  });

  it('il client OTP non fa entrare: nel callback un ID token con aud/azp del client OTP è rifiutato, senza cookie', async () => {
    const p = await portale();
    for (const extra of [{ aud: OTP_ID }, { aud: OTP_ID, azp: OTP_ID }]) {
      const login = await p.app.inject({ method: 'GET', url: '/dashboard/login' });
      const dest = new URL(String(login.headers.location));
      p.kc.stato.id = { id_token: jwt(idClaims(dest.searchParams.get('nonce')!, extra)) };
      const cb = await p.app.inject({ method: 'GET', url: `/dashboard/callback?code=c&state=${dest.searchParams.get('state')}`, headers: { cookie: soloValore(cookieDa(login, '__Host-dash_oidc')!) } });
      expect(cb.statusCode).toBe(403);
      expect(cookieDa(cb, '__Host-dash_sess')).toBeUndefined();
    }
    await p.app.close();
  });

  it('l’accesso completo mette utente e origine nel cookie, mai in /me; con scheda=1 finisce nella pagina statica', async () => {
    const p = await portale();
    const origini: string[] = [];
    for (const scheda of ['', '&scheda=1']) {
      const login = await p.app.inject({ method: 'GET', url: `/dashboard/login?riautentica=completa${scheda}`, headers: { cookie: cookie() } });
      const dest = new URL(String(login.headers.location));
      expect(dest.searchParams.get('prompt')).toBe('login');
      p.kc.stato.id = { id_token: jwt(idClaims(dest.searchParams.get('nonce')!)) };
      const cb = await p.app.inject({ method: 'GET', url: `/dashboard/callback?code=c&state=${dest.searchParams.get('state')}`, headers: { cookie: `${soloValore(cookieDa(login, '__Host-dash_oidc')!)}; ${cookie()}` } });
      expect(cb.headers.location).toBe(scheda ? '/dashboard/accesso-fatto' : '/dashboard');
      const c = cookieDa(cb, '__Host-dash_sess')!;
      const s = contenuto(c);
      expect(s.utente).toBe(UTENTE);
      origini.push(s.origine!);
      const me = await p.app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: soloValore(c) } });
      expect(me.json().otp).toMatchObject({ valido: true, rinnovabile: true });
      expect(me.body).not.toContain(UTENTE);
      expect(me.body).not.toContain(s.origine!);
      expect(me.json()).not.toHaveProperty('accesso_origine');
    }
    expect(new Set(origini).size).toBe(2);
    // scheda senza riautentica non vale
    const normale = await p.app.inject({ method: 'GET', url: '/dashboard/login?scheda=1' });
    expect(contenuto(cookieDa(normale, '__Host-dash_oidc')!)).not.toHaveProperty('scheda');
    const fatto = await p.app.inject({ method: 'GET', url: '/dashboard/accesso-fatto' });
    expect(fatto.body).toContain('Accesso riuscito. Torna alla scheda di prima');
    expect(fatto.body).not.toContain('<script');
    expect(fatto.headers['x-frame-options']).toBe('DENY');
    await p.app.close();
  });

  it.each([
    ['zero', {}, false],
    ['solo il nome', { KEYCLOAK_OTP_CLIENT_ID: OTP_ID }, false],
    ['solo il segreto', { KEYCLOAK_OTP_CLIENT_SECRET: OTP_SEGRETO }, false],
    ['nome non valido', { KEYCLOAK_OTP_CLIENT_ID: 'a b', KEYCLOAK_OTP_CLIENT_SECRET: OTP_SEGRETO }, false],
    ['il client del portale', { KEYCLOAK_OTP_CLIENT_ID: 'gestione', KEYCLOAK_OTP_CLIENT_SECRET: OTP_SEGRETO }, false],
    ['due', { KEYCLOAK_OTP_CLIENT_ID: OTP_ID, KEYCLOAK_OTP_CLIENT_SECRET: OTP_SEGRETO }, true],
  ] as const)('configurazione (%s): il servizio parte', async (_n, extra, presente) => {
    const variabili = { ...BASE, ...extra };
    expect(cfgTest(variabili).dashboard!.otp !== undefined).toBe(presente);
    const { righe, logger } = logCatturato();
    const p = await portale({ variabili, logger });
    const me = (await p.app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: cookie() } })).json();
    expect(me.otp.rinnovabile).toBe(presente);
    if (!presente) {
      expect(me.otp.motivo).toBe('non_configurato');
      expect((await invia(p.app, cookie())).json()).toMatchObject({ motivo: 'non_configurato' });
      expect(righe.join('')).toContain('otp_non_configurato');
      const scartato = _n === 'il client del portale' || _n === 'nome non valido';
      expect(righe.join('')).toContain(scartato ? 'non valido o uguale a quello del portale' : 'mancano KEYCLOAK_OTP_CLIENT_ID');
      expect(righe.join('').includes('non valido o uguale')).toBe(scartato);
    } else expect(righe.join('')).not.toContain('otp_non_configurato');
    await p.app.close();
    expect(righe.join('')).not.toContain(OTP_SEGRETO);
  });
});

describe('regole senza Fastify', () => {
  const cfg = cfgTest(CON_OTP).dashboard!;
  const libero = { troppiErrori: () => false, uscita: () => false };

  it('vale il primo motivo nell’ordine della tabella', () => {
    const t = Date.now();
    const chiuso = { troppiErrori: () => true, uscita: () => true };
    expect(motivoAccessoCompleto(sessione({ utente: undefined, acr: 'x' }), { ...cfg, otp: undefined }, chiuso, t)).toBe('non_configurato');
    expect(motivoAccessoCompleto(sessione({ utente: undefined, acr: 'x' }), cfg, chiuso, t)).toBe('sessione_vecchia');
    expect(motivoAccessoCompleto(sessione({ acr: 'x', auth_time: adesso() - 9999 }), cfg, chiuso, t)).toBe('mfa_mancante');
    expect(motivoAccessoCompleto(sessione({ auth_time: adesso() - 9999 }), cfg, chiuso, t)).toBe('otp_vecchio');
    expect(motivoAccessoCompleto(sessione(), cfg, chiuso, t)).toBe('troppi_errori');
    expect(motivoAccessoCompleto(sessione(), cfg, { ...chiuso, troppiErrori: () => false }, t)).toBe('uscita');
    expect(motivoAccessoCompleto(sessione(), cfg, libero, t)).toBeUndefined();
  });

  it('le mappe hanno un tetto; il blocco per persona dura un’ora', () => {
    let ms = 0;
    const t = creaTentativiOtp({ ora: () => ms, maxChiavi: 2 });
    for (const o of ['a', 'b', 'c']) t.esci(o, 1000);
    expect(['a', 'b', 'c'].map((o) => t.uscita(o))).toEqual([false, true, true]);
    for (let i = 0; i < 10; i++) t.errore(`o${i}`, 'u', 100_000);
    expect(t.troppiErrori('nuova', 'u')).toBe(true);
    ms += 3600_001;
    expect(t.troppiErrori('nuova', 'u')).toBe(false);
  });

  it('rinnovaSessione non tocca l’originale', () => {
    const s = sessione();
    const n = rinnovaSessione(s, Date.now() + 1000);
    expect(s.sid).toBe('sid-di-prima');
    expect(n.sid).not.toBe(s.sid);
  });
});

describe('servizio: cornici e indirizzo breve', () => {
  it('nessuna pagina si incornicia da altri; il portale incornicia solo sé', async () => {
    const p = await portale();
    const h = { cookie: cookie({ auth_time: adesso() - 10 }) };
    const pagina = await p.app.inject({ method: 'GET', url: '/dashboard', headers: h });
    const csp = String(pagina.headers['content-security-policy']);
    expect(csp.split('; ')).toContain("frame-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(pagina.headers['x-frame-options']).toBe('DENY');
    for (const url of ['/', '/dashboard/', '/dashboard/login', '/dashboard/login?riautentica=completa', '/dashboard/callback?error=x', '/dashboard/accesso-fatto', '/dashboard/non-esiste']) {
      const r = await p.app.inject({ method: 'GET', url });
      expect(String(r.headers['content-security-policy']), url).toContain("frame-ancestors 'none'");
      expect(r.headers['x-frame-options'], url).toBe('DENY');
    }
    const api = await p.app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h });
    expect(api.headers['content-security-policy']).toBe("frame-ancestors 'self'");
    expect(api.headers['x-frame-options']).toBe('SAMEORIGIN');
    await p.app.close();
  });

  it('«/» e «/dashboard/» portano a /dashboard', async () => {
    const { app } = await portale();
    for (const url of ['/', '/dashboard/']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(302);
      expect(r.headers.location, url).toBe('/dashboard');
    }
    await app.close();
  });

  it('ingress: in più solo il percorso esatto «/»; webhook invariati, nessun’altra rotta esposta', () => {
    const percorsi = (f: string) => [...readFileSync(new URL(`../k8s/${f}`, import.meta.url), 'utf8').matchAll(/- path: (\S+)\n\s+pathType: (\S+)/g)].map((m) => `${m[2]} ${m[1]}`);
    expect(percorsi('ingress-crm.yaml')).toEqual(['Exact /', 'Prefix /dashboard']);
    expect(percorsi('ingress.yaml')).toEqual(['Exact /webhooks/stripe', 'Exact /webhooks/gocardless']);
  });
});

// ------------------------------------------------------------------ la pagina
const S = _perTest.SCRIPT;

/** La richiesta che manda davvero «Esci»: il blocco `esci` eseguito con un fetch che la registra, su un DOM finto. */
async function richiestaEsci(risposta: () => Promise<unknown>) {
  const mandate: { url: string; o: { method: string; headers: Record<string, string>; body?: string } }[] = [];
  const location = { replace: vi.fn() };
  const body = new Nodo('body');
  const sotto = body.appendChild(new Nodo('div'));
  const document = { body, activeElement: sotto, createElement: (t: string) => new Nodo(t), createTextNode: (t: string) => Object.assign(new Nodo('#t'), { testo: t }) };
  const esci = new Function('fetch', 'location', 'document', 'chiudiPop', `${['T', 'add', 'E', 'esci'].map(blocco).join('\n')}\nreturn esci;`)(
    (url: string, o: never) => (mandate.push({ url, o }), risposta()), location, document, () => undefined,
  ) as () => Promise<void>;
  const fine = esci();
  const subito = body.textContent;
  const doppio = esci();
  expect(doppio).toBe(fine);
  await fine;
  return { mandate, location, body, sotto, subito, esci };
}

describe('«Esci»', () => {
  const bene = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ url: '/dashboard/uscito' }) });

  it('un clic: pagina coperta subito, una sola richiesta, niente rinvio a Keycloak; il cookie vecchio riceve 401', async () => {
    const { mandate, location, sotto, subito } = await richiestaEsci(bene);
    expect(mandate).toHaveLength(1);
    expect(subito).toContain('Uscita in corso…');
    expect(sotto.getAttribute('inert')).toBe('');
    const { url, o } = mandate[0]!;
    expect([url, o.method, o.body, o.headers['X-Richiesta'], o.headers['Content-Type']]).toEqual(['/dashboard/logout', 'POST', undefined, 'portale', undefined]);
    expect(location.replace).toHaveBeenCalledWith('/dashboard/uscito');
    expect(S).toContain("{testo:'Esci',icona:'esci',fn:function(){esci();}}");
    expect(S).not.toContain("action:'/dashboard/logout'");
    expect(S).toContain("window.addEventListener('pageshow',function(ev){if(ev.persisted)location.reload();});");

    const p = await portale();
    const c = cookie();
    const r = await p.app.inject({ method: 'POST', url, headers: { ...o.headers, cookie: c, origin: URL_BASE } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ url: '/dashboard/uscito' });
    for (const nome of ['__Host-dash_sess', '__Host-dash_oidc']) expect(cookieDa(r, nome)).toContain('Max-Age=0');
    expect((await invia(p.app, c)).statusCode).toBe(401);
    await p.app.close();
  });

  it('a sessione scaduta o assente esce lo stesso; il vecchio form e le richieste di altri siti non fanno nulla', async () => {
    const p = await portale();
    for (const c of ['', cookie({ exp: adesso() - 10 })]) {
      const r = await p.app.inject({ method: 'POST', url: '/dashboard/logout', headers: { cookie: c, 'x-richiesta': 'portale', origin: URL_BASE } });
      expect(r.statusCode).toBe(200);
      expect(cookieDa(r, '__Host-dash_sess')).toContain('Max-Age=0');
    }
    const c = cookie();
    for (const [headers, stato] of [
      [{ cookie: c, 'content-type': 'application/x-www-form-urlencoded', origin: URL_BASE }, 415],
      [{ cookie: c, origin: URL_BASE }, 403],
      [{ cookie: c, 'x-richiesta': 'portale', origin: 'https://altro.example.org' }, 403],
    ] as const) {
      const r = await p.app.inject({ method: 'POST', url: '/dashboard/logout', headers });
      expect(r.statusCode).toBe(stato);
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    expect((await invia(p.app, c)).statusCode).toBe(200);
    await p.app.close();
  });

  it('senza risposta entro 10 secondi: «Uscita non riuscita» con Riprova', async () => {
    vi.useFakeTimers();
    try {
      let segnale: AbortSignal | undefined;
      const body = new Nodo('body');
      const location = { replace: vi.fn() };
      const document = { body, activeElement: null, createElement: (t: string) => new Nodo(t), createTextNode: (t: string) => Object.assign(new Nodo('#t'), { testo: t }) };
      const esci = new Function('fetch', 'location', 'document', 'chiudiPop', `${['T', 'add', 'E', 'esci'].map(blocco).join('\n')}\nreturn esci;`)(
        (_u: string, o: { signal: AbortSignal }) => new Promise((_ok, ko) => ((segnale = o.signal), o.signal.addEventListener('abort', () => ko(new Error('interrotta'))))),
        location, document, () => undefined,
      ) as () => Promise<void>;
      const fine = esci();
      await vi.advanceTimersByTimeAsync(9999);
      expect(segnale!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await fine;
      expect(body.textContent).toContain('Uscita non riuscita');
      expect(body.textContent).toContain('Riprova');
      expect(location.replace).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['rete giù', () => Promise.reject(new Error('rete'))],
    ['risposta di errore', () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) })],
    ['risposta senza indirizzo', () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })],
  ] as const)('%s: lo dice, con Riprova, e non finge l’uscita', async (_n, r) => {
    const { location, mandate, body, sotto } = await richiestaEsci(r);
    expect(location.replace).not.toHaveBeenCalled();
    expect(body.textContent).toContain('Uscita non riuscita: sei ancora dentro.');
    const [chiudi, riprova] = body.tutti('button');
    riprova!.click();
    await scorri();
    expect(mandate).toHaveLength(2);
    expect(body.textContent).toContain('sei ancora dentro');
    body.tutti('button')[0]!.click();
    expect(chiudi).toBeDefined();
    expect(sotto.getAttribute('inert')).toBeNull();
    expect(body.textContent).not.toContain('Uscita');
  });
});
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};

type Ev = { preventDefault: () => void };
class Nodo {
  figli: Nodo[] = [];
  attrs = new Map<string, string>();
  ascolti: Record<string, ((e: Ev) => void)[]> = {};
  testo = '';
  value = '';
  isConnected = true;
  className = '';
  fuoco = 0;
  nodeType = 1;
  constructor(public tag: string) {}
  get children() {
    return this.figli;
  }
  set textContent(v: string) {
    this.testo = String(v);
    this.figli = [];
  }
  get textContent(): string {
    return this.testo + this.figli.map((f) => f.textContent).join('');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  get hidden() {
    return this.attrs.has('hidden');
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  appendChild(n: Nodo) {
    this.figli.push(n);
    return n;
  }
  removeChild(n: Nodo) {
    this.figli = this.figli.filter((f) => f !== n);
    return n;
  }
  addEventListener(t: string, f: (e: Ev) => void) {
    (this.ascolti[t] ??= []).push(f);
  }
  dispatch(t: string) {
    for (const f of this.ascolti[t] ?? []) f({ preventDefault: () => undefined });
  }
  click() {
    this.dispatch('click');
  }
  focus() {
    this.fuoco++;
  }
  tutti(tag: string): Nodo[] {
    return [...(this.tag === tag ? [this] : []), ...this.figli.flatMap((f) => f.tutti(tag))];
  }
}

const DATI = { codice: 'otp_richiesto', rifai_login: true, otp_richiesto: true };
const risposta = (status: number, corpo: unknown) => ({ status, ok: status < 300, json: () => Promise.resolve(corpo), blob: () => Promise.resolve({}), headers: { get: () => null } });
const scorri = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};

/** La pagina finta: `valido` = OTP accettato, `finita` = sessione finita; `otpPost` è la risposta di POST /otp. */
function pagina() {
  const stato = { valido: false, sub: 'sub-owner-1', finita: false, rinnovabile: true, motivo: undefined as string | undefined, rifiutaSempre: false, otpPost: undefined as undefined | (() => unknown), authTime: 1000, me429: false, erroreOggi: undefined as unknown };
  const richieste: string[] = [];
  const eventi: Record<string, ((ev?: unknown) => void)[]> = {};
  const ascolta = (t: string, f: (ev?: unknown) => void) => void (eventi[t] ??= []).push(f);
  const lancia = (t: string, ev?: unknown) => eventi[t]?.forEach((f) => f(ev));
  const conId = (id: string) => {
    const n = new Nodo('div');
    n.setAttribute('id', id);
    return n;
  };
  const otp = conId('otp');
  otp.hidden = true;
  const app = conId('app');
  const modale = conId('modale');
  const annuncio = conId('annuncio');
  const scritto = new Nodo('input');
  scritto.value = 'testo a metà';
  modale.appendChild(scritto);
  const body = new Nodo('body');
  body.figli = [app, modale, otp, annuncio];
  const document = { hidden: false, activeElement: scritto, body, createElement: (t: string) => new Nodo(t), createTextNode: (t: string) => Object.assign(new Nodo('#t'), { testo: t }), addEventListener: ascolta };
  const location = { href: '', hash: '#/impostazioni', reload: vi.fn(), replace: vi.fn() };
  const memoria = { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() };
  const fetchFinto = vi.fn((url: string, o: { method: string; body?: string }) => {
    const percorso = url.replace('/dashboard/api', '');
    richieste.push(`${o.method} ${percorso}${o.body ? ` ${o.body}` : ''}`);
    if (percorso === '/dashboard/logout') return Promise.resolve(risposta(200, { url: '/dashboard/login' }));
    if (stato.finita) return Promise.resolve(risposta(401, { errore: 'sessione scaduta o assente' }));
    if (percorso === '/me' && stato.me429) return Promise.resolve(risposta(429, { errore: 'troppe richieste' }));
    if (percorso === '/me') return Promise.resolve(risposta(200, { sub: stato.sub, otp: { attivo: true, valido: stato.valido, residuo_s: 290, rinnovabile: stato.rinnovabile, motivo: stato.motivo, auth_time: stato.authTime } }));
    if (percorso === '/otp') return Promise.resolve(stato.otpPost ? stato.otpPost() : ((stato.valido = true), risposta(200, { ok: true, otp: { valido: true, residuo_s: 300 } })));
    return Promise.resolve(stato.valido && !stato.rifiutaSempre ? risposta(200, { fatto: true }) : risposta(401, DATI));
  });
  const S2: { me: { sub: string; otp?: { auth_time: number } } | null; otpFino: number | null; oggiVivo: boolean } = { me: { sub: 'sub-owner-1' }, otpFino: 0, oggiVivo: false };
  const POLL = { otp: false, scaduta: false, timer: 0 };
  const oggiAggiorna = vi.fn();
  const avviso = vi.fn();
  const scaricati: string[] = [];
  const amb = {
    S: S2,
    document,
    location,
    fetch: fetchFinto,
    window: { addEventListener: ascolta },
    localStorage: memoria,
    sessionStorage: memoria,
    URL: { createObjectURL: () => (scaricati.push('file'), 'blob:x'), revokeObjectURL: () => undefined },
    $: (sel: string) => (sel === '#otp' ? otp : null),
    chiudiPop: () => undefined,
    focalizzabili: (pan: Nodo) => ['input', 'button', 'a'].flatMap((t) => pan.tutti(t)),
    POLL,
    oggiAggiorna,
    oggiIndicatore: () => undefined,
    avviso,
    annuncia: () => undefined,
    aggiornaBadge: vi.fn(),
  };
  // Il gestore dei tasti della pagina, quello vero di nucleo.ts.
  const inizio = S.indexOf("document.addEventListener('keydown',function(ev){\n  // con il popup dell");
  expect(inizio).toBeGreaterThan(0);
  const tasti = S.slice(inizio, S.indexOf('\n});', inizio) + 4);
  const f = new Function(
    ...Object.keys(amb),
    `'use strict';${['T', 'add', 'E', 'chiama', 'riautentica', 'qs', 'scaricaSicuro', 'trappolaTab', 'esci', 'segnaScaduta'].map(blocco).join('\n')}\n${OTP}\n${tasti}\nreturn {chiama:chiama,scarica:scaricaSicuro,riautentica:riautentica,esc:otp_esc,aperto:otp_aperto,scaduta:segnaScaduta};`,
  )(...Object.values(amb)) as {
    chiama: (m: string, p: string, b?: unknown, o?: unknown) => Promise<unknown>;
    scarica: (p: string, q: unknown) => Promise<unknown>;
    riautentica: (d: unknown) => Promise<boolean>;
    esc: () => void;
    aperto: () => boolean;
    scaduta: (e: unknown) => void;
  };
  const campo = () => otp.tutti('input')[0]!;
  const modulo = () => otp.tutti('form')[0]!;
  const bottone = (testo: string) => [...otp.tutti('button'), ...otp.tutti('a')].find((b) => b.textContent === testo)!;
  const digita = (v: string) => {
    campo().value = v;
    campo().dispatch('input');
  };
  const conferma = async (v = CODICE) => {
    digita(v);
    modulo().dispatch('submit');
    await scorri();
  };
  const invii = () => richieste.filter((r) => r.startsWith('POST /otp'));
  const azioni = () => richieste.filter((r) => r.startsWith('PUT'));
  return { ...f, stato, richieste, otp, app, modale, annuncio, scritto, location, memoria, campo, modulo, bottone, digita, conferma, invii, azioni, lancia, S: S2, scaricati, POLL, oggiAggiorna, avviso, document };
}
const SALVA = ['PUT', '/impostazioni/variabili', { valore: 'segreto-digitato' }] as const;
const rifiuto = <T>(p: Promise<T>) => p.then(() => undefined, (e: unknown) => e as Error & { status?: number; annullataOtp?: boolean; dati?: unknown });

describe('pagina: popup del codice', () => {
  it('un solo popup per più 401; pagina sotto intatta e inerte; il codice riprende ogni richiesta una volta sola', async () => {
    const p = pagina();
    const a = p.chiama(...SALVA);
    const b = p.chiama('GET', '/ticket');
    await scorri();
    expect(p.aperto()).toBe(true);
    expect(p.otp.tutti('form')).toHaveLength(1);
    expect(p.otp.tutti('iframe')).toHaveLength(0);
    expect(p.campo().fuoco).toBeGreaterThan(0);
    expect(p.campo().getAttribute('maxlength')).toBeNull();
    expect([p.campo().getAttribute('inputmode'), p.campo().getAttribute('autocomplete')]).toEqual(['numeric', 'one-time-code']);
    expect([p.app, p.modale, p.annuncio].map((n) => n.getAttribute('inert'))).toEqual(['', '', null]);
    await p.conferma();
    await expect(Promise.all([a, b])).resolves.toEqual([{ fatto: true }, { fatto: true }]);
    expect(p.invii()).toEqual([`POST /otp {"codice":"${CODICE}"}`]);
    expect(p.azioni()).toEqual(Array(2).fill('PUT /impostazioni/variabili {"valore":"segreto-digitato"}'));
    expect(p.otp.hidden).toBe(true);
    expect(p.otp.textContent).toBe('');
    expect(p.app.getAttribute('inert')).toBeNull();
    expect(p.scritto.value).toBe('testo a metà');
    expect(p.scritto.fuoco).toBe(1);
    expect(p.S.otpFino).toBeGreaterThan(Date.now());
  });

  it('incolla «123 456»: solo cifre, al massimo 8; meno di 6 non parte', async () => {
    const p = pagina();
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    p.digita('123 456');
    expect(p.campo().value).toBe('123456');
    p.digita('12-34-56-78-90');
    expect(p.campo().value).toBe('12345678');
    await p.conferma('123');
    expect(p.invii()).toEqual([]);
    expect(p.otp.textContent).toContain('Scrivi il codice di 6 cifre.');
  });

  it('doppio Invio: un solo invio; il pulsante usa aria-disabled e Annulla resta attivo', async () => {
    const p = pagina();
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    p.stato.otpPost = () => new Promise(() => undefined);
    p.digita(CODICE);
    p.modulo().dispatch('submit');
    p.modulo().dispatch('submit');
    await scorri();
    expect(p.invii()).toHaveLength(1);
    expect(p.bottone('Conferma').getAttribute('aria-disabled')).toBe('true');
    expect(p.bottone('Conferma').getAttribute('disabled')).toBeNull();
    expect(p.bottone('Annulla').getAttribute('aria-disabled')).toBeNull();
  });

  it('errore 422: messaggio con i tentativi, campo svuotato e a fuoco, aria-invalid; 429, 503, 500 e rete restano nel popup', async () => {
    const p = pagina();
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    for (const [post, testo] of [
      [() => risposta(422, { codice: 'otp_errato', errore: 'Codice non accettato.', tentativi_rimasti: 2 }), 'Codice non accettato. Tentativi rimasti: 2.'],
      [() => risposta(429, { codice: 'attendi', errore: 'Aspetta qualche secondo e riprova.' }), 'Aspetta qualche secondo'],
      [() => risposta(503, { errore: 'Il servizio di accesso non risponde. Riprova.' }), 'servizio di accesso non risponde'],
      [() => risposta(500, { errore: 'errore interno', dettaglio: 'DETTAGLIO-INTERNO' }), 'Qualcosa non va'],
      [() => Promise.reject(new Error('rete')), 'Il servizio non risponde'],
    ] as const) {
      p.stato.otpPost = post;
      const fuoco = p.campo().fuoco;
      await p.conferma();
      expect(p.otp.textContent).toContain(testo);
      expect(p.otp.textContent).not.toContain('DETTAGLIO-INTERNO');
      expect(p.campo().value).toBe('');
      expect(p.campo().getAttribute('aria-invalid')).toBe('true');
      expect(p.campo().fuoco).toBeGreaterThan(fuoco);
    }
    expect(p.azioni()).toHaveLength(1);
  });

  it('dopo un 422 l’OTP risulta valido per un’altra scheda: si chiude e riprende', async () => {
    const p = pagina();
    const a = p.chiama(...SALVA);
    await scorri();
    p.stato.otpPost = () => ((p.stato.valido = true), risposta(422, { errore: 'x' }));
    await p.conferma();
    await expect(a).resolves.toEqual({ fatto: true });
  });

  it('200 ma la sessione è di un’altra persona: nessuna ripresa, la pagina si ricarica', async () => {
    const p = pagina();
    let chiusa = false;
    void p.chiama(...SALVA).catch(() => undefined).finally(() => (chiusa = true));
    await scorri();
    p.stato.sub = 'altra-persona';
    await p.conferma();
    expect(p.location.reload).toHaveBeenCalledOnce();
    // il velo resta finché la pagina non è ricaricata, anche premendo Annulla o Esc
    p.bottone('Annulla').click();
    p.esc();
    p.lancia('focus');
    await scorri();
    expect([p.otp.hidden, p.otp.className, p.app.getAttribute('inert'), chiusa]).toEqual([false, 'opaco', '', false]);
    expect(p.location.reload).toHaveBeenCalledOnce();
    expect(p.azioni()).toHaveLength(1);
  });

  it('primo caricamento (sub ancora ignoto): si fissa dalla prima /me del popup; se poi cambia si ricarica', async () => {
    const p = pagina();
    p.S.me = { sub: '' };
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    p.stato.sub = 'altra-persona';
    p.lancia('focus');
    await scorri();
    expect(p.location.reload).toHaveBeenCalledOnce();
    expect(p.azioni()).toHaveLength(1);
  });

  it('Annulla ed Esc: l’azione non parte, senza rimandi al login', async () => {
    for (const come of ['annulla', 'esc']) {
      const p = pagina();
      const e = rifiuto(p.chiama(...SALVA));
      await scorri();
      if (come === 'esc') p.esc();
      else p.bottone('Annulla').click();
      expect(await e).toMatchObject({ annullataOtp: true, status: 401, message: 'Serve il codice OTP: azione non eseguita.' });
      expect(p.location.href).toBe('');
      expect(p.azioni()).toHaveLength(1);
    }
  });

  it('Tab non esce dal popup (trappolaTab vera) ed Esc passa dal gestore dei tasti della pagina', async () => {
    const p = pagina();
    const e = rifiuto(p.chiama(...SALVA));
    await scorri();
    const box = p.otp.tutti('div').find((d) => d.getAttribute('role') === 'dialog')!;
    const elementi = [p.campo(), p.bottone('Annulla'), p.bottone('Conferma')];
    const primo = elementi[0]!;
    const ultimo = p.bottone('Conferma');
    const tab = (da: Nodo, shiftKey = false) => {
      p.document.activeElement = da;
      const ev = { key: 'Tab', shiftKey, preventDefault: vi.fn() };
      for (const f of box.ascolti.keydown!) f(ev);
      return ev.preventDefault.mock.calls.length;
    };
    const fuoco = primo.fuoco;
    expect(tab(ultimo)).toBe(1);
    expect(primo.fuoco).toBe(fuoco + 1);
    const fine = ultimo.fuoco;
    expect(tab(primo, true)).toBe(1);
    expect(ultimo.fuoco).toBe(fine + 1);
    expect(tab(p.bottone('Annulla'))).toBe(0);
    const ev = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
    p.lancia('keydown', ev);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(await e).toMatchObject({ annullataOtp: true });
    expect(p.otp.hidden).toBe(true);
  });

  it('richieste di contorno: con l’OTP scaduto falliscono in silenzio, senza popup', async () => {
    const p = pagina();
    const e = await rifiuto(p.chiama('GET', '/avvisi', undefined, { sfondo: true }));
    expect(e).toMatchObject({ status: 401, dati: { rifai_login: true } });
    expect(p.aperto()).toBe(false);
    expect(p.otp.hidden).toBe(true);
  });

  it('/otp risponde 200 ma /me non è ancora valido: popup aperto, «non risulta accettato», nessuna ripresa', async () => {
    const p = pagina();
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    p.stato.otpPost = () => risposta(200, { ok: true, otp: { valido: true, residuo_s: 300 } });
    await p.conferma();
    expect(p.aperto()).toBe(true);
    expect(p.otp.textContent).toContain('Il codice non risulta accettato');
    expect(p.azioni()).toHaveLength(1);
  });

  it('limite generale delle richieste (429 senza codice), su /otp o su /me: messaggio di attesa', async () => {
    const p = pagina();
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    p.stato.otpPost = () => risposta(429, { errore: 'troppe richieste' });
    await p.conferma();
    expect(p.otp.textContent).toContain('Troppe richieste: aspetta un minuto e riprova.');
    p.stato.otpPost = undefined;
    p.stato.me429 = true;
    await p.conferma();
    expect(p.otp.textContent).toContain('Troppe richieste: aspetta un minuto e riprova.');
    expect(p.aperto()).toBe(true);
  });

  it('accesso completo rifatto più di 5 minuti fa: un auth_time più recente riporta al campo; «rinnovabile» da solo no', async () => {
    const p = pagina();
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    p.stato.otpPost = () => risposta(403, { codice: 'accesso_completo', motivo: 'mfa_mancante' });
    await p.conferma();
    p.bottone('Ho fatto l’accesso').click();
    await scorri();
    expect(p.otp.tutti('input')).toHaveLength(0);
    expect(p.otp.textContent).toContain('L’accesso non risulta ancora fatto.');
    p.stato.authTime += 60;
    p.bottone('Ho fatto l’accesso').click();
    await scorri();
    expect(p.otp.tutti('input')).toHaveLength(1);
  });

  it.each([
    ['15 minuti esatti', 15 * 60_000, true],
    ['oltre 15 minuti', 15 * 60_000 + 1, false],
  ] as const)('%s dall’apertura: la scrittura riparte solo entro il limite; letture e download sempre', async (_n, attesa, riparte) => {
    for (const finita of [false, true]) {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const p = pagina();
        p.stato.finita = finita;
        const scrittura = p.chiama(...SALVA);
        const esito = scrittura.then((v) => v, (e: unknown) => e);
        await scorri();
        vi.setSystemTime(Date.now() + 60_000);
        // Entrate dopo: contano dall'apertura del popup, non da quando si sono messe in coda.
        const lettura = p.chiama('GET', '/ticket');
        const file = p.scarica('/audit/csv', {});
        await scorri();
        vi.setSystemTime(Date.now() + attesa - 60_000);
        if (finita) {
          Object.assign(p.stato, { finita: false, valido: true });
          p.lancia('focus');
        } else await p.conferma();
        await expect(lettura).resolves.toEqual({ fatto: true });
        await file;
        expect(p.scaricati).toHaveLength(1);
        expect(p.aperto()).toBe(false);
        expect(p.scritto.value).toBe('testo a metà');
        if (riparte) {
          expect(await esito).toEqual({ fatto: true });
          expect(p.azioni()).toHaveLength(2);
          expect(p.avviso).not.toHaveBeenCalled();
        } else {
          expect(await esito).toMatchObject({ annullataOtp: true, status: 401, message: 'È passato troppo tempo: ripeti l’operazione.' });
          expect(p.azioni()).toHaveLength(1);
          expect(p.avviso).toHaveBeenCalledWith('È passato troppo tempo: ripeti l’operazione.', true);
        }
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('risposta positiva arrivata dopo Annulla: l’operazione non riparte', async () => {
    const p = pagina();
    const e = rifiuto(p.chiama(...SALVA));
    await scorri();
    let libera!: (v: unknown) => void;
    p.stato.otpPost = () => new Promise((ok) => (libera = ok));
    p.digita(CODICE);
    p.modulo().dispatch('submit');
    p.bottone('Annulla').click();
    p.stato.valido = true;
    libera(risposta(200, { ok: true, otp: { residuo_s: 300 } }));
    await scorri();
    expect(await e).toMatchObject({ annullataOtp: true });
    expect(p.azioni()).toHaveLength(1);
  });

  it('rifiutata anche dopo il codice: errore, niente secondo popup', async () => {
    const p = pagina();
    const e = rifiuto(p.chiama(...SALVA));
    await scorri();
    p.stato.rifiutaSempre = true;
    await p.conferma();
    expect(await e).toMatchObject({ status: 401 });
    expect(p.otp.hidden).toBe(true);
    expect(p.azioni()).toHaveLength(2);
  });

  it('403 accesso_completo: collegamento in scheda nuova con indirizzo fisso; «Ho fatto l’accesso» ricontrolla', async () => {
    const p = pagina();
    const a = p.chiama(...SALVA);
    await scorri();
    p.stato.otpPost = () => risposta(403, { codice: 'accesso_completo', motivo: 'troppi_errori', errore: 'x', url_login: 'https://altro.example.net' });
    await p.conferma();
    const via = p.bottone('Accedi di nuovo');
    expect([via.getAttribute('href'), via.getAttribute('target'), via.getAttribute('rel')]).toEqual(['/dashboard/login?riautentica=completa&scheda=1', '_blank', 'noopener']);
    expect(p.otp.textContent).toContain('Troppi codici sbagliati');
    expect(p.otp.tutti('input')).toHaveLength(0);
    p.bottone('Ho fatto l’accesso').click();
    await scorri();
    expect(p.otp.textContent).toContain('L’accesso non risulta ancora fatto.');
    p.stato.valido = true;
    p.bottone('Ho fatto l’accesso').click();
    await expect(a).resolves.toEqual({ fatto: true });
  });

  it('all’apertura /me dice non rinnovabile: subito la vista dell’accesso completo', async () => {
    const p = pagina();
    Object.assign(p.stato, { rinnovabile: false, motivo: 'sessione_vecchia' });
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    expect(p.bottone('Accedi di nuovo')).toBeDefined();
    expect(p.otp.className).toBe('');
    expect(p.bottone('Annulla')).toBeDefined();
  });

  it('ritorno sulla scheda (visibilitychange e focus): con l’OTP valido riprende', async () => {
    for (const evento of ['visibilitychange', 'focus']) {
      const p = pagina();
      const a = p.chiama(...SALVA);
      await scorri();
      p.lancia(evento);
      await scorri();
      expect(p.otp.hidden).toBe(false);
      expect(p.otp.textContent).not.toContain('non risulta');
      p.stato.valido = true;
      p.lancia(evento);
      await expect(a).resolves.toEqual({ fatto: true });
    }
  });
});

describe('pagina: sessione finita', () => {
  it.each([
    ['un’azione', undefined],
    ['il conteggio della campanella', { sfondo: true }],
  ] as const)('401 senza rifai_login da %s: popup opaco, nessuna navigazione, modulo intatto, ripresa una volta dopo l’accesso', async (_n, opz) => {
    const p = pagina();
    p.stato.finita = true;
    const a = p.chiama('PUT', '/x', { v: 1 }, opz);
    const b = p.chiama('GET', '/ticket-viste', undefined, opz);
    await scorri();
    expect(p.otp.tutti('div').filter((d) => d.getAttribute('role') === 'dialog')).toHaveLength(1);
    expect(p.otp.className).toBe('opaco');
    expect(p.bottone('Accedi di nuovo')).toBeDefined();
    expect(p.bottone('Annulla')).toBeUndefined();
    p.esc();
    expect(p.aperto()).toBe(true);
    expect(p.location.href).toBe('');
    expect(p.scritto.value).toBe('testo a metà');
    expect(p.modale.getAttribute('inert')).toBe('');
    // tornando senza aver rifatto l'accesso: resta aperto
    p.lancia('visibilitychange');
    p.lancia('focus');
    await scorri();
    expect(p.aperto()).toBe(true);
    expect(p.location.href).toBe('');
    Object.assign(p.stato, { finita: false, valido: true });
    p.lancia('focus');
    await expect(Promise.all([a, b])).resolves.toEqual([{ fatto: true }, { fatto: true }]);
    expect(p.richieste.filter((r) => r.startsWith('PUT /x'))).toHaveLength(2);
    expect(p.location.href).toBe('');
  });

  it('senza S.me (primo caricamento): rimando al login, nessun popup', async () => {
    const p = pagina();
    p.S.me = null;
    p.stato.finita = true;
    await expect(p.chiama(...SALVA)).rejects.toThrow('sessione scaduta');
    await expect(p.scarica('/audit/csv', {})).rejects.toThrow('sessione scaduta');
    expect(p.location.href).toBe('/dashboard/login');
    expect(p.otp.hidden).toBe(true);
  });

  it('popup aperto sul codice, /me o l’invio rispondono 401: passa alla variante; «Esci» esce', async () => {
    for (const come of ['me', 'invio']) {
      const p = pagina();
      void rifiuto(p.chiama(...SALVA));
      await scorri();
      p.stato.finita = true;
      if (come === 'me') p.lancia('focus');
      else await p.conferma();
      await scorri();
      expect(p.otp.className, come).toBe('opaco');
      p.bottone('Esci').click();
      await scorri();
      expect(p.richieste).toContain('POST /dashboard/logout');
      expect(p.location.replace).toHaveBeenCalledWith('/dashboard/login');
    }
  });

  it('rientrata la sessione ma con OTP vecchio: torna il campo del codice; entra un’altra persona: si ricarica', async () => {
    const p = pagina();
    p.stato.finita = true;
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    p.stato.finita = false;
    p.lancia('focus');
    await scorri();
    expect(p.otp.className).toBe('');
    expect(p.campo()).toBeDefined();
    p.stato.sub = 'altra-persona';
    p.lancia('focus');
    await scorri();
    expect(p.location.reload).toHaveBeenCalledOnce();
    expect(p.otp.className).toBe('opaco');
    expect(p.azioni()).toHaveLength(1);
  });

  it('Oggi: a sessione finita popup opaco una volta sola, poi Oggi riparte; con l’OTP scaduto solo la fascia', async () => {
    const p = pagina();
    p.S.oggiVivo = true;
    p.scaduta({ status: 401, otp: true, dati: DATI });
    expect(p.aperto()).toBe(false);
    expect([p.POLL.scaduta, p.POLL.otp]).toEqual([true, true]);
    // dalla fascia dell'OTP alla sessione finita: si apre il popup
    p.stato.finita = true;
    p.scaduta({ status: 401 });
    p.scaduta({ status: 401 });
    await scorri();
    expect(p.otp.tutti('div').filter((d) => d.getAttribute('role') === 'dialog')).toHaveLength(1);
    expect(p.otp.className).toBe('opaco');
    expect(p.oggiAggiorna).not.toHaveBeenCalled();
    Object.assign(p.stato, { finita: false, valido: true });
    p.lancia('focus');
    await scorri();
    expect(p.aperto()).toBe(false);
    expect(p.POLL.scaduta).toBe(false);
    expect(p.oggiAggiorna).toHaveBeenCalledOnce();
    expect(S).toContain("text:'Accedi',on:{click:function(){riautentica({sessione_finita:true});}}");
  });

  it('download: riprende dopo il codice e dopo un nuovo accesso', async () => {
    const p = pagina();
    const a = p.scarica('/audit/csv', {});
    await scorri();
    await p.conferma();
    await a;
    p.stato.finita = true;
    const b = p.scarica('/audit/csv', {});
    await scorri();
    p.stato.finita = false;
    p.lancia('focus');
    await b;
    expect(p.scaricati).toHaveLength(2);
  });

  it('anteprima della proforma con OTP scaduto per l’orologio della pagina: popup, poi si apre', async () => {
    const p = pagina();
    const apri = vi.fn();
    const anteprima = new Function('S', 'riautentica', 'pf_anteprima_apri', `${blocco('pf_anteprima')}\nreturn pf_anteprima;`)({ otpFino: Date.now() - 1 }, p.riautentica, apri) as (x: unknown) => void;
    anteprima({ task_id: 't' });
    await scorri();
    expect(apri).not.toHaveBeenCalled();
    await p.conferma();
    expect(apri).toHaveBeenCalledOnce();
  });

  it('il codice non finisce in memoria del browser né nell’indirizzo', async () => {
    const p = pagina();
    void rifiuto(p.chiama(...SALVA));
    await scorri();
    await p.conferma();
    expect(p.memoria.setItem).not.toHaveBeenCalled();
    expect(p.location.href + p.location.hash).not.toContain(CODICE);
    expect(p.richieste.filter((r) => r.includes(CODICE))).toEqual([`POST /otp {"codice":"${CODICE}"}`]);
    expect(OTP).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|postMessage|iframe/);
  });
});

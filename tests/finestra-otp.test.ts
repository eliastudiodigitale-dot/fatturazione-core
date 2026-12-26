// Riquadro dell'OTP sopra la pagina (#188) e indirizzo breve del portale. Lato servizio: Keycloak finto e Postgres di prova.
// Lato pagina: le funzioni vere dello script (senza jsdom) su un DOM finto minimo. Nessun browser e nessun Keycloak vero.
import { createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { firma } from '../src/dashboard-auth.js';
import { OTP } from '../src/ui/otp.js';
import { admin, cfgTest, costruisci, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);
afterEach(() => vi.useRealTimers());

const ISSUER = 'https://kc.example.org/realms/p-gestione';
const KC = 'https://kc.example.org';
const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const ENV = { KEYCLOAK_ISSUER: ISSUER, KEYCLOAK_CLIENT_ID: 'gestione', KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova', DASHBOARD_SESSION_SECRET: SEGRETO, DASHBOARD_URL_BASE: URL_BASE };

// ------------------------------------------------------------------ Keycloak finto
const coppia = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...coppia.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64u = (x: object | Buffer) => Buffer.from(Buffer.isBuffer(x) ? x : JSON.stringify(x)).toString('base64url');
const jwt = (claims: object) => {
  const testo = `${b64u({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64u(claims)}`;
  return `${testo}.${b64u(createSign('sha256').update(testo).sign(coppia.privateKey))}`;
};
const adesso = () => Math.floor(Date.now() / 1000);
const claims = (nonce: string, extra: object = {}) => ({ iss: ISSUER, aud: 'gestione', sub: 'sub-owner-1', name: 'Elia Prova', iat: adesso(), exp: adesso() + 300, auth_time: adesso(), acr: 'mfa', amr: ['pwd', 'otp'], nonce, realm_access: { roles: ['owner'] }, ...extra });
const cookie = (eta: number) => `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Elia Prova', email: null, ruoli: ['owner'], business: null, exp: adesso() + 3600, auth_time: adesso() - eta }, SEGRETO)}`;

async function portale() {
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const stato = { token: undefined as undefined | object, giu: false };
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFn = (async (url: string | URL | Request) => {
    const u = String(url);
    if (stato.giu) throw new Error('rete giu');
    if (u === `${ISSUER}/.well-known/openid-configuration`) return json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`, token_endpoint: `${ISSUER}/protocol/openid-connect/token`, jwks_uri: `${ISSUER}/protocol/openid-connect/certs` });
    if (u.endsWith('/certs')) return json({ keys: [jwk] });
    if (u.endsWith('/token')) return stato.token ? json(stato.token) : json({}, 400);
    return json({}, 404);
  }) as unknown as typeof fetch;
  const { app } = await costruisci({ pool, cfg: cfgTest(ENV), dashboard: { fetchFn } });
  return { app, stato };
}
type Portale = Awaited<ReturnType<typeof portale>>;
type Risposta = Awaited<ReturnType<Portale['app']['inject']>>;
const cookieDa = (r: Risposta, nome: string) => [r.headers['set-cookie'] ?? []].flat().find((c) => String(c).startsWith(`${nome}=`))?.toString().split(';')[0];
const unisci = (...c: (string | undefined)[]) => c.filter(Boolean).join('; ');

/** Login dal riquadro e ritorno da Keycloak con i claim dati. */
async function giro({ app, stato }: Portale, sessione: string | undefined, o: { extra?: object; riautentica?: string; prima?: string; query?: (state: string) => string; intestazioni?: Record<string, string> } = {}) {
  const login = await app.inject({ method: 'GET', url: `/dashboard/login?riautentica=${o.riautentica ?? '1'}&finestra=1`, headers: { cookie: unisci(o.prima, sessione) } });
  expect(login.statusCode).toBe(302);
  const dest = new URL(String(login.headers.location));
  stato.token = { id_token: jwt(claims(dest.searchParams.get('nonce')!, o.extra)) };
  const tentativo = cookieDa(login, '__Host-dash_oidc')!;
  const query = o.query?.(dest.searchParams.get('state')!) ?? `code=c1&state=${encodeURIComponent(dest.searchParams.get('state')!)}`;
  const cb = await app.inject({ method: 'GET', url: `/dashboard/callback?${query}`, headers: { ...o.intestazioni, cookie: unisci(tentativo, sessione) } });
  return { dest, tentativo, cb, sessione: cookieDa(cb, '__Host-dash_sess') };
}

function paginaDelRiquadro(r: Risposta, esito: string) {
  const csp = String(r.headers['content-security-policy']);
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("frame-ancestors 'self'");
  expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)![1]!;
  expect(r.body).toContain(`<script nonce="${nonce}">if(window.parent!==window)window.parent.postMessage({tipo:'portale-otp',esito:'${esito}'},window.location.origin);</script>`);
  expect(r.body).not.toContain("'*'");
}

describe('servizio: riautenticazione dentro il riquadro', () => {
  it('rinnovo riuscito: PKCE, state e nonce come sempre, ritorno a /dashboard/otp-fatto che avvisa solo la propria origine', async () => {
    const p = await portale();
    const g = await giro(p, cookie(3600));
    expect(g.dest.origin).toBe(KC);
    for (const k of ['state', 'nonce', 'code_challenge']) expect(g.dest.searchParams.get(k), k).toBeTruthy();
    expect(g.dest.searchParams.get('code_challenge_method')).toBe('S256');
    expect(g.cb.headers.location).toBe('/dashboard/otp-fatto');
    expect(g.sessione).toBeDefined();
    const fatto = await p.app.inject({ method: 'GET', url: '/dashboard/otp-fatto' });
    paginaDelRiquadro(fatto, 'ok');
    const me = (await p.app.inject({ method: 'GET', url: '/dashboard/api/me', headers: { cookie: g.sessione! } })).json();
    expect(me).toMatchObject({ sub: 'sub-owner-1', accesso_origine: KC, otp: { valido: true } });
    await p.app.close();
  });

  it('OTP ancora valido: niente Keycloak, subito la pagina di ritorno; finestra senza riautentica non vale', async () => {
    const { app } = await portale();
    expect((await app.inject({ method: 'GET', url: '/dashboard/login?riautentica=1&finestra=1', headers: { cookie: cookie(10) } })).headers.location).toBe('/dashboard/otp-fatto');
    const normale = await app.inject({ method: 'GET', url: '/dashboard/login?finestra=1' });
    const g = cookieDa(normale, '__Host-dash_oidc')!;
    expect(JSON.parse(Buffer.from(g.split('=')[1]!.split('.')[0]!, 'base64url').toString()) as object).not.toHaveProperty('f');
    await app.close();
  });

  it('sessione di Keycloak scaduta (accesso non rifatto): login completo che resta nel riquadro, con la stessa persona pretesa', async () => {
    const p = await portale();
    const primo = await giro(p, cookie(3600), { extra: { auth_time: adesso() - 3600 } });
    expect(primo.cb.headers.location).toBe('/dashboard/login?riautentica=completa&finestra=1');
    const secondo = await giro(p, cookie(3600), { riautentica: 'completa', prima: primo.tentativo });
    expect(secondo.dest.searchParams.get('prompt')).toBe('login');
    expect(secondo.cb.headers.location).toBe('/dashboard/otp-fatto');
    const altro = await giro(p, undefined, { riautentica: 'completa', prima: primo.tentativo, extra: { sub: 'altra-persona' } });
    expect(altro.cb.statusCode).toBe(403);
    expect(altro.sessione).toBeUndefined();
    await p.app.close();
  });

  it('persona diversa, Keycloak che rifiuta, state sbagliato: pagina «negato» nel riquadro e nessuna sessione nuova', async () => {
    const p = await portale();
    for (const [o, codice] of [
      [{ extra: { sub: 'altra-persona' } }, 403],
      [{ query: (s: string) => `error=access_denied&state=${s}` }, 403],
      [{ query: () => 'code=c1&state=sbagliato' }, 400],
    ] as const) {
      const g = await giro(p, cookie(3600), o);
      expect(g.cb.statusCode).toBe(codice);
      paginaDelRiquadro(g.cb, 'negato');
      expect(g.sessione).toBeUndefined();
    }
    await p.app.close();
  });

  const nelRiquadro = { 'sec-fetch-dest': 'iframe' };

  it('ritorno nel riquadro senza più il cookie di login (scaduto): pagina incorniciabile che avvisa il portale, dove c’è «Riprova»', async () => {
    const { app } = await portale();
    for (let i = 0; i < 7; i++) {
      const r = await app.inject({ method: 'GET', url: '/dashboard/callback?code=c&state=s', headers: nelRiquadro });
      expect(r.statusCode).toBe(400);
      paginaDelRiquadro(r, 'negato');
      expect(r.body).toContain('Richiesta di accesso non valida o scaduta.');
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    // senza l'indicazione del browser resta la pagina intera, che conta per il blocco come prima
    expect((await app.inject({ method: 'GET', url: '/dashboard/callback?code=c&state=s' })).headers['x-frame-options']).toBe('DENY');
    await app.close();
  });

  it('due schede: il ritorno della prima non conta per il blocco, non azzera il cookie e non scambia il codice; la seconda entra', async () => {
    const p = await portale();
    const apri = async () => {
      const r = await p.app.inject({ method: 'GET', url: '/dashboard/login?riautentica=1&finestra=1', headers: { cookie: cookie(3600) } });
      const u = new URL(String(r.headers.location));
      return { state: u.searchParams.get('state')!, nonce: u.searchParams.get('nonce')!, cookie: cookieDa(r, '__Host-dash_oidc')! };
    };
    const prima = await apri();
    const seconda = await apri();
    p.stato.token = { id_token: jwt(claims(seconda.nonce)) };
    const torna = (state: string) => p.app.inject({ method: 'GET', url: `/dashboard/callback?code=c&state=${encodeURIComponent(state)}`, headers: { ...nelRiquadro, cookie: unisci(seconda.cookie, cookie(3600)) } });
    for (let i = 0; i < 7; i++) {
      const r = await torna(prima.state);
      expect(r.statusCode).toBe(400);
      paginaDelRiquadro(r, 'negato');
      expect(r.headers['set-cookie']).toBeUndefined();
      expect(cookieDa(r, '__Host-dash_sess')).toBeUndefined();
    }
    const buona = await torna(seconda.state);
    expect(buona.headers.location).toBe('/dashboard/otp-fatto');
    expect(cookieDa(buona, '__Host-dash_sess')).toBeDefined();
    await p.app.close();
  });

  it.each([
    ['un’altra persona', { extra: { sub: 'altra-persona' } }],
    ['Keycloak che rifiuta', { query: (s: string) => `error=access_denied&state=${s}` }],
  ] as const)('l’intestazione del riquadro non aggira il blocco: %s conta, al sesto tentativo 429', async (_nome, o) => {
    const p = await portale();
    const codici: number[] = [];
    for (let i = 0; i < 6; i++) codici.push((await giro(p, cookie(3600), { ...o, intestazioni: nelRiquadro })).cb.statusCode);
    expect(codici).toEqual([403, 403, 403, 403, 403, 429]);
    // il blocco vale anche per i ritorni senza cookie
    expect((await p.app.inject({ method: 'GET', url: '/dashboard/callback?code=c&state=s', headers: nelRiquadro })).statusCode).toBe(429);
    await p.app.close();
  });

  it('il limite di richieste al minuto vale anche per i ritorni che non contano per il blocco', async () => {
    const { app } = await portale();
    const codici: number[] = [];
    for (let i = 0; i < 11; i++) codici.push((await app.inject({ method: 'GET', url: '/dashboard/callback?code=c&state=s', headers: nelRiquadro })).statusCode);
    expect(codici).toEqual([...Array(10).fill(400), 429]);
    await app.close();
  });

  it('Keycloak giù: pagina «errore» che si può mostrare nel riquadro', async () => {
    const p = await portale();
    p.stato.giu = true;
    const r = await p.app.inject({ method: 'GET', url: '/dashboard/login?riautentica=1&finestra=1', headers: { cookie: cookie(3600) } });
    expect(r.statusCode).toBe(502);
    paginaDelRiquadro(r, 'errore');
    await p.app.close();
  });
});

describe('servizio: cornici e indirizzo breve', () => {
  it('solo la pagina di ritorno si incornicia (dal portale); il portale incornicia solo sé e il servizio di accesso', async () => {
    const p = await portale();
    const h = { cookie: cookie(10) };
    const pagina = await p.app.inject({ method: 'GET', url: '/dashboard', headers: h });
    const csp = String(pagina.headers['content-security-policy']);
    expect(csp).toContain(`frame-src 'self' ${KC};`);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(pagina.headers['x-frame-options']).toBe('DENY');
    for (const url of ['/', '/dashboard/', '/dashboard/login', '/dashboard/login?riautentica=1', '/dashboard/callback?error=x', '/dashboard/non-esiste']) {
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
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};

class Nodo {
  figli: Nodo[] = [];
  attrs = new Map<string, string>();
  ascolti: Record<string, (() => void)[]> = {};
  testo = '';
  isConnected = true;
  className = '';
  contentWindow = {};
  fuoco = 0;
  nodeType = 1;
  constructor(public tag: string) {}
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
  addEventListener(t: string, f: () => void) {
    (this.ascolti[t] ??= []).push(f);
  }
  dispatch(t: string) {
    for (const f of this.ascolti[t] ?? []) f();
  }
  focus() {
    this.fuoco++;
  }
  tutti(tag: string): Nodo[] {
    return [...(this.tag === tag ? [this] : []), ...this.figli.flatMap((f) => f.tutti(tag))];
  }
}

const DATI = { codice: 'otp_richiesto', rifai_login: true, otp_richiesto: true, url_login: '/dashboard/login?riautentica=1' };
const risposta = (status: number, corpo: unknown) => ({ status, ok: status < 300, json: () => Promise.resolve(corpo) });
const scorri = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** La pagina finta: `valido` dice se il codice è stato accettato (lo decide il finto servizio). */
function pagina() {
  const stato = { valido: false, sub: 'sub-owner-1', rifiutaSempre: false, sessioneScaduta: false };
  const richieste: string[] = [];
  const eventi: Record<string, ((e?: unknown) => void)[]> = {};
  const ascolta = (t: string, f: (e?: unknown) => void) => void (eventi[t] ??= []).push(f);
  const otp = new Nodo('div');
  otp.setAttribute('id', 'otp');
  otp.hidden = true;
  const conId = (id: string) => {
    const n = new Nodo('div');
    n.setAttribute('id', id);
    return n;
  };
  const app = conId('app');
  const modale = conId('modale');
  const annuncio = conId('annuncio');
  const scritto = new Nodo('input');
  modale.appendChild(scritto);
  const document = { hidden: false, activeElement: scritto, body: { children: [app, modale, otp, annuncio] }, createElement: (t: string) => new Nodo(t), createTextNode: (t: string) => Object.assign(new Nodo('#t'), { testo: t }), addEventListener: ascolta };
  const location = { origin: URL_BASE, href: '', hash: '#/impostazioni', reload: vi.fn() };
  const fetchFinto = vi.fn((url: string, o: { method: string; body?: string }) => {
    richieste.push(`${o.method} ${url.replace('/dashboard/api', '')}${o.body ? ` ${o.body}` : ''}`);
    if (stato.sessioneScaduta) return Promise.resolve(risposta(401, { errore: 'sessione scaduta o assente' }));
    if (url.endsWith('/me')) return Promise.resolve(risposta(200, { sub: stato.sub, accesso_origine: KC, otp: { attivo: true, valido: stato.valido, residuo_s: 290 } }));
    return Promise.resolve(stato.valido && !stato.rifiutaSempre ? risposta(200, { fatto: true }) : risposta(401, DATI));
  });
  const S2 = { me: { sub: 'sub-owner-1', accesso_origine: KC }, otpFino: 0 as number | null, oggiVivo: false };
  const amb = {
    S: S2,
    document,
    location,
    fetch: fetchFinto,
    window: { addEventListener: ascolta },
    $: (sel: string) => (sel === '#otp' ? otp : null),
    chiudiPop: () => undefined,
    salvaRitorno: vi.fn(),
    annuncia: () => undefined,
    aggiornaBadge: () => undefined,
  };
  const f = new Function(...Object.keys(amb), `'use strict';${blocco('T')}\n${blocco('add')}\n${blocco('E')}\n${blocco('chiama')}\n${blocco('riautentica')}\n${OTP}\nreturn {chiama:chiama};`)(...Object.values(amb)) as {
    chiama: (m: string, p: string, b?: unknown, o?: unknown) => Promise<unknown>;
  };
  const iframe = () => otp.tutti('iframe')[0]!;
  const messaggio = (esito: string, o: { origine?: string; sorgente?: unknown; tipo?: string } = {}) => {
    for (const fn of eventi.message ?? []) fn({ data: { tipo: o.tipo ?? 'portale-otp', esito }, origin: o.origine ?? URL_BASE, source: o.sorgente ?? iframe().contentWindow });
  };
  const bottone = (testo: string) => [...otp.tutti('button'), ...otp.tutti('a')].find((b) => b.textContent === testo)!;
  return { ...f, stato, richieste, otp, app, modale, annuncio, scritto, location, iframe, messaggio, bottone, amb, document, eventi, S: S2 };
}
const SALVA = ['PUT', '/impostazioni/variabili', { valore: 'segreto-digitato' }] as const;

describe('pagina: riquadro sopra la pagina', () => {
  it('apre un solo riquadro con il servizio di accesso, lascia la pagina com’è (inerte) e riprende l’azione una volta sola', async () => {
    const p = pagina();
    const a = p.chiama(...SALVA);
    const b = p.chiama('GET', '/ticket');
    await scorri();
    expect(p.otp.hidden).toBe(false);
    expect(p.otp.tutti('iframe')).toHaveLength(1);
    expect(p.iframe().getAttribute('src')).toBe('/dashboard/login?riautentica=1&finestra=1');
    expect(p.iframe().getAttribute('title')).toContain('Codice OTP');
    expect([p.app, p.modale, p.annuncio].map((n) => n.getAttribute('inert'))).toEqual(['', '', null]);
    expect(p.modale.figli).toEqual([p.scritto]);
    p.stato.valido = true;
    p.messaggio('ok');
    p.messaggio('ok');
    await expect(Promise.all([a, b])).resolves.toEqual([{ fatto: true }, { fatto: true }]);
    expect(p.richieste.filter((r) => r.startsWith('PUT'))).toEqual(Array(2).fill('PUT /impostazioni/variabili {"valore":"segreto-digitato"}'));
    expect(p.otp.hidden).toBe(true);
    expect(p.otp.tutti('iframe')).toHaveLength(0);
    expect(p.app.getAttribute('inert')).toBeNull();
    expect(p.scritto.fuoco).toBe(1);
  });

  it('messaggi da un’altra origine, un’altra finestra o di altro tipo non contano; da Keycloak vale solo «chiudi»', async () => {
    const p = pagina();
    const a = p.chiama(...SALVA);
    const esito = expect(a).rejects.toMatchObject({ annullataOtp: true });
    await scorri();
    p.stato.valido = true;
    p.messaggio('ok', { origine: 'https://altro.example.org' });
    p.messaggio('ok', { sorgente: {} });
    p.messaggio('ok', { tipo: 'altro' });
    p.messaggio('ok', { origine: KC });
    p.messaggio('chiudi');
    p.messaggio('chiudi', { origine: 'https://altro.example.org' });
    await scorri();
    expect(p.otp.hidden).toBe(false);
    expect(p.richieste).toHaveLength(1);
    p.messaggio('chiudi', { origine: KC });
    await esito;
    expect(p.richieste).toHaveLength(1);
  });

  it('«ok» senza codice accettato (decide /me): il riquadro resta; accesso negato: errore e «Riprova»', async () => {
    const p = pagina();
    void p.chiama(...SALVA).catch(() => undefined);
    await scorri();
    p.messaggio('ok');
    await scorri();
    expect(p.otp.hidden).toBe(false);
    expect(p.otp.textContent).toContain('Il codice non risulta accettato');
    p.messaggio('negato');
    expect(p.otp.textContent).toContain('Accesso non riuscito.');
    expect(p.bottone('Riprova').hidden).toBe(false);
    p.bottone('Riprova').dispatch('click');
    expect(p.bottone('Riprova').hidden).toBe(true);
    expect(p.richieste.filter((r) => r.startsWith('PUT'))).toHaveLength(1);
  });

  it('entra un’altra persona: nessuna ripresa a suo nome, la pagina si ricarica', async () => {
    const p = pagina();
    const a = expect(p.chiama(...SALVA)).rejects.toMatchObject({ annullataOtp: true });
    await scorri();
    Object.assign(p.stato, { valido: true, sub: 'altra-persona' });
    p.messaggio('ok');
    await a;
    expect(p.location.reload).toHaveBeenCalledOnce();
    expect(p.richieste.filter((r) => r.startsWith('PUT'))).toHaveLength(1);
  });

  it('riquadro che non si carica: dopo 10 secondi indica il collegamento, che apre il flusso di oggi', async () => {
    vi.useFakeTimers();
    const p = pagina();
    void p.chiama(...SALVA).catch(() => undefined);
    await scorri();
    expect(p.bottone('Apri nella pagina').getAttribute('href')).toBe('/dashboard/login?riautentica=1');
    vi.advanceTimersByTime(9_999);
    expect(p.otp.textContent).not.toContain('non si carica');
    vi.advanceTimersByTime(1);
    expect(p.otp.textContent).toContain('Il riquadro non si carica');
    p.bottone('Apri nella pagina').dispatch('click');
    expect(p.amb.salvaRitorno).toHaveBeenCalledOnce();
  });

  it('riquadro caricato: il fuoco va dentro e nessun errore di attesa', async () => {
    vi.useFakeTimers();
    const p = pagina();
    void p.chiama(...SALVA).catch(() => undefined);
    await scorri();
    p.iframe().dispatch('load');
    vi.advanceTimersByTime(60_000);
    // "load" arriva anche per un riquadro rifiutato: l'indicazione accanto al collegamento resta sempre
    expect(p.otp.textContent).toContain('Se il riquadro resta vuoto, apri nella pagina.');
    expect(p.iframe().fuoco).toBe(1);
    expect(p.otp.textContent).not.toContain('non si carica');
  });

  it('«Annulla»: l’azione non parte, senza rimandi al login', async () => {
    const p = pagina();
    const errore = p.chiama(...SALVA).catch((e: unknown) => e);
    await scorri();
    p.bottone('Annulla').dispatch('click');
    expect(await errore).toMatchObject({ annullataOtp: true, status: 401, message: 'Serve il codice OTP: azione non eseguita.' });
    expect((await errore) as object).not.toHaveProperty('dati');
    expect(p.location.href).toBe('');
    expect(p.richieste).toHaveLength(1);
  });

  it('rifiutata anche dopo il codice: errore, niente secondo riquadro né altri tentativi', async () => {
    const p = pagina();
    const errore = p.chiama(...SALVA).catch((e: unknown) => e);
    await scorri();
    Object.assign(p.stato, { valido: true, rifiutaSempre: true });
    p.messaggio('ok');
    expect(await errore).toMatchObject({ status: 401 });
    expect(p.otp.hidden).toBe(true);
    expect(p.richieste.filter((r) => r.startsWith('PUT'))).toHaveLength(2);
  });

  it('richieste di contorno: nessun riquadro; sessione del portale scaduta: login di sempre', async () => {
    const p = pagina();
    await expect(p.chiama('GET', '/avvisi', undefined, { sfondo: true })).rejects.toMatchObject({ dati: DATI });
    expect(p.otp.hidden).toBe(true);
    p.stato.sessioneScaduta = true;
    await expect(p.chiama(...SALVA)).rejects.toThrow('sessione scaduta');
    expect(p.location.href).toBe('/dashboard/login');
    expect(p.otp.hidden).toBe(true);
  });

  it('codice inserito altrove: tornando sulla scheda il riquadro si chiude e l’azione riprende', async () => {
    const p = pagina();
    const a = p.chiama(...SALVA);
    await scorri();
    for (const f of p.eventi.visibilitychange!) f();
    await scorri();
    expect(p.otp.hidden).toBe(false);
    expect(p.otp.textContent).not.toContain('non risulta accettato');
    p.stato.valido = true;
    for (const f of p.eventi.visibilitychange!) f();
    await expect(a).resolves.toEqual({ fatto: true });
  });

  it('url_login esterno o mancante: nel riquadro e nel collegamento va solo quello del portale', async () => {
    for (const url_login of ['https://altro.example.net/login', '//altro.example.net', 'javascript:alert(1)', undefined]) {
      const p = pagina();
      p.amb.fetch.mockImplementationOnce(() => Promise.resolve(risposta(401, { ...DATI, url_login })));
      void p.chiama(...SALVA).catch(() => undefined);
      await scorri();
      expect(p.iframe().getAttribute('src'), String(url_login)).toBe('/dashboard/login?riautentica=1&finestra=1');
      expect(p.bottone('Apri nella pagina').getAttribute('href')).toBe('/dashboard/login?riautentica=1');
    }
  });

  it('nessun dato dell’azione finisce nella memoria del browser', () => {
    expect(OTP).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
  });
});

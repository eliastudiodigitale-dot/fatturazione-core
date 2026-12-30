// Login della dashboard con Keycloak (OpenID Connect, code flow + PKCE, client riservato) senza dipendenze nuove.
// Segreti solo da variabili d'ambiente (KEYCLOAK_CLIENT_SECRET, DASHBOARD_SESSION_SECRET): mai nei log né nelle risposte.
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify, type JsonWebKey } from 'node:crypto';
import type { DashboardConfig } from './config.js';
import type { Ambito } from './sql.js';

export type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const RUOLI: Ruolo[] = ['owner', 'amministrazione', 'assistenza'];

export interface Sessione {
  sub: string;
  nome: string;
  email: string | null;
  ruoli: Ruolo[];
  /** Attività visibili; null = tutte (solo owner). */
  business: string[] | null;
  /** Scadenza in secondi Unix. */
  exp: number;
  /** Livello di autenticazione, metodi e momento dell'accesso (secondi Unix) dichiarati da Keycloak (#54.5). Assenti nelle sessioni locali di prova. */
  acr?: string;
  amr?: string[];
  auth_time?: number;
  /** Identificativo casuale della sessione, nuovo a ogni login (e a ogni OTP rifatto): un cookie di sessione non sopravvive a un nuovo accesso (niente session fixation). */
  sid?: string;
  /** `preferred_username` di Keycloak: serve al popup dell'OTP (#213). Sta solo nel cookie firmato: mai nei log, in /me o nel DB (#76). */
  utente?: string;
  /** Identificativo casuale della «famiglia» di cookie: nuovo a ogni accesso completo, conservato dai rinnovi col popup. */
  origine?: string;
}

export const DURATA_SESSIONE_S = 8 * 3600;
const DURATA_LOGIN_S = 600;
/** Un accesso (auth_time) non può essere più vecchio della durata della sessione: lo stesso valore va a Keycloak come max_age. */
export const MAX_AGE_ACCESSO_S = DURATA_SESSIONE_S;
/** Tolleranza sull'orologio di Keycloak per un auth_time "nel futuro". */
const TOLLERANZA_ORARIO_S = 300;

/**
 * Accesso completo (prompt=login&max_age=0, password e OTP). Il rinnovo con il solo OTP lo fa il popup del portale (#213), senza lasciare la pagina.
 */
export const URL_RIAUTENTICAZIONE = '/dashboard/login?riautentica=completa';

/** Finestra dell'OTP (#112): ogni operazione del portale chiede che l'OTP di Keycloak sia stato inserito negli ultimi 5 minuti. Solo costante nel codice, nessuna variabile. */
export const FINESTRA_OTP_MINUTI = 5;
/** Alla riautenticazione il nuovo auth_time deve essere di pochi istanti fa (Keycloak lo aggiorna quando rifà l'accesso): altrimenti è un accesso vecchio riproposto e si rifiuta. */
export const ETA_MASSIMA_RIAUTENTICAZIONE_S = 120;

export interface RispostaRifaiLogin {
  stato: 401;
  corpo: { errore: string; rifai_login: true; url_login: string; codice?: 'otp_richiesto'; otp_richiesto?: true };
}
/**
 * Conferma dell'accesso recente per le azioni sensibili (segreti, archiviazione): undefined se l'accesso è più recente di `minuti`,
 * altrimenti la risposta 401 da inviare. Senza auth_time (sessione senza MFA verificata) l'accesso conta come non recente.
 * Uso: `const r = richiediAccessoRecente(req.sessione!); if (r) return reply.code(r.stato).send(r.corpo);`
 */
export function richiediAccessoRecente(s: Sessione, minuti = 15, oraMs = Date.now()): RispostaRifaiLogin | undefined {
  const t = s.auth_time;
  if (typeof t === 'number' && Number.isFinite(t) && Math.floor(oraMs / 1000) - t <= minuti * 60) return undefined;
  return { stato: 401, corpo: { errore: 'conferma di nuovo l\u2019accesso', rifai_login: true, url_login: URL_RIAUTENTICAZIONE } };
}

/**
 * OTP step-up (#112): undefined se l'ultima autenticazione con OTP (auth_time del token Keycloak, che nel nostro flusso è sempre con secondo fattore: acr e amr
 * sono verificati al login) è più recente di FINESTRA_OTP_MINUTI, altrimenti la risposta 401 `otp_richiesto` da inviare. Senza auth_time non è recente.
 * Il corpo mantiene `rifai_login` e `url_login`: il portale lo tratta come ogni altra riautenticazione.
 */
export function richiediOtpRecente(s: Sessione, oraMs = Date.now()): RispostaRifaiLogin | undefined {
  if (richiediAccessoRecente(s, FINESTRA_OTP_MINUTI, oraMs) === undefined) return undefined;
  return { stato: 401, corpo: { errore: 'inserisci di nuovo il codice OTP', codice: 'otp_richiesto', otp_richiesto: true, rifai_login: true, url_login: URL_RIAUTENTICAZIONE } };
}

/** Stato dell'OTP per il portale (rotta /me): se è ancora valido e per quanti secondi. */
export function statoOtp(s: Sessione, oraMs = Date.now()): { valido: boolean; residuo_s: number } {
  const t = s.auth_time;
  if (typeof t !== 'number' || !Number.isFinite(t)) return { valido: false, residuo_s: 0 };
  const residuo = FINESTRA_OTP_MINUTI * 60 - (Math.floor(oraMs / 1000) - t);
  return residuo >= 0 ? { valido: true, residuo_s: residuo } : { valido: false, residuo_s: 0 };
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const daB64u = (s: string) => Buffer.from(s, 'base64url');

/** Valore firmato HMAC-SHA256: `<json base64url>.<firma>`. Il contenuto è leggibile ma non modificabile. */
export function firma(contenuto: object, segreto: string): string {
  const corpo = b64u(JSON.stringify(contenuto));
  return `${corpo}.${b64u(createHmac('sha256', segreto).update(corpo).digest())}`;
}
export function apri<T extends { exp: number }>(valore: string | undefined, segreto: string, oraMs = Date.now()): T | undefined {
  if (!valore) return undefined;
  const [corpo, f, resto] = valore.split('.');
  if (!corpo || !f || resto !== undefined) return undefined;
  const atteso = createHmac('sha256', segreto).update(corpo).digest();
  const dato = daB64u(f);
  if (dato.length !== atteso.length || !timingSafeEqual(dato, atteso)) return undefined;
  try {
    const x = JSON.parse(daB64u(corpo).toString('utf8')) as T;
    return typeof x.exp === 'number' && x.exp * 1000 > oraMs ? x : undefined;
  } catch {
    return undefined;
  }
}

/** Nomi di base dei cookie del portale. Il nome vero lo dà `nomeCookie` (con https ha il prefisso `__Host-`). */
export const COOKIE_SESSIONE = 'dash_sess';
export const COOKIE_LOGIN = 'dash_oidc';
/** Segno di «Esci», senza dati: finché c'è, /dashboard/login chiede password e OTP; lo toglie il primo accesso riuscito. */
export const COOKIE_USCITO = 'dash_uscito';

/**
 * Nome del cookie. Con https (produzione) ha il prefisso `__Host-`: il browser lo accetta solo con Secure, Path=/ e senza Domain, e lo rifiuta se lo imposta
 * un altro sottodominio (nessun "cookie tossing" da gazzolaelia.it). Con http (solo la prova locale su 127.0.0.1) resta il nome semplice: `__Host-` non
 * funziona senza Secure.
 */
export function nomeCookie(base: string, sicuro: boolean): string {
  return sicuro ? `__Host-${base}` : base;
}

export function leggiCookie(intestazione: string | undefined, base: string, sicuro: boolean): string | undefined {
  const nome = nomeCookie(base, sicuro);
  for (const parte of (intestazione ?? '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) return parte.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * Riga Set-Cookie. Un'unica funzione per nome e attributi: con https `__Host-<base>`, Path=/, Secure, niente Domain; con http `<base>` e Path=/dashboard.
 * Sempre HttpOnly e SameSite=Lax (Lax serve al ritorno da Keycloak, che è una navigazione GET).
 */
export function impostaCookie(base: string, valore: string, o: { maxAgeS: number; sicuro: boolean }): string {
  return `${nomeCookie(base, o.sicuro)}=${valore}; Path=${o.sicuro ? '/' : '/dashboard'}; HttpOnly; SameSite=Lax; Max-Age=${o.maxAgeS}${o.sicuro ? '; Secure' : ''}`;
}

/** Cosa può vedere una sessione: owner tutto; amministrazione vede importi, assistenza no; gli altri solo le proprie attività. */
/** Cosa può fare chi è entrato (#46): il portale è operativo, ma ogni ruolo scrive solo nelle sezioni che gli competono. */
export interface Permessi {
  /** Assegnare, cambiare stato, rispondere e aprire ticket. */
  ticketScrive: boolean;
  /** Note, attività, contatti. */
  crmScrive: boolean;
  /** Anagrafica cliente (scrive su ClickUp), piano SLA, trattative. */
  crmAnagrafica: boolean;
  /** Sezione Fatturazione (importi). */
  fatture: boolean;
  /** Sezione Impostazioni (SLA e altre regole che cambiano nel tempo). */
  impostazioni: boolean;
  /** Impostazioni > Business, Variabili, Fatturazione, CRM; utenti e registro accessi (audit): solo owner (#58 D15). */
  impostazioniBusiness: boolean;
  impostazioniVariabili: boolean;
  impostazioniFatturazione: boolean;
  impostazioniCrm: boolean;
  utenti: boolean;
  audit: boolean;
  /** Centro avvisi (campanella e pagina Avvisi, #101, #102): solo owner. */
  avvisi: boolean;
  /** Proforme da approvare (flusso proforme, #103): solo owner, come l'approvazione su Telegram (#77). */
  proforme: boolean;
  /** Emettere e modificare documenti di fatturazione. */
  fattureScrive: boolean;
  /** Segnare e correggere i pagamenti delle fatture. */
  fatturePagamenti: boolean;
}
export function permessiDiSessione(s: Sessione): Permessi {
  const o = s.ruoli.includes('owner');
  const am = s.ruoli.includes('amministrazione');
  const as = s.ruoli.includes('assistenza');
  return {
    ticketScrive: o || as, crmScrive: o || am || as, crmAnagrafica: o || am, fatture: o || am, impostazioni: o,
    impostazioniBusiness: o, impostazioniVariabili: o, impostazioniFatturazione: o, impostazioniCrm: o, utenti: o, audit: o, avvisi: o, proforme: o,
    fattureScrive: o || am, fatturePagamenti: o || am,
  };
}

export function ambitoDiSessione(s: Sessione): Ambito {
  return { business: s.ruoli.includes('owner') ? null : (s.business ?? []), soldi: s.ruoli.includes('owner') || s.ruoli.includes('amministrazione'), utente: s.sub };
}

// ------------------------------------------------------------------ OpenID Connect

interface Scoperta {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}
type Jwk = JsonWebKey & { kid?: string };

export type CodiceRifiuto = 'mfa_mancante' | 'ruolo_mancante';

export class ErroreLogin extends Error {
  constructor(
    message: string,
    /** Solo per i rifiuti che meritano un avviso (#54.5). */
    readonly codice?: CodiceRifiuto,
    /** Chi ha provato ad entrare (token già verificato): niente email. */
    readonly soggetto?: { sub: string; nome: string; ruolo: string },
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * Guasto di Keycloak o della rete (non dipende da chi tenta l'accesso): risposte 5xx/429, timeout, risposta illeggibile,
 * configurazione di scoperta errata. Non conta per il blocco dell'IP.
 */
export class ErroreServizioLogin extends ErroreLogin {}

/** Esito di un codice OTP mandato a Keycloak dal popup (#213). I guasti sono `ErroreServizioLogin`. */
export type EsitoOtp = 'ok' | 'errato' | 'altro_utente' | 'client_rifiutato';
/** Tempo complessivo per scoperta, chiavi, token e controlli; più al massimo TEMPO_CHIUSURA_MS per chiudere la sessione: sotto i 20 s del browser. */
export const TEMPO_OTP_MS = 15_000;
export const TEMPO_CHIUSURA_MS = 3_000;

export interface Oidc {
  /** `completa`: prompt=login&max_age=0, per far rifare tutto l'accesso (password e OTP): ogni riautenticazione via Keycloak. */
  urlLogin(p: { stato: string; nonce: string; challenge: string; redirectUri: string; completa?: boolean }): Promise<string>;
  /**
   * Scambia il codice e restituisce la sessione già verificata. `riautentica`: l'accesso deve essere appena rifatto (auth_time di pochi istanti fa, #112).
   * `refresh` (se Keycloak lo dà) serve solo a chiudere la sessione con «Esci»: resta nel servizio, mai in cookie, log o risposte.
   */
  completaLogin(p: { code: string; verifier: string; nonce: string; redirectUri: string; riautentica?: boolean }): Promise<{ sessione: Sessione; refresh?: string }>;
  /**
   * Prova un codice OTP con il client riservato del popup (direct grant: utente e OTP, senza password), controlla che la persona sia `sub` e chiude
   * subito la sessione Keycloak appena nata (`nonChiusa` se non ci riesce). I token non escono mai da qui.
   */
  verificaOtp(p: { utente: string; sub: string; codice: string; nonChiusa?: () => void }): Promise<EsitoOtp>;
  /** Chiude su Keycloak, col client del portale, la sessione di quel refresh token: un solo tentativo. Falso se non riesce; non lancia mai. */
  chiudiAccesso(refresh: string): Promise<boolean>;
}

const aggiungiPrefisso = (a: string[]) => a.map((x) => x.trim().toLowerCase()).filter((x) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(x));

export function creaOidc(cfg: DashboardConfig, o: { fetchFn?: typeof fetch; ora?: () => number } = {}): Oidc {
  const f = o.fetchFn ?? fetch;
  const ora = o.ora ?? Date.now;
  let scoperta: { v: Scoperta; fino: number } | undefined;
  let chiavi: { v: Jwk[]; fino: number; ultimoAggiornamento: number } | undefined;

  /** Il corpo dell'errore dice invalid_client (solo il codice dell'errore è letto, mai riportato nei messaggi). */
  async function clienteRifiutato(r: Response): Promise<boolean> {
    try {
      return ((await r.json()) as { error?: unknown }).error === 'invalid_client';
    } catch {
      return false;
    }
  }

  async function json<T>(url: string, init?: RequestInit): Promise<T> {
    let r: Response;
    try {
      r = await f(url, { ...init, signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      throw new ErroreServizioLogin(`Keycloak non raggiungibile (${(e as Error).name})`);
    }
    // 5xx e 429 sono guasti di Keycloak; anche 401 e invalid_client (client del portale rifiutato: segreto o configurazione errati, #58) non dipendono
    // da chi tenta l'accesso. Gli altri errori (es. 400 invalid_grant su un codice sbagliato) sono colpa di chi tenta e contano per il blocco.
    if (!r.ok) {
      const guasto = r.status >= 500 || r.status === 429 || r.status === 401 || (await clienteRifiutato(r));
      throw new (guasto ? ErroreServizioLogin : ErroreLogin)(`Keycloak ha risposto ${r.status}`);
    }
    try {
      return (await r.json()) as T;
    } catch {
      throw new ErroreServizioLogin('risposta di Keycloak illeggibile');
    }
  }

  async function scopri(): Promise<Scoperta> {
    if (scoperta && scoperta.fino > ora()) return scoperta.v;
    const v = await json<Scoperta>(`${cfg.issuer}/.well-known/openid-configuration`);
    if (v.issuer !== cfg.issuer) throw new ErroreServizioLogin('issuer di Keycloak diverso da KEYCLOAK_ISSUER');
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) if (typeof v[k] !== 'string' || !v[k].startsWith('https://') && !v[k].startsWith('http://localhost')) throw new ErroreServizioLogin('configurazione Keycloak incompleta');
    scoperta = { v, fino: ora() + 3600_000 };
    return v;
  }

  async function chiaveDi(kid: string | undefined): Promise<Jwk> {
    const trova = (ks: Jwk[]) => ks.find((k) => k.kty === 'RSA' && (!kid || k.kid === kid) && (!('use' in k) || (k as { use?: string }).use !== 'enc'));
    if (chiavi && chiavi.fino > ora()) {
      const k = trova(chiavi.v);
      if (k) return k;
      // Chiave ruotata: si riscarica, ma al massimo una volta al minuto.
      if (ora() - chiavi.ultimoAggiornamento < 60_000) throw new ErroreLogin('chiave di firma sconosciuta');
    }
    const s = await scopri();
    const r = await json<{ keys: Jwk[] }>(s.jwks_uri);
    chiavi = { v: r.keys, fino: ora() + 600_000, ultimoAggiornamento: ora() };
    const k = trova(r.keys);
    if (!k) throw new ErroreLogin('chiave di firma sconosciuta');
    return k;
  }

  /** Forma, algoritmo RS256 e firma di un JWT del realm; restituisce i claim, ancora da controllare. */
  async function verificaFirma(token: string): Promise<Record<string, unknown>> {
    const parti = token.split('.');
    if (parti.length !== 3) throw new ErroreLogin('token non valido');
    const [h, c, sig] = parti as [string, string, string];
    let intestazione: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    try {
      intestazione = JSON.parse(daB64u(h).toString('utf8'));
      claims = JSON.parse(daB64u(c).toString('utf8'));
    } catch {
      throw new ErroreLogin('token non valido');
    }
    if (intestazione.alg !== 'RS256') throw new ErroreLogin('algoritmo non ammesso');
    const jwk = await chiaveDi(intestazione.kid);
    const chiave = createPublicKey({ key: jwk, format: 'jwk' });
    if (!verify('sha256', Buffer.from(`${h}.${c}`), chiave, daB64u(sig))) throw new ErroreLogin('firma non valida');
    return claims;
  }

  /** Verifica firma RS256, emittente, destinatario, scadenza e nonce di un ID token. */
  async function verificaIdToken(token: string, nonce: string): Promise<Record<string, unknown>> {
    const claims = await verificaFirma(token);
    const adesso = Math.floor(ora() / 1000);
    if (claims.iss !== cfg.issuer) throw new ErroreLogin('emittente non valido');
    const aud = Array.isArray(claims.aud) ? (claims.aud as unknown[]) : [claims.aud];
    if (!aud.includes(cfg.clientId)) throw new ErroreLogin('destinatario non valido');
    if (aud.length > 1 && claims.azp !== cfg.clientId) throw new ErroreLogin('azp non valido');
    if (typeof claims.exp !== 'number' || claims.exp + 60 < adesso) throw new ErroreLogin('token scaduto');
    if (typeof claims.iat === 'number' && claims.iat > adesso + 300) throw new ErroreLogin('token emesso nel futuro');
    if (claims.nonce !== nonce) throw new ErroreLogin('nonce non valido');
    if (typeof claims.sub !== 'string' || !claims.sub) throw new ErroreLogin('token senza soggetto');
    return claims;
  }

  function sessioneDaClaims(claims: Record<string, unknown>, riautentica = false): Sessione {
    const realm = (claims.realm_access as { roles?: unknown } | undefined)?.roles;
    const client = (claims.resource_access as Record<string, { roles?: unknown }> | undefined)?.[cfg.clientId]?.roles;
    const tutti = [...(Array.isArray(realm) ? realm : []), ...(Array.isArray(client) ? client : [])].map(String);
    const ruoli = RUOLI.filter((r) => tutti.includes(r));
    const nome = String(claims.name ?? claims.preferred_username ?? claims.email ?? 'utente').slice(0, 120);
    const soggetto = { sub: String(claims.sub), nome, ruolo: ruoli.join(',') || 'nessuno' };

    // MFA (#54.5): livello di autenticazione richiesto, almeno un metodo ammesso, accesso non più vecchio di max_age. Il primo che manca rifiuta.
    const adesso = Math.floor(ora() / 1000);
    const amr = Array.isArray(claims.amr) ? (claims.amr as unknown[]).filter((x): x is string => typeof x === 'string') : [];
    if (claims.acr !== cfg.acrRichiesto) throw new ErroreLogin('mfa mancante', 'mfa_mancante', soggetto);
    if (!amr.some((m) => cfg.amrAmmessi.includes(m.toLowerCase()))) throw new ErroreLogin('mfa mancante', 'mfa_mancante', soggetto);
    const authTime = claims.auth_time;
    if (typeof authTime !== 'number' || !Number.isFinite(authTime) || adesso - authTime > MAX_AGE_ACCESSO_S) throw new ErroreLogin('mfa mancante', 'mfa_mancante', soggetto);
    if (authTime > adesso + TOLLERANZA_ORARIO_S) throw new ErroreLogin('auth_time nel futuro');
    // Riautenticazione (#112): Keycloak rifà l'accesso e aggiorna auth_time; uno più vecchio vuol dire che non è stato rifatto.
    if (riautentica && adesso - authTime > ETA_MASSIMA_RIAUTENTICAZIONE_S) throw new ErroreLogin('otp non rifatto', 'mfa_mancante', soggetto);

    if (ruoli.length === 0) throw new ErroreLogin('nessun ruolo della dashboard assegnato', 'ruolo_mancante', soggetto);
    const grezzo = claims[cfg.claimBusiness];
    const business = aggiungiPrefisso(Array.isArray(grezzo) ? grezzo.map(String) : typeof grezzo === 'string' ? grezzo.split(',') : []);
    if (!ruoli.includes('owner') && business.length === 0) throw new ErroreLogin('nessuna attività assegnata', 'ruolo_mancante', soggetto);
    return {
      sub: soggetto.sub,
      nome,
      email: typeof claims.email === 'string' ? claims.email.slice(0, 254) : null,
      ruoli,
      business: ruoli.includes('owner') ? null : business,
      // Dopo un accesso completo la sessione dura 8 ore intere (#58 D11); il popup dell'OTP non la allunga mai.
      exp: adesso + DURATA_SESSIONE_S,
      acr: String(claims.acr),
      amr,
      auth_time: authTime,
      sid: randomBytes(16).toString('base64url'),
      ...(typeof claims.preferred_username === 'string' && claims.preferred_username.length >= 1 && claims.preferred_username.length <= 255 ? { utente: claims.preferred_username } : {}),
      origine: randomBytes(16).toString('base64url'),
    };
  }

  /** Chiude una sessione di Keycloak col suo refresh token (codice OTP, «Esci»): un tentativo, 204 atteso. Falso se non riesce. */
  async function chiudiSessione(x: { fine: string | undefined; refresh: string | undefined }, intestazioni: Record<string, string>): Promise<boolean> {
    const { fine, refresh } = x;
    if (!fine || !refresh || !(fine.startsWith('https://') || fine.startsWith('http://localhost'))) return false;
    const limite = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const scaduto = new Promise<false>((ok) => {
      timer = setTimeout(() => {
        limite.abort();
        ok(false);
      }, TEMPO_CHIUSURA_MS);
    });
    try {
      const chiusa = f(fine, { method: 'POST', headers: intestazioni, body: new URLSearchParams({ refresh_token: refresh }), signal: limite.signal, redirect: 'error' }).then(
        (r) => r.status === 204,
        () => false,
      );
      return await Promise.race([chiusa, scaduto]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async urlLogin(p) {
      const s = await scopri();
      const q = new URLSearchParams({
        response_type: 'code',
        client_id: cfg.clientId,
        redirect_uri: p.redirectUri,
        scope: 'openid profile email',
        state: p.stato,
        nonce: p.nonce,
        code_challenge: p.challenge,
        code_challenge_method: 'S256',
        acr_values: cfg.acrRichiesto,
        max_age: p.completa ? '0' : String(MAX_AGE_ACCESSO_S),
      });
      if (p.completa) q.set('prompt', 'login');
      return `${s.authorization_endpoint}?${q}`;
    },
    async completaLogin(p) {
      const s = await scopri();
      const corpo = new URLSearchParams({ grant_type: 'authorization_code', code: p.code, redirect_uri: p.redirectUri, code_verifier: p.verifier });
      const base = Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString('base64');
      const r = await json<{ id_token?: string; refresh_token?: unknown }>(s.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${base}` },
        body: corpo,
      });
      if (!r.id_token) throw new ErroreLogin('Keycloak non ha restituito un ID token');
      const sessione = sessioneDaClaims(await verificaIdToken(r.id_token, p.nonce), p.riautentica === true);
      return { sessione, ...(typeof r.refresh_token === 'string' && r.refresh_token ? { refresh: r.refresh_token } : {}) };
    },
    async verificaOtp(p) {
      const otp = cfg.otp;
      if (!otp) return 'client_rifiutato';
      const limite = new AbortController();
      const timer = setTimeout(() => limite.abort(), TEMPO_OTP_MS);
      const scaduto = new Promise<never>((_ok, no) => limite.signal.addEventListener('abort', () => no(new ErroreServizioLogin('Keycloak troppo lento')), { once: true }));
      scaduto.catch(() => undefined);
      const entro = <T>(x: Promise<T>): Promise<T> => Promise.race([x, scaduto]);
      const intestazioni = {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${encodeURIComponent(otp.clientId)}:${encodeURIComponent(otp.clientSecret)}`).toString('base64')}`,
      };
      // La sessione Keycloak da chiudere, appena c'è: si chiude anche se i controlli dopo falliscono.
      let emessa: { fine: string | undefined; refresh: string | undefined } | undefined;
      try {
        const s = await entro(scopri());
        let r: Response;
        try {
          r = await entro(f(s.token_endpoint, { method: 'POST', headers: intestazioni, body: new URLSearchParams({ grant_type: 'password', username: p.utente, otp: p.codice }), signal: limite.signal, redirect: 'error' }));
        } catch (e) {
          throw e instanceof ErroreLogin ? e : new ErroreServizioLogin(`Keycloak non raggiungibile (${(e as Error).name})`);
        }
        if (r.status >= 500 || r.status === 429) throw new ErroreServizioLogin(`Keycloak ha risposto ${r.status}`);
        let corpo: { error?: unknown; access_token?: unknown; refresh_token?: unknown } | null;
        try {
          corpo = (await entro(r.json())) as typeof corpo;
        } catch {
          throw new ErroreServizioLogin('risposta di Keycloak illeggibile');
        }
        // L'esito lo dice il campo `error` del corpo, non lo stato HTTP.
        if (corpo?.error === 'invalid_grant') return 'errato';
        if (corpo?.error === 'invalid_client' || corpo?.error === 'unauthorized_client') return 'client_rifiutato';
        const access = corpo?.access_token;
        const refresh = typeof corpo?.refresh_token === 'string' && corpo.refresh_token ? corpo.refresh_token : undefined;
        if (refresh || typeof access === 'string') emessa = { fine: s.end_session_endpoint, refresh };
        if (!r.ok || corpo?.error !== undefined || typeof access !== 'string') throw new ErroreServizioLogin(`risposta di Keycloak inattesa (${r.status})`);
        const claims = await entro(verificaFirma(access));
        const adesso = Math.floor(ora() / 1000);
        if (claims.iss !== cfg.issuer) throw new ErroreServizioLogin('emittente del token OTP non valido');
        if (claims.azp !== otp.clientId) throw new ErroreServizioLogin('azp del token OTP non valido');
        if (typeof claims.exp !== 'number' || claims.exp + 60 < adesso) throw new ErroreServizioLogin('token OTP scaduto');
        if (typeof claims.sub !== 'string' || !claims.sub) throw new ErroreServizioLogin('token OTP senza soggetto');
        return claims.sub === p.sub ? 'ok' : 'altro_utente';
      } catch (e) {
        if (e instanceof ErroreServizioLogin) throw e;
        // Firma o chiave sconosciute e ogni altro imprevisto: guasto, nessun rinnovo. Mai il messaggio di un errore non nostro.
        throw new ErroreServizioLogin(e instanceof ErroreLogin ? e.message : 'risposta di Keycloak inattesa');
      } finally {
        clearTimeout(timer);
        if (emessa && !(await chiudiSessione(emessa, intestazioni))) p.nonChiusa?.();
      }
    },
    async chiudiAccesso(refresh) {
      try {
        const s = await scopri();
        const base = Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString('base64');
        return await chiudiSessione({ fine: s.end_session_endpoint, refresh }, { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${base}` });
      } catch {
        return false;
      }
    },
  };
}

/** Valori casuali per un tentativo di login: state, nonce e PKCE (verifier e challenge S256). */
export function nuovoTentativo() {
  const verifier = randomBytes(32).toString('base64url');
  return {
    stato: randomBytes(16).toString('base64url'),
    nonce: randomBytes(16).toString('base64url'),
    verifier,
    challenge: createHash('sha256').update(verifier).digest('base64url'),
    exp: Math.floor(Date.now() / 1000) + DURATA_LOGIN_S,
  };
}

export const uguali = (a: string, b: string) => {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y);
};

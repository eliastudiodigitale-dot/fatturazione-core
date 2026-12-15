import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { Config, DashboardConfig } from './config.js';
import type { Notificatore } from './notifiche.js';
import type { SlaStore } from './sla.js';
import { registraUtente } from './crm-ops.js';
import { registraOperativo, type DepsOperativo } from './dashboard-api.js';
import { creaBloccoRifiuti, creaRateLimit } from './ratelimit.js';
import { reteDi } from './notifiche.js';
import { registraLetture } from './api-crm.js';
import { creaClientiCrm } from './clienti-crm.js';
import { creaAmbitoClienti } from './clienti-ambito.js';
import { creaClientiScrittura } from './clienti-scrittura.js';
import { creaClientiDocumenti } from './clienti-documenti.js';
import { DURATA_SESSIONE_S, ambitoDiSessione, permessiDiSessione, apri, creaOidc, ErroreLogin, ErroreServizioLogin, firma, impostaCookie, leggiCookie, nuovoTentativo, uguali, type Oidc, type Sessione } from './dashboard-auth.js';
import { paginaDashboard } from './dashboard-ui.js';

export interface DepsDashboard {
  pool: pg.Pool;
  cfg: DashboardConfig;
  /** Configurazione completa (SLA) e ciò che rende il portale operativo. */
  appCfg: Config;
  notif: Notificatore;
  sla: SlaStore;
  blocco?: DepsOperativo['blocco'];
  /** Archivio in RAM dei dati in transito (#75, #81). */
  transito?: DepsOperativo['transito'];
  /** Strato ClickUp del portale (cache + corsia interattiva); assente senza ClickUp. */
  clickup?: DepsOperativo['clickup'];
  /** Variabili attive (#91): vedi DepsOperativo. */
  configStore?: DepsOperativo['configStore'];
  statoVariabili?: DepsOperativo['statoVariabili'];
  riavvio?: DepsOperativo['riavvio'];
  verificaIntegrazioni?: DepsOperativo['verificaIntegrazioni'];
  /** Prove: finto Keycloak e orologio. */
  fetchFn?: typeof fetch;
  /** Prove: finto Gotenberg (PDF delle proforme, #110). */
  gotenbergFetch?: typeof fetch;
  /** Prove: chi invia le email delle proforme (P4). */
  email?: DepsOperativo['email'];
  ora?: () => number;
}

declare module 'fastify' {
  interface FastifyRequest {
    sessione?: Sessione;
  }
}

const COOKIE_SESSIONE = 'dash_sess';
const COOKIE_LOGIN = 'dash_oidc';

const pagina = (titolo: string, corpo: string) =>
  `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titolo}</title>` +
  `<body style="font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">${corpo}</body></html>`;

/**
 * Dashboard: pagina HTML e API di lettura dietro il login Keycloak. Il browser non vede mai token: ha solo un cookie di sessione
 * firmato (HttpOnly, SameSite=Lax). Le API sono le stesse di /v1 ma con l'ambito della sessione (attività e importi consentiti).
 */
export async function registraDashboard(app: FastifyInstance, d: DepsDashboard): Promise<void> {
  const { cfg } = d;
  const ora = d.ora ?? Date.now;
  const oidc: Oidc = creaOidc(cfg, { fetchFn: d.fetchFn, ora });
  const sicuro = cfg.urlBase.startsWith('https://');
  const redirectUri = `${cfg.urlBase}/dashboard/callback`;
  const limite = creaRateLimit(300);
  const limiteLogin = creaRateLimit(20);
  // Callback di login (#54.5): al massimo 10 al minuto per IP; 5 rifiutate in 10 minuti bloccano l'IP per 15 minuti.
  const limiteCallback = creaRateLimit(10, ora);
  const bloccoCallback = creaBloccoRifiuti({ max: 5, finestraMs: 10 * 60_000, bloccoMs: 15 * 60_000, ora });

  const sessioneDa = (req: FastifyRequest) => apri<Sessione>(leggiCookie(req.headers.cookie, COOKIE_SESSIONE), cfg.sessionSecret, ora());

  const richiediSessione = async (req: FastifyRequest, reply: FastifyReply) => {
    const s = sessioneDa(req);
    if (!s) return reply.code(401).send({ errore: 'sessione scaduta o assente' });
    if (!limite(s.sub)) return reply.code(429).send({ errore: 'troppe richieste' });
    req.sessione = s;
  };

  app.get('/dashboard', async (req, reply) => {
    if (!sessioneDa(req)) return reply.redirect('/dashboard/login');
    const nonce = randomBytes(16).toString('base64');
    reply.header('Content-Type', 'text/html; charset=utf-8');
    // Script e stile inline ammessi solo con il nonce di questa risposta; il browser può chiamare solo questo stesso host.
    reply.header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-src 'self'; img-src data:; font-src data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    return paginaDashboard(nonce);
  });

  app.get<{ Querystring: { riautentica?: string } }>('/dashboard/login', async (req, reply) => {
    if (!limiteLogin(req.ip)) return reply.code(429).type('text/html').send(pagina('Troppi tentativi', '<p>Troppi tentativi, riprova tra un minuto.</p>'));
    const t = nuovoTentativo();
    let url: string;
    try {
      url = await oidc.urlLogin({ stato: t.stato, nonce: t.nonce, challenge: t.challenge, redirectUri, riautentica: req.query.riautentica === '1' });
    } catch (e) {
      req.log.error({ err: (e as Error).message }, 'login dashboard: Keycloak non raggiungibile');
      return reply.code(502).type('text/html').send(pagina('Accesso non disponibile', '<p>Il servizio di accesso non risponde. Riprova più tardi.</p>'));
    }
    reply.header('Set-Cookie', impostaCookie(COOKIE_LOGIN, firma({ s: t.stato, n: t.nonce, v: t.verifier, exp: t.exp }, cfg.sessionSecret), { maxAgeS: 600, sicuro }));
    return reply.redirect(url);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/dashboard/callback', async (req, reply) => {
    const rete = reteDi(req.ip);
    if (bloccoCallback.bloccato(req.ip) || !limiteCallback(req.ip)) {
      req.log.warn({ evento: 'login', esito: 'limitato', rete }, 'login dashboard: troppe richieste dalla stessa rete');
      return reply.code(429).type('text/html').send(pagina('Troppi tentativi', '<p>Troppi tentativi, riprova più tardi.</p>'));
    }
    // Ogni rifiuto conta per il blocco; il quinto in 10 minuti blocca l'IP e fa partire l'avviso.
    const negato = (codice: number, msg: string, motivo: string, chi: { sub?: string; ruolo?: string } = {}) => {
      req.log.warn({ evento: 'login', esito: 'rifiutato', motivo, rete, ...chi }, 'login dashboard rifiutato');
      if (bloccoCallback.rifiuto(req.ip)) {
        req.log.warn({ evento: 'login', esito: 'ip_bloccato', rete }, 'login dashboard: IP bloccato per 15 minuti');
        d.notif.accesso?.({ motivo: 'tentativi_ripetuti', ip: req.ip });
      }
      return reply.code(codice).type('text/html').header('Set-Cookie', impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro })).send(pagina('Accesso negato', `<p>${msg}</p><p><a href="/dashboard/login">Riprova</a></p>`));
    };
    if (req.query.error) return negato(403, 'Accesso non concesso.', 'errore_da_keycloak');
    const tentativo = apri<{ s: string; n: string; v: string; exp: number }>(leggiCookie(req.headers.cookie, COOKIE_LOGIN), cfg.sessionSecret, ora());
    const { code, state } = req.query;
    if (!tentativo || !code || !state || !uguali(state, tentativo.s)) return negato(400, 'Richiesta di accesso non valida o scaduta.', 'richiesta_non_valida');
    let s: Sessione;
    try {
      s = await oidc.completaLogin({ code, verifier: tentativo.v, nonce: tentativo.n, redirectUri });
      // Chi entra diventa assegnabile (ticket e attività): si salvano solo sub, ruoli e attività, mai nome ed email (#76). Un errore qui non deve impedire l'accesso.
      await registraUtente(d.pool, s).catch((e: Error) => req.log.warn({ err: e.message }, 'registrazione utente dashboard non riuscita'));
    } catch (e) {
      // Il motivo preciso va nei log, non al browser. Nome e messaggio dell'errore: mai token né segreti (non vi compaiono).
      const err = e instanceof ErroreLogin ? e : undefined;
      const cause = { errNome: (e as Error)?.name ?? 'Error', errMsg: String((e as Error)?.message ?? e).slice(0, 300) };
      // Guasti di Keycloak, della rete o errori nostri: non sono un tentativo di accesso e non contano per il blocco dell'IP.
      if (!err || err instanceof ErroreServizioLogin) {
        req.log.error({ evento: 'login', esito: 'errore', rete, ...cause }, 'login dashboard: errore durante lo scambio con Keycloak');
        return reply.code(502).type('text/html').header('Set-Cookie', impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro })).send(pagina('Accesso non disponibile', '<p>Il servizio di accesso non risponde. Riprova più tardi.</p><p><a href="/dashboard/login">Riprova</a></p>'));
      }
      if (err.codice) d.notif.accesso?.({ motivo: err.codice, sub: err.soggetto?.sub, ruolo: err.soggetto?.ruolo, ip: req.ip });
      return negato(403, 'Accesso non consentito per questo utente.', err.codice ?? err.message, { sub: err.soggetto?.sub, ruolo: err.soggetto?.ruolo });
    }
    reply.header('Set-Cookie', [impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro }), impostaCookie(COOKIE_SESSIONE, firma(s, cfg.sessionSecret), { maxAgeS: DURATA_SESSIONE_S, sicuro })]);
    // Solo identificativo, ruoli e metodi: niente email né token.
    req.log.info({ evento: 'login', esito: 'ok', sub: s.sub, ruoli: s.ruoli, acr: s.acr, amr: s.amr, rete }, 'login dashboard');
    if (s.ruoli.includes('owner')) d.notif.accesso?.({ motivo: 'login_owner', sub: s.sub, ruolo: 'owner', ip: req.ip });
    return reply.redirect('/dashboard');
  });

  app.post('/dashboard/logout', async (req, reply) => {
    req.log.info({ evento: 'logout', sub: sessioneDa(req)?.sub ?? null }, 'logout dashboard');
    reply.header('Set-Cookie', impostaCookie(COOKIE_SESSIONE, '', { maxAgeS: 0, sicuro }));
    const url = await oidc.urlLogout().catch(() => undefined);
    return reply.redirect(url ?? '/dashboard/login');
  });

  app.get('/dashboard/api/me', { preHandler: [richiediSessione] }, async (req) => {
    const s = req.sessione!;
    const a = ambitoDiSessione(s);
    return { nome: s.nome, email: s.email, ruoli: s.ruoli, business: a.business, soldi: a.soldi, permessi: permessiDiSessione(s) };
  });

  // Clienti dei documenti (S3-D) e clienti del CRM (S3-B): un'istanza sola, letta da ClickUp e mai salvata (#59, #74).
  const clientiDocumenti = creaClientiDocumenti({ portale: d.clickup, cfg: d.appCfg, log: app.log });
  // Ambito e campi dei clienti: una sola istanza per lettura (S3-B) e scrittura (S3-C), così la regola è una e gli avvisi non si ripetono.
  const ambitoClienti = creaAmbitoClienti({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, log: app.log });
  const clientiCrm = creaClientiCrm({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, documenti: clientiDocumenti, ambito: ambitoClienti, log: app.log });
  const clientiScrittura = creaClientiScrittura({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, ambito: ambitoClienti, log: app.log });
  registraLetture(app, { pool: d.pool, clienti: clientiCrm }, '/dashboard/api', [richiediSessione], (req) => ambitoDiSessione(req.sessione!));
  registraOperativo(app, { pool: d.pool, cfg: d.appCfg, notif: d.notif, sla: d.sla, blocco: d.blocco, transito: d.transito, clickup: d.clickup, clientiDocumenti, clientiCrm, clientiScrittura, configStore: d.configStore, statoVariabili: d.statoVariabili, riavvio: d.riavvio, verificaIntegrazioni: d.verificaIntegrazioni, gotenbergFetch: d.gotenbergFetch, email: d.email }, richiediSessione, cfg.urlBase);
}

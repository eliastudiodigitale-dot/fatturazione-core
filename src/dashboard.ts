import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { Config, DashboardConfig } from './config.js';
import type { Notificatore } from './notifiche.js';
import type { SlaStore } from './sla.js';
import { registraUtente } from './crm-ops.js';
import { registraOperativo, type DepsOperativo } from './dashboard-api.js';
import { messaggioBlocco } from './blocco.js';
import { creaBloccoRifiuti, creaRateLimit } from './ratelimit.js';
import { reteDi } from './notifiche.js';
import { registraLetture } from './api-crm.js';
import { creaClientiCrm } from './clienti-crm.js';
import { creaAmbitoClienti } from './clienti-ambito.js';
import { creaClientiScrittura } from './clienti-scrittura.js';
import { creaServizioTicket } from './ticket-clickup.js';
import { creaServizioPipeline } from './crm-pipeline.js';
import { creaServizioEmailCrm } from './crm-email.js';
import { creaClientiDuplicati } from './clienti-duplicati.js';
import { creaClientiDocumenti } from './clienti-documenti.js';
import { COOKIE_LOGIN, COOKIE_SESSIONE, DURATA_SESSIONE_S, ambitoDiSessione, permessiDiSessione, apri, creaOidc, ErroreLogin, ErroreOtpNonRifatto, ErroreServizioLogin, firma, impostaCookie, leggiCookie, nuovoTentativo, richiediOtpRecente, statoOtp, uguali, type Oidc, type Sessione } from './dashboard-auth.js';
import { paginaDashboard } from './dashboard-ui.js';

export interface DepsDashboard {
  pool: pg.Pool;
  cfg: DashboardConfig;
  /** Configurazione completa (SLA) e ciò che rende il portale operativo. */
  appCfg: Config;
  notif: Notificatore;
  sla: SlaStore;
  blocco?: DepsOperativo['blocco'];
  allineamento?: DepsOperativo['allineamento'];
  /** Archivio in RAM dei dati in transito (#75, #81). */
  transito?: DepsOperativo['transito'];
  /** Strato ClickUp del portale (cache + corsia interattiva); assente senza ClickUp. */
  clickup?: DepsOperativo['clickup'];
  /** Variabili attive (#91): vedi DepsOperativo. */
  configStore?: DepsOperativo['configStore'];
  statoVariabili?: DepsOperativo['statoVariabili'];
  riavvio?: DepsOperativo['riavvio'];
  verificaIntegrazioni?: DepsOperativo['verificaIntegrazioni'];
  rotazioneChiave?: DepsOperativo['rotazioneChiave'];
  provaChiaveClickUp?: DepsOperativo['provaChiaveClickUp'];
  /** Prove: finto Keycloak e orologio. */
  fetchFn?: typeof fetch;
  /** Prove: finto Gotenberg (PDF delle proforme, #110). */
  gotenbergFetch?: typeof fetch;
  /** Prove: chi invia le email delle proforme (P4). */
  email?: DepsOperativo['email'];
  ora?: () => number;
  /**
   * OTP step-up (#112): acceso per default. Solo le prove e il portale locale senza Keycloak lo spengono passando `false`: non esiste una variabile
   * d'ambiente né una voce di configurazione per spegnerlo, e `src/index.ts` non lo passa.
   */
  otpStepUp?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    sessione?: Sessione;
  }
}

/**
 * Rotte del portale che NON chiedono l'OTP recente (#112), per percorso della rotta. Serve la sola sessione. Ogni altra rotta con sessione lo chiede: una rotta nuova
 * è protetta senza fare nulla (si sbaglia in modo sicuro).
 *  - /me: serve al portale per partire e per sapere se l'OTP è valido; nessun dato di clienti o documenti.
 *  - /avvisi/conteggio: il numero sulla campanella, aggiornato ogni minuto (#101, #102).
 *  - /impostazioni/variabili/servizio: solo l'identificativo del processo, per accorgersi del riavvio dopo un salvataggio (#99).
 */
export const ROTTE_SENZA_OTP: ReadonlySet<string> = new Set([
  '/dashboard/api/me',
  '/dashboard/api/avvisi/conteggio',
  '/dashboard/api/impostazioni/variabili/servizio',
]);

/** Valore di Clear-Site-Data a uscita o sessione scaduta (#158). Senza "cookies": cancellerebbe i cookie di tutto gazzolaelia.it (anche la sessione Keycloak su auth.) e romperebbe logout SSO e login in altre schede; il cookie di sessione si azzera con Max-Age=0. */
export const CLEAR_SITE_DATA = '"cache", "storage"';

/**
 * Contenuto del cookie di login firmato. `r`: è una riautenticazione; `c`: chiede il login completo (ripiego, una volta sola); `u` e `x`: sub e
 * scadenza della sessione d'origine, che restano anche se la sessione manca o scade mentre si inserisce il codice. `o`: al momento di /login la
 * sessione d'origine non era scaduta.
 */
interface TentativoLogin {
  s: string;
  n: string;
  v: string;
  exp: number;
  r?: number;
  c?: number;
  u?: string;
  x?: number;
  o?: number;
  /** La riautenticazione è partita dal riquadro sopra la pagina (#188): il ritorno e gli errori restano pagine da cornice. */
  f?: number;
}

// Cookie di sessione e cookie di login sono firmati con la stessa chiave: ognuno si accetta solo se ha i campi del suo tipo, mai quelli dell'altro.
const eSessione = (x: Sessione | undefined): Sessione | undefined => (typeof x?.sub === 'string' && x.sub !== '' && Array.isArray(x.ruoli) ? x : undefined);
const eTentativo = (x: TentativoLogin | undefined): TentativoLogin | undefined =>
  typeof x?.s === 'string' && typeof x.n === 'string' && typeof x.v === 'string' ? x : undefined;

const pagina = (titolo: string, corpo: string) =>
  `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titolo}</title>` +
  `<body style="font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">${corpo}</body></html>`;

/** Dove arriva il riquadro dell'OTP (#188) a riautenticazione riuscita. */
export const PERCORSO_OTP_FATTO = '/dashboard/otp-fatto';

/** Esito detto alla pagina che contiene il riquadro: solo una di queste parole, mai dati. */
export type EsitoRiquadro = 'ok' | 'negato' | 'errore';

/**
 * Pagina mostrata DENTRO il riquadro dell'OTP: dice l'esito alla pagina che la contiene con un messaggio verso la sola origine del portale.
 * È l'unica pagina di accesso che si può incorniciare, e solo dal portale stesso (frame-ancestors 'self'). Il messaggio è solo un invito a
 * ricontrollare: la pagina si fida di /me, non di ciò che riceve.
 */
function paginaRiquadro(reply: FastifyReply, codice: number, esito: EsitoRiquadro, testo: string) {
  const nonce = randomBytes(16).toString('base64');
  return reply
    .code(codice)
    .header('Content-Type', 'text/html; charset=utf-8')
    .header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`)
    .header('X-Frame-Options', 'SAMEORIGIN')
    .header('Referrer-Policy', 'no-referrer')
    .send(
      `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Codice OTP</title>` +
        `<style nonce="${nonce}">body{font:16px system-ui,sans-serif;margin:2rem 1rem;text-align:center;line-height:1.5}</style>` +
        `<body><p role="status">${testo}</p><script nonce="${nonce}">if(window.parent!==window)window.parent.postMessage({tipo:'portale-otp',esito:'${esito}'},window.location.origin);</script></body></html>`,
    );
}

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
  // L'unico altro sito che la pagina può incorniciare: il servizio di accesso, dalla configurazione (mai un valore fisso, #192).
  const origineAccesso = new URL(cfg.issuer).origin;
  const limite = creaRateLimit(300);
  const limiteLogin = creaRateLimit(20);
  // Callback di login (#54.5): al massimo 10 al minuto per IP; 5 rifiutate in 10 minuti bloccano l'IP per 15 minuti.
  const limiteCallback = creaRateLimit(10, ora);
  const bloccoCallback = creaBloccoRifiuti({ max: 5, finestraMs: 10 * 60_000, bloccoMs: 15 * 60_000, ora });

  const sessioneDa = (req: FastifyRequest) => eSessione(apri<Sessione>(leggiCookie(req.headers.cookie, COOKIE_SESSIONE, sicuro), cfg.sessionSecret, ora()));
  const tentativoDa = (req: FastifyRequest) => eTentativo(apri<TentativoLogin>(leggiCookie(req.headers.cookie, COOKIE_LOGIN, sicuro), cfg.sessionSecret, ora()));

  const richiediSessione = async (req: FastifyRequest, reply: FastifyReply) => {
    const s = sessioneDa(req);
    // Sessione scaduta o assente: il browser butta cache, cookie e dati locali del portale (punto unico per tutte le rotte con sessione).
    if (!s) return reply.code(401).header('Clear-Site-Data', CLEAR_SITE_DATA).send({ errore: 'sessione scaduta o assente' });
    if (!limite(s.sub)) return reply.code(429).send({ errore: 'troppe richieste' });
    req.sessione = s;
  };

  // OTP step-up (#112, #118): anche con la sessione attiva, ogni rotta /dashboard/api (letture e azioni) chiede l'OTP degli ultimi 5 minuti, tranne ROTTE_SENZA_OTP.
  // È un controllo unico a livello di app, prima di validazione e corpo, non una guardia da ricordare in ogni rotta: una rotta nuova è protetta da sola.
  // Senza sessione non fa nulla (risponde la guardia della rotta con il suo 401). 401 `otp_richiesto` con rifai_login e url_login: il portale apre la riautenticazione.
  const otpAttivo = d.otpStepUp !== false;
  if (otpAttivo)
    app.addHook('onRequest', async (req, reply) => {
      const rotta = req.routeOptions.url;
      if (!rotta || !rotta.startsWith('/dashboard/api/') || ROTTE_SENZA_OTP.has(rotta)) return;
      const s = sessioneDa(req);
      if (!s) return;
      const otp = richiediOtpRecente(s, ora());
      if (otp) return reply.code(otp.stato).send(otp.corpo);
    });

  // Nessuna risposta del portale si incornicia da altri siti (clickjacking): dove la rotta non dice altro, le pagine non si incorniciano
  // affatto e le API solo dal portale (l'anteprima delle proforme sta in un riquadro della pagina).
  app.addHook('onSend', async (req, reply) => {
    const percorso = req.url.split('?')[0]!;
    if (percorso !== '/' && percorso !== '/dashboard' && !percorso.startsWith('/dashboard/')) return;
    if (reply.getHeader('content-security-policy') !== undefined) return;
    const api = percorso.startsWith('/dashboard/api/');
    reply.header('Content-Security-Policy', `frame-ancestors ${api ? "'self'" : "'none'"}`);
    reply.header('X-Frame-Options', api ? 'SAMEORIGIN' : 'DENY');
  });

  // Indirizzo breve: si scrive solo il nome del sito (nell'ingress c'è il solo percorso esatto "/"). Con o senza barra finale.
  app.get('/', async (_req, reply) => reply.redirect('/dashboard'));
  app.get('/dashboard/', async (_req, reply) => reply.redirect('/dashboard'));

  app.get(PERCORSO_OTP_FATTO, async (_req, reply) => paginaRiquadro(reply, 200, 'ok', 'Codice accettato.'));

  app.get('/dashboard', async (req, reply) => {
    if (!sessioneDa(req)) return reply.redirect('/dashboard/login');
    const nonce = randomBytes(16).toString('base64');
    reply.header('Content-Type', 'text/html; charset=utf-8');
    // Script e stile inline ammessi solo con il nonce di questa risposta; il browser può chiamare solo questo stesso host.
    reply.header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-src 'self' ${origineAccesso}; img-src data:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    return paginaDashboard(nonce);
  });

  app.get<{ Querystring: { riautentica?: string; finestra?: string } }>('/dashboard/login', async (req, reply) => {
    // Riquadro dell'OTP (#188): vale solo insieme a una riautenticazione, mai per l'accesso normale.
    const inRiquadro = req.query.riautentica !== undefined && req.query.finestra === '1';
    if (!limiteLogin(req.ip)) {
      if (inRiquadro) return paginaRiquadro(reply, 429, 'errore', 'Troppi tentativi, riprova tra un minuto.');
      return reply.code(429).type('text/html').send(pagina('Troppi tentativi', '<p>Troppi tentativi, riprova tra un minuto.</p>'));
    }
    // Un valore sconosciuto di `riautentica` vale come il rinnovo, che ha i controlli più stretti (accesso appena rifatto, stessa persona, stessa scadenza).
    const riautentica = req.query.riautentica !== undefined;
    const completa = req.query.riautentica === 'completa';
    const sessione = riautentica ? sessioneDa(req) : undefined;
    // OTP ancora valido (es. rifatto in un'altra scheda): non c'è nulla da chiedere a Keycloak, che non chiederebbe il codice.
    if (sessione && !completa && !richiediOtpRecente(sessione, ora())) return reply.redirect(inRiquadro ? PERCORSO_OTP_FATTO : '/dashboard');
    // Nel ripiego la sessione può essere scaduta nel frattempo: l'origine si eredita dal cookie del tentativo appena fallito.
    const primo = completa && !sessione ? tentativoDa(req) : undefined;
    const t = nuovoTentativo();
    let url: string;
    try {
      url = await oidc.urlLogin({ stato: t.stato, nonce: t.nonce, challenge: t.challenge, redirectUri, completa });
    } catch (e) {
      req.log.error({ err: (e as Error).message }, 'login dashboard: Keycloak non raggiungibile');
      if (inRiquadro) return paginaRiquadro(reply, 502, 'errore', 'Il servizio di accesso non risponde. Riprova più tardi.');
      return reply.code(502).type('text/html').send(pagina('Accesso non disponibile', '<p>Il servizio di accesso non risponde. Riprova più tardi.</p>'));
    }
    const u = sessione?.sub ?? primo?.u;
    const x = sessione?.exp ?? primo?.x;
    const tentativo: TentativoLogin = {
      s: t.stato, n: t.nonce, v: t.verifier, exp: t.exp,
      ...(riautentica ? { r: 1, u, x, ...(u !== undefined && x !== undefined && x * 1000 > ora() ? { o: 1 } : {}) } : {}),
      ...(completa ? { c: 1 } : {}),
      ...(inRiquadro ? { f: 1 } : {}),
    };
    reply.header('Set-Cookie', impostaCookie(COOKIE_LOGIN, firma(tentativo, cfg.sessionSecret), { maxAgeS: 600, sicuro }));
    return reply.redirect(url);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>('/dashboard/callback', async (req, reply) => {
    const rete = reteDi(req.ip);
    // Dice solo COME presentare la risposta (pagina del riquadro dell'OTP o pagina intera), mai se accettarla. Il cookie del tentativo può mancare
    // (scaduto dopo 10 minuti): allora lo dice il browser, altrimenti il riquadro resterebbe muto (rifiutato dalle intestazioni).
    const inRiquadro = tentativoDa(req)?.f === 1 || req.headers['sec-fetch-dest'] === 'iframe';
    if (bloccoCallback.bloccato(req.ip) || !limiteCallback(req.ip)) {
      req.log.warn({ evento: 'login', esito: 'limitato', rete }, 'login dashboard: troppe richieste dalla stessa rete');
      if (inRiquadro) return paginaRiquadro(reply, 429, 'errore', 'Troppi tentativi, riprova più tardi.');
      return reply.code(429).type('text/html').send(pagina('Troppi tentativi', '<p>Troppi tentativi, riprova più tardi.</p>'));
    }
    // Ogni rifiuto conta per il blocco; il quinto in 10 minuti blocca l'IP e fa partire l'avviso.
    const negato = (codice: number, msg: string, motivo: string, chi: { sub?: string; ruolo?: string } = {}) => {
      req.log.warn({ evento: 'login', esito: 'rifiutato', motivo, rete, ...chi }, 'login dashboard rifiutato');
      if (bloccoCallback.rifiuto(req.ip)) {
        req.log.warn({ evento: 'login', esito: 'ip_bloccato', rete }, 'login dashboard: IP bloccato per 15 minuti');
        d.notif.accesso?.({ motivo: 'tentativi_ripetuti', ip: req.ip });
      }
      reply.header('Set-Cookie', impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro }));
      if (inRiquadro) return paginaRiquadro(reply, codice, 'negato', msg);
      return reply.code(codice).type('text/html').send(pagina('Accesso negato', `<p>${msg}</p><p><a href="/dashboard/login">Riprova</a></p>`));
    };
    if (req.query.error) return negato(403, 'Accesso non concesso.', 'errore_da_keycloak');
    const tentativo = tentativoDa(req);
    const { code, state } = req.query;
    // Nel riquadro, ritorno di un tentativo che non è più quello del cookie (scaduto, o sostituito da quello di un'altra scheda): il codice non si
    // scambia, non conta per il blocco dell'IP e il cookie resta com'è (serve all'altra scheda). Il limite di richieste al minuto vale lo stesso.
    // Chi falsifica Sec-Fetch-Dest ottiene solo di non far contare richieste che comunque non arrivano a Keycloak: i tentativi veri (cookie e state
    // giusti, o `error`) non passano di qui.
    if (inRiquadro && (!tentativo || !state || !uguali(state, tentativo.s))) {
      req.log.info({ evento: 'login', esito: 'tentativo_superato', rete }, 'login dashboard: ritorno nel riquadro di un tentativo non più valido');
      return paginaRiquadro(reply, 400, 'negato', 'Richiesta di accesso non valida o scaduta.');
    }
    if (!tentativo || !code || !state || !uguali(state, tentativo.s)) return negato(400, 'Richiesta di accesso non valida o scaduta.', 'richiesta_non_valida');
    const riautentica = tentativo.r === 1;
    // Step-up OTP (#112): chi rifà l'accesso deve essere la stessa persona della sessione d'origine (dal cookie di login, anche se la sessione è scaduta
    // o sparita durante l'OTP); un'altra persona non prende il posto senza uscire prima. La scadenza resta quella d'origine.
    const precedente = riautentica ? sessioneDa(req) : undefined;
    const attesi = riautentica ? [tentativo.u, precedente?.sub].filter((x) => x !== undefined) : [];
    const scadenze = riautentica ? [tentativo.x, precedente?.exp].filter((x) => x !== undefined) : [];
    let s: Sessione;
    try {
      s = await oidc.completaLogin({ code, verifier: tentativo.v, nonce: tentativo.n, redirectUri, riautentica, scadenzaSessione: scadenze.length ? Math.min(...scadenze) : undefined });
      if (attesi.some((sub) => sub !== s.sub)) return negato(403, 'Accesso non consentito per questo utente.', 'riautenticazione_altro_utente', { sub: s.sub });
      // Chi entra diventa assegnabile (ticket e attività): si salvano solo sub, ruoli e attività, mai nome ed email (#76). Un errore qui non deve impedire l'accesso.
      await registraUtente(d.pool, s).catch((e: Error) => req.log.warn({ err: e.message }, 'registrazione utente dashboard non riuscita'));
    } catch (e) {
      // Il motivo preciso va nei log, non al browser. Nome e messaggio dell'errore: mai token né segreti (non vi compaiono).
      const err = e instanceof ErroreLogin ? e : undefined;
      const cause = { errNome: (e as Error)?.name ?? 'Error', errMsg: String((e as Error)?.message ?? e).slice(0, 300) };
      // Guasti di Keycloak, della rete o errori nostri: non sono un tentativo di accesso e non contano per il blocco dell'IP.
      if (!err || err instanceof ErroreServizioLogin) {
        req.log.error({ evento: 'login', esito: 'errore', rete, ...cause }, 'login dashboard: errore durante lo scambio con Keycloak');
        reply.header('Set-Cookie', impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro }));
        if (inRiquadro) return paginaRiquadro(reply, 502, 'errore', 'Il servizio di accesso non risponde. Riprova più tardi.');
        return reply.code(502).type('text/html').send(pagina('Accesso non disponibile', '<p>Il servizio di accesso non risponde. Riprova più tardi.</p><p><a href="/dashboard/login">Riprova</a></p>'));
      }
      // OTP non rifatto al primo tentativo: non è un attacco (Keycloak può ritenere il codice ancora valido), si ripiega una volta sola sul login
      // completo, senza avviso né conteggio per il blocco. Il cookie di login resta: il ripiego ne eredita l'origine.
      if (err instanceof ErroreOtpNonRifatto && !tentativo.c) {
        req.log.info({ evento: 'login', esito: 'ripiego_completo', rete }, 'login dashboard: OTP non rifatto, si chiede il login completo');
        return reply.redirect(`/dashboard/login?riautentica=completa${inRiquadro ? '&finestra=1' : ''}`);
      }
      if (err.codice) d.notif.accesso?.({ motivo: err.codice, sub: err.soggetto?.sub, ruolo: err.soggetto?.ruolo, ip: req.ip });
      return negato(403, 'Accesso non consentito per questo utente.', err.codice ?? err.message, { sub: err.soggetto?.sub, ruolo: err.soggetto?.ruolo });
    }
    reply.header('Set-Cookie', [impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro }), impostaCookie(COOKIE_SESSIONE, firma(s, cfg.sessionSecret), { maxAgeS: DURATA_SESSIONE_S, sicuro })]);
    // Solo identificativo, ruoli e metodi: niente email né token.
    req.log.info({ evento: 'login', esito: 'ok', sub: s.sub, ruoli: s.ruoli, acr: s.acr, amr: s.amr, rete, ...(riautentica ? { otp_rifatto: true } : {}) }, 'login dashboard');
    // Un OTP rifatto in una sessione ancora aperta non è un nuovo accesso: niente nuovo avviso "login owner". Senza sessione d'origine non scaduta
    // (anche con ?riautentica=1 o =completa) è un accesso nuovo e l'avviso parte.
    const rinnovo = riautentica && tentativo.o === 1 && tentativo.u === s.sub;
    if (s.ruoli.includes('owner') && !rinnovo) d.notif.accesso?.({ motivo: 'login_owner', sub: s.sub, ruolo: 'owner', ip: req.ip });
    return reply.redirect(inRiquadro ? PERCORSO_OTP_FATTO : '/dashboard');
  });

  app.post('/dashboard/logout', async (req, reply) => {
    req.log.info({ evento: 'logout', sub: sessioneDa(req)?.sub ?? null }, 'logout dashboard');
    // Clear-Site-Data: il browser butta cache, cookie e dati locali del portale prima di andare a Keycloak (il 302 lo porta comunque al logout).
    reply.header('Clear-Site-Data', CLEAR_SITE_DATA);
    // Anche il cookie di login: un tentativo rimasto a metà non deve lasciare la sua sessione d'origine a chi entra dopo l'uscita.
    reply.header('Set-Cookie', [impostaCookie(COOKIE_SESSIONE, '', { maxAgeS: 0, sicuro }), impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro })]);
    const url = await oidc.urlLogout().catch(() => undefined);
    return reply.redirect(url ?? '/dashboard/login');
  });

  app.get('/dashboard/api/me', { preHandler: [richiediSessione] }, async (req) => {
    const s = req.sessione!;
    const a = ambitoDiSessione(s);
    // sub: la pagina controlla che dopo il codice OTP la persona sia la stessa; accesso_origine: l'unico altro sito da cui accetta messaggi (il riquadro).
    return { sub: s.sub, accesso_origine: origineAccesso, nome: s.nome, email: s.email, ruoli: s.ruoli, business: a.business, soldi: a.soldi, permessi: permessiDiSessione(s), otp: { ...statoOtp(s, ora()), attivo: otpAttivo },
      ...(d.blocco?.bloccato ? { numerazione_ferma: messaggioBlocco(d.blocco.motivo ?? '') } : {}) };
  });

  // Clienti dei documenti (S3-D) e clienti del CRM (S3-B): un'istanza sola, letta da ClickUp e mai salvata (#59, #74).
  const clientiDocumenti = creaClientiDocumenti({ portale: d.clickup, cfg: d.appCfg, log: app.log });
  // Ambito e campi dei clienti: una sola istanza per lettura (S3-B) e scrittura (S3-C), così la regola è una e gli avvisi non si ripetono.
  const ambitoClienti = creaAmbitoClienti({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, log: app.log });
  const clientiCrm = creaClientiCrm({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, documenti: clientiDocumenti, ambito: ambitoClienti, log: app.log, allineamento: d.allineamento });
  const clientiScrittura = creaClientiScrittura({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, ambito: ambitoClienti, log: app.log });
  // Ticketing in ClickUp (S3-E, #126): stesso strato del portale, regole SLA dal DB, clienti con l'ambito del CRM.
  const ticket = creaServizioTicket({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, sla: d.sla, ambitoClienti, log: app.log });
  // CRM dei lead (#134, #143, #144): pipeline in ClickUp, conversione per copia con le regole dei clienti, email singola e duplicati.
  const pipeline = creaServizioPipeline({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, clienti: clientiScrittura, log: app.log });
  const emailCrm = creaServizioEmailCrm({ pool: d.pool, portale: d.clickup, cfg: d.appCfg, lead: pipeline, clienti: ambitoClienti, log: app.log });
  const duplicati = creaClientiDuplicati({ portale: d.clickup, ambito: ambitoClienti });
  registraLetture(app, { pool: d.pool, clienti: clientiCrm, ticket, clickup: d.clickup, identitaDi: (req) => req.sessione!.email ?? req.sessione!.nome }, '/dashboard/api', [richiediSessione], (req) => ambitoDiSessione(req.sessione!));
  registraOperativo(app, { pool: d.pool, ticket, pipeline, emailCrm, duplicati, cfg: d.appCfg, notif: d.notif, sla: d.sla, blocco: d.blocco, provaChiaveClickUp: d.provaChiaveClickUp, allineamento: d.allineamento, transito: d.transito, clickup: d.clickup, clientiDocumenti, clientiCrm, clientiScrittura, configStore: d.configStore, statoVariabili: d.statoVariabili, riavvio: d.riavvio, verificaIntegrazioni: d.verificaIntegrazioni, rotazioneChiave: d.rotazioneChiave, gotenbergFetch: d.gotenbergFetch, email: d.email }, richiediSessione, cfg.urlBase);
}

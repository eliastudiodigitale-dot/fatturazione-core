import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { Config, DashboardConfig } from './config.js';
import type { Notificatore } from './notifiche.js';
import type { SlaStore } from './sla.js';
import { registraUtente } from './crm-ops.js';
import { creaCsrf, registraOperativo, type DepsOperativo } from './dashboard-api.js';
import { creaTentativiOtp, motivoAccessoCompleto, rinnovaSessione, type MotivoAccesso } from './otp-popup.js';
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
import { COOKIE_LOGIN, COOKIE_SESSIONE, COOKIE_USCITO, DURATA_SESSIONE_S, ambitoDiSessione, permessiDiSessione, apri, creaOidc, ErroreLogin, ErroreServizioLogin, firma, impostaCookie, leggiCookie, nuovoTentativo, richiediOtpRecente, statoOtp, uguali, URL_RIAUTENTICAZIONE, type EsitoOtp, type Oidc, type Sessione } from './dashboard-auth.js';
import { paginaDashboard } from './dashboard-ui.js';
import { ArchivioTransito } from './transito.js';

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
 *  - /otp: è la rotta con cui si inserisce il codice (#213); chiede sessione e csrf, non legge né scrive dati.
 */
export const ROTTE_SENZA_OTP: ReadonlySet<string> = new Set([
  '/dashboard/api/me',
  '/dashboard/api/avvisi/conteggio',
  '/dashboard/api/impostazioni/variabili/servizio',
  '/dashboard/api/otp',
]);

/** Valore di Clear-Site-Data a uscita o sessione scaduta (#158). Senza "cache" (le risposte sono già `no-store`) e senza "cookies": cancellerebbe i cookie di tutto gazzolaelia.it (anche la sessione Keycloak su auth.) e romperebbe logout SSO e login in altre schede; il cookie di sessione si azzera con Max-Age=0. */
export const CLEAR_SITE_DATA = '"storage"';

/**
 * Contenuto del cookie di login firmato. `r`: è una riautenticazione; `u`: sub della sessione d'origine, che resta anche se la sessione manca o scade
 * mentre si inserisce il codice; `o`: al momento di /login la sessione d'origine era valida; `scheda`: l'accesso è in una scheda nuova aperta dal popup.
 */
interface TentativoLogin {
  s: string;
  n: string;
  v: string;
  exp: number;
  r?: number;
  u?: string;
  o?: number;
  scheda?: number;
  /** Primo accesso dopo «Esci»: password e OTP rifatti adesso, controllato al ritorno (auth_time). */
  f?: number;
}

// Cookie di sessione e cookie di login sono firmati con la stessa chiave: ognuno si accetta solo se ha i campi del suo tipo, mai quelli dell'altro.
const eSessione = (x: Sessione | undefined): Sessione | undefined => (typeof x?.sub === 'string' && x.sub !== '' && Array.isArray(x.ruoli) ? x : undefined);
const eTentativo = (x: TentativoLogin | undefined): TentativoLogin | undefined =>
  typeof x?.s === 'string' && typeof x.n === 'string' && typeof x.v === 'string' ? x : undefined;

const pagina = (titolo: string, corpo: string) =>
  `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titolo}</title>` +
  `<body style="font:16px system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5">${corpo}</body></html>`;

/** Dove finisce l'accesso completo aperto in una scheda nuova dal popup dell'OTP (#213). */
const PERCORSO_ACCESSO_FATTO = '/dashboard/accesso-fatto';

/** Pagina di arrivo dopo «Esci». */
const PERCORSO_USCITO = '/dashboard/uscito';

/** Quanti refresh token si tengono al massimo (uno per accesso): oltre, il più vecchio si scarta. */
const MAX_ACCESSI_APERTI = 200;

/** Sotto questo residuo l'OTP della sessione si considera da rinnovare. */
const RESIDUO_MINIMO_S = 30;

const TESTO_ACCESSO_COMPLETO = 'Serve un nuovo accesso.';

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
  // Popup OTP (#213): limite di richieste a parte, per persona, e tentativi per persona e per famiglia di sessioni, in memoria.
  const limiteOtp = creaRateLimit(20, ora);
  const tentativi = creaTentativiOtp({ ora });
  // Refresh token di Keycloak (serve solo a «Esci»): archivio a parte, in RAM e cifrato, per famiglia di sessioni (`origine`). Dopo un riavvio non c'è più.
  const accessi = new ArchivioTransito({ ttlMs: DURATA_SESSIONE_S * 1000, max: MAX_ACCESSI_APERTI, ora });
  app.addHook('onClose', async () => accessi.chiudi());
  if (!cfg.otp) {
    const perche = cfg.otpScartato ? 'nome del client in KEYCLOAK_OTP_CLIENT_ID non valido o uguale a quello del portale' : 'mancano KEYCLOAK_OTP_CLIENT_ID e KEYCLOAK_OTP_CLIENT_SECRET (servono entrambe)';
    app.log.warn({ evento: 'otp_non_configurato' }, `popup OTP non configurato: ${perche}: si chiede l’accesso completo`);
  }

  // Dopo «Esci» anche una copia del cookie non vale più, su nessuna rotta (finché il processo vive).
  const sessioneDa = (req: FastifyRequest) => {
    const s = eSessione(apri<Sessione>(leggiCookie(req.headers.cookie, COOKIE_SESSIONE, sicuro), cfg.sessionSecret, ora()));
    return typeof s?.origine === 'string' && tentativi.uscita(s.origine) ? undefined : s;
  };
  const uscito = (req: FastifyRequest) => leggiCookie(req.headers.cookie, COOKIE_USCITO, sicuro) !== undefined;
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

  // Pagina statica senza script né dati: non afferma nulla di verificato, chi la apre a mano vede solo il testo.
  app.get(PERCORSO_ACCESSO_FATTO, async (_req, reply) =>
    reply.type('text/html; charset=utf-8').send(pagina('Accesso riuscito', '<p>Accesso riuscito. Torna alla scheda di prima: l’operazione riprende da sola. Puoi chiudere questa.</p>')),
  );

  // Pagina statica senza script né dati.
  app.get(PERCORSO_USCITO, async (_req, reply) =>
    reply.type('text/html; charset=utf-8').send(pagina('Sei uscito', '<p>Sei uscito dal portale.</p><p><a href="/dashboard/login">Accedi</a></p>')),
  );

  app.get('/dashboard', async (req, reply) => {
    if (!sessioneDa(req)) return reply.redirect('/dashboard/login');
    const nonce = randomBytes(16).toString('base64');
    reply.header('Content-Type', 'text/html; charset=utf-8');
    // Script e stile inline ammessi solo con il nonce di questa risposta; il browser può chiamare solo questo stesso host.
    reply.header('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-src 'self'; img-src data:; font-src data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    return paginaDashboard(nonce);
  });

  app.get<{ Querystring: { riautentica?: string; scheda?: string } }>('/dashboard/login', async (req, reply) => {
    if (!limiteLogin(req.ip)) return reply.code(429).type('text/html').send(pagina('Troppi tentativi', '<p>Troppi tentativi, riprova tra un minuto.</p>'));
    // Ogni valore di `riautentica` chiede l'accesso completo: il solo OTP lo raccoglie il popup (#213).
    const riautentica = req.query.riautentica !== undefined;
    const sessione = riautentica ? sessioneDa(req) : undefined;
    const t = nuovoTentativo();
    // Dopo «Esci» si rientra solo con password e OTP, anche se la sessione di Keycloak fosse rimasta aperta.
    const dopoUscita = uscito(req);
    let url: string;
    try {
      url = await oidc.urlLogin({ stato: t.stato, nonce: t.nonce, challenge: t.challenge, redirectUri, completa: riautentica || dopoUscita });
    } catch (e) {
      req.log.error({ err: (e as Error).message }, 'login dashboard: Keycloak non raggiungibile');
      return reply.code(502).type('text/html').send(pagina('Accesso non disponibile', '<p>Il servizio di accesso non risponde. Riprova più tardi.</p>'));
    }
    const tentativo: TentativoLogin = {
      s: t.stato, n: t.nonce, v: t.verifier, exp: t.exp,
      ...(riautentica ? { r: 1, ...(sessione ? { u: sessione.sub, o: 1 } : {}) } : {}),
      ...(riautentica && req.query.scheda === '1' ? { scheda: 1 } : {}),
      ...(dopoUscita ? { f: 1 } : {}),
    };
    reply.header('Set-Cookie', impostaCookie(COOKIE_LOGIN, firma(tentativo, cfg.sessionSecret), { maxAgeS: 600, sicuro }));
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
      reply.header('Set-Cookie', impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro }));
      return reply.code(codice).type('text/html').send(pagina('Accesso negato', `<p>${msg}</p><p><a href="/dashboard/login">Riprova</a></p>`));
    };
    if (req.query.error) return negato(403, 'Accesso non concesso.', 'errore_da_keycloak');
    const tentativo = tentativoDa(req);
    const { code, state } = req.query;
    if (!tentativo || !code || !state || !uguali(state, tentativo.s)) return negato(400, 'Richiesta di accesso non valida o scaduta.', 'richiesta_non_valida');
    const riautentica = tentativo.r === 1;
    // Riautenticazione (#112): chi rifà l'accesso deve essere la stessa persona della sessione d'origine (dal cookie di login, anche se la sessione è
    // scaduta o sparita nel frattempo); un'altra persona non prende il posto senza uscire prima.
    const precedente = riautentica ? sessioneDa(req) : undefined;
    const attesi = riautentica ? [tentativo.u, precedente?.sub].filter((x) => x !== undefined) : [];
    let s: Sessione;
    let refresh: string | undefined;
    try {
      ({ sessione: s, refresh } = await oidc.completaLogin({ code, verifier: tentativo.v, nonce: tentativo.n, redirectUri, riautentica: riautentica || tentativo.f === 1 }));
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
        return reply.code(502).type('text/html').send(pagina('Accesso non disponibile', '<p>Il servizio di accesso non risponde. Riprova più tardi.</p><p><a href="/dashboard/login">Riprova</a></p>'));
      }
      if (err.codice) d.notif.accesso?.({ motivo: err.codice, sub: err.soggetto?.sub, ruolo: err.soggetto?.ruolo, ip: req.ip });
      return negato(403, 'Accesso non consentito per questo utente.', err.codice ?? err.message, { sub: err.soggetto?.sub, ruolo: err.soggetto?.ruolo });
    }
    // Il nuovo accesso prende il posto di quello del cookie che aveva il browser.
    // La sua famiglia è revocata: una copia del cookie vecchio non vale più. Le altre schede del browser ricevono il cookie nuovo.
    const sostituita = sessioneDa(req);
    if (typeof sostituita?.origine === 'string' && sostituita.origine !== s.origine) {
      tentativi.esci(sostituita.origine, sostituita.exp);
      accessi.togli(sostituita.origine);
    }
    if (refresh && s.origine) accessi.metti(s.origine, { refresh });
    reply.header('Set-Cookie', [
      impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro }),
      impostaCookie(COOKIE_SESSIONE, firma(s, cfg.sessionSecret), { maxAgeS: DURATA_SESSIONE_S, sicuro }),
      ...(uscito(req) ? [impostaCookie(COOKIE_USCITO, '', { maxAgeS: 0, sicuro })] : []),
    ]);
    // Solo identificativo, ruoli e metodi: niente email né token.
    req.log.info({ evento: 'login', esito: 'ok', sub: s.sub, ruoli: s.ruoli, acr: s.acr, amr: s.amr, rete, ...(riautentica ? { otp_rifatto: true } : {}) }, 'login dashboard');
    // Un accesso rifatto in una sessione ancora aperta non è un nuovo accesso: niente nuovo avviso "login owner". Senza sessione d'origine valida
    // (anche con ?riautentica) è un accesso nuovo e l'avviso parte.
    const rinnovo = riautentica && tentativo.o === 1 && tentativo.u === s.sub;
    if (s.ruoli.includes('owner') && !rinnovo) d.notif.accesso?.({ motivo: 'login_owner', sub: s.sub, ruolo: 'owner', ip: req.ip });
    return reply.redirect(tentativo.scheda === 1 ? PERCORSO_ACCESSO_FATTO : '/dashboard');
  });

  // «Esci»: la pagina manda una fetch senza corpo con X-Richiesta (un form darebbe 415). Non chiede la sessione: anche a sessione scaduta i cookie si
  // azzerano. Risponde subito; la sessione di Keycloak si chiude dopo, dal server, senza far aspettare il browser e senza passare da Keycloak.
  app.post('/dashboard/logout', { preHandler: [creaCsrf(cfg.urlBase)] }, async (req, reply) => {
    // Prima di azzerare il cookie: la sua famiglia non vale più, nemmeno con una copia del cookie.
    const uscente = sessioneDa(req);
    let refresh: string | undefined;
    if (typeof uscente?.origine === 'string') {
      tentativi.esci(uscente.origine, uscente.exp);
      refresh = accessi.leggi<{ refresh: string }>(uscente.origine)?.refresh;
      accessi.togli(uscente.origine);
    }
    const sub = uscente?.sub ?? null;
    req.log.info({ evento: 'logout', sub }, 'logout dashboard');
    reply.header('Clear-Site-Data', CLEAR_SITE_DATA);
    // Anche il cookie di login: un tentativo rimasto a metà non deve lasciare la sua sessione d'origine a chi entra dopo l'uscita.
    reply.header('Set-Cookie', [
      impostaCookie(COOKIE_SESSIONE, '', { maxAgeS: 0, sicuro }),
      impostaCookie(COOKIE_LOGIN, '', { maxAgeS: 0, sicuro }),
      impostaCookie(COOKIE_USCITO, '1', { maxAgeS: DURATA_SESSIONE_S, sicuro }),
    ]);
    // Solo l'esito nel log. Senza refresh token (riavvio, client che non lo dà) resta il cookie di «uscito»: per rientrare servono password e OTP.
    if (refresh)
      void oidc.chiudiAccesso(refresh).then((chiusa) => req.log[chiusa ? 'info' : 'warn']({ evento: 'logout_keycloak', esito: chiusa ? 'chiusa' : 'non_chiusa', sub }, 'logout: sessione di Keycloak'));
    else if (uscente) req.log.info({ evento: 'logout_keycloak', esito: 'senza_token', sub }, 'logout: sessione di Keycloak');
    return { url: PERCORSO_USCITO };
  });

  const motivoOtp = (s: Sessione): MotivoAccesso | undefined => (otpAttivo ? motivoAccessoCompleto(s, cfg, tentativi, ora()) : 'non_configurato');
  const accessoCompleto = (reply: FastifyReply, motivo: MotivoAccesso) =>
    reply.code(403).send({ codice: 'accesso_completo', motivo, errore: TESTO_ACCESSO_COMPLETO, url_login: URL_RIAUTENTICAZIONE });

  // Popup OTP (#213): la persona la dice solo la sessione firmata, il browser manda solo il codice. Mai il codice, l'utente, i token o le risposte
  // di Keycloak nei log e nelle risposte. Non tocca il DB: funziona a numerazione ferma. Non risponde mai rifai_login né otp_richiesto.
  if (otpAttivo)
    app.post<{ Body: { codice: string } }>(
      '/dashboard/api/otp',
      {
        bodyLimit: 1024,
        schema: { body: { type: 'object', additionalProperties: false, required: ['codice'], properties: { codice: { type: 'string', pattern: '^[0-9]{6,8}$' } } } },
        // Il limite si conta dopo sessione e csrf, per persona: un anonimo (o un altro sito) non può chiudere il popup a chi è dentro.
        preHandler: [
          richiediSessione,
          creaCsrf(cfg.urlBase),
          async (req, reply) => {
            if (!limiteOtp(req.sessione!.sub)) return reply.code(429).header('Retry-After', '60').send({ codice: 'attendi', errore: 'Troppi tentativi, aspetta un minuto.', attesa_s: 60 });
          },
        ],
      },
      async (req, reply) => {
        const s = req.sessione!;
        const attuale = statoOtp(s, ora());
        // Già rinnovato (un'altra scheda): a Keycloak non si chiede nulla.
        if (attuale.valido && attuale.residuo_s >= RESIDUO_MINIMO_S) return { ok: true, otp: { ...attuale, attivo: true } };
        const motivo = motivoOtp(s);
        if (motivo) return accessoCompleto(reply, motivo);
        const { utente, origine } = s as Sessione & { utente: string; origine: string };
        // Prenotazione sincrona, prima di ogni await: due invii insieme fanno una sola chiamata.
        const posto = tentativi.prenota(s.sub);
        if (!posto.ok) return reply.code(429).header('Retry-After', String(posto.attesa_s)).send({ codice: 'attendi', errore: 'Aspetta qualche secondo e riprova.', attesa_s: posto.attesa_s });
        const rete = reteDi(req.ip);
        const registro = (esito: string) => ({ evento: 'otp', esito, sub: s.sub, rete });
        try {
          let esito: EsitoOtp;
          try {
            esito = await oidc.verificaOtp({ utente, sub: s.sub, codice: req.body.codice, nonChiusa: () => req.log.warn(registro('otp_sessione_non_chiusa'), 'otp: sessione di Keycloak non chiusa') });
          } catch (e) {
            req.log.error({ ...registro('guasto'), errMsg: e instanceof ErroreServizioLogin ? e.message : (e as Error).name }, 'otp: servizio di accesso non disponibile');
            return reply.code(503).send({ codice: 'accesso_non_disponibile', errore: 'Il servizio di accesso non risponde. Riprova.' });
          }
          if (esito === 'client_rifiutato') {
            req.log.error(registro(esito), 'otp: Keycloak rifiuta il client del popup (controllare le due variabili)');
            return accessoCompleto(reply, 'non_configurato');
          }
          if (esito === 'errato' || esito === 'altro_utente') {
            const r = tentativi.errore(origine, s.sub, s.exp);
            req.log.warn(registro(esito), 'otp: codice non accettato');
            if (esito === 'altro_utente') return accessoCompleto(reply, 'mfa_mancante');
            if (r.chiuso) return accessoCompleto(reply, 'troppi_errori');
            return reply.code(422).send({ codice: 'otp_errato', errore: 'Codice non accettato. Aspetta che l’app ne mostri uno nuovo e riprova.', tentativi_rimasti: r.rimasti });
          }
          // Uscita mentre Keycloak rispondeva: un codice mandato un attimo prima del logout non rimette in vita la sessione.
          if (tentativi.uscita(origine)) return accessoCompleto(reply, 'uscita');
          const adesso = ora();
          const maxAgeS = s.exp - Math.floor(adesso / 1000);
          if (maxAgeS <= 0) return reply.code(401).header('Clear-Site-Data', CLEAR_SITE_DATA).send({ errore: 'sessione scaduta o assente' });
          tentativi.successo(origine);
          const nuova = rinnovaSessione(s, adesso);
          reply.header('Set-Cookie', impostaCookie(COOKIE_SESSIONE, firma(nuova, cfg.sessionSecret), { maxAgeS, sicuro }));
          req.log.info(registro(esito), 'otp accettato');
          return { ok: true, otp: { ...statoOtp(nuova, adesso), attivo: true } };
        } finally {
          tentativi.libera(s.sub);
        }
      },
    );

  app.get('/dashboard/api/me', { preHandler: [richiediSessione] }, async (req) => {
    const s = req.sessione!;
    const a = ambitoDiSessione(s);
    // sub: la pagina controlla che dopo il codice OTP la persona sia la stessa. `utente` e `origine` della sessione non escono mai.
    const motivo = motivoOtp(s);
    return { sub: s.sub, nome: s.nome, email: s.email, ruoli: s.ruoli, business: a.business, soldi: a.soldi, permessi: permessiDiSessione(s), otp: { ...statoOtp(s, ora()), attivo: otpAttivo, rinnovabile: motivo === undefined, ...(motivo ? { motivo } : {}), ...(typeof s.auth_time === 'number' ? { auth_time: s.auth_time } : {}) },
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

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from 'fastify';
import type pg from 'pg';
import type { Config, Tipo } from './config.js';
import { creaVerificaToken, type Chiamante } from './auth.js';
import { creaRateLimit } from './ratelimit.js';
import type { Blocco } from './blocco.js';
import { avvisiBusta, controllaBusta, schemaBusta, type Busta } from './busta.js';
import { cambiaStato, elenco, ErroreStato, perRef, riepilogo, storico, vistaLeggera } from './documenti.js';
import { contestoEmissione, controllaRifProforma, rifiutaSeConvertita, riservaBusta } from './emissione.js';
import { businessAttivo } from './business.js';
import { conLockDocumento } from './lock-documento.js';
import { rifiutaSeFatturataInClickUp } from './proforma-annullo.js';
import { creaControlloFatture } from './fattura-controllo.js';
import { opDaPortale } from './fattura-sdi.js';
import type { ArchivioTransito } from './transito.js';
import type { Stato } from './stati.js';
import type { Eventi } from './eventi.js';
import type { StripeApi } from './stripe.js';
import { firmaGcValida } from './gocardless.js';
import { senzaEmail, type Notificatore } from './notifiche.js';
import { AMBITO_TOTALE, ErroreKpi, ErroreRichiesta, registraLetture } from './api-crm.js';
import { ErroreTicket } from './ticket.js';
import { ErroreCrm } from './crm-ops.js';
import { ErroreMigrazioneMancante, MESSAGGIO_MIGRAZIONE_006, traduciErrorePagamenti } from './pagamenti.js';
import { ErroreSla, SlaStore } from './sla.js';
import { riduciRete } from './audit.js';
import { registraDashboard, type DepsDashboard } from './dashboard.js';
import { ErroreCodaClickUpPiena, ErroreClickUpSolaLettura } from './clickup.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';

export interface DepsApp {
  cfg: Config;
  pool: pg.Pool;
  blocco: Blocco;
  eventi: Eventi;
  stripe?: StripeApi;
  logger?: FastifyServerOptions['logger'];
  notif?: Notificatore;
  /** Prove: sostituisce fetch e orologio del login Keycloak. */
  dashboard?: Pick<DepsDashboard, 'fetchFn' | 'gotenbergFetch' | 'email' | 'ora' | 'otpStepUp'>;
  /** Regole SLA; se manca se ne crea uno sul pool. */
  sla?: SlaStore;
  /** Archivio in RAM dei dati in transito (#75, #81); se manca si usa quello del processo. */
  transito?: ArchivioTransito;
  /** Strato ClickUp del portale (corsia interattiva + cache, #59, #65). Senza ClickUp configurato manca e il portale funziona come prima. */
  clickup?: PortaleClickUp;
  /** Aggiornamento automatico da ClickUp (#191): creato e pianificato da src/index.ts. */
  allineamento?: DepsDashboard['allineamento'];
  /** Variabili attive (#91, #100): store condiviso, stato delle variabili in uso, riavvio automatico e verifica delle integrazioni. Opzionali: senza, il portale funziona come prima. */
  variabili?: Pick<DepsDashboard, 'configStore' | 'statoVariabili' | 'riavvio' | 'verificaIntegrazioni' | 'rotazioneChiave' | 'provaChiaveClickUp'>;
}

declare module 'fastify' {
  interface FastifyRequest {
    chiamante?: Chiamante;
  }
}

/** Percorso senza email, scritta con "@" o con "%40" (anche in parametri di percorso come ";a=mario@e.it"). */
function percorsoPulito(percorso: string): string {
  // Segmento per segmento, così l'email sostituita non si porta via il resto del percorso.
  return percorso
    .split('/')
    .map((segmento) => {
      let decodificato = segmento;
      try {
        decodificato = decodeURIComponent(segmento);
      } catch {
        // "%" non valido: si controlla solo la forma grezza.
      }
      if (senzaEmail(segmento) === segmento && senzaEmail(decodificato) === decodificato) return segmento;
      // C'è un'email: si registra la forma decodificata con l'email sostituita.
      return senzaEmail(decodificato);
    })
    .join('/');
}

/**
 * URL da registrare (#59): solo il percorso, mai la query string (le ricerche ?q= contengono nomi ed email) né il frammento.
 * I NOMI dei parametri vanno a parte (`parametri`), mai i valori.
 */
export function urlPerRegistro(url: string): { url: string; parametri?: string[] } {
  const cut = url.search(/[?#]/);
  const percorso = percorsoPulito(cut < 0 ? url : url.slice(0, cut));
  if (cut < 0 || url[cut] === '#') return { url: percorso };
  const query = url.slice(cut + 1).split('#')[0] ?? '';
  const nomi = query
    .split('&')
    .map((p) => p.split('=')[0] ?? '')
    // Solo nomi che sembrano nomi di parametro: una query senza "=" (?mario@esempio.it) non deve finire nel log come "nome".
    .filter((n) => /^[A-Za-z0-9_.[\]-]{1,40}$/.test(n));
  const parametri = [...new Set(nomi)].slice(0, 20);
  return parametri.length ? { url: percorso, parametri } : { url: percorso };
}

export const opzioniLogger = {
  level: process.env.LOG_LEVEL ?? 'info',
  // Mai segreti né PII (#59): niente header di autorizzazione/firma, niente body, niente query string (solo i nomi dei parametri),
  // IP ridotto a /24 (IPv4) o /48 (IPv6) come nel registro (#58 D12).
  redact: { paths: ['req.headers.authorization', 'req.headers["stripe-signature"]', 'req.headers["webhook-signature"]'], remove: true },
  serializers: {
    req: (r: FastifyRequest) => ({ method: r.method, ...urlPerRegistro(r.url), host: r.host, remoteAddress: riduciRete(r.ip) ?? undefined, remotePort: r.socket?.remotePort }),
  },
};

/** Funzioni del browser che il portale non usa: tutte spente (#158). */
export const PERMISSIONS_POLICY = ['accelerometer', 'camera', 'display-capture', 'geolocation', 'gyroscope', 'hid', 'magnetometer', 'microphone', 'midi', 'payment', 'serial', 'usb'].map((f) => `${f}=()`).join(', ');

const STATI_API: Stato[] = ['creato', 'inviato_sdi', 'consegnato'];

export async function creaApp(deps: DepsApp): Promise<FastifyInstance> {
  const { cfg, pool, blocco, eventi } = deps;
  const app = Fastify({
    logger: deps.logger ?? opzioniLogger,
    bodyLimit: cfg.bodyLimit,
    trustProxy: true,
    disableRequestLogging: false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, allErrors: false } },
  });
  const ctxEmissione = contestoEmissione(cfg, deps.transito);
  const verifica = creaVerificaToken(cfg.tokens);
  const limite = creaRateLimit(cfg.rateLimitPerMin);
  // I webhook arrivano a raffiche (rinvii Stripe, batch GoCardless): limite più largo, separato dalle API.
  const limiteWebhook = creaRateLimit(cfg.rateLimitPerMin * 5);

  app.addHook('onSend', async (_req, reply) => {
    reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'no-store');
    // Browser (#158): niente sensori né pagamenti, nessuna finestra condivisa con altri siti, risorse caricabili solo da questo sito.
    reply.header('Permissions-Policy', PERMISSIONS_POLICY);
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
  });

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown; code?: string }, req, reply) => {
    // Migrazione 006 non applicata (colonne o tabella dei pagamenti mancanti): 503 con un messaggio chiaro, in qualunque rotta.
    if (traduciErrorePagamenti(err) instanceof ErroreMigrazioneMancante) {
      req.log.error({ err: { message: MESSAGGIO_MIGRAZIONE_006, pg: err.code } }, 'migrazione 006 non applicata');
      return reply.code(503).send({ errore: MESSAGGIO_MIGRAZIONE_006, codice: 'migrazione_006_mancante' });
    }
    // ClickUp non risponde o la coda del portale è piena: solo il codice nei log, mai il messaggio né il percorso richiesto (#59).
    // Prova locale con ClickUp vero (#148): scrittura rifiutata dal client, mai un 500.
    if (err instanceof ErroreClickUpSolaLettura) {
      req.log.warn({ evento: 'locale_sola_lettura' }, 'scrittura ClickUp bloccata (sola lettura)');
      return reply.code(403).send({ errore: 'locale_sola_lettura' });
    }
    if (err instanceof ErroreClickUpNonDisponibile) {
      req.log.warn({ evento: 'clickup_non_disponibile' }, 'ClickUp non disponibile');
      return reply.code(502).send({ errore: 'clickup_non_disponibile' });
    }
    if (err instanceof ErroreCodaClickUpPiena) {
      req.log.warn({ evento: 'clickup_coda_piena' }, 'coda ClickUp piena');
      return reply.code(503).send({ errore: 'clickup_coda_piena' });
    }
    if (err instanceof ErroreStato || err instanceof ErroreTicket) return reply.code(err.codice).send({ errore: err.message });
    if (err instanceof ErroreCrm) return reply.code(err.codice).send({ errore: err.message, ...err.extra });
    if (err instanceof ErroreRichiesta || err instanceof ErroreKpi || err instanceof ErroreSla) return reply.code(400).send({ errore: err.message });
    if (err.validation) return reply.code(400).send({ errore: 'richiesta non valida', dettaglio: err.message });
    const sc = err.statusCode ?? 500;
    if (sc === 413) return reply.code(413).send({ errore: 'body troppo grande' });
    if (sc < 500) return reply.code(sc).send({ errore: 'richiesta non valida' });
    req.log.error({ err: { message: err.message, code: err.code } }, 'errore interno');
    return reply.code(500).send({ errore: 'errore interno' });
  });

  const nonBloccato = async (_req: FastifyRequest, reply: FastifyReply) => {
    if (blocco.bloccato) return reply.code(503).send({ errore: 'servizio in modalità bloccata' });
  };
  const autentica = (ammessi: Chiamante[]) => async (req: FastifyRequest, reply: FastifyReply) => {
    const chi = verifica(req.headers.authorization);
    if (!chi) return reply.code(401).send({ errore: 'non autorizzato' });
    if (!limite(chi)) return reply.code(429).send({ errore: 'troppe richieste' });
    if (!ammessi.includes(chi)) return reply.code(403).send({ errore: 'non consentito' });
    req.chiamante = chi;
  };
  const tutti: Chiamante[] = ['n8n', 'dashboard', 'owner'];

  // A servizio bloccato il pod riceve traffico (la prontezza k8s è /healthz, #210): le API dei documenti e i webhook restano chiusi come quando non lo riceveva.
  app.addHook('onRequest', async (req, reply) => {
    if (blocco.bloccato && req.routeOptions.url?.startsWith('/v1/')) return reply.code(503).send({ errore: 'servizio in modalità bloccata' });
  });

  // --- salute
  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await pool.query('SELECT 1');
    } catch {
      return reply.code(503).send({ pronto: false });
    }
    if (blocco.bloccato) return reply.code(503).send({ pronto: false, bloccato: true });
    return { pronto: true };
  });

  const notif: Notificatore = deps.notif ?? { anomalia() {} };
  const controlloFatture = deps.clickup && cfg.clickup ? creaControlloFatture({ pool, notif, cu: cfg.clickup, ops: opDaPortale(deps.clickup) }) : undefined;

  // --- API documenti
  app.post<{ Body: Busta }>(
    '/v1/documenti',
    { schema: { body: schemaBusta }, preHandler: [autentica(tutti), nonBloccato] },
    async (req, reply) => {
      const b = req.body;
      const errore = controllaBusta(b, req.chiamante!);
      if (errore) return reply.code(400).send({ errore, codice: 'busta_non_valida' });
      if (b.rif_proforma) {
        const e = await controllaRifProforma(pool, b.rif_proforma);
        if (e) return reply.code(400).send(e);
      }
      if (b.auto_versione) {
        // Prima ref non annullata tra base, |v2, |v3, ...: un nuovo "invia" dopo un NO prende un numero nuovo,
        // mentre i ritentativi dello stesso invio ritrovano lo stesso documento (stessa ref, stesso numero).
        const base = b.ref;
        let scelta: { ref: string; versione?: number } | undefined;
        for (let v = 1; v <= 99 && !scelta; v++) {
          const cand = v === 1 ? base : `${base}|v${v}`;
          const esiste = await perRef(pool, cand);
          if (!esiste || esiste.stato !== 'annullato') scelta = { ref: cand, versione: v === 1 ? undefined : v };
        }
        if (!scelta) return reply.code(409).send({ errore: 'troppi rifacimenti per questo progetto', codice: 'versioni_esaurite' });
        b.ref = scelta.ref;
        b.versione = scelta.versione;
        delete b.auto_versione;
      }
      // Attività valida (#4, #187): vale per tutte le fonti, n8n compreso (manda l'id dello spazio ClickUp). Nessun numero consumato.
      if (!(await businessAttivo(pool, b.business))) {
        if (b.fonte !== 'clickup') return reply.code(400).send({ errore: 'attività sconosciuta o archiviata', codice: 'business_non_valido' });
        deps.notif?.anomalia('documento_business_sconosciuto', { tipo: b.tipo });
        return reply.code(422).send({ errore: 'attività sconosciuta o archiviata: serve l’id dello spazio ClickUp di un’attività registrata in Impostazioni > Business', codice: 'business_non_valido' });
      }
      // Numero nuovo di fattura: prima il confronto con ClickUp (#4, #117). Una ref già riservata resta idempotente.
      if (controlloFatture && b.tipo === 'fattura' && !(await perRef(pool, b.ref)))
        await controlloFatture({ taskProforma: b.rif_proforma ? (await perRef(pool, b.rif_proforma))?.clickup_task_id : undefined });
      const esito = await riservaBusta(pool, b, ctxEmissione);
      // Stessa ref = stesso documento. Se i dati sono diversi non si sovrascrive nulla: lo si dice al chiamante.
      if (!esito.ok) {
        if (esito.codice === 'ref_con_dati_diversi') req.log.warn({ ref: esito.d.ref, numero: esito.d.numero }, 'ref già usata con dati diversi');
        return reply.code(409).send({ errore: esito.errore, codice: esito.codice, documento: esito.documento });
      }
      const d = esito.d;
      esito.conserva(); // cliente e righe in RAM cifrata fino alla creazione della task: nel DB non restano (#74, #81)
      req.log.info({ ref: d.ref, numero: d.numero, anno: d.anno, tipo: d.tipo }, 'riserva');
      return { ...vistaLeggera(d), avvisi: avvisiBusta(b) };
    },
  );

  app.get('/v1/riepilogo', { preHandler: autentica(tutti) }, async () => ({
    servizio: { bloccato: blocco.bloccato, motivo: blocco.bloccato ? blocco.motivo : null },
    ...(await riepilogo(pool, cfg.riconciliazione.riservatoMaxOre)),
  }));

  app.get<{ Params: { ref: string } }>('/v1/documenti/:ref/storico', { preHandler: autentica(tutti) }, async (req, reply) => {
    const d = await perRef(pool, req.params.ref);
    if (!d) return reply.code(404).send({ errore: 'documento non trovato' });
    return { ref: d.ref, storico: await storico(pool, d.ref) };
  });

  app.get<{ Params: { ref: string } }>('/v1/documenti/:ref', { preHandler: autentica(tutti) }, async (req, reply) => {
    const d = await perRef(pool, req.params.ref);
    if (!d) return reply.code(404).send({ errore: 'documento non trovato' });
    const nota = d.business !== null && (await pool.query('SELECT 1 FROM business WHERE id = $1', [d.business])).rows.length > 0;
    return { ...vistaLeggera(d), fonte: d.fonte, business: nota ? d.business : null, clickup_task_id: d.clickup_task_id };
  });

  app.get<{ Querystring: { stato?: Stato; da?: string; tipo?: Tipo; anno?: string; limite?: string } }>(
    '/v1/documenti',
    {
      preHandler: autentica(tutti),
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            stato: { type: 'string', enum: ['riservato', 'creato', 'inviato_sdi', 'consegnato', 'annullato'] },
            da: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}' , maxLength: 40 },
            tipo: { type: 'string', enum: ['fattura', 'proforma', 'nota_credito'] },
            anno: { type: 'string', pattern: '^\\d{4}$' },
            limite: { type: 'string', pattern: '^\\d{1,4}$' },
          },
        },
      },
    },
    async (req, reply) => {
      const q = req.query;
      if (q.da && Number.isNaN(Date.parse(q.da))) return reply.code(400).send({ errore: 'data non valida' });
      const righe = await elenco(pool, { stato: q.stato, da: q.da, tipo: q.tipo, anno: q.anno ? Number(q.anno) : undefined, limite: Math.min(Number(q.limite ?? 500), 1000) });
      return { documenti: righe };
    },
  );

  app.post<{ Params: { ref: string }; Body: { a_stato: Stato; clickup_task_id?: string; dettaglio?: Record<string, unknown> } }>(
    '/v1/documenti/:ref/stato',
    {
      preHandler: autentica(tutti),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['a_stato'],
          properties: {
            a_stato: { type: 'string', enum: STATI_API },
            clickup_task_id: { type: 'string', minLength: 1, maxLength: 64 },
            dettaglio: { type: 'object', maxProperties: 20 },
          },
        },
      },
    },
    async (req) => {
      const d = await cambiaStato(pool, req.params.ref, req.body.a_stato, {
        clickupTaskId: req.body.clickup_task_id,
        dettaglio: { ...(req.body.dettaglio ?? {}), da: req.chiamante },
      });
      if (d.stato !== 'riservato') ctxEmissione.transito.togli(d.ref); // task creata o documento chiuso: cliente e righe non servono più in RAM (#75, #81)
      req.log.info({ ref: d.ref, stato: d.stato }, 'cambio stato');
      return vistaLeggera(d);
    },
  );

  app.post<{ Params: { ref: string }; Body: { motivo: string } }>(
    '/v1/documenti/:ref/annulla',
    {
      preHandler: autentica(['owner', 'n8n']),
      schema: { body: { type: 'object', additionalProperties: false, required: ['motivo'], properties: { motivo: { type: 'string', minLength: 5, maxLength: 1000 } } } },
    },
    async (req, reply) => {
      // n8n può annullare SOLO una proforma sua (fonte clickup) non ancora in ClickUp (stato riservato):
      // è il NO all'approvazione su Telegram. Tutto il resto resta riservato al token owner.
      if (req.chiamante === 'n8n') {
        const d0 = await perRef(pool, req.params.ref);
        if (!d0) return reply.code(404).send({ errore: 'documento non trovato' });
        if (d0.tipo !== 'proforma' || d0.fonte !== 'clickup' || d0.stato !== 'riservato')
          return reply.code(403).send({ errore: 'n8n può annullare solo proforme proprie non ancora create in ClickUp' });
      }
      // Stesse regole del portale: una proforma già convertita in fattura non si annulla (nel DB, sotto il lock e nella stessa transazione),
      // né se la fattura è solo in ClickUp. Una proforma senza task (il NO di n8n) non tocca ClickUp.
      const annulla = () =>
        conLockDocumento(pool, req.params.ref, async () => {
          const prima = await perRef(pool, req.params.ref);
          // Riletto sotto il lock: se nell'attesa il worker ha creato la task, per n8n non è più annullabile.
          if (req.chiamante === 'n8n' && prima && prima.stato !== 'riservato') throw new ErroreCrm(403, 'n8n può annullare solo proforme proprie non ancora create in ClickUp');
          if (prima?.tipo === 'proforma' && prima.stato !== 'annullato') await rifiutaSeFatturataInClickUp({ cfg, portale: deps.clickup, log: req.log }, prima);
          return cambiaStato(pool, req.params.ref, 'annullato', {
            noteAnnullo: req.body.motivo,
            dettaglio: { da: req.chiamante },
            dopo: (c, doc) => (doc.tipo === 'proforma' ? rifiutaSeConvertita(c, doc) : Promise.resolve()),
          });
        });
      // Il nodo di n8n ignora gli errori e non ritenta: un 409 perderebbe l'annullo. Se il documento è occupato (worker) si aspetta il lock, entro il
      // tempo massimo della sua richiesta (20 s); saltarlo lascerebbe una task orfana creata dal worker.
      let d;
      for (let tentativo = 0; ; tentativo++) {
        try {
          d = await annulla();
          break;
        } catch (e) {
          if (req.chiamante !== 'n8n' || tentativo >= 30 || !(e instanceof ErroreCrm && e.extra?.codice === 'documento_in_lavorazione')) throw e;
          await new Promise((ok) => setTimeout(ok, 500));
        }
      }
      ctxEmissione.transito.togli(d.ref); // annullato: non va più in ClickUp
      req.log.info({ ref: d.ref, stato: d.stato }, 'annullo');
      return vistaLeggera(d);
    },
  );

  // --- CRM e ticket: letture vuote finché non sono su ClickUp (#59, #74, S3)
  registraLetture(app, { pool }, '/v1', [autentica(tutti)], () => AMBITO_TOTALE);
  const sla = deps.sla ?? new SlaStore(pool);
  if (cfg.dashboard)
    await registraDashboard(app, {
      pool,
      cfg: cfg.dashboard,
      appCfg: cfg,
      notif,
      sla,
      blocco,
      allineamento: deps.allineamento,
      transito: ctxEmissione.transito,
      clickup: deps.clickup,
      ...deps.variabili,
      ...deps.dashboard,
    });

  // --- webhook: body grezzo, firma verificata prima di tutto il resto
  await app.register(async (wh) => {
    wh.removeAllContentTypeParsers();
    wh.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

    wh.post('/webhooks/stripe', async (req, reply) => {
      if (!deps.stripe || !cfg.pagamentiTipo) return reply.code(404).send();
      // Bloccato: 503 e nulla in coda, il fornitore ritenta.
      if (blocco.bloccato) return reply.code(503).send();
      if (!limiteWebhook('stripe')) return reply.code(429).send();
      const firma = req.headers['stripe-signature'];
      let ev: Awaited<ReturnType<StripeApi['verifica']>>;
      try {
        if (typeof firma !== 'string') throw new Error('firma');
        ev = await deps.stripe.verifica(req.body as Buffer, firma);
      } catch {
        return reply.code(400).send({ errore: 'firma non valida' });
      }
      const id = await eventi.registra('stripe', ev.id, ev);
      reply.code(200).send({ ricevuto: true });
      if (id) setImmediate(() => void eventi.elabora(id).catch((e: Error) => req.log.error({ err: e.message }, 'elaborazione stripe')));
      return reply;
    });

    wh.post('/webhooks/gocardless', async (req, reply) => {
      if (!cfg.gocardless || !cfg.pagamentiTipo) return reply.code(404).send();
      if (blocco.bloccato) return reply.code(503).send();
      if (!limiteWebhook('gocardless')) return reply.code(429).send();
      const body = req.body as Buffer;
      const firma = req.headers['webhook-signature'];
      if (!firmaGcValida(body, typeof firma === 'string' ? firma : undefined, cfg.gocardless.webhookSecret)) return reply.code(498).send();
      let lista: { id?: unknown }[];
      try {
        const parsed = JSON.parse(body.toString('utf8')) as { events?: unknown };
        if (!Array.isArray(parsed.events) || parsed.events.length > 250) throw new Error('events');
        lista = parsed.events as { id?: unknown }[];
      } catch {
        return reply.code(400).send();
      }
      const nuovi: string[] = [];
      for (const ev of lista) {
        if (typeof ev.id !== 'string') continue;
        const id = await eventi.registra('gocardless', ev.id, ev);
        if (id) nuovi.push(id);
      }
      reply.code(204).send();
      setImmediate(async () => {
        for (const id of nuovi) await eventi.elabora(id).catch((e: Error) => req.log.error({ err: e.message }, 'elaborazione gocardless'));
      });
      return reply;
    });
  });

  return app;
}

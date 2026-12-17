// API del portale: pipeline CRM dei lead con backend in ClickUp (#134, #143, #144): elenco e kanban, dettaglio, creazione e modifica, cambio stato, note come commenti,
// promemoria ("Da fare"), statistiche, conversione in cliente, email singola, duplicati dei clienti, viste salvate. Registrata da registraOperativo (src/dashboard-api.ts).
// Nessuna tabella dei lead nel DB (#59, #74): src/crm-pipeline.ts legge e scrive su ClickUp. Il solo DB è il registro operazioni e le viste salvate (src/crm-viste.ts).
//
// Permessi (come i clienti, src/dashboard-auth.ts): le letture richiedono la sessione; creare, modificare, convertire e scrivere email = crmAnagrafica (owner e
// amministrazione); note e il solo promemoria = crmScrive (anche assistenza). Ogni scrittura controlla prima il ruolo (403) e poi l'ambito dell'attività (404 per ciò che
// non è tuo). L'OTP recente (#112, #118) è un controllo unico su tutto /dashboard/api, quindi vale anche per conversione ed email. Senza ClickUp le scritture
// rispondono 501 `non_disponibile` e gli elenchi sono vuoti, come prima.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { businessSchema, consenti, ctx, obj, testo, testoOVuoto, type Guardie } from './api-comune.js';
import { ErroreRichiesta } from './api-crm.js';
import { richiediAccessoRecente } from './dashboard-auth.js';
import type { ContestoScrittura } from './clienti-scrittura.js';
import { nonDisponibile } from './crm-ops.js';
import { creaClienteEmail } from './email-brevo.js';
import { CHIAVI_PIPELINE, type ChiavePipeline, type FiltroLead, type ModificaLead, type NuovoLead } from './crm-pipeline.js';
import { eliminaVista, elencoViste, salvaVista } from './crm-viste.js';

const MINUTI_ACCESSO_RECENTE = 15;
const idTask = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' };
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const giorno = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const valoreCampo = { anyOf: [{ type: 'string', maxLength: 4000 }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }] };
const campiGenerici = { type: 'object', maxProperties: 40, propertyNames: idTask, additionalProperties: valoreCampo };
const proprieta = {
  nome: testo(200),
  stato: { type: 'string', minLength: 1, maxLength: 100 },
  assegnato_a: nullable({ type: 'string', maxLength: 254 }),
  valore: nullable({ type: 'number', minimum: 0, maximum: 1_000_000_000 }),
  followup: nullable(giorno),
  campi: campiGenerici,
};
const corpoModifica = obj({ ...proprieta, business: businessSchema });
const corpoCrea = obj({ pipeline: { type: 'string', enum: [...CHIAVI_PIPELINE] }, business: businessSchema, ...proprieta, nome: testoOVuoto(200) });
const corpoEmail = obj({ oggetto: testoOVuoto(200), testo: testoOVuoto(8000) });
const schemaQuery = (nomi: string[]) => ({ type: 'object', additionalProperties: false, properties: Object.fromEntries(nomi.map((n) => [n, { type: 'string', maxLength: 200 }])) });
const QUERY_LEAD = schemaQuery(['pipeline', 'business', 'stato', 'q', 'assegnato', 'mie', 'chiusi', 'scaduti', 'ordine', 'limite', 'offset']);
const QUERY_DAFARE = schemaQuery(['pipeline', 'business', 'assegnato', 'mie', 'solo_conteggio']);
const QUERY_STAT = schemaQuery(['pipeline', 'business']);

type Query = Record<string, string | undefined>;
const lista = (s?: string): string[] | undefined => {
  const v = s?.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20);
  return v?.length ? v : undefined;
};
const vero = (s: string | undefined, nome: string): boolean => {
  if (s === undefined || s === '' || s === 'false' || s === '0') return false;
  if (s === 'true' || s === '1') return true;
  throw new ErroreRichiesta(`${nome} non valido`);
};
const intero = (s: string | undefined, nome: string, min: number, max: number): number | undefined => {
  if (s === undefined || s === '') return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < min || n > max) throw new ErroreRichiesta(`${nome} non valido`);
  return n;
};
const pipelineDa = (s?: string): ChiavePipeline[] | undefined => {
  const v = lista(s);
  for (const x of v ?? []) if (!(CHIAVI_PIPELINE as readonly string[]).includes(x)) throw new ErroreRichiesta(`pipeline non valida: ${x}`);
  return v as ChiavePipeline[] | undefined;
};

/** Filtri dell'elenco dei lead dai parametri della richiesta (valori sconosciuti: 400). `chi` serve a "assegnati a me". */
export function filtroLead(q: Query, chi: string): FiltroLead {
  const ordine = q.ordine;
  if (ordine && !['followup', 'recenti', 'nome', 'valore'].includes(ordine)) throw new ErroreRichiesta('ordine non valido');
  return {
    chi,
    pipeline: pipelineDa(q.pipeline),
    business: lista(q.business),
    stati: lista(q.stato),
    q: q.q?.trim() || undefined,
    assegnato: vero(q.mie, 'mie') ? chi : q.assegnato || undefined,
    chiusi: vero(q.chiusi, 'chiusi'),
    scaduti: vero(q.scaduti, 'scaduti'),
    ordine: ordine as FiltroLead['ordine'],
    limite: intero(q.limite, 'limite', 1, 500),
    offset: intero(q.offset, 'offset', 0, 1_000_000),
  };
}

export function registraCrmPipeline(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const P = '/dashboard/api';
  const { lettura, scrittura } = guardie;
  const servizio = () => {
    if (!deps.pipeline?.attivo) throw nonDisponibile();
    return deps.pipeline;
  };
  /** Chi scrive, per il registro operazioni: solo il sub (mai nome o email, #76), i ruoli e la rete; con l'esito dell'accesso recente per il cambio di attività. */
  const contesto = (req: FastifyRequest): ContestoScrittura => {
    const s = ctx(req).s;
    return { sub: s.sub, ruoli: s.ruoli.join(','), rete: req.ip, rifaiLogin: richiediAccessoRecente(s, MINUTI_ACCESSO_RECENTE) };
  };
  const trasporto = (req: FastifyRequest) => deps.email ?? (deps.cfg.email ? creaClienteEmail({ apiKey: deps.cfg.email.apiKey, log: req.log }) : undefined);

  // ------------------------------------------------------------ letture
  app.get(`${P}/crm/pipeline`, { preHandler: lettura }, async (req) => {
    if (!deps.pipeline?.attivo) return { pipeline: [], assegnatari: [], attivo: false };
    return { ...(await deps.pipeline.pipeline(ctx(req).ambito)), attivo: true };
  });
  app.get<{ Querystring: Query }>(`${P}/crm/lead`, { preHandler: lettura, schema: { querystring: QUERY_LEAD } }, async (req) => {
    if (!deps.pipeline?.attivo) return { totale: 0, lead: [], per_stato: [], vecchio: false };
    return deps.pipeline.elenco(ctx(req).ambito, filtroLead(req.query, ctx(req).chi));
  });
  app.get<{ Params: { id: string } }>(`${P}/crm/lead/:id`, { preHandler: lettura }, async (req) => servizio().dettaglio(ctx(req).ambito, req.params.id));
  app.get<{ Params: { id: string } }>(`${P}/crm/lead/:id/note`, { preHandler: lettura }, async (req) => servizio().note(ctx(req).ambito, req.params.id));
  app.get<{ Querystring: Query }>(`${P}/crm/da-fare`, { preHandler: lettura, schema: { querystring: QUERY_DAFARE } }, async (req) => {
    if (!deps.pipeline?.attivo) return { scaduti: [], oggi: [], prossimi: [], n_scaduti: 0, n_oggi: 0, n_prossimi: 0, vecchio: false };
    const { ambito, chi } = ctx(req);
    return deps.pipeline.daFare(ambito, { chi, business: lista(req.query.business), pipeline: pipelineDa(req.query.pipeline), assegnato: vero(req.query.mie, 'mie') ? chi : req.query.assegnato || undefined, soloConteggio: vero(req.query.solo_conteggio, 'solo_conteggio') });
  });
  app.get<{ Querystring: Query }>(`${P}/crm/statistiche`, { preHandler: lettura, schema: { querystring: QUERY_STAT } }, async (req) => {
    if (!deps.pipeline?.attivo) return { pipeline: [], totale: null, vecchio: false };
    return deps.pipeline.statistiche(ctx(req).ambito, { business: lista(req.query.business), pipeline: pipelineDa(req.query.pipeline) });
  });
  app.get(`${P}/clienti-duplicati`, { preHandler: lettura }, async (req) => {
    if (!deps.duplicati?.attivo) return { duplicati: [] };
    return deps.duplicati.duplicati(ctx(req).ambito);
  });

  // ------------------------------------------------------------ scritture sui lead
  app.post<{ Body: Partial<NuovoLead> }>(`${P}/crm/lead`, { preHandler: scrittura, schema: { body: corpoCrea } }, async (req, reply) => {
    consenti(ctx(req).p.crmAnagrafica, 'creare lead');
    const s = servizio();
    // I campi obbligatori si controllano dopo `consenti` (come per i ticket e i clienti): 401 e 403 vengono sempre prima.
    if (typeof req.body.pipeline !== 'string' || typeof req.body.nome !== 'string' || typeof req.body.business !== 'string') throw new ErroreRichiesta('servono pipeline, nome e attività');
    return reply.code(201).send(await s.crea(ctx(req).ambito, contesto(req), req.body as NuovoLead));
  });
  app.patch<{ Params: { id: string }; Body: ModificaLead }>(`${P}/crm/lead/:id`, { preHandler: scrittura, schema: { body: corpoModifica } }, async (req) => {
    // Il solo promemoria lo può cambiare anche chi non gestisce l'anagrafica (assistenza); tutto il resto è del CRM anagrafica.
    const soloPromemoria = Object.keys(req.body).length > 0 && Object.keys(req.body).every((k) => k === 'followup');
    if (soloPromemoria) consenti(ctx(req).p.crmScrive, 'cambiare i promemoria');
    else consenti(ctx(req).p.crmAnagrafica, 'modificare i lead');
    const s = servizio();
    if (!Object.keys(req.body).length) throw new ErroreRichiesta('niente da modificare');
    return s.modifica(ctx(req).ambito, contesto(req), req.params.id, req.body);
  });
  app.post<{ Params: { id: string }; Body: { testo?: string } }>(`${P}/crm/lead/:id/note`, { preHandler: scrittura, schema: { body: obj({ testo: testoOVuoto(4000) }) } }, async (req, reply) => {
    consenti(ctx(req).p.crmScrive, 'scrivere note');
    const s = servizio();
    if (typeof req.body.testo !== 'string') throw new ErroreRichiesta('scrivi una nota');
    return reply.code(201).send(await s.aggiungiNota(ctx(req).ambito, contesto(req), req.params.id, req.body.testo));
  });
  app.post<{ Params: { id: string }; Body: { business?: string } }>(`${P}/crm/lead/:id/converti`, { preHandler: scrittura, schema: { body: obj({ business: businessSchema }) } }, async (req, reply) => {
    consenti(ctx(req).p.crmAnagrafica, 'convertire i lead in clienti');
    return reply.code(201).send(await servizio().converti(ctx(req).ambito, contesto(req), req.params.id, { business: req.body.business }));
  });

  // ------------------------------------------------------------ email singola (Brevo transazionale, dati solo in RAM)
  app.post<{ Params: { id: string }; Body: { oggetto?: string; testo?: string } }>(`${P}/crm/lead/:id/email`, { preHandler: scrittura, schema: { body: corpoEmail } }, async (req, reply) => {
    consenti(ctx(req).p.crmAnagrafica, 'scrivere email ai lead');
    if (!deps.emailCrm?.attivo) throw nonDisponibile();
    return reply.code(201).send(await deps.emailCrm.inviaALead(ctx(req).ambito, contesto(req), req.params.id, { oggetto: req.body.oggetto ?? '', testo: req.body.testo ?? '' }, trasporto(req)));
  });
  app.post<{ Params: { id: string }; Body: { oggetto?: string; testo?: string } }>(`${P}/clienti/:id/email`, { preHandler: scrittura, schema: { body: corpoEmail } }, async (req, reply) => {
    consenti(ctx(req).p.crmAnagrafica, 'scrivere email ai clienti');
    if (!deps.emailCrm?.attivo) throw nonDisponibile();
    return reply.code(201).send(await deps.emailCrm.inviaACliente(ctx(req).ambito, contesto(req), req.params.id, { oggetto: req.body.oggetto ?? '', testo: req.body.testo ?? '' }, trasporto(req)));
  });

  // ------------------------------------------------------------ viste salvate (nella tabella impostazioni, nessuna migrazione)
  app.get<{ Querystring: { sezione?: string } }>(`${P}/viste`, { preHandler: lettura, schema: { querystring: schemaQuery(['sezione']) } }, async (req) => {
    return elencoViste(deps.pool, ctx(req).s.sub, req.query.sezione ?? '');
  });
  app.post<{ Body: { sezione: string; nome: string; filtro?: unknown; condivisa?: boolean } }>(
    `${P}/viste`,
    { preHandler: scrittura, schema: { body: obj({ sezione: { type: 'string', maxLength: 30 }, nome: testoOVuoto(60), filtro: { type: 'object', maxProperties: 30 }, condivisa: { type: 'boolean' } }) } },
    async (req, reply) => {
      const s = ctx(req).s;
      return reply.code(201).send(await salvaVista(deps.pool, s.sub, s.ruoli.join(','), req.ip, { sezione: req.body.sezione ?? '', nome: req.body.nome ?? '', filtro: req.body.filtro, condivisa: req.body.condivisa }));
    },
  );
  app.delete<{ Params: { id: string } }>(`${P}/viste/:id`, { preHandler: scrittura }, async (req) => {
    const s = ctx(req).s;
    await eliminaVista(deps.pool, s.sub, s.ruoli.join(','), req.ip, req.params.id);
    return { ok: true };
  });
}

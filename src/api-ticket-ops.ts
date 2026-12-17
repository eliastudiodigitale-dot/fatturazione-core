// API del portale: sezione ticket con backend in ClickUp (S3-E, #72, #126). Registrata da registraOperativo (src/dashboard-api.ts).
// I ticket non hanno tabelle nel DB (#59, #74): si leggono e si scrivono su ClickUp con src/ticket-clickup.ts. Letture dell'elenco e del dettaglio: src/api-crm.ts
// (`registraLetture`, stessi filtri e stesso ambito dei clienti). Qui: conversazione (commenti interni), scritture, opzioni dei menu, pacchetti ore, KPI per assegnatario.
// Ogni scrittura controlla prima il ruolo (403: ticketScrive = owner e assistenza) e poi l'ambito dell'attività (404 per ciò che non è tuo). Anche qui vale l'OTP recente
// (#112, #118), che è un controllo unico su tutto /dashboard/api. Senza ClickUp (servizio spento) le scritture rispondono 501 `non_disponibile` come prima.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { businessSchema, consenti, ctx, obj, testo, testoOVuoto, type Guardie } from './api-comune.js';
import { ErroreRichiesta, periodo } from './api-crm.js';
import type { ContestoScrittura, } from './clienti-scrittura.js';
import { nonDisponibile } from './crm-ops.js';
import { PRIORITA, STATI_TICKET } from './ticket.js';
import { BULK_MAX, type ModificaTicket, type ServizioTicket } from './ticket-clickup.js';

const idTask = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,40}$' };
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const proprieta = {
  stato: { type: 'string', enum: [...STATI_TICKET] },
  priorita: { type: 'string', enum: [...PRIORITA] },
  assegnato_a: nullable({ type: 'string', maxLength: 254 }),
  piano_sla: nullable({ type: 'string', maxLength: 16 }),
  minuti_telefono: nullable({ type: 'number', minimum: 0, maximum: 100000 }),
  pacchetto_id: nullable(idTask),
};
const corpoModifica = obj({ oggetto: testo(300), ...proprieta });
// I campi obbligatori non stanno negli schemi: la validazione di Fastify viene prima dei controlli di sessione e di ruolo, e un corpo vuoto non deve dare 400 a chi non ha il diritto
// di scrivere. Si controllano nel gestore, dopo `consenti` (come per i clienti: 401 e 403 vengono sempre prima).
const corpoCrea = obj({
    business: businessSchema,
    oggetto: testo(300),
    testo: testoOVuoto(8000),
    priorita: proprieta.priorita,
    stato: { type: 'string', enum: ['aperto', 'bozza'] },
    piano_sla: proprieta.piano_sla,
    cliente_task_id: nullable(idTask),
    assegnato_a: proprieta.assegnato_a,
    minuti_telefono: proprieta.minuti_telefono,
    pacchetto_id: proprieta.pacchetto_id,
});
const corpoBulk = obj({ refs: { type: 'array', maxItems: BULK_MAX, items: idTask }, stato: proprieta.stato, priorita: proprieta.priorita, assegnato_a: proprieta.assegnato_a });
const QUERY_KPI = { type: 'object', additionalProperties: false, properties: { business: { type: 'string', maxLength: 200 }, da: { type: 'string', maxLength: 40 }, a: { type: 'string', maxLength: 40 }, giorni: { type: 'string', maxLength: 6 } } };
const QUERY_PACCHETTI = { type: 'object', additionalProperties: false, properties: { cliente: { type: 'string', maxLength: 40 }, attivi: { type: 'string', maxLength: 5 } } };

export function registraTicketOps(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const P = '/dashboard/api';
  const { lettura, scrittura } = guardie;
  const servizio = (): ServizioTicket => {
    if (!deps.ticket?.attivo) throw nonDisponibile();
    return deps.ticket;
  };
  /** Chi scrive, per il registro operazioni: solo il sub (mai nome o email, #76), i ruoli e la rete. */
  const contesto = (req: FastifyRequest): ContestoScrittura => ({ sub: ctx(req).s.sub, ruoli: ctx(req).s.ruoli.join(','), rete: req.ip });

  // Menu dei moduli (assegnatari = membri del workspace ClickUp con la loro email, solo per chi può assegnare; attività dell'ambito).
  app.get(`${P}/ticket-opzioni`, { preHandler: lettura }, async (req) => servizio().opzioni(ctx(req).ambito, ctx(req).p.ticketScrive));

  // KPI per assegnatario (periodo da `da`/`a` o ultimi `giorni`).
  app.get<{ Querystring: Record<string, string | undefined> }>(`${P}/kpi/assegnatari`, { preHandler: lettura, schema: { querystring: QUERY_KPI } }, async (req) => {
    if (!deps.ticket) return { assegnatari: [] };
    const q = req.query;
    return deps.ticket.kpiAssegnatari(ctx(req).ambito, { business: q.business?.split(',').map((x) => x.trim()).filter(Boolean), ...periodo(q) });
  });

  app.get<{ Params: { ref: string } }>(`${P}/ticket/:ref/conversazione`, { preHandler: lettura }, async (req) => servizio().conversazione(ctx(req).ambito, req.params.ref));

  // Pacchetti ore: elenco e dettaglio con saldo (ore acquistate x 60 meno i minuti dei ticket collegati).
  app.get<{ Querystring: { cliente?: string; attivi?: string } }>(`${P}/pacchetti`, { preHandler: lettura, schema: { querystring: QUERY_PACCHETTI } }, async (req) => {
    if (!deps.ticket) return { totale: 0, pacchetti: [], vecchio: false };
    return deps.ticket.pacchetti(ctx(req).ambito, { cliente: req.query.cliente || undefined, soloAttivi: req.query.attivi === 'true' || req.query.attivi === '1' });
  });
  app.get<{ Params: { id: string } }>(`${P}/pacchetti/:id`, { preHandler: lettura }, async (req) => servizio().pacchetto(ctx(req).ambito, req.params.id));

  app.post<{ Body: Parameters<ServizioTicket['crea']>[2] }>(`${P}/ticket`, { preHandler: scrittura, schema: { body: corpoCrea } }, async (req, reply) => {
    consenti(ctx(req).p.ticketScrive, 'aprire ticket');
    const s = servizio();
    if (typeof req.body.business !== 'string' || typeof req.body.oggetto !== 'string') throw new ErroreRichiesta('servono attività e oggetto');
    return reply.code(201).send(await s.crea(ctx(req).ambito, contesto(req), req.body));
  });
  // Un solo percorso fisso prima di quello con parametro: Fastify preferisce il statico.
  app.post<{ Body: { refs: string[] } & ModificaTicket }>(`${P}/ticket/bulk`, { preHandler: scrittura, schema: { body: corpoBulk } }, async (req) => {
    consenti(ctx(req).p.ticketScrive, 'modificare i ticket');
    const s = servizio();
    const { refs, ...mod } = req.body;
    if (!Array.isArray(refs) || refs.length === 0) throw new ErroreRichiesta('serve almeno un ticket');
    if (Object.keys(mod).length === 0) throw new ErroreRichiesta('nessuna modifica richiesta');
    return s.bulk(ctx(req).ambito, contesto(req), refs, mod);
  });
  app.patch<{ Params: { ref: string }; Body: ModificaTicket }>(`${P}/ticket/:ref`, { preHandler: scrittura, schema: { body: corpoModifica } }, async (req) => {
    consenti(ctx(req).p.ticketScrive, 'modificare i ticket');
    const s = servizio();
    // Una modifica senza campi è un errore di richiesta e non legge ClickUp.
    if (Object.keys(req.body ?? {}).length === 0) throw new ErroreRichiesta('nessuna modifica richiesta');
    return s.modifica(ctx(req).ambito, contesto(req), req.params.ref, req.body);
  });
  // Le risposte sono commenti interni della task (#126, prima versione: nessuna email al cliente): `interno` si accetta per compatibilità e vale sempre vero.
  app.post<{ Params: { ref: string }; Body: { testo: string; interno?: boolean } }>(
    `${P}/ticket/:ref/messaggi`,
    { preHandler: scrittura, schema: { body: obj({ testo: testoOVuoto(8000), interno: { type: 'boolean' } }) } },
    async (req, reply) => {
      consenti(ctx(req).p.ticketScrive, 'rispondere ai ticket');
      const s = servizio();
      if (typeof req.body.testo !== 'string') throw new ErroreRichiesta('scrivi un messaggio');
      return reply.code(201).send(await s.commenta(ctx(req).ambito, contesto(req), req.params.ref, req.body.testo));
    },
  );
}

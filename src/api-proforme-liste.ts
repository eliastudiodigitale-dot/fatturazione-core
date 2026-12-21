// API del portale: Impostazioni > Proforme, la lista dei progetti di ogni attività (P5, #149, #68, #125, #133). Solo owner (permesso `impostazioniFatturazione`, #58 D15).
// Registrata da registraOperativo (src/dashboard-api.ts). Le scelte stanno nel DB (`impostazioni`, chiave `proforme.lista:<id spazio>`, src/proforme-liste.ts): unica fonte.
// Letture: stato per attività attiva, liste dello spazio lette da ClickUp (sola lettura, cache 3 minuti) ed esito dei campi di una lista prima di salvare.
// Scrittura: sessione + CSRF (guardie.scrittura), validazione (400), OTP degli ultimi 5 minuti (401 otp_richiesto, #112), poi tutte le scelte cambiate in una transazione
// con il registro (solo id); se qualcosa è cambiato il servizio si riavvia da solo (#91, #99, #149): le liste si compongono all'avvio.
// Nessun dato personale: solo id e nomi di spazi, cartelle e liste di ClickUp (#59).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { businessSchema, consenti, ctx, obj, type Guardie } from './api-comune.js';
import { fonteDaPortale } from './api-proforme.js';
import { businessAttivi } from './business.js';
import { erroreDefinitivo, nomiVisibiliAttivita } from './business-clickup.js';
import { richiediOtpRecente } from './dashboard-auth.js';
import { ErroreProformeListe, RE_ID_LISTA, chiaveLista, controllaLista, leggiScelte, salvaScelte, type AttoreListe } from './proforme-liste.js';

const P = '/dashboard/api/impostazioni/proforme';
const idListaSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' };

function attoreDi(req: FastifyRequest): AttoreListe {
  const c = ctx(req);
  return { chi: c.s.sub, ruolo: c.s.ruoli.join(','), rete: req.ip };
}

export function registraProformeListe(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const { pool } = deps;
  const accesso = (req: FastifyRequest) => consenti(ctx(req).p.impostazioniFatturazione, 'scegliere le liste delle proforme');
  const senzaErrori = async (reply: FastifyReply, f: () => Promise<unknown>) => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreProformeListe) return reply.code(e.codice).send({ errore: e.message });
      throw e;
    }
  };
  const clickupNonConfigurato = (reply: FastifyReply) => reply.code(503).send({ errore: 'ClickUp non è configurato', codice: 'clickup_non_configurato' });
  /** L'attività esiste ed è attiva? Altrimenti il chiamante risponde 404: la pagina non fa da lettore libero di ClickUp. (Non si restituisce mai la reply: è un thenable e `await` la consumerebbe.) */
  const attiva = async (spazio: string): Promise<boolean> => (await businessAttivi(pool)).includes(spazio);
  const nonTrovata = (reply: FastifyReply) => reply.code(404).send({ errore: 'attività non trovata o non attiva' });

  /** Stato per ogni attività attiva: la scelta salvata, quella in uso in questo processo e l'eventuale suggerimento dalla vecchia variabile. */
  const stato = async () => {
    const attive = await businessAttivi(pool);
    const { scelte, nonValide } = await leggiScelte(pool);
    const salvate = new Map(scelte.map((s) => [s.attivita, s] as const));
    const inUso = new Map(deps.cfg.proforme.liste.map((l) => [l.attivita, l.lista] as const));
    const suggerite = new Map(deps.cfg.proforme.listeSuggerite.map((l) => [l.attivita, l.lista] as const));
    const nomi = await nomiVisibiliAttivita(deps.clickup, attive);
    return {
      clickup: Boolean(deps.clickup),
      flusso_attivo: deps.cfg.proforme.attivo,
      riavvio_automatico: Boolean(deps.riavvio),
      scelte_non_valide: nonValide,
      attivita: attive.map((id) => {
        const s = salvate.get(id);
        const lista = s ? s.lista : null;
        return {
          id,
          nome: nomi[id] ?? id,
          /** La scelta salvata: id della lista, null = "nessuna" (o mai scelta: vedi `salvata`). */
          lista,
          salvata: s !== undefined,
          /** La lista che questo processo sta usando davvero (la scelta salvata vale dopo il riavvio). */
          in_uso: inUso.get(id) ?? null,
          suggerita: s === undefined ? (suggerite.get(id) ?? null) : null,
          aggiornata_il: s?.aggiornata_il ?? null,
          aggiornata_da: s?.aggiornata_da ?? null,
        };
      }),
    };
  };

  app.get(P, { preHandler: guardie.lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    return stato();
  });

  // Liste di uno spazio (cartelle comprese) per il menu. ClickUp non risponde: 502 e la pagina lascia scrivere l'id a mano.
  app.get<{ Querystring: { spazio: string } }>(`${P}/liste`, { preHandler: guardie.lettura, schema: { querystring: obj({ spazio: businessSchema }, ['spazio']) } }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    if (!(await attiva(req.query.spazio))) return nonTrovata(reply);
    if (!deps.clickup) return clickupNonConfigurato(reply);
    try {
      return { liste: await deps.clickup.listeSpazio(req.query.spazio) };
    } catch (e) {
      if (erroreDefinitivo(e)) return reply.code(404).send({ errore: 'spazio non trovato in ClickUp' });
      throw e;
    }
  });

  // Esito dei campi di una lista scelta, con le stesse regole con cui il flusso la legge (campi per nome, campo Business): prima di salvare.
  app.get<{ Querystring: { spazio: string; lista: string } }>(
    `${P}/controllo`,
    { preHandler: guardie.lettura, schema: { querystring: obj({ spazio: businessSchema, lista: idListaSchema }, ['spazio', 'lista']) } },
    async (req, reply) => {
      accesso(req);
      reply.header('Cache-Control', 'no-store');
      if (!(await attiva(req.query.spazio))) return nonTrovata(reply);
      if (!deps.clickup) return clickupNonConfigurato(reply);
      return { spazio: req.query.spazio, lista: req.query.lista, ...(await controllaLista(fonteDaPortale(deps.clickup, { conNomeCliente: false }), req.query.spazio, req.query.lista)) };
    },
  );

  app.put<{ Body: { liste: { attivita: string; lista: string | null }[] } }>(
    P,
    {
      preHandler: guardie.scrittura,
      schema: { body: obj({ liste: { type: 'array', minItems: 1, maxItems: 50, items: obj({ attivita: businessSchema, lista: { anyOf: [idListaSchema, { type: 'null' }] } }, ['attivita', 'lista']) } }, ['liste']) },
    },
    async (req, reply) =>
      senzaErrori(reply, async () => {
        accesso(req);
        const modifiche = req.body.liste.map((x) => ({ attivita: x.attivita, lista: x.lista === null ? null : String(x.lista) }));
        if (modifiche.some((m) => m.lista !== null && !RE_ID_LISTA.test(m.lista))) throw new ErroreProformeListe(400, 'identificativo della lista non valido (lettere, cifre, - e _, al massimo 64)');
        const recente = richiediOtpRecente(req.sessione!);
        if (recente) return reply.code(recente.stato).send(recente.corpo);
        const { cambiate } = await salvaScelte(pool, modifiche, attoreDi(req));
        // Nel log solo gli id delle attività cambiate (mai altro).
        req.log.info({ evento: 'proforme_liste', azione: 'lista.impostata', attivita: cambiate }, 'impostazioni');
        // Le liste si leggono all'avvio (#149, #91): il servizio si riavvia da solo, come dopo le Variabili.
        let riavvio = false;
        if (cambiate.length > 0 && deps.riavvio) {
          await deps.riavvio.richiedi(chiaveLista(cambiate[0]!));
          riavvio = true;
        }
        reply.header('Cache-Control', 'no-store');
        return { ...(await stato()), cambiate, riavvio };
      }),
  );
}

// API del portale: flusso fattura (#111.1, #113, #117). "Segna pagata" e "Segna inviata SDI" su una proforma approvata (src/fattura-sdi.ts).
// Permessi: owner e amministrazione (fatturePagamenti per pagata, fattureScrive per SDI), con accesso recente come le altre azioni sensibili.
// Registrata da registraOperativo (src/dashboard-api.ts). Nessun dato di clienti qui: le risposte portano solo numeri, date e codici.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, type Guardie } from './api-comune.js';
import { richiediAccessoRecente } from './dashboard-auth.js';
import { contestoEmissione } from './emissione.js';
import { opDaPortale, segnaInviataSdi, segnaPagata, type ChiFattura, type DepsFattura } from './fattura-sdi.js';

const P = '/dashboard/api/documenti';
const MINUTI_ACCESSO_RECENTE = 15;
const dataSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
/** Il riferimento di una proforma del portale: `dashboard|pf-<id task>|proforma` o simili, al massimo 200 caratteri. */
const refSchema = { type: 'string', minLength: 1, maxLength: 200 };

export function registraFatturaSdi(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const { pool } = deps;
  const contesto = contestoEmissione(deps.cfg, deps.transito);

  const depsFattura = (req: FastifyRequest): DepsFattura => ({
    ops: opDaPortale(deps.clickup!),
    pool,
    cfg: deps.cfg,
    notif: deps.notif,
    contesto,
    log: req.log,
  });
  const chi = (req: FastifyRequest): ChiFattura => {
    const { ambito, s } = ctx(req);
    return { ambito, sub: s.sub, ruoli: s.ruoli.join(','), rete: req.ip };
  };

  // Segna pagata: solo la task (stato, data di incasso); nessun numero. La data è facoltativa (default oggi).
  app.post<{ Params: { ref: string }; Body: { data?: string } }>(
    `${P}/:ref/segna-pagata`,
    { preHandler: guardie.scrittura, schema: { params: obj({ ref: refSchema }, ['ref']), body: obj({ data: dataSchema }) } },
    async (req, reply) => {
      consenti(ctx(req).p.fatturePagamenti, 'segnare le proforme come pagate');
      const r = richiediAccessoRecente(req.sessione!, MINUTI_ACCESSO_RECENTE);
      if (r) return reply.code(r.stato).send(r.corpo);
      if (!deps.clickup || !deps.cfg.clickup) return reply.code(409).send({ errore: 'ClickUp non è configurato: il flusso fattura non può funzionare.', codice: 'flusso_non_attivo' });
      const esito = await segnaPagata(depsFattura(req), req.params.ref, chi(req), { data: req.body?.data });
      // Nel log solo il numero della proforma (mai nomi, importi o id del cliente).
      req.log.info({ evento: 'proforma_pagata', numero: esito.numero, gia_completa: esito.gia_completa }, 'proforma segnata pagata dal portale');
      reply.header('Cache-Control', 'no-store');
      return esito;
    },
  );

  // Segna inviata SDI: assegna il numero di fattura (#1, #117) e porta la task a "completato". Fail closed (#4): servizio bloccato = nessun numero.
  app.post<{ Params: { ref: string }; Body: { data?: string } }>(
    `${P}/:ref/segna-sdi`,
    { preHandler: guardie.scrittura, schema: { params: obj({ ref: refSchema }, ['ref']), body: obj({ data: dataSchema }) } },
    async (req, reply) => {
      consenti(ctx(req).p.fattureScrive, 'segnare le fatture come inviate allo SDI');
      const r = richiediAccessoRecente(req.sessione!, MINUTI_ACCESSO_RECENTE);
      if (r) return reply.code(r.stato).send(r.corpo);
      if (!deps.blocco || deps.blocco.bloccato) return reply.code(503).send({ errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' });
      if (!deps.clickup || !deps.cfg.clickup) return reply.code(409).send({ errore: 'ClickUp non è configurato: il flusso fattura non può funzionare.', codice: 'flusso_non_attivo' });
      const esito = await segnaInviataSdi(depsFattura(req), req.params.ref, chi(req), { data: req.body?.data, origine: 'portale' });
      req.log.info({ evento: 'fattura_sdi', numero: esito.numero, ripresa: esito.ripresa }, 'fattura segnata inviata allo SDI dal portale');
      reply.header('Cache-Control', 'no-store');
      return esito;
    },
  );
}

// API del portale: flusso fattura (#111.1, #113, #117). "Segna pagata" e "Segna inviata SDI" su una proforma approvata (src/fattura-sdi.ts), e la copia di cortesia
// di una fattura emessa (#111.3, #121, #130: PDF caricato nella richiesta, solo in RAM, src/fattura-copia.ts).
// Permessi: owner e amministrazione (fatturePagamenti per pagata, fattureScrive per SDI), con OTP negli ultimi 5 minuti (#112).
// Registrata da registraOperativo (src/dashboard-api.ts). Nessun dato di clienti qui: le risposte portano solo numeri, date e codici.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, type Guardie } from './api-comune.js';
import { richiediOtpRecente } from './dashboard-auth.js';
import { contestoEmissione } from './emissione.js';
import { creaClienteEmail } from './email-brevo.js';
import { COPIA_CORPO_MAX_BYTE, decodificaPdf, inviaCopiaCortesia } from './fattura-copia.js';
import { opDaPortale, segnaInviataSdi, segnaPagata, type ChiFattura, type DepsFattura } from './fattura-sdi.js';

const P = '/dashboard/api/documenti';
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
      const r = richiediOtpRecente(req.sessione!);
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
      const r = richiediOtpRecente(req.sessione!);
      if (r) return reply.code(r.stato).send(r.corpo);
      if (!deps.blocco || deps.blocco.bloccato) return reply.code(503).send({ errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' });
      if (!deps.clickup || !deps.cfg.clickup) return reply.code(409).send({ errore: 'ClickUp non è configurato: il flusso fattura non può funzionare.', codice: 'flusso_non_attivo' });
      const esito = await segnaInviataSdi(depsFattura(req), req.params.ref, chi(req), { data: req.body?.data, origine: 'portale' });
      req.log.info({ evento: 'fattura_sdi', numero: esito.numero, ripresa: esito.ripresa }, 'fattura segnata inviata allo SDI dal portale');
      reply.header('Cache-Control', 'no-store');
      return esito;
    },
  );

  // Copia di cortesia della fattura (#111.3, #121, #130): il PDF arriva nel corpo (base64), sta solo in RAM, serve solo all'email e poi si azzera. Mai su disco, mai
  // nel DB, mai in ClickUp. Già inviata: 409 copia_gia_inviata, si rimanda solo con `forza` (conferma esplicita). Un solo invio anche con due clic insieme.
  app.post<{ Params: { ref: string }; Body: { pdf: string; forza?: boolean } }>(
    `${P}/:ref/copia-cortesia`,
    {
      preHandler: guardie.scrittura,
      bodyLimit: COPIA_CORPO_MAX_BYTE,
      schema: { params: obj({ ref: refSchema }, ['ref']), body: obj({ pdf: { type: 'string', minLength: 8, maxLength: COPIA_CORPO_MAX_BYTE }, forza: { type: 'boolean' } }, ['pdf']) },
    },
    async (req, reply) => {
      consenti(ctx(req).p.fattureScrive, 'inviare la copia di cortesia delle fatture');
      const r = richiediOtpRecente(req.sessione!);
      if (r) return reply.code(r.stato).send(r.corpo);
      if (!deps.clickup || !deps.cfg.clickup) return reply.code(409).send({ errore: 'ClickUp non è configurato: la copia di cortesia non può funzionare.', codice: 'flusso_non_attivo' });
      const pdf = decodificaPdf(req.body.pdf);
      req.body.pdf = ''; // la copia in base64 non serve più: si lascia andare
      try {
        const email = deps.email ?? (deps.cfg.email ? creaClienteEmail({ apiKey: deps.cfg.email.apiKey, log: req.log }) : undefined);
        const esito = await inviaCopiaCortesia({ portale: deps.clickup, pool, cfg: deps.cfg, notif: deps.notif, transito: deps.transito ?? contesto.transito, email, log: req.log }, req.params.ref, chi(req), {
          pdf,
          forza: req.body.forza === true,
        });
        // Nel log solo numero ed esito (mai nomi, indirizzi o il PDF).
        req.log.info({ evento: 'fattura_copia_inviata', numero: esito.numero, forzata: esito.forzata, solo_stato: esito.solo_stato }, 'copia di cortesia inviata dal portale');
        reply.header('Cache-Control', 'no-store');
        return esito;
      } finally {
        pdf.fill(0);
      }
    },
  );
}

// API del portale: nota di credito (#9, #24, #115, #124, #132, #142). POST /dashboard/api/documenti/:ref/nota-credito sulla fattura `ref`: solo owner (permesso
// `proforme`, come l'annullo), OTP negli ultimi 5 minuti (#112), motivo da elenco chiuso e nota breve facoltativa (mai nel registro né nei log), servizio non bloccato
// (#4). Il servizio non emette nessun PDF: risponde con il numero (NN/anno) da usare sulla piattaforma del commercialista. Registrata da registraOperativo.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, testoOVuoto, type Guardie } from './api-comune.js';
import { richiediOtpRecente } from './dashboard-auth.js';
import { contestoEmissione } from './emissione.js';
import { CODICI_MOTIVO_NOTA, emettiNotaCredito } from './nota-credito.js';
import { NOTA_ANNULLO_MAX, notaAnnulloValida, type MotivoAnnullo } from './proforma-annullo.js';

const refSchema = { type: 'string', minLength: 1, maxLength: 200 };

export function registraNotaCredito(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const contesto = contestoEmissione(deps.cfg, deps.transito);

  app.post<{ Params: { ref: string }; Body: { motivo: MotivoAnnullo; nota?: string } }>(
    '/dashboard/api/documenti/:ref/nota-credito',
    {
      preHandler: guardie.scrittura,
      schema: { params: obj({ ref: refSchema }, ['ref']), body: obj({ motivo: { type: 'string', enum: CODICI_MOTIVO_NOTA }, nota: testoOVuoto(NOTA_ANNULLO_MAX) }, ['motivo']) },
    },
    async (req, reply) => {
      const { ambito, s } = ctx(req);
      consenti(ctx(req).p.proforme, 'emettere le note di credito');
      const otp = richiediOtpRecente(req.sessione!);
      if (otp) return reply.code(otp.stato).send(otp.corpo);
      const nota = (req.body.nota ?? '').trim();
      if (!notaAnnulloValida(nota)) return reply.code(400).send({ errore: 'La nota è troppo lunga o contiene caratteri non ammessi (una riga, al massimo 200 caratteri).', codice: 'nota_non_valida' });
      // Fail closed (#4): servizio bloccato = nessun numero.
      if (!deps.blocco || deps.blocco.bloccato) return reply.code(503).send({ errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' });
      if (!deps.clickup || !deps.cfg.clickup) return reply.code(409).send({ errore: 'ClickUp non è configurato: la nota di credito non può funzionare.', codice: 'flusso_non_attivo' });
      const esito = await emettiNotaCredito(
        { portale: deps.clickup, pool: deps.pool, cfg: deps.cfg, notif: deps.notif, contesto, log: req.log },
        { ambito, sub: s.sub, ruoli: s.ruoli.join(','), rete: req.ip },
        req.params.ref,
        { codice: req.body.motivo, ...(nota ? { nota } : {}) },
      );
      // Nel log solo i numeri (mai motivo, nota, nomi o importi).
      req.log.info({ evento: 'nota_credito_emessa', numero: esito.numero, fattura: esito.fattura, ripresa: esito.ripresa }, 'nota di credito emessa dal portale');
      reply.header('Cache-Control', 'no-store');
      return esito;
    },
  );
}

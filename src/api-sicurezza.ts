// API del portale: Impostazioni > Sicurezza > chiave principale di cifratura (#157.5, #161). Solo owner (stesso permesso delle Variabili, #58 D15).
// Registrata da registraOperativo (src/dashboard-api.ts). Ogni richiesta a /dashboard/api chiede già l'OTP degli ultimi 5 minuti (#112); le scritture
// richiedono anche sessione + CSRF. Nelle risposte, nei log e nell'audit solo numeri di kid e conteggi: mai chiavi né valori.
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, type Guardie } from './api-comune.js';
import { ErroreRotazione } from './rotazione-chiave.js';

const P = '/dashboard/api/impostazioni/sicurezza/chiave';

export function registraSicurezza(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const rot = deps.rotazioneChiave;
  const accesso = (req: Parameters<typeof ctx>[0]) => consenti(ctx(req).p.impostazioniVariabili, 'gestire la chiave principale');
  const conErrori = async (reply: FastifyReply, f: () => Promise<unknown>) => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreRotazione) return reply.code(e.codice).send({ errore: e.message });
      throw e;
    }
  };
  const nonPronta = (reply: FastifyReply) => reply.code(503).send({ errore: 'cifratura non configurata' });

  app.get(P, { preHandler: guardie.lettura }, async (req, reply) =>
    conErrori(reply, async () => {
      accesso(req);
      if (!rot) return nonPronta(reply);
      rot.ricarica(); // le chiavi aggiunte al file dopo l'avvio compaiono senza riavviare il servizio
      return rot.stato();
    }),
  );

  app.post<{ Body: { kid: number } }>(
    `${P}/attiva`,
    { preHandler: guardie.scrittura, schema: { body: obj({ kid: { type: 'integer', minimum: 0, maximum: 2147483647 } }, ['kid']) } },
    async (req, reply) =>
      conErrori(reply, async () => {
        accesso(req);
        if (!rot) return nonPronta(reply);
        const s = ctx(req).s;
        const stato = await rot.attiva(req.body.kid, { chi: s.sub, ruolo: s.ruoli.join(','), rete: req.ip });
        req.log.info({ evento: 'chiave_principale', azione: 'kid_attivato', kid: req.body.kid }, 'rotazione chiave principale');
        return reply.code(202).send(stato);
      }),
  );
}

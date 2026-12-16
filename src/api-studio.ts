// API del portale: Impostazioni > Fatturazione, dati dello studio e logo (#104, #105). Solo owner (permesso `impostazioniFatturazione`, #58 D15).
// Registrata da registraOperativo (src/dashboard-api.ts). Ogni scrittura: sessione + CSRF (guardie.scrittura), permesso (403), validazione (400, un messaggio per
// campo, mai il valore), poi OTP degli ultimi 5 minuti (401 otp_richiesto, #112, #118) e infine la scrittura con il registro nella stessa transazione (solo nomi di campo).
// Nessun riavvio del servizio (#105): i dati si leggono dal DB a ogni anteprima. Il corpo con il logo (data URI in base64) sta nel limite della rotta, non in
// quello globale (BODY_LIMIT può essere più basso).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, type Guardie } from './api-comune.js';
import type { Attore } from './config-store.js';
import { richiediOtpRecente } from './dashboard-auth.js';
import { CAMPI_STUDIO, ErroreStudio, ETICHETTE_STUDIO, LOGO_MAX_BYTE, LOGO_MAX_CARATTERI, LUNGHEZZE_STUDIO, CAMPI_STUDIO_OBBLIGATORI, leggiStudio, salvaDatiStudio, salvaLogoStudio, validaDatiStudio, validaLogo } from './studio.js';

const P = '/dashboard/api/impostazioni/studio';
/** Il corpo di una scrittura del logo: data URI (30000 caratteri) più la busta JSON. */
const LIMITE_CORPO_LOGO = 40_000;

function attoreDi(req: FastifyRequest): Attore {
  const c = ctx(req);
  return { chi: c.s.sub, ruolo: c.s.ruoli.join(','), rete: req.ip };
}

export function registraStudio(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const { pool } = deps;
  const accesso = (req: FastifyRequest) => consenti(ctx(req).p.impostazioniFatturazione, 'gestire i dati dello studio');
  const senzaErrori = async (reply: FastifyReply, f: () => Promise<unknown>) => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreStudio) return reply.code(400).send({ errore: e.message, campi: e.campi });
      throw e;
    }
  };
  /** Lo stato com'è nel DB: dati, logo (data URI per l'anteprima nella pagina), campi mancanti e i limiti che il servizio applica davvero. */
  const stato = async () => {
    const s = await leggiStudio(pool);
    return {
      dati: s.dati,
      completo: s.completo,
      mancanti: s.mancanti,
      logo: s.logo ? { presente: true, data_uri: s.logo } : { presente: false },
      aggiornato_il: s.aggiornato_il,
      aggiornato_da: s.aggiornato_da,
      campi: CAMPI_STUDIO.map((k) => ({ chiave: k, etichetta: ETICHETTE_STUDIO[k], obbligatorio: CAMPI_STUDIO_OBBLIGATORI.includes(k), lunghezza_max: LUNGHEZZE_STUDIO[k] })),
      logo_max_byte: LOGO_MAX_BYTE,
    };
  };

  app.get(P, { preHandler: guardie.lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    return stato();
  });

  app.put<{ Body: { dati: Record<string, string> } }>(
    P,
    { preHandler: guardie.scrittura, schema: { body: obj({ dati: { type: 'object', additionalProperties: { type: ['string', 'null'], maxLength: 2000 } } }, ['dati']) } },
    async (req, reply) =>
      senzaErrori(reply, async () => {
        accesso(req);
        validaDatiStudio(req.body.dati); // prima la validazione: un errore non richiede di rifare il login
        const recente = richiediOtpRecente(req.sessione!);
        if (recente) return reply.code(recente.stato).send(recente.corpo);
        const { cambiati } = await salvaDatiStudio(pool, req.body.dati, attoreDi(req));
        req.log.info({ evento: 'studio', azione: 'dati.modificati', campi: cambiati }, 'impostazioni');
        return { ...(await stato()), cambiati };
      }),
  );

  app.put<{ Body: { immagine: string } }>(
    `${P}/logo`,
    { preHandler: guardie.scrittura, bodyLimit: LIMITE_CORPO_LOGO, schema: { body: obj({ immagine: { type: 'string', maxLength: LOGO_MAX_CARATTERI } }, ['immagine']) } },
    async (req, reply) =>
      senzaErrori(reply, async () => {
        accesso(req);
        validaLogo(req.body.immagine);
        const recente = richiediOtpRecente(req.sessione!);
        if (recente) return reply.code(recente.stato).send(recente.corpo);
        await salvaLogoStudio(pool, req.body.immagine, attoreDi(req));
        req.log.info({ evento: 'studio', azione: 'logo.modificato' }, 'impostazioni');
        return stato();
      }),
  );

  app.delete(`${P}/logo`, { preHandler: guardie.scrittura }, async (req, reply) => {
    accesso(req);
    const recente = richiediOtpRecente(req.sessione!);
    if (recente) return reply.code(recente.stato).send(recente.corpo);
    await salvaLogoStudio(pool, null, attoreDi(req));
    req.log.info({ evento: 'studio', azione: 'logo.tolto' }, 'impostazioni');
    return stato();
  });
}

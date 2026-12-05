// API del portale: sezione fatture, scritture (#46). Registrato da registraOperativo (src/dashboard-api.ts).
// Le letture (elenco, dettaglio, riepilogo, CSV) stanno ancora in dashboard-api.ts. Qui si emette: nuova fattura o proforma,
// conversione da proforma a fattura (#31), annullo della proforma (#9, #43). Ogni scrittura: sessione + CSRF (guardie.scrittura),
// permesso fattureScrive, attività consentita, e blocco del servizio rispettato come per POST /v1/documenti (#4).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { businessSchema, consenti, ctx, obj, testo, type Guardie } from './api-comune.js';
import { schemaBusta, schemaCliente } from './busta.js';
import { scriviAudit, type VoceAudit } from './audit.js';
import { inTransazione } from './db.js';
import { annullaProforma, convertiProforma, emettiDaPortale, type NuovoDocumento } from './emissione.js';

/**
 * Registro delle attività (#54.5): scritto nella stessa transazione dell'emissione, quindi se il registro non si scrive il numero non si consuma.
 * Nei dettagli solo ref, numero, anno, tipo: mai il contenuto del cliente (dati personali, #58 D4-D5).
 * Un ritentativo con lo stesso id_richiesta ritrova lo stesso documento e non scrive altro nel registro.
 */
type Azione = 'documento.emesso' | 'documento.convertito' | 'documento.annullato';
const voce = (req: FastifyRequest, azione: Azione, d: { ref: string; numero: number; anno: number; tipo: string }, business: string | null, extra: Record<string, unknown> = {}): VoceAudit => {
  const s = ctx(req).s;
  return { chi: s.sub, ruolo: s.ruoli.join(','), rete: req.ip, azione, oggetto: d.ref, business, dettagli: { numero: d.numero, anno: d.anno, tipo: d.tipo, ...extra } };
};

const corpoDocumento = obj(
  {
    // Id scelto dal client (es. un UUID generato all'apertura del modulo): lo stesso id dà lo stesso ref e quindi lo stesso numero (#18).
    // Niente ':' né '.': ':' è riservato ai ref delle conversioni.
    id_richiesta: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,100}$' },
    tipo: { type: 'string', enum: ['fattura', 'proforma'] },
    business: businessSchema,
    cliente: schemaCliente,
    righe: schemaBusta.properties.righe,
    rata: schemaBusta.properties.rata,
    note: testo(2000),
  },
  ['id_richiesta', 'tipo', 'business', 'cliente', 'righe'],
);

export function registraFatture(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const { pool, blocco } = deps;
  const P = '/dashboard/api/documenti';

  /** Fail closed (#4): se il servizio è bloccato, o non si sa, non si emette. */
  const nonBloccato = () => (!blocco || blocco.bloccato ? { errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' } : undefined);

  app.post<{ Body: NuovoDocumento }>(P, { schema: { body: corpoDocumento }, preHandler: guardie.scrittura }, async (req, reply) => {
    const { ambito, p } = ctx(req);
    consenti(p.fattureScrive, 'emettere documenti');
    const bloccato = nonBloccato();
    if (bloccato) return reply.code(503).send(bloccato);
    const r = await inTransazione(pool, async (c) => {
      const esito = await emettiDaPortale(c, ambito, req.body);
      // Solo se il documento è nuovo: un ritentativo con lo stesso id_richiesta non lascia altre righe nel registro.
      if (esito.nuovo) await scriviAudit(c, voce(req, 'documento.emesso', esito.documento, req.body.business));
      return esito;
    });
    const d = r.documento;
    req.log.info({ ref: d.ref, numero: d.numero, anno: d.anno, tipo: d.tipo }, 'emissione dal portale');
    return { ...d, avvisi: r.avvisi, nuovo: r.nuovo };
  });

  app.post<{ Params: { ref: string } }>(`${P}/:ref/converti`, { preHandler: guardie.scrittura }, async (req, reply) => {
    const { ambito, p } = ctx(req);
    consenti(p.fattureScrive, 'emettere documenti');
    const bloccato = nonBloccato();
    if (bloccato) return reply.code(503).send(bloccato);
    const r = await convertiProforma(pool, ambito, req.params.ref, (c, e) => scriviAudit(c, voce(req, 'documento.convertito', e.documento, e.business, { proforma: req.params.ref })));
    const d = r.documento;
    req.log.info({ ref: d.ref, numero: d.numero, anno: d.anno, da: req.params.ref }, 'conversione proforma dal portale');
    return { ...d, rif_proforma: req.params.ref, avvisi: r.avvisi };
  });

  app.post<{ Params: { ref: string }; Body: { motivo: string } }>(
    `${P}/:ref/annulla`,
    { schema: { body: obj({ motivo: { type: 'string', minLength: 5, maxLength: 1000 } }, ['motivo']) }, preHandler: guardie.scrittura },
    async (req) => {
      const { ambito, p, s } = ctx(req);
      consenti(p.fattureScrive, 'annullare documenti');
      const d = await annullaProforma(pool, ambito, req.params.ref, req.body.motivo, s.sub, (c, doc, business) => scriviAudit(c, voce(req, 'documento.annullato', doc, business)));
      req.log.info({ ref: d.ref, stato: d.stato }, 'annullo dal portale');
      return d;
    },
  );
}

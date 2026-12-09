// API del portale: sezione fatture, scritture (#46). Registrato da registraOperativo (src/dashboard-api.ts).
// Le letture (elenco, dettaglio, riepilogo, CSV) stanno ancora in dashboard-api.ts. Qui si emette: nuova fattura o proforma,
// conversione da proforma a fattura (#31), annullo della proforma (#9, #43), pagamenti e scadenze delle fatture (#54.6). Ogni scrittura: sessione + CSRF (guardie.scrittura),
// permesso fattureScrive, attività consentita, e blocco del servizio rispettato come per POST /v1/documenti (#4).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { businessSchema, consenti, ctx, obj, testo, type Guardie } from './api-comune.js';
import { schemaBusta, schemaCliente } from './busta.js';
import { scriviAudit, type VoceAudit } from './audit.js';
import { inTransazione } from './db.js';
import { annullaProforma, contestoEmissione, convertiProforma, emettiDaPortale, type DatiConversione, type NuovoDocumento } from './emissione.js';
import { richiediAccessoRecente } from './dashboard-auth.js';
import { METODI_PORTALE, annullaPagata, impostaScadenza, registraPagamentoDaPortale, statoDocumento, type Metodo } from './pagamenti.js';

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

/** Azioni sui pagamenti nel registro (#54.5): solo ref, importo, metodo e date. Mai dati personali del cliente (#58 D5). */
type AzionePagamento = 'pagamento.registrato' | 'pagamento.annullato' | 'scadenza.modificata';
const vocePagamento = (req: FastifyRequest, azione: AzionePagamento, d: { ref: string; business: string | null }, dettagli: Record<string, unknown>): VoceAudit => {
  const s = ctx(req).s;
  return { chi: s.sub, ruolo: s.ruoli.join(','), rete: req.ip, azione, oggetto: d.ref, business: d.business, dettagli };
};
const MINUTI_ACCESSO_RECENTE = 15;
const dataSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };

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
  const ctxEmissione = contestoEmissione(deps.cfg, deps.transito);
  const P = '/dashboard/api/documenti';

  /** Fail closed (#4): se il servizio è bloccato, o non si sa, non si emette. */
  const nonBloccato = () => (!blocco || blocco.bloccato ? { errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' } : undefined);

  app.post<{ Body: NuovoDocumento }>(P, { schema: { body: corpoDocumento }, preHandler: guardie.scrittura }, async (req, reply) => {
    const { ambito, p } = ctx(req);
    consenti(p.fattureScrive, 'emettere documenti');
    const bloccato = nonBloccato();
    if (bloccato) return reply.code(503).send(bloccato);
    const r = await inTransazione(pool, async (c) => {
      const esito = await emettiDaPortale(c, ambito, req.body, ctxEmissione);
      // Solo se il documento è nuovo: un ritentativo con lo stesso id_richiesta non lascia altre righe nel registro.
      if (esito.nuovo) await scriviAudit(c, voce(req, 'documento.emesso', esito.documento, req.body.business));
      return esito;
    });
    r.conserva(); // dopo il commit: cliente e righe in RAM cifrata fino alla creazione della task (#81)
    const d = r.documento;
    req.log.info({ ref: d.ref, numero: d.numero, anno: d.anno, tipo: d.tipo }, 'emissione dal portale');
    return { ...d, avvisi: r.avvisi, nuovo: r.nuovo };
  });

  // Cliente e righe non sono più nel DB (#74): per convertire il portale li manda nella richiesta (il totale deve coincidere con quello della proforma).
  app.post<{ Params: { ref: string }; Body: DatiConversione | undefined }>(
    `${P}/:ref/converti`,
    { schema: { body: { anyOf: [{ type: 'null' }, obj({ cliente: schemaCliente, righe: schemaBusta.properties.righe, note: testo(2000) }, [])] } }, preHandler: guardie.scrittura },
    async (req, reply) => {
    const { ambito, p } = ctx(req);
    consenti(p.fattureScrive, 'emettere documenti');
    const bloccato = nonBloccato();
    if (bloccato) return reply.code(503).send(bloccato);
    const r = await convertiProforma(pool, ambito, req.params.ref, req.body ?? undefined, ctxEmissione, (c, e) => scriviAudit(c, voce(req, 'documento.convertito', e.documento, e.business, { proforma: req.params.ref })));
    r.conserva();
    const d = r.documento;
    req.log.info({ ref: d.ref, numero: d.numero, anno: d.anno, da: req.params.ref }, 'conversione proforma dal portale');
    return { ...d, rif_proforma: req.params.ref, avvisi: r.avvisi };
    },
  );

  app.post<{ Params: { ref: string }; Body: { motivo: string } }>(
    `${P}/:ref/annulla`,
    { schema: { body: obj({ motivo: { type: 'string', minLength: 5, maxLength: 1000 } }, ['motivo']) }, preHandler: guardie.scrittura },
    async (req) => {
      const { ambito, p, s } = ctx(req);
      consenti(p.fattureScrive, 'annullare documenti');
      const d = await annullaProforma(pool, ambito, req.params.ref, req.body.motivo, s.sub, (c, doc, business) => scriviAudit(c, voce(req, 'documento.annullato', doc, business)), ctxEmissione.transito);
      req.log.info({ ref: d.ref, stato: d.stato }, 'annullo dal portale');
      return d;
    },
  );

  // ------------------------------------------------------------ pagamenti (A-F1, #54.6): solo fatture non annullate, un pagamento copre tutto il documento
  /** 401 con l'invito a confermare di nuovo l'accesso, se quello della sessione è più vecchio di 15 minuti (#58 D11). */
  const accessoRecente = (req: FastifyRequest, reply: FastifyReply): FastifyReply | undefined => {
    const r = richiediAccessoRecente(req.sessione!, MINUTI_ACCESSO_RECENTE);
    return r ? reply.code(r.stato).send(r.corpo) : undefined;
  };

  app.post<{ Params: { ref: string }; Body: { data: string; metodo: Metodo; importo?: number } }>(
    `${P}/:ref/pagamento`,
    {
      schema: {
        body: obj(
          // `importo` facoltativo (predefinito: il totale); `metodo` solo bonifico/contanti/altro (stripe e gocardless li registra il servizio); nessun altro campo (niente note).
          { data: dataSchema, metodo: { type: 'string', enum: [...METODI_PORTALE] }, importo: { type: 'number', exclusiveMinimum: 0, maximum: 9_999_999_999.99 } },
          ['data', 'metodo'],
        ),
      },
      preHandler: guardie.scrittura,
    },
    async (req, reply) => {
      const { ambito, p, s } = ctx(req);
      consenti(p.fatturePagamenti, 'registrare i pagamenti');
      const r = await inTransazione(pool, async (c) => {
        const x = await registraPagamentoDaPortale(c, ambito, req.params.ref, { data: req.body.data, metodo: req.body.metodo, importo: req.body.importo, da: s.sub });
        await scriviAudit(c, vocePagamento(req, 'pagamento.registrato', x.documento, { importo: x.importo, metodo: req.body.metodo, data: req.body.data }));
        return { importo: x.importo, ...(await statoDocumento(c, req.params.ref)) };
      });
      req.log.info({ ref: req.params.ref, metodo: req.body.metodo }, 'pagamento registrato dal portale');
      return reply.code(201).send(r);
    },
  );

  app.delete<{ Params: { ref: string } }>(`${P}/:ref/pagamento`, { preHandler: guardie.scrittura }, async (req, reply) => {
    const { ambito, p } = ctx(req);
    consenti(p.fatturePagamenti, 'togliere i pagamenti');
    if (accessoRecente(req, reply)) return reply; // togliere uno stato pagata è un'azione sensibile (#58 D11)
    return inTransazione(pool, async (c) => {
      const x = await annullaPagata(c, ambito, req.params.ref);
      await scriviAudit(c, vocePagamento(req, 'pagamento.annullato', x.documento, { data: x.prima.data, metodo: x.prima.metodo }));
      return statoDocumento(c, req.params.ref);
    });
  });

  app.patch<{ Params: { ref: string }; Body: { scadenza: string | null } }>(
    `${P}/:ref/scadenza`,
    { schema: { body: obj({ scadenza: { anyOf: [dataSchema, { type: 'null' }] } }, ['scadenza']) }, preHandler: guardie.scrittura },
    async (req) => {
      const { ambito, p } = ctx(req);
      consenti(p.fatturePagamenti, 'modificare le scadenze');
      return inTransazione(pool, async (c) => {
        const x = await impostaScadenza(c, ambito, req.params.ref, req.body.scadenza);
        // Se la scadenza è già quella richiesta non si scrive nulla, nemmeno nel registro.
        if (x.cambiata) await scriviAudit(c, vocePagamento(req, 'scadenza.modificata', x.documento, { prima: x.prima, dopo: req.body.scadenza }));
        return statoDocumento(c, req.params.ref);
      });
    },
  );
}

// API del portale: sezione fatture, scritture (#46). Registrato da registraOperativo (src/dashboard-api.ts).
// Le letture (elenco, dettaglio, riepilogo, CSV) stanno ancora in dashboard-api.ts. Qui si emette: nuova fattura o proforma,
// conversione da proforma a fattura (#31), annullo della proforma (#9, #43, #122: solo owner, OTP, motivo da elenco), "Modifica" (#207, src/modifica-documento.ts). Ogni scrittura: sessione + CSRF (guardie.scrittura),
// permesso fattureScrive, attività consentita, e blocco del servizio rispettato come per POST /v1/documenti (#4).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { attivitaConsentita, businessSchema, consenti, ctx, obj, testo, testoOVuoto, type Guardie } from './api-comune.js';
import { schemaBusta, schemaCliente } from './busta.js';
import { scriviAudit, type VoceAudit } from './audit.js';
import { inTransazione } from './db.js';
import { contestoEmissione, convertiProforma, emettiDaPortale, refPortale, rifiutaSeConvertita, type DatiConversione, type NuovoDocumento } from './emissione.js';
import { ErroreStato, perRef } from './documenti.js';
import { creaControlloFatture } from './fattura-controllo.js';
import { opDaPortale } from './fattura-sdi.js';
import type { Ambito } from './sql.js';
import { richiediOtpRecente } from './dashboard-auth.js';
import { CODICI_MOTIVO_ANNULLO, NOTA_ANNULLO_MAX, annullaProformaDalPortale, notaAnnulloValida, type MotivoAnnullo } from './proforma-annullo.js';
import { leggiModifica, modificaDocumento, type DepsModifica, type RichiestaModifica } from './modifica-documento.js';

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

const dataSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };

const corpoDocumento = obj(
  {
    // Id scelto dal client (es. un UUID generato all'apertura del modulo): lo stesso id dà lo stesso ref e quindi lo stesso numero (#18).
    // Niente ':' né '.': ':' è riservato ai ref delle conversioni.
    id_richiesta: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,100}$' },
    // Niente nota_credito: ha la sua rotta (POST /documenti/:ref/nota-credito, src/api-nota-credito.ts), perché non si emette mai senza una fattura da stornare (#132).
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
  // Numeri di fattura in ClickUp contro il contatore, prima di riservare (#4, #117). Senza ClickUp configurato non c'è.
  const controlloFatture = deps.clickup && deps.cfg.clickup ? creaControlloFatture({ pool, notif: deps.notif, cu: deps.cfg.clickup, ops: opDaPortale(deps.clickup) }) : undefined;

  /** Conversione: si controlla solo se sta per nascere un numero; ogni altro caso lo decide (e lo spiega) `convertiProforma`. */
  const controllaConversione = async (ambito: Ambito, ref: string): Promise<void> => {
    if (!controlloFatture) return;
    const p = await perRef(pool, ref);
    // Lo storico lo rifiuta `convertiProforma` (409): prima non si legge ClickUp.
    if (!p || p.tipo !== 'proforma' || p.stato === 'annullato' || p.fonte === 'storico') return;
    if (ambito.business !== null && (p.business === null || !ambito.business.includes(p.business))) return;
    try {
      await rifiutaSeConvertita(pool, p);
    } catch (e) {
      if (e instanceof ErroreStato) return;
      throw e;
    }
    await controlloFatture({ taskProforma: p.clickup_task_id });
  };

  /** Fail closed (#4): se il servizio è bloccato, o non si sa, non si emette. */
  const nonBloccato = () => (!blocco || blocco.bloccato ? { errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' } : undefined);

  app.post<{ Body: NuovoDocumento }>(P, { schema: { body: corpoDocumento }, preHandler: guardie.scrittura }, async (req, reply) => {
    const { ambito, p } = ctx(req);
    consenti(p.fattureScrive, 'emettere documenti');
    const bloccato = nonBloccato();
    if (bloccato) return reply.code(503).send(bloccato);
    // Fuori dalla transazione (chiama ClickUp). Un ritentativo con lo stesso id_richiesta ritrova il documento e non si controlla.
    if (controlloFatture && req.body.tipo === 'fattura') {
      attivitaConsentita(ambito, req.body.business);
      if (!(await perRef(pool, refPortale(req.body.id_richiesta, 'fattura')))) await controlloFatture();
    }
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
    await controllaConversione(ambito, req.params.ref);
    const r = await convertiProforma(pool, ambito, req.params.ref, req.body ?? undefined, ctxEmissione, (c, e) => scriviAudit(c, voce(req, 'documento.convertito', e.documento, e.business, { proforma: req.params.ref })));
    r.conserva();
    const d = r.documento;
    req.log.info({ ref: d.ref, numero: d.numero, anno: d.anno, da: req.params.ref }, 'conversione proforma dal portale');
    return { ...d, rif_proforma: req.params.ref, avvisi: r.avvisi };
    },
  );

  // Annullo di una proforma (#111.4, #122): solo owner, OTP negli ultimi 5 minuti (#112), motivo da elenco chiuso e nota breve facoltativa (mai nel registro né nei log).
  // Ripetere la richiesta su una proforma già annullata non tocca il DB e ritenta solo il passo ClickUp. Le fatture non si annullano mai (#9).
  app.post<{ Params: { ref: string }; Body: { motivo: MotivoAnnullo; nota?: string } }>(
    `${P}/:ref/annulla`,
    {
      schema: { body: obj({ motivo: { type: 'string', enum: CODICI_MOTIVO_ANNULLO }, nota: testoOVuoto(NOTA_ANNULLO_MAX) }, ['motivo']) },
      preHandler: guardie.scrittura,
    },
    async (req, reply) => {
      const { ambito, p, s } = ctx(req);
      consenti(p.proforme, 'annullare le proforme');
      const otp = richiediOtpRecente(req.sessione!);
      if (otp) return reply.code(otp.stato).send(otp.corpo);
      const nota = (req.body.nota ?? '').trim();
      if (!notaAnnulloValida(nota)) return reply.code(400).send({ errore: 'La nota è troppo lunga o contiene caratteri non ammessi (una riga, al massimo 200 caratteri).', codice: 'nota_non_valida' });
      const e = await annullaProformaDalPortale(
        { pool, cfg: deps.cfg, notif: deps.notif, portale: deps.clickup, transito: ctxEmissione.transito, log: req.log },
        { ambito, sub: s.sub },
        req.params.ref,
        { codice: req.body.motivo, nota },
        // Nel registro il codice del motivo, mai la nota (testo libero).
        (doc, business) => voce(req, 'documento.annullato', doc, business, { motivo: req.body.motivo }),
      );
      // Nel log solo ref e stato (mai la nota né dati del cliente).
      req.log.info({ ref: e.documento.ref, stato: e.documento.stato, motivo: req.body.motivo, gia_annullata: e.gia_annullata, clickup: e.clickup }, 'annullo dal portale');
      reply.header('Cache-Control', 'no-store');
      return { ...e.documento, gia_annullata: e.gia_annullata, clickup: e.clickup, ...(e.problemi.length ? { clickup_problemi: e.problemi } : {}), ...(e.messaggio ? { messaggio: e.messaggio } : {}) };
    },
  );

  // ------------------------------------------------------------ Modifica (#207): data, totale, stato e data di incasso, prima in ClickUp e poi nel DB
  const depsModifica = (req: FastifyRequest): DepsModifica => ({ pool, cfg: deps.cfg, portale: deps.clickup, transito: ctxEmissione.transito, log: req.log });
  const chiModifica = (req: FastifyRequest) => {
    const { ambito, s } = ctx(req);
    return { ambito, sub: s.sub, ruoli: s.ruoli.join(','), rete: req.ip };
  };
  /** Stessi ruoli e stesso OTP di "Pagata" sulla proforma (#112). */
  const guardiaModifica = (req: FastifyRequest, reply: FastifyReply): FastifyReply | undefined => {
    consenti(ctx(req).p.fatturePagamenti, 'modificare i documenti');
    const r = richiediOtpRecente(req.sessione!);
    return r ? reply.code(r.stato).send(r.corpo) : undefined;
  };
  const giorno = { anyOf: [dataSchema, { type: 'null' }] };
  const valori = { data: giorno, totale: { anyOf: [{ type: 'number' }, { type: 'null' }] }, stato: { type: 'string', enum: ['da_pagare', 'pagato'] }, incasso: giorno };

  app.get<{ Params: { ref: string } }>(`${P}/:ref/modifica`, { preHandler: guardie.lettura }, async (req, reply) => {
    if (guardiaModifica(req, reply)) return reply;
    reply.header('Cache-Control', 'no-store');
    return leggiModifica(depsModifica(req), chiModifica(req), req.params.ref);
  });

  app.post<{ Params: { ref: string }; Body: RichiestaModifica }>(
    `${P}/:ref/modifica`,
    { schema: { body: obj({ prima: obj(valori, ['data', 'totale', 'stato', 'incasso']), nuovi: obj(valori, []) }, ['prima', 'nuovi']) }, preHandler: guardie.scrittura },
    async (req, reply) => {
      if (guardiaModifica(req, reply)) return reply;
      const r = await modificaDocumento(depsModifica(req), chiModifica(req), req.params.ref, req.body);
      req.log.info({ ref: req.params.ref, campi: r.campi }, 'documento modificato dal portale');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );
}

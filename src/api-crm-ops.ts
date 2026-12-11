// API del portale: sezione CRM (clienti, contatti, note, attività, trattative, viste salvate). Registrata da registraOperativo (src/dashboard-api.ts).
// Il CRM non ha tabelle nel DB (#59, #74): vive solo in ClickUp. Clienti e scheda cliente si leggono da ClickUp (S3-B, #89: src/clienti-crm.ts); clienti e
// referenti si creano e si modificano, i referenti si archiviano (S3-C: src/clienti-scrittura.ts). Il resto ha liste vuote e le scritture rispondono 501
// `non_disponibile` (src/crm-ops.ts), con la stessa autenticazione e lo stesso CSRF di sempre, così il portale non si rompe.
// Ogni scrittura controlla prima il ruolo (403, come in tutte le altre rotte con consenti e ctx): clienti = crmAnagrafica (owner, amministrazione),
// referenti = crmScrive (anche assistenza, con l'ambito del cliente). Le letture richiedono la sessione: tutti i ruoli del portale vedono il CRM (src/dashboard-auth.ts).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, testoOVuoto, type Guardie } from './api-comune.js';
import { richiediAccessoRecente, type Permessi } from './dashboard-auth.js';
import type { ContestoScrittura, DatiCliente, DatiReferente } from './clienti-scrittura.js';
import { LUNGHEZZE } from './clienti-validazione.js';
import { nonDisponibile } from './crm-ops.js';

const FASI = ['nuova', 'contattato', 'proposta', 'trattativa', 'vinta', 'persa'] as const;
const MINUTI_ACCESSO_RECENTE = 15;

// Corpi delle scritture: ogni campo è facoltativo (il nome e, per un cliente nuovo, l'attività li chiede il servizio); un campo vuoto svuota il valore in modifica.
// Le lunghezze sono larghe quanto serve alla normalizzazione (telefono con spazi, P.IVA con prefisso): i limiti veri li applica src/clienti-validazione.ts.
const corpoCliente = obj({
  nome: testoOVuoto(LUNGHEZZE.nome),
  azienda: testoOVuoto(LUNGHEZZE.azienda),
  partita_iva: testoOVuoto(LUNGHEZZE.partita_iva),
  codice_fiscale: testoOVuoto(LUNGHEZZE.codice_fiscale),
  email: testoOVuoto(LUNGHEZZE.email),
  telefono: testoOVuoto(LUNGHEZZE.telefono),
  indirizzo: testoOVuoto(LUNGHEZZE.indirizzo),
  pec: testoOVuoto(LUNGHEZZE.pec),
  sdi: testoOVuoto(LUNGHEZZE.sdi),
  note: testoOVuoto(LUNGHEZZE.note),
  business: testoOVuoto(LUNGHEZZE.id),
});
const corpoReferente = obj({
  nome: testoOVuoto(LUNGHEZZE.nome),
  email: testoOVuoto(LUNGHEZZE.email),
  telefono: testoOVuoto(LUNGHEZZE.telefono),
  ruolo: testoOVuoto(LUNGHEZZE.id),
});

export function registraCrmOps(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const P = '/dashboard/api';
  const { lettura, scrittura } = guardie;

  // Liste: vuote, con la forma di sempre.
  app.get(`${P}/clienti-duplicati`, { preHandler: lettura }, async () => ({ duplicati: [] }));
  app.get(`${P}/attivita`, { preHandler: lettura }, async () => ({ totale: 0, attivita: [] }));
  app.get(`${P}/opportunita`, { preHandler: lettura }, async () => ({ opportunita: [], per_fase: FASI.map((fase) => ({ fase, n: 0, valore: null })) }));
  app.get(`${P}/viste`, { preHandler: lettura }, async () => ({ viste: [] }));

  // Scheda cliente (S3-B, sola lettura da ClickUp, con l'ambito della sessione): CRM spento = 501 come prima; fuori ambito o inesistente = 404.
  app.get<{ Params: { id: string } }>(`${P}/clienti/:id/scheda`, { preHandler: lettura }, async (req) => {
    if (!deps.clientiCrm) throw nonDisponibile();
    return deps.clientiCrm.scheda(ctx(req).ambito, req.params.id);
  });

  // Voci dei menu e campi scrivibili per i moduli "Nuovo cliente" e "Modifica" (attività consentite a chi chiede, ruoli dei referenti). CRM spento: 501.
  app.get(`${P}/clienti-menu`, { preHandler: lettura }, async (req) => {
    if (!deps.clientiScrittura) throw nonDisponibile();
    return deps.clientiScrittura.menu(ctx(req).ambito);
  });

  // Scritture vere (S3-C). Il registro operazioni lo scrive il servizio dopo la scrittura su ClickUp: chi = sub della sessione, mai nome o email (#76).
  const contesto = (req: FastifyRequest): ContestoScrittura => {
    const s = ctx(req).s;
    // 401 con l'invito a confermare di nuovo l'accesso, se serve (cambio di attività di un cliente): lo decide il servizio solo se serve davvero.
    return { sub: s.sub, ruoli: s.ruoli.join(','), rete: req.ip, rifaiLogin: richiediAccessoRecente(s, MINUTI_ACCESSO_RECENTE) };
  };
  const servizio = () => {
    if (!deps.clientiScrittura) throw nonDisponibile();
    return deps.clientiScrittura;
  };
  app.post<{ Body: DatiCliente }>(`${P}/clienti`, { schema: { body: corpoCliente }, preHandler: scrittura }, async (req, reply) => {
    consenti(ctx(req).p.crmAnagrafica, 'creare clienti');
    return reply.code(201).send(await servizio().creaCliente(ctx(req).ambito, contesto(req), req.body));
  });
  app.patch<{ Params: { id: string }; Body: DatiCliente }>(`${P}/clienti/:id`, { schema: { body: corpoCliente }, preHandler: scrittura }, async (req) => {
    consenti(ctx(req).p.crmAnagrafica, 'modificare i clienti');
    return servizio().modificaCliente(ctx(req).ambito, contesto(req), req.params.id, req.body);
  });
  app.post<{ Params: { id: string }; Body: DatiReferente }>(`${P}/clienti/:id/contatti`, { schema: { body: corpoReferente }, preHandler: scrittura }, async (req, reply) => {
    consenti(ctx(req).p.crmScrive, 'modificare i contatti');
    return reply.code(201).send(await servizio().creaReferente(ctx(req).ambito, contesto(req), req.params.id, req.body));
  });
  app.patch<{ Params: { id: string }; Body: DatiReferente }>(`${P}/contatti/:id`, { schema: { body: corpoReferente }, preHandler: scrittura }, async (req) => {
    consenti(ctx(req).p.crmScrive, 'modificare i contatti');
    return servizio().modificaReferente(ctx(req).ambito, contesto(req), req.params.id, req.body);
  });
  // "Elimina" un referente = archiviarlo (reversibile da ClickUp); i referenti non si cancellano mai dal portale.
  app.delete<{ Params: { id: string } }>(`${P}/contatti/:id`, { preHandler: scrittura }, async (req) => {
    consenti(ctx(req).p.crmScrive, 'modificare i contatti');
    return servizio().archiviaReferente(ctx(req).ambito, contesto(req), req.params.id);
  });

  // Scritture non ancora ricostruite: prima il ruolo (403), poi 501. /viste (viste salvate) resta con la sola sessione e il CSRF.
  type Scrittura = [method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, permesso: keyof Permessi | null, cosa: string];
  const scritture: Scrittura[] = [
    ['PUT', '/clienti/:id/piano-sla', 'crmAnagrafica', 'cambiare il piano di assistenza'],
    ['POST', '/clienti/:id/note', 'crmScrive', 'scrivere note'],
    ['PATCH', '/note/:id', 'crmScrive', 'modificare le note'],
    ['DELETE', '/note/:id', 'crmScrive', 'modificare le note'],
    ['POST', '/attivita', 'crmScrive', 'creare attività'],
    ['PATCH', '/attivita/:id', 'crmScrive', 'modificare le attività'],
    ['DELETE', '/attivita/:id', 'crmScrive', 'modificare le attività'],
    ['POST', '/opportunita', 'crmAnagrafica', 'creare trattative'],
    ['PATCH', '/opportunita/:id', 'crmAnagrafica', 'modificare le trattative'],
    ['POST', '/viste', null, ''],
    ['DELETE', '/viste/:id', null, ''],
  ];
  for (const [method, url, permesso, cosa] of scritture) {
    app.route({
      method,
      url: `${P}${url}`,
      preHandler: scrittura,
      handler: async (req) => {
        if (permesso) consenti(ctx(req).p[permesso], cosa);
        throw nonDisponibile();
      },
    });
  }
}

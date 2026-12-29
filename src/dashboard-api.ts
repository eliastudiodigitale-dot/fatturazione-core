// API operative del portale (#46): impostazioni SLA, risposte rapide, home, ricerca, fatturazione. Sezioni CRM e ticket: src/api-crm-ops.ts, src/api-crm-pipeline.ts e
// src/api-ticket-ops.ts (vuote o 501 `non_disponibile` finché non sono su ClickUp, S3, #72).
// Stanno sotto /dashboard/api, dietro la sessione Keycloak. Ogni scrittura controlla permessi del ruolo, ambito delle attività e CSRF.
import type { ProvaChiaveClickUp } from './prova-chiave-clickup.js';
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import type pg from 'pg';
import type { Config } from './config.js';
import type { Notificatore } from './notifiche.js';
import { ErroreRichiesta, filtroTicket, mezzanotteRoma } from './api-crm.js';
import { businessSchema, consenti, ctx, idNum, obj, testo } from './api-comune.js';
import { registraImpostazioni } from './api-impostazioni.js';
import { registraBusiness } from './api-business.js';
import { registraSicurezza } from './api-sicurezza.js';
import type { RotazioneChiave } from './rotazione-chiave.js';
import { registraStudio } from './api-studio.js';
import { registraAvvisi } from './api-avvisi.js';
import { registraProforme } from './api-proforme.js';
import { registraProformeListe } from './api-proforme-liste.js';
import { businessAttivi } from './business.js';
import { registraFatture } from './api-fatture.js';
import { registraFatturaSdi } from './api-fattura-sdi.js';
import { registraNotaCredito } from './api-nota-credito.js';
import { registraCrmOps } from './api-crm-ops.js';
import { registraTicketOps } from './api-ticket-ops.js';
import { registraCrmPipeline } from './api-crm-pipeline.js';
import { inCsv, nonDisponibile, utentiAssegnabili } from './crm-ops.js';
import { cruscotto, ticketPerHome } from './cruscotto.js';
import { creaClientiDocumenti, type ClientiDocumenti } from './clienti-documenti.js';
import { ETICHETTE, GRUPPI } from './stato-gruppi.js';
import type { ClientiCrm } from './clienti-crm.js';
import type { ClientiScrittura } from './clienti-scrittura.js';
import type { ConfigStore } from './config-store.js';
import type { VerificaIntegrazioni } from './integrazioni.js';
import type { Riavvio } from './riavvio.js';
import type { StatoVariabili } from './variabili-attive.js';
import { urlTask, type Allineamento } from './allineamento-clickup.js';
import { etichetteIgnote, senzaEtichette } from './sql.js';
import { cosaFare } from './storico-clickup.js';
import { NON_VERIFICATO, dettaglioDocumento, elencoDocumenti, riepilogoMensile, type FiltroDocumenti } from './fatture.js';
import { STATI_PAGAMENTO, giornoValido, type StatoPagamento } from './pagamenti.js';
import { pianiAmmessi } from './ticket.js';
import { aggiornaRisposta, cerca, conteggiViste, creaRisposta, eliminaRisposta, elencoRisposte } from './portale.js';
import type { ArchivioTransito } from './transito.js';
import type { ClienteEmail } from './email-brevo.js';
import type { PortaleClickUp } from './clickup-cache.js';
import { nomiVisibiliAttivita } from './business-clickup.js';
import type { ServizioTicket } from './ticket-clickup.js';
import type { ServizioPipeline } from './crm-pipeline.js';
import type { ServizioEmailCrm } from './crm-email.js';
import type { ClientiDuplicati } from './clienti-duplicati.js';
import { ErroreSla, impostazioniSla, salvaImpostazioniSla, type ImpostazioniSla, type SlaStore } from './sla.js';

// Helper condivisi con i file api-*.ts delle sezioni (definiti in api-comune.ts, stesso comportamento di sempre).
export { attivitaConsentita, consenti, ctx, obj } from './api-comune.js';
export type { Guardie } from './api-comune.js';

export interface DepsOperativo {
  pool: pg.Pool;
  cfg: Config;
  notif: Notificatore;
  sla: SlaStore;
  /** Modalità bloccata del servizio (SPEC 7): finché è attiva il portale non emette documenti (#4). Se manca, si considera bloccato. */
  blocco?: { readonly bloccato: boolean; readonly motivo?: string };
  /** Archivio in RAM dei dati in transito (#75, #81); se manca si usa quello del processo. */
  transito?: ArchivioTransito;
  /** Strato ClickUp del portale (corsia interattiva + cache di 3 minuti, #59, #65). Senza ClickUp configurato manca: il portale funziona come prima. */
  clickup?: PortaleClickUp;
  /** Cliente dei documenti (S3-D) e clienti del CRM (S3-B): le istanze create da registraDashboard, così documenti e CRM condividono la stessa mappa. */
  clientiDocumenti?: ClientiDocumenti;
  /** Aggiornamento automatico da ClickUp (#191): stato mostrato, documenti inseriti e da sistemare. Senza, valgono i dati del DB. */
  allineamento?: Allineamento;
  clientiCrm?: ClientiCrm;
  /** Scrittura di clienti e referenti su ClickUp (S3-C). Senza, le rotte di scrittura rispondono 501 come prima. */
  clientiScrittura?: ClientiScrittura;
  /** Ticketing in ClickUp (S3-E, #126). Senza, le rotte dei ticket restano vuote o 501 come prima. */
  ticket?: ServizioTicket;
  /** CRM dei lead in ClickUp (pipeline, promemoria, conversione), email singola e duplicati dei clienti (#134, #143, #144). Senza, le rotte restano vuote o 501 come prima. */
  pipeline?: ServizioPipeline;
  emailCrm?: ServizioEmailCrm;
  duplicati?: ClientiDuplicati;
  /** Variabili attive (#91): lo store condiviso col resto del servizio, come sono state caricate all'avvio, il riavvio automatico e la verifica delle integrazioni. Senza (prove) il portale funziona come prima. */
  configStore?: ConfigStore;
  statoVariabili?: StatoVariabili;
  riavvio?: Riavvio;
  verificaIntegrazioni?: VerificaIntegrazioni;
  /** Rotazione della chiave principale dal portale (#157.5, #161). Senza (cifratura non configurata o prove) le rotte rispondono 503. */
  rotazioneChiave?: RotazioneChiave;
  /** Prova in sola lettura di una Chiave API ClickUp prima di salvarla (#210). */
  provaChiaveClickUp?: ProvaChiaveClickUp;
  /** Prove: fetch del servizio Gotenberg (PDF delle proforme, #110). Senza, quello di Node. */
  gotenbergFetch?: typeof fetch;
  /** Prove: chi invia le email (P4). Senza, si usa Brevo con la chiave di `cfg.email`; senza chiave l'invio risponde 409. */
  email?: ClienteEmail;
}

type Q = Record<string, string | undefined>;
const lista = (s?: string) => {
  const v = s?.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20);
  return v?.length ? v : undefined;
};
const numero = (s: string | undefined, nome: string): number | undefined => {
  if (s === undefined || s === '') return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) throw new ErroreRichiesta(`${nome} non valido`);
  return n;
};
const giorno = (s: string | undefined, nome: string, fine = false): string | undefined => {
  if (!s) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ErroreRichiesta(`${nome} non valida (AAAA-MM-GG)`);
  const d = mezzanotteRoma(s);
  return (fine ? new Date(mezzanotteRoma(new Date(d.getTime() + 36 * 3600_000).toISOString().slice(0, 10))) : d).toISOString();
};

/** Un parametro ripetuto (?x=1&x=2) arriva come array: 400, mai 500. */
const unico = (v: unknown, nome: string): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new ErroreRichiesta(`${nome} non valido (parametro ripetuto)`);
  return v;
};
/** Interruttore di un filtro: assente = spento; `1` o `true` = acceso; `0` o `false` = spento; altro 400. */
const booleano = (v: unknown, nome: string): boolean => {
  const s = unico(v, nome);
  if (s === undefined || s === '' || s === '0' || s === 'false') return false;
  if (s === '1' || s === 'true') return true;
  throw new ErroreRichiesta(`${nome} non valido (1 o 0)`);
};
/** Giorno di calendario AAAA-MM-GG (colonne `date`: scadenza), senza fuso orario; estremi inclusi. */
const giornoCalendario = (v: unknown, nome: string): string | undefined => {
  const s = unico(v, nome);
  if (!s) return undefined;
  if (!giornoValido(s)) throw new ErroreRichiesta(`${nome} non valida (AAAA-MM-GG)`);
  return s;
};
/** pagamento=pagata,scaduta,da_pagare (uno o più, separati da virgola). */
const gruppiStato = (v: unknown): FiltroDocumenti['gruppo'] => {
  const l = lista(unico(v, 'gruppo'));
  const ammessi: readonly string[] = [...GRUPPI, NON_VERIFICATO];
  for (const x of l ?? []) if (!ammessi.includes(x)) throw new ErroreRichiesta(`gruppo non valido: ${x} (${ammessi.join(', ')})`);
  return l as FiltroDocumenti['gruppo'];
};

const statiPagamento = (v: unknown): StatoPagamento[] | undefined => {
  const l = lista(unico(v, 'pagamento'));
  for (const x of l ?? []) if (!(STATI_PAGAMENTO as readonly string[]).includes(x)) throw new ErroreRichiesta(`pagamento non valido: ${x} (pagata, scaduta, da_pagare)`);
  return l as StatoPagamento[] | undefined;
};

/**
 * Protezione dalle richieste fatte da altri siti con il cookie dell'utente: le scritture devono avere un'intestazione che un altro sito
 * non può aggiungere (non c'è CORS) e, se il browser manda l'origine, deve essere quella del portale.
 */
export function creaCsrf(urlBase: string) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers['x-richiesta'] !== 'portale') return reply.code(403).send({ errore: 'richiesta non valida' });
    const origin = req.headers.origin;
    if (origin && origin !== urlBase) return reply.code(403).send({ errore: 'origine non consentita' });
  };
}

export function registraOperativo(app: FastifyInstance, d: DepsOperativo, richiediSessione: preHandlerAsyncHookHandler, urlBase: string) {
  const { pool, cfg } = d;
  const P = '/dashboard/api';

  const csrf = creaCsrf(urlBase);
  const lettura = [richiediSessione];
  const scrittura = [richiediSessione, csrf];

  // ------------------------------------------------------------ me e utenti
  app.get(`${P}/utenti`, { preHandler: lettura }, async (req) => ({ utenti: await utentiAssegnabili(pool, ctx(req).ambito) }));
  /** Attività di Impostazioni > SLA: quelle con regole salvate e quelle attive di Impostazioni > Business. */
  const attivitaConfigurate = async () => {
    const [sla, attive] = await Promise.all([d.sla.get(), businessAttivi(pool)]);
    return [...new Set([...Object.keys(sla.business), ...attive])].sort();
  };
  /** La pagina SLA mostra solo le attività della tabella `business` (#187); le regole su altre etichette restano nel DB, non mostrate. */
  const soloNote = async (x: ImpostazioniSla): Promise<ImpostazioniSla> => {
    const note = new Set((await pool.query<{ id: string }>('SELECT id FROM business')).rows.map((r) => r.id));
    return { ...x, business: x.business.filter((b) => note.has(b.business)) };
  };
  /** Piani ammessi per attività (con "nessuno"), per i menu dei ticket e dei clienti. */
  app.get(`${P}/piani-sla`, { preHandler: lettura }, async (req) => {
    const sla = await d.sla.get();
    // Ognuno vede solo le attività del suo ambito (l'owner tutte).
    const { ambito } = ctx(req);
    // Solo attività della tabella `business`: una regola rimasta su un'etichetta vecchia non esce (#187).
    const note = new Set((await pool.query<{ id: string }>('SELECT id FROM business')).rows.map((x) => x.id));
    const visibile = (b: string) => note.has(b) && (ambito.business === null || ambito.business.includes(b));
    // Menu e filtri: solo le attività attive (#187); le regole SLA rimaste su altre etichette non ne aggiungono.
    const business = (await businessAttivi(pool)).filter(visibile);
    return {
      per_business: Object.fromEntries(Object.keys(sla.business).filter(visibile).map((b) => [b, pianiAmmessi(sla, b)])),
      predefiniti: Object.fromEntries(Object.entries(sla.business).filter(([b, v]) => v.pianoPredefinito && visibile(b)).map(([b, v]) => [b, v.pianoPredefinito])),
      business,
      // Nomi visibili (id dello spazio -> nome letto da ClickUp, #73, #159); ripiego all'id, mai un errore.
      nomi_business: await nomiVisibiliAttivita(d.clickup, [...business, ...Object.keys(sla.business).filter(visibile)]),
    };
  });

  // ------------------------------------------------------------ impostazioni SLA (solo owner)
  const schemaOre = (max: number) => ({ type: 'integer', minimum: 1, maximum: max });
  const schemaCoppia = obj({ prima_risposta_ore: schemaOre(720), risoluzione_ore: schemaOre(2160) }, ['prima_risposta_ore', 'risoluzione_ore']);
  app.get(`${P}/impostazioni/sla`, { preHandler: lettura }, async (req) => {
    consenti(ctx(req).p.impostazioni, 'vedere le impostazioni');
    return soloNote(await impostazioniSla(pool, await attivitaConfigurate()));
  });
  app.put<{ Body: ImpostazioniSla }>(
    `${P}/impostazioni/sla`,
    {
      preHandler: scrittura,
      schema: {
        body: obj(
          {
            predefinito: schemaCoppia,
            business: {
              type: 'array',
              maxItems: 50,
              items: obj(
                {
                  business: businessSchema,
                  standard: { anyOf: [schemaCoppia, { type: 'null' }] },
                  piano_predefinito: { anyOf: [{ type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,15}$' }, { type: 'null' }] },
                  piani: { type: 'array', maxItems: 20, items: obj({ piano: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,15}$' }, prima_risposta_ore: schemaOre(720), risoluzione_ore: schemaOre(2160) }, ['piano', 'prima_risposta_ore', 'risoluzione_ore']) },
                },
                ['business', 'standard', 'piano_predefinito', 'piani'],
              ),
            },
          },
          ['predefinito', 'business'],
        ),
      },
    },
    async (req) => {
      const { p, chi } = ctx(req);
      consenti(p.impostazioni, 'cambiare le impostazioni');
      try {
        await salvaImpostazioniSla(pool, d.sla, req.body, chi);
      } catch (e) {
        if (e instanceof ErroreSla) throw new ErroreRichiesta(e.message);
        throw e;
      }
      req.log.info({ chi }, 'impostazioni SLA aggiornate');
      return soloNote(await impostazioniSla(pool, await attivitaConfigurate()));
    },
  );

  // ------------------------------------------------------------ viste dei ticket con i numeri, ricerca globale, risposte rapide
  app.get<{ Querystring: Q }>(`${P}/ticket-viste`, { preHandler: lettura }, async (req) => {
    const { s, ambito } = ctx(req);
    return d.ticket?.attivo ? d.ticket.conteggiViste(ambito, s.email ?? s.nome, lista(req.query.business)) : conteggiViste(pool, ambito, s.email ?? s.nome, lista(req.query.business));
  });

  /** Home (#51): da risolvere e statistiche in una sola chiamata; le parti economiche escono solo se la sessione vede gli importi. */
  app.get<{ Querystring: { business?: string; giorni?: '7' | '30' | '90'; anni?: '1' | '2' | '3' | '4' } }>(
    `${P}/oggi`,
    {
      preHandler: lettura,
      schema: { querystring: obj({ business: { type: 'string', maxLength: 200 }, giorni: { type: 'string', enum: ['7', '30', '90'] }, anni: { type: 'string', enum: ['1', '2', '3', '4'] } }) },
    },
    async (req) => {
      const { ambito, chi } = ctx(req);
      const business = lista(req.query.business);
      const giorni = req.query.giorni ? (Number(req.query.giorni) as 7 | 30 | 90) : 30;
      // Ticket da ClickUp (una lettura in cache): se ClickUp non risponde la home resta com'era, con i ticket vuoti, e non si rompe.
      const ticket = d.ticket?.attivo ? await ticketPerHome(d.ticket, ambito, business, giorni, app.log) : undefined;
      return cruscotto(pool, ambito, { clickup: d.allineamento?.esclusioni(), ticket, chi, business: lista(req.query.business), riservatoMaxOre: cfg.riconciliazione.riservatoMaxOre, giorni: req.query.giorni ? (Number(req.query.giorni) as 7 | 30 | 90) : undefined, anni_confronto: req.query.anni ? Number(req.query.anni) : undefined });
    },
  );

  app.get<{ Querystring: Q }>(`${P}/cerca`, { preHandler: lettura, schema: { querystring: obj({ q: { type: 'string', maxLength: 100 }, business: { type: 'string', maxLength: 200 } }) } }, async (req) => {
    return cerca(pool, ctx(req).ambito, req.query.q ?? '', lista(req.query.business), d.allineamento?.nascosti());
  });

  app.get(`${P}/risposte-rapide`, { preHandler: lettura }, async (req) => ({ risposte: await elencoRisposte(pool, ctx(req).ambito) }));
  const propsRisposta = { nome: testo(80), testo: testo(4000), business: { anyOf: [businessSchema, { type: 'null' }] } };
  app.post<{ Body: { nome: string; testo: string; business?: string | null } }>(
    `${P}/risposte-rapide`,
    { preHandler: scrittura, schema: { body: obj(propsRisposta, ['nome', 'testo']) } },
    async (req, reply) => {
      const { p, chi } = ctx(req);
      consenti(p.impostazioni, 'gestire le risposte rapide');
      return reply.code(201).send({ id: await creaRisposta(pool, req.body, chi) });
    },
  );
  app.patch<{ Params: { id: string }; Body: { nome?: string; testo?: string; business?: string | null } }>(
    `${P}/risposte-rapide/:id`,
    { preHandler: scrittura, schema: { body: obj(propsRisposta) } },
    async (req) => {
      consenti(ctx(req).p.impostazioni, 'gestire le risposte rapide');
      await aggiornaRisposta(pool, idNum(req.params.id), req.body);
      return { ok: true };
    },
  );
  app.delete<{ Params: { id: string } }>(`${P}/risposte-rapide/:id`, { preHandler: scrittura }, async (req) => {
    consenti(ctx(req).p.impostazioni, 'gestire le risposte rapide');
    await eliminaRisposta(pool, idNum(req.params.id));
    return { ok: true };
  });

  // ------------------------------------------------------------ fatturazione: letture (le scritture sono in api-fatture.ts)
  // Cliente dei documenti letto da ClickUp (S3-D, #84): nome in tabella, scheda nel dettaglio, filtro per nome. Mai nel DB né nei log.
  const clienti = d.clientiDocumenti ?? creaClientiDocumenti({ portale: d.clickup, cfg, log: app.log });
  const filtroDocumenti = (q: Q): FiltroDocumenti => {
    const ordine = q.ordine as FiltroDocumenti['ordine'] | undefined;
    if (ordine && !['recenti', 'vecchi', 'importo', 'numero'].includes(ordine)) throw new ErroreRichiesta('ordine non valido');
    const anno = numero(q.anno, 'anno');
    return {
      tipo: lista(q.tipo), stato: lista(q.stato), gruppo: gruppiStato(q.gruppo), fonte: lista(q.fonte), business: lista(q.business), anno, q: unico(q.q, 'q')?.trim() || undefined, cliente: unico(q.cliente, 'cliente')?.trim() || undefined,
      da: giorno(q.da, 'da'), a: giorno(q.a, 'a', true), importoMin: numero(q.importo_min, 'importo_min'), importoMax: numero(q.importo_max, 'importo_max'), ordine,
      pagamento: statiPagamento(q.pagamento), scadenzaDa: giornoCalendario(q.scadenza_da, 'scadenza_da'), scadenzaA: giornoCalendario(q.scadenza_a, 'scadenza_a'),
      limite: numero(q.limite, 'limite'), offset: numero(q.offset, 'offset'), daFatturare: booleano(q.da_fatturare, 'da_fatturare'),
    };
  };
  app.get<{ Querystring: Q }>(`${P}/documenti`, { preHandler: lettura }, async (req) => {
    const { ambito, p } = ctx(req);
    const al = d.allineamento;
    // Si risponde subito con i dati del DB: la lettura di ClickUp va avanti da sola e la pagina si aggiorna quando finisce.
    const aggiornamento = al?.allApertura() ?? false;
    const r = await elencoDocumenti(pool, ambito, filtroDocumenti(req.query), false, clienti, al);
    if (!al || !p.impostazioniFatturazione) return { ...r, aggiornamento };
    // I nomi delle task sono testo libero: le attività che non sono in tabella non escono (#187).
    const sistemare = al.daSistemare().map((e) => ({ tipo: e.tipo, numero: e.numero, anno: e.anno, motivo: e.motivo, cosa: cosaFare(e.motivo, e.tipo), documento: e.documento, cliente: e.cliente, url: urlTask(e.task_id), ...(e.archiviata ? { archiviata: true } : {}) }));
    return { ...r, aggiornamento, da_sistemare: senzaEtichette(sistemare, await etichetteIgnote(pool)), senza_numero: al.senzaNumero() };
  });
  app.get(`${P}/documenti-aggiornamento`, { preHandler: lettura }, async () => {
    await d.allineamento?.attendi();
    return {};
  });
  // Pulsante "Aggiorna": rilegge ClickUp con lo stesso giro di quello automatico. Risponde solo l'esito: l'elenco si richiede a parte, con l'ambito di chi chiede.
  app.post(`${P}/documenti-aggiornamento`, { preHandler: scrittura }, async (req, reply) => {
    if (!ctx(req).ambito.soldi) return reply.code(403).send({ errore: 'la sezione Fatturazione non è disponibile per questo ruolo' });
    if (!d.allineamento) return reply.code(503).send({ errore: 'ClickUp non è configurato' });
    return { esito: await d.allineamento.forza() };
  });
  app.get<{ Params: { ref: string } }>(`${P}/documenti/:ref`, { preHandler: lettura }, async (req, reply) => {
    const x = await dettaglioDocumento(pool, ctx(req).ambito, req.params.ref, clienti, d.allineamento);
    if (!x) return reply.code(404).send({ errore: 'documento non trovato' });
    return x;
  });
  app.get<{ Querystring: Q }>(`${P}/documenti-riepilogo`, { preHandler: lettura }, async (req) => ({
    mesi: await riepilogoMensile(pool, ctx(req).ambito, { business: lista(req.query.business), anno: numero(req.query.anno, 'anno') }),
  }));

  // ------------------------------------------------------------ esportazione CSV (con gli stessi filtri della lista)
  app.get<{ Params: { cosa: string }; Querystring: Q }>(`${P}/export/:cosa`, { preHandler: lettura }, async (req, reply) => {
    const { ambito } = ctx(req);
    const q = req.query;
    let csv: string;
    if (req.params.cosa === 'documenti') {
      const r = await elencoDocumenti(pool, ambito, filtroDocumenti(q), true, clienti, d.allineamento);
      csv = inCsv(r.documenti.map((x) => ({ ...x, stato: x.gruppo ? ETICHETTE[x.gruppo] : 'Non verificato' })), [
        { chiave: 'ref', titolo: 'Rif' }, { chiave: 'tipo', titolo: 'Tipo' }, { chiave: 'anno', titolo: 'Anno' }, { chiave: 'numero', titolo: 'Numero' }, { chiave: 'data_riserva', titolo: 'Data' },
        { chiave: 'stato', titolo: 'Stato' }, { chiave: 'business', titolo: 'Attività' }, { chiave: 'totale', titolo: 'Importo' },
        { chiave: 'data_pagamento', titolo: 'Pagata il' }, { chiave: 'metodo_pagamento', titolo: 'Metodo' },
      ]);
    } else if (req.params.cosa === 'ticket' && d.ticket?.attivo) {
      // Stessi filtri dell'elenco, tutti i ticket che li soddisfano (massimo 5000), senza dati del cliente oltre al nome.
      const filtro = filtroTicket(req.query, ctx(req).s.email ?? ctx(req).s.nome);
      const righe: Awaited<ReturnType<ServizioTicket['elenco']>>['ticket'] = [];
      for (let offset = 0; offset < 5000; offset += 200) {
        const r = await d.ticket.elenco(ambito, { ...filtro, limite: 200, offset });
        righe.push(...r.ticket);
        if (righe.length >= r.totale) break;
      }
      csv = inCsv(righe as unknown as Record<string, unknown>[], [
        { chiave: 'ref', titolo: 'Rif' }, { chiave: 'oggetto', titolo: 'Oggetto' }, { chiave: 'cliente_nome', titolo: 'Cliente' }, { chiave: 'stato', titolo: 'Stato' },
        { chiave: 'priorita', titolo: 'Priorità' }, { chiave: 'assegnato_a', titolo: 'Assegnato a' }, { chiave: 'business', titolo: 'Attività' }, { chiave: 'piano_sla', titolo: 'Piano SLA' },
        { chiave: 'aperto_il', titolo: 'Aperto il' }, { chiave: 'scade_prima_risposta', titolo: 'Scade prima risposta' }, { chiave: 'scade_risoluzione', titolo: 'Scade risoluzione' }, { chiave: 'minuti_telefono', titolo: 'Minuti telefono' },
      ]);
    } else if (req.params.cosa === 'ticket' || req.params.cosa === 'clienti') {
      // I clienti si esportano più avanti; i ticket solo con ClickUp acceso.
      throw nonDisponibile();
    } else return reply.code(404).send({ errore: 'esportazione sconosciuta' });
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${req.params.cosa}-${new Date().toISOString().slice(0, 10)}.csv"`)
      .header('Cache-Control', 'no-store')
      .send(csv);
  });

  // ------------------------------------------------------------ sezioni nuove (un file ciascuna, una riga ciascuna)
  const guardie = { lettura, scrittura };
  registraImpostazioni(app, d, guardie);
  registraBusiness(app, d, guardie);
  registraSicurezza(app, d, guardie);
  registraStudio(app, d, guardie);
  registraAvvisi(app, d, guardie);
  registraProforme(app, d, guardie);
  registraProformeListe(app, d, guardie);
  registraFatture(app, d, guardie);
  registraFatturaSdi(app, d, guardie);
  registraNotaCredito(app, d, guardie);
  registraCrmOps(app, d, guardie);
  registraCrmPipeline(app, d, guardie);
  registraTicketOps(app, d, guardie);

}

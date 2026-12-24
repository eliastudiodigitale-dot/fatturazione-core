// API del portale: proforme da approvare (flusso proforme P1 e P2, #103, #105). Solo owner (permesso `proforme`). Registrata da registraOperativo (src/dashboard-api.ts).
// Legge al momento da ClickUp con lo strato del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #87): i progetti con la casella "proforma"
// vera. Nessun dato nel DB, nei log o su disco (#59, #74, #97). P2: anteprima del documento (HTML identico al PDF, generato in RAM, mostrato in un iframe
// sandbox della pagina); P3: approvazione, rifiuto e note al cliente (src/proforma-approvazione.ts, #110).
// Guasti di ClickUp: 502 `clickup_non_disponibile` (error handler di src/app.ts); un problema di una lista (campi, id) è un esito della lista, non un errore.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, type Guardie } from './api-comune.js';
import { richiediOtpRecente } from './dashboard-auth.js';
import { contestoEmissione } from './emissione.js';
import { creaGotenberg } from './gotenberg.js';
import { approvaProforma, rifiutaProforma, salvaNote, NOTE_MAX, type DepsApprovazione, type Richiedente } from './proforma-approvazione.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { ErroreCodaClickUpPiena } from './clickup.js';
import { guasto, testoDi } from './clienti-documenti.js';
import type { ProformeConfig } from './config.js';
import { leggiProformeDaApprovare, type EsitoLista, type FonteProforme, type ProformaDaApprovare } from './proforme-da-approvare.js';
import { creaProformaDaBozza, leggiBozzeDaCreare, type BozzaProforma, type EsitoCreaProforma } from './proforme-bozze.js';
import { anteprimaProforma } from './proforma-anteprima.js';
import { escapeHtml } from './proforma-html.js';
import { obj, testoOVuoto } from './api-comune.js';
import { creaClienteEmail } from './email-brevo.js';
import { elencaDaInviare, inviaProforma, type DocumentoDaInviare } from './proforma-invio.js';
import { randomBytes } from 'node:crypto';

const P = '/dashboard/api/proforme';
const taskIdSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' };

/**
 * Intestazioni del documento dell'anteprima (e della sua pagina d'errore): è una pagina a sé, mostrata in un iframe sandbox (sandbox vuoto = nessuno script,
 * origine opaca) della pagina del portale. Niente script, niente rete (`default-src 'none'`), immagini e caratteri solo data:, stile solo col nonce di questa
 * risposta; può stare in una cornice solo di questo stesso sito. Mai in cache.
 */
export function intestazioniAnteprima(nonce: string): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
    'X-Frame-Options': 'SAMEORIGIN',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  };
}

/** Pagina d'errore dentro l'iframe: titolo, spiegazione e codice (mai dati del cliente). */
const paginaErrore = (nonce: string, messaggio: string, codice: string, mancanti?: string[]): string =>
  `<!doctype html><html lang="it"><head><meta charset="utf-8"><title>Anteprima non disponibile</title><style nonce="${escapeHtml(nonce)}">body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;padding:20px;font-size:14px;line-height:1.5}h1{font-size:16px;margin:0 0 8px}.cod{color:#555;font-size:12px}</style></head>` +
  `<body><main role="alert"><h1>Anteprima non disponibile</h1><p>${escapeHtml(messaggio)}</p>${mancanti?.length ? `<p>Da compilare: ${escapeHtml(mancanti.join(', '))}.</p>` : ''}<p class="cod">Codice: ${escapeHtml(codice)}</p></main></body></html>`;

/**
 * Lettura attraverso lo strato del portale: elenco riletto per intero ogni 3 minuti (una casella tolta in ClickUp deve sparire), nomi dalla cache.
 * `conNomeCliente` (default sì): la pagina risolve il nome dalla scheda se la relazione non lo porta; il conteggio del badge no, così non legge schede cliente.
 */
export function fonteDaPortale(portale: PortaleClickUp, opz: { conNomeCliente?: boolean } = {}): FonteProforme {
  const base: FonteProforme = {
    campiLista: (lista) => portale.campiLista(lista),
    nomeSpazio: (spazio) => portale.nomeSpazio(spazio),
    elenco: async (lista, filtri) => {
      const r = await portale.elencoCompleto(lista, filtri);
      return { task: r.valore, vecchio: r.vecchio };
    },
  };
  if (opz.conNomeCliente === false) return base;
  return {
    ...base,
    nomeCliente: async (id) => {
      try {
        return testoDi((await portale.task(id)).valore.nome);
      } catch (e) {
        if (guasto(e)) return null; // il nome è un di più: senza, la riga resta con il cliente "da controllare"
        throw e;
      }
    },
  };
}

export interface RispostaDaApprovare {
  /** Interruttore acceso (PROFORME_FLUSSO_ATTIVO). Spento: nessuna lettura di ClickUp. */
  attivo: boolean;
  /** Acceso, ClickUp configurato e almeno una lista scelta in Impostazioni > Proforme (#149). */
  configurato: boolean;
  totale: number;
  proforme: ProformaDaApprovare[];
  liste: EsitoLista[];
  vecchio: boolean;
}

export interface RispostaDaInviare {
  attivo: boolean;
  configurato: boolean;
  /** Brevo è configurato (chiave e mittente): se no, "Invia email" non può funzionare e il portale lo dice. */
  email_configurata: boolean;
  totale: number;
  documenti: DocumentoDaInviare[];
  vecchio: boolean;
}

export interface RispostaBozze {
  /** Interruttore acceso (PROFORME_FLUSSO_ATTIVO). Spento: l'elenco si legge lo stesso, ma "Crea proforma" non è consentito (n8n è ancora acceso). */
  attivo: boolean;
  /** ClickUp configurato e almeno una lista scelta in Impostazioni > Proforme (#149). */
  configurato: boolean;
  totale: number;
  bozze: BozzaProforma[];
  liste: EsitoLista[];
  vecchio: boolean;
}

const VUOTA = (attivo: boolean, configurato: boolean): RispostaDaApprovare => ({ attivo, configurato, totale: 0, proforme: [], liste: [], vecchio: false });

export function registraProforme(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const { lettura } = guardie;
  const cfg: ProformeConfig = deps.cfg.proforme;
  const accesso = (req: Parameters<typeof ctx>[0]) => consenti(ctx(req).p.proforme, 'vedere le proforme da approvare');

  // `completa` = pagina (verifica del Business e nomi dei clienti dalle schede); false = badge (solo il conteggio, nessuna scheda cliente letta)
  const leggi = async (completa: boolean): Promise<RispostaDaApprovare> => {
    if (!cfg.attivo) return VUOTA(false, false);
    if (!deps.clickup || cfg.liste.length === 0) return VUOTA(true, false);
    const r = await leggiProformeDaApprovare(fonteDaPortale(deps.clickup, { conNomeCliente: completa }), cfg.liste, { verificaBusiness: completa });
    return { attivo: true, configurato: true, totale: r.proforme.length, proforme: r.proforme, liste: r.liste, vecchio: r.vecchio };
  };

  /** `?fresco=1` (apertura della pagina e "Aggiorna", non il contatore del menu): le liste si rileggono da ClickUp. */
  const rinfresca = (req: { query: unknown }, liste: (string | undefined)[]) => {
    if ((req.query as { fresco?: unknown }).fresco !== '1') return;
    for (const l of liste) if (l) deps.clickup?.rinfrescaLista(l);
  };
  const listeProgetti = () => cfg.liste.map((l) => l.lista);

  // "Bozze da creare": progetti con lo stato "da creare pf" (anche se di tipo done in ClickUp). Si leggono anche con l'interruttore spento (la pagina le mostra, il
  // pulsante no): è una lettura del portale con la cache di 3 minuti, come le da approvare. Nessun dato nel DB o nei log.
  app.get(`${P}/bozze`, { preHandler: lettura }, async (req, reply): Promise<RispostaBozze> => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    if (!deps.clickup || cfg.liste.length === 0) return { attivo: cfg.attivo, configurato: false, totale: 0, bozze: [], liste: [], vecchio: false };
    rinfresca(req, listeProgetti());
    const r = await leggiBozzeDaCreare(fonteDaPortale(deps.clickup), cfg.liste, { verificaBusiness: true });
    return { attivo: cfg.attivo, configurato: true, totale: r.bozze.length, bozze: r.bozze, liste: r.liste, vecchio: r.vecchio };
  });

  // Avvisi non bloccanti dell'ultima anteprima (#193): fuori dal documento, che resta identico al PDF. Solo id della task e una frase fissa, in RAM.
  const avvisiAnteprima = new Map<string, string>();
  app.get<{ Params: { taskId: string } }>(
    `${P}/:taskId/anteprima/avviso`,
    { preHandler: lettura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']) } },
    async (req, reply) => {
      accesso(req);
      reply.header('Cache-Control', 'no-store');
      return { avviso: avvisiAnteprima.get(req.params.taskId) ?? null };
    },
  );

  // Anteprima (P2): lo stesso HTML del PDF, generato in RAM a ogni richiesta, mai salvato. GET senza effetti: serve come `src` dell'iframe. Solo task che risultano
  // nell'elenco da approvare. Chi chiede JSON (Accept: application/json) riceve l'errore come JSON { errore, messaggio }, gli altri una pagina d'errore leggibile.
  app.get<{ Params: { taskId: string } }>(
    `${P}/:taskId/anteprima`,
    { preHandler: lettura, schema: { params: obj({ taskId: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } }, ['taskId']) } },
    async (req, reply) => {
      accesso(req);
      const nonce = randomBytes(16).toString('base64');
      const intestazioni = intestazioniAnteprima(nonce);
      const accetta = String(req.headers.accept ?? '');
      const json = accetta.includes('application/json') && !accetta.includes('text/html');
      const fallimento = (stato: number, codice: string, messaggio: string, mancanti?: string[]) => {
        if (json) return reply.code(stato).header('Cache-Control', 'no-store').send({ errore: codice, messaggio, ...(mancanti ? { mancanti } : {}) });
        return reply.code(stato).headers(intestazioni).send(paginaErrore(nonce, messaggio, codice, mancanti));
      };
      avvisiAnteprima.delete(req.params.taskId);
      if (!deps.clickup) return fallimento(409, 'flusso_non_attivo', 'ClickUp non è configurato: il flusso proforme non può funzionare.');
      let esito;
      try {
        esito = await anteprimaProforma({ portale: deps.clickup, fonte: fonteDaPortale(deps.clickup, { conNomeCliente: false }), pool: deps.pool, cfg: deps.cfg, notif: deps.notif }, req.params.taskId, { nonce });
      } catch (e) {
        // ClickUp non risponde (502) o coda piena (503): lo stesso esito del resto del portale, ma leggibile dentro l'iframe.
        const stato = e instanceof ErroreClickUpNonDisponibile ? 502 : e instanceof ErroreCodaClickUpPiena ? 503 : 0;
        if (!stato) throw e;
        req.log.warn({ evento: stato === 502 ? 'clickup_non_disponibile' : 'clickup_coda_piena' }, 'anteprima proforma: ClickUp non disponibile');
        return fallimento(stato, stato === 502 ? 'clickup_non_disponibile' : 'clickup_coda_piena', 'ClickUp non risponde: riprova tra poco.');
      }
      if (!esito.ok) return fallimento(esito.stato, esito.codice, esito.messaggio, esito.mancanti);
      if (esito.avviso) {
        if (avvisiAnteprima.size >= 200) avvisiAnteprima.clear();
        avvisiAnteprima.set(req.params.taskId, esito.avviso);
      }
      // Nel log solo il fatto (mai nomi, importi o id del cliente).
      req.log.info({ evento: 'proforma_anteprima' }, 'anteprima proforma generata');
      return reply.code(200).headers(intestazioni).send(esito.html);
    },
  );

  app.get(`${P}/da-approvare`, { preHandler: lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    if (cfg.attivo) rinfresca(req, listeProgetti());
    return leggi(true);
  });

  // Per il badge della voce di menu (ogni minuto): stesso elenco dalla cache, senza la verifica del Business (una richiesta in meno per lista).
  app.get(`${P}/da-approvare/conteggio`, { preHandler: lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    const r = await leggi(false);
    return { attivo: r.attivo, configurato: r.configurato, da_approvare: r.totale, vecchio: r.vecchio };
  });

  // ------------------------------------------------------------ P3: approva, rifiuta, note (#110)
  const ctxEmissione = contestoEmissione(deps.cfg, deps.transito);
  const pdf = creaGotenberg({ url: cfg.gotenbergUrl, fetchFn: deps.gotenbergFetch });
  const depsApprovazione = (req: Parameters<typeof ctx>[0]): DepsApprovazione => ({
    portale: deps.clickup!,
    pool: deps.pool,
    cfg: deps.cfg,
    notif: deps.notif,
    contesto: ctxEmissione,
    pdf,
    log: req.log,
  });
  const richiedente = (req: Parameters<typeof ctx>[0]): Richiedente => {
    const { ambito, s } = ctx(req);
    return { ambito, sub: s.sub, ruoli: s.ruoli.join(','), rete: req.ip };
  };
  /** Controlli comuni delle scritture: permesso (solo owner), OTP degli ultimi 5 minuti (401 otp_richiesto, #112, #110.3), ClickUp configurato. */
  const preparaScrittura = (req: Parameters<typeof ctx>[0], reply: { code(n: number): { send(b: unknown): unknown } }, azione: string, recente: boolean) => {
    consenti(ctx(req).p.proforme, azione);
    if (recente) {
      const r = richiediOtpRecente(req.sessione!);
      if (r) return reply.code(r.stato).send(r.corpo);
    }
    if (!deps.clickup) return reply.code(409).send({ errore: 'ClickUp non è configurato: il flusso proforme non può funzionare.', codice: 'flusso_non_attivo' });
    return undefined;
  };

  app.post<{ Params: { taskId: string } }>(
    `${P}/:taskId/approva`,
    { preHandler: guardie.scrittura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']) } },
    async (req, reply) => {
      const no = preparaScrittura(req, reply, 'approvare le proforme', true);
      if (no) return no;
      // Fail closed (#4): bloccato o stato del blocco ignoto = nessun numero.
      if (!deps.blocco || deps.blocco.bloccato) return reply.code(503).send({ errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' });
      const r = await approvaProforma(depsApprovazione(req), req.params.taskId, richiedente(req));
      // Nel log solo numero e anno (mai nomi, importi, email o id del cliente).
      req.log.info({ evento: 'proforma_approvata', numero: r.numero, ripresa: r.ripresa }, 'proforma approvata dal portale');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );

  app.post<{ Params: { taskId: string } }>(
    `${P}/:taskId/rifiuta`,
    { preHandler: guardie.scrittura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']) } },
    async (req, reply) => {
      const no = preparaScrittura(req, reply, 'rifiutare le proforme', true);
      if (no) return no;
      const r = await rifiutaProforma(depsApprovazione(req), req.params.taskId, richiedente(req));
      req.log.info({ evento: 'proforma_rifiutata' }, 'proforma rifiutata dal portale');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );

  // "Crea proforma" da una bozza (stato "da creare pf"): casella proforma a vero sul progetto e proforma subito tra le da approvare, senza aspettare il giro dei 5
  // minuti. Non riserva numeri (resta all'Approva). Solo owner, OTP degli ultimi 5 minuti, interruttore acceso (409 flusso_non_attivo). Due clic = una scrittura.
  app.post<{ Params: { taskId: string } }>(
    `${P}/:taskId/crea`,
    { preHandler: guardie.scrittura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']) } },
    async (req, reply): Promise<EsitoCreaProforma | unknown> => {
      const no = preparaScrittura(req, reply, 'creare le proforme', true);
      if (no) return no;
      const r = await creaProformaDaBozza(depsApprovazione(req), req.params.taskId, richiedente(req));
      // Nel log solo l'esito (mai nomi, importi o id del cliente).
      req.log.info({ evento: 'proforma_creata_da_bozza', esito: r.esito, in_elenco: r.in_elenco }, 'proforma creata dal portale da una bozza');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );

  // Note al cliente (facoltative, dopo l'approvazione): solo in RAM cifrata, mai nel PDF (#109). Nel log nemmeno la lunghezza.
  app.post<{ Params: { taskId: string }; Body: { testo: string } }>(
    `${P}/:taskId/note`,
    { preHandler: guardie.scrittura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']), body: obj({ testo: testoOVuoto(NOTE_MAX) }, ['testo']) } },
    async (req, reply) => {
      const no = preparaScrittura(req, reply, 'aggiungere note alle proforme', false);
      if (no) return no;
      const r = await salvaNote(depsApprovazione(req), req.params.taskId, req.body.testo);
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );

  // ------------------------------------------------------------ P4: approvate da inviare, invio dell'email (#103, #106, #109)
  // Chi invia le email: quello delle prove, oppure Brevo con la chiave della configurazione. Senza chiave nessuno (409 email_non_configurata).
  const clienteEmail = (req: Parameters<typeof ctx>[0]) => deps.email ?? (deps.cfg.email ? creaClienteEmail({ apiKey: deps.cfg.email.apiKey, log: req.log }) : undefined);
  const emailConfigurata = Boolean(deps.email ?? (deps.cfg.email?.apiKey && deps.cfg.email.mittente));

  app.get(`${P}/da-inviare`, { preHandler: lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    const base = { email_configurata: emailConfigurata, totale: 0, documenti: [] as DocumentoDaInviare[], vecchio: false };
    if (!cfg.attivo) return { attivo: false, configurato: false, ...base } satisfies RispostaDaInviare;
    if (!deps.clickup || cfg.liste.length === 0) return { attivo: true, configurato: false, ...base } satisfies RispostaDaInviare;
    rinfresca(req, [deps.cfg.clickup?.listId.proforma]);
    const r = await elencaDaInviare({ ...depsApprovazione(req), email: clienteEmail(req) });
    return { attivo: true, configurato: true, email_configurata: emailConfigurata, totale: r.documenti.length, documenti: r.documenti, vecchio: r.vecchio } satisfies RispostaDaInviare;
  });

  // Invia l'email della proforma approvata (note facoltative nel corpo: se ci sono sostituiscono quelle salvate). Un solo invio anche con due clic.
  app.post<{ Params: { taskId: string }; Body: { note?: string } | undefined }>(
    `${P}/:taskId/invia`,
    { preHandler: guardie.scrittura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']), body: obj({ note: testoOVuoto(NOTE_MAX) }) } },
    async (req, reply) => {
      const no = preparaScrittura(req, reply, 'inviare le proforme', true);
      if (no) return no;
      const r = await inviaProforma({ ...depsApprovazione(req), email: clienteEmail(req) }, req.params.taskId, richiedente(req), req.body?.note);
      // Nel log solo numero ed esito (mai nomi, indirizzi, importi o note).
      req.log.info({ evento: 'proforma_inviata', numero: r.numero, gia_inviata: r.gia_inviata, solo_stato: r.solo_stato }, 'proforma inviata dal portale');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );
}

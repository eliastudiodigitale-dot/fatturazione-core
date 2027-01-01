// API del portale: proforme da approvare (flusso proforme P1 e P2, #103, #105). Solo owner (permesso `proforme`). Registrata da registraOperativo (src/dashboard-api.ts).
// Legge al momento da ClickUp con lo strato del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #87): i progetti con la casella "proforma"
// vera. Nessun dato nel DB, nei log o su disco (#59, #74, #97). P2: anteprima del documento (HTML identico al PDF, generato in RAM, mostrato in un iframe
// sandbox della pagina); P3: approvazione con email, "Riprova email" e rifiuto (src/proforma-approvazione.ts, src/proforma-invio.ts, #110, #219), con l'avanzamento a passi.
// Guasti di ClickUp: 502 `clickup_non_disponibile` (error handler di src/app.ts); un problema di una lista (campi, id) è un esito della lista, non un errore.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, type Guardie } from './api-comune.js';
import { richiediOtpRecente } from './dashboard-auth.js';
import { contestoEmissione } from './emissione.js';
import { creaGotenberg } from './gotenberg.js';
import { rifiutaProforma, NOTE_MAX, type DepsApprovazione, type Richiedente } from './proforma-approvazione.js';
import { creaAvanzamento, type Avanzamento } from './proforma-avanzamento.js';
import { ErroreCrm } from './crm-ops.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { ErroreCodaClickUpPiena } from './clickup.js';
import { guasto, testoDi } from './clienti-documenti.js';
import type { ProformeConfig } from './config.js';
import { leggiProformeDaApprovare, type EsitoLista, type FonteProforme, type ProformaDaApprovare } from './proforme-da-approvare.js';
import { creaProformaDaBozza, leggiBozzeDaCreare, proformeVive, type BozzaProforma, type NotaBozza, type EsitoCreaProforma } from './proforme-bozze.js';
import { anteprimaProforma } from './proforma-anteprima.js';
import { escapeHtml } from './proforma-html.js';
import { MemoriaAnteprime } from './proforma-memoria.js';
import { conTempi, nuoviTempi, riepilogoTempi, segnaFase, type Tempi } from './tempi.js';
import { obj, testoOVuoto } from './api-comune.js';
import { creaClienteEmail } from './email-brevo.js';
import { approvaEInvia, elencaDaRiprovare, riprovaEmail, type EmailDaRiprovare, type RichiestaRiprova } from './proforma-invio.js';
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

export interface RispostaDaRiprovare {
  attivo: boolean;
  configurato: boolean;
  /** Brevo è configurato (chiave e mittente): se no, non si può approvare né riprovare e il portale lo dice. */
  email_configurata: boolean;
  totale: number;
  documenti: EmailDaRiprovare[];
  vecchio: boolean;
}

export interface RispostaBozze {
  /** Interruttore acceso (PROFORME_FLUSSO_ATTIVO). Spento: l'elenco si legge lo stesso, ma "Crea proforma" non è consentito (n8n è ancora acceso). */
  attivo: boolean;
  /** ClickUp configurato e almeno una lista scelta in Impostazioni > Proforme (#149). */
  configurato: boolean;
  totale: number;
  bozze: BozzaProforma[];
  /** Progetti "da creare pf" che da qui non si possono creare, con il perché e cosa fare. */
  note: NotaBozza[];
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
    if (!deps.clickup || cfg.liste.length === 0) return { attivo: cfg.attivo, configurato: false, totale: 0, bozze: [], note: [], liste: [], vecchio: false };
    rinfresca(req, listeProgetti());
    const r = await leggiBozzeDaCreare(fonteDaPortale(deps.clickup), cfg.liste, (ids) => proformeVive(deps.pool, ids), { verificaBusiness: true });
    return { attivo: cfg.attivo, configurato: true, totale: r.bozze.length, bozze: r.bozze, note: r.note, liste: r.liste, vecchio: r.vecchio };
  });

  const ctxEmissione = contestoEmissione(deps.cfg, deps.transito);
  const avanzamento = creaAvanzamento();
  // Dell'ultima anteprima, fuori dal documento (che resta identico al PDF): l'avviso non bloccante (#193) e l'impronta di ciò che si è visto. In RAM,
  // per utente e progetto: chi approva confronta ciò che ha visto lui.
  const viste = new Map<string, { avviso: string | null; impronta: string | null }>();
  const chiaveVista = (sub: string, taskId: string) => `${sub}|${taskId}`;
  const memoria = new MemoriaAnteprime(ctxEmissione.transito);
  /** Tempi per passo: solo numeri e nomi delle fasi, mai nomi, importi, email o id del cliente. */
  const logTempi = (req: Parameters<typeof ctx>[0], tipo: 'anteprima' | 'approva', t: Tempi, ok: boolean, daMemoria: boolean) =>
    req.log.info({ evento: 'proforma_tempi', tipo, esito: ok ? 'ok' : 'errore', memoria: daMemoria, ...riepilogoTempi(t) }, 'proforma: tempi');
  app.get<{ Params: { taskId: string } }>(
    `${P}/:taskId/anteprima/avviso`,
    { preHandler: lettura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']) } },
    async (req, reply) => {
      accesso(req);
      reply.header('Cache-Control', 'no-store');
      return viste.get(chiaveVista(ctx(req).s.sub, req.params.taskId)) ?? { avviso: null, impronta: null };
    },
  );

  // Anteprima (P2): lo stesso HTML del PDF, generato in RAM e riaperto dalla copia cifrata per pochi minuti, mai salvato. GET senza effetti: serve come `src` dell'iframe. Solo task che risultano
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
      const sub = ctx(req).s.sub;
      viste.delete(chiaveVista(sub, req.params.taskId));
      if (!deps.clickup) return fallimento(409, 'flusso_non_attivo', 'ClickUp non è configurato: il flusso proforme non può funzionare.');
      let esito;
      avanzamento.azzera(req.params.taskId);
      avanzamento.passo(req.params.taskId, 'anteprima', 'letture');
      const tempi = nuoviTempi('letture');
      const clickup = deps.clickup;
      try {
        esito = await conTempi(tempi, () =>
          anteprimaProforma({ portale: clickup, fonte: fonteDaPortale(clickup, { conNomeCliente: false }), pool: deps.pool, cfg: deps.cfg, notif: deps.notif, chiave: ctxEmissione.chiave, log: req.log, memoria }, req.params.taskId, { nonce, sub }),
        );
        logTempi(req, 'anteprima', tempi, esito.ok, esito.ok && esito.memoria === true);
        avanzamento.fine(req.params.taskId, 'anteprima', { ok: esito.ok, ...(esito.ok ? {} : { codice: esito.codice }) });
      } catch (e) {
        avanzamento.fine(req.params.taskId, 'anteprima', { ok: false, codice: 'errore' });
        logTempi(req, 'anteprima', tempi, false, false);
        // ClickUp non risponde (502) o coda piena (503): lo stesso esito del resto del portale, ma leggibile dentro l'iframe.
        const stato = e instanceof ErroreClickUpNonDisponibile ? 502 : e instanceof ErroreCodaClickUpPiena ? 503 : 0;
        if (!stato) throw e;
        req.log.warn({ evento: stato === 502 ? 'clickup_non_disponibile' : 'clickup_coda_piena' }, 'anteprima proforma: ClickUp non disponibile');
        return fallimento(stato, stato === 502 ? 'clickup_non_disponibile' : 'clickup_coda_piena', 'ClickUp non risponde: riprova tra poco.');
      }
      if (!esito.ok) return fallimento(esito.stato, esito.codice, esito.messaggio, esito.mancanti);
      if (viste.size >= 200) viste.clear();
      viste.set(chiaveVista(sub, req.params.taskId), { avviso: esito.avviso ?? null, impronta: esito.impronta ?? null });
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

  // ------------------------------------------------------------ P3: approva, rifiuta, riprova email (#110, #219)
  const pdf = creaGotenberg({ url: cfg.gotenbergUrl, fetchFn: deps.gotenbergFetch });
  // Chi invia le email: quello delle prove, oppure Brevo con la chiave della configurazione. Senza chiave nessuno (409 email_non_configurata).
  const clienteEmail = (req: Parameters<typeof ctx>[0]) => deps.email ?? (deps.cfg.email ? creaClienteEmail({ apiKey: deps.cfg.email.apiKey, log: req.log }) : undefined);
  const emailConfigurata = Boolean(deps.email ?? (deps.cfg.email?.apiKey && deps.cfg.email.mittente));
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
  const preparaScrittura = (req: Parameters<typeof ctx>[0], reply: { code(n: number): { send(b: unknown): unknown } }, azione: string) => {
    consenti(ctx(req).p.proforme, azione);
    const r = richiediOtpRecente(req.sessione!);
    if (r) return reply.code(r.stato).send(r.corpo);
    if (!deps.clickup) return reply.code(409).send({ errore: 'ClickUp non è configurato: il flusso proforme non può funzionare.', codice: 'flusso_non_attivo' });
    return undefined;
  };

  // Approva: numero, PDF, task "pf inviata" ed email, in una richiesta sola. Il corpo porta le note (facoltative, mai nel PDF) e l'impronta dell'anteprima.
  app.post<{ Params: { taskId: string }; Body: { note?: string; impronta?: string } | undefined }>(
    `${P}/:taskId/approva`,
    { preHandler: guardie.scrittura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']), body: obj({ note: testoOVuoto(NOTE_MAX), impronta: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } }) } },
    async (req, reply) => {
      const no = preparaScrittura(req, reply, 'approvare le proforme');
      if (no) return no;
      // Fail closed (#4): bloccato o stato del blocco ignoto = nessun numero.
      if (!deps.blocco || deps.blocco.bloccato) return reply.code(503).send({ errore: 'servizio in modalità bloccata: nessuna emissione consentita', codice: 'servizio_bloccato' });
      const id = req.params.taskId;
      // I passi si scrivono solo da quando il lavoro ha il lock: chi aspetta in fila non cancella quelli di chi sta lavorando.
      let cominciato = false;
      let numeroVisto: string | undefined;
      avanzamento.azzera(id);
      const tempi = nuoviTempi('letture');
      const passo: DepsApprovazione['passo'] = (fase, numero) => {
        cominciato = true;
        numeroVisto = numero ?? numeroVisto;
        segnaFase(fase, tempi);
        avanzamento.passo(id, 'approva', fase, numero);
      };
      let r;
      try {
        r = await conTempi(tempi, () => approvaEInvia({ ...depsApprovazione(req), email: clienteEmail(req), passo }, id, richiedente(req), { note: req.body?.note, impronta: req.body?.impronta ?? viste.get(chiaveVista(ctx(req).s.sub, id))?.impronta ?? undefined }));
      } catch (e) {
        logTempi(req, 'approva', tempi, false, false);
        // Il progetto non è più quello visto: la copia dell'anteprima non vale più.
        // La prossima anteprima legge come Approva: altrimenti mostrerebbe di nuovo la stessa versione incompleta.
        if (e instanceof ErroreCrm && e.extra?.codice === 'cambiata_dopo_anteprima') {
          memoria.togli(id);
          memoria.segnaAutorevole(id);
        }
        if (cominciato) avanzamento.fine(id, 'approva', { ok: false, ...(numeroVisto ? { numero: numeroVisto } : {}), codice: e instanceof ErroreCrm ? String(e.extra?.codice ?? 'errore') : 'errore' });
        throw e;
      }
      memoria.togli(id);
      memoria.dimenticaAutorevole(id);
      viste.delete(chiaveVista(ctx(req).s.sub, id));
      logTempi(req, 'approva', tempi, true, false);
      avanzamento.fine(id, 'approva', { ok: true, numero: r.numero, email: r.email.esito });
      // Nel log solo numero, anno ed esito (mai nomi, importi, email, note o id del cliente).
      req.log.info({ evento: 'proforma_approvata', numero: r.numero, ripresa: r.ripresa, email: r.email.esito }, 'proforma approvata dal portale');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );

  // Il passo in corso di anteprima o approvazione: solo RAM, nessuna chiamata a ClickUp, nessun dato del cliente.
  app.get<{ Params: { taskId: string } }>(
    `${P}/:taskId/avanzamento`,
    { preHandler: lettura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']) } },
    async (req, reply): Promise<{ avanzamento: Avanzamento | null }> => {
      accesso(req);
      reply.header('Cache-Control', 'no-store');
      return { avanzamento: avanzamento.leggi(req.params.taskId) ?? null };
    },
  );

  app.post<{ Params: { taskId: string } }>(
    `${P}/:taskId/rifiuta`,
    { preHandler: guardie.scrittura, schema: { params: obj({ taskId: taskIdSchema }, ['taskId']) } },
    async (req, reply) => {
      const no = preparaScrittura(req, reply, 'rifiutare le proforme');
      if (no) return no;
      const r = await rifiutaProforma(depsApprovazione(req), req.params.taskId, richiedente(req));
      memoria.togli(req.params.taskId);
      memoria.dimenticaAutorevole(req.params.taskId);
      viste.delete(chiaveVista(ctx(req).s.sub, req.params.taskId));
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
      const no = preparaScrittura(req, reply, 'creare le proforme');
      if (no) return no;
      const r = await creaProformaDaBozza(depsApprovazione(req), req.params.taskId, richiedente(req));
      // Nel log solo l'esito (mai nomi, importi o id del cliente).
      req.log.info({ evento: 'proforma_creata_da_bozza', esito: r.esito, in_elenco: r.in_elenco }, 'proforma creata dal portale da una bozza');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );

  // ------------------------------------------------------------ email da riprovare (#219)
  app.get(`${P}/email-da-riprovare`, { preHandler: lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    const base = { email_configurata: emailConfigurata, totale: 0, documenti: [] as EmailDaRiprovare[], vecchio: false };
    if (!cfg.attivo) return { attivo: false, configurato: false, ...base } satisfies RispostaDaRiprovare;
    if (!deps.clickup || cfg.liste.length === 0) return { attivo: true, configurato: false, ...base } satisfies RispostaDaRiprovare;
    rinfresca(req, [deps.cfg.clickup?.listId.proforma]);
    const r = await elencaDaRiprovare({ ...depsApprovazione(req), email: clienteEmail(req), allineamento: deps.allineamento });
    return { attivo: true, configurato: true, email_configurata: emailConfigurata, totale: r.documenti.length, documenti: r.documenti, vecchio: r.vecchio } satisfies RispostaDaRiprovare;
  });

  // Rimanda l'email di una proforma approvata. `ultimo` è l'esito che la pagina ha visto: se nel frattempo è cambiato non si invia (409 esito_cambiato).
  app.post<{ Params: { taskId: string }; Body: RichiestaRiprova }>(
    `${P}/:taskId/riprova-email`,
    {
      preHandler: guardie.scrittura,
      schema: {
        params: obj({ taskId: taskIdSchema }, ['taskId']),
        body: obj({ note: testoOVuoto(NOTE_MAX), ultimo: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[0-9]{1,18}$' }] }, conferma_incerto: { type: 'boolean' } }, ['ultimo']),
      },
    },
    async (req, reply) => {
      const no = preparaScrittura(req, reply, 'inviare le proforme');
      if (no) return no;
      const r = await riprovaEmail({ ...depsApprovazione(req), email: clienteEmail(req) }, req.params.taskId, richiedente(req), req.body);
      // Nel log solo numero ed esito (mai nomi, indirizzi, importi o note).
      req.log.info({ evento: 'proforma_email_riprovata', numero: r.numero, esito: r.email.esito }, 'email della proforma riprovata dal portale');
      reply.header('Cache-Control', 'no-store');
      return r;
    },
  );
}

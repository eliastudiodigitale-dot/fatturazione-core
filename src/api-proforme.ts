// API del portale: proforme da approvare (flusso proforme P1 e P2, #103, #105). Solo owner (permesso `proforme`). Registrata da registraOperativo (src/dashboard-api.ts).
// Legge al momento da ClickUp con lo strato del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #87): i progetti con la casella "proforma"
// vera. Nessun dato nel DB, nei log o su disco (#59, #74, #97). P2: anteprima del documento (HTML identico al PDF, generato in RAM, mostrato in un iframe
// sandbox della pagina); approvazione e rifiuto arrivano in P3.
// Guasti di ClickUp: 502 `clickup_non_disponibile` (error handler di src/app.ts); un problema di una lista (campi, id) è un esito della lista, non un errore.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, type Guardie } from './api-comune.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { ErroreCodaClickUpPiena } from './clickup.js';
import { guasto, testoDi } from './clienti-documenti.js';
import type { ProformeConfig } from './config.js';
import { leggiProformeDaApprovare, type EsitoLista, type FonteProforme, type ProformaDaApprovare } from './proforme-da-approvare.js';
import { anteprimaProforma } from './proforma-anteprima.js';
import { escapeHtml } from './proforma-html.js';
import { obj } from './api-comune.js';
import { randomBytes } from 'node:crypto';

const P = '/dashboard/api/proforme';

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
  /** Acceso, ClickUp configurato e almeno una lista in PROFORME_LISTE. */
  configurato: boolean;
  totale: number;
  proforme: ProformaDaApprovare[];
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
      // Nel log solo il fatto (mai nomi, importi o id del cliente).
      req.log.info({ evento: 'proforma_anteprima' }, 'anteprima proforma generata');
      return reply.code(200).headers(intestazioni).send(esito.html);
    },
  );

  app.get(`${P}/da-approvare`, { preHandler: lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    return leggi(true);
  });

  // Per il badge della voce di menu (ogni minuto): stesso elenco dalla cache, senza la verifica del Business (una richiesta in meno per lista).
  app.get(`${P}/da-approvare/conteggio`, { preHandler: lettura }, async (req, reply) => {
    accesso(req);
    reply.header('Cache-Control', 'no-store');
    const r = await leggi(false);
    return { attivo: r.attivo, configurato: r.configurato, da_approvare: r.totale, vecchio: r.vecchio };
  });
}

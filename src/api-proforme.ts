// API del portale: proforme da approvare (flusso proforme P1, #103). Solo owner (permesso `proforme`). Registrata da registraOperativo (src/dashboard-api.ts).
// Legge al momento da ClickUp con lo strato del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #87): i progetti con la casella "proforma"
// vera. Nessun dato nel DB, nei log o su disco (#59, #74, #97). In P1 la rotta è di sola lettura: anteprima, approvazione e rifiuto arrivano dopo.
// Guasti di ClickUp: 502 `clickup_non_disponibile` (error handler di src/app.ts); un problema di una lista (campi, id) è un esito della lista, non un errore.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, type Guardie } from './api-comune.js';
import type { PortaleClickUp } from './clickup-cache.js';
import { guasto, testoDi } from './clienti-documenti.js';
import type { ProformeConfig } from './config.js';
import { leggiProformeDaApprovare, type EsitoLista, type FonteProforme, type ProformaDaApprovare } from './proforme-da-approvare.js';

const P = '/dashboard/api/proforme';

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

// Flusso proforme, pezzo P1 (#103): ogni 5 minuti il servizio cerca i progetti con la casella "proforma" vera e, se ce ne sono di nuove o il numero cambia,
// manda un avviso (centro avvisi + Telegram) con il solo numero e il percorso del portale: mai nomi, importi o id di clienti.
// Niente viene salvato: lo stato tra un giro e l'altro è solo l'insieme degli id dei progetti già visti, in memoria del processo (mai nel DB né su disco).
// Il lavoro passa dal lock ClickUp del worker (un solo lavoro alla volta su ClickUp) e legge in corsia background con un filtro sul campo: mai tutta la
// lista con le subtask. Spento (PROFORME_FLUSSO_ATTIVO) non legge nulla. In P1 non si scrive su ClickUp.
import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import type { ClickUpApi } from './clickup.js';
import type { ProformeConfig } from './config.js';
import type { Notificatore } from './notifiche.js';
import { conLockClickUp } from './worker.js';
import { ETICHETTA_CAMPO, leggiProformeDaApprovare, type ChiaveCampoProgetto, type FonteProforme, type LetturaProforme } from './proforme-da-approvare.js';

/** Ogni quanti secondi gira il lavoro (#64). */
export const INTERVALLO_PROFORME_SEC = 300;

/** Lettura in corsia background, senza cache: il lavoro periodico non passa dallo strato del portale. */
export function fonteDaApi(api: Pick<ClickUpApi, 'campiLista' | 'nomeSpazio' | 'elencaTaskCrm'>): FonteProforme {
  return {
    campiLista: (lista) => api.campiLista(lista),
    nomeSpazio: (spazio) => api.nomeSpazio(spazio),
    elenco: async (lista, filtri) => ({ task: await api.elencaTaskCrm(lista, { ...filtri, archiviate: false }), vecchio: false }),
  };
}

export interface DepsFlussoProforme {
  pool: pg.Pool;
  api: Pick<ClickUpApi, 'campiLista' | 'nomeSpazio' | 'elencaTaskCrm'>;
  cfg: ProformeConfig;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  notif: Notificatore;
  /** Per le prove. */
  ora?: () => Date;
}

export type EsitoGiroProforme =
  | { stato: 'spento' | 'occupato' | 'errore' }
  | { stato: 'ok'; in_attesa: number; nuove: number; avvisato: boolean; lettura: LetturaProforme };

/** Data e ora di Roma, AAAA-MM-GG HH:MM: rende diverso ogni avviso (la deduplica guarda codice e dettagli) senza dire altro. */
const quando = (d: Date): string => `${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' }).format(d)}`;

export function creaFlussoProforme(deps: DepsFlussoProforme) {
  const { pool, api, cfg, log, notif } = deps;
  const ora = deps.ora ?? (() => new Date());
  /** Id dei progetti visti all'ultimo giro: solo in memoria, serve a capire se ne sono arrivati di nuovi. */
  let visti = new Set<string>();

  const nomi = (k: ChiaveCampoProgetto[]) => k.map((x) => ETICHETTA_CAMPO[x]).join(', ');
  /** Solo nomi di campo e id di lista: gli avvisi sulla configurazione di ClickUp non portano dati. */
  const segnalaListe = (l: LetturaProforme) => {
    for (const e of l.liste) {
      if (e.stato === 'campi_non_affidabili')
        notif.anomalia('proforme_campi_non_affidabili', {
          risorsa: e.lista,
          attivita: e.attivita,
          dettaglio: [e.campi_mancanti.length && `mancanti: ${nomi(e.campi_mancanti)}`, e.campi_ambigui.length && `ambigui: ${nomi(e.campi_ambigui)}`, e.campi_incerti.length && `tipo inatteso: ${nomi(e.campi_incerti)}`].filter(Boolean).join('; '),
        });
      else if (e.stato === 'rifiutata') notif.anomalia('proforme_lista_rifiutata', { risorsa: e.lista, attivita: e.attivita, status: e.status ?? null });
    }
  };

  return {
    /** Un giro. Non lancia: un guasto di ClickUp dà `errore` (solo lo stato HTTP nel log) e si riprova al giro dopo. */
    async giro(): Promise<EsitoGiroProforme> {
      if (!cfg.attivo || cfg.liste.length === 0) return { stato: 'spento' };
      let lettura: LetturaProforme | 'occupato';
      try {
        lettura = await conLockClickUp(pool, () => leggiProformeDaApprovare(fonteDaApi(api), cfg.liste));
      } catch (e) {
        // Mai il messaggio (può citare percorsi o valori): solo lo stato di ClickUp, se c'è.
        log.warn({ evento: 'proforme_giro_fallito', status: (e as { status?: number }).status ?? null }, 'proforme: lettura di ClickUp non riuscita');
        return { stato: 'errore' };
      }
      if (lettura === 'occupato') return { stato: 'occupato' };
      segnalaListe(lettura);
      const ids = new Set(lettura.proforme.map((p) => p.task_id));
      const nuove = [...ids].filter((id) => !visti.has(id)).length;
      const cambia = ids.size !== visti.size;
      visti = ids;
      const avvisato = ids.size > 0 && (nuove > 0 || cambia);
      // Solo il numero (e quante sono nuove): il percorso del portale lo scrive il catalogo degli avvisi. Mai nomi, importi o id.
      if (avvisato) notif.anomalia('proforme_da_approvare', { numero: ids.size, nuove, dettaglio: `rilevate il ${quando(ora())}` });
      log.info({ evento: 'proforme_giro', in_attesa: ids.size, nuove }, 'proforme: giro concluso');
      return { stato: 'ok', in_attesa: ids.size, nuove, avvisato, lettura };
    },
  };
}

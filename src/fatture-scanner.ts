// Flusso fattura, scanner (#111.1): ogni 5 minuti il servizio cerca in "proforme e fatture" le task con la casella fattura vera e senza nr-fattura (il clic
// fatto in ClickUp) e assegna il numero come "Segna inviata SDI" dal portale (src/fattura-sdi.ts): numero dal contatore, t-fattura = importo della proforma,
// data di oggi (o quella già scritta nella task), stato "completato". Spento di default (FATTURE_SCANNER_ATTIVO): finché n8n o l'automazione di ClickUp assegnano
// il numero a mano, il servizio non deve toccare le stesse task.
//
// Una task alla volta, dentro il lock ClickUp del worker (un solo lavoro alla volta su ClickUp) e il lock del documento. Nulla viene salvato tra un giro e l'altro:
// lo stato è tutto in ClickUp e nel DB (la task con nr-fattura e chiave fattura non è più candidata). Task che non si possono trattare (nessuna proforma
// con quella chiave, importo diverso, numero già scritto, data fuori ordine, campi mancanti...) restano ferme con un avviso nel centro avvisi, mai con numeri
// "di fortuna" (#4). Nei log e negli avvisi: solo id di task, codici e numeri, mai nomi o importi (#59, #97).
import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { chiaviIn, type ClickUpApi, type TaskCrm } from './clickup.js';
import { numeroScritto } from './clickup-campi.js';
import type { Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import type { Documento } from './documenti.js';
import type { ContestoEmissione } from './emissione.js';
import { opDaApi, scopriCampiFattura, segnaInviataSdi, type DepsFattura } from './fattura-sdi.js';
import type { Notificatore } from './notifiche.js';
import { ErroreMigrazioneMancante, avvisaMigrazioneMancante, traduciErrorePagamenti } from './pagamenti.js';
import { vero } from './proforme-da-approvare.js';
import { AMBITO_TOTALE } from './sql.js';
import { conLockClickUp } from './worker.js';

/** Ogni quanti secondi gira il lavoro (come le proforme, #64). */
export const INTERVALLO_FATTURE_SEC = 300;
/** Numeri assegnati al massimo in un giro: ognuna costa una decina di richieste a ClickUp, il resto aspetta il giro dopo. */
export const MAX_ASSEGNATE_PER_GIRO = 10;
/** Task toccate al massimo in un giro (comprese quelle ferme con un avviso, che costano poche richieste ma non devono togliere il posto alle altre). */
export const MAX_TENTATIVI_PER_GIRO = 40;

export interface DepsScanner {
  pool: pg.Pool;
  api: ClickUpApi;
  cfg: Pick<Config, 'clickup' | 'fatture'>;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  notif: Notificatore;
  contesto: ContestoEmissione;
  /** Per le prove. */
  ora?: () => Date;
}

export interface EsitoGiroFatture {
  stato: 'spento' | 'occupato' | 'errore' | 'ok';
  /** Task con la casella fattura vera e senza numero. */
  candidate?: number;
  /** Numeri assegnati (o riprese portate a termine). */
  assegnate?: number;
  /** Task ferme con un avviso. */
  bloccate?: number;
  /** Task lasciate al giro dopo (tetto per giro o documento in lavorazione altrove). */
  rimandate?: number;
}

/** Chi risulta nel registro: il servizio, non una persona (#76). */
const SERVIZIO = { ambito: AMBITO_TOTALE, sub: 'servizio:fatture', ruoli: 'servizio' };

const chiaveProforma = (valore: unknown): { anno: number; numero: number } | undefined => {
  const testo = Array.isArray(valore) ? valore.join(' ') : String(valore ?? '');
  const k = chiaviIn(testo).find((x) => x.tipo === 'proforma');
  return k ? { anno: k.anno, numero: k.numero } : undefined;
};

export function creaScannerFatture(deps: DepsScanner) {
  const { pool, api, cfg, log, notif } = deps;
  const cu = cfg.clickup;
  const depsFattura: DepsFattura | undefined = cu ? { ops: opDaApi(api), pool, cfg: { clickup: cu }, notif, contesto: deps.contesto, log, ...(deps.ora ? { ora: deps.ora } : {}) } : undefined;

  return {
    /** Un giro. Non lancia: un guasto di ClickUp dà `errore` (solo lo stato HTTP nel log) e si riprova al giro dopo. */
    async giro(): Promise<EsitoGiroFatture> {
      if (!cfg.fatture.scannerAttivo || !cu || !depsFattura) return { stato: 'spento' };
      let esito: EsitoGiroFatture | 'occupato';
      try {
        esito = await conLockClickUp(pool, async (): Promise<EsitoGiroFatture> => {
          const lista = cu.listId.fattura;
          const campi = scopriCampiFattura(await api.campiLista(lista), cu.campi);
          if (!campi.flag.id || !campi.numero.id) {
            const nomi = [!campi.flag.id && 'fattura', !campi.numero.id && 'nr-fattura'].filter(Boolean).join(', ');
            notif.anomalia('fatture_scanner_campi_non_affidabili', { risorsa: lista, dettaglio: `campi mancanti, doppi o di tipo diverso: ${nomi}` });
            return { stato: 'ok', candidate: 0, assegnate: 0, bloccate: 0, rimandate: 0 };
          }
          // Filtro sulla casella (una richiesta per pagina, come per le proforme); il numero vuoto si ricontrolla qui (ClickUp può ignorare un filtro).
          const vere = await api.elencaTaskCrm(lista, { campi: [{ campoId: campi.flag.id, valore: true }], archiviate: false });
          const candidate = vere.filter((t) => !t.parent && vero(t.campi[campi.flag.id!]) && !numeroScritto(String(t.campi[campi.numero.id!] ?? '')));
          const r = { stato: 'ok' as const, candidate: candidate.length, assegnate: 0, bloccate: 0, rimandate: 0 };
          // Con almeno una candidata si legge la lista intera una volta sola (anche chiuse e archiviate): serve al controllo del contatore e delle date di ogni numero (#117, #113).
          const tutte = candidate.length ? await api.elencaTaskCrm(lista) : [];
          let fermo = false;
          for (const t of candidate) {
            if (fermo || r.assegnate >= MAX_ASSEGNATE_PER_GIRO || r.assegnate + r.bloccate >= MAX_TENTATIVI_PER_GIRO) {
              r.rimandate++;
              continue;
            }
            const esitoTask = await trattaTask(t, tutte);
            if (esitoTask === 'assegnata') r.assegnate++;
            else if (esitoTask === 'bloccata') r.bloccate++;
            else r.rimandate++;
            // Contatore indietro: vale per tutte le task e il controllo costa una lettura di tutta la lista, quindi il giro si ferma qui.
            if (esitoTask === 'contatore_indietro') fermo = true;
          }
          return r;
        });
      } catch (e) {
        // Colonne o tabella dei pagamenti mancanti (migrazione 006): un solo avviso per avvio, come per Stripe e GoCardless.
        if (traduciErrorePagamenti(e) instanceof ErroreMigrazioneMancante) avvisaMigrazioneMancante(notif, { fonte: 'fatture' });
        // Mai il messaggio (può citare percorsi o valori): solo lo stato di ClickUp, se c'è.
        log.warn({ evento: 'fatture_giro_fallito', status: (e as { status?: number }).status ?? null }, 'fatture: giro non riuscito');
        return { stato: 'errore' };
      }
      if (esito === 'occupato') return { stato: 'occupato' };
      log.info({ evento: 'fatture_giro', candidate: esito.candidate, assegnate: esito.assegnate, bloccate: esito.bloccate }, 'fatture: giro concluso');
      return esito;
    },
  };

  /** Una task candidata: trova la proforma dalla chiave e fa lo stesso di "Segna inviata SDI". Un guasto di ClickUp (non un blocco) interrompe il giro. */
  async function trattaTask(t: TaskCrm, lista: TaskCrm[]): Promise<'assegnata' | 'bloccata' | 'rimandata' | 'contatore_indietro'> {
    const bloccata = (codice: string, extra: Record<string, string | number> = {}) => {
      notif.anomalia('fattura_scanner_bloccata', { codice, task: t.id, ...extra });
      return 'bloccata' as const;
    };
    const k = chiaveProforma(t.campi[cu!.campi.chiave]);
    if (!k) return bloccata('task_senza_proforma');
    const r = await pool.query<Documento>(`SELECT * FROM documenti WHERE tipo = 'proforma' AND anno = $1 AND numero = $2`, [k.anno, k.numero]);
    const proforma = r.rows[0];
    // La task deve essere quella del documento: nel dubbio non si assegna nessun numero.
    if (!proforma || proforma.clickup_task_id !== t.id) return bloccata('task_non_corrisponde', { anno: k.anno, numero: k.numero });
    try {
      await segnaInviataSdi(depsFattura!, proforma.ref, SERVIZIO, { origine: 'scanner', lista });
      return 'assegnata';
    } catch (e) {
      if (e instanceof ErroreCrm) {
        const codice = String(e.extra?.codice ?? 'errore');
        if (codice === 'documento_in_lavorazione') return 'rimandata'; // il portale (o il worker) sta lavorando sullo stesso documento: al giro dopo
        if (codice === 'clickup_non_disponibile') throw e; // ClickUp giù: il giro si ferma, nessun avviso per ogni task
        // Il contatore indietro ha già il suo avviso critico (#117): qui non si ripete.
        return codice === 'contatore_indietro' ? 'contatore_indietro' : bloccata(codice, { numero: proforma.numero, anno: proforma.anno });
      }
      throw e;
    }
  }
}

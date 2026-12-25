// Controllo in ClickUp prima di riservare il numero di una fattura (#4, #117): per tutte le strade che non passano da "Segna inviata SDI"
// (Stripe, GoCardless, portale, POST /v1/documenti). Stessa lettura e stesso confronto col contatore di src/fattura-sdi.ts. Sola lettura.
// Nel dubbio non si riserva: lettura fallita o campo nr-fattura non trovato = nessun numero. Negli avvisi solo codici e id di task (#59, #97).
import type pg from 'pg';
import type { CampiClickUp, Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { perRef } from './documenti.js';
import { Rifiuto, type Giro } from './eventi.js';
import { ErroreClickUp, ErroreCodaClickUpPiena, listeUniche, type TaskCrm } from './clickup.js';
import { clickUpNonDisponibile } from './clickup-cache.js';
import { controllaContatore, fattureInClickUp, scopriCampiFattura, type FatturaInClickUp, type OpClickUp } from './fattura-sdi.js';
import { campiNumerazioneAssenti, numeroScritto } from './clickup-campi.js';
import type { Notificatore } from './notifiche.js';
import { oggiRoma } from './pagamenti.js';

export interface DepsControlloFatture {
  pool: pg.Pool;
  notif: Pick<Notificatore, 'anomalia'>;
  cu: NonNullable<Config['clickup']> & { campi: CampiClickUp };
  /** Lettura di ClickUp: `opDaApi` (corsia background) o `opDaPortale`. Il limite di richieste è quello del client. */
  ops: Pick<OpClickUp, 'campiLista' | 'taskLista'>;
}

/**
 * `taskProforma`: la task della proforma da cui nasce la fattura, se c'è: non deve avere già un nr-fattura. Lancia `ErroreCrm`.
 * `giro`: dentro un giro di ripresa degli eventi ClickUp si legge una volta sola (anche se la lettura fallisce); il contatore si rilegge sempre.
 */
export type ControlloFatture = (o?: { taskProforma?: string | null; giro?: Giro }) => Promise<void>;

class CampoNumeroMancante extends Error {}
class CampiNumerazioneAssenti extends Error {}

/** Perché ClickUp non si è letto: solo codici. */
function causaLettura(e: unknown): string {
  if (e instanceof CampoNumeroMancante) return 'campo_nr_fattura_mancante';
  if (e instanceof CampiNumerazioneAssenti) return 'campi_numerazione_mancanti';
  if (e instanceof ErroreCodaClickUpPiena || (e as Error).cause instanceof ErroreCodaClickUpPiena) return 'coda_clickup_piena';
  if (clickUpNonDisponibile(e)) return 'clickup_non_disponibile';
  return e instanceof ErroreClickUp ? `clickup_http_${e.status}` : 'errore_di_lettura';
}

type Lettura = { campiNumero?: string; task: TaskCrm[]; trovate: FatturaInClickUp[] }[];

export function creaControlloFatture(deps: DepsControlloFatture): ControlloFatture {
  const { cu, ops, notif } = deps;
  const chiaveGiro = {};
  const leggi = async (): Promise<Lettura> => {
    try {
      const out: Lettura = [];
      for (const lista of listeUniche(cu.listId)) {
        const campiLista = await ops.campiLista(lista);
        // Id configurati che la lista non ha più: non si riserva, un campo sparito non vuol dire "nessun numero" (#192).
        if (campiNumerazioneAssenti(campiLista, cu.campi, lista === cu.listId.fattura ? ['fattura'] : []).length) throw new CampiNumerazioneAssenti();
        const c = scopriCampiFattura(campiLista, cu.campi);
        if (!c.numero.id && lista === cu.listId.fattura) throw new CampoNumeroMancante();
        const task = await ops.taskLista(lista);
        out.push({ campiNumero: c.numero.id, task, trovate: fattureInClickUp(task, cu, campiLista, c) });
      }
      return out;
    } catch (e) {
      notif.anomalia('fattura_controllo_clickup_fallito', { causa: causaLettura(e) });
      throw new ErroreCrm(502, 'ClickUp non si legge: fattura non emessa, nessun numero consumato.', { codice: 'clickup_non_disponibile' });
    }
  };
  return async (o = {}) => {
    let lettura = o.giro?.get(chiaveGiro) as Promise<Lettura> | undefined;
    if (!lettura) {
      lettura = leggi();
      o.giro?.set(chiaveGiro, lettura);
    }
    const trovate: FatturaInClickUp[] = [];
    let giaNellaTask = false;
    for (const l of await lettura) {
      trovate.push(...l.trovate);
      const t = o.taskProforma ? l.task.find((x) => x.id === o.taskProforma) : undefined;
      if (t && l.campiNumero && numeroScritto(String(t.campi[l.campiNumero] ?? ''))) giaNellaTask = true;
    }
    if (giaNellaTask) {
      notif.anomalia('fattura_gia_nella_task', { task: o.taskProforma! });
      throw new ErroreCrm(409, 'La task della proforma ha già un numero di fattura: non se ne assegna un secondo.', { codice: 'numero_gia_nella_task' });
    }
    await controllaContatore(deps, Number(oggiRoma(new Date()).slice(0, 4)), trovate);
  };
}

/**
 * Per gli eventi di pagamento: una ref già riservata resta idempotente; altrimenti il controllo, e se non passa un `Rifiuto`
 * (l'evento resta in coda e si ritenta, con l'avviso).
 */
export async function verificaPrimaDiRiservare(pool: pg.Pool, ref: string, controllo: ControlloFatture | undefined, dettagli: Record<string, string>, giro?: Giro): Promise<void> {
  if (!controllo || (await perRef(pool, ref))) return;
  try {
    await controllo({ giro });
  } catch (e) {
    if (e instanceof ErroreCrm) throw new Rifiuto('fattura_numero_non_verificato', { ...dettagli, causa: String(e.extra?.codice ?? 'errore') });
    throw e;
  }
}

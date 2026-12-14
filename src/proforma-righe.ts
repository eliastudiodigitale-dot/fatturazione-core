// Righe e totali della proforma (P2, #103, #105): replica fedele della logica dei nodi n8n "Code in JavaScript" e "Build HTML" (n8n/auto-proforma-servizio.json).
//   - riga del progetto con "Firmato per";
//   - sottotask di 2° livello solo se chiuse (stato di tipo closed, oppure done/complete/completed/closed), con l'importo del campo valorepf;
//   - sottotask di 3° livello (figli di quelle di 2°) solo con "Firmato per" > 0;
//   - totale = Firmato per - sconto + extra + spese, mai sotto zero (stessa formula del totale dell'elenco, `totaleProforma`).
// Differenza voluta rispetto a n8n (#105.4, fail closed): dove la regola richiede "Firmato per" o valorepf e il valore manca, n8n scriveva "—" o zero e la
// proforma partiva lo stesso; qui non si genera niente e si dice perché (codice, mai valori né nomi del cliente).
// Funzioni pure: ricevono task già lette da ClickUp, non scrivono né loggano niente.
import type { TaskCrm, TaskDettaglio } from './clickup.js';
import type { RigaProforma, TotaliProforma } from './proforma-html.js';
import { numeroDi, totaleProforma, type ChiaveCampoProgetto } from './proforme-da-approvare.js';

export type CodiceProblemaProforma =
  /** "Firmato per" del progetto vuoto o non positivo. */
  | 'firmato_per_mancante'
  /** La lista non ha il campo valorepf (o ce n'è più d'uno) ma ci sono sottotask chiuse. */
  | 'valorepf_campo_mancante'
  /** Una sottotask chiusa di 2° livello non ha valorepf. */
  | 'valorepf_mancante'
  /** Una sottotask arriva da ClickUp senza campi custom: non si sa se ha "Firmato per". */
  | 'campi_sottotask_non_letti'
  | 'troppe_sottotask';

export class ProblemaProforma extends Error {
  constructor(readonly codice: CodiceProblemaProforma) {
    super(codice);
    this.name = 'ProblemaProforma';
  }
}

/** Quante sottotask chiuse di 2° livello si leggono al massimo (una richiesta ciascuna): oltre, non si genera (fail closed). */
export const MAX_SOTTOTASK_LIVELLO2 = 30;

/** Come isDoneStatus di n8n. */
export function statoChiuso(t: Pick<TaskCrm, 'stato'>): boolean {
  if (t.stato.tipo.toLowerCase() === 'closed') return true;
  return ['done', 'complete', 'completed', 'closed'].includes(t.stato.nome.toLowerCase());
}

type Ids = Partial<Record<ChiaveCampoProgetto, string>>;
const grezzo = (t: TaskCrm, ids: Ids, k: ChiaveCampoProgetto): string | string[] | null | undefined => (ids[k] ? t.campi[ids[k]!] : undefined);
const vuoto = (v: string | string[] | null | undefined): boolean => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** Sottotask di 2° livello chiuse del progetto, nell'ordine in cui le dà ClickUp, senza le archiviate: sono quelle da rileggere una per una. */
export function sottotaskChiuse(progetto: TaskDettaglio): TaskCrm[] {
  return progetto.sottotask.filter((t) => t.parent === progetto.id && !t.archiviata && statoChiuso(t));
}

export interface Livello2 {
  /** La sottotask letta per intero (campi e descrizione propri). */
  task: TaskDettaglio;
  /** Figli diretti, uniti da due fonti: la task del progetto (se ClickUp porta tutti i livelli) e la lettura della sottotask stessa. */
  figli: TaskCrm[];
}

/** I figli diretti di una sottotask di 2° livello, senza doppioni e senza archiviati; quelli letti dalla sottotask stessa vincono (stessa id). */
export function figliDiretti(progetto: TaskDettaglio, sotto: TaskDettaglio): TaskCrm[] {
  const perId = new Map<string, TaskCrm>();
  for (const f of [...progetto.sottotask, ...sotto.sottotask]) if (f.parent === sotto.id && !f.archiviata) perId.set(f.id, f);
  return [...perId.values()];
}

export interface RisultatoRighe {
  righe: RigaProforma[];
  totali: TotaliProforma;
}

/**
 * Righe e totali. `ids` sono gli id dei campi della lista dei progetti (trovati per nome). Lancia ProblemaProforma se manca un dato che la regola richiede.
 * Il campo "Firmato per" è obbligatorio per la lista (src/proforme-da-approvare.ts): qui si controlla il VALORE.
 */
export function righeETotali(progetto: TaskDettaglio, livello2: Livello2[], ids: Ids): RisultatoRighe {
  const firmatoPer = numeroDi(grezzo(progetto, ids, 'firmatoPer'));
  if (vuoto(grezzo(progetto, ids, 'firmatoPer')) || !(firmatoPer > 0)) throw new ProblemaProforma('firmato_per_mancante');
  if (livello2.length > MAX_SOTTOTASK_LIVELLO2) throw new ProblemaProforma('troppe_sottotask');
  if (livello2.length > 0 && !ids.valorepf) throw new ProblemaProforma('valorepf_campo_mancante');

  const righe: RigaProforma[] = [{ tipo: 'progetto', titolo: progetto.nome.trim() || 'Servizio', descrizione: progetto.descrizione.trim(), importo: firmatoPer }];
  for (const l of livello2) {
    const v = grezzo(l.task, ids, 'valorepf');
    if (vuoto(v)) throw new ProblemaProforma('valorepf_mancante');
    righe.push({ tipo: 'sottotask', titolo: l.task.nome.trim() || 'Prestazione', descrizione: l.task.descrizione.trim(), importo: numeroDi(v) });
    for (const f of l.figli) {
      // Una task che ClickUp manda senza nessun campo custom non permette di sapere se "Firmato per" c'è: nel dubbio non si procede.
      if (Object.keys(f.campi).length === 0) throw new ProblemaProforma('campi_sottotask_non_letti');
      const firmato = numeroDi(grezzo(f, ids, 'firmatoPer'));
      if (firmato > 0) righe.push({ tipo: 'subsottotask', titolo: f.nome.trim() || 'Prestazione', descrizione: (f.descrizione ?? '').trim(), importo: firmato });
    }
  }

  const sconto = numeroDi(grezzo(progetto, ids, 'sconto'));
  const extra = numeroDi(grezzo(progetto, ids, 'extra'));
  const spese = numeroDi(grezzo(progetto, ids, 'spese'));
  return {
    righe,
    totali: { preventivo: numeroDi(grezzo(progetto, ids, 'preventivo')), firmatoPer, extra, spese, sconto, totale: totaleProforma(firmatoPer, sconto, extra, spese) },
  };
}

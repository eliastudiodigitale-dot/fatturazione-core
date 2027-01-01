// Righe e totali della proforma (P2, #103, #105, #193). La struttura del documento è quella del nodo n8n "Build HTML" (n8n/auto-proforma-servizio.json).
//   - riga del progetto (intestazione) con il suo "Firmato per";
//   - sottotask e sotto-sottotask solo nello stato chiamato "done" (il nome, non il tipo: anche "mandata pf" o "da fatturare" sono di tipo done) e con
//     "Firmato per" > 0; l'importo è quello. La regola vale riga per riga: una sotto-sottotask valida compare anche se la sottotask sopra non lo è;
//   - totale = campo di calcolo "valorepf" del progetto, letto da ClickUp: non si ricalcola.
// Fail closed (#105.4): senza "Firmato per" del progetto, senza "valorepf" o senza un campo che il documento stampa non si genera niente e si dice perché
// (codice, mai valori né nomi del cliente).
// Funzioni pure: ricevono task già lette da ClickUp, non scrivono né loggano niente.
import type { TaskCrm, TaskDettaglio } from './clickup.js';
import type { RigaProforma, TotaliProforma } from './proforma-html.js';
import { importoDi, normNome, numeroStretto, type ChiaveCampoProgetto } from './proforme-da-approvare.js';

export type CodiceProblemaProforma =
  /** "Firmato per" del progetto vuoto o non positivo. */
  | 'firmato_per_mancante'
  /** La lista non ha il campo valorepf (o ce n'è più d'uno). */
  | 'valorepf_campo_mancante'
  /** "valorepf" del progetto vuoto, non numerico o non positivo. */
  | 'valorepf_mancante'
  /** Preventivo, sconto, extra o spese: campo assente dalla lista o valore non numerico. */
  | 'totali_non_leggibili'
  /** Una sottotask "done" arriva da ClickUp senza campi custom: non si sa se ha "Firmato per". */
  | 'campi_sottotask_non_letti'
  | 'troppe_sottotask';

export class ProblemaProforma extends Error {
  constructor(readonly codice: CodiceProblemaProforma) {
    super(codice);
    this.name = 'ProblemaProforma';
  }
}

/** Quante sottotask di 2° livello si leggono al massimo (una richiesta ciascuna, quota al minuto condivisa): oltre, non si genera (fail closed). */
export const MAX_SOTTOTASK_LIVELLO2 = 30;

/** Lo stato si chiama "done" (senza badare a maiuscole e spazi): il tipo non conta, "complete" o "archiviato" non valgono. */
export const eDone = (t: Pick<TaskCrm, 'stato'>): boolean => normNome(t.stato.nome) === 'done';

type Ids = Partial<Record<ChiaveCampoProgetto, string>>;
const grezzo = (t: TaskCrm, ids: Ids, k: ChiaveCampoProgetto): string | string[] | null | undefined => (ids[k] ? t.campi[ids[k]!] : undefined);

/**
 * Preventivo, sconto, extra, spese. Il documento stampa sempre il Preventivo: senza il campo si blocca. Extra, spese e sconto si stampano solo se diversi da
 * zero: un campo che nella lista non c'è vale zero. Campo doppio, o testo non numerico: si blocca.
 */
function voceTotali(progetto: TaskDettaglio, ids: Ids, doppi: ChiaveCampoProgetto[], k: ChiaveCampoProgetto): number {
  if (!ids[k]) {
    if (k === 'preventivo' || doppi.includes(k)) throw new ProblemaProforma('totali_non_leggibili');
    return 0;
  }
  const v = grezzo(progetto, ids, k);
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return 0;
  const n = numeroStretto(v);
  if (n === null) throw new ProblemaProforma('totali_non_leggibili');
  return n;
}

/** Totali dai soli campi del progetto: si controllano prima di leggere le sottotask, per non spendere richieste su un progetto che non può partire. */
export function totaliProgetto(progetto: TaskDettaglio, ids: Ids, doppi: ChiaveCampoProgetto[] = []): TotaliProforma {
  const firmatoPer = importoDi(grezzo(progetto, ids, 'firmatoPer'));
  if (firmatoPer === null) throw new ProblemaProforma('firmato_per_mancante');
  if (!ids.valorepf) throw new ProblemaProforma('valorepf_campo_mancante');
  const totale = importoDi(grezzo(progetto, ids, 'valorepf'));
  if (totale === null) throw new ProblemaProforma('valorepf_mancante');
  return {
    preventivo: voceTotali(progetto, ids, doppi, 'preventivo'),
    firmatoPer,
    extra: voceTotali(progetto, ids, doppi, 'extra'),
    spese: voceTotali(progetto, ids, doppi, 'spese'),
    sconto: voceTotali(progetto, ids, doppi, 'sconto'),
    totale,
  };
}

/** Sottotask di 2° livello del progetto, nell'ordine di ClickUp, senza le archiviate: si rileggono tutte, anche non "done", per trovare i loro figli. */
export function sottotaskSecondoLivello(progetto: TaskDettaglio): TaskCrm[] {
  return progetto.sottotask.filter((t) => t.parent === progetto.id && !t.archiviata);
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
  /** La somma delle righe delle sottotask non è il "Firmato per" del progetto: solo un avviso nel portale, mai nel documento e mai un blocco. */
  sommaNonCoincide: boolean;
}

/**
 * Righe e totali. `ids` sono gli id dei campi della lista dei progetti (trovati per nome). Lancia ProblemaProforma se manca un dato che la regola richiede.
 * Oltre il terzo livello non si guarda.
 */
export function righeETotali(progetto: TaskDettaglio, livello2: Livello2[], ids: Ids, doppi: ChiaveCampoProgetto[] = []): RisultatoRighe {
  const totali = totaliProgetto(progetto, ids, doppi);
  if (livello2.length > MAX_SOTTOTASK_LIVELLO2) throw new ProblemaProforma('troppe_sottotask');

  const righe: RigaProforma[] = [{ tipo: 'progetto', titolo: progetto.nome.trim() || 'Servizio', descrizione: progetto.descrizione.trim(), importo: totali.firmatoPer }];
  let somma = 0;
  const aggiungi = (t: TaskCrm, tipo: 'sottotask' | 'subsottotask', descrizione: string) => {
    if (!eDone(t)) return;
    // Una task che ClickUp manda senza nessun campo custom non permette di sapere se "Firmato per" c'è: nel dubbio non si procede.
    if (Object.keys(t.campi).length === 0) throw new ProblemaProforma('campi_sottotask_non_letti');
    const importo = importoDi(grezzo(t, ids, 'firmatoPer'));
    if (importo === null) return;
    somma += Math.round(importo * 100);
    righe.push({ tipo, titolo: t.nome.trim() || 'Prestazione', descrizione, importo });
  };
  for (const l of livello2) {
    aggiungi(l.task, 'sottotask', l.task.descrizione.trim());
    for (const f of l.figli) aggiungi(f, 'subsottotask', (f.descrizione ?? '').trim());
  }
  return { righe, totali, sommaNonCoincide: righe.length > 1 && somma !== Math.round(totali.firmatoPer * 100) };
}

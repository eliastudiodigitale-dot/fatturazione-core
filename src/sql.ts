// Piccoli attrezzi per costruire query con filtri senza concatenare mai valori nel testo SQL.

/** Condizioni WHERE con parametri posizionali: ogni `?` nel frammento diventa il parametro appena aggiunto ($N). */
export class Condizioni {
  readonly params: unknown[] = [];
  private parti: string[] = [];

  aggiungi(frammento: string, valore: unknown): this {
    this.params.push(valore);
    this.parti.push(frammento.replaceAll('?', `$${this.params.length}`));
    return this;
  }
  /** Condizione fissa, senza parametri. */
  fissa(frammento: string): this {
    this.parti.push(frammento);
    return this;
  }
  /** Aggiunge un parametro fuori dal WHERE (LIMIT, OFFSET...) e restituisce il suo segnaposto. */
  parametro(valore: unknown): string {
    this.params.push(valore);
    return `$${this.params.length}`;
  }
  get where(): string {
    return this.parti.length ? `WHERE ${this.parti.join(' AND ')}` : '';
  }
}

/** Cosa può vedere chi chiede: elenco di attività (null = tutte) e se vede gli importi. */
export interface Ambito {
  business: string[] | null;
  soldi: boolean;
  /** sub dell'utente (per conAmbito e l'audit); assente per le chiamate di servizio (n8n). */
  utente?: string;
}
export const AMBITO_TOTALE: Ambito = { business: null, soldi: true };

/** Attività effettive: l'intersezione tra quelle consentite e quelle chieste. Un elenco vuoto non vede nulla. */
export function businessEffettivi(a: Ambito, richiesti?: string[]): string[] | null {
  const chiesti = richiesti?.filter(Boolean);
  if (!chiesti?.length) return a.business;
  if (a.business === null) return chiesti;
  return chiesti.filter((b) => a.business!.includes(b));
}

/** Testo da cercare con ILIKE: % e _ vanno trattati come caratteri normali. */
export function perIlike(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function limiteOffset(limite: number | undefined, offset: number | undefined, max = 200): { limite: number; offset: number } {
  const l = Number.isInteger(limite) && limite! > 0 ? Math.min(limite!, max) : 50;
  const o = Number.isInteger(offset) && offset! > 0 ? Math.min(offset!, 1_000_000) : 0;
  return { limite: l, offset: o };
}

/** ATTENZIONE: normalizzaPiva e normalizzaEmail alimentano gli indici di ricerca di src/cifratura.ts: non cambiarle senza rigenerare gli indici. */
/** Partita IVA come si confronta: maiuscola, senza spazi e senza prefisso IT. */
export function normalizzaPiva(s: string | null | undefined): string | null {
  const v = (s ?? '').replace(/\s+/g, '').toUpperCase().replace(/^IT(?=\d{11}$)/, '');
  return v === '' ? null : v;
}
export function normalizzaEmail(s: string | null | undefined): string | null {
  const v = (s ?? '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
}

/**
 * Fattura nata da una proforma (#31, #83), senza riferimenti nel DB (#74): o è la fattura della conversione dal portale (ref `dashboard|conv:<id proforma>|fattura`,
 * vedi refConversione in documenti.ts) o ha la stessa task ClickUp della proforma (proforma e fattura sono la stessa task). Una fattura annullata non conta.
 * `p` è l'alias della proforma, `f` quello della fattura.
 */
export function fatturaDiProforma(p: string, f: string): string {
  return `(${f}.tipo = 'fattura' AND ${f}.stato <> 'annullato' AND (${f}.ref = 'dashboard|conv:' || ${p}.id::text || '|fattura' OR (${p}.clickup_task_id IS NOT NULL AND ${f}.clickup_task_id = ${p}.clickup_task_id)))`;
}
/** Importo di un documento (alias d): colonna `totale` (migrazione 007), somma delle righe calcolata dal servizio all'emissione, prima del bollo. */
export const TOT_DOC = `d.totale`;
/**
 * Importo con il segno del tipo (alias d): il totale di una nota di credito è sempre positivo (#124) e qui si sottrae. Solo per il fatturato (fatture meno note,
 * KPI e cruscotto) e per la somma di una selezione mista di documenti.
 */
export const TOT_FIRMATO = `(CASE WHEN d.tipo = 'nota_credito' THEN -d.totale ELSE d.totale END)`;
/** Documenti che contano nel fatturato (alias d): fatture e note di credito non annullate. Le proforme non sono fatturato. */
export const IN_FATTURATO = `(d.tipo IN ('fattura', 'nota_credito') AND d.stato <> 'annullato')`;
/**
 * La nota di credito di una fattura (alias d), come {ref, numero, anno, stato}, altrimenti null. Il legame non è nel DB (#74): è il ref della nota, che dipende solo
 * dall'id della fattura (refNotaCredito in documenti.ts), quindi non c'è mai più di una nota per fattura.
 */
export const NOTA_DI_FATTURA = `(SELECT jsonb_build_object('ref', n.ref, 'numero', n.numero, 'anno', n.anno, 'stato', n.stato) FROM documenti n
   WHERE d.tipo = 'fattura' AND n.ref = 'dashboard|nc:' || d.id::text || '|nota_credito')`;
/** Fattura con la sua nota di credito (alias d): non è più da incassare, anche se non è stata pagata. */
export const CON_NOTA = `EXISTS (SELECT 1 FROM documenti n WHERE n.ref = 'dashboard|nc:' || d.id::text || '|nota_credito')`;

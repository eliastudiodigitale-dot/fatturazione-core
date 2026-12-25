// I cinque stati mostrati in Fatturazione (#197): l'unico punto in cui si decidono, usato da elenco, filtro, dettaglio e CSV.
// Solo lettura e presentazione: i valori nel DB non cambiano. I significati degli stati di ClickUp sono quelli di src/storico-clickup.ts.
import type { Allineamento } from './allineamento-clickup.js';
import type { Stato } from './stati.js';
import type { SignificatoStato } from './storico-clickup.js';

export const GRUPPI = ['bozza', 'da_pagare', 'pagato', 'completo', 'annullato'] as const;
export type Gruppo = (typeof GRUPPI)[number];
export const ETICHETTE: Record<Gruppo, string> = { bozza: 'Bozza', da_pagare: 'Da pagare', pagato: 'Pagato', completo: 'Completo', annullato: 'Annullato' };

export interface DatiStato {
  stato: Stato;
  /** Il documento ha una task e ClickUp è in uso. */
  conTask: boolean;
  /** Significato dello stato letto in ClickUp; null se non letto o non riconosciuto. */
  significato: SignificatoStato | null;
  /** data_pagamento presente nel DB. */
  pagato: boolean;
}

/** Vale la prima regola che si applica. null = "Non verificato": non si indovina. */
export function gruppoStato({ stato, conTask, significato, pagato }: DatiStato): Gruppo | null {
  if (stato === 'annullato' || significato === 'annullata') return 'annullato';
  if (stato === 'riservato') return 'bozza';
  if (significato === 'completata') return 'completo';
  // Senza task una fattura già inviata o consegnata è conclusa, anche se ha la data di pagamento.
  if (!conTask && (stato === 'inviato_sdi' || stato === 'consegnato')) return 'completo';
  if (pagato || significato === 'pagata') return 'pagato';
  if (significato === 'aperta') return 'da_pagare';
  // Con la task resta solo la proforma approvata o la fattura non incassata che in ClickUp è ancora in bozza / "da creare pf".
  if (conTask) return stato === 'creato' && significato === 'bozza' ? 'da_pagare' : null;
  return 'da_pagare';
}

/** Gruppo di una riga di `documenti`, con lo stato di ClickUp tenuto in RAM. */
export function gruppoDocumento(d: { stato: unknown; clickup_task_id: unknown; data_pagamento?: unknown }, al?: Pick<Allineamento, 'significato'>): Gruppo | null {
  const task = al ? (d.clickup_task_id as string | null) : null;
  return gruppoStato({ stato: d.stato as Stato, conTask: Boolean(task), significato: al && task ? al.significato(task) : null, pagato: Boolean(d.data_pagamento) });
}

// Tempi di anteprima e Approva (evento `proforma_tempi` nel log): millisecondi per fase e conteggi, mai nomi, importi o id. Il contenitore segue la
// richiesta con AsyncLocalStorage, così il client ClickUp conta le sue chiamate senza parametri in più.
import { AsyncLocalStorage } from 'node:async_hooks';

export interface Tempi {
  inizio: number;
  fase: string;
  faseDal: number;
  fasi: Record<string, number>;
  /** Richieste a ClickUp (un ritentativo non conta di più). */
  richieste: number;
  /** Somma delle attese in coda e dei tempi di ClickUp di tutte le richieste: quelle in parallelo si sovrappongono. */
  attesaMs: number;
  clickupMs: number;
  gotenbergMs: number;
  brevoMs: number;
}

const contesto = new AsyncLocalStorage<Tempi>();

export function nuoviTempi(fase: string): Tempi {
  const ora = performance.now();
  return { inizio: ora, fase, faseDal: ora, fasi: {}, richieste: 0, attesaMs: 0, clickupMs: 0, gotenbergMs: 0, brevoMs: 0 };
}
export const conTempi = <T>(t: Tempi, f: () => Promise<T>): Promise<T> => contesto.run(t, f);
export const tempiCorrenti = (): Tempi | undefined => contesto.getStore();

/** Chiude la fase in corso e ne comincia un'altra (fuori da una richiesta cronometrata non fa nulla). */
export function segnaFase(fase: string, t: Tempi | undefined = contesto.getStore()): void {
  if (!t) return;
  const ora = performance.now();
  t.fasi[t.fase] = (t.fasi[t.fase] ?? 0) + Math.round(ora - t.faseDal);
  t.fase = fase;
  t.faseDal = ora;
}

export async function cronometra<T>(voce: 'gotenbergMs' | 'brevoMs', f: () => Promise<T>): Promise<T> {
  const t = contesto.getStore();
  const dal = performance.now();
  try {
    return await f();
  } finally {
    if (t) t[voce] += performance.now() - dal;
  }
}

/** La riga per il log. */
export function riepilogoTempi(t: Tempi) {
  segnaFase('fine', t);
  const ms = Math.round;
  return { ms: ms(performance.now() - t.inizio), fasi: t.fasi, richieste: t.richieste, attesa_ms: ms(t.attesaMs), clickup_ms: ms(t.clickupMs), gotenberg_ms: ms(t.gotenbergMs), brevo_ms: ms(t.brevoMs) };
}

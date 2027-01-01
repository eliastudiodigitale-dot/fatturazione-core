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
  /** Parte delle attese dovuta alla finestra dei 60 s piena (#29) e a un 429 di ClickUp; `n429` = i 429 ricevuti dalle richieste dell'operazione. */
  finestraMs: number;
  attesa429Ms: number;
  n429: number;
  /** Richieste già nella finestra quando l'operazione ha chiesto la prima (di cui di background). */
  inFinestra?: number;
  inFinestraFondo?: number;
  /** Le stesse attese per fase (solo le fasi che ne hanno avute). */
  attese: Record<string, Attese>;
  clickupMs: number;
  gotenbergMs: number;
  brevoMs: number;
}

export interface Attese {
  finestraMs: number;
  attesa429Ms: number;
  n429: number;
}

const contesto = new AsyncLocalStorage<Tempi>();

export function nuoviTempi(fase: string): Tempi {
  const ora = performance.now();
  return { inizio: ora, fase, faseDal: ora, fasi: {}, richieste: 0, attesaMs: 0, finestraMs: 0, attesa429Ms: 0, n429: 0, attese: {}, clickupMs: 0, gotenbergMs: 0, brevoMs: 0 };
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

export function sommaAttesa(t: Tempi, fase: string, x: Partial<Attese>): void {
  const { finestraMs = 0, attesa429Ms = 0, n429 = 0 } = x;
  if (!finestraMs && !attesa429Ms && !n429) return;
  const f = (t.attese[fase] ??= { finestraMs: 0, attesa429Ms: 0, n429: 0 });
  for (const v of [t, f]) {
    v.finestraMs += finestraMs;
    v.attesa429Ms += attesa429Ms;
    v.n429 += n429;
  }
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
  return { ms: ms(performance.now() - t.inizio), fasi: t.fasi, richieste: t.richieste, attesa_ms: ms(t.attesaMs), finestra_ms: ms(t.finestraMs), attesa_429_ms: ms(t.attesa429Ms), n_429: t.n429, in_finestra: t.inFinestra ?? 0, in_finestra_fondo: t.inFinestraFondo ?? 0, attese_fasi: Object.fromEntries(Object.entries(t.attese).map(([k, v]) => [k, { finestra_ms: ms(v.finestraMs), attesa_429_ms: ms(v.attesa429Ms), n_429: v.n429 }])), clickup_ms: ms(t.clickupMs), gotenberg_ms: ms(t.gotenbergMs), brevo_ms: ms(t.brevoMs) };
}

// Avanzamento reale di anteprima e approvazione (#219): solo in RAM, per id del progetto. Fase, ora di inizio, numero assegnato ed esito a codice:
// nessun dato del cliente. Le fasi le scrive il codice quando il passo comincia davvero. 10 minuti, al massimo 100 voci.
export type FaseProforma = 'letture' | 'numero' | 'pdf' | 'task' | 'collegamenti' | 'email' | 'fine';
export type TipoAvanzamento = 'anteprima' | 'approva';
export interface Avanzamento {
  tipo: TipoAvanzamento;
  fase: FaseProforma;
  /** ms dall'epoca. */
  dal: number;
  numero?: string;
  /** Solo con `fase: 'fine'`. */
  esito?: { ok: boolean; numero?: string; email?: string; codice?: string };
}

export const DURATA_AVANZAMENTO_MS = 10 * 60_000;
export const MAX_AVANZAMENTI = 100;

export function creaAvanzamento(ora: () => number = Date.now) {
  const voci = new Map<string, Avanzamento>();
  const pulisci = () => {
    for (const [k, v] of voci) if (ora() - v.dal >= DURATA_AVANZAMENTO_MS) voci.delete(k);
  };
  const metti = (id: string, v: Avanzamento) => {
    pulisci();
    voci.delete(id);
    while (voci.size >= MAX_AVANZAMENTI) voci.delete(voci.keys().next().value!);
    voci.set(id, v);
  };
  return {
    passo(id: string, tipo: TipoAvanzamento, fase: FaseProforma, numero?: string): void {
      const prima = voci.get(id);
      const stesso = prima && prima.fase !== 'fine' && prima.tipo === tipo ? prima : undefined;
      metti(id, { tipo, fase, dal: stesso?.dal ?? ora(), ...((numero ?? stesso?.numero) ? { numero: numero ?? stesso?.numero } : {}) });
    },
    fine(id: string, tipo: TipoAvanzamento, esito: NonNullable<Avanzamento['esito']>): void {
      const prima = voci.get(id);
      metti(id, { tipo, fase: 'fine', dal: prima?.tipo === tipo ? prima.dal : ora(), ...(esito.numero ? { numero: esito.numero } : {}), esito });
    },
    /** All'inizio di una richiesta nuova: l'esito di quella prima non deve sembrare il suo. Un lavoro in corso resta. */
    azzera(id: string): void {
      if (voci.get(id)?.fase === 'fine') voci.delete(id);
    },
    leggi(id: string): Avanzamento | undefined {
      pulisci();
      return voci.get(id);
    },
  };
}
export type RegistroAvanzamento = ReturnType<typeof creaAvanzamento>;

// Ciclo di vita del processo: lavori periodici tracciati, arresto ordinato (SIGTERM, SIGINT, riavvio per le variabili, #91).
// Nessun process.exit qui dentro: l'uscita arriva da fuori (`uscita`), così i test non fermano mai il processo di prova.
import type { FastifyBaseLogger } from 'fastify';

type Log = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;

/** Promesse dei lavori in corso (worker, riconciliazione, ripresa eventi): all'arresto si aspettano, con un tetto. */
export class LavoriInVolo {
  private readonly voci = new Set<Promise<void>>();

  /** Traccia una promessa (anche se fallisce: l'esito non interessa qui). */
  traccia(p: Promise<unknown>): void {
    const t: Promise<void> = p.then(
      () => undefined,
      () => undefined,
    );
    this.voci.add(t);
    void t.then(() => this.voci.delete(t));
  }

  get conta(): number {
    return this.voci.size;
  }

  /** Aspetta che finiscano tutti, al massimo `tettoMs`. true = tutti finiti. */
  async attendi(tettoMs: number): Promise<boolean> {
    if (this.voci.size === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const scaduto = new Promise<false>((ok) => {
      timer = setTimeout(() => ok(false), tettoMs);
    });
    try {
      return await Promise.race([Promise.all([...this.voci]).then(() => true as const), scaduto]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Lavori periodici: un giro alla volta per lavoro, ogni giro tracciato. `ferma()` toglie i timer (arresto). */
export function creaPianificatore(log: Pick<FastifyBaseLogger, 'error'>, lavori: LavoriInVolo) {
  const timer: NodeJS.Timeout[] = [];
  return {
    ogni(sec: number, nome: string, fn: () => Promise<unknown>): void {
      let inCorso = false;
      timer.push(
        setInterval(() => {
          if (inCorso) return;
          inCorso = true;
          lavori.traccia(
            fn()
              .catch((e: Error) => log.error({ err: e.message }, `${nome} fallito`))
              .finally(() => (inCorso = false)),
          );
        }, sec * 1000),
      );
    },
    ferma(): void {
      for (const t of timer) clearInterval(t);
      timer.length = 0;
    },
  };
}

export interface DepsArresto {
  log: Log;
  /** Toglie i timer dei lavori periodici. */
  ferma: () => void;
  /** Chiude il server HTTP (aspetta le richieste in corso). */
  chiudiApp: () => Promise<unknown>;
  /** Chiude il pool del DB: si chiama solo dopo la fine dei lavori. */
  chiudiPool: () => Promise<unknown>;
  lavori: LavoriInVolo;
  /** Esce dal processo (in produzione process.exit). */
  uscita: (codice: number) => void;
  /** Attesa massima dei lavori periodici in corso (default 15 s). */
  attesaLavoriMs?: number;
  /** Tetto complessivo: scaduto, si esce comunque (default 25 s, sotto il terminationGracePeriodSeconds di 30 s di k8s/app.yaml). */
  tettoTotaleMs?: number;
}

/**
 * Arresto ordinato e senza rientri: una seconda chiamata (SIGTERM e riavvio insieme) aspetta la prima. Ordine: timer fermati, server chiuso
 * (richieste in corso finite) e lavori aspettati insieme, poi il pool, poi l'uscita. Un timeout complessivo di sicurezza chiude comunque.
 */
export function creaArresto(d: DepsArresto): (segnale: string) => Promise<void> {
  let inCorso: Promise<void> | undefined;
  const attesaLavori = d.attesaLavoriMs ?? 15_000;
  const tetto = d.tettoTotaleMs ?? 25_000;
  return (segnale) => {
    if (inCorso) {
      d.log.info({ segnale }, 'arresto già in corso');
      return inCorso;
    }
    d.log.info({ segnale }, 'arresto');
    inCorso = (async () => {
      let forzato = false;
      const guardia = setTimeout(() => {
        forzato = true;
        d.log.error({ segnale }, 'arresto oltre il tempo massimo: uscita forzata');
        d.uscita(1);
      }, tetto);
      try {
        d.ferma();
        const [, finiti] = await Promise.all([d.chiudiApp().catch(() => undefined), d.lavori.attendi(attesaLavori)]);
        if (!finiti) d.log.warn({ lavori: d.lavori.conta }, 'arresto: lavori ancora in corso dopo il tempo di attesa');
        await d.chiudiPool().catch(() => undefined);
      } finally {
        clearTimeout(guardia);
      }
      if (!forzato) d.uscita(0);
    })();
    return inCorso;
  };
}

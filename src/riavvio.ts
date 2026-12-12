// Riavvio del servizio dopo il salvataggio delle Variabili (#91): il servizio chiude il proprio processo e Kubernetes lo rialza. Il servizio non ha
// permessi sul cluster (#54.1). Regole: raffica di salvataggi = un solo riavvio (attesa di 3 s dall'ultima richiesta); mai prima di 60 s dall'avvio
// (niente cicli di riavvii); prima di uscire si aspettano i lavori e le emissioni in corso, al massimo 60 s; poi arresto ordinato (creaArresto).
// Nei log e nell'audit solo i NOMI delle chiavi, mai i valori. Nessun avviso su Telegram per il riavvio.
import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { scriviAudit } from './audit.js';

type Log = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;

export interface StatoServizio {
  /** Identificativo di QUESTO processo: cambia a ogni avvio, così l'interfaccia riconosce il processo nuovo. */
  avvio_id: string;
  avviato_il: string;
  /** true = un riavvio è stato richiesto e non è ancora partito. */
  riavvio_in_attesa: boolean;
}

/** Ciò che serve alle rotte: chiedere il riavvio e sapere in che stato è il processo. */
export interface Riavvio {
  /** Registra la richiesta (audit) e pianifica l'uscita. Non lancia mai: un errore dell'audit va nel log. */
  richiedi(chiave: string): Promise<void>;
  stato(): StatoServizio;
}

export interface OpzioniRiavvio {
  log: Log;
  /** Arresto ordinato del processo (chiudi() in index.ts, che alla fine esce con codice 0). */
  esci: (motivo: string) => Promise<void>;
  /** Lavori ed emissioni ancora in corso: 0 = si può uscire. */
  inVolo: () => number;
  /** Scrive la riga di audit `servizio.riavvio_richiesto` (oggetto = chiave). Assente = nessun audit. */
  audit?: (chiave: string) => Promise<void>;
  /** Attesa dall'ultima richiesta prima di muoversi (default 3 s). */
  debounceMs?: number;
  /** Tempo minimo di vita del processo prima del riavvio (default 60 s). */
  vitaMinimaMs?: number;
  /** Attesa massima dei lavori in corso (default 60 s). */
  attesaMaxMs?: number;
  /** Ogni quanto si ricontrollano i lavori in corso (default 500 ms). */
  sondaggioMs?: number;
  /** Orologio (default Date.now) e istante di avvio del processo (default: ora della creazione). */
  ora?: () => number;
  avviatoIl?: number;
}

export function creaRiavvio(o: OpzioniRiavvio): Riavvio {
  const ora = o.ora ?? Date.now;
  const avviato = o.avviatoIl ?? ora();
  const debounce = o.debounceMs ?? 3000;
  const vitaMinima = o.vitaMinimaMs ?? 60_000;
  const attesaMax = o.attesaMaxMs ?? 60_000;
  const sondaggio = o.sondaggioMs ?? 500;
  const avvioId = randomUUID();
  const chiavi = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let fase: 'attesa' | 'lavori' | 'uscita' = 'attesa';
  let richiesto = false;

  function uscita() {
    fase = 'uscita';
    o.log.info({ evento: 'riavvio_per_variabili', chiavi: [...chiavi].sort() }, 'riavvio per le variabili modificate');
    void o.esci('riavvio').catch((e: Error) => o.log.error({ err: e.message }, 'riavvio fallito'));
  }

  /** Aspetta i lavori in corso, al massimo `attesaMax`: poi esce comunque (i dati in transito persi si rifanno, #78). */
  function aspettaLavori() {
    fase = 'lavori';
    const inizio = ora();
    const giro = () => {
      const n = o.inVolo();
      if (n === 0) return uscita();
      if (ora() - inizio >= attesaMax) {
        o.log.warn({ evento: 'riavvio_con_lavori_in_corso', lavori: n }, 'riavvio con lavori ancora in corso dopo il tempo di attesa');
        return uscita();
      }
      timer = setTimeout(giro, sondaggio);
    };
    giro();
  }

  /** (Ri)arma l'attesa: 3 s dall'ultima richiesta, e comunque non prima di 60 s di vita del processo. */
  function pianifica() {
    if (timer) clearTimeout(timer);
    const adesso = ora();
    const quando = Math.max(adesso + debounce, avviato + vitaMinima);
    timer = setTimeout(aspettaLavori, Math.max(0, quando - adesso));
  }

  return {
    async richiedi(chiave) {
      chiavi.add(chiave);
      if (fase === 'attesa') {
        richiesto = true;
        pianifica();
      } // nelle altre fasi il riavvio è già partito: la chiave si aggiunge solo all'elenco del log
      if (o.audit) {
        try {
          await o.audit(chiave);
        } catch (e) {
          o.log.error({ err: (e as Error).message }, 'audit del riavvio non scritto');
        }
      }
    },
    stato: () => ({ avvio_id: avvioId, avviato_il: new Date(avviato).toISOString(), riavvio_in_attesa: richiesto }),
  };
}

/** Audit del riavvio: azione `servizio.riavvio_richiesto`, oggetto = chiave, nessun valore (src/audit.ts rifiuta le chiavi dei dettagli sensibili). */
export function auditRiavvio(pool: pg.Pool): (chiave: string) => Promise<void> {
  return async (chiave) => {
    await scriviAudit(pool, { chi: 'servizio:variabili', azione: 'servizio.riavvio_richiesto', oggetto: chiave, dettagli: { motivo: 'variabile_modificata' } });
  };
}

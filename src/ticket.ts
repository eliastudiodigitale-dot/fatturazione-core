// Ticket: vocabolario e calcolo delle scadenze SLA (#46, #48). I ticket NON sono nel DB (#59, #74): il ticketing sarà costruito in ClickUp (#72, S3).
// Qui restano solo le costanti e le funzioni pure, riusate dal futuro modulo ClickUp e dalle impostazioni SLA.
import type { SlaConfig } from './config.js';

export const PRIORITA = ['urgente', 'alta', 'normale', 'bassa'] as const;
export const STATI_TICKET = ['aperto', 'in_lavorazione', 'in_attesa_cliente', 'risolto', 'chiuso'] as const;
export type Priorita = (typeof PRIORITA)[number];
export type StatoTicket = (typeof STATI_TICKET)[number];
export const STATI_CHIUSI: StatoTicket[] = ['risolto', 'chiuso'];

/** La priorità scala i tempi dell'SLA: un urgente ha un quarto del tempo, un ticket a bassa priorità il doppio. */
const MOLTIPLICATORE: Record<Priorita, number> = { urgente: 0.25, alta: 0.5, normale: 1, bassa: 2 };

/** Valore di `ticket.piano_sla` quando il cliente non ha un piano a pagamento: nessuno SLA, best effort (#46). */
export const PIANO_NESSUNO = 'nessuno';

/**
 * Scadenze SLA in ore di calendario (non lavorative), dall'apertura del ticket (#46). Le regole sono quelle dell'attività (DB, modificabili dal portale):
 * - piano a pagamento dell'attività (es. 48h, 3g, 5g, 7g): termini fissi del piano, la priorità non li cambia;
 * - piano "nessuno": nessuna scadenza (best effort);
 * - nessun piano indicato: piano predefinito dell'attività se c'è, altrimenti SLA standard dell'attività (o quello di partenza) scalato dalla priorità.
 * `piano` restituito: il valore da salvare in ticket.piano_sla (null = SLA standard).
 */
export function scadenze(
  sla: SlaConfig,
  business: string,
  priorita: Priorita,
  apertoIl: Date,
  piano?: string | null,
): { primaRisposta: Date | null; risoluzione: Date | null; piano: string | null } {
  const b = sla.business[business];
  const scelto = piano ?? b?.pianoPredefinito ?? null;
  if (scelto === PIANO_NESSUNO) return { primaRisposta: null, risoluzione: null, piano: PIANO_NESSUNO };
  const quando = (h: number, m: number) => new Date(apertoIl.getTime() + Math.round(h * m * 3600_000));
  if (scelto) {
    const p = b?.piani[scelto];
    // Un piano esplicito che l'attività non ha è un errore; uno solo "ereditato" e poi tolto dalle impostazioni ricade sullo standard.
    if (!p && piano) throw new ErroreTicket(400, `piano SLA sconosciuto per ${business}: ${scelto}`);
    if (p) return { primaRisposta: quando(p.primaRispostaOre, 1), risoluzione: quando(p.risoluzioneOre, 1), piano: scelto };
  }
  const base = b?.standard ?? sla.predefinito;
  const m = MOLTIPLICATORE[priorita];
  return { primaRisposta: quando(base.primaRispostaOre, m), risoluzione: quando(base.risoluzioneOre, m), piano: null };
}

/** Piani ammessi per un'attività (compreso "nessuno"), per i menu e per validare le richieste. */
export const pianiAmmessi = (sla: SlaConfig, business: string): string[] => [PIANO_NESSUNO, ...Object.keys(sla.business[business]?.piani ?? {})];

export class ErroreTicket extends Error {
  constructor(
    readonly codice: 400 | 404 | 409 | 502,
    msg: string,
  ) {
    super(msg);
  }
}

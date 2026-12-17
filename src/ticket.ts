// Ticket: vocabolario e calcolo delle scadenze SLA (#46, #48). I ticket NON sono nel DB (#59, #74): stanno in ClickUp (#72, #126), qui restano le costanti
// e le funzioni pure (nomi degli stati, priorità, scadenze, ritardi, saldo dei pacchetti ore), riusate dal servizio src/ticket-clickup.ts e dalle impostazioni SLA.
import type { SlaConfig } from './config.js';
import { norm } from './business-clickup.js';

export const PRIORITA = ['urgente', 'alta', 'normale', 'bassa'] as const;
/** `bozza` = non ancora aperto: lo SLA non parte e non conta nei ritardi (#140). */
export const STATI_TICKET = ['bozza', 'aperto', 'in_lavorazione', 'in_attesa_cliente', 'risolto', 'chiuso'] as const;
export type Priorita = (typeof PRIORITA)[number];
export type StatoTicket = (typeof STATI_TICKET)[number];
export const STATI_CHIUSI: StatoTicket[] = ['risolto', 'chiuso'];
/** Stati in cui un ticket è aperto (esclusa la bozza). */
export const STATI_APERTI: StatoTicket[] = ['aperto', 'in_lavorazione', 'in_attesa_cliente'];

/** Nomi degli stati nella lista "Ticket" di ClickUp (con gli spazi), per scrivere lo stato. */
export const NOME_STATO_CLICKUP: Record<StatoTicket, string> = {
  bozza: 'bozza',
  aperto: 'aperto',
  in_lavorazione: 'in lavorazione',
  in_attesa_cliente: 'in attesa cliente',
  risolto: 'risolto',
  chiuso: 'chiuso',
};

/** Stato del portale da quello di ClickUp (per nome; un nome sconosciuto si ricava dal tipo: closed = chiuso, done = risolto, altro = aperto). */
export function statoDaClickUp(nome: string, tipo: string): StatoTicket {
  const n = norm(nome);
  const trovato = STATI_TICKET.find((s) => norm(NOME_STATO_CLICKUP[s]) === n);
  if (trovato) return trovato;
  return tipo === 'closed' ? 'chiuso' : tipo === 'done' ? 'risolto' : 'aperto';
}

/** Priorità nativa di ClickUp: 1 urgente, 2 alta, 3 normale, 4 bassa; senza priorità vale normale. */
export const prioritaDaClickUp = (n: number | null): Priorita => (n === 1 ? 'urgente' : n === 2 ? 'alta' : n === 4 ? 'bassa' : 'normale');
export const prioritaAClickUp = (p: Priorita): number => ({ urgente: 1, alta: 2, normale: 3, bassa: 4 })[p];

/** La priorità scala i tempi dell'SLA: un urgente ha un quarto del tempo, un ticket a bassa priorità il doppio. */
const MOLTIPLICATORE: Record<Priorita, number> = { urgente: 0.25, alta: 0.5, normale: 1, bassa: 2 };

/** Valore di `ticket.piano_sla` quando il cliente non ha un piano a pagamento: nessuno SLA, best effort (#46). */
export const PIANO_NESSUNO = 'nessuno';

/**
 * Scadenze SLA in ore di calendario (non lavorative), dall'apertura del ticket (#46). Le regole sono quelle dell'attività (DB, modificabili dal portale):
 * - piano a pagamento dell'attività (es. 48h, 3d, 5d, 7d): termini fissi del piano, la priorità non li cambia;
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

// ------------------------------------------------------------------ SLA di un ticket letto da ClickUp (#138, #145)

/** Entro quanto una scadenza è "a rischio" (la UI mostra "SLA a rischio (4 h)"). */
export const SOGLIA_RISCHIO_MS = 4 * 3600_000;
/** Se un ticket senza scadenze scritte è stato modificato in ClickUp più di così dopo la creazione, può essere una bozza aperta più tardi: l'inizio dello SLA è approssimato. */
export const SOGLIA_INIZIO_APPROSSIMATO_MS = 5 * 60_000;

/** Giorno di Roma (AAAA-MM-GG) dell'istante dato. */
export const giornoRomaDi = (d: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
/** Mezzanotte di Roma del giorno AAAA-MM-GG, come istante (come si scrivono i campi data di ClickUp senza ora: promemoria del CRM). */
export function mezzanotteDi(giorno: string): Date {
  const [y, m, d] = giorno.split('-').map(Number) as [number, number, number];
  const utc = Date.UTC(y, m - 1, d);
  const ora = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', hourCycle: 'h23' }).format(new Date(utc)));
  return new Date(utc - ora * 3600_000);
}

export interface IngressoSla {
  business: string;
  /** Creazione nativa del ticket: inizio di ripiego dello SLA quando le scadenze non sono ancora scritte in ClickUp. */
  creata: Date;
  /** Ultima modifica nativa del ticket (serve solo a segnalare un inizio approssimato). */
  modificata?: Date | null;
  priorita: Priorita;
  stato: StatoTicket;
  /** Nome del piano scelto sul ticket, o null (vale il piano predefinito dell'attività o lo SLA standard). */
  piano: string | null;
  /** Scadenze con data e ora scritte nei campi di ClickUp (#145), se ci sono: sono la fonte della scadenza. */
  scritteRisposta: Date | null;
  scritteRisoluzione: Date | null;
}
export interface EsitoSla {
  /** Falso per le bozze e per i ticket risolti o chiusi: nessuna scadenza pendente. */
  attivo: boolean;
  piano: string | null;
  scadePrimaRisposta: Date | null;
  scadeRisoluzione: Date | null;
  /** Vero se almeno una scadenza è già scritta in ClickUp (altrimenti è calcolata adesso dall'ora di creazione con le regole correnti). */
  scadenzeScritte: boolean;
  /**
   * Vero se una scadenza è calcolata dalla creazione nativa e il ticket è stato modificato molto dopo la creazione: potrebbe essere una bozza aperta da ClickUp
   * (nel portale l'apertura scrive subito le scadenze), per la quale l'ora di apertura vera non è nota (#145).
   */
  inizioApprossimato: boolean;
  /** Il piano scritto sul ticket non esiste tra i piani dell'attività: nessuna scadenza calcolata. */
  pianoNonValido: boolean;
  /** Il ticket è stato preso in carico (stato diverso da "aperto"): la prima risposta è considerata data (nella prima versione le risposte sono commenti interni, #126). */
  presoInCarico: boolean;
  rispostaScaduta: boolean;
  risoluzioneScaduta: boolean;
  scaduto: boolean;
  aRischio: boolean;
}

/**
 * SLA di un ticket (#138, #140, #145, #48). La scadenza scritta in ClickUp (data e ora) è la fonte: le regole cambiate dopo non ricalcolano i ticket già aperti.
 * Una scadenza non ancora scritta si calcola dall'ora di creazione nativa con le regole correnti (il servizio la scrive alla prima modifica del ticket).
 * Bozza, risolto e chiuso: nessuna scadenza pendente.
 */
export function slaTicket(sla: SlaConfig, t: IngressoSla, adesso: Date): EsitoSla {
  const base: EsitoSla = { attivo: false, piano: t.piano, scadePrimaRisposta: null, scadeRisoluzione: null, scadenzeScritte: false, inizioApprossimato: false, pianoNonValido: false, presoInCarico: t.stato !== 'aperto' && t.stato !== 'bozza', rispostaScaduta: false, risoluzioneScaduta: false, scaduto: false, aRischio: false };
  if (t.stato === 'bozza') return base;
  let calc: { primaRisposta: Date | null; risoluzione: Date | null; piano: string | null } | undefined;
  try {
    calc = scadenze(sla, t.business, t.priorita, t.creata, t.piano);
  } catch (e) {
    if (!(e instanceof ErroreTicket)) throw e;
    base.pianoNonValido = true;
  }
  const risposta = t.scritteRisposta ?? calc?.primaRisposta ?? null;
  const risoluzione = t.scritteRisoluzione ?? calc?.risoluzione ?? null;
  const calcolata = (!t.scritteRisposta && calc?.primaRisposta != null) || (!t.scritteRisoluzione && calc?.risoluzione != null);
  const esito: EsitoSla = {
    ...base,
    piano: calc?.piano ?? t.piano,
    scadePrimaRisposta: risposta,
    scadeRisoluzione: risoluzione,
    scadenzeScritte: Boolean(t.scritteRisposta || t.scritteRisoluzione),
    inizioApprossimato: calcolata && t.modificata != null && t.modificata.getTime() - t.creata.getTime() > SOGLIA_INIZIO_APPROSSIMATO_MS,
  };
  if (STATI_CHIUSI.includes(t.stato)) return esito;
  const ora = adesso.getTime();
  const rispostaScaduta = !esito.presoInCarico && esito.scadePrimaRisposta !== null && esito.scadePrimaRisposta.getTime() < ora;
  const risoluzioneScaduta = esito.scadeRisoluzione !== null && esito.scadeRisoluzione.getTime() < ora;
  const prossima = !esito.presoInCarico ? esito.scadePrimaRisposta : esito.scadeRisoluzione;
  const scaduto = rispostaScaduta || risoluzioneScaduta;
  return {
    ...esito,
    attivo: true,
    rispostaScaduta,
    risoluzioneScaduta,
    scaduto,
    aRischio: !scaduto && prossima !== null && prossima.getTime() - ora <= SOGLIA_RISCHIO_MS,
  };
}

/**
 * Inizio dello SLA di un ticket già aperto con le scadenze scritte, per ricalcolarle quando cambiano piano o priorità (#145): scadenza scritta meno la durata che
 * piano e priorità di prima davano. Se le regole sono cambiate nel frattempo l'inizio è approssimato; il risultato resta comunque tra la creazione e adesso.
 * Senza scadenze scritte (o se la durata non si ricava) vale la creazione nativa.
 */
export function inizioSla(
  sla: SlaConfig,
  t: { business: string; creata: Date; priorita: Priorita; piano: string | null; scritteRisposta: Date | null; scritteRisoluzione: Date | null },
  adesso: Date,
): Date {
  let durate: { primaRisposta: Date | null; risoluzione: Date | null } | undefined;
  try {
    durate = scadenze(sla, t.business, t.priorita, new Date(0), t.piano);
  } catch (e) {
    if (!(e instanceof ErroreTicket)) throw e;
  }
  const candidati: number[] = [];
  if (durate?.risoluzione && t.scritteRisoluzione) candidati.push(t.scritteRisoluzione.getTime() - durate.risoluzione.getTime());
  if (durate?.primaRisposta && t.scritteRisposta) candidati.push(t.scritteRisposta.getTime() - durate.primaRisposta.getTime());
  const inizio = candidati[0];
  if (inizio === undefined || inizio < t.creata.getTime() || inizio > adesso.getTime()) return t.creata;
  return new Date(inizio);
}

// ------------------------------------------------------------------ pacchetti ore (#126, #141)

export interface SaldoPacchetto {
  ore_acquistate: number;
  minuti_acquistati: number;
  minuti_usati: number;
  minuti_residui: number;
  /** Saldo a zero o negativo. */
  esaurito: boolean;
}
/** Saldo = ore acquistate x 60 meno i minuti di telefono dei ticket collegati (#126). Può andare sotto zero: si mostra com'è. */
export function saldoPacchetto(oreAcquistate: number, minutiTicket: number[]): SaldoPacchetto {
  const acquistati = Math.round(oreAcquistate * 60);
  const usati = Math.round(minutiTicket.reduce((s, m) => s + (Number.isFinite(m) ? m : 0), 0) * 100) / 100;
  const residui = Math.round((acquistati - usati) * 100) / 100;
  return { ore_acquistate: oreAcquistate, minuti_acquistati: acquistati, minuti_usati: usati, minuti_residui: residui, esaurito: residui <= 0 };
}

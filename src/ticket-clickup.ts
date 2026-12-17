// Ticketing del portale con backend interamente in ClickUp (#72, #126, #137-#141). Nessuna tabella ticket nel DB e nessun dato personale nel DB, nei log o su disco
// (#59, #74, #97): i ticket si leggono e si scrivono in diretta su ClickUp con lo strato del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #29).
// Il solo accesso al DB è la lettura delle regole SLA (#48), l'elenco delle attività attive e il registro operazioni (id della task e NOMI dei campi, mai valori).
//
// Modello (lista "Ticket" nella cartella Assistenza dello spazio P.Iva, campi trovati per nome, #86):
// - stato = stato ClickUp (bozza, aperto, in lavorazione, in attesa cliente, risolto, chiuso); priorità = priorità nativa; assegnatario = assegnatario nativo (membro del workspace);
// - Business (menu) = attività (id dello spazio, #73): un ticket senza Business, con voce non traducibile o col campo non affidabile lo vede solo l'owner (fail closed, #4, #90);
// - piano-sla (menu 48h, 3d, 5d, 7d), scad-risposta e scad-risoluzione (date CON ora, #145), minuti-telefono (numero),
//   cliente-rif (relazione a CLIENTI), pacchetto-rif (relazione a "Pacchetti ore");
// - le scadenze le calcola il servizio dal piano e le scrive con data e ora all'apertura effettiva del ticket (creazione come aperto, o passaggio da bozza ad aperto dal portale);
//   la scadenza scritta in ClickUp è la fonte e non si ricalcola con le regole nuove (#48): si ricalcola solo se cambiano piano o priorità, o all'apertura di una bozza.
//   Un ticket aperto senza scadenze scritte (creato o aperto in ClickUp) le calcola dalla creazione nativa e le scrive alla prima modifica, mai in lettura (`inizio_approssimato`
//   segnala che l'apertura vera non è nota). I ritardi li calcola il servizio (src/ticket.ts, `slaTicket`); una bozza non ha SLA e non conta (#140, #145);
// - la conversazione è fatta di commenti interni della task (#126, prima versione: nessuna email al cliente);
// - pacchetti ore: saldo = ore-acquistate x 60 meno i minuti-telefono dei ticket collegati, calcolato al volo dalla cache (#126, #141).
// Un campo mancante, doppio o di tipo diverso dal previsto non si legge né si scrive (fail closed, #4): chi scrive riceve 422 `campo_non_scrivibile`.
import type { Config, SlaConfig } from './config.js';
import type { Interrogabile } from './db.js';
import { ErroreClickUp, ErroreCodaClickUpPiena, type CampoLista, type MembroClickUp, type NuovaTask, type TaskCrm, type TaskDettaglio } from './clickup.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { CAMPI_PACCHETTO_ATTESI, CAMPI_TICKET_ATTESI, scopriCampiLista, type CampiListaRisolti, type ChiaveCampoPacchetto, type ChiaveCampoTicket } from './clickup-campi.js';
import { nomiDelleAttivita, norm, opzionePerNome, traduttoreDaNomi } from './business-clickup.js';
import { businessAttivi } from './business.js';
import { scriviAudit } from './audit.js';
import { ID_TASK, type AmbitoClienti } from './clienti-ambito.js';
import { guasto, nonTrovata, testoDi } from './clienti-documenti.js';
import type { ContestoScrittura } from './clienti-scrittura.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';
import { businessEffettivi, type Ambito } from './sql.js';
import {
  NOME_STATO_CLICKUP, PIANO_NESSUNO, PRIORITA, STATI_APERTI, STATI_CHIUSI, STATI_TICKET, ErroreTicket, pianiAmmessi, prioritaAClickUp, prioritaDaClickUp, saldoPacchetto, scadenze, slaTicket, inizioSla, statoDaClickUp,
  type EsitoSla, type Priorita, type SaldoPacchetto, type StatoTicket,
} from './ticket.js';

const OGGETTO_MAX = 300;
const TESTO_MAX = 8000;
const MINUTI_MAX = 100_000;
/** Massimo di ticket per richiesta in blocco (uno alla volta su ClickUp, entro il limite di richieste); la UI lo dichiara. */
export const BULK_MAX = 20;
const PAGINA_MAX = 200;
const RIGHE_OGGI = 5;
const SETTE_GIORNI_MS = 7 * 86_400_000;

// ------------------------------------------------------------------ tipi di risposta

export interface TicketVista {
  /** Id della task ClickUp: è il riferimento del ticket nelle rotte. */
  ref: string;
  oggetto: string;
  stato: StatoTicket;
  priorita: Priorita;
  /** Id dello spazio (attività) tradotto dalla voce Business; null se non traducibile (lo vede solo l'owner). */
  business: string | null;
  business_nome: string | null;
  /** Piano scelto sul ticket (48h, 3d, 5d, 7d); null = vale il piano predefinito o lo SLA standard dell'attività. */
  piano_sla: string | null;
  cliente_task_id: string | null;
  cliente_nome: string | null;
  /** Solo nel dettaglio (si legge dalla scheda cliente). */
  cliente_email: string | null;
  /** Etichetta dell'assegnatario (email o nome utente ClickUp), o null. */
  assegnato_a: string | null;
  aperto_il: string | null;
  scade_prima_risposta: string | null;
  scade_risoluzione: string | null;
  /** Nella prima versione la prima risposta è "preso in carico" (stato diverso da aperto): la data esatta non è nota. */
  prima_risposta_il: string | null;
  risolto_il: string | null;
  preso_in_carico: boolean;
  sla_attivo: boolean;
  sla_risposta_scaduta: boolean;
  sla_risoluzione_scaduta: boolean;
  sla_a_rischio: boolean;
  /** Vero se le scadenze sono già scritte in ClickUp con data e ora (altrimenti sono calcolate adesso dalla creazione con le regole correnti). */
  scadenze_scritte: boolean;
  /** Vero se le scadenze calcolate partono dalla creazione nativa ma l'apertura vera potrebbe essere stata più tardi (bozza aperta da ClickUp, #145). */
  inizio_approssimato: boolean;
  piano_non_valido: boolean;
  minuti_telefono: number | null;
  pacchetto_id: string | null;
  pacchetto_nome: string | null;
  fonte: 'clickup';
  canale: null;
  categoria: null;
  origine: 'clickup';
}

export interface FiltroTicket {
  /** Identità di chi chiede (email o nome utente): serve a "assegnati a me". */
  chi: string;
  q?: string;
  business?: string[];
  stati?: StatoTicket[];
  priorita?: Priorita[];
  /** `standard` (nessun piano sul ticket), `nessuno` (senza scadenze) o il nome di un piano. */
  piano?: string;
  cliente?: string;
  assegnato?: string;
  nonAssegnati?: boolean;
  scaduti?: boolean;
  aRischio?: boolean;
  ordine?: 'scadenza' | 'recenti' | 'vecchi' | 'priorita';
  limite?: number;
  offset?: number;
}

export interface ModificaTicket {
  oggetto?: string;
  stato?: StatoTicket;
  priorita?: Priorita;
  /** Email o nome utente di un membro del workspace ClickUp; null toglie l'assegnatario. */
  assegnato_a?: string | null;
  /** Nome del piano; null o 'standard' = nessun piano sul ticket. */
  piano_sla?: string | null;
  minuti_telefono?: number | null;
  /** Id della task del pacchetto; null scollega. */
  pacchetto_id?: string | null;
}

export interface NuovoTicket {
  /** Id dello spazio (attività). */
  business: string;
  oggetto: string;
  testo?: string;
  priorita?: Priorita;
  /** 'aperto' (default) o 'bozza' (SLA non parte). */
  stato?: 'aperto' | 'bozza';
  piano_sla?: string | null;
  cliente_task_id?: string | null;
  assegnato_a?: string | null;
  minuti_telefono?: number | null;
  pacchetto_id?: string | null;
}

export interface PacchettoVista {
  id: string;
  nome: string;
  business: string | null;
  cliente_task_id: string | null;
  cliente_nome: string | null;
  /** `attivo` (to do e in progress) o `chiuso` (complete). */
  stato: 'attivo' | 'chiuso';
  scadenza: string | null;
  scaduto: boolean;
  /** null se un campo necessario (ore-acquistate, minuti-telefono, pacchetto-rif) non è affidabile in ClickUp. */
  saldo: SaldoPacchetto | null;
}

export interface KpiTicketClickUp {
  da_prendere: number;
  in_lavorazione: number;
  in_attesa_cliente: number;
  backlog: number;
  backlog_urgenti: number;
  eta_media_backlog_ore: number | null;
  sla_risposta_scaduti: number;
  sla_risoluzione_scaduti: number;
  arrivati: number;
  risolti: number;
  prima_risposta_media_ore: number | null;
  prima_risposta_mediana_ore: number | null;
  risoluzione_media_ore: number | null;
  sla_risposta_pct: number | null;
  sla_risoluzione_pct: number | null;
}

export interface ServizioTicket {
  /** Vero se il ticketing è acceso (ClickUp e liste configurati); spento: elenchi vuoti e rotte 501 come prima. */
  readonly attivo: boolean;
  elenco(ambito: Ambito, f: FiltroTicket): Promise<{ totale: number; ticket: TicketVista[]; vecchio: boolean }>;
  conteggiViste(ambito: Ambito, chi: string, business?: string[]): Promise<Record<string, number>>;
  dettaglio(ambito: Ambito, ref: string): Promise<TicketVista & { cliente: { clickup_task_id: string; nome: string | null; email: string | null } | null; pacchetti_cliente: PacchettoVista[]; pacchetto: PacchettoVista | null; eventi: never[]; vecchio: boolean }>;
  conversazione(ambito: Ambito, ref: string): Promise<{ messaggi: { id: string; autore: string; testo: string; quando: string | null; interno: true; da: 'staff' }[] }>;
  /** `conAssegnatari`: solo chi può assegnare (ticketScrive) riceve l'elenco dei membri con le email; gli altri un elenco vuoto. */
  opzioni(ambito: Ambito, conAssegnatari: boolean): Promise<{ assegnatari: { valore: string; nome: string }[]; business: string[] }>;
  crea(ambito: Ambito, c: ContestoScrittura, d: NuovoTicket): Promise<{ ref: string; avvisi: string[] }>;
  modifica(ambito: Ambito, c: ContestoScrittura, ref: string, m: ModificaTicket): Promise<{ modificati: string[] }>;
  commenta(ambito: Ambito, c: ContestoScrittura, ref: string, testo: string): Promise<{ id: string }>;
  bulk(ambito: Ambito, c: ContestoScrittura, refs: string[], m: ModificaTicket): Promise<{ risultati: { ref: string; ok: boolean; errore?: string }[] }>;
  pacchetti(ambito: Ambito, f: { cliente?: string; soloAttivi?: boolean }): Promise<{ totale: number; pacchetti: PacchettoVista[]; vecchio: boolean }>;
  pacchetto(ambito: Ambito, id: string): Promise<PacchettoVista & { ticket: { ref: string; oggetto: string; minuti: number }[] }>;
  kpi(ambito: Ambito, f: { business?: string[]; da: Date; a: Date }): Promise<{ kpi: KpiTicketClickUp; distribuzioni: Record<string, { voce: string; n: number }[]> }>;
  kpiAssegnatari(ambito: Ambito, f: { business?: string[]; da: Date; a: Date }): Promise<{ assegnatari: { assegnato_a: string | null; aperti_ora: number; risolti: number; arrivati: number; prima_risposta_mediana_ore: number | null; sla_risposta_valutati: number; sla_risposta_rispettati: number; sla_risposta_pct: number | null }[] }>;
  /** Pezzi di "Da risolvere" della home: da prendere, SLA scaduti, SLA a rischio (con poche righe). */
  perHome(ambito: Ambito, business?: string[]): Promise<{ ticket_da_prendere: RigheHome; sla_scaduti: RigheHome; sla_a_rischio: RigheHome; n_unici: number; per_stato: { voce: string; n: number }[]; aperti: number }>;
}
export interface RigheHome {
  n: number;
  righe: TicketVista[];
}

export interface DepsTicket {
  /** Registro operazioni, regole SLA e attività attive. */
  pool: Interrogabile;
  /** Senza strato ClickUp (non configurato) il ticketing resta spento. */
  portale?: PortaleClickUp;
  cfg: Pick<Config, 'clickup' | 'ticketing' | 'crm'>;
  sla: { get(): Promise<SlaConfig> };
  /** Regole dei clienti (ambito, lista): serve a collegare un cliente a un ticket. */
  ambitoClienti?: AmbitoClienti;
  /** Solo codici, nomi di campi e id: mai valori. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void };
  /** Solo per le prove. */
  ora?: () => Date;
}

// ------------------------------------------------------------------ servizio

interface Contesto {
  p: PortaleClickUp;
  campi: CampiListaRisolti<ChiaveCampoTicket>;
  sla: SlaConfig;
  nomi: Map<string, string[]>;
  traduci: (voce: string) => string | undefined;
  attive: string[];
  membri: MembroClickUp[];
  adesso: Date;
}
interface Riga {
  v: TicketVista;
  /** Millisecondi della prossima scadenza pendente (per l'ordine), o null. */
  prossima: number | null;
  creata: number;
  chiusa: number | null;
  assegnatariId: string[];
  assegnatiTesto: string[];
  sla: EsitoSla;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const dataDaCampo = (v: string | string[] | null | undefined): Date | null => {
  if (typeof v !== 'string') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? new Date(n) : null;
};
const numeroDaCampo = (v: string | string[] | null | undefined): number | null => {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function creaServizioTicket(deps: DepsTicket): ServizioTicket {
  const { pool, portale, cfg, log } = deps;
  const listaTicket = cfg.ticketing?.listaTicket;
  const listaPacchetti = cfg.ticketing?.listaPacchetti;
  const attivo = Boolean(portale && cfg.clickup && listaTicket && listaPacchetti);
  const ora = deps.ora ?? (() => new Date());
  const avvisati = new Set<string>();
  const avvisa = (codice: string, dettaglio: Record<string, string | number>) => {
    const chiave = `${codice}:${JSON.stringify(dettaglio)}`;
    if (avvisati.has(chiave)) return;
    avvisati.add(chiave);
    log.warn({ evento: `ticket_${codice}`, ...dettaglio }, 'Ticket: configurazione di ClickUp da controllare');
  };

  /** Ogni errore di ClickUp, anche un 403 o un 400 inatteso, è un 502; la coda piena resta 503 (gestita dal gestore degli errori). */
  const proteggi = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreCodaClickUpPiena) throw e;
      if (guasto(e)) throw new ErroreClickUpNonDisponibile();
      throw e;
    }
  };
  /** ClickUp rifiuta il valore (400): 422 senza il valore; un 404 è "non trovato". */
  const scrivi = async <T>(operazione: string, f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreClickUp && e.status === 400) {
        log.warn({ evento: 'ticket_valore_rifiutato', operazione, status: 400 }, 'ClickUp ha rifiutato un valore');
        throw new ErroreCrm(422, 'ClickUp ha rifiutato uno dei valori: controlla i dati e riprova', { codice: 'valore_rifiutato' });
      }
      if (e instanceof ErroreClickUp && e.status === 404) throw nonTrovato();
      throw e;
    }
  };
  const nonTrovato = () => new ErroreCrm(404, 'ticket non trovato');

  const registra = async (c: ContestoScrittura, azione: string, oggetto: string, business: string | null, dettagli: Record<string, unknown>) => {
    try {
      await scriviAudit(pool, { chi: c.sub, ruolo: c.ruoli, rete: c.rete, azione, oggetto, business, dettagli });
    } catch (e) {
      log.error({ evento: 'ticket_audit_non_scritto', azione, pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
  };

  const spento = (): never => {
    throw nonDisponibile();
  };

  // ---------------------------------------------------------- contesto di una richiesta
  const contesto = async (p: PortaleClickUp, ambito: Ambito): Promise<Contesto> => {
    const [campi, sla, attive, membri] = await Promise.all([
      scopriCampiLista(p, listaTicket!, CAMPI_TICKET_ATTESI),
      deps.sla.get(),
      businessAttivi(pool),
      p.membri().catch((e: unknown) => {
        // Senza l'elenco dei membri si mostra il nome utente scritto nella task; i guasti veri si vedono dalle altre letture.
        if (guasto(e) || e instanceof ErroreClickUpNonDisponibile) return [] as MembroClickUp[];
        throw e;
      }),
    ]);
    for (const s of campi.scartati) avvisa('campo_ignorato', { campo: s.campo, motivo: s.motivo });
    const candidati = [...new Set([...attive, ...(ambito.business ?? [])])];
    const nomi = await nomiDelleAttivita(p, candidati);
    return { p, campi, sla, nomi, traduci: traduttoreDaNomi(nomi), attive, membri, adesso: ora() };
  };

  const voceDi = (t: TaskCrm, c: Contesto): string | null => {
    const id = c.campi.ids.business;
    const v = id ? t.campi[id] : null;
    return typeof v === 'string' ? testoDi(v, 100) : null;
  };

  const ammesso = (eff: string[] | null, attivita: string | undefined) => eff === null || (attivita !== undefined && eff.includes(attivita));

  const riga = (t: TaskCrm, c: Contesto, pacchettiNomi?: Map<string, string>): Riga => {
    const ids = c.campi.ids;
    const voce = voceDi(t, c);
    const business = voce ? c.traduci(voce) : undefined;
    const stato = statoDaClickUp(t.stato.nome, t.stato.tipo);
    const priorita = prioritaDaClickUp(t.priorita);
    const pianoRaw = ids.piano ? t.campi[ids.piano] : null;
    const piano = typeof pianoRaw === 'string' && pianoRaw.trim() !== '' ? pianoRaw.trim() : null;
    const creata = t.creata ?? c.adesso;
    const sla = slaTicket(
      c.sla,
      {
        business: business ?? '',
        creata,
        modificata: t.modificata ?? null,
        priorita,
        stato,
        piano,
        scritteRisposta: ids.scadRisposta ? dataDaCampo(t.campi[ids.scadRisposta]) : null,
        scritteRisoluzione: ids.scadRisoluzione ? dataDaCampo(t.campi[ids.scadRisoluzione]) : null,
      },
      c.adesso,
    );
    const cliente = ids.cliente ? t.relazioni[ids.cliente]?.[0] : undefined;
    const pacchetto = ids.pacchetto ? t.relazioni[ids.pacchetto]?.[0] : undefined;
    const assIds = t.assegnatiId ?? [];
    const membro = assIds[0] ? c.membri.find((m) => m.id === assIds[0]) : undefined;
    const chiusa = STATI_CHIUSI.includes(stato) ? (t.chiusa ?? t.modificata ?? null) : null;
    const prossima = sla.attivo ? (!sla.presoInCarico ? sla.scadePrimaRisposta : sla.scadeRisoluzione) : null;
    const minuti = ids.minuti ? numeroDaCampo(t.campi[ids.minuti]) : null;
    return {
      v: {
        ref: t.id,
        oggetto: testoDi(t.nome, OGGETTO_MAX) ?? '(senza titolo)',
        stato,
        priorita,
        business: business ?? null,
        business_nome: voce,
        piano_sla: piano,
        cliente_task_id: cliente?.id ?? null,
        cliente_nome: testoDi(cliente?.nome ?? null),
        cliente_email: null,
        assegnato_a: membro ? membro.email || membro.nome || null : (t.assegnati[0] ?? null),
        aperto_il: iso(t.creata),
        scade_prima_risposta: iso(sla.scadePrimaRisposta),
        scade_risoluzione: iso(sla.scadeRisoluzione),
        prima_risposta_il: null,
        risolto_il: iso(chiusa),
        preso_in_carico: sla.presoInCarico,
        sla_attivo: sla.attivo,
        sla_risposta_scaduta: sla.rispostaScaduta,
        sla_risoluzione_scaduta: sla.risoluzioneScaduta,
        sla_a_rischio: sla.aRischio,
        scadenze_scritte: sla.scadenzeScritte,
        inizio_approssimato: sla.inizioApprossimato,
        piano_non_valido: sla.pianoNonValido,
        minuti_telefono: minuti,
        pacchetto_id: pacchetto?.id ?? null,
        pacchetto_nome: pacchetto ? (pacchettiNomi?.get(pacchetto.id) ?? testoDi(pacchetto.nome ?? null)) : null,
        fonte: 'clickup',
        canale: null,
        categoria: null,
        origine: 'clickup',
      },
      prossima: prossima ? prossima.getTime() : null,
      creata: creata.getTime(),
      chiusa: chiusa ? chiusa.getTime() : null,
      assegnatariId: assIds,
      assegnatiTesto: [...t.assegnati, ...(membro ? [membro.email, membro.nome] : [])].map((x) => x.toLowerCase()).filter(Boolean),
      sla,
    };
  };

  /** Tutti i ticket nell'ambito, con le regole di visibilità (un ticket senza attività riconosciuta solo all'owner). */
  const caricaTicket = async (p: PortaleClickUp, ambito: Ambito, business?: string[]) => {
    const letto = await p.elenco(listaTicket!);
    const c = await contesto(p, ambito);
    const eff = businessEffettivi(ambito, business);
    const righe = letto.valore
      .filter((t) => !t.parent && !t.archiviata)
      .map((t) => riga(t, c))
      .filter((r) => ammesso(eff, r.v.business ?? undefined));
    return { righe, c, vecchio: letto.vecchio };
  };

  const identita = (chi: string) => chi.trim().toLowerCase();
  const èAssegnatoA = (r: Riga, chi: string) => {
    const x = identita(chi);
    return x !== '' && r.assegnatiTesto.includes(x);
  };

  // ---------------------------------------------------------- elenco e viste
  const filtra = (righe: Riga[], f: FiltroTicket): Riga[] => {
    const cerca = f.q ? norm(f.q) : undefined;
    return righe.filter((r) => {
      const v = r.v;
      if (f.stati?.length && !f.stati.includes(v.stato)) return false;
      if (f.priorita?.length && !f.priorita.includes(v.priorita)) return false;
      if (f.piano === 'standard' && v.piano_sla !== null) return false;
      if (f.piano === 'nessuno' && (v.scade_prima_risposta !== null || v.scade_risoluzione !== null)) return false;
      if (f.piano && f.piano !== 'standard' && f.piano !== 'nessuno' && v.piano_sla !== f.piano) return false;
      if (f.cliente && v.cliente_task_id !== f.cliente) return false;
      if (f.nonAssegnati && v.assegnato_a !== null) return false;
      if (f.assegnato && !èAssegnatoA(r, f.assegnato)) return false;
      if (f.scaduti && !(r.sla.scaduto)) return false;
      if (f.aRischio && !r.sla.aRischio) return false;
      if (cerca !== undefined && !norm(v.oggetto).includes(cerca) && !norm(v.cliente_nome ?? '').includes(cerca)) return false;
      return true;
    });
  };
  const ordina = (righe: Riga[], ordine: FiltroTicket['ordine']): Riga[] => {
    const per = (a: Riga, b: Riga) => a.v.ref.localeCompare(b.v.ref);
    const peso = { urgente: 0, alta: 1, normale: 2, bassa: 3 } as const;
    const copia = [...righe];
    switch (ordine) {
      case 'scadenza':
        return copia.sort((a, b) => Number(a.prossima === null) - Number(b.prossima === null) || (a.prossima ?? 0) - (b.prossima ?? 0) || b.creata - a.creata || per(a, b));
      case 'vecchi':
        return copia.sort((a, b) => a.creata - b.creata || per(a, b));
      case 'priorita':
        return copia.sort((a, b) => peso[a.v.priorita] - peso[b.v.priorita] || b.creata - a.creata || per(a, b));
      default:
        return copia.sort((a, b) => b.creata - a.creata || per(a, b));
    }
  };

  const idPacchetti = async (p: PortaleClickUp): Promise<Map<string, string>> => {
    const m = new Map<string, string>();
    try {
      for (const t of (await p.elenco(listaPacchetti!)).valore) m.set(t.id, testoDi(t.nome) ?? '');
    } catch (e) {
      if (!guasto(e) && !(e instanceof ErroreClickUpNonDisponibile)) throw e;
    }
    return m;
  };

  // ---------------------------------------------------------- pacchetti
  const caricaPacchetti = async (p: PortaleClickUp, ambito: Ambito, ticket: Riga[] | null, tc: Contesto) => {
    const letto = await p.elenco(listaPacchetti!);
    const campi = await scopriCampiLista(p, listaPacchetti!, CAMPI_PACCHETTO_ATTESI);
    for (const s of campi.scartati) avvisa('campo_pacchetto_ignorato', { campo: s.campo, motivo: s.motivo });
    const idB = campi.ids.business;
    const eff = businessEffettivi(ambito);
    const pf = tc.campi.ids;
    const minutiOk = Boolean(pf.minuti && pf.pacchetto);
    const minutiPer = new Map<string, number[]>();
    if (minutiOk && ticket) {
      for (const r of ticket) {
        if (r.v.pacchetto_id !== null) (minutiPer.get(r.v.pacchetto_id) ?? minutiPer.set(r.v.pacchetto_id, []).get(r.v.pacchetto_id)!).push(r.v.minuti_telefono ?? 0);
      }
    }
    const righe: PacchettoVista[] = [];
    for (const t of letto.valore) {
      if (t.parent || t.archiviata) continue;
      const voce = idB && typeof t.campi[idB] === 'string' ? testoDi(t.campi[idB] as string, 100) : null;
      const business = voce ? tc.traduci(voce) : undefined;
      if (!ammesso(eff, business)) continue;
      const cl = campi.ids.cliente ? t.relazioni[campi.ids.cliente]?.[0] : undefined;
      const ore = campi.ids.ore ? numeroDaCampo(t.campi[campi.ids.ore]) : null;
      const chiuso = t.stato.tipo === 'closed' || norm(t.stato.nome) === 'complete';
      righe.push({
        id: t.id,
        nome: testoDi(t.nome) ?? '(senza titolo)',
        business: business ?? null,
        cliente_task_id: cl?.id ?? null,
        cliente_nome: testoDi(cl?.nome ?? null),
        stato: chiuso ? 'chiuso' : 'attivo',
        scadenza: iso(t.scadenza ?? null),
        scaduto: Boolean(t.scadenza && t.scadenza.getTime() < tc.adesso.getTime()),
        saldo: minutiOk && ticket && ore !== null ? saldoPacchetto(ore, minutiPer.get(t.id) ?? []) : null,
      });
    }
    return { righe, campi, vecchio: letto.vecchio, task: letto.valore };
  };

  // ---------------------------------------------------------- lettura di un ticket nell'ambito
  const ticketInAmbito = async (p: PortaleClickUp, ambito: Ambito, ref: string, fresca: boolean): Promise<{ t: TaskDettaglio; c: Contesto; r: Riga; vecchio: boolean }> => {
    if (!ID_TASK.test(ref)) throw nonTrovato();
    let letto;
    try {
      letto = await (fresca ? p.taskFresca(ref) : p.task(ref));
    } catch (e) {
      if (nonTrovata(e)) throw nonTrovato();
      throw e;
    }
    const t = letto.valore;
    if (String(t.lista ?? '') !== listaTicket || t.parent || t.archiviata) throw nonTrovato();
    const c = await contesto(p, ambito);
    const r = riga(t, c, await idPacchetti(p));
    if (!ammesso(businessEffettivi(ambito), r.v.business ?? undefined)) throw nonTrovato();
    return { t, c, r, vecchio: letto.vecchio };
  };

  const campoScrivibile = (c: Contesto, chiavi: ChiaveCampoTicket[]) => {
    const manca = chiavi.filter((k) => !c.campi.ids[k]);
    if (manca.length) {
      for (const k of manca) {
        const s = c.campi.scartati.find((x) => x.campo === k);
        avvisa('campo_non_scrivibile', { campo: k, motivo: s?.motivo ?? 'mancante' });
      }
      throw new ErroreCrm(422, 'Non si può salvare: un campo del ticket non è configurato in modo chiaro in ClickUp (manca, è doppio o ha un tipo diverso dal previsto).', { codice: 'campo_non_scrivibile', campi: manca });
    }
  };

  const opzionePiano = (c: Contesto, piano: string): string => {
    const campo: CampoLista | undefined = c.campi.campi.piano;
    const o = campo?.options.find((x) => norm(x.name) === norm(piano));
    if (!o) throw new ErroreCrm(422, `Il piano "${piano}" non esiste tra le voci di piano-sla in ClickUp`, { codice: 'piano_sconosciuto' });
    return o.id;
  };
  const controllaPiano = (c: Contesto, business: string, piano: string | null | undefined): string | null => {
    if (piano === undefined || piano === null || piano === '' || piano === 'standard') return null;
    if (piano === PIANO_NESSUNO) throw new ErroreCrm(422, '"Nessun SLA" non si può scegliere su un singolo ticket: si imposta come piano predefinito dell\'attività', { codice: 'piano_sconosciuto' });
    if (!pianiAmmessi(c.sla, business).includes(piano)) throw new ErroreCrm(422, `Il piano "${piano}" non è tra i piani di questa attività`, { codice: 'piano_sconosciuto' });
    return piano;
  };

  const risolviAssegnatario = (c: Contesto, valore: string): MembroClickUp => {
    const x = identita(valore);
    const m = c.membri.find((y) => y.email.toLowerCase() === x || y.nome.toLowerCase() === x);
    if (!m) throw new ErroreCrm(422, 'Nessun utente di ClickUp corrisponde a questo assegnatario', { codice: 'assegnatario_sconosciuto' });
    return m;
  };

  const controllaMinuti = (m: number | null | undefined): number | null | undefined => {
    if (m === undefined || m === null) return m;
    if (!Number.isFinite(m) || m < 0 || m > MINUTI_MAX) throw new ErroreCrm(400, 'minuti di telefono non validi');
    return Math.round(m * 100) / 100;
  };

  /** Pacchetto da collegare a un ticket: nell'ambito, aperto, dello stesso cliente e della stessa attività. */
  const pacchettoValido = async (c: Contesto, ambito: Ambito, id: string, clienteId: string | null, business: string | null) => {
    if (!ID_TASK.test(id)) throw new ErroreCrm(404, 'pacchetto non trovato');
    if (!clienteId) throw new ErroreCrm(422, 'Collega prima il cliente: un pacchetto di ore appartiene a un cliente', { codice: 'serve_cliente' });
    const { righe, campi } = await caricaPacchetti(c.p, ambito, null, c);
    const x = righe.find((y) => y.id === id);
    if (!x) throw new ErroreCrm(404, 'pacchetto non trovato');
    if (!campi.ids.cliente) throw new ErroreCrm(422, 'Il campo cliente-rif-p dei pacchetti non è configurato in modo chiaro in ClickUp', { codice: 'campo_non_scrivibile', campi: ['cliente'] });
    if (x.stato === 'chiuso') throw new ErroreCrm(409, 'Il pacchetto è chiuso (complete)', { codice: 'pacchetto_chiuso' });
    if (x.cliente_task_id !== clienteId) throw new ErroreCrm(409, 'Il pacchetto è di un altro cliente', { codice: 'pacchetto_di_altro_cliente' });
    if (business && x.business && x.business !== business) throw new ErroreCrm(409, 'Il pacchetto è di un\'altra attività', { codice: 'pacchetto_di_altra_attivita' });
  };

  const scadenzeDa = (c: Contesto, business: string, creata: Date, priorita: Priorita, stato: StatoTicket, piano: string | null) => {
    if (stato === 'bozza') return { primaRisposta: null, risoluzione: null };
    try {
      const x = scadenze(c.sla, business, priorita, creata, piano);
      return { primaRisposta: x.primaRisposta, risoluzione: x.risoluzione };
    } catch (e) {
      if (e instanceof ErroreTicket) throw new ErroreCrm(422, e.message, { codice: 'piano_sconosciuto' });
      throw e;
    }
  };

  // ---------------------------------------------------------- statistiche
  const mediaOre = (v: number[]) => (v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length / 3600_000) * 10) / 10 : null);
  const conta = <T>(xs: T[], chiave: (x: T) => string): { voce: string; n: number }[] => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(chiave(x), (m.get(chiave(x)) ?? 0) + 1);
    return [...m].map(([voce, n]) => ({ voce, n })).sort((a, b) => b.n - a.n || a.voce.localeCompare(b.voce));
  };

  /** Una modifica senza nessun campo non legge né scrive ClickUp: 400. */
  const modificaVuota = (m: ModificaTicket) => Object.values(m).every((v) => v === undefined);
  const nessunaModifica = () => new ErroreCrm(400, 'nessuna modifica richiesta');

  const modifica = async (ambito: Ambito, c: ContestoScrittura, ref: string, m: ModificaTicket): Promise<{ modificati: string[] }> => {
      if (!attivo) spento();
      const p = portale!;
      if (modificaVuota(m)) throw nessunaModifica();
      const minuti = controllaMinuti(m.minuti_telefono);
      if (m.oggetto !== undefined && (!m.oggetto.trim() || m.oggetto.length > OGGETTO_MAX)) throw new ErroreCrm(400, 'oggetto non valido');
      if (m.stato !== undefined && !STATI_TICKET.includes(m.stato)) throw new ErroreCrm(400, 'stato non valido');
      if (m.priorita !== undefined && !PRIORITA.includes(m.priorita)) throw new ErroreCrm(400, 'priorità non valida');
      const fatti = await proteggi(async () => {
        const { t, c: cx, r } = await ticketInAmbito(p, ambito, ref, true);
        const ids = cx.campi.ids;
        const business = r.v.business;
        const modificati: string[] = [];
        const upd: { nome?: string; stato?: string; priorita?: number | null; assegnatari?: { aggiungi: string[]; togli: string[] } } = {};
        const nuovoStato = m.stato ?? r.v.stato;
        const nuovaPriorita = m.priorita ?? r.v.priorita;
        const pianoNuovo = m.piano_sla !== undefined ? controllaPiano(cx, business ?? '', m.piano_sla) : r.v.piano_sla;
        if (m.oggetto !== undefined && m.oggetto.trim() !== t.nome) {
          upd.nome = m.oggetto.trim();
          modificati.push('oggetto');
        }
        if (m.stato !== undefined && m.stato !== r.v.stato) {
          upd.stato = NOME_STATO_CLICKUP[m.stato];
          modificati.push('stato');
        }
        if (m.priorita !== undefined && m.priorita !== r.v.priorita) {
          upd.priorita = prioritaAClickUp(m.priorita);
          modificati.push('priorita');
        }
        if (m.assegnato_a !== undefined) {
          const attuali = t.assegnatiId ?? [];
          if (m.assegnato_a === null || m.assegnato_a === '') {
            if (attuali.length) {
              upd.assegnatari = { aggiungi: [], togli: attuali };
              modificati.push('assegnatario');
            }
          } else {
            const membro = risolviAssegnatario(cx, m.assegnato_a);
            if (!(attuali.length === 1 && attuali[0] === membro.id)) {
              upd.assegnatari = { aggiungi: [membro.id], togli: attuali.filter((x) => x !== membro.id) };
              modificati.push('assegnatario');
            }
          }
        }
        // Scadenze (#145): la scritta in ClickUp è la fonte. Si riscrivono solo quando cambiano piano o priorità (dall'inizio dello SLA di prima), quando una bozza viene aperta
        // (dall'ora di apertura) o, per un ticket aperto che non le ha ancora, dalla creazione nativa (alla prima modifica, mai in lettura). Un valore identico non si riscrive.
        const pianoCambia = m.piano_sla !== undefined && pianoNuovo !== r.v.piano_sla;
        const apreBozza = r.v.stato === 'bozza' && nuovoStato !== 'bozza';
        const prioritaCambia = m.priorita !== undefined && m.priorita !== r.v.priorita;
        const pendente = nuovoStato !== 'bozza' && !STATI_CHIUSI.includes(nuovoStato) && Boolean(business);
        const scritta = { r: ids.scadRisposta ? dataDaCampo(t.campi[ids.scadRisposta]) : null, s: ids.scadRisoluzione ? dataDaCampo(t.campi[ids.scadRisoluzione]) : null };
        const esplicita = pendente && (pianoCambia || apreBozza || prioritaCambia);
        const soloMancanti = pendente && !esplicita && (!scritta.r || !scritta.s);
        const daScrivere: { chiave: 'scadRisposta' | 'scadRisoluzione'; quando: Date | null }[] = [];
        if (esplicita || soloMancanti) {
          const inizio = apreBozza
            ? cx.adesso
            : esplicita
              ? inizioSla(cx.sla, { business: business!, creata: t.creata ?? cx.adesso, priorita: r.v.priorita, piano: r.v.piano_sla, scritteRisposta: scritta.r, scritteRisoluzione: scritta.s }, cx.adesso)
              : (t.creata ?? cx.adesso);
          const sc = scadenzeDa(cx, business!, inizio, nuovaPriorita, nuovoStato, pianoNuovo);
          for (const [chiave, quando, attuale] of [['scadRisposta', sc.primaRisposta, scritta.r], ['scadRisoluzione', sc.risoluzione, scritta.s]] as const) {
            if (soloMancanti && attuale) continue; // un ticket già scritto non si tocca
            if (quando ? attuale?.getTime() === quando.getTime() : !attuale) continue; // identico, o vuoto che resta vuoto: nessuna richiesta
            daScrivere.push({ chiave, quando });
          }
          if (daScrivere.length) {
            if (esplicita) campoScrivibile(cx, daScrivere.map((x) => x.chiave));
            else if (daScrivere.some((x) => !ids[x.chiave])) {
              // Scrittura di comodo: se un campo scad-* non è configurato bene, la modifica richiesta (stato, assegnatario...) non deve fallire.
              for (const x of daScrivere) if (!ids[x.chiave]) avvisa('campo_non_scrivibile', { campo: x.chiave, motivo: cx.campi.scartati.find((y) => y.campo === x.chiave)?.motivo ?? 'mancante' });
              daScrivere.length = 0;
            }
          }
        }
        if (pianoCambia) campoScrivibile(cx, ['piano']);
        if (minuti !== undefined) campoScrivibile(cx, ['minuti']);
        // Pacchetto: controlli prima di scrivere qualsiasi cosa.
        let relazionePacchetto: { aggiungi: string[]; togli: string[] } | undefined;
        if (m.pacchetto_id !== undefined) {
          campoScrivibile(cx, ['pacchetto']);
          const attuale = r.v.pacchetto_id;
          if (m.pacchetto_id === null || m.pacchetto_id === '') {
            if (attuale) relazionePacchetto = { aggiungi: [], togli: [attuale] };
          } else if (m.pacchetto_id !== attuale) {
            await pacchettoValido(cx, ambito, m.pacchetto_id, r.v.cliente_task_id, business);
            relazionePacchetto = { aggiungi: [m.pacchetto_id], togli: attuale ? [attuale] : [] };
          }
          if (relazionePacchetto) modificati.push('pacchetto');
        }
        if (Object.keys(upd).length) await scrivi('aggiorna', () => p.aggiorna(ref, listaTicket!, upd));
        if (pianoCambia) {
          await scrivi('piano', () => p.impostaCampo(ref, listaTicket!, ids.piano!, pianoNuovo ? opzionePiano(cx, pianoNuovo) : null));
          modificati.push('piano');
        }
        if (daScrivere.length) {
          for (const { chiave, quando } of daScrivere) {
            // Data e ora precise (#145), senza `time: false`.
            await scrivi('scadenza', () => p.impostaCampo(ref, listaTicket!, ids[chiave]!, quando ? quando.getTime() : null, undefined, quando ? { time: true } : undefined));
          }
          modificati.push('scadenze');
        }
        if (minuti !== undefined) {
          await scrivi('minuti', () => p.impostaCampo(ref, listaTicket!, ids.minuti!, minuti));
          modificati.push('minuti');
        }
        if (relazionePacchetto) await scrivi('pacchetto', () => p.modificaRelazione(ref, listaTicket!, ids.pacchetto!, relazionePacchetto!));
        return { modificati, business, dettagli: { campi: modificati, ...(upd.stato ? { stato: nuovoStato } : {}), ...(upd.priorita !== undefined ? { priorita: nuovaPriorita } : {}) } };
      });
      if (fatti.modificati.length) await registra(c, 'ticket.modifica', ref, fatti.business, fatti.dettagli);
      return { modificati: fatti.modificati };
    };

  return {
    attivo,

    async elenco(ambito, f) {
      if (!attivo) return { totale: 0, ticket: [], vecchio: false };
      const p = portale!;
      return proteggi(async () => {
        const { righe, vecchio } = await caricaTicket(p, ambito, f.business);
        const tutte = ordina(filtra(righe, f), f.ordine);
        const limite = Math.min(f.limite ?? 50, PAGINA_MAX);
        const offset = f.offset ?? 0;
        const nomi = await idPacchetti(p);
        const pagina = tutte.slice(offset, offset + limite).map((r) => (r.v.pacchetto_id ? { ...r.v, pacchetto_nome: nomi.get(r.v.pacchetto_id) ?? r.v.pacchetto_nome } : r.v));
        return { totale: tutte.length, ticket: pagina, vecchio };
      });
    },

    async conteggiViste(ambito, chi, business) {
      const zero = { aperti: 0, da_prendere: 0, non_assegnati: 0, miei: 0, in_attesa: 0, sla_scaduti: 0, sla_a_rischio: 0, risolti_7g: 0 };
      if (!attivo) return zero;
      return proteggi(async () => {
        const { righe, c } = await caricaTicket(portale!, ambito, business);
        const out = { ...zero };
        for (const r of righe) {
          const v = r.v;
          const aperto = STATI_APERTI.includes(v.stato);
          if (aperto) {
            out.aperti++;
            if (v.assegnato_a === null) out.non_assegnati++;
            if (èAssegnatoA(r, chi)) out.miei++;
          }
          if (v.stato === 'aperto' && v.assegnato_a === null) out.da_prendere++;
          if (v.stato === 'in_attesa_cliente') out.in_attesa++;
          if (r.sla.scaduto) out.sla_scaduti++;
          if (r.sla.aRischio) out.sla_a_rischio++;
          if (STATI_CHIUSI.includes(v.stato) && r.chiusa !== null && c.adesso.getTime() - r.chiusa <= SETTE_GIORNI_MS) out.risolti_7g++;
        }
        return out;
      });
    },

    async dettaglio(ambito, ref) {
      if (!attivo) spento();
      const p = portale!;
      return proteggi(async () => {
        const { c, r, vecchio } = await ticketInAmbito(p, ambito, ref, false);
        const ids = c.campi.ids;
        // Cliente: nome dalla relazione, email dalla scheda cliente se è nell'ambito di chi chiede (altrimenti solo il nome).
        let cliente: { clickup_task_id: string; nome: string | null; email: string | null } | null = null;
        if (r.v.cliente_task_id) {
          cliente = { clickup_task_id: r.v.cliente_task_id, nome: r.v.cliente_nome, email: null };
          if (deps.ambitoClienti?.attivo) {
            try {
              const cl = await deps.ambitoClienti.clienteInAmbito(p, ambito, r.v.cliente_task_id, { voluti: ['email'], senzaAvvisi: true });
              const idMail = cl.campi.ids.email;
              cliente.email = idMail ? testoDi(cl.t.campi[idMail], 254) : null;
              cliente.nome = cliente.nome ?? testoDi(cl.t.nome);
            } catch (e) {
              if (!(e instanceof ErroreCrm)) throw e;
            }
          }
        }
        // Pacchetti del cliente e saldo (dalla cache dei ticket e dei pacchetti).
        let pacchettiCliente: PacchettoVista[] = [];
        let pacchetto: PacchettoVista | null = null;
        if (ids.pacchetto || r.v.cliente_task_id) {
          try {
            const { righe: tutti } = await caricaTicket(p, ambito);
            const pk = await caricaPacchetti(p, ambito, tutti, c);
            pacchettiCliente = r.v.cliente_task_id ? pk.righe.filter((x) => x.cliente_task_id === r.v.cliente_task_id && x.stato === 'attivo') : [];
            pacchetto = r.v.pacchetto_id ? (pk.righe.find((x) => x.id === r.v.pacchetto_id) ?? null) : null;
          } catch (e) {
            if (!guasto(e) && !(e instanceof ErroreClickUpNonDisponibile)) throw e;
          }
        }
        return { ...r.v, cliente_email: cliente?.email ?? null, cliente, pacchetti_cliente: pacchettiCliente, pacchetto, eventi: [] as never[], vecchio };
      });
    },

    async conversazione(ambito, ref) {
      if (!attivo) spento();
      const p = portale!;
      return proteggi(async () => {
        await ticketInAmbito(p, ambito, ref, false);
        const commenti = (await p.commenti(ref)).valore;
        const messaggi = commenti
          .map((m) => ({ id: m.id, autore: m.autore, testo: m.testo, quando: iso(m.data), interno: true as const, da: 'staff' as const }))
          .sort((a, b) => (a.quando ?? '').localeCompare(b.quando ?? ''));
        return { messaggi };
      });
    },

    async opzioni(ambito, conAssegnatari) {
      if (!attivo) return { assegnatari: [], business: [] };
      const p = portale!;
      return proteggi(async () => {
        // I membri del workspace (con le email) servono solo a chi può assegnare: agli altri non si legge nemmeno l'elenco.
        const [membri, attive] = await Promise.all([conAssegnatari ? p.membri().catch(() => [] as MembroClickUp[]) : Promise.resolve([] as MembroClickUp[]), businessAttivi(pool)]);
        const eff = businessEffettivi(ambito);
        return {
          assegnatari: membri.map((m) => ({ valore: m.email || m.nome, nome: m.nome || m.email })).filter((m) => m.valore),
          business: attive.filter((b) => eff === null || eff.includes(b)),
        };
      });
    },

    async crea(ambito, c, d) {
      if (!attivo) spento();
      const p = portale!;
      const oggetto = d.oggetto.trim();
      if (!oggetto) throw new ErroreCrm(400, 'serve l\'oggetto del ticket');
      if (oggetto.length > OGGETTO_MAX) throw new ErroreCrm(400, 'oggetto troppo lungo');
      if ((d.testo?.length ?? 0) > TESTO_MAX) throw new ErroreCrm(400, 'testo troppo lungo');
      const eff = businessEffettivi(ambito);
      if (eff !== null && !eff.includes(d.business)) throw new ErroreCrm(403, 'attività non consentita');
      const minuti = controllaMinuti(d.minuti_telefono);
      const stato = d.stato ?? 'aperto';
      const priorita = d.priorita ?? 'normale';
      const res = await proteggi(async () => {
        const cx = await contesto(p, ambito);
        if (!cx.attive.includes(d.business)) throw new ErroreCrm(422, 'attività non attiva', { codice: 'attivita_non_attiva' });
        campoScrivibile(cx, ['business']);
        const campoB = cx.campi.campi.business;
        const opzB = opzionePerNome(campoB, cx.nomi.get(d.business) ?? []);
        if (!opzB) throw new ErroreCrm(422, 'L\'attività non ha una voce nel campo Business di ClickUp', { codice: 'voce_business_mancante' });
        const piano = controllaPiano(cx, d.business, d.piano_sla);
        const adesso = cx.adesso;
        const sc = scadenzeDa(cx, d.business, adesso, priorita, stato, piano);
        const campi: NuovaTask['campi'] = [{ id: cx.campi.ids.business!, value: opzB }];
        if (piano) {
          campoScrivibile(cx, ['piano']);
          campi.push({ id: cx.campi.ids.piano!, value: opzionePiano(cx, piano) });
        }
        // Creato come aperto: lo SLA parte adesso e le scadenze si scrivono con data e ora (#145). Una bozza non ne ha: le avrà quando il portale la apre.
        if (sc.primaRisposta || sc.risoluzione) campoScrivibile(cx, ['scadRisposta', 'scadRisoluzione']);
        if (sc.primaRisposta) campi.push({ id: cx.campi.ids.scadRisposta!, value: sc.primaRisposta.getTime(), value_options: { time: true } });
        if (sc.risoluzione) campi.push({ id: cx.campi.ids.scadRisoluzione!, value: sc.risoluzione.getTime(), value_options: { time: true } });
        if (minuti !== null && minuti !== undefined) {
          campoScrivibile(cx, ['minuti']);
          campi.push({ id: cx.campi.ids.minuti!, value: minuti });
        }
        let clienteId: string | null = null;
        if (d.cliente_task_id) {
          campoScrivibile(cx, ['cliente']);
          if (!deps.ambitoClienti?.attivo) throw new ErroreCrm(422, 'Il CRM non è attivo: non si può collegare un cliente', { codice: 'crm_spento' });
          const cl = await deps.ambitoClienti.clienteInAmbito(p, ambito, d.cliente_task_id, { fresca: true, senzaAvvisi: true });
          if (cl.attivita !== undefined && cl.attivita !== d.business) throw new ErroreCrm(422, 'Il cliente è di un\'altra attività', { codice: 'cliente_altra_attivita' });
          clienteId = cl.t.id;
        }
        if (d.pacchetto_id) {
          campoScrivibile(cx, ['pacchetto']);
          await pacchettoValido(cx, ambito, d.pacchetto_id, clienteId, d.business);
        }
        const assegnatari = d.assegnato_a ? [risolviAssegnatario(cx, d.assegnato_a).id] : [];
        const nuova: NuovaTask = {
          nome: oggetto,
          descrizione: d.testo?.trim() ?? '',
          campi,
          stato: NOME_STATO_CLICKUP[stato],
          priorita: prioritaAClickUp(priorita),
          ...(assegnatari.length ? { assegnatari } : {}),
        };
        const ref = await scrivi('crea', () => p.crea(listaTicket!, nuova));
        const avvisi: string[] = [];
        // Le relazioni si scrivono dopo la creazione: se una fallisce il ticket esiste già e va riparato dalla scheda (non si crea un secondo ticket).
        for (const [codice, campo, target] of [
          ['cliente_non_collegato', cx.campi.ids.cliente, clienteId],
          ['pacchetto_non_collegato', cx.campi.ids.pacchetto, d.pacchetto_id ?? null],
        ] as const) {
          if (!target || !campo) continue;
          try {
            await scrivi('relazione', () => p.collegaRelazione(ref, listaTicket!, campo, target));
          } catch (e) {
            if (!(guasto(e) || e instanceof ErroreClickUpNonDisponibile || e instanceof ErroreCrm)) throw e;
            log.warn({ evento: 'ticket_relazione_non_scritta', codice }, 'Relazione del ticket non scritta');
            avvisi.push(codice);
          }
        }
        return { ref, avvisi, campiScritti: ['business', ...(piano ? ['piano'] : []), ...(sc.risoluzione ? ['scadenze'] : []), ...(minuti !== null && minuti !== undefined ? ['minuti'] : []), ...(clienteId ? ['cliente'] : []), ...(d.pacchetto_id ? ['pacchetto'] : [])] };
      });
      await registra(c, 'ticket.crea', res.ref, d.business, { campi: res.campiScritti, stato, priorita });
      return { ref: res.ref, avvisi: res.avvisi };
    },

    modifica,

    async commenta(ambito, c, ref, testo) {
      if (!attivo) spento();
      const p = portale!;
      const t = testo.trim();
      if (!t) throw new ErroreCrm(400, 'scrivi un messaggio');
      if (t.length > TESTO_MAX) throw new ErroreCrm(400, 'messaggio troppo lungo');
      const business = await proteggi(async () => {
        const { r } = await ticketInAmbito(p, ambito, ref, true);
        return r.v.business;
      });
      const id = await proteggi(() => scrivi('commento', () => p.commenta(ref, t)));
      await registra(c, 'ticket.commento', ref, business, { lunghezza: t.length });
      return { id };
    },

    async bulk(ambito, c, refs, m) {
      if (!attivo) spento();
      const uniche = [...new Set(refs)];
      if (!uniche.length || uniche.length > BULK_MAX) throw new ErroreCrm(400, `da 1 a ${BULK_MAX} ticket per volta`);
      if (modificaVuota(m)) throw nessunaModifica();
      const risultati: { ref: string; ok: boolean; errore?: string }[] = [];
      // Uno alla volta: una raffica parallela supererebbe il limite di richieste di ClickUp (#29).
      for (const ref of uniche) {
        try {
          await modifica(ambito, c, ref, m);
          risultati.push({ ref, ok: true });
        } catch (e) {
          if (e instanceof ErroreCrm) risultati.push({ ref, ok: false, errore: e.message });
          else throw e;
        }
      }
      return { risultati };
    },

    async pacchetti(ambito, f) {
      if (!attivo) return { totale: 0, pacchetti: [], vecchio: false };
      const p = portale!;
      return proteggi(async () => {
        const { righe: tickets, c } = await caricaTicket(p, ambito);
        const pk = await caricaPacchetti(p, ambito, tickets, c);
        const elenco = pk.righe
          .filter((x) => (!f.cliente || x.cliente_task_id === f.cliente) && (!f.soloAttivi || x.stato === 'attivo'))
          .sort((a, b) => a.nome.localeCompare(b.nome, 'it', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
        return { totale: elenco.length, pacchetti: elenco, vecchio: pk.vecchio };
      });
    },

    async pacchetto(ambito, id) {
      if (!attivo) spento();
      const p = portale!;
      return proteggi(async () => {
        const { righe: tickets, c } = await caricaTicket(p, ambito);
        const pk = await caricaPacchetti(p, ambito, tickets, c);
        const x = ID_TASK.test(id) ? pk.righe.find((y) => y.id === id) : undefined;
        if (!x) throw new ErroreCrm(404, 'pacchetto non trovato');
        return { ...x, ticket: tickets.filter((r) => r.v.pacchetto_id === id).map((r) => ({ ref: r.v.ref, oggetto: r.v.oggetto, minuti: r.v.minuti_telefono ?? 0 })) };
      });
    },

    async kpi(ambito, f) {
      const vuoto: KpiTicketClickUp = { da_prendere: 0, in_lavorazione: 0, in_attesa_cliente: 0, backlog: 0, backlog_urgenti: 0, eta_media_backlog_ore: null, sla_risposta_scaduti: 0, sla_risoluzione_scaduti: 0, arrivati: 0, risolti: 0, prima_risposta_media_ore: null, prima_risposta_mediana_ore: null, risoluzione_media_ore: null, sla_risposta_pct: null, sla_risoluzione_pct: null };
      if (!attivo) return { kpi: vuoto, distribuzioni: { per_fonte: [], per_priorita: [], per_categoria: [], per_assegnato: [], per_stato: [] } };
      return proteggi(async () => {
        const { righe, c } = await caricaTicket(portale!, ambito, f.business);
        const aperti = righe.filter((r) => STATI_APERTI.includes(r.v.stato));
        const arrivati = righe.filter((r) => r.creata >= f.da.getTime() && r.creata < f.a.getTime() && r.v.stato !== 'bozza');
        const risolti = righe.filter((r) => r.chiusa !== null && r.chiusa >= f.da.getTime() && r.chiusa < f.a.getTime());
        const conScadenza = risolti.filter((r) => r.v.scade_risoluzione !== null);
        const rispettati = conScadenza.filter((r) => r.chiusa! <= Date.parse(r.v.scade_risoluzione!));
        const kpi: KpiTicketClickUp = {
          da_prendere: righe.filter((r) => r.v.stato === 'aperto' && r.v.assegnato_a === null).length,
          in_lavorazione: righe.filter((r) => r.v.stato === 'in_lavorazione').length,
          in_attesa_cliente: righe.filter((r) => r.v.stato === 'in_attesa_cliente').length,
          backlog: aperti.length,
          backlog_urgenti: aperti.filter((r) => r.v.priorita === 'urgente' || r.v.priorita === 'alta').length,
          eta_media_backlog_ore: mediaOre(aperti.map((r) => c.adesso.getTime() - r.creata)),
          sla_risposta_scaduti: righe.filter((r) => r.sla.rispostaScaduta).length,
          sla_risoluzione_scaduti: righe.filter((r) => r.sla.risoluzioneScaduta).length,
          arrivati: arrivati.length,
          risolti: risolti.length,
          // La prima risposta non ha una data nei commenti interni: nessuna media né percentuale (nessun dato inventato).
          prima_risposta_media_ore: null,
          prima_risposta_mediana_ore: null,
          risoluzione_media_ore: mediaOre(risolti.map((r) => r.chiusa! - r.creata)),
          sla_risposta_pct: null,
          sla_risoluzione_pct: conScadenza.length ? Math.round((rispettati.length / conScadenza.length) * 1000) / 10 : null,
        };
        return {
          kpi,
          distribuzioni: {
            per_fonte: [],
            per_priorita: conta(aperti, (r) => r.v.priorita),
            per_categoria: [],
            per_assegnato: conta(aperti, (r) => r.v.assegnato_a ?? ''),
            per_stato: conta(righe.filter((r) => r.v.stato !== 'bozza'), (r) => r.v.stato),
          },
        };
      });
    },

    async kpiAssegnatari(ambito, f) {
      if (!attivo) return { assegnatari: [] };
      return proteggi(async () => {
        const { righe } = await caricaTicket(portale!, ambito, f.business);
        const m = new Map<string | null, { aperti: number; arrivati: number; risolti: number }>();
        const voce = (k: string | null) => m.get(k) ?? m.set(k, { aperti: 0, arrivati: 0, risolti: 0 }).get(k)!;
        for (const r of righe) {
          if (r.v.stato === 'bozza') continue;
          if (STATI_APERTI.includes(r.v.stato)) voce(r.v.assegnato_a).aperti++;
          if (r.creata >= f.da.getTime() && r.creata < f.a.getTime()) voce(r.v.assegnato_a).arrivati++;
          if (r.chiusa !== null && r.chiusa >= f.da.getTime() && r.chiusa < f.a.getTime()) voce(r.v.assegnato_a).risolti++;
        }
        return {
          assegnatari: [...m]
            .map(([assegnato_a, x]) => ({ assegnato_a, aperti_ora: x.aperti, risolti: x.risolti, arrivati: x.arrivati, prima_risposta_mediana_ore: null, sla_risposta_valutati: 0, sla_risposta_rispettati: 0, sla_risposta_pct: null }))
            .sort((a, b) => b.aperti_ora - a.aperti_ora || String(a.assegnato_a).localeCompare(String(b.assegnato_a))),
        };
      });
    },

    async perHome(ambito, business) {
      const vuoto = { n: 0, righe: [] as TicketVista[] };
      if (!attivo) return { ticket_da_prendere: vuoto, sla_scaduti: vuoto, sla_a_rischio: vuoto, n_unici: 0, per_stato: [], aperti: 0 };
      return proteggi(async () => {
        const { righe } = await caricaTicket(portale!, ambito, business);
        const gruppo = (sel: (r: Riga) => boolean): RigheHome => {
          const x = ordina(righe.filter(sel), 'scadenza');
          return { n: x.length, righe: x.slice(0, RIGHE_OGGI).map((r) => r.v) };
        };
        const daPrendere = (r: Riga) => r.v.stato === 'aperto' && r.v.assegnato_a === null;
        return {
          ticket_da_prendere: gruppo(daPrendere),
          sla_scaduti: gruppo((r) => r.sla.scaduto),
          sla_a_rischio: gruppo((r) => r.sla.aRischio),
          n_unici: righe.filter((r) => daPrendere(r) || r.sla.scaduto || r.sla.aRischio).length,
          per_stato: conta(righe.filter((r) => r.v.stato !== 'bozza'), (r) => r.v.stato),
          aperti: righe.filter((r) => STATI_APERTI.includes(r.v.stato)).length,
        };
      });
    },
  };
}

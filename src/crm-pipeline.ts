// CRM del portale, pipeline dei lead con backend interamente in ClickUp (#134, #143, #144). Due pipeline SEPARATE nella cartella CRM dello spazio P.Iva:
// "Lead-Outreach" e "pre-CLIENTI-B2B". Nessun dato di lead, di persone o di aziende nel DB, nei log, negli avvisi o su disco (#59, #74, #97): i lead si leggono
// e si scrivono in diretta su ClickUp con lo strato del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #29). Il solo accesso al DB è il registro
// operazioni (id della task e NOMI dei campi, mai valori) e l'elenco delle attività attive.
//
// Modello (tutto trovato per nome, #86):
// - le colonne del kanban sono gli STATI della lista, letti da ClickUp nell'ordine di ClickUp (mai nel codice): il tipo dello stato dice se il lead è aperto, concluso
//   (`done`) o chiuso (`closed`); lo stato di acquisizione ("acquisito" in entrambe le liste, #144, #147) è l'unico nome noto al codice;
// - stato = stato ClickUp (il cambio stato, anche trascinando, scrive lo stato); assegnatario = assegnatario nativo (membro del workspace);
// - Business (menu) = attività (id dello spazio, #73): un lead senza Business, con voce non traducibile o col campo non affidabile lo vede solo l'owner (fail closed, #4, #90);
// - valore della trattativa = campo "value" (valuta), promemoria = campo "data_followup" (data senza ora): se mancano o sono ambigui si spengono solo quelle funzioni;
// - tutti gli altri campi della lista (segmento, Comune, canale, ...) si mostrano e si modificano in modo generico, per tipo, da `campiLista`: se Elia ricrea le liste
//   (#143) il portale segue la nuova struttura senza modifiche al codice;
// - note = commenti della task; i valori (importi) li vede solo chi vede gli importi (`ambito.soldi`).
// "Converti in cliente" (#144) COPIA: crea la scheda in CLIENTI (stato "in lavorazione", doppioni #96/#98) con le regole di src/clienti-scrittura.ts; il lead resta nella
// sua lista, va nello stato di acquisizione e riceve il commento "Convertito in cliente il <data>", che è anche il segno dell'idempotenza.
import type { Config } from './config.js';
import type { Interrogabile } from './db.js';
import { ErroreClickUp, ErroreCodaClickUpPiena, type CampoLista, type MembroClickUp, type NuovaTask, type StatoLista, type TaskCrm, type TaskDettaglio, type ValoreCampo } from './clickup.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { CAMPI_LEAD_ATTESI, scopriCampiLista, type CampiListaRisolti, type ChiaveCampoLead } from './clickup-campi.js';
import { nomiDelleAttivita, norm, opzionePerNome, traduttoreDaNomi } from './business-clickup.js';
import { businessAttivi } from './business.js';
import { scriviAudit } from './audit.js';
import { ID_TASK } from './clienti-ambito.js';
import { guasto, nonTrovata, testoDi } from './clienti-documenti.js';
import { conLucchetti, type ClientiScrittura, type ContestoScrittura, type DatiCliente } from './clienti-scrittura.js';
import { normalizzaCampi } from './clienti-validazione.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';
import { businessEffettivi, type Ambito } from './sql.js';
import { giornoRomaDi, mezzanotteDi } from './ticket.js';

export type ChiavePipeline = 'outreach' | 'b2b';
export const CHIAVI_PIPELINE: readonly ChiavePipeline[] = ['outreach', 'b2b'];

/** Stato di acquisizione (#144, #147): "acquisito" in entrambe le liste. Sono le sole parole che il codice conosce degli stati: tutto il resto si legge da ClickUp. */
export const STATO_ACQUISIZIONE = 'acquisito';
/** Ripiego per robustezza: il vecchio nome di Lead-Outreach vale solo se la lista NON ha "acquisito". */
export const STATO_ACQUISIZIONE_RIPIEGO = 'contratto firmato';
/** Nome mostrato di ogni pipeline. */
export const PIPELINE_DEF: Record<ChiavePipeline, { nome: string; acquisizione: string[] }> = {
  outreach: { nome: 'Lead-Outreach', acquisizione: [STATO_ACQUISIZIONE] },
  b2b: { nome: 'Pre-clienti B2B', acquisizione: [STATO_ACQUISIZIONE] },
};
/** Campi tecnici delle liste (import da Tally, collegamenti): restano in ClickUp ma il portale non li mostra né li scrive (#146.4). Confronto per nome normalizzato. */
export const CAMPI_TECNICI_NASCOSTI = ['Respondent ID', 'lead_id', 'link_q_b2b', 'lead_w', 'AREA'];
const TECNICI_NORM = new Set(CAMPI_TECNICI_NASCOSTI.map(norm));
const èTecnico = (nome: string): boolean => TECNICI_NORM.has(norm(nome));

/** `aperto` = in lavorazione; `vinto` = stato di acquisizione; `perso` = concluso senza acquisizione (rifiutato, non idoneo); `escluso` = chiuso (escluso, archiviato). */
export type Categoria = 'aperto' | 'vinto' | 'perso' | 'escluso';

const OGGETTO_NOTA_MAX = 4000;
const NOME_MAX = 200;
const TESTO_CAMPO_MAX = 4000;
const PAGINA_MAX = 500;
const GIORNI_PROSSIMI = 7;
const MARCATORE_CONVERSIONE = 'Convertito in cliente il ';
const CONVERSIONE_RAM_MS = 60 * 60_000;
const VALORE_MAX = 1_000_000_000;
const TIPI_VISIBILI = ['short_text', 'text', 'number', 'currency', 'date', 'drop_down', 'email', 'phone', 'url', 'checkbox'];
const RE_GIORNO = /^\d{4}-\d{2}-\d{2}$/;
const CONTROLLO = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CONTROLLO_TESTO = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/;

// ------------------------------------------------------------------ tipi di risposta

export interface StatoPipeline {
  nome: string;
  tipo: string;
  colore: string | null;
  categoria: Categoria;
}
export interface InfoPipeline {
  chiave: ChiavePipeline;
  nome: string;
  /** Colonne del kanban, nell'ordine di ClickUp. */
  stati: StatoPipeline[];
  /** Nome esatto dello stato di acquisizione in questa lista, o null se manca (la conversione allora non funziona). */
  stato_acquisizione: string | null;
  /** Vero se ClickUp non ha dato gli stati della lista e si sono dedotti da quelli dei lead (colonne vuote assenti). */
  stati_derivati: boolean;
  /** Quali funzioni hanno il loro campo in ClickUp (trovato per nome, senza dubbi). */
  funzioni: { valore: boolean; followup: boolean; email: boolean; telefono: boolean };
  /** Attività che chi chiede può scegliere per un lead nuovo, con la voce del campo Business. */
  business: { id: string; nome: string }[];
}
export interface LeadVista {
  /** Id della task ClickUp: è il riferimento del lead nelle rotte. */
  id: string;
  pipeline: ChiavePipeline;
  nome: string;
  stato: string;
  stato_tipo: string;
  categoria: Categoria;
  /** Id dello spazio (attività) tradotto dalla voce Business; null se non traducibile (lo vede solo l'owner). */
  business: string | null;
  business_nome: string | null;
  /** Valore della trattativa; null se non c'è, se il campo non è affidabile o se chi chiede non vede gli importi. */
  valore: number | null;
  /** Giorno del promemoria (AAAA-MM-GG, giorno di Roma). */
  followup: string | null;
  followup_scaduto: boolean;
  followup_oggi: boolean;
  assegnato_a: string | null;
  creato_il: string | null;
  aggiornato_il: string | null;
}
export interface CampoLead {
  id: string;
  nome: string;
  tipo: string;
  valore: string | number | boolean | null;
  /** Solo menu a tendina: voci scelte da ClickUp e id della voce attuale. */
  opzioni?: { id: string; nome: string }[];
  opzione_id?: string | null;
  /** Significato noto al servizio, se il campo è uno di quelli con una funzione. */
  ruolo?: 'valore' | 'followup' | 'email' | 'telefono';
}
export interface LeadDettaglio extends LeadVista {
  campi: CampoLead[];
  contatto: { email: string | null; telefono: string | null };
  /** Vero se la conversione si può fare (lead aperto o già nello stato di acquisizione, non perso né chiuso; stato di acquisizione presente; l'essere già convertito si sa solo provando: 409 `gia_convertito`). */
  convertibile: boolean;
  vecchio: boolean;
}
export interface NotaLead {
  id: string;
  autore: string;
  testo: string;
  quando: string | null;
}
export interface RiepilogoStato {
  pipeline: ChiavePipeline;
  stato: string;
  categoria: Categoria;
  n: number;
  valore: number | null;
}

export interface FiltroLead {
  /** Identità di chi chiede (email o nome utente): serve a "assegnati a me". */
  chi: string;
  pipeline?: ChiavePipeline[];
  business?: string[];
  stati?: string[];
  /** Testo cercato nel nome del lead (almeno 2 caratteri utili). Mai salvato né registrato. */
  q?: string;
  assegnato?: string;
  /** Con `true` anche i lead conclusi o chiusi; di default solo quelli aperti. */
  chiusi?: boolean;
  /** Solo promemoria scaduti. */
  scaduti?: boolean;
  ordine?: 'followup' | 'recenti' | 'nome' | 'valore';
  limite?: number;
  offset?: number;
}
export interface NuovoLead {
  pipeline: ChiavePipeline;
  nome: string;
  /** Id dello spazio (attività). */
  business: string;
  stato?: string;
  assegnato_a?: string | null;
  valore?: number | null;
  followup?: string | null;
  campi?: Record<string, string | number | boolean | null>;
}
export interface ModificaLead {
  nome?: string;
  stato?: string;
  /** Email o nome utente di un membro del workspace ClickUp; null toglie l'assegnatario. */
  assegnato_a?: string | null;
  /** Id dello spazio (attività): solo l'owner, con accesso recente. */
  business?: string;
  valore?: number | null;
  /** AAAA-MM-GG, o null per togliere il promemoria. */
  followup?: string | null;
  /** Altri campi della lista, per id del campo (come li dà il dettaglio). */
  campi?: Record<string, string | number | boolean | null>;
}
export interface EsitoConversione {
  cliente_task_id: string;
  stato: string;
  /** Nomi dei campi del lead non copiati perché il valore non era valido (dati storici non conformi): mai i valori. */
  scartati: string[];
}
export interface DestinatarioLead {
  id: string;
  email: string | null;
  business: string | null;
}

export interface ServizioPipeline {
  /** Vero se il CRM è acceso (ClickUp e liste dei lead configurati); spento: elenchi vuoti e rotte 501. */
  readonly attivo: boolean;
  pipeline(ambito: Ambito): Promise<{ pipeline: InfoPipeline[]; assegnatari: { valore: string; nome: string }[] }>;
  elenco(ambito: Ambito, f: FiltroLead): Promise<{ totale: number; lead: LeadVista[]; per_stato: RiepilogoStato[]; vecchio: boolean }>;
  dettaglio(ambito: Ambito, id: string): Promise<LeadDettaglio>;
  crea(ambito: Ambito, c: ContestoScrittura, d: NuovoLead): Promise<{ id: string }>;
  modifica(ambito: Ambito, c: ContestoScrittura, id: string, m: ModificaLead): Promise<{ modificati: string[] }>;
  note(ambito: Ambito, id: string): Promise<{ note: NotaLead[] }>;
  aggiungiNota(ambito: Ambito, c: ContestoScrittura, id: string, testo: string): Promise<{ id: string }>;
  converti(ambito: Ambito, c: ContestoScrittura, id: string, o: { business?: string }): Promise<EsitoConversione>;
  daFare(ambito: Ambito, f: { chi: string; business?: string[]; pipeline?: ChiavePipeline[]; assegnato?: string; soloConteggio?: boolean }): Promise<{ scaduti: LeadVista[]; oggi: LeadVista[]; prossimi: LeadVista[]; n_scaduti: number; n_oggi: number; n_prossimi: number; vecchio: boolean }>;
  statistiche(ambito: Ambito, f: { business?: string[]; pipeline?: ChiavePipeline[] }): Promise<StatisticheCrm>;
  /** Email del lead per l'invio singolo (letta adesso da ClickUp, mai salvata); 404 fuori ambito. */
  destinatario(ambito: Ambito, id: string): Promise<DestinatarioLead>;
}
export interface StatisticheCrm {
  pipeline: StatisticaPipeline[];
  totale: Omit<StatisticaPipeline, 'chiave' | 'nome' | 'per_stato'>;
  vecchio: boolean;
}
export interface StatisticaPipeline {
  chiave: ChiavePipeline;
  nome: string;
  lead: number;
  aperti: { n: number; valore: number | null };
  vinti: { n: number; valore: number | null };
  persi: { n: number; valore: number | null };
  esclusi: { n: number };
  /** Vinti su vinti più persi, in percentuale con un decimale; null se nessun lead è concluso. */
  tasso_conversione: number | null;
  /** Vinti su tutti i lead non esclusi, in percentuale con un decimale; null se non ce ne sono. */
  tasso_su_lead: number | null;
  per_stato: RiepilogoStato[];
}

export interface DepsPipeline {
  /** Registro operazioni e attività attive. */
  pool: Interrogabile;
  /** Senza strato ClickUp (non configurato) il CRM dei lead resta spento. */
  portale?: PortaleClickUp;
  cfg: Pick<Config, 'clickup' | 'pipelineCrm'>;
  /** Per la conversione: creazione dei clienti con le regole e i controlli dei doppioni di sempre. */
  clienti?: Pick<ClientiScrittura, 'creaCliente'>;
  /** Solo codici, nomi di campi e id: mai valori. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void };
  /** Solo per le prove. */
  ora?: () => Date;
}

// ------------------------------------------------------------------ utilità

interface PipelineCtx {
  chiave: ChiavePipeline;
  lista: string;
  campi: CampiListaRisolti<ChiaveCampoLead>;
  tutti: CampoLista[];
  stati: StatoPipeline[];
  statiDerivati: boolean;
  acquisizione: string | null;
  /** Nomi (norm) dello stato di acquisizione di questa lista: "acquisito", o il ripiego se la lista non ha "acquisito". */
  nomiAcq: string[];
}
interface Ctx {
  p: PortaleClickUp;
  pipelines: PipelineCtx[];
  traduci: (voce: string) => string | undefined;
  nomi: Map<string, string[]>;
  attive: string[];
  membri: MembroClickUp[];
  adesso: Date;
  oggi: string;
}
interface Riga {
  v: LeadVista;
  pc: PipelineCtx;
  modificata: number;
  assegnatiId: string[];
  assegnatiTesto: string[];
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const giornoDaCampo = (v: string | string[] | null | undefined): string | null => {
  if (typeof v !== 'string') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? giornoRomaDi(new Date(n)) : null;
};
const numeroDaCampo = (v: string | string[] | null | undefined): number | null => {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const giornoValido = (s: string): boolean => {
  if (!RE_GIORNO.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number) as [number, number, number];
  const r = new Date(Date.UTC(y, m - 1, d));
  return r.getUTCFullYear() === y && r.getUTCMonth() === m - 1 && r.getUTCDate() === d;
};
const aggiungiGiorni = (giorno: string, n: number): string => {
  const [y, m, d] = giorno.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const centesimi = (n: number) => Math.round(n * 100);
const euro = (c: number) => c / 100;
const identita = (chi: string) => chi.trim().toLowerCase();

/** Categoria di uno stato: il nome di acquisizione prima del tipo (un nome noto vale più del tipo che ClickUp gli ha dato). */
export function categoriaStato(nome: string, tipo: string, acquisizione: string[]): Categoria {
  if (acquisizione.map(norm).includes(norm(nome))) return 'vinto';
  if (tipo === 'closed') return 'escluso';
  if (tipo === 'done') return 'perso';
  return 'aperto';
}

export function creaServizioPipeline(deps: DepsPipeline): ServizioPipeline {
  const { pool, portale, cfg, log } = deps;
  const liste: Record<ChiavePipeline, string | undefined> = { outreach: cfg.pipelineCrm?.listaOutreach, b2b: cfg.pipelineCrm?.listaPreclienti };
  const attivo = Boolean(portale && cfg.clickup && liste.outreach && liste.b2b);
  const ora = deps.ora ?? (() => new Date());
  const avvisati = new Set<string>();
  const avvisa = (codice: string, dettaglio: Record<string, string | number>) => {
    const chiave = `${codice}:${JSON.stringify(dettaglio)}`;
    if (avvisati.has(chiave)) return;
    avvisati.add(chiave);
    log.warn({ evento: `crm_pipeline_${codice}`, ...dettaglio }, 'CRM pipeline: configurazione di ClickUp da controllare');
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
        log.warn({ evento: 'crm_pipeline_valore_rifiutato', operazione, status: 400 }, 'ClickUp ha rifiutato un valore');
        throw new ErroreCrm(422, 'ClickUp ha rifiutato uno dei valori: controlla i dati e riprova', { codice: 'valore_rifiutato' });
      }
      if (e instanceof ErroreClickUp && e.status === 404) throw nonTrovato();
      throw e;
    }
  };
  const nonTrovato = () => new ErroreCrm(404, 'lead non trovato');
  const registra = async (c: ContestoScrittura, azione: string, oggetto: string, business: string | null, dettagli: Record<string, unknown>) => {
    try {
      await scriviAudit(pool, { chi: c.sub, ruolo: c.ruoli, rete: c.rete, azione, oggetto, business, dettagli });
    } catch (e) {
      log.error({ evento: 'crm_pipeline_audit_non_scritto', azione, pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
  };
  const spento = (): never => {
    throw nonDisponibile();
  };
  const soloOwner = (a: Ambito) => a.business === null;
  /** `eff` null = nessun limite (owner senza filtro). Con un limite, un lead senza attività riconosciuta non passa mai (#90). */
  const ammesso = (eff: string[] | null, attivita: string | undefined) => eff === null || (attivita !== undefined && eff.includes(attivita));

  // ---------------------------------------------------------- contesto di una richiesta
  const caricaPipeline = async (p: PortaleClickUp, chiave: ChiavePipeline): Promise<PipelineCtx> => {
    const lista = liste[chiave]!;
    const tutti = await p.campiLista(lista);
    const campi = await scopriCampiLista({ campiLista: async () => tutti }, lista, CAMPI_LEAD_ATTESI);
    // Un campo mancante spegne solo la sua funzione; l'avviso dice quale campo e di quale lista, una volta (mai valori).
    for (const s of campi.scartati) if (['business', 'valore', 'followup', 'email'].includes(s.campo) || (s.campo === 'telefono' && !campi.ids.cellulare)) avvisa('campo_ignorato', { pipeline: chiave, campo: s.campo, motivo: s.motivo });
    let stati: StatoLista[] = await p.statiLista(lista);
    let derivati = false;
    if (!stati.length) {
      // ClickUp non ha dato gli stati della lista: si deducono da quelli dei lead (ordine di comparsa), colonne vuote escluse.
      derivati = true;
      avvisa('stati_derivati', { pipeline: chiave });
      const visti = new Map<string, StatoLista>();
      for (const t of (await p.elenco(lista)).valore) if (t.stato.nome && !visti.has(t.stato.nome)) visti.set(t.stato.nome, { nome: t.stato.nome, tipo: t.stato.tipo, ordine: visti.size, colore: null });
      stati = [...visti.values()];
    }
    const nomi = stati.map((s) => norm(s.nome));
    const nomiAcq = nomi.includes(norm(STATO_ACQUISIZIONE)) ? PIPELINE_DEF[chiave].acquisizione : nomi.includes(norm(STATO_ACQUISIZIONE_RIPIEGO)) ? [STATO_ACQUISIZIONE_RIPIEGO] : PIPELINE_DEF[chiave].acquisizione;
    const vista: StatoPipeline[] = stati.map((s) => ({ nome: s.nome, tipo: s.tipo, colore: s.colore, categoria: categoriaStato(s.nome, s.tipo, nomiAcq) }));
    const acq = vista.find((s) => s.categoria === 'vinto')?.nome ?? null;
    return { chiave, lista, campi, tutti, stati: vista, statiDerivati: derivati, acquisizione: acq, nomiAcq };
  };
  const contesto = async (p: PortaleClickUp, ambito: Ambito, chiavi: readonly ChiavePipeline[] = CHIAVI_PIPELINE): Promise<Ctx> => {
    const pipelines: PipelineCtx[] = [];
    for (const k of chiavi) pipelines.push(await caricaPipeline(p, k));
    const [attive, membri] = await Promise.all([
      businessAttivi(pool),
      p.membri().catch((e: unknown) => {
        // Senza l'elenco dei membri si mostra il nome utente scritto nella task; i guasti veri si vedono dalle altre letture.
        if (guasto(e) || e instanceof ErroreClickUpNonDisponibile) return [] as MembroClickUp[];
        throw e;
      }),
    ]);
    const candidati = [...new Set([...attive, ...(ambito.business ?? [])])];
    const nomi = await nomiDelleAttivita(p, candidati);
    const adesso = ora();
    return { p, pipelines, traduci: traduttoreDaNomi(nomi), nomi, attive, membri, adesso, oggi: giornoRomaDi(adesso) };
  };

  const voceDi = (t: TaskCrm, pc: PipelineCtx): string | null => {
    const id = pc.campi.ids.business;
    const v = id ? t.campi[id] : null;
    return typeof v === 'string' ? testoDi(v, 100) : null;
  };
  const etichettaMembro = (t: TaskCrm, c: Ctx): string | null => {
    const m = t.assegnatiId?.[0] ? c.membri.find((x) => x.id === t.assegnatiId![0]) : undefined;
    return m ? m.email || m.nome || null : (t.assegnati[0] ?? null);
  };

  const riga = (t: TaskCrm, pc: PipelineCtx, c: Ctx, ambito: Ambito): Riga => {
    const ids = pc.campi.ids;
    const voce = voceDi(t, pc);
    const business = voce ? c.traduci(voce) : undefined;
    const stato = pc.stati.find((s) => s.nome === t.stato.nome);
    const categoria = stato?.categoria ?? categoriaStato(t.stato.nome, t.stato.tipo, pc.nomiAcq);
    const followup = ids.followup ? giornoDaCampo(t.campi[ids.followup]) : null;
    const aperto = categoria === 'aperto';
    const valore = ambito.soldi && ids.valore ? numeroDaCampo(t.campi[ids.valore]) : null;
    const assIds = t.assegnatiId ?? [];
    const membro = assIds[0] ? c.membri.find((m) => m.id === assIds[0]) : undefined;
    return {
      pc,
      modificata: (t.modificata ?? t.creata ?? new Date(0)).getTime(),
      assegnatiId: assIds,
      assegnatiTesto: [...t.assegnati, ...(membro ? [membro.email, membro.nome] : [])].map((x) => x.toLowerCase()).filter(Boolean),
      v: {
        id: t.id,
        pipeline: pc.chiave,
        nome: testoDi(t.nome, NOME_MAX) ?? '(senza nome)',
        stato: t.stato.nome,
        stato_tipo: t.stato.tipo,
        categoria,
        business: business ?? null,
        business_nome: voce,
        valore,
        followup,
        followup_scaduto: aperto && followup !== null && followup < c.oggi,
        followup_oggi: aperto && followup === c.oggi,
        assegnato_a: etichettaMembro(t, c),
        creato_il: iso(t.creata),
        aggiornato_il: iso(t.modificata),
      },
    };
  };

  /** Tutti i lead delle pipeline chieste nell'ambito, con la regola di visibilità (un lead senza attività riconosciuta solo all'owner). */
  const caricaLead = async (p: PortaleClickUp, ambito: Ambito, o: { pipeline?: ChiavePipeline[]; business?: string[] } = {}) => {
    const chiavi = o.pipeline?.length ? o.pipeline : CHIAVI_PIPELINE;
    const c = await contesto(p, ambito, chiavi);
    const eff = businessEffettivi(ambito, o.business);
    const righe: Riga[] = [];
    let vecchio = false;
    for (const pc of c.pipelines) {
      const letto = await p.elenco(pc.lista);
      vecchio = vecchio || letto.vecchio;
      for (const t of letto.valore) {
        if (t.parent || t.archiviata) continue;
        const r = riga(t, pc, c, ambito);
        if (ammesso(eff, r.v.business ?? undefined)) righe.push(r);
      }
    }
    return { righe, c, vecchio };
  };

  const riepilogo = (righe: Riga[], c: Ctx, ambito: Ambito): RiepilogoStato[] => {
    const out: RiepilogoStato[] = [];
    for (const pc of c.pipelines) {
      const valoreOk = Boolean(ambito.soldi && pc.campi.ids.valore);
      for (const s of pc.stati) {
        const dello = righe.filter((r) => r.pc.chiave === pc.chiave && r.v.stato === s.nome);
        out.push({ pipeline: pc.chiave, stato: s.nome, categoria: s.categoria, n: dello.length, valore: valoreOk ? euro(dello.reduce((x, r) => x + centesimi(r.v.valore ?? 0), 0)) : null });
      }
      // Lead in uno stato che la lista non ha più (stato tolto dopo): contano comunque, in coda.
      const noti = new Set(pc.stati.map((s) => s.nome));
      const orfani = new Map<string, Riga[]>();
      for (const r of righe) if (r.pc.chiave === pc.chiave && !noti.has(r.v.stato)) orfani.set(r.v.stato, [...(orfani.get(r.v.stato) ?? []), r]);
      for (const [stato, rr] of orfani) out.push({ pipeline: pc.chiave, stato, categoria: rr[0]!.v.categoria, n: rr.length, valore: valoreOk ? euro(rr.reduce((x, r) => x + centesimi(r.v.valore ?? 0), 0)) : null });
    }
    return out;
  };

  const ordina = (righe: Riga[], ordine: FiltroLead['ordine']): Riga[] => {
    const per = (a: Riga, b: Riga) => a.v.id.localeCompare(b.v.id);
    const copia = [...righe];
    switch (ordine) {
      case 'recenti':
        return copia.sort((a, b) => b.modificata - a.modificata || per(a, b));
      case 'nome':
        return copia.sort((a, b) => a.v.nome.localeCompare(b.v.nome, 'it', { sensitivity: 'base' }) || per(a, b));
      case 'valore':
        return copia.sort((a, b) => (b.v.valore ?? -1) - (a.v.valore ?? -1) || a.v.nome.localeCompare(b.v.nome, 'it', { sensitivity: 'base' }) || per(a, b));
      default:
        return copia.sort((a, b) => Number(a.v.followup === null) - Number(b.v.followup === null) || (a.v.followup ?? '').localeCompare(b.v.followup ?? '') || a.v.nome.localeCompare(b.v.nome, 'it', { sensitivity: 'base' }) || per(a, b));
    }
  };

  const èAssegnatoA = (r: Riga, chi: string) => {
    const x = identita(chi);
    return x !== '' && r.assegnatiTesto.includes(x);
  };

  // ---------------------------------------------------------- un lead nell'ambito
  const leadInAmbito = async (p: PortaleClickUp, ambito: Ambito, id: string, fresca: boolean): Promise<{ t: TaskDettaglio; pc: PipelineCtx; c: Ctx; r: Riga; vecchio: boolean }> => {
    if (!ID_TASK.test(id)) throw nonTrovato();
    let letto;
    try {
      letto = await (fresca ? p.taskFresca(id) : p.task(id));
    } catch (e) {
      if (nonTrovata(e)) throw nonTrovato();
      throw e;
    }
    const t = letto.valore;
    const chiave = CHIAVI_PIPELINE.find((k) => liste[k] === String(t.lista ?? ''));
    // Solo i lead delle due liste: né un cliente, né un ticket, né una subtask o una task archiviata (stessa risposta per ogni caso negativo).
    if (!chiave || t.parent || t.archiviata) throw nonTrovato();
    const c = await contesto(p, ambito, [chiave]);
    const pc = c.pipelines[0]!;
    const r = riga(t, pc, c, ambito);
    if (!ammesso(businessEffettivi(ambito), r.v.business ?? undefined)) throw nonTrovato();
    return { t, pc, c, r, vecchio: letto.vecchio };
  };

  /** Fail closed: un campo che si vuole scrivere deve essere affidabile (trovato per nome, senza dubbi). Altrimenti 422 e un solo avviso per campo. */
  const campoScrivibile = (pc: PipelineCtx, chiavi: ChiaveCampoLead[]) => {
    const manca = chiavi.filter((k) => !pc.campi.ids[k]);
    if (manca.length) {
      for (const k of manca) avvisa('campo_non_scrivibile', { pipeline: pc.chiave, campo: k, motivo: pc.campi.scartati.find((x) => x.campo === k)?.motivo ?? 'mancante' });
      throw new ErroreCrm(422, 'Non si può salvare: un campo del lead non è configurato in modo chiaro in ClickUp (manca, è doppio o ha un tipo diverso dal previsto).', { codice: 'campo_non_scrivibile', campi: manca });
    }
  };
  const risolviAssegnatario = (c: Ctx, valore: string): MembroClickUp => {
    const x = identita(valore);
    const m = c.membri.find((y) => y.email.toLowerCase() === x || y.nome.toLowerCase() === x);
    if (!m) throw new ErroreCrm(422, 'Nessun utente di ClickUp corrisponde a questo assegnatario', { codice: 'assegnatario_sconosciuto' });
    return m;
  };
  const statoValido = (pc: PipelineCtx, nome: string): StatoPipeline => {
    const s = pc.stati.find((x) => norm(x.nome) === norm(nome));
    if (!s) throw new ErroreCrm(422, 'Lo stato scelto non esiste in questa pipeline', { codice: 'stato_sconosciuto' });
    return s;
  };
  const opzioneBusiness = (pc: PipelineCtx, c: Ctx, ambito: Ambito, business: string): string => {
    if (!(businessEffettivi(ambito, [business]) ?? []).includes(business)) throw new ErroreCrm(403, 'attività non consentita');
    if (!c.attive.includes(business)) throw new ErroreCrm(400, 'L’attività scelta non è valida', { campo: 'business' });
    campoScrivibile(pc, ['business']);
    const opz = opzionePerNome(pc.campi.campi.business, c.nomi.get(business) ?? []);
    if (!opz) {
      avvisa('voce_business_mancante', { pipeline: pc.chiave });
      throw new ErroreCrm(422, 'L’attività scelta non ha una voce corrispondente nel campo Business di ClickUp', { codice: 'voce_business_mancante' });
    }
    return opz;
  };

  // ---------------------------------------------------------- valori dei campi
  /** Valore di un campo come lo mostra il portale (il dato di ClickUp già normalizzato in testo da `taskCrm`). */
  const valoreVista = (campo: CampoLista, t: TaskCrm): string | number | boolean | null => {
    const raw = t.campi[campo.id];
    if (typeof raw !== 'string' || raw === '') return null;
    switch (campo.type) {
      case 'date':
        return giornoDaCampo(raw);
      case 'number':
      case 'currency':
        return numeroDaCampo(raw);
      case 'checkbox':
        return raw === 'true';
      default:
        return testoDi(raw, TESTO_CAMPO_MAX);
    }
  };
  const errCampo = (campo: CampoLista, msg: string) => new ErroreCrm(400, `${msg}: ${campo.name}`, { campo: campo.id });
  /** Dal valore ricevuto al valore da scrivere in ClickUp e a quello che si rileggerà (per capire se è cambiato). I messaggi non citano mai il valore. */
  const prepara = (campo: CampoLista, v: unknown): { scrivi: ValoreCampo | null; opzioni?: { time: boolean }; vista: string | number | boolean | null } => {
    if (v === null || (typeof v === 'string' && v.trim() === '')) return { scrivi: null, vista: null };
    switch (campo.type) {
      case 'short_text':
      case 'text': {
        if (typeof v !== 'string') throw errCampo(campo, 'Serve un testo');
        const t = campo.type === 'text' ? v.replace(/\r\n?/g, '\n').trim() : v.trim();
        if ((campo.type === 'text' ? CONTROLLO_TESTO : CONTROLLO).test(t)) throw errCampo(campo, 'Il testo contiene caratteri non ammessi');
        if (t.length > (campo.type === 'text' ? TESTO_CAMPO_MAX : 500)) throw errCampo(campo, 'Il testo è troppo lungo');
        return { scrivi: t, vista: t };
      }
      case 'number':
      case 'currency': {
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > VALORE_MAX) throw errCampo(campo, 'Serve un numero valido');
        const n = Math.round(v * 100) / 100;
        return { scrivi: n, vista: n };
      }
      case 'date': {
        if (typeof v !== 'string' || !giornoValido(v)) throw errCampo(campo, 'Serve una data (AAAA-MM-GG)');
        return { scrivi: mezzanotteDi(v).getTime(), opzioni: { time: false }, vista: v };
      }
      case 'drop_down': {
        const o = typeof v === 'string' ? campo.options.find((x) => x.id === v) : undefined;
        if (!o) throw errCampo(campo, 'Voce non valida');
        return { scrivi: o.id, vista: o.name };
      }
      case 'email': {
        if (typeof v !== 'string') throw errCampo(campo, 'Serve un indirizzo email');
        try {
          const n = normalizzaCampi<'email'>({ email: v }, { creazione: false, nonSvuotabili: [] }).email;
          return { scrivi: n!, vista: n! };
        } catch {
          throw errCampo(campo, 'Indirizzo email non valido');
        }
      }
      case 'phone': {
        if (typeof v !== 'string') throw errCampo(campo, 'Serve un telefono');
        try {
          const n = normalizzaCampi<'telefono'>({ telefono: v }, { creazione: false, nonSvuotabili: [] }).telefono;
          return { scrivi: n!, vista: n! };
        } catch {
          throw errCampo(campo, 'Telefono non valido: serve il prefisso internazionale (+39…)');
        }
      }
      case 'url': {
        if (typeof v !== 'string') throw errCampo(campo, 'Serve un indirizzo web');
        const t = v.trim();
        let ok = t.length <= 500 && !CONTROLLO.test(t);
        if (ok) {
          try {
            ok = ['http:', 'https:'].includes(new URL(t).protocol);
          } catch {
            ok = false;
          }
        }
        if (!ok) throw errCampo(campo, 'Indirizzo web non valido');
        return { scrivi: t, vista: t };
      }
      case 'checkbox': {
        if (typeof v !== 'boolean') throw errCampo(campo, 'Serve vero o falso');
        return { scrivi: v, vista: v };
      }
      default:
        throw errCampo(campo, 'Campo non modificabile');
    }
  };

  /** Scritture richieste su campi della lista (valore, promemoria e campi generici) già controllate: ogni campo scrivibile e ogni valore valido PRIMA di scrivere qualcosa. */
  interface ScritturaCampo {
    campo: CampoLista;
    scrivi: ValoreCampo | null;
    opzioni?: { time: boolean };
  }
  const pianificaCampi = (pc: PipelineCtx, t: TaskCrm, m: { valore?: number | null; followup?: string | null; campi?: Record<string, string | number | boolean | null> }, ambito: Ambito): ScritturaCampo[] => {
    const richieste = new Map<string, unknown>();
    if (m.valore !== undefined) {
      if (!ambito.soldi) throw new ErroreCrm(403, 'il tuo ruolo non può modificare il valore della trattativa');
      campoScrivibile(pc, ['valore']);
      richieste.set(pc.campi.ids.valore!, m.valore);
    }
    if (m.followup !== undefined) {
      campoScrivibile(pc, ['followup']);
      richieste.set(pc.campi.ids.followup!, m.followup);
    }
    for (const [id, v] of Object.entries(m.campi ?? {})) richieste.set(id, v);
    const out: ScritturaCampo[] = [];
    for (const [id, v] of richieste) {
      const campo = pc.tutti.find((x) => x.id === id);
      // Solo campi della lista, di un tipo che si sa scrivere; il Business ha il suo percorso (solo owner, accesso recente) e il valore è nascosto a chi non vede gli importi.
      if (!campo || !TIPI_VISIBILI.includes(campo.type) || èTecnico(campo.name) || id === pc.campi.ids.business || (id === pc.campi.ids.valore && !ambito.soldi)) throw new ErroreCrm(400, 'Campo non modificabile', { campo: id });
      const p = prepara(campo, v);
      if (p.vista === (valoreVista(campo, t) ?? null)) continue;
      out.push({ campo, scrivi: p.scrivi, opzioni: p.opzioni });
    }
    return out;
  };

  // ---------------------------------------------------------- dettaglio
  const campiDettaglio = (pc: PipelineCtx, t: TaskCrm, ambito: Ambito): CampoLead[] => {
    const ids = pc.campi.ids;
    const ruoloDi = (id: string): CampoLead['ruolo'] =>
      id === ids.valore ? 'valore' : id === ids.followup ? 'followup' : id === ids.email ? 'email' : id === ids.telefono || (!ids.telefono && id === ids.cellulare) ? 'telefono' : undefined;
    return pc.tutti
      .filter((x) => TIPI_VISIBILI.includes(x.type) && !èTecnico(x.name) && x.id !== ids.business && !(x.id === ids.valore && !ambito.soldi))
      .map((x) => {
        const valore = valoreVista(x, t);
        const ruolo = ruoloDi(x.id);
        return {
          id: x.id,
          nome: x.name,
          tipo: x.type,
          valore,
          ...(x.type === 'drop_down' ? { opzioni: x.options.map((o) => ({ id: o.id, nome: o.name })), opzione_id: typeof valore === 'string' ? (x.options.find((o) => o.name === valore)?.id ?? null) : null } : {}),
          ...(ruolo ? { ruolo } : {}),
        };
      });
  };
  const contattoDi = (pc: PipelineCtx, t: TaskCrm): { email: string | null; telefono: string | null } => {
    const ids = pc.campi.ids;
    const txt = (id?: string) => (id && typeof t.campi[id] === 'string' ? testoDi(t.campi[id] as string, 254) : null);
    return { email: txt(ids.email), telefono: txt(ids.telefono) ?? txt(ids.cellulare) };
  };

  // ---------------------------------------------------------- conversione
  /** Clienti già creati dal lead il cui passaggio finale (stato e commento) non è riuscito: id del lead -> id della scheda. Solo id, in RAM, con scadenza. */
  const inSospeso = new Map<string, { cliente: string; fino: number }>();
  const sospesoDi = (lead: string): string | undefined => {
    const x = inSospeso.get(lead);
    if (x && x.fino > Date.now()) return x.cliente;
    inSospeso.delete(lead);
    return undefined;
  };
  const giornoLungo = (d: Date) => {
    const [y, m, g] = giornoRomaDi(d).split('-') as [string, string, string];
    return `${g}/${m}/${y}`;
  };

  return {
    attivo,

    async pipeline(ambito) {
      if (!attivo) return { pipeline: [], assegnatari: [] };
      const p = portale!;
      return proteggi(async () => {
        const c = await contesto(p, ambito);
        const eff = businessEffettivi(ambito);
        const pipeline: InfoPipeline[] = c.pipelines.map((pc) => ({
          chiave: pc.chiave,
          nome: PIPELINE_DEF[pc.chiave].nome,
          stati: pc.stati,
          stato_acquisizione: pc.acquisizione,
          stati_derivati: pc.statiDerivati,
          funzioni: { valore: Boolean(pc.campi.ids.valore) && ambito.soldi, followup: Boolean(pc.campi.ids.followup), email: Boolean(pc.campi.ids.email), telefono: Boolean(pc.campi.ids.telefono ?? pc.campi.ids.cellulare) },
          business: pc.campi.ids.business
            ? c.attive
                .filter((id) => eff === null || eff.includes(id))
                .flatMap((id) => {
                  const opz = opzionePerNome(pc.campi.campi.business, c.nomi.get(id) ?? []);
                  const nome = pc.campi.campi.business?.options.find((o) => o.id === opz)?.name;
                  return opz && nome ? [{ id, nome }] : [];
                })
            : [],
        }));
        return { pipeline, assegnatari: c.membri.map((m) => ({ valore: m.email || m.nome, nome: m.nome || m.email })).filter((m) => m.valore) };
      });
    },

    async elenco(ambito, f) {
      if (!attivo) return { totale: 0, lead: [], per_stato: [], vecchio: false };
      const cerca = f.q === undefined ? undefined : norm(f.q);
      if (cerca !== undefined && cerca.length < 2) throw new ErroreCrm(400, 'la ricerca vuole almeno 2 caratteri');
      return proteggi(async () => {
        const { righe, c, vecchio } = await caricaLead(portale!, ambito, { pipeline: f.pipeline, business: f.business });
        // Il riepilogo per stato non dipende dai filtri di ricerca, solo da ambito e attività: serve a mostrare i conteggi di tutte le colonne.
        const per_stato = riepilogo(righe, c, ambito);
        const stati = f.stati?.map(norm);
        const filtrate = righe.filter((r) => {
          const v = r.v;
          if (!f.chiusi && v.categoria !== 'aperto') return false;
          if (stati?.length && !stati.includes(norm(v.stato))) return false;
          if (f.scaduti && !v.followup_scaduto) return false;
          if (f.assegnato && !èAssegnatoA(r, f.assegnato)) return false;
          if (cerca !== undefined && !norm(v.nome).includes(cerca)) return false;
          return true;
        });
        const tutte = ordina(filtrate, f.ordine);
        const limite = Math.min(f.limite ?? 200, PAGINA_MAX);
        const offset = f.offset ?? 0;
        return { totale: tutte.length, lead: tutte.slice(offset, offset + limite).map((r) => r.v), per_stato, vecchio };
      });
    },

    async dettaglio(ambito, id) {
      if (!attivo) spento();
      return proteggi(async () => {
        const { t, pc, r, vecchio } = await leadInAmbito(portale!, ambito, id, false);
        return {
          ...r.v,
          campi: campiDettaglio(pc, t, ambito),
          contatto: contattoDi(pc, t),
          convertibile: (r.v.categoria === 'aperto' || r.v.categoria === 'vinto') && pc.acquisizione !== null,
          vecchio,
        };
      });
    },

    async crea(ambito, c, d) {
      if (!attivo) spento();
      const p = portale!;
      if (!CHIAVI_PIPELINE.includes(d.pipeline)) throw new ErroreCrm(400, 'pipeline non valida');
      const nome = typeof d.nome === 'string' ? d.nome.trim() : '';
      if (!nome) throw new ErroreCrm(400, 'serve il nome del lead', { campo: 'nome' });
      if (nome.length > NOME_MAX || CONTROLLO.test(nome)) throw new ErroreCrm(400, 'nome del lead non valido', { campo: 'nome' });
      if (!d.business) throw new ErroreCrm(400, 'Scegli l’attività del lead', { campo: 'business' });
      const res = await proteggi(async () => {
        const cx = await contesto(p, ambito, [d.pipeline]);
        const pc = cx.pipelines[0]!;
        const opzB = opzioneBusiness(pc, cx, ambito, d.business);
        const fittizia: TaskCrm = { id: '', nome, stato: { nome: '', tipo: '' }, priorita: null, creata: null, modificata: null, chiusa: null, assegnati: [], tag: [], campi: {}, parent: null, relazioni: {} };
        const scritture = pianificaCampi(pc, fittizia, { valore: d.valore ?? undefined, followup: d.followup ?? undefined, campi: d.campi }, ambito);
        const campi: NuovaTask['campi'] = [{ id: pc.campi.ids.business!, value: opzB }];
        for (const w of scritture) if (w.scrivi !== null) campi.push({ id: w.campo.id, value: w.scrivi, ...(w.opzioni ? { value_options: w.opzioni } : {}) });
        const stato = d.stato ? statoValido(pc, d.stato).nome : undefined;
        const assegnatari = d.assegnato_a ? [risolviAssegnatario(cx, d.assegnato_a).id] : [];
        const id = await scrivi('crea', () => p.crea(pc.lista, { nome, descrizione: '', campi, ...(stato ? { stato } : {}), ...(assegnatari.length ? { assegnatari } : {}) }));
        return { id, campiScritti: ['nome', 'business', ...scritture.filter((w) => w.scrivi !== null).map((w) => w.campo.name), ...(assegnatari.length ? ['assegnatario'] : [])], stato };
      });
      await registra(c, 'lead.creato', res.id, d.business, { pipeline: d.pipeline, campi: res.campiScritti, ...(res.stato ? { stato: res.stato } : {}) });
      return { id: res.id };
    },

    async modifica(ambito, c, id, m) {
      if (!attivo) spento();
      const p = portale!;
      if (m.nome !== undefined && (!m.nome.trim() || m.nome.trim().length > NOME_MAX || CONTROLLO.test(m.nome))) throw new ErroreCrm(400, 'nome del lead non valido', { campo: 'nome' });
      const fatti = await proteggi(async () => {
        // Lead riletto adesso da ClickUp: ambito, stato e valori attuali sono quelli di adesso, non di qualche minuto fa.
        const { t, pc, c: cx, r } = await leadInAmbito(p, ambito, id, true);
        const modificati: string[] = [];
        const upd: { nome?: string; stato?: string; assegnatari?: { aggiungi: string[]; togli: string[] } } = {};
        if (m.nome !== undefined && m.nome.trim() !== t.nome.trim()) {
          upd.nome = m.nome.trim();
          modificati.push('nome');
        }
        if (m.stato !== undefined) {
          const s = statoValido(pc, m.stato);
          if (s.nome !== t.stato.nome) {
            upd.stato = s.nome;
            modificati.push('stato');
          }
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
        let business = r.v.business;
        let opzBusiness: string | undefined;
        if (m.business !== undefined && m.business !== r.v.business) {
          // Spostare un lead in un'altra attività: solo l'owner e solo con un accesso recente (#96, #58 D11).
          if (!soloOwner(ambito)) throw new ErroreCrm(403, 'solo il proprietario può cambiare l’attività di un lead');
          if (c.rifaiLogin) throw new ErroreCrm(c.rifaiLogin.stato, c.rifaiLogin.corpo.errore, { rifai_login: true, url_login: c.rifaiLogin.corpo.url_login });
          opzBusiness = opzioneBusiness(pc, cx, ambito, m.business);
          business = m.business;
          modificati.push('business');
        }
        const scritture = pianificaCampi(pc, t, m, ambito);
        for (const w of scritture) modificati.push(w.campo.name);
        if (!modificati.length) return { modificati, business, stato: undefined as string | undefined, pipeline: pc.chiave };
        const scritti: string[] = [];
        try {
          if (Object.keys(upd).length) {
            await scrivi('aggiorna', () => p.aggiorna(id, pc.lista, upd));
            scritti.push(...(upd.nome !== undefined ? ['nome'] : []), ...(upd.stato !== undefined ? ['stato'] : []), ...(upd.assegnatari ? ['assegnatario'] : []));
          }
          if (opzBusiness) {
            await scrivi('business', () => p.impostaCampo(id, pc.lista, pc.campi.ids.business!, opzBusiness!));
            scritti.push('business');
          }
          for (const w of scritture) {
            await scrivi('campo', () => p.impostaCampo(id, pc.lista, w.campo.id, w.scrivi, undefined, w.opzioni));
            scritti.push(w.campo.name);
          }
        } catch (e) {
          // Scrittura a metà: i campi già scritti restano in ClickUp e vanno nel registro.
          if (scritti.length) await registra(c, 'lead.modificato', id, business, { pipeline: pc.chiave, campi: scritti, parziale: true, ...(upd.stato ? { stato: upd.stato } : {}) });
          throw e;
        }
        return { modificati, business, stato: upd.stato, pipeline: pc.chiave };
      });
      if (fatti.modificati.length) await registra(c, 'lead.modificato', id, fatti.business, { pipeline: fatti.pipeline, campi: fatti.modificati, ...(fatti.stato ? { stato: fatti.stato } : {}) });
      return { modificati: fatti.modificati };
    },

    async note(ambito, id) {
      if (!attivo) spento();
      const p = portale!;
      return proteggi(async () => {
        await leadInAmbito(p, ambito, id, false);
        const commenti = (await p.commenti(id)).valore;
        return { note: commenti.map((m) => ({ id: m.id, autore: m.autore, testo: m.testo, quando: iso(m.data) })).sort((a, b) => (a.quando ?? '').localeCompare(b.quando ?? '')) };
      });
    },

    async aggiungiNota(ambito, c, id, testo) {
      if (!attivo) spento();
      const p = portale!;
      const t = testo.trim();
      if (!t) throw new ErroreCrm(400, 'scrivi una nota');
      if (t.length > OGGETTO_NOTA_MAX) throw new ErroreCrm(400, 'nota troppo lunga');
      // Il commento marcatore della conversione lo scrive solo il servizio: una nota a mano non deve poter bloccare (o simulare) una conversione.
      if (t.startsWith(MARCATORE_CONVERSIONE)) throw new ErroreCrm(400, 'la nota non può iniziare con il testo riservato alla conversione', { codice: 'nota_riservata' });
      if (CONTROLLO_TESTO.test(t.replace(/\r\n?/g, '\n'))) throw new ErroreCrm(400, 'la nota contiene caratteri non ammessi');
      const business = await proteggi(async () => (await leadInAmbito(p, ambito, id, true)).r.v.business);
      const nuovo = await proteggi(() => scrivi('nota', () => p.commenta(id, t)));
      await registra(c, 'lead.nota', id, business, { lunghezza: t.length });
      return { id: nuovo };
    },

    async converti(ambito, c, id, o) {
      if (!attivo) spento();
      const p = portale!;
      const creaCliente = deps.clienti?.creaCliente.bind(deps.clienti);
      if (!creaCliente) spento();
      // Un solo clic alla volta per lead: il secondo (doppio clic, due schede aperte) aspetta e poi vede il lead già convertito.
      return conLucchetti([`lead:${id}`], () =>
        proteggi(async () => {
          const { t, pc, c: cx, r } = await leadInAmbito(p, ambito, id, true);
          // Un lead perso o chiuso non diventa cliente; uno aperto o già nello stato di acquisizione sì (l'idempotenza la dà il commento di conversione).
          if (r.v.categoria === 'perso' || r.v.categoria === 'escluso') throw new ErroreCrm(409, 'Un lead perso o chiuso non si converte in cliente: riportalo prima in uno stato aperto.', { codice: 'lead_non_convertibile' });
          if (!pc.acquisizione) {
            avvisa('stato_acquisizione_mancante', { pipeline: pc.chiave });
            throw new ErroreCrm(422, 'In questa pipeline manca lo stato di acquisizione in ClickUp: la conversione non è possibile.', { codice: 'stato_acquisizione_mancante' });
          }
          // Idempotenza: il commento "Convertito in cliente il …" è l'ultimo passo, quindi la sua presenza vuol dire conversione completa (letto adesso, mai dalla cache).
          const commenti = await p.commentiDiretti(id);
          if (commenti.some((x) => x.testo.trim().startsWith(MARCATORE_CONVERSIONE))) throw new ErroreCrm(409, 'Questo lead è già stato convertito in cliente.', { codice: 'gia_convertito' });
          // Attività del cliente: quella del lead, o quella scelta se il lead non ne ha (campo vuoto o voce non traducibile).
          const business = o.business ?? r.v.business ?? undefined;
          if (!business) throw new ErroreCrm(422, 'Il lead non ha un’attività: sceglila per creare il cliente.', { codice: 'business_mancante' });
          let cliente = sospesoDi(id);
          const scartati: string[] = [];
          if (!cliente) {
            const ids = pc.campi.ids;
            const txt = (campo?: string) => (campo && typeof t.campi[campo] === 'string' ? (t.campi[campo] as string) : undefined);
            const nomeCampo = (k: ChiaveCampoLead) => pc.campi.campi[k]?.name ?? k;
            // Si copia ciò che c'è e che è valido: un dato storico non conforme non blocca la conversione, si dice quale campo non è stato copiato (mai il valore).
            const dati: DatiCliente = { nome: t.nome.trim(), business };
            const prova = (k: ChiaveCampoLead, campoCliente: 'azienda' | 'email' | 'telefono', valore: string | undefined) => {
              if (!valore) return;
              try {
                normalizzaCampi<'nome' | 'azienda' | 'email' | 'telefono'>({ nome: 'x', [campoCliente]: valore }, { creazione: true, nonSvuotabili: [] });
                dati[campoCliente] = valore;
              } catch (e) {
                if (!(e instanceof ErroreCrm)) throw e;
                scartati.push(nomeCampo(k));
              }
            };
            prova('azienda', 'azienda', txt(ids.azienda));
            prova('email', 'email', txt(ids.email));
            const tel = txt(ids.telefono);
            if (tel) prova('telefono', 'telefono', tel);
            else prova('cellulare', 'telefono', txt(ids.cellulare));
            // Doppioni (#96, #98) e regole di scrittura sono quelle di sempre: all'owner il link alla scheda, agli altri "cliente già presente".
            cliente = (await creaCliente!(ambito, c, dati)).clickup_task_id;
            inSospeso.set(id, { cliente, fino: Date.now() + CONVERSIONE_RAM_MS });
          }
          // Il lead resta dov'è: va nello stato di acquisizione e riceve il commento che chiude la conversione.
          if (t.stato.nome !== pc.acquisizione) await scrivi('stato', () => p.aggiorna(id, pc.lista, { stato: pc.acquisizione! }));
          await scrivi('commento', () => p.commenta(id, `${MARCATORE_CONVERSIONE}${giornoLungo(cx.adesso)}`));
          inSospeso.delete(id);
          await registra(c, 'lead.convertito', id, r.v.business ?? business, { pipeline: pc.chiave, cliente, ...(scartati.length ? { non_copiati: scartati } : {}) });
          return { cliente_task_id: cliente, stato: pc.acquisizione, scartati };
        }),
      );
    },

    async daFare(ambito, f) {
      if (!attivo) return { scaduti: [], oggi: [], prossimi: [], n_scaduti: 0, n_oggi: 0, n_prossimi: 0, vecchio: false };
      return proteggi(async () => {
        const { righe, c, vecchio } = await caricaLead(portale!, ambito, { pipeline: f.pipeline, business: f.business });
        const fine = aggiungiGiorni(c.oggi, GIORNI_PROSSIMI);
        // Solo lead aperti con un promemoria; chi ha il campo promemoria non affidabile non compare (nessun giorno inventato).
        const conPromemoria = righe.filter((r) => r.v.categoria === 'aperto' && r.v.followup !== null && (!f.assegnato || èAssegnatoA(r, f.assegnato)));
        const per = (sel: (g: string) => boolean) => ordina(conPromemoria.filter((r) => sel(r.v.followup!)), 'followup');
        const scaduti = per((g) => g < c.oggi);
        const oggi = per((g) => g === c.oggi);
        const prossimi = per((g) => g > c.oggi && g <= fine);
        const vista = (x: Riga[]) => (f.soloConteggio ? [] : x.map((r) => r.v));
        return { scaduti: vista(scaduti), oggi: vista(oggi), prossimi: vista(prossimi), n_scaduti: scaduti.length, n_oggi: oggi.length, n_prossimi: prossimi.length, vecchio };
      });
    },

    async statistiche(ambito, f) {
      if (!attivo) return { pipeline: [], totale: { lead: 0, aperti: { n: 0, valore: null }, vinti: { n: 0, valore: null }, persi: { n: 0, valore: null }, esclusi: { n: 0 }, tasso_conversione: null, tasso_su_lead: null }, vecchio: false };
      return proteggi(async () => {
        const { righe, c, vecchio } = await caricaLead(portale!, ambito, { pipeline: f.pipeline, business: f.business });
        const perc = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
        const somma = (rr: Riga[], valoreOk: boolean) => (valoreOk ? euro(rr.reduce((x, r) => x + centesimi(r.v.valore ?? 0), 0)) : null);
        const gruppo = (rr: Riga[], valoreOk: boolean) => {
          const di = (cat: Categoria) => rr.filter((r) => r.v.categoria === cat);
          const aperti = di('aperto');
          const vinti = di('vinto');
          const persi = di('perso');
          return {
            lead: rr.length,
            aperti: { n: aperti.length, valore: somma(aperti, valoreOk) },
            vinti: { n: vinti.length, valore: somma(vinti, valoreOk) },
            persi: { n: persi.length, valore: somma(persi, valoreOk) },
            esclusi: { n: di('escluso').length },
            tasso_conversione: perc(vinti.length, vinti.length + persi.length),
            tasso_su_lead: perc(vinti.length, aperti.length + vinti.length + persi.length),
          };
        };
        const per_stato = riepilogo(righe, c, ambito);
        const pipeline: StatisticaPipeline[] = c.pipelines.map((pc) => ({
          chiave: pc.chiave,
          nome: PIPELINE_DEF[pc.chiave].nome,
          ...gruppo(righe.filter((r) => r.pc.chiave === pc.chiave), Boolean(ambito.soldi && pc.campi.ids.valore)),
          per_stato: per_stato.filter((x) => x.pipeline === pc.chiave),
        }));
        // Il totale somma i valori solo se ogni pipeline considerata ha il campo (altrimenti sarebbe una somma parziale).
        const valoreTotaleOk = Boolean(ambito.soldi) && c.pipelines.every((pc) => pc.campi.ids.valore);
        return { pipeline, totale: gruppo(righe, valoreTotaleOk), vecchio };
      });
    },

    async destinatario(ambito, id) {
      if (!attivo) spento();
      return proteggi(async () => {
        const { t, pc, r } = await leadInAmbito(portale!, ambito, id, true);
        return { id, email: contattoDi(pc, t).email, business: r.v.business };
      });
    },
  };
}

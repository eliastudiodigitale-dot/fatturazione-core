import type { CampiClickUp, Tipo, TipoLista } from './config.js';
import { tempiCorrenti } from './tempi.js';

export interface NumeroDoc {
  tipo: Tipo;
  anno: number;
  numero: number;
}

export interface TaskInfo {
  id: string;
  /** Chiave scritta dal servizio: una o più `<tipo>|<anno>|<numero>` separate da spazio (proforma e poi fattura sulla stessa task). */
  chiave: string | null;
  /** Numeri che la task occupa: quelli della chiave più quelli dei campi (Anno + nr-fattura/nr-proforma + checkbox), senza doppioni. */
  numeri: NumeroDoc[];
}

export type ValoreCampo = string | number | boolean;
export interface NuovaTask {
  nome: string;
  descrizione: string;
  /** `{ add: [...] }` è il valore di un campo relazione scritto alla creazione (solo con `creaTaskLetta`). */
  campi: { id: string; value: ValoreCampo | { add: string[] }; value_options?: { time: boolean } }[];
  /** ID della task madre: la nuova task diventa un subtask (POST /list/{id}/task con `parent`). */
  parent?: string;
  /** Nome dello stato iniziale (`status`); senza, ClickUp usa lo stato predefinito della lista. */
  stato?: string;
  /** Priorità nativa di ClickUp: 1 urgente, 2 alta, 3 normale, 4 bassa. */
  priorita?: number;
  /** Id ClickUp degli assegnatari. */
  assegnatari?: string[];
}

/** Modifica di una task già esistente: solo ciò che è presente cambia. `priorita: null` toglie la priorità. */
export interface ModificaTask {
  nome?: string;
  stato?: string;
  priorita?: number | null;
  /** Id ClickUp da aggiungere e da togliere agli assegnatari. */
  assegnatari?: { aggiungi: string[]; togli: string[] };
}

/** Membro del workspace ClickUp (assegnabile a una task). Dati personali: solo in RAM, mai nei log. */
export interface MembroClickUp {
  id: string;
  nome: string;
  email: string;
}

/** Task di una lista CRM (clienti o ticket) già normalizzata: i campi custom sono testo, per ID campo. */
export interface TaskCrm {
  id: string;
  nome: string;
  stato: { nome: string; tipo: string };
  /** 1 urgente, 2 alta, 3 normale, 4 bassa. */
  priorita: number | null;
  creata: Date | null;
  modificata: Date | null;
  chiusa: Date | null;
  assegnati: string[];
  /** Id ClickUp degli assegnatari, nello stesso ordine di `assegnati` (assente se nessuno). */
  assegnatiId?: string[];
  /** Data di scadenza nativa di ClickUp (due date), se c'è. */
  scadenza?: Date | null;
  tag: string[];
  campi: Record<string, string | string[] | null>;
  /** Task madre: `null` per una task di primo livello (un cliente), l'id della madre per una subtask (un referente, #67). */
  parent: string | null;
  /**
   * Campi relazione (tasks, list_relationship) con id e nome delle task collegate, per id del campo. In `campi` restano i soli id.
   * Il nome c'è solo se ClickUp lo manda nel valore del campo [DA VERIFICARE: forma reale `[{ id, name, ... }]`, specie per `list_relationship`].
   */
  relazioni: Record<string, RelazioneCampo[]>;
  /** Presente (e vero) solo se ClickUp segnala la task come archiviata: una subtask archiviata non è più un referente. */
  archiviata?: boolean;
  /** Descrizione, solo per le sottotask di una task letta per intero (`TaskDettaglio.sottotask`): serve alle righe della proforma (#103). */
  descrizione?: string;
}

/** Task collegata da un campo relazione: `nome` assente se ClickUp non l'ha mandato nel valore. */
export interface RelazioneCampo {
  id: string;
  nome?: string;
}

/** Task letta per intero (GET /task/{id}): come una task CRM più descrizione, lista e subtask. */
export interface TaskDettaglio extends TaskCrm {
  descrizione: string;
  lista: string | null;
  archiviata: boolean;
  sottotask: TaskCrm[];
}

/** Commento di una task. `testo` e `autore` sono dati personali: non vanno mai nei log. */
export interface Commento {
  id: string;
  testo: string;
  autore: string;
  data: Date | null;
}

/** Filtri facoltativi per elencare le task di una lista (GET /list/{id}/task). */
export interface FiltriTask {
  /** Solo le task modificate dopo questa data (`date_updated_gt`). */
  modificateDopo?: Date;
  /** Nomi degli stati (`statuses[]`). */
  stati?: string[];
  /** ID numerici degli utenti ClickUp (`assignees[]`), non gli username. */
  assegnatari?: string[];
  /** Nomi dei tag (`tags[]`). */
  tag?: string[];
  /** Con `false` niente task archiviate (una sola passata). Default `true`: come prima, anche le archiviate. */
  archiviate?: boolean;
  /**
   * Con `true` solo le task padre (i clienti), senza le subtask (i referenti, #67): `subtasks=false` e controllo anche qui sul campo `parent`.
   * Default `false`: come prima, task e subtask insieme.
   */
  soloPadri?: boolean;
  /** Filtri sul valore di campi custom (`custom_fields`, tutti in AND), ad esempio un checkbox spuntato: `{ campoId, valore: true }`. */
  campi?: FiltroCampo[];
}

/** Filtro su un campo custom: oggi solo l'operatore `=` (testo, numero o checkbox true/false). */
export interface FiltroCampo {
  campoId: string;
  valore: string | number | boolean;
}

export type Priorita = 'interattiva' | 'background';

/** Stato di una lista ClickUp (colonna del kanban): il tipo dice se è aperto, di lavoro, concluso (`done`) o chiuso (`closed`). */
export interface StatoLista {
  nome: string;
  tipo: string;
  /** Posizione nella lista (orderindex di ClickUp): decide l'ordine delle colonne. */
  ordine: number;
  colore: string | null;
}

/** Una lista di uno spazio ClickUp (struttura, nessun dato personale): `cartella` è il nome della cartella che la contiene, null se sta direttamente nello spazio. */
export interface ListaSpazio {
  id: string;
  nome: string;
  cartella: string | null;
}

/** Uno spazio del workspace ClickUp (struttura, nessun dato personale): è un'attività del portale (#66, #73). */
export interface SpazioClickUp {
  id: string;
  nome: string;
}

export interface CampoLista {
  id: string;
  name: string;
  type: string;
  options: { id: string; name: string }[];
}

/** Sottotask della lettura d'insieme. `conDescrizione`: la risposta porta la proprietà `markdown_description` (anche vuota). */
export interface SottotaskLetta extends TaskCrm {
  descrizione: string;
  conDescrizione: boolean;
}

/** Ciò che il servizio usa di ClickUp. Nei test si sostituisce con un finto. */
export interface ClickUpApi {
  /** Gli id dei campi configurati con cui il client legge numeri e chiavi: il controllo all'avvio li confronta con i campi veri della lista (#192). Assente nei finti. */
  readonly campiConfigurati?: CampiClickUp;
  /** Nome della lista letto da ClickUp, per gli avvisi. Assente nei finti. */
  nomeLista?(listId: string): Promise<string>;
  cercaPerChiave(listId: string, chiave: string): Promise<string[]>;
  creaTask(listId: string, t: NuovaTask): Promise<string>;
  /**
   * Come `creaTask` ma restituisce la task com'è nella risposta di ClickUp (campi, relazioni, stato): chi la crea controlla che cosa è stato scritto davvero.
   * Si ritenta solo su un 429: dopo un timeout o un 5xx la task potrebbe esistere già (la ripresa la cerca per chiave).
   */
  creaTaskLetta(listId: string, t: NuovaTask): Promise<TaskCrm>;
  /**
   * Tutte le sottotask di un progetto in una lettura d'insieme (GET /team/{id}/task?parent=…), per le descrizioni della proforma. Mai in cache.
   * Una risposta di forma inattesa è un errore 4xx (chi chiama ripiega sulle letture singole).
   */
  sottotaskDi(progettoId: string): Promise<SottotaskLetta[]>;
  /** Le prime task di una lista (al massimo 3 pagine, sottotask e chiuse comprese), per la prova dei livelli. Si ritenta solo su un 429. */
  campioneLista(listId: string): Promise<TaskCrm[]>;
  collegaProgetto(taskId: string, campoRelationshipId: string, taskProgettoId: string): Promise<void>;
  elencaTask(listId: string, filtri?: FiltriTask): Promise<TaskInfo[]>;
  /** Campi della lista con le opzioni dei menu a tendina (per scrivere AREA e metodo di pagamento per nome). */
  campiLista(listId: string): Promise<CampoLista[]>;
  /** Stati della lista nell'ordine di ClickUp (per le colonne della pipeline CRM): struttura, nessun dato personale. Cache di 3 minuti. */
  statiLista(listId: string): Promise<StatoLista[]>;
  /** Nome dello spazio ClickUp (l'attività è identificata dall'id dello spazio, #73; il nome si legge da qui). Cache di 3 minuti. */
  nomeSpazio(spazioId: string): Promise<string>;
  /** Spazi non archiviati del workspace (GET /team e /team/{id}/space; solo lettura): per scegliere lo spazio di una nuova attività (#150, #159). Cache di 3 minuti. */
  elencaSpazi(): Promise<SpazioClickUp[]>;
  /** Liste di uno spazio, in cartella o no (solo lettura: GET /space/{id}/folder e /space/{id}/list; per scegliere la lista dei progetti nelle Impostazioni, #149). Cache di 3 minuti. */
  listeSpazio(spazioId: string): Promise<ListaSpazio[]>;
  /** Task di una lista CRM, anche chiuse e archiviate. Con `modificateDopo` solo quelle cambiate da quella data. */
  elencaTaskCrm(listId: string, o?: FiltriTask): Promise<TaskCrm[]>;
  /** Cambia nome e/o stato (per nome) di una task: la scheda cliente modificata dal portale. */
  aggiornaTask(taskId: string, mod: ModificaTask): Promise<void>;
  /** Aggiunge e toglie task collegate da un campo relazione. */
  modificaRelazione(taskId: string, campoId: string, mod: { aggiungi: string[]; togli: string[] }): Promise<void>;
  /** Membri del workspace (per assegnare i ticket). Cache di 3 minuti. */
  membri(): Promise<MembroClickUp[]>;
  /** Imposta un campo custom della task; `null` lo svuota. */
  impostaCampo(taskId: string, campoId: string, valore: ValoreCampo | ValoreCampo[] | null, opzioni?: { time: boolean }): Promise<void>;

  // --- Primitive per il portale (#59): ClickUp è l'unica fonte dei dati personali. ---
  /** Task per intero, con custom field e subtask. */
  leggiTask(taskId: string): Promise<TaskDettaglio>;
  /** Commenti della task (al massimo 100, i più recenti). */
  commenti(taskId: string): Promise<Commento[]>;
  /** Aggiunge un commento; restituisce l'ID del commento. */
  aggiungiCommento(taskId: string, testo: string): Promise<string>;
  /** Task della lista con il campo custom uguale al valore (operatore `=`): una pagina (max 100), niente archiviate. */
  cercaPerCampo(listId: string, campoId: string, valore: string): Promise<TaskCrm[]>;
  /** Archivia la task (reversibile da ClickUp). Non esiste una cancellazione definitiva: il servizio non la usa mai. */
  archiviaTask(taskId: string): Promise<void>;
  /**
   * Stessa API, ma le richieste passano davanti a worker, sync e riconciliazione nella coda (corsia interattiva, per il portale).
   * L'API di partenza è la corsia background.
   */
  interattivo(): ClickUpApi;
}

/** Quanto vivono in memoria i campi di una lista e il nome di uno spazio (come la cache del portale, #65). */
export const TTL_CAMPI_MS = 180_000;

export class ErroreClickUp extends Error {
  constructor(
    readonly status: number,
    msg: string,
  ) {
    super(msg);
  }
}

/**
 * Modalità locale in sola lettura (#148): un metodo diverso da GET è rifiutato prima di toccare la rete e il limitatore. NON estende `ErroreClickUp`
 * apposta: i chiamanti che leggono gli `ErroreClickUp` 4xx come "task non trovata" non devono scambiarla per una risposta di ClickUp; arriva al gestore
 * degli errori dell'app, che risponde 403 `locale_sola_lettura`. Il messaggio non contiene percorsi né dati.
 */
export class ErroreClickUpSolaLettura extends Error {
  readonly status = 403;
  readonly codice = 'locale_sola_lettura';
  constructor() {
    super('locale_sola_lettura');
  }
}

/** La corsia interattiva ha troppe richieste in attesa: si rifiuta subito invece di far aspettare il portale senza fine. */
export class ErroreCodaClickUpPiena extends ErroreClickUp {
  constructor() {
    super(0, 'coda ClickUp piena: troppe richieste interattive in attesa');
  }
}

/** Chiave univoca del documento scritta in un campo custom della task: `<tipo>|<anno>|<numero>`. */
export function chiaveDocumento(tipo: Tipo, anno: number, numero: number): string {
  return `${tipo}|${anno}|${numero}`;
}
export function leggiChiave(s: string): NumeroDoc | undefined {
  const m = /^(fattura|proforma|nota_credito)\|(\d{4})\|(\d+)$/.exec(s);
  if (!m) return undefined;
  return { tipo: m[1] as Tipo, anno: Number(m[2]), numero: Number(m[3]) };
}

/** Tutte le chiavi valide in un campo (separate da spazi, virgole o punto e virgola). */
export function chiaviIn(s: string): NumeroDoc[] {
  return s.split(/[\s,;]+/).map(leggiChiave).filter((x): x is NumeroDoc => Boolean(x));
}
export function contieneChiave(campo: string | null, chiave: string): boolean {
  return Boolean(campo && campo.split(/[\s,;]+/).includes(chiave));
}

/** Elenco senza ripetizioni delle liste da leggere (fatture e proforme possono stare nella stessa lista). */
export function listeUniche(listId: Record<TipoLista, string>): string[] {
  return [...new Set([listId.fattura, listId.proforma])];
}

type RawCampo = { id: string; value?: unknown };
type RawTask = { id: string; custom_fields?: RawCampo[]; parent?: string | null };

const vero = (v: unknown) => v === true || v === 'true';
const intero = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** Legge chiave e numeri occupati da una task (anche creata a mano prima del servizio). */
export function infoTask(t: RawTask, campi: CampiClickUp): TaskInfo {
  const val = (id?: string) => (id ? t.custom_fields?.find((c) => c.id === id)?.value : undefined);
  const ch = val(campi.chiave);
  const chiave = typeof ch === 'string' && ch !== '' ? ch : null;
  const daChiave = chiave ? chiaviIn(chiave) : [];
  // La chiave non esclude i campi: sulla task di una proforma può esserci una fattura scritta a mano (nr-fattura) che la chiave non ha.
  const numeri: NumeroDoc[] = [...daChiave];
  // Anno dal campo Anno; se manca, dalla data del documento o della fattura (le task storiche non sempre lo hanno).
  // Per la fattura vale prima d-fattura: la task può essere di una proforma dell'anno prima (#31).
  const annoDa = (v: unknown) => {
    const ms = intero(v);
    return ms ? Number(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date(ms))) : undefined;
  };
  const annoCampo = intero(val(campi.anno));
  for (const tipo of ['fattura', 'proforma'] as const) {
    const anno =
      tipo === 'fattura'
        ? (annoDa(val(campi.dataFattura)) ?? annoCampo ?? annoDa(val(campi.dataDocumento)))
        : (annoCampo ?? annoDa(val(campi.dataDocumento)) ?? annoDa(val(campi.dataFattura)));
    const n = intero(val(campi.numero[tipo]));
    // Con il checkbox configurato serve che sia spuntato; senza checkbox basta il numero.
    // Differenza voluta da fattureInClickUp (src/fattura-sdi.ts), che conta nr-fattura anche senza casella: là si decide se riservare, qui non si allarga il blocco all'avvio.
    const flagOk = campi.flag[tipo] ? vero(val(campi.flag[tipo])) : true;
    // Stesso numero già nella chiave: è lo stesso documento e l'anno è quello della chiave.
    if (anno && n && flagOk && !daChiave.some((k) => k.tipo === tipo && k.numero === n)) numeri.push({ tipo, anno, numero: n });
  }
  return { id: t.id, chiave, numeri };
}

type RawOpzione = { id: string; name?: string; label?: string; orderindex?: number };
type RawCampoCompleto = { id: string; type?: string; value?: unknown; type_config?: { options?: RawOpzione[] } };
type RawTaskCrm = {
  id: string;
  name?: string;
  status?: { status?: string; type?: string };
  priority?: { id?: string | number } | null;
  date_created?: string | null;
  date_updated?: string | null;
  date_closed?: string | null;
  assignees?: { id?: number | string; username?: string; email?: string }[];
  due_date?: string | null;
  tags?: { name?: string }[];
  custom_fields?: RawCampoCompleto[];
  parent?: string | null;
  archived?: boolean;
  description?: string | null;
  markdown_description?: string | null;
  text_content?: string | null;
};

const dataMs = (v: unknown): Date | null => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? new Date(n) : null;
};

/** Valore di un campo custom come testo: i menu a tendina e le etichette diventano i nomi delle opzioni. */
export function valoreCampo(c: RawCampoCompleto): string | string[] | null {
  const v = c.value;
  if (v === undefined || v === null || v === '') return null;
  const opzioni = c.type_config?.options ?? [];
  const nome = (o: RawOpzione) => o.name ?? o.label ?? o.id;
  switch (c.type) {
    case 'drop_down': {
      const o = opzioni.find((x) => x.orderindex === Number(v) || x.id === v);
      return o ? nome(o) : null;
    }
    case 'labels':
      return Array.isArray(v) ? v.map((id) => opzioni.find((x) => x.id === id)).filter((o): o is RawOpzione => Boolean(o)).map(nome) : null;
    case 'list_relationship':
    case 'tasks':
      return Array.isArray(v) ? v.map((x) => String((x as { id?: unknown }).id ?? '')).filter(Boolean) : null;
    case 'users':
      return Array.isArray(v) ? v.map((x) => String((x as { username?: unknown }).username ?? '')).filter(Boolean) : null;
    default:
      if (typeof v === 'string') return v.trim() === '' ? null : v.trim();
      if (typeof v === 'number' || typeof v === 'boolean') return String(v);
      return null;
  }
}

/**
 * Task collegate da un campo relazione, con il nome se presente nel valore grezzo (forma attesa `[{ id, name, ... }]`, [DA VERIFICARE] sui dati reali).
 * `null` se il campo non è una relazione o non ha valore. Gli id sono gli stessi che dà `valoreCampo`.
 */
export function relazioniCampo(c: RawCampoCompleto): RelazioneCampo[] | null {
  if ((c.type !== 'tasks' && c.type !== 'list_relationship') || !Array.isArray(c.value)) return null;
  const out: RelazioneCampo[] = [];
  for (const x of c.value as { id?: unknown; name?: unknown }[]) {
    const id = String(x?.id ?? '');
    if (!id) continue;
    const nome = typeof x.name === 'string' && x.name.trim() !== '' ? x.name : undefined;
    out.push(nome === undefined ? { id } : { id, nome });
  }
  return out.length ? out : null;
}

export function taskCrm(t: RawTaskCrm): TaskCrm {
  const campi: TaskCrm['campi'] = {};
  const relazioni: TaskCrm['relazioni'] = {};
  for (const c of t.custom_fields ?? []) {
    campi[c.id] = valoreCampo(c);
    const rel = relazioniCampo(c);
    if (rel) relazioni[c.id] = rel;
  }
  const p = Number(t.priority?.id);
  const assegnatari = (t.assignees ?? []).filter((a) => a.username || a.email);
  const ids = assegnatari.map((a) => String(a.id ?? ''));
  const scadenza = dataMs(t.due_date);
  return {
    id: t.id,
    nome: t.name ?? '',
    stato: { nome: t.status?.status ?? '', tipo: t.status?.type ?? '' },
    priorita: p >= 1 && p <= 4 ? p : null,
    creata: dataMs(t.date_created),
    modificata: dataMs(t.date_updated),
    chiusa: dataMs(t.date_closed),
    assegnati: assegnatari.map((a) => a.username || a.email || ''),
    ...(ids.some(Boolean) ? { assegnatiId: ids } : {}),
    ...(scadenza ? { scadenza } : {}),
    tag: (t.tags ?? []).map((x) => x.name ?? '').filter(Boolean),
    campi,
    parent: t.parent ? String(t.parent) : null,
    relazioni,
    ...(t.archived === true ? { archiviata: true } : {}),
  };
}

type RawTaskDettaglio = RawTaskCrm & {
  list?: { id?: string } | null;
  archived?: boolean;
  subtasks?: RawTaskCrm[];
};
type RawCommento = { id?: string | number; comment_text?: string; user?: { username?: string; email?: string }; date?: string | number };

export function taskDettaglio(t: RawTaskDettaglio): TaskDettaglio {
  return {
    ...taskCrm(t),
    descrizione: t.markdown_description || t.description || t.text_content || '',
    lista: t.list?.id ? String(t.list.id) : null,
    archiviata: t.archived === true,
    sottotask: (t.subtasks ?? []).map((x) => ({ ...taskCrm(x), descrizione: x.markdown_description || x.description || x.text_content || '' })),
  };
}

export function commento(c: RawCommento): Commento {
  return { id: String(c.id ?? ''), testo: c.comment_text ?? '', autore: c.user?.username || c.user?.email || '', data: dataMs(c.date) };
}

/** Quanti commenti al massimo si leggono (ClickUp ne dà 25 a pagina). */
const COMMENTI_PAGINA = 25;
const COMMENTI_MAX = 100;

/** Confronto tra il valore di un campo custom letto da ClickUp e quello del filtro: true e 'true' (checkbox) sono la stessa cosa. */
export function valoreUguale(letto: unknown, atteso: string | number | boolean): boolean {
  if (letto === undefined || letto === null) return false;
  return String(letto).trim().toLowerCase() === String(atteso).trim().toLowerCase();
}

/** Parametri di filtro per GET /list/{id}/task: array nella forma `nome[]=valore` come da documentazione ClickUp. */
function parametriFiltri(f: FiltriTask): string {
  let q = '';
  if (f.modificateDopo) q += `&date_updated_gt=${f.modificateDopo.getTime()}`;
  for (const x of f.stati ?? []) q += `&statuses[]=${encodeURIComponent(x)}`;
  for (const x of f.assegnatari ?? []) q += `&assignees[]=${encodeURIComponent(x)}`;
  for (const x of f.tag ?? []) q += `&tags[]=${encodeURIComponent(x)}`;
  if (f.campi?.length) q += `&custom_fields=${encodeURIComponent(JSON.stringify(f.campi.map((c) => ({ field_id: c.campoId, operator: '=', value: c.valore }))))}`;
  return q;
}

/**
 * Task CRM di più liste con gli stessi filtri, una lista dopo l'altra sulla stessa API: usata con l'API di default
 * (corsia background) resta dentro il tetto di richieste condiviso con le altre attività in background.
 */
export async function elencaTaskListe(api: Pick<ClickUpApi, 'elencaTaskCrm'>, liste: string[], filtri: FiltriTask = {}): Promise<{ lista: string; task: TaskCrm[] }[]> {
  const out: { lista: string; task: TaskCrm[] }[] = [];
  for (const lista of [...new Set(liste)]) out.push({ lista, task: await api.elencaTaskCrm(lista, filtri) });
  return out;
}

/** Sottoinsieme di un logger (pino): lo strato scrive solo id, conteggi e tempi, mai dati personali. */
export interface LogClickUp {
  debug(o: object, msg?: string): void;
  warn(o: object, msg?: string): void;
}

const attendi = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Attesa in ms chiesta da ClickUp con un 429: `X-RateLimit-Reset` (secondi epoch) e `Retry-After` (secondi o data HTTP).
 * Valori non numerici, negativi o nel passato valgono 0: si usa allora solo il backoff.
 */
export function attesaDaIntestazioni(h: Headers, adesso: number): number {
  let ms = 0;
  const reset = h.get('x-ratelimit-reset');
  if (reset !== null && reset.trim() !== '') {
    const n = Number(reset);
    if (Number.isFinite(n)) ms = Math.max(ms, n * 1000 - adesso);
  }
  const ra = h.get('retry-after');
  if (ra !== null && ra.trim() !== '') {
    const sec = Number(ra);
    if (Number.isFinite(sec)) ms = Math.max(ms, sec * 1000);
    else {
      const data = Date.parse(ra);
      if (Number.isFinite(data)) ms = Math.max(ms, data - adesso);
    }
  }
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

/** Dopo quante richieste interattive consecutive si serve una richiesta in background, se ce n'è in attesa. */
const INTERATTIVE_CONSECUTIVE_MAX = 3;
/** Richieste interattive contemporanee; il background resta una alla volta e non occupa questi posti. */
export const PARALLELE: Record<Priorita, number> = { interattiva: 3, background: 1 };
/** Richieste interattive in attesa oltre le quali se ne rifiutano di nuove. */
const CODA_INTERATTIVA_MAX = 50;

/** Tentativi in più dopo il primo, per corsia: l'interattiva rinuncia presto (il portale non deve restare appeso). */
const RITENTATIVI: Record<Priorita, number> = { background: 4, interattiva: 2 };

/** Richieste al minuto che il token ClickUp può fare in tutto (#29: quota condivisa con n8n e le altre app). */
export const LIMITE_RICHIESTE_CONDIVISO = 100;
/** Gettoni che il background non tocca mai: restano per una raffica dell'utente (ridotti se la capacità è piccola). */
export const RISERVA_BACKGROUND = 10;
/** Raffica di partenza (CLICKUP_RAFFICA). */
export const RAFFICA_DEFAULT = 20;

/** Durata della finestra mobile su cui si conta il tetto di richieste. */
const FINESTRA_MS = 60_000;
/** Gettoni di partenza: dopo un riavvio del pod non si regala nessuna raffica (vedi `creaClickUp`). */
const GETTONI_INIZIALI = 1;

/**
 * Capacità del secchiello (raffica ammessa subito): la raffica chiesta, ma mai oltre `rpm` e mai tanta da lasciare meno di
 * una richiesta di quota condivisa (con `rpm` di 100 o più non resta raffica: 1 gettone, richieste distanziate).
 * Il tetto vero lo dà la finestra mobile (`massimoInFinestra`): la raffica lo consuma in anticipo, non lo supera.
 */
export function capacitaRaffica(rpm: number, raffica: number = RAFFICA_DEFAULT): number {
  return Math.max(1, Math.min(Math.floor(raffica), Math.floor(rpm), LIMITE_RICHIESTE_CONDIVISO - Math.floor(rpm)));
}
/**
 * Limite esatto di richieste avviate in una qualsiasi finestra di 60 secondi: `rpm`, raffica compresa (finestra mobile sul
 * registro dei tempi di avvio). Invariante: `massimoInFinestra(rpm) <= rpm`, per ogni `rpm >= 1`.
 */
export function massimoInFinestra(rpm: number): number {
  return Math.max(1, Math.floor(rpm));
}

/**
 * Client HTTP: due corsie con fino a 3 richieste interattive e 1 di background in volo (`PARALLELE`), e due controlli che valgono insieme:
 * 1) un secchiello di gettoni (token bucket): capacità = raffica (default 20, CLICKUP_RAFFICA), ricarica a `rpm` al minuto;
 * 2) una finestra mobile: al massimo `rpm` richieste avviate in qualunque finestra di 60 s (registro dei tempi di avvio).
 * Il secchiello dà la raffica subito e il ritmo a regime; la finestra è il tetto assoluto (`massimoInFinestra(rpm) <= rpm`),
 * quindi raffica + ricarica non possono mai fare più di `rpm` (#29: quota condivisa col token di altre app, il servizio ne usa 40).
 * All'avvio il secchiello parte con 1 gettone e il registro vuoto: dopo un riavvio del pod non c'è nessuna raffica regalata.
 * (Il registro non ricorda le richieste del pod precedente: con due pod vivi insieme per un attimo, durante un rinnovo, la
 * quota si può sommare; con 1 gettone di partenza il rischio è di una richiesta in più, non di una raffica.)
 * Retry con backoff su 429, 5xx ed errori di rete; ogni tentativo consuma un gettone e un posto nella finestra; un 429 azzera il
 * secchiello, riparte da quell'istante (niente accredito del tempo trascorso) e ferma TUTTE le partenze per il tempo chiesto.
 * Due corsie nella stessa coda: le interattive (portale, `interattivo()`) passano davanti e possono usare tutta la raffica;
 * il background non porta mai il secchiello sotto la riserva (10 gettoni, metà capacità se è piccola), così l'utente trova
 * sempre una raffica pronta. La quota anti-starvation (una background ogni 3 interattive di fila) può usare l'ultimo gettone.
 * L'API restituita è la corsia background.
 */
export function creaClickUp(o: {
  token: string;
  apiUrl: string;
  rpm: number;
  campi: CampiClickUp;
  fetchFn?: typeof fetch;
  log?: LogClickUp;
  /** Raffica massima in richieste (default 20); la capacità effettiva è `capacitaRaffica(rpm, raffica)`. */
  raffica?: number;
  /** Solo per le prove: base del backoff (default 1000 ms). */
  backoffBaseMs?: number;
  /** Prova locale con ClickUp vero (#148): ogni metodo diverso da GET è rifiutato prima della rete. Default false; in produzione non si imposta mai. */
  soloLettura?: boolean;
  /** Solo per le prove: orologio della cache di campi e nomi degli spazi (ms). */
  oraCache?: () => number;
}): ClickUpApi {
  const f = o.fetchFn ?? fetch;
  const backoffBaseMs = o.backoffBaseMs ?? 1000;
  const capacita = capacitaRaffica(o.rpm, o.raffica);
  const riserva = Math.min(RISERVA_BACKGROUND, Math.floor(capacita / 2));
  const tetto = massimoInFinestra(o.rpm);
  const perMs = o.rpm / FINESTRA_MS;
  // Tempi del limitatore: orologio monotono (performance.now), che non salta con le correzioni dell'ora di sistema.
  const adesso = () => performance.now();
  let gettoni = Math.min(capacita, GETTONI_INIZIALI);
  let ultimoRifornimento = adesso();
  /** Istanti di avvio delle richieste nell'ultimo minuto (crescenti, al massimo `tetto` voci). */
  const avvii: number[] = [];
  let interattiveDiFila = 0;
  const code: Record<Priorita, (() => Promise<void>)[]> = { interattiva: [], background: [] };
  const inVolo: Record<Priorita, number> = { interattiva: 0, background: 0 };
  /** Dopo un 429 nessuna richiesta parte prima di questo istante. */
  let fermoFino = 0;
  let sveglia: ReturnType<typeof setTimeout> | undefined;

  /**
   * Ms da aspettare prima di poter prendere un gettone (0 = subito). L'interattiva ne vuole 1; il background ne vuole
   * `riserva + 1` (così ne restano `riserva`), salvo con la quota anti-starvation che si accontenta di 1.
   */
  function attesaGettone(pri: Priorita, ora: number, quota = false): number {
    gettoni = Math.min(capacita, gettoni + Math.max(0, ora - ultimoRifornimento) * perMs);
    ultimoRifornimento = Math.max(ultimoRifornimento, ora);
    const servono = pri === 'interattiva' || quota ? 1 : riserva + 1;
    const mancano = servono - gettoni;
    const attesaSecchiello = mancano <= 1e-9 ? 0 : Math.ceil(mancano / perMs);
    // Finestra mobile: una richiesta avviata a `s` fa posto a una nuova solo da `s + 60 s` in poi.
    while (avvii.length > 0 && avvii[0]! <= ora - FINESTRA_MS) avvii.shift();
    const attesaFinestra = avvii.length < tetto ? 0 : Math.ceil(avvii[avvii.length - tetto]! + FINESTRA_MS - ora);
    return Math.max(attesaSecchiello, attesaFinestra, Math.ceil(fermoFino - ora));
  }
  const prendiGettone = () => {
    gettoni = Math.max(0, gettoni - 1);
    avvii.push(adesso());
  };
  /** Ritentativi di background in attesa del gettone: li serve `pompa`, con riserva e quota anti-starvation come i primi tentativi. */
  const ritentiBackground: Array<() => void> = [];
  /** Per i tentativi successivi al primo (dentro il lavoro in corso): si aspetta il proprio gettone. */
  async function aspettaGettone(pri: Priorita): Promise<void> {
    if (pri === 'background') {
      return new Promise((ok) => {
        ritentiBackground.push(ok);
        pompa();
      });
    }
    for (;;) {
      const att = attesaGettone(pri, adesso());
      if (att <= 0) return prendiGettone();
      await attendi(att);
    }
  }

  async function una(pri: Priorita, metodo: string, path: string, body?: unknown, solo429 = false): Promise<unknown> {
    // Nel log e negli errori solo il percorso senza query: la query può contenere il valore cercato (email, P.IVA).
    const percorso = path.split('?')[0]!;
    const inizio = Date.now();
    for (let tentativo = 0; ; tentativo++) {
      // Il gettone del primo tentativo l'ha già preso `pompa`; i ritentativi ne prendono uno ciascuno.
      if (tentativo > 0) await aspettaGettone(pri);
      let res: Response | undefined;
      try {
        res = await f(`${o.apiUrl}${path}`, {
          method: metodo,
          headers: { Authorization: o.token, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        res = undefined;
      }
      if (res && res.ok) {
        o.log?.debug({ evento: 'clickup', corsia: pri, metodo, percorso, status: res.status, tentativi: tentativo + 1, ms: Date.now() - inizio }, 'richiesta ClickUp');
        return res.status === 204 ? null : res.json();
      }
      const ritentabile = solo429 ? res?.status === 429 : !res || res.status === 429 || res.status >= 500;
      let ms = backoffBaseMs * 2 ** tentativo;
      // Il 429 vale per tutti, anche quando questa richiesta rinuncia.
      if (res?.status === 429) {
        gettoni = 0; // ClickUp dice che abbiamo esagerato: si riparte da zero, senza raffica...
        ultimoRifornimento = adesso(); // ...e senza accreditare il tempo già trascorso
        ms = Math.max(ms, attesaDaIntestazioni(res.headers, Date.now()));
        fermoFino = Math.max(fermoFino, adesso() + Math.min(ms, 60_000));
      }
      if (!ritentabile || tentativo >= RITENTATIVI[pri]) {
        o.log?.warn({ evento: 'clickup', corsia: pri, metodo, percorso, status: res?.status ?? 0, tentativi: tentativo + 1, ms: Date.now() - inizio }, 'richiesta ClickUp fallita');
        throw new ErroreClickUp(res?.status ?? 0, `ClickUp ${metodo} ${percorso} -> ${res?.status ?? 'rete'}`);
      }
      await attendi(Math.min(ms, 60_000));
    }
  }
  /**
   * Fa partire tutto ciò che ha un posto libero e un gettone. Prima la corsia interattiva, ma dopo 3 interattive di fila, se c'è del background in attesa
   * e il suo posto è libero, ne parte una di background (anche con l'ultimo gettone). Se nessuna può partire si programma una sveglia per quando arriva il
   * gettone; una richiesta nuova o una finita la rimettono in gioco.
   */
  function pompa(): void {
    if (sveglia) {
      clearTimeout(sveglia);
      sveglia = undefined;
    }
    for (;;) {
      const haI = code.interattiva.length > 0 && inVolo.interattiva < PARALLELE.interattiva;
      // Un ritentativo in attesa ha già il suo posto in volo.
      const haB = ritentiBackground.length > 0 || (code.background.length > 0 && inVolo.background < PARALLELE.background);
      if (!haI && !haB) return;
      const ora = adesso();
      const quota = haB && interattiveDiFila >= INTERATTIVE_CONSECUTIVE_MAX;
      const attI = haI ? attesaGettone('interattiva', ora) : Infinity;
      const attB = haB ? attesaGettone('background', ora, quota) : Infinity;
      let pri: Priorita | undefined;
      if (quota && attB === 0) pri = 'background';
      else if (attI === 0) pri = 'interattiva';
      else if (attB === 0) pri = 'background';
      if (!pri) {
        sveglia = setTimeout(() => {
          sveglia = undefined;
          pompa();
        }, Math.max(1, Math.min(attI, attB)));
        sveglia.unref?.(); // la sveglia da sola non tiene vivo il processo
        return;
      }
      prendiGettone();
      interattiveDiFila = pri === 'interattiva' ? interattiveDiFila + 1 : 0;
      const corsia = pri;
      const ritento = corsia === 'background' ? ritentiBackground.shift() : undefined;
      if (ritento) {
        ritento();
        continue;
      }
      const lavoro = code[corsia].shift()!;
      inVolo[corsia]++;
      void lavoro().finally(() => {
        inVolo[corsia]--;
        pompa();
      });
    }
  }
  function richiesta(pri: Priorita, metodo: string, path: string, body?: unknown, solo429 = false): Promise<unknown> {
    // Sola lettura (#148): niente rete, niente gettoni, niente coda. Il confronto è sul metodo normalizzato: "get", " GET" e simili non sfuggono.
    if (o.soloLettura === true && metodo.trim().toUpperCase() !== 'GET') return Promise.reject(new ErroreClickUpSolaLettura());
    return new Promise((ok, ko) => {
      if (pri === 'interattiva' && code.interattiva.length >= CODA_INTERATTIVA_MAX) {
        o.log?.warn({ evento: 'clickup_coda_piena', inAttesa: code.interattiva.length }, 'coda ClickUp piena');
        ko(new ErroreCodaClickUpPiena());
        return;
      }
      // I tempi si prendono qui: il lavoro può partire da un contesto diverso da quello di chi l'ha chiesto.
      const tempi = tempiCorrenti();
      if (tempi) tempi.richieste++;
      const chiesta = adesso();
      code[pri].push(async () => {
        const partita = adesso();
        if (tempi) tempi.attesaMs += partita - chiesta;
        try {
          ok(await una(pri, metodo, path, body, solo429));
        } catch (e) {
          ko(e);
        } finally {
          if (tempi) tempi.clickupMs += adesso() - partita;
        }
      });
      pompa();
    });
  }

  // Campi delle liste e nomi degli spazi: solo memoria, TTL di 3 minuti come la cache del portale (#65); dopo, si rileggono.
  const oraCache = o.oraCache ?? Date.now;
  const cacheCampi = new Map<string, { v: CampoLista[]; fino: number }>();
  const cacheStati = new Map<string, { v: StatoLista[]; fino: number }>();
  const cacheSpazi = new Map<string, { v: string; fino: number }>();
  const cacheListeSpazio = new Map<string, { v: ListaSpazio[]; fino: number }>();
  let cacheMembri: { v: MembroClickUp[]; fino: number } | undefined;
  let cacheElencoSpazi: { v: SpazioClickUp[]; fino: number } | undefined;
  /** Id del workspace per la lettura d'insieme delle sottotask: non cambia, vale per tutto il processo. */
  let idWorkspace: string | undefined;
  const corsie = {} as Record<Priorita, ClickUpApi>;

  function costruisci(pri: Priorita): ClickUpApi {
    const rich = (metodo: string, path: string, body?: unknown) => richiesta(pri, metodo, path, body);
    const corpoTask = (t: NuovaTask) => ({
      name: t.nome,
      markdown_description: t.descrizione,
      custom_fields: t.campi,
      ...(t.parent ? { parent: t.parent } : {}),
      ...(t.stato ? { status: t.stato } : {}),
      ...(t.priorita !== undefined ? { priority: t.priorita } : {}),
      ...(t.assegnatari?.length ? { assignees: t.assegnatari.map(Number) } : {}),
    });
    const formaInattesa = () => new ErroreClickUp(422, 'ClickUp: risposta di forma inattesa sulle sottotask');

    async function pagine(listId: string, extra: string, archiviate = true, campi?: FiltroCampo[], soloPadri = false): Promise<RawTask[]> {
      const out: RawTask[] = [];
      for (const archived of archiviate ? ['false', 'true'] : ['false']) {
        for (let page = 0; page < 1000; page++) {
          const r = (await rich('GET', `/list/${encodeURIComponent(listId)}/task?include_closed=true&subtasks=${soloPadri ? 'false' : 'true'}&archived=${archived}&page=${page}${extra}`)) as {
            tasks: RawTask[];
            last_page?: boolean;
          };
          out.push(...r.tasks);
          if (r.last_page !== false || r.tasks.length === 0) break;
        }
      }
      // ClickUp può ignorare un filtro (su un campo custom o sulle subtask): si ricontrolla qui, così un filtro ignorato non fa passare tutte le task.
      const visibili = soloPadri ? out.filter((t) => !t.parent) : out;
      return campi?.length ? visibili.filter((t) => campi.every((c) => valoreUguale(t.custom_fields?.find((x) => x.id === c.campoId)?.value, c.valore))) : visibili;
    }

    return {
      campiConfigurati: o.campi,
      async cercaPerChiave(listId, chiave) {
        // Il campo può contenere più chiavi (proforma + fattura): si cerca tra le task con il campo compilato.
        const filtro = encodeURIComponent(JSON.stringify([{ field_id: o.campi.chiave, operator: 'IS NOT NULL' }]));
        const tasks = await pagine(listId, `&custom_fields=${filtro}`);
        return tasks.filter((t) => contieneChiave(infoTask(t, o.campi).chiave, chiave)).map((t) => t.id);
      },
      async creaTask(listId, t) {
        const r = (await rich('POST', `/list/${encodeURIComponent(listId)}/task`, corpoTask(t))) as { id: string };
        return r.id;
      },
      async creaTaskLetta(listId, t) {
        const r = (await richiesta(pri, 'POST', `/list/${encodeURIComponent(listId)}/task`, corpoTask(t), true)) as RawTaskCrm;
        return taskCrm(r);
      },
      async campioneLista(listId) {
        const out: TaskCrm[] = [];
        for (let page = 0; page < 3; page++) {
          const r = (await richiesta(pri, 'GET', `/list/${encodeURIComponent(listId)}/task?include_closed=true&subtasks=true&archived=false&page=${page}`, undefined, true)) as { tasks: RawTaskCrm[]; last_page?: boolean };
          out.push(...r.tasks.map(taskCrm));
          if (r.last_page !== false || r.tasks.length === 0) break;
        }
        return out;
      },
      async sottotaskDi(progettoId) {
        if (idWorkspace === undefined) {
          const r = (await rich('GET', '/team')) as { teams?: { id?: string | number }[] };
          // Con più workspace non si sa quale sia: niente lettura d'insieme.
          const id = r.teams?.length === 1 ? r.teams[0]!.id : undefined;
          if (id === undefined || id === null || String(id) === '') throw formaInattesa();
          idWorkspace = String(id);
        }
        const out: SottotaskLetta[] = [];
        // Tre pagine bastano (le sottotask di 2° livello sono al massimo 30); ciò che resta fuori si legge una per una.
        for (let page = 0; page < 3; page++) {
          const r = (await rich(
            'GET',
            `/team/${encodeURIComponent(idWorkspace)}/task?parent=${encodeURIComponent(progettoId)}&subtasks=true&include_closed=true&include_markdown_description=true&page=${page}`,
          )) as { tasks?: RawTaskDettaglio[]; last_page?: boolean };
          if (!Array.isArray(r?.tasks)) throw formaInattesa();
          // Una task senza madre tra i risultati vuol dire che il filtro `parent` è stato ignorato: non ci si fida di niente.
          if (r.tasks.some((x) => !x?.parent)) throw formaInattesa();
          for (const x of r.tasks) out.push({ ...taskCrm(x), descrizione: x.markdown_description || x.description || x.text_content || '', conDescrizione: 'markdown_description' in x });
          if (r.last_page === true || r.tasks.length === 0 || (r.last_page === undefined && r.tasks.length < 100)) break;
        }
        return out;
      },
      async elencaTaskCrm(listId, opz = {}) {
        return ((await pagine(listId, parametriFiltri(opz), opz.archiviate !== false, opz.campi, opz.soloPadri === true)) as RawTaskCrm[]).map(taskCrm);
      },
      async aggiornaTask(taskId, mod) {
        await rich('PUT', `/task/${encodeURIComponent(taskId)}`, {
          ...(mod.nome !== undefined ? { name: mod.nome } : {}),
          ...(mod.stato !== undefined ? { status: mod.stato } : {}),
          ...(mod.priorita !== undefined ? { priority: mod.priorita } : {}),
          ...(mod.assegnatari ? { assignees: { add: mod.assegnatari.aggiungi.map(Number), rem: mod.assegnatari.togli.map(Number) } } : {}),
        });
      },
      async modificaRelazione(taskId, campo, mod) {
        await rich('POST', `/task/${encodeURIComponent(taskId)}/field/${encodeURIComponent(campo)}`, { value: { add: mod.aggiungi, rem: mod.togli } });
      },
      async membri() {
        const c = cacheMembri;
        if (c && c.fino > oraCache()) return c.v;
        const r = (await rich('GET', '/team')) as { teams?: { members?: { user?: { id?: number | string; username?: string; email?: string } }[] }[] };
        const visti = new Set<string>();
        const v: MembroClickUp[] = [];
        for (const team of r.teams ?? []) for (const m of team.members ?? []) {
          const u = m.user;
          const id = String(u?.id ?? '');
          if (!id || visti.has(id)) continue;
          visti.add(id);
          v.push({ id, nome: String(u?.username ?? ''), email: String(u?.email ?? '') });
        }
        cacheMembri = { v, fino: oraCache() + TTL_CAMPI_MS };
        return v;
      },
      async impostaCampo(taskId, campoId, valore, opzioni) {
        const percorso = `/task/${encodeURIComponent(taskId)}/field/${encodeURIComponent(campoId)}`;
        if (valore === null) await rich('DELETE', percorso);
        // Le etichette (labels) si impostano con l'elenco degli ID; il menu a tendina con l'ID dell'opzione: il valore arriva già nella forma giusta.
        else await rich('POST', percorso, { value: valore, ...(opzioni ? { value_options: opzioni } : {}) });
      },
      async collegaProgetto(taskId, campo, progetto) {
        await rich('POST', `/task/${encodeURIComponent(taskId)}/field/${encodeURIComponent(campo)}`, { value: { add: [progetto], rem: [] } });
      },
      async elencaTask(listId, filtri = {}) {
        return (await pagine(listId, parametriFiltri(filtri), filtri.archiviate !== false, filtri.campi)).map((t) => infoTask(t, o.campi));
      },
      async campiLista(listId) {
        const c = cacheCampi.get(listId);
        if (c && c.fino > oraCache()) return c.v;
        const r = (await rich('GET', `/list/${encodeURIComponent(listId)}/field`)) as {
          fields: { id: string; name: string; type: string; type_config?: { options?: { id: string; name: string }[] } }[];
        };
        const campi = r.fields.map((x) => ({ id: x.id, name: x.name, type: x.type, options: (x.type_config?.options ?? []).map((op) => ({ id: op.id, name: op.name })) }));
        cacheCampi.set(listId, { v: campi, fino: oraCache() + TTL_CAMPI_MS });
        return campi;
      },
      async nomeLista(listId) {
        const r = (await rich('GET', `/list/${encodeURIComponent(listId)}`)) as { name?: string };
        return r.name || listId;
      },
      async statiLista(listId) {
        const c = cacheStati.get(listId);
        if (c && c.fino > oraCache()) return c.v;
        const r = (await rich('GET', `/list/${encodeURIComponent(listId)}`)) as { statuses?: { status?: string; type?: string; orderindex?: number | string; color?: string | null }[] };
        const stati = (r.statuses ?? [])
          .filter((x) => typeof x.status === 'string' && x.status !== '')
          .map((x, i) => ({ nome: x.status!, tipo: x.type ?? 'custom', ordine: Number.isFinite(Number(x.orderindex)) ? Number(x.orderindex) : i, colore: typeof x.color === 'string' && x.color !== '' ? x.color : null }))
          .sort((a, b) => a.ordine - b.ordine);
        cacheStati.set(listId, { v: stati, fino: oraCache() + TTL_CAMPI_MS });
        return stati;
      },
      async nomeSpazio(spazioId) {
        const c = cacheSpazi.get(spazioId);
        if (c && c.fino > oraCache()) return c.v;
        const r = (await rich('GET', `/space/${encodeURIComponent(spazioId)}`)) as { name?: string };
        const nome = String(r.name ?? '');
        cacheSpazi.set(spazioId, { v: nome, fino: oraCache() + TTL_CAMPI_MS });
        return nome;
      },
      async elencaSpazi() {
        const c = cacheElencoSpazi;
        if (c && c.fino > oraCache()) return c.v;
        const r = (await rich('GET', '/team')) as { teams?: { id?: string | number }[] };
        const visti = new Set<string>();
        const v: SpazioClickUp[] = [];
        // Di norma un solo workspace; un tetto sui workspace e sugli spazi tiene la quota sotto controllo.
        for (const team of (r.teams ?? []).filter((t) => t.id !== undefined && t.id !== null).slice(0, 5)) {
          const s = (await rich('GET', `/team/${encodeURIComponent(String(team.id))}/space?archived=false`)) as { spaces?: { id?: string | number; name?: string }[] };
          for (const x of s.spaces ?? []) {
            const id = x.id === undefined || x.id === null ? '' : String(x.id);
            if (!id || visti.has(id)) continue;
            visti.add(id);
            v.push({ id, nome: String(x.name ?? '') });
          }
        }
        v.sort((a, b) => a.nome.localeCompare(b.nome, 'it') || a.id.localeCompare(b.id));
        const tagliato = v.slice(0, 200);
        cacheElencoSpazi = { v: tagliato, fino: oraCache() + TTL_CAMPI_MS };
        return tagliato;
      },
      async listeSpazio(spazioId) {
        const c = cacheListeSpazio.get(spazioId);
        if (c && c.fino > oraCache()) return c.v;
        const id = encodeURIComponent(spazioId);
        const cartelle = (await rich('GET', `/space/${id}/folder?archived=false`)) as { folders?: { name?: string; hidden?: boolean; lists?: { id?: string | number; name?: string }[] }[] };
        const libere = (await rich('GET', `/space/${id}/list?archived=false`)) as { lists?: { id?: string | number; name?: string }[] };
        const out: ListaSpazio[] = [];
        for (const l of libere.lists ?? []) if (l.id !== undefined && l.id !== null) out.push({ id: String(l.id), nome: String(l.name ?? ''), cartella: null });
        for (const f of cartelle.folders ?? []) for (const l of f.lists ?? []) if (l.id !== undefined && l.id !== null) out.push({ id: String(l.id), nome: String(l.name ?? ''), cartella: String(f.name ?? '') || null });
        // Prima quelle senza cartella, poi per cartella e nome: ordine stabile per il menu. Un tetto ragionevole: nessuno spazio ne ha migliaia.
        out.sort((a, b) => (a.cartella ?? '').localeCompare(b.cartella ?? '', 'it') || a.nome.localeCompare(b.nome, 'it') || a.id.localeCompare(b.id));
        const v = out.slice(0, 500);
        cacheListeSpazio.set(spazioId, { v, fino: oraCache() + TTL_CAMPI_MS });
        return v;
      },

      async leggiTask(taskId) {
        const r = (await rich('GET', `/task/${encodeURIComponent(taskId)}?include_subtasks=true&include_markdown_description=true`)) as RawTaskDettaglio;
        return taskDettaglio(r);
      },
      async commenti(taskId) {
        const out: Commento[] = [];
        const visti = new Set<string>();
        let coda = '';
        while (out.length < COMMENTI_MAX) {
          const r = (await rich('GET', `/task/${encodeURIComponent(taskId)}/comment${coda}`)) as { comments?: RawCommento[] };
          const pagina = r.comments ?? [];
          // Le pagine possono ripetere un commento (si riparte dall'ultimo ricevuto): ogni id una volta sola.
          const prima = out.length;
          for (const c of pagina.map(commento)) if (!visti.has(c.id)) (visti.add(c.id), out.push(c));
          // Pagina corta, o senza commenti nuovi (ClickUp ha ripetuto la stessa): finito, mai un giro infinito.
          if (pagina.length < COMMENTI_PAGINA || out.length === prima) break;
          // Pagina successiva: si riparte dall'ultimo commento ricevuto (data e ID).
          const ultimo = pagina[pagina.length - 1]!;
          coda = `?start=${encodeURIComponent(String(ultimo.date ?? ''))}&start_id=${encodeURIComponent(String(ultimo.id ?? ''))}`;
        }
        return out.slice(0, COMMENTI_MAX);
      },
      async aggiungiCommento(taskId, testo) {
        const r = (await rich('POST', `/task/${encodeURIComponent(taskId)}/comment`, { comment_text: testo, notify_all: false })) as { id?: string | number };
        return String(r.id ?? '');
      },
      async cercaPerCampo(listId, campoId, valore) {
        const filtro = encodeURIComponent(JSON.stringify([{ field_id: campoId, operator: '=', value: valore }]));
        const r = (await rich('GET', `/list/${encodeURIComponent(listId)}/task?include_closed=true&subtasks=true&archived=false&page=0&custom_fields=${filtro}`)) as { tasks: RawTaskCrm[] };
        return r.tasks.map(taskCrm);
      },
      async archiviaTask(taskId) {
        await rich('PUT', `/task/${encodeURIComponent(taskId)}`, { archived: true });
      },
      interattivo: () => corsie.interattiva,
    };
  }

  corsie.background = costruisci('background');
  corsie.interattiva = costruisci('interattiva');
  return corsie.background;
}

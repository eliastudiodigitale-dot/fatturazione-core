#!/usr/bin/env node
// Riempie il campo a tendina Business (voci visual, reti, heyciar) sulle task ESISTENTI di "proforme e fatture" (901518874514) e CLIENTI (901517949675).
// Lo lancia ELIA dal Mac con il proprio token:  node scripts/clickup/business-esistenti.ts   (Node 24, nessuna dipendenza).
// Guida: docs/clickup-business.md. Decisioni di riferimento: #59, #66, #67, #80, #86.
//
// Modi:
//  - (default) ANTEPRIMA: solo richieste GET; scrive anteprima.json e riepilogo.md con id di task, voce dedotta, motivo e conteggi;
//  - --scrivi: rifà la lettura, mostra l'anteprima e chiede di digitare SI (non esiste un'opzione che salti la conferma); prima di ogni scrittura salva
//    annullo.json; scrive con POST /task/{id}/field/{campo};
//  - --ripristina <annullo.json>: rimette com'erano le task scritte (stessa conferma SI).
//
// Regole fisse:
//  - il token si legge da CLICKUP_API_TOKEN oppure si chiede nascosto (senza eco); non si stampa, non si scrive in nessun file e non si accetta da riga di comando;
//  - MAI dati personali in uscita: niente nomi di task, descrizioni, email, valori di altri campi. Nei file e a schermo solo id di task, id di spazi, voci
//    (visual, reti, heyciar), motivi e conteggi. I testi arrivati da ClickUp non entrano mai nell'output;
//  - massimo 30 richieste al minuto (il servizio ne usa 40 di 100, #29: il token è condiviso); 429 rispettati (Retry-After); retry sui 5xx;
//  - un Business già compilato e diverso dal dedotto non si sovrascrive mai; le task non deducibili non si scrivono;
//  - non legge né scrive file .env, non usa variabili d'ambiente oltre a CLICKUP_API_TOKEN (#86).
// Solo sintassi "erasable" di TypeScript, così Node 24 lo esegue direttamente. Auto-contenuto: nessun import da src/.
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = Record<string, any>;

export const VERSIONE_SCRIPT = '1';
export const NOME_SCRIPT = 'business-esistenti';
export const API_URL = 'https://api.clickup.com/api/v2';
export const RPM_MASSIMO = 30;
const PAGINA = 100;

/** Spazio "P.Iva": centro comune, non è un'attività (#66, #80). */
export const SPAZIO_PIVA = '1201170000003146';
/** Attività per id dello spazio ClickUp (#73, #80). Costante dello script: non è una variabile d'ambiente (#86). */
export const ATTIVITA_PER_SPAZIO: Readonly<Record<string, string>> = {
  '901510121735': 'reti',
  '90158195857': 'visual',
  '1201170000006998': 'heyciar',
};
/** Nomi con cui si cerca la voce nel menu Business (come src/business-clickup.ts, usato dal worker: il nome breve o il dominio). */
export const NOMI_VOCE: Readonly<Record<string, string[]>> = {
  reti: ['reti', 'reti.gazzolaelia.it'],
  visual: ['visual', 'visual.gazzolaelia.it'],
  heyciar: ['heyciar', 'heyciar.it'],
};
export const LISTA_DOCUMENTI = '901518874514';
export const LISTA_CLIENTI = '901517949675';
/** Liste CRM (cartella CRM 901514487232): fuori dalla scrittura, solo conteggi con --conta-crm. */
export const LISTE_CRM: readonly string[] = ['901524245091', '901524333690'];
/** Campo relazione "progetto-rif" di "proforme e fatture" (da n8n/auto-proforma-servizio.json). */
export const CAMPO_PROGETTO_DOCUMENTI = 'ce95ab64-a43b-4a75-bc93-ec8a4cbb8410';

export interface Opzioni {
  token: string;
  uscita: string;
  scrivi: boolean;
  ripristina?: string;
  campoProgetto: string;
  campoProgettoClienti?: string;
  /** L'attività di un cliente è l'unione di quelle dedotte dai suoi documenti (nessun campo relazione in CLIENTI). */
  clientiDaiDocumenti: boolean;
  campoClienteDocumenti?: string;
  contaCrm: boolean;
  rpm: number;
  apiUrl: string;
  maxPagineTask: number;
  listaDocumenti: string;
  listaClienti: string;
  listeCrm: string[];
}

export interface Dipendenze {
  fetchFn: typeof fetch;
  ora: () => number;
  dormi: (ms: number) => Promise<void>;
  out: (riga: string) => void;
  /** Vero solo se la persona ha digitato esattamente SI. */
  conferma: (domanda: string) => Promise<boolean>;
  scrivi: (percorso: string, contenuto: string) => Promise<void>;
  creaCartella: (percorso: string) => Promise<void>;
  leggi: (percorso: string) => Promise<string>;
  esiste: (percorso: string) => Promise<boolean>;
}

export class ErroreHttp extends Error {
  stato: number;
  constructor(stato: number, messaggio: string) {
    super(messaggio);
    this.stato = stato;
  }
}

const ID_VALIDO = /^[A-Za-z0-9_-]{1,64}$/;
const idSicuro = (v: unknown): string | null => ((typeof v === 'string' || typeof v === 'number') && ID_VALIDO.test(String(v)) ? String(v) : null);
const enc = encodeURIComponent;

export function leggiArgomenti(argv: string[], env: Record<string, string | undefined>): Opzioni | 'aiuto' {
  const o: Opzioni = {
    token: env.CLICKUP_API_TOKEN ?? '',
    uscita: resolve('clickup-business'),
    scrivi: false,
    campoProgetto: CAMPO_PROGETTO_DOCUMENTI,
    clientiDaiDocumenti: false,
    contaCrm: false,
    rpm: RPM_MASSIMO,
    apiUrl: API_URL,
    maxPagineTask: 500,
    listaDocumenti: LISTA_DOCUMENTI,
    listaClienti: LISTA_CLIENTI,
    listeCrm: [...LISTE_CRM],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const valore = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`manca il valore dopo ${a}`);
      return v;
    };
    const id = () => {
      const v = valore();
      if (!ID_VALIDO.test(v)) throw new Error(`${a} vuole un id di campo ClickUp (lettere, cifre, - e _)`);
      return v;
    };
    if (a === '--help' || a === '-h') return 'aiuto';
    else if (a === '--scrivi') o.scrivi = true;
    else if (a === '--ripristina') o.ripristina = resolve(valore());
    else if (a === '--uscita') o.uscita = resolve(valore());
    else if (a === '--campo-progetto') o.campoProgetto = id();
    else if (a === '--campo-progetto-clienti') o.campoProgettoClienti = id();
    else if (a === '--clienti-dai-documenti') o.clientiDaiDocumenti = true;
    else if (a === '--campo-cliente-documenti') {
      o.campoClienteDocumenti = id();
      o.clientiDaiDocumenti = true;
    } else if (a === '--conta-crm') o.contaCrm = true;
    else if (a === '--rpm') {
      const n = Number(valore());
      if (!Number.isFinite(n) || n < 1) throw new Error('--rpm vuole un numero >= 1');
      o.rpm = Math.min(n, RPM_MASSIMO);
    } else throw new Error(`opzione sconosciuta: ${a}`);
  }
  if (o.scrivi && o.ripristina) throw new Error('--scrivi e --ripristina non si usano insieme');
  if (o.clientiDaiDocumenti && o.campoProgettoClienti) throw new Error('--campo-progetto-clienti e --clienti-dai-documenti (o --campo-cliente-documenti) sono alternative: usa solo una delle due');
  return o;
}

export const TESTO_AIUTO = `Uso: node scripts/clickup/business-esistenti.ts [opzioni]
Riempie il campo Business (visual, reti, heyciar) sulle task esistenti di "proforme e fatture" e CLIENTI.
Di default fa solo l'anteprima (solo richieste GET). Non produce mai nomi, email o valori di altri campi.

  (nessuna opzione)            anteprima: scrive anteprima.json e riepilogo.md, non cambia nulla in ClickUp
  --scrivi                     rifà la lettura, mostra l'anteprima e scrive solo dopo che hai digitato SI
  --ripristina <annullo.json>  rimette le task come prima della scrittura (chiede SI)
  --uscita <cartella>          dove scrivere i file (default ./clickup-business/, cartella 0700, file 0600)
  --campo-progetto <id>        campo relazione verso i progetti in "proforme e fatture" (default: progetto-rif, ${CAMPO_PROGETTO_DOCUMENTI})
  --campo-progetto-clienti <id>  campo relazione verso i progetti in CLIENTI (obbligatorio se la lista ne ha più di uno); se CLIENTI non ha relazioni
                               e questa opzione manca, la lista CLIENTI viene saltata con un avviso (i documenti procedono)
  --clienti-dai-documenti      alternativa: l'attività di un cliente è quella dei suoi documenti, se tutti deducibili e nella stessa attività (nessuna richiesta in più)
  --campo-cliente-documenti <id>  campo relazione verso i clienti in "proforme e fatture" (implica --clienti-dai-documenti; se manca si usa
                               l'unico campo relazione diverso da quello del progetto)
  --conta-crm                  mostra anche i conteggi (Business compilato o vuoto) delle liste CRM, senza scriverle
  --rpm <n>                    richieste al minuto (default e massimo ${RPM_MASSIMO})

Il token si legge da CLICKUP_API_TOKEN; se manca viene chiesto nascosto (senza eco).`;

/** Il token personale ClickUp è ASCII stampabile senza spazi: altrimenti fetch rifiuta l'intestazione. */
export const tokenFormaValida = (t: string) => /^[\x21-\x7e]+$/.test(t);
const ERRORE_TOKEN_FORMA = 'il token contiene spazi, a capo o caratteri non ammessi (copiato male?): ricontrolla di averlo incollato intero e senza virgolette';

const sicuro = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(v) ? v : null);

/** Causa tecnica di un errore di fetch, senza segreti: solo un codice o il nome dell'errore. Mai il messaggio, che può contenere il token. */
export function causaRete(e: unknown): string {
  const x = (e ?? {}) as J;
  const codice = sicuro(x.cause?.code) ?? sicuro(x.cause?.errors?.[0]?.code) ?? sicuro(x.code);
  if (codice) return codice;
  if (x.name === 'TypeError' && /header|intestazion/i.test(String(x.message ?? ''))) return 'TypeError: valore di intestazione non valido (controlla i caratteri del token)';
  if (x.name === 'TimeoutError' || x.name === 'AbortError') return 'timeout (20 s senza risposta)';
  return sicuro(x.cause?.name) ?? sicuro(x.name) ?? 'sconosciuta';
}

function tipoContenuto(res: Response): string {
  const v = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  return /^[a-z0-9.+/-]{1,60}$/.test(v) ? v : v ? 'non riconosciuto' : 'assente';
}

type Metodo = 'GET' | 'POST' | 'DELETE';

/**
 * Client: una richiesta alla volta, distanziate (rpm), 429 con Retry-After, retry su 5xx e rete. Con `soloLettura` qualunque metodo diverso da GET è un errore
 * di programmazione e si ferma prima di toccare la rete. Gli errori riportano solo metodo, percorso senza query e stato HTTP.
 */
export function creaClient(o: Opzioni, d: Dipendenze, soloLettura: boolean) {
  const intervallo = Math.ceil(60_000 / o.rpm) + 100;
  let ultima = Number.NEGATIVE_INFINITY;
  let letture = 0;
  let scritture = 0;
  const pulisci = (s: string) => (o.token ? s.split(o.token).join('***') : s);

  async function richiedi(metodo: Metodo, path: string, corpo?: unknown): Promise<J> {
    if (metodo !== 'GET' && soloLettura) throw new Error(`richiesta ${metodo} non consentita in anteprima`);
    let tentativi429 = 0;
    let tentativiAltri = 0;
    let causa = 'rete';
    const percorsoBreve = path.split('?')[0];
    for (;;) {
      const attesa = ultima + intervallo - d.ora();
      if (attesa > 0) await d.dormi(attesa);
      ultima = d.ora();
      if (metodo === 'GET') letture++;
      else scritture++;
      let res: Response | undefined;
      try {
        res = await d.fetchFn(`${o.apiUrl}${path}`, {
          method: metodo,
          headers: { Authorization: o.token, Accept: 'application/json', ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (e) {
        res = undefined;
        const c = causaRete(e);
        causa = c.startsWith('TypeError:') ? `richiesta non valida (causa: ${c})` : `rete (causa: ${c})`;
      }
      if (res && res.ok) {
        if (metodo !== 'GET') {
          await res.text().catch(() => undefined); // l'esito di una scrittura è lo stato; il corpo non serve
          return {};
        }
        try {
          return (await res.json()) as J;
        } catch {
          causa = `risposta non JSON (HTTP ${res.status}, content-type ${tipoContenuto(res)})`;
          res = undefined;
        }
      }
      const stato = res?.status ?? 0;
      if (stato === 429) {
        if (++tentativi429 > 6) throw new ErroreHttp(429, `ClickUp ${metodo} ${percorsoBreve} -> 429 (troppi tentativi)`);
        const ra = Number(res!.headers.get('retry-after'));
        const reset = Number(res!.headers.get('x-ratelimit-reset'));
        let ms = 60_000;
        if (Number.isFinite(ra) && res!.headers.get('retry-after') !== null) ms = ra * 1000;
        else if (Number.isFinite(reset) && res!.headers.get('x-ratelimit-reset') !== null) ms = reset * 1000 - d.ora();
        await d.dormi(Math.min(Math.max(ms, 1000), 120_000));
        continue;
      }
      if (stato === 0 || stato >= 500) {
        // Anche le scritture si ripetono: impostare o svuotare un campo è idempotente.
        if (++tentativiAltri > 3) throw new ErroreHttp(stato, pulisci(`ClickUp ${metodo} ${percorsoBreve} -> ${stato || causa}`));
        await d.dormi(1000 * 2 ** tentativiAltri);
        continue;
      }
      throw new ErroreHttp(stato, pulisci(`ClickUp ${metodo} ${percorsoBreve} -> ${stato}`));
    }
  }
  return {
    get: (path: string) => richiedi('GET', path),
    imposta: (taskId: string, campoId: string, valore: string) => richiedi('POST', `/task/${enc(taskId)}/field/${enc(campoId)}`, { value: valore }),
    svuota: (taskId: string, campoId: string) => richiedi('DELETE', `/task/${enc(taskId)}/field/${enc(campoId)}`),
    letture: () => letture,
    scritture: () => scritture,
    intervallo,
  };
}
type Client = ReturnType<typeof creaClient>;

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Regola delle voci: copia di src/business-clickup.ts (norm, opzionePerNome; il worker la riesporta). Un test confronta i risultati con quelli del worker.

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Opzione di un menu a tendina scelta per nome: "serrandasu.it" trova "Serrandasu.it", "serrandasu" o "SERRANDASU". (Copia di src/business-clickup.ts.) */
export function opzionePerNome(campo: { options: { id: string; name: string }[] } | undefined, nomi: string[]): string | undefined {
  if (!campo) return undefined;
  const cerca = nomi.flatMap((n) => [norm(n), norm(n.replace(/\.[a-z]{2,}$/i, ''))]).filter(Boolean);
  return campo.options.find((o) => cerca.includes(norm(o.name)))?.id;
}

/** Tutte le opzioni che la stessa regola troverebbe: più di una = voce ambigua, non si scrive. */
export function opzioniPerNome(campo: { options: { id: string; name: string }[] }, nomi: string[]): string[] {
  const cerca = nomi.flatMap((n) => [norm(n), norm(n.replace(/\.[a-z]{2,}$/i, ''))]).filter(Boolean);
  return [...new Set(campo.options.filter((o) => cerca.includes(norm(o.name))).map((o) => o.id))];
}

export interface OpzioneCampo {
  id: string;
  name: string;
  ordine: string | null;
}
export interface CampoLista {
  id: string;
  name: string;
  type: string;
  options: OpzioneCampo[];
}
type VoceRisolta = { opzione: OpzioneCampo } | { problema: 'mancante' | 'ambigua' };

export function risolviVoci(campo: CampoLista): Record<string, VoceRisolta> {
  const r: Record<string, VoceRisolta> = {};
  for (const [chiave, nomi] of Object.entries(NOMI_VOCE)) {
    const tutte = opzioniPerNome(campo, nomi);
    const scelta = opzionePerNome(campo, nomi);
    if (!scelta) r[chiave] = { problema: 'mancante' };
    else if (tutte.length > 1) r[chiave] = { problema: 'ambigua' };
    else r[chiave] = { opzione: campo.options.find((x) => x.id === scelta)! };
  }
  return r;
}

const valoreVuoto = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** ClickUp restituisce il valore di un menu come indice dell'opzione (numero) o come id: si accettano entrambi. Lo 0 è un valore valido (prima voce). */
export function opzioneDelValore(campo: CampoLista, v: unknown): OpzioneCampo | undefined {
  if (valoreVuoto(v)) return undefined;
  const s = String(v);
  return campo.options.find((o) => o.id === s || (o.ordine !== null && o.ordine === s));
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Lettura

type Spazio = { ok: true; spazio: string } | { ok: false };

/** 4xx (tranne 401 e 429) = la task non si può leggere: si classifica. 401, 429 finiti, 5xx e rete fermano tutto. */
const nonLeggibile = (e: unknown) => e instanceof ErroreHttp && e.stato >= 400 && e.stato < 500 && e.stato !== 401 && e.stato !== 429;

/** Spazio di un progetto: GET /task/{id} (space.id); se manca, GET /list/{id} della sua lista (space.id). Cache per non ripetere le richieste. */
function creaRisolutoreSpazi(get: Client['get']) {
  const perTask = new Map<string, Spazio>();
  const perLista = new Map<string, Spazio>();
  async function spazioDiLista(listaId: string): Promise<Spazio> {
    const c = perLista.get(listaId);
    if (c) return c;
    let r: Spazio = { ok: false };
    try {
      const s = idSicuro(((await get(`/list/${enc(listaId)}`)).space ?? {}).id);
      if (s) r = { ok: true, spazio: s };
    } catch (e) {
      if (!nonLeggibile(e)) throw e;
    }
    perLista.set(listaId, r);
    return r;
  }
  async function spazioDiTask(id: string): Promise<Spazio> {
    if (!id) return { ok: false };
    const c = perTask.get(id);
    if (c) return c;
    let r: Spazio = { ok: false };
    try {
      const t = await get(`/task/${enc(id)}`);
      const s = idSicuro((t.space ?? {}).id);
      if (s) r = { ok: true, spazio: s };
      else {
        const l = idSicuro((t.list ?? {}).id);
        if (l) r = await spazioDiLista(l);
      }
    } catch (e) {
      if (!nonLeggibile(e)) throw e;
    }
    perTask.set(id, r);
    return r;
  }
  return { spazioDiTask };
}

async function leggiCampi(get: Client['get'], listaId: string): Promise<CampoLista[]> {
  const r = await get(`/list/${enc(listaId)}/field`);
  return (Array.isArray(r.fields) ? (r.fields as J[]) : [])
    .map((c) => ({
      id: String(c.id),
      name: String(c.name ?? ''),
      type: String(c.type ?? ''),
      options: (Array.isArray(c.type_config?.options) ? (c.type_config.options as J[]) : []).map((x) => ({
        id: String(x.id),
        name: String(x.name ?? x.label ?? ''),
        ordine: x.orderindex === undefined || x.orderindex === null ? null : String(x.orderindex),
      })),
    }))
    .filter((c) => ID_VALIDO.test(c.id));
}

interface TaskLetta {
  id: string;
  archiviata: boolean;
  subtask: boolean;
  /** Valore grezzo del campo Business (indice o id dell'opzione): non è un dato personale. */
  valore: unknown;
  /** Id delle task collegate dal campo relazione; '' = id non valido (si tratta come non leggibile). */
  collegati: string[];
  /** Id dei clienti collegati (solo nei documenti con --clienti-dai-documenti). */
  clienti: string[];
}

/** Tutte le task di una lista, attive e archiviate, con paginazione. Dei task si tengono solo id, flag e due valori: nessun testo. */
async function leggiTask(get: Client['get'], listaId: string, campoBusiness: string | null, campoRelazione: string | null, campoCliente: string | null, maxPagine: number): Promise<TaskLetta[]> {
  const viste = new Map<string, TaskLetta>();
  for (const archiviata of [false, true]) {
    let finita = false;
    for (let pagina = 0; pagina < maxPagine; pagina++) {
      const r = await get(`/list/${enc(listaId)}/task?page=${pagina}&include_closed=true&subtasks=true&archived=${archiviata}`);
      const tasks: J[] = Array.isArray(r.tasks) ? r.tasks : [];
      for (const t of tasks) {
        const id = idSicuro(t.id);
        if (!id || viste.has(id)) continue;
        const campi: J[] = Array.isArray(t.custom_fields) ? t.custom_fields : [];
        const valoreDi = (cid: string | null) => (cid ? campi.find((f) => String(f.id) === cid)?.value : undefined);
        const rel = valoreDi(campoRelazione);
        const idsDi = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map((x) => idSicuro(typeof x === 'object' && x !== null ? (x as J).id : x) ?? '') : []);
        viste.set(id, {
          id,
          archiviata,
          subtask: Boolean(t.parent),
          valore: valoreDi(campoBusiness),
          collegati: idsDi(rel),
          clienti: idsDi(valoreDi(campoCliente)).filter(Boolean),
        });
      }
      if (r.last_page === true || tasks.length === 0 || (r.last_page === undefined && tasks.length < PAGINA)) {
        finita = true;
        break;
      }
    }
    if (!finita) throw new Error(`lista ${listaId}: più di ${maxPagine} pagine di task, mi fermo`);
  }
  return [...viste.values()];
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Analisi

export type EsitoTask = 'scrivi' | 'gia_ok' | 'conflitto' | 'non_deducibile' | 'bloccata';
export interface TaskOut {
  id: string;
  lista: string;
  archiviata: boolean;
  esito: EsitoTask;
  /** Voce dedotta (visual, reti, heyciar). */
  voce?: string;
  motivo?: string;
  /** Per i conflitti: voce già presente (visual, reti, heyciar, altra, non_riconosciuta). Mai il nome dell'opzione. */
  presente?: string;
  business_compilato?: boolean;
  spazi?: string[];
  /** Solo clienti dedotti dai documenti: quanti documenti del cliente non si sono potuti dedurre. */
  documenti_non_deducibili?: number;
}
export interface CampoElenco {
  id: string;
  nome: string;
  tipo: string;
}
export interface ListaOut {
  id: string;
  ruolo: 'documenti' | 'clienti';
  campo_business_id: string | null;
  campo_relazione_id: string | null;
  /** Da dove si ricava l'attività: dai progetti collegati o (clienti, --clienti-dai-documenti) dai documenti. */
  origine: 'progetti' | 'documenti';
  /** Lista non analizzata per un problema suo (campo relazione assente, ambiguo o inesistente...): l'altra lista procede. */
  saltata: { codice: string; testo: string } | null;
  /** Se la lista è saltata: tutti i campi (id, nome, tipo; solo struttura) per scegliere l'opzione giusta. */
  campi_lista: CampoElenco[] | null;
  task_totali: number;
  attive: number;
  archiviate: number;
  subtask: number;
  esaminate: number;
  da_scrivere: number;
  gia_ok: number;
  conflitti: number;
  non_deducibili: number;
  bloccate: number;
  per_voce: Record<string, number>;
  motivi: Record<string, number>;
  avvisi: string[];
  bloccata: boolean;
}
export interface CrmOut {
  id: string;
  campo_business_id: string | null;
  avvisi: string[];
  task_totali: number;
  subtask: number;
  business_compilato: number;
  business_vuoto: number;
  per_voce: Record<string, number>;
}
export interface Scrittura {
  task: string;
  lista: string;
  campo: string;
  voce: string;
  opzione: string;
  ordine: string | null;
}
export interface Analisi {
  liste: ListaOut[];
  task: TaskOut[];
  scritture: Scrittura[];
  crm: CrmOut[];
}

/** Tipi di campo che collegano due task: "list_relationship" (come lo restituisce l'API per le Relazioni) e "tasks" (relazione generica tra task). [DA VERIFICARE sulla lista reale] */
export const TIPI_RELAZIONE: readonly string[] = ['list_relationship', 'tasks'];
const eRelazione = (c: CampoLista) => TIPI_RELAZIONE.includes(c.type);

/** Nome di un campo mostrabile: solo caratteri di un nome normale (niente @, a capo, testi lunghi); altrimenti un segnaposto. Sono nomi di struttura, mai valori. */
export const nomeSicuro = (n: string): string => {
  const t = n.trim();
  return /^[A-Za-z0-9\u00c0-\u00ff _.()/+-]{1,40}$/.test(t) ? t : '(nome non mostrabile)';
};
const tipoSicuro = (t: string): string => sicuro(t) ?? '?';
const elencoCampi = (campi: CampoLista[]): CampoElenco[] => campi.map((c) => ({ id: c.id, nome: nomeSicuro(c.name), tipo: tipoSicuro(c.type) }));

interface Saltata {
  codice: string;
  testo: string;
}
type RisRelazione = { campo: CampoLista } | { saltata: Saltata };

/** Campo relazione di una lista: quello indicato, oppure l'unico presente. Un problema non è un errore: la lista si salta con un avviso. */
function cercaRelazione(campi: CampoLista[], richiesto: string | undefined, opzione: string): RisRelazione {
  const rel = campi.filter(eRelazione);
  const elenco = rel.map((c) => `${c.id} (${nomeSicuro(c.name)}, ${tipoSicuro(c.type)})`).join(', ') || 'nessuno';
  const tipi = TIPI_RELAZIONE.join(' o ');
  if (richiesto) {
    const c = rel.find((x) => x.id === richiesto);
    if (!c) return { saltata: { codice: 'campo_relazione_inesistente', testo: `il campo ${richiesto} non è tra i campi di relazione della lista (tipo ${tipi}). Campi di relazione trovati: ${elenco}. Indica quello giusto con ${opzione} <id>` } };
    return { campo: c };
  }
  if (rel.length === 1) return { campo: rel[0]! };
  if (rel.length) return { saltata: { codice: 'piu_campi_relazione', testo: `ci sono più campi di relazione (tipo ${tipi}): ${elenco}. Indica quello verso i progetti con ${opzione} <id>` } };
  return { saltata: { codice: 'nessun_campo_relazione', testo: `nessun campo di relazione (tipo ${tipi}) nella lista. Se esiste con un altro tipo, scegli il suo id dall'elenco dei campi e indicalo con ${opzione} <id>` } };
}

function listaBase(ruolo: 'documenti' | 'clienti', listaId: string, origine: 'progetti' | 'documenti'): ListaOut {
  return {
    id: listaId,
    ruolo,
    campo_business_id: null,
    campo_relazione_id: null,
    origine,
    saltata: null,
    campi_lista: null,
    task_totali: 0,
    attive: 0,
    archiviate: 0,
    subtask: 0,
    esaminate: 0,
    da_scrivere: 0,
    gia_ok: 0,
    conflitti: 0,
    non_deducibili: 0,
    bloccate: 0,
    per_voce: Object.fromEntries(Object.keys(NOMI_VOCE).map((k) => [k, 0])),
    motivi: {},
    avvisi: [],
    bloccata: false,
  };
}

/** Attività dedotte dai documenti per ogni cliente (solo con --clienti-dai-documenti). */
type PerCliente = Map<string, { chiavi: Set<string>; nonDeducibili: number }>;

interface Preparata {
  ruolo: 'documenti' | 'clienti';
  id: string;
  campi: CampoLista[];
  relazione: CampoLista | null;
  /** Solo documenti: campo relazione verso i clienti. */
  campoCliente: CampoLista | null;
  saltata: Saltata | null;
}

async function analizzaLista(
  client: Client,
  spazi: ReturnType<typeof creaRisolutoreSpazi>,
  o: Opzioni,
  d: Dipendenze,
  p: Preparata,
  perClienteIn: PerCliente | null,
): Promise<{ lista: ListaOut; task: TaskOut[]; scritture: Scrittura[]; perCliente: PerCliente | null }> {
  const { ruolo, id: listaId, campi, relazione, campoCliente } = p;
  const get = client.get;

  const avvisi: string[] = [];
  const candidati = campi.filter((c) => norm(c.name) === 'business');
  let campoBusiness: CampoLista | null = null;
  if (candidati.length === 0) avvisi.push('campo_business_mancante');
  else if (candidati.length > 1) avvisi.push('campo_business_duplicato');
  else if (candidati[0]!.type !== 'drop_down') avvisi.push('campo_business_non_a_tendina');
  else campoBusiness = candidati[0]!;

  d.out(`[${ruolo}] lista ${listaId}: leggo le task...`);
  const lette = await leggiTask(get, listaId, campoBusiness?.id ?? null, relazione?.id ?? null, ruolo === 'documenti' ? (campoCliente?.id ?? null) : null, o.maxPagineTask);
  const lista: ListaOut = {
    ...listaBase(ruolo, listaId, perClienteIn ? 'documenti' : 'progetti'),
    campo_business_id: campoBusiness?.id ?? null,
    campo_relazione_id: relazione?.id ?? null,
    task_totali: lette.length,
    attive: lette.filter((t) => !t.archiviata).length,
    archiviate: lette.filter((t) => t.archiviata).length,
    subtask: lette.filter((t) => t.subtask).length,
    avvisi,
  };
  if (!campoBusiness) {
    // Senza il campo non si può scrivere: non si spendono richieste per dedurre.
    lista.bloccata = true;
    d.out(`[${ruolo}] AVVISO: ${avvisi.join(', ')}: nessuna scrittura per questa lista.`);
    return { lista, task: [], scritture: [], perCliente: null };
  }

  const voci = risolviVoci(campoBusiness);
  const chiaveDiOpzione = new Map<string, string>();
  for (const [k, v] of Object.entries(voci)) if ('opzione' in v) chiaveDiOpzione.set(v.opzione.id, k);

  const esami = lette.filter((t) => !t.subtask);
  lista.esaminate = esami.length;
  const out: TaskOut[] = [];
  const scritture: Scrittura[] = [];
  const chiaviNecessarie = new Set<string>();
  const perCliente: PerCliente | null = ruolo === 'documenti' && campoCliente ? new Map() : null;
  let n = 0;
  for (const t of esami) {
    if (++n % 25 === 0) d.out(`[${ruolo}] esaminate ${n}/${esami.length}`);
    const compilato = !valoreVuoto(t.valore);
    // deduzione: dallo spazio dei progetti collegati oppure (clienti con --clienti-dai-documenti) dalle attività dei documenti
    let motivo: string | null = null;
    let spaziTrovati: string[] = [];
    let chiave: string | null = null;
    let docNonDed = 0;
    if (perClienteIn) {
      // Lettura prudente: un solo documento non deducibile basta a lasciare il cliente non deducibile (non si indovina).
      const info = perClienteIn.get(t.id);
      if (!info) motivo = 'nessun_documento_deducibile'; // nessun documento collegato (o nessuno letto)
      else if (info.nonDeducibili > 0) {
        motivo = 'documenti_non_deducibili';
        docNonDed = info.nonDeducibili;
      } else if (info.chiavi.size > 1) motivo = 'piu_attivita';
      else chiave = [...info.chiavi][0]!;
    } else if (t.collegati.length === 0) motivo = 'nessun_progetto';
    else {
      const trovati = new Set<string>();
      for (const id of t.collegati) {
        const s = await spazi.spazioDiTask(id);
        if (!s.ok) {
          motivo = 'progetto_non_leggibile';
          break;
        }
        trovati.add(s.spazio);
      }
      spaziTrovati = [...trovati];
      if (!motivo) {
        if (trovati.size > 1) motivo = 'piu_spazi';
        else {
          const unico = spaziTrovati[0]!;
          if (unico === SPAZIO_PIVA) motivo = 'solo_piva';
          else if (ATTIVITA_PER_SPAZIO[unico]) chiave = ATTIVITA_PER_SPAZIO[unico]!;
          else motivo = 'spazio_sconosciuto';
        }
      }
    }
    if (perCliente) {
      for (const cid of t.clienti) {
        const e = perCliente.get(cid) ?? { chiavi: new Set<string>(), nonDeducibili: 0 };
        if (chiave) e.chiavi.add(chiave);
        else e.nonDeducibili++;
        perCliente.set(cid, e);
      }
    }
    const base = { id: t.id, lista: listaId, archiviata: t.archiviata, ...(docNonDed ? { documenti_non_deducibili: docNonDed } : {}) };
    if (motivo || !chiave) {
      out.push({ ...base, esito: 'non_deducibile', motivo: motivo ?? 'non_deducibile', business_compilato: compilato, ...(spaziTrovati.length ? { spazi: spaziTrovati } : {}) });
      lista.non_deducibili++;
      lista.motivi[motivo!] = (lista.motivi[motivo!] ?? 0) + 1;
      continue;
    }
    chiaviNecessarie.add(chiave);
    const voce = voci[chiave]!;
    if (compilato) {
      const presente = opzioneDelValore(campoBusiness, t.valore);
      if ('opzione' in voce && presente && presente.id === voce.opzione.id) {
        out.push({ ...base, esito: 'gia_ok', voce: chiave });
        lista.gia_ok++;
      } else {
        out.push({ ...base, esito: 'conflitto', voce: chiave, presente: presente ? (chiaveDiOpzione.get(presente.id) ?? 'altra') : 'non_riconosciuta' });
        lista.conflitti++;
      }
      continue;
    }
    if (!('opzione' in voce)) {
      out.push({ ...base, esito: 'bloccata', voce: chiave, motivo: `voce_${voce.problema}` });
      lista.bloccate++;
      continue;
    }
    out.push({ ...base, esito: 'scrivi', voce: chiave });
    lista.da_scrivere++;
    lista.per_voce[chiave] = (lista.per_voce[chiave] ?? 0) + 1;
    scritture.push({ task: t.id, lista: listaId, campo: campoBusiness.id, voce: chiave, opzione: voce.opzione.id, ordine: voce.opzione.ordine });
  }

  // Voce o campo mancante (o ambiguo) per una voce che serve: avviso e nessuna scrittura per tutta la lista.
  for (const k of chiaviNecessarie) {
    const v = voci[k]!;
    if ('problema' in v) avvisi.push(`voce_${v.problema}:${k}`);
  }
  if (avvisi.length) {
    lista.bloccata = true;
    d.out(`[${ruolo}] AVVISO: ${avvisi.join(', ')}: nessuna scrittura per questa lista.`);
    for (const x of out) {
      if (x.esito === 'scrivi') {
        x.esito = 'bloccata';
        x.motivo = 'lista_bloccata';
        lista.bloccate++;
      }
    }
    lista.da_scrivere = 0;
    lista.per_voce = Object.fromEntries(Object.keys(NOMI_VOCE).map((k) => [k, 0]));
    scritture.length = 0;
  }
  return { lista, task: out, scritture, perCliente };
}

/** Solo conteggi delle liste CRM: Business compilato o vuoto, mai scritture. */
async function contaCrm(client: Client, o: Opzioni, d: Dipendenze, listaId: string): Promise<CrmOut> {
  const campi = await leggiCampi(client.get, listaId);
  const candidati = campi.filter((c) => norm(c.name) === 'business');
  const avvisi: string[] = [];
  let campo: CampoLista | null = null;
  if (candidati.length === 0) avvisi.push('campo_business_mancante');
  else if (candidati.length > 1) avvisi.push('campo_business_duplicato');
  else if (candidati[0]!.type !== 'drop_down') avvisi.push('campo_business_non_a_tendina');
  else campo = candidati[0]!;
  d.out(`[crm] lista ${listaId}: conto le task...`);
  const lette = await leggiTask(client.get, listaId, campo?.id ?? null, null, null, o.maxPagineTask);
  const r: CrmOut = {
    id: listaId,
    campo_business_id: campo?.id ?? null,
    avvisi,
    task_totali: lette.length,
    subtask: lette.filter((t) => t.subtask).length,
    business_compilato: 0,
    business_vuoto: 0,
    per_voce: { ...Object.fromEntries(Object.keys(NOMI_VOCE).map((k) => [k, 0])), altra: 0 },
  };
  if (!campo) return r;
  const voci = risolviVoci(campo);
  const chiaveDiOpzione = new Map<string, string>();
  for (const [k, v] of Object.entries(voci)) if ('opzione' in v) chiaveDiOpzione.set(v.opzione.id, k);
  for (const t of lette) {
    if (t.subtask) continue;
    if (valoreVuoto(t.valore)) {
      r.business_vuoto++;
      continue;
    }
    r.business_compilato++;
    const p = opzioneDelValore(campo, t.valore);
    const k = p ? (chiaveDiOpzione.get(p.id) ?? 'altra') : 'altra';
    r.per_voce[k] = (r.per_voce[k] ?? 0) + 1;
  }
  return r;
}

/** Legge i campi di una lista; una lista che non si può leggere (4xx) si salta, un 401, un 5xx o la rete fermano tutto. */
async function preparaLista(client: Client, ruolo: 'documenti' | 'clienti', id: string): Promise<Preparata> {
  try {
    return { ruolo, id, campi: await leggiCampi(client.get, id), relazione: null, campoCliente: null, saltata: null };
  } catch (e) {
    if (!nonLeggibile(e)) throw e;
    return { ruolo, id, campi: [], relazione: null, campoCliente: null, saltata: { codice: 'lista_non_leggibile', testo: `la lista non si può leggere (HTTP ${(e as ErroreHttp).stato})` } };
  }
}

function listaSaltata(p: Preparata, o: Opzioni): ListaOut {
  return { ...listaBase(p.ruolo, p.id, p.ruolo === 'clienti' && o.clientiDaiDocumenti ? 'documenti' : 'progetti'), saltata: p.saltata, campi_lista: elencoCampi(p.campi), avvisi: [`lista_saltata:${p.saltata!.codice}`] };
}

export async function analizza(o: Opzioni, client: Client, d: Dipendenze): Promise<Analisi> {
  const spazi = creaRisolutoreSpazi(client.get);
  const liste: ListaOut[] = [];
  const task: TaskOut[] = [];
  const scritture: Scrittura[] = [];
  // Prima i campi di entrambe le liste e la validazione dei campi relazione, prima di leggere qualunque task. Un problema di una lista (relazione assente,
  // ambigua, inesistente; lista non leggibile) salta quella lista con un avviso e non ferma l'altra.
  const docs = await preparaLista(client, 'documenti', o.listaDocumenti);
  const cli = await preparaLista(client, 'clienti', o.listaClienti);
  if (!docs.saltata) {
    const r = cercaRelazione(docs.campi, o.campoProgetto, '--campo-progetto');
    if ('saltata' in r) docs.saltata = r.saltata;
    else docs.relazione = r.campo;
  }
  if (!cli.saltata) {
    if (o.clientiDaiDocumenti) {
      if (docs.saltata) cli.saltata = { codice: 'documenti_non_disponibili', testo: 'per dedurre i clienti dai documenti serve la lista dei documenti, che è stata saltata (vedi il suo avviso)' };
      else {
        const altri = docs.campi.filter((c) => eRelazione(c) && c.id !== docs.relazione!.id);
        const r = cercaRelazione(altri, o.campoClienteDocumenti, '--campo-cliente-documenti');
        if ('saltata' in r) cli.saltata = { codice: `clienti_nei_documenti_${r.saltata.codice}`, testo: `campo relazione verso i clienti in "proforme e fatture": ${r.saltata.testo}` };
        else docs.campoCliente = r.campo;
      }
    } else {
      const r = cercaRelazione(cli.campi, o.campoProgettoClienti, '--campo-progetto-clienti');
      if ('saltata' in r) cli.saltata = r.saltata;
      else cli.relazione = r.campo;
    }
  }
  let perCliente: PerCliente | null = null;
  for (const p of [docs, cli]) {
    if (!p.saltata && p.ruolo === 'clienti' && o.clientiDaiDocumenti && !perCliente) {
      p.saltata = { codice: 'documenti_non_analizzati', testo: 'i documenti non sono stati dedotti (di solito manca il campo Business a tendina nella lista dei documenti), quindi non si possono dedurre i clienti da essi' };
    }
    if (p.saltata) {
      const l = listaSaltata(p, o);
      liste.push(l);
      d.out(`[${p.ruolo}] LISTA SALTATA (${p.saltata.codice}): ${p.saltata.testo}`);
      d.out(`[${p.ruolo}] campi della lista (id | nome | tipo): ${l.campi_lista!.map((c) => `${c.id} | ${c.nome} | ${c.tipo}`).join('; ') || 'nessuno'}`);
      continue;
    }
    const r = await analizzaLista(client, spazi, o, d, p, p.ruolo === 'clienti' && o.clientiDaiDocumenti ? perCliente : null);
    if (p.ruolo === 'documenti') perCliente = r.perCliente;
    liste.push(r.lista);
    task.push(...r.task);
    scritture.push(...r.scritture);
  }
  const crm: CrmOut[] = [];
  if (o.contaCrm) for (const id of o.listeCrm) crm.push(await contaCrm(client, o, d, id));
  return { liste, task, scritture, crm };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Uscita

export interface Esito {
  json: J;
  markdown: string;
  letture: number;
  scritte: number;
  fallite: number;
}

function conteggi(a: Analisi) {
  const somma = (f: (l: ListaOut) => number) => a.liste.reduce((x, l) => x + f(l), 0);
  const per_voce: Record<string, number> = Object.fromEntries(Object.keys(NOMI_VOCE).map((k) => [k, 0]));
  for (const l of a.liste) for (const [k, n] of Object.entries(l.per_voce)) per_voce[k] = (per_voce[k] ?? 0) + n;
  return {
    task_totali: somma((l) => l.task_totali),
    subtask_saltate: somma((l) => l.subtask),
    da_scrivere: somma((l) => l.da_scrivere),
    gia_ok: somma((l) => l.gia_ok),
    conflitti: somma((l) => l.conflitti),
    non_deducibili: somma((l) => l.non_deducibili),
    bloccate: somma((l) => l.bloccate),
    liste_saltate: a.liste.filter((l) => l.saltata).length,
    da_scrivere_per_voce: per_voce,
  };
}

function costruisciJson(o: Opzioni, d: Dipendenze, client: Client, a: Analisi, modalita: string): J {
  const c = conteggi(a);
  return {
    meta: {
      script: NOME_SCRIPT,
      versione: VERSIONE_SCRIPT,
      generato: new Date(d.ora()).toISOString(),
      modalita,
      api: 'ClickUp v2',
      richieste_lettura: client.letture(),
      rpm_massimo: o.rpm,
      contiene_valori: false,
      note: ['Solo id di task e di spazi, voci (visual, reti, heyciar), motivi e conteggi: nessun nome, descrizione, email o valore di altri campi.'],
    },
    stima: {
      scritture_previste: c.da_scrivere,
      richieste_scrittura: c.da_scrivere,
      minuti_scrittura: Math.ceil((c.da_scrivere * client.intervallo) / 60_000),
      rpm: o.rpm,
    },
    conteggi: c,
    liste: a.liste,
    task: a.task,
    ...(a.crm.length ? { crm: a.crm } : {}),
  };
}

const MOTIVI_TESTO: Record<string, string> = {
  nessun_progetto: 'nessun progetto collegato',
  progetto_non_leggibile: 'progetto non leggibile (cancellato o senza permesso)',
  piu_spazi: 'progetti in più spazi',
  solo_piva: 'solo progetti nello spazio P.Iva (centro comune, non è un\'attività)',
  spazio_sconosciuto: 'spazio non tra le attività del portale',
  lista_bloccata: 'lista bloccata da un avviso (campo o voce Business mancante)',
  nessun_documento_deducibile: 'nessun documento collegato al cliente',
  documenti_non_deducibili: 'almeno un documento del cliente non è deducibile (non si indovina)',
  piu_attivita: 'documenti del cliente in più attività',
  voce_mancante: 'voce mancante nel campo Business',
  voce_ambigua: 'voce ambigua nel campo Business',
};

export function creaMarkdown(json: J): string {
  const r: string[] = [];
  const m = json.meta;
  const c = json.conteggi;
  r.push('# Campo Business sulle task esistenti', '');
  r.push(`Generato: ${m.generato}. Modalità: ${m.modalita}. Richieste di lettura: ${m.richieste_lettura}.`);
  r.push('Questo file contiene solo id di task e di spazi, voci (visual, reti, heyciar), motivi e conteggi: nessun nome, descrizione, email o valore di altri campi.', '');
  r.push('## Riepilogo', '');
  r.push(`- Task lette: ${c.task_totali} (subtask saltate: ${c.subtask_saltate})`);
  r.push(`- Da scrivere: ${c.da_scrivere} (${Object.entries(c.da_scrivere_per_voce as Record<string, number>).map(([k, n]) => `${k} ${n}`).join(', ')})`);
  r.push(`- Già a posto (Business uguale al dedotto): ${c.gia_ok}`);
  r.push(`- Conflitti (Business già diverso, NON si sovrascrive): ${c.conflitti}`);
  r.push(`- Non deducibili (non si scrivono): ${c.non_deducibili}`);
  r.push(`- Bloccate da un avviso di lista: ${c.bloccate}`);
  r.push(`- Liste saltate: ${c.liste_saltate}${(json.liste as ListaOut[]).filter((l) => l.saltata).map((l) => ` (${l.ruolo}: ${l.saltata!.codice})`).join('')}`);
  r.push(`- Scritture previste: ${json.stima.scritture_previste}; stima ${json.stima.minuti_scrittura} minuti a ${json.stima.rpm} richieste al minuto`, '');
  const task = json.task as TaskOut[];
  for (const l of json.liste as ListaOut[]) {
    r.push(`## Lista ${l.ruolo} (id ${l.id})`, '');
    if (l.saltata) {
      r.push(`**Lista saltata: ${l.saltata.codice}.** ${l.saltata.testo}.`, '', 'Le altre liste procedono normalmente. Campi della lista (solo struttura, nessun valore):', '', '| id | nome | tipo |', '|---|---|---|');
      for (const cc of l.campi_lista ?? []) r.push(`| ${cc.id} | ${cc.nome.replace(/\|/g, '/')} | ${cc.tipo} |`);
      r.push('');
      continue;
    }
    if (l.ruolo === 'clienti' && l.origine === 'documenti') r.push('- Attività dei clienti dedotta dai documenti (unione delle attività dei documenti collegati).');
    r.push(`- Campo Business: ${l.campo_business_id ?? 'NON TROVATO'}; campo relazione verso i progetti: ${l.campo_relazione_id}`);
    r.push(`- Task: ${l.task_totali} (attive ${l.attive}, archiviate ${l.archiviate}); subtask saltate ${l.subtask}; esaminate ${l.esaminate}`);
    r.push(`- Da scrivere ${l.da_scrivere}, già a posto ${l.gia_ok}, conflitti ${l.conflitti}, non deducibili ${l.non_deducibili}, bloccate ${l.bloccate}`);
    if (l.avvisi.length) r.push(`- AVVISI (nessuna scrittura per questa lista): ${l.avvisi.join(', ')}`);
    r.push('');
    const mie = task.filter((t) => t.lista === l.id);
    const marca = (t: TaskOut) => `${t.id}${t.archiviata ? ' (archiviata)' : ''}${t.documenti_non_deducibili ? ` [${t.documenti_non_deducibili} documenti non deducibili]` : ''}`;
    const conflitti = mie.filter((t) => t.esito === 'conflitto');
    if (conflitti.length) {
      r.push('### Conflitti', '');
      for (const t of conflitti) r.push(`- ${marca(t)}: dedotto ${t.voce}, presente ${t.presente}`);
      r.push('');
    }
    const nd = mie.filter((t) => t.esito === 'non_deducibile');
    if (nd.length) {
      r.push('### Non deducibili', '');
      const motivi = [...new Set(nd.map((t) => t.motivo!))];
      for (const mo of motivi) {
        const g = nd.filter((t) => t.motivo === mo);
        r.push(`- ${MOTIVI_TESTO[mo] ?? mo} (${g.length}): ${g.map((t) => `${marca(t)}${t.business_compilato ? ' [Business già compilato]' : ''}${t.spazi ? ` [spazi ${t.spazi.join('+')}]` : ''}`).join(', ')}`);
      }
      r.push('');
    }
    const bl = mie.filter((t) => t.esito === 'bloccata');
    if (bl.length) {
      r.push('### Bloccate', '');
      for (const mo of [...new Set(bl.map((t) => t.motivo!))]) r.push(`- ${MOTIVI_TESTO[mo] ?? mo}: ${bl.filter((t) => t.motivo === mo).map(marca).join(', ')}`);
      r.push('');
    }
    const sc = mie.filter((t) => t.esito === 'scrivi');
    if (sc.length) {
      r.push('### Da scrivere', '');
      for (const k of Object.keys(NOMI_VOCE)) {
        const g = sc.filter((t) => t.voce === k);
        if (g.length) r.push(`- ${k} (${g.length}): ${g.map(marca).join(', ')}`);
      }
      r.push('');
    }
  }
  if (json.crm) {
    r.push('## Liste CRM (solo conteggi, non si scrivono)', '');
    for (const x of json.crm as CrmOut[]) {
      r.push(`- Lista ${x.id}: task ${x.task_totali} (subtask ${x.subtask}); Business compilato ${x.business_compilato} (${Object.entries(x.per_voce).map(([k, n]) => `${k} ${n}`).join(', ')}), vuoto ${x.business_vuoto}${x.avvisi.length ? `; AVVISI: ${x.avvisi.join(', ')}` : ''}`);
    }
    r.push('');
  }
  return r.join('\n');
}

/** Ultima difesa: il token non deve comparire in nessun file; si crea la cartella solo al primo file. */
function creaSalvataggio(o: Opzioni, d: Dipendenze) {
  let creata = false;
  return async (nome: string, contenuto: string): Promise<string> => {
    if (o.token && contenuto.includes(o.token)) throw new Error('il token compare nell\'output: file non scritto');
    if (!creata) {
      await d.creaCartella(o.uscita);
      creata = true;
    }
    const p = join(o.uscita, nome);
    await d.scrivi(p, contenuto);
    return p;
  };
}

function stampaRiepilogo(d: Dipendenze, json: J) {
  const c = json.conteggi;
  if (c.liste_saltate) d.out(`ATTENZIONE: ${c.liste_saltate} lista/e saltata/e (vedi gli avvisi sopra e riepilogo.md).`);
  d.out(`Task lette ${c.task_totali} (subtask saltate ${c.subtask_saltate}): da scrivere ${c.da_scrivere}, già a posto ${c.gia_ok}, conflitti ${c.conflitti}, non deducibili ${c.non_deducibili}, bloccate ${c.bloccate}.`);
  d.out(`Da scrivere per voce: ${Object.entries(c.da_scrivere_per_voce as Record<string, number>).map(([k, n]) => `${k} ${n}`).join(', ')}. Stima: ${json.stima.richieste_scrittura} richieste, circa ${json.stima.minuti_scrittura} minuti a ${json.stima.rpm}/minuto.`);
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Flussi

export async function esegui(o: Opzioni, d: Dipendenze): Promise<Esito | null> {
  if (!tokenFormaValida(o.token)) throw new Error(ERRORE_TOKEN_FORMA);
  if (o.ripristina) return ripristina(o, d);
  const client = creaClient(o, d, !o.scrivi);
  const salva = creaSalvataggio(o, d);
  d.out(o.scrivi ? 'Modo SCRIVI: prima rifaccio la lettura e mostro l\'anteprima (solo richieste GET).' : 'Modo ANTEPRIMA: solo richieste GET, nulla viene cambiato in ClickUp.');
  const a = await analizza(o, client, d);
  const json = costruisciJson(o, d, client, a, o.scrivi ? 'scrivi' : 'anteprima');
  const markdown = creaMarkdown(json);
  const pj = await salva('anteprima.json', JSON.stringify(json, null, 2) + '\n');
  const pm = await salva('riepilogo.md', markdown);
  d.out(`Lettura fatta: ${client.letture()} richieste.`);
  stampaRiepilogo(d, json);
  d.out(`File: ${pj} e ${pm}`);
  const esito: Esito = { json, markdown, letture: client.letture(), scritte: 0, fallite: 0 };
  if (!o.scrivi) {
    d.out('Solo anteprima: nulla è stato cambiato. Per scrivere rilancia con --scrivi.');
    return esito;
  }
  if (!a.scritture.length) {
    d.out('Nulla da scrivere.');
    return esito;
  }

  const domanda = `Scrivo il campo Business su ${a.scritture.length} task (circa ${json.stima.minuti_scrittura} minuti)? Digita SI per procedere: `;
  if (!(await d.conferma(domanda))) {
    d.out('Annullato: nessuna scrittura fatta.');
    return esito;
  }

  // Annullo: un file nuovo, senza mai sovrascrivere quello di un giro precedente.
  let nomeAnnullo = 'annullo.json';
  if (await d.esiste(join(o.uscita, nomeAnnullo))) nomeAnnullo = `annullo-${new Date(d.ora()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '')}.json`;
  const annullo: { meta: J; scritture: J[] } = {
    meta: { script: NOME_SCRIPT, versione: VERSIONE_SCRIPT, creato: new Date(d.ora()).toISOString(), nota: 'Task e campo scritti, valore precedente (null = vuoto) e opzione scritta. Solo id.' },
    scritture: [],
  };
  d.out(`Annullo: ${join(o.uscita, nomeAnnullo)} (si aggiorna prima di ogni scrittura).`);
  let fatte = 0;
  const fallite: { task: string; stato: number }[] = [];
  let difila = 0;
  for (const s of a.scritture) {
    annullo.scritture.push({ task: s.task, lista: s.lista, campo: s.campo, precedente: null, nuovo: s.opzione, nuovo_ordine: s.ordine });
    await salva(nomeAnnullo, JSON.stringify(annullo, null, 2) + '\n');
    try {
      await client.imposta(s.task, s.campo, s.opzione);
      fatte++;
      difila = 0;
    } catch (e) {
      if (!(e instanceof ErroreHttp)) throw e;
      if (e.stato === 401 || e.stato === 403) throw e;
      fallite.push({ task: s.task, stato: e.stato });
      if (++difila >= 5) {
        d.out('Troppi errori di fila: mi fermo.');
        break;
      }
    }
    if ((fatte + fallite.length) % 25 === 0) d.out(`Scritte ${fatte}/${a.scritture.length}`);
  }
  esito.scritte = fatte;
  esito.fallite = fallite.length;
  const c = json.conteggi;
  const fine = {
    meta: { script: NOME_SCRIPT, versione: VERSIONE_SCRIPT, generato: new Date(d.ora()).toISOString() },
    scritte: fatte,
    fallite,
    non_scritte: { gia_ok: c.gia_ok, conflitti: c.conflitti, non_deducibili: c.non_deducibili, bloccate: c.bloccate, subtask: c.subtask_saltate },
  };
  await salva('esito-scrittura.json', JSON.stringify(fine, null, 2) + '\n');
  d.out(`Fatto: scritte ${fatte}, fallite ${fallite.length}${fallite.length ? ` (task: ${fallite.map((f) => `${f.task} HTTP ${f.stato}`).join(', ')})` : ''}.`);
  d.out(`Non scritte: già a posto ${c.gia_ok}, conflitti ${c.conflitti}, non deducibili ${c.non_deducibili}, bloccate ${c.bloccate}, subtask ${c.subtask_saltate}.`);
  d.out('Controllo: rilancia senza --scrivi, deve dire "da scrivere 0". Per tornare indietro: --ripristina con il file di annullo.');
  return esito;
}

interface VoceAnnullo {
  task: string;
  campo: string;
  precedente: string | null;
  nuovo: string;
  nuovo_ordine: string | null;
}

function leggiAnnullo(testo: string): VoceAnnullo[] {
  let j: J;
  try {
    j = JSON.parse(testo) as J;
  } catch {
    throw new Error('il file di annullo non è un JSON valido');
  }
  if (j?.meta?.script !== NOME_SCRIPT || !Array.isArray(j.scritture)) throw new Error('il file non è un annullo di questo script');
  return (j.scritture as J[]).map((s) => {
    const task = idSicuro(s.task);
    const campo = idSicuro(s.campo);
    const nuovo = idSicuro(s.nuovo);
    const precedente = s.precedente === null || s.precedente === undefined ? null : idSicuro(s.precedente);
    if (!task || !campo || !nuovo || (s.precedente !== null && s.precedente !== undefined && !precedente)) throw new Error('il file di annullo contiene voci non valide');
    return { task, campo, precedente, nuovo, nuovo_ordine: s.nuovo_ordine === null || s.nuovo_ordine === undefined ? null : String(s.nuovo_ordine) };
  });
}

/** Rimette le task come prima. Rilegge ogni task: se il Business è ancora quello scritto lo toglie (o rimette il precedente), se l'ha cambiato qualcuno lo lascia. */
export async function ripristina(o: Opzioni, d: Dipendenze): Promise<Esito | null> {
  const voci = leggiAnnullo(await d.leggi(o.ripristina!));
  const client = creaClient(o, d, false);
  const salva = creaSalvataggio(o, d);
  d.out(`Modo RIPRISTINA: ${voci.length} voci nel file. Prima rileggo le task (solo GET).`);
  const daRimettere: VoceAnnullo[] = [];
  let giaVuote = 0;
  const cambiate: string[] = [];
  const nonTrovate: string[] = [];
  const viste = new Set<string>();
  for (const v of voci) {
    const chiave = `${v.task}|${v.campo}`;
    if (viste.has(chiave)) continue; // la stessa task due volte: una sola rimessa
    viste.add(chiave);
    let t: J;
    try {
      t = await client.get(`/task/${enc(v.task)}`);
    } catch (e) {
      if (!nonLeggibile(e)) throw e;
      nonTrovate.push(v.task);
      continue;
    }
    const campi: J[] = Array.isArray(t.custom_fields) ? t.custom_fields : [];
    const valore = campi.find((f) => String(f.id) === v.campo)?.value;
    if (valoreVuoto(valore)) giaVuote++;
    else if (String(valore) === v.nuovo || (v.nuovo_ordine !== null && String(valore) === v.nuovo_ordine)) daRimettere.push(v);
    else cambiate.push(v.task);
  }
  d.out(`Da rimettere ${daRimettere.length}; già vuote ${giaVuote}; cambiate da qualcun altro dopo la scrittura (non si toccano) ${cambiate.length}; task non trovate ${nonTrovate.length}.`);
  if (cambiate.length) d.out(`Task cambiate: ${cambiate.join(', ')}`);
  if (nonTrovate.length) d.out(`Task non trovate: ${nonTrovate.join(', ')}`);
  const json: J = {
    meta: { script: NOME_SCRIPT, versione: VERSIONE_SCRIPT, generato: new Date(d.ora()).toISOString(), modalita: 'ripristina', richieste_lettura: client.letture(), contiene_valori: false },
    da_rimettere: daRimettere.length,
    gia_vuote: giaVuote,
    cambiate_da_altri: cambiate,
    non_trovate: nonTrovate,
  };
  const esito: Esito = { json, markdown: '', letture: client.letture(), scritte: 0, fallite: 0 };
  if (!daRimettere.length) {
    d.out('Nulla da ripristinare.');
    return esito;
  }
  if (!(await d.conferma(`Ripristino ${daRimettere.length} task (circa ${Math.ceil((daRimettere.length * client.intervallo) / 60_000)} minuti)? Digita SI per procedere: `))) {
    d.out('Annullato: nessuna modifica fatta.');
    return esito;
  }
  let fatte = 0;
  const fallite: { task: string; stato: number }[] = [];
  let difila = 0;
  for (const v of daRimettere) {
    try {
      if (v.precedente === null) await client.svuota(v.task, v.campo);
      else await client.imposta(v.task, v.campo, v.precedente);
      fatte++;
      difila = 0;
    } catch (e) {
      if (!(e instanceof ErroreHttp)) throw e;
      if (e.stato === 401 || e.stato === 403) throw e;
      fallite.push({ task: v.task, stato: e.stato });
      if (++difila >= 5) {
        d.out('Troppi errori di fila: mi fermo.');
        break;
      }
    }
  }
  esito.scritte = fatte;
  esito.fallite = fallite.length;
  json.ripristinate = fatte;
  json.fallite = fallite;
  await salva('esito-ripristino.json', JSON.stringify(json, null, 2) + '\n');
  d.out(`Fatto: ripristinate ${fatte}, fallite ${fallite.length}${fallite.length ? ` (task: ${fallite.map((f) => `${f.task} HTTP ${f.stato}`).join(', ')})` : ''}.`);
  return esito;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Token e riga di comando (come l'esploratore)

/** Token da CLICKUP_API_TOKEN, altrimenti chiesto nascosto. Mai stampato. */
export async function ottieniToken(env: Record<string, string | undefined>, chiediNascosto: () => Promise<string>): Promise<string> {
  const t = pulisciToken(env.CLICKUP_API_TOKEN ?? '');
  if (t) return t;
  const letto = pulisciToken(await chiediNascosto());
  if (!letto) throw new Error('token vuoto');
  return letto;
}

/** Toglie spazi e a capo ai bordi, i marcatori di incolla del terminale (ESC[200~ / ESC[201~) e le virgolette che racchiudono tutto. Non stampa nulla. */
export function pulisciToken(t: string): string {
  let r = t.replace(/\u001b\[20[01]~/g, '').trim();
  const m = r.match(/^(["'])(.*)\1$/);
  if (m) r = m[2]!.trim();
  return r;
}

/** Legge una riga dal terminale senza eco. Richiede un terminale interattivo. */
export function chiediTokenNascosto(): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return Promise.reject(new Error('CLICKUP_API_TOKEN non impostata e il terminale non è interattivo: impostala (vedi docs/clickup-business.md)'));
  process.stderr.write('Token ClickUp (non viene mostrato): ');
  return new Promise((risolvi, rifiuta) => {
    let buf = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const fine = () => {
      stdin.removeListener('data', su);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write('\n');
    };
    const su = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          fine();
          risolvi(buf);
          return;
        }
        if (ch === '\u0003') {
          fine();
          rifiuta(new Error('annullato'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.on('data', su);
  });
}

/** La conferma vale solo se la risposta è esattamente SI (maiuscolo): nessuna scorciatoia, nessuna opzione che la salti. */
export const eSi = (risposta: string) => risposta.trim() === 'SI';

async function chiediConferma(domanda: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new Error('serve la conferma SI ma il terminale non è interattivo: lancia lo script da un terminale');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return eSi(await rl.question(domanda));
  } finally {
    rl.close();
  }
}

/** Dipendenze vere: rete, orologio, terminale e file (cartella 0700 se la crea lo script, file 0600). */
export function creaDipendenzeReali(): Dipendenze {
  const esiste = (p: string) => stat(p).then(() => true, () => false);
  return {
    fetchFn: (u, i) => fetch(u, i),
    ora: () => Date.now(),
    dormi: (ms) => new Promise((r) => setTimeout(r, ms)),
    out: (riga) => console.log(riga),
    conferma: chiediConferma,
    scrivi: async (p, c) => {
      await writeFile(p, c, { mode: 0o600 });
      await chmod(p, 0o600);
    },
    creaCartella: async (p) => {
      if (!(await esiste(p))) await mkdir(p, { recursive: true, mode: 0o700 });
    },
    leggi: (p) => readFile(p, 'utf8'),
    esiste,
  };
}

export async function main(argv: string[], env: Record<string, string | undefined>): Promise<number> {
  let o: Opzioni | 'aiuto';
  try {
    o = leggiArgomenti(argv, env);
  } catch (e) {
    console.error(`Errore: ${(e as Error).message}\n\n${TESTO_AIUTO}`);
    return 2;
  }
  if (o === 'aiuto') {
    console.log(TESTO_AIUTO);
    return 0;
  }
  let token = '';
  try {
    token = await ottieniToken(env, chiediTokenNascosto);
    o.token = token;
    const dip = creaDipendenzeReali();
    const esito = await esegui(o, dip);
    return esito ? 0 : 1;
  } catch (e) {
    const m = (e as Error).message ?? 'errore';
    console.error(`Errore: ${token ? m.split(token).join('***') : m}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}

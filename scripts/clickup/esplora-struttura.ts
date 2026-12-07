#!/usr/bin/env node
// Mappa la STRUTTURA del workspace ClickUp (spazi, cartelle, liste, stati, campi, conteggi) in SOLA LETTURA.
// Lo lancia ELIA dal Mac con il proprio token:  node scripts/clickup/esplora-struttura.ts   (Node 24, nessuna dipendenza).
// Guida: docs/clickup-esplorazione.md. Decisioni di riferimento: #59, #62.
//
// Regole fisse:
//  - solo richieste GET; il token si legge da CLICKUP_API_TOKEN oppure si chiede nascosto (senza eco); non si stampa e non si scrive mai;
//  - MAI valori: niente nomi di task, descrizioni, valori dei campi, testi dei commenti, email. Si producono solo conteggi e nomi di
//    struttura (spazi, cartelle, liste, stati, campi, opzioni dei menu fino a 40). Con --anonimizza-nomi anche spazi, cartelle, liste, workspace e opzioni
//    diventano un hash corto;
//  - massimo 30 richieste al minuto (il servizio ne usa 40 di 100, #29: il token è condiviso con archportal002); 429 rispettati (Retry-After);
//  - non legge né scrive file .env.
// Solo sintassi "erasable" di TypeScript, così Node 24 lo esegue direttamente.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = Record<string, any>;

export const VERSIONE_SCRIPT = '1';
export const API_URL = 'https://api.clickup.com/api/v2';
export const RPM_MASSIMO = 30;
export const CAMPIONE_COMMENTI_MASSIMO = 20;
const PAGINA = 100;
const RE_PROFORMA = /pro-?\s?forma|inviapf/i;
const RE_BUSINESS = /business|attivit[àa]/i;
const RE_CONTATTI = /contatt/i;

export interface Opzioni {
  token: string;
  uscita: string;
  anonimizzaNomi: boolean;
  si: boolean;
  diagnostica: boolean;
  workspace?: string;
  campione: number;
  rpm: number;
  apiUrl: string;
  maxPagineTask: number;
}

export interface Dipendenze {
  fetchFn: typeof fetch;
  ora: () => number;
  dormi: (ms: number) => Promise<void>;
  out: (riga: string) => void;
  conferma: (domanda: string) => Promise<boolean>;
  scrivi: (percorso: string, contenuto: string) => Promise<void>;
  creaCartella: (percorso: string) => Promise<void>;
}

export class ErroreHttp extends Error {
  stato: number;
  constructor(stato: number, messaggio: string) {
    super(messaggio);
    this.stato = stato;
  }
}

/** Hash corto con sale casuale per esecuzione: non si risale al nome, ma lo stesso nome dà la stessa etichetta nel file. */
export function creaAnonimizzatore(attivo: boolean, sale: string = randomBytes(8).toString('hex')) {
  return (prefisso: string, nome: string | null | undefined): string | null => {
    if (nome === null || nome === undefined) return null;
    if (!attivo) return nome;
    return `${prefisso}-${createHash('sha256').update(`${sale}|${nome}`).digest('hex').slice(0, 8)}`;
  };
}

export function leggiArgomenti(argv: string[], env: Record<string, string | undefined>): Opzioni | 'aiuto' {
  const o: Opzioni = {
    token: env.CLICKUP_API_TOKEN ?? '',
    uscita: resolve('clickup-struttura'),
    anonimizzaNomi: false,
    si: false,
    diagnostica: false,
    campione: CAMPIONE_COMMENTI_MASSIMO,
    rpm: RPM_MASSIMO,
    apiUrl: API_URL,
    maxPagineTask: 500,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const valore = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`manca il valore dopo ${a}`);
      return v;
    };
    if (a === '--help' || a === '-h') return 'aiuto';
    else if (a === '--uscita') o.uscita = resolve(valore());
    else if (a === '--anonimizza-nomi') o.anonimizzaNomi = true;
    else if (a === '--si') o.si = true;
    else if (a === '--diagnostica') o.diagnostica = true;
    else if (a === '--workspace') o.workspace = valore();
    else if (a === '--campione') {
      const n = Number(valore());
      if (!Number.isInteger(n) || n < 0) throw new Error('--campione vuole un intero >= 0');
      o.campione = Math.min(n, CAMPIONE_COMMENTI_MASSIMO);
    } else if (a === '--rpm') {
      const n = Number(valore());
      if (!Number.isFinite(n) || n < 1) throw new Error('--rpm vuole un numero >= 1');
      o.rpm = Math.min(n, RPM_MASSIMO);
    } else throw new Error(`opzione sconosciuta: ${a}`);
  }
  return o;
}

export const TESTO_AIUTO = `Uso: node scripts/clickup/esplora-struttura.ts [opzioni]
Mappa la struttura del workspace ClickUp in sola lettura. Non estrae mai valori (task, campi, commenti, email).

  --uscita <cartella>    dove scrivere struttura.json e riepilogo.md (default ./clickup-struttura/)
  --anonimizza-nomi      sostituisce i nomi di workspace, spazi, cartelle, liste e opzioni dei menu con un hash corto
  --si                   non chiede conferma dopo la stima
  --diagnostica          una sola GET a /team: stampa stato HTTP, content-type e causa dell'errore (mai il corpo né il token) ed esce
  --workspace <id>       esplora solo quel workspace (team)
  --campione <n>         task per lista su cui contare i commenti (default e massimo ${CAMPIONE_COMMENTI_MASSIMO})
  --rpm <n>              richieste al minuto (default e massimo ${RPM_MASSIMO})

Il token si legge da CLICKUP_API_TOKEN; se manca viene chiesto nascosto (senza eco).`;

const sicuro = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(v) ? v : null);

/** Causa tecnica di un errore di fetch, senza segreti: solo un codice (ENOTFOUND, ECONNRESET, CERT_*, UND_ERR_*...) o il nome dell'errore. Mai il messaggio, che può contenere il token. */
export function causaRete(e: unknown): string {
  const x = (e ?? {}) as J;
  const codice = sicuro(x.cause?.code) ?? sicuro(x.cause?.errors?.[0]?.code) ?? sicuro(x.code);
  if (codice) return codice;
  if (x.name === 'TypeError' && /header|intestazion/i.test(String(x.message ?? ''))) return 'TypeError: valore di intestazione non valido (controlla i caratteri del token)';
  if (x.name === 'TimeoutError' || x.name === 'AbortError') return 'timeout (20 s senza risposta)';
  return sicuro(x.cause?.name) ?? sicuro(x.name) ?? 'sconosciuta';
}

/** Content-type ridotto al solo tipo (senza parametri), con caratteri ammessi. */
export function tipoContenuto(res: Response): string {
  const v = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  return /^[a-z0-9.+/-]{1,60}$/.test(v) ? v : v ? 'non riconosciuto' : 'assente';
}

/** Il token personale ClickUp è ASCII stampabile senza spazi: altrimenti fetch rifiuta l'intestazione. */
export const tokenFormaValida = (t: string) => /^[\x21-\x7e]+$/.test(t);

/** Client: una richiesta alla volta, distanziate, 429 con Retry-After, retry su 5xx e rete. Solo GET. */
export function creaClient(o: Opzioni, d: Dipendenze) {
  const intervallo = Math.ceil(60_000 / o.rpm) + 100;
  let ultima = Number.NEGATIVE_INFINITY;
  let richieste = 0;
  const pulisci = (s: string) => (o.token ? s.split(o.token).join('***') : s);

  async function get(path: string): Promise<J> {
    let tentativi429 = 0;
    let tentativiAltri = 0;
    let causa = 'rete';
    for (;;) {
      const attesa = ultima + intervallo - d.ora();
      if (attesa > 0) await d.dormi(attesa);
      ultima = d.ora();
      richieste++;
      let res: Response | undefined;
      try {
        res = await d.fetchFn(`${o.apiUrl}${path}`, {
          method: 'GET',
          headers: { Authorization: o.token, Accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
        });
      } catch (e) {
        res = undefined;
        const c = causaRete(e);
        causa = c.startsWith('TypeError:') ? `richiesta non valida (causa: ${c})` : `rete (causa: ${c})`;
      }
      if (res && res.ok) {
        try {
          return (await res.json()) as J;
        } catch {
          // corpo non JSON o troncato: come un errore di rete (retry), senza mai riportare il testo del corpo
          causa = `risposta non JSON (HTTP ${res.status}, content-type ${tipoContenuto(res)})`;
          res = undefined;
        }
      }
      const stato = res?.status ?? 0;
      const percorsoBreve = path.split('?')[0];
      if (stato === 429) {
        if (++tentativi429 > 6) throw new ErroreHttp(429, `ClickUp GET ${percorsoBreve} -> 429 (troppi tentativi)`);
        const ra = Number(res!.headers.get('retry-after'));
        const reset = Number(res!.headers.get('x-ratelimit-reset'));
        let ms = 60_000;
        if (Number.isFinite(ra) && res!.headers.get('retry-after') !== null) ms = ra * 1000;
        else if (Number.isFinite(reset) && res!.headers.get('x-ratelimit-reset') !== null) ms = reset * 1000 - d.ora();
        await d.dormi(Math.min(Math.max(ms, 1000), 120_000));
        continue;
      }
      if (stato === 0 || stato >= 500) {
        if (++tentativiAltri > 3) throw new ErroreHttp(stato, pulisci(`ClickUp GET ${percorsoBreve} -> ${stato || causa}`));
        await d.dormi(1000 * 2 ** tentativiAltri);
        continue;
      }
      throw new ErroreHttp(stato, pulisci(`ClickUp GET ${percorsoBreve} -> ${stato}`));
    }
  }
  return { get, richieste: () => richieste, intervallo };
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n;
};

export const OPZIONI_MASSIME = 40;

function strutturaCampo(c: J, anon: (prefisso: string, nome: string | null | undefined) => string | null): J {
  const tipo = String(c.type ?? '');
  const campo: J = { id: String(c.id), nome: String(c.name ?? ''), tipo, ruoli: [] as string[] };
  const tc: J = c.type_config && typeof c.type_config === 'object' ? c.type_config : {};
  if (Array.isArray(tc.options)) {
    // Nomi delle opzioni dei menu = struttura, ma un menu lungo può essere un elenco di clienti: oltre OPZIONI_MASSIME si scrive solo il numero;
    // con --anonimizza-nomi anche i nomi diventano un hash. Mai valori dei task.
    if (tc.options.length > OPZIONI_MASSIME) campo.opzioni_numero = tc.options.length;
    else campo.opzioni = tc.options.map((x: J) => ({ id: x.id !== undefined ? String(x.id) : null, nome: anon('opzione', String(x.name ?? x.label ?? '')), ordine: x.orderindex ?? null }));
  }
  if (/relationship|relation/i.test(tipo)) {
    const candidati: string[] = [];
    for (const [k, v] of Object.entries(tc)) {
      if ((typeof v === 'string' || typeof v === 'number') && /(subcategory|list|linked).*id|^linked|^list/i.test(k)) candidati.push(String(v));
    }
    campo.liste_collegate_id = [...new Set(candidati)];
    campo.chiavi_type_config = Object.keys(tc).sort(); // forma dell'API [DA VERIFICARE]: serve a capire dove sta la lista collegata
  }
  return campo;
}

interface ContatoriLista {
  attive: number;
  archiviate: number;
  conParent: number;
  genitori: Set<string>;
  conAssegnatari: number;
  assegnazioni: number;
  assegnatari: Set<string>;
  campiTask: Map<string, { conCampo: number; veri: number }>;
  campioneIds: string[];
}

const eVero = (v: unknown) => v === true || v === 'true';

async function analizzaTask(get: (p: string) => Promise<J>, listaId: string, o: Opzioni, idCampiCheckbox: Set<string>): Promise<ContatoriLista> {
  const c: ContatoriLista = { attive: 0, archiviate: 0, conParent: 0, genitori: new Set(), conAssegnatari: 0, assegnazioni: 0, assegnatari: new Set(), campiTask: new Map(), campioneIds: [] };
  for (const archived of [false, true]) {
    for (let pagina = 0; pagina < o.maxPagineTask; pagina++) {
      const r = await get(`/list/${encodeURIComponent(listaId)}/task?page=${pagina}&include_closed=true&subtasks=true&archived=${archived}`);
      const tasks: J[] = Array.isArray(r.tasks) ? r.tasks : [];
      for (const t of tasks) {
        // Da qui in poi dei task si leggono SOLO id, parent, numero di assegnatari e il flag dei campi checkbox: nessun testo.
        if (archived) c.archiviate++;
        else c.attive++;
        if (t.parent) {
          c.conParent++;
          c.genitori.add(String(t.parent));
        }
        const ass: J[] = Array.isArray(t.assignees) ? t.assignees : [];
        if (ass.length) c.conAssegnatari++;
        c.assegnazioni += ass.length;
        for (const a of ass) if (a && a.id !== undefined) c.assegnatari.add(String(a.id));
        if (c.campioneIds.length < o.campione && t.id !== undefined) c.campioneIds.push(String(t.id));
        if (idCampiCheckbox.size && Array.isArray(t.custom_fields)) {
          for (const f of t.custom_fields as J[]) {
            const id = String(f.id);
            if (!idCampiCheckbox.has(id)) continue;
            const s = c.campiTask.get(id) ?? { conCampo: 0, veri: 0 };
            if (f.value !== undefined && f.value !== null) s.conCampo++;
            if (eVero(f.value)) s.veri++;
            c.campiTask.set(id, s);
          }
        }
      }
      if (r.last_page === true || tasks.length === 0 || (r.last_page === undefined && tasks.length < PAGINA)) break;
    }
  }
  return c;
}

export interface Esito {
  json: J;
  markdown: string;
  richieste: number;
}

const ERRORE_TOKEN_FORMA = 'il token contiene spazi, a capo o caratteri non ammessi (copiato male?): ricontrolla di averlo incollato intero e senza virgolette (con --diagnostica vedi la lunghezza)';

/** Una sola GET a /team, senza retry: stampa stato HTTP, content-type e causa dell'errore. Mai il corpo né il token. Ritorna 0 se tutto bene. */
export async function diagnostica(o: Opzioni, d: Dipendenze): Promise<number> {
  d.out(`Diagnostica: una sola GET ${o.apiUrl}/team (il corpo e il token non vengono mai mostrati).`);
  d.out(`Token: lunghezza ${o.token.length}, inizia con pk_: ${o.token.startsWith('pk_') ? 'sì' : 'no'}, solo caratteri ammessi: ${tokenFormaValida(o.token) ? 'sì' : 'NO'}`);
  let res: Response;
  try {
    res = await d.fetchFn(`${o.apiUrl}/team`, { method: 'GET', headers: { Authorization: o.token, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    d.out(`Errore nella chiamata, causa: ${causaRete(e)}`);
    return 1;
  }
  d.out(`HTTP ${res.status}`);
  d.out(`content-type: ${tipoContenuto(res)}`);
  try {
    const j = (await res.json()) as J;
    d.out(`corpo JSON valido: sì${res.ok && Array.isArray(j.teams) ? `; workspace visibili: ${j.teams.length}` : ''}`);
  } catch {
    d.out('corpo JSON valido: no (risposta non JSON)');
  }
  return res.ok ? 0 : 1;
}

export async function esplora(o: Opzioni, d: Dipendenze): Promise<Esito | null> {
  if (!tokenFormaValida(o.token)) throw new Error(ERRORE_TOKEN_FORMA);
  const { get, richieste, intervallo } = creaClient(o, d);
  const anon = creaAnonimizzatore(o.anonimizzaNomi);
  const errori: string[] = [];
  const opz = async (path: string): Promise<{ ok: true; dati: J } | { ok: false; stato: number }> => {
    try {
      return { ok: true, dati: await get(path) };
    } catch (e) {
      if (e instanceof ErroreHttp) return { ok: false, stato: e.stato };
      throw e;
    }
  };

  // Fase 1: gerarchia (poche richieste)
  d.out('Fase 1: workspace, spazi, cartelle, liste (solo struttura)...');
  const rt = await get('/team');
  let teams: J[] = Array.isArray(rt.teams) ? rt.teams : [];
  if (o.workspace) teams = teams.filter((t) => String(t.id) === o.workspace);
  if (!teams.length) throw new Error('nessun workspace trovato (controlla il token o --workspace)');

  interface ListaRef { id: string; nomeGrezzo: string; spazioId: string; cartellaId: string | null; taskCountApi: number | null; out: J }
  const tutte: ListaRef[] = [];
  const workspace: J[] = [];
  for (const t of teams) {
    const ws: J = {
      id: String(t.id),
      nome: anon('workspace', String(t.name ?? '')),
      membri_conteggio: Array.isArray(t.members) ? t.members.length : null, // solo il numero, mai nomi o email
      spazi: [] as J[],
    };
    const piano = await opz(`/team/${encodeURIComponent(ws.id)}/plan`);
    ws.piano = piano.ok
      ? { disponibile: true, plan_id: piano.dati.plan_id ?? null, plan_name: piano.dati.plan_name ?? null, nota: '[DA VERIFICARE] endpoint /team/{id}/plan riservato ai piani Enterprise' }
      : { disponibile: false, http: piano.stato, nota: '[DA VERIFICARE] il piano non è esposto da questo token/piano (endpoint /team/{id}/plan)' };
    const wh = await opz(`/team/${encodeURIComponent(ws.id)}/webhook`);
    ws.webhook = wh.ok
      ? {
          disponibile: true,
          numero: Array.isArray(wh.dati.webhooks) ? wh.dati.webhooks.length : 0,
          // endpoint (URL) volutamente omesso: può contenere segreti
          elenco: (Array.isArray(wh.dati.webhooks) ? wh.dati.webhooks : []).map((w: J) => ({
            id: String(w.id),
            eventi: Array.isArray(w.events) ? w.events : [],
            ambito: { space_id: w.space_id ?? null, folder_id: w.folder_id ?? null, list_id: w.list_id ?? null, task_id: w.task_id ?? null },
            stato_salute: w.health?.status ?? null,
          })),
        }
      : { disponibile: false, http: wh.stato, nota: '[DA VERIFICARE] elenco webhook non leggibile con questo token' };
    ws.automazioni = {
      disponibile: false,
      nota: '[DA VERIFICARE] l\'API v2 pubblica non espone, per quanto si sa, le automazioni (nessuna richiesta fatta); da guardare nell\'interfaccia di ClickUp. Un pulsante che lancia un\'automazione si può intercettare solo con un webhook o con un campo/stato che cambia.',
    };

    const rs = await get(`/team/${encodeURIComponent(ws.id)}/space?archived=false`);
    for (const s of (Array.isArray(rs.spaces) ? rs.spaces : []) as J[]) {
      const sp: J = { id: String(s.id), nome: anon('spazio', String(s.name ?? '')), cartelle: [] as J[], liste_senza_cartella: [] as J[] };
      const aggiungi = (l: J, cartellaId: string | null, dest: J[]) => {
        const out: J = { id: String(l.id), nome: anon('lista', String(l.name ?? '')) };
        dest.push(out);
        tutte.push({ id: String(l.id), nomeGrezzo: String(l.name ?? ''), spazioId: sp.id, cartellaId, taskCountApi: num(l.task_count), out });
      };
      const rf = await get(`/space/${encodeURIComponent(sp.id)}/folder?archived=false`);
      for (const f of (Array.isArray(rf.folders) ? rf.folders : []) as J[]) {
        const cart: J = { id: String(f.id), nome: anon('cartella', String(f.name ?? '')), liste: [] as J[] };
        for (const l of (Array.isArray(f.lists) ? f.lists : []) as J[]) aggiungi(l, cart.id, cart.liste);
        sp.cartelle.push(cart);
      }
      const rl = await get(`/space/${encodeURIComponent(sp.id)}/list?archived=false`);
      for (const l of (Array.isArray(rl.lists) ? rl.lists : []) as J[]) aggiungi(l, null, sp.liste_senza_cartella);
      ws.spazi.push(sp);
    }
    workspace.push(ws);
  }

  // Stima e conferma
  const n = tutte.length;
  const extraPagine = tutte.reduce((a, l) => a + (l.taskCountApi ? Math.max(0, Math.ceil(l.taskCountApi / PAGINA) - 1) : 0), 0);
  const minimo = n * 4 + extraPagine; // lista + campi + 2 pagine di task (attive e archiviate)
  const massimo = n * (4 + o.campione) + extraPagine;
  const fatte = richieste();
  const ms = intervallo;
  d.out(`Fase 1 fatta: ${workspace.length} workspace, ${workspace.reduce((a, w) => a + w.spazi.length, 0)} spazi, ${n} liste (${fatte} richieste).`);
  d.out(`Fase 2 (liste, stati, campi, conteggi di task e commenti): da ${minimo} a circa ${massimo} richieste a ${o.rpm}/minuto massimo.`);
  d.out(`Tempo stimato: ${Math.ceil((minimo * ms) / 60_000)}-${Math.ceil((massimo * ms) / 60_000)} minuti [stima: più 1 richiesta per ogni 100 task non dichiarati dall'API].`);
  if (!o.si && !(await d.conferma('Procedo con la fase 2? (s/N) '))) {
    d.out('Annullato: nessun file scritto.');
    return null;
  }

  // Fase 2: dettaglio per lista
  let k = 0;
  for (const l of tutte) {
    k++;
    d.out(`[${k}/${n}] lista ${l.id}`);
    const out = l.out;
    out.posizione = { spazio_id: l.spazioId, cartella_id: l.cartellaId };
    out.errori = [] as string[];
    try {
      const det = await get(`/list/${encodeURIComponent(l.id)}`);
      out.stati = (Array.isArray(det.statuses) ? det.statuses : []).map((s: J) => ({ nome: String(s.status ?? ''), tipo: s.type ?? null, ordine: s.orderindex ?? null }));
      out.task_count_dichiarato_api = num(det.task_count) ?? l.taskCountApi;
    } catch (e) {
      out.errori.push(`dettaglio lista: ${e instanceof ErroreHttp ? 'HTTP ' + e.stato : 'errore'}`);
      out.stati = [];
    }
    let campi: J[] = [];
    try {
      const rc = await get(`/list/${encodeURIComponent(l.id)}/field`);
      campi = (Array.isArray(rc.fields) ? rc.fields : []).map((c: J) => strutturaCampo(c, anon));
    } catch (e) {
      out.errori.push(`campi: ${e instanceof ErroreHttp ? 'HTTP ' + e.stato : 'errore'}`);
    }
    for (const c of campi) {
      if (RE_PROFORMA.test(c.nome)) c.ruoli.push('proforma');
      if (RE_BUSINESS.test(c.nome) && /drop_?down|labels/i.test(c.tipo)) c.ruoli.push('business');
    }
    out.campi = campi;

    const checkboxProforma = new Set<string>(campi.filter((c) => c.ruoli.includes('proforma') && c.tipo === 'checkbox').map((c) => c.id));
    let cont: ContatoriLista | null = null;
    try {
      cont = await analizzaTask(get, l.id, o, checkboxProforma);
    } catch (e) {
      out.errori.push(`task: ${e instanceof ErroreHttp ? 'HTTP ' + e.stato : 'errore'}`);
    }
    if (cont) {
      out.task = {
        attive: cont.attive,
        archiviate: cont.archiviate,
        totali: cont.attive + cont.archiviate,
        subtask: cont.conParent,
        task_con_subtask: cont.genitori.size,
        con_assegnatari: cont.conAssegnatari,
        assegnazioni_totali: cont.assegnazioni,
        assegnatari_distinti: cont.assegnatari.size,
      };
      out.controlli_proforma = campi
        .filter((c) => c.ruoli.includes('proforma'))
        .map((c) => {
          const s = cont!.campiTask.get(c.id);
          return { campo_id: c.id, nome: c.nome, tipo: c.tipo, task_con_campo: c.tipo === 'checkbox' ? (s?.conCampo ?? 0) : null, task_con_campo_vero: c.tipo === 'checkbox' ? (s?.veri ?? 0) : null };
        });
      // Commenti: solo il conteggio, su un campione
      let conCommenti = 0;
      let errCommenti = 0;
      for (const id of cont.campioneIds) {
        try {
          const rc = await get(`/task/${encodeURIComponent(id)}/comment`);
          if (Array.isArray(rc.comments) && rc.comments.length > 0) conCommenti++;
        } catch {
          errCommenti++;
        }
      }
      out.commenti = {
        campione: cont.campioneIds.length,
        campione_massimo: o.campione,
        task_con_commenti_nel_campione: conCommenti,
        campione_errori: errCommenti,
        nota: 'campione = i primi task restituiti dall\'API (attive prima delle archiviate), non casuale; solo la prima pagina di commenti',
      };
    }
  }

  // Post-elaborazione: nomi delle liste collegate dalle relazioni
  const nomePerId = new Map(tutte.map((l) => [l.id, l.nomeGrezzo]));
  for (const l of tutte) {
    for (const c of (l.out.campi ?? []) as J[]) {
      if (!c.liste_collegate_id) continue;
      c.liste_collegate = (c.liste_collegate_id as string[]).map((id) => ({ id, nome: nomePerId.has(id) ? anon('lista', nomePerId.get(id)!) : null, noto: nomePerId.has(id) }));
      if ((c.liste_collegate_id as string[]).some((id) => RE_CONTATTI.test(nomePerId.get(id) ?? '')) || RE_CONTATTI.test(c.nome)) c.ruoli.push('relazione_contatti');
    }
  }

  const json: J = {
    meta: {
      script: 'esplora-struttura',
      versione: VERSIONE_SCRIPT,
      generato: new Date(d.ora()).toISOString(),
      api: 'ClickUp v2 (sola lettura, solo GET)',
      anonimizza_nomi: o.anonimizzaNomi,
      richieste_fatte: richieste(),
      rpm_massimo: o.rpm,
      contiene_valori: false,
      note: ['Nessun nome di task, descrizione, valore di campo, testo di commento o email.', 'Le parti segnate [DA VERIFICARE] dipendono dall\'API v2 e dal piano del workspace.'],
      errori,
    },
    workspace,
  };
  const markdown = creaMarkdown(json, tutte.map((x) => x.out));
  // Ultima difesa: il token non deve comparire in nessun file
  if (o.token && (JSON.stringify(json) + markdown).includes(o.token)) throw new Error('il token compare nell\'output: file non scritti');
  await d.creaCartella(o.uscita);
  await d.scrivi(join(o.uscita, 'struttura.json'), JSON.stringify(json, null, 2) + '\n');
  await d.scrivi(join(o.uscita, 'riepilogo.md'), markdown);
  d.out(`Fatto: ${richieste()} richieste. File: ${join(o.uscita, 'struttura.json')} e ${join(o.uscita, 'riepilogo.md')}`);
  return { json, markdown, richieste: richieste() };
}

const cella = (v: unknown) => String(v ?? '-').replace(/\|/g, '/').replace(/\n/g, ' ');

export function creaMarkdown(json: J, liste: J[]): string {
  const r: string[] = [];
  r.push('# Struttura del workspace ClickUp', '');
  r.push(`Generato: ${json.meta.generato}. Richieste fatte: ${json.meta.richieste_fatte}. Nomi anonimizzati: ${json.meta.anonimizza_nomi ? 'sì' : 'no'}.`);
  r.push('Questo file contiene solo struttura e conteggi, nessun valore (task, campi, commenti, email).', '');
  for (const ws of json.workspace as J[]) {
    r.push(`## Workspace ${cella(ws.nome)} (id ${ws.id})`, '');
    r.push(`- Membri (solo conteggio): ${cella(ws.membri_conteggio)}`);
    r.push(`- Piano: ${ws.piano.disponibile ? `${cella(ws.piano.plan_name)} (id ${cella(ws.piano.plan_id)})` : `non disponibile (HTTP ${ws.piano.http}) [DA VERIFICARE]`}`);
    r.push(`- Webhook: ${ws.webhook.disponibile ? `${ws.webhook.numero}` : `non leggibili (HTTP ${ws.webhook.http}) [DA VERIFICARE]`}`);
    for (const w of ws.webhook.disponibile ? (ws.webhook.elenco as J[]) : []) {
      r.push(`  - ${w.id}: eventi ${cella((w.eventi as string[]).join(', ') || '-')}; ambito ${cella(JSON.stringify(w.ambito))}; salute ${cella(w.stato_salute)}`);
    }
    r.push(`- Automazioni: ${ws.automazioni.nota}`, '');
    for (const sp of ws.spazi as J[]) {
      r.push(`### Spazio ${cella(sp.nome)} (id ${sp.id})`, '');
      const gruppi: [string, J[]][] = [['(senza cartella)', sp.liste_senza_cartella], ...(sp.cartelle as J[]).map((c): [string, J[]] => [`cartella ${cella(c.nome)} (id ${c.id})`, c.liste])];
      for (const [titolo, ll] of gruppi) {
        if (!ll.length) continue;
        r.push(`#### ${titolo}`, '');
        for (const l of ll) r.push(...descriviLista(l));
      }
    }
  }
  const tot = liste.reduce((a, l) => a + (l.task?.totali ?? 0), 0);
  r.push('## Totali', '', `- Liste: ${liste.length}`, `- Task (attive + archiviate, subtask comprese): ${tot}`, '');
  return r.join('\n');
}

function descriviLista(l: J): string[] {
  const r: string[] = [];
  r.push(`##### Lista ${cella(l.nome)} (id ${l.id})`, '');
  if (l.errori?.length) r.push(`- ERRORI: ${(l.errori as string[]).join('; ')}`);
  if (l.task) {
    const t = l.task as J;
    r.push(`- Task: ${t.totali} (attive ${t.attive}, archiviate ${t.archiviate}); subtask ${t.subtask}; task con subtask ${t.task_con_subtask}`);
    r.push(`- Assegnatari (solo conteggi): task con assegnatari ${t.con_assegnatari}, assegnazioni ${t.assegnazioni_totali}, persone distinte ${t.assegnatari_distinti}`);
  }
  if (l.commenti) r.push(`- Commenti (solo conteggio, campione di ${l.commenti.campione}): task con commenti ${l.commenti.task_con_commenti_nel_campione}`);
  r.push(`- Stati: ${(l.stati as J[]).map((s) => `${cella(s.nome)} [${cella(s.tipo)}]`).join(', ') || '-'}`);
  for (const p of (l.controlli_proforma ?? []) as J[]) {
    r.push(`- Campo proforma "${cella(p.nome)}" (${p.campo_id}, ${p.tipo}): task con campo vero ${p.task_con_campo_vero ?? 'n/d (non checkbox)'}; con campo valorizzato ${p.task_con_campo ?? 'n/d'}`);
  }
  const campi = (l.campi ?? []) as J[];
  if (campi.length) {
    r.push('', '| id | nome | tipo | ruoli | opzioni / liste collegate |', '|---|---|---|---|---|');
    for (const c of campi) {
      const extra: string[] = [];
      if (c.opzioni) extra.push((c.opzioni as J[]).map((o) => cella(o.nome)).join(', '));
      if (c.opzioni_numero) extra.push(`${c.opzioni_numero} opzioni (elenco omesso: oltre ${OPZIONI_MASSIME})`);
      if (c.liste_collegate) extra.push('lista: ' + (c.liste_collegate as J[]).map((x) => `${x.id}${x.nome ? ' ' + cella(x.nome) : ''}${x.noto ? '' : ' (fuori dall\'esplorazione)'}`).join(', '));
      if (c.chiavi_type_config) extra.push(`type_config: ${(c.chiavi_type_config as string[]).join('/')} [DA VERIFICARE]`);
      r.push(`| ${c.id} | ${cella(c.nome)} | ${cella(c.tipo)} | ${(c.ruoli as string[]).join(', ') || '-'} | ${cella(extra.join(' ; ') || '-')} |`);
    }
  }
  r.push('');
  return r;
}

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
  if (!stdin.isTTY) return Promise.reject(new Error('CLICKUP_API_TOKEN non impostata e il terminale non è interattivo: impostala (vedi docs/clickup-esplorazione.md)'));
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

async function chiediConferma(domanda: string): Promise<boolean> {
  if (!process.stdin.isTTY) throw new Error('serve una conferma ma il terminale non è interattivo: usa --si');
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^(s|si|sì|y|yes)$/i.test((await rl.question(domanda)).trim());
  } finally {
    rl.close();
  }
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
    const dip: Dipendenze = {
      fetchFn: (u, i) => fetch(u, i),
      ora: () => Date.now(),
      dormi: (ms) => new Promise((r) => setTimeout(r, ms)),
      out: (riga) => console.log(riga),
      conferma: chiediConferma,
      scrivi: (p, c) => writeFile(p, c, { mode: 0o600 }),
      creaCartella: async (p) => {
        await mkdir(p, { recursive: true, mode: 0o700 });
      },
    };
    if (o.diagnostica) return await diagnostica(o, dip);
    const esito = await esplora(o, dip);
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

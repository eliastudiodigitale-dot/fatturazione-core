import { Writable } from 'node:stream';
import pg from 'pg';
import { caricaConfig, type Config } from '../src/config.js';
import { creaPool, type Interrogabile } from '../src/db.js';
import { riserva, type Documento } from '../src/documenti.js';
import { Blocco } from '../src/blocco.js';
import { creaApp, opzioniLogger, type DepsApp } from '../src/app.js';
import { creaEventi, type Elaboratore } from '../src/eventi.js';
import type { Notificatore } from '../src/notifiche.js';
import type { ClienteEmail } from '../src/email-brevo.js';
import { ErroreClickUp, chiaviIn, type CampoLista, type ClickUpApi, type Commento, type FiltriTask, type MembroClickUp, type ModificaTask, type NuovaTask, type Priorita, type ListaSpazio, type SpazioClickUp, type StatoLista, type TaskCrm, type SottotaskLetta, type TaskDettaglio, type TaskInfo } from '../src/clickup.js';
import type { StripeApi } from '../src/stripe.js';
import { creaStratoPortale } from '../src/clickup-cache.js';
import { transitoProcesso } from '../src/transito.js';
import { ENV_TEST, PORTA } from './setup/env.js';

export const cfgTest = (extra: Record<string, string | undefined> = {}): Config => caricaConfig({ ...ENV_TEST, ...extra });
/** Come cfgTest, con le liste dei progetti proforme già composte (in produzione le compone caricaConfigAttiva dalle impostazioni del DB, #149). */
export const cfgConListe = (extra: Record<string, string | undefined>, liste: { attivita: string; lista: string }[]): Config => {
  const c = cfgTest(extra);
  c.proforme.liste = liste;
  return c;
};

export const admin = new pg.Pool({ host: '127.0.0.1', port: PORTA, user: 'postgres', password: 'test', database: 'fatturazione', max: 2 });

/** Regole SLA di partenza dei test: 24/72 ore ovunque, heyciar (1201170000006998) 48/72 più i piani 48h, 3d, 5d, 7d (nessun piano predefinito). */
export async function impostaSlaTest() {
  await admin.query('TRUNCATE sla_piani, sla_business');
  await admin.query(`INSERT INTO sla_business (business, prima_risposta_ore, risoluzione_ore, piano_predefinito) VALUES ('*', 24, 72, NULL), ('1201170000006998', 48, 72, NULL)`);
  await admin.query(`INSERT INTO sla_piani (business, piano, prima_risposta_ore, risoluzione_ore) VALUES ('1201170000006998','48h',24,48), ('1201170000006998','3d',36,72), ('1201170000006998','5d',60,120), ('1201170000006998','7d',84,168)`);
}

export async function svuota() {
  // audit_log (006) e avvisi (008) hanno un trigger anti-TRUNCATE: nei test, come superutente, lo si sospende solo per lo svuotamento (una transazione sola).
  await admin.query(
    `ALTER TABLE audit_log DISABLE TRIGGER USER;
     ALTER TABLE avvisi DISABLE TRIGGER USER;
     TRUNCATE storico, documenti, eventi_ricevuti, contatori, utenti_dashboard, risposte_rapide, pagamenti, impostazioni, segreti, audit_log, avvisi, sessioni, business RESTART IDENTITY CASCADE;
     ALTER TABLE audit_log ENABLE TRIGGER USER;
     ALTER TABLE avvisi ENABLE TRIGGER USER;
     ALTER TABLE export_cursore DISABLE TRIGGER USER;
     UPDATE export_cursore SET sequenza = 0, ultimo_hash = NULL, cursore_txid = NULL, cursore_id = NULL, cursore_ms = NULL, cursore_impronte = '[]',
       ultimo_successo = NULL, ultimo_tentativo = NULL, ultimo_errore = NULL, in_sospeso = NULL, chiavi = '{}';
     ALTER TABLE export_cursore ENABLE TRIGGER USER;`,
  );
  await impostaBusinessTest();
  await impostaSlaTest();
  transitoProcesso.svuota(); // i dati in transito (RAM) non devono passare da un test all'altro
}

/**
 * Attività dei test (#73): l'id è quello dello spazio ClickUp. I primi tre sono gli id veri (reti, visual, heyciar: la 007 li inserisce in `business`,
 * qui sono tutti attivi), gli altri due sono id di prova per i test sull'ambito. `svuota` ripulisce `business` e riparte da queste cinque.
 */
export const BUSINESS_TEST = ['901510121735', '90158195857', '900000000001', '1201170000006998', '900000000002'] as const;
export async function impostaBusinessTest() {
  await admin.query(`INSERT INTO business (id, aggiornato_da) SELECT x, 'test' FROM unnest($1::text[]) x`, [[...BUSINESS_TEST]]);
}

/** Totale in euro di un payload (somma delle righe), per i test che inseriscono documenti direttamente: la colonna `totale` è NOT NULL (migrazione 007). */
export const totaleDi = (payload: { righe?: { importo: number }[] }): string => ((payload.righe ?? []).reduce((s, r) => s + Math.round(r.importo * 100), 0) / 100).toFixed(2);

/**
 * Riserva un documento come i test storici: `payload.righe` (e un eventuale `payload.cliente`) si leggono per calcolare il totale ma NON si salvano
 * (dal pezzo S2 nel DB non entrano righe né dati del cliente, #74); nel payload restano solo rata e id tecnici.
 */
export function riservaTest(db: Interrogabile, p: { ref: string; tipo: 'fattura' | 'proforma'; fonte: string; business: string | null; payload: { righe?: unknown; cliente?: unknown; rata?: string; dati_fonte?: Record<string, unknown> } }): Promise<Documento> {
  const { righe, rata, dati_fonte } = p.payload;
  return riserva(db, { ref: p.ref, tipo: p.tipo, fonte: p.fonte, business: p.business, righe: righe as { importo: number }[], payload: { rata: rata ?? 'unica', ...(dati_fonte ? { dati_fonte } : {}) } });
}

export function poolApp() {
  return creaPool(cfgTest().pg);
}

export function notificheFinte(): Notificatore & { lista: { codice: string; dettagli: unknown }[] } {
  const lista: { codice: string; dettagli: unknown }[] = [];
  return { lista, anomalia: (codice, dettagli) => void lista.push({ codice, dettagli }) };
}

export function logCatturato() {
  const righe: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      righe.push(chunk.toString());
      cb();
    },
  });
  return { righe, logger: { ...opzioniLogger, level: 'info', stream } };
}

const logMuto = { info() {}, warn() {}, error() {}, debug() {}, fatal() {}, trace() {}, child() { return logMuto; }, level: 'silent', silent() {} } as never;
export { logMuto };

export async function costruisci(o: {
  cfg?: Config;
  pool: pg.Pool;
  elaboratori?: Record<string, Elaboratore>;
  stripe?: StripeApi;
  sbloccato?: boolean;
  logger?: unknown;
  dashboard?: { fetchFn?: typeof fetch; gotenbergFetch?: typeof fetch; ora?: () => number; otpStepUp?: boolean; email?: ClienteEmail };
  /** ClickUp finto: si cabla come in produzione (strato del portale con cache, `cfg.clickup.cache`). Senza, il portale funziona come prima. */
  clickup?: ClickUpApi;
  /** Variabili attive (#91): store, stato, riavvio e verifica delle integrazioni. Senza, il portale funziona come prima. */
  variabili?: DepsApp['variabili'];
  /** Aggiornamento automatico da ClickUp (#191). Senza, il portale mostra i dati del DB. */
  allineamento?: DepsApp['allineamento'];
}) {
  const cfg = o.cfg ?? cfgTest();
  const blocco = new Blocco(cfg.forzaBlocco);
  if (o.sbloccato !== false) blocco.esito([]);
  const notif = notificheFinte();
  const eventi = creaEventi(o.pool, logMuto, notif, o.elaboratori ?? {}, () => blocco.bloccato);
  const strato = o.clickup ? creaStratoPortale(o.clickup, cfg.clickup!.cache) : undefined;
  const app = await creaApp({ cfg, pool: o.pool, blocco, eventi, stripe: o.stripe, logger: (o.logger as never) ?? false, notif, dashboard: { otpStepUp: false, ...o.dashboard }, clickup: strato?.portale, variabili: o.variabili, allineamento: o.allineamento });
  return { app, blocco, eventi, notif, cfg, portale: strato?.portale, cache: strato?.cache };
}

export const AUTH = {
  n8n: { authorization: `Bearer ${ENV_TEST.N8N_TOKEN}` },
  dashboard: { authorization: `Bearer ${ENV_TEST.DASHBOARD_TOKEN}` },
  owner: { authorization: `Bearer ${ENV_TEST.OWNER_TOKEN}` },
};

export function bustaClickup(progetto: string, o: { tipo?: 'fattura' | 'proforma'; rata?: string } = {}) {
  const tipo = o.tipo ?? 'fattura';
  return {
    fonte: 'clickup',
    ref: `${progetto}|${tipo}|${o.rata ?? 'unica'}`,
    tipo,
    business: '901510121735',
    ...(o.rata ? { rata: o.rata } : {}),
    cliente: { nome: 'Mario Rossi', email: 'mario.rossi@example.com' },
    righe: [{ descrizione: 'Progetto', importo: 1000 }],
    dati_fonte: { clickup: { task_progetto_id: progetto, campo_relationship_id: 'campo-rel' } },
  };
}

/** I campi con gli id CLICKUP_CAMPO_* delle prove: il servizio controlla che la lista li abbia (#192). */
export const CAMPI_CONFIGURATI: CampoLista[] = Object.entries(ENV_TEST)
  .filter(([k]) => /^CLICKUP_CAMPO_.*_ID$/.test(k))
  .map(([, id]) => ({ id, name: id, type: 'short_text', options: [] }));

/** Una lista di documenti di prova completata con i campi configurati che non dichiara. */
export const conConfigurati = (campi: CampoLista[]): CampoLista[] => [...campi, ...CAMPI_CONFIGURATI.filter((c) => !campi.some((x) => x.id === c.id))];

/** ClickUp finto in memoria, con guasti simulabili. */
/** Stati della lista dei documenti: l'approvazione pretende "pf inviata" (#219); il primo resta quello con cui nasce una task senza stato. */
export const STATI_DOCUMENTI: StatoLista[] = [{ nome: 'to do', tipo: 'open', ordine: 0, colore: null }, { nome: 'pf inviata', tipo: 'custom', ordine: 1, colore: null }];

export class ClickUpFinto implements ClickUpApi {
  task = new Map<string, { lista: string; chiave: string | null; t?: NuovaTask; creata?: Date; collegati: string[]; numeri?: { tipo: 'fattura' | 'proforma'; anno: number; numero: number }[] }>();
  giu = false;
  /** Lancia dopo aver creato la task (simula pod ucciso / conferma persa). */
  crashDopoCreazione = false;
  /** Liste che ClickUp rifiuta con 400 (ID sbagliato). */
  rifiutaLista = new Set<string>();
  chiamate = 0;
  /** Richieste per corsia: `interattiva` se fatte da `interattivo()`, altrimenti `background`. */
  perCategoria: Record<Priorita, number> = { interattiva: 0, background: 0 };
  private corsia: Priorita = 'background';
  private seq = 0;
  private check() {
    this.chiamate++;
    this.perCategoria[this.corsia]++;
    if (this.giu) throw new ErroreClickUp(0, 'ClickUp giù');
  }
  /** Vista dello stesso finto che conta le richieste come interattive (stato e task sono condivisi). */
  interattivo(): ClickUpApi {
    return new Proxy(this, {
      get: (t, k) => {
        const v = Reflect.get(t, k, t) as unknown;
        if (typeof v !== 'function') return v;
        // check() è la prima istruzione di ogni metodo async: basta impostare la corsia per la parte sincrona.
        return (...a: unknown[]) => {
          t.corsia = 'interattiva';
          try {
            return (v as (...x: unknown[]) => unknown).apply(t, a);
          } finally {
            t.corsia = 'background';
          }
        };
      },
    });
  }
  async cercaPerChiave(listId: string, chiave: string) {
    this.check();
    if (this.rifiutaLista.has(listId)) throw new ErroreClickUp(400, 'lista non valida');
    return [...this.task].filter(([, v]) => v.lista === listId && v.chiave === chiave).map(([k]) => k);
  }
  /** Guasto simulato su una scrittura (crea, aggiorna, campo, archivia): se restituisce un errore, la scrittura lo lancia dopo `check()`. */
  faiFallire: ((op: 'crea' | 'aggiorna' | 'campo' | 'archivia' | 'collega', arg: { taskId?: string; campoId?: string }) => Error | undefined) | undefined;
  private fallisci(op: 'crea' | 'aggiorna' | 'campo' | 'archivia' | 'collega', arg: { taskId?: string; campoId?: string } = {}) {
    const e = this.faiFallire?.(op, arg);
    if (e) throw e;
  }
  /** Come ClickUp rilegge un valore: i menu a tendina di una lista con campi propri tornano col nome della voce (come `valoreCampo`). */
  private letto(lista: string | undefined, campoId: string, valore: unknown): string | string[] | null {
    if (valore === null || valore === undefined) return null;
    if (Array.isArray(valore)) return valore.map(String);
    const campo = lista !== undefined ? this.campiPerLista.get(lista)?.find((x) => x.id === campoId) : undefined;
    if (campo?.type === 'drop_down') return campo.options.find((o) => o.id === String(valore))?.name ?? String(valore);
    return String(valore);
  }
  async creaTask(listId: string, t: NuovaTask) {
    this.check();
    this.fallisci('crea');
    if (this.rifiutaLista.has(listId)) throw new ErroreClickUp(400, 'lista non valida');
    const id = `t${++this.seq}`;
    const chiave = String(t.campi.find((c) => c.id === 'campo-chiave')?.value ?? '');
    // I campi relazione scritti alla creazione ({ add: [...] }) diventano collegamenti, come in ClickUp.
    const relazioni = t.campi.filter((c) => typeof c.value === 'object' && c.value !== null && 'add' in c.value);
    this.task.set(id, { lista: listId, chiave, t: { ...t, campi: t.campi.filter((c) => !relazioni.includes(c)) }, collegati: [], creata: new Date() });
    for (const c of this.ignoraRelazioniAllaCreazione ? [] : relazioni) {
      for (const target of (c.value as { add: string[] }).add) {
        this.task.get(id)!.collegati.push(target);
        this.collegamenti.push({ taskId: id, campoId: c.id, target });
        const r = this.relazioniCreate.get(id) ?? {};
        this.relazioniCreate.set(id, { ...r, [c.id]: [...(r[c.id] ?? []), { id: target }] });
      }
    }
    if (t.parent) this.parentDi.set(id, t.parent);
    if (this.crashDopoCreazione) {
      this.crashDopoCreazione = false;
      throw new Error('processo interrotto');
    }
    return id;
  }
  /** ClickUp che accetta la creazione ma non scrive (e non conferma) i campi relazione. */
  ignoraRelazioniAllaCreazione = false;
  creazioniLette = 0;
  async creaTaskLetta(listId: string, t: NuovaTask): Promise<TaskCrm> {
    this.creazioniLette++;
    const id = await this.creaTask(listId, t);
    return this.tutteCrm(listId).find((x) => x.id === id)!;
  }
  /** La GET di una task porta anche le nipoti (come il ClickUp vero con include_subtasks), non solo le figlie. */
  discendentiNelGet = false;
  private discendenti(progettoId: string): TaskCrm[] {
    const tutte = [...new Set([...this.crm.keys(), ...[...this.task.values()].map((v) => v.lista)])].flatMap((l) => this.tutteCrm(l));
    const visti = new Set([progettoId]);
    const out: TaskCrm[] = [];
    for (let cresce = true; cresce; ) {
      cresce = false;
      for (const x of tutte) {
        const madre = x.parent ?? this.parentDi.get(x.id);
        if (!visti.has(x.id) && madre && visti.has(madre)) {
          visti.add(x.id);
          out.push({ ...x, parent: madre });
          cresce = true;
        }
      }
    }
    return out;
  }
  sottotaskListaChiamate = 0;
  /** Ciò che la lettura della lista rende diverso dalla GET singola (per i ripieghi). */
  alteraLista: ((t: SottotaskLetta) => SottotaskLetta | undefined) | undefined;
  /** Come il ClickUp vero: tutte le task della lista nello stato chiesto, di ogni livello. */
  async sottotaskLista(listId: string, stato: string): Promise<SottotaskLetta[]> {
    this.check();
    this.sottotaskListaChiamate++;
    return this.tutteCrm(listId).flatMap((t) => {
      if (t.stato.nome !== stato) return [];
      const x: SottotaskLetta = { ...t, parent: t.parent ?? this.parentDi.get(t.id) ?? null, descrizione: t.descrizione ?? '', conDescrizione: true };
      const y = this.alteraLista ? this.alteraLista(x) : x;
      return y ? [y] : [];
    });
  }
  /** Collegamenti scritti con `collegaProgetto`, per campo relazione (P3: progetto-rif, cliente-rif, rel-ft-pf). */
  collegamenti: { taskId: string; campoId: string; target: string }[] = [];
  /** Relazioni delle task create dal servizio, per id del campo: tornano nelle letture come in ClickUp. */
  private relazioniCreate = new Map<string, Record<string, { id: string }[]>>();
  async collegaProgetto(taskId: string, campo: string, progetto: string) {
    this.check();
    this.fallisci('collega', { taskId, campoId: campo });
    this.task.get(taskId)?.collegati.push(progetto);
    this.collegamenti.push({ taskId, campoId: campo, target: progetto });
    const aggiungi = (r: Record<string, { id: string }[]>) => ({ ...r, [campo]: [...(r[campo] ?? []).filter((x) => x.id !== progetto), { id: progetto }] });
    if (this.task.has(taskId)) this.relazioniCreate.set(taskId, aggiungi(this.relazioniCreate.get(taskId) ?? {}));
    // Task CRM scritte dal test (i progetti): la relazione si rilegge e la task risulta modificata ora.
    for (const [lista, task] of this.crm) {
      if (task.some((x) => x.id === taskId)) this.crm.set(lista, task.map((x) => (x.id === taskId ? { ...x, relazioni: aggiungi(x.relazioni), modificata: new Date() } : x)));
    }
  }
  /** Task storica creata a mano (senza chiave), con i numeri nei campi Anno / nr-*. */
  aggiungiAMano(listId: string, numeri: { tipo: 'fattura' | 'proforma'; anno: number; numero: number }[]) {
    const id = `m${++this.seq}`;
    this.task.set(id, { lista: listId, chiave: null, collegati: [], numeri });
    return id;
  }
  /** Campi delle liste: di partenza il menu "Business" con le tre attività (#80) e i campi configurati in tests/setup/env.ts, come nelle liste reali (#192). */
  opzioni: CampoLista[] = [...CAMPI_CONFIGURATI, { id: 'campo-business', name: 'Business', type: 'drop_down', options: [{ id: 'op-visual', name: 'visual' }, { id: 'op-reti', name: 'reti' }, { id: 'op-heyciar', name: 'heyciar' }] }];
  /** Campi propri di una lista (id lista -> campi); le liste senza voce hanno `opzioni`. */
  campiPerLista = new Map<string, CampoLista[]>();
  campiListaChiamate = 0;
  /** Liste per cui ClickUp rifiuta la lettura dei campi (4xx, id sbagliato). */
  campiRifiutati = new Set<string>();
  async campiLista(listId?: string): Promise<CampoLista[]> {
    this.check();
    this.campiListaChiamate++;
    if (listId !== undefined && this.campiRifiutati.has(listId)) throw new ErroreClickUp(404, 'lista non trovata');
    return (listId !== undefined ? this.campiPerLista.get(listId) : undefined) ?? this.opzioni;
  }
  /** Stati di una lista (id lista -> stati, in ordine di colonna): servono alle pipeline del CRM. Le liste senza voce non hanno stati. */
  /** La lista dei documenti ha di partenza gli stati che l'approvazione pretende (#219): il primo resta quello con cui nasce una task senza stato. */
  statiPerLista = new Map<string, StatoLista[]>([['lista-proforme', STATI_DOCUMENTI]]);
  statiListaChiamate = 0;
  async statiLista(listId: string): Promise<StatoLista[]> {
    this.check();
    this.statiListaChiamate++;
    if (this.rifiutaLista.has(listId)) throw new ErroreClickUp(400, 'lista non valida');
    return this.statiPerLista.get(listId) ?? [];
  }
  /** Tipo di uno stato come lo darebbe ClickUp: dalla lista se la conosce, altrimenti `risolto` e `chiuso` sono chiusi (ticket). */
  private tipoStato(listId: string | undefined, nome: string): string {
    const noto = listId !== undefined ? this.statiPerLista.get(listId)?.find((x) => x.nome === nome) : undefined;
    if (noto) return noto.tipo;
    return ['risolto', 'chiuso'].includes(nome) ? 'closed' : 'open';
  }
  /** Nomi degli spazi ClickUp (id -> nome); uno spazio non presente risponde 404. */
  nomiSpazio = new Map<string, string>([['901510121735', 'reti'], ['90158195857', 'visual'], ['1201170000006998', 'heyciar']]);
  async nomeSpazio(spazioId: string): Promise<string> {
    this.check();
    const n = this.nomiSpazio.get(spazioId);
    if (n === undefined) throw new ErroreClickUp(404, 'spazio non trovato');
    return n;
  }
  /** Spazi del workspace ClickUp: quelli di `nomiSpazio` (id -> nome); un test ne aggiunge altri (anche lo spazio P.Iva) sulla stessa mappa. */
  elencaSpaziChiamate = 0;
  async elencaSpazi(): Promise<SpazioClickUp[]> {
    this.check();
    this.elencaSpaziChiamate++;
    return [...this.nomiSpazio].map(([id, nome]) => ({ id, nome }));
  }
  /** Liste degli spazi ClickUp (id spazio -> liste): per scegliere la lista dei progetti nelle Impostazioni (#149). Uno spazio senza voce risponde 404. */
  listePerSpazio = new Map<string, ListaSpazio[]>();
  listeSpazioChiamate = 0;
  async listeSpazio(spazioId: string): Promise<ListaSpazio[]> {
    this.check();
    this.listeSpazioChiamate++;
    const l = this.listePerSpazio.get(spazioId);
    if (l === undefined) throw new ErroreClickUp(404, 'spazio non trovato');
    return l;
  }
  /** Task CRM scritte a mano dal test (clienti, ticket aperti da un operatore in ClickUp). */
  crm = new Map<string, TaskCrm[]>();
  /** Modifiche "fatte in ClickUp" su task create dal servizio (stato, assegnati, priorità...). */
  modifiche = new Map<string, Partial<TaskCrm>>();
  ultimoFiltroData: Date | undefined;
  aggiungiCrm(listId: string, t: Partial<TaskCrm> & { id: string; nome: string }): TaskCrm {
    const completa: TaskCrm = { stato: { nome: 'to do', tipo: 'open' }, priorita: null, creata: new Date(), modificata: new Date(), chiusa: null, assegnati: [], tag: [], campi: {}, parent: null, relazioni: {}, ...t };
    this.crm.set(listId, [...(this.crm.get(listId) ?? []), completa]);
    if (completa.parent) this.parentDi.set(completa.id, completa.parent);
    return completa;
  }
  /** Ultimi filtri ricevuti da elencaTask / elencaTaskCrm (per i test). */
  ultimiFiltri: FiltriTask | undefined;
  /** Task madre di ogni task (id figlio -> id madre): per i subtask creati con `parent` o impostati dal test. */
  parentDi = new Map<string, string>();
  archiviate = new Set<string>();
  commentiDi = new Map<string, Commento[]>();
  commentiAggiunti: { taskId: string; testo: string }[] = [];
  private tutteCrm(listId: string): TaskCrm[] {
    // Le task create dal servizio in quella lista tornano come task CRM (come farebbe ClickUp).
    const create = [...this.task]
      .filter(([, v]) => v.lista === listId && v.t)
      .map(([id, v]): TaskCrm => ({
        id,
        nome: v.t!.nome,
        stato: { nome: v.t!.stato ?? this.statiPerLista.get(listId)?.[0]?.nome ?? 'to do', tipo: this.tipoStato(listId, v.t!.stato ?? this.statiPerLista.get(listId)?.[0]?.nome ?? 'to do') },
        priorita: v.t!.priorita ?? null,
        creata: v.creata ?? new Date(),
        modificata: new Date(),
        chiusa: null,
        assegnati: (v.t!.assegnatari ?? []).map((id) => this.membriFinti.find((m) => m.id === id)?.nome ?? id),
        ...(v.t!.assegnatari?.length ? { assegnatiId: v.t!.assegnatari } : {}),
        tag: [],
        campi: Object.fromEntries(v.t!.campi.map((c) => [c.id, this.letto(listId, c.id, c.value)])),
        parent: this.parentDi.get(id) ?? null,
        relazioni: this.relazioniCreate.get(id) ?? {},
        ...this.modifiche.get(id),
      }));
    return [...(this.crm.get(listId) ?? []), ...create]
      .map((t) => (t.parent || !this.parentDi.has(t.id) ? t : { ...t, parent: this.parentDi.get(t.id)! }))
      .map((t) => (this.archiviate.has(t.id) ? { ...t, archiviata: true } : t));
  }
  async elencaTaskCrm(listId: string, o: FiltriTask = {}): Promise<TaskCrm[]> {
    this.check();
    this.ultimoFiltroData = o.modificateDopo;
    this.ultimiFiltri = o;
    return this.tutteCrm(listId).filter(
      (t) =>
        (!o.modificateDopo || (t.modificata ?? new Date(0)) > o.modificateDopo) &&
        (!o.stati?.length || o.stati.includes(t.stato.nome)) &&
        (!o.assegnatari?.length || t.assegnati.some((x) => o.assegnatari!.includes(x))) &&
        (!o.tag?.length || t.tag.some((x) => o.tag!.includes(x))) &&
        (o.campi ?? []).every((c) => t.campi[c.campoId] === String(c.valore)) &&
        (!o.soloPadri || !t.parent) &&
        (o.archiviate !== false || !this.archiviate.has(t.id)),
    );
  }
  async leggiTask(taskId: string): Promise<TaskDettaglio> {
    this.check();
    for (const lista of new Set([...this.crm.keys(), ...[...this.task.values()].map((v) => v.lista)])) {
      const tutte = this.tutteCrm(lista);
      const t = tutte.find((x) => x.id === taskId);
      if (t) {
        return { ...t, descrizione: t.descrizione ?? '', parent: t.parent ?? this.parentDi.get(taskId) ?? null, lista, archiviata: this.archiviate.has(taskId), sottotask: this.discendentiNelGet ? this.discendenti(taskId) : tutte.filter((x) => x.parent === taskId || this.parentDi.get(x.id) === taskId) };
      }
    }
    throw new ErroreClickUp(404, 'task non trovata');
  }
  async commenti(taskId: string): Promise<Commento[]> {
    this.check();
    return this.commentiDi.get(taskId) ?? [];
  }
  async aggiungiCommento(taskId: string, testo: string): Promise<string> {
    this.check();
    this.commentiAggiunti.push({ taskId, testo });
    const lista = this.commentiDi.get(taskId) ?? this.commentiDi.set(taskId, []).get(taskId)!;
    const id = `c${++this.seq}`;
    lista.push({ id, testo, autore: 'servizio', data: new Date() });
    return id;
  }
  /** Task con il campo uguale al valore (confronto esatto sul testo), non archiviate. */
  async cercaPerCampo(listId: string, campoId: string, valore: string): Promise<TaskCrm[]> {
    this.check();
    return this.tutteCrm(listId).filter((t) => !this.archiviate.has(t.id) && t.campi[campoId] === valore);
  }
  async archiviaTask(taskId: string): Promise<void> {
    this.check();
    this.fallisci('archivia', { taskId });
    this.archiviate.add(taskId);
  }
  /** Scritture fatte dal portale sulle schede cliente. */
  aggiornamenti: { taskId: string; mod: ModificaTask }[] = [];
  campiImpostati: { taskId: string; campoId: string; valore: unknown }[] = [];
  /** Membri del workspace ClickUp (assegnatari): id, nome utente ed email. */
  membriFinti: MembroClickUp[] = [{ id: '501', nome: 'elia', email: 'owner@example.org' }, { id: '502', nome: 'assistente', email: 'ass-reti@example.org' }];
  async membri(): Promise<MembroClickUp[]> {
    this.check();
    return this.membriFinti;
  }
  /** Come ClickUp riscrive le relazioni di una task. */
  async modificaRelazione(taskId: string, campoId: string, mod: { aggiungi: string[]; togli: string[] }): Promise<void> {
    this.check();
    this.fallisci('collega', { taskId, campoId });
    this.collegamenti.push(...mod.aggiungi.map((target) => ({ taskId, campoId, target })));
    this.relazioniTolte.push(...mod.togli.map((target) => ({ taskId, campoId, target })));
    const cambia = (r: Record<string, { id: string }[]>) => ({ ...r, [campoId]: [...(r[campoId] ?? []).filter((x) => !mod.togli.includes(x.id) && !mod.aggiungi.includes(x.id)), ...mod.aggiungi.map((id) => ({ id }))] });
    if (this.task.has(taskId)) this.relazioniCreate.set(taskId, cambia(this.relazioniCreate.get(taskId) ?? {}));
    for (const [lista, task] of this.crm) {
      if (task.some((x) => x.id === taskId)) this.crm.set(lista, task.map((x) => (x.id === taskId ? { ...x, relazioni: cambia(x.relazioni), modificata: new Date() } : x)));
    }
  }
  relazioniTolte: { taskId: string; campoId: string; target: string }[] = [];
  async aggiornaTask(taskId: string, mod: ModificaTask): Promise<void> {
    this.check();
    this.fallisci('aggiorna', { taskId });
    this.aggiornamenti.push({ taskId, mod });
    // Il nuovo nome, stato, priorità o assegnatari si rileggono, come farebbe ClickUp.
    const listaDi = this.task.get(taskId)?.lista ?? [...this.crm].find(([, v]) => v.some((x) => x.id === taskId))?.[0];
    const nuovo: Partial<TaskCrm> = { ...(mod.nome !== undefined ? { nome: mod.nome } : {}), ...(mod.stato !== undefined ? { stato: { nome: mod.stato, tipo: this.tipoStato(listaDi, mod.stato) } } : {}), ...(mod.priorita !== undefined ? { priorita: mod.priorita } : {}), modificata: new Date() };
    const conAssegnati = (x: TaskCrm): Partial<TaskCrm> => {
      if (!mod.assegnatari) return {};
      const ids = [...(x.assegnatiId ?? []).filter((i) => !mod.assegnatari!.togli.includes(i)), ...mod.assegnatari.aggiungi];
      return { assegnatiId: ids, assegnati: ids.map((i) => this.membriFinti.find((m) => m.id === i)?.nome ?? i) };
    };
    for (const [lista, task] of this.crm) {
      if (task.some((x) => x.id === taskId)) this.crm.set(lista, task.map((x) => (x.id === taskId ? { ...x, ...nuovo, ...conAssegnati(x) } : x)));
    }
    if (this.task.get(taskId)?.t) {
      const t = this.tutteCrm(this.task.get(taskId)!.lista).find((x) => x.id === taskId)!;
      this.modifiche.set(taskId, { ...this.modifiche.get(taskId), ...nuovo, ...conAssegnati(t) });
    }
  }
  /** Opzioni (`value_options`) con cui sono stati scritti i campi, per campo. */
  opzioniCampi: { taskId: string; campoId: string; opzioni: { time: boolean } }[] = [];
  async impostaCampo(taskId: string, campoId: string, valore: unknown, opzioni?: { time: boolean }): Promise<void> {
    this.check();
    this.fallisci('campo', { taskId, campoId });
    this.campiImpostati.push({ taskId, campoId, valore });
    if (opzioni) this.opzioniCampi.push({ taskId, campoId, opzioni });
    // Come ClickUp: il valore scritto si rilegge (la chiave serve a riconoscere una task già trasformata).
    const t = this.task.get(taskId);
    if (t?.t) {
      t.t.campi = [...t.t.campi.filter((c) => c.id !== campoId), { id: campoId, value: valore as string }];
      if (campoId === 'campo-chiave') t.chiave = String(valore);
      this.modifiche.set(taskId, { ...this.modifiche.get(taskId), modificata: new Date() });
    }
    // Task CRM scritte a mano dal test (clienti, referenti): il valore si rilegge, come farebbe ClickUp, e la task risulta modificata ora.
    for (const [lista, task] of this.crm) {
      const i = task.findIndex((x) => x.id === taskId);
      if (i < 0) continue;
      const vecchia = task[i]!;
      const campi = { ...vecchia.campi, [campoId]: this.letto(lista, campoId, valore) };
      this.crm.set(lista, task.map((x, j) => (j === i ? { ...vecchia, campi, modificata: new Date() } : x)));
    }
  }
  async elencaTask(listId: string, filtri: FiltriTask = {}): Promise<TaskInfo[]> {
    this.check();
    this.ultimiFiltri = filtri;
    return [...this.task]
      .filter(([, v]) => v.lista === listId)
      .filter(([, v]) => (filtri.campi ?? []).every((c) => String(v.t?.campi.find((x) => x.id === c.campoId)?.value) === String(c.valore)))
      .map(([id, v]) => {
        // Come infoTask: i numeri della chiave più quelli dei campi, senza doppioni.
        const k = v.chiave ? chiaviIn(v.chiave) : [];
        return { id, chiave: v.chiave, numeri: [...k, ...(v.numeri ?? []).filter((n) => !k.some((x) => x.tipo === n.tipo && x.numero === n.numero))] };
      });
  }
}

export async function aspetta(cond: () => Promise<boolean>, ms = 5000) {
  const fine = Date.now() + ms;
  while (Date.now() < fine) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('condizione non raggiunta');
}

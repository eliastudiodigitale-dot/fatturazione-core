// Cache in memoria dei dati letti da ClickUp (#59): pochi minuti, mai su disco, mai nei log.
// ClickUp è l'unica fonte dei dati personali: qui si tiene solo una copia breve per non superare il limite di richieste.
import { ErroreClickUp, type StatoLista, type ListaSpazio, type SpazioClickUp, type CampoLista, type ClickUpApi, type Commento, type FiltriTask, type MembroClickUp, type ModificaTask, type NuovaTask, type SottotaskLetta, type TaskCrm, type TaskDettaglio, type ValoreCampo } from './clickup.js';

/**
 * ClickUp non risponde (rete, timeout, 429, 5xx, coda piena) e non c'è un dato in cache ancora utilizzabile.
 * Porta `statusCode = 502` e `code`; l'error handler di `src/app.ts` la traduce in 502 `{ errore: 'clickup_non_disponibile' }`.
 */
export class ErroreClickUpNonDisponibile extends Error {
  readonly code = 'clickup_non_disponibile';
  readonly statusCode = 502;
  constructor() {
    super('ClickUp non risponde: riprova tra poco');
  }
}

/**
 * Vero se l'errore dice "ClickUp non raggiungibile" (status 0 = rete o timeout, 429, 5xx) e non "la richiesta è sbagliata"
 * (400, 404). Qualsiasi altro errore (TypeError e simili: bug del programma) NON è un guasto di ClickUp: si rilancia com'è.
 */
export function clickUpNonDisponibile(e: unknown): boolean {
  if (e instanceof ErroreClickUpNonDisponibile) return true;
  if (e instanceof ErroreClickUp) return e.status === 0 || e.status === 429 || e.status >= 500;
  return false;
}

export interface OpzioniCache {
  /** Quanto resta fresco un dato. Default 3 minuti. */
  ttlMs?: number;
  /** Con ClickUp non raggiungibile, fino a quanto si serve un dato scaduto. Default 15 minuti. */
  maxVecchioMs?: number;
  /** Peso massimo: una voce singola pesa 1, un elenco pesa quanti elementi contiene. Default 5000. */
  maxElementi?: number;
  /** Ogni quanto un elenco si ricarica per intero invece che in modo incrementale (task archiviate o spostate non compaiono tra le modificate). Default 10 minuti. */
  ricaricaCompletaMs?: number;
  /** Solo log di conteggi e tempi: mai chiavi, valori o testi. */
  log?: { warn(o: object, msg?: string): void };
  ora?: () => number;
}

export interface Letto<T> {
  valore: T;
  /** Quando il dato è stato letto da ClickUp. */
  aggiornatoAlle: Date;
  /** Vero se ClickUp non rispondeva e si serve il dato scaduto (ancora entro il massimo). */
  vecchio: boolean;
}

interface Voce {
  valore: unknown;
  peso: number;
  letto: number;
  /** Rilettura chiesta dal portale: non è più fresca, ma resta utilizzabile se ClickUp non risponde. */
  scaduta?: boolean;
  /** Solo per gli elenchi. */
  elenco?: { perId: Map<string, { id: string; modificata: Date | null }>; ultimaModifica: number; completoIl: number };
}
interface InVolo {
  promessa: Promise<Letto<unknown>>;
  invalidata: boolean;
  avviata: number;
}

const MARGINE_INCREMENTALE_MS = 60_000;

export class CacheClickUp {
  private readonly voci = new Map<string, Voce>();
  private readonly involo = new Map<string, InVolo>();
  private readonly forzate = new Map<string, number>();
  private peso = 0;
  private readonly ttl: number;
  private readonly maxVecchio: number;
  private readonly maxElementi: number;
  private readonly ricaricaCompleta: number;
  private readonly ora: () => number;

  constructor(private readonly o: OpzioniCache = {}) {
    this.ttl = o.ttlMs ?? 180_000;
    this.maxVecchio = o.maxVecchioMs ?? 900_000;
    this.maxElementi = o.maxElementi ?? 5000;
    this.ricaricaCompleta = o.ricaricaCompletaMs ?? 600_000;
    this.ora = o.ora ?? Date.now;
  }

  /** Voci presenti (per i test e le metriche). */
  get dimensione(): number {
    return this.voci.size;
  }

  /** Dato singolo: dalla cache se fresco, altrimenti da ClickUp (una sola chiamata anche con richieste in parallelo). */
  leggi<T>(chiave: string, carica: () => Promise<T>): Promise<Letto<T>> {
    return this.risolvi<T>(chiave, async (_vecchia, adesso) => ({ valore: await carica(), peso: 1, letto: adesso }));
  }

  /**
   * Elenco di task con refresh incrementale: scaduto il TTL si chiedono a ClickUp solo le task modificate dopo l'ultima
   * modifica vista (`date_updated_gt`) e si fondono per id. Ogni `ricaricaCompletaMs` si rilegge tutto.
   */
  elenco<T extends { id: string; modificata: Date | null }>(chiave: string, carica: (modificateDopo?: Date) => Promise<T[]>): Promise<Letto<T[]>> {
    return this.risolvi<T[]>(chiave, async (vecchia, adesso) => {
      const el = vecchia?.elenco;
      const incrementale = el && adesso - el.completoIl < this.ricaricaCompleta;
      // Margine di 60 s: una modifica quasi contemporanea all'ultima vista non va persa (le task riviste si fondono per id).
      const nuove = await carica(incrementale ? new Date(el.ultimaModifica - MARGINE_INCREMENTALE_MS) : undefined);
      const perId = incrementale ? new Map(el.perId) : new Map<string, { id: string; modificata: Date | null }>();
      for (const t of nuove) perId.set(t.id, t);
      let ultima = incrementale ? el.ultimaModifica : 0;
      for (const t of perId.values()) ultima = Math.max(ultima, t.modificata?.getTime() ?? 0);
      const valore = [...perId.values()] as T[];
      return { valore, peso: Math.max(1, valore.length), letto: adesso, elenco: { perId, ultimaModifica: ultima, completoIl: incrementale ? el.completoIl : adesso } };
    });
  }

  /** Dato in cache (anche scaduto) senza chiamare ClickUp: serve a ricavare cose come il padre di una task prima di scrivere. */
  sbircia<T>(chiave: string): T | undefined {
    return this.voci.get(chiave)?.valore as T | undefined;
  }

  /** Dopo una scrittura: il dato in cache non vale più (anche un'eventuale lettura in corso non viene salvata). */
  invalida(...chiavi: string[]): void {
    for (const k of chiavi) {
      this.togli(k);
      const v = this.involo.get(k);
      if (v) {
        v.invalidata = true;
        this.involo.delete(k);
      }
    }
  }
  invalidaPrefisso(prefisso: string): void {
    const tutte = new Set([...this.voci.keys(), ...this.involo.keys()]);
    for (const k of tutte) if (k.startsWith(prefisso)) this.invalida(k);
  }
  /**
   * Le voci con questo prefisso si rileggono alla prossima richiesta ("Aggiorna"). Ripetuta entro `minimoMs`, o con la rilettura precedente ancora in volo,
   * non fa nulla: le richieste si uniscono a quella. Il dato resta come ripiego se ClickUp non risponde.
   */
  rinfresca(prefisso: string, minimoMs: number): void {
    const adesso = this.ora();
    const ultima = this.forzate.get(prefisso);
    if (ultima !== undefined && (adesso - ultima < minimoMs || [...this.involo].some(([k, v]) => k.startsWith(prefisso) && v.avviata >= ultima))) return;
    this.forzate.set(prefisso, adesso);
    for (const [k, v] of this.voci) if (k.startsWith(prefisso)) v.scaduta = true;
    for (const [k, v] of this.involo) {
      if (!k.startsWith(prefisso)) continue;
      v.invalidata = true; // letta prima della richiesta: non si salva e non si riusa
      this.involo.delete(k);
    }
  }
  svuota(): void {
    this.invalida(...new Set([...this.voci.keys(), ...this.involo.keys()]));
  }

  /**
   * Esegue una scrittura su ClickUp e poi invalida le chiavi toccate. Le chiavi si invalidano anche se la scrittura fallisce
   * (un timeout non dice se ClickUp l'ha applicata). Se ClickUp non risponde: `ErroreClickUpNonDisponibile`.
   */
  async scrivi<T>(chiavi: { esatte?: string[]; prefissi?: string[] }, fn: () => Promise<T>): Promise<T> {
    const invalida = () => {
      this.invalida(...(chiavi.esatte ?? []));
      for (const p of chiavi.prefissi ?? []) this.invalidaPrefisso(p);
    };
    try {
      return await fn();
    } catch (e) {
      if (clickUpNonDisponibile(e)) throw new ErroreClickUpNonDisponibile();
      throw e;
    } finally {
      invalida();
    }
  }

  private togli(k: string): void {
    const v = this.voci.get(k);
    if (!v) return;
    this.peso -= v.peso;
    this.voci.delete(k);
  }
  private metti(k: string, v: Voce): void {
    this.togli(k);
    if (v.peso > this.maxElementi) return; // troppo grande: non si tiene
    this.voci.set(k, v);
    this.peso += v.peso;
    // Fuori dal limite: via le voci meno usate di recente (la prima della mappa).
    for (const [vecchia] of this.voci) {
      if (this.peso <= this.maxElementi) break;
      if (vecchia === k) continue;
      this.togli(vecchia);
    }
  }

  private risolvi<T>(chiave: string, carica: (vecchia: Voce | undefined, adesso: number) => Promise<{ valore: T; peso: number; letto: number; elenco?: Voce['elenco'] }>): Promise<Letto<T>> {
    const adesso = this.ora();
    const v = this.voci.get(chiave);
    if (v && !v.scaduta && adesso - v.letto < this.ttl) {
      // Usata di recente: in fondo alla mappa.
      this.voci.delete(chiave);
      this.voci.set(chiave, v);
      return Promise.resolve({ valore: v.valore as T, aggiornatoAlle: new Date(v.letto), vecchio: false });
    }
    const incorso = this.involo.get(chiave);
    if (incorso) return incorso.promessa as Promise<Letto<T>>;

    const stato: InVolo = { promessa: undefined as never, invalidata: false, avviata: adesso };
    const inizio = this.ora();
    stato.promessa = (async (): Promise<Letto<unknown>> => {
      try {
        const r = await carica(v, adesso);
        if (!stato.invalidata) this.metti(chiave, { valore: r.valore, peso: r.peso, letto: r.letto, elenco: r.elenco });
        return { valore: r.valore, aggiornatoAlle: new Date(r.letto), vecchio: false };
      } catch (e) {
        if (!clickUpNonDisponibile(e)) throw e;
        // ClickUp non risponde: si serve il dato scaduto solo se è ancora entro il massimo.
        const eta = this.ora() - (v?.letto ?? 0);
        if (v && !stato.invalidata && eta <= this.maxVecchio) {
          this.o.log?.warn({ evento: 'clickup_cache_vecchia', status: e instanceof ErroreClickUp ? e.status : undefined, nome: e instanceof Error ? e.name : undefined, etaSec: Math.round(eta / 1000), peso: v.peso, ms: this.ora() - inizio }, 'ClickUp non risponde: dato dalla cache');
          return { valore: v.valore, aggiornatoAlle: new Date(v.letto), vecchio: true };
        }
        this.o.log?.warn({ evento: 'clickup_non_disponibile', status: e instanceof ErroreClickUp ? e.status : undefined, nome: e instanceof Error ? e.name : undefined, ms: this.ora() - inizio }, 'ClickUp non risponde');
        throw new ErroreClickUpNonDisponibile();
      } finally {
        if (this.involo.get(chiave) === stato) this.involo.delete(chiave);
      }
    })();
    this.involo.set(chiave, stato);
    return stato.promessa as Promise<Letto<T>>;
  }
}

// --- Letture e scritture del portale: API in corsia interattiva + cache + invalidazioni ---

const kTask = (id: string) => `task:${id}`;
const kCommenti = (id: string) => `commenti:${id}`;
const kLista = (lista: string) => `lista:${lista}:`;
/** Tra due riletture forzate della stessa lista: protegge le 40 richieste al minuto. */
const MIN_RINFRESCO_MS = 10_000;

/**
 * Letture e scritture di ClickUp per il portale. Le richieste passano in corsia interattiva; le letture usano la cache;
 * ogni scrittura invalida la task toccata e gli elenchi della lista. Le chiavi della cache contengono id e filtri: non si loggano.
 */
export function creaPortaleClickUp(api: ClickUpApi, cache: CacheClickUp) {
  const ia = api.interattivo();
  /** Lettura che non passa dalla cache dei dati (campi e nomi degli spazi hanno già il loro TTL di 3 minuti nello strato): solo l'errore 502 chiaro. */
  const chiaro = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      // La causa resta leggibile (es. coda piena) per chi la vuole nell'avviso: la risposta non cambia.
      if (clickUpNonDisponibile(e)) throw Object.assign(new ErroreClickUpNonDisponibile(), { cause: e });
      throw e;
    }
  };
  /**
   * Chiavi da invalidare per una scrittura su una task: la task, gli elenchi della sua lista e, se è un subtask, anche la task madre
   * (che porta i subtask). Il padre si ricava dalla task in cache, oppure dal parametro `padre` se il chiamante lo conosce.
   */
  const tocca = (id: string, lista: string | null, extra: string[] = [], padre?: string | null) => {
    const p = padre ?? cache.sbircia<TaskDettaglio>(kTask(id))?.parent ?? null;
    return { esatte: [kTask(id), ...extra, ...(p ? [kTask(p)] : [])], prefissi: lista ? [kLista(lista)] : [] };
  };
  // Livelli di GET /task: provati = in questo processo si è visto che la risposta porta anche i nipoti (vale per tutte le letture dopo).
  let livelli = false;
  let provaInCorso = false;
  let prossimaProva = 0;
  /** Cerca nella lista un nipote e lo ritrova con la GET del nonno. Corsia di sfondo; al primo candidato si decide. */
  const provaNipote = async (liste: string[]): Promise<'provati' | 'senza_nipoti' | 'non_contenuto'> => {
    for (const lista of liste) {
      const perId = new Map((await api.campioneLista(lista)).map((t) => [t.id, t]));
      for (const a of perId.values()) {
        const b = a.parent ? perId.get(a.parent) : undefined;
        const c = b?.parent ? perId.get(b.parent) : undefined;
        if (!b || !c) continue;
        return (await api.leggiTask(c.id)).sottotask.some((t) => t.id === a.id && t.parent === b.id) ? 'provati' : 'non_contenuto';
      }
    }
    return 'senza_nipoti';
  };
  return {
    livelliProvati: (): boolean => livelli,
    segnaLivelliProvati: (): void => void (livelli = true),
    /**
     * Prova attiva dei livelli, una volta per processo: chi la chiama non aspetta. Se non riesce (nessun nipote, risposta che non lo contiene, errore) si
     * riprova non prima di un'ora e intanto vale il ripiego delle letture singole. Nel log solo il codice dell'esito.
     */
    provaLivelli: async (liste: string[], log?: { info?(o: object, msg: string): void }): Promise<void> => {
      if (livelli || provaInCorso || liste.length === 0 || Date.now() < prossimaProva) return;
      provaInCorso = true;
      let esito: string;
      try {
        esito = await provaNipote(liste);
      } catch {
        esito = 'errore';
      } finally {
        provaInCorso = false;
      }
      if (esito === 'provati') livelli = true;
      else prossimaProva = Date.now() + 3_600_000;
      log?.info?.({ evento: 'proforma_livelli', esito }, 'proforme: prova dei livelli delle sottotask');
    },
    task: (id: string): Promise<Letto<TaskDettaglio>> => cache.leggi(kTask(id), () => ia.leggiTask(id)),
    /** Task riletta da ClickUp senza passare dal dato in cache (che si butta): serve prima di scrivere, per decidere su valori attuali (ambito, attività). */
    /**
     * Task letta da ClickUp senza passare dalla cache e senza metterla in cache: per l'anteprima della proforma (#105), che deve mostrare i dati di adesso e non
     * lasciarne copie in memoria oltre la richiesta. Solo l'errore 502 chiaro.
     */
    taskDiretta: (id: string): Promise<TaskDettaglio> => chiaro(() => ia.leggiTask(id)),
    taskFresca: (id: string): Promise<Letto<TaskDettaglio>> => {
      cache.invalida(kTask(id));
      return cache.leggi(kTask(id), () => ia.leggiTask(id));
    },
    /** Lettura d'insieme delle sottotask di un progetto (proforme): mai in cache, solo l'errore 502 chiaro. */
    sottotaskDi: (progettoId: string): Promise<SottotaskLetta[]> => chiaro(() => ia.sottotaskDi(progettoId)),
    commenti: (id: string): Promise<Letto<Commento[]>> => cache.leggi(kCommenti(id), () => ia.commenti(id)),
    /**
     * Elenco di una lista (task non archiviate), incrementale. Una task tolta o archiviata direttamente in ClickUp sparisce
     * da qui solo alla ricarica completa (default 10 minuti); le modifiche fatte dal portale invalidano subito.
     */
    elenco: (lista: string, filtri: Omit<FiltriTask, 'modificateDopo' | 'archiviate'> = {}): Promise<Letto<TaskCrm[]>> =>
      cache.elenco<TaskCrm>(`${kLista(lista)}${JSON.stringify([filtri.stati ?? [], filtri.assegnatari ?? [], filtri.tag ?? [], filtri.campi ?? [], filtri.soloPadri === true])}`, (dopo) =>
        ia.elencaTaskCrm(lista, { ...filtri, archiviate: false, modificateDopo: dopo }),
      ),
    /**
     * Elenco filtrato riletto per intero a ogni scadenza (3 minuti), non incrementale: serve quando una task può uscire dal filtro senza essere
     * archiviata (una casella tolta), cosa che il refresh incrementale non vede. Solo task non archiviate. Le scritture della lista lo invalidano.
     */
    elencoCompleto: (lista: string, filtri: Pick<FiltriTask, 'campi' | 'soloPadri'> = {}): Promise<Letto<TaskCrm[]>> =>
      cache.leggi(`${kLista(lista)}completo:${JSON.stringify([filtri.campi ?? [], filtri.soloPadri === true])}`, () => ia.elencaTaskCrm(lista, { ...filtri, archiviate: false })),
    /** "Aggiorna" del portale: gli elenchi della lista si rileggono da ClickUp alla prossima richiesta, non dopo i 3 minuti. */
    rinfrescaLista: (lista: string): void => cache.rinfresca(kLista(lista), MIN_RINFRESCO_MS),
    /**
     * Task della lista che portano la chiave documento (`<tipo>|<anno>|<numero>`, #16): sempre da ClickUp, mai in cache, perché serve a non creare doppioni
     * dopo un timeout o un crash a metà (approvazione delle proforme, #110). Solo l'errore 502 chiaro.
     */
    cercaPerChiave: (lista: string, chiave: string): Promise<string[]> => chiaro(() => ia.cercaPerChiave(lista, chiave)),
    /**
     * Tutte le task di una lista di documenti (anche chiuse e archiviate) con i campi, sempre da ClickUp e mai in cache: serve al controllo del contatore e delle date
     * prima di assegnare un numero di fattura (#117, #113). Il servizio ne usa solo numeri, anni e date, mai nomi o importi. Solo l'errore 502 chiaro.
     */
    taskDocumenti: (lista: string): Promise<TaskCrm[]> => chiaro(() => ia.elencaTaskCrm(lista)),
    /** Ricerca per valore di un campo: mai in cache (il valore è un dato personale), ma con l'errore 502 chiaro. */
    cerca: (lista: string, campoId: string, valore: string): Promise<TaskCrm[]> => chiaro(() => ia.cercaPerCampo(lista, campoId, valore)),
    /** Campi di una lista (struttura, nessun dato personale): usata per scoprire i campi per nome (src/clickup-campi.ts). */
    campiLista: (lista: string): Promise<CampoLista[]> => chiaro(() => ia.campiLista(lista)),
    /** Stati di una lista nell'ordine di ClickUp (colonne della pipeline CRM): struttura, ha già il suo TTL di 3 minuti nello strato. Solo l'errore 502 chiaro. */
    statiLista: (lista: string): Promise<StatoLista[]> => chiaro(() => ia.statiLista(lista)),
    /**
     * Commenti riletti da ClickUp senza passare dalla cache: servono a riconoscere una conversione già fatta prima di crearne un'altra (CRM, #144).
     * Il testo dei commenti non si conserva. Solo l'errore 502 chiaro.
     */
    commentiDiretti: (id: string): Promise<Commento[]> => chiaro(() => ia.commenti(id)),
    /** Nome dello spazio ClickUp di un'attività (src/business-clickup.ts). */
    nomeSpazio: (spazioId: string): Promise<string> => chiaro(() => ia.nomeSpazio(spazioId)),
    /** Spazi del workspace ClickUp (struttura, nessun dato personale): per creare un'attività dal portale (#150, #159). Ha già il suo TTL di 3 minuti nello strato. Solo l'errore 502 chiaro. */
    elencaSpazi: (): Promise<SpazioClickUp[]> => chiaro(() => ia.elencaSpazi()),
    /** Liste di uno spazio (struttura, nessun dato personale): per scegliere la lista dei progetti nelle Impostazioni (#149). Ha già il suo TTL di 3 minuti nello strato. Solo l'errore 502 chiaro. */
    listeSpazio: (spazioId: string): Promise<ListaSpazio[]> => chiaro(() => ia.listeSpazio(spazioId)),
    commenta: (id: string, testo: string, padre?: string | null) => cache.scrivi(tocca(id, null, [kCommenti(id)], padre), () => ia.aggiungiCommento(id, testo)),
    /** Membri del workspace ClickUp (assegnatari dei ticket): non passa dalla cache dei dati, ha già il suo TTL di 3 minuti nello strato. Solo l'errore 502 chiaro. */
    membri: (): Promise<MembroClickUp[]> => chiaro(() => ia.membri()),
    /** Aggiunge e toglie task collegate da un campo relazione (sostituire il pacchetto di un ticket). */
    modificaRelazione: (id: string, lista: string, campoId: string, mod: { aggiungi: string[]; togli: string[] }, padre?: string | null) =>
      cache.scrivi(tocca(id, lista, [], padre), () => ia.modificaRelazione(id, campoId, mod)),
    aggiorna: (id: string, lista: string, mod: ModificaTask, padre?: string | null) => cache.scrivi(tocca(id, lista, [], padre), () => ia.aggiornaTask(id, mod)),
    impostaCampo: (id: string, lista: string, campoId: string, valore: ValoreCampo | ValoreCampo[] | null, padre?: string | null, opzioni?: { time: boolean }) =>
      cache.scrivi(tocca(id, lista, [], padre), () => ia.impostaCampo(id, campoId, valore, opzioni)),
    crea: (lista: string, t: NuovaTask) => cache.scrivi({ esatte: t.parent ? [kTask(t.parent)] : [], prefissi: [kLista(lista)] }, () => ia.creaTask(lista, t)),
    /** Come `crea`, con la task riletta dalla risposta: per sapere che cosa ClickUp ha scritto davvero. */
    creaLetta: (lista: string, t: NuovaTask): Promise<TaskCrm> => cache.scrivi({ esatte: t.parent ? [kTask(t.parent)] : [], prefissi: [kLista(lista)] }, () => ia.creaTaskLetta(lista, t)),
    /**
     * Collega una task a un'altra con un campo relazione (aggiunge, non toglie: ripetere è innocuo). Invalida la task e gli elenchi della sua lista, come ogni
     * scrittura del portale, così un progetto appena lavorato sparisce subito dagli elenchi filtrati.
     */
    collegaRelazione: (id: string, lista: string, campoId: string, targetId: string, padre?: string | null) =>
      cache.scrivi(tocca(id, lista, [], padre), () => ia.collegaProgetto(id, campoId, targetId)),
    archivia: (id: string, lista: string, padre?: string | null) => cache.scrivi(tocca(id, lista, [kCommenti(id)], padre), () => ia.archiviaTask(id)),
  };
}

export type PortaleClickUp = ReturnType<typeof creaPortaleClickUp>;

/**
 * Strato ClickUp del portale con la cache configurata (`cfg.clickup.cache`, #65: solo memoria, TTL 3 minuti di default). Il worker e la riconciliazione
 * NON lo usano: parlano con l'API in corsia background, senza cache. `log` riceve solo conteggi e tempi.
 */
export function creaStratoPortale(api: ClickUpApi, cfg: Required<Pick<OpzioniCache, 'ttlMs' | 'maxVecchioMs' | 'maxElementi' | 'ricaricaCompletaMs'>>, log?: OpzioniCache['log']): { portale: PortaleClickUp; cache: CacheClickUp } {
  const cache = new CacheClickUp({ ttlMs: cfg.ttlMs, maxVecchioMs: cfg.maxVecchioMs, maxElementi: cfg.maxElementi, ricaricaCompletaMs: cfg.ricaricaCompletaMs, log });
  return { portale: creaPortaleClickUp(api, cache), cache };
}

// Flusso fattura (#111.1, #111.2, #113, #117): "Segna pagata" e "Segna inviata SDI" su una proforma già approvata, dal portale e dallo scanner delle task con
// la casella fattura vera (src/fatture-scanner.ts). Proforma e fattura sono la stessa task di "proforme e fatture" (#31, #83): il servizio non crea task, la trasforma.
//
// Segna pagata: la task passa da "pf inviata" a "pagata" con la data di incasso (e la casella "pagata", se la lista la ha). Nel DB la fattura non esiste ancora, quindi
// lo stato pagata (A-F1, #54.6) si registra quando nasce la fattura (Segna inviata SDI), leggendo la data di incasso dalla task: la data di incasso in ClickUp è l'unica
// fonte, nessun dato nuovo nel DB. Solo il registro delle attività (senza dati personali) tiene traccia del clic.
//
// Segna inviata SDI, passi nell'ordine (ogni passo si può ripetere dopo un crash o con ClickUp giù, sempre con lo stesso numero):
//   1 controlli e letture (task riletta senza cache, campi trovati per nome, importo = quello della proforma, numero già scritto a mano, data in ordine,
//     contatore contro i numeri di ClickUp #117): se qualcosa non va NON si consuma nessun numero (#4);
//   2 DB in una transazione: lock sull'ordine delle date, riserva del numero (ref `dashboard|conv:<id proforma>|fattura`, la stessa della conversione del portale,
//     così proforma e fattura restano legate senza riferimenti nel DB: #74, #83), controllo della data contro le fatture vicine (#113, se fallisce il numero torna
//     indietro con la transazione), incasso se la task ha la data di incasso, registro;
//   3 ClickUp: t-fattura, d-fattura, casella fattura, chiave (aggiunta in fondo), stato "completato", nr-fattura per ultimo;
//   4 DB: stato 'creato' (task della proforma) e poi 'inviato_sdi'.
// Un solo lavoro alla volta su ogni documento (src/lock-documento.ts): portale, scanner e worker (ripiego) si escludono sul ref della fattura.
//
// Nel DB, nei log, negli avvisi e nel registro: solo numeri, id di task e codici, mai nomi, email o importi (#59, #74, #97). Il cliente non si legge mai da ClickUp.
import type pg from 'pg';
import { scriviAudit } from './audit.js';
import { mezzanotteRoma } from './api-crm.js';
import { controllaBusta, type Busta } from './busta.js';
import { businessAttivo } from './business.js';
import { norm } from './business-clickup.js';
import { ErroreClickUp, chiaveDocumento, chiaviIn, contieneChiave, type CampoLista, type ClickUpApi, type StatoLista, type TaskCrm, type TaskDettaglio, type ValoreCampo } from './clickup.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import type { CampiClickUp, Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { inTransazione, type Interrogabile } from './db.js';
import { cambiaStato, perRef, refConversione, type Documento } from './documenti.js';
import { riservaBusta, type ContestoEmissione } from './emissione.js';
import { conLockDocumento } from './lock-documento.js';
import type { Notificatore } from './notifiche.js';
import { giornoValido, oggiRoma, registraPagamento, traduciErrorePagamenti } from './pagamenti.js';
import { STATO_PF_INVIATA, numeroDocumento, type Richiedente } from './proforma-approvazione.js';
import { vero } from './proforme-da-approvare.js';
import { T_DATA, T_FLAG, T_IMPORTO, T_NUMERO, campiNumerazioneAssenti, campoTipoDoc, numeroScritto, trova, type Tipi, type Trovato } from './clickup-campi.js';
import { fatturaDiProforma } from './sql.js';

/** Stati della task in ClickUp (#111.1): li imposta il servizio (o, da ClickUp, l'automazione al clic). Il confronto ignora maiuscole e punteggiatura. */
export const STATO_PAGATA = 'pagata';
/** I due nomi con cui la lista può chiamare lo stato dell'incasso (#199): si legge l'uno o l'altro e si scrive quello che la lista ha. */
export const STATI_PAGATA = [STATO_PAGATA, 'pagato'] as const;
export const STATO_COMPLETATO = 'completato';
/** Nomi dello stato "fattura fatta": "completato" e "complete" (lo stato chiuso della lista). Valgono entrambi, in lettura e in scrittura. */
export const STATI_COMPLETATO = [STATO_COMPLETATO, 'complete'] as const;

// ---------------------------------------------------------------- operazioni su ClickUp (portale o corsia background)

/** Ciò che serve di ClickUp: il portale le dà con lo strato interattivo (errore 502 chiaro), lo scanner con l'API in background. Nessuna lettura passa dalla cache. */
export interface OpClickUp {
  task(id: string): Promise<TaskDettaglio>;
  campiLista(lista: string): Promise<CampoLista[]>;
  impostaCampo(taskId: string, lista: string, campoId: string, valore: ValoreCampo): Promise<void>;
  impostaStato(taskId: string, lista: string, stato: string): Promise<void>;
  statiLista(lista: string): Promise<StatoLista[]>;
  /** Tutte le task della lista dei documenti con i campi (anche chiuse e archiviate), per il controllo del contatore e delle date (#117, #113). */
  taskLista(lista: string): Promise<TaskCrm[]>;
}

export const opDaPortale = (p: PortaleClickUp): OpClickUp => ({
  task: (id) => p.taskDiretta(id),
  campiLista: (l) => p.campiLista(l),
  impostaCampo: (id, lista, campo, valore) => p.impostaCampo(id, lista, campo, valore),
  impostaStato: (id, lista, stato) => p.aggiorna(id, lista, { stato }),
  statiLista: (l) => p.statiLista(l),
  taskLista: (l) => p.taskDocumenti(l),
});

export const opDaApi = (api: ClickUpApi): OpClickUp => ({
  task: (id) => api.leggiTask(id),
  campiLista: (l) => api.campiLista(l),
  impostaCampo: (id, _lista, campo, valore) => api.impostaCampo(id, campo, valore),
  impostaStato: (id, _lista, stato) => api.aggiornaTask(id, { stato }),
  statiLista: (l) => api.statiLista(l),
  taskLista: (l) => api.elencaTaskCrm(l),
});

export interface DepsFattura {
  ops: OpClickUp;
  pool: pg.Pool;
  cfg: { clickup?: NonNullable<Config['clickup']> };
  notif: Pick<Notificatore, 'anomalia'>;
  /** Solo la chiave dell'impronta: il flusso non mette dati in transito. */
  contesto: ContestoEmissione;
  /** Solo codici e id: mai valori. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void };
  /** Per le prove. */
  ora?: () => Date;
}

/** Chi chiede: l'ambito delle attività visibili e, per il registro, il sub (mai nome o email, #76). */
export type ChiFattura = Richiedente;

const ko = (stato: 400 | 404 | 409 | 422 | 502 | 503, codice: string, messaggio: string, extra: Record<string, unknown> = {}) => new ErroreCrm(stato, messaggio, { codice, ...extra });
const oggiDi = (deps: DepsFattura): string => oggiRoma(deps.ora?.() ?? new Date());
const itData = (g: string): string => g.split('-').reverse().join('/');
const cent = (n: number): number => Math.round(n * 100);

// ---------------------------------------------------------------- campi per nome

export { T_DATA, T_FLAG, T_IMPORTO, T_NUMERO, campoTipoDoc, trova, type Tipi, type Trovato } from './clickup-campi.js';

export interface CampiFattura {
  flag: Trovato;
  numero: Trovato;
  totale: Trovato;
  data: Trovato;
  totaleProforma: Trovato;
  pagata: Trovato;
  dataIncasso: Trovato;
}

export function scopriCampiFattura(campi: CampoLista[], c: CampiClickUp): CampiFattura {
  return {
    flag: trova(campi, ['fattura'], T_FLAG, c.flag.fattura),
    numero: trova(campi, ['nr-fattura'], T_NUMERO, c.numero.fattura),
    totale: trova(campi, ['t-fattura'], T_IMPORTO, c.totale.fattura),
    data: trova(campi, ['d-fattura'], T_DATA, c.dataFattura),
    totaleProforma: trova(campi, ['t-proforma'], T_IMPORTO, c.totale.proforma),
    pagata: trova(campi, ['pagata'], T_FLAG, c.pagata),
    dataIncasso: trova(campi, ['d-incasso'], T_DATA, c.dataIncasso),
  };
}

/** Nomi dei campi che servono e non sono utilizzabili (mancanti, doppi o di tipo diverso): solo nomi, mai valori. */
function inutilizzabili(c: CampiFattura, chi: (keyof CampiFattura)[]): string[] {
  const nome: Record<keyof CampiFattura, string> = { flag: 'fattura', numero: 'nr-fattura', totale: 't-fattura', data: 'd-fattura', totaleProforma: 't-proforma', pagata: 'pagata', dataIncasso: 'd-incasso' };
  return chi.filter((k) => !c[k].id).map((k) => nome[k]);
}

// ---------------------------------------------------------------- valori della task

export const testoCampo = (t: TaskDettaglio, id?: string): string => {
  const v = id ? t.campi[id] : null;
  return (Array.isArray(v) ? v.join(' ') : (v ?? '')).trim();
};
/** Numero di un campo: undefined se vuoto, NaN se non è un numero. */
const numeroCampo = (t: TaskDettaglio, id?: string): number | undefined => {
  const s = testoCampo(t, id);
  if (s === '') return undefined;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : Number.NaN;
};
/** Giorno (AAAA-MM-GG, Roma) di un campo data di ClickUp (millisecondi): undefined se vuoto o non valido. */
const giornoCampo = (t: TaskDettaglio, id?: string): string | undefined => {
  const s = testoCampo(t, id);
  if (s === '') return undefined;
  const ms = Number(s);
  return Number.isFinite(ms) && ms > 0 ? oggiRoma(new Date(ms)) : undefined;
};
const statoTask = (t: TaskDettaglio): string => norm(t.stato.nome);

// ---------------------------------------------------------------- errori

/**
 * Guasti di ClickUp o del DB dopo che il numero è riservato: il documento resta 'riservato' con il suo numero e il clic successivo (o lo scanner) riprende da lì.
 * ClickUp non risponde = 502; ClickUp rifiuta un valore = 422 (stato inesistente nella lista, campo di tipo diverso); i blocchi già fatti (ErroreCrm) salgono com'erano.
 */
function dopoRiserva(deps: DepsFattura, e: unknown, numero: string, taskId: string): unknown {
  const extra = { numero, numero_riservato: true };
  if (e instanceof ErroreCrm) return e;
  if (e instanceof ErroreClickUp && e.status === 400) {
    deps.log.warn({ evento: 'fattura_clickup_rifiuta', status: 400 }, 'fattura: ClickUp ha rifiutato un valore');
    return ko(422, 'clickup_ha_rifiutato', `ClickUp ha rifiutato un valore sulla task (lo stato "${STATI_COMPLETATO.join('" o "')}" o un campo della lista). Il numero ${numero} è riservato: controlla la lista "proforme e fatture" e riprova, riprende dallo stesso numero.`, extra);
  }
  if (e instanceof ErroreClickUpNonDisponibile || e instanceof ErroreClickUp) {
    deps.log.warn({ evento: 'fattura_clickup_non_disponibile', task: taskId }, 'fattura: ClickUp non disponibile dopo la riserva');
    return ko(502, 'clickup_non_disponibile', `ClickUp non risponde. Il numero ${numero} è riservato: riprova tra poco, riprende dallo stesso numero senza consumarne altri.`, extra);
  }
  return e;
}

/** Errore pg 42883 (funzione inesistente) di `riserva_numero` a 6 parametri: la migrazione 007 non è applicata. */
const eMigrazione007Mancante = (e: unknown): boolean => {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  return code === '42883' && typeof message === 'string' && /riserva_numero/.test(message);
};

// ---------------------------------------------------------------- letture comuni

/**
 * La task è quella della fattura: porta la sua Chiave documento oppure, per le fatture prese da ClickUp senza chiave di fattura, lo stesso numero in nr-fattura
 * e lo stesso anno (d-fattura, poi Anno, poi d-documento).
 */
export function taskDellaFattura(task: Pick<TaskCrm, 'campi'>, campiLista: CampoLista[], cu: NonNullable<Config['clickup']>, f: Pick<Documento, 'fonte' | 'anno' | 'numero'>): boolean {
  const testo = (id?: string): string => testoCampo(task as TaskDettaglio, id);
  const chiave = testo(cu.campi.chiave);
  if (contieneChiave(chiave, chiaveDocumento('fattura', f.anno, f.numero))) return true;
  if (f.fonte !== 'storico' || chiaviIn(chiave).some((k) => k.tipo === 'fattura')) return false;
  const c = scopriCampiFattura(campiLista, cu.campi);
  const nr = testo(c.numero.id);
  return numeroScritto(nr) && Number(nr) === f.numero && annoTask(task, campiLista, cu, c.data.id) === f.anno;
}

/** L'anno di un documento in una task: dalla data indicata, poi dal campo Anno, poi da d-documento. */
export function annoTask(task: Pick<TaskCrm, 'campi'>, campiLista: CampoLista[], cu: NonNullable<Config['clickup']>, idData?: string): number | undefined {
  const testo = (id?: string): string => testoCampo(task as TaskDettaglio, id);
  const daData = (id?: string): number | undefined => (Number(testo(id)) > 0 ? Number(oggiRoma(new Date(Number(testo(id)))).slice(0, 4)) : undefined);
  const anno = testo(trova(campiLista, ['Anno'], ['number', 'currency', 'short_text', 'text'], cu.campi.anno).id);
  return daData(idData) ?? (/^\d{4}$/.test(anno) ? Number(anno) : daData(trova(campiLista, ['d-documento'], T_DATA, cu.campi.dataDocumento).id));
}

/** Proforma visibile a chi chiede (altrimenti 404: non si rivela che esiste), approvata e con la sua task. */
async function caricaProforma(deps: DepsFattura, chi: ChiFattura, ref: string): Promise<Documento> {
  const p = await perRef(deps.pool, ref);
  if (!p || (chi.ambito.business !== null && (p.business === null || !chi.ambito.business.includes(p.business)))) throw ko(404, 'documento_non_trovato', 'documento non trovato');
  if (p.tipo !== 'proforma') throw ko(400, 'non_proforma', 'Questo passo vale solo per una proforma.');
  if (p.stato === 'annullato') throw ko(409, 'proforma_annullata', 'La proforma è annullata: non si può segnare né pagata né inviata allo SDI.');
  if (p.stato !== 'creato') throw ko(409, 'proforma_non_approvata', 'La proforma non è ancora stata approvata: prima si approva e si crea il documento in ClickUp.');
  if (!p.clickup_task_id) throw ko(409, 'task_mancante', 'La proforma non ha ancora la task in "proforme e fatture".');
  if (!p.business) throw ko(409, 'business_mancante', 'La proforma non ha un’attività: non si può procedere.');
  return p;
}

/** Fattura già nata da questa proforma (conversione dal portale o stessa task), se c'è. */
async function fatturaDellaProforma(db: Interrogabile, p: Documento): Promise<Documento | undefined> {
  const r = await db.query<Documento>(`SELECT f.* FROM documenti f, (SELECT $1::bigint AS id, $2::text AS clickup_task_id) p WHERE ${fatturaDiProforma('p', 'f')} ORDER BY f.id LIMIT 1`, [p.id, p.clickup_task_id]);
  return r.rows[0];
}

/** Task del documento adesso (mai dalla cache) e campi trovati per nome: se la task non è quella della proforma, non si procede. */
async function leggiContesto(deps: DepsFattura, p: Documento): Promise<{ cu: NonNullable<Config['clickup']>; task: TaskDettaglio; lista: string; campiLista: CampoLista[] }> {
  const cu = deps.cfg.clickup;
  if (!cu) throw ko(409, 'flusso_non_attivo', 'ClickUp non è configurato: il flusso fattura non può funzionare.');
  let task: TaskDettaglio;
  try {
    task = await deps.ops.task(p.clickup_task_id!);
  } catch (e) {
    if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && e.status !== 429) throw ko(409, 'task_non_trovata', 'La task della proforma non si trova più in ClickUp: controlla la lista "proforme e fatture".');
    throw e;
  }
  const lista = cu.listId.fattura;
  if (task.archiviata || (task.lista !== lista && task.lista !== cu.listId.proforma)) throw ko(409, 'task_non_valida', 'La task della proforma è archiviata o non è nella lista "proforme e fatture".');
  const campiLista = await deps.ops.campiLista(lista);
  // Una proforma presa da ClickUp può non avere la Chiave documento: vale il numero scritto nella task.
  const numeroNellaTask = p.fonte === 'storico' ? Number(testoCampo(task, trova(campiLista, ['nr-proforma'], T_NUMERO, cu.campi.numero.proforma).id)) === p.numero : false;
  if (!numeroNellaTask && !contieneChiave(testoCampo(task, cu.campi.chiave), chiaveDocumento('proforma', p.anno, p.numero))) throw ko(409, 'task_non_corrisponde', `La task non porta la chiave della proforma ${numeroDocumento(p)}: non si procede.`);
  return { cu, task, lista, campiLista };
}

/** Importo della proforma = importo del DB. Un t-proforma o un t-fattura diversi bloccano (#111.2): un importo diverso non si gestisce. */
function controllaImporti(p: Documento, task: TaskDettaglio, c: CampiFattura): void {
  const totale = Number(p.totale);
  for (const [id, quale] of [[c.totaleProforma.id, 't-proforma'], [c.totale.id, 't-fattura']] as const) {
    const n = numeroCampo(task, id);
    if (n !== undefined && (Number.isNaN(n) || cent(n) !== cent(totale)))
      throw ko(409, 'importo_diverso', `Il campo ${quale} della task non coincide con l’importo della proforma ${numeroDocumento(p)}: proforma e fattura hanno sempre lo stesso importo, un importo diverso non si gestisce. Nessun numero consumato.`);
  }
}

function controllaGiorno(giorno: string, oggi: string, anno?: number): void {
  if (!giornoValido(giorno)) throw ko(400, 'data_non_valida', 'La data non è valida: scegli un giorno del calendario.');
  if (giorno > oggi) throw ko(400, 'data_futura', 'La data non può essere futura.');
  const atteso = anno ?? Number(oggi.slice(0, 4));
  if (Number(giorno.slice(0, 4)) !== atteso) throw ko(400, 'data_altro_anno', `La data deve essere dell’anno ${atteso}, lo stesso del numero della fattura.`);
}

// ---------------------------------------------------------------- Segna pagata

export interface EsitoPagata {
  /** "NN/anno" della proforma. */
  numero: string;
  /** AAAA-MM-GG. */
  data: string;
  /** Vero se la task era già pagata con questa data: nessuna scrittura. */
  gia_completa: boolean;
}

/**
 * Segna pagata una proforma inviata (#111.1): la task passa da "pf inviata" a "pagata", con la data di incasso (default oggi, mai futura). Si può ripetere:
 * se la task è già pagata si aggiorna solo la data, se cambia. Una proforma già fatturata non si segna pagata da qui: la fattura ha il suo pagamento (A-F1).
 * Nessun numero e nessuna riga nel DB: l'incasso entra nel DB quando nasce la fattura (Segna inviata SDI).
 */
export async function segnaPagata(deps: DepsFattura, proformaRef: string, chi: ChiFattura, o: { data?: string } = {}): Promise<EsitoPagata> {
  const p0 = await caricaProforma(deps, chi, proformaRef);
  return conLockDocumento(deps.pool, refConversione(p0.id), async () => {
    const p = await caricaProforma(deps, chi, proformaRef);
    if (await fatturaDellaProforma(deps.pool, p)) throw ko(409, 'gia_fatturata', 'Per questa proforma esiste già la fattura: il pagamento si registra sulla fattura.');
    const { cu, task, lista, campiLista } = await leggiContesto(deps, p);
    const c = scopriCampiFattura(campiLista, cu.campi);
    const mancanti = inutilizzabili(c, ['dataIncasso']);
    if (mancanti.length) throw ko(422, 'campi_fattura_mancanti', `Nella lista "proforme e fatture" manca il campo ${mancanti.join(', ')} (o è doppio o di tipo diverso): controlla i campi in ClickUp.`, { mancanti });
    const stato = statoTask(task);
    const giaPagata = STATI_PAGATA.some((n) => norm(n) === stato);
    if (stato !== norm(STATO_PF_INVIATA) && !giaPagata)
      throw ko(409, 'stato_non_ammesso', `La task è nello stato "${task.stato.nome}": si segna pagata solo una proforma "${STATO_PF_INVIATA}".`);
    const oggi = oggiDi(deps);
    const giorno = o.data ?? oggi;
    controllaGiorno(giorno, oggi);
    const prima = giornoCampo(task, c.dataIncasso.id);
    const incassoGiaScritto = giaPagata && prima === giorno && (!c.pagata.id || vero(testoCampo(task, c.pagata.id)));
    const numero = numeroDocumento(p);
    if (!incassoGiaScritto) {
      try {
        // Il nome che la lista ha davvero; se non ne ha nessuno, ClickUp rifiuta lo stato come sempre.
        let nomePagata: string | undefined;
        if (!giaPagata) {
          const stati = await deps.ops.statiLista(lista);
          nomePagata = STATI_PAGATA.map((n) => stati.find((s) => norm(s.nome) === norm(n))?.nome).find((n) => n !== undefined) ?? STATO_PAGATA;
        }
        if (prima !== giorno) await deps.ops.impostaCampo(task.id, lista, c.dataIncasso.id!, mezzanotteRoma(giorno).getTime());
        if (c.pagata.id && !vero(testoCampo(task, c.pagata.id))) await deps.ops.impostaCampo(task.id, lista, c.pagata.id, true);
        if (nomePagata !== undefined) await deps.ops.impostaStato(task.id, lista, nomePagata);
      } catch (e) {
        throw clickUpFallito(deps, e, task.id);
      }
      try {
        await scriviAudit(deps.pool, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'proforma.pagata', oggetto: p.ref, business: p.business, dettagli: { numero: p.numero, anno: p.anno, tipo: 'proforma', data: giorno } });
      } catch (e) {
        // Come per il rifiuto delle proforme: la task è già aggiornata e non si rimette; l'errore va nel log senza dati.
        deps.log.error({ evento: 'fattura_audit_non_scritto', azione: 'proforma.pagata', pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
      }
    }
    return { numero, data: giorno, gia_completa: incassoGiaScritto };
  });
}

/** Guasto di ClickUp prima di riservare un numero (Segna pagata): nessun numero in gioco. */
function clickUpFallito(deps: DepsFattura, e: unknown, taskId: string): unknown {
  if (e instanceof ErroreCrm) return e;
  if (e instanceof ErroreClickUp && e.status === 400) {
    deps.log.warn({ evento: 'fattura_clickup_rifiuta', status: 400 }, 'fattura: ClickUp ha rifiutato un valore');
    return ko(422, 'clickup_ha_rifiutato', `ClickUp ha rifiutato un valore sulla task (lo stato "${STATO_PAGATA}" o un campo della lista): controlla la lista "proforme e fatture".`);
  }
  if (e instanceof ErroreClickUpNonDisponibile || e instanceof ErroreClickUp) {
    deps.log.warn({ evento: 'fattura_clickup_non_disponibile', task: taskId }, 'fattura: ClickUp non disponibile');
    return ko(502, 'clickup_non_disponibile', 'ClickUp non risponde: riprova tra poco.');
  }
  return e;
}

// ---------------------------------------------------------------- Segna inviata SDI

export interface EsitoSdi {
  /** "NN/anno" della fattura. */
  numero: string;
  anno: number;
  /** Ref della fattura nel DB. */
  ref: string;
  /** Id della task (la stessa della proforma). */
  task_id: string;
  /** AAAA-MM-GG: la data della fattura scritta in ClickUp. */
  data: string;
  /** Vero se il documento c'era già (clic ripetuto, ripresa dopo un guasto o dopo il worker): nessun numero nuovo. */
  ripresa: boolean;
  /** Vero se non c'era più niente da fare. */
  gia_completa: boolean;
  /** Vero se la fattura è risultata pagata nel DB (data di incasso letta dalla task). */
  pagata: boolean;
}

/** Una fattura che esiste in ClickUp: anno, numero e, se la task ha d-fattura, il giorno (AAAA-MM-GG, Roma). */
export interface FatturaInClickUp {
  anno: number;
  numero: number;
  data?: string;
}

/**
 * Le fatture già presenti nelle task della lista (#117, #113), lette una volta sola per richiesta o per giro dello scanner. Non basta la chiave: una task può avere
 * la chiave della proforma e un nr-fattura scritto a mano (la fattura nasce sulla stessa task, #31), quindi si legge anche nr-fattura. L'anno di quel numero è
 * quello di d-fattura, altrimenti del campo Anno, altrimenti di d-documento; senza nessuno dei tre l'anno non si sa e il numero non si può contare. Nessun nome né importo.
 */
export function fattureInClickUp(task: TaskCrm[], cu: NonNullable<Config['clickup']>, campiLista: CampoLista[], c: CampiFattura): FatturaInClickUp[] {
  const idAnno = trova(campiLista, ['Anno'], ['number', 'currency', 'short_text', 'text'], cu.campi.anno).id;
  const idDocumento = trova(campiLista, ['d-documento'], T_DATA, cu.campi.dataDocumento).id;
  const trovate = new Map<string, FatturaInClickUp>();
  const aggiungi = (anno: number, numero: number, data?: string) => {
    const k = `${anno}|${numero}`;
    const prima = trovate.get(k);
    if (!prima) trovate.set(k, { anno, numero, ...(data ? { data } : {}) });
    else if (!prima.data && data) prima.data = data;
  };
  for (const t of task) {
    const testo = (id?: string): string => {
      const v = id ? t.campi[id] : null;
      return (Array.isArray(v) ? v.join(' ') : (v ?? '')).trim();
    };
    const giorno = (id?: string): string | undefined => {
      const ms = Number(testo(id));
      return Number.isFinite(ms) && ms > 0 ? oggiRoma(new Date(ms)) : undefined;
    };
    const dataFattura = giorno(c.data.id);
    for (const k of chiaviIn(testo(cu.campi.chiave))) if (k.tipo === 'fattura') aggiungi(k.anno, k.numero, dataFattura);
    const numero = Number(testo(c.numero.id).replace(',', '.'));
    if (Number.isInteger(numero) && numero > 0) {
      const annoCampo = Number(testo(idAnno));
      const anno = dataFattura ? Number(dataFattura.slice(0, 4)) : Number.isInteger(annoCampo) && annoCampo >= 2000 ? annoCampo : Number(giorno(idDocumento)?.slice(0, 4));
      if (Number.isInteger(anno) && anno >= 2000) aggiungi(anno, numero, dataFattura);
    }
  }
  return [...trovate.values()];
}

/** Lettura di ClickUp prima di riservare il numero: un guasto è un 502 chiaro e nessun numero è in gioco. */
async function leggiListaDocumenti(deps: DepsFattura, lista: string, cu: NonNullable<Config['clickup']>, campiLista: CampoLista[], c: CampiFattura, taskId: string, giaLetta?: TaskCrm[]): Promise<FatturaInClickUp[]> {
  try {
    return fattureInClickUp(giaLetta ?? (await deps.ops.taskLista(lista)), cu, campiLista, c);
  } catch (e) {
    if (e instanceof ErroreCrm) throw e;
    if (e instanceof ErroreClickUpNonDisponibile || e instanceof ErroreClickUp) {
      deps.log.warn({ evento: 'fattura_clickup_non_disponibile', task: taskId }, 'fattura: lettura della lista non riuscita');
      throw ko(502, 'clickup_non_disponibile', 'ClickUp non risponde: riprova tra poco. Nessun numero consumato.');
    }
    throw e;
  }
}

/** Il contatore del DB contro i numeri di fattura dell'anno già presenti in ClickUp (#117): se ClickUp ha un numero più alto si ferma e si avvisa. */
export async function controllaContatore(deps: Pick<DepsFattura, 'pool' | 'notif'>, anno: number, inClickUp: FatturaInClickUp[]): Promise<void> {
  const r = await deps.pool.query<{ ultimo: number }>(`SELECT ultimo FROM contatori WHERE anno = $1 AND tipo = 'fattura'`, [anno]);
  const ultimo = r.rows[0]?.ultimo ?? 0;
  let massimo = 0;
  for (const n of inClickUp) if (n.anno === anno) massimo = Math.max(massimo, n.numero);
  if (massimo <= ultimo) return;
  // Stesso avviso e stessa soluzione del controllo all'avvio (src/blocco.ts): il comando di riallineamento esce già compilato.
  deps.notif.anomalia('contatore', { dettaglio: `contatore ${anno}|fattura = ${ultimo} < massimo trovato ${massimo}` });
  throw ko(409, 'contatore_indietro', `In ClickUp c’è già una fattura ${anno} con un numero più alto (${massimo}) di quello del contatore (${ultimo}): il servizio non assegna numeri finché il contatore non è riallineato (avviso nel centro avvisi). Nessun numero consumato.`, { massimo, contatore: ultimo, anno });
}

/**
 * Numero e data nello stesso ordine (#5, #113): la data non può precedere quella della fattura con il numero prima né seguire quella della fattura con il numero dopo.
 * La data di una fattura è quella scelta e scritta nel dettaglio dello storico (`data_fattura`), altrimenti il giorno di `data_riserva` (fatture più vecchie, Stripe,
 * GoCardless): nel DB può essere diversa da d-fattura e conta quella di ClickUp, che sovrascrive quando la task ha d-fattura. Le fatture presenti solo in ClickUp
 * contano con il loro d-fattura (se c'è). Il vicino è la fattura con il numero più vicino che ha una data.
 */
export async function controllaOrdineData(db: Interrogabile, f: Pick<Documento, 'anno' | 'numero'>, giorno: string, inClickUp: FatturaInClickUp[], coda = 'Nessun numero consumato.'): Promise<void> {
  const r = await db.query<{ numero: number; g: string }>(
    `SELECT d.numero, COALESCE((SELECT s.dettaglio->>'data_fattura' FROM storico s WHERE s.documento_id = d.id AND s.dettaglio ? 'data_fattura' ORDER BY s.id DESC LIMIT 1),
                               to_char(d.data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD')) AS g
       FROM documenti d WHERE d.tipo = 'fattura' AND d.anno = $1 AND d.numero <> $2 AND d.stato <> 'annullato'`,
    [f.anno, f.numero],
  );
  const date = new Map<number, string>(r.rows.map((x) => [x.numero, x.g]));
  for (const x of inClickUp) if (x.anno === f.anno && x.numero !== f.numero && x.data) date.set(x.numero, x.data);
  const numeri = [...date.keys()];
  const nPrec = Math.max(...numeri.filter((n) => n < f.numero), -1);
  const nSucc = Math.min(...numeri.filter((n) => n > f.numero), Infinity);
  const prec = nPrec >= 0 ? { numero: nPrec, g: date.get(nPrec)! } : undefined;
  const succ = Number.isFinite(nSucc) ? { numero: nSucc, g: date.get(nSucc)! } : undefined;
  if (prec && giorno < prec.g)
    throw ko(409, 'data_fuori_ordine', `La data ${itData(giorno)} è precedente a quella della fattura ${prec.numero}/${f.anno} (${itData(prec.g)}): numero e data devono andare nello stesso ordine. Scegli una data dal ${itData(prec.g)} in poi. ${coda}`, { data_minima: prec.g });
  if (succ && giorno > succ.g)
    throw ko(409, 'data_fuori_ordine', `La data ${itData(giorno)} è successiva a quella della fattura ${succ.numero}/${f.anno} (${itData(succ.g)}): numero e data devono andare nello stesso ordine. Scegli una data fino al ${itData(succ.g)}.`, { data_massima: succ.g });
}

/** La data della fattura scelta al momento della riserva (ultima riga dello storico che la porta), se c'è. */
async function dataSalvata(db: Interrogabile, documentoId: string | number): Promise<string | undefined> {
  const r = await db.query<{ g: string }>(`SELECT dettaglio->>'data_fattura' AS g FROM storico WHERE documento_id = $1 AND dettaglio ? 'data_fattura' ORDER BY id DESC LIMIT 1`, [documentoId]);
  return r.rows[0]?.g;
}

/**
 * Segna inviata allo SDI la fattura di una proforma già approvata (#111.1): assegna il numero (contatore del DB, #1, #117), scrive in ClickUp casella fattura,
 * nr-fattura, t-fattura (= importo della proforma), d-fattura e stato "completato" sulla stessa task, e porta la fattura nel DB a 'inviato_sdi'.
 * `data` (AAAA-MM-GG, default: la data già nella task, altrimenti oggi) non può essere futura e deve stare in ordine con le fatture vicine (#113).
 * Si può ripetere: con lo stesso numero, senza scritture inutili.
 */
export async function segnaInviataSdi(deps: DepsFattura, proformaRef: string, chi: ChiFattura, o: { data?: string; origine?: 'portale' | 'scanner'; lista?: TaskCrm[] } = {}): Promise<EsitoSdi> {
  const p0 = await caricaProforma(deps, chi, proformaRef);
  const refF = refConversione(p0.id);
  return conLockDocumento(deps.pool, refF, async () => {
    const p = await caricaProforma(deps, chi, proformaRef); // riletta sotto il lock
    const altra = await fatturaDellaProforma(deps.pool, p);
    if (altra && altra.ref !== refF) throw ko(409, 'gia_fatturata', `Per questa proforma esiste già la fattura ${numeroDocumento(altra)}, nata da un altro percorso: non si assegna un secondo numero.`);
    if (!(await businessAttivo(deps.pool, p.business!))) throw ko(400, 'business_non_valido', 'attività sconosciuta o archiviata');

    const { cu, task, lista, campiLista } = await leggiContesto(deps, p);
    const c = scopriCampiFattura(campiLista, cu.campi);
    // Anche Anno e Chiave documento devono esserci: senza, i numeri già usati non si vedono (#192).
    const mancanti = [...new Set([...campiNumerazioneAssenti(campiLista, cu.campi, ['fattura']), ...inutilizzabili(c, ['flag', 'numero', 'totale', 'data'])])];
    if (mancanti.length) throw ko(422, 'campi_fattura_mancanti', `Nella lista "proforme e fatture" mancano i campi ${mancanti.join(', ')} (o sono doppi o di tipo diverso): controlla i campi in ClickUp. Nessun numero consumato.`, { mancanti });
    controllaImporti(p, task, c);
    // Una proforma presa da ClickUp riceve il primo numero dal portale solo da "pf inviata" o "pagata" ("complete" può voler dire fattura già fatta fuori dal
    // servizio); dallo scanner solo dopo il clic in ClickUp: casella fattura vera, stato "complete", d-fattura compilata e nr-fattura vuoto (#111.1, #205).
    if (p.fonte === 'storico' && !altra) {
      const ammessi: readonly string[] = o.origine === 'scanner' ? STATI_COMPLETATO : [STATO_PF_INVIATA, ...STATI_PAGATA];
      if (!ammessi.some((n) => norm(n) === statoTask(task)))
        throw ko(409, 'stato_non_ammesso', `La task è nello stato "${task.stato.nome}": si segna inviata SDI solo una proforma "${ammessi.join('" o "')}". Nessun numero consumato.`);
      if (o.origine === 'scanner') {
        const nr = testoCampo(task, c.numero.id);
        if (!vero(testoCampo(task, c.flag.id)) || giornoCampo(task, c.data.id) === undefined || (nr !== '' && nr !== '0'))
          throw ko(409, 'task_non_pronta', 'La task non ha casella fattura vera, d-fattura compilata e nr-fattura vuoto. Nessun numero consumato.');
      }
    }
    // tipo-doc = "fattura" sulla task (#132): se il campo manca o non ha la voce non si blocca, si avvisa soltanto (il numero conta più del campo).
    const tipoDoc = campoTipoDoc(campiLista, 'fattura');
    if (!tipoDoc) deps.notif.anomalia('documento_tipo_doc_non_scritto', { task: task.id, documento: 'fattura', azione: 'aggiungere alla lista "proforme e fatture" il campo tipo-doc con le voci proforma, fattura e nota-credito' });

    const esistente = altra; // la fattura di questa proforma, se è già nata
    const nrNellaTask = testoCampo(task, c.numero.id);
    if (!esistente && numeroScritto(nrNellaTask)) throw ko(409, 'numero_gia_nella_task', 'La task ha già un numero di fattura (nr-fattura) scritto senza passare dal servizio: non si assegna un secondo numero. Se è giusto, la fattura è già fatta; altrimenti svuota il campo e riprova.');
    if (esistente && numeroScritto(nrNellaTask) && Number(nrNellaTask) !== esistente.numero) throw ko(409, 'numero_diverso_nella_task', `La task ha un numero di fattura diverso da quello assegnato (${numeroDocumento(esistente)}): sistema il campo nr-fattura in ClickUp.`);

    const oggi = oggiDi(deps);
    const dataNellaTask = giornoCampo(task, c.data.id);
    // Una fattura già inviata allo SDI non cambia data da qui: vale quella della task. Altrimenti: la data scelta, quella già nella task, quella scelta alla riserva, oggi.
    const chiusa = esistente !== undefined && (esistente.stato === 'inviato_sdi' || esistente.stato === 'consegnato');
    const salvata = esistente ? await dataSalvata(deps.pool, esistente.id) : undefined;
    const giorno = (chiusa ? undefined : o.data) ?? dataNellaTask ?? salvata ?? oggi;
    controllaGiorno(giorno, oggi, esistente?.anno);
    const incasso = giornoCampo(task, c.dataIncasso.id);
    if (incasso !== undefined && incasso > oggi) throw ko(409, 'data_incasso_non_valida', 'La data di incasso nella task è futura: correggila in ClickUp.');
    if (incasso === undefined && c.pagata.id && vero(testoCampo(task, c.pagata.id)))
      deps.notif.anomalia('fattura_pagata_senza_data_incasso', { task: task.id, attivita: p.business, azione: 'la task è segnata pagata ma d-incasso è vuota: la fattura nel DB non risulta pagata; compilare d-incasso in ClickUp' });

    // Le fatture già in ClickUp (#117, #113): una sola lettura della lista per richiesta (o per giro dello scanner), usata per il contatore e per l'ordine delle date.
    const inClickUp = chiusa ? [] : await leggiListaDocumenti(deps, lista, cu, campiLista, c, task.id, o.lista);
    if (!esistente) await controllaContatore(deps, Number(oggi.slice(0, 4)), inClickUp);

    // --- DB: numero (o ripresa), ordine delle date, incasso, registro: in una transazione, così un blocco non lascia numeri consumati.
    let doc: Documento;
    let nuovo: boolean;
    try {
      ({ doc, nuovo } = await inTransazione(deps.pool, async (db) => {
        // Le assegnazioni si serializzano: il controllo dell'ordine delle date vale solo se nessun altro prende un numero nel frattempo.
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['sdi|ordine-data']);
        let f = await perRef(db, refF);
        const eraNuovo = !f;
        if (!f) {
          const busta: Busta = {
            fonte: 'dashboard',
            ref: refF,
            tipo: 'fattura',
            business: p.business!,
            // Il cliente non si legge: la fattura nel DB ha solo numero, data, stato e totale (#74). Il contenuto fisso rende stabile l'impronta ai ritentativi.
            cliente: { ragione_sociale: 'Cliente' },
            righe: [{ descrizione: 'Fattura', importo: Number(p.totale) }],
          };
          const errore = controllaBusta(busta, 'dashboard');
          if (errore) throw ko(400, 'busta_non_valida', errore);
          const esito = await riservaBusta(db, busta, deps.contesto);
          if (!esito.ok) throw ko(409, esito.codice, esito.errore);
          f = esito.d;
        }
        if (!chiusa) await controllaOrdineData(db, f, giorno, inClickUp);
        // La data scelta resta nello storico (riga di annotazione, come in `aggiornaTask`): l'ordine delle date si controlla su questa, non su data_riserva.
        if ((await dataSalvata(db, f.id)) !== giorno && !chiusa)
          await db.query('INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) VALUES ($1, $2, $2, $3)', [f.id, f.stato, JSON.stringify({ da: 'sdi', data_fattura: giorno })]);
        if (incasso !== undefined) await registraPagamento(db, f.id, { importo: Number(p.totale), data: incasso, metodo: 'altro', riferimento: `portale:${refF}`, da: chi.sub });
        if (eraNuovo)
          await scriviAudit(db, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'fattura.numero_assegnato', oggetto: refF, business: p.business, dettagli: { numero: f.numero, anno: f.anno, tipo: 'fattura', proforma: p.numero, origine: o.origine ?? 'portale' } });
        return { doc: f, nuovo: eraNuovo };
      }));
    } catch (e) {
      if (eMigrazione007Mancante(e)) {
        deps.notif.anomalia('fattura_migrazione_007_mancante', { azione: 'applicare la migrazione 007 col Job (docs/migrazione-007.md): finché manca, nessuna fattura riceve un numero dal servizio' });
        throw ko(503, 'migrazione_007_mancante', 'Migrazione 007 non applicata: non si assegnano numeri di fattura. Nessun numero consumato.');
      }
      throw traduciErrorePagamenti(e);
    }
    const numero = numeroDocumento(doc);

    // --- ClickUp: ogni passo solo se serve (la task è stata riletta all'inizio); il numero per ultimo.
    let scritture = 0;
    try {
      const id = task.id;
      const scrivi = async (campo: string, valore: ValoreCampo) => {
        await deps.ops.impostaCampo(id, lista, campo, valore);
        scritture++;
      };
      const totale = Number(p.totale);
      const tFattura = numeroCampo(task, c.totale.id);
      if (tFattura === undefined || cent(tFattura) !== cent(totale)) await scrivi(c.totale.id!, totale);
      if (dataNellaTask !== giorno) await scrivi(c.data.id!, mezzanotteRoma(giorno).getTime());
      if (!vero(testoCampo(task, c.flag.id))) await scrivi(c.flag.id!, true);
      if (tipoDoc && norm(testoCampo(task, tipoDoc.id)) !== norm('fattura')) await scrivi(tipoDoc.id, tipoDoc.valore);
      const chiaveF = chiaveDocumento('fattura', doc.anno, doc.numero);
      const attuale = testoCampo(task, cu.campi.chiave);
      if (!contieneChiave(attuale, chiaveF)) await scrivi(cu.campi.chiave, `${attuale} ${chiaveF}`.trim());
      if (!STATI_COMPLETATO.some((n) => norm(n) === statoTask(task))) {
        // Si scrive il nome che la lista ha davvero; se non ne ha nessuno, ClickUp rifiuta e si riprende con lo stesso numero.
        const stati = await deps.ops.statiLista(lista);
        const nome = STATI_COMPLETATO.map((n) => stati.find((s) => norm(s.nome) === norm(n))?.nome).find((n) => n !== undefined);
        await deps.ops.impostaStato(id, lista, nome ?? STATO_COMPLETATO);
        scritture++;
      }
      if (nrNellaTask === '' || Number(nrNellaTask) !== doc.numero) await scrivi(c.numero.id!, doc.numero);

      // --- DB: la fattura è sulla task della proforma e risulta inviata allo SDI.
      let d = doc;
      if (d.stato === 'riservato') d = await cambiaStato(deps.pool, d.ref, 'creato', { clickupTaskId: id, dettaglio: { da: 'sdi', clickup_task_id: id } });
      if (d.stato === 'creato') {
        d = await cambiaStato(deps.pool, d.ref, 'inviato_sdi', { dettaglio: { da: 'sdi', data: giorno } });
        scritture++;
      }
      return { numero, anno: d.anno, ref: d.ref, task_id: id, data: giorno, ripresa: !nuovo, gia_completa: !nuovo && scritture === 0, pagata: incasso !== undefined };
    } catch (e) {
      throw dopoRiserva(deps, e, numero, task.id);
    }
  });
}

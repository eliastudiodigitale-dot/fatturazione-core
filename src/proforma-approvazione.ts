// Flusso proforme P3 (#103, #105, #109, #110, #219): approvazione e rifiuto di una proforma dal portale.
//
// Approva = riserva del numero reale + PDF (Gotenberg) + task del documento in "proforme e fatture" creata GIÀ "pf inviata" con le relazioni + pf-creata
// vero + casella proforma tolta + stato 'creato'; subito dopo l'email (src/proforma-invio.ts, approvaEInvia). Niente migrazioni e niente stati nuovi nel DB.
//
// Passi nell'ordine, ognuno IDEMPOTENTE (si può ripetere dopo un crash o con ClickUp giù, sempre con lo stesso numero):
//   1 controlli e letture senza cache (progetto, righe, scheda cliente, campi per nome, stato "pf inviata", impronta dell'anteprima): se qualcosa manca o è
//     cambiato NON si consuma nessun numero (#4);
//   2 riserva del numero (stessa ref `dashboard|pf-<task del progetto>|proforma`, audit nella stessa transazione);
//   3 PDF in RAM cifrata (`<ref>|pf`); 4 task del documento: cercata per chiave `proforma|anno|numero` o creata con stato e relazioni (quelle che la risposta
//     non conferma si scrivono a parte); 5 rel-ft-pf sul progetto; 6 pf-creata vero; 7 casella proforma falsa (per ultima); 8 stato 'creato' con `invio: previsto`.
// Se ClickUp o Gotenberg non rispondono dopo la riserva il documento resta 'riservato' con il suo numero e il clic successivo riprende da lì.
// Dopo un annullo (src/proforma-annullo.ts, #122) lo stesso progetto si rifà con un ref nuovo (`|v2`, `|v3`...: refCorrente) e quindi con un numero nuovo; la task annullata resta.
//
// Un solo lavoro alla volta sul documento (src/lock-documento.ts): richieste insieme dello stesso processo in fila, e il worker (ripiego) salta il documento
// finché l'approvazione lo tiene. Coordinamento col worker: lock per ref + ricerca per chiave nei due.
//
// Dati dei clienti: letti da ClickUp al momento, mai salvati; PDF e note solo in RAM cifrata (src/transito.ts, #75). Nel DB solo numero, data, stato, totale, attività
// e id della task (#74). Nei log, negli avvisi e nel registro: solo codici, id di task e numeri di documento, mai nomi, importi o email (#59, #97).
import type pg from 'pg';
import { scriviAudit } from './audit.js';
import { mezzanotteRoma } from './api-crm.js';
import { ErroreClickUp, chiaveDocumento, type CampoLista, type NuovaTask, type TaskCrm, type TaskDettaglio } from './clickup.js';
import { ErroreClickUpNonDisponibile, clickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { businessDiAttivita, norm } from './business-clickup.js';
import { TIPI_RELAZIONE, campiFacoltativiVerificati, campiNumerazioneAssenti, campoTipoDoc } from './clickup-campi.js';
import type { Config, ListaProgetti } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { inTransazione, type Interrogabile } from './db.js';
import { cambiaStato, perRef, type Documento } from './documenti.js';
import { insieme, presto } from './insieme.js';
import { cronometra } from './tempi.js';
import { emettiDaPortale, refPortale, type ContestoEmissione } from './emissione.js';
import { ErroreGotenberg, type ConvertiInPdf } from './gotenberg.js';
import { conLockDocumento } from './lock-documento.js';
import type { Notificatore } from './notifiche.js';
import { DA_AVVISARE, MESSAGGI, ProblemaCliente, controllaProgetto, improntaAnteprima, leggiCliente, leggiRigheSingole } from './proforma-anteprima.js';
import type { FaseProforma } from './proforma-avanzamento.js';
import { scriviInvio, ultimoInvio } from './proforma-email-stato.js';
import { htmlProforma, type ClienteProforma, type RigaProforma, type TotaliProforma } from './proforma-html.js';
import { ProblemaProforma } from './proforma-righe.js';
import { campiAffidabili, scopriCampiProgetto, selezionaProgetti, vero, type CampiProgetto } from './proforme-da-approvare.js';
import { ETICHETTE_STUDIO, leggiStudio, type StudioLetto } from './studio.js';
import type { ArchivioTransito } from './transito.js';
import type { Ambito } from './sql.js';
import type { ScelteBusiness } from './worker.js';

/** Stato in cui nasce la task del documento di una proforma approvata (come il nodo "Create a task" di n8n, #219): prima dell'email. */
export const STATO_PF_INVIATA = 'pf inviata';

/** Ref del documento di un progetto: lo stesso progetto dà sempre lo stesso ref, quindi lo stesso numero (#18). */
export const refProforma = (taskId: string): string => refPortale(`pf-${taskId}`, 'proforma');
/** Ref della versione `v` della proforma di un progetto (#122): la 1 è il ref base, le altre prendono `|v2`, `|v3`... (stessa convenzione di POST /v1/documenti). */
export const refProformaVersione = (taskId: string, v: number): string => (v > 1 ? `${refProforma(taskId)}|v${v}` : refProforma(taskId));
/** Quanti rifacimenti al massimo per progetto (come per POST /v1/documenti con auto_versione). */
const VERSIONI_MAX = 99;

/**
 * La proforma "corrente" di un progetto (#122): la prima versione non annullata tra base, `|v2`, `|v3`... Se la ultima è annullata, la corrente è la successiva (che
 * ancora non esiste): Approva la crea con un numero nuovo; il numero annullato non si riusa mai (#43, #9). Un ritentativo dello stesso Approva ritrova la stessa versione,
 * quindi lo stesso numero. Solo lettura.
 */
export async function refCorrente(db: Interrogabile, taskId: string): Promise<{ ref: string; versione: number }> {
  const candidate = Array.from({ length: VERSIONI_MAX }, (_, i) => refProformaVersione(taskId, i + 1));
  const r = await db.query<{ ref: string; stato: string }>('SELECT ref, stato FROM documenti WHERE ref = ANY($1::text[])', [candidate]);
  const annullati = new Set(r.rows.filter((x) => x.stato === 'annullato').map((x) => x.ref));
  const i = candidate.findIndex((c) => !annullati.has(c));
  if (i < 0) throw ko(409, 'versioni_esaurite', 'Troppi rifacimenti per questo progetto: non si può rifare altre volte la proforma.');
  return { ref: candidate[i]!, versione: i + 1 };
}
/** Voce dell'archivio in RAM con PDF e note: separata da `<ref>` perché il worker cancella `<ref>` quando ha finito (#110). */
export const refVocePf = (ref: string): string => `${ref}|pf`;
export const numeroDocumento = (d: Pick<Documento, 'numero' | 'anno'>): string => `${d.numero}/${d.anno}`;

/** PDF (base64) e note al cliente, in RAM cifrata: mai nel DB, mai su disco. Le note restano fino all'invio dell'email, poi si cancellano. */
export interface VocePf {
  pdf?: string;
  nomeFile?: string;
  note?: string;
}

export interface DepsApprovazione {
  portale: PortaleClickUp;
  pool: pg.Pool;
  cfg: Pick<Config, 'proforme' | 'crm' | 'clickup'>;
  notif: Pick<Notificatore, 'anomalia'>;
  /** Chiave dell'impronta e archivio in RAM (stessi della emissione dal portale). */
  contesto: ContestoEmissione;
  /** HTML -> PDF (Gotenberg). */
  pdf: ConvertiInPdf;
  /** Solo codici e id: mai valori. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void; info?(o: object, msg: string): void };
  /** Il passo che comincia adesso, per chi guarda l'avanzamento. */
  passo?: (fase: FaseProforma, numero?: string) => void;
}

/** Chi chiede, per il registro delle attività: solo il sub (mai nome o email, #76), i ruoli e la rete (si riduce al salvataggio). */
export interface Richiedente {
  ambito: Ambito;
  sub: string;
  ruoli: string;
  rete?: string;
}

export interface EsitoApprovazione {
  /** "NN/anno". */
  numero: string;
  anno: number;
  /** Id della task del documento in "proforme e fatture". */
  task_id: string;
  stato: 'creato';
  /** Vero se il documento c'era già (clic ripetuto, ripresa dopo un guasto): nessun numero nuovo. */
  ripresa: boolean;
  /** Vero se non c'era più niente da fare (tutto già completato). */
  gia_completa: boolean;
  pdf_pronto: boolean;
}

export const ko = (stato: 400 | 404 | 409 | 422 | 502 | 503, codice: string, messaggio: string, extra: Record<string, unknown> = {}) => new ErroreCrm(stato, messaggio, { codice, ...extra });

// ---------------------------------------------------------------- campi per nome

const EMAIL_VALIDA = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface Trovato {
  campo?: CampoLista;
  ambiguo: boolean;
}
/** Il campo di una lista per nome (confronto senza maiuscole, accenti e punteggiatura); più campi con lo stesso nome = ambiguo (non se ne sceglie uno). */
function perNome(campi: CampoLista[], nomi: string[]): Trovato {
  const cercati = nomi.map(norm);
  const t = campi.filter((c) => cercati.includes(norm(c.name)));
  return t.length === 1 ? { campo: t[0], ambiguo: false } : { ambiguo: t.length > 1 };
}
const comeRelazione = (t: Trovato): string | undefined => (t.campo && TIPI_RELAZIONE.includes(t.campo.type) ? t.campo.id : undefined);

/** Campi della lista "proforme e fatture" e della lista dei progetti, trovati per nome (#86): gli id già configurati (variabili CLICKUP_CAMPO_*) valgono di più. */
interface CampiDocumento {
  chiave: string;
  anno?: string;
  numero?: string;
  flag?: string;
  totale?: string;
  data?: string;
  ragione?: string;
  progettoRif?: string;
  clienteRif?: string;
  /** Facoltativo: se c'è e contiene testo si scrive il pubTrackId del progetto. */
  pubTrackIdRif?: { id: string; testo: boolean };
}
export interface Relazioni {
  documento: CampiDocumento;
  /** Campo relazione progetto -> documento (rel-ft-pf) sulla lista dei progetti. */
  relFtPf?: string;
  /** Nomi dei campi obbligatori non trovati (o ambigui, o di tipo diverso da una relazione): mai valori. */
  mancanti: string[];
}

export function scopriRelazioni(campiDoc: CampoLista[], campiProgetti: CampoLista[], c: NonNullable<Config['clickup']>['campi']): Relazioni {
  const mancanti: string[] = [];
  const progetto = c.progetto ?? comeRelazione(perNome(campiDoc, ['progetto-rif', 'progetto rif']));
  const cliente = c.cliente ?? comeRelazione(perNome(campiDoc, ['cliente-rif', 'cliente rif']));
  const relFtPf = comeRelazione(perNome(campiProgetti, ['rel-ft-pf', 'rel ft pf', 'relftp']));
  if (!progetto) mancanti.push('progetto-rif');
  if (!cliente) mancanti.push('cliente-rif');
  if (!relFtPf) mancanti.push('rel-ft-pf');
  const pub = perNome(campiDoc, ['pubtrackid-rif', 'pubtrackid rif']).campo;
  const campo = (nomi: string[]) => perNome(campiDoc, nomi).campo?.id;
  return {
    mancanti,
    relFtPf,
    documento: {
      chiave: c.chiave,
      anno: c.anno ?? campo(['Anno']),
      numero: c.numero.proforma ?? campo(['nr-proforma']),
      flag: c.flag.proforma ?? campo(['pro-forma']),
      totale: c.totale.proforma ?? campo(['t-proforma']),
      data: c.dataDocumento ?? campo(['d-documento']),
      ragione: c.ragione ?? campo(['ragione']),
      progettoRif: progetto,
      clienteRif: cliente,
      ...(pub ? { pubTrackIdRif: { id: pub.id, testo: ['short_text', 'text'].includes(pub.type) } } : {}),
    },
  };
}

/** Giorno (AAAA-MM-GG) di un istante, nel fuso di Roma (#5). */
const giornoRoma = (d: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

/** Task del documento come la creava il flusso n8n: nome `F-<progetto>-<anno>`, numero, totale, data (mezzanotte di Roma), ragione sociale, chiave, Business. Le relazioni si scrivono dopo. */
export function taskDocumento(d: Documento, progettoNome: string, ragioneSociale: string, campi: CampiDocumento, business?: ScelteBusiness, tipoDoc?: { id: string; valore: string }): NuovaTask {
  const out: NuovaTask['campi'] = [{ id: campi.chiave, value: chiaveDocumento('proforma', d.anno, d.numero) }];
  const metti = (id: string | undefined, value: string | number | boolean | undefined, data = false) => {
    if (id && value !== undefined && value !== '') out.push(data ? { id, value, value_options: { time: false } } : { id, value });
  };
  metti(campi.anno, d.anno);
  metti(campi.numero, d.numero);
  metti(campi.flag, true);
  metti(campi.totale, Number(d.totale));
  metti(campi.data, mezzanotteRoma(giornoRoma(new Date(d.data_riserva))).getTime(), true);
  metti(campi.ragione, ragioneSociale);
  if (business) metti(business.campoId, business.opzioneId);
  if (tipoDoc) metti(tipoDoc.id, tipoDoc.valore); // tipo-doc = "proforma" (#132), solo se il campo c'è
  return { nome: `F-${progettoNome.trim() || 'Proforma'}-${d.anno}`, descrizione: '', campi: out };
}

/** Nome del file del PDF: `<cliente>-PF<nr>-<anno>.pdf`, ripulito come faceva n8n (senza accenti né caratteri strani, spazi in _, massimo 120 caratteri). */
export function nomeFilePdf(cliente: string, d: Pick<Documento, 'numero' | 'anno'>): string {
  const pulito = `${cliente}-PF${d.numero}-${d.anno}`
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^0-9A-Za-z+._ -]+/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 120);
  return `${pulito || `proforma_PF${d.numero}-${d.anno}`}.pdf`;
}

// ---------------------------------------------------------------- letture (senza cache)

export interface ProgettoLetto {
  progetto: TaskDettaglio;
  lista: ListaProgetti;
  campiLista: CampoLista[];
  campi: CampiProgetto;
}

export function flussoAttivo(deps: DepsApprovazione): NonNullable<Config['clickup']> {
  const { cfg } = deps;
  if (!cfg.proforme.attivo || cfg.proforme.liste.length === 0 || !cfg.clickup) throw ko(409, 'flusso_non_attivo', MESSAGGI.flusso_non_attivo.testo);
  return cfg.clickup;
}

/** Il progetto adesso (mai dalla cache), la sua lista tra quelle configurate e i suoi campi trovati per nome. */
export async function leggiProgetto(deps: DepsApprovazione, taskId: string, campiInArrivo?: { lista: string; campi: () => Promise<CampoLista[]> }): Promise<ProgettoLetto> {
  let progetto: TaskDettaglio;
  try {
    progetto = await deps.portale.taskDiretta(taskId);
  } catch (e) {
    if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && !clickUpNonDisponibile(e)) throw ko(404, 'non_in_elenco', MESSAGGI.non_in_elenco.testo);
    throw e;
  }
  const lista = deps.cfg.proforme.liste.find((l) => l.lista === progetto.lista);
  if (!lista || progetto.parent || progetto.archiviata) throw ko(404, 'non_in_elenco', MESSAGGI.non_in_elenco.testo);
  const campiLista = await (campiInArrivo?.lista === lista.lista ? campiInArrivo.campi() : deps.portale.campiLista(lista.lista));
  const campi = scopriCampiProgetto(campiLista);
  if (!campiAffidabili(campi)) throw ko(409, 'campi_non_affidabili', 'La lista dei progetti non ha i campi attesi (o ce ne sono di doppi): controlla la lista in ClickUp.');
  return { progetto, lista, campiLista, campi };
}

export interface DatiProforma {
  righe: RigaProforma[];
  totali: TotaliProforma;
  cliente: ClienteProforma;
  clienteId: string;
  email: string;
}

/**
 * Righe e totali dal progetto, scheda cliente dalla sua lista. Chi emette (Approva, Riprova email, PDF rigenerato) passa da qui: le righe vengono sempre dalle
 * letture singole delle sottotask, mai dalla lettura della lista, che può essere in ritardo o non vedere una task spostata. I problemi dei dati sono un 422 con il codice (e un avviso nel centro avvisi), mai numeri consumati. */
export async function leggiDati(deps: DepsApprovazione, p: ProgettoLetto, taskId: string, o: { conEmail: boolean }): Promise<DatiProforma> {
  const clienteId = p.progetto.relazioni[p.campi.ids.cliente!]?.[0]?.id;
  if (!clienteId) throw ko(422, 'cliente_non_leggibile', MESSAGGI.cliente_non_leggibile.testo);
  try {
    controllaProgetto(p.progetto, p.campi);
    const [{ righe, totali }, { cliente, email }] = await insieme([leggiRigheSingole(deps.portale, p.progetto, p.campi), leggiCliente(deps.portale, deps.cfg.crm, clienteId, { conEmail: o.conEmail })]);
    if (!cliente.ragioneSociale) throw new ProblemaCliente('cliente_non_leggibile');
    return { righe, totali, cliente, clienteId, email: email.trim() };
  } catch (e) {
    if (e instanceof ProblemaProforma || e instanceof ProblemaCliente) {
      if (DA_AVVISARE.has(e.codice)) deps.notif.anomalia('proforma_approvazione_bloccata', { codice: e.codice, task: taskId, attivita: p.lista.attivita });
      throw ko(MESSAGGI[e.codice].stato as 422, e.codice, MESSAGGI[e.codice].testo);
    }
    throw e;
  }
}

export async function datiStudio(deps: DepsApprovazione): Promise<StudioLetto> {
  const studio = await leggiStudio(deps.pool);
  if (!studio.completo) throw ko(409, 'studio_incompleto', MESSAGGI.studio_incompleto.testo, { mancanti: studio.mancanti.map((k) => ETICHETTE_STUDIO[k]) });
  return studio;
}

/** HTML del documento come PDF definitivo: numero reale, data della riserva, nessuna nota (#109: le note vanno solo nell'email), nessun nonce. */
function htmlDefinitivo(studio: StudioLetto, d: Documento, dati: DatiProforma): string {
  return htmlProforma({ studio: studio.dati, logo: studio.logo, cliente: dati.cliente, righe: dati.righe, totali: dati.totali, numero: numeroDocumento(d), anteprima: false, data: new Date(d.data_riserva) });
}

/** Mette il PDF in RAM cifrata sotto `<ref>|pf`, tenendo le note già scritte. */
function conservaPdf(deps: DepsApprovazione, ref: string, pdf: Buffer, nomeFile: string): void {
  const t = deps.contesto.transito;
  const prima = t.leggi<VocePf>(refVocePf(ref));
  t.metti<VocePf>(refVocePf(ref), { ...(prima?.note ? { note: prima.note } : {}), pdf: pdf.toString('base64'), nomeFile });
}

// ---------------------------------------------------------------- errori dopo la riserva

/**
 * Dopo la riserva ogni guasto lascia il documento 'riservato' con il suo numero: si dice chiaro e si può riprovare, la ripresa usa lo stesso numero.
 * ClickUp non risponde / Gotenberg non risponde = 502; ClickUp rifiuta un valore = 422; il resto (blocchi 409 già fatti, errori di programma) sale com'è.
 */
function dopoRiserva(deps: DepsApprovazione, e: unknown, numero: string, taskId: string): unknown {
  const extra = { numero, numero_riservato: true };
  if (e instanceof ErroreGotenberg) {
    deps.notif.anomalia('proforma_pdf_non_generato', { task: taskId, numero, codice: e.motivo });
    return ko(502, 'pdf_non_generato', `Il PDF non si è generato (il servizio dei PDF non risponde). Il numero ${numero} è riservato: riprova, riprende dallo stesso numero senza consumarne altri.`, extra);
  }
  if (e instanceof ErroreCrm) return e;
  if (e instanceof ErroreClickUp && e.status === 400) {
    deps.notif.anomalia('clickup_documento_rifiutato', { task: taskId, status: 400 });
    deps.log.warn({ evento: 'proforma_clickup_rifiuta', status: 400 }, 'proforma: ClickUp ha rifiutato un valore');
    return ko(422, 'clickup_ha_rifiutato', `ClickUp ha rifiutato un valore della task del documento. Il numero ${numero} è riservato: controlla i campi della lista "proforme e fatture" e riprova, riprende dallo stesso numero.`, extra);
  }
  if (e instanceof ErroreClickUpNonDisponibile || e instanceof ErroreClickUp) {
    deps.log.warn({ evento: 'proforma_clickup_non_disponibile' }, 'proforma: ClickUp non disponibile dopo la riserva');
    return ko(502, 'clickup_non_disponibile', `ClickUp non risponde. Il numero ${numero} è riservato: riprova tra poco, riprende dallo stesso numero senza consumarne altri.`, extra);
  }
  return e;
}

/** Errore pg 42883 (funzione inesistente) di `riserva_numero` a 6 parametri: la migrazione 007 non è applicata. */
const eMigrazione007Mancante = (e: unknown): boolean => {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  return code === '42883' && typeof message === 'string' && /riserva_numero/.test(message);
};

// ---------------------------------------------------------------- approva

/** Ciò che spetta a chi invia l'email (src/proforma-invio.ts): impronta vista, controlli prima del numero, task che c'era già. */
export interface OpzioniApprova {
  /** Impronta dell'anteprima vista (se è stata aperta): se i dati sono cambiati, nessun numero. */
  impronta?: string;
  /** Controlli senza effetti prima del numero (l'email si compone?). Lancia se non si può procedere. */
  primaDelNumero?: (l: LettureProforma) => void;
  /** La task del documento c'era già (ripresa): la porta a "pf inviata" se è ancora bozza e dice se l'email è da mandare. */
  taskEsistente: (docId: string, d: Documento) => Promise<boolean>;
}

export interface Approvata {
  esito: EsitoApprovazione;
  d: Documento;
  /** Le letture di Approva, per l'email (assenti se non c'era più niente da fare). */
  letture?: LettureProforma;
  /** Falso: la task è già pagata, finita o annullata (o già inviata col flusso di prima): nessuna email da qui. */
  inviabile: boolean;
}

/**
 * Approva la proforma di un progetto SENZA prendere il lock del documento: lo tiene chi chiama (`ref` e `versione` vengono da `refCorrente`).
 * `taskId` è l'id del progetto in ClickUp. I controlli prima della riserva non consumano numeri; dopo, ogni guasto si riprende con lo stesso numero.
 */
export async function approvaSenzaLock(deps: DepsApprovazione, taskId: string, chi: Richiedente, ref: string, versione: number, o: OpzioniApprova): Promise<Approvata> {
  const gia = await perRef(deps.pool, ref);
  try {
    return await passiApprovazione(deps, taskId, chi, ref, versione, o);
  } catch (e) {
    // Ripresa di un numero già riservato: nessun errore può dire che non se n'è consumato uno.
    if (!gia || gia.stato === 'annullato') throw e;
    const numero = numeroDocumento(gia);
    // Anche un guasto di ClickUp nelle letture iniziali deve dire che il numero c'è già.
    if (e instanceof ErroreClickUp || e instanceof ErroreClickUpNonDisponibile) throw dopoRiserva(deps, e, numero, taskId);
    if (!(e instanceof ErroreCrm) || e.extra?.numero_riservato) throw e;
    const testo = e.message.replace(/ Nessun numero consumato\./, '').replace(/ e non si consuma nessun numero/, '');
    throw new ErroreCrm(e.codice, `${testo} Il numero ${numero} è già assegnato: riprendendo resta quello.`, { ...e.extra, numero, numero_riservato: true });
  }
}

async function passiApprovazione(deps: DepsApprovazione, taskId: string, chi: Richiedente, ref: string, versione: number, o: OpzioniApprova): Promise<Approvata> {
  const cu = flussoAttivo(deps);
  deps.passo?.('letture');
  const studio = await datiStudio(deps);
  const { portale } = deps;
  // Letture indipendenti dal progetto: partono subito, si aspettano dove servivano (l'ordine dei controlli non cambia).
  const unica = deps.cfg.proforme.liste.length === 1 ? deps.cfg.proforme.liste[0]!.lista : undefined;
  const campiProgetti = unica ? { lista: unica, campi: presto(portale.campiLista(unica)) } : undefined;
  const lettiCampiDoc = presto(portale.campiLista(cu.listId.proforma));
  const lettiStati = presto(portale.statiLista(cu.listId.proforma));
  const p = await leggiProgetto(deps, taskId, campiProgetti);

  let d = await perRef(deps.pool, ref);
  // Annullata mentre si aspettava il lock (#122): la versione corrente è cambiata, un nuovo clic prende il numero nuovo. Nessun numero consumato.
  if (d?.stato === 'annullato') throw ko(409, 'proforma_annullata', 'Questa proforma è stata annullata un attimo fa: riprova, la nuova versione prende un numero nuovo.');

  // Già tutto fatto (clic ripetuto): il documento è 'creato' e il progetto non è più da approvare. Nessuna scrittura.
  const fatto = vero(p.progetto.campi[p.campi.ids.pfCreata!]) && !vero(p.progetto.campi[p.campi.ids.proforma!]);
  if (d?.stato === 'creato' && d.clickup_task_id && fatto) {
    // Solo se l'email è ancora da mandare si guarda la task: finita, pagata o annullata non si invia.
    const daInviare = (await ultimoInvio(deps.pool, d.id))?.stato === 'previsto';
    return { esito: esito(d, true, true, deps), d, inviabile: daInviare ? await o.taskEsistente(d.clickup_task_id, d) : false };
  }

  // Un progetto nuovo deve avere ancora la casella vera e pf-creata falsa; con un documento già riservato si riprende comunque (i passi sono ripetibili).
  if (!d && !selezionaProgetti([p.progetto], p.campi.ids)[0]) throw ko(409, 'non_piu_da_approvare', MESSAGGI.non_piu_da_approvare.testo);

  // Campi collegati per nome, PRIMA della riserva: senza non si approva (fail closed) e nessun numero si consuma.
  const campiDoc = await lettiCampiDoc();
  // Id configurati contro i campi veri della lista (#192): senza quelli della numerazione non si approva, gli altri si ripiegano o si saltano con un avviso.
  const assenti = campiNumerazioneAssenti(campiDoc, cu.campi, ['proforma']);
  if (assenti.length) {
    deps.notif.anomalia('clickup_campi_numerazione_mancanti', { task: taskId, dettaglio: assenti.join(', '), azione: 'controllare i campi della lista dei documenti e gli id CLICKUP_CAMPO_*' });
    throw ko(422, 'campi_numerazione_mancanti', `In "proforme e fatture" non si trovano i campi ${assenti.join(', ')}: controllali in ClickUp. Nessun numero consumato.`, { mancanti: assenti });
  }
  const verificati = campiFacoltativiVerificati(campiDoc, cu.campi, ['t-proforma', 'd-documento', 'ragione', 'progetto-rif', 'cliente-rif']);
  const sostituiti = [...verificati.ripiegati, ...verificati.saltati];
  if (sostituiti.length) deps.notif.anomalia('clickup_campo_configurato_mancante', { dettaglio: sostituiti.join(', '), azione: 'controllare gli id CLICKUP_CAMPO_*' });
  const rel = scopriRelazioni(campiDoc, p.campiLista, verificati.campi);
  if (rel.mancanti.length) {
    deps.notif.anomalia('proforma_approvazione_bloccata', { codice: 'relazioni_mancanti', task: taskId, attivita: p.lista.attivita });
    throw ko(422, 'relazioni_mancanti', `Mancano nelle liste i campi collegati ${rel.mancanti.join(', ')} (o sono doppi o di tipo diverso da una relazione): controlla i campi in ClickUp. Nessun numero consumato.`, { mancanti: rel.mancanti });
  }
  // Lo stato in cui nasce la task, col nome che la lista ha davvero: senza, niente numero.
  const statoInviata = (await lettiStati()).find((s) => norm(s.nome) === norm(STATO_PF_INVIATA))?.nome;
  if (statoInviata === undefined) {
    deps.notif.anomalia('proforma_stato_pf_inviata_mancante', { task: taskId, azione: 'aggiungere alla lista "proforme e fatture" lo stato pf inviata' });
    throw ko(422, 'stato_pf_inviata_mancante', `Nella lista "proforme e fatture" manca lo stato «${STATO_PF_INVIATA}»: aggiungilo in ClickUp. Nessun numero consumato.`);
  }

  // Intanto che si leggono righe e cliente: la voce Business e, se non c'è ancora un numero, il servizio dei PDF.
  const lettiDati = presto(leggiDati(deps, p, taskId, { conEmail: true }));
  const lettoBusiness = presto(businessDiAttivita(portale, campiDoc, p.lista.attivita));
  const prontoPdf = d ? undefined : presto(cronometra('gotenbergMs', () => deps.pdf.pronto()));
  const dati = await lettiDati();
  // Senza email del cliente la proforma non si potrebbe inviare: non si consuma un numero (#44). Con il numero già preso si completa comunque.
  if (!d && !EMAIL_VALIDA.test(dati.email)) throw ko(422, 'email_cliente_mancante', 'Nella scheda del cliente manca l’email di lavoro (o non è valida): compilala in ClickUp. Senza, la proforma non si potrebbe inviare e non si consuma nessun numero.');
  const totale = dati.totali.totale; // valorepf del progetto, già positivo (#193): la stessa cifra va nel PDF, nel DB e in t-proforma
  if (d && Number(d.totale).toFixed(2) !== totale.toFixed(2)) {
    throw ko(409, 'totale_cambiato', `Il totale del progetto è cambiato dopo l'assegnazione del numero ${numeroDocumento(d)}: riporta «valorepf» com'era, oppure annulla quella proforma dal portale. Il PDF usa i valori del progetto, anche se il totale è stato modificato a mano.`);
  }
  // Si approva ciò che si è visto: se i dati dell'anteprima non sono più questi, nessun numero.
  if (o.impronta !== undefined && o.impronta !== improntaAnteprima(deps.contesto.chiave, studio, dati.cliente, dati.righe, dati.totali)) {
    throw ko(409, 'cambiata_dopo_anteprima', 'Il progetto è cambiato: riapri l’anteprima.');
  }
  const letture: LettureProforma = { studio, p, dati };
  if (!d) o.primaDelNumero?.(letture);

  // Attività del Business sulla task: se manca il campo o la voce la task nasce lo stesso e si avvisa (come il worker).
  const b = await lettoBusiness();
  if (!b.ok) deps.notif.anomalia(b.motivo === 'campo_mancante' ? 'clickup_campo_business_mancante' : 'clickup_business_voce_mancante', { attivita: p.lista.attivita, azione: 'aggiungere il campo o la voce Business alla lista dei documenti' });

  // tipo-doc = "proforma" sulle task nuove (#132): se il campo manca o non ha la voce non si blocca, si avvisa soltanto.
  const tipoDoc = campoTipoDoc(campiDoc, 'proforma');
  if (!tipoDoc) deps.notif.anomalia('documento_tipo_doc_non_scritto', { task: taskId, documento: 'proforma', azione: 'aggiungere alla lista "proforme e fatture" il campo tipo-doc con le voci proforma, fattura e nota-credito' });

  const nuovo = !d;
  // Prima del numero: con il servizio dei PDF giù non si riserva nulla. La ripresa di un numero già assegnato non passa di qui.
  if (!d) {
    try {
      await prontoPdf!();
    } catch (e) {
      if (!(e instanceof ErroreGotenberg)) throw e;
      deps.log.warn({ evento: 'proforma_pdf_non_disponibile', motivo: e.motivo }, 'proforma: il servizio dei PDF non risponde');
      throw ko(502, 'pdf_non_disponibile', 'Il servizio dei PDF non risponde: riprova tra poco. Nessun numero consumato.');
    }
  }
  if (!d) {
    deps.passo?.('numero');
    d = await riserva(deps, chi, p, taskId, ref, versione, dati, totale, rel);
  }
  const numero = numeroDocumento(d);

  try {
    // PDF: dal documento riservato (numero reale e data della riserva), in RAM.
    deps.passo?.('pdf', numero);
    const nomeFile = nomeFilePdf(dati.cliente.ragioneSociale, d);
    const html = htmlDefinitivo(studio, d, dati);
    conservaPdf(deps, ref, await cronometra('gotenbergMs', () => deps.pdf(html)), nomeFile);

    // Task del documento: già nota (worker), oppure cercata per chiave, oppure creata. Appena riservato non può esistere: niente ricerca.
    deps.passo?.('task', numero);
    let docId = d.clickup_task_id ?? undefined;
    const chiave = chiaveDocumento('proforma', d.anno, d.numero);
    const cerca = async (): Promise<string | undefined> => {
      const trovate = await portale.cercaPerChiave(cu.listId.proforma, chiave);
      if (trovate.length > 1) {
        deps.notif.anomalia('clickup_task_doppie', { chiave, task: trovate.join(',') });
        throw ko(409, 'task_doppie', `In "proforme e fatture" ci sono più task con la chiave di ${numero}: sistemale a mano in ClickUp e riprova.`, { numero, numero_riservato: true });
      }
      return trovate[0];
    };
    if (!docId && !nuovo) docId = await cerca();
    let creata: TaskCrm | undefined;
    if (!docId) {
      const base = taskDocumento(d, p.progetto.nome, dati.cliente.ragioneSociale, rel.documento, b.ok ? { campoId: b.campoId, opzioneId: b.opzioneId } : undefined, tipoDoc);
      const r = await creaTaskDocumento(deps, cu.listId.proforma, { ...base, stato: statoInviata }, extraCreazione(p, taskId, dati, rel.documento), cerca);
      creata = r.creata;
      docId = r.id;
    }
    // Task che c'era già (worker, tentativo di prima): il suo stato si guarda, non si impone.
    const inviabile = creata ? true : await o.taskEsistente(docId, d);

    // Ciò che la creazione non ha confermato si scrive come sempre (aggiungere due volte lo stesso collegamento non fa danni).
    deps.passo?.('collegamenti', numero);
    const collegata = (campo: string, id: string) => Boolean(creata?.relazioni[campo]?.some((x) => x.id === id));
    const pub = pubTrackIdDi(p, rel.documento);
    const task = docId;
    // Scritture indipendenti tra loro: insieme. Se una fallisce si aspettano le altre e non si va avanti: il progetto resta da approvare.
    await insieme([
      collegata(rel.documento.progettoRif!, taskId) ? undefined : portale.collegaRelazione(task, cu.listId.proforma, rel.documento.progettoRif!, taskId),
      collegata(rel.documento.clienteRif!, dati.clienteId) ? undefined : portale.collegaRelazione(task, cu.listId.proforma, rel.documento.clienteRif!, dati.clienteId),
      pub && creata?.campi[pub.campo] !== pub.valore ? scriviPubTrackId(deps, task, pub, cu.listId.proforma) : undefined,
      creata && norm(creata.stato.nome) !== norm(statoInviata) ? portale.aggiorna(task, cu.listId.proforma, { stato: statoInviata }) : undefined,
      portale.collegaRelazione(taskId, p.lista.lista, rel.relFtPf!, task),
    ]);
    // pf-creata solo dopo i collegamenti: da sola nasconderebbe un progetto rimasto a metà.
    await portale.impostaCampo(taskId, p.lista.lista, p.campi.ids.pfCreata!, true);
    // La casella proforma si toglie per ultima: finché c'è, il progetto è ancora "da approvare" e un nuovo clic riprende da qui.
    await portale.impostaCampo(taskId, p.lista.lista, p.campi.ids.proforma!, false);

    if (d.stato === 'riservato') d = await cambiaStato(deps.pool, ref, 'creato', { clickupTaskId: docId, dettaglio: { da: 'dashboard', clickup_task_id: docId, ...(inviabile ? { invio: 'previsto' } : {}) } });
    else if (inviabile && !(await ultimoInvio(deps.pool, d.id))) await scriviInvio(deps.pool, d.id, 'previsto');
    deps.contesto.transito.togli(ref); // fine procedura: cliente e righe del documento spariscono dalla RAM (restano `<ref>|pf`, PDF e note)
    return { esito: esito(d, !nuovo, false, deps), d, letture, inviabile };
  } catch (e) {
    throw dopoRiserva(deps, e, numero, taskId);
  }
}

/** Il pubTrackId del progetto e il campo del documento in cui copiarlo, se c'è l'uno e l'altro. */
function pubTrackIdDi(p: ProgettoLetto, c: CampiDocumento): { campo: string; valore: string } | undefined {
  const campo = c.pubTrackIdRif;
  const valore = p.progetto.campi[p.campi.ids.pubTrackId!];
  return campo?.testo && typeof valore === 'string' && valore.trim() !== '' ? { campo: campo.id, valore: valore.trim() } : undefined;
}

/** Relazioni e pubTrackId che si provano a scrivere già nella creazione: meno chiamate. */
function extraCreazione(p: ProgettoLetto, taskId: string, dati: DatiProforma, c: CampiDocumento): NuovaTask['campi'] {
  const pub = pubTrackIdDi(p, c);
  return [{ id: c.progettoRif!, value: { add: [taskId] } }, { id: c.clienteRif!, value: { add: [dati.clienteId] } }, ...(pub ? [{ id: pub.campo, value: pub.valore }] : [])];
}

/**
 * Crea la task del documento con relazioni e pubTrackId. Se ClickUp rifiuta la richiesta (400) si cerca per chiave e, se non c'è, si riprova UNA volta
 * senza quei campi in più. Dopo un timeout non si riprova: la ripresa cerca per chiave.
 */
async function creaTaskDocumento(deps: DepsApprovazione, lista: string, base: NuovaTask, extra: NuovaTask['campi'], cerca: () => Promise<string | undefined>): Promise<{ id: string; creata?: TaskCrm }> {
  try {
    const creata = await deps.portale.creaLetta(lista, { ...base, campi: [...base.campi, ...extra] });
    return { id: creata.id, creata };
  } catch (e) {
    if (!(e instanceof ErroreClickUp) || e.status !== 400) throw e;
    deps.log.warn({ evento: 'proforma_creazione_con_relazioni_rifiutata', status: e.status }, 'proforma: ClickUp ha rifiutato la creazione, si riprova senza relazioni');
    const trovata = await cerca();
    if (trovata) return { id: trovata };
    const creata = await deps.portale.creaLetta(lista, base);
    return { id: creata.id, creata };
  }
}

export function esito(d: Documento, ripresa: boolean, giaCompleta: boolean, deps: DepsApprovazione): EsitoApprovazione {
  return { numero: numeroDocumento(d), anno: d.anno, task_id: d.clickup_task_id ?? '', stato: 'creato', ripresa, gia_completa: giaCompleta, pdf_pronto: deps.contesto.transito.ha(refVocePf(d.ref)) };
}

/** Il numero si riserva con il totale del progetto in una riga sola (le righe vere servono solo all'HTML): audit nella stessa transazione, senza audit niente numero. */
async function riserva(deps: DepsApprovazione, chi: Richiedente, p: ProgettoLetto, taskId: string, ref: string, versione: number, dati: DatiProforma, totale: number, rel: Relazioni): Promise<Documento> {
  const attivita = p.lista.attivita;
  let riservato: Awaited<ReturnType<typeof emettiDaPortale>>;
  try {
    riservato = await inTransazione(deps.pool, async (c) => {
      const r = await emettiDaPortale(
        c,
        chi.ambito,
        {
          id_richiesta: `pf-${taskId}`,
          tipo: 'proforma',
          business: attivita,
          cliente: { ragione_sociale: dati.cliente.ragioneSociale },
          righe: [{ descrizione: 'Proforma', importo: totale }],
          ...(versione > 1 ? { versione } : {}),
          dati_fonte: { clickup: { task_progetto_id: taskId, list_id_documenti: deps.cfg.clickup!.listId.proforma, campo_relationship_id: rel.documento.progettoRif!, nome_progetto: p.progetto.nome.trim().slice(0, 200) || 'Progetto', cliente_task_id: dati.clienteId } },
        },
        deps.contesto,
      );
      // Solo ciò che serve a ritrovare il documento: mai nomi, importi o email (#59, #97).
      if (r.nuovo) await scriviAudit(c, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'proforma.approvata', oggetto: ref, business: attivita, dettagli: { numero: r.documento.numero, anno: r.documento.anno, tipo: 'proforma' } });
      return r;
    });
  } catch (e) {
    if (eMigrazione007Mancante(e)) {
      deps.notif.anomalia('proforma_migrazione_007_mancante', { azione: 'applicare la migrazione 007 col Job (docs/migrazione-007.md): finché manca, nessuna proforma si approva e nessun numero si consuma' });
      throw ko(503, 'migrazione_007_mancante', 'Migrazione 007 non applicata: le proforme non si possono approvare. Nessun numero consumato.');
    }
    throw e;
  }
  riservato.conserva(); // dopo il commit: cliente e righe in RAM cifrata (`<ref>`), per il worker se dovesse prendere lui il documento
  const d = await perRef(deps.pool, ref);
  if (!d) throw new Error('documento riservato non trovato');
  return d;
}

async function scriviPubTrackId(deps: DepsApprovazione, docId: string, pub: { campo: string; valore: string }, listaDoc: string): Promise<void> {
  try {
    await deps.portale.impostaCampo(docId, listaDoc, pub.campo, pub.valore);
  } catch (e) {
    // Facoltativo: un rifiuto di ClickUp su questo campo non blocca la proforma; un guasto vero risale (si riprova).
    if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && !clickUpNonDisponibile(e)) {
      deps.log.warn({ evento: 'proforma_pubtrackid_non_scritto', status: e.status }, 'proforma: pubTrackId non scritto');
      return;
    }
    throw e;
  }
}

// ---------------------------------------------------------------- rifiuta

/**
 * Rifiuta la proforma di un progetto: toglie solo la casella proforma. Nessun numero, nessuna riga nel DB. Se un documento esiste già (numero assegnato)
 * non si rifiuta: l'approvazione è cominciata. Se ClickUp non risponde la casella resta e il progetto resta in elenco.
 */
export async function rifiutaProforma(deps: DepsApprovazione, taskId: string, chi: Richiedente): Promise<{ rifiutata: true }> {
  flussoAttivo(deps);
  const { ref } = await refCorrente(deps.pool, taskId);
  return conLockDocumento(deps.pool, ref, async () => {
    const p = await leggiProgetto(deps, taskId);
    const d = await perRef(deps.pool, ref);
    if (d && d.stato !== 'annullato') throw ko(409, 'gia_approvata', `A questa proforma è già stato assegnato il numero ${numeroDocumento(d)}: non si può rifiutare. Riprendila con Approva.`);
    if (!selezionaProgetti([p.progetto], p.campi.ids)[0]) throw ko(409, 'non_piu_da_approvare', MESSAGGI.non_piu_da_approvare.testo);
    await deps.portale.impostaCampo(taskId, p.lista.lista, p.campi.ids.proforma!, false);
    try {
      await scriviAudit(deps.pool, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'proforma.rifiutata', oggetto: taskId, business: p.lista.attivita, dettagli: {} });
    } catch (e) {
      // Come per i clienti (S3-C): la casella è già tolta e non si rimette; l'errore va nel log senza dati.
      deps.log.error({ evento: 'proforma_audit_non_scritto', azione: 'proforma.rifiutata', pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
    return { rifiutata: true as const };
  });
}

// ---------------------------------------------------------------- note e PDF per l'invio

/** Testo delle note: al massimo 2000 caratteri, niente caratteri di controllo tranne a capo e tabulazione. */
export const NOTE_MAX = 2000;
export const noteValide = (t: string): boolean => t.length <= NOTE_MAX && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/.test(t);

/**
 * Note al cliente (facoltative): solo in RAM cifrata, vanno nel corpo dell'email e mai nel PDF (#109). Restano per "Riprova email" finché l'email non parte;
 * se la voce è scaduta o il servizio si è riavviato si perdono. Testo assente = restano quelle di prima; testo vuoto = nota cancellata. Sotto il lock del documento.
 */
export function conservaNote(deps: DepsApprovazione, ref: string, testo: string | undefined): void {
  if (testo === undefined) return;
  const nota = testo.trim();
  const t = deps.contesto.transito;
  const prima = t.leggi<VocePf>(refVocePf(ref));
  if (!nota && prima?.note === undefined) return;
  t.metti<VocePf>(refVocePf(ref), { ...(prima ?? {}), note: nota || undefined });
}

/** Letture di Approva, riusate per l'email (nessuna seconda lettura da ClickUp). */
export interface LettureProforma {
  studio: StudioLetto;
  p: ProgettoLetto;
  dati: DatiProforma;
}

/**
 * PDF e note di una proforma approvata (`d` già letto), SENZA prendere il lock del documento: lo prende chi chiama. Se la voce in RAM c'è si usa; altrimenti
 * il PDF si rigenera con lo stesso numero e la stessa data, senza toccare il DB né ClickUp in scrittura.
 */
export async function preparaPdf(deps: DepsApprovazione, taskId: string, d: Documento, pre?: LettureProforma): Promise<{ pdf: Buffer; nomeFile: string; note: string }> {
  const ref = d.ref;
  const voce = deps.contesto.transito.leggi<VocePf>(refVocePf(ref));
  if (voce?.pdf && voce.nomeFile) return { pdf: Buffer.from(voce.pdf, 'base64'), nomeFile: voce.nomeFile, note: voce.note ?? '' };
  const studio = pre?.studio ?? (await datiStudio(deps));
  const p = pre?.p ?? (await leggiProgetto(deps, taskId));
  const dati = pre?.dati ?? (await leggiDati(deps, p, taskId, { conEmail: false }));
  if (Number(d.totale).toFixed(2) !== dati.totali.totale.toFixed(2)) throw ko(409, 'totale_cambiato', `Il totale del progetto è cambiato dopo l'assegnazione del numero ${numeroDocumento(d)}. Il PDF usa i valori del progetto, anche se il totale è stato modificato a mano.`);
  const nomeFile = nomeFilePdf(dati.cliente.ragioneSociale, d);
  let pdf: Buffer;
  try {
    const html = htmlDefinitivo(studio, d, dati);
    pdf = await cronometra('gotenbergMs', () => deps.pdf(html));
  } catch (e) {
    throw dopoRiserva(deps, e, numeroDocumento(d), taskId);
  }
  conservaPdf(deps, ref, pdf, nomeFile);
  return { pdf, nomeFile, note: voce?.note ?? '' };
}

/**
 * Per P4: PDF e note di una proforma approvata. Se la voce in RAM c'è (stesso processo, entro la scadenza) si usa; altrimenti (riavvio, scadenza) il PDF si
 * rigenera da ClickUp con lo stesso numero e la stessa data, senza toccare il DB né ClickUp. Le note, se perse, tornano vuote.
 */
export async function pdfPerInvio(deps: DepsApprovazione, taskId: string): Promise<{ pdf: Buffer; nomeFile: string; note: string }> {
  flussoAttivo(deps);
  const { ref } = await refCorrente(deps.pool, taskId);
  return conLockDocumento(deps.pool, ref, async () => {
    const d = await perRef(deps.pool, ref);
    if (!d || d.stato !== 'creato') throw ko(409, 'non_approvata', 'La proforma non è ancora stata approvata.');
    return preparaPdf(deps, taskId, d);
  });
}

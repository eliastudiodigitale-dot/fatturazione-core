// Anteprima della proforma (P2, #103, #105): l'HTML del documento generato in RAM per un progetto dell'elenco "Proforme da approvare".
// Passi: (1) il progetto deve essere nell'elenco da approvare; (2) dati dello studio completi, altrimenti niente (fail closed, #4); (3) il progetto e le sue
// sottotask si rileggono da ClickUp al momento, senza cache; (4) righe dalle sottotask "done" e totale da valorepf (#193), con fail closed (#105.4);
// La lettura della lista vale solo per l'anteprima: chi emette legge le sottotask una per una (src/proforma-approvazione.ts), e così fa l'anteprima dopo un 409.
// (5) i dati del cliente dalla scheda in CLIENTI, letta al momento; (6) htmlProforma.
// Niente viene salvato nel DB, nei log o su disco (#59, #74, #97): solo la copia cifrata in RAM per riaprire l'anteprima (src/proforma-memoria.ts). Nei log e negli avvisi finiscono solo codici di problema e id di
// task, mai nomi, importi o altri dati del cliente. Il numero è quello provvisorio dell'elenco (B1, B2…): il numero reale lo assegna l'approvazione (P3).
import { createHmac } from 'node:crypto';
import type { Config } from './config.js';
import type { Interrogabile } from './db.js';
import type { Notificatore } from './notifiche.js';
import { aGruppi, insieme, presto } from './insieme.js';
import { firmaProgetto, firmaStudio, segnaposto, type MemoriaAnteprime } from './proforma-memoria.js';
import { segnaFase } from './tempi.js';
import { campiAffidabili as campiClienteAffidabili, scopriCampiCliente, type ChiaveCampoCliente } from './clickup-campi.js';
import { ErroreClickUp, ErroreListaInaffidabile, PARALLELE, type SottotaskLetta, type TaskCrm, type TaskDettaglio } from './clickup.js';
import { clickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { htmlProforma, type ClienteProforma, type RigaProforma, type TotaliProforma } from './proforma-html.js';
import { eDone, figliDiretti, ProblemaProforma, righeETotali, sottotaskSecondoLivello, totaliProgetto, MAX_SOTTOTASK_LIVELLO2, type CodiceProblemaProforma, type Livello2, type RisultatoRighe } from './proforma-righe.js';
import { leggiProformeDaApprovare, normNome, scopriCampiProgetto, selezionaProgetti, type CampiProgetto, type FonteProforme } from './proforme-da-approvare.js';
import { ETICHETTE_STUDIO, leggiStudio, type StudioLetto } from './studio.js';

export type CodiceAnteprima =
  | CodiceProblemaProforma
  | 'flusso_non_attivo'
  | 'non_in_elenco'
  | 'non_piu_da_approvare'
  | 'studio_incompleto'
  | 'cliente_non_leggibile'
  | 'cliente_campi_non_affidabili';

/** `avviso`: non blocca e non sta nel documento. */
export type EsitoAnteprima = { ok: true; html: string; avviso?: string; /** Impronta di ciò che si vede (con `chiave`). */ impronta?: string; /** Vero se è la copia già generata. */ memoria?: boolean } | { ok: false; stato: 404 | 409 | 422; codice: CodiceAnteprima; messaggio: string; mancanti?: string[] };

export const MESSAGGI: Record<CodiceAnteprima, { stato: 404 | 409 | 422; testo: string }> = {
  flusso_non_attivo: { stato: 409, testo: 'Il flusso proforme è spento o non configurato (Impostazioni > Variabili).' },
  non_in_elenco: { stato: 404, testo: 'Questa proforma non è tra quelle da approvare: aggiorna l’elenco.' },
  non_piu_da_approvare: { stato: 409, testo: 'Il progetto non risulta più da approvare in ClickUp (casella tolta o proforma già creata): aggiorna l’elenco.' },
  studio_incompleto: { stato: 409, testo: 'I dati dello studio non sono completi: compilali in Impostazioni > Fatturazione.' },
  firmato_per_mancante: { stato: 422, testo: 'Nel progetto il campo «Firmato per» è vuoto o zero: compilalo in ClickUp e riprova.' },
  valorepf_campo_mancante: { stato: 422, testo: 'La lista non ha il campo «valorepf» (o ce n’è più d’uno): controllalo in ClickUp.' },
  valorepf_mancante: { stato: 422, testo: 'Nel progetto «valorepf» è vuoto, zero o non leggibile: controllalo in ClickUp.' },
  totali_non_leggibili: { stato: 422, testo: 'Preventivo, Sconto appl., Extra o spese: campo mancante nella lista o valore non numerico. Controlla in ClickUp.' },
  campi_sottotask_non_letti: { stato: 422, testo: 'ClickUp non ha mandato i campi di una sottotask: non si può sapere se ha «Firmato per», quindi non si genera l’anteprima.' },
  troppe_sottotask: { stato: 422, testo: `Il progetto ha troppe sottotask (massimo ${MAX_SOTTOTASK_LIVELLO2}): non si genera l’anteprima.` },
  cliente_non_leggibile: { stato: 422, testo: 'La scheda del cliente collegata al progetto non si legge (non trovata o non nella lista CLIENTI).' },
  cliente_campi_non_affidabili: { stato: 422, testo: 'Nella lista CLIENTI mancano, o sono ambigui, campi necessari (Azienda, P.iva, Indirizzo): controlla la lista in ClickUp.' },
};

/** Problemi dei dati (non della richiesta): vanno anche nel centro avvisi, con il solo id della task. */
export const DA_AVVISARE = new Set<CodiceAnteprima>(['firmato_per_mancante', 'valorepf_campo_mancante', 'valorepf_mancante', 'totali_non_leggibili', 'campi_sottotask_non_letti', 'troppe_sottotask', 'cliente_non_leggibile', 'cliente_campi_non_affidabili']);

export interface DepsAnteprima {
  portale: PortaleClickUp;
  /** Lettura dell'elenco da approvare (nell'API: `fonteDaPortale(portale, { conNomeCliente: false })`, senza schede cliente). */
  fonte: FonteProforme;
  pool: Interrogabile;
  cfg: Pick<Config, 'proforme' | 'crm'>;
  notif: Pick<Notificatore, 'anomalia'>;
  /** Per le prove. */
  ora?: () => Date;
  /** Chiave dell'impronta di ciò che si vede (la stessa di ContestoEmissione): senza, l'anteprima non la dà. */
  chiave?: Buffer;
  /** Solo conteggi e codici: mai nomi o importi. */
  log?: LogRighe;
  /** Copie cifrate delle anteprime per utente e progetto: senza, si rigenera sempre. Approva non le usa mai. */
  memoria?: MemoriaAnteprime;
}

/**
 * Impronta HMAC degli ingressi del documento, senza numero, data e nonce: Approva la ricalcola sui dati appena letti e, se è diversa da quella
 * dell'anteprima, non consuma nessun numero. Non si può risalire al contenuto senza la chiave.
 */
export function improntaAnteprima(chiave: Buffer, studio: StudioLetto, cliente: ClienteProforma, righe: RigaProforma[], totali: TotaliProforma): string {
  return createHmac('sha256', chiave).update('anteprima-proforma-v1\0').update(JSON.stringify([studio.dati, studio.logo, cliente, righe, totali])).digest('base64url');
}

export const AVVISO_SOMMA = 'La somma delle righe non coincide con il «Firmato per» del progetto.';

const rifiuta = (codice: CodiceAnteprima, mancanti?: string[]): EsitoAnteprima => ({ ok: false, stato: MESSAGGI[codice].stato, codice, messaggio: MESSAGGI[codice].testo, ...(mancanti ? { mancanti } : {}) });
export const testoCampo = (v: string | string[] | null | undefined): string => (typeof v === 'string' ? v.trim() : '');

/** Dati del cliente dalla scheda in CLIENTI (letta al momento). Lancia ProblemaCliente se la scheda o i campi non sono affidabili. */
export class ProblemaCliente extends Error {
  constructor(readonly codice: 'cliente_non_leggibile' | 'cliente_campi_non_affidabili') {
    super(codice);
  }
}
const CAMPI_CLIENTE: ChiaveCampoCliente[] = ['azienda', 'partitaIva', 'codiceFiscale', 'indirizzo', 'sdi', 'pec', 'telefono'];
/** Senza questi la scheda non si legge: il documento mostrerebbe un cliente senza ragione sociale, sede o P.IVA solo perché un campo è stato rinominato. */
const CAMPI_CLIENTE_NECESSARI: ChiaveCampoCliente[] = ['azienda', 'partitaIva', 'indirizzo'];

/** Scheda cliente letta al momento: i dati del documento e l'email di lavoro (solo se richiesta: serve all'approvazione, non all'anteprima). */
export interface SchedaCliente {
  cliente: ClienteProforma;
  /** Email di lavoro della scheda ('' se vuota); solo con `conEmail`. Mai salvata (#110). */
  email: string;
}

/**
 * Scheda cliente da CLIENTI, letta senza cache. Con `conEmail` anche il campo "email lavoro" è necessario: se non è affidabile (mancante, ambiguo, di tipo
 * inatteso) la scheda non è affidabile (fail closed). Lancia ProblemaCliente.
 */
export async function leggiCliente(portale: PortaleClickUp, crm: Config['crm'], clienteId: string, opz: { conEmail?: boolean } = {}): Promise<SchedaCliente> {
  if (!crm?.clientiListId) throw new ProblemaCliente('cliente_non_leggibile');
  const voluti: ChiaveCampoCliente[] = opz.conEmail ? [...CAMPI_CLIENTE, 'email'] : CAMPI_CLIENTE;
  const necessari: ChiaveCampoCliente[] = opz.conEmail ? [...CAMPI_CLIENTE_NECESSARI, 'email'] : CAMPI_CLIENTE_NECESSARI;
  // Campi e scheda si leggono insieme; l'ordine degli errori resta quello di prima: prima i campi.
  const lettiCampi = presto(scopriCampiCliente(portale, crm));
  const lettaScheda = presto(portale.taskDiretta(clienteId));
  const { ids, scartati } = campiClienteAffidabili(await lettiCampi(), voluti);
  if (scartati.some((s) => necessari.includes(s.campo))) throw new ProblemaCliente('cliente_campi_non_affidabili');
  let scheda: TaskDettaglio;
  try {
    scheda = await lettaScheda();
  } catch (e) {
    if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && e.status !== 429) throw new ProblemaCliente('cliente_non_leggibile');
    throw e;
  }
  if (scheda.lista !== crm.clientiListId || scheda.archiviata) throw new ProblemaCliente('cliente_non_leggibile');
  const v = (k: ChiaveCampoCliente) => (ids[k] ? testoCampo(scheda.campi[ids[k]!]) : '');
  return {
    cliente: {
      // La ragione sociale è il campo Azienda; se è vuoto (cliente persona) si usa il titolo della scheda.
      ragioneSociale: v('azienda') || scheda.nome.trim(),
      indirizzo: v('indirizzo'),
      piva: v('partitaIva'),
      cf: v('codiceFiscale'),
      sdi: v('sdi'),
      pec: v('pec'),
      telefono: v('telefono'),
    },
    email: opz.conEmail ? v('email') : '',
  };
}

export interface LogRighe {
  info?(o: object, msg: string): void;
}

/** Perché una sottotask di 2° livello si rilegge da sola (nel log solo il codice). */
type MotivoSingola = 'altra_lista' | 'assente' | 'diversa' | 'campi_vuoti' | 'descrizione_assente' | 'figli_diversi' | 'ordine_incerto';
/** Perché la lettura della lista non si usa affatto e si rileggono tutte. */
type MotivoLista = 'lista_non_leggibile' | 'forma_inattesa' | 'troppe_pagine' | 'stato_done_assente' | 'senza_riscontro' | 'lista_incompleta' | 'lista_diversa';

/** La sottotask com'è nel progetto (`p`) e nella lettura della lista (`t`) è la stessa, con i campi che contano e la descrizione. */
function confronta(p: TaskCrm, t: SottotaskLetta | undefined, idFirmato: string | undefined): MotivoSingola | undefined {
  if (!t) return 'assente';
  if (t.parent !== p.parent || t.archiviata || p.archiviata) return 'diversa';
  if (Object.keys(p.campi).length === 0 || Object.keys(t.campi).length === 0) return 'campi_vuoti';
  const firmato = (x: TaskCrm) => JSON.stringify((idFirmato ? x.campi[idFirmato] : null) ?? null);
  if (firmato(p) !== firmato(t) || normNome(p.stato.nome) !== normNome(t.stato.nome)) return 'diversa';
  if (!t.conDescrizione) return 'descrizione_assente';
  return undefined;
}

type Criterio = { di: (t: TaskCrm) => number | undefined; verso: 1 | -1 };
const CRITERI: Criterio[] = [(t: TaskCrm) => t.creata?.getTime(), (t: TaskCrm) => t.posizione].flatMap((di) => [{ di, verso: 1 as const }, { di, verso: -1 as const }]);
const inOrdine = (v: TaskCrm[], c: Criterio): boolean => v.every((t, i) => c.di(t) !== undefined && (i === 0 || (c.di(t)! - c.di(v[i - 1]!)!) * c.verso >= 0));

/**
 * I figli di una sottotask nell'ordine in cui li darebbe la sua lettura singola. La lista li manda in un altro ordine: si usa il criterio (creazione o posizione,
 * nei due versi) che riproduce l'ordine del 2° livello nella GET del progetto. Se non si capisce quale, `undefined`: quella sottotask si rilegge da sola.
 */
function ordinaFigli<T extends TaskCrm>(figli: T[], secondoLivello: TaskCrm[]): T[] | undefined {
  if (figli.length < 2) return figli;
  const ordini = CRITERI.filter((c) => inOrdine(secondoLivello, c) && new Set(figli.map(c.di)).size === figli.length && figli.every((f) => c.di(f) !== undefined)).map((c) =>
    [...figli].sort((a, b) => (c.di(a)! - c.di(b)!) * c.verso),
  );
  const primo = ordini[0];
  return primo && ordini.every((o) => o.every((t, i) => t.id === primo[i]!.id)) ? primo : undefined;
}

/** La sottotask di 2° livello `c` costruita dal progetto (importi e stato) e dalla lista (descrizioni e figli), oppure il motivo per cui no. */
function daLista(progetto: TaskDettaglio, c: TaskCrm, lista: SottotaskLetta[], secondoLivello: TaskCrm[], idFirmato: string | undefined): Livello2 | MotivoSingola {
  // Spostata in un'altra lista: lì stanno anche i suoi figli.
  if (c.lista && c.lista !== progetto.lista) return 'altra_lista';
  // Una madre non "done" non dà righe: di lei contano solo i figli (la regola vale riga per riga, #193).
  let propria: SottotaskLetta | undefined;
  if (eDone(c)) {
    propria = lista.find((t) => t.id === c.id);
    const motivo = confronta(c, propria, idFirmato);
    if (motivo) return motivo;
  }
  let figli = lista.filter((t) => t.parent === c.id && !t.archiviata && eDone(t));
  const inP = progetto.sottotask.filter((f) => f.parent === c.id && !f.archiviata);
  if (inP.length > 0) {
    // La GET del progetto porta anche loro: devono coincidere, e vale il suo ordine.
    const perId = new Map(figli.map((f) => [f.id, f]));
    const fatti = inP.filter(eDone);
    if (fatti.length !== figli.length || fatti.some((f) => confronta(f, perId.get(f.id), idFirmato))) return 'figli_diversi';
    figli = fatti.map((f) => perId.get(f.id)!);
  } else {
    // Senza il campo "Firmato per" tra quelli mandati non si può sapere se la riga c'è.
    if (figli.some((f) => !idFirmato || !(idFirmato in f.campi))) return 'campi_vuoti';
    if (figli.some((f) => !f.conDescrizione)) return 'descrizione_assente';
    const ordinati = ordinaFigli(figli, secondoLivello);
    if (!ordinati) return 'ordine_incerto';
    figli = ordinati;
  }
  return { task: { ...c, descrizione: propria?.descrizione ?? '', lista: progetto.lista, archiviata: false, sottotask: [] }, figli };
}

/**
 * La lista intera (tutti i livelli, solo "done"), se ci si può fidare: le sottotask "done" di 2° livello del progetto ci sono tutte (e almeno una, per
 * riscontro) e non ce ne sono che la GET del progetto non conosce. I guasti di ClickUp risalgono: mai righe parziali.
 */
async function leggiListaDone(portale: PortaleClickUp, progetto: TaskDettaglio, secondoLivello: TaskCrm[]): Promise<SottotaskLetta[] | MotivoLista> {
  const idLista = progetto.lista;
  if (!idLista) return 'lista_non_leggibile';
  const fatte = secondoLivello.filter((c) => eDone(c) && (!c.lista || c.lista === idLista));
  // Senza nessuna "done" di 2° livello non c'è modo di sapere se la lista è completa.
  if (fatte.length === 0) return 'senza_riscontro';
  let lista: SottotaskLetta[];
  try {
    const stato = (await portale.statiLista(idLista)).find((s) => normNome(s.nome) === 'done')?.nome;
    if (stato === undefined) return 'stato_done_assente';
    lista = await portale.sottotaskLista(idLista, stato);
  } catch (e) {
    // Un rifiuto o una forma inattesa: si legge tutto una per una. ClickUp che non risponde è un errore, non un ripiego.
    if (!(e instanceof ErroreClickUp) || clickUpNonDisponibile(e)) throw e;
    return e instanceof ErroreListaInaffidabile ? e.codice : 'lista_non_leggibile';
  }
  const presenti = new Set(lista.map((t) => t.id));
  if (fatte.some((c) => !presenti.has(c.id))) return 'lista_incompleta';
  const noteFatte = new Set(secondoLivello.filter(eDone).map((c) => c.id));
  if (lista.some((t) => t.parent === progetto.id && !t.archiviata && eDone(t) && !noteFatte.has(t.id))) return 'lista_diversa';
  return lista;
}

/** Ciò che si vede già dal progetto, prima di leggere altro (sottotask e cliente): totali leggibili e sottotask entro il tetto. */
export function controllaProgetto(progetto: TaskDettaglio, { ids, doppi }: Pick<CampiProgetto, 'ids' | 'doppi'>): TaskCrm[] {
  totaliProgetto(progetto, ids, doppi);
  const sotto = sottotaskSecondoLivello(progetto);
  if (sotto.length > MAX_SOTTOTASK_LIVELLO2) throw new ProblemaProforma('troppe_sottotask');
  return sotto;
}

/** Una sottotask di 2° livello letta da sola (descrizione, campi e figli propri); archiviata = niente. */
async function leggiSingola(portale: PortaleClickUp, progetto: TaskDettaglio, id: string): Promise<Livello2 | undefined> {
  const task = await portale.taskDiretta(id);
  return task.archiviata ? undefined : { task, figli: figliDiretti(progetto, task) };
}
const soloPresenti = (v: (Livello2 | undefined)[]): Livello2[] => v.filter((x): x is Livello2 => x !== undefined);

/** Righe e totali con le sole letture singole, senza la lista: quelle che decidono il documento emesso, e il ripiego dell'anteprima. */
export async function leggiRigheSingole(portale: PortaleClickUp, progetto: TaskDettaglio, campi: Pick<CampiProgetto, 'ids' | 'doppi'>): Promise<RisultatoRighe> {
  const sotto = controllaProgetto(progetto, campi);
  const lette = await aGruppi(sotto, PARALLELE.interattiva, (c) => leggiSingola(portale, progetto, c.id));
  return righeETotali(progetto, soloPresenti(lette), campi.ids, campi.doppi);
}

/**
 * Righe e totali del progetto. La GET del progetto dà il 2° livello (ordine e campi); dalla lettura della lista intera vengono le descrizioni e il 3° livello.
 * Una sottotask che non torna si rilegge da sola; se la lista non è affidabile si rileggono tutte. Nessuna cache.
 * Lancia ProblemaProforma (fail closed, #105.4); i guasti di ClickUp risalgono come eccezioni.
 */
export async function leggiRighe(portale: PortaleClickUp, progetto: TaskDettaglio, { ids, doppi }: Pick<CampiProgetto, 'ids' | 'doppi'>, log?: LogRighe): Promise<RisultatoRighe> {
  const sotto = controllaProgetto(progetto, { ids, doppi });
  const lista = sotto.length > 0 ? await leggiListaDone(portale, progetto, sotto) : [];
  const singole: Partial<Record<MotivoSingola | MotivoLista, number>> = {};
  // Le riletture singole vanno a gruppi (quante ClickUp ne porta insieme), senza cambiare l'ordine delle righe.
  const lette = await aGruppi(sotto, PARALLELE.interattiva, async (c): Promise<Livello2 | undefined> => {
    const r = typeof lista === 'string' ? lista : daLista(progetto, c, lista, sotto, ids.firmatoPer);
    if (typeof r !== 'string') return r;
    singole[r] = (singole[r] ?? 0) + 1;
    return leggiSingola(portale, progetto, c.id);
  });
  if (Object.keys(singole).length > 0) log?.info?.({ evento: 'proforma_sottotask_singole', singole }, 'proforma: sottotask rilette una per una');
  return righeETotali(progetto, soloPresenti(lette), ids, doppi);
}

/**
 * Genera l'HTML dell'anteprima. I guasti di ClickUp (502, coda piena) risalgono come eccezioni (li traduce il gestore degli errori del servizio); i problemi
 * dei dati tornano come esito con codice e messaggio, e quelli dei dati vanno anche nel centro avvisi.
 * Con `memoria` e `sub` la stessa anteprima si riapre senza rigenerarla, dopo una sola lettura fresca del progetto.
 */
export async function anteprimaProforma(deps: DepsAnteprima, taskId: string, o: { nonce?: string; sub?: string } = {}): Promise<EsitoAnteprima> {
  const { portale, cfg } = deps;
  const ora = deps.ora ?? (() => new Date());
  if (!cfg.proforme.attivo || cfg.proforme.liste.length === 0) return rifiuta('flusso_non_attivo');

  // Dati dello studio: senza, niente da leggere da ClickUp.
  const studio = await leggiStudio(deps.pool);
  if (!studio.completo) return rifiuta('studio_incompleto', studio.mancanti.map((k) => ETICHETTE_STUDIO[k]));

  // La copia vale solo con un nonce da rimettere in ogni risposta.
  const memoria = o.sub && o.nonce ? deps.memoria : undefined;
  const giorno = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(ora());
  const studioAdesso = memoria ? firmaStudio(studio) : '';
  const conNonce = (html: string, segno: string) => html.replaceAll(segno, o.nonce!);
  let giaLetto: TaskDettaglio | undefined;
  const copia = memoria?.leggi(o.sub!, taskId);
  if (memoria && copia) {
    segnaFase('controllo_copia');
    if (copia.studio === studioAdesso && copia.giorno === giorno) {
      try {
        giaLetto = await portale.taskDiretta(taskId);
      } catch (e) {
        // Un progetto che non si legge più (4xx) passa dai controlli normali; un guasto risale.
        if (!(e instanceof ErroreClickUp) || e.status === 429 || e.status < 400 || e.status >= 500) throw e;
      }
      const p = giaLetto;
      const ancora = p && cfg.proforme.liste.some((l) => l.lista === p.lista) && !p.parent && !p.archiviata && selezionaProgetti([p], copia.campi)[0] && firmaProgetto(p) === copia.progetto;
      if (ancora) {
        return { ok: true, memoria: true, html: conNonce(copia.html, copia.segno), ...(copia.avviso ? { avviso: copia.avviso } : {}), ...(copia.impronta ? { impronta: copia.impronta } : {}) };
      }
    }
    memoria.togli(taskId, o.sub);
  }

  // 1. Deve essere nell'elenco da approvare (stessa lettura della pagina, dalla cache di 3 minuti). Il progetto si legge intanto.
  segnaFase('elenco_progetto');
  const lettoProgetto = presto(giaLetto ? Promise.resolve(giaLetto) : portale.taskDiretta(taskId));
  const elenco = await leggiProformeDaApprovare(deps.fonte, cfg.proforme.liste);
  const voce = elenco.proforme.find((p) => p.task_id === taskId);
  const lista = voce ? cfg.proforme.liste.find((l) => l.attivita === voce.attivita) : undefined;
  if (!voce || !lista) return rifiuta('non_in_elenco');
  const campi = scopriCampiProgetto(await portale.campiLista(lista.lista));
  const { ids } = campi;

  const segnala = (codice: CodiceAnteprima): EsitoAnteprima => {
    if (DA_AVVISARE.has(codice)) deps.notif.anomalia('proforma_anteprima_bloccata', { codice, task: taskId, attivita: lista.attivita });
    return rifiuta(codice);
  };

  // 2. Il progetto adesso, non dalla cache: la casella potrebbe essere stata tolta da pochi secondi.
  const progetto = await lettoProgetto();
  const ammesso = selezionaProgetti([progetto], ids)[0];
  if (!ammesso) return rifiuta('non_piu_da_approvare');

  try {
    // 3. Sottotask di 2° livello, righe dalle "done", totale da valorepf; 4. intanto il cliente dalla sua scheda.
    segnaFase('righe_cliente');
    controllaProgetto(progetto, campi);
    const [{ righe, totali, sommaNonCoincide }, { cliente }] = await insieme([deps.memoria?.autorevole(taskId) ? leggiRigheSingole(portale, progetto, campi) : leggiRighe(portale, progetto, campi, deps.log), leggiCliente(portale, cfg.crm, ammesso.clienteId)]);
    segnaFase('html');
    const segno = memoria ? segnaposto() : '';
    const html = htmlProforma({ studio: studio.dati, logo: studio.logo, cliente, righe, totali, numero: voce.numero, anteprima: true, data: ora() }, { nonce: memoria ? segno : o.nonce });
    const impronta = deps.chiave ? improntaAnteprima(deps.chiave, studio, cliente, righe, totali) : undefined;
    const avviso = sommaNonCoincide ? AVVISO_SOMMA : undefined;
    memoria?.metti(o.sub!, taskId, { html, segno, avviso, impronta, progetto: firmaProgetto(progetto), studio: studioAdesso, giorno, campi: ids });
    return { ok: true, html: memoria ? conNonce(html, segno) : html, ...(avviso ? { avviso } : {}), ...(impronta ? { impronta } : {}) };
  } catch (e) {
    if (e instanceof ProblemaProforma || e instanceof ProblemaCliente) return segnala(e.codice);
    throw e;
  }
}

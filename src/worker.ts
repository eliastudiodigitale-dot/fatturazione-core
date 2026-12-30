import type { FastifyBaseLogger } from 'fastify';
import { mezzanotteRoma } from './api-crm.js';
import type pg from 'pg';
import { tipoLista, type Config, type CrmConfig, type Tipo } from './config.js';
import { LOCK_CLICKUP } from './db.js';
import { provaLockDocumento } from './lock-documento.js';
import { businessDiAttivita, erroreDefinitivo, norm, opzionePerNome } from './business-clickup.js';
import { campiFacoltativiVerificati, campiNumerazioneAssenti, scopriCampoClienteDocumenti } from './clickup-campi.js';
import { cercaOCreaCliente } from './clienti-pagamenti.js';
import { chiaveDocumento, contieneChiave, ErroreClickUp, type CampoLista, type ClickUpApi, type NuovaTask, type ValoreCampo } from './clickup.js';
import { aggiornaTask, cambiaStato, type Documento } from './documenti.js';
import { STATI_COMPLETATO } from './fattura-sdi.js';
import { significato } from './storico-clickup.js';
import type { Notificatore } from './notifiche.js';
import { ArchivioTransito, transitoProcesso, type DatiDocumento } from './transito.js';
import { rileggiDatiStripe, type StripeApi } from './stripe.js';
import { rileggiDatiGc, type GcApi } from './gocardless.js';

export const FONTI_INTERNE = ['clickup', 'dashboard'];
export const FONTI_ESTERNE = ['stripe', 'gocardless'];

export interface DepsWorker {
  pool: pg.Pool;
  api: ClickUpApi;
  cfg: NonNullable<Config['clickup']>;
  log: FastifyBaseLogger;
  notif: Notificatore;
  /** Archivio in RAM di cliente e righe (#81); se manca si usa quello del processo. */
  transito?: ArchivioTransito;
  /** Per rileggere cliente e righe dei documenti Stripe e GoCardless quando l'archivio non li ha più (riavvio, scadenza). */
  stripe?: StripeApi;
  gc?: GcApi;
  /** Lista CLIENTI e campi (#42, #67): senza, i pagamenti Stripe e GoCardless non cercano né creano la scheda cliente (#111.5). */
  crm?: CrmConfig;
}

/** Esegue `fn` solo se nessun altro worker/riconciliazione sta lavorando su ClickUp. Il lock cade con la connessione. */
export async function conLockClickUp<T>(pool: pg.Pool, fn: () => Promise<T>): Promise<T | 'occupato'> {
  const c = await pool.connect();
  let preso = false;
  try {
    preso = Boolean((await c.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_CLICKUP])).rows[0]?.ok);
    if (!preso) return 'occupato';
    return await fn();
  } finally {
    if (preso) await c.query('SELECT pg_advisory_unlock($1)', [LOCK_CLICKUP]).catch(() => undefined);
    c.release();
  }
}

function listaPer(d: Documento, cfg: DepsWorker['cfg']): string {
  const daFonte = (d.payload.dati_fonte as { clickup?: { list_id_documenti?: string } } | undefined)?.clickup?.list_id_documenti;
  return daFonte ?? cfg.listId[tipoLista(d.tipo)];
}

function euro(n: number) {
  return n.toFixed(2).replace('.', ',');
}

// Riesportata: i test e lo script Business la confrontano con questa (la logica sta in src/business-clickup.ts).
export { opzionePerNome };

const METODO_PER_FONTE: Record<string, string[]> = { stripe: ['stripe', 'carta'], gocardless: ['gocardless', 'sepa', 'addebito'] };

/** Campo "Business" di una lista e voce dell'attività scelta (id dell'opzione): si trovano per nome, senza variabili (#86). */
export interface ScelteBusiness {
  campoId: string;
  opzioneId: string;
}

export interface OpzioniTask {
  campiLista?: CampoLista[];
  /** Cliente e righe dall'archivio in RAM o riletti dalla fonte; assenti = task minima (solo numero, totale, data, attività). */
  dati?: DatiDocumento;
  business?: ScelteBusiness;
  /** Stato della lista in cui nasce la task; assente: quello iniziale. */
  stato?: string;
}

/** Una colonna `date` come AAAA-MM-GG: pg la legge come Date a mezzanotte locale, quindi valgono i componenti locali. */
const giornoDb = (g: Date | string): string =>
  typeof g === 'string' ? g.slice(0, 10) : `${g.getFullYear()}-${String(g.getMonth() + 1).padStart(2, '0')}-${String(g.getDate()).padStart(2, '0')}`;

export function taskDaDocumento(d: Documento, cfg: DepsWorker['cfg'], o: OpzioniTask = {}): NuovaTask {
  const etichetta: Record<Tipo, string> = { fattura: 'Fattura', proforma: 'Proforma', nota_credito: 'Nota di credito' };
  const dati = o.dati;
  const campiLista = o.campiLista ?? [];
  // Il totale è quello del DB (colonna `totale`, #74); le righe, se ci sono, solo in descrizione.
  const totale = Number(d.totale);
  const cliente = (dati?.cliente ?? {}) as { nome?: unknown; ragione_sociale?: unknown; email?: unknown };
  const nomeCliente = dati ? String(cliente.ragione_sociale ?? cliente.nome ?? '') : '';
  const descrizione = [
    `**${etichetta[d.tipo]} ${d.numero}/${d.anno}** del ${new Date(d.data_riserva).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome' })}`,
    nomeCliente ? `Cliente: ${nomeCliente}` : '',
    '',
    ...(dati?.righe ?? []).map((r) => `- ${r.descrizione}: € ${euro(r.importo)}`),
    '',
    `Totale: € ${euro(totale)}`,
    `Rif.: ${d.ref}`,
  ].filter((x, i, a) => x !== '' || a[i - 1] !== '');
  const c = cfg.campi;
  const quando = new Date(d.data_riserva).getTime();
  const campi: NuovaTask['campi'] = [{ id: c.chiave, value: chiaveDocumento(d.tipo, d.anno, d.numero) }];
  const metti = (id: string | undefined, value: NuovaTask['campi'][number]['value'] | undefined, data = false) => {
    if (id && value !== undefined && value !== '') campi.push(data ? { id, value, value_options: { time: false } } : { id, value });
  };
  metti(c.anno, d.anno);
  metti(c.numero[d.tipo], d.numero);
  metti(c.flag[d.tipo], true);
  metti(c.totale[d.tipo], totale);
  metti(c.dataDocumento, quando, true);
  if (d.tipo === 'fattura') metti(c.dataFattura, quando, true);
  metti(c.ragione, nomeCliente || undefined);
  if (typeof cliente.email === 'string') metti(c.email, cliente.email);
  if (c.rata && d.payload.rata && d.payload.rata !== 'unica') metti(c.rata, d.payload.rata);
  // Pagamenti già incassati (Stripe, GoCardless): la task nasce pagata.
  if (d.fonte === 'stripe' || d.fonte === 'gocardless') {
    metti(c.pagata, true);
    // Il giorno dell'incasso, non quello della riserva del numero; senza incasso registrato resta la data del documento.
    metti(c.dataIncasso, d.data_pagamento ? mezzanotteRoma(giornoDb(d.data_pagamento)).getTime() : quando, true);
  }
  // Attività (#67, #80): campo a tendina "Business". Il campo AREA classifica il cliente, non l'attività: non si scrive qui.
  if (o.business) metti(o.business.campoId, o.business.opzioneId);
  if (c.metodo && METODO_PER_FONTE[d.fonte]) metti(c.metodo, opzionePerNome(campiLista.find((x) => x.id === c.metodo), METODO_PER_FONTE[d.fonte]!));
  // Stesso nome che usa il flusso n8n di Elia ("F-<progetto>-<anno>") quando il progetto è noto.
  // La nota di credito (task minima, mai dal giro del worker: la crea src/nota-credito.ts) ha il nome "NC-<numero>-<anno>" (#132).
  const nome =
    d.tipo === 'nota_credito' ? `NC-${d.numero}-${d.anno}` : dati?.nomeProgetto ? `F-${dati.nomeProgetto}-${d.anno}` : `${etichetta[d.tipo]} ${d.numero}/${d.anno}${nomeCliente ? ` - ${nomeCliente}` : ''}`;
  return { nome, descrizione: descrizione.join('\n'), campi, ...(o.stato ? { stato: o.stato } : {}) };
}

/** Anomalie del campo Business: una sola volta per (lista, attività) e per notificatore, non a ogni documento. */
const anomalieBusinessViste = new WeakMap<object, Set<string>>();
function unaVolta(notif: Notificatore, chiave: string): boolean {
  const viste = anomalieBusinessViste.get(notif) ?? anomalieBusinessViste.set(notif, new Set()).get(notif)!;
  if (viste.has(chiave)) return false;
  viste.add(chiave);
  return true;
}

/**
 * Gli id configurati contro i campi veri della lista dei documenti (#192, una lettura in cache). Manca un campo della numerazione del documento: undefined e
 * avviso, non si cerca e non si scrive (#4). Manca un campo facoltativo: ripiego per nome o campo saltato, con un avviso.
 */
function cfgVerificata(deps: DepsWorker, lista: string, d: Documento, campiLista: CampoLista[]): DepsWorker['cfg'] | undefined {
  const assenti = campiNumerazioneAssenti(campiLista, deps.cfg.campi, [tipoLista(d.tipo)]);
  if (assenti.length) {
    deps.notif.anomalia('clickup_campi_numerazione_mancanti', { ref: d.ref, dettaglio: assenti.join(', '), azione: 'controllare i campi della lista dei documenti e gli id CLICKUP_CAMPO_*' });
    return undefined;
  }
  const v = campiFacoltativiVerificati(campiLista, deps.cfg.campi);
  const nomi = [...v.ripiegati, ...v.saltati];
  if (nomi.length && unaVolta(deps.notif, `facoltativi|${lista}|${nomi.join()}`))
    deps.notif.anomalia('clickup_campo_configurato_mancante', { dettaglio: nomi.join(', '), azione: 'controllare gli id CLICKUP_CAMPO_*: usato il campo con lo stesso nome se c’è, altrimenti saltato' });
  return { ...deps.cfg, campi: v.campi };
}

/**
 * Campo "Business" della lista e voce dell'attività (#67, #80, #86): il campo si cerca per nome nei campi della lista, la voce confrontando il nome
 * dello spazio ClickUp dell'attività (l'attività è l'id dello spazio, #73) con le voci del menu. Per le etichette vecchie (n8n manda ancora l'alias) si
 * confronta l'alias stesso. Voce o campo mancanti: la task nasce lo stesso e si avvisa una sola volta; ClickUp non disponibile: l'errore sale (si ritenta).
 */
export async function sceltaBusiness(deps: DepsWorker, lista: string, d: Documento, campiLista: CampoLista[]): Promise<ScelteBusiness | undefined> {
  if (!d.business) return undefined;
  const r = await businessDiAttivita(deps.api, campiLista, d.business);
  if (r.ok) return { campoId: r.campoId, opzioneId: r.opzioneId };
  if (r.motivo === 'campo_mancante') {
    if (unaVolta(deps.notif, `campo|${lista}`)) deps.notif.anomalia('clickup_campo_business_mancante', { lista, azione: 'aggiungere il campo a tendina Business alla lista' });
    return undefined;
  }
  if (unaVolta(deps.notif, `voce|${lista}|${d.business}`))
    deps.notif.anomalia('clickup_business_voce_mancante', { lista, attivita: d.business, spazio: r.spazio, azione: 'aggiungere la voce al campo Business (o far coincidere il nome dello spazio con una voce)' });
  return undefined;
}

/** Cliente e righe di un documento: prima l'archivio in RAM, poi (Stripe, GoCardless) la rilettura dalla fonte; altrimenti nulla (task minima). */
async function datiDelDocumento(deps: DepsWorker, d: Documento): Promise<{ dati?: DatiDocumento; motivo?: string }> {
  const dati = (deps.transito ?? transitoProcesso).leggi(d.ref);
  if (dati) return { dati };
  try {
    if (d.fonte === 'stripe' && deps.stripe) {
      const r = await rileggiDatiStripe(deps.stripe, d);
      if (r) return { dati: r };
    }
    if (d.fonte === 'gocardless' && deps.gc) {
      const r = await rileggiDatiGc(deps.gc, d);
      if (r) return { dati: r };
    }
  } catch {
    return { motivo: 'rilettura_fallita' };
  }
  return { motivo: 'dati_non_piu_disponibili' };
}

const RIF_CONVERSIONE = /^dashboard\|conv:(\d+)\|fattura$/;

/**
 * Fattura nata da una proforma (#31, #83): non una task nuova, ma la task della proforma, che si trasforma (numero, flag, totale e data della fattura,
 * poi la chiave per ultima, così un'interruzione si ripete da capo). undefined se la task della proforma non c'è ancora: si riprova al giro dopo.
 */
async function usaTaskProforma(deps: DepsWorker, d: Documento, proformaId: string): Promise<string | undefined> {
  const r = await deps.pool.query<{ clickup_task_id: string | null; stato: string }>('SELECT clickup_task_id, stato FROM documenti WHERE id = $1', [proformaId]);
  const taskId = r.rows[0]?.clickup_task_id;
  if (!taskId) return undefined;
  const lista = listaPer(d, deps.cfg);
  const cfg = cfgVerificata(deps, lista, d, await deps.api.campiLista(lista));
  if (!cfg) return undefined;
  const c = cfg.campi;
  const chiave = chiaveDocumento(d.tipo, d.anno, d.numero);
  const t = await deps.api.leggiTask(taskId);
  const attuale = String(t.campi[c.chiave] ?? '');
  if (contieneChiave(attuale, chiave)) return taskId; // già trasformata
  const quando = new Date(d.data_riserva).getTime();
  const imposta = async (id: string | undefined, valore: ValoreCampo) => {
    if (id) await deps.api.impostaCampo(taskId, id, valore);
  };
  await imposta(c.numero.fattura, d.numero);
  await imposta(c.flag.fattura, true);
  await imposta(c.totale.fattura, Number(d.totale));
  // La data della fattura già scritta nella task (scelta da chi segna la fattura inviata allo SDI, #113) non si sovrascrive con quella della riserva.
  if (c.dataFattura && !t.campi[c.dataFattura]) await imposta(c.dataFattura, quando);
  await deps.api.impostaCampo(taskId, c.chiave, `${attuale} ${chiave}`.trim());
  return taskId;
}

/** Fatture nate da Stripe e GoCardless: la scheda cliente si cerca o si crea in CLIENTI (#111.5), se il CRM è configurato. */
const pagamentoDaCollegare = (deps: DepsWorker, d: Documento) => FONTI_ESTERNE.includes(d.fonte) && Boolean(deps.crm?.clientiListId);

/**
 * Cerca o crea la scheda cliente di un pagamento e la collega alla task del documento (campo cliente-rif, trovato per nome o dalla variabile: #86).
 * Non trovato in modo sicuro (campo assente o ambiguo, dati ambigui o mancanti): la task resta senza cliente e parte un avviso, il documento va avanti.
 * ClickUp non disponibile: l'errore sale e il giro dopo riprova (la ricerca si ripete, mai due schede). L'id della scheda sta solo nell'archivio in RAM (#81).
 */
async function collegaClientePagamento(deps: DepsWorker, d: Documento, lista: string, taskId: string, dati: DatiDocumento): Promise<void> {
  const campo = await scopriCampoClienteDocumenti(deps.api, lista, { sovrascrittura: deps.cfg.campi.cliente });
  if (!campo.id) {
    if (unaVolta(deps.notif, `campo_cliente|${lista}`))
      deps.notif.anomalia('pagamento_cliente_non_collegato', { ref: d.ref, fonte: d.fonte, causa: campo.ambiguo ? 'campo_cliente_ambiguo' : 'campo_cliente_mancante', azione: 'la lista dei documenti non ha un solo campo relazione verso i clienti (Cliente, Clienti o cliente-rif)' });
    return;
  }
  const r = await cercaOCreaCliente(dati, d.business, { api: deps.api, crm: deps.crm!, pool: deps.pool, notif: deps.notif, log: deps.log, ref: d.ref, fonte: d.fonte });
  if (r.esito === 'saltato') return;
  (deps.transito ?? transitoProcesso).metti(d.ref, { ...dati, clienteTaskId: r.clienteTaskId });
  try {
    await deps.api.collegaProgetto(taskId, campo.id, r.clienteTaskId);
  } catch (e) {
    // Rifiuto definitivo (4xx, 429 escluso): il documento va avanti senza cliente-rif. 5xx, 429 e rete salgono: il giro dopo ritenta (la scheda si ritrova, mai due).
    if (!erroreDefinitivo(e)) throw e;
    deps.notif.anomalia('pagamento_cliente_non_collegato', { ref: d.ref, fonte: d.fonte, causa: 'clickup_rifiutato', status: (e as ErroreClickUp).status, azione: 'ClickUp ha rifiutato il collegamento della scheda cliente alla task del documento: collegarla a mano' });
  }
}

/**
 * Fatture di Stripe e GoCardless con l'incasso registrato nel DB: in ClickUp stanno in "complete" (#205). Senza incasso (GoCardless con un trigger diverso
 * dal versamento, #26) la task nasce come le altre.
 */
const giaIncassata = (d: Documento) => d.tipo === 'fattura' && FONTI_ESTERNE.includes(d.fonte) && Boolean(d.data_pagamento);

/** Il nome che la lista ha davvero per lo stato completato (come src/fattura-sdi.ts); undefined, con un avviso, se non ne ha nessuno. */
async function statoCompletato(deps: DepsWorker, lista: string): Promise<string | undefined> {
  const stati = await deps.api.statiLista(lista);
  const nome = STATI_COMPLETATO.map((n) => stati.find((s) => norm(s.nome) === norm(n))?.nome).find((n) => n !== undefined);
  if (nome === undefined && unaVolta(deps.notif, `stato_completato|${lista}`))
    deps.notif.anomalia('clickup_stato_completato_mancante', { lista, azione: 'aggiungere alla lista lo stato complete' });
  return nome;
}

/** Proforme approvate dal portale (anche i rifacimenti `|vN`): la loro task nasce "pf inviata" e l'email resta da mandare a mano (#219). */
const RE_PROFORMA_PORTALE = /^dashboard\|pf-[A-Za-z0-9_-]{1,64}\|proforma(\|v\d{1,2})?$/;
const proformaPortale = (d: Documento) => d.tipo === 'proforma' && RE_PROFORMA_PORTALE.test(d.ref);

/** Il nome che la lista ha davvero per "pf inviata"; undefined, con un avviso, se manca (la task nasce senza stato). */
async function statoPfInviata(deps: DepsWorker, lista: string): Promise<string | undefined> {
  const nome = (await deps.api.statiLista(lista)).find((s) => norm(s.nome) === norm('pf inviata'))?.nome;
  if (nome === undefined && unaVolta(deps.notif, `stato_pf_inviata|${lista}`)) deps.notif.anomalia('proforma_stato_pf_inviata_mancante', { lista, azione: 'aggiungere alla lista lo stato pf inviata' });
  return nome;
}

/** Tentativo precedente interrotto: la task si porta a "complete" solo da uno stato non concluso, mai se annullata (o concluso-cash). */
async function completaRitrovata(deps: DepsWorker, lista: string, taskId: string): Promise<void> {
  const attuale = significato((await deps.api.leggiTask(taskId)).stato);
  if (attuale !== 'bozza' && attuale !== 'aperta' && attuale !== 'pagata') return;
  const stato = await statoCompletato(deps, lista);
  if (stato === undefined) return;
  try {
    await deps.api.aggiornaTask(taskId, { stato });
  } catch (e) {
    // Rifiuto definitivo: il documento va avanti lo stesso (il numero non si blocca); 5xx, 429 e rete salgono e il giro dopo ritenta.
    if (!erroreDefinitivo(e)) throw e;
    deps.notif.anomalia('clickup_stato_completato_mancante', { lista, task: taskId, status: (e as ErroreClickUp).status, azione: 'ClickUp ha rifiutato lo stato: completare la task a mano' });
  }
}

/**
 * Trova o crea la task del documento (mai doppioni: prima si cerca per chiave) e la collega al progetto.
 * Restituisce l'id della task, oppure undefined se ci sono doppioni (si segnala e non si tocca nulla) o se la task della proforma non c'è ancora.
 * Cliente e righe vengono dall'archivio in RAM o dalla fonte; se non ci sono più si crea una task minima e si avvisa: il numero non si blocca (#4, #6).
 */
export async function assicuraTask(deps: DepsWorker, d: Documento): Promise<string | undefined> {
  const conv = RIF_CONVERSIONE.exec(d.ref);
  if (conv && d.tipo === 'fattura') return usaTaskProforma(deps, d, conv[1]!);
  const lista = listaPer(d, deps.cfg);
  const chiave = chiaveDocumento(d.tipo, d.anno, d.numero);
  const campiLista = await deps.api.campiLista(lista);
  const cfg = cfgVerificata(deps, lista, d, campiLista);
  if (!cfg) return undefined;
  const trovate = await deps.api.cercaPerChiave(lista, chiave);
  if (trovate.length > 1) {
    deps.notif.anomalia('clickup_task_doppie', { chiave, task: trovate.join(',') });
    return undefined;
  }
  let id = trovate[0];
  let dati: DatiDocumento | undefined;
  if (id) {
    if (giaIncassata(d)) await completaRitrovata(deps, lista, id);
    // Task già creata (conferma persa, riconciliazione): cliente e righe non servono, a meno del collegamento alla scheda cliente, che sta solo in RAM.
    dati = (deps.transito ?? transitoProcesso).leggi(d.ref);
    if (!dati && cfg.campi.cliente && d.fonte === 'clickup')
      deps.notif.anomalia('documento_cliente_non_collegato', { ref: d.ref, azione: 'dati in RAM non più disponibili (riavvio o scadenza): collegare a mano la scheda cliente in ClickUp' });
    // Pagamenti: dopo un riavvio i dati del cliente si rileggono dalla fonte, così la scheda si ritrova (o si collega) senza crearne un'altra.
    if (!dati && pagamentoDaCollegare(deps, d)) {
      const letto = await datiDelDocumento(deps, d);
      dati = letto.dati;
      if (!dati) deps.notif.anomalia('documento_cliente_non_collegato', { ref: d.ref, azione: 'dati del cliente non più disponibili: collegare a mano la scheda cliente in ClickUp' });
    }
  } else {
    const letto = await datiDelDocumento(deps, d);
    dati = letto.dati;
    const business = await sceltaBusiness(deps, lista, d, campiLista);
    if (!dati) deps.notif.anomalia('documento_task_minima', { ref: d.ref, motivo: letto.motivo ?? 'dati_non_piu_disponibili', azione: 'la task non ha cliente né righe: completarla a mano in ClickUp' });
    // Solo per un documento ancora da creare: una task rigenerata più tardi non torna "pf inviata".
    const stato = giaIncassata(d) ? await statoCompletato(deps, lista) : proformaPortale(d) && d.stato === 'riservato' ? await statoPfInviata(deps, lista) : undefined;
    id = await deps.api.creaTask(lista, taskDaDocumento(d, cfg, { campiLista, dati, business, stato }));
  }
  const ck = (d.payload.dati_fonte as { clickup?: { task_progetto_id?: string; campo_relationship_id?: string } } | undefined)?.clickup;
  const rel = ck?.campo_relationship_id ?? cfg.campi.progetto;
  if (ck?.task_progetto_id && rel) await deps.api.collegaProgetto(id, rel, ck.task_progetto_id);
  if (dati?.clienteTaskId && cfg.campi.cliente) await deps.api.collegaProgetto(id, cfg.campi.cliente, dati.clienteTaskId);
  else if (dati && pagamentoDaCollegare(deps, d)) await collegaClientePagamento({ ...deps, cfg }, d, lista, id, dati);
  return id;
}

/**
 * Un giro del worker: fotografia dei documenti 'riservato' con data_riserva precedente all'avvio del giro. Le note di credito sono escluse: la loro task ha campi
 * e relazioni che conosce solo src/nota-credito.ts (campi per nome, nota-fatt, cliente-rif), quindi se un'emissione resta a metà si riprende da lì, con lo stesso numero.
 * Se ClickUp fallisce ci si ferma: i documenti restano 'riservato' e il giro dopo li riprende con lo stesso numero.
 */
export async function giroWorker(deps: DepsWorker, fonti: string[], attesaClickupMin = 0): Promise<{ creati: number } | 'occupato'> {
  return conLockClickUp(deps.pool, async () => {
    const r = await deps.pool.query<Documento>(
      `SELECT * FROM documenti WHERE stato = 'riservato' AND data_riserva < now() AND fonte = ANY($1)
         AND tipo <> 'nota_credito'
         AND (fonte <> 'clickup' OR data_riserva < now() - make_interval(mins => $2))
       ORDER BY anno, tipo, numero`,
      [fonti, attesaClickupMin],
    );
    let creati = 0;
    for (const d of r.rows) {
      // Un solo lavoro alla volta su un documento (#110): se l'approvazione dal portale sta creando la task di questo ref, lo si lascia a lei; se non finisce
      // (ClickUp giù, crash) il lock cade e lo riprende il giro dopo, con lo stesso numero. Nessun doppione: oltre al lock, assicuraTask cerca prima per chiave.
      let lock: Awaited<ReturnType<typeof provaLockDocumento>>;
      try {
        lock = await provaLockDocumento(deps.pool, d.ref);
      } catch (e) {
        // Un guasto nel prendere il lock di QUESTO documento (connessione, DB) salta solo lui: il giro dopo ci riprova.
        deps.log.error({ ref: d.ref, err: (e as Error).message }, 'worker ClickUp: lock del documento non preso');
        continue;
      }
      if (!lock) continue;
      try {
        // Riletto sotto il lock: tra la fotografia del giro e il lock l'approvazione dal portale può averlo già completato.
        const ancora = await deps.pool.query(`SELECT 1 FROM documenti WHERE id = $1 AND stato = 'riservato'`, [d.id]);
        if (!ancora.rows[0]) continue;
        const id = await assicuraTask(deps, d);
        if (!id) continue;
        if (d.fonte === 'clickup' && attesaClickupMin > 0) deps.notif.anomalia('clickup_task_dal_servizio', { ref: d.ref, azione: 'il workflow n8n non ha confermato: controllare che la proforma sia stata inviata' });
        // Il worker non manda mai email: segna solo che è da mandare (Proforme da approvare, "Email da riprovare").
        await cambiaStato(deps.pool, d.ref, 'creato', { clickupTaskId: id, dettaglio: { clickup_task_id: id, ...(proformaPortale(d) ? { invio: 'previsto' } : {}) } });
        (deps.transito ?? transitoProcesso).togli(d.ref); // fine procedura: cliente e righe spariscono dalla RAM (#75, #78)
        creati++;
      } catch (e) {
        // 4xx (lista o campo sbagliato per QUESTO documento): si segnala e si passa al successivo,
        // così un documento con dati errati non blocca tutti gli altri. Rete/5xx/429: ClickUp non disponibile, ci si ferma.
        if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && e.status !== 429) {
          deps.notif.anomalia('clickup_documento_rifiutato', { ref: d.ref, status: e.status });
          continue;
        }
        deps.log.error({ ref: d.ref, err: (e as Error).message }, 'worker ClickUp: giro interrotto');
        break;
      } finally {
        await lock.rilascia();
      }
    }
    return { creati };
  });
}

/** Task sparita in ClickUp: si rigenera con lo stesso numero (mai un numero nuovo); cliente e righe, se non sono più in RAM, non ci sono: task minima. */
export async function rigeneraTask(deps: DepsWorker, d: Documento): Promise<string | undefined> {
  const id = await assicuraTask(deps, d);
  if (id && id !== d.clickup_task_id) await aggiornaTask(deps.pool, d.ref, id, { rigenerata: true, vecchia_task: d.clickup_task_id, nuova_task: id });
  if (id) (deps.transito ?? transitoProcesso).togli(d.ref);
  return id;
}

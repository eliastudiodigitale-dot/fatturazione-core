// Annullo di una proforma dal portale (#111.4, #122, #43, #9): solo owner, OTP recente, motivo da elenco chiuso e nota breve facoltativa.
//
// Passi nell'ordine:
//   1 DB (una transazione, sotto il lock del documento): stato 'annullato', motivo in note_annullo ("codice" o "codice: nota"), storico e registro delle attività
//     (nel registro il codice del motivo, MAI la nota). Una proforma già convertita in fattura non si annulla (409); le fatture non si annullano mai (#9).
//   2 ClickUp, dopo il commit: la task del documento passa a "annullata" (lo stato lo crea Elia nella lista) con un commento senza motivo
//     ("Proforma 16/2026 annullata il 16/12/2026"); sul progetto si toglie pf-creata, così rimettendo Inviapf la proforma torna "da approvare" e all'approvazione prende
//     un numero nuovo (#122, #43): la nuova versione ha un ref nuovo (`|v2`...) e una task nuova, la task annullata resta.
// Se ClickUp non risponde o rifiuta, l'annullo nel DB RESTA (il numero non torna libero) e la risposta lo dice, con un avviso senza dati nel centro avvisi.
// Ripetere la richiesta è innocuo: su una proforma già annullata non si tocca il DB e si rifà solo il passo ClickUp (stato già giusto = nessuna scrittura,
// commento già presente = nessun doppione). È anche il modo di riprovare dopo un guasto di ClickUp.
//
// Nel DB, nei log, negli avvisi e su ClickUp: solo numeri, codici e id di task; la nota (testo libero) sta solo in note_annullo, mai nel registro né nei log (#59, #97).
import type pg from 'pg';
import { scriviAudit, type VoceAudit } from './audit.js';
import { norm } from './business-clickup.js';
import { ErroreClickUp, chiaveDocumento, contieneChiave, type TaskDettaglio } from './clickup.js';
import { T_NUMERO, numeroScritto, trova } from './clickup-campi.js';
import { clickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import type { Config } from './config.js';
import { ErroreStato, perRef, refConversione, vistaLeggera, type Documento, rifiutaStorico } from './documenti.js';
import { ErroreCrm } from './crm-ops.js';
import { annullaProforma } from './emissione.js';
import { STATI_COMPLETATO, scopriCampiFattura, testoCampo } from './fattura-sdi.js';
import { conLockDocumento } from './lock-documento.js';
import type { Notificatore } from './notifiche.js';
import { oggiRoma } from './pagamenti.js';
import { numeroDocumento, refCorrente, scopriRelazioni, type Richiedente } from './proforma-approvazione.js';
import { scopriCampiProgetto, vero } from './proforme-da-approvare.js';
import type { ArchivioTransito } from './transito.js';

/** Motivi dell'annullo (#122): elenco chiuso. Il codice va nel DB e nel registro, l'etichetta sul portale. */
export const MOTIVI_ANNULLO = [
  ['errore_importi', 'Errore negli importi'],
  ['cliente_sbagliato', 'Cliente sbagliato'],
  ['lavoro_annullato', 'Lavoro annullato'],
  ['doppione', 'Doppione'],
  ['altro', 'Altro'],
] as const;
export type MotivoAnnullo = (typeof MOTIVI_ANNULLO)[number][0];
export const CODICI_MOTIVO_ANNULLO: string[] = MOTIVI_ANNULLO.map((m) => m[0]);
/** Nota facoltativa: testo libero breve. Niente nomi né dati dei clienti (lo dice il portale); resta solo in note_annullo. */
export const NOTA_ANNULLO_MAX = 200;
/** Niente caratteri di controllo (a capo compresi: è una nota su una riga). */
export const notaAnnulloValida = (t: string): boolean => t.length <= NOTA_ANNULLO_MAX && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(t);

/** Come si salva in note_annullo: "codice" oppure "codice: nota". */
export const noteAnnullo = (motivo: MotivoAnnullo, nota?: string): string => {
  const n = (nota ?? '').trim();
  return n ? `${motivo}: ${n}` : motivo;
};

/** Stato della task del documento dopo l'annullo (#122): lo crea Elia nella lista "proforme e fatture". Il confronto ignora maiuscole e punteggiatura. */
export const STATO_ANNULLATA = 'annullata';

/** Il ref di una proforma del portale ricava l'id del progetto: `dashboard|pf-<progetto>|proforma[|v<n>]`. */
const RE_REF_PF = /^dashboard\|pf-([A-Za-z0-9_-]{1,64})\|proforma(?:\|v(\d{1,2}))?$/;

export interface DepsAnnullo {
  pool: pg.Pool;
  cfg: Pick<Config, 'clickup' | 'clickupSenzaToken'>;
  notif: Pick<Notificatore, 'anomalia'>;
  /** Strato ClickUp del portale; senza (ClickUp non configurato) si annulla solo nel DB. */
  portale?: PortaleClickUp;
  transito: ArchivioTransito;
  /** Solo codici e id: mai valori. */
  log: { warn(o: object, msg: string): void };
  /** Per le prove. */
  ora?: () => Date;
}

/** Stati della task di una fattura già fatta: "completato" (lo scrive il servizio) e "complete" (stato chiuso della lista). */
const STATI_FATTURATA = STATI_COMPLETATO.map(norm);

/**
 * Prima di toccare DB o ClickUp: se sulla task c'è già una fattura (nr-fattura, casella fattura o stato completato), anche fatta a mano, la proforma non si annulla.
 * Se la task non si legge non si annulla (#4). Senza ClickUp configurato o senza task non c'è nulla da controllare.
 */
export async function rifiutaSeFatturataInClickUp(deps: Pick<DepsAnnullo, 'cfg' | 'portale' | 'log'>, d: Documento): Promise<void> {
  const cu = deps.cfg.clickup;
  const portale = deps.portale;
  if (!cu || !portale || !d.clickup_task_id) return;
  const nonLetta = (e: unknown) => {
    deps.log.warn({ evento: 'proforma_annullo_clickup', passo: 'controllo', ...(e instanceof ErroreClickUp ? { status: e.status } : {}) }, 'annullo proforma: task non letta');
    return new ErroreCrm(502, 'La task in ClickUp non si legge: proforma non annullata.', { codice: 'clickup_non_disponibile' });
  };
  let t: TaskDettaglio;
  try {
    t = await portale.taskDiretta(d.clickup_task_id);
  } catch (e) {
    // Task cancellata in ClickUp (404): non c'è nessuna fattura da proteggere; il passo ClickUp dirà `task_non_trovata`.
    if (e instanceof ErroreClickUp && e.status === 404) return;
    throw nonLetta(e);
  }
  let c: ReturnType<typeof scopriCampiFattura>;
  try {
    c = scopriCampiFattura(await portale.campiLista(t.lista ?? cu.listId.proforma), cu.campi);
  } catch (e) {
    throw nonLetta(e);
  }
  const mancanti = [...(c.numero.id ? [] : ['nr-fattura']), ...(c.flag.id ? [] : ['fattura'])];
  if (mancanti.length)
    throw new ErroreCrm(422, `Nella lista "proforme e fatture" mancano (o sono doppi) i campi ${mancanti.join(', ')}: proforma non annullata.`, { codice: 'campi_fattura_mancanti', mancanti });
  const fatturata = numeroScritto(testoCampo(t, c.numero.id)) || vero(testoCampo(t, c.flag.id)) || STATI_FATTURATA.includes(norm(t.stato.nome));
  if (fatturata) throw new ErroreCrm(409, 'In ClickUp la task ha già una fattura: la proforma non si annulla.', { codice: 'fattura_gia_in_clickup' });
}

/** La task di una proforma presa da ClickUp deve avere ancora quel numero (o la sua Chiave documento): altrimenti "annullata" finirebbe su un altro documento. */
async function rifiutaSeNonSua(deps: Pick<DepsAnnullo, 'cfg' | 'portale'>, d: Documento): Promise<void> {
  const cu = deps.cfg.clickup;
  if (!cu || !deps.portale || !d.clickup_task_id) throw new ErroreCrm(409, 'Senza la task in ClickUp la proforma non si annulla.', { codice: 'task_mancante' });
  const t = await deps.portale.taskDiretta(d.clickup_task_id);
  const id = trova(await deps.portale.campiLista(t.lista ?? cu.listId.proforma), ['nr-proforma'], T_NUMERO, cu.campi.numero.proforma).id;
  if (Number(testoCampo(t, id)) !== d.numero && !contieneChiave(testoCampo(t, cu.campi.chiave), chiaveDocumento('proforma', d.anno, d.numero)))
    throw new ErroreCrm(409, 'La task in ClickUp non porta il numero di questa proforma: non annullata.', { codice: 'task_non_corrisponde' });
}

/** Problemi del passo ClickUp (solo codici): vanno nella risposta e nell'avviso, mai valori. */
export type ProblemaAnnulloClickUp = 'stato_annullata_mancante' | 'clickup_non_disponibile' | 'task_non_trovata' | 'pf_creata_non_trovato' | 'clickup_errore';

export interface EsitoAnnullo {
  documento: ReturnType<typeof vistaLeggera>;
  /** Vero se la proforma era già annullata: il DB non è stato toccato. */
  gia_annullata: boolean;
  /** ok: task e progetto aggiornati; non_aggiornato: da riprovare (vedi `problemi`); non_applicabile: ClickUp non configurato o nessuna task per questo documento. */
  clickup: 'ok' | 'non_aggiornato' | 'non_applicabile';
  problemi: ProblemaAnnulloClickUp[];
  /** Frase pronta per il portale, solo se c'è un problema. */
  messaggio?: string;
}

const itData = (g: string): string => g.split('-').reverse().join('/');

const FRASE: Record<ProblemaAnnulloClickUp, string> = {
  stato_annullata_mancante: 'ClickUp ha rifiutato lo stato "annullata": crealo nella lista "proforme e fatture"',
  clickup_non_disponibile: 'ClickUp non risponde',
  task_non_trovata: 'la task del documento non si trova più in ClickUp',
  pf_creata_non_trovato: 'nella lista dei progetti non c’è (o è doppio) il campo pf-creata',
  clickup_errore: 'ClickUp ha dato un errore',
};

function problemaDa(e: unknown, quando: 'lettura' | 'scrittura'): ProblemaAnnulloClickUp {
  if (clickUpNonDisponibile(e)) return 'clickup_non_disponibile';
  if (e instanceof ErroreClickUp) {
    if (e.status === 404) return 'task_non_trovata';
    if (e.status === 400 && quando === 'scrittura') return 'stato_annullata_mancante';
  }
  return 'clickup_errore';
}

/** Vero se `versione` è l'ultima del progetto: la versione corrente (prima non annullata) è proprio la successiva e questa ancora non esiste nel DB. */
async function eUltimaVersione(pool: pg.Pool, progetto: string, versione: number): Promise<boolean> {
  try {
    const c = await refCorrente(pool, progetto);
    // La successiva non deve esistere: se c'è (v2 già approvata o in corso) il progetto è suo.
    return c.versione === versione + 1 && !(await perRef(pool, c.ref));
  } catch {
    return false; // versioni esaurite: nessuna "ultima"
  }
}

/**
 * Passo ClickUp, ripetibile. `ripetizione`: la proforma era già annullata, quindi un commento potrebbe esserci già (si controlla); alla prima volta si scrive e basta.
 * Non lancia mai: ogni guasto diventa un problema nella risposta (il DB è già a posto).
 */
async function aggiornaClickUp(deps: DepsAnnullo, d: Documento, ripetizione: boolean): Promise<{ problemi: ProblemaAnnulloClickUp[]; applicabile: boolean; aMano?: boolean }> {
  const cu = deps.cfg.clickup;
  const portale = deps.portale;
  if (!cu || !portale || !d.clickup_task_id) return { problemi: [], applicabile: false };
  const docId = d.clickup_task_id;
  const lista = cu.listId.proforma;
  const numero = numeroDocumento(d);
  const problemi = new Set<ProblemaAnnulloClickUp>();
  const registra = (e: unknown, quando: 'lettura' | 'scrittura', passo: string) => {
    const p = problemaDa(e, quando);
    problemi.add(p);
    deps.log.warn({ evento: 'proforma_annullo_clickup', passo, problema: p, ...(e instanceof ErroreClickUp ? { status: e.status } : {}) }, 'annullo proforma: ClickUp non aggiornato');
  };

  // 1 stato della task del documento (letto adesso, mai dalla cache): già "annullata" = niente da scrivere
  let taskEsiste = true;
  let taskDoc: TaskDettaglio | undefined;
  try {
    const t = await portale.taskDiretta(docId);
    taskDoc = t;
    if (norm(t.stato.nome) !== norm(STATO_ANNULLATA)) {
      try {
        await portale.aggiorna(docId, lista, { stato: STATO_ANNULLATA });
      } catch (e) {
        registra(e, 'scrittura', 'stato');
      }
    }
  } catch (e) {
    taskEsiste = false;
    registra(e, 'lettura', 'task');
  }

  // 2 commento, senza il motivo (#122)
  if (taskEsiste) {
    const testo = `Proforma ${numero} annullata il ${itData(oggiRoma(deps.ora?.() ?? new Date()))}`;
    try {
      let presente = false;
      if (ripetizione) presente = (await portale.commenti(docId)).valore.some((c) => c.testo.trim().startsWith(`Proforma ${numero} annullata il `));
      if (!presente) await portale.commenta(docId, testo);
    } catch (e) {
      registra(e, 'scrittura', 'commento');
    }
  }

  // 3 progetto: pf-creata si toglie, così il progetto può tornare "da approvare" con Inviapf e la nuova proforma prende un numero nuovo (#122)
  // Solo se questa è l'ultima versione: se ne esiste una successiva (annullata o approvata) il progetto non è più suo e pf-creata non si tocca (altrimenti una ripetizione
  // su una versione vecchia rovinerebbe lo stato della nuova).
  const m = RE_REF_PF.exec(d.ref);
  let progetto = m && (await eUltimaVersione(deps.pool, m[1]!, Number(m[2] ?? 1))) ? m[1] : undefined;
  let aMano = false;
  if (d.fonte === 'storico') {
    // Preso da ClickUp: il ref non porta il progetto, si legge dalla relazione progetto-rif della task. Se non si legge, pf-creata si toglie a mano.
    try {
      const campiDoc = await portale.campiLista(taskDoc?.lista ?? lista);
      const campo = scopriRelazioni(campiDoc, [], cu.campi).documento.progettoRif;
      const rif = (campo ? taskDoc?.relazioni[campo] : undefined) ?? [];
      if (rif.length !== 1) aMano = true;
      else {
        const id = rif[0]!.id;
        // Se il progetto ha un'altra proforma attiva (del servizio o in ClickUp), pf-creata è sua.
        const c = await refCorrente(deps.pool, id);
        const altra =
          Boolean(await perRef(deps.pool, c.ref)) ||
          (await portale.taskDocumenti(lista)).some((x) => x.id !== docId && !x.archiviata && !['annullata', 'annullato'].includes(norm(x.stato.nome)) && (x.relazioni[campo!] ?? []).some((r) => r.id === id));
        if (!altra) progetto = id;
      }
    } catch (e) {
      aMano = true;
      deps.log.warn({ evento: 'proforma_annullo_clickup', passo: 'progetto', ...(e instanceof ErroreClickUp ? { status: e.status } : {}) }, 'annullo proforma: progetto non letto');
    }
  }
  if (progetto) {
    try {
      const p = await portale.taskDiretta(progetto);
      if (p.lista) {
        const campi = scopriCampiProgetto(await portale.campiLista(p.lista));
        const id = campi.ids.pfCreata;
        if (!id) problemi.add('pf_creata_non_trovato');
        else if (vero(p.campi[id])) await portale.impostaCampo(p.id, p.lista, id, false);
      }
    } catch (e) {
      // Progetto sparito da ClickUp (404): niente da riaprire, non è un problema. Il resto si riprova.
      if (!(e instanceof ErroreClickUp && e.status === 404)) registra(e, 'scrittura', 'progetto');
    }
  }
  return { problemi: [...problemi], applicabile: true, aMano };
}

/**
 * Annulla (o, se già annullata, riprova ClickUp) la proforma `ref` di chi può vederla. Le fatture e le proforme già convertite si rifiutano (409, #9).
 * `audit` è la voce del registro scritta nella stessa transazione dell'annullo (senza la nota).
 */
export async function annullaProformaDalPortale(
  deps: DepsAnnullo,
  chi: Pick<Richiedente, 'ambito' | 'sub'>,
  ref: string,
  motivo: { codice: MotivoAnnullo; nota?: string },
  audit: (d: ReturnType<typeof vistaLeggera>, business: string | null) => VoceAudit,
): Promise<EsitoAnnullo> {
  // Manca solo la Chiave API ClickUp (#210): annullare nel DB lascerebbe la task in ClickUp com'era, quindi non si tocca nulla.
  if (deps.cfg.clickupSenzaToken) throw new ErroreCrm(503, 'Manca la Chiave API ClickUp: proforma non annullata.', { codice: 'clickup_non_disponibile' });
  // Stessi lock e stesso ordine di "Modifica" (ref, poi conversione): così non si incrocia con "Inviata SDI", che prende il secondo.
  const trovata = await perRef(deps.pool, ref);
  const conConversione = <T>(fn: () => Promise<T>): Promise<T> => (trovata?.tipo === 'proforma' ? conLockDocumento(deps.pool, refConversione(trovata.id), fn) : fn());
  return conLockDocumento(deps.pool, ref, () => conConversione(async () => {
    let gia = false;
    let documento: ReturnType<typeof vistaLeggera> | undefined;
    const prima = await perRef(deps.pool, ref);
    const visibile = prima && (chi.ambito.business === null || (prima.business !== null && chi.ambito.business.includes(prima.business)));
    // Documento preso da ClickUp: "Riprova ClickUp" solo se l'annullo è stato fatto dal portale; la task deve portare ancora il suo numero.
    if (visibile && prima.fonte === 'storico') {
      if (prima.stato === 'annullato' && !prima.note_annullo) rifiutaStorico(prima);
      if (prima.tipo === 'proforma') await rifiutaSeNonSua(deps, prima);
    }
    // Vale anche per "Riprova ClickUp": scriverebbe "annullata" sopra una fattura.
    if (visibile && prima.tipo === 'proforma') await rifiutaSeFatturataInClickUp(deps, prima);
    if (prima?.stato === 'annullato' && prima.tipo === 'proforma') {
      // Visibile solo a chi ne ha diritto: stessa regola dell'annullo (404 altrimenti).
      if (chi.ambito.business !== null && (prima.business === null || !chi.ambito.business.includes(prima.business))) throw new ErroreStato(404, 'documento non trovato');
      gia = true;
      documento = vistaLeggera(prima);
    } else {
      try {
        documento = await annullaProforma(deps.pool, chi.ambito, ref, noteAnnullo(motivo.codice, motivo.nota), chi.sub, (c, doc, business) => scriviAudit(c, audit(doc, business)), deps.transito, true);
      } catch (e) {
        // Due richieste insieme: la seconda trova la proforma già annullata dalla prima, non è un errore.
        if (!(e instanceof ErroreStato && e.codice === 409)) throw e;
        const ora = await perRef(deps.pool, ref);
        if (ora?.tipo !== 'proforma' || ora.stato !== 'annullato') throw e;
        gia = true;
        documento = vistaLeggera(ora);
      }
    }
    // Il documento com'è adesso (task e ref), per il passo ClickUp.
    const d = (await perRef(deps.pool, ref))!;
    const { problemi, applicabile, aMano } = await aggiornaClickUp(deps, d, gia);
    if (problemi.length) {
      deps.notif.anomalia('proforma_annullo_clickup_non_aggiornato', { codice: problemi.join(' | '), task: d.clickup_task_id ?? '', numero: numeroDocumento(d) });
    }
    const esito: EsitoAnnullo = { documento, gia_annullata: gia, clickup: !applicabile ? 'non_applicabile' : problemi.length ? 'non_aggiornato' : 'ok', problemi };
    if (problemi.length) {
      esito.messaggio = `La proforma ${numeroDocumento(d)} è annullata (il numero non torna libero), ma ClickUp non è stato aggiornato del tutto: ${problemi.map((p) => FRASE[p]).join('; ')}. Sistema e poi premi "Riprova ClickUp" nel dettaglio: ripete solo il passo ClickUp.`;
    }
    if (aMano) esito.messaggio = `${esito.messaggio ?? `La proforma ${numeroDocumento(d)} è annullata.`} Il progetto non si legge dalla task: togli pf-creata a mano sul progetto.`;
    return esito;
  }));
}

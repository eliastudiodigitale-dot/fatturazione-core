// Flusso proforme, "Bozze da creare" (#103, #44, #68, #123, #131): i progetti della lista configurata per l'attività con lo stato ClickUp "da creare pf" (Elia li
// controlla nel portale) e il pulsante "Crea proforma", che fa partire SUBITO il flusso senza aspettare il giro dei 5 minuti: mette a vero la casella
// "proforma" del progetto (come Inviapf, così valgono anche le automazioni di ClickUp) e rilegge il progetto, che da quel momento è tra le "Proforme da
// approvare". NON riserva nessun numero: la riserva resta all'Approva (#44, #103).
//
// Lo stato "da creare pf" in ClickUp è di tipo [done] (chiuso): le letture includono le task chiuse (include_closed=true in src/clickup.ts) e il nome dello
// stato si confronta senza maiuscole, accenti e punteggiatura (normNome). L'elenco si legge intero (senza filtro sul campo: la casella non è ancora vera) e si
// filtra qui per stato; è la lettura del portale, con la cache di 3 minuti (#65).
//
// Nessun dato salvato (#59, #74, #97): niente nel DB, su disco o nei log. Nel registro operazioni solo l'id della task e l'attività (come per il rifiuto).
// Nei log e negli avvisi mai nomi di progetti o clienti né importi. Fail closed (#4): nel dubbio (campi della lista non affidabili, cliente o pubTrackId
// mancanti, stato cambiato) non si scrive. Un solo lavoro alla volta per progetto (stesso lock dell'Approva e del Rifiuta) e idempotente: casella già vera o
// pf-creata vera = nessuna scrittura.
// In elenco restano solo le bozze davvero da creare (e con il pulsante attivo). Ciò che è a metà (spunta senza proforma, dati mancanti) va in `note`,
// con il motivo e cosa fare in ClickUp: nessun progetto sparisce in silenzio.
import { scriviAudit } from './audit.js';
import { ErroreClickUp, type CampoLista, type TaskCrm } from './clickup.js';
import { clickUpNonDisponibile } from './clickup-cache.js';
import { businessDiAttivita, erroreDefinitivo, nomiDellAttivita } from './business-clickup.js';
import type { ListaProgetti } from './config.js';
import type { Interrogabile } from './db.js';
import { perRef } from './documenti.js';
import { conLockDocumento } from './lock-documento.js';
import {
  campiAffidabili,
  normNome,
  scopriCampiProgetto,
  selezionaProgetti,
  importoDi,
  numeroStretto,
  vero,
  type ChiaveCampoProgetto,
  type EsitoLista,
  type FonteProforme,
  type ProblemaProforma,
} from './proforme-da-approvare.js';
import { flussoAttivo, ko, leggiProgetto, refCorrente, refProformaVersione, type DepsApprovazione, type Richiedente } from './proforma-approvazione.js';

/** Stato del progetto in ClickUp che dice "la proforma è da creare" (di tipo done in ClickUp). */
export const STATO_BOZZA = 'da creare pf';
/** Il progetto è una bozza da creare: il nome dello stato coincide senza maiuscole, accenti e punteggiatura (il tipo di stato non conta). */
export const eBozza = (t: Pick<TaskCrm, 'stato'>): boolean => normNome(t.stato.nome) === normNome(STATO_BOZZA);

export type ProblemaBozza = ProblemaProforma | 'cliente_mancante' | 'pubtrackid_mancante';
/** Problemi che impediscono di creare la proforma: il progetto non comparirebbe tra le da approvare (cliente collegato e pubTrackId servono alla selezione, #103). */
type Bloccante = 'cliente_mancante' | 'pubtrackid_mancante';
const NOMI_BLOCCANTI: Record<Bloccante, string> = { cliente_mancante: 'cliente', pubtrackid_mancante: 'pubTrackId' };

export interface BozzaProforma {
  /** Id della task del progetto in ClickUp. */
  task_id: string;
  progetto: string;
  cliente: string | null;
  /** Campo «Firmato per» del progetto. */
  firmato_per: number;
  /** Campo «valorepf» del progetto; null se vuoto o non leggibile. */
  valorepf: number | null;
  /** Totale della proforma: «valorepf» (0 se manca o non è positivo), come nelle proforme da approvare. */
  totale: number;
  /** Id dello spazio ClickUp (#73). */
  attivita: string;
  attivita_nome: string | null;
  problemi: ProblemaBozza[];
}

/** Un progetto "da creare pf" che non si può creare da qui: perché e cosa fare in ClickUp. */
export interface NotaBozza {
  task_id: string;
  progetto: string;
  motivo: string;
  cosa: string;
}

/** Progetti (id della task) che hanno una proforma non annullata, con il suo numero "NN/anno". */
export type ProformeVive = (progetti: string[]) => Promise<Map<string, string>>;

/** Dal DB del servizio: tutte le versioni del ref di ogni progetto (#122). Solo lettura; le proforme di n8n o storiche non hanno questi ref. */
export async function proformeVive(db: Interrogabile, progetti: string[]): Promise<Map<string, string>> {
  const diRef = new Map<string, string>();
  for (const id of progetti) for (let v = 1; v <= 99; v++) diRef.set(refProformaVersione(id, v), id);
  if (diRef.size === 0) return new Map();
  const r = await db.query<{ ref: string; numero: number; anno: number }>(`SELECT ref, numero, anno FROM documenti WHERE ref = ANY($1::text[]) AND stato <> 'annullato'`, [[...diRef.keys()]]);
  return new Map(r.rows.map((x) => [diRef.get(x.ref)!, `${x.numero}/${x.anno}`]));
}

export interface LetturaBozze {
  bozze: BozzaProforma[];
  note: NotaBozza[];
  liste: EsitoLista[];
  vecchio: boolean;
}

const testoOVuoto = (v: string | string[] | null | undefined): string => (typeof v === 'string' ? v.trim() : '');
/** Quanti nomi di cliente si cercano al massimo con una lettura in più (solo se la relazione non porta il nome). */
const NOMI_CLIENTE_MAX = 30;

/** Il progetto ha cliente collegato e pubTrackId? Quello che manca, mai valori. */
function problemiBloccanti(t: TaskCrm, ids: Partial<Record<ChiaveCampoProgetto, string>>): Bloccante[] {
  const out: Bloccante[] = [];
  if (!ids.cliente || !t.relazioni[ids.cliente]?.[0]?.id) out.push('cliente_mancante');
  if (!ids.pubTrackId || testoOVuoto(t.campi[ids.pubTrackId]) === '') out.push('pubtrackid_mancante');
  return out;
}

/**
 * Legge le liste configurate e restituisce i progetti con lo stato "da creare pf". Come `leggiProformeDaApprovare`: un rifiuto 4xx di ClickUp su una lista la
 * segna `rifiutata` e passa alle altre; un guasto (rete, 429, 5xx, coda piena) risale a chi chiama; una lista con campi non affidabili non si legge.
 */
/** La nota per un progetto che non va tra le bozze; `null` = è una bozza vera, `undefined` = è già dove deve essere (niente da dire). */
function notaDi(t: TaskCrm, ids: Partial<Record<ChiaveCampoProgetto, string>>, viva: string | undefined): Pick<NotaBozza, 'motivo' | 'cosa'> | null | undefined {
  const bloccanti = problemiBloccanti(t, ids).map((x) => NOMI_BLOCCANTI[x]);
  if (vero(t.campi[ids.pfCreata!])) {
    if (viva) return undefined;
    return { motivo: 'ha la spunta «pf-creata» ma qui non c’è una sua proforma', cosa: 'se va creata, togli la spunta «pf-creata» (e «proforma», se c’è); altrimenti cambia lo stato del progetto' };
  }
  if (vero(t.campi[ids.proforma!])) {
    if (selezionaProgetti([t], ids)[0]) return undefined;
    return { motivo: `ha la casella «proforma» ma manca: ${bloccanti.join(' e ')}`, cosa: 'compila quello che manca: comparirà tra le proforme da approvare' };
  }
  if (viva) return { motivo: `ha già la proforma ${viva}`, cosa: 'per rifarla annulla quella dal portale; altrimenti cambia lo stato del progetto' };
  if (bloccanti.length) return { motivo: `manca: ${bloccanti.join(' e ')}`, cosa: 'compila quello che manca nel progetto' };
  return null;
}

export async function leggiBozzeDaCreare(fonte: FonteProforme, liste: ListaProgetti[], vive: ProformeVive, o: { verificaBusiness?: boolean } = {}): Promise<LetturaBozze> {
  const esiti: EsitoLista[] = [];
  const righe: { t: TaskCrm; l: ListaProgetti; ids: Partial<Record<ChiaveCampoProgetto, string>>; nomeAttivita: string | null; businessOk: boolean }[] = [];
  let vecchio = false;
  for (const l of liste) {
    const base: EsitoLista = { attivita: l.attivita, lista: l.lista, stato: 'ok', campi_mancanti: [], campi_ambigui: [], campi_incerti: [], campi_facoltativi_assenti: [], business: 'non_verificato', trovate: 0 };
    try {
      const campi: CampoLista[] = await fonte.campiLista(l.lista);
      const f = scopriCampiProgetto(campi);
      base.campi_mancanti = f.mancanti;
      base.campi_ambigui = f.ambigui;
      base.campi_incerti = f.incerti;
      base.campi_facoltativi_assenti = f.assentiFacoltativi;
      if (!campiAffidabili(f)) {
        esiti.push({ ...base, stato: 'campi_non_affidabili' });
        continue;
      }
      // Tutta la lista (solo task padre, non archiviate; quelle chiuse comprese): la casella non è ancora vera, il filtro è lo stato.
      const letto = await fonte.elenco(l.lista, { soloPadri: true });
      vecchio = vecchio || letto.vecchio;
      const bozze = letto.task.filter((t) => !t.parent && !t.archiviata && eBozza(t));
      base.trovate = bozze.length;
      let nomeAttivita: string | null = null;
      let businessOk = true;
      if (o.verificaBusiness) {
        const b = await businessDiAttivita(fonte, campi, l.attivita);
        base.business = b.ok ? 'ok' : b.motivo;
        businessOk = b.ok;
        nomeAttivita = (await nomiDellAttivita(fonte, l.attivita)).spazio || null;
      }
      esiti.push(base);
      for (const t of bozze) righe.push({ t, l, ids: f.ids, nomeAttivita, businessOk });
    } catch (e) {
      if (!erroreDefinitivo(e)) throw e;
      esiti.push({ ...base, stato: 'rifiutata', status: (e as ErroreClickUp).status });
    }
  }
  righe.sort((a, b) => a.t.nome.localeCompare(b.t.nome, 'it') || a.t.id.localeCompare(b.t.id));
  const conProforma = await vive(righe.map((r) => r.t.id));
  const viste = new Set<string>();
  let letture = 0;
  const bozze: BozzaProforma[] = [];
  const note: NotaBozza[] = [];
  for (const { t, l, ids, nomeAttivita, businessOk } of righe) {
    if (viste.has(t.id)) continue;
    viste.add(t.id);
    const progetto = t.nome.trim() || '(senza nome)';
    const nota = notaDi(t, ids, conProforma.get(t.id));
    if (nota !== null) {
      if (nota) note.push({ task_id: t.id, progetto, ...nota });
      continue;
    }
    const letto = (k: ChiaveCampoProgetto) => (ids[k] ? t.campi[ids[k]!] : undefined);
    const rel = ids.cliente ? t.relazioni[ids.cliente]?.[0] : undefined;
    let cliente = testoOVuoto(rel?.nome) || null;
    if (cliente === null && rel?.id && fonte.nomeCliente && letture < NOMI_CLIENTE_MAX) {
      letture++;
      cliente = await fonte.nomeCliente(rel.id);
    }
    const firmato = numeroStretto(letto('firmatoPer')) ?? 0;
    const totale = importoDi(letto('valorepf')) ?? 0;
    const problemi: ProblemaBozza[] = [];
    if (!/\S+@\S+/.test(testoOVuoto(letto('emailLavoro') as string | null | undefined))) problemi.push('email_mancante');
    if (!(totale > 0)) problemi.push('totale_zero');
    if (o.verificaBusiness && !businessOk) problemi.push('business_non_riconosciuto');
    bozze.push({
      task_id: t.id,
      progetto,
      cliente,
      firmato_per: firmato,
      valorepf: numeroStretto(letto('valorepf')),
      totale,
      attivita: l.attivita,
      attivita_nome: nomeAttivita,
      problemi,
    });
  }
  return { bozze, note, liste: esiti, vecchio };
}

// ---------------------------------------------------------------- "Crea proforma"

export interface EsitoCreaProforma {
  /** `richiesta`: casella messa a vero adesso. `gia_richiesta`: era già vera (nessuna scrittura). `gia_creata`: la proforma esiste già (pf-creata vera o documento con numero). */
  esito: 'richiesta' | 'gia_richiesta' | 'gia_creata';
  /** Il progetto, riletto subito dopo, risulta tra le "Proforme da approvare" (null = ClickUp non ha risposto alla rilettura: l'elenco lo dirà). */
  in_elenco: boolean | null;
}

/**
 * Crea la proforma di una bozza: casella "proforma" a vero sul progetto, poi rilettura del progetto senza cache per confermare che sia tra le da approvare.
 * Non riserva numeri. Sotto il lock del documento del progetto (due clic insieme: una sola scrittura, il secondo trova la casella già vera). Il flusso spento
 * (PROFORME_FLUSSO_ATTIVO) è 409 `flusso_non_attivo`: finché n8n è acceso il portale non fa partire le proforme.
 */
export async function creaProformaDaBozza(deps: DepsApprovazione, taskId: string, chi: Richiedente): Promise<EsitoCreaProforma> {
  flussoAttivo(deps);
  const { ref } = await refCorrente(deps.pool, taskId);
  return conLockDocumento(deps.pool, ref, async () => {
    const p = await leggiProgetto(deps, taskId);
    const ids = p.campi.ids;
    const t = p.progetto;
    // Idempotenza: la proforma è già stata creata o chiesta, nessuna scrittura (anche se nel frattempo ClickUp ha cambiato lo stato).
    const d = await perRef(deps.pool, ref);
    if (vero(t.campi[ids.pfCreata!]) || (d && d.stato !== 'annullato')) return { esito: 'gia_creata', in_elenco: null };
    if (vero(t.campi[ids.proforma!])) return { esito: 'gia_richiesta', in_elenco: Boolean(selezionaProgetti([t], ids)[0]) };
    if (!eBozza(t)) throw ko(409, 'non_in_bozze', `Il progetto non è più nello stato «${STATO_BOZZA}» in ClickUp: aggiorna l’elenco.`);
    const bloccanti = problemiBloccanti(t, ids);
    if (bloccanti.length) {
      const nomi = bloccanti.map((x) => NOMI_BLOCCANTI[x]);
      throw ko(422, 'bozza_non_ammissibile', `Nel progetto mancano ${nomi.join(' e ')}: senza non comparirebbe tra le proforme da approvare. Compilali in ClickUp e riprova.`, { mancanti: nomi });
    }
    await deps.portale.impostaCampo(taskId, p.lista.lista, ids.proforma!, true);
    try {
      await scriviAudit(deps.pool, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'proforma.creata_da_bozza', oggetto: taskId, business: p.lista.attivita, dettagli: {} });
    } catch (e) {
      // La casella è già vera e non si rimette: l'errore va nel log senza dati (come per il rifiuto e per i clienti).
      deps.log.error({ evento: 'proforma_audit_non_scritto', azione: 'proforma.creata_da_bozza', pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
    // Lettura immediata del progetto (senza cache) per dire che adesso è tra le "da approvare": la scrittura ha già svuotato la cache degli elenchi della lista.
    try {
      const fresco = await deps.portale.taskDiretta(taskId);
      return { esito: 'richiesta', in_elenco: Boolean(selezionaProgetti([fresco], ids)[0]) };
    } catch (e) {
      if (clickUpNonDisponibile(e) || e instanceof ErroreClickUp) return { esito: 'richiesta', in_elenco: null };
      throw e;
    }
  });
}

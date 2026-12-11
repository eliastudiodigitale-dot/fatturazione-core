// Parti comuni di lettura e scrittura dei clienti del CRM (S3-B, S3-C): ambito per attività, scoperta dei campi, traduzione della voce Business,
// controllo che una task sia davvero un cliente (o un referente) e che chi chiede possa toccarla. Un solo punto per scheda, modifica e referenti:
// stessa regola, stessa risposta 404 per "non esiste" e "non è tua" (nessun oracolo).
// I dati passano da ClickUp e dalla cache in RAM (#59, #65, #87) e non entrano mai nel DB, su disco o nei log: qui si registrano solo codici e nomi di campi.
//
// Ambito (#67, #88, #90): la voce del campo Business del cliente si traduce nell'id dello spazio (attività). Un ruolo limitato tocca solo i clienti con
// Business nella sua attività; senza Business, con voce non traducibile o con il campo Business non affidabile (mancante, ambiguo, incerto) li tocca
// solo l'owner (fail closed, #4).
import type { Config } from './config.js';
import type { Interrogabile } from './db.js';
import { ErroreCodaClickUpPiena, type TaskCrm, type TaskDettaglio } from './clickup.js';
import { ErroreClickUpNonDisponibile, type Letto, type PortaleClickUp } from './clickup-cache.js';
import { campiAffidabili, scopriCampiCliente, type CampiClienteRisolti, type ChiaveCampoCliente, type MotivoCampoScartato } from './clickup-campi.js';
import { nomiDelleAttivita, opzionePerNome, traduttoreDaNomi } from './business-clickup.js';
import { businessAttivi } from './business.js';
import { guasto, nonTrovata, testoDi } from './clienti-documenti.js';
import { ErroreCrm } from './crm-ops.js';
import { businessEffettivi, type Ambito } from './sql.js';

/** Id di una task ClickUp: solo lettere, cifre, trattino e sottolineato (mai un percorso o un parametro). */
export const ID_TASK = /^[A-Za-z0-9_-]{1,40}$/;

/** Nomi dei campi nella risposta del portale (e nell'elenco `campi`, quelli affidabili: gli altri non si mostrano né si scrivono). */
export type ChiaveRisposta = 'business' | 'azienda' | 'partita_iva' | 'codice_fiscale' | 'email' | 'telefono' | 'indirizzo' | 'pec' | 'sdi' | 'note' | 'progetti' | 'ruolo';
export const DA_CLICKUP: Record<ChiaveRisposta, ChiaveCampoCliente> = {
  business: 'business',
  azienda: 'azienda',
  partita_iva: 'partitaIva',
  codice_fiscale: 'codiceFiscale',
  email: 'email',
  telefono: 'telefono',
  indirizzo: 'indirizzo',
  pec: 'pec',
  sdi: 'sdi',
  note: 'note',
  progetti: 'progettiCollegati',
  ruolo: 'ruolo',
};
export type IdCampi = Partial<Record<ChiaveCampoCliente, string>>;
export const idDi = (ids: IdCampi, k: ChiaveRisposta) => ids[DA_CLICKUP[k]];

/** Voce di un menu a tendina: `id` è quello da scrivere (per Business l'id dello spazio, per Ruolo l'id della voce del campo). */
export interface VoceMenu {
  id: string;
  nome: string;
}
export interface MenuCrm {
  business: VoceMenu[];
  ruolo: VoceMenu[];
}

export const nonTrovato = () => new ErroreCrm(404, 'cliente non trovato');

export interface Traduzioni {
  /** Voce Business -> id dello spazio (attività), o undefined. */
  traduci: (voce: string) => string | undefined;
  /** Nomi con cui cercare la voce di ogni attività candidata. */
  nomi: Map<string, string[]>;
  /** Attività attive nel DB (candidate per la scelta da menu). */
  attive: string[];
}

export interface CampiLetti {
  ids: IdCampi;
  risolti: CampiClienteRisolti;
  scartati: { campo: ChiaveCampoCliente; motivo: MotivoCampoScartato }[];
}

export interface ClienteLetto {
  t: TaskDettaglio;
  vecchio: boolean;
  campi: CampiLetti;
  /** Voce del campo Business com'è in ClickUp. */
  voce: string | null;
  /** Id dello spazio tradotto dalla voce; undefined se non traducibile (cliente visibile solo all'owner). */
  attivita: string | undefined;
  trad: Traduzioni;
}

export interface DepsAmbitoClienti {
  pool: Interrogabile;
  /** Senza strato ClickUp (non configurato) il CRM resta spento. */
  portale?: PortaleClickUp;
  cfg: Pick<Config, 'clickup' | 'crm'>;
  /** Solo codici e nomi di campi: mai valori. */
  log: { warn(o: object, msg: string): void };
}

export function creaAmbitoClienti(deps: DepsAmbitoClienti) {
  const { pool, portale, cfg, log } = deps;
  const lista = cfg.crm?.clientiListId;
  const attivo = Boolean(portale && cfg.clickup && lista);
  const avvisati = new Set<string>();
  /** Un avviso per codice e dettaglio, per istanza (cioè per avvio del servizio), non a ogni richiesta. Mai valori. */
  const avvisa = (codice: string, dettaglio: Record<string, string | number>) => {
    const chiave = `${codice}:${JSON.stringify(dettaglio)}`;
    if (avvisati.has(chiave)) return;
    avvisati.add(chiave);
    log.warn({ evento: `clienti_crm_${codice}`, ...dettaglio }, 'Clienti CRM: configurazione di ClickUp da controllare');
  };

  /** Coda piena: resta com'è (503). Ogni altro errore di ClickUp, anche un 403 o un 400, è un 502: mai un 500 per un guasto che non è del servizio. */
  const proteggi = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreCodaClickUpPiena) throw e;
      if (guasto(e)) throw new ErroreClickUpNonDisponibile();
      throw e;
    }
  };

  /** Campi della lista CLIENTI: gli id dei voluti affidabili, e per ognuno scartato (mancante, ambiguo, incerto) un avviso col codice dato. */
  /** `codiceAvviso` null = nessun avviso (la scrittura avvisa da sé, una volta, solo per i campi che vuole scrivere). */
  const campi = async (p: PortaleClickUp, voluti: ChiaveRisposta[], codiceAvviso: string | null = 'campo_ignorato'): Promise<CampiLetti> => {
    const risolti = await scopriCampiCliente(p, cfg.crm);
    const { ids, scartati } = campiAffidabili(risolti, voluti.map((k) => DA_CLICKUP[k]));
    if (codiceAvviso) for (const s of scartati) avvisa(codiceAvviso, { campo: s.campo, motivo: s.motivo });
    return { ids, risolti, scartati };
  };
  const leggiCampi = async (p: PortaleClickUp, voluti: ChiaveRisposta[]): Promise<IdCampi> => (await campi(p, voluti)).ids;

  const voceDi = (t: TaskCrm, idBusiness?: string): string | null => {
    const v = idBusiness ? t.campi[idBusiness] : null;
    return typeof v === 'string' ? testoDi(v, 100) : null; // un solo Business per cliente (#88): una lista di voci non si traduce
  };

  /**
   * Voce Business -> id dello spazio, con le attività attive e quelle dell'ambito (una lettura dei nomi per richiesta, non per cliente).
   * Senza voci da tradurre e senza `sempre` non si chiama ClickUp.
   */
  const traduttore = async (p: PortaleClickUp, ambito: Ambito, voci: Set<string>, sempre = false): Promise<Traduzioni> => {
    if (!voci.size && !sempre) return { traduci: () => undefined, nomi: new Map(), attive: [] };
    const attive = await businessAttivi(pool);
    const candidati = [...new Set([...attive, ...(ambito.business ?? [])])];
    const nomi = await nomiDelleAttivita(p, candidati);
    const traduci = traduttoreDaNomi(nomi);
    if ([...voci].some((v) => traduci(v) === undefined)) avvisa('voce_business_non_traducibile', {});
    return { traduci, nomi, attive };
  };

  /** `eff` null = nessun limite (owner senza filtro). Con un limite, un cliente senza attività riconosciuta non passa mai (#90). */
  const ammesso = (eff: string[] | null, attivita: string | undefined) => eff === null || (attivita !== undefined && eff.includes(attivita));

  const leggiTask = async (p: PortaleClickUp, id: string, fresca: boolean): Promise<Letto<TaskDettaglio>> => {
    try {
      return await (fresca ? p.taskFresca(id) : p.task(id));
    } catch (e) {
      if (nonTrovata(e)) throw nonTrovato();
      throw e;
    }
  };

  /**
   * Un cliente della lista CLIENTI, nell'ambito di chi chiede. 404 identico per: id che non è di una task, task inesistente, referente (subtask), archiviata,
   * di un'altra lista (progetti, documenti, CRM), fuori ambito. `fresca`: la task si rilegge da ClickUp (prima di scrivere si decide su valori attuali).
   * Va chiamata dentro `proteggi`.
   */
  const clienteInAmbito = async (p: PortaleClickUp, ambito: Ambito, id: string, o: { voluti?: ChiaveRisposta[]; fresca?: boolean; senzaAvvisi?: boolean } = {}): Promise<ClienteLetto> => {
    if (!ID_TASK.test(id)) throw nonTrovato();
    const letto = await leggiTask(p, id, o.fresca === true);
    const t = letto.valore;
    // Solo i clienti della lista CLIENTI: né un referente (subtask, #67), né una task archiviata o di un'altra lista (progetti, documenti, CRM).
    if (String(t.lista ?? '') !== lista || t.parent || t.archiviata) throw nonTrovato();
    const c = await campi(p, [...new Set<ChiaveRisposta>(['business', 'azienda', ...(o.voluti ?? [])])], o.senzaAvvisi ? null : 'campo_ignorato');
    const voce = voceDi(t, c.ids.business);
    const trad = await traduttore(p, ambito, new Set(voce ? [voce] : []), true);
    const attivita = voce ? trad.traduci(voce) : undefined;
    if (!ammesso(businessEffettivi(ambito), attivita)) throw nonTrovato();
    return { t, vecchio: letto.vecchio, campi: c, voce, attivita, trad };
  };

  /**
   * Un referente: subtask di un cliente in ambito (mai un referente sotto un referente: il padre deve essere un cliente). Stesso 404 per ogni caso negativo.
   * La task del referente e quella del cliente si leggono fresche.
   */
  const referenteInAmbito = async (p: PortaleClickUp, ambito: Ambito, id: string, voluti: ChiaveRisposta[] = [], senzaAvvisi = false): Promise<{ ref: TaskDettaglio; cliente: ClienteLetto }> => {
    if (!ID_TASK.test(id)) throw nonTrovato();
    const contatto = () => new ErroreCrm(404, 'contatto non trovato');
    const ref = (await leggiTask(p, id, true).catch((e: unknown) => {
      throw e instanceof ErroreCrm ? contatto() : e;
    })).valore;
    if (String(ref.lista ?? '') !== lista || !ref.parent || ref.archiviata) throw contatto();
    const cliente = await clienteInAmbito(p, ambito, ref.parent, { fresca: true, voluti, senzaAvvisi }).catch((e: unknown) => {
      throw e instanceof ErroreCrm && e.codice === 404 ? contatto() : e;
    });
    return { ref, cliente };
  };

  /** Voce del menu Business da scrivere per un'attività: id della voce nel campo e suo nome. undefined se l'attività non corrisponde a nessuna voce. */
  const voceBusinessDi = (risolti: CampiClienteRisolti, trad: Traduzioni, attivita: string): { opzioneId: string; nome: string } | undefined => {
    const campo = risolti.campoBusiness;
    const opzioneId = opzionePerNome(campo, trad.nomi.get(attivita) ?? []);
    const nome = campo?.options.find((o) => o.id === opzioneId)?.name;
    return opzioneId && nome ? { opzioneId, nome } : undefined;
  };

  /** Voci dei menu per il modulo: attività attive e consentite a chi chiede (con la voce che hanno nel campo Business), ruoli dei referenti. Campo non affidabile: menu vuoto. */
  const menuDi = (ambito: Ambito, c: CampiLetti, trad: Traduzioni): MenuCrm => {
    const eff = businessEffettivi(ambito);
    const businessOk = !c.scartati.some((s) => s.campo === 'business');
    const business = businessOk
      ? trad.attive
          .filter((id) => eff === null || eff.includes(id))
          .flatMap((id) => {
            const v = voceBusinessDi(c.risolti, trad, id);
            return v ? [{ id, nome: v.nome }] : [];
          })
      : [];
    const ruoloOk = !c.scartati.some((s) => s.campo === 'ruolo') && c.ids.ruolo !== undefined;
    const ruolo = ruoloOk ? (c.risolti.campoRuolo?.options ?? []).map((o) => ({ id: o.id, nome: o.name })) : [];
    return { business, ruolo };
  };

  return { lista, attivo, avvisa, proteggi, campi, leggiCampi, voceDi, traduttore, ammesso, clienteInAmbito, referenteInAmbito, voceBusinessDi, menuDi };
}

export type AmbitoClienti = ReturnType<typeof creaAmbitoClienti>;

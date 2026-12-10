// CRM del portale, sola lettura (S3-B, #89): elenco clienti e scheda cliente letti dalla lista ClickUp "CLIENTI" (#67, #80). Nessuna scrittura (S3-C).
// I dati si leggono con lo strato ClickUp del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #87) e non entrano mai nel DB, su disco o nei log
// (#59, #74): qui si registrano solo codici e nomi di campi, mai valori né testi cercati. Il filtro per attività è sempre applicato qui, prima di rispondere.
//
// Ambito (#67, #88, #90): la voce del campo Business del cliente si traduce nell'id dello spazio (attività) con `traduttoreVoci`. Un ruolo limitato vede
// solo i clienti con Business nella sua attività; senza Business, con voce non traducibile, o con il campo Business non affidabile (mancante, ambiguo,
// incerto) li vede solo l'owner (fail closed, #4).
import type { Config } from './config.js';
import type { Interrogabile } from './db.js';
import { ErroreCodaClickUpPiena, type RelazioneCampo, type TaskCrm } from './clickup.js';
import { ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { campiAffidabili, scopriCampiCliente, type ChiaveCampoCliente } from './clickup-campi.js';
import { norm, traduttoreVoci } from './business-clickup.js';
import { businessAttivi } from './business.js';
import { guasto, nomeDi, nonTrovata, testoDi, type ClientiDocumenti, type StatoClienti } from './clienti-documenti.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';
import { Condizioni, TOT_DOC, businessEffettivi, type Ambito } from './sql.js';

const MINIMO_RICERCA = 2;
const NOTE_MAX = 4000;
const REFERENTI_MAX = 100;
const PROGETTI_MAX = 50;
const DOCUMENTI_PAGINA = 50;
const DOCUMENTI_ID_MAX = 2000;
/** Id di una task ClickUp: solo lettere, cifre, trattino e sottolineato (mai un percorso o un parametro). */
const ID_TASK = /^[A-Za-z0-9_-]{1,40}$/;

export interface FiltroClienti {
  /** Testo cercato nel nome (titolo o Azienda); almeno 2 caratteri utili. Mai salvato né registrato. */
  q?: string;
  /** Attività (id dello spazio) chieste dal filtro del portale; non allarga mai l'ambito. */
  business?: string[];
  limite?: number;
  offset?: number;
}

/** Nomi dei campi nella risposta (e nell'elenco `campi`, quelli affidabili: gli altri non si mostrano). */
type ChiaveRisposta = 'business' | 'azienda' | 'partita_iva' | 'email' | 'telefono' | 'cellulare' | 'indirizzo' | 'pec' | 'sdi' | 'note' | 'progetti';
const DA_CLICKUP: Record<ChiaveRisposta, ChiaveCampoCliente> = {
  business: 'business',
  azienda: 'azienda',
  partita_iva: 'partitaIva',
  email: 'email',
  telefono: 'telefono',
  cellulare: 'cellulare',
  indirizzo: 'indirizzo',
  pec: 'pec',
  sdi: 'sdi',
  note: 'note',
  progetti: 'progettiCollegati',
};
const CAMPI_ELENCO: ChiaveRisposta[] = ['business', 'azienda', 'partita_iva', 'email', 'telefono', 'cellulare'];
const CAMPI_SCHEDA = Object.keys(DA_CLICKUP) as ChiaveRisposta[];

export interface ClienteElenco {
  /** Id della task ClickUp del cliente (l'identificativo nelle rotte). */
  clickup_task_id: string;
  nome: string;
  azienda: string | null;
  /** Id dello spazio (attività) tradotto dalla voce Business; null se non traducibile (li vede solo l'owner). */
  business: string | null;
  /** Voce del campo Business com'è in ClickUp. */
  business_nome: string | null;
  partita_iva: string | null;
  email: string | null;
  /** Telefono, o il cellulare se manca. */
  telefono: string | null;
}

export interface RispostaElencoClienti {
  totale: number;
  clienti: ClienteElenco[];
  /** Campi letti in modo affidabile: un campo non elencato non si mostra (mancante, ambiguo o di tipo incerto in ClickUp). */
  campi: ChiaveRisposta[];
  /** Vero se ClickUp non rispondeva e i dati vengono dalla cache scaduta (entro il massimo). */
  vecchio: boolean;
}

export interface Referente {
  nome: string;
  email: string | null;
  telefono: string | null;
  cellulare: string | null;
}

export interface DocumentoCliente {
  ref: string;
  tipo: string;
  anno: number;
  numero: number;
  stato: string;
  business: string | null;
  data_riserva: Date;
  totale: string;
}

export interface SchedaClienteCrm extends ClienteElenco {
  /** Nella scheda `telefono` è solo il campo telefono (il cellulare ha il suo). */
  cellulare: string | null;
  indirizzo: string | null;
  pec: string | null;
  sdi: string | null;
  /** Note interne (campo di testo, #65). */
  note: string | null;
  progetti: { nome: string | null }[];
  referenti: Referente[];
  /** Documenti del cliente nell'ambito di chi chiede, dal DB; null se il ruolo non vede gli importi. */
  documenti: DocumentoCliente[] | null;
  documenti_totale: number;
  /** `ok`, `non_disponibile` (ClickUp non risponde o il campo cliente dei documenti non è affidabile) o `riservato` (ruolo senza importi). */
  documenti_stato: StatoClienti | 'riservato';
  campi: ChiaveRisposta[];
  creato_il: string | null;
  vecchio: boolean;
}

export interface ClientiCrm {
  /** Vero se il CRM è acceso (ClickUp e lista CLIENTI configurati); spento: elenco vuoto e scheda 501 come prima di S3. */
  readonly attivo: boolean;
  elenco(ambito: Ambito, f: FiltroClienti): Promise<RispostaElencoClienti | { totale: 0; clienti: [] }>;
  /** Scheda di un cliente; fuori ambito, inesistente, referente o di un'altra lista: ErroreCrm 404 (la stessa risposta). */
  scheda(ambito: Ambito, id: string): Promise<SchedaClienteCrm>;
}

export interface DepsClientiCrm {
  pool: Interrogabile;
  /** Senza strato ClickUp (non configurato) il CRM resta spento. */
  portale?: PortaleClickUp;
  cfg: Pick<Config, 'clickup' | 'crm'>;
  /** Il collegamento documento-cliente è quello di Fatturazione (S3-D): una sola mappa. */
  documenti: ClientiDocumenti;
  /** Solo codici e nomi di campi: mai valori. */
  log: { warn(o: object, msg: string): void };
}

const idDi = (ids: Partial<Record<ChiaveCampoCliente, string>>, k: ChiaveRisposta) => ids[DA_CLICKUP[k]];

export function creaClientiCrm(deps: DepsClientiCrm): ClientiCrm {
  const { pool, portale, cfg, documenti, log } = deps;
  const lista = cfg.crm?.clientiListId;
  const attivo = Boolean(portale && cfg.clickup && lista);
  const avvisati = new Set<string>();
  /** Un avviso per codice e dettaglio, per istanza (cioè per avvio del servizio), non a ogni pagina. Mai valori. */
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

  /** Campi affidabili della scheda cliente (id per ogni chiave) e quali sono scartati, con un avviso per campo. */
  const leggiCampi = async (p: PortaleClickUp, voluti: ChiaveRisposta[]) => {
    const { ids, scartati } = campiAffidabili(await scopriCampiCliente(p, cfg.crm), voluti.map((k) => DA_CLICKUP[k]));
    for (const s of scartati) avvisa('campo_ignorato', { campo: s.campo, motivo: s.motivo });
    return ids;
  };

  const voceDi = (t: TaskCrm, idBusiness?: string): string | null => {
    const v = idBusiness ? t.campi[idBusiness] : null;
    return typeof v === 'string' ? testoDi(v, 100) : null; // un solo Business per cliente (#88): una lista di voci non si traduce
  };

  /** Voce Business -> id dello spazio, con le attività attive e quelle dell'ambito (una lettura dei nomi per richiesta, non per cliente). */
  const traduttore = async (p: PortaleClickUp, ambito: Ambito, voci: Set<string>): Promise<(voce: string) => string | undefined> => {
    if (!voci.size) return () => undefined;
    const candidati = [...new Set([...(await businessAttivi(pool)), ...(ambito.business ?? [])])];
    const traduci = await traduttoreVoci(p, candidati);
    if ([...voci].some((v) => traduci(v) === undefined)) avvisa('voce_business_non_traducibile', {});
    return traduci;
  };

  /** `eff` null = nessun limite (owner senza filtro). Con un limite, un cliente senza attività riconosciuta non passa mai (#90). */
  const ammesso = (eff: string[] | null, attivita: string | undefined) => eff === null || (attivita !== undefined && eff.includes(attivita));

  const disponibili = (ids: Partial<Record<ChiaveCampoCliente, string>>, chiavi: ChiaveRisposta[]) => chiavi.filter((k) => idDi(ids, k) !== undefined);
  const valore = (t: TaskCrm, ids: Partial<Record<ChiaveCampoCliente, string>>, k: ChiaveRisposta, max?: number): string | null => {
    const id = idDi(ids, k);
    return id ? testoDi(t.campi[id], max) : null;
  };
  const riga = (t: TaskCrm, ids: Partial<Record<ChiaveCampoCliente, string>>, attivita: string | undefined, voce: string | null): ClienteElenco => {
    const nome = nomeDi(t, ids.azienda) ?? '(senza nome)';
    const azienda = valore(t, ids, 'azienda');
    return {
      clickup_task_id: t.id,
      nome,
      azienda: azienda && norm(azienda) !== norm(nome) ? azienda : null,
      business: attivita ?? null,
      business_nome: voce,
      partita_iva: valore(t, ids, 'partita_iva'),
      email: valore(t, ids, 'email'),
      telefono: valore(t, ids, 'telefono') ?? valore(t, ids, 'cellulare'),
    };
  };

  const nonTrovato = () => new ErroreCrm(404, 'cliente non trovato');

  const documentiDi = async (ambito: Ambito, clienteId: string): Promise<{ stato: SchedaClienteCrm['documenti_stato']; righe: DocumentoCliente[] | null; totale: number }> => {
    if (!ambito.soldi) return { stato: 'riservato', righe: null, totale: 0 };
    const { stato, taskIds } = await documenti.documentiDiCliente(clienteId);
    if (stato !== 'ok') return { stato, righe: null, totale: 0 };
    if (!taskIds.length) return { stato: 'ok', righe: [], totale: 0 };
    // I documenti si prendono dal DB solo se nell'ambito di chi chiede: un documento di un'altra attività non compare nella scheda.
    const cond = new Condizioni();
    cond.aggiungi('d.clickup_task_id = ANY(?)', taskIds.slice(0, DOCUMENTI_ID_MAX));
    const b = businessEffettivi(ambito);
    if (b !== null) cond.aggiungi('d.business = ANY(?)', b);
    const r = await pool.query(
      `SELECT d.ref, d.tipo, d.anno, d.numero, d.stato, d.business, d.data_riserva, ${TOT_DOC} AS totale, count(*) OVER()::int AS n_totale
         FROM documenti d ${cond.where} ORDER BY d.data_riserva DESC, d.id DESC LIMIT ${cond.parametro(DOCUMENTI_PAGINA)}`,
      cond.params,
    );
    const righe = r.rows as (DocumentoCliente & { n_totale: number })[];
    return { stato: 'ok', righe: righe.map(({ n_totale: _n, ...d }) => d), totale: righe[0]?.n_totale ?? 0 };
  };

  return {
    attivo,

    async elenco(ambito, f) {
      if (!portale || !lista || !attivo) return { totale: 0, clienti: [] };
      const cerca = f.q === undefined ? undefined : norm(f.q);
      if (cerca !== undefined && cerca.length < MINIMO_RICERCA) throw new ErroreCrm(400, `la ricerca vuole almeno ${MINIMO_RICERCA} caratteri`);
      const limite = f.limite ?? 50;
      const offset = f.offset ?? 0;
      return proteggi(async () => {
        // Solo task padre (i clienti), l'elenco incrementale in cache: lo stesso di Fatturazione (S3-D). Richieste costanti per pagina.
        const letto = await portale.elenco(lista, { soloPadri: true });
        const ids = await leggiCampi(portale, CAMPI_ELENCO);
        const voci = new Map<string, string | null>(letto.valore.map((t) => [t.id, voceDi(t, ids.business)]));
        const traduci = await traduttore(portale, ambito, new Set([...voci.values()].filter((v): v is string => v !== null)));
        const eff = businessEffettivi(ambito, f.business);
        // Prima l'ambito, poi la ricerca: un nome fuori ambito e uno inesistente non si distinguono (nessun oracolo).
        const righe = letto.valore
          .map((t) => {
            const voce = voci.get(t.id) ?? null;
            return { t, voce, attivita: voce ? traduci(voce) : undefined };
          })
          .filter((x) => ammesso(eff, x.attivita))
          .filter((x) => {
            if (cerca === undefined) return true;
            const azienda = valore(x.t, ids, 'azienda');
            return norm(nomeDi(x.t, ids.azienda) ?? '').includes(cerca) || (azienda !== null && norm(azienda).includes(cerca));
          })
          .map((x) => riga(x.t, ids, x.attivita, x.voce))
          .sort((a, b) => a.nome.localeCompare(b.nome, 'it', { sensitivity: 'base' }) || a.clickup_task_id.localeCompare(b.clickup_task_id));
        return { totale: righe.length, clienti: righe.slice(offset, offset + limite), campi: disponibili(ids, CAMPI_ELENCO), vecchio: letto.vecchio };
      });
    },

    async scheda(ambito, id) {
      if (!portale || !lista || !attivo) throw nonDisponibile();
      if (!ID_TASK.test(id)) throw nonTrovato();
      return proteggi(async () => {
        let letto;
        try {
          letto = await portale.task(id);
        } catch (e) {
          if (nonTrovata(e)) throw nonTrovato();
          throw e;
        }
        const t = letto.valore;
        // Solo i clienti della lista CLIENTI: né un referente (subtask, #67), né una task archiviata o di un'altra lista (progetti, documenti, CRM).
        if (String(t.lista ?? '') !== lista || t.parent || t.archiviata) throw nonTrovato();
        const ids = await leggiCampi(portale, CAMPI_SCHEDA);
        const voce = voceDi(t, ids.business);
        const attivita = voce ? (await traduttore(portale, ambito, new Set([voce])))(voce) : undefined;
        if (!ammesso(businessEffettivi(ambito), attivita)) throw nonTrovato();

        const rel: RelazioneCampo[] = ids.progettiCollegati ? (t.relazioni[ids.progettiCollegati] ?? []) : [];
        const noteId = ids.note;
        const nota = noteId && typeof t.campi[noteId] === 'string' ? (t.campi[noteId] as string).trim().slice(0, NOTE_MAX) : '';
        const referenti: Referente[] = t.sottotask
          .slice(0, REFERENTI_MAX)
          .map((x) => ({ nome: nomeDi(x, ids.azienda) ?? '(senza nome)', email: valore(x, ids, 'email'), telefono: valore(x, ids, 'telefono'), cellulare: valore(x, ids, 'cellulare') }))
          .sort((a, b) => a.nome.localeCompare(b.nome, 'it', { sensitivity: 'base' }));
        const docs = await documentiDi(ambito, t.id);
        const base = riga(t, ids, attivita, voce);
        return {
          ...base,
          telefono: valore(t, ids, 'telefono'),
          cellulare: valore(t, ids, 'cellulare'),
          indirizzo: valore(t, ids, 'indirizzo'),
          pec: valore(t, ids, 'pec'),
          sdi: valore(t, ids, 'sdi'),
          note: nota === '' ? null : nota,
          progetti: rel.slice(0, PROGETTI_MAX).map((r) => ({ nome: testoDi(r.nome) })),
          referenti,
          documenti: docs.righe,
          documenti_totale: docs.totale,
          documenti_stato: docs.stato,
          campi: disponibili(ids, CAMPI_SCHEDA),
          creato_il: t.creata ? t.creata.toISOString() : null,
          vecchio: letto.vecchio,
        };
      });
    },
  };
}

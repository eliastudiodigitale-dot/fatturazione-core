// CRM del portale, lettura (S3-B, #89): elenco clienti e scheda cliente letti dalla lista ClickUp "CLIENTI" (#67, #80). La scrittura è in src/clienti-scrittura.ts (S3-C).
// I dati si leggono con lo strato ClickUp del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #87) e non entrano mai nel DB, su disco o nei log
// (#59, #74): qui si registrano solo codici e nomi di campi, mai valori né testi cercati. Il filtro per attività è sempre applicato qui, prima di rispondere.
//
// Ambito (#67, #88, #90): la voce del campo Business del cliente si traduce nell'id dello spazio (attività). Un ruolo limitato vede solo i clienti con
// Business nella sua attività; senza Business, con voce non traducibile, o con il campo Business non affidabile (mancante, ambiguo, incerto) li vede
// solo l'owner (fail closed, #4). La regola è in src/clienti-ambito.ts, la stessa che usa la scrittura.
import type { Config } from './config.js';
import type { Interrogabile } from './db.js';
import type { RelazioneCampo, TaskCrm } from './clickup.js';
import type { PortaleClickUp } from './clickup-cache.js';
import { norm } from './business-clickup.js';
import { creaAmbitoClienti, idDi, DA_CLICKUP, type AmbitoClienti, type ChiaveRisposta, type IdCampi, type MenuCrm } from './clienti-ambito.js';
import { nomeDi, testoDi, type ClientiDocumenti, type StatoClienti } from './clienti-documenti.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';
import type { Allineamento } from './allineamento-clickup.js';
import { gruppoDocumento, type Gruppo } from './stato-gruppi.js';
import { Condizioni, TOT_DOC, businessEffettivi, type Ambito, ATTIVITA_DOC, businessDocumenti, escludiNascosti } from './sql.js';

const MINIMO_RICERCA = 2;
const NOTE_MAX = 4000;
const REFERENTI_MAX = 100;
const PROGETTI_MAX = 50;
const DOCUMENTI_PAGINA = 50;
const DOCUMENTI_ID_MAX = 2000;

export interface FiltroClienti {
  /** Testo cercato nel nome (titolo o Azienda); almeno 2 caratteri utili. Mai salvato né registrato. */
  q?: string;
  /** Attività (id dello spazio) chieste dal filtro del portale; non allarga mai l'ambito. */
  business?: string[];
  limite?: number;
  offset?: number;
}

const CAMPI_ELENCO: ChiaveRisposta[] = ['business', 'azienda', 'partita_iva', 'email', 'telefono'];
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
  /** Id della task ClickUp del referente (l'identificativo nelle rotte di modifica e archiviazione). */
  id: string;
  nome: string;
  email: string | null;
  telefono: string | null;
  /** Voce del campo Ruolo com'è in ClickUp. */
  ruolo: string | null;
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
  /** Gruppo mostrato (#197); null: "Non verificato". */
  gruppo: Gruppo | null;
}

export interface SchedaClienteCrm extends ClienteElenco {
  codice_fiscale: string | null;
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
  /** Voci dei menu per il modulo di modifica (attività consentite a chi chiede, ruoli dei referenti): le legge da ClickUp. */
  menu: MenuCrm;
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
  /** Task dei documenti che il portale non mostra. */
  allineamento?: Pick<Allineamento, 'nascosti' | 'significato'>;
  /** Regole di ambito e campi condivise con la scrittura; se manca se ne crea una (stessi `pool`, `portale`, `cfg`, `log`). */
  ambito?: AmbitoClienti;
  /** Solo codici e nomi di campi: mai valori. */
  log: { warn(o: object, msg: string): void };
}

export function creaClientiCrm(deps: DepsClientiCrm): ClientiCrm {
  const { pool, portale, documenti } = deps;
  const am = deps.ambito ?? creaAmbitoClienti({ pool, portale, cfg: deps.cfg, log: deps.log });
  const { lista, attivo, proteggi, leggiCampi, voceDi, traduttore, ammesso } = am;

  const disponibili = (ids: IdCampi, chiavi: ChiaveRisposta[]) => chiavi.filter((k) => idDi(ids, k) !== undefined);
  const valore = (t: TaskCrm, ids: IdCampi, k: ChiaveRisposta, max?: number): string | null => {
    const id = idDi(ids, k);
    return id ? testoDi(t.campi[id], max) : null;
  };
  const riga = (t: TaskCrm, ids: IdCampi, attivita: string | undefined, voce: string | null): ClienteElenco => {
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
      telefono: valore(t, ids, 'telefono'),
    };
  };

  const documentiDi = async (ambito: Ambito, clienteId: string): Promise<{ stato: SchedaClienteCrm['documenti_stato']; righe: DocumentoCliente[] | null; totale: number }> => {
    if (!ambito.soldi) return { stato: 'riservato', righe: null, totale: 0 };
    const { stato, taskIds } = await documenti.documentiDiCliente(clienteId);
    if (stato !== 'ok') return { stato, righe: null, totale: 0 };
    if (!taskIds.length) return { stato: 'ok', righe: [], totale: 0 };
    // I documenti si prendono dal DB solo se nell'ambito di chi chiede: un documento di un'altra attività non compare nella scheda.
    const cond = new Condizioni();
    cond.aggiungi('d.clickup_task_id = ANY(?)', taskIds.slice(0, DOCUMENTI_ID_MAX));
    const b = await businessDocumenti(pool, ambito);
    if (b !== null) cond.aggiungi('d.business = ANY(?)', b);
    escludiNascosti(cond, deps.allineamento?.nascosti() ?? []);
    const r = await pool.query(
      `SELECT d.ref, d.tipo, d.anno, d.numero, d.stato, ${ATTIVITA_DOC} AS business, d.data_riserva, d.clickup_task_id, d.data_pagamento, ${TOT_DOC} AS totale, count(*) OVER()::int AS n_totale
         FROM documenti d ${cond.where} ORDER BY d.data_riserva DESC, d.id DESC LIMIT ${cond.parametro(DOCUMENTI_PAGINA)}`,
      cond.params,
    );
    const righe = r.rows as (Omit<DocumentoCliente, 'gruppo'> & { n_totale: number; clickup_task_id: string | null; data_pagamento: unknown })[];
    return { stato: 'ok', righe: righe.map(({ n_totale: _n, clickup_task_id, data_pagamento, ...d }) => ({ ...d, gruppo: gruppoDocumento({ ...d, clickup_task_id, data_pagamento }, deps.allineamento) })), totale: righe[0]?.n_totale ?? 0 };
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
        const { traduci } = await traduttore(portale, ambito, new Set([...voci.values()].filter((v): v is string => v !== null)));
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
      return proteggi(async () => {
        // Solo i clienti della lista CLIENTI nell'ambito di chi chiede: la regola (404 per ogni caso negativo) è in `clienteInAmbito`, la stessa della scrittura.
        const c = await am.clienteInAmbito(portale, ambito, id, { voluti: CAMPI_SCHEDA });
        const { t, voce, attivita } = c;
        const ids = c.campi.ids;

        const rel: RelazioneCampo[] = ids.progettiCollegati ? (t.relazioni[ids.progettiCollegati] ?? []) : [];
        const noteId = ids.note;
        const nota = noteId && typeof t.campi[noteId] === 'string' ? (t.campi[noteId] as string).trim().slice(0, NOTE_MAX) : '';
        const referenti: Referente[] = t.sottotask
          .filter((x) => !x.archiviata)
          .slice(0, REFERENTI_MAX)
          .map((x) => ({ id: x.id, nome: nomeDi(x, ids.azienda) ?? '(senza nome)', email: valore(x, ids, 'email'), telefono: valore(x, ids, 'telefono'), ruolo: valore(x, ids, 'ruolo', 100) }))
          .sort((a, b) => a.nome.localeCompare(b.nome, 'it', { sensitivity: 'base' }));
        const docs = await documentiDi(ambito, t.id);
        const base = riga(t, ids, attivita, voce);
        return {
          ...base,
          codice_fiscale: valore(t, ids, 'codice_fiscale'),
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
          menu: am.menuDi(ambito, c.campi, c.trad),
          creato_il: t.creata ? t.creata.toISOString() : null,
          vecchio: c.vecchio,
        };
      });
    },
  };
}

// Cliente dei documenti nel portale Fatturazione (S3-D, #84, #92): nome in tabella, nome, P.IVA ed email nel dettaglio, filtro per nome.
// I dati si leggono da ClickUp con lo strato del portale (corsia interattiva, cache in RAM di 3 minuti, #65, #87) e non entrano mai nel DB,
// su disco o nei log (#59, #74): qui si registrano solo codici e nomi di campi, mai valori. Il worker non usa questo modulo.
// Collegamento: il documento (task di "proforme e fatture") ha un campo relazione verso la scheda cliente (cliente-rif, #42, #80).
import { tipoLista, type Config, type Tipo } from './config.js';
import { ErroreClickUp, ErroreCodaClickUpPiena, listeUniche, type RelazioneCampo, type TaskCrm } from './clickup.js';
import { clickUpNonDisponibile, ErroreClickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { campiAffidabili as sceltiAffidabili, scopriCampiCliente, scopriCampoClienteDocumenti, type ChiaveCampoCliente } from './clickup-campi.js';
import { norm } from './business-clickup.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';

/** `non_disponibile`: ClickUp non risponde o non è configurato; i dati del DB si mostrano lo stesso, il cliente no. */
export type StatoClienti = 'ok' | 'non_disponibile';

export interface SchedaCliente {
  nome: string | null;
  partita_iva: string | null;
  email: string | null;
}

export interface ClientiDocumenti {
  /** Nome del cliente per ogni documento (id della task ClickUp del documento): una sola lettura per la pagina, mai una per riga. */
  nomi(taskIds: string[]): Promise<{ stato: StatoClienti; nomi: Map<string, string> }>;
  /** Nome, P.IVA ed email del cliente di un documento. `scheda` è null se il documento non ha un cliente collegato. */
  scheda(taskDocumentoId: string, tipo: Tipo): Promise<{ stato: StatoClienti; scheda: SchedaCliente | null }>;
  /** Id delle task dei documenti collegati ai clienti il cui nome contiene `testo`. ClickUp non disponibile: ErroreClickUpNonDisponibile (502). */
  documentiDelCliente(testo: string): Promise<string[]>;
  /**
   * Id delle task dei documenti collegati a un cliente (S3-B, scheda cliente): solo i documenti con un unico cliente, come in tabella. Un guasto di
   * ClickUp o il campo cliente assente/ambiguo non rompono la scheda: `non_disponibile`.
   */
  documentiDiCliente(clienteId: string): Promise<{ stato: StatoClienti; taskIds: string[] }>;
}

export interface DepsClientiDocumenti {
  /** Senza strato ClickUp (non configurato) il cliente non è disponibile. */
  portale?: PortaleClickUp;
  cfg: Pick<Config, 'clickup' | 'crm'>;
  /** Solo codici e nomi di campi: mai valori. */
  log: { warn(o: object, msg: string): void };
}

const NOME_MAX = 200;
const MINIMO_RICERCA = 2;
const DOCUMENTI_MAX = 5000;

/** Testo di un campo su una riga sola e di lunghezza limitata; vuoto o non testuale = null. */
export const testoDi = (v: string | string[] | null | undefined, max = NOME_MAX): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\s+/g, ' ');
  return t === '' ? null : t.slice(0, max);
};

/** Un guasto di ClickUp (rete, 429, 5xx, coda piena, richiesta rifiutata) non rompe la pagina: gli altri errori sono bug e salgono. */
export const guasto = (e: unknown) => clickUpNonDisponibile(e) || e instanceof ErroreClickUp;
export const nonTrovata = (e: unknown) => e instanceof ErroreClickUp && e.status === 404;

/** Nome del cliente: titolo della task, e se è vuoto il campo Azienda (se affidabile). */
export const nomeDi = (t: TaskCrm, azienda?: string): string | null => testoDi(t.nome) ?? (azienda ? testoDi(t.campi[azienda]) : null);

export function creaClientiDocumenti(deps: DepsClientiDocumenti): ClientiDocumenti {
  const { portale, cfg, log } = deps;
  const avvisati = new Set<string>();
  /** Un avviso per codice e dettaglio, per istanza (cioè per avvio del servizio), non a ogni pagina. Mai valori. */
  const avvisa = (codice: string, dettaglio: Record<string, string>) => {
    const chiave = `${codice}:${JSON.stringify(dettaglio)}`;
    if (avvisati.has(chiave)) return;
    avvisati.add(chiave);
    log.warn({ evento: `clienti_documenti_${codice}`, ...dettaglio }, 'Cliente dei documenti: configurazione di ClickUp da controllare');
  };

  /** Campo relazione cliente della lista (CLICKUP_CAMPO_CLIENTE_ID o nome); assente o ambiguo: undefined e un avviso. */
  const campoCliente = async (p: PortaleClickUp, lista: string): Promise<string | undefined> => {
    const c = await scopriCampoClienteDocumenti(p, lista, { sovrascrittura: cfg.clickup?.campi.cliente });
    if (!c.id) avvisa(c.ambiguo ? 'campo_cliente_ambiguo' : 'campo_cliente_assente', { lista });
    return c.id;
  };

  /** Relazione verso il cliente di ogni documento voluto, dalle liste dei documenti (elenco incrementale in cache). */
  const relazioniDocumenti = async (p: PortaleClickUp, volute: Set<string> | null): Promise<{ rel: Map<string, RelazioneCampo[]>; campoTrovato: boolean }> => {
    const out = new Map<string, RelazioneCampo[]>();
    let campoTrovato = false;
    for (const lista of listeUniche(cfg.clickup!.listId)) {
      const campo = await campoCliente(p, lista);
      if (!campo) continue;
      campoTrovato = true;
      for (const t of (await p.elenco(lista)).valore) {
        if (volute && !volute.has(t.id)) continue;
        const r = t.relazioni[campo];
        if (r?.length) out.set(t.id, r);
      }
    }
    return { rel: out, campoTrovato };
  };

  /** Un campo della scheda cliente si usa solo se trovato per nome senza dubbi: mancante, ambiguo o di tipo incerto = ignorato, con un avviso. */
  const campiAffidabili = async (p: PortaleClickUp, voluti: ChiaveCampoCliente[]): Promise<Partial<Record<ChiaveCampoCliente, string>>> => {
    const { ids, scartati } = sceltiAffidabili(await scopriCampiCliente(p, cfg.crm), voluti);
    for (const s of scartati) avvisa('campo_cliente_ignorato', { campo: s.campo, motivo: s.motivo });
    return ids;
  };

  return {
    async nomi(taskIds) {
      const nomi = new Map<string, string>();
      if (!portale || !cfg.clickup) return { stato: 'non_disponibile', nomi };
      const ids = [...new Set(taskIds.filter(Boolean))];
      if (!ids.length) return { stato: 'ok', nomi };
      try {
        const { rel, campoTrovato } = await relazioniDocumenti(portale, new Set(ids));
        // Campo cliente assente o ambiguo: non si sa chi è il cliente, e non è "nessun cliente" (il motivo è già nell'avviso).
        if (!campoTrovato) return { stato: 'non_disponibile', nomi };
        const senzaNome = new Map<string, string>(); // documento -> id del cliente, quando la relazione non porta il nome
        for (const [doc, r] of rel) {
          // Un documento ha un solo cliente: con più collegamenti non si sceglie (si mostrerebbe forse quello sbagliato).
          if (r.length !== 1) continue;
          const nome = testoDi(r[0]!.nome);
          if (nome) nomi.set(doc, nome);
          else senzaNome.set(doc, r[0]!.id);
        }
        // Ripiego: l'elenco dei clienti (solo task padre) già in cache, titolo della task o campo Azienda.
        const listaClienti = cfg.crm?.clientiListId;
        if (senzaNome.size && listaClienti) {
          const clienti = new Map((await portale.elenco(listaClienti, { soloPadri: true })).valore.map((t) => [t.id, t]));
          const azienda = [...senzaNome.values()].some((id) => clienti.has(id) && !testoDi(clienti.get(id)!.nome)) ? (await campiAffidabili(portale, ['azienda'])).azienda : undefined;
          for (const [doc, id] of senzaNome) {
            const t = clienti.get(id);
            const nome = t ? nomeDi(t, azienda) : null;
            if (nome) nomi.set(doc, nome);
          }
        }
        return { stato: 'ok', nomi };
      } catch (e) {
        if (!guasto(e)) throw e;
        return { stato: 'non_disponibile', nomi: new Map() };
      }
    },

    async scheda(taskDocumentoId, tipo) {
      if (!portale || !cfg.clickup || !cfg.crm?.clientiListId) return { stato: 'non_disponibile', scheda: null };
      try {
        const doc = (await portale.task(taskDocumentoId)).valore;
        const campo = await campoCliente(portale, doc.lista ?? cfg.clickup.listId[tipoLista(tipo)]);
        if (!campo) return { stato: 'non_disponibile', scheda: null };
        const rel = doc.relazioni[campo];
        if (!rel || rel.length !== 1) return { stato: 'ok', scheda: null };
        const cliente = (await portale.task(rel[0]!.id)).valore;
        const campi = await campiAffidabili(portale, ['partitaIva', 'email', 'azienda']);
        const letto = (k: ChiaveCampoCliente) => (campi[k] ? testoDi(cliente.campi[campi[k]!]) : null);
        return { stato: 'ok', scheda: { nome: nomeDi(cliente, campi.azienda), partita_iva: letto('partitaIva'), email: letto('email') } };
      } catch (e) {
        // Task del documento o del cliente non più in ClickUp (404): niente cliente, non un guasto.
        if (nonTrovata(e)) return { stato: 'ok', scheda: null };
        if (!guasto(e)) throw e;
        return { stato: 'non_disponibile', scheda: null };
      }
    },

    async documentiDiCliente(clienteId) {
      if (!portale || !cfg.clickup) return { stato: 'non_disponibile', taskIds: [] };
      try {
        const { rel, campoTrovato } = await relazioniDocumenti(portale, null);
        // Campo cliente assente o ambiguo: non si sa quali documenti sono del cliente (il motivo è già nell'avviso).
        if (!campoTrovato) return { stato: 'non_disponibile', taskIds: [] };
        const out: string[] = [];
        for (const [doc, r] of rel) if (r.length === 1 && r[0]!.id === clienteId) out.push(doc);
        return { stato: 'ok', taskIds: out.slice(0, DOCUMENTI_MAX) };
      } catch (e) {
        if (!guasto(e)) throw e;
        return { stato: 'non_disponibile', taskIds: [] };
      }
    },

    async documentiDelCliente(testo) {
      const listaClienti = cfg.crm?.clientiListId;
      if (!portale || !cfg.clickup || !listaClienti) throw nonDisponibile();
      const cerca = norm(testo);
      if (cerca.length < MINIMO_RICERCA) throw new ErroreCrm(400, `il filtro per cliente vuole almeno ${MINIMO_RICERCA} caratteri`);
      try {
        // Ricerca diretta sull'elenco dei clienti (solo task padre) in cache: il testo non finisce mai in una chiave di cache, in un log o nel DB.
        const tutti = (await portale.elenco(listaClienti, { soloPadri: true })).valore;
        // Come in tabella: titolo della scheda, e se è vuoto il campo Azienda (solo se serve, e solo se il campo è affidabile).
        const azienda = tutti.some((t) => !testoDi(t.nome)) ? (await campiAffidabili(portale, ['azienda'])).azienda : undefined;
        const clienti = new Set(tutti.filter((t) => norm(nomeDi(t, azienda) ?? '').includes(cerca)).map((t) => t.id));
        // I documenti si leggono e il campo si controlla SEMPRE, prima di guardare se il nome esiste: altrimenti lo stato della risposta
        // (501/502 contro 200) rivelerebbe se un nome di cliente esiste.
        const { rel, campoTrovato } = await relazioniDocumenti(portale, null);
        // Il campo cliente assente o ambiguo non vuol dire "nessun documento": il filtro non è disponibile (il motivo è già nell'avviso).
        if (!campoTrovato) throw nonDisponibile();
        if (!clienti.size) return [];
        // Solo i documenti con un unico cliente collegato, come in tabella: con più collegamenti il nome non si mostra e il documento non si trova per nome.
        const out: string[] = [];
        for (const [doc, r] of rel) if (r.length === 1 && clienti.has(r[0]!.id)) out.push(doc);
        return out.slice(0, DOCUMENTI_MAX);
      } catch (e) {
        // Coda piena: resta com'è (503). Ogni altro errore di ClickUp, anche un 403 o un 400, è un 502: mai un 500 per un guasto che non è del servizio.
        if (e instanceof ErroreCodaClickUpPiena) throw e;
        if (guasto(e)) throw new ErroreClickUpNonDisponibile();
        throw e;
      }
    },
  };
}

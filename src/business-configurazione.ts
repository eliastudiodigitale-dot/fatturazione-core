// Impostazioni > Business (#150, #159.3): per ogni attività, cosa resta da compilare in ClickUp e nel portale ("Da completare").
// Solo lettura e solo struttura: nome dello spazio, campi delle liste (cache di 3 minuti nello strato ClickUp, #65), scelte salvate nel DB. Mai dati personali (#59).
// Le liste da controllare vengono dalla configurazione già esistente (CLICKUP_LIST_ID_*, default sugli id reali): nessuna variabile nuova (#86).
import { ErroreClickUp, type CampoLista } from './clickup.js';
import { businessDiAttivita, erroreDefinitivo } from './business-clickup.js';
import { clickUpNonDisponibile } from './clickup-cache.js';
import type { Config, SlaConfig } from './config.js';
import type { Interrogabile } from './db.js';
import { leggiScelte } from './proforme-liste.js';
import type { VoceBusiness } from './business.js';

/** Quanto serve di ClickUp: nome di uno spazio e campi di una lista (il portale ha il suo strato, il finto dei test la stessa forma). */
export interface FonteConfigurazione {
  nomeSpazio(spazioId: string): Promise<string>;
  campiLista(listaId: string): Promise<CampoLista[]>;
}

export type StatoVoce =
  | 'ok'
  | 'non_verificabile'
  | 'spazio_non_trovato'
  | 'voce_mancante'
  | 'campo_mancante'
  | 'scelta'
  | 'nessuna'
  | 'da_scegliere'
  | 'predefiniti'
  | 'automatico';

export type ChiaveVoce = 'nome' | 'lista_progetti' | 'business_clienti' | 'business_documenti' | 'business_preclienti' | 'business_outreach' | 'sla' | 'colore';

export interface VoceConfigurazione {
  chiave: ChiaveVoce;
  stato: StatoVoce;
  /** Una voce facoltativa non conta per "Da completare" (SLA e colore hanno valori di partenza). */
  obbligatoria: boolean;
  /** Solo per `lista_progetti` con una scelta salvata: l'id della lista. */
  lista?: string;
  /** Solo per `colore` con un colore scelto. */
  colore?: string;
}

export type EsitoConfigurazione = 'completa' | 'da_completare' | 'non_verificabile';

export interface ConfigurazioneBusiness {
  id: string;
  /** Nome letto da ClickUp; null se non c'è (ClickUp non risponde, non configurato, spazio non trovato). */
  nome: string | null;
  esito: EsitoConfigurazione;
  /** Quante voci obbligatorie sono da compilare (non conta quelle non verificabili). */
  da_completare: number;
  voci: VoceConfigurazione[];
}

/** Le liste di ClickUp dove deve comparire la voce dell'attività nel campo a tendina Business (#67): chiave della voce -> id della lista, se configurata. */
export function listeBusiness(cfg: Pick<Config, 'clickup' | 'crm' | 'pipelineCrm'>): { chiave: ChiaveVoce; lista: string | undefined }[] {
  return [
    { chiave: 'business_clienti', lista: cfg.crm?.clientiListId },
    // Proforme e fatture stanno nella stessa lista; se la configurazione ne avesse due diverse il campo si controlla in quella delle proforme.
    { chiave: 'business_documenti', lista: cfg.clickup?.listId.proforma },
    { chiave: 'business_preclienti', lista: cfg.pipelineCrm?.listaPreclienti },
    { chiave: 'business_outreach', lista: cfg.pipelineCrm?.listaOutreach },
  ];
}

type CampiLista = { stato: 'ok'; campi: CampoLista[] } | { stato: 'non_verificabile' };

/** Campi di ogni lista, una lettura per lista (non per attività): un guasto o un rifiuto di ClickUp rende "non verificabili" i controlli di quella lista. */
async function leggiCampi(fonte: FonteConfigurazione | undefined, liste: (string | undefined)[]): Promise<Map<string, CampiLista>> {
  const out = new Map<string, CampiLista>();
  for (const l of new Set(liste.filter((x): x is string => Boolean(x)))) {
    if (!fonte) {
      out.set(l, { stato: 'non_verificabile' });
      continue;
    }
    try {
      out.set(l, { stato: 'ok', campi: await fonte.campiLista(l) });
    } catch (e) {
      if (!clickUpNonDisponibile(e) && !erroreDefinitivo(e)) throw e;
      out.set(l, { stato: 'non_verificabile' });
    }
  }
  return out;
}

const slaConfigurato = (sla: SlaConfig, id: string): boolean => {
  const x = sla.business[id];
  return Boolean(x && (x.standard || x.pianoPredefinito || Object.keys(x.piani).length > 0));
};

/**
 * Checklist di ogni attività data (di norma le attive). Le letture da ClickUp sono quelle di una sola attività più i campi delle 4 liste, letti una volta sola
 * per tutte (cache di 3 minuti): con più attività la quota non cresce con i campi. Senza ClickUp (`fonte` assente) o con ClickUp che non risponde le voci di ClickUp
 * sono "non verificabili", mai un errore.
 */
export async function configurazioneAttivita(
  d: { db: Interrogabile; cfg: Pick<Config, 'clickup' | 'crm' | 'pipelineCrm'>; sla: SlaConfig; fonte?: FonteConfigurazione },
  attivita: Pick<VoceBusiness, 'id' | 'colore'>[],
): Promise<ConfigurazioneBusiness[]> {
  if (attivita.length === 0) return [];
  const liste = listeBusiness(d.cfg);
  const campi = await leggiCampi(d.fonte, liste.map((l) => l.lista));
  const { scelte } = await leggiScelte(d.db);
  const salvate = new Map(scelte.map((s) => [s.attivita, s.lista] as const));
  const out: ConfigurazioneBusiness[] = [];
  for (const a of attivita) {
    // Il nome si legge una volta e poi serve ai controlli della voce Business (stessi nomi con cui il flusso cerca la voce).
    let nome: string | null = null;
    let statoNome: StatoVoce = 'non_verificabile';
    if (d.fonte && /^\d+$/.test(a.id)) {
      try {
        const n = (await d.fonte.nomeSpazio(a.id)).trim();
        if (n) {
          nome = n;
          statoNome = 'ok';
        } else statoNome = 'spazio_non_trovato';
      } catch (e) {
        // Solo un 404 dice che lo spazio non c'è; 401, 403 e gli altri 4xx (token, permessi) o un guasto non dicono nulla sullo spazio.
        if (e instanceof ErroreClickUp && e.status === 404) statoNome = 'spazio_non_trovato';
        else if (!(e instanceof ErroreClickUp) && !clickUpNonDisponibile(e)) throw e;
      }
    }
    const voci: VoceConfigurazione[] = [{ chiave: 'nome', stato: statoNome, obbligatoria: true }];

    const scelta = salvate.get(a.id);
    voci.push(
      scelta === undefined
        ? { chiave: 'lista_progetti', stato: 'da_scegliere', obbligatoria: true }
        : scelta === null
          ? { chiave: 'lista_progetti', stato: 'nessuna', obbligatoria: true }
          : { chiave: 'lista_progetti', stato: 'scelta', obbligatoria: true, lista: scelta },
    );

    for (const l of liste) {
      const c = l.lista ? campi.get(l.lista) : undefined;
      let stato: StatoVoce = 'non_verificabile';
      if (c?.stato === 'ok' && nome !== null) {
        // businessDiAttivita legge il nome dello spazio: qui è già noto, niente altra richiesta.
        const e = await businessDiAttivita({ nomeSpazio: async () => nome! }, c.campi, a.id);
        stato = e.ok ? 'ok' : e.motivo;
      }
      voci.push({ chiave: l.chiave, stato, obbligatoria: true });
    }

    voci.push({ chiave: 'sla', stato: slaConfigurato(d.sla, a.id) ? 'ok' : 'predefiniti', obbligatoria: false });
    voci.push({ chiave: 'colore', stato: a.colore ? 'ok' : 'automatico', obbligatoria: false, ...(a.colore ? { colore: a.colore } : {}) });

    const MANCANTI: StatoVoce[] = ['spazio_non_trovato', 'voce_mancante', 'campo_mancante', 'da_scegliere'];
    const obbligatorie = voci.filter((v) => v.obbligatoria);
    const daCompletare = obbligatorie.filter((v) => MANCANTI.includes(v.stato)).length;
    const esito: EsitoConfigurazione = daCompletare > 0 ? 'da_completare' : obbligatorie.some((v) => v.stato === 'non_verificabile') ? 'non_verificabile' : 'completa';
    out.push({ id: a.id, nome, esito, da_completare: daCompletare, voci });
  }
  return out;
}

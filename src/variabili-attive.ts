// Variabili attive (#91): all'avvio i valori salvati dal portale (Impostazioni > Variabili, nel DB) prevalgono sull'ambiente.
// Regole: l'ambiente serve sempre (pool, ripiego); un valore del DB non valido si scarta con un avviso (solo il NOME della chiave); se la
// configurazione risultante non si carica, si torna per intero all'ambiente con un avviso e una notifica; se il DB non si legge (006 mancante,
// permesso negato, errore) il servizio parte con l'ambiente. Mai scrivere su process.env. Nei log, nei messaggi e nelle notifiche mai un valore.
// Le variabili di avvio (PG_*, APP_PG_*, PORT, KEYCLOAK_* di login, DASHBOARD_*, CIFRATURA_*, N8N_TOKEN, OWNER_TOKEN, ...) non sono nel catalogo: restano solo nell'ambiente.
import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { caricaConfig, type Config } from './config.js';
import { creaConfigStore, type ConfigStore, type MotivoScarto } from './config-store.js';
import type { Notificatore } from './notifiche.js';
import { componiListe, leggiVecchiaVariabile, VARIABILE_OBSOLETA } from './proforme-liste.js';

type Env = Record<string, string | undefined>;
type Log = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;

/** Come il servizio sta usando le variabili in QUESTO processo (non lo stato attuale del DB): serve a mostrare cosa vale davvero. */
export interface StatoVariabili {
  /** Chiavi il cui valore, in questo processo, viene dal portale (DB). */
  daDb: ReadonlySet<string>;
  /** Chiavi presenti nell'ambiente (anche se poi prevale il DB). */
  inEnv: ReadonlySet<string>;
  /** Valori del portale scartati all'avvio e perché. */
  scartate: ReadonlyMap<string, MotivoScarto>;
  /** true = la configurazione con i valori del portale non si caricava: tutto l'ambiente, nessun valore del portale in uso. */
  ripiego: boolean;
  /** false = il DB non si è potuto leggere (006 mancante, permesso negato o errore): vale solo l'ambiente. */
  letturaDb: boolean;
  /** Ultima scrittura di ogni chiave come letta all'avvio (orologio del DB): se oggi è diversa, serve un riavvio. Assente = DB non letto. */
  versioni?: ReadonlyMap<string, number>;
  /** Valore in uso in questo processo delle sole voci NON segrete (mai i segreti). Assente = non noto. */
  inUso?: ReadonlyMap<string, string>;
}

/** Voci non marcate segrete il cui valore in uso non si manda comunque al portale: identificativi di una chiave. */
const MAI_IN_CHIARO: ReadonlySet<string> = new Set(['B2_EXPORT_KEY_ID']);

/** true = indirizzo con credenziali, parametri o frammento: il valore non si manda. */
function conCredenziali(v: string): boolean {
  return /:\/\/[^/\s]*@/.test(v) || (/:\/\//.test(v) && /[?#]/.test(v));
}

export type OrigineVariabile = 'db' | 'env' | 'nessuna';

/** Da dove viene il valore in uso di una chiave. */
export function origineDi(stato: StatoVariabili, chiave: string): OrigineVariabile {
  if (stato.daDb.has(chiave)) return 'db';
  return stato.inEnv.has(chiave) ? 'env' : 'nessuna';
}

/** Stato di chi non ha usato il DB (prove, strumenti): vale l'ambiente. */
export function statoSoloEnv(env: Env, chiavi: Iterable<string>): StatoVariabili {
  return { daDb: new Set(), inEnv: new Set([...chiavi].filter((k) => (env[k] ?? '') !== '')), scartate: new Map(), ripiego: false, letturaDb: true };
}

export interface EsitoCaricamento {
  cfg: Config;
  /** La configurazione del solo ambiente: serve al pool e alle notifiche d'avvio. */
  cfgEnv: Config;
  store: ConfigStore;
  stato: StatoVariabili;
}

export interface OpzioniCaricamento {
  env: Env;
  pool: pg.Pool;
  log: Log;
  /** Notificatore per la configurazione finale (riceve gli avvisi sui valori scartati e sul ripiego). */
  creaNotifica: (cfg: Config) => Notificatore;
  /** Prove: store già costruito (altrimenti se ne crea uno sulla cifratura dell'ambiente). */
  store?: ConfigStore;
}

const CODICI_DB: Record<string, string> = { '42P01': 'migrazione 006 non applicata', '42501': 'permesso negato sulle tabelle delle variabili' };

/**
 * Carica la configurazione attiva: ambiente + valori del portale. Lancia solo se l'AMBIENTE da solo non è valido (come prima di questo pezzo).
 */
export async function caricaConfigAttiva(o: OpzioniCaricamento): Promise<EsitoCaricamento> {
  const cfgEnv = caricaConfig(o.env);
  const store = o.store ?? creaConfigStore(o.pool, cfgEnv);
  const chiaviCatalogo = store.catalogo.map((v) => v.chiave);
  const inEnv = new Set(chiaviCatalogo.filter((k) => (o.env[k] ?? '') !== ''));
  const stato: StatoVariabili = { daDb: new Set(), inEnv, scartate: new Map(), ripiego: false, letturaDb: true };

  let attive: Awaited<ReturnType<ConfigStore['valoriAttivi']>> | undefined;
  let letturaFallita: { codice?: string } | undefined;
  try {
    attive = await store.valoriAttivi();
  } catch (e) {
    stato.letturaDb = false;
    const codice = (e as { code?: string }).code;
    letturaFallita = { codice };
    o.log.warn({ evento: 'variabili_db_non_lette', ...(codice ? { codice } : {}) }, `variabili del portale non lette (${(codice && CODICI_DB[codice]) || 'errore di lettura'}): il servizio parte con l'ambiente`);
  }

  const scartate = attive?.scartate ?? [];
  let cfg = cfgEnv;
  let ripiegoMotivo: string | undefined;
  if (attive && Object.keys(attive.valori).length > 0) {
    try {
      cfg = caricaConfig({ ...o.env, ...attive.valori });
      stato.daDb = new Set(Object.keys(attive.valori));
    } catch (e) {
      // I messaggi di caricaConfig citano solo i nomi delle variabili, mai i valori.
      ripiegoMotivo = (e as Error).message;
      stato.ripiego = true;
    }
  }
  stato.scartate = new Map(scartate.map((s) => [s.chiave, s.motivo] as const));
  stato.versioni = attive?.versioni;
  const inUso = new Map<string, string>();
  for (const voce of store.catalogo) {
    if (voce.segreto || MAI_IN_CHIARO.has(voce.chiave)) continue;
    const v = stato.daDb.has(voce.chiave) ? attive!.valori[voce.chiave] : o.env[voce.chiave];
    if (v && !conCredenziali(v)) inUso.set(voce.chiave, v);
  }
  stato.inUso = inUso;

  const notif = o.creaNotifica(cfg);
  // 006 mancante (42P01): solo il log, è lo stato normale prima del rilascio. Permesso negato o altro errore di lettura: anche l'avviso (solo il codice, nessun valore).
  if (letturaFallita && letturaFallita.codice !== '42P01') notif.anomalia('variabili_db_non_lette', { codice: letturaFallita.codice ?? 'errore' });
  for (const s of scartate) o.log.warn({ evento: 'variabile_scartata', chiave: s.chiave, motivo: s.motivo }, 'valore del portale scartato: vale l’ambiente');
  if (scartate.length > 0) notif.anomalia('variabili_scartate', { chiave: scartate.map((s) => s.chiave).join(', '), causa: 'valore del portale non utilizzabile: vale l’ambiente' });
  if (ripiegoMotivo !== undefined) {
    o.log.error({ evento: 'variabili_ripiego', dettaglio: ripiegoMotivo }, 'la configurazione con i valori del portale non si carica: uso solo l’ambiente');
    notif.anomalia('variabili_ripiego', { causa: 'la configurazione con i valori del portale non si carica: vale solo l’ambiente', dettaglio: ripiegoMotivo });
  }
  if (stato.daDb.size > 0) o.log.info({ evento: 'variabili_da_db', chiavi: [...stato.daDb].sort() }, 'variabili in uso dal portale');
  await applicaListeProforme(o, cfg, notif);
  return { cfg, cfgEnv, store, stato };
}

/**
 * Liste dei progetti del flusso proforme (P5, #149): si compongono dalle impostazioni del DB (Impostazioni > Proforme) per le attività attive; nessuna lettura di
 * PROFORME_LISTE. Se la vecchia variabile c'è ancora (ambiente o Variabili del portale) si ignora con un avviso (log a ogni avvio, centro avvisi con la deduplica
 * persistente) e, finché nessuna lista è stata scelta, le sue voci diventano un SUGGERIMENTO da confermare nelle Impostazioni (mai copiate da sole).
 * Se il DB non si legge le liste restano vuote (il flusso non parte, come senza configurazione). Mai valori nei log: solo conteggi e id di attività.
 */
async function applicaListeProforme(o: OpzioniCaricamento, cfg: Config, notif: Notificatore): Promise<void> {
  try {
    const comp = await componiListe(o.pool);
    cfg.proforme.liste = comp.liste;
    if (comp.nonValide > 0 || comp.ignorate.length > 0) o.log.warn({ evento: 'proforme_liste_ignorate', non_valide: comp.nonValide, ignorate: comp.ignorate }, 'alcune scelte delle liste proforme non si usano (valore non valido, attività non attiva o lista già assegnata)');
    const vecchia = await leggiVecchiaVariabile(o.pool, o.env);
    if (vecchia.presente) {
      o.log.warn({ evento: 'proforme_liste_obsoleta', origine: vecchia.origine }, `${VARIABILE_OBSOLETA} non è più usata: scegli le liste in Impostazioni > Proforme`);
      notif.anomalia('proforme_liste_variabile_obsoleta', { dettaglio: `${VARIABILE_OBSOLETA} non è più usata: scegli le liste in Impostazioni > Proforme (origine: ${vecchia.origine === 'portale' ? 'Variabili del portale' : 'ambiente'})` });
      if (comp.scelte === 0) cfg.proforme.listeSuggerite = vecchia.voci;
    }
  } catch (e) {
    const codice = (e as { code?: string }).code;
    o.log.warn({ evento: 'proforme_liste_non_lette', ...(codice ? { codice } : {}) }, 'liste dei progetti proforme non lette dal DB: il flusso proforme non parte');
  }
}

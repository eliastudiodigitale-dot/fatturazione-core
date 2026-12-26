// Controllo, da dentro il pod, delle chiavi salvate nel portale prima di toglierne la copia dal server (#210, scripts/vps/togli-chiavi-server.sh):
//   node dist/verifica-chiavi.js
// Stampa SOLO nomi ed esiti ("CHIAVE <nome> <esito>", poi "FINE"): mai valori, corpi di risposta o messaggi d'errore. Sola lettura (DB e prove delle integrazioni).
import { pathToFileURL } from 'node:url';
import type pg from 'pg';
import { creaClickUp, type ClickUpApi } from './clickup.js';
import { caricaConfig, type Config } from './config.js';
import { creaConfigStore } from './config-store.js';
import { creaPool } from './db.js';
import { creaVerificaIntegrazioni, type IdIntegrazione } from './integrazioni.js';
import { statoSoloEnv } from './variabili-attive.js';

/** Le sole chiavi che possono essere tolte dal Secret, con la prova che le riguarda (i segreti dei webhook non ne hanno). */
export const CHIAVI_SERVER: Readonly<Record<string, IdIntegrazione | null>> = {
  CLICKUP_TOKEN: 'clickup',
  STRIPE_API_KEY: 'stripe',
  STRIPE_WEBHOOK_SECRET: null,
  GC_API_TOKEN: 'gocardless',
  GC_WEBHOOK_SECRET: null,
  BREVO_API_KEY: 'brevo',
  TELEGRAM_BOT_TOKEN: 'telegram',
};

/** ok = salvata e la prova riesce; salvata = salvata e leggibile, senza prova possibile. Con ogni altro esito la copia sul server resta. */
export type EsitoChiave = 'ok' | 'salvata' | 'assente' | 'non_valido' | 'non_decifrabile' | 'cifratura_assente' | 'prova_fallita' | 'non_verificabile' | 'configurazione';

export interface DepsChiavi {
  env: Record<string, string | undefined>;
  pool: pg.Pool;
  fetchFn?: typeof fetch;
  clickup?: (cfg: NonNullable<Config['clickup']>) => ClickUpApi;
}

export async function verificaChiavi(d: DepsChiavi): Promise<Record<string, EsitoChiave>> {
  const store = creaConfigStore(d.pool, caricaConfig(d.env));
  const attive = await store.valoriAttivi();
  const nomi = Object.keys(CHIAVI_SERVER);
  // I valori del portale prevalgono, come all'avvio: la prova usa proprio quelli che resteranno.
  const env = { ...d.env, ...attive.valori };
  let cfg: Config | undefined;
  try {
    cfg = caricaConfig(env);
  } catch {
    cfg = undefined;
  }
  let esiti = new Map<IdIntegrazione, string>();
  if (cfg) {
    const c = cfg.clickup;
    const clickup = c ? (d.clickup ?? ((x) => creaClickUp({ token: x.token, apiUrl: x.apiUrl, rpm: x.rpm, raffica: x.raffica, campi: x.campi })))(c) : undefined;
    const verifica = creaVerificaIntegrazioni({ cfg, stato: statoSoloEnv(env, nomi), clickup, fetchFn: d.fetchFn });
    esiti = new Map((await verifica()).integrazioni.map((x) => [x.id, x.esito]));
  }
  const esito = (k: string): EsitoChiave => {
    const scartata = attive.scartate.find((s) => s.chiave === k);
    if (scartata) return scartata.motivo;
    if (!Object.hasOwn(attive.valori, k)) return 'assente';
    if (!cfg) return 'configurazione';
    const prova = CHIAVI_SERVER[k];
    if (!prova) return 'salvata';
    const e = esiti.get(prova);
    return e === 'ok' ? 'ok' : e === 'errore' ? 'prova_fallita' : 'non_verificabile';
  };
  return Object.fromEntries(nomi.map((k) => [k, esito(k)]));
}

async function principale(): Promise<number> {
  let pool: pg.Pool | undefined;
  try {
    pool = creaPool(caricaConfig(process.env).pg);
    const r = await verificaChiavi({ env: process.env, pool });
    process.stdout.write(`${Object.entries(r).map(([k, e]) => `CHIAVE ${k} ${e}`).join('\n')}\nFINE\n`);
    return 0;
  } catch {
    process.stdout.write('ERRORE lettura\n');
    return 2;
  } finally {
    await pool?.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const codice = await principale();
  process.stdout.write('', () => process.exit(codice));
}

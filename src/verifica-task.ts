// Prova, da dentro il pod, che la task di un documento di prova non esiste più in ClickUp e che nessun'altra porta quei numeri (#211,
// scripts/rilascio/vps/togli-prova.sh):
//   node dist/verifica-task.js <id task> <anno> <numero proforma> <numero fattura, 0 se non c'è>
// Stampa solo id di task, numeri ed esiti: mai nomi, valori o messaggi d'errore. Sola lettura.
// Vale come "assente" SOLO un 404 certo, dato da un ClickUp che nello stesso giro ha risposto sulle liste dei documenti: ogni altra risposta ferma.
import { pathToFileURL } from 'node:url';
import type pg from 'pg';
import { ErroreClickUp, creaClickUp, listeUniche, type ClickUpApi } from './clickup.js';
import { caricaConfig, type Config } from './config.js';
import { creaConfigStore } from './config-store.js';
import { creaPool } from './db.js';

export interface ProvaTask {
  taskId: string;
  anno: number;
  proforma: number;
  /** 0 = non c'è una fattura. */
  fattura: number;
}

export function leggiArgomentiTask(argv: string[]): ProvaTask | undefined {
  const [taskId, anno, pf, ft] = argv;
  if (argv.length !== 4 || !/^[A-Za-z0-9_-]{1,40}$/.test(taskId!) || !/^20\d\d$/.test(anno!) || !/^[1-9]\d{0,5}$/.test(pf!) || !/^(0|[1-9]\d{0,5})$/.test(ft!)) return undefined;
  return { taskId: taskId!, anno: Number(anno), proforma: Number(pf), fattura: Number(ft) };
}

/** Righe d'esito. "TASK assente" e "NUMERI liberi" sono i soli esiti che permettono di andare avanti. */
export async function verificaTask(api: ClickUpApi, listId: NonNullable<Config['clickup']>['listId'], p: ProvaTask): Promise<string[]> {
  const liste = listeUniche(listId);
  // Controllo positivo: la chiave vale e vede le liste, altrimenti un "non trovata" non vorrebbe dire niente.
  for (const l of liste) await api.campiLista(l);
  const righe: string[] = [];
  try {
    await api.leggiTask(p.taskId);
    righe.push('TASK presente');
  } catch (e) {
    const stato = e instanceof ErroreClickUp ? e.status : 0;
    righe.push(stato === 404 ? 'TASK assente' : `TASK errore ${stato}`);
  }
  const occupati: string[] = [];
  for (const l of liste) {
    for (const t of await api.elencaTask(l)) {
      for (const n of t.numeri) {
        if (n.anno !== p.anno) continue;
        const limite = n.tipo === 'proforma' ? p.proforma : n.tipo === 'fattura' ? p.fattura : 0;
        if (limite > 0 && n.numero >= limite) occupati.push(`NUMERO presente ${n.tipo} ${n.numero}/${n.anno} task=${t.id.replace(/[^A-Za-z0-9_-]/g, '')}`);
      }
    }
  }
  righe.push(...(occupati.length ? occupati : ['NUMERI liberi']));
  return righe;
}

export interface DepsTask {
  env: Record<string, string | undefined>;
  pool: pg.Pool;
  clickup?: (cfg: NonNullable<Config['clickup']>) => ClickUpApi;
}

/** La configurazione è quella del servizio: i valori salvati dal portale prevalgono sull'ambiente (#91). */
export async function esegui(d: DepsTask, p: ProvaTask): Promise<string[]> {
  const store = creaConfigStore(d.pool, caricaConfig(d.env));
  const attive = await store.valoriAttivi();
  const c = caricaConfig({ ...d.env, ...attive.valori }).clickup;
  if (!c) throw new Error('ClickUp non configurato');
  const api = (d.clickup ?? ((x) => creaClickUp({ token: x.token, apiUrl: x.apiUrl, rpm: x.rpm, raffica: x.raffica, campi: x.campi })))(c);
  return verificaTask(api, c.listId, p);
}

async function principale(): Promise<number> {
  const p = leggiArgomentiTask(process.argv.slice(2));
  if (!p) {
    process.stdout.write('ERRORE argomenti\n');
    return 2;
  }
  let pool: pg.Pool | undefined;
  try {
    pool = creaPool(caricaConfig(process.env).pg);
    const righe = await esegui({ env: process.env, pool }, p);
    process.stdout.write(`${righe.join('\n')}\nFINE\n`);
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

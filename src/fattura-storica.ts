// Garanzie in più per nota di credito e copia di cortesia delle fatture prese da ClickUp (`storico`): la task deve dire che è proprio quella fattura, inviata,
// senza doppioni e (per la nota) con lo stesso totale del DB. Nel dubbio non si procede (#4). Nessun dato dei clienti nei messaggi.
import type { CampoLista, TaskCrm, TaskDettaglio } from './clickup.js';
import type { Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import type { Documento } from './documenti.js';
import { scopriCampiFattura, taskDellaFattura, testoCampo } from './fattura-sdi.js';
import { significato } from './storico-clickup.js';

export { taskDellaFattura };

const ko = (codice: string, messaggio: string) => new ErroreCrm(409, messaggio, { codice });

export function controllaStoricaInClickUp(task: TaskDettaglio, tutte: TaskCrm[], campiLista: CampoLista[], cu: NonNullable<Config['clickup']>, f: Documento, o: { totale?: boolean } = {}): void {
  if (significato(task.stato) !== 'completata') throw ko('fattura_non_inviata', `In ClickUp la task è nello stato "${task.stato.nome}": serve una fattura completata.`);
  if (tutte.some((x) => x.id !== task.id && !x.parent && !x.archiviata && taskDellaFattura(x, campiLista, cu, f)))
    throw ko('task_doppie', 'In ClickUp più task portano il numero di questa fattura: sistemale prima.');
  if (!o.totale) return;
  const c = scopriCampiFattura(campiLista, cu.campi);
  const testo = testoCampo(task, c.totale.id) || testoCampo(task, c.totaleProforma.id);
  if (testo === '' || Math.round(Number(testo.replace(',', '.')) * 100) !== Math.round(Number(f.totale) * 100))
    throw ko('importo_diverso', 'Il totale della task non coincide con quello della fattura: controlla t-fattura. Nessun numero consumato.');
}

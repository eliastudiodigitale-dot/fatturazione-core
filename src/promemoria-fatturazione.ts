// Promemoria di Fatturazione (#203, #205): proforme da incassare e documenti pagati da inviare allo SDI. Funzioni pure sugli stati appena letti da ClickUp
// (src/allineamento-clickup.ts): nessuna richiesta in più, nessuna scrittura. Di un documento escono solo tipo, numero e anno: mai cliente né importo (#63, #77).
import type { StatoTask } from './storico-clickup.js';

export type SogliaPromemoria = 'incasso_20' | 'incasso_10' | 'sdi_10';

export interface Promemoria {
  soglia: SogliaPromemoria;
  /** Serve solo alla deduplica: non compare in nessun testo. */
  taskId: string;
  tipo: 'proforma' | 'fattura';
  numero: number;
  anno: number;
}

/** La riga di `documenti` di una task: ripiego per data e anno, e fonte. */
export interface DocumentoDiTask {
  tipo: string;
  numero: number;
  anno: number;
  /** AAAA-MM-GG (Roma); per le proforme è il giorno di data_riserva. */
  data: string;
  stato: string;
  fonte: string;
  clickup_task_id: string | null;
}

export const codicePromemoria = (s: SogliaPromemoria) => `promemoria_${s}`;

/** Fonti già incassate: la loro fattura nasce "complete" e non genera avvisi SDI (#205). */
const FONTI_INCASSATE = ['stripe', 'gocardless'];

/** Giorni di calendario tra due date AAAA-MM-GG: contati in UTC, quindi il cambio d'ora non sposta nulla. */
const giorniTra = (da: string, a: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${da}T00:00:00Z`)) / 86_400_000);

/** Gli avvisi dovuti oggi (`oggi`: AAAA-MM-GG, Roma). Senza una data da cui contare non c'è avviso: nulla si inventa (#194). */
export function promemoriaDovuti(stati: Iterable<[string, StatoTask]>, documenti: readonly DocumentoDiTask[], oggi: string): Promemoria[] {
  const perTask = new Map<string, DocumentoDiTask[]>();
  for (const d of documenti) if (d.clickup_task_id) perTask.set(d.clickup_task_id, [...(perTask.get(d.clickup_task_id) ?? []), d]);

  const out: Promemoria[] = [];
  for (const [taskId, t] of stati) {
    if (t.archiviata || t.notaCredito) continue;
    const righe = perTask.get(taskId) ?? [];
    const riga = (tipo: string, numero: number | undefined) => {
      const stesse = righe.filter((d) => d.tipo === tipo && d.numero === numero);
      return stesse.find((d) => d.stato !== 'annullato') ?? stesse[0];
    };
    const dataProforma = t.dataPf ?? riga('proforma', t.numeroPf)?.data;
    const voce = (soglia: SogliaPromemoria, tipo: 'proforma' | 'fattura', numero: number, da: string) => {
      const d = riga(tipo, numero);
      if (d?.stato === 'annullato') return;
      const anno = d?.anno ?? t.anno ?? Number(((tipo === 'fattura' ? t.dataFt : t.dataPf) ?? da).slice(0, 4));
      out.push({ soglia, taskId, tipo, numero, anno });
    };

    if (t.significato === 'aperta') {
      if (t.incassoSegnato || t.numeroPf === undefined || !dataProforma) continue;
      const giorni = giorniTra(dataProforma, oggi);
      // Oltre i 20 giorni vale solo l'avviso dei 20: quello dei 10, se non è partito, non parte più.
      if (giorni >= 10) voce(giorni >= 20 ? 'incasso_20' : 'incasso_10', 'proforma', t.numeroPf, dataProforma);
    } else if (t.significato === 'pagata') {
      if (righe.some((d) => FONTI_INCASSATE.includes(d.fonte))) continue;
      const da = t.incasso ?? dataProforma;
      const tipo = t.numeroFt !== undefined ? 'fattura' : 'proforma';
      const numero = t.numeroFt ?? t.numeroPf;
      if (numero === undefined || !da || giorniTra(da, oggi) < 10) continue;
      voce('sdi_10', tipo, numero, da);
    }
  }
  return out;
}

const GRUPPI_MESSAGGIO: [SogliaPromemoria, string][] = [
  ['incasso_20', 'Da incassare da 20 giorni'],
  ['incasso_10', 'Da incassare da 10 giorni'],
  ['sdi_10', 'Da inviare allo SDI'],
];

/** Il solo messaggio Telegram di un giro: "Da incassare da 20 giorni: proforma 7/2026, 9/2026. Da inviare allo SDI: proforma 5/2026". */
export function messaggioPromemoria(voci: readonly Promemoria[], max: number): string {
  const coda = (n: number) => `. Altri ${n}: portale > Gestione > Avvisi`;
  let testo = '';
  let messe = 0;
  for (const [soglia, etichetta] of GRUPPI_MESSAGGIO) {
    // Prima le proforme, poi le fatture, in ordine di anno e numero.
    const delGruppo = voci.filter((v) => v.soglia === soglia).sort((a, b) => Number(a.tipo === 'fattura') - Number(b.tipo === 'fattura') || a.anno - b.anno || a.numero - b.numero);
    let tipoPrima: string | undefined;
    for (const v of delGruppo) {
      const inizio = tipoPrima === undefined ? `${testo ? '. ' : ''}${etichetta}: ` : ', ';
      const pezzo = `${inizio}${v.tipo === tipoPrima ? '' : `${v.tipo} `}${v.numero}/${v.anno}`;
      if (testo.length + pezzo.length + coda(voci.length).length > max) return testo + coda(voci.length - messe);
      testo += pezzo;
      tipoPrima = v.tipo;
      messe++;
    }
  }
  return testo;
}

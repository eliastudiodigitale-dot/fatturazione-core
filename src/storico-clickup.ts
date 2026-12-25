// Lettura della lista "proforme e fatture" di ClickUp e mappatura (#189, #191): le righe di `documenti` che ne nascono e lo stato di ogni task.
// Sola lettura: nessuna scrittura in ClickUp, nessun numero riservato, nessuna email. Qui non si tocca il DB (lo fa src/allineamento-clickup.ts).
// `leggiStorico` (lettura) e `mappaStorico` (funzione pura) sono separate. Del cliente si legge solo il nome (dal campo relazione), per l'elenco
// "Da sistemare in ClickUp": resta in RAM, mai nel DB, nei log o nel registro (#59, #74).
import { campoBusiness, norm, traduttoreVoci } from './business-clickup.js';
import type { PortaleClickUp } from './clickup-cache.js';
import { T_DATA, T_NUMERO, numeroScritto, trova } from './clickup-campi.js';
import { chiaviIn, chiaveDocumento, type CampoLista, type TaskCrm } from './clickup.js';
import type { Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { STATI_COMPLETATO, STATI_PAGATA, scopriCampiFattura } from './fattura-sdi.js';
import { oggiRoma } from './pagamenti.js';
import { STATO_ANNULLATA } from './proforma-annullo.js';
import { STATO_PF_INVIATA, scopriRelazioni } from './proforma-approvazione.js';
import { STATO_BOZZA } from './proforme-bozze.js';
import { vero } from './proforme-da-approvare.js';

type ClickUpCfg = NonNullable<Config['clickup']>;
export type TipoStorico = 'proforma' | 'fattura';

export interface RigaStorico {
  tipo: TipoStorico;
  anno: number;
  numero: number;
  /** AAAA-MM-GG (Roma). */
  data: string;
  totale: number;
  stato: 'creato' | 'annullato' | 'inviato_sdi';
  /** Id dello spazio, solo se la voce Business corrisponde a una sola attività della tabella: mai inventata (#187). */
  attivita: string | null;
  task_id: string;
  /** Solo fatture pagate: giorno dell'incasso (approssimato se manca d-incasso, #120). */
  incasso: string | null;
  /** Chiavi documento scritte nella task (#16): servono a riconoscere i documenti del servizio. */
  chiavi: string[];
  /** Nome della task e del cliente: solo per l'elenco "Da sistemare", in RAM. */
  documento: string;
  cliente: string | null;
  /** Task archiviata in ClickUp. */
  archiviata?: boolean;
}

export interface EsclusoStorico {
  task_id: string;
  tipo: TipoStorico | 'nota_credito';
  anno: number | null;
  numero: number | null;
  motivo: string;
  /** Il campo "Anno" non è valido o non sta con la data, qualunque sia il motivo dell'esclusione. */
  annoSporco?: boolean;
  chiavi: string[];
  documento: string;
  cliente: string | null;
  archiviata?: boolean;
}

export interface Mappatura {
  righe: RigaStorico[];
  esclusi: EsclusoStorico[];
  note_credito: EsclusoStorico[];
  /** Task principali senza nr-proforma né nr-fattura (vuoti o 0) che non sono note di credito: non sono documenti, si contano soltanto. */
  senza_numero: string[];
  conclusi_senza_fattura: number;
  /** Stato di ogni task della lista, per seguire i documenti già nel DB. Nessun nome. */
  stati: Map<string, StatoTask>;
  /** I campi d'incasso ci sono nella lista: senza, un incasso "vuoto" non vuol dire "tolto". */
  campiIncasso: { data: boolean; pagata: boolean };
}

/** Ciò che una task dice di un documento: stato, attività, numeri, date, importi, incasso. Nessun nome. */
export interface StatoTask {
  stato: string;
  significato: SignificatoStato | undefined;
  attivita: string | null;
  numeroPf?: number;
  numeroFt?: number;
  dataPf?: string;
  dataFt?: string;
  totalePf?: number;
  totaleFt?: number;
  /** Il solo t-fattura, senza ripiego: è quello che seguono i documenti già nel DB (vuoto o illeggibile: non cambiano). */
  tFattura?: number;
  /** Nota di credito: nr-nota, t-nota, d-nota. */
  numeroNota?: number;
  totaleNota?: number;
  dataNota?: string;
  /** d-incasso, se valorizzata. */
  incasso?: string;
  /** d-incasso valorizzata o casella pagata: le sole prove d'incasso per i documenti del servizio. */
  incassoSegnato: boolean;
  /** Campo "Anno", se scritto con quattro cifre. */
  anno?: number;
  archiviata?: boolean;
  notaCredito?: boolean;
}

export type SignificatoStato = 'aperta' | 'pagata' | 'completata' | 'conclusa_contanti' | 'annullata' | 'bozza';

/**
 * Significato degli stati della lista: l'unico punto in cui si interpretano. "completato" e "complete" (fattura inviata allo SDI) valgono anche come
 * fattura pagata SOLO per i documenti `storico`. Uno stato che non è qui non si interpreta (la task va tra quelle da sistemare), salvo il tipo "open"
 * di ClickUp, cioè lo stato iniziale: bozza.
 */
const SIGNIFICATI: ReadonlyMap<string, SignificatoStato> = new Map<string, SignificatoStato>([
  [norm(STATO_PF_INVIATA), 'aperta'],
  ...STATI_PAGATA.map((s) => [norm(s), 'pagata'] as const),
  ...STATI_COMPLETATO.map((s) => [norm(s), 'completata'] as const),
  [norm('concluso-cash'), 'conclusa_contanti'],
  [norm(STATO_ANNULLATA), 'annullata'],
  [norm('annullato'), 'annullata'],
  [norm('bozza'), 'bozza'],
  [norm(STATO_BOZZA), 'bozza'],
]);
export const significato = (s: TaskCrm['stato']): SignificatoStato | undefined => SIGNIFICATI.get(norm(s.nome)) ?? (s.tipo === 'open' ? 'bozza' : undefined);

/** I documenti con questo significato ("concluso-cash") il portale non li mostra: elenchi, dettaglio, ricerca, CSV. Righe nel DB, contatori e controlli restano. */
export const SIGNIFICATO_NASCOSTO: SignificatoStato = 'conclusa_contanti';

/**
 * Proforma "concluso-cash" senza numero di fattura: conclusa, senza fattura, fuori dal fatturato (si importa solo la proforma, che nel fatturato non entra).
 * Scelta DA CONFERMARE con Elia: sta solo qui.
 */
const conclusaSenzaFattura = (stato: SignificatoStato | undefined, haFattura: boolean): boolean => stato === 'conclusa_contanti' && !haFattura;

export interface LetturaStorico {
  task: TaskCrm[];
  campi: CampoLista[];
  attivitaDiVoce: (voce: string) => string | undefined;
}

export type LettoreStorico = Pick<PortaleClickUp, 'campiLista' | 'nomeSpazio' | 'taskDocumenti'>;

/** Una sola lettura della lista (chiuse e archiviate comprese) e dei nomi delle attività date. */
export async function leggiStorico(portale: LettoreStorico, cu: ClickUpCfg, attivita: string[]): Promise<LetturaStorico> {
  const campi = await portale.campiLista(cu.listId.fattura);
  const attivitaDiVoce = await traduttoreVoci(portale, attivita);
  return { campi, attivitaDiVoce, task: await portale.taskDocumenti(cu.listId.fattura) };
}

/** Funzione pura. Nessun anno minimo; il limite in alto è l'anno di `oggi` (Europe/Rome). Un campo "Anno" che non sta con la data è un dato da sistemare. */
export function mappaStorico(lettura: LetturaStorico, cu: ClickUpCfg, oggi: string): Mappatura {
  const annoCorrente = Number(oggi.slice(0, 4));
  const { task, campi, attivitaDiVoce } = lettura;
  const c = scopriCampiFattura(campi, cu.campi);
  const idNumeroPf = trova(campi, ['nr-proforma'], T_NUMERO, cu.campi.numero.proforma).id;
  const mancanti = [!idNumeroPf && 'nr-proforma', !c.numero.id && 'nr-fattura', !c.totaleProforma.id && 't-proforma'].filter(Boolean);
  if (mancanti.length) throw new ErroreCrm(422, `nella lista "proforme e fatture" manca il campo ${mancanti.join(', ')} (o è doppio o di tipo diverso)`, { codice: 'campi_storico_mancanti' });
  const idAnno = trova(campi, ['Anno'], ['number', 'currency', 'short_text', 'text', 'drop_down'], cu.campi.anno).id;
  const idDocumento = trova(campi, ['d-documento'], T_DATA, cu.campi.dataDocumento).id;
  const idTipoDoc = trova(campi, ['tipo-doc'], ['drop_down', 'short_text', 'text']).id;
  const idNota = trova(campi, ['nr-nota'], T_NUMERO).id;
  const idTotaleNota = trova(campi, ['t-nota'], ['currency', 'number']).id;
  const idDataNota = trova(campi, ['d-nota'], T_DATA).id;
  const idBusiness = campoBusiness(campi)?.id;
  const idCliente = scopriRelazioni(campi, [], cu.campi).documento.clienteRif;
  const idChiave = trova(campi, ['Chiave documento', 'chiave'], ['short_text', 'text'], cu.campi.chiave).id;

  const out: Mappatura = { righe: [], esclusi: [], note_credito: [], senza_numero: [], conclusi_senza_fattura: 0, stati: new Map(), campiIncasso: { data: Boolean(c.dataIncasso.id), pagata: Boolean(c.pagata.id) } };
  for (const t of task) {
    const testo = (id?: string): string => {
      const v = id ? t.campi[id] : null;
      return (Array.isArray(v) ? v.join(' ') : (v ?? '')).trim();
    };
    const numerico = (id?: string): number => (testo(id) === '' ? Number.NaN : Number(testo(id).replace(',', '.')));
    const giorno = (id?: string): string | undefined => {
      const ms = Number(testo(id));
      return Number.isFinite(ms) && ms > 0 ? oggiRoma(new Date(ms)) : undefined;
    };
    const importo = (id?: string): number | undefined => {
      const n = numerico(id);
      return Number.isFinite(n) && n >= 0 && n < 1e10 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? Math.round(n * 100) / 100 : undefined;
    };
    const cliente = (idCliente ? t.relazioni[idCliente]?.map((r) => r.nome).filter(Boolean).join(', ') : '') || null;
    const chiavi = chiaviIn(testo(idChiave)).map((k) => chiaveDocumento(k.tipo, k.anno, k.numero));
    const voce = { task_id: t.id, documento: t.nome, cliente, chiavi, ...(t.archiviata ? { archiviata: true } : {}) };
    const stato = significato(t.stato);
    const attivita = (idBusiness && testo(idBusiness) ? attivitaDiVoce(testo(idBusiness)) : undefined) ?? null;
    const intero = (id?: string): number | undefined => (numeroScritto(testo(id)) && Number.isInteger(numerico(id)) ? numerico(id) : undefined);
    const incassoScritto = giorno(c.dataIncasso.id);
    const notaCredito = norm(testo(idTipoDoc)) === 'notacredito' || numeroScritto(testo(idNota));
    out.stati.set(t.id, {
      stato: t.stato.nome,
      significato: stato,
      attivita,
      numeroPf: intero(idNumeroPf),
      numeroFt: intero(c.numero.id),
      dataPf: giorno(idDocumento),
      dataFt: giorno(c.data.id),
      totalePf: importo(c.totaleProforma.id),
      totaleFt: importo(testo(c.totale.id) !== '' ? c.totale.id : c.totaleProforma.id),
      tFattura: importo(c.totale.id),
      numeroNota: intero(idNota),
      totaleNota: importo(idTotaleNota),
      dataNota: giorno(idDataNota),
      incasso: incassoScritto,
      incassoSegnato: testo(c.dataIncasso.id) !== '' || vero(t.campi[c.pagata.id ?? '']),
      ...(/^\d{4}$/.test(testo(idAnno)) ? { anno: Number(testo(idAnno)) } : {}),
      ...(t.archiviata ? { archiviata: true } : {}),
      ...(notaCredito ? { notaCredito: true } : {}),
    });
    const haPf = numeroScritto(testo(idNumeroPf));
    const haFt = numeroScritto(testo(c.numero.id));

    if (notaCredito) {
      const n = numerico(idNota);
      out.note_credito.push({ ...voce, tipo: 'nota_credito', anno: null, numero: Number.isInteger(n) && n > 0 ? n : null, motivo: 'nota di credito: non importata' });
      continue;
    }
    if (!haPf && !haFt) {
      // Senza numeri non è né una proforma né una fattura. Le subtask sono righe di un documento e non si contano.
      if (!t.parent) out.senza_numero.push(t.id);
      continue;
    }
    const annoScritto = testo(idAnno);
    const annoDa = (data?: string): number | undefined => (/^\d{4}$/.test(annoScritto) ? Number(annoScritto) : data ? Number(data.slice(0, 4)) : undefined);
    // "Anno" scritto ma non di quattro cifre, o lontano più di un anno dalla data: dato sporco, non si indovina.
    const annoSporco = (data?: string): boolean => annoScritto !== '' && (!/^\d{4}$/.test(annoScritto) || (data !== undefined && Math.abs(Number(annoScritto) - Number(data.slice(0, 4))) > 1));

    const riga = (tipo: TipoStorico, numero: number, anno: number | undefined, data: string | undefined, totale: number | undefined) => {
      const escludi = (motivo: string) => void out.esclusi.push({ ...voce, tipo, anno: anno ?? null, numero: Number.isInteger(numero) ? numero : null, motivo, ...(annoSporco(data) ? { annoSporco: true } : {}) });
      if (stato === 'bozza') return escludi('in bozza');
      if (stato === undefined) return escludi(`stato non riconosciuto: ${t.stato.nome}`);
      const assenti = [!(Number.isInteger(numero) && numero > 0 && numero < 1e9) && 'numero', anno === undefined && 'anno', !data && 'data', totale === undefined && 'totale'].filter(Boolean);
      if (assenti.length) return escludi(`dati mancanti: ${assenti.join(', ')}`);
      if (annoSporco(data)) return escludi('campo Anno non valido');
      if (tipo === 'fattura' && stato === 'annullata') return escludi('fattura su una task annullata');
      if (anno! > annoCorrente) return escludi('anno nel futuro');
      let incasso: string | null = null;
      if (tipo === 'fattura' && totale! > 0 && (out.stati.get(t.id)!.incassoSegnato || stato === 'pagata' || stato === 'completata' || stato === 'conclusa_contanti')) {
        const g = incassoScritto ?? giorno(c.data.id) ?? data!;
        if (g <= oggi) incasso = g;
      }
      // Fattura "pf inviata" o "pagata": non ancora inviata allo SDI, come la seguirà l'allineamento (#207).
      const statoRiga = tipo === 'fattura' ? (stato === 'aperta' || stato === 'pagata' ? 'creato' : 'inviato_sdi') : stato === 'annullata' ? 'annullato' : 'creato';
      out.righe.push({ ...voce, tipo, anno: anno!, numero, data: data!, totale: totale!, stato: statoRiga, attivita, incasso });
    };

    if (haPf) {
      const data = giorno(idDocumento);
      riga('proforma', numerico(idNumeroPf), annoDa(data), data, importo(c.totaleProforma.id));
      if (conclusaSenzaFattura(stato, haFt)) out.conclusi_senza_fattura++;
    }
    if (haFt) {
      const dataFattura = giorno(c.data.id);
      const data = dataFattura ?? giorno(idDocumento);
      const anno = dataFattura ? Number(dataFattura.slice(0, 4)) : annoDa(data);
      riga('fattura', numerico(c.numero.id), anno, data, importo(testo(c.totale.id) !== '' ? c.totale.id : c.totaleProforma.id));
    }
  }
  return out;
}

const CAMPO_DEL_DATO: Record<string, Record<TipoStorico, string>> = {
  numero: { proforma: 'nr-proforma', fattura: 'nr-fattura' },
  totale: { proforma: 't-proforma', fattura: 't-fattura' },
  data: { proforma: 'd-documento', fattura: 'd-fattura' },
  anno: { proforma: 'Anno', fattura: 'Anno' },
};
const AZIONI: Record<string, string> = {
  'numero doppio in ClickUp': 'Lascia il numero su una sola task',
  'nel portale questo numero è di un’altra task': 'Correggi il numero',
  'numero già nel portale, senza task collegata': 'Controlla il numero',
  'Chiave documento di un’altra task': 'Svuota Chiave documento',
  'numero oltre il contatore': 'Controlla il numero',
  'in bozza': 'Cambia stato o togli il numero',
  'campo Anno non valido': 'Correggi Anno',
  'fattura su una task annullata': 'Svuota nr-fattura o cambia stato',
  'anno nel futuro': 'Correggi Anno e data',
  'nota di credito: non importata': 'Resta solo in ClickUp',
  'Business vuoto o non riconosciuto': 'Scegli Business',
  'salvataggio non riuscito': 'Si riprova da solo: vedi il log',
};

/** Cosa fare in ClickUp per un motivo di "Da sistemare", in poche parole (#186). */
export function cosaFare(motivo: string, tipo: EsclusoStorico['tipo']): string {
  if (motivo.startsWith('dati mancanti: ')) {
    const campi = motivo.slice('dati mancanti: '.length).split(', ').map((d) => {
      const c = CAMPO_DEL_DATO[d];
      if (!c) return d;
      return tipo === 'fattura' ? c.fattura : c.proforma;
    });
    return `Compila ${campi.join(', ')}`;
  }
  if (motivo.startsWith('stato non riconosciuto')) return 'Usa uno stato previsto';
  if (motivo.startsWith('la task ha già nel portale')) return 'Rimetti il numero di prima';
  return AZIONI[motivo] ?? '';
}

// Flusso proforme, pezzo P1 (#103, #62, #64, #68): quali progetti hanno la casella "proforma" vera e aspettano di essere approvati.
// Logica portata dal flusso n8n (n8n/auto-proforma-servizio.json, nodo "Code in JavaScript"): stessi nomi di campo (alias), stessa regola di
// ammissibilità (pubTrackId non vuoto, casella proforma vera, pf-creata non vera, cliente collegato). Il totale è il campo "valorepf" del progetto (#193).
//
// Nessun dato salvato (#59, #74, #97): la bozza è il progetto stesso in ClickUp con la casella vera. Questo modulo non scrive nel DB, su disco o nei log:
// restituisce righe che chi chiama usa in memoria. Nei log e negli avvisi finiscono solo conteggi, id di liste e nomi di campi, mai nomi di progetti
// o di clienti, mai importi. I campi si trovano per nome nella lista (#86): nel dubbio (mancante, ambiguo, di tipo inatteso) la lista non si legge
// (fail closed, #4) e l'esito lo dice. In P1 non si scrive su ClickUp: niente anteprima, approvazione, riserva, email (pezzi successivi).
import { ErroreClickUp, type CampoLista, type FiltriTask, type TaskCrm } from './clickup.js';
import { TIPI_RELAZIONE } from './clickup-campi.js';
import { businessDiAttivita, erroreDefinitivo, nomiDellAttivita } from './business-clickup.js';
import type { ListaProgetti } from './config.js';

// ---------------------------------------------------------------- campi per nome (alias del flusso n8n)

export type ChiaveCampoProgetto = 'pubTrackId' | 'proforma' | 'pfCreata' | 'cliente' | 'firmatoPer' | 'sconto' | 'extra' | 'spese' | 'inviapf' | 'emailLavoro' | 'valorepf' | 'preventivo';

/** Alias come nel nodo n8n (FIELD_ALIASES), nell'ordine di preferenza. */
const ALIAS: Record<ChiaveCampoProgetto, string[]> = {
  pubTrackId: ['pubtrackid', 'pub track id'],
  proforma: ['proforma', 'stato proforma'],
  pfCreata: ['pf-creata', 'pf creata', 'pfcreata'],
  cliente: ['cliente'],
  firmatoPer: ['firmato per'],
  sconto: ['sconto appl', 'sconto appl.', 'sconto', 'sconto applicato'],
  extra: ['extra'],
  spese: ['spese'],
  inviapf: ['inviapf', 'invia proforma', 'inviaproforma'],
  emailLavoro: ['email lavoro'],
  // valorepf è il totale della proforma (campo di calcolo del progetto, #193), preventivo la riga "Preventivo" dei totali
  valorepf: ['valorepf', 'valore pf', 'valore proforma'],
  preventivo: ['preventivo'],
};

/** Nome del campo come lo vede Elia in ClickUp (per gli avvisi e il portale: mai id, mai valori). */
export const ETICHETTA_CAMPO: Record<ChiaveCampoProgetto, string> = {
  pubTrackId: 'pubTrackId', proforma: 'proforma', pfCreata: 'pf-creata', cliente: 'cliente', firmatoPer: 'Firmato per',
  sconto: 'Sconto appl.', extra: 'Extra', spese: 'spese', inviapf: 'inviapf', emailLavoro: 'email lavoro', valorepf: 'valorepf', preventivo: 'Preventivo',
};

/** Senza questi la lista non si legge: non si saprebbe cosa è già stato fatto, o chi è il cliente, o quanto vale il progetto (fail closed). */
export const CAMPI_OBBLIGATORI: ChiaveCampoProgetto[] = ['pubTrackId', 'proforma', 'pfCreata', 'cliente', 'firmatoPer'];
const TIPI_ATTESI: Partial<Record<ChiaveCampoProgetto, string[]>> = { proforma: ['checkbox'], pfCreata: ['checkbox'], cliente: TIPI_RELAZIONE };

/** Come normName del flusso n8n: senza accenti, minuscolo, ogni sequenza non alfanumerica diventa uno spazio. */
export function normNome(s: string): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface CampiProgetto {
  ids: Partial<Record<ChiaveCampoProgetto, string>>;
  /** Obbligatori non trovati. */
  mancanti: ChiaveCampoProgetto[];
  /** Più campi con lo stesso nome (nessuno si sceglie). */
  ambigui: ChiaveCampoProgetto[];
  /** Trovati ma di un tipo diverso dall'atteso (casella o relazione). */
  incerti: ChiaveCampoProgetto[];
  /** Facoltativi assenti o ambigui: si leggono come vuoti. */
  assentiFacoltativi: ChiaveCampoProgetto[];
  /** Tra gli assenti facoltativi, quelli con più campi dello stesso nome: il valore c'è ma non si sa quale sia. */
  doppi: ChiaveCampoProgetto[];
}

/** Il campo di una lista per chiave: il primo alias che trova uno o più campi; più di uno = ambiguo (diverso da n8n, che prendeva l'ultimo). */
function perAlias(campi: CampoLista[], k: ChiaveCampoProgetto): { campo?: CampoLista; ambiguo: boolean } {
  for (const a of ALIAS[k].map(normNome)) {
    const trovati = campi.filter((c) => normNome(c.name) === a);
    if (trovati.length === 1) return { campo: trovati[0], ambiguo: false };
    if (trovati.length > 1) return { ambiguo: true };
  }
  return { ambiguo: false };
}

export function scopriCampiProgetto(campi: CampoLista[]): CampiProgetto {
  const out: CampiProgetto = { ids: {}, mancanti: [], ambigui: [], incerti: [], assentiFacoltativi: [], doppi: [] };
  for (const k of Object.keys(ALIAS) as ChiaveCampoProgetto[]) {
    const obbligatorio = CAMPI_OBBLIGATORI.includes(k);
    const { campo, ambiguo } = perAlias(campi, k);
    if (ambiguo) {
      if (obbligatorio) out.ambigui.push(k);
      else {
        out.assentiFacoltativi.push(k);
        out.doppi.push(k);
      }
      continue;
    }
    if (!campo) {
      if (obbligatorio) out.mancanti.push(k);
      else out.assentiFacoltativi.push(k);
      continue;
    }
    const tipi = TIPI_ATTESI[k];
    if (tipi && !tipi.includes(campo.type)) {
      if (obbligatorio) out.incerti.push(k);
      else out.assentiFacoltativi.push(k);
      continue;
    }
    out.ids[k] = campo.id;
  }
  return out;
}

/** Vero se la lista si può leggere: tutti gli obbligatori trovati, uno solo per nome, del tipo giusto. */
export const campiAffidabili = (c: CampiProgetto): boolean => c.mancanti.length === 0 && c.ambigui.length === 0 && c.incerti.length === 0;

// ---------------------------------------------------------------- valori (porting di n8n)

/** isTrue di n8n: la casella arriva da ClickUp come "true"/"false". */
export function vero(v: unknown): boolean {
  if (v === true || v === 1) return true;
  const s = String(v ?? '').trim().toLowerCase();
  return ['1', 'true', 'yes', 'si', 'y', 'on', 'checked'].includes(s);
}

/** toNumber di n8n: "717,80", "1.234,56", "1,234.56", "€ 50", "1.234" (migliaia) e "717.80" (decimali). Non numerico = 0. */
export function numeroDi(v: unknown): number {
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  let s = String(v).trim();
  if (!s) return 0;
  s = s.replace(/\s/g, '').replace(/€/g, '');
  const virgola = s.includes(',');
  const punto = s.includes('.');
  if (virgola && punto) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (virgola) {
    s = s.replace(',', '.');
  } else if (punto) {
    const parti = s.split('.');
    if (parti.length > 2) s = parti.join('');
    else if (parti.length === 2 && /^\d{3}$/.test(parti[1]!)) s = parti[0]! + parti[1]!;
  }
  s = s.replace(/[^\d.-]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Numero di un campo di ClickUp: punto decimale (campi numerici, valuta e di calcolo) o scritto all'italiana ("1.234,56"), arrotondato a 2 decimali.
 * Qualsiasi altra cosa è null: mai cifre pescate da un testo ("12abc" non è 12).
 */
export function numeroStretto(v: unknown): number | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  let s = String(v).replace(/[\s€]/g, '');
  if (/^-?(\d+|\d{1,3}(\.\d{3})+),\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && Math.abs(n) < 1e12 ? Math.round(Number(`${n.toFixed(6)}e2`)) / 100 : null;
}

/** Importo valorizzato e positivo, altrimenti null (vuoto, zero, negativo, non numerico). */
export function importoDi(v: unknown): number | null {
  const n = numeroStretto(v);
  return n !== null && n > 0 ? n : null;
}

const testoOVuoto = (v: string | string[] | null | undefined): string => (typeof v === 'string' ? v.trim() : '');

// ---------------------------------------------------------------- selezione

export type ProblemaProforma = 'email_mancante' | 'totale_zero' | 'business_non_riconosciuto';

export interface Candidato {
  task: TaskCrm;
  clienteId: string;
  clienteNome: string | null;
  /** Quando è stata chiesta (inviapf, altrimenti ultima modifica, altrimenti creazione), in ms; 0 se non si sa. */
  richiestaMs: number;
  totale: number;
  email: boolean;
}

/**
 * Task ammissibili come in n8n: solo progetti (task padre, non archiviati), casella proforma vera, pubTrackId non vuoto, pf-creata non vera, cliente
 * collegato. Una proforma per progetto (per id della task). Ordine di richiesta crescente (la più vecchia per prima), a parità per id.
 */
export function selezionaProgetti(tasks: TaskCrm[], ids: Partial<Record<ChiaveCampoProgetto, string>>): Candidato[] {
  const { proforma, pubTrackId, pfCreata, cliente } = ids;
  if (!proforma || !pubTrackId || !pfCreata || !cliente) return [];
  const viste = new Set<string>();
  const out: Candidato[] = [];
  for (const t of tasks) {
    if (viste.has(t.id) || t.parent || t.archiviata) continue;
    if (!vero(t.campi[proforma]) || vero(t.campi[pfCreata]) || testoOVuoto(t.campi[pubTrackId]) === '') continue;
    const rel = t.relazioni[cliente]?.[0];
    if (!rel?.id) continue;
    viste.add(t.id);
    const letto = (k: ChiaveCampoProgetto) => (ids[k] ? t.campi[ids[k]!] : undefined);
    const inviapf = numeroDi(letto('inviapf'));
    out.push({
      task: t,
      clienteId: rel.id,
      clienteNome: testoOVuoto(rel.nome) || null,
      richiestaMs: inviapf > 0 ? inviapf : (t.modificata ?? t.creata)?.getTime() ?? 0,
      totale: importoDi(letto('valorepf')) ?? 0,
      email: /\S+@\S+/.test(testoOVuoto(letto('emailLavoro') as string | null | undefined)),
    });
  }
  return out.sort((a, b) => a.richiestaMs - b.richiestaMs || a.task.id.localeCompare(b.task.id));
}

// ---------------------------------------------------------------- lettura

/** Ciò che serve di ClickUp; il lavoro periodico passa dall'API in corsia background, il portale dallo strato con la cache di 3 minuti (#65). */
export interface FonteProforme {
  campiLista(lista: string): Promise<CampoLista[]>;
  /** Task della lista con i filtri dati (casella vera): non archiviate. `vecchio` = ClickUp non risponde e arriva il dato in cache scaduto. */
  elenco(lista: string, filtri: Pick<FiltriTask, 'campi' | 'soloPadri'>): Promise<{ task: TaskCrm[]; vecchio: boolean }>;
  nomeSpazio(spazioId: string): Promise<string>;
  /** Titolo della scheda cliente, se la relazione non porta il nome (solo il portale). */
  nomeCliente?(clienteId: string): Promise<string | null>;
}

export interface OpzioniLettura {
  /** Controlla anche il campo Business della lista e la voce dell'attività (una richiesta per lista: serve solo al portale). */
  verificaBusiness?: boolean;
}

export type StatoLista = 'ok' | 'campi_non_affidabili' | 'rifiutata';
export type EsitoBusiness = 'ok' | 'campo_mancante' | 'voce_mancante' | 'non_verificato';

export interface EsitoLista {
  attivita: string;
  lista: string;
  stato: StatoLista;
  /** Solo nomi di campo (mai valori): per `campi_non_affidabili`. */
  campi_mancanti: ChiaveCampoProgetto[];
  campi_ambigui: ChiaveCampoProgetto[];
  campi_incerti: ChiaveCampoProgetto[];
  /** Facoltativi assenti: sconto, extra, spese, inviapf, email lavoro (si leggono come vuoti). */
  campi_facoltativi_assenti: ChiaveCampoProgetto[];
  business: EsitoBusiness;
  /** Stato HTTP del rifiuto di ClickUp, se `rifiutata`. */
  status?: number;
  /** Quanti progetti ammissibili in questa lista. */
  trovate: number;
}

export interface ProformaDaApprovare {
  /** Numero provvisorio di elenco (B1, B2...): solo un'etichetta di questa lettura, cambia quando l'elenco cambia; non è un numero di documento. */
  numero: string;
  /** Id della task del progetto in ClickUp. */
  task_id: string;
  progetto: string;
  cliente: string | null;
  totale: number;
  /** Id dello spazio ClickUp (#73). */
  attivita: string;
  /** Nome dello spazio, se letto (solo con la verifica del Business). */
  attivita_nome: string | null;
  /** Quando è stata chiesta (inviapf o ultima modifica), ISO; null se non si sa. */
  richiesta_il: string | null;
  problemi: ProblemaProforma[];
}

export interface LetturaProforme {
  proforme: ProformaDaApprovare[];
  liste: EsitoLista[];
  /** Vero se almeno una lista viene da un dato in cache scaduto (ClickUp non rispondeva). */
  vecchio: boolean;
}

/** Quanti nomi di cliente si cercano al massimo con una lettura in più (solo se la relazione non porta il nome). */
const NOMI_CLIENTE_MAX = 30;

const rifiuto = (e: unknown): number | undefined => (erroreDefinitivo(e) ? (e as ErroreClickUp).status : undefined);

/**
 * Legge le liste configurate e restituisce i progetti da approvare. Un rifiuto 4xx di ClickUp su una lista (id sbagliato) la segna `rifiutata` e passa
 * alle altre; un guasto (rete, 429, 5xx, coda piena) risale a chi chiama. Con più liste, l'ordine B# è unico, per data di richiesta.
 */
export async function leggiProformeDaApprovare(fonte: FonteProforme, liste: ListaProgetti[], o: OpzioniLettura = {}): Promise<LetturaProforme> {
  const esiti: EsitoLista[] = [];
  const righe: { c: Candidato; l: ListaProgetti; nomeAttivita: string | null; businessOk: boolean }[] = [];
  let vecchio = false;
  for (const l of liste) {
    const base: EsitoLista = { attivita: l.attivita, lista: l.lista, stato: 'ok', campi_mancanti: [], campi_ambigui: [], campi_incerti: [], campi_facoltativi_assenti: [], business: 'non_verificato', trovate: 0 };
    try {
      const campi = await fonte.campiLista(l.lista);
      const f = scopriCampiProgetto(campi);
      base.campi_mancanti = f.mancanti;
      base.campi_ambigui = f.ambigui;
      base.campi_incerti = f.incerti;
      base.campi_facoltativi_assenti = f.assentiFacoltativi;
      if (!campiAffidabili(f)) {
        esiti.push({ ...base, stato: 'campi_non_affidabili' });
        continue;
      }
      const letto = await fonte.elenco(l.lista, { campi: [{ campoId: f.ids.proforma!, valore: true }], soloPadri: true });
      vecchio = vecchio || letto.vecchio;
      const candidati = selezionaProgetti(letto.task, f.ids);
      base.trovate = candidati.length;
      let nomeAttivita: string | null = null;
      let businessOk = true;
      if (o.verificaBusiness) {
        const b = await businessDiAttivita(fonte, campi, l.attivita);
        base.business = b.ok ? 'ok' : b.motivo;
        businessOk = b.ok;
        const n = await nomiDellAttivita(fonte, l.attivita);
        nomeAttivita = n.spazio || null;
      }
      esiti.push(base);
      for (const c of candidati) righe.push({ c, l, nomeAttivita, businessOk });
    } catch (e) {
      const status = rifiuto(e);
      if (status === undefined) throw e;
      esiti.push({ ...base, stato: 'rifiutata', status });
    }
  }
  righe.sort((a, b) => a.c.richiestaMs - b.c.richiestaMs || a.c.task.id.localeCompare(b.c.task.id));
  // Nome del cliente: quasi sempre nella relazione; solo se manca si legge la scheda (portale), con un tetto di richieste.
  let letture = 0;
  const proforme: ProformaDaApprovare[] = [];
  for (const [i, { c, l, nomeAttivita, businessOk }] of righe.entries()) {
    let cliente = c.clienteNome;
    if (cliente === null && fonte.nomeCliente && letture < NOMI_CLIENTE_MAX) {
      letture++;
      cliente = await fonte.nomeCliente(c.clienteId);
    }
    const problemi: ProblemaProforma[] = [];
    if (!c.email) problemi.push('email_mancante');
    if (!(c.totale > 0)) problemi.push('totale_zero');
    if (o.verificaBusiness && !businessOk) problemi.push('business_non_riconosciuto');
    proforme.push({
      numero: `B${i + 1}`,
      task_id: c.task.id,
      progetto: c.task.nome.trim() || '(senza nome)',
      cliente,
      totale: c.totale,
      attivita: l.attivita,
      attivita_nome: nomeAttivita,
      richiesta_il: c.richiestaMs > 0 ? new Date(c.richiestaMs).toISOString() : null,
      problemi,
    });
  }
  return { proforme, liste: esiti, vecchio };
}

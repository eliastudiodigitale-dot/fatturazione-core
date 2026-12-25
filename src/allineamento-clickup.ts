// Aggiornamento automatico da ClickUp (#189, #191, #192): subito dopo l'avvio, ogni 5 minuti e all'apertura di Fatturazione se il dato ha più di 2 minuti.
// Una sola lettura alla volta. Nessuna scrittura in ClickUp, nessun numero riservato, contatori mai toccati.
//  - documenti già nel DB con quella task: attività dal campo Business (serve la migrazione 012), stato solo in avanti, incasso aggiunto e mai tolto,
//    a ogni lettura; numero, data e totale diversi: solo un avviso;
//  - documenti di ClickUp che nel DB non ci sono: inseriti (fonte `storico`) quando numero, anno, data e totale sono validi e la task è ferma da almeno
//    5 minuti (senza data di modifica: due giri uguali); quelli che non si possono inserire stanno nell'elenco "Da sistemare in ClickUp".
//  - promemoria di incasso e SDI (#203, #205) sugli stessi stati letti, solo nei giri che possono scrivere.
//  - numeri doppi (#194): quali task hanno lo stesso tipo, anno e numero, per mostrarle in elenco (src/fatture.ts). Solo in RAM, mai nel DB.
// In RAM: id della task -> stato, attività, numeri (mai nomi). I nomi compaiono solo nell'elenco "Da sistemare", in RAM, rifatto a ogni lettura (#59, #74).
import type pg from 'pg';
import { mezzanotteRoma } from './api-crm.js';
import { scriviAudit } from './audit.js';
import type { Config } from './config.js';
import { chiaveDocumento, type ClickUpApi } from './clickup.js';
import { campiNumerazioneAssenti } from './clickup-campi.js';
import { inTransazione, type Interrogabile } from './db.js';
import { refConversione } from './documenti.js';
import { provaLockDocumento, type LockDocumento } from './lock-documento.js';
import type { Notificatore } from './notifiche.js';
import { oggiRoma, registraPagamento } from './pagamenti.js';
import { promemoriaDovuti } from './promemoria-fatturazione.js';
import { SIGNIFICATO_NASCOSTO, leggiStorico, mappaStorico, significato as significatoStato, type EsclusoStorico, type LettoreStorico, type Mappatura, type RigaStorico, type SignificatoStato, type StatoTask, type TipoStorico } from './storico-clickup.js';

/** Secondi tra due giri automatici. */
export const INTERVALLO_ALLINEAMENTO_SEC = 300;
/** Una task modificata da meno di così può essere ancora in scrittura: non si inserisce e non genera avvisi. */
const FERMA_DA_MS = 5 * 60_000;
/** Tra due letture chieste con il pulsante "Aggiorna": protegge la quota di ClickUp (#29). */
export const INTERVALLO_FORZATO_MS = 30_000;
/** All'apertura di Fatturazione si rilegge solo se l'ultima lettura ha più di 2 minuti. */
const VECCHIO_MS = 120_000;
/** Freno: una lettura con meno di questa quota delle task della precedente non scrive nulla. */
const QUOTA_MINIMA_TASK = 0.8;
/**
 * Prima di scrivere il servizio deve essere pronto (stesso criterio di /readyz) da questo tempo, senza interruzioni. Se il rilascio non riesce non deve essere
 * stato importato nulla (la 0.2.1 non conosce la fonte `storico`): `applica` considera riuscito il rilascio solo con il servizio pronto e in meno di un minuto
 * finisce i suoi controlli; un programma che cade e riparte riazzera il conto. Con il giro ogni 5 minuti la prima scrittura è al secondo giro.
 */
export const ATTESA_PRONTO_MS = 4 * 60_000;
/** Ogni quanti secondi si controlla se il servizio è ancora pronto. */
export const INTERVALLO_PRONTEZZA_SEC = 15;
/** I nomi delle task e dei clienti in "Da sistemare" restano in RAM al massimo così (#65, #87). */
const NOMI_MAX_MS = 180_000;
/** Letture periodiche fallite di fila prima dell'avviso nel portale: un singhiozzo di ClickUp non avvisa. */
export const FALLIMENTI_PRIMA_DELL_AVVISO = 3;
/** Utente di servizio nel registro e nei pagamenti. */
export const CHI_ALLINEAMENTO = 'servizio:clickup';

export type EsitoForzato = 'aggiornato' | 'recente' | 'clickup_non_risponde' | 'lettura_non_usata';

export interface VistaClickUp {
  /** Nome dello stato in ClickUp; null se non ancora letto o non verificato. */
  stato: string | null;
  verificato: boolean;
  letto_il: string | null;
  fatturata: boolean;
  pagata: boolean;
  annullata: boolean;
  url: string;
}

export const urlTask = (taskId: string) => `https://app.clickup.com/t/${encodeURIComponent(taskId)}`;

/** Una task di un numero doppio. `propria`: la sua Chiave documento dice che è di un documento del portale con quello stesso tipo, anno e numero. */
export interface TaskNumero {
  task_id: string;
  tipo: TipoStorico;
  anno: number;
  numero: number;
  propria: boolean;
}

/** La stessa con ciò che ClickUp dice di lei, com'è in RAM. Nessun nome. */
export interface TaskDoppia extends TaskNumero {
  data: string | null;
  totale: number | null;
  /** null: stato non riconosciuto, o lettura non recente. */
  significato: SignificatoStato | null;
  attivita: string | null;
  incassoSegnato: boolean;
  url: string;
}

interface Deps {
  pool: pg.Pool;
  cu: NonNullable<Config['clickup']>;
  /** Corsia in secondo piano: il giro automatico. */
  lettore: LettoreStorico;
  /** Corsia del portale: la lettura all'apertura della pagina. Senza, si usa `lettore`. */
  lettorePagina?: LettoreStorico;
  notif: Notificatore;
  log: { warn(o: object, msg: string): void };
  /** Il criterio di /readyz: database raggiungibile e nessun blocco. Finché non regge da ATTESA_PRONTO_MS non si scrive nulla. */
  pronto: () => boolean | Promise<boolean>;
  ora?: () => number;
}

export type Allineamento = ReturnType<typeof creaAllineamento>;

/**
 * Il client ClickUp con un osservatore sulle scritture riuscite dello stato di una task (creazione e cambio di stato): serve a `scritto`, così un documento
 * appena creato o cambiato dal portale non resta "Non verificato" (o con lo stato vecchio) fino alla lettura successiva.
 */
export function osservaScritture(api: ClickUpApi, scritto: (taskId: string, stato: string | null, lista: string | null) => void): ClickUpApi {
  return new Proxy(api, {
    get(t, nome) {
      if (nome === 'creaTask') {
        return async (...[lista, task]: Parameters<ClickUpApi['creaTask']>) => {
          const id = await t.creaTask(lista, task);
          scritto(id, task.stato ?? null, lista);
          return id;
        };
      }
      if (nome === 'aggiornaTask') {
        return async (...[id, mod]: Parameters<ClickUpApi['aggiornaTask']>) => {
          await t.aggiornaTask(id, mod);
          if (mod.stato !== undefined) scritto(id, mod.stato, null);
        };
      }
      if (nome === 'interattivo') return () => osservaScritture(t.interattivo(), scritto);
      const v: unknown = Reflect.get(t, nome, t);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

interface RigaDb {
  id: string;
  ref: string;
  tipo: 'proforma' | 'fattura' | 'nota_credito';
  anno: number;
  numero: number;
  stato: string;
  fonte: string;
  business: string | null;
  clickup_task_id: string | null;
  totale: string;
  data: string;
  data_pagamento: string | null;
  /** Ha già una riga in `pagamenti`, di qualunque origine: l'incasso è già passato di qui e non si aggiunge più. */
  ha_pagamento: boolean;
}

const COLONNE = `d.id::text AS id, d.ref, d.tipo, d.anno, d.numero, d.stato, d.fonte, d.business, d.clickup_task_id, d.totale::text AS totale,
  COALESCE((SELECT s.dettaglio->>'data_fattura' FROM storico s WHERE s.documento_id = d.id AND s.dettaglio ? 'data_fattura' ORDER BY s.id DESC LIMIT 1),
           to_char(d.data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD')) AS data,
  to_char(d.data_pagamento, 'YYYY-MM-DD') AS data_pagamento,
  EXISTS (SELECT 1 FROM pagamenti p WHERE p.documento_id = d.id) AS ha_pagamento`;

interface PianoStorico {
  da_importare: RigaStorico[];
  da_sistemare: EsclusoStorico[];
  /** Task senza numero che il DB non conosce: solo per il conteggio. */
  senza_numero: number;
  /** Numeri che in ClickUp stanno su due o più task (#194): un gruppo per tipo, anno e numero. */
  doppi: TaskNumero[][];
}

const NON_COLLEGATA = 'numero già nel portale, senza task collegata';
const CHIAVE_ALTRUI = 'Chiave documento di un’altra task';
const SENZA_ATTIVITA = 'Business vuoto o non riconosciuto';

const esclusione = (r: RigaStorico, motivo: string): EsclusoStorico => ({ task_id: r.task_id, tipo: r.tipo, anno: r.anno, numero: r.numero, motivo, chiavi: r.chiavi, documento: r.documento, cliente: r.cliente, ...(r.archiviata ? { archiviata: true } : {}) });

/**
 * Confronta la mappatura con il DB: cosa si può inserire e cosa va sistemato in ClickUp. Solo letture.
 * Si salta in silenzio solo ciò che il DB ha già per quella task (stessa task, o chiave di un suo documento) e il documento ancora riservato senza task, cioè in
 * lavorazione. Tutto il resto che non entra finisce in "da sistemare": numero di un'altra task o senza task, chiave copiata da un'altra task, bozze con un numero,
 * note di credito che il portale non ha. Si segnala anche l'attività che non si ricava (il documento entra lo stesso).
 * Task archiviate con lo stesso tipo, anno e numero di una sola task non archiviata: sono copie superate, non entrano e non fanno dubbio (quella non
 * archiviata segue le regole di sempre: se è incompleta resta lei il dubbio). Con più task non archiviate, o tutte archiviate, il numero è doppio.
 * Un documento già nel DB non cambia.
 */
export async function confrontaStorico(db: Interrogabile, m: Mappatura, oggi: string): Promise<PianoStorico> {
  const esistenti = (
    await db.query<{ tipo: string; anno: number; numero: number; stato: string; clickup_task_id: string | null; nota_attivita: boolean }>(
      `SELECT tipo, anno, numero, stato, clickup_task_id, EXISTS (SELECT 1 FROM business b WHERE b.id = documenti.business) AS nota_attivita FROM documenti`,
    )
  ).rows;
  const perChiave = new Map(esistenti.map((d) => [`${d.tipo}|${d.anno}|${d.numero}`, d]));
  const perTask = new Map(esistenti.filter((d) => d.clickup_task_id && d.stato !== 'annullato').map((d) => [`${d.tipo}|${d.clickup_task_id}`, d]));
  const conTask = new Set(esistenti.map((d) => d.clickup_task_id).filter(Boolean));
  const conTaskETipo = new Set(esistenti.map((d) => `${d.tipo}|${d.clickup_task_id}`));
  const contatori = new Map((await db.query<{ tipo: string; anno: number; ultimo: number }>('SELECT tipo, anno, ultimo FROM contatori')).rows.map((c) => [`${c.tipo}|${c.anno}`, c.ultimo]));
  const annoCorrente = Number(oggi.slice(0, 4));
  const inLavorazione = (d: { clickup_task_id: string | null; stato: string }) => d.clickup_task_id === null && d.stato === 'riservato';
  /** Di chi sono i documenti indicati dalla Chiave documento della task, per questo tipo. null: la chiave non ne indica nessuno che il DB abbia. */
  const dallaChiave = (tipo: string, chiavi: string[], taskId: string): 'sua' | 'non_collegata' | 'altrui' | null => {
    const docs = chiavi.filter((k) => k.startsWith(`${tipo}|`)).flatMap((k) => perChiave.get(k) ?? []);
    if (!docs.length) return null;
    if (docs.some((d) => d.clickup_task_id === taskId || inLavorazione(d))) return 'sua';
    return docs.some((d) => d.clickup_task_id === null) ? 'non_collegata' : 'altrui';
  };
  const motivoChiave = { non_collegata: NON_COLLEGATA, altrui: CHIAVE_ALTRUI } as const;

  // Task non archiviate per numero. Senza un anno sicuro (mancante, o campo Anno non valido) non si sa quale numero occupano: stanno a parte, per tipo e numero.
  const attive = new Map<string, Set<string>>();
  const attiveSenzaAnno = new Set<string>();
  const aggiungi = (k: string, taskId: string) => attive.set(k, (attive.get(k) ?? new Set()).add(taskId));
  for (const r of m.righe) if (!r.archiviata) aggiungi(chiaveDocumento(r.tipo, r.anno, r.numero), r.task_id);
  for (const e of m.esclusi) {
    if (e.archiviata || e.tipo === 'nota_credito' || e.numero === null) continue;
    if (e.anno === null || e.motivo === 'campo Anno non valido') attiveSenzaAnno.add(`${e.tipo}|${e.numero}`);
    else aggiungi(chiaveDocumento(e.tipo, e.anno, e.numero), e.task_id);
  }
  /** Copia archiviata di una sola task non archiviata che il DB ha, o che qui viene valutata: mai scartata se l'altra resterebbe muta. */
  const superata = (e: RigaStorico | EsclusoStorico): boolean => {
    if (!e.archiviata || e.tipo === 'nota_credito' || e.anno === null || e.numero === null) return false;
    const k = chiaveDocumento(e.tipo, e.anno, e.numero);
    const altre = [...(attive.get(k) ?? [])];
    return altre.length === 1 && (perChiave.has(k) || !conTaskETipo.has(`${e.tipo}|${altre[0]}`));
  };

  // Numeri doppi da mostrare (#194): le task non archiviate e le archiviate non superate. Fuori le note di credito, le task senza anno sicuro e le
  // "concluso-cash", che il portale non mostra; non cambia nulla di ciò che entra nel DB o finisce in "da sistemare".
  const perNumero = new Map<string, Map<string, TaskNumero>>();
  for (const x of [...m.righe, ...m.esclusi]) {
    const { task_id, tipo, anno, numero } = x;
    if (tipo === 'nota_credito' || anno === null || numero === null || numero <= 0 || ('annoSporco' in x && x.annoSporco)) continue;
    if (superata(x) || m.stati.get(task_id)?.significato === SIGNIFICATO_NASCOSTO) continue;
    const k = chiaveDocumento(tipo, anno, numero);
    // Chiave di un documento di quel numero, della task o in lavorazione: è lui. Con un altro numero la task si mostra.
    const d = x.chiavi.includes(k) ? perChiave.get(k) : undefined;
    const propria = d !== undefined && (d.clickup_task_id === task_id || inLavorazione(d));
    perNumero.set(k, (perNumero.get(k) ?? new Map()).set(task_id, { task_id, tipo, anno, numero, propria }));
  }
  const doppi = [...perNumero.values()].filter((g) => g.size > 1).map((g) => [...g.values()]);

  const piano: PianoStorico = { da_importare: [], da_sistemare: [], senza_numero: m.senza_numero.filter((id) => !conTask.has(id)).length, doppi };
  for (const e of [...m.esclusi, ...m.note_credito]) {
    if (superata(e)) continue;
    if (conTaskETipo.has(`${e.tipo}|${e.task_id}`)) continue;
    const chi = dallaChiave(e.tipo, e.chiavi, e.task_id);
    if (chi === 'sua') continue;
    const d = e.anno !== null && e.numero !== null ? perChiave.get(chiaveDocumento(e.tipo, e.anno, e.numero)) : undefined;
    if (d && inLavorazione(d)) continue;
    piano.da_sistemare.push(chi ? { ...e, motivo: motivoChiave[chi] } : e);
  }
  const escludi = (r: RigaStorico, motivo: string) => piano.da_sistemare.push(esclusione(r, motivo));

  const gruppi = new Map<string, RigaStorico[]>();
  for (const r of m.righe) {
    const chiave = chiaveDocumento(r.tipo, r.anno, r.numero);
    gruppi.set(chiave, [...(gruppi.get(chiave) ?? []), r]);
  }
  for (const [chiave, candidati] of gruppi) {
    const d = perChiave.get(chiave);
    if (d) {
      // Il numero nel DB è di una sola task. Un documento ancora riservato e senza task è in lavorazione: si aspetta.
      for (const r of candidati) {
        if (d.clickup_task_id === r.task_id || inLavorazione(d) || superata(r)) continue;
        const chi = dallaChiave(r.tipo, r.chiavi, r.task_id);
        if (chi === 'sua') continue;
        escludi(r, chi === 'altrui' ? CHIAVE_ALTRUI : d.clickup_task_id === null ? NON_COLLEGATA : 'nel portale questo numero è di un’altra task');
      }
      continue;
    }
    const buoni = candidati.filter((r) => {
      if (superata(r)) return false;
      const chi = dallaChiave(r.tipo, r.chiavi, r.task_id);
      if (chi === 'sua') return false;
      const gia = perTask.get(`${r.tipo}|${r.task_id}`);
      if (chi) escludi(r, motivoChiave[chi]);
      else if (gia) escludi(r, `la task ha già nel portale la ${r.tipo} ${gia.numero}/${gia.anno}`);
      else if (r.anno >= annoCorrente && r.numero > (contatori.get(`${r.tipo}|${r.anno}`) ?? 0)) escludi(r, 'numero oltre il contatore');
      else return true;
      return false;
    });
    const [primo] = buoni;
    const quante = attive.get(chiave)?.size ?? 0;
    // Un solo candidato entra se nessun'altra task non archiviata ha quel numero; uno archiviato, solo se non ce n'è nemmeno una (anche senza anno sicuro).
    const solo = buoni.length === 1 && quante < 2 && !(primo!.archiviata && (quante > 0 || attiveSenzaAnno.has(`${primo!.tipo}|${primo!.numero}`)));
    if (solo) piano.da_importare.push(primo!);
    else for (const r of buoni) escludi(r, 'numero doppio in ClickUp');
  }

  // Attività non ricavabile: una voce per task, per i documenti che entrano e per quelli già nel DB senza un'attività registrata.
  const segnalate = new Set<string>();
  const senzaAttivita = (r: RigaStorico) => {
    if (segnalate.has(r.task_id)) return;
    segnalate.add(r.task_id);
    escludi(r, SENZA_ATTIVITA);
  };
  for (const r of piano.da_importare) if (r.attivita === null && r.stato !== 'annullato') senzaAttivita(r);
  const vive = new Set(esistenti.filter((d) => d.clickup_task_id && d.stato !== 'annullato' && !d.nota_attivita).map((d) => `${d.tipo}|${d.clickup_task_id}`));
  for (const r of m.righe) if (r.attivita === null && vive.has(`${r.tipo}|${r.task_id}`)) senzaAttivita(r);
  return piano;
}

const chiaveCandidato = (r: RigaStorico) => `${r.tipo}|${r.anno}|${r.numero}|${r.task_id}`;
const firmaCandidato = (r: RigaStorico) => `${r.data}|${r.totale.toFixed(2)}`;

interface Cambi {
  business?: string;
  stato?: 'annullato' | 'inviato_sdi';
  incasso?: string;
}

/** Cosa cambia in un documento secondo la sua task. `haFattura` serve solo alle proforme. */
function cambiPer(d: RigaDb, t: StatoTask, oggi: string, haFattura: boolean): Cambi {
  const out: Cambi = {};
  // Un documento 'riservato' è in lavorazione (approvazione, SDI, n8n): non si tocca.
  if (d.stato === 'riservato') return out;
  if (t.attivita !== null && t.attivita !== d.business) out.business = t.attivita;
  if (d.stato === 'annullato') return out;
  if (d.tipo === 'proforma' && d.stato === 'creato' && t.significato === 'annullata' && !haFattura && t.numeroFt === undefined && (t.numeroPf === undefined || t.numeroPf === d.numero)) out.stato = 'annullato';
  // Incasso e invio allo SDI solo se la task porta proprio il numero di questa fattura.
  if (d.tipo === 'fattura' && t.numeroFt === d.numero && t.significato !== 'annullata') {
    if (d.stato === 'creato' && t.significato === 'completata') out.stato = 'inviato_sdi';
    // "completato" vale pagata solo per lo storico: per i documenti del servizio servono d-incasso o la casella pagata.
    const pagata = t.incassoSegnato || (d.fonte === 'storico' && (t.significato === 'pagata' || t.significato === 'completata' || t.significato === 'conclusa_contanti'));
    const giorno = t.incasso ?? t.dataFt ?? d.data;
    if (d.data_pagamento === null && !d.ha_pagamento && pagata && giorno <= oggi && Number(d.totale) > 0) out.incasso = giorno;
  }
  return out;
}

/** Campi della task che non coincidono col documento. I documenti annullati non si confrontano. */
function divergenze(d: RigaDb, t: StatoTask): string[] {
  if (d.stato === 'annullato' || d.stato === 'riservato' || d.tipo === 'nota_credito') return [];
  const pf = d.tipo === 'proforma';
  const numero = pf ? t.numeroPf : t.numeroFt;
  const data = pf ? t.dataPf : t.dataFt;
  const totale = pf ? t.totalePf : t.totaleFt;
  if (numero === undefined) return [];
  // Se il numero è diverso la task parla di un altro documento: data e totale non si confrontano.
  if (numero !== d.numero) return ['numero'];
  const out: string[] = [];
  if (data !== undefined && data !== d.data) out.push('data');
  if (totale !== undefined && Math.round(totale * 100) !== Math.round(Number(d.totale) * 100)) out.push('totale');
  return out;
}

export function creaAllineamento(deps: Deps) {
  const { pool, cu, notif, log } = deps;
  const ora = deps.ora ?? Date.now;

  let stati = new Map<string, StatoTask>();
  /** Stati appena scritti dal servizio in ClickUp: valgono sulla lettura finché non se ne accetta una iniziata dopo la scrittura. */
  const scritti = new Map<string, { stato: string; significato: StatoTask['significato']; quando: number }>();
  let lettoIl: number | null = null;
  let verificato = false;
  let ultimoTentativo: number | null = null;
  let ultimaForzata: number | null = null;
  /** La lettura in coda per "Aggiorna" dopo quella già in corso, condivisa da chi la aspetta. */
  let successiva: Promise<EsitoForzato> | null = null;
  let ultimaSuccessiva: number | null = null;
  let ultimaFallita = false;
  let taskPrima: number | null = null;
  /** Solo per le task senza data di modifica: firma vista al giro precedente. */
  let senzaData = new Map<string, string>();
  /** Candidati il cui inserimento ha dato errore: restano in "da sistemare" finché non entrano. */
  const fallite = new Set<string>();
  let fallimenti = 0;
  let sistemare: EsclusoStorico[] = [];
  let senzaNumero = 0;
  let doppi: TaskNumero[][] = [];
  const sistemareVisti = new Set<string>();
  const avvisati = new Set<string>();
  let inVolo: Promise<void> | null = null;
  let prontoDa: number | null = null;
  let scadenzaNomi = 0;
  let timerNomi: ReturnType<typeof setTimeout> | undefined;

  /** Tiene il conto da quando il servizio è pronto senza interruzioni; vero se lo è da abbastanza per poter scrivere. */
  async function osserva(): Promise<boolean> {
    let ok = false;
    try {
      ok = await deps.pronto();
    } catch {
      /* non pronto */
    }
    if (!ok) prontoDa = null;
    else prontoDa ??= ora();
    return prontoDa !== null && ora() - prontoDa >= ATTESA_PRONTO_MS;
  }

  /** Toglie dalla RAM nomi delle task e dei clienti: le voci restano, senza nome. */
  const scordaNomi = () => {
    sistemare = sistemare.map((e) => ({ ...e, documento: '', cliente: null }));
  };

  /**
   * Freno. Il riferimento è l'ultima lettura accettata; dopo un riavvio sono le task che il DB già conosce. Una lettura respinta non lo aggiorna: se il calo
   * resta, non si scrive (fail closed).
   */
  async function calo(presenti: ReadonlySet<string>, quante: number): Promise<{ prima: number; adesso: number } | null> {
    if (taskPrima !== null) return quante < taskPrima * QUOTA_MINIMA_TASK ? { prima: taskPrima, adesso: quante } : null;
    const note = (await pool.query<{ id: string }>(`SELECT DISTINCT clickup_task_id AS id FROM documenti WHERE clickup_task_id IS NOT NULL AND stato <> 'annullato'`)).rows;
    const trovate = note.filter((x) => presenti.has(x.id)).length;
    // Una task mancante si tollera sempre: con pochi documenti una sola cancellata in ClickUp non deve fermare tutto.
    const mancanti = note.length - trovate;
    return mancanti > Math.max(1, Math.floor(note.length / 5)) ? { prima: note.length, adesso: trovate } : null;
  }

  const unaVolta = (chiave: string, codice: string, dettagli: Record<string, string | number>) => {
    if (avvisati.has(chiave)) return;
    avvisati.add(chiave);
    notif.anomalia(codice, dettagli);
  };

  /** Un documento già nel DB: cambia solo ciò che serve, sotto lo stesso lock di approvazione, SDI e annullo. Lock occupato: al giro dopo. */
  async function allinea(d: RigaDb, t: StatoTask, haFattura: boolean, scriveBusiness: boolean, oggi: string): Promise<void> {
    const prima = cambiPer(d, t, oggi, haFattura);
    if (prima.business !== undefined && !scriveBusiness) {
      unaVolta('012', 'migrazione_012_mancante', {});
      delete prima.business;
    }
    if (!prima.business && !prima.stato && !prima.incasso) return;
    const refs = d.tipo === 'proforma' ? [d.ref, refConversione(d.id)] : [d.ref];
    const lock: LockDocumento[] = [];
    try {
      for (const ref of refs) {
        const l = await provaLockDocumento(pool, ref);
        if (!l) return;
        lock.push(l);
      }
      await inTransazione(pool, async (db) => {
        const x = (await db.query<RigaDb>(`SELECT ${COLONNE} FROM documenti d WHERE d.id = $1 FOR UPDATE OF d`, [d.id])).rows[0]!;
        const conFattura =
          x.tipo === 'proforma' &&
          (await db.query(`SELECT 1 FROM documenti WHERE tipo = 'fattura' AND stato <> 'annullato' AND (ref = $1 OR clickup_task_id = $2) LIMIT 1`, [refConversione(x.id), x.clickup_task_id])).rows.length > 0;
        const c = cambiPer(x, t, oggi, conFattura);
        if (!scriveBusiness) delete c.business;
        const campi: string[] = [];
        if (c.business) {
          await db.query('UPDATE documenti SET business = $2 WHERE id = $1', [x.id, c.business]);
          campi.push('business');
        }
        if (c.stato) {
          await db.query('UPDATE documenti SET stato = $2 WHERE id = $1', [x.id, c.stato]);
          await db.query('INSERT INTO storico(documento_id, da_stato, a_stato) VALUES ($1, $2, $3)', [x.id, x.stato, c.stato]);
          campi.push('stato');
        }
        if (c.incasso) {
          const riferimento = `${x.fonte === 'storico' ? 'storico' : 'clickup'}:${x.anno}|fattura|${x.numero}`;
          const esito = await registraPagamento(db, x.id, { importo: Number(x.totale), data: c.incasso, metodo: 'altro', riferimento, da: CHI_ALLINEAMENTO });
          if (esito.aggiornato) campi.push('pagamento');
        }
        if (!campi.length) return;
        await scriviAudit(db, {
          chi: CHI_ALLINEAMENTO,
          azione: 'documento.allineato',
          oggetto: x.ref,
          business: c.business ?? x.business,
          dettagli: { tipo: x.tipo, numero: x.numero, anno: x.anno, campi, ...(c.stato ? { stato: c.stato } : {}) },
        });
      });
    } finally {
      for (const l of lock.reverse()) await l.rilascia();
    }
  }

  /**
   * Inserisce le righe mature, rileggendo il DB sotto il lock delle assegnazioni dei numeri di fattura. Ogni riga ha il suo savepoint: una che dà errore non
   * annulla le altre.
   */
  async function inserisci(m: Mappatura, pronte: Set<string>, oggi: string): Promise<void> {
    const riuscite: string[] = [];
    const nonRiuscite: string[] = [];
    await inTransazione(pool, async (db) => {
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('sdi|ordine-data'))`);
      const piano = await confrontaStorico(db, m, oggi);
      for (const r of piano.da_importare) {
        const k = chiaveCandidato(r);
        if (!pronte.has(k)) continue;
        await db.query('SAVEPOINT riga');
        try {
          const ref = `storico|${r.anno}|${r.tipo}|${r.numero}`;
          const x = await db.query<{ id: string }>(
            `INSERT INTO documenti (ref, anno, tipo, numero, data_riserva, stato, fonte, business, payload, clickup_task_id, totale)
             VALUES ($1, $2, $3, $4, $5, $6, 'storico', $7, '{}'::jsonb, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
            [ref, r.anno, r.tipo, r.numero, mezzanotteRoma(r.data), r.stato, r.attivita, r.task_id, r.totale.toFixed(2)],
          );
          const id = x.rows[0]?.id;
          if (!id) throw new Error('riga in conflitto');
          if (r.incasso !== null) {
            await registraPagamento(db, id, { importo: r.totale, data: r.incasso, metodo: 'altro', riferimento: `storico:${r.anno}|fattura|${r.numero}`, da: CHI_ALLINEAMENTO });
          }
          await scriviAudit(db, { chi: CHI_ALLINEAMENTO, azione: 'storico.importato', oggetto: ref, business: r.attivita, dettagli: { tipo: r.tipo, numero: r.numero, anno: r.anno } });
          await db.query('RELEASE SAVEPOINT riga');
          riuscite.push(k);
        } catch (e) {
          await db.query('ROLLBACK TO SAVEPOINT riga');
          nonRiuscite.push(k);
          log.warn({ evento: 'allineamento_riga_fallita', task: r.task_id, pg: (e as { code?: string }).code }, 'ClickUp: documento non inserito, si riprova alla prossima lettura');
        }
      }
    });
    for (const k of riuscite) fallite.delete(k);
    for (const k of nonRiuscite) fallite.add(k);
  }

  async function leggi(lettore: LettoreStorico, periodico: boolean): Promise<void> {
    const inizio = ora();
    const oggi = oggiRoma(new Date(inizio));
    const attivita = (await pool.query<{ id: string }>('SELECT id FROM business')).rows.map((x) => x.id);
    // La lettura arriva fino all'ultima pagina o fallisce: a metà non si scrive nulla.
    const lettura = await leggiStorico(lettore, cu, attivita);
    // Un campo della numerazione sparito dalla lista: il giro non scrive nulla, un numero "vuoto" non vuol dire "nessun numero" (#192).
    const tipi = (['fattura', 'proforma'] as const).filter((t) => cu.listId[t] === cu.listId.fattura);
    const assenti = campiNumerazioneAssenti(lettura.campi, cu.campi, tipi);
    if (assenti.length) {
      unaVolta(`campi|${assenti.join()}`, 'clickup_campi_numerazione_mancanti', { dettaglio: assenti.join(', ') });
      verificato = false;
      senzaData = new Map();
      return;
    }
    const m = mappaStorico(lettura, cu, oggi);
    const frenato = await calo(new Set(lettura.task.map((t) => t.id)), lettura.task.length);
    if (frenato) {
      verificato = false;
      senzaData = new Map();
      log.warn({ evento: 'allineamento_frenato', ...frenato }, 'ClickUp: molte meno task del solito, nessuna scrittura');
      unaVolta('freno', 'allineamento_frenato', {});
      return;
    }
    taskPrima = lettura.task.length;
    avvisati.delete('freno');
    stati = m.stati;
    // Una lettura iniziata prima di una scrittura può avere ancora il valore vecchio: quella scrittura resta.
    for (const [id, x] of scritti) if (x.quando < inizio) scritti.delete(id);
    lettoIl = inizio;
    verificato = true;

    const modificate = new Map(lettura.task.map((t) => [t.id, t.modificata]));
    const inScrittura = (taskId: string) => {
      const x = modificate.get(taskId);
      return x != null && inizio - x.getTime() < FERMA_DA_MS;
    };

    // Servizio non ancora pronto da abbastanza, o bloccato: si legge e si mostra, non si scrive nessun documento.
    const scrive = await osserva();
    const scriveBusiness = (await pool.query<{ ok: boolean }>(`SELECT has_column_privilege(current_user, 'documenti', 'business', 'UPDATE') AS ok`)).rows[0]!.ok;
    const righe = (await pool.query<RigaDb>(`SELECT ${COLONNE} FROM documenti d WHERE d.clickup_task_id IS NOT NULL ORDER BY d.id`)).rows;
    const conFattura = new Set(righe.filter((r) => r.tipo === 'fattura' && r.stato !== 'annullato').map((r) => r.clickup_task_id));
    for (const d of righe) {
      const task = d.clickup_task_id!;
      const t = m.stati.get(task);
      if (!t) continue; // task sparita: non si tocca nulla
      // Un documento che il portale non mostra non genera avvisi.
      if (!inScrittura(task) && t.significato !== SIGNIFICATO_NASCOSTO) for (const campo of divergenze(d, t)) unaVolta(`${d.id}|${campo}`, 'documento_diverso_in_clickup', { task, tipo: d.tipo, numero: d.numero, anno: d.anno, campo });
      if (!scrive) continue;
      try {
        await allinea(d, t, conFattura.has(task), scriveBusiness, oggi);
      } catch (e) {
        log.warn({ evento: 'allineamento_documento_fallito', documento: d.id, pg: (e as { code?: string }).code }, 'Documento non allineato: si riprova alla prossima lettura');
      }
    }

    const nascosta = (taskId: string) => m.stati.get(taskId)?.significato === SIGNIFICATO_NASCOSTO;
    const piano = await confrontaStorico(pool, { ...m, senza_numero: m.senza_numero.filter((id) => !nascosta(id)) }, oggi);
    const pronte = new Set<string>();
    const visti = new Map<string, string>();
    for (const r of piano.da_importare) {
      const k = chiaveCandidato(r);
      const modificata = modificate.get(r.task_id);
      if (modificata != null) {
        if (!inScrittura(r.task_id)) pronte.add(k);
        continue;
      }
      // Senza data di modifica servono due giri uguali: le letture da apertura pagina non contano.
      const firma = firmaCandidato(r);
      visti.set(k, firma);
      if (periodico && senzaData.get(k) === firma) pronte.add(k);
    }
    if (periodico) senzaData = visti;
    if (scrive && pronte.size) await inserisci(m, pronte, oggi);

    const nonEntrate = piano.da_importare.filter((r) => fallite.has(chiaveCandidato(r))).map((r) => esclusione(r, 'salvataggio non riuscito'));
    // Le voci di un documento nascosto non compaiono: di un numero doppio restano solo le altre.
    sistemare = [...piano.da_sistemare, ...nonEntrate].filter((e) => !inScrittura(e.task_id) && !nascosta(e.task_id));
    senzaNumero = piano.senza_numero;
    doppi = piano.doppi;
    scadenzaNomi = inizio + NOMI_MAX_MS;
    clearTimeout(timerNomi);
    timerNomi = setTimeout(scordaNomi, Math.max(0, scadenzaNomi - ora()));
    timerNomi.unref();
    const nuove = sistemare.map((e) => `${e.task_id}|${e.tipo}|${e.motivo}`).filter((k) => !sistemareVisti.has(k));
    for (const k of nuove) sistemareVisti.add(k);
    // Un solo avviso, senza dettagli: il centro avvisi lo unisce a quello già aperto.
    if (nuove.length) notif.anomalia('clickup_documenti_da_sistemare', {});

    if (scrive) {
      // Un guasto dei promemoria non fa fallire la lettura, già usata e scritta.
      try {
        // Una task in scrittura (o appena scritta dal servizio) può avere lo stato cambiato e l'incasso non ancora: si valuta al giro dopo.
        const sospese = new Set([...m.stati.keys()].filter((id) => inScrittura(id) || scritti.has(id)));
        notif.promemoria?.(promemoriaDovuti([...m.stati].filter(([id]) => !sospese.has(id)), righe, oggi), sospese);
      } catch (e) {
        log.warn({ evento: 'promemoria_falliti', errore: (e as Error).name }, 'Promemoria di Fatturazione non preparati: si riprova alla prossima lettura');
      }
    }
  }

  function lancia(lettore: LettoreStorico, periodico: boolean): Promise<void> {
    ultimoTentativo = ora();
    inVolo = leggi(lettore, periodico)
      .then(() => {
        ultimaFallita = false;
        fallimenti = 0;
        avvisati.delete('fallito');
      })
      .catch((e: unknown) => {
        ultimaFallita = true;
        verificato = false;
        senzaData = new Map();
        log.warn({ evento: 'allineamento_fallito', errore: (e as Error).name, codice: (e as { codice?: unknown }).codice }, 'Aggiornamento da ClickUp non riuscito');
        // Contano solo le letture periodiche: tre di fila coprono almeno dieci minuti.
        if (periodico && ++fallimenti >= FALLIMENTI_PRIMA_DELL_AVVISO) unaVolta('fallito', 'allineamento_fallito', {});
      })
      .finally(() => {
        inVolo = null;
      });
    return inVolo;
  }

  /** L'ultima lettura è riuscita ed è recente: solo allora lo stato di ClickUp si mostra. */
  const fresco = () => verificato && lettoIl !== null && ora() - lettoIl <= 2 * INTERVALLO_ALLINEAMENTO_SEC * 1000;

  /** Lo stato scritto dal servizio, finché è recente quanto lo deve essere una lettura. */
  const appena = (taskId: string) => {
    const x = scritti.get(taskId);
    return x && ora() - x.quando <= 2 * INTERVALLO_ALLINEAMENTO_SEC * 1000 ? x : undefined;
  };
  /** La task come si mostra: l'ultima lettura con sopra lo stato appena scritto. */
  const voce = (taskId: string): StatoTask | undefined => {
    const t = stati.get(taskId);
    const x = appena(taskId);
    return x ? { attivita: null, incassoSegnato: false, ...t, stato: x.stato, significato: x.significato } : t;
  };
  const voci = (): [string, StatoTask][] => [...new Set([...stati.keys(), ...scritti.keys()])].flatMap((id) => {
    const t = voce(id);
    return t ? [[id, t] as [string, StatoTask]] : [];
  });
  const nascosti = (): string[] => voci().filter(([, t]) => t.significato === SIGNIFICATO_NASCOSTO).map(([id]) => id);

  return {
    /**
     * Il servizio ha appena scritto, con esito positivo, lo stato di una task. `stato` null: task creata senza stato (parte da quello iniziale della lista,
     * cioè bozza); vale solo per le liste dei documenti.
     */
    scritto(taskId: string, stato: string | null, lista: string | null): void {
      if (stato === null && lista !== cu.listId.fattura && lista !== cu.listId.proforma) return;
      const nome = stato ?? 'bozza';
      scritti.set(taskId, { stato: nome, significato: significatoStato({ nome, tipo: 'custom' }), quando: ora() });
    },
    /** Controllo periodico della prontezza (INTERVALLO_PRONTEZZA_SEC): una caduta tra due giri riazzera il conto. */
    async osserva(): Promise<void> {
      await osserva();
    },
    /** Giro automatico: se c'è già una lettura in volo aspetta che finisca, poi legge. */
    async giro(): Promise<void> {
      while (inVolo) await inVolo;
      await lancia(deps.lettore, true);
    },
    /** Apertura di Fatturazione: avvia una lettura se l'ultima ha più di 2 minuti, senza aspettarla. Vero se c'è una lettura in corso. */
    allApertura(): boolean {
      if (!inVolo && (ultimoTentativo === null || ora() - ultimoTentativo > VECCHIO_MS)) void lancia(deps.lettorePagina ?? deps.lettore, false);
      return inVolo !== null;
    },
    /**
     * Pulsante "Aggiorna": lo stesso giro, subito. Se una lettura è già in corso (partita prima del clic) al suo termine se ne fa una nuova, una sola per
     * tutti quelli che aspettano e al massimo una ogni INTERVALLO_FORZATO_MS; a lettura ferma, tra due letture chieste passa lo stesso intervallo.
     * Non conta come giro periodico: le cautele sull'ingresso dei documenti restano tutte.
     */
    forza(): Promise<EsitoForzato> {
      if (successiva) return successiva;
      const nuova = () => {
        ultimaForzata = ora();
        void lancia(deps.lettorePagina ?? deps.lettore, false);
      };
      const esito = async (letta: boolean): Promise<EsitoForzato> => {
        await inVolo;
        if (ultimaFallita) return 'clickup_non_risponde';
        if (!verificato) return 'lettura_non_usata';
        return letta ? 'aggiornato' : 'recente';
      };
      if (!inVolo) {
        const letta = ultimaForzata === null || ora() - ultimaForzata >= INTERVALLO_FORZATO_MS;
        if (letta) nuova();
        return esito(letta);
      }
      if (ultimaSuccessiva !== null && ora() - ultimaSuccessiva < INTERVALLO_FORZATO_MS) return esito(false);
      ultimaSuccessiva = ora();
      successiva = (async () => {
        await inVolo;
        // Se intanto è partito il giro automatico, è già una lettura successiva al clic: vale quella.
        if (!inVolo) nuova();
        successiva = null;
        return esito(true);
      })();
      return successiva;
    },
    /** Task dei documenti che il portale non mostra, dall'ultima lettura riuscita (anche se ora non è più recente). Vuoto prima della prima lettura. */
    nascosti,
    /** Risolve quando la lettura in corso è finita (subito se non ce n'è). */
    attendi: async (): Promise<void> => {
      await inVolo;
    },
    /** Stato di ClickUp di una task, per lo schermo. undefined: la task non è nella lista (vale lo stato del DB). */
    vista(taskId: string): VistaClickUp | undefined {
      const t = voce(taskId);
      if (!t && lettoIl !== null) return undefined;
      const recente = appena(taskId) !== undefined || fresco();
      return {
        stato: t && recente ? t.stato : null,
        verificato: recente,
        letto_il: lettoIl === null ? null : new Date(lettoIl).toISOString(),
        fatturata: t?.numeroFt !== undefined,
        pagata: t !== undefined && (t.incassoSegnato || t.significato === 'pagata' || t.significato === 'conclusa_contanti'),
        annullata: t?.significato === 'annullata',
        url: urlTask(taskId),
      };
    },
    /** Significato dello stato di una task per i gruppi mostrati (src/stato-gruppi.ts). null: non letto di recente o non riconosciuto. */
    significato: (taskId: string) => (appena(taskId) || fresco() ? (voce(taskId)?.significato ?? null) : null),
    /** Attività letta in ClickUp (null: campo vuoto o ambiguo, vale il DB). */
    attivita: (taskId: string): string | null => stati.get(taskId)?.attivita ?? null,
    /** Id delle task lette, con il nome dello stato: per il filtro Stato. */
    statiNoti: (): [string, string][] => voci().map(([id, t]) => [id, t.stato]),
    /** Task che in ClickUp risultano già fatturate o annullate (non sono "da fatturare") e già incassate. */
    esclusioni(): { nonDaFatturare: string[]; pagate: string[]; nascosti: string[] } {
      const tutte = voci();
      return {
        nonDaFatturare: tutte.filter(([, t]) => t.numeroFt !== undefined || t.significato === 'annullata').map(([id]) => id),
        pagate: tutte.filter(([, t]) => t.incassoSegnato).map(([id]) => id),
        nascosti: nascosti(),
      };
    },
    senzaNumero: (): number => senzaNumero,
    /** Numeri doppi dell'ultima lettura (#194), con i dati delle task. Il significato vale solo se la lettura è recente, come per le righe del DB. */
    doppi: (): TaskDoppia[][] =>
      doppi.map((g) =>
        g.flatMap((x) => {
          const t = voce(x.task_id);
          if (!t) return [];
          const pf = x.tipo === 'proforma';
          return [
            {
              ...x,
              // Come in mappaStorico: una fattura senza d-fattura ha la data del documento.
              data: (pf ? t.dataPf : (t.dataFt ?? t.dataPf)) ?? null,
              totale: (pf ? t.totalePf : t.totaleFt) ?? null,
              significato: appena(x.task_id) || fresco() ? (t.significato ?? null) : null,
              attivita: t.attivita,
              incassoSegnato: t.incassoSegnato,
              url: urlTask(x.task_id),
            },
          ];
        }),
      ),
    daSistemare(): EsclusoStorico[] {
      if (ora() >= scadenzaNomi) scordaNomi();
      return sistemare;
    },
  };
}

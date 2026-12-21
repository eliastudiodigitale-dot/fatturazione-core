// P5 (#149, #68, #125, #133): la lista dei progetti di ogni attività si sceglie da Impostazioni > Proforme e si salva nel DB (tabella `impostazioni`):
// una chiave per attività, `proforme.lista:<id dello spazio>` = {"lista": "<id lista>"} oppure {"lista": null} per "nessuna" (heyciar: solo Stripe, #68).
// È l'unica fonte delle liste: la variabile PROFORME_LISTE non si legge più (se è ancora nell'ambiente o nelle Variabili si ignora e si avvisa, una volta per avvio).
// Nessuna migrazione: la tabella e i permessi (SELECT, INSERT, UPDATE) ci sono dalla 006. Nessun dato personale: solo id di spazi e liste di ClickUp (#59, #97).
// Le chiavi stanno fuori dal catalogo delle Variabili (come `cifratura.kid_attivo`, src/rotazione-chiave.ts): non si modificano dalla pagina Variabili.
import type pg from 'pg';
import { scriviAudit } from './audit.js';
import { businessAttivi } from './business.js';
import { businessDiAttivita, erroreDefinitivo } from './business-clickup.js';
import type { ErroreClickUp } from './clickup.js';
import type { ListaProgetti } from './config.js';
import { inTransazione, type Interrogabile } from './db.js';
import { ETICHETTA_CAMPO, campiAffidabili, scopriCampiProgetto, type EsitoBusiness, type FonteProforme, type StatoLista } from './proforme-da-approvare.js';

export const PREFISSO_LISTA = 'proforme.lista:';
/** La vecchia variabile: non si legge più; l'eventuale riga nelle Variabili si azzera al primo salvataggio dalle Impostazioni. */
export const VARIABILE_OBSOLETA = 'PROFORME_LISTE';
export const RE_ID_LISTA = /^[A-Za-z0-9_-]{1,64}$/;
/** Advisory lock che serializza i salvataggi (due salvataggi insieme non possono assegnare la stessa lista a due attività). */
const LOCK_LISTE_PROFORME = 7_302_026_021;
const MAX_VOCI_VECCHIE = 20;

export const chiaveLista = (attivita: string): string => `${PREFISSO_LISTA}${attivita}`;

export class ErroreProformeListe extends Error {
  constructor(
    readonly codice: 400 | 404 | 409,
    messaggio: string,
  ) {
    super(messaggio);
    this.name = 'ErroreProformeListe';
  }
}

/** Una scelta salvata: la lista, oppure null = "nessuna" (scelta esplicita). */
export interface SceltaLista {
  attivita: string;
  lista: string | null;
  aggiornata_il: Date;
  aggiornata_da: string | null;
}

/** Valore di una riga di `impostazioni`: {lista: id} o {lista: null}; undefined = forma non valida (la riga si ignora). */
export function listaDaValore(v: unknown): string | null | undefined {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const l = (v as { lista?: unknown }).lista;
  if (l === null) return null;
  return typeof l === 'string' && RE_ID_LISTA.test(l) ? l : undefined;
}

const codiceDb = (e: unknown): string | undefined => (e as { code?: string }).code;

/**
 * Le scelte salvate (una per attività). Le righe con un valore non valido si ignorano e si contano (fail closed: mai una lista inventata).
 * Senza la tabella (migrazione 006 non applicata) non ci sono scelte.
 */
export async function leggiScelte(db: Interrogabile): Promise<{ scelte: SceltaLista[]; nonValide: number }> {
  let righe: { chiave: string; valore: unknown; aggiornato_il: Date; da: string | null }[];
  try {
    righe = (
      await db.query<{ chiave: string; valore: unknown; aggiornato_il: Date; da: string | null }>(
        `SELECT chiave, valore, aggiornato_il, substr(aggiornato_da, 3) AS da FROM impostazioni WHERE chiave LIKE 'proforme.lista:%' ORDER BY chiave`,
      )
    ).rows;
  } catch (e) {
    if (codiceDb(e) === '42P01') return { scelte: [], nonValide: 0 };
    throw e;
  }
  const scelte: SceltaLista[] = [];
  let nonValide = 0;
  for (const r of righe) {
    if (r.valore === null) continue; // JSON null: riga svuotata, vale "non impostata"
    const lista = listaDaValore(r.valore);
    const attivita = r.chiave.slice(PREFISSO_LISTA.length);
    if (lista === undefined || attivita === '') {
      nonValide++;
      continue;
    }
    scelte.push({ attivita, lista, aggiornata_il: r.aggiornato_il, aggiornata_da: r.da });
  }
  return { scelte, nonValide };
}

export interface ComposizioneListe {
  /** Le liste del flusso: attività attive con una lista scelta, ognuna una volta sola e senza liste in comune. */
  liste: ListaProgetti[];
  /** Quante scelte salvate ci sono (anche "nessuna", anche di attività non più attive). */
  scelte: number;
  /** Attività con una lista salvata ma ignorata (archiviata, o con la stessa lista di un'altra attività): solo id. */
  ignorate: string[];
  nonValide: number;
}

/** Liste del flusso proforme composte dalle impostazioni del DB, per le attività attive (#149). Senza tabelle: nessuna lista. */
export async function componiListe(db: Interrogabile): Promise<ComposizioneListe> {
  const attive = new Set(await businessAttivi(db));
  const { scelte, nonValide } = await leggiScelte(db);
  const liste: ListaProgetti[] = [];
  const ignorate: string[] = [];
  const usate = new Set<string>();
  for (const s of scelte) {
    if (s.lista === null) continue;
    // Un'attività archiviata non legge più nulla; una lista data a due attività sarebbe ambigua per l'approvazione: la seconda si ignora.
    if (!attive.has(s.attivita) || usate.has(s.lista)) {
      ignorate.push(s.attivita);
      continue;
    }
    usate.add(s.lista);
    liste.push({ attivita: s.attivita, lista: s.lista });
  }
  return { liste, scelte: scelte.length, ignorate, nonValide };
}

// ---------------------------------------------------------------- la vecchia variabile PROFORME_LISTE

/** Voci valide di un vecchio PROFORME_LISTE ("<id spazio>=<id lista>,..."): lettura prudente, le voci non valide o ripetute si saltano. Nessun errore, nessun valore nei messaggi. */
export function vecchieVoci(raw: unknown): ListaProgetti[] {
  if (typeof raw !== 'string') return [];
  const viste = new Set<string>();
  const out: ListaProgetti[] = [];
  for (const v of raw.split(',').map((x) => x.trim()).filter(Boolean).slice(0, MAX_VOCI_VECCHIE)) {
    const m = /^(\d{1,20})=([A-Za-z0-9_-]{1,64})$/.exec(v);
    if (!m || viste.has(m[1]!)) continue;
    viste.add(m[1]!);
    out.push({ attivita: m[1]!, lista: m[2]! });
  }
  return out;
}

export interface VecchiaVariabile {
  /** La variabile c'è ancora (nell'ambiente o nelle Variabili del portale). */
  presente: boolean;
  origine?: 'portale' | 'ambiente';
  /** Le sue voci valide: servono solo come suggerimento da confermare nelle Impostazioni (mai applicate da sole). */
  voci: ListaProgetti[];
}

/** Cerca la vecchia variabile: prima la riga delle Variabili nel DB (prevaleva sull'ambiente), poi l'ambiente. Legge solo; non lancia se la tabella manca. */
export async function leggiVecchiaVariabile(db: Interrogabile, env: Record<string, string | undefined>): Promise<VecchiaVariabile> {
  try {
    const r = await db.query<{ valore: unknown }>('SELECT valore FROM impostazioni WHERE chiave = $1', [VARIABILE_OBSOLETA]);
    const v = r.rows[0]?.valore;
    if (typeof v === 'string' && v.trim() !== '') return { presente: true, origine: 'portale', voci: vecchieVoci(v) };
  } catch (e) {
    if (codiceDb(e) !== '42P01') throw e;
  }
  const e = env[VARIABILE_OBSOLETA];
  if (typeof e === 'string' && e.trim() !== '') return { presente: true, origine: 'ambiente', voci: vecchieVoci(e) };
  return { presente: false, voci: [] };
}

// ---------------------------------------------------------------- salvataggio

export interface ModificaLista {
  attivita: string;
  /** Id della lista, oppure null = "nessuna". */
  lista: string | null;
}
export interface AttoreListe {
  chi: string;
  ruolo: string;
  rete: string | null;
}

/** Controlla la forma di una modifica (400). Messaggi senza valori. */
export function validaModifiche(m: ModificaLista[]): void {
  if (m.length === 0) throw new ErroreProformeListe(400, 'nessuna modifica');
  const viste = new Set<string>();
  for (const x of m) {
    if (typeof x.attivita !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(x.attivita)) throw new ErroreProformeListe(400, 'attività non valida');
    if (x.lista !== null && (typeof x.lista !== 'string' || !RE_ID_LISTA.test(x.lista))) throw new ErroreProformeListe(400, 'identificativo della lista non valido (lettere, cifre, - e _, al massimo 64)');
    if (viste.has(x.attivita)) throw new ErroreProformeListe(400, 'attività ripetuta');
    viste.add(x.attivita);
  }
}

/**
 * Salva le scelte cambiate, tutte nella stessa transazione (un errore non ne salva nessuna) con il registro (solo id). 404 se un'attività non esiste o non è
 * attiva; 409 se la stessa lista verrebbe data a due attività. Una scelta uguale a quella salvata non si riscrive. Se qualcosa cambia, la vecchia riga
 * PROFORME_LISTE delle Variabili si azzera (resta solo l'eventuale valore dell'ambiente, che va tolto dal ConfigMap).
 * Restituisce le attività cambiate (vuoto = niente da riavviare).
 */
export async function salvaScelte(pool: pg.Pool, modifiche: ModificaLista[], attore: AttoreListe): Promise<{ cambiate: string[] }> {
  validaModifiche(modifiche);
  return inTransazione(pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock($1)', [LOCK_LISTE_PROFORME]);
    const attive = new Set(await businessAttivi(c));
    for (const m of modifiche) if (!attive.has(m.attivita)) throw new ErroreProformeListe(404, 'attività non trovata o non attiva');
    const { scelte } = await leggiScelte(c);
    const attuali = new Map(scelte.map((s) => [s.attivita, s.lista] as const));
    const finale = new Map(attuali);
    for (const m of modifiche) finale.set(m.attivita, m.lista);
    // Stessa lista a due attività attive: ambiguo per l'approvazione (si trova la lista dal progetto), quindi vietato.
    const viste = new Map<string, string>();
    for (const [att, lista] of finale) {
      if (lista === null || !attive.has(att)) continue;
      if (viste.has(lista)) throw new ErroreProformeListe(409, 'la stessa lista non può servire due attività');
      viste.set(lista, att);
    }
    const cambiate: string[] = [];
    for (const m of modifiche) {
      if (attuali.has(m.attivita) && attuali.get(m.attivita) === m.lista) continue;
      const chiave = chiaveLista(m.attivita);
      await c.query(
        `INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, aggiornato_il = now(), aggiornato_da = EXCLUDED.aggiornato_da`,
        [chiave, JSON.stringify({ lista: m.lista }), `u:${attore.chi}`],
      );
      await scriviAudit(c, {
        chi: attore.chi,
        ruolo: attore.ruolo,
        azione: 'proforme.lista_impostata',
        oggetto: chiave,
        rete: attore.rete,
        dettagli: { attivita: m.attivita, lista: m.lista, prima: attuali.has(m.attivita) ? attuali.get(m.attivita)! : 'assente' },
      });
      cambiate.push(m.attivita);
    }
    if (cambiate.length > 0) {
      const v = await c.query(`UPDATE impostazioni SET valore = 'null'::jsonb, aggiornato_il = now(), aggiornato_da = $2 WHERE chiave = $1 AND valore <> 'null'::jsonb`, [VARIABILE_OBSOLETA, `u:${attore.chi}`]);
      if (v.rowCount) await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: 'impostazione.rimossa', oggetto: VARIABILE_OBSOLETA, rete: attore.rete, dettagli: { tipo: 'impostazione' } });
    }
    return { cambiate };
  });
}

// ---------------------------------------------------------------- esito dei campi della lista scelta

export interface EsitoControlloLista {
  stato: StatoLista;
  /** Stato HTTP del rifiuto di ClickUp, se `rifiutata`. */
  status?: number;
  /** Solo nomi di campo come li vede Elia in ClickUp (mai valori). */
  campi_mancanti: string[];
  campi_ambigui: string[];
  campi_incerti: string[];
  campi_facoltativi_assenti: string[];
  business: EsitoBusiness;
}

const etichette = (k: (keyof typeof ETICHETTA_CAMPO)[]): string[] => k.map((x) => ETICHETTA_CAMPO[x]);

/**
 * Controlla in sola lettura i campi della lista (proforma, pf-creata, cliente, Firmato per, pubTrackId e il campo Business con la voce dell'attività) con le
 * stesse regole con cui il flusso la legge: così Elia vede PRIMA di salvare se la lista si leggerà. Un rifiuto 4xx di ClickUp (id sbagliato) è un esito;
 * un guasto (rete, 429, 5xx) risale a chi chiama.
 */
export async function controllaLista(fonte: Pick<FonteProforme, 'campiLista' | 'nomeSpazio'>, attivita: string, lista: string): Promise<EsitoControlloLista> {
  const base: EsitoControlloLista = { stato: 'ok', campi_mancanti: [], campi_ambigui: [], campi_incerti: [], campi_facoltativi_assenti: [], business: 'non_verificato' };
  try {
    const campi = await fonte.campiLista(lista);
    const f = scopriCampiProgetto(campi);
    const esito: EsitoControlloLista = {
      ...base,
      campi_mancanti: etichette(f.mancanti),
      campi_ambigui: etichette(f.ambigui),
      campi_incerti: etichette(f.incerti),
      campi_facoltativi_assenti: etichette(f.assentiFacoltativi),
    };
    const b = await businessDiAttivita(fonte, campi, attivita);
    esito.business = b.ok ? 'ok' : b.motivo;
    if (!campiAffidabili(f)) esito.stato = 'campi_non_affidabili';
    return esito;
  } catch (e) {
    if (erroreDefinitivo(e)) return { ...base, stato: 'rifiutata', status: (e as ErroreClickUp).status };
    throw e;
  }
}

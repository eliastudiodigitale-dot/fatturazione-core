// Impostazioni > Business (#54.4, #66, #73): le attività sono gli spazi di ClickUp; la tabella `business` (migrazione 006) tiene solo l'id
// dello spazio e le impostazioni (colore, stato, date): il nome si legge da ClickUp. Nessun seed: le righe arrivano con una migrazione separata.
// "Elimina" = archivia: nessun DELETE, i documenti emessi restano (#9, #54.4). Ogni scrittura va scritta nel registro (src/audit.ts)
// nella stessa transazione.
import type { Interrogabile } from './db.js';
import { ErroreCrm } from './crm-ops.js';

/** Stessa regex dei nomi attività usata nel codice e nel CHECK della tabella. */
export const ID_BUSINESS = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Colori ammessi: la serie dei grafici del tema chiaro (--ch1..--ch6 in src/ui/stile.ts). Null = colore scelto dal portale. */
export const PALETTE_BUSINESS = ['#2f6fed', '#8393ae', '#0f9a93', '#c97a1f', '#7a6fe0', '#5b6779'] as const;

export type StatoBusiness = 'attivo' | 'archiviato';

export interface DatiBusiness {
  colore?: string | null;
}

const COLONNE = `b.id, b.colore, b.stato, b.creato_il, b.aggiornato_il, b.aggiornato_da`;
/** Quanti documenti sono collegati all'attività: l'unico dato collegato che sta nel DB (ticket e clienti sono in ClickUp, #74). */
const COLLEGATI = `(SELECT count(*)::int FROM documenti d WHERE d.business = b.id) AS documenti`;

export interface VoceBusiness {
  id: string;
  colore: string | null;
  stato: StatoBusiness;
  creato_il: Date;
  aggiornato_il: Date;
  aggiornato_da: string | null;
  documenti: number;
}

/** Attività della tabella, attive e archiviate (filtrabili per stato e id), con quanti documenti sono collegati. */
export async function elencoBusiness(db: Interrogabile, f: { stato?: StatoBusiness; q?: string } = {}): Promise<VoceBusiness[]> {
  const q = f.q?.trim().toLowerCase();
  const r = await db.query(
    `SELECT ${COLONNE}, ${COLLEGATI} FROM business b
      WHERE ($1::text IS NULL OR b.stato = $1)
        AND ($2::text IS NULL OR strpos(lower(b.id), $2) > 0)
      ORDER BY (b.stato = 'archiviato'), b.id`,
    [f.stato ?? null, q || null],
  );
  return r.rows as VoceBusiness[];
}

/**
 * Id delle attività attive, per i selettori del portale. Se la tabella non esiste ancora (migrazione 006 non applicata) restituisce un
 * elenco vuoto: il portale continua con le attività già note (fonti ticket, alias ClickUp, regole SLA).
 */
export async function businessAttivi(db: Interrogabile): Promise<string[]> {
  try {
    const r = await db.query<{ id: string }>(`SELECT id FROM business WHERE stato = 'attivo' ORDER BY id`);
    return r.rows.map((x) => x.id);
  } catch (e) {
    if ((e as { code?: string }).code === '42P01') return [];
    throw e;
  }
}

/**
 * L'attività esiste nell'anagrafica ed è attiva: un refuso (o un'attività archiviata) non deve creare un documento con un'attività inventata (#4).
 * Vale per le fonti dashboard/portale, Stripe e GoCardless; la fonte n8n/clickup manda ancora l'alias vecchio e non si controlla (lo aggiornerà Elia).
 * Se la tabella manca (migrazione 006) l'errore sale: nessun documento senza poter controllare l'attività.
 */
export async function businessAttivo(db: Interrogabile, id: string): Promise<boolean> {
  const r = await db.query('SELECT 1 FROM business WHERE id = $1 AND stato = $2', [id, 'attivo']);
  return r.rows.length > 0;
}

async function leggi(db: Interrogabile, id: string, bloccaRiga = false): Promise<VoceBusiness | undefined> {
  const r = await db.query(`SELECT ${COLONNE}, ${COLLEGATI} FROM business b WHERE b.id = $1 ${bloccaRiga ? 'FOR UPDATE OF b' : ''}`, [id]);
  return r.rows[0] as VoceBusiness | undefined;
}

export async function dettaglioBusiness(db: Interrogabile, id: string): Promise<VoceBusiness> {
  const b = await leggi(db, id);
  if (!b) throw new ErroreCrm(404, 'attività non trovata');
  return b;
}

/**
 * Registra un'attività (l'id dello spazio ClickUp, #73) con il suo colore. Id già usato (anche se archiviato) = 409: un id archiviato si ripristina, non si riusa.
 * L'id non si cambia mai dopo la creazione (nessuna funzione e nessun permesso per farlo: la tabella dà all'app solo UPDATE su colore, stato e date).
 */
export async function creaBusiness(db: Interrogabile, d: Pick<DatiBusiness, 'colore'> & { id: string }, chi: string): Promise<VoceBusiness> {
  if (!ID_BUSINESS.test(d.id)) throw new ErroreCrm(400, 'id attività non valido');
  const esistente = await leggi(db, d.id);
  if (esistente) throw erroreGiaPresente(esistente.stato);
  try {
    await db.query(`INSERT INTO business (id, colore, aggiornato_da) VALUES ($1,$2,$3)`, [d.id, d.colore ?? null, chi]);
  } catch (e) {
    // Due creazioni insieme: la seconda trova la riga appena scritta dalla prima (stato "attivo" nel caso comune).
    if ((e as { code?: string }).code === '23505') throw erroreGiaPresente('attivo');
    throw e;
  }
  return dettaglioBusiness(db, d.id);
}

const erroreGiaPresente = (stato: StatoBusiness): ErroreCrm =>
  new ErroreCrm(409, stato === 'archiviato' ? 'quest’attività è già registrata ma archiviata: ripristinala dall’elenco delle archiviate' : 'quest’attività è già registrata', { stato });

/** Modifica il colore (l'id non cambia mai; nome ed etichetta non sono nel DB). Restituisce l'attività e i campi cambiati (prima e dopo) per il registro. */
export async function modificaBusiness(db: Interrogabile, id: string, d: DatiBusiness, chi: string): Promise<{ business: VoceBusiness; cambi: Record<string, { da: unknown; a: unknown }> }> {
  const prima = await leggi(db, id, true);
  if (!prima) throw new ErroreCrm(404, 'attività non trovata');
  const nuovo = { colore: d.colore !== undefined ? d.colore : prima.colore };
  const cambi: Record<string, { da: unknown; a: unknown }> = {};
  if (nuovo.colore !== prima.colore) cambi.colore = { da: prima.colore, a: nuovo.colore };
  if (Object.keys(cambi).length) {
    await db.query(`UPDATE business SET colore = $2, aggiornato_il = now(), aggiornato_da = $3 WHERE id = $1`, [id, nuovo.colore, chi]);
  }
  return { business: await dettaglioBusiness(db, id), cambi };
}

/** Cosa resta collegato all'attività: va mostrato a chi archivia (si archivia comunque, i documenti restano). */
export function avvisiCollegati(b: Pick<VoceBusiness, 'documenti'>): string[] {
  const avvisi: string[] = [];
  if (b.documenti > 0) avvisi.push(`${b.documenti} document${b.documenti === 1 ? 'o collegato resta' : 'i collegati restano'} nello storico`);
  return avvisi;
}

/** Chiave dell'advisory lock che serializza i cambi di stato delle attività (stessa famiglia dei lock di src/db.ts). */
const LOCK_STATO_BUSINESS = 7_302_026_003;

/**
 * Archivia (stato = 'archiviato') o ripristina. 404 se manca, 409 se è già nello stato richiesto o se è l'ultima attività attiva.
 * I cambi di stato sono serializzati da un advisory lock di transazione: niente lock di riga in ordine diverso (deadlock) e due
 * archiviazioni concorrenti delle ultime due attività non possono riuscire entrambe (la seconda rilegge lo stato dopo la prima).
 */
export async function cambiaStatoBusiness(db: Interrogabile, id: string, nuovo: StatoBusiness, chi: string): Promise<VoceBusiness> {
  await db.query('SELECT pg_advisory_xact_lock($1)', [LOCK_STATO_BUSINESS]);
  const prima = await leggi(db, id, true);
  if (!prima) throw new ErroreCrm(404, 'attività non trovata');
  if (prima.stato === nuovo) throw new ErroreCrm(409, nuovo === 'archiviato' ? 'l’attività è già archiviata' : 'l’attività è già attiva');
  if (nuovo === 'archiviato') {
    const altre = await db.query(`SELECT 1 FROM business WHERE stato = 'attivo' AND id <> $1 LIMIT 1`, [id]);
    if (!altre.rowCount) throw new ErroreCrm(409, 'non puoi archiviare l’ultima attività attiva: crea o ripristina prima un’altra attività');
  }
  await db.query(`UPDATE business SET stato = $2, aggiornato_il = now(), aggiornato_da = $3 WHERE id = $1`, [id, nuovo, chi]);
  return dettaglioBusiness(db, id);
}

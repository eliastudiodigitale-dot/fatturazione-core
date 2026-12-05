// Impostazioni > Business (#54.4, #58 D14): anagrafica delle attività nella tabella `business` (migrazione 006).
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
  nome?: string;
  etichetta?: string;
  colore?: string | null;
}

const COLONNE = `b.id, b.nome, b.etichetta, b.colore, b.stato, b.creato_il, b.aggiornato_il, b.aggiornato_da`;
const COLLEGATI = `
  (SELECT count(*)::int FROM documenti d WHERE d.business = b.id) AS documenti,
  (SELECT count(*)::int FROM ticket t WHERE t.business = b.id) AS ticket,
  (SELECT count(*)::int FROM crm_clienti c WHERE NOT c.eliminato AND b.id = ANY(c.businesses)) AS clienti`;

export interface VoceBusiness {
  id: string;
  nome: string;
  etichetta: string;
  colore: string | null;
  stato: StatoBusiness;
  creato_il: Date;
  aggiornato_il: Date;
  aggiornato_da: string | null;
  documenti: number;
  ticket: number;
  clienti: number;
}

/** Attività della tabella, attive e archiviate (filtrabili per stato e testo), con quanti documenti, ticket e clienti sono collegati. */
export async function elencoBusiness(db: Interrogabile, f: { stato?: StatoBusiness; q?: string } = {}): Promise<VoceBusiness[]> {
  const q = f.q?.trim().toLowerCase();
  const r = await db.query(
    `SELECT ${COLONNE}, ${COLLEGATI} FROM business b
      WHERE ($1::text IS NULL OR b.stato = $1)
        AND ($2::text IS NULL OR strpos(lower(b.id || ' ' || b.nome || ' ' || b.etichetta), $2) > 0)
      ORDER BY (b.stato = 'archiviato'), lower(b.nome)`,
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

async function leggi(db: Interrogabile, id: string, bloccaRiga = false): Promise<VoceBusiness | undefined> {
  const r = await db.query(`SELECT ${COLONNE}, ${COLLEGATI} FROM business b WHERE b.id = $1 ${bloccaRiga ? 'FOR UPDATE OF b' : ''}`, [id]);
  return r.rows[0] as VoceBusiness | undefined;
}

export async function dettaglioBusiness(db: Interrogabile, id: string): Promise<VoceBusiness> {
  const b = await leggi(db, id);
  if (!b) throw new ErroreCrm(404, 'attività non trovata');
  return b;
}

/** Crea un'attività. Id già usato (anche se archiviato) = 409: un id archiviato si ripristina, non si riusa. */
export async function creaBusiness(db: Interrogabile, d: Required<Pick<DatiBusiness, 'nome' | 'etichetta'>> & Pick<DatiBusiness, 'colore'> & { id: string }, chi: string): Promise<VoceBusiness> {
  if (!ID_BUSINESS.test(d.id)) throw new ErroreCrm(400, 'id attività non valido');
  if (!d.nome.trim() || !d.etichetta.trim()) throw new ErroreCrm(400, 'nome ed etichetta non possono essere vuoti');
  try {
    await db.query(`INSERT INTO business (id, nome, etichetta, colore, aggiornato_da) VALUES ($1,$2,$3,$4,$5)`, [d.id, d.nome.trim(), d.etichetta.trim(), d.colore ?? null, chi]);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new ErroreCrm(409, 'esiste già un’attività con questo id (se è archiviata, ripristinala)');
    throw e;
  }
  return dettaglioBusiness(db, d.id);
}

/** Modifica nome, etichetta e colore (l'id non cambia mai). Restituisce l'attività e i campi cambiati (prima e dopo) per il registro. */
export async function modificaBusiness(db: Interrogabile, id: string, d: DatiBusiness, chi: string): Promise<{ business: VoceBusiness; cambi: Record<string, { da: unknown; a: unknown }> }> {
  const prima = await leggi(db, id, true);
  if (!prima) throw new ErroreCrm(404, 'attività non trovata');
  if (d.nome !== undefined && !d.nome.trim()) throw new ErroreCrm(400, 'il nome non può essere vuoto');
  if (d.etichetta !== undefined && !d.etichetta.trim()) throw new ErroreCrm(400, 'l\u2019etichetta non può essere vuota');
  const nuovo = {
    nome: d.nome !== undefined ? d.nome.trim() : prima.nome,
    etichetta: d.etichetta !== undefined ? d.etichetta.trim() : prima.etichetta,
    colore: d.colore !== undefined ? d.colore : prima.colore,
  };
  const cambi: Record<string, { da: unknown; a: unknown }> = {};
  for (const k of ['nome', 'etichetta', 'colore'] as const) if (nuovo[k] !== prima[k]) cambi[k] = { da: prima[k], a: nuovo[k] };
  if (Object.keys(cambi).length) {
    await db.query(`UPDATE business SET nome = $2, etichetta = $3, colore = $4, aggiornato_il = now(), aggiornato_da = $5 WHERE id = $1`, [id, nuovo.nome, nuovo.etichetta, nuovo.colore, chi]);
  }
  return { business: await dettaglioBusiness(db, id), cambi };
}

/** Cosa resta collegato all'attività: va mostrato a chi archivia (si archivia comunque, i documenti restano). */
export function avvisiCollegati(b: Pick<VoceBusiness, 'documenti' | 'ticket' | 'clienti'>): string[] {
  const avvisi: string[] = [];
  if (b.documenti > 0) avvisi.push(`${b.documenti} document${b.documenti === 1 ? 'o collegato resta' : 'i collegati restano'} nello storico`);
  if (b.ticket > 0) avvisi.push(`${b.ticket} ticket collegat${b.ticket === 1 ? 'o resta' : 'i restano'} nello storico`);
  if (b.clienti > 0) avvisi.push(`${b.clienti} client${b.clienti === 1 ? 'e collegato resta' : 'i collegati restano'} nel CRM`);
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

// Viste salvate del portale (filtri con un nome, per sezione), senza migrazione: nella tabella `impostazioni` (006), una chiave per utente `crm.viste.<sub>` con
// l'elenco delle sue viste. Una vista "condivisa" la vedono tutti gli utenti nella stessa sezione ma la cancella solo chi l'ha creata.
//
// Privacy (#59, #76, #97): nel DB restano solo nomi scelti dall'utente e filtri tecnici (attività, stati, interruttori). Il testo cercato (`q`), l'assegnatario (una
// email) e il cliente non si salvano mai: sono tolti dal filtro prima di scrivere. Il sub è l'identificativo Keycloak (nessun nome né email, #76).
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { inTransazione, type Interrogabile } from './db.js';
import { scriviAudit } from './audit.js';
import { ErroreCrm } from './crm-ops.js';

export const SEZIONI_VISTE = ['clienti', 'ticket', 'fatture', 'trattative', 'dafare'] as const;
export type SezioneVista = (typeof SEZIONI_VISTE)[number];
const PREFISSO = 'crm.viste.';
const RE_CHIAVE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RE_CAMPO_FILTRO = /^[a-z][a-z0-9_]{0,29}$/;
const FILTRI_VIETATI = new Set(['q', 'assegnato', 'cliente', 'chi', 'righe', 'offset', 'totale']);
const MAX_PER_UTENTE = 30;
/** Dimensione massima del JSON delle viste di un utente (la riga di `impostazioni` ha un limite sul valore). */
const MAX_BYTE_VISTE = 30000;
const CONTROLLO = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export type FiltroVista = Record<string, string | boolean>;
export interface VistaSalvata {
  id: string;
  nome: string;
  sezione: SezioneVista;
  filtro: FiltroVista;
  condivisa: boolean;
}
export interface VistaElenco extends VistaSalvata {
  /** Vera se è dell'utente che chiede (solo le sue si cancellano). */
  mia: boolean;
}

/** Chiave dell'utente: il sub così com'è se è una chiave valida, altrimenti la sua impronta (mai un sub in un formato inatteso che rompe la regola della tabella). */
export function chiaveVisteDi(sub: string): string {
  const diretta = `${PREFISSO}${sub}`;
  return RE_CHIAVE.test(diretta) ? diretta : `${PREFISSO}h-${createHash('sha256').update(sub).digest('hex').slice(0, 32)}`;
}

const leggiVoci = (valore: unknown): VistaSalvata[] => {
  const lista = valore !== null && typeof valore === 'object' ? (valore as { viste?: unknown }).viste : undefined;
  if (!Array.isArray(lista)) return [];
  return lista.filter((x): x is VistaSalvata => x !== null && typeof x === 'object' && typeof (x as VistaSalvata).id === 'string' && typeof (x as VistaSalvata).nome === 'string' && (SEZIONI_VISTE as readonly string[]).includes((x as VistaSalvata).sezione));
};

/** Viste di una sezione: le proprie e quelle condivise dagli altri, in ordine di nome. */
export async function elencoViste(db: Interrogabile, sub: string, sezione: string): Promise<{ viste: VistaElenco[] }> {
  if (!(SEZIONI_VISTE as readonly string[]).includes(sezione)) throw new ErroreCrm(400, 'sezione non valida', { campo: 'sezione' });
  const mia = chiaveVisteDi(sub);
  const r = await db.query<{ chiave: string; valore: unknown }>(`SELECT chiave, valore FROM impostazioni WHERE chiave LIKE 'crm.viste.%' AND valore <> 'null'::jsonb`);
  const viste: VistaElenco[] = [];
  for (const riga of r.rows) {
    for (const v of leggiVoci(riga.valore)) {
      if (v.sezione !== sezione) continue;
      const mio = riga.chiave === mia;
      if (mio || v.condivisa) viste.push({ id: v.id, nome: v.nome, sezione: v.sezione, filtro: v.filtro ?? {}, condivisa: Boolean(v.condivisa), mia: mio });
    }
  }
  return { viste: viste.sort((a, b) => a.nome.localeCompare(b.nome, 'it', { sensitivity: 'base' }) || a.id.localeCompare(b.id)) };
}

/** Tiene del filtro solo i campi tecnici con un valore semplice: niente testo cercato, assegnatario o cliente. */
export function ripulisciFiltro(grezzo: unknown): FiltroVista {
  const out: FiltroVista = {};
  if (grezzo === null || typeof grezzo !== 'object' || Array.isArray(grezzo)) return out;
  for (const [k, v] of Object.entries(grezzo as Record<string, unknown>).slice(0, 30)) {
    if (!RE_CAMPO_FILTRO.test(k) || FILTRI_VIETATI.has(k)) continue;
    if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string' && v.length <= 200 && !CONTROLLO.test(v)) out[k] = v;
  }
  return out;
}

export async function salvaVista(pool: pg.Pool, sub: string, ruolo: string, rete: string | undefined, d: { sezione: string; nome: string; filtro?: unknown; condivisa?: boolean }): Promise<{ id: string }> {
  if (!(SEZIONI_VISTE as readonly string[]).includes(d.sezione)) throw new ErroreCrm(400, 'sezione non valida', { campo: 'sezione' });
  const nome = typeof d.nome === 'string' ? d.nome.trim() : '';
  if (!nome || nome.length > 60 || CONTROLLO.test(nome)) throw new ErroreCrm(400, 'nome della vista non valido (da 1 a 60 caratteri)', { campo: 'nome' });
  const nuova: VistaSalvata = { id: `v${randomBytes(6).toString('hex')}`, nome, sezione: d.sezione as SezioneVista, filtro: ripulisciFiltro(d.filtro), condivisa: d.condivisa === true };
  const chiave = chiaveVisteDi(sub);
  await inTransazione(pool, async (c) => {
    const prima = (await c.query<{ valore: unknown }>(`SELECT valore FROM impostazioni WHERE chiave = $1 FOR UPDATE`, [chiave])).rows[0]?.valore;
    const viste = leggiVoci(prima);
    if (viste.length >= MAX_PER_UTENTE) throw new ErroreCrm(409, `Hai già ${MAX_PER_UTENTE} viste salvate: eliminane qualcuna.`, { codice: 'troppe_viste' });
    if (viste.some((v) => v.sezione === nuova.sezione && v.nome.toLowerCase() === nome.toLowerCase())) throw new ErroreCrm(409, 'Esiste già una tua vista con questo nome.', { codice: 'vista_gia_presente' });
    const json = JSON.stringify({ viste: [...viste, nuova] });
    if (Buffer.byteLength(json, 'utf8') > MAX_BYTE_VISTE) throw new ErroreCrm(409, 'Le tue viste salvate occupano troppo spazio: elimina qualche vista o semplifica i filtri.', { codice: 'troppe_viste' });
    await c.query(
      `INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, aggiornato_il = now(), aggiornato_da = EXCLUDED.aggiornato_da`,
      [chiave, json, `u:${sub}`],
    );
    await scriviAudit(c, { chi: sub, ruolo, rete, azione: 'vista.salvata', oggetto: nuova.id, dettagli: { sezione: nuova.sezione, condivisa: nuova.condivisa, campi: Object.keys(nuova.filtro) } });
  });
  return { id: nuova.id };
}

/** Elimina una vista dell'utente; una vista altrui (anche condivisa) risponde 404, come una vista inesistente. */
export async function eliminaVista(pool: pg.Pool, sub: string, ruolo: string, rete: string | undefined, id: string): Promise<void> {
  const chiave = chiaveVisteDi(sub);
  await inTransazione(pool, async (c) => {
    const prima = (await c.query<{ valore: unknown }>(`SELECT valore FROM impostazioni WHERE chiave = $1 FOR UPDATE`, [chiave])).rows[0]?.valore;
    const viste = leggiVoci(prima);
    const resto = viste.filter((v) => v.id !== id);
    if (resto.length === viste.length) throw new ErroreCrm(404, 'vista non trovata');
    await c.query(`UPDATE impostazioni SET valore = $2::jsonb, aggiornato_il = now(), aggiornato_da = $3 WHERE chiave = $1`, [chiave, JSON.stringify({ viste: resto }), `u:${sub}`]);
    await scriviAudit(c, { chi: sub, ruolo, rete, azione: 'vista.eliminata', oggetto: id });
  });
}

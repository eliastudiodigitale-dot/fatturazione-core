// Emissione dei documenti dal portale (#46): nuova fattura o proforma, conversione da proforma a fattura (#31), annullo della proforma (#9, #43).
// Nessuna logica di numerazione qui: il numero lo assegna solo riserva_numero (#1) attraverso `riserva`, la stessa strada di POST /v1/documenti.
// Fail closed (#4): nel dubbio (attività sconosciuta, proforma non convertibile, busta non valida) non si emette e si dice perché.
import type { Tipo } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { attivitaConsentita } from './api-comune.js';
import { avvisiBusta, canonico, controllaBusta, payloadDaBusta, type Busta, type Cliente } from './busta.js';
import { inTransazione, type Interrogabile } from './db.js';
import { ErroreStato, cambiaStato, perRef, riserva, vistaLeggera, type Documento } from './documenti.js';
import type { Ambito } from './sql.js';
import type pg from 'pg';

type Vista = ReturnType<typeof vistaLeggera>;

/** Esito di una riserva da busta: il documento, oppure il motivo per cui la ref esistente non coincide (409). */
export type EsitoRiserva =
  | { ok: true; d: Documento }
  | { ok: false; d: Documento; errore: string; codice: 'ref_con_dati_diversi' | 'ref_annullata'; documento: Vista };

/**
 * Riserva il numero per una busta già controllata. Stessa ref = stesso documento: se i dati sono diversi non si sovrascrive nulla
 * e se il documento esistente è annullato non lo si riusa. Condivisa da POST /v1/documenti e dal portale.
 */
export async function riservaBusta(db: Interrogabile, b: Busta): Promise<EsitoRiserva> {
  const payload = payloadDaBusta(b);
  const d = await riserva(db, { ref: b.ref, tipo: b.tipo, fonte: b.fonte, business: b.business, payload });
  if (d.tipo !== b.tipo || d.fonte !== b.fonte || canonico(d.payload) !== canonico(payload) || d.business !== b.business)
    return { ok: false, d, codice: 'ref_con_dati_diversi', errore: 'ref già usata con dati diversi: il documento esistente non è stato modificato', documento: vistaLeggera(d) };
  if (d.stato === 'annullato')
    return { ok: false, d, codice: 'ref_annullata', errore: 'documento annullato: per rifarlo inviare la stessa busta con "versione" (2, 3, ...)', documento: vistaLeggera(d) };
  return { ok: true, d };
}

/** rif_proforma deve indicare una proforma esistente e non annullata (400 con codice, come per POST /v1/documenti). */
export async function controllaRifProforma(db: Interrogabile, ref: string): Promise<{ errore: string; codice: 'proforma_inesistente' | 'proforma_annullata' } | undefined> {
  const p = await perRef(db, ref);
  if (!p || p.tipo !== 'proforma') return { errore: 'rif_proforma: proforma inesistente', codice: 'proforma_inesistente' };
  if (p.stato === 'annullato') return { errore: 'rif_proforma: proforma annullata', codice: 'proforma_annullata' };
  return undefined;
}

const conflitto = (e: Extract<EsitoRiserva, { ok: false }>) => new ErroreCrm(409, e.errore, { codice: e.codice, documento: e.documento });

/** L'attività esiste nell'anagrafica business ed è attiva: un refuso non deve creare un documento con un'attività inventata (#4). */
async function businessAttivo(db: Interrogabile, id: string): Promise<boolean> {
  const r = await db.query('SELECT 1 FROM business WHERE id = $1 AND stato = $2', [id, 'attivo']);
  return r.rows.length > 0;
}

export interface NuovoDocumento {
  id_richiesta: string;
  tipo: Tipo;
  business: string;
  cliente: Cliente;
  righe: { descrizione: string; importo: number }[];
  rata?: string;
  note?: string;
}

/** Ref di un documento emesso dal portale (#18): lo stesso id di richiesta dà sempre lo stesso ref, quindi lo stesso numero. */
export const refPortale = (id: string, tipo: Tipo) => `dashboard|${id}|${tipo}`;

/** Nuova fattura o proforma. Il numero lo assegna il servizio (#1). */
export async function emettiDaPortale(db: Interrogabile, ambito: Ambito, n: NuovoDocumento): Promise<{ documento: Vista; avvisi: string[]; nuovo: boolean }> {
  attivitaConsentita(ambito, n.business);
  if (!(await businessAttivo(db, n.business))) throw new ErroreCrm(400, 'attività sconosciuta o archiviata', { codice: 'business_non_valido' });
  const b: Busta = {
    fonte: 'dashboard',
    ref: refPortale(n.id_richiesta, n.tipo),
    tipo: n.tipo,
    business: n.business,
    cliente: n.cliente,
    righe: n.righe,
    ...(n.rata ? { rata: n.rata } : {}),
    ...(n.note ? { note: n.note } : {}),
  };
  const errore = controllaBusta(b, 'dashboard');
  if (errore) throw new ErroreCrm(400, errore, { codice: 'busta_non_valida' });
  // Ritentativi con lo stesso id (anche in parallelo): si serializzano sul ref, così si sa con certezza se il documento esiste già.
  // Il lock vale fino a fine transazione, quindi `db` deve essere il client di una transazione (lo è nella rotta del portale).
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [b.ref]);
  const esisteva = (await perRef(db, b.ref)) !== undefined;
  const esito = await riservaBusta(db, b);
  if (!esito.ok) throw conflitto(esito);
  return { documento: vistaLeggera(esito.d), avvisi: avvisiBusta(b), nuovo: !esisteva };
}

/** Una proforma già convertita in fattura non si annulla (409). Da chiamare sotto il lock della proforma, nella transazione dell'annullo. */
export async function rifiutaSeConvertita(db: Interrogabile, ref: string): Promise<void> {
  const gia = await db.query(`SELECT 1 FROM documenti WHERE tipo = 'fattura' AND payload->>'rif_proforma' = $1 LIMIT 1`, [ref]);
  if (gia.rows.length > 0) throw new ErroreStato(409, 'proforma già convertita in fattura');
}

/** La proforma è di un'attività visibile a chi chiede, altrimenti 404 (non si rivela che esiste). */
async function proformaVisibile(db: Interrogabile, ambito: Ambito, ref: string): Promise<Documento> {
  const d = await perRef(db, ref);
  if (!d || (ambito.business !== null && (d.business === null || !ambito.business.includes(d.business)))) throw new ErroreStato(404, 'documento non trovato');
  return d;
}

/**
 * Da proforma a fattura (#31): nuova fattura con righe, cliente e attività della proforma, payload.rif_proforma = ref della proforma.
 * Il ref della fattura dipende solo dalla proforma, quindi non possono nascere due fatture dalla stessa; la proforma resta bloccata
 * (FOR UPDATE) per tutta l'operazione, così convertire e annullare in parallelo non si incrociano.
 *
 * ClickUp: #31 vuole la stessa task (nr-fattura e t-fattura sulla task della proforma). Il worker (src/worker.ts) oggi crea invece
 * una task nuova per ogni documento 'riservato', con chiave `fattura|anno|numero`, nella stessa lista e collegata allo stesso progetto
 * (dati_fonte è copiato). Non cambiato in questo pezzo: la riunificazione sulla stessa task è lavoro del worker, da concordare.
 */
export async function convertiProforma(
  pool: pg.Pool,
  ambito: Ambito,
  ref: string,
  /** Eseguita nella stessa transazione, dopo la riserva (registro delle attività): se fallisce, il numero non si consuma. */
  dopo?: (db: Interrogabile, esito: { documento: Vista; avvisi: string[]; business: string }) => Promise<void>,
): Promise<{ documento: Vista; avvisi: string[] }> {
  return inTransazione(pool, async (c) => {
    const lock = await c.query<{ id: string }>('SELECT id FROM documenti WHERE ref = $1 FOR UPDATE', [ref]);
    if (!lock.rows[0]) throw new ErroreStato(404, 'documento non trovato');
    const p = await proformaVisibile(c, ambito, ref);
    if (p.tipo !== 'proforma') throw new ErroreCrm(400, 'si può convertire solo una proforma', { codice: 'non_proforma' });
    if (p.stato === 'annullato') throw new ErroreCrm(409, 'proforma annullata: non si può convertire', { codice: 'proforma_annullata' });
    if (!p.business) throw new ErroreCrm(409, 'proforma senza attività: non si può convertire', { codice: 'business_mancante' });
    // Come per l'emissione (#4): attività archiviata o non in anagrafica, nessuna fattura.
    if (!(await businessAttivo(c, p.business))) throw new ErroreCrm(400, 'attività sconosciuta o archiviata', { codice: 'business_non_valido' });
    const gia = await c.query<Pick<Documento, 'ref' | 'numero' | 'anno' | 'tipo' | 'stato' | 'data_riserva'>>(
      `SELECT ref, numero, anno, tipo, stato, data_riserva FROM documenti WHERE tipo = 'fattura' AND payload->>'rif_proforma' = $1 ORDER BY id LIMIT 1`,
      [ref],
    );
    if (gia.rows[0]) throw new ErroreCrm(409, 'proforma già convertita in fattura', { codice: 'gia_convertita', documento: vistaLeggera(gia.rows[0]) });
    const b: Busta = {
      fonte: 'dashboard',
      ref: `dashboard|conv:${p.id}|fattura`, // ':' non è ammesso negli id scelti dal client: nessuna collisione possibile
      tipo: 'fattura',
      business: p.business,
      cliente: p.payload.cliente as Cliente,
      righe: p.payload.righe,
      ...(p.payload.rata ? { rata: p.payload.rata } : {}),
      ...(p.payload.note ? { note: p.payload.note } : {}),
      ...(p.payload.dati_fonte ? { dati_fonte: p.payload.dati_fonte as Busta['dati_fonte'] } : {}),
      rif_proforma: p.ref,
    };
    const errore = controllaBusta(b, 'dashboard');
    if (errore) throw new ErroreCrm(400, errore, { codice: 'busta_non_valida' });
    const esito = await riservaBusta(c, b);
    if (!esito.ok) throw conflitto(esito);
    const r = { documento: vistaLeggera(esito.d), avvisi: avvisiBusta(b) };
    if (dopo) await dopo(c, { ...r, business: p.business });
    return r;
  });
}

/** Annullo di una proforma con motivo (#9, #43): stessa logica di POST /v1/documenti/:ref/annulla. Le fatture non si annullano mai; una proforma già convertita in fattura nemmeno (409). */
export async function annullaProforma(
  pool: pg.Pool,
  ambito: Ambito,
  ref: string,
  motivo: string,
  utente: string,
  /** Eseguita nella stessa transazione del cambio di stato (registro delle attività). */
  dopo?: (db: Interrogabile, documento: Vista, business: string | null) => Promise<void>,
): Promise<Vista> {
  const d0 = await proformaVisibile(pool, ambito, ref);
  if (d0.tipo === 'fattura') throw new ErroreStato(409, 'le fatture si correggono con nota di credito');
  const d = await cambiaStato(pool, ref, 'annullato', {
    noteAnnullo: motivo,
    dettaglio: { da: 'dashboard', utente },
    // Sotto il lock della proforma (FOR UPDATE di cambiaStato) e nella stessa transazione: se nel frattempo è nata una fattura, si torna indietro.
    // Converti e annulla in parallelo si serializzano sul lock: passa una sola delle due.
    dopo: async (c, doc) => {
      await rifiutaSeConvertita(c, ref);
      if (dopo) await dopo(c, vistaLeggera(doc), doc.business);
    },
  });
  return vistaLeggera(d);
}

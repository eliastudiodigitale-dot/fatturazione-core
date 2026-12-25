// Emissione dei documenti dal portale (#46): nuova fattura o proforma, conversione da proforma a fattura (#31), annullo della proforma (#9, #43).
// Nessuna logica di numerazione qui: il numero lo assegna solo riserva_numero (#1) attraverso `riserva`, la stessa strada di POST /v1/documenti.
// Fail closed (#4): nel dubbio (attività sconosciuta, proforma non convertibile, busta non valida) non si emette e si dice perché.
// Nel DB non entrano dati di persone o aziende (#59, #74): il payload tiene solo id tecnici e l'impronta del contenuto; cliente e righe passano
// in transito, in RAM cifrati (src/transito.ts), fino alla creazione della task ClickUp.
import type { Tipo } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { attivitaConsentita } from './api-comune.js';
import { avvisiBusta, chiaveImpronta, contenutoCoincide, controllaBusta, datiTransito, payloadDaBusta, type Busta, type Cliente } from './busta.js';
import { businessAttivo } from './business.js';
import { inTransazione, type Interrogabile } from './db.js';
import { ErroreStato, ErroreTotale, cambiaStato, perRef, refConversione, rifiutaStorico, riserva, totaleRighe, vistaLeggera, type Documento } from './documenti.js';
import { fatturaDiProforma, type Ambito } from './sql.js';
import { ArchivioTransito, transitoProcesso } from './transito.js';
import type pg from 'pg';

type Vista = ReturnType<typeof vistaLeggera>;

/** Ciò che serve a emettere senza salvare dati personali: la chiave dell'impronta (stabile, derivata dal token owner) e l'archivio in RAM. */
export interface ContestoEmissione {
  chiave: Buffer;
  transito: ArchivioTransito;
}
export const contestoEmissione = (cfg: { tokens: { owner: string } }, transito: ArchivioTransito = transitoProcesso): ContestoEmissione => ({
  chiave: chiaveImpronta(cfg.tokens.owner),
  transito,
});

/** Esito di una riserva da busta: il documento, oppure il motivo per cui la ref esistente non coincide (409). */
export type EsitoRiserva =
  | { ok: true; d: Documento; /** Da chiamare DOPO il commit: mette cliente e righe nell'archivio in RAM (solo se il documento è ancora da creare in ClickUp). */ conserva: () => void }
  | { ok: false; d: Documento; errore: string; codice: 'ref_con_dati_diversi' | 'ref_annullata'; documento: Vista };

/**
 * Riserva il numero per una busta già controllata. Stessa ref = stesso documento: se i dati sono diversi non si sovrascrive nulla
 * e se il documento esistente è annullato non lo si riusa. Condivisa da POST /v1/documenti e dal portale.
 * "Dati diversi" si decide sull'impronta del contenuto (HMAC), non su dati in chiaro: nel DB non ce ne sono (#74).
 */
export async function riservaBusta(db: Interrogabile, b: Busta, ctx: ContestoEmissione): Promise<EsitoRiserva> {
  const payload = payloadDaBusta(b, ctx.chiave);
  const d = await riserva(db, { ref: b.ref, tipo: b.tipo, fonte: b.fonte, business: b.business, payload, righe: b.righe });
  if (d.tipo !== b.tipo || d.fonte !== b.fonte || d.business !== b.business || !contenutoCoincide(d.payload, b, ctx.chiave))
    return { ok: false, d, codice: 'ref_con_dati_diversi', errore: 'ref già usata con dati diversi: il documento esistente non è stato modificato', documento: vistaLeggera(d) };
  if (d.stato === 'annullato')
    return { ok: false, d, codice: 'ref_annullata', errore: 'documento annullato: per rifarlo inviare la stessa busta con "versione" (2, 3, ...)', documento: vistaLeggera(d) };
  const dati = datiTransito(b);
  // Un ritentativo di un documento ancora da creare rimette i dati in archivio (dopo un riavvio o una scadenza); a task creata non serve più niente.
  return { ok: true, d, conserva: () => (d.stato === 'riservato' ? ctx.transito.metti(d.ref, dati) : undefined) };
}

/** rif_proforma deve indicare una proforma esistente e non annullata (400 con codice, come per POST /v1/documenti). Si controlla e basta: nel DB non si salva (#74, #83). */
export async function controllaRifProforma(db: Interrogabile, ref: string): Promise<{ errore: string; codice: 'proforma_inesistente' | 'proforma_annullata' } | undefined> {
  const p = await perRef(db, ref);
  if (!p || p.tipo !== 'proforma') return { errore: 'rif_proforma: proforma inesistente', codice: 'proforma_inesistente' };
  if (p.stato === 'annullato') return { errore: 'rif_proforma: proforma annullata', codice: 'proforma_annullata' };
  rifiutaStorico(p);
  return undefined;
}

const conflitto = (e: Extract<EsitoRiserva, { ok: false }>) => new ErroreCrm(409, e.errore, { codice: e.codice, documento: e.documento });

export interface NuovoDocumento {
  id_richiesta: string;
  tipo: Tipo;
  business: string;
  cliente: Cliente;
  righe: { descrizione: string; importo: number }[];
  rata?: string;
  note?: string;
  /** Id tecnici del progetto ClickUp (e, in RAM, nome e cliente) per la creazione della task: solo per la proforma approvata nel portale (#110). */
  dati_fonte?: Busta['dati_fonte'];
  /** Rifacimento di una proforma annullata (#122): il ref prende il suffisso `|v<versione>` (2, 3...), come per POST /v1/documenti; senza, il ref base. */
  versione?: number;
}

/** Ref di un documento emesso dal portale (#18): lo stesso id di richiesta dà sempre lo stesso ref, quindi lo stesso numero. */
export const refPortale = (id: string, tipo: Tipo) => `dashboard|${id}|${tipo}`;

/** Nuova fattura o proforma. Il numero lo assegna il servizio (#1). Dopo il commit della transazione chiamare `conserva()`. */
export async function emettiDaPortale(
  db: Interrogabile,
  ambito: Ambito,
  n: NuovoDocumento,
  ctx: ContestoEmissione,
): Promise<{ documento: Vista; avvisi: string[]; nuovo: boolean; conserva: () => void }> {
  attivitaConsentita(ambito, n.business);
  if (!(await businessAttivo(db, n.business))) throw new ErroreCrm(400, 'attività sconosciuta o archiviata', { codice: 'business_non_valido' });
  const b: Busta = {
    fonte: 'dashboard',
    ref: refPortale(n.id_richiesta, n.tipo) + (n.versione && n.versione > 1 ? `|v${n.versione}` : ''),
    tipo: n.tipo,
    business: n.business,
    cliente: n.cliente,
    righe: n.righe,
    ...(n.versione && n.versione > 1 ? { versione: n.versione } : {}),
    ...(n.rata ? { rata: n.rata } : {}),
    ...(n.note ? { note: n.note } : {}),
    ...(n.dati_fonte ? { dati_fonte: n.dati_fonte } : {}),
  };
  const errore = controllaBusta(b, 'dashboard');
  if (errore) throw new ErroreCrm(400, errore, { codice: 'busta_non_valida' });
  // Ritentativi con lo stesso id (anche in parallelo): si serializzano sul ref, così si sa con certezza se il documento esiste già.
  // Il lock vale fino a fine transazione, quindi `db` deve essere il client di una transazione (lo è nella rotta del portale).
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [b.ref]);
  const esisteva = (await perRef(db, b.ref)) !== undefined;
  const esito = await riservaBusta(db, b, ctx);
  if (!esito.ok) throw conflitto(esito);
  return { documento: vistaLeggera(esito.d), avvisi: avvisiBusta(b), nuovo: !esisteva, conserva: esito.conserva };
}

/**
 * Una proforma già convertita in fattura non si annulla (409). Da chiamare sotto il lock della proforma, nella transazione dell'annullo.
 * Convertita = c'è una fattura non annullata nata da lei: ref della conversione dal portale, o stessa task ClickUp (#31, #83).
 */
export async function rifiutaSeConvertita(db: Interrogabile, proforma: Pick<Documento, 'id' | 'clickup_task_id'>): Promise<void> {
  const gia = await db.query(
    `SELECT 1 FROM documenti f, (SELECT $1::bigint AS id, $2::text AS clickup_task_id) p WHERE ${fatturaDiProforma('p', 'f')} LIMIT 1`,
    [proforma.id, proforma.clickup_task_id],
  );
  if (gia.rows.length > 0) throw new ErroreStato(409, 'proforma già convertita in fattura');
}

/** La proforma è di un'attività visibile a chi chiede, altrimenti 404 (non si rivela che esiste). */
async function proformaVisibile(db: Interrogabile, ambito: Ambito, ref: string): Promise<Documento> {
  const d = await perRef(db, ref);
  if (!d || (ambito.business !== null && (d.business === null || !ambito.business.includes(d.business)))) throw new ErroreStato(404, 'documento non trovato');
  return d;
}

/** Dati che il portale deve mandare per convertire: nel DB non ci sono più (#74), quindi non si possono copiare dalla proforma. */
export interface DatiConversione {
  cliente: Cliente;
  righe: { descrizione: string; importo: number }[];
  note?: string;
}

/**
 * Da proforma a fattura (#31, #83): nuova fattura con attività e rata della proforma; cliente e righe arrivano dalla richiesta (nel DB non ci sono più).
 * Il legame con la proforma è nel ref della fattura (`dashboard|conv:<id proforma>|fattura`) e, in ClickUp, nella task in comune: nessun rif_proforma nel DB.
 * Il ref della fattura dipende solo dalla proforma, quindi non possono nascere due fatture dalla stessa; la proforma resta bloccata
 * (FOR UPDATE) per tutta l'operazione, così convertire e annullare in parallelo non si incrociano.
 * Fail closed (#4): le righe devono dare lo stesso totale della proforma, altrimenti non si emette.
 *
 * ClickUp: proforma e fattura sono la stessa task (#31, #83): il worker (src/worker.ts) riconosce il ref della conversione e aggiorna la task della proforma.
 * Dopo il commit della transazione chiamare `conserva()`.
 */
export async function convertiProforma(
  pool: pg.Pool,
  ambito: Ambito,
  ref: string,
  dati: DatiConversione | undefined,
  ctx: ContestoEmissione,
  /** Eseguita nella stessa transazione, dopo la riserva (registro delle attività): se fallisce, il numero non si consuma. */
  dopo?: (db: Interrogabile, esito: { documento: Vista; avvisi: string[]; business: string }) => Promise<void>,
): Promise<{ documento: Vista; avvisi: string[]; conserva: () => void }> {
  return inTransazione(pool, async (c) => {
    const lock = await c.query<{ id: string }>('SELECT id FROM documenti WHERE ref = $1 FOR UPDATE', [ref]);
    if (!lock.rows[0]) throw new ErroreStato(404, 'documento non trovato');
    const p = await proformaVisibile(c, ambito, ref);
    if (p.tipo !== 'proforma') throw new ErroreCrm(400, 'si può convertire solo una proforma', { codice: 'non_proforma' });
    rifiutaStorico(p);
    if (p.stato === 'annullato') throw new ErroreCrm(409, 'proforma annullata: non si può convertire', { codice: 'proforma_annullata' });
    if (!p.business) throw new ErroreCrm(409, 'proforma senza attività: non si può convertire', { codice: 'business_mancante' });
    // Come per l'emissione (#4): attività archiviata o non in anagrafica, nessuna fattura.
    if (!(await businessAttivo(c, p.business))) throw new ErroreCrm(400, 'attività sconosciuta o archiviata', { codice: 'business_non_valido' });
    const gia = await c.query<Pick<Documento, 'ref' | 'numero' | 'anno' | 'tipo' | 'stato' | 'data_riserva'>>(
      `SELECT f.ref, f.numero, f.anno, f.tipo, f.stato, f.data_riserva FROM documenti f, (SELECT $1::bigint AS id, $2::text AS clickup_task_id) p WHERE ${fatturaDiProforma('p', 'f')} ORDER BY f.id LIMIT 1`,
      [p.id, p.clickup_task_id],
    );
    if (gia.rows[0]) throw new ErroreCrm(409, 'proforma già convertita in fattura', { codice: 'gia_convertita', documento: vistaLeggera(gia.rows[0]) });
    if (!dati?.cliente || !dati.righe?.length)
      throw new ErroreCrm(400, 'per convertire servono cliente e righe del documento: nel DB non sono salvati (#74), vanno mandati nella richiesta', { codice: 'dati_conversione_mancanti' });
    let totale: string;
    try {
      totale = totaleRighe(dati.righe);
    } catch (e) {
      if (e instanceof ErroreTotale) throw new ErroreCrm(400, e.message, { codice: 'busta_non_valida' });
      throw e;
    }
    if (totale !== Number(p.totale).toFixed(2))
      throw new ErroreCrm(409, 'il totale delle righe non coincide con quello della proforma: la fattura non si emette', { codice: 'totale_diverso' });
    const b: Busta = {
      fonte: 'dashboard',
      ref: refConversione(p.id), // ':' non è ammesso negli id scelti dal client: nessuna collisione possibile
      tipo: 'fattura',
      business: p.business,
      cliente: dati.cliente,
      righe: dati.righe,
      ...(p.payload.rata ? { rata: p.payload.rata } : {}),
      ...(dati.note ? { note: dati.note } : {}),
      ...(p.payload.dati_fonte ? { dati_fonte: p.payload.dati_fonte as Busta['dati_fonte'] } : {}),
    };
    const errore = controllaBusta(b, 'dashboard');
    if (errore) throw new ErroreCrm(400, errore, { codice: 'busta_non_valida' });
    const esito = await riservaBusta(c, b, ctx);
    if (!esito.ok) throw conflitto(esito);
    const r = { documento: vistaLeggera(esito.d), avvisi: avvisiBusta(b) };
    if (dopo) await dopo(c, { ...r, business: p.business });
    return { ...r, conserva: esito.conserva };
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
  transito: ArchivioTransito = transitoProcesso,
  /** Solo il portale: annulla anche una proforma presa da ClickUp. */
  storico = false,
): Promise<Vista> {
  const d0 = await proformaVisibile(pool, ambito, ref);
  if (d0.tipo === 'fattura') throw new ErroreStato(409, 'le fatture si correggono con nota di credito');
  const d = await cambiaStato(pool, ref, 'annullato', {
    noteAnnullo: motivo,
    storico,
    dettaglio: { da: 'dashboard', utente },
    // Sotto il lock della proforma (FOR UPDATE di cambiaStato) e nella stessa transazione: se nel frattempo è nata una fattura, si torna indietro.
    // Converti e annulla in parallelo si serializzano sul lock: passa una sola delle due.
    dopo: async (c, doc) => {
      await rifiutaSeConvertita(c, doc);
      if (dopo) await dopo(c, vistaLeggera(doc), doc.business);
    },
  });
  transito.togli(ref); // un documento annullato non va più in ClickUp: i suoi dati non servono più
  transito.togli(`${ref}|pf`); // e nemmeno il PDF e le note della proforma approvata (#110)
  return vistaLeggera(d);
}

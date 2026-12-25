// Stato pagata delle fatture (A-F1, #54.6), sulle colonne e sulla tabella della migrazione 006 (bozza): documenti.data_pagamento / scadenza /
// metodo_pagamento / pagato_registrato_da e la tabella `pagamenti` (solo SELECT e INSERT per l'app: una riga di `pagamenti` non si modifica né si cancella).
// Regole di questo pezzo: nessun pagamento parziale né storno (i rimborsi vanno con la nota di credito, #9 e #24); un pagamento copre l'intero documento;
// la fattura è "pagata" quando data_pagamento non è nullo; si pagano solo le fatture non annullate (le proforme no).
// Le funzioni di scrittura vanno chiamate DENTRO una transazione (inTransazione o conAmbito): prendono il lock sul documento (FOR UPDATE) e scrivono
// pagamenti e documento insieme, così due richieste uguali non si incrociano e l'audit del chiamante riesce o fallisce nella stessa transazione.
import { ErroreCrm } from './crm-ops.js';
import type { Interrogabile } from './db.js';
import { ErroreStato, rifiutaStorico } from './documenti.js';
import type { Notificatore } from './notifiche.js';
import { CON_NOTA, TOT_DOC, type Ambito } from './sql.js';

export const METODI = ['bonifico', 'stripe', 'gocardless', 'contanti', 'altro'] as const;
export type Metodo = (typeof METODI)[number];
/** Dal portale non si segnano pagamenti "stripe" né "gocardless": li registra solo il servizio, dagli eventi veri. */
export const METODI_PORTALE = ['bonifico', 'contanti', 'altro'] as const;
export const STATI_PAGAMENTO = ['pagata', 'scaduta', 'da_pagare'] as const;
export type StatoPagamento = (typeof STATI_PAGAMENTO)[number];

/**
 * Stato di pagamento di un documento (alias d): null per proforme e documenti annullati (non si pagano), 'pagata' se data_pagamento non è nullo,
 * altrimenti 'da_pagare' ("Da incassare"), anche con la scadenza passata: i valori mostrati sono due.
 * Una fattura non pagata che ha una nota di credito (#124) non è più da incassare: stato null (come per le note e le proforme), la nota si vede nel dettaglio.
 */
export const STATO_PAGAMENTO = `(CASE WHEN d.tipo <> 'fattura' OR d.stato = 'annullato' THEN NULL
  WHEN d.data_pagamento IS NOT NULL THEN 'pagata'
  WHEN ${CON_NOTA} THEN NULL
  ELSE 'da_pagare' END)`;
/** Fattura non annullata e non pagata (alias d): "da incassare". */
export const NON_PAGATA = `(d.tipo = 'fattura' AND d.stato <> 'annullato' AND d.data_pagamento IS NULL AND NOT ${CON_NOTA})`;
/** Fattura non annullata, non pagata, con scadenza già passata (alias d). */
export const SCADUTA = `(${NON_PAGATA} AND d.scadenza < (now() AT TIME ZONE 'Europe/Rome')::date)`;
/** Le date come testo AAAA-MM-GG: pg legge le colonne `date` come Date locali, che con i fusi orari scivolano di un giorno. */
export const COLONNE_PAGAMENTO = `to_char(d.data_pagamento, 'YYYY-MM-DD') AS data_pagamento, to_char(d.scadenza, 'YYYY-MM-DD') AS scadenza, d.metodo_pagamento, ${STATO_PAGAMENTO} AS stato_pagamento`;

/** Data di oggi (Europe/Rome) come AAAA-MM-GG. */
export const oggiRoma = (adesso: Date = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(adesso);

/** Giorno del calendario AAAA-MM-GG che esiste davvero (niente 2026-02-30), tra il 2000 e il 2100. */
export function giornoValido(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, g] = s.split('-').map(Number) as [number, number, number];
  if (y < 2000 || y > 2100) return false;
  const d = new Date(Date.UTC(y, m - 1, g));
  return d.getUTCFullYear() === y && d.getUTCMonth() === m - 1 && d.getUTCDate() === g;
}

/** Importo positivo con al massimo due decimali, entro il limite di numeric(12,2). */
export function importoValido(x: unknown): x is number {
  if (typeof x !== 'number' || !Number.isFinite(x) || x <= 0 || x > 9_999_999_999.99) return false;
  return Math.abs(x * 100 - Math.round(x * 100)) < 1e-6;
}
const centesimi = (x: number | string) => Math.round(Number(x) * 100);

// ------------------------------------------------------------------ migrazione 006 non applicata
/**
 * Le colonne e la tabella dei pagamenti arrivano con la migrazione 006 (bozza, la applica Elia). Finché non c'è, ogni query che le tocca
 * fallisce con un errore pg 42703 (colonna) o 42P01 (tabella): qui diventa un errore esplicito, che le rotte del portale mostrano come 503
 * e che i webhook di Stripe e GoCardless trattano come "evento da ritentare" (fail closed: nessun numero emesso senza poter registrare l'incasso).
 */
export const MESSAGGIO_MIGRAZIONE_006 = 'migrazione 006 non applicata: colonne dei pagamenti mancanti';
export class ErroreMigrazioneMancante extends Error {
  constructor() {
    super(MESSAGGIO_MIGRAZIONE_006);
    this.name = 'ErroreMigrazioneMancante';
  }
}
const COL = '(?:data_pagamento|scadenza|metodo_pagamento|pagato_registrato_da)';
/**
 * Messaggi di pg per una colonna di `documenti` mancante: con l'alias delle nostre query (`column d.scadenza does not exist`) oppure
 * con la tabella (`column "scadenza" of relation "documenti" does not exist`). Senza questo contesto non si riconosce: un errore su una colonna
 * con lo stesso nome di un'altra tabella non è la 006 mancante.
 */
const COLONNA_DOCUMENTI = new RegExp(`\\bcolumn d\\.${COL}\\b|\\bcolumn "${COL}" of relation "documenti"`);
/** Errore pg 42703 su una colonna dei pagamenti di `documenti` o 42P01 sulla tabella `pagamenti` (non altri errori dello stesso codice). */
export function eMigrazione006Mancante(e: unknown): boolean {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  if (typeof message !== 'string') return false;
  if (code === '42703') return COLONNA_DOCUMENTI.test(message);
  if (code === '42P01') return /\brelation "pagamenti" does not exist/.test(message);
  return false;
}
/** Se l'errore è quello della 006 mancante restituisce l'errore esplicito, altrimenti lo stesso errore. */
export function traduciErrorePagamenti(e: unknown): unknown {
  return eMigrazione006Mancante(e) ? new ErroreMigrazioneMancante() : e;
}
const avvisati = new WeakSet<object>();
/** Un solo avviso (Telegram) per notificatore, cioè per avvio del servizio: gli eventi si ritentano di continuo e non devono mandare un messaggio a ogni giro. */
export function avvisaMigrazioneMancante(notif: Notificatore, dettagli: Record<string, string | number | boolean | null> = {}): void {
  if (avvisati.has(notif)) return;
  avvisati.add(notif);
  notif.anomalia('pagamenti_migrazione_006_mancante', { ...dettagli, azione: 'applicare la migrazione 006: finché manca, gli eventi Stripe e GoCardless restano da elaborare' });
}

const rifiuta = (codice: string, msg: string) => new ErroreCrm(400, msg, { codice });

interface RigaDocumento {
  id: string;
  ref: string;
  tipo: string;
  stato: string;
  fonte: string;
  business: string | null;
  totale: string;
  data_pagamento: string | null;
  scadenza: string | null;
  metodo_pagamento: string | null;
}

/**
 * Documento bloccato (FOR UPDATE) e visibile a chi chiede: fuori ambito o inesistente è sempre 404 (non si rivela che esiste).
 * `ambito` assente = chiamata di servizio (webhook), già autorizzata dal chiamante.
 */
async function bloccaDocumento(db: Interrogabile, where: { ref: string } | { id: string | number }, ambito?: Ambito): Promise<RigaDocumento> {
  const [campo, valore] = 'ref' in where ? ['d.ref', where.ref] : ['d.id', String(where.id)];
  const r = await db.query<RigaDocumento>(
    `SELECT d.id, d.ref, d.tipo, d.stato, d.fonte, d.business, ${TOT_DOC} AS totale, to_char(d.data_pagamento, 'YYYY-MM-DD') AS data_pagamento, to_char(d.scadenza, 'YYYY-MM-DD') AS scadenza, d.metodo_pagamento
       FROM documenti d WHERE ${campo} = $1 FOR UPDATE OF d`,
    [valore],
  );
  const d = r.rows[0];
  if (!d || (ambito && ambito.business !== null && (d.business === null || !ambito.business.includes(d.business)))) throw new ErroreStato(404, 'documento non trovato');
  return d;
}

/** Solo le fatture non annullate si pagano e hanno una scadenza (400 con codice). */
function soloFatturaViva(d: Pick<RigaDocumento, 'tipo' | 'stato'>) {
  if (d.tipo !== 'fattura') throw rifiuta('non_fattura', 'solo le fatture si pagano: la proforma non ha un pagamento');
  if (d.stato === 'annullato') throw rifiuta('documento_annullato', 'documento annullato: non si registrano pagamenti né scadenze');
}

export interface NuovoPagamento {
  importo: number;
  /** AAAA-MM-GG, la data dell'incasso. */
  data: string;
  metodo: Metodo;
  /** Idempotenza: es. `stripe:<invoice_id>`. Se esiste già una riga con lo stesso riferimento, non si scrive nulla. Assente per i pagamenti manuali. */
  riferimento?: string;
  /** sub dell'utente, oppure "servizio:stripe" / "servizio:gocardless". */
  da: string;
}

export interface EsitoPagamento {
  /** Nuova riga in `pagamenti`. Falso se il riferimento esisteva già (ritentativo): in quel caso non cambia niente. */
  inserito: boolean;
  /** Il documento è stato segnato come pagato. Falso se era già pagato (la riga di `pagamenti` c'è comunque). */
  aggiornato: boolean;
}

/**
 * Registra un incasso e segna la fattura come pagata, nella transazione del chiamante. Idempotente sul riferimento (ON CONFLICT DO NOTHING):
 * un ritentativo di un webhook non aggiunge righe e, soprattutto, non rimette "pagata" una fattura su cui un utente ha tolto il pagamento.
 * Le colonne di `documenti` si impostano solo se data_pagamento è ancora nullo.
 */
export async function registraPagamento(db: Interrogabile, docId: string | number, p: NuovoPagamento): Promise<EsitoPagamento> {
  if (!importoValido(p.importo)) throw rifiuta('importo_non_valido', 'importo non valido (positivo, al massimo due decimali)');
  if (!giornoValido(p.data)) throw rifiuta('data_non_valida', 'data non valida (AAAA-MM-GG)');
  if (!(METODI as readonly string[]).includes(p.metodo)) throw rifiuta('metodo_non_valido', 'metodo di pagamento non valido');
  if (!p.da?.trim()) throw rifiuta('autore_mancante', 'chi registra il pagamento è obbligatorio');
  const d = await bloccaDocumento(db, { id: docId });
  soloFatturaViva(d);
  const ins = await db.query(
    `INSERT INTO pagamenti (documento_id, importo, data, metodo, riferimento_esterno, registrato_da) VALUES ($1, $2, $3::date, $4, $5, $6)
     ON CONFLICT (riferimento_esterno) DO NOTHING RETURNING id`,
    [d.id, p.importo, p.data, p.metodo, p.riferimento ?? null, p.da],
  );
  if (!ins.rows[0]) return { inserito: false, aggiornato: false };
  if (d.data_pagamento !== null) return { inserito: true, aggiornato: false };
  await db.query(`UPDATE documenti SET data_pagamento = $2::date, metodo_pagamento = $3, pagato_registrato_da = $4 WHERE id = $1 AND data_pagamento IS NULL`, [d.id, p.data, p.metodo, p.da]);
  return { inserito: true, aggiornato: true };
}

/**
 * L'incasso di una fattura come lo dice ClickUp (#207), quando cambia: data nuova, cambiata o rimessa. `pagamenti` è append-only (solo INSERT): ogni data
 * nuova è una riga in più, senza riferimento esterno; un documento con totale 0 non ne ha. Il metodo di un incasso già registrato resta.
 */
export async function impostaIncasso(db: Interrogabile, docId: string | number, p: { data: string; totale: number; da: string }): Promise<void> {
  await db.query(`UPDATE documenti SET data_pagamento = $2::date, metodo_pagamento = COALESCE(metodo_pagamento, 'altro'), pagato_registrato_da = $3 WHERE id = $1`, [docId, p.data, p.da]);
  if (p.totale > 0)
    await db.query(
      `INSERT INTO pagamenti (documento_id, importo, data, metodo, registrato_da) SELECT id, $2, $3::date, metodo_pagamento, $4 FROM documenti WHERE id = $1`,
      [docId, p.totale, p.data, p.da],
    );
}

/** L'incasso tolto in ClickUp: le righe di `pagamenti` restano. */
export async function togliIncasso(db: Interrogabile, docId: string | number): Promise<void> {
  await db.query(`UPDATE documenti SET data_pagamento = NULL, metodo_pagamento = NULL, pagato_registrato_da = NULL WHERE id = $1`, [docId]);
}

/** Totale di un documento (somma delle righe) in euro, per l'importo predefinito. */
export const totaleDocumento = (d: Pick<RigaDocumento, 'totale'>): number => Number(d.totale);

/**
 * Tutto ciò che serve alla rotta "registra pagamento": blocca il documento (visibile a chi chiede), controlla tipo, stato e importo, poi registra.
 * 404 fuori ambito, 400 proforma/annullata/data futura/importo diverso dal totale, 409 se è già pagata.
 */
export async function registraPagamentoDaPortale(
  db: Interrogabile,
  ambito: Ambito,
  ref: string,
  p: { data: string; metodo: Metodo; importo?: number; da: string },
): Promise<{ documento: RigaDocumento; importo: number }> {
  if (!(METODI_PORTALE as readonly string[]).includes(p.metodo)) throw rifiuta('metodo_non_valido', 'dal portale si segnano solo bonifico, contanti o altro');
  if (!giornoValido(p.data)) throw rifiuta('data_non_valida', 'data non valida (AAAA-MM-GG)');
  const d = await bloccaDocumento(db, { ref }, ambito);
  soloFatturaViva(d);
  rifiutaStorico(d);
  if (d.data_pagamento !== null) throw new ErroreCrm(409, 'fattura già pagata: per correggere togliere prima il pagamento', { codice: 'gia_pagata', data_pagamento: d.data_pagamento });
  if (p.data > oggiRoma()) throw rifiuta('data_futura', 'la data del pagamento non può essere nel futuro');
  const importo = p.importo ?? totaleDocumento(d);
  // Niente pagamenti parziali (né storni): un pagamento copre tutto il documento. Un importo diverso dal totale si rifiuta, non si arrotonda (#4).
  if (centesimi(importo) !== centesimi(d.totale)) throw rifiuta('importo_diverso_dal_totale', `l'importo deve essere il totale del documento (${totaleDocumento(d).toFixed(2)}): i pagamenti parziali non sono gestiti`);
  const esito = await registraPagamento(db, d.id, { importo, data: p.data, metodo: p.metodo, da: p.da });
  if (!esito.aggiornato) throw new Error('registraPagamentoDaPortale: documento non aggiornato'); // impossibile col lock: meglio fallire (rollback) che mentire
  return { documento: { ...d, data_pagamento: p.data, metodo_pagamento: p.metodo }, importo };
}

/**
 * Toglie lo stato pagata (correzione di un errore): riporta a NULL data_pagamento, metodo_pagamento e pagato_registrato_da.
 * La riga in `pagamenti` resta (l'app non ha UPDATE né DELETE) e `scadenza` non si tocca. 404 fuori ambito, 409 se non è pagata.
 */
export async function annullaPagata(db: Interrogabile, ambito: Ambito, ref: string): Promise<{ documento: RigaDocumento; prima: { data: string; metodo: string | null } }> {
  const d = await bloccaDocumento(db, { ref }, ambito);
  soloFatturaViva(d);
  rifiutaStorico(d);
  if (d.data_pagamento === null) throw new ErroreCrm(409, 'fattura non pagata: non c’è un pagamento da togliere', { codice: 'non_pagata' });
  await db.query(`UPDATE documenti SET data_pagamento = NULL, metodo_pagamento = NULL, pagato_registrato_da = NULL WHERE id = $1`, [d.id]);
  return { documento: { ...d, data_pagamento: null, metodo_pagamento: null }, prima: { data: d.data_pagamento, metodo: d.metodo_pagamento } };
}

/** Imposta (o toglie, con null) la scadenza di una fattura non annullata. Solo dal portale: nessuna regola automatica. */
export async function impostaScadenza(db: Interrogabile, ambito: Ambito, ref: string, scadenza: string | null): Promise<{ documento: RigaDocumento; prima: string | null; cambiata: boolean }> {
  if (scadenza !== null && !giornoValido(scadenza)) throw rifiuta('data_non_valida', 'scadenza non valida (AAAA-MM-GG)');
  const d = await bloccaDocumento(db, { ref }, ambito);
  soloFatturaViva(d);
  const cambiata = d.scadenza !== scadenza;
  if (cambiata) await db.query(`UPDATE documenti SET scadenza = $2::date WHERE id = $1`, [d.id, scadenza]);
  return { documento: { ...d, scadenza }, prima: d.scadenza, cambiata };
}

/** Stato di pagamento di un documento come lo vede il portale (per le risposte delle rotte). */
export async function statoDocumento(db: Interrogabile, ref: string) {
  const r = await db.query(`SELECT d.ref, ${COLONNE_PAGAMENTO} FROM documenti d WHERE d.ref = $1`, [ref]);
  return r.rows[0] as { ref: string; data_pagamento: string | null; scadenza: string | null; metodo_pagamento: string | null; stato_pagamento: StatoPagamento | null };
}

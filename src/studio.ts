// Dati dello studio (Impostazioni > Fatturazione, #104, #105): intestazione dei documenti (ragione sociale, P.IVA, C.F., indirizzo, città, telefono, email,
// PEC, IBAN, testo fiscale) e logo. Sono dati dello studio e non di terzi: si salvano in chiaro nella tabella `impostazioni` (migrazione 006, nessuna migrazione
// nuova) con le chiavi `studio.dati` (jsonb con i campi) e `studio.logo` (jsonb con il data URI dell'immagine).
// Catalogo chiuso e separato dalle Variabili (src/config-store.ts): le chiavi `studio.*` non sono variabili d'ambiente, non passano da src/variabili-attive.ts
// e un salvataggio NON riavvia il servizio (#105): i dati si leggono dal DB a ogni anteprima.
// I messaggi d'errore dicono quale campo non va, mai il valore. Nel registro (audit_log) finiscono solo i nomi dei campi cambiati, mai i valori (#58).
import type pg from 'pg';
import { scriviAudit } from './audit.js';
import { normalizzaCampi } from './clienti-validazione.js';
import { ErroreCrm } from './crm-ops.js';
import { inTransazione, type Interrogabile } from './db.js';
import type { Attore } from './config-store.js';

export const CHIAVE_DATI = 'studio.dati';
export const CHIAVE_LOGO = 'studio.logo';

export const CAMPI_STUDIO = ['ragione_sociale', 'partita_iva', 'codice_fiscale', 'indirizzo', 'citta', 'telefono', 'email', 'pec', 'iban', 'testo_fiscale'] as const;
export type CampoStudio = (typeof CAMPI_STUDIO)[number];
export type DatiStudio = Partial<Record<CampoStudio, string>>;

/** Senza questi campi l'anteprima non si genera (fail closed, #4, #105): telefono, email e PEC sono facoltativi. */
export const CAMPI_STUDIO_OBBLIGATORI: readonly CampoStudio[] = ['ragione_sociale', 'partita_iva', 'codice_fiscale', 'indirizzo', 'citta', 'iban', 'testo_fiscale'];

export const ETICHETTE_STUDIO: Record<CampoStudio, string> = {
  ragione_sociale: 'Ragione sociale',
  partita_iva: 'Partita IVA',
  codice_fiscale: 'Codice fiscale',
  indirizzo: 'Indirizzo',
  citta: 'Città (luogo del documento)',
  telefono: 'Telefono',
  email: 'Email',
  pec: 'PEC',
  iban: 'IBAN',
  testo_fiscale: 'Testo fiscale',
};

export const LUNGHEZZE_STUDIO: Record<CampoStudio, number> = {
  ragione_sociale: 120,
  partita_iva: 20,
  codice_fiscale: 20,
  indirizzo: 200,
  citta: 80,
  telefono: 40,
  email: 254,
  pec: 254,
  iban: 40,
  testo_fiscale: 600,
};

/** Il data URI del logo (testo) sta nel valore jsonb della tabella: la 006 limita `pg_column_size(valore)` a 32768 byte. */
export const LOGO_MAX_CARATTERI = 30000;
/** Byte dell'immagine che stanno nel limite di sopra una volta in base64 con il prefisso `data:…;base64,`. */
export const LOGO_MAX_BYTE = 22000;
const TIPI_LOGO = ['image/png', 'image/jpeg', 'image/webp'] as const;

// Rifiutati i caratteri di controllo e i separatori di riga e paragrafo Unicode, in scrittura e in lettura.
const CONTROLLO = /[\p{Cc}\u2028\u2029]/u;
/** Come sopra, ma l'a capo è ammesso: solo per i campi di testo lungo. */
const CONTROLLO_LUNGO = /(?!\n)[\p{Cc}\u2028\u2029]/u;
/**
 * Caratteri invisibili o di direzione del testo: al salvataggio si tolgono senza errore (il modulo rimanda anche i valori già salvati). In lettura non si
 * toccano: un valore già salvato resta valido.
 */
const INVISIBILI = /\p{Cf}/gu;
/** Campi di testo lungo (nel portale una textarea, nel documento vanno a capo). */
const CAMPI_LUNGHI: readonly CampoStudio[] = ['testo_fiscale'];

export type ErroriCampi = Partial<Record<string, string>>;
/** 400 con un messaggio per ogni campo sbagliato (mai il valore). */
export class ErroreStudio extends Error {
  readonly codice = 400;
  constructor(
    readonly campi: ErroriCampi,
    messaggio = 'dati dello studio non validi',
  ) {
    super(messaggio);
    this.name = 'ErroreStudio';
  }
}

// ---------------------------------------------------------------- validazione

/** IBAN: cifra di controllo mod 97 (ISO 13616); per l'Italia anche la lunghezza (27). */
export function ibanValido(iban: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith('IT') && iban.length !== 27) return false;
  const rotato = iban.slice(4) + iban.slice(0, 4);
  let resto = 0;
  for (const ch of rotato) {
    const cifre = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const c of cifre) resto = (resto * 10 + Number(c)) % 97;
  }
  return resto === 1;
}

function riga(campo: CampoStudio, v: string): string {
  const lungo = CAMPI_LUNGHI.includes(campo);
  const t = (lungo ? v.replace(/\r\n/g, '\n') : v).trim();
  if ((lungo ? CONTROLLO_LUNGO : CONTROLLO).test(t)) throw new ErroreStudio({ [campo]: `${ETICHETTE_STUDIO[campo]}: contiene caratteri non ammessi` });
  if (t.length > LUNGHEZZE_STUDIO[campo]) throw new ErroreStudio({ [campo]: `${ETICHETTE_STUDIO[campo]}: troppo lungo (al massimo ${LUNGHEZZE_STUDIO[campo]} caratteri)` });
  return t;
}

/** Normalizza un campo non vuoto: lancia ErroreStudio con il messaggio del solo campo. */
function normalizzaCampo(campo: CampoStudio, v: string): string {
  switch (campo) {
    case 'partita_iva':
    case 'codice_fiscale':
    case 'email':
    case 'pec': {
      riga(campo, v);
      try {
        // Stesse regole dei clienti (src/clienti-validazione.ts): P.IVA con cifra di controllo, C.F. di 16 caratteri o 11 cifre, indirizzi email validi.
        const n = normalizzaCampi<string>({ [campo]: v }, { creazione: false, nonSvuotabili: [] })[campo];
        return n ?? '';
      } catch (e) {
        if (e instanceof ErroreCrm) throw new ErroreStudio({ [campo]: e.message });
        throw e;
      }
    }
    case 'iban': {
      const n = riga(campo, v).replace(/\s+/g, '').toUpperCase();
      if (!ibanValido(n)) throw new ErroreStudio({ iban: 'L’IBAN non è valido: controlla le cifre (cifra di controllo errata)' });
      return n;
    }
    case 'telefono': {
      const t = riga(campo, v);
      if (!/^\+?[0-9][0-9 .()/-]{3,38}$/.test(t)) throw new ErroreStudio({ telefono: 'Il telefono può contenere solo cifre, spazi, punti, trattini e un + iniziale' });
      return t;
    }
    default:
      return riga(campo, v);
  }
}

/**
 * Controlla i campi ricevuti: un campo vuoto si toglie, uno pieno si normalizza. Tutti gli errori insieme (uno per campo), mai i valori.
 * Una chiave fuori dal catalogo è un errore (catalogo chiuso).
 */
export function validaDatiStudio(grezzi: Record<string, unknown>): DatiStudio {
  const errori: ErroriCampi = {};
  const out: DatiStudio = {};
  for (const k of Object.keys(grezzi)) if (!(CAMPI_STUDIO as readonly string[]).includes(k)) errori[k] = 'campo non previsto';
  for (const campo of CAMPI_STUDIO) {
    const v = grezzi[campo];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') {
      errori[campo] = `${ETICHETTE_STUDIO[campo]}: deve essere un testo`;
      continue;
    }
    const pulito = v.replace(INVISIBILI, '');
    if (pulito.trim() === '') continue;
    try {
      out[campo] = normalizzaCampo(campo, pulito);
    } catch (e) {
      if (!(e instanceof ErroreStudio)) throw e;
      Object.assign(errori, e.campi);
    }
  }
  if (Object.keys(errori).length) throw new ErroreStudio(errori);
  return out;
}

/** Campi obbligatori non compilati (nomi, per il portale e per l'avviso). */
export const mancantiStudio = (d: DatiStudio): CampoStudio[] => CAMPI_STUDIO_OBBLIGATORI.filter((k) => !d[k]);

// ---------------------------------------------------------------- logo

const MAGIC: Record<(typeof TIPI_LOGO)[number], (b: Buffer) => boolean> = {
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

/**
 * Logo come data URI `data:image/(png|jpeg|webp);base64,…`: il tipo dichiarato deve coincidere con i primi byte (magic number), il base64 deve essere
 * canonico e l'immagine non supera LOGO_MAX_BYTE. SVG (e ogni altro tipo) rifiutato: un SVG può portare script. Lancia ErroreStudio({ logo }).
 */
export function validaLogo(dataUri: unknown): string {
  const errore = (m: string) => new ErroreStudio({ logo: m }, m);
  if (typeof dataUri !== 'string' || dataUri === '') throw errore('Logo mancante');
  if (dataUri.length > LOGO_MAX_CARATTERI) throw errore(`Il logo è troppo grande: al massimo ${Math.floor(LOGO_MAX_BYTE / 1000)} KB`);
  const m = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUri);
  if (!m) throw errore('Il logo deve essere un’immagine PNG, JPEG o WebP');
  const tipo = m[1] as (typeof TIPI_LOGO)[number];
  if (!TIPI_LOGO.includes(tipo)) throw errore('Il logo deve essere un’immagine PNG, JPEG o WebP (SVG non ammesso)');
  const byte = Buffer.from(m[2]!, 'base64');
  if (byte.toString('base64') !== m[2]) throw errore('Il logo non è un’immagine valida');
  if (byte.length > LOGO_MAX_BYTE) throw errore(`Il logo è troppo grande: al massimo ${Math.floor(LOGO_MAX_BYTE / 1000)} KB`);
  if (!MAGIC[tipo](byte)) throw errore('Il contenuto del file non corrisponde al tipo di immagine dichiarato');
  return dataUri;
}

/** Data URI valido oppure null (usato in lettura e dal template: un valore non valido non finisce mai in un documento). */
export function logoValidoOppure(v: unknown): string | null {
  try {
    return validaLogo(v);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- lettura e scrittura

export interface StudioLetto {
  dati: DatiStudio;
  logo: string | null;
  /** Ultima modifica dei dati (chi: il sub, mai il nome, #76). */
  aggiornato_il: Date | null;
  aggiornato_da: string | null;
  mancanti: CampoStudio[];
  completo: boolean;
}

/** Legge dal DB (ogni volta, nessuna cache). Un valore illeggibile o non valido vale "non compilato": non finisce mai in un documento. */
export async function leggiStudio(db: Interrogabile): Promise<StudioLetto> {
  const r = await db.query<{ chiave: string; valore: unknown; aggiornato_il: Date; da: string | null }>(
    `SELECT chiave, valore, aggiornato_il, substr(aggiornato_da, 3) AS da FROM impostazioni WHERE chiave = ANY($1::text[])`,
    [[CHIAVE_DATI, CHIAVE_LOGO]],
  );
  const dati = r.rows.find((x) => x.chiave === CHIAVE_DATI);
  const logo = r.rows.find((x) => x.chiave === CHIAVE_LOGO);
  let d: DatiStudio = {};
  if (dati && dati.valore !== null && typeof dati.valore === 'object' && !Array.isArray(dati.valore)) {
    // Si rivalida campo per campo: un campo non valido (scritto fuori dal portale) si scarta e basta.
    for (const campo of CAMPI_STUDIO) {
      const v = (dati.valore as Record<string, unknown>)[campo];
      if (typeof v !== 'string' || v.trim() === '') continue;
      try {
        d[campo] = normalizzaCampo(campo, v);
      } catch {
        /* campo non valido: come non compilato */
      }
    }
  }
  const mancanti = mancantiStudio(d);
  return {
    dati: d,
    logo: logo ? logoValidoOppure(logo.valore) : null,
    aggiornato_il: dati?.aggiornato_il ?? null,
    aggiornato_da: dati?.da ?? null,
    mancanti,
    completo: mancanti.length === 0,
  };
}

/**
 * Salva i dati dello studio (tutti i campi del catalogo: quelli assenti o vuoti si tolgono) e scrive il registro nella stessa transazione, con i soli nomi
 * dei campi cambiati. Restituisce i nomi dei campi cambiati (vuoto = niente da scrivere, nessuna riga di registro).
 */
export async function salvaDatiStudio(pool: pg.Pool, grezzi: Record<string, unknown>, attore: Attore): Promise<{ cambiati: CampoStudio[] }> {
  const nuovi = validaDatiStudio(grezzi);
  return inTransazione(pool, async (c) => {
    const prima = (await c.query<{ valore: unknown }>(`SELECT valore FROM impostazioni WHERE chiave = $1 FOR UPDATE`, [CHIAVE_DATI])).rows[0]?.valore;
    const vecchi = prima !== null && typeof prima === 'object' && !Array.isArray(prima) ? (prima as Record<string, unknown>) : {};
    const cambiati = CAMPI_STUDIO.filter((k) => (nuovi[k] ?? '') !== (typeof vecchi[k] === 'string' ? vecchi[k] : ''));
    if (cambiati.length === 0) return { cambiati };
    await c.query(
      `INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, aggiornato_il = now(), aggiornato_da = EXCLUDED.aggiornato_da`,
      [CHIAVE_DATI, JSON.stringify(nuovi), `u:${attore.chi}`],
    );
    await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: 'studio.modificato', oggetto: CHIAVE_DATI, rete: attore.rete, dettagli: { campi: cambiati } });
    return { cambiati };
  });
}

/** Salva il logo (già validato qui) o lo toglie (`null`: `impostazioni` non ha DELETE per l'app, si scrive il JSON null). Registro senza il contenuto. */
export async function salvaLogoStudio(pool: pg.Pool, logo: string | null, attore: Attore): Promise<void> {
  const valore = logo === null ? null : validaLogo(logo);
  await inTransazione(pool, async (c) => {
    await c.query(
      `INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, aggiornato_il = now(), aggiornato_da = EXCLUDED.aggiornato_da`,
      [CHIAVE_LOGO, JSON.stringify(valore), `u:${attore.chi}`],
    );
    await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: valore === null ? 'studio.logo_tolto' : 'studio.logo_modificato', oggetto: CHIAVE_LOGO, rete: attore.rete, dettagli: valore === null ? {} : { byte: Buffer.from(valore.slice(valore.indexOf(',') + 1), 'base64').length } });
  });
}

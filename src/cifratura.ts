// Cifratura a livello di campo (#54): AES-256-GCM e indici HMAC per la ricerca. Solo node:crypto.
// La libreria riceve le chiavi come parametro; non legge env. Nessun valore in chiaro e nessuna chiave nei messaggi d'errore.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { normalizzaEmail, normalizzaPiva } from './sql.js';

export class ErroreCifratura extends Error {
  constructor(messaggio: string) {
    super(messaggio);
    this.name = 'ErroreCifratura';
  }
}

export type TipoIndice = 'email' | 'piva' | 'cf' | 'telefono' | 'dominio';
export const TIPI_INDICE: readonly TipoIndice[] = ['email', 'piva', 'cf', 'telefono', 'dominio'];

export interface OpzioniCifratura {
  /** kid -> chiave master da 32 byte. */
  chiavi: Map<number, Buffer>;
  /** kid usato per le nuove scritture; deve essere in `chiavi`. */
  attiva: number;
}

export interface Cifratura {
  cifra(valore: string, aad: string): string;
  decifra(testo: string, aad: string): string;
  /** HMAC di ricerca con la chiave attiva; null se il valore non è normalizzabile (vuoto o non valido). */
  indice(valore: string, tipo: TipoIndice): string | null;
  /** Gli indici per tutte le chiavi presenti (ordinati per kid), per la ricerca durante la rotazione. */
  indiciTutti(valore: string, tipo: TipoIndice): string[];
  /** kid dichiarato nel testo cifrato (senza decifrare). */
  kidDi(testo: string): number;
  /** I kid presenti nel DB per cui manca la chiave (ordinati, senza doppioni). */
  verificaKid(kidsPresentiNelDB: Iterable<number>): number[];
  /**
   * Cifra un file intero (export su B2, #156, #169) con una chiave derivata da quella attiva: nessuna passphrase separata.
   * Formato: una riga JSON in chiaro (`v`, i campi di `intestazione`, `kid`, `iv`), "\n", poi testo cifrato e tag GCM.
   * La riga intera (senza "\n") è l'AAD: non si può cambiare nessun campo senza che la decifratura fallisca.
   */
  cifraFile(intestazione: IntestazioneFile, chiaro: Buffer): Buffer;
  decifraFile(file: Buffer): { intestazione: IntestazioneLetta; chiaro: Buffer };
  readonly attiva: number;
}

export type IntestazioneFile = Record<string, string | number | null>;
export type IntestazioneLetta = IntestazioneFile & { v: number; kid: number; iv: string };

const VERSIONE_FILE = 1;
const MAX_INTESTAZIONE = 4096;

/** Legge la riga in chiaro di un file cifrato, senza chiave e senza verificarne l'autenticità (quella la dà solo decifraFile). */
export function analizzaFile(file: Buffer): { intestazione: IntestazioneLetta; riga: Buffer; ct: Buffer; tag: Buffer } {
  const fine = file.indexOf(0x0a);
  if (fine <= 0 || fine > MAX_INTESTAZIONE || file.length < fine + 1 + TAG_BYTE) throw new ErroreCifratura('formato del file non valido');
  const riga = file.subarray(0, fine);
  let h: unknown;
  try {
    h = JSON.parse(riga.toString('utf8'));
  } catch {
    throw new ErroreCifratura('formato del file non valido');
  }
  const i = h as IntestazioneLetta | null;
  if (!i || typeof i !== 'object' || i.v !== VERSIONE_FILE || typeof i.kid !== 'number' || typeof i.iv !== 'string') throw new ErroreCifratura('formato del file non valido');
  return { intestazione: i, riga, ct: file.subarray(fine + 1, file.length - TAG_BYTE), tag: file.subarray(file.length - TAG_BYTE) };
}

const SALT = 'fatturazione-core';
const VERSIONE = 'c1';
const IV_BYTE = 12;
const TAG_BYTE = 16;
const MASTER_BYTE = 32;
const INDICE_BYTE = 16;
const B64URL = /^[A-Za-z0-9_-]*$/;

const KID_MAX = 2 ** 31 - 1;

function validaKid(kid: unknown): number {
  if (typeof kid !== 'number' || !Number.isSafeInteger(kid) || kid < 0 || kid > KID_MAX) throw new ErroreCifratura('kid non valido');
  return kid;
}

function derivata(master: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', master, SALT, info, 32));
}

function validaAad(aad: unknown): string {
  if (typeof aad !== 'string' || aad === '') throw new ErroreCifratura('AAD obbligatoria');
  return aad;
}

function daB64url(s: string): Buffer {
  if (!B64URL.test(s)) throw new ErroreCifratura('formato non valido');
  return Buffer.from(s, 'base64url');
}

/**
 * Forma con cui un valore entra nell'indice. null = non indicizzabile.
 * ATTENZIONE: non cambiare queste regole (né normalizzaEmail e normalizzaPiva di sql.ts, da cui dipendono)
 * senza rigenerare gli indici già salvati nel DB: indici vecchi e nuovi non coinciderebbero più.
 */
export function normalizzaPerIndice(valore: string, tipo: TipoIndice): string | null {
  if (typeof valore !== 'string') throw new ErroreCifratura('valore non valido');
  let v: string | null;
  switch (tipo) {
    case 'email':
      v = normalizzaEmail(valore);
      break;
    case 'piva':
      v = normalizzaPiva(valore);
      break;
    case 'cf':
      v = valore.replace(/\s+/g, '').toUpperCase();
      break;
    case 'telefono':
      // Solo cifre (E.164 senza +); il prefisso internazionale "00" equivale a "+".
      v = valore.replace(/\D+/g, '').replace(/^00/, '');
      break;
    case 'dominio':
      v = valore.trim().toLowerCase().replace(/\.+$/, '');
      break;
    default:
      throw new ErroreCifratura('tipo di indice non valido');
  }
  return v === null || v === '' ? null : v;
}

export function creaCifratura(opz: OpzioniCifratura): Cifratura {
  if (!(opz.chiavi instanceof Map) || opz.chiavi.size === 0) throw new ErroreCifratura('nessuna chiave');
  const cifra = new Map<number, Buffer>();
  const indice = new Map<number, Buffer>();
  const archivio = new Map<number, Buffer>();
  for (const [kid, master] of opz.chiavi) {
    validaKid(kid);
    if (!Buffer.isBuffer(master) || master.length !== MASTER_BYTE) {
      throw new ErroreCifratura(`la chiave ${kid} deve essere di ${MASTER_BYTE} byte`);
    }
    cifra.set(kid, derivata(master, 'cifra:v1'));
    indice.set(kid, derivata(master, 'indice:v1'));
    archivio.set(kid, derivata(master, 'export:v1'));
  }
  const attiva = validaKid(opz.attiva);
  if (!cifra.has(attiva)) throw new ErroreCifratura('la chiave attiva non è tra le chiavi');
  const kidOrdinati = [...cifra.keys()].sort((a, b) => a - b);

  function kidDi(testo: string): number {
    return analizza(testo).kid;
  }

  function analizza(testo: string): { kid: number; iv: Buffer; ct: Buffer; tag: Buffer } {
    if (typeof testo !== 'string') throw new ErroreCifratura('formato non valido');
    const parti = testo.split('.');
    if (parti.length !== 5 || parti[0] !== VERSIONE || !/^(0|[1-9]\d{0,9})$/.test(parti[1]!)) {
      throw new ErroreCifratura('formato non valido');
    }
    const iv = daB64url(parti[2]!);
    const ct = daB64url(parti[3]!);
    const tag = daB64url(parti[4]!);
    if (iv.length !== IV_BYTE || tag.length !== TAG_BYTE) throw new ErroreCifratura('formato non valido');
    const kid = Number(parti[1]);
    if (kid > KID_MAX) throw new ErroreCifratura('formato non valido');
    return { kid, iv, ct, tag };
  }

  function indiceCon(kid: number, valore: string, tipo: TipoIndice): string | null {
    const n = normalizzaPerIndice(valore, tipo);
    if (n === null) return null;
    // Il tipo entra nell'HMAC: lo stesso testo con tipi diversi dà indici diversi.
    return createHmac('sha256', indice.get(kid)!).update(`${tipo}:${n}`).digest().subarray(0, INDICE_BYTE).toString('base64url');
  }

  return {
    attiva,
    cifra(valore, aad) {
      if (typeof valore !== 'string') throw new ErroreCifratura('valore non valido');
      const a = validaAad(aad);
      const iv = randomBytes(IV_BYTE);
      const c = createCipheriv('aes-256-gcm', cifra.get(attiva)!, iv, { authTagLength: TAG_BYTE });
      c.setAAD(Buffer.from(a, 'utf8'));
      const ct = Buffer.concat([c.update(valore, 'utf8'), c.final()]);
      const tag = c.getAuthTag();
      return [VERSIONE, String(attiva), iv.toString('base64url'), ct.toString('base64url'), tag.toString('base64url')].join('.');
    },
    decifra(testo, aad) {
      const a = validaAad(aad);
      const { kid, iv, ct, tag } = analizza(testo);
      const chiave = cifra.get(kid);
      if (!chiave) throw new ErroreCifratura(`manca la chiave ${kid}`);
      try {
        const d = createDecipheriv('aes-256-gcm', chiave, iv, { authTagLength: TAG_BYTE });
        d.setAAD(Buffer.from(a, 'utf8'));
        d.setAuthTag(tag);
        return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
      } catch {
        // Messaggio fisso: non si espone nulla dell'errore interno.
        throw new ErroreCifratura('decifratura fallita');
      }
    },
    indice(valore, tipo) {
      return indiceCon(attiva, valore, tipo);
    },
    indiciTutti(valore, tipo) {
      const out: string[] = [];
      for (const kid of kidOrdinati) {
        const i = indiceCon(kid, valore, tipo);
        if (i !== null) out.push(i);
      }
      return out;
    },
    kidDi,
    cifraFile(intestazione, chiaro) {
      const iv = randomBytes(IV_BYTE);
      const riga = Buffer.from(JSON.stringify({ v: VERSIONE_FILE, ...intestazione, kid: attiva, iv: iv.toString('base64url') }), 'utf8');
      if (riga.length > MAX_INTESTAZIONE) throw new ErroreCifratura('intestazione troppo lunga');
      const c = createCipheriv('aes-256-gcm', archivio.get(attiva)!, iv, { authTagLength: TAG_BYTE });
      c.setAAD(riga);
      return Buffer.concat([riga, Buffer.from('\n'), c.update(chiaro), c.final(), c.getAuthTag()]);
    },
    decifraFile(file) {
      const { intestazione, riga, ct, tag } = analizzaFile(file);
      const chiave = archivio.get(intestazione.kid);
      if (!chiave) throw new ErroreCifratura(`manca la chiave ${validaKid(intestazione.kid)}`);
      try {
        const d = createDecipheriv('aes-256-gcm', chiave, daB64url(intestazione.iv), { authTagLength: TAG_BYTE });
        d.setAAD(riga);
        d.setAuthTag(tag);
        return { intestazione, chiaro: Buffer.concat([d.update(ct), d.final()]) };
      } catch {
        throw new ErroreCifratura('decifratura fallita');
      }
    },
    verificaKid(kidsPresentiNelDB) {
      const mancanti = new Set<number>();
      for (const k of kidsPresentiNelDB) if (!cifra.has(k)) mancanti.add(k);
      return [...mancanti].sort((a, b) => a - b);
    },
  };
}

/**
 * Cifratura con kid attivo cambiabile e chiavi aggiungibili a processo acceso (rotazione dal portale, #157.5, #161): chi la usa tiene un solo riferimento
 * e vede subito il kid nuovo, senza riavvio. Le chiavi non si tolgono mai finché il processo vive (una chiave tolta troppo presto lascerebbe valori illeggibili):
 * la rimozione dal file vale dal riavvio successivo.
 */
export interface CifraturaRotabile extends Cifratura {
  /** Cambia il kid per le nuove scritture; deve essere tra le chiavi note. */
  impostaAttiva(kid: number): void;
  /** Aggiunge chiavi nuove; restituisce i kid aggiunti. Un kid già noto con una chiave diversa, o una chiave già usata da un altro kid, è un errore. */
  aggiungiChiavi(nuove: Map<number, Buffer>): number[];
  /** I kid di cui il processo conosce la chiave, ordinati. */
  kidDisponibili(): number[];
}

export function creaCifraturaRotabile(opz: OpzioniCifratura): CifraturaRotabile {
  const chiavi = new Map<number, Buffer>([...opz.chiavi].map(([k, v]) => [k, Buffer.from(v)]));
  let attiva = opz.attiva;
  let corrente = creaCifratura({ chiavi, attiva });
  const ricostruisci = () => {
    corrente = creaCifratura({ chiavi, attiva });
  };
  return {
    get attiva() {
      return attiva;
    },
    cifra: (valore, aad) => corrente.cifra(valore, aad),
    decifra: (testo, aad) => corrente.decifra(testo, aad),
    indice: (valore, tipo) => corrente.indice(valore, tipo),
    indiciTutti: (valore, tipo) => corrente.indiciTutti(valore, tipo),
    kidDi: (testo) => corrente.kidDi(testo),
    verificaKid: (kids) => corrente.verificaKid(kids),
    cifraFile: (intestazione, chiaro) => corrente.cifraFile(intestazione, chiaro),
    decifraFile: (file) => corrente.decifraFile(file),
    impostaAttiva(kid) {
      validaKid(kid);
      if (!chiavi.has(kid)) throw new ErroreCifratura('la chiave attiva non è tra le chiavi');
      attiva = kid;
      ricostruisci();
    },
    aggiungiChiavi(nuove) {
      const aggiunti: number[] = [];
      const usate = new Set([...chiavi.values()].map((b) => b.toString('hex')));
      for (const [kid, master] of nuove) {
        validaKid(kid);
        if (!Buffer.isBuffer(master) || master.length !== MASTER_BYTE) throw new ErroreCifratura(`la chiave ${kid} deve essere di ${MASTER_BYTE} byte`);
        const nota = chiavi.get(kid);
        if (nota) {
          if (!nota.equals(master)) throw new ErroreCifratura(`la chiave ${kid} è cambiata: un kid non si riassegna`);
          continue;
        }
        const hex = master.toString('hex');
        if (usate.has(hex)) throw new ErroreCifratura(`la chiave ${kid} è uguale a quella di un altro kid`);
        usate.add(hex);
        aggiunti.push(kid);
      }
      for (const kid of aggiunti) chiavi.set(kid, Buffer.from(nuove.get(kid)!));
      if (aggiunti.length > 0) ricostruisci();
      return aggiunti.sort((a, b) => a - b);
    },
    kidDisponibili: () => [...chiavi.keys()].sort((a, b) => a - b),
  };
}

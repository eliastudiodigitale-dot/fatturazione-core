// Validazione e normalizzazione dei dati di clienti e referenti prima di scriverli su ClickUp (S3-C). Funzioni pure: nessun accesso a rete, file o DB.
// I messaggi d'errore dicono quale campo non va e perché, MAI il valore ricevuto (dati personali, #59): né nella risposta né nei log.
import { normalizzaEmail, normalizzaPiva } from './sql.js';
import { ErroreCrm } from './crm-ops.js';

/** Campi del cliente scrivibili dal portale, con i nomi che usa l'API. Il nome è il titolo della task; il Business è un menu (si risolve altrove). */
export const CAMPI_CLIENTE = ['nome', 'azienda', 'partita_iva', 'codice_fiscale', 'email', 'telefono', 'indirizzo', 'pec', 'sdi', 'note', 'business'] as const;
export type CampoCliente = (typeof CAMPI_CLIENTE)[number];
export const CAMPI_REFERENTE = ['nome', 'email', 'telefono', 'ruolo'] as const;
export type CampoReferente = (typeof CAMPI_REFERENTE)[number];

/** Lunghezze massime (dopo il trim); la richiesta le fa rispettare anche con lo schema JSON delle rotte. */
export const LUNGHEZZE = { nome: 200, azienda: 200, partita_iva: 20, codice_fiscale: 20, email: 254, telefono: 40, indirizzo: 300, pec: 254, sdi: 20, note: 4000, id: 64 } as const;

/** Valori normalizzati: `null` = svuota il campo (solo in modifica); un campo assente non si tocca. */
export type Normalizzati<K extends string> = Partial<Record<K, string | null>>;

const errore = (campo: string, msg: string) => new ErroreCrm(400, msg, { campo });

const CONTROLLO = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CONTROLLO_NOTE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/; // le note possono andare a capo e avere tabulazioni

const ETICHETTE: Record<string, string> = {
  nome: 'Il nome',
  azienda: 'L’azienda',
  partita_iva: 'La partita IVA',
  codice_fiscale: 'Il codice fiscale',
  email: 'L’email',
  telefono: 'Il telefono',
  indirizzo: 'L’indirizzo',
  pec: 'La PEC',
  sdi: 'Il codice SDI',
  note: 'Le note',
  ruolo: 'Il ruolo',
  business: 'L’attività',
};

/** Testo su una riga (o, per le note, su più righe): trim, niente caratteri di controllo, lunghezza massima. */
function testo(campo: string, v: string, max: number, multiriga = false): string {
  const t = (multiriga ? v.replace(/\r\n?/g, '\n') : v).trim();
  if ((multiriga ? CONTROLLO_NOTE : CONTROLLO).test(t)) throw errore(campo, `${ETICHETTE[campo] ?? 'Il campo'} contiene caratteri non ammessi`);
  if (t.length > max) throw errore(campo, `${ETICHETTE[campo] ?? 'Il campo'} è troppo lungo (al massimo ${max} caratteri)`);
  return t;
}

/** Cifra di controllo della partita IVA italiana (algoritmo di Luhn adattato). */
export function cifraPivaValida(c: string): boolean {
  if (!/^\d{11}$/.test(c)) return false;
  let somma = 0;
  for (let i = 0; i < 10; i++) {
    let d = Number(c[i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    somma += d;
  }
  return (10 - (somma % 10)) % 10 === Number(c[10]);
}

const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;

function email(campo: 'email' | 'pec', v: string): string {
  const t = testo(campo, v, LUNGHEZZE.email);
  if (!EMAIL.test(t) || t.includes('..')) throw errore(campo, `${ETICHETTE[campo]} non è un indirizzo valido`);
  return t.toLowerCase();
}

/** Telefono in forma internazionale compatta (+39…): +39 si aggiunge se manca, "00" diventa "+", spazi e separatori si tolgono. */
function telefono(v: string): string {
  const t = testo('telefono', v, LUNGHEZZE.telefono);
  let s = t.replace(/[\s.\-()/]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!/^\+?\d+$/.test(s)) throw errore('telefono', 'Il telefono può contenere solo cifre, spazi, trattini e un + iniziale');
  if (!s.startsWith('+')) s = `+39${s}`;
  if (!/^\+[1-9]\d{7,14}$/.test(s)) throw errore('telefono', 'Il telefono non è valido: serve il prefisso internazionale (+39…) e da 8 a 15 cifre');
  return s;
}

function partitaIva(v: string): string {
  const t = testo('partita_iva', v, LUNGHEZZE.partita_iva);
  const n = t.replace(/\s+/g, '').toUpperCase().replace(/^IT/, '');
  if (!cifraPivaValida(n)) throw errore('partita_iva', 'La partita IVA non è valida: servono 11 cifre con la cifra di controllo corretta');
  return n;
}

function codiceFiscale(v: string): string {
  const n = testo('codice_fiscale', v, LUNGHEZZE.codice_fiscale).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{16}$/.test(n) && !/^\d{11}$/.test(n)) throw errore('codice_fiscale', 'Il codice fiscale non è valido: servono 16 caratteri o 11 cifre');
  return n;
}

function sdi(v: string): string {
  const n = testo('sdi', v, LUNGHEZZE.sdi).replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{7}$/.test(n)) throw errore('sdi', 'Il codice SDI non è valido: servono 7 lettere o cifre');
  return n;
}

/** Id di una voce di menu (Business, Ruolo): solo caratteri da identificativo, mai un testo libero. */
function idVoce(campo: string, v: string): string {
  const t = testo(campo, v, LUNGHEZZE.id);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(t)) throw errore(campo, `${ETICHETTE[campo] ?? 'Il campo'} non è valido`);
  return t;
}

/** Normalizza un campo non vuoto. `nome` non passa da qui (non si svuota mai). */
function normalizza(campo: string, v: string): string {
  switch (campo) {
    case 'azienda':
      return testo(campo, v, LUNGHEZZE.azienda);
    case 'partita_iva':
      return partitaIva(v);
    case 'codice_fiscale':
      return codiceFiscale(v);
    case 'email':
    case 'pec':
      return email(campo, v);
    case 'telefono':
      return telefono(v);
    case 'indirizzo':
      return testo(campo, v, LUNGHEZZE.indirizzo);
    case 'sdi':
      return sdi(v);
    case 'note':
      return testo(campo, v, LUNGHEZZE.note, true);
    case 'business':
    case 'ruolo':
      return idVoce(campo, v);
    default:
      throw errore(campo, 'Campo non previsto');
  }
}

/**
 * Normalizza i campi ricevuti. In creazione i campi vuoti si scartano e il nome è obbligatorio; in modifica un campo vuoto vale "svuota" (`null`),
 * tranne il nome e l'attività, che non si possono svuotare. Si controllano solo i campi arrivati: i dati storici non conformi non bloccano la modifica di altri.
 */
export function normalizzaCampi<K extends string>(d: Partial<Record<K, string>>, o: { creazione: boolean; nonSvuotabili: K[] }): Normalizzati<K> {
  const out: Normalizzati<K> = {};
  for (const [campo, grezzo] of Object.entries(d) as [K, string | undefined][]) {
    if (grezzo === undefined) continue;
    if (campo === 'nome') {
      const t = testo('nome', grezzo, LUNGHEZZE.nome);
      if (t === '') throw errore('nome', 'Il nome è obbligatorio');
      out[campo] = t;
      continue;
    }
    const vuoto = grezzo.trim() === '';
    if (vuoto) {
      if (o.nonSvuotabili.includes(campo)) throw errore(campo, `${ETICHETTE[campo] ?? 'Il campo'} è obbligatorio`);
      if (!o.creazione) out[campo] = null;
      continue;
    }
    out[campo] = normalizza(campo, grezzo);
  }
  if (o.creazione && !out['nome' as K]) throw errore('nome', 'Il nome è obbligatorio');
  return out;
}

/** Come si confrontano due valori dello stesso campo per sapere se è cambiato: stessa normalizzazione di partita IVA, email e telefono. */
export function uguali(campo: string, a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a ?? '').trim();
  const y = (b ?? '').trim();
  if (x === y) return true;
  switch (campo) {
    case 'partita_iva':
      return normalizzaPiva(x) === normalizzaPiva(y);
    case 'email':
    case 'pec':
      return normalizzaEmail(x) === normalizzaEmail(y);
    case 'telefono':
      return x.replace(/[\s.\-()/]/g, '') === y.replace(/[\s.\-()/]/g, '');
    case 'codice_fiscale':
    case 'sdi':
      return x.toUpperCase().replace(/\s+/g, '') === y.toUpperCase().replace(/\s+/g, '');
    case 'note':
      return x.replace(/\r\n?/g, '\n') === y.replace(/\r\n?/g, '\n');
    default:
      return false;
  }
}

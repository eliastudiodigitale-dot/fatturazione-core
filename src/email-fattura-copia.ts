// Testo dell'email "Copia di cortesia fattura NN/anno" (#111.3, #121, #130): funzione PURA, senza rete né DB. Replica il nodo "Send email" del flusso n8n
// "auto_invia copia fattura" (n8n/auto_invia copia fattura (from clickup).json): saluto, "con la presente inoltro copia di cortesia della fattura n. NN/anno, in
// allegato in formato PDF", frase sul Sistema di Interscambio, chiusura, firma.
// Differenze volute: ogni valore passa da escapeHtml; la firma viene dai dati dello studio (#104), nessun valore reale è scritto qui; nessuna immagine né link
// esterni (niente da tracciare, #106). Nessun dato del cliente è salvato o registrato: la funzione restituisce testo e basta (#59, #75, #97).
import { escapeHtml } from './proforma-html.js';
import type { DatiStudio } from './studio.js';

export type CodiceErroreEmailCopia = 'numero_non_valido' | 'cliente_mancante' | 'studio_incompleto';
/** Il messaggio dice quale dato non va, mai il suo valore. */
export class ErroreEmailCopia extends Error {
  constructor(
    readonly codice: CodiceErroreEmailCopia,
    messaggio: string,
  ) {
    super(messaggio);
    this.name = 'ErroreEmailCopia';
  }
}

export interface DatiEmailCopia {
  /** Numero come si stampa: "NN/anno" (es. "5/2026"). */
  numero: string;
  /** Nome del cliente (ragione sociale) per il saluto. */
  cliente: string;
  /** Dati dello studio (Impostazioni > Fatturazione, #104): serve la ragione sociale; il resto va nella firma se presente. */
  studio: DatiStudio;
}

export interface EmailCopia {
  oggetto: string;
  html: string;
  testo: string;
}

const RE_NUMERO = /^\d{1,6}\/\d{4}$/;
/** Valore su una riga sola: a capo e caratteri di controllo diventano spazi. */
const unaRiga = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();

const FONT = 'font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111;';

/** Costruisce oggetto, HTML e testo semplice. Lancia ErroreEmailCopia se manca un dato indispensabile (fail closed: nel dubbio l'email non parte). */
export function costruisciEmailCopia(d: DatiEmailCopia): EmailCopia {
  const numero = typeof d.numero === 'string' ? d.numero.trim() : '';
  if (!RE_NUMERO.test(numero)) throw new ErroreEmailCopia('numero_non_valido', 'numero della fattura non valido (serve il formato NN/anno)');
  const cliente = unaRiga(String(d.cliente ?? ''));
  if (!cliente) throw new ErroreEmailCopia('cliente_mancante', 'nome del cliente mancante');
  const intestatario = unaRiga(d.studio?.ragione_sociale ?? '');
  if (!intestatario) throw new ErroreEmailCopia('studio_incompleto', 'dati dello studio incompleti: ragione_sociale');

  const oggetto = `Copia di cortesia fattura ${numero}`;

  // Firma: solo ciò che lo studio ha inserito, una riga per voce (come l'email della proforma).
  const s = d.studio;
  const contatti = [s.telefono, s.email].map((x) => unaRiga(x ?? '')).filter(Boolean).join(' | ');
  const luogo = [s.indirizzo, s.citta].map((x) => unaRiga(x ?? '')).filter(Boolean).join(', ');
  const piva = unaRiga(s.partita_iva ?? '');
  const righeFirma = [intestatario, contatti, luogo, piva ? `P.IVA ${piva}` : ''].filter(Boolean);
  const firmaHtml = righeFirma
    .map((r, i) => (i === 0 ? `<div style="font-size:17px;color:#231E15;line-height:1.3;">${escapeHtml(r)}</div>` : `<div style="font-size:13px;color:#6b6b6b;line-height:1.4;">${escapeHtml(r)}</div>`))
    .join('\n      ');

  const html = `<div style="${FONT}">
  <p>Buongiorno ${escapeHtml(cliente)},</p>
  <p>
    con la presente inoltro copia di cortesia della fattura
    <strong>n. ${escapeHtml(numero)}</strong>,
    in allegato in formato PDF.
  </p>
  <p>La fattura elettronica è stata trasmessa tramite Sistema di Interscambio e sarà disponibile nel cassetto fiscale.</p>
  <p>Resto a disposizione per qualsiasi chiarimento.</p>
  <p style="margin-top:18px;">
    Grazie!<br>
  </p>
</div>
<div style="font-family:Helvetica,Arial,sans-serif;max-width:640px;padding:0 4px;">
      ${firmaHtml}
</div>`;

  const testo = [
    `Buongiorno ${cliente},`,
    '',
    `con la presente inoltro copia di cortesia della fattura n. ${numero}, in allegato in formato PDF.`,
    '',
    'La fattura elettronica è stata trasmessa tramite Sistema di Interscambio e sarà disponibile nel cassetto fiscale.',
    '',
    'Resto a disposizione per qualsiasi chiarimento.',
    '',
    'Grazie!',
    '',
    ...righeFirma,
  ].join('\n');

  return { oggetto, html, testo };
}

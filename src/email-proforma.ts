// Testo dell'email della proforma (#103, #109): funzione PURA, senza rete né DB. Replica il nodo "Send email" del flusso n8n attuale: saluto, nome del
// progetto, totale, riquadro delle note (solo se ci sono), riquadro del bonifico con intestatario, IBAN e causale, firma.
// Differenze volute: ogni valore passa da escapeHtml (in n8n le note non erano escapate); intestatario, IBAN e firma vengono dai dati dello studio (#104),
// nessun valore reale è scritto qui; le note vanno SOLO nel corpo (#109), mai nel PDF; nessun link né immagine esterna (niente da tracciare, #106).
// Nessun dato del cliente viene salvato o registrato qui: la funzione restituisce testo e basta (#59, #75, #78).
import { escapeHtml, euro } from './proforma-html.js';
import type { DatiStudio } from './studio.js';

export type CodiceErroreEmailProforma = 'numero_non_valido' | 'cliente_mancante' | 'progetto_mancante' | 'totale_non_valido' | 'studio_incompleto';
/** Il messaggio dice quale dato non va, mai il suo valore. */
export class ErroreEmailProforma extends Error {
  constructor(
    readonly codice: CodiceErroreEmailProforma,
    messaggio: string,
  ) {
    super(messaggio);
    this.name = 'ErroreEmailProforma';
  }
}

export interface DatiEmailProforma {
  /** Numero come si stampa: "NN/anno" (es. "05/2026"). */
  numero: string;
  /** Nome del cliente (ragione sociale) per il saluto e la causale. */
  cliente: string;
  /** Nome del progetto. */
  progetto: string;
  /** Totale della proforma in euro. */
  totale: number;
  /** Note al cliente, facoltative (#109): vuote o solo spazi = nessun riquadro. */
  note?: string;
  /** Dati dello studio (Impostazioni > Fatturazione, #104): servono ragione sociale e IBAN; il resto va nella firma se presente. */
  studio: DatiStudio;
}

export interface EmailProforma {
  oggetto: string;
  html: string;
  testo: string;
}

const RE_NUMERO = /^\d{1,6}\/\d{4}$/;
/** Valore su una riga sola: a capo e caratteri di controllo diventano spazi. */
const unaRiga = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
const normalizzaNote = (s: string): string => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/g, '').trim();

const FONT = 'font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111;';

/** Costruisce oggetto, HTML e testo semplice. Lancia ErroreEmailProforma se manca un dato indispensabile (fail closed: nel dubbio l'email non parte). */
export function costruisciEmailProforma(d: DatiEmailProforma): EmailProforma {
  const numero = typeof d.numero === 'string' ? d.numero.trim() : '';
  if (!RE_NUMERO.test(numero)) throw new ErroreEmailProforma('numero_non_valido', 'numero della proforma non valido (serve il formato NN/anno)');
  const cliente = unaRiga(String(d.cliente ?? ''));
  if (!cliente) throw new ErroreEmailProforma('cliente_mancante', 'nome del cliente mancante');
  const progetto = unaRiga(String(d.progetto ?? ''));
  if (!progetto) throw new ErroreEmailProforma('progetto_mancante', 'nome del progetto mancante');
  if (typeof d.totale !== 'number' || !Number.isFinite(d.totale) || d.totale < 0) throw new ErroreEmailProforma('totale_non_valido', 'totale non valido');
  const intestatario = unaRiga(d.studio?.ragione_sociale ?? '');
  const iban = unaRiga(d.studio?.iban ?? '').replace(/\s+/g, '');
  const mancanti = [...(intestatario ? [] : ['ragione_sociale']), ...(iban ? [] : ['iban'])];
  if (mancanti.length > 0) throw new ErroreEmailProforma('studio_incompleto', `dati dello studio incompleti: ${mancanti.join(', ')}`);

  const totale = euro(d.totale);
  const causale = `Proforma ${numero} ${cliente}`;
  const note = normalizzaNote(d.note ?? '');
  const oggetto = `Hai una nuova fattura proforma ${numero}`;

  // Firma: solo ciò che lo studio ha inserito, una riga per voce.
  const s = d.studio;
  const contatti = [s.telefono, s.email].map((x) => unaRiga(x ?? '')).filter(Boolean).join(' | ');
  const luogo = [s.indirizzo, s.citta].map((x) => unaRiga(x ?? '')).filter(Boolean).join(', ');
  const piva = unaRiga(s.partita_iva ?? '');
  const righeFirma = [intestatario, contatti, luogo, piva ? `P.IVA ${piva}` : ''].filter(Boolean);

  const noteHtml = note
    ? `
  <div style="margin:16px 0;padding:12px 14px;border:1px solid #ffd54f;border-radius:10px;background:#fff8e1;">
    <div style="font-weight:700;margin-bottom:6px;">Note</div>
    <div>${escapeHtml(note).replace(/\n/g, '<br>')}</div>
  </div>`
    : '';

  const firmaHtml = righeFirma
    .map((r, i) => (i === 0 ? `<div style="font-size:17px;color:#231E15;line-height:1.3;">${escapeHtml(r)}</div>` : `<div style="font-size:13px;color:#6b6b6b;line-height:1.4;">${escapeHtml(r)}</div>`))
    .join('\n      ');

  const html = `<div style="${FONT}">
  <p>Buongiorno <strong>${escapeHtml(cliente)}</strong>,</p>
  <p>
    in allegato trovi la tua <strong>proforma</strong>
    (rif. progetto <strong>${escapeHtml(progetto)}</strong>).
  </p>
  <p>
    Totale: <strong>${escapeHtml(totale)}</strong>.
  </p>
${noteHtml}
  <div style="margin:16px 0;padding:12px 14px;border:1px solid #e5e5e5;border-radius:10px;background:#fafafa;">
    <div style="font-weight:700;margin-bottom:6px;">Pagamento (bonifico)</div>
    <div>Intestatario: <strong>${escapeHtml(intestatario)}</strong></div>
    <div>IBAN: <strong>${escapeHtml(iban)}</strong></div>
    <div>Causale: <strong>${escapeHtml(causale)}</strong></div>
  </div>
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
    `in allegato trovi la tua proforma (rif. progetto ${progetto}).`,
    '',
    `Totale: ${totale}.`,
    ...(note ? ['', 'Note:', note] : []),
    '',
    'Pagamento (bonifico)',
    `Intestatario: ${intestatario}`,
    `IBAN: ${iban}`,
    `Causale: ${causale}`,
    '',
    'Grazie!',
    '',
    ...righeFirma,
  ].join('\n');

  return { oggetto, html, testo };
}

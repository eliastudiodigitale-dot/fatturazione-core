// Ripulitura dei dettagli degli avvisi (#59): solo chiavi tecniche ammesse, nessuna email. Sta qui, senza dipendenze, perché la usano sia il notificatore
// (src/notifiche.ts) sia il catalogo degli avvisi (src/avvisi-catalogo.ts); notifiche.ts la ri-esporta con lo stesso nome.

/** Chiavi dei dettagli di un'anomalia che possono portare testo: identificativi e descrizioni tecniche scritte dal codice. */
export const CHIAVI_DETTAGLIO_AMMESSE = new Set([
  'ref', 'business', 'evento', 'pagamento', 'id', 'codice', 'tipo', 'numero', 'anno', 'rete',
  'fonte', 'riferimento', 'tipo_evento', 'id_oggetto', 'causa', 'invoice', 'payment_intent', 'account', 'attivita', 'errori',
  'risorsa', 'azione', 'azione_gc', 'stato', 'status', 'task', 'chiave', 'dettaglio', 'errore', 'campi', 'lista',
]);

const RE_EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;]+\.[^\s@<>()"',;]+/g;
/** Toglie gli indirizzi email da un testo. */
export const senzaEmail = (testo: string): string => testo.replace(RE_EMAIL, '[email]');

/** Lunghezza massima di un valore testuale di un'anomalia. */
const MAX_VALORE_ANOMALIA = 120;
/** Testo di un dettaglio: senza caratteri di controllo, senza email (prima del taglio, così un indirizzo non resta a metà), al massimo 120 caratteri. */
const valorePulito = (x: unknown): string => senzaEmail(String(x).replace(/[\u0000-\u001f\u007f]+/g, ' ')).trim().slice(0, MAX_VALORE_ANOMALIA);

/**
 * Dettagli dell'anomalia ripuliti: chiavi non ammesse -> "[omesso]"; i testi ammessi senza email, caratteri di controllo e oltre 120 caratteri
 * (un array, come `errori`, si pulisce elemento per elemento e si unisce con " | "). Numeri, booleani e null (conteggi) passano.
 */
export function dettagliAnonimi(dettagli: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(dettagli)) {
    if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') out[k] = v ?? null;
    else if (!CHIAVI_DETTAGLIO_AMMESSE.has(k)) out[k] = '[omesso]';
    else out[k] = Array.isArray(v) ? v.map(valorePulito).join(' | ') : valorePulito(v);
  }
  return out;
}

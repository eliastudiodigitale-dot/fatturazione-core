import type { FastifyBaseLogger } from 'fastify';
import { potaTesta } from './ratelimit.js';

/**
 * Canale delle anomalie (decisione #21): sempre nei log con tag ANOMALIA e, se configurato, su Telegram.
 * Mai PII nei dettagli (#59): `anomalia` lascia passare solo le chiavi tecniche di CHIAVI_DETTAGLIO_AMMESSE (e numeri/booleani,
 * cioè conteggi); le altre chiavi diventano "[omesso]", sia nel log sia su Telegram. I valori ammessi sono ripuliti dagli indirizzi email.
 * La stessa anomalia non si ripete prima di `finestraMs`.
 */
export interface Notificatore {
  anomalia(codice: string, dettagli: Record<string, string | number | boolean | null>): void;
  /** Avviso sugli accessi al portale (#54.5). Facoltativo: un notificatore di prova può ometterlo. */
  accesso?(evento: EventoAccesso): void;
}

export type MotivoAccesso = 'mfa_mancante' | 'ruolo_mancante' | 'tentativi_ripetuti' | 'login_owner';
export interface EventoAccesso {
  motivo: MotivoAccesso;
  /** Identificativo Keycloak (solo per la deduplica, mai nel messaggio). */
  sub?: string;
  /** Nome visualizzato. */
  nome?: string;
  ruolo?: string;
  /** IP del client: nel messaggio Telegram e nel log di questo avviso compare solo la rete (/24 per IPv4, /48 per IPv6). L'IP intero non viene più registrato da nessuna parte (#58 D12, #59). */
  ip?: string;
}

/** Rete dell'IP per gli avvisi: a.b.c.0/24 (IPv4) o i primi 48 bit (IPv6). Mai l'indirizzo intero. */
export function reteDi(ip: string | undefined): string {
  if (!ip) return 'sconosciuta';
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/i.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (!/^[0-9a-f:]+$/i.test(ip) || !ip.includes(':')) return 'sconosciuta';
  const [testa = '', coda = ''] = ip.split('::') as [string?, string?];
  const a = testa ? testa.split(':') : [];
  const b = ip.includes('::') && coda ? coda.split(':') : [];
  const gruppi = ip.includes('::') ? [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return gruppi.length === 8 ? `${gruppi.slice(0, 3).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/48` : 'sconosciuta';
}

/** Chiavi dei dettagli di un'anomalia che possono portare testo: identificativi e descrizioni tecniche scritte dal codice. */
export const CHIAVI_DETTAGLIO_AMMESSE = new Set([
  'ref', 'business', 'evento', 'pagamento', 'id', 'codice', 'tipo', 'numero', 'anno', 'rete',
  'fonte', 'riferimento', 'tipo_evento', 'id_oggetto', 'causa', 'invoice', 'payment_intent', 'account', 'attivita', 'errori',
  'risorsa', 'azione', 'azione_gc', 'stato', 'status', 'task', 'chiave', 'dettaglio', 'errore',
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

/** Tetto di utenti/reti ricordati per la deduplica degli avvisi sugli accessi. */
const MAX_VOCI_ACCESSI = 2000;

const ETICHETTA_ACCESSO: Record<MotivoAccesso, string> = {
  mfa_mancante: 'accesso rifiutato, MFA mancante',
  ruolo_mancante: 'accesso rifiutato, ruolo o attività mancante',
  tentativi_ripetuti: 'troppi accessi rifiutati, IP bloccato per 15 minuti',
  login_owner: 'accesso come owner',
};
const pulito = (x: string | undefined, max: number) => (x ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

export function creaNotificatore(
  log: FastifyBaseLogger,
  o: { telegram?: { token: string; chatId: string }; fetchFn?: typeof fetch; finestraMs?: number; finestraAccessiMs?: number } = {},
): Notificatore {
  const finestra = o.finestraMs ?? 6 * 3600_000;
  const f = o.fetchFn ?? fetch;
  const finestraAccessi = o.finestraAccessiMs ?? 3600_000;
  const ultime = new Map<string, number>();
  const ultimeAccessi = new Map<string, number>();
  const invia = (text: string) => {
    if (!o.telegram) return;
    // L'URL contiene il token: non va mai nei log, nemmeno negli errori.
    f(`https://api.telegram.org/bot${o.telegram.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: o.telegram.chatId, text: text.slice(0, 3500), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    })
      .then((r) => {
        if (!r.ok) log.error({ status: r.status }, 'invio Telegram rifiutato');
      })
      .catch(() => log.error('Telegram non raggiungibile'));
  };
  return {
    anomalia(codice, dettagliGrezzi) {
      const dettagli = dettagliAnonimi(dettagliGrezzi);
      const k = `${codice}|${JSON.stringify(dettagli)}`;
      const t = Date.now();
      const prima = ultime.get(k);
      if (prima !== undefined && t - prima < finestra) return;
      ultime.set(k, t);
      log.warn({ anomalia: codice, ...dettagli }, `ANOMALIA ${codice}`);
      const righe = Object.entries(dettagli)
        .filter(([, v]) => v !== null && v !== '')
        .map(([kk, v]) => `${kk}: ${v}`);
      invia([`⚠️ fatturazione-core: ${codice}`, ...righe].join('\n'));
    },
    accesso(e) {
      const rete = reteDi(e.ip);
      // Stesso utente e stesso motivo: un solo avviso all'ora. Senza utente (tentativi ripetuti) vale la rete.
      const k = `${e.sub ?? rete}|${e.motivo}`;
      const t = Date.now();
      const prima = ultimeAccessi.get(k);
      if (prima !== undefined && t - prima < finestraAccessi) return;
      // Voce in coda (ordine = ultimo avviso); si potano scadute e oltre il tetto di 2000, senza scansioni complete.
      ultimeAccessi.delete(k);
      potaTesta(ultimeAccessi, (v) => t - v >= finestraAccessi, MAX_VOCI_ACCESSI);
      ultimeAccessi.set(k, t);
      // Nessun dato personale (#21): solo nome visualizzato, ruolo, rete e motivo.
      const nome = pulito(e.nome, 60);
      const ruolo = pulito(e.ruolo, 60);
      log.warn({ accesso: e.motivo, ruolo: ruolo || null, rete }, `ACCESSO ${e.motivo}`);
      invia(
        [`🔐 fatturazione-core: ${ETICHETTA_ACCESSO[e.motivo]}`, nome && `nome: ${nome}`, ruolo && `ruolo: ${ruolo}`, `rete: ${rete}`, `motivo: ${e.motivo}`].filter(Boolean).join('\n'),
      );
    },
  };
}

/** Compatibilità: solo log. */
export const notificatoreLog = (log: FastifyBaseLogger, finestraMs?: number) => creaNotificatore(log, { finestraMs });

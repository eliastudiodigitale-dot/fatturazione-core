// Invio di email transazionali con l'API HTTP di Brevo (piano gratuito, #106): POST https://api.brevo.com/v3/smtp/email, intestazione `api-key`.
// Niente SMTP, niente dipendenze: fetch nativo (iniettabile per i test) con tempo massimo. Mai reindirizzamenti seguiti (la chiave non va mandata altrove).
//
// Privacy (#59, #75, #78, #106): indirizzi, oggetto, corpo e allegati passano solo in memoria verso Brevo. Qui non si registra NIENTE di tutto questo:
// il log (se passato) riceve solo un evento, il codice dell'esito e dei numeri (destinatari, allegati). Gli errori portano un codice e un messaggio generico
// scelti qui dentro, mai il testo della risposta di Brevo (che può citare un indirizzo) né la chiave.
//
// Tracciamento (#106): l'API di invio di Brevo non ha un parametro per spegnere il tracciamento di aperture e clic del singolo messaggio [DA VERIFICARE nel
// pannello Brevo, impostazioni delle email transazionali]. Non si inventano intestazioni (sarebbero spedite al destinatario come intestazioni vere) e il
// messaggio parte senza `tags`, `params` né altri metadati. I testi dei documenti non contengono link da tracciare (src/email-proforma.ts).
import { randomUUID } from 'node:crypto';

export const URL_BREVO_INVIO = 'https://api.brevo.com/v3/smtp/email';
/** Prova della chiave in sola lettura (#100): GET, nessun messaggio spedito. */
export const URL_BREVO_ACCOUNT = 'https://api.brevo.com/v3/account';
export const TIMEOUT_EMAIL_MS = 15000;

export interface IndirizzoEmail {
  email: string;
  nome?: string;
}
export interface AllegatoEmail {
  nome: string;
  /** Contenuto già in base64 (standard, senza prefisso data:). */
  base64: string;
}
export interface MessaggioEmail {
  mittente: IndirizzoEmail;
  /** Uno o più destinatari. */
  a: IndirizzoEmail[];
  /** Copia nascosta (facoltativa). */
  bcc?: IndirizzoEmail[];
  oggetto: string;
  html: string;
  /** Alternativa in solo testo (facoltativa ma consigliata). */
  testo?: string;
  allegati?: AllegatoEmail[];
}

export interface EsitoInvio {
  /** Identificativo del messaggio assegnato da Brevo (nessun dato personale), se presente nella risposta. */
  idMessaggio?: string;
}

export type CodiceErroreEmail =
  | 'dati_non_validi'
  | 'chiave_errata'
  | 'rifiutata'
  | 'troppe_richieste'
  | 'servizio_non_disponibile'
  | 'risposta_inattesa'
  | 'tempo_scaduto'
  | 'non_raggiungibile';

const MESSAGGI: Record<CodiceErroreEmail, string> = {
  dati_non_validi: 'messaggio email non valido',
  chiave_errata: 'chiave di Brevo rifiutata',
  rifiutata: 'Brevo ha rifiutato il messaggio',
  troppe_richieste: 'troppe richieste a Brevo o limite di invii raggiunto: riprova più tardi',
  servizio_non_disponibile: 'Brevo non è disponibile',
  risposta_inattesa: 'risposta inattesa da Brevo',
  tempo_scaduto: 'Brevo non ha risposto in tempo',
  non_raggiungibile: 'Brevo non è raggiungibile',
};

/** Errore di invio: solo un codice, lo stato HTTP (se c'è) e un messaggio generico. `riprovabile` = ha senso riprovare più tardi con lo stesso messaggio. */
export class ErroreEmail extends Error {
  readonly riprovabile: boolean;
  constructor(
    readonly codice: CodiceErroreEmail,
    readonly status?: number,
  ) {
    super(MESSAGGI[codice]);
    this.name = 'ErroreEmail';
    this.riprovabile = codice === 'troppe_richieste' || codice === 'servizio_non_disponibile' || codice === 'tempo_scaduto' || codice === 'non_raggiungibile';
  }
}

/** Mappa lo stato HTTP in un codice, senza guardare il corpo. */
export function codiceDaStato(status: number): CodiceErroreEmail {
  if (status === 401 || status === 403) return 'chiave_errata';
  if (status === 400 || status === 402 || status === 404 || status === 422) return 'rifiutata';
  if (status === 429) return 'troppe_richieste';
  if (status >= 500) return 'servizio_non_disponibile';
  return 'risposta_inattesa';
}

export interface LogEmail {
  info(o: object, msg?: string): void;
  warn(o: object, msg?: string): void;
}

export interface OpzioniEmail {
  apiKey: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Solo eventi e numeri: mai indirizzi, oggetto, corpo, allegati né la chiave. */
  log?: LogEmail;
}

const RE_EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const RE_CONTROLLO = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const RE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_DESTINATARI = 10;
const MAX_ALLEGATI = 10;

const indirizzoOk = (i: IndirizzoEmail | undefined): boolean => Boolean(i) && typeof i!.email === 'string' && i!.email.length <= 254 && RE_EMAIL.test(i!.email) && (i!.nome === undefined || (typeof i!.nome === 'string' && i!.nome.length <= 200 && !RE_CONTROLLO.test(i!.nome)));

/** Controlla il messaggio prima di spedirlo (fail closed: nel dubbio non parte). Lancia ErroreEmail('dati_non_validi') senza citare i valori. */
export function validaMessaggio(m: MessaggioEmail): void {
  const ko = (): never => {
    throw new ErroreEmail('dati_non_validi');
  };
  if (!indirizzoOk(m?.mittente)) ko();
  if (!Array.isArray(m.a) || m.a.length === 0 || m.a.length > MAX_DESTINATARI || !m.a.every(indirizzoOk)) ko();
  if (m.bcc !== undefined && (!Array.isArray(m.bcc) || m.bcc.length > MAX_DESTINATARI || !m.bcc.every(indirizzoOk))) ko();
  // l'oggetto è un'intestazione: niente a capo (iniezione di intestazioni) né caratteri di controllo
  if (typeof m.oggetto !== 'string' || m.oggetto.trim() === '' || m.oggetto.length > 300 || RE_CONTROLLO.test(m.oggetto)) ko();
  if (typeof m.html !== 'string' || m.html.trim() === '') ko();
  if (m.testo !== undefined && typeof m.testo !== 'string') ko();
  const allegati = m.allegati ?? [];
  if (!Array.isArray(allegati) || allegati.length > MAX_ALLEGATI) ko();
  for (const a of allegati) {
    if (typeof a?.nome !== 'string' || a.nome.trim() === '' || a.nome.length > 200 || RE_CONTROLLO.test(a.nome) || /[\\/]/.test(a.nome)) ko();
    if (typeof a.base64 !== 'string' || a.base64.length === 0 || a.base64.length % 4 !== 0 || !RE_BASE64.test(a.base64)) ko();
  }
}

const aBrevo = (i: IndirizzoEmail) => (i.nome ? { email: i.email, name: i.nome } : { email: i.email });

/** Corpo della richiesta all'API di Brevo (esportato per i test). */
export function corpoBrevo(m: MessaggioEmail): Record<string, unknown> {
  return {
    sender: aBrevo(m.mittente),
    to: m.a.map(aBrevo),
    ...(m.bcc && m.bcc.length > 0 ? { bcc: m.bcc.map(aBrevo) } : {}),
    subject: m.oggetto,
    htmlContent: m.html,
    ...(m.testo !== undefined && m.testo !== '' ? { textContent: m.testo } : {}),
    ...(m.allegati && m.allegati.length > 0 ? { attachment: m.allegati.map((a) => ({ name: a.nome, content: a.base64 })) } : {}),
  };
}

/** Invia un messaggio. Lancia ErroreEmail (mai il testo della risposta di Brevo, mai la chiave). */
export async function inviaEmail(m: MessaggioEmail, o: OpzioniEmail): Promise<EsitoInvio> {
  validaMessaggio(m);
  if (typeof o.apiKey !== 'string' || o.apiKey.trim() === '' || RE_CONTROLLO.test(o.apiKey)) throw new ErroreEmail('chiave_errata');
  const f = o.fetchFn ?? fetch;
  const numeri = { destinatari: m.a.length, bcc: m.bcc?.length ?? 0, allegati: m.allegati?.length ?? 0 };
  let r: Response;
  try {
    r = await f(URL_BREVO_INVIO, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'api-key': o.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(corpoBrevo(m)),
      signal: AbortSignal.timeout(o.timeoutMs ?? TIMEOUT_EMAIL_MS),
    });
  } catch (e) {
    const nome = (e as { name?: string } | null)?.name;
    const codice: CodiceErroreEmail = nome === 'TimeoutError' || nome === 'AbortError' ? 'tempo_scaduto' : 'non_raggiungibile';
    o.log?.warn({ evento: 'email_non_inviata', codice, ...numeri }, 'email non inviata');
    throw new ErroreEmail(codice);
  }
  if (r.status >= 200 && r.status < 300) {
    let idMessaggio: string | undefined;
    try {
      const j = (await r.json()) as { messageId?: unknown };
      if (typeof j?.messageId === 'string' && j.messageId.length <= 200) idMessaggio = j.messageId;
    } catch {
      // risposta senza corpo o non JSON: l'invio è riuscito lo stesso
    }
    o.log?.info({ evento: 'email_inviata', ...numeri }, 'email inviata');
    return idMessaggio ? { idMessaggio } : {};
  }
  // il corpo dell'errore può citare indirizzi: si scarta senza leggerlo
  await r.body?.cancel().catch(() => undefined);
  const codice = codiceDaStato(r.status);
  o.log?.warn({ evento: 'email_non_inviata', codice, status: r.status, ...numeri }, 'email non inviata');
  throw new ErroreEmail(codice, r.status);
}

/** Chi invia le email: il servizio vero (Brevo) o il trasporto finto dei test. */
export interface ClienteEmail {
  inviaEmail(m: MessaggioEmail): Promise<EsitoInvio>;
}

export function creaClienteEmail(o: OpzioniEmail): ClienteEmail {
  return { inviaEmail: (m) => inviaEmail(m, o) };
}

// ---------------------------------------------------------------- trasporto finto (test)

export interface ClienteEmailFinto extends ClienteEmail {
  /** Messaggi "inviati", in ordine (copie profonde). */
  inviate: MessaggioEmail[];
  /** Se impostato, il prossimo invio fallisce con questo codice (poi torna a funzionare, a meno di `sempre`). */
  fallisci(codice: CodiceErroreEmail, opzioni?: { sempre?: boolean }): void;
}

/** Trasporto finto per i test: non apre nessuna connessione, tiene i messaggi in memoria. Stesse regole di validazione del vero. */
export function creaClienteEmailFinto(): ClienteEmailFinto {
  const inviate: MessaggioEmail[] = [];
  let guasto: { codice: CodiceErroreEmail; sempre: boolean } | undefined;
  return {
    inviate,
    fallisci(codice, opzioni) {
      guasto = { codice, sempre: opzioni?.sempre ?? false };
    },
    inviaEmail(m) {
      try {
        validaMessaggio(m);
      } catch (e) {
        return Promise.reject(e);
      }
      if (guasto) {
        const { codice, sempre } = guasto;
        if (!sempre) guasto = undefined;
        return Promise.reject(new ErroreEmail(codice));
      }
      inviate.push(structuredClone(m));
      return Promise.resolve({ idMessaggio: `finto-${randomUUID()}` });
    },
  };
}

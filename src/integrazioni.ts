// Verifica delle integrazioni (#100): per ognuna una prova in SOLA LETTURA e senza effetti, con tempo massimo breve, e un esito verde/rosso.
// Nessun reindirizzamento seguito (3xx = non riuscita). Stripe: un endpoint che il servizio usa davvero (fatture), così una chiave ristretta senza altri permessi non dà un falso rosso. Mai valori né corpi di risposta: solo l'esito e un motivo generico scelto qui dentro. Telegram: solo getMe, mai sendMessage. Brevo: GET /v3/account (nessun messaggio spedito).
// ClickUp: una sola richiesta, nella corsia interattiva, con i metodi che esistono già.
import Stripe from 'stripe';
import { ErroreB2, creaB2 } from './b2.js';
import type { ClickUpApi } from './clickup.js';
import { ErroreClickUp, ErroreCodaClickUpPiena } from './clickup.js';
import type { Config } from './config.js';
import { URL_BREVO_ACCOUNT } from './email-brevo.js';
import { ErroreKeycloak, creaKeycloakEventi } from './keycloak-eventi.js';
import { origineDi, type OrigineVariabile, type StatoVariabili } from './variabili-attive.js';

export type IdIntegrazione = 'clickup' | 'stripe' | 'gocardless' | 'telegram' | 'brevo' | 'b2' | 'keycloak_eventi';
export type EsitoProva = 'ok' | 'errore' | 'non_configurata' | 'non_verificabile';
/** Da dove vengono i valori in uso: tutti dal portale, tutti dall'ambiente, misti, oppure nessuno. */
export type OrigineIntegrazione = OrigineVariabile | 'mista';

export interface EsitoIntegrazione {
  id: IdIntegrazione;
  nome: string;
  esito: EsitoProva;
  /** Motivo generico (mai un valore né il testo di una risposta). */
  motivo?: string;
  origine: OrigineIntegrazione;
}

export interface RisultatoVerifica {
  controllato_il: string;
  integrazioni: EsitoIntegrazione[];
}

export type VerificaIntegrazioni = () => Promise<RisultatoVerifica>;

export interface DepsVerifica {
  cfg: Config;
  stato: StatoVariabili;
  /** ClickUp (la corsia background: la prova passa da `interattivo()`). Assente = ClickUp non configurato. */
  clickup?: ClickUpApi;
  fetchFn?: typeof fetch;
  /** Tempo massimo di una prova (default 6 s). */
  timeoutMs?: number;
}

/** Chiavi che decidono se un'integrazione è "configurata" e da dove vengono (nomi, mai valori). */
const CHIAVI: Record<IdIntegrazione, string[]> = {
  clickup: ['CLICKUP_TOKEN', 'CLICKUP_LIST_ID_FATTURA', 'CLICKUP_LIST_ID_PROFORMA', 'CLICKUP_CAMPO_CHIAVE_ID'],
  stripe: ['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET'],
  gocardless: ['GC_API_TOKEN', 'GC_WEBHOOK_SECRET', 'GC_TRIGGER_ACTION'],
  telegram: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'],
  brevo: ['BREVO_API_KEY', 'EMAIL_MITTENTE', 'EMAIL_BCC_AMMINISTRAZIONE'],
  b2: ['B2_EXPORT_KEY_ID', 'B2_EXPORT_APP_KEY', 'B2_EXPORT_BUCKET'],
  keycloak_eventi: ['KEYCLOAK_EVENTI_URL', 'KEYCLOAK_EVENTI_CLIENT_ID', 'KEYCLOAK_EVENTI_SECRET'],
};
const NOMI: Record<IdIntegrazione, string> = { clickup: 'ClickUp', stripe: 'Stripe', gocardless: 'GoCardless', telegram: 'Telegram', brevo: 'Email (Brevo)', b2: 'Archivio B2', keycloak_eventi: 'Eventi Keycloak' };

/** Origine complessiva di un'integrazione, dalle sue chiavi in uso. */
export function origineIntegrazione(stato: StatoVariabili, id: IdIntegrazione): OrigineIntegrazione {
  const o = new Set(CHIAVI[id].map((k) => origineDi(stato, k)).filter((x) => x !== 'nessuna'));
  if (o.size === 0) return 'nessuna';
  return o.size === 1 ? [...o][0]! : 'mista';
}

const motivoHttp = (status: number): string => {
  if (status === 401 || status === 403) return 'credenziali rifiutate';
  if (status === 404) return 'indirizzo non trovato';
  if (status === 429) return 'troppe richieste: riprova tra poco';
  if (status >= 500) return 'servizio esterno non disponibile';
  return 'risposta inattesa';
};
const motivoRete = (e: unknown): string => {
  const nome = (e as { name?: string } | null)?.name;
  return nome === 'TimeoutError' || nome === 'AbortError' ? 'tempo scaduto' : 'non raggiungibile';
};

/** Una GET senza corpo né effetti: conta solo lo stato HTTP, il corpo non si legge e si scarta. */
async function prova(fetchFn: typeof fetch, url: string, headers: Record<string, string>, timeoutMs: number): Promise<Pick<EsitoIntegrazione, 'esito' | 'motivo'>> {
  try {
    const r = await fetchFn(url, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeoutMs) });
    await r.body?.cancel().catch(() => undefined);
    // Un reindirizzamento non si segue (il token non va mandato altrove) e conta come prova non riuscita.
    return r.status >= 200 && r.status < 300 ? { esito: 'ok' } : { esito: 'errore', motivo: motivoHttp(r.status) };
  } catch (e) {
    return { esito: 'errore', motivo: motivoRete(e) };
  }
}

/** Motivi generici dei codici di B2 e Keycloak dell'export (mai valori né corpi). */
const MOTIVI_ARCHIVIO: Record<string, string> = {
  b2_credenziali: 'credenziali rifiutate',
  b2_capability: 'alla chiave manca un permesso',
  b2_chiave_troppo_ampia: 'la chiave può cancellare file (deleteFiles o bypassGovernance): creane una senza',
  b2_chiave_non_limitata: 'la chiave non è limitata a un solo bucket',
  b2_bucket_errato: 'il bucket della chiave non è quello indicato',
  b2_object_lock: 'il bucket deve avere Object Lock in modalità compliance di 12 mesi esatti (365 o 366 giorni, oppure 1 anno): né di meno né di più',
  b2_retention_non_leggibile: 'la retention del bucket non è leggibile (servono listBuckets e readBucketRetentions)',
  b2_limite_spesa: 'limite di spesa o di uso di B2 raggiunto',
  b2_non_disponibile: 'servizio esterno non disponibile',
  keycloak_credenziali: 'credenziali rifiutate',
  keycloak_admin_rifiutato: 'token rifiutato dall’API di amministrazione: controlla lo scope kc-admin-api e il ruolo view-events',
  keycloak_realm: 'realm non trovato',
  keycloak_non_disponibile: 'non raggiungibile',
};

async function provaArchivio(f: () => Promise<void>): Promise<Pick<EsitoIntegrazione, 'esito' | 'motivo'>> {
  try {
    await f();
    return { esito: 'ok' };
  } catch (e) {
    const codice = e instanceof ErroreB2 || e instanceof ErroreKeycloak ? e.codice : '';
    return { esito: 'errore', motivo: MOTIVI_ARCHIVIO[codice] ?? 'risposta inattesa' };
  }
}

async function provaClickUp(api: ClickUpApi, listId: string, timeoutMs: number): Promise<Pick<EsitoIntegrazione, 'esito' | 'motivo'>> {
  let timer: NodeJS.Timeout | undefined;
  const scaduto = new Promise<'scaduto'>((ok) => {
    timer = setTimeout(() => ok('scaduto'), timeoutMs);
  });
  try {
    // Una sola richiesta, nella corsia interattiva (passa davanti ai lavori in background): l'elenco dei campi della lista dei documenti.
    const r = await Promise.race([api.interattivo().campiLista(listId).then(() => 'ok' as const), scaduto]);
    return r === 'ok' ? { esito: 'ok' } : { esito: 'errore', motivo: 'tempo scaduto' };
  } catch (e) {
    if (e instanceof ErroreClickUp) {
      if (e instanceof ErroreCodaClickUpPiena) return { esito: 'errore', motivo: 'coda delle richieste piena: riprova tra poco' };
      return { esito: 'errore', motivo: e.status === 0 ? 'non raggiungibile' : motivoHttp(e.status) };
    }
    return { esito: 'errore', motivo: 'non raggiungibile' };
  } finally {
    clearTimeout(timer);
  }
}

/** La verifica: tutte le prove in parallelo, ognuna con il suo tempo massimo. Le chiamate contemporanee condividono la stessa esecuzione. */
export function creaVerificaIntegrazioni(d: DepsVerifica): VerificaIntegrazioni {
  const f = d.fetchFn ?? fetch;
  const timeoutMs = d.timeoutMs ?? 6000;
  let inCorso: Promise<RisultatoVerifica> | undefined;

  async function esegui(): Promise<RisultatoVerifica> {
    const { cfg, stato } = d;
    const voce = (id: IdIntegrazione, r: Pick<EsitoIntegrazione, 'esito' | 'motivo'>): EsitoIntegrazione => ({ id, nome: NOMI[id], ...r, origine: origineIntegrazione(stato, id) });
    const nonConf = (id: IdIntegrazione) => voce(id, { esito: 'non_configurata' });

    const clickup = async () => {
      if (!cfg.clickup) return nonConf('clickup');
      if (!d.clickup) return voce('clickup', { esito: 'non_verificabile', motivo: 'client non disponibile' });
      return voce('clickup', await provaClickUp(d.clickup, cfg.clickup.listId.fattura, timeoutMs + 2000));
    };
    const stripe = async () => {
      if (!cfg.stripe) return nonConf('stripe');
      // La versione dell'API va indicata: la si prende dall'SDK, come le chiamate del servizio.
      const headers: Record<string, string> = { Authorization: `Bearer ${cfg.stripe.apiKey}`, 'Stripe-Version': Stripe.API_VERSION };
      // La chiave di organizzazione chiede l'account su cui leggere (Stripe-Context, #37): si usa il primo della mappa.
      if (cfg.stripe.chiaveOrganizzazione) {
        const account = Object.keys(cfg.stripe.businessPerAccount)[0];
        if (!account) return voce('stripe', { esito: 'non_verificabile', motivo: 'chiave di organizzazione senza account in mappa' });
        headers['Stripe-Context'] = account;
      }
      return voce('stripe', await prova(f, 'https://api.stripe.com/v1/invoices?limit=1', headers, timeoutMs));
    };
    const gocardless = async () => {
      if (!cfg.gocardless) return nonConf('gocardless');
      const base = cfg.gocardless.apiUrl.replace(/\/+$/, '');
      return voce('gocardless', await prova(f, `${base}/creditors?limit=1`, { Authorization: `Bearer ${cfg.gocardless.apiToken}`, 'GoCardless-Version': '2015-07-06' }, timeoutMs));
    };
    const telegram = async () => {
      if (!cfg.telegram) return nonConf('telegram');
      // Solo getMe: non manda nessun messaggio. L'indirizzo contiene il token e non va mai nei log né nei risultati.
      return voce('telegram', await prova(f, `https://api.telegram.org/bot${cfg.telegram.token}/getMe`, {}, timeoutMs));
    };
    const brevo = async () => {
      if (!cfg.email) return nonConf('brevo');
      // GET /v3/account: legge solo i dati dell'account, non spedisce nulla. La chiave sta nell'intestazione, mai nell'indirizzo.
      return voce('brevo', await prova(f, URL_BREVO_ACCOUNT, { 'api-key': cfg.email.apiKey }, timeoutMs));
    };
    const archivioB2 = async () => {
      const c = cfg.exportRegistro;
      if (!c) return nonConf('b2');
      // Solo GET: autorizzazione, chiave e retention del bucket.
      return voce('b2', await provaArchivio(() => creaB2({ ...c.b2, fetchFn: f, timeoutMs }).controlla()));
    };
    const eventiKeycloak = async () => {
      const c = cfg.exportRegistro;
      const kc = c?.keycloak;
      if (!kc) return nonConf('keycloak_eventi');
      // Il token (client credentials) e un evento per elenco: nulla viene scritto, nulla viene tenuto.
      return voce('keycloak_eventi', await provaArchivio(() => creaKeycloakEventi(kc, { fetchFn: f, timeoutMs }).prova()));
    };
    const integrazioni = await Promise.all([clickup(), stripe(), gocardless(), telegram(), brevo(), archivioB2(), eventiKeycloak()]);
    return { controllato_il: new Date().toISOString(), integrazioni };
  }

  return () => {
    inCorso ??= esegui().finally(() => (inCorso = undefined));
    return inCorso;
  };
}

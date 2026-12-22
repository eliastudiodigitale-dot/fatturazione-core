// Lettura degli eventi di Keycloak (accessi e azioni di amministrazione) per l'export su B2 (#156), con un client di sola lettura (view-events)
// sull'indirizzo interno (#58 D10, #174). Dalla 26.8.2 l'Admin API vuole nel token anche l'audience dello scope client `kc-admin-api`
// (tra i client scope predefiniti del client), altrimenti risponde 401 anche con il ruolo giusto.
// Minimizzazione (#76): da un evento escono solo i campi della lista bianca qui sotto. Mai username, email, redirect_uri, altri dettagli liberi né
// `representation`; la sessione solo come hash, l'IP solo come rete (/24 o /48).
// Nessun segreto, token, corpo di risposta o indirizzo nei messaggi d'errore: ogni errore è solo un codice.
import { createHash } from 'node:crypto';
import { riduciRete } from './audit.js';
import type { ExportRegistroConfig } from './config.js';

export type FlussoEventi = 'accessi' | 'accessi_admin';

export type CodiceKeycloak =
  | 'keycloak_credenziali'
  | 'keycloak_admin_rifiutato'
  | 'keycloak_realm'
  | 'keycloak_non_disponibile'
  | 'keycloak_risposta'
  | 'keycloak_troppi_eventi';

export class ErroreKeycloak extends Error {
  constructor(readonly codice: CodiceKeycloak) {
    super(codice);
    this.name = 'ErroreKeycloak';
  }
}

export interface EventoMinimo {
  /** Ora dell'evento, millisecondi. */
  t: number;
  /** Impronta SHA-256 dell'evento com'è arrivato: solo per non esportarlo due volte. */
  fp: string;
  riga: Record<string, string | null>;
}

/**
 * Riassunto di un gruppo di eventi già esportati con ora in [a, b]: quanti erano e l'impronta del loro insieme. Se rileggendo l'intervallo il
 * gruppo è diverso (un evento in ritardo, o uno scaduto) si riesporta tutto il gruppo: al più doppioni, mai un evento perso.
 */
export interface Gruppo {
  a: number;
  b: number;
  n: number;
  digest: string;
}
export const digestGruppo = (impronte: string[]): string => createHash('sha256').update([...impronte].sort().join('')).digest('hex').slice(0, 24);

export interface LetturaEventi {
  /** Eventi non ancora esportati, dal più vecchio; al massimo circa `max`, sempre con tutti quelli dello stesso millisecondo. */
  nuovi: EventoMinimo[];
  /** Eventi già esportati (tra `noti`) rivisti in questa lettura, con la loro ora. */
  visti: { t: number; fp: string }[];
  /** true = ne restano altri da esportare. */
  altri: boolean;
  /**
   * Quanti dei `nuovi` sono davvero nuovi e più vecchi di `primaDi`. Di un gruppo riesportato non si sa quali eventi fossero già copiati:
   * si contano solo quelli in più rispetto a prima (stima per difetto).
   */
  inRitardo: number;
}

export interface RichiestaEventi {
  /** Si guardano solo gli eventi da quest'ora (ms) in poi; 0 = tutti quelli che Keycloak conserva. */
  da: number;
  /** Impronte già esportate. */
  noti: ReadonlySet<string>;
  /** Gruppi già esportati, ricordati solo in forma di riassunto. */
  gruppi?: readonly Gruppo[];
  /** Ora dell'ultimo evento esportato. */
  cursore: number;
  max: number;
  /** Gli eventi nuovi con ora precedente a questa sono "in ritardo". 0 o assente = non si contano. */
  primaDi?: number;
}

export interface ClienteEventi {
  leggi(flusso: FlussoEventi, r: RichiestaEventi): Promise<LetturaEventi>;
  /** Sola lettura: token e un evento per ciascuno dei due elenchi. */
  prova(): Promise<void>;
}

export interface OpzioniEventi {
  fetchFn?: typeof fetch;
  ora?: () => number;
  timeoutMs?: number;
  /** Prove. */
  pagina?: number;
}

const PAGINA = 100;
/** Righe in comune tra due pagine: se nel frattempo scadono eventi e le posizioni scorrono, nessuno resta saltato. */
const SOVRAPPOSIZIONE = 10;
const MAX_PAGINE = 5000;
const GIORNO_MS = 86_400_000;

/** JSON con le chiavi ordinate: la stessa cosa dà sempre la stessa impronta. */
function canonico(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonico).join(',')}]`;
  if (x !== null && typeof x === 'object') {
    return `{${Object.keys(x)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonico((x as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(x) ?? 'null';
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const conforme = (x: unknown, re: RegExp): string | null => (x === undefined || x === null || x === '' ? null : typeof x === 'string' && re.test(x) ? x : '[omesso]');
const RE_TIPO = /^[A-Z0-9_]{1,64}$/;
const RE_ERRORE = /^[a-z0-9_]{1,80}$/;
/** Il client_id di un accesso fallito lo scrive chi tenta: niente "@", spazi o testo libero. */
const RE_CLIENT = /^[A-Za-z0-9._-]{1,64}$/;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Un utente è un UUID; gli id federati (f:…) contengono l'identificativo esterno: si tengono solo come hash. */
const utente = (x: unknown): string | null => (typeof x !== 'string' || x === '' ? null : RE_UUID.test(x) ? x : `sha256:${sha(x)}`);

/** Parole fisse dei percorsi dell'Admin API: tutto il resto che non è un UUID (nomi di ruoli, alias, username) diventa "*". */
const PAROLE_PERCORSO = new Set(
  [
    'users', 'groups', 'clients', 'client-scopes', 'client-templates', 'roles', 'roles-by-id', 'role-mappings', 'realm', 'realms', 'composites', 'children',
    'credentials', 'reset-password', 'reset-password-email', 'execute-actions-email', 'send-verify-email', 'logout', 'sessions', 'offline-sessions', 'consents',
    'federated-identity', 'default-groups', 'default-default-client-scopes', 'default-optional-client-scopes', 'default-client-scopes', 'optional-client-scopes',
    'protocol-mappers', 'models', 'add-models', 'scope-mappings', 'client-secret', 'authentication', 'flows', 'executions', 'config', 'required-actions',
    'identity-provider', 'instances', 'mappers', 'components', 'events', 'admin-events', 'attack-detection', 'brute-force', 'keys', 'organizations', 'members',
    'impersonation', 'disable-credential-types', 'push-revocation', 'registration-access-token', 'service-account-user', 'authz', 'resource-server', 'resource',
    'scope', 'policy', 'permission', 'copy', 'register-required-action', 'raise-priority', 'lower-priority', 'move', 'push-not-before',
  ],
);
export function percorsoPulito(x: unknown): string | null {
  if (typeof x !== 'string' || x === '') return null;
  return x
    .split('/')
    .slice(0, 12)
    .map((p) => (p === '' || PAROLE_PERCORSO.has(p) || RE_UUID.test(p) ? p : '*'))
    .join('/');
}

type Grezzo = Record<string, unknown>;

export function minimizza(flusso: FlussoEventi, e: Grezzo): Record<string, string | null> {
  const quando = new Date(e.time as number).toISOString();
  if (flusso === 'accessi') {
    return {
      quando,
      tipo: conforme(e.type, RE_TIPO),
      client: conforme(e.clientId, RE_CLIENT),
      utente: utente(e.userId),
      sessione: typeof e.sessionId === 'string' && e.sessionId ? sha(e.sessionId) : null,
      ip: riduciRete(typeof e.ipAddress === 'string' ? e.ipAddress : null),
      errore: conforme(e.error, RE_ERRORE),
    };
  }
  const a = (e.authDetails ?? {}) as Grezzo;
  return {
    quando,
    operazione: conforme(e.operationType, RE_TIPO),
    risorsa: conforme(e.resourceType, RE_TIPO),
    percorso: percorsoPulito(e.resourcePath),
    utente: utente(a.userId),
    ip: riduciRete(typeof a.ipAddress === 'string' ? a.ipAddress : null),
  };
}

export function creaKeycloakEventi(cfg: NonNullable<ExportRegistroConfig['keycloak']>,o: OpzioniEventi = {}): ClienteEventi {
  const f = o.fetchFn ?? fetch;
  const ora = o.ora ?? Date.now;
  const timeoutMs = o.timeoutMs ?? 10_000;
  const pagina = o.pagina ?? PAGINA;
  const realm = encodeURIComponent(cfg.realm);
  let token: { v: string; scade: number } | undefined;

  async function richiesta(url: string, init: RequestInit): Promise<{ status: number; corpo: unknown }> {
    try {
      // Nessun reindirizzamento: segreto e token non vanno altrove.
      const r = await f(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      return { status: r.status, corpo: await r.json().catch(() => undefined) };
    } catch {
      throw new ErroreKeycloak('keycloak_non_disponibile');
    }
  }
  const guasto = (s: number) => s === 408 || s === 429 || s >= 500;

  async function accedi(): Promise<string> {
    if (token && token.scade > ora()) return token.v;
    const r = await richiesta(`${cfg.url}/realms/${realm}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: cfg.clientId, client_secret: cfg.secret }).toString(),
    });
    if (r.status !== 200) {
      throw new ErroreKeycloak(guasto(r.status) ? 'keycloak_non_disponibile' : r.status === 404 ? 'keycloak_realm' : r.status === 400 || r.status === 401 || r.status === 403 ? 'keycloak_credenziali' : 'keycloak_risposta');
    }
    const c = r.corpo as { access_token?: unknown; expires_in?: unknown };
    if (typeof c?.access_token !== 'string') throw new ErroreKeycloak('keycloak_risposta');
    const durata = typeof c.expires_in === 'number' ? c.expires_in : 60;
    token = { v: c.access_token, scade: ora() + Math.max(0, durata - 20) * 1000 };
    return token.v;
  }

  async function elenco(flusso: FlussoEventi, parametri: Record<string, string>): Promise<Grezzo[]> {
    const url = `${cfg.url}/admin/realms/${realm}/${flusso === 'accessi' ? 'events' : 'admin-events'}?${new URLSearchParams(parametri)}`;
    for (let tentativo = 0; ; tentativo++) {
      const r = await richiesta(url, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${await accedi()}` } });
      if (r.status === 200) {
        if (!Array.isArray(r.corpo)) throw new ErroreKeycloak('keycloak_risposta');
        return r.corpo as Grezzo[];
      }
      if (r.status === 401 && tentativo === 0) {
        token = undefined;
        continue;
      }
      // Token ottenuto ma rifiutato dall'Admin API: manca lo scope kc-admin-api o il ruolo view-events.
      if (r.status === 401 || r.status === 403) throw new ErroreKeycloak('keycloak_admin_rifiutato');
      throw new ErroreKeycloak(guasto(r.status) ? 'keycloak_non_disponibile' : r.status === 404 ? 'keycloak_realm' : 'keycloak_risposta');
    }
  }

  return {
    async prova() {
      await elenco('accessi', { first: '0', max: '1' });
      await elenco('accessi_admin', { first: '0', max: '1' });
    },

    async leggi(flusso, r) {
      const filtro: Record<string, string> = { direction: 'asc' };
      // Per entrambi gli elenchi la data del giorno prima (yyyy-MM-dd): Keycloak la legge nel suo fuso e così copre comunque `da`; il taglio preciso lo fa il codice.
      if (r.da > 0) filtro.dateFrom = new Date(r.da - GIORNO_MS).toISOString().slice(0, 10);
      const nuovi = new Map<string, EventoMinimo>();
      const visti = new Map<string, number>();
      const incontrati = new Set<string>();
      let taglio = Infinity;
      let altri = false;
      // L'ordine chiesto (crescente) si controlla su quello ricevuto: solo se regge si può smettere prima di aver letto tutto.
      let precedente = -Infinity;
      let crescente = true;
      let salito = false;

      /** Tiene i `max` più vecchi (con tutti quelli dello stesso millisecondo): memoria limitata anche con molti eventi. */
      const pota = () => {
        const tempi = [...nuovi.values()].map((x) => x.t).sort((a, b) => a - b);
        if (tempi.length <= r.max) return;
        const nuovoTaglio = tempi[r.max - 1]!;
        if (tempi.at(-1)! <= nuovoTaglio) return;
        taglio = nuovoTaglio;
        altri = true;
        for (const [fp, x] of nuovi) if (x.t > taglio) nuovi.delete(fp);
      };

      // Gli eventi che cadono in un gruppo riassunto si mettono da parte: si decide dopo aver letto tutto il gruppo.
      const gruppi = (r.gruppi ?? []).map((g) => ({ ...g, eventi: new Map<string, EventoMinimo>() }));

      let primo = 0;
      for (let n = 0; ; n++) {
        if (n >= MAX_PAGINE) throw new ErroreKeycloak('keycloak_troppi_eventi');
        const lista = await elenco(flusso, { ...filtro, first: String(primo), max: String(pagina) });
        if (lista.length === 0) break;
        let inedito = false;
        let minimo = Infinity;
        for (const e of lista) {
          const t = e?.time;
          if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < 0) throw new ErroreKeycloak('keycloak_risposta');
          minimo = Math.min(minimo, t);
          const fp = sha(canonico(e));
          if (incontrati.has(fp)) continue; // pagine sovrapposte o spostate da eventi nuovi
          incontrati.add(fp);
          inedito = true;
          if (t < precedente) crescente = false;
          if (t > precedente && precedente !== -Infinity) salito = true;
          precedente = t;
          if (t < r.da) continue;
          const gruppo = gruppi.find((g) => t >= g.a && t <= g.b);
          if (gruppo) gruppo.eventi.set(fp, { t, fp, riga: minimizza(flusso, e) });
          else if (r.noti.has(fp)) visti.set(fp, t);
          else if (t > taglio) altri = true;
          else nuovi.set(fp, { t, fp, riga: minimizza(flusso, e) });
        }
        if (nuovi.size > 2 * r.max) pota();
        if (!inedito && lista.length < pagina) break;
        if (crescente && salito && altri && minimo > Math.max(taglio, r.cursore)) break;
        primo += Math.max(1, lista.length - Math.min(SOVRAPPOSIZIONE, Math.floor(lista.length / 2)));
      }
      const cambiati: typeof gruppi = [];
      const daGruppo = new Set<string>();
      for (const g of gruppi) {
        const invariato = g.eventi.size === g.n && digestGruppo([...g.eventi.keys()]) === g.digest;
        if (!invariato) cambiati.push(g);
        for (const [fp, x] of g.eventi) {
          if (invariato) visti.set(fp, x.t);
          else {
            nuovi.set(fp, x);
            daGruppo.add(fp);
          }
        }
      }
      // Un taglio già fatto vale anche per gli eventi dei gruppi cambiati.
      for (const [fp, x] of nuovi) if (x.t > taglio) nuovi.delete(fp);
      pota();
      const primaDi = r.primaDi ?? 0;
      const vecchio = (fp: string) => (nuovi.get(fp)?.t ?? Infinity) < primaDi;
      let inRitardo = [...nuovi.keys()].filter((fp) => !daGruppo.has(fp) && vecchio(fp)).length;
      for (const g of cambiati) inRitardo += Math.min(Math.max(0, g.eventi.size - g.n), [...g.eventi.keys()].filter(vecchio).length);
      return {
        inRitardo,
        nuovi:[...nuovi.values()].sort((a, b) => a.t - b.t || a.fp.localeCompare(b.fp)),
        visti: [...visti].map(([fp, t]) => ({ fp, t })),
        altri,
      };
    },
  };
}

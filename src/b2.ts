// Backblaze B2 con le API native v4, solo fetch (#169: nessuna dipendenza), per l'export del registro (#151, #156).
// Fail closed (#4): si carica solo con una chiave limitata al solo bucket configurato, senza deleteFiles né bypassGovernance, e con un bucket che ha
// Object Lock con retention predefinita in modalità compliance di 12 mesi (365 o 366 giorni, oppure 1 anno).
// Mai chiavi, token o URL di upload nei messaggi d'errore e nei log: ogni errore è solo un codice.

export type CodiceB2 =
  | 'b2_credenziali'
  | 'b2_capability'
  | 'b2_chiave_troppo_ampia'
  | 'b2_chiave_non_limitata'
  | 'b2_bucket_errato'
  | 'b2_object_lock'
  | 'b2_retention_non_leggibile'
  | 'b2_limite_spesa'
  | 'b2_non_disponibile'
  | 'b2_risposta'
  | 'b2_indirizzo';

export class ErroreB2 extends Error {
  constructor(
    readonly codice: CodiceB2,
    /** Secondi indicati da B2 (Retry-After) prima di riprovare. */
    readonly riprovaTraS?: number,
  ) {
    super(codice);
    this.name = 'ErroreB2';
  }
}

export const URL_AUTORIZZAZIONE = 'https://api.backblazeb2.com/b2api/v4/b2_authorize_account';
/** Il token di B2 vale al massimo 24 ore: si rinnova un'ora prima. */
const DURATA_SESSIONE_MS = 23 * 3600_000;
/** Attesa massima, chiesta da Retry-After, per il nuovo tentativo immediato; oltre si riprova al giro dopo. */
const ATTESA_BREVE_S = 2;

export interface ClienteB2 {
  /** Autorizza e controlla chiave e bucket (sola lettura). Lancia ErroreB2 se l'export non deve partire. */
  controlla(): Promise<void>;
  /** Il file con quel nome esatto, se c'è. */
  trova(nome: string): Promise<{ nome: string; sha1: string } | undefined>;
  /** I nomi dei file dell'anno e mese più recenti sotto `prefisso` (che finisce con "/"), cartelle come <anno>/<mese>/. */
  ultimiFile(prefisso: string): Promise<string[]>;
  carica(nome: string, contenuto: Buffer, sha1: string): Promise<void>;
}

export interface OpzioniB2 {
  keyId: string;
  appKey: string;
  bucket: string;
  fetchFn?: typeof fetch;
  ora?: () => number;
  /** Tempo massimo di una richiesta (default 15 s; il caricamento ha il doppio). */
  timeoutMs?: number;
}

interface Sessione {
  accountId: string;
  apiUrl: string;
  token: string;
  bucketId: string;
  capabilities: string[];
  buckets: { id: string; name: string | null }[] | null;
  scade: number;
}

interface Risposta {
  status: number;
  corpo: unknown;
  riprovaTraS?: number;
}

/** Solo https verso Backblaze: il token non va mandato altrove, qualunque cosa dica una risposta. */
function indirizzoBackblaze(x: unknown): string {
  try {
    const u = new URL(String(x));
    const h = u.hostname.toLowerCase();
    if (u.protocol === 'https:' && !u.username && !u.password && /(^|\.)(backblazeb2\.com|backblaze\.com)$/.test(h)) return String(x).replace(/\/+$/, '');
  } catch {
    /* sotto */
  }
  throw new ErroreB2('b2_indirizzo');
}

const codiceB2 = (corpo: unknown): string => String((corpo as { code?: unknown } | undefined)?.code ?? '');
const tokenScaduto = (r: Risposta) => r.status === 401 && (codiceB2(r.corpo) === 'bad_auth_token' || codiceB2(r.corpo) === 'expired_auth_token');

function errorePer(r: Risposta): ErroreB2 {
  if (r.status === 401) return new ErroreB2(codiceB2(r.corpo) === 'unauthorized' ? 'b2_capability' : 'b2_credenziali');
  if (r.status === 403) return new ErroreB2(/cap_exceeded/.test(codiceB2(r.corpo)) ? 'b2_limite_spesa' : 'b2_capability', r.riprovaTraS);
  if (r.status === 408 || r.status === 429 || r.status >= 500) return new ErroreB2('b2_non_disponibile', r.riprovaTraS);
  return new ErroreB2('b2_risposta');
}

export function creaB2(o: OpzioniB2): ClienteB2 {
  const f = o.fetchFn ?? fetch;
  const ora = o.ora ?? Date.now;
  const timeoutMs = o.timeoutMs ?? 15_000;
  let sessione: Sessione | undefined;

  async function richiesta(url: string, init: RequestInit, ms = timeoutMs): Promise<Risposta> {
    let r: Response;
    let corpo: unknown;
    try {
      r = await f(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(ms) });
      corpo = await r.json().catch(() => undefined);
    } catch {
      // Il messaggio della rete può citare l'indirizzo (anche quello di upload): si scarta.
      throw new ErroreB2('b2_non_disponibile');
    }
    const attesa = Number(r.headers.get('retry-after'));
    return { status: r.status, corpo, ...(Number.isFinite(attesa) && attesa > 0 ? { riprovaTraS: Math.min(attesa, 3600) } : {}) };
  }

  async function autorizza(): Promise<Sessione> {
    if (sessione && sessione.scade > ora()) return sessione;
    const basic = Buffer.from(`${o.keyId}:${o.appKey}`).toString('base64');
    let r = await richiesta(URL_AUTORIZZAZIONE, { method: 'GET', headers: { Authorization: `Basic ${basic}` } });
    if (r.status === 503 && (r.riprovaTraS ?? 0) <= ATTESA_BREVE_S) r = await richiesta(URL_AUTORIZZAZIONE, { method: 'GET', headers: { Authorization: `Basic ${basic}` } });
    if (r.status !== 200) throw errorePer(r);
    const c = r.corpo as {
      accountId?: string;
      authorizationToken?: string;
      apiInfo?: { storageApi?: { apiUrl?: string; allowed?: { buckets?: { id: string; name: string | null }[] | null; capabilities?: string[] } } };
    };
    const s = c?.apiInfo?.storageApi;
    if (!c?.accountId || !c.authorizationToken || !s?.allowed || !Array.isArray(s.allowed.capabilities)) throw new ErroreB2('b2_risposta');
    const buckets = Array.isArray(s.allowed.buckets) ? s.allowed.buckets : null;
    sessione = {
      accountId: c.accountId,
      apiUrl: indirizzoBackblaze(s.apiUrl),
      token: c.authorizationToken,
      bucketId: buckets?.[0]?.id ?? '',
      capabilities: s.allowed.capabilities,
      buckets,
      scade: ora() + DURATA_SESSIONE_MS,
    };
    return sessione;
  }

  /** Blocchi che dipendono solo dalla chiave: si controllano prima di ogni altra chiamata con il suo token. */
  function controllaChiave(s: Sessione): void {
    if (s.capabilities.includes('deleteFiles') || s.capabilities.includes('bypassGovernance')) throw new ErroreB2('b2_chiave_troppo_ampia');
    if (!s.buckets || s.buckets.length !== 1) throw new ErroreB2('b2_chiave_non_limitata');
    if (s.buckets[0]!.name !== o.bucket) throw new ErroreB2('b2_bucket_errato');
    if (!s.capabilities.includes('writeFiles') || !s.capabilities.includes('listFiles')) throw new ErroreB2('b2_capability');
    if (!s.capabilities.includes('listBuckets') || !s.capabilities.includes('readBucketRetentions')) throw new ErroreB2('b2_retention_non_leggibile');
  }

  /** Chiamata GET alle API, con un solo nuovo tentativo dopo token scaduto (nuova autorizzazione) o 503. */
  async function api(nome: string, parametri: (s: Sessione) => Record<string, string>): Promise<unknown> {
    for (let tentativo = 0; ; tentativo++) {
      const s = await autorizza();
      controllaChiave(s);
      const r = await richiesta(`${s.apiUrl}/b2api/v4/${nome}?${new URLSearchParams(parametri(s))}`, { method: 'GET', headers: { Authorization: s.token } });
      if (r.status === 200) return r.corpo;
      if (tentativo === 0 && (tokenScaduto(r) || (r.status === 503 && (r.riprovaTraS ?? 0) <= ATTESA_BREVE_S))) {
        sessione = undefined;
        continue;
      }
      throw errorePer(r);
    }
  }

  async function controlla(): Promise<void> {
    controllaChiave(await autorizza());
    let corpo: unknown;
    try {
      corpo = await api('b2_list_buckets', (s) => ({ accountId: s.accountId, bucketId: s.bucketId }));
    } catch (e) {
      if (e instanceof ErroreB2 && e.codice === 'b2_capability') throw new ErroreB2('b2_retention_non_leggibile');
      throw e;
    }
    type Lock = { isClientAuthorizedToRead?: boolean; value?: { isFileLockEnabled?: boolean; defaultRetention?: { mode?: string | null; period?: { duration?: number; unit?: string } | null } } | null };
    const b = (corpo as { buckets?: { bucketName?: string; fileLockConfiguration?: Lock }[] })?.buckets?.find((x) => x.bucketName === o.bucket);
    if (!b) throw new ErroreB2('b2_bucket_errato');
    const lock = b.fileLockConfiguration;
    if (!lock?.isClientAuthorizedToRead || !lock.value) throw new ErroreB2('b2_retention_non_leggibile');
    const r = lock.value.defaultRetention;
    const n = r?.period?.duration ?? 0;
    // Esattamente 12 mesi (#156): più corta non protegge i file, più lunga li terrebbe oltre il tempo per cui si conserva la loro chiave.
    const dodiciMesi = (r?.period?.unit === 'years' && n === 1) || (r?.period?.unit === 'days' && (n === 365 || n === 366));
    if (!lock.value.isFileLockEnabled || r?.mode !== 'compliance' || !dodiciMesi) throw new ErroreB2('b2_object_lock');
  }

  interface Voce {
    fileName: string;
    contentSha1?: string | null;
    action?: string;
  }
  async function elenca(parametri: Record<string, string>): Promise<Voce[]> {
    const voci: Voce[] = [];
    let da: string | undefined;
    do {
      const c = (await api('b2_list_file_names', (s) => ({ bucketId: s.bucketId, maxFileCount: '1000', ...parametri, ...(da ? { startFileName: da } : {}) }))) as { files?: Voce[]; nextFileName?: string | null };
      if (!Array.isArray(c?.files)) throw new ErroreB2('b2_risposta');
      voci.push(...c.files);
      da = c.nextFileName ?? undefined;
    } while (da);
    return voci;
  }

  return {
    controlla,

    async trova(nome) {
      const v = (await elenca({ prefix: nome })).find((x) => x.fileName === nome && x.action === 'upload');
      return v ? { nome, sha1: String(v.contentSha1 ?? '').replace(/^unverified:/, '').toLowerCase() } : undefined;
    },

    async ultimiFile(prefisso) {
      let base = prefisso;
      // Due livelli di cartelle (anno, mese): si scende sempre nell'ultima.
      for (let livello = 0; livello < 2; livello++) {
        const ultima = (await elenca({ prefix: base, delimiter: '/' }))
          .filter((x) => x.action === 'folder')
          .map((x) => x.fileName)
          .sort()
          .at(-1);
        if (!ultima) return [];
        base = ultima;
      }
      return (await elenca({ prefix: base })).filter((x) => x.action === 'upload').map((x) => x.fileName);
    },

    async carica(nome, contenuto, sha1) {
      for (let tentativo = 0; ; tentativo++) {
        const u = (await api('b2_get_upload_url', (s) => ({ bucketId: s.bucketId }))) as { uploadUrl?: string; authorizationToken?: string };
        if (!u?.authorizationToken) throw new ErroreB2('b2_risposta');
        const r = await richiesta(
          indirizzoBackblaze(u.uploadUrl),
          {
            method: 'POST',
            headers: {
              Authorization: u.authorizationToken,
              'X-Bz-File-Name': nome.split('/').map(encodeURIComponent).join('/'),
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(contenuto.length),
              'X-Bz-Content-Sha1': sha1,
            },
            body: new Uint8Array(contenuto),
          },
          timeoutMs * 2,
        );
        if (r.status === 200) {
          if ((r.corpo as { contentSha1?: string })?.contentSha1 !== sha1) throw new ErroreB2('b2_risposta');
          return;
        }
        if (tentativo === 0 && (tokenScaduto(r) || (r.status === 503 && (r.riprovaTraS ?? 0) <= ATTESA_BREVE_S))) continue;
        throw errorePer(r);
      }
    },
  };
}

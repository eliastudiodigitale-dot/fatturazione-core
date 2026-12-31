// Configurazione solo da variabili d'ambiente (la chiave principale di cifratura, in produzione, dal file montato: src/chiave-file.ts). I valori dei segreti non vengono mai loggati.
import { CIFRATURA_FILE_PREDEFINITO, leggiFileChiavi } from './chiave-file.js';

export type Tipo = 'fattura' | 'proforma' | 'nota_credito';
/** I tipi che hanno una lista ClickUp propria nella configurazione: la nota di credito sta nella stessa lista delle fatture (#124, #132). */
export type TipoLista = 'fattura' | 'proforma';
export const tipoLista = (tipo: Tipo): TipoLista => (tipo === 'nota_credito' ? 'fattura' : tipo);
export type PgSsl = 'disable' | 'require' | 'verify-full';
export type GcTrigger = 'confirmed' | 'paid_out';

export interface Config {
  port: number;
  bodyLimit: number;
  rateLimitPerMin: number;
  forzaBlocco: boolean;
  /** Solo per prove: permette di sbloccare senza confrontare i numeri con ClickUp. In produzione resta false. */
  avvioSenzaClickup: boolean;
  pg: { host: string; port: number; database: string; user: string; password: string; ssl: PgSsl; caFile?: string };
  tokens: { n8n: string; dashboard: string; owner: string };
  pagamentiTipo?: TipoLista;
  stripe?: { webhookSecret: string; apiKey: string; livemode: boolean; businessPredefinito?: string; businessPerAccount: Record<string, string>; chiaveOrganizzazione: boolean };
  gocardless?: { webhookSecret: string; apiToken: string; trigger: GcTrigger; apiUrl: string; businessPredefinito?: string };
  telegram?: { token: string; chatId: string };
  /** Email transazionali via API HTTP di Brevo (#106): chiave API, mittente e copia nascosta all'amministrazione. Senza BREVO_API_KEY il servizio non invia email. */
  email?: { apiKey: string; mittente?: string; bccAmministrazione?: string };
  clickup?: {
    token: string;
    apiUrl: string;
    rpm: number;
    /** Raffica massima di richieste (secchiello di gettoni); la capacità effettiva la limita `capacitaRaffica`; il tetto di `rpm` richieste in ogni 60 s lo dà la finestra mobile. */
    raffica: number;
    listId: Record<TipoLista, string>;
    campi: CampiClickUp;
    /** Cache in memoria dei dati letti da ClickUp per il portale (#59). Solo memoria: mai su disco. */
    cache: { ttlMs: number; maxVecchioMs: number; maxElementi: number; ricaricaCompletaMs: number };
  };
  worker: { interniSec: number; esterniSec: number; attesaClickupMin: number };
  /** ClickUp configurato tranne il token (né sul server né, dopo il caricamento delle Variabili, nel portale): il servizio parte e resta bloccato (#4, #210). */
  clickupSenzaToken?: boolean;
  /** Dove provare una Chiave API ClickUp prima di salvarla (#210): la lista delle fatture. Presente con la lista, anche senza token. */
  clickupProva?: { apiUrl: string; lista: string };
  /** Clienti su ClickUp (#42, #67): attivo solo con ClickUp configurato e la lista Clienti. */
  crm?: CrmConfig;
  /** Ticketing in ClickUp: presente solo con ClickUp configurato (default sulle liste reali, CLICKUP_LIST_ID_TICKET e CLICKUP_LIST_ID_PACCHETTI). */
  ticketing?: TicketingConfig;
  /** Pipeline CRM in ClickUp (#143, #144): le due liste dei lead, presente solo con ClickUp configurato (default sulle liste reali). */
  pipelineCrm?: PipelineCrmConfig;
  /** Flusso proforme (#62, #64, #68, #103), pezzo P1: ricerca ogni 5 minuti dei progetti con la casella "proforma" vera. Spento di default. */
  proforme: ProformeConfig;
  /** Flusso fattura (#111.1): scanner delle task con la casella fattura vera, spento di default. */
  fatture: FattureConfig;
  /** Dashboard con login Keycloak: attiva solo con tutte le variabili impostate. */
  dashboard?: DashboardConfig;
  /** Chiave di cifratura principale (#54, #58 D7): assente = Impostazioni > Variabili risponde 503 (fail closed), il servizio parte lo stesso. */
  cifratura?: CifraturaConfig;
  riconciliazione: { oraRoma: number; riservatoMaxOre: number };
  /** Export del registro su B2 (#151, #156, #169): presente con le tre variabili B2 valide. Assente = export spento. */
  exportRegistro?: ExportRegistroConfig;
  /** Nomi (mai valori) delle variabili B2 mancanti o non valide quando l'export è configurato a metà: l'avvio non si ferma mai per questo. */
  exportIncompleto?: string[];
  /** Con B2 a posto, nomi di ciò che manca per esportare anche gli accessi (flussi accessi e accessi_admin). */
  exportAccessiMancanti?: string[];
}
export interface ExportRegistroConfig {
  /** Chiave B2 dell'export, distinta da quella del CronJob di backup. */
  b2: { keyId: string; appKey: string; bucket: string };
  /** Client di sola lettura (view-events) sull'indirizzo interno di Keycloak (#174); il realm viene da KEYCLOAK_ISSUER. Assente = gli accessi non si esportano. */
  keycloak?: { url: string; realm: string; clientId: string; secret: string };
}
export const KEYCLOAK_EVENTI_CLIENT_ID_DEFAULT = 'gestione-lettura';
/** Nome di un bucket B2: 6-63 lettere, cifre e trattini. */
export const RE_BUCKET_B2 = /^[A-Za-z0-9][A-Za-z0-9-]{4,61}[A-Za-z0-9]$/;

function leggiExport(env: Env): Pick<Config, 'exportRegistro' | 'exportIncompleto' | 'exportAccessiMancanti'> {
  const v = (k: string) => opt(env, k)?.trim() || undefined;
  const nomiB2 = ['B2_EXPORT_KEY_ID', 'B2_EXPORT_APP_KEY', 'B2_EXPORT_BUCKET'] as const;
  const nomiKc = ['KEYCLOAK_EVENTI_URL', 'KEYCLOAK_EVENTI_SECRET'] as const;
  if (![...nomiB2, ...nomiKc, 'KEYCLOAK_EVENTI_CLIENT_ID'].some((k) => v(k))) return {};
  const mancanti: string[] = nomiB2.filter((k) => !v(k));
  const bucket = v('B2_EXPORT_BUCKET');
  if (bucket && !RE_BUCKET_B2.test(bucket)) mancanti.push('B2_EXPORT_BUCKET');
  if (mancanti.length > 0) return { exportIncompleto: mancanti };
  const b2 = { keyId: v('B2_EXPORT_KEY_ID')!, appKey: v('B2_EXPORT_APP_KEY')!, bucket: bucket! };

  const senzaAccessi: string[] = nomiKc.filter((k) => !v(k));
  const url = v('KEYCLOAK_EVENTI_URL');
  if (url && controlloUrlInterno(url)) senzaAccessi.push('KEYCLOAK_EVENTI_URL');
  const realm = /\/realms\/([A-Za-z0-9._-]+)\/*$/.exec(v('KEYCLOAK_ISSUER') ?? '')?.[1];
  if (!realm) senzaAccessi.push('KEYCLOAK_ISSUER');
  if (senzaAccessi.length > 0) return { exportRegistro: { b2 }, exportAccessiMancanti: senzaAccessi };
  return {
    exportRegistro: {
      b2,
      keycloak: { url: url!.replace(/\/+$/, ''), realm: realm!, clientId: v('KEYCLOAK_EVENTI_CLIENT_ID') ?? KEYCLOAK_EVENTI_CLIENT_ID_DEFAULT, secret: v('KEYCLOAK_EVENTI_SECRET')! },
    },
  };
}

/**
 * Regole SLA lette dal DB (tabelle sla_business e sla_piani), modificabili dal portale (Impostazioni > SLA).
 * Le ore sono di calendario, dall'apertura del ticket.
 */
export interface SlaConfig {
  /** Valori di partenza (riga '*') per le attività senza regole proprie: priorità normale, le altre priorità le scalano. */
  predefinito: { primaRispostaOre: number; risoluzioneOre: number };
  business: Record<string, SlaBusiness>;
}
export interface SlaBusiness {
  /** SLA standard dell'attività (priorità normale); assente = vale `predefinito`. */
  standard?: { primaRispostaOre: number; risoluzioneOre: number };
  /** Piano di partenza dei ticket di questa attività ("nessuno" = senza SLA); assente = SLA standard. */
  pianoPredefinito?: string;
  /** Piani a pagamento attivi (es. 48h, 3d): termini fissi, la priorità non li cambia. */
  piani: Record<string, { primaRispostaOre: number; risoluzioneOre: number }>;
}
/** Una lista di progetti con la casella "proforma" (#68): `attivita` è l'id dello spazio ClickUp (#73), `lista` l'id della lista. */
export interface ListaProgetti {
  attivita: string;
  lista: string;
}
export interface ProformeConfig {
  /** Interruttore (PROFORME_FLUSSO_ATTIVO): spento = nessuna lettura di ClickUp, né dal lavoro periodico né dal portale. */
  attivo: boolean;
  /**
   * Le liste dei progetti, una per attività (#149): le compone all'avvio `caricaConfigAttiva` dalle impostazioni del DB (Impostazioni > Proforme, src/proforme-liste.ts);
   * `caricaConfig` da solo non legge nulla (nessuna variabile d'ambiente) e le lascia vuote. I campi (proforma, pf-creata, cliente, importi) si trovano per nome (#86).
   */
  liste: ListaProgetti[];
  /** Voci valide del vecchio PROFORME_LISTE, se la variabile c'è ancora e nessuna lista è stata scelta: solo un suggerimento da confermare nelle Impostazioni (mai applicato da solo). */
  listeSuggerite: ListaProgetti[];
  /** GOTENBERG_URL (#110): indirizzo interno del servizio che trasforma l'HTML in PDF, senza barra finale. Default http://gotenberg:3000. */
  gotenbergUrl: string;
}
export interface FattureConfig {
  /** Interruttore (FATTURE_SCANNER_ATTIVO, #111.1): acceso, ogni 5 minuti il servizio assegna il numero alle task di "proforme e fatture" con la casella fattura vera e senza nr-fattura. Spento = nessuna lettura. */
  scannerAttivo: boolean;
}
/** Liste ClickUp del ticketing (#126, #137): "Ticket" e "Pacchetti ore" nella cartella Assistenza dello spazio P.Iva. I campi si trovano per nome (#86). */
export interface TicketingConfig {
  listaTicket: string;
  listaPacchetti: string;
}
/**
 * Liste CRM dei lead (#143): "Lead-Outreach" e "pre-CLIENTI-B2B" nella cartella CRM dello spazio P.Iva. Due pipeline separate; stati e campi si leggono da ClickUp
 * per nome (#86). Gli id hanno il default delle liste reali e si possono cambiare dalle Variabili se Elia ricrea le liste.
 */
export interface PipelineCrmConfig {
  listaOutreach: string;
  listaPreclienti: string;
}
export const LISTA_LEAD_OUTREACH_DEFAULT = '901524333690';
export const LISTA_PRECLIENTI_B2B_DEFAULT = '901524245091';
export const LISTA_TICKET_DEFAULT = '1201170000010237';
export const LISTA_PACCHETTI_DEFAULT = '1201170000010238';
export interface CampiClienti {
  email?: string;
  partitaIva?: string;
  codiceFiscale?: string;
  telefono?: string;
  business?: string;
}
export interface CrmConfig {
  clientiListId?: string;
  campiClienti: CampiClienti;
}
/** Chiavi principali per la cifratura di campo e dei segreti del portale: kid -> 32 byte, e kid per le nuove scritture. Mai loggare né stampare. */
export interface CifraturaConfig {
  chiavi: Map<number, Buffer>;
  attiva: number;
  /** Da dove vengono le chiavi: file montato di sola lettura (produzione, #157.4) o variabili d'ambiente (solo locale e prove). Assente = non dichiarato (prove). */
  origine?: 'file' | 'env';
  /** Percorso del file da cui sono state lette le chiavi (solo con origine 'file'): serve a rileggerlo quando si aggiunge una chiave nuova (#161). */
  file?: string;
  /** true = le chiavi sono nel file e nell'ambiente ci sono anche CIFRATURA_CHIAVI o CIFRATURA_KID_ATTIVO: valgono quelle del file, le variabili si tolgono. */
  envIgnorata?: boolean;
}
export interface DashboardConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  sessionSecret: string;
  urlBase: string;
  claimBusiness: string;
  /** Livello di autenticazione (acr) che Keycloak deve dichiarare: l'accesso richiede la MFA (#54.5). */
  acrRichiesto: string;
  /** Metodi (amr) ammessi come secondo fattore: almeno uno deve comparire nel token. */
  amrAmmessi: string[];
  /** Client riservato del popup OTP (#213, direct grant con il solo OTP). Assente = il popup chiede sempre l'accesso completo. */
  otp?: { clientId: string; clientSecret: string };
  /** true = le due variabili ci sono ma il nome del client non è accettabile (serve solo all'avviso nel log). */
  otpScartato?: boolean;
}

/**
 * ID dei campi custom della lista documenti. Solo `chiave` è obbligatorio; gli altri, se presenti,
 * vengono compilati dal worker e (anno/numeri/flag) letti per riconoscere i numeri già usati a mano.
 */
export interface CampiClickUp {
  chiave: string;
  anno?: string;
  numero: Partial<Record<Tipo, string>>;
  flag: Partial<Record<Tipo, string>>;
  totale: Partial<Record<Tipo, string>>;
  dataDocumento?: string;
  dataFattura?: string;
  email?: string;
  ragione?: string;
  progetto?: string;
  cliente?: string;
  pagata?: string;
  dataIncasso?: string;
  area?: string;
  metodo?: string;
  rata?: string;
}

type Env = Record<string, string | undefined>;

function req(env: Env, k: string): string {
  const v = env[k];
  if (v === undefined || v === '') throw new Error(`variabile mancante: ${k}`);
  return v;
}
function opt(env: Env, k: string): string | undefined {
  const v = env[k];
  return v === undefined || v === '' ? undefined : v;
}
function int(env: Env, k: string, def: number, min: number, max: number): number {
  const raw = opt(env, k);
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`valore non valido: ${k}`);
  return n;
}
function token(env: Env, k: string): string {
  const v = req(env, k);
  if (v.length < 32) throw new Error(`token troppo corto (min 32 caratteri): ${k}`);
  return v;
}
function oneOf<T extends string>(env: Env, k: string, ammessi: readonly T[]): T | undefined {
  const v = opt(env, k);
  if (v === undefined) return undefined;
  if (!(ammessi as readonly string[]).includes(v)) throw new Error(`valore non valido: ${k}`);
  return v as T;
}

/** Indirizzo predefinito di Gotenberg nel cluster (servizio `gotenberg` del namespace platform). */
export const GOTENBERG_URL_DEFAULT = 'http://gotenberg:3000';

/**
 * GOTENBERG_URL (#110): solo http o https verso un indirizzo INTERNO (nome di servizio senza punti, `*.svc`, `*.cluster.local`, localhost o 127.0.0.1), senza
 * credenziali, percorso o parametri: il documento di una proforma contiene dati dei clienti e non deve poter uscire verso un indirizzo esterno scritto per errore.
 * Restituisce il messaggio d'errore (senza citare il valore) oppure undefined se va bene.
 */
export function controlloUrlInterno(x: string): string | undefined {
  let u: URL;
  try {
    u = new URL(x);
  } catch {
    return 'indirizzo non valido';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'serve un indirizzo http o https';
  if (u.username || u.password) return 'niente credenziali nell’indirizzo';
  if (u.pathname !== '/' || u.search || u.hash) return 'solo indirizzo e porta, senza percorso né parametri';
  const h = u.hostname.toLowerCase();
  const interno = h === 'localhost' || h === '127.0.0.1' || /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(h) || h.endsWith('.svc') || h.endsWith('.svc.cluster.local') || h.endsWith('.cluster.local');
  // Un nome tutto cifre sarebbe un indirizzo IP scritto in forma corta: non è un nome di servizio.
  if (!interno || /^\d+$/.test(h)) return 'serve un indirizzo interno del cluster (nome del servizio, *.svc, *.cluster.local)';
  return undefined;
}
function gotenbergUrl(env: Env): string {
  const raw = opt(env, 'GOTENBERG_URL');
  if (raw === undefined) return GOTENBERG_URL_DEFAULT;
  const errore = controlloUrlInterno(raw.trim());
  if (errore) throw new Error(`valore non valido: GOTENBERG_URL (${errore})`);
  return raw.trim().replace(/\/+$/, '');
}

export function caricaConfig(env: Env = process.env): Config {
  // PG_SSL è obbligatoria: lo stato SSL di services-postgres è un punto aperto e non si sceglie in silenzio.
  const ssl = oneOf(env, 'PG_SSL', ['disable', 'require', 'verify-full'] as const);
  if (!ssl) throw new Error('variabile mancante: PG_SSL');

  const cfg: Config = {
    port: int(env, 'PORT', 8080, 1, 65535),
    bodyLimit: int(env, 'BODY_LIMIT', 65536, 1024, 1048576),
    rateLimitPerMin: int(env, 'RATE_LIMIT_PER_MIN', 120, 1, 100000),
    forzaBlocco: opt(env, 'FORZA_BLOCCO') === 'true',
    avvioSenzaClickup: opt(env, 'AVVIO_SENZA_CLICKUP') === 'true',
    pg: {
      host: opt(env, 'PG_HOST') ?? 'services-postgres',
      port: int(env, 'PG_PORT', 5432, 1, 65535),
      database: req(env, 'PG_DB'),
      user: req(env, 'APP_PG_USER'),
      password: req(env, 'APP_PG_PASS'),
      ssl,
      caFile: opt(env, 'PG_CA_FILE'),
    },
    tokens: { n8n: token(env, 'N8N_TOKEN'), dashboard: token(env, 'DASHBOARD_TOKEN'), owner: token(env, 'OWNER_TOKEN') },
    pagamentiTipo: oneOf(env, 'PAGAMENTI_TIPO_DOCUMENTO', ['fattura', 'proforma'] as const),
    worker: {
      interniSec: int(env, 'WORKER_INTERNI_SEC', 90, 30, 3600),
      esterniSec: int(env, 'WORKER_ESTERNI_SEC', 2700, 60, 86400),
      // I documenti da n8n hanno la task creata dal workflow (dopo l'approvazione su Telegram): il servizio aspetta.
      attesaClickupMin: int(env, 'WORKER_ATTESA_CLICKUP_MIN', 45, 0, 1440),
    },
    riconciliazione: {
      oraRoma: int(env, 'RICONCILIAZIONE_ORA', 6, 0, 23),
      riservatoMaxOre: int(env, 'RISERVATO_MAX_ORE', 24, 1, 720),
    },
    proforme: { attivo: oneOf(env, 'PROFORME_FLUSSO_ATTIVO', ['true', 'false'] as const) === 'true', liste: [], listeSuggerite: [], gotenbergUrl: gotenbergUrl(env) },
    fatture: { scannerAttivo: oneOf(env, 'FATTURE_SCANNER_ATTIVO', ['true', 'false'] as const) === 'true' },
  };

  const sws = opt(env, 'STRIPE_WEBHOOK_SECRET');
  const sk = opt(env, 'STRIPE_API_KEY');
  // STRIPE_LIVEMODE (default true): in produzione gli eventi di test vengono ignorati, e viceversa.
  const lm = oneOf(env, 'STRIPE_LIVEMODE', ['true', 'false'] as const) ?? 'true';
  // Organizzazione Stripe con un account per attività: STRIPE_BUSINESS_PER_ACCOUNT="acct_A=901510121735,acct_B=1201170000006998" (account=id dello spazio ClickUp, #73)
  const perAccount: Record<string, string> = {};
  for (const coppia of (opt(env, 'STRIPE_BUSINESS_PER_ACCOUNT') ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(acct_[A-Za-z0-9]+)=([a-z0-9][a-z0-9._-]{0,63})$/.exec(coppia);
    if (!m) throw new Error('valore non valido: STRIPE_BUSINESS_PER_ACCOUNT (formato acct_...=attività, separati da virgola)');
    perAccount[m[1]!] = m[2]!;
  }
  if (sws && sk)
    cfg.stripe = {
      webhookSecret: sws,
      apiKey: sk,
      livemode: lm === 'true',
      businessPredefinito: opt(env, 'STRIPE_BUSINESS_PREDEFINITO'),
      businessPerAccount: perAccount,
      chiaveOrganizzazione: sk.startsWith('sk_org_'),
    };

  const tt = opt(env, 'TELEGRAM_BOT_TOKEN');
  const tc = opt(env, 'TELEGRAM_CHAT_ID');
  if (tt && tc) cfg.telegram = { token: tt, chatId: tc };

  const bk = opt(env, 'BREVO_API_KEY');
  if (bk) {
    const indirizzo = (k: string): string | undefined => {
      const v = opt(env, k)?.trim();
      if (v !== undefined && !/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(v)) throw new Error(`valore non valido: ${k} (indirizzo email)`);
      return v;
    };
    cfg.email = { apiKey: bk, mittente: indirizzo('EMAIL_MITTENTE'), bccAmministrazione: indirizzo('EMAIL_BCC_AMMINISTRAZIONE') };
  }

  const gws = opt(env, 'GC_WEBHOOK_SECRET');
  const gtok = opt(env, 'GC_API_TOKEN');
  const gtr = oneOf(env, 'GC_TRIGGER_ACTION', ['confirmed', 'paid_out'] as const);
  if (gws && gtok && gtr) {
    cfg.gocardless = {
      webhookSecret: gws,
      apiToken: gtok,
      trigger: gtr,
      apiUrl: opt(env, 'GC_API_URL') ?? 'https://api.gocardless.com',
      businessPredefinito: opt(env, 'GC_BUSINESS_PREDEFINITO'),
    };
  }

  const ct = opt(env, 'CLICKUP_TOKEN');
  const lf = opt(env, 'CLICKUP_LIST_ID_FATTURA');
  const lp = opt(env, 'CLICKUP_LIST_ID_PROFORMA');
  const cc = opt(env, 'CLICKUP_CAMPO_CHIAVE_ID');
  // Configurazione ClickUp a metà = errore di avvio, non "ClickUp spento" in silenzio.
  const parzialeCu = [ct, lf, lp, cc].filter(Boolean).length;
  if (lf) cfg.clickupProva = { apiUrl: opt(env, 'CLICKUP_API_URL') ?? 'https://api.clickup.com/api/v2', lista: lf };
  // Unica eccezione (#210): manca solo il token, che può stare nel portale (DB). Senza, ClickUp è spento e la numerazione resta bloccata (#4).
  if (!ct && lf && lp && cc) cfg.clickupSenzaToken = true;
  else if (parzialeCu > 0 && parzialeCu < 4) throw new Error('ClickUp configurato a metà: servono CLICKUP_TOKEN, CLICKUP_LIST_ID_FATTURA, CLICKUP_LIST_ID_PROFORMA e CLICKUP_CAMPO_CHIAVE_ID');
  if (ct && lf && lp && cc) {
    cfg.clickup = {
      token: ct,
      apiUrl: opt(env, 'CLICKUP_API_URL') ?? 'https://api.clickup.com/api/v2',
      rpm: int(env, 'CLICKUP_RPM', 40, 1, 10000),
      raffica: int(env, 'CLICKUP_RAFFICA', 20, 1, 100),
      cache: {
        ttlMs: int(env, 'CLICKUP_CACHE_TTL_SEC', 180, 1, 3600) * 1000,
        maxVecchioMs: int(env, 'CLICKUP_CACHE_MAX_VECCHIO_SEC', 900, 1, 86_400) * 1000,
        maxElementi: int(env, 'CLICKUP_CACHE_MAX_ELEMENTI', 5000, 10, 1_000_000),
        ricaricaCompletaMs: int(env, 'CLICKUP_CACHE_RICARICA_COMPLETA_SEC', 600, 10, 86_400) * 1000,
      },
      listId: { fattura: lf, proforma: lp },
      campi: {
        chiave: cc,
        anno: opt(env, 'CLICKUP_CAMPO_ANNO_ID'),
        numero: { fattura: opt(env, 'CLICKUP_CAMPO_NUMERO_FATTURA_ID'), proforma: opt(env, 'CLICKUP_CAMPO_NUMERO_PROFORMA_ID') },
        flag: { fattura: opt(env, 'CLICKUP_CAMPO_FLAG_FATTURA_ID'), proforma: opt(env, 'CLICKUP_CAMPO_FLAG_PROFORMA_ID') },
        totale: { fattura: opt(env, 'CLICKUP_CAMPO_TOTALE_FATTURA_ID'), proforma: opt(env, 'CLICKUP_CAMPO_TOTALE_PROFORMA_ID') },
        dataDocumento: opt(env, 'CLICKUP_CAMPO_DATA_DOCUMENTO_ID'),
        dataFattura: opt(env, 'CLICKUP_CAMPO_DATA_FATTURA_ID'),
        email: opt(env, 'CLICKUP_CAMPO_EMAIL_ID'),
        ragione: opt(env, 'CLICKUP_CAMPO_RAGIONE_ID'),
        progetto: opt(env, 'CLICKUP_CAMPO_PROGETTO_ID'),
        cliente: opt(env, 'CLICKUP_CAMPO_CLIENTE_ID'),
        pagata: opt(env, 'CLICKUP_CAMPO_PAGATA_ID'),
        dataIncasso: opt(env, 'CLICKUP_CAMPO_DATA_INCASSO_ID'),
        area: opt(env, 'CLICKUP_CAMPO_AREA_ID'),
        metodo: opt(env, 'CLICKUP_CAMPO_METODO_ID'),
        rata: opt(env, 'CLICKUP_CAMPO_RATA_ID'),
      },
    };
  }
  // Clienti su ClickUp (#42, #45, #67): servono il token ClickUp e la lista Clienti; gli ID dei campi sono facoltativi.
  // Anche i ticket staranno in ClickUp (#72): nessuna configurazione dei backend dei business.
  const listaClienti = opt(env, 'CLICKUP_LIST_ID_CLIENTI');
  if (cfg.clickup && listaClienti) {
    cfg.crm = {
      clientiListId: listaClienti,
      campiClienti: {
        email: opt(env, 'CLICKUP_CLIENTI_CAMPO_EMAIL_ID'),
        partitaIva: opt(env, 'CLICKUP_CLIENTI_CAMPO_PIVA_ID'),
        codiceFiscale: opt(env, 'CLICKUP_CLIENTI_CAMPO_CF_ID'),
        telefono: opt(env, 'CLICKUP_CLIENTI_CAMPO_TELEFONO_ID'),
        business: opt(env, 'CLICKUP_CLIENTI_CAMPO_BUSINESS_ID'),
      },
    };
  }

  // Ticketing (#126): stesse liste del workspace reale per default, sovrascrivibili dalle Variabili; senza ClickUp resta spento.
  if (cfg.clickup) {
    cfg.ticketing = { listaTicket: opt(env, 'CLICKUP_LIST_ID_TICKET') ?? LISTA_TICKET_DEFAULT, listaPacchetti: opt(env, 'CLICKUP_LIST_ID_PACCHETTI') ?? LISTA_PACCHETTI_DEFAULT };
  }

  // Pipeline CRM (#143): stesse liste del workspace reale per default, sovrascrivibili dalle Variabili; senza ClickUp resta spenta.
  if (cfg.clickup) {
    cfg.pipelineCrm = { listaOutreach: opt(env, 'CLICKUP_LIST_ID_LEAD_OUTREACH') ?? LISTA_LEAD_OUTREACH_DEFAULT, listaPreclienti: opt(env, 'CLICKUP_LIST_ID_PRECLIENTI_B2B') ?? LISTA_PRECLIENTI_B2B_DEFAULT };
  }

  // Dashboard: tutte le variabili o nessuna. I segreti arrivano solo dall'ambiente e non vengono mai mostrati.
  const varDash = ['KEYCLOAK_ISSUER', 'KEYCLOAK_CLIENT_ID', 'KEYCLOAK_CLIENT_SECRET', 'DASHBOARD_SESSION_SECRET', 'DASHBOARD_URL_BASE'];
  const presenti = varDash.filter((k) => opt(env, k)).length;
  if (presenti > 0 && presenti < varDash.length) throw new Error(`dashboard configurata a metà: servono ${varDash.join(', ')}`);
  if (presenti === varDash.length) {
    const sessione = req(env, 'DASHBOARD_SESSION_SECRET');
    if (sessione.length < 32) throw new Error('segreto troppo corto (min 32 caratteri): DASHBOARD_SESSION_SECRET');
    const urlHttps = (k: string) => {
      const v = req(env, k).replace(/\/+$/, '');
      const https = /^https:\/\/[^\s/]+(\/\S*)?$/.test(v);
      const locale = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/.test(v);
      if (!https && !locale) throw new Error(`valore non valido: ${k} (serve un URL https)`);
      return v;
    };
    // MFA (#54.5): con Keycloak configurato un valore vuoto non vale "nessun controllo": l'avvio fallisce (#4). Assente = default.
    const acr = (env.KEYCLOAK_ACR_RICHIESTO ?? 'mfa').trim();
    if (!/^[A-Za-z0-9._:-]{1,64}$/.test(acr)) throw new Error('valore non valido o vuoto: KEYCLOAK_ACR_RICHIESTO');
    const amr = (env.KEYCLOAK_AMR_AMMESSI ?? 'otp,hwk,swk,webauthn').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (amr.length === 0 || amr.some((x) => !/^[a-z0-9._:-]{1,32}$/.test(x))) throw new Error('valore non valido o vuoto: KEYCLOAK_AMR_AMMESSI');
    cfg.dashboard = {
      issuer: urlHttps('KEYCLOAK_ISSUER'),
      clientId: req(env, 'KEYCLOAK_CLIENT_ID'),
      clientSecret: req(env, 'KEYCLOAK_CLIENT_SECRET'),
      sessionSecret: sessione,
      urlBase: urlHttps('DASHBOARD_URL_BASE'),
      claimBusiness: opt(env, 'KEYCLOAK_CLAIM_BUSINESS') ?? 'business',
      acrRichiesto: acr,
      amrAmmessi: [...new Set(amr)],
    };
    // Popup OTP (#213): facoltative e insieme. Mai un errore all'avvio; il client del popup non può essere quello del portale.
    const otpId = opt(env, 'KEYCLOAK_OTP_CLIENT_ID');
    const otpSegreto = opt(env, 'KEYCLOAK_OTP_CLIENT_SECRET');
    if (otpId && otpSegreto) {
      if (/^[A-Za-z0-9._-]{1,128}$/.test(otpId) && otpId !== cfg.dashboard.clientId) cfg.dashboard.otp = { clientId: otpId, clientSecret: otpSegreto };
      else cfg.dashboard.otpScartato = true;
    }
  }
  cfg.cifratura = leggiCifratura(env);
  Object.assign(cfg, leggiExport(env));
  return cfg;
}

const KID_MAX = 2 ** 31 - 1;
/**
 * Chiave principale (#157.4): se esiste il file (CIFRATURA_FILE, default /run/secrets/fatturazione/cifratura, src/chiave-file.ts) si legge da lì e le variabili
 * d'ambiente CIFRATURA_* si ignorano; altrimenti valgono le variabili (locale e prove). Con CIFRATURA_FILE impostato il file deve esserci.
 */
function leggiCifratura(env: Env): CifraturaConfig | undefined {
  const esplicito = opt(env, 'CIFRATURA_FILE');
  const percorso = esplicito ?? CIFRATURA_FILE_PREDEFINITO;
  const daFile = leggiFileChiavi(percorso, { obbligatorio: esplicito !== undefined });
  if (daFile) {
    const c = analizzaCifratura(daFile.lista, daFile.attiva);
    return { ...c, origine: 'file', file: percorso, envIgnorata: opt(env, 'CIFRATURA_CHIAVI') !== undefined || opt(env, 'CIFRATURA_KID_ATTIVO') !== undefined };
  }
  const lista = opt(env, 'CIFRATURA_CHIAVI');
  const attivaRaw = opt(env, 'CIFRATURA_KID_ATTIVO');
  if (lista === undefined && attivaRaw === undefined) return undefined;
  if (lista === undefined || attivaRaw === undefined) throw new Error('cifratura configurata a metà: servono CIFRATURA_CHIAVI e CIFRATURA_KID_ATTIVO');
  return { ...analizzaCifratura(lista, attivaRaw), origine: 'env' };
}

/**
 * CIFRATURA_CHIAVI="1:<base64>,2:<base64>" (ogni chiave: 32 byte casuali in base64) e CIFRATURA_KID_ATTIVO="2".
 * I messaggi d'errore non contengono mai i valori delle chiavi (solo la posizione della voce).
 * Per generare una chiave: `openssl rand -base64 32`.
 */
export function analizzaCifratura(lista: string, attivaRaw: string): CifraturaConfig {
  const chiavi = new Map<number, Buffer>();
  const viste = new Set<string>();
  lista
    .split(',')
    .map((x) => x.trim())
    .forEach((voce, i) => {
      const n = i + 1;
      const m = /^(0|[1-9]\d{0,9}):([A-Za-z0-9+/_-]{43}=?)$/.exec(voce);
      if (!m || Number(m[1]) > KID_MAX) throw new Error(`valore non valido: CIFRATURA_CHIAVI, voce ${n} (formato kid:base64 di 32 byte)`);
      const kid = Number(m[1]);
      if (chiavi.has(kid)) throw new Error(`valore non valido: CIFRATURA_CHIAVI, kid ripetuto alla voce ${n}`);
      const chiave = Buffer.from(m[2]!, 'base64');
      if (chiave.length !== 32) throw new Error(`valore non valido: CIFRATURA_CHIAVI, voce ${n} (servono 32 byte)`);
      // Una chiave casuale di 32 byte ha quasi sempre 29-32 byte distinti: con meno di 16 è un segnaposto o un valore ripetuto, non casuale.
      if (new Set(chiave).size < 16) throw new Error(`valore non valido: CIFRATURA_CHIAVI, voce ${n} (chiave non casuale: servono almeno 16 byte distinti)`);
      // Kid diversi con gli stessi byte: la rotazione non cambierebbe nulla. Il confronto è sui byte decodificati, non sul testo.
      const hex = chiave.toString('hex');
      if (viste.has(hex)) throw new Error(`valore non valido: CIFRATURA_CHIAVI, la voce ${n} ha la stessa chiave di un altro kid`);
      viste.add(hex);
      chiavi.set(kid, chiave);
    });
  if (!/^(0|[1-9]\d{0,9})$/.test(attivaRaw) || !chiavi.has(Number(attivaRaw))) throw new Error('valore non valido: CIFRATURA_KID_ATTIVO (deve essere uno dei kid di CIFRATURA_CHIAVI)');
  return { chiavi, attiva: Number(attivaRaw) };
}

/** Elenco di ciò che è attivo, senza valori: va bene per i log. */
export function riassuntoConfig(c: Config): Record<string, unknown> {
  return {
    pgHost: c.pg.host,
    pgSsl: c.pg.ssl,
    forzaBlocco: c.forzaBlocco,
    stripe: Boolean(c.stripe),
    gocardless: c.gocardless ? c.gocardless.trigger : false,
    stripeLivemode: c.stripe?.livemode ?? null,
    crm: c.crm ? { clienti: Boolean(c.crm.clientiListId) } : false,
    ticketing: Boolean(c.ticketing),
    pipelineCrm: Boolean(c.pipelineCrm),
    dashboard: Boolean(c.dashboard),
    cifratura: Boolean(c.cifratura),
    cifraturaOrigine: c.cifratura?.origine ?? null,
    clickup: Boolean(c.clickup),
    telegram: Boolean(c.telegram),
    email: Boolean(c.email),
    pagamentiTipo: c.pagamentiTipo ?? null,
    proforme: { attivo: c.proforme.attivo, liste: c.proforme.liste.length },
    fatture: { scanner: c.fatture.scannerAttivo },
    exportRegistro: c.exportRegistro ? (c.exportRegistro.keycloak ? true : 'senza_accessi') : c.exportIncompleto ? 'incompleto' : false,
  };
}

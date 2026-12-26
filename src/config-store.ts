// Impostazioni > Variabili (#54.1, #58 D7-D9): impostazioni non segrete nel DB in chiaro, segreti cifrati e di sola scrittura.
// Modello: SlaStore (src/sla.ts). Solo le chiavi del catalogo sono ammesse: nessuna chiave libera.
// Un segreto non si rilegge mai: l'API mostra solo "impostata il … da …"; leggiPerUso() serve al codice del servizio e non è esposto via API.
// Nessun valore (nemmeno cifrato) finisce nei messaggi d'errore, nei log o nell'audit.
import type pg from 'pg';
import { RE_BUCKET_B2, controlloUrlInterno, type Config } from './config.js';
import { scriviAudit } from './audit.js';
import { creaCifraturaRotabile, type Cifratura } from './cifratura.js';
import { inTransazione } from './db.js';
import { nomeVoce } from './variabili-guida.js';

export type CodiceErroreConfig = 400 | 404 | 409 | 503;
export class ErroreConfig extends Error {
  constructor(
    readonly codice: CodiceErroreConfig,
    messaggio: string,
  ) {
    super(messaggio);
    this.name = 'ErroreConfig';
  }
}

export type TipoVoce = 'testo' | 'intero' | 'booleano' | 'enum' | 'url';

export interface VoceCatalogo {
  chiave: string;
  descrizione: string;
  gruppo: string;
  segreto: boolean;
  tipo: TipoVoce;
  /** testo: lunghezza massima (default 500); segreti: lunghezza minima in `minLen` (default 8), massima 4096. */
  maxLen?: number;
  minLen?: number;
  /** intero: estremi inclusi. */
  min?: number;
  max?: number;
  /** enum: valori ammessi. */
  valori?: readonly string[];
  /** Controllo in più sul testo già verificato; restituisce il messaggio d'errore oppure undefined se va bene. Mai citare il valore. */
  controllo?: (v: string) => string | undefined;
}

// ------------------------------------------------------------------ catalogo

const RE_BUSINESS = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RE_ID_CLICKUP = /^[A-Za-z0-9_-]{1,64}$/;
const SENZA_CONTROLLO = /^[^\u0000-\u001f\u007f]*$/;

const businessCtl = (v: string) => (RE_BUSINESS.test(v) ? undefined : 'nome attività non valido (minuscole, cifre, punto, trattino)');
const idClickUp = (v: string) => (RE_ID_CLICKUP.test(v) ? undefined : 'identificatore non valido (lettere, cifre, - e _, max 64)');
const coppie = (re: RegExp, formato: string) => (v: string) => {
  const voci = v.split(',').map((x) => x.trim()).filter(Boolean);
  if (voci.length === 0 || voci.length > 50 || voci.some((x) => !re.test(x))) return `formato non valido (${formato}, separati da virgola)`;
  return undefined;
};

const controlloEmail = (x: string) => (/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(x) ? undefined : 'indirizzo email non valido');

const testo = (chiave: string, gruppo: string, descrizione: string, extra: Partial<VoceCatalogo> = {}): VoceCatalogo => ({ chiave, gruppo, descrizione, segreto: false, tipo: 'testo', ...extra });
const intero = (chiave: string, gruppo: string, descrizione: string, min: number, max: number): VoceCatalogo => ({ chiave, gruppo, descrizione, segreto: false, tipo: 'intero', min, max });
const segreto = (chiave: string, gruppo: string, descrizione: string, extra: Partial<VoceCatalogo> = {}): VoceCatalogo => ({ chiave, gruppo, descrizione, segreto: true, tipo: 'testo', ...extra });

// I campi della numerazione (Chiave documento, Anno, numero e casella di fattura e proforma) non sono nel catalogo: valgono solo da k8s/app.yaml, così
// si correggono anche a servizio bloccato. Un valore salvato in passato per quei nomi resta nel DB e non si legge.
const CAMPI_CLICKUP: [string, string][] = [
  ['CLICKUP_CAMPO_TOTALE_FATTURA_ID', 'Totale fattura'], ['CLICKUP_CAMPO_TOTALE_PROFORMA_ID', 'Totale proforma'],
  ['CLICKUP_CAMPO_DATA_DOCUMENTO_ID', 'Data documento'], ['CLICKUP_CAMPO_DATA_FATTURA_ID', 'Data fattura'],
  ['CLICKUP_CAMPO_EMAIL_ID', 'Email'], ['CLICKUP_CAMPO_RAGIONE_ID', 'Ragione sociale'], ['CLICKUP_CAMPO_PROGETTO_ID', 'Progetto'],
  ['CLICKUP_CAMPO_CLIENTE_ID', 'Cliente'], ['CLICKUP_CAMPO_PAGATA_ID', 'Pagata'], ['CLICKUP_CAMPO_DATA_INCASSO_ID', 'Data incasso'],
  ['CLICKUP_CAMPO_AREA_ID', 'Area'], ['CLICKUP_CAMPO_METODO_ID', 'Metodo'], ['CLICKUP_CAMPO_RATA_ID', 'Rata'],
  ['CLICKUP_CLIENTI_CAMPO_EMAIL_ID', 'Clienti: email'], ['CLICKUP_CLIENTI_CAMPO_PIVA_ID', 'Clienti: partita IVA'], ['CLICKUP_CLIENTI_CAMPO_CF_ID', 'Clienti: codice fiscale'],
  ['CLICKUP_CLIENTI_CAMPO_TELEFONO_ID', 'Clienti: telefono'], ['CLICKUP_CLIENTI_CAMPO_BUSINESS_ID', 'Clienti: attività'],
];

/**
 * Chiavi ammesse in Impostazioni > Variabili, con nome della variabile d'ambiente corrispondente (stessi nomi di src/config.ts).
 * Restano fuori di proposito le variabili di avvio, che servono prima che il DB sia raggiungibile o per proteggere il portale stesso:
 * PG_*, APP_PG_*, PORT, KEYCLOAK_* (quelle di login), DASHBOARD_*, N8N_TOKEN, OWNER_TOKEN, CIFRATURA_*, FORZA_BLOCCO, AVVIO_SENZA_CLICKUP.
 * Uniche eccezioni tra le KEYCLOAK_*: le tre KEYCLOAK_EVENTI_* del client di sola lettura per l'archivio su B2 (#156).
 * Nessuna variabile per i backend dei ticket né per la sincronizzazione del CRM: clienti e ticket stanno solo in ClickUp (#59, #67, #72).
 */
export function catalogoVariabili(): VoceCatalogo[] {
  const v: VoceCatalogo[] = [
    // Stripe
    segreto('STRIPE_API_KEY', 'Stripe', 'Chiave API di Stripe (di organizzazione, solo lettura se possibile)', { minLen: 16 }),
    segreto('STRIPE_WEBHOOK_SECRET', 'Stripe', 'Segreto di firma del webhook Stripe', { minLen: 8 }),
    { chiave: 'STRIPE_LIVEMODE', gruppo: 'Stripe', descrizione: 'Eventi di produzione (sì) o di prova (no)', segreto: false, tipo: 'booleano' },
    testo('STRIPE_BUSINESS_PREDEFINITO', 'Stripe', 'Attività di ripiego se l’account Stripe non è in mappa', { controllo: businessCtl, maxLen: 64 }),
    testo('STRIPE_BUSINESS_PER_ACCOUNT', 'Stripe', 'Mappa account Stripe → attività (acct_…=attività, separati da virgola)', { controllo: coppie(/^acct_[A-Za-z0-9]+=[a-z0-9][a-z0-9._-]{0,63}$/, 'acct_…=attività'), maxLen: 2000 }),
    { chiave: 'PAGAMENTI_TIPO_DOCUMENTO', gruppo: 'Pagamenti', descrizione: 'Documento generato dai pagamenti Stripe e GoCardless', segreto: false, tipo: 'enum', valori: ['fattura', 'proforma'] },
    // GoCardless
    segreto('GC_API_TOKEN', 'GoCardless', 'Token API di GoCardless'),
    segreto('GC_WEBHOOK_SECRET', 'GoCardless', 'Segreto di firma del webhook GoCardless'),
    { chiave: 'GC_TRIGGER_ACTION', gruppo: 'GoCardless', descrizione: 'Quando nasce la fattura (confirmed o paid_out)', segreto: false, tipo: 'enum', valori: ['confirmed', 'paid_out'] },
    { chiave: 'GC_API_URL', gruppo: 'GoCardless', descrizione: 'Indirizzo dell’API di GoCardless', segreto: false, tipo: 'url' },
    testo('GC_BUSINESS_PREDEFINITO', 'GoCardless', 'Attività servita da GoCardless', { controllo: businessCtl, maxLen: 64 }),
    // Telegram
    segreto('TELEGRAM_BOT_TOKEN', 'Telegram', 'Token del bot degli avvisi'),
    testo('TELEGRAM_CHAT_ID', 'Telegram', 'Chat degli avvisi', { maxLen: 40, controllo: (x) => (/^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/.test(x) ? undefined : 'identificativo di chat non valido') }),
    // ClickUp
    segreto('CLICKUP_TOKEN', 'ClickUp', 'Token API di ClickUp (limite 100 richieste al minuto condiviso)'),
    { chiave: 'CLICKUP_API_URL', gruppo: 'ClickUp', descrizione: 'Indirizzo dell’API di ClickUp', segreto: false, tipo: 'url' },
    intero('CLICKUP_RPM', 'ClickUp', 'Richieste al minuto usate dal servizio (mai oltre questo numero in qualunque 60 secondi)', 1, 10000),
    intero('CLICKUP_RAFFICA', 'ClickUp', 'Richieste ammesse in raffica, entro il limite al minuto', 1, 100),
    intero('CLICKUP_CACHE_TTL_SEC', 'ClickUp', 'Secondi di validità dei dati ClickUp tenuti in memoria (mai su disco)', 1, 3600),
    intero('CLICKUP_CACHE_MAX_VECCHIO_SEC', 'ClickUp', 'Secondi oltre i quali un dato in memoria non si usa più nemmeno se ClickUp non risponde', 1, 86400),
    intero('CLICKUP_CACHE_MAX_ELEMENTI', 'ClickUp', 'Numero massimo di elementi tenuti in memoria', 10, 1000000),
    intero('CLICKUP_CACHE_RICARICA_COMPLETA_SEC', 'ClickUp', 'Secondi tra una ricarica completa e l’altra dei dati in memoria', 10, 86400),
    testo('CLICKUP_LIST_ID_FATTURA', 'ClickUp', 'Lista delle fatture', { controllo: idClickUp, maxLen: 64 }),
    testo('CLICKUP_LIST_ID_PROFORMA', 'ClickUp', 'Lista delle proforme', { controllo: idClickUp, maxLen: 64 }),
    testo('CLICKUP_LIST_ID_CLIENTI', 'ClickUp', 'Lista dei clienti', { controllo: idClickUp, maxLen: 64 }),
    testo('CLICKUP_LIST_ID_TICKET', 'ClickUp', 'Lista dei ticket (cartella Assistenza); senza valore si usa quella del workspace reale', { controllo: idClickUp, maxLen: 64 }),
    testo('CLICKUP_LIST_ID_PACCHETTI', 'ClickUp', 'Lista dei pacchetti ore (cartella Assistenza); senza valore si usa quella del workspace reale', { controllo: idClickUp, maxLen: 64 }),
    testo('CLICKUP_LIST_ID_LEAD_OUTREACH', 'ClickUp', 'Lista Lead-Outreach del CRM (cartella CRM); senza valore si usa quella del workspace reale', { controllo: idClickUp, maxLen: 64 }),
    testo('CLICKUP_LIST_ID_PRECLIENTI_B2B', 'ClickUp', 'Lista pre-CLIENTI-B2B del CRM (cartella CRM); senza valore si usa quella del workspace reale', { controllo: idClickUp, maxLen: 64 }),
    ...CAMPI_CLICKUP.map(([k, nome]) => testo(k, 'ClickUp: campi', `Identificativo del campo «${nome}»`, { controllo: idClickUp, maxLen: 64 })),
    // Worker, riconciliazione
    intero('WORKER_INTERNI_SEC', 'Worker', 'Intervallo del worker sui documenti interni (secondi)', 30, 3600),
    intero('WORKER_ESTERNI_SEC', 'Worker', 'Intervallo del worker sui documenti esterni (secondi)', 60, 86400),
    intero('WORKER_ATTESA_CLICKUP_MIN', 'Worker', 'Minuti di attesa della task creata da n8n prima di crearla', 0, 1440),
    intero('RICONCILIAZIONE_ORA', 'Riconciliazione', 'Ora (Europe/Rome) della riconciliazione giornaliera', 0, 23),
    intero('RISERVATO_MAX_ORE', 'Riconciliazione', 'Ore massime di un numero riservato senza documento', 1, 720),
    // Flusso proforme (#103): interruttore; le liste dei progetti per attività si scelgono in Impostazioni > Proforme (#149, src/proforme-liste.ts); i campi si trovano per nome (#86)
    { chiave: 'PROFORME_FLUSSO_ATTIVO', gruppo: 'Proforme', descrizione: 'Acceso: ogni 5 minuti si cercano i progetti con la casella proforma e si avvisa su Telegram (spento di default)', segreto: false, tipo: 'booleano' },
    // Flusso fattura (#111.1): scanner delle task con la casella fattura vera (spento di default, come PROFORME_FLUSSO_ATTIVO)
    { chiave: 'FATTURE_SCANNER_ATTIVO', gruppo: 'Fatture', descrizione: 'Acceso: ogni 5 minuti si cercano in "proforme e fatture" le task con la casella fattura vera e senza numero di fattura, e il servizio assegna il numero (spento di default)', segreto: false, tipo: 'booleano' },
    testo('GOTENBERG_URL', 'Proforme', 'Indirizzo interno di Gotenberg, il servizio che crea il PDF delle proforme (solo indirizzi interni del cluster; default http://gotenberg:3000)', { controllo: controlloUrlInterno, maxLen: 200 }),
    // Email dei documenti via API HTTP di Brevo (#106, piano gratuito): chiave API (segreto, mai rileggibile), mittente e copia nascosta all'amministrazione
    segreto('BREVO_API_KEY', 'Email (Brevo)', 'Chiave API di Brevo per le email dei documenti', { minLen: 16 }),
    testo('EMAIL_MITTENTE', 'Email (Brevo)', 'Indirizzo da cui partono le email dei documenti (mittente verificato in Brevo)', { maxLen: 254, controllo: controlloEmail }),
    testo('EMAIL_BCC_AMMINISTRAZIONE', 'Email (Brevo)', 'Indirizzo in copia nascosta di ogni email dei documenti', { maxLen: 254, controllo: controlloEmail }),
    // Export del registro e degli accessi su B2 (#151, #156, #169): con le tre B2 parte il registro; con anche quelle di Keycloak partono gli accessi
    testo('B2_EXPORT_KEY_ID', 'Archivio su B2', 'keyID della chiave applicativa Backblaze B2 dell’archivio (limitata al solo bucket, senza deleteFiles)', { maxLen: 64, controllo: (x) => (/^[A-Za-z0-9]{10,64}$/.test(x) ? undefined : 'keyID non valido') }),
    segreto('B2_EXPORT_APP_KEY', 'Archivio su B2', 'applicationKey della chiave B2 dell’archivio', { minLen: 16 }),
    testo('B2_EXPORT_BUCKET', 'Archivio su B2', 'Nome del bucket B2 dell’archivio (con Object Lock compliance, conservazione di 12 mesi esatti)', { maxLen: 63, controllo: (x) => (RE_BUCKET_B2.test(x) ? undefined : 'nome del bucket non valido') }),
    testo('KEYCLOAK_EVENTI_URL', 'Archivio su B2', 'Indirizzo interno di Keycloak per leggere gli accessi (solo indirizzi interni del cluster)', { maxLen: 200, controllo: controlloUrlInterno }),
    testo('KEYCLOAK_EVENTI_CLIENT_ID', 'Archivio su B2', 'Client di sola lettura degli eventi (default gestione-lettura)', { maxLen: 128, controllo: (x) => (/^[A-Za-z0-9._-]+$/.test(x) ? undefined : 'identificativo del client non valido') }),
    segreto('KEYCLOAK_EVENTI_SECRET', 'Archivio su B2', 'Segreto del client di sola lettura degli eventi'),
  ];
  return v;
}

// ------------------------------------------------------------------ validazione

/** https; http solo dentro il cluster o su localhost; niente credenziali nell'URL (come config.ts per i backend). */
function controlloUrl(x: string): string | undefined {
  let u: URL;
  try {
    u = new URL(x);
  } catch {
    return 'indirizzo non valido';
  }
  const interno = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname.endsWith('.svc.cluster.local') || u.hostname.endsWith('.svc');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && interno)) return 'serve un indirizzo https (http solo dentro il cluster)';
  if (u.username || u.password) return 'niente credenziali nell’indirizzo';
  return undefined;
}

/**
 * Controlla e normalizza un valore per la voce. Lancia ErroreConfig(400) senza mai citare il valore.
 * Segreti: stringa, spazi ai lati tolti, niente caratteri di controllo.
 */
export function validaValore(voce: VoceCatalogo, valore: unknown): string | number | boolean {
  const errore = (m: string): never => {
    throw new ErroreConfig(400, `${nomeVoce(voce.chiave)}: ${m}`);
  };
  if (voce.segreto) {
    if (typeof valore !== 'string') return errore('il valore deve essere un testo');
    const s = valore.trim();
    const min = voce.minLen ?? 8;
    if (s.length < min) return errore(`valore troppo corto (almeno ${min} caratteri)`);
    if (s.length > 4096) return errore('valore troppo lungo (al massimo 4096 caratteri)');
    if (!SENZA_CONTROLLO.test(s)) return errore('il valore contiene caratteri non ammessi');
    return s;
  }
  switch (voce.tipo) {
    case 'booleano':
      return typeof valore === 'boolean' ? valore : errore('il valore deve essere sì o no');
    case 'intero': {
      if (typeof valore !== 'number' || !Number.isInteger(valore)) return errore('il valore deve essere un numero intero');
      if (valore < (voce.min ?? 0) || valore > (voce.max ?? Number.MAX_SAFE_INTEGER)) return errore(`il valore deve essere tra ${voce.min} e ${voce.max}`);
      return valore;
    }
    case 'enum':
      return typeof valore === 'string' && voce.valori?.includes(valore) ? valore : errore(`valori ammessi: ${voce.valori?.join(', ')}`);
    case 'url':
    case 'testo': {
      if (typeof valore !== 'string') return errore('il valore deve essere un testo');
      const s = valore.trim();
      if (s === '') return errore('il valore non può essere vuoto (usa «rimuovi»)');
      if (s.length > (voce.maxLen ?? 500)) return errore(`valore troppo lungo (al massimo ${voce.maxLen ?? 500} caratteri)`);
      if (!SENZA_CONTROLLO.test(s)) return errore('il valore contiene caratteri non ammessi');
      const c = voce.tipo === 'url' ? controlloUrl(s) : voce.controllo?.(s);
      if (c) return errore(c);
      return voce.tipo === 'url' ? s.replace(/\/+$/, '') : s;
    }
  }
}

// ------------------------------------------------------------------ store

/** Chi compie l'azione, per il registro (audit_log, src/audit.ts): `chi` = sub, `ruolo` = ruoli, `rete` = IP o rete di chi chiede (scriviAudit la riduce a /24 o /48, D12; mai l'IP intero nel DB). */
export interface Attore {
  chi: string;
  ruolo: string;
  rete: string | null;
}

export interface MetaSegreto {
  chiave: string;
  impostata_il: Date;
  /** Valore grezzo della colonna: `u:<sub>` (scrittura) o `r:<sub>` (revoca). Solo il prefisso decide lo stato; il nome mostrato è `da`. */
  impostata_da: string;
  kid: number;
  /** Chi ha agito: il sub (nessun nome nel DB, #76). Solo per la visualizzazione, mai per decidere lo stato. */
  da: string;
}

export interface ValoreImpostazione {
  valore: unknown;
  aggiornata_il: Date;
  aggiornata_da: string | null;
}

/**
 * Chi ha scritto, nelle colonne `impostata_da` / `aggiornato_da`: sempre un prefisso fisso più il SUB di Keycloak, mai nome o email
 * (che l'utente può scegliere e quindi falsificare): `u:<sub>` per le scritture, `r:<sub>` per le revoche. Lo stato "revocato" si deduce
 * SOLO dal prefisso `r:`. Si mostra il sub: nessun nome nel DB (#76).
 */
export const PREFISSO_SCRITTURA = 'u:';
export const PREFISSO_REVOCA = 'r:';
const daSub = (prefisso: string, sub: string) => `${prefisso}${sub}`;

/**
 * Marcatore del segreto revocato. Il DB non ha DELETE su `segreti` (migrazione 006) e il formato del valore è vincolato da un CHECK:
 * revocare = riscrivere la riga con la cifratura di questo marcatore (nuovo iv, kid attivo) e `impostata_da` = `r:<sub>` (PREFISSO_REVOCA).
 * Il valore precedente è così sovrascritto (restano solo le copie dei backup, illeggibili senza la chiave principale). Il marcatore
 * contiene un carattere NUL: i valori che passano da validaValore() non possono coincidere.
 */
export const MARCATORE_REVOCA = '\u0000revocata';

export type MotivoScarto = 'non_valido' | 'non_decifrabile' | 'cifratura_assente';
/** Esito di valoriAttivi(): valori pronti per caricaConfig e voci scartate (solo nome e motivo). */
export interface ValoriAttivi {
  valori: Record<string, string>;
  scartate: { chiave: string; motivo: MotivoScarto }[];
  /** Chiave -> istante (orologio del DB, ms) dell'ultima scrittura, rimozione o revoca. Mai valori. */
  versioni: Map<string, number>;
}

export interface OpzioniConfigStore {
  pool: pg.Pool;
  catalogo: VoceCatalogo[];
  /** Assente = chiave principale non configurata: ogni operazione sui segreti risponde 503 (fail closed, #4); le non segrete funzionano. */
  cifratura?: Cifratura;
  ttlMs?: number;
}

export class ConfigStore {
  private cache?: { valori: Map<string, ValoreImpostazione>; meta: Map<string, MetaSegreto>; versioni: Map<string, number>; scade: number };
  private readonly voci: Map<string, VoceCatalogo>;
  private readonly pool: pg.Pool;
  private readonly cifratura?: Cifratura;
  private readonly ttlMs: number;

  constructor(opz: OpzioniConfigStore) {
    this.pool = opz.pool;
    this.cifratura = opz.cifratura;
    this.ttlMs = opz.ttlMs ?? 5000;
    this.voci = new Map(opz.catalogo.map((x) => [x.chiave, x]));
  }

  /** false = chiave principale mancante: le impostazioni non segrete funzionano, ogni operazione sui segreti risponde 503. */
  get pronta(): boolean {
    return this.cifratura !== undefined;
  }
  /** La cifratura in uso (la stessa dei segreti), per la rotazione della chiave principale dal portale (#161). */
  get cifraturaInUso(): Cifratura | undefined {
    return this.cifratura;
  }
  get catalogo(): VoceCatalogo[] {
    return [...this.voci.values()];
  }
  voce(chiave: string): VoceCatalogo | undefined {
    return this.voci.get(chiave);
  }
  /** La voce del catalogo, oppure ErroreConfig(400) se la chiave non è ammessa. */
  private ammessa(chiave: string, segreto?: boolean): VoceCatalogo {
    const v = this.voci.get(chiave);
    if (!v) throw new ErroreConfig(400, 'chiave non ammessa');
    if (segreto !== undefined && v.segreto !== segreto) throw new ErroreConfig(400, `${nomeVoce(chiave)}: ${v.segreto ? 'è un segreto' : 'non è un segreto'}`);
    return v;
  }
  private serve(): Cifratura {
    if (!this.cifratura) throw new ErroreConfig(503, 'cifratura non configurata');
    return this.cifratura;
  }

  invalida() {
    this.cache = undefined;
  }

  private async carica() {
    if (this.cache && this.cache.scade > Date.now()) return this.cache;
    const nonSegrete = [...this.voci.values()].filter((v) => !v.segreto).map((v) => v.chiave);
    const segrete = [...this.voci.values()].filter((v) => v.segreto).map((v) => v.chiave);
    const [a, b] = await Promise.all([
      this.pool.query<{ chiave: string; valore: unknown; aggiornato_il: Date; da: string | null }>(
        `SELECT i.chiave, i.valore, i.aggiornato_il, substr(i.aggiornato_da, 3) AS da
           FROM impostazioni i WHERE i.chiave = ANY($1::text[])`,
        [nonSegrete],
      ),
      this.pool.query<MetaSegreto>(
        `SELECT m.chiave, m.kid, m.impostata_il, m.impostata_da, substr(m.impostata_da, 3) AS da
           FROM segreti_meta m WHERE m.chiave = ANY($1::text[])`,
        [segrete],
      ),
    ]);
    const valori = new Map<string, ValoreImpostazione>();
    // Un valore JSON null è "rimossa" (impostazioni non ha DELETE): equivale a non impostata.
    for (const r of a.rows) if (r.valore !== null) valori.set(r.chiave, { valore: r.valore, aggiornata_il: r.aggiornato_il, aggiornata_da: r.da });
    const meta = new Map(b.rows.map((r) => [r.chiave, r]));
    const versioni = new Map<string, number>([...a.rows.map((r) => [r.chiave, r.aggiornato_il.getTime()] as const), ...b.rows.map((r) => [r.chiave, r.impostata_il.getTime()] as const)]);
    this.cache = { valori, meta, versioni, scade: Date.now() + this.ttlMs };
    return this.cache;
  }

  /** Ultima scrittura di ogni chiave presente nel DB (anche rimossa o revocata), da confrontare con quella letta all'avvio (#206). */
  async versioni(): Promise<ReadonlyMap<string, number>> {
    return (await this.carica()).versioni;
  }

  // ---------------------------------------------------------------- impostazioni non segrete

  /** Valore salvato nel portale per una voce non segreta; undefined se non impostata. */
  async get(chiave: string): Promise<unknown> {
    this.ammessa(chiave, false);
    return (await this.carica()).valori.get(chiave)?.valore;
  }
  /** Come get, con chi e quando. */
  async dettaglio(chiave: string): Promise<ValoreImpostazione | undefined> {
    this.ammessa(chiave, false);
    return (await this.carica()).valori.get(chiave);
  }

  /** Salva il valore (controllato dal catalogo) e scrive l'audit nella stessa transazione. Restituisce il valore normalizzato. */
  async set(chiave: string, valore: unknown, attore: Attore): Promise<unknown> {
    const voce = this.ammessa(chiave, false);
    const v = validaValore(voce, valore);
    await inTransazione(this.pool, async (c) => {
      await c.query(
        `INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, aggiornato_il = now(), aggiornato_da = EXCLUDED.aggiornato_da`,
        [chiave, JSON.stringify(v), daSub(PREFISSO_SCRITTURA, attore.chi)],
      );
      await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: 'impostazione.modificata', oggetto: chiave, rete: attore.rete, dettagli: { tipo: 'impostazione' } });
    });
    this.invalida();
    return v;
  }

  /** "Rimuove" una voce non segreta: `impostazioni` non ha DELETE per l'app, quindi si scrive il JSON null (= non impostata, vale la variabile d'ambiente). */
  async rimuovi(chiave: string, attore: Attore): Promise<void> {
    this.ammessa(chiave, false);
    await inTransazione(this.pool, async (c) => {
      const r = await c.query(`UPDATE impostazioni SET valore = 'null'::jsonb, aggiornato_il = now(), aggiornato_da = $2 WHERE chiave = $1 AND valore <> 'null'::jsonb`, [chiave, daSub(PREFISSO_SCRITTURA, attore.chi)]);
      if (r.rowCount === 0) throw new ErroreConfig(404, `${nomeVoce(chiave)}: nessun valore da rimuovere`);
      await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: 'impostazione.rimossa', oggetto: chiave, rete: attore.rete, dettagli: { tipo: 'impostazione' } });
    });
    this.invalida();
  }

  // ---------------------------------------------------------------- segreti (sola scrittura)

  /** Cifra (AAD = 'segreti:'+chiave, kid attivo) e salva. Il valore non viene mai restituito né registrato. */
  async imposta(chiave: string, valore: unknown, attore: Attore): Promise<void> {
    const voce = this.ammessa(chiave, true);
    const cif = this.serve();
    const v = validaValore(voce, valore) as string;
    const cifrato = cif.cifra(v, `segreti:${chiave}`);
    const kid = cif.kidDi(cifrato); // il kid dichiarato nel testo cifrato, non `cif.attiva` riletto dopo: colonna e testo coincidono sempre (CHECK della 006)
    await inTransazione(this.pool, async (c) => {
      await c.query(
        `INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ($1, $2, $3, $4)
         ON CONFLICT (chiave) DO UPDATE SET valore_cifrato = EXCLUDED.valore_cifrato, kid = EXCLUDED.kid, impostata_il = now(), impostata_da = EXCLUDED.impostata_da`,
        [chiave, cifrato, kid, daSub(PREFISSO_SCRITTURA, attore.chi)],
      );
      await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: 'segreto.impostato', oggetto: chiave, rete: attore.rete, dettagli: { tipo: 'segreto', kid } });
    });
    this.invalida();
  }

  /** Revoca: vedi MARCATORE_REVOCA. 404 se non c'è un segreto attivo. */
  async revoca(chiave: string, attore: Attore): Promise<void> {
    this.ammessa(chiave, true);
    const cif = this.serve();
    const cifrato = cif.cifra(MARCATORE_REVOCA, `segreti:${chiave}`);
    const kid = cif.kidDi(cifrato);
    await inTransazione(this.pool, async (c) => {
      const r = await c.query(
        `UPDATE segreti SET valore_cifrato = $2, kid = $3, impostata_il = now(), impostata_da = $4 WHERE chiave = $1 AND left(impostata_da, 2) <> $5`,
        [chiave, cifrato, kid, daSub(PREFISSO_REVOCA, attore.chi), PREFISSO_REVOCA],
      );
      if (r.rowCount === 0) throw new ErroreConfig(404, `${nomeVoce(chiave)}: nessun segreto da revocare`);
      await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: 'segreto.revocato', oggetto: chiave, rete: attore.rete, dettagli: { tipo: 'segreto', kid } });
    });
    this.invalida();
  }

  /** Solo chiave, quando, da chi e kid, dalla vista segreti_meta: mai il valore. Le revocate hanno `revocata: true`. */
  async elenco(): Promise<(MetaSegreto & { revocata: boolean })[]> {
    const { meta } = await this.carica();
    return [...meta.values()]
      .map((m) => ({ ...m, revocata: m.impostata_da.startsWith(PREFISSO_REVOCA) }))
      .sort((x, y) => x.chiave.localeCompare(y.chiave));
  }
  async metaDi(chiave: string): Promise<(MetaSegreto & { revocata: boolean }) | undefined> {
    this.ammessa(chiave, true);
    return (await this.elenco()).find((m) => m.chiave === chiave);
  }

  /**
   * Il segreto in chiaro, SOLO per l'uso interno del servizio (mai esporlo via API, mai loggarlo). undefined se non impostato o revocato.
   * Se la chiave del kid con cui è stato cifrato manca, o l'AAD non coincide, lancia ErroreCifratura (messaggio fisso).
   */
  async leggiPerUso(chiave: string): Promise<string | undefined> {
    this.ammessa(chiave, true);
    const cif = this.serve();
    const r = await this.pool.query<{ valore_cifrato: string }>('SELECT valore_cifrato FROM segreti WHERE chiave = $1', [chiave]);
    const riga = r.rows[0];
    if (!riga) return undefined;
    const chiaro = cif.decifra(riga.valore_cifrato, `segreti:${chiave}`);
    return chiaro === MARCATORE_REVOCA ? undefined : chiaro;
  }

  /**
   * Valori del portale da applicare all'avvio (#91), letti SEMPRE dal DB (nessuna cache): chiave -> testo, nella forma delle variabili d'ambiente.
   * Una voce non segreta con JSON null, un segreto revocato o col marcatore di revoca valgono "non impostata" (vale l'ambiente) e non compaiono.
   * Un valore che non passa validaValore, un segreto che non si decifra o senza chiave di cifratura si SCARTA: compare in `scartate` con il solo nome
   * della chiave e il motivo, mai il valore. Il chiamante decide che farne (log, avviso).
   */
  async valoriAttivi(): Promise<ValoriAttivi> {
    const voci = [...this.voci.values()];
    const [a, b] = await Promise.all([
      this.pool.query<{ chiave: string; valore: unknown; quando: Date }>('SELECT chiave, valore, aggiornato_il AS quando FROM impostazioni WHERE chiave = ANY($1::text[])', [voci.filter((v) => !v.segreto).map((v) => v.chiave)]),
      this.pool.query<{ chiave: string; valore_cifrato: string; revocata: boolean; quando: Date }>(
        'SELECT chiave, valore_cifrato, impostata_il AS quando, left(impostata_da, 2) = $2 AS revocata FROM segreti WHERE chiave = ANY($1::text[])',
        [voci.filter((v) => v.segreto).map((v) => v.chiave), PREFISSO_REVOCA],
      ),
    ]);
    const valori: Record<string, string> = {};
    const scartate: ValoriAttivi['scartate'] = [];
    const accetta = (voce: VoceCatalogo, grezzo: unknown) => {
      try {
        valori[voce.chiave] = String(validaValore(voce, grezzo));
      } catch {
        scartate.push({ chiave: voce.chiave, motivo: 'non_valido' });
      }
    };
    for (const r of a.rows) {
      if (r.valore === null) continue;
      accetta(this.voci.get(r.chiave)!, r.valore);
    }
    for (const r of b.rows) {
      if (r.revocata) continue;
      const voce = this.voci.get(r.chiave)!;
      if (!this.cifratura) {
        scartate.push({ chiave: r.chiave, motivo: 'cifratura_assente' });
        continue;
      }
      let chiaro: string;
      try {
        chiaro = this.cifratura.decifra(r.valore_cifrato, `segreti:${r.chiave}`);
      } catch {
        scartate.push({ chiave: r.chiave, motivo: 'non_decifrabile' });
        continue;
      }
      if (chiaro === MARCATORE_REVOCA) continue;
      accetta(voce, chiaro);
    }
    scartate.sort((x, y) => x.chiave.localeCompare(y.chiave));
    return { valori, scartate, versioni: new Map([...a.rows, ...b.rows].map((r) => [r.chiave, r.quando.getTime()] as const)) };
  }
}

/** Store del servizio: cifratura dalla configurazione (assente = 503 sulle funzioni Variabili) e catalogo ricavato dalla configurazione. */
export function creaConfigStore(pool: pg.Pool, cfg: Pick<Config, 'cifratura'>): ConfigStore {
  return new ConfigStore({ pool, catalogo: catalogoVariabili(), cifratura: cfg.cifratura ? creaCifraturaRotabile(cfg.cifratura) : undefined });
}

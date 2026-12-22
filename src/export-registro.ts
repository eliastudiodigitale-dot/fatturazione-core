// Export orario su Backblaze B2 del registro operazioni (audit_log) e degli eventi Keycloak (#151, #156, #164, #169), in JSONL cifrato con catena di
// hash SHA-256. Stato nel DB (migrazione 011, tabella export_cursore). Senza variabili o senza la 011 l'export è spento e il servizio funziona (#170).
// Ordine di ogni file: preparato, annotato in `in_sospeso`, caricato, confermato (punto di ripresa, sequenza, hash e chiave in un solo UPDATE).
// Un file resta dentro il lock di un solo giro e nessuna transazione resta aperta durante il caricamento: l'emissione dei documenti non aspetta mai.
// Nel log, negli avvisi e in `ultimo_errore` solo codici: mai chiavi, token, indirizzi di upload, messaggi esterni o righe del registro.
import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { ErroreB2, creaB2, type ClienteB2 } from './b2.js';
import { analizzaFile, type Cifratura } from './cifratura.js';
import type { LavoriInVolo } from './ciclo-vita.js';
import type { Config } from './config.js';
import { LOCK_EXPORT } from './db.js';
import { ErroreKeycloak, creaKeycloakEventi, digestGruppo, type ClienteEventi, type FlussoEventi, type Gruppo } from './keycloak-eventi.js';
import type { Notificatore } from './notifiche.js';

export type Flusso = 'operazioni' | FlussoEventi;
export const FLUSSI: readonly Flusso[] = ['operazioni', 'accessi', 'accessi_admin'];
export const INTERVALLO_EXPORT_SEC = 300;
/** Ogni flusso si esporta quando è passato almeno questo tempo dall'ultimo successo. */
export const OGNI_MS = 3600_000;
/** Oltre questo tempo senza un export riuscito l'avviso diventa critico. */
export const RITARDO_CRITICO_MS = 24 * 3600_000;
/** Un evento copiato più vecchio di così, rispetto all'ultimo già esportato, è "in ritardo": si segnala. */
export const MARGINE_EVENTI_MS = 3600_000;
/** Si rileggono gli eventi fino a qui prima dell'ultimo esportato. Oltre, un evento in ritardo non viene visto. */
export const ORIZZONTE_EVENTI_MS = 24 * 3600_000;
/** Voci di `cursore_impronte`, soglia esclusa (il DB ne accetta circa 240 in 16 KB). */
export const MAX_IMPRONTE = 200;
/** Impostazioni (fuori dal catalogo delle Variabili) con la data della prima configurazione: del registro e degli accessi. */
export const CHIAVE_CONFIGURATO_DAL = 'export.configurato_dal';
export const CHIAVE_ACCESSI_DAL = 'export.accessi_configurati_dal';
/** Database e B2 non concordano: la catena non continua e lo stato nel database (chiavi comprese) non è affidabile. */
export const ERRORI_CATENA: string[] = ['db_ripristinato', 'b2_avanti', 'b2_diverso'];

// `cursore_impronte` contiene tre tipi di voce, tutte di 64 esadecimali (vincolo della 011):
//  - la soglia (48 zeri + ora): da quest'ora in poi le voci ricordano tutto ciò che è stato esportato;
//  - l'impronta SHA-256 di un singolo evento;
//  - il riassunto di un gruppo ("ffffffff" + ora iniziale + ora finale + quanti + impronta dell'insieme), quando i singoli non ci stanno tutti.
const RE_SOGLIA = /^0{48}[0-9a-f]{16}$/;
const soglia = (ms: number) => ms.toString(16).padStart(64, '0');
const RE_GRUPPO = /^f{8}([0-9a-f]{12})([0-9a-f]{12})([0-9a-f]{8})([0-9a-f]{24})$/;
const hex = (n: number, cifre: number) => n.toString(16).padStart(cifre, '0');

interface Voce {
  a: number;
  b: number;
  testo: string;
}

/**
 * Voci da ricordare per gli eventi già esportati. I più recenti restano uno per uno; gli altri, se non ci stanno, si riassumono per gruppi
 * di millisecondi interi. Nessun gruppo scavalca `confine`: oltre quell'ora possono esserci eventi non ancora esportati.
 */
function voci(eventi: { t: number; fp: string }[], confine: number): Voce[] {
  const perMs = new Map<number, string[]>();
  for (const x of [...eventi].sort((p, q) => p.t - q.t)) perMs.set(x.t, [...(perMs.get(x.t) ?? []), x.fp]);
  const ms = [...perMs];
  const singole = (da: number) => ms.slice(da).flatMap(([t, fps]) => fps.map((fp) => ({ a: t, b: t, testo: fp })));
  if (eventi.length <= MAX_IMPRONTE) return singole(0);

  let primoSingolo = ms.length;
  let n = 0;
  while (primoSingolo > 0 && n + ms[primoSingolo - 1]![1].length <= MAX_IMPRONTE / 2) n += ms[--primoSingolo]![1].length;
  const perGruppo = Math.ceil((eventi.length - n) / (MAX_IMPRONTE / 2 - 5));
  const out: Voce[] = [];
  let a = 0;
  let fps: string[] = [];
  for (let i = 0; i < primoSingolo; i++) {
    const [t, del] = ms[i]!;
    if (fps.length === 0) a = t;
    fps = fps.concat(del);
    const prossimo = ms[i + 1]?.[0];
    if (i === primoSingolo - 1 || fps.length >= perGruppo || (t <= confine && prossimo! > confine)) {
      out.push({ a, b: t, testo: `ffffffff${hex(a, 12)}${hex(t, 12)}${hex(fps.length, 8)}${digestGruppo(fps)}` });
      fps = [];
    }
  }
  return out.concat(singole(primoSingolo));
}

export class ErroreExport extends Error {
  constructor(readonly codice: 'db_ripristinato' | 'b2_avanti' | 'b2_diverso' | 'conferma_non_riuscita' | 'registro_bloccato') {
    super(codice);
    this.name = 'ErroreExport';
  }
}

interface Cursori {
  cursore_txid?: string;
  cursore_id?: string;
  cursore_ms?: number;
  cursore_impronte?: string[];
}
interface Sospeso {
  sequenza: number;
  nome: string;
  hash: string;
  sha1: string;
  kid: number;
  cursori: Cursori;
}
interface Riga {
  flusso: Flusso;
  sequenza: string;
  ultimo_hash: string | null;
  cursore_txid: string | null;
  cursore_id: string | null;
  cursore_ms: string | null;
  cursore_impronte: string[];
  ultimo_successo: Date | null;
  ultimo_tentativo: Date | null;
  ultimo_errore: string | null;
  in_sospeso: Sospeso | null;
}
interface Lotto {
  righe: string[];
  da: string;
  a: string;
  cursori: Cursori;
  altri: boolean;
  /** Eventi copiati più vecchi del margine (arrivati in Keycloak in ritardo). */
  oltreMargine?: number;
}

export interface EsitoFlusso {
  esito: 'non_configurato' | 'non_dovuto' | 'ok' | 'errore';
  file: number;
  righe: number;
  codice?: string;
  oltre_margine?: number;
}
export interface EsitoGiroExport {
  stato: 'spento' | 'senza_011' | 'occupato' | 'errore' | 'ok';
  flussi?: Record<Flusso, EsitoFlusso>;
}
export interface StatoExport {
  attivo: boolean;
  motivo?: 'non_configurato' | 'configurazione_incompleta' | 'migrazione_011_mancante';
  /** Solo nomi di variabili. */
  mancanti: string[];
  /** Con il registro attivo, nomi di ciò che manca per esportare anche gli accessi. */
  accessi_mancanti: string[];
  flussi: {
    flusso: Flusso;
    configurato: boolean;
    sequenza: number;
    ultimo_successo: string | null;
    ultimo_tentativo: string | null;
    ultimo_errore: string | null;
    file_in_sospeso: boolean;
    in_ritardo: boolean;
    /** Eventi in ritardo oltre il margine copiati da quando il processo è partito. */
    eventi_oltre_margine: number;
  }[];
}

export interface DepsExport {
  pool: pg.Pool;
  cfg: Pick<Config, 'exportRegistro' | 'exportIncompleto' | 'exportAccessiMancanti'>;
  /** La cifratura in uso (con il kid attivo scelto dal portale). Assente = export spento. */
  cifratura?: Cifratura;
  notif: Notificatore;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  lavori?: LavoriInVolo;
  fetchFn?: typeof fetch;
  ora?: () => Date;
  /** Tetti di un file e di un giro (default: 2000 righe e 4 MB per file, 5000 eventi letti, 20 file per flusso). */
  limiti?: { righe?: number; byte?: number; eventi?: number; file?: number; pagina?: number };
}

export interface ExportRegistro {
  /** Un giro. Non lancia mai. `forza` ("Prova ora") esporta anche se non è passata un'ora. */
  giro(o?: { forza?: boolean }): Promise<EsitoGiroExport>;
  stato(): Promise<StatoExport>;
  /** Arresto del servizio: si ferma dopo il file in corso. */
  ferma(): void;
}

const codicePg = (e: unknown): string | undefined => (e as { code?: string })?.code;
/** Tabella, colonna o funzione che non c'è: la migrazione 011 non è applicata. */
export const manca011 = (e: unknown): boolean => ['42P01', '42703', '42883'].includes(codicePg(e) ?? '');

function codiceDi(e: unknown): string {
  if (e instanceof ErroreB2 || e instanceof ErroreKeycloak || e instanceof ErroreExport) return e.codice;
  if ((e as Error)?.message?.includes('oltre le transazioni concluse')) return 'cursore_oltre_transazioni';
  const pgc = codicePg(e);
  return typeof pgc === 'string' && /^[A-Za-z0-9]{5}$/.test(pgc) ? `db_${pgc.toLowerCase()}` : 'errore_interno';
}

export function creaExportRegistro(d: DepsExport): ExportRegistro {
  const { pool, notif, log } = d;
  const ora = d.ora ?? (() => new Date());
  const lim = { righe: 2000, byte: 4 * 1024 * 1024, eventi: 5000, file: 20, ...d.limiti };
  const conf = d.cfg.exportRegistro;
  const cif = d.cifratura;
  const attivo = Boolean(conf && cif);
  const mancanti = [...(d.cfg.exportIncompleto ?? []), ...(conf && !cif ? ['CIFRATURA_CHIAVI'] : [])];
  const b2: ClienteB2 | undefined = attivo ? creaB2({ ...conf!.b2, fetchFn: d.fetchFn, ora: () => ora().getTime() }) : undefined;
  const kc: ClienteEventi | undefined = attivo && conf!.keycloak ? creaKeycloakEventi(conf!.keycloak, { fetchFn: d.fetchFn, ora: () => ora().getTime(), pagina: d.limiti?.pagina }) : undefined;
  const accessiMancanti = attivo && !kc ? (d.cfg.exportAccessiMancanti ?? []) : [];
  /** Con l'export acceso, gli accessi si esportano solo se c'è Keycloak. */
  const configurato = (f: Flusso) => attivo && (f === 'operazioni' || Boolean(kc));
  const chiaveDal = (f: Flusso) => (f === 'operazioni' ? CHIAVE_CONFIGURATO_DAL : CHIAVE_ACCESSI_DAL);
  const oltreMargine = new Map<Flusso, number>();

  /** Flussi già confrontati con l'ultimo file su B2 da quando il processo è partito. */
  const confrontati = new Set<Flusso>();
  /** Flussi con altro da esportare: non aspettano l'ora. */
  const arretrati = new Set<Flusso>();
  const segnalati = new Set<string>();
  let nonPrimaDi = 0;
  let fermato = false;
  let inCorso = false;

  /** Avviso di stato (spento, senza 011): una volta per processo. */
  function unaVolta(codice: string, dettagli: Record<string, string | null> = {}): void {
    if (segnalati.has(codice)) return;
    segnalati.add(codice);
    notif.anomalia(codice, dettagli);
  }

  const leggiStato = async (): Promise<Map<Flusso, Riga>> => {
    const r = await pool.query<Riga>(
      `SELECT flusso, sequenza, ultimo_hash, cursore_txid::text AS cursore_txid, cursore_id, cursore_ms, cursore_impronte,
              ultimo_successo, ultimo_tentativo, ultimo_errore, in_sospeso FROM export_cursore`,
    );
    return new Map(r.rows.map((x) => [x.flusso, x]));
  };
  const rigaDi = async (flusso: Flusso) => (await leggiStato()).get(flusso)!;

  async function segnaConfigurato(chiave: string): Promise<void> {
    await pool.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, 'servizio:export') ON CONFLICT (chiave) DO NOTHING`, [chiave, JSON.stringify(ora().toISOString())]);
  }
  async function configuratoDal(): Promise<Map<string, Date>> {
    const r = await pool.query<{ chiave: string; valore: unknown }>('SELECT chiave, valore FROM impostazioni WHERE chiave = ANY($1)', [[CHIAVE_CONFIGURATO_DAL, CHIAVE_ACCESSI_DAL]]);
    return new Map(r.rows.flatMap((x) => (typeof x.valore === 'string' && !Number.isNaN(Date.parse(x.valore)) ? [[x.chiave, new Date(x.valore)] as const] : [])));
  }

  /** Mai per un flusso mai configurato, né per gli accessi se il registro va e Keycloak non è impostato. */
  const inRitardo = (r: Riga, dal: Map<string, Date>): boolean => {
    const inizio = dal.get(chiaveDal(r.flusso));
    if (!inizio || (attivo && !configurato(r.flusso))) return false;
    return ora().getTime() - (r.ultimo_successo ?? inizio).getTime() > RITARDO_CRITICO_MS;
  };
  async function controllaRitardo(): Promise<void> {
    const dal = await configuratoDal();
    if (dal.size === 0) return;
    const stati = await leggiStato();
    for (const f of FLUSSI) if (inRitardo(stati.get(f)!, dal)) notif.anomalia('export_in_ritardo', { tipo: f });
  }

  async function successo(flusso: Flusso): Promise<void> {
    const t = ora();
    await pool.query('UPDATE export_cursore SET ultimo_successo = $2, ultimo_tentativo = $2, ultimo_errore = NULL WHERE flusso = $1', [flusso, t]);
  }

  async function registraErrore(flusso: Flusso, e: unknown): Promise<string> {
    const codice = codiceDi(e);
    arretrati.delete(flusso);
    if (e instanceof ErroreB2 && e.riprovaTraS) nonPrimaDi = Math.max(nonPrimaDi, ora().getTime() + e.riprovaTraS * 1000);
    log.warn({ evento: 'export_fallito', flusso, codice }, 'export del registro non riuscito');
    // Un errore di catena resta annotato anche se dopo ne capita un altro: si toglie solo con un export riuscito (la pagina Sicurezza lo legge).
    await pool
      .query('UPDATE export_cursore SET ultimo_tentativo = $2, ultimo_errore = CASE WHEN ultimo_errore = ANY($4::text[]) AND NOT $3::text = ANY($4::text[]) THEN ultimo_errore ELSE $3::text END WHERE flusso = $1', [flusso, ora(), codice, ERRORI_CATENA])
      .catch(() => undefined);
    const avviso = ERRORI_CATENA.includes(codice)
      ? 'export_database_ripristinato'
      : codice === 'keycloak_admin_rifiutato'
        ? 'export_keycloak_rifiutato'
        : codice === 'registro_bloccato'
          ? 'export_registro_bloccato'
          : 'export_fallito';
    notif.anomalia(avviso, { tipo: flusso, codice });
    return codice;
  }

  /** Un solo UPDATE: punto di ripresa, sequenza, hash, chiave usata, esito e file in sospeso svuotato. */
  async function conferma(flusso: Flusso, p: Sospeso): Promise<void> {
    const t = ora();
    const c = p.cursori;
    const r = await pool.query(
      `UPDATE export_cursore SET sequenza = $2, ultimo_hash = $3, cursore_txid = $4::xid8, cursore_id = $5, cursore_ms = $6, cursore_impronte = $7::jsonb,
              chiavi = chiavi || jsonb_build_object($8::text, $9::text), ultimo_successo = $10, ultimo_tentativo = $10, ultimo_errore = NULL, in_sospeso = NULL
        WHERE flusso = $1 AND sequenza = $2::bigint - 1`,
      [flusso, p.sequenza, p.hash, c.cursore_txid ?? null, c.cursore_id ?? null, c.cursore_ms ?? null, JSON.stringify(c.cursore_impronte ?? []), String(p.kid), t.toISOString(), t],
    );
    if (r.rowCount !== 1) throw new ErroreExport('conferma_non_riuscita');
  }

  /** Dopo un riavvio o un errore: il file annotato è arrivato su B2? Allora si conferma, altrimenti si ricrea. */
  async function recupera(r: Riga): Promise<void> {
    const p = r.in_sospeso!;
    if (p.sequenza === Number(r.sequenza) + 1) {
      const trovato = await b2!.trova(p.nome);
      if (trovato && trovato.sha1 === p.sha1) return conferma(r.flusso, p);
    }
    await pool.query('UPDATE export_cursore SET in_sospeso = NULL WHERE flusso = $1', [r.flusso]);
  }

  /** B2 più avanti del DB, o con un ultimo file diverso, vuol dire DB ripristinato: non si biforca la catena. */
  async function confronta(r: Riga): Promise<void> {
    const file = (await b2!.ultimiFile(`registro/${r.flusso}/`)).flatMap((n) => {
      const m = /\/(\d{10})-([0-9a-f]{16})\.jsonl\.enc$/.exec(n);
      return m ? [{ sequenza: Number(m[1]), hash: m[2]! }] : [];
    });
    const seq = Number(r.sequenza);
    if (file.some((x) => x.sequenza > seq)) throw new ErroreExport('b2_avanti');
    const stessi = file.filter((x) => x.sequenza === seq);
    if (seq > 0 && stessi.length > 0 && !stessi.some((x) => x.hash === r.ultimo_hash!.slice(0, 16))) throw new ErroreExport('b2_diverso');
  }

  async function lottoOperazioni(r: Riga): Promise<Lotto> {
    // L'alias non deve chiamarsi "txid": ORDER BY prenderebbe il testo, dove '1000' viene prima di '999', e le righe saltate non uscirebbero più.
    const q = await pool.query<{ id: string; quando: Date; txid_testo: string }>(
      `SELECT id, quando, chi, ruolo, azione, oggetto, business, dettagli, rete::text AS rete, txid::text AS txid_testo FROM audit_log
        WHERE audit_log.txid < pg_snapshot_xmin(pg_current_snapshot()) AND (audit_log.txid, audit_log.id) > ($1::xid8, $2::bigint)
        ORDER BY audit_log.txid, audit_log.id LIMIT $3`,
      [r.cursore_txid ?? '0', r.cursore_id ?? '0', lim.righe + 1],
    );
    const righe: string[] = [];
    const tempi: string[] = [];
    let byte = 0;
    let ultima: { id: string; txid: string } | undefined;
    for (const { txid_testo, ...riga } of q.rows) {
      const x = { ...riga, txid: txid_testo };
      const s = JSON.stringify(x);
      if (righe.length >= lim.righe || (righe.length > 0 && byte + s.length > lim.byte)) break;
      righe.push(s);
      byte += Buffer.byteLength(s) + 1;
      tempi.push(x.quando.toISOString());
      ultima = x;
    }
    tempi.sort();
    return { righe, da: tempi[0] ?? '', a: tempi.at(-1) ?? '', cursori: ultima ? { cursore_txid: ultima.txid, cursore_id: ultima.id } : {}, altri: q.rows.length > righe.length };
  }

  async function lottoEventi(r: Riga & { flusso: FlussoEventi }): Promise<Lotto> {
    const cursore = r.cursore_ms === null ? 0 : Number(r.cursore_ms);
    const prima = r.cursore_impronte[0];
    const da = prima && RE_SOGLIA.test(prima) ? parseInt(prima.slice(48), 16) : Math.max(0, cursore - ORIZZONTE_EVENTI_MS);
    const noti = new Set<string>();
    const gruppi: Gruppo[] = [];
    for (const x of r.cursore_impronte) {
      const g = RE_GRUPPO.exec(x);
      if (g) gruppi.push({ a: parseInt(g[1]!, 16), b: parseInt(g[2]!, 16), n: parseInt(g[3]!, 16), digest: g[4]! });
      else if (!RE_SOGLIA.test(x)) noti.add(x);
    }
    const letti = await kc!.leggi(r.flusso, { da, cursore, noti, gruppi, max: lim.eventi, primaDi: cursore > 0 ? cursore - MARGINE_EVENTI_MS : 0 });
    if (letti.nuovi.length === 0) return { righe: [], da: '', a: '', cursori: {}, altri: false };
    const piuRecente = letti.nuovi.at(-1)!.t;
    const ultimo = Math.max(cursore, piuRecente);
    // Finché resta un arretrato più vecchio del punto di ripresa, la finestra non si accorcia.
    const arretrato = letti.altri && piuRecente < cursore;
    const inizio = arretrato ? da : Math.max(da, ultimo - ORIZZONTE_EVENTI_MS);
    const tenute = voci([...letti.visti, ...letti.nuovi], letti.altri ? piuRecente : Infinity).filter((x) => x.b >= inizio);
    const daNuovo = Math.min(inizio, ...tenute.map((x) => x.a));
    return {
      righe: letti.nuovi.map((x) => JSON.stringify(x.riga)),
      da: new Date(letti.nuovi[0]!.t).toISOString(),
      a: new Date(piuRecente).toISOString(),
      cursori: { cursore_ms: ultimo, cursore_impronte: [soglia(daNuovo), ...tenute.map((x) => x.testo)] },
      altri: letti.altri,
      oltreMargine: letti.inRitardo,
    };
  }

  async function scrivi(r: Riga, lotto: Lotto): Promise<void> {
    const sequenza = Number(r.sequenza) + 1;
    const file = cif!.cifraFile({ flusso: r.flusso, sequenza, precedente: r.ultimo_hash, righe: lotto.righe.length, da: lotto.da, a: lotto.a }, Buffer.from(`${lotto.righe.join('\n')}\n`, 'utf8'));
    const hash = createHash('sha256').update(file).digest('hex');
    const t = ora().toISOString();
    const p: Sospeso = {
      sequenza,
      nome: `registro/${r.flusso}/${t.slice(0, 4)}/${t.slice(5, 7)}/${String(sequenza).padStart(10, '0')}-${hash.slice(0, 16)}.jsonl.enc`,
      hash,
      sha1: createHash('sha1').update(file).digest('hex'),
      kid: analizzaFile(file).intestazione.kid,
      cursori: lotto.cursori,
    };
    await pool.query('UPDATE export_cursore SET in_sospeso = $2::jsonb, ultimo_tentativo = $3 WHERE flusso = $1', [r.flusso, JSON.stringify(p), ora()]);
    await b2!.carica(p.nome, file, p.sha1);
    await conferma(r.flusso, p);
  }

  async function esporta(flusso: Flusso, esito: EsitoFlusso): Promise<void> {
    if (flusso === 'operazioni') {
      const q = await pool.query(`SELECT 1 FROM export_cursore WHERE flusso = 'operazioni' AND cursore_txid >= pg_snapshot_xmax(pg_current_snapshot())`);
      if (q.rowCount) throw new ErroreExport('db_ripristinato');
    }
    let r = await rigaDi(flusso);
    if (r.in_sospeso) {
      await recupera(r);
      r = await rigaDi(flusso);
    }
    if (!confrontati.has(flusso)) {
      await confronta(r);
      confrontati.add(flusso);
    }
    let altri = false;
    while (esito.file < lim.file && !fermato) {
      const lotto = r.flusso === 'operazioni' ? await lottoOperazioni(r) : await lottoEventi(r as Riga & { flusso: FlussoEventi });
      altri = lotto.altri;
      if (lotto.righe.length === 0) break;
      await scrivi(r, lotto);
      esito.file++;
      esito.righe += lotto.righe.length;
      if (lotto.oltreMargine) {
        esito.oltre_margine = (esito.oltre_margine ?? 0) + lotto.oltreMargine;
        oltreMargine.set(flusso, (oltreMargine.get(flusso) ?? 0) + lotto.oltreMargine);
        log.warn({ evento: 'export_eventi_in_ritardo', flusso, quanti: lotto.oltreMargine }, 'eventi arrivati oltre il margine, copiati');
        notif.anomalia('export_eventi_in_ritardo', { tipo: flusso });
      }
      if (!altri) break;
      r = await rigaDi(flusso);
    }
    if (altri) arretrati.add(flusso);
    else arretrati.delete(flusso);
    // Fermato dall'arresto: se non si è letto nulla non si sa se c'era qualcosa da copiare, quindi nessun successo e l'errore di prima resta.
    if (flusso === 'operazioni' && !altri && !fermato) await controllaBlocco();
    if (esito.file === 0 && !altri && !fermato) await successo(flusso);
  }

  /** Una riga non ancora copiata da oltre 24 ore vuol dire che una transazione rimasta aperta trattiene tutto: non è un successo. */
  async function controllaBlocco(): Promise<void> {
    const r = await rigaDi('operazioni');
    const q = await pool.query<{ piu_vecchia: Date | null }>('SELECT min(quando) AS piu_vecchia FROM audit_log WHERE (txid, id) > ($1::xid8, $2::bigint)', [r.cursore_txid ?? '0', r.cursore_id ?? '0']);
    const t = q.rows[0]?.piu_vecchia;
    if (t && ora().getTime() - t.getTime() > RITARDO_CRITICO_MS) throw new ErroreExport('registro_bloccato');
  }

  /** Dopo l'export delle operazioni si tolgono dal DB le righe di oltre 30 giorni già copiate (funzione della 011), a lotti. */
  async function pulisci(): Promise<void> {
    try {
      for (let i = 0; i < 20; i++) {
        const r = await pool.query<{ n: number }>('SELECT pulisci_audit_log($1) AS n', [1000]);
        if ((r.rows[0]?.n ?? 0) < 1000) return;
      }
    } catch (e) {
      log.warn({ evento: 'export_pulizia_fallita', codice: codiceDi(e) }, 'pulizia del registro non riuscita');
    }
  }

  async function lavora(forza: boolean): Promise<EsitoGiroExport> {
    if (!attivo) {
      if (mancanti.length > 0) unaVolta('export_config_incompleta', { dettaglio: `mancanti o non valide: ${mancanti.join(', ')}` });
      else unaVolta('export_non_configurato');
      // Se l'export era completo e poi è stato tolto, la regola delle 24 ore vale ancora.
      await controllaRitardo().catch(() => undefined);
      return { stato: 'spento' };
    }
    const lock = await pool.connect();
    let preso = false;
    try {
      preso = Boolean((await lock.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_EXPORT])).rows[0]?.ok);
      if (!preso) return { stato: 'occupato' };
      let stati: Map<Flusso, Riga>;
      try {
        stati = await leggiStato();
      } catch (e) {
        if (!manca011(e)) throw e;
        unaVolta('export_senza_011');
        return { stato: 'senza_011' };
      }
      await segnaConfigurato(CHIAVE_CONFIGURATO_DAL);
      if (kc) await segnaConfigurato(CHIAVE_ACCESSI_DAL);
      else unaVolta('export_accessi_non_configurati', { dettaglio: `mancanti o non valide: ${accessiMancanti.join(', ')}` });
      const flussi = Object.fromEntries(FLUSSI.map((f) => [f, { esito: configurato(f) ? 'non_dovuto' : 'non_configurato', file: 0, righe: 0 }])) as Record<Flusso, EsitoFlusso>;
      const dovuti = FLUSSI.filter(configurato).filter((f) => {
        const u = stati.get(f)!.ultimo_successo;
        return forza || arretrati.has(f) || !u || ora().getTime() - u.getTime() >= OGNI_MS;
      });
      if (dovuti.length > 0 && (forza || ora().getTime() >= nonPrimaDi)) {
        const fallito = async (f: Flusso, e: unknown) => {
          flussi[f].esito = 'errore';
          flussi[f].codice = await registraErrore(f, e);
        };
        let bloccato: { e: unknown } | undefined;
        try {
          await b2!.controlla();
        } catch (e) {
          bloccato = { e };
        }
        for (const f of dovuti) {
          if (fermato) break;
          if (bloccato) {
            await fallito(f, bloccato.e);
            continue;
          }
          try {
            await esporta(f, flussi[f]);
            flussi[f].esito = 'ok';
          } catch (e) {
            await fallito(f, e);
          }
        }
        if (flussi.operazioni.esito === 'ok') await pulisci();
      }
      await controllaRitardo();
      return { stato: 'ok', flussi };
    } finally {
      // Se lo sblocco fallisce la connessione si chiude: rimessa nel pool terrebbe il lock e l'export non ripartirebbe più.
      let chiudi = false;
      if (preso) await lock.query('SELECT pg_advisory_unlock($1)', [LOCK_EXPORT]).catch(() => void (chiudi = true));
      lock.release(chiudi);
    }
  }

  return {
    ferma: () => void (fermato = true),

    giro(o = {}) {
      if (inCorso) return Promise.resolve({ stato: 'occupato' });
      inCorso = true;
      const p = lavora(o.forza === true)
        .catch((e): EsitoGiroExport => {
          log.error({ evento: 'export_giro_fallito', codice: codiceDi(e) }, 'export del registro: giro non riuscito');
          return { stato: 'errore' };
        })
        .finally(() => (inCorso = false));
      d.lavori?.traccia(p);
      return p;
    },

    async stato() {
      const base: StatoExport = { attivo, mancanti, accessi_mancanti: accessiMancanti, flussi: [],...(attivo ? {} : { motivo: mancanti.length > 0 ? ('configurazione_incompleta' as const) : ('non_configurato' as const) }) };
      try {
        const stati = await leggiStato();
        const dal = await configuratoDal();
        base.flussi = FLUSSI.map((f) => {
          const r = stati.get(f)!;
          return {
            flusso: f,
            configurato: configurato(f),
            eventi_oltre_margine: oltreMargine.get(f) ?? 0,
            sequenza: Number(r.sequenza),
            ultimo_successo: r.ultimo_successo?.toISOString() ?? null,
            ultimo_tentativo: r.ultimo_tentativo?.toISOString() ?? null,
            ultimo_errore: r.ultimo_errore,
            file_in_sospeso: r.in_sospeso !== null,
            in_ritardo: inRitardo(r, dal),
          };
        });
      } catch (e) {
        if (!manca011(e)) throw e;
        return { ...base, attivo: false, motivo: base.motivo ?? 'migrazione_011_mancante' };
      }
      return base;
    },
  };
}

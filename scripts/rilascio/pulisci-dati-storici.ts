#!/usr/bin/env tsx
// Toglie dal DB i dati storici di persone e aziende rimasti PRIMA della pulizia S2: cliente, righe, note, rif_proforma e nome del progetto nel payload
// dei documenti, e il contenuto (raw) degli eventi Stripe/GoCardless già elaborati (decisioni #59, #63.6 e #63.7, #74, #82, #85, #97).
// Lo lancia ELIA dal Mac, di norma tramite scripts/rilascio/pulisci-dati-storici.sh. Guida: docs/rilascio-storico.md.
//
// Modi:
//  - (default) ANTEPRIMA: solo SELECT. Conta i documenti con dati nel payload e gli eventi con raw non vuoto, verifica che ogni documento sia già abbinato a
//    una task ClickUp (clickup_task_id presente: i dati vivono lì, #63.6) e stampa i grant del ruolo con cui è connesso;
//  - --scrivi: rifà l'anteprima, chiede di digitare SI, poi pulisce in UNA transazione e verifica il risultato. Non lancia il VACUUM: stampa il comando.
//
// Regole fisse:
//  - serve la migrazione 007 già applicata (colonna documenti.totale): il suo backfill legge payload->'righe', che qui si toglie. Senza 007: STOP, codice 2;
//  - "prima si abbina, poi si cancella" (#63.7): un documento senza clickup_task_id (mai creato in ClickUp, o non abbinato) NON si tocca e si elenca per id;
//  - il payload si riduce a una LISTA BIANCA (le chiavi che il servizio scrive oggi, src/busta.ts payloadDaBusta): impronta, rata, versione e gli id
//    tecnici di dati_fonte (clickup, stripe, gocardless). Tutto il resto, anche una chiave mai vista, si toglie;
//  - gli eventi si svuotano con la stessa regola di `riprendi` (src/eventi.ts, #85): elaborati, oppure fuori dalla finestra di ripresa. Gli eventi non
//    elaborati ancora in finestra tengono il contenuto, perché servono a riprovarli (fail closed, #4);
//  - il ruolo `fatturazione_app` NON ha UPDATE su documenti.payload (migrazione 002: solo stato, clickup_task_id, note_annullo; 006: colonne di pagamento):
//    lo script lo verifica con has_column_privilege e, se manca, non scrive quella parte e dice di usare il ruolo owner (nessuna migrazione nuova, #54.7);
//  - a schermo mai dati di persone o aziende: solo conteggi, nomi di chiave di una lista fissa, documenti.id e anno/numero/tipo/stato.
//  - connessione: variabili libpq (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD); nessun .env, niente da riga di comando.
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { scriviAudit } from '../../src/audit.js';
import { GIORNI_FINESTRA_EVENTI } from '../../src/eventi.js';
import { attendiDb, codiceErrore, consoleReale, ErroreConfigurazione, identita, poolDaEnv, type Console } from './lib-storico.js';

export const NOME_SCRIPT = 'pulisci-dati-storici';

/** Chiavi del payload che restano (quelle di `payloadDaBusta`, src/busta.ts). */
export const CHIAVI_PAYLOAD_OK: readonly string[] = ['impronta', 'rata', 'versione', 'dati_fonte'];
/** Chiavi di dati_fonte che restano, per fonte: solo id tecnici (src/busta.ts ID_CLICKUP, src/stripe.ts, src/gocardless.ts). */
export const CHIAVI_FONTE_OK: Readonly<Record<string, readonly string[]>> = {
  clickup: ['task_progetto_id', 'list_id_documenti', 'campo_relationship_id'],
  stripe: ['invoice_id', 'payment_intent_id', 'numero_stripe', 'account'],
  gocardless: ['payment_id', 'subscription_id'],
};
/** Nomi che compaiono nel riepilogo come categoria; ogni altra chiave diventa "altro" (mai il nome della chiave, potrebbe essere qualunque cosa). */
const CATEGORIE_NOTE = ['cliente', 'righe', 'note', 'rif_proforma'] as const;
export type Categoria = (typeof CATEGORIE_NOTE)[number] | 'dati_fonte_extra' | 'altro';
const CATEGORIE: readonly Categoria[] = [...CATEGORIE_NOTE, 'dati_fonte_extra', 'altro'];

const eOggetto = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const primitivo = (v: unknown): boolean => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/**
 * Payload ridotto alla lista bianca, più le categorie di ciò che è stato tolto. Pura. Un payload che non è un oggetto non si tocca (`pulito` = null).
 * Un valore che non è un semplice testo, numero o booleano in una chiave ammessa (es. un oggetto dentro `rata`) si toglie: nel DB restano solo scalari.
 */
export function pulisciPayload(payload: unknown): { pulito: Record<string, unknown> | null; tolte: Set<Categoria> } {
  const tolte = new Set<Categoria>();
  if (!eOggetto(payload)) return { pulito: null, tolte };
  const pulito: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'dati_fonte') continue; // sotto
    if (CHIAVI_PAYLOAD_OK.includes(k) && primitivo(v)) pulito[k] = v;
    else tolte.add((CATEGORIE_NOTE as readonly string[]).includes(k) ? (k as Categoria) : 'altro');
  }
  const df = payload.dati_fonte;
  if (df !== undefined) {
    if (!eOggetto(df)) tolte.add('dati_fonte_extra');
    else {
      const fonti: Record<string, unknown> = {};
      for (const [fonte, contenuto] of Object.entries(df)) {
        const ammesse = CHIAVI_FONTE_OK[fonte];
        if (!ammesse || !eOggetto(contenuto)) {
          tolte.add('dati_fonte_extra');
          continue;
        }
        const tenute: Record<string, unknown> = {};
        for (const [kk, vv] of Object.entries(contenuto)) {
          if (ammesse.includes(kk) && primitivo(vv)) tenute[kk] = vv;
          else tolte.add('dati_fonte_extra');
        }
        fonti[fonte] = tenute;
      }
      pulito.dati_fonte = fonti;
    }
  }
  return { pulito, tolte };
}

/** Uguaglianza di due valori JSON indipendente dall'ordine delle chiavi (jsonb le riordina). */
function uguali(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object).sort();
  const kb = Object.keys(b as object).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && uguali((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export interface Opzioni {
  scrivi: boolean;
}
export function leggiArgomenti(argv: string[]): Opzioni | 'aiuto' {
  const o: Opzioni = { scrivi: false };
  for (const a of argv) {
    if (a === '--help' || a === '-h') return 'aiuto';
    else if (a === '--scrivi') o.scrivi = true;
    else throw new ErroreConfigurazione(`opzione sconosciuta: ${a.slice(0, 30)}`);
  }
  return o;
}
export const AIUTO = `Pulisce i dati storici dei clienti da payload dei documenti ed eventi (#63.6, #85).
  (nessuna opzione)  anteprima: solo SELECT, non scrive nulla
  --scrivi           dopo l'anteprima chiede di digitare SI, poi pulisce in una transazione (serve il ruolo owner per i payload)
Variabili: PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD. Guida: docs/rilascio-storico.md`;

export interface Dipendenze extends Console {
  pool: pg.Pool;
}

interface RigaDoc {
  id: string;
  anno: number;
  tipo: string;
  numero: number;
  stato: string;
  abbinato: boolean;
  payload: unknown;
}

export interface Analisi {
  documentiTotali: number;
  /** Documenti con qualcosa da togliere dal payload. */
  conDati: number;
  /** Di questi, abbinati a una task ClickUp: si puliscono. */
  daPulire: { id: string; payload: unknown; pulito: Record<string, unknown> }[];
  /** Con dati ma senza task ClickUp (o payload di forma inattesa): NON si toccano. */
  nonAbbinati: { id: string; anno: number; tipo: string; numero: number; stato: string }[];
  categorie: Record<Categoria, number>;
  eventi: { conRaw: number; daSvuotare: number; inRiprova: number; perFonte: Record<string, number> };
  /** UPDATE disponibile al ruolo corrente. */
  grant: { payload: boolean; raw: boolean };
}

export async function analizza(pool: pg.Pool): Promise<Analisi> {
  const doc = await pool.query<RigaDoc>(
    `SELECT id::text AS id, anno, tipo, numero, stato, (clickup_task_id IS NOT NULL AND clickup_task_id <> '') AS abbinato, payload FROM documenti ORDER BY id`,
  );
  const a: Analisi = {
    documentiTotali: doc.rows.length,
    conDati: 0,
    daPulire: [],
    nonAbbinati: [],
    categorie: Object.fromEntries(CATEGORIE.map((c) => [c, 0])) as Record<Categoria, number>,
    eventi: { conRaw: 0, daSvuotare: 0, inRiprova: 0, perFonte: {} },
    grant: { payload: false, raw: false },
  };
  for (const d of doc.rows) {
    const { pulito, tolte } = pulisciPayload(d.payload);
    if (pulito === null) {
      a.conDati++;
      a.nonAbbinati.push({ id: d.id, anno: d.anno, tipo: d.tipo, numero: d.numero, stato: d.stato }); // forma inattesa: mai toccato
      continue;
    }
    if (uguali(pulito, d.payload)) continue;
    a.conDati++;
    for (const c of tolte) a.categorie[c]++;
    if (d.abbinato) a.daPulire.push({ id: d.id, payload: d.payload, pulito });
    else a.nonAbbinati.push({ id: d.id, anno: d.anno, tipo: d.tipo, numero: d.numero, stato: d.stato });
  }
  const ev = await pool.query<{ fonte: string; n: string; da_svuotare: string }>(
    `SELECT fonte, count(*)::text AS n,
            count(*) FILTER (WHERE elaborato OR ricevuto_il <= now() - make_interval(days => $1))::text AS da_svuotare
       FROM eventi_ricevuti WHERE raw <> '{}'::jsonb GROUP BY fonte ORDER BY fonte`,
    [GIORNI_FINESTRA_EVENTI],
  );
  for (const r of ev.rows) {
    a.eventi.conRaw += Number(r.n);
    a.eventi.daSvuotare += Number(r.da_svuotare);
    a.eventi.perFonte[r.fonte.replace(/[^a-z0-9_]/gi, '').slice(0, 30) || 'altra'] = Number(r.n);
  }
  a.eventi.inRiprova = a.eventi.conRaw - a.eventi.daSvuotare;
  const g = await pool.query<{ p: boolean; r: boolean }>(
    `SELECT has_column_privilege(current_user, 'public.documenti', 'payload', 'UPDATE') AS p, has_column_privilege(current_user, 'public.eventi_ricevuti', 'raw', 'UPDATE') AS r`,
  );
  a.grant = { payload: g.rows[0]!.p, raw: g.rows[0]!.r };
  return a;
}

export function stampaAnteprima(out: (r: string) => void, a: Analisi, ruolo: string): void {
  out(`Documenti nel DB: ${a.documentiTotali}`);
  out(`  con dati di clienti o righe nel payload: ${a.conDati}`);
  for (const c of CATEGORIE) if (a.categorie[c] > 0) out(`    contengono "${c}": ${a.categorie[c]}`);
  out(`  abbinati a una task ClickUp, da pulire: ${a.daPulire.length}`);
  out(`  NON abbinati (restano intatti): ${a.nonAbbinati.length}`);
  for (const x of a.nonAbbinati) out(`    id ${x.id}  ${x.tipo} ${x.numero}/${x.anno}  stato ${x.stato}`);
  out(`Eventi con contenuto (raw) non vuoto: ${a.eventi.conRaw}`);
  for (const [f, n] of Object.entries(a.eventi.perFonte)) out(`    ${f}: ${n}`);
  out(`  da svuotare (elaborati o oltre ${GIORNI_FINESTRA_EVENTI} giorni): ${a.eventi.daSvuotare}`);
  out(`  restano (non elaborati, ancora in finestra di ripresa): ${a.eventi.inRiprova}`);
  out(`Permessi del ruolo ${ruolo}: UPDATE su documenti.payload ${a.grant.payload ? 'SI' : 'NO'}, UPDATE su eventi_ricevuti.raw ${a.grant.raw ? 'SI' : 'NO'}`);
  if (!a.grant.payload && a.daPulire.length) out('  per pulire i payload serve il ruolo owner (stesso del Job di migrazione): vedi docs/rilascio-storico.md');
}

export const COMANDO_VACUUM = `VACUUM (FULL, ANALYZE) documenti; VACUUM (FULL, ANALYZE) eventi_ricevuti;`;

export interface EsitoPulizia {
  documentiPuliti: number;
  documentiSaltatiPerPermesso: number;
  eventiSvuotati: number;
  eventiSaltatiPerPermesso: number;
}

/** Pulizia in una sola transazione: o tutto o niente. I documenti si aggiornano solo se il payload non è cambiato nel frattempo. */
export async function pulisci(pool: pg.Pool, a: Analisi): Promise<EsitoPulizia> {
  const e: EsitoPulizia = { documentiPuliti: 0, documentiSaltatiPerPermesso: 0, eventiSvuotati: 0, eventiSaltatiPerPermesso: 0 };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (a.grant.payload) {
      for (const d of a.daPulire) {
        const r = await c.query(`UPDATE documenti SET payload = $2::jsonb WHERE id = $1 AND payload = $3::jsonb AND clickup_task_id IS NOT NULL AND clickup_task_id <> ''`, [
          d.id,
          JSON.stringify(d.pulito),
          JSON.stringify(d.payload),
        ]);
        e.documentiPuliti += r.rowCount ?? 0;
      }
    } else e.documentiSaltatiPerPermesso = a.daPulire.length;
    if (a.grant.raw) {
      const r = await c.query(`UPDATE eventi_ricevuti SET raw = '{}'::jsonb WHERE raw <> '{}'::jsonb AND (elaborato OR ricevuto_il <= now() - make_interval(days => $1))`, [GIORNI_FINESTRA_EVENTI]);
      e.eventiSvuotati = r.rowCount ?? 0;
    } else e.eventiSaltatiPerPermesso = a.eventi.daSvuotare;
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return e;
}

/**
 * Senza la migrazione 007 la pulizia è pericolosa: il backfill di `documenti.totale` legge `payload->'righe'`, che qui si toglie. Se la colonna non c'è
 * ancora, un documento perderebbe le righe prima che la 007 ne calcoli il totale (resterebbe 0, in silenzio e senza ritorno). Quindi: STOP.
 */
export async function totalePronto(pool: pg.Pool): Promise<string | undefined> {
  const r = await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'documenti' AND column_name = 'totale'`);
  return r.rows.length ? undefined : 'migrazione 007 non applicata (la pulizia toglie le righe da cui la 007 ricava il totale)';
}

/** Codice di uscita: 0 ok, 1 pulizia incompleta (permessi mancanti o controllo finale non pulito), 2 configurazione o 007 non applicata. */
export async function esegui(opz: Opzioni, deps: Dipendenze): Promise<number> {
  const { out } = deps;
  const chi = await identita(deps.pool);
  out(`${NOME_SCRIPT}: ruolo ${chi.ruolo}, database ${chi.db}, modalità ${opz.scrivi ? 'SCRITTURA (dopo conferma)' : 'ANTEPRIMA (nessuna scrittura)'}`);
  const manca = await totalePronto(deps.pool);
  if (manca) {
    out(`STOP: ${manca}`);
    return 2; // sia in anteprima sia in scrittura: nessuna lettura dei payload, nessuna scrittura
  }
  let a: Analisi;
  try {
    a = await analizza(deps.pool);
  } catch (e) {
    out(`STOP: lettura non riuscita (${codiceErrore(e)}); controllare le migrazioni applicate`);
    return 2;
  }
  stampaAnteprima(out, a, chi.ruolo);
  const lavoro = a.daPulire.length + a.eventi.daSvuotare;
  if (!opz.scrivi) {
    out(lavoro ? 'Anteprima finita: nulla è stato scritto. Per pulire rilancia con --scrivi (con il ruolo owner).' : 'Anteprima finita: nulla da pulire.');
    return 0;
  }
  if (!lavoro) {
    out('Nulla da scrivere.');
    return 0;
  }
  if (!(await deps.conferma(`Pulisco ${a.daPulire.length} documenti e svuoto ${a.eventi.daSvuotare} eventi. Operazione NON annullabile (i backup scadono dopo circa 30 giorni).`))) {
    out('Annullato: nulla è stato scritto.');
    return 0;
  }
  const e = await pulisci(deps.pool, a);
  out(`Pulizia finita: documenti puliti ${e.documentiPuliti}, eventi svuotati ${e.eventiSvuotati}.`);
  if (e.documentiSaltatiPerPermesso) out(`  NON eseguito: ${e.documentiSaltatiPerPermesso} documenti, il ruolo ${chi.ruolo} non ha UPDATE su documenti.payload: rilanciare con il ruolo owner.`);
  if (e.eventiSaltatiPerPermesso) out(`  NON eseguito: ${e.eventiSaltatiPerPermesso} eventi, il ruolo ${chi.ruolo} non ha UPDATE su eventi_ricevuti.raw.`);
  const dopo = await analizza(deps.pool);
  const residui = dopo.daPulire.length + dopo.eventi.daSvuotare;
  out(`Controllo finale: documenti abbinati ancora da pulire ${dopo.daPulire.length}, eventi ancora da svuotare ${dopo.eventi.daSvuotare}, documenti non abbinati rimasti intatti ${dopo.nonAbbinati.length}.`);
  try {
    await scriviAudit(deps.pool, {
      chi: `servizio:${NOME_SCRIPT}`,
      azione: 'dati_storici.puliti',
      dettagli: { documenti_puliti: e.documentiPuliti, eventi_svuotati: e.eventiSvuotati, non_abbinati: dopo.nonAbbinati.length },
    });
  } catch (err) {
    out(`Attenzione: registro delle attività non scritto (${codiceErrore(err)}); la pulizia è comunque fatta.`);
  }
  out('PROSSIMO PASSO (non lo lancio io): lo spazio dei dati cancellati si libera con il VACUUM, da lanciare come owner sul pod di Postgres:');
  out(`  ${COMANDO_VACUUM}`);
  out('  (docs/rilascio-storico.md ha il comando completo per il Mac). I backup già fatti scadono in circa 30 giorni (#63.6).');
  return residui ? 1 : 0;
}

async function main(): Promise<number> {
  let opz: Opzioni | 'aiuto';
  try {
    opz = leggiArgomenti(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'argomenti non validi');
    return 2;
  }
  if (opz === 'aiuto') {
    console.log(AIUTO);
    return 0;
  }
  let pool: pg.Pool | undefined;
  try {
    pool = poolDaEnv(process.env);
    await attendiDb(pool);
    return await esegui(opz, { ...consoleReale(), pool });
  } catch (e) {
    console.error(e instanceof ErroreConfigurazione ? e.message : `errore (${codiceErrore(e)})`);
    return 2;
  } finally {
    await pool?.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();

// Motore dell'export su B2 (#156, #164, #169): B2 e Keycloak sono finti (fetch), il DB è il Postgres di prova con la 011. Chiavi e valori di PROVA.
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { apriCopiaRiserva, cifraturaDaTesto, notaCompletezza, verificaCartella, type FlussoVerificato } from '../scripts/export/leggi-export.js';
import { CATALOGO } from '../src/avvisi-catalogo.js';
import { creaB2 } from '../src/b2.js';
import { analizzaFile, creaCifratura, creaCifraturaRotabile } from '../src/cifratura.js';
import type { Config } from '../src/config.js';
import { LOCK_EXPORT } from '../src/db.js';
import { CHIAVE_CONFIGURATO_DAL, MAX_IMPRONTE, creaExportRegistro, type DepsExport } from '../src/export-registro.js';
import { minimizza, percorsoPulito } from '../src/keycloak-eventi.js';
import { creaRotazioneChiave } from '../src/rotazione-chiave.js';
import { admin, cfgTest, logCatturato, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';

const pool = poolApp();
const cartelle: string[] = [];
const cartellaTemp = () => {
  const c = mkdtempSync(join(tmpdir(), 'export-'));
  cartelle.push(c);
  return c;
};
afterAll(async () => {
  for (const c of cartelle) rmSync(c, { recursive: true, force: true });
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const K1 = randomBytes(32);
const K2 = randomBytes(32);
const APP_KEY = 'K001-SEGRETO-APP-KEY-DI-PROVA';
const KC_SECRET = 'SEGRETO-KEYCLOAK-EVENTI-DI-PROVA';
const BUCKET = 'registro-prova';
const conf = (): Pick<Config, 'exportRegistro'> => ({
  exportRegistro: {
    b2: { keyId: '0012345678ab', appKey: APP_KEY, bucket: BUCKET },
    keycloak: { url: 'http://keycloak:8080', realm: 'p-gestione', clientId: 'gestione-lettura', secret: KC_SECRET },
  },
});

const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex');
const json = (corpo: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(corpo), { status, headers });
const CAPACITA = ['listBuckets', 'readBucketRetentions', 'listFiles', 'writeFiles'];

/** B2 e Keycloak finti. `guasto(url)` può sostituire la risposta di una richiesta. */
function mondo() {
  const file = new Map<string, Buffer>();
  const eventi: Record<string, unknown>[] = [];
  const admine: Record<string, unknown>[] = [];
  const richieste: { metodo: string; url: string }[] = [];
  const stato = {
    capabilities: CAPACITA,
    buckets: [{ id: 'bk1', name: BUCKET }] as { id: string; name: string }[] | null,
    lock: { isClientAuthorizedToRead: true, value: { isFileLockEnabled: true, defaultRetention: { mode: 'compliance', period: { duration: 1, unit: 'years' } } } } as unknown,
    /** Ordine con cui Keycloak risponde, qualunque cosa gli si chieda. */
    ordine: 'asc' as 'asc' | 'desc',
    guasto: undefined as undefined | ((url: URL, metodo: string) => Response | 'rete' | undefined),
    /** Il file arriva ma la risposta si perde (crash tra caricamento e conferma). */
    perdiRisposta: false,
  };
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const metodo = init.method ?? 'GET';
    richieste.push({ metodo, url: url.pathname });
    const g = stato.guasto?.(url, metodo);
    if (g === 'rete') throw new TypeError(`fetch fallita verso ${String(input)}`);
    if (g) return g;
    const q = url.searchParams;
    if (url.host.endsWith('backblazeb2.com')) {
      if (url.pathname.endsWith('b2_authorize_account'))
        return json({ accountId: 'acc', authorizationToken: 'TOKEN-B2', apiInfo: { storageApi: { apiUrl: 'https://api005.backblazeb2.com', allowed: { buckets: stato.buckets, capabilities: stato.capabilities } } } });
      if (url.pathname.endsWith('b2_list_buckets')) return json({ buckets: [{ bucketId: 'bk1', bucketName: BUCKET, fileLockConfiguration: stato.lock }] });
      if (url.pathname.endsWith('b2_get_upload_url')) return json({ uploadUrl: 'https://pod.backblazeb2.com/upload/URL-SEGRETO', authorizationToken: 'TOKEN-UPLOAD' });
      if (url.pathname.startsWith('/upload/')) {
        const h = init.headers as Record<string, string>;
        const corpo = Buffer.from(init.body as Uint8Array);
        expect(h['X-Bz-Content-Sha1']).toBe(sha1(corpo));
        expect(h['Content-Length']).toBe(String(corpo.length));
        file.set(decodeURIComponent(h['X-Bz-File-Name']!), corpo);
        if (stato.perdiRisposta) throw new TypeError('connessione chiusa');
        return json({ fileId: 'f', contentSha1: h['X-Bz-Content-Sha1'] });
      }
      if (url.pathname.endsWith('b2_list_file_names')) {
        const prefisso = q.get('prefix') ?? '';
        const nomi = [...file.keys()].filter((n) => n.startsWith(prefisso)).sort();
        if (q.get('delimiter')) {
          const cartelle = [...new Set(nomi.map((n) => `${prefisso}${n.slice(prefisso.length).split('/')[0]}/`))];
          return json({ files: cartelle.map((fileName) => ({ fileName, action: 'folder' })), nextFileName: null });
        }
        return json({ files: nomi.map((fileName) => ({ fileName, action: 'upload', contentSha1: sha1(file.get(fileName)!) })), nextFileName: null });
      }
    } else {
      if (url.pathname.endsWith('/token')) return json({ access_token: 'TOKEN-KC', expires_in: 300 });
      const lista = url.pathname.endsWith('/events') ? eventi : url.pathname.endsWith('/admin-events') ? admine : undefined;
      if (lista) {
        // Come Keycloak: dateFrom solo nella forma yyyy-MM-dd, dalla mezzanotte del server (qui in UTC).
        const dal = q.get('dateFrom');
        if (dal !== null && !/^\d{4}-\d{2}-\d{2}$/.test(dal)) return json({ error: 'Invalid value for Date From' }, 400);
        const ordinati = lista.filter((x) => dal === null || (x.time as number) >= Date.parse(`${dal}T00:00:00Z`)).sort((a, b) => ((a.time as number) - (b.time as number)) * (stato.ordine === 'asc' ? 1 : -1));
        const primo = Number(q.get('first') ?? 0);
        return json(ordinati.slice(primo, primo + Number(q.get('max') ?? 100)));
      }
    }
    return json({ code: 'not_found' }, 404);
  }) as typeof fetch;
  return { file, eventi, admine, richieste, stato, fetchFn };
}

let orologio = new Date();
beforeEach(() => void (orologio = new Date()));
const avanti = (ms: number) => void (orologio = new Date(orologio.getTime() + ms));
const ORA = 3600_000;

function esportatore(m: ReturnType<typeof mondo>, o: Partial<DepsExport> = {}) {
  const notif = notificheFinte();
  const e = creaExportRegistro({ pool, cfg: conf(), cifratura: creaCifratura({ chiavi: new Map([[1, K1]]), attiva: 1 }), notif, log: logMuto, fetchFn: m.fetchFn, ora: () => orologio, ...o });
  return { e, notif, codici: () => notif.lista.map((x) => x.codice) };
}

const operazione = (chi: string) => admin.query(`INSERT INTO audit_log (chi, azione, oggetto, dettagli) VALUES ($1, 'prova', 'x', '{"n":1}')`, [chi]);
const cursore = async (flusso: string) => (await admin.query(`SELECT *, cursore_txid::text AS txid_testo FROM export_cursore WHERE flusso = $1`, [flusso])).rows[0];
const nomiDi = (m: ReturnType<typeof mondo>, flusso: string) => [...m.file.keys()].filter((n) => n.startsWith(`registro/${flusso}/`)).sort();
const decifra = (m: ReturnType<typeof mondo>, nome: string) => {
  const c = creaCifratura({ chiavi: new Map([[1, K1], [2, K2]]), attiva: 1 });
  const x = c.decifraFile(m.file.get(nome)!);
  return { ...x, righe: x.chiaro.toString().split('\n').filter(Boolean).map((r) => JSON.parse(r) as Record<string, unknown>) };
};
const tutteLeRighe = (m: ReturnType<typeof mondo>, flusso: string) => nomiDi(m, flusso).flatMap((n) => decifra(m, n).righe);
/** Lo xmin è di tutto il cluster: si attende che le righe scritte siano esportabili. */
const pronte = async () => {
  for (let i = 0; i < 100; i++) {
    const r = await pool.query('SELECT count(*)::int AS n FROM audit_log WHERE txid >= pg_snapshot_xmin(pg_current_snapshot())');
    if (r.rows[0].n === 0) return;
    await new Promise((ok) => setTimeout(ok, 50));
  }
};

function scarica(m: ReturnType<typeof mondo>): string {
  const cartella = cartellaTemp();
  for (const [n, b] of m.file) {
    mkdirSync(join(cartella, dirname(n)), { recursive: true });
    writeFileSync(join(cartella, n), b);
  }
  return cartella;
}
const chiaviPerLettura = () => creaCifratura({ chiavi: new Map([[1, K1], [2, K2]]), attiva: 1 });

const T0 = () => orologio.getTime() - 10 * 60_000;
const UTENTE = '11111111-2222-4333-8444-555555555555';
const evento = (t: number, extra: Record<string, unknown> = {}) => ({
  time: t,
  type: 'LOGIN',
  realmId: 'r',
  clientId: 'gestione',
  userId: UTENTE,
  sessionId: 'sessione-in-chiaro',
  ipAddress: '203.0.113.77',
  details: { username: 'mario.rossi', email: 'mario@esempio.it', redirect_uri: 'https://gestione.example.org/cb' },
  ...extra,
});

describe('export: caso normale', () => {
  it('tre flussi, file cifrati concatenati, cursore confermato in un colpo; senza righe nuove nessun file ma ultimo_successo avanza', async () => {
    const m = mondo();
    await operazione('a');
    await operazione('b');
    m.eventi.push(evento(T0()));
    m.admine.push({ time: T0(), operationType: 'CREATE', resourceType: 'USER', resourcePath: `users/${UTENTE}`, representation: '{"username":"mario.rossi"}', authDetails: { userId: UTENTE, ipAddress: '2001:db8:aaaa:bbbb::1' } });
    await pronte();
    const { e, notif } = esportatore(m);
    const r = await e.giro();
    expect(r.flussi).toMatchObject({ operazioni: { esito: 'ok', file: 1, righe: 2 }, accessi: { esito: 'ok', file: 1, righe: 1 }, accessi_admin: { esito: 'ok', file: 1, righe: 1 } });
    expect(notif.lista).toEqual([]);

    const [nome] = nomiDi(m, 'operazioni');
    const hash = createHash('sha256').update(m.file.get(nome!)!).digest('hex');
    expect(nome).toBe(`registro/operazioni/${orologio.toISOString().slice(0, 4)}/${orologio.toISOString().slice(5, 7)}/0000000001-${hash.slice(0, 16)}.jsonl.enc`);
    expect(analizzaFile(m.file.get(nome!)!).intestazione).toMatchObject({ v: 1, flusso: 'operazioni', sequenza: 1, kid: 1, precedente: null, righe: 2 });
    expect(decifra(m, nome!).righe.map((x) => x.chi)).toEqual(['a', 'b']);
    expect(m.file.get(nome!)!.toString('latin1')).not.toContain('"azione"');
    const c = await cursore('operazioni');
    expect(c).toMatchObject({ sequenza: '1', ultimo_hash: hash, in_sospeso: null, ultimo_errore: null });
    expect(Object.keys(c.chiavi)).toEqual(['1']);

    avanti(ORA - 1000);
    expect((await e.giro()).flussi!.operazioni.esito).toBe('non_dovuto');
    avanti(2000);
    const r2 = await e.giro();
    expect(r2.flussi!.operazioni).toMatchObject({ esito: 'ok', file: 0 });
    expect(m.file.size).toBe(3);
    expect((await cursore('operazioni')).ultimo_successo).toEqual(orologio);

    await operazione('c');
    await pronte();
    avanti(ORA);
    await e.giro();
    const secondo = nomiDi(m, 'operazioni')[1]!;
    expect(decifra(m, secondo).intestazione).toMatchObject({ sequenza: 2, precedente: hash });
    expect(decifra(m, secondo).righe.map((x) => x.chi)).toEqual(['c']);
    // nessuna riga di audit prodotta dai giri
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log`)).rows[0].n).toBe(3);
  });

  it('più lotti nello stesso giro; oltre il tetto di file il resto va al giro dopo senza aspettare un’ora', async () => {
    const m = mondo();
    for (const c of ['a', 'b', 'c', 'd', 'e']) await operazione(c);
    await pronte();
    const { e } = esportatore(m, { limiti: { righe: 2, file: 2 } });
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ file: 2, righe: 4 });
    avanti(300_000);
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ file: 1, righe: 1 });
    expect(tutteLeRighe(m, 'operazioni').map((x) => x.chi)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(verificaCartella(scarica(m), chiaviPerLettura()).errori).toEqual([]);
  });

  it('il tetto di byte taglia il lotto senza perdere righe', async () => {
    const m = mondo();
    for (const c of ['a', 'b', 'c']) await operazione(c);
    await pronte();
    const { e } = esportatore(m, { limiti: { byte: 10 } });
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ file: 3, righe: 3 });
  });

  it('transazione lenta: non viene saltata anche se una più veloce ha già confermato', async () => {
    const m = mondo();
    const { e } = esportatore(m);
    const lenta = await pool.connect();
    try {
      await lenta.query('BEGIN');
      await lenta.query(`INSERT INTO audit_log (chi, azione) VALUES ('lenta', 'prova')`);
      await operazione('veloce');
      expect((await e.giro()).flussi!.operazioni.file).toBe(0);
      await lenta.query('COMMIT');
    } finally {
      lenta.release();
    }
    await pronte();
    avanti(ORA);
    await e.giro();
    expect(tutteLeRighe(m, 'operazioni').map((x) => x.chi)).toEqual(['lenta', 'veloce']);
  });

  it('il punto di ripresa segue i numeri e non il testo: txid 999 prima di 1000, entrambe copiate una volta sola', async () => {
    const m = mondo();
    while (BigInt((await admin.query('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS x')).rows[0].x) <= 1000n) await admin.query('SELECT pg_current_xact_id()');
    await admin.query(`INSERT INTO audit_log (chi, azione, txid) VALUES ('dopo', 'prova', '1000'), ('prima', 'prova', '999')`);
    const { e } = esportatore(m, { limiti: { righe: 1 } });
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ esito: 'ok', file: 2, righe: 2 });
    avanti(ORA);
    expect((await e.giro()).flussi!.operazioni.righe).toBe(0);
    expect(tutteLeRighe(m, 'operazioni').map((x) => [x.chi, x.txid])).toEqual([['prima', '999'], ['dopo', '1000']]);
  });

  it('una riga non copiata da oltre 24 ore (transazione rimasta aperta) non è un successo: errore e avviso', async () => {
    const m = mondo();
    const { e, codici } = esportatore(m);
    const lenta = await pool.connect();
    try {
      await lenta.query('BEGIN');
      await lenta.query('SELECT pg_current_xact_id()');
      await admin.query(`INSERT INTO audit_log (chi, azione, quando) VALUES ('ferma', 'prova', now() - interval '25 hours')`);
      expect((await e.giro()).flussi!.operazioni).toMatchObject({ esito: 'errore', codice: 'registro_bloccato', file: 0 });
      expect(await cursore('operazioni')).toMatchObject({ ultimo_successo: null, ultimo_errore: 'registro_bloccato' });
      expect(codici()).toContain('export_registro_bloccato');
      await lenta.query('COMMIT');
    } finally {
      lenta.release();
    }
    await pronte();
    avanti(ORA);
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ esito: 'ok', file: 1 });
  });

  it('dopo l’export si tolgono le righe di oltre 30 giorni già copiate', async () => {
    const m = mondo();
    await admin.query(`INSERT INTO audit_log (chi, azione, quando) VALUES ('vecchia', 'prova', now() - interval '40 days')`);
    await operazione('nuova');
    await pronte();
    await esportatore(m).e.giro();
    expect((await admin.query('SELECT chi FROM audit_log')).rows.map((x) => x.chi)).toEqual(['nuova']);
    expect(tutteLeRighe(m, 'operazioni').map((x) => x.chi)).toEqual(['vecchia', 'nuova']);
  });

  it('due giri contemporanei: uno solo lavora, anche da due processi (advisory lock)', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    const { e } = esportatore(m);
    const [x, y] = await Promise.all([e.giro(), e.giro()]);
    expect([x.stato, y.stato].sort()).toEqual(['occupato', 'ok']);
    const altro = await admin.connect();
    try {
      await altro.query('SELECT pg_advisory_lock($1)', [LOCK_EXPORT]);
      expect((await esportatore(m).e.giro({ forza: true })).stato).toBe('occupato');
    } finally {
      await altro.query('SELECT pg_advisory_unlock($1)', [LOCK_EXPORT]);
      altro.release();
    }
    expect(nomiDi(m, 'operazioni')).toHaveLength(1);
  });
});

describe('export: interruzioni', () => {
  it('crash dopo il caricamento e prima della conferma: il file si ritrova per nome e SHA1 e si conferma, senza doppioni', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    m.stato.perdiRisposta = true;
    const primo = esportatore(m);
    expect((await primo.e.giro()).flussi!.operazioni).toMatchObject({ esito: 'errore', codice: 'b2_non_disponibile' });
    expect(await cursore('operazioni')).toMatchObject({ sequenza: '0', ultimo_errore: 'b2_non_disponibile' });
    expect((await cursore('operazioni')).in_sospeso).toMatchObject({ sequenza: 1, kid: 1 });
    expect(primo.codici()).toContain('export_fallito');

    m.stato.perdiRisposta = false;
    const dopo = esportatore(m); // processo nuovo
    expect((await dopo.e.giro()).flussi!.operazioni).toMatchObject({ esito: 'ok', file: 0 });
    expect(nomiDi(m, 'operazioni')).toHaveLength(1);
    expect(await cursore('operazioni')).toMatchObject({ sequenza: '1', in_sospeso: null, ultimo_errore: null });
  });

  it('crash prima del caricamento: il file si ricrea', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    m.stato.guasto = (u) => (u.pathname.startsWith('/upload/') ? 'rete' : undefined);
    const { e } = esportatore(m);
    await e.giro();
    expect(m.file.size).toBe(0);
    expect((await cursore('operazioni')).in_sospeso).not.toBeNull();
    m.stato.guasto = undefined;
    avanti(300_000);
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ esito: 'ok', file: 1 });
    expect(await cursore('operazioni')).toMatchObject({ sequenza: '1', in_sospeso: null });
  });

  it('crash tra caricamento e conferma sul flusso accessi: si conferma il file in sospeso, senza doppioni', async () => {
    const m = mondo();
    m.eventi.push(evento(T0(), { sessionId: 'uno' }));
    m.stato.perdiRisposta = true;
    expect((await esportatore(m).e.giro()).flussi!.accessi).toMatchObject({ esito: 'errore', codice: 'b2_non_disponibile' });
    expect(await cursore('accessi')).toMatchObject({ sequenza: '0', cursore_ms: null });
    expect((await cursore('accessi')).in_sospeso).toMatchObject({ sequenza: 1 });
    m.stato.perdiRisposta = false;
    expect((await esportatore(m).e.giro()).flussi!.accessi).toMatchObject({ esito: 'ok', file: 0 });
    expect(nomiDi(m, 'accessi')).toHaveLength(1);
    expect(await cursore('accessi')).toMatchObject({ sequenza: '1', in_sospeso: null, ultimo_errore: null });
    expect((await cursore('accessi')).cursore_ms).not.toBeNull();
  });

  it('B2 non risponde: le righe di oltre 30 giorni non ancora copiate restano nel DB', async () => {
    const m = mondo();
    await admin.query(`INSERT INTO audit_log (chi, azione, quando) VALUES ('vecchia', 'prova', now() - interval '40 days')`);
    await pronte();
    m.stato.guasto = (u) => (u.pathname.startsWith('/upload/') ? 'rete' : undefined);
    const { e } = esportatore(m);
    expect((await e.giro()).flussi!.operazioni.esito).toBe('errore');
    expect((await admin.query('SELECT chi FROM audit_log')).rows.map((x) => x.chi)).toEqual(['vecchia']);
    m.stato.guasto = undefined;
    avanti(ORA);
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ esito: 'ok', righe: 1 });
    expect((await admin.query('SELECT chi FROM audit_log')).rows).toEqual([]);
    expect(tutteLeRighe(m, 'operazioni').map((x) => x.chi)).toEqual(['vecchia']);
  });

  it('fermato durante il confronto con B2: nessun successo registrato e l’errore di prima resta', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    m.stato.guasto = () => 'rete';
    await esportatore(m).e.giro();
    const { e } = esportatore(m);
    m.stato.guasto = (u) => {
      if (u.pathname.endsWith('b2_list_file_names')) e.ferma();
      return undefined;
    };
    avanti(ORA);
    await e.giro();
    expect(await cursore('operazioni')).toMatchObject({ sequenza: '0', ultimo_successo: null, ultimo_errore: 'b2_non_disponibile' });
    expect(m.file.size).toBe(0);
  });

  it('se lo sblocco fallisce la connessione si chiude e il lock torna libero', async () => {
    const m = mondo();
    const rilasci: unknown[] = [];
    const guasto = {
      query: pool.query.bind(pool),
      connect: async () => {
        const c = await pool.connect();
        return {
          query: (testo: string, valori?: unknown[]) => (testo.includes('pg_advisory_unlock') ? Promise.reject(new Error('sblocco')) : c.query(testo, valori)),
          release: (chiudi?: boolean) => (rilasci.push(chiudi), c.release(chiudi)),
        };
      },
    } as unknown as DepsExport['pool'];
    await esportatore(m, { pool: guasto }).e.giro();
    expect(rilasci).toEqual([true]);
    avanti(ORA);
    // la chiusura della connessione arriva al server un attimo dopo
    await expect.poll(async () => (await esportatore(m).e.giro()).stato).toBe('ok');
  });

  it('il DB rifiuta il punto di ripresa oltre le transazioni concluse: codice, in_sospeso resta, al giro dopo si conferma', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    const { rows } = await admin.query('SELECT max(txid)::text AS t FROM audit_log');
    // il rifiuto si provoca con un punto di ripresa "futuro" nel file in sospeso
    const { e, codici } = esportatore(m);
    m.stato.perdiRisposta = true;
    await e.giro();
    m.stato.perdiRisposta = false;
    await admin.query(`UPDATE export_cursore SET in_sospeso = jsonb_set(in_sospeso, '{cursori,cursore_txid}', to_jsonb(($1::bigint + 1000000)::text)) WHERE flusso = 'operazioni'`, [rows[0].t]);
    avanti(300_000);
    expect((await e.giro()).flussi!.operazioni).toMatchObject({ esito: 'errore', codice: 'cursore_oltre_transazioni' });
    expect((await cursore('operazioni')).in_sospeso).not.toBeNull();
    expect(codici()).toContain('export_fallito');
    await admin.query(`UPDATE export_cursore SET in_sospeso = jsonb_set(in_sospeso, '{cursori,cursore_txid}', to_jsonb($1::text)) WHERE flusso = 'operazioni'`, [rows[0].t]);
    avanti(300_000);
    expect((await e.giro()).flussi!.operazioni.esito).toBe('ok');
    expect(await cursore('operazioni')).toMatchObject({ sequenza: '1', in_sospeso: null });
  });
});

describe('export: B2', () => {
  const unGiro = async (prepara: (m: ReturnType<typeof mondo>) => void) => {
    const m = mondo();
    await operazione('a');
    await pronte();
    prepara(m);
    const t = esportatore(m);
    const r = await t.e.giro();
    return { m, r, ...t, caricati: () => m.richieste.filter((x) => x.url.startsWith('/upload/')).length };
  };

  it('token scaduto e 503: nuovo tentativo, una volta sola', async () => {
    let n = 0;
    const scaduto = await unGiro((m) => void (m.stato.guasto = (u) => (u.pathname.endsWith('b2_list_file_names') && n++ === 0 ? json({ code: 'expired_auth_token' }, 401) : undefined)));
    expect(scaduto.r.flussi!.operazioni.esito).toBe('ok');
    expect(scaduto.m.richieste.filter((x) => x.url.endsWith('b2_authorize_account'))).toHaveLength(2);
    await svuota();
    let u503 = 0;
    const occupato = await unGiro((m) => void (m.stato.guasto = (u) => (u.pathname.startsWith('/upload/') && u503++ === 0 ? json({ code: 'service_unavailable' }, 503) : undefined)));
    expect(occupato.r.flussi!.operazioni.esito).toBe('ok');
    expect(occupato.caricati()).toBe(2);
    expect(occupato.m.richieste.filter((x) => x.url.endsWith('b2_get_upload_url'))).toHaveLength(2);
  });

  it('401 unauthorized: errore di permesso, nessun ciclo', async () => {
    const t = await unGiro((m) => void (m.stato.guasto = (u) => (u.pathname.endsWith('b2_get_upload_url') ? json({ code: 'unauthorized' }, 401) : undefined)));
    expect(t.r.flussi!.operazioni).toMatchObject({ esito: 'errore', codice: 'b2_capability' });
    expect(t.m.richieste.filter((x) => x.url.endsWith('b2_get_upload_url'))).toHaveLength(1);
  });

  it('429 con Retry-After: si aspetta prima di riprovare', async () => {
    const t = await unGiro((m) => void (m.stato.guasto = (u) => (u.pathname.endsWith('b2_list_buckets') ? json({ code: 'too_many_requests' }, 429, { 'retry-after': '1200' }) : undefined)));
    expect(t.r.flussi!.operazioni.codice).toBe('b2_non_disponibile');
    t.m.stato.guasto = undefined;
    avanti(600_000);
    expect((await t.e.giro()).flussi!.operazioni.esito).toBe('non_dovuto');
    avanti(700_000);
    expect((await t.e.giro()).flussi!.operazioni.esito).toBe('ok');
  });

  it.each([
    ['chiave con deleteFiles', 'b2_chiave_troppo_ampia', (m: ReturnType<typeof mondo>) => void (m.stato.capabilities = [...CAPACITA, 'deleteFiles'])],
    ['chiave con bypassGovernance', 'b2_chiave_troppo_ampia', (m: ReturnType<typeof mondo>) => void (m.stato.capabilities = [...CAPACITA, 'bypassGovernance'])],
    ['chiave su tutti i bucket', 'b2_chiave_non_limitata', (m: ReturnType<typeof mondo>) => void (m.stato.buckets = null)],
    ['chiave di un altro bucket', 'b2_bucket_errato', (m: ReturnType<typeof mondo>) => void (m.stato.buckets = [{ id: 'x', name: 'altro-bucket' }])],
    ['bucket senza Object Lock', 'b2_object_lock', (m: ReturnType<typeof mondo>) => void (m.stato.lock = { isClientAuthorizedToRead: true, value: { isFileLockEnabled: false, defaultRetention: { mode: null, period: null } } })],
    ['retention governance', 'b2_object_lock', (m: ReturnType<typeof mondo>) => void (m.stato.lock = { isClientAuthorizedToRead: true, value: { isFileLockEnabled: true, defaultRetention: { mode: 'governance', period: { duration: 400, unit: 'days' } } } })],
    ['retention corta', 'b2_object_lock', (m: ReturnType<typeof mondo>) => void (m.stato.lock = { isClientAuthorizedToRead: true, value: { isFileLockEnabled: true, defaultRetention: { mode: 'compliance', period: { duration: 364, unit: 'days' } } } })],
    ['retention non leggibile', 'b2_retention_non_leggibile', (m: ReturnType<typeof mondo>) => void (m.stato.lock = { isClientAuthorizedToRead: false, value: null })],
    ['chiave senza listBuckets', 'b2_retention_non_leggibile', (m: ReturnType<typeof mondo>) => void (m.stato.capabilities = ['listFiles', 'writeFiles'])],
  ])('%s: export bloccato (%s), niente caricato', async (_nome, codice, prepara) => {
    const t = await unGiro(prepara);
    expect(Object.values(t.r.flussi!).map((x) => x.codice)).toEqual([codice, codice, codice]);
    expect(t.caricati()).toBe(0);
    expect(t.codici()).toContain('export_fallito');
    expect((await cursore('operazioni')).ultimo_errore).toBe(codice);
  });

  const retention = (duration: number, unit: 'days' | 'years') => (m: ReturnType<typeof mondo>) =>
    void (m.stato.lock = { isClientAuthorizedToRead: true, value: { isFileLockEnabled: true, defaultRetention: { mode: 'compliance', period: { duration, unit } } } });

  it.each([[365, 'days'], [366, 'days'], [1, 'years']] as const)('retention di %i %s: accettata', async (n, unita) => {
    const t = await unGiro(retention(n, unita));
    expect(t.r.flussi!.operazioni).toMatchObject({ esito: 'ok', file: 1 });
  });

  it.each([[367, 'days'], [400, 'days'], [2, 'years']] as const)('retention di %i %s, più lunga di 12 mesi: export bloccato', async (n, unita) => {
    const t = await unGiro(retention(n, unita));
    expect(Object.values(t.r.flussi!).map((x) => x.codice)).toEqual(['b2_object_lock', 'b2_object_lock', 'b2_object_lock']);
    expect(t.caricati()).toBe(0);
    expect(t.codici()).toContain('export_fallito');
    expect((await cursore('operazioni')).ultimo_errore).toBe('b2_object_lock');
  });

  it('un indirizzo di upload fuori da Backblaze è rifiutato', async () => {
    const t = await unGiro((m) => void (m.stato.guasto = (u) => (u.pathname.endsWith('b2_get_upload_url') ? json({ uploadUrl: 'https://backblazeb2.com.esempio.org/u', authorizationToken: 't' }) : undefined)));
    expect(t.r.flussi!.operazioni.codice).toBe('b2_indirizzo');
    expect(t.m.richieste.some((x) => x.url === '/u')).toBe(false);
  });

  it('B2 più avanti del DB (ripristino): si ferma e non biforca la catena', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    await esportatore(m).e.giro();
    await operazione('b');
    await pronte();
    m.file.set(`registro/operazioni/2027/01/0000000009-${'f'.repeat(16)}.jsonl.enc`, Buffer.from('x'));
    avanti(ORA);
    const { e, codici } = esportatore(m);
    expect((await e.giro()).flussi!.operazioni.codice).toBe('b2_avanti');
    avanti(300_000);
    expect((await e.giro({ forza: true })).flussi!.operazioni.codice).toBe('b2_avanti');
    expect(codici()).toContain('export_database_ripristinato');
    expect(nomiDi(m, 'operazioni')).toHaveLength(2);
  });

  it('stesso numero ma contenuto diverso su B2: fermo', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    await esportatore(m).e.giro();
    const [nome] = nomiDi(m, 'operazioni');
    m.file.set(nome!.replace(/-[0-9a-f]{16}\./, `-${'0'.repeat(16)}.`), m.file.get(nome!)!);
    m.file.delete(nome!);
    expect((await esportatore(m).e.giro({ forza: true })).flussi!.operazioni.codice).toBe('b2_diverso');
  });

  it('dopo rollback e riapplicazione della 011: fermo con avviso; con sequenza e hash dell’ultimo file si riparte e la catena regge', async () => {
    const m = mondo();
    await operazione('a');
    m.eventi.push(evento(T0()));
    await pronte();
    await esportatore(m).e.giro();
    const prima = await Promise.all(['operazioni', 'accessi'].map((f) => cursore(f)));
    // stato di una 011 appena riapplicata
    await admin.query('ALTER TABLE export_cursore DISABLE TRIGGER USER');
    await admin.query(`UPDATE export_cursore SET sequenza = 0, ultimo_hash = NULL, cursore_txid = NULL, cursore_id = NULL, cursore_ms = NULL, cursore_impronte = '[]', chiavi = '{}'`);
    await admin.query('ALTER TABLE export_cursore ENABLE TRIGGER USER');
    avanti(ORA);
    const fermo = esportatore(m);
    const r = await fermo.e.giro();
    expect(r.flussi).toMatchObject({ operazioni: { codice: 'b2_avanti' }, accessi: { codice: 'b2_avanti' } });
    expect(fermo.codici()).toContain('export_database_ripristinato');
    // i passi di docs/migrazione-011.md
    const ultima = decifra(m, nomiDi(m, 'accessi')[0]!).intestazione.a as string;
    await admin.query(`UPDATE export_cursore SET sequenza = 1, ultimo_hash = $1, cursore_txid = '0', cursore_id = 0, in_sospeso = NULL WHERE flusso = 'operazioni'`, [prima[0].ultimo_hash]);
    await admin.query(`UPDATE export_cursore SET sequenza = 1, ultimo_hash = $1, cursore_ms = (extract(epoch FROM $2::timestamptz) * 1000)::bigint, in_sospeso = NULL WHERE flusso = 'accessi'`, [prima[1].ultimo_hash, ultima]);
    avanti(ORA);
    expect((await esportatore(m).e.giro()).flussi).toMatchObject({ operazioni: { esito: 'ok', file: 1 }, accessi: { esito: 'ok' } });
    expect(decifra(m, nomiDi(m, 'operazioni')[1]!).intestazione).toMatchObject({ sequenza: 2, precedente: prima[0].ultimo_hash });
    expect(verificaCartella(scarica(m), chiaviPerLettura()).errori).toEqual([]);
  });

  it('punto di ripresa di un altro cluster: database ripristinato', async () => {
    const m = mondo();
    await admin.query(`ALTER TABLE export_cursore DISABLE TRIGGER USER`);
    await admin.query(`UPDATE export_cursore SET sequenza = 1, ultimo_hash = $1, cursore_txid = '999999999999', cursore_id = 1 WHERE flusso = 'operazioni'`, ['a'.repeat(64)]);
    await admin.query(`ALTER TABLE export_cursore ENABLE TRIGGER USER`);
    const { e, codici } = esportatore(m);
    expect((await e.giro()).flussi!.operazioni.codice).toBe('db_ripristinato');
    expect(codici()).toContain('export_database_ripristinato');
    expect(nomiDi(m, 'operazioni')).toHaveLength(0);
  });
});

describe('export: eventi Keycloak', () => {
  it('lista bianca: niente username, email, redirect_uri, representation né sessione o IP interi', async () => {
    const m = mondo();
    m.eventi.push(evento(T0(), { type: 'LOGIN_ERROR', clientId: 'mario@esempio.it', error: 'invalid_user_credentials', userId: 'f:abc:mario.rossi', ipAddress: '2001:db8:aaaa:bbbb:cccc::1' }));
    m.eventi.push(evento(T0() + 1));
    m.admine.push({ time: T0(), operationType: 'DELETE', resourceType: 'REALM_ROLE', resourcePath: `roles/ruolo-di-mario`, representation: '{"email":"mario@esempio.it"}', details: { username: 'mario.rossi' }, authDetails: { userId: UTENTE, ipAddress: '198.51.100.9', clientId: 'x' } });
    await esportatore(m).e.giro();
    const [a, b] = tutteLeRighe(m, 'accessi');
    expect(a).toEqual({ quando: new Date(T0()).toISOString(), tipo: 'LOGIN_ERROR', client: '[omesso]', utente: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), sessione: createHash('sha256').update('sessione-in-chiaro').digest('hex'), ip: '2001:db8:aaaa::/48', errore: 'invalid_user_credentials' });
    expect(b).toMatchObject({ utente: UTENTE, ip: '203.0.113.0/24', errore: null });
    expect(tutteLeRighe(m, 'accessi_admin')).toEqual([{ quando: new Date(T0()).toISOString(), operazione: 'DELETE', risorsa: 'REALM_ROLE', percorso: 'roles/*', utente: UTENTE, ip: '198.51.100.0/24' }]);
    const tutto = [...m.file.keys()].map((n) => decifra(m, n).chiaro.toString()).join('');
    for (const vietato of ['mario', 'esempio.it', 'redirect', 'representation', 'sessione-in-chiaro', '203.0.113.77', 'cccc']) expect(tutto, vietato).not.toContain(vietato);
    expect(percorsoPulito(`users/${UTENTE}/role-mappings/clients/${UTENTE}`)).toBe(`users/${UTENTE}/role-mappings/clients/${UTENTE}`);
    expect(minimizza('accessi', { time: 0, type: 'x y' }).tipo).toBe('[omesso]');
  });

  it.each(['asc', 'desc'] as const)('ordine %s: stesso millisecondo, eventi in ritardo e nessun doppione tra un giro e l’altro', async (ordine) => {
    const m = mondo();
    m.stato.ordine = ordine;
    const t = T0();
    for (let i = 0; i < 7; i++) m.eventi.push(evento(t, { sessionId: `s${i}` }));
    for (let i = 0; i < 30; i++) m.eventi.push(evento(t + 1 + i, { sessionId: `dopo${i}` }));
    const { e } = esportatore(m, { limiti: { pagina: 5, eventi: 4 } });
    const r = await e.giro();
    expect(r.flussi!.accessi.righe).toBe(37);
    expect(r.flussi!.accessi.file).toBeGreaterThan(1);
    // nuovi: uno con lo stesso millisecondo dell'ultimo e uno in ritardo, con ora vecchia
    m.eventi.push(evento(t + 30, { sessionId: 'stesso-ms' }), evento(t + 5, { sessionId: 'in-ritardo' }));
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi.righe).toBe(2);
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi.righe).toBe(0);
    const sessioni = tutteLeRighe(m, 'accessi').map((x) => x.sessione);
    expect(sessioni).toHaveLength(39);
    expect(new Set(sessioni).size).toBe(39);
  });

  it('più eventi di quanti le impronte possano ricordare: restano entro i 16 KB, niente doppioni né buchi', async () => {
    const m = mondo();
    const t = T0();
    for (let i = 0; i < 300; i++) m.eventi.push(evento(t, { sessionId: `stesso${i}` }));
    for (let i = 0; i < 300; i++) m.eventi.push(evento(t + 1 + i, { sessionId: `s${i}` }));
    const { e } = esportatore(m, { limiti: { eventi: 250 } });
    expect((await e.giro()).flussi!.accessi.righe).toBe(600);
    const c = await cursore('accessi');
    expect(c.cursore_impronte.length).toBeLessThanOrEqual(MAX_IMPRONTE + 1);
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi.righe).toBe(0);
    expect(new Set(tutteLeRighe(m, 'accessi').map((x) => x.sessione)).size).toBe(600);
  });

  const sessioniCopiate = (m: ReturnType<typeof mondo>) => new Set(tutteLeRighe(m, 'accessi').map((x) => x.sessione));
  const attese = (m: ReturnType<typeof mondo>) => new Set(m.eventi.map((x) => createHash('sha256').update(x.sessionId as string).digest('hex')));

  it.each(['asc', 'desc'] as const)('ordine %s, oltre 200 nello stesso millisecondo: un evento in ritardo nello stesso millisecondo o nella finestra non si perde', async (ordine) => {
    const m = mondo();
    m.stato.ordine = ordine;
    const t = T0();
    for (let i = 0; i < 450; i++) m.eventi.push(evento(t, { sessionId: `pieno${i}` }));
    for (let i = 0; i < 40; i++) m.eventi.push(evento(t + 10 + 2 * i, { sessionId: `dopo${i}` }));
    const { e } = esportatore(m);
    expect((await e.giro()).flussi!.accessi.righe).toBe(490);
    expect((await cursore('accessi')).cursore_impronte.length).toBeLessThanOrEqual(MAX_IMPRONTE + 1);
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi.righe).toBe(0);
    // stesso millisecondo del gruppo pieno, e in un millisecondo mai visto in mezzo agli altri
    m.eventi.push(evento(t, { sessionId: 'tardi-stesso-ms' }), evento(t + 11, { sessionId: 'tardi-in-mezzo' }));
    avanti(ORA);
    await e.giro();
    expect(sessioniCopiate(m)).toEqual(attese(m));
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi.righe).toBe(0);
  });

  it('oltre 200 millisecondi diversi nella finestra, lotti piccoli e arretrato: tutto copiato, poi niente di nuovo', async () => {
    const m = mondo();
    const t = T0() - 2 * ORA;
    for (let i = 0; i < 700; i++) m.eventi.push(evento(t + 1000 * i, { sessionId: `a${i}` }));
    const { e } = esportatore(m, { limiti: { eventi: 40, file: 100, pagina: 50 } });
    expect((await e.giro()).flussi!.accessi.righe).toBe(700);
    expect((await cursore('accessi')).cursore_impronte.length).toBeLessThanOrEqual(MAX_IMPRONTE + 1);
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi.righe).toBe(0);
    // molti in ritardo tutti insieme, sparsi nei gruppi vecchi e più numerosi di un lotto
    for (let i = 0; i < 90; i++) m.eventi.push(evento(t + 1000 * (i * 5) + 1, { sessionId: `tardi${i}` }));
    avanti(ORA);
    await e.giro();
    expect(sessioniCopiate(m)).toEqual(attese(m));
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi.righe).toBe(0);
  });

  it('in ritardo oltre il margine di un’ora: copiato e segnalato nello stato e negli avvisi', async () => {
    const m = mondo();
    const t = T0();
    m.eventi.push(evento(t, { sessionId: 'primo' }));
    const { e, codici } = esportatore(m);
    await e.giro();
    expect(codici()).not.toContain('export_eventi_in_ritardo');
    m.eventi.push(evento(t - 5 * ORA, { sessionId: 'molto-tardi' }));
    avanti(ORA);
    expect((await e.giro()).flussi!.accessi).toMatchObject({ righe: 1, oltre_margine: 1 });
    expect(sessioniCopiate(m)).toEqual(attese(m));
    expect(codici()).toContain('export_eventi_in_ritardo');
    expect((await e.stato()).flussi.find((x) => x.flusso === 'accessi')!.eventi_oltre_margine).toBe(1);
  });

  it('gruppo riesportato per un evento in ritardo: si conta solo quello nuovo, non quelli già copiati', async () => {
    const m = mondo();
    const t = T0() - 3 * ORA;
    for (let i = 0; i < 300; i++) m.eventi.push(evento(t, { sessionId: `g${i}` }));
    m.eventi.push(evento(T0(), { sessionId: 'recente' }));
    const { e } = esportatore(m);
    expect((await e.giro()).flussi!.accessi.righe).toBe(301);
    m.eventi.push(evento(t, { sessionId: 'molto-tardi' }));
    avanti(ORA);
    const r = (await e.giro()).flussi!.accessi;
    expect(r.righe).toBeGreaterThan(1); // il gruppo si riesporta intero: possibili doppioni
    expect(r.oltre_margine).toBe(1);
    expect(sessioniCopiate(m)).toEqual(attese(m));
  });

  it('un flusso che fallisce non ferma gli altri; Admin API che rifiuta il token ha il suo codice', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    m.admine.push({ time: T0(), operationType: 'CREATE', resourceType: 'USER', authDetails: {} });
    m.stato.guasto = (u) => (u.pathname.endsWith('/events') ? json({}, 401) : undefined);
    const { e, codici } = esportatore(m);
    const r = await e.giro();
    expect(r.flussi).toMatchObject({ operazioni: { esito: 'ok' }, accessi: { esito: 'errore', codice: 'keycloak_admin_rifiutato' }, accessi_admin: { esito: 'ok' } });
    expect(codici()).toContain('export_keycloak_rifiutato');
  });
});

describe('export: spento e avvisi', () => {
  it('senza variabili o a metà: spento, un solo avviso, nessuna richiesta', async () => {
    const m = mondo();
    const vuoto = esportatore(m, { cfg: {} });
    await vuoto.e.giro();
    await vuoto.e.giro();
    expect(vuoto.codici()).toEqual(['export_non_configurato']);
    const meta = esportatore(m, { cfg: { exportIncompleto: ['B2_EXPORT_APP_KEY'] } });
    expect((await meta.e.giro()).stato).toBe('spento');
    expect(meta.codici()).toEqual(['export_config_incompleta']);
    expect(await meta.e.stato()).toMatchObject({ attivo: false, motivo: 'configurazione_incompleta', mancanti: ['B2_EXPORT_APP_KEY'] });
    expect(m.richieste).toEqual([]);
  });

  it('configurazione dall’ambiente: mai un errore di avvio', () => {
    const tutte = { B2_EXPORT_KEY_ID: 'abc', B2_EXPORT_APP_KEY: 'k', B2_EXPORT_BUCKET: BUCKET, KEYCLOAK_EVENTI_URL: 'http://keycloak:8080', KEYCLOAK_EVENTI_SECRET: 's' };
    const issuer = { KEYCLOAK_ISSUER: 'https://auth.example.org/realms/p-gestione', KEYCLOAK_CLIENT_ID: 'g', KEYCLOAK_CLIENT_SECRET: 'x', DASHBOARD_SESSION_SECRET: 's'.repeat(40), DASHBOARD_URL_BASE: 'https://g.example.org' };
    expect(cfgTest({ ...tutte, ...issuer }).exportRegistro!.keycloak).toMatchObject({ realm: 'p-gestione', clientId: 'gestione-lettura' });
    expect(cfgTest().exportRegistro).toBeUndefined();
    expect(cfgTest().exportIncompleto).toBeUndefined();
    expect(cfgTest({ ...tutte, ...issuer, B2_EXPORT_APP_KEY: '' }).exportIncompleto).toEqual(['B2_EXPORT_APP_KEY']);
    // con le tre B2 il registro parte; gli accessi solo con Keycloak completo
    for (const [env, manca] of [
      [{ ...tutte }, ['KEYCLOAK_ISSUER']],
      [{ ...tutte, ...issuer, KEYCLOAK_EVENTI_URL: 'https://auth.example.org' }, ['KEYCLOAK_EVENTI_URL']],
      [{ ...tutte, ...issuer, KEYCLOAK_EVENTI_URL: '', KEYCLOAK_EVENTI_SECRET: '' }, ['KEYCLOAK_EVENTI_URL', 'KEYCLOAK_EVENTI_SECRET']],
    ] as const) {
      const c = cfgTest(env);
      expect(c.exportRegistro!.b2.bucket).toBe(BUCKET);
      expect(c.exportRegistro!.keycloak).toBeUndefined();
      expect(c.exportAccessiMancanti).toEqual(manca);
    }
  });

  it('solo B2: si copia il registro, gli accessi no, con stato e avviso non critico; la regola delle 24 ore non vale per loro', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    const soloB2 = { cfg: { exportRegistro: { b2: conf().exportRegistro!.b2 }, exportAccessiMancanti: ['KEYCLOAK_EVENTI_SECRET'] } };
    const t = esportatore(m, soloB2);
    const r = await t.e.giro();
    expect(r.flussi).toMatchObject({ operazioni: { esito: 'ok', file: 1 }, accessi: { esito: 'non_configurato' }, accessi_admin: { esito: 'non_configurato' } });
    expect(t.codici()).toEqual(['export_accessi_non_configurati']);
    expect(CATALOGO.export_accessi_non_configurati!.gravita).toBe('normale');
    expect(m.richieste.some((x) => x.url.includes('events') || x.url.endsWith('/token'))).toBe(false);
    m.stato.guasto = () => 'rete';
    avanti(25 * ORA);
    const dopo = esportatore(m, soloB2);
    await dopo.e.giro();
    expect(dopo.notif.lista.filter((x) => x.codice === 'export_in_ritardo').map((x) => x.dettagli)).toEqual([{ tipo: 'operazioni' }]);
    const s = await dopo.e.stato();
    expect(s.accessi_mancanti).toEqual(['KEYCLOAK_EVENTI_SECRET']);
    expect(s.flussi.map((x) => [x.configurato, x.in_ritardo])).toEqual([[true, true], [false, false], [false, false]]);
    // Keycloak aggiunto ora: le 24 ore degli accessi partono da adesso
    const completo = esportatore(m);
    await completo.e.giro();
    expect(completo.notif.lista.filter((x) => x.codice === 'export_in_ritardo').map((x) => x.dettagli)).toEqual([{ tipo: 'operazioni' }]);
  });

  it('senza la 011: un avviso non critico, nessuna richiesta, nessun errore', async () => {
    const m = mondo();
    await admin.query('ALTER TABLE export_cursore RENAME TO export_cursore_via');
    try {
      const { e, codici } = esportatore(m);
      expect((await e.giro()).stato).toBe('senza_011');
      expect((await e.giro()).stato).toBe('senza_011');
      expect(codici()).toEqual(['export_senza_011']);
      expect(await e.stato()).toMatchObject({ attivo: false, motivo: 'migrazione_011_mancante' });
      expect(m.richieste).toEqual([]);
      const cif = creaCifraturaRotabile({ chiavi: new Map([[1, K1], [2, K2]]), attiva: 1 });
      expect((await creaRotazioneChiave({ pool, cifratura: cif, kidFile: 1, notif: notificheFinte(), log: logMuto }).stato()).kid_non_piu_usati).toEqual([2]);
    } finally {
      await admin.query('ALTER TABLE export_cursore_via RENAME TO export_cursore');
    }
  });

  it('oltre 24 ore senza successo: critico; vale dopo un riavvio e, se non è mai riuscito, dalla prima configurazione', async () => {
    const m = mondo();
    m.stato.guasto = () => 'rete';
    const primo = esportatore(m);
    await primo.e.giro();
    expect(primo.codici()).not.toContain('export_in_ritardo');
    expect((await admin.query('SELECT valore FROM impostazioni WHERE chiave = $1', [CHIAVE_CONFIGURATO_DAL])).rows[0].valore).toBe(orologio.toISOString());
    avanti(25 * ORA);
    const riavviato = esportatore(m);
    await riavviato.e.giro();
    expect(riavviato.notif.lista.filter((x) => x.codice === 'export_in_ritardo').map((x) => x.dettagli)).toEqual([{ tipo: 'operazioni' }, { tipo: 'accessi' }, { tipo: 'accessi_admin' }]);
    expect((await riavviato.e.stato()).flussi.map((x) => x.in_ritardo)).toEqual([true, true, true]);
    m.stato.guasto = undefined;
    const ok = esportatore(m);
    await ok.e.giro();
    expect(ok.codici()).not.toContain('export_in_ritardo');
  });

  it('segreti, token e indirizzi di upload mai nei log, negli avvisi e nello stato', async () => {
    const m = mondo();
    await operazione('a');
    await pronte();
    const { righe, logger } = logCatturato();
    const { default: Fastify } = await import('fastify');
    const log = Fastify({ logger }).log;
    const tutto: string[] = [];
    for (const guasto of [(u: URL) => (u.pathname.startsWith('/upload/') ? ('rete' as const) : undefined), (u: URL) => (u.pathname.endsWith('/token') ? json({ error: KC_SECRET }, 401) : undefined), () => 'rete' as const]) {
      m.stato.guasto = guasto;
      const t = esportatore(m, { log });
      await t.e.giro({ forza: true });
      tutto.push(JSON.stringify(t.notif.lista), JSON.stringify(await t.e.stato()));
    }
    tutto.push(righe.join(''), JSON.stringify((await admin.query('SELECT * FROM export_cursore')).rows));
    expect(righe.length).toBeGreaterThan(0);
    for (const s of [APP_KEY, KC_SECRET, 'TOKEN-B2', 'TOKEN-UPLOAD', 'TOKEN-KC', 'URL-SEGRETO', Buffer.from(`0012345678ab:${APP_KEY}`).toString('base64')]) expect(tutto.join(''), s).not.toContain(s);
  });
});

describe('export: rotazione della chiave e lettura sul Mac', () => {
  it('il kid vecchio resta necessario 12 mesi e 7 giorni; i file di prima e di dopo si aprono', async () => {
    const m = mondo();
    const cif = creaCifraturaRotabile({ chiavi: new Map([[1, K1], [2, K2]]), attiva: 1 });
    const { e } = esportatore(m, { cifratura: cif });
    await operazione('a');
    await pronte();
    await e.giro();
    const primoFile = new Date(orologio);
    cif.impostaAttiva(2);
    await operazione('b');
    await pronte();
    avanti(ORA);
    await e.giro();
    expect(nomiDi(m, 'operazioni').map((n) => analizzaFile(m.file.get(n)!).intestazione.kid)).toEqual([1, 2]);
    const rot = (quando: Date) => creaRotazioneChiave({ pool, cifratura: cif, kidFile: 1, notif: notificheFinte(), log: logMuto, ora: () => quando }).stato();
    const fino = new Date(primoFile);
    fino.setUTCMonth(fino.getUTCMonth() + 12);
    fino.setUTCDate(fino.getUTCDate() + 7);
    const prima = await rot(new Date(fino.getTime() - 60_000));
    expect(prima.kid_non_piu_usati).toEqual([]);
    expect(prima.kid_trattenuti_export).toEqual([{ kid: 1, fino_al: fino.toISOString() }]);
    expect(prima.valori_per_kid.find((x) => x.kid === 1)!.serve_export_fino_al).toBe(fino.toISOString());
    expect((await rot(new Date(fino.getTime() + 60_000))).kid_non_piu_usati).toEqual([1]);
    expect(verificaCartella(scarica(m), chiaviPerLettura()).errori).toEqual([]);
    expect(verificaCartella(scarica(m), creaCifratura({ chiavi: new Map([[2, K2]]), attiva: 2 })).errori.join()).toContain('manca la chiave 1');
  });

  it('stato dell’archivio non affidabile (tabella vuota, assente o B2 più avanti): nessuna chiave è dichiarata libera', async () => {
    const m = mondo();
    const cif = creaCifraturaRotabile({ chiavi: new Map([[1, K1], [2, K2]]), attiva: 1 });
    const rot = () => creaRotazioneChiave({ pool, cifratura: cif, kidFile: 1, notif: notificheFinte(), log: logMuto }).stato();
    const liberi = async () => ({ liberi: (await rot()).kid_non_piu_usati, incerto: (await rot()).kid_export_incerto });
    // mai configurato
    expect(await liberi()).toEqual({ liberi: [2], incerto: false });
    await operazione('a');
    await pronte();
    await esportatore(m, { cifratura: cif }).e.giro();
    expect(await liberi()).toEqual({ liberi: [2], incerto: false });
    // 011 riapplicata dopo un rollback: tabella senza file
    await admin.query('ALTER TABLE export_cursore DISABLE TRIGGER USER');
    await admin.query(`UPDATE export_cursore SET sequenza = 0, ultimo_hash = NULL, cursore_txid = NULL, cursore_id = NULL, chiavi = '{}', ultimo_errore = NULL`);
    await admin.query('ALTER TABLE export_cursore ENABLE TRIGGER USER');
    expect(await liberi()).toEqual({ liberi: [], incerto: true });
    // B2 più avanti: resta segnato anche se dopo B2 non risponde
    avanti(ORA);
    await esportatore(m, { cifratura: cif }).e.giro();
    m.stato.guasto = () => 'rete';
    avanti(ORA);
    await esportatore(m, { cifratura: cif }).e.giro();
    expect((await cursore('operazioni')).ultimo_errore).toBe('b2_avanti');
    expect(await liberi()).toEqual({ liberi: [], incerto: true });
    // tabella assente (rollback)
    await admin.query('ALTER TABLE export_cursore RENAME TO export_cursore_via');
    try {
      expect(await liberi()).toEqual({ liberi: [], incerto: true });
    } finally {
      await admin.query('ALTER TABLE export_cursore_via RENAME TO export_cursore');
    }
  });

  it('il verificatore regge un doppione non collegato e l’inizio parziale; segnala mancanti, alterati e scambiati', async () => {
    const m = mondo();
    const { e } = esportatore(m, { limiti: { righe: 1 } });
    for (const c of ['a', 'b', 'c']) await operazione(c);
    await pronte();
    await e.giro();
    const [n1, n2, n3] = nomiDi(m, 'operazioni') as [string, string, string];
    const chiavi = chiaviPerLettura();
    const verifica = (cambia: (f: Map<string, Buffer>) => void, parziale = false) => {
      const copia = { ...m, file: new Map(m.file) };
      cambia(copia.file);
      return verificaCartella(scarica(copia), chiavi, { parziale });
    };
    const bene = verifica(() => undefined);
    expect(bene.errori).toEqual([]);
    expect(bene.flussi[0]!.righe.map((r) => JSON.parse(r).chi)).toEqual(['a', 'b', 'c']);

    // doppione del file 2 lasciato da un tentativo interrotto
    const doppio = chiavi.cifraFile({ flusso: 'operazioni', sequenza: 2, precedente: decifra(m, n2).intestazione.precedente as string, righe: 1, da: '', a: '' }, Buffer.from('{"chi":"b"}\n'));
    const conDoppio = verifica((f) => void f.set(`registro/operazioni/2026/12/0000000002-${createHash('sha256').update(doppio).digest('hex').slice(0, 16)}.jsonl.enc`, doppio));
    expect(conDoppio.errori).toEqual([]);
    expect(conDoppio.avvisi.join()).toContain('doppione');
    expect(conDoppio.flussi[0]!.righe).toHaveLength(3);

    expect(verifica((f) => void f.delete(n2)).errori.join()).toContain('MANCA il file numero 2');
    expect(verifica((f) => void f.delete(n1)).errori.join()).toContain("MANCA l'inizio");
    expect(verifica((f) => void f.delete(n1), true).errori).toEqual([]);
    const rotto = Buffer.from(m.file.get(n3)!);
    rotto[rotto.length - 1]! ^= 1;
    expect(verifica((f) => void f.set(n3, rotto)).errori.join()).toContain('ALTERATO');
    expect(verifica((f) => (f.set(n1, m.file.get(n2)!), void f.set(n2, m.file.get(n1)!))).errori.join()).toContain('FUORI ORDINE');
    // intestazione ritoccata: l'autenticazione fallisce
    const testa = Buffer.from(m.file.get(n2)!.toString('latin1').replace('"righe":1', '"righe":9'), 'latin1');
    expect(verifica((f) => void f.set(n2, testa)).errori.join()).toContain('non si apre');
  });

  it('la lettura dichiara che non vede gli ultimi file mancanti né i flussi assenti', () => {
    const nota = notaCompletezza([{ flusso: 'operazioni', ultimo: 7 } as FlussoVerificato]).join('\n');
    expect(nota).toContain('NON rileva');
    expect(nota).toContain('operazioni: 7');
    expect(nota).toContain('nessun file di: accessi, accessi_admin');
    expect(nota).toContain('scripts/rilascio/verifica-011.sh');
  });

  it('la chiave si legge dalla copia di riserva fatta con openssl', () => {
    const cartella = cartellaTemp();
    const chiave = `CIFRATURA_CHIAVI=1:${K1.toString('base64')}\nCIFRATURA_KID_ATTIVO=1\n`;
    const uscita = join(cartella, 'copia.enc');
    execFileSync('openssl', ['enc', '-aes-256-cbc', '-pbkdf2', '-iter', '600000', '-salt', '-pass', 'pass:passphrase-di-prova', '-out', uscita], { input: chiave });
    const testo = apriCopiaRiserva(readFileSync(uscita), 'passphrase-di-prova');
    expect(testo).toBe(chiave);
    expect(() => apriCopiaRiserva(readFileSync(uscita), 'sbagliata-sbagliata')).toThrow(/passphrase/);
    const f = chiaviPerLettura().cifraFile({ flusso: 'accessi' }, Buffer.from('x'));
    expect(cifraturaDaTesto(testo).decifraFile(f).chiaro.toString()).toBe('x');
    expect(cifraturaDaTesto(`1:${K1.toString('base64')}`).decifraFile(f).chiaro.toString()).toBe('x');
  });

  it('il client B2 non segue reindirizzamenti e non cita l’indirizzo negli errori', async () => {
    const b2 = creaB2({ keyId: 'a', appKey: 'b', bucket: BUCKET, fetchFn: (async (_u: unknown, i?: RequestInit) => (expect(i!.redirect).toBe('manual'), new Response(null, { status: 302 }))) as typeof fetch });
    await expect(b2.controlla()).rejects.toThrow(/^b2_risposta$/);
  });
});

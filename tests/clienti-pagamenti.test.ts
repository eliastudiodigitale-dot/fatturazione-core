// Scheda cliente dei pagamenti Stripe e GoCardless (#111.5): il worker cerca la scheda in CLIENTI per P.IVA o email (regole dei doppioni #96, #98), la collega
// alla task del documento (cliente-rif) o la crea in stato "in lavorazione" col Business dell'attività. Nel DB e nei log nessun dato del cliente (#59, #74, #97).
// ClickUp, Stripe e GoCardless finti; Postgres di test.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { identificativiDi } from '../src/clienti-pagamenti.js';
import type { GcApi } from '../src/gocardless.js';
import { transitoProcesso } from '../src/transito.js';
import { giroWorker, type DepsWorker } from '../src/worker.js';
import { ClickUpFinto, admin, cfgTest, notificheFinte, poolApp, riservaTest, svuota, conConfigurati } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const RETI = '901510121735';
const LISTA_DOC = 'lista-fatture';
const LISTA_CLI = 'lista-clienti';
const CAMPO_REL = 'f-rel';
const FONTI = ['stripe', 'gocardless'];

const PIVA_1 = '12345678903'; // valida
const PIVA_2 = '00000000018'; // valida

// Dati personali di prova: non devono comparire in DB, log o avvisi.
const SENSIBILI = ['Mario Rossi', 'Rossi Srl', 'Verdi Srl', 'mario@rossi.example', 'info@verdi.example', 'Via Roma 1', '20100', 'Milano', PIVA_1, PIVA_2];

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('f-az', 'Azienda', 'short_text'),
  campo('f-piva', 'P.iva', 'short_text'),
  campo('f-cf', 'C.F.', 'short_text'),
  campo('f-mail', 'email lavoro', 'email'),
  campo('f-tel', 'telefono', 'phone'),
  campo('f-cel', 'cellulare', 'phone'),
  campo('f-ind', 'Indirizzo', 'short_text'),
];
const CAMPI_DOC = (): CampoLista[] => [campo(CAMPO_REL, 'Cliente', 'tasks'), campo('f-biz-d', 'Business', 'drop_down', ['visual', 'reti', 'heyciar'])];

// Senza gli id delle variabili CLICKUP_CLIENTI_CAMPO_*: i campi si trovano per nome (#86).
const cfg = cfgTest({ CLICKUP_CLIENTI_CAMPO_EMAIL_ID: undefined, CLICKUP_CLIENTI_CAMPO_PIVA_ID: undefined, CLICKUP_CLIENTI_CAMPO_CF_ID: undefined, CLICKUP_CLIENTI_CAMPO_TELEFONO_ID: undefined, CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: undefined });

function scenario() {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(LISTA_CLI, CAMPI_CLIENTI());
  finto.campiPerLista.set(LISTA_DOC, conConfigurati(CAMPI_DOC()));
  return finto;
}
const cli = (finto: ClickUpFinto, id: string, nome: string, campi: Record<string, string | null>, extra: Record<string, unknown> = {}) => finto.aggiungiCrm(LISTA_CLI, { id, nome, campi, ...extra });

/** Log che raccoglie tutto ciò che il worker scrive, per controllare che non ci siano dati del cliente. */
function logRaccolto() {
  const righe: string[] = [];
  const f = (o: unknown, m?: string) => void righe.push(JSON.stringify([o, m]));
  const l = { info: f, warn: f, error: f, debug: f, fatal: f, trace: f, child: () => l, level: 'info', silent: () => {} };
  return { righe, log: l as never };
}

interface Esito {
  deps: DepsWorker & { notif: ReturnType<typeof notificheFinte> };
  righe: string[];
}
function deps(api: ClickUpFinto, extra: Partial<DepsWorker> = {}): Esito {
  const { righe, log } = logRaccolto();
  return { deps: { pool, api, cfg: cfg.clickup!, log, crm: cfg.crm, ...extra, notif: notificheFinte() }, righe };
}

const CLIENTE_STRIPE = { nome: 'Mario Rossi', email: 'mario@rossi.example', partita_iva: PIVA_1, indirizzo: { via: 'Via Roma 1', cap: '20100', citta: 'Milano', paese: 'IT' } };

async function emetti(o: { ref?: string; fonte?: 'stripe' | 'gocardless'; business?: string | null; cliente?: Record<string, unknown>; conTransito?: boolean; datiFonte?: Record<string, unknown> } = {}) {
  const ref = o.ref ?? 'stripe|in_1|fattura';
  const righe = [{ descrizione: 'Canone', importo: 100 }];
  await riservaTest(pool, {
    ref,
    tipo: 'fattura',
    fonte: o.fonte ?? 'stripe',
    business: o.business === undefined ? RETI : o.business,
    payload: { righe, dati_fonte: o.datiFonte ?? { stripe: { invoice_id: 'in_1' } } },
  });
  if (o.conTransito !== false) transitoProcesso.metti(ref, { cliente: o.cliente ?? CLIENTE_STRIPE, righe });
  return ref;
}

const schedeCreate = (finto: ClickUpFinto) => [...finto.task].filter(([, v]) => v.lista === LISTA_CLI);
const taskDocumento = (finto: ClickUpFinto) => [...finto.task].filter(([, v]) => v.lista === LISTA_DOC);
const campiDi = (finto: ClickUpFinto, id: string) => Object.fromEntries(finto.task.get(id)!.t!.campi.map((c) => [c.id, c.value]));
const statoDoc = async (ref: string) => (await admin.query('SELECT stato FROM documenti WHERE ref = $1', [ref])).rows[0]?.stato as string | undefined;
const codici = (e: Esito) => e.deps.notif.lista.map((n) => n.codice);
const anomalia = (e: Esito) => e.deps.notif.lista.find((n) => n.codice === 'pagamento_cliente_non_collegato')?.dettagli as Record<string, unknown> | undefined;

/** Tutto ciò che il servizio ha scritto nel DB, come testo. */
async function dumpDb() {
  const out: unknown[] = [];
  for (const t of ['documenti', 'storico', 'audit_log', 'avvisi', 'eventi_ricevuti']) out.push((await admin.query(`SELECT * FROM ${t}`)).rows);
  return JSON.stringify(out);
}

describe('scheda cliente dei pagamenti: ricerca e collegamento', () => {
  it('trovato per P.IVA (anche con prefisso IT): collega la scheda, non ne crea un\'altra', async () => {
    const finto = scenario();
    cli(finto, 'c1', 'Rossi', { 'f-biz': 'reti', 'f-piva': `IT${PIVA_1}` });
    const ref = await emetti();
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual(['c1']);
    expect(await statoDoc(ref)).toBe('creato');
    expect(codici(e)).not.toContain('pagamento_cliente_non_collegato');
    expect(finto.perCategoria.interattiva).toBe(0); // corsia background
  });

  it('trovato per email (maiuscole e spazi non contano) quando la P.IVA non c\'è', async () => {
    const finto = scenario();
    cli(finto, 'c1', 'Rossi', { 'f-biz': 'reti', 'f-mail': ' Mario@Rossi.example ' });
    await emetti({ cliente: { nome: 'Mario Rossi', email: 'MARIO@rossi.example' } });
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual(['c1']);
  });

  it('P.IVA ed email della stessa scheda: una sola corrispondenza, si collega', async () => {
    const finto = scenario();
    cli(finto, 'c1', 'Rossi', { 'f-biz': 'reti', 'f-piva': PIVA_1, 'f-mail': 'mario@rossi.example' });
    await emetti();
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual(['c1']);
    expect(codici(e)).not.toContain('pagamento_cliente_non_collegato');
  });

  it('una scheda nello stato "archiviato" della lista conta come trovata (#98)', async () => {
    const finto = scenario();
    cli(finto, 'c-arch', 'Rossi', { 'f-piva': PIVA_1 }, { stato: { nome: 'archiviato', tipo: 'closed' } });
    await emetti();
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual(['c-arch']);
  });

  it('una scheda archiviata con l\'archiviazione di ClickUp non conta: se ne crea una nuova', async () => {
    const finto = scenario();
    cli(finto, 'c-vecchia', 'Rossi', { 'f-piva': PIVA_1 });
    finto.archiviate.add('c-vecchia');
    await emetti();
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(1);
  });

  it('le subtask (referenti) non sono schede cliente: la P.IVA di un referente non conta', async () => {
    const finto = scenario();
    cli(finto, 'c-padre', 'Altro', {});
    cli(finto, 'ref1', 'Referente', { 'f-mail': 'mario@rossi.example' }, { parent: 'c-padre' });
    await emetti();
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(1);
    expect(taskDocumento(finto)[0]![1].collegati).not.toContain('ref1');
  });
});

describe('scheda cliente dei pagamenti: creazione', () => {
  it('non trovato: crea la scheda in stato "in lavorazione" col Business dell\'attività, e la collega', async () => {
    const finto = scenario();
    cli(finto, 'c-altro', 'Altro', { 'f-piva': PIVA_2, 'f-mail': 'info@verdi.example' });
    const ref = await emetti();
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    const nuove = schedeCreate(finto);
    expect(nuove).toHaveLength(1);
    const [id, v] = nuove[0]!;
    expect(v.t!.stato).toBe('in lavorazione');
    expect(v.t!.nome).toBe('Mario Rossi');
    expect(v.t!.parent).toBeUndefined();
    const c = campiDi(finto, id);
    expect(c['f-biz']).toBe('o-reti');
    expect(c['f-piva']).toBe(PIVA_1);
    expect(c['f-mail']).toBe('mario@rossi.example');
    expect(c['f-az']).toBe('Mario Rossi'); // c'è una P.IVA: cliente aziendale
    expect(String(c['f-ind'])).toContain('Via Roma 1');
    expect(Object.keys(c)).not.toContain('f-cel'); // niente cellulare
    expect(Object.keys(c)).not.toContain('f-tel');
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([id]);
    expect(await statoDoc(ref)).toBe('creato');
    // Il legame documento-cliente vive solo in ClickUp e nell'archivio in RAM, che a fine procedura si svuota: né documenti né storico hanno l'id della scheda
    // (resta solo nel registro operazioni, come oggetto della creazione, #96).
    expect(transitoProcesso.ha(ref)).toBe(false);
    const legami = JSON.stringify([(await admin.query('SELECT * FROM documenti')).rows, (await admin.query('SELECT * FROM storico')).rows]);
    expect(legami).not.toContain(id);
  });

  it('GoCardless con ragione sociale: titolo e Azienda dalla ragione sociale, solo email', async () => {
    const finto = scenario();
    await emetti({ ref: 'gocardless|PM1|fattura', fonte: 'gocardless', cliente: { ragione_sociale: 'Verdi Srl', email: 'info@verdi.example' }, datiFonte: { gocardless: { payment_id: 'PM1' } } });
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    const [id, v] = schedeCreate(finto)[0]!;
    expect(v.t!.nome).toBe('Verdi Srl');
    const c = campiDi(finto, id);
    expect(c['f-az']).toBe('Verdi Srl');
    expect(c['f-mail']).toBe('info@verdi.example');
    expect(c['f-piva']).toBeUndefined();
  });

  it('il registro operazioni ha l\'id della scheda e i NOMI dei campi, mai i valori', async () => {
    const finto = scenario();
    await emetti();
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    const id = schedeCreate(finto)[0]![0];
    const r = (await admin.query(`SELECT chi, azione, oggetto, business, dettagli FROM audit_log WHERE azione = 'cliente.creato'`)).rows;
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ chi: 'servizio:stripe', oggetto: id, business: RETI });
    expect(r[0].dettagli.campi).toEqual(expect.arrayContaining(['nome', 'business', 'partitaIva', 'email']));
    for (const v of SENSIBILI) expect(JSON.stringify(r)).not.toContain(v);
  });

  it('due pagamenti dello stesso cliente nello stesso giro: la scheda si crea una volta sola', async () => {
    const finto = scenario();
    await emetti({ ref: 'stripe|in_1|fattura' });
    await emetti({ ref: 'stripe|in_2|fattura' });
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 2 });
    expect(schedeCreate(finto)).toHaveLength(1);
    const [id] = schedeCreate(finto)[0]!;
    for (const [, t] of taskDocumento(finto)) expect(t.collegati).toEqual([id]);
  });
});

describe('scheda cliente dei pagamenti: dati non affidabili (fail closed)', () => {
  it('ambiguo: P.IVA ed email portano a schede diverse: nessuna scrittura, nessun collegamento, avviso non critico', async () => {
    const finto = scenario();
    cli(finto, 'c-piva', 'A', { 'f-piva': PIVA_1 });
    cli(finto, 'c-mail', 'B', { 'f-mail': 'mario@rossi.example' });
    const ref = await emetti();
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 }); // la fattura non si blocca
    expect(schedeCreate(finto).filter(([id]) => id.startsWith('t'))).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([]);
    expect(await statoDoc(ref)).toBe('creato');
    expect(anomalia(e)).toMatchObject({ ref, causa: 'cliente_ambiguo' });
    expect(finto.campiImpostati).toHaveLength(0);
    expect(finto.aggiornamenti).toHaveLength(0);
  });

  it('più schede con la stessa P.IVA: ambiguo', async () => {
    const finto = scenario();
    cli(finto, 'c1', 'A', { 'f-piva': PIVA_1 });
    cli(finto, 'c2', 'B', { 'f-piva': `IT${PIVA_1}` });
    await emetti();
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto).filter(([id]) => id.startsWith('t'))).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([]);
    expect(anomalia(e)).toMatchObject({ causa: 'cliente_ambiguo' });
  });

  it('senza P.IVA né email: niente creazione, solo avviso', async () => {
    const finto = scenario();
    const ref = await emetti({ cliente: { nome: 'Mario Rossi', indirizzo: { via: 'Via Roma 1' } } });
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([]);
    expect(anomalia(e)).toMatchObject({ ref, causa: 'senza_identificativi' });
  });

  it('una P.IVA non valida (estera) vale "assente": si cerca per email', async () => {
    expect(identificativiDi({ cliente: { partita_iva: 'DE123456789', email: 'A@b.example' } })).toMatchObject({ piva: null, email: 'a@b.example' });
    expect(identificativiDi({ cliente: { partita_iva: '12345678900' } }).piva).toBeNull(); // cifra di controllo sbagliata
    expect(identificativiDi({ cliente: { partita_iva: `IT ${PIVA_1}` } }).piva).toBe(PIVA_1);
  });

  it('campo P.iva doppio nella lista CLIENTI: non si cerca e non si crea', async () => {
    const finto = scenario();
    finto.campiPerLista.set(LISTA_CLI, [...CAMPI_CLIENTI(), campo('f-piva2', 'P.iva', 'short_text')]);
    await emetti();
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([]);
    expect(anomalia(e)).toMatchObject({ causa: 'campi_non_affidabili' });
  });

  it('attività senza voce nel campo Business: non si crea', async () => {
    const finto = scenario();
    finto.nomiSpazio.set('900000000009', 'sconosciuta');
    await emetti({ business: '900000000009' });
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(anomalia(e)).toMatchObject({ causa: 'voce_business_mancante' });
  });

  it('documento senza attività: non si crea', async () => {
    const finto = scenario();
    await emetti({ business: null });
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(anomalia(e)).toMatchObject({ causa: 'attivita_mancante' });
  });

  it('la lista dei documenti senza campo cliente-rif: né ricerca né creazione', async () => {
    const finto = scenario();
    finto.campiPerLista.set(LISTA_DOC, conConfigurati([campo('f-biz-d', 'Business', 'drop_down', ['reti'])]));
    await emetti();
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(anomalia(e)).toMatchObject({ causa: 'campo_cliente_mancante' });
  });

  it('un rifiuto definitivo di ClickUp (4xx) sulla scheda: avviso, il documento va avanti', async () => {
    const finto = scenario();
    finto.faiFallire = (op, arg) => (op === 'crea' && arg.taskId === undefined && finto.task.size >= 1 ? new ErroreClickUp(400, 'valore') : undefined);
    await emetti();
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(anomalia(e)).toMatchObject({ causa: 'clickup_rifiutato', status: 400 });
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([]);
  });

  it('un rifiuto definitivo di ClickUp (4xx) sul collegamento della scheda alla task: avviso senza dati, il documento va avanti', async () => {
    const finto = scenario();
    const ref = await emetti();
    finto.collegaProgetto = async () => {
      throw new ErroreClickUp(400, 'relazione non valida');
    };
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(await statoDoc(ref)).toBe('creato');
    expect(anomalia(e)).toMatchObject({ causa: 'clickup_rifiutato', status: 400, ref, fonte: 'stripe' });
    expect(JSON.stringify(anomalia(e))).not.toMatch(/Rossi|rossi\.example|Via Roma/);
    expect(schedeCreate(finto)).toHaveLength(1);
    expect(taskDocumento(finto)).toHaveLength(1);
  });
});

describe('scheda cliente dei pagamenti: guasti e ripartenze', () => {
  it('ClickUp non disponibile (503) sul collegamento: il documento resta riservato, al giro dopo si ritenta senza creare due schede', async () => {
    const finto = scenario();
    const ref = await emetti();
    const orig = finto.collegaProgetto.bind(finto);
    let guasto = true;
    finto.collegaProgetto = async (t, c, p) => {
      if (guasto) throw new ErroreClickUp(503, 'giù');
      return orig(t, c, p);
    };
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 0 });
    expect(await statoDoc(ref)).toBe('riservato');
    expect(anomalia(e)).toBeUndefined();
    expect(schedeCreate(finto)).toHaveLength(1);
    guasto = false;
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(await statoDoc(ref)).toBe('creato');
    expect(schedeCreate(finto)).toHaveLength(1);
    expect(taskDocumento(finto)).toHaveLength(1);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([schedeCreate(finto)[0]![0]]);
  });

  it('crash tra la creazione della scheda e il collegamento: al giro dopo la scheda si ritrova, mai due', async () => {
    const finto = scenario();
    const ref = await emetti();
    const orig = finto.collegaProgetto.bind(finto);
    let ceduto = false;
    finto.collegaProgetto = async (t, c, p) => {
      if (!ceduto) {
        ceduto = true;
        throw new Error('processo interrotto');
      }
      return orig(t, c, p);
    };
    const e = deps(finto);
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(1);
    expect(await statoDoc(ref)).toBe('riservato');
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(1);
    expect(taskDocumento(finto)).toHaveLength(1);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([schedeCreate(finto)[0]![0]]);
    expect(await statoDoc(ref)).toBe('creato');
  });

  it('riavvio dopo il crash (archivio in RAM vuoto): GoCardless, i dati si rileggono dalla fonte e la scheda si ritrova', async () => {
    const finto = scenario();
    const ref = await emetti({ ref: 'gocardless|PM1|fattura', fonte: 'gocardless', cliente: { ragione_sociale: 'Verdi Srl', email: 'info@verdi.example' }, datiFonte: { gocardless: { payment_id: 'PM1' } } });
    const gc: GcApi = {
      pagamento: async () => ({ links: { mandate: 'MD1' }, amount: 10000, description: 'Canone' }),
      mandato: async () => ({ links: { customer: 'CU1' } }),
      cliente: async () => ({ company_name: 'Verdi Srl', email: 'info@verdi.example', address_line1: 'Via Roma 1' }),
      abbonamento: async () => ({}),
      pagamentiPerStato: async () => [],
    };
    const orig = finto.collegaProgetto.bind(finto);
    let ceduto = false;
    finto.collegaProgetto = async (t, c, p) => {
      if (!ceduto) {
        ceduto = true;
        throw new Error('processo interrotto');
      }
      return orig(t, c, p);
    };
    const e = deps(finto, { gc });
    await giroWorker(e.deps, FONTI);
    expect(schedeCreate(finto)).toHaveLength(1);
    transitoProcesso.svuota(); // il processo si riavvia: la RAM è vuota
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(1);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([schedeCreate(finto)[0]![0]]);
    expect(await statoDoc(ref)).toBe('creato');
  });

  it('ClickUp non risponde durante la ricerca: il documento resta riservato, si riprova al giro dopo senza doppioni', async () => {
    const finto = scenario();
    const ref = await emetti();
    const orig = finto.elencaTaskCrm.bind(finto);
    let guasto = true;
    finto.elencaTaskCrm = async (l, o) => {
      if (guasto && l === LISTA_CLI) throw new ErroreClickUp(503, 'giù');
      return orig(l, o);
    };
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 0 });
    expect(await statoDoc(ref)).toBe('riservato');
    expect(schedeCreate(finto)).toHaveLength(0);
    guasto = false;
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(1);
    expect(taskDocumento(finto)).toHaveLength(1);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([schedeCreate(finto)[0]![0]]);
  });

  it('ClickUp giù per tutto il giro: nulla si crea, poi riparte', async () => {
    const finto = scenario();
    const ref = await emetti();
    finto.giu = true;
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 0 });
    expect(await statoDoc(ref)).toBe('riservato');
    finto.giu = false;
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(1);
  });
});

describe('scheda cliente dei pagamenti: ambito', () => {
  it('fonte clickup (n8n, dashboard): nessuna ricerca né creazione in CLIENTI', async () => {
    const finto = scenario();
    await riservaTest(pool, { ref: 'p1|fattura|unica', tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { righe: [{ descrizione: 'r', importo: 10 }], dati_fonte: { clickup: { task_progetto_id: 'p1', campo_relationship_id: 'campo-rel' } } } });
    transitoProcesso.metti('p1|fattura|unica', { cliente: CLIENTE_STRIPE, righe: [{ descrizione: 'r', importo: 10 }] });
    const e = deps(finto);
    expect(await giroWorker(e.deps, ['clickup'])).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(finto.ultimiFiltri).toBeUndefined(); // elencaTaskCrm mai chiamata
  });

  it('CRM non configurato (senza crm nei deps): come prima, nessuna scheda', async () => {
    const finto = scenario();
    await emetti();
    const e = deps(finto, { crm: undefined });
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 1 });
    expect(schedeCreate(finto)).toHaveLength(0);
    expect(taskDocumento(finto)[0]![1].collegati).toEqual([]);
    expect(codici(e)).not.toContain('pagamento_cliente_non_collegato');
  });
});

describe('scheda cliente dei pagamenti: nessun dato personale in DB, log o avvisi', () => {
  it('dopo creazione, collegamento, ambiguità e salti: nulla di personale altrove che in ClickUp', async () => {
    const finto = scenario();
    cli(finto, 'c-piva', 'A', { 'f-piva': PIVA_2 });
    cli(finto, 'c-mail', 'B', { 'f-mail': 'info@verdi.example' });
    await emetti({ ref: 'stripe|in_1|fattura' }); // crea
    await emetti({ ref: 'stripe|in_2|fattura', cliente: { ragione_sociale: 'Verdi Srl', email: 'info@verdi.example', partita_iva: PIVA_2 } }); // ambiguo
    await emetti({ ref: 'stripe|in_3|fattura', cliente: { nome: 'Mario Rossi', indirizzo: { via: 'Via Roma 1', cap: '20100', citta: 'Milano' } } }); // senza identificativi
    const e = deps(finto);
    expect(await giroWorker(e.deps, FONTI)).toEqual({ creati: 3 });
    const testo = [await dumpDb(), e.righe.join('\n'), JSON.stringify(e.deps.notif.lista)].join('\n');
    for (const v of SENSIBILI) expect(testo, `contiene "${v}"`).not.toContain(v);
    expect(e.deps.notif.lista.filter((n) => n.codice === 'pagamento_cliente_non_collegato')).toHaveLength(2);
  });
});

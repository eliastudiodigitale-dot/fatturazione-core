// Promemoria di incasso e SDI (#203, #205) e fatture già incassate create in "complete". Postgres reale, ClickUp e Telegram finti, dati FINTI.
// Le date sono relative a oggi (Europe/Rome).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { creaAllineamento } from '../src/allineamento-clickup.js';
import { mezzanotteRoma } from '../src/api-crm.js';
import { MAX_TELEGRAM } from '../src/avvisi-catalogo.js';
import { creaArchivioAvvisi, pulisciAvvisi } from '../src/avvisi.js';
import { ErroreClickUp, type CampoLista, type StatoLista, type TaskCrm } from '../src/clickup.js';
import { creaNotificatore } from '../src/notifiche.js';
import { oggiRoma, registraPagamento } from '../src/pagamenti.js';
import { messaggioPromemoria, promemoriaDovuti, type DocumentoDiTask, type Promemoria } from '../src/promemoria-fatturazione.js';
import type { SignificatoStato, StatoTask } from '../src/storico-clickup.js';
import { FONTI_ESTERNE, FONTI_INTERNE, giroWorker, type DepsWorker } from '../src/worker.js';
import { ClickUpFinto, admin, cfgTest, logMuto, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const DOC = 'lista-doc';
const VISUAL = '90158195857';
const ENV = { CLICKUP_LIST_ID_FATTURA: DOC, CLICKUP_LIST_ID_PROFORMA: DOC };
const Y = Number(oggiRoma().slice(0, 4));
const giorniFa = (n: number) => new Date(Date.parse(`${oggiRoma()}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const ms = (g: string) => String(mezzanotteRoma(g).getTime());

const campo = (id: string, name: string, type: string, options: { id: string; name: string }[] = []): CampoLista => ({ id, name, type, options });
const CAMPI: CampoLista[] = [
  campo('campo-chiave', 'Chiave documento', 'short_text'),
  campo('campo-anno', 'Anno', 'number'),
  campo('campo-flag-p', 'pro-forma', 'checkbox'),
  campo('campo-flag-f', 'fattura', 'checkbox'),
  campo('campo-nr-p', 'nr-proforma', 'number'),
  campo('campo-nr-f', 'nr-fattura', 'number'),
  campo('campo-tot-p', 't-proforma', 'currency'),
  campo('campo-tot-f', 't-fattura', 'currency'),
  campo('campo-data', 'd-documento', 'date'),
  campo('d-fatt', 'd-fattura', 'date'),
  campo('campo-incasso', 'd-incasso', 'date'),
  campo('campo-pagata', 'pagata', 'checkbox'),
  campo('tipo', 'tipo-doc', 'short_text'),
  campo('nr-nota', 'nr-nota', 'number'),
  campo('biz', 'Business', 'drop_down', [{ id: 'v', name: 'visual' }]),
  campo('cli', 'cliente-rif', 'list_relationship'),
];
const stato = (nome: string, tipo: string, ordine: number): StatoLista => ({ nome, tipo, ordine, colore: null });
const STATI = [stato('bozza', 'open', 0), stato('annullata', 'unstarted', 1), stato('pf inviata', 'custom', 2), stato('pagata', 'done', 3), stato('concluso-cash', 'done', 4), stato('complete', 'closed', 5)];

interface T {
  stato?: string;
  pf?: number;
  ft?: number;
  data?: string | null;
  incasso?: string;
  modificata?: Date;
  archiviata?: boolean;
  tipoDoc?: string;
}
function task(finto: ClickUpFinto, id: string, o: T): TaskCrm {
  const campi: Record<string, string> = { 'campo-anno': String(Y), 'campo-tot-p': '1234.56' };
  if (o.pf !== undefined) campi['campo-nr-p'] = String(o.pf);
  if (o.ft !== undefined) campi['campo-nr-f'] = String(o.ft);
  if (o.data !== null) campi['campo-data'] = ms(o.data ?? giorniFa(12));
  if (o.incasso) campi['campo-incasso'] = ms(o.incasso);
  if (o.tipoDoc) campi['tipo'] = o.tipoDoc;
  return finto.aggiungiCrm(DOC, {
    id,
    nome: `F-${id} Render Villa Bianchi`,
    stato: { nome: o.stato ?? 'pf inviata', tipo: 'custom' },
    campi,
    modificata: o.modificata ?? new Date(Date.now() - 3_600_000),
    relazioni: { cli: [{ id: 'c1', nome: 'Mario Rossi' }] },
    ...(o.archiviata ? { archiviata: true } : {}),
  });
}

function telegramFinto() {
  const inviati: string[] = [];
  const t = { inviati, guasto: null as 'rifiuta' | 'rete' | null, fetchFn: undefined as unknown as typeof fetch };
  t.fetchFn = (async (_url: string, init: RequestInit) => {
    if (t.guasto === 'rete') throw new Error('rete');
    if (t.guasto === 'rifiuta') return new Response('{}', { status: 500 });
    inviati.push((JSON.parse(String(init.body)) as { text: string }).text);
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return t;
}

/** Allineamento e notificatore veri. Chiamare di nuovo con lo stesso finto e Telegram = riavvio del servizio. */
async function monta(finto = new ClickUpFinto(), tg = telegramFinto(), { caldo = true } = {}) {
  finto.campiPerLista.set(DOC, CAMPI);
  const notif = creaNotificatore(logMuto, { telegram: { token: 'token-di-prova', chatId: '1' }, fetchFn: tg.fetchFn, archivio: creaArchivioAvvisi(pool) });
  const orologio = { salto: 0 };
  const lettore = { campiLista: (l: string) => finto.campiLista(l), nomeSpazio: (s: string) => finto.nomeSpazio(s), taskDocumenti: (l: string) => finto.elencaTaskCrm(l) };
  const al = creaAllineamento({ pool, cu: cfgTest(ENV).clickup!, lettore, notif, log: logMuto, pronto: () => true, ora: () => Date.now() + orologio.salto });
  if (caldo) {
    orologio.salto = -5 * 60_000;
    await al.osserva();
    orologio.salto = 0;
  }
  const giro = async () => {
    await al.giro();
    await notif.attendi!();
  };
  const passa = (minuti: number) => void (orologio.salto += minuti * 60_000);
  return { finto, tg, al, notif, giro, passa };
}
const promemoria = async () => (await admin.query(`SELECT codice, gravita, testo, impronta, ripetizioni, ultimo_il FROM avvisi WHERE codice LIKE 'promemoria%' ORDER BY codice, testo`)).rows;
const invecchia = (giorni: number) => admin.query(`UPDATE avvisi SET creato_il = now() - make_interval(days => $1::int), ultimo_il = now() - make_interval(days => $1::int)`, [giorni]);

describe('quando è dovuto un promemoria', () => {
  const base = (x: Partial<StatoTask> & { significato: SignificatoStato }): StatoTask => ({ stato: 'x', attivita: null, incassoSegnato: false, numeroPf: 7, dataPf: '2026-05-01', anno: 2026, ...x });
  const uno = (t: StatoTask, oggi: string, documenti: DocumentoDiTask[] = []) => promemoriaDovuti([['k', t]], documenti, oggi);
  const soglie = (t: StatoTask, oggi: string, documenti: DocumentoDiTask[] = []) => uno(t, oggi, documenti).map((p) => p.soglia);
  const riga = (x: Partial<DocumentoDiTask> = {}): DocumentoDiTask => ({ tipo: 'proforma', numero: 7, anno: 2026, data: '2026-05-01', stato: 'creato', fonte: 'dashboard', clickup_task_id: 'k', ...x });

  it('9, 10, 19 e 20 giorni dalla data della proforma', () => {
    const t = base({ significato: 'aperta' });
    expect(soglie(t, '2026-05-10')).toEqual([]);
    expect(soglie(t, '2026-05-11')).toEqual(['incasso_10']);
    expect(soglie(t, '2026-05-20')).toEqual(['incasso_10']);
    expect(soglie(t, '2026-05-21')).toEqual(['incasso_20']);
    expect(uno(t, '2026-08-01')).toEqual([{ soglia: 'incasso_20', taskId: 'k', tipo: 'proforma', numero: 7, anno: 2026 }]);
  });

  it('SDI: 10 giorni dall’incasso; senza d-incasso vale la data della proforma', () => {
    const t = base({ significato: 'pagata', incasso: '2026-06-01', incassoSegnato: true });
    expect(soglie(t, '2026-06-10')).toEqual([]);
    expect(soglie(t, '2026-06-11')).toEqual(['sdi_10']);
    expect(soglie(base({ significato: 'pagata' }), '2026-05-10')).toEqual([]);
    expect(soglie(base({ significato: 'pagata' }), '2026-05-11')).toEqual(['sdi_10']);
    expect(uno(base({ significato: 'pagata', numeroFt: 3, dataFt: '2026-05-02' }), '2026-05-11')[0]).toMatchObject({ tipo: 'fattura', numero: 3 });
  });

  it('cambio d’ora: contano i giorni di calendario', () => {
    for (const [data, nove, dieci] of [['2026-03-22', '2026-03-31', '2026-04-01'], ['2026-10-18', '2026-10-27', '2026-10-28']] as const) {
      const t = base({ significato: 'aperta', dataPf: data });
      expect(soglie(t, nove)).toEqual([]);
      expect(soglie(t, dieci)).toEqual(['incasso_10']);
    }
  });

  it('mai per gli altri stati, archiviate, note di credito, incasso segnato, senza numero o senza data', () => {
    const oggi = '2026-09-01';
    for (const significato of ['completata', 'annullata', 'bozza', 'conclusa_contanti'] as const) expect(soglie(base({ significato }), oggi), significato).toEqual([]);
    expect(soglie(base({ significato: undefined as never }), oggi)).toEqual([]);
    expect(soglie(base({ significato: 'aperta', archiviata: true }), oggi)).toEqual([]);
    expect(soglie(base({ significato: 'pagata', notaCredito: true }), oggi)).toEqual([]);
    expect(soglie(base({ significato: 'aperta', incassoSegnato: true }), oggi)).toEqual([]);
    expect(soglie(base({ significato: 'aperta', numeroPf: undefined }), oggi)).toEqual([]);
    expect(soglie(base({ significato: 'aperta', dataPf: undefined }), oggi)).toEqual([]);
    expect(soglie(base({ significato: 'pagata', dataPf: undefined }), oggi)).toEqual([]);
  });

  it('ripiego sulla riga del DB della stessa task; riga annullata o fonte già incassata: niente', () => {
    const senza = base({ significato: 'aperta', dataPf: undefined, anno: undefined });
    expect(uno(senza, '2026-09-01', [riga({ anno: 2025 })])).toMatchObject([{ soglia: 'incasso_20', anno: 2025 }]);
    expect(soglie(senza, '2026-09-01', [riga({ clickup_task_id: 'altra' })])).toEqual([]);
    expect(soglie(base({ significato: 'aperta' }), '2026-09-01', [riga({ stato: 'annullato' })])).toEqual([]);
    for (const fonte of ['stripe', 'gocardless']) expect(soglie(base({ significato: 'pagata', numeroFt: 3 }), '2026-09-01', [riga({ tipo: 'fattura', numero: 3, fonte })])).toEqual([]);
  });

  it('il messaggio sta nel limite di Telegram e dice quanti restano fuori', () => {
    const voci: Promemoria[] = Array.from({ length: 900 }, (_, i) => ({ soglia: 'incasso_20', taskId: `k${i}`, tipo: 'proforma', numero: i + 1, anno: 2026 }));
    const m = messaggioPromemoria(voci, MAX_TELEGRAM);
    expect(m.length).toBeLessThanOrEqual(MAX_TELEGRAM);
    const messe = m.match(/\d+\/2026/g)!.length;
    expect(m).toContain(`Altri ${900 - messe}: portale > Gestione > Avvisi`);
  });
});

describe('invio dal giro di ClickUp', () => {
  function molte(finto: ClickUpFinto) {
    task(finto, 'idTaskA', { pf: 9, data: giorniFa(30) });
    task(finto, 'idTaskB', { pf: 7, data: giorniFa(20) });
    task(finto, 'idTaskC', { pf: 8, data: giorniFa(10) });
    task(finto, 'idTaskD', { pf: 5, stato: 'pagata', incasso: giorniFa(11), data: giorniFa(40) });
    task(finto, 'idTaskE', { pf: 6, data: giorniFa(9) });
    task(finto, 'idTaskF', { pf: 10, stato: 'complete', data: giorniFa(30) });
    task(finto, 'idTaskG', { pf: 11, stato: 'annullata', data: giorniFa(30) });
    task(finto, 'idTaskH', { pf: 12, stato: 'bozza', data: giorniFa(30) });
    task(finto, 'idTaskI', { pf: 13, stato: 'concluso-cash', data: giorniFa(30) });
    task(finto, 'idTaskL', { pf: 14, archiviata: true, data: giorniFa(30) });
    task(finto, 'idTaskM', { pf: 15, tipoDoc: 'nota-credito', data: giorniFa(30) });
  }
  const atteso = `Da incassare da 20 giorni: proforma 7/${Y}, 9/${Y}. Da incassare da 10 giorni: proforma 8/${Y}. Da inviare allo SDI: proforma 5/${Y}`;

  it('prima accensione: un solo messaggio, senza nomi, importi né id; una riga per documento e soglia', async () => {
    const m = await monta();
    molte(m.finto);
    await m.giro();
    expect(m.tg.inviati).toEqual([atteso]);
    for (const vietato of ['Mario', 'Rossi', 'Bianchi', '1234', 'idTask']) expect(m.tg.inviati[0] + JSON.stringify((await promemoria()).map((r) => r.testo)), vietato).not.toContain(vietato);
    const r = await promemoria();
    expect(r.map((x) => [x.codice, x.gravita, x.testo])).toEqual([
      ['promemoria_incasso_10', 'normale', `Da incassare da 10 giorni: proforma 8/${Y}`],
      ['promemoria_incasso_20', 'normale', `Da incassare da 20 giorni: proforma 7/${Y}`],
      ['promemoria_incasso_20', 'normale', `Da incassare da 20 giorni: proforma 9/${Y}`],
      ['promemoria_sdi_10', 'normale', `Da inviare allo SDI: proforma 5/${Y}`],
    ]);
    await m.giro();
    expect(m.tg.inviati).toHaveLength(1);
    expect(await promemoria()).toHaveLength(4);
  });

  it.each(['pagata', 'pagato'])('stato ClickUp "%s": avviso SDI dopo 10 giorni dall’incasso', async (nome) => {
    const m = await monta();
    task(m.finto, 'p', { pf: 5, stato: nome, incasso: giorniFa(10), data: giorniFa(40) });
    await m.giro();
    expect(m.tg.inviati).toEqual([`Da inviare allo SDI: proforma 5/${Y}`]);
  });

  it('riavvio, fermo di oltre 6 ore, riga letta e oltre 90 giorni: nessun secondo invio, e la pulizia non toglie le righe attuali', async () => {
    const a = await monta();
    task(a.finto, 'p', { pf: 7 });
    await a.giro();
    expect(a.tg.inviati).toHaveLength(1);
    await admin.query(`UPDATE avvisi SET letto_il = now(), letto_da = 'owner'`);
    await invecchia(1);
    a.passa(7 * 60);
    await a.giro();
    const b = await monta(a.finto, a.tg);
    await b.giro();
    await invecchia(100);
    const c = await monta(a.finto, a.tg);
    await c.giro();
    await pulisciAvvisi(pool);
    await c.giro();
    expect(a.tg.inviati).toHaveLength(1);
    const r = await promemoria();
    expect(r).toHaveLength(1);
    expect(r[0]!.ripetizioni).toBe(1);
    expect(Date.now() - r[0]!.ultimo_il.getTime()).toBeLessThan(60_000);
  });

  it('dai 10 ai 20 giorni parte il secondo avviso, una volta', async () => {
    const m = await monta();
    const t = task(m.finto, 'p', { pf: 7, data: giorniFa(10) });
    await m.giro();
    t.campi['campo-data'] = ms(giorniFa(20));
    await m.giro();
    await m.giro();
    expect(m.tg.inviati).toEqual([`Da incassare da 10 giorni: proforma 7/${Y}`, `Da incassare da 20 giorni: proforma 7/${Y}`]);
  });

  it('niente finché il giro non può scrivere, con ClickUp giù o con la task appena modificata', async () => {
    const m = await monta(new ClickUpFinto(), telegramFinto(), { caldo: false });
    const t = task(m.finto, 'p', { pf: 7 });
    await m.giro();
    expect(await promemoria()).toEqual([]);
    m.passa(5);
    m.finto.giu = true;
    await m.giro();
    expect(await promemoria()).toEqual([]);
    m.finto.giu = false;
    t.modificata = new Date(Date.now() + 5 * 60_000);
    await m.giro();
    expect(await promemoria()).toEqual([]);
    m.passa(6);
    await m.giro();
    expect(m.tg.inviati).toEqual([`Da incassare da 10 giorni: proforma 7/${Y}`]);
  });

  it('Telegram che fallisce e poi riesce: una riga sola, un messaggio solo', async () => {
    const m = await monta();
    task(m.finto, 'p', { pf: 7 });
    m.tg.guasto = 'rete';
    await m.giro();
    m.tg.guasto = 'rifiuta';
    await m.giro();
    expect(m.tg.inviati).toEqual([]);
    expect(await promemoria()).toHaveLength(1);
    m.tg.guasto = null;
    await m.giro();
    await m.giro();
    expect(m.tg.inviati).toEqual([`Da incassare da 10 giorni: proforma 7/${Y}`]);
    expect(await promemoria()).toHaveLength(1);
  });

  it('un invio in sospeso di un documento non più da avvisare non parte', async () => {
    const m = await monta();
    const t = task(m.finto, 'p', { pf: 7 });
    m.tg.guasto = 'rete';
    await m.giro();
    t.stato = { nome: 'complete', tipo: 'closed' };
    m.tg.guasto = null;
    await m.giro();
    expect(m.tg.inviati).toEqual([]);
  });

  it('Telegram guasto, poi la task diventa complete con modifica recente: non parte nulla, né allora né dopo la sospensione', async () => {
    const m = await monta();
    const t = task(m.finto, 'p', { pf: 7 });
    m.tg.guasto = 'rete';
    await m.giro();
    t.stato = { nome: 'complete', tipo: 'closed' };
    t.modificata = new Date();
    m.tg.guasto = null;
    await m.giro();
    expect(m.tg.inviati).toEqual([]);
    m.passa(6);
    await m.giro();
    expect(m.tg.inviati).toEqual([]);
  });

  it('una voce sospesa resta in coda: le altre partono subito, lei quando la sospensione finisce', async () => {
    const m = await monta();
    const t = task(m.finto, 'p', { pf: 7 });
    task(m.finto, 'q', { pf: 8 });
    m.tg.guasto = 'rifiuta';
    await m.giro();
    t.modificata = new Date();
    m.tg.guasto = null;
    await m.giro();
    expect(m.tg.inviati).toEqual([`Da incassare da 10 giorni: proforma 8/${Y}`]);
    m.passa(6);
    await m.giro();
    expect(m.tg.inviati.slice(1)).toEqual([`Da incassare da 10 giorni: proforma 7/${Y}`]);
  });

  it('un errore nei promemoria non fa fallire la lettura e nel log non ci sono dati', async () => {
    const finto = new ClickUpFinto();
    finto.campiPerLista.set(DOC, CAMPI);
    task(finto, 'p', { pf: 7 });
    const righe: string[] = [];
    const log = { warn: (o: object, msg: string) => void righe.push(JSON.stringify([o, msg])) };
    const notif = { ...notificheFinte(), promemoria: () => { throw new Error('Mario Rossi 1234'); } };
    const lettore = { campiLista: (l: string) => finto.campiLista(l), nomeSpazio: (s: string) => finto.nomeSpazio(s), taskDocumenti: (l: string) => finto.elencaTaskCrm(l) };
    const orologio = { salto: -5 * 60_000 };
    const al = creaAllineamento({ pool, cu: cfgTest(ENV).clickup!, lettore, notif, log, pronto: () => true, ora: () => Date.now() + orologio.salto });
    await al.osserva();
    orologio.salto = 0;
    expect(await al.forza()).toBe('aggiornato');
    expect(righe.join()).toContain('promemoria_falliti');
    for (const vietato of ['Mario', '1234']) expect(righe.join(), vietato).not.toContain(vietato);
  });

  it('"Aggiorna" durante il giro, e due servizi insieme: nessun doppio invio', async () => {
    const a = await monta();
    const b = await monta(a.finto, a.tg);
    task(a.finto, 'p', { pf: 7 });
    task(a.finto, 'q', { pf: 8 });
    await Promise.all([a.al.giro(), a.al.forza(), b.al.giro()]);
    await Promise.all([a.notif.attendi!(), b.notif.attendi!()]);
    expect(await promemoria()).toHaveLength(2);
    expect(a.tg.inviati.join(' ').match(/\d+\/\d{4}/g)!.sort()).toEqual([`7/${Y}`, `8/${Y}`]);
  });
});

describe('fatture Stripe e GoCardless in complete (#205)', () => {
  const cfg = cfgTest(ENV).clickup!;
  function scenario(stati = STATI) {
    const finto = new ClickUpFinto();
    finto.campiPerLista.set(DOC, CAMPI);
    finto.statiPerLista.set(DOC, stati);
    const deps: DepsWorker & { notif: ReturnType<typeof notificheFinte> } = { pool, api: finto, cfg, log: logMuto, notif: notificheFinte() };
    return { finto, deps };
  }
  /** Come gli elaboratori di Stripe e GoCardless: documento riservato e, se incassato, pagamento registrato. */
  const emetti = async (fonte: 'stripe' | 'gocardless' | 'dashboard', incassata = fonte !== 'dashboard') => {
    const d = await riservaTest(pool, { ref: `${fonte}|x|fattura`, tipo: 'fattura', fonte, business: VISUAL, payload: { righe: [{ importo: 29 }] } });
    if (incassata) await registraPagamento(pool, d.id, { importo: 29, data: oggiRoma(), metodo: 'altro', riferimento: `${fonte}:x`, da: `servizio:${fonte}` });
    return d;
  };
  const statiCreati = (finto: ClickUpFinto) => [...finto.task.values()].map((v) => v.t!.stato);
  const codici = (deps: ReturnType<typeof scenario>['deps']) => deps.notif.lista.map((a) => a.codice).filter((c) => c === 'clickup_stato_completato_mancante');

  it('la task nasce nello stato vero della lista; le altre fonti restano come prima', async () => {
    const { finto, deps } = scenario([...STATI.slice(0, 5), stato('Complete', 'closed', 5)]);
    await emetti('stripe');
    await emetti('gocardless');
    await emetti('dashboard');
    await giroWorker(deps, FONTI_ESTERNE);
    await giroWorker(deps, FONTI_INTERNE);
    expect(statiCreati(finto)).toEqual(['Complete', 'Complete', undefined]);
    expect(codici(deps)).toEqual([]);
  });

  it('lista senza quello stato: task creata come prima, numero non perso, un avviso solo', async () => {
    const { finto, deps } = scenario(STATI.slice(0, 5));
    await emetti('stripe');
    await emetti('gocardless');
    expect(await giroWorker(deps, FONTI_ESTERNE)).toEqual({ creati: 2 });
    expect(statiCreati(finto)).toEqual([undefined, undefined]);
    expect(codici(deps)).toEqual(['clickup_stato_completato_mancante']);
  });

  it.each([
    ['bozza', 'complete'],
    ['annullata', 'annullata'],
    ['concluso-cash', 'concluso-cash'],
  ])('task ritrovata per chiave nello stato "%s" -> "%s", senza doppioni', async (prima, dopo) => {
    const { finto, deps } = scenario();
    const d = await emetti('stripe');
    const id = await finto.creaTask(DOC, { nome: 'x', descrizione: '', stato: prima, campi: [{ id: 'campo-chiave', value: `fattura|${d.anno}|${d.numero}` }] });
    expect(await giroWorker(deps, FONTI_ESTERNE)).toEqual({ creati: 1 });
    expect(finto.task.size).toBe(1);
    expect((await finto.leggiTask(id)).stato.nome).toBe(dopo);
  });

  it('senza incasso registrato la task nasce come prima', async () => {
    const { finto, deps } = scenario();
    await emetti('gocardless', false);
    await giroWorker(deps, FONTI_ESTERNE);
    expect(statiCreati(finto)).toEqual([undefined]);
    expect(codici(deps)).toEqual([]);
  });

  it('ClickUp rifiuta lo stato sulla task ritrovata: il documento va avanti e c’è l’avviso', async () => {
    const { finto, deps } = scenario();
    const d = await emetti('stripe');
    const id = await finto.creaTask(DOC, { nome: 'x', descrizione: '', stato: 'bozza', campi: [{ id: 'campo-chiave', value: `fattura|${d.anno}|${d.numero}` }] });
    finto.faiFallire = (op) => (op === 'aggiorna' ? new ErroreClickUp(400, 'stato rifiutato') : undefined);
    expect(await giroWorker(deps, FONTI_ESTERNE)).toEqual({ creati: 1 });
    expect((await finto.leggiTask(id)).stato.nome).toBe('bozza');
    expect(deps.notif.lista.find((a) => a.codice === 'clickup_stato_completato_mancante')?.dettagli).toMatchObject({ task: id, status: 400 });
  });

  it('nel DB la fattura passa a inviato_sdi con un solo pagamento, e non genera avvisi SDI', async () => {
    const { finto, deps } = scenario();
    await emetti('stripe');
    await giroWorker(deps, FONTI_ESTERNE);
    const m = await monta(finto);
    finto.campiPerLista.set(DOC, CAMPI);
    await m.giro();
    const r = (await admin.query(`SELECT stato, totale::text AS totale, data_pagamento::text AS pagata, (SELECT count(*)::int FROM pagamenti) AS n FROM documenti`)).rows;
    expect(r).toEqual([{ stato: 'inviato_sdi', totale: '29.00', pagata: oggiRoma(), n: 1 }]);
    expect(await promemoria()).toEqual([]);
    expect((await admin.query(`SELECT codice FROM avvisi WHERE codice = 'documento_diverso_in_clickup'`)).rows).toEqual([]);
  });
});

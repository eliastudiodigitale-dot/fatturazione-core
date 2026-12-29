// Aggiornamento automatico da ClickUp (#189, #191): inserimento dei documenti, documenti già nel DB che seguono la task, freno, migrazione 012,
// stato mostrato, guardie sui documenti `storico` ed etichette delle attività (#187). Postgres reale, ClickUp finto, dati FINTI.
// Anni relativi a quello corrente: nel codice non c'è nessun anno fisso.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { creaAllineamento, osservaScritture } from '../src/allineamento-clickup.js';
import { mezzanotteRoma } from '../src/api-crm.js';
import type { CampoLista, TaskCrm } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { voceDi } from '../src/avvisi-catalogo.js';
import { cambiaStato, perRef, riepilogo } from '../src/documenti.js';
import { provaLockDocumento } from '../src/lock-documento.js';
import { oggiRoma, registraPagamento } from '../src/pagamenti.js';
import { riconcilia } from '../src/riconciliazione.js';
import { AUTH, ClickUpFinto, admin, cfgTest, costruisci, logCatturato, logMuto, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';
import { CONTAINER } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await admin.query('GRANT UPDATE (business, totale, data_riserva) ON documenti TO fatturazione_app');
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const VISUAL = '90158195857';
const RETI = '901510121735';
const DOC = 'lista-doc';
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  BREVO_API_KEY: 'chiave-brevo-di-prova',
  EMAIL_MITTENTE: 'fatture@studio.example',
  EMAIL_BCC_AMMINISTRAZIONE: 'amministrazione@studio.example',
  CLICKUP_LIST_ID_FATTURA: DOC,
  CLICKUP_LIST_ID_PROFORMA: DOC,
};
const adesso = () => Math.floor(Date.now() / 1000);
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: adesso() + 3600, auth_time: adesso() - 30 }, SEGRETO)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
});
const OWNER = cookie(['owner'], null, 'owner');
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
// Ambito che contiene anche un'etichetta che non è nella tabella delle attività.
const AMM_VECCHIA = cookie(['amministrazione'], [VISUAL, 'vecchia-etichetta.it'], 'amm2');

const Y = Number(oggiRoma().slice(0, 4));
const P = Y - 1;
const VECCHIA = 'gazzolaelia.it';
const SENSIBILI = ['Mario Rossi', 'Render Villa Bianchi'];
const FERMA = new Date(Date.now() - 3_600_000);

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
  campo('biz', 'Business', 'drop_down', [{ id: 'v', name: 'visual' }, { id: 'r', name: 'reti' }]),
  campo('cli', 'cliente-rif', 'list_relationship'),
];
const ms = (g: string) => String(mezzanotteRoma(g).getTime());

interface T {
  stato?: string;
  tipoStato?: string;
  anno?: number | string;
  pf?: number;
  ft?: number;
  totale?: number | null;
  totaleFt?: number;
  data?: string | null;
  dataFt?: string;
  incasso?: string;
  pagata?: boolean;
  biz?: string;
  cliente?: string;
  tipoDoc?: string;
  nota?: number;
  chiave?: string;
  modificata?: Date | null;
  archiviata?: boolean;
}
function campiTask(o: T): Record<string, string> {
  const campi: Record<string, string> = {};
  const metti = (k: string, v: unknown) => {
    if (v !== undefined && v !== null) campi[k] = String(v);
  };
  metti('campo-anno', o.anno);
  metti('campo-nr-p', o.pf);
  metti('campo-nr-f', o.ft);
  metti('campo-tot-p', o.totale === null ? undefined : (o.totale ?? 100));
  metti('campo-tot-f', o.totaleFt);
  if (o.data !== null) campi['campo-data'] = ms(o.data ?? `${P}-03-10`);
  if (o.dataFt) campi['d-fatt'] = ms(o.dataFt);
  if (o.incasso) campi['campo-incasso'] = ms(o.incasso);
  if (o.pagata) campi['campo-pagata'] = 'true';
  metti('biz', o.biz);
  metti('tipo', o.tipoDoc);
  metti('nr-nota', o.nota);
  metti('campo-chiave', o.chiave);
  return campi;
}
function task(finto: ClickUpFinto, id: string, o: T): TaskCrm {
  return finto.aggiungiCrm(DOC, {
    id,
    nome: `F-${id} Render Villa Bianchi`,
    stato: { nome: o.stato ?? 'pf inviata', tipo: o.tipoStato ?? 'custom' },
    campi: campiTask(o),
    modificata: o.modificata === undefined ? FERMA : o.modificata,
    ...(o.archiviata ? { archiviata: true } : {}),
    ...(o.cliente ? { relazioni: { cli: [{ id: 'c1', nome: o.cliente }] } } : {}),
  });
}

async function monta(logger?: unknown, { caldo = true, otp = false, env = {} as Record<string, string> } = {}) {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(DOC, CAMPI);
  const cfg = cfgTest({ ...ENV, ...env });
  const notif = notificheFinte();
  const orologio = { salto: 0 };
  const lettore = { campiLista: (l: string) => finto.campiLista(l), nomeSpazio: (s: string) => finto.nomeSpazio(s), taskDocumenti: (l: string) => finto.elencaTaskCrm(l) };
  const servizio = { pronto: true };
  const al = creaAllineamento({ pool, cu: cfg.clickup!, lettore, notif, log: logMuto, pronto: () => servizio.pronto, ora: () => Date.now() + orologio.salto });
  if (caldo) {
    // Servizio pronto da più dell'attesa prima della prima lettura.
    orologio.salto = -5 * 60_000;
    await al.osserva();
    orologio.salto = 0;
  }
  // Come in src/index.ts: le scritture riuscite degli stati aggiornano la vista in RAM.
  const clickup = osservaScritture(finto, (id, stato, lista) => al.scritto(id, stato, lista), (id) => al.scrivendo(id));
  const r = await costruisci({ pool, cfg, clickup, logger, allineamento: al, dashboard: { otpStepUp: otp } });
  const passa = (minuti: number) => void (orologio.salto += minuti * 60_000);
  return { ...r, clickup, finto, al, servizio, avvisi: notif.lista, avvisiApp: r.notif.lista, passa };
}
type M = Awaited<ReturnType<typeof monta>>;
const get = async (m: M, url: string, headers = OWNER) => m.app.inject({ method: 'GET', url, headers });
const elenco = async (m: M, query = '', headers = OWNER) => (await get(m, `/dashboard/api/documenti${query}`, headers)).json();
const documenti = async () =>
  (await admin.query(`SELECT ref, anno, tipo, numero, stato, fonte, business, clickup_task_id, totale::text AS totale, payload, data_pagamento::text AS pagata, metodo_pagamento FROM documenti ORDER BY anno, tipo, numero`)).rows;
const doc = async (tipo: string, numero: number) => (await documenti()).find((d) => d.tipo === tipo && d.numero === numero)!;
const contatori = async () => (await admin.query('SELECT anno, tipo, ultimo FROM contatori ORDER BY anno, tipo')).rows;
const contatore = (tipo: string, ultimo: number, anno = Y) => admin.query('INSERT INTO contatori (anno, tipo, ultimo) VALUES ($1, $2, $3) ON CONFLICT (anno, tipo) DO UPDATE SET ultimo = $3', [anno, tipo, ultimo]);
/** Tutto ciò che un giro potrebbe scrivere: identico prima e dopo = nessuna scrittura. */
const fotografia = async () =>
  JSON.stringify([
    (await admin.query('SELECT xmin::text, id FROM documenti ORDER BY id')).rows,
    (await admin.query('SELECT count(*)::int AS n FROM storico')).rows,
    (await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows,
    (await admin.query('SELECT count(*)::int AS n FROM audit_log')).rows,
  ]);
const nienteScritture = (finto: ClickUpFinto) => {
  expect(finto.campiImpostati).toEqual([]);
  expect(finto.modifiche.size).toBe(0);
  expect(finto.commentiAggiunti).toEqual([]);
  expect(finto.task.size).toBe(0);
};
const codici = (m: M) => m.avvisi.map((a) => a.codice);
const sistemare = async (m: M) => Object.fromEntries((await elenco(m)).da_sistemare.map((e: { url: string; motivo: string }) => [e.url.split('/').pop(), e.motivo]));

/** Un documento del servizio con la sua task. */
async function delServizio(ref: string, tipo: 'proforma' | 'fattura', taskId: string | null, business = VISUAL, importo = 100) {
  await riservaTest(pool, { ref, tipo, fonte: 'dashboard', business, payload: { righe: [{ importo }] } });
  if (taskId) await cambiaStato(pool, ref, 'creato', { clickupTaskId: taskId });
  return (await perRef(pool, ref))!;
}

describe('inserimento dei documenti di ClickUp', () => {
  it('alla prima lettura entrano le task ferme; 17 già nel DB si salta e la 9 si lega alla stessa task; rifatto, non scrive nulla', async () => {
    const m = await monta();
    await contatore('proforma', 16);
    const pf = await delServizio('dashboard|pf-x', 'proforma', 'k17', VISUAL, 500);
    await contatore('fattura', 9);
    task(m.finto, 'k17', { pf: pf.numero, ft: 9, anno: Y, data: oggiRoma(pf.data_riserva as Date), dataFt: oggiRoma(), totale: 500, stato: 'completato', biz: 'visual', chiave: `proforma|${Y}|17` });
    task(m.finto, 'vecchia', { pf: 3, anno: P - 4, data: `${P - 4}-03-10`, biz: 'reti' });
    const prima = await contatori();
    await m.al.giro();
    expect((await documenti()).map((d) => [d.anno, d.tipo, d.numero, d.fonte])).toEqual([[P - 4, 'proforma', 3, 'storico'], [Y, 'fattura', 9, 'storico'], [Y, 'proforma', 17, 'dashboard']]);
    expect(await doc('fattura', 9)).toMatchObject({ ref: `storico|${Y}|fattura|9`, stato: 'inviato_sdi', business: VISUAL, clickup_task_id: 'k17', totale: '500.00', payload: {}, pagata: oggiRoma(), metodo_pagamento: 'altro' });
    expect(await doc('proforma', 3)).toMatchObject({ business: RETI, stato: 'creato', pagata: null });
    expect(await contatori()).toEqual(prima);
    const audit = (await admin.query(`SELECT chi, azione, oggetto, dettagli FROM audit_log WHERE azione = 'storico.importato' ORDER BY oggetto`)).rows;
    expect(audit).toEqual([
      { chi: 'servizio:clickup', azione: 'storico.importato', oggetto: `storico|${P - 4}|proforma|3`, dettagli: { tipo: 'proforma', numero: 3, anno: P - 4 } },
      { chi: 'servizio:clickup', azione: 'storico.importato', oggetto: `storico|${Y}|fattura|9`, dettagli: { tipo: 'fattura', numero: 9, anno: Y } },
    ]);
    const foto = await fotografia();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    expect(codici(m)).toEqual([]);
    nienteScritture(m.finto);
    await m.app.close();
  });

  it('modificata da meno di 5 minuti: aspetta senza avvisi né elenco; entra quando è ferma', async () => {
    const m = await monta();
    task(m.finto, 'a', { pf: 1, anno: P, biz: 'visual', modificata: new Date() });
    task(m.finto, 'meta', { pf: 2, anno: P, totale: null, modificata: new Date() });
    await m.al.giro();
    expect(await documenti()).toEqual([]);
    expect(m.al.daSistemare()).toEqual([]);
    expect(codici(m)).toEqual([]);
    m.passa(6);
    await m.al.giro();
    expect((await documenti()).map((d) => d.numero)).toEqual([1]);
    expect(m.al.daSistemare().map((e) => e.task_id)).toEqual(['meta']);
    expect(codici(m)).toEqual(['clickup_documenti_da_sistemare']);
    await m.app.close();
  });

  it('senza data di modifica servono due giri identici; la lettura da pagina non conta', async () => {
    const m = await monta();
    const t = task(m.finto, 'a', { pf: 1, anno: P, modificata: null });
    await m.al.giro();
    expect(await documenti()).toEqual([]);
    m.passa(3);
    m.al.allApertura();
    await m.al.attendi();
    expect(await documenti()).toEqual([]);
    t.campi['campo-tot-p'] = '200';
    await m.al.giro();
    expect(await documenti()).toEqual([]);
    await m.al.giro();
    expect((await doc('proforma', 1)).totale).toBe('200.00');
    await m.app.close();
  });

  it('mappatura: stati, incasso, attività mai inventata, da sistemare con motivo; correzioni e avviso una volta', async () => {
    const m = await monta();
    const f = m.finto;
    task(f, 'a', { pf: 1, anno: P, stato: 'annullata', tipoStato: 'unstarted' });
    task(f, 'b', { pf: 2, anno: P, stato: 'concluso-cash', tipoStato: 'done', biz: 'reti' });
    task(f, 'c', { pf: 3, ft: 1, anno: P, stato: 'complete', tipoStato: 'closed', totaleFt: 120.5, dataFt: `${P}-04-02` });
    task(f, 'd', { pf: 4, ft: 2, anno: P, incasso: `${P}-05-05` });
    task(f, 'e', { pf: 5, ft: 3, anno: P });
    task(f, 'bz', { pf: 6, anno: P, stato: 'bozza', tipoStato: 'open' });
    task(f, 'boh', { pf: 7, anno: P, stato: 'stato nuovo', tipoStato: 'closed' });
    task(f, 'nd', { pf: 8, anno: P, data: null });
    const nt = task(f, 'nt', { pf: 9, anno: P, totale: null });
    task(f, 'vuota', {});
    task(f, 'fa', { ft: 4, anno: P, stato: 'annullata', tipoStato: 'unstarted' });
    task(f, 'nc', { nota: 1, tipoDoc: 'nota-credito', ft: 5 });
    task(f, 'fut', { pf: 10, anno: Y + 1, data: `${Y}-12-01` });
    task(f, 'sporco', { pf: 11, anno: 24 });
    task(f, 'sporco2', { pf: 12, anno: P - 5 });
    await m.al.giro();
    expect(await doc('proforma', 1)).toMatchObject({ stato: 'annullato', business: null });
    expect(await doc('proforma', 2)).toMatchObject({ stato: 'creato', business: RETI });
    expect(await doc('fattura', 1)).toMatchObject({ totale: '120.50', pagata: `${P}-04-02`, stato: 'inviato_sdi' });
    expect(await doc('fattura', 2)).toMatchObject({ totale: '100.00', pagata: `${P}-05-05` });
    expect(await doc('fattura', 3)).toMatchObject({ pagata: null });
    expect((await documenti()).map((d) => `${d.tipo} ${d.numero}`)).toEqual(['fattura 1', 'fattura 2', 'fattura 3', 'proforma 1', 'proforma 2', 'proforma 3', 'proforma 4', 'proforma 5']);
    const senzaBiz = 'Business vuoto o non riconosciuto';
    expect(await sistemare(m)).toEqual({
      bz: 'in bozza', nc: 'nota di credito: non importata', c: senzaBiz, d: senzaBiz, e: senzaBiz,
      boh: 'stato non riconosciuto: stato nuovo', nd: 'dati mancanti: data', nt: 'dati mancanti: totale',
      fa: 'fattura su una task annullata', fut: 'anno nel futuro', sporco: 'campo Anno non valido', sporco2: 'campo Anno non valido',
    });
    await m.al.giro();
    expect((await elenco(m)).senza_numero).toBe(1); // 'vuota': solo nel conteggio
    expect(codici(m)).toEqual(['clickup_documenti_da_sistemare']);
    nt.campi['campo-tot-p'] = '33';
    await m.al.giro();
    expect((await doc('proforma', 9)).totale).toBe('33.00');
    expect((await sistemare(m))['nt']).toBe(senzaBiz); // entrata: resta solo il Business da scegliere
    // Voce nuova, nuovo avviso: il centro avvisi vero lo unisce a quello già aperto (stesso codice, nessun dettaglio).
    expect(codici(m)).toEqual(['clickup_documenti_da_sistemare', 'clickup_documenti_da_sistemare']);
    await m.app.close();
  });

  it('doppi, collisioni e numero oltre il contatore non entrano; corretti, entrano da soli', async () => {
    const m = await monta();
    await contatore('proforma', 3);
    await delServizio('dashboard|pf-y', 'proforma', 'mia');
    task(m.finto, 'mia', { pf: 4, anno: Y, data: oggiRoma() });
    const d1 = task(m.finto, 'd1', { pf: 9, anno: P });
    task(m.finto, 'd2', { pf: 9, anno: P });
    task(m.finto, 'altra', { pf: 4, anno: Y, data: `${Y}-01-02` });
    task(m.finto, 'oltre', { pf: 5, anno: Y, data: `${Y}-01-02` });
    await m.al.giro();
    expect(await documenti()).toHaveLength(1);
    expect(await sistemare(m)).toEqual({ d1: 'numero doppio in ClickUp', d2: 'numero doppio in ClickUp', altra: 'nel portale questo numero è di un’altra task', oltre: 'numero oltre il contatore' });
    d1.campi['campo-nr-p'] = '8';
    await m.al.giro();
    expect((await documenti()).map((d) => d.numero)).toEqual([8, 9, 4]);
    await m.app.close();
  });

  it('le task dei documenti del servizio non diventano storico: chiave, documento riservato o senza task', async () => {
    const m = await monta();
    await contatore('proforma', 6);
    await delServizio('dashboard|riservato', 'proforma', null); // 7, riservato
    await contatore('fattura', 2);
    await delServizio('dashboard|ft', 'fattura', null); // 3, riservata: in lavorazione
    task(m.finto, 'n8n', { pf: 7, anno: Y, data: `${Y}-01-02` });
    // In ClickUp il numero è stato cambiato a mano, ma la chiave dice di chi è la task.
    task(m.finto, 'chiave', { pf: 2, anno: Y, data: `${Y}-01-02`, chiave: `proforma|${Y}|7` });
    task(m.finto, 'ft', { ft: 3, anno: Y, data: `${Y}-01-02` });
    const prima = await fotografia();
    await m.al.giro();
    expect(await fotografia()).toBe(prima);
    expect(m.al.daSistemare()).toEqual([]);
    await m.app.close();
  });

  it('freno: molte meno task della lettura precedente, o lettura fallita: nessun inserimento né aggiornamento', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'mia');
    const tutte = [task(m.finto, 'mia', { pf: 1, anno: Y, biz: 'visual' })];
    for (let i = 0; i < 9; i++) tutte.push(task(m.finto, `x${i}`, { anno: P, stato: 'bozza', tipoStato: 'open', pf: 20 + i }));
    await m.al.giro();
    tutte[0]!.campi['biz'] = 'reti';
    const nuova = task(m.finto, 'nuova', { pf: 2, anno: P });
    m.finto.crm.set(DOC, [tutte[0]!, nuova]);
    const foto = await fotografia();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    expect((await elenco(m)).documenti[0].clickup).toMatchObject({ verificato: false, stato: null });
    m.finto.giu = true;
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    m.finto.giu = false;
    await m.al.giro(); // il calo persiste: il riferimento non è cambiato
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    expect(codici(m).filter((c) => c === 'allineamento_frenato')).toHaveLength(1);
    m.finto.crm.set(DOC, [...tutte, nuova]);
    await m.al.giro();
    expect((await documenti()).map((d) => [d.numero, d.business])).toEqual([[2, null], [1, RETI]]);
    await m.app.close();
  });

  it('dopo un riavvio una sola task mancante si tollera: lo storico entra', async () => {
    const m = await monta();
    await delServizio('dashboard|pf1', 'proforma', 'k1'); // la sua task non si legge
    task(m.finto, 'nuova', { pf: 9, anno: P });
    await m.al.giro();
    expect((await documenti()).map((d) => d.numero)).toContain(9);
    expect(codici(m)).not.toContain('allineamento_frenato');
    await m.app.close();
  });

  it('freno dopo un riavvio: il riferimento sono le task che il DB conosce', async () => {
    const m = await monta();
    for (let i = 1; i <= 3; i++) await delServizio(`dashboard|pf${i}`, 'proforma', `k${i}`);
    task(m.finto, 'k1', { pf: 1, anno: Y, biz: 'reti' }); // due task su tre non si leggono
    task(m.finto, 'nuova', { pf: 9, anno: P });
    const foto = await fotografia();
    await m.al.giro();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    expect(codici(m)).toEqual(['allineamento_frenato']);
    task(m.finto, 'k2', { pf: 2, anno: Y });
    task(m.finto, 'k3', { pf: 3, anno: Y });
    await m.al.giro();
    expect((await documenti()).map((d) => [d.numero, d.business])).toContainEqual([1, RETI]);
    expect((await documenti()).map((d) => d.numero)).toContain(9);
    await m.app.close();
  });
});

describe('scritture solo con il servizio pronto', () => {
  it('nulla finché non è pronto da qualche minuto senza interruzioni; con il blocco nulla, neppure da apertura pagina', async () => {
    const m = await monta(undefined, { caldo: false });
    await delServizio('dashboard|pf', 'proforma', 'mia');
    task(m.finto, 'mia', { pf: 1, anno: Y, biz: 'reti' });
    task(m.finto, 'n', { pf: 2, anno: P });
    const foto = await fotografia();
    await m.al.giro(); // appena avviato
    expect(await fotografia()).toBe(foto);
    expect(m.al.attivita('mia')).toBe(RETI); // si legge e si mostra
    m.passa(3);
    await m.al.giro();
    m.servizio.pronto = false; // cade tra due giri: il conto riparte
    await m.al.osserva();
    m.servizio.pronto = true;
    m.passa(2);
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    m.passa(5);
    m.servizio.pronto = false; // blocco intervenuto dopo
    await m.al.giro();
    m.passa(3);
    expect(m.al.allApertura()).toBe(true);
    await m.al.attendi();
    expect(await fotografia()).toBe(foto);
    m.servizio.pronto = true;
    await m.al.osserva();
    m.passa(4);
    await m.al.giro();
    expect((await documenti()).map((d) => [d.numero, d.business])).toEqual([[2, null], [1, RETI]]);
    await m.app.close();
  });
});

describe('campi della numerazione spariti', () => {
  it('il giro non scrive nulla, un solo avviso dedicato', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    task(m.finto, 'k', { pf: 1, anno: Y, data: oggiRoma(), stato: 'annullata', tipoStato: 'unstarted' });
    task(m.finto, 'n', { pf: 2, anno: P });
    m.finto.campiPerLista.set(DOC, CAMPI.filter((c) => c.id !== 'campo-nr-f'));
    await m.al.giro();
    await m.al.giro();
    expect((await documenti()).map((d) => [d.numero, d.stato])).toEqual([[1, 'creato']]);
    expect(codici(m)).toEqual(['clickup_campi_numerazione_mancanti']);
    await m.app.close();
  });
});

describe('documenti già nel DB', () => {
  it('attività e stato seguono la task subito e in tutti i versi; una riga di storico e di audit per cambiamento', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    await delServizio('dashboard|ft', 'fattura', 'f');
    const k = task(m.finto, 'k', { pf: 1, anno: Y, data: oggiRoma(), biz: 'reti', stato: 'annullata', tipoStato: 'unstarted', modificata: new Date() });
    const f = task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), biz: 'visual', stato: 'completato', tipoStato: 'closed', modificata: new Date() });
    await m.al.giro();
    expect(await doc('proforma', 1)).toMatchObject({ stato: 'annullato', business: RETI });
    // Per un documento del servizio "completato" non vuol dire pagata.
    expect(await doc('fattura', 1)).toMatchObject({ stato: 'inviato_sdi', business: VISUAL, pagata: null });
    expect((await admin.query(`SELECT da_stato, a_stato FROM storico WHERE a_stato IN ('annullato', 'inviato_sdi') AND da_stato <> a_stato ORDER BY a_stato`)).rows).toEqual([
      { da_stato: 'creato', a_stato: 'annullato' },
      { da_stato: 'creato', a_stato: 'inviato_sdi' },
    ]);
    expect((await admin.query(`SELECT chi, dettagli->'campi' AS campi FROM audit_log WHERE azione = 'documento.allineato' ORDER BY id`)).rows).toEqual([
      { chi: 'servizio:clickup', campi: ['business', 'stato'] },
      { chi: 'servizio:clickup', campi: ['stato'] },
    ]);
    // Lo stato segue ClickUp anche indietro; attività vuota: resta quella di prima.
    k.stato = { nome: 'pf inviata', tipo: 'custom' };
    f.stato = { nome: 'pf inviata', tipo: 'custom' };
    delete k.campi['biz'];
    await m.al.giro();
    expect(await doc('proforma', 1)).toMatchObject({ stato: 'creato', business: RETI });
    expect(await doc('fattura', 1)).toMatchObject({ stato: 'creato', business: VISUAL });
    // Riannullata e reinviata: ancora ClickUp.
    k.stato = { nome: 'annullato', tipo: 'custom' };
    f.stato = { nome: 'complete', tipo: 'closed' };
    await m.al.giro();
    expect((await documenti()).map((d) => d.stato)).toEqual(['inviato_sdi', 'annullato']);
    const foto = await fotografia();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    expect(codici(m)).toEqual([]);
    nienteScritture(m.finto);
    await m.app.close();
  });

  it('una fattura annullata in ClickUp: a schermo "Annullato", nel DB lo stato non cambia', async () => {
    const m = await monta();
    await delServizio('dashboard|ft', 'fattura', 'f');
    task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), stato: 'annullata', tipoStato: 'unstarted', pagata: true });
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ stato: 'creato', pagata: null });
    expect((await elenco(m)).documenti[0].gruppo).toBe('annullato');
    await m.app.close();
  });

  it('incasso: aggiunto, cambiato, tolto e rimesso come in ClickUp; "Togli pagata" resta finché ClickUp non cambia', async () => {
    const m = await monta();
    await delServizio('dashboard|ft', 'fattura', 'f');
    const g1 = `${P}-05-05`;
    const g2 = `${P}-06-06`;
    const f = task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), pagata: true, dataFt: oggiRoma(), incasso: g1 });
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ pagata: g1, metodo_pagamento: 'altro' });
    expect((await admin.query('SELECT riferimento_esterno, registrato_da FROM pagamenti')).rows).toEqual([{ riferimento_esterno: `clickup:${Y}|fattura|1`, registrato_da: 'servizio:clickup' }]);
    f.campi['campo-incasso'] = ms(g2);
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBe(g2);
    delete f.campi['campo-incasso'];
    delete f.campi['campo-pagata'];
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ pagata: null, metodo_pagamento: null });
    f.campi['campo-incasso'] = ms(g2);
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ pagata: g2, metodo_pagamento: 'altro' });
    expect((await admin.query(`SELECT data::text AS d FROM pagamenti ORDER BY id`)).rows.map((x) => x.d)).toEqual([g1, g2, g2]);
    // "Togli pagata" dal portale (non scrive in ClickUp): con ClickUp fermo non torna.
    await admin.query('UPDATE documenti SET data_pagamento = NULL, metodo_pagamento = NULL, pagato_registrato_da = NULL');
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBeNull();
    f.campi['campo-incasso'] = ms(g1);
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBe(g1);
    // La sola casella, messa e tolta.
    delete f.campi['campo-incasso'];
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBeNull();
    f.campi['campo-pagata'] = 'true';
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBe(oggiRoma());
    expect(codici(m)).toEqual([]);
    // Le annotazioni tecniche non compaiono tra i passaggi del dettaglio.
    const storico = (await get(m, `/dashboard/api/documenti/${encodeURIComponent('dashboard|ft')}`)).json().storico as { da_stato: string; a_stato: string }[];
    expect(storico.every((x) => x.da_stato !== x.a_stato)).toBe(true);
    nienteScritture(m.finto);
    await m.app.close();
  });

  it('pagamento Stripe con la task senza d-incasso: l’incasso resta; compilato e poi svuotato, segue ClickUp', async () => {
    const m = await monta();
    const d = await delServizio('dashboard|ft', 'fattura', 'f');
    await registraPagamento(pool, d.id, { importo: 100, data: `${P}-02-02`, metodo: 'stripe', riferimento: 'stripe:in_finto', da: 'servizio:stripe' });
    const f = task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), stato: 'complete', tipoStato: 'closed' });
    await m.al.giro();
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ pagata: `${P}-02-02`, metodo_pagamento: 'stripe' });
    f.campi['campo-incasso'] = ms(`${P}-03-03`);
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ pagata: `${P}-03-03`, metodo_pagamento: 'stripe' });
    // Il campo sparito dalla lista non è un incasso tolto.
    m.finto.campiPerLista.set(DOC, CAMPI.filter((c) => c.id !== 'campo-incasso'));
    delete f.campi['campo-incasso'];
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBe(`${P}-03-03`);
    m.finto.campiPerLista.set(DOC, CAMPI);
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBeNull();
    await m.app.close();
  });

  it('totale e data seguono la task, anche per Stripe e storico, senza avvisi; numero mai cambiato; campo vuoto: resta', async () => {
    const m = await monta();
    await contatore('fattura', 0);
    await delServizio('dashboard|pf', 'proforma', 'k', VISUAL, 500);
    await delServizio('dashboard|ft', 'fattura', 'f');
    await admin.query(`UPDATE documenti SET fonte = 'stripe' WHERE ref = 'dashboard|ft'`);
    const g1 = `${P}-02-01`;
    const g2 = `${P}-02-20`;
    // La data scelta a "Segna inviata SDI" sta nello storico: quella di ClickUp la sostituisce ovunque.
    await admin.query(`INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) SELECT id, stato, stato, '{"da":"sdi","data_fattura":"${P}-01-15"}' FROM documenti WHERE ref = 'dashboard|ft'`);
    const k = task(m.finto, 'k', { pf: 1, anno: Y, data: g1, totale: 999.5, cliente: 'Mario Rossi' });
    const f = task(m.finto, 'f', { ft: 1, anno: Y, totale: 100, totaleFt: 250, dataFt: g2, modificata: new Date() });
    await m.al.giro();
    const date = async () => (await admin.query(`SELECT to_char(data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS g FROM documenti ORDER BY tipo`)).rows.map((x) => x.g);
    expect((await documenti()).map((d) => [d.tipo, d.numero, d.anno, d.totale])).toEqual([['fattura', 1, Y, '250.00'], ['proforma', 1, Y, '999.50']]);
    expect(await date()).toEqual([g2, g1]);
    const righe = (await elenco(m)).documenti as { tipo: string; data_riserva: string; totale: string }[];
    expect(righe.map((x) => [x.tipo, oggiRoma(new Date(x.data_riserva))]).sort()).toEqual([['fattura', g2], ['proforma', g1]]);
    expect((await get(m, '/dashboard/api/export/documenti')).body).toContain('999');
    expect((await admin.query(`SELECT dettaglio->>'data_fattura' AS g FROM storico WHERE dettaglio ? 'data_fattura' ORDER BY id DESC LIMIT 1`)).rows[0].g).toBe(g2);
    expect((await admin.query(`SELECT dettagli->'campi' AS campi FROM audit_log WHERE azione = 'documento.allineato' ORDER BY id`)).rows.map((x) => x.campi)).toEqual([['totale', 'data'], ['totale', 'data']]);
    // La verifica 007 non scambia un totale corretto in ClickUp per un errore.
    expect((await admin.query(`SELECT count(*)::int AS n FROM storico WHERE dettaglio->>'da' = 'clickup' AND dettaglio ? 'totale'`)).rows[0].n).toBe(2);
    // t-fattura svuotato (t-proforma diverso), illeggibile o campo sparito dalla lista: il totale resta.
    delete f.campi['campo-tot-f'];
    await m.al.giro();
    expect((await doc('fattura', 1)).totale).toBe('250.00');
    f.campi['campo-tot-f'] = 'boh';
    await m.al.giro();
    expect((await doc('fattura', 1)).totale).toBe('250.00');
    m.finto.campiPerLista.set(DOC, CAMPI.filter((c) => c.id !== 'campo-tot-f'));
    f.campi['campo-tot-f'] = '7';
    await m.al.giro();
    expect((await doc('fattura', 1)).totale).toBe('250.00');
    m.finto.campiPerLista.set(DOC, CAMPI);
    delete f.campi['campo-tot-f'];
    // Vuoto o illeggibile: resta.
    delete k.campi['campo-tot-p'];
    delete k.campi['campo-data'];
    f.campi['campo-tot-p'] = 'boh';
    delete f.campi['d-fatt'];
    const foto = await fotografia();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    // Numero diverso: non si sovrascrive e la task parla di un altro documento.
    k.campi = { ...k.campi, 'campo-nr-p': '8', 'campo-tot-p': '1' };
    await m.al.giro();
    expect(await doc('proforma', 1)).toMatchObject({ totale: '999.50' });
    expect(m.avvisi.map((a) => [a.codice, (a.dettagli as { campo: string }).campo])).toEqual([['documento_diverso_in_clickup', 'numero']]);
    for (const x of SENSIBILI) expect(JSON.stringify([m.avvisi, (await admin.query('SELECT dettaglio FROM storico')).rows])).not.toContain(x);
    nienteScritture(m.finto);
    await m.app.close();
  });

  it('nota di credito: totale e data seguono t-nota e d-nota', async () => {
    const m = await monta();
    m.finto.campiPerLista.set(DOC, [...CAMPI, campo('t-nota', 't-nota', 'currency'), campo('d-nota', 'd-nota', 'date')]);
    await riservaTest(pool, { ref: 'dashboard|nc:1|nota_credito', tipo: 'nota_credito' as never, fonte: 'dashboard', business: VISUAL, payload: { righe: [{ importo: 100 }] } });
    await cambiaStato(pool, 'dashboard|nc:1|nota_credito', 'creato', { clickupTaskId: 'n' });
    const t = task(m.finto, 'n', { nota: 1, tipoDoc: 'nota-credito', totale: null, data: null });
    Object.assign(t.campi, { 't-nota': '80', 'd-nota': ms(`${P}-07-07`) });
    await m.al.giro();
    expect(await doc('nota_credito', 1)).toMatchObject({ totale: '80.00', stato: 'creato' });
    expect((await admin.query(`SELECT to_char(data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS g FROM documenti`)).rows[0].g).toBe(`${P}-07-07`);
    await m.app.close();
  });

  it('senza la 013: totale e data restano, nessun avviso; il resto si aggiorna', async () => {
    await admin.query('REVOKE UPDATE (totale, data_riserva) ON documenti FROM fatturazione_app');
    try {
      const m = await monta();
      await delServizio('dashboard|pf', 'proforma', 'k');
      task(m.finto, 'k', { pf: 1, anno: Y, data: `${P}-01-01`, totale: 999, stato: 'annullata', tipoStato: 'unstarted' });
      await m.al.giro();
      await m.al.giro();
      expect(await doc('proforma', 1)).toMatchObject({ totale: '100.00', stato: 'annullato' });
      expect((await admin.query(`SELECT to_char(data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS g FROM documenti`)).rows[0].g).toBe(oggiRoma());
      expect(codici(m)).toEqual([]);
      await m.app.close();
    } finally {
      await admin.query('GRANT UPDATE (totale, data_riserva) ON documenti TO fatturazione_app');
    }
  });

  it.each(['impostaCampo', 'aggiornaTask'] as const)('lettura iniziata prima di una scrittura del portale (%s): non riporta nel DB i valori vecchi', async (metodo) => {
    const m = await monta();
    await delServizio('dashboard|ft', 'fattura', 'f');
    const t = task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), totaleFt: 999, dataFt: `${P}-01-01`, incasso: `${P}-01-02`, biz: 'reti' });
    const leggi = m.finto.elencaTaskCrm.bind(m.finto);
    let fotografata!: () => void, sblocca!: () => void;
    const partita = new Promise<void>((ok) => (fotografata = ok));
    const cancello = new Promise<void>((ok) => (sblocca = ok));
    m.finto.elencaTaskCrm = async (l: string) => {
      const vecchie = (await leggi(l)).map((x) => ({ ...x, campi: { ...x.campi } }));
      m.finto.elencaTaskCrm = leggi;
      fotografata();
      await cancello;
      return vecchie;
    };
    const foto = await fotografia();
    const giro = m.al.giro();
    await partita;
    m.passa(1);
    if (metodo === 'impostaCampo') await m.clickup.interattivo().impostaCampo('f', 'campo-tot-f', 100);
    else await m.clickup.interattivo().aggiornaTask('f', { stato: 'complete' });
    sblocca();
    await giro;
    expect(await fotografia()).toBe(foto);
    // La lettura successiva è di nuovo buona.
    t.campi['campo-tot-f'] = '100';
    m.passa(1);
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ totale: '100.00', business: RETI, pagata: `${P}-01-02` });
    await m.app.close();
  });

  it('proforma annullata dal portale: ClickUp non aggiornato non la riapre; vista annullata e poi riaperta, sì', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    await admin.query(`UPDATE documenti SET stato = 'annullato', note_annullo = 'doppione'`);
    const t = task(m.finto, 'k', { pf: 1, anno: Y, data: oggiRoma() });
    await m.al.giro();
    expect((await doc('proforma', 1)).stato).toBe('annullato');
    expect((await elenco(m)).documenti[0].gruppo).toBe('annullato');
    t.stato = { nome: 'annullata', tipo: 'custom' };
    await m.al.giro();
    t.stato = { nome: 'pf inviata', tipo: 'custom' };
    await m.al.giro();
    expect((await doc('proforma', 1)).stato).toBe('creato');
    expect((await elenco(m)).documenti[0].gruppo).toBe('da_pagare');
    expect((await admin.query('SELECT note_annullo FROM documenti')).rows[0].note_annullo).toBeNull();
    await m.app.close();
  });

  it('numero diverso e task sparita: un avviso senza dati del cliente, nulla sovrascritto', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    await delServizio('dashboard|pf2', 'proforma', 'sparita');
    // Altri documenti con la loro task: una sola sparita resta sotto la soglia del freno.
    for (let i = 3; i <= 5; i++) {
      await delServizio(`dashboard|pf${i}`, 'proforma', `x${i}`);
      task(m.finto, `x${i}`, { pf: i, anno: Y, data: oggiRoma() });
    }
    task(m.finto, 'k', { pf: 7, anno: Y, data: `${P}-01-01`, totale: 999, cliente: 'Mario Rossi' });
    const foto = await fotografia();
    await m.al.giro();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    expect(m.avvisi.filter((a) => a.codice === 'documento_diverso_in_clickup').map((a) => (a.dettagli as { campo: string }).campo)).toEqual(['numero']);
    for (const s of SENSIBILI) expect(JSON.stringify(m.avvisi)).not.toContain(s);
    await m.app.close();
  });

  it('lavoro in corso sul documento (lock di SDI o annullo): al giro dopo; con la fattura nel DB la proforma non si annulla', async () => {
    const m = await monta();
    const pf = await delServizio('dashboard|pf', 'proforma', 'k');
    task(m.finto, 'k', { pf: 1, anno: Y, data: oggiRoma(), stato: 'annullata', tipoStato: 'unstarted' });
    for (const ref of [`dashboard|conv:${pf.id}|fattura`, 'dashboard|pf']) {
      const lock = (await provaLockDocumento(pool, ref))!;
      await m.al.giro();
      expect((await doc('proforma', 1)).stato).toBe('creato');
      await lock.rilascia();
    }
    await delServizio(`dashboard|conv:${pf.id}|fattura`, 'fattura', null); // Segna SDI appena riservato
    await m.al.giro();
    expect((await doc('proforma', 1)).stato).toBe('creato');
    await m.app.close();
  });

  it('senza la 012: un solo avviso, attività invariata nel DB ma mostrata da ClickUp; lo stato si aggiorna lo stesso', async () => {
    await admin.query('REVOKE UPDATE (business) ON documenti FROM fatturazione_app');
    try {
      const m = await monta();
      await delServizio('dashboard|pf', 'proforma', 'k');
      task(m.finto, 'k', { pf: 1, anno: Y, data: oggiRoma(), biz: 'reti', stato: 'annullata', tipoStato: 'unstarted' });
      await m.al.giro();
      await m.al.giro();
      expect(await doc('proforma', 1)).toMatchObject({ business: VISUAL, stato: 'annullato' });
      expect(codici(m)).toEqual(['migrazione_012_mancante']);
      expect((await elenco(m)).documenti[0].business).toBe(RETI);
      await m.app.close();
    } finally {
      await admin.query('GRANT UPDATE (business) ON documenti TO fatturazione_app');
    }
  });

  it('migrazione 012: verifica e rollback', () => {
    const file = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    const psql = (sql: string) => {
      const r = spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-q', '-U', 'fatturazione', '-d', 'fatturazione', '-v', 'ON_ERROR_STOP=1', '-1'], { input: sql, encoding: 'utf8' });
      expect(r.stderr).toBe('');
      return r.stdout.split('\n').map((x) => x.trim()).filter((x) => /^(OK|KO)/.test(x)).map((x) => x.slice(0, 2));
    };
    const verifica = () => psql(file('scripts/rilascio/verifica-012.sql'));
    expect(verifica()).toEqual(['OK', 'OK', 'OK']);
    psql(file('scripts/rilascio/rollback-012.sql'));
    expect(verifica()).toEqual(['KO', 'OK', 'OK']);
    psql(file('migrations/012_attivita_documenti.sql'));
    expect(verifica()).toEqual(['OK', 'OK', 'OK']);
    expect(psql(file('scripts/rilascio/verifica-007.sql'))[5]).toBe('OK');
  });

  it('migrazione 013: verifica e rollback; 007 e 012 OK prima e dopo', () => {
    const file = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    const psql = (sql: string) => {
      const r = spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-q', '-U', 'fatturazione', '-d', 'fatturazione', '-v', 'ON_ERROR_STOP=1', '-1'], { input: sql, encoding: 'utf8' });
      expect(r.stderr).toBe('');
      return r.stdout.split('\n').map((x) => x.trim()).filter((x) => /^(OK|KO)/.test(x)).map((x) => x.slice(0, 2));
    };
    const verifica = () => psql(file('scripts/rilascio/verifica-013.sql'));
    const altre = () => [psql(file('scripts/rilascio/verifica-007.sql'))[5], ...psql(file('scripts/rilascio/verifica-012.sql'))];
    expect(verifica()).toEqual(['OK', 'OK', 'OK']);
    expect(altre()).toEqual(['OK', 'OK', 'OK', 'OK']);
    psql(file('scripts/rilascio/rollback-013.sql'));
    expect(verifica()).toEqual(['KO', 'OK', 'OK']);
    expect(altre()).toEqual(['OK', 'OK', 'OK', 'OK']);
    psql(file('migrations/013_totale_data_documenti.sql'));
    expect(verifica()).toEqual(['OK', 'OK', 'OK']);
  });
});

describe('"Togli pagata" e pagamenti già registrati', () => {
  it.each([
    ['Stripe', 'stripe' as const, 'stripe:in_finto', 'servizio:stripe'],
    ['"Segna inviata SDI"', 'altro' as const, 'portale:dashboard|ft', 'owner'],
  ])('dopo il pagamento di %s tolto, ClickUp non lo rimette', async (_, metodo, riferimento, da) => {
    const m = await monta();
    const f = await delServizio('dashboard|ft', 'fattura', 'f');
    await registraPagamento(pool, f.id, { importo: 100, data: oggiRoma(), metodo, riferimento, da });
    await admin.query('UPDATE documenti SET data_pagamento = NULL, metodo_pagamento = NULL, pagato_registrato_da = NULL');
    task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), pagata: true, dataFt: oggiRoma(), incasso: oggiRoma() });
    await m.al.giro();
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBeNull();
    expect((await admin.query('SELECT count(*)::int AS n FROM pagamenti')).rows[0].n).toBe(1);
    await m.app.close();
  });
});

describe('nomi in "Da sistemare"', () => {
  it('scadono dalla RAM in 3 minuti anche con ClickUp giù: restano le voci senza nome', async () => {
    const m = await monta();
    task(m.finto, 'b', { pf: 2, anno: P, totale: null, cliente: 'Mario Rossi' });
    await m.al.giro();
    expect(m.al.daSistemare()).toEqual([expect.objectContaining({ cliente: 'Mario Rossi', documento: 'F-b Render Villa Bianchi' })]);
    m.finto.giu = true;
    await m.al.giro();
    m.passa(4);
    expect(m.al.daSistemare()).toEqual([expect.objectContaining({ task_id: 'b', numero: 2, cliente: null, documento: '' })]);
    for (const s of SENSIBILI) expect(JSON.stringify(m.al.daSistemare())).not.toContain(s);
    await m.app.close();
  });
});

describe('a schermo', () => {
  it('stato di ClickUp in elenco, dettaglio, filtro e CSV; "da fatturare" e Oggi senza le task già fatturate o annullate', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    await delServizio('dashboard|pf2', 'proforma', 'j');
    await delServizio('dashboard|pf3', 'proforma', null);
    await admin.query(`UPDATE documenti SET data_riserva = now() - interval '40 days'`);
    const g = oggiRoma(new Date(Date.now() - 40 * 86_400_000));
    task(m.finto, 'k', { pf: 1, ft: 7, anno: Y, data: g, stato: 'completato', tipoStato: 'closed' });
    task(m.finto, 'j', { pf: 2, anno: Y, data: g, pagata: true, stato: 'pagata', tipoStato: 'done' });
    await m.al.giro();
    const tutti = await elenco(m);
    expect(tutti.documenti.map((x: { numero: number; gruppo: string }) => [x.numero, x.gruppo]).sort()).toEqual([[1, 'completo'], [2, 'pagato'], [3, 'bozza']]);
    const per = (r: { documenti: { numero: number; tipo: string }[] }, n: number) => r.documenti.find((x) => x.tipo === 'proforma' && x.numero === n) as never as Record<string, never>;
    expect(per(tutti, 1).clickup).toMatchObject({ stato: 'completato', verificato: true, fatturata: true, url: 'https://app.clickup.com/t/k' });
    expect(per(tutti, 2).clickup).toMatchObject({ stato: 'pagata', pagata: true, fatturata: false });
    expect(per(tutti, 3).clickup).toBeUndefined();
    expect((await elenco(m, '?stato=cu:pagata')).documenti.map((x: { numero: number }) => x.numero)).toEqual([2]);
    expect((await elenco(m, '?stato=riservato')).documenti.map((x: { numero: number }) => x.numero)).toEqual([3]);
    expect((await elenco(m, '?stato=creato')).documenti).toEqual([]);
    expect((await elenco(m, '?da_fatturare=1')).documenti.map((x: { numero: number }) => x.numero)).toEqual([2]);
    const oggi = (await get(m, '/dashboard/api/oggi')).body;
    expect(oggi).toContain('"dashboard|pf2"');
    expect(JSON.parse(oggi).da_risolvere.fatturazione.da_fatturare.righe.map((x: { numero: number }) => x.numero)).toEqual([2]);
    expect((await get(m, `/dashboard/api/documenti/${encodeURIComponent('dashboard|pf')}`)).json().clickup.stato).toBe('completato');
    expect((await get(m, '/dashboard/api/export/documenti')).body).toContain('Completo');
    // ClickUp giù: "non verificato" con l'ora dell'ultima lettura.
    m.finto.giu = true;
    m.passa(6);
    await m.al.giro();
    const giu = per(await elenco(m), 1).clickup as never as { verificato: boolean; stato: string | null; letto_il: string };
    expect(giu).toMatchObject({ verificato: false, stato: null });
    expect(Date.parse(giu.letto_il)).toBeGreaterThan(0);
    await m.app.close();
  });

  it('i cinque gruppi: filtro con conteggio e pagine coerenti, CSV senza nomi grezzi, tutti gli anni', async () => {
    const m = await monta();
    // [task, stato in ClickUp, gruppo atteso]; senza task il documento resta riservato.
    const casi: [string | null, string | null, string | null][] = [
      ['a', 'completato', 'completo'],
      ['b', 'pagata', 'pagato'],
      [null, null, 'bozza'],
      ['d', 'pf inviata', 'da_pagare'],
      ['e', 'annullata', 'annullato'],
      ['f', 'annullata', 'annullato'],
      ['g', 'pagata', 'pagato'],
      ['h', 'stato mai visto', null],
    ];
    for (const [i, [id, stato]] of casi.entries()) {
      await delServizio(`dashboard|g${i + 1}`, 'proforma', id);
      if (id) task(m.finto, id, { pf: i + 1, anno: Y, data: oggiRoma(), stato: stato ?? 'pf inviata' });
    }
    await admin.query(`UPDATE documenti SET stato = 'annullato' WHERE ref = 'dashboard|g6'`);
    await m.al.giro();
    const tutti = await elenco(m);
    const coppie = (r: { documenti: { numero: number; gruppo: string | null }[] }) => r.documenti.map((x) => [x.numero, x.gruppo]).sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(coppie(tutti)).toEqual(casi.map(([, , g], i) => [i + 1, g]));
    for (const gruppo of ['bozza', 'da_pagare', 'pagato', 'completo', 'annullato']) {
      const attesi = casi.flatMap(([, , g], i) => (g === gruppo ? [[i + 1, g]] : []));
      const r = await elenco(m, `?gruppo=${gruppo}`);
      expect(coppie(r), gruppo).toEqual(attesi);
      expect(r.totale, gruppo).toBe(attesi.length);
      const pagine = [];
      for (let offset = 0; offset < attesi.length; offset++) {
        const p = await elenco(m, `?gruppo=${gruppo}&limite=1&offset=${offset}`);
        expect(p.totale, gruppo).toBe(attesi.length);
        pagine.push(...coppie(p));
      }
      expect(pagine.sort((a, b) => Number(a[0]) - Number(b[0])), gruppo).toEqual(attesi);
    }
    expect((await elenco(m, '?gruppo=pagato,completo&tipo=proforma')).totale).toBe(3);
    // "Tutto tranne le annullate": con `non_verificato` restano anche le righe senza gruppo; totale, somma, pagine e CSV coerenti.
    const senzaAnnullate = '?gruppo=bozza,da_pagare,pagato,completo,non_verificato';
    const attese = casi.flatMap(([, , g], i) => (g === 'annullato' ? [] : [[i + 1, g]]));
    const r = await elenco(m, senzaAnnullate);
    expect(coppie(r)).toEqual(attese);
    expect([r.totale, r.somma]).toEqual([attese.length, tutti.somma]);
    expect((await elenco(m, `${senzaAnnullate}&limite=1&offset=${attese.length - 1}`)).totale).toBe(attese.length);
    expect((await elenco(m, '?gruppo=non_verificato')).documenti.map((x: { gruppo: unknown }) => x.gruppo)).toEqual([null]);
    const csvSenza = (await get(m, `/dashboard/api/export/documenti${senzaAnnullate}`)).body;
    expect(csvSenza).toContain('Non verificato');
    expect(csvSenza).not.toContain('Annullato');
    expect(csvSenza.trim().split('\n')).toHaveLength(attese.length + 1);
    expect((await elenco(m, '?gruppo=pagato&tipo=fattura')).totale).toBe(0);
    expect((await get(m, '/dashboard/api/documenti?gruppo=creato')).statusCode).toBe(400);
    const csv = (await get(m, '/dashboard/api/export/documenti')).body;
    for (const e of ['Bozza', 'Da pagare', 'Pagato', 'Completo', 'Annullato', 'Non verificato']) expect(csv).toContain(e);
    expect(csv).not.toMatch(/riservato|concluso-cash|\bcreato\b|pf inviata|stato mai visto/i);
    expect((await get(m, '/dashboard/api/export/documenti?gruppo=completo')).body).not.toContain('Pagato');
    const dettaglio = (await get(m, `/dashboard/api/documenti/${encodeURIComponent('dashboard|g1')}`)).json();
    expect(dettaglio.gruppo).toBe('completo');
    expect(dettaglio.storico.map((x: { a_gruppo: string }) => x.a_gruppo)).toEqual(['bozza', 'da_pagare']);
    // Senza filtro di anno ci sono tutti gli anni.
    await admin.query(`UPDATE documenti SET anno = $1 WHERE ref = 'dashboard|g1'`, [P]);
    expect((await elenco(m)).totale).toBe(8);
    expect((await elenco(m, `?anno=${P}`)).totale).toBe(1);
    // ClickUp giù: i gruppi che dipendono da ClickUp non si indovinano, quelli del DB restano.
    m.finto.giu = true;
    m.passa(11);
    await m.al.giro();
    expect((await elenco(m, '?gruppo=completo,pagato,da_pagare')).totale).toBe(0);
    expect((await elenco(m, '?gruppo=bozza')).totale).toBe(1);
    expect((await elenco(m, '?gruppo=annullato')).documenti.map((x: { numero: number }) => x.numero)).toContain(6);
    await m.app.close();
  });

  it('"concluso-cash" non si mostra da nessuna parte; le righe restano e il documento ricompare se cambia stato', async () => {
    const m = await monta();
    await contatore('proforma', 0);
    await delServizio('dashboard|c1', 'proforma', 'c1');
    await delServizio('dashboard|c2', 'proforma', 'c2');
    await delServizio('dashboard|c3', 'proforma', 'c3');
    await admin.query(`UPDATE documenti SET data_riserva = now() - interval '40 days'`);
    const g = oggiRoma(new Date(Date.now() - 40 * 86_400_000));
    task(m.finto, 'c1', { pf: 1, anno: Y, data: g });
    task(m.finto, 'c2', { pf: 2, anno: Y, data: g, stato: 'concluso-cash', tipoStato: 'closed' });
    const t3 = task(m.finto, 'c3', { pf: 3, anno: Y, data: g, stato: 'concluso-cash', tipoStato: 'closed' });
    // Numero doppio con un documento nascosto, e una task nascosta senza numero.
    task(m.finto, 'doppia-a', { pf: 9, anno: P, stato: 'pf inviata' });
    task(m.finto, 'doppia-b', { pf: 9, anno: P, stato: 'concluso-cash', tipoStato: 'closed' });
    task(m.finto, 'muta', { stato: 'concluso-cash', tipoStato: 'closed' });
    await m.al.giro();
    const tutti = await elenco(m);
    expect(tutti.documenti.map((x: { numero: number }) => x.numero)).toEqual([1]);
    expect(tutti.totale).toBe(1);
    expect(tutti.somma).toBe(100);
    expect(tutti.da_sistemare.map((e: { url: string }) => e.url.split('/').pop())).toEqual(['doppia-a']);
    expect(JSON.stringify(tutti)).not.toContain('concluso');
    expect(tutti.senza_numero).toBe(0);
    expect((await elenco(m, '?limite=1&offset=1')).documenti).toEqual([]);
    for (const q of ['?gruppo=pagato', '?stato=cu:concluso-cash', '?q=c2']) expect((await elenco(m, q)).totale, q).toBe(0);
    const uno = await get(m, `/dashboard/api/documenti/${encodeURIComponent('dashboard|c2')}`);
    const nessuno = await get(m, `/dashboard/api/documenti/${encodeURIComponent('dashboard|inesistente')}`);
    expect([uno.statusCode, uno.body]).toEqual([404, nessuno.body]);
    expect((await get(m, '/dashboard/api/cerca?q=dashboard')).json().documenti.map((x: { ref: string }) => x.ref)).toEqual(['dashboard|c1']);
    const csv = (await get(m, '/dashboard/api/export/documenti')).body;
    expect(csv).toContain('dashboard|c1');
    expect(csv).not.toMatch(/dashboard\|c2|dashboard\|c3|concluso/);
    const oggi = (await get(m, '/dashboard/api/oggi')).body;
    expect(oggi).toContain('dashboard|c1');
    expect(oggi).not.toMatch(/dashboard\|c2|dashboard\|c3/);
    // Le righe nel DB restano tutte, con il loro stato.
    expect((await documenti()).filter((d) => d.clickup_task_id?.startsWith('c')).map((d) => d.stato)).toEqual(['creato', 'creato', 'creato']);
    // ClickUp giù: si resta sull'ultima lettura, i nascosti non ricompaiono.
    m.finto.giu = true;
    m.passa(11);
    await m.al.giro();
    expect((await elenco(m)).totale).toBe(1);
    m.finto.giu = false;
    t3.stato = { nome: 'pf inviata', tipo: 'custom' };
    await m.al.giro();
    expect((await elenco(m)).documenti.map((x: { numero: number }) => x.numero).sort()).toEqual([1, 3]);
    await m.app.close();
  });

  it('uno stato appena scritto dal portale si vede subito, anche se una lettura iniziata prima riporta quello vecchio', async () => {
    const m = await monta();
    task(m.finto, 'a', { pf: 1, anno: P });
    await m.al.giro();
    const gruppi = async () => (await elenco(m)).documenti.map((x: { gruppo: string | null }) => x.gruppo);
    expect(await gruppi()).toEqual(['da_pagare']);
    // Una lettura parte (e fotografa lo stato vecchio), poi il portale scrive, poi la lettura finisce.
    const leggi = m.finto.elencaTaskCrm.bind(m.finto);
    let fotografata!: () => void, sblocca!: () => void;
    const partita = new Promise<void>((ok) => (fotografata = ok));
    const cancello = new Promise<void>((ok) => (sblocca = ok));
    m.finto.elencaTaskCrm = async (l: string) => {
      const vecchie = await leggi(l);
      fotografata();
      await cancello;
      return vecchie;
    };
    m.passa(1);
    const giro = m.al.giro();
    await partita;
    m.passa(1);
    await m.clickup.interattivo().aggiornaTask('a', { stato: 'pagata' });
    expect(await gruppi()).toEqual(['pagato']);
    sblocca();
    await giro;
    expect(await gruppi()).toEqual(['pagato']);
    // Una lettura iniziata dopo la scrittura comanda di nuovo: qui lo stato è cambiato in ClickUp.
    m.finto.elencaTaskCrm = leggi;
    await m.clickup.aggiornaTask('a', { stato: 'complete' });
    expect(await gruppi()).toEqual(['completo']);
    m.finto.crm.get(DOC)![0]!.stato = { nome: 'pf inviata', tipo: 'custom' };
    m.passa(1);
    await m.al.giro();
    expect(await gruppi()).toEqual(['da_pagare']);
    // Una scrittura fallita non cambia nulla.
    m.finto.giu = true;
    await expect(m.clickup.aggiornaTask('a', { stato: 'pagata' })).rejects.toThrow();
    expect(await gruppi()).toEqual(['da_pagare']);
    await m.app.close();
  });

  it('una task creata dal servizio senza stato vale bozza, anche prima della prima lettura: proforma "Bozza"', async () => {
    const m = await monta();
    const id = await m.clickup.creaTask(DOC, { nome: 'F-nuova', descrizione: '', campi: [] });
    expect(m.al.significato(id)).toBe('bozza');
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, data_riserva, stato, fonte, business, payload, clickup_task_id, totale) VALUES ('dashboard|n1', $1, 'proforma', 1, now(), 'creato', 'dashboard', $2, '{}'::jsonb, $3, 100)`, [Y, VISUAL, id]);
    expect((await elenco(m)).documenti.map((x: { gruppo: string | null }) => x.gruppo)).toEqual(['bozza']);
    // Le creazioni fuori dalle liste dei documenti non riguardano questa vista.
    const altra = await m.clickup.creaTask('lista-ticket', { nome: 'ticket', descrizione: '', campi: [] });
    expect(m.al.significato(altra)).toBeNull();
    await m.app.close();
  });

  it('"Aggiorna" durante una lettura: la modifica fatta in ClickUp dopo il suo avvio si vede', async () => {
    const m = await monta();
    const t = task(m.finto, 'a', { pf: 1, anno: P });
    await m.al.giro();
    const leggi = m.finto.elencaTaskCrm.bind(m.finto);
    let fotografata!: () => void, sblocca!: () => void;
    const partita = new Promise<void>((ok) => (fotografata = ok));
    const cancello = new Promise<void>((ok) => (sblocca = ok));
    m.finto.elencaTaskCrm = async (l: string) => {
      const vecchie = (await leggi(l)).map((x) => ({ ...x }));
      m.finto.elencaTaskCrm = leggi;
      fotografata();
      await cancello;
      return vecchie;
    };
    const giro = m.al.giro();
    await partita;
    t.stato = { nome: 'pagata', tipo: 'custom' };
    const esito = m.al.forza();
    sblocca();
    expect(await esito).toBe('aggiornato');
    await giro;
    expect((await elenco(m)).documenti.map((x: { gruppo: string }) => x.gruppo)).toEqual(['pagato']);
    await m.app.close();
  });

  it('un documento "concluso-cash" diverso in ClickUp non genera avvisi', async () => {
    const m = await monta();
    const t = task(m.finto, 'a', { pf: 1, anno: P });
    await m.al.giro();
    t.stato = { nome: 'concluso-cash', tipo: 'custom' };
    t.campi = { ...t.campi, 'campo-nr-p': '8' };
    await m.al.giro();
    expect(m.avvisi.filter((a) => a.codice === 'documento_diverso_in_clickup')).toEqual([]);
    t.stato = { nome: 'pf inviata', tipo: 'custom' };
    await m.al.giro();
    expect(m.avvisi.filter((a) => a.codice === 'documento_diverso_in_clickup')).toHaveLength(1);
    await m.app.close();
  });

  it('"Aggiorna": si aggancia al giro in corso, rispetta l’intervallo minimo, dice se ClickUp non risponde e non salta le cautele', async () => {
    const m = await monta();
    task(m.finto, 'a', { pf: 1, anno: P });
    task(m.finto, 'fresca', { pf: 2, anno: P, modificata: new Date() });
    let prima = m.finto.chiamate;
    await m.al.giro();
    const unaLettura = m.finto.chiamate - prima;
    expect((await documenti()).map((d) => d.numero)).toEqual([1]); // la task modificata adesso non entra
    // Con una lettura in corso, chi preme "Aggiorna" condivide una sola lettura successiva.
    prima = m.finto.chiamate;
    const giro = m.al.giro();
    expect(await Promise.all([m.al.forza(), m.al.forza()])).toEqual(['aggiornato', 'aggiornato']);
    await giro;
    expect(m.finto.chiamate - prima).toBe(2 * unaLettura);
    // Entro l'intervallo minimo non se ne accoda un'altra.
    prima = m.finto.chiamate;
    const altro = m.al.giro();
    expect(await m.al.forza()).toBe('recente');
    await altro;
    expect(m.finto.chiamate - prima).toBe(unaLettura);
    m.passa(1);
    prima = m.finto.chiamate;
    expect(await m.al.forza()).toBe('aggiornato');
    expect(m.finto.chiamate - prima).toBe(unaLettura);
    prima = m.finto.chiamate;
    expect(await m.al.forza()).toBe('recente');
    expect(m.finto.chiamate).toBe(prima);
    m.finto.giu = true;
    m.passa(1);
    expect(await m.al.forza()).toBe('clickup_non_risponde');
    expect(await m.al.forza()).toBe('clickup_non_risponde');
    await m.app.close();
  });

  it('"Aggiorna" con il servizio non pronto da 4 minuti legge ma non scrive', async () => {
    const m = await monta(undefined, { caldo: false });
    task(m.finto, 'a', { pf: 1, anno: P });
    expect(await m.al.forza()).toBe('aggiornato');
    expect(await documenti()).toEqual([]);
    await m.app.close();
  });

  it('rotta "Aggiorna": sessione, CSRF, ruolo e OTP; la risposta non porta dati', async () => {
    const m = await monta(undefined, { otp: true });
    task(m.finto, 'a', { pf: 1, anno: P, biz: 'reti' });
    const url = '/dashboard/api/documenti-aggiornamento';
    const post = (headers: Record<string, string>) => m.app.inject({ method: 'POST', url, headers });
    const { 'x-richiesta': _x, ...senzaCsrf } = OWNER;
    expect((await post({})).statusCode).toBe(401);
    expect((await post(senzaCsrf)).statusCode).toBe(403);
    expect((await post(cookie(['assistenza'], [VISUAL], 'ass'))).statusCode).toBe(403);
    const vecchio = {
      ...OWNER,
      cookie: `__Host-dash_sess=${firma({ sub: 'o', nome: 'o', email: 'o@example.org', ruoli: ['owner'], business: null, exp: adesso() + 3600, auth_time: adesso() - 600 }, SEGRETO)}`,
    };
    const otp = await post(vecchio);
    expect([otp.statusCode, otp.json().rifai_login]).toEqual([401, true]);
    expect(m.finto.chiamate).toBe(0);
    const ok = await post(AMM);
    expect([ok.statusCode, ok.json()]).toEqual([200, { esito: 'aggiornato' }]);
    // Chi non è owner continua a vedere solo le sue attività.
    expect((await elenco(m, '', AMM)).documenti).toEqual([]);
    expect((await elenco(m)).documenti).toHaveLength(1);
    await m.app.close();
  });

  it('la pagina risponde subito dal DB; la lettura parte solo se il dato ha più di 2 minuti, una alla volta; quota contenuta', async () => {
    const m = await monta();
    task(m.finto, 'a', { pf: 1, anno: P });
    const uno = await elenco(m);
    expect(uno).toMatchObject({ aggiornamento: true, documenti: [] });
    expect((await get(m, '/dashboard/api/documenti-aggiornamento')).statusCode).toBe(200);
    const due = await elenco(m);
    expect(due.aggiornamento).toBe(false);
    expect(due.documenti).toHaveLength(1);
    // Le richieste non dipendono da quante task ci sono: stessa quota con 1 e con 30.
    m.passa(3);
    let prima = m.finto.chiamate;
    m.al.allApertura();
    await m.al.attendi();
    const conUna = m.finto.chiamate - prima;
    for (let i = 0; i < 29; i++) task(m.finto, `t${i}`, { pf: 100 + i, anno: P });
    m.passa(3);
    prima = m.finto.chiamate;
    const insieme = [m.al.allApertura(), m.al.allApertura()];
    expect(insieme).toEqual([true, true]);
    await m.al.attendi();
    expect(m.finto.chiamate - prima).toBe(conUna);
    await m.app.close();
  });

  it('da sistemare e nomi solo all’owner; mai nel DB, nei log e nel registro', async () => {
    const log = logCatturato();
    const m = await monta(log.logger);
    task(m.finto, 'a', { pf: 1, ft: 1, anno: P, biz: 'visual', cliente: 'Mario Rossi', stato: 'pagata', tipoStato: 'done' });
    task(m.finto, 'b', { pf: 2, anno: P, totale: null, cliente: 'Mario Rossi' });
    await m.al.giro();
    const o = await elenco(m);
    expect(o.da_sistemare).toEqual([expect.objectContaining({ tipo: 'proforma', numero: 2, cliente: 'Mario Rossi', url: 'https://app.clickup.com/t/b' })]);
    expect((await elenco(m, '', AMM)).da_sistemare).toBeUndefined();
    const db = JSON.stringify([
      (await admin.query('SELECT * FROM documenti')).rows,
      (await admin.query('SELECT * FROM pagamenti')).rows,
      (await admin.query('SELECT * FROM audit_log')).rows,
      (await admin.query('SELECT * FROM storico')).rows,
      m.avvisi,
    ]);
    for (const s of SENSIBILI) {
      expect(db).not.toContain(s);
      expect(log.righe.join('')).not.toContain(s);
    }
    await m.app.close();
  });

  it('la pagina non ha pulsanti di importazione: elenco "Da sistemare", collegamento e nessun nome di attività né anno nel codice', async () => {
    const { FATTURE } = await import('../src/ui/fatture.js');
    const { IMPOSTAZIONI } = await import('../src/ui/impostazioni.js');
    expect(IMPOSTAZIONI).not.toContain('imp_storico');
    expect(FATTURE).toContain('Da sistemare in ClickUp');
    expect(FATTURE).toContain('Apri in ClickUp');
    expect(FATTURE).not.toMatch(/Importa\b|'visual|visual\.|reti\.|heyciar|gazzolaelia/);
    expect(() => new Function(FATTURE)).not.toThrow();
  });
});

describe('0 vale come vuoto', () => {
  it('nr-fattura 0: entra la proforma, nessuna voce "Fattura 0", non risulta fatturata e l’annullo passa', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    task(m.finto, 'k', { pf: 1, ft: 0, anno: Y, data: oggiRoma(), biz: 'visual', stato: 'annullata', tipoStato: 'unstarted' });
    task(m.finto, 'z', { pf: 4, ft: 0, anno: P, biz: 'visual', nota: 0 });
    await m.al.giro();
    expect((await documenti()).map((d) => [d.tipo, d.numero, d.stato])).toEqual([['proforma', 4, 'creato'], ['proforma', 1, 'annullato']]);
    expect(m.al.daSistemare()).toEqual([]);
    expect(m.al.vista('z')).toMatchObject({ fatturata: false });
    expect(m.al.esclusioni().nonDaFatturare).toEqual(['k']); // solo perché annullata
    await m.app.close();
  });

  it('solo zeri: come con i campi vuoti, la task si conta soltanto', async () => {
    const m = await monta();
    task(m.finto, 'z', { pf: 0, ft: 0, anno: P });
    await m.al.giro();
    expect(await elenco(m)).toMatchObject({ da_sistemare: [], senza_numero: 1 });
    expect(await documenti()).toEqual([]);
    await m.app.close();
  });
});

describe('task senza numero', () => {
  it('fattura complessiva e due singole svuotate: entra una volta, nessuna voce per le singole, solo il conteggio e nessun avviso', async () => {
    const m = await monta();
    await contatore('fattura', 3);
    task(m.finto, 'tutte', { ft: 3, anno: Y, dataFt: `${Y}-01-02`, data: `${Y}-01-02`, totale: null, totaleFt: 300, biz: 'visual' });
    // nome che inizia con un numero, Chiave della complessiva e cliente collegato: i numeri vengono solo da nr-fattura e nr-proforma di quella task
    task(m.finto, 'una', { anno: Y, chiave: `fattura|${Y}|3`, cliente: 'Mario Rossi' }).nome = '18-scala';
    task(m.finto, 'due', { anno: Y, ft: 0, stato: 'annullata', tipoStato: 'unstarted' });
    const riga = task(m.finto, 'riga', {});
    riga.parent = 'tutte'; // le subtask sono righe: non si contano
    await m.al.giro();
    await m.al.giro();
    expect((await documenti()).map((d) => [d.tipo, d.numero, d.totale])).toEqual([['fattura', 3, '300.00']]);
    expect(await elenco(m)).toMatchObject({ da_sistemare: [], senza_numero: 2 });
    expect(codici(m)).toEqual([]);
    // documenti.sh: conteggio delle righe prese da ClickUp, per anno e tipo
    expect((await riepilogo(pool, 24)).storico).toEqual([{ anno: Y, tipo: 'fattura', n: 1 }]);
    await m.app.close();
  });

  it('a schermo: una riga sola in fondo, fuori dal numero del titolo, senza nomi né pulsanti', async () => {
    const { FATTURE } = await import('../src/ui/fatture.js');
    type N = { tag: string; attr: Record<string, unknown>; figli: (N | null)[] };
    const E = (tag: string, attr: Record<string, unknown> | null, figli?: unknown): N => ({ tag, attr: attr ?? {}, figli: ([] as unknown[]).concat(figli ?? []) as N[] });
    const testi = (n: N | null): string[] => (n === null ? [] : [...(n.attr['text'] ? [String(n.attr['text'])] : []), ...n.figli.flatMap(testi)]);
    const card = new Function('E', 'fat_link', `${FATTURE.slice(FATTURE.indexOf('function fat_daSistemare'), FATTURE.indexOf('/** Cella "Cliente"'))}; return fat_daSistemare;`)(E, () => null) as (v: object[], n: number) => N | null;
    expect(card([], 0)).toBeNull();
    expect(testi(card([], 2))).toEqual(['Da sistemare in ClickUp', '2 task senza numero']);
    const una = { tipo: 'proforma', numero: 1, anno: P, motivo: 'numero doppio in ClickUp', cosa: '', documento: 'F-a', cliente: null, url: 'u' };
    const t = testi(card([una], 3));
    expect(t[0]).toBe('Da sistemare in ClickUp (1)');
    expect(t[t.length - 1]).toBe('3 task senza numero');
  });
});

describe('niente scarti silenziosi', () => {
  it('bozza o stato aperto con numero, numero senza task, chiave copiata, nota di credito che il portale non ha', async () => {
    const m = await monta();
    await contatore('proforma', 6);
    await delServizio('dashboard|pf', 'proforma', 'mia'); // 7
    await delServizio('dashboard|pf-sola', 'proforma', 'x'); // 8, poi senza task
    await admin.query(`UPDATE documenti SET clickup_task_id = NULL WHERE numero = 8`);
    await contatore('nota_credito', 0);
    await delServizio('dashboard|nc:1|nota_credito', 'nota_credito' as never, 'nota-mia');
    task(m.finto, 'mia', { pf: 7, anno: Y, data: oggiRoma(), biz: 'visual' });
    task(m.finto, 'bz', { pf: 2, anno: P, stato: 'da creare pf', tipoStato: 'custom' });
    task(m.finto, 'ap', { pf: 3, anno: P, stato: 'nuovo', tipoStato: 'open' });
    task(m.finto, 'sola', { pf: 8, anno: Y, data: oggiRoma() });
    task(m.finto, 'copia', { pf: 7, anno: Y, data: oggiRoma(), chiave: `proforma|${Y}|7` });
    task(m.finto, 'copia2', { pf: 5, anno: P, chiave: `proforma|${Y}|7` });
    task(m.finto, 'nota-mia', { nota: 1, tipoDoc: 'nota-credito' });
    task(m.finto, 'nota-altra', { nota: 9, tipoDoc: 'nota-credito' });
    const prima = (await documenti()).length;
    await m.al.giro();
    expect(await documenti()).toHaveLength(prima);
    expect(await sistemare(m)).toEqual({
      bz: 'in bozza', ap: 'in bozza', sola: 'numero già nel portale, senza task collegata', copia: 'Chiave documento di un’altra task', copia2: 'Chiave documento di un’altra task',
      'nota-altra': 'nota di credito: non importata',
    });
    const voci = (await elenco(m)).da_sistemare as { motivo: string; cosa: string; tipo: string }[];
    for (const v of voci) expect(v.cosa).not.toBe('');
    expect(voci.find((v) => v.tipo === 'nota_credito')).toMatchObject({ numero: 9 });
    await m.app.close();
  });

  it('attività non ricavabile: il documento entra ed è segnalato finché il Business non c’è', async () => {
    const m = await monta();
    const t = task(m.finto, 'a', { pf: 1, anno: P });
    await m.al.giro();
    await m.al.giro();
    expect((await doc('proforma', 1)).business).toBeNull();
    expect(await sistemare(m)).toEqual({ a: 'Business vuoto o non riconosciuto' });
    t.campi['biz'] = 'reti';
    await m.al.giro();
    expect((await doc('proforma', 1)).business).toBe(RETI);
    expect(await sistemare(m)).toEqual({});
    await m.app.close();
  });

  it('il "cosa fare" nomina il campo da compilare', async () => {
    const m = await monta();
    task(m.finto, 'nt', { pf: 9, anno: P, totale: null });
    task(m.finto, 'nd', { pf: 8, anno: P, data: null });
    await m.al.giro();
    const voci = (await elenco(m)).da_sistemare as { url: string; cosa: string }[];
    expect(Object.fromEntries(voci.map((v) => [v.url.split('/').pop(), v.cosa]))).toEqual({ nt: 'Compila t-proforma', nd: 'Compila d-documento' });
    await m.app.close();
  });
});

describe('copie archiviate con lo stesso numero', () => {
  const proforma = (o: Partial<T> = {}): T => ({ pf: 9, anno: P, biz: 'visual', ...o });
  const arch = (o: Partial<T> = {}) => proforma({ archiviata: true, ...o });
  const entrate = async () => (await admin.query(`SELECT tipo, numero, clickup_task_id AS task FROM documenti ORDER BY id`)).rows;
  const giro = async (tasks: Record<string, T>) => {
    const m = await monta();
    for (const [id, o] of Object.entries(tasks)) task(m.finto, id, o);
    await m.al.giro();
    return m;
  };

  it('una attiva e due archiviate (una incompleta): entra l’attiva, nessuna voce e nessun avviso', async () => {
    const m = await giro({ viva: proforma(), vecchia: arch(), altra: arch({ totale: null }) });
    expect(await entrate()).toEqual([{ tipo: 'proforma', numero: 9, task: 'viva' }]);
    expect(await sistemare(m)).toEqual({});
    expect(codici(m)).toEqual([]);
    // al giro dopo il documento è nel DB: le copie restano mute e il documento non cambia
    await m.al.giro();
    expect(await sistemare(m)).toEqual({});
    expect(await entrate()).toHaveLength(1);
    await m.app.close();
  });

  it('due attive: numero doppio, nessuna entra; l’archiviata è indicata come tale', async () => {
    const m = await giro({ una: proforma(), due: proforma(), vecchia: arch() });
    expect(await entrate()).toEqual([]);
    const voci = (await elenco(m)).da_sistemare as { url: string; motivo: string; archiviata?: boolean }[];
    expect(voci.map((v) => [v.url.split('/').pop(), v.motivo, v.archiviata ?? false]).sort()).toEqual([
      ['due', 'numero doppio in ClickUp', false],
      ['una', 'numero doppio in ClickUp', false],
      ['vecchia', 'numero doppio in ClickUp', true],
    ]);
    await m.app.close();
  });

  it('due attive di cui una incompleta: non entra nessuna', async () => {
    const m = await giro({ una: proforma(), due: proforma({ totale: null }) });
    expect(await entrate()).toEqual([]);
    expect(await sistemare(m)).toEqual({ una: 'numero doppio in ClickUp', due: 'dati mancanti: totale' });
    await m.app.close();
  });

  it('tutte archiviate: numero doppio', async () => {
    const m = await giro({ a: arch(), b: arch() });
    expect(await entrate()).toEqual([]);
    expect(await sistemare(m)).toEqual({ a: 'numero doppio in ClickUp', b: 'numero doppio in ClickUp' });
    await m.app.close();
  });

  it('attiva incompleta e archiviata completa: l’archiviata non entra al suo posto', async () => {
    const m = await giro({ viva: proforma({ totale: null }), vecchia: arch() });
    expect(await entrate()).toEqual([]);
    expect(await sistemare(m)).toEqual({ viva: 'dati mancanti: totale' });
    await m.app.close();
  });

  it('attiva senza anno sicuro: l’archiviata non entra e resta il dubbio su tutte e due', async () => {
    const m = await giro({ viva: { pf: 9, data: null, biz: 'visual' }, vecchia: arch() });
    expect(await entrate()).toEqual([]);
    expect(await sistemare(m)).toEqual({ viva: 'dati mancanti: anno, data', vecchia: 'numero doppio in ClickUp' });
    await m.app.close();
  });

  it('archiviata con numero unico: entra come prima; un documento già nel DB non cambia con la regola', async () => {
    const m = await giro({ sola: arch() });
    expect(await entrate()).toEqual([{ tipo: 'proforma', numero: 9, task: 'sola' }]);
    task(m.finto, 'nuova', proforma());
    await m.al.giro();
    expect(await entrate()).toEqual([{ tipo: 'proforma', numero: 9, task: 'sola' }]);
    expect(await sistemare(m)).toEqual({ nuova: 'nel portale questo numero è di un’altra task' });
    await m.app.close();
  });
});

describe('una riga che dà errore', () => {
  const rompi = () =>
    admin.query(`CREATE FUNCTION rompi_riga() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.numero = 2 THEN RAISE EXCEPTION 'guasto di prova'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER rompi_riga BEFORE INSERT ON documenti FOR EACH ROW EXECUTE FUNCTION rompi_riga()`);
  const ripara = () => admin.query('DROP TRIGGER IF EXISTS rompi_riga ON documenti; DROP FUNCTION IF EXISTS rompi_riga()');

  it('non annulla le altre, compare in "da sistemare" e al giro dopo entra', async () => {
    const m = await monta();
    for (const n of [1, 2, 3]) task(m.finto, `t${n}`, { pf: n, anno: P, biz: 'visual' });
    await rompi();
    try {
      await m.al.giro();
      expect((await documenti()).map((d) => d.numero)).toEqual([1, 3]);
      expect(await sistemare(m)).toEqual({ t2: 'salvataggio non riuscito' });
      // Una lettura che non scrive non fa sparire la voce.
      m.servizio.pronto = false;
      await m.al.giro();
      expect(await sistemare(m)).toEqual({ t2: 'salvataggio non riuscito' });
    } finally {
      await ripara();
    }
    m.servizio.pronto = true;
    await m.al.osserva();
    m.passa(5);
    await m.al.giro();
    expect((await documenti()).map((d) => d.numero)).toEqual([1, 2, 3]);
    expect(await sistemare(m)).toEqual({});
    await m.app.close();
  });
});

describe('giro fallito', () => {
  it('avvisa solo alla terza lettura periodica fallita di fila, una volta, senza dati', async () => {
    const m = await monta();
    task(m.finto, 'a', { pf: 1, anno: P, biz: 'visual', cliente: 'Mario Rossi' });
    const falliti = () => codici(m).filter((c) => c === 'allineamento_fallito');
    m.finto.giu = true;
    await m.al.giro();
    await m.al.giro();
    m.passa(3);
    m.al.allApertura(); // le letture da apertura pagina non contano
    await m.al.attendi();
    expect(falliti()).toEqual([]);
    m.finto.giu = false;
    await m.al.giro(); // un successo azzera il conto
    m.finto.giu = true;
    await m.al.giro();
    await m.al.giro();
    expect(falliti()).toEqual([]);
    await m.al.giro();
    await m.al.giro();
    expect(falliti()).toHaveLength(1);
    expect(voceDi('allineamento_fallito')).toMatchObject({ gravita: 'errore', noto: true });
    for (const s of SENSIBILI) expect(JSON.stringify(m.avvisi)).not.toContain(s);
    await m.app.close();
  });
});

describe('"Da sistemare" a schermo', () => {
  type N = { tag: string; attr: Record<string, unknown>; figli: (N | string | null)[] };
  const E = (tag: string, attr: Record<string, unknown> | null, figli?: unknown): N => ({ tag, attr: attr ?? {}, figli: ([] as unknown[]).concat(figli ?? []) as N[] });
  const testo = (n: N | string | null): string => (n === null ? '' : typeof n === 'string' ? n : [String(n.attr['text'] ?? ''), ...n.figli.map(testo)].join(' '));
  const tutti = (n: N | string | null, tag: string): N[] => (n === null || typeof n === 'string' ? [] : [...(n.tag === tag ? [n] : []), ...n.figli.flatMap((f) => tutti(f, tag))]);

  it('le task con lo stesso numero stanno in una voce sola con i loro link', async () => {
    const { FATTURE } = await import('../src/ui/fatture.js');
    const { CSS } = await import('../src/ui/stile.js');
    const card = new Function('E', `${FATTURE}; return fat_daSistemare;`)(E) as (v: object[], senzaNumero: number) => N;
    const voce = (id: string, numero: number | null, motivo: string, cosa: string) => ({ tipo: 'fattura', numero, anno: P, motivo, cosa, documento: `F-${id}`, cliente: null, url: `https://app.clickup.com/t/${id}` });
    const n = card([voce('a', 3, 'numero doppio in ClickUp', 'Lascia il numero su una sola task'), voce('b', 3, 'numero doppio in ClickUp', 'Lascia il numero su una sola task'), voce('c', null, 'stato non riconosciuto: x', 'Usa uno stato previsto')], 0);
    const righe = tutti(n, 'li');
    expect(righe).toHaveLength(2);
    expect(testo(n)).toContain('Da sistemare in ClickUp (2)');
    expect(tutti(righe[0]!, 'a').map((a) => a.attr['href'])).toEqual(['https://app.clickup.com/t/a', 'https://app.clickup.com/t/b']);
    expect(tutti(righe[0]!, 'a').map((a) => a.attr['text'])).toEqual(['Apri in ClickUp 1', 'Apri in ClickUp 2']);
    expect(testo(righe[0]!).match(/Lascia il numero su una sola task/g)).toHaveLength(1);
    expect(tutti(n, 'button')).toEqual([]);
    // La task archiviata è indicata accanto al suo link, e solo lei.
    const conArchiviata = card([voce('a', 3, 'x', 'y'), { ...voce('b', 3, 'x', 'y'), archiviata: true }], 0);
    expect(tutti(conArchiviata, 'span').map(testo).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual(['Apri in ClickUp 2 archiviata', 'archiviata']);
    // Tre colonne su desktop, con i link in una colonna loro.
    expect(CSS).toContain('.ds li{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) 13rem');
  });
});

describe('guardie sui documenti storici', () => {
  async function importati() {
    const m = await monta();
    task(m.finto, 'a', { pf: 1, anno: P, biz: 'visual' });
    task(m.finto, 'b', { pf: 2, ft: 1, anno: P, biz: 'visual' });
    await m.al.giro();
    expect(await documenti()).toHaveLength(3);
    return m;
  }

  it('conversione chiusa (409), rotte del pagamento tolte (404): nulla cambia', async () => {
    const m = await importati();
    const prima = await documenti();
    const pf = encodeURIComponent(`storico|${P}|proforma|1`);
    const ft = encodeURIComponent(`storico|${P}|fattura|1`);
    const prove: ['POST' | 'DELETE', string, object, number, string | undefined][] = [
      ['POST', `${pf}/converti`, {}, 409, 'documento_storico'],
      ['POST', `${ft}/pagamento`, { data: oggiRoma(), metodo: 'bonifico' }, 404, undefined],
      ['DELETE', `${ft}/pagamento`, {}, 404, undefined],
    ];
    for (const [method, coda, payload, stato, codice] of prove) {
      const r = await m.app.inject({ method, url: `/dashboard/api/documenti/${coda}`, headers: OWNER, ...(method === 'POST' ? { payload } : {}) });
      expect([coda, r.statusCode, r.json().codice]).toEqual([coda, stato, codice]);
    }
    // Senza il permesso esplicito delle rotte del portale, il cambio di stato resta rifiutato (API esterna /annulla).
    await expect(cambiaStato(pool, `storico|${P}|proforma|1`, 'annullato', { noteAnnullo: 'x' })).rejects.toMatchObject({ codice: 409 });
    expect(await documenti()).toEqual(prima);
    nienteScritture(m.finto);
    await m.app.close();
  });

  it('riconciliazione: nessuna task rigenerata, nessuna collisione, lo storico non conta per i buchi', async () => {
    const m = await monta();
    await contatore('proforma', 5);
    task(m.finto, 'a', { pf: 1, anno: Y, data: `${Y}-01-02` });
    await m.al.giro();
    expect(await documenti()).toHaveLength(1);
    m.finto.crm.set(DOC, []);
    m.finto.aggiungiAMano(DOC, [{ tipo: 'proforma', anno: Y, numero: 1 }]);
    const quante = m.finto.task.size;
    const muto = { info() {}, warn() {}, error() {} } as never;
    const r = await riconcilia({ pool, notif: notificheFinte(), log: muto, riservatoMaxOre: 24, clickup: { api: m.finto, cfg: m.cfg.clickup!, log: logMuto, notif: notificheFinte(), pool } as never });
    expect(r.rigenerate).toEqual([]);
    expect(r.collisioni).toEqual([]);
    expect(r.buchi).toEqual([]);
    expect(m.finto.task.size).toBe(quante);
    await m.app.close();
  });

  it('nessuna etichetta fuori dalla tabella business in elenco, dettaglio, ricerca, kpi, cruscotto, CSV, filtri, registro', async () => {
    const m = await monta();
    await riservaTest(pool, { ref: 'dashboard|pf-z', tipo: 'fattura', fonte: 'dashboard', business: VECCHIA, payload: { righe: [{ importo: 70 }] } });
    await admin.query(`INSERT INTO audit_log (chi, azione, oggetto, business, dettagli) VALUES ('s', 'prova', $1, $1, $2::jsonb)`, [VECCHIA, JSON.stringify({ attivita: VECCHIA })]);
    task(m.finto, 'a', { ft: 1, anno: P, dataFt: `${P}-03-03`, data: `${P}-03-03`, totale: 40, biz: 'visual' });
    await m.al.giro();
    const urls = [
      '/dashboard/api/documenti',
      `/dashboard/api/documenti/${encodeURIComponent('dashboard|pf-z')}`,
      '/dashboard/api/documenti-riepilogo',
      '/dashboard/api/cerca?q=1',
      '/dashboard/api/oggi',
      `/dashboard/api/kpi/business?da=${P}-01-01&a=${Y}-12-31`,
      `/dashboard/api/kpi/panoramica?da=${P}-01-01&a=${P}-12-31`,
      `/dashboard/api/kpi/panoramica?da=${Y}-01-01&a=${Y}-12-31`,
      '/dashboard/api/export/documenti',
      '/dashboard/api/filtri',
      '/dashboard/api/piani-sla',
      '/dashboard/api/impostazioni/sla',
      '/dashboard/api/impostazioni/audit',
      '/dashboard/api/impostazioni/audit/export',
      '/dashboard/api/impostazioni/utenti',
    ];
    for (const u of urls) {
      const r = await get(m, u);
      expect([u, r.statusCode]).toEqual([u, 200]);
      expect([u, r.body.includes(VECCHIA)]).toEqual([u, false]);
    }
    expect((await get(m, '/dashboard/api/export/documenti')).body).toContain('Da verificare');
    expect((await elenco(m, '', AMM_VECCHIA)).documenti).toHaveLength(1);
    await m.app.close();
  });
});

describe('POST /v1/documenti: attività controllata anche per la fonte clickup', () => {
  it('attività non registrata: 422, un avviso, nessun numero consumato; registrata: emette', async () => {
    const m = await monta();
    const busta = (business: string) => ({ ref: 'x|proforma|unica', tipo: 'proforma', fonte: 'clickup', dati_fonte: { clickup: { task_progetto_id: 'x' } }, business, cliente: { nome: 'Cliente Finto' }, righe: [{ descrizione: 'r', importo: 10 }] });
    const no = await m.app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: busta(VECCHIA) });
    expect(no.statusCode).toBe(422);
    expect(no.json().codice).toBe('business_non_valido');
    expect(m.avvisiApp.map((a) => a.codice)).toContain('documento_business_sconosciuto');
    expect(await contatori()).toEqual([]);
    const si = await m.app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: busta(VISUAL) });
    expect(si.statusCode).toBe(200);
    await m.app.close();
  });
});

describe('numeri doppi in elenco (#194)', () => {
  type Solo = { tipo: string; anno: number; numero: number; url: string; gruppo: string | null; business: string | null; totale: number | null; data_riserva: string | null; cliente: string | null; numero_doppio: boolean };
  type Riga = { numero: number; numero_doppio?: boolean };
  const solo = (o: { solo_clickup?: Solo[] }) => (o.solo_clickup ?? []).map((x) => x.url.split('/').pop()!).sort();
  const segnati = (o: { documenti: Riga[] }) => o.documenti.filter((d) => d.numero_doppio).map((d) => d.numero);
  const nove = (o: Partial<T> = {}): T => ({ pf: 9, anno: P, biz: 'visual', ...o });
  const giro = async (tasks: Record<string, T>) => {
    const m = await monta();
    for (const [id, o] of Object.entries(tasks)) task(m.finto, id, o);
    await m.al.giro();
    return m;
  };

  it('nessuna riga nel DB: le due task stanno in elenco a parte, con i dati di ClickUp; il DB e i conteggi restano vuoti', async () => {
    const m = await giro({ una: nove({ cliente: 'Mario Rossi' }), due: nove({ totale: null, data: null, stato: 'pagata', tipoStato: 'done', biz: undefined }) });
    const o = await elenco(m);
    expect(o).toMatchObject({ documenti: [], totale: 0, somma: 0 });
    expect(solo(o)).toEqual(['due', 'una']);
    expect(o.solo_clickup[0]).toEqual({ tipo: 'proforma', anno: P, numero: 9, data_riserva: `${P}-03-10`, totale: 100, business: VISUAL, gruppo: 'da_pagare', numero_doppio: true, url: 'https://app.clickup.com/t/una', cliente: 'Mario Rossi' });
    expect(o.solo_clickup[1]).toMatchObject({ data_riserva: null, totale: null, business: null, gruppo: 'pagato', cliente: null });
    expect(await documenti()).toEqual([]);
    nienteScritture(m.finto);
    await m.app.close();
  });

  it('una nel DB: la riga ha il segnale, le altre (tre in tutto) stanno solo in ClickUp; totale, somma, CSV, riepilogo e Oggi invariati', async () => {
    const m = await giro({ prima: { pf: 9, ft: 3, anno: P, biz: 'visual', stato: 'completato' } });
    const viste = async () => ({
      csv: (await get(m, '/dashboard/api/export/documenti')).body,
      riepilogo: (await get(m, `/dashboard/api/documenti-riepilogo?anno=${P}`)).json(),
      oggi: { ...(await get(m, '/dashboard/api/oggi')).json(), generato_il: null },
    });
    const prima = await viste();
    const e0 = await elenco(m);
    expect([segnati(e0), solo(e0)]).toEqual([[], []]);
    task(m.finto, 'due', nove());
    task(m.finto, 'tre', nove({ ft: 3, stato: 'complete', tipoStato: 'closed' }));
    await m.al.giro();
    const o = await elenco(m);
    expect(segnati(o).sort()).toEqual([3, 9]);
    expect([o.totale, o.somma]).toEqual([e0.totale, e0.somma]);
    expect(o.solo_clickup.map((x: Solo) => `${x.tipo} ${x.numero} ${x.url.split('/').pop()}`).sort()).toEqual(['fattura 3 tre', 'proforma 9 due', 'proforma 9 tre']);
    expect(await viste()).toEqual(prima);
    expect(await documenti()).toHaveLength(2);
    // Con la seconda pagina le righe solo ClickUp ci sono ancora e il segnale resta.
    const pagina = await elenco(m, '?limite=1&offset=1');
    expect([pagina.documenti.length, pagina.totale, pagina.solo_clickup.length]).toEqual([1, 2, 3]);
    await m.app.close();
  });

  it('archiviate superate, note di credito, task senza anno sicuro e concluso-cash non fanno un doppio; due sole archiviate sì', async () => {
    const m = await giro({
      viva: nove(), copia: nove({ archiviata: true }),
      nc: { pf: 9, anno: P, nota: 1, tipoDoc: 'nota-credito' },
      senzaAnno: { pf: 9, data: null, biz: 'visual' },
      sporca: { pf: 9, anno: 24, biz: 'visual' },
      sola: { pf: 5, anno: P, biz: 'visual' }, cash: { pf: 5, anno: P, biz: 'visual', stato: 'concluso-cash', tipoStato: 'done' },
      a: { pf: 6, anno: P, archiviata: true }, b: { pf: 6, anno: P, archiviata: true },
    });
    const o = await elenco(m);
    expect(solo(o)).toEqual(['a', 'b']);
    expect(segnati(o)).toEqual([]);
    // La concluso-cash non si vede, ma per l'ingresso nel DB il numero resta doppio come prima.
    expect((await sistemare(m))['sola']).toBe('numero doppio in ClickUp');
    await m.app.close();
  });

  it('la bozza si conta e si mostra "Bozza"; dopo la correzione in ClickUp "Aggiorna" toglie il segnale', async () => {
    const m = await giro({ viva: nove() });
    const b = task(m.finto, 'bz', nove({ stato: 'bozza', tipoStato: 'open' }));
    await m.al.giro();
    const o = await elenco(m);
    expect(segnati(o)).toEqual([9]);
    expect(o.solo_clickup).toEqual([expect.objectContaining({ gruppo: 'bozza', url: 'https://app.clickup.com/t/bz' })]);
    b.campi['campo-nr-p'] = '10';
    b.modificata = new Date();
    const r = await m.app.inject({ method: 'POST', url: '/dashboard/api/documenti-aggiornamento', headers: OWNER });
    expect(r.json()).toEqual({ esito: 'aggiornato' });
    const dopo = await elenco(m);
    expect(segnati(dopo)).toEqual([]);
    expect(dopo.solo_clickup).toBeUndefined();
    await m.app.close();
  });

  it('gli stessi filtri dell’elenco, sul solo ClickUp; origine, pagamento, scadenza e "da fatturare" la svuotano', async () => {
    // Con la lista CLIENTI il filtro per nome funziona come sulle righe del DB.
    const m = await monta(undefined, { env: { CLICKUP_LIST_ID_CLIENTI: 'lista-clienti' } });
    m.finto.aggiungiCrm('lista-clienti', { id: 'c1', nome: 'Mario Rossi' });
    for (const [id, o] of Object.entries({
      una: nove({ cliente: 'Mario Rossi', data: `${P}-03-10` }),
      due: nove({ totale: 300, data: `${P}-05-20`, stato: 'completato', biz: 'reti' }),
      tre: nove({ totale: 50, data: `${P}-04-01`, stato: 'annullata', tipoStato: 'unstarted' }),
    })) task(m.finto, id, o);
    await m.al.giro();
    const casi: [string, string[]][] = [
      ['', ['due', 'tre', 'una']],
      ['tipo=proforma', ['due', 'tre', 'una']],
      ['tipo=fattura', []],
      [`anno=${P}`, ['due', 'tre', 'una']],
      [`anno=${P - 1}`, []],
      [`da=${P}-04-01`, ['due', 'tre']],
      [`a=${P}-04-01`, ['tre', 'una']],
      ['importo_min=100', ['due', 'una']],
      ['importo_max=100', ['tre', 'una']],
      [`q=9/${P}`, ['due', 'tre', 'una']],
      ['q=77', []],
      [`business=${RETI}`, ['due']],
      ['gruppo=completo', ['due']],
      ['gruppo=annullato,da_pagare', ['tre', 'una']],
      ['stato=annullato', ['tre']],
      ['stato=cu:completato', ['due']],
      ['stato=creato', []],
      ['cliente=rossi', ['una']],
      ['fonte=stripe', []],
      ['fonte=gocardless', []],
      ['fonte=clickup', ['due', 'tre', 'una']],
      ['tipo=proforma,fattura', ['due', 'tre', 'una']],
      ['pagamento=da_pagare', []],
      [`scadenza_da=${P}-01-01`, []],
      ['da_fatturare=1', []],
    ];
    for (const [q, attese] of casi) {
      const r = await get(m, `/dashboard/api/documenti?${q}`);
      expect([q, r.statusCode, solo(r.json())]).toEqual([q, 200, attese]);
    }
    const ordine = async (o: string) => ((await elenco(m, `?ordine=${o}`)).solo_clickup as Solo[]).map((x) => x.url.split('/').pop());
    expect(await ordine('recenti')).toEqual(['due', 'tre', 'una']);
    expect(await ordine('vecchi')).toEqual(['una', 'tre', 'due']);
    expect(await ordine('importo')).toEqual(['due', 'una', 'tre']);
    await m.app.close();
  });

  it('chi non è owner: contano solo le task delle sue attività, mai quelle ignote; con una sola visibile nessun segnale', async () => {
    const m = await giro({ mia: nove() });
    task(m.finto, 'altrui', nove({ biz: 'reti' }));
    task(m.finto, 'ignota', nove({ biz: undefined }));
    await m.al.giro();
    for (const chi of [AMM, AMM_VECCHIA]) {
      const o = await elenco(m, '', chi);
      expect(o.documenti).toHaveLength(1);
      expect([segnati(o), o.solo_clickup]).toEqual([[], undefined]);
    }
    expect(solo(await elenco(m))).toEqual(['altrui', 'ignota']);
    task(m.finto, 'seconda', nove());
    await m.al.giro();
    const o = await elenco(m, '', AMM);
    expect([segnati(o), solo(o)]).toEqual([[9], ['seconda']]);
    expect(JSON.stringify(o)).not.toMatch(/altrui|ignota/);
    expect(solo(await elenco(m))).toEqual(['altrui', 'ignota', 'seconda']);
    await m.app.close();
  });

  it('documento nel portale con il numero cambiato in ClickUp, già di un’altra task: tutte e due in elenco, la riga del DB senza segnale', async () => {
    const m = await monta();
    const mia = task(m.finto, 'mia', nove({ chiave: `proforma|${P}|9` }));
    await m.al.giro();
    expect((await doc('proforma', 9)).clickup_task_id).toBe('mia');
    mia.campi['campo-nr-p'] = '10';
    task(m.finto, 'altra', nove({ pf: 10 }));
    await m.al.giro();
    const o = await elenco(m);
    expect(o.documenti.map((d: Riga) => [d.numero, d.numero_doppio ?? false])).toEqual([[9, false]]);
    expect(solo(o)).toEqual(['altra', 'mia']);
    expect(o.solo_clickup.map((x: Solo) => x.numero)).toEqual([10, 10]);
    await m.app.close();
  });

  it('la task con la Chiave di un documento in lavorazione con quel numero conta, ma non ha una riga a parte', async () => {
    const m = await monta();
    await contatore('proforma', 6);
    await delServizio('dashboard|riservato', 'proforma', null); // 7, riservato e senza task
    task(m.finto, 'sua', { pf: 7, anno: Y, data: oggiRoma(), biz: 'visual', chiave: `proforma|${Y}|7` });
    task(m.finto, 'altra', { pf: 7, anno: Y, data: oggiRoma(), biz: 'visual' });
    await m.al.giro();
    const o = await elenco(m);
    expect([segnati(o), solo(o)]).toEqual([[7], ['altra']]);
    await m.app.close();
  });

  it('chi non è owner conta anche la task che vede solo perché è di un suo documento del DB', async () => {
    const m = await monta();
    const mia = task(m.finto, 'mia', nove());
    await m.al.giro();
    delete mia.campi['biz']; // in ClickUp non ha più l'attività: resta quella del documento
    task(m.finto, 'seconda', nove());
    await m.al.giro();
    const o = await elenco(m, '', AMM);
    expect([segnati(o), solo(o)]).toEqual([[9], ['seconda']]);
    await m.app.close();
  });

  it('"Anno" non valido o lontano dalla data: non conta, anche se la task è scartata prima per un altro motivo', async () => {
    const m = await giro({
      viva: nove(),
      bozza: nove({ anno: 24, stato: 'bozza', tipoStato: 'open' }),
      ignoto: nove({ stato: 'stato nuovo', tipoStato: 'closed', data: `${P - 5}-03-10` }),
      manca: nove({ totale: null, data: `${P - 5}-03-10` }),
    });
    const o = await elenco(m);
    expect([segnati(o), o.solo_clickup]).toEqual([[], undefined]);
    await m.app.close();
  });
});

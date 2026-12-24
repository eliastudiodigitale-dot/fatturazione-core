// Aggiornamento automatico da ClickUp (#189, #191): inserimento dei documenti, documenti già nel DB che seguono la task, freno, migrazione 012,
// stato mostrato, guardie sui documenti `storico` ed etichette delle attività (#187). Postgres reale, ClickUp finto, dati FINTI.
// Anni relativi a quello corrente: nel codice non c'è nessun anno fisso.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { creaAllineamento } from '../src/allineamento-clickup.js';
import { mezzanotteRoma } from '../src/api-crm.js';
import type { CampoLista, TaskCrm } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { cambiaStato, perRef } from '../src/documenti.js';
import { provaLockDocumento } from '../src/lock-documento.js';
import { oggiRoma, registraPagamento } from '../src/pagamenti.js';
import { riconcilia } from '../src/riconciliazione.js';
import { AUTH, ClickUpFinto, admin, cfgTest, costruisci, logCatturato, logMuto, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';
import { CONTAINER } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await admin.query('GRANT UPDATE (business) ON documenti TO fatturazione_app');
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
    ...(o.cliente ? { relazioni: { cli: [{ id: 'c1', nome: o.cliente }] } } : {}),
  });
}

async function monta(logger?: unknown, { caldo = true } = {}) {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(DOC, CAMPI);
  const cfg = cfgTest(ENV);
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
  const r = await costruisci({ pool, cfg, clickup: finto, logger, allineamento: al });
  const passa = (minuti: number) => void (orologio.salto += minuti * 60_000);
  return { ...r, finto, al, servizio, avvisi: notif.lista, avvisiApp: r.notif.lista, passa };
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
    task(m.finto, 'a', { pf: 1, anno: P, modificata: new Date() });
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
    expect(await sistemare(m)).toEqual({
      boh: 'stato non riconosciuto: stato nuovo', nd: 'dati mancanti: data', nt: 'dati mancanti: totale', vuota: 'dati mancanti: numero',
      fa: 'fattura su una task annullata', fut: 'anno nel futuro', sporco: 'campo Anno non valido', sporco2: 'campo Anno non valido',
    });
    await m.al.giro();
    expect(codici(m)).toEqual(['clickup_documenti_da_sistemare']);
    nt.campi['campo-tot-p'] = '33';
    await m.al.giro();
    expect((await doc('proforma', 9)).totale).toBe('33.00');
    expect(Object.keys(await sistemare(m))).not.toContain('nt');
    expect(codici(m)).toEqual(['clickup_documenti_da_sistemare']);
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
  it('attività e stato seguono la task subito, solo in avanti; una riga di storico e di audit per cambiamento', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    await delServizio('dashboard|ft', 'fattura', 'f');
    const k = task(m.finto, 'k', { pf: 1, anno: Y, data: oggiRoma(), biz: 'reti', stato: 'annullata', tipoStato: 'unstarted', modificata: new Date() });
    const f = task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), biz: 'visual', stato: 'completato', tipoStato: 'closed', modificata: new Date() });
    await m.al.giro();
    expect(await doc('proforma', 1)).toMatchObject({ stato: 'annullato', business: RETI });
    // Per un documento del servizio "completato" non vuol dire pagata.
    expect(await doc('fattura', 1)).toMatchObject({ stato: 'inviato_sdi', business: VISUAL, pagata: null });
    expect((await admin.query(`SELECT da_stato, a_stato FROM storico WHERE a_stato IN ('annullato', 'inviato_sdi') ORDER BY a_stato`)).rows).toEqual([
      { da_stato: 'creato', a_stato: 'annullato' },
      { da_stato: 'creato', a_stato: 'inviato_sdi' },
    ]);
    expect((await admin.query(`SELECT chi, dettagli->'campi' AS campi FROM audit_log WHERE azione = 'documento.allineato' ORDER BY id`)).rows).toEqual([
      { chi: 'servizio:clickup', campi: ['business', 'stato'] },
      { chi: 'servizio:clickup', campi: ['stato'] },
    ]);
    // Indietro non si torna; attività vuota: resta quella di prima.
    k.stato = { nome: 'pf inviata', tipo: 'custom' };
    f.stato = { nome: 'pf inviata', tipo: 'custom' };
    delete k.campi['biz'];
    const foto = await fotografia();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    nienteScritture(m.finto);
    await m.app.close();
  });

  it('incasso: d-incasso o casella pagata, aggiunto se manca e mai tolto né rimesso dopo "Togli pagata"', async () => {
    const m = await monta();
    await delServizio('dashboard|ft', 'fattura', 'f');
    const f = task(m.finto, 'f', { ft: 1, anno: Y, data: oggiRoma(), pagata: true, dataFt: oggiRoma() });
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ pagata: oggiRoma(), metodo_pagamento: 'altro' });
    expect((await admin.query('SELECT riferimento_esterno, registrato_da FROM pagamenti')).rows).toEqual([{ riferimento_esterno: `clickup:${Y}|fattura|1`, registrato_da: 'servizio:clickup' }]);
    delete f.campi['campo-pagata'];
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBe(oggiRoma());
    await admin.query('UPDATE documenti SET data_pagamento = NULL, metodo_pagamento = NULL, pagato_registrato_da = NULL');
    f.campi['campo-pagata'] = 'true';
    await m.al.giro();
    expect((await doc('fattura', 1)).pagata).toBeNull();
    await m.app.close();
  });

  it('numero, data e totale diversi: un avviso senza dati del cliente, nulla sovrascritto; task sparita: non si tocca', async () => {
    const m = await monta();
    await delServizio('dashboard|pf', 'proforma', 'k');
    await delServizio('dashboard|pf2', 'proforma', 'sparita');
    // Altri documenti con la loro task: una sola sparita resta sotto la soglia del freno.
    for (let i = 3; i <= 5; i++) {
      await delServizio(`dashboard|pf${i}`, 'proforma', `x${i}`);
      task(m.finto, `x${i}`, { pf: i, anno: Y, data: oggiRoma() });
    }
    task(m.finto, 'k', { pf: 1, anno: Y, data: `${P}-01-01`, totale: 999, cliente: 'Mario Rossi' });
    const foto = await fotografia();
    await m.al.giro();
    await m.al.giro();
    expect(await fotografia()).toBe(foto);
    expect(m.avvisi.filter((a) => a.codice === 'documento_diverso_in_clickup').map((a) => (a.dettagli as { campo: string }).campo).sort()).toEqual(['data', 'totale']);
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
    expect(tutti.stati_clickup).toEqual(['completato', 'pagata']);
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
    expect((await get(m, '/dashboard/api/export/documenti')).body).toContain('completato');
    // ClickUp giù: "non verificato" con l'ora dell'ultima lettura.
    m.finto.giu = true;
    m.passa(6);
    await m.al.giro();
    const giu = per(await elenco(m), 1).clickup as never as { verificato: boolean; stato: string | null; letto_il: string };
    expect(giu).toMatchObject({ verificato: false, stato: null });
    expect(Date.parse(giu.letto_il)).toBeGreaterThan(0);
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
    task(m.finto, 'a', { pf: 1, ft: 1, anno: P, cliente: 'Mario Rossi', stato: 'pagata', tipoStato: 'done' });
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

describe('guardie sui documenti storici', () => {
  async function importati() {
    const m = await monta();
    task(m.finto, 'a', { pf: 1, anno: P, biz: 'visual' });
    task(m.finto, 'b', { pf: 2, ft: 1, anno: P, biz: 'visual' });
    await m.al.giro();
    expect(await documenti()).toHaveLength(3);
    return m;
  }

  it('nessuna azione lato server: 409, nulla cambia', async () => {
    const m = await importati();
    const prima = await documenti();
    const pf = encodeURIComponent(`storico|${P}|proforma|1`);
    const ft = encodeURIComponent(`storico|${P}|fattura|1`);
    const pdf = Buffer.from('%PDF-1.4 prova').toString('base64');
    const prove: ['POST' | 'DELETE', string, object][] = [
      ['POST', `${pf}/segna-pagata`, {}],
      ['POST', `${pf}/segna-sdi`, {}],
      ['POST', `${pf}/annulla`, { motivo: 'altro' }],
      ['POST', `${pf}/converti`, {}],
      ['POST', `${ft}/pagamento`, { data: oggiRoma(), metodo: 'bonifico' }],
      ['DELETE', `${ft}/pagamento`, {}],
      ['POST', `${ft}/copia-cortesia`, { pdf }],
    ];
    for (const [method, coda, payload] of prove) {
      const r = await m.app.inject({ method, url: `/dashboard/api/documenti/${coda}`, headers: OWNER, ...(method === 'POST' ? { payload } : {}) });
      expect([coda, r.statusCode, r.json().codice]).toEqual([coda, 409, 'documento_storico']);
    }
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

// "Modifica" dal portale (#207, #195, #205) e azioni sui documenti presi da ClickUp. Postgres reale, ClickUp finto, dati FINTI.
// Ogni modifica va prima in ClickUp e poi nel DB; si scrivono solo i campi toccati; niente sovrascritture silenziose; fatture inviate intoccabili (#9).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { creaAllineamento, osservaScritture } from '../src/allineamento-clickup.js';
import { mezzanotteRoma } from '../src/api-crm.js';
import { ErroreClickUp, type CampoLista, type TaskCrm } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { cambiaStato, perRef } from '../src/documenti.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';
import { contestoEmissione } from '../src/emissione.js';
import { creaScannerFatture } from '../src/fatture-scanner.js';
import { transitoProcesso } from '../src/transito.js';
import { oggiRoma } from '../src/pagamenti.js';
import { AUTH, ClickUpFinto, admin, cfgTest, costruisci, logMuto, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';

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
const AMM_ALTRA = cookie(['amministrazione'], [RETI], 'amm3');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');

const Y = Number(oggiRoma().slice(0, 4));
const P = Y - 1;
const FERMA = new Date(Date.now() - 3_600_000);
/** Due giorni fissi dell'anno scorso, sempre passati e nello stesso anno: per le prove che cambiano la data (vedi `annoScorso`). */
const G_PRIMA = `${P}-03-09`;
const G_DOC = `${P}-03-10`;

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
  campo('t-nota', 't-nota', 'currency'),
  campo('d-nota', 'd-nota', 'date'),
  campo('nota-fatt', 'nota-fatt', 'list_relationship'),
  campo('prj', 'progetto-rif', 'list_relationship'),
  campo('copia', 'invio-copia', 'checkbox'),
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
  const email = creaClienteEmailFinto();
  const r = await costruisci({ pool, cfg, clickup, logger, allineamento: al, dashboard: { otpStepUp: otp, email } });
  const passa = (minuti: number) => void (orologio.salto += minuti * 60_000);
  return { ...r, clickup, finto, al, servizio, email, avvisi: notif.lista, avvisiApp: r.notif.lista, passa };
}
type M = Awaited<ReturnType<typeof monta>>;
const get = async (m: M, url: string, headers = OWNER) => m.app.inject({ method: 'GET', url, headers });
const documenti = async () =>
  (await admin.query(`SELECT ref, anno, tipo, numero, stato, fonte, business, clickup_task_id, totale::text AS totale, payload, data_pagamento::text AS pagata, metodo_pagamento FROM documenti ORDER BY anno, tipo, numero`)).rows;
const doc = async (tipo: string, numero: number) => (await documenti()).find((d) => d.tipo === tipo && d.numero === numero)!;
const contatore = (tipo: string, ultimo: number, anno = Y) => admin.query('INSERT INTO contatori (anno, tipo, ultimo) VALUES ($1, $2, $3) ON CONFLICT (anno, tipo) DO UPDATE SET ultimo = $3', [anno, tipo, ultimo]);
const contatori = async () => (await admin.query('SELECT anno, tipo, ultimo FROM contatori ORDER BY anno, tipo')).rows;

/** Un documento del servizio con la sua task. */
async function delServizio(ref: string, tipo: 'proforma' | 'fattura', taskId: string | null, business = VISUAL, importo = 100) {
  await riservaTest(pool, { ref, tipo, fonte: 'dashboard', business, payload: { righe: [{ importo }] } });
  if (taskId) await cambiaStato(pool, ref, 'creato', { clickupTaskId: taskId });
  return (await perRef(pool, ref))!;
}


const url = (ref: string, az: string) => `/dashboard/api/documenti/${encodeURIComponent(ref)}/${az}`;
type Valori = { data: string | null; totale: number | null; stato: string; incasso: string | null };
const leggi = async (m: M, ref: string, headers = OWNER) => m.app.inject({ method: 'GET', url: url(ref, 'modifica'), headers });
const valori = async (m: M, ref: string): Promise<Valori> => (await leggi(m, ref)).json().valori;
const salva = (m: M, ref: string, prima: Valori, nuovi: Partial<Valori>, headers = OWNER) => m.app.inject({ method: 'POST', url: url(ref, 'modifica'), headers, payload: { prima, nuovi } });
const oggi = () => oggiRoma();
const ieri = () => oggiRoma(new Date(Date.now() - 86_400_000));
const campiScritti = (m: M) => m.finto.campiImpostati.map((c) => c.campoId);
const statiScritti = (m: M) => m.finto.aggiornamenti.map((a) => a.mod.stato);
const nulla = (m: M) => {
  expect(m.finto.campiImpostati).toEqual([]);
  expect(m.finto.aggiornamenti).toEqual([]);
};
const audit = async () => (await admin.query(`SELECT azione, oggetto, dettagli FROM audit_log WHERE azione = 'documento.modificato' ORDER BY id`)).rows;
const pagamenti = async () => (await admin.query('SELECT importo::text AS importo, data::text AS data FROM pagamenti ORDER BY id')).rows;

const PF = 'dashboard|pf';
const FT = 'dashboard|ft';
/**
 * Porta documenti e task all'anno scorso, con la data in G_DOC. Il 1° gennaio "ieri" è di un altro anno rispetto a un documento appena numerato
 * (`data_altro_anno`, giusto così): con un documento dell'anno prima il cambio di data si prova in qualunque giorno.
 */
async function annoScorso(m: M) {
  await admin.query('UPDATE documenti SET anno = $1', [P]);
  for (const t of m.finto.crm.get(DOC)!) {
    t.campi['campo-anno'] = String(P);
    t.campi['campo-data'] = ms(G_DOC);
    if (t.campi['d-fatt']) t.campi['d-fatt'] = ms(G_DOC);
  }
}
/** Proforma e sua task in "pf inviata". */
async function proforma(o: T = {}, opz: Parameters<typeof monta>[1] = {}) {
  const m = await monta(undefined, opz);
  const d = await delServizio(PF, 'proforma', 'k');
  task(m.finto, 'k', { pf: d.numero, anno: Y, data: oggi(), ...o });
  return m;
}
/** Fattura non inviata allo SDI (stato "pagata" o "pf inviata") e sua task. */
async function fattura(o: T = {}) {
  const m = await monta();
  const d = await delServizio(FT, 'fattura', 'f');
  task(m.finto, 'f', { ft: d.numero, anno: Y, data: oggi(), dataFt: oggi(), totaleFt: 100, ...o });
  return m;
}

describe('Modifica di una proforma', () => {
  it('la finestra riceve i valori di ClickUp', async () => {
    const m = await proforma({ data: ieri(), totale: 250 });
    const r = await leggi(m, PF);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({ valori: { data: ieri(), totale: 250, stato: 'da_pagare', incasso: null } });
    nulla(m);
    await m.app.close();
  });

  it('totale e data: si scrive solo il campo toccato, ClickUp e DB; il registro ha solo i nomi dei campi', async () => {
    const m = await proforma();
    await annoScorso(m);
    const prima = await valori(m, PF);
    expect((await salva(m, PF, prima, { totale: 321.5 })).json()).toEqual({ campi: ['totale'] });
    expect(campiScritti(m)).toEqual(['campo-tot-p']);
    expect((await doc('proforma', 1)).totale).toBe('321.50');
    expect((await salva(m, PF, await valori(m, PF), { data: G_PRIMA })).statusCode).toBe(200);
    expect(campiScritti(m)).toEqual(['campo-tot-p', 'campo-data']);
    expect(statiScritti(m)).toEqual([]);
    expect(await valori(m, PF)).toEqual({ data: G_PRIMA, totale: 321.5, stato: 'da_pagare', incasso: null });
    expect((await audit()).map((a) => [a.oggetto, a.dettagli.campi])).toEqual([[PF, ['totale']], [PF, ['data']]]);
    expect(JSON.stringify(await audit())).not.toContain('321');
    await m.app.close();
  });

  it('Pagato scrive data di incasso (oggi), casella e stato; Da pagare svuota e torna a "pf inviata"', async () => {
    const m = await proforma();
    expect((await salva(m, PF, await valori(m, PF), { stato: 'pagato' })).statusCode).toBe(200);
    expect(campiScritti(m)).toEqual(['campo-incasso', 'campo-pagata']);
    expect(statiScritti(m)).toEqual(['pagata']);
    expect(await valori(m, PF)).toMatchObject({ stato: 'pagato', incasso: oggi() });
    expect((await salva(m, PF, await valori(m, PF), { incasso: ieri() })).statusCode).toBe(200);
    expect(await valori(m, PF)).toMatchObject({ stato: 'pagato', incasso: ieri() });
    expect(statiScritti(m)).toEqual(['pagata']);
    expect((await salva(m, PF, await valori(m, PF), { stato: 'da_pagare', incasso: null })).statusCode).toBe(200);
    expect(statiScritti(m)).toEqual(['pagata', 'pf inviata']);
    expect(await valori(m, PF)).toMatchObject({ stato: 'da_pagare', incasso: null });
    await m.app.close();
  });

  it('usa il nome dello stato che esiste nella lista ("pagato")', async () => {
    const m = await proforma();
    m.finto.statiPerLista.set(DOC, [{ nome: 'pf inviata', tipo: 'custom' }, { nome: 'pagato', tipo: 'custom' }] as never);
    await salva(m, PF, await valori(m, PF), { stato: 'pagato' });
    expect(statiScritti(m)).toEqual(['pagato']);
    await m.app.close();
  });

  it('valore cambiato in ClickUp dopo l’apertura: 409 con il valore nuovo, niente sovrascritto; gli altri campi non toccati restano', async () => {
    const m = await proforma();
    await annoScorso(m);
    const prima = await valori(m, PF);
    await m.finto.impostaCampo('k', 'campo-tot-p', 180);
    const r = await salva(m, PF, prima, { totale: 200 });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ codice: 'valore_cambiato', campi: ['totale'], valori: { totale: 180 } });
    expect(campiScritti(m)).toEqual(['campo-tot-p']);
    expect((await doc('proforma', 1)).totale).toBe('100.00');
    // Un altro campo si salva: il totale cambiato in ClickUp non viene toccato.
    expect((await salva(m, PF, prima, { data: G_PRIMA })).statusCode).toBe(200);
    expect(campiScritti(m)).toEqual(['campo-tot-p', 'campo-data']);
    // Secondo salvataggio con la base nuova.
    expect((await salva(m, PF, r.json().valori, { totale: 200 })).statusCode).toBe(200);
    expect((await doc('proforma', 1)).totale).toBe('200.00');
    await m.app.close();
  });

  it('doppio clic: una sola scrittura in ClickUp e nel registro', async () => {
    const m = await proforma();
    const prima = await valori(m, PF);
    const r = await Promise.all([salva(m, PF, prima, { totale: 200 }), salva(m, PF, prima, { totale: 200 })]);
    expect(r.map((x) => x.statusCode)).toEqual([200, 200]);
    expect(campiScritti(m)).toEqual(['campo-tot-p']);
    expect(await audit()).toHaveLength(1);
    await m.app.close();
  });

  it('dati non validi: 400, nulla scritto', async () => {
    const m = await proforma();
    const prima = await valori(m, PF);
    const domani = oggiRoma(new Date(Date.now() + 36 * 3_600_000));
    const casi: [Partial<Valori>, string][] = [
      [{ data: `${Y}-02-30` }, 'data_non_valida'],
      [{ totale: 0 }, 'importo_non_valido'],
      [{ totale: 1.234 }, 'importo_non_valido'],
      [{ stato: 'pagato', incasso: domani }, 'data_futura'],
      [{ incasso: oggi() }, 'incasso_senza_pagato'],
    ];
    for (const [nuovi, codice] of casi) {
      const r = await salva(m, PF, prima, nuovi);
      expect([r.statusCode, r.json().codice], codice).toEqual([400, codice]);
    }
    nulla(m);
    await m.app.close();
  });
});

describe('Modifica di una fattura non inviata', () => {
  it('totale in t-fattura, data in d-fattura, incasso in d-incasso e nel DB', async () => {
    const m = await fattura();
    await annoScorso(m);
    expect((await salva(m, FT, await valori(m, FT), { totale: 150, data: G_PRIMA, stato: 'pagato', incasso: ieri() })).statusCode).toBe(200);
    expect(campiScritti(m)).toEqual(['campo-tot-f', 'campo-tot-p', 'd-fatt', 'campo-incasso', 'campo-pagata']);
    expect(await doc('fattura', 1)).toMatchObject({ totale: '150.00', pagata: ieri() });
    expect(await pagamenti()).toEqual([{ importo: '150.00', data: ieri() }]);
    expect((await salva(m, FT, await valori(m, FT), { stato: 'da_pagare', incasso: null })).statusCode).toBe(200);
    expect((await doc('fattura', 1)).pagata).toBeNull();
    await m.app.close();
  });

  it('fattura inviata (ClickUp "completato", o DB senza stato riconosciuto), annullata o senza task: 409, nulla scritto', async () => {
    const prima: Valori = { data: oggi(), totale: 100, stato: 'da_pagare', incasso: null };
    const m = await fattura({ stato: 'completato' });
    for (const r of [await leggi(m, FT), await salva(m, FT, prima, { totale: 1 })]) expect([r.statusCode, r.json().codice]).toEqual([409, 'documento_inviato']);
    const t = m.finto.crm.get(DOC)![0]!;
    t.stato = { nome: 'stato ignoto', tipo: 'custom' };
    await cambiaStato(pool, FT, 'inviato_sdi');
    expect((await salva(m, FT, prima, { totale: 1 })).json().codice).toBe('documento_inviato');
    await admin.query(`UPDATE documenti SET stato = 'annullato'`);
    expect((await salva(m, FT, prima, { totale: 1 })).json().codice).toBe('documento_annullato');
    await admin.query(`UPDATE documenti SET stato = 'creato', clickup_task_id = NULL`);
    expect((await salva(m, FT, prima, { totale: 1 })).json().codice).toBe('task_mancante');
    nulla(m);
    await m.app.close();
  });

  it('proforma con la fattura già in ClickUp: 409', async () => {
    const m = await proforma({ ft: 3 });
    expect((await leggi(m, PF)).json().codice).toBe('gia_fatturata');
    await m.app.close();
  });
});

describe('data dei documenti numerati (#5, #113) e importo sulle due metà (#111.2)', () => {
  const msDi = (g: string) => String(mezzanotteRoma(g).getTime());

  it('fattura: non prima della precedente, non di un altro anno, non futura; proforma: non di un altro anno. Nulla scritto', async () => {
    const m = await fattura();
    const due = await delServizio('dashboard|ft2', 'fattura', 'g');
    task(m.finto, 'g', { ft: due.numero, anno: Y, data: oggi(), dataFt: oggi(), totaleFt: 100 });
    // Documenti di quest'anno: un altro anno e una data futura (il 31 dicembre "domani" è già un altro anno).
    const domani = oggiRoma(new Date(Date.now() + 36 * 3_600_000));
    const diOggi = await valori(m, 'dashboard|ft2');
    for (const [data, codice] of [[`${P}-12-30`, 'data_altro_anno'], [domani, domani.startsWith(String(Y)) ? 'data_documento_futura' : 'data_altro_anno']] as const) {
      const r = await salva(m, 'dashboard|ft2', diOggi, { data });
      expect([r.statusCode, r.json().codice], data).toEqual([400, codice]);
    }
    // Ordine rispetto alla fattura precedente: sui documenti dell'anno scorso, dove i giorni prima esistono sempre.
    await annoScorso(m);
    const prima = await valori(m, 'dashboard|ft2');
    const r0 = await salva(m, 'dashboard|ft2', prima, { data: G_PRIMA });
    expect([r0.statusCode, r0.json().codice]).toEqual([409, 'data_fuori_ordine']);
    nulla(m);
    // Stesso giorno della precedente: ammesso.
    m.finto.crm.get(DOC)!.find((t) => t.id === 'g')!.campi['d-fatt'] = ms(`${P}-03-20`);
    expect((await salva(m, 'dashboard|ft2', await valori(m, 'dashboard|ft2'), { data: G_DOC })).statusCode).toBe(200);
    await m.app.close();

    await svuota();
    const p = await proforma();
    const r = await salva(p, PF, await valori(p, PF), { data: `${P}-12-30` });
    expect([r.statusCode, r.json().codice]).toEqual([400, 'data_altro_anno']);
    nulla(p);
    await p.app.close();
  });

  it('fattura con la sua proforma: il totale va in t-fattura e t-proforma e in tutte e due le righe', async () => {
    const m = await monta();
    await delServizio(PF, 'proforma', 'f');
    await delServizio(FT, 'fattura', 'f');
    task(m.finto, 'f', { pf: 1, ft: 1, anno: Y, data: oggi(), dataFt: oggi(), totaleFt: 100 });
    expect((await salva(m, FT, await valori(m, FT), { totale: 175 })).json()).toEqual({ campi: ['totale'] });
    expect(campiScritti(m)).toEqual(['campo-tot-f', 'campo-tot-p']);
    expect((await doc('fattura', 1)).totale).toBe('175.00');
    expect((await doc('proforma', 1)).totale).toBe('175.00');
    await m.app.close();
  });

  it('proforma con t-fattura già valorizzata: si scrivono tutte e due', async () => {
    const m = await proforma({ totaleFt: 100 });
    expect((await salva(m, PF, await valori(m, PF), { totale: 130 })).statusCode).toBe(200);
    expect(campiScritti(m)).toEqual(['campo-tot-p', 'campo-tot-f']);
    expect((await doc('proforma', 1)).totale).toBe('130.00');
    await m.app.close();
  });

  it('annullo e "Inviata SDI" insieme: passa uno solo dei due, senza stalli', async () => {
    for (const primo of ['annulla', 'segna-sdi']) {
      await svuota();
      const m = await proforma({ chiave: `proforma|${Y}|1` });
      const chiama = (az: string) => m.app.inject({ method: 'POST', url: url(PF, az), headers: OWNER, payload: az === 'annulla' ? { motivo: 'altro' } : {} });
      const secondo = primo === 'annulla' ? 'segna-sdi' : 'annulla';
      const r = await Promise.all([chiama(primo), chiama(secondo)]);
      expect(r.filter((x) => x.statusCode === 200), r.map((x) => x.body).join(' ')).toHaveLength(1);
      const tutti = await documenti();
      const fatte = tutti.filter((d) => d.tipo === 'fattura').length;
      expect(tutti.find((d) => d.tipo === 'proforma')!.stato === 'annullato').toBe(fatte === 0);
      await m.app.close();
    }
  });

  it('nota di credito: una già collegata in ClickUp ferma anche le fatture del servizio', async () => {
    const m = await fattura({ stato: 'complete', tipoStato: 'closed', chiave: `fattura|${Y}|1` });
    await cambiaStato(pool, FT, 'inviato_sdi');
    m.finto.aggiungiCrm(DOC, { id: 'n', nome: 'NC', relazioni: { 'nota-fatt': [{ id: 'f', nome: 'x' }] } });
    const r = await m.app.inject({ method: 'POST', url: url(FT, 'nota-credito'), headers: OWNER, payload: { motivo: 'errore_importi' } });
    expect([r.statusCode, r.json().codice]).toEqual([409, 'nota_gia_in_clickup']);
    expect((await documenti()).filter((d) => d.tipo === 'nota_credito')).toEqual([]);
    await m.app.close();
  });
});

describe('guasti e guardie', () => {
  it('ClickUp giù: errore, DB invariato', async () => {
    const m = await proforma();
    const prima = await valori(m, PF);
    m.finto.giu = true;
    expect((await salva(m, PF, prima, { totale: 200 })).statusCode).toBeGreaterThanOrEqual(500);
    m.finto.giu = false;
    m.finto.faiFallire = () => new ErroreClickUp(500, 'guasto');
    const r = await salva(m, PF, prima, { totale: 200 });
    expect([r.statusCode, r.json().codice, r.json().non_salvati]).toEqual([502, 'clickup_non_disponibile', ['totale']]);
    expect((await doc('proforma', 1)).totale).toBe('100.00');
    expect(await audit()).toEqual([]);
    await m.app.close();
  });

  it('registro non scritto: il DB non cambia; ripetendo si completa senza riscrivere in ClickUp', async () => {
    const m = await proforma();
    const prima = await valori(m, PF);
    await admin.query('ALTER TABLE audit_log RENAME TO audit_log_fuori');
    try {
      expect((await salva(m, PF, prima, { totale: 200 })).statusCode).toBe(500);
    } finally {
      await admin.query('ALTER TABLE audit_log_fuori RENAME TO audit_log');
    }
    expect((await doc('proforma', 1)).totale).toBe('100.00');
    expect((await salva(m, PF, prima, { totale: 200 })).statusCode).toBe(200);
    expect(campiScritti(m)).toEqual(['campo-tot-p']);
    expect((await doc('proforma', 1)).totale).toBe('200.00');
    await m.app.close();
  });

  it('scrittura parziale: lo dice, il DB non cambia e l’allineamento lo riporta a ClickUp', async () => {
    const m = await proforma();
    await annoScorso(m);
    const prima = await valori(m, PF);
    m.finto.faiFallire = (_op, a) => (a.campoId === 'campo-data' ? new ErroreClickUp(500, 'guasto') : undefined);
    const r = await salva(m, PF, prima, { totale: 200, data: G_PRIMA });
    expect([r.statusCode, r.json().codice]).toEqual([502, 'salvataggio_parziale']);
    expect(r.json()).toMatchObject({ salvati: ['totale'], non_salvati: ['data'] });
    expect((await doc('proforma', 1)).totale).toBe('100.00');
    m.finto.faiFallire = undefined;
    m.passa(1);
    await m.al.giro();
    expect((await doc('proforma', 1)).totale).toBe('200.00');
    await m.app.close();
  });

  it('una lettura di ClickUp iniziata prima della modifica non la riporta indietro', async () => {
    const m = await proforma();
    const prima = await valori(m, PF);
    const vera = m.finto.elencaTaskCrm.bind(m.finto);
    let fatta = false;
    m.finto.elencaTaskCrm = async (lista, o) => {
      const vecchie = await vera(lista, o);
      if (!fatta) {
        fatta = true;
        expect((await salva(m, PF, prima, { totale: 200, stato: 'pagato' })).statusCode).toBe(200);
      }
      return vecchie;
    };
    await m.al.giro();
    expect(fatta).toBe(true);
    expect((await doc('proforma', 1)).totale).toBe('200.00');
    await m.app.close();
  });

  it('senza la migrazione 013: data e totale rifiutati senza scrivere nulla; lo stato si salva', async () => {
    const m = await proforma();
    await annoScorso(m);
    const prima = await valori(m, PF);
    await admin.query('REVOKE UPDATE (totale, data_riserva) ON documenti FROM fatturazione_app');
    try {
      for (const nuovi of [{ totale: 200 }, { data: G_PRIMA }]) {
        const r = await salva(m, PF, prima, nuovi);
        expect([r.statusCode, r.json().codice]).toEqual([409, 'migrazione_013_mancante']);
      }
      nulla(m);
      expect((await salva(m, PF, prima, { stato: 'pagato' })).statusCode).toBe(200);
    } finally {
      await admin.query('GRANT UPDATE (totale, data_riserva) ON documenti TO fatturazione_app');
    }
    await m.app.close();
  });

  it('assistenza 403, altra attività 404, senza CSRF 403, OTP scaduto 401: nulla letto né scritto', async () => {
    const m = await proforma();
    const prima: Valori = { data: oggi(), totale: 100, stato: 'da_pagare', incasso: null };
    expect((await leggi(m, PF, ASS)).statusCode).toBe(403);
    expect((await salva(m, PF, prima, { totale: 1 }, ASS)).statusCode).toBe(403);
    expect((await leggi(m, PF, AMM_ALTRA)).statusCode).toBe(404);
    expect((await salva(m, PF, prima, { totale: 1 }, AMM_ALTRA)).statusCode).toBe(404);
    expect((await salva(m, PF, prima, { totale: 1 }, { cookie: OWNER.cookie } as typeof OWNER)).statusCode).toBe(403);
    nulla(m);
    expect((await salva(m, PF, prima, { totale: 200 }, AMM)).statusCode).toBe(200);
    await m.app.close();

    await svuota();
    const o = await proforma({}, { otp: true });
    const vecchio = {
      cookie: `__Host-dash_sess=${firma({ sub: 'owner', nome: 'owner', email: 'owner@example.org', ruoli: ['owner'], business: null, exp: adesso() + 3600, auth_time: adesso() - 600 }, SEGRETO)}`,
      'x-richiesta': 'portale',
      origin: URL_BASE,
    };
    for (const r of [await leggi(o, PF, vecchio), await salva(o, PF, prima, { totale: 1 }, vecchio)]) expect([r.statusCode, r.json().codice]).toEqual([401, 'otp_richiesto']);
    nulla(o);
    await o.app.close();
  });
});

describe('documenti presi da ClickUp', () => {
  const REF = `storico|${Y}|proforma|1`;
  async function importata(o: T = {}) {
    const m = await monta();
    await contatore('proforma', 1);
    task(m.finto, 'a', { pf: 1, anno: Y, data: oggi(), biz: 'visual', ...o });
    await m.al.giro();
    expect((await doc('proforma', 1)).fonte).toBe('storico');
    return m;
  }
  const azione = (m: M, az: string, payload: object = {}) => m.app.inject({ method: 'POST', url: url(REF, az), headers: OWNER, payload });

  it('Modifica', async () => {
    const m = await importata();
    expect((await salva(m, REF, await valori(m, REF), { totale: 200 })).statusCode).toBe(200);
    expect((await doc('proforma', 1)).totale).toBe('200.00');
    await m.app.close();
  });

  it('Pagata e poi Inviata SDI: numero progressivo dal contatore, stessa task, stato "complete"', async () => {
    const m = await importata();
    await contatore('fattura', 8);
    const p = await azione(m, 'segna-pagata');
    expect(p.statusCode, p.body).toBe(200);
    expect(statiScritti(m)).toEqual(['pagata']);
    const s = await azione(m, 'segna-sdi');
    expect(s.statusCode, s.body).toBe(200);
    expect(await doc('fattura', 9)).toMatchObject({ clickup_task_id: 'a', stato: 'inviato_sdi', totale: '100.00' });
    expect(campiScritti(m)).toEqual(expect.arrayContaining(['campo-incasso', 'campo-nr-f', 'campo-tot-f', 'd-fatt', 'campo-flag-f']));
    // Ripetere non consuma un altro numero.
    await azione(m, 'segna-sdi');
    expect((await contatori()).find((c) => c.tipo === 'fattura')!.ultimo).toBe(9);
    // Inviata: non si modifica più.
    expect((await leggi(m, REF)).statusCode).toBe(409);
    await m.app.close();
  });

  it('Inviata SDI chiusa se la proforma non è inviata né pagata: nessun numero', async () => {
    const m = await importata();
    m.finto.crm.get(DOC)![0]!.stato = { nome: 'bozza', tipo: 'custom' };
    const r = await azione(m, 'segna-sdi');
    expect([r.statusCode, r.json().codice]).toEqual([409, 'stato_non_ammesso']);
    expect((await contatori()).find((c) => c.tipo === 'fattura')).toBeUndefined();
    nulla(m);
    await m.app.close();
  });

  it('Annulla: DB annullata e task "annullata"; se la task porta un altro numero non si tocca', async () => {
    const m = await importata();
    const t = m.finto.crm.get(DOC)![0]!;
    t.campi['campo-nr-p'] = '7';
    const no = await azione(m, 'annulla', { motivo: 'altro' });
    expect([no.statusCode, no.json().codice]).toEqual([409, 'task_non_corrisponde']);
    expect((await doc('proforma', 1)).stato).toBe('creato');
    t.campi['campo-nr-p'] = '1';
    const si = await azione(m, 'annulla', { motivo: 'altro' });
    expect(si.statusCode, si.body).toBe(200);
    expect((await doc('proforma', 1)).stato).toBe('annullato');
    expect(statiScritti(m)).toEqual(['annullata']);
    await m.app.close();
  });
});

// ---------------------------------------------------------------- scanner della casella fattura sui documenti presi da ClickUp

describe('scanner delle fatture: proforme prese da ClickUp (#111.1, #205)', () => {
  const taskDi = (m: M, id = 'a') => m.finto.crm.get(DOC)!.find((t) => t.id === id)!;
  /** Proforma presa da ClickUp, poi il clic "ft-inviata": casella fattura, "complete", d-fattura di oggi, ferma da un'ora. */
  async function cliccata(cambia?: (t: TaskCrm) => void) {
    const m = await monta();
    await contatore('proforma', 1);
    await contatore('fattura', 8);
    task(m.finto, 'a', { pf: 1, anno: Y, data: oggi(), biz: 'visual' });
    await m.al.giro();
    const t = taskDi(m);
    t.stato = { nome: 'complete', tipo: 'closed' };
    t.campi['campo-flag-f'] = 'true';
    t.campi['d-fatt'] = String(mezzanotteRoma(oggi()).getTime());
    cambia?.(t);
    return m;
  }
  function scanner(m: M, minuti = 0) {
    const cfg = cfgTest({ ...ENV, FATTURE_SCANNER_ATTIVO: 'true' });
    const notif = notificheFinte();
    const s = creaScannerFatture({ pool, api: m.finto, cfg, log: { info() {}, warn() {}, error() {} }, notif, contesto: contestoEmissione(cfg, transitoProcesso), ora: () => new Date(Date.now() + minuti * 60_000) });
    return { s, notif };
  }
  const fatture = async () => (await documenti()).filter((d) => d.tipo === 'fattura');
  const ultimo = async () => (await contatori()).find((c) => c.tipo === 'fattura')!.ultimo;

  it('numero progressivo giusto sulla stessa task; il secondo giro non ne assegna un altro', async () => {
    const m = await cliccata();
    expect(await scanner(m).s.giro()).toMatchObject({ stato: 'ok', assegnate: 1, bloccate: 0 });
    expect(await fatture()).toMatchObject([{ numero: 9, stato: 'inviato_sdi', clickup_task_id: 'a', totale: '100.00' }]);
    expect(taskDi(m).campi['campo-nr-f']).toBe('9');
    expect(await scanner(m, 10).s.giro()).toMatchObject({ candidate: 0, assegnate: 0 });
    expect(await ultimo()).toBe(9);
    await m.app.close();
  });

  const mancano: [string, (t: TaskCrm) => void][] = [
    ['casella fattura falsa', (t) => (t.campi['campo-flag-f'] = null)],
    ['stato "pagata"', (t) => (t.stato = { nome: 'pagata', tipo: 'custom' })],
    ['stato "concluso-cash"', (t) => (t.stato = { nome: 'concluso-cash', tipo: 'closed' })],
    ['stato "annullata"', (t) => (t.stato = { nome: 'annullata', tipo: 'custom' })],
    ['senza d-fattura', (t) => (t.campi['d-fatt'] = null)],
    ['nr-fattura già scritto', (t) => (t.campi['campo-nr-f'] = '4')],
    ['nr-fattura illeggibile', (t) => (t.campi['campo-nr-f'] = 'da fare')],
  ];
  it.each(mancano)('%s: nessun numero', async (_, cambia) => {
    const m = await cliccata(cambia);
    expect((await scanner(m).s.giro()).assegnate).toBe(0);
    expect(await fatture()).toEqual([]);
    expect(await ultimo()).toBe(8);
    nulla(m);
    await m.app.close();
  });

  it('campo nr-fattura sparito dalla lista: nessun numero', async () => {
    const m = await cliccata();
    m.finto.campiPerLista.set(DOC, CAMPI.filter((c) => c.id !== 'campo-nr-f'));
    await scanner(m).s.giro();
    expect(await ultimo()).toBe(8);
    nulla(m);
    await m.app.close();
  });

  it('proforma annullata nel DB, fattura già nel DB, seconda copia attiva: nessun numero; la copia archiviata non conta', async () => {
    const annullata = await cliccata();
    await admin.query(`UPDATE documenti SET stato = 'annullato'`);
    expect((await scanner(annullata).s.giro()).assegnate).toBe(0);
    expect(await ultimo()).toBe(8);
    await annullata.app.close();

    await svuota();
    const gia = await cliccata();
    await delServizio('dashboard|altra', 'fattura', 'a');
    const prima = await ultimo();
    expect((await scanner(gia).s.giro()).assegnate).toBe(0);
    expect(await ultimo()).toBe(prima);
    await gia.app.close();

    await svuota();
    const doppia = await cliccata();
    const copia = task(doppia.finto, 'b', { pf: 1, anno: Y, data: oggi() });
    const r = scanner(doppia);
    expect((await r.s.giro()).assegnate).toBe(0);
    expect(r.notif.lista.map((a) => a.codice)).toContain('fattura_scanner_bloccata');
    copia.archiviata = true;
    expect((await scanner(doppia).s.giro()).assegnate).toBe(1);
    await doppia.app.close();
  });

  it('task toccata da meno di 5 minuti: al giro dopo', async () => {
    const m = await cliccata((t) => (t.modificata = new Date()));
    expect(await scanner(m).s.giro()).toMatchObject({ assegnate: 0, rimandate: 1 });
    expect((await scanner(m, 6).s.giro()).assegnate).toBe(1);
    await m.app.close();
  });

  describe('ordine tra più task', () => {
    // Serve qualche giorno passato dentro l'anno: nei primi giorni di gennaio l'orologio del processo va al 5 (il DB resta sullo stesso anno).
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Math.max(Date.now(), Date.parse(`${Y}-01-05T12:00:00Z`)));
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const giorni = (n: number) => oggiRoma(new Date(Date.now() - n * 86_400_000));
    /** Due proforme prese da ClickUp e cliccate: `a` e `b` con i giorni di d-fattura indicati. */
    async function due(a: number, b: number) {
      const m = await monta();
      await contatore('proforma', 2);
      await contatore('fattura', 8);
      task(m.finto, 'a', { pf: 1, anno: Y, data: oggi(), biz: 'visual' });
      task(m.finto, 'b', { pf: 2, anno: Y, data: oggi(), biz: 'visual' });
      await m.al.giro();
      for (const [id, n] of [['a', a], ['b', b]] as const) {
        const t = taskDi(m, id);
        t.stato = { nome: 'complete', tipo: 'closed' };
        t.campi['campo-flag-f'] = 'true';
        t.campi['d-fatt'] = String(mezzanotteRoma(giorni(n)).getTime());
        t.modificata = new Date(Date.now() - 3_600_000);
      }
      return m;
    }
    const numeri = async () => Object.fromEntries((await fatture()).map((f) => [f.clickup_task_id, f.numero]));

    it('si numera dalla d-fattura più vecchia', async () => {
      const m = await due(0, 2);
      expect((await scanner(m).s.giro()).assegnate).toBe(2);
      expect(await numeri()).toEqual({ b: 9, a: 10 });
      await m.app.close();
    });

    it('d-fattura dell’anno scorso: bloccata (il numero sarebbe di quest’anno), senza fermare quelle di quest’anno', async () => {
      const m = await due(0, 0);
      taskDi(m, 'a').campi['d-fatt'] = String(mezzanotteRoma(`${P}-12-30`).getTime());
      const s = scanner(m);
      expect(await s.s.giro()).toMatchObject({ assegnate: 1, bloccate: 1, rimandate: 0 });
      expect(s.notif.lista.map((a) => (a.dettagli as { codice?: string } | undefined)?.codice)).toContain('data_altro_anno');
      expect(await numeri()).toEqual({ b: 9 });
      await m.app.close();
    });

    it('la più vecchia rimandata ferma le successive', async () => {
      const m = await due(2, 0);
      taskDi(m, 'a').modificata = new Date();
      expect(await scanner(m).s.giro()).toMatchObject({ assegnate: 0, rimandate: 2 });
      expect((await scanner(m, 6).s.giro()).assegnate).toBe(2);
      expect(await numeri()).toEqual({ a: 9, b: 10 });
      await m.app.close();
    });

    it('anche una d-incasso futura trattiene le successive, come gli altri errori correggibili', async () => {
      const m = await due(2, 0);
      taskDi(m, 'a').campi['campo-incasso'] = String(mezzanotteRoma(giorni(-3)).getTime());
      const primo = scanner(m);
      expect(await primo.s.giro()).toMatchObject({ assegnate: 0, bloccate: 1, rimandate: 1 });
      expect(primo.notif.lista.map((a) => (a.dettagli as { codice?: string } | undefined)?.codice)).toContain('data_incasso_non_valida');
      expect(await numeri()).toEqual({});
      delete taskDi(m, 'a').campi['campo-incasso'];
      expect((await scanner(m, 6).s.giro()).assegnate).toBe(2);
      expect(await numeri()).toEqual({ a: 9, b: 10 });
      await m.app.close();
    });

    it('la più vecchia bloccata trattiene le date successive per un giorno, poi non ferma più; a pari data si prosegue', async () => {
      const m = await due(2, 0);
      taskDi(m, 'a').campi['campo-tot-f'] = '90';
      expect(await scanner(m).s.giro()).toMatchObject({ assegnate: 0, bloccate: 1, rimandate: 1 });
      taskDi(m, 'a').modificata = new Date(Date.now() - 25 * 3_600_000);
      expect(await scanner(m).s.giro()).toMatchObject({ assegnate: 1, bloccate: 1 });
      expect(await numeri()).toEqual({ b: 9 });
      await m.app.close();

      await svuota();
      const pari = await due(0, 0);
      taskDi(pari, 'a').campi['campo-tot-f'] = '90';
      expect(await scanner(pari).s.giro()).toMatchObject({ assegnate: 1, bloccate: 1 });
      await pari.app.close();
    });
  });

  it('guasto sulla scrittura di nr-fattura: il giro dopo riprende con lo stesso numero', async () => {
    const m = await cliccata();
    m.finto.faiFallire = (_op, a) => (a.campoId === 'campo-nr-f' ? new ErroreClickUp(500, 'guasto') : undefined);
    await scanner(m).s.giro();
    expect(await ultimo()).toBe(9);
    m.finto.faiFallire = undefined;
    expect((await scanner(m, 10).s.giro()).assegnate).toBe(1);
    expect(await ultimo()).toBe(9);
    expect(taskDi(m).campi['campo-nr-f']).toBe('9');
    await m.app.close();
  });

  it('clic dal portale e scanner insieme: un solo numero', async () => {
    for (const stato of ['complete', 'pagata']) {
      await svuota();
      const m = await cliccata((t) => (t.stato = { nome: stato, tipo: 'custom' }));
      await Promise.all([scanner(m).s.giro(), m.app.inject({ method: 'POST', url: url(`storico|${Y}|proforma|1`, 'segna-sdi'), headers: OWNER, payload: {} })]);
      await scanner(m, 10).s.giro();
      expect(await fatture(), stato).toHaveLength(1);
      expect(await ultimo(), stato).toBe(9);
      await m.app.close();
    }
  });
});

// ---------------------------------------------------------------- nota di credito e copia di cortesia delle fatture prese da ClickUp

describe('nota di credito e copia di cortesia sulle fatture prese da ClickUp', () => {
  const CLIENTI = 'lista-clienti';
  const SENZA = `storico|${Y}|fattura|1`;
  const BREVO = { BREVO_API_KEY: 'chiave-brevo-di-prova', EMAIL_MITTENTE: 'fatture@studio-prova.example', EMAIL_BCC_AMMINISTRAZIONE: 'amministrazione@studio-prova.example' };
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('c-az', 'Azienda', 'short_text'), campo('cc-piva', 'P.iva', 'short_text'), campo('cc-cf', 'C.F.', 'short_text'), campo('c-ind', 'Indirizzo', 'short_text'),
  campo('c-sdi', 'sdi', 'short_text'), campo('c-pec', 'pec', 'short_text'), campo('cc-tel', 'telefono', 'phone'),
  campo('cc-email', 'email lavoro', 'email'), campo('cc-business', 'Business', 'drop_down', [{ id: 'o-visual', name: 'visual' }]),
];

const DATI_STUDIO = {
  ragione_sociale: 'Studio Prova',
  partita_iva: '12345678903',
  codice_fiscale: 'RSSMRA80A01H501U',
  indirizzo: 'Via Studio 1, Roma',
  citta: 'Roma',
  telefono: '+39 06 0000 0000',
  email: 'info@studio-prova.example',
  pec: 'studio@pec.studio-prova.example',
  iban: 'IT60X0542811101000000123456',
  testo_fiscale: 'Testo fiscale di prova.',
};
  /** Fattura inviata, presa da ClickUp, senza Chiave documento: vale nr-fattura con l'anno. */
  async function importata() {
    const m = await monta(undefined, { env: { ...BREVO, CLICKUP_LIST_ID_CLIENTI: CLIENTI } });
    await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.dati', $1::jsonb) ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore`, [JSON.stringify(DATI_STUDIO)]);
    m.finto.campiPerLista.set(CLIENTI, CAMPI_CLIENTI());
    m.finto.aggiungiCrm(CLIENTI, { id: 'cli-rossi', nome: 'Mario Rossi', campi: { 'c-az': 'Mario Rossi Srl', 'cc-piva': '09876543217', 'c-ind': 'Via Rossi 7', 'cc-email': 'mario@rossi.example' } });
    await contatore('proforma', 1);
    await contatore('fattura', 1);
    task(m.finto, 'a', { pf: 1, ft: 1, anno: Y, data: oggi(), dataFt: oggi(), totaleFt: 100, stato: 'complete', tipoStato: 'closed', biz: 'visual' });
    const t = m.finto.crm.get(DOC)![0]!;
    t.relazioni = { cli: [{ id: 'cli-rossi', nome: 'Mario Rossi Srl' }] };
    await m.al.giro();
    expect(await doc('fattura', 1)).toMatchObject({ fonte: 'storico', stato: 'inviato_sdi' });
    return { ...m, t };
  }
  type I = Awaited<ReturnType<typeof importata>>;
  const nota = (m: I, headers = OWNER) => m.app.inject({ method: 'POST', url: url(SENZA, 'nota-credito'), headers, payload: { motivo: 'errore_importi' } });
  const copia = (m: I, headers = OWNER) => m.app.inject({ method: 'POST', url: url(SENZA, 'copia-cortesia'), headers, payload: { pdf: Buffer.from('%PDF-1.4 prova').toString('base64') } });
  const note = async () => (await documenti()).filter((d) => d.tipo === 'nota_credito');

  it('nota di credito: numero proprio, totale della fattura, relazione nota-fatt; una sola', async () => {
    const m = await importata();
    const r = await nota(m);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ numero: `1/${Y}`, fattura: `1/${Y}` });
    expect(await note()).toMatchObject([{ numero: 1, totale: '100.00', stato: 'creato', business: VISUAL }]);
    expect(m.finto.collegamenti).toEqual(expect.arrayContaining([expect.objectContaining({ campoId: 'nota-fatt', target: 'a' })]));
    expect((await nota(m)).json().codice).toBe('nota_gia_emessa');
    await m.app.close();
  });

  const rifiuti: [string, string, (m: I) => void | Promise<unknown>][] = [
    ['nota a mano già in ClickUp', 'nota_gia_in_clickup', (m) => void m.finto.aggiungiCrm(DOC, { id: 'n', nome: 'NC', relazioni: { 'nota-fatt': [{ id: 'a', nome: 'x' }] } })],
    ['numero di nota oltre il contatore', 'contatore_indietro', (m) => void m.finto.aggiungiCrm(DOC, { id: 'n', nome: 'NC', campi: { 'nr-nota': '5', 'd-nota': String(mezzanotteRoma(oggi()).getTime()) } })],
    ['totale diverso', 'importo_diverso', (m) => void (m.t.campi['campo-tot-f'] = '90')],
    ['task non completata', 'fattura_non_inviata', (m) => void (m.t.stato = { nome: 'concluso-cash', tipo: 'closed' })],
    ['numero su due task', 'task_doppie', (m) => void task(m.finto, 'b', { ft: 1, anno: Y, dataFt: oggi() })],
    ['task con un altro numero', 'task_non_corrisponde', (m) => void (m.t.campi['campo-nr-f'] = '7')],
  ];
  it.each(rifiuti)('nota rifiutata, %s: nessun numero', async (_, codice, prepara) => {
    const m = await importata();
    await prepara(m);
    const r = await nota(m);
    expect([r.statusCode, r.json().codice]).toEqual([409, codice]);
    expect(await note()).toEqual([]);
    expect((await contatori()).find((c) => c.tipo === 'nota_credito')).toBeUndefined();
    await m.app.close();
  });

  it('OTP: con la sessione vecchia né nota né copia', async () => {
    const m = await importata();
    const vecchio = {
      cookie: `__Host-dash_sess=${firma({ sub: 'owner', nome: 'owner', email: 'owner@example.org', ruoli: ['owner'], business: null, exp: adesso() + 3600, auth_time: adesso() - 3600 }, SEGRETO)}`,
      'x-richiesta': 'portale',
      origin: URL_BASE,
    };
    for (const r of [await nota(m, vecchio), await copia(m, vecchio)]) expect(r.statusCode).toBe(401);
    expect(await note()).toEqual([]);
    expect(m.email.inviate).toHaveLength(0);
    await m.app.close();
  });

  it('copia di cortesia: email al cliente della task e invio-copia segnato', async () => {
    const m = await importata();
    const r = await copia(m);
    expect(r.statusCode, r.body).toBe(200);
    expect(m.email.inviate).toHaveLength(1);
    expect(campiScritti(m)).toEqual(['copia']);
    await m.app.close();
  });

  it('copia rifiutata se la task non è completata o porta un altro numero: nessuna email', async () => {
    const m = await importata();
    m.t.stato = { nome: 'annullata', tipo: 'custom' };
    expect((await copia(m)).json().codice).toBe('fattura_non_inviata');
    m.t.stato = { nome: 'complete', tipo: 'closed' };
    m.t.campi['campo-nr-f'] = '7';
    expect((await copia(m)).json().codice).toBe('task_non_corrisponde');
    expect(m.email.inviate).toHaveLength(0);
    await m.app.close();
  });
});

// ---------------------------------------------------------------- annullo: pf-creata sul progetto

describe('annullo di una proforma presa da ClickUp: pf-creata', () => {
  const REF = `storico|${Y}|proforma|1`;
  const PROGETTI = 'lista-progetti';
  async function importata(conRelazione: boolean) {
    const m = await monta();
    await contatore('proforma', 1);
    m.finto.campiPerLista.set(PROGETTI, [{ id: 'pfc', name: 'pf-creata', type: 'checkbox', options: [] }]);
    m.finto.aggiungiCrm(PROGETTI, { id: 'prog1', nome: 'Progetto', campi: { pfc: 'true' } });
    task(m.finto, 'a', { pf: 1, anno: Y, data: oggi(), biz: 'visual' });
    if (conRelazione) m.finto.crm.get(DOC)![0]!.relazioni = { prj: [{ id: 'prog1', nome: 'Progetto' }] };
    await m.al.giro();
    return m;
  }
  const annulla = (m: M) => m.app.inject({ method: 'POST', url: url(REF, 'annulla'), headers: OWNER, payload: { motivo: 'altro' } });
  const scrittaPf = (m: M) => m.finto.campiImpostati.filter((c) => c.campoId === 'pfc');

  it('con la relazione progetto-rif si toglie pf-creata', async () => {
    const m = await importata(true);
    const r = await annulla(m);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().messaggio).toBeUndefined();
    expect(scrittaPf(m)).toEqual([{ taskId: 'prog1', campoId: 'pfc', valore: false }]);
    await m.app.close();
  });

  it('senza relazione l’annullo riesce e il messaggio dice di togliere pf-creata a mano', async () => {
    const m = await importata(false);
    const r = await annulla(m);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ clickup: 'ok' });
    expect(r.json().messaggio).toContain('togli pf-creata a mano');
    expect((await doc('proforma', 1)).stato).toBe('annullato');
    expect(scrittaPf(m)).toEqual([]);
    await m.app.close();
  });

  it('se il progetto ha un’altra proforma attiva, pf-creata resta', async () => {
    const m = await importata(true);
    m.finto.aggiungiCrm(DOC, { id: 'b', nome: 'altra', relazioni: { prj: [{ id: 'prog1', nome: 'Progetto' }] } });
    expect((await annulla(m)).statusCode).toBe(200);
    expect(scrittaPf(m)).toEqual([]);
    await m.app.close();
  });
});

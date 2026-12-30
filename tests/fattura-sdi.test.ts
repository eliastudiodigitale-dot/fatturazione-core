// Flusso fattura (#111.1, #111.2, #113, #117): "Segna pagata" e "Segna inviata SDI" dal portale e scanner delle task con la casella fattura vera. Postgres reale,
// ClickUp finto, dati FINTI. Proforma e fattura sono la stessa task (#31, #83): un solo numero per proforma (anche con clic ripetuti), ripresa con lo stesso numero
// dopo un guasto di ClickUp, nessun numero se importo, campi, contatore o ordine delle date non vanno (#4), niente dati dei clienti nel DB, nei log e negli avvisi.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { mezzanotteRoma } from '../src/api-crm.js';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { contestoEmissione } from '../src/emissione.js';
import { CATALOGO } from '../src/avvisi-catalogo.js';
import { catalogoVariabili } from '../src/config-store.js';
import { cambiaStato, perRef, refConversione, type Documento } from '../src/documenti.js';
import { INTERVALLO_FATTURE_SEC, MAX_ASSEGNATE_PER_GIRO, creaScannerFatture } from '../src/fatture-scanner.js';
import { oggiRoma } from '../src/pagamenti.js';
import { refProforma } from '../src/proforma-approvazione.js';
import { transitoProcesso } from '../src/transito.js';
import { ClickUpFinto, admin, cfgTest, costruisci, logCatturato, logMuto, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';
import { FONTI_INTERNE, conLockClickUp, giroWorker } from '../src/worker.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const VISUAL = '90158195857';
const DOC = 'lista-doc';
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: DOC,
  CLICKUP_LIST_ID_PROFORMA: DOC,
};
const adesso = () => Math.floor(Date.now() / 1000);
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string, authTime?: number | null) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: adesso() + 3600, ...(authTime === null ? {} : { auth_time: authTime ?? adesso() - 30 }) }, SEGRETO)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
});
const OWNER = cookie(['owner'], null, 'owner');
const OWNER_VECCHIO = cookie(['owner'], null, 'owner', adesso() - 3600);
// Tra 5 e 15 minuti: con la vecchia regola del login (15 minuti) sarebbe passato, con l'OTP a 5 minuti (#112, #118) no.
const OWNER_OTP_SCADUTO = cookie(['owner'], null, 'owner', adesso() - 10 * 60);
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
const AMM_ALTRA = cookie(['amministrazione'], ['901510121735'], 'amm2');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');

const campo = (id: string, name: string, type: string): CampoLista => ({ id, name, type, options: [] });
// tipo-doc (#132): menu con le voci dei tre documenti, come in ClickUp.
const campoTipoDoc = (): CampoLista => ({ id: 'campo-tipo-doc', name: 'tipo-doc', type: 'drop_down', options: [{ id: 'v-pf', name: 'proforma' }, { id: 'v-ft', name: 'fattura' }, { id: 'v-nc', name: 'nota-credito' }] });
const CAMPI_DOC = (o: { senzaDataFattura?: boolean; doppioNumero?: boolean } = {}): CampoLista[] => [
  campo('campo-chiave', 'Chiave documento', 'short_text'),
  campo('campo-anno', 'Anno', 'number'),
  campo('campo-data', 'd-documento', 'date'),
  campo('campo-nr-f', 'nr-fattura', 'number'),
  campo('campo-flag-f', 'fattura', 'checkbox'),
  campo('campo-tot-f', 't-fattura', 'currency'),
  campo('campo-tot-p', 't-proforma', 'currency'),
  campo('campo-pagata', 'pagata', 'checkbox'),
  campo('campo-incasso', 'd-incasso', 'date'),
  campoTipoDoc(),
  ...(o.senzaDataFattura ? [] : [campo('d-fatt', 'd-fattura', 'date')]),
  ...(o.doppioNumero ? [campo('campo-nr-f2', 'nr-fattura', 'number')] : []),
];

// Dati del cliente e del lavoro: non devono finire in DB, log, avvisi, registro.
const SENSIBILI = ['Render Villa Bianchi', 'Mario Rossi', 'mario@rossi.example', '09876543217', 'Via Rossi 7'];
const TOTALE = 970;
const oggi = () => oggiRoma();
const giornoMs = (g: string) => mezzanotteRoma(g).getTime();
const giornoFa = (n: number) => oggiRoma(new Date(Date.now() - n * 86_400_000));

interface Preparato {
  finto: ClickUpFinto;
  proforma: Documento;
  taskId: string;
  ref: string;
}
/** Una proforma approvata (stato 'creato') con la sua task in "pf inviata". `campi` si aggiunge ai campi della task. */
async function prepara(o: { finto?: ClickUpFinto; id?: string; stato?: string; campi?: { id: string; value: string | number | boolean }[]; totale?: number; senzaTask?: boolean; business?: string; senzaCampi?: boolean; campiDoc?: CampoLista[] } = {}): Promise<Preparato> {
  const finto = o.finto ?? new ClickUpFinto();
  if (!o.senzaCampi) finto.campiPerLista.set(DOC, o.campiDoc ?? CAMPI_DOC());
  const id = o.id ?? 'p1';
  const ref = refProforma(id);
  const proforma = await riservaTest(pool, { ref, tipo: 'proforma', fonte: 'dashboard', business: o.business ?? VISUAL, payload: { righe: [{ descrizione: 'x', importo: o.totale ?? TOTALE }] } });
  const taskId = await finto.creaTask(DOC, {
    nome: `F-${id}`,
    descrizione: '',
    stato: o.stato ?? 'pf inviata',
    campi: [{ id: 'campo-chiave', value: `proforma|${proforma.anno}|${proforma.numero}` }, ...(o.campi ?? [])],
  });
  if (!o.senzaTask) await cambiaStato(pool, ref, 'creato', { clickupTaskId: taskId });
  const aggiornata = (await perRef(pool, ref))!;
  return { finto, proforma: aggiornata, taskId, ref };
}

async function monta(o: { finto: ClickUpFinto; env?: Record<string, string | undefined>; sbloccato?: boolean; pool?: pg.Pool; logger?: unknown }) {
  const cfg = cfgTest({ ...ENV, ...o.env });
  const r = await costruisci({ pool: o.pool ?? pool, cfg, clickup: o.finto, sbloccato: o.sbloccato, logger: o.logger });
  return { ...r, finto: o.finto };
}
type Montato = Awaited<ReturnType<typeof monta>>;
const url = (ref: string, az: 'segna-pagata' | 'segna-sdi') => `/dashboard/api/documenti/${encodeURIComponent(ref)}/${az}`;
const sdi = (m: Montato, ref: string, payload: object = {}, headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: url(ref, 'segna-sdi'), headers, payload });
const pagata = (m: Montato, ref: string, payload: object = {}, headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: url(ref, 'segna-pagata'), headers, payload });
const fatture = async () => (await admin.query(`SELECT numero, anno, stato, clickup_task_id, totale::text AS totale, data_pagamento::text AS data_pagamento, metodo_pagamento, ref FROM documenti WHERE tipo = 'fattura' ORDER BY numero`)).rows;
const contatoreFattura = async () => (await admin.query(`SELECT ultimo FROM contatori WHERE tipo = 'fattura'`)).rows[0]?.ultimo;
const scritture = (finto: ClickUpFinto, taskId: string) => finto.campiImpostati.filter((x) => x.taskId === taskId);
/** Una task già in "proforme e fatture" (fattura storica o fatta a mano): solo chiave, numeri e date, nessun dato di cliente. */
const giaInClickUp = (finto: ClickUpFinto, id: string, campi: Record<string, string>) => finto.aggiungiCrm(DOC, { id, nome: 'Task storica', campi });
const statoFinale = (finto: ClickUpFinto, taskId: string) => finto.modifiche.get(taskId)?.stato?.nome;
const campoFinale = (finto: ClickUpFinto, taskId: string, id: string) => finto.task.get(taskId)?.t?.campi.find((c) => c.id === id)?.value;

/** Pool separato con un guasto simulato su certe query (per "migrazione 007 mancante"). */
function poolConGuasto(quando: (testo: string) => Error | undefined): pg.Pool {
  const p2 = poolApp();
  return new Proxy(p2, {
    get(t, k) {
      if (k === 'connect') {
        return async () => {
          const c = await t.connect();
          const q = c.query.bind(c) as (...a: unknown[]) => unknown;
          (c as unknown as { query: unknown }).query = (...a: unknown[]) => {
            const e = typeof a[0] === 'string' ? quando(a[0]) : undefined;
            return e ? Promise.reject(e) : q(...a);
          };
          return c;
        };
      }
      const v = Reflect.get(t, k, t) as unknown;
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

async function tuttoIlDb(): Promise<string> {
  let s = '';
  for (const t of ['documenti', 'storico', 'eventi_ricevuti', 'audit_log', 'avvisi', 'impostazioni', 'contatori', 'pagamenti']) s += JSON.stringify((await admin.query(`SELECT * FROM ${t}`)).rows);
  return s;
}

describe('campi della numerazione (#192)', () => {
  it.each(['campo-anno', 'campo-chiave'])('%s sparito dalla lista: 422, nessun numero', async (id) => {
    const { finto, ref } = await prepara({ campiDoc: CAMPI_DOC().filter((c) => c.id !== id) });
    const m = await monta({ finto });
    const r = await sdi(m, ref);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('campi_fattura_mancanti');
    expect(await fatture()).toEqual([]);
    expect(await contatoreFattura()).toBeUndefined();
    await m.app.close();
  });
});

describe('permessi e guardie', () => {
  it('senza sessione 401, assistenza 403, senza CSRF 403, attività diversa 404: ClickUp mai toccato e nessun numero', async () => {
    const { finto, ref } = await prepara();
    const base = finto.chiamate;
    const m = await monta({ finto });
    for (const az of ['segna-pagata', 'segna-sdi'] as const) {
      expect((await m.app.inject({ method: 'POST', url: url(ref, az), headers: { 'x-richiesta': 'portale' }, payload: {} })).statusCode).toBe(401);
      expect((await m.app.inject({ method: 'POST', url: url(ref, az), headers: { cookie: OWNER.cookie }, payload: {} })).statusCode).toBe(403);
      expect((await m.app.inject({ method: 'POST', url: url(ref, az), headers: ASS, payload: {} })).statusCode).toBe(403);
      expect((await m.app.inject({ method: 'POST', url: url(ref, az), headers: AMM_ALTRA, payload: {} })).statusCode).toBe(404);
    }
    expect(finto.chiamate).toBe(base);
    expect(await fatture()).toEqual([]);
    expect(await contatoreFattura()).toBeUndefined();
    await m.app.close();
  });

  it('login vecchio: 401 rifai_login; servizio bloccato 503 su SDI; ClickUp non configurato 409; data non valida 400; ref sconosciuto 404', async () => {
    const { finto, ref } = await prepara();
    const base = finto.chiamate;
    const m = await monta({ finto });
    for (const az of ['segna-pagata', 'segna-sdi'] as const) {
      const r = await m.app.inject({ method: 'POST', url: url(ref, az), headers: OWNER_VECCHIO, payload: {} });
      expect(r.statusCode).toBe(401);
      expect(r.json().codice ?? r.json().errore).toBeTruthy();
    }
    // OTP di 10 minuti fa: scaduto (finestra di 5 minuti, #112), con la risposta che apre la riautenticazione.
    for (const az of ['segna-pagata', 'segna-sdi'] as const) {
      const r = await m.app.inject({ method: 'POST', url: url(ref, az), headers: OWNER_OTP_SCADUTO, payload: {} });
      expect(r.statusCode, az).toBe(401);
      expect(r.json().codice, az).toBe('otp_richiesto');
      expect(r.json().rifai_login, az).toBe(true);
    }
    expect((await sdi(m, ref, { data: '15/12/2026' })).statusCode).toBe(400);
    expect((await sdi(m, 'dashboard|nessuno|proforma')).statusCode).toBe(404);
    expect(finto.chiamate).toBe(base);
    await m.app.close();

    const bloccato = await monta({ finto, sbloccato: false });
    const b = await sdi(bloccato, ref);
    expect(b.statusCode).toBe(503);
    expect(b.json().codice).toBe('servizio_bloccato');
    expect(await fatture()).toEqual([]);
    await bloccato.app.close();

    const senza = await costruisci({ pool, cfg: cfgTest(ENV) }); // senza ClickUp
    const s = await senza.app.inject({ method: 'POST', url: url(ref, 'segna-sdi'), headers: OWNER, payload: {} });
    expect(s.statusCode).toBe(409);
    expect(s.json().codice).toBe('flusso_non_attivo');
    const sp = await senza.app.inject({ method: 'POST', url: url(ref, 'segna-pagata'), headers: OWNER, payload: {} });
    expect(sp.statusCode).toBe(409);
    await senza.app.close();
  });

  it('una fattura o una proforma non approvata non si tratta come proforma', async () => {
    const { finto, ref } = await prepara({ senzaTask: true }); // ancora 'riservato'
    const m = await monta({ finto });
    expect((await sdi(m, ref)).statusCode).toBe(409);
    const f = await riservaTest(pool, { ref: 'dashboard|f-x|fattura', tipo: 'fattura', fonte: 'dashboard', business: VISUAL, payload: { righe: [{ descrizione: 'x', importo: 5 }] } });
    expect((await sdi(m, f.ref)).statusCode).toBe(400);
    await m.app.close();
  });
});

describe('Segna pagata', () => {
  it('lista senza "pagata" né "pagato": ClickUp rifiuta lo stato e resta l’errore di sempre, senza numeri', async () => {
    const { finto, ref, taskId } = await prepara();
    finto.statiPerLista.set(DOC, [{ nome: 'pf inviata', tipo: 'custom' }, { nome: 'complete', tipo: 'closed' }] as never);
    finto.faiFallire = (op) => (op === 'aggiorna' ? new ErroreClickUp(400, 'stato inesistente') : undefined);
    const m = await monta({ finto });
    const r = await pagata(m, ref);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('clickup_ha_rifiutato');
    expect((await finto.leggiTask(taskId)).stato.nome).toBe('pf inviata');
    expect(await contatoreFattura()).toBeUndefined();
    await m.app.close();
  });

  it.each(['pagata', 'pagato'])('lista con lo stato "%s": si scrive quel nome e il secondo clic non riscrive', async (nome) => {
    const { finto, ref, taskId } = await prepara();
    finto.statiPerLista.set(DOC, [{ nome: 'pf inviata', tipo: 'custom' }, { nome, tipo: 'done' }, { nome: 'complete', tipo: 'closed' }] as never);
    const m = await monta({ finto });
    expect((await pagata(m, ref)).statusCode).toBe(200);
    expect(statoFinale(finto, taskId)).toBe(nome);
    const agg = finto.aggiornamenti.length;
    expect((await pagata(m, ref)).json().gia_completa).toBe(true);
    expect(finto.aggiornamenti.length).toBe(agg);
    await m.app.close();
  });

  it('"pf inviata" diventa "pagata" con data di incasso (default oggi) e casella pagata; secondo clic: nessuna scrittura; nessun numero', async () => {
    const { finto, ref, taskId } = await prepara();
    const m = await monta({ finto });
    const r = await pagata(m, ref);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ data: oggi(), gia_completa: false });
    expect(statoFinale(finto, taskId)).toBe('pagata');
    expect(scritture(finto, taskId).map((x) => x.campoId).sort()).toEqual(['campo-incasso', 'campo-pagata']);
    expect(campoFinale(finto, taskId, 'campo-incasso')).toBe(giornoMs(oggi()));
    const prima = finto.campiImpostati.length;
    const agg = finto.aggiornamenti.length;
    const r2 = await pagata(m, ref);
    expect(r2.statusCode).toBe(200);
    expect(r2.json().gia_completa).toBe(true);
    expect(finto.campiImpostati.length).toBe(prima);
    expect(finto.aggiornamenti.length).toBe(agg);
    expect(await fatture()).toEqual([]);
    expect(await contatoreFattura()).toBeUndefined();
    const audit = (await admin.query(`SELECT azione FROM audit_log WHERE azione = 'proforma.pagata'`)).rows;
    expect(audit).toHaveLength(1);
    await m.app.close();
  });

  it('data scelta: ammessa nel passato, rifiutata se futura o di un altro anno; stato diverso da "pf inviata" 409; amministrazione ammessa', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    expect((await pagata(m, ref, { data: '2099-01-01' })).statusCode).toBe(400);
    expect((await pagata(m, ref, { data: '2020-01-02' })).statusCode).toBe(400);
    const ieri = giornoFa(1);
    const r = await pagata(m, ref, { data: ieri }, AMM);
    if (ieri.slice(0, 4) === oggi().slice(0, 4)) expect(r.json().data).toBe(ieri);
    await m.app.close();

    const altra = await prepara({ id: 'p2', stato: 'in lavorazione' });
    const m2 = await monta({ finto: altra.finto });
    const e = await pagata(m2, altra.ref);
    expect(e.statusCode).toBe(409);
    expect(e.json().codice).toBe('stato_non_ammesso');
    expect(altra.finto.campiImpostati).toEqual([]);
    await m2.app.close();
  });

  it('campo d-incasso mancante: 422 senza scrivere; ClickUp giù: 502; una proforma già fatturata: 409', async () => {
    const { finto, ref, taskId } = await prepara({ campiDoc: CAMPI_DOC().filter((c) => c.id !== 'campo-incasso') });
    // L'id configurato vale più del nome: con la variabile vuota il campo si cerca per nome (e non c'è).
    const m = await monta({ finto, env: { CLICKUP_CAMPO_DATA_INCASSO_ID: '' } });
    const r = await pagata(m, ref);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('campi_fattura_mancanti');
    expect(finto.campiImpostati).toEqual([]);
    await m.app.close();

    const b = await prepara({ id: 'p2' });
    const m2 = await monta({ finto: b.finto });
    b.finto.giu = true;
    const g = await pagata(m2, b.ref);
    expect(g.statusCode).toBe(502);
    b.finto.giu = false;
    expect((await pagata(m2, b.ref)).statusCode).toBe(200);
    expect((await sdi(m2, b.ref)).statusCode).toBe(200);
    const dopo = await pagata(m2, b.ref);
    expect(dopo.statusCode).toBe(409);
    expect(dopo.json().codice).toBe('gia_fatturata');
    expect(taskId).toBeTruthy();
    await m2.app.close();
  });
});

describe('Segna inviata SDI', () => {
  it('assegna il numero dal contatore, scrive in ClickUp nell\'ordine giusto (numero per ultimo) e porta la fattura a inviato_sdi sulla stessa task', async () => {
    const { finto, ref, taskId, proforma } = await prepara();
    const m = await monta({ finto });
    const r = await sdi(m, ref);
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ numero: '1/' + proforma.anno, ripresa: false, gia_completa: false, pagata: false, task_id: taskId, data: oggi() });
    const f = await fatture();
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ numero: 1, stato: 'inviato_sdi', clickup_task_id: taskId, totale: '970.00', ref: refConversione(proforma.id) });
    expect(await contatoreFattura()).toBe(1);
    // ClickUp: t-fattura, d-fattura, casella, tipo-doc = fattura (#132), chiave con proforma e fattura, nr-fattura per ultimo; stato completato.
    expect(scritture(finto, taskId).map((x) => x.campoId)).toEqual(['campo-tot-f', 'd-fatt', 'campo-flag-f', 'campo-tipo-doc', 'campo-chiave', 'campo-nr-f']);
    expect(campoFinale(finto, taskId, 'campo-tipo-doc')).toBe('v-ft');
    expect(campoFinale(finto, taskId, 'campo-tot-f')).toBe(970);
    expect(campoFinale(finto, taskId, 'campo-flag-f')).toBe(true);
    expect(campoFinale(finto, taskId, 'campo-nr-f')).toBe(1);
    expect(campoFinale(finto, taskId, 'campo-chiave')).toBe(`proforma|${proforma.anno}|${proforma.numero} fattura|${proforma.anno}|1`);
    expect(statoFinale(finto, taskId)).toBe('completato');
    expect(finto.task.size).toBe(1); // nessuna task nuova (#31, #83)
    // La proforma risulta collegata alla fattura.
    const lista = await m.app.inject({ method: 'GET', url: '/dashboard/api/documenti?tipo=proforma', headers: OWNER });
    expect(lista.statusCode).toBe(200);
    expect(JSON.stringify(lista.json())).toContain(`"fattura_collegata"`);
    expect((await admin.query(`SELECT azione FROM audit_log WHERE azione = 'fattura.numero_assegnato'`)).rows).toHaveLength(1);
    await m.app.close();
  });

  it('senza il campo tipo-doc (o la voce fattura) la fattura si emette lo stesso, con un avviso e senza scrivere tipo-doc (#132)', async () => {
    for (const campiDoc of [CAMPI_DOC().filter((c) => c.name !== 'tipo-doc'), CAMPI_DOC().map((c) => (c.name === 'tipo-doc' ? { ...c, options: [{ id: 'v-pf', name: 'proforma' }] } : c))]) {
      await svuota();
      const { finto, ref, taskId } = await prepara({ campiDoc });
      const m = await monta({ finto });
      const r = await sdi(m, ref);
      expect(r.statusCode, r.body).toBe(200);
      expect(scritture(finto, taskId).map((x) => x.campoId)).toEqual(['campo-tot-f', 'd-fatt', 'campo-flag-f', 'campo-chiave', 'campo-nr-f']);
      expect(m.notif.lista.map((x) => x.codice)).toContain('documento_tipo_doc_non_scritto');
      expect((await fatture())[0]).toMatchObject({ numero: 1, stato: 'inviato_sdi' });
      await m.app.close();
    }
  });

  it('clic ripetuto: stesso numero, nessuna scrittura; dieci clic insieme: una sola fattura', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    const tutte = await Promise.all(Array.from({ length: 10 }, () => sdi(m, ref)));
    expect(tutte.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    expect(new Set(tutte.map((r) => r.json().numero)).size).toBe(1);
    expect(await fatture()).toHaveLength(1);
    expect(await contatoreFattura()).toBe(1);
    const scritte = finto.campiImpostati.length;
    const agg = finto.aggiornamenti.length;
    const ancora = await sdi(m, ref);
    expect(ancora.json()).toMatchObject({ ripresa: true, gia_completa: true });
    expect(finto.campiImpostati.length).toBe(scritte);
    expect(finto.aggiornamenti.length).toBe(agg);
    await m.app.close();
  });

  it('due proforme: numeri 1 e 2 in ordine, una per proforma', async () => {
    const a = await prepara({ id: 'a' });
    const b = await prepara({ finto: a.finto, id: 'b' });
    const m = await monta({ finto: a.finto });
    expect((await sdi(m, a.ref)).json().numero).toMatch(/^1\//);
    expect((await sdi(m, b.ref)).json().numero).toMatch(/^2\//);
    expect((await fatture()).map((f) => f.numero)).toEqual([1, 2]);
    await m.app.close();
  });

  it('ClickUp giù dopo la riserva: 502 con il numero riservato; il clic dopo riprende con lo stesso numero senza consumarne altri', async () => {
    const { finto, ref, taskId } = await prepara();
    const m = await monta({ finto });
    finto.faiFallire = (op, a) => (op === 'campo' && a.campoId === 'campo-flag-f' ? new ErroreClickUp(0, 'giù') : undefined);
    const r = await sdi(m, ref);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'clickup_non_disponibile', numero_riservato: true });
    const f1 = await fatture();
    expect(f1).toHaveLength(1);
    expect(f1[0]!.stato).toBe('riservato');
    expect(campoFinale(finto, taskId, 'campo-nr-f')).toBeUndefined(); // il numero in ClickUp arriva per ultimo
    finto.faiFallire = undefined;
    const r2 = await sdi(m, ref);
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ numero: `1/${f1[0]!.anno}`, ripresa: true });
    expect(await contatoreFattura()).toBe(1);
    expect((await fatture())[0]!.stato).toBe('inviato_sdi');
    expect(campoFinale(finto, taskId, 'campo-nr-f')).toBe(1);
    expect(statoFinale(finto, taskId)).toBe('completato');
    await m.app.close();
  });

  it('ClickUp rifiuta un valore (stato inesistente): 422 con il numero riservato, riprende dopo', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    let rifiuta = true;
    finto.faiFallire = (op) => (op === 'aggiorna' && rifiuta ? new ErroreClickUp(400, 'stato') : undefined);
    const r = await sdi(m, ref);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('clickup_ha_rifiutato');
    rifiuta = false;
    expect((await sdi(m, ref)).statusCode).toBe(200);
    expect(await fatture()).toHaveLength(1);
    await m.app.close();
  });

  it('importo diverso (t-proforma o t-fattura): 409 e nessun numero consumato', async () => {
    for (const campoId of ['campo-tot-p', 'campo-tot-f']) {
      await svuota();
      const { finto, ref } = await prepara({ campi: [{ id: campoId, value: 969.99 }] });
      const m = await monta({ finto });
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(409);
      expect(r.json().codice).toBe('importo_diverso');
      expect(await fatture()).toEqual([]);
      expect(await contatoreFattura()).toBeUndefined();
      expect(finto.campiImpostati).toEqual([]);
      await m.app.close();
    }
  });

  it('importo uguale in ClickUp (stesso valore): si procede e t-fattura non si riscrive', async () => {
    const { finto, ref, taskId } = await prepara({ campi: [{ id: 'campo-tot-p', value: TOTALE }, { id: 'campo-tot-f', value: TOTALE }] });
    const m = await monta({ finto });
    expect((await sdi(m, ref)).statusCode).toBe(200);
    expect(scritture(finto, taskId).map((x) => x.campoId)).not.toContain('campo-tot-f');
    await m.app.close();
  });

  it('nr-fattura già scritto a mano nella task: 409 e nessun numero; numero diverso dopo l\'assegnazione: 409', async () => {
    const { finto, ref, taskId } = await prepara({ campi: [{ id: 'campo-nr-f', value: 7 }] });
    const m = await monta({ finto });
    const r = await sdi(m, ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('numero_gia_nella_task');
    expect(await fatture()).toEqual([]);
    expect(await contatoreFattura()).toBeUndefined();
    await m.app.close();

    const b = await prepara({ id: 'p2' });
    const m2 = await monta({ finto: b.finto });
    expect((await sdi(m2, b.ref)).statusCode).toBe(200);
    b.finto.modifiche.set(b.taskId, { ...b.finto.modifiche.get(b.taskId) });
    await b.finto.impostaCampo(b.taskId, 'campo-nr-f', 99);
    const d = await sdi(m2, b.ref);
    expect(d.statusCode).toBe(409);
    expect(d.json().codice).toBe('numero_diverso_nella_task');
    expect(taskId).toBeTruthy();
    await m2.app.close();
  });

  it('nr-fattura 0 nella task vale come vuoto: il numero si assegna e si scrive', async () => {
    const { finto, ref, taskId } = await prepara({ campi: [{ id: 'campo-nr-f', value: 0 }] });
    const m = await monta({ finto });
    expect((await sdi(m, ref)).statusCode).toBe(200);
    expect(campoFinale(finto, taskId, 'campo-nr-f')).toBe(1);
    await m.app.close();
  });

  it('campi mancanti, doppi o di tipo diverso: 422 senza numero', async () => {
    for (const o of [{ senzaDataFattura: true }, { doppioNumero: true }]) {
      await svuota();
      const { finto, ref } = await prepara({ campiDoc: CAMPI_DOC(o) });
      // Senza gli id configurati il campo si cerca per nome: nr-fattura doppio è ambiguo.
      const m = await monta({ finto, env: { CLICKUP_CAMPO_NUMERO_FATTURA_ID: '' } });
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(422);
      expect(r.json().codice).toBe('campi_fattura_mancanti');
      expect(await fatture()).toEqual([]);
      expect(await contatoreFattura()).toBeUndefined();
      expect(finto.campiImpostati).toEqual([]);
      await m.app.close();
    }
  });

  it('task con un\'altra chiave o in un\'altra lista: 409 senza numero; task sparita: 409', async () => {
    const a = await prepara();
    a.finto.task.get(a.taskId)!.lista = 'altra-lista';
    const m = await monta({ finto: a.finto });
    expect((await sdi(m, a.ref)).statusCode).toBe(409);
    await m.app.close();
    await svuota();

    const b = await prepara();
    await b.finto.impostaCampo(b.taskId, 'campo-chiave', 'proforma|2026|999');
    const m2 = await monta({ finto: b.finto });
    const r = await sdi(m2, b.ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('task_non_corrisponde');
    await m2.app.close();
    await svuota();

    const c = await prepara();
    c.finto.task.delete(c.taskId);
    const m3 = await monta({ finto: c.finto });
    expect((await sdi(m3, c.ref)).json().codice).toBe('task_non_trovata');
    expect(await fatture()).toEqual([]);
    await m3.app.close();
  });

  describe('contatore contro ClickUp (#117)', () => {
    it('un numero di fattura più alto del contatore in ClickUp: 409, avviso critico "contatore", nessun numero', async () => {
      const { finto, ref } = await prepara();
      const anno = Number(oggi().slice(0, 4));
      giaInClickUp(finto, 'cu9', { 'campo-chiave': `fattura|${anno}|9` });
      const m = await monta({ finto });
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(409);
      expect(r.json().codice).toBe('contatore_indietro');
      expect(await fatture()).toEqual([]);
      expect(await contatoreFattura()).toBeUndefined();
      expect(finto.campiImpostati).toEqual([]);
      expect(m.notif.lista.some((n) => n.codice === 'contatore' && JSON.stringify(n.dettagli).includes(`= 0 < massimo trovato 9`))).toBe(true);
      await m.app.close();
    });

    it('numeri di ClickUp uguali o più bassi (o di un altro anno): si procede', async () => {
      const { finto, ref } = await prepara();
      const anno = Number(oggi().slice(0, 4));
      giaInClickUp(finto, 'cu40', { 'campo-chiave': `fattura|${anno - 1}|40` });
      giaInClickUp(finto, 'cu77', { 'campo-chiave': `proforma|${anno}|77` });
      const m = await monta({ finto });
      expect((await sdi(m, ref)).statusCode).toBe(200);
      await m.app.close();
    });

    it('una task con la chiave della proforma e nr-fattura più alto del contatore (la fattura nasce sulla stessa task): 409, anche senza d-fattura (Anno o d-documento)', async () => {
      const anno = oggi().slice(0, 4);
      const casi: Record<string, string>[] = [
        { 'campo-chiave': `proforma|${anno}|3`, 'campo-nr-f': '9', 'd-fatt': String(giornoMs(oggi())) }, // anno da d-fattura
        { 'campo-chiave': `proforma|${anno}|3`, 'campo-nr-f': '9', 'campo-anno': anno }, // anno dal campo Anno
        { 'campo-chiave': `proforma|${anno}|3`, 'campo-nr-f': '9', 'campo-data': String(giornoMs(oggi())) }, // anno da d-documento
      ];
      for (const campi of casi) {
        await svuota();
        const { finto, ref } = await prepara();
        giaInClickUp(finto, 'storica', campi);
        const m = await monta({ finto });
        const r = await sdi(m, ref);
        expect(r.statusCode, JSON.stringify(campi)).toBe(409);
        expect(r.json().codice).toBe('contatore_indietro');
        expect(await fatture()).toEqual([]);
        expect(await contatoreFattura()).toBeUndefined();
        expect(m.notif.lista.some((n) => n.codice === 'contatore' && JSON.stringify(n.dettagli).includes('massimo trovato 9'))).toBe(true);
        await m.app.close();
      }
    });

    it('nr-fattura alto di un altro anno (d-fattura dell\'anno scorso), o senza nessuna data né anno: non si può contare e si procede', async () => {
      const anno = Number(oggi().slice(0, 4));
      const { finto, ref } = await prepara();
      giaInClickUp(finto, 'vecchia', { 'campo-chiave': `proforma|${anno - 1}|3`, 'campo-nr-f': '50', 'd-fatt': String(giornoMs(`${anno - 1}-06-10`)) });
      giaInClickUp(finto, 'senza-anno', { 'campo-nr-f': '60' });
      const m = await monta({ finto });
      expect((await sdi(m, ref)).statusCode).toBe(200);
      await m.app.close();
    });

    it('se ClickUp non risponde mentre si legge la lista: 502 e nessun numero consumato', async () => {
      const { finto, ref } = await prepara();
      const m = await monta({ finto });
      const originale = finto.elencaTaskCrm.bind(finto);
      finto.elencaTaskCrm = async () => {
        throw new ErroreClickUp(503, 'giù');
      };
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(502);
      expect(r.json().codice).toBe('clickup_non_disponibile');
      expect(await fatture()).toEqual([]);
      expect(await contatoreFattura()).toBeUndefined();
      finto.elencaTaskCrm = originale;
      expect((await sdi(m, ref)).statusCode).toBe(200);
      await m.app.close();
    });
  });

  describe('data della fattura (#113)', () => {
    it('di default oggi; una data nel passato dello stesso anno vale; futura o di altro anno no', async () => {
      const ieri = giornoFa(1);
      const stessoAnno = ieri.slice(0, 4) === oggi().slice(0, 4);
      const a = await prepara();
      const m = await monta({ finto: a.finto });
      expect((await sdi(m, a.ref, { data: '2099-12-31' })).json().codice).toBe('data_futura');
      expect((await sdi(m, a.ref, { data: '2020-06-01' })).json().codice).toBe('data_altro_anno');
      expect(await contatoreFattura()).toBeUndefined();
      if (stessoAnno) {
        const r = await sdi(m, a.ref, { data: ieri });
        expect(r.statusCode).toBe(200);
        expect(r.json().data).toBe(ieri);
        expect(campoFinale(a.finto, a.taskId, 'd-fatt')).toBe(giornoMs(ieri));
      }
      await m.app.close();
    });

    it('una data già nella task si rispetta e non si riscrive', async () => {
      const ieri = giornoFa(1);
      if (ieri.slice(0, 4) !== oggi().slice(0, 4)) return;
      const ms = giornoMs(ieri);
      const { finto, ref, taskId } = await prepara({ campi: [{ id: 'd-fatt', value: ms }] });
      const m = await monta({ finto });
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toBe(ieri);
      expect(scritture(finto, taskId).map((x) => x.campoId)).not.toContain('d-fatt');
      await m.app.close();
    });

    it('data prima di quella della fattura precedente: 409 data_fuori_ordine e il numero torna indietro', async () => {
      const ieri = giornoFa(1);
      if (ieri.slice(0, 4) !== oggi().slice(0, 4)) return;
      // Fattura 1 già in DB con data di oggi.
      await riservaTest(pool, { ref: 'dashboard|storica|fattura', tipo: 'fattura', fonte: 'dashboard', business: VISUAL, payload: { righe: [{ descrizione: 'x', importo: 10 }] } });
      const { finto, ref } = await prepara();
      const m = await monta({ finto });
      const r = await sdi(m, ref, { data: ieri });
      expect(r.statusCode).toBe(409);
      expect(r.json().codice).toBe('data_fuori_ordine');
      expect(await contatoreFattura()).toBe(1);
      expect(await fatture()).toHaveLength(1);
      expect(finto.campiImpostati).toEqual([]);
      // Con la data giusta il numero è il 2.
      const ok = await sdi(m, ref, { data: oggi() });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().numero).toMatch(/^2\//);
      await m.app.close();
    });

    it('la data scelta sta nello storico: fattura riservata oggi con data nel passato, la successiva con una data in mezzo è accettata, prima della precedente no', async () => {
      const passato = giornoFa(5);
      const mezzo = giornoFa(2);
      const troppoPrima = giornoFa(6);
      if (passato.slice(0, 4) !== oggi().slice(0, 4) || troppoPrima.slice(0, 4) !== oggi().slice(0, 4)) return;
      const a = await prepara({ id: 'a' });
      const b = await prepara({ finto: a.finto, id: 'b' });
      const m = await monta({ finto: a.finto });
      const prima = await sdi(m, a.ref, { data: passato });
      expect(prima.statusCode).toBe(200);
      const storico = (await admin.query(`SELECT dettaglio FROM storico s JOIN documenti d ON d.id = s.documento_id WHERE d.tipo = 'fattura' AND s.dettaglio ? 'data_fattura'`)).rows;
      expect(storico.map((x) => x.dettaglio.data_fattura)).toEqual([passato]);
      // data_riserva della fattura 1 è oggi: con il vecchio controllo la 2 con una data in mezzo sarebbe stata rifiutata.
      const rifiutata = await sdi(m, b.ref, { data: troppoPrima });
      expect(rifiutata.statusCode).toBe(409);
      expect(rifiutata.json()).toMatchObject({ codice: 'data_fuori_ordine', data_minima: passato });
      expect(await contatoreFattura()).toBe(1);
      const seconda = await sdi(m, b.ref, { data: mezzo });
      expect(seconda.statusCode).toBe(200);
      expect(seconda.json()).toMatchObject({ numero: expect.stringMatching(/^2\//), data: mezzo });
      await m.app.close();
    });

    it('una fattura presente solo in ClickUp con una data più recente blocca la nuova; con la data giusta si procede', async () => {
      const ieri = giornoFa(1);
      if (ieri.slice(0, 4) !== oggi().slice(0, 4)) return;
      const anno = Number(oggi().slice(0, 4));
      await admin.query(`INSERT INTO contatori (anno, tipo, ultimo) VALUES ($1, 'fattura', 5)`, [anno]);
      const { finto, ref } = await prepara();
      giaInClickUp(finto, 'cu5', { 'campo-chiave': `fattura|${anno}|5`, 'campo-nr-f': '5', 'd-fatt': String(giornoMs(oggi())) });
      const m = await monta({ finto });
      const r = await sdi(m, ref, { data: ieri });
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ codice: 'data_fuori_ordine', data_minima: oggi() });
      expect(await contatoreFattura()).toBe(5); // il numero è tornato indietro
      expect(await fatture()).toEqual([]);
      expect(finto.campiImpostati).toEqual([]);
      const ok = await sdi(m, ref, { data: oggi() });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().numero).toMatch(/^6\//);
      await m.app.close();
    });

    it('la ripresa dopo un guasto usa la data scelta alla riserva, anche se il clic dopo non la ripete', async () => {
      const ieri = giornoFa(1);
      if (ieri.slice(0, 4) !== oggi().slice(0, 4)) return;
      const { finto, ref, taskId } = await prepara();
      const m = await monta({ finto });
      finto.faiFallire = (op, a) => (op === 'campo' && a.campoId === 'campo-tot-f' ? new ErroreClickUp(0, 'giù') : undefined);
      expect((await sdi(m, ref, { data: ieri })).statusCode).toBe(502);
      finto.faiFallire = undefined;
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toBe(ieri);
      expect(campoFinale(finto, taskId, 'd-fatt')).toBe(giornoMs(ieri));
      await m.app.close();
    });
  });

  describe('incasso nel DB (A-F1, #54.6)', () => {
    it('data di incasso nella task: la fattura risulta pagata con quella data (metodo altro); ripetere non duplica', async () => {
      const ieri = giornoFa(1);
      if (ieri.slice(0, 4) !== oggi().slice(0, 4)) return;
      const ms = giornoMs(ieri);
      const { finto, ref } = await prepara({ campi: [{ id: 'campo-incasso', value: ms }, { id: 'campo-pagata', value: true }], stato: 'pagata' });
      const m = await monta({ finto });
      const r = await sdi(m, ref, { data: ieri });
      expect(r.statusCode).toBe(200);
      expect(r.json().pagata).toBe(true);
      const f = await fatture();
      expect(f[0]).toMatchObject({ data_pagamento: ieri, metodo_pagamento: 'altro' });
      await sdi(m, ref);
      expect((await admin.query(`SELECT count(*)::int AS n FROM pagamenti`)).rows[0].n).toBe(1);
      await m.app.close();
    });

    it('"pagata" vera ma d-incasso vuota: la fattura va avanti non pagata e c\'è un avviso', async () => {
      const { finto, ref } = await prepara({ campi: [{ id: 'campo-pagata', value: true }] });
      const m = await monta({ finto });
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(200);
      expect(r.json().pagata).toBe(false);
      expect((await fatture())[0]!.data_pagamento).toBeNull();
      expect(m.notif.lista.map((n) => n.codice)).toContain('fattura_pagata_senza_data_incasso');
      await m.app.close();
    });

    it('Segna pagata e poi Segna inviata SDI: un flusso solo, la fattura nasce pagata nel DB', async () => {
      const { finto, ref } = await prepara();
      const m = await monta({ finto });
      expect((await pagata(m, ref)).statusCode).toBe(200);
      const r = await sdi(m, ref);
      expect(r.statusCode).toBe(200);
      expect(r.json().pagata).toBe(true);
      expect((await fatture())[0]).toMatchObject({ data_pagamento: oggi(), stato: 'inviato_sdi' });
      expect(statoFinale(finto, (await fatture())[0]!.clickup_task_id)).toBe('completato');
      await m.app.close();
    });
  });

  it('migrazione 007 mancante (riserva_numero a 6 parametri): 503 migrazione_007_mancante, avviso, nessun numero', async () => {
    const { finto, ref } = await prepara();
    const guasto = poolConGuasto((q) => (/riserva_numero/.test(q) ? Object.assign(new Error('function riserva_numero(text, text, text, text, text, numeric) does not exist'), { code: '42883' }) : undefined));
    const m = await monta({ finto, pool: guasto });
    const r = await sdi(m, ref);
    expect(r.statusCode).toBe(503);
    expect(r.json().codice).toBe('migrazione_007_mancante');
    expect(m.notif.lista.map((n) => n.codice)).toContain('fattura_migrazione_007_mancante');
    expect(await fatture()).toEqual([]);
    expect(finto.campiImpostati).toEqual([]);
    await m.app.close();
    await (guasto as unknown as { end(): Promise<void> }).end();
  });

  it('niente dati dei clienti nel DB, nei log, negli avvisi e nel registro', async () => {
    const { finto, ref, taskId } = await prepara({ campi: [{ id: 'campo-incasso', value: giornoMs(oggi()) }] });
    // Nome e dati del cliente stanno nella task (in ClickUp): il servizio non li legge, quindi non possono finire altrove.
    finto.task.get(taskId)!.t!.nome = 'Render Villa Bianchi';
    finto.task.get(taskId)!.t!.descrizione = 'Mario Rossi mario@rossi.example 09876543217 Via Rossi 7';
    const log = logCatturato();
    const m = await monta({ finto, logger: log.logger });
    await pagata(m, ref);
    await sdi(m, ref);
    const tutto = JSON.stringify({ db: await tuttoIlDb(), log: log.righe, avvisi: m.notif.lista });
    for (const s of SENSIBILI) expect(tutto).not.toContain(s);
    await m.app.close();
  });
});

describe('scanner delle fatture (casella fattura vera in ClickUp)', () => {
  const cfgScanner = (attivo: boolean) => cfgTest({ ...ENV, FATTURE_SCANNER_ATTIVO: attivo ? 'true' : 'false' });
  const costruisciScanner = (finto: ClickUpFinto, attivo = true, p: pg.Pool = pool) => {
    const cfg = cfgScanner(attivo);
    const notif = notificheFinte();
    const log = { info() {}, warn() {}, error() {} };
    const scanner = creaScannerFatture({ pool: p, api: finto, cfg, log, notif, contesto: contestoEmissione(cfg, transitoProcesso) });
    return { scanner, notif };
  };
  const clic = (finto: ClickUpFinto, taskId: string) => finto.impostaCampo(taskId, 'campo-flag-f', true);

  it('di default spento (config) e con l\'interruttore spento non legge nulla da ClickUp', async () => {
    expect(cfgTest(ENV).fatture.scannerAttivo).toBe(false);
    expect(cfgTest({ ...ENV, FATTURE_SCANNER_ATTIVO: 'true' }).fatture.scannerAttivo).toBe(true);
    expect(() => cfgTest({ ...ENV, FATTURE_SCANNER_ATTIVO: 'forse' })).toThrow();
    const { finto, taskId } = await prepara();
    await clic(finto, taskId);
    const prima = finto.chiamate;
    const { scanner } = costruisciScanner(finto, false);
    expect(await scanner.giro()).toEqual({ stato: 'spento' });
    expect(finto.chiamate).toBe(prima);
    expect(await fatture()).toEqual([]);
    expect(INTERVALLO_FATTURE_SEC).toBe(300);
  });

  it('stato della fattura fatta: si scrive "complete" se è il nome nella lista, e una task già "complete" non cambia stato', async () => {
    const a = await prepara({ id: 'a' });
    const b = await prepara({ finto: a.finto, id: 'b' });
    for (const lista of a.finto.campiPerLista.keys()) a.finto.statiPerLista.set(lista, [{ nome: 'pf inviata', tipo: 'custom' }, { nome: 'pagata', tipo: 'done' }, { nome: 'complete', tipo: 'closed' }] as never);
    const m = await monta({ finto: a.finto });
    expect((await sdi(m, a.ref)).statusCode).toBe(200);
    expect(statoFinale(a.finto, a.taskId)).toBe('complete');
    await a.finto.aggiornaTask(b.taskId, { stato: 'complete' });
    const prima = a.finto.aggiornamenti.length;
    expect((await sdi(m, b.ref)).statusCode).toBe(200);
    expect(a.finto.aggiornamenti.length).toBe(prima);
    await m.app.close();
  });

  it('assegna il numero alla task cliccata come dal portale (data oggi, stato completato) e al giro dopo non fa nulla', async () => {
    const a = await prepara({ id: 'a' });
    const b = await prepara({ finto: a.finto, id: 'b' }); // non cliccata
    await clic(a.finto, a.taskId);
    const { scanner, notif } = costruisciScanner(a.finto);
    const r = await scanner.giro();
    expect(r).toMatchObject({ stato: 'ok', candidate: 1, assegnate: 1, bloccate: 0, rimandate: 0 });
    const f = await fatture();
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ numero: 1, stato: 'inviato_sdi', clickup_task_id: a.taskId, totale: '970.00' });
    expect(campoFinale(a.finto, a.taskId, 'campo-nr-f')).toBe(1);
    expect(statoFinale(a.finto, a.taskId)).toBe('completato');
    expect(campoFinale(a.finto, a.taskId, 'campo-tot-f')).toBe(970);
    expect(scritture(a.finto, b.taskId)).toEqual([]);
    expect(notif.lista).toEqual([]);
    const scritte = a.finto.campiImpostati.length;
    expect(await scanner.giro()).toMatchObject({ stato: 'ok', candidate: 0, assegnate: 0 });
    expect(a.finto.campiImpostati.length).toBe(scritte);
    expect((await admin.query(`SELECT chi FROM audit_log WHERE azione = 'fattura.numero_assegnato'`)).rows[0].chi).toBe('servizio:fatture');
  });

  it('nr-fattura 0 con la casella vera: per lo scanner il numero manca', async () => {
    const a = await prepara({ id: 'a', campi: [{ id: 'campo-flag-f', value: true }, { id: 'campo-nr-f', value: 0 }] });
    const { scanner } = costruisciScanner(a.finto);
    expect(await scanner.giro()).toMatchObject({ stato: 'ok', candidate: 1, assegnate: 1 });
    expect((await fatture()).map((f) => f.numero)).toEqual([1]);
  });

  it('non tocca una task con nr-fattura già scritto, né una subtask, né una task con la casella falsa', async () => {
    const a = await prepara({ id: 'a', campi: [{ id: 'campo-flag-f', value: true }, { id: 'campo-nr-f', value: 5 }] });
    const b = await prepara({ finto: a.finto, id: 'b', campi: [{ id: 'campo-flag-f', value: false }] });
    a.finto.parentDi.set(b.taskId, 'qualcuno');
    const { scanner } = costruisciScanner(a.finto);
    expect(await scanner.giro()).toMatchObject({ stato: 'ok', candidate: 0, assegnate: 0 });
    expect(await fatture()).toEqual([]);
  });

  it('task senza proforma nel DB, o con un\'altra task: ferma con avviso "fattura_scanner_bloccata", nessun numero', async () => {
    const { finto } = await prepara({ id: 'a' });
    const senza = await finto.creaTask(DOC, { nome: 'F-x', descrizione: '', campi: [{ id: 'campo-flag-f', value: true }] });
    const orfana = await finto.creaTask(DOC, { nome: 'F-y', descrizione: '', campi: [{ id: 'campo-flag-f', value: true }, { id: 'campo-chiave', value: 'proforma|2026|555' }] });
    const { scanner, notif } = costruisciScanner(finto);
    const r = await scanner.giro();
    expect(r).toMatchObject({ stato: 'ok', candidate: 2, assegnate: 0, bloccate: 2 });
    expect(notif.lista.map((n) => (n.dettagli as { codice: string }).codice).sort()).toEqual(['task_non_corrisponde', 'task_senza_proforma']);
    expect(notif.lista.every((n) => n.codice === 'fattura_scanner_bloccata')).toBe(true);
    expect(JSON.stringify(notif.lista)).toContain(orfana);
    expect(JSON.stringify(notif.lista)).toContain(senza);
    expect(await fatture()).toEqual([]);

    // Task di un'altra proforma (stessa chiave, id task diverso).
    await svuota();
    const x = await prepara({ id: 'x' });
    const copia = await x.finto.creaTask(DOC, { nome: 'copia', descrizione: '', campi: [{ id: 'campo-flag-f', value: true }, { id: 'campo-chiave', value: `proforma|${x.proforma.anno}|${x.proforma.numero}` }] });
    const s2 = costruisciScanner(x.finto);
    expect(await s2.scanner.giro()).toMatchObject({ bloccate: 1, assegnate: 0 });
    expect(copia).not.toBe(x.taskId);
    expect(await fatture()).toEqual([]);
  });

  it('importo diverso: la task resta ferma con avviso, le altre vanno avanti', async () => {
    const a = await prepara({ id: 'a', campi: [{ id: 'campo-tot-f', value: 1 }] });
    const b = await prepara({ finto: a.finto, id: 'b' });
    await clic(a.finto, a.taskId);
    await clic(a.finto, b.taskId);
    const { scanner, notif } = costruisciScanner(a.finto);
    const r = await scanner.giro();
    expect(r).toMatchObject({ assegnate: 1, bloccate: 1 });
    expect(notif.lista.map((n) => (n.dettagli as { codice: string }).codice)).toEqual(['importo_diverso']);
    const f = await fatture();
    expect(f).toHaveLength(1);
    expect(f[0]!.clickup_task_id).toBe(b.taskId);
  });

  it('contatore indietro (#117): il giro si ferma al primo, un solo avviso "contatore", nessun numero', async () => {
    const a = await prepara({ id: 'a' });
    const b = await prepara({ finto: a.finto, id: 'b' });
    await clic(a.finto, a.taskId);
    await clic(a.finto, b.taskId);
    giaInClickUp(a.finto, 'cu12', { 'campo-chiave': `fattura|${oggi().slice(0, 4)}|12` });
    const { scanner, notif } = costruisciScanner(a.finto);
    const r = await scanner.giro();
    expect(r).toMatchObject({ stato: 'ok', candidate: 2, assegnate: 0, bloccate: 0, rimandate: 2 });
    expect(notif.lista.filter((n) => n.codice === 'contatore')).toHaveLength(1);
    expect(await fatture()).toEqual([]);
    expect(await contatoreFattura()).toBeUndefined();
  });

  it('ClickUp giù: errore senza eccezioni; lock di ClickUp occupato: occupato; campi non affidabili: avviso', async () => {
    const { finto, taskId } = await prepara();
    await clic(finto, taskId);
    const { scanner, notif } = costruisciScanner(finto);
    finto.giu = true;
    expect(await scanner.giro()).toEqual({ stato: 'errore' });
    finto.giu = false;

    let esito: unknown;
    await conLockClickUp(pool, async () => {
      esito = await scanner.giro();
    });
    expect(esito).toEqual({ stato: 'occupato' });
    expect(await fatture()).toEqual([]);

    // Durante il lavoro un guasto a metà: ClickUp cade dopo la riserva, il giro finisce in errore e il giro dopo riprende col numero già riservato.
    finto.faiFallire = (op, a) => (op === 'campo' && a.campoId === 'campo-tot-f' ? new ErroreClickUp(0, 'giù') : undefined);
    expect(await scanner.giro()).toEqual({ stato: 'errore' });
    expect((await fatture())[0]!.stato).toBe('riservato');
    finto.faiFallire = undefined;
    expect(await scanner.giro()).toMatchObject({ stato: 'ok', assegnate: 1 });
    expect(await fatture()).toHaveLength(1);
    expect(await contatoreFattura()).toBe(1);
    expect(notif.lista.filter((n) => n.codice === 'fattura_scanner_bloccata')).toEqual([]);

    // Campi di ClickUp inutilizzabili (senza id configurati e senza campo con quel nome).
    const vuoto = new ClickUpFinto();
    vuoto.campiPerLista.set(DOC, []);
    const cfg = cfgTest({ ...ENV, FATTURE_SCANNER_ATTIVO: 'true', CLICKUP_CAMPO_FLAG_FATTURA_ID: '', CLICKUP_CAMPO_NUMERO_FATTURA_ID: '' });
    const n2 = notificheFinte();
    const s2 = creaScannerFatture({ pool, api: vuoto, cfg, log: { info() {}, warn() {}, error() {} }, notif: n2, contesto: contestoEmissione(cfg, transitoProcesso) });
    expect(await s2.giro()).toMatchObject({ stato: 'ok', candidate: 0 });
    expect(n2.lista.map((n) => n.codice)).toEqual(['fatture_scanner_campi_non_affidabili']);
  });

  it('al massimo 10 numeri per giro: il resto al giro dopo, con numeri consecutivi', async () => {
    const primo = await prepara({ id: 'n0' });
    const altre = [primo];
    for (let i = 1; i < MAX_ASSEGNATE_PER_GIRO + 2; i++) altre.push(await prepara({ finto: primo.finto, id: `n${i}` }));
    for (const x of altre) await clic(primo.finto, x.taskId);
    const { scanner } = costruisciScanner(primo.finto);
    const r = await scanner.giro();
    expect(r).toMatchObject({ assegnate: MAX_ASSEGNATE_PER_GIRO, rimandate: 2 });
    const r2 = await scanner.giro();
    expect(r2).toMatchObject({ assegnate: 2, rimandate: 0 });
    expect((await fatture()).map((f) => f.numero)).toEqual(Array.from({ length: MAX_ASSEGNATE_PER_GIRO + 2 }, (_, i) => i + 1));
  });

  it('legge la lista intera una sola volta per giro, non una per task; senza candidate non la legge', async () => {
    const a = await prepara({ id: 'a' });
    const b = await prepara({ finto: a.finto, id: 'b' });
    const c = await prepara({ finto: a.finto, id: 'c' });
    for (const x of [a, b, c]) await clic(a.finto, x.taskId);
    let letture = 0;
    const originale = a.finto.elencaTaskCrm.bind(a.finto);
    a.finto.elencaTaskCrm = async (...argomenti) => {
      letture++;
      return originale(...argomenti);
    };
    const { scanner } = costruisciScanner(a.finto);
    expect(await scanner.giro()).toMatchObject({ assegnate: 3 });
    expect(letture).toBe(2); // una filtrata sulla casella, una intera
    letture = 0;
    expect(await scanner.giro()).toMatchObject({ candidate: 0 });
    expect(letture).toBe(1);
  });

  it('migrazione 007 mancante: nessun numero, avviso, giro in errore', async () => {
    const { finto, taskId } = await prepara();
    await clic(finto, taskId);
    const guasto = poolConGuasto((q) => (/riserva_numero/.test(q) ? Object.assign(new Error('function riserva_numero does not exist'), { code: '42883' }) : undefined));
    const { scanner, notif } = costruisciScanner(finto, true, guasto);
    const r = await scanner.giro();
    expect(r).toMatchObject({ stato: 'ok', bloccate: 1 });
    expect(notif.lista.map((n) => n.codice)).toContain('fattura_migrazione_007_mancante');
    expect(await fatture()).toEqual([]);
    await (guasto as unknown as { end(): Promise<void> }).end();
  });

  it('log e avvisi senza dati dei clienti', async () => {
    const { finto, taskId } = await prepara({ campi: [{ id: 'campo-tot-f', value: 3 }] });
    finto.task.get(taskId)!.t!.nome = 'Render Villa Bianchi';
    await clic(finto, taskId);
    const { scanner, notif } = costruisciScanner(finto);
    await scanner.giro();
    const tutto = JSON.stringify({ db: await tuttoIlDb(), avvisi: notif.lista });
    for (const s of SENSIBILI) expect(tutto).not.toContain(s);
  });
});

describe('catalogo, variabili e ripiego del worker', () => {
  it('FATTURE_SCANNER_ATTIVO è nel catalogo delle Variabili, booleana e non segreta; gli avvisi nuovi sono nel catalogo avvisi e nessuno è critico', () => {
    const v = catalogoVariabili().find((x) => x.chiave === 'FATTURE_SCANNER_ATTIVO');
    expect(v).toBeTruthy();
    expect(v!.tipo).toBe('booleano');
    expect(v!.segreto).toBe(false);
    for (const codice of ['fattura_scanner_bloccata', 'fatture_scanner_campi_non_affidabili', 'fattura_migrazione_007_mancante', 'fattura_pagata_senza_data_incasso']) {
      const voce = CATALOGO[codice];
      expect(voce, codice).toBeTruthy();
      expect(voce!.gravita).not.toBe('critico');
    }
  });

  it('il worker, se completa una fattura rimasta riservata, non sovrascrive la data già scritta nella task (d-fattura)', async () => {
    const ieri = giornoFa(1);
    if (ieri.slice(0, 4) !== oggi().slice(0, 4)) return;
    const { finto, ref, taskId } = await prepara();
    const env = { CLICKUP_CAMPO_DATA_FATTURA_ID: 'd-fatt' };
    const m = await monta({ finto, env });
    finto.faiFallire = (op, a) => (op === 'campo' && a.campoId === 'campo-flag-f' ? new ErroreClickUp(0, 'giù') : undefined);
    expect((await sdi(m, ref, { data: ieri })).statusCode).toBe(502);
    finto.faiFallire = undefined;
    expect((await fatture())[0]!.stato).toBe('riservato');
    const r = await giroWorker({ pool, api: finto, cfg: m.cfg.clickup!, log: logMuto, notif: notificheFinte() }, FONTI_INTERNE);
    expect(r).toEqual({ creati: 1 });
    expect(campoFinale(finto, taskId, 'd-fatt')).toBe(giornoMs(ieri));
    expect(campoFinale(finto, taskId, 'campo-nr-f')).toBe(1);
    await m.app.close();
  });
});

describe('interfaccia', () => {
  it('il portale include i pulsanti e le card, senza apici inversi né stili in linea', async () => {
    const { _perTest } = await import('../src/dashboard-ui.js');
    const S = _perTest.SCRIPT;
    for (const nome of ['sdi_blocco', 'sdi_approvate', 'sdi_pagata', 'sdi_inviata', 'sdi_pulsanti', 'sdi_finestra']) expect(S, nome).toContain(`function ${nome}(`);
    const { FATTURA_SDI } = await import('../src/ui/fattura-sdi.js');
    expect(FATTURA_SDI).not.toContain('`');
    expect(FATTURA_SDI).not.toMatch(/\$\{/);
    expect(FATTURA_SDI).not.toMatch(/style\s*[:=]/);
    expect(FATTURA_SDI).toContain('/segna-pagata');
    expect(FATTURA_SDI).toContain('/segna-sdi');
  });

  it('su una proforma in bozza non si offre "Segna come pagata" (il servizio la rifiuta), "Inviata SDI" resta', async () => {
    const { FATTURA_SDI } = await import('../src/ui/fattura-sdi.js');
    const i = FATTURA_SDI.indexOf('function sdi_pulsanti(');
    const codice = FATTURA_SDI.slice(i, FATTURA_SDI.indexOf('\n}\n', i) + 2);
    const f = new Function('puo', 'E', 'sdi_inCorso', `${codice}\nreturn sdi_pulsanti;`)(() => true, (_t: string, a: { text: string }) => a.text, () => false) as (d: unknown) => string[];
    expect(f({ numero: 1, anno: 2026, gruppo: 'bozza' })).toEqual(['Inviata SDI']);
    expect(f({ numero: 1, anno: 2026, gruppo: 'da_pagare' })).toEqual(['Segna come pagata', 'Inviata SDI']);
    expect(f({ numero: 1, anno: 2026, gruppo: null })).toEqual(['Segna come pagata', 'Inviata SDI']);
  });

  it('nell’elenco delle approvate un passo alla volta: da incassare "Annulla" e "Segna come pagata", pagata "Inviata SDI" (#219)', async () => {
    const { FATTURA_SDI } = await import('../src/ui/fattura-sdi.js');
    const estrai = (nome: string) => {
      const i = FATTURA_SDI.indexOf(`function ${nome}(`);
      return FATTURA_SDI.slice(i, FATTURA_SDI.indexOf('\n}\n', i) + 2);
    };
    const f = new Function('puo', 'E', 'sdi_inCorso', `${estrai('sdi_annullabile')}\n${estrai('sdi_pulsanti')}\nreturn sdi_pulsanti;`)(() => true, (_t: string, a: { text: string }) => a.text, () => false) as (d: unknown, inElenco: boolean) => string[];
    const d = { numero: 1, anno: 2026, tipo: 'proforma', stato: 'creato', fattura_collegata: null };
    expect(f({ ...d, gruppo: 'da_pagare' }, true)).toEqual(['Annulla', 'Segna come pagata']);
    expect(f({ ...d, gruppo: 'bozza' }, true)).toEqual(['Annulla']);
    expect(f({ ...d, gruppo: 'pagato' }, true)).toEqual(['Inviata SDI']);
  });
});

describe('ripresa dal portale dopo un guasto', () => {
  it('dopo un 502 la fattura riservata si vede nell\'elenco e nel dettaglio (stato riservato) e il passo resta proposto come "Riprendi"; a fine ciclo sparisce', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    finto.faiFallire = (op, a) => (op === 'campo' && a.campoId === 'campo-flag-f' ? new ErroreClickUp(0, 'giù') : undefined);
    expect((await sdi(m, ref)).statusCode).toBe(502);
    finto.faiFallire = undefined;
    const elenco = (await m.app.inject({ method: 'GET', url: '/dashboard/api/documenti?tipo=proforma', headers: OWNER })).json().documenti as { ref: string; fattura_collegata: { stato: string; numero: number } | null }[];
    expect(elenco.find((x) => x.ref === ref)!.fattura_collegata).toMatchObject({ stato: 'riservato', numero: 1 });
    const dettaglio = (await m.app.inject({ method: 'GET', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}`, headers: OWNER })).json();
    expect(dettaglio.fattura_collegata).toMatchObject({ stato: 'riservato', numero: 1 });

    const { FATTURA_SDI } = await import('../src/ui/fattura-sdi.js');
    const estrai = (nome: string) => {
      const i = FATTURA_SDI.indexOf(`function ${nome}(`);
      return FATTURA_SDI.slice(i, FATTURA_SDI.indexOf('\n}\n', i) + 2);
    };
    const f = new Function(`${estrai('sdi_inCorso')}\n${estrai('sdi_daFatturare')}\nreturn { sdi_daFatturare, sdi_inCorso };`)() as { sdi_daFatturare(d: unknown): boolean; sdi_inCorso(d: unknown): boolean };
    const base = { tipo: 'proforma', stato: 'creato', clickup_task_id: 't1' };
    expect(f.sdi_daFatturare({ ...base, fattura_collegata: null })).toBe(true);
    expect(f.sdi_daFatturare({ ...base, fattura_collegata: dettaglio.fattura_collegata })).toBe(true);
    expect(f.sdi_daFatturare({ ...base, fattura_collegata: { stato: 'creato' } })).toBe(true);
    expect(f.sdi_daFatturare({ ...base, fattura_collegata: { stato: 'inviato_sdi' } })).toBe(false);
    expect(f.sdi_daFatturare({ ...base, fattura_collegata: { stato: 'consegnato' } })).toBe(false);
    expect(FATTURA_SDI).toContain("text:'Riprendi'");

    expect((await sdi(m, ref)).statusCode).toBe(200);
    const fine = (await m.app.inject({ method: 'GET', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}`, headers: OWNER })).json();
    expect(fine.fattura_collegata).toMatchObject({ stato: 'inviato_sdi' });
    expect(f.sdi_daFatturare({ ...base, fattura_collegata: fine.fattura_collegata })).toBe(false);
    await m.app.close();
  });

  it('la tabella "Approvate" non ha più un tetto fisso: filtro sul server (da_fatturare) e "Carica altre" a pagine', async () => {
    const { FATTURA_SDI } = await import('../src/ui/fattura-sdi.js');
    expect(FATTURA_SDI).not.toContain('SDI_LIMITE');
    expect(FATTURA_SDI).toContain('var SDI_PAGINA=100;');
    expect(FATTURA_SDI).toContain("da_fatturare:'1'");
    expect(FATTURA_SDI).toContain('offset:st.righe');
    expect(FATTURA_SDI).toContain("'Carica altre ('");
    expect(FATTURA_SDI).not.toContain('Vengono mostrate le prime');
    // hidden va sul wrapper, non sull'elemento con classe more (display:flex batte l'attributo hidden)
    expect(FATTURA_SDI).toContain("st.piu=E('div',{hidden:true},E('div',{class:'more'},st.piuBt));");
    expect(FATTURA_SDI).not.toMatch(/E\('div',\{class:'more'[^}]*hidden/);
    expect(FATTURA_SDI).not.toMatch(/E\('div',\{hidden:true,class:'more'/);
  });
});

describe('elenco server "da fatturare" (tabella Approvate, senza tetto)', () => {
  const URL_DF = '/dashboard/api/documenti?tipo=proforma&stato=creato&da_fatturare=1&ordine=vecchi';
  const ALTRA = '901510121735';
  /** Inserisce n proforme 'creato' con task `t-<prefisso>-<i>`; numeri da `da`. Restituisce i numeri. */
  async function proforme(prefisso: string, n: number, da: number, business: string, stato = 'creato'): Promise<void> {
    await admin.query(
      `INSERT INTO documenti (ref, anno, tipo, numero, stato, fonte, business, payload, clickup_task_id, totale)
       SELECT 'dashboard|' || $1 || '-' || g || '|proforma', 2026, 'proforma', $2::int + g, $5, 'dashboard', $3, '{}'::jsonb, 't-' || $1 || '-' || g, 10
         FROM generate_series(1, $4::int) g`,
      [prefisso, da, business, n, stato],
    );
  }
  /** Una fattura sulla stessa task della proforma `t-<prefisso>-<i>` (come la crea "Segna inviata SDI"). */
  async function fatturaSu(prefisso: string, i: number, numero: number, stato: string, business = VISUAL): Promise<void> {
    await admin.query(
      `INSERT INTO documenti (ref, anno, tipo, numero, stato, fonte, business, payload, clickup_task_id, totale)
       VALUES ($1, 2026, 'fattura', $2, $3, 'dashboard', $4, '{}'::jsonb, $5, 10)`,
      [`dashboard|ft-${prefisso}-${i}|fattura`, numero, stato, business, `t-${prefisso}-${i}`],
    );
  }
  const leggi = async (m: Montato, query = '', h: Record<string, string> = OWNER) => {
    const r = await m.app.inject({ method: 'GET', url: URL_DF + query, headers: h });
    return { stato: r.statusCode, corpo: r.json() as { totale: number; documenti: { ref: string; numero: number; fattura_collegata: { stato: string } | null }[] } };
  };

  it('più di 100 proforme: totale vero, pagine con offset senza buchi né doppioni, dalla più vecchia', async () => {
    await proforme('a', 130, 1000, VISUAL);
    const m = await monta({ finto: new ClickUpFinto() });
    const p1 = await leggi(m, '&limite=100');
    expect(p1.stato).toBe(200);
    expect(p1.corpo.totale).toBe(130);
    expect(p1.corpo.documenti).toHaveLength(100);
    const p2 = await leggi(m, '&limite=100&offset=100');
    expect(p2.corpo.totale).toBe(130);
    expect(p2.corpo.documenti).toHaveLength(30);
    const numeri = [...p1.corpo.documenti, ...p2.corpo.documenti].map((x) => x.numero);
    expect(new Set(numeri).size).toBe(130);
    expect(numeri).toEqual([...numeri].sort((a, b) => a - b));
    expect(numeri[0]).toBe(1001);
    expect(numeri[129]).toBe(1130);
    await m.app.close();
  });

  it('solo le proforme non fatturate: fattura inviata/consegnata esclude, riservata/creata (ripresa) resta, annullata non conta; proforma annullata, senza task o fattura vera escluse', async () => {
    await proforme('b', 8, 2000, VISUAL);
    await fatturaSu('b', 1, 501, 'inviato_sdi');
    await fatturaSu('b', 2, 502, 'consegnato');
    await fatturaSu('b', 3, 503, 'riservato');
    await fatturaSu('b', 4, 504, 'creato');
    await fatturaSu('b', 5, 505, 'annullato');
    await proforme('c', 2, 3000, VISUAL, 'annullato'); // proforma annullata
    await proforme('d', 1, 3100, VISUAL, 'riservato'); // mai approvata
    await admin.query(`UPDATE documenti SET clickup_task_id = NULL WHERE ref = 'dashboard|b-8|proforma'`); // senza task
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, stato, fonte, business, payload, clickup_task_id, totale) VALUES ('dashboard|f-solo|fattura', 2026, 'fattura', 600, 'creato', 'dashboard', $1, '{}'::jsonb, 't-sola', 10)`, [VISUAL]);
    const m = await monta({ finto: new ClickUpFinto() });
    const r = await leggi(m);
    expect(r.corpo.documenti.map((x) => x.ref)).toEqual(['dashboard|b-3|proforma', 'dashboard|b-4|proforma', 'dashboard|b-5|proforma', 'dashboard|b-6|proforma', 'dashboard|b-7|proforma']);
    expect(r.corpo.totale).toBe(5);
    const stati = Object.fromEntries(r.corpo.documenti.map((x) => [x.ref, x.fattura_collegata?.stato ?? null]));
    expect(stati['dashboard|b-3|proforma']).toBe('riservato');
    expect(stati['dashboard|b-4|proforma']).toBe('creato');
    expect(stati['dashboard|b-5|proforma']).toBeNull();
    // La stessa regola dell'interfaccia (sdi_daFatturare) sulle righe restituite: nessuna esclusa.
    const { FATTURA_SDI } = await import('../src/ui/fattura-sdi.js');
    const estrai = (nome: string) => {
      const i = FATTURA_SDI.indexOf(`function ${nome}(`);
      return FATTURA_SDI.slice(i, FATTURA_SDI.indexOf('\n}\n', i) + 2);
    };
    const f = new Function(`${estrai('sdi_inCorso')}\n${estrai('sdi_daFatturare')}\nreturn sdi_daFatturare;`)() as (d: unknown) => boolean;
    for (const x of r.corpo.documenti) expect(f({ ...x, tipo: 'proforma', stato: 'creato', clickup_task_id: 't' })).toBe(true);
    await m.app.close();
  });

  it('ambito: amministrazione vede solo la propria attività (anche chiedendo l\'altra), owner tutte; assistenza 403; parametro non valido 400', async () => {
    await proforme('e', 3, 4000, VISUAL);
    await proforme('g', 2, 4100, ALTRA);
    const m = await monta({ finto: new ClickUpFinto() });
    expect((await leggi(m)).corpo.totale).toBe(5);
    const amm = await leggi(m, '', AMM);
    expect(amm.corpo.totale).toBe(3);
    expect(amm.corpo.documenti.every((x) => x.ref.startsWith('dashboard|e-'))).toBe(true);
    expect((await leggi(m, '', AMM_ALTRA)).corpo.totale).toBe(2);
    expect((await leggi(m, `&business=${ALTRA}`, AMM)).corpo.totale).toBe(0);
    expect((await leggi(m, '', ASS)).stato).toBe(403);
    expect((await leggi(m, '&da_fatturare=forse')).stato).toBe(400);
    await m.app.close();
  });
});

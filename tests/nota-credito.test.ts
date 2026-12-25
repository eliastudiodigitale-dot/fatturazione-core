// Nota di credito dal portale (#9, #24, #115, #124, #132, #142). Postgres reale (migrazioni 001-008 e 010), ClickUp finto, dati FINTI.
// Solo note TOTALI di fatture già inviate allo SDI, contatore proprio per anno, solo owner con OTP recente, nessun numero se i campi di ClickUp mancano (#4),
// ripresa con lo stesso numero se ClickUp cade dopo la riserva, migrazione 010 mancante = 503, fatturato al netto delle note, nessun dato personale né motivo nel DB.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { CATALOGO } from '../src/avvisi-catalogo.js';
import { cambiaStato, perRef, refNotaCredito, type Documento } from '../src/documenti.js';
import { elencoDocumenti, dettaglioDocumento } from '../src/fatture.js';
import { kpiFatturato, serie } from '../src/kpi.js';
import { registraPagamento } from '../src/pagamenti.js';
import { riconcilia } from '../src/riconciliazione.js';
import { AMBITO_TOTALE } from '../src/sql.js';
import { transizioneValida } from '../src/stati.js';
import { AVVISO_INCASSO, MOTIVI_NOTA, CODICI_MOTIVO_NOTA, STATO_NOTA } from '../src/nota-credito.js';
import { NOTA_CREDITO } from '../src/ui/nota-credito.js';
import { FONTI_INTERNE, giroWorker } from '../src/worker.js';
import { ClickUpFinto, admin, cfgTest, costruisci, logCatturato, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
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
  CLICKUP_LIST_ID_FATTURA: DOC,
  CLICKUP_LIST_ID_PROFORMA: DOC,
};
const adesso = () => Math.floor(Date.now() / 1000);
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string, authTime?: number) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: adesso() + 3600, auth_time: authTime ?? adesso() - 30 }, SEGRETO)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
});
const OWNER = cookie(['owner'], null, 'owner');
const OWNER_VECCHIO = cookie(['owner'], null, 'owner', adesso() - 3600);
const OWNER_OTP_SCADUTO = cookie(['owner'], null, 'owner', adesso() - 10 * 60);
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI_DOC = (o: { senza?: string; doppio?: string; senzaVoce?: boolean } = {}): CampoLista[] =>
  [
    campo('campo-chiave', 'Chiave documento', 'short_text'),
    campo('campo-nr-f', 'nr-fattura', 'number'),
    campo('campo-tot-f', 't-fattura', 'currency'),
    campo('campo-tipo-doc', 'tipo-doc', 'drop_down', o.senzaVoce ? ['proforma', 'fattura'] : ['proforma', 'fattura', 'nota-credito']),
    campo('campo-nr-n', 'nr-nota', 'number'),
    campo('campo-tot-n', 't-nota', 'currency'),
    campo('campo-data-n', 'd-nota', 'date'),
    campo('campo-nota-fatt', 'nota-fatt', 'tasks'),
    campo('d-cli', 'cliente-rif', 'tasks'),
    campo('campo-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  ]
    .filter((c) => c.name !== o.senza)
    .flatMap((c) => (c.name === o.doppio ? [c, { ...c, id: `${c.id}-bis` }] : [c]));

// Dati del cliente e del lavoro: non devono finire in DB, log, avvisi, registro. Motivo e nota vanno solo nella descrizione della task in ClickUp.
const NOTA_LIBERA = 'NOTA-LIBERA-RISERVATA';
const SENSIBILI = ['Mario Rossi', 'mario@rossi.example', '09876543217', 'Via Rossi 7', NOTA_LIBERA];
const TOTALE = 970;

interface Preparata {
  finto: ClickUpFinto;
  fattura: Documento;
  taskId: string;
  ref: string;
}
/** Una fattura inviata allo SDI (stato 'inviato_sdi') con la sua task in "proforme e fatture" e un cliente collegato. */
async function prepara(o: { finto?: ClickUpFinto; id?: string; stato?: 'creato' | 'inviato_sdi' | 'consegnato' | 'riservato'; totale?: number; business?: string; senzaTask?: boolean; senzaCliente?: boolean; campiDoc?: CampoLista[]; tipo?: 'fattura' | 'proforma'; fonte?: string } = {}): Promise<Preparata> {
  const finto = o.finto ?? new ClickUpFinto();
  if (!finto.campiPerLista.has(DOC)) finto.campiPerLista.set(DOC, o.campiDoc ?? CAMPI_DOC());
  const id = o.id ?? 'f1';
  const tipo = o.tipo ?? 'fattura';
  const ref = `dashboard|${id}|${tipo}`;
  const d = await riservaTest(pool, { ref, tipo, fonte: o.fonte ?? 'dashboard', business: o.business ?? VISUAL, payload: { righe: [{ descrizione: 'x', importo: o.totale ?? TOTALE }] } });
  const taskId = await finto.creaTask(DOC, { nome: `F-${id}`, descrizione: '', stato: 'completato', campi: [{ id: 'campo-chiave', value: `${tipo}|${d.anno}|${d.numero}` }] });
  if (!o.senzaCliente) await finto.collegaProgetto(taskId, 'd-cli', 'cli-rossi');
  const stato = o.stato ?? 'inviato_sdi';
  if (stato !== 'riservato') await cambiaStato(pool, ref, 'creato', { ...(o.senzaTask ? {} : { clickupTaskId: taskId }) });
  if (stato === 'inviato_sdi' || stato === 'consegnato') await cambiaStato(pool, ref, 'inviato_sdi');
  if (stato === 'consegnato') await cambiaStato(pool, ref, 'consegnato');
  finto.campiImpostati.length = 0;
  finto.collegamenti.length = 0;
  return { finto, fattura: (await perRef(pool, ref))!, taskId, ref };
}

async function monta(o: { finto: ClickUpFinto; env?: Record<string, string | undefined>; sbloccato?: boolean; pool?: pg.Pool; logger?: unknown }) {
  const r = await costruisci({ pool: o.pool ?? pool, cfg: cfgTest({ ...ENV, ...o.env }), clickup: o.finto, sbloccato: o.sbloccato, logger: o.logger });
  return { ...r, finto: o.finto, cfg: cfgTest({ ...ENV, ...o.env }) };
}
type Montato = Awaited<ReturnType<typeof monta>>;
const MOTIVO = { motivo: 'errore_importi' };
const url = (ref: string) => `/dashboard/api/documenti/${encodeURIComponent(ref)}/nota-credito`;
const nota = (m: Montato, ref: string, payload: object = MOTIVO, headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: url(ref), headers, payload });
const note = async () => (await admin.query(`SELECT numero, anno, stato, clickup_task_id, totale::text AS totale, ref, business FROM documenti WHERE tipo = 'nota_credito' ORDER BY numero`)).rows;
const contatore = async (tipo: string) => (await admin.query(`SELECT ultimo FROM contatori WHERE tipo = $1`, [tipo])).rows[0]?.ultimo;
const taskDiNota = (finto: ClickUpFinto) => [...finto.task].filter(([, v]) => v.chiave?.startsWith('nota_credito|'));
const campoFinale = (finto: ClickUpFinto, taskId: string, id: string) => finto.task.get(taskId)?.t?.campi.find((c) => c.id === id)?.value;
const periodo = () => ({ da: new Date(Date.now() - 30 * 86_400_000), a: new Date(Date.now() + 3_600_000) });

/** Pool separato con un guasto simulato su certe query. */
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

describe('emissione', () => {
  it('nota totale: numero 1, task in "proforme e fatture" con tipo-doc, nr-nota, t-nota, d-nota, relazioni e stato complete; la seconda nota di un\'altra fattura è la 2', async () => {
    const { finto, ref, taskId, fattura } = await prepara();
    const m = await monta({ finto });
    const r = await nota(m, ref, { motivo: 'errore_importi', nota: 'storno per importo errato' });
    expect(r.statusCode, r.body).toBe(200);
    const anno = fattura.anno;
    expect(r.json()).toMatchObject({ numero: `1/${anno}`, anno, ripresa: false, fattura: `${fattura.numero}/${anno}`, avvisi: [] });
    const tasks = taskDiNota(finto);
    expect(tasks).toHaveLength(1);
    const [notaTask, v] = tasks[0]!;
    expect(r.json().task_id).toBe(notaTask);
    expect(v.lista).toBe(DOC);
    expect(v.t?.nome).toBe(`NC-1-${anno}`);
    expect(campoFinale(finto, notaTask, 'campo-chiave')).toBe(`nota_credito|${anno}|1`);
    expect(campoFinale(finto, notaTask, 'campo-tipo-doc')).toBe('o-nota-credito');
    expect(campoFinale(finto, notaTask, 'campo-nr-n')).toBe(1);
    expect(campoFinale(finto, notaTask, 'campo-tot-n')).toBe(TOTALE);
    expect(typeof campoFinale(finto, notaTask, 'campo-data-n')).toBe('number');
    expect(campoFinale(finto, notaTask, 'campo-business')).toBe('o-visual');
    expect(finto.collegamenti).toEqual(expect.arrayContaining([{ taskId: notaTask, campoId: 'campo-nota-fatt', target: taskId }, { taskId: notaTask, campoId: 'd-cli', target: 'cli-rossi' }]));
    expect(finto.modifiche.get(notaTask)?.stato?.nome).toBe(STATO_NOTA);
    // Motivo e nota libera solo nella descrizione della task.
    expect(v.t?.descrizione).toContain(`1/${anno}`);
    expect(v.t?.descrizione).toContain('storno per importo errato');
    // DB: nota 'creato' con totale positivo e ref dipendente dalla fattura.
    expect(await note()).toEqual([expect.objectContaining({ numero: 1, stato: 'creato', clickup_task_id: notaTask, totale: TOTALE.toFixed(2), ref: refNotaCredito(fattura.id), business: VISUAL })]);
    expect(await contatore('nota_credito')).toBe(1);
    const audit = (await admin.query(`SELECT azione, dettagli FROM audit_log WHERE azione = 'nota_credito.emessa'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].dettagli).toEqual({ numero: 1, anno, tipo: 'nota_credito', fattura: `${fattura.numero}/${anno}` });

    const due = await prepara({ finto, id: 'f2', stato: 'consegnato', business: RETI });
    const r2 = await nota(m, due.ref);
    expect(r2.statusCode, r2.body).toBe(200);
    expect(r2.json().numero).toBe(`2/${anno}`);
    await m.app.close();
  });

  it('il contatore delle note è separato da quello di fatture e proforme', async () => {
    const { finto, ref } = await prepara();
    await prepara({ finto, id: 'p1', tipo: 'proforma', stato: 'creato' });
    const m = await monta({ finto });
    expect((await nota(m, ref)).statusCode).toBe(200);
    expect(await contatore('fattura')).toBe(1);
    expect(await contatore('proforma')).toBe(1);
    expect(await contatore('nota_credito')).toBe(1);
    await m.app.close();
  });

  it('una seconda nota sulla stessa fattura: 409 nota_gia_emessa, nessun numero né task in più', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    expect((await nota(m, ref)).statusCode).toBe(200);
    const task = finto.task.size;
    const r = await nota(m, ref, { motivo: 'doppione' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ codice: 'nota_gia_emessa' });
    expect(finto.task.size).toBe(task);
    expect(await contatore('nota_credito')).toBe(1);
    expect(await note()).toHaveLength(1);
    await m.app.close();
  });

  it('clic in parallelo sulla stessa fattura: un solo numero', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    const r = await Promise.all([nota(m, ref), nota(m, ref), nota(m, ref)]);
    expect(r.map((x) => x.statusCode).sort()).toEqual([200, 409, 409]);
    expect(await contatore('nota_credito')).toBe(1);
    expect(taskDiNota(finto)).toHaveLength(1);
    await m.app.close();
  });

  it('proforma, fattura non ancora inviata, nota di credito o fattura senza task si rifiutano senza numero', async () => {
    const { finto } = await prepara({ id: 'solo-creata', stato: 'creato' });
    const m = await monta({ finto });
    const creata = (await perRef(pool, 'dashboard|solo-creata|fattura'))!;
    expect((await nota(m, creata.ref)).json()).toMatchObject({ codice: 'fattura_non_inviata' });
    const pf = await prepara({ finto, id: 'pf', tipo: 'proforma', stato: 'creato' });
    const r = await nota(m, pf.ref);
    expect(r.statusCode).toBe(400);
    expect(r.json().codice).toBe('non_fattura');
    const rs = await prepara({ finto, id: 'ris', stato: 'riservato' });
    expect((await nota(m, rs.ref)).statusCode).toBe(409);
    const senza = await prepara({ finto, id: 'senzatask', senzaTask: true });
    expect((await nota(m, senza.ref)).json()).toMatchObject({ codice: 'task_mancante' });
    expect((await nota(m, 'dashboard|nessuna|fattura')).statusCode).toBe(404);
    expect(await contatore('nota_credito')).toBeUndefined();
    expect(await note()).toEqual([]);
    // Una nota emessa non si stona a sua volta.
    const ok = await prepara({ finto, id: 'buona' });
    expect((await nota(m, ok.ref)).statusCode).toBe(200);
    const emessa = (await note())[0]!;
    expect((await nota(m, emessa.ref)).json().codice).toBe('non_fattura');
    await m.app.close();
  });

  it('la task della fattura senza la sua chiave o archiviata blocca la nota prima della riserva', async () => {
    const { finto, ref, taskId } = await prepara();
    const m = await monta({ finto });
    finto.archiviate.add(taskId);
    expect((await nota(m, ref)).json().codice).toBe('task_non_valida');
    finto.archiviate.delete(taskId);
    finto.task.get(taskId)!.t!.campi = [{ id: 'campo-chiave', value: 'fattura|2020|99' }];
    expect((await nota(m, ref)).json().codice).toBe('task_non_corrisponde');
    expect(await contatore('nota_credito')).toBeUndefined();
    await m.app.close();
  });

  it('fattura incassata (segnata pagata, Stripe o GoCardless): la nota si emette con l\'avviso "va rimborsato a mano" (#124); non incassata: nessun avviso', async () => {
    const finto = new ClickUpFinto();
    const m = await monta({ finto });
    const senza = await prepara({ finto, id: 'np' });
    const r0 = await nota(m, senza.ref);
    expect(r0.statusCode, r0.body).toBe(200);
    expect(r0.json().avvisi).toEqual([]);
    const pagata = await prepara({ finto, id: 'pg' });
    await admin.query(`UPDATE documenti SET data_pagamento = current_date, metodo_pagamento = 'bonifico', pagato_registrato_da = 'u' WHERE id = $1`, [pagata.fattura.id]);
    const r1 = await nota(m, pagata.ref);
    expect(r1.statusCode, r1.body).toBe(200);
    expect(r1.json().avvisi).toEqual([AVVISO_INCASSO]);
    for (const fonte of ['stripe', 'gocardless']) {
      const p = await prepara({ finto, id: `f-${fonte}`, fonte });
      const r = await nota(m, p.ref);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().avvisi, fonte).toEqual([AVVISO_INCASSO]);
    }
    expect(AVVISO_INCASSO).toMatch(/rimborsato a mano/);
    await m.app.close();
  });

  it('fattura senza cliente collegato in ClickUp: la nota si emette con un avviso nella risposta', async () => {
    const { finto, ref } = await prepara({ senzaCliente: true });
    const m = await monta({ finto });
    const r = await nota(m, ref);
    expect(r.statusCode).toBe(200);
    expect(r.json().avvisi).toHaveLength(1);
    expect(r.json().avvisi[0]).toMatch(/cliente/);
    await m.app.close();
  });
});

describe('permessi, OTP e guardie', () => {
  it('senza sessione 401, assistenza e amministrazione 403, senza CSRF 403, attività diversa 404: nessun numero, ClickUp mai toccato', async () => {
    const { finto, ref } = await prepara();
    const base = finto.chiamate;
    const m = await monta({ finto });
    expect((await m.app.inject({ method: 'POST', url: url(ref), headers: { 'x-richiesta': 'portale' }, payload: MOTIVO })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url: url(ref), headers: { cookie: OWNER.cookie }, payload: MOTIVO })).statusCode).toBe(403);
    expect((await nota(m, ref, MOTIVO, ASS)).statusCode).toBe(403);
    expect((await nota(m, ref, MOTIVO, AMM)).statusCode).toBe(403);
    expect((await nota(m, ref, MOTIVO, cookie(['amministrazione'], [RETI], 'amm2'))).statusCode).toBe(403);
    expect(finto.chiamate).toBe(base);
    expect(await contatore('nota_credito')).toBeUndefined();
    await m.app.close();
  });

  it('OTP scaduto o login vecchio: 401 otp_richiesto con rifai_login; nessun numero', async () => {
    const { finto, ref } = await prepara();
    const base = finto.chiamate;
    const m = await monta({ finto });
    for (const h of [OWNER_OTP_SCADUTO, OWNER_VECCHIO]) {
      const r = await nota(m, ref, MOTIVO, h);
      expect(r.statusCode).toBe(401);
      expect(r.json().codice).toBe('otp_richiesto');
      expect(r.json().rifai_login).toBe(true);
    }
    expect(finto.chiamate).toBe(base);
    expect(await contatore('nota_credito')).toBeUndefined();
    await m.app.close();
  });

  it('motivo fuori elenco, nota troppo lunga o con a capo: 400; servizio bloccato 503; ClickUp non configurato 409; nessun numero', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    expect((await nota(m, ref, { motivo: 'perche_si' })).statusCode).toBe(400);
    expect((await nota(m, ref, {})).statusCode).toBe(400);
    expect((await nota(m, ref, { motivo: 'altro', nota: 'x'.repeat(201) })).statusCode).toBe(400);
    expect((await nota(m, ref, { motivo: 'altro', nota: 'riga uno\nriga due' })).statusCode).toBe(400);
    await m.app.close();
    const b = await monta({ finto, sbloccato: false });
    const r = await nota(b, ref);
    expect(r.statusCode).toBe(503);
    expect(r.json().codice).toBe('servizio_bloccato');
    await b.app.close();
    const senza = await costruisci({ pool, cfg: cfgTest(ENV) });
    const s = await senza.app.inject({ method: 'POST', url: url(ref), headers: OWNER, payload: MOTIVO });
    expect(s.statusCode).toBe(409);
    expect(s.json().codice).toBe('flusso_non_attivo');
    await senza.app.close();
    expect(await contatore('nota_credito')).toBeUndefined();
  });

  it('i motivi della nota sono quelli dell\'annullo (elenco chiuso) e la nota è facoltativa', () => {
    expect(CODICI_MOTIVO_NOTA).toEqual(MOTIVI_NOTA.map((x) => x[0]));
    expect(CODICI_MOTIVO_NOTA.length).toBeGreaterThanOrEqual(4);
  });
});

describe('campi di ClickUp: fail closed', () => {
  it.each([
    ['tipo-doc', { senza: 'tipo-doc' }],
    ['nr-nota', { senza: 'nr-nota' }],
    ['t-nota', { senza: 't-nota' }],
    ['d-nota', { senza: 'd-nota' }],
    ['nota-fatt', { senza: 'nota-fatt' }],
    ['cliente-rif', { senza: 'cliente-rif' }],
    ['tipo-doc (voce nota-credito)', { senzaVoce: true }],
    ['nr-nota (doppio)', { doppio: 'nr-nota' }],
  ] as [string, Parameters<typeof CAMPI_DOC>[0]][])('campo %s mancante o doppio: 422 prima della riserva, nessun numero né task, avviso nota_credito_bloccata', async (_n, o) => {
    const finto = new ClickUpFinto();
    finto.campiPerLista.set(DOC, CAMPI_DOC(o));
    const { ref } = await prepara({ finto });
    const m = await monta({ finto });
    const r = await nota(m, ref);
    expect(r.statusCode, r.body).toBe(422);
    expect(r.json().codice).toBe('campi_nota_mancanti');
    expect(await contatore('nota_credito')).toBeUndefined();
    expect(await note()).toEqual([]);
    expect(taskDiNota(finto)).toEqual([]);
    expect(m.notif.lista.map((x) => x.codice)).toContain('nota_credito_bloccata');
    await m.app.close();
  });

  it('ClickUp giù prima della riserva: 502 clickup_non_disponibile e nessun numero', async () => {
    const { finto, ref } = await prepara();
    finto.giu = true;
    const m = await monta({ finto });
    const r = await nota(m, ref);
    expect(r.statusCode).toBe(502);
    expect(r.json().codice).toBe('clickup_non_disponibile');
    expect(await contatore('nota_credito')).toBeUndefined();
    await m.app.close();
  });
});

describe('ClickUp cade dopo la riserva: ripresa con lo stesso numero', () => {
  it('la creazione della task fallisce: 502 numero_riservato, il clic dopo riprende il numero 1 e completa', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(0, 'ClickUp giù') : undefined);
    const r = await nota(m, ref);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'clickup_non_disponibile', numero_riservato: true });
    expect(await note()).toEqual([expect.objectContaining({ numero: 1, stato: 'riservato', clickup_task_id: null })]);
    finto.faiFallire = undefined;
    const r2 = await nota(m, ref);
    expect(r2.statusCode, r2.body).toBe(200);
    expect(r2.json()).toMatchObject({ ripresa: true });
    expect(r2.json().numero.startsWith('1/')).toBe(true);
    expect(await note()).toEqual([expect.objectContaining({ numero: 1, stato: 'creato' })]);
    expect(await contatore('nota_credito')).toBe(1);
    expect(taskDiNota(finto)).toHaveLength(1);
    await m.app.close();
  });

  it('la task è creata ma la relazione cade: la ripresa trova la task per chiave, nessun doppione', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    finto.faiFallire = (op, a) => (op === 'collega' && a.campoId === 'campo-nota-fatt' ? new ErroreClickUp(503, 'giù') : undefined);
    const r = await nota(m, ref);
    expect(r.statusCode).toBe(502);
    expect(taskDiNota(finto)).toHaveLength(1);
    finto.faiFallire = undefined;
    const r2 = await nota(m, ref);
    expect(r2.statusCode, r2.body).toBe(200);
    expect(taskDiNota(finto)).toHaveLength(1);
    const [id] = taskDiNota(finto)[0]!;
    expect(finto.collegamenti.filter((c) => c.taskId === id && c.campoId === 'campo-nota-fatt')).not.toHaveLength(0);
    expect(finto.modifiche.get(id)?.stato?.nome).toBe(STATO_NOTA);
    expect(await contatore('nota_credito')).toBe(1);
    await m.app.close();
  });

  it('ClickUp rifiuta un valore (400): 422 clickup_ha_rifiutato col numero riservato e avviso; la ripresa riusa il numero', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    finto.faiFallire = (op) => (op === 'aggiorna' ? new ErroreClickUp(400, 'stato sconosciuto') : undefined);
    const r = await nota(m, ref);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ codice: 'clickup_ha_rifiutato', numero_riservato: true });
    expect(m.notif.lista.map((x) => x.codice)).toContain('clickup_documento_rifiutato');
    finto.faiFallire = undefined;
    expect((await nota(m, ref)).statusCode).toBe(200);
    expect(await contatore('nota_credito')).toBe(1);
    await m.app.close();
  });

  it('due task con la stessa chiave in ClickUp bloccano la ripresa (409 task_doppie), senza numeri nuovi', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    finto.faiFallire = (op, a) => (op === 'collega' && a.campoId === 'campo-nota-fatt' ? new ErroreClickUp(503, 'giù') : undefined);
    await nota(m, ref);
    finto.faiFallire = undefined;
    const anno = (await perRef(pool, ref))!.anno;
    await finto.creaTask(DOC, { nome: 'copia', descrizione: '', campi: [{ id: 'campo-chiave', value: `nota_credito|${anno}|1` }] });
    const r = await nota(m, ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('task_doppie');
    expect(await contatore('nota_credito')).toBe(1);
    await m.app.close();
  });
});

describe('migrazione 010 mancante', () => {
  it('il CHECK di tipo rifiuta la nota: 503 migrazione_010_mancante, avviso dedicato, nessun numero né task; non è mai un 500', async () => {
    const { finto, ref } = await prepara();
    const p2 = poolConGuasto((t) =>
      /riserva_numero/.test(t) ? Object.assign(new Error('new row for relation "contatori" violates check constraint "contatori_tipo_check"'), { code: '23514' }) : undefined,
    );
    const m = await monta({ finto, pool: p2 });
    const r = await nota(m, ref);
    expect(r.statusCode, r.body).toBe(503);
    expect(r.json().codice).toBe('migrazione_010_mancante');
    expect(m.notif.lista.map((x) => x.codice)).toContain('nota_credito_migrazione_010_mancante');
    expect(taskDiNota(finto)).toEqual([]);
    expect(await note()).toEqual([]);
    await m.app.close();
    await p2.end();
  });

  it('la 007 mancante (funzione a 6 parametri assente) dà 503 migrazione_007_mancante', async () => {
    const { finto, ref } = await prepara();
    const p2 = poolConGuasto((t) => (/riserva_numero/.test(t) ? Object.assign(new Error('function riserva_numero(text, text, text, text, jsonb, numeric) does not exist'), { code: '42883' }) : undefined));
    const m = await monta({ finto, pool: p2 });
    const r = await nota(m, ref);
    expect(r.statusCode).toBe(503);
    expect(r.json().codice).toBe('migrazione_007_mancante');
    await m.app.close();
    await p2.end();
  });

  it('i codici degli avvisi nuovi sono nel catalogo', () => {
    for (const c of ['nota_credito_migrazione_010_mancante', 'nota_credito_bloccata', 'documento_tipo_doc_non_scritto']) expect(CATALOGO[c as keyof typeof CATALOGO], c).toBeTruthy();
  });
});

describe('fatturato, pagamenti e riconciliazione', () => {
  it('le note si sottraggono dal fatturato (KPI, serie, somma dell\'elenco); il lordo e le note restano visibili', async () => {
    const a = await prepara({ id: 'a', totale: 1000 });
    await prepara({ finto: a.finto, id: 'b', totale: 400 });
    const m = await monta({ finto: a.finto });
    expect((await nota(m, a.ref)).statusCode).toBe(200);
    const k = (await kpiFatturato(pool, AMBITO_TOTALE, periodo()))!;
    expect(k.fatture).toBe(2);
    expect(k.fatturato).toBe(400);
    expect(k).toMatchObject({ fatturato_lordo: 1400, note_credito: { n: 1, importo: 1000 } });
    expect(k.per_business).toEqual([expect.objectContaining({ business: VISUAL, fatturato: 400, fatturato_lordo: 1400, note_credito: 1, note_credito_importo: 1000 })]);
    const s = await serie(pool, AMBITO_TOTALE, periodo(), 'mese');
    expect(s.reduce((x, p) => x + (p.fatturato ?? 0), 0)).toBe(400);
    const e = await elencoDocumenti(pool, AMBITO_TOTALE, { tipo: ['fattura', 'nota_credito'] });
    expect(e.somma).toBe(400);
    expect((e.documenti as Record<string, unknown>[]).map((r) => String(r.tipo)).sort()).toEqual(['fattura', 'fattura', 'nota_credito']);
    await m.app.close();
  });

  it('il dettaglio della fattura mostra la nota collegata; la fattura con nota non è più da incassare né scaduta; la nota non è un pagamento', async () => {
    const { finto, ref, fattura } = await prepara();
    await admin.query(`UPDATE documenti SET scadenza = current_date - 3 WHERE id = $1`, [fattura.id]);
    const prima = (await kpiFatturato(pool, AMBITO_TOTALE, periodo()))!;
    expect(prima.pagamenti.scadute.n).toBe(1);
    const m = await monta({ finto });
    expect((await nota(m, ref)).statusCode).toBe(200);
    const d = (await dettaglioDocumento(pool, AMBITO_TOTALE, ref)) as unknown as { nota_credito_collegata: { numero: number; stato: string } | null };
    expect(d.nota_credito_collegata).toMatchObject({ numero: 1, stato: 'creato' });
    const dopo = (await kpiFatturato(pool, AMBITO_TOTALE, periodo()))!;
    expect(dopo.pagamenti).toEqual({ pagate: { n: 0, importo: 0 }, da_incassare: { n: 0, importo: 0 }, scadute: { n: 0, importo: 0 } });
    const emessa = (await note())[0]!;
    await expect(registraPagamento(pool, (await perRef(pool, emessa.ref))!.id, { importo: 1, data: '2020-01-02', metodo: 'bonifico', da: 'owner' })).rejects.toMatchObject({ extra: { codice: 'non_fattura' } });
    expect((await admin.query(`SELECT count(*)::int AS n FROM pagamenti`)).rows[0].n).toBe(0);
    await m.app.close();
  });

  it('la nota non si annulla mai e il worker non la tocca', async () => {
    expect(transizioneValida('nota_credito', 'creato', 'annullato')).toBe(false);
    expect(transizioneValida('nota_credito', 'riservato', 'annullato')).toBe(false);
    expect(transizioneValida('fattura', 'inviato_sdi', 'annullato')).toBe(false);
    expect(transizioneValida('proforma', 'creato', 'annullato')).toBe(true);
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(0, 'giù') : undefined);
    await nota(m, ref); // nota 'riservato' senza task
    finto.faiFallire = undefined;
    const prima = finto.task.size;
    const r = await giroWorker({ pool, api: finto, cfg: m.cfg.clickup!, log: { info() {}, warn() {}, error() {} } as never, notif: notificheFinte() }, FONTI_INTERNE);
    expect(r).toEqual({ creati: 0 });
    expect(finto.task.size).toBe(prima);
    expect((await note())[0]!.stato).toBe('riservato');
    await m.app.close();
  });

  it('la riconciliazione cerca i buchi anche nella sequenza delle note e segnala una nota creata senza task', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    expect((await nota(m, ref)).statusCode).toBe(200);
    // Un buco: il contatore delle note passa a 3 con la sola nota 1 (la 2 manca).
    await admin.query(`UPDATE contatori SET ultimo = 3 WHERE tipo = 'nota_credito'`);
    const anno = (await perRef(pool, ref))!.anno;
    const r = await riconcilia({ pool, notif: notificheFinte(), log: { info() {}, warn() {}, error() {} } as never, riservatoMaxOre: 24 });
    expect(r.buchi).toEqual([`nota_credito|${anno}|2`, `nota_credito|${anno}|3`]);
    // Nota 'creato' senza task: segnalata, non rigenerata.
    for (const [id] of taskDiNota(finto)) finto.task.delete(id);
    const dopo = await riconcilia({ pool, notif: notificheFinte(), log: { info() {}, warn() {}, error() {} } as never, riservatoMaxOre: 24, clickup: { api: finto, cfg: m.cfg.clickup!, log: { info() {}, warn() {}, error() {} } as never, notif: notificheFinte(), pool } as never });
    expect(dopo.errori.some((x) => x.startsWith('nota di credito senza task'))).toBe(true);
    expect(taskDiNota(finto)).toHaveLength(0); // non rigenerata
    await m.app.close();
  });
});

describe('privacy', () => {
  it('motivo e nota libera non finiscono nel DB, nel registro, nei log né negli avvisi; solo nella task in ClickUp', async () => {
    const log = logCatturato();
    const { finto, ref } = await prepara();
    const m = await monta({ finto, logger: log.logger });
    const r = await nota(m, ref, { motivo: 'cliente_sbagliato', nota: NOTA_LIBERA });
    expect(r.statusCode, r.body).toBe(200);
    const db = await tuttoIlDb();
    const altro = JSON.stringify(m.notif.lista) + log.righe.join('');
    for (const s of [...SENSIBILI, 'cliente_sbagliato', MOTIVI_NOTA.find((x) => x[0] === 'cliente_sbagliato')![1]]) {
      expect(db, s).not.toContain(s);
      expect(altro, s).not.toContain(s);
    }
    expect(log.righe.join('')).toContain('nota_credito_emessa');
    const [, v] = taskDiNota(finto)[0]!;
    expect(v.t?.descrizione).toContain(NOTA_LIBERA);
    await m.app.close();
  });

  it('la risposta non porta dati del cliente e non si mette in cache', async () => {
    const { finto, ref } = await prepara();
    const m = await monta({ finto });
    const r = await nota(m, ref);
    expect(r.headers['cache-control']).toBe('no-store');
    for (const s of SENSIBILI) expect(r.body).not.toContain(s);
    await m.app.close();
  });
});

describe('interfaccia', () => {
  it('lo script del portale ha il pulsante, la finestra e riusa i motivi dell\'annullo; senza backtick né segnaposto', () => {
    expect(NOTA_CREDITO).toContain('function nc_emetti');
    expect(NOTA_CREDITO).toContain('function nc_blocco');
    expect(NOTA_CREDITO).toContain('Emetti nota di credito');
    expect(NOTA_CREDITO).toContain('piattaforma del commercialista');
    expect(NOTA_CREDITO).toContain('otp_richiesto');
    expect(NOTA_CREDITO).toContain('nota_gia_emessa');
    expect(NOTA_CREDITO).not.toMatch(/`|\$\{/);
    expect(NOTA_CREDITO).not.toMatch(/style\s*=/);
  });
});

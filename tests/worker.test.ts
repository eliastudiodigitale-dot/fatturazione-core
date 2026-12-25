// Test 6, 7, 8 (SPEC 11): ClickUp giù, processo interrotto a metà lotto, task eliminata. Più riconciliazione.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { transitoProcesso } from '../src/transito.js';
import { mezzanotteRoma } from '../src/api-crm.js';
import type { Documento } from '../src/documenti.js';
import { FONTI_INTERNE, giroWorker, taskDaDocumento, type DepsWorker } from '../src/worker.js';
import { riconcilia } from '../src/riconciliazione.js';
import { LOCK_CLICKUP } from '../src/db.js';
import { ClickUpFinto, admin, cfgTest, logMuto, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

function deps(api: ClickUpFinto): DepsWorker & { notif: ReturnType<typeof notificheFinte> } {
  return { pool, api, cfg: cfgTest().clickup!, log: logMuto, notif: notificheFinte() };
}
async function riservaN(n: number) {
  for (let i = 1; i <= n; i++) {
    const righe = [{ descrizione: 'r', importo: 10 }];
    await riservaTest(pool, {
      ref: `p${i}|fattura|unica`,
      tipo: 'fattura',
      fonte: 'clickup',
      business: 'b',
      payload: { righe, dati_fonte: { clickup: { task_progetto_id: `p${i}`, campo_relationship_id: 'campo-rel' } } },
    });
    // Come la rotta POST /v1/documenti: cliente e righe passano in RAM cifrata, non nel DB (#81).
    transitoProcesso.metti(`p${i}|fattura|unica`, { cliente: { nome: `C${i}` }, righe });
  }
}
const stati = async () => (await admin.query('SELECT numero, stato, clickup_task_id FROM documenti ORDER BY numero')).rows;
const contatore = async () => (await admin.query('SELECT ultimo FROM contatori')).rows[0]?.ultimo;

describe('worker ClickUp', () => {
  it('crea le task con numero definitivo e relationship al progetto', async () => {
    await riservaN(3);
    const api = new ClickUpFinto();
    expect(await giroWorker(deps(api), FONTI_INTERNE)).toEqual({ creati: 3 });
    expect((await stati()).every((s) => s.stato === 'creato' && s.clickup_task_id)).toBe(true);
    const t = [...api.task.values()];
    expect(t.map((x) => x.chiave)).toEqual(['fattura|' + new Date().getFullYear() + '|1', 'fattura|' + new Date().getFullYear() + '|2', 'fattura|' + new Date().getFullYear() + '|3']);
    expect(t[0]!.collegati).toEqual(['p1']);
    expect(t[0]!.t!.nome).toMatch(/^Fattura 1\/\d{4} - C1$/);
  });

  it('6. ClickUp giù: restano riservato; poi il worker riprende senza duplicare né consumare numeri', async () => {
    await riservaN(3);
    const api = new ClickUpFinto();
    api.giu = true;
    expect(await giroWorker(deps(api), FONTI_INTERNE)).toEqual({ creati: 0 });
    expect((await stati()).every((s) => s.stato === 'riservato')).toBe(true);
    api.giu = false;
    expect(await giroWorker(deps(api), FONTI_INTERNE)).toEqual({ creati: 3 });
    expect(api.task.size).toBe(3);
    expect(await contatore()).toBe(3);
  });

  it('7. processo interrotto dopo la creazione: nessun doppione, nessun buco', async () => {
    await riservaN(3);
    const api = new ClickUpFinto();
    api.crashDopoCreazione = true; // la task 1 viene creata ma la conferma si perde
    await giroWorker(deps(api), FONTI_INTERNE);
    expect(api.task.size).toBe(1);
    expect((await stati())[0]!.stato).toBe('riservato');
    await giroWorker(deps(api), FONTI_INTERNE);
    expect(api.task.size).toBe(3);
    expect((await stati()).map((s) => s.stato)).toEqual(['creato', 'creato', 'creato']);
    expect(await contatore()).toBe(3);
  });

  it('7b. lock: un solo worker alla volta, e il lock cade con la connessione', async () => {
    await riservaN(1);
    const api = new ClickUpFinto();
    const altro = new pg.Client({ ...cfgTest().pg, ssl: false });
    await altro.connect();
    await altro.query('SELECT pg_advisory_lock($1)', [LOCK_CLICKUP]);
    expect(await giroWorker(deps(api), FONTI_INTERNE)).toBe('occupato');
    await altro.end(); // "pod ucciso": la connessione cade, il lock con lei
    expect(await giroWorker(deps(api), FONTI_INTERNE)).toEqual({ creati: 1 });
  });

  it('8. task eliminata: la riconciliazione la rigenera con lo stesso numero', async () => {
    await riservaN(2);
    const api = new ClickUpFinto();
    await giroWorker(deps(api), FONTI_INTERNE);
    const vecchia = (await stati())[0]!.clickup_task_id;
    api.task.delete(vecchia);
    const d = deps(api);
    const r = await riconcilia({ pool, notif: d.notif, log: logMuto, riservatoMaxOre: 24, clickup: d });
    expect(r.rigenerate).toEqual(['p1|fattura|unica']);
    const s = await stati();
    expect(s[0]!.numero).toBe(1);
    expect(s[0]!.clickup_task_id).not.toBe(vecchia);
    expect(api.task.get(s[0]!.clickup_task_id)!.chiave).toMatch(/\|1$/);
    expect(await contatore()).toBe(2);
    // I dati del cliente non c'erano più (task creata, archivio svuotato): task minima e un'anomalia, mai un numero nuovo (#81).
    expect(d.notif.lista.map((n) => n.codice)).toContain('documento_task_minima');
    expect(api.task.get(s[0]!.clickup_task_id)!.t!.nome).toMatch(/^Fattura 1\/\d{4}$/);
    const st = await admin.query(`SELECT dettaglio FROM storico WHERE da_stato = 'creato' AND a_stato = 'creato'`);
    expect(st.rows[0].dettaglio.rigenerata).toBe(true);
  });

  it('riconciliazione: conferma persa allineata, doppioni e orfane segnalati, mai numeri toccati', async () => {
    await riservaN(2);
    const api = new ClickUpFinto();
    api.crashDopoCreazione = true;
    await giroWorker(deps(api), FONTI_INTERNE); // task 1 creata, documento ancora riservato
    const anno = new Date().getFullYear();
    await api.creaTask('lista-fatture', { nome: 'x', descrizione: '', campi: [{ id: 'campo-chiave', value: `fattura|${anno}|9` }] });
    await api.creaTask('lista-fatture', { nome: 'y', descrizione: '', campi: [{ id: 'campo-chiave', value: `fattura|${anno}|9` }] });
    const d = deps(api);
    const r = await riconcilia({ pool, notif: d.notif, log: logMuto, riservatoMaxOre: 24, clickup: d });
    expect(r.allineati).toEqual(['p1|fattura|unica']);
    expect(r.taskDoppie).toHaveLength(1);
    expect(r.taskOrfane).toEqual([`fattura|${anno}|9`]);
    expect(r.buchi).toEqual([]);
    expect(d.notif.lista.map((n) => n.codice)).toContain('riconciliazione');
    expect(await contatore()).toBe(2);
  });
});

describe('worker ClickUp: campi della numerazione configurati (#192)', () => {
  it('campo del numero non piu in lista: nessuna task, avviso e documento ancora riservato', async () => {
    await riservaN(1);
    const api = new ClickUpFinto();
    const d = deps(api);
    d.cfg = { ...d.cfg, campi: { ...d.cfg.campi, numero: { ...d.cfg.campi.numero, fattura: 'campo-sparito' } } };
    expect(await giroWorker(d, FONTI_INTERNE)).toEqual({ creati: 0 });
    expect(api.task.size).toBe(0);
    expect((await stati())[0]!.stato).toBe('riservato');
  });
});

describe('d-incasso delle task di Stripe e GoCardless', () => {
  const campi = { ...cfgTest().clickup!.campi, dataIncasso: 'campo-incasso', dataDocumento: 'campo-doc' };
  const doc = (fonte: string, data_pagamento: Date | string | null): Documento =>
    ({ ref: 'x', tipo: 'fattura', anno: 2030, numero: 1, fonte, totale: '10.00', business: null, payload: {}, data_riserva: new Date('2030-03-01T10:00:00Z'), data_pagamento }) as unknown as Documento;
  const valore = (d: Documento, id: string) => taskDaDocumento(d, { campi } as unknown as DepsWorker['cfg']).campi.find((c) => c.id === id)?.value;

  it.each(['stripe', 'gocardless'])('%s: è il giorno di data_pagamento, non quello della riserva', (fonte) => {
    // Come la legge pg (Date a mezzanotte locale) e come testo.
    for (const g of [new Date(2030, 2, 5), '2030-03-05']) expect(valore(doc(fonte, g), 'campo-incasso')).toBe(mezzanotteRoma('2030-03-05').getTime());
    expect(valore(doc(fonte, '2030-03-05'), 'campo-doc')).toBe(Date.parse('2030-03-01T10:00:00Z'));
  });

  it('senza data_pagamento resta la data del documento', () => {
    expect(valore(doc('stripe', null), 'campo-incasso')).toBe(Date.parse('2030-03-01T10:00:00Z'));
  });
});

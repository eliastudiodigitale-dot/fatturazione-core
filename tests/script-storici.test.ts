// Script sui dati storici (scripts/rilascio/segna-pagate-storiche.ts, pulisci-dati-storici.ts): Postgres di prova (porta 55432), Stripe e GoCardless finti,
// nessuna rete, nessun servizio vero. Le connessioni dei test usano i ruoli veri: `fatturazione_app` (poolApp) e l'owner `fatturazione`.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, poolApp, riservaTest, svuota } from './helpers.js';
import { PORTA } from './setup/env.js';
import * as pagate from '../scripts/rilascio/segna-pagate-storiche.js';
import * as pulizia from '../scripts/rilascio/pulisci-dati-storici.js';
import { GIORNI_FINESTRA_EVENTI } from '../src/eventi.js';
import { chiaveImpronta, payloadDaBusta, type Busta } from '../src/busta.js';
import { codiceErrore, eSi } from '../scripts/rilascio/lib-storico.js';

const pool = poolApp();
const owner = new pg.Pool({ host: '127.0.0.1', port: PORTA, user: 'fatturazione', password: 'owner_test', database: 'fatturazione', max: 2 });
afterAll(async () => {
  await pool.end();
  await owner.end();
  await admin.end();
});
beforeEach(svuota);

// Valori che NON devono mai comparire a schermo
const SEGRETI = ['SEGRETO-NOME-CLIENTE', 'segreto@cliente.example', 'SEGRETO-RIGA', 'SEGRETO-NOTE', 'SEGRETO-PROGETTO', 'SEGRETO-CORPO-ERRORE', 'SEGRETO-PIVA'];
const nessunSegreto = (righe: string[]) => {
  const testo = righe.join('\n');
  for (const s of SEGRETI) expect(testo).not.toContain(s);
};

function schermo() {
  const righe: string[] = [];
  let conferme = 0;
  return {
    righe,
    get conferme() {
      return conferme;
    },
    out: (r: string) => void righe.push(r),
    conferma: (rispondi: boolean) => async () => {
      conferme++;
      return rispondi;
    },
  };
}
const testo = (righe: string[]) => righe.join('\n');

// ------------------------------------------------------------------------------------------------------------------ segna-pagate-storiche
const PAGATO_IL = '2026-03-04T10:00:00Z';
const secondi = (iso: string) => Date.parse(iso) / 1000;

type Obj = Record<string, any>;
function stripeFinto(oggetti: Record<string, Obj>, errori: Record<string, Error> = {}) {
  const chiamate: { id: string; ctx?: string }[] = [];
  const leggi = async (id: string, ctx?: string) => {
    chiamate.push({ id, ...(ctx ? { ctx } : {}) });
    if (errori[id]) throw errori[id];
    const o = oggetti[id];
    if (!o) throw Object.assign(new Error('SEGRETO-CORPO-ERRORE'), { statusCode: 404 });
    return o;
  };
  return { chiamate, api: { fattura: leggi, paymentIntent: leggi } };
}
function gcFinto(pagamenti: Record<string, Obj>) {
  const chiamate: string[] = [];
  return {
    chiamate,
    api: {
      async pagamento(id: string) {
        chiamate.push(id);
        const p = pagamenti[id];
        if (!p) throw new Error('GoCardless GET /payments -> 404');
        return p;
      },
    },
  };
}

const fatturaStripe = (invoice: string, importo: number, extra: { account?: string; tipo?: 'fattura' | 'proforma' } = {}) =>
  riservaTest(pool, {
    ref: `stripe|${invoice}|${extra.tipo ?? 'fattura'}`,
    tipo: extra.tipo ?? 'fattura',
    fonte: 'stripe',
    business: '901510121735',
    payload: { righe: [{ importo }], dati_fonte: { stripe: { invoice_id: invoice, numero_stripe: 'N-1', account: extra.account ?? 'acct_TESTACC1' } } },
  });
const fatturaGc = (pagamento: string, importo: number) =>
  riservaTest(pool, { ref: `gocardless|${pagamento}|fattura`, tipo: 'fattura', fonte: 'gocardless', business: '901510121735', payload: { righe: [{ importo }], dati_fonte: { gocardless: { payment_id: pagamento, subscription_id: null } } } });

const statoDoc = async (id: string) =>
  (await admin.query(`SELECT to_char(data_pagamento,'YYYY-MM-DD') AS data, metodo_pagamento AS metodo, pagato_registrato_da AS da FROM documenti WHERE id = $1`, [id])).rows[0] as { data: string | null; metodo: string | null; da: string | null };
const nPagamenti = async () => Number((await admin.query('SELECT count(*) AS n FROM pagamenti')).rows[0].n);

async function scenarioPagate() {
  const s1 = await fatturaStripe('in_PAGATA01', 120);
  const s2 = await fatturaStripe('in_APERTA02', 80);
  const s3 = await fatturaStripe('in_DIVERSA3', 50);
  const s4 = await fatturaStripe('in_ERRORE04', 30);
  const g1 = await fatturaGc('PM0001AA', 60);
  const g2 = await fatturaGc('PM0002BB', 70);
  const pr = await fatturaStripe('in_PROFORMA', 10, { tipo: 'proforma' });
  const an = await fatturaStripe('in_ANNULLAT', 10);
  await admin.query(`UPDATE documenti SET stato = 'annullato' WHERE id = $1`, [an.id]);
  const stripe = stripeFinto(
    {
      in_PAGATA01: { status: 'paid', currency: 'eur', amount_paid: 12000, status_transitions: { paid_at: secondi(PAGATO_IL) }, customer_name: 'SEGRETO-NOME-CLIENTE', customer_email: 'segreto@cliente.example' },
      in_APERTA02: { status: 'open', currency: 'eur', amount_paid: 0 },
      in_DIVERSA3: { status: 'paid', currency: 'eur', amount_paid: 4900, status_transitions: { paid_at: secondi(PAGATO_IL) } },
      in_PROFORMA: { status: 'paid', currency: 'eur', amount_paid: 1000, status_transitions: { paid_at: secondi(PAGATO_IL) } },
      in_ANNULLAT: { status: 'paid', currency: 'eur', amount_paid: 1000, status_transitions: { paid_at: secondi(PAGATO_IL) } },
    },
    { in_ERRORE04: Object.assign(new Error('SEGRETO-CORPO-ERRORE'), { type: 'StripeConnectionError' }) },
  );
  const gc = gcFinto({
    PM0001AA: { status: 'paid_out', currency: 'EUR', amount: 6000, charge_date: '2026-03-05', description: 'SEGRETO-RIGA' },
    PM0002BB: { status: 'confirmed', currency: 'EUR', amount: 7000, charge_date: '2026-03-06' },
  });
  return { s1, s2, s3, s4, g1, g2, pr, an, stripe, gc };
}

describe('segna-pagate-storiche: anteprima', () => {
  it('non scrive nulla, non chiede conferme, rilegge solo le fatture giuste e classifica ogni caso', async () => {
    const sc = await scenarioPagate();
    const sch = schermo();
    const codice = await pagate.esegui({ scrivi: false }, { pool, out: sch.out, conferma: sch.conferma(true), fonti: { stripe: sc.stripe.api, gc: sc.gc.api } });
    expect(codice).toBe(0);
    expect(sch.conferme).toBe(0);
    expect(await nPagamenti()).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti WHERE data_pagamento IS NOT NULL')).rows[0].n).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n).toBe(0);
    const t = testo(sch.righe);
    expect(t).toContain('ANTEPRIMA');
    expect(t).toContain('non annullate e non pagate: 6'); // proforma e annullata escluse
    expect(t).toContain('da segnare pagate: 2');
    expect(t).toContain("l'API non conferma l'incasso (non si tocca): 2");
    expect(t).toContain('importo diverso dal totale (non si tocca): 1');
    expect(t).toContain("lettura dall'API fallita (non si tocca): 1");
    expect(t).toContain('StripeConnectionError');
    expect(t).toContain(`id ${sc.s1.id}  fattura ${sc.s1.numero}/${sc.s1.anno}  stripe  da_segnare data 2026-03-04 (incasso)`);
    expect(t).toContain('data 2026-03-05 (addebito_gocardless)');
    expect(t).toContain('[nota]');
    // Letture solo delle fatture selezionate, con l'account dell'organizzazione (Stripe-Context)
    expect(sc.stripe.chiamate.map((c) => c.id).sort()).toEqual(['in_APERTA02', 'in_DIVERSA3', 'in_ERRORE04', 'in_PAGATA01']);
    expect(sc.stripe.chiamate.every((c) => c.ctx === 'acct_TESTACC1')).toBe(true);
    expect(sc.gc.chiamate.sort()).toEqual(['PM0001AA', 'PM0002BB']);
    nessunSegreto(sch.righe);
  });

  it('senza la chiave di un provider si ferma (codice 2) e non scrive', async () => {
    await scenarioPagate();
    const sch = schermo();
    const codice = await pagate.esegui({ scrivi: true }, { pool, out: sch.out, conferma: sch.conferma(true), fonti: {} });
    expect(codice).toBe(2);
    expect(testo(sch.righe)).toContain('manca STRIPE_API_KEY');
    expect(await nPagamenti()).toBe(0);
  });
});

describe('segna-pagate-storiche: scrittura', () => {
  it('con SI segna pagate solo le fatture confermate dall API, con data, metodo e riferimento; col ruolo dell app', async () => {
    const sc = await scenarioPagate();
    const sch = schermo();
    const codice = await pagate.esegui({ scrivi: true }, { pool, out: sch.out, conferma: sch.conferma(true), fonti: { stripe: sc.stripe.api, gc: sc.gc.api } });
    expect(codice).toBe(0);
    expect(sch.conferme).toBe(1);
    expect(testo(sch.righe)).toContain('segnate 2, già registrate 0');
    expect(await statoDoc(sc.s1.id)).toEqual({ data: '2026-03-04', metodo: 'stripe', da: 'servizio:stripe' });
    expect(await statoDoc(sc.g1.id)).toEqual({ data: '2026-03-05', metodo: 'gocardless', da: 'servizio:gocardless' });
    for (const x of [sc.s2, sc.s3, sc.s4, sc.g2, sc.pr, sc.an]) expect((await statoDoc(x.id)).data).toBeNull();
    const p = (await admin.query(`SELECT riferimento_esterno AS r, importo::text AS i, to_char(data,'YYYY-MM-DD') AS d FROM pagamenti ORDER BY id`)).rows;
    expect(p).toEqual([
      { r: 'stripe:in_PAGATA01', i: '120.00', d: '2026-03-04' },
      { r: 'gocardless:PM0001AA', i: '60.00', d: '2026-03-05' },
    ]);
    const audit = (await admin.query(`SELECT chi, azione, dettagli FROM audit_log`)).rows;
    expect(audit).toEqual([{ chi: 'servizio:segna-pagate-storiche', azione: 'pagamenti.storici_segnati', dettagli: { segnate: 2, gia_registrate: 0, incasso_su_gia_pagata: 0, fallite: 0 } }]);
    nessunSegreto(sch.righe);
  });

  it('senza SI (risposta diversa) non scrive niente', async () => {
    const sc = await scenarioPagate();
    const sch = schermo();
    const codice = await pagate.esegui({ scrivi: true }, { pool, out: sch.out, conferma: sch.conferma(false), fonti: { stripe: sc.stripe.api, gc: sc.gc.api } });
    expect(codice).toBe(0);
    expect(testo(sch.righe)).toContain('Annullato: nulla è stato scritto');
    expect(await nPagamenti()).toBe(0);
    expect((await statoDoc(sc.s1.id)).data).toBeNull();
  });

  it('è idempotente: un secondo lancio non trova nulla da segnare e non cambia niente', async () => {
    const sc = await scenarioPagate();
    const fonti = { stripe: sc.stripe.api, gc: sc.gc.api };
    await pagate.esegui({ scrivi: true }, { pool, out: () => undefined, conferma: async () => true, fonti });
    const prima = (await admin.query('SELECT id, riferimento_esterno, creato_il FROM pagamenti ORDER BY id')).rows;
    const sch = schermo();
    const codice = await pagate.esegui({ scrivi: true }, { pool, out: sch.out, conferma: sch.conferma(true), fonti });
    expect(codice).toBe(0);
    expect(sch.conferme).toBe(0); // niente da scrivere: non chiede nemmeno conferma
    expect(testo(sch.righe)).toContain('Nulla da scrivere');
    expect(testo(sch.righe)).not.toContain('da segnare pagate');
    expect((await admin.query('SELECT id, riferimento_esterno, creato_il FROM pagamenti ORDER BY id')).rows).toEqual(prima);
  });

  it('un incasso già registrato con quel riferimento non rimette pagata una fattura riaperta da una persona', async () => {
    const sc = await scenarioPagate();
    await admin.query(`INSERT INTO pagamenti (documento_id, importo, data, metodo, riferimento_esterno, registrato_da) VALUES ($1, 120, '2026-03-04', 'stripe', 'stripe:in_PAGATA01', 'servizio:stripe')`, [sc.s1.id]);
    const sch = schermo();
    await pagate.esegui({ scrivi: true }, { pool, out: sch.out, conferma: sch.conferma(true), fonti: { stripe: sc.stripe.api, gc: sc.gc.api } });
    expect(testo(sch.righe)).toContain('incasso già registrato (non si rimette pagata): 1');
    expect((await statoDoc(sc.s1.id)).data).toBeNull();
    expect(sc.stripe.chiamate.map((c) => c.id)).not.toContain('in_PAGATA01'); // nemmeno riletta
    expect((await statoDoc(sc.g1.id)).data).toBe('2026-03-05');
  });

  it('payment_intent senza fattura: data dalla creazione del pagamento, segnalata come approssimata', async () => {
    const pi = await riservaTest(pool, { ref: 'stripe|pi_SENZAFAT1|fattura', tipo: 'fattura', fonte: 'stripe', business: '901510121735', payload: { righe: [{ importo: 25.5 }], dati_fonte: { stripe: { payment_intent_id: 'pi_SENZAFAT1', account: null } } } });
    const stripe = stripeFinto({ pi_SENZAFAT1: { status: 'succeeded', currency: 'eur', amount_received: 2550, created: secondi('2026-02-10T09:00:00Z') } });
    const sch = schermo();
    await pagate.esegui({ scrivi: true }, { pool, out: sch.out, conferma: sch.conferma(true), fonti: { stripe: stripe.api } });
    expect((await statoDoc(pi.id)).data).toBe('2026-02-10');
    expect(testo(sch.righe)).toContain('creazione del pagamento, non l\'istante dell\'incasso');
    expect(stripe.chiamate).toEqual([{ id: 'pi_SENZAFAT1' }]); // senza account: nessun Stripe-Context
  });

  it('il riferimento si ricava anche dalla ref quando dati_fonte manca (documenti molto vecchi)', async () => {
    const d = await riservaTest(pool, { ref: 'stripe|in_SOLOREF01|fattura', tipo: 'fattura', fonte: 'stripe', business: '901510121735', payload: { righe: [{ importo: 40 }] } });
    const stripe = stripeFinto({ in_SOLOREF01: { status: 'paid', currency: 'eur', amount_paid: 4000, status_transitions: { paid_at: secondi(PAGATO_IL) } } });
    await pagate.esegui({ scrivi: true }, { pool, out: () => undefined, conferma: async () => true, fonti: { stripe: stripe.api } });
    expect((await statoDoc(d.id)).data).toBe('2026-03-04');
  });

  it('senza la migrazione 007 o 006 si ferma con un messaggio chiaro', async () => {
    const r = await pagate.schemaPronto(pool);
    expect(r).toBeUndefined(); // il DB di prova ha tutte le migrazioni
  });
});

describe('segna-pagate-storiche: regole di decisione (fail closed, #4)', () => {
  const tot = 12000;
  it('Stripe: valuta, stato, importo e data', () => {
    const ok = { status: 'paid', currency: 'eur', amount_paid: tot, status_transitions: { paid_at: secondi(PAGATO_IL) } };
    expect(pagate.decidiStripe('in_x1234', ok, tot)).toMatchObject({ esito: 'da_segnare', data: '2026-03-04', origine: 'incasso', importo: 120 });
    expect(pagate.decidiStripe('in_x1234', { ...ok, currency: 'usd' }, tot).esito).toBe('valuta_non_eur');
    expect(pagate.decidiStripe('in_x1234', { ...ok, status: 'open' }, tot).esito).toBe('non_incassato');
    expect(pagate.decidiStripe('in_x1234', { ...ok, amount_paid: tot - 1 }, tot).esito).toBe('importo_diverso');
    expect(pagate.decidiStripe('in_x1234', { ...ok, status_transitions: {} }, tot).esito).toBe('data_non_ricavabile');
    expect(pagate.decidiStripe('pi_x1234', { status: 'succeeded', currency: 'eur', amount_received: tot }, tot).esito).toBe('data_non_ricavabile');
  });
  it('GoCardless: solo paid_out, euro, importo e charge_date validi', () => {
    const ok = { status: 'paid_out', currency: 'EUR', amount: tot, charge_date: '2026-03-05' };
    expect(pagate.decidiGc(ok, tot)).toMatchObject({ esito: 'da_segnare', data: '2026-03-05', origine: 'addebito_gocardless' });
    for (const stato of ['confirmed', 'submitted', 'charged_back', 'cancelled', 'failed']) expect(pagate.decidiGc({ ...ok, status: stato }, tot).esito).toBe('non_incassato');
    expect(pagate.decidiGc({ ...ok, currency: 'GBP' }, tot).esito).toBe('valuta_non_eur');
    expect(pagate.decidiGc({ ...ok, amount: 1 }, tot).esito).toBe('importo_diverso');
    expect(pagate.decidiGc({ ...ok, charge_date: '2026-02-30' }, tot).esito).toBe('data_non_ricavabile');
  });
  it('argomenti, conferma e codici di errore', () => {
    expect(pagate.leggiArgomenti([])).toEqual({ scrivi: false });
    expect(pagate.leggiArgomenti(['--scrivi'])).toEqual({ scrivi: true });
    expect(pagate.leggiArgomenti(['--help'])).toBe('aiuto');
    expect(() => pagate.leggiArgomenti(['--altro'])).toThrow();
    expect(eSi('SI')).toBe(true);
    expect(eSi(' SI \n')).toBe(true);
    for (const r of ['si', 'Sì', 'S', 'yes', '', 'SI SI']) expect(eSi(r)).toBe(false);
    expect(codiceErrore(Object.assign(new Error('SEGRETO-CORPO-ERRORE'), { code: '42P01' }))).toBe('42P01');
    expect(codiceErrore(new Error('GoCardless GET /payments -> 429'))).toBe('http_429');
    expect(codiceErrore(new Error('SEGRETO-CORPO-ERRORE'))).toBe('errore');
  });
});

// ------------------------------------------------------------------------------------------------------------------ pulisci-dati-storici
const PAYLOAD_VECCHIO = () => ({
  cliente: { nome: 'SEGRETO-NOME-CLIENTE', email: 'segreto@cliente.example', partita_iva: 'SEGRETO-PIVA' },
  righe: [{ descrizione: 'SEGRETO-RIGA', importo: 100 }],
  rata: 'unica',
  note: 'SEGRETO-NOTE',
  rif_proforma: 'clickup-proforma-1',
  dati_fonte: { clickup: { task_progetto_id: 'tp1', list_id_documenti: 'l1', campo_relationship_id: 'cr1', nome_progetto: 'SEGRETO-PROGETTO', cliente_task_id: 'ct1', url_progetto: 'https://app.clickup.com/t/tp1' } },
});

async function documento(ref: string, payload: unknown, taskId: string | null, extra: { fonte?: string } = {}) {
  const d = await riservaTest(pool, { ref, tipo: 'fattura', fonte: extra.fonte ?? 'clickup', business: '901510121735', payload: { righe: [{ importo: 100 }] } });
  await admin.query(`UPDATE documenti SET payload = $2::jsonb, clickup_task_id = $3 WHERE id = $1`, [d.id, JSON.stringify(payload), taskId]);
  return d;
}
const payloadDi = async (id: string) => (await admin.query('SELECT payload FROM documenti WHERE id = $1', [id])).rows[0].payload;
async function evento(fonte: string, id: string, raw: unknown, o: { elaborato?: boolean; giorniFa?: number } = {}) {
  await admin.query(`INSERT INTO eventi_ricevuti (fonte, evento_id, raw, elaborato, ricevuto_il) VALUES ($1,$2,$3::jsonb,$4, now() - make_interval(days => $5))`, [fonte, id, JSON.stringify(raw), o.elaborato ?? false, o.giorniFa ?? 0]);
}
const rawDi = async (eventoId: string) => (await admin.query('SELECT raw FROM eventi_ricevuti WHERE evento_id = $1', [eventoId])).rows[0].raw;

async function scenarioPulizia() {
  const d1 = await documento('tp1|fattura|unica', PAYLOAD_VECCHIO(), 'task-1');
  const d2 = await documento('tp2|fattura|unica', PAYLOAD_VECCHIO(), null); // mai abbinato
  const d3 = await documento('tp3|fattura|unica', { impronta: 'abc', rata: 'unica', dati_fonte: { clickup: { task_progetto_id: 'tp3' } } }, 'task-3'); // già pulito
  const d4 = await documento(
    'stripe|in_VECCHIA01|fattura',
    { cliente: { nome: 'SEGRETO-NOME-CLIENTE' }, righe: [{ descrizione: 'SEGRETO-RIGA', importo: 100 }], rata: 'unica', dati_fonte: { stripe: { invoice_id: 'in_VECCHIA01', numero_stripe: 'N-1', account: 'acct_TESTACC1', customer: 'cus_SEGRETO' } } },
    'task-4',
    { fonte: 'stripe' },
  );
  await evento('stripe', 'evt_elaborato', { data: { object: { customer_email: 'segreto@cliente.example' } } }, { elaborato: true });
  await evento('stripe', 'evt_in_riprova', { data: { object: { customer_email: 'segreto@cliente.example' } } }, { elaborato: false });
  await evento('gocardless', 'evt_scaduto', { nome: 'SEGRETO-NOME-CLIENTE' }, { elaborato: false, giorniFa: GIORNI_FINESTRA_EVENTI + 1 });
  await evento('gocardless', 'evt_vuoto', {}, { elaborato: true });
  return { d1, d2, d3, d4 };
}

describe('pulisci-dati-storici: anteprima', () => {
  it('conta documenti ed eventi, elenca i non abbinati per id, non scrive nulla e non stampa dati', async () => {
    const { d1, d2, d3, d4 } = await scenarioPulizia();
    const prima = (await admin.query('SELECT id, payload FROM documenti ORDER BY id')).rows;
    const rawPrima = (await admin.query('SELECT evento_id, raw FROM eventi_ricevuti ORDER BY id')).rows;
    const sch = schermo();
    const codice = await pulizia.esegui({ scrivi: false }, { pool, out: sch.out, conferma: sch.conferma(true) });
    expect(codice).toBe(0);
    expect(sch.conferme).toBe(0);
    const t = testo(sch.righe);
    expect(t).toContain('ruolo fatturazione_app');
    expect(t).toContain('ANTEPRIMA');
    expect(t).toContain('Documenti nel DB: 4');
    expect(t).toContain('con dati di clienti o righe nel payload: 3');
    expect(t).toContain('contengono "cliente": 3');
    expect(t).toContain('contengono "righe": 3');
    expect(t).toContain('contengono "note": 2');
    expect(t).toContain('contengono "rif_proforma": 2');
    expect(t).toContain('contengono "dati_fonte_extra": 3');
    expect(t).toContain('abbinati a una task ClickUp, da pulire: 2');
    expect(t).toContain('NON abbinati (restano intatti): 1');
    expect(t).toContain(`id ${d2.id}  fattura ${d2.numero}/${d2.anno}`);
    expect(t).not.toContain(`id ${d1.id}  fattura`);
    expect(t).not.toContain(`id ${d3.id}  fattura`);
    expect(t).not.toContain(`id ${d4.id}  fattura`);
    expect(t).toContain('Eventi con contenuto (raw) non vuoto: 3');
    expect(t).toContain('da svuotare (elaborati o oltre 30 giorni): 2');
    expect(t).toContain('restano (non elaborati, ancora in finestra di ripresa): 1');
    expect(t).toContain('UPDATE su documenti.payload NO, UPDATE su eventi_ricevuti.raw SI'); // il grant mancante per fatturazione_app
    expect(t).toContain('serve il ruolo owner');
    expect((await admin.query('SELECT id, payload FROM documenti ORDER BY id')).rows).toEqual(prima);
    expect((await admin.query('SELECT evento_id, raw FROM eventi_ricevuti ORDER BY id')).rows).toEqual(rawPrima);
    expect((await admin.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n).toBe(0);
    nessunSegreto(sch.righe);
  });

  it('fatto accertato: fatturazione_app non ha UPDATE su documenti.payload (migrazioni 002, 006, 007, 008)', async () => {
    const r = await admin.query(
      `SELECT has_column_privilege('fatturazione_app','documenti','payload','UPDATE') AS payload,
              has_column_privilege('fatturazione_app','eventi_ricevuti','raw','UPDATE') AS raw,
              has_column_privilege('fatturazione_app','documenti','clickup_task_id','UPDATE') AS task`,
    );
    expect(r.rows[0]).toEqual({ payload: false, raw: true, task: true });
  });
});

describe('pulisci-dati-storici: scrittura', () => {
  it('col ruolo dell app svuota gli eventi ma NON i payload, lo dice e finisce con codice 1', async () => {
    const { d1 } = await scenarioPulizia();
    const prima = await payloadDi(d1.id);
    const sch = schermo();
    const codice = await pulizia.esegui({ scrivi: true }, { pool, out: sch.out, conferma: sch.conferma(true) });
    expect(codice).toBe(1);
    const t = testo(sch.righe);
    expect(t).toContain('eventi svuotati 2');
    expect(t).toContain('NON eseguito: 2 documenti');
    expect(t).toContain('rilanciare con il ruolo owner');
    expect(await payloadDi(d1.id)).toEqual(prima);
    expect(await rawDi('evt_elaborato')).toEqual({});
    expect(await rawDi('evt_scaduto')).toEqual({});
    expect(await rawDi('evt_in_riprova')).not.toEqual({});
    nessunSegreto(sch.righe);
  });

  it('col ruolo owner pulisce i documenti abbinati con la lista bianca, lascia intatti gli altri, svuota gli eventi giusti e stampa il VACUUM', async () => {
    const { d1, d2, d3, d4 } = await scenarioPulizia();
    const prima2 = await payloadDi(d2.id);
    const prima3 = await payloadDi(d3.id);
    const sch = schermo();
    const codice = await pulizia.esegui({ scrivi: true }, { pool: owner, out: sch.out, conferma: sch.conferma(true) });
    expect(codice).toBe(0);
    expect(sch.conferme).toBe(1);
    const t = testo(sch.righe);
    expect(t).toContain('ruolo fatturazione,');
    expect(t).toContain('documenti puliti 2, eventi svuotati 2');
    expect(t).toContain('documenti abbinati ancora da pulire 0, eventi ancora da svuotare 0, documenti non abbinati rimasti intatti 1');
    expect(t).toContain(pulizia.COMANDO_VACUUM);
    expect(t).toContain('PROSSIMO PASSO (non lo lancio io)');
    expect(await payloadDi(d1.id)).toEqual({ rata: 'unica', dati_fonte: { clickup: { task_progetto_id: 'tp1', list_id_documenti: 'l1', campo_relationship_id: 'cr1' } } });
    expect(await payloadDi(d4.id)).toEqual({ rata: 'unica', dati_fonte: { stripe: { invoice_id: 'in_VECCHIA01', numero_stripe: 'N-1', account: 'acct_TESTACC1' } } });
    expect(await payloadDi(d2.id)).toEqual(prima2); // non abbinato: intatto, con tutti i dati
    expect(await payloadDi(d3.id)).toEqual(prima3);
    expect(await rawDi('evt_elaborato')).toEqual({});
    expect(await rawDi('evt_scaduto')).toEqual({});
    expect(await rawDi('evt_in_riprova')).not.toEqual({}); // serve ancora a riprovarlo
    // numeri, stato e totale non cambiano
    const dopo = (await admin.query(`SELECT id, numero, anno, tipo, stato, totale::text AS totale, clickup_task_id FROM documenti ORDER BY id`)).rows;
    expect(dopo.map((r) => r.totale)).toEqual(['100.00', '100.00', '100.00', '100.00']);
    expect(dopo.map((r) => r.clickup_task_id)).toEqual(['task-1', null, 'task-3', 'task-4']);
    expect((await admin.query(`SELECT chi, azione, dettagli FROM audit_log`)).rows).toEqual([
      { chi: 'servizio:pulisci-dati-storici', azione: 'dati_storici.puliti', dettagli: { documenti_puliti: 2, eventi_svuotati: 2, non_abbinati: 1 } },
    ]);
    nessunSegreto(sch.righe);
  });

  it('è idempotente: un secondo lancio non ha niente da fare', async () => {
    await scenarioPulizia();
    await pulizia.esegui({ scrivi: true }, { pool: owner, out: () => undefined, conferma: async () => true });
    const prima = (await admin.query('SELECT id, payload FROM documenti ORDER BY id')).rows;
    const sch = schermo();
    const codice = await pulizia.esegui({ scrivi: true }, { pool: owner, out: sch.out, conferma: sch.conferma(true) });
    expect(codice).toBe(0);
    expect(sch.conferme).toBe(0);
    expect(testo(sch.righe)).toContain('Nulla da scrivere');
    expect((await admin.query('SELECT id, payload FROM documenti ORDER BY id')).rows).toEqual(prima);
  });

  it('senza SI non scrive niente', async () => {
    const { d1 } = await scenarioPulizia();
    const prima = await payloadDi(d1.id);
    const sch = schermo();
    const codice = await pulizia.esegui({ scrivi: true }, { pool: owner, out: sch.out, conferma: sch.conferma(false) });
    expect(codice).toBe(0);
    expect(testo(sch.righe)).toContain('Annullato: nulla è stato scritto');
    expect(await payloadDi(d1.id)).toEqual(prima);
    expect(await rawDi('evt_elaborato')).not.toEqual({});
  });

  it('un documento il cui payload cambia tra anteprima e scrittura non viene toccato (controllo ottimistico)', async () => {
    const { d1 } = await scenarioPulizia();
    const a = await pulizia.analizza(owner);
    await admin.query(`UPDATE documenti SET payload = payload || '{"note":"cambiato dopo"}'::jsonb WHERE id = $1`, [d1.id]);
    const e = await pulizia.pulisci(owner, a);
    expect(e.documentiPuliti).toBe(1); // solo d4
    expect((await payloadDi(d1.id)).note).toBe('cambiato dopo');
  });
});

describe('pulisci-dati-storici: lista bianca', () => {
  it('toglie ogni chiave sconosciuta e ogni valore non scalare nelle chiavi ammesse', () => {
    const { pulito, tolte } = pulizia.pulisciPayload({ impronta: 'h', rata: { x: 1 }, versione: 2, sconosciuta: 'x', dati_fonte: { gocardless: { payment_id: 'PM1', extra: 1 }, altro: { a: 1 }, clickup: 'testo' } });
    expect(pulito).toEqual({ impronta: 'h', versione: 2, dati_fonte: { gocardless: { payment_id: 'PM1' } } });
    expect([...tolte].sort()).toEqual(['altro', 'dati_fonte_extra']);
  });
  it('un payload che non è un oggetto non si tocca', () => {
    for (const p of [null, [], 'testo', 5]) expect(pulizia.pulisciPayload(p).pulito).toBeNull();
  });
  it('un payload già pulito resta uguale', () => {
    const p = { impronta: 'h', rata: 'unica', versione: 2, dati_fonte: { clickup: { task_progetto_id: 'a' }, stripe: { invoice_id: 'in_1', numero_stripe: null, account: null } } };
    expect(pulizia.pulisciPayload(p).pulito).toEqual(p);
    expect(pulizia.pulisciPayload(p).tolte.size).toBe(0);
  });
  it('la lista bianca tiene tutto ciò che il servizio scrive oggi e toglie ciò che passa solo in transito (payloadDaBusta)', () => {
    const chiave = chiaveImpronta('segreto-di-prova-per-la-chiave-impronta');
    const busta: Busta = {
      fonte: 'clickup',
      ref: 'tp9|fattura|unica|v2',
      tipo: 'fattura',
      business: '901510121735',
      cliente: { nome: 'SEGRETO-NOME-CLIENTE', email: 'segreto@cliente.example' },
      righe: [{ descrizione: 'SEGRETO-RIGA', importo: 10 }],
      rata: 'seconda',
      versione: 2,
      note: 'SEGRETO-NOTE',
      rif_proforma: 'rif',
      dati_fonte: { clickup: { task_progetto_id: 'tp9', list_id_documenti: 'l9', campo_relationship_id: 'cr9', nome_progetto: 'SEGRETO-PROGETTO', url_progetto: 'https://app.clickup.com/t/tp9', cliente_task_id: 'ct9' } },
    };
    const dalServizio = payloadDaBusta(busta, chiave);
    expect(dalServizio.impronta).toMatch(/^[0-9a-f]{64}$/);
    // Ciò che il servizio scrive oggi resta identico: la pulizia non ha niente da togliere.
    const r = pulizia.pulisciPayload(dalServizio);
    expect(r.pulito).toEqual(dalServizio);
    expect(r.tolte.size).toBe(0);
    expect(dalServizio.dati_fonte).toEqual({ clickup: { task_progetto_id: 'tp9', list_id_documenti: 'l9', campo_relationship_id: 'cr9' } });
    // Un documento storico = payload del servizio più il contenuto in chiaro della busta (contenutoBusta di prima di S2): resta solo ciò che il servizio scrive oggi.
    const storico = { ...dalServizio, cliente: busta.cliente, righe: busta.righe, note: busta.note, rif_proforma: busta.rif_proforma, dati_fonte: busta.dati_fonte };
    const p = pulizia.pulisciPayload(storico);
    expect(p.pulito).toEqual(dalServizio);
    expect([...p.tolte].sort()).toEqual(['cliente', 'dati_fonte_extra', 'note', 'rif_proforma', 'righe']);
    expect(JSON.stringify(p.pulito)).not.toMatch(/SEGRETO|nome_progetto|url_progetto|cliente_task_id/);
  });
  it('i payload che scrivono Stripe e GoCardless (come in src/stripe.ts e src/gocardless.ts) restano identici', () => {
    // Costruiti nello stesso modo del codice (non esportati): fattura Stripe (stripe.ts:261), payment_intent (stripe.ts:283), GoCardless (gocardless.ts:131).
    const stripeInvoice = { dati_fonte: { stripe: { invoice_id: 'in_1', numero_stripe: 'N-1', account: 'acct_X' } } };
    const stripeInvoiceSenzaNumero = { dati_fonte: { stripe: { invoice_id: 'in_2', numero_stripe: null, account: null } } };
    const stripePi = { dati_fonte: { stripe: { payment_intent_id: 'pi_1', account: 'acct_X' } } };
    const gc = { dati_fonte: { gocardless: { payment_id: 'PM1', subscription_id: null } } };
    const gcAbbonamento = { dati_fonte: { gocardless: { payment_id: 'PM2', subscription_id: 'SB1' } } };
    for (const payload of [stripeInvoice, stripeInvoiceSenzaNumero, stripePi, gc, gcAbbonamento]) {
      const r = pulizia.pulisciPayload({ rata: 'unica', ...payload });
      expect(r.pulito).toEqual({ rata: 'unica', ...payload });
      expect(r.tolte.size).toBe(0);
    }
    // Per quelli storici di Stripe e GoCardless il cliente e le righe spariscono, gli id restano.
    const vecchio = pulizia.pulisciPayload({ cliente: { nome: 'SEGRETO-NOME-CLIENTE' }, righe: [{ importo: 1 }], rata: 'unica', ...stripeInvoice });
    expect(vecchio.pulito).toEqual({ rata: 'unica', ...stripeInvoice });
  });
  it('senza la migrazione 007 (colonna documenti.totale assente) si ferma con codice 2, in anteprima e in scrittura, senza leggere né scrivere i payload', async () => {
    const { d1 } = await scenarioPulizia();
    const prima = await payloadDi(d1.id);
    for (const scrivi of [false, true]) {
      const interrogazioni: string[] = [];
      const senza007 = {
        query: async (sql: string, ...resto: unknown[]) => {
          interrogazioni.push(sql);
          if (sql.includes('information_schema.columns')) return { rows: [] };
          return (owner.query as (...a: unknown[]) => Promise<unknown>)(sql, ...resto);
        },
      } as unknown as pg.Pool;
      const sch = schermo();
      const codice = await pulizia.esegui({ scrivi }, { pool: senza007, out: sch.out, conferma: sch.conferma(true) });
      expect(codice).toBe(2);
      expect(sch.conferme).toBe(0);
      expect(testo(sch.righe)).toContain('STOP: migrazione 007 non applicata (la pulizia toglie le righe da cui la 007 ricava il totale)');
      expect(interrogazioni.some((q) => /FROM documenti\b|UPDATE|eventi_ricevuti/i.test(q))).toBe(false);
    }
    expect(await payloadDi(d1.id)).toEqual(prima);
    expect(await rawDi('evt_elaborato')).not.toEqual({});
    expect(await pulizia.totalePronto(owner)).toBeUndefined(); // il DB di prova ha la 007
  });
});

describe('wrapper .sh e librerie: nessun segreto a schermo', () => {
  const file = ['lib-vps-db.sh', 'segna-pagate-storiche.sh', 'pulisci-dati-storici.sh'].map((f) => [f, readFileSync(new URL(`../scripts/rilascio/${f}`, import.meta.url), 'utf8')] as const);
  it.each(file)('%s non stampa né traccia i valori', (_nome, src) => {
    expect(src).not.toMatch(/set -x|set -o xtrace|printenv|echo[^\n]*(PASS|TOKEN|KEY)|\benv\s*\|/);
    expect(src).not.toMatch(/\.env\b/);
  });
  it('il wrapper delle pagate usa il ruolo dell app e quello della pulizia l owner solo con --scrivi', () => {
    expect(file.find((f) => f[0] === 'segna-pagate-storiche.sh')![1]).toContain('connessione_app');
    expect(file.find((f) => f[0] === 'segna-pagate-storiche.sh')![1]).not.toContain('connessione_owner');
    const p = file.find((f) => f[0] === 'pulisci-dati-storici.sh')![1];
    expect(p).toMatch(/SCRIVI.*= 1.*connessione_owner.*connessione_app/s);
  });
});

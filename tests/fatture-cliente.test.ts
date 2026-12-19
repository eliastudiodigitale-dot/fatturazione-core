// S3-D (#84, #92): il cliente dei documenti nel portale Fatturazione. Il nome in tabella, nome, P.IVA ed email nel dettaglio e il filtro per cliente
// si leggono da ClickUp (ClickUpFinto, cache in RAM) e non entrano mai nel DB, nei log o nel CSV (#59, #74). Postgres reale; nessun servizio vero.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { _perTest } from '../src/dashboard-ui.js';
import { ErroreClickUp, type CampoLista, type RelazioneCampo } from '../src/clickup.js';
import { ClickUpFinto, admin, cfgTest, costruisci, logCatturato, poolApp, riservaTest, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  // Fatture e proforme nella stessa lista, come nella struttura reale (#80).
  CLICKUP_LIST_ID_FATTURA: 'lista-doc',
  CLICKUP_LIST_ID_PROFORMA: 'lista-doc',
};
const RETI = '901510121735';
const HEY = '1201170000006998';
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const AMM_HEY = cookie(['amministrazione'], [HEY], 'amm');
const ASSISTENZA = cookie(['assistenza'], null, 'ass');

const campo = (id: string, name: string, type: string): CampoLista => ({ id, name, type, options: [] });
const CAMPO_CLIENTE = campo('cf-cliente', 'cliente-rif', 'tasks');
const CAMPI_CLIENTI = [campo('cc-azienda', 'Azienda', 'short_text'), campo('cc-piva', 'P.iva', 'short_text'), campo('cc-email', 'email lavoro', 'email')];

// Dati personali di prova: non devono comparire in DB, log o CSV.
const NOMI = ['Mario Rossi', 'Bianchi SRL', 'Verdi Spa', 'Neri Gamma'];
const DATI_SENSIBILI = ['Mario Rossi', 'Bianchi', 'Verdi', 'Neri Gamma', '01234567890', 'mario@rossi.example', 'rossi.example'];

interface Scenario {
  finto: ClickUpFinto;
  /** Documenti nel DB, per ref. */
  doc: Record<string, string>;
}

/**
 * Tre documenti con cliente (uno con il nome nella relazione, uno solo con l'id e il titolo in CLIENTI, uno con il titolo vuoto e l'Azienda),
 * uno con la relazione a una scheda che non esiste, uno senza cliente e uno senza task ClickUp; l'ultimo è di heyciar.
 */
async function scenario(o: { campoCliente?: CampoLista[]; campiClienti?: CampoLista[] } = {}): Promise<Scenario> {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set('lista-doc', o.campoCliente ?? [CAMPO_CLIENTE]);
  finto.campiPerLista.set('lista-clienti', o.campiClienti ?? CAMPI_CLIENTI);
  finto.aggiungiCrm('lista-clienti', { id: 'cli1', nome: 'Mario Rossi', campi: { 'cc-piva': 'IT01234567890', 'cc-email': 'mario@rossi.example', 'cc-azienda': 'Rossi Srl' } });
  finto.aggiungiCrm('lista-clienti', { id: 'cli2', nome: 'Bianchi SRL' });
  finto.aggiungiCrm('lista-clienti', { id: 'cli3', nome: '', campi: { 'cc-azienda': 'Verdi Spa' } });
  finto.aggiungiCrm('lista-clienti', { id: 'ref1', nome: 'Neri Gamma', parent: 'cli1' }); // referente: subtask, mai nell'elenco dei clienti
  const rel = (id: string, nome?: string): Record<string, RelazioneCampo[]> => ({ 'cf-cliente': [nome ? { id, nome } : { id }] });
  const taskDoc: [string, string, string, string, Record<string, RelazioneCampo[]>?][] = [
    ['d-nome', 'fattura', RETI, 'doc1', rel('cli1', 'Mario Rossi')],
    ['d-ripiego', 'fattura', RETI, 'doc2', rel('cli2')],
    ['d-azienda', 'proforma', RETI, 'doc3', rel('cli3')],
    ['d-sparito', 'fattura', RETI, 'doc4', rel('cli-inesistente')],
    ['d-senza', 'fattura', RETI, 'doc5', {}],
    ['d-notask', 'fattura', RETI, '', undefined],
    ['d-hey', 'fattura', HEY, 'doc7', rel('cli1', 'Mario Rossi')],
  ];
  const doc: Record<string, string> = {};
  for (const [ref, tipo, business, task, relazioni] of taskDoc) {
    const d = await riservaTest(pool, { ref, tipo: tipo as 'fattura', fonte: 'clickup', business, payload: { righe: [{ importo: 100 }] } });
    doc[ref] = d.ref;
    if (task) {
      await admin.query('UPDATE documenti SET clickup_task_id = $2 WHERE ref = $1', [ref, task]);
      finto.aggiungiCrm('lista-doc', { id: task, nome: `F-${ref}`, relazioni: relazioni ?? {} });
    }
  }
  return { finto, doc };
}

const app = (o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; logger?: unknown } = {}) =>
  costruisci({ pool, cfg: cfgTest({ ...ENV_DASH, ...o.env }), clickup: o.clickup, logger: o.logger });
type App = Awaited<ReturnType<typeof app>>['app'];
type Riga = { ref: string; cliente: string | null; clickup_task_id: string | null };
const elenco = async (a: App, query = '', h: Record<string, string> = OWNER) => {
  const r = await a.inject({ method: 'GET', url: `/dashboard/api/documenti${query}`, headers: h });
  return { stato: r.statusCode, corpo: r.json() as { documenti: Riga[]; clienti_stato: string; totale: number; errore?: string } };
};
const dettaglio = async (a: App, ref: string, h: Record<string, string> = OWNER) => {
  const r = await a.inject({ method: 'GET', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}`, headers: h });
  return { stato: r.statusCode, corpo: r.json() as { scheda_cliente: { nome: string | null; partita_iva: string | null; email: string | null } | null; cliente_stato: string } };
};
const perRef = (righe: Riga[]) => Object.fromEntries(righe.map((x) => [x.ref, x.cliente]));
/** Quante volte si è letta una lista di task: le richieste "per elenco" (le altre chiamate sono strutture dei campi). */
const contaElenchi = (finto: ClickUpFinto) => {
  const n = { elenchi: 0, task: 0 };
  const el = finto.elencaTaskCrm.bind(finto);
  const lt = finto.leggiTask.bind(finto);
  finto.elencaTaskCrm = (async (...a: Parameters<typeof el>) => (n.elenchi++, el(...a))) as typeof el;
  finto.leggiTask = (async (...a: Parameters<typeof lt>) => (n.task++, lt(...a))) as typeof lt;
  return n;
};

describe('tabella: nome del cliente', () => {
  it('dalla relazione con nome, dal ripiego sull\'elenco CLIENTI (titolo o Azienda); senza cliente o senza task "—" (null)', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await elenco(a);
    expect(r.stato).toBe(200);
    expect(r.corpo.clienti_stato).toBe('ok');
    expect(perRef(r.corpo.documenti)).toEqual({
      'd-nome': 'Mario Rossi', // dal valore della relazione
      'd-ripiego': 'Bianchi SRL', // titolo della scheda in CLIENTI
      'd-azienda': 'Verdi Spa', // titolo vuoto: campo Azienda
      'd-sparito': null, // la scheda non c'è più
      'd-senza': null,
      'd-notask': null,
      'd-hey': 'Mario Rossi',
    });
    // Ordinamento e paginazione restano nel DB: la prima pagina ha solo il numero richiesto, e arricchisce solo quelle righe.
    const pag = await elenco(a, '?limite=2&ordine=vecchi');
    expect(pag.corpo.documenti).toHaveLength(2);
    expect(pag.corpo.totale).toBe(7);
    await a.close();
  });

  it('un referente (subtask) non è un cliente per il ripiego; più collegamenti sullo stesso documento: nessun nome', async () => {
    const { finto } = await scenario();
    finto.aggiungiCrm('lista-doc', { id: 'doc8', nome: 'F-referente', relazioni: { 'cf-cliente': [{ id: 'ref1' }] } });
    finto.aggiungiCrm('lista-doc', { id: 'doc9', nome: 'F-due', relazioni: { 'cf-cliente': [{ id: 'cli1', nome: 'Mario Rossi' }, { id: 'cli2', nome: 'Bianchi SRL' }] } });
    for (const [ref, task] of [['d-ref', 'doc8'], ['d-due', 'doc9']] as const) {
      await riservaTest(pool, { ref, tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { righe: [{ importo: 5 }] } });
      await admin.query('UPDATE documenti SET clickup_task_id = $2 WHERE ref = $1', [ref, task]);
    }
    const { app: a } = await app({ clickup: finto });
    const m = perRef((await elenco(a)).corpo.documenti);
    expect(m['d-ref']).toBeNull();
    expect(m['d-due']).toBeNull();
    await a.close();
  });

  it('numero di richieste ClickUp per pagina costante (non per riga) e cache riusata alla pagina successiva', async () => {
    const misura = async (extra: number) => {
      await svuota();
      const { finto } = await scenario();
      for (let i = 0; i < extra; i++) {
        const id = `x${i}`;
        finto.aggiungiCrm('lista-doc', { id, nome: `F-${id}`, relazioni: { 'cf-cliente': [{ id: 'cli2' }] } }); // senza nome: ripiego su CLIENTI
        await riservaTest(pool, { ref: id, tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { righe: [{ importo: 1 }] } });
        await admin.query('UPDATE documenti SET clickup_task_id = $2 WHERE ref = $1', [id, id]);
      }
      const { app: a } = await app({ clickup: finto });
      const n = contaElenchi(finto);
      const prima = finto.chiamate;
      const r = await elenco(a, '?limite=200');
      expect(r.corpo.documenti.length).toBe(7 + extra);
      expect(r.corpo.documenti.filter((x) => x.cliente).length).toBeGreaterThan(extra);
      const richieste = finto.chiamate - prima;
      const elenchi = n.elenchi;
      // Seconda pagina entro il TTL: nessun elenco riletto.
      await elenco(a, '?limite=200&ordine=vecchi');
      expect(n.elenchi).toBe(elenchi);
      expect(n.task).toBe(0);
      expect(finto.perCategoria.background).toBe(0); // solo corsia interattiva: il worker non è toccato
      await a.close();
      return { richieste, elenchi };
    };
    const poche = await misura(0);
    const molte = await misura(60);
    expect(molte).toEqual(poche);
    // Documenti e clienti: due elenchi, più i campi (struttura) delle due liste (la scoperta dell'Azienda); mai uno per riga.
    expect(poche.elenchi).toBe(2);
    expect(poche.richieste).toBeLessThanOrEqual(6);
  });
});

describe('dettaglio: nome, P.IVA, email', () => {
  it('dal documento alla scheda cliente: nome, P.IVA ed email; richieste costanti e dalla cache', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const n = contaElenchi(finto);
    const prima = finto.chiamate;
    const r = await dettaglio(a, 'd-nome');
    expect(r.stato).toBe(200);
    expect(r.corpo.cliente_stato).toBe('ok');
    expect(r.corpo.scheda_cliente).toEqual({ nome: 'Mario Rossi', partita_iva: 'IT01234567890', email: 'mario@rossi.example' });
    // Task del documento, task del cliente, struttura dei campi della lista documenti e di CLIENTI.
    expect(n).toEqual({ elenchi: 0, task: 2 });
    expect(finto.chiamate - prima).toBeLessThanOrEqual(4);
    const di = finto.chiamate;
    await dettaglio(a, 'd-nome');
    expect(n.task).toBe(2); // schede già in cache
    expect(finto.chiamate - di).toBeLessThanOrEqual(2); // solo la struttura dei campi (già in cache nello strato reale)
    await a.close();
  });

  it('titolo vuoto: Azienda; documento senza cliente, con task cliente inesistente o senza task ClickUp: scheda null e stato ok', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await dettaglio(a, 'd-azienda')).corpo.scheda_cliente).toMatchObject({ nome: 'Verdi Spa', partita_iva: null, email: null });
    for (const ref of ['d-senza', 'd-sparito', 'd-notask']) {
      const r = await dettaglio(a, ref);
      expect(r.stato).toBe(200);
      expect(r.corpo).toMatchObject({ scheda_cliente: null, cliente_stato: 'ok' });
    }
    await a.close();
  });

  it('campo P.IVA ambiguo (due campi con lo stesso nome): ignorato, gli altri restano, un solo avviso senza valori', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = await scenario({ campiClienti: [...CAMPI_CLIENTI.filter((c) => c.id !== 'cc-piva'), campo('x1', 'P.iva', 'short_text'), campo('x2', 'P.iva', 'short_text')] });
    finto.crm.get('lista-clienti')![0]!.campi = { 'x1': 'IT01234567890', 'cc-email': 'mario@rossi.example' };
    const { app: a } = await app({ clickup: finto, logger, env: { CLICKUP_CLIENTI_CAMPO_PIVA_ID: undefined } });
    for (let i = 0; i < 3; i++) expect((await dettaglio(a, 'd-nome')).corpo.scheda_cliente).toEqual({ nome: 'Mario Rossi', partita_iva: null, email: 'mario@rossi.example' });
    await a.close();
    const avvisi = righe.filter((l) => l.includes('clienti_documenti_campo_cliente_ignorato'));
    expect(avvisi).toHaveLength(1);
    expect(avvisi[0]).toContain('"campo":"partitaIva"');
    expect(avvisi[0]).toContain('"motivo":"ambiguo"');
    for (const v of DATI_SENSIBILI) expect(righe.join('')).not.toContain(v);
  });
});

describe('ClickUp non risponde o non è configurato', () => {
  it('ClickUp giù: elenco e dettaglio rispondono 200 con i dati del DB e il cliente "non disponibile"', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    finto.giu = true;
    const r = await elenco(a);
    expect(r.stato).toBe(200);
    expect(r.corpo.totale).toBe(7);
    expect(r.corpo.clienti_stato).toBe('non_disponibile');
    expect(r.corpo.documenti.every((x) => x.cliente === null)).toBe(true);
    const d = await dettaglio(a, 'd-nome');
    expect(d.stato).toBe(200);
    expect(d.corpo).toMatchObject({ scheda_cliente: null, cliente_stato: 'non_disponibile' });
    finto.giu = false;
    expect((await elenco(a)).corpo.clienti_stato).toBe('ok'); // tornato su: i nomi tornano
    await a.close();
  });

  it('senza ClickUp configurato lo stesso: pagina intera, cliente non disponibile', async () => {
    await scenario();
    const { app: a } = await app();
    const r = await elenco(a);
    expect(r.stato).toBe(200);
    expect(r.corpo.clienti_stato).toBe('non_disponibile');
    expect(r.corpo.totale).toBe(7);
    expect((await dettaglio(a, 'd-nome')).corpo).toMatchObject({ scheda_cliente: null, cliente_stato: 'non_disponibile' });
    await a.close();
  });

  it('un bug (errore che non è di ClickUp) non si nasconde: sale come 500', async () => {
    const { finto } = await scenario();
    finto.elencaTaskCrm = (async () => {
      throw new TypeError('bug');
    }) as never;
    const { app: a } = await app({ clickup: finto });
    expect((await elenco(a)).stato).toBe(500);
    await a.close();
  });
});

describe('campo cliente-rif assente o ambiguo', () => {
  it('assente: nessun cliente in tabella e nel dettaglio, un solo avviso senza valori anche dopo più richieste', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = await scenario({ campoCliente: [campo('altro', 'progetto-rif', 'tasks')] });
    const { app: a } = await app({ clickup: finto, logger });
    for (let i = 0; i < 3; i++) {
      const r = await elenco(a);
      expect(r.stato).toBe(200);
      expect(r.corpo.clienti_stato).toBe('non_disponibile'); // non si sa chi è il cliente: non è "nessun cliente"
      expect(r.corpo.documenti.every((x) => x.cliente === null)).toBe(true);
    }
    expect((await dettaglio(a, 'd-nome')).corpo).toMatchObject({ scheda_cliente: null, cliente_stato: 'non_disponibile' });
    await a.close();
    const avvisi = righe.filter((l) => l.includes('clienti_documenti_campo_cliente_assente'));
    expect(avvisi).toHaveLength(1);
    for (const v of DATI_SENSIBILI) expect(righe.join('')).not.toContain(v);
  });

  it('ambiguo (due relazioni con i nomi attesi): nessuna scelta, nessun cliente, un solo avviso', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = await scenario({ campoCliente: [campo('cf-cliente', 'cliente-rif', 'tasks'), campo('cf-2', 'Cliente', 'list_relationship')] });
    const { app: a } = await app({ clickup: finto, logger });
    for (let i = 0; i < 2; i++) {
      const r = await elenco(a);
      expect(r.corpo.clienti_stato).toBe('non_disponibile');
      expect(r.corpo.documenti.every((x) => x.cliente === null)).toBe(true);
    }
    expect((await dettaglio(a, 'd-nome')).corpo).toMatchObject({ scheda_cliente: null, cliente_stato: 'non_disponibile' });
    await a.close();
    expect(righe.filter((l) => l.includes('clienti_documenti_campo_cliente_ambiguo'))).toHaveLength(1);
  });

  it('CLICKUP_CAMPO_CLIENTE_ID vale più del nome', async () => {
    const { finto } = await scenario({ campoCliente: [] });
    const { app: a } = await app({ clickup: finto, env: { CLICKUP_CAMPO_CLIENTE_ID: 'cf-cliente' } });
    expect(perRef((await elenco(a)).corpo.documenti)['d-nome']).toBe('Mario Rossi');
    await a.close();
  });
});

describe('filtro per cliente', () => {
  it('cerca nel nome dei clienti (solo schede padre) e restringe i documenti nel DB; ricerca senza maiuscole e simboli', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await elenco(a, '?cliente=rossi');
    expect(r.stato).toBe(200);
    expect(r.corpo.documenti.map((x) => x.ref).sort()).toEqual(['d-hey', 'd-nome']);
    expect(r.corpo.totale).toBe(2);
    expect(r.corpo.documenti.every((x) => x.cliente === 'Mario Rossi')).toBe(true);
    expect((await elenco(a, '?cliente=BIANCHI%20s.r.l.')).corpo.documenti.map((x) => x.ref)).toEqual(['d-ripiego']);
    // Un referente non è un cliente: "neri gamma" non trova niente.
    expect((await elenco(a, '?cliente=neri')).corpo.documenti).toEqual([]);
    expect((await elenco(a, '?cliente=nessuno')).corpo.totale).toBe(0);
    // Si combina con gli altri filtri.
    expect((await elenco(a, '?cliente=rossi&business=' + HEY)).corpo.documenti.map((x) => x.ref)).toEqual(['d-hey']);
    await a.close();
  });

  it('meno di 2 caratteri: 400; ClickUp giù: 502 (un filtro non si ignora); senza ClickUp o senza campo cliente: 501', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await elenco(a, '?cliente=a')).stato).toBe(400);
    finto.giu = true;
    expect((await elenco(a, '?cliente=rossi')).stato).toBe(502);
    expect((await elenco(a)).stato).toBe(200); // senza filtro la pagina resta
    await a.close();

    const { app: b } = await app();
    const r = await elenco(b, '?cliente=rossi');
    expect(r.stato).toBe(501);
    await b.close();

    await svuota();
    const senzaCampo = await scenario({ campoCliente: [] });
    const { app: c } = await app({ clickup: senzaCampo.finto });
    expect((await elenco(c, '?cliente=rossi')).stato).toBe(501);
    await c.close();
  });

  it('un errore di ClickUp che non è un guasto di rete (403) è un 502, mai un 500', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    finto.elencaTaskCrm = (async () => {
      throw new ErroreClickUp(403, 'vietato');
    }) as never;
    expect((await elenco(a, '?cliente=rossi')).stato).toBe(502);
    expect((await elenco(a)).stato).toBe(200); // senza filtro la pagina resta, cliente non disponibile
    await a.close();
  });

  it('la risposta non dipende dall\'esistenza del nome: senza campo cliente 501 e con errore ClickUp 502, per un nome esistente e per uno inesistente', async () => {
    const senzaCampo = await scenario({ campoCliente: [] });
    const { app: a } = await app({ clickup: senzaCampo.finto });
    const s1 = (await elenco(a, '?cliente=rossi')).stato;
    const s2 = (await elenco(a, '?cliente=nomeinesistente')).stato;
    expect([s1, s2]).toEqual([501, 501]);
    await a.close();

    await svuota();
    const { finto } = await scenario();
    const { app: b } = await app({ clickup: finto });
    // L'elenco dei clienti risponde, quello dei documenti no.
    const el = finto.elencaTaskCrm.bind(finto);
    finto.elencaTaskCrm = (async (lista: string, ...r: unknown[]) => {
      if (lista === 'lista-doc') throw new ErroreClickUp(403, 'vietato');
      return (el as (l: string, ...x: unknown[]) => unknown)(lista, ...r);
    }) as never;
    const t1 = (await elenco(b, '?cliente=rossi')).stato;
    const t2 = (await elenco(b, '?cliente=nomeinesistente')).stato;
    expect([t1, t2]).toEqual([502, 502]);
    await b.close();
  });

  it('cerca anche nel campo Azienda quando il titolo della scheda è vuoto (come la tabella)', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await elenco(a, '?cliente=verdi');
    expect(r.corpo.documenti.map((x) => x.ref)).toEqual(['d-azienda']);
    expect(r.corpo.documenti[0]!.cliente).toBe('Verdi Spa');
    await a.close();
  });

  it('parametro ripetuto (cliente o q): 400, mai 500', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await elenco(a, '?cliente=rossi&cliente=bianchi')).stato).toBe(400);
    expect((await elenco(a, '?q=a&q=b')).stato).toBe(400);
    await a.close();
  });

  it('un documento con due clienti collegati non si trova per nome (come in tabella), nemmeno da chi è limitato a quell\'attività', async () => {
    const { finto } = await scenario();
    finto.aggiungiCrm('lista-doc', { id: 'doc10', nome: 'F-due-hey', relazioni: { 'cf-cliente': [{ id: 'cli1', nome: 'Mario Rossi' }, { id: 'cli2', nome: 'Bianchi SRL' }] } });
    await riservaTest(pool, { ref: 'd-due-hey', tipo: 'fattura', fonte: 'clickup', business: HEY, payload: { righe: [{ importo: 7 }] } });
    await admin.query(`UPDATE documenti SET clickup_task_id = 'doc10' WHERE ref = 'd-due-hey'`);
    const { app: a } = await app({ clickup: finto });
    // Il secondo cliente (Bianchi) esiste solo in quel documento collegato di heyciar: AMM_HEY non lo trova.
    expect((await elenco(a, '?cliente=bianchi', AMM_HEY)).corpo.documenti).toEqual([]);
    // Il primo cliente trova solo il documento con un solo collegamento.
    expect((await elenco(a, '?cliente=rossi', AMM_HEY)).corpo.documenti.map((x) => x.ref)).toEqual(['d-hey']);
    // In tabella lo stesso documento non ha nome.
    expect(perRef((await elenco(a, '', AMM_HEY)).corpo.documenti)['d-due-hey']).toBeNull();
    await a.close();
  });

  it('il filtro vale anche per il CSV, ma il cliente non è nel CSV', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await a.inject({ method: 'GET', url: '/dashboard/api/export/documenti?cliente=rossi', headers: OWNER });
    expect(r.statusCode).toBe(200);
    const righe = r.body.trim().split('\r\n');
    expect(righe).toHaveLength(3); // intestazione + d-hey + d-nome
    for (const v of DATI_SENSIBILI) expect(r.body).not.toContain(v);
    expect(righe[0]).not.toMatch(/cliente/i);
    await a.close();
  });
});

describe('niente dati del cliente nel DB, nei log, nel CSV', () => {
  it('dopo elenco, dettaglio, filtro ed esportazione: nessuna tabella del DB contiene nomi, P.IVA o email; i log non li riportano', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto, logger });
    await elenco(a);
    await elenco(a, '?cliente=rossi');
    await dettaglio(a, 'd-nome');
    await dettaglio(a, 'd-azienda');
    const csv = await a.inject({ method: 'GET', url: '/dashboard/api/export/documenti', headers: OWNER });
    for (const v of DATI_SENSIBILI) expect(csv.body).not.toContain(v);
    finto.giu = true;
    await elenco(a, '?cliente=rossi'); // anche il guasto: niente valori nei log
    await a.close();

    const tabelle = (await admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)).rows as { table_name: string }[];
    expect(tabelle.length).toBeGreaterThan(5);
    for (const { table_name } of tabelle) {
      for (const v of DATI_SENSIBILI) {
        const r = await admin.query(`SELECT count(*)::int AS n FROM "${table_name}" t WHERE t::text ILIKE $1`, [`%${v}%`]);
        expect(r.rows[0].n, `${table_name} contiene "${v}"`).toBe(0);
      }
    }
    const log = righe.join('');
    expect(log.length).toBeGreaterThan(0);
    for (const v of DATI_SENSIBILI) expect(log, `il log contiene "${v}"`).not.toContain(v);
    expect(NOMI.length).toBe(4);
  });
});

describe('ruoli e ambito', () => {
  it('assistenza non ha la sezione: 403 senza nemmeno una richiesta a ClickUp', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const prima = finto.chiamate;
    expect((await elenco(a, '', ASSISTENZA)).stato).toBe(403);
    expect((await elenco(a, '?cliente=rossi', ASSISTENZA)).stato).toBe(403);
    expect((await dettaglio(a, 'd-nome', ASSISTENZA)).stato).toBe(403);
    expect(finto.chiamate).toBe(prima);
    await a.close();
  });

  it('chi è limitato a un\'attività vede il cliente solo dei documenti della sua attività; fuori ambito 404 e nessuna lettura del cliente', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await elenco(a, '', AMM_HEY);
    expect(r.corpo.documenti.map((x) => x.ref)).toEqual(['d-hey']);
    expect(JSON.stringify(r.corpo)).not.toContain('Bianchi');
    expect(JSON.stringify(r.corpo)).not.toContain('Verdi');
    // Il filtro non allarga l'ambito: "bianchi" è cliente di un documento di reti, qui non c'è niente.
    expect((await elenco(a, '?cliente=bianchi', AMM_HEY)).corpo.documenti).toEqual([]);
    const n = contaElenchi(finto);
    const fuori = await dettaglio(a, 'd-nome', AMM_HEY); // documento di reti
    expect(fuori.stato).toBe(404);
    expect(n.task).toBe(0); // il cliente non si legge nemmeno
    const suo = await dettaglio(a, 'd-hey', AMM_HEY);
    expect(suo.stato).toBe(200);
    expect(suo.corpo.scheda_cliente?.nome).toBe('Mario Rossi');
    await a.close();
  });
});

describe('interfaccia', () => {
  const S = _perTest.SCRIPT;
  it('colonna Cliente, sezione Cliente nel dettaglio, filtro per nome e "—" accessibile', () => {
    expect(S).toContain("['Documento','Cliente','Data','Attività'");
    expect(S).toContain('function fat_cellaCliente(');
    expect(S).toContain('function fat_cliente(');
    expect(S).toContain('fat_cliente(d),');
    expect(S).toContain("'aria-label':'Cerca per nome del cliente'");
    expect(S).toContain('Nessun cliente collegato');
    expect(S).toContain('non disponibile');
  });
  it('il CSV dell\'interfaccia non riceve il cliente (parametri senza cliente solo per il filtro) e il filtro in errore si toglie', () => {
    expect(S).toContain('cliente:f.cliente');
    expect(S).toContain("f.cliente='';f.offset=0;avviso(");
    expect(S).toContain('[400,500,501,502,503].indexOf(e.status)>=0');
  });
  it('il filtro cliente parte solo con almeno 2 caratteri (o vuoto per toglierlo), altrimenti avvisa', () => {
    expect(S).toContain("if(t!==''&&t.length<2){avviso('Scrivi almeno 2 caratteri',true);return;}f.cliente=t;rifai();");
  });
});

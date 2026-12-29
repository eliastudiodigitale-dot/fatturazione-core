// Portale operativo (#46): SLA a piani, fatturazione in lettura, ricerca, risposte rapide. CRM e ticket non sono nel DB (#59, #74): liste vuote e scritture 501 (S3).
// La sessione si firma direttamente con il segreto di prova: il giro di login con Keycloak è già coperto da dashboard.test.ts.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { scadenze, PIANO_NESSUNO } from '../src/ticket.js';
import { leggiSla } from '../src/sla.js';
import { inCsv } from '../src/crm-ops.js';
import { admin, cfgTest, costruisci, poolApp, svuota, totaleDi } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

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
};

/** Come in produzione: 1201170000006998 senza piano a pagamento è senza SLA (best effort). */
const senzaSlaPerHeyciar = () => admin.query(`UPDATE sla_business SET piano_predefinito = 'nessuno' WHERE business = '1201170000006998'`);
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], business: string[] | null = null, sub = 'u1') => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: `Utente ${sub}`, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };

async function portale(o: { extra?: Record<string, string> } = {}) {
  await senzaSlaPerHeyciar();
  const cfg = cfgTest({ ...ENV_DASH, ...o.extra });
  const t = await costruisci({ pool, cfg });
  return { ...t, cfg };
}
describe('SLA a piani (#46)', () => {
  const t0 = new Date('2026-11-01T10:00:00Z');
  const sla = async () => {
    await senzaSlaPerHeyciar();
    return leggiSla(pool);
  };

  it('heyciar: piani 48h, 3d, 5d, 7d; il piano ha termini fissi e la priorità non li cambia', async () => {
    const c = await sla();
    expect(Object.keys(c.business['1201170000006998']!.piani).sort()).toEqual(['3d', '48h', '5d', '7d']);
    const normale = scadenze(c, '1201170000006998', 'normale', t0, '48h');
    const urgente = scadenze(c, '1201170000006998', 'urgente', t0, '48h');
    expect(normale.risoluzione!.toISOString()).toBe('2026-11-03T10:00:00.000Z');
    expect(urgente.risoluzione!.toISOString()).toBe(normale.risoluzione!.toISOString());
    expect(scadenze(c, '1201170000006998', 'normale', t0, '7d').risoluzione!.toISOString()).toBe('2026-11-08T10:00:00.000Z');
    expect(normale.piano).toBe('48h');
  });
  it('senza piano a pagamento (nessuno) non ci sono scadenze: best effort', async () => {
    const c = await sla();
    expect(scadenze(c, '1201170000006998', 'normale', t0)).toEqual({ primaRisposta: null, risoluzione: null, piano: PIANO_NESSUNO });
    expect(scadenze(c, '1201170000006998', 'urgente', t0, 'nessuno').risoluzione).toBeNull();
  });
  it('le altre attività: SLA di partenza 24/72 scalato dalla priorità; i loro piani sono solo i propri', async () => {
    const c = await sla();
    expect(scadenze(c, '901510121735', 'normale', t0).piano).toBeNull();
    expect(scadenze(c, '901510121735', 'normale', t0).primaRisposta!.toISOString()).toBe('2026-11-02T10:00:00.000Z');
    expect(() => scadenze(c, '1201170000006998', 'normale', t0, '9g')).toThrow('9g');
    expect(() => scadenze(c, '901510121735', 'normale', t0, '48h')).toThrow('48h');
  });
  it('configurazione: niente più backend ticket né fonti (#72); le regole SLA non sono nelle variabili; ClickUp a 40 richieste al minuto di default (#29)', () => {
    const c = cfgTest({ ...ENV_DASH, TICKET_FONTI: 'heyciar:1201170000006998', TICKET_TOKEN_HEYCIAR: 'x'.repeat(40), TICKET_SYNC_MIN: '2', CRM_BUSINESS_ALIAS: 'reti=901510121735' });
    expect(c).not.toHaveProperty('ticket');
    expect(c.crm).not.toHaveProperty('alias');
    expect(c.clickup!.rpm).toBe(40);
  });
});

describe('impostazioni SLA dal portale (#46)', () => {
  const url = '/dashboard/api/impostazioni/sla';
  const heyciar = { business: '1201170000006998', standard: null, piano_predefinito: 'nessuno', piani: [{ piano: '48h', prima_risposta_ore: 24, risoluzione_ore: 48 }, { piano: '3d', prima_risposta_ore: 36, risoluzione_ore: 72 }] };
  const reti = (extra: Record<string, unknown> = {}) => ({ business: '901510121735', standard: { prima_risposta_ore: 8, risoluzione_ore: 24 }, piano_predefinito: null, piani: [{ piano: 'oro', prima_risposta_ore: 2, risoluzione_ore: 4 }], ...extra });
  const put = (app: Awaited<ReturnType<typeof portale>>['app'], body: unknown, h: Record<string, string> = { ...OWNER, ...scrive }) => app.inject({ method: 'PUT', url, headers: h, payload: body as never });

  it('lettura: valori di partenza, piani di heyciar e anche le attività senza regole', async () => {
    const { app } = await portale();
    const r = (await app.inject({ method: 'GET', url, headers: OWNER })).json();
    expect(r.predefinito).toEqual({ prima_risposta_ore: 24, risoluzione_ore: 72 });
    const h = r.business.find((b: { business: string }) => b.business === '1201170000006998');
    expect(h.piano_predefinito).toBe('nessuno');
    expect(h.piani.map((p: { piano: string }) => p.piano).sort()).toEqual(['3d', '48h', '5d', '7d']);
    expect(r.business.map((b: { business: string }) => b.business)).toEqual(expect.arrayContaining(['1201170000006998', '900000000001', '901510121735']));
    await app.close();
  });

  it('una modifica vale subito, senza riavviare', async () => {
    const { app } = await portale();
    const t0 = new Date('2026-11-01T10:00:00Z');
    expect(scadenze(await leggiSla(pool), '901510121735', 'normale', t0).piano).toBeNull();
    const r = await put(app, { predefinito: { prima_risposta_ore: 24, risoluzione_ore: 72 }, business: [heyciar, reti({ piano_predefinito: 'oro' })] });
    expect(r.statusCode).toBe(200);
    expect(r.json().business.find((b: { business: string }) => b.business === '901510121735').piano_predefinito).toBe('oro');
    const dopo = scadenze(await leggiSla(pool), '901510121735', 'normale', t0);
    expect(dopo.piano).toBe('oro');
    expect(dopo.risoluzione!.toISOString()).toBe('2026-11-01T14:00:00.000Z');
    await app.close();
  });

  it('SLA standard di un\'attività: sostituisce il valore di partenza ed è scalato dalla priorità', async () => {
    const { app } = await portale();
    await put(app, { predefinito: { prima_risposta_ore: 24, risoluzione_ore: 72 }, business: [heyciar, reti()] });
    const t = scadenze(await leggiSla(pool), '901510121735', 'urgente', new Date('2026-11-01T10:00:00Z'));
    // 24 ore di risoluzione standard x 0,25 per l'urgente = 6 ore
    expect(t.risoluzione!.toISOString()).toBe('2026-11-01T16:00:00.000Z');
    await app.close();
  });

  it('un piano tolto resta nel DB ma non si può più assegnare; si può rimettere', async () => {
    const { app } = await portale();
    const r = await put(app, { predefinito: { prima_risposta_ore: 24, risoluzione_ore: 72 }, business: [{ ...heyciar, piani: [{ piano: '3d', prima_risposta_ore: 36, risoluzione_ore: 72 }] }] });
    expect(r.statusCode).toBe(200);
    const sla = await leggiSla(pool);
    expect((await admin.query(`SELECT piano, attivo FROM sla_piani WHERE business = '1201170000006998' ORDER BY piano`)).rows).toEqual([
      { piano: '3d', attivo: true }, { piano: '48h', attivo: false }, { piano: '5d', attivo: false }, { piano: '7d', attivo: false },
    ]);
    expect(() => scadenze(sla, '1201170000006998', 'normale', new Date(), '48h')).toThrow('48h');
    await put(app, { predefinito: { prima_risposta_ore: 24, risoluzione_ore: 72 }, business: [heyciar] });
    expect((await admin.query(`SELECT attivo FROM sla_piani WHERE business = '1201170000006998' AND piano = '48h'`)).rows[0].attivo).toBe(true);
    await app.close();
  });

  it('valori sbagliati: errore chiaro e nessuna modifica', async () => {
    const { app } = await portale();
    const base = { predefinito: { prima_risposta_ore: 24, risoluzione_ore: 72 } };
    const casi: [unknown, string][] = [
      [{ ...base, business: [reti({ standard: { prima_risposta_ore: 30, risoluzione_ore: 10 } })] }, 'non può superare'],
      [{ ...base, business: [reti({ piano_predefinito: 'platino' })] }, 'non esiste'],
      [{ ...base, business: [reti({ piani: [{ piano: 'nessuno', prima_risposta_ore: 1, risoluzione_ore: 2 }] })] }, 'nome piano non valido'],
      [{ ...base, business: [reti({ piani: [{ piano: 'oro', prima_risposta_ore: 1, risoluzione_ore: 2 }, { piano: 'oro', prima_risposta_ore: 1, risoluzione_ore: 2 }] })] }, 'ripetuto'],
      [{ ...base, business: [reti(), reti()] }, 'ripetuta'],
      [{ predefinito: { prima_risposta_ore: 100, risoluzione_ore: 50 }, business: [] }, 'non può superare'],
    ];
    for (const [corpo, testo] of casi) {
      const r = await put(app, corpo);
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain(testo);
    }
    for (const corpo of [{ ...base, business: [reti({ standard: { prima_risposta_ore: 0, risoluzione_ore: 5 } })] }, { ...base, business: [reti({ extra: 1 })] }, { business: [] }]) expect((await put(app, corpo)).statusCode).toBe(400);
    expect((await admin.query(`SELECT count(*)::int AS n FROM sla_business WHERE business = '901510121735'`)).rows[0].n).toBe(0);
    await app.close();
  });

  it('solo owner, e solo con la protezione CSRF', async () => {
    const { app } = await portale();
    const corpo = { predefinito: { prima_risposta_ore: 24, risoluzione_ore: 72 }, business: [] };
    for (const ruolo of ['amministrazione', 'assistenza'] as Ruolo[]) {
      const h = cookie([ruolo], ['1201170000006998']);
      expect((await app.inject({ method: 'GET', url, headers: h })).statusCode).toBe(403);
      expect((await put(app, corpo, { ...h, ...scrive })).statusCode).toBe(403);
    }
    expect((await put(app, corpo, OWNER)).statusCode).toBe(403);
    expect((await put(app, corpo)).statusCode).toBe(200);
    await app.close();
  });

  it('piani per attività disponibili ai menu', async () => {
    const { app } = await portale();
    const r = (await app.inject({ method: 'GET', url: '/dashboard/api/piani-sla', headers: cookie(['assistenza'], ['1201170000006998']) })).json();
    expect(r.per_business['1201170000006998'].sort()).toEqual(['3d', '48h', '5d', '7d', 'nessuno']);
    expect(r.predefiniti['1201170000006998']).toBe('nessuno');
    await app.close();
  });
});

describe('CRM e ticket: liste vuote e scritture 501 finché non sono su ClickUp (S3, #72)', () => {
  const P = '/dashboard/api';

  it('liste vuote con la forma di sempre', async () => {
    const { app } = await portale();
    const get = async (url: string) => (await app.inject({ method: 'GET', url: `${P}${url}`, headers: OWNER })).json();
    expect(await get('/ticket')).toEqual({ totale: 0, ticket: [] });
    expect(await get('/clienti')).toEqual({ totale: 0, clienti: [] });
    expect(await get('/clienti-duplicati')).toEqual({ duplicati: [] });
    expect(await get('/viste?sezione=ticket')).toEqual({ viste: [] });
    expect(await get('/kpi/assegnatari')).toEqual({ assegnatari: [] });
    // La pipeline dei lead (CRM, #134) è spenta senza ClickUp: elenchi vuoti con la forma nuova, senza fasi fisse.
    expect(await get('/crm/pipeline')).toEqual({ pipeline: [], assegnatari: [], attivo: false });
    expect((await get('/crm/lead')).lead).toEqual([]);
    expect((await get('/crm/da-fare')).n_scaduti).toBe(0);
    expect(await get('/ticket-viste')).toEqual({ aperti: 0, da_prendere: 0, non_assegnati: 0, miei: 0, in_attesa: 0, sla_scaduti: 0, sla_a_rischio: 0, risolti_7g: 0 });
    await app.close();
  });

  it('dettagli e scritture: 501 non_disponibile, con login, CSRF e (se serve) accesso recente come prima', async () => {
    const { app } = await portale();
    const h = { ...OWNER, ...scrive };
    const casi: [string, string][] = [
      ['GET', '/clienti/c1/scheda'], ['GET', '/ticket/heyciar%7Ch1/conversazione'], ['GET', '/ticket/heyciar%7Ch1'],
      ['POST', '/clienti'], ['PATCH', '/clienti/c1'], ['PUT', '/clienti/c1/piano-sla'], ['POST', '/clienti/c1/contatti'], ['PATCH', '/contatti/1'], ['DELETE', '/contatti/1'],
      ['POST', '/clienti/c1/note'], ['PATCH', '/note/1'], ['DELETE', '/note/1'],
      ['POST', '/crm/lead'], ['PATCH', '/crm/lead/l1'], ['POST', '/crm/lead/l1/note'], ['POST', '/crm/lead/l1/converti'], ['POST', '/crm/lead/l1/email'], ['POST', '/clienti/c1/email'],
      ['POST', '/ticket'], ['PATCH', '/ticket/heyciar%7Ch1'], ['POST', '/ticket/heyciar%7Ch1/messaggi'], ['POST', '/ticket/bulk'],
    ];
    for (const [method, url] of casi) {
      const r = await app.inject({ method: method as 'GET', url: `${P}${url}`, headers: h, payload: method === 'GET' || method === 'DELETE' ? undefined : ({} as never) });
      expect([method, url, r.statusCode]).toEqual([method, url, 501]);
      expect(r.json().codice).toBe('non_disponibile');
    }
    // la sincronizzazione a richiesta non esiste più
    expect((await app.inject({ method: 'POST', url: `${P}/sync`, headers: h, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `${P}/sync/stato`, headers: OWNER })).statusCode).toBe(404);
    await app.close();
  });
});

describe('CRM e ticket: controlli di ruolo prima del 501 (S3-A)', () => {
  const P = '/dashboard/api';
  // Ruoli con la sola sessione necessaria: owner tutto; amministrazione anagrafica CRM e attività ma non i ticket; assistenza ticket e attività ma non l'anagrafica.
  const OWN = cookie(['owner'], null, 'o1');
  const AMM = cookie(['amministrazione'], ['901510121735'], 'a1');
  const ASS = cookie(['assistenza'], ['901510121735'], 's1');
  type Chi = 'owner' | 'amministrazione' | 'assistenza';
  const TUTTI: Chi[] = ['owner', 'amministrazione', 'assistenza'];
  const ANAGRAFICA: Chi[] = ['owner', 'amministrazione'];
  const CRM_SCRIVE: Chi[] = TUTTI;
  const TICKET: Chi[] = ['owner', 'assistenza'];
  const rotte: [method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, ammessi: Chi[]][] = [
    ['POST', '/clienti', ANAGRAFICA], ['PATCH', '/clienti/c1', ANAGRAFICA], ['PUT', '/clienti/c1/piano-sla', ANAGRAFICA],
    ['POST', '/crm/lead', ANAGRAFICA], ['PATCH', '/crm/lead/l1', ANAGRAFICA], ['POST', '/crm/lead/l1/converti', ANAGRAFICA],
    ['POST', '/crm/lead/l1/email', ANAGRAFICA], ['POST', '/clienti/c1/email', ANAGRAFICA], ['POST', '/crm/lead/l1/note', CRM_SCRIVE],
    ['POST', '/clienti/c1/contatti', CRM_SCRIVE], ['PATCH', '/contatti/1', CRM_SCRIVE], ['DELETE', '/contatti/1', CRM_SCRIVE],
    ['POST', '/clienti/c1/note', CRM_SCRIVE], ['PATCH', '/note/1', CRM_SCRIVE], ['DELETE', '/note/1', CRM_SCRIVE],
    ['POST', '/ticket', TICKET], ['PATCH', '/ticket/heyciar%7Ch1', TICKET], ['POST', '/ticket/heyciar%7Ch1/messaggi', TICKET], ['POST', '/ticket/bulk', TICKET],
  ];

  it('ogni scrittura: il ruolo ammesso riceve 501, quello non ammesso 403', async () => {
    const { app } = await portale();
    const ruoli: [Chi, Record<string, string>][] = [['owner', OWN], ['amministrazione', AMM], ['assistenza', ASS]];
    for (const [method, url, ammessi] of rotte) {
      for (const [chi, sessione] of ruoli) {
        const r = await app.inject({ method, url: `${P}${url}`, headers: { ...sessione, ...scrive }, payload: method === 'DELETE' ? undefined : ({} as never) });
        const atteso = ammessi.includes(chi) ? 501 : 403;
        expect([chi, method, url, r.statusCode]).toEqual([chi, method, url, atteso]);
        if (atteso === 501) expect(r.json().codice).toBe('non_disponibile');
        else expect(r.json().errore).toMatch(/^il tuo ruolo non può /);
      }
    }
    await app.close();
  });

  it('il controllo di sessione e il CSRF vengono prima del ruolo', async () => {
    const { app } = await portale();
    for (const [method, url] of rotte) {
      const payload = method === 'DELETE' ? undefined : ({} as never);
      expect([method, url, (await app.inject({ method, url: `${P}${url}`, headers: scrive, payload })).statusCode]).toEqual([method, url, 401]);
      expect([method, url, (await app.inject({ method, url: `${P}${url}`, headers: ASS, payload })).statusCode]).toEqual([method, url, 403]);
      expect([method, url, (await app.inject({ method, url: `${P}${url}`, headers: { ...OWN, ...scrive, origin: 'https://altro.example.org' }, payload })).statusCode]).toEqual([method, url, 403]);
    }
    await app.close();
  });

  it('le letture richiedono solo la sessione: tutti i ruoli vedono CRM e ticket (anche se non possono scrivere)', async () => {
    const { app } = await portale();
    const get = (url: string, h: Record<string, string>) => app.inject({ method: 'GET', url: `${P}${url}`, headers: h });
    for (const url of ['/clienti', '/clienti-duplicati', '/crm/pipeline', '/crm/lead', '/crm/da-fare', '/crm/statistiche', '/viste?sezione=clienti', '/ticket', '/kpi/assegnatari']) {
      expect([url, (await get(url, {})).statusCode]).toEqual([url, 401]);
      for (const h of [OWN, AMM, ASS]) expect([url, (await get(url, h)).statusCode]).toEqual([url, 200]);
    }
    for (const url of ['/clienti/c1', '/clienti/c1/scheda', '/ticket/heyciar%7Ch1', '/ticket/heyciar%7Ch1/conversazione']) {
      expect([url, (await get(url, {})).statusCode]).toEqual([url, 401]);
      for (const h of [OWN, AMM, ASS]) expect([url, (await get(url, h)).statusCode]).toEqual([url, 501]);
    }
    await app.close();
  });
});

describe('permessi, ambito e protezioni', () => {
  it('senza intestazione del portale o con origine estranea le scritture sono rifiutate (CSRF) anche se poi sono 501', async () => {
    const { app } = await portale();
    const url = '/dashboard/api/ticket/heyciar%7Ch1';
    expect((await app.inject({ method: 'PATCH', url, headers: OWNER, payload: { stato: 'chiuso' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url, headers: { ...OWNER, 'x-richiesta': 'portale', origin: 'https://altro.example.com' }, payload: { stato: 'chiuso' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url, headers: { ...scrive }, payload: { stato: 'chiuso' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PATCH', url, headers: { ...OWNER, ...scrive }, payload: { stato: 'chiuso' } })).statusCode).toBe(501);
    await app.close();
  });

  it('assistenza non vede la fatturazione; amministrazione sì', async () => {
    const { app } = await portale();
    const ass = { ...cookie(['assistenza'], ['1201170000006998']), ...scrive };
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/documenti', headers: ass })).statusCode).toBe(403);
    const amm = { ...cookie(['amministrazione'], ['1201170000006998']), ...scrive };
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/documenti', headers: amm })).statusCode).toBe(200);
    await app.close();
  });

  it('accesso registra chi è assegnabile (solo sub e ruoli, #76): gli utenti vedono solo colleghi delle proprie attività', async () => {
    const { app } = await portale();
    await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli, business) VALUES ('a','{assistenza}','{1201170000006998}'), ('b','{assistenza}','{901510121735}'), ('o','{owner}',NULL)`);
    const r = (await app.inject({ method: 'GET', url: '/dashboard/api/utenti', headers: cookie(['assistenza'], ['1201170000006998']) })).json();
    expect(r.utenti.map((u: { sub: string }) => u.sub).sort()).toEqual(['a', 'o']);
    expect(Object.keys(r.utenti[0]).sort()).toEqual(['ruoli', 'sub']);
    await app.close();
  });
});

describe('fatturazione in lettura', () => {
  async function documenti() {
    const doc = (ref: string, anno: number, tipo: string, numero: number, business: string, stato: string, importo: number, fonte = 'clickup') =>
      admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, stato, payload, data_riserva, totale) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - ($4::int * interval '1 day'), $9)`, [
        ref, anno, tipo, numero, fonte, business, stato, JSON.stringify({ rata: 'unica' }), totaleDi({ righe: [{ importo }] }),
      ]);
    await doc('d1', 2026, 'fattura', 1, '1201170000006998', 'creato', 120, 'stripe');
    await doc('d2', 2026, 'fattura', 2, '901510121735', 'creato', 300);
    await doc('d3', 2026, 'proforma', 3, '1201170000006998', 'annullato', 900);
    await doc('d4', 2025, 'fattura', 1, '1201170000006998', 'inviato_sdi', 50);
  }

  it('più tipi insieme, Origine (ClickUp = tutto tranne Stripe e GoCardless) e attività: elenco, riepilogo e CSV', async () => {
    const { app } = await portale();
    await documenti();
    const doc = (ref: string, numero: number, tipo: string, fonte: string) =>
      admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, stato, payload, data_riserva, totale) VALUES ($1,2026,$2,$3,$4,'901510121735','creato','{}', now(), 10)`, [ref, tipo, numero, fonte]);
    await doc('e-portale', 11, 'proforma', 'dashboard');
    await doc('e-n8n', 12, 'proforma', 'n8n');
    await doc('e-storico', 13, 'nota_credito', 'storico');
    await doc('e-gc', 14, 'fattura', 'gocardless');
    const get = async (url: string) => (await app.inject({ method: 'GET', url: `/dashboard/api/${url}`, headers: OWNER })).json();
    const csv = async (q: string) => (await app.inject({ method: 'GET', url: `/dashboard/api/export/documenti${q}`, headers: OWNER })).body;
    const refs = async (q: string) => (await get(`documenti${q}`)).documenti.map((x: { ref: string }) => x.ref).sort();
    const righeCsv = async (q: string) => (await csv(q)).trim().split('\n').slice(1).map((r) => r.split(/[;,]/)[0]!.replace(/"/g, '')).sort();
    for (const [q, attese] of [
      ['?fonte=clickup', ['d2', 'd3', 'd4', 'e-n8n', 'e-portale', 'e-storico']],
      ['?fonte=stripe', ['d1']],
      ['?fonte=gocardless', ['e-gc']],
      ['?tipo=proforma,fattura', ['d1', 'd2', 'd3', 'd4', 'e-gc', 'e-n8n', 'e-portale']],
      ['?tipo=proforma,nota_credito&fonte=clickup', ['d3', 'e-n8n', 'e-portale', 'e-storico']],
      ['?business=901510121735', ['d2', 'e-gc', 'e-n8n', 'e-portale', 'e-storico']],
    ] as const) {
      expect([q, await refs(q)]).toEqual([q, attese]);
      expect([q, await righeCsv(q)]).toEqual([q, attese]);
    }
    // Il selettore dell'attività vale anche per conteggio, somma e riepilogo per mese (fatturato e grafico).
    const scelta = await get('documenti?business=1201170000006998');
    expect([scelta.totale, scelta.somma]).toEqual([3, 170]);
    const riepilogo = async (b: string) => (await get(`documenti-riepilogo?anno=2026${b}`)).mesi.reduce((s: number, m: { n: number }) => s + m.n, 0);
    expect([await riepilogo(''), await riepilogo('&business=1201170000006998'), await riepilogo('&business=901510121735')]).toEqual([6, 1, 5]);
    // I valori nel DB restano quelli di prima.
    expect((await admin.query(`SELECT fonte FROM documenti WHERE ref LIKE 'e-%' ORDER BY ref`)).rows.map((x) => x.fonte)).toEqual(['gocardless', 'n8n', 'dashboard', 'storico']);
    await app.close();
  });

  it('elenco con filtri e somma sulla selezione (annullati esclusi dalla somma)', async () => {
    const { app } = await portale();
    await documenti();
    const get = async (q: string, h: Record<string, string> = OWNER) => (await app.inject({ method: 'GET', url: `/dashboard/api/documenti${q}`, headers: h })).json();
    const tutti = await get('');
    expect(tutti.totale).toBe(4);
    expect(tutti.somma).toBe(470);
    expect((await get('?business=1201170000006998&anno=2026')).documenti.map((x: { ref: string }) => x.ref).sort()).toEqual(['d1', 'd3']);
    expect((await get('?tipo=proforma')).totale).toBe(1);
    expect((await get('?stato=annullato,inviato_sdi')).totale).toBe(2);
    expect((await get('?fonte=stripe')).documenti[0].ref).toBe('d1');
    // la ricerca è per numero o riferimento: nome e P.IVA del cliente non sono nel DB (#84)
    expect((await get('?q=d1')).totale).toBe(1);
    expect((await get('?q=1/2025')).documenti.map((x: { ref: string }) => x.ref)).toEqual(['d4']);
    expect((await get('?q=rossi')).totale).toBe(0);
    expect((await get('?q=12345678901')).totale).toBe(0);
    expect(JSON.stringify(tutti)).not.toMatch(/cliente_nome|partita_iva|email|rif_proforma/);
    expect((await get('?importo_min=100&importo_max=500')).totale).toBe(2);
    // il filtro per scheda cliente passava dalla copia dei clienti nel DB, che non c'è più: 501 finché non tornerà con ClickUp (S2/S3)
    const perCliente = await app.inject({ method: 'GET', url: '/dashboard/api/documenti?cliente=c1', headers: OWNER });
    expect(perCliente.statusCode).toBe(501);
    expect(perCliente.json().codice).toBe('non_disponibile');
    expect((await get('?ordine=importo')).documenti[0].ref).toBe('d3');
    expect((await get('?limite=2&offset=2')).documenti).toHaveLength(2);
    // un ruolo ristretto vede solo la propria attività, anche se chiede altro
    const amm = cookie(['amministrazione'], ['901510121735']);
    expect((await get('', amm)).documenti.map((x: { ref: string }) => x.ref)).toEqual(['d2']);
    expect((await get('?business=1201170000006998', amm)).totale).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/documenti?ordine=boh', headers: OWNER })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/documenti?da=ieri', headers: OWNER })).statusCode).toBe(400);
    await app.close();
  });

  it('dettaglio con totale e storico (nessun cliente né righe nel DB, #84); riepilogo mensile', async () => {
    const { app } = await portale();
    await documenti();
    const d = (await app.inject({ method: 'GET', url: '/dashboard/api/documenti/d1', headers: OWNER })).json();
    expect(d).toMatchObject({ ref: 'd1', totale: '120.00', scheda_cliente: null });
    expect(d.payload).toBeUndefined(); // il payload non esce dal servizio
    expect(Object.keys(d)).not.toContain('cliente');
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/documenti/zzz', headers: OWNER })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/documenti/d1', headers: cookie(['amministrazione'], ['901510121735']) })).statusCode).toBe(404);
    const r = (await app.inject({ method: 'GET', url: '/dashboard/api/documenti-riepilogo?anno=2026', headers: OWNER })).json();
    expect(r.mesi.reduce((s: number, m: { totale: string }) => s + Number(m.totale), 0)).toBe(420);
    await app.close();
  });

  it('esportazione CSV con gli stessi filtri e protezione dalle formule', async () => {
    const { app } = await portale();
    await documenti();
    // il testo che inizia con = + - @ nei campi (qui un riferimento) non diventa una formula nel foglio di calcolo
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, payload, totale) VALUES ('=cmd|evil', 2026, 'fattura', 9, 'clickup', '901510121735', '{"rata":"unica"}', 10)`);
    const r = await app.inject({ method: 'GET', url: '/dashboard/api/export/documenti?business=901510121735', headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.headers['content-disposition']).toContain('attachment');
    expect(r.body.startsWith('﻿Rif;Tipo;Anno')).toBe(true);
    expect(r.body).toContain("'=cmd|evil");
    expect(r.body).not.toContain(';=cmd');
    expect(r.body.split('\r\n').filter(Boolean)).toHaveLength(3);
    expect(r.body).not.toMatch(/Cliente|P\.IVA/);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/export/boh', headers: OWNER })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/export/documenti', headers: cookie(['assistenza'], ['1201170000006998']) })).statusCode).toBe(403);
    // ticket e clienti non sono nel DB: l'esportazione tornerà con ClickUp (S3)
    for (const cosa of ['ticket', 'clienti']) {
      const r501 = await app.inject({ method: 'GET', url: `/dashboard/api/export/${cosa}`, headers: OWNER });
      expect(r501.statusCode).toBe(501);
      expect(r501.json().codice).toBe('non_disponibile');
    }
    await app.close();
  });

  it('inCsv: virgolette, a capo e separatori nei testi', () => {
    expect(inCsv([{ a: 'x;y', b: 'riga\n2', c: 'di "cita"', d: null, e: 3 }], [{ chiave: 'a', titolo: 'A' }, { chiave: 'b', titolo: 'B' }, { chiave: 'c', titolo: 'C' }, { chiave: 'd', titolo: 'D' }, { chiave: 'e', titolo: 'E' }])).toBe(
      '﻿A;B;C;D;E\r\n"x;y";"riga\n2";"di ""cita""";;3\r\n',
    );
  });
});

describe('ricerca globale e risposte rapide', () => {
  it('ricerca globale: solo documenti nell\'ambito (ticket e clienti sono in ClickUp); testo troppo corto = niente', async () => {
    const { app } = await portale();
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, payload, totale) VALUES ('d1', 2026, 'fattura', 7, 'stripe', '1201170000006998', '{"rata":"unica"}', 100)`);
    const r = (await app.inject({ method: 'GET', url: '/dashboard/api/cerca?q=d1', headers: OWNER })).json();
    expect(r.documenti[0]).not.toHaveProperty('cliente_nome');
    expect(r.ticket).toEqual([]);
    expect(r.clienti).toEqual([]);
    expect(r.documenti.map((d: { ref: string }) => d.ref)).toEqual(['d1']);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/cerca?q=r', headers: OWNER })).json()).toEqual({ ticket: [], clienti: [], documenti: [] });
    const fuori = (await app.inject({ method: 'GET', url: '/dashboard/api/cerca?q=d1', headers: cookie(['amministrazione'], ['901510121735'], 'anna') })).json();
    expect(fuori.documenti).toEqual([]);
    const senzaSoldi = (await app.inject({ method: 'GET', url: '/dashboard/api/cerca?q=d1', headers: cookie(['assistenza'], ['1201170000006998'], 'anna') })).json();
    expect(senzaSoldi.documenti).toEqual([]);
    await app.close();
  });

  it('risposte rapide: le gestisce solo owner, le leggono tutti nell\'ambito, tolte = disattivate', async () => {
    const { app } = await portale();
    const h = { ...OWNER, ...scrive };
    const a = (await app.inject({ method: 'POST', url: '/dashboard/api/risposte-rapide', headers: h, payload: { nome: 'Presa in carico', testo: 'Ciao {{cliente}}, ce ne occupiamo noi. {{agente}}' } })).json().id;
    await app.inject({ method: 'POST', url: '/dashboard/api/risposte-rapide', headers: h, payload: { nome: 'Solo reti', testo: 'Testo', business: '901510121735' } });
    const ass = cookie(['assistenza'], ['1201170000006998'], 'anna');
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/risposte-rapide', headers: ass })).json().risposte.map((r: { nome: string }) => r.nome)).toEqual(['Presa in carico']);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/risposte-rapide', headers: OWNER })).json().risposte).toHaveLength(2);
    expect((await app.inject({ method: 'POST', url: '/dashboard/api/risposte-rapide', headers: { ...ass, ...scrive }, payload: { nome: 'x', testo: 'y' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PATCH', url: `/dashboard/api/risposte-rapide/${a}`, headers: h, payload: { nome: 'Presa in carico 2' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/dashboard/api/risposte-rapide/${a}`, headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `/dashboard/api/risposte-rapide/${a}`, headers: h })).statusCode).toBe(404);
    expect((await admin.query('SELECT count(*)::int AS n FROM risposte_rapide WHERE NOT attivo')).rows[0].n).toBe(1);
    await app.close();
  });
});

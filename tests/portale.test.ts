// Portale operativo (#46): SLA a piani, fatturazione in lettura, ricerca, risposte rapide. CRM e ticket non sono nel DB (#59, #74): liste vuote e scritture 501 (S3).
// La sessione si firma direttamente con il segreto di prova: il giro di login con Keycloak è già coperto da dashboard.test.ts.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { scadenze, PIANO_NESSUNO } from '../src/ticket.js';
import { leggiSla } from '../src/sla.js';
import { inCsv } from '../src/crm-ops.js';
import { creaBackendHttp } from '../src/ticket-backend.js';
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
  TICKET_BACKEND_URL_HEYCIAR: 'http://heyciar-backend.platform.svc.cluster.local:8080/api/ticket',
  TICKET_BACKEND_TOKEN_HEYCIAR: 'backend-heyciar-token-di-prova-almeno-32-caratteri',
};

/** Come in produzione: 1201170000006998 senza piano a pagamento è senza SLA (best effort). */
const senzaSlaPerHeyciar = () => admin.query(`UPDATE sla_business SET piano_predefinito = 'nessuno' WHERE business = '1201170000006998'`);
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], business: string[] | null = null, sub = 'u1') => ({
  cookie: `dash_sess=${firma({ sub, nome: `Utente ${sub}`, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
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

  it('heyciar: piani 48h, 3g, 5g, 7g; il piano ha termini fissi e la priorità non li cambia', async () => {
    const c = await sla();
    expect(Object.keys(c.business['1201170000006998']!.piani).sort()).toEqual(['3g', '48h', '5g', '7g']);
    const normale = scadenze(c, '1201170000006998', 'normale', t0, '48h');
    const urgente = scadenze(c, '1201170000006998', 'urgente', t0, '48h');
    expect(normale.risoluzione!.toISOString()).toBe('2026-11-03T10:00:00.000Z');
    expect(urgente.risoluzione!.toISOString()).toBe(normale.risoluzione!.toISOString());
    expect(scadenze(c, '1201170000006998', 'normale', t0, '7g').risoluzione!.toISOString()).toBe('2026-11-08T10:00:00.000Z');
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
  it('configurazione: backend https (http solo nel cluster) con token; le regole SLA non sono più nelle variabili', () => {
    expect(() => cfgTest({ ...ENV_DASH, TICKET_BACKEND_URL_HEYCIAR: 'http://example.org/api' })).toThrow('https');
    expect(() => cfgTest({ ...ENV_DASH, TICKET_BACKEND_TOKEN_HEYCIAR: undefined as never })).toThrow('TICKET_BACKEND_TOKEN_HEYCIAR');
    expect(() => cfgTest({ ...ENV_DASH, TICKET_BACKEND_URL_HEYCIAR: 'https://user:pw@example.org/api' })).toThrow('credenziali');
    expect(cfgTest(ENV_DASH).ticket.fonti.heyciar!.backend!.url).toBe('http://heyciar-backend.platform.svc.cluster.local:8080/api/ticket');
    expect(cfgTest({ TICKET_SYNC_MIN: '2' }).ticket.syncMin).toBe(2);
  });
});

describe('impostazioni SLA dal portale (#46)', () => {
  const url = '/dashboard/api/impostazioni/sla';
  const heyciar = { business: '1201170000006998', standard: null, piano_predefinito: 'nessuno', piani: [{ piano: '48h', prima_risposta_ore: 24, risoluzione_ore: 48 }, { piano: '3g', prima_risposta_ore: 36, risoluzione_ore: 72 }] };
  const reti = (extra: Record<string, unknown> = {}) => ({ business: '901510121735', standard: { prima_risposta_ore: 8, risoluzione_ore: 24 }, piano_predefinito: null, piani: [{ piano: 'oro', prima_risposta_ore: 2, risoluzione_ore: 4 }], ...extra });
  const put = (app: Awaited<ReturnType<typeof portale>>['app'], body: unknown, h: Record<string, string> = { ...OWNER, ...scrive }) => app.inject({ method: 'PUT', url, headers: h, payload: body as never });

  it('lettura: valori di partenza, piani di heyciar e anche le attività senza regole', async () => {
    const { app } = await portale();
    const r = (await app.inject({ method: 'GET', url, headers: OWNER })).json();
    expect(r.predefinito).toEqual({ prima_risposta_ore: 24, risoluzione_ore: 72 });
    const h = r.business.find((b: { business: string }) => b.business === '1201170000006998');
    expect(h.piano_predefinito).toBe('nessuno');
    expect(h.piani.map((p: { piano: string }) => p.piano).sort()).toEqual(['3g', '48h', '5g', '7g']);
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
    const r = await put(app, { predefinito: { prima_risposta_ore: 24, risoluzione_ore: 72 }, business: [{ ...heyciar, piani: [{ piano: '3g', prima_risposta_ore: 36, risoluzione_ore: 72 }] }] });
    expect(r.statusCode).toBe(200);
    const sla = await leggiSla(pool);
    expect((await admin.query(`SELECT piano, attivo FROM sla_piani WHERE business = '1201170000006998' ORDER BY piano`)).rows).toEqual([
      { piano: '3g', attivo: true }, { piano: '48h', attivo: false }, { piano: '5g', attivo: false }, { piano: '7g', attivo: false },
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
    expect(r.per_business['1201170000006998'].sort()).toEqual(['3g', '48h', '5g', '7g', 'nessuno']);
    expect(r.predefiniti['1201170000006998']).toBe('nessuno');
    await app.close();
  });
});

describe('client dei backend ticket (disattivato: nessun ticket nel DB, #74)', () => {
  it('il client HTTP legge con prudenza e non perde il token negli errori', async () => {
    const chiamate: { url: string; auth: string }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      chiamate.push({ url, auth: String((init.headers as Record<string, string>).Authorization) });
      if (url.includes('/tickets?')) return new Response(JSON.stringify({ tickets: [{ id: 5, oggetto: 'Ok', aperto_il: '2026-11-01T10:00:00Z', stato: 'boh' }, { id: 'a b;x', oggetto: 'cattivo', aperto_il: '2026-11-01T10:00:00Z' }, { oggetto: 'senza id' }] }), { status: 200 });
      return new Response('{}', { status: 500 });
    }) as unknown as typeof fetch;
    const b = creaBackendHttp({ url: 'https://b.example.org/api', token: 'tok-segretissimo-di-prova-123456789012', fetchFn });
    const t = await b.elenca(new Date('2026-11-01T00:00:00Z'));
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ id: '5', stato: 'aperto', priorita: 'normale' });
    expect(chiamate[0]!.url).toContain('aggiornati_dopo=2026-11-01T00%3A00%3A00.000Z');
    expect(chiamate[0]!.auth).toBe('Bearer tok-segretissimo-di-prova-123456789012');
    await expect(b.aggiorna('5', { stato: 'chiuso' })).rejects.toThrow('500');
    await expect(b.aggiorna('5', { stato: 'chiuso' })).rejects.not.toThrow('tok-segretissimo');
  });
});

describe('CRM e ticket: liste vuote e scritture 501 finché non sono su ClickUp (S3, #72)', () => {
  const P = '/dashboard/api';

  it('liste vuote con la forma di sempre', async () => {
    const { app } = await portale();
    const get = async (url: string) => (await app.inject({ method: 'GET', url: `${P}${url}`, headers: OWNER })).json();
    expect(await get('/ticket')).toEqual({ totale: 0, ticket: [] });
    expect(await get('/clienti')).toEqual({ totale: 0, clienti: [] });
    expect(await get('/attivita')).toEqual({ totale: 0, attivita: [] });
    expect(await get('/clienti-duplicati')).toEqual({ duplicati: [] });
    expect(await get('/viste?sezione=ticket')).toEqual({ viste: [] });
    expect(await get('/kpi/assegnatari')).toEqual({ assegnatari: [] });
    const opp = await get('/opportunita');
    expect(opp.opportunita).toEqual([]);
    expect(opp.per_fase.map((f: { fase: string }) => f.fase)).toEqual(['nuova', 'contattato', 'proposta', 'trattativa', 'vinta', 'persa']);
    expect(await get('/ticket-viste')).toEqual({ aperti: 0, da_prendere: 0, non_assegnati: 0, miei: 0, in_attesa: 0, sla_scaduti: 0, sla_a_rischio: 0, risolti_7g: 0 });
    await app.close();
  });

  it('dettagli e scritture: 501 non_disponibile, con login, CSRF e (se serve) accesso recente come prima', async () => {
    const { app } = await portale();
    const h = { ...OWNER, ...scrive };
    const casi: [string, string][] = [
      ['GET', '/clienti/c1/scheda'], ['GET', '/ticket/heyciar%7Ch1/conversazione'], ['GET', '/ticket/heyciar%7Ch1'],
      ['POST', '/clienti'], ['PATCH', '/clienti/c1'], ['PUT', '/clienti/c1/piano-sla'], ['POST', '/clienti/c1/contatti'], ['PATCH', '/contatti/1'], ['DELETE', '/contatti/1'],
      ['POST', '/clienti/c1/note'], ['PATCH', '/note/1'], ['DELETE', '/note/1'], ['POST', '/attivita'], ['PATCH', '/attivita/1'], ['DELETE', '/attivita/1'],
      ['POST', '/opportunita'], ['PATCH', '/opportunita/1'], ['POST', '/viste'], ['DELETE', '/viste/1'],
      ['POST', '/ticket'], ['PATCH', '/ticket/heyciar%7Ch1'], ['POST', '/ticket/heyciar%7Ch1/messaggi'], ['POST', '/ticket/bulk'],
    ];
    for (const [method, url] of casi) {
      const r = await app.inject({ method: method as 'GET', url: `${P}${url}`, headers: h, payload: method === 'GET' || method === 'DELETE' ? undefined : ({} as never) });
      expect([method, url, r.statusCode]).toEqual([method, url, 501]);
      expect(r.json().codice).toBe('non_disponibile');
    }
    // la sincronizzazione a richiesta non esiste più
    expect((await app.inject({ method: 'POST', url: `${P}/sync`, headers: h, payload: {} })).statusCode).toBe(404);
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

describe('ENV di prova', () => {
  it('i token di prova restano distinti da quelli del backend', () => {
    expect(ENV_TEST.OWNER_TOKEN).not.toBe(ENV_DASH.TICKET_BACKEND_TOKEN_HEYCIAR);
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

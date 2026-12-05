// Ticket lato server (A-T1): filtri e ordinamenti di GET /ticket, azioni su più ticket e KPI per assegnatario (#46, #47, #48, #58).
// Postgres reale; la sessione si firma con il segreto di prova (il giro di login con Keycloak è in dashboard.test.ts).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { BackendFinto, admin, cfgTest, costruisci, poolApp, svuota } from './helpers.js';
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
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], business: string[] | null = null, sub = 'u1') => ({
  cookie: `dash_sess=${firma({ sub, nome: `Utente ${sub}`, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };

async function portale(backend = new BackendFinto()) {
  const cfg = cfgTest(ENV_DASH);
  const t = await costruisci({ pool, cfg, operativo: { backends: { heyciar: backend } } });
  return { ...t, backend };
}
type App = Awaited<ReturnType<typeof portale>>['app'];

const ORE = 3600_000;
const fa = (ore: number) => new Date(Date.now() - ore * ORE);

interface T {
  ref: string;
  business?: string;
  fonte?: string;
  oggetto?: string;
  stato?: string;
  priorita?: string;
  apertoOreFa: number;
  /** ore dopo l'apertura */
  rispostaDopo?: number;
  risoltoDopo?: number;
  /** scadenze in ore dopo l'apertura (default 24 e 72); null = nessuna scadenza */
  slaRisposta?: number | null;
  slaRisoluzione?: number | null;
  assegnato?: string | null;
  email?: string | null;
  clienteTask?: string | null;
  clienteNome?: string | null;
  aggiornatoOreFa?: number;
  remoto?: boolean;
}
async function ins(t: T) {
  const aperto = fa(t.apertoOreFa);
  const dopo = (o?: number | null) => (o === undefined || o === null ? null : new Date(aperto.getTime() + o * ORE));
  const business = t.business ?? 'heyciar.it';
  const fonte = t.fonte ?? business.split('.')[0]!;
  await admin.query(
    `INSERT INTO ticket (ref, fonte, origine, id_remoto, business, oggetto, stato, priorita, aperto_il, prima_risposta_il, risolto_il, scade_prima_risposta, scade_risoluzione,
                         assegnato_a, cliente_email, cliente_task_id, cliente_nome, aggiornato_il)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [
      t.ref, fonte, t.remoto ? 'remoto' : 'locale', t.remoto ? t.ref.split('|')[1] : null, business, t.oggetto ?? `Oggetto ${t.ref}`, t.stato ?? 'aperto', t.priorita ?? 'normale', aperto,
      dopo(t.rispostaDopo), dopo(t.risoltoDopo), dopo(t.slaRisposta === undefined ? 24 : t.slaRisposta), dopo(t.slaRisoluzione === undefined ? 72 : t.slaRisoluzione),
      t.assegnato ?? null, t.email ?? null, t.clienteTask ?? null, t.clienteNome ?? null, t.aggiornatoOreFa === undefined ? new Date() : fa(t.aggiornatoOreFa),
    ],
  );
}

/** Sei ticket con tutte le caratteristiche utili ai filtri (ids in ordine di inserimento: T1 ... T6). */
async function popola() {
  // T1: in ritardo sulla prima risposta, urgente, assegnato a Elia, cliente c1
  await ins({ ref: 'heyciar|T1', oggetto: 'Accesso negato', priorita: 'urgente', apertoOreFa: 50, assegnato: 'Elia@x.it', email: 'Info@Rossi.it', clienteTask: 'c1', aggiornatoOreFa: 2 });
  // T2: in lavorazione, già risposto, nei tempi
  await ins({ ref: 'heyciar|T2', oggetto: 'Fattura errata', stato: 'in_lavorazione', apertoOreFa: 5, rispostaDopo: 1, assegnato: 'marco@x.it', aggiornatoOreFa: 1 });
  // T3: risolto in tempo
  await ins({ ref: 'serrandasu|T3', business: 'serrandasu.it', oggetto: 'Serranda bloccata', stato: 'risolto', priorita: 'bassa', apertoOreFa: 100, rispostaDopo: 1, risoltoDopo: 10, assegnato: 'elia@x.it', aggiornatoOreFa: 90 });
  // T4: scade tra circa un'ora (a rischio), non assegnato
  await ins({ ref: 'reti|T4', business: 'reti.gazzolaelia.it', oggetto: 'Hotspot lento', priorita: 'alta', apertoOreFa: 1, slaRisposta: 2, clienteNome: 'Verdi' });
  // T5: senza SLA, non assegnato
  await ins({ ref: 'dashboard|T5', fonte: 'dashboard', oggetto: 'Richiesta informazioni', apertoOreFa: 10, slaRisposta: null, slaRisoluzione: null });
  // T6: chiuso fuori tempo (risolto dopo la scadenza), assegnato a Marco
  await ins({ ref: 'serrandasu|T6', business: 'serrandasu.it', oggetto: 'Motore rotto', stato: 'chiuso', priorita: 'bassa', apertoOreFa: 200, rispostaDopo: 10, risoltoDopo: 100, assegnato: 'marco@x.it', aggiornatoOreFa: 100 });
}

const get = (app: App, query: Record<string, string>, h: Record<string, string> = OWNER) =>
  app.inject({ method: 'GET', url: '/dashboard/api/ticket', headers: h, query });
const refs = (r: { json: () => { ticket: { ref: string }[] } }) => r.json().ticket.map((t) => t.ref.split('|')[1]!);
const insieme = (r: Parameters<typeof refs>[0]) => refs(r).sort();
const iso = (ore: number) => fa(ore).toISOString();

describe('filtri di GET /ticket', () => {
  it('senza filtri: tutti, dal più recente (compatibilità)', async () => {
    await popola();
    const { app } = await portale();
    const r = await get(app, {});
    expect(r.statusCode).toBe(200);
    expect(r.json().totale).toBe(6);
    expect(refs(r)).toEqual(['T4', 'T2', 'T5', 'T1', 'T3', 'T6']);
    await app.close();
  });

  it('assegnato_a: elenco senza distinguere maiuscole, "-" per i non assegnati, anche insieme', async () => {
    await popola();
    const { app } = await portale();
    expect(insieme(await get(app, { assegnato_a: 'elia@x.it' }))).toEqual(['T1', 'T3']);
    expect(insieme(await get(app, { assegnato_a: 'ELIA@X.IT,marco@x.it' }))).toEqual(['T1', 'T2', 'T3', 'T6']);
    expect(insieme(await get(app, { assegnato_a: '-' }))).toEqual(['T4', 'T5']);
    expect(insieme(await get(app, { assegnato_a: '-,marco@x.it' }))).toEqual(['T2', 'T4', 'T5', 'T6']);
    expect(insieme(await get(app, { assegnato_a: 'sconosciuto@x.it' }))).toEqual([]);
    // "nessuno" non è più riservata: è un nome come un altro
    expect(insieme(await get(app, { assegnato_a: 'nessuno' }))).toEqual([]);
    await app.close();
  });

  it('parametri storici ancora validi: assegnato (contiene), non_assegnati, scaduti, a_rischio, da e a', async () => {
    await popola();
    const { app } = await portale();
    expect(insieme(await get(app, { assegnato: 'elia' }))).toEqual(['T1', 'T3']);
    expect(insieme(await get(app, { non_assegnati: 'true' }))).toEqual(['T4', 'T5']);
    expect(insieme(await get(app, { scaduti: 'true' }))).toEqual(['T1']);
    expect(insieme(await get(app, { a_rischio: 'true' }))).toEqual(['T4']);
    expect(insieme(await get(app, { da: iso(60), a: iso(8) }))).toEqual(['T1', 'T5']);
    expect(refs(await get(app, { ordine: 'vecchi' }))).toEqual(['T6', 'T3', 'T1', 'T5', 'T2', 'T4']);
    // storico "priorita": per priorità, a parità il più vecchio prima
    expect(refs(await get(app, { ordine: 'priorita' }))).toEqual(['T1', 'T4', 'T5', 'T2', 'T6', 'T3']);
    expect(refs(await get(app, { ordine: 'scadenza' }))[0]).toBe('T1');
    await app.close();
  });

  it('cliente: id della scheda oppure email normalizzata (maiuscole e spazi ignorati)', async () => {
    await popola();
    const { app } = await portale();
    expect(insieme(await get(app, { cliente: 'c1' }))).toEqual(['T1']);
    expect(insieme(await get(app, { cliente: ' INFO@rossi.it ' }))).toEqual(['T1']);
    expect(insieme(await get(app, { cliente: 'info@rossi.it' }))).toEqual(['T1']);
    expect(insieme(await get(app, { cliente: 'altro@rossi.it' }))).toEqual([]);
    expect(insieme(await get(app, { cliente: 'c999' }))).toEqual([]);
    await app.close();
  });

  it('intervalli su aperto_il, risolto_il, aggiornato_il (inizio incluso, fine esclusa)', async () => {
    await popola();
    const { app } = await portale();
    expect(insieme(await get(app, { aperto_da: iso(60) }))).toEqual(['T1', 'T2', 'T4', 'T5']);
    expect(insieme(await get(app, { aperto_a: iso(60) }))).toEqual(['T3', 'T6']);
    expect(insieme(await get(app, { aperto_da: iso(120), aperto_a: iso(60) }))).toEqual(['T3']);
    // T3 risolto 90 ore fa, T6 risolto 100 ore fa
    expect(insieme(await get(app, { risolto_da: iso(95) }))).toEqual(['T3']);
    expect(insieme(await get(app, { risolto_a: iso(95) }))).toEqual(['T6']);
    expect(insieme(await get(app, { risolto_da: iso(200), risolto_a: iso(50) }))).toEqual(['T3', 'T6']);
    // i non risolti non compaiono mai in un intervallo su risolto_il
    expect(insieme(await get(app, { risolto_da: iso(1000) }))).toEqual(['T3', 'T6']);
    expect(insieme(await get(app, { aggiornato_da: iso(3) }))).toEqual(['T1', 'T2', 'T4', 'T5']);
    expect(insieme(await get(app, { aggiornato_a: iso(50) }))).toEqual(['T3', 'T6']);
    expect(insieme(await get(app, { aggiornato_da: iso(95), aggiornato_a: iso(80) }))).toEqual(['T3']);
    // solo data: "a" è inclusivo, arriva alla mezzanotte seguente
    const oggi = new Date().toISOString().slice(0, 10);
    expect((await get(app, { aperto_da: oggi, aperto_a: oggi })).statusCode).toBe(200);
    await app.close();
  });

  it('sla: in_ritardo, a_rischio, ok, senza (anche più valori)', async () => {
    await popola();
    const { app } = await portale();
    expect(insieme(await get(app, { sla: 'in_ritardo' }))).toEqual(['T1']);
    expect(insieme(await get(app, { sla: 'a_rischio' }))).toEqual(['T4']);
    // T2 aperto e nei tempi, T3 chiuso rispettando le scadenze; T6 è chiuso ma risolto oltre la scadenza: non è ok (è violato)
    expect(insieme(await get(app, { sla: 'ok' }))).toEqual(['T2', 'T3']);
    expect(insieme(await get(app, { sla: 'senza' }))).toEqual(['T5']);
    // violato: chiuso con una scadenza superata (T6 risolto dopo i termini); T3 chiuso nei tempi no
    expect(insieme(await get(app, { sla: 'violato' }))).toEqual(['T6']);
    expect(insieme(await get(app, { sla: 'in_ritardo,senza' }))).toEqual(['T1', 'T5']);
    expect(insieme(await get(app, { sla: 'in_ritardo,a_rischio,ok,violato,senza' }))).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6']);
    await app.close();
  });

  it('priorità e fonte multiple, testo libero (con % e _ trattati come caratteri normali)', async () => {
    await popola();
    const { app } = await portale();
    expect(insieme(await get(app, { priorita: 'urgente,alta' }))).toEqual(['T1', 'T4']);
    expect(insieme(await get(app, { priorita: 'bassa' }))).toEqual(['T3', 'T6']);
    expect(insieme(await get(app, { fonte: 'heyciar,reti' }))).toEqual(['T1', 'T2', 'T4']);
    expect(insieme(await get(app, { fonte: 'dashboard' }))).toEqual(['T5']);
    expect(insieme(await get(app, { q: 'fattura' }))).toEqual(['T2']);
    expect(insieme(await get(app, { q: 'ROTT' }))).toEqual(['T6']);
    expect(insieme(await get(app, { q: 'verdi' }))).toEqual(['T4']);
    expect(insieme(await get(app, { q: '%' }))).toEqual([]);
    expect(insieme(await get(app, { q: '_' }))).toEqual([]);
    await app.close();
  });

  it('combinazioni: i filtri si sommano (AND), con la paginazione e il totale', async () => {
    await popola();
    const { app } = await portale();
    expect(insieme(await get(app, { stato: 'aperto', assegnato_a: '-' }))).toEqual(['T4', 'T5']);
    expect(insieme(await get(app, { stato: 'aperto', assegnato_a: '-', sla: 'senza' }))).toEqual(['T5']);
    expect(insieme(await get(app, { sla: 'ok', assegnato_a: 'elia@x.it', priorita: 'bassa', fonte: 'serrandasu', business: 'serrandasu.it' }))).toEqual(['T3']);
    expect(insieme(await get(app, { sla: 'ok', priorita: 'urgente' }))).toEqual([]);
    expect(insieme(await get(app, { assegnato_a: 'marco@x.it', stato: 'chiuso,risolto', aperto_a: iso(150) }))).toEqual(['T6']);
    const p = await get(app, { assegnato_a: 'elia@x.it,marco@x.it', ordine: 'aperto:asc', limite: '2', offset: '1' });
    expect(p.json().totale).toBe(4);
    expect(refs(p)).toEqual(['T3', 'T1']);
    await app.close();
  });

  it('ordinamento su più campi con whitelist', async () => {
    await popola();
    const { app } = await portale();
    // priorità (urgente prima), poi apertura dal più recente
    expect(refs(await get(app, { ordine: 'priorita:asc,aperto:desc' }))).toEqual(['T1', 'T4', 'T2', 'T5', 'T3', 'T6']);
    expect(refs(await get(app, { ordine: 'priorita:desc,aperto:asc' }))).toEqual(['T6', 'T3', 'T5', 'T2', 'T4', 'T1']);
    // assegnatario decrescente, i non assegnati in fondo, a parità l'id più recente
    expect(refs(await get(app, { ordine: 'assegnato:desc' }))).toEqual(['T6', 'T2', 'T3', 'T1', 'T5', 'T4']);
    // scadenza: prima la più vicina (anche già scaduta), poi senza scadenza o chiusi
    expect(refs(await get(app, { ordine: 'scadenza:asc' }))).toEqual(['T1', 'T4', 'T2', 'T6', 'T5', 'T3']);
    expect(refs(await get(app, { ordine: 'aggiornato:desc' }))[0]).toMatch(/^T[45]$/);
    expect(refs(await get(app, { ordine: 'risolto:desc' })).slice(0, 2)).toEqual(['T3', 'T6']);
    expect(refs(await get(app, { ordine: 'oggetto' }))).toEqual(['T1', 'T2', 'T4', 'T6', 'T5', 'T3']);
    expect(refs(await get(app, { ordine: 'stato:asc,oggetto:asc' }))).toEqual(['T1', 'T4', 'T5', 'T2', 'T3', 'T6']);
    await app.close();
  });

  it('i filtri valgono anche per le chiamate a token (/v1/ticket)', async () => {
    await popola();
    const { app } = await portale();
    const r = await app.inject({ method: 'GET', url: '/v1/ticket', headers: { authorization: `Bearer ${ENV_TEST.OWNER_TOKEN}` }, query: { sla: 'senza', assegnato_a: '-' } });
    expect(r.statusCode).toBe(200);
    expect(insieme(r)).toEqual(['T5']);
    await app.close();
  });

  it("l'ambito resta quello della sessione: chi vede solo un'attività non la supera con i filtri", async () => {
    await popola();
    const { app } = await portale();
    const serranda = cookie(['assistenza'], ['serrandasu.it'], 's1');
    expect(insieme(await get(app, { assegnato_a: '-,elia@x.it,marco@x.it' }, serranda))).toEqual(['T3', 'T6']);
    expect(insieme(await get(app, { business: 'heyciar.it' }, serranda))).toEqual([]);
    expect(insieme(await get(app, { cliente: 'info@rossi.it' }, serranda))).toEqual([]);
    await app.close();
  });

  it('input non validi: 400', async () => {
    await popola();
    const { app } = await portale();
    const cattivi: Record<string, string>[] = [
      { sla: 'boh' },
      { sla: 'in_ritardo,boh' },
      { priorita: 'estrema' },
      { stato: 'chiuso,boh' },
      { aperto_da: 'ieri' },
      { risolto_a: '2026-13-45' },
      { aggiornato_da: '31/12/2026' },
      { aperto_da: iso(1), aperto_a: iso(50) },
      { risolto_da: '2026-05-01', risolto_a: '2026-04-01' },
      { aperto_da: '2026-05-01T10:00:00Z', aperto_a: '2026-05-01T10:00:00Z' },
      { cliente: 'non valido!' },
      { cliente: 'a@b' },
      { cliente: 'x'.repeat(65) },
      { assegnato_a: 'x'.repeat(201) },
      { ordine: 'boh' },
      { ordine: 'aperto:sideways' },
      { ordine: 'aperto:asc:desc' },
      { ordine: 'constructor' },
      { ordine: '__proto__' },
      { ordine: 'aperto;DROP TABLE ticket' },
      { ordine: 'aperto,stato,priorita,business,oggetto' },
      { ordine: 'recenti,vecchi' },
      { limite: '0' },
      { limite: '201' },
      { offset: '-1' },
      { parametro_sconosciuto: '1' },
    ];
    for (const q of cattivi) {
      const r = await get(app, q);
      expect(r.statusCode, JSON.stringify(q)).toBe(400);
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM ticket')).rows[0].n).toBe(6);
    await app.close();
  });

  it('iniezione SQL: i valori restano parametri, mai testo della query', async () => {
    await popola();
    const { app } = await portale();
    const veleno = [`x'); DROP TABLE ticket; --`, `' OR '1'='1`, `' OR 1=1 --`, `"; DELETE FROM ticket; --`, `\\'; UPDATE ticket SET stato='chiuso'; --`];
    for (const v of veleno) {
      for (const campo of ['assegnato_a', 'q', 'business', 'fonte', 'assegnato', 'piano']) {
        const r = await get(app, { [campo]: v });
        expect(r.statusCode, `${campo}=${v}`).toBe(200);
        expect(r.json().totale, `${campo}=${v}`).toBe(0);
      }
      for (const campo of ['cliente', 'sla', 'priorita', 'stato', 'ordine', 'aperto_da', 'aggiornato_a', 'risolto_da']) {
        const r = await get(app, { [campo]: v });
        expect(r.statusCode, `${campo}=${v}`).toBe(400);
      }
    }
    // la tabella c'è ancora e nessun ticket è cambiato
    const dopo = (await admin.query('SELECT stato, count(*)::int AS n FROM ticket GROUP BY stato ORDER BY stato')).rows;
    expect(dopo).toEqual([{ stato: 'aperto', n: 3 }, { stato: 'chiuso', n: 1 }, { stato: 'in_lavorazione', n: 1 }, { stato: 'risolto', n: 1 }]);
    await app.close();
  });
});

// ------------------------------------------------------------------ azioni su più ticket

const bulk = (app: App, body: unknown, h: Record<string, string> = { ...OWNER, ...scrive }) =>
  app.inject({ method: 'POST', url: '/dashboard/api/ticket/bulk', headers: h, payload: body as never });
const riga = async (ref: string) => (await admin.query('SELECT stato, priorita, assegnato_a, risolto_il FROM ticket WHERE ref = $1', [ref])).rows[0];

describe('POST /dashboard/api/ticket/bulk', () => {
  it('assegna: ticket remoti (prima il backend, poi la copia) e locali insieme, con l\'esito di ognuno', async () => {
    await ins({ ref: 'heyciar|R1', apertoOreFa: 5, remoto: true });
    await ins({ ref: 'heyciar|R2', apertoOreFa: 6, remoto: true, assegnato: 'vecchio@x.it' });
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app, backend } = await portale();
    const r = await bulk(app, { refs: ['heyciar|R1', 'heyciar|R2', 'reti|L1', 'heyciar|NONC'], azione: 'assegna', valore: ' marco@x.it ' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ azione: 'assegna', totale: 4, riusciti: 3, falliti: 1 });
    expect(r.json().esiti).toEqual([
      { ref: 'heyciar|R1', ok: true },
      { ref: 'heyciar|R2', ok: true },
      { ref: 'reti|L1', ok: true },
      { ref: 'heyciar|NONC', ok: false, codice: 404, errore: 'ticket non trovato' },
    ]);
    // il backend riceve solo i remoti
    expect(backend.chiamate.filter((c) => c.op === 'aggiorna').map((c) => [c.id, c.dati]).sort()).toEqual([['R1', { assegnato_a: 'marco@x.it' }], ['R2', { assegnato_a: 'marco@x.it' }]]);
    for (const ref of ['heyciar|R1', 'heyciar|R2', 'reti|L1']) expect((await riga(ref)).assegnato_a).toBe('marco@x.it');
    const ev = (await admin.query(`SELECT count(*)::int AS n FROM ticket_eventi WHERE tipo = 'assegnato' AND da = 'owner@example.org'`)).rows[0].n;
    expect(ev).toBe(3);
    await app.close();
  });

  it('assegna con valore vuoto toglie l\'assegnatario; chi ha già il valore chiesto resta "invariato" senza chiamare il backend', async () => {
    await ins({ ref: 'heyciar|R1', apertoOreFa: 5, remoto: true, assegnato: 'marco@x.it' });
    await ins({ ref: 'heyciar|R2', apertoOreFa: 6, remoto: true });
    const { app, backend } = await portale();
    const r = await bulk(app, { refs: ['heyciar|R1', 'heyciar|R2'], azione: 'assegna', valore: '' });
    expect(r.json().esiti).toEqual([{ ref: 'heyciar|R1', ok: true }, { ref: 'heyciar|R2', ok: true, invariato: true }]);
    expect(backend.chiamate.filter((c) => c.op === 'aggiorna')).toEqual([{ op: 'aggiorna', id: 'R1', dati: { assegnato_a: null } }]);
    expect((await riga('heyciar|R1')).assegnato_a).toBeNull();
    await app.close();
  });

  it('stato e priorità: per i remoti vanno al backend, risolvere fissa risolto_il, la priorità ricalcola le scadenze', async () => {
    await ins({ ref: 'heyciar|R1', apertoOreFa: 5, remoto: true });
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app, backend } = await portale();
    const s = await bulk(app, { refs: ['heyciar|R1', 'reti|L1'], azione: 'stato', valore: 'risolto' });
    expect(s.json()).toMatchObject({ riusciti: 2, falliti: 0 });
    expect(backend.chiamate.filter((c) => c.op === 'aggiorna').map((c) => c.dati)).toEqual([{ stato: 'risolto' }]);
    for (const ref of ['heyciar|R1', 'reti|L1']) {
      const x = await riga(ref);
      expect(x.stato).toBe('risolto');
      expect(x.risolto_il).not.toBeNull();
    }
    const before = (await admin.query(`SELECT scade_prima_risposta FROM ticket WHERE ref = 'reti|L1'`)).rows[0].scade_prima_risposta as Date;
    const p = await bulk(app, { refs: ['reti|L1'], azione: 'priorita', valore: 'urgente' });
    expect(p.json()).toMatchObject({ riusciti: 1 });
    const dopo = (await admin.query(`SELECT priorita, scade_prima_risposta FROM ticket WHERE ref = 'reti|L1'`)).rows[0];
    expect(dopo.priorita).toBe('urgente');
    expect(dopo.scade_prima_risposta.getTime()).toBeLessThan(before.getTime());
    await app.close();
  });

  it('errori parziali: backend giù o non configurato falliscono (copia intatta), gli altri passano', async () => {
    await ins({ ref: 'heyciar|R1', apertoOreFa: 5, remoto: true });
    await ins({ ref: 'serrandasu|R9', business: 'serrandasu.it', apertoOreFa: 5, remoto: true });
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app, backend } = await portale();
    backend.giu = true;
    const r = await bulk(app, { refs: ['heyciar|R1', 'serrandasu|R9', 'reti|L1'], azione: 'stato', valore: 'in_lavorazione' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ totale: 3, riusciti: 1, falliti: 2 });
    const [a, b, c] = r.json().esiti;
    expect(a).toMatchObject({ ref: 'heyciar|R1', ok: false, codice: 502 });
    expect(b).toMatchObject({ ref: 'serrandasu|R9', ok: false, codice: 502 });
    expect(b.errore).toContain('non configurato');
    expect(c).toEqual({ ref: 'reti|L1', ok: true });
    expect((await riga('heyciar|R1')).stato).toBe('aperto');
    expect((await riga('serrandasu|R9')).stato).toBe('aperto');
    expect((await riga('reti|L1')).stato).toBe('in_lavorazione');
    // a backend tornato su, lo stesso gruppo riesce
    backend.giu = false;
    const ancora = await bulk(app, { refs: ['heyciar|R1'], azione: 'stato', valore: 'in_lavorazione' });
    expect(ancora.json()).toMatchObject({ riusciti: 1 });
    expect((await riga('heyciar|R1')).stato).toBe('in_lavorazione');
    await app.close();
  });

  it('permessi: solo chi può scrivere sui ticket (owner, assistenza); CSRF e sessione obbligatori', async () => {
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app } = await portale();
    const corpo = { refs: ['reti|L1'], azione: 'assegna', valore: 'x@x.it' };
    expect((await bulk(app, corpo, { ...cookie(['amministrazione'], null, 'a1'), ...scrive })).statusCode).toBe(403);
    expect((await bulk(app, corpo, OWNER)).statusCode).toBe(403); // senza intestazione CSRF
    expect((await bulk(app, corpo, { ...OWNER, 'x-richiesta': 'portale', origin: 'https://altro.example.com' })).statusCode).toBe(403);
    expect((await bulk(app, corpo, { ...scrive })).statusCode).toBe(401);
    expect((await riga('reti|L1')).assegnato_a).toBeNull();
    expect((await bulk(app, corpo, { ...cookie(['assistenza'], ['reti.gazzolaelia.it'], 'as1'), ...scrive })).statusCode).toBe(200);
    expect((await riga('reti|L1')).assegnato_a).toBe('x@x.it');
    await app.close();
  });

  it('attività non consentita: per quel ticket è 404 come nel PATCH singolo (non rivela che esiste) e il backend non viene toccato', async () => {
    await ins({ ref: 'heyciar|R1', apertoOreFa: 5, remoto: true });
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app, backend } = await portale();
    const solo = { ...cookie(['assistenza'], ['reti.gazzolaelia.it'], 'as2'), ...scrive };
    const r = await bulk(app, { refs: ['heyciar|R1', 'reti|L1'], azione: 'priorita', valore: 'alta' }, solo);
    expect(r.statusCode).toBe(200);
    expect(r.json().esiti).toEqual([{ ref: 'heyciar|R1', ok: false, codice: 404, errore: 'ticket non trovato' }, { ref: 'reti|L1', ok: true }]);
    // identico a un ticket che non esiste
    expect((await bulk(app, { refs: ['heyciar|NONC'], azione: 'priorita', valore: 'alta' }, solo)).json().esiti[0]).toEqual({ ref: 'heyciar|NONC', ok: false, codice: 404, errore: 'ticket non trovato' });
    expect(backend.chiamate.filter((c) => c.op === 'aggiorna')).toEqual([]);
    expect((await riga('heyciar|R1')).priorita).toBe('normale');
    expect((await riga('reti|L1')).priorita).toBe('alta');
    // un utente senza alcuna attività non modifica nulla
    const nessuna = await bulk(app, { refs: ['reti|L1'], azione: 'priorita', valore: 'bassa' }, { ...cookie(['assistenza'], [], 'as3'), ...scrive });
    expect(nessuna.json().esiti[0]).toMatchObject({ ok: false, codice: 404 });
    await app.close();
  });

  it('audit: una riga per richiesta (ticket.bulk) con azione, valore e conteggi, senza i ref; anche se tutto fallisce', async () => {
    await ins({ ref: 'heyciar|R1', apertoOreFa: 5, remoto: true });
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app } = await portale();
    await bulk(app, { refs: ['heyciar|R1', 'reti|L1', 'reti|NONC'], azione: 'stato', valore: 'in_lavorazione' });
    await bulk(app, { refs: ['reti|NONC'], azione: 'priorita', valore: 'alta' });
    // le richieste respinte (400, 403) non scrivono nulla
    await bulk(app, { refs: ['reti|L1'], azione: 'stato', valore: 'boh' });
    await bulk(app, { refs: ['reti|L1'], azione: 'stato', valore: 'chiuso' }, { ...cookie(['amministrazione'], null, 'a1'), ...scrive });
    const righe = (await admin.query(`SELECT chi, ruolo, azione, oggetto, business, dettagli FROM audit_log WHERE azione = 'ticket.bulk' ORDER BY id`)).rows;
    expect(righe).toEqual([
      { chi: 'owner', ruolo: 'owner', azione: 'ticket.bulk', oggetto: null, business: null, dettagli: { azione: 'stato', valore: 'in_lavorazione', riusciti: 2, falliti: 1 } },
      { chi: 'owner', ruolo: 'owner', azione: 'ticket.bulk', oggetto: null, business: null, dettagli: { azione: 'priorita', valore: 'alta', riusciti: 0, falliti: 1 } },
    ]);
    expect(JSON.stringify(righe)).not.toContain('R1');
    await app.close();
  });

  it('audit di "assegna": mai il nome o l\'email dell\'assegnatario, solo assegnato o rimosso', async () => {
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app } = await portale();
    await bulk(app, { refs: ['reti|L1'], azione: 'assegna', valore: 'Marco.Segreto@example.org' });
    await bulk(app, { refs: ['reti|L1'], azione: 'assegna', valore: '' });
    const righe = (await admin.query(`SELECT dettagli FROM audit_log WHERE azione = 'ticket.bulk' ORDER BY id`)).rows;
    expect(righe.map((r) => r.dettagli)).toEqual([
      { azione: 'assegna', valore: 'assegnato', riusciti: 1, falliti: 0 },
      { azione: 'assegna', valore: 'rimosso', riusciti: 1, falliti: 0 },
    ]);
    expect(JSON.stringify((await admin.query('SELECT * FROM audit_log')).rows).toLowerCase()).not.toContain('marco.segreto');
    await app.close();
  });

  it('al massimo 4 chiamate al backend insieme; 200 esiti, nell\'ordine dei ref', async () => {
    await admin.query(
      `INSERT INTO ticket (ref, fonte, origine, id_remoto, business, oggetto, scade_prima_risposta, scade_risoluzione)
       SELECT 'heyciar|P' || g, 'heyciar', 'remoto', 'P' || g, 'heyciar.it', 'Parallelo ' || g, now() + interval '24 hours', now() + interval '72 hours' FROM generate_series(1, 200) g`,
    );
    const backend = new BackendFinto();
    backend.ritardoMs = 15;
    const { app } = await portale(backend);
    const tutti = Array.from({ length: 200 }, (_, i) => `heyciar|P${i + 1}`);
    const r = await bulk(app, { refs: tutti, azione: 'stato', valore: 'in_lavorazione' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ totale: 200, riusciti: 200, falliti: 0 });
    expect(r.json().esiti.map((e: { ref: string }) => e.ref)).toEqual(tutti);
    expect(backend.chiamate.filter((c) => c.op === 'aggiorna')).toHaveLength(200);
    expect(backend.picco).toBeLessThanOrEqual(4);
    expect(backend.picco).toBeGreaterThan(1); // il parallelismo c'è davvero
    expect(backend.inCorso).toBe(0);
    await app.close();
  }, 60_000);

  it('richieste non valide: 400 senza modificare nulla', async () => {
    await ins({ ref: 'reti|L1', business: 'reti.gazzolaelia.it', apertoOreFa: 7 });
    const { app } = await portale();
    const ok = { refs: ['reti|L1'], azione: 'stato', valore: 'chiuso' };
    const cattivi: unknown[] = [
      { ...ok, refs: [] },
      { ...ok, refs: Array.from({ length: 201 }, (_, i) => `reti|${i}`) },
      { ...ok, refs: ['reti|L1', 3] },
      { ...ok, refs: [''] },
      { ...ok, azione: 'elimina' },
      { ...ok, valore: 'boh' },
      { ...ok, valore: '' },
      { ...ok, azione: 'priorita', valore: 'estrema' },
      { ...ok, azione: 'stato', valore: `chiuso'; DROP TABLE ticket; --` },
      { ...ok, extra: 1 },
      { refs: ['reti|L1'], azione: 'stato' },
      { azione: 'stato', valore: 'chiuso' },
    ];
    for (const c of cattivi) expect((await bulk(app, c)).statusCode, JSON.stringify(c).slice(0, 80)).toBe(400);
    expect((await riga('reti|L1')).stato).toBe('aperto');
    await app.close();
  });

  it('fino a 200 ticket in una richiesta; i ref doppi contano una volta sola', async () => {
    await admin.query(
      `INSERT INTO ticket (ref, fonte, origine, business, oggetto, scade_prima_risposta, scade_risoluzione)
       SELECT 'reti|B' || g, 'reti', 'locale', 'reti.gazzolaelia.it', 'Bulk ' || g, now() + interval '24 hours', now() + interval '72 hours' FROM generate_series(1, 200) g`,
    );
    const { app } = await portale();
    const tutti = Array.from({ length: 200 }, (_, i) => `reti|B${i + 1}`);
    const r = await bulk(app, { refs: tutti, azione: 'assegna', valore: 'massa@x.it' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ totale: 200, riusciti: 200, falliti: 0 });
    expect((await admin.query(`SELECT count(*)::int AS n FROM ticket WHERE assegnato_a = 'massa@x.it'`)).rows[0].n).toBe(200);
    const doppi = await bulk(app, { refs: ['reti|B1', 'reti|B1', 'reti|B2'], azione: 'stato', valore: 'chiuso' });
    expect(doppi.json()).toMatchObject({ totale: 2, riusciti: 2 });
    await app.close();
  }, 60_000);
});

// ------------------------------------------------------------------ KPI per assegnatario

const kpi = (app: App, query: Record<string, string> = {}, h: Record<string, string> = OWNER) => app.inject({ method: 'GET', url: '/dashboard/api/kpi/assegnatari', headers: h, query });

/** Ticket costruiti a mano: ogni valore atteso si può verificare a mente (vedi i commenti). */
const SCENARIO: T[] = [
  // elia
  { ref: 'heyciar|E1', stato: 'risolto', apertoOreFa: 100, rispostaDopo: 2, risoltoDopo: 10, assegnato: 'elia' }, // risposta nei tempi, risolto 90 ore fa
  { ref: 'heyciar|E2', stato: 'chiuso', apertoOreFa: 240, rispostaDopo: 30, risoltoDopo: 40, assegnato: 'elia' }, // risposta oltre la scadenza (24h), risolto 200 ore fa
  { ref: 'heyciar|E3', stato: 'in_lavorazione', apertoOreFa: 10, rispostaDopo: 1, assegnato: 'elia' }, // risposta nei tempi
  { ref: 'heyciar|E4', apertoOreFa: 50, assegnato: 'elia' }, // nessuna risposta e scadenza superata: valutato, non rispettato
  { ref: 'heyciar|E5', apertoOreFa: 5, assegnato: 'elia' }, // nessuna risposta, scadenza ancora lontana: non valutato
  { ref: 'heyciar|E6', apertoOreFa: 24 * 60, assegnato: 'elia', slaRisposta: null, slaRisoluzione: null }, // vecchio di 60 giorni: conta solo tra gli aperti ora
  { ref: 'serrandasu|E7', business: 'serrandasu.it', apertoOreFa: 2, assegnato: 'elia' }, // altra attività
  // marco
  { ref: 'heyciar|M1', stato: 'risolto', apertoOreFa: 20, rispostaDopo: 1, risoltoDopo: 5, assegnato: 'marco' },
  { ref: 'heyciar|M2', stato: 'risolto', apertoOreFa: 40, rispostaDopo: 3, risoltoDopo: 10, assegnato: 'marco' },
  { ref: 'heyciar|M3', apertoOreFa: 8, rispostaDopo: 4, slaRisposta: null, slaRisoluzione: null, assegnato: 'marco' }, // senza SLA: conta nella mediana, non nello SLA
  // non assegnati
  { ref: 'heyciar|N1', apertoOreFa: 3 },
  // anna: solo un ticket vecchio e chiuso, fuori da ogni periodo: non compare
  { ref: 'heyciar|A1', stato: 'chiuso', apertoOreFa: 24 * 90, rispostaDopo: 1, risoltoDopo: 5, assegnato: 'anna' },
];
let T0 = Date.now();
const POPOLA_KPI = () => {
  T0 = Date.now();
  return Promise.all(SCENARIO.map(ins));
};

/** Calcolo atteso, scritto a parte e in JS (non in SQL): stesse definizioni di kpiTicket applicate ai dati dello scenario. */
function atteso(giorni: number, business?: string) {
  const adesso = Date.now();
  const da = adesso - giorni * 24 * ORE;
  const nel = (t: number | null) => t !== null && t >= da && t < adesso;
  const righe = new Map<string | null, { aperti: number; risolti: number; arrivati: number; risposte: number[]; valutati: number; rispettati: number }>();
  for (const t of SCENARIO.filter((x) => !business || (x.business ?? 'heyciar.it') === business)) {
    // gli orari dei ticket sono relativi all'istante in cui sono stati inseriti (T0), il periodo a quello della richiesta
    const aperto = T0 - t.apertoOreFa * ORE;
    const risolto = t.risoltoDopo === undefined ? null : aperto + t.risoltoDopo * ORE;
    const risposta = t.rispostaDopo === undefined ? null : aperto + t.rispostaDopo * ORE;
    const scadenza = t.slaRisposta === null ? null : aperto + (t.slaRisposta ?? 24) * ORE;
    const k = t.assegnato ?? null;
    const r = righe.get(k) ?? righe.set(k, { aperti: 0, risolti: 0, arrivati: 0, risposte: [], valutati: 0, rispettati: 0 }).get(k)!;
    if (!['risolto', 'chiuso'].includes(t.stato ?? 'aperto')) r.aperti++;
    if (nel(risolto)) r.risolti++;
    if (nel(aperto)) {
      r.arrivati++;
      if (risposta !== null) r.risposte.push((risposta - aperto) / ORE);
      if (scadenza !== null && (risposta !== null || scadenza < adesso)) r.valutati++;
      if (risposta !== null && scadenza !== null && risposta <= scadenza) r.rispettati++;
    }
  }
  const mediana = (v: number[]) => {
    if (!v.length) return null;
    const s = [...v].sort((a, b) => a - b);
    const m = (s.length - 1) / 2;
    return Math.round(((s[Math.floor(m)]! + s[Math.ceil(m)]!) / 2) * 10) / 10;
  };
  return [...righe]
    .filter(([, r]) => r.aperti + r.risolti + r.arrivati > 0)
    .map(([nome, r]) => ({
      assegnato_a: nome,
      aperti_ora: r.aperti,
      risolti: r.risolti,
      arrivati: r.arrivati,
      prima_risposta_mediana_ore: mediana(r.risposte),
      sla_risposta_valutati: r.valutati,
      sla_risposta_rispettati: r.rispettati,
      sla_risposta_pct: r.valutati === 0 ? null : Math.round((r.rispettati / r.valutati) * 1000) / 10,
    }));
}
const perNome = <X extends { assegnato_a: string | null }>(v: X[]) => [...v].sort((a, b) => (a.assegnato_a ?? '￿').localeCompare(b.assegnato_a ?? '￿'));

describe('GET /dashboard/api/kpi/assegnatari', () => {
  it('30 giorni: valori verificati a mano', async () => {
    await POPOLA_KPI();
    const { app } = await portale();
    const r = await kpi(app, { giorni: '30' });
    expect(r.statusCode).toBe(200);
    const { assegnatari, giorni } = r.json();
    expect(giorni).toBe(30);
    // elia: aperti ora E3, E4, E5, E6, E7 = 5; risolti E1, E2 = 2; arrivati E1-E5 e E7 = 6; mediana (E1 2h, E2 30h, E3 1h) = 2h;
    //       valutati E1, E2, E3, E4 = 4, rispettati E1, E3 = 2 (50%); E7 ha scadenza lontana e nessuna risposta: non valutato
    expect(assegnatari.find((x: { assegnato_a: string }) => x.assegnato_a === 'elia')).toEqual({
      assegnato_a: 'elia', aperti_ora: 5, risolti: 2, arrivati: 6, prima_risposta_mediana_ore: 2, sla_risposta_valutati: 4, sla_risposta_rispettati: 2, sla_risposta_pct: 50,
    });
    // marco: aperto solo M3; risolti M1, M2; mediana (1h, 3h, 4h) = 3h; SLA M1, M2 rispettati, M3 senza SLA: 2 su 2
    expect(assegnatari.find((x: { assegnato_a: string }) => x.assegnato_a === 'marco')).toEqual({
      assegnato_a: 'marco', aperti_ora: 1, risolti: 2, arrivati: 3, prima_risposta_mediana_ore: 3, sla_risposta_valutati: 2, sla_risposta_rispettati: 2, sla_risposta_pct: 100,
    });
    // non assegnati: una riga con assegnato_a null, sempre in fondo
    expect(assegnatari.at(-1)).toEqual({ assegnato_a: null, aperti_ora: 1, risolti: 0, arrivati: 1, prima_risposta_mediana_ore: null, sla_risposta_valutati: 0, sla_risposta_rispettati: 0, sla_risposta_pct: null });
    // anna ha solo un ticket di 90 giorni fa, chiuso: non compare
    expect(assegnatari.map((x: { assegnato_a: string | null }) => x.assegnato_a)).toEqual(['elia', 'marco', null]);
    await app.close();
  });

  it('coincide con il calcolo atteso per 7, 30 e 90 giorni e per attività', async () => {
    await POPOLA_KPI();
    const { app } = await portale();
    for (const g of [7, 30, 90]) {
      const r = await kpi(app, { giorni: String(g) });
      expect(perNome(r.json().assegnatari), `${g} giorni`).toEqual(perNome(atteso(g)));
    }
    // 7 giorni: E2 (arrivato 240 ore fa, risolto 200 ore fa) esce dal periodo, E1 resta
    const sette = (await kpi(app, { giorni: '7' })).json().assegnatari.find((x: { assegnato_a: string }) => x.assegnato_a === 'elia');
    expect(sette).toMatchObject({ risolti: 1, arrivati: 5, prima_risposta_mediana_ore: 1.5, sla_risposta_valutati: 3, sla_risposta_rispettati: 2, sla_risposta_pct: 66.7 });
    // default: 30 giorni
    expect((await kpi(app)).json().giorni).toBe(30);
    // filtro attività
    const s = await kpi(app, { business: 'serrandasu.it' });
    expect(s.json().assegnatari).toEqual(atteso(30, 'serrandasu.it'));
    expect(s.json().assegnatari).toEqual([{ assegnato_a: 'elia', aperti_ora: 1, risolti: 0, arrivati: 1, prima_risposta_mediana_ore: null, sla_risposta_valutati: 0, sla_risposta_rispettati: 0, sla_risposta_pct: null }]);
    const piu = await kpi(app, { business: 'serrandasu.it,reti.gazzolaelia.it' });
    expect(piu.json().assegnatari).toHaveLength(1);
    await app.close();
  });

  it('i valori sono gli stessi di /kpi/ticket quando tutti i ticket hanno un solo assegnatario', async () => {
    await POPOLA_KPI();
    const { app } = await portale();
    const tot = (await app.inject({ method: 'GET', url: '/dashboard/api/kpi/ticket', headers: OWNER, query: { giorni: '30' } })).json().ticket;
    const righe = (await kpi(app, { giorni: '30' })).json().assegnatari as { aperti_ora: number; risolti: number; arrivati: number; sla_risposta_valutati: number; sla_risposta_rispettati: number }[];
    const somma = (k: 'aperti_ora' | 'risolti' | 'arrivati') => righe.reduce((s, x) => s + x[k], 0);
    expect(somma('aperti_ora')).toBe(tot.backlog);
    expect(somma('risolti')).toBe(tot.risolti);
    expect(somma('arrivati')).toBe(tot.arrivati);
    const pct = Math.round((righe.reduce((s, x) => s + x.sla_risposta_rispettati, 0) / righe.reduce((s, x) => s + x.sla_risposta_valutati, 0)) * 1000) / 10;
    expect(pct).toBe(tot.sla_risposta_pct);
    await app.close();
  });

  it('maiuscole e minuscole dello stesso assegnatario stanno in una sola riga (come il filtro assegnato_a)', async () => {
    await ins({ ref: 'heyciar|X1', apertoOreFa: 3, assegnato: 'Elia@x.it' });
    await ins({ ref: 'heyciar|X2', apertoOreFa: 4, assegnato: 'elia@x.it' });
    await ins({ ref: 'heyciar|X3', apertoOreFa: 5, assegnato: 'ELIA@X.IT', stato: 'risolto', risoltoDopo: 1 });
    const { app } = await portale();
    const righe = (await kpi(app)).json().assegnatari;
    expect(righe).toHaveLength(1);
    expect(righe[0].assegnato_a.toLowerCase()).toBe('elia@x.it');
    expect(righe[0]).toMatchObject({ aperti_ora: 2, risolti: 1, arrivati: 3 });
    // lo stesso insieme che restituisce il filtro
    expect((await get(app, { assegnato_a: 'ELIA@x.it' })).json().totale).toBe(3);
    await app.close();
  });

  it('nessun tetto di 1000: tutti gli assegnatari sono restituiti', async () => {
    await admin.query(
      `INSERT INTO ticket (ref, fonte, origine, business, oggetto, assegnato_a) SELECT 'heyciar|G' || g, 'heyciar', 'locale', 'heyciar.it', 'Ticket ' || g, 'utente' || g FROM generate_series(1, 1200) g`,
    );
    const { app } = await portale();
    const r = await kpi(app);
    expect(r.json().assegnatari).toHaveLength(1200);
    expect(r.json().assegnatari[0]).toMatchObject({ aperti_ora: 1, risolti: 0, arrivati: 1 });
    await app.close();
  }, 30_000);

  it("l'ambito è quello della sessione; senza sessione 401; con parametri non validi 400", async () => {
    await POPOLA_KPI();
    const { app } = await portale();
    const serranda = cookie(['assistenza'], ['serrandasu.it'], 's1');
    const r = await kpi(app, {}, serranda);
    expect(r.json().assegnatari.map((x: { assegnato_a: string | null }) => x.assegnato_a)).toEqual(['elia']);
    // chiedere un'altra attività non allarga l'ambito
    expect((await kpi(app, { business: 'heyciar.it' }, serranda)).json().assegnatari).toEqual([]);
    expect((await kpi(app, {}, {})).statusCode).toBe(401);
    for (const q of [{ giorni: '15' }, { giorni: 'abc' }, { giorni: '0' }, { giorni: '30; DROP TABLE ticket' }, { business: `x'; DROP TABLE ticket; --` }, { business: 'MAIUSCOLO' }, { extra: '1' }]) {
      expect((await kpi(app, q as unknown as Record<string, string>)).statusCode, JSON.stringify(q)).toBe(400);
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM ticket')).rows[0].n).toBe(SCENARIO.length);
    await app.close();
  });
});

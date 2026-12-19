// Emissione dal portale (#46): nuova fattura/proforma, conversione da proforma (#31), annullo della proforma (#9, #43).
// Postgres reale; la sessione si firma col segreto di prova (il login Keycloak è coperto da dashboard.test.ts).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { transitoProcesso } from '../src/transito.js';
import { AUTH, admin, cfgTest, costruisci, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
// `svuota()` ricrea le attività di prova (la 006 non ha seed, #73); il test dell'attività archiviata la ripristina sempre.
const ripristinaBusiness = () => admin.query(`UPDATE business SET stato = 'attivo' WHERE stato <> 'attivo'`);
beforeEach(async () => {
  await svuota();
  await ripristinaBusiness();
});
afterAll(ripristinaBusiness);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
};

type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
// L'annullo chiede l'OTP negli ultimi 5 minuti (#112, #122): le sessioni di prova hanno l'accesso di mezzo minuto fa, salvo dove si prova il contrario.
const cookie = (ruoli: Ruolo[], business: string[] | null = null, sub = 'u1', authTime: number = Math.floor(Date.now() / 1000) - 30) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: `Utente ${sub}`, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600, auth_time: authTime }, SEGRETO)}`,
});
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const OWNER = { ...cookie(['owner'], null, 'owner'), ...scrive };
const OWNER_OTP_SCADUTO = { ...cookie(['owner'], null, 'owner', Math.floor(Date.now() / 1000) - 10 * 60), ...scrive };
const AMM_HEY = { ...cookie(['amministrazione'], ['1201170000006998'], 'amm'), ...scrive };
const ASS_HEY = { ...cookie(['assistenza'], ['1201170000006998'], 'ass'), ...scrive };

async function portale(o: { sbloccato?: boolean } = {}) {
  return costruisci({ pool, cfg: cfgTest(ENV_DASH), sbloccato: o.sbloccato });
}
type App = Awaited<ReturnType<typeof portale>>['app'];

let seq = 0;
const nuovoId = () => `richiesta-${Date.now()}-${++seq}`;
const corpo = (extra: Record<string, unknown> = {}) => ({
  id_richiesta: nuovoId(),
  tipo: 'fattura',
  business: '1201170000006998',
  cliente: { nome: 'Mario Rossi', email: 'mario.rossi@example.com', partita_iva: '12345678901' },
  righe: [{ descrizione: 'Canone', importo: 100 }, { descrizione: 'Pacchetto ore', importo: 50.5 }],
  ...extra,
});
const emetti = (app: App, payload: unknown, headers = OWNER) => app.inject({ method: 'POST', url: '/dashboard/api/documenti', headers, payload: payload as never });
const url = (ref: string, azione: 'converti' | 'annulla') => `/dashboard/api/documenti/${encodeURIComponent(ref)}/${azione}`;
// Per convertire il portale manda cliente e righe: nel DB non ci sono più (#74). Lo stesso totale della proforma di prova (150,50).
const DATI_CONV = { cliente: { nome: 'Mario Rossi', email: 'mario.rossi@example.com', partita_iva: '12345678901' }, righe: [{ descrizione: 'Canone', importo: 100 }, { descrizione: 'Pacchetto ore', importo: 50.5 }] };
const converti = (app: App, ref: string, headers = OWNER, dati: unknown = DATI_CONV) => app.inject({ method: 'POST', url: url(ref, 'converti'), headers, payload: dati as never });
const annulla = (app: App, ref: string, motivo: unknown = 'errore_importi', headers = OWNER, nota?: string) =>
  app.inject({ method: 'POST', url: url(ref, 'annulla'), headers, payload: (motivo === null ? {} : { motivo, ...(nota !== undefined ? { nota } : {}) }) as never });
const conteggio = async () => (await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n as number;

describe('emissione dal portale: nuovo documento', () => {
  it('numera in sequenza per tipo, con ref dashboard|<id>|<tipo> e fonte dashboard', async () => {
    const { app } = await portale();
    const f1 = corpo();
    const r1 = await emetti(app, f1);
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toMatchObject({ ref: `dashboard|${f1.id_richiesta}|fattura`, numero: 1, tipo: 'fattura', stato: 'riservato' });
    expect(r1.json().anno).toBe(new Date().getFullYear());
    expect((await emetti(app, corpo())).json().numero).toBe(2);
    const p = await emetti(app, corpo({ tipo: 'proforma' }));
    expect(p.json()).toMatchObject({ numero: 1, tipo: 'proforma' });
    const riga = (await admin.query(`SELECT fonte, business, payload, totale::text AS totale FROM documenti WHERE ref = $1`, [`dashboard|${f1.id_richiesta}|fattura`])).rows[0];
    expect(riga).toMatchObject({ fonte: 'dashboard', business: '1201170000006998', totale: '150.50' });
    // nel DB nessun dato del cliente, nessuna riga, nessuna nota (#74): solo rata e impronta del contenuto
    expect(Object.keys(riga.payload).sort()).toEqual(['impronta', 'rata']);
    expect(riga.payload.rata).toBe('unica');
    expect(riga.payload.impronta).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(riga.payload)).not.toMatch(/mario|rossi|canone|12345678901/i);
    // cliente e righe in RAM cifrata fino alla task ClickUp (#81)
    expect(transitoProcesso.leggi(`dashboard|${f1.id_richiesta}|fattura`)).toMatchObject({ cliente: { nome: 'Mario Rossi' }, righe: f1.righe });
    await app.close();
  });

  it('10 emissioni in parallelo: numeri unici e senza buchi', async () => {
    const { app } = await portale();
    const risposte = await Promise.all(Array.from({ length: 10 }, () => emetti(app, corpo())));
    expect(risposte.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    const numeri = risposte.map((r) => r.json().numero as number).sort((a, b) => a - b);
    expect(numeri).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await conteggio()).toBe(10);
    await app.close();
  });

  it('idempotenza: lo stesso id dà lo stesso documento e non consuma numeri', async () => {
    const { app } = await portale();
    const c = corpo();
    const a = await emetti(app, c);
    const b = await emetti(app, c);
    expect(b.statusCode).toBe(200);
    expect(b.json()).toMatchObject({ ref: a.json().ref, numero: 1 });
    expect(await conteggio()).toBe(1);
    // stesso id, altro tipo: è un altro documento (il tipo fa parte del ref)
    const p = await emetti(app, { ...c, tipo: 'proforma' });
    expect(p.json()).toMatchObject({ numero: 1, tipo: 'proforma' });
    // il prossimo documento prende il 2: nessun numero bruciato dai ritentativi
    expect((await emetti(app, corpo())).json().numero).toBe(2);
    await app.close();
  });

  it('stesso id con dati diversi: 409 e il documento esistente non cambia', async () => {
    const { app } = await portale();
    const c = corpo();
    await emetti(app, c);
    const r = await emetti(app, { ...c, righe: [{ descrizione: 'Altro', importo: 999 }] });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ codice: 'ref_con_dati_diversi', documento: { numero: 1 } });
    // il documento esistente resta com'era: stesso totale e stessa impronta, nessun dato in chiaro (il 409 si decide sull'impronta HMAC)
    const d = (await admin.query('SELECT payload, totale::text AS totale FROM documenti')).rows[0];
    expect(d.totale).toBe('150.50');
    expect(JSON.stringify(d.payload)).not.toMatch(/Altro|mario|rossi/i);
    expect((await emetti(app, c)).statusCode).toBe(200); // la stessa busta di prima riconosciuta dall'impronta
    await app.close();
  });

  it('proforma annullata: lo stesso id non la riusa (409) e il nuovo prende il numero seguente (#43)', async () => {
    const { app } = await portale();
    const c = corpo({ tipo: 'proforma' });
    const ref = (await emetti(app, c)).json().ref as string;
    expect((await annulla(app, ref)).statusCode).toBe(200);
    const r = await emetti(app, c);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('ref_annullata');
    expect((await emetti(app, corpo({ tipo: 'proforma' }))).json().numero).toBe(2);
    await app.close();
  });

  it('richiesta non valida: nessun numero consumato', async () => {
    const { app } = await portale();
    const casi = [
      corpo({ id_richiesta: undefined }),
      corpo({ id_richiesta: 'corto' }),
      corpo({ id_richiesta: 'conv:1' }),
      corpo({ tipo: 'nota' }),
      corpo({ righe: [] }),
      corpo({ righe: [{ descrizione: 'x', importo: 1.234 }] }), // più di 2 decimali
      corpo({ righe: [{ descrizione: 'x', importo: -5 }] }), // totale non positivo
      corpo({ cliente: { email: 'a@b.it' } }), // senza nome
      corpo({ rif_proforma: 'dashboard|abc|proforma' }), // solo la conversione lo imposta
      corpo({ extra: 1 }),
    ];
    for (const c of casi) expect((await emetti(app, c)).statusCode, JSON.stringify(c)).toBe(400);
    expect(await conteggio()).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM contatori')).rows[0].n).toBe(0);
    await app.close();
  });

  it('servizio bloccato: 503 e nessun numero (#4)', async () => {
    const { app } = await portale({ sbloccato: false });
    const r = await emetti(app, corpo());
    expect(r.statusCode).toBe(503);
    expect(r.json().codice).toBe('servizio_bloccato');
    expect(await conteggio()).toBe(0);
    await app.close();
  });

  it('fattura senza dati SDI: emessa, con gli avvisi', async () => {
    const { app } = await portale();
    const r = await emetti(app, corpo({ cliente: { nome: 'Mario' } }));
    expect(r.statusCode).toBe(200);
    expect(r.json().avvisi.length).toBeGreaterThan(0);
    await app.close();
  });
});

describe('emissione dal portale: attività, permessi, CSRF', () => {
  it('amministrazione emette nella propria attività; altra attività 403; attività inventata o archiviata 400', async () => {
    const { app } = await portale();
    expect((await emetti(app, corpo(), AMM_HEY)).statusCode).toBe(200);
    const altra = await emetti(app, corpo({ business: '901510121735' }), AMM_HEY);
    expect(altra.statusCode).toBe(403);
    expect(altra.json().errore).toMatch(/attività non consentita/);
    expect(await conteggio()).toBe(1);
    // l'owner vede tutto, ma un'attività che non esiste non emette (#4)
    const inventata = await emetti(app, corpo({ business: 'refuso.it' }), OWNER);
    expect(inventata.statusCode).toBe(400);
    expect(inventata.json().codice).toBe('business_non_valido');
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = '900000000001'`);
    expect((await emetti(app, corpo({ business: '900000000001' }), OWNER)).statusCode).toBe(400);
    expect(await conteggio()).toBe(1);
    await app.close();
  });

  it('assistenza 403 su emissione, conversione e annullo; nessuna modifica', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    expect((await emetti(app, corpo(), ASS_HEY)).statusCode).toBe(403);
    expect((await converti(app, ref, ASS_HEY)).statusCode).toBe(403);
    expect((await annulla(app, ref, 'altro', ASS_HEY)).statusCode).toBe(403);
    expect(await conteggio()).toBe(1);
    expect((await admin.query('SELECT stato FROM documenti')).rows[0].stato).toBe('riservato');
    await app.close();
  });

  it('senza CSRF o con origine sbagliata 403; senza sessione 401; nessun numero consumato', async () => {
    const { app } = await portale();
    const sess = cookie(['owner'], null, 'owner');
    expect((await emetti(app, corpo(), sess as never)).statusCode).toBe(403); // manca X-Richiesta
    expect((await emetti(app, corpo(), { ...sess, 'x-richiesta': 'portale', origin: 'https://altro.example.org' })).statusCode).toBe(403);
    expect((await emetti(app, corpo(), scrive as never)).statusCode).toBe(401); // nessun cookie
    expect(await conteggio()).toBe(0);
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    expect((await app.inject({ method: 'POST', url: url(ref, 'converti'), headers: sess, payload: DATI_CONV })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: url(ref, 'annulla'), headers: sess, payload: { motivo: 'altro' } })).statusCode).toBe(403);
    expect((await admin.query('SELECT stato FROM documenti')).rows[0].stato).toBe('riservato');
    expect(await conteggio()).toBe(1);
    await app.close();
  });
});

describe('conversione da proforma a fattura (#31)', () => {
  async function proforma(app: App, extra: Record<string, unknown> = {}) {
    const c = corpo({ tipo: 'proforma', ...extra });
    return { c, ref: (await emetti(app, c)).json().ref as string };
  }

  it('crea la fattura con cliente e righe dalla richiesta e attività della proforma; nel DB nessun rif_proforma né dati del cliente (#74, #83)', async () => {
    const { app } = await portale();
    const { ref } = await proforma(app);
    const idProforma = (await admin.query('SELECT id FROM documenti WHERE ref = $1', [ref])).rows[0].id as string;
    const r = await converti(app, ref);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ numero: 1, tipo: 'fattura', stato: 'riservato', rif_proforma: ref });
    const f = (await admin.query(`SELECT *, totale::text AS tot FROM documenti WHERE tipo = 'fattura'`)).rows[0];
    expect(f).toMatchObject({ fonte: 'dashboard', business: '1201170000006998', tot: '150.50', ref: `dashboard|conv:${idProforma}|fattura` });
    expect(Object.keys(f.payload).sort()).toEqual(['impronta', 'rata']);
    expect(JSON.stringify(f.payload)).not.toMatch(/mario|rossi|canone|rif_proforma/i);
    expect(transitoProcesso.leggi(f.ref)).toMatchObject({ cliente: DATI_CONV.cliente, righe: DATI_CONV.righe });
    // la proforma resta com'è e tiene il suo numero
    expect((await admin.query(`SELECT numero, stato FROM documenti WHERE ref = $1`, [ref])).rows[0]).toEqual({ numero: 1, stato: 'riservato' });
    // la fattura successiva prende il numero seguente
    expect((await emetti(app, corpo())).json().numero).toBe(2);
    await app.close();
  });

  it('seconda conversione: 409 e nessun numero consumato', async () => {
    const { app } = await portale();
    const { ref } = await proforma(app);
    const prima = (await converti(app, ref)).json();
    const seconda = await converti(app, ref);
    expect(seconda.statusCode).toBe(409);
    expect(seconda.json()).toMatchObject({ codice: 'gia_convertita', documento: { ref: prima.ref, numero: 1 } });
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE tipo = 'fattura'`)).rows[0].n).toBe(1);
    await app.close();
  });

  it('conversioni in parallelo: una sola fattura', async () => {
    const { app } = await portale();
    const { ref } = await proforma(app);
    const r = await Promise.all([converti(app, ref), converti(app, ref), converti(app, ref)]);
    expect(r.map((x) => x.statusCode).sort()).toEqual([200, 409, 409]);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE tipo = 'fattura'`)).rows[0].n).toBe(1);
    await app.close();
  });

  it('la conversione rispetta anche una fattura che ha la stessa task ClickUp della proforma (#83); una fattura annullata non conta', async () => {
    const { app } = await portale();
    const { ref } = await proforma(app);
    await admin.query(`UPDATE documenti SET clickup_task_id = 'T-comune' WHERE ref = $1`, [ref]);
    await admin.query(
      `INSERT INTO documenti(ref, anno, tipo, numero, fonte, business, payload, totale, clickup_task_id, stato) VALUES ('clickup|manuale|fattura', 2026, 'fattura', 77, 'clickup', '1201170000006998', '{"rata":"unica"}', 150.5, 'T-comune', 'annullato')`,
    );
    expect((await converti(app, ref)).statusCode).toBe(200); // la fattura sulla stessa task è annullata: non conta (e la nuova nasce)
    await app.close();
    const { app: app2 } = await portale();
    const { ref: ref2 } = await proforma(app2);
    await admin.query(`UPDATE documenti SET clickup_task_id = 'T-due' WHERE ref = $1`, [ref2]);
    await admin.query(`INSERT INTO documenti(ref, anno, tipo, numero, fonte, business, payload, totale, clickup_task_id) VALUES ('clickup|manuale2|fattura', 2026, 'fattura', 78, 'clickup', '1201170000006998', '{"rata":"unica"}', 150.5, 'T-due')`);
    const r = await converti(app2, ref2);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('gia_convertita');
    expect((await annulla(app2, ref2)).statusCode).toBe(409); // e la proforma non si annulla
    await app2.close();
  });

  it('senza cliente e righe nella richiesta la conversione non si fa (nel DB non ci sono): 400 con codice, nessun numero; totale diverso 409', async () => {
    const { app } = await portale();
    const { ref } = await proforma(app);
    for (const dati of [{}, null, { cliente: DATI_CONV.cliente }, { righe: DATI_CONV.righe }]) {
      const r = await converti(app, ref, OWNER, dati);
      expect(r.statusCode, JSON.stringify(dati)).toBe(400);
      expect(r.json().codice, JSON.stringify(dati)).toBe('dati_conversione_mancanti');
    }
    const diverso = await converti(app, ref, OWNER, { ...DATI_CONV, righe: [{ descrizione: 'Altro', importo: 10 }] });
    expect(diverso.statusCode).toBe(409);
    expect(diverso.json().codice).toBe('totale_diverso');
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE tipo = 'fattura'`)).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM contatori WHERE tipo = 'fattura'`)).rows[0].n).toBe(0);
    expect((await converti(app, ref)).statusCode).toBe(200);
    await app.close();
  });

  it('proforma annullata: 409; fattura o documento inesistente: 400/404; altra attività: 404', async () => {
    const { app } = await portale();
    const { ref } = await proforma(app);
    await annulla(app, ref);
    const r = await converti(app, ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('proforma_annullata');
    const f = (await emetti(app, corpo())).json().ref as string;
    expect((await converti(app, f)).statusCode).toBe(400);
    expect((await converti(app, 'dashboard|non-esiste|proforma')).statusCode).toBe(404);
    const reti = (await emetti(app, corpo({ tipo: 'proforma', business: '901510121735' }))).json().ref as string;
    expect((await converti(app, reti, AMM_HEY)).statusCode).toBe(404);
    expect((await converti(app, reti, OWNER)).statusCode).toBe(200);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE tipo = 'fattura'`)).rows[0].n).toBe(2);
    await app.close();
  });

  it('con la tabella business vuota nessuna emissione: 400 business_non_valido, nessun documento né numero (fail closed, #4)', async () => {
    const { app } = await portale();
    await admin.query('DELETE FROM business');
    for (const tipo of ['fattura', 'proforma']) {
      const r = await emetti(app, corpo({ tipo }));
      expect(r.statusCode, tipo).toBe(400);
      expect(r.json().codice).toBe('business_non_valido');
    }
    expect(await conteggio()).toBe(0);
    expect((await admin.query('SELECT count(*)::int AS n FROM contatori')).rows[0].n).toBe(0);
    await app.close();
  });

  it('attività della proforma archiviata o fuori anagrafica: 400 business_non_valido, nessuna fattura (#4)', async () => {
    const { app } = await portale();
    const { ref } = await proforma(app);
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = '1201170000006998'`);
    const r = await converti(app, ref);
    expect(r.statusCode).toBe(400);
    expect(r.json().codice).toBe('business_non_valido');
    // proforma di un'attività che non è in tabella: resta bloccata
    await admin.query(`INSERT INTO documenti(ref, anno, tipo, numero, fonte, business, payload, totale) VALUES ('dashboard|fuori|proforma', 2026, 'proforma', 90, 'dashboard', 'sconosciuta.it', '{"rata":"unica"}', 10)`);
    expect((await converti(app, 'dashboard|fuori|proforma')).statusCode).toBe(400);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE tipo = 'fattura'`)).rows[0].n).toBe(0);
    // ripristinata, la conversione passa
    await ripristinaBusiness();
    expect((await converti(app, ref)).statusCode).toBe(200);
    await app.close();
  });

  it('servizio bloccato: 503, nessuna fattura', async () => {
    const { app, blocco } = await portale();
    const { ref } = await proforma(app);
    blocco.esito(['contatore sballato']);
    expect((await converti(app, ref)).statusCode).toBe(503);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE tipo = 'fattura'`)).rows[0].n).toBe(0);
    await app.close();
  });
});

describe('annullo (#9, #43)', () => {
  it('proforma già convertita: l\'annullo dà 409 "proforma già convertita in fattura" e non cambia nulla', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    expect((await converti(app, ref)).statusCode).toBe(200);
    const r = await annulla(app, ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().errore).toBe('proforma già convertita in fattura');
    expect((await admin.query(`SELECT stato, note_annullo FROM documenti WHERE ref = $1`, [ref])).rows[0]).toEqual({ stato: 'riservato', note_annullo: null });
    expect((await admin.query(`SELECT count(*)::int AS n FROM storico WHERE a_stato = 'annullato'`)).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT azione FROM audit_log ORDER BY id`)).rows.map((x) => x.azione)).toEqual(['documento.emesso', 'documento.convertito']);
    await app.close();
  });

  it('converti e annulla in parallelo: ne passa una sola, mai una proforma annullata con fattura collegata', async () => {
    const { app } = await portale();
    for (let i = 0; i < 8; i++) {
      const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
      const [c, a] = await Promise.all([converti(app, ref), annulla(app, ref)]);
      expect([c.statusCode, a.statusCode].sort(), `giro ${i}`).toEqual([200, 409]);
      const stato = (await admin.query(`SELECT stato FROM documenti WHERE ref = $1`, [ref])).rows[0].stato;
      const fatture = (await admin.query(`SELECT count(*)::int AS n FROM documenti f WHERE f.tipo = 'fattura' AND f.ref = 'dashboard|conv:' || (SELECT id FROM documenti WHERE ref = $1)::text || '|fattura'`, [ref])).rows[0].n;
      expect({ stato, fatture }).toEqual(c.statusCode === 200 ? { stato: 'riservato', fatture: 1 } : { stato: 'annullato', fatture: 0 });
    }
    await app.close();
  });

  it('annulla una proforma con motivo, storico e nota; il numero non torna libero', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    const r = await annulla(app, ref, 'cliente_sbagliato');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ref, stato: 'annullato', numero: 1, gia_annullata: false, clickup: 'non_applicabile' });
    const d = (await admin.query('SELECT stato, note_annullo FROM documenti')).rows[0];
    expect(d).toEqual({ stato: 'annullato', note_annullo: 'cliente_sbagliato' });
    const s = (await admin.query('SELECT a_stato, dettaglio FROM storico ORDER BY id')).rows;
    expect(s.map((x) => x.a_stato)).toEqual(['riservato', 'annullato']);
    expect(s[1].dettaglio).toEqual({ da: 'dashboard', utente: 'owner' });
    expect((await emetti(app, corpo({ tipo: 'proforma' }))).json().numero).toBe(2);
    // Ripetere l'annullo è innocuo (#122): 200, il DB non si tocca e il motivo resta il primo.
    const bis = await annulla(app, ref, 'doppione');
    expect(bis.statusCode).toBe(200);
    expect(bis.json()).toMatchObject({ stato: 'annullato', gia_annullata: true });
    expect((await admin.query('SELECT note_annullo FROM documenti')).rows[0].note_annullo).toBe('cliente_sbagliato');
    expect((await admin.query('SELECT count(*)::int AS n FROM storico WHERE a_stato = \'annullato\'')).rows[0].n).toBe(1);
    await app.close();
  });

  it('il motivo è obbligatorio e solo da elenco; la nota al massimo 200 caratteri su una riga; nulla cambia', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    expect((await annulla(app, ref, null)).statusCode).toBe(400);
    expect((await annulla(app, ref, 'errore di battitura')).statusCode).toBe(400); // testo libero: non è un codice
    expect((await annulla(app, ref, 'altro', OWNER, 'x'.repeat(201))).statusCode).toBe(400);
    const acapo = await annulla(app, ref, 'altro', OWNER, 'due\nrighe');
    expect(acapo.statusCode).toBe(400);
    expect(acapo.json().codice).toBe('nota_non_valida');
    expect(await annulla(app, ref, 'altro', OWNER, 'x'.repeat(200)).then((x) => x.statusCode)).toBe(200); // 200 esatti: passa
    expect((await admin.query('SELECT note_annullo FROM documenti')).rows[0].note_annullo).toBe(`altro: ${'x'.repeat(200)}`);
    await app.close();
  });

  it('solo owner con OTP recente: amministrazione 403, OTP scaduto 401 otp_richiesto, nulla cambia', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    expect((await annulla(app, ref, 'errore_importi', AMM_HEY)).statusCode).toBe(403);
    const scaduto = await annulla(app, ref, 'errore_importi', OWNER_OTP_SCADUTO);
    expect(scaduto.statusCode).toBe(401);
    expect(scaduto.json()).toMatchObject({ codice: 'otp_richiesto', otp_richiesto: true, rifai_login: true });
    expect((await admin.query('SELECT stato FROM documenti')).rows[0].stato).toBe('riservato');
    await app.close();
  });

  it('una fattura non si annulla: 409 "le fatture si correggono con nota di credito"', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo())).json().ref as string;
    const r = await annulla(app, ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().errore).toBe('le fatture si correggono con nota di credito');
    expect((await admin.query('SELECT stato FROM documenti')).rows[0].stato).toBe('riservato');
    await app.close();
  });

  it('annullo solo owner (amministrazione 403 in ogni attività); documento inesistente 404', async () => {
    const { app } = await portale();
    const mia = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    const altra = (await emetti(app, corpo({ tipo: 'proforma', business: '901510121735' }))).json().ref as string;
    expect((await annulla(app, mia, 'errore_importi', AMM_HEY)).statusCode).toBe(403);
    expect((await annulla(app, altra, 'errore_importi', AMM_HEY)).statusCode).toBe(403);
    expect((await annulla(app, mia)).statusCode).toBe(200);
    expect((await annulla(app, 'dashboard|non-esiste|proforma')).statusCode).toBe(404);
    await app.close();
  });
});

describe('registro delle attività', () => {
  it('emissione, conversione e annullo lasciano una riga con sub, ruolo, rete ridotta e senza dati del cliente', async () => {
    const { app } = await portale();
    const p = (await emetti(app, corpo({ tipo: 'proforma' }), AMM_HEY)).json();
    const f = (await converti(app, p.ref, AMM_HEY)).json();
    // una proforma già convertita non si annulla (409): per l'annullo se ne emette un'altra; annulla solo l'owner (#122)
    const q = (await emetti(app, corpo({ tipo: 'proforma' }), AMM_HEY)).json();
    expect((await annulla(app, q.ref, 'lavoro_annullato', OWNER, 'chiusa senza seguito')).statusCode).toBe(200);
    const righe = (await admin.query('SELECT chi, ruolo, azione, oggetto, business, dettagli, host(rete) AS rete, masklen(rete) AS maschera FROM audit_log ORDER BY id')).rows;
    expect(righe.map((r) => r.azione)).toEqual(['documento.emesso', 'documento.convertito', 'documento.emesso', 'documento.annullato']);
    expect(righe.map((r) => r.oggetto)).toEqual([p.ref, f.ref, q.ref, q.ref]);
    for (const r of righe.slice(0, 3)) expect(r).toMatchObject({ chi: 'amm', ruolo: 'amministrazione', business: '1201170000006998', maschera: 24 });
    expect(righe[3]).toMatchObject({ chi: 'owner', ruolo: 'owner', business: '1201170000006998', maschera: 24 });
    expect(righe[1].dettagli).toMatchObject({ numero: 1, tipo: 'fattura', proforma: p.ref });
    // Nel registro il codice del motivo, mai la nota (testo libero).
    expect(righe[3].dettagli).toMatchObject({ motivo: 'lavoro_annullato' });
    expect(JSON.stringify(righe)).not.toContain('chiusa senza seguito');
    expect(JSON.stringify(righe)).not.toMatch(/mario|rossi|12345678901/i);
    await app.close();
  });

  it('rifiuti (403, 409, 400) non scrivono nel registro', async () => {
    const { app } = await portale();
    await emetti(app, corpo(), ASS_HEY);
    await emetti(app, corpo({ righe: [] }));
    const f = (await emetti(app, corpo())).json().ref as string;
    await annulla(app, f);
    expect((await admin.query(`SELECT azione FROM audit_log`)).rows.map((r) => r.azione)).toEqual(['documento.emesso']);
    await app.close();
  });
});

describe('ritentativi con lo stesso id_richiesta', () => {
  const righeAudit = async () => (await admin.query(`SELECT azione FROM audit_log WHERE azione = 'documento.emesso'`)).rows.length as number;

  it('due chiamate in sequenza: un documento, una riga di audit, nuovo solo la prima volta', async () => {
    const { app } = await portale();
    const c = corpo();
    const a = await emetti(app, c);
    const b = await emetti(app, c);
    expect([a.json().nuovo, b.json().nuovo]).toEqual([true, false]);
    expect(b.json().numero).toBe(a.json().numero);
    expect(await conteggio()).toBe(1);
    expect(await righeAudit()).toBe(1);
    await app.close();
  });

  it('chiamate concorrenti con lo stesso id: un documento, una riga di audit, un solo "nuovo"', async () => {
    const { app } = await portale();
    for (let i = 0; i < 5; i++) {
      const c = corpo();
      const r = await Promise.all([emetti(app, c), emetti(app, c), emetti(app, c)]);
      expect(r.map((x) => x.statusCode)).toEqual([200, 200, 200]);
      expect(new Set(r.map((x) => x.json().numero)).size).toBe(1);
      expect(r.filter((x) => x.json().nuovo).length).toBe(1);
    }
    expect(await conteggio()).toBe(5);
    expect(await righeAudit()).toBe(5);
    expect((await admin.query(`SELECT numero FROM documenti ORDER BY numero`)).rows.map((x) => x.numero)).toEqual([1, 2, 3, 4, 5]);
    await app.close();
  });
});

describe('fail closed: se il registro o l\'anagrafica non rispondono, niente numeri né cambi di stato (#4)', () => {
  /** Rinomina una tabella per la durata di `fn` e la rimette sempre a posto. */
  async function senzaTabella<T>(tabella: string, fn: () => Promise<T>): Promise<T> {
    await admin.query(`ALTER TABLE ${tabella} RENAME TO ${tabella}_fuori`);
    try {
      return await fn();
    } finally {
      await admin.query(`ALTER TABLE ${tabella}_fuori RENAME TO ${tabella}`);
    }
  }
  const stato = async () => ({
    contatori: (await admin.query('SELECT anno, tipo, ultimo FROM contatori ORDER BY anno, tipo')).rows,
    documenti: (await admin.query('SELECT ref, stato, note_annullo FROM documenti ORDER BY id')).rows,
    storico: (await admin.query('SELECT documento_id, da_stato, a_stato FROM storico ORDER BY id')).rows,
  });

  it('audit_log non scrivibile: emissione, conversione e annullo danno 500 e non cambiano contatori, documenti e storico', async () => {
    const { app } = await portale();
    const prima = await stato();
    expect((await senzaTabella('audit_log', () => emetti(app, corpo()))).statusCode).toBe(500);
    expect(await stato()).toEqual(prima); // nessun numero consumato
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    const conProforma = await stato();
    expect(conProforma.contatori).toHaveLength(1);
    expect((await senzaTabella('audit_log', () => converti(app, ref))).statusCode).toBe(500);
    expect(await stato()).toEqual(conProforma); // nessun contatore fattura, nessuna fattura
    expect((await senzaTabella('audit_log', () => annulla(app, ref))).statusCode).toBe(500);
    expect(await stato()).toEqual(conProforma); // proforma ancora riservata, nessuna riga di storico
    // ripristinato il registro, tutto funziona e i numeri ripartono senza buchi
    expect((await annulla(app, ref)).statusCode).toBe(200);
    expect((await emetti(app, corpo({ tipo: 'proforma' }))).json().numero).toBe(2);
    expect((await emetti(app, corpo())).json().numero).toBe(1);
    await app.close();
  });

  it('business non leggibile: emissione e conversione danno 500 e i contatori non cambiano', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    const prima = await stato();
    expect((await senzaTabella('business', () => emetti(app, corpo()))).statusCode).toBe(500);
    expect((await senzaTabella('business', () => converti(app, ref))).statusCode).toBe(500);
    expect(await stato()).toEqual(prima);
    expect((await emetti(app, corpo())).json().numero).toBe(1);
    await app.close();
  });
});

describe('POST /v1/documenti/:ref/annulla: proforma già convertita', () => {
  it('409 "proforma già convertita in fattura", nessun cambio di stato né storico', async () => {
    const { app } = await portale();
    const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    expect((await converti(app, ref)).statusCode).toBe(200);
    const r = await app.inject({ method: 'POST', url: `/v1/documenti/${encodeURIComponent(ref)}/annulla`, headers: AUTH.owner, payload: { motivo: 'prova annullo v1' } });
    expect(r.statusCode).toBe(409);
    expect(r.json().errore).toBe('proforma già convertita in fattura');
    expect((await admin.query(`SELECT stato, note_annullo FROM documenti WHERE ref = $1`, [ref])).rows[0]).toEqual({ stato: 'riservato', note_annullo: null });
    expect((await admin.query(`SELECT count(*)::int AS n FROM storico WHERE a_stato = 'annullato'`)).rows[0].n).toBe(0);
    // una proforma non convertita si annulla ancora
    const altra = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
    expect((await app.inject({ method: 'POST', url: `/v1/documenti/${encodeURIComponent(altra)}/annulla`, headers: AUTH.owner, payload: { motivo: 'prova annullo v1' } })).statusCode).toBe(200);
    await app.close();
  });

  it('v1 e conversione in parallelo: ne passa una sola', async () => {
    const { app } = await portale();
    for (let i = 0; i < 5; i++) {
      const ref = (await emetti(app, corpo({ tipo: 'proforma' }))).json().ref as string;
      const [c, a] = await Promise.all([
        converti(app, ref),
        app.inject({ method: 'POST', url: `/v1/documenti/${encodeURIComponent(ref)}/annulla`, headers: AUTH.owner, payload: { motivo: 'prova annullo v1' } }),
      ]);
      expect([c.statusCode, a.statusCode].sort(), `giro ${i}`).toEqual([200, 409]);
    }
    await app.close();
  });
});


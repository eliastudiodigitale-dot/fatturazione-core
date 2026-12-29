// Impostazioni > Business, Utenti e Registro attività (A-I2, #54.4, #58 D14 e D15). Postgres reale (Docker di prova).
// La sessione si firma con il segreto di prova (il giro di login è coperto da dashboard.test.ts).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { ErroreAudit, riduciRete, scriviAudit } from '../src/audit.js';
import { businessAttivi } from '../src/business.js';
import { admin, cfgTest, costruisci, poolApp, svuota } from './helpers.js';

const pool = poolApp();
/** Id di prova (negli spazi ClickUp veri sono numerici, #73): nessun seed nella 006, le righe si inseriscono qui. */
const ATTIVITA = ['900001', '900002', '900003'];
async function ripristinaBusiness() {
  await admin.query(`DELETE FROM business`);
  await admin.query(`INSERT INTO business (id, aggiornato_da) VALUES ${ATTIVITA.map((id) => `('${id}', 'prova')`).join(',')}`);
}
afterAll(async () => {
  await ripristinaBusiness();
  await pool.end();
  await admin.end();
});
beforeEach(async () => {
  await svuota();
  await ripristinaBusiness();
});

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
const adesso = () => Math.floor(Date.now() / 1000);
/** Sessione firmata. `authTime`: undefined = accesso di un minuto fa; null = senza auth_time (MFA non verificata); numero = secondi Unix. */
const sessione = (ruoli: Ruolo[], o: { sub?: string; business?: string[] | null; authTime?: number | null } = {}) => {
  const s: Record<string, unknown> = { sub: o.sub ?? 'u-' + ruoli[0], nome: `Utente ${ruoli[0]}`, email: `${ruoli[0]}@example.org`, ruoli, business: o.business ?? null, exp: adesso() + 3600 };
  if (o.authTime !== null) s.auth_time = o.authTime ?? adesso() - 60;
  return { cookie: `__Host-dash_sess=${firma(s as never, SEGRETO)}` };
};
const OWNER = sessione(['owner']);
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/impostazioni';

async function portale() {
  const t = await costruisci({ pool, cfg: cfgTest(ENV_DASH) });
  const chiama = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, o: { s?: { cookie: string }; corpo?: unknown; ip?: string } = {}) =>
    t.app.inject({ method, url, headers: { ...(o.s ?? OWNER), ...(method === 'GET' ? {} : scrive) }, payload: o.corpo as never, remoteAddress: o.ip });
  return { ...t, chiama };
}
const audit = async (azione?: string) => (await admin.query(`SELECT * FROM audit_log ${azione ? `WHERE azione = '${azione}'` : ''} ORDER BY id`)).rows;
const NUOVA = { id: '900100', colore: '#0f9a93' };

describe('permessi: solo owner (#58 D15)', () => {
  it('amministrazione e assistenza: 403 su tutte le rotte; senza sessione 401', async () => {
    const { chiama, app } = await portale();
    const rotte: ['GET' | 'POST' | 'PATCH', string, unknown?][] = [
      ['GET', `${P}/business`],
      ['GET', `${P}/business/900001`],
      ['POST', `${P}/business`, NUOVA],
      ['PATCH', `${P}/business/900001`, { colore: null }],
      ['POST', `${P}/business/900001/archivia`],
      ['POST', `${P}/business/900001/ripristina`],
      ['GET', `${P}/utenti`],
      ['GET', `${P}/audit`],
      ['GET', `${P}/audit/export`],
    ];
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      for (const [m, url, corpo] of rotte) {
        const r = await chiama(m, url, { s: sessione([ruolo], { business: ['900001'] }), corpo });
        expect(r.statusCode, `${ruolo} ${m} ${url}`).toBe(403);
      }
    }
    expect((await app.inject({ method: 'GET', url: `${P}/business` })).statusCode).toBe(401);
    expect((await audit()).length).toBe(0);
    expect((await admin.query(`SELECT id FROM business WHERE id = '900100'`)).rowCount).toBe(0);
  });

  it('le scritture senza intestazione CSRF sono rifiutate', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'POST', url: `${P}/business`, headers: OWNER, payload: NUOVA });
    expect(r.statusCode).toBe(403);
  });
});

describe('business (id dello spazio ClickUp, colore, stato: nessun nome nel DB, #73)', () => {
  it('elenco: le attività registrate, con i documenti collegati e la tavolozza; nessun nome', async () => {
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, payload, totale) VALUES ('d1', 2026, 'fattura', 1, 'clickup', '900001', '{"cliente":{},"righe":[]}', 0)`);
    const { chiama } = await portale();
    const r = await chiama('GET', `${P}/business`);
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.business.map((b: { id: string }) => b.id)).toEqual(ATTIVITA);
    expect(j.business.find((b: { id: string }) => b.id === '900001')).toMatchObject({ documenti: 1, stato: 'attivo' });
    expect(Object.keys(j.business[0]).sort()).toEqual(['aggiornato_da', 'aggiornato_il', 'colore', 'creato_il', 'documenti', 'id', 'stato']);
    expect(j.palette.length).toBeGreaterThan(0);
    expect((await chiama('GET', `${P}/business?stato=archiviato`)).json().business).toEqual([]);
    expect((await chiama('GET', `${P}/business?q=9000`)).json().business).toHaveLength(3);
    expect((await chiama('GET', `${P}/business?q=900002`)).json().business.map((b: { id: string }) => b.id)).toEqual(['900002']);
    expect((await chiama('GET', `${P}/business?stato=boh`)).statusCode).toBe(400);
  });

  it('crea: 201, compare nell\'elenco, audit con sub, ruolo e rete ridotta', async () => {
    const { chiama } = await portale();
    const r = await chiama('POST', `${P}/business`, { corpo: NUOVA, ip: '203.0.113.77' });
    expect(r.statusCode).toBe(201);
    expect(r.json().business).toMatchObject({ id: '900100', colore: '#0f9a93', stato: 'attivo', aggiornato_da: 'u-owner' });
    const righe = await audit('business.creato');
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({ chi: 'u-owner', ruolo: 'owner', oggetto: '900100', business: '900100', rete: '203.0.113.0/24' });
    expect(righe[0].dettagli).toEqual({ colore: '#0f9a93', verificato_in_clickup: false }); // senza ClickUp configurato l'id non si può verificare
    // il colore è facoltativo
    expect((await chiama('POST', `${P}/business`, { corpo: { id: '900101' } })).json().business.colore).toBeNull();
  });

  it('id non valido: 400; colore fuori tavolozza: 400; campi in più (nome, etichetta): 400; nulla viene scritto', async () => {
    const { chiama } = await portale();
    for (const id of ['Maiuscole', 'con spazio', '-iniziale', '', 'a/b', 'x'.repeat(65)]) {
      expect((await chiama('POST', `${P}/business`, { corpo: { ...NUOVA, id } })).statusCode, id).toBe(400);
    }
    expect((await chiama('POST', `${P}/business`, { corpo: { ...NUOVA, colore: '#ff0000' } })).statusCode).toBe(400);
    expect((await chiama('POST', `${P}/business`, { corpo: { colore: '#0f9a93' } })).statusCode).toBe(400);
    expect((await chiama('POST', `${P}/business`, { corpo: { ...NUOVA, nome: 'Prova SRL' } })).statusCode).toBe(400);
    expect((await chiama('POST', `${P}/business/Maiuscole/archivia`)).statusCode).toBe(400);
    expect((await chiama('PATCH', `${P}/business/Maiuscole`, { corpo: { colore: null } })).statusCode).toBe(400);
    expect((await admin.query('SELECT count(*)::int AS n FROM business')).rows[0].n).toBe(3);
    expect(await audit()).toHaveLength(0);
  });

  it('duplicato: 409, anche per un\'attività archiviata e per quelle già registrate', async () => {
    const { chiama } = await portale();
    expect((await chiama('POST', `${P}/business`, { corpo: NUOVA })).statusCode).toBe(201);
    expect((await chiama('POST', `${P}/business`, { corpo: NUOVA })).statusCode).toBe(409);
    expect((await chiama('POST', `${P}/business`, { corpo: { ...NUOVA, id: '900001' } })).statusCode).toBe(409);
    await chiama('POST', `${P}/business/900100/archivia`);
    expect((await chiama('POST', `${P}/business`, { corpo: NUOVA })).statusCode).toBe(409);
    expect(await audit('business.creato')).toHaveLength(1); // il secondo tentativo è tornato indietro con la sua transazione
  });

  it('modifica: cambia il colore; l\'audit ha il prima e il dopo; nessun cambio = nessuna riga', async () => {
    const { chiama } = await portale();
    await chiama('POST', `${P}/business`, { corpo: NUOVA });
    const r = await chiama('PATCH', `${P}/business/900100`, { corpo: { colore: null } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ modificato: true, business: { id: '900100', colore: null } });
    const righe = await audit('business.modificato');
    expect(righe).toHaveLength(1);
    expect(righe[0].dettagli).toEqual({ cambi: { colore: { da: '#0f9a93', a: null } } });
    const uguale = await chiama('PATCH', `${P}/business/900100`, { corpo: { colore: null } });
    expect(uguale.json().modificato).toBe(false);
    expect(await audit('business.modificato')).toHaveLength(1);
    expect((await chiama('PATCH', `${P}/business/900100`, { corpo: {} })).statusCode).toBe(400);
    expect((await chiama('PATCH', `${P}/business/900100`, { corpo: { id: '900999' } })).statusCode).toBe(400);
    expect((await chiama('PATCH', `${P}/business/900100`, { corpo: { nome: 'x' } })).statusCode).toBe(400);
    expect((await chiama('PATCH', `${P}/business/999999`, { corpo: { colore: null } })).statusCode).toBe(404);
  });

  it('elimina = archivia: nessun DELETE; con documenti collegati si archivia comunque, con avviso; i documenti restano', async () => {
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, payload, totale) VALUES ('d1', 2026, 'fattura', 1, 'clickup', '900001', '{"cliente":{},"righe":[]}', 0)`);
    const { chiama } = await portale();
    expect((await chiama('DELETE', `${P}/business/900001`)).statusCode).toBe(404); // la rotta non esiste
    expect((await admin.query(`SELECT stato FROM business WHERE id = '900001'`)).rows[0].stato).toBe('attivo');

    const r = await chiama('POST', `${P}/business/900001/archivia`);
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.business).toMatchObject({ id: '900001', stato: 'archiviato', documenti: 1 });
    expect(j.avvisi.join(' ')).toMatch(/documento collegato resta/);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE business = '900001'`)).rows[0].n).toBe(1);
    expect((await admin.query(`SELECT count(*)::int AS n FROM business`)).rows[0].n).toBe(3); // nessuna riga persa

    const righe = await audit('business.archiviato');
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({ oggetto: '900001', business: '900001', chi: 'u-owner' });
    expect(righe[0].dettagli).toEqual({ documenti: 1 });

    // archiviata: resta nell'elenco con il filtro stato, è già archiviata una seconda volta (409)
    expect((await chiama('GET', `${P}/business?stato=archiviato`)).json().business.map((b: { id: string }) => b.id)).toEqual(['900001']);
    expect((await chiama('POST', `${P}/business/900001/archivia`)).statusCode).toBe(409);

    const ripr = await chiama('POST', `${P}/business/900001/ripristina`);
    expect(ripr.statusCode).toBe(200);
    expect(ripr.json()).toMatchObject({ business: { stato: 'attivo' }, avvisi: [] });
    expect((await chiama('POST', `${P}/business/900001/ripristina`)).statusCode).toBe(409);
    expect(await audit('business.ripristinato')).toHaveLength(1);
    expect((await chiama('POST', `${P}/business/999999/archivia`)).statusCode).toBe(404);
  });

  it('l\'ultima attività attiva non si archivia: 409 con messaggio chiaro, nulla cambia; dopo un ripristino si può', async () => {
    const { chiama } = await portale();
    for (const id of ['900001', '900002']) expect((await chiama('POST', `${P}/business/${id}/archivia`)).statusCode, id).toBe(200);
    const r = await chiama('POST', `${P}/business/900003/archivia`);
    expect(r.statusCode).toBe(409);
    expect(r.json().errore).toMatch(/ultima attività attiva/);
    expect((await admin.query(`SELECT id FROM business WHERE stato = 'attivo'`)).rows).toEqual([{ id: '900003' }]);
    expect(await audit('business.archiviato')).toHaveLength(2); // nessuna riga per il tentativo rifiutato
    // già archiviata: resta il 409 "già archiviata", non quello dell'ultima attività
    expect((await chiama('POST', `${P}/business/900001/archivia`)).json().errore).toMatch(/già archiviata/);
    await chiama('POST', `${P}/business/900001/ripristina`);
    expect((await chiama('POST', `${P}/business/900003/archivia`)).statusCode).toBe(200);
    expect((await chiama('POST', `${P}/business/900001/archivia`)).statusCode).toBe(409); // ora l'ultima è 900001
  });

  it('archiviazioni concorrenti delle ultime due attività: una 200 e una 409, mai 500 né deadlock; una sola resta attiva', async () => {
    const { chiama } = await portale();
    for (let giro = 0; giro < 4; giro++) {
      await ripristinaBusiness();
      await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id NOT IN ('900001', '900002')`);
      const [a, b] = await Promise.all([chiama('POST', `${P}/business/900001/archivia`), chiama('POST', `${P}/business/900002/archivia`)]);
      expect([a.statusCode, b.statusCode].sort(), `giro ${giro}`).toEqual([200, 409]);
      expect((await admin.query(`SELECT count(*)::int AS n FROM business WHERE stato = 'attivo'`)).rows[0].n).toBe(1);
    }
    // con un'altra attività ancora attiva, entrambe passano
    await ripristinaBusiness();
    const [c, d] = await Promise.all([chiama('POST', `${P}/business/900001/archivia`), chiama('POST', `${P}/business/900002/archivia`)]);
    expect([c.statusCode, d.statusCode]).toEqual([200, 200]);
    // archivia e ripristina insieme non bloccano né danno 500
    const misti = await Promise.all([chiama('POST', `${P}/business/900003/archivia`), chiama('POST', `${P}/business/900001/ripristina`)]);
    for (const r of misti) expect(r.statusCode).toBeLessThan(500);
  });

  it('se l\'audit fallisce la modifica non resta (stessa transazione): creazione, modifica, archiviazione e ripristino', async () => {
    const { chiama } = await portale();
    const guasta = sessione(['owner'], { sub: ' ' }); // chi vuoto: scriviAudit lancia ErroreAudit dopo la scrittura sul DB
    expect((await chiama('POST', `${P}/business`, { s: guasta, corpo: NUOVA })).statusCode).toBe(500);
    expect((await admin.query(`SELECT 1 FROM business WHERE id = '900100'`)).rowCount).toBe(0);
    expect((await chiama('PATCH', `${P}/business/900001`, { s: guasta, corpo: { colore: '#2f6fed' } })).statusCode).toBe(500);
    expect((await admin.query(`SELECT colore, aggiornato_da FROM business WHERE id = '900001'`)).rows[0]).toEqual({ colore: null, aggiornato_da: 'prova' });
    expect((await chiama('POST', `${P}/business/900001/archivia`, { s: guasta })).statusCode).toBe(500);
    expect((await admin.query(`SELECT stato FROM business WHERE id = '900001'`)).rows[0].stato).toBe('attivo');
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = '900002'`);
    expect((await chiama('POST', `${P}/business/900002/ripristina`, { s: guasta })).statusCode).toBe(500);
    expect((await admin.query(`SELECT stato FROM business WHERE id = '900002'`)).rows[0].stato).toBe('archiviato');
    expect(await audit()).toHaveLength(0);
  });

  it('parametri ripetuti (?x=1&x=2) danno 400, non 500', async () => {
    const { chiama } = await portale();
    for (const url of [`${P}/business?q=a&q=b`, `${P}/business?stato=attivo&stato=archiviato`, `${P}/audit?chi=a&chi=b`, `${P}/audit?azione=a&azione=b`, `${P}/audit?limite=1&limite=2`,
      `${P}/audit?offset=1&offset=2`, `${P}/audit?da=2026-11-01&da=2026-11-02`, `${P}/audit?a=2026-11-01&a=2026-11-02`, `${P}/audit/export?oggetto=a&oggetto=b`]) {
      expect((await chiama('GET', url)).statusCode, url).toBe(400);
    }
    expect(await audit('audit.esportato')).toHaveLength(0);
  });

  it('businessAttivi: senza la tabella (42P01) torna un elenco vuoto, ogni altro errore si propaga', async () => {
    const senzaTabella = { query: async () => { throw Object.assign(new Error('relation "business" does not exist'), { code: '42P01' }); } };
    expect(await businessAttivi(senzaTabella as never)).toEqual([]);
    const altro = { query: async () => { throw Object.assign(new Error('permesso negato'), { code: '42501' }); } };
    await expect(businessAttivi(altro as never)).rejects.toThrow(/permesso negato/);
    expect(await businessAttivi(pool)).toEqual(ATTIVITA); // con la tabella presente
  });

  it('GET /piani-sla mostra a ciascuno solo le attività del suo ambito; l\'owner le vede tutte', async () => {
    const { chiama } = await portale();
    const owner = (await chiama('GET', '/dashboard/api/piani-sla')).json();
    expect(owner.business).toEqual(expect.arrayContaining(ATTIVITA));
    const ass = (await chiama('GET', '/dashboard/api/piani-sla', { s: sessione(['assistenza'], { business: ['900001'] }) })).json();
    expect(ass.business).toEqual(['900001']);
    expect(Object.keys(ass.per_business).every((b) => b === '900001')).toBe(true);
    const nessuna = (await chiama('GET', '/dashboard/api/piani-sla', { s: sessione(['amministrazione'], { business: [] }) })).json();
    expect(nessuna.business).toEqual([]);
    expect(nessuna.per_business).toEqual({});
  });

  it('i selettori (attività configurate) includono i business attivi e non gli archiviati', async () => {
    const { chiama } = await portale();
    await chiama('POST', `${P}/business`, { corpo: NUOVA });
    const prima = (await chiama('GET', '/dashboard/api/piani-sla')).json().business as string[];
    expect(prima).toContain('900100');
    for (const id of ATTIVITA) expect(prima).toContain(id);

    await chiama('POST', `${P}/business/900100/archivia`);
    await chiama('POST', `${P}/business/900003/archivia`);
    const dopo = (await chiama('GET', '/dashboard/api/piani-sla')).json().business as string[];
    expect(dopo).not.toContain('900100');
    expect(dopo).not.toContain('900003');
    expect(dopo).toContain('900001');
    // restano nell'elenco di Impostazioni > Business (storico)
    expect((await chiama('GET', `${P}/business`)).json().business.map((b: { id: string }) => b.id)).toContain('900100');
  });

  it('riautenticazione: senza accesso recente (auth_time vecchio o assente) le scritture sono 401 con rifai_login e non scrivono; le letture passano', async () => {
    const { chiama } = await portale();
    const vecchio = sessione(['owner'], { authTime: adesso() - 16 * 60 });
    const senza = sessione(['owner'], { authTime: null });
    for (const s of [vecchio, senza]) {
      for (const [m, url, corpo] of [
        ['POST', `${P}/business`, NUOVA],
        ['PATCH', `${P}/business/900001`, { colore: '#2f6fed' }],
        ['POST', `${P}/business/900001/archivia`, undefined],
        ['POST', `${P}/business/900001/ripristina`, undefined],
      ] as const) {
        const r = await chiama(m, url, { s, corpo });
        expect(r.statusCode, `${m} ${url}`).toBe(401);
        expect(r.json()).toMatchObject({ rifai_login: true, url_login: '/dashboard/login?riautentica=completa' });
      }
      expect((await chiama('GET', `${P}/business`, { s })).statusCode).toBe(200);
    }
    expect((await admin.query(`SELECT stato, colore FROM business WHERE id = '900001'`)).rows[0]).toMatchObject({ stato: 'attivo', colore: null });
    expect(await audit()).toHaveLength(0);
    // 14 minuti fa va bene
    expect((await chiama('PATCH', `${P}/business/900001`, { s: sessione(['owner'], { authTime: adesso() - 14 * 60 }), corpo: { colore: '#2f6fed' } })).statusCode).toBe(200);
  });

  it('a un non-owner il 403 arriva prima della richiesta di riautenticazione', async () => {
    const { chiama } = await portale();
    const r = await chiama('POST', `${P}/business`, { s: sessione(['amministrazione'], { authTime: null }), corpo: NUOVA });
    expect(r.statusCode).toBe(403);
  });
});

describe('utenti (sola lettura)', () => {
  it('elenco con sub, ruoli, attività e ultimo accesso (nessun nome né email nel DB, #76); il link a Keycloak è solo un campo di configurazione', async () => {
    await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli, business, ultimo_accesso) VALUES
      ('u1','{owner}',NULL,'2026-12-01T10:00:00Z'), ('u2','{assistenza}','{900001}','2026-12-02T10:00:00Z')`);
    const { chiama } = await portale();
    const r = await chiama('GET', `${P}/utenti`);
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.utenti.map((u: { sub: string }) => u.sub)).toEqual(['u1', 'u2']);
    expect(j.utenti[1]).toMatchObject({ sub: 'u2', ruoli: ['assistenza'], business: ['900001'] });
    expect(Object.keys(j.utenti[1]).sort()).toEqual(['business', 'ruoli', 'sub', 'ultimo_accesso']);
    expect(j.utenti[1].ultimo_accesso).toBeTruthy();
    expect(j.utenti[0].business).toBeNull();
    expect(j.gestione_keycloak).toEqual({ etichetta: 'Gestisci su Keycloak', url: null }); // nessun indirizzo inventato

    await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('utenti.keycloak_url', '"http://non-sicuro.example.org"')`);
    expect((await chiama('GET', `${P}/utenti`)).json().gestione_keycloak.url).toBeNull(); // solo https
    await admin.query(`UPDATE impostazioni SET valore = '"https://kc.example.org/admin/master/console/"' WHERE chiave = 'utenti.keycloak_url'`);
    expect((await chiama('GET', `${P}/utenti`)).json().gestione_keycloak.url).toBe('https://kc.example.org/admin/master/console/');
    // nessuna rotta per cambiare i ruoli
    expect((await chiama('PATCH', `${P}/utenti/u2`, { corpo: { ruoli: ['owner'] } })).statusCode).toBe(404);
  });
});

describe('scriviAudit', () => {
  it('riduce sempre l\'IP: /24 per IPv4 (anche mappato), /48 per IPv6; senza IP leggibile resta nulla', () => {
    expect(riduciRete('203.0.113.77')).toBe('203.0.113.0/24');
    expect(riduciRete('::ffff:10.1.2.3')).toBe('10.1.2.0/24');
    expect(riduciRete('10.1.2.0/24')).toBe('10.1.2.0/24');
    expect(riduciRete('2001:db8:abcd:1234:5678:9abc:def0:1')).toBe('2001:db8:abcd::/48');
    expect(riduciRete('2001:0db8:00ab::1')).toBe('2001:db8:ab::/48');
    expect(riduciRete('64:ff9b::1.2.3.4')).toBe('64:ff9b:0::/48');
    expect(riduciRete('fe80::1%eth0')).toBe('fe80:0:0::/48');
    for (const x of [undefined, null, '', 'sconosciuta', 'non-un-ip', '999.1.1.1', '1.2.3']) expect(riduciRete(x as never), String(x)).toBeNull();
  });

  it('scrive nel DB (che accetta solo /24 e /48) e il DB non vede mai l\'IP intero', async () => {
    await scriviAudit(pool, { chi: 'u1', azione: 'prova.v4', rete: '198.51.100.200' });
    await scriviAudit(pool, { chi: 'u1', azione: 'prova.v6', rete: '2001:db8:1:2:3:4:5:6' });
    await scriviAudit(pool, { chi: 'u1', azione: 'prova.mappato', rete: '::ffff:192.0.2.9' });
    await scriviAudit(pool, { chi: 'u1', azione: 'prova.nessuna', rete: 'sconosciuta' });
    const r = await admin.query('SELECT azione, rete::text AS rete FROM audit_log ORDER BY id');
    expect(r.rows).toEqual([
      { azione: 'prova.v4', rete: '198.51.100.0/24' },
      { azione: 'prova.v6', rete: '2001:db8:1::/48' },
      { azione: 'prova.mappato', rete: '192.0.2.0/24' },
      { azione: 'prova.nessuna', rete: null },
    ]);
  });

  it('rifiuta chiavi sensibili (anche annidate o in array) e valori che sembrano segreti; non scrive nulla', async () => {
    const rifiutati: Record<string, unknown>[] = [
      { password: 'x' }, { nuova_password: 'x' }, { token: 'x' }, { API_TOKEN: 'x' }, { client_secret: 'x' }, { segreto: 'x' }, { apiKey: 'x' }, { 'api-key': 'x' },
      { Authorization: 'x' }, { cookie: 'x' }, { annidato: { a: { password: 'x' } } }, { lista: [{ token: 'x' }] }, { valore_cifrato: 'x' },
      { nota: 'Bearer abc.def0123456789abcdefghij' }, { nota: 'c1.1.AAAAAAAAAAAAAAAA.xx.yy' }, { nota: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.firma' },
    ];
    for (const dettagli of rifiutati) await expect(scriviAudit(pool, { chi: 'u1', azione: 'prova', dettagli }), JSON.stringify(dettagli)).rejects.toBeInstanceOf(ErroreAudit);
    expect(await audit()).toHaveLength(0);
    await scriviAudit(pool, { chi: 'u1', azione: 'prova', dettagli: { chiave: 'STRIPE_BUSINESS_PER_ACCOUNT', impostata: true, valori: [1, 2], nota: 'password dimenticata' } }); // il testo libero normale passa
    expect(await audit()).toHaveLength(1);
  });

  it('"Bearer" nel testo normale passa; solo un vero token (Bearer + 20 o più caratteri di token) è rifiutato', async () => {
    for (const nota of ['Bearer Shop SRL', 'bearer Sas', 'Bearer di Rossi Mario']) await scriviAudit(pool, { chi: 'u1', azione: 'prova', dettagli: { nome: nota } });
    expect(await audit()).toHaveLength(3);
    for (const nota of ['Bearer abcdefghijklmnopqrstuvwxyz012345', 'bearer   AbCdEf0123456789._~+/-xyz==']) {
      await expect(scriviAudit(pool, { chi: 'u1', azione: 'prova', dettagli: { nome: nota } }), nota).rejects.toBeInstanceOf(ErroreAudit);
    }
    expect(await audit()).toHaveLength(3);
  });

  it('la dimensione si misura in byte e il carattere nullo è rifiutato (valori, chiavi e campi di testo)', async () => {
    // 3500 caratteri ma 7000 byte: oltre il limite, anche se come lunghezza di stringa sarebbe sotto
    await expect(scriviAudit(pool, { chi: 'u', azione: 'x', dettagli: { a: 'è'.repeat(3500) } })).rejects.toBeInstanceOf(ErroreAudit);
    await scriviAudit(pool, { chi: 'u', azione: 'x', dettagli: { a: 'è'.repeat(2500) } }); // 5000 byte: passa
    await expect(scriviAudit(pool, { chi: 'u', azione: 'x', dettagli: { a: 'x\u0000y' } })).rejects.toBeInstanceOf(ErroreAudit);
    await expect(scriviAudit(pool, { chi: 'u', azione: 'x', dettagli: { 'a\u0000': 'y' } })).rejects.toBeInstanceOf(ErroreAudit);
    await expect(scriviAudit(pool, { chi: 'u\u0000', azione: 'x' })).rejects.toBeInstanceOf(ErroreAudit);
    await expect(scriviAudit(pool, { chi: 'u', azione: 'x', oggetto: 'o\u0000' })).rejects.toBeInstanceOf(ErroreAudit);
    expect(await audit()).toHaveLength(1);
  });

  it('rifiuta chi o azione mancanti, dettagli non oggetto o troppo grandi', async () => {
    await expect(scriviAudit(pool, { chi: ' ', azione: 'x' })).rejects.toBeInstanceOf(ErroreAudit);
    await expect(scriviAudit(pool, { chi: 'u', azione: '' })).rejects.toBeInstanceOf(ErroreAudit);
    await expect(scriviAudit(pool, { chi: 'u', azione: 'x'.repeat(101) })).rejects.toBeInstanceOf(ErroreAudit);
    await expect(scriviAudit(pool, { chi: 'u', azione: 'x', dettagli: [1] as never })).rejects.toBeInstanceOf(ErroreAudit);
    await expect(scriviAudit(pool, { chi: 'u', azione: 'x', dettagli: { a: 'x'.repeat(7000) } })).rejects.toBeInstanceOf(ErroreAudit);
    expect(await audit()).toHaveLength(0);
  });
});

describe('registro attività', () => {
  /** Righe di prova: `quando` lo assegna il DB all'app, quindi per i periodi si inserisce come superutente. */
  async function riempi() {
    await admin.query(`INSERT INTO audit_log (quando, chi, ruolo, azione, oggetto, business, dettagli, rete) VALUES
      ('2026-11-01T10:00:00Z', 'u-elia', 'owner', 'business.creato', 'a.it', 'a.it', '{"k":1}', '10.0.0.0/24'),
      ('2026-11-02T10:00:00Z', 'u-elia', 'owner', 'business.modificato', 'a.it', 'a.it', '{}', '10.0.0.0/24'),
      ('2026-11-03T10:00:00Z', 'u-altro', 'assistenza', 'ticket.risposto', 'heyciar|1', '1201170000006998', '{}', NULL),
      ('2026-11-04T10:00:00Z', 'servizio:n8n', NULL, 'documento.riservato', 'proforma|2026|16', '901510121735', '{}', NULL),
      ('2026-11-05T10:00:00Z', 'u-elia', 'owner', 'business.archiviato', 'b.it', 'b.it', '{}', '10.0.1.0/24'),
      ('2026-11-06T10:00:00Z', 'u-altro', 'assistenza', 'ticket.chiuso', 'heyciar|2', '1201170000006998', '{}', NULL),
      ('2026-11-07T10:00:00Z', 'u-elia', 'owner', 'impostazione.modificata', 'sla', NULL, '{}', '10.0.0.0/24')`);
  }

  it('elenco: dal più recente, con totale, sub di chi ha agito e rete', async () => {
    await riempi();
    const { chiama } = await portale();
    const r = await chiama('GET', `${P}/audit`);
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.totale).toBe(7);
    expect(j.voci.map((v: { azione: string }) => v.azione)[0]).toBe('impostazione.modificata');
    expect(j.voci.at(-1)).toMatchObject({ azione: 'business.creato', chi: 'u-elia', rete: '10.0.0.0/24', dettagli: { k: 1 } });
    expect(j.voci.every((v: Record<string, unknown>) => !('chi_nome' in v))).toBe(true); // il nome non è nel DB (#76)
  });

  it('filtri: chi (sub), azione, oggetto, attività, periodo; combinati tra loro', async () => {
    await riempi();
    const { chiama } = await portale();
    const quante = async (q: string) => (await chiama('GET', `${P}/audit?${q}`)).json().totale as number;
    expect(await quante('chi=u-elia')).toBe(4);
    expect(await quante('chi=U-ELIA')).toBe(4);
    expect(await quante('chi=servizio')).toBe(1);
    expect(await quante('azione=business.')).toBe(3);
    expect(await quante('azione=ticket')).toBe(2);
    expect(await quante('oggetto=a.it')).toBe(2);
    expect(await quante('business=1201170000006998')).toBe(2);
    expect(await quante('da=2026-11-03&a=2026-11-05')).toBe(3); // "a" è inclusiva
    expect(await quante('da=2026-11-06')).toBe(2);
    expect(await quante('chi=u-elia&azione=business.&business=a.it')).toBe(2);
    expect(await quante('chi=nessuno')).toBe(0);
    expect(await quante('azione=%25')).toBe(0); // % e _ sono caratteri normali, non jolly
    expect((await chiama('GET', `${P}/audit?da=ieri`)).statusCode).toBe(400);
    expect((await chiama('GET', `${P}/audit?limite=abc`)).statusCode).toBe(400);
  });

  it('paginazione: limite e offset, totale invariato, nessun doppione tra le pagine', async () => {
    await riempi();
    const { chiama } = await portale();
    const pagina = async (offset: number) => (await chiama('GET', `${P}/audit?limite=3&offset=${offset}`)).json();
    const [p1, p2, p3] = [await pagina(0), await pagina(3), await pagina(6)];
    expect([p1.voci.length, p2.voci.length, p3.voci.length]).toEqual([3, 3, 1]);
    expect([p1.totale, p2.totale, p3.totale]).toEqual([7, 7, 7]);
    expect(p2.limite).toBe(3);
    expect(p2.offset).toBe(3);
    const ids = [...p1.voci, ...p2.voci, ...p3.voci].map((v: { id: string }) => v.id);
    expect(new Set(ids).size).toBe(7);
    expect(ids).toEqual([...ids].sort((a, b) => Number(b) - Number(a))); // l'ordine per data coincide con quello di inserimento
    expect((await chiama('GET', `${P}/audit?limite=1000`)).json().limite).toBe(200); // tetto
  });

  it('le scritture sulle attività compaiono nel registro con rete ridotta e senza segreti', async () => {
    const { chiama } = await portale();
    await chiama('POST', `${P}/business`, { corpo: NUOVA, ip: '198.51.100.23' });
    await chiama('PATCH', `${P}/business/900100`, { corpo: { colore: '#2f6fed' }, ip: '198.51.100.23' });
    await chiama('POST', `${P}/business/900100/archivia`, { ip: '2001:db8:aa:bb::5' });
    const j = (await chiama('GET', `${P}/audit?business=900100`)).json();
    expect(j.voci.map((v: { azione: string }) => v.azione)).toEqual(['business.archiviato', 'business.modificato', 'business.creato']);
    expect(j.voci.map((v: { rete: string }) => v.rete)).toEqual(['2001:db8:aa::/48', '198.51.100.0/24', '198.51.100.0/24']);
    const testo = JSON.stringify(j);
    expect(testo).not.toMatch(/198\.51\.100\.23|2001:db8:aa:bb/); // mai l'IP intero
    expect(testo).not.toMatch(/segreto-keycloak|password|token/i);
  });

  it('CSV: intestazioni, BOM, filtri applicati e prefisso anti-formula sulle celle che iniziano con = + - @', async () => {
    await riempi();
    await scriviAudit(pool, { chi: '=HYPERLINK("http://x.example")', azione: '+cmd', oggetto: '-1+1', business: '@SUM(A1)', dettagli: { nota: 'ok' }, rete: '10.9.9.9' });
    const { chiama } = await portale();
    const r = await chiama('GET', `${P}/audit/export`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^text\/csv/);
    expect(String(r.headers['content-disposition'])).toMatch(/^attachment; filename="audit-\d{4}-\d{2}-\d{2}\.csv"$/);
    const csv = r.body;
    expect(csv.startsWith('﻿Quando;Chi;Ruolo;Azione;Oggetto;Attività;Rete;Dettagli\r\n')).toBe(true);
    const righe = csv.trim().split('\r\n');
    expect(righe).toHaveLength(1 + 8);
    // la riga con le formule: ogni cella pericolosa ha il prefisso '
    const pericolosa = righe.find((x) => x.includes('HYPERLINK'))!;
    expect(pericolosa).toContain(`;"'=HYPERLINK(""http://x.example"")";`);
    expect(pericolosa).toContain(";'+cmd;");
    expect(pericolosa).toContain(";'-1+1;");
    // un'attività che non è nella tabella non esce mai com'è scritta (#187)
    expect(pericolosa).toContain(';Da verificare;');
    expect(pericolosa).toContain(';10.9.9.0/24;');
    // nessuna cella inizia con un carattere di formula (si guarda ogni cella non quotata e quelle quotate)
    for (const riga of righe.slice(1)) for (const cella of riga.split(';')) expect(cella.replace(/^"/, '')).not.toMatch(/^[=+\-@]/);
    // gli stessi filtri della lista
    const filtrato = (await chiama('GET', `${P}/audit/export?azione=ticket`)).body.trim().split('\r\n');
    expect(filtrato).toHaveLength(1 + 2);
    expect((await chiama('GET', `${P}/audit/export?da=boh`)).statusCode).toBe(400);
  });

  it('l\'esportazione si registra come audit.esportato con i soli nomi dei filtri usati, senza valori né dati; un rifiuto non scrive nulla', async () => {
    await riempi();
    const { chiama } = await portale();
    expect((await chiama('GET', `${P}/audit/export?da=boh`)).statusCode).toBe(400);
    expect((await chiama('GET', `${P}/audit/export`, { s: sessione(['assistenza']) })).statusCode).toBe(403);
    expect(await audit('audit.esportato')).toHaveLength(0);
    const r = await chiama('GET', `${P}/audit/export?azione=ticket&da=2026-11-01&limite=5`, { ip: '203.0.113.5' });
    expect(r.statusCode).toBe(200);
    expect(r.body.trim().split('\r\n')).toHaveLength(1 + 2); // l'esportazione non contiene la riga della propria registrazione
    const righe = await audit('audit.esportato');
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({ chi: 'u-owner', ruolo: 'owner', oggetto: 'audit', rete: '203.0.113.0/24' });
    expect(righe[0].dettagli).toEqual({ filtri: ['azione', 'da'] });
    expect(JSON.stringify(righe[0].dettagli)).not.toMatch(/ticket|2026|heyciar|u-altro/); // né valori digitati né dati esportati
    await chiama('GET', `${P}/audit/export`); // senza filtri: elenco vuoto
    expect((await audit('audit.esportato'))[1].dettagli).toEqual({ filtri: [] });
  });

  it('l\'esportazione richiede un accesso recente: auth_time vecchio o assente = 401 con rifai_login, nessun CSV e nessuna riga', async () => {
    await riempi();
    const { chiama } = await portale();
    for (const s of [sessione(['owner'], { authTime: adesso() - 16 * 60 }), sessione(['owner'], { authTime: null })]) {
      const r = await chiama('GET', `${P}/audit/export`, { s });
      expect(r.statusCode).toBe(401);
      expect(r.json()).toMatchObject({ rifai_login: true, url_login: '/dashboard/login?riautentica=completa' });
      expect(r.headers['content-type']).not.toMatch(/csv/);
      expect((await chiama('GET', `${P}/audit`, { s })).statusCode).toBe(200); // la sola lettura del registro no
    }
    expect(await audit('audit.esportato')).toHaveLength(0);
    expect((await chiama('GET', `${P}/audit/export`, { s: sessione(['owner'], { authTime: adesso() - 14 * 60 }) })).statusCode).toBe(200);
    expect(await audit('audit.esportato')).toHaveLength(1);
  });
});

// Nuovo business (#150, #159.3): spazi ClickUp registrabili, creazione da uno spazio del workspace, id immutabile e checklist "Da completare".
// Postgres reale (Docker di prova); ClickUp finto (nessuna chiamata a ClickUp vero). La sessione si firma con il segreto di prova.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SPAZIO_PIVA, spaziDisponibili } from '../src/business-clickup.js';
import { configurazioneAttivita } from '../src/business-configurazione.js';
import { creaClickUp, ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { ClickUpFinto, admin, cfgTest, costruisci, poolApp, svuota } from './helpers.js';

const pool = poolApp();
const ATTIVITA = ['900001', '900002'];
async function ripristinaBusiness() {
  await admin.query(`DELETE FROM sla_piani WHERE business = ANY($1)`, [ATTIVITA]);
  await admin.query(`DELETE FROM sla_business WHERE business = ANY($1)`, [ATTIVITA]);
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
const sessione = (ruoli: Ruolo[], o: { authTime?: number } = {}) => ({
  cookie: `__Host-dash_sess=${firma({ sub: 'u-' + ruoli[0], nome: 'Utente', email: 'u@example.org', ruoli, business: null, exp: adesso() + 3600, auth_time: o.authTime ?? adesso() - 60 } as never, SEGRETO)}`,
});
const OWNER = sessione(['owner']);
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/impostazioni';
const NUOVO = '900200';

/** ClickUp finto con gli spazi del workspace di prova: due attività già registrate, una nuova e lo spazio P.Iva. */
function finto() {
  const f = new ClickUpFinto();
  f.nomiSpazio = new Map([
    ['900001', 'alfa'],
    ['900002', 'beta'],
    [NUOVO, 'gamma'],
    ['900201', 'delta'],
    [SPAZIO_PIVA, 'P.Iva'],
  ]);
  return f;
}
/** ClickUp che risponde con un errore preciso (401, 403, 500...) sulle letture indicate. */
function conErrore(status: number, cosa: 'elencaSpazi' | 'nomeSpazio') {
  const f = finto();
  if (cosa === 'elencaSpazi') f.elencaSpazi = async () => { throw new ErroreClickUp(status, 'rifiuto'); };
  else f.nomeSpazio = async () => { throw new ErroreClickUp(status, 'rifiuto'); };
  return f;
}
async function portale(clickup?: ClickUpFinto) {
  const t = await costruisci({ pool, cfg: cfgTest(ENV_DASH), clickup });
  const chiama = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, o: { s?: { cookie: string }; corpo?: unknown } = {}) =>
    t.app.inject({ method, url, headers: { ...(o.s ?? OWNER), ...(method === 'GET' ? {} : scrive) }, payload: o.corpo as never });
  return { ...t, chiama };
}
const audit = async (azione: string) => (await admin.query(`SELECT * FROM audit_log WHERE azione = $1 ORDER BY id`, [azione])).rows;

describe('spaziDisponibili e elencaSpazi', () => {
  const spazi = [{ id: '1', nome: 'a' }, { id: SPAZIO_PIVA, nome: 'P.Iva' }, { id: '3', nome: 'c' }];
  it('toglie lo spazio P.Iva e quelli già registrati', () => {
    expect(spaziDisponibili(spazi, ['1']).map((s) => s.id)).toEqual(['3']);
    expect(spaziDisponibili(spazi, []).map((s) => s.id)).toEqual(['1', '3']);
  });

  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
  function client(o: { fallisci?: boolean; ora?: () => number } = {}) {
    const chiamate: string[] = [];
    const fetchFn = (async (url: string) => {
      chiamate.push(new URL(String(url)).pathname + new URL(String(url)).search);
      if (o.fallisci) return json({}, 500);
      if (String(url).endsWith('/team')) return json({ teams: [{ id: '9001' }] });
      return json({ spaces: [{ id: 902, name: 'Zeta' }, { id: '901', name: 'Alfa' }, { id: '901', name: 'doppione' }, { name: 'senza id' }] });
    }) as unknown as typeof fetch;
    return { chiamate, api: creaClickUp({ token: 'tk', apiUrl: 'https://cu.test/api/v2', rpm: 6000, campi: cfgTest().clickup!.campi, fetchFn, backoffBaseMs: 1, oraCache: o.ora }) };
  }

  it('legge i workspace e gli spazi non archiviati, ordinati per nome, ogni id una volta; la seconda lettura è dalla cache di 3 minuti', async () => {
    let ora = 0;
    const t = client({ ora: () => ora });
    expect(await t.api.elencaSpazi()).toEqual([{ id: '901', nome: 'Alfa' }, { id: '902', nome: 'Zeta' }]);
    expect(t.chiamate).toEqual(['/api/v2/team', '/api/v2/team/9001/space?archived=false']);
    await t.api.elencaSpazi();
    expect(t.chiamate).toHaveLength(2);
    ora += 181_000;
    await t.api.elencaSpazi();
    expect(t.chiamate).toHaveLength(4); // scaduta: si rilegge
  });

  it('ClickUp giù: errore ClickUp (nessun dato inventato), niente cache dell\'errore', async () => {
    const t = client({ fallisci: true });
    await expect(t.api.elencaSpazi()).rejects.toBeInstanceOf(ErroreClickUp);
    const n = t.chiamate.length;
    await expect(t.api.elencaSpazi()).rejects.toBeInstanceOf(ErroreClickUp);
    expect(t.chiamate.length).toBeGreaterThan(n);
  });
});

describe('GET /impostazioni/spazi-clickup', () => {
  it('owner: gli spazi del workspace tranne P.Iva e quelli già registrati (anche archiviati), con il nome', async () => {
    const f = finto();
    const { chiama } = await portale(f);
    const r = await chiama('GET', `${P}/spazi-clickup`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({ disponibile: true, spazi: [{ id: NUOVO, nome: 'gamma' }, { id: '900201', nome: 'delta' }] });
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = '900002'`);
    expect((await chiama('GET', `${P}/spazi-clickup`)).json().spazi.map((s: { id: string }) => s.id)).not.toContain('900002');
  });

  it('ClickUp giù o non configurato: 200 con disponibile=false e motivo, mai un 5xx', async () => {
    const giu = finto();
    giu.giu = true;
    const a = await portale(giu);
    expect((await a.chiama('GET', `${P}/spazi-clickup`)).json()).toEqual({ disponibile: false, motivo: 'clickup_non_disponibile', spazi: [] });
    const b = await portale();
    expect((await b.chiama('GET', `${P}/spazi-clickup`)).json()).toEqual({ disponibile: false, motivo: 'clickup_non_configurato', spazi: [] });
  });

  it('solo owner: amministrazione e assistenza 403, senza sessione 401', async () => {
    const { chiama, app } = await portale(finto());
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      for (const url of [`${P}/spazi-clickup`, `${P}/business-configurazione`, `${P}/business/900001/configurazione`]) {
        expect((await chiama('GET', url, { s: sessione([ruolo]) })).statusCode, `${ruolo} ${url}`).toBe(403);
      }
    }
    expect((await app.inject({ method: 'GET', url: `${P}/spazi-clickup` })).statusCode).toBe(401);
  });
});

describe('POST /impostazioni/business da uno spazio ClickUp', () => {
  it('spazio del workspace: 201, verificato, audit con i soli id; dopo la creazione non è più tra gli spazi disponibili', async () => {
    const { chiama } = await portale(finto());
    const r = await chiama('POST', `${P}/business`, { corpo: { id: NUOVO, colore: '#0f9a93' } });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ business: { id: NUOVO, stato: 'attivo', colore: '#0f9a93' }, verificato_in_clickup: true });
    const righe = await audit('business.creato');
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({ oggetto: NUOVO, business: NUOVO, chi: 'u-owner' });
    expect(righe[0].dettagli).toEqual({ colore: '#0f9a93', verificato_in_clickup: true });
    expect((await chiama('GET', `${P}/spazi-clickup`)).json().spazi.map((s: { id: string }) => s.id)).toEqual(['900201']);
  });

  it('spazio P.Iva: 422 anche con ClickUp giù o non configurato; nulla viene scritto', async () => {
    const giu = finto();
    giu.giu = true;
    for (const t of [await portale(finto()), await portale(giu), await portale()]) {
      const r = await t.chiama('POST', `${P}/business`, { corpo: { id: SPAZIO_PIVA } });
      expect(r.statusCode).toBe(422);
      expect(r.json().errore).toMatch(/P\.Iva/);
    }
    expect((await admin.query(`SELECT 1 FROM business WHERE id = $1`, [SPAZIO_PIVA])).rowCount).toBe(0);
    expect(await audit('business.creato')).toHaveLength(0);
  });

  it('id che non è uno spazio del workspace: 422 e nulla viene scritto', async () => {
    const { chiama } = await portale(finto());
    for (const id of ['999999', 'inventato', '900200x']) {
      const r = await chiama('POST', `${P}/business`, { corpo: { id } });
      expect(r.statusCode, id).toBe(422);
      expect(r.json().errore).toMatch(/workspace/);
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM business')).rows[0].n).toBe(2);
    expect(await audit('business.creato')).toHaveLength(0);
  });

  it('già presente: 409 (anche per una archiviata, con l\'invito a ripristinarla); nessuna seconda riga né audit', async () => {
    const { chiama } = await portale(finto());
    const attiva = await chiama('POST', `${P}/business`, { corpo: { id: '900001' } });
    expect(attiva.statusCode).toBe(409);
    expect(attiva.json()).toMatchObject({ errore: expect.stringMatching(/già registrata/), stato: 'attivo' });
    await chiama('POST', `${P}/business/900002/archivia`);
    const arch = await chiama('POST', `${P}/business`, { corpo: { id: '900002' } });
    expect(arch.statusCode).toBe(409);
    expect(arch.json()).toMatchObject({ errore: expect.stringMatching(/archiviata: ripristinala/), stato: 'archiviato' });
    expect((await admin.query('SELECT count(*)::int AS n FROM business')).rows[0].n).toBe(2);
    expect(await audit('business.creato')).toHaveLength(0);
  });

  it('due creazioni insieme dello stesso spazio: una 201 e una 409, mai 500', async () => {
    const { chiama } = await portale(finto());
    const [a, b] = await Promise.all([chiama('POST', `${P}/business`, { corpo: { id: NUOVO } }), chiama('POST', `${P}/business`, { corpo: { id: NUOVO } })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect(await audit('business.creato')).toHaveLength(1);
  });

  it('ClickUp giù: si accetta l\'id scritto a mano (regola di sempre), non verificato, e il registro lo dice; senza ClickUp configurato idem', async () => {
    const giu = finto();
    giu.giu = true;
    const a = await portale(giu);
    const r = await a.chiama('POST', `${P}/business`, { corpo: { id: '900300' } });
    expect(r.statusCode).toBe(201);
    expect(r.json().verificato_in_clickup).toBe(false);
    expect((await audit('business.creato'))[0].dettagli).toEqual({ colore: null, verificato_in_clickup: false });
    const b = await portale();
    expect((await b.chiama('POST', `${P}/business`, { corpo: { id: '900301' } })).json().verificato_in_clickup).toBe(false);
    // la regola dell'id vale comunque
    expect((await b.chiama('POST', `${P}/business`, { corpo: { id: 'Maiuscole' } })).statusCode).toBe(400);
  });

  it('permessi, CSRF e accesso recente: non owner 403, senza intestazione 403, accesso vecchio 401 con rifai_login; nulla scritto', async () => {
    const { chiama, app } = await portale(finto());
    expect((await chiama('POST', `${P}/business`, { s: sessione(['amministrazione']), corpo: { id: NUOVO } })).statusCode).toBe(403);
    expect((await chiama('POST', `${P}/business`, { s: sessione(['assistenza']), corpo: { id: NUOVO } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `${P}/business`, headers: OWNER, payload: { id: NUOVO } })).statusCode).toBe(403);
    const vecchio = await chiama('POST', `${P}/business`, { s: sessione(['owner'], { authTime: adesso() - 16 * 60 }), corpo: { id: NUOVO } });
    expect(vecchio.statusCode).toBe(401);
    expect(vecchio.json()).toMatchObject({ rifai_login: true });
    expect((await admin.query(`SELECT 1 FROM business WHERE id = $1`, [NUOVO])).rowCount).toBe(0);
  });
});

describe('rifiuto 4xx di ClickUp: non è un guasto, niente ripiego', () => {
  it('GET spazi con 401 o 403: 502, mai il ripiego sull\'id a mano; con 500 invece disponibile=false', async () => {
    for (const status of [401, 403, 404]) {
      const { chiama } = await portale(conErrore(status, 'elencaSpazi'));
      const r = await chiama('GET', `${P}/spazi-clickup`);
      expect(r.statusCode, String(status)).toBe(502);
      expect(r.json()).toEqual({ errore: 'clickup_non_disponibile' });
    }
    const { chiama } = await portale(conErrore(500, 'elencaSpazi'));
    expect((await chiama('GET', `${P}/spazi-clickup`)).json()).toMatchObject({ disponibile: false, motivo: 'clickup_non_disponibile' });
  });

  it('POST con 401 o 403 su elencaSpazi: 502, nulla scritto in tabella né nel registro', async () => {
    for (const status of [401, 403, 404]) {
      const { chiama } = await portale(conErrore(status, 'elencaSpazi'));
      const r = await chiama('POST', `${P}/business`, { corpo: { id: '900300' } });
      expect(r.statusCode, String(status)).toBe(502);
    }
    expect((await admin.query(`SELECT 1 FROM business WHERE id = '900300'`)).rowCount).toBe(0);
    expect(await audit('business.creato')).toHaveLength(0);
  });

  it('POST con un guasto vero (500, 429) o senza rete: ripiego sull\'id numerico, non verificato', async () => {
    for (const [i, status] of [500, 503, 429, 0].entries()) {
      const { chiama } = await portale(conErrore(status, 'elencaSpazi'));
      const r = await chiama('POST', `${P}/business`, { corpo: { id: `90040${i}` } });
      expect(r.statusCode, String(status)).toBe(201);
      expect(r.json().verificato_in_clickup).toBe(false);
    }
  });

  it('senza verifica (ClickUp giù o non configurato) l\'id deve essere numerico: "foo" è 422 e nulla viene scritto', async () => {
    const giu = finto();
    giu.giu = true;
    for (const t of [await portale(giu), await portale(), await portale(conErrore(500, 'elencaSpazi'))]) {
      for (const id of ['foo', 'nome.dominio', '12a']) {
        const r = await t.chiama('POST', `${P}/business`, { corpo: { id } });
        expect(r.statusCode, id).toBe(422);
        expect(r.json().errore).toMatch(/solo cifre/);
      }
    }
    expect((await admin.query('SELECT count(*)::int AS n FROM business')).rows[0].n).toBe(2);
    expect(await audit('business.creato')).toHaveLength(0);
  });
});

describe('l\'id dell\'attività non si cambia', () => {
  it('PATCH con id (o nome) è rifiutato, nessuna rotta lo permette e il DB non lo consente all\'app', async () => {
    const { chiama } = await portale(finto());
    for (const corpo of [{ id: '900999' }, { id: '900999', colore: null }, { nuovo_id: 'x' }]) {
      expect((await chiama('PATCH', `${P}/business/900001`, { corpo })).statusCode, JSON.stringify(corpo)).toBe(400);
    }
    expect((await chiama('PUT', `${P}/business/900001`, { corpo: { id: '900999' } })).statusCode).toBe(404);
    expect((await chiama('POST', `${P}/business/900001`, { corpo: { id: '900999' } })).statusCode).toBe(404);
    expect((await admin.query(`SELECT id FROM business ORDER BY id`)).rows.map((r) => r.id)).toEqual(ATTIVITA);
    // l'app non ha UPDATE sulla colonna id
    await expect(pool.query(`UPDATE business SET id = '900999' WHERE id = '900001'`)).rejects.toMatchObject({ code: '42501' });
    expect((await admin.query(`SELECT id FROM business ORDER BY id`)).rows.map((r) => r.id)).toEqual(ATTIVITA);
  });
});

describe('configurazione ("Da completare")', () => {
  const campo = (name: string, opzioni: string[]): CampoLista => ({ id: `id-${name}`, name, type: 'drop_down', options: opzioni.map((o) => ({ id: `op-${o}`, name: o })) });
  /** Il Business della prima lista ha le voci alfa e beta; quella dei documenti ha solo alfa; le CRM non hanno il campo. */
  function conCampi(f: ClickUpFinto) {
    f.campiPerLista.set('lista-clienti', [campo('Business', ['alfa', 'beta'])]);
    f.campiPerLista.set('lista-proforme', [campo('Business', ['alfa'])]);
    f.campiPerLista.set('901524245091', [campo('Business', ['alfa', 'beta'])]);
    f.campiPerLista.set('901524333690', [campo('Altro', [])]);
    return f;
  }
  const voce = (c: { voci: { chiave: string; stato: string }[] }, k: string) => c.voci.find((v) => v.chiave === k)?.stato;

  it('voce presente, voce mancante, campo mancante, lista progetti da scegliere, SLA e colore', async () => {
    const f = conCampi(finto());
    await admin.query(`UPDATE business SET colore = '#2f6fed' WHERE id = '900001'`);
    await admin.query(`INSERT INTO sla_business (business, prima_risposta_ore, risoluzione_ore) VALUES ('900001', 4, 8)`);
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('proforme.lista:900001', '{"lista":"901517931489"}', 'u:x'), ('proforme.lista:900002', '{"lista":null}', 'u:x')`);
    const { chiama } = await portale(f);
    const r = await chiama('GET', `${P}/business-configurazione`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const [a, b] = r.json().attivita as { id: string; nome: string; esito: string; da_completare: number; voci: { chiave: string; stato: string; lista?: string; colore?: string }[] }[];
    expect(a).toMatchObject({ id: '900001', nome: 'alfa', esito: 'da_completare' });
    expect(voce(a!, 'nome')).toBe('ok');
    expect(a!.voci.find((v) => v.chiave === 'lista_progetti')).toMatchObject({ stato: 'scelta', lista: '901517931489' });
    expect(voce(a!, 'business_clienti')).toBe('ok');
    expect(voce(a!, 'business_documenti')).toBe('ok');
    expect(voce(a!, 'business_preclienti')).toBe('ok');
    expect(voce(a!, 'business_outreach')).toBe('campo_mancante');
    expect(voce(a!, 'sla')).toBe('ok');
    expect(a!.voci.find((v) => v.chiave === 'colore')).toMatchObject({ stato: 'ok', colore: '#2f6fed' });
    expect(a!.da_completare).toBe(1);
    expect(b).toMatchObject({ id: '900002', nome: 'beta', esito: 'da_completare' });
    expect(voce(b!, 'lista_progetti')).toBe('nessuna'); // scelta esplicita: conta come fatta
    expect(voce(b!, 'business_clienti')).toBe('ok');
    expect(voce(b!, 'business_documenti')).toBe('voce_mancante');
    expect(voce(b!, 'business_outreach')).toBe('campo_mancante');
    expect(voce(b!, 'sla')).toBe('predefiniti');
    expect(voce(b!, 'colore')).toBe('automatico');
    expect(b!.da_completare).toBe(2);
    // SLA e colore sono facoltativi: non contano
    expect(b!.voci.filter((v) => ['sla', 'colore'].includes(v.chiave)).every((v) => (v as { obbligatoria?: boolean }).obbligatoria === false)).toBe(true);
  });

  it('attività completa: tutto a posto; lista progetti non scelta = da completare', async () => {
    const f = conCampi(finto());
    f.campiPerLista.set('lista-proforme', [campo('Business', ['alfa', 'beta'])]);
    f.campiPerLista.set('901524333690', [campo('Business', ['alfa', 'beta'])]);
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('proforme.lista:900001', '{"lista":null}', 'u:x')`);
    const { chiama } = await portale(f);
    const [a, b] = (await chiama('GET', `${P}/business-configurazione`)).json().attivita;
    expect(a).toMatchObject({ id: '900001', esito: 'completa', da_completare: 0 });
    expect(voce(b, 'lista_progetti')).toBe('da_scegliere');
    expect(b).toMatchObject({ esito: 'da_completare', da_completare: 1 });
  });

  it('le letture dei campi sono una per lista, non per attività (4 liste, 2 attività)', async () => {
    const f = conCampi(finto());
    const { chiama } = await portale(f);
    await chiama('GET', `${P}/business-configurazione`);
    expect(f.campiListaChiamate).toBe(4);
    expect(f.perCategoria.background).toBe(0); // tutto in corsia interattiva del portale
  });

  it('ClickUp giù: tutto "non verificabile", mai un errore, e lo stato della lista progetti (nel DB) si vede lo stesso', async () => {
    const f = conCampi(finto());
    f.giu = true;
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('proforme.lista:900001', '{"lista":"901517931489"}', 'u:x')`);
    const { chiama } = await portale(f);
    const r = await chiama('GET', `${P}/business-configurazione`);
    expect(r.statusCode).toBe(200);
    const [a, b] = r.json().attivita;
    expect(a).toMatchObject({ id: '900001', nome: null });
    for (const k of ['nome', 'business_clienti', 'business_documenti', 'business_preclienti', 'business_outreach']) expect(voce(a, k), k).toBe('non_verificabile');
    expect(voce(a, 'lista_progetti')).toBe('scelta');
    expect(a.esito).toBe('non_verificabile');
    expect(b).toMatchObject({ esito: 'da_completare', da_completare: 1 }); // la lista da scegliere si sa anche senza ClickUp
  });

  it('senza ClickUp configurato: non verificabile; spazio non trovato in ClickUp: da completare', async () => {
    const senza = await portale();
    const [a] = (await senza.chiama('GET', `${P}/business-configurazione`)).json().attivita;
    expect(a).toMatchObject({ nome: null });
    expect(voce(a, 'nome')).toBe('non_verificabile');
    const f = conCampi(finto());
    f.nomiSpazio.delete('900001');
    const { chiama } = await portale(f);
    const r = (await chiama('GET', `${P}/business/900001/configurazione`)).json().configurazione;
    expect(voce(r, 'nome')).toBe('spazio_non_trovato');
    expect(r.esito).toBe('da_completare');
    for (const k of ['business_clienti', 'business_documenti']) expect(voce(r, k)).toBe('non_verificabile');
  });

  it('spazio_non_trovato solo per un 404: con 401 o 403 su nomeSpazio la voce è "non verificabile" e non è un errore', async () => {
    for (const status of [401, 403]) {
      const f = conErrore(status, 'nomeSpazio');
      f.campiPerLista.set('lista-clienti', [campo('Business', ['alfa'])]);
      const { chiama } = await portale(f);
      const r = await chiama('GET', `${P}/business/900001/configurazione`);
      expect(r.statusCode, String(status)).toBe(200);
      const c = r.json().configurazione;
      expect(voce(c, 'nome'), String(status)).toBe('non_verificabile');
      expect(voce(c, 'business_clienti')).toBe('non_verificabile');
      expect(c.nome).toBeNull();
    }
    const f = conErrore(404, 'nomeSpazio');
    const { chiama } = await portale(f);
    expect(voce((await chiama('GET', `${P}/business/900001/configurazione`)).json().configurazione, 'nome')).toBe('spazio_non_trovato');
  });

  it('GET per id: 404 se l\'attività non esiste; vale anche per un\'archiviata; le archiviate non sono nel riepilogo', async () => {
    const { chiama } = await portale(conCampi(finto()));
    expect((await chiama('GET', `${P}/business/999999/configurazione`)).statusCode).toBe(404);
    expect((await chiama('GET', `${P}/business/Maiuscole/configurazione`)).statusCode).toBe(400);
    await chiama('POST', `${P}/business/900002/archivia`);
    expect((await chiama('GET', `${P}/business/900002/configurazione`)).statusCode).toBe(200);
    expect((await chiama('GET', `${P}/business-configurazione`)).json().attivita.map((x: { id: string }) => x.id)).toEqual(['900001']);
  });

  it('configurazioneAttivita: un errore di ClickUp che non è un guasto (bug) non si nasconde', async () => {
    const fonte = { nomeSpazio: async () => { throw new TypeError('bug'); }, campiLista: async () => [] };
    await expect(configurazioneAttivita({ db: pool, cfg: cfgTest(), sla: { predefinito: { primaRispostaOre: 1, risoluzioneOre: 1 }, business: {} }, fonte }, [{ id: '900001', colore: null }])).rejects.toThrow('bug');
  });

  it('nessun dato personale nella risposta: solo id, nomi di spazi e stati', async () => {
    const { chiama } = await portale(conCampi(finto()));
    const testo = (await chiama('GET', `${P}/business-configurazione`)).body;
    expect(testo).not.toMatch(/@|piva|email|cliente/i);
  });
});

// Impostazioni > Variabili (#210, #215) sulla GET vera: quali voci si vedono, con che nome, con quali istruzioni, dove stanno a video e chi vale già da sé.
// Una voce aggiunta al catalogo senza nome e guida (src/variabili-guida.ts) fa fallire queste prove. Postgres reale (Docker di prova); nessuna rete.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PREDEFINITI_TESTI } from '../src/api-impostazioni.js';
import { caricaConfig } from '../src/config.js';
import { catalogoVariabili, creaConfigStore } from '../src/config-store.js';
import { firma } from '../src/dashboard-auth.js';
import { IN_AVANZATE, IN_VISTA } from '../src/variabili-guida.js';
import { caricaConfigAttiva } from '../src/variabili-attive.js';
import { admin, cfgTest, costruisci, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SESSIONE = 's'.repeat(40);
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SESSIONE,
  DASHBOARD_URL_BASE: URL_BASE,
  CIFRATURA_CHIAVI: `1:${randomBytes(32).toString('base64')}`,
  CIFRATURA_KID_ATTIVO: '1',
};
const P = '/dashboard/api/impostazioni/variabili';
const intestazioni = () => {
  const adesso = Math.floor(Date.now() / 1000);
  return {
    cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Prova', email: 'prova@example.org', ruoli: ['owner'], business: null, exp: adesso + 3600, auth_time: adesso - 30 }, SESSIONE)}`,
    'x-richiesta': 'portale',
    origin: URL_BASE,
  };
};

/** Le voci tolte dal portale (#215): src/config.ts le legge ancora dall'ambiente. */
const TOLTE = [
  'CLICKUP_CAMPO_AREA_ID', 'CLICKUP_CAMPO_RATA_ID', 'WORKER_ATTESA_CLICKUP_MIN', 'CLICKUP_RPM', 'CLICKUP_RAFFICA', 'CLICKUP_CACHE_TTL_SEC', 'CLICKUP_CACHE_MAX_VECCHIO_SEC',
  'CLICKUP_CACHE_MAX_ELEMENTI', 'CLICKUP_CACHE_RICARICA_COMPLETA_SEC', 'CLICKUP_API_URL', 'GC_API_URL', 'GOTENBERG_URL', 'WORKER_INTERNI_SEC', 'WORKER_ESTERNI_SEC',
  'RICONCILIAZIONE_ORA', 'RISERVATO_MAX_ORE', 'CLICKUP_CLIENTI_CAMPO_EMAIL_ID', 'CLICKUP_CLIENTI_CAMPO_PIVA_ID', 'CLICKUP_CLIENTI_CAMPO_CF_ID',
  'CLICKUP_CLIENTI_CAMPO_TELEFONO_ID', 'CLICKUP_CLIENTI_CAMPO_BUSINESS_ID',
];

interface Voce {
  chiave: string;
  gruppo: string;
  nome?: string;
  guida?: Record<string, unknown>;
  in_vista?: boolean;
  sezione?: string;
  posizione?: number;
  valore_in_uso?: unknown;
  predefinita?: boolean;
  per_nome?: boolean;
}

/** Il portale come dopo un avvio con questo ambiente (senza i nomi in `senza`). */
async function apri(extra: Record<string, string> = {}, senza: string[] = []) {
  const env: Record<string, string | undefined> = { ...ENV_TEST, ...ENV, ...extra };
  for (const k of senza) delete env[k];
  const r = await caricaConfigAttiva({ env, pool, log: logMuto, creaNotifica: () => notificheFinte() });
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const t = await costruisci({ pool, cfg: r.cfg, variabili: { configStore: r.store, statoVariabili: r.stato } });
  const g = await t.app.inject({ method: 'GET', url: P, headers: intestazioni() });
  expect(g.statusCode).toBe(200);
  const voci = g.json().voci as Voce[];
  return { ...t, cfg: r.cfg, voci, v: (k: string) => voci.find((x) => x.chiave === k)! };
}

describe('le voci mostrate', () => {
  it('sono 42, ognuna con un nome semplice e unico e i quattro campi dell’icona (i)', async () => {
    const t = await apri();
    const difetti: string[] = [];
    for (const v of t.voci) {
      const nome = v.nome?.trim();
      if (!nome || nome === v.chiave || /[A-Z0-9]+_[A-Z0-9_]*/.test(nome)) difetti.push(`${v.chiave}: nome`);
      for (const campo of ['serve', 'dove', 'esempio', 'vuota']) {
        const x = v.guida?.[campo];
        if (typeof x !== 'string' || x.trim() === '') difetti.push(`${v.chiave}: ${campo}`);
      }
    }
    expect(difetti).toEqual([]);
    expect(new Set(t.voci.map((v) => v.nome)).size).toBe(t.voci.length);
    expect(t.voci).toHaveLength(42);
    // ogni guida ha la sua voce nel catalogo e nessuna chiave è in due elenchi
    const guide = [...IN_VISTA, ...IN_AVANZATE].map((v) => v.chiave);
    expect(guide.sort()).toEqual(catalogoVariabili().map((v) => v.chiave).sort());
    await t.app.close();
  });

  it('le 21 tolte non ci sono, PUT e DELETE le rifiutano e un valore già salvato non si legge', async () => {
    expect(TOLTE).toHaveLength(21);
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('CLICKUP_RPM', '7', 'u:a')`);
    const t = await apri();
    expect(t.cfg.clickup!.rpm).toBe(90);
    for (const k of TOLTE) {
      expect(t.v(k), k).toBeUndefined();
      const put = await t.app.inject({ method: 'PUT', url: `${P}/${k}`, headers: intestazioni(), payload: { valore: '10' } });
      const del = await t.app.inject({ method: 'DELETE', url: `${P}/${k}`, headers: intestazioni() });
      expect([put.statusCode, put.json().errore, del.statusCode], k).toEqual([400, 'chiave non ammessa', 400]);
    }
    expect((await admin.query('SELECT chiave FROM impostazioni')).rows).toEqual([{ chiave: 'CLICKUP_RPM' }]);
    await t.app.close();
  });

  it('config.ts continua a leggerle dall’ambiente', () => {
    const c = caricaConfig({
      ...ENV_TEST,
      CLICKUP_CAMPO_AREA_ID: 'area', CLICKUP_CAMPO_RATA_ID: 'rata', WORKER_ATTESA_CLICKUP_MIN: '11', CLICKUP_RPM: '12', CLICKUP_RAFFICA: '13', CLICKUP_CACHE_TTL_SEC: '14',
      CLICKUP_CACHE_MAX_VECCHIO_SEC: '15', CLICKUP_CACHE_MAX_ELEMENTI: '16', CLICKUP_CACHE_RICARICA_COMPLETA_SEC: '17', CLICKUP_API_URL: 'https://clickup.example.org',
      GC_API_URL: 'https://gc.example.org', GOTENBERG_URL: 'http://pdf:3001', WORKER_INTERNI_SEC: '31', WORKER_ESTERNI_SEC: '61', RICONCILIAZIONE_ORA: '5', RISERVATO_MAX_ORE: '18',
      CLICKUP_CLIENTI_CAMPO_EMAIL_ID: 'e', CLICKUP_CLIENTI_CAMPO_PIVA_ID: 'p', CLICKUP_CLIENTI_CAMPO_CF_ID: 'f', CLICKUP_CLIENTI_CAMPO_TELEFONO_ID: 't',
      CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: 'b',
    });
    expect([c.clickup!.campi.area, c.clickup!.campi.rata, c.clickup!.rpm, c.clickup!.raffica, c.clickup!.apiUrl]).toEqual(['area', 'rata', 12, 13, 'https://clickup.example.org']);
    expect(c.clickup!.cache).toEqual({ ttlMs: 14_000, maxVecchioMs: 15_000, maxElementi: 16, ricaricaCompletaMs: 17_000 });
    expect(c.worker).toEqual({ interniSec: 31, esterniSec: 61, attesaClickupMin: 11 });
    expect(c.riconciliazione).toEqual({ oraRoma: 5, riservatoMaxOre: 18 });
    expect([c.gocardless!.apiUrl, c.proforme.gotenbergUrl]).toEqual(['https://gc.example.org', 'http://pdf:3001']);
    expect(c.crm!.campiClienti).toEqual({ email: 'e', partitaIva: 'p', codiceFiscale: 'f', telefono: 't', business: 'b' });
  });
});

describe('dove stanno a video', () => {
  it('le 12 in vista, con sezione e ordine', async () => {
    const t = await apri();
    const vista = t.voci.filter((v) => v.in_vista === true).sort((a, b) => a.posizione! - b.posizione!);
    expect(vista.map((v) => [v.sezione, v.nome])).toEqual([
      ['ClickUp', 'Chiave API ClickUp'],
      ['Stripe', 'Chiave API Stripe'],
      ['Stripe', 'Chiave webhook Stripe'],
      ['GoCardless', 'Chiave API GoCardless'],
      ['GoCardless', 'Chiave webhook GoCardless'],
      ['Email (Brevo)', 'Chiave API Brevo'],
      ['Email (Brevo)', 'Mittente email'],
      ['Email (Brevo)', 'Copia all’amministrazione'],
      ['Telegram', 'Token del bot Telegram'],
      ['Telegram', 'Chat Telegram'],
      ['Interruttori', 'Proforme dal portale'],
      ['Interruttori', 'Numero alle fatture da ClickUp'],
    ]);
    expect(vista.map((v) => v.posizione)).toEqual([...Array(12).keys()]);
    await t.app.close();
  });

  it('le altre 30 in «Avanzate», per gruppo, senza sezione né posizione', async () => {
    const t = await apri();
    const gruppi = new Map<string, string[]>();
    for (const v of t.voci.filter((x) => x.in_vista !== true)) {
      expect([v.sezione, v.posizione], v.chiave).toEqual([undefined, undefined]);
      gruppi.set(v.gruppo, [...(gruppi.get(v.gruppo) ?? []), v.nome!]);
    }
    expect([...gruppi]).toEqual([
      ['Stripe', ['Pagamenti Stripe veri', 'Attività di riserva per Stripe', 'Attività di ogni account Stripe']],
      ['Pagamenti', ['Documento creato dai pagamenti']],
      ['GoCardless', ['Quando nasce la fattura GoCardless', 'Attività di GoCardless']],
      ['ClickUp', ['Lista ClickUp delle fatture', 'Lista ClickUp delle proforme', 'Lista ClickUp dei clienti', 'Lista ClickUp dei ticket', 'Lista ClickUp dei pacchetti ore', 'Lista ClickUp Lead-Outreach', 'Lista ClickUp pre-CLIENTI-B2B']],
      ['ClickUp: campi', ['totale fattura', 'totale proforma', 'data documento', 'data fattura', 'email cliente', 'ragione sociale', 'progetto', 'cliente', 'pagata', 'data incasso', 'metodo di pagamento'].map((x) => `Campo ClickUp: ${x}`)],
      ['Archivio su B2', ['ID chiave Backblaze', 'Chiave segreta Backblaze', 'Bucket Backblaze dell’archivio', 'Indirizzo interno di Keycloak', 'Client Keycloak per gli accessi', 'Segreto del client Keycloak']],
    ]);
    await t.app.close();
  });
});

describe('chi vale già non manca', () => {
  it('i predefiniti mandati alla pagina sono quelli che fa caricaConfig senza variabile', async () => {
    const t = await apri({ B2_EXPORT_KEY_ID: 'idChiaveDiProva123', B2_EXPORT_APP_KEY: 'chiave-b2-di-prova-123', B2_EXPORT_BUCKET: 'bucket-di-prova', KEYCLOAK_EVENTI_URL: 'http://keycloak:8080', KEYCLOAK_EVENTI_SECRET: 'segreto-di-prova' });
    const inUso = {
      CLICKUP_LIST_ID_TICKET: t.cfg.ticketing!.listaTicket,
      CLICKUP_LIST_ID_PACCHETTI: t.cfg.ticketing!.listaPacchetti,
      CLICKUP_LIST_ID_LEAD_OUTREACH: t.cfg.pipelineCrm!.listaOutreach,
      CLICKUP_LIST_ID_PRECLIENTI_B2B: t.cfg.pipelineCrm!.listaPreclienti,
      KEYCLOAK_EVENTI_CLIENT_ID: t.cfg.exportRegistro!.keycloak!.clientId,
    };
    expect(PREDEFINITI_TESTI).toEqual(inUso);
    for (const [k, x] of Object.entries(inUso)) expect(t.v(k), k).toMatchObject({ predefinita: true, valore_in_uso: x });
    await t.app.close();
  });

  it('con il valore del server non è più «predefinita»', async () => {
    const t = await apri({ CLICKUP_LIST_ID_TICKET: 'lista-mia', KEYCLOAK_EVENTI_CLIENT_ID: 'client-mio' });
    for (const [k, x] of [['CLICKUP_LIST_ID_TICKET', 'lista-mia'], ['KEYCLOAK_EVENTI_CLIENT_ID', 'client-mio']] as const) {
      expect(t.v(k).valore_in_uso).toBe(x);
      expect(t.v(k)).not.toHaveProperty('predefinita');
    }
    await t.app.close();
  });

  it('il campo cliente vuoto è «trovato per nome», senza valore; gli altri campi vuoti no', async () => {
    const t = await apri({}, ['CLICKUP_CAMPO_CLIENTE_ID', 'CLICKUP_CAMPO_PROGETTO_ID']);
    expect(t.v('CLICKUP_CAMPO_CLIENTE_ID')).toMatchObject({ per_nome: true });
    expect(t.v('CLICKUP_CAMPO_CLIENTE_ID')).not.toHaveProperty('valore_in_uso');
    expect(t.v('CLICKUP_CAMPO_CLIENTE_ID')).not.toHaveProperty('predefinita');
    for (const campo of ['per_nome', 'predefinita']) expect(t.v('CLICKUP_CAMPO_PROGETTO_ID')).not.toHaveProperty(campo);
    await t.app.close();
    const u = await apri({ CLICKUP_CAMPO_CLIENTE_ID: 'campo-mio' });
    expect(u.v('CLICKUP_CAMPO_CLIENTE_ID')).not.toHaveProperty('per_nome');
    await u.app.close();
  });

  it('un segreto che vale solo dal server si riconosce: origine «env», non impostata, senza valore', async () => {
    const t = await apri();
    expect(t.v('CLICKUP_TOKEN')).toMatchObject({ origine: 'env', impostata: false });
    expect(t.v('CLICKUP_TOKEN')).not.toHaveProperty('valore_in_uso');
    await creaConfigStore(pool, t.cfg).imposta('CLICKUP_TOKEN', 'pk_valore_di_prova', { chi: 'sub-owner-1', ruolo: 'owner', rete: null });
    await t.app.close();
    const u = await apri();
    expect(u.v('CLICKUP_TOKEN')).toMatchObject({ origine: 'db', impostata: true });
    await u.app.close();
  });
});

// Impostazioni > Variabili (#54.1, #58 D7-D9, D15): configurazione della chiave, ConfigStore, API solo owner. Postgres reale (Docker di prova).
// Tutti i valori usati qui sono di PROVA (non sono segreti): le chiavi di cifratura sono casuali a ogni esecuzione.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { caricaConfig } from '../src/config.js';
import { ErroreCifratura, creaCifratura } from '../src/cifratura.js';
import { ConfigStore, ErroreConfig, MARCATORE_REVOCA, catalogoVariabili, creaConfigStore, validaValore, type Attore, type VoceCatalogo } from '../src/config-store.js';
import { firma } from '../src/dashboard-auth.js';
import { admin, cfgTest, costruisci, logCatturato, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';
import { PREDEFINITI_INTERRUTTORI } from '../src/api-impostazioni.js';
import { caricaConfigAttiva, statoSoloEnv } from '../src/variabili-attive.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO_SESSIONE = 's'.repeat(40);
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO_SESSIONE,
  DASHBOARD_URL_BASE: URL_BASE,
};
const chiave = () => randomBytes(32).toString('base64');
const K1 = chiave();
const K2 = chiave();
const ENV_CIFRATURA = { CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: '1' };

type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
/** `accesso`: secondi fa dell'ultima autenticazione; null = sessione senza auth_time. */
const cookie = (ruoli: Ruolo[], o: { accesso?: number | null; business?: string[] | null; sub?: string; nome?: string; email?: string } = {}) => {
  const adesso = Math.floor(Date.now() / 1000);
  const accesso = o.accesso === undefined ? 30 : o.accesso;
  return {
    cookie: `__Host-dash_sess=${firma(
      { sub: o.sub ?? 'sub-owner-1', nome: o.nome ?? 'Elia Prova', email: o.email ?? 'elia@example.org', ruoli, business: o.business ?? (ruoli.includes('owner') ? null : ['1201170000006998']), exp: adesso + 3600, ...(accesso === null ? {} : { auth_time: adesso - accesso }) },
      SEGRETO_SESSIONE,
    )}`,
  };
};
const OWNER = cookie(['owner']);
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/impostazioni/variabili';

async function portale(o: { extra?: Record<string, string>; logger?: unknown; vari?: Parameters<typeof costruisci>[0]['variabili'] } = {}) {
  const cfg = cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA, ...o.extra });
  // L'utente come lo registra il portale al login: solo sub e ruoli, nessun nome (#76); chi ha scritto si mostra col sub.
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const t = await costruisci({ pool, cfg, logger: o.logger, variabili: o.vari });
  return { ...t, cfg };
}

// Valori di prova, riconoscibili nei log e nelle risposte.
const SEG = 'sk_prova_VALORE-SEGRETO-DI-PROVA-1234567890';
const SEG2 = 'whsec_prova_ALTRO-VALORE-SEGRETO-0987654321';
// Valori di prova con il prefisso richiesto dal controllo del formato (#210), composti per non somigliare a chiavi vere.
const SEG_STRIPE = ['sk', 'prova', 'SECONDO-VALORE-DI-PROVA'].join('_');
const SEG_CLICKUP = ['pk', 'prova', 'VALORE-DI-PROVA'].join('_');

describe('configurazione della chiave di cifratura', () => {
  const base = ENV_TEST;
  const con = (extra: Record<string, string>) => caricaConfig({ ...base, ...extra });

  it('assente: il servizio parte, cifratura non configurata', () => {
    expect(con({}).cifratura).toBeUndefined();
  });

  it('kid:base64 separati da virgola, più il kid attivo', () => {
    const c = con({ CIFRATURA_CHIAVI: `1:${K1}, 7:${K2}`, CIFRATURA_KID_ATTIVO: '7' }).cifratura!;
    expect([...c.chiavi.keys()]).toEqual([1, 7]);
    expect(c.attiva).toBe(7);
    expect(c.chiavi.get(1)).toEqual(Buffer.from(K1, 'base64'));
  });

  it('configurazione a metà, formato errato, kid ripetuto o non presente, chiave corta o non casuale: errore di avvio senza citare la chiave', () => {
    const errori: [Record<string, string>, RegExp][] = [
      [{ CIFRATURA_CHIAVI: `1:${K1}` }, /a metà/],
      [{ CIFRATURA_KID_ATTIVO: '1' }, /a metà/],
      [{ CIFRATURA_CHIAVI: K1, CIFRATURA_KID_ATTIVO: '1' }, /formato kid:base64/],
      [{ CIFRATURA_CHIAVI: `1:${K1.slice(0, 20)}`, CIFRATURA_KID_ATTIVO: '1' }, /formato kid:base64/],
      [{ CIFRATURA_CHIAVI: `01:${K1}`, CIFRATURA_KID_ATTIVO: '1' }, /formato kid:base64/],
      [{ CIFRATURA_CHIAVI: `1:${K1},1:${K2}`, CIFRATURA_KID_ATTIVO: '1' }, /kid ripetuto/],
      [{ CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: '2' }, /CIFRATURA_KID_ATTIVO/],
      [{ CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: 'x' }, /CIFRATURA_KID_ATTIVO/],
      [{ CIFRATURA_CHIAVI: `1:${Buffer.alloc(32, 7).toString('base64')}`, CIFRATURA_KID_ATTIVO: '1' }, /non casuale/],
      // meno di 16 byte distinti: 8 valori ripetuti 4 volte, e 15 valori distinti
      [{ CIFRATURA_CHIAVI: `1:${Buffer.from(Array.from({ length: 32 }, (_, i) => 100 + (i % 8))).toString('base64')}`, CIFRATURA_KID_ATTIVO: '1' }, /non casuale/],
      [{ CIFRATURA_CHIAVI: `1:${Buffer.from(Array.from({ length: 32 }, (_, i) => 100 + Math.min(i, 14))).toString('base64')}`, CIFRATURA_KID_ATTIVO: '1' }, /non casuale/],
      // kid diversi con gli stessi byte (anche scritti con l'alfabeto base64url)
      [{ CIFRATURA_CHIAVI: `1:${K1},2:${K1}`, CIFRATURA_KID_ATTIVO: '1' }, /stessa chiave di un altro kid/],
      [{ CIFRATURA_CHIAVI: `1:${K1},2:${K1.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`, CIFRATURA_KID_ATTIVO: '1' }, /stessa chiave di un altro kid/],
      [{ CIFRATURA_CHIAVI: `1:${K1},`, CIFRATURA_KID_ATTIVO: '1' }, /voce 2/],
    ];
    for (const [env, re] of errori) {
      let msg = '';
      try {
        con(env);
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg, JSON.stringify(Object.keys(env))).toMatch(re);
      expect(msg).not.toContain(K1);
      expect(msg).not.toContain(K2);
      expect(msg).not.toMatch(/[A-Za-z0-9+/_-]{40,}/); // nessuna chiave in chiaro, nemmeno quelle di prova di questo caso
    }
  });

  it('al limite: 16 byte distinti sono accettati', () => {
    const k = Buffer.from(Array.from({ length: 32 }, (_, i) => 100 + (i % 16))).toString('base64');
    expect(con({ CIFRATURA_CHIAVI: `3:${k}`, CIFRATURA_KID_ATTIVO: '3' }).cifratura?.attiva).toBe(3);
  });

  it('il riassunto per i log dice solo se la cifratura c’è', async () => {
    const { riassuntoConfig } = await import('../src/config.js');
    const r = JSON.stringify(riassuntoConfig(con({ CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: '1' })));
    expect(r).toContain('"cifratura":true');
    expect(r).not.toContain(K1);
  });
});

describe('catalogo', () => {
  it('nessuna chiave libera: solo nomi del catalogo; niente variabili dei backend ticket né del CRM sincronizzato (#72)', () => {
    const cat = catalogoVariabili();
    const nomi = new Set(cat.map((v) => v.chiave));
    expect(nomi.size).toBe(cat.length); // niente doppioni
    for (const k of ['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'GC_API_TOKEN', 'CLICKUP_TOKEN', 'TELEGRAM_BOT_TOKEN', 'CLICKUP_LIST_ID_FATTURA', 'CLICKUP_LIST_ID_TICKET', 'CLICKUP_CAMPO_CLIENTE_ID', 'B2_EXPORT_BUCKET', 'KEYCLOAK_EVENTI_URL']) expect(nomi.has(k), k).toBe(true);
    // variabili di avvio e di protezione del portale: fuori dal catalogo
    // tolte con i backend ticket e la sincronizzazione CRM (S3-A)
    for (const k of ['APP_PG_PASS', 'KEYCLOAK_CLIENT_SECRET', 'DASHBOARD_SESSION_SECRET', 'N8N_TOKEN', 'OWNER_TOKEN', 'CIFRATURA_CHIAVI', 'TICKET_BACKEND_URL_HEYCIAR', 'TICKET_BACKEND_URL_RETI', 'TICKET_BACKEND_TOKEN_HEYCIAR', 'TICKET_TOKEN_HEYCIAR', 'TICKET_SYNC_MIN', 'TICKET_FONTI', 'CRM_SYNC_CLIENTI_MIN', 'CRM_CREA_CLIENTI', 'CRM_BUSINESS_PREDEFINITO', 'CRM_BUSINESS_ALIAS', 'BREVO_SMTP_HOST', 'BREVO_SMTP_PORT', 'BREVO_SMTP_UTENTE', 'BREVO_SMTP_PASSWORD', 'BREVO_MITTENTE_EMAIL', 'BREVO_MITTENTE_NOME']) expect(nomi.has(k), k).toBe(false);
    // le KEYCLOAK_* di login restano solo nell'ambiente; uniche ammesse quelle del client di sola lettura dell'export (#156)
    expect([...nomi].filter((k) => k.startsWith('KEYCLOAK_')).sort()).toEqual(['KEYCLOAK_EVENTI_CLIENT_ID', 'KEYCLOAK_EVENTI_SECRET', 'KEYCLOAK_EVENTI_URL']);
    expect(cat.filter((v) => v.gruppo === 'Archivio su B2').map((v) => [v.chiave, v.segreto])).toEqual([
      ['B2_EXPORT_KEY_ID', false], ['B2_EXPORT_APP_KEY', true], ['B2_EXPORT_BUCKET', false],
      ['KEYCLOAK_EVENTI_URL', false], ['KEYCLOAK_EVENTI_CLIENT_ID', false], ['KEYCLOAK_EVENTI_SECRET', true],
    ]);
    expect(cat.find((v) => v.chiave === 'STRIPE_API_KEY')!.segreto).toBe(true);
    expect(cat.find((v) => v.chiave === 'TELEGRAM_CHAT_ID')!.segreto).toBe(false);
  });
});

describe('permessi e protezioni', () => {
  it('senza sessione 401; owner sì; amministrazione e assistenza 403 su lettura, scrittura e revoca', async () => {
    const { app } = await portale();
    expect((await app.inject({ method: 'GET', url: P })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: P, headers: OWNER })).statusCode).toBe(200);
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      const h = { ...cookie([ruolo]), ...scrive };
      expect((await app.inject({ method: 'GET', url: P, headers: h })).statusCode, ruolo).toBe(403);
      expect((await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } })).statusCode, ruolo).toBe(403);
      expect((await app.inject({ method: 'DELETE', url: `${P}/STRIPE_API_KEY`, headers: h })).statusCode, ruolo).toBe(403);
    }
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM audit_log')).rowCount).toBe(0);
    await app.close();
  });

  it('le scritture senza l’intestazione del portale o con un’altra origine sono rifiutate (CSRF)', async () => {
    const { app } = await portale();
    const r1 = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: OWNER, payload: { valore: SEG } });
    expect(r1.statusCode).toBe(403);
    const r2 = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: { ...OWNER, 'x-richiesta': 'portale', origin: 'https://altro.example.com' }, payload: { valore: SEG } });
    expect(r2.statusCode).toBe(403);
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    await app.close();
  });

  it('chiave fuori catalogo o malformata: 400, e nulla viene scritto', async () => {
    const { app } = await portale();
    for (const k of ['APP_PG_PASS', 'CHIAVE_INVENTATA', 'OWNER_TOKEN', 'CIFRATURA_CHIAVI']) {
      for (const metodo of ['PUT', 'DELETE'] as const) {
        const r = await app.inject({ method: metodo, url: `${P}/${k}`, headers: { ...OWNER, ...scrive }, payload: metodo === 'PUT' ? { valore: SEG } : undefined });
        expect(r.statusCode, `${metodo} ${k}`).toBe(400);
      }
    }
    expect((await app.inject({ method: 'PUT', url: `${P}/${encodeURIComponent("x'; DROP TABLE segreti;--")}`, headers: { ...OWNER, ...scrive }, payload: { valore: SEG } })).statusCode).toBe(400);
    // body non ammesso
    expect((await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: { ...OWNER, ...scrive }, payload: { valore: SEG, extra: 1 } })).statusCode).toBe(400);
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM audit_log')).rowCount).toBe(0);
    await app.close();
  });

  it('riautenticazione: senza auth_time o con accesso più vecchio di 15 minuti, 401 con rifai_login e nulla viene scritto; con accesso recente passa', async () => {
    const { app } = await portale();
    for (const accesso of [null, 16 * 60, 3 * 3600]) {
      const h = { ...cookie(['owner'], { accesso }), ...scrive };
      const put = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } });
      expect(put.statusCode, String(accesso)).toBe(401);
      expect(put.json()).toMatchObject({ rifai_login: true, url_login: '/dashboard/login?riautentica=completa' });
      const del = await app.inject({ method: 'DELETE', url: `${P}/STRIPE_API_KEY`, headers: h });
      expect(del.statusCode).toBe(401);
      expect(del.json().rifai_login).toBe(true);
    }
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM audit_log')).rowCount).toBe(0);
    // la lettura non richiede un accesso recente
    expect((await app.inject({ method: 'GET', url: P, headers: cookie(['owner'], { accesso: 3 * 3600 }) })).statusCode).toBe(200);
    const ok = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: { ...cookie(['owner'], { accesso: 14 * 60 }), ...scrive }, payload: { valore: SEG } });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it('un valore non valido dà 400 prima di chiedere di rifare il login', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: { ...cookie(['owner'], { accesso: null }), ...scrive }, payload: { valore: 'corto' } });
    expect(r.statusCode).toBe(400);
    await app.close();
  });
});

describe('segreti: sola scrittura', () => {
  it('PUT cifra e salva; né la risposta né il GET né i log contengono il valore (né il cifrato)', async () => {
    const { righe, logger } = logCatturato();
    const { app } = await portale({ logger });
    const h = { ...OWNER, ...scrive };
    const put = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } });
    expect(put.statusCode).toBe(200);
    const stato = put.json();
    expect(stato).toMatchObject({ chiave: 'STRIPE_API_KEY', segreta: true, impostata: true, impostata_da: 'sub-owner-1' });
    expect(stato.impostata_il).toBeTruthy();
    expect(stato).not.toHaveProperty('valore');

    const riga = (await admin.query<{ valore_cifrato: string; kid: number }>(`SELECT valore_cifrato, kid FROM segreti WHERE chiave = 'STRIPE_API_KEY'`)).rows[0]!;
    expect(riga.kid).toBe(1);
    expect(riga.valore_cifrato).toMatch(/^c1\.1\./);
    expect(riga.valore_cifrato).not.toContain(SEG);

    const get = await app.inject({ method: 'GET', url: P, headers: OWNER });
    expect(get.statusCode).toBe(200);
    const voci = get.json().voci as Record<string, unknown>[];
    const s = voci.find((v) => v.chiave === 'STRIPE_API_KEY')!;
    expect(s).toMatchObject({ impostata: true, impostata_da: 'sub-owner-1', segreta: true });
    expect(voci.find((v) => v.chiave === 'GC_API_TOKEN')).toMatchObject({ impostata: false });
    for (const testoRisposta of [put.body, get.body, JSON.stringify(put.headers), JSON.stringify(get.headers)]) {
      expect(testoRisposta).not.toContain(SEG);
      expect(testoRisposta).not.toContain(riga.valore_cifrato);
      expect(testoRisposta).not.toContain('valore_cifrato');
    }
    // sui segreti non esiste una proprietà "valore" in nessuna voce
    expect(voci.filter((v) => v.segreta).every((v) => !('valore' in v))).toBe(true);

    await app.close();
    const log = righe.join('\n');
    expect(log).not.toContain(SEG);
    expect(log).not.toContain(riga.valore_cifrato);
    expect(log).not.toContain(K1);
    expect(log).toContain('STRIPE_API_KEY'); // si logga il nome della chiave, mai il valore
  });

  it('un valore non valido non viene riportato nell’errore né nei log', async () => {
    const { righe, logger } = logCatturato();
    const { app } = await portale({ logger });
    const h = { ...OWNER, ...scrive };
    const corto = 'abc';
    const conControllo = 'valore-segreto-con\u0000controllo-di-prova';
    for (const valore of [corto, conControllo, 12345, true]) {
      const r = await app.inject({ method: 'PUT', url: `${P}/CLICKUP_TOKEN`, headers: h, payload: { valore } });
      expect(r.statusCode).toBe(400);
      expect(r.body).not.toContain('valore-segreto-con');
      expect(r.body).not.toContain(corto + '"');
    }
    // la chiave Stripe vuole almeno 16 caratteri
    expect((await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG2.slice(0, 12) } })).statusCode).toBe(400);
    // i token delle fonti ticket non esistono più
    expect((await app.inject({ method: 'PUT', url: `${P}/TICKET_BACKEND_TOKEN_HEYCIAR`, headers: h, payload: { valore: SEG2 } })).statusCode).toBe(400);
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    await app.close();
    expect(righe.join('\n')).not.toContain('valore-segreto-con');
  });

  it('round-trip: leggiPerUso decifra (con trim ai lati); il valore nel DB resta cifrato; nuovo PUT sostituisce', async () => {
    const { app, cfg } = await portale();
    const h = { ...OWNER, ...scrive };
    await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: `  ${SEG}\n` } });
    const store = creaConfigStore(pool, cfg);
    expect(await store.leggiPerUso('STRIPE_API_KEY')).toBe(SEG);
    expect(await store.leggiPerUso('GC_API_TOKEN')).toBeUndefined(); // mai impostato
    await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG_STRIPE } });
    expect(await store.leggiPerUso('STRIPE_API_KEY')).toBe(SEG_STRIPE);
    expect((await admin.query(`SELECT count(*)::int AS n FROM segreti`)).rows[0]!.n).toBe(1);
    // leggiPerUso vale solo per i segreti del catalogo
    await expect(store.leggiPerUso('TELEGRAM_CHAT_ID')).rejects.toMatchObject({ codice: 400 });
    await expect(store.leggiPerUso('NON_IN_CATALOGO')).rejects.toMatchObject({ codice: 400 });
    await app.close();
  });

  it('AAD legata alla chiave: un valore copiato su un’altra chiave non si decifra', async () => {
    const { app, cfg } = await portale();
    const h = { ...OWNER, ...scrive };
    await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } });
    await app.inject({ method: 'PUT', url: `${P}/GC_API_TOKEN`, headers: h, payload: { valore: SEG2 } });
    // scambio: il cifrato di STRIPE_API_KEY copiato sotto GC_API_TOKEN (come superutente, aggirando i grant)
    await admin.query(`UPDATE segreti SET valore_cifrato = (SELECT valore_cifrato FROM segreti WHERE chiave = 'STRIPE_API_KEY') WHERE chiave = 'GC_API_TOKEN'`);
    const store = creaConfigStore(pool, cfg);
    await expect(store.leggiPerUso('GC_API_TOKEN')).rejects.toBeInstanceOf(ErroreCifratura);
    await expect(store.leggiPerUso('GC_API_TOKEN')).rejects.toThrow('decifratura fallita');
    expect(await store.leggiPerUso('STRIPE_API_KEY')).toBe(SEG); // l'originale resta leggibile
    await app.close();
  });

  it('kid: si scrive con il kid attivo; senza la chiave di quel kid la lettura per uso fallisce senza citare la chiave', async () => {
    const { app, cfg } = await portale({ extra: { CIFRATURA_CHIAVI: `1:${K1},2:${K2}`, CIFRATURA_KID_ATTIVO: '2' } });
    await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: { ...OWNER, ...scrive }, payload: { valore: SEG } });
    expect((await admin.query(`SELECT kid FROM segreti_meta WHERE chiave = 'STRIPE_API_KEY'`)).rows[0]!.kid).toBe(2);
    const soloK1 = creaConfigStore(pool, cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA }));
    const errore = await soloK1.leggiPerUso('STRIPE_API_KEY').catch((e: Error) => e);
    expect(errore).toBeInstanceOf(ErroreCifratura);
    expect((errore as Error).message).not.toContain(K1);
    expect(await creaConfigStore(pool, cfg).leggiPerUso('STRIPE_API_KEY')).toBe(SEG);
    await app.close();
  });

  it('DELETE revoca: valore sovrascritto, elenco "revocata", leggiPerUso senza valore, seconda revoca 404, si può reimpostare', async () => {
    const { app, cfg } = await portale();
    const h = { ...OWNER, ...scrive };
    const url = `${P}/GC_API_TOKEN`;
    expect((await app.inject({ method: 'DELETE', url, headers: h })).statusCode).toBe(404); // mai impostato
    await app.inject({ method: 'PUT', url, headers: h, payload: { valore: SEG } });
    const prima = (await admin.query<{ valore_cifrato: string }>(`SELECT valore_cifrato FROM segreti WHERE chiave = 'GC_API_TOKEN'`)).rows[0]!.valore_cifrato;

    const del = await app.inject({ method: 'DELETE', url, headers: h });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toMatchObject({ chiave: 'GC_API_TOKEN', impostata: false, revocata_da: 'sub-owner-1' });
    expect(del.json().revocata_il).toBeTruthy();
    expect(del.body).not.toContain(SEG);

    const dopo = (await admin.query<{ valore_cifrato: string; impostata_da: string }>(`SELECT valore_cifrato, impostata_da FROM segreti WHERE chiave = 'GC_API_TOKEN'`)).rows[0]!;
    expect(dopo.valore_cifrato).not.toBe(prima); // il valore precedente non c'è più nella riga
    expect(dopo.impostata_da).toBe('r:sub-owner-1'); // prefisso fisso e sub, mai nome o email
    const store = creaConfigStore(pool, cfg);
    expect(await store.leggiPerUso('GC_API_TOKEN')).toBeUndefined();
    // il marcatore c'è davvero, cifrato con la stessa AAD
    const cif = creaCifratura({ chiavi: new Map([[1, Buffer.from(K1, 'base64')]]), attiva: 1 });
    expect(cif.decifra(dopo.valore_cifrato, 'segreti:GC_API_TOKEN')).toBe(MARCATORE_REVOCA);

    const voce = ((await app.inject({ method: 'GET', url: P, headers: OWNER })).json().voci as Record<string, unknown>[]).find((v) => v.chiave === 'GC_API_TOKEN')!;
    expect(voce).toMatchObject({ impostata: false, revocata_da: 'sub-owner-1' });
    expect((await app.inject({ method: 'DELETE', url, headers: h })).statusCode).toBe(404); // già revocata

    expect((await app.inject({ method: 'PUT', url, headers: h, payload: { valore: SEG2 } })).statusCode).toBe(200);
    expect(await store.leggiPerUso('GC_API_TOKEN')).toBe(SEG2);
    await app.close();
  });

  it('nessun segreto in chiaro nel DB: né in segreti, né in impostazioni, né in audit_log', async () => {
    const { app } = await portale();
    const h = { ...OWNER, ...scrive };
    await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } });
    await app.inject({ method: 'PUT', url: `${P}/TELEGRAM_CHAT_ID`, headers: h, payload: { valore: '-100123456' } });
    const tutto = JSON.stringify([
      (await admin.query('SELECT * FROM segreti')).rows,
      (await admin.query('SELECT * FROM impostazioni')).rows,
      (await admin.query('SELECT * FROM audit_log')).rows,
    ]);
    expect(tutto).not.toContain(SEG);
    await app.close();
  });
});

describe('limiti di lunghezza esposti alla pagina', () => {
  it('segreti: lunghezza_min (quella della voce, 8 se non indicata); testo e url: lunghezza_max (500 se non indicata); altri tipi nessuno', async () => {
    const { app } = await portale();
    const get = await app.inject({ method: 'GET', url: P, headers: OWNER });
    const voci = get.json().voci as Record<string, unknown>[];
    const v = (k: string) => voci.find((x) => x.chiave === k)!;
    expect(v('STRIPE_API_KEY')).toMatchObject({ lunghezza_min: 16 });
    expect(v('STRIPE_WEBHOOK_SECRET')).toMatchObject({ lunghezza_min: 8 });
    expect(v('GC_API_TOKEN')).toMatchObject({ lunghezza_min: 8 });
    expect(v('TELEGRAM_CHAT_ID')).toMatchObject({ lunghezza_max: 40 });
    expect(v('STRIPE_BUSINESS_PER_ACCOUNT')).toMatchObject({ lunghezza_max: 2000 });
    expect(v('CLICKUP_LIST_ID_TICKET')).toMatchObject({ lunghezza_max: 64 });
    expect(v('KEYCLOAK_EVENTI_URL')).toMatchObject({ lunghezza_max: 200 });
    expect(v('EMAIL_MITTENTE')).toMatchObject({ lunghezza_max: 254 });
    for (const x of voci) {
      expect('lunghezza_min' in x, x.chiave as string).toBe(x.segreta === true);
      expect('lunghezza_max' in x, x.chiave as string).toBe(x.segreta !== true && (x.tipo === 'testo' || x.tipo === 'url'));
    }
    // il valore dichiarato è davvero quello applicato: un segreto più corto del minimo viene rifiutato, uno lungo quanto il minimo no
    const h = { ...OWNER, ...scrive };
    const corto = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: 'a'.repeat(15) } });
    expect(corto.statusCode).toBe(400);
    expect(corto.body).toContain('almeno 16');
    const giusto = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: `sk_${'a'.repeat(13)}` } });
    expect(giusto.statusCode).toBe(200);
    expect(giusto.json()).toMatchObject({ lunghezza_min: 16 });
    const lungo = await app.inject({ method: 'PUT', url: `${P}/TELEGRAM_CHAT_ID`, headers: h, payload: { valore: '1'.repeat(41) } });
    expect(lungo.statusCode).toBe(400);
    expect(lungo.body).toContain('al massimo 40');
    await app.close();
  });

  it('senza chiave di cifratura i segreti restano con il loro minimo', async () => {
    const { app } = await costruisci({ pool, cfg: cfgTest(ENV_DASH) }); // nessuna CIFRATURA_*
    const get = await app.inject({ method: 'GET', url: P, headers: OWNER });
    const voci = get.json().voci as Record<string, unknown>[];
    expect(voci.find((x) => x.chiave === 'STRIPE_API_KEY')).toMatchObject({ stato: 'cifratura non configurata', lunghezza_min: 16 });
    await app.close();
  });
});

describe('chi ha scritto: prefisso fisso e sub, mai il nome', () => {
  const casi: { sub: string; nome: string; email: string }[] = [
    { sub: 'sub-qualunque-9', nome: 'revocata:finto', email: 'revocata:finto@example.org' }, // nome che imita il vecchio marcatore
    { sub: 'sub-qualunque-9', nome: 'r:finto', email: 'r:finto@example.org' }, // nome che imita il prefisso nuovo
    { sub: 'r:abc', nome: 'Elia', email: 'elia@example.org' }, // sub che inizia come una revoca
    { sub: 'revocata:xx', nome: 'Elia', email: 'elia@example.org' },
  ];
  for (const c of casi) {
    it(`sub «${c.sub}», nome «${c.nome}»: il segreto resta attivo e la DELETE funziona`, async () => {
      const { app, cfg } = await portale();
      await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ($1, '{owner}')`, [c.sub]);
      const h = { ...cookie(['owner'], c), ...scrive };
      const put = await app.inject({ method: 'PUT', url: `${P}/GC_API_TOKEN`, headers: h, payload: { valore: SEG } });
      expect(put.statusCode).toBe(200);
      expect(put.json()).toMatchObject({ impostata: true, impostata_da: c.sub }); // si mostra il sub (nessun nome nel DB, #76); il nome del token non conta
      expect((await admin.query(`SELECT impostata_da FROM segreti WHERE chiave = 'GC_API_TOKEN'`)).rows[0]!.impostata_da).toBe(`u:${c.sub}`);
      const elenco = ((await app.inject({ method: 'GET', url: P, headers: OWNER })).json().voci as Record<string, unknown>[]).find((v) => v.chiave === 'GC_API_TOKEN')!;
      expect(elenco).toMatchObject({ impostata: true });
      expect(elenco).not.toHaveProperty('revocata_da');
      expect(await creaConfigStore(pool, cfg).leggiPerUso('GC_API_TOKEN')).toBe(SEG);

      const del = await app.inject({ method: 'DELETE', url: `${P}/GC_API_TOKEN`, headers: h });
      expect(del.statusCode).toBe(200);
      expect(del.json()).toMatchObject({ impostata: false, revocata_da: c.sub });
      expect((await admin.query(`SELECT impostata_da FROM segreti WHERE chiave = 'GC_API_TOKEN'`)).rows[0]!.impostata_da).toBe(`r:${c.sub}`);
      expect(await creaConfigStore(pool, cfg).leggiPerUso('GC_API_TOKEN')).toBeUndefined();
      // reimpostato: torna attivo
      expect((await app.inject({ method: 'PUT', url: `${P}/GC_API_TOKEN`, headers: h, payload: { valore: SEG2 } })).json()).toMatchObject({ impostata: true });
      await app.close();
    });
  }

  it('un utente non registrato in utenti_dashboard: si mostra il sub; lo stato resta corretto', async () => {
    const { app } = await portale({ vari: { statoVariabili: statoSoloEnv({ CLICKUP_TOKEN: 'x' }, ['CLICKUP_TOKEN']) } }); // copia sul server: si può revocare (#210)
    const h = { ...cookie(['owner'], { sub: 'sub-sconosciuto' }), ...scrive };
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_TOKEN`, headers: h, payload: { valore: SEG_CLICKUP } })).json()).toMatchObject({ impostata: true, impostata_da: 'sub-sconosciuto' });
    expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_TOKEN`, headers: h })).json()).toMatchObject({ impostata: false, revocata_da: 'sub-sconosciuto' });
    await app.close();
  });

  it('anche le voci non segrete salvano il sub con prefisso e mostrano il sub', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: { ...OWNER, ...scrive }, payload: { valore: '60' } });
    expect(r.json()).toMatchObject({ impostata_da: 'sub-owner-1' });
    expect((await admin.query(`SELECT aggiornato_da FROM impostazioni WHERE chiave = 'CLICKUP_LIST_ID_TICKET'`)).rows[0]!.aggiornato_da).toBe('u:sub-owner-1');
    await app.close();
  });
});

describe('ordine dei controlli e rollback', () => {
  it('senza chiave di cifratura e senza accesso recente: sui segreti vince il 503, sulle non segrete il 401', async () => {
    const { app } = await costruisci({ pool, cfg: cfgTest(ENV_DASH) });
    const h = { ...cookie(['owner'], { accesso: null }), ...scrive };
    expect((await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } })).statusCode).toBe(503);
    expect((await app.inject({ method: 'DELETE', url: `${P}/STRIPE_API_KEY`, headers: h })).statusCode).toBe(503);
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h, payload: { valore: '60' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h })).statusCode).toBe(401);
    await app.close();
  });

  it('se l\u2019audit della revoca fallisce, la revoca non resta: il segreto è ancora attivo e leggibile', async () => {
    const cfg = cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA });
    const store = creaConfigStore(pool, cfg);
    const buono: Attore = { chi: 'sub-1', ruolo: 'owner', rete: null };
    await store.imposta('GC_API_TOKEN', SEG, buono);
    const prima = (await admin.query<{ valore_cifrato: string; impostata_da: string }>(`SELECT valore_cifrato, impostata_da FROM segreti WHERE chiave = 'GC_API_TOKEN'`)).rows[0]!;
    await expect(store.revoca('GC_API_TOKEN', { chi: ' ', ruolo: 'owner', rete: null })).rejects.toThrow();
    const dopo = (await admin.query<{ valore_cifrato: string; impostata_da: string }>(`SELECT valore_cifrato, impostata_da FROM segreti WHERE chiave = 'GC_API_TOKEN'`)).rows[0]!;
    expect(dopo).toEqual(prima);
    expect(await creaConfigStore(pool, cfg).leggiPerUso('GC_API_TOKEN')).toBe(SEG);
    expect((await store.metaDi('GC_API_TOKEN'))?.revocata).toBe(false);
    expect((await admin.query(`SELECT 1 FROM audit_log WHERE azione = 'segreto.revocato'`)).rowCount).toBe(0);
  });
});

describe('audit', () => {
  it('ogni scrittura e revoca scrive audit_log con chi, ruolo, azione, oggetto e rete /24, senza valore né cifrato', async () => {
    const { app } = await portale();
    const h = { ...OWNER, ...scrive };
    await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } });
    await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h, payload: { valore: '60' } });
    await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h });
    await app.inject({ method: 'DELETE', url: `${P}/STRIPE_API_KEY`, headers: h });
    const righe = (await admin.query<{ chi: string; ruolo: string; azione: string; oggetto: string; business: string | null; dettagli: Record<string, unknown>; rete: string }>(
      'SELECT chi, ruolo, azione, oggetto, business, dettagli, rete::text AS rete FROM audit_log ORDER BY id',
    )).rows;
    expect(righe.map((r) => [r.azione, r.oggetto])).toEqual([
      ['segreto.impostato', 'STRIPE_API_KEY'],
      ['impostazione.modificata', 'CLICKUP_LIST_ID_TICKET'],
      ['impostazione.rimossa', 'CLICKUP_LIST_ID_TICKET'],
      ['segreto.revocato', 'STRIPE_API_KEY'],
    ]);
    for (const r of righe) {
      expect(r.chi).toBe('sub-owner-1');
      expect(r.ruolo).toBe('owner');
      expect(r.rete).toBe('127.0.0.0/24'); // light-my-request usa 127.0.0.1: ridotto a /24, mai l'IP intero
    }
    expect(righe[0]!.dettagli).toEqual({ tipo: 'segreto', kid: 1 });
    const tutto = JSON.stringify(righe);
    expect(tutto).not.toContain(SEG);
    expect(tutto).not.toContain('c1.');
    expect(tutto).not.toContain('127.0.0.1');
    await app.close();
  });

  it('modifica e audit sono una sola transazione: se l’audit viene rifiutato, la modifica non resta', async () => {
    const store = creaConfigStore(pool, cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA }));
    const attore: Attore = { chi: ' ', ruolo: 'owner', rete: null }; // audit senza "chi": scriviAudit lo rifiuta
    await expect(store.imposta('STRIPE_API_KEY', SEG, attore)).rejects.toThrow();
    await expect(store.set('CLICKUP_LIST_ID_TICKET', '50', attore)).rejects.toThrow();
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM impostazioni')).rowCount).toBe(0);
  });
});

describe('le due voci dell’attività sono un menu', () => {
  const RETI = '901510121735';
  const VECCHIA = '900000000009';
  it('GET: opzioni con le attività attive (con ClickUp assente il nome è l’id); PUT solo un’attività attiva; la (i) della mappa le elenca', async () => {
    const { app } = await portale();
    await admin.query(`INSERT INTO business (id, stato) VALUES ($1, 'attivo'), ($2, 'archiviato') ON CONFLICT (id) DO UPDATE SET stato = EXCLUDED.stato`, [RETI, VECCHIA]);
    const voci = (await app.inject({ method: 'GET', url: P, headers: OWNER })).json().voci as Record<string, any>[];
    const v = (k: string) => voci.find((x) => x.chiave === k)!;
    for (const k of ['STRIPE_BUSINESS_PREDEFINITO', 'GC_BUSINESS_PREDEFINITO']) {
      expect(v(k).tipo).toBe('attivita');
      expect(v(k).opzioni).toContainEqual({ valore: RETI, nome: RETI });
      expect(v(k).opzioni.map((o: { valore: string }) => o.valore)).not.toContain(VECCHIA);
      expect(v(k).guida.dove).toBe('Si sceglie qui.');
    }
    expect(v('STRIPE_BUSINESS_PER_ACCOUNT').guida.note.join(' ')).toContain(`${RETI} = ${RETI}`);
    const put = (k: string, valore: string) => app.inject({ method: 'PUT', url: `${P}/${k}`, headers: { ...OWNER, ...scrive }, payload: { valore } });
    for (const k of ['STRIPE_BUSINESS_PREDEFINITO', 'GC_BUSINESS_PREDEFINITO']) {
      for (const no of [VECCHIA, '123456789012', 'reti.example.org']) {
        const r = await put(k, no);
        expect([r.statusCode, r.json().errore], no).toEqual([400, expect.stringContaining('non è un’attività attiva')]);
      }
      expect((await put(k, RETI)).json()).toMatchObject({ valore: RETI, opzioni: expect.arrayContaining([{ valore: RETI, nome: RETI }]) });
    }
    await app.close();
  });
});

describe('impostazioni non segrete', () => {
  it('PUT salva in chiaro, GET mostra il valore con chi e quando; i tipi sono controllati', async () => {
    const { app } = await portale();
    const h = { ...OWNER, ...scrive };
    const put = (k: string, valore: unknown) => app.inject({ method: 'PUT', url: `${P}/${k}`, headers: h, payload: { valore } });
    expect((await put('CLICKUP_LIST_ID_TICKET', '60')).json()).toMatchObject({ chiave: 'CLICKUP_LIST_ID_TICKET', segreta: false, impostata: true, valore: '60', impostata_da: 'sub-owner-1' });
    expect((await put('STRIPE_LIVEMODE', false)).json().valore).toBe(false);
    expect((await put('GC_TRIGGER_ACTION', 'paid_out')).json().valore).toBe('paid_out');
    expect((await put('KEYCLOAK_EVENTI_URL', 'http://keycloak:8080')).json().valore).toBe('http://keycloak:8080');
    expect((await put('STRIPE_BUSINESS_PER_ACCOUNT', 'acct_1ABC=1201170000006998, acct_2DEF=900000000001')).json().valore).toContain('acct_2DEF');

    const rifiutati: [string, unknown][] = [
      ['CLICKUP_LIST_ID_TICKET', 60], ['STRIPE_LIVEMODE', 'true'], ['GC_TRIGGER_ACTION', 'altro'],
      ['KEYCLOAK_EVENTI_URL', 'http://example.com'], ['KEYCLOAK_EVENTI_URL', 'http://u:p@keycloak:8080'], ['KEYCLOAK_EVENTI_URL', 'non un url'], ['STRIPE_BUSINESS_PER_ACCOUNT', 'acct_1ABC'],
      ['TELEGRAM_CHAT_ID', 'non-valido!'], ['CLICKUP_LIST_ID_FATTURA', ''], ['CLICKUP_LIST_ID_FATTURA', 'con spazi'], ['STRIPE_BUSINESS_PREDEFINITO', 'Maiuscole'],
      ['TICKET_BACKEND_URL_HEYCIAR', 'https://b.example.org/api'], ['CRM_CREA_CLIENTI', true],
    ];
    for (const [k, v] of rifiutati) expect((await put(k, v)).statusCode, `${k}=${JSON.stringify(v)}`).toBe(400);

    const voci = (await app.inject({ method: 'GET', url: P, headers: OWNER })).json().voci as Record<string, unknown>[];
    expect(voci.find((v) => v.chiave === 'CLICKUP_LIST_ID_TICKET')).toMatchObject({ valore: '60', tipo: 'testo' });
    expect(voci.find((v) => v.chiave === 'GC_TRIGGER_ACTION')).toMatchObject({ tipo: 'enum', valori: ['confirmed', 'paid_out'] });
    expect(voci.find((v) => v.chiave === 'CLICKUP_LIST_ID_PACCHETTI')).toMatchObject({ impostata: false });
    await app.close();
  });

  // Nel catalogo di oggi non ci sono più voci intere o url (#215): i due tipi restano validi e si provano su voci costruite qui.
  it('validaValore: tipi intero e url', () => {
    const intera: VoceCatalogo = { chiave: 'PROVA_INTERO', gruppo: 'x', descrizione: 'x', segreto: false, tipo: 'intero', min: 1, max: 100 };
    const url: VoceCatalogo = { chiave: 'PROVA_URL', gruppo: 'x', descrizione: 'x', segreto: false, tipo: 'url' };
    expect(validaValore(intera, 8)).toBe(8);
    for (const no of [0, 101, 1.5, '60']) expect(() => validaValore(intera, no), String(no)).toThrow(ErroreConfig);
    expect(validaValore(url, 'https://api.example.org/api/v2/')).toBe('https://api.example.org/api/v2');
    for (const no of ['http://example.com', 'https://u:p@example.com', 'non un url']) expect(() => validaValore(url, no), no).toThrow(ErroreConfig);
  });

  it('DELETE rimuove (JSON null: impostazioni non ha DELETE) e torna "non impostata"; senza valore 404', async () => {
    const { app, cfg } = await portale();
    const h = { ...OWNER, ...scrive };
    expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h })).statusCode).toBe(404);
    await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h, payload: { valore: '60' } });
    const store = creaConfigStore(pool, cfg);
    expect(await store.get('CLICKUP_LIST_ID_TICKET')).toBe('60');
    const del = await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toMatchObject({ impostata: false });
    expect((await admin.query(`SELECT valore FROM impostazioni WHERE chiave = 'CLICKUP_LIST_ID_TICKET'`)).rows[0]!.valore).toBeNull();
    expect(await creaConfigStore(pool, cfg).get('CLICKUP_LIST_ID_TICKET')).toBeUndefined();
    expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h })).statusCode).toBe(404);
    await app.close();
  });

  it('la cache dello store si svuota a ogni scrittura (e dura qualche secondo altrimenti)', async () => {
    const cfg = cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA });
    const store = new ConfigStore({ pool, catalogo: catalogoVariabili(), cifratura: creaCifratura(cfg.cifratura!), ttlMs: 60_000 });
    const attore: Attore = { chi: 'u', ruolo: 'owner', rete: null };
    expect(await store.get('CLICKUP_LIST_ID_TICKET')).toBeUndefined();
    await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('CLICKUP_LIST_ID_TICKET', '"10"')`);
    expect(await store.get('CLICKUP_LIST_ID_TICKET')).toBeUndefined(); // ancora in cache
    store.invalida();
    expect(await store.get('CLICKUP_LIST_ID_TICKET')).toBe('10');
    await store.set('CLICKUP_LIST_ID_TICKET', '20', attore);
    expect(await store.get('CLICKUP_LIST_ID_TICKET')).toBe('20'); // la scrittura ha svuotato la cache
    // un segreto non è leggibile con get() e una non-segreta non si imposta come segreto
    await expect(store.get('STRIPE_API_KEY')).rejects.toBeInstanceOf(ErroreConfig);
    await expect(store.imposta('CLICKUP_LIST_ID_TICKET', 'xxxxxxxxxxxx', attore)).rejects.toMatchObject({ codice: 400 });
  });
});

describe('cifratura non configurata (fail closed solo sui segreti)', () => {
  it('segreti: PUT e DELETE 503, nel GET compaiono come "cifratura non configurata"; il servizio parte; i non owner restano 403', async () => {
    const cfg = cfgTest(ENV_DASH); // nessuna CIFRATURA_*
    expect(cfg.cifratura).toBeUndefined();
    const { app } = await costruisci({ pool, cfg });
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: OWNER })).statusCode).toBe(200);
    const h = { ...OWNER, ...scrive };
    for (const r of [
      await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } }),
      await app.inject({ method: 'DELETE', url: `${P}/STRIPE_API_KEY`, headers: h }),
    ]) {
      expect(r.statusCode).toBe(503);
      expect(r.json()).toEqual({ errore: 'cifratura non configurata' });
    }
    const get = await app.inject({ method: 'GET', url: P, headers: OWNER });
    expect(get.statusCode).toBe(200);
    const corpo = get.json() as { cifratura: boolean; voci: Record<string, unknown>[] };
    expect(corpo.cifratura).toBe(false);
    const segrete = corpo.voci.filter((v) => v.segreta);
    expect(segrete.length).toBeGreaterThan(3);
    for (const v of segrete) {
      expect(v.stato).toBe('cifratura non configurata');
      expect(v).not.toHaveProperty('impostata');
    }
    expect(corpo.voci.find((v) => v.chiave === 'CLICKUP_LIST_ID_TICKET')).toMatchObject({ impostata: false });
    expect((await app.inject({ method: 'GET', url: P, headers: cookie(['assistenza']) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: { ...cookie(['amministrazione']), ...scrive }, payload: { valore: '60' } })).statusCode).toBe(403);
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM audit_log')).rowCount).toBe(0);
    await app.close();
  });

  it('le voci non segrete funzionano senza chiave: scrittura, lettura, rimozione, audit, accesso recente', async () => {
    const { app } = await costruisci({ pool, cfg: cfgTest(ENV_DASH) });
    const h = { ...OWNER, ...scrive };
    const put = await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h, payload: { valore: '60' } });
    expect(put.statusCode).toBe(200);
    expect(put.json()).toMatchObject({ valore: '60', impostata: true });
    const voce = ((await app.inject({ method: 'GET', url: P, headers: OWNER })).json().voci as Record<string, unknown>[]).find((v) => v.chiave === 'CLICKUP_LIST_ID_TICKET');
    expect(voce).toMatchObject({ valore: '60', impostata: true });
    // anche qui serve l'accesso recente
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: { ...cookie(['owner'], { accesso: null }), ...scrive }, payload: { valore: '70' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h })).statusCode).toBe(200);
    expect((await admin.query('SELECT azione FROM audit_log ORDER BY id')).rows.map((r) => r.azione)).toEqual(['impostazione.modificata', 'impostazione.rimossa']);
    await app.close();
  });
});

describe('stato di ogni variabile (#206): in attesa e valore in uso', () => {
  /** Il portale come dopo un avvio: fotografia letta con caricaConfigAttiva sul DB di prova. */
  async function avvio(env: Record<string, string> = {}) {
    const tutto = { ...ENV_TEST, ...ENV_DASH, ...ENV_CIFRATURA, ...env };
    const r = await caricaConfigAttiva({ env: tutto, pool, log: logMuto, creaNotifica: () => notificheFinte() });
    await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
    const t = await costruisci({ pool, cfg: r.cfg, variabili: { configStore: r.store, statoVariabili: r.stato } });
    const leggi = async () => {
      const g = await t.app.inject({ method: 'GET', url: P, headers: OWNER });
      const voci = g.json().voci as Record<string, unknown>[];
      return { corpo: g.body, v: (k: string) => voci.find((x) => x.chiave === k)! };
    };
    return { ...t, leggi };
  }
  const h = { ...OWNER, ...scrive };
  const metti = (app: Awaited<ReturnType<typeof avvio>>['app'], k: string, valore: unknown) => app.inject({ method: 'PUT', url: `${P}/${k}`, headers: h, payload: { valore } });

  it('salvata, sostituita, rimossa o revocata dopo l’avvio: in_attesa; dopo il riavvio non più', async () => {
    const primo = await avvio();
    expect((await metti(primo.app, 'CLICKUP_LIST_ID_TICKET', '50')).json()).toMatchObject({ in_attesa: true, origine: 'nessuna' });
    expect((await metti(primo.app, 'GC_API_TOKEN', SEG)).json()).toMatchObject({ in_attesa: true });
    await primo.app.close();

    const secondo = await avvio();
    let g = await secondo.leggi();
    for (const k of ['CLICKUP_LIST_ID_TICKET', 'GC_API_TOKEN']) {
      expect(g.v(k)).toMatchObject({ origine: 'db', impostata: true });
      expect(g.v(k)).not.toHaveProperty('in_attesa');
    }
    expect(g.v('CLICKUP_LIST_ID_TICKET')).toMatchObject({ valore_in_uso: '50' });
    // sostituzione di un valore già dal portale
    await new Promise((ok) => setTimeout(ok, 5));
    expect((await metti(secondo.app, 'CLICKUP_LIST_ID_TICKET', '60')).json()).toMatchObject({ in_attesa: true, valore: '60', valore_in_uso: '50' });
    expect((await metti(secondo.app, 'GC_API_TOKEN', SEG2)).json()).toMatchObject({ in_attesa: true });
    await secondo.app.close();

    const terzo = await avvio();
    const rim = await terzo.app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h });
    const rev = await terzo.app.inject({ method: 'DELETE', url: `${P}/GC_API_TOKEN`, headers: h });
    expect(rim.json()).toMatchObject({ in_attesa: true, impostata: false, valore_in_uso: '60' });
    expect(rev.json()).toMatchObject({ in_attesa: true, impostata: false });
    await terzo.app.close();

    const quarto = await avvio();
    g = await quarto.leggi();
    expect(g.v('CLICKUP_LIST_ID_TICKET')).not.toHaveProperty('in_attesa');
    expect(g.v('GC_API_TOKEN')).not.toHaveProperty('in_attesa');
    await quarto.app.close();
  });

  it('valore in uso: solo voci non segrete, dal server o predefinito degli interruttori; nessuna risposta contiene un segreto, neppure in parte', async () => {
    const segreti = { STRIPE_API_KEY: 'sk_prova_Qz7Wq9Xk2Lm4Np6Rt8Vb1', GC_API_TOKEN: 'gc_prova_Jh5Gf3Ds1Aq9Zx7Cv5Bn3' };
    const t = await avvio({ ...segreti, CLICKUP_LIST_ID_TICKET: '33', STRIPE_LIVEMODE: 'false', B2_EXPORT_KEY_ID: 'idChiaveDiProva123', KEYCLOAK_EVENTI_URL: 'http://utente:parola@keycloak:8080' });
    const put = await metti(t.app, 'TELEGRAM_BOT_TOKEN', SEG);
    const sost = await metti(t.app, 'STRIPE_API_KEY', SEG2);
    const del = await t.app.inject({ method: 'DELETE', url: `${P}/TELEGRAM_BOT_TOKEN`, headers: h });
    const g = await t.leggi();
    expect(g.v('CLICKUP_LIST_ID_TICKET')).toMatchObject({ valore_in_uso: '33', impostata: false });
    expect(g.v('STRIPE_LIVEMODE')).toMatchObject({ valore_in_uso: false });
    expect(g.v('STRIPE_LIVEMODE')).not.toHaveProperty('predefinita');
    expect(g.v('PROFORME_FLUSSO_ATTIVO')).toMatchObject({ valore_in_uso: false, predefinita: true });
    expect(g.v('B2_EXPORT_KEY_ID')).not.toHaveProperty('valore_in_uso');
    expect(g.v('KEYCLOAK_EVENTI_URL')).not.toHaveProperty('valore_in_uso');
    for (const testo of [g.corpo, put.body, sost.body, del.body]) {
      for (const s of [...Object.values(segreti), SEG, SEG2]) for (let i = 0; i + 8 <= s.length; i += 4) expect(testo).not.toContain(s.slice(i, i + 8));
      expect(testo).not.toContain('parola@');
    }
    await t.app.close();
  });

  it('i predefiniti degli interruttori coincidono con quello che fa la configurazione senza variabile', () => {
    const c = caricaConfig({ ...ENV_TEST, STRIPE_API_KEY: 'sk_prova_1234567890', STRIPE_WEBHOOK_SECRET: 'whsec_prova_123' });
    expect(PREDEFINITI_INTERRUTTORI).toEqual({ STRIPE_LIVEMODE: c.stripe!.livemode, PROFORME_FLUSSO_ATTIVO: c.proforme.attivo, FATTURE_SCANNER_ATTIVO: c.fatture.scannerAttivo });
    expect(catalogoVariabili().filter((v) => v.tipo === 'booleano').map((v) => v.chiave).sort()).toEqual(Object.keys(PREDEFINITI_INTERRUTTORI).sort());
  });
});

// Chiavi solo nel portale (#210): formato al salvataggio, avvio senza la copia sul server, ripiego (#99) e controllo nel pod prima di toglierla.
// Postgres reale (Docker di prova); nessuna rete. I prefissi delle chiavi di prova si compongono a pezzi: non sono chiavi e non devono somigliarlo.
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { caricaConfig } from '../src/config.js';
import { creaConfigStore, type Attore } from '../src/config-store.js';
import { firma } from '../src/dashboard-auth.js';
import { IMP_PROFORME } from '../src/ui/imp-proforme.js';
import { PROFORME } from '../src/ui/proforme.js';
import { EVENTI_STRIPE, IN_VISTA, conNomi, erroreFormato, nomeVoce, presentazione } from '../src/variabili-guida.js';
import { caricaConfigAttiva, motivoSenzaChiaveClickUp, statoSoloEnv, variabiliTornateLeggibili } from '../src/variabili-attive.js';
import { CHIAVI_SERVER, verificaChiavi } from '../src/verifica-chiavi.js';
import { ClickUpFinto, admin, costruisci, notificheFinte, poolApp, svuota, cfgTest, logMuto } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const prefisso = (...p: string[]) => `${p.join('_')}_`;
const CODA = 'valore-di-prova-0123456789';
const CLICKUP = prefisso('pk') + CODA;
const STRIPE_ORG = prefisso('sk', 'org') + CODA;
const STRIPE_ALTRA = prefisso('rk') + CODA;
const STRIPE_PUBBLICA = prefisso('pk', 'live') + CODA;
const WEBHOOK = prefisso('whsec') + CODA;
const BREVO = `${['xkey', 'sib'].join('')}-${CODA}`;
const BREVO_SMTP = `${['xsmtp', 'sib'].join('')}-${CODA}`;
const TELEGRAM = `${'1'.repeat(9)}:${'prova'.repeat(5)}`;

const ENV_CIFRATURA = { CIFRATURA_CHIAVI: `1:${randomBytes(32).toString('base64')}`, CIFRATURA_KID_ATTIVO: '1' };
const env = { ...ENV_TEST, ...ENV_CIFRATURA };
const ATTORE: Attore = { chi: 'sub-owner-1', ruolo: 'owner', rete: '203.0.113.5' };
const store = () => creaConfigStore(pool, caricaConfig(env));
const senza = (...chiavi: string[]): Record<string, string | undefined> => Object.fromEntries(Object.entries(env).filter(([k]) => !chiavi.includes(k)));
const carica = async (e: Record<string, string | undefined>, p = pool) => {
  const notif = notificheFinte();
  const r = await caricaConfigAttiva({ env: e, pool: p, log: logMuto, creaNotifica: () => notif });
  return { ...r, notif };
};
const poolRotto = { query: () => Promise.reject(new Error('giù')) } as unknown as typeof pool;

describe('voci in vista e formato delle chiavi', () => {
  it('nomi unici, nell’ordine dei servizi; le altre voci non hanno presentazione', () => {
    expect(IN_VISTA.map((v) => v.nome)).toEqual([
      'Chiave API ClickUp', 'Chiave API Stripe', 'Chiave webhook Stripe', 'Chiave API GoCardless', 'Chiave webhook GoCardless', 'Chiave API Brevo', 'Mittente email',
      'Copia all’amministrazione', 'Token del bot Telegram', 'Chat Telegram', 'Proforme dal portale', 'Numero alle fatture da ClickUp',
    ]);
    expect(new Set(IN_VISTA.map((v) => v.chiave)).size).toBe(IN_VISTA.length);
    // una voce di «Avanzate» ha nome e istruzioni ma non sezione né posizione; una chiave fuori dal catalogo niente
    expect(presentazione('CLICKUP_RPM', undefined)).toEqual({});
    expect(presentazione('STRIPE_LIVEMODE', undefined)).toMatchObject({ nome: 'Pagamenti Stripe veri' });
    for (const k of ['in_vista', 'sezione', 'posizione']) expect(presentazione('STRIPE_LIVEMODE', undefined)).not.toHaveProperty(k);
    expect(presentazione('CLICKUP_TOKEN', undefined)).toMatchObject({ nome: 'Chiave API ClickUp', in_vista: true, sezione: 'ClickUp', posizione: 0 });
  });

  it('nei testi del portale le voci si chiamano col nome; una chiave fuori dal catalogo resta com’è', () => {
    expect(nomeVoce('BREVO_API_KEY')).toBe('Chiave API Brevo');
    expect(nomeVoce('CLICKUP_RPM')).toBe('CLICKUP_RPM');
    expect(conNomi('«@PROFORME_FLUSSO_ATTIVO@», @locale')).toBe('«Proforme dal portale», @locale');
    for (const testo of [PROFORME, IMP_PROFORME]) expect(testo).not.toMatch(/@[A-Z][A-Z0-9_]*@|BREVO_API_KEY|EMAIL_MITTENTE|PROFORME_FLUSSO_ATTIVO|PROFORME_LISTE/);
  });

  it('gli indirizzi dei webhook vengono dalla configurazione e gli eventi sono quelli che il servizio gestisce', () => {
    const guida = (k: string, url?: string) => presentazione(k, url).guida as { indirizzo?: string; eventi?: string[]; pagina: string };
    expect(guida('STRIPE_WEBHOOK_SECRET', 'https://gestione.example.org/').indirizzo).toBe('https://gestione.example.org/webhooks/stripe');
    expect(guida('GC_WEBHOOK_SECRET', 'https://gestione.example.org').indirizzo).toBe('https://gestione.example.org/webhooks/gocardless');
    expect(guida('STRIPE_WEBHOOK_SECRET').indirizzo).toBe('indirizzo pubblico del servizio + /webhooks/stripe');
    expect(guida('STRIPE_WEBHOOK_SECRET').eventi).toEqual(EVENTI_STRIPE);
    // senza pagina ufficiale: gli interruttori e i due indirizzi email
    for (const v of IN_VISTA.filter((x) => x.sezione !== 'Interruttori' && !x.chiave.startsWith('EMAIL_'))) expect(guida(v.chiave).pagina, v.chiave).toMatch(/^https:\/\//);
  });

  it('riconosce la chiave incollata al posto sbagliato e non ripete mai il valore', () => {
    const rifiutati: [string, string, string][] = [
      ['CLICKUP_TOKEN', STRIPE_ORG, 'Chiave API Stripe'],
      ['CLICKUP_TOKEN', STRIPE_PUBBLICA, 'pubblica'],
      ['STRIPE_API_KEY', STRIPE_PUBBLICA, 'pk_'],
      ['STRIPE_API_KEY', WEBHOOK, 'Chiave webhook Stripe'],
      ['STRIPE_WEBHOOK_SECRET', STRIPE_ORG, 'Chiave API Stripe'],
      ['BREVO_API_KEY', BREVO_SMTP, 'SMTP'],
      ['TELEGRAM_BOT_TOKEN', BREVO, 'Chiave API Brevo'],
      ['TELEGRAM_BOT_TOKEN', 'non-un-token-di-prova', 'due punti'],
    ];
    for (const [k, v, atteso] of rifiutati) {
      const m = erroreFormato(k, v);
      expect(m, `${k} <- ${atteso}`).toContain(atteso);
      expect(m).not.toContain(CODA);
    }
    for (const [k, v] of [['CLICKUP_TOKEN', CLICKUP], ['STRIPE_API_KEY', STRIPE_ORG], ['STRIPE_API_KEY', STRIPE_ALTRA], ['STRIPE_WEBHOOK_SECRET', WEBHOOK], ['BREVO_API_KEY', `  ${BREVO}\n`], ['TELEGRAM_BOT_TOKEN', TELEGRAM], ['GC_API_TOKEN', 'qualunque-forma']] as const)
      expect(erroreFormato(k, v), k).toBeUndefined();
  });
});

describe('PUT dal portale: il formato si controlla solo al salvataggio', () => {
  const URL_BASE = 'https://gestione.example.org';
  const SESSIONE = 's'.repeat(40);
  const ENV_DASH = { KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business', KEYCLOAK_CLIENT_ID: 'gestione', KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova', DASHBOARD_SESSION_SECRET: SESSIONE, DASHBOARD_URL_BASE: URL_BASE };
  const adesso = () => Math.floor(Date.now() / 1000);
  const intestazioni = () => ({
    cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Prova', email: 'prova@example.org', ruoli: ['owner'], business: null, exp: adesso() + 3600, auth_time: adesso() - 30 }, SESSIONE)}`,
    'x-richiesta': 'portale',
    origin: URL_BASE,
  });
  const P = '/dashboard/api/impostazioni/variabili';
  const apri = async () => {
    const cfg = cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA });
    await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
    const s = creaConfigStore(pool, cfg);
    return { ...(await costruisci({ pool, cfg, variabili: { configStore: s, statoVariabili: { ...statoSoloEnv({}, []), inUso: new Map() } } })), s };
  };

  it('400 con il messaggio e senza il valore, niente nel DB né nel registro; la chiave giusta si salva', async () => {
    const { app } = await apri();
    const no = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: intestazioni(), payload: { valore: WEBHOOK } });
    expect(no.statusCode).toBe(400);
    expect(no.body).toContain('Chiave webhook Stripe');
    expect(no.body).not.toContain(CODA);
    expect((await admin.query('SELECT 1 FROM segreti')).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM audit_log')).rowCount).toBe(0);
    const si = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: intestazioni(), payload: { valore: STRIPE_ORG } });
    expect(si.statusCode).toBe(200);
    expect(si.json()).toMatchObject({ nome: 'Chiave API Stripe', impostata: true });
    expect(si.body).not.toContain(CODA);
    await app.close();
  });

  it('GET: nome, sezione e istruzioni delle voci in vista; una voce con default nel codice risulta predefinita; una chiave già salvata con un’altra forma resta valida', async () => {
    const { app, s } = await apri();
    await s.imposta('STRIPE_API_KEY', 'chiave-salvata-prima-del-controllo', ATTORE);
    const r = await app.inject({ method: 'GET', url: P, headers: intestazioni() });
    const voci = r.json().voci as Record<string, unknown>[];
    const v = (k: string) => voci.find((x) => x.chiave === k)!;
    expect((v('STRIPE_WEBHOOK_SECRET').guida as { indirizzo: string }).indirizzo).toBe(`${URL_BASE}/webhooks/stripe`);
    expect(v('STRIPE_LIVEMODE')).not.toHaveProperty('in_vista');
    expect(v('CLICKUP_LIST_ID_TICKET')).toMatchObject({ predefinita: true });
    expect(v('EMAIL_MITTENTE')).not.toHaveProperty('predefinita');
    expect((await s.valoriAttivi()).valori.STRIPE_API_KEY).toBe('chiave-salvata-prima-del-controllo');
    expect(r.body).not.toContain('chiave-salvata-prima-del-controllo');
    await app.close();
  });
});

describe('avvio con la chiave ClickUp sul server, nel portale, in entrambi o in nessuno', () => {
  it('solo nel portale: ClickUp parte con quella', async () => {
    await store().imposta('CLICKUP_TOKEN', CLICKUP, ATTORE);
    const r = await carica(senza('CLICKUP_TOKEN'));
    expect(r.cfg.clickup?.token).toBe(CLICKUP);
    expect(r.cfg.clickupSenzaToken).toBeUndefined();
    expect(r.stato.ripiego).toBe(false);
    expect(motivoSenzaChiaveClickUp(r.cfg, r.stato)).toBeUndefined();
    expect(r.notif.lista).toEqual([]);
  });

  it('solo sul server: come prima; in entrambi vale quella del portale', async () => {
    expect((await carica(env)).cfg.clickup?.token).toBe(ENV_TEST.CLICKUP_TOKEN);
    await store().imposta('CLICKUP_TOKEN', CLICKUP, ATTORE);
    const r = await carica(env);
    expect(r.cfg.clickup?.token).toBe(CLICKUP);
    expect(r.cfgEnv.clickup?.token).toBe(ENV_TEST.CLICKUP_TOKEN);
  });

  it('in nessuno dei due: parte senza ClickUp e dice che manca la chiave', async () => {
    const r = await carica(senza('CLICKUP_TOKEN'));
    expect(r.cfg.clickup).toBeUndefined();
    expect(r.cfg.clickupSenzaToken).toBe(true);
    expect(motivoSenzaChiaveClickUp(r.cfg, r.stato)).toMatch(/manca la Chiave API ClickUp .*numerazione bloccata/);
  });

  it('database illeggibile: parte lo stesso, lo dice, e quando si rilegge chiede il riavvio', async () => {
    await store().imposta('CLICKUP_TOKEN', CLICKUP, ATTORE);
    const r = await carica(senza('CLICKUP_TOKEN'), poolRotto);
    expect(r.stato.letturaDb).toBe(false);
    expect(r.cfg.clickup).toBeUndefined();
    expect(motivoSenzaChiaveClickUp(r.cfg, r.stato)).toContain('non si leggono (database)');
    expect(await variabiliTornateLeggibili(r.stato, creaConfigStore(poolRotto, caricaConfig(env)))).toBe(false);
    expect(await variabiliTornateLeggibili(r.stato, store())).toBe(true);
    expect(await variabiliTornateLeggibili({ letturaDb: true }, store())).toBe(false);
  });

  it('ripiego: un gruppo che non regge non fa perdere le chiavi che stanno solo nel portale', async () => {
    const s = store();
    await s.imposta('CLICKUP_TOKEN', CLICKUP, ATTORE); // senza liste nell'ambiente è "a metà": resta fuori
    await s.imposta('STRIPE_API_KEY', STRIPE_ORG, ATTORE);
    await s.imposta('GC_API_TOKEN', 'gc-token-del-portale', ATTORE); // c'è anche sul server: nel ripiego vale quello
    const e = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('CLICKUP_') && k !== 'STRIPE_API_KEY'));
    const r = await carica(e);
    expect(r.stato.ripiego).toBe(true);
    expect(r.cfg.clickup).toBeUndefined();
    expect(r.cfg.stripe?.apiKey).toBe(STRIPE_ORG);
    expect(r.cfg.gocardless?.apiToken).toBe(ENV_TEST.GC_API_TOKEN);
    expect([...r.stato.daDb]).toEqual(['STRIPE_API_KEY']);
    expect(JSON.stringify(r.notif.lista)).not.toContain(CODA);
  });
});

describe('controllo nel pod prima di togliere le copie dal server', () => {
  const risponde = (stato: number) => ((_u: string | URL) => Promise.resolve(new Response('{}', { status: stato }))) as unknown as typeof fetch;

  it('solo nomi ed esiti: ok, salvata senza prova, assente; la prova usa il valore del portale', async () => {
    const s = store();
    await s.imposta('CLICKUP_TOKEN', CLICKUP, ATTORE);
    await s.imposta('STRIPE_API_KEY', STRIPE_ALTRA, ATTORE);
    await s.imposta('STRIPE_WEBHOOK_SECRET', WEBHOOK, ATTORE);
    let usato = '';
    const r = await verificaChiavi({
      env,
      pool,
      fetchFn: risponde(200),
      clickup: (c) => {
        usato = c.token;
        return new ClickUpFinto();
      },
    });
    expect(Object.keys(r)).toEqual(Object.keys(CHIAVI_SERVER));
    expect(r).toMatchObject({ CLICKUP_TOKEN: 'ok', STRIPE_API_KEY: 'ok', STRIPE_WEBHOOK_SECRET: 'salvata', GC_API_TOKEN: 'assente', GC_WEBHOOK_SECRET: 'assente', BREVO_API_KEY: 'assente', TELEGRAM_BOT_TOKEN: 'assente' });
    expect(usato).toBe(CLICKUP);
    expect(JSON.stringify(r)).not.toContain(CODA);
  });

  it('chiave rifiutata dal servizio esterno, non decifrabile o configurazione che non si carica: non è ok', async () => {
    const s = store();
    await s.imposta('GC_API_TOKEN', 'gc-token-del-portale', ATTORE);
    const rifiutata = await verificaChiavi({ env, pool, fetchFn: risponde(401), clickup: () => new ClickUpFinto() });
    expect(rifiutata.GC_API_TOKEN).toBe('prova_fallita');
    const altraChiave = { ...env, CIFRATURA_CHIAVI: `2:${randomBytes(32).toString('base64')}`, CIFRATURA_KID_ATTIVO: '2' };
    expect((await verificaChiavi({ env: altraChiave, pool, fetchFn: risponde(200), clickup: () => new ClickUpFinto() })).GC_API_TOKEN).toBe('non_decifrabile');
    await s.imposta('CLICKUP_TOKEN', CLICKUP, ATTORE);
    const senzaListe = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('CLICKUP_')));
    expect((await verificaChiavi({ env: senzaListe, pool, fetchFn: risponde(200) })).CLICKUP_TOKEN).toBe('configurazione');
  });

  it('la verifica del rilascio trova la chiave ClickUp solo se è salvata e non revocata', async () => {
    const script = readFileSync(new URL('../scripts/rilascio/rilascia.sh', import.meta.url), 'utf8');
    const sql = /metti_file verifica_token\.sql <<'SQL'\n([\s\S]*?)\nSQL\n/.exec(script)![1]!;
    const query = sql.slice(sql.indexOf('SELECT'));
    const esito = async () => Object.values((await admin.query(query)).rows[0] as Record<string, string>)[0]!.slice(0, 3);
    expect(await esito()).toBe('KO ');
    await store().imposta('CLICKUP_TOKEN', CLICKUP, ATTORE);
    expect(await esito()).toBe('OK ');
    await store().revoca('CLICKUP_TOKEN', ATTORE);
    expect(await esito()).toBe('KO ');
  });

  it('database illeggibile: lancia (il comando risponde ERRORE e non si toglie nulla)', async () => {
    await expect(verificaChiavi({ env, pool: poolRotto })).rejects.toThrow();
  });
});

// Rotazione della chiave principale dal portale (#157.5, #161): kid attivo scelto dal portale, ri-cifratura a lotti, ripresa, kid mancante, permessi, audit.
// Postgres reale (Docker di prova). Valori e chiavi di PROVA, casuali a ogni esecuzione: nessun segreto vero.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { creaCifratura, creaCifraturaRotabile, type CifraturaRotabile } from '../src/cifratura.js';
import { caricaConfig } from '../src/config.js';
import { creaConfigStore, type Attore } from '../src/config-store.js';
import { firma } from '../src/dashboard-auth.js';
import { CHIAVE_KID_ATTIVO, ErroreRotazione, creaRotazioneChiave } from '../src/rotazione-chiave.js';
import { admin, cfgTest, costruisci, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
const cartella = mkdtempSync(join(tmpdir(), 'rotazione-'));
afterAll(async () => {
  rmSync(cartella, { recursive: true, force: true });
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const b = () => randomBytes(32);
const K1 = b();
const K2 = b();
const K3 = b();
const ATTORE: Attore = { chi: 'sub-owner-1', ruolo: 'owner', rete: '203.0.113.7' };

// Valori in chiaro di prova, riconoscibili se finissero in un log, nell'audit o in una risposta.
const VALORI: Record<string, string> = {
  STRIPE_API_KEY: 'sk_prova_VALORE-SEGRETO-DI-PROVA-1234567890',
  STRIPE_WEBHOOK_SECRET: 'whsec_prova_ALTRO-VALORE-SEGRETO-0987654321',
  GC_API_TOKEN: 'gc-token-di-prova-QWERTY-111',
  CLICKUP_TOKEN: 'pk_prova_TOKEN-CLICKUP-DI-PROVA-222',
  TELEGRAM_BOT_TOKEN: 'telegram-prova-TOKEN-333-ABCDEF',
};

/** Store con la chiave 1; la rotazione conosce anche 2 (e 3 se `con3`). */
async function prepara(o: { lotto?: number; chiavi?: [number, Buffer][]; attiva?: number } = {}) {
  const store = creaConfigStore(pool, { cifratura: { chiavi: new Map([[1, K1]]), attiva: 1 } });
  for (const [k, v] of Object.entries(VALORI)) await store.imposta(k, v, ATTORE);
  const cif = store.cifraturaInUso as CifraturaRotabile;
  cif.aggiungiChiavi(new Map(o.chiavi ?? [[2, K2]]));
  const notif = notificheFinte();
  const rot = creaRotazioneChiave({ pool, cifratura: cif, kidFile: 1, notif, log: logMuto, invalida: () => store.invalida(), lotto: o.lotto });
  return { store, cif, notif, rot };
}
const righe = async () => (await admin.query<{ chiave: string; kid: number; valore_cifrato: string }>('SELECT chiave, kid, valore_cifrato FROM segreti ORDER BY chiave')).rows;
const perKid = async () => Object.fromEntries((await admin.query<{ kid: number; n: number }>('SELECT kid, count(*)::int AS n FROM segreti GROUP BY kid')).rows.map((r) => [r.kid, r.n]));

describe('cifratura rotabile', () => {
  it('cambia il kid attivo senza ricreare nulla; non toglie mai chiavi; rifiuta kid sconosciuto e chiavi cambiate o ripetute', () => {
    const c = creaCifraturaRotabile({ chiavi: new Map([[1, K1]]), attiva: 1 });
    const v1 = c.cifra('x', 'aad');
    expect(c.kidDi(v1)).toBe(1);
    expect(() => c.impostaAttiva(2)).toThrow(/chiave attiva/);
    expect(c.aggiungiChiavi(new Map([[2, K2]]))).toEqual([2]);
    c.impostaAttiva(2);
    expect(c.attiva).toBe(2);
    expect(c.kidDi(c.cifra('x', 'aad'))).toBe(2);
    expect(c.decifra(v1, 'aad')).toBe('x'); // il vecchio si legge ancora
    expect(c.aggiungiChiavi(new Map([[2, K2], [1, K1]]))).toEqual([]); // già note e uguali: niente
    expect(() => c.aggiungiChiavi(new Map([[1, K3]]))).toThrow(/cambiata/);
    expect(() => c.aggiungiChiavi(new Map([[5, K1]]))).toThrow(/uguale/);
    expect(c.kidDisponibili()).toEqual([1, 2]);
    // gli indici di ricerca restano calcolabili con tutte le chiavi
    expect(c.indiciTutti('a@example.org', 'email')).toHaveLength(2);
  });
});

describe('kid dei segreti salvati', () => {
  it('imposta e revoca scrivono il kid dichiarato nel testo cifrato, non quello "attivo" riletto: colonna e testo coincidono sempre', async () => {
    // cifratura finta: il testo esce col kid 2, ma `attiva` dichiara 1 (come se il kid cambiasse tra la cifratura e la scrittura)
    const vera = creaCifratura({ chiavi: new Map([[1, K1], [2, K2]]), attiva: 2 });
    const incoerente = { ...vera, attiva: 1, cifra: vera.cifra, decifra: vera.decifra, kidDi: vera.kidDi };
    const { ConfigStore, catalogoVariabili } = await import('../src/config-store.js');
    const store = new ConfigStore({ pool, catalogo: catalogoVariabili(), cifratura: incoerente });
    await store.imposta('STRIPE_API_KEY', VALORI.STRIPE_API_KEY!, ATTORE);
    expect((await righe())[0]).toMatchObject({ chiave: 'STRIPE_API_KEY', kid: 2 });
    await store.revoca('STRIPE_API_KEY', ATTORE);
    expect((await righe())[0]).toMatchObject({ kid: 2 });
    const audit = (await admin.query<{ dettagli: { kid: number } }>(`SELECT dettagli FROM audit_log WHERE azione LIKE 'segreto.%' ORDER BY id`)).rows;
    expect(audit.map((a) => a.dettagli.kid)).toEqual([2, 2]);
  });
});

describe('ri-cifratura', () => {
  it('attiva il kid 2: tutti i segreti passano al kid 2 e restano leggibili uguali; metadati di chi e quando invariati', async () => {
    const { store, rot, notif } = await prepara();
    const prima = await admin.query('SELECT chiave, impostata_il, impostata_da FROM segreti ORDER BY chiave');
    const st = await rot.attiva(2, ATTORE);
    expect(st.kid_attivo).toBe(2);
    // la ri-cifratura parte in background: con pochi valori può già essere finita quando attiva() risponde
    expect(['in_corso', 'finita']).toContain(st.ricifratura.stato);
    await rot.attendi();
    expect(await perKid()).toEqual({ 2: 5 });
    for (const [k, v] of Object.entries(VALORI)) expect(await store.leggiPerUso(k), k).toBe(v);
    const dopo = await admin.query('SELECT chiave, impostata_il, impostata_da FROM segreti ORDER BY chiave');
    expect(dopo.rows).toEqual(prima.rows);
    const fin = await rot.stato();
    expect(fin.ricifratura).toMatchObject({ stato: 'finita', kid: 2, fatti: 5, da_fare: 5, saltati: 0, errori: 0 });
    expect(fin.da_ri_cifrare).toBe(0);
    expect(fin.kid_non_piu_usati).toEqual([1]); // ora la chiave 1 si può togliere dal file
    expect(fin.scelto_dal_portale).toBe(true);
    // il kid scelto dal portale è nella tabella impostazioni
    expect((await admin.query('SELECT valore FROM impostazioni WHERE chiave = $1', [CHIAVE_KID_ATTIVO])).rows[0].valore).toBe(2);
    // avviso di fine lavoro, con l'indicazione del kid da togliere
    expect(notif.lista.map((x) => x.codice)).toEqual(['rotazione_chiave_finita']);
    expect(JSON.stringify(notif.lista[0]!.dettagli)).toContain('kid 1');
  });

  it('un segreto nuovo dopo l’attivazione si cifra col kid nuovo, senza riavvio', async () => {
    const { store, rot } = await prepara();
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    await store.imposta('BREVO_API_KEY', 'brevo-prova-CHIAVE-LUNGA-444', ATTORE);
    expect((await righe()).find((r) => r.chiave === 'BREVO_API_KEY')!.kid).toBe(2);
    expect(await store.leggiPerUso('BREVO_API_KEY')).toBe('brevo-prova-CHIAVE-LUNGA-444');
  });

  it('a lotti di 1 e idempotente: una seconda esecuzione non tocca nulla', async () => {
    const { rot, notif } = await prepara({ lotto: 1 });
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    const finale = await righe();
    expect(finale.every((r) => r.kid === 2)).toBe(true);
    // ancora: nessun valore da convertire, il kid è già attivo: 409
    await expect(rot.attiva(2, ATTORE)).rejects.toMatchObject({ codice: 409 });
    expect(await righe()).toEqual(finale);
    expect(notif.lista).toHaveLength(1);
  });

  it('ripresa dopo un riavvio: il servizio riparte con la chiave del file, legge il kid del portale e converte quel che resta', async () => {
    const { store, rot } = await prepara({ lotto: 2 });
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    // "interruzione": due valori tornano al kid 1 (come se la ri-cifratura si fosse fermata a metà)
    const vecchia = creaCifratura({ chiavi: new Map([[1, K1]]), attiva: 1 });
    for (const k of ['GC_API_TOKEN', 'CLICKUP_TOKEN']) {
      await admin.query('UPDATE segreti SET valore_cifrato = $2, kid = 1 WHERE chiave = $1', [k, vecchia.cifra(VALORI[k]!, `segreti:${k}`)]);
    }
    expect(await perKid()).toEqual({ 1: 2, 2: 3 });
    // processo nuovo: la cifratura riparte dal kid del file (1)
    const store2 = creaConfigStore(pool, { cifratura: { chiavi: new Map([[1, K1], [2, K2]]), attiva: 1 } });
    const cif2 = store2.cifraturaInUso as CifraturaRotabile;
    expect(cif2.attiva).toBe(1);
    const notif2 = notificheFinte();
    const rot2 = creaRotazioneChiave({ pool, cifratura: cif2, kidFile: 1, notif: notif2, log: logMuto, lotto: 2 });
    await rot2.avvia();
    expect(cif2.attiva).toBe(2);
    await rot2.attendi();
    expect(await perKid()).toEqual({ 2: 5 });
    for (const [k, v] of Object.entries(VALORI)) expect(await store2.leggiPerUso(k), k).toBe(v);
    expect(notif2.lista.map((x) => x.codice)).toEqual(['rotazione_chiave_finita']);
    expect(store).toBeDefined();
  });

  it('senza kid scelto dal portale un riavvio NON ri-cifra da solo (un file cambiato a mano non fa partire scritture)', async () => {
    const { cif, rot } = await prepara();
    const prima = await righe();
    await rot.avvia();
    await rot.attendi();
    expect(cif.attiva).toBe(1);
    expect(await righe()).toEqual(prima);
  });

  it('kid assente dal file: i suoi valori non si toccano, avviso critico, esito in errore; gli altri si convertono', async () => {
    const { store, rot, notif } = await prepara();
    // un valore cifrato con una chiave 9 che il servizio non ha
    const altra = creaCifratura({ chiavi: new Map([[9, b()]]), attiva: 9 });
    const intatto = altra.cifra('valore-di-prova-kid-9', 'segreti:GC_WEBHOOK_SECRET');
    await admin.query(`INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ('GC_WEBHOOK_SECRET', $1, 9, 'u:prova')`, [intatto]);
    const st = await rot.stato();
    expect(st.kid_senza_chiave).toEqual([9]);
    expect(st.valori_per_kid.find((x) => x.kid === 9)).toMatchObject({ valori: 1, chiave_presente: false });
    expect(st.da_ri_cifrare).toBe(0);
    await rot.avvia(); // all'avvio l'avviso c'è già
    expect(notif.lista.filter((x) => x.codice === 'chiave_kid_mancante').map((x) => x.dettagli)).toEqual([{ kid: 9 }]);
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    expect(await perKid()).toEqual({ 2: 5, 9: 1 });
    expect((await righe()).find((r) => r.chiave === 'GC_WEBHOOK_SECRET')!.valore_cifrato).toBe(intatto);
    expect((await rot.stato()).ricifratura).toMatchObject({ stato: 'errore', saltati: 1 });
    expect(notif.lista.filter((x) => x.codice === 'chiave_kid_mancante')).toHaveLength(2);
    expect(notif.lista.map((x) => x.codice)).not.toContain('rotazione_chiave_finita');
    expect(await store.leggiPerUso('STRIPE_API_KEY')).toBe(VALORI.STRIPE_API_KEY);
  });

  it('un valore che non si decifra (AAD o chiave diversa) non si tocca e si conta come errore', async () => {
    const { rot, notif } = await prepara();
    const guasto = creaCifratura({ chiavi: new Map([[1, K3]]), attiva: 1 }).cifra('x', 'segreti:GC_API_TOKEN');
    await admin.query('UPDATE segreti SET valore_cifrato = $2 WHERE chiave = $1', ['GC_API_TOKEN', guasto]);
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    expect(await perKid()).toEqual({ 1: 1, 2: 4 });
    expect((await righe()).find((r) => r.chiave === 'GC_API_TOKEN')!.valore_cifrato).toBe(guasto);
    expect((await rot.stato()).ricifratura).toMatchObject({ stato: 'errore', errori: 1 });
    expect(notif.lista.map((x) => x.codice)).toContain('rotazione_chiave_errore');
  });

  it('un valore riscritto da qualcun altro mentre gira non viene sovrascritto (UPDATE condizionato)', async () => {
    const { store, cif, rot } = await prepara({ lotto: 1 });
    // simula la corsa: il kid viene attivato, poi un salvataggio ordinario riscrive un segreto col kid 2 prima del lavoro
    cif.impostaAttiva(2);
    await store.imposta('STRIPE_API_KEY', 'sk_prova_NUOVO-VALORE-1234567890-XYZ', ATTORE);
    cif.impostaAttiva(1);
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    expect(await store.leggiPerUso('STRIPE_API_KEY')).toBe('sk_prova_NUOVO-VALORE-1234567890-XYZ');
    expect(await perKid()).toEqual({ 2: 5 });
  });

  it('kid sconosciuto 400; due richieste insieme: una sola parte, l’altra 409', async () => {
    const { rot } = await prepara();
    await expect(rot.attiva(7, ATTORE)).rejects.toBeInstanceOf(ErroreRotazione);
    await expect(rot.attiva(7, ATTORE)).rejects.toMatchObject({ codice: 400 });
    const esiti = await Promise.allSettled([rot.attiva(2, ATTORE), rot.attiva(2, ATTORE)]);
    expect(esiti.filter((e) => e.status === 'fulfilled')).toHaveLength(1);
    const rifiutata = esiti.find((e) => e.status === 'rejected') as PromiseRejectedResult;
    expect(rifiutata.reason).toMatchObject({ codice: 409 });
    await rot.attendi();
    expect(await perKid()).toEqual({ 2: 5 });
  });

  it('l’audit ha solo kid e conteggi: nessun valore, nessuna chiave, nessun testo cifrato', async () => {
    const { rot } = await prepara();
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    const a = (await admin.query<{ azione: string; chi: string; dettagli: unknown; rete: string | null }>(`SELECT azione, chi, dettagli, rete::text AS rete FROM audit_log WHERE azione LIKE 'cifratura.%' ORDER BY id`)).rows;
    expect(a.map((x) => x.azione)).toEqual(['cifratura.kid_attivato', 'cifratura.ricifratura_avviata', 'cifratura.ricifratura_finita']);
    expect(a[0]).toMatchObject({ chi: 'sub-owner-1', rete: '203.0.113.0/24', dettagli: { kid_precedente: 1, kid_nuovo: 2, da_convertire: 5 } });
    expect(a[2]!.dettagli).toEqual({ kid_nuovo: 2, convertiti: 5, saltati: 0, errori: 0 });
    const testo = JSON.stringify(a);
    for (const v of [...Object.values(VALORI), K1.toString('base64'), K2.toString('base64')]) expect(testo).not.toContain(v);
    expect(testo).not.toMatch(/c1\.\d+\./);
  });

  it('kid del portale non presente nel file all’avvio: vale quello del file e parte l’avviso critico', async () => {
    const { cif, rot, notif } = await prepara();
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, '8'::jsonb, 'u:prova')`, [CHIAVE_KID_ATTIVO]);
    await rot.avvia();
    expect(cif.attiva).toBe(1);
    expect(notif.lista).toEqual([{ codice: 'chiave_kid_mancante', dettagli: { kid: 8 } }]);
  });

  it('senza la tabella impostazioni (006 non applicata) l’avvio non lancia', async () => {
    const { rot } = await prepara();
    const guasto = creaRotazioneChiave({ pool: { query: () => Promise.reject(Object.assign(new Error('relation does not exist'), { code: '42P01' })) } as never, cifratura: creaCifraturaRotabile({ chiavi: new Map([[1, K1]]), attiva: 1 }), kidFile: 1, notif: notificheFinte(), log: logMuto });
    await expect(guasto.avvia()).resolves.toBeUndefined();
    expect(rot).toBeDefined();
  });
});

describe('chiavi aggiunte al file dopo l’avvio', () => {
  it('ricarica() rilegge il file senza riavvio: la chiave nuova compare e si può attivare', async () => {
    const p = join(cartella, 'chiavi-live');
    writeFileSync(p, `CIFRATURA_CHIAVI=1:${K1.toString('base64')}\nCIFRATURA_KID_ATTIVO=1\n`, { mode: 0o600 });
    chmodSync(p, 0o400);
    const cfg = caricaConfig({ ...ENV_TEST, CIFRATURA_FILE: p });
    const store = creaConfigStore(pool, cfg);
    for (const [k, v] of Object.entries(VALORI)) await store.imposta(k, v, ATTORE);
    const rot = creaRotazioneChiave({ pool, cifratura: store.cifraturaInUso as CifraturaRotabile, kidFile: 1, fileChiavi: cfg.cifratura!.file, notif: notificheFinte(), log: logMuto });
    expect(rot.ricarica()).toEqual([]);
    await expect(rot.attiva(2, ATTORE)).rejects.toMatchObject({ codice: 400 });
    // Elia aggiunge la chiave 2 al Secret: il file montato cambia
    chmodSync(p, 0o600);
    writeFileSync(p, `CIFRATURA_CHIAVI=1:${K1.toString('base64')},2:${K2.toString('base64')}\nCIFRATURA_KID_ATTIVO=1\n`);
    chmodSync(p, 0o400);
    expect(rot.ricarica()).toEqual([2]);
    await rot.attiva(2, ATTORE);
    await rot.attendi();
    expect(await perKid()).toEqual({ 2: 5 });
    for (const [k, v] of Object.entries(VALORI)) expect(await store.leggiPerUso(k), k).toBe(v);
    // un file diventato illeggibile (permessi larghi) non toglie né cambia nulla: restano le chiavi già in uso
    chmodSync(p, 0o644);
    expect(rot.ricarica()).toEqual([]);
    expect((await rot.stato()).kid_disponibili).toEqual([1, 2]);
  });
});

// ---------------------------------------------------------------------------------------------------------------- API

const URL_BASE = 'https://gestione.example.org';
const SEGRETO_SESSIONE = 's'.repeat(40);
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO_SESSIONE,
  DASHBOARD_URL_BASE: URL_BASE,
};
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], eta = 30) => {
  const adesso = Math.floor(Date.now() / 1000);
  return { cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Elia Prova', email: 'elia@example.org', ruoli, business: ruoli.includes('owner') ? null : ['1201170000006998'], exp: adesso + 3600, auth_time: adesso - eta }, SEGRETO_SESSIONE)}` };
};
const OWNER = cookie(['owner']);
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/impostazioni/sicurezza/chiave';

async function portale(conRotazione = true) {
  const { store, rot, cif } = await prepara();
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const t = await costruisci({ pool, cfg: cfgTest({ ...ENV_DASH }), variabili: { configStore: store, rotazioneChiave: conRotazione ? rot : undefined } });
  return { ...t, rot, cif };
}

describe('API Impostazioni > Sicurezza', () => {
  it('senza sessione 401; amministrazione e assistenza 403 su lettura e attivazione; nulla cambia', async () => {
    const { app, cif } = await portale();
    expect((await app.inject({ method: 'GET', url: P })).statusCode).toBe(401);
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      const h = { ...cookie([ruolo]), ...scrive };
      expect((await app.inject({ method: 'GET', url: P, headers: h })).statusCode, ruolo).toBe(403);
      expect((await app.inject({ method: 'POST', url: `${P}/attiva`, headers: h, payload: { kid: 2 } })).statusCode, ruolo).toBe(403);
    }
    expect(cif.attiva).toBe(1);
    expect((await admin.query(`SELECT 1 FROM audit_log WHERE azione LIKE 'cifratura.%'`)).rowCount).toBe(0);
    await app.close();
  });

  it('l’attivazione senza intestazione del portale o con altra origine è rifiutata (CSRF); body non valido 400', async () => {
    const { app, cif } = await portale();
    expect((await app.inject({ method: 'POST', url: `${P}/attiva`, headers: OWNER, payload: { kid: 2 } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `${P}/attiva`, headers: { ...OWNER, 'x-richiesta': 'portale', origin: 'https://altro.example.com' }, payload: { kid: 2 } })).statusCode).toBe(403);
    for (const payload of [{}, { kid: -1 }, { kid: 1.5 }, { kid: '2' }, { kid: 2, extra: 1 }]) {
      expect((await app.inject({ method: 'POST', url: `${P}/attiva`, headers: { ...OWNER, ...scrive }, payload })).statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(cif.attiva).toBe(1);
    await app.close();
  });

  it('owner: lo stato mostra solo numeri; attiva il kid 2 e risponde 202; la chiave e i valori non compaiono mai', async () => {
    const { app, rot, cif } = await portale();
    const lettura = await app.inject({ method: 'GET', url: P, headers: OWNER });
    expect(lettura.statusCode).toBe(200);
    expect(lettura.json()).toMatchObject({ kid_attivo: 1, kid_disponibili: [1, 2], valori_per_kid: [{ kid: 1, valori: 5, chiave_presente: true }, { kid: 2, valori: 0, chiave_presente: true }], da_ri_cifrare: 0 });
    const r = await app.inject({ method: 'POST', url: `${P}/attiva`, headers: { ...OWNER, ...scrive }, payload: { kid: 2 } });
    expect(r.statusCode).toBe(202);
    expect(r.json().kid_attivo).toBe(2);
    await rot.attendi();
    expect(cif.attiva).toBe(2);
    const fine = await app.inject({ method: 'GET', url: P, headers: OWNER });
    expect(fine.json()).toMatchObject({ kid_attivo: 2, scelto_dal_portale: true, da_ri_cifrare: 0, kid_non_piu_usati: [1], ricifratura: { stato: 'finita', fatti: 5 } });
    const tutto = lettura.body + r.body + fine.body;
    for (const v of [...Object.values(VALORI), K1.toString('base64'), K2.toString('base64')]) expect(tutto).not.toContain(v);
    expect(tutto).not.toMatch(/c1\.\d+\./);
    // già attivo e niente da fare: 409; kid sconosciuto: 400
    expect((await app.inject({ method: 'POST', url: `${P}/attiva`, headers: { ...OWNER, ...scrive }, payload: { kid: 2 } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: `${P}/attiva`, headers: { ...OWNER, ...scrive }, payload: { kid: 9 } })).statusCode).toBe(400);
    await app.close();
  });

  it('senza cifratura configurata (nessuna rotazione) lettura e attivazione rispondono 503', async () => {
    const { app } = await portale(false);
    expect((await app.inject({ method: 'GET', url: P, headers: OWNER })).statusCode).toBe(503);
    expect((await app.inject({ method: 'POST', url: `${P}/attiva`, headers: { ...OWNER, ...scrive }, payload: { kid: 2 } })).statusCode).toBe(503);
    await app.close();
  });

  it('con l’OTP acceso l’attivazione chiede l’OTP recente come ogni altra operazione del portale (#112)', async () => {
    const { store, rot } = await prepara();
    await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
    const t = await costruisci({ pool, cfg: cfgTest({ ...ENV_DASH }), dashboard: { otpStepUp: true }, variabili: { configStore: store, rotazioneChiave: rot } });
    const r = await t.app.inject({ method: 'POST', url: `${P}/attiva`, headers: { ...cookie(['owner'], 10 * 60), ...scrive }, payload: { kid: 2 } });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ rifai_login: true });
    expect((await rot.stato()).kid_attivo).toBe(1);
    await t.app.close();
  });
});

// Variabili attive (#91, #99, #100): i valori del portale prevalgono all'avvio, il servizio si riavvia da solo dopo un salvataggio, la pagina mostra
// l'esito delle integrazioni. Postgres reale (Docker di prova) per lo store e le rotte; orologi finti per il riavvio; client finti per le integrazioni.
// Tutti i valori sono di PROVA (non sono segreti); le chiavi di cifratura sono casuali a ogni esecuzione.
import Stripe from 'stripe';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { caricaConfig, LISTA_TICKET_DEFAULT } from '../src/config.js';
import { ConfigStore, catalogoVariabili, creaConfigStore, type Attore, type VoceCatalogo } from '../src/config-store.js';
import { creaCifraturaRotabile } from '../src/cifratura.js';
import { firma } from '../src/dashboard-auth.js';
import { caricaConfigAttiva, origineDi, statoSoloEnv, type StatoVariabili } from '../src/variabili-attive.js';
import { LavoriInVolo, creaArresto, creaPianificatore } from '../src/ciclo-vita.js';
import { auditRiavvio, creaRiavvio } from '../src/riavvio.js';
import { creaVerificaIntegrazioni, origineIntegrazione } from '../src/integrazioni.js';
import { ArchivioTransito } from '../src/transito.js';
import { ErroreClickUp } from '../src/clickup.js';
import { ClickUpFinto, admin, cfgTest, costruisci, logCatturato, notificheFinte, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const chiave = () => randomBytes(32).toString('base64');
const K1 = chiave();
const K2 = chiave();
const ENV_CIFRATURA = { CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: '1' };
const ATTORE: Attore = { chi: 'sub-owner-1', ruolo: 'owner', rete: '203.0.113.5' };
const SEG = 'sk_prova_VALORE-SEGRETO-DI-PROVA-1234567890';
const SEG_TG = '123456789:TOKEN-TELEGRAM-DI-PROVA-abcdefghijklmnop';
const NON_VALIDO = 'VALORE NON VALIDO XYZ 777';
const CHIAVE_BREVO = 'xkeysib-CHIAVE-DI-PROVA-brevo-0123456789';

/** Logger che registra tutto ciò che riceve (oggetto e messaggio), per controllare che non ci siano valori. */
function logFinto() {
  const voci: { livello: string; o: unknown; m: unknown }[] = [];
  const f = (livello: string) => (o: unknown, m?: unknown) => void voci.push({ livello, o, m });
  return { voci, log: { info: f('info'), warn: f('warn'), error: f('error') } as never, testo: () => JSON.stringify(voci) };
}

// ------------------------------------------------------------------ overlay all'avvio
describe('variabili attive: overlay all’avvio', () => {
  const env = { ...ENV_TEST, ...ENV_CIFRATURA };
  const store = () => creaConfigStore(pool, caricaConfig(env));
  const carica = (o: { env?: Record<string, string | undefined>; pool?: typeof pool } = {}) => {
    const l = logFinto();
    const notif = notificheFinte();
    return caricaConfigAttiva({ env: o.env ?? env, pool: o.pool ?? pool, log: l.log, creaNotifica: () => notif }).then((r) => ({ ...r, l, notif }));
  };

  it('il valore del portale prevale sull’ambiente, per le voci non segrete e per i segreti; l’ambiente resta intatto', async () => {
    const s = store();
    await s.set('CLICKUP_LIST_ID_TICKET', '77', ATTORE);
    await s.imposta('STRIPE_API_KEY', SEG, ATTORE);
    const prima = JSON.stringify(process.env);
    const r = await carica();
    expect(r.cfg.ticketing?.listaTicket).toBe('77');
    expect(r.cfg.stripe?.apiKey).toBe(SEG);
    // l'ambiente da solo vale ancora: il ripiego e il pool usano quello
    expect(r.cfgEnv.ticketing?.listaTicket).toBe(LISTA_TICKET_DEFAULT);
    expect(r.cfgEnv.stripe?.apiKey).toBe('rk_test_prova');
    expect([...r.stato.daDb].sort()).toEqual(['CLICKUP_LIST_ID_TICKET', 'STRIPE_API_KEY']);
    expect(origineDi(r.stato, 'CLICKUP_LIST_ID_TICKET')).toBe('db');
    expect(origineDi(r.stato, 'STRIPE_WEBHOOK_SECRET')).toBe('env');
    expect(origineDi(r.stato, 'EMAIL_MITTENTE')).toBe('nessuna');
    expect(r.stato.ripiego).toBe(false);
    expect(r.stato.letturaDb).toBe(true);
    expect(JSON.stringify(process.env)).toBe(prima); // mai scrivere su process.env
    expect(process.env.CLICKUP_LIST_ID_TICKET).toBeUndefined();
    // log all'avvio: solo i nomi delle chiavi in uso dal DB
    const riga = r.l.voci.find((v) => (v.o as { evento?: string }).evento === 'variabili_da_db');
    expect(riga?.o).toEqual({ evento: 'variabili_da_db', chiavi: ['CLICKUP_LIST_ID_TICKET', 'STRIPE_API_KEY'] });
    expect(r.l.testo()).not.toContain(SEG);
    expect(r.l.testo()).not.toContain('77');
    expect(r.notif.lista).toEqual([]);
  });

  it('valori già salvati con i nomi tolti dal catalogo (#153) restano nel DB, ignorati: l’avvio non fallisce', async () => {
    const tolte: VoceCatalogo[] = ['BREVO_SMTP_HOST', 'BREVO_SMTP_PORT', 'BREVO_SMTP_UTENTE', 'BREVO_SMTP_PASSWORD', 'BREVO_MITTENTE_EMAIL', 'BREVO_MITTENTE_NOME'].map((chiave) => ({
      chiave, gruppo: 'Email (Brevo)', descrizione: chiave, segreto: chiave === 'BREVO_SMTP_PASSWORD', tipo: 'testo',
    }));
    // il catalogo di prima serve solo a scrivere nel DB le righe come le avrebbe lasciate la versione precedente
    const vecchio = new ConfigStore({ pool, catalogo: [...catalogoVariabili(), ...tolte], cifratura: creaCifraturaRotabile(caricaConfig(env).cifratura!) });
    for (const v of tolte) {
      if (v.segreto) await vecchio.imposta(v.chiave, 'valore-vecchio-di-prova', ATTORE);
      else await vecchio.set(v.chiave, 'valore-vecchio-di-prova', ATTORE);
    }
    await store().set('CLICKUP_LIST_ID_TICKET', '77', ATTORE);
    const r = await carica();
    expect([r.stato.ripiego, r.stato.letturaDb]).toEqual([false, true]);
    expect([...r.stato.daDb]).toEqual(['CLICKUP_LIST_ID_TICKET']);
    expect([...r.stato.scartate]).toEqual([]);
    expect(r.cfg.ticketing?.listaTicket).toBe('77');
    expect(r.notif.lista).toEqual([]);
    expect(await store().elenco()).toEqual([]);
    const righe = await admin.query(
      "SELECT chiave FROM impostazioni WHERE chiave LIKE 'BREVO%' UNION ALL SELECT chiave FROM segreti WHERE chiave LIKE 'BREVO%'",
    );
    expect(righe.rowCount).toBe(6); // le righe restano, nessuno le cancella
  });

  it('i campi della numerazione non sono nel catalogo: un valore già salvato si ignora, le altre variabili restano', async () => {
    const nomi = ['CHIAVE', 'ANNO', 'NUMERO_FATTURA', 'NUMERO_PROFORMA', 'FLAG_FATTURA', 'FLAG_PROFORMA'].map((x) => `CLICKUP_CAMPO_${x}_ID`);
    for (const n of nomi) expect(catalogoVariabili().map((v) => v.chiave)).not.toContain(n);
    for (const n of nomi) await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, '"id-salvato-dal-portale"', 'u:a')`, [n]);
    await store().set('CLICKUP_LIST_ID_TICKET', '77', ATTORE);
    const r = await carica();
    expect([r.stato.ripiego, r.stato.letturaDb]).toEqual([false, true]);
    expect([...r.stato.daDb]).toEqual(['CLICKUP_LIST_ID_TICKET']);
    expect([...r.stato.scartate]).toEqual([]);
    expect(r.notif.lista).toEqual([]);
    expect(r.cfg.clickup!.campi).toEqual(r.cfgEnv.clickup!.campi);
    expect(JSON.stringify(r.cfg.clickup!.campi)).not.toContain('id-salvato-dal-portale');
    expect((await store().elenco()).map((v) => v.chiave)).not.toContain(nomi[0]);
  });

  it('booleani e testi arrivano come testo dell’ambiente (STRIPE_LIVEMODE, enum, mappa degli account)', async () => {
    const s = store();
    await s.set('STRIPE_LIVEMODE', false, ATTORE);
    await s.set('GC_TRIGGER_ACTION', 'paid_out', ATTORE);
    await s.set('STRIPE_BUSINESS_PER_ACCOUNT', 'acct_1ABC=901510121735', ATTORE);
    const r = await carica();
    expect(r.cfg.stripe?.livemode).toBe(false);
    expect(r.cfg.gocardless?.trigger).toBe('paid_out');
    expect(r.cfg.stripe?.businessPerAccount).toEqual({ acct_1ABC: '901510121735' });
  });

  it('valore null (rimossa) e segreto revocato valgono "non impostata": vale l’ambiente', async () => {
    const s = store();
    await s.set('CLICKUP_LIST_ID_TICKET', '77', ATTORE);
    await s.rimuovi('CLICKUP_LIST_ID_TICKET', ATTORE);
    await s.imposta('STRIPE_API_KEY', SEG, ATTORE);
    await s.revoca('STRIPE_API_KEY', ATTORE);
    const r = await carica();
    expect(r.cfg.ticketing?.listaTicket).toBe(LISTA_TICKET_DEFAULT);
    expect(r.cfg.stripe?.apiKey).toBe('rk_test_prova');
    expect(r.stato.daDb.size).toBe(0);
    expect(r.stato.scartate.size).toBe(0);
    expect(r.l.voci.some((v) => (v.o as { evento?: string }).evento === 'variabili_da_db')).toBe(false);
  });

  it('una chiave non valida si scarta con un avviso (solo il nome) e vale l’ambiente; le altre restano in uso', async () => {
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('CLICKUP_LIST_ID_TICKET', to_jsonb($1::text), 'u:x'), ('GC_TRIGGER_ACTION', to_jsonb($1::text), 'u:x'), ('CLICKUP_LIST_ID_PACCHETTI', '"5"'::jsonb, 'u:x')`, [NON_VALIDO]);
    const r = await carica();
    expect(r.cfg.ticketing?.listaTicket).toBe(LISTA_TICKET_DEFAULT);
    expect(r.cfg.ticketing?.listaPacchetti).toBe('5');
    expect(r.cfg.gocardless?.trigger).toBe('confirmed');
    expect([...r.stato.daDb]).toEqual(['CLICKUP_LIST_ID_PACCHETTI']);
    expect([...r.stato.scartate]).toEqual([['CLICKUP_LIST_ID_TICKET', 'non_valido'], ['GC_TRIGGER_ACTION', 'non_valido']].sort());
    expect(r.l.voci.filter((v) => (v.o as { evento?: string }).evento === 'variabile_scartata').map((v) => (v.o as { chiave: string }).chiave).sort()).toEqual(['CLICKUP_LIST_ID_TICKET', 'GC_TRIGGER_ACTION']);
    expect(r.notif.lista).toHaveLength(1);
    expect(r.notif.lista[0]!.codice).toBe('variabili_scartate');
    expect(JSON.stringify(r.notif.lista)).toContain('CLICKUP_LIST_ID_TICKET');
    // nessun valore, nei log né nelle notifiche
    expect(r.l.testo()).not.toContain(NON_VALIDO);
    expect(JSON.stringify(r.notif.lista)).not.toContain(NON_VALIDO);
  });

  it('configurazione che non si carica: ripiego sull’ambiente più ciò che c’è solo nel portale e regge (#99, #210)', async () => {
    // ambiente senza ClickUp: un CLICKUP_TOKEN del portale da solo lascerebbe ClickUp "a metà" e caricaConfig lancia
    const senzaClickup = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('CLICKUP_')));
    const s = store();
    await s.imposta('CLICKUP_TOKEN', SEG, ATTORE);
    await s.set('CLICKUP_LIST_ID_TICKET', '61', ATTORE);
    await s.set('STRIPE_LIVEMODE', false, ATTORE);
    const r = await carica({ env: senzaClickup });
    expect(r.cfg.clickup).toBeUndefined(); // il gruppo che non regge resta fuori
    expect(r.cfg.stripe?.livemode).toBe(false); // le voci buone che sul server non ci sono non si perdono
    expect(r.stato.ripiego).toBe(true);
    expect(r.stato.daDb.has('CLICKUP_TOKEN')).toBe(false);
    expect(origineDi(r.stato, 'STRIPE_LIVEMODE')).toBe('db');
    const err = r.l.voci.find((v) => (v.o as { evento?: string }).evento === 'variabili_ripiego');
    expect(err?.livello).toBe('error');
    expect(r.notif.lista.map((n) => n.codice)).toEqual(['variabili_ripiego']);
    expect(JSON.stringify(r.notif.lista)).toMatch(/ClickUp configurato a metà/);
    for (const t of [r.l.testo(), JSON.stringify(r.notif.lista)]) {
      expect(t).not.toContain(SEG);
      expect(t).not.toContain('61');
    }
  });

  it('migrazione 006 mancante (42P01), permesso negato (42501) o lettura fallita: parte con l’ambiente e avvisa, senza bloccare', async () => {
    for (const [codice, tema] of [['42P01', '006'], ['42501', 'permesso'], [undefined, 'errore']] as const) {
      const finto = { query: () => Promise.reject(Object.assign(new Error('relation "impostazioni" does not exist'), codice ? { code: codice } : {})) } as unknown as typeof pool;
      const r = await carica({ pool: finto });
      expect(r.cfg).toBe(r.cfgEnv);
      expect(r.stato.letturaDb).toBe(false);
      expect(r.stato.daDb.size).toBe(0);
      const w = r.l.voci.find((v) => (v.o as { evento?: string }).evento === 'variabili_db_non_lette');
      expect(w?.livello, tema).toBe('warn');
      expect((w!.o as { codice?: string }).codice).toBe(codice);
      expect(r.l.testo()).not.toContain('relation'); // mai il messaggio del DB
      // 42P01: solo il log; permesso negato e altri errori: anche l'avviso Telegram, solo con il codice
      if (codice === '42P01') expect(r.notif.lista, tema).toEqual([]);
      else {
        expect(r.notif.lista.map((n) => n.codice), tema).toEqual(['variabili_db_non_lette']);
        expect(r.notif.lista[0]!.dettagli).toEqual({ codice: codice ?? 'errore' });
        expect(JSON.stringify(r.notif.lista)).not.toContain('relation');
      }
    }
  });

  it('l’ambiente da solo non valido fa fallire l’avvio come prima (nessun ripiego)', async () => {
    await expect(carica({ env: { ...env, PG_SSL: undefined } })).rejects.toThrow(/PG_SSL/);
  });

  it('cifratura assente: i segreti del portale si scartano con avviso, le impostazioni non segrete restano in uso', async () => {
    const s = store();
    await s.imposta('STRIPE_API_KEY', SEG, ATTORE);
    await s.set('CLICKUP_LIST_ID_TICKET', '55', ATTORE);
    const { CIFRATURA_CHIAVI: _a, CIFRATURA_KID_ATTIVO: _b, ...senza } = env;
    const r = await carica({ env: senza });
    expect(r.cfg.stripe?.apiKey).toBe('rk_test_prova');
    expect(r.cfg.ticketing?.listaTicket).toBe('55');
    expect(r.stato.scartate.get('STRIPE_API_KEY')).toBe('cifratura_assente');
    expect(r.l.testo()).not.toContain(SEG);
    expect(r.notif.lista).toHaveLength(1);
  });

  it('kid mancante o chiave diversa: il segreto non si decifra, si scarta con avviso e vale l’ambiente', async () => {
    const s = store();
    await s.imposta('GC_API_TOKEN', SEG, ATTORE);
    const r = await carica({ env: { ...env, CIFRATURA_CHIAVI: `2:${K2}`, CIFRATURA_KID_ATTIVO: '2' } });
    expect(r.stato.scartate.get('GC_API_TOKEN')).toBe('non_decifrabile');
    expect(r.cfg.gocardless?.apiToken).toBe('gc-token-prova');
    expect(r.l.testo()).not.toContain(SEG);
  });

  it('un segreto alterato nel DB (cifrato spostato su un’altra chiave) non si decifra e si scarta', async () => {
    const s = store();
    await s.imposta('GC_API_TOKEN', SEG, ATTORE);
    await admin.query(`UPDATE segreti SET valore_cifrato = (SELECT valore_cifrato FROM segreti WHERE chiave = 'GC_API_TOKEN'), chiave = 'GC_WEBHOOK_SECRET' WHERE chiave = 'GC_API_TOKEN'`);
    const r = await carica();
    expect(r.stato.scartate.get('GC_WEBHOOK_SECRET')).toBe('non_decifrabile');
    expect(r.cfg.gocardless?.webhookSecret).toBe('gc-segreto-di-prova');
  });

  it('statoSoloEnv: vale l’ambiente, nessun valore del portale', () => {
    const st = statoSoloEnv({ CLICKUP_TOKEN: 'x', STRIPE_API_KEY: '' }, ['CLICKUP_TOKEN', 'STRIPE_API_KEY']);
    expect(origineDi(st, 'CLICKUP_TOKEN')).toBe('env');
    expect(origineDi(st, 'STRIPE_API_KEY')).toBe('nessuna');
  });
});

// ------------------------------------------------------------------ riavvio automatico
describe('riavvio automatico', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const base = () => {
    const l = logFinto();
    const esci = vi.fn((_m: string) => Promise.resolve());
    return { l, esci, avviatoIl: Date.now() - 10 * 60_000 };
  };

  it('una raffica di salvataggi dà un solo riavvio, 3 secondi dopo l’ultimo, con i soli nomi delle chiavi nel log', async () => {
    const { l, esci, avviatoIl } = base();
    const r = creaRiavvio({ log: l.log, esci, inVolo: () => 0, avviatoIl });
    expect(r.stato().riavvio_in_attesa).toBe(false);
    await r.richiedi('CLICKUP_LIST_ID_TICKET');
    await vi.advanceTimersByTimeAsync(2000);
    await r.richiedi('STRIPE_API_KEY');
    await vi.advanceTimersByTimeAsync(2000);
    await r.richiedi('CLICKUP_LIST_ID_TICKET'); // di nuovo la stessa chiave
    await vi.advanceTimersByTimeAsync(2999);
    expect(esci).not.toHaveBeenCalled();
    expect(r.stato().riavvio_in_attesa).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(esci).toHaveBeenCalledTimes(1);
    expect(esci).toHaveBeenCalledWith('riavvio');
    // altre richieste dopo la partenza non ne fanno partire un secondo
    await r.richiedi('GC_API_TOKEN');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(esci).toHaveBeenCalledTimes(1);
    const riga = l.voci.find((v) => (v.o as { evento?: string }).evento === 'riavvio_per_variabili');
    expect(riga?.o).toEqual({ evento: 'riavvio_per_variabili', chiavi: ['CLICKUP_LIST_ID_TICKET', 'STRIPE_API_KEY'] });
    expect(l.voci.filter((v) => (v.o as { evento?: string }).evento === 'riavvio_per_variabili')).toHaveLength(1);
  });

  it('mai prima di 60 secondi dall’avvio: il riavvio si rinvia', async () => {
    const { l, esci } = base();
    const r = creaRiavvio({ log: l.log, esci, inVolo: () => 0, avviatoIl: Date.now() });
    await vi.advanceTimersByTimeAsync(10_000);
    await r.richiedi('CLICKUP_LIST_ID_TICKET'); // a 10 s dall'avvio
    await vi.advanceTimersByTimeAsync(3000); // sono passati i 3 secondi, ma ne mancano ancora 47 ai 60
    expect(esci).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(46_999);
    expect(esci).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(esci).toHaveBeenCalledTimes(1);
  });

  it('aspetta i lavori in corso e parte appena finiscono', async () => {
    const { l, esci, avviatoIl } = base();
    let n = 2;
    const r = creaRiavvio({ log: l.log, esci, inVolo: () => n, avviatoIl });
    await r.richiedi('CLICKUP_LIST_ID_TICKET');
    await vi.advanceTimersByTimeAsync(3000 + 20_000);
    expect(esci).not.toHaveBeenCalled();
    n = 0;
    await vi.advanceTimersByTimeAsync(600);
    expect(esci).toHaveBeenCalledTimes(1);
    expect(l.voci.some((v) => (v.o as { evento?: string }).evento === 'riavvio_con_lavori_in_corso')).toBe(false);
  });

  it('tetto di 60 secondi: con i lavori ancora in corso esce lo stesso, con un avviso nel log', async () => {
    const { l, esci, avviatoIl } = base();
    const r = creaRiavvio({ log: l.log, esci, inVolo: () => 3, avviatoIl });
    await r.richiedi('CLICKUP_LIST_ID_TICKET');
    await vi.advanceTimersByTimeAsync(3000 + 59_000);
    expect(esci).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(esci).toHaveBeenCalledTimes(1);
    const w = l.voci.find((v) => (v.o as { evento?: string }).evento === 'riavvio_con_lavori_in_corso');
    expect(w?.livello).toBe('warn');
    expect((w!.o as { lavori: number }).lavori).toBe(3);
  });

  it('un errore dell’audit non blocca il riavvio e finisce nel log senza valori', async () => {
    const { l, esci, avviatoIl } = base();
    const r = creaRiavvio({ log: l.log, esci, inVolo: () => 0, avviatoIl, audit: () => Promise.reject(new Error('audit rotto')) });
    await r.richiedi('CLICKUP_LIST_ID_TICKET');
    await vi.advanceTimersByTimeAsync(3000);
    expect(esci).toHaveBeenCalledTimes(1);
    expect(l.voci.some((v) => v.livello === 'error')).toBe(true);
  });

  it('lo stato dice quale processo risponde (identificativo che cambia a ogni avvio)', () => {
    const a = creaRiavvio({ log: logFinto().log, esci: () => Promise.resolve(), inVolo: () => 0 }).stato();
    const b = creaRiavvio({ log: logFinto().log, esci: () => Promise.resolve(), inVolo: () => 0 }).stato();
    expect(a.avvio_id).not.toBe(b.avvio_id);
    expect(new Date(a.avviato_il).getTime()).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ arresto e lavori in volo
describe('arresto ordinato e lavori in volo', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('i giri dei lavori periodici sono tracciati: l’arresto li aspetta, poi chiude il pool e esce con 0', async () => {
    const l = logFinto();
    const lavori = new LavoriInVolo();
    const piano = creaPianificatore(l.log, lavori);
    let finisci!: () => void;
    const lento = new Promise<void>((ok) => (finisci = ok));
    piano.ogni(1, 'lento', () => lento);
    await vi.advanceTimersByTimeAsync(1000);
    expect(lavori.conta).toBe(1);
    await vi.advanceTimersByTimeAsync(5000); // un giro per volta: il successivo non parte finché il primo non ha finito
    expect(lavori.conta).toBe(1);

    const ordine: string[] = [];
    const uscita = vi.fn((c: number) => void ordine.push(`uscita ${c}`));
    const chiudi = creaArresto({
      log: l.log,
      ferma: () => void (ordine.push('ferma'), piano.ferma()),
      chiudiApp: () => Promise.resolve(void ordine.push('app')),
      chiudiPool: () => Promise.resolve(void ordine.push('pool')),
      lavori,
      uscita,
    });
    const p = chiudi('riavvio');
    await vi.advanceTimersByTimeAsync(1000);
    expect(ordine).toEqual(['ferma', 'app']); // il lavoro in volo non è finito: il pool resta aperto
    finisci();
    await p;
    expect(ordine).toEqual(['ferma', 'app', 'pool', 'uscita 0']);
    expect(lavori.conta).toBe(0);
  });

  it('i lavori che non finiscono si aspettano al massimo il tempo di attesa, poi si chiude lo stesso', async () => {
    const lavori = new LavoriInVolo();
    lavori.traccia(new Promise(() => undefined));
    const l = logFinto();
    const uscita = vi.fn();
    const chiudi = creaArresto({ log: l.log, ferma: () => undefined, chiudiApp: () => Promise.resolve(), chiudiPool: () => Promise.resolve(), lavori, uscita, attesaLavoriMs: 15_000 });
    const p = chiudi('SIGTERM');
    await vi.advanceTimersByTimeAsync(14_999);
    expect(uscita).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(uscita).toHaveBeenCalledExactlyOnceWith(0);
    expect(l.voci.some((v) => v.livello === 'warn')).toBe(true);
  });

  it('senza rientri: una seconda chiamata aspetta la prima e non fa uscire due volte', async () => {
    const uscita = vi.fn();
    const chiudiApp = vi.fn(() => Promise.resolve());
    const chiudi = creaArresto({ log: logFinto().log, ferma: () => undefined, chiudiApp, chiudiPool: () => Promise.resolve(), lavori: new LavoriInVolo(), uscita });
    const a = chiudi('SIGTERM');
    const b = chiudi('riavvio');
    expect(b).toBe(a);
    await a;
    expect(chiudiApp).toHaveBeenCalledTimes(1);
    expect(uscita).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('timeout complessivo di sicurezza: se il server non si chiude si esce comunque (codice 1)', async () => {
    const uscita = vi.fn();
    const l = logFinto();
    const chiudi = creaArresto({ log: l.log, ferma: () => undefined, chiudiApp: () => new Promise(() => undefined), chiudiPool: () => Promise.resolve(), lavori: new LavoriInVolo(), uscita, tettoTotaleMs: 25_000 });
    void chiudi('SIGTERM');
    await vi.advanceTimersByTimeAsync(24_999);
    expect(uscita).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(uscita).toHaveBeenCalledExactlyOnceWith(1);
    expect(l.voci.some((v) => v.livello === 'error')).toBe(true);
  });

  it('LavoriInVolo.attendi: subito se non c’è nulla, tetto rispettato, un lavoro fallito non rompe l’attesa', async () => {
    const lavori = new LavoriInVolo();
    expect(await lavori.attendi(1000)).toBe(true);
    lavori.traccia(Promise.reject(new Error('x')));
    expect(await lavori.attendi(1000)).toBe(true);
    expect(lavori.conta).toBe(0);
    lavori.traccia(new Promise(() => undefined));
    const p = lavori.attendi(500);
    await vi.advanceTimersByTimeAsync(500);
    expect(await p).toBe(false);
  });

  it('le emissioni tra riserva e creazione della task contano come lavori in corso (archivio in RAM, #81)', () => {
    const t = new ArchivioTransito({ pulizieMs: 0 });
    expect(t.dimensione).toBe(0);
    t.metti('ref-1', { cliente: {}, righe: [{ descrizione: 'x', importo: 1 }] });
    expect(t.dimensione).toBe(1);
    t.togli('ref-1');
    expect(t.dimensione).toBe(0);
    t.chiudi();
  });
});

// ------------------------------------------------------------------ rotte: riavvio dopo il salvataggio, stato, integrazioni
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
const cookie = (ruoli: Ruolo[], accesso = 30) => {
  const adesso = Math.floor(Date.now() / 1000);
  return { cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Elia Prova', email: 'elia@example.org', ruoli, business: ruoli.includes('owner') ? null : ['1201170000006998'], exp: adesso + 3600, auth_time: adesso - accesso }, SEGRETO_SESSIONE)}` };
};
const OWNER = cookie(['owner']);
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/impostazioni/variabili';

async function portale(o: { extra?: Record<string, string>; vari?: Parameters<typeof costruisci>[0]['variabili']; logger?: unknown; clickup?: ClickUpFinto } = {}) {
  const cfg = cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA, ...o.extra });
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const store = creaConfigStore(pool, cfg);
  const t = await costruisci({ pool, cfg, logger: o.logger, variabili: { configStore: store, ...o.vari }, clickup: o.clickup });
  return { ...t, cfg, store };
}

describe('rotte: riavvio dopo il salvataggio', () => {
  const finto = () => {
    const richiedi = vi.fn((_c: string) => Promise.resolve());
    return { richiedi, riavvio: { richiedi, stato: () => ({ avvio_id: 'processo-1', avviato_il: '2026-12-12T08:00:00.000Z', riavvio_in_attesa: false }) } };
  };

  it('PUT e DELETE riusciti chiedono il riavvio con la chiave e lo dicono nella risposta; i valori non ci sono', async () => {
    const { richiedi, riavvio } = finto();
    const { app } = await portale({ vari: { riavvio } });
    const h = { ...OWNER, ...scrive };
    const a = await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h, payload: { valore: '60' } });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toMatchObject({ chiave: 'CLICKUP_LIST_ID_TICKET', valore: '60', riavvio: true });
    const b = await app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } });
    expect(b.json()).toMatchObject({ impostata: true, riavvio: true });
    expect(JSON.stringify(b.json())).not.toContain(SEG);
    const c = await app.inject({ method: 'DELETE', url: `${P}/STRIPE_API_KEY`, headers: h });
    expect(c.json()).toMatchObject({ impostata: false, riavvio: true });
    const d = await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h });
    expect(d.json()).toMatchObject({ impostata: false, riavvio: true });
    expect(richiedi.mock.calls.map((x) => x[0])).toEqual(['CLICKUP_LIST_ID_TICKET', 'STRIPE_API_KEY', 'STRIPE_API_KEY', 'CLICKUP_LIST_ID_TICKET']);
    await app.close();
  });

  it('nessun riavvio se la scrittura fallisce: 400 (valore o chiave), 401 (accesso non recente), 403 (non owner), 404 (niente da togliere), 503 (cifratura assente)', async () => {
    const { richiedi, riavvio } = finto();
    const { app } = await portale({ vari: { riavvio } });
    const h = { ...OWNER, ...scrive };
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h, payload: { valore: 'con spazi' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `${P}/NON_ESISTE`, headers: h, payload: { valore: 'con spazi' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: { ...cookie(['owner'], 3600), ...scrive }, payload: { valore: '60' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: { ...cookie(['owner'], 3600), ...scrive } })).statusCode).toBe(401);
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      const x = { ...cookie([ruolo]), ...scrive };
      expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: x, payload: { valore: '60' } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: x })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'DELETE', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: { ...scrive }, payload: { valore: '60' } })).statusCode).toBe(401); // senza sessione
    await app.close();
    const senzaCifratura = await portale({ vari: { riavvio } , extra: { CIFRATURA_CHIAVI: '', CIFRATURA_KID_ATTIVO: '' } });
    expect((await senzaCifratura.app.inject({ method: 'PUT', url: `${P}/STRIPE_API_KEY`, headers: h, payload: { valore: SEG } })).statusCode).toBe(503);
    expect((await senzaCifratura.app.inject({ method: 'DELETE', url: `${P}/STRIPE_API_KEY`, headers: h })).statusCode).toBe(503);
    await senzaCifratura.app.close();
    expect(richiedi).not.toHaveBeenCalled();
  });

  it('senza riavvio cablato (prove, strumenti) la risposta è quella di sempre, senza il campo riavvio', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: { ...OWNER, ...scrive }, payload: { valore: '60' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).not.toHaveProperty('riavvio');
    await app.close();
  });

  it('audit: servizio.riavvio_richiesto con oggetto = chiave e dettagli senza valori; log e audit senza il segreto', async () => {
    const lc = logCatturato();
    const l = logFinto();
    const riavvio = creaRiavvio({ log: l.log, esci: () => Promise.resolve(), inVolo: () => 0, audit: auditRiavvio(pool), avviatoIl: Date.now() - 600_000 });
    const { app } = await portale({ vari: { riavvio }, logger: lc.logger });
    const h = { ...OWNER, ...scrive };
    await app.inject({ method: 'PUT', url: `${P}/TELEGRAM_BOT_TOKEN`, headers: h, payload: { valore: SEG_TG } });
    await app.inject({ method: 'PUT', url: `${P}/CLICKUP_LIST_ID_TICKET`, headers: h, payload: { valore: '60' } });
    const righe = (await admin.query('SELECT chi, azione, oggetto, dettagli, ruolo FROM audit_log ORDER BY id')).rows;
    expect(righe.map((r) => [r.azione, r.oggetto])).toEqual([
      ['segreto.impostato', 'TELEGRAM_BOT_TOKEN'],
      ['servizio.riavvio_richiesto', 'TELEGRAM_BOT_TOKEN'],
      ['impostazione.modificata', 'CLICKUP_LIST_ID_TICKET'],
      ['servizio.riavvio_richiesto', 'CLICKUP_LIST_ID_TICKET'],
    ]);
    const riavv = righe.filter((r) => r.azione === 'servizio.riavvio_richiesto');
    expect(riavv.every((r) => r.chi === 'servizio:variabili')).toBe(true);
    expect(riavv[0]!.dettagli).toEqual({ motivo: 'variabile_modificata' });
    for (const t of [JSON.stringify(righe), lc.righe.join(''), l.testo()]) {
      expect(t).not.toContain(SEG_TG);
      expect(t).not.toContain('TOKEN-TELEGRAM-DI-PROVA');
    }
    await app.close();
  });

  it('GET: origine per variabile (portale, ambiente, nessuna), voci scartate, servizio e ripiego; mai valori dei segreti', async () => {
    const stato: StatoVariabili = {
      daDb: new Set(['CLICKUP_LIST_ID_TICKET']),
      inEnv: new Set(['STRIPE_API_KEY', 'CLICKUP_LIST_ID_TICKET', 'GC_TRIGGER_ACTION']),
      scartate: new Map([['GC_TRIGGER_ACTION', 'non_valido' as const]]),
      ripiego: false,
      letturaDb: true,
    };
    const { richiedi, riavvio } = finto();
    void richiedi;
    const { app, store } = await portale({ vari: { riavvio, statoVariabili: stato } });
    await store.imposta('STRIPE_API_KEY', SEG, ATTORE);
    const r = await app.inject({ method: 'GET', url: P, headers: OWNER });
    const corpo = r.json() as { servizio: unknown; ripiego: boolean; lettura_db: boolean; voci: { chiave: string; origine?: string; scartata?: string }[] };
    expect(corpo.servizio).toEqual({ avvio_id: 'processo-1', avviato_il: '2026-12-12T08:00:00.000Z', riavvio_in_attesa: false });
    expect([corpo.ripiego, corpo.lettura_db]).toEqual([false, true]);
    const v = (k: string) => corpo.voci.find((x) => x.chiave === k)!;
    expect(v('CLICKUP_LIST_ID_TICKET').origine).toBe('db');
    expect(v('STRIPE_API_KEY').origine).toBe('env');
    expect(v('GC_TRIGGER_ACTION')).toMatchObject({ origine: 'env', scartata: 'non_valido' });
    expect(v('EMAIL_MITTENTE').origine).toBe('nessuna');
    expect(r.body).not.toContain(SEG);
    await app.close();
  });
});

describe('rotte: stato delle integrazioni e servizio', () => {
  /** Fetch finto: registra metodo e indirizzo di ogni richiesta, risponde per indirizzo. Non esce mai in rete. */
  function fetchFinto(risposte: Record<string, number | 'attesa'> = {}) {
    const richieste: { metodo: string; url: string; redirect?: string }[] = [];
    const f = ((url: string | URL, init?: RequestInit) => {
      const u = String(url);
      richieste.push({ metodo: init?.method ?? 'GET', url: u, redirect: init?.redirect });
      const chiave = Object.keys(risposte).find((k) => u.includes(k));
      const r = chiave ? risposte[chiave]! : 200;
      if (r === 'attesa')
        return new Promise((_ok, no) => init?.signal?.addEventListener('abort', () => no(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))));
      return Promise.resolve(new Response('{"corpo":"NON-LEGGERE-MAI"}', { status: r }));
    }) as unknown as typeof fetch;
    return { f, richieste };
  }
  const statoVuoto = (daDb: string[] = [], inEnv: string[] = []): StatoVariabili => ({ daDb: new Set(daDb), inEnv: new Set(inEnv), scartate: new Map(), ripiego: false, letturaDb: true });
  const extraTutto = { TELEGRAM_BOT_TOKEN: SEG_TG, TELEGRAM_CHAT_ID: '-1001234567890' };

  async function app(o: { risposte?: Record<string, number | 'attesa'>; extra?: Record<string, string>; stato?: StatoVariabili; clickup?: ClickUpFinto; timeoutMs?: number } = {}) {
    const fx = fetchFinto(o.risposte);
    const clickup = o.clickup ?? new ClickUpFinto();
    const cfg = cfgTest({ ...ENV_DASH, ...ENV_CIFRATURA, ...extraTutto, ...o.extra });
    const verificaIntegrazioni = creaVerificaIntegrazioni({ cfg, stato: o.stato ?? statoVuoto(), clickup, fetchFn: fx.f, timeoutMs: o.timeoutMs });
    const t = await portale({ extra: { ...extraTutto, ...o.extra }, vari: { verificaIntegrazioni, statoVariabili: o.stato ?? statoVuoto() } });
    return { ...t, fx, clickup };
  }

  it('permessi: senza sessione 401; amministrazione e assistenza 403; solo l’owner vede stato e servizio', async () => {
    const t = await app();
    for (const url of [`${P}/stato`, `${P}/servizio`]) {
      expect((await t.app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
      for (const ruolo of ['amministrazione', 'assistenza'] as const) expect((await t.app.inject({ method: 'GET', url, headers: cookie([ruolo]) })).statusCode, `${ruolo} ${url}`).toBe(403);
      expect((await t.app.inject({ method: 'GET', url, headers: OWNER })).statusCode, url).toBe(200);
    }
    await t.app.close();
  });

  it('senza verifica cablata la rotta risponde 501; /servizio senza riavvio dà un processo sconosciuto', async () => {
    const { app: a } = await portale();
    expect((await a.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER })).statusCode).toBe(501);
    expect((await a.inject({ method: 'GET', url: `${P}/servizio`, headers: OWNER })).json()).toEqual({ avvio_id: null, avviato_il: null, riavvio_in_attesa: false });
    await a.close();
  });

  it('verde, rosso e non configurato: prove in sola lettura, senza valori né corpi, una sola richiesta a ClickUp nella corsia interattiva, Telegram solo getMe', async () => {
    const t = await app({ risposte: { creditors: 401 }, stato: statoVuoto(['STRIPE_API_KEY'], ['STRIPE_WEBHOOK_SECRET', 'GC_API_TOKEN', 'GC_WEBHOOK_SECRET', 'GC_TRIGGER_ACTION', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'CLICKUP_TOKEN', 'CLICKUP_LIST_ID_FATTURA', 'CLICKUP_LIST_ID_PROFORMA', 'CLICKUP_CAMPO_CHIAVE_ID']) });
    const r = await t.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER });
    expect(r.statusCode).toBe(200);
    const corpo = r.json() as { controllato_il: string; integrazioni: { id: string; esito: string; motivo?: string; origine: string }[] };
    const i = (id: string) => corpo.integrazioni.find((x) => x.id === id)!;
    expect(corpo.integrazioni.map((x) => x.id)).toEqual(['clickup', 'stripe', 'gocardless', 'telegram', 'brevo', 'b2', 'keycloak_eventi']);
    expect(i('clickup')).toMatchObject({ esito: 'ok', origine: 'env' });
    expect(i('stripe')).toMatchObject({ esito: 'ok', origine: 'mista' });
    expect(i('gocardless')).toMatchObject({ esito: 'errore', motivo: 'credenziali rifiutate', origine: 'env' });
    expect(i('telegram')).toMatchObject({ esito: 'ok', origine: 'env' });
    expect(i('brevo')).toMatchObject({ esito: 'non_configurata', origine: 'nessuna' });
    // ClickUp: una richiesta, interattiva
    expect(t.clickup.perCategoria).toEqual({ interattiva: 1, background: 0 });
    // niente scritture e niente messaggi: solo GET, e mai sendMessage
    expect(t.fx.richieste.every((x) => x.metodo === 'GET')).toBe(true);
    expect(t.fx.richieste.every((x) => x.redirect === 'manual')).toBe(true); // nessun reindirizzamento seguito
    expect(t.fx.richieste.some((x) => /sendMessage/i.test(x.url))).toBe(false);
    expect(t.fx.richieste.filter((x) => x.url.includes('api.telegram.org')).map((x) => x.url.replace(SEG_TG, '<token>'))).toEqual(['https://api.telegram.org/bot<token>/getMe']);
    expect(t.fx.richieste.map((x) => x.url.replace(SEG_TG, '<token>')).sort()).toEqual(['https://api.stripe.com/v1/invoices?limit=1', 'https://api.telegram.org/bot<token>/getMe', 'https://api.gocardless.com/creditors?limit=1'].sort());
    // nessun valore: né chiavi, né token, né il corpo delle risposte, né il token di Telegram
    for (const segreto of ['rk_test_prova', 'gc-token-prova', 'pk_prova', SEG_TG, 'NON-LEGGERE-MAI', 'whsec_prova']) expect(r.body).not.toContain(segreto);
    await t.app.close();
  });

  it('ClickUp giù o token rifiutato: rosso con un motivo generico; Stripe, GoCardless e Telegram non configurati', async () => {
    const t = await app({
      extra: { STRIPE_API_KEY: '', STRIPE_WEBHOOK_SECRET: '', GC_API_TOKEN: '', GC_WEBHOOK_SECRET: '', GC_TRIGGER_ACTION: '', TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' },
    });
    t.clickup.giu = true;
    const r = await t.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER });
    const i = (r.json() as { integrazioni: { id: string; esito: string; motivo?: string }[] }).integrazioni;
    expect(i.find((x) => x.id === 'clickup')).toMatchObject({ esito: 'errore', motivo: 'non raggiungibile' });
    for (const id of ['stripe', 'gocardless', 'telegram']) expect(i.find((x) => x.id === id)?.esito, id).toBe('non_configurata');
    expect(t.fx.richieste).toEqual([]);
    t.clickup.giu = false;
    const rifiutato = new ClickUpFinto();
    rifiutato.campiLista = () => Promise.reject(new ErroreClickUp(401, 'OAuth token invalid: SEGRETO-NEL-MESSAGGIO'));
    const t2 = await app({ clickup: rifiutato });
    const r2 = await t2.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER });
    expect((r2.json() as { integrazioni: { id: string; motivo?: string }[] }).integrazioni.find((x) => x.id === 'clickup')?.motivo).toBe('credenziali rifiutate');
    expect(r2.body).not.toContain('SEGRETO-NEL-MESSAGGIO'); // mai il messaggio dell'errore
    await t.app.close();
    await t2.app.close();
  });

  it('motivi generici per stato HTTP e per rete: 5xx, 429, 404, risposta inattesa, tempo scaduto', async () => {
    const t = await app({ risposte: { 'api.stripe.com': 503, creditors: 429, getMe: 'attesa' }, timeoutMs: 40 });
    const r = await t.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER });
    const i = (r.json() as { integrazioni: { id: string; esito: string; motivo?: string }[] }).integrazioni;
    expect(i.find((x) => x.id === 'stripe')).toMatchObject({ esito: 'errore', motivo: 'servizio esterno non disponibile' });
    expect(i.find((x) => x.id === 'gocardless')).toMatchObject({ esito: 'errore', motivo: 'troppe richieste: riprova tra poco' });
    expect(i.find((x) => x.id === 'telegram')).toMatchObject({ esito: 'errore', motivo: 'tempo scaduto' });
    await t.app.close();
    const u = await app({ risposte: { 'api.stripe.com': 404, creditors: 302 } });
    const ru = (await u.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER })).json() as { integrazioni: { id: string; esito: string; motivo?: string }[] };
    expect(ru.integrazioni.find((x) => x.id === 'stripe')?.motivo).toBe('indirizzo non trovato');
    expect(ru.integrazioni.find((x) => x.id === 'gocardless')?.motivo).toBe('risposta inattesa'); // 302: non riuscita, mai seguita
    expect(ru.integrazioni.find((x) => x.id === 'gocardless')?.esito).toBe('errore');
    await u.app.close();
  });

  it('chiave di organizzazione Stripe: la prova usa l’account della mappa (Stripe-Context); senza account non si può verificare', async () => {
    const intestazioni: Record<string, string>[] = [];
    const f = ((_u: string, init?: RequestInit) => {
      intestazioni.push(init?.headers as Record<string, string>);
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as unknown as typeof fetch;
    const conMappa = cfgTest({ ...ENV_DASH, STRIPE_API_KEY: 'sk_org_prova_organizzazione', STRIPE_BUSINESS_PER_ACCOUNT: 'acct_1ABC=901510121735' });
    const v = await creaVerificaIntegrazioni({ cfg: conMappa, stato: statoVuoto(), fetchFn: f })();
    expect(v.integrazioni.find((x) => x.id === 'stripe')?.esito).toBe('ok');
    expect(intestazioni.find((h) => h['Stripe-Context'])?.['Stripe-Context']).toBe('acct_1ABC');
    // La versione dell'API è quella dell'SDK, come nelle chiamate del servizio.
    expect(intestazioni.find((h) => h['Stripe-Context'])?.['Stripe-Version']).toBe(Stripe.API_VERSION);
    const senzaMappa = cfgTest({ ...ENV_DASH, STRIPE_API_KEY: 'sk_org_prova_organizzazione' });
    const w = await creaVerificaIntegrazioni({ cfg: senzaMappa, stato: statoVuoto(), fetchFn: f })();
    expect(w.integrazioni.find((x) => x.id === 'stripe')).toMatchObject({ esito: 'non_verificabile' });
  });

  it('Brevo: la prova è GET /v3/account con la chiave nell\'intestazione (mai nell\'indirizzo); non configurato = nessuna richiesta; origine dalle chiavi in uso', async () => {
    const t = await app({ stato: statoVuoto(['BREVO_API_KEY'], ['EMAIL_MITTENTE']), extra: { BREVO_API_KEY: CHIAVE_BREVO } });
    const r = await t.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER });
    const b = (r.json() as { integrazioni: { id: string; esito: string; motivo?: string; origine: string }[] }).integrazioni.find((x) => x.id === 'brevo')!;
    expect(b).toMatchObject({ esito: 'ok', origine: 'mista' });
    const brevo = t.fx.richieste.filter((x) => x.url.includes('brevo.com'));
    expect(brevo.map((x) => `${x.metodo} ${x.url}`)).toEqual(['GET https://api.brevo.com/v3/account']);
    expect(brevo[0]!.redirect).toBe('manual');
    expect(r.body).not.toContain(CHIAVE_BREVO);
    await t.app.close();
    const senza = await app();
    const rs = (await senza.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER })).json() as { integrazioni: { id: string; esito: string; origine: string }[] };
    expect(rs.integrazioni.find((x) => x.id === 'brevo')).toMatchObject({ esito: 'non_configurata', origine: 'nessuna' });
    expect(senza.fx.richieste.some((x) => /brevo/i.test(x.url))).toBe(false);
    await senza.app.close();
    expect(origineIntegrazione(statoVuoto(['STRIPE_API_KEY'], ['STRIPE_WEBHOOK_SECRET']), 'stripe')).toBe('mista');
    expect(origineIntegrazione(statoVuoto(), 'stripe')).toBe('nessuna');
    expect(origineIntegrazione(statoVuoto([], ['STRIPE_API_KEY']), 'stripe')).toBe('env');
  });

  it('Brevo rosso: chiave rifiutata (401), limite (429), servizio giù (503), reindirizzamento non seguito (302); motivi generici, mai la chiave', async () => {
    for (const [stato, motivo] of [[401, 'credenziali rifiutate'], [429, 'troppe richieste: riprova tra poco'], [503, 'servizio esterno non disponibile'], [302, 'risposta inattesa']] as const) {
      const t = await app({ risposte: { 'api.brevo.com': stato }, extra: { BREVO_API_KEY: CHIAVE_BREVO } });
      const r = await t.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER });
      expect((r.json() as { integrazioni: { id: string; esito: string; motivo?: string }[] }).integrazioni.find((x) => x.id === 'brevo'), String(stato)).toMatchObject({ esito: 'errore', motivo });
      expect(r.body).not.toContain(CHIAVE_BREVO);
      await t.app.close();
    }
    const lento = await app({ risposte: { 'api.brevo.com': 'attesa' }, extra: { BREVO_API_KEY: CHIAVE_BREVO }, timeoutMs: 40 });
    const rl = await lento.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER });
    expect((rl.json() as { integrazioni: { id: string; motivo?: string }[] }).integrazioni.find((x) => x.id === 'brevo')?.motivo).toBe('tempo scaduto');
    await lento.app.close();
  });

  it('richieste contemporanee condividono la stessa verifica (una sola prova per integrazione)', async () => {
    const t = await app();
    const [a, b] = await Promise.all([t.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER }), t.app.inject({ method: 'GET', url: `${P}/stato`, headers: OWNER })]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(t.fx.richieste.filter((x) => x.url.includes('stripe'))).toHaveLength(1);
    expect(t.clickup.perCategoria.interattiva).toBe(1);
    await t.app.close();
  });

  it('/servizio dice quale processo risponde, solo identificativo e orario', async () => {
    const riavvio = creaRiavvio({ log: logFinto().log, esci: () => Promise.resolve(), inVolo: () => 0 });
    const { app: a } = await portale({ vari: { riavvio } });
    const r = (await a.inject({ method: 'GET', url: `${P}/servizio`, headers: OWNER })).json() as Record<string, unknown>;
    expect(Object.keys(r).sort()).toEqual(['avviato_il', 'avvio_id', 'riavvio_in_attesa']);
    expect(r.avvio_id).toBe(riavvio.stato().avvio_id);
    await a.close();
  });
});

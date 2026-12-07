// Sicurezza degli accessi (#54.5): rate limit e blocco, avvisi Telegram con deduplica, conferma dell'accesso recente, configurazione MFA.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { caricaConfig } from '../src/config.js';
import { URL_RIAUTENTICAZIONE, richiediAccessoRecente, type Sessione } from '../src/dashboard-auth.js';
import { creaNotificatore, reteDi } from '../src/notifiche.js';
import { creaBloccoRifiuti, creaRateLimit } from '../src/ratelimit.js';
import { urlPerRegistro } from '../src/app.js';
import { ENV_TEST } from './setup/env.js';
import { logMuto } from './helpers.js';

afterEach(() => vi.useRealTimers());

describe('rate limit del callback e blocco dopo i rifiuti', () => {
  it('10 richieste al minuto per chiave, l’undicesima no; la finestra riparte dopo un minuto; le chiavi sono indipendenti', () => {
    let t = 1_000_000;
    const limite = creaRateLimit(10, () => t);
    for (let i = 0; i < 10; i++) expect(limite('1.1.1.1')).toBe(true);
    expect(limite('1.1.1.1')).toBe(false);
    expect(limite('2.2.2.2')).toBe(true);
    t += 60_000;
    expect(limite('1.1.1.1')).toBe(true);
  });

  it('5 rifiuti in 10 minuti bloccano per 15 minuti; il quinto lo segnala, i successivi no', () => {
    let t = 0;
    const b = creaBloccoRifiuti({ max: 5, finestraMs: 600_000, bloccoMs: 900_000, ora: () => t });
    for (let i = 0; i < 4; i++) {
      expect(b.rifiuto('ip')).toBe(false);
      expect(b.bloccato('ip')).toBe(false);
      t += 1000;
    }
    expect(b.rifiuto('ip')).toBe(true);
    expect(b.bloccato('ip')).toBe(true);
    expect(b.bloccato('altro')).toBe(false);
    expect(b.rifiuto('ip')).toBe(false); // già bloccato: niente nuovo avviso né proroga
    t += 899_000;
    expect(b.bloccato('ip')).toBe(true);
    t += 2_000;
    expect(b.bloccato('ip')).toBe(false);
    // dopo il blocco il conteggio riparte da zero
    for (let i = 0; i < 4; i++) expect(b.rifiuto('ip')).toBe(false);
    expect(b.rifiuto('ip')).toBe(true);
  });

  it('rifiuti distanti più di 10 minuti non si sommano', () => {
    let t = 0;
    const b = creaBloccoRifiuti({ max: 5, finestraMs: 600_000, bloccoMs: 900_000, ora: () => t });
    for (let i = 0; i < 10; i++) {
      expect(b.rifiuto('ip')).toBe(false);
      t += 200_000;
    }
    expect(b.bloccato('ip')).toBe(false);
  });
});

describe('memoria dei limiti: potatura e tetto', () => {
  it('rate limit: con molte chiavi distinte la mappa non supera il tetto, e col tempo si svuota', () => {
    let t = 0;
    const limite = creaRateLimit(2, () => t, 100);
    for (let i = 0; i < 5000; i++) {
      expect(limite(`ip-${i}`)).toBe(true);
      expect(limite.dimensione()).toBeLessThanOrEqual(100);
    }
    expect(limite.dimensione()).toBe(100);
    // il passare del tempo: le finestre scadute vengono tolte alla prossima chiave nuova
    t += 61_000;
    expect(limite('nuova')).toBe(true);
    expect(limite.dimensione()).toBe(1);
  });

  it('rate limit: il limite continua a funzionare dentro il tetto e dopo il passare del tempo', () => {
    let t = 0;
    const limite = creaRateLimit(2, () => t, 100);
    for (let i = 0; i < 50; i++) limite(`altro-${i}`);
    expect([limite('caldo'), limite('caldo'), limite('caldo')]).toEqual([true, true, false]);
    t += 30_000;
    for (let i = 0; i < 40; i++) limite(`altro-b-${i}`);
    expect(limite('caldo')).toBe(false); // stessa finestra
    t += 31_000;
    expect(limite('caldo')).toBe(true); // finestra nuova
  });

  it('rate limit: una chiave che riparte non lascia voci doppie e l\u2019ordine resta quello di inizio finestra', () => {
    let t = 0;
    const limite = creaRateLimit(1, () => t, 3);
    limite('a');
    t += 10_000;
    limite('b');
    t += 55_000; // a è scaduta, b no
    limite('a');
    limite('c');
    expect(limite.dimensione()).toBe(3);
    limite('d'); // al tetto: va via la più vecchia (b), non a
    expect(limite('a')).toBe(false);
  });

  it('blocco: le chiavi non superano il tetto (si scarta la meno recente) e le voci scadute si potano', () => {
    let t = 0;
    const b = creaBloccoRifiuti({ max: 5, finestraMs: 600_000, bloccoMs: 900_000, ora: () => t, maxChiavi: 50 });
    for (let i = 0; i < 2000; i++) {
      b.rifiuto(`ip-${i}`);
      expect(b.dimensione()).toBeLessThanOrEqual(50);
    }
    t += 700_000;
    b.rifiuto('nuovo');
    expect(b.dimensione()).toBe(1);
  });

  it('blocco: chi è bloccato resta bloccato anche con migliaia di altre chiavi sotto il tetto', () => {
    let t = 0;
    const b = creaBloccoRifiuti({ max: 5, finestraMs: 600_000, bloccoMs: 900_000, ora: () => t, maxChiavi: 5000 });
    for (let i = 0; i < 5; i++) b.rifiuto('cattivo');
    for (let i = 0; i < 3000; i++) b.rifiuto(`altro-${i}`);
    expect(b.bloccato('cattivo')).toBe(true);
    t += 901_000;
    expect(b.bloccato('cattivo')).toBe(false);
  });

  it('blocco: nessuna scansione completa a ogni rifiuto (costo per chiamata indipendente dal numero di voci)', () => {
    const b = creaBloccoRifiuti({ max: 5, finestraMs: 600_000, bloccoMs: 900_000, maxChiavi: 20_000 });
    for (let i = 0; i < 19_000; i++) b.rifiuto(`ip-${i}`);
    const inizio = performance.now();
    for (let i = 0; i < 19_000; i++) b.rifiuto(`ip-${i}`);
    // 19.000 aggiornamenti su 19.000 voci: con una scansione per richiesta sarebbero 361 milioni di passi (secondi), non decine di ms
    expect(performance.now() - inizio).toBeLessThan(1000);
  });

  it('avvisi sugli accessi: la deduplica ricorda al massimo 2000 utenti, scartando i più vecchi (e dopo un\u2019ora ricomincia)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    const chiamate: string[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => {
      chiamate.push(JSON.parse(String(init.body)).text);
      return new Response('{}');
    }) as unknown as typeof fetch;
    const n = creaNotificatore(logMuto, { telegram: { token: 'T'.repeat(20), chatId: '1' }, fetchFn });
    for (let i = 0; i < 2500; i++) n.accesso!({ motivo: 'login_owner', sub: `u${i}`, nome: 'A', ruolo: 'owner', ip: '10.0.0.1' });
    expect(chiamate).toHaveLength(2500);
    n.accesso!({ motivo: 'login_owner', sub: 'u2499', nome: 'A', ruolo: 'owner', ip: '10.0.0.1' }); // recente: ancora dedotto
    expect(chiamate).toHaveLength(2500);
    n.accesso!({ motivo: 'login_owner', sub: 'u0', nome: 'A', ruolo: 'owner', ip: '10.0.0.1' }); // il più vecchio è stato scartato dal tetto
    expect(chiamate).toHaveLength(2501);
  });
});

describe('URL nei log', () => {
  it('urlPerRegistro: del callback di login restano solo il percorso e i nomi dei parametri, mai code né state', () => {
    const r = urlPerRegistro('/dashboard/callback?state=abc&session_state=s1&code=xyz&iss=https%3A%2F%2Fkc');
    expect(r).toEqual({ url: '/dashboard/callback', parametri: ['state', 'session_state', 'code', 'iss'] });
    expect(JSON.stringify(r)).not.toMatch(/abc|xyz|s1|kc/);
    expect(urlPerRegistro('/dashboard/callback?code=a#frag')).toEqual({ url: '/dashboard/callback', parametri: ['code'] });
  });
});

describe('avvisi sugli accessi', () => {
  const telegram = { token: 'TOKEN-SEGRETO-DI-PROVA', chatId: '42' };
  const finto = () => {
    const chiamate: { url: string; corpo: { chat_id: string; text: string } }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      chiamate.push({ url, corpo: JSON.parse(String(init.body)) });
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    return { chiamate, fetchFn };
  };

  it('messaggio senza dati personali: solo nome visualizzato, ruolo, rete /24 e motivo', () => {
    const { chiamate, fetchFn } = finto();
    const n = creaNotificatore(logMuto, { telegram, fetchFn });
    n.accesso!({ motivo: 'mfa_mancante', sub: 'abc-123', nome: 'Elia Prova', ruolo: 'owner', ip: '203.0.113.77' });
    expect(chiamate).toHaveLength(1);
    const testo = chiamate[0]!.corpo.text;
    expect(testo).toContain('nome: Elia Prova');
    expect(testo).toContain('ruolo: owner');
    expect(testo).toContain('rete: 203.0.113.0/24');
    expect(testo).toContain('motivo: mfa_mancante');
    for (const vietato of ['203.0.113.77', 'abc-123', '@']) expect(testo).not.toContain(vietato);
  });

  it('deduplica per utente e motivo entro un’ora; motivo o utente diversi passano; scaduta l’ora si riavvisa', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    const { chiamate, fetchFn } = finto();
    const n = creaNotificatore(logMuto, { telegram, fetchFn });
    const e = { motivo: 'login_owner' as const, sub: 'u1', nome: 'A', ruolo: 'owner', ip: '10.0.0.1' };
    n.accesso!(e);
    n.accesso!({ ...e, ip: '10.0.9.9' }); // stesso utente e motivo, anche da un'altra rete
    expect(chiamate).toHaveLength(1);
    n.accesso!({ ...e, motivo: 'mfa_mancante' });
    n.accesso!({ ...e, sub: 'u2' });
    expect(chiamate).toHaveLength(3);
    vi.advanceTimersByTime(59 * 60_000);
    n.accesso!(e);
    expect(chiamate).toHaveLength(3);
    vi.advanceTimersByTime(2 * 60_000);
    n.accesso!(e);
    expect(chiamate).toHaveLength(4);
  });

  it('tentativi ripetuti (senza utente): la deduplica vale per rete', () => {
    const { chiamate, fetchFn } = finto();
    const n = creaNotificatore(logMuto, { telegram, fetchFn });
    n.accesso!({ motivo: 'tentativi_ripetuti', ip: '198.51.100.5' });
    n.accesso!({ motivo: 'tentativi_ripetuti', ip: '198.51.100.200' });
    n.accesso!({ motivo: 'tentativi_ripetuti', ip: '192.0.2.1' });
    expect(chiamate).toHaveLength(2);
  });

  it('senza Telegram solo log; il token non finisce mai nel testo del messaggio', () => {
    const righe: unknown[] = [];
    const log = { ...(logMuto as object), warn: (...a: unknown[]) => void righe.push(a) } as never;
    const { chiamate, fetchFn } = finto();
    creaNotificatore(log, { fetchFn }).accesso!({ motivo: 'login_owner', sub: 'u1', nome: 'A', ruolo: 'owner', ip: '10.0.0.1' });
    expect(chiamate).toHaveLength(0);
    expect(righe).toHaveLength(1);
    expect(JSON.stringify(righe)).not.toContain('10.0.0.1');
    const { chiamate: c2, fetchFn: f2 } = finto();
    creaNotificatore(logMuto, { telegram, fetchFn: f2 }).accesso!({ motivo: 'login_owner', sub: 'u1', nome: 'A', ruolo: 'owner', ip: '10.0.0.1' });
    expect(c2[0]!.corpo.text).not.toContain(telegram.token);
  });

  it('un nome con righe a capo non può falsificare altre righe del messaggio', () => {
    const { chiamate, fetchFn } = finto();
    creaNotificatore(logMuto, { telegram, fetchFn }).accesso!({ motivo: 'login_owner', sub: 'u1', nome: 'X\nruolo: niente', ruolo: 'owner', ip: '10.0.0.1' });
    expect(chiamate[0]!.corpo.text.split('\n').filter((r) => r.startsWith('ruolo:'))).toEqual(['ruolo: owner']);
  });

  it('reteDi: /24 per IPv4 (anche IPv4 mappato), /48 per IPv6, "sconosciuta" altrimenti', () => {
    expect(reteDi('203.0.113.77')).toBe('203.0.113.0/24');
    expect(reteDi('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
    expect(reteDi('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(reteDi('2001:0db8:0000:0001:0000:0000:0000:0001')).toBe('2001:db8:0::/48');
    expect(reteDi('::1')).toBe('0:0:0::/48');
    expect(reteDi(undefined)).toBe('sconosciuta');
    expect(reteDi('non-un-ip')).toBe('sconosciuta');
  });
});

describe('conferma dell’accesso recente', () => {
  const sessione = (authTime?: number): Sessione => ({ sub: 'u', nome: 'U', email: null, ruoli: ['owner'], business: null, exp: 9_999_999_999, auth_time: authTime });
  const ORA_MS = Date.UTC(2026, 11, 3, 10, 0, 0);
  const ORA_S = ORA_MS / 1000;

  it('accesso entro 15 minuti: nessuna risposta (si prosegue)', () => {
    expect(richiediAccessoRecente(sessione(ORA_S - 10), 15, ORA_MS)).toBeUndefined();
    expect(richiediAccessoRecente(sessione(ORA_S - 15 * 60), 15, ORA_MS)).toBeUndefined();
  });

  it('accesso più vecchio: 401 con rifai_login e URL di login con riautenticazione', () => {
    const r = richiediAccessoRecente(sessione(ORA_S - 15 * 60 - 1), 15, ORA_MS)!;
    expect(r.stato).toBe(401);
    expect(r.corpo.rifai_login).toBe(true);
    expect(r.corpo.url_login).toBe(URL_RIAUTENTICAZIONE);
    expect(URL_RIAUTENTICAZIONE).toBe('/dashboard/login?riautentica=1');
  });

  it('i minuti sono parametrici (default 15); senza auth_time conta come non recente', () => {
    expect(richiediAccessoRecente(sessione(ORA_S - 20 * 60), 30, ORA_MS)).toBeUndefined();
    expect(richiediAccessoRecente(sessione(ORA_S - 20 * 60), undefined, ORA_MS)?.stato).toBe(401);
    expect(richiediAccessoRecente(sessione(undefined), 15, ORA_MS)?.corpo.rifai_login).toBe(true);
  });
});

describe('configurazione MFA', () => {
  const DASH = {
    KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
    KEYCLOAK_CLIENT_ID: 'gestione',
    KEYCLOAK_CLIENT_SECRET: 'segreto-di-prova',
    DASHBOARD_SESSION_SECRET: 's'.repeat(40),
    DASHBOARD_URL_BASE: 'https://gestione.example.org',
  };
  const cfg = (extra: Record<string, string> = {}) => caricaConfig({ ...ENV_TEST, ...DASH, ...extra }).dashboard!;

  it('default: acr "mfa" e metodi otp, hwk, swk, webauthn', () => {
    expect(cfg()).toMatchObject({ acrRichiesto: 'mfa', amrAmmessi: ['otp', 'hwk', 'swk', 'webauthn'] });
  });
  it('valori propri', () => {
    expect(cfg({ KEYCLOAK_ACR_RICHIESTO: 'gold', KEYCLOAK_AMR_AMMESSI: ' OTP , webauthn ' })).toMatchObject({ acrRichiesto: 'gold', amrAmmessi: ['otp', 'webauthn'] });
  });
  it('valore vuoto con Keycloak configurato: l’avvio fallisce (fail closed)', () => {
    expect(() => cfg({ KEYCLOAK_ACR_RICHIESTO: '' })).toThrow('KEYCLOAK_ACR_RICHIESTO');
    expect(() => cfg({ KEYCLOAK_ACR_RICHIESTO: '   ' })).toThrow('KEYCLOAK_ACR_RICHIESTO');
    expect(() => cfg({ KEYCLOAK_AMR_AMMESSI: '' })).toThrow('KEYCLOAK_AMR_AMMESSI');
    expect(() => cfg({ KEYCLOAK_AMR_AMMESSI: ' , ,' })).toThrow('KEYCLOAK_AMR_AMMESSI');
  });
  it('Keycloak non configurato: le due variabili non servono e non causano errori', () => {
    expect(caricaConfig({ ...ENV_TEST, KEYCLOAK_ACR_RICHIESTO: '' }).dashboard).toBeUndefined();
  });
});

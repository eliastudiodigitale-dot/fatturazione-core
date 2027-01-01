// Configurazione di CRM, ClickUp e dashboard: ciò che manca o è incoerente blocca l'avvio, niente "quasi attivo" in silenzio.
import { describe, expect, it } from 'vitest';
import { caricaConfig, riassuntoConfig } from '../src/config.js';
import { ENV_TEST } from './setup/env.js';

const cfg = (extra: Record<string, string | undefined> = {}) => caricaConfig({ ...ENV_TEST, ...extra });
const DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-di-prova',
  DASHBOARD_SESSION_SECRET: 's'.repeat(40),
  DASHBOARD_URL_BASE: 'https://gestione.example.org/',
};

describe('CRM con ClickUp', () => {
  it('attivo con ClickUp e la lista Clienti; gli id dei campi letti', () => {
    const c = cfg().crm!;
    expect(c).toEqual({
      clientiListId: 'lista-clienti',
      campiClienti: { email: 'cc-email', partitaIva: 'cc-piva', codiceFiscale: 'cc-cf', telefono: 'cc-tel', business: 'cc-business' },
    });
  });
  it('spento senza lista Clienti (anche con ClickUp configurato)', () => {
    expect(cfg({ CLICKUP_LIST_ID_CLIENTI: undefined }).crm).toBeUndefined();
  });
  it('le variabili dei backend ticket e della sincronizzazione CRM non sono più lette (S3-A, #72): nessun errore e nessun effetto', () => {
    const c = cfg({
      TICKET_FONTI: 'stripe:1201170000006998', TICKET_TOKEN_STRIPE: 'corto', TICKET_SYNC_MIN: '0', TICKET_BACKEND_URL_HEYCIAR: 'http://example.org',
      CRM_SYNC_CLIENTI_MIN: '1', CRM_CREA_CLIENTI: 'true', CRM_BUSINESS_ALIAS: 'reti', CRM_BUSINESS_PREDEFINITO: 'x',
    });
    expect(c).not.toHaveProperty('ticket');
    expect(Object.keys(c.crm!).sort()).toEqual(['campiClienti', 'clientiListId']);
  });
});

describe('ClickUp: limiti', () => {
  it('default 90 richieste al minuto, mai di più, e raffica 8; valori fuori misura: errore', () => {
    expect(cfg().clickup).toMatchObject({ rpm: 90, raffica: 20 });
    expect(() => cfg({ CLICKUP_RPM: '91' })).toThrow('CLICKUP_RPM');
    expect(cfg({ CLICKUP_RPM: '25' }).clickup!.rpm).toBe(25);
    expect(() => cfg({ CLICKUP_RPM: '0' })).toThrow('CLICKUP_RPM');
    expect(() => cfg({ CLICKUP_RAFFICA: '101' })).toThrow('CLICKUP_RAFFICA');
  });
});

describe('dashboard', () => {
  it('spenta se nessuna variabile è impostata', () => {
    expect(cfg().dashboard).toBeUndefined();
  });
  it('attiva con tutte le variabili; gli URL perdono la barra finale', () => {
    const d = cfg(DASH).dashboard!;
    expect(d).toMatchObject({ issuer: 'https://kc.example.org/realms/business', urlBase: 'https://gestione.example.org', clientId: 'gestione', claimBusiness: 'business' });
    expect(cfg({ ...DASH, KEYCLOAK_CLAIM_BUSINESS: 'attivita' }).dashboard!.claimBusiness).toBe('attivita');
  });
  it('a metà: errore che elenca i nomi (mai i valori)', () => {
    let msg = '';
    try {
      cfg({ ...DASH, KEYCLOAK_CLIENT_SECRET: undefined });
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('KEYCLOAK_CLIENT_SECRET');
    expect(msg).not.toContain('segreto-di-prova');
    expect(msg).not.toContain('s'.repeat(40));
  });
  it('segreto di sessione corto o URL non https: errore (http solo su localhost)', () => {
    expect(() => cfg({ ...DASH, DASHBOARD_SESSION_SECRET: 'corto' })).toThrow('troppo corto');
    expect(() => cfg({ ...DASH, DASHBOARD_URL_BASE: 'http://gestione.example.org' })).toThrow('https');
    expect(cfg({ ...DASH, DASHBOARD_URL_BASE: 'http://localhost:8080', KEYCLOAK_ISSUER: 'http://localhost:8180/realms/x' }).dashboard).toBeDefined();
  });
  it('il riassunto per i log non contiene segreti', () => {
    const testo = JSON.stringify(riassuntoConfig(cfg(DASH)));
    for (const v of [DASH.KEYCLOAK_CLIENT_SECRET, DASH.DASHBOARD_SESSION_SECRET, ENV_TEST.N8N_TOKEN!, ENV_TEST.OWNER_TOKEN!]) expect(testo).not.toContain(v);
    expect(JSON.parse(testo)).not.toHaveProperty('fonteTicket');
    expect(JSON.parse(testo)).toMatchObject({ dashboard: true, crm: { clienti: true } });
  });
});

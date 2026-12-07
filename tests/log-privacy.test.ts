// Privacy dei log (#59, #58 D12): niente query string (le ricerche contengono nomi ed email), IP ridotto a /24 o /48.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { urlPerRegistro } from '../src/app.js';
import { riconcilia } from '../src/riconciliazione.js';
import { SlaStore } from '../src/sla.js';
import type { GcApi } from '../src/gocardless.js';
import { creaNotificatore, dettagliAnonimi } from '../src/notifiche.js';
import { descriviErroreBackend, giroTicketRemoti } from '../src/ticket-ops.js';
import { ErroreBackend, type BackendTicket } from '../src/ticket-backend.js';
import { admin, costruisci, logCatturato, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

describe('urlPerRegistro', () => {
  it('toglie la query string e tiene solo i nomi dei parametri', () => {
    expect(urlPerRegistro('/dashboard/api/crm/cerca?q=mario.rossi%40esempio.it&business=reti')).toEqual({ url: '/dashboard/api/crm/cerca', parametri: ['q', 'business'] });
    expect(urlPerRegistro('/v1/documenti?stato=creato&stato=annullato&limite=5')).toEqual({ url: '/v1/documenti', parametri: ['stato', 'limite'] });
  });
  it('senza query lascia il percorso; toglie anche il frammento', () => {
    expect(urlPerRegistro('/healthz')).toEqual({ url: '/healthz' });
    expect(urlPerRegistro('/dashboard#mario@esempio.it')).toEqual({ url: '/dashboard' });
    expect(urlPerRegistro('/x?')).toEqual({ url: '/x' });
  });
  it('un nome di parametro che non sembra un nome (query senza "=") non viene registrato', () => {
    expect(urlPerRegistro('/x?mario@esempio.it')).toEqual({ url: '/x' });
    expect(urlPerRegistro('/x?Mario Rossi&q=1')).toEqual({ url: '/x', parametri: ['q'] });
  });
  it('le email nel percorso, scritte con "@" o con "%40" (anche nei parametri di percorso), non restano', () => {
    expect(urlPerRegistro('/x;a=mario@e.it')).toEqual({ url: '/x;[email]' });
    expect(urlPerRegistro('/x/mario%40e.it/dettaglio?q=1')).toEqual({ url: '/x/[email]/dettaglio', parametri: ['q'] });
    expect(urlPerRegistro('/x/mario%40e.it')).toEqual({ url: '/x/[email]' });
    expect(urlPerRegistro('/x/mario@e.it')).toEqual({ url: '/x/[email]' });
    expect(urlPerRegistro('/x/100%/y')).toEqual({ url: '/x/100%/y' });
    expect(urlPerRegistro('/x/a%40b%zz@e.it').url).not.toContain('@e.it');
  });
});

describe('log delle richieste', () => {
  it('?q=nome@esempio non lascia il valore nel log; l\'IPv4 è ridotto a /24', async () => {
    const { righe, logger } = logCatturato();
    const { app } = await costruisci({ pool, logger });
    const r = await app.inject({ method: 'GET', url: '/healthz?q=mario.rossi%40esempio.it&cliente=Rossi%20Srl', remoteAddress: '203.0.113.77' });
    expect(r.statusCode).toBe(200);
    await app.close();
    const log = righe.join('');
    expect(log).toContain('"url":"/healthz"');
    expect(log).toContain('"parametri":["q","cliente"]');
    for (const vietato of ['mario', 'esempio', 'Rossi', '%40', '203.0.113.77']) expect(log).not.toContain(vietato);
    expect(log).toContain('"remoteAddress":"203.0.113.0/24"');
  });

  it('l\'IPv6 è ridotto a /48', async () => {
    const { righe, logger } = logCatturato();
    const { app } = await costruisci({ pool, logger });
    await app.inject({ method: 'GET', url: '/healthz', remoteAddress: '2001:db8:abcd:1234:5678:9abc:def0:1234' });
    await app.close();
    const log = righe.join('');
    expect(log).toContain('"remoteAddress":"2001:db8:abcd::/48"');
    expect(log).not.toContain('5678');
  });

  it('anche una richiesta rifiutata (query non valida) non lascia la query nel log', async () => {
    const { righe, logger } = logCatturato();
    const { app } = await costruisci({ pool, logger });
    const r = await app.inject({ method: 'GET', url: '/v1/documenti?q=anna.verdi%40esempio.it', remoteAddress: '198.51.100.9' });
    expect(r.statusCode).toBe(400);
    await app.close();
    const log = righe.join('');
    expect(log).not.toContain('anna');
    expect(log).not.toContain('198.51.100.9');
  });
});

describe('avvisi di anomalia (#59)', () => {
  it('una chiave non ammessa non arriva né nel log né a Telegram; le email sono tolte dai testi ammessi', async () => {
    const { righe, logger } = logCatturato();
    const inviati: string[] = [];
    const fetchFn = (async (_url: unknown, init?: { body?: string }) => {
      inviati.push(String(init?.body));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const { app } = await costruisci({ pool, logger });
    const n = creaNotificatore(app.log, { telegram: { token: 'T'.repeat(20), chatId: '1' }, fetchFn });
    n.anomalia('prova', { ref: 'dashboard|1|fattura', nome: 'Mario Rossi', cliente: 'Rossi Srl', email: 'mario@esempio.it', errore: 'risposta di mario.rossi@esempio.it non valida', clientiInCache: 7 });
    await new Promise((r) => setTimeout(r, 20));
    const log = righe.join('');
    const telegram = inviati.join('');
    for (const vietato of ['Mario', 'Rossi', 'mario', 'esempio.it']) {
      expect(log, `log: ${vietato}`).not.toContain(vietato);
      expect(telegram, `telegram: ${vietato}`).not.toContain(vietato);
    }
    expect(log).toContain('dashboard|1|fattura');
    expect(log).toContain('"nome":"[omesso]"');
    expect(log).toContain('"clientiInCache":7');
    expect(telegram).toContain('nome: [omesso]');
    expect(telegram).toContain('[email]');
    await app.close();
  });

  it('dettagliAnonimi: numeri, booleani e null passano; stringhe solo se la chiave è ammessa', () => {
    expect(dettagliAnonimi({ numero: 9, ok: true, x: null, y: 'testo', business: 'heyciar.it' })).toEqual({ numero: 9, ok: true, x: null, y: '[omesso]', business: 'heyciar.it' });
  });
});

describe('errori del backend ticket (#59)', () => {
  it('descriviErroreBackend tiene lo status, toglie le email e tronca a 120 caratteri', () => {
    const s = descriviErroreBackend(new ErroreBackend(500, `il cliente mario.rossi@esempio.it ha scritto ${'x'.repeat(300)}`));
    expect(s.startsWith('HTTP 500: ')).toBe(true);
    expect(s).not.toContain('mario');
    expect(s.length).toBeLessThanOrEqual('HTTP 500: '.length + 120);
    expect(descriviErroreBackend(new Error('a@b.it'))).toBe('[email]');
  });
});

describe('whitelist degli avvisi: rinomine, troncamento e riconciliazione (#59)', () => {
  it('oggetto e motivo non sono più ammessi; id_oggetto e causa sì', () => {
    expect(dettagliAnonimi({ oggetto: 'Mario Rossi Srl', motivo: 'Mario Rossi', id_oggetto: 'in_123', causa: 'DB non raggiungibile' })).toEqual({
      oggetto: '[omesso]',
      motivo: '[omesso]',
      id_oggetto: 'in_123',
      causa: 'DB non raggiungibile',
    });
  });

  it('un testo ammesso con un nome proprio e un\'email lunga è troncato a 120 caratteri e senza email né caratteri di controllo', () => {
    const lungo = `Mario Rossi ha scritto a mario.rossi@esempio.it\n\tcosì ${'x'.repeat(300)}`;
    const { errore } = dettagliAnonimi({ errore: lungo }) as { errore: string };
    expect(errore.length).toBeLessThanOrEqual(120);
    expect(errore).not.toContain('@');
    expect(errore).not.toContain('mario.rossi');
    expect(errore).not.toMatch(/[\n\t]/);
    expect(errore).toContain('[email]');
    // un indirizzo a cavallo del limite non resta a metà
    const bordo = dettagliAnonimi({ errore: `${'y'.repeat(115)} mario@esempio.it` }) as { errore: string };
    expect(bordo.errore).not.toContain('@');
    expect(bordo.errore).not.toContain('mario');
  });

  it('errori (array) si pulisce elemento per elemento', () => {
    const r = dettagliAnonimi({ errori: ['clickup: x@y.it', 'z'.repeat(500)] }) as { errori: string };
    const [a, b] = r.errori.split(' | ');
    expect(a).toBe('clickup: [email]');
    expect(b!.length).toBe(120);
  });

  it('avviso della riconciliazione: gli errori restano visibili, ma senza email e al massimo 120 caratteri', async () => {
    const { righe, logger } = logCatturato();
    const { app } = await costruisci({ pool, logger });
    const inviati: string[] = [];
    const fetchFn = (async (_u: unknown, init?: { body?: string }) => {
      inviati.push(String(init?.body));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const notif = creaNotificatore(app.log, { telegram: { token: 'T'.repeat(20), chatId: '1' }, fetchFn });
    const api = { pagamentiPerStato: async () => { throw new Error('GoCardless ha rifiutato cliente.finto@esempio.it'); } } as unknown as GcApi;
    const r = await riconcilia({ pool, notif, log: logMuto, riservatoMaxOre: 24, gc: { api, trigger: 'paid_out', tipo: 'fattura', eventi: {} as never } });
    expect(r.errori).toHaveLength(1);
    await new Promise((res) => setTimeout(res, 20));
    await app.close();
    const log = righe.join('');
    const telegram = inviati.join('');
    expect(telegram).toContain('errori: gocardless: GoCardless ha rifiutato [email]');
    expect(log).toContain('gocardless: GoCardless ha rifiutato [email]');
    for (const t of [log, telegram]) {
      expect(t).not.toContain('cliente.finto');
      expect(t).not.toContain('esempio.it');
    }
  });
});

describe('giroTicketRemoti con un backend che fallisce (#59)', () => {
  it('l\'avviso e crm_sync.ultimo_errore non contengono email né più di 120 caratteri di testo', async () => {
    const backend = {
      elenca: async () => {
        throw new ErroreBackend(502, `il cliente anna.verdi@esempio.it ha segnalato ${'molto '.repeat(60)}`);
      },
    } as unknown as BackendTicket;
    const lista: { codice: string; dettagli: Record<string, unknown> }[] = [];
    const notif = { anomalia: (codice: string, dettagli: Record<string, unknown>) => void lista.push({ codice, dettagli }) };
    const { cfg } = await costruisci({ pool });
    const d = { pool, cfg, sla: new SlaStore(pool), backends: { heyciar: backend }, notif: notif as never };
    const r = (await giroTicketRemoti(d)) as Record<string, { errore: string }>;
    const errore = r.heyciar!.errore;
    expect(errore.startsWith('HTTP 502: ')).toBe(true);
    expect(errore.length).toBeLessThanOrEqual('HTTP 502: '.length + 120);
    expect(errore).not.toContain('anna.verdi');
    expect(errore).not.toContain('@');
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ codice: 'ticket_backend_non_risponde', dettagli: { fonte: 'heyciar', errore } });
    const salvato = (await admin.query<{ ultimo_errore: string }>(`SELECT ultimo_errore FROM crm_sync WHERE nome = 'ticket:heyciar'`)).rows[0]!.ultimo_errore;
    expect(salvato).toBe(errore);
    expect(salvato).not.toContain('@');
  });
});

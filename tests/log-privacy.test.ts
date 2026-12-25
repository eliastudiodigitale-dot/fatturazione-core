// Privacy dei log (#59, #58 D12): niente query string (le ricerche contengono nomi ed email), IP ridotto a /24 o /48.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { urlPerRegistro } from '../src/app.js';
import { riconcilia } from '../src/riconciliazione.js';
import type { GcApi } from '../src/gocardless.js';
import { creaNotificatore, dettagliAnonimi } from '../src/notifiche.js';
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
    // Via i campi numerici variabili del logger (ora, processo, durata, porta): possono contenere 5678 per caso.
    expect(log.replace(/"(time|pid|responseTime|remotePort)":[\d.]+/g, '')).not.toContain('5678');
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
    n.anomalia('contatore', { ref: 'dashboard|1|fattura', nome: 'Mario Rossi', cliente: 'Rossi Srl', email: 'mario@esempio.it', errore: 'risposta di mario.rossi@esempio.it non valida', clientiInCache: 7 });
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
    // 'riconciliazione' non è critico (#102): niente Telegram, l'avviso sta nel log (e nel portale).
    expect(telegram).toBe('');
    expect(log).toContain('gocardless: GoCardless ha rifiutato [email]');
    for (const t of [log, telegram]) {
      expect(t).not.toContain('cliente.finto');
      expect(t).not.toContain('esempio.it');
    }
  });
});

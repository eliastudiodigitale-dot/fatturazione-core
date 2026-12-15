// Invio email con l'API HTTP di Brevo (#106): forma della richiesta, errori mappati senza valori, timeout, niente dati nei log. Fetch finto: nessuna rete.
// Tutti i valori sono di PROVA.
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { ErroreEmail, URL_BREVO_INVIO, codiceDaStato, corpoBrevo, creaClienteEmail, creaClienteEmailFinto, inviaEmail, validaMessaggio, type MessaggioEmail } from '../src/email-brevo.js';
import { catalogoVariabili, validaValore } from '../src/config-store.js';
import { admin, cfgTest, logCatturato } from './helpers.js';

afterAll(async () => {
  await admin.end();
});

const CHIAVE = 'xkeysib-CHIAVE-DI-PROVA-0123456789abcdef';
const DESTINATARIO = 'mario.rossi@cliente-esempio.test';
const COPIA = 'amministrazione@studio-esempio.test';
const MITTENTE = 'documenti@studio-esempio.test';
const PDF = Buffer.from('%PDF-1.4 contenuto di prova NON-NEI-LOG').toString('base64');

const messaggio = (extra: Partial<MessaggioEmail> = {}): MessaggioEmail => ({
  mittente: { email: MITTENTE, nome: 'Studio di prova' },
  a: [{ email: DESTINATARIO }],
  bcc: [{ email: COPIA }],
  oggetto: 'Hai una nuova fattura proforma 05/2026',
  html: '<p>Buongiorno CORPO-SEGRETO-HTML</p>',
  testo: 'Buongiorno CORPO-SEGRETO-TESTO',
  allegati: [{ nome: 'Proforma-05-2026.pdf', base64: PDF }],
  ...extra,
});

interface Chiamata {
  url: string;
  init: RequestInit;
}
function fetchFinto(risposta: () => Response | Promise<Response>) {
  const chiamate: Chiamata[] = [];
  const f = ((url: string | URL, init?: RequestInit) => {
    chiamate.push({ url: String(url), init: init ?? {} });
    return Promise.resolve(risposta());
  }) as unknown as typeof fetch;
  return { f, chiamate };
}
const ok = () => new Response(JSON.stringify({ messageId: '<202612150900.1234@smtp-relay.example>' }), { status: 201, headers: { 'content-type': 'application/json' } });

describe('inviaEmail: forma della richiesta', () => {
  it('POST all’indirizzo di Brevo con la chiave nell’intestazione api-key, nessun reindirizzamento seguito', async () => {
    const fx = fetchFinto(ok);
    const r = await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: fx.f });
    expect(r).toEqual({ idMessaggio: '<202612150900.1234@smtp-relay.example>' });
    expect(fx.chiamate).toHaveLength(1);
    const { url, init } = fx.chiamate[0]!;
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(url).toBe(URL_BREVO_INVIO);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('manual');
    const h = init.headers as Record<string, string>;
    expect(h['api-key']).toBe(CHIAVE);
    expect(h['content-type']).toBe('application/json');
    expect(url).not.toContain(CHIAVE);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('corpo: mittente, destinatario, bcc, oggetto esatto, html, testo e allegato in base64', async () => {
    const fx = fetchFinto(ok);
    await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: fx.f });
    const corpo = JSON.parse(fx.chiamate[0]!.init.body as string) as Record<string, unknown>;
    expect(corpo).toEqual({
      sender: { email: MITTENTE, name: 'Studio di prova' },
      to: [{ email: DESTINATARIO }],
      bcc: [{ email: COPIA }],
      subject: 'Hai una nuova fattura proforma 05/2026',
      htmlContent: '<p>Buongiorno CORPO-SEGRETO-HTML</p>',
      textContent: 'Buongiorno CORPO-SEGRETO-TESTO',
      attachment: [{ name: 'Proforma-05-2026.pdf', content: PDF }],
    });
    expect(Buffer.from((corpo.attachment as { content: string }[])[0]!.content, 'base64').toString()).toContain('%PDF-1.4');
  });

  it('senza bcc, testo e allegati le chiavi non compaiono; nessuna intestazione o metadato inventato', () => {
    const c = corpoBrevo(messaggio({ bcc: undefined, testo: undefined, allegati: undefined }));
    expect(Object.keys(c).sort()).toEqual(['htmlContent', 'sender', 'subject', 'to']);
    expect(corpoBrevo(messaggio({ bcc: [], allegati: [], testo: '' }))).not.toHaveProperty('bcc');
    const piena = corpoBrevo(messaggio());
    for (const vietata of ['headers', 'params', 'tags', 'templateId', 'replyTo']) expect(piena).not.toHaveProperty(vietata);
  });

  it('una risposta 2xx senza corpo valido conta come inviata, senza id', async () => {
    const r = await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: fetchFinto(() => new Response('non json', { status: 201 })).f });
    expect(r).toEqual({});
  });

  it('il cliente creato con creaClienteEmail passa chiave e fetch', async () => {
    const fx = fetchFinto(ok);
    const cliente = creaClienteEmail({ apiKey: CHIAVE, fetchFn: fx.f });
    await cliente.inviaEmail(messaggio());
    expect(fx.chiamate).toHaveLength(1);
  });
});

describe('inviaEmail: validazione (fail closed, nessuna richiesta)', () => {
  const casi: [string, Partial<MessaggioEmail>][] = [
    ['destinatario non valido', { a: [{ email: 'non-un-indirizzo' }] }],
    ['nessun destinatario', { a: [] }],
    ['indirizzo con virgola (due indirizzi in uno)', { a: [{ email: 'a@b.test,c@d.test' }] }],
    ['bcc non valido', { bcc: [{ email: 'x y@z.test' }] }],
    ['mittente non valido', { mittente: { email: 'senza-chiocciola' } }],
    ['oggetto con a capo (iniezione di intestazioni)', { oggetto: 'Ciao\r\nBcc: spia@esempio.test' }],
    ['oggetto vuoto', { oggetto: '   ' }],
    ['html vuoto', { html: '  ' }],
    ['nome allegato con percorso', { allegati: [{ nome: '../x.pdf', base64: PDF }] }],
    ['allegato non base64', { allegati: [{ nome: 'a.pdf', base64: 'non è base64!' }] }],
    ['allegato vuoto', { allegati: [{ nome: 'a.pdf', base64: '' }] }],
    ['troppi destinatari', { a: Array.from({ length: 11 }, (_, i) => ({ email: `u${i}@b.test` })) }],
  ];
  for (const [nome, extra] of casi)
    it(nome, async () => {
      const fx = fetchFinto(ok);
      const e = await inviaEmail(messaggio(extra), { apiKey: CHIAVE, fetchFn: fx.f }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ErroreEmail);
      expect((e as ErroreEmail).codice).toBe('dati_non_validi');
      expect((e as ErroreEmail).riprovabile).toBe(false);
      expect(fx.chiamate).toHaveLength(0);
      // il messaggio dell'errore non cita i valori
      for (const v of [DESTINATARIO, 'spia@esempio.test', 'non-un-indirizzo']) expect((e as Error).message).not.toContain(v);
    });

  it('chiave vuota: nessuna richiesta', async () => {
    const fx = fetchFinto(ok);
    await expect(inviaEmail(messaggio(), { apiKey: '  ', fetchFn: fx.f })).rejects.toMatchObject({ codice: 'chiave_errata' });
    expect(fx.chiamate).toHaveLength(0);
  });

  it('un messaggio valido non lancia', () => {
    expect(() => validaMessaggio(messaggio())).not.toThrow();
  });
});

describe('inviaEmail: errori mappati senza valori', () => {
  const CORPO_ERRORE = JSON.stringify({ code: 'invalid_parameter', message: `Invalid email ${DESTINATARIO} ${CHIAVE} CORPO-SEGRETO-HTML` });
  const casi: [number, string, boolean][] = [
    [401, 'chiave_errata', false],
    [403, 'chiave_errata', false],
    [400, 'rifiutata', false],
    [422, 'rifiutata', false],
    [429, 'troppe_richieste', true],
    [500, 'servizio_non_disponibile', true],
    [503, 'servizio_non_disponibile', true],
    [302, 'risposta_inattesa', false],
    [418, 'risposta_inattesa', false],
  ];
  for (const [stato, codice, riprovabile] of casi)
    it(`HTTP ${stato} diventa ${codice}`, async () => {
      const fx = fetchFinto(() => new Response(CORPO_ERRORE, { status: stato }));
      const e = (await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: fx.f }).catch((x: unknown) => x)) as ErroreEmail;
      expect(e).toBeInstanceOf(ErroreEmail);
      expect(e).toMatchObject({ codice, status: stato, riprovabile });
      // né il messaggio né l'errore serializzato contengono indirizzi, chiave o corpo della risposta
      const visto = `${e.message} ${JSON.stringify(e)} ${String(e.stack?.split('\n')[0])}`;
      for (const v of [DESTINATARIO, CHIAVE, 'CORPO-SEGRETO-HTML', 'invalid_parameter']) expect(visto).not.toContain(v);
    });

  it('codiceDaStato è coerente', () => {
    expect(codiceDaStato(401)).toBe('chiave_errata');
    expect(codiceDaStato(504)).toBe('servizio_non_disponibile');
  });

  it('rete giù: non_raggiungibile (riprovabile), il messaggio dell’errore di rete non viene riportato', async () => {
    const f = (() => Promise.reject(new TypeError(`fetch failed: ${DESTINATARIO} ${CHIAVE}`))) as unknown as typeof fetch;
    const e = (await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: f }).catch((x: unknown) => x)) as ErroreEmail;
    expect(e).toMatchObject({ codice: 'non_raggiungibile', riprovabile: true });
    expect(`${e.message} ${JSON.stringify(e)}`).not.toContain(DESTINATARIO);
    expect(`${e.message} ${JSON.stringify(e)}`).not.toContain(CHIAVE);
  });

  it('tempo massimo: dopo timeoutMs la richiesta è interrotta e l’errore è tempo_scaduto (riprovabile)', async () => {
    let interrotta = false;
    const f = ((_u: string, init?: RequestInit) =>
      new Promise((_ok, no) =>
        init?.signal?.addEventListener('abort', () => {
          interrotta = true;
          no(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
        }),
      )) as unknown as typeof fetch;
    const t0 = Date.now();
    const e = (await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: f, timeoutMs: 40 }).catch((x: unknown) => x)) as ErroreEmail;
    expect(e).toMatchObject({ codice: 'tempo_scaduto', riprovabile: true });
    expect(interrotta).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('inviaEmail: niente indirizzi, corpo o allegati nei log', () => {
  it('invio riuscito e invio fallito: il log ha solo evento, codice e numeri', async () => {
    const { righe, logger } = logCatturato();
    const app = Fastify({ logger });
    await app.ready();
    await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: fetchFinto(ok).f, log: app.log });
    for (const stato of [400, 401, 429, 503]) await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: fetchFinto(() => new Response(`{"message":"${DESTINATARIO}"}`, { status: stato })).f, log: app.log }).catch(() => undefined);
    await inviaEmail(messaggio(), { apiKey: CHIAVE, fetchFn: (() => Promise.reject(new TypeError(DESTINATARIO))) as unknown as typeof fetch, log: app.log }).catch(() => undefined);
    await app.close();
    const log = righe.join('');
    expect(log).toContain('"evento":"email_inviata"');
    expect(log).toContain('"evento":"email_non_inviata"');
    expect(log).toContain('"codice":"chiave_errata"');
    expect(log).toContain('"destinatari":1');
    expect(log).toContain('"allegati":1');
    for (const vietato of [DESTINATARIO, 'mario.rossi', COPIA, 'studio-esempio', MITTENTE, CHIAVE, 'xkeysib', 'CORPO-SEGRETO', 'Buongiorno', 'proforma 05/2026', PDF, 'Proforma-05-2026.pdf', 'JVBER', 'NON-NEI-LOG']) expect(log, vietato).not.toContain(vietato);
  });
});

describe('trasporto finto', () => {
  it('conserva copie dei messaggi, non apre connessioni e valida come il vero', async () => {
    const finto = creaClienteEmailFinto();
    const m = messaggio();
    const r = await finto.inviaEmail(m);
    m.oggetto = 'modificato dopo';
    expect(r.idMessaggio).toMatch(/^finto-/);
    expect(finto.inviate).toHaveLength(1);
    expect(finto.inviate[0]!.oggetto).toBe('Hai una nuova fattura proforma 05/2026');
    await expect(finto.inviaEmail(messaggio({ a: [{ email: 'no' }] }))).rejects.toMatchObject({ codice: 'dati_non_validi' });
    expect(finto.inviate).toHaveLength(1);
  });

  it('fallisci: il prossimo invio fallisce col codice dato; con sempre resta guasto', async () => {
    const finto = creaClienteEmailFinto();
    finto.fallisci('troppe_richieste');
    await expect(finto.inviaEmail(messaggio())).rejects.toMatchObject({ codice: 'troppe_richieste', riprovabile: true });
    await expect(finto.inviaEmail(messaggio())).resolves.toBeTruthy();
    finto.fallisci('chiave_errata', { sempre: true });
    await expect(finto.inviaEmail(messaggio())).rejects.toMatchObject({ codice: 'chiave_errata' });
    await expect(finto.inviaEmail(messaggio())).rejects.toMatchObject({ codice: 'chiave_errata' });
    expect(finto.inviate).toHaveLength(1);
  });
});

describe('configurazione e Variabili', () => {
  it('cfg.email esiste solo con BREVO_API_KEY; mittente e bcc facoltativi', () => {
    expect(cfgTest().email).toBeUndefined();
    expect(cfgTest({ BREVO_API_KEY: CHIAVE }).email).toEqual({ apiKey: CHIAVE, mittente: undefined, bccAmministrazione: undefined });
    expect(cfgTest({ BREVO_API_KEY: CHIAVE, EMAIL_MITTENTE: MITTENTE, EMAIL_BCC_AMMINISTRAZIONE: COPIA }).email).toEqual({ apiKey: CHIAVE, mittente: MITTENTE, bccAmministrazione: COPIA });
  });
  it('un indirizzo non valido blocca la configurazione e l’errore cita il nome, mai il valore', () => {
    expect(() => cfgTest({ BREVO_API_KEY: CHIAVE, EMAIL_MITTENTE: 'non-valido-VALORE-X' })).toThrow(/EMAIL_MITTENTE/);
    expect(() => cfgTest({ BREVO_API_KEY: CHIAVE, EMAIL_BCC_AMMINISTRAZIONE: 'a@b.test, c@d.test' })).toThrow(/EMAIL_BCC_AMMINISTRAZIONE/);
    try {
      cfgTest({ BREVO_API_KEY: CHIAVE, EMAIL_MITTENTE: 'non-valido-VALORE-X' });
    } catch (e) {
      expect((e as Error).message).not.toContain('VALORE-X');
    }
  });
  it('nel catalogo: BREVO_API_KEY è un segreto, gli indirizzi sono testi validati', () => {
    const cat = catalogoVariabili();
    const v = (k: string) => cat.find((x) => x.chiave === k)!;
    expect(v('BREVO_API_KEY')).toMatchObject({ segreto: true, gruppo: 'Email (Brevo)' });
    expect(v('EMAIL_MITTENTE')).toMatchObject({ segreto: false, tipo: 'testo' });
    expect(v('EMAIL_BCC_AMMINISTRAZIONE')).toMatchObject({ segreto: false, tipo: 'testo' });
    expect(validaValore(v('EMAIL_MITTENTE'), MITTENTE)).toBe(MITTENTE);
    expect(() => validaValore(v('EMAIL_MITTENTE'), 'no')).toThrow();
    expect(() => validaValore(v('BREVO_API_KEY'), 'corta')).toThrow();
  });
});

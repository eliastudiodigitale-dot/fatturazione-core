// Flusso proforme P3 (#110): pezzi piccoli: client Gotenberg, GOTENBERG_URL (config), controllo degli indirizzi interni nel catalogo delle Variabili, lock per documento, archivio in RAM con voci di forma libera.
import { afterAll, describe, expect, it } from 'vitest';
import { caricaConfig, controlloUrlInterno, GOTENBERG_URL_DEFAULT } from '../src/config.js';
import { catalogoVariabili, validaValore } from '../src/config-store.js';
import { ErroreGotenberg, creaGotenberg } from '../src/gotenberg.js';
import { conLockDocumento, provaLockDocumento } from '../src/lock-documento.js';
import { ArchivioTransito } from '../src/transito.js';
import { ENV_TEST } from './setup/env.js';
import { admin, poolApp } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});

describe('client Gotenberg', () => {
  const PDF = Buffer.from('%PDF-1.7 finto');
  it('manda index.html nel campo files e preferCssPageSize, e restituisce il PDF', async () => {
    let visto: { url: string; metodo?: string; file?: string; nome?: string; prefer?: string } = { url: '' };
    const fetchFn = (async (url: string, init: { method: string; body: FormData }) => {
      const f = init.body.get('files') as File;
      visto = { url, metodo: init.method, file: await f.text(), nome: f.name, prefer: String(init.body.get('preferCssPageSize')) };
      return new Response(PDF, { status: 200 });
    }) as unknown as typeof fetch;
    const pdf = await creaGotenberg({ url: 'http://gotenberg:3000', fetchFn })('<html>x</html>');
    expect(pdf.equals(PDF)).toBe(true);
    expect(visto).toEqual({ url: 'http://gotenberg:3000/forms/chromium/convert/html', metodo: 'POST', file: '<html>x</html>', nome: 'index.html', prefer: 'true' });
  });
  it('errore di rete, risposta di errore o risposta che non è un PDF: ErroreGotenberg con il solo motivo, mai il contenuto', async () => {
    const prova = async (fetchFn: typeof fetch) => creaGotenberg({ url: 'http://gotenberg:3000', fetchFn })('<p>DATI-RISERVATI</p>').catch((e: unknown) => e);
    const rete = await prova((async () => { throw new Error('ECONNREFUSED DATI-RISERVATI'); }) as unknown as typeof fetch);
    expect(rete).toBeInstanceOf(ErroreGotenberg);
    expect((rete as ErroreGotenberg).motivo).toBe('rete');
    expect((rete as Error).message).not.toContain('DATI-RISERVATI');
    const rifiutato = await prova((async () => new Response('DATI-RISERVATI', { status: 500 })) as unknown as typeof fetch);
    expect((rifiutato as ErroreGotenberg).motivo).toBe('rifiutato');
    expect((rifiutato as Error).message).not.toContain('DATI-RISERVATI');
    const nonPdf = await prova((async () => new Response('<html>no</html>', { status: 200 })) as unknown as typeof fetch);
    expect((nonPdf as ErroreGotenberg).motivo).toBe('risposta_non_valida');
  });
  it('pronto(): blocca solo se non risponde o Chromium è giù', async () => {
    const pronto = (risposta: () => Response) => creaGotenberg({ url: 'http://gotenberg:3000', fetchFn: (async () => risposta()) as unknown as typeof fetch }).pronto();
    const salute = (chromium: string, stato: number) => () => Response.json({ details: { chromium: { status: chromium }, libreoffice: { status: 'down' } } }, { status: stato });
    await expect(pronto(salute('up', 503))).resolves.toBeUndefined();
    await expect(pronto(() => new Response('Not Found', { status: 404 }))).resolves.toBeUndefined();
    await expect(pronto(() => new Response('', { status: 503 }))).resolves.toBeUndefined();
    await expect(pronto(() => Response.json(null))).resolves.toBeUndefined();
    await expect(pronto(salute('down', 503))).rejects.toMatchObject({ motivo: 'rifiutato' });
    await expect(pronto(() => { throw new TypeError('rete'); })).rejects.toMatchObject({ motivo: 'rete' });
  });
  it('non segue i redirect (redirect: error)', async () => {
    let visto: unknown;
    const fetchFn = (async (_u: string, init: { redirect?: string }) => {
      visto = init.redirect;
      return new Response(PDF, { status: 200 });
    }) as unknown as typeof fetch;
    await creaGotenberg({ url: 'http://gotenberg:3000', fetchFn })('x');
    expect(visto).toBe('error');
    const rotto = (async () => { throw new TypeError('redirect mode is set to error'); }) as unknown as typeof fetch;
    const e = await creaGotenberg({ url: 'http://gotenberg:3000', fetchFn: rotto })('x').catch((x: unknown) => x);
    expect((e as ErroreGotenberg).motivo).toBe('rete');
  });
  it('dimensione dichiarata oltre 20 MB: rifiutata subito senza leggere il corpo; senza dichiarazione si legge a blocchi e ci si ferma al tetto', async () => {
    let letti = 0;
    const corpoGrande = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          letti++;
          c.enqueue(new Uint8Array(5 * 1024 * 1024).fill(0x25));
          if (letti > 100) c.close();
        },
      });
    const dichiarata = (async () => new Response(corpoGrande(), { status: 200, headers: { 'content-length': String(25 * 1024 * 1024) } })) as unknown as typeof fetch;
    const a = await creaGotenberg({ url: 'http://gotenberg:3000', fetchFn: dichiarata })('x').catch((x: unknown) => x);
    expect((a as ErroreGotenberg).motivo).toBe('risposta_non_valida');
    expect(letti).toBeLessThanOrEqual(1); // al massimo il primo blocco già pronto, non il corpo
    letti = 0;
    const senza = (async () => new Response(corpoGrande(), { status: 200 })) as unknown as typeof fetch;
    const b = await creaGotenberg({ url: 'http://gotenberg:3000', fetchFn: senza })('x').catch((x: unknown) => x);
    expect((b as ErroreGotenberg).motivo).toBe('risposta_non_valida');
    expect(letti).toBeLessThan(10); // 4 blocchi da 5 MB superano il tetto di 20 MB: si ferma lì (più la lettura anticipata)
  });
  it('un timeout è un errore di rete', async () => {
    const fetchFn = ((_u: string, init: { signal: AbortSignal }) => new Promise((_ok, no) => init.signal.addEventListener('abort', () => no(new Error('abort'))))) as unknown as typeof fetch;
    const e = await creaGotenberg({ url: 'http://gotenberg:3000', fetchFn, timeoutMs: 20 })('x').catch((x: unknown) => x);
    expect((e as ErroreGotenberg).motivo).toBe('rete');
  });
});

describe('GOTENBERG_URL', () => {
  it('di default http://gotenberg:3000; accetta solo indirizzi interni, senza credenziali né percorso', () => {
    expect(caricaConfig(ENV_TEST).proforme.gotenbergUrl).toBe(GOTENBERG_URL_DEFAULT);
    expect(caricaConfig({ ...ENV_TEST, GOTENBERG_URL: 'http://gotenberg.platform.svc.cluster.local:3000/' }).proforme.gotenbergUrl).toBe('http://gotenberg.platform.svc.cluster.local:3000');
    for (const ok of ['http://gotenberg:3000', 'https://gotenberg', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://g.platform.svc:3000']) expect(controlloUrlInterno(ok), ok).toBeUndefined();
    for (const no of ['ftp://gotenberg', 'http://gotenberg.example.org', 'http://8.8.8.8:3000', 'http://10.0.0.5:3000', 'http://u:p@gotenberg:3000', 'http://gotenberg:3000/percorso', 'http://gotenberg:3000/?a=1', 'gotenberg:3000', ''])
      expect(controlloUrlInterno(no), no).toBeDefined();
  });
  it('un valore non valido non è citato nell’errore di avvio', () => {
    expect(() => caricaConfig({ ...ENV_TEST, GOTENBERG_URL: 'http://esterno.example.org/SEGRETO' })).toThrow(/GOTENBERG_URL/);
    try {
      caricaConfig({ ...ENV_TEST, GOTENBERG_URL: 'http://esterno.example.org/SEGRETO' });
    } catch (e) {
      expect((e as Error).message).not.toContain('SEGRETO');
      expect((e as Error).message).not.toContain('esterno.example.org');
    }
  });
  it('non è più nel catalogo delle Variabili (#215); lo stesso controllo resta sull’altro indirizzo interno', () => {
    expect(catalogoVariabili().some((x) => x.chiave === 'GOTENBERG_URL')).toBe(false);
    const v = catalogoVariabili().find((x) => x.chiave === 'KEYCLOAK_EVENTI_URL')!;
    expect(v).toMatchObject({ segreto: false });
    expect(validaValore(v, 'http://gotenberg:3000')).toBe('http://gotenberg:3000');
    expect(() => validaValore(v, 'http://esterno.example.org')).toThrow();
  });
});

describe('lock per documento', () => {
  it('provaLockDocumento: il secondo non lo prende finché il primo non rilascia; ref diversi non si escludono', async () => {
    const a = await provaLockDocumento(pool, 'ref-lock-1');
    expect(a).toBeDefined();
    expect(await provaLockDocumento(pool, 'ref-lock-1')).toBeUndefined();
    const altro = await provaLockDocumento(pool, 'ref-lock-2');
    expect(altro).toBeDefined();
    await altro!.rilascia();
    await a!.rilascia();
    const di_nuovo = await provaLockDocumento(pool, 'ref-lock-1');
    expect(di_nuovo).toBeDefined();
    await di_nuovo!.rilascia();
  });
  it('conLockDocumento mette in fila le richieste dello stesso ref (una alla volta) e rilascia anche se fallisce', async () => {
    let dentro = 0;
    let massimo = 0;
    const lavoro = (fallisci: boolean) => conLockDocumento(pool, 'ref-lock-3', async () => {
      dentro++;
      massimo = Math.max(massimo, dentro);
      await new Promise((r) => setTimeout(r, 15));
      dentro--;
      if (fallisci) throw new Error('boom');
      return 'ok';
    });
    const r = await Promise.allSettled([lavoro(false), lavoro(true), lavoro(false), lavoro(false)]);
    expect(massimo).toBe(1);
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
    const libero = await provaLockDocumento(pool, 'ref-lock-3');
    expect(libero).toBeDefined();
    await libero!.rilascia();
  });
  it('se il lock è di un altro lavoro: 409 documento_in_lavorazione', async () => {
    const preso = await provaLockDocumento(pool, 'ref-lock-4');
    await expect(conLockDocumento(pool, 'ref-lock-4', async () => 'x')).rejects.toMatchObject({ codice: 409, extra: { codice: 'documento_in_lavorazione' } });
    await preso!.rilascia();
    expect(await conLockDocumento(pool, 'ref-lock-4', async () => 'x')).toBe('x');
  });
});

describe('archivio in RAM con voci di forma libera', () => {
  it('metti e leggi con una forma diversa dai dati del documento; la voce `<ref>|pf` è indipendente da `<ref>`', () => {
    const t = new ArchivioTransito({ pulizieMs: 0 });
    t.metti('r1', { cliente: { nome: 'A' }, righe: [] } as never);
    t.metti<{ pdf: string; note?: string }>('r1|pf', { pdf: 'AAAA', note: 'ciao' });
    expect(t.leggi<{ pdf: string; note?: string }>('r1|pf')).toEqual({ pdf: 'AAAA', note: 'ciao' });
    t.togli('r1'); // come fa il worker a fine lavoro
    expect(t.ha('r1')).toBe(false);
    expect(t.leggi<{ pdf: string }>('r1|pf')?.pdf).toBe('AAAA');
  });
  it('la voce scade e non si sposta su un altro ref', () => {
    let ora = 1000;
    const t = new ArchivioTransito({ pulizieMs: 0, ora: () => ora, ttlMs: 100 });
    t.metti<{ a: number }>('x|pf', { a: 1 });
    ora += 101;
    expect(t.leggi('x|pf')).toBeUndefined();
  });
});

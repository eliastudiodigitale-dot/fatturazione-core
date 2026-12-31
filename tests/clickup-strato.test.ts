// Strato ClickUp per il portale (#59): coda con corsia interattiva, primitive API v2, cache in memoria.
// Nessuna chiamata a ClickUp vero: fetch finto; nessun dato personale nei log.
import Fastify from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attesaDaIntestazioni, capacitaRaffica, creaClickUp, elencaTaskListe, ErroreClickUp, ErroreCodaClickUpPiena, massimoInFinestra, RISERVA_BACKGROUND, type LogClickUp } from '../src/clickup.js';
import { conTempi, nuoviTempi } from '../src/tempi.js';
import { CacheClickUp, clickUpNonDisponibile, creaPortaleClickUp, ErroreClickUpNonDisponibile } from '../src/clickup-cache.js';
import { ClickUpFinto, cfgTest, costruisci, logCatturato, poolApp } from './helpers.js';

interface Chiamata {
  metodo: string;
  url: string;
  body: unknown;
  t: number;
}

/** fetch finto: registra metodo, URL, body e istante di ogni richiesta; risponde con `risposta`. */
function fetchFinto(risposta: (c: Chiamata) => Response = () => new Response(JSON.stringify({ id: 'x', tasks: [], comments: [] }), { status: 200 })) {
  const chiamate: Chiamata[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    const c: Chiamata = { metodo: String(init.method), url: String(url), body: init.body ? JSON.parse(String(init.body)) : undefined, t: Date.now() };
    chiamate.push(c);
    return risposta(c);
  }) as unknown as typeof fetch;
  return { chiamate, fetchFn };
}
const client = (fetchFn: typeof fetch, extra: { rpm?: number; log?: LogClickUp } = {}) =>
  creaClickUp({ token: 'tk-segreto', apiUrl: 'https://cu.test/api/v2', rpm: extra.rpm ?? 6000, campi: cfgTest().clickup!.campi, fetchFn, log: extra.log });
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const query = (url: string) => new URL(url).searchParams;
/** Con i timer finti: fa avanzare l'orologio a piccoli passi finché `fatto()` è vero (tetto di sicurezza: 10 minuti simulati). */
async function avantiFinche(fatto: () => boolean, passoMs: number): Promise<void> {
  for (let i = 0; i < 600_000 / passoMs && !fatto(); i++) await vi.advanceTimersByTimeAsync(passoMs);
}

describe('coda ClickUp: corsie e tetto', () => {
  it('una richiesta interattiva in attesa passa davanti a quelle in background', async () => {
    const { chiamate, fetchFn } = fetchFinto((c) => json({ id: c.url.split('/task/')[1]!.split('?')[0] }));
    const cu = client(fetchFn, { rpm: 1200 }); // una richiesta ogni 50 ms
    const p = [cu.leggiTask('bg1'), cu.leggiTask('bg2'), cu.leggiTask('bg3'), cu.interattivo().leggiTask('ui1')];
    await Promise.all(p);
    // bg1 è già partita quando arriva la interattiva; poi tocca a lei, prima di bg2 e bg3 (che erano in coda da prima).
    expect(chiamate.map((c) => c.url.split('/task/')[1]!.split('?')[0])).toEqual(['bg1', 'ui1', 'bg2', 'bg3']);
  });

  it('le interattive fra loro restano in ordine di arrivo', async () => {
    const { chiamate, fetchFn } = fetchFinto();
    const cu = client(fetchFn, { rpm: 1200 });
    const ia = cu.interattivo();
    await Promise.all([cu.leggiTask('bg1'), cu.leggiTask('bg2'), ia.leggiTask('i1'), ia.leggiTask('i2'), ia.leggiTask('i3')]);
    expect(chiamate.map((c) => c.url.split('/task/')[1]!.split('?')[0])).toEqual(['bg1', 'i1', 'i2', 'i3', 'bg2']);
  });

  it('il tetto rpm vale per tutte e due le corsie: mai due richieste più vicine dell\'intervallo', async () => {
    const { chiamate, fetchFn } = fetchFinto();
    const cu = client(fetchFn, { rpm: 1200 }); // intervallo 50 ms
    const ia = cu.interattivo();
    await Promise.all([cu.leggiTask('a'), ia.leggiTask('b'), cu.leggiTask('c'), ia.leggiTask('d'), cu.leggiTask('e'), cu.leggiTask('f')]);
    expect(chiamate).toHaveLength(6);
    for (let i = 1; i < chiamate.length; i++) expect(chiamate[i]!.t - chiamate[i - 1]!.t).toBeGreaterThanOrEqual(45);
    // Sei richieste a 1200 al minuto: almeno 5 intervalli.
    expect(chiamate[5]!.t - chiamate[0]!.t).toBeGreaterThanOrEqual(240);
  });

  it('la corsia interattiva rinuncia presto (3 tentativi) e dà ErroreClickUp 500; il background resta a 5 tentativi', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => new Response('{}', { status: 500 }));
    const cu = client(fetchFn);
    await expect(cu.interattivo().leggiTask('x')).rejects.toMatchObject({ status: 500 });
    expect(chiamate).toHaveLength(3);
  }, 20_000);

  it('interattivo() dell\'API interattiva è sé stessa, e il background resta il default', async () => {
    const { fetchFn } = fetchFinto();
    const cu = client(fetchFn);
    expect(cu.interattivo().interattivo()).toBe(cu.interattivo());
    expect(cu.interattivo()).not.toBe(cu);
  });
});

describe('coda ClickUp: equità, tetto di profondità e backoff', () => {
  const idDi = (c: Chiamata) => c.url.split('/task/')[1]!.split('?')[0]!;

  // Timer finti: l'ordine di servizio non dipende dal carico della macchina (il test con timer reali era instabile sotto carico).
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starvation: una richiesta in background dietro un paginatore interattivo parte entro 3 richieste', async () => {
    vi.useFakeTimers();
    const { chiamate, fetchFn } = fetchFinto();
    const cu = client(fetchFn, { rpm: 1200 });
    const ia = cu.interattivo();
    const p = [cu.leggiTask('bg1'), cu.leggiTask('bg2'), ...Array.from({ length: 8 }, (_, i) => ia.leggiTask(`i${i + 1}`))];
    await avantiFinche(() => chiamate.length >= 10, 50);
    await Promise.all(p);
    // bg1 era già partita; poi 3 interattive, quindi la quota minima serve bg2; le altre interattive proseguono.
    expect(chiamate.map(idDi)).toEqual(['bg1', 'i1', 'i2', 'i3', 'bg2', 'i4', 'i5', 'i6', 'i7', 'i8']);
  });

  it('la quota minima riparte da zero a ogni background servita', async () => {
    const { chiamate, fetchFn } = fetchFinto();
    const cu = client(fetchFn, { rpm: 1200 });
    const ia = cu.interattivo();
    await Promise.all([cu.leggiTask('bg1'), cu.leggiTask('bg2'), cu.leggiTask('bg3'), ...Array.from({ length: 7 }, (_, i) => ia.leggiTask(`i${i + 1}`))]);
    expect(chiamate.map(idDi)).toEqual(['bg1', 'i1', 'i2', 'i3', 'bg2', 'i4', 'i5', 'i6', 'bg3', 'i7']);
  });

  it('tetto alla profondità della coda interattiva: oltre 50 in attesa errore chiaro (conta come ClickUp non disponibile), le altre passano', async () => {
    let apri!: () => void;
    const cancello = new Promise<void>((r) => (apri = r));
    const { chiamate, fetchFn } = fetchFinto();
    const lento = (async (url: string, init: RequestInit) => {
      await cancello;
      return fetchFn(url, init);
    }) as unknown as typeof fetch;
    // rpm 40 e un minuto di riposo: 20 gettoni, così i 3 posti in volo si riempiono subito (orologio finto).
    vi.useFakeTimers();
    const cu = client(lento, { rpm: 40 });
    vi.advanceTimersByTime(60_000);
    const ia = cu.interattivo();
    const p = Array.from({ length: 54 }, (_, i) => ia.leggiTask(`t${i}`).then(() => null, (e: unknown) => e));
    // Tre sono già in volo, 50 in coda, la 54ª viene rifiutata subito.
    const rifiutata = await p[53]!;
    expect(rifiutata).toBeInstanceOf(ErroreCodaClickUpPiena);
    expect(rifiutata).toBeInstanceOf(ErroreClickUp);
    expect((rifiutata as Error).message).toContain('coda ClickUp piena');
    expect(clickUpNonDisponibile(rifiutata)).toBe(true);
    // Il background non è toccato dal tetto.
    const bg = cu.leggiTask('bg');
    apri();
    await vi.advanceTimersByTimeAsync(180_000);
    const esiti = await Promise.all(p);
    await bg;
    vi.useRealTimers();
    expect(esiti.filter((e) => e !== null)).toHaveLength(1);
    expect(chiamate).toHaveLength(54); // 53 interattive + 1 background
  });

  describe('backoff su 429', () => {
    // Timer finti: l'orologio avanza solo quando lo dice il test, quindi le distanze sono esatte e non dipendono dal carico della macchina.
    // `Date.now()` e `setTimeout` sono finti insieme, così anche le intestazioni calcolate dal test (data HTTP, epoch) restano coerenti con il client.
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Due richieste: la prima 429 con le intestazioni date, la seconda 200. Restituisce la distanza fra le due (in ms simulati). */
    async function distanza(intestazioni: Record<string, string>): Promise<number> {
      let n = 0;
      const { chiamate, fetchFn } = fetchFinto(() => (n++ === 0 ? new Response('{}', { status: 429, headers: intestazioni }) : json({ id: 'ok' })));
      const cu = creaClickUp({ token: 't', apiUrl: 'https://cu.test/api/v2', rpm: 600, campi: cfgTest().clickup!.campi, fetchFn, backoffBaseMs: 150 });
      const p = cu.leggiTask('x');
      await avantiFinche(() => chiamate.length >= 2, 10);
      await p;
      expect(chiamate).toHaveLength(2);
      return chiamate[1]!.t - chiamate[0]!.t;
    }

    it('senza intestazione: backoff normale (150 ms) e rispetto dell\'intervallo di 100 ms', async () => {
      const d = await distanza({});
      expect(d).toBeGreaterThanOrEqual(145);
      expect(d).toBeLessThan(700);
    });
    it('Retry-After in secondi valido: si aspetta quanto chiede', async () => {
      const d = await distanza({ 'retry-after': '1' });
      expect(d).toBeGreaterThanOrEqual(950);
      expect(d).toBeLessThan(2500);
    });
    it('Retry-After come data HTTP: si aspetta fino a quella data', async () => {
      const d = await distanza({ 'retry-after': new Date(Date.now() + 2500).toUTCString() });
      expect(d).toBeGreaterThanOrEqual(1400); // la data HTTP ha la precisione del secondo
      expect(d).toBeLessThan(4000);
    });
    it('X-RateLimit-Reset valido (secondi epoch): si aspetta fino a quel momento', async () => {
      const d = await distanza({ 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 1) });
      expect(d).toBeGreaterThanOrEqual(900);
      expect(d).toBeLessThan(3000);
    });
    it('intestazioni non valide: ignorate, resta il backoff normale (niente NaN, niente attesa infinita)', async () => {
      const d = await distanza({ 'retry-after': 'boh', 'x-ratelimit-reset': 'NaN' });
      expect(d).toBeGreaterThanOrEqual(145);
      expect(d).toBeLessThan(700);
    });
    it('attesaDaIntestazioni: negativi, non numerici, infiniti e date nel passato valgono 0; vince il valore più alto', () => {
      const h = (o: Record<string, string>) => new Headers(o);
      const adesso = 1_700_000_000_000;
      expect(attesaDaIntestazioni(h({}), adesso)).toBe(0);
      expect(attesaDaIntestazioni(h({ 'retry-after': '-5' }), adesso)).toBe(0);
      expect(attesaDaIntestazioni(h({ 'retry-after': 'Infinity' }), adesso)).toBe(0);
      expect(attesaDaIntestazioni(h({ 'retry-after': '' }), adesso)).toBe(0);
      expect(attesaDaIntestazioni(h({ 'retry-after': new Date(adesso - 10_000).toUTCString() }), adesso)).toBe(0);
      expect(attesaDaIntestazioni(h({ 'x-ratelimit-reset': 'abc' }), adesso)).toBe(0);
      expect(attesaDaIntestazioni(h({ 'x-ratelimit-reset': String(adesso / 1000 - 100) }), adesso)).toBe(0);
      expect(attesaDaIntestazioni(h({ 'retry-after': '3' }), adesso)).toBe(3000);
      expect(attesaDaIntestazioni(h({ 'retry-after': '3', 'x-ratelimit-reset': String(adesso / 1000 + 10) }), adesso)).toBe(10_000);
      expect(attesaDaIntestazioni(h({ 'retry-after': new Date(adesso + 5000).toUTCString() }), adesso)).toBe(5000);
    });
  });
});

describe('secchiello di gettoni (token bucket)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Client con la raffica di partenza (20) e rpm 60 (un gettone al secondo): i tempi sono simulati con i timer finti di vitest.
   * Il client parte con 1 gettone (niente raffica dopo un riavvio): salvo `appenaAvviato`, si lasciano passare 60 secondi
   * simulati prima di partire, così il secchiello è pieno e il registro della finestra è vuoto. `t0` è dopo l'attesa.
   */
  function bucket(extra: { rpm?: number; raffica?: number; risposta?: (c: Chiamata) => Response; backoffBaseMs?: number; appenaAvviato?: boolean } = {}) {
    vi.useFakeTimers();
    const { chiamate, fetchFn } = fetchFinto(extra.risposta);
    const cu = creaClickUp({ token: 't', apiUrl: 'https://cu.test/api/v2', rpm: extra.rpm ?? 60, raffica: extra.raffica, campi: cfgTest().clickup!.campi, fetchFn, backoffBaseMs: extra.backoffBaseMs });
    if (!extra.appenaAvviato) vi.advanceTimersByTime(60_000);
    const t0 = Date.now();
    const istanti = () => chiamate.map((c) => c.t - t0);
    return { cu, chiamate, istanti, t0 };
  }
  const avanza = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('capacità e limite: il tetto in ogni finestra di 60 s è rpm, raffica compresa (#29)', () => {
    expect(capacitaRaffica(40)).toBe(20); // configurazione del VPS: 40 al minuto
    expect(massimoInFinestra(40)).toBe(40); // prima 48 (raffica + ricarica): troppo
    expect(capacitaRaffica(60, 8)).toBe(8);
    expect(capacitaRaffica(95, 8)).toBe(5);
    expect(massimoInFinestra(95)).toBe(95);
    expect(capacitaRaffica(100, 8)).toBe(1); // default CLICKUP_RPM: nessuna raffica, spaziatura come prima
    expect(capacitaRaffica(6000, 8)).toBe(1);
    expect(capacitaRaffica(10, 1000)).toBe(10); // la raffica non supera mai rpm
    expect(capacitaRaffica(3, 8)).toBe(3);
    for (const rpm of [1, 5, 40, 60, 95, 100, 6000]) expect(massimoInFinestra(rpm)).toBeLessThanOrEqual(rpm);
    expect(RISERVA_BACKGROUND).toBe(10);
  });

  it('la configurazione ha CLICKUP_RAFFICA, default 20', () => {
    expect(cfgTest().clickup!.raffica).toBe(20);
    expect(cfgTest({ CLICKUP_RAFFICA: '5' }).clickup!.raffica).toBe(5);
    expect(() => cfgTest({ CLICKUP_RAFFICA: '0' })).toThrow();
  });

  it('raffica da 20 immediata (corsia interattiva), poi al ritmo rpm: un gettone al secondo con rpm 60', async () => {
    const { cu, istanti } = bucket();
    const ia = cu.interattivo();
    const p = Array.from({ length: 26 }, (_, i) => ia.leggiTask(`t${i}`));
    await avanza(0);
    expect(istanti()).toEqual(Array(20).fill(0)); // venti richieste senza attesa
    await avanza(10_000);
    await Promise.all(p);
    const t = istanti();
    for (let k = 0; k < 6; k++) expect(Math.abs(t[20 + k]! - 1000 * (k + 1))).toBeLessThanOrEqual(2);
  });

  it('una pagina da 4 richieste interattive a bucket pieno parte tutta subito; con il background in corso restano comunque 10 gettoni pronti', async () => {
    const { cu, istanti } = bucket();
    const ia = cu.interattivo();
    const pagina = [1, 2, 3, 4].map((i) => ia.leggiTask(`ui${i}`));
    await avanza(0);
    await Promise.all(pagina);
    expect(istanti()).toEqual([0, 0, 0, 0]);

    // Ora il background svuota il secchiello fino alla riserva: la raffica per l'utente è di 10, poi un gettone al secondo.
    const { cu: cu2, istanti: ist2 } = bucket();
    for (let i = 0; i < 30; i++) void cu2.leggiTask(`bg${i}`);
    await avanza(0);
    expect(ist2()).toHaveLength(20 - RISERVA_BACKGROUND);
    const p2 = Array.from({ length: 12 }, (_, i) => cu2.interattivo().leggiTask(`ui${i}`));
    await avanza(5000);
    await Promise.all(p2);
    const t = ist2().slice(10, 21); // le interattive passano davanti al background rimasto in coda
    expect(t.slice(0, 10)).toEqual(Array(10).fill(0));
    expect(t[10]!).toBeGreaterThanOrEqual(900); // l'undicesima aspetta il gettone successivo
  });

  it('in nessuna finestra di 60 secondi ci sono più di rpm richieste (finestra mobile, due corsie sature)', async () => {
    const rpm = 60;
    const { cu, istanti } = bucket({ rpm });
    const ia = cu.interattivo();
    let n = 0;
    // 4 minuti simulati: ogni 250 ms una background e una interattiva; la coda interattiva piena rifiuta (ErroreCodaClickUpPiena), va bene così.
    for (let passo = 0; passo < 960; passo++) {
      void cu.leggiTask(`bg${n}`).catch(() => undefined);
      void ia.leggiTask(`ui${n++}`).catch(() => undefined);
      await avanza(250);
    }
    const t = istanti();
    expect(t.length).toBeGreaterThan(200); // le richieste sono davvero passate
    const limite = massimoInFinestra(rpm); // 60: la raffica di 20 non si aggiunge al ritmo
    let massimo = 0;
    for (let i = 0; i < t.length; i++) {
      // finestra [t_i, t_i + 60000): conteggio delle richieste dentro
      let c = 0;
      for (let j = i; j < t.length && t[j]! < t[i]! + 60_000; j++) c++;
      massimo = Math.max(massimo, c);
    }
    expect(massimo).toBeLessThanOrEqual(limite);
    expect(massimo).toBeGreaterThanOrEqual(rpm); // il ritmo medio è davvero rpm
    // Anche nella prima finestra, dove c'è la raffica, non si supera il tetto.
    expect(t.filter((x) => x < 60_000).length).toBeLessThanOrEqual(limite);
  });

  it('con 40 rpm come sul VPS e le corsie sature: in ogni finestra di 60 s al massimo 40 avvii (non 48), sotto le 100 condivise', async () => {
    const { cu, istanti } = bucket({ rpm: 40 });
    const ia = cu.interattivo();
    for (let passo = 0; passo < 480; passo++) {
      void ia.leggiTask(`u${passo}`).catch(() => undefined);
      void cu.leggiTask(`b${passo}`).catch(() => undefined);
      await avanza(500);
    }
    const t = istanti();
    expect(t.length).toBeGreaterThan(100); // il traffico passa davvero: 4 minuti a regime sono circa 160 richieste
    let massimo = 0;
    for (let i = 0; i < t.length; i++) massimo = Math.max(massimo, t.filter((x) => x >= t[i]! && x < t[i]! + 60_000).length);
    expect(massimo).toBeLessThanOrEqual(40);
    expect(massimo).toBeGreaterThanOrEqual(38); // a regime si usa quasi tutta la quota
    // Anche nel primo minuto, dove il secchiello pieno permette una raffica, non si superano le 40.
    expect(t.filter((x) => x < 60_000).length).toBeLessThanOrEqual(40);
  });

  it('dopo un riavvio niente raffica regalata: parte 1 richiesta, la seconda dopo un intervallo, e il tetto vale anche dopo', async () => {
    const { cu, istanti } = bucket({ rpm: 40, appenaAvviato: true });
    const ia = cu.interattivo();
    const p = Array.from({ length: 12 }, (_, i) => ia.leggiTask(`r${i}`));
    await avanza(0);
    expect(istanti()).toEqual([0]); // un solo gettone di partenza
    await avanza(1400);
    expect(istanti()).toHaveLength(1); // 40 al minuto = un gettone ogni 1,5 secondi
    await avanza(200);
    expect(istanti()).toHaveLength(2);
    await avanza(120_000);
    await Promise.all(p);
    const t = istanti();
    expect(t).toHaveLength(12);
    for (let i = 0; i < t.length; i++) expect(t.filter((x) => x >= t[i]! && x < t[i]! + 60_000).length).toBeLessThanOrEqual(40);
    // Nei primi 4 secondi non più di quanto il ritmo permette partendo da 1 gettone: 1 + 4/1,5 = 3 richieste.
    expect(t.filter((x) => x <= 4000).length).toBeLessThanOrEqual(3);
  });

  it('il background non scende mai sotto la riserva di 10 gettoni: 10 subito, poi uno al secondo, e l\'utente trova sempre la raffica pronta', async () => {
    const { cu, istanti, t0 } = bucket();
    for (let i = 0; i < 20; i++) void cu.leggiTask(`bg${i}`);
    await avanza(0);
    expect(istanti()).toEqual(Array(10).fill(0));
    await avanza(900);
    expect(istanti()).toHaveLength(10); // con 10 gettoni il background aspetta
    await avanza(200); // t = 1100 ms: è arrivato l'undicesimo gettone
    expect(istanti()).toHaveLength(11);
    // Con altro background ancora in coda il secchiello resta a 10-11 gettoni: due interattive passano comunque subito.
    for (let i = 20; i < 40; i++) void cu.leggiTask(`bg${i}`);
    await avanza(20_000);
    const prima = istanti().length;
    const adesso = Date.now() - t0;
    const ia = cu.interattivo();
    const u = [ia.leggiTask('u1'), ia.leggiTask('u2')];
    await avanza(0);
    await Promise.all(u);
    expect(istanti().slice(prima, prima + 2)).toEqual([adesso, adesso]); // nessuna attesa
  });

  it('con una capacità piccola la riserva si riduce a metà: con raffica 4 il background ne lascia 2', async () => {
    const { cu, istanti } = bucket({ raffica: 4 });
    for (let i = 0; i < 6; i++) void cu.leggiTask(`bg${i}`);
    await avanza(0);
    expect(istanti()).toEqual([0, 0]);
  });

  it('la quota anti-starvation resta: dietro un paginatore interattivo il background parte entro 3 richieste, anche con la raffica già consumata', async () => {
    const { cu, chiamate } = bucket();
    const ia = cu.interattivo();
    for (let i = 0; i < 20; i++) void ia.leggiTask(`ui${i}`).catch(() => undefined);
    void cu.leggiTask('bg');
    // Si avanza finché sono partite tutte e 21 le richieste (non per un tempo fisso: se una risposta tarda a risolversi,
    // l'orologio finto non deve correre più della coda). A un gettone al secondo bastano ~21 s simulati.
    await avantiFinche(() => chiamate.length >= 21, 500);
    const id = (c: Chiamata) => c.url.split('/task/')[1]!.split('?')[0]!;
    const ordine = chiamate.map(id);
    expect(ordine.indexOf('bg')).toBe(3); // dopo ui0, ui1, ui2
  });

  it('un 429 svuota il secchiello: il ritentativo non parte subito anche se c\'era la raffica', async () => {
    let n = 0;
    const { cu, istanti } = bucket({ backoffBaseMs: 10, risposta: () => (n++ === 0 ? new Response('{}', { status: 429 }) : new Response(JSON.stringify({ id: 'x' }), { status: 200 })) });
    const p = cu.interattivo().leggiTask('x');
    await avanza(5000);
    await p;
    const t = istanti();
    expect(t).toHaveLength(2);
    expect(t[1]! - t[0]!).toBeGreaterThanOrEqual(995); // un gettone al secondo da zero
  });

  it('dopo un 429 il tempo già passato non si accredita: con la risposta lenta il ritentativo aspetta un gettone intero dal 429', async () => {
    vi.useFakeTimers();
    vi.advanceTimersByTime(60_000); // (il client parte con 1 gettone: qui conta quello che succede dopo il 429)
    const t0 = Date.now();
    const istanti: number[] = [];
    let n = 0;
    const fetchFn = (async () => {
      istanti.push(Date.now() - t0);
      await new Promise((r) => setTimeout(r, 800)); // ClickUp impiega 800 ms a dire 429
      return n++ === 0 ? new Response('{}', { status: 429 }) : new Response(JSON.stringify({ id: 'x' }), { status: 200 });
    }) as unknown as typeof fetch;
    const cu = creaClickUp({ token: 't', apiUrl: 'https://cu.test/api/v2', rpm: 60, campi: cfgTest().clickup!.campi, fetchFn, backoffBaseMs: 10 });
    const p = cu.interattivo().leggiTask('x');
    await avanza(5000);
    await p;
    expect(istanti).toHaveLength(2);
    // Senza l'aggiornamento dell'istante di riferimento i 800 ms di attesa diventavano 0,8 gettoni e il ritentativo partiva a ~1000 ms.
    expect(istanti[1]! - 800).toBeGreaterThanOrEqual(995);
  });
});

describe('primitive API v2', () => {
  it('leggiTask: include_subtasks, campi custom, subtask e dettaglio', async () => {
    const { chiamate, fetchFn } = fetchFinto(() =>
      json({
        id: 't1',
        name: 'Scheda',
        status: { status: 'attivo', type: 'open' },
        markdown_description: 'descr',
        parent: null,
        list: { id: 'L1' },
        archived: false,
        custom_fields: [{ id: 'cf', type: 'short_text', value: 'v' }],
        subtasks: [{ id: 's1', name: 'Sotto', parent: 't1', custom_fields: [] }],
      }),
    );
    const t = await client(fetchFn).leggiTask('t1');
    expect(chiamate[0]).toMatchObject({ metodo: 'GET' });
    expect(chiamate[0]!.url).toContain('/task/t1?');
    expect(query(chiamate[0]!.url).get('include_subtasks')).toBe('true');
    expect(t).toMatchObject({ id: 't1', nome: 'Scheda', descrizione: 'descr', lista: 'L1', parent: null, archiviata: false, campi: { cf: 'v' } });
    expect(t.sottotask.map((x) => x.id)).toEqual(['s1']);
  });

  it('commenti: GET /task/{id}/comment, paginati da 25 con start e start_id, al massimo 100', async () => {
    const pagina = (da: number, n: number) => ({ comments: Array.from({ length: n }, (_, i) => ({ id: `c${da + i}`, comment_text: `t${da + i}`, user: { username: 'u' }, date: String(1_000_000 - (da + i)) })) });
    let n = 0;
    const { chiamate, fetchFn } = fetchFinto(() => json(n++ === 0 ? pagina(0, 25) : pagina(25, 3)));
    const c = await client(fetchFn).commenti('t1');
    expect(c).toHaveLength(28);
    expect(c[0]).toMatchObject({ id: 'c0', testo: 't0', autore: 'u' });
    expect(chiamate).toHaveLength(2);
    expect(new URL(chiamate[0]!.url).pathname).toBe('/api/v2/task/t1/comment');
    expect(query(chiamate[1]!.url).get('start_id')).toBe('c24');
    expect(query(chiamate[1]!.url).get('start')).toBe(String(1_000_000 - 24));

    // Tetto di 100 anche se ClickUp ne dà sempre 25.
    let k = 0;
    const { chiamate: ch2, fetchFn: f2 } = fetchFinto(() => json(pagina(25 * k++, 25)));
    expect(await client(f2).commenti('t1')).toHaveLength(100);
    expect(ch2).toHaveLength(4);

    // Se ClickUp ripete sempre la stessa pagina non si gira all'infinito.
    const { chiamate: ch3, fetchFn: f3 } = fetchFinto(() => json(pagina(0, 25)));
    expect(await client(f3).commenti('t1')).toHaveLength(25);
    expect(ch3).toHaveLength(2);
  });

  it('commenti: un commento ripetuto fra due pagine compare una volta sola', async () => {
    const c = (i: number) => ({ id: `c${i}`, comment_text: `t${i}`, user: { username: 'u' }, date: String(1000 - i) });
    let n = 0;
    const { fetchFn } = fetchFinto(() => json({ comments: n++ === 0 ? Array.from({ length: 25 }, (_, i) => c(i)) : [c(24), c(25), c(26)] }));
    const r = await client(fetchFn).commenti('t1');
    expect(r.map((x) => x.id)).toEqual(Array.from({ length: 27 }, (_, i) => `c${i}`));
  });

  it('filtro checkbox: si ricontrolla il valore, quindi un filtro ignorato da ClickUp non fa passare tutte le task (true e "true" valgono uguale)', async () => {
    const cf = (v: unknown) => [{ id: 'cf-pf', type: 'checkbox', value: v }];
    const tasks = [
      { id: 'si-bool', name: 'a', custom_fields: cf(true) },
      { id: 'si-testo', name: 'b', custom_fields: cf('true') },
      { id: 'no', name: 'c', custom_fields: cf(false) },
      { id: 'no-testo', name: 'd', custom_fields: cf('false') },
      { id: 'vuoto', name: 'e', custom_fields: [{ id: 'cf-pf', type: 'checkbox' }] },
      { id: 'senza-campo', name: 'f', custom_fields: [] },
    ];
    const { fetchFn } = fetchFinto(() => json({ tasks, last_page: true })); // ClickUp "ignora" il filtro
    const cu = client(fetchFn);
    const filtri = { campi: [{ campoId: 'cf-pf', valore: true }], archiviate: false };
    expect((await cu.elencaTaskCrm('L1', filtri)).map((t) => t.id)).toEqual(['si-bool', 'si-testo']);
    expect((await cu.elencaTask('L1', filtri)).map((t) => t.id)).toEqual(['si-bool', 'si-testo']);
    // Senza filtro sui campi nessuna selezione in più.
    expect(await cu.elencaTaskCrm('L1', { archiviate: false })).toHaveLength(6);
  });

  it('aggiungiCommento: POST con comment_text, senza notificare tutti, restituisce l\'id', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => json({ id: 98765 }));
    expect(await client(fetchFn).aggiungiCommento('t1', 'ciao')).toBe('98765');
    expect(chiamate[0]).toMatchObject({ metodo: 'POST', body: { comment_text: 'ciao', notify_all: false } });
    expect(new URL(chiamate[0]!.url).pathname).toBe('/api/v2/task/t1/comment');
  });

  it('cercaPerCampo: filtro custom_fields con operatore =, una pagina, archived=false', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => json({ tasks: [{ id: 't9', name: 'Cliente', custom_fields: [] }] }));
    const r = await client(fetchFn).cercaPerCampo('L1', 'cf-email', 'a&b@example.com');
    expect(r.map((t) => t.id)).toEqual(['t9']);
    expect(chiamate).toHaveLength(1);
    const q = query(chiamate[0]!.url);
    expect(new URL(chiamate[0]!.url).pathname).toBe('/api/v2/list/L1/task');
    expect(q.get('archived')).toBe('false');
    expect(q.get('page')).toBe('0');
    expect(JSON.parse(q.get('custom_fields')!)).toEqual([{ field_id: 'cf-email', operator: '=', value: 'a&b@example.com' }]);
  });

  it('elencaTaskCrm e elencaTask: filtri di stato, assegnatari, tag e date_updated_gt; archiviate:false = una sola passata', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => json({ tasks: [], last_page: true }));
    const cu = client(fetchFn);
    const dopo = new Date(1_700_000_000_000);
    await cu.elencaTaskCrm('L1', { stati: ['aperto', 'in corso'], assegnatari: ['101'], tag: ['vip'], modificateDopo: dopo, archiviate: false });
    expect(chiamate).toHaveLength(1);
    const q = query(chiamate[0]!.url);
    expect(q.getAll('statuses[]')).toEqual(['aperto', 'in corso']);
    expect(q.getAll('assignees[]')).toEqual(['101']);
    expect(q.getAll('tags[]')).toEqual(['vip']);
    expect(q.get('date_updated_gt')).toBe(String(dopo.getTime()));
    expect(q.get('archived')).toBe('false');
    // Senza opzioni: comportamento di prima (non archiviate e archiviate).
    chiamate.length = 0;
    await cu.elencaTask('L1');
    expect(chiamate.map((c) => query(c.url).get('archived'))).toEqual(['false', 'true']);
    chiamate.length = 0;
    await cu.elencaTask('L1', { stati: ['x'], archiviate: false });
    expect(chiamate).toHaveLength(1);
    expect(query(chiamate[0]!.url).getAll('statuses[]')).toEqual(['x']);
  });

  it('filtro su un campo checkbox (operatore =, valore true) su più liste: in background, dentro il tetto, con id e conteggi soltanto nel log', async () => {
    const { chiamate, fetchFn } = fetchFinto((c) => json({ tasks: [{ id: `t-${query(c.url).get('page')}-${new URL(c.url).pathname.split('/')[4]}`, name: 'P', custom_fields: [{ id: 'cf-pf', type: 'checkbox', value: 'true' }] }], last_page: true }));
    const cu = client(fetchFn, { rpm: 1200 });
    const r = await elencaTaskListe(cu, ['L1', 'L2', 'L1'], { campi: [{ campoId: 'cf-pf', valore: true }], archiviate: false });
    expect(r.map((x) => x.lista)).toEqual(['L1', 'L2']); // liste ripetute una volta sola
    expect(r.every((x) => x.task.length === 1 && x.task[0]!.campi['cf-pf'] === 'true')).toBe(true);
    expect(chiamate).toHaveLength(2);
    for (const c of chiamate) {
      expect(c.metodo).toBe('GET');
      expect(JSON.parse(query(c.url).get('custom_fields')!)).toEqual([{ field_id: 'cf-pf', operator: '=', value: true }]);
      expect(query(c.url).get('archived')).toBe('false');
    }
    expect(chiamate[1]!.t - chiamate[0]!.t).toBeGreaterThanOrEqual(45);
    // Anche elencaTask (TaskInfo) accetta lo stesso filtro.
    await cu.elencaTask('L3', { campi: [{ campoId: 'cf-pf', valore: true }], archiviate: false });
    expect(JSON.parse(query(chiamate[2]!.url).get('custom_fields')!)[0]).toMatchObject({ operator: '=', value: true });
  });

  it('il controllo periodico in background non passa davanti a una richiesta interattiva e non supera il tetto', async () => {
    const { chiamate, fetchFn } = fetchFinto((c) => json({ tasks: [], id: 'x', last_page: true, _u: c.url }));
    const cu = client(fetchFn, { rpm: 1200 });
    const controllo = elencaTaskListe(cu, ['L1', 'L2', 'L3'], { campi: [{ campoId: 'cf-pf', valore: true }], archiviate: false });
    const ui = cu.interattivo().leggiTask('ui');
    await Promise.all([controllo, ui]);
    expect(chiamate.map((c) => new URL(c.url).pathname.split('/').slice(3).join('/'))).toEqual(['list/L1/task', 'task/ui', 'list/L2/task', 'list/L3/task']);
    for (let i = 1; i < chiamate.length; i++) expect(chiamate[i]!.t - chiamate[i - 1]!.t).toBeGreaterThanOrEqual(45);
  });

  it('archiviaTask: PUT archived=true; nessuna DELETE sulla task', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => json({}));
    await client(fetchFn).archiviaTask('t1');
    expect(chiamate).toHaveLength(1);
    expect(chiamate[0]).toMatchObject({ metodo: 'PUT', body: { archived: true } });
    expect(new URL(chiamate[0]!.url).pathname).toBe('/api/v2/task/t1');
  });

  it('creaTask con parent crea un subtask; senza parent il body è quello di prima', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => json({ id: 'n1' }));
    const cu = client(fetchFn);
    expect(await cu.creaTask('L1', { nome: 'Sotto', descrizione: '', campi: [], parent: 'madre' })).toBe('n1');
    expect(chiamate[0]!.body).toMatchObject({ name: 'Sotto', parent: 'madre' });
    await cu.creaTask('L1', { nome: 'Libera', descrizione: '', campi: [] });
    expect(chiamate[1]!.body).not.toHaveProperty('parent');
  });
});

describe('log dello strato: nessun dato personale', () => {
  it('né nel client né nella cache compaiono nomi, email, testi dei commenti o il token', async () => {
    const { righe, logger } = logCatturato();
    const log = Fastify({ logger: { ...logger, level: 'debug' } }).log;
    const { fetchFn } = fetchFinto((c) => {
      if (c.url.includes('/task/rotta')) return new Response('{}', { status: 400 });
      if (c.url.includes('/comment')) return json({ id: 1, comments: [{ id: '1', comment_text: 'testo riservato del cliente', user: { username: 'Mario Rossi' }, date: '1' }] });
      return json({ id: 't1', name: 'Mario Rossi', tasks: [{ id: 't1', name: 'Mario Rossi', custom_fields: [{ id: 'cf', type: 'email', value: 'mario.rossi@example.com' }] }] });
    });
    const cu = client(fetchFn, { log });
    const ia = cu.interattivo();
    await ia.cercaPerCampo('L1', 'cf-email', 'mario.rossi@example.com');
    await ia.leggiTask('t1');
    await ia.commenti('t1');
    await ia.aggiungiCommento('t1', 'testo riservato del cliente');
    await expect(ia.leggiTask('rotta')).rejects.toBeInstanceOf(ErroreClickUp);

    // Cache: dato scaduto servito mentre ClickUp non risponde (log di avviso).
    let adesso = 0;
    const cache = new CacheClickUp({ ttlMs: 10, maxVecchioMs: 1000, ora: () => adesso, log });
    await cache.leggi('k:mario.rossi@example.com', async () => ({ nome: 'Mario Rossi' }));
    adesso = 100;
    const r = await cache.leggi('k:mario.rossi@example.com', async () => {
      throw new ErroreClickUp(0, 'rete');
    });
    expect(r.vecchio).toBe(true);
    adesso = 5000;
    await expect(cache.leggi('k:mario.rossi@example.com', async () => {
      throw new ErroreClickUp(503, 'giù');
    })).rejects.toBeInstanceOf(ErroreClickUpNonDisponibile);

    const tutto = righe.join('');
    expect(tutto).toContain('"evento":"clickup"'); // qualcosa si è loggato davvero
    expect(tutto).toContain('clickup_cache_vecchia');
    expect(tutto).toContain('"status":0'); // del guasto si logga solo lo status
    for (const vietato of ['mario.rossi', 'Mario', 'Rossi', 'testo riservato', 'tk-segreto', 'cf-email']) expect(tutto).not.toContain(vietato);
  });

  it('l\'errore di una richiesta non riporta la query (che può contenere il valore cercato)', async () => {
    const { fetchFn } = fetchFinto(() => new Response('{}', { status: 400 }));
    const e = await client(fetchFn).cercaPerCampo('L1', 'cf', 'mario.rossi@example.com').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroreClickUp);
    expect((e as Error).message).not.toContain('mario');
  });
});

describe('CacheClickUp', () => {
  const orologio = () => {
    const o = { t: 1_000_000 };
    return { o, ora: () => o.t };
  };

  it('TTL: dentro il TTL una sola chiamata, scaduto si ricarica', async () => {
    const { o, ora } = orologio();
    const cache = new CacheClickUp({ ttlMs: 180_000, ora });
    let n = 0;
    const carica = async () => ++n;
    const a = await cache.leggi('k', carica);
    expect(a).toMatchObject({ valore: 1, vecchio: false });
    expect(a.aggiornatoAlle.getTime()).toBe(1_000_000);
    o.t += 179_000;
    expect((await cache.leggi('k', carica)).valore).toBe(1);
    o.t += 2_000;
    const b = await cache.leggi('k', carica);
    expect(b.valore).toBe(2);
    expect(b.aggiornatoAlle.getTime()).toBe(o.t);
    expect(n).toBe(2);
  });

  it('il TTL di default è 3 minuti', async () => {
    const { o, ora } = orologio();
    const cache = new CacheClickUp({ ora });
    let n = 0;
    await cache.leggi('k', async () => ++n);
    o.t += 179_999;
    await cache.leggi('k', async () => ++n);
    expect(n).toBe(1);
    o.t += 2;
    await cache.leggi('k', async () => ++n);
    expect(n).toBe(2);
  });

  it('single-flight: 20 richieste in parallelo sulla stessa chiave = una sola chiamata a ClickUp', async () => {
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 't1', nome: 'Scheda' });
    const portale = creaPortaleClickUp(api, new CacheClickUp());
    const r = await Promise.all(Array.from({ length: 20 }, () => portale.task('t1')));
    expect(api.chiamate).toBe(1);
    expect(new Set(r.map((x) => x.aggiornatoAlle.getTime())).size).toBe(1);
    expect(r.every((x) => x.valore.id === 't1')).toBe(true);
    // Chiavi diverse non si fondono.
    api.aggiungiCrm('L1', { id: 't2', nome: 'Altra' });
    await Promise.all([portale.task('t1'), portale.task('t2'), portale.task('t2')]);
    expect(api.chiamate).toBe(2);
  });

  it('single-flight: se la chiamata fallisce, falliscono tutte le richieste in attesa e la successiva riprova', async () => {
    const cache = new CacheClickUp();
    let n = 0;
    const carica = async () => {
      n++;
      await new Promise((r) => setTimeout(r, 20));
      throw new ErroreClickUp(0, 'rete');
    };
    const r = await Promise.allSettled([cache.leggi('k', carica), cache.leggi('k', carica), cache.leggi('k', carica)]);
    expect(n).toBe(1);
    expect(r.every((x) => x.status === 'rejected')).toBe(true);
    await cache.leggi('k', async () => 'ok');
    expect((await cache.leggi('k', carica)).valore).toBe('ok');
  });

  it('invalida: dopo una scrittura si rilegge; una lettura in corso al momento della scrittura non viene salvata', async () => {
    const cache = new CacheClickUp();
    let v = 'vecchio';
    let n = 0;
    const carica = async () => {
      n++;
      const letto = v;
      await new Promise((r) => setTimeout(r, 20));
      return letto;
    };
    expect((await cache.leggi('k', carica)).valore).toBe('vecchio');
    v = 'nuovo';
    expect((await cache.leggi('k', carica)).valore).toBe('vecchio');
    cache.invalida('k');
    expect((await cache.leggi('k', carica)).valore).toBe('nuovo');
    expect(n).toBe(2);

    // Lettura in corso mentre arriva la scrittura: il suo risultato (vecchio) non resta in cache.
    cache.invalida('k');
    v = 'prima';
    const inCorso = cache.leggi('k', carica);
    v = 'dopo';
    cache.invalida('k');
    expect((await inCorso).valore).toBe('prima');
    expect((await cache.leggi('k', carica)).valore).toBe('dopo');
  });

  it('invalidaPrefisso toglie tutte le chiavi che iniziano così', async () => {
    const cache = new CacheClickUp();
    let n = 0;
    for (const k of ['lista:A:1', 'lista:A:2', 'lista:B:1']) await cache.leggi(k, async () => ++n);
    cache.invalidaPrefisso('lista:A:');
    expect(cache.dimensione).toBe(1);
    await cache.leggi('lista:B:1', async () => ++n);
    expect(n).toBe(3);
  });

  it('scrittura tramite il portale: invalida la task, i commenti e gli elenchi della lista; la scrittura va in corsia interattiva', async () => {
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 't1', nome: 'Scheda' });
    const portale = creaPortaleClickUp(api, new CacheClickUp());
    await portale.task('t1');
    await portale.commenti('t1');
    await portale.elenco('L1');
    expect(api.chiamate).toBe(3);
    await portale.task('t1');
    await portale.commenti('t1');
    await portale.elenco('L1');
    expect(api.chiamate).toBe(3); // tutto dalla cache

    await portale.commenta('t1', 'nota');
    expect(api.commentiAggiunti).toEqual([{ taskId: 't1', testo: 'nota' }]);
    expect((await portale.commenti('t1')).valore.map((c) => c.testo)).toEqual(['nota']);
    await portale.task('t1');
    expect(api.chiamate).toBe(3 + 1 + 1 + 1); // commento + commenti riletti + task riletta
    await portale.elenco('L1');
    expect(api.chiamate).toBe(6); // elenco ancora in cache

    await portale.aggiorna('t1', 'L1', { stato: 'chiuso' });
    await portale.elenco('L1');
    expect(api.chiamate).toBe(8);
    await portale.archivia('t1', 'L1');
    expect(api.archiviate.has('t1')).toBe(true);
    // Tutto in corsia interattiva, niente background.
    expect(api.perCategoria.background).toBe(0);
    expect(api.perCategoria.interattiva).toBe(api.chiamate);
  });

  it('scrittura fallita con ClickUp giù: 502 chiaro, e la cache comunque invalidata', async () => {
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 't1', nome: 'Scheda' });
    const cache = new CacheClickUp();
    const portale = creaPortaleClickUp(api, cache);
    await portale.task('t1');
    api.giu = true;
    await expect(portale.commenta('t1', 'x')).rejects.toMatchObject({ code: 'clickup_non_disponibile', statusCode: 502 });
    expect(cache.dimensione).toBe(0);
  });

  it('cerca non popola la cache (il valore cercato è un dato personale) e ogni ricerca chiama ClickUp', async () => {
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 't1', nome: 'Scheda', campi: { 'cf-email': 'a@b.it' } });
    const cache = new CacheClickUp();
    const portale = creaPortaleClickUp(api, cache);
    expect((await portale.cerca('L1', 'cf-email', 'a@b.it')).map((t) => t.id)).toEqual(['t1']);
    await portale.cerca('L1', 'cf-email', 'a@b.it');
    expect(cache.dimensione).toBe(0);
    expect(api.chiamate).toBe(2);
    expect(api.perCategoria.interattiva).toBe(2);
  });

  it('una task tolta direttamente in ClickUp sparisce dall\'elenco solo alla ricarica completa (modifiche incrementali non la vedono)', async () => {
    const { o, ora } = orologio();
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 'a', nome: 'A', modificata: new Date(1_000_000) });
    api.aggiungiCrm('L1', { id: 'b', nome: 'B', modificata: new Date(2_000_000) });
    const portale = creaPortaleClickUp(api, new CacheClickUp({ ttlMs: 1000, ricaricaCompletaMs: 600_000, ora }));
    expect((await portale.elenco('L1')).valore).toHaveLength(2);
    api.archiviate.add('b'); // archiviata a mano in ClickUp: nessuna "modifica" da riportare
    o.t += 2000;
    expect((await portale.elenco('L1')).valore.map((t) => t.id).sort()).toEqual(['a', 'b']); // incrementale: b resta
    o.t += 600_000;
    expect((await portale.elenco('L1')).valore.map((t) => t.id)).toEqual(['a']); // ricarica completa: b sparisce
  });

  describe('scritture su un subtask invalidano anche la task madre', () => {
    const prepara = () => {
      const api = new ClickUpFinto();
      api.aggiungiCrm('L1', { id: 'P', nome: 'Madre' });
      api.aggiungiCrm('L1', { id: 'C', nome: 'Figlio' });
      api.parentDi.set('C', 'P');
      return { api, portale: creaPortaleClickUp(api, new CacheClickUp()) };
    };
    const scritture: [string, (p: ReturnType<typeof prepara>['portale'], padre?: string) => Promise<unknown>][] = [
      ['aggiorna', (p, padre) => p.aggiorna('C', 'L1', { stato: 'chiuso' }, padre)],
      ['impostaCampo', (p, padre) => p.impostaCampo('C', 'L1', 'cf', 'v', padre)],
      ['commenta', (p, padre) => p.commenta('C', 'nota', padre)],
      ['archivia', (p, padre) => p.archivia('C', 'L1', padre)],
    ];

    for (const [nome, scrivi] of scritture) {
      it(`${nome}: il padre si ricava dalla task figlia in cache`, async () => {
        const { api, portale } = prepara();
        await portale.task('P');
        await portale.task('C'); // la figlia in cache dice chi è il padre
        const prima = api.chiamate;
        await scrivi(portale);
        await portale.task('P');
        expect(api.chiamate).toBe(prima + 2); // scrittura + madre riletta
      });
      it(`${nome}: il padre si può passare come parametro se la figlia non è in cache`, async () => {
        const { api, portale } = prepara();
        await portale.task('P');
        const prima = api.chiamate;
        await scrivi(portale, 'P');
        await portale.task('P');
        expect(api.chiamate).toBe(prima + 2);
      });
    }

    it('senza figlia in cache e senza parametro il padre resta in cache (limite noto)', async () => {
      const { api, portale } = prepara();
      await portale.task('P');
      const prima = api.chiamate;
      await portale.aggiorna('C', 'L1', { stato: 'chiuso' });
      await portale.task('P');
      expect(api.chiamate).toBe(prima + 1);
    });
  });

  it('impostaCampo invalida la task e gli elenchi; crea con parent invalida la madre e gli elenchi; commenti riletti dopo archivia', async () => {
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 'P', nome: 'Madre' });
    const portale = creaPortaleClickUp(api, new CacheClickUp());
    const carica = async () => {
      await portale.task('P');
      await portale.elenco('L1');
      await portale.commenti('P');
    };
    await carica();
    expect(api.chiamate).toBe(3);

    await portale.impostaCampo('P', 'L1', 'cf', 'v');
    expect(api.campiImpostati).toEqual([{ taskId: 'P', campoId: 'cf', valore: 'v' }]);
    await carica();
    expect(api.chiamate).toBe(3 + 1 + 2); // scrittura, task ed elenco riletti; commenti ancora in cache
    await portale.commenti('P');
    expect(api.chiamate).toBe(6);

    const figlia = await portale.crea('L1', { nome: 'Sotto', descrizione: '', campi: [], parent: 'P' });
    expect((await portale.task('P')).valore.sottotask.map((t) => t.id)).toEqual([figlia]);
    await portale.elenco('L1');
    expect(api.chiamate).toBe(6 + 1 + 2);

    await portale.archivia('P', 'L1');
    await portale.commenti('P');
    expect(api.chiamate).toBe(9 + 1 + 1); // archiviazione + commenti riletti
    await portale.commenti('P');
    expect(api.chiamate).toBe(11);
  });

  it('un errore di programma (TypeError) non diventa 502: si rilancia com\'è, anche con un dato vecchio in cache e anche nelle scritture', async () => {
    let adesso = 0;
    const cache = new CacheClickUp({ ttlMs: 10, ora: () => adesso });
    await cache.leggi('k', async () => 'dato');
    adesso = 100;
    const bug = new TypeError('x is undefined');
    const e = await cache.leggi('k', async () => {
      throw bug;
    }).catch((x: unknown) => x);
    expect(e).toBe(bug);
    const w = await cache.scrivi({ esatte: ['k'] }, async () => {
      throw bug;
    }).catch((x: unknown) => x);
    expect(w).toBe(bug);
    expect(clickUpNonDisponibile(bug)).toBe(false);
    expect(clickUpNonDisponibile(new Error('altro'))).toBe(false);
  });

  it('refresh incrementale: scaduto il TTL si chiede solo date_updated_gt e si fonde per id', async () => {
    const { o, ora } = orologio();
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 'a', nome: 'A', modificata: new Date(1_000_000) });
    api.aggiungiCrm('L1', { id: 'b', nome: 'B', modificata: new Date(2_000_000) });
    const portale = creaPortaleClickUp(api, new CacheClickUp({ ttlMs: 1000, ricaricaCompletaMs: 10 * 60_000, ora }));

    const primo = await portale.elenco('L1');
    expect(primo.valore.map((t) => t.id).sort()).toEqual(['a', 'b']);
    expect(api.ultimoFiltroData).toBeUndefined(); // il primo caricamento è completo
    expect(api.ultimiFiltri?.archiviate).toBe(false);

    // In ClickUp: A cambia nome, arriva C.
    api.crm.get('L1')![0]!.nome = 'A2';
    api.crm.get('L1')![0]!.modificata = new Date(3_000_000);
    api.aggiungiCrm('L1', { id: 'c', nome: 'C', modificata: new Date(4_000_000) });
    // Una modifica arrivata in ritardo, poco prima dell'ultima vista: il margine di 60 s la recupera.
    api.aggiungiCrm('L1', { id: 'd', nome: 'D', modificata: new Date(2_000_000 - 30_000) });

    o.t += 500;
    expect((await portale.elenco('L1')).valore).toHaveLength(2); // ancora fresco
    expect(api.chiamate).toBe(1);

    o.t += 1000;
    const secondo = await portale.elenco('L1');
    expect(api.ultimoFiltroData?.getTime()).toBe(2_000_000 - 60_000); // ultima modifica vista (quella di B) meno 60 s di margine
    expect(api.chiamate).toBe(2);
    expect(secondo.valore.map((t) => `${t.id}:${t.nome}`).sort()).toEqual(['a:A2', 'b:B', 'c:C', 'd:D']);

    // Passato il tempo della ricarica completa: di nuovo per intero.
    o.t += 11 * 60_000;
    await portale.elenco('L1');
    expect(api.ultimoFiltroData).toBeUndefined();
    expect(api.chiamate).toBe(3);
  });

  it('i filtri diversi hanno elenchi in cache diversi', async () => {
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 'a', nome: 'A', stato: { nome: 'aperto', tipo: 'open' } });
    api.aggiungiCrm('L1', { id: 'b', nome: 'B', stato: { nome: 'chiuso', tipo: 'closed' } });
    const portale = creaPortaleClickUp(api, new CacheClickUp());
    expect((await portale.elenco('L1', { stati: ['aperto'] })).valore.map((t) => t.id)).toEqual(['a']);
    expect((await portale.elenco('L1', { stati: ['chiuso'] })).valore.map((t) => t.id)).toEqual(['b']);
    expect(api.chiamate).toBe(2);
  });

  it('limite di dimensione: le voci meno usate escono; un elenco pesa quanti elementi contiene', async () => {
    const cache = new CacheClickUp({ maxElementi: 3 });
    let n = 0;
    for (const k of ['a', 'b', 'c']) await cache.leggi(k, async () => ++n);
    await cache.leggi('a', async () => ++n); // a usata di recente
    await cache.leggi('d', async () => ++n); // fuori b (la meno usata)
    expect(cache.dimensione).toBe(3);
    const prima = n;
    await cache.leggi('a', async () => ++n);
    await cache.leggi('c', async () => ++n);
    expect(n).toBe(prima); // a e c ancora in cache
    await cache.leggi('b', async () => ++n);
    expect(n).toBe(prima + 1); // b era uscita

    // Un elenco più grande del limite non si tiene.
    const grande = Array.from({ length: 4 }, (_, i) => ({ id: String(i), modificata: null }));
    let m = 0;
    await cache.elenco('grande', async () => (m++, grande));
    await cache.elenco('grande', async () => (m++, grande));
    expect(m).toBe(2);
  });
});

describe('ClickUp non risponde', () => {
  it('senza dato in cache: errore clickup_non_disponibile con status 502', async () => {
    const api = new ClickUpFinto();
    api.giu = true;
    const portale = creaPortaleClickUp(api, new CacheClickUp());
    const e = await portale.task('t1').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroreClickUpNonDisponibile);
    expect(e).toMatchObject({ code: 'clickup_non_disponibile', statusCode: 502 });
    await expect(portale.cerca('L1', 'cf', 'x')).rejects.toMatchObject({ code: 'clickup_non_disponibile', statusCode: 502 });
  });

  it('dato scaduto ma entro il massimo: si serve con vecchio=true e aggiornato_alle; oltre il massimo: 502', async () => {
    let adesso = 1_000_000;
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 't1', nome: 'Scheda' });
    const portale = creaPortaleClickUp(api, new CacheClickUp({ ttlMs: 180_000, maxVecchioMs: 900_000, ora: () => adesso }));
    const fresco = await portale.task('t1');
    expect(fresco.vecchio).toBe(false);

    api.giu = true;
    adesso += 400_000; // scaduto (TTL 3 min) ma entro i 15 min
    const vecchio = await portale.task('t1');
    expect(vecchio).toMatchObject({ vecchio: true });
    expect(vecchio.valore.id).toBe('t1');
    expect(vecchio.aggiornatoAlle.getTime()).toBe(1_000_000);

    adesso += 600_000; // 1000 s di età: oltre il massimo
    await expect(portale.task('t1')).rejects.toMatchObject({ code: 'clickup_non_disponibile', statusCode: 502 });

    // Tornato ClickUp, si ricarica e il dato è di nuovo fresco.
    api.giu = false;
    const di_nuovo = await portale.task('t1');
    expect(di_nuovo.vecchio).toBe(false);
    expect(di_nuovo.aggiornatoAlle.getTime()).toBe(adesso);
  });

  it('errori che non sono un guasto (400, 404) non si trasformano in 502 e non servono il dato vecchio', async () => {
    let adesso = 0;
    const cache = new CacheClickUp({ ttlMs: 10, ora: () => adesso });
    await cache.leggi('k', async () => 'dato');
    adesso = 100;
    const e = await cache.leggi('k', async () => {
      throw new ErroreClickUp(404, 'sparita');
    }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroreClickUp);
    expect((e as ErroreClickUp).status).toBe(404);
  });

  it('429 e 5xx contano come guasto', async () => {
    for (const status of [0, 429, 500, 503]) {
      const cache = new CacheClickUp();
      const e = await cache.leggi('k', async () => {
        throw new ErroreClickUp(status, 'x');
      }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ErroreClickUpNonDisponibile);
    }
  });

  it('elenco incrementale con ClickUp giù: serve l\'elenco scaduto entro il massimo', async () => {
    let adesso = 0;
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 'a', nome: 'A', modificata: new Date(1000) });
    const portale = creaPortaleClickUp(api, new CacheClickUp({ ttlMs: 1000, maxVecchioMs: 60_000, ora: () => adesso }));
    await portale.elenco('L1');
    api.giu = true;
    adesso = 5000;
    const r = await portale.elenco('L1');
    expect(r.vecchio).toBe(true);
    expect(r.valore.map((t) => t.id)).toEqual(['a']);
  });
});

describe('ClickUpFinto: strumenti del finto', () => {
  it('conta le richieste per corsia e supporta commenti, filtri, parent e archiviazione', async () => {
    const api = new ClickUpFinto();
    api.aggiungiCrm('L1', { id: 'm', nome: 'Madre', stato: { nome: 'aperto', tipo: 'open' }, tag: ['vip'], assegnati: ['101'], campi: { 'cf-email': 'a@b.it' } });
    const figlia = await api.interattivo().creaTask('L1', { nome: 'Figlia', descrizione: '', campi: [], parent: 'm' });
    expect(api.perCategoria).toEqual({ interattiva: 1, background: 0 });
    await api.elencaTaskCrm('L1');
    expect(api.perCategoria).toEqual({ interattiva: 1, background: 1 });

    const dett = await api.interattivo().leggiTask('m');
    expect(dett.sottotask.map((t) => t.id)).toEqual([figlia]);
    expect((await api.leggiTask(figlia)).parent).toBe('m');
    await expect(api.leggiTask('nonesiste')).rejects.toMatchObject({ status: 404 });

    expect((await api.cercaPerCampo('L1', 'cf-email', 'a@b.it')).map((t) => t.id)).toEqual(['m']);
    expect(await api.cercaPerCampo('L1', 'cf-email', 'x@b.it')).toEqual([]);
    expect((await api.elencaTaskCrm('L1', { tag: ['vip'] })).map((t) => t.id)).toEqual(['m']);
    expect(await api.elencaTaskCrm('L1', { stati: ['chiuso'] })).toEqual([]);

    api.aggiungiCrm('L1', { id: 'pf', nome: 'Proforma', campi: { 'cf-pf': 'true' } });
    expect((await api.elencaTaskCrm('L1', { campi: [{ campoId: 'cf-pf', valore: true }] })).map((t) => t.id)).toEqual(['pf']);
    await api.archiviaTask('m');
    expect(await api.cercaPerCampo('L1', 'cf-email', 'a@b.it')).toEqual([]);
    expect((await api.elencaTaskCrm('L1', { archiviate: false })).map((t) => t.id).sort()).toEqual([figlia, 'pf'].sort());
    expect(await api.elencaTaskCrm('L1')).toHaveLength(3);
  });
});

describe('error handler: ClickUp non disponibile e coda piena', () => {
  const pool = poolApp();
  afterAll(async () => {
    await pool.end();
  });

  async function appConRotte(logger?: unknown) {
    const { app } = await costruisci({ pool, logger });
    // Rotte di prova registrate prima del ready: lanciano gli errori dello strato ClickUp come farebbe una rotta del portale.
    app.get('/prova/non-disponibile', async () => {
      throw new ErroreClickUpNonDisponibile();
    });
    app.get('/prova/coda-piena', async () => {
      throw new ErroreCodaClickUpPiena();
    });
    return app;
  }

  it('ErroreClickUpNonDisponibile risponde 502 con il codice, senza altro', async () => {
    const app = await appConRotte();
    const r = await app.inject({ method: 'GET', url: '/prova/non-disponibile' });
    expect(r.statusCode).toBe(502);
    expect(r.json()).toEqual({ errore: 'clickup_non_disponibile' });
    await app.close();
  });

  it('ErroreCodaClickUpPiena risponde 503 con un codice chiaro, senza altro', async () => {
    const app = await appConRotte();
    const r = await app.inject({ method: 'GET', url: '/prova/coda-piena' });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ errore: 'clickup_coda_piena' });
    await app.close();
  });

  it('nei log solo l\'evento: né il messaggio dell\'errore né la query (che può contenere dati personali)', async () => {
    const { righe, logger } = logCatturato();
    const app = await appConRotte(logger);
    await app.inject({ method: 'GET', url: '/prova/non-disponibile?email=mario.rossi@example.test' });
    await app.inject({ method: 'GET', url: '/prova/coda-piena?piva=01234567890' });
    await app.close();
    // Le righe dell'errore (non quelle di accesso, che le gestisce il serializzatore dell'app): solo l'evento.
    const log = righe.filter((r) => r.includes('"evento":"clickup_')).join('');
    expect(log).toContain('clickup_non_disponibile');
    expect(log).toContain('clickup_coda_piena');
    expect(log).not.toContain('mario.rossi');
    expect(log).not.toContain('01234567890');
    expect(log).not.toContain('riprova tra poco'); // messaggio dell'errore
    expect(log).not.toContain('troppe richieste interattive');
  });
});

describe('lettura d’insieme e creazione letta (#219)', () => {
  const squadre = (n: number) => json({ teams: Array.from({ length: n }, (_, i) => ({ id: `w${i + 1}` })) });

  it('sottotaskDi: una sola ricerca per madre, comprese le chiuse e le descrizioni; il workspace si chiede una volta', async () => {
    const { chiamate, fetchFn } = fetchFinto((c) => (c.url.endsWith('/team') ? squadre(1) : json({ tasks: [{ id: 's1', name: 'a', parent: 'p', markdown_description: '' }, { id: 's2', name: 'b', parent: 's1' }], last_page: true })));
    const cu = client(fetchFn);
    const r = await cu.sottotaskDi('p');
    await cu.sottotaskDi('p');
    expect(r.map((t) => [t.id, t.parent, t.conDescrizione])).toEqual([['s1', 'p', true], ['s2', 's1', false]]);
    expect(chiamate.map((c) => new URL(c.url).pathname)).toEqual(['/api/v2/team', '/api/v2/team/w1/task', '/api/v2/team/w1/task']);
    const q = query(chiamate[1]!.url);
    expect([q.get('parent'), q.get('subtasks'), q.get('include_closed'), q.get('include_markdown_description')]).toEqual(['p', 'true', 'true', 'true']);
  });

  it('sottotaskDi: con due workspace o con una task senza madre (filtro ignorato) non ci si fida', async () => {
    const due = fetchFinto(() => squadre(2));
    await expect(client(due.fetchFn).sottotaskDi('p')).rejects.toMatchObject({ status: 422 });
    expect(due.chiamate).toHaveLength(1);
    const senza = fetchFinto((c) => (c.url.endsWith('/team') ? squadre(1) : json({ tasks: [{ id: 'x', name: 'x' }] })));
    await expect(client(senza.fetchFn).sottotaskDi('p')).rejects.toMatchObject({ status: 422 });
  });

  it('creaTaskLetta: un errore del server non si riprova (la task potrebbe esserci già)', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => new Response('{}', { status: 500 }));
    await expect(client(fetchFn).creaTaskLetta('L', { nome: 'n', descrizione: '', campi: [] })).rejects.toMatchObject({ status: 500 });
    expect(chiamate).toHaveLength(1);
  });

  it('campioneLista: al massimo 3 pagine, sottotask e chiuse comprese, e un errore del server non si riprova', async () => {
    const tante = fetchFinto(() => json({ tasks: [{ id: 'x', name: 'x' }], last_page: false }));
    expect(await client(tante.fetchFn).campioneLista('L')).toHaveLength(3);
    const q = query(tante.chiamate[0]!.url);
    expect([tante.chiamate.length, q.get('subtasks'), q.get('include_closed'), q.get('archived')]).toEqual([3, 'true', 'true', 'false']);
    const guasto = fetchFinto(() => new Response('{}', { status: 500 }));
    await expect(client(guasto.fetchFn).campioneLista('L')).rejects.toMatchObject({ status: 500 });
    expect(guasto.chiamate).toHaveLength(1);
  });
});

describe('richieste in parallelo', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  /** ClickUp lento: ogni richiesta resta in volo finché il test non la chiude; `inVolo` dice chi è partito e non è ancora tornato. */
  function lento(rpm = 40) {
    vi.useFakeTimers();
    const partite: { id: string; t: number; chiudi: (status?: number, headers?: Record<string, string>) => void }[] = [];
    const fetchFn = ((url: string) =>
      new Promise<Response>((ok) => {
        const id = url.split('/task/')[1]!.split('?')[0]!;
        partite.push({ id, t: Date.now(), chiudi: (status = 200, headers) => ok(new Response(JSON.stringify({ id }), { status, headers })) });
      })) as unknown as typeof fetch;
    const cu = creaClickUp({ token: 't', apiUrl: 'https://cu.test/api/v2', rpm, campi: cfgTest().clickup!.campi, fetchFn, backoffBaseMs: 100 });
    vi.advanceTimersByTime(60_000);
    return { cu, partite, ids: () => partite.map((p) => p.id), avanza: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  }

  it('fino a 3 interattive insieme e 1 di background: il background lento non ferma il portale', async () => {
    const { cu, partite, ids, avanza } = lento();
    const ia = cu.interattivo();
    const p = [cu.leggiTask('bg1'), cu.leggiTask('bg2'), ...[1, 2, 3, 4, 5].map((i) => ia.leggiTask(`i${i}`))];
    await avanza(10);
    expect(ids()).toEqual(['bg1', 'i1', 'i2', 'i3']);
    partite[2]!.chiudi(); // i2 torna: il suo posto va alla prossima interattiva, non al background
    await avanza(10);
    expect(ids()).toEqual(['bg1', 'i1', 'i2', 'i3', 'i4']);
    partite[0]!.chiudi(); // bg1 torna: la quota anti-starvation dà il posto di sfondo a bg2
    await avanza(10);
    expect(ids()).toEqual(['bg1', 'i1', 'i2', 'i3', 'i4', 'bg2']);
    for (let k = 0; k < 5; k++) {
      for (const x of partite) x.chiudi();
      await avanza(10);
    }
    await Promise.all(p);
    expect(ids()).toHaveLength(7);
  });

  it('con 3 in volo il tetto resta: mai più di rpm avvii in 60 secondi', async () => {
    const { cu, partite, avanza } = lento(40);
    const ia = cu.interattivo();
    const tutte: Promise<unknown>[] = [];
    for (let passo = 0; passo < 240; passo++) {
      tutte.push(ia.leggiTask(`u${passo}`).catch(() => undefined), cu.leggiTask(`b${passo}`).catch(() => undefined));
      await avanza(700);
      for (const x of partite) x.chiudi();
    }
    const t = partite.map((x) => x.t);
    expect(t.length).toBeGreaterThan(80);
    for (let i = 0; i < t.length; i++) expect(t.filter((x) => x >= t[i]! && x < t[i]! + 60_000).length).toBeLessThanOrEqual(40);
  });

  it('dentro una richiesta cronometrata conta le chiamate, l’attesa in coda e il tempo di ClickUp', async () => {
    const { cu, partite, avanza } = lento();
    const t = nuoviTempi('letture');
    const p = conTempi(t, () => Promise.all([1, 2, 3, 4].map((i) => cu.interattivo().leggiTask(`i${i}`))));
    const fuori = cu.interattivo().leggiTask('fuori');
    await avanza(1000);
    for (let k = 0; k < 3; k++) {
      for (const x of partite) x.chiudi();
      await avanza(1000);
    }
    await Promise.all([p, fuori]);
    expect(t.richieste).toBe(4);
    expect(t.attesaMs).toBeGreaterThan(0);
    expect(t.clickupMs).toBeGreaterThan(0);
  });

  it('anche il ritentativo di background ha la quota anti-starvation: con il portale sempre attivo non aspetta la riserva', async () => {
    const { cu, partite, ids, avanza } = lento(40);
    const bg = cu.leggiTask('bg');
    await avanza(0);
    const ia = cu.interattivo();
    let n = 0;
    const altre: Promise<unknown>[] = [];
    const nuova = () => altre.push(ia.leggiTask(`i${n++}`).catch(() => null));
    // Portale sempre attivo: c'è sempre qualche interattiva in coda e il secchiello non torna mai alla riserva.
    for (let i = 0; i < 30; i++) nuova();
    await avanza(0);
    partite[0]!.chiudi(503); // bg fallisce: deve ritentare
    const chiuse = new Set([0]);
    for (let s = 0; s < 30 && ids().filter((x) => x === 'bg').length < 2; s++) {
      partite.forEach((p, i) => {
        if (p.id !== 'bg' && !chiuse.has(i)) {
          chiuse.add(i);
          p.chiudi();
          nuova();
        }
      });
      await avanza(1000);
    }
    expect(ids().filter((x) => x === 'bg')).toHaveLength(2);
    // Il tetto resta: mai più di rpm avvii in 60 secondi.
    for (const p of partite) expect(partite.filter((q) => q.t >= p.t && q.t < p.t + 60_000).length).toBeLessThanOrEqual(40);
    partite.forEach((p, i) => {
      if (!chiuse.has(i)) p.chiudi();
    });
    await bg;
  });

  it('un 429 con 3 in volo ferma tutte le partenze per il tempo chiesto, anche le altre corsie', async () => {
    const { cu, partite, ids, avanza } = lento();
    const ia = cu.interattivo();
    const p = [1, 2, 3, 4].map((i) => ia.leggiTask(`i${i}`));
    await avanza(10);
    expect(ids()).toEqual(['i1', 'i2', 'i3']);
    partite[0]!.chiudi(429, { 'retry-after': '5' });
    await avanza(10);
    partite[1]!.chiudi();
    partite[2]!.chiudi(); // due posti liberi, ma nessuna partenza
    const bg = cu.leggiTask('bg');
    await avanza(4900);
    expect(ids()).toHaveLength(3);
    await avanza(2000);
    expect(ids().slice(3).sort()).toEqual(['bg', 'i1', 'i4']);
    for (const x of partite) x.chiudi();
    await Promise.all([...p, bg]);
  });
});

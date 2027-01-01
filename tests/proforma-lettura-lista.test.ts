// Righe della proforma dalla lettura della lista, e `npm run misura:proforme`: ClickUp finto a livello HTTP, client e coda veri. Nessun database.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { caricaConfig } from '../src/config.js';
import { creaClickUp } from '../src/clickup.js';
import { creaStratoPortale } from '../src/clickup-cache.js';
import { insieme } from '../src/insieme.js';
import { leggiCliente, leggiRighe, leggiRigheSingole } from '../src/proforma-anteprima.js';
import { scopriCampiProgetto } from '../src/proforme-da-approvare.js';
import { conTempi, nuoviTempi, riepilogoTempi } from '../src/tempi.js';
import { confrontaRighe, misura } from '../scripts/locale/misura-proforme.js';
import { ID_REALI, envClickUpVero } from '../scripts/locale/sola-lettura.js';
import { clickUpHttpFinto, progettoGrande, type OpzioniFinto } from './clickup-http-finto.js';
import { ENV_TEST } from './setup/env.js';

const TOKEN = 'pk_TOKEN_SEGRETO_DI_PROVA';
const cfg = caricaConfig(envClickUpVero(ENV_TEST, TOKEN));
const LISTA = ID_REALI.proformeLista;

function monta(o: Partial<OpzioniFinto> = {}, rpm = 6000) {
  const finto = clickUpHttpFinto({ task: progettoGrande(), ...o });
  const api = creaClickUp({ token: TOKEN, apiUrl: cfg.clickup!.apiUrl, rpm, campi: cfg.clickup!.campi, fetchFn: finto.fetchFn, backoffBaseMs: 10 });
  const { portale } = creaStratoPortale(api, cfg.clickup!.cache);
  const campi = async () => scopriCampiProgetto(await portale.campiLista(LISTA));
  const nuova = async () => leggiRighe(portale, await portale.taskDiretta('p1'), await campi());
  const singole = async () => leggiRigheSingole(portale, await portale.taskDiretta('p1'), await campi());
  const letture = (inizio: string) => finto.chiamate.filter((c) => c.percorso.startsWith(inizio)).length;
  return { finto, api, portale, campi, nuova, singole, letture };
}
const titoli = (r: { righe: { titolo: string }[] }) => r.righe.map((x) => x.titolo);

afterEach(() => {
  vi.useRealTimers();
});

describe('righe dalla lettura della lista', () => {
  for (const [nome, opzioni, pagine] of [
    ['filtro sugli stati onorato', {}, 1],
    ['filtro ignorato da ClickUp', { filtroIgnorato: true }, 1],
    ['lista di più pagine', { riempitivo: 250 }, 3],
    ['più pagine e filtro ignorato', { riempitivo: 250, filtroIgnorato: true }, 3],
  ] as const) {
    it(`stesse righe, stesso ordine e stessi importi delle letture singole, senza rileggere le sottotask (${nome})`, async () => {
      const m = monta(opzioni);
      const atteso = await m.singole();
      // 13 "done" di 2° livello con un importo, 2 nipoti sotto s01 e 1 sotto una madre non finita, più il progetto.
      expect(atteso.righe).toHaveLength(17);
      expect(titoli(atteso)).toContain('Nipote Segreto D');
      expect(titoli(atteso)).not.toContain('Nipote Segreto C');
      m.finto.chiamate.length = 0;
      expect(await m.nuova()).toEqual(atteso);
      expect(m.letture('/task/')).toBe(1);
      expect(m.letture(`/list/${LISTA}/task`)).toBe(pagine);
    });
  }

  it('una finita che manca dalla lista (tronca o in ritardo): si rileggono tutte, stesse righe', async () => {
    const m = monta({ alteraLista: (t) => (t.id === 's05' ? undefined : t) });
    const atteso = await m.singole();
    m.finto.chiamate.length = 0;
    expect(await m.nuova()).toEqual(atteso);
    expect(m.letture('/task/')).toBe(19);
  });

  it('campo «Firmato per» non mandato dalla lista per una nipote: la madre si rilegge da sola', async () => {
    const m = monta({ alteraLista: (t) => (t.id === 'n4' ? { ...t, custom_fields: [] } : t) });
    const atteso = await m.singole();
    m.finto.chiamate.length = 0;
    expect(await m.nuova()).toEqual(atteso);
    expect(m.letture('/task/')).toBe(2);
  });

  it('un 429 sulla lista: si aspetta e le righe sono complete; se insiste è un errore, mai righe parziali', async () => {
    let quanti = 1;
    const m = monta({ intercetta: (u) => (u.pathname.endsWith(`/list/${LISTA}/task`) && quanti-- > 0 ? new Response('{}', { status: 429 }) : undefined) });
    const atteso = await m.singole();
    const t = nuoviTempi('approva');
    expect(await conTempi(t, m.nuova)).toEqual(atteso);
    expect(riepilogoTempi(t)).toMatchObject({ n_429: 1 });
    quanti = 100;
    await expect(m.nuova()).rejects.toMatchObject({ code: 'clickup_non_disponibile' });
  });

  it('finestra al minuto già consumata: la lettura aspetta che si liberi e i tempi lo dicono, distinto dal 429', async () => {
    vi.useFakeTimers();
    const m = monta({}, 40);
    const consumo = Promise.all(Array.from({ length: 40 }, () => m.portale.taskDiretta('cli1')));
    await vi.advanceTimersByTimeAsync(0);
    await consumo;
    const t = nuoviTempi('approva');
    const p = conTempi(t, m.nuova);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(m.finto.chiamate).toHaveLength(40);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await p).righe).toHaveLength(17);
    const r = riepilogoTempi(t) as Record<string, unknown>;
    expect(r).toMatchObject({ in_finestra: 40, in_finestra_fondo: 0, attesa_429_ms: 0, n_429: 0 });
    expect(r.finestra_ms as number).toBeGreaterThanOrEqual(59_000);
    expect(JSON.stringify(r)).not.toMatch(/Segret|p1|s01|1777/);
  });

  const massimoIn60s = (t: number[]) => t.reduce((m, x) => Math.max(m, t.filter((y) => y >= x && y < x + 60_000).length), 0);

  it('a 90 al minuto, con secchiello pieno, portale e fondo saturi: mai più di 90 invii in 60 secondi, di cui al massimo 30 di fondo', async () => {
    vi.useFakeTimers();
    const m = monta({}, 90);
    await vi.advanceTimersByTimeAsync(120_000);
    const chiedi = (fondo: boolean, n: number) => {
      for (let i = 0; i < n; i++) void (fondo ? m.api.leggiTask('p1') : m.portale.taskDiretta('cli1')).catch(() => undefined);
    };
    // Prima solo il fondo: si ferma a 30. Poi a ondate tutti e due, per cinque minuti.
    chiedi(true, 200);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(m.finto.chiamate.length).toBeLessThanOrEqual(30);
    const dal = Date.now();
    chiedi(false, 45);
    await vi.advanceTimersByTimeAsync(0);
    expect(m.finto.chiamate.filter((c) => c.t >= dal).length).toBeGreaterThanOrEqual(40);
    for (let s = 0; s < 300; s++) {
      chiedi(false, 5);
      chiedi(true, 2);
      await vi.advanceTimersByTimeAsync(1000);
    }
    const tutte = m.finto.chiamate.map((c) => c.t);
    expect(massimoIn60s(tutte)).toBe(90);
    expect(massimoIn60s(m.finto.chiamate.filter((c) => c.percorso.startsWith('/task/p1')).map((c) => c.t))).toBeLessThanOrEqual(30);
  });

  it('429 senza intestazioni: con tante richieste in finestra ci si ferma 15 s, con poche basta il backoff', async () => {
    vi.useFakeTimers();
    for (const [prima, minimo, massimo] of [[0, 0, 1_000], [55, 15_000, 16_000]] as const) {
      let rifiuta = false;
      const m = monta({ intercetta: () => (rifiuta ? ((rifiuta = false), new Response('{}', { status: 429 })) : undefined) }, 90);
      const p0 = Promise.all(Array.from({ length: prima }, () => m.portale.taskDiretta('cli1')));
      await vi.advanceTimersByTimeAsync(0);
      await p0;
      rifiuta = true;
      const p = m.portale.taskDiretta('cli1');
      await vi.advanceTimersByTimeAsync(20_000);
      await p;
      const [a, b] = m.finto.chiamate.slice(-2).map((c) => c.t);
      expect(b! - a!, String(prima)).toBeGreaterThanOrEqual(minimo);
      expect(b! - a!, String(prima)).toBeLessThanOrEqual(massimo);
    }
  });

  it('con richieste a caso, 429 e ritentativi non si superano mai 40 avvii in 60 secondi', async () => {
    vi.useFakeTimers();
    let n = 0;
    const m = monta({ rispostaMs: 300, intercetta: () => (++n % 17 === 0 ? new Response('{}', { status: 429, headers: { 'retry-after': '3' } }) : undefined) }, 40);
    let seme = 7;
    const caso = (k: number) => (seme = (seme * 48271) % 2147483647) % k;
    for (let passo = 0; passo < 900; passo++) {
      for (let i = caso(4); i > 0; i--) void (caso(3) === 0 ? m.api.leggiTask('cli1') : m.portale.taskDiretta('cli1')).catch(() => undefined);
      await vi.advanceTimersByTimeAsync(caso(900));
    }
    const t = m.finto.chiamate.map((c) => c.t);
    expect(t.length).toBeGreaterThan(150);
    for (let i = 0; i < t.length; i++) expect(t.filter((x) => x >= t[i]! && x < t[i]! + 60_000).length).toBeLessThanOrEqual(40);
  });

  it('con ClickUp a 300 ms l’anteprima fa poche richieste e resta sotto i 2 secondi; le letture singole ne fanno molte di più', async () => {
    vi.useFakeTimers();
    const anteprima = async (come: 'nuova' | 'singole') => {
      const m = monta({ rispostaMs: 300 }, 40);
      const dal = Date.now();
      let fine = 0;
      const p = insieme([m[come](), leggiCliente(m.portale, cfg.crm, 'cli1', { conEmail: true })]).then(() => (fine = Date.now()));
      await vi.advanceTimersByTimeAsync(120_000);
      await p;
      return { ms: fine - dal, richieste: m.finto.chiamate.length };
    };
    const nuova = await anteprima('nuova');
    const singole = await anteprima('singole');
    expect(nuova.richieste).toBe(6);
    expect(singole.richieste).toBe(22);
    expect(nuova.ms).toBeLessThan(2_000);
    expect(singole.ms).toBeGreaterThanOrEqual(nuova.ms);
  });
});

describe('misura:proforme', () => {
  const SEGRETI = [/Segret/i, /segret/, /\bp1\b/, /\bcli1\b/, /\bs\d\d\b/, /\bn[1-4]\b/, /1777|1800|09876543217/, /@/, new RegExp(TOKEN), new RegExp(LISTA)];
  async function esegui(o: Partial<OpzioniFinto> = {}, extra: Partial<Parameters<typeof misura>[0]> = {}) {
    const finto = clickUpHttpFinto({ task: progettoGrande(6), ...o });
    const righe: string[] = [];
    const attese: number[] = [];
    const codice = await misura({ token: TOKEN, scrivi: (r) => righe.push(r), fetchFn: finto.fetchFn, rpm: 6000, attendi: async (ms) => void attese.push(ms), ...extra });
    const uscita = righe.join('\n');
    for (const s of SEGRETI) expect(uscita).not.toMatch(s);
    expect(finto.chiamate.every((c) => c.metodo === 'GET')).toBe(true);
    return { codice, righe, uscita, finto };
  }

  it('OK: due strade, righe uguali, previsione per Approva, nessun nome, importo, id o token, solo GET', async () => {
    const r = await esegui();
    expect(r.codice).toBe(0);
    expect(r.uscita).toContain('usata: lettura della lista\n');
    expect(r.uscita).toContain('righe uguali a quelle di oggi: sì');
    expect(r.uscita).toContain('anteprima: ');
    expect(r.uscita).toContain('letture di Approva: ');
    expect(r.uscita).toContain('Le scritture di Approva, il PDF e l’email NON sono provati.');
    expect(r.uscita).toContain('condivisa col servizio in produzione');
    expect(r.righe.at(-1)).toBe('ESITO: OK misura-proforme');
  });

  it('DIVERSO: la lista manda una descrizione diversa o non manda una nipote; si stampano solo codici e conteggi', async () => {
    const cambiata = await esegui({ alteraLista: (t) => (t.id === 'n4' ? { ...t, markdown_description: 'altro segreto' } : t) });
    expect(cambiata.codice).toBe(2);
    expect(cambiata.uscita).toContain('righe uguali a quelle di oggi: no (descrizione=1)');
    const manca = await esegui({ alteraLista: (t) => (t.id === 'n4' ? undefined : t) });
    expect(manca.uscita).toContain('righe uguali a quelle di oggi: no (mancante=1)');
    expect(manca.righe.at(-1)).toBe('ESITO: DIVERSO misura-proforme');
  });

  /** Due progetti uguali: il secondo ha gli id con «b-» davanti. */
  const dueProgetti = () => [...progettoGrande(6), ...progettoGrande(6).filter((t) => t.id !== 'cli1').map((t) => ({ ...t, id: `b-${t.id}`, ...(t.parent ? { parent: `b-${t.parent}` } : {}) }))];
  const senzaCampi = (...id: string[]) => (t: Record<string, unknown>) => (id.includes(t.id as string) ? { ...t, custom_fields: [] } : t);

  it('solo ripiego: si dice perché, il confronto non conta e l’esito è NON_CONFRONTATO', async () => {
    const r = await esegui({ alteraLista: (t) => (t.id === 's01' ? undefined : t) });
    expect(r.uscita).toContain('RIPIEGO sulle letture singole (lista_incompleta=6)');
    expect(r.uscita).toContain('confronto non significativo: l’anteprima ha usato le letture singole');
    expect(r.uscita).not.toContain('righe uguali a quelle di oggi');
    expect(r.uscita).toContain('3° livello non provato');
    expect(r.codice).toBe(3);
    expect(r.righe.at(-1)).toBe('ESITO: NON_CONFRONTATO misura-proforme');
  });

  it('riletture parziali: si contano solo le righe delle madri non rilette', async () => {
    const tutte = await esegui();
    expect(tutte.uscita).toContain('confrontate con la lista: 4 righe di sottotask, di cui 3 di 3° livello');
    expect(tutte.uscita).not.toContain('3° livello non provato');
    const parziale = await esegui({ alteraLista: senzaCampi('n4') });
    expect(parziale.uscita).toContain('con riletture singole (campi_vuoti=1)');
    expect(parziale.uscita).toContain('confrontate con la lista: 3 righe di sottotask, di cui 2 di 3° livello');
    expect(parziale.codice).toBe(0);
  });

  it('nessuna riga venuta dalla lista: niente OK anche senza ripiego totale', async () => {
    const r = await esegui({ alteraLista: senzaCampi('n1', 'n4') });
    expect(r.uscita).toContain('confrontate con la lista: 0 righe di sottotask, di cui 0 di 3° livello');
    expect(r.righe.at(-1)).toBe('ESITO: NON_CONFRONTATO misura-proforme');
    expect(r.codice).toBe(3);
  });

  it('un progetto confrontato e uno in ripiego: OK con il ripiego in vista; DIVERSO prevale', async () => {
    const ok = await esegui({ task: dueProgetti(), alteraLista: (t) => (t.id === 'b-s01' ? undefined : t) });
    expect(ok.uscita).toContain('RIPIEGO sulle letture singole');
    expect(ok.uscita).toContain('confronto non significativo');
    expect(ok.codice).toBe(0);
    const diverso = await esegui({ task: dueProgetti(), alteraLista: (t) => (t.id === 'b-s01' ? undefined : t.id === 'n4' ? { ...t, markdown_description: 'altro segreto' } : t) });
    expect(diverso.uscita).toContain('confronto non significativo');
    expect(diverso.codice).toBe(2);
  });

  it('senza righe di 3° livello lo si dice', async () => {
    const r = await esegui({ task: progettoGrande(6).filter((t) => !/^n\d$/.test(t.id)) });
    expect(r.uscita).toContain('3° livello non provato');
    expect(r.codice).toBe(0);
  });

  it('le "done" senza «Firmato per» valido non contano per scegliere il progetto', async () => {
    for (const valore of ['', '0', 'boh']) {
      const r = await esegui({ task: progettoGrande(6).map((t) => (t.parent ? { ...t, campi: { 'Firmato per': valore } } : t)) });
      expect(r.righe.at(-1), valore).toBe('ESITO: ERRORE nessun_progetto_adatto misura-proforme');
    }
  });

  it('testo che non è una chiave: nessuna richiesta, niente del testo in uscita', async () => {
    for (const token of ['[200~pk_123[201~', 'pk_12 34', 'segreto']) {
      const righe: string[] = [];
      const finto = clickUpHttpFinto({ task: progettoGrande(6) });
      expect(await misura({ token, scrivi: (r) => righe.push(r), fetchFn: finto.fetchFn }), token).toBe(1);
      expect(finto.chiamate).toHaveLength(0);
      expect(righe).toEqual([
        'Il testo incollato non è una chiave ClickUp: deve iniziare con pk_ e non avere spazi.',
        'ESITO: ERRORE chiave_formato_errato misura-proforme',
      ]);
    }
  });

  it('401 per il workspace: codice diverso dalla chiave non valida, senza messaggio', async () => {
    for (const ECODE of ['OAUTH_023', 'OAUTH_026', 'OAUTH_027']) {
      const r = await esegui({ intercetta: () => new Response(JSON.stringify({ err: 'Team segreto', ECODE }), { status: 401 }) });
      expect(r.righe.at(-1), ECODE).toBe('ESITO: ERRORE workspace_non_autorizzato misura-proforme');
      expect(r.uscita).not.toContain('segreto');
    }
  });

  it('errori: solo un codice, esito e uscita 1', async () => {
    const casi: [string, Partial<OpzioniFinto>, Partial<Parameters<typeof misura>[0]>][] = [
      ['chiave_rifiutata', { intercetta: () => new Response('{"err":"Token segreto invalid"}', { status: 401 }) }, {}],
      ['rete_assente', { intercetta: () => { throw new Error('ENOTFOUND segreto'); } }, {}],
      ['nessun_progetto_adatto', { task: progettoGrande(6).filter((t) => t.id !== 'p1') }, {}],
      ['tempo_scaduto', { rispostaMs: 200 }, { limiteMs: 50 }],
    ];
    for (const [codice, opzioni, extra] of casi) {
      const r = await esegui(opzioni, extra);
      expect(r.codice, codice).toBe(1);
      expect(r.righe.at(-1), codice).toBe(`ESITO: ERRORE ${codice} misura-proforme`);
    }
  }, 60_000);

  it('se la scelta dei progetti ha consumato la finestra, aspetta prima di misurare e lo dice', async () => {
    const r = await esegui({ riempitivo: 4500 });
    expect(r.uscita).toMatch(/aspetto \d+\.\d s per restare sotto 50/);
    // Con quel riempitivo la lista ha troppe pagine: ripiego totale, quindi niente confronto.
    expect(r.uscita).toContain('troppe_pagine=6');
    expect(r.codice).toBe(3);
  });

  it('con la coda vera non supera mai 50 richieste in 60 secondi, anche con due progetti da 30 sottotask', async () => {
    vi.useFakeTimers();
    const secondo = progettoGrande(30)
      .filter((t) => t.id !== 'cli1')
      .map((t) => ({ ...t, id: `b-${t.id}`, ...(t.parent ? { parent: `b-${t.parent}` } : {}) }));
    const finto = clickUpHttpFinto({ task: [...progettoGrande(30), ...secondo] });
    const righe: string[] = [];
    const p = misura({ token: TOKEN, scrivi: (r) => righe.push(r), fetchFn: finto.fetchFn });
    await vi.advanceTimersByTimeAsync(170_000);
    expect(await p).toBe(0);
    expect(righe.join('\n')).toMatch(/aspetto \d+\.\d s per restare sotto 50/);
    const t = finto.chiamate.map((c) => c.t);
    expect(t.length).toBeGreaterThan(70);
    for (const x of t) expect(t.filter((y) => y >= x && y < x + 60_000).length).toBeLessThanOrEqual(50);
  });

  it('confrontaRighe: ordine, mancante, in più, descrizione, importo', () => {
    const riga = (titolo: string, importo = 1, descrizione = '') => ({ tipo: 'sottotask' as const, titolo, descrizione, importo });
    const oggi = [riga('a'), riga('b'), riga('c')];
    expect(Object.values(confrontaRighe(oggi, oggi))).toEqual([0, 0, 0, 0, 0]);
    expect(confrontaRighe(oggi, [riga('b'), riga('a'), riga('c')])).toMatchObject({ ordine: 1, mancante: 0, in_piu: 0 });
    expect(confrontaRighe(oggi, [riga('a'), riga('b', 2), riga('c', 1, 'x'), riga('d')])).toEqual({ ordine: 0, mancante: 0, in_piu: 1, descrizione: 1, importo: 1 });
    expect(confrontaRighe(oggi, [riga('a')])).toMatchObject({ mancante: 2 });
  });
});

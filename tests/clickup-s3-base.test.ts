// S3-0: strato ClickUp cablato nel portale, parent e relazioni nelle task CRM, Business condiviso col worker, scoperta dei campi per nome.
// Nessuna chiamata a ClickUp vero: fetch finto e ClickUpFinto; nessun dato personale nei log.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { attivitaDiVoce, businessDiAttivita, campoBusiness, nomiDellAttivita, opzionePerNome as opzionePerNomeCondivisa } from '../src/business-clickup.js';
import { CAMPI_CLIENTE_ATTESI, scopriCampiCliente, scopriCampoClienteDocumenti, scopriCampoProgettoDocumenti } from '../src/clickup-campi.js';
import { CacheClickUp, creaPortaleClickUp, creaStratoPortale, ErroreClickUpNonDisponibile } from '../src/clickup-cache.js';
import { creaClickUp, ErroreClickUp, relazioniCampo, taskCrm, valoreCampo, type CampoLista } from '../src/clickup.js';
import type { Documento } from '../src/documenti.js';
import { opzionePerNome as opzionePerNomeWorker, sceltaBusiness, type DepsWorker } from '../src/worker.js';
import { ClickUpFinto, admin, cfgTest, costruisci, notificheFinte, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const query = (url: string) => new URL(url).searchParams;
function fetchFinto(risposta: (url: string) => Response) {
  const chiamate: string[] = [];
  const fetchFn = (async (url: string) => {
    chiamate.push(String(url));
    return risposta(String(url));
  }) as unknown as typeof fetch;
  return { chiamate, fetchFn };
}
const client = (fetchFn: typeof fetch) => creaClickUp({ token: 'tk-segreto', apiUrl: 'https://cu.test/api/v2', rpm: 6000, campi: cfgTest().clickup!.campi, fetchFn });

describe('cablaggio dello strato ClickUp nel portale', () => {
  it('con ClickUp: portale e cache creati con la configurazione (cfg.clickup.cache); le letture passano in corsia interattiva e dalla cache', async () => {
    const finto = new ClickUpFinto();
    finto.aggiungiCrm('lista-clienti', { id: 'c1', nome: 'Cliente di prova' });
    const { app, portale, cache } = await costruisci({ pool, clickup: finto });
    try {
      expect(portale).toBeDefined();
      expect(cache).toBeDefined();
      expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
      const a = await portale!.task('c1');
      const b = await portale!.task('c1');
      expect(a.valore.id).toBe('c1');
      expect(b.valore).toBe(a.valore); // dalla cache: stesso oggetto
      expect(finto.chiamate).toBe(1);
      expect(finto.perCategoria).toEqual({ interattiva: 1, background: 0 }); // il portale non tocca la corsia del worker
      expect(cache!.dimensione).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('la cache usa i limiti di cfg.clickup.cache: un elenco più grande di CLICKUP_CACHE_MAX_ELEMENTI non si tiene', async () => {
    const finto = new ClickUpFinto();
    for (let i = 0; i < 12; i++) finto.aggiungiCrm('lista-clienti', { id: `c${i}`, nome: `n${i}` });
    const cfg = cfgTest({ CLICKUP_CACHE_MAX_ELEMENTI: '10' });
    expect(cfg.clickup!.cache.maxElementi).toBe(10);
    const { app, portale, cache } = await costruisci({ pool, cfg, clickup: finto });
    try {
      expect((await portale!.elenco('lista-clienti')).valore).toHaveLength(12);
      expect(cache!.dimensione).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('senza ClickUp il portale funziona come prima: nessuno strato, nessun errore', async () => {
    const { app, portale, cache } = await costruisci({ pool });
    try {
      expect(portale).toBeUndefined();
      expect(cache).toBeUndefined();
      expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('creaStratoPortale: la scrittura passa dallo strato e invalida la cache; la corsia background non viene toccata', async () => {
    const finto = new ClickUpFinto();
    finto.aggiungiCrm('L', { id: 'k1', nome: 'k' });
    const { portale, cache } = creaStratoPortale(finto, cfgTest().clickup!.cache);
    await portale.elenco('L');
    expect(cache.dimensione).toBe(1);
    await portale.crea('L', { nome: 'nuova', descrizione: '', campi: [] });
    expect(cache.dimensione).toBe(0);
    expect(finto.perCategoria.background).toBe(0);
  });

  it('campiLista e nomeSpazio del portale: ClickUp giù = ErroreClickUpNonDisponibile (502), mai l\'errore grezzo', async () => {
    const finto = new ClickUpFinto();
    const { portale } = creaStratoPortale(finto, cfgTest().clickup!.cache);
    expect((await portale.nomeSpazio('901510121735'))).toBe('reti');
    expect((await portale.campiLista('L')).map((c) => c.name)).toEqual(finto.opzioni.map((c) => c.name));
    finto.giu = true;
    await expect(portale.campiLista('L')).rejects.toBeInstanceOf(ErroreClickUpNonDisponibile);
    await expect(portale.nomeSpazio('901510121735')).rejects.toBeInstanceOf(ErroreClickUpNonDisponibile);
    finto.giu = false;
    await expect(portale.nomeSpazio('nessuno')).rejects.toBeInstanceOf(ErroreClickUp); // 404: richiesta sbagliata, non un guasto
    expect(finto.perCategoria.background).toBe(0); // tutto in corsia interattiva
  });
});

describe('TaskCrm.parent e lettura delle sole task padre', () => {
  const lista = [
    { id: 'p1', name: 'Cliente 1', status: { status: 'to do' }, parent: null },
    { id: 's1', name: 'Referente 1', status: { status: 'to do' }, parent: 'p1' },
    { id: 'p2', name: 'Cliente 2', status: { status: 'to do' } },
  ];

  it('taskCrm riporta il parent (null per le task di primo livello)', () => {
    expect(lista.map((t) => taskCrm(t).parent)).toEqual([null, 'p1', null]);
    expect(taskCrm({ id: 'x', parent: 12345 as unknown as string }).parent).toBe('12345');
  });

  it('di default task e subtask insieme (subtasks=true), con soloPadri solo i padri (subtasks=false e filtro anche qui)', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => json({ tasks: lista, last_page: true }));
    const cu = client(fetchFn);
    const tutte = await cu.elencaTaskCrm('L1', { archiviate: false });
    expect(tutte.map((t) => [t.id, t.parent])).toEqual([['p1', null], ['s1', 'p1'], ['p2', null]]);
    expect(query(chiamate[0]!).get('subtasks')).toBe('true');
    // ClickUp che ignora subtasks=false e restituisce comunque la subtask: la scarta il servizio
    const padri = await cu.elencaTaskCrm('L1', { archiviate: false, soloPadri: true });
    expect(padri.map((t) => t.id)).toEqual(['p1', 'p2']);
    expect(query(chiamate[1]!).get('subtasks')).toBe('false');
  });

  it('il filtro sui campi e quello sui padri si sommano; elencaTask (documenti) non cambia', async () => {
    const { chiamate, fetchFn } = fetchFinto(() => json({ tasks: lista, last_page: true }));
    const cu = client(fetchFn);
    await cu.elencaTask('L1', { archiviate: false });
    expect(query(chiamate[0]!).get('subtasks')).toBe('true');
  });

  it('ClickUpFinto: soloPadri e parent coerenti con lo strato vero', async () => {
    const finto = new ClickUpFinto();
    finto.aggiungiCrm('LC', { id: 'p1', nome: 'cliente' });
    finto.aggiungiCrm('LC', { id: 's1', nome: 'referente', parent: 'p1' });
    const creata = await finto.creaTask('LC', { nome: 'referente 2', descrizione: '', campi: [], parent: 'p1' });
    expect((await finto.elencaTaskCrm('LC')).map((t) => [t.id, t.parent])).toEqual([['p1', null], ['s1', 'p1'], [creata, 'p1']]);
    expect((await finto.elencaTaskCrm('LC', { soloPadri: true })).map((t) => t.id)).toEqual(['p1']);
    const padre = await finto.leggiTask('p1');
    expect(padre.sottotask.map((t) => t.id).sort()).toEqual(['s1', creata].sort());
    expect((await finto.leggiTask('s1')).parent).toBe('p1');
  });

  it('dal portale: stessa lista con e senza soloPadri sono due elenchi in cache distinti', async () => {
    const finto = new ClickUpFinto();
    finto.aggiungiCrm('LC', { id: 'p1', nome: 'cliente' });
    finto.aggiungiCrm('LC', { id: 's1', nome: 'referente', parent: 'p1' });
    const portale = creaPortaleClickUp(finto, new CacheClickUp());
    expect((await portale.elenco('LC', { soloPadri: true })).valore.map((t) => t.id)).toEqual(['p1']);
    expect((await portale.elenco('LC')).valore.map((t) => t.id)).toEqual(['p1', 's1']);
    expect(finto.chiamate).toBe(2);
    await portale.elenco('LC', { soloPadri: true });
    expect(finto.chiamate).toBe(2); // dalla cache
  });
});

describe('campi relazione con il nome della task collegata', () => {
  // Forma reale del valore [DA VERIFICARE]: si assume `[{ id, name, ... }]`.
  const rel = (type: string, value: unknown) => ({ id: 'F-REL', type, value });

  it('relazioniCampo: id e nome (se c\'è); valoreCampo continua a dare i soli id', () => {
    for (const tipo of ['tasks', 'list_relationship']) {
      const c = rel(tipo, [{ id: 'a1', name: 'Azienda Uno', status: { status: 'x' } }, { id: 'b2' }, { id: 'c3', name: '  ' }]);
      expect(relazioniCampo(c)).toEqual([{ id: 'a1', nome: 'Azienda Uno' }, { id: 'b2' }, { id: 'c3' }]);
      expect(valoreCampo(c)).toEqual(['a1', 'b2', 'c3']);
    }
  });

  it('nessuna relazione: campo di altro tipo, valore assente o vuoto, voci senza id', () => {
    expect(relazioniCampo({ id: 'x', type: 'short_text', value: [{ id: 'a', name: 'n' }] })).toBeNull();
    expect(relazioniCampo(rel('tasks', undefined))).toBeNull();
    expect(relazioniCampo(rel('tasks', []))).toBeNull();
    expect(relazioniCampo(rel('tasks', [{ name: 'senza id' }, null]))).toBeNull();
    expect(relazioniCampo(rel('tasks', 'testo'))).toBeNull();
  });

  it('taskCrm: campi con gli id come prima, relazioni con i nomi; i campi non relazione non compaiono in relazioni', () => {
    const t = taskCrm({ id: 'doc1', custom_fields: [rel('tasks', [{ id: 'cli1', name: 'Cliente Srl' }]), { id: 'F-TXT', type: 'short_text', value: 'ciao' }] });
    expect(t.campi).toEqual({ 'F-REL': ['cli1'], 'F-TXT': 'ciao' });
    expect(t.relazioni).toEqual({ 'F-REL': [{ id: 'cli1', nome: 'Cliente Srl' }] });
    expect(taskCrm({ id: 'x' }).relazioni).toEqual({});
  });
});

describe('Business condiviso (id spazio <-> voce), stessi risultati del worker', () => {
  const campo = (...nomi: string[]): CampoLista => ({ id: 'F-BIZ', name: 'Business', type: 'drop_down', options: nomi.map((n, i) => ({ id: `o${i}`, name: n })) });
  const nomiSpazio: [string, string][] = [['901510121735', 'reti'], ['90158195857', 'Visual'], ['1201170000006998', 'heyciar.it'], ['900000000009', 'Altro spazio']];
  const finto = () => {
    const f = new ClickUpFinto();
    f.nomiSpazio = new Map(nomiSpazio);
    return f;
  };

  /** La logica com'era nel worker prima dell'estrazione: l'oracolo del confronto. */
  async function vecchia(api: ClickUpFinto, campi: CampoLista[], business: string) {
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const c = campi.find((x) => norm(x.name) === 'business');
    if (!c) return 'campo_mancante';
    let nomi = [business, business.split('.')[0] ?? ''].filter(Boolean);
    if (/^\d+$/.test(business)) {
      try {
        const s = await api.nomeSpazio(business);
        nomi = [s, s.split('.')[0] ?? ''].filter(Boolean);
      } catch (e) {
        if (!(e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && e.status !== 429)) throw e;
        nomi = [];
      }
    }
    const op = opzionePerNomeWorker(c, nomi);
    return op ? `${c.id}:${op}` : 'voce_mancante';
  }

  const casi: [CampoLista[], string][] = [];
  for (const campi of [[campo('visual', 'reti', 'heyciar')], [campo('Visual', 'RETI', 'heyciar.it')], [campo('reti.gazzolaelia.it')], [campo('visual')], [{ ...campo('reti'), name: 'Business unit' }], []] as CampoLista[][])
    for (const b of ['901510121735', '90158195857', '1201170000006998', '900000000009', '999999999999', 'reti.gazzolaelia.it', 'serrandasu.it', 'visual', ''])
      casi.push([campi, b]);

  it('businessDiAttivita e sceltaBusiness del worker coincidono con la logica di prima su ogni caso', async () => {
    let confronti = 0;
    for (const [campi, business] of casi) {
      const api = finto();
      const atteso = await vecchia(api, campi, business);
      const r = await businessDiAttivita(api, campi, business);
      expect(r.ok ? `${r.campoId}:${r.opzioneId}` : r.motivo, JSON.stringify({ campi, business })).toBe(atteso);
      // il worker: stessa scelta (o niente) e avvisi coerenti
      const notif = notificheFinte();
      const deps = { api, notif } as unknown as DepsWorker;
      const scelta = business ? await sceltaBusiness(deps, 'L', { business } as Documento, campi) : undefined;
      if (business) {
        const trovata = atteso.includes(':');
        expect(trovata ? `${scelta?.campoId}:${scelta?.opzioneId}` : scelta).toBe(trovata ? atteso : undefined);
        expect(notif.lista.map((n) => n.codice)).toEqual(atteso === 'campo_mancante' ? ['clickup_campo_business_mancante'] : atteso === 'voce_mancante' ? ['clickup_business_voce_mancante'] : []);
      } else expect(scelta).toBeUndefined();
      confronti++;
    }
    expect(confronti).toBe(casi.length);
  });

  it('ClickUp giù sul nome dello spazio: l\'errore sale (si ritenta), non diventa "voce mancante"', async () => {
    const api = finto();
    api.giu = true;
    await expect(businessDiAttivita(api, [campo('reti')], '901510121735')).rejects.toBeInstanceOf(ErroreClickUp);
    // senza il campo non si chiama nemmeno ClickUp (come nel worker)
    const api2 = finto();
    expect(await businessDiAttivita(api2, [], '901510121735')).toEqual({ ok: false, motivo: 'campo_mancante', spazio: '' });
    expect(api2.chiamate).toBe(0);
  });

  it('opzionePerNome è la stessa funzione del worker (riesportata); campoBusiness e nomiDellAttivita', async () => {
    expect(opzionePerNomeWorker).toBe(opzionePerNomeCondivisa);
    expect(campoBusiness([{ id: 'a', name: 'Altro', type: 'text', options: [] }, campo('x')])?.id).toBe('F-BIZ');
    expect(await nomiDellAttivita(finto(), '1201170000006998')).toEqual({ nomi: ['heyciar.it', 'heyciar'], spazio: 'heyciar.it' });
    expect(await nomiDellAttivita(finto(), '999')).toEqual({ nomi: [], spazio: '' });
    expect(await nomiDellAttivita(finto(), 'reti.gazzolaelia.it')).toEqual({ nomi: ['reti.gazzolaelia.it', 'reti'], spazio: '' });
  });

  it('verso opposto: voce Business -> id dello spazio tra le attività date; ambigua o sconosciuta = undefined', async () => {
    const api = finto();
    const attivita = ['901510121735', '90158195857', '1201170000006998'];
    expect(await attivitaDiVoce(api, 'reti', attivita)).toBe('901510121735');
    expect(await attivitaDiVoce(api, 'VISUAL', attivita)).toBe('90158195857');
    expect(await attivitaDiVoce(api, 'heyciar', attivita)).toBe('1201170000006998');
    expect(await attivitaDiVoce(api, 'serrandasu', attivita)).toBeUndefined();
    // due attività con lo stesso nome: non si indovina
    api.nomiSpazio.set('900000000009', 'Reti');
    expect(await attivitaDiVoce(api, 'reti', [...attivita, '900000000009'])).toBeUndefined();
    // uno spazio che non esiste (404) si salta
    expect(await attivitaDiVoce(api, 'reti', ['999999', ...attivita])).toBe('901510121735');
  });
});

describe('scoperta dei campi per nome, con sovrascrittura', () => {
  const f = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `${id}-${o}`, name: o })) });
  // Struttura reale della lista CLIENTI (letta da Elia il 2026-12-08, #80)
  const CAMPI_REALI: CampoLista[] = [
    f('x-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
    f('x-note', 'note interne', 'text'),
    f('x-piva', 'P.iva', 'short_text'),
    f('x-cf', 'C.F.', 'short_text'),
    f('x-mail', 'email lavoro', 'email'),
    f('x-tel', 'telefono', 'phone'),
    f('x-cell', 'cellulare', 'phone'),
    f('x-az', 'Azienda', 'short_text'),
    f('x-nome', 'nome', 'short_text'),
    f('x-cogn', 'Cognome', 'short_text'),
    f('x-ind', 'Indirizzo', 'short_text'),
    f('x-pec', 'pec', 'short_text'),
    f('x-sdi', 'sdi', 'short_text'),
    f('x-prog', 'progetti collegati', 'tasks'),
    f('x-ruolo', 'Ruolo', 'drop_down', ['titolare', 'amministrativo']),
    f('x-area', 'AREA', 'drop_down', ['a']),
  ];
  const crmDa = (extra: Record<string, string | undefined>) => cfgTest({ CLICKUP_CLIENTI_CAMPO_EMAIL_ID: undefined, CLICKUP_CLIENTI_CAMPO_PIVA_ID: undefined, CLICKUP_CLIENTI_CAMPO_CF_ID: undefined, CLICKUP_CLIENTI_CAMPO_TELEFONO_ID: undefined, CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: undefined, ...extra }).crm!;
  const conCampi = (campi: CampoLista[]) => {
    const finto = new ClickUpFinto();
    finto.campiPerLista.set('lista-clienti', campi);
    return finto;
  };

  it('senza variabili: tutti i campi per nome (maiuscole, punti e spazi non contano), Business con le sue voci', async () => {
    const r = await scopriCampiCliente(conCampi(CAMPI_REALI), crmDa({}));
    expect(r.ids).toEqual({
      business: 'x-biz', note: 'x-note', partitaIva: 'x-piva', email: 'x-mail', telefono: 'x-tel', cellulare: 'x-cell', codiceFiscale: 'x-cf',
      azienda: 'x-az', nome: 'x-nome', cognome: 'x-cogn', indirizzo: 'x-ind', pec: 'x-pec', sdi: 'x-sdi', progettiCollegati: 'x-prog', ruolo: 'x-ruolo',
    });
    expect(Object.keys(r.ids).sort()).toEqual(Object.keys(CAMPI_CLIENTE_ATTESI).sort());
    expect(r.mancanti).toEqual([]);
    expect(r.ambigui).toEqual([]);
    expect(r.incerti).toEqual([]);
    expect(r.campoBusiness?.options.map((o) => o.name)).toEqual(['visual', 'reti', 'heyciar']);
    expect(r.campoRuolo?.options.map((o) => o.name)).toEqual(['titolare', 'amministrativo']);
  });

  it('le variabili CLICKUP_CLIENTI_CAMPO_* esistenti valgono più del nome, anche se il campo non è nella lista; le note non hanno variabile', async () => {
    const crm = crmDa({ CLICKUP_CLIENTI_CAMPO_EMAIL_ID: 'ovr-mail', CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: 'x-biz' });
    expect(crm.campiClienti.email).toBe('ovr-mail');
    const r = await scopriCampiCliente(conCampi(CAMPI_REALI), crm);
    expect(r.ids.email).toBe('ovr-mail');
    expect(r.ids.partitaIva).toBe('x-piva'); // le altre per nome
    expect(r.ids.note).toBe('x-note');
    expect(r.campoBusiness?.id).toBe('x-biz');
    // Business sovrascritto con un id che non è nella lista: l'id si usa lo stesso, ma non ci sono voci da tradurre
    const r2 = await scopriCampiCliente(conCampi(CAMPI_REALI), crmDa({ CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: 'ovr-biz' }));
    expect(r2.ids.business).toBe('ovr-biz');
    expect(r2.campoBusiness).toBeUndefined();
  });

  it('telefono e cellulare sono due campi distinti: un solo "cellulare" non vale come telefono; campi mancanti elencati, mai id inventati', async () => {
    const r = await scopriCampiCliente(conCampi([f('b', 'Business', 'drop_down'), f('n', 'note interne', 'text'), f('t', 'cellulare', 'phone'), f('r', 'Ragione sociale', 'short_text')]), crmDa({}));
    expect(r.ids).toEqual({ business: 'b', note: 'n', cellulare: 't', azienda: 'r' });
    expect(r.mancanti).toEqual(['partitaIva', 'email', 'telefono', 'codiceFiscale', 'nome', 'cognome', 'indirizzo', 'pec', 'sdi', 'progettiCollegati', 'ruolo']);
  });

  it('più campi con lo stesso nome: vince il tipo atteso; se non basta si prende il primo e si segnala come ambiguo', async () => {
    const r = await scopriCampiCliente(conCampi([f('e1', 'email lavoro', 'short_text'), f('e2', 'email lavoro', 'email'), f('t1', 'telefono', 'phone'), f('t2', 'telefono', 'phone')]), crmDa({}));
    expect(r.ids.email).toBe('e2');
    expect(r.ids.telefono).toBe('t1');
    expect(r.ambigui).toEqual(['telefono']);
  });

  it('senza lista CLIENTI (CRM spento) non si chiama ClickUp: tutti mancanti', async () => {
    const finto = conCampi(CAMPI_REALI);
    const r = await scopriCampiCliente(finto, undefined);
    expect(r.mancanti).toEqual(Object.keys(CAMPI_CLIENTE_ATTESI));
    expect(r.ids).toEqual({});
    expect(finto.chiamate).toBe(0);
    expect(cfgTest({ CLICKUP_LIST_ID_CLIENTI: undefined }).crm).toBeUndefined();
  });

  it('il campo cliente dei documenti: solo variabile o nome (tra i campi relazione); mai per tipo; più campi con quel nome = ambiguo', async () => {
    const REL = (id: string, nome: string) => f(id, nome, 'tasks');
    const finto = new ClickUpFinto();
    finto.campiPerLista.set('docs', [f('d-cli-testo', 'Cliente', 'short_text'), REL('d-prog', 'Progetto'), REL('d-cli', 'Cliente')]);
    expect(await scopriCampoClienteDocumenti(finto, 'docs', { sovrascrittura: 'ovr' })).toEqual({ id: 'ovr', origine: 'sovrascrittura' });
    expect(finto.chiamate).toBe(0);
    expect(await scopriCampoClienteDocumenti(finto, 'docs')).toEqual({ id: 'd-cli', origine: 'nome' }); // il campo di testo omonimo non conta
    // un solo campo relazione, ma col nome sbagliato: non si sceglie per tipo
    finto.campiPerLista.set('docs2', [REL('d-prog', 'Progetto'), f('d-x', 'Anagrafica', 'list_relationship')]);
    expect(await scopriCampoClienteDocumenti(finto, 'docs2')).toEqual({ origine: 'assente' });
    finto.campiPerLista.set('docs3', [REL('a', 'Alfa'), REL('b', 'Beta')]);
    expect(await scopriCampoClienteDocumenti(finto, 'docs3')).toEqual({ origine: 'assente' });
    finto.campiPerLista.set('docs4', [REL('p', 'Proforma collegata')]);
    expect(await scopriCampoClienteDocumenti(finto, 'docs4')).toEqual({ origine: 'assente' });
    // due campi relazione chiamati Cliente / Clienti: ambiguo, nessun id
    finto.campiPerLista.set('docs5', [REL('c1', 'Cliente'), f('c2', 'Clienti', 'list_relationship')]);
    expect(await scopriCampoClienteDocumenti(finto, 'docs5')).toEqual({ origine: 'assente', ambiguo: true });
  });

  it('struttura reale dei documenti: cliente-rif e progetto-rif trovati per nome, e non scambiati con il campo "cliente" della lista progetti', async () => {
    const REL = (id: string, nome: string) => f(id, nome, 'list_relationship');
    const finto = new ClickUpFinto();
    // "proforme e fatture" 901518874514: cliente-rif -> CLIENTI, progetto-rif -> 3d e Rendering (più i campi di testo email e ragione)
    finto.campiPerLista.set('docs', [f('d-mail', 'emailcliente', 'email'), f('d-rag', 'ragione', 'short_text'), REL('d-cli', 'cliente-rif'), REL('d-prog', 'progetto-rif')]);
    // "3d e Rendering" 901517931489: campo "cliente" verso CLIENTI
    finto.campiPerLista.set('progetti', [REL('p-cli', 'cliente')]);
    expect(await scopriCampoClienteDocumenti(finto, 'docs')).toEqual({ id: 'd-cli', origine: 'nome' });
    expect(await scopriCampoProgettoDocumenti(finto, 'docs')).toEqual({ id: 'd-prog', origine: 'nome' });
    // nella lista dei documenti il progetto non è mai preso per cliente e viceversa; il "cliente" della lista progetti non è un progetto
    expect(await scopriCampoProgettoDocumenti(finto, 'progetti')).toEqual({ origine: 'assente' });
    expect(await scopriCampoClienteDocumenti(finto, 'progetti')).toEqual({ id: 'p-cli', origine: 'nome' });
    // senza cliente-rif il campo progetto-rif non diventa il cliente (mai per tipo)
    finto.campiPerLista.set('solo-prog', [REL('d-prog', 'progetto-rif')]);
    expect(await scopriCampoClienteDocumenti(finto, 'solo-prog')).toEqual({ origine: 'assente' });
    expect(await scopriCampoProgettoDocumenti(finto, 'solo-prog')).toEqual({ id: 'd-prog', origine: 'nome' });
  });

  it('campo progetto dei documenti: sovrascrittura CLICKUP_CAMPO_PROGETTO_ID, tipo non relazione ignorato, più campi con quel nome = ambiguo (fail closed)', async () => {
    const finto = new ClickUpFinto();
    finto.campiPerLista.set('docs', [f('t', 'progetto-rif', 'short_text'), f('r', 'Progetto collegato', 'list_relationship')]);
    expect(await scopriCampoProgettoDocumenti(finto, 'docs', { sovrascrittura: 'ovr-prog' })).toEqual({ id: 'ovr-prog', origine: 'sovrascrittura' });
    expect(finto.chiamate).toBe(0);
    expect(await scopriCampoProgettoDocumenti(finto, 'docs')).toEqual({ origine: 'assente' });
    finto.campiPerLista.set('doppio', [f('a', 'progetto-rif', 'tasks'), f('b', 'Progetto-rif', 'list_relationship')]);
    expect(await scopriCampoProgettoDocumenti(finto, 'doppio')).toEqual({ origine: 'assente', ambiguo: true });
    const cfg = cfgTest({ CLICKUP_CAMPO_PROGETTO_ID: 'campo-progetto-env' });
    expect(await scopriCampoProgettoDocumenti(finto, 'docs', { sovrascrittura: cfg.clickup!.campi.progetto })).toEqual({ id: 'campo-progetto-env', origine: 'sovrascrittura' });
  });

  it('campo trovato per nome ma di tipo inatteso: l\'id c\'è e il campo è segnalato in "incerti"', async () => {
    const r = await scopriCampiCliente(
      conCampi([f('b', 'Business', 'short_text'), f('n', 'note interne', 'text'), f('m', 'email lavoro', 'email'), f('t', 'telefono', 'number')]),
      crmDa({}),
    );
    expect(r.ids).toMatchObject({ business: 'b', note: 'n', email: 'm', telefono: 't' });
    expect(r.incerti).toEqual(['business', 'telefono']);
    expect((await scopriCampiCliente(conCampi(CAMPI_REALI), crmDa({}))).incerti).toEqual([]);
    // sovrascrittura da variabile: il tipo non si controlla (l'id lo ha scelto Elia)
    expect((await scopriCampiCliente(conCampi([f('b', 'Business', 'short_text')]), crmDa({ CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: 'b' }))).incerti).toEqual([]);
  });

  it('CLICKUP_CAMPO_CLIENTE_ID esistente come sovrascrittura (cfg.clickup.campi.cliente)', async () => {
    const cfg = cfgTest({ CLICKUP_CAMPO_CLIENTE_ID: 'campo-cliente-env' });
    const finto = new ClickUpFinto();
    expect(await scopriCampoClienteDocumenti(finto, cfg.clickup!.listId.fattura, { sovrascrittura: cfg.clickup!.campi.cliente })).toEqual({ id: 'campo-cliente-env', origine: 'sovrascrittura' });
  });
});

describe('ClickUpFinto: scritture sulle task CRM', () => {
  it('impostaCampo su una task CRM la aggiorna e la rende "modificata ora"; null svuota; creaTask in lista CRM compare con parent', async () => {
    const finto = new ClickUpFinto();
    const vecchia = new Date('2020-01-01');
    finto.aggiungiCrm('LC', { id: 'p1', nome: 'cliente', modificata: vecchia });
    await finto.impostaCampo('p1', 'F-NOTE', 'nota nuova');
    await finto.impostaCampo('p1', 'F-TAG', ['a', 'b']);
    let t = (await finto.elencaTaskCrm('LC', { modificateDopo: new Date('2021-01-01') }))[0]!;
    expect(t.campi).toEqual({ 'F-NOTE': 'nota nuova', 'F-TAG': ['a', 'b'] });
    await finto.impostaCampo('p1', 'F-NOTE', null);
    t = (await finto.elencaTaskCrm('LC'))[0]!;
    expect(t.campi['F-NOTE']).toBeNull();
    // task creata dal servizio: impostaCampo la aggiorna e un campo svuotato non diventa la stringa "null"
    const id = await finto.creaTask('LC', { nome: 'ref', descrizione: '', campi: [{ id: 'F-NOTE', value: 'x' }], parent: 'p1' });
    await finto.impostaCampo(id, 'F-NOTE', null);
    const r = (await finto.elencaTaskCrm('LC')).find((x) => x.id === id)!;
    expect(r.parent).toBe('p1');
    expect(r.campi['F-NOTE']).toBeNull();
  });

  it('campiLista per lista; relazioni con nome impostate dal test arrivano da elenco e da leggiTask', async () => {
    const finto = new ClickUpFinto();
    finto.campiPerLista.set('A', [{ id: 'a1', name: 'Solo A', type: 'text', options: [] }]);
    expect((await finto.campiLista('A')).map((c) => c.id)).toEqual(['a1']);
    expect((await finto.campiLista('B')).map((c) => c.id)).toEqual(finto.opzioni.map((c) => c.id));
    finto.aggiungiCrm('LD', { id: 'd1', nome: 'doc', relazioni: { 'F-CLI': [{ id: 'p1', nome: 'Cliente Srl' }] } });
    expect((await finto.leggiTask('d1')).relazioni['F-CLI']).toEqual([{ id: 'p1', nome: 'Cliente Srl' }]);
  });
});

describe('privacy: nessun dato personale nei log dello strato ClickUp', () => {
  it('con ClickUp che cade e dato scaduto, o senza dato, il log ha solo conteggi e tempi (mai nomi, email, id, liste)', async () => {
    const righe: string[] = [];
    const log = { warn: (o: object, m?: string) => void righe.push(JSON.stringify({ o, m })) };
    const finto = new ClickUpFinto();
    finto.aggiungiCrm('LISTA-SEGRETA-77', { id: 'TASK-SEGRETA-99', nome: 'Mario Rossi Srl', campi: { 'campo-email': 'mario.rossi@cliente.example', 'campo-piva': 'IT01234567890' } });
    const { portale } = creaStratoPortale(finto, { ttlMs: 1, maxVecchioMs: 60_000, maxElementi: 100, ricaricaCompletaMs: 600_000 }, log);
    await portale.task('TASK-SEGRETA-99');
    await portale.elenco('LISTA-SEGRETA-77');
    await new Promise((r) => setTimeout(r, 10)); // oltre il TTL
    finto.giu = true;
    expect((await portale.task('TASK-SEGRETA-99')).vecchio).toBe(true); // dato scaduto, ancora entro il massimo
    expect((await portale.elenco('LISTA-SEGRETA-77')).vecchio).toBe(true);
    await expect(portale.task('ALTRA-TASK-SEGRETA')).rejects.toBeInstanceOf(ErroreClickUpNonDisponibile);
    await expect(portale.cerca('LISTA-SEGRETA-77', 'campo-email', 'mario.rossi@cliente.example')).rejects.toBeInstanceOf(ErroreClickUpNonDisponibile);
    const testo = righe.join('\n');
    expect(righe.length).toBeGreaterThanOrEqual(3);
    for (const vietato of ['Mario', 'Rossi', 'mario.rossi', 'cliente.example', 'IT01234567890', 'SEGRETA', 'LISTA-', 'TASK-', 'campo-email']) expect(testo).not.toContain(vietato);
  });

  it('la scoperta dei campi non scrive nei log e non porta valori: solo id e nomi di campi', async () => {
    const finto = new ClickUpFinto();
    finto.campiPerLista.set('lista-clienti', [{ id: 'x-biz', name: 'Business', type: 'drop_down', options: [{ id: 'o1', name: 'reti' }] }]);
    const r = await scopriCampiCliente(finto, cfgTest().crm);
    const testo = JSON.stringify(r);
    expect(testo).not.toMatch(/@|IT\d{11}/);
    expect(Object.keys(r).sort()).toEqual(['ambigui', 'campoBusiness', 'campoRuolo', 'ids', 'incerti', 'mancanti']);
  });
});

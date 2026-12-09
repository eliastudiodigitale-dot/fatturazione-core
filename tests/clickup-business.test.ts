// Script del campo Business sulle task esistenti (scripts/clickup/business-esistenti.ts): fetch finto, orologio finto, nessuna rete.
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAMPO_PROGETTO_DOCUMENTI,
  ErroreHttp,
  LISTA_CLIENTI,
  LISTA_DOCUMENTI,
  LISTE_CRM,
  SPAZIO_PIVA,
  ATTIVITA_PER_SPAZIO,
  NOMI_VOCE,
  creaClient,
  creaDipendenzeReali,
  eSi,
  esegui,
  leggiArgomenti,
  opzionePerNome,
  ottieniToken,
  pulisciToken,
  type Dipendenze,
  type Opzioni,
} from '../scripts/clickup/business-esistenti.js';
import { opzionePerNome as opzionePerNomeWorker } from '../src/worker.js';
import type { CampoLista as CampoListaWorker } from '../src/clickup.js';

const TOKEN = 'pk_TOKEN_FINTO_DI_PROVA_0123456789';
// Valori che NON devono mai comparire in output né nei file
const VIETATI = ['SEGRETO-NOME-TASK', 'SEGRETO-DESCRIZIONE', 'SEGRETO-VALORE-CAMPO', 'SEGRETO-NOME-PERSONA', 'mario.rossi@cliente.example', 'SEGRETO-NOME-PROGETTO', 'SEGRETO-CORPO-ERRORE'];

const SP = { reti: '901510121735', visual: '90158195857', hey: '1201170000006998', piva: SPAZIO_PIVA };
const L_CRM1 = LISTE_CRM[0]!;
const L_CRM2 = LISTE_CRM[1]!;
const F_BIZ: Record<string, string> = { [LISTA_DOCUMENTI]: 'CF-BIZ-D', [LISTA_CLIENTI]: 'CF-BIZ-C', [L_CRM1]: 'CF-BIZ-1', [L_CRM2]: 'CF-BIZ-2' };
const F_REL_CLI = 'F-PROGETTI';

interface OpzioneFinta { id: string; name: string; orderindex: number }
const OPZ_STANDARD: OpzioneFinta[] = [
  { id: 'o-visual', name: 'visual', orderindex: 0 },
  { id: 'o-reti', name: 'Reti', orderindex: 1 },
  { id: 'o-hey', name: 'heyciar.it', orderindex: 2 },
  { id: 'o-x', name: 'SEGRETO-VALORE-CAMPO', orderindex: 3 },
];

interface TaskFinta {
  id: string;
  lista: string;
  archiviata?: boolean;
  parent?: string;
  /** Valore grezzo del Business come lo restituisce ClickUp (indice o id). */
  valore?: unknown;
  rel?: string[];
  /** Clienti collegati da un documento (campo relazione F-ALTRA). */
  cli?: string[];
}
type Progetto = { stato: number } | { spazio?: string; lista?: string };

function risposta(stato: number, corpo: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corpo), { status: stato, headers: { 'content-type': 'application/json', ...headers } });
}

interface Chiamata { t: number; metodo: string; path: string; body: string | null; auth: string | null }

interface Mondo {
  opzioni?: Record<string, OpzioneFinta[]>;
  senzaBusiness?: string[];
  paginaDa?: number;
  relazioniClienti?: string[];
  /** Tipo dei campi relazione di CLIENTI (default list_relationship; "tasks" = relazione generica). */
  tipoRelCli?: string;
  /** Campi in più per lista (id, nome, tipo), per provare l'elenco dei campi. */
  campiExtra?: Record<string, { id: string; name: string; type: string }[]>;
  task?: TaskFinta[];
  progetti?: Record<string, Progetto>;
  speciale?: (metodo: string, path: string, n: number, body: unknown) => Response | undefined;
  prima?: (metodo: string, path: string) => void;
}

const TASK_STANDARD: TaskFinta[] = [
  { id: 'D1', lista: LISTA_DOCUMENTI, rel: ['P-reti'] }, // -> scrivi reti
  { id: 'D2', lista: LISTA_DOCUMENTI, rel: ['P-visual'], valore: 0 }, // indice 0 = visual: già a posto
  { id: 'D3', lista: LISTA_DOCUMENTI, rel: ['P-reti'], valore: 'o-visual' }, // conflitto (id)
  { id: 'D4', lista: LISTA_DOCUMENTI, rel: ['P-reti', 'P-visual'] }, // piu_spazi
  { id: 'D5', lista: LISTA_DOCUMENTI, rel: [] }, // nessun_progetto
  { id: 'D6', lista: LISTA_DOCUMENTI, rel: ['P-piva'] }, // solo_piva
  { id: 'D7', lista: LISTA_DOCUMENTI, rel: ['P-ignoto'] }, // spazio_sconosciuto
  { id: 'D8', lista: LISTA_DOCUMENTI, rel: ['P-404'] }, // progetto_non_leggibile
  { id: 'D9', lista: LISTA_DOCUMENTI, parent: 'D1', rel: ['P-reti'] }, // subtask: saltata
  { id: 'D10', lista: LISTA_DOCUMENTI, archiviata: true, rel: ['P-reti2'] }, // archiviata: scrivi reti
  { id: 'D11', lista: LISTA_DOCUMENTI, rel: ['P-senzaspazio'] }, // spazio dalla lista: visual
  { id: 'D12', lista: LISTA_DOCUMENTI, rel: ['P-reti', 'P-reti2'] }, // stesso spazio: scrivi reti
  { id: 'D13', lista: LISTA_DOCUMENTI, rel: ['P-nulla'] }, // né spazio né lista: non leggibile
  { id: 'D14', lista: LISTA_DOCUMENTI, rel: ['P-reti'], valore: 3 }, // conflitto con opzione estranea
  { id: 'D15', lista: LISTA_DOCUMENTI, rel: ['P-ignoto'], valore: 1 }, // non deducibile, Business compilato
  { id: 'C1', lista: LISTA_CLIENTI, rel: ['P-hey'] }, // scrivi heyciar
  { id: 'C2', lista: LISTA_CLIENTI, rel: ['P-reti'], valore: 1 }, // già a posto
  { id: 'C3', lista: LISTA_CLIENTI, parent: 'C1', rel: [] }, // referente: saltata
  { id: 'C4', lista: LISTA_CLIENTI, rel: [] }, // nessun_progetto
  { id: 'M1', lista: L_CRM1, valore: 2 },
  { id: 'M2', lista: L_CRM1, valore: 'o-reti' },
  { id: 'M3', lista: L_CRM1 },
  { id: 'M4', lista: L_CRM1, parent: 'M3' },
  { id: 'N1', lista: L_CRM2 },
];

const PROGETTI_STANDARD: Record<string, Progetto> = {
  'P-reti': { spazio: SP.reti },
  'P-reti2': { spazio: SP.reti },
  'P-visual': { spazio: SP.visual },
  'P-hey': { spazio: SP.hey },
  'P-piva': { spazio: SP.piva },
  'P-ignoto': { spazio: '55555' },
  'P-404': { stato: 404 },
  'P-senzaspazio': { lista: 'LX' },
  'P-nulla': {},
};

function ambiente(mondo: Mondo = {}) {
  let t = 1_000_000;
  const chiamate: Chiamata[] = [];
  const file = new Map<string, string>();
  const righe: string[] = [];
  const conteggioPath = new Map<string, number>();
  const tasks: TaskFinta[] = (mondo.task ?? TASK_STANDARD).map((x) => ({ ...x }));
  const progetti = mondo.progetti ?? PROGETTI_STANDARD;
  const opzioniPer = (lista: string) => mondo.opzioni?.[lista] ?? OPZ_STANDARD;
  const senza = new Set(mondo.senzaBusiness ?? [L_CRM2]);
  const relCli = mondo.relazioniClienti ?? [F_REL_CLI];

  const serializza = (x: TaskFinta): J => {
    const campi: J[] = [];
    if (!senza.has(x.lista)) campi.push({ id: F_BIZ[x.lista], name: 'Business', type: 'drop_down', value: x.valore, type_config: { options: opzioniPer(x.lista) } });
    const idRel = x.lista === LISTA_DOCUMENTI ? CAMPO_PROGETTO_DOCUMENTI : x.lista === LISTA_CLIENTI ? F_REL_CLI : null;
    if (idRel) campi.push({ id: idRel, name: 'SEGRETO-NOME-CAMPO', type: 'list_relationship', value: (x.rel ?? []).map((p) => ({ id: p, name: 'SEGRETO-NOME-PROGETTO', email: 'mario.rossi@cliente.example' })) });
    if (x.lista === LISTA_DOCUMENTI) campi.push({ id: 'F-ALTRA', name: 'cliente', type: 'list_relationship', value: (x.cli ?? []).map((c) => ({ id: c, name: 'SEGRETO-NOME-TASK', email: 'mario.rossi@cliente.example' })) });
    campi.push({ id: 'CF-TXT', name: 'Note', type: 'text', value: 'SEGRETO-VALORE-CAMPO' });
    return {
      id: x.id,
      name: `SEGRETO-NOME-TASK-${x.id}`,
      description: 'SEGRETO-DESCRIZIONE',
      parent: x.parent ?? null,
      assignees: [{ id: 1, username: 'SEGRETO-NOME-PERSONA', email: 'mario.rossi@cliente.example' }],
      custom_fields: campi,
      space: { id: SP.reti },
      list: { id: x.lista },
    };
  };
  type J = Record<string, unknown>;

  const instrada = (metodo: string, path: string, body: unknown): Response => {
    const [p, qs] = path.split('?') as [string, string | undefined];
    const q = new URLSearchParams(qs ?? '');
    const parti = p.split('/'); // ['', 'list', id, 'field']
    if (metodo === 'GET' && parti[1] === 'list' && parti[3] === 'field') {
      const lista = parti[2]!;
      if (![LISTA_DOCUMENTI, LISTA_CLIENTI, L_CRM1, L_CRM2].includes(lista)) return risposta(404, { err: 'lista non trovata' });
      const campi: J[] = [{ id: 'CF-TXT', name: 'Note', type: 'text', type_config: {} }];
      if (!senza.has(lista)) campi.unshift({ id: F_BIZ[lista], name: 'Business', type: 'drop_down', type_config: { options: opzioniPer(lista) } });
      if (lista === LISTA_DOCUMENTI) campi.push({ id: CAMPO_PROGETTO_DOCUMENTI, name: 'progetto-rif', type: 'list_relationship', type_config: {} }, { id: 'F-ALTRA', name: 'altra relazione', type: 'list_relationship', type_config: {} });
      if (lista === LISTA_CLIENTI) for (const r of relCli) campi.push({ id: r, name: `relazione ${r}`, type: mondo.tipoRelCli ?? 'list_relationship', type_config: {} });
      for (const x of mondo.campiExtra?.[lista] ?? []) campi.push({ ...x, type_config: {} });
      return risposta(200, { fields: campi });
    }
    if (metodo === 'GET' && parti[1] === 'list' && parti[3] === 'task') {
      const lista = parti[2]!;
      const pagina = Number(q.get('page'));
      const archiviata = q.get('archived') === 'true';
      const tutte = tasks.filter((x) => x.lista === lista && Boolean(x.archiviata) === archiviata);
      const dim = mondo.paginaDa ?? 100;
      const fetta = tutte.slice(pagina * dim, (pagina + 1) * dim);
      return risposta(200, { tasks: fetta.map(serializza), last_page: (pagina + 1) * dim >= tutte.length });
    }
    if (metodo === 'GET' && parti[1] === 'list' && parti.length === 3) return risposta(200, { id: parti[2], name: 'SEGRETO-NOME-LISTA', space: { id: SP.visual } });
    if (metodo === 'GET' && parti[1] === 'task' && parti.length === 3) {
      const id = parti[2]!;
      const proj = progetti[id];
      if (proj) {
        if ('stato' in proj) return risposta(proj.stato, { err: 'SEGRETO-CORPO-ERRORE' });
        return risposta(200, {
          id,
          name: 'SEGRETO-NOME-PROGETTO',
          description: 'SEGRETO-DESCRIZIONE',
          ...(proj.spazio ? { space: { id: proj.spazio } } : {}),
          ...(proj.lista ? { list: { id: proj.lista } } : {}),
        });
      }
      const x = tasks.find((y) => y.id === id);
      if (x) return risposta(200, serializza(x));
      return risposta(404, { err: 'task non trovata' });
    }
    if (parti[1] === 'task' && parti[3] === 'field') {
      const x = tasks.find((y) => y.id === parti[2]);
      if (!x) return risposta(404, { err: 'task non trovata' });
      if (metodo === 'DELETE') {
        x.valore = undefined;
        return risposta(200, {});
      }
      const op = opzioniPer(x.lista).find((o) => o.id === (body as { value: string }).value);
      if (!op) return risposta(400, { err: 'opzione non valida' });
      x.valore = op.orderindex; // come ClickUp: il valore di un menu torna come indice
      return risposta(200, {});
    }
    return risposta(404, { err: 'non trovato' });
  };

  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace('https://clickup.finto/api/v2', '');
    const metodo = init?.method ?? 'GET';
    chiamate.push({ t, metodo, path, body: typeof init?.body === 'string' ? init.body : null, auth: new Headers(init?.headers).get('authorization') });
    mondo.prima?.(metodo, path);
    const chiave = `${metodo} ${path}`;
    const n = (conteggioPath.get(chiave) ?? 0) + 1;
    conteggioPath.set(chiave, n);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    return mondo.speciale?.(metodo, path, n, body) ?? instrada(metodo, path, body);
  }) as typeof fetch;

  const dip: Dipendenze = {
    fetchFn,
    ora: () => t,
    dormi: async (ms) => {
      t += ms;
    },
    out: (r) => righe.push(r),
    conferma: async () => true,
    scrivi: async (p, c) => {
      file.set(p, c);
    },
    creaCartella: async () => {},
    leggi: async (p) => {
      const c = file.get(p);
      if (c === undefined) throw new Error('file non trovato');
      return c;
    },
    esiste: async (p) => file.has(p),
  };
  const opz = (extra: Partial<Opzioni> = {}): Opzioni => ({
    token: TOKEN,
    uscita: '/finto/uscita',
    scrivi: false,
    campoProgetto: CAMPO_PROGETTO_DOCUMENTI,
    clientiDaiDocumenti: false,
    contaCrm: false,
    rpm: 30,
    apiUrl: 'https://clickup.finto/api/v2',
    maxPagineTask: 50,
    listaDocumenti: LISTA_DOCUMENTI,
    listaClienti: LISTA_CLIENTI,
    listeCrm: [...LISTE_CRM],
    ...extra,
  });
  const valoreDi = (id: string) => tasks.find((x) => x.id === id)?.valore;
  return { dip, opz, chiamate, file, righe, tasks, valoreDi, vai: (o: Opzioni = opz()) => esegui(o, dip), tempo: () => t, scritture: () => chiamate.filter((c) => c.metodo !== 'GET') };
}

const tuttoIlTesto = (a: ReturnType<typeof ambiente>) => [...a.file.values()].join('\n') + '\n' + a.righe.join('\n');
const lista = (esito: Awaited<ReturnType<typeof esegui>>, id: string) =>
  (esito!.json.liste as { id: string; saltata: { codice: string; testo: string } | null; campi_lista: { id: string; nome: string; tipo: string }[] | null; bloccata: boolean; task_totali: number; campo_relazione_id: string | null; origine: string }[]).find((l) => l.id === id)!;
const esitoDi = (esito: Awaited<ReturnType<typeof esegui>>, id: string) => (esito!.json.task as { id: string; esito: string; motivo?: string; voce?: string; presente?: string }[]).find((x) => x.id === id);

describe('anteprima: classificazione delle task', () => {
  it('deduce l\'attività dallo spazio dei progetti collegati e classifica ogni task', async () => {
    const a = ambiente();
    const esito = await a.vai();
    expect(esito).not.toBeNull();
    const attesi: Record<string, [string, string | undefined, string | undefined]> = {
      D1: ['scrivi', 'reti', undefined],
      D2: ['gia_ok', 'visual', undefined],
      D3: ['conflitto', 'reti', undefined],
      D4: ['non_deducibile', undefined, 'piu_spazi'],
      D5: ['non_deducibile', undefined, 'nessun_progetto'],
      D6: ['non_deducibile', undefined, 'solo_piva'],
      D7: ['non_deducibile', undefined, 'spazio_sconosciuto'],
      D8: ['non_deducibile', undefined, 'progetto_non_leggibile'],
      D10: ['scrivi', 'reti', undefined],
      D11: ['scrivi', 'visual', undefined],
      D12: ['scrivi', 'reti', undefined],
      D13: ['non_deducibile', undefined, 'progetto_non_leggibile'],
      D14: ['conflitto', 'reti', undefined],
      D15: ['non_deducibile', undefined, 'spazio_sconosciuto'],
      C1: ['scrivi', 'heyciar', undefined],
      C2: ['gia_ok', 'reti', undefined],
      C4: ['non_deducibile', undefined, 'nessun_progetto'],
    };
    for (const [id, [e, voce, motivo]] of Object.entries(attesi)) {
      const x = esitoDi(esito, id);
      expect(x, id).toBeDefined();
      expect(x!.esito, id).toBe(e);
      expect(x!.voce, id).toBe(voce);
      expect(x!.motivo, id).toBe(motivo);
    }
    // le subtask non compaiono tra le task esaminate, si contano solo
    expect(esitoDi(esito, 'D9')).toBeUndefined();
    expect(esitoDi(esito, 'C3')).toBeUndefined();
    expect(esito!.json.conteggi).toMatchObject({ task_totali: 19, subtask_saltate: 2, da_scrivere: 5, gia_ok: 2, conflitti: 2, non_deducibili: 8, bloccate: 0, da_scrivere_per_voce: { reti: 3, visual: 1, heyciar: 1 } });
    // conflitti: la voce presente è una delle tre o "altra", mai il nome dell'opzione
    expect(esitoDi(esito, 'D3')!.presente).toBe('visual');
    expect(esitoDi(esito, 'D14')!.presente).toBe('altra');
    // task archiviata marcata
    expect((esito!.json.task as { id: string; archiviata: boolean }[]).find((x) => x.id === 'D10')!.archiviata).toBe(true);
    expect(esito!.markdown).toContain('D10 (archiviata)');
    // i non deducibili si elencano con id e motivo; il Business già compilato è segnalato
    expect(esito!.markdown).toMatch(/progetti in più spazi \(1\): D4/);
    expect(esito!.markdown).toContain('D15 [Business già compilato] [spazi 55555]');
    // lista dei documenti: archiviate comprese nel conteggio
    const docs = (esito!.json.liste as { id: string; attive: number; archiviate: number; subtask: number }[]).find((l) => l.id === LISTA_DOCUMENTI)!;
    expect(docs).toMatchObject({ attive: 14, archiviate: 1, subtask: 1 });
  });

  it('il valore 0 (prima voce, indice) è un Business compilato; il valore vuoto no', async () => {
    const a = ambiente();
    const esito = await a.vai();
    expect(esitoDi(esito, 'D2')!.esito).toBe('gia_ok');
    expect(esitoDi(esito, 'D1')!.esito).toBe('scrivi');
  });

  it('le richieste di spazio sono in cache: un progetto si legge una volta sola, con ripiego sulla lista', async () => {
    const a = ambiente();
    await a.vai();
    const conta = (p: string) => a.chiamate.filter((c) => c.path === p).length;
    expect(conta('/task/P-reti')).toBe(1);
    expect(conta('/task/P-404')).toBe(1);
    expect(conta('/task/P-senzaspazio')).toBe(1);
    expect(conta('/list/LX')).toBe(1);
    expect(conta('/task/P-nulla')).toBe(1);
  });

  it('paginazione: tutte le pagine, attive e archiviate', async () => {
    const a = ambiente({ paginaDa: 3 });
    const esito = await a.vai();
    expect(esito!.json.conteggi.task_totali).toBe(19);
    expect(a.chiamate.filter((c) => c.path.startsWith(`/list/${LISTA_DOCUMENTI}/task?page=`) && c.path.includes('archived=false')).length).toBe(5);
    expect(a.chiamate.some((c) => c.path.includes(`/list/${LISTA_DOCUMENTI}/task?page=0`) && c.path.includes('archived=true'))).toBe(true);
    expect(a.chiamate.every((c) => !c.path.includes('/task?') || c.path.includes('include_closed=true'))).toBe(true);
  });

  it('un campo senza fine di pagine entro il massimo: errore, non una lettura parziale', async () => {
    const a = ambiente({ paginaDa: 1 });
    await expect(a.vai(a.opz({ maxPagineTask: 2 }))).rejects.toThrow('più di 2 pagine');
  });
});

describe('anteprima: solo lettura', () => {
  it('nessuna richiesta diversa da GET e nessuna conferma chiesta; scrive anteprima.json e riepilogo.md', async () => {
    const a = ambiente();
    a.dip.conferma = async () => {
      throw new Error('in anteprima non si chiede nulla');
    };
    const esito = await a.vai();
    expect(esito).not.toBeNull();
    expect(new Set(a.chiamate.map((c) => c.metodo))).toEqual(new Set(['GET']));
    expect([...a.file.keys()].sort()).toEqual(['/finto/uscita/anteprima.json', '/finto/uscita/riepilogo.md']);
    expect(esito!.json.stima).toMatchObject({ scritture_previste: 5, richieste_scrittura: 5, rpm: 30 });
    expect(esito!.json.stima.minuti_scrittura).toBe(1);
    expect(esito!.json.meta.richieste_lettura).toBe(a.chiamate.length);
    expect(a.righe.join('\n')).toContain('nulla è stato cambiato');
  });

  it('il client in sola lettura rifiuta qualunque scrittura prima della rete', async () => {
    const a = ambiente();
    const c = creaClient(a.opz(), a.dip, true);
    await expect(c.imposta('D1', 'CF-BIZ-D', 'o-reti')).rejects.toThrow('non consentita in anteprima');
    await expect(c.svuota('D1', 'CF-BIZ-D')).rejects.toThrow('non consentita in anteprima');
    expect(a.chiamate.length).toBe(0);
  });

  it('i valori di ClickUp (nomi, descrizioni, email, nomi di opzione) non escono mai e il token nemmeno', async () => {
    const a = ambiente();
    await a.vai(a.opz({ contaCrm: true }));
    const testo = tuttoIlTesto(a);
    for (const v of VIETATI) expect(testo, v).not.toContain(v);
    expect(testo).not.toMatch(/@[a-z]+\.example/);
    expect(testo).not.toContain(TOKEN);
    expect(testo).not.toContain('pk_');
    expect(a.chiamate.every((c) => c.auth === TOKEN)).toBe(true);
  });

  it('un errore non rivela il token né il corpo, e riporta solo stato e percorso senza query', async () => {
    const a = ambiente({ speciale: (m, p) => (p.startsWith(`/list/${LISTA_DOCUMENTI}/task`) ? risposta(403, { err: `vietato per ${TOKEN} SEGRETO-CORPO-ERRORE` }) : undefined) });
    const errore = await a.vai().then(() => null, (e: unknown) => e as ErroreHttp);
    expect(errore).toBeInstanceOf(ErroreHttp);
    expect(errore!.stato).toBe(403);
    expect(errore!.message).toBe(`ClickUp GET /list/${LISTA_DOCUMENTI}/task -> 403`);
    expect(errore!.message).not.toContain('page=');
    expect(errore!.message).not.toContain(TOKEN);
    expect(a.file.size).toBe(0);
  });

  it('un 401 durante la lettura di un progetto ferma tutto (non è "non leggibile")', async () => {
    const a = ambiente({ speciale: (m, p) => (p === '/task/P-visual' ? risposta(401, {}) : undefined) });
    const errore = await a.vai().then(() => null, (e: unknown) => e as ErroreHttp);
    expect(errore!.stato).toBe(401);
  });
});

describe('--scrivi', () => {
  it('conferma negata: nessuna scrittura e nessun annullo', async () => {
    const a = ambiente();
    let domande: string[] = [];
    a.dip.conferma = async (q) => {
      domande.push(q);
      return false;
    };
    const esito = await a.vai(a.opz({ scrivi: true }));
    expect(esito).not.toBeNull();
    expect(domande.length).toBe(1);
    expect(domande[0]).toContain('SI');
    expect(domande[0]).toContain('5 task');
    expect(a.scritture().length).toBe(0);
    expect([...a.file.keys()].some((k) => k.includes('annullo'))).toBe(false);
    expect(esito!.scritte).toBe(0);
    expect(a.righe.join('\n')).toContain('nessuna scrittura fatta');
  });

  it('conferma data: scrive solo le deducibili vuote con POST {value: id opzione}; conflitti, non deducibili e subtask intatti', async () => {
    const a = ambiente();
    const prima = new Map(a.tasks.map((x) => [x.id, x.valore]));
    const esito = await a.vai(a.opz({ scrivi: true }));
    expect(esito).toMatchObject({ scritte: 5, fallite: 0 });
    const sc = a.scritture();
    expect(sc.every((c) => c.metodo === 'POST')).toBe(true);
    const per = Object.fromEntries(sc.map((c) => [c.path, JSON.parse(c.body!)]));
    expect(per).toEqual({
      '/task/D1/field/CF-BIZ-D': { value: 'o-reti' },
      '/task/D10/field/CF-BIZ-D': { value: 'o-reti' },
      '/task/D11/field/CF-BIZ-D': { value: 'o-visual' },
      '/task/D12/field/CF-BIZ-D': { value: 'o-reti' },
      '/task/C1/field/CF-BIZ-C': { value: 'o-hey' },
    });
    // tutto il resto è com'era
    for (const x of a.tasks) {
      if (['D1', 'D10', 'D11', 'D12', 'C1'].includes(x.id)) expect(x.valore, x.id).not.toBe(prima.get(x.id));
      else expect(x.valore, x.id).toBe(prima.get(x.id));
    }
    expect(a.valoreDi('D3')).toBe('o-visual'); // conflitto non sovrascritto
    expect(a.valoreDi('D14')).toBe(3);
    // nessun POST su subtask né su non deducibili
    for (const id of ['D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D13', 'D15', 'C3', 'C4', 'C2', 'D2', 'D3', 'D14']) expect(sc.some((c) => c.path.includes(`/task/${id}/`)), id).toBe(false);
    // a fine giro i conteggi
    const testo = a.righe.join('\n');
    expect(testo).toContain('Fatto: scritte 5, fallite 0');
    expect(testo).toContain('già a posto 2, conflitti 2, non deducibili 8, bloccate 0, subtask 2');
    expect(JSON.parse(a.file.get('/finto/uscita/esito-scrittura.json')!)).toMatchObject({ scritte: 5, fallite: [] });
  });

  it('prima di ogni scrittura l\'annullo contiene già quella task (task, campo, valore precedente)', async () => {
    const controlli: boolean[] = [];
    const a: ReturnType<typeof ambiente> = ambiente({
      prima: (metodo, path) => {
        if (metodo !== 'POST') return;
        const id = path.split('/')[2]!;
        const annullo = JSON.parse(a.file.get('/finto/uscita/annullo.json') ?? '{"scritture":[]}') as { scritture: { task: string; campo: string; precedente: unknown; nuovo: string }[] };
        controlli.push(annullo.scritture.some((s) => s.task === id && s.precedente === null && s.campo.startsWith('CF-BIZ') && s.nuovo.startsWith('o-')));
      },
    });
    await a.vai(a.opz({ scrivi: true }));
    expect(controlli).toEqual([true, true, true, true, true]);
    const annullo = JSON.parse(a.file.get('/finto/uscita/annullo.json')!);
    expect(annullo.scritture.length).toBe(5);
    expect(annullo.scritture[0]).toEqual({ task: 'D1', lista: LISTA_DOCUMENTI, campo: 'CF-BIZ-D', precedente: null, nuovo: 'o-reti', nuovo_ordine: '1' });
  });

  it('idempotente: dopo la scrittura il rilancio dà 0 scritture, non chiede conferma e non tocca l\'annullo', async () => {
    const a = ambiente();
    await a.vai(a.opz({ scrivi: true }));
    const annulloPrima = a.file.get('/finto/uscita/annullo.json');
    const nScritture = a.scritture().length;
    a.dip.conferma = async () => {
      throw new Error('niente da scrivere: non deve chiedere');
    };
    const anteprima = await a.vai();
    expect(anteprima!.json.conteggi).toMatchObject({ da_scrivere: 0, gia_ok: 7 });
    const secondo = await a.vai(a.opz({ scrivi: true }));
    expect(secondo!.scritte).toBe(0);
    expect(a.scritture().length).toBe(nScritture);
    expect(a.file.get('/finto/uscita/annullo.json')).toBe(annulloPrima);
    expect(a.righe.join('\n')).toContain('Nulla da scrivere');
  });

  it('un annullo di un giro precedente non si sovrascrive mai: il nuovo va in un file con data', async () => {
    const a = ambiente();
    await a.vai(a.opz({ scrivi: true }));
    const primo = a.file.get('/finto/uscita/annullo.json')!;
    a.tasks.push({ id: 'D99', lista: LISTA_DOCUMENTI, rel: ['P-visual'] });
    await a.vai(a.opz({ scrivi: true }));
    expect(a.file.get('/finto/uscita/annullo.json')).toBe(primo);
    const nuovi = [...a.file.keys()].filter((k) => /\/annullo-\d{8}T\d{6}Z?\.json$/.test(k));
    expect(nuovi.length).toBe(1);
    expect(JSON.parse(a.file.get(nuovi[0]!)!).scritture.map((s: { task: string }) => s.task)).toEqual(['D99']);
  });

  it('una scrittura rifiutata (400/404) è riportata e le altre proseguono; con 403 ci si ferma', async () => {
    const a = ambiente({ speciale: (m, p) => (m === 'POST' && p.startsWith('/task/D10/') ? risposta(404, {}) : undefined) });
    const esito = await a.vai(a.opz({ scrivi: true }));
    expect(esito).toMatchObject({ scritte: 4, fallite: 1 });
    expect(a.righe.join('\n')).toContain('D10 HTTP 404');
    const b = ambiente({ speciale: (m, p) => (m === 'POST' && p.startsWith('/task/D10/') ? risposta(403, {}) : undefined) });
    await expect(b.vai(b.opz({ scrivi: true }))).rejects.toThrow('403');
  });

  it('5 errori di fila: si ferma', async () => {
    const a = ambiente({ speciale: (m) => (m === 'POST' ? risposta(400, {}) : undefined) });
    const esito = await a.vai(a.opz({ scrivi: true }));
    expect(esito!.fallite).toBe(5);
    expect(a.righe.join('\n')).toContain('Troppi errori di fila');
  });

  it('le scritture si ripetono sugli errori 5xx (impostare un campo è idempotente)', async () => {
    const a = ambiente({ speciale: (m, p, n) => (m === 'POST' && p.startsWith('/task/D1/') && n === 1 ? risposta(503, {}) : undefined) });
    const esito = await a.vai(a.opz({ scrivi: true }));
    expect(esito!.scritte).toBe(5);
    expect(a.chiamate.filter((c) => c.path.startsWith('/task/D1/field')).length).toBe(2);
  });
});

describe('campo o voce Business mancante, campo relazione', () => {
  it('campo Business mancante in una lista: avviso, nessuna scrittura per quella lista, nessuna deduzione; l\'altra lista procede', async () => {
    const a = ambiente({ senzaBusiness: [LISTA_CLIENTI, L_CRM2] });
    const esito = await a.vai(a.opz({ scrivi: true }));
    const clienti = (esito!.json.liste as { id: string; avvisi: string[]; bloccata: boolean; da_scrivere: number }[]).find((l) => l.id === LISTA_CLIENTI)!;
    expect(clienti).toMatchObject({ avvisi: ['campo_business_mancante'], bloccata: true, da_scrivere: 0 });
    expect(a.scritture().map((c) => c.path).sort()).toEqual(['/task/D1/field/CF-BIZ-D', '/task/D10/field/CF-BIZ-D', '/task/D11/field/CF-BIZ-D', '/task/D12/field/CF-BIZ-D']);
    expect(a.chiamate.some((c) => c.path === '/task/P-hey')).toBe(false);
    expect(esito!.markdown).toContain('NON TROVATO');
    expect(esito!.markdown).toContain('campo_business_mancante');
  });

  it('voce mancante (heyciar): avviso e nessuna scrittura per tutta la lista che la richiede', async () => {
    const senzaHey = OPZ_STANDARD.filter((o) => o.id !== 'o-hey');
    const a = ambiente({ opzioni: { [LISTA_CLIENTI]: senzaHey } });
    const esito = await a.vai(a.opz({ scrivi: true }));
    const clienti = (esito!.json.liste as { id: string; avvisi: string[]; bloccata: boolean; da_scrivere: number; bloccate: number }[]).find((l) => l.id === LISTA_CLIENTI)!;
    expect(clienti.avvisi).toEqual(['voce_mancante:heyciar']);
    expect(clienti).toMatchObject({ bloccata: true, da_scrivere: 0, bloccate: 1 });
    expect(esitoDi(esito, 'C1')).toMatchObject({ esito: 'bloccata', motivo: 'voce_mancante' });
    expect(a.scritture().some((c) => c.path.includes('/CF-BIZ-C'))).toBe(false);
    expect(a.scritture().length).toBe(4); // i documenti procedono
  });

  it('voce mancante ma non necessaria: nessun avviso', async () => {
    const senzaVisualNeiClienti = OPZ_STANDARD.filter((o) => o.id !== 'o-visual');
    const a = ambiente({ opzioni: { [LISTA_CLIENTI]: senzaVisualNeiClienti } });
    const esito = await a.vai();
    const clienti = (esito!.json.liste as { id: string; avvisi: string[] }[]).find((l) => l.id === LISTA_CLIENTI)!;
    expect(clienti.avvisi).toEqual([]);
  });

  it('voce ambigua (due opzioni con lo stesso nome): avviso e nessuna scrittura per la lista', async () => {
    const doppia = [...OPZ_STANDARD, { id: 'o-reti-bis', name: 'RETI', orderindex: 4 }];
    const a = ambiente({ opzioni: { [LISTA_DOCUMENTI]: doppia } });
    const esito = await a.vai(a.opz({ scrivi: true }));
    const docs = (esito!.json.liste as { id: string; avvisi: string[]; da_scrivere: number }[]).find((l) => l.id === LISTA_DOCUMENTI)!;
    expect(docs.avvisi).toEqual(['voce_ambigua:reti']);
    expect(docs.da_scrivere).toBe(0);
    expect(a.scritture().every((c) => !c.path.includes('CF-BIZ-D'))).toBe(true);
  });

  it('campo Business che non è un menu a tendina: avviso, nessuna scrittura', async () => {
    const a = ambiente({
      speciale: (m, p) => (p === `/list/${LISTA_CLIENTI}/field` ? risposta(200, { fields: [{ id: 'CF-BIZ-C', name: 'Business', type: 'text', type_config: {} }, { id: F_REL_CLI, name: 'x', type: 'list_relationship' }] }) : undefined),
    });
    const esito = await a.vai();
    const clienti = (esito!.json.liste as { id: string; avvisi: string[] }[]).find((l) => l.id === LISTA_CLIENTI)!;
    expect(clienti.avvisi).toEqual(['campo_business_non_a_tendina']);
  });

  it('campo relazione dei documenti: il predefinito è progetto-rif; se non è tra i campi di relazione i documenti sono saltati con i candidati, i clienti procedono', async () => {
    const a = ambiente();
    const esito = await a.vai(a.opz({ campoProgetto: 'altro-id' }));
    expect(esito).not.toBeNull();
    const docs = lista(esito, LISTA_DOCUMENTI);
    expect(docs.saltata!.codice).toBe('campo_relazione_inesistente');
    expect(docs.saltata!.testo).toContain('altro-id');
    expect(docs.saltata!.testo).toContain('--campo-progetto');
    expect(docs.saltata!.testo).toContain(CAMPO_PROGETTO_DOCUMENTI);
    expect(docs.task_totali).toBe(0);
    expect(esitoDi(esito, 'C1')!.esito).toBe('scrivi');
    expect(a.chiamate.some((c) => c.path.startsWith(`/list/${LISTA_DOCUMENTI}/task`))).toBe(false);
    // con il campo giusto passato esplicitamente funziona
    const b = ambiente();
    expect(lista(await b.vai(b.opz({ campoProgetto: CAMPO_PROGETTO_DOCUMENTI })), LISTA_DOCUMENTI).saltata).toBeNull();
    expect(leggiArgomenti([], {})).toMatchObject({ campoProgetto: CAMPO_PROGETTO_DOCUMENTI });
    expect(leggiArgomenti(['--campo-progetto', 'abc-123'], {})).toMatchObject({ campoProgetto: 'abc-123' });
  });

  it('CLIENTI con più campi di relazione: lista saltata con avviso e --campo-progetto-clienti; i documenti procedono (anteprima e scrittura); nessuna task di CLIENTI letta', async () => {
    const a = ambiente({ relazioniClienti: [F_REL_CLI, 'F-REFERENTI'] });
    const esito = await a.vai(a.opz({ scrivi: true }));
    const cli = lista(esito, LISTA_CLIENTI);
    expect(cli.saltata!.codice).toBe('piu_campi_relazione');
    expect(cli.saltata!.testo).toContain('--campo-progetto-clienti');
    expect(cli.saltata!.testo).toContain('F-REFERENTI');
    expect(a.chiamate.some((c) => c.path.startsWith(`/list/${LISTA_CLIENTI}/task`))).toBe(false);
    expect(esito!.json.conteggi).toMatchObject({ liste_saltate: 1, da_scrivere: 4 });
    expect(a.scritture().map((c) => c.path).sort()).toEqual(['/task/D1/field/CF-BIZ-D', '/task/D10/field/CF-BIZ-D', '/task/D11/field/CF-BIZ-D', '/task/D12/field/CF-BIZ-D']);
    expect(esito!.markdown).toContain('Lista saltata: piu_campi_relazione');
    expect(esito!.markdown).toContain('Liste saltate: 1 (clienti: piu_campi_relazione)');
    expect(a.righe.join('\n')).toContain('LISTA SALTATA (piu_campi_relazione)');
    // indicando il campo si procede
    const b = ambiente({ relazioniClienti: [F_REL_CLI, 'F-REFERENTI'] });
    const e2 = await b.vai(b.opz({ campoProgettoClienti: F_REL_CLI }));
    expect(esitoDi(e2, 'C1')!.esito).toBe('scrivi');
    expect(lista(e2, LISTA_CLIENTI).saltata).toBeNull();
    // campo indicato inesistente: lista saltata
    const c = ambiente({ relazioniClienti: [F_REL_CLI, 'F-REFERENTI'] });
    expect(lista(await c.vai(c.opz({ campoProgettoClienti: 'non-esiste' })), LISTA_CLIENTI).saltata!.codice).toBe('campo_relazione_inesistente');
  });

  it('CLIENTI senza campi di relazione: lista saltata, elenco di TUTTI i campi (id, nome, tipo) senza valori; i documenti procedono, anche in --scrivi', async () => {
    const a = ambiente({
      relazioniClienti: [],
      campiExtra: { [LISTA_CLIENTI]: [{ id: 'F-MAIL', name: 'mario.rossi@cliente.example', type: 'email' }, { id: 'F-LUNGO', name: 'x'.repeat(80), type: 'short_text' }, { id: 'F-STRANO', name: 'Referente ' + 'è', type: 'cose strane' }] },
    });
    const esito = await a.vai(a.opz({ scrivi: true }));
    const cli = lista(esito, LISTA_CLIENTI);
    expect(cli.saltata!.codice).toBe('nessun_campo_relazione');
    expect(cli.saltata!.testo).toContain('--campo-progetto-clienti');
    expect(cli.campi_lista).toEqual([
      { id: 'CF-BIZ-C', nome: 'Business', tipo: 'drop_down' },
      { id: 'CF-TXT', nome: 'Note', tipo: 'text' },
      { id: 'F-MAIL', nome: '(nome non mostrabile)', tipo: 'email' },
      { id: 'F-LUNGO', nome: '(nome non mostrabile)', tipo: 'short_text' },
      { id: 'F-STRANO', nome: 'Referente è', tipo: '?' },
    ]);
    const testo = tuttoIlTesto(a);
    expect(testo).toContain('| CF-TXT | Note | text |');
    expect(testo).toContain('CF-TXT | Note | text');
    for (const v of VIETATI) expect(testo, v).not.toContain(v);
    expect(testo).not.toContain('xxxxxxxx');
    expect(esito!.markdown).toContain('Lista saltata: nessun_campo_relazione');
    expect(esito!.markdown).toContain('Le altre liste procedono');
    expect(esito!.json.conteggi).toMatchObject({ liste_saltate: 1, da_scrivere: 4 });
    expect(esito).toMatchObject({ scritte: 4, fallite: 0 });
    expect(a.valoreDi('D1')).toBe(1);
    expect(a.valoreDi('C1')).toBeUndefined();
  });

  it('i campi di tipo "tasks" (relazione generica) valgono come campi di relazione', async () => {
    const a = ambiente({ tipoRelCli: 'tasks' });
    const esito = await a.vai();
    expect(lista(esito, LISTA_CLIENTI)).toMatchObject({ saltata: null, campo_relazione_id: F_REL_CLI });
    expect(esitoDi(esito, 'C1')!.esito).toBe('scrivi');
    // anche con due campi, uno list_relationship e uno tasks, si chiede di scegliere
    const b = ambiente({ campiExtra: { [LISTA_CLIENTI]: [{ id: 'F-GEN', name: 'Collegamenti', type: 'tasks' }] } });
    const e2 = await b.vai();
    expect(lista(e2, LISTA_CLIENTI).saltata!.codice).toBe('piu_campi_relazione');
    expect(lista(e2, LISTA_CLIENTI).saltata!.testo).toContain('F-GEN (Collegamenti, tasks)');
    // un campo "tasks" nei documenti: --campo-progetto lo accetta
    const c = ambiente({ campiExtra: { [LISTA_DOCUMENTI]: [{ id: 'F-DOC-GEN', name: 'Progetti generici', type: 'tasks' }] } });
    expect(lista(await c.vai(c.opz({ campoProgetto: 'F-DOC-GEN' })), LISTA_DOCUMENTI).saltata).toBeNull();
  });

  it('i documenti con relazione sbagliata non fermano i clienti, e viceversa; entrambe saltate = nulla da scrivere', async () => {
    const a = ambiente({ relazioniClienti: [] });
    const esito = await a.vai(a.opz({ scrivi: true, campoProgetto: 'sbagliato' }));
    expect(esito!.json.conteggi).toMatchObject({ liste_saltate: 2, da_scrivere: 0, task_totali: 0 });
    expect(a.scritture().length).toBe(0);
    expect(a.righe.join('\n')).toContain('Nulla da scrivere');
    // una lista non leggibile (404 sui campi) si salta; un 5xx ferma tutto
    const b = ambiente({ speciale: (m, p) => (p === `/list/${LISTA_CLIENTI}/field` ? risposta(404, {}) : undefined) });
    const e2 = await b.vai();
    expect(lista(e2, LISTA_CLIENTI).saltata!.codice).toBe('lista_non_leggibile');
    expect(lista(e2, LISTA_DOCUMENTI).saltata).toBeNull();
    const c = ambiente({ speciale: (m, p) => (p === `/list/${LISTA_CLIENTI}/field` ? risposta(500, {}) : undefined) });
    await expect(c.vai()).rejects.toThrow('500');
    const d = ambiente({ speciale: (m, p) => (p === `/list/${LISTA_CLIENTI}/field` ? risposta(401, {}) : undefined) });
    await expect(d.vai()).rejects.toThrow('401');
  });
});

describe('--clienti-dai-documenti', () => {
  const docs: TaskFinta[] = [
    { id: 'DA', lista: LISTA_DOCUMENTI, rel: ['P-reti'], cli: ['CA'] },
    { id: 'DB', lista: LISTA_DOCUMENTI, rel: ['P-reti2'], cli: ['CA'] }, // CA: solo reti
    { id: 'DC', lista: LISTA_DOCUMENTI, rel: ['P-visual'], cli: ['CB'] },
    { id: 'DD', lista: LISTA_DOCUMENTI, rel: ['P-reti'], cli: ['CB'] }, // CB: visual e reti -> non deducibile
    { id: 'DE', lista: LISTA_DOCUMENTI, rel: ['P-ignoto'], cli: ['CC'] }, // CC: l'unico documento non è deducibile
    { id: 'DF', lista: LISTA_DOCUMENTI, rel: ['P-hey'], cli: ['CE'] },
    { id: 'DG', lista: LISTA_DOCUMENTI, rel: ['P-piva'], cli: ['CE'] }, // CE: un documento heyciar e uno non deducibile -> non deducibile
    { id: 'DH', lista: LISTA_DOCUMENTI, rel: ['P-visual'], cli: ['CF'] }, // CF: già visual
    { id: 'DI', lista: LISTA_DOCUMENTI, archiviata: true, rel: ['P-hey'], cli: ['CG'] }, // CG: da un documento archiviato
    { id: 'DJ', lista: LISTA_DOCUMENTI, parent: 'DA', rel: ['P-visual'], cli: ['CA'] }, // riga (subtask): non conta
    { id: 'DK', lista: LISTA_DOCUMENTI, rel: ['P-reti'], cli: ['CZZ-fuori'] }, // cliente non in CLIENTI: ignorato
    { id: 'CA', lista: LISTA_CLIENTI },
    { id: 'CB', lista: LISTA_CLIENTI },
    { id: 'CC', lista: LISTA_CLIENTI },
    { id: 'CD', lista: LISTA_CLIENTI }, // nessun documento
    { id: 'CE', lista: LISTA_CLIENTI },
    { id: 'CF', lista: LISTA_CLIENTI, valore: 0 },
    { id: 'CG', lista: LISTA_CLIENTI },
    { id: 'CH', lista: LISTA_CLIENTI, parent: 'CA' }, // referente: saltato
  ];
  const mondo = (extra: Partial<Mondo> = {}): Mondo => ({ task: docs, relazioniClienti: [], ...extra });

  it('l\'attività di un cliente è quella dei suoi documenti se tutti deducibili e nella stessa attività; un solo documento non deducibile o più attività = non deducibile (non si indovina); nessuna richiesta in più', async () => {
    const a = ambiente(mondo());
    const esito = await a.vai(a.opz({ clientiDaiDocumenti: true }));
    expect(lista(esito, LISTA_CLIENTI)).toMatchObject({ saltata: null, origine: 'documenti', campo_relazione_id: null });
    expect(esitoDi(esito, 'CA')).toMatchObject({ esito: 'scrivi', voce: 'reti' });
    expect(esitoDi(esito, 'CB')).toMatchObject({ esito: 'non_deducibile', motivo: 'piu_attivita' });
    expect(esitoDi(esito, 'CC')).toMatchObject({ esito: 'non_deducibile', motivo: 'documenti_non_deducibili', documenti_non_deducibili: 1 });
    expect(esitoDi(esito, 'CD')).toMatchObject({ esito: 'non_deducibile', motivo: 'nessun_documento_deducibile' });
    expect(esitoDi(esito, 'CE')).toMatchObject({ esito: 'non_deducibile', motivo: 'documenti_non_deducibili', documenti_non_deducibili: 1 });
    expect(esitoDi(esito, 'CE')!.voce).toBeUndefined();
    expect(esitoDi(esito, 'CF')).toMatchObject({ esito: 'gia_ok', voce: 'visual' });
    expect(esitoDi(esito, 'CG')).toMatchObject({ esito: 'scrivi', voce: 'heyciar' });
    expect(esitoDi(esito, 'CH')).toBeUndefined();
    expect(esito!.markdown).toContain('CE [1 documenti non deducibili]');
    expect(esito!.markdown).toContain('Attività dei clienti dedotta dai documenti');
    // le richieste sono solo quelle già necessarie: nessuna lettura di singoli clienti, nessun duplicato
    const percorsi = a.chiamate.map((c) => c.path);
    expect(new Set(percorsi).size).toBe(percorsi.length);
    expect(percorsi.some((p) => /^\/task\/(C|D)/.test(p))).toBe(false);
    // 2 campi + 4 pagine di task (attive e archiviate, due liste) + 6 progetti diversi: nessuna richiesta in più per i clienti
    expect(a.chiamate.length).toBe(12);
  });

  it('scrive solo i clienti deducibili e vuoti', async () => {
    const a = ambiente(mondo());
    const esito = await a.vai(a.opz({ clientiDaiDocumenti: true, scrivi: true }));
    const sc = a.scritture().map((c) => c.path).filter((p) => p.includes('CF-BIZ-C')).sort();
    expect(sc).toEqual(['/task/CA/field/CF-BIZ-C', '/task/CG/field/CF-BIZ-C']); // CE (un documento non deducibile), CB, CC, CD non si scrivono
    expect(esito!.json.conteggi.da_scrivere).toBeGreaterThan(0);
    expect(a.valoreDi('CA')).toBe(1);
    expect(a.valoreDi('CB')).toBeUndefined();
  });

  it('--campo-cliente-documenti sceglie il campo (e implica l\'opzione); più candidati senza scelta: CLIENTI saltata, documenti procedono', async () => {
    expect(leggiArgomenti(['--campo-cliente-documenti', 'F-ALTRA'], {})).toMatchObject({ clientiDaiDocumenti: true, campoClienteDocumenti: 'F-ALTRA' });
    expect(leggiArgomenti(['--clienti-dai-documenti'], {})).toMatchObject({ clientiDaiDocumenti: true });
    expect(() => leggiArgomenti(['--clienti-dai-documenti', '--campo-progetto-clienti', 'x'], {})).toThrow('alternative');
    const extra = { campiExtra: { [LISTA_DOCUMENTI]: [{ id: 'F-SECONDA', name: 'altro legame', type: 'tasks' }] } };
    const a = ambiente(mondo(extra));
    const esito = await a.vai(a.opz({ clientiDaiDocumenti: true }));
    expect(lista(esito, LISTA_CLIENTI).saltata!.codice).toBe('clienti_nei_documenti_piu_campi_relazione');
    expect(lista(esito, LISTA_CLIENTI).saltata!.testo).toContain('--campo-cliente-documenti');
    expect(lista(esito, LISTA_DOCUMENTI).saltata).toBeNull();
    const b = ambiente(mondo(extra));
    const e2 = await b.vai(b.opz({ campoClienteDocumenti: 'F-ALTRA', clientiDaiDocumenti: true }));
    expect(lista(e2, LISTA_CLIENTI).saltata).toBeNull();
    expect(esitoDi(e2, 'CA')!.esito).toBe('scrivi');
    const c = ambiente(mondo(extra));
    expect(lista(await c.vai(c.opz({ campoClienteDocumenti: 'non-esiste', clientiDaiDocumenti: true })), LISTA_CLIENTI).saltata!.codice).toBe('clienti_nei_documenti_campo_relazione_inesistente');
  });

  it('documenti saltati o senza campo Business: i clienti non si deducono (lista saltata con motivo), nessuna scrittura sbagliata', async () => {
    const a = ambiente(mondo());
    const esito = await a.vai(a.opz({ clientiDaiDocumenti: true, campoProgetto: 'sbagliato' }));
    expect(lista(esito, LISTA_CLIENTI).saltata!.codice).toBe('documenti_non_disponibili');
    const b = ambiente(mondo({ senzaBusiness: [LISTA_DOCUMENTI, L_CRM2] }));
    const e2 = await b.vai(b.opz({ clientiDaiDocumenti: true }));
    expect(lista(e2, LISTA_DOCUMENTI).bloccata).toBe(true);
    expect(lista(e2, LISTA_CLIENTI).saltata!.codice).toBe('documenti_non_analizzati');
  });

  it('nessun valore in uscita', async () => {
    const a = ambiente(mondo());
    await a.vai(a.opz({ clientiDaiDocumenti: true, scrivi: true }));
    const testo = tuttoIlTesto(a);
    for (const v of VIETATI) expect(testo, v).not.toContain(v);
    expect(testo).not.toContain(TOKEN);
  });
});

describe('--conta-crm', () => {
  it('conta Business compilato/vuoto per le liste CRM senza scrivere; senza il campo avvisa', async () => {
    const a = ambiente();
    const esito = await a.vai(a.opz({ contaCrm: true, scrivi: true }));
    const crm = esito!.json.crm as { id: string; task_totali: number; subtask: number; business_compilato: number; business_vuoto: number; per_voce: Record<string, number>; avvisi: string[] }[];
    expect(crm.length).toBe(2);
    expect(crm[0]).toMatchObject({ id: L_CRM1, task_totali: 4, subtask: 1, business_compilato: 2, business_vuoto: 1, per_voce: { heyciar: 1, reti: 1, visual: 0, altra: 0 }, avvisi: [] });
    expect(crm[1]).toMatchObject({ id: L_CRM2, task_totali: 1, avvisi: ['campo_business_mancante'] });
    expect(a.scritture().every((c) => !c.path.includes('CF-BIZ-1'))).toBe(true);
    expect(esito!.markdown).toContain('Liste CRM');
  });

  it('senza --conta-crm le liste CRM non si toccano', async () => {
    const a = ambiente();
    const esito = await a.vai();
    expect(esito!.json.crm).toBeUndefined();
    expect(a.chiamate.some((c) => c.path.includes(L_CRM1) || c.path.includes(L_CRM2))).toBe(false);
  });
});

describe('limite di richieste', () => {
  it('mai più di 30 richieste in 60 secondi con l\'orologio finto, anche in scrittura (molte task, molti progetti)', async () => {
    const extra: TaskFinta[] = Array.from({ length: 40 }, (_, i) => ({ id: `X${i}`, lista: LISTA_DOCUMENTI, rel: [`PX${i}`] }));
    const progetti = { ...PROGETTI_STANDARD, ...Object.fromEntries(extra.map((x) => [x.rel![0]!, { spazio: SP.reti }])) };
    const a = ambiente({ task: [...TASK_STANDARD, ...extra], progetti });
    await a.vai(a.opz({ scrivi: true }));
    const t = a.chiamate.map((c) => c.t);
    expect(t.length).toBeGreaterThan(90);
    expect(a.scritture().length).toBe(45);
    for (const x of t) expect(t.filter((y) => y >= x && y < x + 60_000).length).toBeLessThanOrEqual(30);
  });

  it('--rpm può solo abbassare il limite', async () => {
    expect(leggiArgomenti(['--rpm', '100'], {})).toMatchObject({ rpm: 30 });
    expect(leggiArgomenti(['--rpm', '10'], {})).toMatchObject({ rpm: 10 });
    expect(() => leggiArgomenti(['--rpm', '0'], {})).toThrow('--rpm');
    const a = ambiente();
    await a.vai(a.opz({ rpm: 10 }));
    const t = a.chiamate.map((c) => c.t);
    for (const x of t) expect(t.filter((y) => y >= x && y < x + 60_000).length).toBeLessThanOrEqual(10);
  });

  it('un 429 con Retry-After è rispettato e la richiesta ripetuta', async () => {
    const a = ambiente({ speciale: (m, p, n) => (p === '/task/P-reti' && n === 1 ? risposta(429, { err: 'rate limit' }, { 'Retry-After': '45' }) : undefined) });
    const esito = await a.vai();
    expect(esito).not.toBeNull();
    const tentativi = a.chiamate.filter((c) => c.path === '/task/P-reti');
    expect(tentativi.length).toBe(2);
    expect(tentativi[1]!.t - tentativi[0]!.t).toBeGreaterThanOrEqual(45_000);
    const t = a.chiamate.map((c) => c.t);
    for (const x of t) expect(t.filter((y) => y >= x && y < x + 60_000).length).toBeLessThanOrEqual(30);
  });

  it('429 sulla scrittura: ritentata dopo la pausa', async () => {
    const a = ambiente({ speciale: (m, p, n) => (m === 'POST' && p.startsWith('/task/D1/') && n === 1 ? risposta(429, {}, { 'Retry-After': '30' }) : undefined) });
    const esito = await a.vai(a.opz({ scrivi: true }));
    expect(esito!.scritte).toBe(5);
    const d1 = a.chiamate.filter((c) => c.path.startsWith('/task/D1/field'));
    expect(d1.length).toBe(2);
    expect(d1[1]!.t - d1[0]!.t).toBeGreaterThanOrEqual(30_000);
  });

  it('429 ripetuti oltre il limite: errore, senza ciclo infinito', async () => {
    const a = ambiente({ speciale: (m, p) => (p === `/list/${LISTA_DOCUMENTI}/field` ? risposta(429, {}, { 'Retry-After': '1' }) : undefined) });
    await expect(a.vai()).rejects.toThrow('429');
  });

  it('5xx: ritenta fino a 3 volte, poi errore con solo lo stato; corpo non JSON gestito senza riportarlo', async () => {
    const a = ambiente({ speciale: (m, p) => (p === `/list/${LISTA_DOCUMENTI}/field` ? new Response('<html>SEGRETO-CORPO-ERRORE', { status: 200, headers: { 'content-type': 'text/html' } }) : undefined) });
    const errore = await a.vai().then(() => null, (e: unknown) => e as ErroreHttp);
    expect(errore).toBeInstanceOf(ErroreHttp);
    expect(errore!.message).toContain('risposta non JSON (HTTP 200, content-type text/html)');
    expect(errore!.message).not.toContain('SEGRETO-CORPO-ERRORE');
    expect(a.chiamate.filter((c) => c.path === `/list/${LISTA_DOCUMENTI}/field`).length).toBe(4);
    const b = ambiente({ speciale: (m, p) => (p === `/list/${LISTA_DOCUMENTI}/field` ? risposta(502, {}) : undefined) });
    const e2 = await b.vai().then(() => null, (e: unknown) => e as ErroreHttp);
    expect(e2!.stato).toBe(502);
    expect(e2!.message).toBe(`ClickUp GET /list/${LISTA_DOCUMENTI}/field -> 502`);
  });

  it('errore di rete: solo il codice della causa, mai il messaggio (può contenere il token)', async () => {
    const a = ambiente();
    a.dip.fetchFn = (async () => {
      throw Object.assign(new TypeError(`fetch failed ${TOKEN}`), { cause: Object.assign(new Error(`x ${TOKEN}`), { code: 'ENOTFOUND' }) });
    }) as typeof fetch;
    const errore = await a.vai().then(() => null, (e: unknown) => e as Error);
    expect(errore!.message).toContain('rete (causa: ENOTFOUND)');
    expect(errore!.message).not.toContain(TOKEN);
  });
});

describe('--ripristina', () => {
  async function dopoScrittura() {
    const a = ambiente();
    await a.vai(a.opz({ scrivi: true }));
    return a;
  }
  const opzRipristina = (a: ReturnType<typeof ambiente>) => a.opz({ ripristina: '/finto/uscita/annullo.json' });

  it('rimette vuote le task scritte, solo dopo la conferma SI; le altre restano com\'erano', async () => {
    const a = await dopoScrittura();
    const dopo = new Map(a.tasks.map((x) => [x.id, x.valore]));
    const n = a.scritture().length;
    const esito = await a.vai(opzRipristina(a));
    expect(esito).toMatchObject({ scritte: 5, fallite: 0 });
    const dele = a.scritture().slice(n);
    expect(dele.every((c) => c.metodo === 'DELETE' && c.body === null)).toBe(true);
    expect(dele.map((c) => c.path).sort()).toEqual(['/task/C1/field/CF-BIZ-C', '/task/D1/field/CF-BIZ-D', '/task/D10/field/CF-BIZ-D', '/task/D11/field/CF-BIZ-D', '/task/D12/field/CF-BIZ-D']);
    for (const id of ['D1', 'D10', 'D11', 'D12', 'C1']) expect(a.valoreDi(id), id).toBeUndefined();
    for (const x of a.tasks) if (!['D1', 'D10', 'D11', 'D12', 'C1'].includes(x.id)) expect(x.valore, x.id).toBe(dopo.get(x.id));
    // dopo il ripristino l'anteprima torna a vedere 5 da scrivere
    expect((await a.vai())!.json.conteggi.da_scrivere).toBe(5);
  });

  it('conferma negata: nessuna modifica', async () => {
    const a = await dopoScrittura();
    const n = a.scritture().length;
    let domande = 0;
    a.dip.conferma = async () => {
      domande++;
      return false;
    };
    await a.vai(opzRipristina(a));
    expect(domande).toBe(1);
    expect(a.scritture().length).toBe(n);
    expect(a.valoreDi('D1')).toBe(1);
  });

  it('una task cambiata da altri dopo la scrittura non si tocca; una già vuota nemmeno; una cancellata è segnalata', async () => {
    const a = await dopoScrittura();
    a.tasks.find((x) => x.id === 'D1')!.valore = 'o-visual'; // cambiata da qualcuno
    a.tasks.find((x) => x.id === 'D10')!.valore = undefined; // già vuota
    a.tasks.splice(a.tasks.findIndex((x) => x.id === 'D11'), 1); // cancellata
    const n = a.scritture().length;
    const esito = await a.vai(opzRipristina(a));
    expect(esito!.scritte).toBe(2);
    expect(a.scritture().slice(n).map((c) => c.path).sort()).toEqual(['/task/C1/field/CF-BIZ-C', '/task/D12/field/CF-BIZ-D']);
    expect(a.valoreDi('D1')).toBe('o-visual');
    expect(esito!.json).toMatchObject({ da_rimettere: 2, gia_vuote: 1, cambiate_da_altri: ['D1'], non_trovate: ['D11'] });
    expect(a.righe.join('\n')).toContain('cambiate da qualcun altro dopo la scrittura (non si toccano) 1');
  });

  it('con un valore precedente nel file rimette quello (POST), non lo svuota', async () => {
    const a = ambiente();
    a.tasks.find((x) => x.id === 'D1')!.valore = 1; // oggi = Reti (indice 1)
    a.file.set('/finto/uscita/annullo.json', JSON.stringify({ meta: { script: 'business-esistenti' }, scritture: [{ task: 'D1', lista: LISTA_DOCUMENTI, campo: 'CF-BIZ-D', precedente: 'o-visual', nuovo: 'o-reti', nuovo_ordine: '1' }] }));
    const esito = await a.vai(opzRipristina(a));
    expect(esito!.scritte).toBe(1);
    expect(a.scritture().map((c) => `${c.metodo} ${c.path} ${c.body}`)).toEqual(['POST /task/D1/field/CF-BIZ-D {"value":"o-visual"}']);
    expect(a.valoreDi('D1')).toBe(0);
  });

  it('un file che non è un annullo di questo script è rifiutato, senza richieste', async () => {
    const a = ambiente();
    a.file.set('/finto/uscita/annullo.json', JSON.stringify({ meta: { script: 'altro' }, scritture: [] }));
    await expect(a.vai(opzRipristina(a))).rejects.toThrow('non è un annullo');
    a.file.set('/finto/uscita/annullo.json', 'non json');
    await expect(a.vai(opzRipristina(a))).rejects.toThrow('JSON');
    a.file.set('/finto/uscita/annullo.json', JSON.stringify({ meta: { script: 'business-esistenti' }, scritture: [{ task: '../x', campo: 'c', precedente: null, nuovo: 'n' }] }));
    await expect(a.vai(opzRipristina(a))).rejects.toThrow('voci non valide');
    expect(a.chiamate.length).toBe(0);
  });
});

describe('riga di comando, token, conferma', () => {
  it('non esiste un\'opzione che salti la conferma né che passi il token', () => {
    expect(() => leggiArgomenti(['--si'], {})).toThrow('opzione sconosciuta');
    expect(() => leggiArgomenti(['--yes'], {})).toThrow('opzione sconosciuta');
    expect(() => leggiArgomenti(['--token', 'x'], {})).toThrow('opzione sconosciuta');
    expect(() => leggiArgomenti(['--scrivi', '--ripristina', 'a.json'], {})).toThrow('non si usano insieme');
    expect(() => leggiArgomenti(['--ripristina'], {})).toThrow('manca il valore');
    expect(() => leggiArgomenti(['--campo-progetto', 'a b'], {})).toThrow('id di campo');
    expect(leggiArgomenti(['--help'], {})).toBe('aiuto');
  });

  it('predefiniti: solo anteprima, liste e campo noti; nessuna variabile d\'ambiente oltre al token', () => {
    const o = leggiArgomenti([], { CLICKUP_API_TOKEN: 'da-env', ALTRA: 'x' }) as Opzioni;
    expect(o).toMatchObject({ scrivi: false, contaCrm: false, clientiDaiDocumenti: false, listaDocumenti: '901518874514', listaClienti: '901517949675', campoProgetto: 'ce95ab64-a43b-4a75-bc93-ec8a4cbb8410', rpm: 30, token: 'da-env' });
    expect(o.ripristina).toBeUndefined();
    expect(o.listeCrm).toEqual(['901524245091', '901524333690']);
  });

  it('la mappa degli spazi è quella decisa: reti, visual, heyciar; P.Iva e altri non sono attività', () => {
    expect(ATTIVITA_PER_SPAZIO).toEqual({ '901510121735': 'reti', '90158195857': 'visual', '1201170000006998': 'heyciar' });
    expect(ATTIVITA_PER_SPAZIO[SPAZIO_PIVA]).toBeUndefined();
    expect(Object.keys(NOMI_VOCE).sort()).toEqual(['heyciar', 'reti', 'visual']);
  });

  it('la conferma vale solo con SI esatto', () => {
    expect(eSi('SI')).toBe(true);
    expect(eSi('  SI\n')).toBe(true);
    for (const no of ['si', 'Si', 's', 'sì', 'y', 'yes', 'OK', '', 'SII', 'SI SI']) expect(eSi(no), no).toBe(false);
  });

  it('il token si legge dall\'ambiente o dal prompt nascosto, mai da altro; si pulisce; un formato non valido si rifiuta prima di ogni richiesta', async () => {
    let chiesto = 0;
    const chiedi = async () => {
      chiesto++;
      return `  ${TOKEN}\n`;
    };
    expect(await ottieniToken({ CLICKUP_API_TOKEN: 'da-env' }, chiedi)).toBe('da-env');
    expect(chiesto).toBe(0);
    expect(await ottieniToken({}, chiedi)).toBe(TOKEN);
    await expect(ottieniToken({}, async () => '')).rejects.toThrow('token vuoto');
    expect(pulisciToken(`"${TOKEN}"`)).toBe(TOKEN);
    expect(pulisciToken(`\u001b[200~${TOKEN}\u001b[201~`)).toBe(TOKEN);
    const a = ambiente();
    const errore = await a.vai(a.opz({ token: 'pk_con spazio' })).then(() => null, (e: unknown) => e as Error);
    expect(errore!.message).toContain('caratteri non ammessi');
    expect(errore!.message).not.toContain('spazio');
    expect(a.chiamate.length).toBe(0);
  });

  it('ultima difesa: se il token comparisse nel contenuto di un file (qui come id di una task), il file non si scrive', async () => {
    const a = ambiente({ task: [...TASK_STANDARD, { id: TOKEN, lista: LISTA_DOCUMENTI, rel: [] }] });
    const errore = await a.vai().then(() => null, (e: unknown) => e as Error);
    expect(errore!.message).toContain('il token compare');
    expect(errore!.message).not.toContain(TOKEN);
    expect(a.file.size).toBe(0);
  });
});

describe('coerenza con il worker', () => {
  const campo = (nomi: string[]): CampoListaWorker => ({ id: 'c', name: 'Business', type: 'drop_down', options: nomi.map((n, i) => ({ id: `id${i}`, name: n })) });
  const insiemi: string[][] = [
    ['visual', 'reti', 'heyciar'],
    ['Visual', 'Reti', 'Heyciar'],
    ['visual.gazzolaelia.it', 'reti.gazzolaelia.it', 'heyciar.it'],
    ['VISUAL', 'RETI', 'HEYCIAR.IT'],
    ['Reti Gazzola', 'visual-3d', 'hey ciar'],
    ['reti', 'Reti'],
    ['altro', 'ancora'],
    [],
    ['serrandasu', 'gazzolaelia'],
    ['heyciar.com', 'reti.it'],
  ];
  const richieste: string[][] = [
    ...Object.values(NOMI_VOCE),
    ['serrandasu.it'],
    ['reti.gazzolaelia.it', 'reti'],
    ['gazzolaelia.it'],
    ['heyciar'],
    [''],
    [],
    ['RETI'],
  ];

  it('opzionePerNome dello script dà gli stessi risultati di quella di src/worker.ts su un insieme di casi', () => {
    let confronti = 0;
    for (const ops of insiemi) {
      for (const nomi of richieste) {
        expect(opzionePerNome(campo(ops), nomi), JSON.stringify({ ops, nomi })).toBe(opzionePerNomeWorker(campo(ops), nomi));
        confronti++;
      }
    }
    expect(opzionePerNome(undefined, ['reti'])).toBe(opzionePerNomeWorker(undefined, ['reti']));
    expect(confronti).toBe(insiemi.length * richieste.length);
  });

  it('il campo Business si trova per nome come nel worker (norm(name) === "business")', async () => {
    // "BUSINESS", "Business " e "business" valgono; "Business unit" no (come in sceltaBusiness del worker)
    for (const [nome, atteso] of [['BUSINESS', true], ['Business ', true], ['business', true], ['Business unit', false]] as const) {
      const a = ambiente({
        speciale: (m, p) =>
          p === `/list/${LISTA_CLIENTI}/field`
            ? risposta(200, { fields: [{ id: 'CF-BIZ-C', name: nome, type: 'drop_down', type_config: { options: OPZ_STANDARD } }, { id: F_REL_CLI, name: 'r', type: 'list_relationship' }] })
            : undefined,
      });
      const esito = await a.vai();
      const clienti = (esito!.json.liste as { id: string; campo_business_id: string | null }[]).find((l) => l.id === LISTA_CLIENTI)!;
      expect(clienti.campo_business_id !== null, nome).toBe(atteso);
    }
  });
});

describe('file veri: cartella 0700, file 0600', () => {
  it('le dipendenze reali creano la cartella 0700 e i file 0600, e leggono/controllano i file', async () => {
    const base = await mkdtemp(join(tmpdir(), 'business-esistenti-'));
    try {
      const a = ambiente();
      const uscita = join(base, 'nuova', 'uscita');
      const reali = creaDipendenzeReali();
      const dip: Dipendenze = { ...a.dip, creaCartella: reali.creaCartella, scrivi: reali.scrivi, leggi: reali.leggi, esiste: reali.esiste, conferma: async () => true };
      await esegui(a.opz({ uscita, scrivi: true }), dip);
      expect((await stat(uscita)).mode & 0o777).toBe(0o700);
      for (const nome of ['anteprima.json', 'riepilogo.md', 'annullo.json', 'esito-scrittura.json']) expect((await stat(join(uscita, nome))).mode & 0o777, nome).toBe(0o600);
      const testo = await readFile(join(uscita, 'annullo.json'), 'utf8');
      expect(testo).not.toContain(TOKEN);
      expect(await reali.esiste(join(uscita, 'annullo.json'))).toBe(true);
      expect(await reali.esiste(join(uscita, 'non-c-e.json'))).toBe(false);
      // ripristino dal file vero
      const esito = await esegui(a.opz({ uscita, ripristina: join(uscita, 'annullo.json') }), dip);
      expect(esito!.scritte).toBe(5);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe('creaClient: scritture', () => {
  it('POST con corpo JSON {value}, DELETE senza corpo; Authorization = token senza Bearer', async () => {
    const a = ambiente();
    const c = creaClient(a.opz(), a.dip, false);
    await c.imposta('D1', 'CF-BIZ-D', 'o-reti');
    await c.svuota('D1', 'CF-BIZ-D');
    expect(a.chiamate.map((x) => `${x.metodo} ${x.path} ${x.body} ${x.auth}`)).toEqual([`POST /task/D1/field/CF-BIZ-D {"value":"o-reti"} ${TOKEN}`, `DELETE /task/D1/field/CF-BIZ-D null ${TOKEN}`]);
    expect(c.scritture()).toBe(2);
    expect(c.letture()).toBe(0);
  });
});

// Script di esplorazione della struttura ClickUp (scripts/clickup/esplora-struttura.ts): fetch finto, orologio finto, nessuna rete.
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { esplora, diagnostica, pulisciToken, causaRete, tipoContenuto, leggiArgomenti, ottieniToken, ErroreHttp, creaAnonimizzatore, type Dipendenze, type Opzioni } from '../scripts/clickup/esplora-struttura.js';

const TOKEN = 'pk_TOKEN_FINTO_DI_PROVA_0123456789';
// Valori che NON devono mai comparire nell'output
const VIETATI = ['SEGRETO-NOME-TASK', 'SEGRETO-DESCRIZIONE', 'SEGRETO-VALORE-CAMPO', 'SEGRETO-COMMENTO', 'mario.rossi@cliente.example', 'SEGRETO-NOME-PERSONA', 'hook.example/segreto-endpoint'];

function risposta(stato: number, corpo: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corpo), { status: stato, headers: { 'content-type': 'application/json', ...headers } });
}

interface Chiamata { t: number; metodo: string; path: string; auth: string | null }

function ambiente(opzioni: { listeExtra?: number; rispostaSpeciale?: (path: string, n: number) => Response | undefined } = {}) {
  let t = 1_000_000;
  const chiamate: Chiamata[] = [];
  const file = new Map<string, string>();
  const righe: string[] = [];
  let conteggioPath = new Map<string, number>();

  const taskDi = (listaId: string, archived: boolean) => {
    if (listaId !== 'L1') return [];
    if (archived) return [{ id: 'T9', name: 'SEGRETO-NOME-TASK-arch', description: 'SEGRETO-DESCRIZIONE', assignees: [], custom_fields: [] }];
    const campiTask = (vero: boolean | null) => [
      { id: 'CF-PF', name: 'Inviapf', type: 'checkbox', value: vero },
      { id: 'CF-TXT', name: 'Cliente', type: 'text', value: 'SEGRETO-VALORE-CAMPO' },
    ];
    const persona = { id: 77, username: 'SEGRETO-NOME-PERSONA', email: 'mario.rossi@cliente.example' };
    return [
      { id: 'T1', name: 'SEGRETO-NOME-TASK-1', description: 'SEGRETO-DESCRIZIONE', assignees: [persona], custom_fields: campiTask(true), parent: null },
      { id: 'T2', name: 'SEGRETO-NOME-TASK-2', description: 'SEGRETO-DESCRIZIONE', assignees: [persona, { id: 78, email: 'altro@cliente.example' }], custom_fields: campiTask(false), parent: 'T1' },
      { id: 'T3', name: 'SEGRETO-NOME-TASK-3', description: 'SEGRETO-DESCRIZIONE', assignees: [], custom_fields: campiTask(true), parent: 'T1' },
    ];
  };

  const listeExtra = Array.from({ length: opzioni.listeExtra ?? 0 }, (_, i) => ({ id: `X${i}`, name: `Lista extra ${i}` }));

  const instrada = (path: string): Response => {
    const [p, qs] = path.split('?');
    const q = new URLSearchParams(qs ?? '');
    if (p === '/team') return risposta(200, { teams: [{ id: 'W1', name: 'Studio Cliente Rossi SRL', members: [{ user: { id: 1, email: 'mario.rossi@cliente.example', username: 'SEGRETO-NOME-PERSONA' } }, { user: { id: 2, email: 'a@b.example' } }] }] });
    if (p === '/team/W1/plan') return risposta(200, { plan_id: 777, plan_name: 'Business' });
    if (p === '/team/W1/webhook') return risposta(200, { webhooks: [{ id: 'wh1', endpoint: `https://hook.example/segreto-endpoint?k=${TOKEN}`, events: ['taskUpdated'], space_id: 'S1', health: { status: 'active', fail_count: 0 } }] });
    if (p === '/team/W1/space') return risposta(200, { spaces: [{ id: 'S1', name: 'Clienti ACME Spa' }] });
    if (p === '/space/S1/folder') return risposta(200, { folders: [{ id: 'F1', name: 'Cartella Beta', lists: [{ id: 'L1', name: 'Proforme e fatture', task_count: '4' }] }] });
    if (p === '/space/S1/list') return risposta(200, { lists: [{ id: 'L2', name: 'Contatti' }, ...listeExtra] });
    if (p === '/list/L1') return risposta(200, { id: 'L1', name: 'Proforme e fatture', task_count: 4, statuses: [{ status: 'pf inviata', type: 'open', orderindex: 0 }, { status: 'pagata', type: 'closed', orderindex: 1 }] });
    if (p === '/list/L1/field') {
      return risposta(200, {
        fields: [
          { id: 'CF-BIZ', name: 'Business', type: 'drop_down', type_config: { options: [{ id: 'o1', name: 'reti.gazzolaelia.it', orderindex: 0 }, { id: 'o2', name: 'heyciar.it', orderindex: 1 }] } },
          { id: 'CF-CLI', name: 'Cliente (menu)', type: 'drop_down', type_config: { options: Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, name: `Cliente-Opzione-${i}`, orderindex: i })) } },
          { id: 'CF-PF', name: 'Inviapf', type: 'checkbox', type_config: {} },
          { id: 'CF-TXT', name: 'Cliente', type: 'text', type_config: {} },
          { id: 'CF-REL', name: 'Referente', type: 'list_relationship', type_config: { subcategory_id: 'L2' } },
        ],
      });
    }
    if (p.startsWith('/list/') && p.endsWith('/field')) return risposta(200, { fields: [] });
    if (p.startsWith('/list/') && p.endsWith('/task')) {
      const id = p.split('/')[2]!;
      const pagina = Number(q.get('page'));
      return risposta(200, { tasks: pagina === 0 ? taskDi(id, q.get('archived') === 'true') : [], last_page: true });
    }
    if (p.startsWith('/list/')) return risposta(200, { id: p.split('/')[2], statuses: [{ status: 'open', type: 'open' }] });
    if (p.startsWith('/task/') && p.endsWith('/comment')) {
      return risposta(200, { comments: p === '/task/T1/comment' ? [{ id: 'c1', comment_text: 'SEGRETO-COMMENTO', user: { email: 'mario.rossi@cliente.example' } }] : [] });
    }
    return risposta(404, { err: 'non trovato', ECODE: 'X' });
  };

  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const path = u.replace('https://clickup.finto/api/v2', '');
    chiamate.push({ t, metodo: init?.method ?? 'GET', path, auth: new Headers(init?.headers).get('authorization') });
    const n = (conteggioPath.get(path) ?? 0) + 1;
    conteggioPath.set(path, n);
    return opzioni.rispostaSpeciale?.(path, n) ?? instrada(path);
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
  };
  const opz = (extra: Partial<Opzioni> = {}): Opzioni => ({
    token: TOKEN,
    uscita: '/finto/uscita',
    anonimizzaNomi: false,
    si: true,
    diagnostica: false,
    campione: 20,
    rpm: 30,
    apiUrl: 'https://clickup.finto/api/v2',
    maxPagineTask: 50,
    ...extra,
  });
  return { dip, opz, chiamate, file, righe, vai: (o: Opzioni = opz()) => esplora(o, dip), tempo: () => t };
}

const tuttoIlTesto = (a: ReturnType<typeof ambiente>) => [...a.file.values()].join('\n') + '\n' + a.righe.join('\n');

describe('esplorazione ClickUp: nessun valore in uscita', () => {
  it('struttura e conteggi corretti, nessun valore anche se il finto li restituisce', async () => {
    const a = ambiente();
    const esito = await a.vai();
    expect(esito).not.toBeNull();
    const testo = tuttoIlTesto(a);
    for (const v of VIETATI) expect(testo, v).not.toContain(v);
    expect(testo).not.toMatch(/@[a-z]+\.example/);
    // i file sono due: json e riepilogo
    expect([...a.file.keys()].sort()).toEqual(['/finto/uscita/riepilogo.md', '/finto/uscita/struttura.json']);

    const j = esito!.json;
    const ws = j.workspace[0];
    expect(ws.membri_conteggio).toBe(2);
    expect(ws.piano).toMatchObject({ disponibile: true, plan_name: 'Business' });
    expect(ws.webhook.numero).toBe(1);
    expect(ws.webhook.elenco[0]).not.toHaveProperty('endpoint');
    expect(ws.automazioni.nota).toContain('[DA VERIFICARE]');
    const l1 = ws.spazi[0].cartelle[0].liste[0];
    expect(l1.nome).toBe('Proforme e fatture');
    expect(l1.task).toMatchObject({ attive: 3, archiviate: 1, totali: 4, subtask: 2, task_con_subtask: 1, con_assegnatari: 2, assegnazioni_totali: 3, assegnatari_distinti: 2 });
    expect(l1.stati).toEqual([{ nome: 'pf inviata', tipo: 'open', ordine: 0 }, { nome: 'pagata', tipo: 'closed', ordine: 1 }]);
    // campi: opzioni dei menu (struttura) presenti, ruoli riconosciuti
    const biz = l1.campi.find((c: { id: string }) => c.id === 'CF-BIZ');
    expect(biz.opzioni.map((o: { nome: string }) => o.nome)).toEqual(['reti.gazzolaelia.it', 'heyciar.it']);
    expect(biz.ruoli).toContain('business');
    // menu con più di 40 opzioni: solo il numero, mai l'elenco
    const lungo = l1.campi.find((c: { id: string }) => c.id === 'CF-CLI');
    expect(lungo.opzioni_numero).toBe(50);
    expect(lungo).not.toHaveProperty('opzioni');
    expect(testo).not.toContain('Cliente-Opzione-');
    expect(testo).toContain('50 opzioni');
    const rel = l1.campi.find((c: { id: string }) => c.id === 'CF-REL');
    expect(rel.liste_collegate).toEqual([{ id: 'L2', nome: 'Contatti', noto: true }]);
    expect(rel.ruoli).toContain('relazione_contatti');
    // solo il conteggio dei task con il campo proforma vero
    expect(l1.controlli_proforma).toEqual([{ campo_id: 'CF-PF', nome: 'Inviapf', tipo: 'checkbox', task_con_campo: 3, task_con_campo_vero: 2 }]);
    // commenti: solo conteggio
    expect(l1.commenti).toMatchObject({ campione: 4, task_con_commenti_nel_campione: 1 });
    expect(Object.keys(l1.commenti)).not.toContain('testi');
  });

  it('il campione dei commenti non supera 20 task per lista, anche se si chiede di più', async () => {
    expect(leggiArgomenti(['--campione', '500'], {})).toMatchObject({ campione: 20 });
    const a = ambiente();
    await a.vai(a.opz({ campione: 1 }));
    expect(a.chiamate.filter((c) => c.path.endsWith('/comment')).length).toBe(1);
  });

  it('solo richieste GET', async () => {
    const a = ambiente();
    await a.vai();
    expect(new Set(a.chiamate.map((c) => c.metodo))).toEqual(new Set(['GET']));
  });
});

describe('esplorazione ClickUp: il token non compare mai', () => {
  it('né in stdout né nei file, nemmeno se compare in una risposta o in un errore', async () => {
    const a = ambiente({ rispostaSpeciale: (path) => (path === '/list/L2/field' ? risposta(403, { err: `vietato per ${TOKEN}` }) : undefined) });
    const esito = await a.vai();
    expect(esito).not.toBeNull();
    expect(tuttoIlTesto(a)).not.toContain(TOKEN);
    expect(tuttoIlTesto(a)).not.toContain('pk_');
    // il token è usato solo nell'intestazione Authorization
    expect(a.chiamate.every((c) => c.auth === TOKEN)).toBe(true);
    const l2 = esito!.json.workspace[0].spazi[0].liste_senza_cartella[0];
    expect(l2.errori.join(' ')).toContain('HTTP 403');
  });

  it('un errore fatale non rivela il token', async () => {
    const a = ambiente({ rispostaSpeciale: (path) => (path === '/team' ? risposta(401, { err: `token ${TOKEN} non valido` }) : undefined) });
    const errore = await a.vai().then(() => null, (e: unknown) => e as Error);
    expect(errore).toBeInstanceOf(ErroreHttp);
    expect((errore as ErroreHttp).stato).toBe(401);
    expect(errore!.message).not.toContain(TOKEN);
  });

  it('il token si legge dall\'ambiente; se manca si chiede (nascosto) e non si usa altro', async () => {
    let chiesto = 0;
    const chiedi = async () => {
      chiesto++;
      return `  ${TOKEN}\n`;
    };
    expect(await ottieniToken({ CLICKUP_API_TOKEN: 'da-env' }, chiedi)).toBe('da-env');
    expect(chiesto).toBe(0);
    expect(await ottieniToken({}, chiedi)).toBe(TOKEN);
    expect(chiesto).toBe(1);
    await expect(ottieniToken({ CLICKUP_API_TOKEN: '  ' }, async () => '')).rejects.toThrow('token vuoto');
    // il token non è un'opzione da riga di comando (finirebbe nella history)
    expect(() => leggiArgomenti(['--token', 'x'], {})).toThrow('opzione sconosciuta');
  });
});

describe('esplorazione ClickUp: limite di frequenza', () => {
  it('mai più di 30 richieste in una finestra di 60 secondi', async () => {
    const a = ambiente({ listeExtra: 20 });
    await a.vai();
    expect(a.chiamate.length).toBeGreaterThan(90);
    const t = a.chiamate.map((c) => c.t);
    for (let i = 0; i < t.length; i++) {
      const inFinestra = t.filter((x) => x >= t[i]! && x < t[i]! + 60_000).length;
      expect(inFinestra).toBeLessThanOrEqual(30);
    }
  });

  it('--rpm sopra 30 viene riportato a 30', () => {
    expect(leggiArgomenti(['--rpm', '100'], {})).toMatchObject({ rpm: 30 });
    expect(leggiArgomenti(['--rpm', '10'], {})).toMatchObject({ rpm: 10 });
  });

  it('un 429 con Retry-After è rispettato e la richiesta viene ripetuta', async () => {
    const a = ambiente({ rispostaSpeciale: (path, n) => (path.startsWith('/space/S1/folder') && n === 1 ? risposta(429, { err: 'rate limit' }, { 'Retry-After': '45' }) : undefined) });
    const esito = await a.vai();
    expect(esito).not.toBeNull();
    const tentativi = a.chiamate.filter((c) => c.path.startsWith('/space/S1/folder'));
    expect(tentativi.length).toBe(2);
    expect(tentativi[1]!.t - tentativi[0]!.t).toBeGreaterThanOrEqual(45_000);
    // anche dopo il 429 la frequenza resta entro i 30 al minuto
    const t = a.chiamate.map((c) => c.t);
    for (const x of t) expect(t.filter((y) => y >= x && y < x + 60_000).length).toBeLessThanOrEqual(30);
  });

  it('429 ripetuti oltre il limite di tentativi: errore, senza ciclo infinito', async () => {
    const a = ambiente({ rispostaSpeciale: (path) => (path === '/team' ? risposta(429, {}, { 'Retry-After': '1' }) : undefined) });
    await expect(a.vai()).rejects.toThrow('429');
  });
});

describe('esplorazione ClickUp: risposte non valide', () => {
  const corpoRotto = () => new Response('<html>SEGRETO-CORPO-ERRORE', { status: 200, headers: { 'content-type': 'text/html' } });

  it('un corpo non JSON è trattato come errore di rete: si riprova, poi ErroreHttp senza testo del corpo', async () => {
    const a = ambiente({ rispostaSpeciale: (path) => (path === '/team' ? corpoRotto() : undefined) });
    const errore = await a.vai().then(() => null, (e: unknown) => e as Error);
    expect(errore).toBeInstanceOf(ErroreHttp);
    expect((errore as ErroreHttp).stato).toBe(0);
    expect(errore!.message).not.toContain('SEGRETO-CORPO-ERRORE');
    expect(errore!.message).not.toContain('<html>');
    expect(errore!.message).toContain('risposta non JSON (HTTP 200, content-type text/html)');
    expect(a.chiamate.filter((c) => c.path === '/team').length).toBe(4); // 1 + 3 tentativi
  });

  it('un corpo non JSON solo la prima volta: la richiesta riuscita al secondo tentativo', async () => {
    const a = ambiente({ rispostaSpeciale: (path, n) => (path === '/team' && n === 1 ? corpoRotto() : undefined) });
    expect(await a.vai()).not.toBeNull();
    expect(a.chiamate.filter((c) => c.path === '/team').length).toBe(2);
    expect(tuttoIlTesto(a)).not.toContain('SEGRETO-CORPO-ERRORE');
  });
});

describe('esplorazione ClickUp: stima, conferma, anonimizzazione', () => {
  it('senza --si chiede conferma dopo la stima; se negata non scrive nulla', async () => {
    const a = ambiente();
    let domande = 0;
    a.dip.conferma = async () => {
      domande++;
      return false;
    };
    const esito = await a.vai(a.opz({ si: false }));
    expect(esito).toBeNull();
    expect(domande).toBe(1);
    expect(a.file.size).toBe(0);
    expect(a.righe.join('\n')).toMatch(/Tempo stimato: \d+-\d+ minuti/);
    // fase 2 mai partita: nessuna richiesta di task o commenti
    expect(a.chiamate.some((c) => c.path.includes('/task'))).toBe(false);
  });

  it('--si non chiede nulla', async () => {
    const a = ambiente();
    a.dip.conferma = async () => {
      throw new Error('non doveva chiedere');
    };
    expect(await a.vai()).not.toBeNull();
  });

  it('--anonimizza-nomi sostituisce workspace, spazi, cartelle e liste con un hash corto; id e campi restano', async () => {
    const a = ambiente();
    const esito = await a.vai(a.opz({ anonimizzaNomi: true }));
    const testo = tuttoIlTesto(a);
    for (const nome of ['Studio Cliente Rossi', 'Clienti ACME', 'Cartella Beta', 'Proforme e fatture', 'Contatti']) expect(testo, nome).not.toContain(nome);
    const ws = esito!.json.workspace[0];
    expect(ws.nome).toMatch(/^workspace-[0-9a-f]{8}$/);
    expect(ws.spazi[0].nome).toMatch(/^spazio-[0-9a-f]{8}$/);
    expect(ws.spazi[0].cartelle[0].nome).toMatch(/^cartella-[0-9a-f]{8}$/);
    const l1 = ws.spazi[0].cartelle[0].liste[0];
    expect(l1.nome).toMatch(/^lista-[0-9a-f]{8}$/);
    expect(l1.id).toBe('L1');
    // i nomi dei campi e delle opzioni sono struttura e restano; la relazione verso i contatti si riconosce dal nome vero
    const rel = l1.campi.find((c: { id: string }) => c.id === 'CF-REL');
    expect(rel.nome).toBe('Referente');
    expect(rel.liste_collegate[0].nome).toMatch(/^lista-[0-9a-f]{8}$/);
    expect(rel.liste_collegate[0].nome).toBe(ws.spazi[0].liste_senza_cartella[0].nome);
    expect(rel.ruoli).toContain('relazione_contatti');
    // anche i nomi delle opzioni dei menu diventano un hash; restano id e numero
    expect(testo).not.toContain('heyciar.it');
    expect(testo).not.toContain('reti.gazzolaelia.it');
    const biz = l1.campi.find((c: { id: string }) => c.id === 'CF-BIZ');
    expect(biz.opzioni.map((o: { nome: string }) => o.nome).every((n: string) => /^opzione-[0-9a-f]{8}$/.test(n))).toBe(true);
    expect(biz.opzioni.map((o: { id: string }) => o.id)).toEqual(['o1', 'o2']);
    for (const v of VIETATI) expect(testo, v).not.toContain(v);
  });

  it('senza --anonimizza-nomi i nomi restano; l\'hash cambia a ogni esecuzione (sale) ma è stabile nella stessa', () => {
    expect(creaAnonimizzatore(false)('lista', 'Mario')).toBe('Mario');
    const a1 = creaAnonimizzatore(true, 'sale1');
    const a2 = creaAnonimizzatore(true, 'sale2');
    expect(a1('lista', 'Mario')).toBe(a1('lista', 'Mario'));
    expect(a1('lista', 'Mario')).not.toBe(a2('lista', 'Mario'));
    expect(a1('lista', null)).toBeNull();
  });
});

// ---- diagnostica degli errori di rete e correttezza della richiesta a /team ----

const fetchVero: typeof fetch = (u, i) => fetch(u, i);

interface ServerFinto { url: string; visti: { metodo: string; url: string; headers: IncomingHttpHeaders }[]; chiudi: () => Promise<void> }

async function avviaServer(gestore: (url: string) => { stato: number; tipo: string; corpo: string }): Promise<ServerFinto> {
  const visti: ServerFinto['visti'] = [];
  const srv: Server = createServer((req, res) => {
    visti.push({ metodo: req.method ?? '', url: req.url ?? '', headers: req.headers });
    const r = gestore(req.url ?? '');
    res.writeHead(r.stato, { 'content-type': r.tipo });
    res.end(r.corpo);
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const porta = (srv.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${porta}/api/v2`, visti, chiudi: () => new Promise<void>((ok) => srv.close(() => ok())) };
}

const json = (o: unknown) => ({ stato: 200, tipo: 'application/json', corpo: JSON.stringify(o) });

describe('esplorazione ClickUp: richiesta a /team e diagnostica', () => {
  it('con il fetch vero: GET /api/v2/team, Authorization = token senza Bearer, Accept JSON; il JSON si legge', async () => {
    const srv = await avviaServer((url) => {
      if (url === '/api/v2/team') return json({ teams: [{ id: 'W1', name: 'W', members: [] }] });
      if (url.startsWith('/api/v2/team/W1/space')) return json({ spaces: [] });
      return { stato: 404, tipo: 'application/json', corpo: '{"err":"x"}' };
    });
    try {
      const a = ambiente();
      a.dip.fetchFn = fetchVero;
      const esito = await esplora(a.opz({ apiUrl: srv.url }), a.dip);
      expect(esito).not.toBeNull();
      expect(esito!.json.workspace[0].id).toBe('W1');
      const primo = srv.visti[0]!;
      expect(primo.metodo).toBe('GET');
      expect(primo.url).toBe('/api/v2/team');
      expect(primo.headers.authorization).toBe(TOKEN);
      expect(primo.headers.accept).toBe('application/json');
      expect(srv.visti.every((v) => v.metodo === 'GET' && v.headers.authorization === TOKEN)).toBe(true);
    } finally {
      await srv.chiudi();
    }
  });

  it.each([401, 403])('HTTP %i è riportato come HTTP, non come rete, e senza ritentare', async (stato) => {
    const a = ambiente({ rispostaSpeciale: (path) => (path === '/team' ? risposta(stato, { err: `Token invalid ${TOKEN}`, ECODE: 'OAUTH_019' }) : undefined) });
    const errore = await a.vai().then(() => null, (e: unknown) => e as ErroreHttp);
    expect(errore).toBeInstanceOf(ErroreHttp);
    expect(errore!.stato).toBe(stato);
    expect(errore!.message).toContain(`-> ${stato}`);
    expect(errore!.message).not.toContain('rete');
    expect(errore!.message).not.toContain(TOKEN);
    expect(a.chiamate.filter((c) => c.path === '/team').length).toBe(1);
  });

  it('errore di rete: il messaggio riporta il codice della causa (ENOTFOUND, ECONNRESET, CERT, UND_ERR), mai il messaggio originale', async () => {
    const casi: [Error, string][] = [
      [Object.assign(new TypeError(`fetch failed ${TOKEN}`), { cause: Object.assign(new Error(`getaddrinfo ${TOKEN}`), { code: 'ENOTFOUND' }) }), 'rete (causa: ENOTFOUND)'],
      [Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) }), 'rete (causa: ECONNRESET)'],
      [Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) }), 'rete (causa: UNABLE_TO_VERIFY_LEAF_SIGNATURE)'],
      [Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }), 'rete (causa: UND_ERR_CONNECT_TIMEOUT)'],
      [Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new AggregateError([Object.assign(new Error('x'), { code: 'ENETUNREACH' })]), { errors: [{ code: 'ENETUNREACH' }] }) }), 'rete (causa: ENETUNREACH)'],
      [new TypeError(`Headers.append: "${TOKEN}\n" is an invalid header value`), 'richiesta non valida (causa: TypeError: valore di intestazione non valido'],
      [new Error(`boom ${TOKEN}`), 'rete (causa: Error)'],
    ];
    for (const [err, atteso] of casi) {
      const a = ambiente();
      a.dip.fetchFn = (async () => {
        throw err;
      }) as typeof fetch;
      const errore = await a.vai().then(() => null, (e: unknown) => e as ErroreHttp);
      expect(errore).toBeInstanceOf(ErroreHttp);
      expect(errore!.stato).toBe(0);
      expect(errore!.message).toContain(atteso);
      expect(errore!.message).not.toContain(TOKEN);
      expect(errore!.message).not.toContain('getaddrinfo');
    }
  });

  it('causaRete: valori non sicuri non passano; il timeout è riconosciuto', () => {
    expect(causaRete({ cause: { code: 'ENOTFOUND; rm -rf' }, name: 'TypeError' })).toBe('TypeError');
    expect(causaRete(new DOMException('x', 'TimeoutError'))).toContain('timeout');
    expect(causaRete(undefined)).toBe('sconosciuta');
    expect(tipoContenuto(new Response('x', { headers: { 'content-type': 'Text/HTML; charset=utf-8' } }))).toBe('text/html');
    expect(tipoContenuto(new Response(null))).toBe('assente');
  });

  it('un token con caratteri non ammessi si rifiuta prima di ogni richiesta, senza stamparlo', async () => {
    const cattivo = 'pk_con spazio\ne a capo';
    const a = ambiente();
    const errore = await a.vai(a.opz({ token: cattivo })).then(() => null, (e: unknown) => e as Error);
    expect(errore!.message).toContain('caratteri non ammessi');
    expect(errore!.message).not.toContain('spazio');
    expect(a.chiamate.length).toBe(0);
  });

  it('token: a capo finale, spazi, virgolette e marcatori di incolla sono tolti; spazi o a capo interni sono rifiutati', async () => {
    expect(pulisciToken(`${TOKEN}\n`)).toBe(TOKEN);
    expect(pulisciToken(`  ${TOKEN}\r\n`)).toBe(TOKEN);
    expect(pulisciToken(`\u001b[200~${TOKEN}\u001b[201~`)).toBe(TOKEN);
    expect(pulisciToken(`"${TOKEN}"`)).toBe(TOKEN);
    expect(await ottieniToken({ CLICKUP_API_TOKEN: `${TOKEN}\n` }, async () => '')).toBe(TOKEN);
    expect(await ottieniToken({}, async () => `${TOKEN}\r\n`)).toBe(TOKEN);
    for (const cattivo of ['pk_con spazio', 'pk_con\ninterno', 'pk_\u0007bel', 'pk_è_accentata']) {
      const a = ambiente();
      const errore = await a.vai(a.opz({ token: pulisciToken(cattivo) })).then(() => null, (e: unknown) => e as Error);
      expect(errore!.message, cattivo).toContain('caratteri non ammessi');
      expect(a.chiamate.length).toBe(0);
    }
  });

  it('--diagnostica si riconosce e non ha valori', () => {
    expect(leggiArgomenti(['--diagnostica'], {})).toMatchObject({ diagnostica: true });
    expect(leggiArgomenti([], {})).toMatchObject({ diagnostica: false });
  });

  it('diagnostica: una sola GET a /team, stampa HTTP, content-type e causa; mai corpo né token', async () => {
    const srv = await avviaServer(() => ({ stato: 401, tipo: 'text/html; charset=utf-8', corpo: `<html>SEGRETO-CORPO-DIAG ${TOKEN}</html>` }));
    try {
      const a = ambiente();
      a.dip.fetchFn = fetchVero;
      const codice = await diagnostica(a.opz({ apiUrl: srv.url }), a.dip);
      const testo = a.righe.join('\n');
      expect(codice).toBe(1);
      expect(srv.visti.length).toBe(1);
      expect(srv.visti[0]!.url).toBe('/api/v2/team');
      expect(testo).toContain('HTTP 401');
      expect(testo).toContain('content-type: text/html');
      expect(testo).toContain('corpo JSON valido: no');
      expect(testo).toContain(`lunghezza ${TOKEN.length}`);
      expect(testo).not.toContain('SEGRETO-CORPO-DIAG');
      expect(testo).not.toContain(TOKEN);
    } finally {
      await srv.chiudi();
    }
  });

  it('diagnostica con risposta valida: 0 e numero di workspace, nessun nome', async () => {
    const srv = await avviaServer(() => json({ teams: [{ id: '1', name: 'SEGRETO-NOME-TEAM' }, { id: '2', name: 'altro' }] }));
    try {
      const a = ambiente();
      a.dip.fetchFn = fetchVero;
      expect(await diagnostica(a.opz({ apiUrl: srv.url }), a.dip)).toBe(0);
      const testo = a.righe.join('\n');
      expect(testo).toContain('HTTP 200');
      expect(testo).toContain('workspace visibili: 2');
      expect(testo).not.toContain('SEGRETO-NOME-TEAM');
    } finally {
      await srv.chiudi();
    }
  });

  it('diagnostica con connessione rifiutata (fetch vero su una porta chiusa): causa ECONNREFUSED', async () => {
    const srv = await avviaServer(() => json({}));
    const url = srv.url;
    await srv.chiudi();
    const a = ambiente();
    a.dip.fetchFn = fetchVero;
    expect(await diagnostica(a.opz({ apiUrl: url }), a.dip)).toBe(1);
    const testo = a.righe.join('\n');
    expect(testo).toContain('Errore nella chiamata, causa: ECONNREFUSED');
    expect(testo).not.toContain(TOKEN);
  });

  it('diagnostica con token dal formato strano: lo dice e non lo stampa', async () => {
    const a = ambiente();
    a.dip.fetchFn = fetchVero;
    const cattivo = 'pk_con\nacapo';
    expect(await diagnostica(a.opz({ token: cattivo, apiUrl: 'http://127.0.0.1:9/api/v2' }), a.dip)).toBe(1);
    const testo = a.righe.join('\n');
    expect(testo).toContain('solo caratteri ammessi: NO');
    expect(testo).toMatch(/Errore nella chiamata, causa: TypeError: valore di intestazione non valido/);
    expect(testo).not.toContain('acapo');
  });
});

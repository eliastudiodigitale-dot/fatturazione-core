// Flusso proforme P1 (#103): rotta del portale GET /dashboard/api/proforme/da-approvare (solo owner). Legge da ClickUp con lo strato del portale (corsia
// interattiva, cache di 3 minuti), niente nel DB, nei log o su disco. Postgres reale (sessioni e permessi); ClickUp finto.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { ErroreClickUp, ErroreCodaClickUpPiena, type CampoLista } from '../src/clickup.js';
import { ClickUpFinto, admin, cfgConListe, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const VISUAL = '90158195857';
const LISTA = '901517931489';
const LISTE = [{ attivita: VISUAL, lista: LISTA }];
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: 'lista-doc',
  CLICKUP_LIST_ID_PROFORMA: 'lista-doc',
  PROFORME_FLUSSO_ATTIVO: 'true',
};
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');
const URL = '/dashboard/api/proforme/da-approvare';

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI = (): CampoLista[] => [
  campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
  campo('f-vpf', 'valorepf', 'formula'), campo('f-firm', 'Firmato per', 'currency'), campo('f-sc', 'Sconto appl.', 'currency'), campo('f-ex', 'Extra', 'currency'), campo('f-sp', 'spese', 'currency'),
  campo('f-inv', 'inviapf', 'date'), campo('f-mail', 'email lavoro', 'email'), campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
];
const SENSIBILI = ['Mario Rossi', 'Bianchi SRL', 'Render Villa Bianchi', 'Studio Verdi', 'mario@rossi.example', 'cli-rossi', 'cli-bianchi'];

function scenario() {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(LISTA, CAMPI());
  const t = (n: string) => String(new Date(n).getTime());
  finto.aggiungiCrm(LISTA, { id: 'p2', nome: 'Altro lavoro', campi: { 'f-pf': 'true', 'f-pub': 'b', 'f-firm': '500', 'f-vpf': '500', 'f-inv': t('2026-12-11T09:00:00Z') }, relazioni: { 'f-cli': [{ id: 'cli-bianchi', nome: 'Bianchi SRL' }] } });
  finto.aggiungiCrm(LISTA, {
    id: 'p1',
    nome: 'Render Villa Bianchi',
    campi: { 'f-pf': 'true', 'f-pub': 'a', 'f-firm': '1000', 'f-vpf': '970', 'f-sc': '100', 'f-ex': '50', 'f-sp': '20', 'f-inv': t('2026-12-10T09:00:00Z'), 'f-mail': 'mario@rossi.example' },
    relazioni: { 'f-cli': [{ id: 'cli-rossi', nome: 'Mario Rossi' }] },
  });
  finto.aggiungiCrm(LISTA, { id: 'altro', nome: 'Non pronto', campi: { 'f-pf': 'false', 'f-pub': 'c', 'f-firm': '300' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Studio Verdi' }] } });
  return finto;
}
const app = (o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; liste?: { attivita: string; lista: string }[]; logger?: unknown } = {}) =>
  costruisci({ pool, cfg: cfgConListe({ ...ENV, ...o.env }, o.liste ?? LISTE), clickup: o.clickup, logger: o.logger });

describe('permessi', () => {
  it('senza sessione 401; amministrazione e assistenza 403 (solo owner); owner 200 con intestazione no-store', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto });
    for (const u of [URL, `${URL}/conteggio`]) {
      expect((await a.inject({ method: 'GET', url: u })).statusCode).toBe(401);
      expect((await a.inject({ method: 'GET', url: u, headers: AMM })).statusCode).toBe(403);
      expect((await a.inject({ method: 'GET', url: u, headers: ASS })).statusCode).toBe(403);
    }
    expect(finto.chiamate).toBe(0); // i rifiuti non toccano ClickUp
    const r = await a.inject({ method: 'GET', url: URL, headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    await a.close();
  });
  it('/me dice che l’owner può vedere le proforme e gli altri ruoli no', async () => {
    const { app: a } = await app({ clickup: scenario() });
    expect((await a.inject({ method: 'GET', url: '/dashboard/api/me', headers: OWNER })).json().permessi.proforme).toBe(true);
    expect((await a.inject({ method: 'GET', url: '/dashboard/api/me', headers: AMM })).json().permessi.proforme).toBe(false);
    await a.close();
  });
});

describe('elenco', () => {
  it('B#, progetto, cliente, totale (valorepf), attività, problemi: dalla richiesta più vecchia; nessun id di cliente', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = (await a.inject({ method: 'GET', url: URL, headers: OWNER })).json();
    expect(r).toMatchObject({ attivo: true, configurato: true, totale: 2, vecchio: false });
    expect(r.proforme).toEqual([
      { numero: 'B1', task_id: 'p1', progetto: 'Render Villa Bianchi', cliente: 'Mario Rossi', totale: 970, attivita: VISUAL, attivita_nome: 'visual', richiesta_il: '2026-12-10T09:00:00.000Z', problemi: [] },
      { numero: 'B2', task_id: 'p2', progetto: 'Altro lavoro', cliente: 'Bianchi SRL', totale: 500, attivita: VISUAL, attivita_nome: 'visual', richiesta_il: '2026-12-11T09:00:00.000Z', problemi: ['email_mancante'] },
    ]);
    expect(r.liste).toEqual([expect.objectContaining({ attivita: VISUAL, lista: LISTA, stato: 'ok', business: 'ok', trovate: 2 })]);
    expect(JSON.stringify(r)).not.toContain('cli-rossi'); // nessun id di cliente verso il browser
    await a.close();
  });
  it('problemi per riga senza bloccare l’elenco: totale zero e Business non riconosciuto', async () => {
    const finto = scenario();
    finto.nomiSpazio.set(VISUAL, 'Spazio Senza Voce');
    finto.aggiungiCrm(LISTA, { id: 'p3', nome: 'Zero', campi: { 'f-pf': 'true', 'f-pub': 'z', 'f-firm': '0', 'f-vpf': '0', 'f-mail': 'a@b.example' }, relazioni: { 'f-cli': [{ id: 'c3', nome: 'Gialli' }] } });
    const { app: a } = await app({ clickup: finto });
    const r = (await a.inject({ method: 'GET', url: URL, headers: OWNER })).json();
    expect(r.totale).toBe(3);
    expect(r.liste[0].business).toBe('voce_mancante');
    const z = r.proforme.find((p: { task_id: string }) => p.task_id === 'p3');
    expect(z.problemi).toEqual(['totale_zero', 'business_non_riconosciuto']);
    expect(r.proforme.every((p: { problemi: string[] }) => p.problemi.includes('business_non_riconosciuto'))).toBe(true);
    await a.close();
  });
  it('campi attesi mancanti: la lista non si legge, l’esito lo dice (solo nomi di campo), l’elenco è vuoto', async () => {
    const finto = scenario();
    finto.campiPerLista.set(LISTA, CAMPI().filter((c) => c.id !== 'f-cli'));
    const { app: a } = await app({ clickup: finto });
    const r = (await a.inject({ method: 'GET', url: URL, headers: OWNER })).json();
    expect(r).toMatchObject({ attivo: true, configurato: true, totale: 0, proforme: [] });
    expect(r.liste[0]).toMatchObject({ stato: 'campi_non_affidabili', campi_mancanti: ['cliente'] });
    await a.close();
  });
  it('conteggio per il badge: stesso numero, senza la verifica del Business', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = (await a.inject({ method: 'GET', url: `${URL}/conteggio`, headers: OWNER })).json();
    expect(r).toEqual({ attivo: true, configurato: true, da_approvare: 2, vecchio: false });
    expect(finto.chiamate).toBe(2); // campi della lista + elenco filtrato: niente nome dello spazio
    await a.close();
  });
});

describe('conteggio del badge e schede cliente', () => {
  const senzaNome = () => {
    const finto = scenario();
    finto.aggiungiCrm(LISTA, { id: 'p9', nome: 'Senza nome', campi: { 'f-pf': 'true', 'f-pub': 'n', 'f-firm': '700', 'f-mail': 'x@y.example' }, relazioni: { 'f-cli': [{ id: 'cli-9' }] } });
    finto.aggiungiCrm(LISTA, { id: 'cli-9', nome: 'Scheda Nove', campi: {}, relazioni: {} });
    const lette: string[] = [];
    const originale = finto.leggiTask.bind(finto);
    finto.leggiTask = async (id: string) => {
      lette.push(id);
      return originale(id);
    };
    return { finto, lette };
  };
  it('il conteggio non legge nessuna scheda cliente, nemmeno con una relazione senza nome', async () => {
    const { finto, lette } = senzaNome();
    const { app: a } = await app({ clickup: finto });
    const r = (await a.inject({ method: 'GET', url: `${URL}/conteggio`, headers: OWNER })).json();
    expect(r).toMatchObject({ attivo: true, configurato: true, da_approvare: 3 });
    expect(lette).toEqual([]);
    await a.close();
  });
  it('la pagina invece risolve il nome dalla scheda (una sola lettura)', async () => {
    const { finto, lette } = senzaNome();
    const { app: a } = await app({ clickup: finto });
    const r = (await a.inject({ method: 'GET', url: URL, headers: OWNER })).json();
    expect(lette).toEqual(['cli-9']);
    expect(r.proforme.find((p: { task_id: string }) => p.task_id === 'p9').cliente).toBe('Scheda Nove');
    await a.close();
  });
});

describe('interruttore e configurazione', () => {
  it('spento: nessuna lettura di ClickUp, risposta vuota con attivo=false', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto, env: { PROFORME_FLUSSO_ATTIVO: 'false' } });
    expect((await a.inject({ method: 'GET', url: URL, headers: OWNER })).json()).toEqual({ attivo: false, configurato: false, totale: 0, proforme: [], liste: [], vecchio: false });
    expect((await a.inject({ method: 'GET', url: `${URL}/conteggio`, headers: OWNER })).json()).toMatchObject({ attivo: false, da_approvare: 0 });
    expect(finto.chiamate).toBe(0);
    await a.close();
  });
  it('acceso ma senza liste o senza ClickUp: configurato=false, nessuna lettura', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto, liste: [] });
    expect((await a.inject({ method: 'GET', url: URL, headers: OWNER })).json()).toMatchObject({ attivo: true, configurato: false, totale: 0 });
    expect(finto.chiamate).toBe(0);
    await a.close();
    const { app: b } = await app({});
    expect((await b.inject({ method: 'GET', url: URL, headers: OWNER })).json()).toMatchObject({ attivo: true, configurato: false });
    await b.close();
  });
});

describe('quota, cache e guasti di ClickUp', () => {
  it('corsia interattiva, filtro sul campo e niente subtask; la seconda richiesta entro 3 minuti viene dalla cache', async () => {
    const finto = scenario();
    for (let i = 0; i < 25; i++) finto.aggiungiCrm(LISTA, { id: `x${i}`, nome: 'altro', campi: { 'f-pf': 'false' } });
    let elenchi = 0;
    const originale = finto.elencaTaskCrm.bind(finto);
    finto.elencaTaskCrm = async (...a: Parameters<typeof originale>) => {
      elenchi++;
      return originale(...a);
    };
    const { app: a } = await app({ clickup: finto });
    await a.inject({ method: 'GET', url: URL, headers: OWNER });
    // La prova dei livelli delle sottotask parte di lato, in corsia di sfondo: qui fa una sola lettura (la lista, senza nipoti).
    await new Promise((r) => setTimeout(r, 30));
    expect(finto.campioneListaChiamate).toBe(1);
    expect(finto.ultimiFiltri).toMatchObject({ campi: [{ campoId: 'f-pf', valore: true }], soloPadri: true, archiviate: false });
    expect(finto.perCategoria.background).toBe(1); // solo la prova dei livelli
    expect(elenchi).toBe(1);
    expect(finto.chiamate - finto.campioneListaChiamate).toBeLessThanOrEqual(4); // campi, elenco filtrato, nome dello spazio (x2: campi Business e nome)
    // Elenco, badge e ricarica della pagina entro 3 minuti: l'elenco (la richiesta costosa) non si rilegge. Campi e nome dello spazio hanno la loro
    // cache di 3 minuti nel client vero (non nel finto).
    await a.inject({ method: 'GET', url: URL, headers: OWNER });
    await a.inject({ method: 'GET', url: `${URL}/conteggio`, headers: OWNER });
    expect(elenchi).toBe(1);
    await a.close();
  });
  it('ClickUp non risponde: 502 clickup_non_disponibile, nel log solo il codice', async () => {
    const finto = scenario();
    finto.elencaTaskCrm = () => Promise.reject(new ErroreClickUp(503, 'giù'));
    const { logger, righe } = logCatturato();
    const { app: a } = await app({ clickup: finto, logger });
    const r = await a.inject({ method: 'GET', url: URL, headers: OWNER });
    expect(r.statusCode).toBe(502);
    expect(r.json()).toEqual({ errore: 'clickup_non_disponibile' });
    expect((await a.inject({ method: 'GET', url: `${URL}/conteggio`, headers: OWNER })).statusCode).toBe(502);
    expect(righe.join('')).toContain('clickup_non_disponibile');
    await a.close();
  });
  it('coda ClickUp piena: lo strato del portale la traduce come ClickUp non disponibile (502), mai un 500', async () => {
    const finto = scenario();
    finto.elencaTaskCrm = async () => {
      throw new ErroreCodaClickUpPiena();
    };
    const { app: a } = await app({ clickup: finto });
    expect((await a.inject({ method: 'GET', url: URL, headers: OWNER })).statusCode).toBe(502);
    await a.close();
  });
  it('una lista rifiutata da ClickUp (4xx) è un esito della lista, non un errore della pagina', async () => {
    const finto = scenario();
    finto.campiLista = async () => {
      throw new ErroreClickUp(404, 'lista non trovata');
    };
    const { app: a } = await app({ clickup: finto });
    const r = await a.inject({ method: 'GET', url: URL, headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.json().liste[0]).toMatchObject({ stato: 'rifiutata', status: 404 });
    await a.close();
  });
  it('nessun dato nel DB, nei log o su Telegram: né nomi dei clienti, né importi', async () => {
    const finto = scenario();
    const { logger, righe } = logCatturato();
    const { app: a, notif } = await app({ clickup: finto, logger });
    await a.inject({ method: 'GET', url: URL, headers: OWNER });
    await a.inject({ method: 'GET', url: `${URL}/conteggio`, headers: OWNER });
    const tabelle = JSON.stringify([(await admin.query(`SELECT * FROM documenti`)).rows, (await admin.query(`SELECT * FROM audit_log`)).rows, (await admin.query(`SELECT * FROM avvisi`)).rows, (await admin.query(`SELECT * FROM storico`)).rows]);
    for (const s of SENSIBILI) {
      expect(tabelle, s).not.toContain(s);
      expect(righe.join(''), s).not.toContain(s);
    }
    expect(notif.lista).toEqual([]); // leggere l'elenco non genera avvisi
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti`)).rows[0].n).toBe(0);
    await a.close();
  });
});

describe('"Aggiorna": ?fresco=1 rilegge ClickUp subito', () => {
  const nuovo = (id: string, campi: Record<string, string>, extra: object = {}) => ({
    id,
    nome: id,
    campi: { 'f-pub': id, 'f-firm': '100', 'f-vpf': '100', 'f-mail': 'x@y.example', ...campi },
    relazioni: { 'f-cli': [{ id: `c-${id}`, nome: 'Verdi' }] },
    ...extra,
  });
  it('casella appena spuntata e progetto appena in "da creare pf": visibili al primo Aggiorna; senza, resta la cache; subito dopo un altro clic non rilegge', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto });
    const leggi = async (u: string) => (await a.inject({ method: 'GET', url: u, headers: OWNER })).json();
    const BOZZE = '/dashboard/api/proforme/bozze';
    expect((await leggi(URL)).totale).toBe(2);
    expect((await leggi(BOZZE)).totale).toBe(0);
    finto.aggiungiCrm(LISTA, nuovo('p7', { 'f-pf': 'true' }));
    finto.aggiungiCrm(LISTA, nuovo('p8', {}, { stato: { nome: 'da creare pf', tipo: 'done' } }));
    expect((await leggi(URL)).totale).toBe(2);
    expect((await leggi(`${URL}/conteggio?fresco=1`)).da_approvare).toBe(2); // il contatore del menu non forza
    expect((await leggi(`${URL}?fresco=1`)).totale).toBe(3);
    expect((await leggi(`${BOZZE}?fresco=1`)).bozze.map((b: { task_id: string }) => b.task_id)).toEqual(['p8']);
    let letture = 0;
    const vera = finto.elencaTaskCrm.bind(finto);
    finto.elencaTaskCrm = (...x) => (letture++, vera(...x));
    await Promise.all([leggi(`${URL}?fresco=1`), leggi(`${URL}?fresco=1`)]);
    expect(letture).toBe(0);
    await a.close();
  });
  it('ClickUp non risponde: Aggiorna mostra il dato di prima, segnato come vecchio', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto });
    await a.inject({ method: 'GET', url: URL, headers: OWNER });
    finto.elencaTaskCrm = () => Promise.reject(new ErroreClickUp(503, 'giù'));
    const r = (await a.inject({ method: 'GET', url: `${URL}?fresco=1`, headers: OWNER })).json();
    expect(r).toMatchObject({ totale: 2, vecchio: true });
    await a.close();
  });
});

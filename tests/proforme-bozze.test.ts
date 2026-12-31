// Flusso proforme, "Bozze da creare" (#103, #44, #123, #131): elenco dei progetti con lo stato ClickUp "da creare pf" (di tipo done in ClickUp) e pulsante "Crea proforma"
// che mette a vero la casella proforma e porta subito il progetto tra le da approvare, senza riservare numeri. Postgres reale; ClickUp finto. Dati FINTI.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ErroreClickUp, ErroreCodaClickUpPiena, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { STATO_BOZZA, eBozza } from '../src/proforme-bozze.js';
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
const RETI = '901510121735';
const LISTA = '901517931489';
const LISTE = [{ attivita: VISUAL, lista: LISTA }];
const LISTA_RETI = '901599999999';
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
const adesso = () => Math.floor(Date.now() / 1000);
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string, authTime?: number | null) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: adesso() + 3600, ...(authTime === null ? {} : { auth_time: authTime ?? adesso() - 30 }) }, SEGRETO)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
});
const OWNER = cookie(['owner'], null, 'owner');
const OWNER_VECCHIO = cookie(['owner'], null, 'owner', adesso() - 3600);
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');
const P = '/dashboard/api/proforme';

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI = (): CampoLista[] => [
  campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
  campo('f-firm', 'Firmato per', 'currency'), campo('f-sc', 'Sconto appl.', 'currency'), campo('f-ex', 'Extra', 'currency'), campo('f-sp', 'spese', 'currency'),
  campo('f-inv', 'inviapf', 'date'), campo('f-mail', 'email lavoro', 'email'), campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('f-vpf', 'valorepf', 'formula'),
];
// Dati del cliente e del lavoro: non devono finire in DB, log, avvisi.
const SENSIBILI = ['Mario Rossi', 'Bianchi SRL', 'Render Villa Bianchi', 'Lavoro Verdi', 'Studio Verdi', 'mario@rossi.example', 'cli-rossi', 'cli-bianchi'];
/** Lo stato "da creare pf" è di tipo done (chiuso) in ClickUp. */
const DA_CREARE = { nome: 'da creare pf', tipo: 'done' };

function scenario() {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(LISTA, CAMPI());
  finto.campiPerLista.set(LISTA_RETI, CAMPI());
  finto.aggiungiCrm(LISTA, {
    id: 'b1',
    nome: 'Render Villa Bianchi',
    stato: DA_CREARE,
    campi: { 'f-pub': 'a', 'f-firm': '1000', 'f-vpf': '970', 'f-sc': '100', 'f-ex': '50', 'f-sp': '20', 'f-mail': 'mario@rossi.example' },
    relazioni: { 'f-cli': [{ id: 'cli-rossi', nome: 'Mario Rossi' }] },
  });
  finto.aggiungiCrm(LISTA, { id: 'b2', nome: 'Lavoro Verdi', stato: { nome: 'Da Creare PF', tipo: 'done' }, campi: { 'f-pub': 'b', 'f-firm': '500', 'f-vpf': '480' }, relazioni: { 'f-cli': [{ id: 'cli-bianchi', nome: 'Bianchi SRL' }] } });
  // Altri stati: non sono bozze, nemmeno se chiusi.
  finto.aggiungiCrm(LISTA, { id: 'x1', nome: 'In corso', stato: { nome: 'in lavorazione', tipo: 'custom' }, campi: { 'f-pub': 'c', 'f-firm': '300' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Studio Verdi' }] } });
  finto.aggiungiCrm(LISTA, { id: 'x2', nome: 'Chiuso', stato: { nome: 'pf inviata', tipo: 'done' }, campi: { 'f-pub': 'd', 'f-firm': '300' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Studio Verdi' }] } });
  // Una sottotask nello stato giusto non è un progetto.
  finto.aggiungiCrm(LISTA, { id: 'sub', nome: 'Fase', parent: 'b1', stato: DA_CREARE, campi: {} });
  return finto;
}

async function monta(o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; liste?: { attivita: string; lista: string }[]; logger?: unknown } = {}) {
  const finto = o.clickup ?? scenario();
  const r = await costruisci({ pool, cfg: cfgConListe({ ...ENV, ...o.env }, o.liste ?? LISTE), clickup: finto, logger: o.logger });
  return { ...r, finto };
}
type Montato = Awaited<ReturnType<typeof monta>>;
const bozze = (m: Montato, headers: Record<string, string> = OWNER) => m.app.inject({ method: 'GET', url: `${P}/bozze`, headers });
const crea = (m: Montato, id = 'b1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/crea`, headers, payload: {} });
const daApprovare = (m: Montato) => m.app.inject({ method: 'GET', url: `${P}/da-approvare`, headers: OWNER });
const scritture = (finto: ClickUpFinto, id: string) => finto.campiImpostati.filter((x) => x.taskId === id);
const righeDb = async (t: string) => (await admin.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n as number;

describe('stato "da creare pf"', () => {
  it('il confronto è senza maiuscole, accenti e punteggiatura; il tipo dello stato non conta', () => {
    expect(eBozza({ stato: { nome: 'da creare pf', tipo: 'done' } })).toBe(true);
    expect(eBozza({ stato: { nome: 'Da Creare PF', tipo: 'open' } })).toBe(true);
    expect(eBozza({ stato: { nome: ' DA  CREARE-PF ', tipo: 'closed' } })).toBe(true);
    expect(eBozza({ stato: { nome: 'pf inviata', tipo: 'done' } })).toBe(false);
    expect(eBozza({ stato: { nome: 'da creare', tipo: 'done' } })).toBe(false);
    expect(STATO_BOZZA).toBe('da creare pf');
  });
});

describe('permessi', () => {
  it('senza sessione 401; amministrazione e assistenza 403 (solo owner); senza CSRF 403; ClickUp mai toccato', async () => {
    const m = await monta();
    expect((await m.app.inject({ method: 'GET', url: `${P}/bozze` })).statusCode).toBe(401);
    expect((await bozze(m, AMM)).statusCode).toBe(403);
    expect((await bozze(m, ASS)).statusCode).toBe(403);
    expect((await m.app.inject({ method: 'POST', url: `${P}/b1/crea`, headers: { 'x-richiesta': 'portale' }, payload: {} })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url: `${P}/b1/crea`, headers: { cookie: OWNER.cookie }, payload: {} })).statusCode).toBe(403);
    expect((await crea(m, 'b1', AMM)).statusCode).toBe(403);
    expect((await crea(m, 'b1', ASS)).statusCode).toBe(403);
    expect(m.finto.chiamate).toBe(0);
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('OTP più vecchio di 5 minuti: 401 otp_richiesto, nessuna scrittura (#112)', async () => {
    const m = await monta();
    const r = await crea(m, 'b1', OWNER_VECCHIO);
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ rifai_login: true, otp_richiesto: true, codice: 'otp_richiesto' });
    expect(m.finto.chiamate).toBe(0);
    await m.app.close();
  });
});

describe('elenco', () => {
  it('solo i progetti nello stato "da creare pf" (anche se di tipo done, anche con altre maiuscole); mai sottotask né altri stati; dati per il controllo', async () => {
    const m = await monta();
    const r = await bozze(m);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const j = r.json();
    expect(j).toMatchObject({ attivo: true, configurato: true, totale: 2, vecchio: false });
    expect(j.bozze).toEqual([
      { task_id: 'b2', progetto: 'Lavoro Verdi', cliente: 'Bianchi SRL', firmato_per: 500, valorepf: 480, totale: 480, attivita: VISUAL, attivita_nome: 'visual', problemi: ['email_mancante'] },
      { task_id: 'b1', progetto: 'Render Villa Bianchi', cliente: 'Mario Rossi', firmato_per: 1000, valorepf: 970, totale: 970, attivita: VISUAL, attivita_nome: 'visual', problemi: [] },
    ]);
    expect(j.liste).toEqual([expect.objectContaining({ attivita: VISUAL, lista: LISTA, stato: 'ok', business: 'ok', trovate: 2 })]);
    expect(JSON.stringify(j)).not.toContain('cli-rossi'); // nessun id di cliente verso il browser
    await m.app.close();
  });

  it('legge anche le task chiuse e non filtra sul campo della casella (la lettura passa dall’elenco della lista, non da quello delle da approvare)', async () => {
    const m = await monta();
    await bozze(m);
    expect(m.finto.ultimiFiltri?.campi ?? []).toEqual([]);
    expect(m.finto.ultimiFiltri?.soloPadri).toBe(true);
    expect(m.finto.ultimiFiltri?.archiviate).toBe(false);
    await m.app.close();
  });

  /** Una riga viva nel DB per il progetto, come dopo Approva. */
  const conProforma = (taskId: string, o: { stato?: string; versione?: number; numero?: number } = {}) =>
    admin.query(`INSERT INTO documenti (ref, tipo, anno, numero, stato, fonte, business, payload, totale) VALUES ($1, 'proforma', 2026, $2, $3, 'dashboard', $4, '{}', 100)`, [
      `dashboard|pf-${taskId}|proforma${o.versione ? `|v${o.versione}` : ''}`,
      o.numero ?? 7,
      o.stato ?? 'creato',
      VISUAL,
    ]);
  const progetto = (id: string, nome: string, campi: Record<string, string>, relazioni = true) => ({
    id,
    nome,
    stato: DA_CREARE,
    campi: { 'f-firm': '100', ...campi },
    relazioni: relazioni ? { 'f-cli': [{ id: 'cli-x', nome: 'Cliente X' }] } : ({} as Record<string, { id: string; nome: string }[]>),
  });
  const leggi = async (finto: ClickUpFinto) => {
    const m = await monta({ clickup: finto });
    const j = (await bozze(m)).json();
    await m.app.close();
    return j as { totale: number; bozze: { task_id: string }[]; note: { task_id: string; motivo: string; cosa: string }[] };
  };

  it('restano solo le bozze da creare: chi è già tra le da approvare o ha una proforma viva non compare', async () => {
    const finto = scenario();
    finto.aggiungiCrm(LISTA, progetto('r1', 'Già chiesta', { 'f-pf': 'true', 'f-pub': 'e' }));
    finto.aggiungiCrm(LISTA, progetto('r2', 'Già creata', { 'f-pfc': 'true', 'f-pub': 'f' }));
    finto.aggiungiCrm(LISTA, progetto('r5', 'Rifatta', { 'f-pfc': 'true', 'f-pub': 'i' }));
    await conProforma('r2', { numero: 3 });
    await conProforma('r5', { numero: 4, stato: 'annullato' });
    await conProforma('r5', { numero: 5, versione: 2 });
    const j = await leggi(finto);
    expect(j.bozze.map((b) => b.task_id).sort()).toEqual(['b1', 'b2']);
    expect(j.totale).toBe(2);
    expect(j.note).toEqual([]);
  });

  it('niente sparisce in silenzio: spunte senza proforma, dati mancanti o proforma già presente vanno in nota con motivo e cosa fare', async () => {
    const finto = scenario();
    finto.aggiungiCrm(LISTA, progetto('r2', 'Creata altrove', { 'f-pfc': 'true', 'f-pub': 'f' }));
    finto.aggiungiCrm(LISTA, progetto('r6', 'Solo annullata', { 'f-pfc': 'true', 'f-pub': 'l' }));
    finto.aggiungiCrm(LISTA, progetto('r7', 'Chiesta a metà', { 'f-pf': 'true' }, false));
    finto.aggiungiCrm(LISTA, progetto('r3', 'Senza cliente', { 'f-pub': 'g' }, false));
    finto.aggiungiCrm(LISTA, progetto('r4', 'Senza pubtrack', {}));
    finto.aggiungiCrm(LISTA, progetto('r8', 'Con proforma', { 'f-pub': 'm' }));
    await conProforma('r6', { numero: 8, stato: 'annullato' });
    await conProforma('r8', { numero: 9 });
    const j = await leggi(finto);
    expect(j.bozze.map((b) => b.task_id).sort()).toEqual(['b1', 'b2']);
    expect(j.totale).toBe(2);
    const per = (id: string) => j.note.find((n) => n.task_id === id)!;
    expect(j.note).toHaveLength(6);
    for (const id of ['r2', 'r6']) expect(per(id).cosa).toContain('togli la spunta «pf-creata»');
    expect(per('r7').motivo).toBe('ha la casella «proforma» ma manca: cliente e pubTrackId');
    expect(per('r3').motivo).toBe('manca: cliente');
    expect(per('r4').motivo).toBe('manca: pubTrackId');
    expect(per('r8').motivo).toBe('ha già la proforma 9/2026');
  });

  it('ambito: ogni lista è dell’attività configurata (id dello spazio) con il suo Business; una lista senza campi attesi non si legge', async () => {
    const finto = scenario();
    finto.aggiungiCrm(LISTA_RETI, { id: 'rt1', nome: 'Lavoro Reti', stato: DA_CREARE, campi: { 'f-pub': 'h', 'f-firm': '200' }, relazioni: { 'f-cli': [{ id: 'c', nome: 'Cliente Reti' }] } });
    finto.campiPerLista.set(LISTA_RETI, CAMPI().filter((c) => c.id !== 'f-cli'));
    const m = await monta({ clickup: finto, liste: [...LISTE, { attivita: RETI, lista: LISTA_RETI }] });
    const j = (await bozze(m)).json();
    expect(j.bozze.map((b: { task_id: string }) => b.task_id).sort()).toEqual(['b1', 'b2']);
    expect(j.bozze.every((b: { attivita: string }) => b.attivita === VISUAL)).toBe(true);
    expect(j.liste.find((l: { lista: string }) => l.lista === LISTA_RETI)).toMatchObject({ attivita: RETI, stato: 'campi_non_affidabili', campi_mancanti: ['cliente'] });
    await m.app.close();
  });

  it('interruttore spento: l’elenco si legge lo stesso e dice attivo=false (il pulsante lo spegne la pagina); senza ClickUp o liste: non configurato', async () => {
    const spento = await monta({ env: { PROFORME_FLUSSO_ATTIVO: 'false' } });
    expect((await bozze(spento)).json()).toMatchObject({ attivo: false, configurato: true, totale: 2 });
    await spento.app.close();
    const senzaListe = await monta({ liste: [] });
    expect((await bozze(senzaListe)).json()).toMatchObject({ configurato: false, totale: 0, bozze: [] });
    await senzaListe.app.close();
  });

  it('ClickUp non risponde: 502; coda piena: 502 (mai un 500); una lista rifiutata (4xx) è un esito della lista', async () => {
    const giu = scenario();
    giu.giu = true;
    const a = await monta({ clickup: giu });
    expect((await bozze(a)).statusCode).toBe(502);
    await a.app.close();
    const piena = scenario();
    piena.elencaTaskCrm = async () => {
      throw new ErroreCodaClickUpPiena();
    };
    const b = await monta({ clickup: piena });
    expect((await bozze(b)).statusCode).toBe(502);
    await b.app.close();
    const rifiutata = scenario();
    rifiutata.campiLista = async () => {
      throw new ErroreClickUp(404, 'lista non trovata');
    };
    const c = await monta({ clickup: rifiutata });
    const r = await bozze(c);
    expect(r.statusCode).toBe(200);
    expect(r.json().liste[0]).toMatchObject({ stato: 'rifiutata', status: 404 });
    await c.app.close();
  });
});

describe('Crea proforma', () => {
  it('casella proforma a vero sul progetto (una sola scrittura) e subito tra le da approvare; nessun numero, nessun documento', async () => {
    const m = await monta();
    // Letture prima del clic: le da approvare (vuote) e le bozze restano in cache; il clic le invalida.
    expect((await daApprovare(m)).json().totale).toBe(0);
    expect((await bozze(m)).json().bozze.map((b: { task_id: string }) => b.task_id)).toContain('b1');
    const r = await crea(m, 'b1');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ esito: 'richiesta', in_elenco: true });
    expect(r.headers['cache-control']).toBe('no-store');
    expect(scritture(m.finto, 'b1')).toEqual([{ taskId: 'b1', campoId: 'f-pf', valore: true }]);
    expect(m.finto.campiImpostati).toHaveLength(1);
    const lista = (await daApprovare(m)).json();
    expect(lista.totale).toBe(1);
    expect(lista.proforme[0]).toMatchObject({ task_id: 'b1', progetto: 'Render Villa Bianchi', totale: 970, problemi: [] });
    expect(lista.proforme[0].numero).toBe('B1'); // numero provvisorio di elenco, non un numero di documento
    // Dopo il clic l’elenco si aggiorna: non è più una bozza, è tra le da approvare.
    expect((await bozze(m)).json()).toMatchObject({ totale: 1, note: [] });
    // Nessun numero riservato (#44, #103): la riserva è dell'Approva.
    expect(await righeDb('documenti')).toBe(0);
    expect(await righeDb('contatori')).toBe(0);
    await m.app.close();
  });

  it('registro operazioni: solo chi, azione, id della task e attività, mai nomi', async () => {
    const m = await monta();
    await crea(m, 'b1');
    const a = (await admin.query(`SELECT chi, azione, oggetto, business, dettagli FROM audit_log WHERE azione = 'proforma.creata_da_bozza'`)).rows;
    expect(a).toEqual([{ chi: 'owner', azione: 'proforma.creata_da_bozza', oggetto: 'b1', business: VISUAL, dettagli: {} }]);
    await m.app.close();
  });

  it('doppio clic (anche dieci insieme): una sola scrittura su ClickUp; gli altri trovano la casella già vera', async () => {
    const m = await monta();
    const esiti = await Promise.all(Array.from({ length: 10 }, () => crea(m, 'b1')));
    expect(esiti.every((r) => r.statusCode === 200)).toBe(true);
    expect(esiti.filter((r) => r.json().esito === 'gia_richiesta')).toHaveLength(9);
    expect(esiti.filter((r) => r.json().esito === 'richiesta')).toHaveLength(1);
    expect(scritture(m.finto, 'b1')).toHaveLength(1);
    expect(await righeDb('audit_log')).toBe(1);
    await m.app.close();
  });

  it('idempotente: casella già vera o pf-creata vera = nessuna scrittura', async () => {
    const finto = scenario();
    finto.aggiungiCrm(LISTA, { id: 'r1', nome: 'Già chiesta', stato: DA_CREARE, campi: { 'f-pf': 'true', 'f-pub': 'e', 'f-firm': '100' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Cliente X' }] } });
    finto.aggiungiCrm(LISTA, { id: 'r2', nome: 'Già creata', stato: { nome: 'pf inviata', tipo: 'done' }, campi: { 'f-pfc': 'true', 'f-pub': 'f', 'f-firm': '100' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Cliente X' }] } });
    const m = await monta({ clickup: finto });
    expect((await crea(m, 'r1')).json()).toEqual({ esito: 'gia_richiesta', in_elenco: true });
    expect((await crea(m, 'r2')).json()).toEqual({ esito: 'gia_creata', in_elenco: null });
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('interruttore spento: 409 flusso_non_attivo, ClickUp non toccato (n8n è ancora acceso)', async () => {
    const m = await monta({ env: { PROFORME_FLUSSO_ATTIVO: 'false' } });
    const r = await crea(m, 'b1');
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('flusso_non_attivo');
    expect(m.finto.chiamate).toBe(0);
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('il progetto non è più "da creare pf": 409 non_in_bozze; non è nella lista configurata o non c’è: 404; sottotask: 404', async () => {
    const m = await monta();
    const a = await crea(m, 'x1');
    expect(a.statusCode).toBe(409);
    expect(a.json().codice).toBe('non_in_bozze');
    expect((await crea(m, 'inesistente')).statusCode).toBe(404);
    expect((await crea(m, 'sub')).statusCode).toBe(404);
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('cliente o pubTrackId mancanti: 422 bozza_non_ammissibile (nel dubbio non si scrive, #4)', async () => {
    const finto = scenario();
    finto.aggiungiCrm(LISTA, { id: 'r3', nome: 'Senza cliente', stato: DA_CREARE, campi: { 'f-pub': 'g', 'f-firm': '100' }, relazioni: {} });
    finto.aggiungiCrm(LISTA, { id: 'r4', nome: 'Senza pubtrack', stato: DA_CREARE, campi: { 'f-firm': '100' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Cliente X' }] } });
    const m = await monta({ clickup: finto });
    const a = await crea(m, 'r3');
    expect(a.statusCode).toBe(422);
    expect(a.json()).toMatchObject({ codice: 'bozza_non_ammissibile', mancanti: ['cliente'] });
    const b = await crea(m, 'r4');
    expect(b.json()).toMatchObject({ codice: 'bozza_non_ammissibile', mancanti: ['pubTrackId'] });
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('lista con campi non affidabili: 409 campi_non_affidabili, nessuna scrittura', async () => {
    const finto = scenario();
    finto.campiPerLista.set(LISTA, CAMPI().filter((c) => c.id !== 'f-pfc'));
    const m = await monta({ clickup: finto });
    const r = await crea(m, 'b1');
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('campi_non_affidabili');
    expect(finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('ClickUp non risponde: 502, nessuna scrittura; ClickUp cade durante la scrittura: 502 e il clic successivo riparte', async () => {
    const giu = scenario();
    giu.giu = true;
    const a = await monta({ clickup: giu });
    expect((await crea(a)).statusCode).toBe(502);
    expect(giu.campiImpostati).toEqual([]);
    await a.app.close();

    const finto = scenario();
    let cade = true;
    finto.faiFallire = (op) => (op === 'campo' && cade ? new ErroreClickUp(0, 'ClickUp giù') : undefined);
    const m = await monta({ clickup: finto });
    expect((await crea(m)).statusCode).toBe(502);
    cade = false;
    const r = await crea(m);
    expect(r.statusCode).toBe(200);
    expect(r.json().esito).toBe('richiesta');
    await m.app.close();
  });

  it('coda ClickUp piena in scrittura: 502 (lo strato la traduce), mai un 500', async () => {
    const finto = scenario();
    finto.faiFallire = (op) => (op === 'campo' ? new ErroreCodaClickUpPiena() : undefined);
    const m = await monta({ clickup: finto });
    expect((await crea(m)).statusCode).toBe(502);
    await m.app.close();
  });

  it('la rilettura dopo la scrittura non riesce: la casella è scritta, in_elenco null (l’elenco lo dirà)', async () => {
    const finto = scenario();
    const originale = finto.leggiTask.bind(finto);
    let letture = 0;
    finto.leggiTask = async (id: string) => {
      if (++letture > 1) throw new ErroreClickUp(0, 'ClickUp giù');
      return originale(id);
    };
    const m = await monta({ clickup: finto });
    const r = await crea(m, 'b1');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ esito: 'richiesta', in_elenco: null });
    expect(scritture(finto, 'b1')).toHaveLength(1);
    await m.app.close();
  });
});

describe('privacy', () => {
  it('nessun dato di clienti o progetti nel DB, nei log o negli avvisi; nessun avviso generato', async () => {
    const { logger, righe } = logCatturato();
    const m = await monta({ logger });
    await bozze(m);
    await crea(m, 'b1');
    await crea(m, 'b1');
    const tabelle = JSON.stringify([(await admin.query(`SELECT * FROM documenti`)).rows, (await admin.query(`SELECT * FROM audit_log`)).rows, (await admin.query(`SELECT * FROM avvisi`)).rows, (await admin.query(`SELECT * FROM storico`)).rows]);
    for (const s of SENSIBILI) {
      expect(tabelle, s).not.toContain(s);
      expect(righe.join(''), s).not.toContain(s);
    }
    expect(righe.join('')).toContain('proforma_creata_da_bozza');
    expect(m.notif.lista).toEqual([]);
    await m.app.close();
  });
});

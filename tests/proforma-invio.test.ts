// Flusso proforme (#103, #106, #109, #110, #219): Approva con email in un passo, "Riprova email" e le approvate la cui email non è partita. Postgres reale; ClickUp,
// Gotenberg e Brevo finti. Dati FINTI. Un solo numero, una sola task e una sola email anche con dieci clic insieme; il segno dell'invio si salva prima di Brevo;
// con esito incerto non si rimanda senza conferma, neanche dopo un riavvio; niente dati dei clienti nel DB, nei log, negli avvisi, nel registro e nell'avanzamento.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { ErroreClickUp, ErroreListaInaffidabile, type CampoLista, type SottotaskLetta } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';
import { provaLockDocumento } from '../src/lock-documento.js';
import { scriviInvio } from '../src/proforma-email-stato.js';
import { refProforma, refVocePf, type VocePf } from '../src/proforma-approvazione.js';
import { transitoProcesso } from '../src/transito.js';
import { osservaScritture } from '../src/allineamento-clickup.js';
import { FONTI_INTERNE, giroWorker } from '../src/worker.js';
import { ClickUpFinto, STATI_DOCUMENTI, admin, cfgConListe, cfgTest, costruisci, logCatturato, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';

// I passi dichiarati, nell'ordine: il registro vero, con una nota di ciò che gli si chiede.
const passiDichiarati = vi.hoisted(() => [] as string[]);
vi.mock('../src/proforma-avanzamento.js', async (originale) => {
  const vero = await originale<typeof import('../src/proforma-avanzamento.js')>();
  return {
    ...vero,
    creaAvanzamento: (ora?: () => number) => {
      const r = vero.creaAvanzamento(ora);
      return { ...r, passo: (...a: Parameters<typeof r.passo>) => (a[1] === 'approva' && passiDichiarati.push(a[2]), r.passo(...a)) };
    },
  };
});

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
const DOC = 'lista-doc';
const CLIENTI = 'lista-clienti';
const BASE_ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: DOC,
  CLICKUP_LIST_ID_PROFORMA: DOC,
  CLICKUP_LIST_ID_CLIENTI: CLIENTI,
  PROFORME_FLUSSO_ATTIVO: 'true',
};
const BREVO = { BREVO_API_KEY: 'chiave-brevo-di-prova', EMAIL_MITTENTE: 'fatture@studio-prova.example', EMAIL_BCC_AMMINISTRAZIONE: 'amministrazione@studio-prova.example' };
const adesso = () => Math.floor(Date.now() / 1000);
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string, authTime?: number) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: adesso() + 3600, auth_time: authTime ?? adesso() - 30 }, SEGRETO)}`,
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
  campo('f-vpf', 'valorepf', 'formula'), campo('f-prev', 'Preventivo', 'currency'), campo('f-rel', 'rel-ft-pf', 'tasks'),
];
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('c-az', 'Azienda', 'short_text'), campo('cc-piva', 'P.iva', 'short_text'), campo('cc-cf', 'C.F.', 'short_text'), campo('c-ind', 'Indirizzo', 'short_text'),
  campo('c-sdi', 'sdi', 'short_text'), campo('c-pec', 'pec', 'short_text'), campo('cc-tel', 'telefono', 'phone'), campo('c-cel', 'cellulare', 'phone'),
  campo('cc-email', 'email lavoro', 'email'), campo('cc-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
];
const CAMPI_DOC = (): CampoLista[] => [
  campo('campo-chiave', 'Chiave documento', 'short_text'), campo('campo-anno', 'Anno', 'number'), campo('campo-nr-p', 'nr-proforma', 'number'),
  campo('campo-flag-p', 'pro-forma', 'checkbox'), campo('campo-tot-p', 't-proforma', 'currency'), campo('campo-data', 'd-documento', 'date'),
  campo('campo-ragione', 'ragione', 'short_text'), campo('campo-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('d-prog', 'progetto-rif', 'tasks'), campo('d-cli', 'cliente-rif', 'tasks'), campo('d-pub', 'pubtrackid-rif', 'short_text'),
];
const CHIUSA = { nome: 'done', tipo: 'done' };
const DA_FARE = { nome: 'to do', tipo: 'open', ordine: 0, colore: null };

// Dati del cliente e del lavoro: non devono finire in DB, log, avvisi, registro.
const NOTA = 'NOTA-RISERVATA-AL-CLIENTE';
const SENSIBILI = ['Render Villa Bianchi', 'Mario Rossi Srl', 'Mario Rossi', 'Via Rossi 7', '09876543217', 'mario@rossi.example', 'CELL-DA-NON-MOSTRARE', 'Fase uno', 'Dettaglio A', 'cli-rossi', 'DESCRIZIONE-RISERVATA', NOTA];
const DATI_STUDIO = {
  ragione_sociale: 'Studio Prova',
  partita_iva: '12345678903',
  codice_fiscale: 'RSSMRA80A01H501U',
  indirizzo: 'Via Studio 1, Roma',
  citta: 'Roma',
  telefono: '+39 06 0000 0000',
  email: 'info@studio-prova.example',
  pec: 'studio@pec.studio-prova.example',
  iban: 'IT60X0542811101000000123456',
  testo_fiscale: 'Testo fiscale di prova.',
};
async function salvaStudio() {
  await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.dati', $1::jsonb) ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore`, [JSON.stringify(DATI_STUDIO)]);
}

function scenario() {
  const finto = new ClickUpFinto();
  finto.statiPerLista.set(DOC, STATI_DOCUMENTI);
  finto.campiPerLista.set(LISTA, CAMPI());
  finto.statiPerLista.set(LISTA, [DA_FARE, { ...CHIUSA, ordine: 1, colore: null }]);
  finto.campiPerLista.set(CLIENTI, CAMPI_CLIENTI());
  finto.campiPerLista.set(DOC, CAMPI_DOC());
  const t = (n: string) => String(new Date(n).getTime());
  finto.aggiungiCrm(LISTA, { id: 'p2', nome: 'Altro lavoro', campi: { 'f-pf': 'true', 'f-pub': 'b', 'f-firm': '500', 'f-vpf': '500', 'f-inv': t('2026-12-11T09:00:00Z') }, relazioni: { 'f-cli': [{ id: 'cli-bianchi', nome: 'Bianchi SRL' }] } });
  finto.aggiungiCrm(LISTA, {
    id: 'p1',
    nome: 'Render Villa Bianchi',
    descrizione: 'DESCRIZIONE-RISERVATA del progetto',
    campi: { 'f-pf': 'true', 'f-pub': 'a', 'f-firm': '1000', 'f-vpf': '970', 'f-sc': '100', 'f-ex': '50', 'f-sp': '20', 'f-prev': '900', 'f-inv': t('2026-12-10T09:00:00Z') },
    relazioni: { 'f-cli': [{ id: 'cli-rossi', nome: 'Mario Rossi Srl' }] },
  });
  finto.aggiungiCrm(LISTA, { id: 's1', nome: 'Fase uno', descrizione: 'Prima fase', parent: 'p1', stato: CHIUSA, campi: { 'f-firm': '300' } });
  finto.aggiungiCrm(LISTA, { id: 's2', nome: 'Fase aperta', parent: 'p1', campi: { 'f-firm': '999' } });
  finto.aggiungiCrm(LISTA, { id: 's3', nome: 'Fase tre', parent: 'p1', stato: CHIUSA, campi: { 'f-firm': '200,50' } });
  finto.aggiungiCrm(LISTA, { id: 'c1', nome: 'Dettaglio A', descrizione: 'riga', parent: 's1', campi: { 'f-firm': '120' } });
  finto.aggiungiCrm(CLIENTI, {
    id: 'cli-rossi',
    nome: 'Mario Rossi',
    campi: { 'c-az': 'Mario Rossi Srl', 'cc-piva': '09876543217', 'c-ind': 'Via Rossi 7, Milano', 'c-sdi': 'ABCDEFG', 'c-pec': 'rossi@pec.example', 'cc-tel': '+39 02 111111', 'c-cel': 'CELL-DA-NON-MOSTRARE', 'cc-email': 'mario@rossi.example' },
  });
  finto.aggiungiCrm(CLIENTI, { id: 'cli-bianchi', nome: 'Bianchi', campi: { 'c-az': 'Bianchi SRL', 'cc-piva': '01234567897', 'c-ind': 'Via Bianchi 1', 'cc-email': 'bianchi@example.test' } });
  return finto;
}

/** Finto Gotenberg: registra gli HTML ricevuti, risponde con un PDF finto oppure con un guasto. */
function gotenbergFinto() {
  const st = { ok: true, pronto: true, html: [] as string[] };
  const fetchFn = (async (url: string, init: { body: FormData }) => {
    if (url.endsWith('/health')) return Response.json({ details: { chromium: { status: st.pronto ? 'up' : 'down' } } }, { status: st.pronto ? 200 : 503 });
    const file = init.body.get('files') as File;
    st.html.push(await file.text());
    if (!st.ok) return new Response('guasto', { status: 503 });
    return new Response(Buffer.from('%PDF-1.4 finto'), { status: 200 });
  }) as unknown as typeof fetch;
  return { st, fetchFn };
}

/** `brevo`: completo (chiave, mittente e copia nascosta), senza_mittente (solo la chiave) o nessuno (nessuna chiave: il servizio non invia email). */
async function monta(o: { allineamento?: Parameters<typeof costruisci>[0]['allineamento']; clickup?: ClickUpFinto; brevo?: 'completo' | 'senza_mittente' | 'nessuno'; extra?: Record<string, string | undefined>; logger?: unknown } = {}) {
  await salvaStudio();
  const finto = o.clickup ?? scenario();
  const g = gotenbergFinto();
  const brevo = creaClienteEmailFinto();
  const modo = o.brevo ?? 'completo';
  const variabili = { ...BASE_ENV, ...(modo === 'completo' ? BREVO : modo === 'senza_mittente' ? { BREVO_API_KEY: BREVO.BREVO_API_KEY } : {}), ...o.extra };
  const cfg = cfgConListe(variabili, LISTE);
  // Con "nessuno" il trasporto finto non si inietta: si prova il percorso vero (senza chiave: 409), che non apre nessuna connessione.
  const r = await costruisci({ pool, cfg, clickup: finto, allineamento: o.allineamento, logger: o.logger, dashboard: { gotenbergFetch: g.fetchFn, ...(modo === 'nessuno' ? {} : { email: brevo }) } });
  return { ...r, finto, g, brevo, cfg };
}
type Montato = Awaited<ReturnType<typeof monta>>;
const approva = (m: Montato, payload: object = {}, id = 'p1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/approva`, headers, payload });
const riprova = (m: Montato, payload: object, id = 'p1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/riprova-email`, headers, payload });
const daRiprovare = async (m: Montato) => (await m.app.inject({ method: 'GET', url: `${P}/email-da-riprovare`, headers: OWNER })).json();
const avanzamento = async (m: Montato, id = 'p1') => (await m.app.inject({ method: 'GET', url: `${P}/${id}/avanzamento`, headers: OWNER })).json().avanzamento;
const REF = refProforma('p1');
const righeInvio = async () => (await admin.query(`SELECT id::text AS id, da_stato, a_stato, dettaglio FROM storico WHERE dettaglio ? 'invio' ORDER BY storico.id`)).rows as { id: string; da_stato: string | null; a_stato: string; dettaglio: Record<string, unknown> }[];
const invii = async () => (await righeInvio()).map((r) => r.dettaglio.invio);
const idDoc = async () => (await admin.query(`SELECT id::text AS id FROM documenti WHERE ref = $1`, [REF])).rows[0].id as string;
const contatore = async () => (await admin.query(`SELECT ultimo FROM contatori`)).rows[0]?.ultimo;
const taskDoc = (m: Montato) => [...m.finto.task.keys()][0]!;
const statoTask = (m: Montato) => m.finto.modifiche.get(taskDoc(m))?.stato?.nome ?? m.finto.task.get(taskDoc(m))!.t!.stato;

async function tuttoIlDb(): Promise<string> {
  let s = '';
  for (const t of ['documenti', 'storico', 'eventi_ricevuti', 'audit_log', 'avvisi', 'impostazioni', 'contatori']) s += JSON.stringify((await admin.query(`SELECT * FROM ${t}`)).rows);
  return s;
}
const documenti = async () => (await admin.query(`SELECT numero, anno, stato, clickup_task_id FROM documenti ORDER BY id`)).rows;

/** Come un pod riavviato: la RAM è vuota, il DB e ClickUp restano. */
async function riavvia(m: Montato) {
  await m.app.close();
  transitoProcesso.togli(REF);
  transitoProcesso.togli(refVocePf(REF));
  return monta({ clickup: m.finto });
}

describe('permessi e guardie', () => {
  it('senza sessione 401; amministrazione e assistenza 403; senza CSRF 403; OTP vecchio 401; nessuna email né numero', async () => {
    const m = await monta();
    const url = `${P}/p1/riprova-email`;
    expect((await m.app.inject({ method: 'GET', url: `${P}/email-da-riprovare` })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url, headers: { 'x-richiesta': 'portale' }, payload: { ultimo: null } })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url, headers: { cookie: OWNER.cookie }, payload: { ultimo: null } })).statusCode).toBe(403);
    for (const h of [AMM, ASS]) {
      for (const g of ['email-da-riprovare', 'p1/avanzamento']) expect((await m.app.inject({ method: 'GET', url: `${P}/${g}`, headers: h })).statusCode).toBe(403);
      expect((await riprova(m, { ultimo: null }, 'p1', h)).statusCode).toBe(403);
    }
    for (const r of [await riprova(m, { ultimo: null }, 'p1', OWNER_VECCHIO), await approva(m, {}, 'p1', OWNER_VECCHIO)]) {
      expect(r.statusCode).toBe(401);
      expect(r.json().rifai_login).toBe(true);
    }
    expect((await riprova(m, {})).statusCode).toBe(400); // "ultimo" obbligatorio
    expect(m.brevo.inviate).toEqual([]);
    expect(await contatore()).toBeUndefined();
    await m.app.close();
  });

  it('le rotte di prima ("Invia email", note, approvate da inviare) non ci sono più', async () => {
    const m = await monta();
    expect((await m.app.inject({ method: 'POST', url: `${P}/p1/invia`, headers: OWNER, payload: {} })).statusCode).toBe(404);
    expect((await m.app.inject({ method: 'POST', url: `${P}/p1/note`, headers: OWNER, payload: { testo: 'x' } })).statusCode).toBe(404);
    expect((await m.app.inject({ method: 'GET', url: `${P}/da-inviare`, headers: OWNER })).statusCode).toBe(404);
    await m.app.close();
  });

  it('interruttore spento: elenco vuoto, approva e riprova 409 flusso_non_attivo senza leggere ClickUp', async () => {
    const m = await monta({ extra: { PROFORME_FLUSSO_ATTIVO: 'false' } });
    expect(await daRiprovare(m)).toMatchObject({ attivo: false, configurato: false, totale: 0, documenti: [] });
    for (const r of [await approva(m), await riprova(m, { ultimo: null })]) {
      expect(r.statusCode).toBe(409);
      expect(r.json().codice).toBe('flusso_non_attivo');
    }
    expect(m.finto.chiamate).toBe(0);
    await m.app.close();
  });
});

describe('Approva e invia', () => {
  it('un clic: numero, PDF, task "pf inviata", una sola email con le note nel corpo e non nel PDF; storico previsto, iniziato, inviata', async () => {
    const m = await monta();
    const r = await approva(m, { note: NOTA });
    expect(r.statusCode, r.body).toBe(200);
    const a = r.json();
    expect(a).toMatchObject({ stato: 'creato', email: { esito: 'inviata' } });
    expect(a.numero).toBe(`1/${a.anno}`);
    expect(m.brevo.inviate).toHaveLength(1);
    const e = m.brevo.inviate[0]!;
    expect(e.oggetto).toBe(`Hai una nuova fattura proforma ${a.numero}`);
    expect(e.a).toEqual([{ email: 'mario@rossi.example' }]);
    expect(e.bcc).toEqual([{ email: 'amministrazione@studio-prova.example' }]);
    expect(e.mittente).toEqual({ email: 'fatture@studio-prova.example', nome: 'Studio Prova' });
    expect(e.allegati![0]!.nome).toBe(`Mario_Rossi_Srl-PF1-${a.anno}.pdf`);
    expect(e.html).toContain(NOTA);
    expect(e.testo).toContain(NOTA);
    expect(m.g.st.html).toHaveLength(1);
    expect(m.g.st.html[0]).not.toContain(NOTA);
    expect(statoTask(m)).toBe('pf inviata');
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))).toBeUndefined();
    expect((await documenti())[0]).toMatchObject({ stato: 'creato', clickup_task_id: a.task_id });
    const righe = await righeInvio();
    expect(righe.map((x) => x.dettaglio.invio)).toEqual(['previsto', 'iniziato', 'inviata']);
    for (const x of righe.slice(1)) {
      expect(x.da_stato).toBe(x.a_stato);
      expect(Object.keys(x.dettaglio).sort()).toEqual(['da', 'invio']);
    }
    const audit = (await admin.query(`SELECT chi, oggetto, business, dettagli FROM audit_log WHERE azione = 'proforma.inviata'`)).rows;
    expect(audit).toEqual([{ chi: 'owner', oggetto: REF, business: VISUAL, dettagli: { numero: 1, anno: a.anno, tipo: 'proforma' } }]);
    expect(await daRiprovare(m)).toMatchObject({ totale: 0, documenti: [] });
    await m.app.close();
  });

  it('le righe dell’email non compaiono nello storico degli stati del documento', async () => {
    const m = await monta();
    await approva(m);
    const d = (await m.app.inject({ method: 'GET', url: `/dashboard/api/documenti/${encodeURIComponent(REF)}`, headers: OWNER })).json();
    const passaggi = d.storico as { a_stato: string }[];
    expect(passaggi.map((x) => x.a_stato)).toEqual(['riservato', 'creato']);
    await m.app.close();
  });

  it('dieci clic insieme: un numero, una task, una email', async () => {
    const m = await monta();
    const risposte = await Promise.all(Array.from({ length: 10 }, () => approva(m)));
    expect(risposte.filter((r) => r.statusCode === 200).length).toBeGreaterThan(0);
    expect(await contatore()).toBe(1);
    expect(m.finto.task.size).toBe(1);
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });

  it('secondo clic dopo il successo: gia_inviata, nessuna email nuova', async () => {
    const m = await monta();
    await approva(m);
    expect((await approva(m)).json().email.esito).toBe('gia_inviata');
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });

  it('nessun numero se non si potrebbe inviare: Brevo o mittente mancanti, email del cliente, stato "pf inviata"', async () => {
    for (const brevo of ['nessuno', 'senza_mittente'] as const) {
      const m = await monta({ brevo });
      const r = await approva(m);
      expect(r.statusCode).toBe(409);
      expect(r.json().codice).toBe(brevo === 'nessuno' ? 'email_non_configurata' : 'mittente_mancante');
      expect(await contatore()).toBeUndefined();
      await m.app.close();
    }
    const m = await monta();
    await m.finto.impostaCampo('cli-rossi', 'cc-email', 'non-una-email');
    expect((await approva(m)).json().codice).toBe('email_cliente_mancante');
    await m.finto.impostaCampo('cli-rossi', 'cc-email', 'mario@rossi.example');
    m.finto.statiPerLista.set(DOC, []);
    m.cache!.svuota();
    const r = await approva(m);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('stato_pf_inviata_mancante');
    expect(await contatore()).toBeUndefined();
    expect(m.finto.task.size).toBe(0);
    await m.app.close();
  });

  it('progetto cambiato dopo l’anteprima: 409 senza numero; con l’anteprima riaperta si approva', async () => {
    const m = await monta();
    const vista = async () => {
      expect((await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima`, headers: OWNER })).statusCode).toBe(200);
      return (await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima/avviso`, headers: OWNER })).json().impronta as string;
    };
    const impronta = await vista();
    expect(impronta).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    await m.finto.impostaCampo('p1', 'f-vpf', '999');
    const r = await approva(m, { impronta });
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('cambiata_dopo_anteprima');
    expect(await contatore()).toBeUndefined();
    m.cache!.svuota();
    expect((await approva(m, { impronta: await vista() })).statusCode).toBe(200);
    await m.app.close();
  });

  it('relazioni non confermate dalla creazione: si scrivono a parte', async () => {
    const m = await monta();
    m.finto.ignoraRelazioniAllaCreazione = true;
    const r = await approva(m);
    expect(r.statusCode).toBe(200);
    expect(m.finto.collegamenti.map((c) => c.campoId)).toEqual(['d-prog', 'd-cli', 'f-rel']);
    await m.app.close();
  });

  it('ClickUp rifiuta la creazione con le relazioni (400): un solo nuovo tentativo senza, una sola task', async () => {
    const m = await monta();
    let tentativi = 0;
    m.finto.faiFallire = (op) => (op === 'crea' && ++tentativi === 1 ? new ErroreClickUp(400, 'campo non valido') : undefined);
    const r = await approva(m);
    expect(r.statusCode, r.body).toBe(200);
    expect(tentativi).toBe(2);
    expect(m.finto.task.size).toBe(1);
    expect(m.finto.collegamenti.map((c) => c.campoId)).toEqual(['d-prog', 'd-cli', 'f-rel']);
    await m.app.close();
  });
});

describe('email non partita o incerta', () => {
  it('rifiuto certo dopo la riserva: 200, numero tenuto, in "Email da riprovare"; "Riprova" la invia una volta sola', async () => {
    const m = await monta();
    m.brevo.fallisci('chiave_errata');
    const r = await approva(m, { note: NOTA });
    expect(r.statusCode).toBe(200);
    const a = r.json();
    expect(a.email).toMatchObject({ esito: 'fallita', codice: 'chiave_errata' });
    expect(await contatore()).toBe(1);
    expect(await invii()).toEqual(['previsto', 'iniziato', 'fallita']);
    const e = await daRiprovare(m);
    expect(e.documenti).toHaveLength(1);
    expect(e.documenti[0]).toMatchObject({ task_id: 'p1', numero: a.numero, totale: 970, attivita: VISUAL, esito: 'fallita', codice: 'chiave_errata', ultimo: a.email.ultimo, note_salvate: true });
    expect(m.notif.lista.find((x) => x.codice === 'proforma_email_non_inviata')!.dettagli).toMatchObject({ codice: 'chiave_errata', task: 'p1' });
    const x = await riprova(m, { ultimo: a.email.ultimo });
    expect(x.json()).toMatchObject({ numero: a.numero, email: { esito: 'inviata' } });
    expect(m.brevo.inviate).toHaveLength(1);
    expect(m.brevo.inviate[0]!.html).toContain(NOTA);
    expect((await daRiprovare(m)).documenti).toEqual([]);
    await m.app.close();
  });

  it('esito incerto (timeout, rete, servizio giù): non si rimanda senza conferma, neanche dopo un riavvio', async () => {
    for (const codice of ['tempo_scaduto', 'non_raggiungibile', 'servizio_non_disponibile'] as const) {
      await svuota();
      let m = await monta();
      m.brevo.fallisci(codice);
      const a = (await approva(m)).json();
      expect(a.email).toMatchObject({ esito: 'incerta' });
      expect(a.email.messaggio).toContain('potrebbe essere partita');
      m = await riavvia(m);
      // Anche "Approva" ripetuto non manda nulla.
      expect((await approva(m)).json().email.esito).toBe('incerta');
      const no = await riprova(m, { ultimo: a.email.ultimo });
      expect(no.statusCode).toBe(409);
      expect(no.json().codice).toBe('conferma_richiesta');
      expect(m.brevo.inviate).toEqual([]);
      expect((await riprova(m, { ultimo: a.email.ultimo, conferma_incerto: true })).json().email.esito).toBe('inviata');
      expect(m.brevo.inviate).toHaveLength(1);
      await m.app.close();
    }
  });

  it('servizio caduto tra "iniziato" e l’esito: vale incerto, dopo il riavvio serve la conferma; il PDF si rigenera identico', async () => {
    let m = await monta();
    m.brevo.fallisci('rifiutata');
    await approva(m);
    const html = m.g.st.html[0];
    const iniziato = await scriviInvio(pool, await idDoc(), 'iniziato');
    m = await riavvia(m);
    expect((await daRiprovare(m)).documenti[0]).toMatchObject({ esito: 'incerta', ultimo: iniziato });
    expect((await riprova(m, { ultimo: iniziato })).json().codice).toBe('conferma_richiesta');
    expect(m.brevo.inviate).toEqual([]);
    expect((await riprova(m, { ultimo: iniziato, conferma_incerto: true })).json().email.esito).toBe('inviata');
    expect(m.g.st.html[0]).toBe(html);
    await m.app.close();
  });

  it('se "iniziato" non si riesce a salvare, Brevo non viene chiamato', async () => {
    const m = await monta();
    await admin.query(`CREATE FUNCTION prova_no_iniziato() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.dettaglio->>'invio' = 'iniziato' THEN RAISE EXCEPTION 'no'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER prova_no_iniziato BEFORE INSERT ON storico FOR EACH ROW EXECUTE FUNCTION prova_no_iniziato()`);
    try {
      const r = await approva(m);
      expect(r.statusCode).toBe(200);
      expect(r.json().email).toMatchObject({ esito: 'non_inviata', codice: 'invio_non_registrato' });
      const x = await riprova(m, { ultimo: r.json().email.ultimo });
      expect(x.statusCode).toBe(503);
      expect(m.brevo.inviate).toEqual([]);
      expect((await daRiprovare(m)).documenti[0]).toMatchObject({ esito: 'non_partita' });
    } finally {
      await admin.query(`DROP TRIGGER prova_no_iniziato ON storico; DROP FUNCTION prova_no_iniziato()`);
    }
    await m.app.close();
  });

  it('due "Riprova" con lo stesso ultimo esito: una sola chiamata a Brevo', async () => {
    const m = await monta();
    m.brevo.fallisci('rifiutata');
    const ultimo = (await approva(m)).json().email.ultimo;
    const [a, b] = await Promise.all([riprova(m, { ultimo }), riprova(m, { ultimo })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });

  it('riprova: totale cambiato o email del cliente mancante, nessun invio; con un altro lavoro in corso 409 e la riga non compare in elenco', async () => {
    const m = await monta();
    m.brevo.fallisci('rifiutata');
    const ultimo = (await approva(m)).json().email.ultimo;
    await m.finto.impostaCampo('p1', 'f-vpf', '2000');
    expect((await riprova(m, { ultimo })).json().codice).toBe('totale_cambiato');
    await m.finto.impostaCampo('p1', 'f-vpf', '970');
    await m.finto.impostaCampo('cli-rossi', 'cc-email', '');
    expect((await riprova(m, { ultimo })).json().codice).toBe('email_cliente_mancante');
    const lock = await provaLockDocumento(pool, REF);
    expect((await riprova(m, { ultimo })).json().codice).toBe('documento_in_lavorazione');
    expect((await daRiprovare(m)).documenti).toEqual([]);
    await lock!.rilascia();
    expect((await daRiprovare(m)).documenti).toHaveLength(1);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('pagata, completata o annullata secondo lo stato già in memoria: non è tra le "Email da riprovare", senza chiamate in più', async () => {
    let visto: 'bozza' | 'pagata' | 'completata' | 'annullata' = 'bozza';
    const allineamento = { significato: () => visto, attivita: () => null, osserva: async () => {}, giro: async () => {}, scritto: () => {}, scrivendo: () => undefined };
    const m = await monta({ allineamento: allineamento as unknown as NonNullable<Parameters<typeof costruisci>[0]['allineamento']> });
    m.brevo.fallisci('rifiutata');
    await approva(m);
    expect((await daRiprovare(m)).documenti).toHaveLength(1);
    for (const s of ['pagata', 'completata', 'annullata'] as const) {
      visto = s;
      expect((await daRiprovare(m)).documenti, s).toEqual([]);
    }
    await m.app.close();
  });

  it('il client osservato (quello vero del servizio) vede anche la task creata da Approva', async () => {
    const finto = scenario();
    const scritte: [string, string | null, string | null][] = [];
    const scrivendo: string[] = [];
    const osservato = osservaScritture(finto, (id, stato, lista) => scritte.push([id, stato, lista]), (id) => void scrivendo.push(id));
    const m = await monta({ clickup: osservato as unknown as ClickUpFinto });
    expect((await approva(m)).statusCode).toBe(200);
    const doc = [...finto.task.keys()][0]!;
    expect(scritte).toContainEqual([doc, 'pf inviata', DOC]);
    expect(scrivendo).toContain(doc);
    await m.app.close();
  });

  it('nota vuota esplicita in "Riprova email" = nota cancellata; senza il campo resta quella di prima', async () => {
    const m = await monta();
    m.brevo.fallisci('rifiutata');
    let ultimo = (await approva(m, { note: NOTA })).json().email.ultimo;
    m.brevo.fallisci('rifiutata');
    ultimo = (await riprova(m, { ultimo })).json().email.ultimo;
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))!.note).toBeTruthy();
    expect((await riprova(m, { ultimo, note: '' })).json().email.esito).toBe('inviata');
    expect(JSON.stringify(m.brevo.inviate.map((x) => [x.html, x.testo]))).not.toContain(NOTA.split('\n')[0]);
    await m.app.close();
  });

  it('le note si tengono anche se Approva si ferma dopo la riserva; la ripresa non dice "nessun numero consumato"', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'collega' ? new ErroreClickUp(503, 'giù') : undefined);
    expect((await approva(m, { note: NOTA })).statusCode).toBe(502);
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))!.note).toBeTruthy();
    m.finto.faiFallire = undefined;
    m.finto.statiPerLista.set(DOC, []);
    const m2 = await monta({ clickup: m.finto });
    const r = await approva(m2);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ codice: 'stato_pf_inviata_mancante', numero_riservato: true });
    expect(r.json().errore).toContain('è già assegnato');
    expect(r.json().errore).not.toContain('Nessun numero consumato');
    await m.app.close();
    await m2.app.close();
  });

  it('senza documento, un clic senza note scarta quelle rimaste in RAM da un tentativo di prima', async () => {
    const m = await monta();
    expect((await approva(m, { note: NOTA, impronta: 'vecchia' })).statusCode).toBe(409);
    expect(await documenti()).toEqual([]);
    expect((await approva(m)).json().email.esito).toBe('inviata');
    expect(JSON.stringify(m.brevo.inviate.map((x) => [x.html, x.testo]))).not.toContain(NOTA);
    await m.app.close();
  });

  it('ripresa: anche un guasto di ClickUp nelle letture iniziali dice che il numero è già assegnato', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'collega' ? new ErroreClickUp(503, 'giù') : undefined);
    expect((await approva(m)).statusCode).toBe(502);
    const leggi = m.finto.leggiTask.bind(m.finto);
    m.finto.faiFallire = undefined;
    m.finto.leggiTask = async () => {
      throw new ErroreClickUp(503, 'giù');
    };
    const m2 = await monta({ clickup: m.finto });
    const r = await approva(m2);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'clickup_non_disponibile', numero_riservato: true, numero: expect.stringMatching(/^1\//) });
    m.finto.leggiTask = leggi;
    await m.app.close();
    await m2.app.close();
  });

  it('clic ripetuto su una già approvata con l’email ancora da mandare: se la task è pagata non si invia', async () => {
    const m = await monta();
    m.brevo.fallisci('rifiutata');
    await approva(m);
    await scriviInvio(pool, await idDoc(), 'previsto');
    m.finto.modifiche.set(taskDoc(m), { stato: { nome: 'pagata', tipo: 'done' } });
    const r = await approva(m);
    expect(r.json().email.esito).toBe('non_prevista');
    expect(m.brevo.inviate).toEqual([]);
    expect(await contatore()).toBe(1);
    await m.app.close();
  });

  it('proforma pagata, annullata o già fatturata: l’email non si invia', async () => {
    const m = await monta();
    m.brevo.fallisci('rifiutata');
    const ultimo = (await approva(m)).json().email.ultimo;
    m.finto.modifiche.set(taskDoc(m), { stato: { nome: 'pagata', tipo: 'done' } });
    expect((await riprova(m, { ultimo })).json().codice).toBe('stato_non_ammesso');
    m.finto.modifiche.delete(taskDoc(m));
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, data_riserva, stato, fonte, business, payload, totale, clickup_task_id) VALUES ('dashboard|conv:x|fattura', 2026, 'fattura', 1, now(), 'creato', 'dashboard', $1, '{}', 970, $2)`, [VISUAL, taskDoc(m)]);
    expect((await riprova(m, { ultimo })).json().codice).toBe('stato_non_ammesso');
    expect((await daRiprovare(m)).documenti).toEqual([]);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('crollo dopo la riserva, poi il giro del worker: stesso numero, task "pf inviata", email da riprovare e una sola email', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(503, 'giù') : undefined);
    expect((await approva(m)).statusCode).toBe(502);
    m.finto.faiFallire = undefined;
    expect(await giroWorker({ pool, api: m.finto, cfg: m.cfg.clickup!, log: logMuto, notif: notificheFinte() }, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(statoTask(m)).toBe('pf inviata');
    expect(await invii()).toEqual(['previsto']);
    expect(m.brevo.inviate).toEqual([]);
    expect((await daRiprovare(m)).documenti[0]).toMatchObject({ esito: 'non_partita', numero: expect.stringMatching(/^1\//) });
    const r = await approva(m);
    expect(r.json().email.esito).toBe('inviata');
    expect(await contatore()).toBe(1);
    expect(m.finto.task.size).toBe(1);
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });

  it('giro del worker senza lo stato "pf inviata" nella lista: task senza stato, un avviso, email da riprovare', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(503, 'giù') : undefined);
    expect((await approva(m)).statusCode).toBe(502);
    m.finto.faiFallire = undefined;
    m.finto.statiPerLista.set(DOC, []);
    const notif = notificheFinte();
    expect(await giroWorker({ pool, api: m.finto, cfg: m.cfg.clickup!, log: logMuto, notif }, FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(m.finto.task.get(taskDoc(m))!.t!.stato).toBeUndefined();
    expect(JSON.stringify(notif.lista)).toContain('pf inviata');
    expect(await invii()).toEqual(['previsto']);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('crollo dopo la riserva, senza worker: il clic dopo completa e invia una volta', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'collega' ? new ErroreClickUp(503, 'giù') : undefined);
    m.finto.ignoraRelazioniAllaCreazione = true;
    expect((await approva(m)).statusCode).toBe(502);
    m.finto.faiFallire = undefined;
    expect((await approva(m)).json().email.esito).toBe('inviata');
    expect(await contatore()).toBe(1);
    expect(m.finto.task.size).toBe(1);
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });
});

describe('approvate col flusso di prima (senza segno dell’invio)', () => {
  async function vecchia(stato: string) {
    const m = await monta();
    const task = await m.finto.creaTask(DOC, { nome: 'F-vecchia', descrizione: '', campi: [], stato });
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, data_riserva, stato, fonte, business, payload, totale, clickup_task_id) VALUES ($1, 2026, 'proforma', 1, now(), 'creato', 'dashboard', $2, '{}', 970, $3)`, [REF, VISUAL, task]);
    return m;
  }

  it('task ancora bozza: in elenco come "vecchia"; si invia solo con conferma e la task passa a "pf inviata"', async () => {
    const m = await vecchia('to do');
    expect((await daRiprovare(m)).documenti).toEqual([expect.objectContaining({ esito: 'vecchia', ultimo: null })]);
    expect((await riprova(m, { ultimo: null })).json().codice).toBe('conferma_richiesta');
    expect((await riprova(m, { ultimo: null, conferma_incerto: true })).json().email.esito).toBe('inviata');
    expect(m.brevo.inviate).toHaveLength(1);
    expect(statoTask(m)).toBe('pf inviata');
    await m.app.close();
  });

  it('task già "pf inviata": inviata col flusso di prima, niente in elenco e nessuna email', async () => {
    const m = await vecchia('pf inviata');
    expect((await daRiprovare(m)).documenti).toEqual([]);
    expect((await riprova(m, { ultimo: null, conferma_incerto: true })).json().email.esito).toBe('gia_inviata');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('ClickUp che non si legge: "non_verificato", senza azioni', async () => {
    const m = await vecchia('to do');
    m.finto.giu = true;
    m.cache!.svuota();
    expect((await daRiprovare(m)).documenti).toEqual([expect.objectContaining({ esito: 'non_verificato' })]);
    await m.app.close();
  });
});

describe('avanzamento', () => {
  it('i passi dichiarati sono quelli in corso e l’esito finale si scrive sempre', async () => {
    const m = await monta();
    expect(await avanzamento(m)).toBeNull();
    const visti: string[] = [];
    const invia = m.brevo.inviaEmail.bind(m.brevo);
    m.brevo.inviaEmail = async (x) => {
      visti.push((await avanzamento(m)).fase);
      return invia(x);
    };
    // Ogni chiamata a ClickUp che scrive guarda, mentre è in corso, quale passo è dichiarato.
    for (const nome of ['creaTaskLetta', 'impostaCampo'] as const) {
      const vero = (m.finto[nome] as (...x: unknown[]) => Promise<unknown>).bind(m.finto);
      (m.finto as unknown as Record<string, unknown>)[nome] = async (...x: unknown[]) => {
        visti.push((await avanzamento(m)).fase);
        return vero(...x);
      };
    }
    await approva(m);
    expect(visti).toEqual(['task', 'collegamenti', 'collegamenti', 'email']);
    expect(await avanzamento(m)).toMatchObject({ tipo: 'approva', fase: 'fine', numero: expect.stringMatching(/^1\//), esito: { ok: true, email: 'inviata' } });
    await m.app.close();
  });

  it('i passi di Approva, nell’ordine: letture, numero, pdf, task, collegamenti, email', async () => {
    const m = await monta();
    passiDichiarati.length = 0;
    await approva(m);
    expect([...new Set(passiDichiarati)]).toEqual(['letture', 'numero', 'pdf', 'task', 'collegamenti', 'email']);
    await m.app.close();
  });

  it('errore prima del numero: fine con ok falso e il codice', async () => {
    const m = await monta();
    await m.finto.impostaCampo('cli-rossi', 'cc-email', '');
    await approva(m);
    expect(await avanzamento(m)).toMatchObject({ fase: 'fine', esito: { ok: false, codice: 'email_cliente_mancante' } });
    await m.app.close();
  });
});

describe('nessun dato dei clienti fuori da ClickUp e dall’email', () => {
  it('dopo approvazione, guasti di Brevo e di ClickUp e invio: né DB, né log, né avvisi, né registro, né avanzamento contengono nomi, email, note o id del cliente', async () => {
    const { righe, logger } = logCatturato();
    const m = await monta({ logger });
    m.brevo.fallisci('servizio_non_disponibile');
    const ultimo = (await approva(m, { note: NOTA })).json().email.ultimo;
    const passi = JSON.stringify(await avanzamento(m));
    await m.finto.impostaCampo('cli-rossi', 'cc-email', '');
    await riprova(m, { ultimo, conferma_incerto: true });
    await m.finto.impostaCampo('cli-rossi', 'cc-email', 'mario@rossi.example');
    expect((await riprova(m, { ultimo, conferma_incerto: true })).json().email.esito).toBe('inviata');
    const tutto = [await tuttoIlDb(), righe.join('\n'), JSON.stringify(m.notif.lista), passi, JSON.stringify(await daRiprovare(m))].join('\n');
    for (const s of SENSIBILI) expect(tutto, s).not.toContain(s);
    // Nessuna chiave che la pulizia conta come dato personale nelle righe dell'invio.
    for (const r of await righeInvio()) expect(Object.keys(r.dettaglio).filter((k) => !['da', 'invio', 'codice', 'clickup_task_id'].includes(k))).toEqual([]);
    expect(righe.join('\n')).toContain('proforma_email_riprovata');
    await m.app.close();
  });
});

describe('lettura della lista per le righe: chiamate a ClickUp e ripiego', () => {
  /** Il progetto p1 con `n` sottotask di secondo livello (e la nipote c1). Come il ClickUp vero, la GET del progetto dà solo i figli diretti. */
  function conSottotask(n: number) {
    const finto = scenario();
    for (let i = 4; i <= n; i++) finto.aggiungiCrm(LISTA, { id: `s${i}`, nome: `Fase ${i}`, descrizione: `descrizione ${i}`, parent: 'p1', stato: CHIUSA, campi: { 'f-firm': '10' } });
    return finto;
  }
  const METODI = ['leggiTask', 'statiLista', 'sottotaskLista', 'creaTaskLetta', 'cercaPerChiave', 'collegaProgetto', 'modificaRelazione', 'impostaCampo', 'aggiornaTask', 'elencaTaskCrm', 'cercaPerCampo'] as const;
  function conta(finto: ClickUpFinto) {
    const viste: string[] = [];
    for (const nome of METODI) {
      const vero = (finto[nome] as (...a: unknown[]) => unknown).bind(finto);
      (finto as unknown as Record<string, unknown>)[nome] = (...a: unknown[]) => (viste.push(nome === 'leggiTask' ? `leggiTask ${String(a[0])}` : nome), vero(...a));
    }
    return viste;
  }
  /** La nipote finita diventa una riga anche lei. */
  const conNipoteFinita = (finto: ClickUpFinto) => (finto.crm.set(LISTA, finto.crm.get(LISTA)!.map((t) => (t.id === 'c1' ? { ...t, stato: CHIUSA } : t))), finto);
  /** Come nella pagina: l'elenco da approvare è già in cache quando si apre l'anteprima. */
  const elenco = async (m: Montato) => {
    expect((await m.app.inject({ method: 'GET', url: `${P}/da-approvare`, headers: OWNER })).statusCode).toBe(200);
  };
  const anteprima = async (m: Montato) => (await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima`, headers: OWNER })).body.replace(/nonce[="'-]+[A-Za-z0-9+/_=-]+/g, '');
  const letture = (v: string[]) => v.filter((x) => x.startsWith('leggiTask ') || x === 'sottotaskLista').sort();
  const DALLA_LISTA = ['leggiTask cli-rossi', 'leggiTask p1', 'sottotaskLista'];

  /** Riferimento: lo stato "done" non si trova nella lista, quindi tutte le letture singole come prima. */
  async function riferimento(finto: ClickUpFinto) {
    finto.statiPerLista.set(LISTA, [DA_FARE]);
    const lette = conta(finto);
    const m = await monta({ clickup: finto });
    await elenco(m);
    lette.length = 0;
    const html = await anteprima(m);
    expect(letture(lette)).toEqual(['leggiTask cli-rossi', 'leggiTask p1', 'leggiTask s1', 'leggiTask s2', 'leggiTask s3']);
    await m.app.close();
    await svuota();
    return html;
  }

  it('l’anteprima fa le stesse letture con 5 e con 18 sottotask; Approva le legge una per una, senza la lista', async () => {
    for (const n of [5, 18]) {
      await svuota();
      const finto = conSottotask(n);
      const viste = conta(finto);
      const m = await monta({ clickup: finto });
      await elenco(m);
      expect(finto.sottotaskListaChiamate).toBe(0); // aprire la pagina non legge la lista
      viste.length = 0;
      expect(await anteprima(m)).toContain('Fase tre');
      expect(letture(viste), `anteprima, ${n}`).toEqual(DALLA_LISTA);
      viste.length = 0;
      expect((await approva(m)).json().email.esito).toBe('inviata');
      // Approva non usa la lista: legge ogni sottotask di 2° livello da sola.
      const singole = Array.from({ length: n }, (_, i) => `leggiTask s${i + 1}`);
      expect(letture(viste), `approva, ${n}`).toEqual(['leggiTask cli-rossi', 'leggiTask p1', ...singole].sort());
      expect(viste.filter((x) => !x.startsWith('leggiTask') && x !== 'statiLista' && x !== 'sottotaskLista')).toEqual(['creaTaskLetta', 'collegaProgetto', 'impostaCampo', 'impostaCampo']);
      await m.app.close();
    }
  });

  it('in ogni dubbio su una sottotask la si rilegge da sola; le righe restano quelle delle letture singole, anche la nipote di una madre non finita', async () => {
    const conNipoteSottoAperta = () => {
      const finto = conNipoteFinita(conSottotask(3));
      finto.aggiungiCrm(LISTA, { id: 'c2', nome: 'Dettaglio B', descrizione: 'riga sotto una fase aperta', parent: 's2', stato: CHIUSA, campi: { 'f-firm': '7' } });
      return finto;
    };
    const atteso = await riferimento(conNipoteSottoAperta());
    expect(atteso).toContain('Dettaglio A');
    expect(atteso).toContain('Dettaglio B');

    const casi: [string, ((t: SottotaskLetta) => SottotaskLetta | undefined) | undefined][] = [
      ['tutto torna', undefined],
      ['campi vuoti', (t) => (t.id === 's1' ? { ...t, campi: {} } : t)],
      ['importo diverso', (t) => (t.id === 's1' ? { ...t, campi: { 'f-firm': '301' } } : t)],
      ['senza descrizione', (t) => (t.id === 's1' ? { ...t, conDescrizione: false } : t)],
    ];
    for (const [nome, altera] of casi) {
      await svuota();
      const finto = conNipoteSottoAperta();
      finto.alteraLista = altera;
      const viste = conta(finto);
      const m = await monta({ clickup: finto });
      await elenco(m);
      viste.length = 0;
      expect(await anteprima(m), nome).toBe(atteso);
      expect(letture(viste), nome).toEqual(altera ? ['leggiTask cli-rossi', 'leggiTask p1', 'leggiTask s1', 'sottotaskLista'] : DALLA_LISTA);
      await m.app.close();
    }
    // La GET del progetto che porta anche le nipoti: una che manca dalla lista si vede, e la madre si rilegge.
    await svuota();
    const finto = conNipoteSottoAperta();
    finto.discendentiNelGet = true;
    finto.alteraLista = (t) => (t.id === 'c1' ? undefined : t);
    const viste = conta(finto);
    const m = await monta({ clickup: finto });
    await elenco(m);
    viste.length = 0;
    expect(await anteprima(m)).toBe(atteso);
    expect(letture(viste)).toEqual(['leggiTask cli-rossi', 'leggiTask p1', 'leggiTask s1', 'sottotaskLista']);
    await m.app.close();
  });

  it('lista non affidabile: si rileggono tutte, con le stesse righe', async () => {
    const atteso = await riferimento(conNipoteFinita(conSottotask(3)));
    const casi: [string, (f: ClickUpFinto) => void][] = [
      ['una finita manca (lista tronca o in ritardo)', (f) => (f.alteraLista = (t) => (t.id === 's3' ? undefined : t))],
      ['stato diverso per una finita', (f) => (f.alteraLista = (t) => (t.id === 's1' ? undefined : t))],
      ['troppe pagine', (f) => (f.sottotaskLista = async () => { throw new ErroreListaInaffidabile('troppe_pagine'); })],
      ['forma inattesa', (f) => (f.sottotaskLista = async () => { throw new ErroreListaInaffidabile('forma_inattesa'); })],
      ['rifiuto di ClickUp', (f) => (f.sottotaskLista = async () => { throw new ErroreClickUp(400, 'filtro non valido'); })],
    ];
    for (const [nome, prepara] of casi) {
      await svuota();
      const finto = conNipoteFinita(conSottotask(3));
      prepara(finto);
      const viste = conta(finto);
      const m = await monta({ clickup: finto });
      await elenco(m);
      viste.length = 0;
      expect(await anteprima(m), nome).toBe(atteso);
      expect(viste.filter((x) => /^leggiTask s[123]$/.test(x)).sort(), nome).toEqual(['leggiTask s1', 'leggiTask s2', 'leggiTask s3']);
      await m.app.close();
    }
  });

  it('ClickUp giù sulla lettura della lista: errore, niente righe parziali e niente letture singole', async () => {
    const finto = conNipoteFinita(conSottotask(3));
    finto.sottotaskLista = async () => {
      throw new ErroreClickUp(503, 'giù');
    };
    const viste = conta(finto);
    const m = await monta({ clickup: finto });
    await elenco(m);
    viste.length = 0;
    const r = await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima`, headers: OWNER });
    expect(r.statusCode).toBe(502);
    expect(r.body).not.toContain('Fase tre');
    expect(viste.filter((x) => /^leggiTask s[123]$/.test(x))).toEqual([]);
    await m.app.close();
  });

  it('una sottotask di 3° livello cambiata tra anteprima e Approva: 409 e nessun numero consumato', async () => {
    const m = await monta({ clickup: conNipoteFinita(conSottotask(3)) });
    await elenco(m);
    await anteprima(m);
    const impronta = (await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima/avviso`, headers: OWNER })).json().impronta as string;
    expect(impronta).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    await m.finto.impostaCampo('c1', 'f-firm', '121');
    const r = await approva(m, { impronta });
    expect(r.statusCode).toBe(409);
    expect((await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n).toBe(0);
    await m.finto.impostaCampo('c1', 'f-firm', '120');
    expect((await approva(m, { impronta })).statusCode).toBe(200);
    await m.app.close();
  });

  const righeDi = async (m: Montato) => (await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima`, headers: OWNER })).body;
  const avviso = async (m: Montato) => (await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima/avviso`, headers: OWNER })).json().impronta as string;
  const quanti = async () => (await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n as number;

  for (const [madre, id] of [['finita', 's1'], ['non finita', 's2']] as const) {
    it(`nipote che la lista non manda ma la GET della madre sì (madre ${madre}): 409 senza numero, poi l’anteprima la vede e si approva`, async () => {
      const finto = conSottotask(3);
      finto.aggiungiCrm(LISTA, { id: 'c9', nome: 'Dettaglio NASCOSTO', descrizione: 'riga', parent: id, stato: CHIUSA, campi: { 'f-firm': '7' } });
      finto.alteraLista = (t) => (t.id === 'c9' ? undefined : t);
      const m = await monta({ clickup: finto });
      await elenco(m);
      expect(await righeDi(m)).not.toContain('Dettaglio NASCOSTO');
      const prima = await avviso(m);
      const scritte: string[] = [];
      finto.faiFallire = (op) => void scritte.push(op);
      // È l'unica riga di 3° livello e «valorepf» non cambia: il 409 scatta lo stesso, senza lasciare nulla.
      const r = await approva(m, { impronta: prima });
      expect([r.statusCode, r.json().codice]).toEqual([409, 'cambiata_dopo_anteprima']);
      expect(await quanti()).toBe(0);
      expect(await contatore()).toBeUndefined();
      expect(scritte).toEqual([]);
      expect(m.g.st.html).toEqual([]);
      expect(m.brevo.inviate).toEqual([]);
      const nuova = await righeDi(m);
      expect(nuova).toContain('Dettaglio NASCOSTO');
      const impronta = await avviso(m);
      expect(impronta).not.toBe(prima);
      expect((await approva(m, { impronta })).statusCode).toBe(200);
      await m.app.close();
    });

    it(`stessa nipote, Approva senza anteprima (madre ${madre}): la riga è nel PDF`, async () => {
      const finto = conSottotask(3);
      finto.aggiungiCrm(LISTA, { id: 'c9', nome: 'Dettaglio NASCOSTO', descrizione: 'riga', parent: id, stato: CHIUSA, campi: { 'f-firm': '7' } });
      finto.alteraLista = (t) => (t.id === 'c9' ? undefined : t);
      const m = await monta({ clickup: finto });
      expect((await approva(m)).statusCode).toBe(200);
      expect(m.g.st.html.at(-1)).toContain('Dettaglio NASCOSTO');
      await m.app.close();
    });
  }
});

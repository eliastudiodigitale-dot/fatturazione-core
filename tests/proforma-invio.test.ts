// Flusso proforme P4 (#103, #106, #109, #110): le proforme approvate da inviare e "Invia email" con Brevo finto. Postgres reale; ClickUp, Gotenberg e Brevo finti. Dati FINTI.
// Una sola email anche con dieci clic insieme, task già "pf inviata" = nessuna email nuova, note solo nel corpo (mai nel PDF) e cancellate dopo l'invio, guasti di
// Brevo e di ClickUp senza cambi di stato sbagliati, PDF rigenerato dopo un riavvio, niente dati dei clienti nel DB, nei log, negli avvisi e nel registro.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';
import { provaLockDocumento } from '../src/lock-documento.js';
import { STATO_PF_INVIATA, refProforma, refVocePf, type VocePf } from '../src/proforma-approvazione.js';
import { transitoProcesso } from '../src/transito.js';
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
  finto.campiPerLista.set(LISTA, CAMPI());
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
async function monta(o: { clickup?: ClickUpFinto; brevo?: 'completo' | 'senza_mittente' | 'nessuno'; extra?: Record<string, string | undefined>; logger?: unknown } = {}) {
  await salvaStudio();
  const finto = o.clickup ?? scenario();
  const g = gotenbergFinto();
  const brevo = creaClienteEmailFinto();
  const modo = o.brevo ?? 'completo';
  const variabili = { ...BASE_ENV, ...(modo === 'completo' ? BREVO : modo === 'senza_mittente' ? { BREVO_API_KEY: BREVO.BREVO_API_KEY } : {}), ...o.extra };
  const cfg = cfgConListe(variabili, LISTE);
  // Con "nessuno" il trasporto finto non si inietta: si prova il percorso vero (senza chiave: 409), che non apre nessuna connessione.
  const r = await costruisci({ pool, cfg, clickup: finto, logger: o.logger, dashboard: { gotenbergFetch: g.fetchFn, ...(modo === 'nessuno' ? {} : { email: brevo }) } });
  return { ...r, finto, g, brevo, cfg };
}
type Montato = Awaited<ReturnType<typeof monta>>;
const approva = (m: Montato, id = 'p1') => m.app.inject({ method: 'POST', url: `${P}/${id}/approva`, headers: OWNER, payload: {} });
const note = (m: Montato, testo: string, id = 'p1') => m.app.inject({ method: 'POST', url: `${P}/${id}/note`, headers: OWNER, payload: { testo } });
const invia = (m: Montato, id = 'p1', headers: Record<string, string> = OWNER, payload: object = {}) => m.app.inject({ method: 'POST', url: `${P}/${id}/invia`, headers, payload });
const daInviare = (m: Montato, headers: Record<string, string> = OWNER) => m.app.inject({ method: 'GET', url: `${P}/da-inviare`, headers });
const REF = refProforma('p1');
const statiImpostati = (m: Montato) => m.finto.aggiornamenti.filter((a) => a.mod.stato !== undefined);

async function tuttoIlDb(): Promise<string> {
  let s = '';
  for (const t of ['documenti', 'storico', 'eventi_ricevuti', 'audit_log', 'avvisi', 'impostazioni', 'contatori']) s += JSON.stringify((await admin.query(`SELECT * FROM ${t}`)).rows);
  return s;
}
const documenti = async () => (await admin.query(`SELECT numero, anno, stato, clickup_task_id FROM documenti ORDER BY id`)).rows;

/** Approva p1 e restituisce l'esito. */
async function approvata(m: Montato) {
  const r = await approva(m);
  expect(r.statusCode).toBe(200);
  return r.json() as { numero: string; anno: number; task_id: string };
}

describe('permessi e guardie', () => {
  it('senza sessione 401; amministrazione e assistenza 403 su elenco e invio; senza CSRF 403; nessuna email, nessuna scrittura', async () => {
    const m = await monta();
    await approvata(m);
    const scritture = m.finto.aggiornamenti.length;
    expect((await m.app.inject({ method: 'GET', url: `${P}/da-inviare` })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url: `${P}/p1/invia`, headers: { 'x-richiesta': 'portale' }, payload: {} })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url: `${P}/p1/invia`, headers: { cookie: OWNER.cookie }, payload: {} })).statusCode).toBe(403);
    for (const h of [AMM, ASS]) {
      expect((await daInviare(m, h)).statusCode).toBe(403);
      expect((await invia(m, 'p1', h)).statusCode).toBe(403);
    }
    expect(m.brevo.inviate).toEqual([]);
    expect(m.finto.aggiornamenti).toHaveLength(scritture);
    await m.app.close();
  });

  it('login più vecchio di 15 minuti: 401 rifai_login e nessuna email', async () => {
    const m = await monta();
    await approvata(m);
    const r = await invia(m, 'p1', OWNER_VECCHIO);
    expect(r.statusCode).toBe(401);
    expect(r.json().rifai_login).toBe(true);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('interruttore spento: elenco vuoto e invio 409 flusso_non_attivo, senza leggere ClickUp', async () => {
    const m = await monta({ extra: { PROFORME_FLUSSO_ATTIVO: 'false' } });
    const e = (await daInviare(m)).json();
    expect(e).toMatchObject({ attivo: false, configurato: false, totale: 0, documenti: [] });
    const r = await invia(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('flusso_non_attivo');
    expect(m.finto.chiamate).toBe(0);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });
});

describe('elenco "approvate da inviare"', () => {
  it('prima dell’approvazione è vuoto; dopo compare con numero, totale, attività, data e PDF pronto; dopo le note lo dice; dopo l’invio sparisce', async () => {
    const m = await monta();
    expect((await daInviare(m)).json()).toMatchObject({ attivo: true, configurato: true, email_configurata: true, totale: 0, documenti: [] });
    const a = await approvata(m);
    const e = (await daInviare(m)).json();
    expect(e.totale).toBe(1);
    expect(e.documenti[0]).toMatchObject({ task_id: 'p1', numero: a.numero, anno: a.anno, totale: 970, attivita: VISUAL, attivita_nome: 'visual', pdf_pronto: true, note_salvate: false });
    expect(e.documenti[0].documento).toContain(`F-Render Villa Bianchi-${a.anno}`);
    expect(e.documenti[0].data).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await note(m, NOTA);
    expect((await daInviare(m)).json().documenti[0].note_salvate).toBe(true);
    expect((await invia(m)).statusCode).toBe(200);
    expect((await daInviare(m)).json()).toMatchObject({ totale: 0, documenti: [] });
    await m.app.close();
  });

  it('non compaiono le task già "pf inviata", quelle finite (pagate, completate) né quelle non più in ClickUp; un progetto solo da approvare non compare', async () => {
    const m = await monta();
    await approvata(m);
    const id = [...m.finto.task.keys()][0]!;
    // task già "pf inviata" in ClickUp (a mano o per l'automazione)
    m.finto.modifiche.set(id, { stato: { nome: 'PF inviata', tipo: 'custom' } });
    m.cache!.svuota();
    expect((await daInviare(m)).json().documenti).toEqual([]);
    // task finita
    m.finto.modifiche.set(id, { stato: { nome: 'pagata', tipo: 'closed' } });
    m.cache!.svuota();
    expect((await daInviare(m)).json().documenti).toEqual([]);
    // di nuovo aperta: compare
    m.finto.modifiche.set(id, { stato: { nome: 'to do', tipo: 'open' } });
    m.cache!.svuota();
    expect((await daInviare(m)).json().documenti).toHaveLength(1);
    // archiviata in ClickUp: non compare
    m.finto.archiviate.add(id);
    m.cache!.svuota();
    expect((await daInviare(m)).json().documenti).toEqual([]);
    await m.app.close();
  });

  it('una proforma con la fattura sulla stessa task non è più da inviare', async () => {
    const m = await monta();
    await approvata(m);
    const id = [...m.finto.task.keys()][0]!;
    await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, data_riserva, stato, fonte, business, payload, totale, clickup_task_id) VALUES ('dashboard|conv:x|fattura', 2026, 'fattura', 1, now(), 'creato', 'dashboard', $1, '{}', 970, $2)`, [VISUAL, id]);
    expect((await daInviare(m)).json().documenti).toEqual([]);
    await m.app.close();
  });

  it('Brevo non configurato: l’elenco lo dice (email_configurata false)', async () => {
    const m = await monta({ brevo: 'nessuno' });
    expect((await daInviare(m)).json().email_configurata).toBe(false);
    await m.app.close();
  });
});

describe('Invia email', () => {
  it('invia una sola email al destinatario della scheda cliente: oggetto, copia nascosta, PDF in allegato, note solo nel corpo; poi la task è "pf inviata" e le note spariscono', async () => {
    const m = await monta();
    const a = await approvata(m);
    await note(m, NOTA);
    const r = await invia(m);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ numero: a.numero, gia_inviata: false, solo_stato: false, stato: 'pf inviata' });
    expect(m.brevo.inviate).toHaveLength(1);
    const e = m.brevo.inviate[0]!;
    expect(e.oggetto).toBe(`Hai una nuova fattura proforma ${a.numero}`);
    expect(e.a).toEqual([{ email: 'mario@rossi.example' }]);
    expect(e.bcc).toEqual([{ email: 'amministrazione@studio-prova.example' }]);
    expect(e.mittente).toEqual({ email: 'fatture@studio-prova.example', nome: 'Studio Prova' });
    expect(e.allegati).toHaveLength(1);
    expect(e.allegati![0]!.nome).toBe(`Mario_Rossi_Srl-PF1-${a.anno}.pdf`);
    expect(Buffer.from(e.allegati![0]!.base64, 'base64').toString()).toBe('%PDF-1.4 finto');
    expect(e.html).toContain(NOTA);
    expect(e.testo).toContain(NOTA);
    // #109: le note non sono mai nel PDF
    for (const h of m.g.st.html) expect(h).not.toContain(NOTA);
    // stato della task del documento
    expect(statiImpostati(m)).toEqual([{ taskId: a.task_id, mod: { stato: STATO_PF_INVIATA } }]);
    // RAM: PDF e note cancellati dopo l'invio riuscito
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))).toBeUndefined();
    // nessuno stato nuovo nel DB (#110.2)
    expect((await documenti())[0]).toMatchObject({ stato: 'creato', clickup_task_id: a.task_id });
    // registro: solo numero, anno, tipo
    const audit = (await admin.query(`SELECT chi, azione, oggetto, business, dettagli FROM audit_log WHERE azione = 'proforma.inviata'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ chi: 'owner', oggetto: REF, business: VISUAL, dettagli: { numero: 1, anno: a.anno, tipo: 'proforma' } });
    await m.app.close();
  });

  it('senza note l’email non ha il riquadro delle note; senza copia nascosta configurata non c’è bcc', async () => {
    const m = await monta({ brevo: 'senza_mittente', extra: { EMAIL_MITTENTE: 'fatture@studio-prova.example' } });
    await approvata(m);
    expect((await invia(m)).statusCode).toBe(200);
    const e = m.brevo.inviate[0]!;
    expect(e.html).not.toContain('>Note<');
    expect(e.bcc).toBeUndefined();
    await m.app.close();
  });

  it('le note nel corpo della richiesta sostituiscono quelle salvate', async () => {
    const m = await monta();
    await approvata(m);
    await note(m, NOTA);
    expect((await invia(m, 'p1', OWNER, { note: 'Nota nuova dal modulo' })).statusCode).toBe(200);
    expect(m.brevo.inviate[0]!.html).toContain('Nota nuova dal modulo');
    expect(m.brevo.inviate[0]!.html).not.toContain(NOTA);
    await m.app.close();
  });

  it('senza note nella richiesta valgono quelle già salvate', async () => {
    const n = await monta();
    await approvata(n);
    await note(n, NOTA);
    await invia(n, 'p1', OWNER, {});
    expect(n.brevo.inviate[0]!.html).toContain(NOTA);
    await n.app.close();
  });

  it('note troppo lunghe: 400 senza inviare', async () => {
    const m = await monta();
    await approvata(m);
    expect((await invia(m, 'p1', OWNER, { note: 'x'.repeat(2001) })).statusCode).toBe(400);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('dieci clic insieme: una sola email e una sola scrittura dello stato; gli altri trovano il lavoro già fatto', async () => {
    const m = await monta();
    await approvata(m);
    const risposte = await Promise.all(Array.from({ length: 10 }, () => invia(m)));
    expect(risposte.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    const corpi = risposte.map((r) => r.json() as { gia_inviata: boolean });
    expect(corpi.filter((c) => !c.gia_inviata)).toHaveLength(1);
    expect(corpi.filter((c) => c.gia_inviata)).toHaveLength(9);
    expect(m.brevo.inviate).toHaveLength(1);
    expect(statiImpostati(m)).toHaveLength(1);
    await m.app.close();
  });

  it('secondo invio dopo quello riuscito: gia_inviata, nessuna email nuova', async () => {
    const m = await monta();
    await approvata(m);
    await invia(m);
    const r = await invia(m);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ gia_inviata: true, solo_stato: false });
    expect(m.brevo.inviate).toHaveLength(1);
    expect(statiImpostati(m)).toHaveLength(1);
    await m.app.close();
  });

  it('task già "pf inviata" in ClickUp (a mano, o per l’automazione): nessuna email, nessuna scrittura', async () => {
    const m = await monta();
    await approvata(m);
    const id = [...m.finto.task.keys()][0]!;
    m.finto.modifiche.set(id, { stato: { nome: 'pf inviata', tipo: 'custom' } });
    const r = await invia(m);
    expect(r.statusCode).toBe(200);
    expect(r.json().gia_inviata).toBe(true);
    expect(m.brevo.inviate).toEqual([]);
    expect(statiImpostati(m)).toEqual([]);
    await m.app.close();
  });

  it('proforma non approvata: 409 non_approvata; mai riservato nessun numero', async () => {
    const m = await monta();
    const r = await invia(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('non_approvata');
    expect(m.brevo.inviate).toEqual([]);
    expect(await documenti()).toEqual([]);
    await m.app.close();
  });

  it('dopo un riavvio (RAM persa) il PDF si rigenera da ClickUp con Gotenberg e l’email parte identica; le note perse non bloccano', async () => {
    const m = await monta();
    await approvata(m);
    await note(m, NOTA);
    const prima = Buffer.from(transitoProcesso.leggi<VocePf>(refVocePf(REF))!.pdf!, 'base64').toString();
    transitoProcesso.togli(refVocePf(REF));
    expect(m.g.st.html).toHaveLength(1);
    expect((await invia(m)).statusCode).toBe(200);
    expect(m.g.st.html).toHaveLength(2);
    expect(m.g.st.html[1]).toBe(m.g.st.html[0]); // stesso numero e stessa data: stesso documento
    expect(Buffer.from(m.brevo.inviate[0]!.allegati![0]!.base64, 'base64').toString()).toBe(prima);
    expect(m.brevo.inviate[0]!.html).not.toContain(NOTA);
    await m.app.close();
  });

  it('dopo un riavvio e con Gotenberg giù: 502 pdf_non_generato, nessuna email, nessuno stato cambiato', async () => {
    const m = await monta();
    await approvata(m);
    transitoProcesso.togli(refVocePf(REF));
    m.g.st.ok = false;
    const r = await invia(m);
    expect(r.statusCode).toBe(502);
    expect(r.json().codice).toBe('pdf_non_generato');
    expect(m.brevo.inviate).toEqual([]);
    expect(statiImpostati(m)).toEqual([]);
    expect(m.notif.lista.map((x) => x.codice)).toContain('proforma_pdf_non_generato');
    await m.app.close();
  });

  it('un altro lavoro sul documento (il worker, un altro pod): 409 documento_in_lavorazione, nessuna email', async () => {
    const m = await monta();
    await approvata(m);
    const lock = await provaLockDocumento(pool, REF);
    expect(lock).toBeDefined();
    const r = await invia(m);
    await lock!.rilascia();
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('documento_in_lavorazione');
    expect(m.brevo.inviate).toEqual([]);
    expect((await invia(m)).statusCode).toBe(200); // libero: parte
    await m.app.close();
  });
});

describe('fail closed: nessun cambio di stato se l’email non parte', () => {
  it('senza email nella scheda del cliente: 422 email_cliente_mancante, avviso senza dati, nessuno stato', async () => {
    const m = await monta();
    await approvata(m);
    await m.finto.impostaCampo('cli-rossi', 'cc-email', '');
    const r = await invia(m);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('email_cliente_mancante');
    expect(m.brevo.inviate).toEqual([]);
    expect(statiImpostati(m)).toEqual([]);
    const a = m.notif.lista.find((x) => x.codice === 'proforma_email_non_inviata')!;
    expect(a.dettagli).toMatchObject({ codice: 'email_cliente_mancante', task: 'p1' });
    await m.app.close();
  });

  it('email del cliente non valida: 422, nessuna email', async () => {
    const m = await monta();
    await approvata(m);
    await m.finto.impostaCampo('cli-rossi', 'cc-email', 'non-una-email');
    const r = await invia(m);
    expect(r.statusCode).toBe(422);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('Brevo non configurato (nessuna chiave): 409 email_non_configurata, niente rete, niente stato', async () => {
    const m = await monta({ brevo: 'nessuno' });
    await approvata(m);
    const r = await invia(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('email_non_configurata');
    expect(statiImpostati(m)).toEqual([]);
    await m.app.close();
  });

  it('mittente mancante: 409 mittente_mancante, nessuna email', async () => {
    const m = await monta({ brevo: 'senza_mittente' });
    await approvata(m);
    const r = await invia(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('mittente_mancante');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('errore di Brevo (servizio giù): 502, stato invariato, PDF e note restano in RAM e al secondo tentativo l’email parte una volta sola', async () => {
    const m = await monta();
    await approvata(m);
    await note(m, NOTA);
    m.brevo.fallisci('servizio_non_disponibile');
    const r = await invia(m);
    expect(r.statusCode).toBe(502);
    expect(r.json().codice).toBe('email_non_inviata');
    expect(statiImpostati(m)).toEqual([]);
    const voce = transitoProcesso.leggi<VocePf>(refVocePf(REF))!;
    expect(voce.pdf).toBeDefined();
    expect(voce.note).toBe(NOTA);
    expect(voce.inviata).toBeUndefined();
    expect(m.notif.lista.find((x) => x.codice === 'proforma_email_non_inviata')!.dettagli).toMatchObject({ codice: 'servizio_non_disponibile', task: 'p1' });
    expect((await invia(m)).statusCode).toBe(200);
    expect(m.brevo.inviate).toHaveLength(1);
    expect(m.brevo.inviate[0]!.html).toContain(NOTA);
    expect(statiImpostati(m)).toHaveLength(1);
    await m.app.close();
  });

  it('timeout o rete caduta verso Brevo: l’esito è incerto, il messaggio NON dice "non è partita" e manda a controllare il registro di Brevo; stato invariato, PDF e note in RAM', async () => {
    for (const codice of ['tempo_scaduto', 'non_raggiungibile'] as const) {
      await svuota();
      const m = await monta();
      await approvata(m);
      await note(m, NOTA);
      m.brevo.fallisci(codice);
      const r = await invia(m);
      expect(r.statusCode).toBe(502);
      const j = r.json();
      expect(j.codice).toBe('email_esito_incerto');
      expect(j.esito_incerto).toBe(true);
      expect(j.errore).toContain('potrebbe essere partita');
      expect(j.errore).toContain('registro dei transazionali su Brevo');
      expect(j.errore).not.toContain('non è partita');
      expect(m.brevo.inviate).toEqual([]);
      expect(statiImpostati(m)).toEqual([]);
      expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))!.note).toBe(NOTA);
      expect(m.notif.lista.find((x) => x.codice === 'proforma_email_non_inviata')!.dettagli).toMatchObject({ codice });
      await m.app.close();
    }
  });

  it('un errore certo di Brevo (servizio giù) continua a dire che l’email non è partita', async () => {
    const m = await monta();
    await approvata(m);
    m.brevo.fallisci('servizio_non_disponibile');
    const j = (await invia(m)).json();
    expect(j.codice).toBe('email_non_inviata');
    expect(j.errore).toContain('non è partita');
    await m.app.close();
  });

  it('le note si salvano sotto il lock del documento: con un altro lavoro in corso 409 documento_in_lavorazione, senza toccare la voce in RAM', async () => {
    const m = await monta();
    await approvata(m);
    const lock = await provaLockDocumento(pool, REF);
    const r = await note(m, NOTA);
    await lock!.rilascia();
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('documento_in_lavorazione');
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))!.note).toBeUndefined();
    expect((await note(m, NOTA)).statusCode).toBe(200);
    await m.app.close();
  });

  it('chiave di Brevo rifiutata: 422 (non si riprova da soli), nessuno stato', async () => {
    const m = await monta();
    await approvata(m);
    m.brevo.fallisci('chiave_errata');
    const r = await invia(m);
    expect(r.statusCode).toBe(422);
    expect(statiImpostati(m)).toEqual([]);
    await m.app.close();
  });

  it('totale del progetto cambiato dopo l’approvazione: 409 totale_cambiato, nessuna email', async () => {
    const m = await monta();
    await approvata(m);
    await m.finto.impostaCampo('p1', 'f-vpf', '2000');
    const r = await invia(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('totale_cambiato');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('l’email parte ma lo stato non si aggiorna: 502 stato_non_aggiornato con email_inviata; il clic dopo aggiorna solo lo stato e NON rimanda l’email', async () => {
    const m = await monta();
    await approvata(m);
    await note(m, NOTA);
    m.finto.faiFallire = (op) => (op === 'aggiorna' ? new ErroreClickUp(500, 'giù') : undefined);
    const r = await invia(m);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'stato_non_aggiornato', email_inviata: true });
    expect(m.brevo.inviate).toHaveLength(1);
    expect(statiImpostati(m)).toEqual([]);
    const voce = transitoProcesso.leggi<VocePf>(refVocePf(REF))!;
    expect(voce.inviata).toBe(true);
    expect(voce.note).toBeUndefined(); // le note servivano solo all'email: già cancellate
    expect(m.notif.lista.map((x) => x.codice)).toContain('proforma_email_stato_non_aggiornato');
    m.finto.faiFallire = undefined;
    const r2 = await invia(m);
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ gia_inviata: false, solo_stato: true });
    expect(m.brevo.inviate).toHaveLength(1); // nessuna seconda email
    expect(statiImpostati(m)).toHaveLength(1);
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))).toBeUndefined();
    await m.app.close();
  });

  it('ClickUp giù prima dell’invio: 502 e nessuna email', async () => {
    const m = await monta();
    await approvata(m);
    m.finto.giu = true;
    const r = await invia(m);
    expect(r.statusCode).toBe(502);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });
});

describe('nessun dato dei clienti fuori da ClickUp e dall’email', () => {
  it('dopo approvazione, note, guasti di Brevo e di ClickUp e invio: né DB, né log, né avvisi, né registro contengono nomi, email, importi, note o id del cliente', async () => {
    const { righe, logger } = logCatturato();
    const m = await monta({ logger });
    await approvata(m);
    await note(m, NOTA);
    m.brevo.fallisci('servizio_non_disponibile');
    await invia(m);
    await m.finto.impostaCampo('cli-rossi', 'cc-email', '');
    await invia(m);
    await m.finto.impostaCampo('cli-rossi', 'cc-email', 'mario@rossi.example');
    m.finto.faiFallire = (op) => (op === 'aggiorna' ? new ErroreClickUp(500, 'giù') : undefined);
    await invia(m);
    m.finto.faiFallire = undefined;
    await invia(m);
    expect(m.brevo.inviate).toHaveLength(1);
    const tutto = [await tuttoIlDb(), righe.join('\n'), JSON.stringify(m.notif.lista)].join('\n');
    for (const s of SENSIBILI) expect(tutto, s).not.toContain(s);
    const log = righe.join('\n');
    expect(log).toContain('proforma_inviata');
    expect(log).toContain('email_non_inviata');
    await m.app.close();
  });
});

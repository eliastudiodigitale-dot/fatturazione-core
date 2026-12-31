// Flusso proforme P3 (#103, #109, #110): Approva, Rifiuta e note al cliente dal portale. Postgres reale; ClickUp e Gotenberg finti. Dati FINTI.
// Un numero solo per progetto (anche con dieci clic insieme), ripresa con lo stesso numero dopo un guasto di ClickUp o Gotenberg, nessun numero se mancano
// relazioni, email o studio, il worker come ripiego senza doppioni, niente dati dei clienti nel DB, nei log, negli avvisi e nel registro.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';
import { contestoEmissione } from '../src/emissione.js';
import { creaGotenberg } from '../src/gotenberg.js';
import { provaLockDocumento } from '../src/lock-documento.js';
import { pdfPerInvio, refProforma, refVocePf, type DepsApprovazione, type VocePf } from '../src/proforma-approvazione.js';
import { transitoProcesso } from '../src/transito.js';
import { FONTI_INTERNE, giroWorker } from '../src/worker.js';
import { ClickUpFinto, STATI_DOCUMENTI, admin, cfgConListe, cfgTest, costruisci, logCatturato, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';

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
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: DOC,
  CLICKUP_LIST_ID_PROFORMA: DOC,
  CLICKUP_LIST_ID_CLIENTI: CLIENTI,
  PROFORME_FLUSSO_ATTIVO: 'true',
  BREVO_API_KEY: 'chiave-brevo-di-prova',
  EMAIL_MITTENTE: 'fatture@studio-prova.example',
};
const adesso = () => Math.floor(Date.now() / 1000);
/** Cookie di sessione firmato. `authTime`: undefined = login di 30 secondi fa; null = nessun auth_time; un numero = quell'istante. */
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string, authTime?: number | null) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: adesso() + 3600, ...(authTime === null ? {} : { auth_time: authTime ?? adesso() - 30 }) }, SEGRETO)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
});
const OWNER = cookie(['owner'], null, 'owner');
const OWNER_VECCHIO = cookie(['owner'], null, 'owner', adesso() - 3600);
const OWNER_SENZA_AUTH = cookie(['owner'], null, 'owner', null);
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');
const P = '/dashboard/api/proforme';

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI = (o: { senzaRel?: boolean } = {}): CampoLista[] => [
  campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
  campo('f-firm', 'Firmato per', 'currency'), campo('f-sc', 'Sconto appl.', 'currency'), campo('f-ex', 'Extra', 'currency'), campo('f-sp', 'spese', 'currency'),
  campo('f-inv', 'inviapf', 'date'), campo('f-mail', 'email lavoro', 'email'), campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('f-vpf', 'valorepf', 'formula'), campo('f-prev', 'Preventivo', 'currency'),
  ...(o.senzaRel ? [] : [campo('f-rel', 'rel-ft-pf', 'tasks')]),
];
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('c-az', 'Azienda', 'short_text'), campo('cc-piva', 'P.iva', 'short_text'), campo('cc-cf', 'C.F.', 'short_text'), campo('c-ind', 'Indirizzo', 'short_text'),
  campo('c-sdi', 'sdi', 'short_text'), campo('c-pec', 'pec', 'short_text'), campo('cc-tel', 'telefono', 'phone'), campo('c-cel', 'cellulare', 'phone'),
  campo('cc-email', 'email lavoro', 'email'), campo('cc-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
];
const CAMPI_DOC = (o: { senzaCliente?: boolean; senzaPub?: boolean } = {}): CampoLista[] => [
  campo('campo-chiave', 'Chiave documento', 'short_text'), campo('campo-anno', 'Anno', 'number'), campo('campo-nr-p', 'nr-proforma', 'number'),
  campo('campo-flag-p', 'pro-forma', 'checkbox'), campo('campo-tot-p', 't-proforma', 'currency'), campo('campo-data', 'd-documento', 'date'),
  campo('campo-ragione', 'ragione', 'short_text'), campo('campo-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('d-prog', 'progetto-rif', 'tasks'),
  ...(o.senzaCliente ? [] : [campo('d-cli', 'cliente-rif', 'tasks')]),
  ...(o.senzaPub ? [] : [campo('d-pub', 'pubtrackid-rif', 'short_text')]),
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

function scenario(o: { senzaRel?: boolean; senzaCliente?: boolean; senzaPub?: boolean } = {}) {
  const finto = new ClickUpFinto();
  finto.statiPerLista.set(DOC, STATI_DOCUMENTI);
  finto.campiPerLista.set(LISTA, CAMPI(o));
  finto.campiPerLista.set(CLIENTI, CAMPI_CLIENTI());
  finto.campiPerLista.set(DOC, CAMPI_DOC(o));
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
  finto.aggiungiCrm(LISTA, { id: 'altro', nome: 'Non pronto', campi: { 'f-pf': 'false', 'f-pub': 'c', 'f-firm': '300' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Studio Verdi' }] } });
  finto.aggiungiCrm(CLIENTI, {
    id: 'cli-rossi',
    nome: 'Mario Rossi',
    campi: { 'c-az': 'Mario Rossi Srl', 'cc-piva': '09876543217', 'c-ind': 'Via Rossi 7, Milano', 'c-sdi': 'ABCDEFG', 'c-pec': 'rossi@pec.example', 'cc-tel': '+39 02 111111', 'c-cel': 'CELL-DA-NON-MOSTRARE', 'cc-email': 'mario@rossi.example' },
  });
  finto.aggiungiCrm(CLIENTI, { id: 'cli-bianchi', nome: 'Bianchi', campi: { 'c-az': 'Bianchi SRL', 'cc-piva': '01234567897', 'c-ind': 'Via Bianchi 1' } });
  return finto;
}

/** Finto Gotenberg: registra gli HTML ricevuti, risponde con un PDF finto oppure con un guasto. */
function gotenbergFinto() {
  const st = { ok: true, pronto: true, html: [] as string[], url: [] as string[] };
  const fetchFn = (async (url: string, init: { body: FormData }) => {
    if (url.endsWith('/health')) return Response.json({ details: { chromium: { status: st.pronto ? 'up' : 'down' } } }, { status: st.pronto ? 200 : 503 });
    st.url.push(url);
    const file = init.body.get('files') as File;
    st.html.push(await file.text());
    if (!st.ok) return new Response('guasto', { status: 503 });
    return new Response(Buffer.from('%PDF-1.4 finto'), { status: 200 });
  }) as unknown as typeof fetch;
  return { st, fetchFn };
}

async function monta(o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; sbloccato?: boolean; pool?: pg.Pool; logger?: unknown; salvaStudio?: boolean } = {}) {
  if (o.salvaStudio !== false) await salvaStudio();
  const finto = o.clickup ?? scenario();
  const g = gotenbergFinto();
  const email = creaClienteEmailFinto();
  const r = await costruisci({ pool: o.pool ?? pool, cfg: cfgConListe({ ...ENV, ...o.env }, LISTE), clickup: finto, sbloccato: o.sbloccato, logger: o.logger, dashboard: { gotenbergFetch: g.fetchFn, email } });
  return { ...r, finto, g, email, cfg: cfgConListe({ ...ENV, ...o.env }, LISTE) };
}
type Montato = Awaited<ReturnType<typeof monta>>;
const approva = (m: Montato, id = 'p1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/approva`, headers, payload: {} });
const rifiuta = (m: Montato, id = 'p1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/rifiuta`, headers, payload: {} });
const riprova = (m: Montato, payload: object, id = 'p1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/riprova-email`, headers, payload });
const conNote = (m: Montato, note: string, id = 'p1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/approva`, headers, payload: { note } });
const documenti = async () => (await admin.query(`SELECT numero, anno, stato, clickup_task_id, totale::text AS totale FROM documenti ORDER BY id`)).rows;
const contatore = async () => (await admin.query(`SELECT ultimo FROM contatori`)).rows[0]?.ultimo;
const REF = refProforma('p1');
const campiDi = (finto: ClickUpFinto, taskId: string) => finto.campiImpostati.filter((x) => x.taskId === taskId);

/** Pool separato con un guasto simulato su certe query (per "audit non scrivibile" e "migrazione 007 mancante"). */
function poolConGuasto(quando: (testo: string) => Error | undefined): pg.Pool {
  const p2 = poolApp();
  return new Proxy(p2, {
    get(t, k) {
      if (k === 'connect') {
        return async () => {
          const c = await t.connect();
          const q = c.query.bind(c) as (...a: unknown[]) => unknown;
          (c as unknown as { query: unknown }).query = (...a: unknown[]) => {
            const e = typeof a[0] === 'string' ? quando(a[0]) : undefined;
            return e ? Promise.reject(e) : q(...a);
          };
          return c;
        };
      }
      const v = Reflect.get(t, k, t) as unknown;
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}
const chiudi = (p: pg.Pool) => (p as unknown as { end(): Promise<void> }).end();

async function tuttoIlDb(): Promise<string> {
  let s = '';
  for (const t of ['documenti', 'storico', 'eventi_ricevuti', 'audit_log', 'avvisi', 'impostazioni', 'contatori']) s += JSON.stringify((await admin.query(`SELECT * FROM ${t}`)).rows);
  return s;
}

describe('permessi e guardie', () => {
  it('senza sessione 401; amministrazione e assistenza 403 su approva, rifiuta e riprova email; senza CSRF 403; ClickUp mai toccato', async () => {
    const m = await monta();
    for (const az of ['approva', 'rifiuta']) {
      expect((await m.app.inject({ method: 'POST', url: `${P}/p1/${az}`, headers: { 'x-richiesta': 'portale' }, payload: {} })).statusCode).toBe(401);
      expect((await m.app.inject({ method: 'POST', url: `${P}/p1/${az}`, headers: { cookie: OWNER.cookie }, payload: {} })).statusCode).toBe(403); // niente intestazione CSRF
      for (const h of [AMM, ASS]) expect((await m.app.inject({ method: 'POST', url: `${P}/p1/${az}`, headers: h, payload: {} })).statusCode).toBe(403);
    }
    for (const h of [AMM, ASS]) {
      expect((await riprova(m, { ultimo: null }, 'p1', h)).statusCode).toBe(403);
      expect((await m.app.inject({ method: 'GET', url: `${P}/email-da-riprovare`, headers: h })).statusCode).toBe(403);
    }
    expect((await riprova(m, { ultimo: null }, 'p1', OWNER_VECCHIO)).statusCode).toBe(401);
    expect(m.finto.chiamate).toBe(0);
    expect(await documenti()).toEqual([]);
    expect(await contatore()).toBeUndefined();
    await m.app.close();
  });

  it('OTP più vecchio di 5 minuti (o senza auth_time): 401 otp_richiesto su approva e rifiuta, nessun numero né scrittura (#112, #110.3)', async () => {
    const m = await monta();
    // 10 minuti fa: con la vecchia finestra di 15 minuti sarebbe passato
    for (const h of [OWNER_VECCHIO, OWNER_SENZA_AUTH, cookie(['owner'], null, 'owner', adesso() - 600)]) {
      for (const f of [approva, rifiuta]) {
        const r = await f(m, 'p1', h);
        expect(r.statusCode).toBe(401);
        expect(r.json()).toMatchObject({ rifai_login: true, otp_richiesto: true, codice: 'otp_richiesto' });
      }
    }
    expect(m.finto.chiamate).toBe(0);
    expect(m.finto.campiImpostati).toEqual([]);
    expect(await contatore()).toBeUndefined();
    await m.app.close();
  });

  it('interruttore spento: 409 flusso_non_attivo senza leggere ClickUp; servizio bloccato: 503 senza numeri', async () => {
    const spento = await monta({ env: { PROFORME_FLUSSO_ATTIVO: 'false' } });
    for (const f of [approva, rifiuta]) {
      const r = await f(spento);
      expect(r.statusCode).toBe(409);
      expect(r.json().codice).toBe('flusso_non_attivo');
    }
    expect(spento.finto.chiamate).toBe(0);
    await spento.app.close();
    const bloccato = await monta({ sbloccato: false });
    const r = await approva(bloccato);
    expect(r.statusCode).toBe(503);
    expect(r.json().codice).toBe('servizio_bloccato');
    expect(bloccato.finto.chiamate).toBe(0);
    expect(await contatore()).toBeUndefined();
    await bloccato.app.close();
  });

  it('identificativo non valido: 400', async () => {
    const m = await monta();
    expect((await approva(m, 'a%20b')).statusCode).toBe(400);
    expect((await approva(m, 'x'.repeat(65))).statusCode).toBe(400);
    await m.app.close();
  });
});

describe('Approva', () => {
  it('scrive tipo-doc = proforma (#132) se il campo c\'è; se manca approva lo stesso con un avviso', async () => {
    const finto = scenario();
    finto.campiPerLista.set(DOC, [...CAMPI_DOC(), campo('campo-tipo-doc', 'tipo-doc', 'drop_down', ['proforma', 'fattura', 'nota-credito'])]);
    const m = await monta({ clickup: finto });
    const r = await approva(m);
    expect(r.statusCode, r.body).toBe(200);
    expect(finto.task.get(r.json().task_id)!.t!.campi.find((c) => c.id === 'campo-tipo-doc')?.value).toBe('o-proforma');
    expect(m.notif.lista.map((a) => a.codice)).not.toContain('documento_tipo_doc_non_scritto');
    await m.app.close();
    await svuota();
    const senza = await monta();
    const r2 = await approva(senza);
    expect(r2.statusCode, r2.body).toBe(200);
    expect(senza.finto.task.get(r2.json().task_id)!.t!.campi.some((c) => c.id === 'campo-tipo-doc')).toBe(false);
    expect(senza.notif.lista.map((a) => a.codice)).toContain('documento_tipo_doc_non_scritto');
    await senza.app.close();
  });

  it('riserva il numero, genera il PDF, crea la task con le relazioni, imposta pf-creata e toglie la casella per ultima; stato 1/anno', async () => {
    const m = await monta();
    const r = await approva(m);
    expect(r.statusCode).toBe(200);
    const e = r.json();
    expect(e).toMatchObject({ stato: 'creato', ripresa: false, gia_completa: false, pdf_pronto: false, email: { esito: 'inviata' } });
    const numero = `1/${e.anno}`;
    expect(e.numero).toBe(numero);
    // DB: un documento 'creato' con l'id della task, totale 970
    const d = await documenti();
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ numero: 1, stato: 'creato', clickup_task_id: e.task_id, totale: '970.00' });
    expect(await contatore()).toBe(1);
    // task del documento
    expect(m.finto.task.size).toBe(1);
    const t = m.finto.task.get(e.task_id)!;
    expect(t.lista).toBe(DOC);
    expect(t.t!.nome).toBe(`F-Render Villa Bianchi-${e.anno}`);
    expect(t.t!.stato).toBe('pf inviata'); // nasce già "Da pagare" (#219)
    expect(m.email.inviate).toHaveLength(1);
    const valore = (id: string) => t.t!.campi.find((c) => c.id === id)?.value;
    expect(valore('campo-chiave')).toBe(`proforma|${e.anno}|1`);
    expect(valore('campo-nr-p')).toBe(1);
    expect(valore('campo-tot-p')).toBe(970);
    expect(valore('campo-flag-p')).toBe(true);
    expect(valore('campo-ragione')).toBe('Mario Rossi Srl');
    expect(valore('campo-business')).toBe('o-visual');
    expect(valore('d-pub')).toBe('a'); // pubtrackid-rif presente: scritto
    // relazioni: documento -> progetto e cliente, progetto -> documento
    expect(m.finto.collegamenti).toEqual([
      { taskId: e.task_id, campoId: 'd-prog', target: 'p1' },
      { taskId: e.task_id, campoId: 'd-cli', target: 'cli-rossi' },
      { taskId: 'p1', campoId: 'f-rel', target: e.task_id },
    ]);
    // sul progetto: pf-creata vero, poi la casella proforma falsa, per ultima
    expect(campiDi(m.finto, 'p1')).toEqual([{ taskId: 'p1', campoId: 'f-pfc', valore: true }, { taskId: 'p1', campoId: 'f-pf', valore: false }]);
    // PDF: HTML definitivo (numero reale, non anteprima, senza note) a Gotenberg, mai su disco
    expect(m.g.st.html).toHaveLength(1);
    expect(m.g.st.url[0]).toBe('http://gotenberg:3000/forms/chromium/convert/html');
    expect(m.g.st.html[0]).toContain(`<span class="num">${numero.replace('/', ' / ')}</span>`);
    expect(m.g.st.html[0]).not.toContain('class="anteprima"');
    expect(m.g.st.html[0]).toContain('<div class="box"></div>'); // riquadro delle note vuoto: le note vanno solo nell'email (#109)
    // lo stesso PDF va in allegato all'email, poi sparisce dalla RAM
    expect(Buffer.from(m.email.inviate[0]!.allegati![0]!.base64, 'base64').toString()).toBe('%PDF-1.4 finto');
    expect(m.email.inviate[0]!.allegati![0]!.nome).toBe(`Mario_Rossi_Srl-PF1-${e.anno}.pdf`);
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))).toBeUndefined();
    expect(transitoProcesso.ha(REF)).toBe(false); // cliente e righe cancellati a fine procedura
    // registro: numero, anno, tipo; nessun nome
    const audit = (await admin.query(`SELECT chi, azione, oggetto, business, dettagli FROM audit_log WHERE azione = 'proforma.approvata'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ chi: 'owner', oggetto: REF, business: VISUAL, dettagli: { numero: 1, anno: e.anno, tipo: 'proforma' } });
    // il progetto non è più nell'elenco da approvare (cache invalidata dalle scritture)
    const elenco = (await m.app.inject({ method: 'GET', url: `${P}/da-approvare`, headers: OWNER })).json();
    expect(elenco.proforme.map((x: { task_id: string }) => x.task_id)).toEqual(['p2']);
    await m.app.close();
  });

  it('un secondo clic non fa niente: stesso numero, nessuna scrittura, nessun altro PDF', async () => {
    const m = await monta();
    const a = (await approva(m)).json();
    const scritture = m.finto.campiImpostati.length;
    const r = await approva(m);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ numero: a.numero, task_id: a.task_id, gia_completa: true });
    expect(m.finto.campiImpostati).toHaveLength(scritture);
    expect(m.finto.task.size).toBe(1);
    expect(m.finto.collegamenti).toHaveLength(3);
    expect(m.g.st.html).toHaveLength(1);
    expect(await contatore()).toBe(1);
    await m.app.close();
  });

  it('dieci Approva insieme: un solo numero, una sola task, un solo PDF', async () => {
    const m = await monta();
    const r = await Promise.all(Array.from({ length: 10 }, () => approva(m)));
    expect(r.map((x) => x.statusCode)).toEqual(Array(10).fill(200));
    expect(new Set(r.map((x) => x.json().numero)).size).toBe(1);
    expect(r.filter((x) => !x.json().gia_completa)).toHaveLength(1);
    expect(await documenti()).toHaveLength(1);
    expect(await contatore()).toBe(1);
    expect(m.finto.task.size).toBe(1);
    expect(m.g.st.html).toHaveLength(1);
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE azione = 'proforma.approvata'`)).rows[0].n).toBe(1);
    await m.app.close();
  });

  it('progetti diversi hanno numeri diversi e consecutivi', async () => {
    const finto = scenario();
    finto.aggiungiCrm(LISTA, { id: 'p3', nome: 'Terzo lavoro', campi: { 'f-pf': 'true', 'f-pub': 'd', 'f-firm': '800', 'f-vpf': '800', 'f-inv': String(new Date('2026-12-12T09:00:00Z').getTime()) }, relazioni: { 'f-cli': [{ id: 'cli-rossi', nome: 'Mario Rossi Srl' }] } });
    finto.aggiungiCrm(LISTA, { id: 's9', nome: 'Fase', parent: 'p3', stato: CHIUSA, campi: { 'f-firm': '100' } });
    const m = await monta({ clickup: finto });
    const a = (await approva(m, 'p1')).json();
    const rb = await approva(m, 'p3');
    if (rb.statusCode !== 200) throw new Error(rb.body);
    const b = rb.json();
    expect([a.numero.split('/')[0], b.numero.split('/')[0]]).toEqual(['1', '2']);
    expect(finto.task.size).toBe(2);
    await m.app.close();
  });

  it('pubtrackid-rif assente: si approva lo stesso, senza scriverlo', async () => {
    const m = await monta({ clickup: scenario({ senzaPub: true }) });
    const r = await approva(m);
    expect(r.statusCode).toBe(200);
    expect(m.finto.campiImpostati.some((x) => x.campoId === 'd-pub')).toBe(false);
    expect(m.finto.task.size).toBe(1);
    await m.app.close();
  });

  it('progetto non più da approvare (casella falsa) o fuori dalle liste: 409 / 404, nessun numero', async () => {
    const m = await monta();
    const a = await approva(m, 'altro');
    expect(a.statusCode).toBe(409);
    expect(a.json().codice).toBe('non_piu_da_approvare');
    const b = await approva(m, 'c1'); // una sottotask
    expect(b.statusCode).toBe(404);
    const c = await approva(m, 'inesistente');
    expect(c.statusCode).toBe(404);
    expect(await contatore()).toBeUndefined();
    await m.app.close();
  });
});

describe('nessun numero consumato prima della riserva', () => {
  it('relazione cliente-rif mancante nella lista dei documenti: 422 relazioni_mancanti, avviso, nessun numero né task', async () => {
    const m = await monta({ clickup: scenario({ senzaCliente: true }) });
    const r = await approva(m);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ codice: 'relazioni_mancanti', mancanti: ['cliente-rif'] });
    expect(m.notif.lista.map((a) => a.codice)).toContain('proforma_approvazione_bloccata');
    expect(await documenti()).toEqual([]);
    expect(await contatore()).toBeUndefined();
    expect(m.finto.task.size).toBe(0);
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('rel-ft-pf mancante nella lista dei progetti: 422, nessun numero', async () => {
    const m = await monta({ clickup: scenario({ senzaRel: true }) });
    const r = await approva(m);
    expect(r.statusCode).toBe(422);
    expect(r.json().mancanti).toEqual(['rel-ft-pf']);
    expect(await contatore()).toBeUndefined();
    await m.app.close();
  });

  it('relazione di tipo diverso (testo al posto di una relazione): trattata come mancante', async () => {
    const finto = scenario();
    finto.campiPerLista.set(DOC, CAMPI_DOC().map((c) => (c.name === 'progetto-rif' ? { ...c, type: 'short_text' } : c)));
    const m = await monta({ clickup: finto });
    const r = await approva(m);
    expect(r.statusCode).toBe(422);
    expect(r.json().mancanti).toEqual(['progetto-rif']);
    expect(await contatore()).toBeUndefined();
    await m.app.close();
  });

  it('dati dello studio incompleti: 409 studio_incompleto; email del cliente mancante: 422; nessun numero', async () => {
    const senzaStudio = await monta({ salvaStudio: false });
    const a = await approva(senzaStudio);
    expect(a.statusCode).toBe(409);
    expect(a.json().codice).toBe('studio_incompleto');
    await senzaStudio.app.close();

    const finto = scenario();
    finto.crm.set(CLIENTI, finto.crm.get(CLIENTI)!.map((t) => (t.id === 'cli-rossi' ? { ...t, campi: { ...t.campi, 'cc-email': '' } } : t)));
    const m = await monta({ clickup: finto });
    const b = await approva(m);
    expect(b.statusCode).toBe(422);
    expect(b.json().codice).toBe('email_cliente_mancante');
    expect(await contatore()).toBeUndefined();
    expect(finto.task.size).toBe(0);
    await m.app.close();
  });

  it('valorepf del progetto mancante: 422 e nessun numero (fail closed come l’anteprima)', async () => {
    const finto = scenario();
    finto.crm.set(LISTA, finto.crm.get(LISTA)!.map((t) => (t.id === 'p1' ? { ...t, campi: { ...t.campi, 'f-vpf': null } } : t)));
    const m = await monta({ clickup: finto });
    const r = await approva(m);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('valorepf_mancante');
    expect(await contatore()).toBeUndefined();
    await m.app.close();
  });

  it('registro operazioni non scrivibile: nessun numero (senza audit niente numero)', async () => {
    const p2 = poolConGuasto((q) => (/INSERT INTO audit_log/.test(q) ? Object.assign(new Error('guasto di prova'), { code: 'XX000' }) : undefined));
    const m = await monta({ pool: p2 });
    const r = await approva(m);
    expect(r.statusCode).toBe(500);
    expect(await documenti()).toEqual([]);
    expect(await contatore()).toBeUndefined();
    expect(m.finto.task.size).toBe(0);
    expect(m.g.st.html).toEqual([]);
    await m.app.close();
    await chiudi(p2);
  });

  it('migrazione 007 non applicata (42883 su riserva_numero): 503 migrazione_007_mancante con avviso, nessun numero', async () => {
    const p2 = poolConGuasto((q) => (/riserva_numero/.test(q) ? Object.assign(new Error('function riserva_numero(text, text, text, text, text, numeric) does not exist'), { code: '42883' }) : undefined));
    const m = await monta({ pool: p2 });
    const r = await approva(m);
    expect(r.statusCode).toBe(503);
    expect(r.json().codice).toBe('migrazione_007_mancante');
    expect(m.notif.lista.map((a) => a.codice)).toContain('proforma_migrazione_007_mancante');
    expect(await documenti()).toEqual([]);
    expect(await contatore()).toBeUndefined();
    expect(m.finto.task.size).toBe(0);
    await m.app.close();
    await chiudi(p2);
  });
});

describe('totale da valorepf e campi della numerazione (#192, #193)', () => {
  it('il servizio dei PDF non risponde prima della riserva: 502, nessun numero; poi si approva', async () => {
    const m = await monta();
    m.g.st.pronto = false;
    const r = await approva(m);
    expect(r.statusCode).toBe(502);
    expect(r.json().codice).toBe('pdf_non_disponibile');
    expect(await documenti()).toEqual([]);
    expect(await contatore()).toBeUndefined();
    expect(m.finto.task.size).toBe(0);
    m.g.st.pronto = true;
    expect((await approva(m)).statusCode).toBe(200);
    await m.app.close();
  });

  it('valorepf è il totale in PDF, DB e t-proforma, anche se le righe e la formula direbbero altro', async () => {
    const m = await monta();
    m.finto.crm.set(LISTA, m.finto.crm.get(LISTA)!.map((t) => (t.id === 'p1' ? { ...t, campi: { ...t.campi, 'f-vpf': '1234.567' } } : t)));
    expect((await approva(m)).statusCode).toBe(200);
    expect((await documenti())[0]!.totale).toBe('1234.57');
    expect([...m.finto.task.values()][0]!.t!.campi.find((c) => c.id === 'campo-tot-p')!.value).toBe(1234.57);
    expect(m.g.st.html[0]).toContain('1234,57');
    await m.app.close();
  });
  it('un campo della numerazione sparito dalla lista dei documenti: 422 e nessun numero', async () => {
    const m = await monta();
    m.finto.campiPerLista.set(DOC, CAMPI_DOC().filter((c) => c.id !== 'campo-nr-p'));
    const r = await approva(m);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('campi_numerazione_mancanti');
    expect(await documenti()).toEqual([]);
    await m.app.close();
  });
});

describe('guasti dopo la riserva: il numero resta e il clic successivo riprende', () => {
  it('ClickUp giù alla creazione della task: 502, documento riservato, casella ancora vera; poi riprende con lo stesso numero', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(503, 'giù') : undefined);
    const r = await approva(m);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'clickup_non_disponibile', numero_riservato: true });
    expect((await documenti()).map((d) => d.stato)).toEqual(['riservato']);
    expect(campiDi(m.finto, 'p1')).toEqual([]); // il progetto è ancora "da approvare"
    m.finto.faiFallire = undefined;
    const s = await approva(m);
    expect(s.statusCode).toBe(200);
    expect(s.json()).toMatchObject({ numero: `1/${s.json().anno}`, ripresa: true });
    expect(await contatore()).toBe(1);
    expect(m.finto.task.size).toBe(1);
    expect((await documenti()).map((d) => d.stato)).toEqual(['creato']);
    expect(campiDi(m.finto, 'p1').at(-1)).toEqual({ taskId: 'p1', campoId: 'f-pf', valore: false });
    await m.app.close();
  });

  it('ClickUp giù a metà (task creata, relazione no): la casella resta; il clic dopo riusa la task trovata per chiave, senza doppioni', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'collega' ? new ErroreClickUp(503, 'giù') : undefined);
    const r = await approva(m);
    expect(r.statusCode).toBe(502);
    expect(m.finto.task.size).toBe(1);
    expect(campiDi(m.finto, 'p1')).toEqual([]);
    m.finto.faiFallire = undefined;
    expect((await approva(m)).statusCode).toBe(200);
    expect(m.finto.task.size).toBe(1);
    expect(m.finto.collegamenti.filter((c) => c.campoId === 'f-rel')).toHaveLength(1);
    expect(await contatore()).toBe(1);
    await m.app.close();
  });

  it('scritture in parallelo: se un collegamento fallisce gli altri si aspettano, ma né «pf-creata» né la casella «proforma» si toccano', async () => {
    const m = await monta();
    m.finto.faiFallire = (op, a) => (op === 'collega' && a.campoId === 'f-rel' ? new ErroreClickUp(503, 'giù') : undefined);
    expect((await approva(m)).statusCode).toBe(502);
    expect(campiDi(m.finto, 'p1')).toEqual([]);
    expect((await documenti())[0]!.stato).toBe('riservato');
    m.finto.faiFallire = undefined;
    expect((await approva(m)).statusCode).toBe(200);
    // La casella proforma si toglie per ultima, dopo pf-creata.
    expect(campiDi(m.finto, 'p1').map((x) => [x.campoId, x.valore])).toEqual([['f-pfc', true], ['f-pf', false]]);
    expect(await contatore()).toBe(1);
    await m.app.close();
  });

  it('se «pf-creata» fallisce la casella «proforma» resta: il progetto non sparisce e il clic dopo riprende con lo stesso numero', async () => {
    const m = await monta();
    m.finto.faiFallire = (op, a) => (op === 'campo' && a.campoId === 'f-pfc' ? new ErroreClickUp(503, 'giù') : undefined);
    expect((await approva(m)).statusCode).toBe(502);
    expect(campiDi(m.finto, 'p1')).toEqual([]);
    await m.app.close();
  });

  it('nel log i tempi per passo di anteprima e Approva: solo fasi e conteggi, mai nomi, importi, email o id del cliente; dopo Approva la copia dell’anteprima è scartata', async () => {
    const { logger, righe } = logCatturato();
    const m = await monta({ logger });
    const anteprima = () => m.app.inject({ method: 'GET', url: `${P}/p1/anteprima`, headers: OWNER });
    const prima = transitoProcesso.dimensione;
    expect((await anteprima()).statusCode).toBe(200);
    expect(transitoProcesso.dimensione).toBe(prima + 1);
    expect((await anteprima()).statusCode).toBe(200);
    expect((await approva(m)).statusCode).toBe(200);
    expect(transitoProcesso.leggi(`anteprima|p1|owner`)).toBeUndefined();
    const tempi = righe.flatMap((r) => r.split('\n')).filter((r) => r.includes('"proforma_tempi"')).map((r) => JSON.parse(r) as Record<string, unknown>);
    expect(tempi.map((t) => [t.tipo, t.esito, t.memoria])).toEqual([['anteprima', 'ok', false], ['anteprima', 'ok', true], ['approva', 'ok', false]]);
    for (const t of tempi) for (const k of ['ms', 'richieste', 'attesa_ms', 'clickup_ms', 'gotenberg_ms', 'brevo_ms']) expect(typeof t[k], k).toBe('number');
    expect(Object.keys(tempi[2]!.fasi as object)).toEqual(expect.arrayContaining(['letture', 'numero', 'pdf', 'task', 'collegamenti', 'email']));
    for (const t of tempi) for (const s of SENSIBILI) expect(JSON.stringify(t), s).not.toContain(s);
    await m.app.close();
  });

  it('processo interrotto subito dopo la creazione della task (conferma persa): nessun doppione al clic successivo', async () => {
    const m = await monta();
    m.finto.crashDopoCreazione = true;
    const r = await approva(m);
    expect(r.statusCode).toBe(500);
    expect(m.finto.task.size).toBe(1);
    expect((await documenti())[0]!.stato).toBe('riservato');
    const s = await approva(m);
    expect(s.statusCode).toBe(200);
    expect(m.finto.task.size).toBe(1);
    expect(await contatore()).toBe(1);
    expect((await documenti())[0]).toMatchObject({ stato: 'creato', clickup_task_id: s.json().task_id });
    await m.app.close();
  });

  it('ClickUp rifiuta un valore (400): 422 clickup_ha_rifiutato con avviso, il numero resta', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(400, 'campo non valido') : undefined);
    const r = await approva(m);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ codice: 'clickup_ha_rifiutato', numero_riservato: true });
    expect(m.notif.lista.map((a) => a.codice)).toContain('clickup_documento_rifiutato');
    expect((await documenti()).map((d) => d.stato)).toEqual(['riservato']);
    await m.app.close();
  });

  it('Gotenberg giù: 502 pdf_non_generato con avviso, documento riservato senza task; poi riprende con lo stesso numero', async () => {
    const m = await monta();
    m.g.st.ok = false;
    const r = await approva(m);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'pdf_non_generato', numero_riservato: true });
    expect(m.notif.lista.map((a) => a.codice)).toContain('proforma_pdf_non_generato');
    expect((await documenti()).map((d) => d.stato)).toEqual(['riservato']);
    expect(m.finto.task.size).toBe(0);
    expect(campiDi(m.finto, 'p1')).toEqual([]);
    m.g.st.ok = true;
    const s = await approva(m);
    expect(s.statusCode).toBe(200);
    expect(s.json().ripresa).toBe(true);
    expect(await contatore()).toBe(1);
    expect(m.finto.task.size).toBe(1);
    await m.app.close();
  });

  it('il totale del progetto cambia dopo la riserva: 409 totale_cambiato, nessun altro numero', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(503, 'giù') : undefined);
    await approva(m);
    m.finto.faiFallire = undefined;
    m.finto.crm.set(LISTA, m.finto.crm.get(LISTA)!.map((t) => (t.id === 'p1' ? { ...t, campi: { ...t.campi, 'f-vpf': '980' } } : t)));
    const r = await approva(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('totale_cambiato');
    expect(await contatore()).toBe(1);
    await m.app.close();
  });
});

describe('worker come ripiego, senza doppioni', () => {
  const depsWorker = (m: Montato) => ({ pool, api: m.finto, cfg: m.cfg.clickup!, log: logMuto, notif: notificheFinte() });

  it('portale fermo dopo la riserva: il worker crea la task; il clic successivo la riusa e completa progetto e relazioni', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(503, 'giù') : undefined);
    await approva(m);
    m.finto.faiFallire = undefined;
    expect(await giroWorker(depsWorker(m), FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(m.finto.task.size).toBe(1);
    expect((await documenti())[0]!.stato).toBe('creato');
    const r = await approva(m);
    expect(r.statusCode).toBe(200);
    expect(m.finto.task.size).toBe(1); // nessun doppione
    expect(r.json().task_id).toBe([...m.finto.task.keys()][0]);
    expect(m.finto.collegamenti.some((c) => c.campoId === 'f-rel' && c.taskId === 'p1')).toBe(true);
    expect(campiDi(m.finto, 'p1').at(-1)).toEqual({ taskId: 'p1', campoId: 'f-pf', valore: false });
    expect(await contatore()).toBe(1);
    await m.app.close();
  });

  it('task creata dal portale ma stato non aggiornato: il worker la trova per chiave e non ne crea un’altra', async () => {
    const m = await monta();
    m.finto.crashDopoCreazione = true;
    await approva(m);
    expect(m.finto.task.size).toBe(1);
    expect(await giroWorker(depsWorker(m), FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(m.finto.task.size).toBe(1);
    expect((await documenti())[0]!.stato).toBe('creato');
    await m.app.close();
  });

  it('con il lock del documento preso il worker salta il giro, e Approva risponde 409 documento_in_lavorazione; liberato, il worker lavora', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(503, 'giù') : undefined);
    await approva(m);
    m.finto.faiFallire = undefined;
    const lock = await provaLockDocumento(pool, REF);
    expect(lock).toBeDefined();
    expect(await giroWorker(depsWorker(m), FONTI_INTERNE)).toEqual({ creati: 0 });
    const r = await approva(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('documento_in_lavorazione');
    expect(m.finto.task.size).toBe(0);
    await lock!.rilascia();
    expect(await giroWorker(depsWorker(m), FONTI_INTERNE)).toEqual({ creati: 1 });
    expect(m.finto.task.size).toBe(1);
    await m.app.close();
  });
});

describe('Rifiuta', () => {
  it('toglie solo la casella proforma: nessun numero, nessuna riga, nessuna task, registro senza dati', async () => {
    const m = await monta();
    const r = await rifiuta(m);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ rifiutata: true });
    expect(m.finto.campiImpostati).toEqual([{ taskId: 'p1', campoId: 'f-pf', valore: false }]);
    expect(m.finto.task.size).toBe(0);
    expect(m.finto.collegamenti).toEqual([]);
    expect(await documenti()).toEqual([]);
    expect(await contatore()).toBeUndefined();
    expect(m.g.st.html).toEqual([]);
    const audit = (await admin.query(`SELECT chi, oggetto, business, dettagli FROM audit_log WHERE azione = 'proforma.rifiutata'`)).rows;
    expect(audit).toEqual([{ chi: 'owner', oggetto: 'p1', business: VISUAL, dettagli: {} }]);
    const elenco = (await m.app.inject({ method: 'GET', url: `${P}/da-approvare`, headers: OWNER })).json();
    expect(elenco.proforme.map((x: { task_id: string }) => x.task_id)).toEqual(['p2']);
    await m.app.close();
  });

  it('ClickUp giù: 502, la casella resta e il progetto resta nell’elenco; nessun registro', async () => {
    const m = await monta();
    m.finto.giu = true;
    const r = await rifiuta(m);
    expect(r.statusCode).toBe(502);
    m.finto.giu = false;
    expect(m.finto.campiImpostati).toEqual([]);
    const elenco = (await m.app.inject({ method: 'GET', url: `${P}/da-approvare`, headers: OWNER })).json();
    expect(elenco.proforme.map((x: { task_id: string }) => x.task_id)).toContain('p1');
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE azione = 'proforma.rifiutata'`)).rows[0].n).toBe(0);
    await m.app.close();
  });

  it('dopo l’assegnazione del numero non si rifiuta (409 gia_approvata); un progetto non in elenco 409; una sottotask 404', async () => {
    const m = await monta();
    m.finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(503, 'giù') : undefined);
    await approva(m);
    m.finto.faiFallire = undefined;
    const r = await rifiuta(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('gia_approvata');
    expect(campiDi(m.finto, 'p1')).toEqual([]);
    expect((await rifiuta(m, 'altro')).statusCode).toBe(409);
    expect((await rifiuta(m, 'c1')).statusCode).toBe(404);
    await m.app.close();
  });
});

describe('note al cliente (solo in RAM, #109)', () => {
  it('con l’email partita: note nel corpo, mai nel PDF né nel DB, e poi tolte dalla RAM', async () => {
    const m = await monta();
    expect((await conNote(m, `${NOTA}\nsecondo rigo\tcon tabulazione`)).statusCode).toBe(200);
    expect(m.email.inviate).toHaveLength(1);
    expect(m.email.inviate[0]!.testo).toContain(NOTA);
    expect(m.g.st.html.join('')).not.toContain(NOTA);
    expect(await tuttoIlDb()).not.toContain(NOTA);
    expect(transitoProcesso.leggi<VocePf>(refVocePf(REF))).toBeUndefined();
    await m.app.close();
  });

  it('con l’email non partita le note restano in RAM cifrata col PDF, per "Riprova email"', async () => {
    const m = await monta();
    m.email.fallisci('rifiutata');
    const r = await conNote(m, NOTA);
    expect(r.statusCode).toBe(200);
    expect(r.json().email).toMatchObject({ esito: 'fallita' });
    transitoProcesso.togli(REF); // il worker toglie `<ref>`, non `<ref>|pf`
    const voce = transitoProcesso.leggi<VocePf>(refVocePf(REF))!;
    expect(voce.note).toBe(NOTA);
    expect(voce.pdf).toBeDefined();
    expect(await tuttoIlDb()).not.toContain(NOTA);
    expect((await riprova(m, { ultimo: r.json().email.ultimo })).json().email.esito).toBe('inviata');
    expect(m.email.inviate[0]!.testo).toContain(NOTA);
    await m.app.close();
  });

  it('troppo lunghe o con caratteri di controllo: 400 e nessun numero', async () => {
    const m = await monta();
    for (const t of ['x'.repeat(2001), 'ok\u0001no', 'ok\u2028no']) expect((await conNote(m, t)).statusCode).toBe(400);
    expect(await contatore()).toBeUndefined();
    expect((await conNote(m, 'x'.repeat(2000))).statusCode).toBe(200);
    await m.app.close();
  });
});

describe('PDF per l’invio (P4)', () => {
  it('con la voce in RAM usa quella; dopo un riavvio (voce persa) rigenera lo stesso documento da ClickUp, con le note vuote', async () => {
    const m = await monta();
    m.email.fallisci('rifiutata');
    await conNote(m, NOTA);
    const deps: DepsApprovazione = {
      portale: m.portale!,
      pool,
      cfg: m.cfg,
      notif: notificheFinte(),
      contesto: contestoEmissione(m.cfg, transitoProcesso),
      pdf: creaGotenberg({ url: m.cfg.proforme.gotenbergUrl, fetchFn: m.g.fetchFn }),
      log: logMuto,
    };
    const dalla = await pdfPerInvio(deps, 'p1');
    expect(dalla.note).toBe(NOTA);
    expect(dalla.pdf.toString()).toBe('%PDF-1.4 finto');
    expect(m.g.st.html).toHaveLength(1); // nessuna rigenerazione
    transitoProcesso.togli(refVocePf(REF));
    const rigenerato = await pdfPerInvio(deps, 'p1');
    expect(rigenerato.note).toBe('');
    expect(rigenerato.nomeFile).toBe(dalla.nomeFile);
    expect(m.g.st.html).toHaveLength(2);
    expect(m.g.st.html[1]).toBe(m.g.st.html[0]); // stesso numero e stessa data della riserva: HTML identico
    await m.app.close();
  });

  it('proforma non ancora approvata: 409 non_approvata', async () => {
    const m = await monta();
    const deps = { portale: m.portale!, pool, cfg: m.cfg, notif: notificheFinte(), contesto: contestoEmissione(m.cfg, transitoProcesso), pdf: creaGotenberg({ url: m.cfg.proforme.gotenbergUrl, fetchFn: m.g.fetchFn }), log: logMuto } as DepsApprovazione;
    await expect(pdfPerInvio(deps, 'p1')).rejects.toMatchObject({ codice: 409, extra: { codice: 'non_approvata' } });
    await m.app.close();
  });
});

describe('nessun dato dei clienti fuori da ClickUp', () => {
  it('dopo approvazione, note e un guasto: né DB, né log, né avvisi, né registro contengono nomi, email, importi o id del cliente', async () => {
    const { righe, logger } = logCatturato();
    const m = await monta({ logger });
    m.finto.faiFallire = (op) => (op === 'collega' ? new ErroreClickUp(503, 'giù') : undefined);
    await approva(m);
    m.finto.faiFallire = undefined;
    m.g.st.ok = false;
    await approva(m);
    m.g.st.ok = true;
    m.email.fallisci('rifiutata');
    await conNote(m, NOTA);
    await rifiuta(m, 'p2');
    const tutto = [await tuttoIlDb(), righe.join('\n'), JSON.stringify(m.notif.lista)].join('\n');
    for (const s of SENSIBILI) expect(tutto, s).not.toContain(s);
    expect(righe.join('\n')).toContain('proforma_approvata');
    await m.app.close();
  });
});

describe('impronta dell’anteprima tenuta dal servizio (#105)', () => {
  const anteprima = (m: Montato, headers: Record<string, string> = OWNER) => m.app.inject({ method: 'GET', url: `${P}/p1/anteprima`, headers });
  const cambiaIndirizzo = (m: Montato) => {
    m.finto.crm.get(CLIENTI)!.find((c) => c.id === 'cli-rossi')!.campi!['c-ind'] = 'Via Nuova 9, Milano';
  };

  it('Approva senza impronta dopo un’anteprima vista: vale quella vista da quell’utente per quel progetto', async () => {
    const m = await monta();
    expect((await anteprima(m)).statusCode).toBe(200);
    cambiaIndirizzo(m);
    const r = await approva(m);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('cambiata_dopo_anteprima');
    expect(await contatore()).toBeUndefined();
    // Chi non ha visto nessuna anteprima approva come prima (#224).
    const altro = await approva(m, 'p1', cookie(['owner'], null, 'owner-2'));
    expect(altro.statusCode, altro.body).toBe(200);
    await m.app.close();
  });

  it('scheda cliente cambiata entro i 4 minuti: anteprima dalla copia, Approva 409 senza numero, copia scartata e riapertura rigenerata', async () => {
    const m = await monta();
    expect((await anteprima(m)).body).toContain('Via Rossi 7');
    cambiaIndirizzo(m);
    const dallaCopia = await anteprima(m);
    expect(dallaCopia.body).toContain('Via Rossi 7');
    const { impronta } = (await m.app.inject({ method: 'GET', url: `${P}/p1/anteprima/avviso`, headers: OWNER })).json();
    const r = await m.app.inject({ method: 'POST', url: `${P}/p1/approva`, headers: OWNER, payload: { impronta } });
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('cambiata_dopo_anteprima');
    expect(await contatore()).toBeUndefined();
    expect(await documenti()).toEqual([]);
    const rigenerata = await anteprima(m);
    expect(rigenerata.body).toContain('Via Nuova 9');
    expect(rigenerata.body).not.toContain('Via Rossi 7');
    const ok = await approva(m);
    expect(ok.statusCode, ok.body).toBe(200);
    await m.app.close();
  });
});

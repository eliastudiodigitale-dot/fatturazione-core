// Annullo di una proforma approvata (#111.4, #122, #43, #9) e rifacimento con numero nuovo. Postgres reale; ClickUp e Gotenberg finti. Dati FINTI.
// Solo owner con OTP recente, motivo da elenco chiuso, nota breve; task ClickUp in "annullata" con commento; il progetto può essere riapprovato (Inviapf) con un
// ref nuovo e un numero nuovo; se ClickUp non risponde l'annullo nel DB resta e si può ripetere; nessun dato personale nel DB (oltre alla nota voluta), nei log, negli avvisi.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';
import { provaLockDocumento } from '../src/lock-documento.js';
import { CODICI_MOTIVO_ANNULLO, MOTIVI_ANNULLO } from '../src/proforma-annullo.js';
import { refProforma, refProformaVersione } from '../src/proforma-approvazione.js';
import { FATTURA_SDI } from '../src/ui/fattura-sdi.js';
import { AUTH, ClickUpFinto, STATI_DOCUMENTI, admin, bustaClickup, cfgConListe, cfgTest, costruisci, logCatturato, poolApp, svuota, conConfigurati } from './helpers.js';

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
  finto.campiPerLista.set(DOC, conConfigurati(CAMPI_DOC(o)));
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
const contatore = async () => (await admin.query(`SELECT ultimo FROM contatori`)).rows[0]?.ultimo;

const approva = (m: Montato, id = 'p1', headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: `${P}/${id}/approva`, headers, payload: {} });
const annulla = (m: Montato, ref: string, payload: unknown = { motivo: 'errore_importi' }, headers: Record<string, string> = OWNER) =>
  m.app.inject({ method: 'POST', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}/annulla`, headers, payload: payload as never });
const documenti = async () => (await admin.query(`SELECT ref, numero, anno, stato, clickup_task_id, note_annullo FROM documenti WHERE tipo = 'proforma' ORDER BY id`)).rows as { ref: string; numero: number; anno: number; stato: string; clickup_task_id: string | null; note_annullo: string | null }[];
const REF1 = refProforma('p1');
const inviapf = (m: Montato, id = 'p1') => m.finto.impostaCampo(id, 'f-pf', true);
const statoTask = (m: Montato, taskId: string) => m.finto.modifiche.get(taskId)?.stato?.nome;
const commenti = (m: Montato, taskId: string) => m.finto.commentiAggiunti.filter((c) => c.taskId === taskId).map((c) => c.testo);
const pfCreata = (m: Montato) => m.finto.campiImpostati.filter((x) => x.taskId === 'p1' && x.campoId === 'f-pfc').map((x) => x.valore);
const NOTA_ANN = 'NOTA-DI-ANNULLO-LIBERA';

async function tuttoIlDb(): Promise<string> {
  let s = '';
  for (const t of ['documenti', 'storico', 'eventi_ricevuti', 'audit_log', 'avvisi', 'impostazioni', 'contatori']) s += JSON.stringify((await admin.query(`SELECT * FROM ${t}`)).rows);
  return s;
}
/** Una proforma approvata (numero 1, task del documento creata). */
async function approvata(o: Parameters<typeof monta>[0] = {}) {
  const m = await monta(o);
  expect((await approva(m)).statusCode).toBe(200);
  const [d] = await documenti();
  return { m, d: d!, taskId: d!.clickup_task_id! };
}

describe('annullo: permessi, OTP e validazione', () => {
  it('amministrazione e assistenza 403; senza sessione 401; OTP scaduto o assente 401 otp_richiesto; nulla cambia e ClickUp non si tocca', async () => {
    const { m } = await approvata();
    const scritture = m.finto.chiamate;
    for (const h of [AMM, ASS]) expect((await annulla(m, REF1, { motivo: 'errore_importi' }, h)).statusCode).toBe(403);
    expect((await m.app.inject({ method: 'POST', url: `/dashboard/api/documenti/${encodeURIComponent(REF1)}/annulla`, headers: { 'x-richiesta': 'portale' }, payload: { motivo: 'altro' } })).statusCode).toBe(401);
    for (const h of [OWNER_VECCHIO, OWNER_SENZA_AUTH]) {
      const r = await annulla(m, REF1, { motivo: 'errore_importi' }, h);
      expect(r.statusCode).toBe(401);
      expect(r.json()).toMatchObject({ codice: 'otp_richiesto', otp_richiesto: true, rifai_login: true });
    }
    expect((await documenti())[0]!.stato).toBe('creato');
    expect(m.finto.chiamate).toBe(scritture);
  });

  it('motivo fuori elenco o mancante 400, nota oltre 200 caratteri o con a capo 400; campi in più 400; nulla cambia', async () => {
    const { m } = await approvata();
    for (const p of [{}, { motivo: 'errore di battitura' }, { motivo: 'altro', nota: 'x'.repeat(201) }, { motivo: 'altro', nota: 'a\nb' }, { motivo: 'altro', extra: 1 }]) {
      expect((await annulla(m, REF1, p)).statusCode, JSON.stringify(p)).toBe(400);
    }
    expect((await documenti())[0]!.stato).toBe('creato');
    expect(await annulla(m, REF1, { motivo: 'altro', nota: 'x'.repeat(200) }).then((r) => r.statusCode)).toBe(200);
  });

  it('una fattura non si annulla (409); una proforma già fatturata nemmeno; la proforma resta com\'era', async () => {
    const { m, d, taskId } = await approvata();
    await admin.query(`INSERT INTO documenti(ref, anno, tipo, numero, fonte, business, payload, totale, clickup_task_id) VALUES ('clickup|manuale|fattura', 2026, 'fattura', 5, 'clickup', $1, '{"rata":"unica"}', 1000, 'T-altra')`, [VISUAL]);
    const f = await annulla(m, 'clickup|manuale|fattura');
    expect(f.statusCode).toBe(409);
    expect(f.json().errore).toBe('le fatture si correggono con nota di credito');
    await admin.query(`INSERT INTO documenti(ref, anno, tipo, numero, fonte, business, payload, totale, clickup_task_id) VALUES ('clickup|manuale2|fattura', 2026, 'fattura', 6, 'clickup', $1, '{"rata":"unica"}', 1000, $2)`, [VISUAL, taskId]);
    const g = await annulla(m, d.ref);
    expect(g.statusCode).toBe(409);
    expect(g.json().errore).toBe('proforma già convertita in fattura');
    expect((await documenti())[0]!.stato).toBe('creato');
    expect(m.finto.aggiornamenti.filter((x) => x.taskId === taskId)).toEqual([]);
    expect(commenti(m, taskId)).toEqual([]);
  });

  it('i motivi del portale sono quelli del servizio', () => {
    const lista = [...FATTURA_SDI.matchAll(/\['([a-z_]+)','([^']+)'\]/g)].map((x) => [x[1], x[2]]);
    const nelPortale = lista.filter((x) => CODICI_MOTIVO_ANNULLO.includes(x[0]!));
    expect(nelPortale).toEqual(MOTIVI_ANNULLO.map((x) => [...x]));
  });
});

describe('annullo: DB, ClickUp, registro', () => {
  it('annulla: DB con codice e nota, task "annullata" con commento senza motivo, pf-creata tolta dal progetto, registro senza nota; il numero non torna libero', async () => {
    const { m, d, taskId } = await approvata();
    const r = await annulla(m, d.ref, { motivo: 'errore_importi', nota: NOTA_ANN });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ref: d.ref, stato: 'annullato', numero: 1, gia_annullata: false, clickup: 'ok' });
    expect(r.json().messaggio).toBeUndefined();
    expect((await documenti())[0]).toMatchObject({ stato: 'annullato', note_annullo: `errore_importi: ${NOTA_ANN}` });
    expect(statoTask(m, taskId)).toBe('annullata');
    const oggi = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
    expect(commenti(m, taskId)).toEqual([`Proforma 1/${d.anno} annullata il ${oggi}`]);
    expect(pfCreata(m).at(-1)).toBe(false);
    const audit = (await admin.query(`SELECT chi, ruolo, azione, oggetto, dettagli FROM audit_log WHERE azione = 'documento.annullato'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ chi: 'owner', ruolo: 'owner', oggetto: d.ref, dettagli: { numero: 1, tipo: 'proforma', motivo: 'errore_importi' } });
    expect(JSON.stringify(audit)).not.toContain(NOTA_ANN);
    expect(JSON.stringify(m.notif.lista)).not.toContain(NOTA_ANN);
    expect(commenti(m, taskId).join()).not.toMatch(/importi|errore|NOTA/);
  });

  it('doppio annullo: 200 "gia_annullata", il DB non si tocca, nessuno stato né commento doppio; due richieste insieme: una sola scrive', async () => {
    const { m, d, taskId } = await approvata();
    const [a, b] = await Promise.all([annulla(m, d.ref, { motivo: 'doppione' }), annulla(m, d.ref, { motivo: 'altro' })]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect([a.json().gia_annullata, b.json().gia_annullata].sort()).toEqual([false, true]);
    const c = await annulla(m, d.ref, { motivo: 'lavoro_annullato' });
    expect(c.statusCode).toBe(200);
    expect(c.json()).toMatchObject({ gia_annullata: true, clickup: 'ok' });
    expect((await documenti())[0]!.note_annullo).toMatch(/^(doppione|altro)$/);
    expect((await admin.query(`SELECT count(*)::int AS n FROM storico WHERE a_stato = 'annullato'`)).rows[0].n).toBe(1);
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE azione = 'documento.annullato'`)).rows[0].n).toBe(1);
    expect(m.finto.aggiornamenti.filter((x) => x.taskId === taskId)).toHaveLength(1);
    expect(commenti(m, taskId)).toHaveLength(1);
  });

  it('ClickUp che non scrive: l\'annullo nel DB resta, la risposta lo dice, avviso senza dati; ripetendo con ClickUp su si completa una volta sola', async () => {
    const { m, d, taskId } = await approvata();
    // La lettura riesce, la scrittura dello stato no (se non si legge la task l'annullo si rifiuta: vedi sotto).
    m.finto.faiFallire = (op, arg) => (op === 'aggiorna' && arg.taskId === taskId ? new ErroreClickUp(0, 'ClickUp giù') : undefined);
    const r = await annulla(m, d.ref, { motivo: 'cliente_sbagliato', nota: NOTA_ANN });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ stato: 'annullato', clickup: 'non_aggiornato', clickup_problemi: ['clickup_non_disponibile'] });
    expect(r.json().messaggio).toMatch(/annullata \(il numero non torna libero\).*Riprova ClickUp/);
    expect((await documenti())[0]!.stato).toBe('annullato');
    const av = m.notif.lista.filter((x) => x.codice === 'proforma_annullo_clickup_non_aggiornato');
    expect(av).toHaveLength(1);
    expect(JSON.stringify(av)).not.toMatch(/NOTA|Rossi|Bianchi|Villa/);
    m.finto.faiFallire = undefined;
    const bis = await annulla(m, d.ref, { motivo: 'altro' });
    expect(bis.json()).toMatchObject({ gia_annullata: true, clickup: 'ok' });
    expect(statoTask(m, taskId)).toBe('annullata');
    expect(commenti(m, taskId)).toHaveLength(1);
    expect(pfCreata(m).at(-1)).toBe(false);
    const ter = await annulla(m, d.ref, { motivo: 'altro' });
    expect(ter.json()).toMatchObject({ gia_annullata: true, clickup: 'ok' });
    expect(commenti(m, taskId)).toHaveLength(1); // il commento c'è già: nessun doppione
    expect(m.finto.aggiornamenti.filter((x) => x.taskId === taskId)).toHaveLength(1);
  });

  it('fattura già sulla task (nr-fattura, casella fattura o stato completato): 409, nessuna scrittura nel DB né in ClickUp', async () => {
    for (const fai of [
      (m: Montato, t: string) => m.finto.impostaCampo(t, 'campo-nr-f', 9),
      (m: Montato, t: string) => m.finto.impostaCampo(t, 'campo-flag-f', true),
      (m: Montato, t: string) => m.finto.aggiornaTask(t, { stato: 'completato' }),
      (m: Montato, t: string) => m.finto.aggiornaTask(t, { stato: 'complete' }),
    ]) {
      await svuota();
      const { m, d, taskId } = await approvata();
      await fai(m, taskId);
      const prima = [m.finto.campiImpostati.length, m.finto.aggiornamenti.length, m.finto.commentiAggiunti.length];
      const r = await annulla(m, d.ref);
      expect(r.statusCode).toBe(409);
      expect(r.json().codice).toBe('fattura_gia_in_clickup');
      expect((await documenti())[0]).toMatchObject({ stato: 'creato', note_annullo: null });
      expect([m.finto.campiImpostati.length, m.finto.aggiornamenti.length, m.finto.commentiAggiunti.length]).toEqual(prima);
      await m.app.close();
    }
  });

  it('nr-fattura 0 sulla task vale come vuoto: la proforma si annulla', async () => {
    const { m, d, taskId } = await approvata();
    await m.finto.impostaCampo(taskId, 'campo-nr-f', 0);
    expect((await annulla(m, d.ref)).statusCode).toBe(200);
    expect((await documenti())[0]).toMatchObject({ stato: 'annullato' });
    await m.app.close();
  });

  const annullaV1 = (m: Montato, ref: string, headers: Record<string, string> = AUTH.owner) =>
    m.app.inject({ method: 'POST', url: `/v1/documenti/${encodeURIComponent(ref)}/annulla`, headers, payload: { motivo: 'importo errato' } });

  it('/v1/documenti/:ref/annulla: stesso controllo del portale (409 con la fattura in ClickUp, 502 se la task non si legge), senza scritture in ClickUp', async () => {
    const { m, d, taskId } = await approvata();
    await m.finto.impostaCampo(taskId, 'campo-nr-f', 9);
    const r = await annullaV1(m, d.ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('fattura_gia_in_clickup');
    m.finto.giu = true;
    const r2 = await annullaV1(m, d.ref);
    expect(r2.statusCode).toBe(502);
    expect(r2.json().codice).toBe('clickup_non_disponibile');
    expect((await documenti())[0]).toMatchObject({ stato: 'creato', note_annullo: null });
    m.finto.giu = false;
    await m.finto.impostaCampo(taskId, 'campo-nr-f', '');
    const scritture = m.finto.aggiornamenti.length;
    expect((await annullaV1(m, d.ref)).statusCode).toBe(200);
    expect((await documenti())[0]).toMatchObject({ stato: 'annullato' });
    expect(m.finto.aggiornamenti.length).toBe(scritture);
    await m.app.close();
  });

  it('/v1 con il token n8n: una proforma non ancora in ClickUp si annulla anche con ClickUp giù, senza chiamarlo', async () => {
    const m = await monta();
    const creata = await m.app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: bustaClickup('n1', { tipo: 'proforma' }) });
    expect(creata.statusCode).toBe(200);
    m.finto.giu = true;
    const prima = m.finto.chiamate;
    const r = await annullaV1(m, creata.json().ref, AUTH.n8n);
    expect(r.statusCode).toBe(200);
    expect(r.json().stato).toBe('annullato');
    expect(m.finto.chiamate).toBe(prima);
    await m.app.close();
  });

  it.each([
    ['portale', (m: Montato, ref: string) => annulla(m, ref)],
    ['/v1', (m: Montato, ref: string) => annullaV1(m, ref)],
  ] as const)('task cancellata in ClickUp (404): si annulla lo stesso (%s)', async (via, fai) => {
    const { m, d, taskId } = await approvata();
    m.finto.task.delete(taskId);
    const r = await fai(m, d.ref);
    expect(r.statusCode, r.body).toBe(200);
    expect((await documenti())[0]).toMatchObject({ stato: 'annullato' });
    if (via === 'portale') expect(r.json()).toMatchObject({ clickup: 'non_aggiornato', clickup_problemi: ['task_non_trovata'] });
    await m.app.close();
  });

  it('"Riprova ClickUp" con la task cancellata: 200 con task_non_trovata, non 502', async () => {
    const { m, d, taskId } = await approvata();
    expect((await annulla(m, d.ref)).statusCode).toBe(200);
    m.finto.task.delete(taskId);
    const r = await annulla(m, d.ref);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ gia_annullata: true, clickup: 'non_aggiornato', clickup_problemi: ['task_non_trovata'] });
    await m.app.close();
  });

  it('campo nr-fattura doppio nella lista: 422 campi_fattura_mancanti e nulla cambia', async () => {
    const { m, d } = await approvata();
    const campiLista = m.finto.campiLista.bind(m.finto);
    m.finto.campiLista = async (lista) => [...(await campiLista(lista)), campo('altro-nr-f', 'nr-fattura', 'number'), campo('altro-nr-f2', 'nr-fattura', 'number')];
    const senzaId = await costruisci({ pool, cfg: cfgConListe({ ...ENV, CLICKUP_CAMPO_NUMERO_FATTURA_ID: '' }, LISTE), clickup: m.finto, sbloccato: true });
    const r = await annullaV1(senzaId as unknown as Montato, d.ref);
    expect(r.statusCode, r.body).toBe(422);
    expect(r.json()).toMatchObject({ codice: 'campi_fattura_mancanti', mancanti: ['nr-fattura'] });
    expect((await documenti())[0]).toMatchObject({ stato: 'creato', note_annullo: null });
    await senzaId.app.close();
    await m.app.close();
  });

  it('/v1 con il token n8n mentre il worker tiene il documento: aspetta il lock invece di rispondere 409', async () => {
    const m = await monta();
    const creata = await m.app.inject({ method: 'POST', url: '/v1/documenti', headers: AUTH.n8n, payload: bustaClickup('n2', { tipo: 'proforma' }) });
    const ref = creata.json().ref as string;
    // Come il worker: lock del DB senza la fila in-process.
    const occupa = async () => {
      const lock = (await provaLockDocumento(pool, ref))!;
      return () => void lock.rilascia();
    };
    let libera = await occupa();
    expect((await annullaV1(m, ref)).statusCode).toBe(409); // l'owner riprova da sé
    setTimeout(libera, 700);
    const r = await annullaV1(m, ref, AUTH.n8n);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().stato).toBe('annullato');
    await m.app.close();
  });

  it('task che non si legge: 502 e nulla cambia', async () => {
    const { m, d } = await approvata();
    m.finto.giu = true;
    const r = await annulla(m, d.ref);
    expect(r.statusCode).toBe(502);
    expect(r.json().codice).toBe('clickup_non_disponibile');
    expect((await documenti())[0]).toMatchObject({ stato: 'creato', note_annullo: null });
  });

  it('"Riprova ClickUp" non scrive "annullata" sopra una task che nel frattempo ha una fattura', async () => {
    const { m, d, taskId } = await approvata();
    expect((await annulla(m, d.ref)).statusCode).toBe(200);
    await m.finto.impostaCampo(taskId, 'campo-nr-f', 9);
    await m.finto.aggiornaTask(taskId, { stato: 'completato' });
    expect((await annulla(m, d.ref)).statusCode).toBe(409);
    expect(statoTask(m, taskId)).toBe('completato');
  });

  it('stato "annullata" non esiste in ClickUp (400): annullo nel DB, commento scritto, problema stato_annullata_mancante e avviso', async () => {
    const { m, d, taskId } = await approvata();
    m.finto.faiFallire = (op, arg) => (op === 'aggiorna' && arg.taskId === taskId ? new ErroreClickUp(400, 'status not found') : undefined);
    const r = await annulla(m, d.ref);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ clickup: 'non_aggiornato', clickup_problemi: ['stato_annullata_mancante'] });
    expect(r.json().messaggio).toContain('"annullata"');
    expect(commenti(m, taskId)).toHaveLength(1);
    expect(m.notif.lista.map((x) => x.codice)).toContain('proforma_annullo_clickup_non_aggiornato');
    m.finto.faiFallire = undefined; // Elia crea lo stato, poi riprova
    expect((await annulla(m, d.ref)).json()).toMatchObject({ gia_annullata: true, clickup: 'ok' });
    expect(statoTask(m, taskId)).toBe('annullata');
    expect(commenti(m, taskId)).toHaveLength(1);
  });

  it('senza ClickUp configurato si annulla nel DB: clickup non_applicabile', async () => {
    const m = await monta();
    expect((await approva(m)).statusCode).toBe(200);
    const sm = await costruisci({ pool, cfg: cfgConListe(ENV, LISTE), sbloccato: true });
    const [d] = await documenti();
    const r = await annulla(sm as unknown as Montato, d!.ref);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ stato: 'annullato', clickup: 'non_applicabile' });
  });
});

describe('rifare la proforma dopo l\'annullo (#122, #43)', () => {
  it('dopo l\'annullo il progetto non è da approvare; rimettendo Inviapf si approva con numero nuovo, ref |v2, task nuova; la vecchia resta annullata', async () => {
    const { m, d, taskId } = await approvata();
    expect((await annulla(m, d.ref, { motivo: 'errore_importi' })).statusCode).toBe(200);
    // finché non si rimette Inviapf non c'è niente da approvare, e nessun numero si consuma
    const no = await approva(m);
    expect(no.statusCode).toBe(409);
    expect(no.json().codice).toBe('non_piu_da_approvare');
    expect(await contatore()).toBe(1);
    await inviapf(m);
    const r = await approva(m);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ numero: `2/${d.anno}`, ripresa: false });
    const righe = await documenti();
    expect(righe.map((x) => [x.ref, x.numero, x.stato])).toEqual([[REF1, 1, 'annullato'], [refProformaVersione('p1', 2), 2, 'creato']]);
    expect(righe[1]!.clickup_task_id).not.toBe(taskId);
    expect(statoTask(m, taskId)).toBe('annullata'); // la task annullata non si tocca più
    // la chiave ClickUp della nuova task è quella del numero nuovo (#16)
    expect(m.finto.task.get(righe[1]!.clickup_task_id!)?.chiave).toBe(`proforma|${d.anno}|2`);
    // un clic ripetuto riprende lo stesso numero
    expect((await approva(m)).json()).toMatchObject({ numero: `2/${d.anno}`, gia_completa: true });
    expect(await contatore()).toBe(2);
  });

  it('invio e "email da riprovare" lavorano sulla versione corrente; la proforma annullata non compare', async () => {
    const { m, d } = await approvata();
    await annulla(m, d.ref);
    await inviapf(m);
    m.email.fallisci('rifiutata');
    expect((await approva(m)).statusCode).toBe(200);
    const l = await m.app.inject({ method: 'GET', url: `${P}/email-da-riprovare`, headers: OWNER });
    expect(l.statusCode).toBe(200);
    const doc = l.json().documenti as { task_id: string; numero: string; esito: string }[];
    expect(doc.map((x) => [x.task_id, x.numero, x.esito])).toEqual([['p1', `2/${d.anno}`, 'fallita']]);
  });

  it('più rifacimenti di fila: v2 annullata, poi v3 con il numero seguente; i numeri annullati non si riusano mai (#43, #9)', async () => {
    const { m, d } = await approvata();
    await annulla(m, d.ref);
    await inviapf(m);
    await approva(m);
    expect((await annulla(m, refProformaVersione('p1', 2), { motivo: 'cliente_sbagliato' })).statusCode).toBe(200);
    await inviapf(m);
    const r = await approva(m);
    expect(r.statusCode).toBe(200);
    expect(r.json().numero).toBe(`3/${d.anno}`);
    expect((await documenti()).map((x) => [x.ref, x.numero, x.stato])).toEqual([[REF1, 1, 'annullato'], [refProformaVersione('p1', 2), 2, 'annullato'], [refProformaVersione('p1', 3), 3, 'creato']]);
    // il progetto è di nuovo approvato: a questo punto annullare la v3 riapre il ciclo
    expect((await annulla(m, refProformaVersione('p1', 3))).statusCode).toBe(200);
    expect(pfCreata(m).at(-1)).toBe(false);
  });

  it('ripetere l\'annullo (Riprova ClickUp) su una versione vecchia non tocca pf-creata del progetto già riapprovato', async () => {
    const { m, d } = await approvata();
    await annulla(m, d.ref);
    await inviapf(m);
    expect((await approva(m)).statusCode).toBe(200); // v2 approvata: pf-creata vera
    const prima = pfCreata(m).length;
    const r = await annulla(m, d.ref); // ripetizione su v1
    expect(r.json()).toMatchObject({ gia_annullata: true, clickup: 'ok' });
    expect(pfCreata(m)).toHaveLength(prima); // nessuna scrittura su pf-creata
    expect(pfCreata(m).at(-1)).toBe(true);
    expect((await documenti()).map((x) => x.stato)).toEqual(['annullato', 'creato']);
  });

  it('rifiuta dopo un annullo: la casella proforma si toglie e nessun numero si consuma', async () => {
    const { m, d } = await approvata();
    await annulla(m, d.ref);
    await inviapf(m);
    const r = await m.app.inject({ method: 'POST', url: `${P}/p1/rifiuta`, headers: OWNER, payload: {} });
    expect(r.statusCode).toBe(200);
    expect(await contatore()).toBe(1);
  });
});

describe('nessun dato personale', () => {
  it('DB, registro, avvisi, commenti e log senza nomi, email, P.IVA o righe del cliente (la nota sta solo in note_annullo)', async () => {
    const { righe, logger } = logCatturato();
    const { m, d, taskId } = await approvata({ logger });
    await annulla(m, d.ref, { motivo: 'altro', nota: NOTA_ANN });
    m.finto.giu = true;
    await annulla(m, d.ref);
    m.finto.giu = false;
    await inviapf(m);
    await approva(m);
    const tutto = [await tuttoIlDb(), righe.join('\n'), JSON.stringify(m.notif.lista), commenti(m, taskId).join('\n')].join('\n');
    for (const s of SENSIBILI) expect(tutto, s).not.toContain(s);
    // la nota non è nel registro, negli avvisi, nei commenti né nei log: solo in note_annullo
    expect(righe.join('\n')).not.toContain(NOTA_ANN);
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE dettagli::text LIKE $1`, [`%${NOTA_ANN}%`])).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti WHERE note_annullo LIKE $1`, [`%${NOTA_ANN}%`])).rows[0].n).toBe(1);
  });
});

describe('interfaccia', () => {
  /** Estrae una funzione del modulo UI (fino alla riga `}` di chiusura) per provarla fuori dal browser. */
  const estrai = (src: string, nome: string): string => {
    const i = src.indexOf(`function ${nome}(`);
    expect(i, nome).toBeGreaterThanOrEqual(0);
    return src.slice(i, src.indexOf('\n}\n', i) + 2);
  };

  it('il portale include il blocco Annulla proforma, la finestra con motivi e nota, senza apici inversi né stili in linea', async () => {
    const { _perTest } = await import('../src/dashboard-ui.js');
    for (const nome of ['sdi_annullo', 'sdi_annulla', 'sdi_annulloTesto']) expect(_perTest.SCRIPT, nome).toContain(`function ${nome}(`);
    expect(FATTURA_SDI).not.toContain('`');
    expect(FATTURA_SDI).not.toMatch(/\$\{/);
    expect(FATTURA_SDI).not.toMatch(/style\s*[:=]/);
    const A = FATTURA_SDI.slice(FATTURA_SDI.indexOf('function sdi_annulla('), FATTURA_SDI.indexOf('function sdi_annullo('));
    expect(A).toContain("'/documenti/'+enc(d.ref)+'/annulla'");
    expect(A).toContain('Niente nomi né dati dei clienti'); // avviso accanto alla nota
    expect(A).toContain('maxlength:String(ANN_NOTA_MAX)');
    expect(A).toContain('Niente nomi né dati dei clienti');
    expect(FATTURA_SDI).toContain('var ANN_NOTA_MAX=200;');
    expect(A).toContain("role:'alert'"); // errori nella regione alert
    expect(A).toContain("role:'status'"); // avanzamento
    expect(A).toContain('e.dati.rifai_login'); // 401 otp_richiesto / rifai_login: si chiude e si riautentica come negli altri pulsanti
    expect(A).toContain('corso=true;ok.disabled=true'); // un solo invio alla volta
    expect(A).toContain("r.clickup==='non_aggiornato'"); // l'avviso di ClickUp non aggiornato resta nella finestra
    expect(A).toContain("'aria-describedby'");
    // il pulsante porta il numero nel nome accessibile e indica che apre una finestra
    const B = estrai(FATTURA_SDI, 'sdi_annullo');
    expect(B).toContain("'aria-label':'Annulla proforma '+d.numero+'/'+d.anno");
    expect(B).toContain("'aria-haspopup':'dialog'");
    // il dettaglio del documento lo mostra, e il motivo si legge come etichetta
    const { _perTest: p2 } = await import('../src/dashboard-ui.js');
    expect(p2.SCRIPT).toContain('sdi_annullo(d),');
    expect(p2.SCRIPT).toContain("['Annullo',sdi_annulloTesto(d.note_annullo)]");
  });

  it('il blocco si vede solo all\'owner, su una proforma approvata senza fattura (o annullata con task per riprovare ClickUp)', () => {
    const E = (tag: string, a: unknown, k?: unknown) => ({ tag, a, k });
    const f = new Function('puo', 'E', 'sdi_annulla', `${estrai(FATTURA_SDI, 'sdi_annullabile')}\n${estrai(FATTURA_SDI, 'sdi_annullo')}\nreturn sdi_annullo;`) as (puo: (n: string) => boolean, e: typeof E, a: unknown) => (d: unknown) => unknown;
    const owner = f((n) => n === 'proforme', E, () => undefined);
    const altro = f(() => false, E, () => undefined);
    const pf = { tipo: 'proforma', stato: 'creato', numero: 1, anno: 2026, clickup_task_id: 't1', fattura_collegata: null };
    expect(owner(pf)).not.toBeNull();
    expect(altro(pf)).toBeNull(); // amministrazione e assistenza non hanno il permesso
    expect(owner({ ...pf, tipo: 'fattura' })).toBeNull();
    expect(owner({ ...pf, fattura_collegata: { stato: 'riservato' } })).toBeNull();
    expect(owner({ ...pf, stato: 'riservato' })).toBeNull(); // non ancora approvata: niente da annullare da qui
    expect(owner({ ...pf, stato: 'annullato' })).not.toBeNull(); // "Riprova ClickUp"
    expect(owner({ ...pf, stato: 'annullato', clickup_task_id: null })).toBeNull();
    // presa da ClickUp e tornata in bozza: l'annullo resta disponibile
    expect(owner({ ...pf, fonte: 'storico', gruppo: 'bozza' })).not.toBeNull();
    expect(owner({ ...pf, fonte: 'storico', gruppo: null })).toBeNull();
  });

  it('il motivo salvato si legge come etichetta, con la nota; gli annulli vecchi (testo libero) restano com\'erano', () => {
    const f = new Function(`var ANN_MOTIVI=${JSON.stringify(MOTIVI_ANNULLO)};\n${estrai(FATTURA_SDI, 'sdi_annulloTesto')}\nreturn sdi_annulloTesto;`)() as (s: string) => string;
    expect(f('errore_importi')).toBe('Errore negli importi');
    expect(f('altro: cambio di piano')).toBe('Altro · cambio di piano');
    expect(f('errore di battitura')).toBe('errore di battitura');
    expect(f('')).toBe('');
  });
});

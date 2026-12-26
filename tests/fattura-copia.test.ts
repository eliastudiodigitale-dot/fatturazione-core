// Copia di cortesia della fattura dal portale (#111.3, #121, #130): "Invia copia di cortesia" con PDF caricato nella richiesta, Brevo finto. Postgres reale,
// ClickUp finto, dati FINTI. Il PDF resta solo in RAM (mai nel DB, nei log, negli avvisi o in ClickUp); invio-copia = vero solo dopo l'invio riuscito;
// una sola email anche con più clic insieme; già inviata = 409, si rimanda solo con conferma esplicita; nessun dato del cliente fuori da ClickUp e dall'email.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { cambiaStato, perRef, type Documento } from '../src/documenti.js';
import { _perTest } from '../src/dashboard-ui.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';
import { COPIA_PDF_MAX_BYTE } from '../src/fattura-copia.js';
import { provaLockDocumento } from '../src/lock-documento.js';
import { transitoProcesso } from '../src/transito.js';
import { ClickUpFinto, admin, cfgTest, costruisci, logCatturato, poolApp, riservaTest, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const VISUAL = '90158195857';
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
};
const BREVO = { BREVO_API_KEY: 'chiave-brevo-di-prova', EMAIL_MITTENTE: 'fatture@studio-prova.example', EMAIL_BCC_AMMINISTRAZIONE: 'amministrazione@studio-prova.example' };
const adesso = () => Math.floor(Date.now() / 1000);
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string, authTime?: number) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: adesso() + 3600, auth_time: authTime ?? adesso() - 30 }, SEGRETO)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
});
const OWNER = cookie(['owner'], null, 'owner');
const OWNER_OTP_SCADUTO = cookie(['owner'], null, 'owner', adesso() - 10 * 60);
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
const AMM_ALTRA = cookie(['amministrazione'], ['901510121735'], 'amm2');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI_DOC = (o: { senzaCopia?: boolean } = {}): CampoLista[] => [
  campo('campo-chiave', 'Chiave documento', 'short_text'),
  campo('campo-nr-f', 'nr-fattura', 'number'),
  campo('campo-flag-f', 'fattura', 'checkbox'),
  campo('campo-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('d-cli', 'cliente-rif', 'tasks'),
  ...(o.senzaCopia ? [] : [campo('d-copia', 'invio-copia', 'checkbox')]),
];
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('c-az', 'Azienda', 'short_text'), campo('cc-piva', 'P.iva', 'short_text'), campo('cc-cf', 'C.F.', 'short_text'), campo('c-ind', 'Indirizzo', 'short_text'),
  campo('c-sdi', 'sdi', 'short_text'), campo('c-pec', 'pec', 'short_text'), campo('cc-tel', 'telefono', 'phone'),
  campo('cc-email', 'email lavoro', 'email'), campo('cc-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
];

// Dati del cliente e il contenuto del PDF: non devono finire in DB, log, avvisi, registro.
const MARCATORE_PDF = 'CONTENUTO-RISERVATO-DEL-PDF';
const NOME_FILE_CARICATO = 'Fattura Mario Rossi originale.pdf';
const SENSIBILI = ['Mario Rossi Srl', 'Mario Rossi', 'Via Rossi 7', '09876543217', 'mario@rossi.example', 'cli-rossi', MARCATORE_PDF, Buffer.from(MARCATORE_PDF).toString('base64').slice(0, 20), NOME_FILE_CARICATO];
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
const pdfB64 = (extra = MARCATORE_PDF): string => Buffer.from(`%PDF-1.4\n${extra}\n%%EOF`).toString('base64');

interface Scenario {
  finto: ClickUpFinto;
  ref: string;
  doc: Documento;
}
/** Una fattura inviata allo SDI (stato 'inviato_sdi') con la sua task in "proforme e fatture", collegata al cliente. */
async function scenario(o: { stato?: 'creato' | 'inviato_sdi' | 'consegnato'; tipo?: 'fattura' | 'proforma'; senzaTask?: boolean; senzaCopia?: boolean; clienti?: { id: string; nome: string }[]; chiave?: (doc: Documento) => string; email?: string; id?: string } = {}): Promise<Scenario> {
  await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.dati', $1::jsonb) ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore`, [JSON.stringify(DATI_STUDIO)]);
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(DOC, CAMPI_DOC({ senzaCopia: o.senzaCopia }));
  finto.campiPerLista.set(CLIENTI, CAMPI_CLIENTI());
  finto.aggiungiCrm(CLIENTI, {
    id: 'cli-rossi',
    nome: 'Mario Rossi',
    campi: { 'c-az': 'Mario Rossi Srl', 'cc-piva': '09876543217', 'c-ind': 'Via Rossi 7, Milano', 'cc-email': o.email ?? 'mario@rossi.example' },
  });
  finto.aggiungiCrm(CLIENTI, { id: 'cli-altro', nome: 'Altro', campi: { 'c-az': 'Altro SRL', 'cc-piva': '01234567897', 'c-ind': 'Via Altro 1', 'cc-email': 'altro@example.test' } });
  const tipo = o.tipo ?? 'fattura';
  const ref = tipo === 'fattura' ? `dashboard|conv:${o.id ?? 'x1'}|fattura` : `dashboard|pf-${o.id ?? 'x1'}|proforma`;
  const doc0 = await riservaTest(pool, { ref, tipo, fonte: 'dashboard', business: VISUAL, payload: { righe: [{ descrizione: 'x', importo: 970 }] } });
  const taskId = `f-${o.id ?? 'x1'}`;
  const chiave = o.chiave ? o.chiave(doc0) : `${tipo}|${doc0.anno}|${doc0.numero}`;
  finto.aggiungiCrm(DOC, { id: taskId, nome: `F-${o.id ?? 'x1'}`, campi: { 'campo-chiave': chiave }, relazioni: { 'd-cli': o.clienti ?? [{ id: 'cli-rossi', nome: 'Mario Rossi Srl' }] } });
  const stato = o.stato ?? 'inviato_sdi';
  if (!o.senzaTask) await cambiaStato(pool, ref, 'creato', { clickupTaskId: taskId });
  else if (stato !== 'creato') await cambiaStato(pool, ref, 'creato');
  if (tipo === 'fattura' && (stato === 'inviato_sdi' || stato === 'consegnato')) await cambiaStato(pool, ref, 'inviato_sdi');
  if (tipo === 'fattura' && stato === 'consegnato') await cambiaStato(pool, ref, 'consegnato');
  return { finto, ref, doc: (await perRef(pool, ref))! };
}

async function monta(o: { finto: ClickUpFinto; brevo?: 'completo' | 'senza_mittente' | 'nessuno'; logger?: unknown }) {
  const brevo = creaClienteEmailFinto();
  const modo = o.brevo ?? 'completo';
  const variabili = { ...BASE_ENV, ...(modo === 'completo' ? BREVO : modo === 'senza_mittente' ? { BREVO_API_KEY: BREVO.BREVO_API_KEY } : {}) };
  const cfg = cfgTest(variabili);
  // Con "nessuno" il trasporto finto non si inietta: si prova il percorso vero (senza chiave: 409), che non apre nessuna connessione.
  const r = await costruisci({ pool, cfg, clickup: o.finto, logger: o.logger, dashboard: { ...(modo === 'nessuno' ? {} : { email: brevo }) } });
  return { ...r, finto: o.finto, brevo };
}
type Montato = Awaited<ReturnType<typeof monta>>;
const url = (ref: string) => `/dashboard/api/documenti/${encodeURIComponent(ref)}/copia-cortesia`;
const copia = (m: Montato, ref: string, payload: object = { pdf: pdfB64() }, headers: Record<string, string> = OWNER) => m.app.inject({ method: 'POST', url: url(ref), headers, payload });
const flagScritti = (m: Montato) => m.finto.campiImpostati.filter((x) => x.campoId === 'd-copia');
const taskId = (s: Scenario) => s.doc.clickup_task_id!;

async function tuttoIlDb(): Promise<string> {
  let s = '';
  for (const t of ['documenti', 'storico', 'eventi_ricevuti', 'audit_log', 'avvisi', 'impostazioni', 'contatori']) s += JSON.stringify((await admin.query(`SELECT * FROM ${t}`)).rows);
  return s;
}

describe('invio riuscito', () => {
  it('email al cliente con copia nascosta, PDF in allegato con nome generato, invio-copia = vero sulla task, registro con solo numero e anno', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    const r = await copia(m, s.ref, { pdf: pdfB64(), nome: NOME_FILE_CARICATO });
    // `nome` non è nello schema: il corpo con campi in più è rifiutato (il nome del file scelto da chi carica non entra mai)
    expect(r.statusCode).toBe(400);
    const ok = await copia(m, s.ref);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ numero: `${s.doc.numero}/${s.doc.anno}`, anno: s.doc.anno, forzata: false, solo_stato: false });
    expect(m.brevo.inviate).toHaveLength(1);
    const e = m.brevo.inviate[0]!;
    expect(e.a).toEqual([{ email: 'mario@rossi.example' }]);
    expect(e.bcc).toEqual([{ email: BREVO.EMAIL_BCC_AMMINISTRAZIONE }]);
    expect(e.mittente.email).toBe(BREVO.EMAIL_MITTENTE);
    expect(e.oggetto).toBe(`Copia di cortesia fattura ${s.doc.numero}/${s.doc.anno}`);
    expect(e.html).toContain('Buongiorno Mario Rossi Srl,');
    expect(e.html).toContain('con la presente inoltro copia di cortesia della fattura');
    expect(e.html).toContain('Studio Prova');
    expect(e.html).not.toMatch(/<img|https?:\/\//i);
    expect(e.allegati).toHaveLength(1);
    expect(e.allegati![0]!.nome).toBe(`Fattura_${s.doc.numero}_${s.doc.anno}.pdf`);
    expect(Buffer.from(e.allegati![0]!.base64, 'base64').toString()).toBe(`%PDF-1.4\n${MARCATORE_PDF}\n%%EOF`);
    // invio-copia = vero sulla task della fattura, e solo quel campo
    expect(flagScritti(m)).toEqual([{ taskId: taskId(s), campoId: 'd-copia', valore: true }]);
    expect(m.finto.campiImpostati).toHaveLength(1);
    // registro: solo numero, anno e tipo (mai nomi, indirizzi o il PDF); nessuna voce in RAM rimasta
    const audit = (await admin.query(`SELECT azione, oggetto, dettagli FROM audit_log WHERE azione = 'fattura.copia_inviata'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]!.dettagli).toEqual({ numero: s.doc.numero, anno: s.doc.anno, tipo: 'fattura' });
    expect(transitoProcesso.leggi(`${s.ref}|copia`)).toBeUndefined();
    // nessun allegato e nessuna scrittura in ClickUp oltre al campo (#130): niente commenti, stati, task nuove
    expect(m.finto.aggiornamenti).toEqual([]);
    expect(m.finto.commentiAggiunti).toEqual([]);
    expect([...m.finto.task.keys()]).toEqual([]);
    await m.app.close();
  });

  it('una fattura consegnata si può inviare come una inviata allo SDI; amministrazione della stessa attività sì', async () => {
    const s = await scenario({ stato: 'consegnato' });
    const m = await monta({ finto: s.finto });
    expect((await copia(m, s.ref, { pdf: pdfB64() }, AMM)).statusCode).toBe(200);
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });

  it('senza la copia nascosta configurata l’email parte lo stesso, senza bcc', async () => {
    const s = await scenario();
    const brevo = creaClienteEmailFinto();
    const cfg = cfgTest({ ...BASE_ENV, BREVO_API_KEY: BREVO.BREVO_API_KEY, EMAIL_MITTENTE: BREVO.EMAIL_MITTENTE });
    const r = await costruisci({ pool, cfg, clickup: s.finto, dashboard: { email: brevo } });
    expect((await r.app.inject({ method: 'POST', url: url(s.ref), headers: OWNER, payload: { pdf: pdfB64() } })).statusCode).toBe(200);
    expect(brevo.inviate[0]!.bcc).toBeUndefined();
    await r.app.close();
  });
});

describe('permessi e guardie', () => {
  it('senza sessione 401; senza CSRF 403; assistenza 403; altra attività 404; nessuna email né scrittura', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    expect((await m.app.inject({ method: 'POST', url: url(s.ref), headers: { 'x-richiesta': 'portale' }, payload: { pdf: pdfB64() } })).statusCode).toBe(401);
    expect((await m.app.inject({ method: 'POST', url: url(s.ref), headers: { cookie: OWNER.cookie }, payload: { pdf: pdfB64() } })).statusCode).toBe(403);
    expect((await copia(m, s.ref, { pdf: pdfB64() }, ASS)).statusCode).toBe(403);
    const altra = await copia(m, s.ref, { pdf: pdfB64() }, AMM_ALTRA);
    expect(altra.statusCode).toBe(404);
    expect(altra.json().codice).toBe('documento_non_trovato');
    expect(m.brevo.inviate).toEqual([]);
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });

  it('OTP scaduto (oltre 5 minuti): 401 otp_richiesto con rifai_login, nessuna email, nessun segno', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    const r = await copia(m, s.ref, { pdf: pdfB64() }, OWNER_OTP_SCADUTO);
    expect(r.statusCode).toBe(401);
    expect(r.json().rifai_login).toBe(true);
    expect(m.brevo.inviate).toEqual([]);
    expect(m.finto.campiImpostati).toEqual([]);
    await m.app.close();
  });
});

describe('il PDF', () => {
  it('non è un PDF (manca "%PDF-"), non è base64, manca: 400; nessuna email', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    for (const pdf of [Buffer.from('<html>non un pdf</html>').toString('base64'), 'non-base64!!!!', 'QUJD' /* "ABC" */]) {
      const r = await copia(m, s.ref, { pdf });
      expect(r.statusCode, pdf).toBe(400);
    }
    expect((await copia(m, s.ref, {})).statusCode).toBe(400);
    expect((await copia(m, s.ref, { pdf: pdfB64(), forza: 'si' })).statusCode).toBe(400);
    const r = await copia(m, s.ref, { pdf: Buffer.from('<html>non un pdf</html>').toString('base64') });
    expect(r.json().codice).toBe('pdf_non_valido');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('oltre 5 MB: 413 pdf_troppo_grande; oltre il limite del corpo: 413; esattamente 5 MB: passa', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    const grande = (byte: number): string => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(byte - 9, 0x20)]).toString('base64');
    const piu = await copia(m, s.ref, { pdf: grande(COPIA_PDF_MAX_BYTE + 1) });
    expect(piu.statusCode).toBe(413);
    expect(piu.json().codice).toBe('pdf_troppo_grande');
    const enorme = await copia(m, s.ref, { pdf: grande(6 * 1024 * 1024) });
    expect(enorme.statusCode).toBe(413);
    expect(m.brevo.inviate).toEqual([]);
    const esatto = await copia(m, s.ref, { pdf: grande(COPIA_PDF_MAX_BYTE) });
    expect(esatto.statusCode).toBe(200);
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });
});

describe('quale documento', () => {
  it('una proforma è rifiutata (400 non_fattura); una fattura non ancora inviata allo SDI 409; senza task 409; ref inesistente 404', async () => {
    const p = await scenario({ tipo: 'proforma', id: 'pf1' });
    const m = await monta({ finto: p.finto });
    const r = await copia(m, p.ref);
    expect(r.statusCode).toBe(400);
    expect(r.json().codice).toBe('non_fattura');
    expect((await copia(m, 'dashboard|conv:non-esiste|fattura')).statusCode).toBe(404);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();

    const creata = await scenario({ stato: 'creato', id: 'f2' });
    const m2 = await monta({ finto: creata.finto });
    const r2 = await copia(m2, creata.ref);
    expect(r2.statusCode).toBe(409);
    expect(r2.json().codice).toBe('fattura_non_inviata');
    await m2.app.close();

    const senza = await scenario({ senzaTask: true, id: 'f3' });
    const m3 = await monta({ finto: senza.finto });
    const r3 = await copia(m3, senza.ref);
    expect(r3.statusCode).toBe(409);
    expect(r3.json().codice).toBe('task_mancante');
    expect(m3.brevo.inviate).toEqual([]);
    await m3.app.close();
  });

  it('la task non porta la chiave della fattura: 409, nessuna email (fail closed)', async () => {
    const s = await scenario({ chiave: () => 'fattura|2026|9999' });
    const m = await monta({ finto: s.finto });
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('task_non_corrisponde');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('task archiviata o non più in ClickUp: 409, nessuna email', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    s.finto.archiviate.add(taskId(s));
    expect((await copia(m, s.ref)).json().codice).toBe('task_non_valida');
    s.finto.crm.set(DOC, []);
    expect((await copia(m, s.ref)).json().codice).toBe('task_non_trovata');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });
});

describe('configurazione e dati mancanti (nessuna email, nessun segno)', () => {
  it('Brevo senza chiave: 409 email_non_configurata; senza mittente: 409 mittente_mancante', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto, brevo: 'nessuno' });
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('email_non_configurata');
    await m.app.close();
    const m2 = await monta({ finto: s.finto, brevo: 'senza_mittente' });
    const r2 = await copia(m2, s.ref);
    expect(r2.statusCode).toBe(409);
    expect(r2.json().codice).toBe('mittente_mancante');
    expect(m2.brevo.inviate).toEqual([]);
    expect(m2.finto.campiImpostati).toEqual([]);
    await m2.app.close();
  });

  it('manca il campo invio-copia nella lista: 422 campo_invio_copia_mancante e l’email NON parte (non si saprebbe segnarla)', async () => {
    const s = await scenario({ senzaCopia: true });
    const m = await monta({ finto: s.finto });
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ codice: 'campo_invio_copia_mancante', mancanti: ['invio-copia'] });
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });

  it('email del cliente mancante o non valida: 422 email_cliente_mancante, avviso senza dati, nessun segno; poi compilata, parte', async () => {
    const s = await scenario({ email: '' });
    const m = await monta({ finto: s.finto });
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('email_cliente_mancante');
    expect(m.brevo.inviate).toEqual([]);
    expect(flagScritti(m)).toEqual([]);
    expect(m.notif.lista.map((x) => x.codice)).toContain('fattura_copia_non_inviata');
    await s.finto.impostaCampo('cli-rossi', 'cc-email', 'non-un-indirizzo');
    expect((await copia(m, s.ref)).json().codice).toBe('email_cliente_mancante');
    await s.finto.impostaCampo('cli-rossi', 'cc-email', 'mario@rossi.example');
    expect((await copia(m, s.ref)).statusCode).toBe(200);
    await m.app.close();
  });

  it('nessun cliente collegato, o due clienti: 422 cliente_non_collegato', async () => {
    for (const clienti of [[], [{ id: 'cli-rossi', nome: 'Mario Rossi Srl' }, { id: 'cli-altro', nome: 'Altro SRL' }]]) {
      await svuota();
      const s = await scenario({ clienti });
      const m = await monta({ finto: s.finto });
      const r = await copia(m, s.ref);
      expect(r.statusCode).toBe(422);
      expect(r.json().codice).toBe('cliente_non_collegato');
      expect(m.brevo.inviate).toEqual([]);
      await m.app.close();
    }
  });

  it('dati dello studio senza ragione sociale: 422 email_non_costruibile, nessuna email', async () => {
    const s = await scenario();
    await admin.query(`UPDATE impostazioni SET valore = $1::jsonb WHERE chiave = 'studio.dati'`, [JSON.stringify({ ...DATI_STUDIO, ragione_sociale: '' })]);
    const m = await monta({ finto: s.finto });
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('email_non_costruibile');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });
});

describe('guasti di Brevo e di ClickUp', () => {
  it('Brevo non disponibile: 502 email_non_inviata e nessun segno; al secondo tentativo parte una sola email', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    m.brevo.fallisci('servizio_non_disponibile');
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(502);
    expect(r.json().codice).toBe('email_non_inviata');
    expect(flagScritti(m)).toEqual([]);
    expect(m.brevo.inviate).toEqual([]);
    expect((await copia(m, s.ref)).statusCode).toBe(200);
    expect(m.brevo.inviate).toHaveLength(1);
    expect(flagScritti(m)).toHaveLength(1);
    await m.app.close();
  });

  it('chiave di Brevo rifiutata: 422; indirizzo non accettato: 422 email_non_valida; nessun segno', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    m.brevo.fallisci('chiave_errata');
    expect((await copia(m, s.ref)).statusCode).toBe(422);
    m.brevo.fallisci('dati_non_validi');
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(422);
    expect(r.json().codice).toBe('email_non_valida');
    expect(r.json().errore).toBe('Brevo non ha accettato l’email: controlla l’indirizzo del cliente e la dimensione del PDF. L’email non è partita.');
    expect(flagScritti(m)).toEqual([]);
    await m.app.close();
  });

  it('esito incerto (Brevo non risponde in tempo): 502 email_esito_incerto con avviso, nessun segno', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    m.brevo.fallisci('tempo_scaduto');
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'email_esito_incerto', esito_incerto: true });
    expect(r.json().errore).toContain('registro dei transazionali');
    expect(flagScritti(m)).toEqual([]);
    expect(m.notif.lista.map((x) => x.codice)).toContain('fattura_copia_non_inviata');
    await m.app.close();
  });

  it('l’email parte ma il segno non si scrive: 502 stato_non_aggiornato; il clic dopo scrive solo il segno e NON rimanda l’email', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    m.finto.faiFallire = (op) => (op === 'campo' ? new ErroreClickUp(500, 'giù') : undefined);
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ codice: 'stato_non_aggiornato', email_inviata: true });
    expect(m.brevo.inviate).toHaveLength(1);
    expect(transitoProcesso.leggi(`${s.ref}|copia`)).toEqual({ inviata: true });
    expect(m.notif.lista.map((x) => x.codice)).toContain('fattura_copia_flag_non_scritto');
    m.finto.faiFallire = undefined;
    const r2 = await copia(m, s.ref);
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ solo_stato: true });
    expect(m.brevo.inviate).toHaveLength(1); // nessuna seconda email
    expect(flagScritti(m)).toHaveLength(1);
    expect(transitoProcesso.leggi(`${s.ref}|copia`)).toBeUndefined();
    // anche con la conferma esplicita non si rimanda finché il segno non c'è stato: già scritto, ora è "già inviata"
    expect((await copia(m, s.ref)).json().codice).toBe('copia_gia_inviata');
    await m.app.close();
  });

  it('ClickUp giù prima dell’invio: 502 e nessuna email', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    m.finto.giu = true;
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(502);
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });
});

describe('un solo invio, già inviata, reinvio forzato', () => {
  it('dieci clic insieme: una sola email, una sola scrittura del segno, gli altri 409 copia_gia_inviata', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    const risposte = await Promise.all(Array.from({ length: 10 }, () => copia(m, s.ref)));
    expect(risposte.filter((r) => r.statusCode === 200)).toHaveLength(1);
    const altre = risposte.filter((r) => r.statusCode !== 200);
    expect(altre).toHaveLength(9);
    for (const r of altre) expect(r.json().codice).toBe('copia_gia_inviata');
    expect(m.brevo.inviate).toHaveLength(1);
    expect(flagScritti(m)).toHaveLength(1);
    await m.app.close();
  });

  it('già inviata (invio-copia vero in ClickUp, anche messo a mano): 409 copia_gia_inviata e nessuna email; con forza si rimanda e il registro lo dice', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    await s.finto.impostaCampo(taskId(s), 'd-copia', true);
    const scrittureFinte = m.finto.campiImpostati.length;
    const r = await copia(m, s.ref);
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ codice: 'copia_gia_inviata', copia_gia_inviata: true });
    expect(m.brevo.inviate).toEqual([]);
    const f = await copia(m, s.ref, { pdf: pdfB64(), forza: true });
    expect(f.statusCode).toBe(200);
    expect(f.json()).toMatchObject({ forzata: true, solo_stato: false });
    expect(m.brevo.inviate).toHaveLength(1);
    expect(m.finto.campiImpostati).toHaveLength(scrittureFinte); // il segno c'era già: nessuna riscrittura
    const audit = (await admin.query(`SELECT dettagli FROM audit_log WHERE azione = 'fattura.copia_inviata'`)).rows;
    expect(audit.map((x) => x.dettagli)).toEqual([{ numero: s.doc.numero, anno: s.doc.anno, tipo: 'fattura', forzata: true }]);
    await m.app.close();
  });

  it('forza=true su una copia mai inviata non è un reinvio: parte una volta e non risulta forzata', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    const r = await copia(m, s.ref, { pdf: pdfB64(), forza: true });
    expect(r.statusCode).toBe(200);
    expect(r.json().forzata).toBe(false);
    expect(m.brevo.inviate).toHaveLength(1);
    await m.app.close();
  });

  it('con un altro lavoro in corso sul documento: 409 documento_in_lavorazione, nessuna email', async () => {
    const s = await scenario();
    const m = await monta({ finto: s.finto });
    const lock = await provaLockDocumento(pool, s.ref);
    const r = await copia(m, s.ref);
    await lock!.rilascia();
    expect(r.statusCode).toBe(409);
    expect(r.json().codice).toBe('documento_in_lavorazione');
    expect(m.brevo.inviate).toEqual([]);
    await m.app.close();
  });
});

describe('nessun dato dei clienti né PDF fuori da ClickUp e dall’email', () => {
  it('dopo invii, errori, guasti di Brevo e di ClickUp e reinvio: né DB, né log, né avvisi, né registro contengono nomi, email, il PDF o il nome del file caricato', async () => {
    const { righe, logger } = logCatturato();
    const s = await scenario();
    const m = await monta({ finto: s.finto, logger });
    await copia(m, s.ref, { pdf: Buffer.from(`<html>${MARCATORE_PDF}</html>`).toString('base64') }); // non è un PDF
    m.brevo.fallisci('servizio_non_disponibile');
    await copia(m, s.ref);
    m.brevo.fallisci('tempo_scaduto');
    await copia(m, s.ref);
    await s.finto.impostaCampo('cli-rossi', 'cc-email', '');
    await copia(m, s.ref);
    await s.finto.impostaCampo('cli-rossi', 'cc-email', 'mario@rossi.example');
    m.finto.faiFallire = (op) => (op === 'campo' ? new ErroreClickUp(500, 'giù') : undefined);
    await copia(m, s.ref);
    m.finto.faiFallire = undefined;
    await copia(m, s.ref);
    await copia(m, s.ref, { pdf: pdfB64(), forza: true });
    expect(m.brevo.inviate).toHaveLength(2);
    const tutto = [await tuttoIlDb(), righe.join('\n'), JSON.stringify(m.notif.lista)].join('\n');
    for (const x of SENSIBILI) expect(tutto, x).not.toContain(x);
    const log = righe.join('\n');
    expect(log).toContain('fattura_copia_inviata');
    expect(log).toContain('fattura_copia_non_inviata');
    // il PDF non è stato conservato nemmeno in RAM dopo l'uso
    expect(transitoProcesso.leggi(`${s.ref}|copia`)).toBeUndefined();
    await m.app.close();
  });
});

describe('portale (script): finestra "Invia copia di cortesia"', () => {
  const S = _perTest.SCRIPT;
  const finestra = S.slice(S.indexOf('function sdi_copia(d)'), S.indexOf('function sdi_copiaBlocco(d)'));
  it('il blocco compare nel dettaglio della fattura, con permesso fattureScrive e solo per fatture inviate allo SDI o consegnate con task', () => {
    expect(S).toContain('sdi_copiaBlocco(d),');
    const blocco = S.slice(S.indexOf('function sdi_copiaBlocco(d)'), S.indexOf('// ---------------------------------------------------------------- Pagina Proforme'));
    expect(blocco).toContain("d.tipo!=='fattura'");
    expect(blocco).toContain("d.stato!=='inviato_sdi'&&d.stato!=='consegnato'");
    expect(blocco).toContain('!d.clickup_task_id');
    expect(blocco).toContain("!puo('fattureScrive')");
  });
  it('input file solo PDF, limite di 5 MB, conferma esplicita per il reinvio, OTP scaduto = riautenticazione, pulsanti spenti durante l’invio', () => {
    expect(finestra).toContain("accept:'application/pdf,.pdf'");
    expect(finestra).toContain('file.size>COP_MAX');
    expect(S).toContain('var COP_MAX=5*1024*1024;');
    expect(finestra).toContain("'/copia-cortesia'");
    expect(finestra).toContain("codice==='copia_gia_inviata'");
    expect(finestra).toContain('Invia di nuovo');
    // L'OTP si chiede nel riquadro sopra la finestra (chiama, #188): la finestra con il file non si chiude.
    expect(finestra).toContain('if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}');
    expect(finestra).not.toContain('chiudiModale();fallita(e)');
    expect(finestra).toContain('ok.disabled=true;no.disabled=true;f.disabled=true;');
    expect(finestra).toContain("role:'alert'");
    expect(finestra).toContain("role:'status'");
  });
  it('il file non finisce in nessun archivio del browser e non si mostra il destinatario; la sintassi dello script regge', () => {
    for (const vietato of ['localStorage', 'sessionStorage', 'indexedDB', 'createObjectURL']) expect(finestra, vietato).not.toContain(vietato);
    expect(finestra).not.toMatch(/scheda_cliente|destinatario|mario/i);
    expect(() => new Function(S)).not.toThrow();
  });
});

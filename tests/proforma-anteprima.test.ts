// Flusso proforme P2 (#103, #105): anteprima GET /dashboard/api/proforme/:taskId/anteprima. HTML identico al PDF generato in RAM, letto da ClickUp al momento,
// solo owner, solo per i progetti dell'elenco da approvare, con intestazioni proprie; fail closed su dati dello studio, "Firmato per", valorepf e scheda cliente.
// Postgres reale (sessioni, impostazioni); ClickUp finto. Dati FINTI.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ErroreClickUp, type CampoLista, type TaskCrm } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { MAX_SOTTOTASK_LIVELLO2 } from '../src/proforma-righe.js';
import { CAMPI_STUDIO } from '../src/studio.js';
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
const CLIENTI = 'lista-clienti';
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: 'lista-doc',
  CLICKUP_LIST_ID_PROFORMA: 'lista-doc',
  CLICKUP_LIST_ID_CLIENTI: CLIENTI,
  PROFORME_FLUSSO_ATTIVO: 'true',
};
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const AMM = cookie(['amministrazione'], [VISUAL], 'amm');
const ASS = cookie(['assistenza'], [VISUAL], 'ass');
const URL = '/dashboard/api/proforme/da-approvare';
const ANT = (id: string) => `/dashboard/api/proforme/${id}/anteprima`;
const JSON_ = { accept: 'application/json' };

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI = (): CampoLista[] => [
  campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
  campo('f-firm', 'Firmato per', 'currency'), campo('f-sc', 'Sconto appl.', 'currency'), campo('f-ex', 'Extra', 'currency'), campo('f-sp', 'spese', 'currency'),
  campo('f-inv', 'inviapf', 'date'), campo('f-mail', 'email lavoro', 'email'), campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('f-vpf', 'valorepf', 'formula'), campo('f-prev', 'Preventivo', 'currency'),
];
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('c-az', 'Azienda', 'short_text'), campo('cc-piva', 'P.iva', 'short_text'), campo('cc-cf', 'C.F.', 'short_text'), campo('c-ind', 'Indirizzo', 'short_text'),
  campo('c-sdi', 'sdi', 'short_text'), campo('c-pec', 'pec', 'short_text'), campo('cc-tel', 'telefono', 'phone'), campo('c-cel', 'cellulare', 'phone'),
  campo('cc-email', 'email lavoro', 'email'), campo('cc-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
];
const CHIUSA = { nome: 'done', tipo: 'done' };

// Dati del cliente e del lavoro: nomi, importi e indirizzi che non devono finire in log, DB, avvisi, cache.
const SENSIBILI = ['Render Villa Bianchi', 'Mario Rossi Srl', 'Via Rossi 7', '09876543217', 'mario@rossi.example', 'CELL-DA-NON-MOSTRARE', 'Fase uno', 'Dettaglio A', 'cli-rossi', 'DESCRIZIONE-RISERVATA'];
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
const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('logo-finto')]).toString('base64')}`;

async function salvaStudio(dati: Record<string, string> = DATI_STUDIO, logo: string | null = PNG) {
  await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.dati', $1::jsonb) ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore`, [JSON.stringify(dati)]);
  if (logo) await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.logo', to_jsonb($1::text)) ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore`, [logo]);
}

function scenario() {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(LISTA, CAMPI());
  finto.campiPerLista.set(CLIENTI, CAMPI_CLIENTI());
  const t = (n: string) => String(new Date(n).getTime());
  finto.aggiungiCrm(LISTA, { id: 'p2', nome: 'Altro lavoro', campi: { 'f-pf': 'true', 'f-pub': 'b', 'f-firm': '500', 'f-vpf': '500', 'f-inv': t('2026-12-11T09:00:00Z') }, relazioni: { 'f-cli': [{ id: 'cli-bianchi', nome: 'Bianchi SRL' }] } });
  finto.aggiungiCrm(LISTA, {
    id: 'p1',
    nome: 'Render Villa Bianchi',
    descrizione: 'DESCRIZIONE-RISERVATA del progetto',
    campi: { 'f-pf': 'true', 'f-pub': 'a', 'f-firm': '1000', 'f-vpf': '970', 'f-sc': '100', 'f-ex': '50', 'f-sp': '20', 'f-prev': '900', 'f-inv': t('2026-12-10T09:00:00Z'), 'f-mail': 'mario@rossi.example' },
    relazioni: { 'f-cli': [{ id: 'cli-rossi', nome: 'Mario Rossi Srl' }] },
  });
  // sottotask: due chiuse (una con figli), una aperta
  finto.aggiungiCrm(LISTA, { id: 's1', nome: 'Fase uno <b>', descrizione: 'Prima fase\nsu due righe', parent: 'p1', stato: CHIUSA, campi: { 'f-firm': '300' } });
  finto.aggiungiCrm(LISTA, { id: 's2', nome: 'Fase aperta', parent: 'p1', campi: { 'f-firm': '999' } });
  finto.aggiungiCrm(LISTA, { id: 's3', nome: 'Fase tre', parent: 'p1', stato: CHIUSA, campi: { 'f-firm': '200,50' } });
  finto.aggiungiCrm(LISTA, { id: 'c1', nome: 'Dettaglio A', descrizione: 'riga <i>dettaglio</i>', parent: 's1', stato: CHIUSA, campi: { 'f-firm': '120' } });
  finto.aggiungiCrm(LISTA, { id: 'c2', nome: 'Dettaglio zero', parent: 's1', stato: CHIUSA, campi: { 'f-firm': '0' } });
  finto.aggiungiCrm(LISTA, { id: 'altro', nome: 'Non pronto', campi: { 'f-pf': 'false', 'f-pub': 'c', 'f-firm': '300' }, relazioni: { 'f-cli': [{ id: 'cli-x', nome: 'Studio Verdi' }] } });
  // schede cliente (lista CLIENTI)
  finto.aggiungiCrm(CLIENTI, {
    id: 'cli-rossi',
    nome: 'Mario Rossi',
    campi: { 'c-az': 'Mario Rossi Srl', 'cc-piva': '09876543217', 'c-ind': 'Via Rossi 7, Milano', 'c-sdi': 'ABCDEFG', 'c-pec': 'rossi@pec.example', 'cc-tel': '+39 02 111111', 'c-cel': 'CELL-DA-NON-MOSTRARE', 'cc-email': 'mario@rossi.example' },
  });
  finto.aggiungiCrm(CLIENTI, { id: 'cli-bianchi', nome: 'Bianchi', campi: { 'c-az': 'Bianchi SRL', 'cc-piva': '01234567897', 'c-ind': 'Via Bianchi 1' } });
  return finto;
}

const app = (o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; logger?: unknown } = {}) =>
  costruisci({ pool, cfg: cfgConListe({ ...ENV, ...o.env }, LISTE), clickup: o.clickup, logger: o.logger });
const ok = async (o: Parameters<typeof app>[0] = {}) => {
  await salvaStudio();
  return app(o);
};
/** Conta le letture di task singole (anteprima: progetto, sottotask, scheda cliente). */
function contaLetture(finto: ClickUpFinto): string[] {
  const lette: string[] = [];
  const originale = finto.leggiTask.bind(finto);
  finto.leggiTask = async (id: string) => {
    lette.push(id);
    return originale(id);
  };
  return lette;
}
const euroTest = (n: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2 }).format(n);
const modifica = (finto: ClickUpFinto, lista: string, id: string, f: (t: TaskCrm) => void) => f(finto.crm.get(lista)!.find((t) => t.id === id)!);
/** Cambia una task sostituendo l'oggetto (il finto restituisce gli stessi oggetti che la cache tiene: una modifica sul posto la vedrebbe anche la cache). */
const sostituisci = (finto: ClickUpFinto, lista: string, id: string, campi: Record<string, string | null>) =>
  finto.crm.set(lista, finto.crm.get(lista)!.map((t) => (t.id === id ? { ...t, campi: { ...t.campi, ...campi } } : t)));

describe('permessi', () => {
  it('senza sessione 401; amministrazione e assistenza 403 (solo owner), senza toccare ClickUp; owner 200', async () => {
    const finto = scenario();
    const { app: a } = await ok({ clickup: finto });
    expect((await a.inject({ method: 'GET', url: ANT('p1') })).statusCode).toBe(401);
    expect((await a.inject({ method: 'GET', url: ANT('p1'), headers: AMM })).statusCode).toBe(403);
    expect((await a.inject({ method: 'GET', url: ANT('p1'), headers: ASS })).statusCode).toBe(403);
    expect(finto.chiamate).toBe(0);
    expect((await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER })).statusCode).toBe(200);
    await a.close();
  });
  it('è una lettura senza effetti: nessuna scrittura su ClickUp né nel DB dei documenti', async () => {
    const finto = scenario();
    const { app: a } = await ok({ clickup: finto });
    await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(finto.aggiornamenti).toEqual([]);
    expect(finto.campiImpostati).toEqual([]);
    expect(finto.commentiAggiunti).toEqual([]);
    expect([...finto.task.keys()]).toEqual([]);
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti`)).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM contatori`)).rows[0].n).toBe(0); // nessun numero riservato
    await a.close();
  });
  it('identificativo non valido: 400', async () => {
    const { app: a } = await ok({ clickup: scenario() });
    expect((await a.inject({ method: 'GET', url: ANT('a%20b'), headers: OWNER })).statusCode).toBe(400);
    expect((await a.inject({ method: 'GET', url: ANT('x'.repeat(65)), headers: OWNER })).statusCode).toBe(400);
    await a.close();
  });
});

describe('documento', () => {
  it('HTML con studio, logo, cliente, righe a livelli e totali; il totale è valorepf, lo stesso dell’elenco', async () => {
    const finto = scenario();
    const { app: a } = await ok({ clickup: finto });
    const elenco = (await a.inject({ method: 'GET', url: URL, headers: OWNER })).json();
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(r.statusCode).toBe(200);
    const h = r.body;
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
    // studio e logo
    expect(h).toContain('Studio Prova');
    expect(h).toContain(`<img class="avatar" src="${PNG}"`);
    expect(h).toContain('IT60X0542811101000000123456');
    // cliente: Azienda, indirizzo, P.IVA, recapito, telefono; il cellulare no
    expect(h).toContain('<div class="right">Mario Rossi Srl</div>');
    expect(h).toContain('Via Rossi 7, Milano');
    expect(h).toContain('09876543217');
    expect(h).toContain('rossi@pec.example | ABCDEFG');
    expect(h).toContain('+39 02 111111');
    expect(h).not.toContain('CELL-DA-NON-MOSTRARE');
    // righe: progetto (con descrizione), 2° livello "done" (Fase uno, Fase tre), non la aperta; il dettaglio non "done" non compare
    const ordine = ['Render Villa Bianchi', 'DESCRIZIONE-RISERVATA del progetto', 'Fase uno &lt;b&gt;', 'Prima fase\nsu due righe', 'Dettaglio A', 'riga &lt;i&gt;dettaglio&lt;/i&gt;', 'Fase tre'].map((x) => h.indexOf(x));
    expect(ordine.every((i) => i >= 0)).toBe(true);
    expect([...ordine].sort((x, y) => x - y)).toEqual(ordine);
    expect(h).not.toContain('Fase aperta');
    expect(h).not.toContain('Dettaglio zero');
    for (const e of [1000, 300, 120, 200.5]) expect(h).toContain(euroTest(e));
    // totali: preventivo, provvisorio, extra, spese, sconto, totale
    expect(h).toContain(`<div class="k">Preventivo</div>\n      <div class="v">${euroTest(900)}</div>`);
    expect(h).toContain(`- ${euroTest(100)}`);
    expect(h).toContain(`<div class="k">Totale fattura proforma</div>\n      <div class="v">${euroTest(970)}</div>`);
    expect(elenco.proforme[0]).toMatchObject({ task_id: 'p1', totale: 970 }); // nessuna divergenza con il totale dell'elenco
    // numero provvisorio dell'elenco, mai un numero di documento; data di oggi
    expect(h).toContain('<span class="num">B1</span>');
    expect(h).toContain('class="anteprima"');
    expect(h).toContain(`Roma, lì&nbsp;&nbsp;<b>${new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date())}</b>`);
    await a.close();
  });
  it('il numero provvisorio è quello della riga nell’elenco (B2 per la seconda)', async () => {
    const { app: a } = await ok({ clickup: scenario() });
    const r = await a.inject({ method: 'GET', url: ANT('p2'), headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<span class="num">B2</span>');
    expect(r.body).toContain('Bianchi SRL');
    await a.close();
  });
  it('HTML sicuro: niente script, niente URL esterni, niente attributi style; iniezioni nel nome del cliente e nelle descrizioni neutralizzate', async () => {
    const finto = scenario();
    modifica(finto, CLIENTI, 'cli-rossi', (t) => (t.campi['c-az'] = '"><script>alert(1)</script><img src=x onerror=alert(2)>'));
    modifica(finto, LISTA, 'c1', (t) => ((t as TaskCrm & { descrizione: string }).descrizione = '<script>alert(3)</script><iframe src="https://evil.example"></iframe>'));
    const { app: a } = await ok({ clickup: finto });
    const h = (await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER })).body;
    expect(h).not.toMatch(/<script/i);
    expect(h).not.toMatch(/<iframe/i);
    expect(h).not.toMatch(/(?:src|href|action|data)\s*=\s*["']?https?:/i); // l'URL scritto nella descrizione resta testo (escapato), mai un attributo
    expect(h).not.toMatch(/\sstyle=/i);
    expect(h).not.toMatch(/<[^>]*\sonerror=/i);
    expect(h).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect([...h.matchAll(/<img /g)]).toHaveLength(1); // solo il logo
    await a.close();
  });
  it('senza logo il documento esce lo stesso (il logo è facoltativo)', async () => {
    await salvaStudio(DATI_STUDIO, null);
    const { app: a } = await app({ clickup: scenario() });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('<img');
    await a.close();
  });
  it('cliente persona senza Azienda: la ragione sociale è il titolo della scheda', async () => {
    const finto = scenario();
    modifica(finto, CLIENTI, 'cli-rossi', (t) => (t.campi['c-az'] = null));
    const { app: a } = await ok({ clickup: finto });
    expect((await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER })).body).toContain('<div class="right">Mario Rossi</div>');
    await a.close();
  });
  it('avviso non bloccante sulla somma delle righe: fuori dal documento, da un indirizzo a parte', async () => {
    const finto = scenario();
    const { app: a } = await ok({ clickup: finto });
    const avviso = async () => (await a.inject({ method: 'GET', url: `${ANT('p1')}/avviso`, headers: OWNER })).json().avviso as string | null;
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER }); // 300 + 120 + 200,50 != 1000
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('non coincide');
    expect(await avviso()).toContain('non coincide');
    sostituisci(finto, LISTA, 's1', { 'f-firm': '679,50' });
    await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(await avviso()).toBeNull();
    expect((await a.inject({ method: 'GET', url: `${ANT('p1')}/avviso`, headers: AMM })).statusCode).toBe(403);
    await a.close();
  });
});

describe('intestazioni del documento', () => {
  it('CSP restrittiva con nonce (niente script, niente rete), cornice solo dello stesso sito, no-store, nosniff', async () => {
    const { app: a } = await ok({ clickup: scenario() });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    const csp = String(r.headers['content-security-policy']);
    const nonce = /style-src 'nonce-([^']+)'/.exec(csp)![1]!;
    expect(r.body).toContain(`<style nonce="${nonce}">`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('img-src data:');
    expect(csp).toContain('font-src data:');
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toMatch(/script-src|unsafe-inline|unsafe-eval|connect-src|https?:/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('SAMEORIGIN'); // non DENY: la pagina del portale lo mostra in un iframe
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    // un nonce nuovo a ogni risposta
    const r2 = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(/style-src 'nonce-([^']+)'/.exec(String(r2.headers['content-security-policy']))![1]).not.toBe(nonce);
    await a.close();
  });
  it('lo stesso vale per la pagina d’errore; il portale ammette solo questo stesso host come cornice (frame-src \'self\')', async () => {
    const { app: a } = await app({ clickup: scenario() }); // studio non compilato: pagina d'errore
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(r.statusCode).toBe(409);
    expect(String(r.headers['content-type'])).toContain('text/html');
    expect(String(r.headers['content-security-policy'])).toContain("frame-ancestors 'self'");
    expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
    const portale = await a.inject({ method: 'GET', url: '/dashboard', headers: OWNER });
    const cspPortale = String(portale.headers['content-security-policy']);
    expect(cspPortale).toContain("frame-src 'self'");
    expect(cspPortale).toContain("frame-ancestors 'none'");
    expect(portale.headers['x-frame-options']).toBe('DENY'); // la pagina del portale non si può incorniciare
    await a.close();
  });
});

describe('solo per i progetti da approvare', () => {
  it('un progetto senza la casella, o uno sconosciuto: 404 non_in_elenco (JSON a chi lo chiede, pagina leggibile agli altri)', async () => {
    const finto = scenario();
    const { app: a } = await ok({ clickup: finto });
    for (const id of ['altro', 'inesistente', 's1', 'cli-rossi']) {
      const r = await a.inject({ method: 'GET', url: ANT(id), headers: { ...OWNER, ...JSON_ } });
      expect(r.statusCode, id).toBe(404);
      expect(r.json().errore).toBe('non_in_elenco');
    }
    const h = await a.inject({ method: 'GET', url: ANT('altro'), headers: OWNER });
    expect(h.statusCode).toBe(404);
    expect(h.body).toContain('Anteprima non disponibile');
    expect(h.body).toContain('non_in_elenco');
    await a.close();
  });
  it('casella tolta dopo l’ultima lettura dell’elenco (cache di 3 minuti): il progetto si rilegge e l’anteprima non esce (409)', async () => {
    const finto = scenario();
    const { app: a } = await ok({ clickup: finto });
    await a.inject({ method: 'GET', url: URL, headers: OWNER }); // l'elenco entra in cache con p1
    sostituisci(finto, LISTA, 'p1', { 'f-pf': 'false' });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } });
    expect(r.statusCode).toBe(409);
    expect(r.json().errore).toBe('non_piu_da_approvare');
    await a.close();
  });
  it('flusso spento: 409 flusso_non_attivo, ClickUp non toccato', async () => {
    const finto = scenario();
    const { app: a } = await ok({ clickup: finto, env: { PROFORME_FLUSSO_ATTIVO: 'false' } });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } });
    expect(r.statusCode).toBe(409);
    expect(r.json().errore).toBe('flusso_non_attivo');
    expect(finto.chiamate).toBe(0);
    await a.close();
    const senzaClickUp = await ok({});
    expect((await senzaClickUp.app.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } })).json().errore).toBe('flusso_non_attivo');
    await senzaClickUp.app.close();
  });
});

describe('dati dello studio mancanti (fail closed)', () => {
  it('nessun dato salvato: 409 studio_incompleto con i campi da compilare, senza leggere ClickUp', async () => {
    const finto = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } });
    expect(r.statusCode).toBe(409);
    expect(r.json().errore).toBe('studio_incompleto');
    expect(r.json().mancanti).toEqual(['Ragione sociale', 'Partita IVA', 'Codice fiscale', 'Indirizzo', 'Città (luogo del documento)', 'IBAN', 'Testo fiscale']);
    expect(r.json().messaggio).toContain('Impostazioni > Fatturazione');
    expect(finto.chiamate).toBe(0);
    await a.close();
  });
  it('un solo campo obbligatorio mancante basta (IBAN); telefono, email e PEC dello studio no', async () => {
    const { iban: _i, telefono: _t, email: _e, pec: _p, ...resto } = DATI_STUDIO;
    await salvaStudio(resto);
    const { app: a } = await app({ clickup: scenario() });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } });
    expect(r.json()).toMatchObject({ errore: 'studio_incompleto', mancanti: ['IBAN'] });
    await a.close();
    await admin.query(`UPDATE impostazioni SET valore = $1::jsonb WHERE chiave = 'studio.dati'`, [JSON.stringify({ ...resto, iban: DATI_STUDIO.iban })]);
    const b = await app({ clickup: scenario() });
    expect((await b.app.inject({ method: 'GET', url: ANT('p1'), headers: OWNER })).statusCode).toBe(200);
    await b.app.close();
  });
  it('i dati dello studio si leggono dal DB a ogni anteprima: una modifica vale subito, senza riavvio', async () => {
    const { app: a } = await ok({ clickup: scenario() });
    expect((await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER })).body).toContain('Roma, lì');
    await admin.query(`UPDATE impostazioni SET valore = $1::jsonb WHERE chiave = 'studio.dati'`, [JSON.stringify({ ...DATI_STUDIO, citta: 'Torino' })]);
    expect((await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER })).body).toContain('Torino, lì');
    await a.close();
  });
});

describe('fail closed su Firmato per, valorepf e scheda cliente (#105.4)', () => {
  const problema = async (finto: ClickUpFinto) => {
    const { app: a, notif } = await ok({ clickup: finto });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } });
    await a.close();
    return { r, notif };
  };
  it('Firmato per vuoto: 422, nessun documento, avviso nel centro avvisi con il solo codice e l’id della task', async () => {
    const finto = scenario();
    modifica(finto, LISTA, 'p1', (t) => (t.campi['f-firm'] = null));
    const { r, notif } = await problema(finto);
    expect(r.statusCode).toBe(422);
    expect(r.json().errore).toBe('firmato_per_mancante');
    expect(r.body).not.toMatch(/Rossi|Bianchi|Render|[0-9]{3,}/);
    expect(notif.lista).toEqual([{ codice: 'proforma_anteprima_bloccata', dettagli: { codice: 'firmato_per_mancante', task: 'p1', attivita: VISUAL } }]);
  });
  it('Firmato per a zero: stesso esito', async () => {
    const finto = scenario();
    modifica(finto, LISTA, 'p1', (t) => (t.campi['f-firm'] = '0'));
    expect((await problema(finto)).r.json().errore).toBe('firmato_per_mancante');
  });
  it('valorepf del progetto vuoto, zero o non numerico: 422 valorepf_mancante senza leggere le sottotask', async () => {
    for (const v of [null, '', '0', '-1', '12abc']) {
      const finto = scenario();
      modifica(finto, LISTA, 'p1', (t) => (t.campi['f-vpf'] = v));
      const lette = contaLetture(finto);
      const { r, notif } = await problema(finto);
      expect(r.statusCode, String(v)).toBe(422);
      expect(r.json().errore).toBe('valorepf_mancante');
      expect(notif.lista.map((x) => (x.dettagli as { codice: string }).codice)).toEqual(['valorepf_mancante']);
      expect(lette).toEqual(['p1']);
    }
  });
  it('campo valorepf assente dalla lista o doppio: 422 valorepf_campo_mancante; un campo dei totali assente: 422 totali_non_leggibili', async () => {
    const finto = scenario();
    finto.campiPerLista.set(LISTA, CAMPI().filter((c) => c.id !== 'f-vpf'));
    expect((await problema(finto)).r.json().errore).toBe('valorepf_campo_mancante');
    const doppio = scenario();
    doppio.campiPerLista.set(LISTA, [...CAMPI(), campo('f-vpf2', 'valorepf', 'formula')]);
    expect((await problema(doppio)).r.json().errore).toBe('valorepf_campo_mancante');
    const senza = scenario();
    senza.campiPerLista.set(LISTA, CAMPI().filter((c) => c.id !== 'f-prev'));
    expect((await problema(senza)).r.json().errore).toBe('totali_non_leggibili');
    for (const [id, nome] of [['f-sc', 'Sconto appl.'], ['f-ex', 'Extra'], ['f-sp', 'spese']] as const) {
      const assente = scenario();
      assente.campiPerLista.set(LISTA, CAMPI().filter((c) => c.id !== id));
      expect((await problema(assente)).r.statusCode, id).toBe(200);
      const due = scenario();
      due.campiPerLista.set(LISTA, [...CAMPI(), campo(`${id}2`, nome, 'currency')]);
      expect((await problema(due)).r.json().errore, id).toBe('totali_non_leggibili');
    }
  });
  it('una sottotask di 3° livello arrivata senza nessun campo: 422 campi_sottotask_non_letti', async () => {
    const finto = scenario();
    modifica(finto, LISTA, 'c2', (t) => (t.campi = {})); // è "done": senza campi non si sa se ha «Firmato per»
    expect((await problema(finto)).r.json().errore).toBe('campi_sottotask_non_letti');
  });
  it(`più di ${MAX_SOTTOTASK_LIVELLO2} sottotask, anche non "done": 422 troppe_sottotask, senza leggerle una per una`, async () => {
    const finto = scenario();
    for (let i = 0; i < MAX_SOTTOTASK_LIVELLO2; i++) finto.aggiungiCrm(LISTA, { id: `z${i}`, nome: `Z${i}`, parent: 'p1', campi: { 'f-firm': '1' } });
    const lette = contaLetture(finto);
    expect((await problema(finto)).r.json().errore).toBe('troppe_sottotask');
    expect(lette).toEqual(['p1']);
  });
  it('scheda cliente non trovata, fuori dalla lista CLIENTI o archiviata: 422 cliente_non_leggibile', async () => {
    const mancante = scenario();
    finto404(mancante);
    expect((await problema(mancante)).r.json().errore).toBe('cliente_non_leggibile');
    const altraLista = scenario();
    altraLista.crm.set('altra-lista', altraLista.crm.get(CLIENTI)!);
    altraLista.crm.delete(CLIENTI);
    altraLista.campiPerLista.set(CLIENTI, CAMPI_CLIENTI());
    expect((await problema(altraLista)).r.json().errore).toBe('cliente_non_leggibile');
    const archiviata = scenario();
    archiviata.archiviate.add('cli-rossi');
    expect((await problema(archiviata)).r.json().errore).toBe('cliente_non_leggibile');
  });
  function finto404(f: ClickUpFinto) {
    const originale = f.leggiTask.bind(f);
    f.leggiTask = async (id: string) => {
      if (id === 'cli-rossi') throw new ErroreClickUp(404, 'task non trovata');
      return originale(id);
    };
  }
  it('lista CLIENTI senza il campo Azienda, Indirizzo o P.iva (o ambiguo): 422 cliente_campi_non_affidabili; mancano C.F., sdi o pec: si stampa "-"', async () => {
    const senzaAzienda = scenario();
    senzaAzienda.campiPerLista.set(CLIENTI, CAMPI_CLIENTI().filter((c) => c.id !== 'c-az'));
    expect((await problema(senzaAzienda)).r.json().errore).toBe('cliente_campi_non_affidabili');
    const ambiguo = scenario();
    ambiguo.campiPerLista.set(CLIENTI, [...CAMPI_CLIENTI(), campo('c-ind2', 'Indirizzo', 'short_text')]);
    expect((await problema(ambiguo)).r.json().errore).toBe('cliente_campi_non_affidabili');
    // P.iva: senza la variabile di sovrascrittura il campo si trova per nome; qui non c'è né l'una né l'altro
    const senzaPiva = scenario();
    senzaPiva.campiPerLista.set(CLIENTI, CAMPI_CLIENTI().filter((c) => c.id !== 'cc-piva'));
    await salvaStudio();
    const { app: b } = await app({ clickup: senzaPiva, env: { CLICKUP_CLIENTI_CAMPO_PIVA_ID: undefined } });
    expect((await b.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } })).json().errore).toBe('cliente_campi_non_affidabili');
    await b.close();
    const tollerati = scenario();
    tollerati.campiPerLista.set(CLIENTI, CAMPI_CLIENTI().filter((c) => !['cc-cf', 'c-sdi', 'c-pec'].includes(c.id)));
    const { app: a } = await ok({ clickup: tollerati, env: { CLICKUP_CLIENTI_CAMPO_CF_ID: undefined } });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('<div class="left">C.F.:</div><div>-</div>');
    expect(r.body).toContain('<div class="left">Pec | SDI:</div><div>-</div>');
    await a.close();
  });
  it('CRM non configurato (nessuna lista CLIENTI): 422 cliente_non_leggibile', async () => {
    const { app: a } = await ok({ clickup: scenario(), env: { CLICKUP_LIST_ID_CLIENTI: undefined } });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } });
    expect(r.statusCode).toBe(422);
    expect(r.json().errore).toBe('cliente_non_leggibile');
    await a.close();
  });
  it('l’avviso non porta dati del cliente e non si ripete a ogni richiesta uguale', async () => {
    const finto = scenario();
    modifica(finto, LISTA, 'p1', (t) => (t.campi['f-firm'] = null));
    const { notif } = await problema(finto);
    const tutto = JSON.stringify(notif.lista);
    for (const s of SENSIBILI) expect(tutto, s).not.toContain(s);
  });
});

describe('ClickUp, cache, log e DB', () => {
  it('ClickUp non risponde: 502 clickup_non_disponibile (JSON o pagina), nel log solo il codice', async () => {
    const finto = scenario();
    finto.giu = true;
    const { logger, righe } = logCatturato();
    const { app: a } = await ok({ clickup: finto, logger });
    const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: { ...OWNER, ...JSON_ } });
    expect(r.statusCode).toBe(502);
    expect(r.json().errore).toBe('clickup_non_disponibile');
    const h = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(h.statusCode).toBe(502);
    expect(String(h.headers['content-type'])).toContain('text/html');
    expect(righe.join('')).toContain('clickup_non_disponibile');
    await a.close();
  });
  it('la prima volta si legge tutto; riaprendo basta una lettura fresca del progetto; niente resta nella cache del portale; corsia interattiva', async () => {
    const finto = scenario();
    const lette = contaLetture(finto);
    const { app: a, cache } = await ok({ clickup: finto });
    await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    // Le letture indipendenti partono insieme: conta quali, non l'ordine.
    expect([...lette].sort()).toEqual(['cli-rossi', 'p1', 's1', 's2', 's3']);
    await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(lette.slice(5)).toEqual(['p1']); // la copia: solo il controllo del progetto
    modifica(finto, LISTA, 'p1', (t) => (t.nome = `${t.nome} bis`));
    const dopo = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    expect(dopo.statusCode).toBe(200);
    expect(lette.slice(6).sort()).toEqual(['cli-rossi', 'p1', 's1', 's2', 's3']); // progetto cambiato: si rigenera
    for (const id of ['p1', 's1', 's3', 'c1', 'cli-rossi']) expect(cache!.sbircia(`task:${id}`), id).toBeUndefined();
    expect(finto.perCategoria.background).toBe(0);
    await a.close();
  });
  it('la copia riaperta ha il nonce della risposta, mai quello di prima; il risultato è identico nel resto', async () => {
    const lette: string[][] = [];
    const finto = scenario();
    const conta = contaLetture(finto);
    const { app: a } = await ok({ clickup: finto });
    const apri = async () => {
      const r = await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
      lette.push([...conta]);
      const nonce = /style-src 'nonce-([^']+)'/.exec(String(r.headers['content-security-policy']))![1]!;
      return { nonce, html: r.body };
    };
    const uno = await apri();
    const due = await apri();
    expect(lette[1]!.length - lette[0]!.length).toBe(1);
    expect(due.nonce).not.toBe(uno.nonce);
    expect(due.html).toContain(`nonce="${due.nonce}"`);
    expect(due.html).not.toContain(uno.nonce);
    expect(due.html).not.toContain('NONCE');
    expect(due.html.replaceAll(due.nonce, uno.nonce)).toBe(uno.html);
    await a.close();
  });
  it('nessun dato del cliente nel DB, nei log o su Telegram, né per un’anteprima riuscita né per una rifiutata', async () => {
    const finto = scenario();
    const { logger, righe } = logCatturato();
    const { app: a, notif } = await ok({ clickup: finto, logger });
    await a.inject({ method: 'GET', url: ANT('p1'), headers: OWNER });
    await a.inject({ method: 'GET', url: ANT('altro'), headers: OWNER });
    modifica(finto, LISTA, 'p2', (t) => (t.campi['f-firm'] = null));
    await a.inject({ method: 'GET', url: ANT('p2'), headers: OWNER });
    const tabelle = JSON.stringify([
      (await admin.query(`SELECT * FROM documenti`)).rows,
      (await admin.query(`SELECT * FROM audit_log`)).rows,
      (await admin.query(`SELECT * FROM avvisi`)).rows,
      (await admin.query(`SELECT * FROM storico`)).rows,
      (await admin.query(`SELECT * FROM eventi_ricevuti`)).rows,
      (await admin.query(`SELECT * FROM impostazioni WHERE chiave NOT LIKE 'studio.%'`)).rows,
    ]);
    for (const s of [...SENSIBILI, 'Bianchi SRL', 'Via Bianchi 1']) {
      expect(tabelle, s).not.toContain(s);
      expect(righe.join(''), s).not.toContain(s);
      expect(JSON.stringify(notif.lista), s).not.toContain(s);
    }
    expect(righe.join('')).toContain('proforma_anteprima');
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti`)).rows[0].n).toBe(0);
    expect(CAMPI_STUDIO.length).toBe(10);
    await a.close();
  });
});

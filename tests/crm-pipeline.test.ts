// CRM completo con backend in ClickUp (#134, #143, #144): due pipeline (Lead-Outreach, pre-CLIENTI-B2B) con colonne dagli stati reali, elenco e kanban, scheda, note come
// commenti, promemoria, statistiche, conversione in cliente per copia, duplicati dei clienti, email singola e viste salvate. ClickUpFinto + Postgres reale.
// Nessun dato di persone o aziende nel DB o nei log (#59, #74, #97).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { ErroreClickUp, type CampoLista, type StatoLista } from '../src/clickup.js';
import { LISTA_LEAD_OUTREACH_DEFAULT, LISTA_PRECLIENTI_B2B_DEFAULT } from '../src/config.js';
import { categoriaStato } from '../src/crm-pipeline.js';
import { _perTest } from '../src/dashboard-ui.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';
import { giornoRomaDi, mezzanotteDi } from '../src/ticket.js';
import { ClickUpFinto, admin, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const RETI = '901510121735';
const VISUAL = '90158195857';
const HEY = '1201170000006998';
const LO = LISTA_LEAD_OUTREACH_DEFAULT;
const LB = LISTA_PRECLIENTI_B2B_DEFAULT;
const CLIENTI = 'lista-clienti';

const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: 'lista-doc',
  CLICKUP_LIST_ID_PROFORMA: 'lista-doc',
  CLICKUP_CLIENTI_CAMPO_EMAIL_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_PIVA_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_CF_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_TELEFONO_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: undefined,
};
const BREVO = { BREVO_API_KEY: 'chiave-brevo-di-prova', EMAIL_MITTENTE: 'info@studio-prova.example', EMAIL_BCC_AMMINISTRAZIONE: 'amministrazione@studio-prova.example' };
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
/** `accesso`: secondi fa dell'ultima autenticazione (undefined = nessun auth_time, cioè accesso non recente). */
const cookie = (ruoli: Ruolo[], business: string[] | null, sub: string, accesso?: number) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600, ...(accesso === undefined ? {} : { auth_time: Math.floor(Date.now() / 1000) - accesso }) }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const OWNER_RECENTE = cookie(['owner'], null, 'owner', 30);
const AMM_RETI = cookie(['amministrazione'], [RETI], 'amm-reti');
const ASS_RETI = cookie(['assistenza'], [RETI], 'ass-reti');
const SENZA_ATTIVITA = cookie(['assistenza'], [], 'nessuna');

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const BIZ = ['visual', 'reti', 'heyciar'];
const CAMPI_O = (): CampoLista[] => [
  campo('o-biz', 'Business', 'drop_down', BIZ),
  campo('o-val', 'value', 'currency'),
  campo('o-fu', 'data_followup', 'date'),
  campo('o-mail', 'email-precliente', 'email'),
  campo('o-tel', 'Tel', 'phone'),
  campo('o-note', 'Note', 'text'),
  campo('o-prio', 'priorità', 'drop_down', ['A', 'B', 'C']),
  campo('o-sito', 'sito attivita', 'url'),
  campo('o-az', 'Azienda', 'short_text'),
  campo('o-resp', 'Respondent ID', 'short_text'),
  campo('o-lid', 'lead_id', 'short_text'),
  campo('o-area', 'AREA', 'drop_down', ['privato', 'azienda']),
];
// pre-CLIENTI-B2B come nella struttura reale: nessun data_followup, telefono in `cellulare`.
const CAMPI_B = (): CampoLista[] => [
  campo('b-biz', 'Business', 'drop_down', BIZ),
  campo('b-val', 'value', 'currency'),
  campo('b-mail', 'email-precliente', 'email'),
  campo('b-cel', 'cellulare', 'phone'),
  campo('b-az', 'Azienda', 'short_text'),
  campo('b-data', 'Data', 'date'),
  campo('b-lq', 'link_q_b2b', 'url'),
  campo('b-lw', 'lead_w', 'short_text'),
  campo('b-prof', 'profilo', 'short_text'),
];
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('f-biz', 'Business', 'drop_down', BIZ),
  campo('f-az', 'Azienda', 'short_text'),
  campo('f-piva', 'P.iva', 'short_text'),
  campo('f-mail', 'email lavoro', 'email'),
  campo('f-tel', 'telefono', 'phone'),
  campo('f-prj', 'progetti collegati', 'tasks'),
];
const st = (nome: string, tipo: string, ordine: number): StatoLista => ({ nome, tipo, ordine, colore: '#888888' });
// Stati uniformati (#147): stessa sequenza in entrambe le liste, stato di acquisizione "acquisito".
const STATI = [st('nuovo', 'open', 0), st('contattato', 'custom', 1), st('qualificato', 'custom', 2), st('proposta', 'custom', 3), st('acquisito', 'done', 4), st('perso', 'done', 5), st('escluso', 'closed', 6)];
const STATI_O = STATI;
const STATI_B = STATI;

const OGGI = giornoRomaDi(new Date());
const giorno = (n: number): string => new Date(Date.UTC(Number(OGGI.slice(0, 4)), Number(OGGI.slice(5, 7)) - 1, Number(OGGI.slice(8, 10)) + n)).toISOString().slice(0, 10);
const ms = (g: string) => String(mezzanotteDi(g).getTime());

// Dati personali di prova: non devono comparire in DB o log.
const SENSIBILI = ['Aurora SRL', 'Hotel Aurora', 'aurora@hotel.example', '+393331234567', 'Studio Legale Neri', 'neri@studio.example', '+393477654321', 'Neri Associati SRL', 'Camping Blu', 'Mario Bianchi', 'TESTO-DELLA-NOTA', 'TESTO-DELL-EMAIL', 'Doppio Lead', 'dup@esempio.example'];

function scenario(o: { extraLead?: number } = {}): { finto: ClickUpFinto } {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(LO, CAMPI_O());
  finto.campiPerLista.set(LB, CAMPI_B());
  finto.campiPerLista.set(CLIENTI, CAMPI_CLIENTI());
  finto.statiPerLista.set(LO, STATI_O);
  finto.statiPerLista.set(LB, STATI_B);
  const lead = (lista: string, id: string, nome: string, stato: string, tipo: string, campi: Record<string, string | null>, extra: Record<string, unknown> = {}) =>
    finto.aggiungiCrm(lista, { id, nome, stato: { nome: stato, tipo }, campi, ...extra });
  // Lead-Outreach
  lead(LO, 'o1', 'Hotel Aurora', 'contattato', 'custom', { 'o-biz': 'reti', 'o-val': '5000', 'o-fu': ms(giorno(-1)), 'o-mail': 'aurora@hotel.example', 'o-tel': '+39 333 1234567', 'o-az': 'Aurora SRL', 'o-resp': 'RESP-123', 'o-lid': 'LEAD-9', 'o-area': 'azienda' }, { assegnatiId: ['501'], assegnati: ['elia'] });
  lead(LO, 'o2', 'Camping Blu', 'nuovo', 'open', { 'o-biz': 'reti', 'o-val': '2000', 'o-fu': ms(OGGI) });
  lead(LO, 'o3', 'Pensione Verde', 'qualificato', 'custom', { 'o-biz': 'visual', 'o-val': '3000', 'o-fu': ms(giorno(3)) });
  lead(LO, 'o4', 'B&B Rosa', 'acquisito', 'done', { 'o-biz': 'reti', 'o-val': '1000' });
  lead(LO, 'o5', 'Ostello Grigio', 'perso', 'done', { 'o-biz': 'reti', 'o-val': '500' });
  lead(LO, 'o6', 'Lead senza attività', 'nuovo', 'open', {});
  lead(LO, 'o7', 'Residence escluso', 'escluso', 'closed', { 'o-biz': 'reti' });
  lead(LO, 'o8', 'Lead heyciar', 'contattato', 'custom', { 'o-biz': 'heyciar' });
  lead(LO, 'o9', 'Doppio Lead', 'qualificato', 'custom', { 'o-biz': 'reti', 'o-mail': 'dup@esempio.example' });
  lead(LO, 'o10', 'Telefono storto', 'qualificato', 'custom', { 'o-biz': 'reti', 'o-mail': 'storto@esempio.example', 'o-tel': '12' });
  lead(LO, 'o11', 'Lead visual non convertibile da altri', 'qualificato', 'custom', { 'o-biz': 'visual' });
  // pre-CLIENTI-B2B
  lead(LB, 'b1', 'Studio Legale Neri', 'proposta', 'custom', { 'b-biz': 'reti', 'b-val': '8000', 'b-mail': 'neri@studio.example', 'b-cel': '+39 347 7654321', 'b-az': 'Neri Associati SRL', 'b-lq': 'https://tally.example/r/segreto', 'b-lw': 'LW-7', 'b-prof': 'Studio legale' });
  lead(LB, 'b2', 'Mario Bianchi', 'nuovo', 'open', { 'b-biz': 'visual' });
  lead(LB, 'b3', 'Già acquisito', 'acquisito', 'done', { 'b-biz': 'reti', 'b-val': '4000' });
  // Un cliente esistente con la stessa email di o9, e uno senza Business.
  finto.aggiungiCrm(CLIENTI, { id: 'c-dup', nome: 'Cliente Esistente', campi: { 'f-biz': 'reti', 'f-mail': 'dup@esempio.example' } });
  for (let i = 0; i < (o.extraLead ?? 0); i++) lead(LO, `x${i}`, `Extra ${i}`, 'contattato', 'custom', { 'o-biz': 'reti' });
  return { finto };
}

const app = (o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; logger?: unknown; otp?: boolean; email?: ReturnType<typeof creaClienteEmailFinto> } = {}) =>
  costruisci({ pool, cfg: cfgTest({ ...ENV_DASH, ...o.env }), clickup: o.clickup, logger: o.logger, dashboard: { ...(o.otp ? { otpStepUp: true } : {}), ...(o.email ? { email: o.email } : {}) } });
type App = Awaited<ReturnType<typeof app>>['app'];
type H = Record<string, string>;
const leggi = async (a: App, url: string, h: H = OWNER) => {
  const r = await a.inject({ method: 'GET', url: `/dashboard/api${url}`, headers: h });
  return { stato: r.statusCode, corpo: r.json() as Record<string, any>, testo: r.body };
};
const scrivi = async (a: App, metodo: 'POST' | 'PATCH' | 'DELETE', url: string, corpo?: unknown, h: H = OWNER) => {
  const r = await a.inject({ method: metodo, url: `/dashboard/api${url}`, headers: { ...h, 'x-richiesta': 'portale' }, payload: corpo as never });
  return { stato: r.statusCode, corpo: r.json() as Record<string, any>, testo: r.body };
};
const ids = (e: { corpo: Record<string, any> }) => (e.corpo.lead as { id: string }[]).map((l) => l.id).sort();
const audit = async () => (await admin.query('SELECT chi, ruolo, azione, oggetto, business, dettagli FROM audit_log ORDER BY id')).rows as { chi: string; ruolo: string; azione: string; oggetto: string; business: string | null; dettagli: Record<string, unknown> }[];
const create = (finto: ClickUpFinto, lista: string) => [...finto.task].filter(([, v]) => v.lista === lista && v.t);
const campiDi = (finto: ClickUpFinto, id: string) => Object.fromEntries(finto.task.get(id)!.t!.campi.map((c) => [c.id, c.value]));

const APERTI_TUTTI = ['b1', 'b2', 'o1', 'o10', 'o11', 'o2', 'o3', 'o6', 'o8', 'o9'];

describe('categorie degli stati', () => {
  it('lo stato di acquisizione vince sul tipo; done = perso, closed = escluso', () => {
    expect(categoriaStato('acquisito', 'done', ['acquisito'])).toBe('vinto');
    expect(categoriaStato('Acquisito', 'custom', ['acquisito'])).toBe('vinto');
    expect(categoriaStato('perso', 'done', ['acquisito'])).toBe('perso');
    expect(categoriaStato('escluso', 'closed', ['acquisito'])).toBe('escluso');
    expect(categoriaStato('proposta', 'custom', ['acquisito'])).toBe('aperto');
  });
});

describe('pipeline: colonne dagli stati reali di ClickUp', () => {
  it('le due pipeline hanno le colonne nell\'ordine di ClickUp, lo stato di acquisizione e le attività scegliibili', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await leggi(a, '/crm/pipeline');
    expect(r.stato).toBe(200);
    const p = r.corpo.pipeline as { chiave: string; stati: { nome: string; categoria: string }[]; stato_acquisizione: string; stati_derivati: boolean; funzioni: Record<string, boolean>; business: { id: string; nome: string }[] }[];
    expect(p.map((x) => x.chiave)).toEqual(['outreach', 'b2b']);
    expect(p[0]!.stati.map((s) => s.nome)).toEqual(STATI_O.map((s) => s.nome));
    expect(p[1]!.stati.map((s) => s.nome)).toEqual(STATI_B.map((s) => s.nome));
    expect(p[0]!.stati.map((s) => s.categoria)).toEqual(['aperto', 'aperto', 'aperto', 'aperto', 'vinto', 'perso', 'escluso']);
    expect(p[0]!.stato_acquisizione).toBe('acquisito');
    expect(p[1]!.stato_acquisizione).toBe('acquisito');
    expect(p[0]!.stati_derivati).toBe(false);
    // pre-CLIENTI-B2B non ha data_followup: la funzione promemoria è spenta là, accesa in Lead-Outreach.
    expect(p[0]!.funzioni).toMatchObject({ valore: true, followup: true, email: true, telefono: true });
    expect(p[1]!.funzioni).toMatchObject({ valore: true, followup: false, email: true, telefono: true });
    expect(p[0]!.business.map((b) => b.id).sort()).toEqual([HEY, RETI, VISUAL].sort());
    expect((r.corpo.assegnatari as { valore: string }[]).map((x) => x.valore)).toContain('owner@example.org');
    // Chi è limitato a una sola attività sceglie solo quella.
    const amm = await leggi(a, '/crm/pipeline', AMM_RETI);
    expect(amm.corpo.pipeline[0].business.map((b: { id: string }) => b.id)).toEqual([RETI]);
    // L'assistenza non vede la funzione "valore".
    expect((await leggi(a, '/crm/pipeline', ASS_RETI)).corpo.pipeline[0].funzioni.valore).toBe(false);
  });

  it('se ClickUp non dà gli stati si deducono dai lead (colonne vuote assenti) e lo si dice', async () => {
    const { finto } = scenario();
    finto.statiPerLista.set(LO, []);
    const { app: a } = await app({ clickup: finto });
    const p = (await leggi(a, '/crm/pipeline')).corpo.pipeline[0];
    expect(p.stati_derivati).toBe(true);
    expect(p.stati.map((s: { nome: string }) => s.nome).sort()).toEqual(['acquisito', 'contattato', 'escluso', 'nuovo', 'perso', 'qualificato']);
  });

  it('senza ClickUp il CRM dei lead è spento con elenchi vuoti, e le scritture rispondono 501', async () => {
    const { app: a } = await app();
    expect((await leggi(a, '/crm/pipeline')).corpo).toEqual({ pipeline: [], assegnatari: [], attivo: false });
    expect((await leggi(a, '/crm/lead')).corpo.lead).toEqual([]);
    expect((await scrivi(a, 'POST', '/crm/lead', { pipeline: 'outreach', nome: 'X', business: RETI })).stato).toBe(501);
  });
});

describe('elenco e ambito per attività (#90)', () => {
  it('l\'owner vede tutti gli aperti, anche senza attività; gli altri solo la propria; chi non ha attività niente', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect(ids(await leggi(a, '/crm/lead'))).toEqual(APERTI_TUTTI);
    expect(ids(await leggi(a, '/crm/lead', AMM_RETI))).toEqual(['b1', 'o1', 'o10', 'o2', 'o9']);
    expect(ids(await leggi(a, '/crm/lead', ASS_RETI))).toEqual(['b1', 'o1', 'o10', 'o2', 'o9']);
    expect((await leggi(a, '/crm/lead', SENZA_ATTIVITA)).corpo.lead).toEqual([]);
    // Chiedere un'altra attività non allarga la vista.
    expect((await leggi(a, `/crm/lead?business=${HEY}`, AMM_RETI)).corpo.lead).toEqual([]);
    expect(ids(await leggi(a, `/crm/lead?business=${HEY}`))).toEqual(['o8']);
  });

  it('chiusi, stato, pipeline, ricerca, assegnati a me, scaduti, ordine e paginazione', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect(ids(await leggi(a, '/crm/lead?chiusi=true'))).toEqual([...APERTI_TUTTI, 'b3', 'o4', 'o5', 'o7'].sort());
    expect(ids(await leggi(a, '/crm/lead?pipeline=b2b'))).toEqual(['b1', 'b2']);
    expect(ids(await leggi(a, '/crm/lead?stato=qualificato'))).toEqual(['o10', 'o11', 'o3', 'o9']);
    expect(ids(await leggi(a, '/crm/lead?stato=perso&chiusi=true'))).toEqual(['o5']);
    expect(ids(await leggi(a, '/crm/lead?q=aurora'))).toEqual(['o1']);
    expect(ids(await leggi(a, '/crm/lead?mie=true'))).toEqual(['o1']);
    expect(ids(await leggi(a, '/crm/lead?assegnato=elia'))).toEqual(['o1']);
    expect(ids(await leggi(a, '/crm/lead?scaduti=true'))).toEqual(['o1']);
    const perFollowup = (await leggi(a, '/crm/lead?pipeline=outreach&ordine=followup')).corpo.lead as { id: string }[];
    expect(perFollowup.slice(0, 3).map((l) => l.id)).toEqual(['o1', 'o2', 'o3']);
    const perValore = (await leggi(a, '/crm/lead?pipeline=outreach&ordine=valore')).corpo.lead as { id: string }[];
    expect(perValore.slice(0, 3).map((l) => l.id)).toEqual(['o1', 'o3', 'o2']);
    const pag = (await leggi(a, '/crm/lead?pipeline=outreach&ordine=nome&limite=2&offset=1')).corpo;
    expect(pag.lead).toHaveLength(2);
    expect(pag.totale).toBe(8);
    // Valori sconosciuti: 400.
    for (const q of ['?ordine=boh', '?pipeline=altra', '?limite=0', '?limite=9999', '?chiusi=forse', '?q=a']) expect((await leggi(a, `/crm/lead${q}`)).stato, q).toBe(400);
  });

  it('il riepilogo per stato conta tutte le colonne con il valore; l\'assistenza non vede i valori', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await leggi(a, '/crm/lead?pipeline=outreach');
    const per = (r.corpo.per_stato as { stato: string; n: number; valore: number | null }[]);
    expect(per.map((x) => x.stato)).toEqual(STATI_O.map((s) => s.nome));
    expect(per.find((x) => x.stato === 'contattato')).toMatchObject({ n: 2, valore: 5000 });
    expect(per.find((x) => x.stato === 'qualificato')).toMatchObject({ n: 4, valore: 3000 });
    const ass = await leggi(a, '/crm/lead?pipeline=outreach', ASS_RETI);
    expect((ass.corpo.lead as { valore: number | null }[]).every((l) => l.valore === null)).toBe(true);
    expect((ass.corpo.per_stato as { valore: number | null }[]).every((x) => x.valore === null)).toBe(true);
    expect((await leggi(a, '/crm/lead', AMM_RETI)).corpo.lead.find((l: { id: string }) => l.id === 'o1').valore).toBe(5000);
  });

  it('ClickUp giù: 502 chiaro senza dettagli', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.giu = true;
    const r = await leggi(a, '/crm/lead');
    expect(r.stato).toBe(502);
    expect(r.corpo.errore).toBe('clickup_non_disponibile');
  });
});

describe('richieste a ClickUp costanti', () => {
  it('l\'elenco costa lo stesso numero di richieste con 15 lead o con 80', async () => {
    const piccolo = scenario();
    const grande = scenario({ extraLead: 70 });
    const { app: a1 } = await app({ clickup: piccolo.finto });
    const { app: a2 } = await app({ clickup: grande.finto });
    await leggi(a1, '/crm/lead');
    await leggi(a2, '/crm/lead');
    expect(grande.finto.chiamate).toBe(piccolo.finto.chiamate);
    // Anche la seconda lettura costa lo stesso: non cresce con il numero dei lead.
    const p1 = piccolo.finto.chiamate;
    const g1 = grande.finto.chiamate;
    await leggi(a1, '/crm/lead');
    await leggi(a2, '/crm/lead');
    expect(grande.finto.chiamate - g1).toBe(piccolo.finto.chiamate - p1);
  });
});

describe('scheda del lead', () => {
  it('campi generici per tipo, contatto, valore e assegnatario; fuori ambito 404; non-lead 404', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await leggi(a, '/crm/lead/o1');
    expect(r.stato).toBe(200);
    const c = r.corpo;
    expect(c).toMatchObject({ id: 'o1', pipeline: 'outreach', stato: 'contattato', categoria: 'aperto', business: RETI, valore: 5000, followup: giorno(-1), followup_scaduto: true, assegnato_a: 'owner@example.org', convertibile: true });
    expect(c.contatto).toEqual({ email: 'aurora@hotel.example', telefono: '+39 333 1234567' });
    const campi = c.campi as { nome: string; tipo: string; ruolo?: string; opzioni?: unknown[] }[];
    expect(campi.find((x) => x.nome === 'value')).toMatchObject({ tipo: 'currency', ruolo: 'valore' });
    expect(campi.find((x) => x.nome === 'data_followup')).toMatchObject({ tipo: 'date', ruolo: 'followup' });
    expect(campi.find((x) => x.nome === 'priorità')!.opzioni).toHaveLength(3);
    expect(campi.some((x) => x.nome === 'Business')).toBe(false);
    // Assistenza: niente valore.
    const ass = await leggi(a, '/crm/lead/o1', ASS_RETI);
    expect(ass.corpo.valore).toBeNull();
    expect((ass.corpo.campi as { nome: string }[]).some((x) => x.nome === 'value')).toBe(false);
    // Fuori ambito e inesistenti: 404.
    for (const id of ['o3', 'o6', 'o8', 'c-dup', 'inesistente']) expect((await leggi(a, `/crm/lead/${id}`, AMM_RETI)).stato, id).toBe(404);
    expect((await leggi(a, '/crm/lead/c-dup')).stato).toBe(404);
    expect((await leggi(a, '/crm/lead/o6')).stato).toBe(200);
  });
});

describe('creazione e modifica', () => {
  it('crea un lead con valore, promemoria, stato e assegnatario; il registro ha solo nomi di campi', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/crm/lead', { pipeline: 'outreach', nome: 'Nuovo Lead SRL', business: RETI, valore: 1200.5, followup: giorno(2), stato: 'contattato', assegnato_a: 'owner@example.org', campi: { 'o-mail': 'nuovo@lead.example' } }, AMM_RETI);
    expect(r.stato).toBe(201);
    const id = r.corpo.id as string;
    const t = finto.task.get(id)!;
    expect(t.lista).toBe(LO);
    expect(t.t!.stato).toBe('contattato');
    expect(t.t!.assegnatari).toEqual(['501']);
    expect(campiDi(finto, id)).toMatchObject({ 'o-biz': 'o-reti', 'o-val': 1200.5, 'o-mail': 'nuovo@lead.example' });
    expect(finto.task.get(id)!.t!.campi.find((c) => c.id === 'o-fu')!.value).toBe(mezzanotteDi(giorno(2)).getTime());
    const reg = (await audit()).find((x) => x.azione === 'lead.creato')!;
    expect(reg).toMatchObject({ oggetto: id, business: RETI, chi: 'amm-reti' });
    expect(JSON.stringify(reg.dettagli)).not.toMatch(/Nuovo Lead|nuovo@lead|1200/);
    // Senza stato: la prima colonna.
    const senza = await scrivi(a, 'POST', '/crm/lead', { pipeline: 'b2b', nome: 'Altro', business: RETI });
    expect((await leggi(a, `/crm/lead/${senza.corpo.id}`)).corpo.stato).toBe('nuovo');
  });

  it('permessi e ambito: assistenza 403, attività fuori ambito 403, campi obbligatori 400, valori sbagliati 400/422', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const base = { pipeline: 'outreach', nome: 'Lead', business: RETI };
    expect((await scrivi(a, 'POST', '/crm/lead', base, ASS_RETI)).stato).toBe(403);
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, business: VISUAL }, AMM_RETI)).stato).toBe(403);
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, business: 'sconosciuta' }, OWNER)).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead', { pipeline: 'outreach', business: RETI })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, nome: '   ' })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, pipeline: 'altra' })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, stato: 'inventato' })).corpo.codice).toBe('stato_sconosciuto');
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, followup: '2026-13-45' })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, campi: { 'o-mail': 'non-una-mail' } })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead', { ...base, assegnato_a: 'nessuno@example.org' })).corpo.codice).toBe('assegnatario_sconosciuto');
    expect(create(finto, LO)).toHaveLength(0);
  });

  it('un campo mancante spegne solo la sua funzione e le scritture che lo usano rispondono 422 senza scrivere (fail closed)', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    // pre-CLIENTI-B2B non ha data_followup.
    const r = await scrivi(a, 'POST', '/crm/lead', { pipeline: 'b2b', nome: 'Lead B', business: RETI, followup: giorno(1) });
    expect(r.stato).toBe(422);
    expect(r.corpo.codice).toBe('campo_non_scrivibile');
    expect(create(finto, LB)).toHaveLength(0);
    expect((await scrivi(a, 'PATCH', '/crm/lead/b1', { followup: giorno(1) })).corpo.codice).toBe('campo_non_scrivibile');
    // Lo stesso lead senza promemoria si crea.
    expect((await scrivi(a, 'POST', '/crm/lead', { pipeline: 'b2b', nome: 'Lead B', business: RETI })).stato).toBe(201);
    // Valore ambiguo (due campi "value"): non si scrive.
    finto.campiPerLista.set(LO, [...CAMPI_O(), campo('o-val2', 'value', 'currency')]);
    const { app: a2 } = await app({ clickup: finto });
    expect((await scrivi(a2, 'PATCH', '/crm/lead/o2', { valore: 10 })).corpo.codice).toBe('campo_non_scrivibile');
  });

  it('cambio stato (anche trascinando), nome, promemoria, valore, campi e assegnatario', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'PATCH', '/crm/lead/o2', { stato: 'contattato', nome: 'Camping Blu 2', valore: 2500, followup: giorno(5), campi: { 'o-note': 'una nota' }, assegnato_a: 'ass-reti@example.org' });
    expect(r.stato).toBe(200);
    expect((r.corpo.modificati as string[]).sort()).toEqual(['Note', 'assegnatario', 'data_followup', 'nome', 'stato', 'value']);
    const d = (await leggi(a, '/crm/lead/o2')).corpo;
    expect(d).toMatchObject({ nome: 'Camping Blu 2', stato: 'contattato', valore: 2500, followup: giorno(5), assegnato_a: 'ass-reti@example.org' });
    const reg = (await audit()).filter((x) => x.azione === 'lead.modificato');
    expect(reg).toHaveLength(1);
    expect(reg[0]!.dettagli).toMatchObject({ pipeline: 'outreach', stato: 'contattato' });
    expect(JSON.stringify(reg[0]!.dettagli)).not.toMatch(/Camping|una nota|2500/);
    // Togliere promemoria e assegnatario; nessuna modifica = nessuna scrittura né registro.
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { followup: null, assegnato_a: null })).corpo.modificati).toEqual(['assegnatario', 'data_followup']);
    const n = finto.aggiornamenti.length + finto.campiImpostati.length;
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { stato: 'contattato' })).corpo.modificati).toEqual([]);
    expect(finto.aggiornamenti.length + finto.campiImpostati.length).toBe(n);
  });

  it('permessi: assistenza cambia solo il promemoria; valore e stato no; fuori ambito 404; richieste vuote 400', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { followup: giorno(4) }, ASS_RETI)).stato).toBe(200);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { stato: 'contattato' }, ASS_RETI)).stato).toBe(403);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { valore: 5 }, ASS_RETI)).stato).toBe(403);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { valore: 5 }, AMM_RETI)).stato).toBe(200);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o3', { stato: 'contattato' }, AMM_RETI)).stato).toBe(404);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o6', { stato: 'contattato' }, AMM_RETI)).stato).toBe(404);
    expect((await scrivi(a, 'PATCH', '/crm/lead/c-dup', { nome: 'x' })).stato).toBe(404);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', {})).stato).toBe(400);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { stato: 'inventato' })).corpo.codice).toBe('stato_sconosciuto');
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { campi: { 'o-biz': 'o-visual' } })).stato).toBe(400);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { campi: { 'campo-che-non-esiste': 'x' } })).stato).toBe(400);
  });

  it('il cambio di attività è solo dell\'owner con accesso recente', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { business: VISUAL }, AMM_RETI)).stato).toBe(403);
    const vecchio = await scrivi(a, 'PATCH', '/crm/lead/o2', { business: VISUAL }, OWNER);
    expect(vecchio.stato).toBe(401);
    expect(vecchio.corpo.rifai_login).toBe(true);
    expect((await leggi(a, '/crm/lead/o2')).corpo.business).toBe(RETI);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o2', { business: VISUAL }, OWNER_RECENTE)).stato).toBe(200);
    expect((await leggi(a, '/crm/lead/o2')).corpo.business).toBe(VISUAL);
  });

  it('ClickUp rifiuta un valore (400): 422 senza il valore nel messaggio', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.faiFallire = () => new ErroreClickUp(400, 'valore Hotel Aurora non valido');
    const r = await scrivi(a, 'PATCH', '/crm/lead/o2', { valore: 10 });
    expect(r.stato).toBe(422);
    expect(r.testo).not.toContain('Hotel Aurora');
  });
});

describe('note come commenti', () => {
  it('si scrivono e si leggono in ordine; assistenza può scrivere; il registro ha solo la lunghezza', async () => {
    const { finto } = scenario();
    finto.commentiDi.set('o1', [{ id: 'k0', testo: 'prima nota', autore: 'elia', data: new Date(Date.now() - 3_600_000) }]);
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'POST', '/crm/lead/o1/note', { testo: 'TESTO-DELLA-NOTA' }, ASS_RETI)).stato).toBe(201);
    const note = (await leggi(a, '/crm/lead/o1/note')).corpo.note as { testo: string }[];
    expect(note.map((n) => n.testo)).toEqual(['prima nota', 'TESTO-DELLA-NOTA']);
    const reg = (await audit()).find((x) => x.azione === 'lead.nota')!;
    expect(reg.dettagli).toEqual({ lunghezza: 16 });
    expect((await scrivi(a, 'POST', '/crm/lead/o1/note', { testo: '   ' })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead/o1/note', { testo: 'ok\u0000no' })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead/o3/note', { testo: 'x' }, AMM_RETI)).stato).toBe(404);
    expect((await leggi(a, '/crm/lead/o3/note', AMM_RETI)).stato).toBe(404);
  });
});

describe('Da fare oggi / scaduti e statistiche', () => {
  it('scaduti, oggi e prossimi 7 giorni dei soli lead aperti con promemoria; solo conteggio; miei; ambito', async () => {
    const { finto } = scenario();
    finto.aggiungiCrm(LO, { id: 'o12', nome: 'Fra due settimane', stato: { nome: 'contattato', tipo: 'custom' }, campi: { 'o-biz': 'reti', 'o-fu': ms(giorno(14)) } });
    finto.aggiungiCrm(LO, { id: 'o13', nome: 'Chiuso con promemoria vecchio', stato: { nome: 'rifiutato', tipo: 'done' }, campi: { 'o-biz': 'reti', 'o-fu': ms(giorno(-9)) } });
    const { app: a } = await app({ clickup: finto });
    const r = (await leggi(a, '/crm/da-fare')).corpo;
    expect((r.scaduti as { id: string }[]).map((l) => l.id)).toEqual(['o1']);
    expect((r.oggi as { id: string }[]).map((l) => l.id)).toEqual(['o2']);
    expect((r.prossimi as { id: string }[]).map((l) => l.id)).toEqual(['o3']);
    expect([r.n_scaduti, r.n_oggi, r.n_prossimi]).toEqual([1, 1, 1]);
    const conteggio = (await leggi(a, '/crm/da-fare?solo_conteggio=true')).corpo;
    expect([conteggio.n_scaduti, conteggio.n_oggi, conteggio.scaduti]).toEqual([1, 1, []]);
    expect(((await leggi(a, '/crm/da-fare?mie=true')).corpo.scaduti as { id: string }[]).map((l) => l.id)).toEqual(['o1']);
    expect((await leggi(a, '/crm/da-fare?mie=true')).corpo.n_oggi).toBe(0);
    const amm = (await leggi(a, '/crm/da-fare', AMM_RETI)).corpo;
    expect([amm.n_scaduti, amm.n_oggi, amm.n_prossimi]).toEqual([1, 1, 0]);
    expect((await leggi(a, '/crm/da-fare?pipeline=b2b')).corpo.n_scaduti).toBe(0);
  });

  it('statistiche: conteggi, valori e tassi di conversione per pipeline e totale; l\'assistenza senza valori', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const s = (await leggi(a, '/crm/statistiche')).corpo;
    const o = s.pipeline[0];
    expect(o).toMatchObject({ chiave: 'outreach', lead: 11, aperti: { n: 8, valore: 10000 }, vinti: { n: 1, valore: 1000 }, persi: { n: 1, valore: 500 }, esclusi: { n: 1 } });
    expect(o.tasso_conversione).toBe(50);
    expect(o.tasso_su_lead).toBe(10);
    expect(s.pipeline[1]).toMatchObject({ chiave: 'b2b', lead: 3, aperti: { n: 2, valore: 8000 }, vinti: { n: 1, valore: 4000 }, persi: { n: 0 }, tasso_conversione: 100 });
    expect(s.totale).toMatchObject({ lead: 14, vinti: { n: 2, valore: 5000 } });
    const per = await leggi(a, `/crm/statistiche?business=${RETI}&pipeline=outreach`);
    expect(per.corpo.pipeline).toHaveLength(1);
    expect(per.corpo.pipeline[0].lead).toBe(7);
    const ass = (await leggi(a, '/crm/statistiche', ASS_RETI)).corpo;
    expect(ass.totale.aperti.valore).toBeNull();
    expect(ass.pipeline[0].per_stato.every((x: { valore: number | null }) => x.valore === null)).toBe(true);
  });
});

describe('conversione in cliente (#144): per copia, idempotente', () => {
  it('B2B: crea la scheda in CLIENTI con nome, Azienda, email, telefono e Business; il lead va in "acquisito" con il commento; il lead resta dov\'è', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/crm/lead/b1/converti', {});
    expect(r.stato).toBe(201);
    expect(r.corpo).toMatchObject({ stato: 'acquisito', scartati: [] });
    const cid = r.corpo.cliente_task_id as string;
    const cliente = finto.task.get(cid)!;
    expect(cliente.lista).toBe(CLIENTI);
    expect(cliente.t!.nome).toBe('Studio Legale Neri');
    expect(cliente.t!.stato).toBe('in lavorazione');
    expect(campiDi(finto, cid)).toMatchObject({ 'f-az': 'Neri Associati SRL', 'f-mail': 'neri@studio.example', 'f-tel': '+393477654321', 'f-biz': 'o-reti' });
    // Il lead non si sposta: stessa lista, nuovo stato, commento senza dati.
    expect(finto.aggiornamenti.find((x) => x.taskId === 'b1')!.mod.stato).toBe('acquisito');
    expect(finto.commentiAggiunti.filter((c) => c.taskId === 'b1')).toHaveLength(1);
    expect(finto.commentiAggiunti[0]!.testo).toBe(`Convertito in cliente il ${giornoRomaDi(new Date()).split('-').reverse().join('/')}`);
    expect(finto.task.get('b1')).toBeUndefined();
    expect((await leggi(a, '/crm/lead/b1')).corpo).toMatchObject({ stato: 'acquisito', categoria: 'vinto', convertibile: true });
    const reg = (await audit()).find((x) => x.azione === 'lead.convertito')!;
    expect(reg).toMatchObject({ oggetto: 'b1', business: RETI });
    expect(reg.dettagli).toMatchObject({ pipeline: 'b2b', cliente: cid });
    expect(JSON.stringify(reg.dettagli)).not.toMatch(/Neri|neri@/);
  });

  it('Lead-Outreach: telefono da "Tel", stato di acquisizione "acquisito"', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/crm/lead/o1/converti', {});
    expect(r.stato).toBe(201);
    expect(r.corpo.stato).toBe('acquisito');
    expect(campiDi(finto, r.corpo.cliente_task_id)).toMatchObject({ 'f-mail': 'aurora@hotel.example', 'f-tel': '+393331234567' });
  });

  it('idempotente: la seconda volta 409 gia_convertito e nessun secondo cliente; anche con due clic insieme', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const [x, y] = await Promise.all([scrivi(a, 'POST', '/crm/lead/b1/converti', {}), scrivi(a, 'POST', '/crm/lead/b1/converti', {})]);
    expect([x.stato, y.stato].sort()).toEqual([201, 409]);
    expect(create(finto, CLIENTI)).toHaveLength(1);
    const ancora = await scrivi(a, 'POST', '/crm/lead/b1/converti', {});
    expect(ancora.stato).toBe(409);
    expect(ancora.corpo.codice).toBe('gia_convertito');
    expect(create(finto, CLIENTI)).toHaveLength(1);
  });

  it('doppione (#96, #98): all\'owner il link alla scheda, agli altri solo "cliente già presente"; il lead non si muove', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const amm = await scrivi(a, 'POST', '/crm/lead/o9/converti', {}, AMM_RETI);
    expect(amm.stato).toBe(409);
    expect(amm.corpo.codice).toBe('cliente_gia_presente');
    expect(amm.corpo.id).toBeUndefined();
    const own = await scrivi(a, 'POST', '/crm/lead/o9/converti', {});
    expect(own.stato).toBe(409);
    expect(own.corpo.id).toBe('c-dup');
    expect(create(finto, CLIENTI)).toHaveLength(0);
    expect(finto.aggiornamenti.find((x) => x.taskId === 'o9')).toBeUndefined();
    expect(finto.commentiAggiunti).toHaveLength(0);
    expect((await leggi(a, '/crm/lead/o9')).corpo.stato).toBe('qualificato');
  });

  it('ClickUp giù a metà: il cliente resta, il clic successivo riprende senza creare un secondo cliente', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.faiFallire = (op, arg) => (op === 'aggiorna' && arg.taskId === 'b1' ? new ErroreClickUp(0, 'ClickUp giù') : undefined);
    const prima = await scrivi(a, 'POST', '/crm/lead/b1/converti', {});
    expect(prima.stato).toBe(502);
    expect(create(finto, CLIENTI)).toHaveLength(1);
    expect(finto.commentiAggiunti).toHaveLength(0);
    finto.faiFallire = undefined;
    const dopo = await scrivi(a, 'POST', '/crm/lead/b1/converti', {});
    expect(dopo.stato).toBe(201);
    expect(dopo.corpo.cliente_task_id).toBe(create(finto, CLIENTI)[0]![0]);
    expect(create(finto, CLIENTI)).toHaveLength(1);
    expect(finto.commentiAggiunti).toHaveLength(1);
  });

  it('un dato storico non valido non blocca la conversione: si dice quale campo non è stato copiato', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/crm/lead/o10/converti', {});
    expect(r.stato).toBe(201);
    expect(r.corpo.scartati).toEqual(['Tel']);
    expect(campiDi(finto, r.corpo.cliente_task_id)['f-tel']).toBeUndefined();
    expect(campiDi(finto, r.corpo.cliente_task_id)['f-mail']).toBe('storto@esempio.example');
  });

  it('permessi e casi limite: assistenza 403; fuori ambito 404; senza attività serve la scelta; senza stato di acquisizione 422', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'POST', '/crm/lead/b1/converti', {}, ASS_RETI)).stato).toBe(403);
    expect((await scrivi(a, 'POST', '/crm/lead/o11/converti', {}, AMM_RETI)).stato).toBe(404);
    const senza = await scrivi(a, 'POST', '/crm/lead/o6/converti', {});
    expect(senza.stato).toBe(422);
    expect(senza.corpo.codice).toBe('business_mancante');
    expect((await scrivi(a, 'POST', '/crm/lead/o6/converti', { business: RETI })).stato).toBe(201);
    expect((await scrivi(a, 'POST', '/crm/lead/o6/converti', { business: RETI }, AMM_RETI)).stato).toBe(404);
    finto.statiPerLista.set(LB, STATI_B.filter((s) => s.nome !== 'acquisito'));
    const { app: a2 } = await app({ clickup: finto });
    const r = await scrivi(a2, 'POST', '/crm/lead/b2/converti', {});
    expect(r.stato).toBe(422);
    expect(r.corpo.codice).toBe('stato_acquisizione_mancante');
    expect(create(finto, CLIENTI).length).toBe(1);
  });
});

describe('conversione: categorie dello stato e commento riservato', () => {
  it('un lead già nello stato di acquisizione ma non ancora convertito è convertibile e si converte; poi 409; il lead non cambia stato', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await leggi(a, '/crm/lead/o4')).corpo).toMatchObject({ categoria: 'vinto', convertibile: true });
    const r = await scrivi(a, 'POST', '/crm/lead/o4/converti', {});
    expect(r.stato).toBe(201);
    expect(r.corpo.stato).toBe('acquisito');
    expect(campiDi(finto, r.corpo.cliente_task_id)['f-biz']).toBe('o-reti');
    // Già nello stato di acquisizione: nessuna scrittura di stato, solo il commento.
    expect(finto.aggiornamenti.find((x) => x.taskId === 'o4')).toBeUndefined();
    expect(finto.commentiAggiunti.filter((c) => c.taskId === 'o4')).toHaveLength(1);
    const ancora = await scrivi(a, 'POST', '/crm/lead/o4/converti', {});
    expect([ancora.stato, ancora.corpo.codice]).toEqual([409, 'gia_convertito']);
    expect(create(finto, CLIENTI)).toHaveLength(1);
  });

  it('un lead perso o chiuso non è convertibile e la conversione è rifiutata senza creare nulla', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    for (const id of ['o5', 'o7']) {
      expect((await leggi(a, `/crm/lead/${id}`)).corpo.convertibile, id).toBe(false);
      const r = await scrivi(a, 'POST', `/crm/lead/${id}/converti`, {});
      expect([id, r.stato, r.corpo.codice]).toEqual([id, 409, 'lead_non_convertibile']);
    }
    expect(create(finto, CLIENTI)).toHaveLength(0);
    expect(finto.commentiAggiunti).toHaveLength(0);
    expect(finto.aggiornamenti).toHaveLength(0);
  });

  it('una nota che inizia con il testo riservato alla conversione è rifiutata (400) e non blocca la conversione vera', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    for (const testo of ['Convertito in cliente il 01/01/2026', '  Convertito in cliente il 01/01/2026 (prova)']) {
      const r = await scrivi(a, 'POST', '/crm/lead/b1/note', { testo });
      expect([r.stato, r.corpo.codice]).toEqual([400, 'nota_riservata']);
    }
    expect(finto.commentiAggiunti).toHaveLength(0);
    // Una nota normale che cita la conversione in mezzo al testo è ammessa.
    expect((await scrivi(a, 'POST', '/crm/lead/b1/note', { testo: 'Da convertito in cliente il prossimo mese' })).stato).toBe(201);
    expect((await scrivi(a, 'POST', '/crm/lead/b1/converti', {})).stato).toBe(201);
  });
});

describe('stato di acquisizione "acquisito" (#147), Azienda (#146.5), campi tecnici nascosti (#146.4)', () => {
  it('"contratto firmato" vale solo come ripiego se la lista non ha "acquisito"', async () => {
    const { finto } = scenario();
    finto.statiPerLista.set(LO, [st('nuovo', 'open', 0), st('contattato', 'custom', 1), st('contratto firmato', 'done', 2), st('perso', 'done', 3)]);
    const { app: a } = await app({ clickup: finto });
    const p = (await leggi(a, '/crm/pipeline')).corpo.pipeline;
    expect(p[0].stato_acquisizione).toBe('contratto firmato');
    expect(p[1].stato_acquisizione).toBe('acquisito');
    // Con entrambi gli stati nella lista vale "acquisito"; "contratto firmato" è un normale stato concluso.
    finto.statiPerLista.set(LO, [...STATI_O, st('contratto firmato', 'done', 7)]);
    const { app: a2 } = await app({ clickup: finto });
    const q = (await leggi(a2, '/crm/pipeline')).corpo.pipeline[0];
    expect(q.stato_acquisizione).toBe('acquisito');
    expect(q.stati.find((x: { nome: string }) => x.nome === 'contratto firmato').categoria).toBe('perso');
  });

  it('la conversione copia Azienda da Lead-Outreach se la lista ha il campo; se manca resta vuota', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/crm/lead/o1/converti', {});
    expect(r.stato).toBe(201);
    expect(campiDi(finto, r.corpo.cliente_task_id)['f-az']).toBe('Aurora SRL');
    // Lista senza il campo Azienda: la scheda nasce senza, e la conversione riesce.
    finto.campiPerLista.set(LO, CAMPI_O().filter((c) => c.name !== 'Azienda'));
    finto.aggiungiCrm(LO, { id: 'o20', nome: 'Senza Azienda', stato: { nome: 'qualificato', tipo: 'custom' }, campi: { 'o-biz': 'reti', 'o-az': 'NON-DEVE-ENTRARE' } });
    const { app: a2 } = await app({ clickup: finto });
    const v = await scrivi(a2, 'POST', '/crm/lead/o20/converti', {});
    expect(v.stato).toBe(201);
    expect(campiDi(finto, v.corpo.cliente_task_id)['f-az']).toBeUndefined();
  });

  it('Respondent ID, lead_id, link_q_b2b, lead_w e AREA non compaiono nella scheda; non si possono scrivere; gli altri campi sì', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    for (const [id, nascosti, visibili] of [['o1', ['Respondent ID', 'lead_id', 'AREA'], ['Azienda', 'Tel', 'email-precliente']], ['b1', ['link_q_b2b', 'lead_w'], ['profilo', 'Azienda']]] as const) {
      const nomi = ((await leggi(a, `/crm/lead/${id}`)).corpo.campi as { nome: string }[]).map((c) => c.nome);
      for (const n of nascosti) expect(nomi, `${id} ${n}`).not.toContain(n);
      for (const n of visibili) expect(nomi, `${id} ${n}`).toContain(n);
    }
    const r = await scrivi(a, 'PATCH', '/crm/lead/o1', { campi: { 'o-resp': 'altro' } });
    expect([r.stato, r.corpo.errore]).toEqual([400, 'Campo non modificabile']);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o1', { campi: { 'o-area': 'o-privato' } })).stato).toBe(400);
    expect((await scrivi(a, 'PATCH', '/crm/lead/o1', { campi: { 'o-az': 'Nuova SRL' } })).stato).toBe(200);
  });
});

describe('duplicati dei clienti', () => {
  it('raggruppa le schede con la stessa P.IVA o email nell\'ambito di chi chiede', async () => {
    const { finto } = scenario();
    finto.aggiungiCrm(CLIENTI, { id: 'c-dup2', nome: 'Secondo', campi: { 'f-biz': 'reti', 'f-mail': 'DUP@esempio.example' } });
    finto.aggiungiCrm(CLIENTI, { id: 'c-p1', nome: 'Pivato uno', campi: { 'f-biz': 'visual', 'f-piva': 'IT12345678903' } });
    finto.aggiungiCrm(CLIENTI, { id: 'c-p2', nome: 'Pivato due', campi: { 'f-biz': 'reti', 'f-piva': '12345678903' } });
    finto.aggiungiCrm(CLIENTI, { id: 'c-ref', nome: 'Referente', parent: 'c-dup', campi: { 'f-mail': 'dup@esempio.example' } });
    const { app: a } = await app({ clickup: finto });
    const r = (await leggi(a, '/clienti-duplicati')).corpo.duplicati as { motivo: string; schede: { id: string }[] }[];
    expect(r.map((g) => g.motivo).sort()).toEqual(['email', 'partita_iva']);
    expect(r.find((g) => g.motivo === 'email')!.schede.map((s) => s.id).sort()).toEqual(['c-dup', 'c-dup2']);
    // L'amministrazione di reti vede il gruppo email (entrambe reti) ma non vede le due P.IVA di attività diverse come doppione.
    const amm = (await leggi(a, '/clienti-duplicati', AMM_RETI)).corpo.duplicati as { motivo: string }[];
    expect(amm.map((g) => g.motivo)).toEqual(['email']);
    expect((await leggi(a, '/clienti-duplicati', SENZA_ATTIVITA)).corpo.duplicati).toEqual([]);
  });
});

describe('email singola dal portale (Brevo transazionale, dati solo in RAM)', () => {
  const email = { oggetto: 'Proposta per Hotel Aurora', testo: 'Buongiorno,\n\nTESTO-DELL-EMAIL <b>grassetto</b>\n\nA presto' };

  it('al lead: Brevo con copia nascosta, testo con escape e firma dello studio, commento senza dati, registro con solo la copia nascosta', async () => {
    await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.dati', $1::jsonb)`, [JSON.stringify({ ragione_sociale: 'Studio Prova', email: 'info@studio-prova.example' })]);
    const { finto } = scenario();
    const brevo = creaClienteEmailFinto();
    const { app: a } = await app({ clickup: finto, env: BREVO, email: brevo });
    const r = await scrivi(a, 'POST', '/crm/lead/o1/email', email);
    expect(r.stato).toBe(201);
    expect(r.corpo).toMatchObject({ inviata: true, copia_nascosta: true, commento_scritto: true });
    expect(brevo.inviate).toHaveLength(1);
    const m = brevo.inviate[0]!;
    expect(m.a).toEqual([{ email: 'aurora@hotel.example' }]);
    expect(m.bcc).toEqual([{ email: 'amministrazione@studio-prova.example' }]);
    expect(m.mittente).toEqual({ email: 'info@studio-prova.example', nome: 'Studio Prova' });
    expect(m.oggetto).toBe(email.oggetto);
    expect(m.html).toContain('&lt;b&gt;grassetto&lt;/b&gt;');
    expect(m.html).not.toContain('<b>grassetto');
    expect(m.html).toContain('Studio Prova');
    expect(finto.commentiAggiunti.map((c) => c.testo)).toEqual([expect.stringMatching(/^Email inviata il \d\d\/\d\d\/\d{4}$/)]);
    const reg = (await audit()).find((x) => x.azione === 'lead.email')!;
    expect(reg.dettagli).toEqual({ copia_nascosta: true });
  });

  it('al cliente: indirizzo dalla scheda; permessi e ambito', async () => {
    const { finto } = scenario();
    finto.aggiungiCrm(CLIENTI, { id: 'c-reti', nome: 'Cliente Reti', campi: { 'f-biz': 'reti', 'f-mail': 'cliente@reti.example' } });
    finto.aggiungiCrm(CLIENTI, { id: 'c-vis', nome: 'Cliente Visual', campi: { 'f-biz': 'visual', 'f-mail': 'cliente@visual.example' } });
    const brevo = creaClienteEmailFinto();
    const { app: a } = await app({ clickup: finto, env: BREVO, email: brevo });
    expect((await scrivi(a, 'POST', '/clienti/c-reti/email', email, AMM_RETI)).stato).toBe(201);
    expect(brevo.inviate[0]!.a).toEqual([{ email: 'cliente@reti.example' }]);
    expect((await scrivi(a, 'POST', '/clienti/c-reti/email', email, ASS_RETI)).stato).toBe(403);
    expect((await scrivi(a, 'POST', '/clienti/c-vis/email', email, AMM_RETI)).stato).toBe(404);
    expect((await scrivi(a, 'POST', '/crm/lead/o3/email', email, AMM_RETI)).stato).toBe(404);
    expect((await scrivi(a, 'POST', '/crm/lead/o1/email', email, ASS_RETI)).stato).toBe(403);
    expect(brevo.inviate).toHaveLength(1);
  });

  it('errori: destinatario senza email 422, Brevo non configurato 409, rifiutata 502, esito incerto 502 segnalato, testo vuoto 400; nessun invio parziale', async () => {
    const { finto } = scenario();
    const brevo = creaClienteEmailFinto();
    const { app: a } = await app({ clickup: finto, env: BREVO, email: brevo });
    expect((await scrivi(a, 'POST', '/crm/lead/o2/email', email)).corpo.codice).toBe('email_destinatario_mancante');
    expect((await scrivi(a, 'POST', '/crm/lead/o1/email', { oggetto: '', testo: 'x' })).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/crm/lead/o1/email', { oggetto: 'x', testo: '' })).stato).toBe(400);
    brevo.fallisci('rifiutata');
    const rif = await scrivi(a, 'POST', '/crm/lead/o1/email', email);
    expect([rif.stato, rif.corpo.codice]).toEqual([502, 'email_non_inviata']);
    brevo.fallisci('tempo_scaduto');
    const inc = await scrivi(a, 'POST', '/crm/lead/o1/email', email);
    expect([inc.stato, inc.corpo.codice, inc.corpo.esito_incerto]).toEqual([502, 'email_esito_incerto', true]);
    brevo.fallisci('dati_non_validi');
    expect((await scrivi(a, 'POST', '/crm/lead/o1/email', email)).corpo.codice).toBe('email_non_valida');
    expect(brevo.inviate).toHaveLength(0);
    expect(finto.commentiAggiunti).toHaveLength(0);
    expect((await audit()).filter((x) => x.azione === 'lead.email')).toHaveLength(0);
    // Senza chiave di Brevo.
    const { app: a2 } = await app({ clickup: finto });
    expect((await scrivi(a2, 'POST', '/crm/lead/o1/email', email)).corpo.codice).toBe('email_non_configurata');
  });

  it('il commento di invio che non si scrive non annulla l\'invio: avviso nell\'esito', async () => {
    const { finto } = scenario();
    const brevo = creaClienteEmailFinto();
    const { app: a } = await app({ clickup: finto, env: BREVO, email: brevo });
    const originale = finto.aggiungiCommento.bind(finto);
    finto.aggiungiCommento = async () => {
      throw new ErroreClickUp(0, 'ClickUp giù');
    };
    const r = await scrivi(a, 'POST', '/crm/lead/o1/email', email);
    expect(r.stato).toBe(201);
    expect(r.corpo.commento_scritto).toBe(false);
    expect(brevo.inviate).toHaveLength(1);
    finto.aggiungiCommento = originale;
  });
});

describe('viste salvate (nessuna migrazione: tabella impostazioni)', () => {
  it('si salvano, si elencano (proprie e condivise altrui), il filtro è ripulito dai dati personali; si eliminano solo le proprie', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const v = await scrivi(a, 'POST', '/viste', { sezione: 'trattative', nome: 'Reti caldi', filtro: { pipeline: 'outreach', business: RETI, chiusi: true, q: 'Hotel Aurora', assegnato: 'owner@example.org' }, condivisa: false }, OWNER);
    expect(v.stato).toBe(201);
    const cond = await scrivi(a, 'POST', '/viste', { sezione: 'trattative', nome: 'Condivisa', filtro: { stato: 'proposta' }, condivisa: true }, AMM_RETI);
    expect(cond.stato).toBe(201);
    const proprie = (await leggi(a, '/viste?sezione=trattative', OWNER)).corpo.viste as { id: string; nome: string; mia: boolean; filtro: Record<string, unknown> }[];
    expect(proprie.map((x) => x.nome)).toEqual(['Condivisa', 'Reti caldi']);
    expect(proprie.find((x) => x.nome === 'Reti caldi')!.filtro).toEqual({ pipeline: 'outreach', business: RETI, chiusi: true });
    expect((await leggi(a, '/viste?sezione=trattative', ASS_RETI)).corpo.viste.map((x: { nome: string }) => x.nome)).toEqual(['Condivisa']);
    expect((await leggi(a, '/viste?sezione=ticket', OWNER)).corpo.viste).toEqual([]);
    // Una vista altrui (anche condivisa) non si elimina: 404; la propria sì.
    expect((await scrivi(a, 'DELETE', `/viste/${cond.corpo.id}`, undefined, OWNER)).stato).toBe(404);
    expect((await scrivi(a, 'DELETE', `/viste/${cond.corpo.id}`, undefined, AMM_RETI)).stato).toBe(200);
    expect((await leggi(a, '/viste?sezione=trattative', OWNER)).corpo.viste).toHaveLength(1);
    // Nome doppio, sezione sbagliata, nome vuoto.
    expect((await scrivi(a, 'POST', '/viste', { sezione: 'trattative', nome: 'reti caldi' }, OWNER)).corpo.codice).toBe('vista_gia_presente');
    expect((await scrivi(a, 'POST', '/viste', { sezione: 'boh', nome: 'x' }, OWNER)).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/viste', { sezione: 'trattative', nome: ' ' }, OWNER)).stato).toBe(400);
    expect((await leggi(a, '/viste?sezione=boh')).stato).toBe(400);
    const reg = (await audit()).filter((x) => x.azione.startsWith('vista.'));
    expect(reg.map((x) => x.azione)).toEqual(['vista.salvata', 'vista.salvata', 'vista.eliminata']);
    expect(JSON.stringify(reg)).not.toMatch(/Hotel Aurora|owner@example/);
    expect(JSON.stringify((await admin.query(`SELECT valore FROM impostazioni WHERE chiave LIKE 'crm.viste.%'`)).rows)).not.toMatch(/Hotel Aurora|owner@example/);
  });
});

describe('viste salvate: limite di dimensione', () => {
  it('oltre i 30000 byte di JSON per utente la vista non si salva (409 troppe_viste) e quelle già salvate restano', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const grande = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`campo${i}`, 'x'.repeat(200)]));
    let rifiutata: { stato: number; codice: unknown; n: number } | undefined;
    for (let n = 1; n <= 30 && !rifiutata; n++) {
      const r = await scrivi(a, 'POST', '/viste', { sezione: 'trattative', nome: `Vista ${n}`, filtro: grande }, OWNER);
      if (r.stato !== 201) rifiutata = { stato: r.stato, codice: r.corpo.codice, n };
    }
    expect(rifiutata).toBeDefined();
    expect(rifiutata!.stato).toBe(409);
    expect(rifiutata!.codice).toBe('troppe_viste');
    // Rifiutata per dimensione, non per il numero massimo di viste.
    expect(rifiutata!.n).toBeLessThan(30);
    const salvate = (await leggi(a, '/viste?sezione=trattative')).corpo.viste as unknown[];
    expect(salvate).toHaveLength(rifiutata!.n - 1);
    const righe = (await admin.query(`SELECT valore FROM impostazioni WHERE chiave LIKE 'crm.viste.%'`)).rows;
    expect(Buffer.byteLength(JSON.stringify(righe[0].valore), 'utf8')).toBeLessThanOrEqual(30000);
    // Una vista piccola dopo il rifiuto non entra comunque se manca spazio, ma eliminarne una libera spazio.
    const prima = salvate[0] as { id: string };
    expect((await scrivi(a, 'DELETE', `/viste/${prima.id}`, undefined, OWNER)).stato).toBe(200);
    expect((await scrivi(a, 'POST', '/viste', { sezione: 'trattative', nome: 'Piccola', filtro: { pipeline: 'b2b' } }, OWNER)).stato).toBe(201);
  });
});

describe('OTP step-up (#112): tutte le rotte nuove lo chiedono', () => {
  it('senza OTP recente 401 otp_richiesto, anche in lettura', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto, otp: true });
    const scaduto = cookie(['owner'], null, 'owner', 3600);
    for (const [m, u] of [['GET', '/crm/pipeline'], ['GET', '/crm/lead'], ['GET', '/crm/da-fare'], ['POST', '/crm/lead/b1/converti'], ['POST', '/crm/lead/o1/email'], ['POST', '/clienti/c-dup/email'], ['GET', '/viste?sezione=clienti']] as const) {
      const r = await a.inject({ method: m, url: `/dashboard/api${u}`, headers: { ...scaduto, 'x-richiesta': 'portale' }, payload: m === 'POST' ? ({} as never) : undefined });
      expect([m, u, r.statusCode, r.json().codice]).toEqual([m, u, 401, 'otp_richiesto']);
    }
    expect(create(finto, CLIENTI)).toHaveLength(0);
    const ok = await a.inject({ method: 'GET', url: '/dashboard/api/crm/pipeline', headers: cookie(['owner'], null, 'owner', 30) });
    expect(ok.statusCode).toBe(200);
  });
});

describe('guardie comuni', () => {
  it('senza sessione 401, senza intestazione del portale 403', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    for (const u of ['/crm/pipeline', '/crm/lead', '/crm/lead/o1', '/crm/lead/o1/note', '/crm/da-fare', '/crm/statistiche', '/clienti-duplicati', '/viste?sezione=clienti']) {
      expect((await a.inject({ method: 'GET', url: `/dashboard/api${u}` })).statusCode, u).toBe(401);
    }
    for (const [m, u] of [['POST', '/crm/lead'], ['PATCH', '/crm/lead/o1'], ['POST', '/crm/lead/o1/note'], ['POST', '/crm/lead/o1/converti'], ['POST', '/crm/lead/o1/email'], ['POST', '/viste']] as const) {
      expect((await a.inject({ method: m, url: `/dashboard/api${u}`, headers: OWNER, payload: {} as never })).statusCode, u).toBe(403);
    }
    // Id con caratteri strani: 404, mai una richiesta a ClickUp.
    const prima = finto.chiamate;
    expect((await leggi(a, '/crm/lead/..%2F..')).stato).toBe(404);
    expect((await leggi(a, '/crm/lead/' + 'x'.repeat(100))).stato).toBe(404);
    expect(finto.chiamate).toBe(prima);
  });
});

describe('nessun dato personale nei log né nel DB (#59, #74, #97)', () => {
  it('letture, scritture, conversione, email ed errori non lasciano nomi, email o testi', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = scenario();
    const brevo = creaClienteEmailFinto();
    const { app: a } = await app({ clickup: finto, logger, env: BREVO, email: brevo });
    await leggi(a, '/crm/pipeline');
    await leggi(a, '/crm/lead');
    await leggi(a, '/crm/lead/o1');
    await leggi(a, '/crm/lead?q=aurora');
    await leggi(a, '/crm/da-fare');
    await leggi(a, '/crm/statistiche');
    await leggi(a, '/clienti-duplicati');
    await scrivi(a, 'POST', '/crm/lead/o1/note', { testo: 'TESTO-DELLA-NOTA' });
    await scrivi(a, 'PATCH', '/crm/lead/o2', { stato: 'contattato', nome: 'Camping Blu' });
    await scrivi(a, 'POST', '/crm/lead/b1/converti', {});
    await scrivi(a, 'POST', '/crm/lead/o9/converti', {});
    await scrivi(a, 'POST', '/crm/lead/o10/converti', {});
    await scrivi(a, 'POST', '/crm/lead/o1/email', { oggetto: 'Per Hotel Aurora', testo: 'TESTO-DELL-EMAIL' });
    brevo.fallisci('tempo_scaduto');
    await scrivi(a, 'POST', '/crm/lead/o1/email', { oggetto: 'Per Hotel Aurora', testo: 'TESTO-DELL-EMAIL' });
    finto.faiFallire = () => new ErroreClickUp(400, 'valore Hotel Aurora non valido');
    await scrivi(a, 'PATCH', '/crm/lead/o2', { valore: 10 });
    finto.faiFallire = undefined;
    finto.giu = true;
    await leggi(a, '/crm/lead');
    const tutto = righe.join('\n');
    let db = '';
    for (const t of ['documenti', 'storico', 'eventi_ricevuti', 'audit_log', 'avvisi', 'impostazioni']) db += JSON.stringify((await admin.query(`SELECT * FROM ${t}`)).rows);
    for (const s of SENSIBILI) {
      expect(tutto, `log: ${s}`).not.toContain(s);
      expect(db, `db: ${s}`).not.toContain(s);
    }
  });
});

describe('interfaccia: pipeline, scheda lead, da fare, conversione ed email (stringhe del portale)', () => {
  const S = _perTest.SCRIPT;
  it('le colonne vengono dagli stati di ClickUp: nessuna fase scritta nel portale', () => {
    expect(S).not.toContain('var FASI=');
    expect(S).not.toContain('FASI[');
    expect(S).not.toContain('TIPI[');
    expect(S).toContain("api('/crm/pipeline')");
    expect(S).toContain('pi.stati.filter');
    expect(S).toContain("api('/crm/lead',filtri)");
  });
  it('spostamento anche senza trascinare (WCAG 2.5.7), due pipeline separate, vista kanban ed elenco, viste salvate', () => {
    expect(S).toContain("'aria-label':'Sposta il lead: '+x.nome");
    expect(S).toContain("e.dataTransfer.setData('text/plain',String(x.id))");
    expect(S).toContain("'aria-pressed':on?'true':'false'");
    expect(S).toContain("barraViste('trattative',o,carica)");
    expect(S).toContain('function crm_elencoLead(');
  });
  it('scheda lead: conversione, email, note come commenti, promemoria; "Da fare" con Rimanda e Fatto', () => {
    expect(S).toContain("'/crm/lead/'+enc(d.id)+'/converti'");
    expect(S).toContain("/email'");
    expect(S).toContain("'Converti in cliente'");
    expect(S).toContain("'/crm/lead/'+enc(d.id)+'/note'");
    expect(S).toContain("api('/crm/da-fare',{business:bz()");
    expect(S).toContain("'Rimanda a domani'");
    expect(S).toContain("{followup:null}");
    expect(S).toContain("R.sub==='lead'&&R.id");
  });
  it('il campo url del lead è un link solo con http o https; altrimenti testo semplice', () => {
    expect(S).toContain("/^https?:\\/\\//i.test(u)?E('a',{href:u,");
    expect(S).not.toContain("E('a',{href:String(c.valore)");
  });
  it('Oggi non ha più le azioni sulle attività né sovrascrive il numero di Da fare', () => {
    expect(S).not.toContain("'/attivita/'");
    expect(S).not.toContain("tipo:'attivita'");
    expect(S).not.toContain('S.badge.attivita=D.attivita');
  });
  it('il conteggio del menu Da fare e il pulsante Nuovo usano le rotte nuove', () => {
    expect(S).toContain("api('/crm/da-fare',{mie:'true',solo_conteggio:'true'");
    expect(S).toContain("testo:'Nuovo lead'");
    expect(S).not.toContain("api('/attivita'");
    expect(S).not.toContain("'/opportunita");
  });
});

// Ticketing con il backend in ClickUp (#72, #126, #137-#141): elenco, viste, SLA calcolato dal servizio, scritture, commenti, pacchetti ore.
// ClickUpFinto + Postgres reale; nessun servizio vero. Nessun dato personale nel DB o nei log (#59, #74, #97).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { ErroreClickUp, type CampoLista, type RelazioneCampo } from '../src/clickup.js';
import { LISTA_PACCHETTI_DEFAULT, LISTA_TICKET_DEFAULT } from '../src/config.js';
import { catalogoVariabili } from '../src/config-store.js';
import { leggiSla } from '../src/sla.js';
import { inizioSla, saldoPacchetto, slaTicket, statoDaClickUp } from '../src/ticket.js';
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
const T = LISTA_TICKET_DEFAULT;
const PK = LISTA_PACCHETTI_DEFAULT;
const ORA = Date.now();
const H = 3_600_000;
const GG = 24 * H;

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
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], business: string[] | null, sub: string, extra: Record<string, unknown> = {}) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600, ...extra }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const ASS_RETI = cookie(['assistenza'], [RETI], 'ass-reti');
const AMM_RETI = cookie(['amministrazione'], [RETI], 'amm-reti');
const ASS_HEY = cookie(['assistenza'], [HEY], 'ass-hey');
const SENZA_ATTIVITA = cookie(['assistenza'], [], 'nessuna');

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI_TICKET = (): CampoLista[] => [
  campo('t-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('t-cli', 'cliente-rif', 'tasks'),
  campo('t-piano', 'piano-sla', 'drop_down', ['48h', '3d', '5d', '7d']),
  campo('t-sr', 'scad-risposta', 'date'),
  campo('t-sd', 'scad-risoluzione', 'date'),
  campo('t-min', 'minuti-telefono', 'number'),
  campo('t-pk', 'pacchetto-rif', 'tasks'),
  campo('t-area', 'AREA', 'drop_down', ['privato']),
];
const CAMPI_PACCHETTI = (): CampoLista[] => [
  campo('p-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('p-ore', 'ore-acquistate', 'number'),
  campo('p-cli', 'cliente-rif-p', 'tasks'),
];
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('f-az', 'Azienda', 'short_text'),
  campo('f-piva', 'P.iva', 'short_text'),
  campo('f-mail', 'email lavoro', 'email'),
  campo('f-tel', 'telefono', 'phone'),
  campo('f-prj', 'progetti collegati', 'tasks'),
];

// Dati personali di prova: non devono comparire in DB o log.
const SENSIBILI = ['Mario Rossi', 'mario@rossi.example', 'Gialli Delta', 'Il modem del cliente non si accende', 'Bianchi SRL'];

const rel = (campoId: string, ...target: { id: string; nome?: string }[]): Record<string, RelazioneCampo[]> => ({ [campoId]: target.map((x) => ({ id: x.id, ...(x.nome ? { nome: x.nome } : {}) })) });
const stato = (nome: string, tipo: 'open' | 'done' | 'closed' = 'open') => ({ nome, tipo });

/**
 * Ticket (tutti nella lista T). SLA di partenza: 24 ore la prima risposta e 72 ore la risoluzione, heyciar 48/72 con i piani 48h/3d/5d/7d.
 * t1 reti aperto da 1 ora (giorni scritti uguali al calcolo), t2 reti in lavorazione da 30 ore, t3 reti aperto da 30 ore (risposta scaduta),
 * t4 reti aperto da 21 ore (a rischio), t5 heyciar bozza vecchia di 100 ore, t6 senza Business, t7 visual aperto assegnato a 502, t8 reti risolto,
 * t9 heyciar piano 48h aperto da 10 ore, t10 reti aperto da 1 ora con la scadenza di risposta scritta due giorni fa (la scritta è la fonte, #48, #145).
 */
function scenario(): { finto: ClickUpFinto; creata: Record<string, Date> } {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(T, CAMPI_TICKET());
  finto.campiPerLista.set(PK, CAMPI_PACCHETTI());
  finto.campiPerLista.set('lista-clienti', CAMPI_CLIENTI());
  const creata: Record<string, Date> = {};
  const tk = (id: string, nome: string, o: { biz?: string | null; ore: number; st?: ReturnType<typeof stato>; prio?: number | null; campi?: Record<string, string | null>; relazioni?: Record<string, RelazioneCampo[]>; ass?: string[]; chiusa?: Date }) => {
    creata[id] = new Date(ORA - o.ore * H);
    finto.aggiungiCrm(T, {
      id,
      nome,
      stato: o.st ?? stato('aperto'),
      priorita: o.prio ?? null,
      creata: creata[id],
      modificata: creata[id],
      chiusa: o.chiusa ?? null,
      campi: { ...(o.biz === null ? {} : { 't-biz': o.biz ?? 'reti' }), ...o.campi },
      relazioni: o.relazioni ?? {},
      ...(o.ass ? { assegnatiId: o.ass, assegnati: o.ass.map((i) => (i === '502' ? 'assistente' : 'elia')) } : {}),
    });
  };
  const giorno = (ms: number) => String(ms);
  tk('t1', 'Il modem del cliente non si accende', {
    ore: 1,
    campi: { 't-sr': giorno(ORA - 1 * H + 24 * H), 't-sd': giorno(ORA - 1 * H + 72 * H), 't-min': '90' },
    relazioni: { ...rel('t-cli', { id: 'c-reti1', nome: 'Mario Rossi' }), ...rel('t-pk', { id: 'pk1' }) },
  });
  tk('t2', 'Router da riconfigurare', { ore: 30, st: stato('in lavorazione'), campi: { 't-min': '30' }, relazioni: { ...rel('t-cli', { id: 'c-reti1' }), ...rel('t-pk', { id: 'pk1' }) } });
  tk('t3', 'Linea lenta', { ore: 30 });
  tk('t4', 'Wifi instabile', { ore: 21, prio: 3 });
  tk('t5', 'Bozza di prova', { biz: 'heyciar', ore: 100, st: stato('bozza') });
  tk('t6', 'Senza attività', { biz: null, ore: 2 });
  tk('t7', 'Render lento', { biz: 'visual', ore: 2, ass: ['502'] });
  tk('t8', 'Già risolto', { ore: 50, st: stato('risolto', 'done'), chiusa: new Date(ORA - 1 * GG) });
  tk('t9', 'Heyciar piano 48h', { biz: 'heyciar', ore: 10, campi: { 't-piano': '48h', 't-min': '150' }, relazioni: rel('t-pk', { id: 'pk3' }) });
  tk('t10', 'Giorno congelato', { ore: 1, campi: { 't-sr': giorno(ORA - 2 * GG) } });

  const pk = (id: string, nome: string, o: { biz: string; ore: number; cliente: string; st?: ReturnType<typeof stato> }) =>
    finto.aggiungiCrm(PK, { id, nome, stato: o.st ?? stato('to do'), campi: { 'p-biz': o.biz, 'p-ore': String(o.ore) }, relazioni: rel('p-cli', { id: o.cliente }) });
  pk('pk1', 'Pacchetto 10 ore', { biz: 'reti', ore: 10, cliente: 'c-reti1' });
  pk('pk2', 'Pacchetto finito', { biz: 'reti', ore: 5, cliente: 'c-reti1', st: stato('complete', 'closed') });
  pk('pk3', 'Pacchetto heyciar', { biz: 'heyciar', ore: 2, cliente: 'c-hey1' });
  pk('pk4', 'Pacchetto altro cliente', { biz: 'reti', ore: 3, cliente: 'c-reti2' });
  pk('pk5', 'Pacchetto di un\'altra attività', { biz: 'heyciar', ore: 4, cliente: 'c-reti1' });

  const cli = (id: string, nome: string, biz: string, extra: Record<string, string | null> = {}) => finto.aggiungiCrm('lista-clienti', { id, nome, campi: { 'f-biz': biz, ...extra } });
  cli('c-reti1', 'Mario Rossi', 'reti', { 'f-mail': 'mario@rossi.example' });
  cli('c-reti2', 'Bianchi SRL', 'reti');
  cli('c-hey1', 'Gialli Delta', 'heyciar');
  return { finto, creata };
}

const app = (o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; logger?: unknown; otp?: boolean } = {}) =>
  costruisci({ pool, cfg: cfgTest({ ...ENV_DASH, ...o.env }), clickup: o.clickup, logger: o.logger, dashboard: o.otp ? { otpStepUp: true } : undefined });
type App = Awaited<ReturnType<typeof app>>['app'];
type H = Record<string, string>;
type Ticket = {
  ref: string; oggetto: string; stato: string; priorita: string; business: string | null; piano_sla: string | null; cliente_task_id: string | null; cliente_nome: string | null;
  assegnato_a: string | null; scade_prima_risposta: string | null; scade_risoluzione: string | null; sla_attivo: boolean; sla_risposta_scaduta: boolean; sla_risoluzione_scaduta: boolean;
  sla_a_rischio: boolean; scadenze_scritte: boolean; inizio_approssimato: boolean; preso_in_carico: boolean; minuti_telefono: number | null; pacchetto_id: string | null;
};
const elenco = async (a: App, query = '', h: H = OWNER) => {
  const r = await a.inject({ method: 'GET', url: `/dashboard/api/ticket${query}`, headers: h });
  return { stato: r.statusCode, corpo: r.json() as { totale: number; ticket: Ticket[]; vecchio?: boolean; codice?: string }, testo: r.body };
};
const refs = (e: { corpo: { ticket: Ticket[] } }) => e.corpo.ticket.map((t) => t.ref).sort();
const ottieni = async (a: App, url: string, h: H = OWNER) => {
  const r = await a.inject({ method: 'GET', url: `/dashboard/api${url}`, headers: h });
  return { stato: r.statusCode, corpo: r.json() as Record<string, any>, testo: r.body };
};
const scrivi = async (a: App, metodo: 'POST' | 'PATCH', url: string, corpo: unknown, h: H = OWNER) => {
  const r = await a.inject({ method: metodo, url: `/dashboard/api${url}`, headers: { ...h, 'x-richiesta': 'portale' }, payload: corpo as never });
  return { stato: r.statusCode, corpo: r.json() as Record<string, any>, testo: r.body };
};
const audit = async () => (await admin.query('SELECT chi, ruolo, azione, oggetto, business, dettagli FROM audit_log ORDER BY id')).rows as { chi: string; ruolo: string; azione: string; oggetto: string; business: string | null; dettagli: Record<string, unknown> }[];
const ids = (finto: ClickUpFinto, taskId: string) => finto.campiImpostati.filter((c) => c.taskId === taskId);


const TUTTI = ['t1', 't10', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9'];
const RETI_TUTTI = ['t1', 't10', 't2', 't3', 't4', 't8'];

describe('elenco e viste: ambito per attività (#90)', () => {
  it('l\'owner vede tutto, anche il ticket senza Business; gli altri solo la propria attività', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect(refs(await elenco(a))).toEqual(TUTTI);
    expect(refs(await elenco(a, '', ASS_RETI))).toEqual(RETI_TUTTI);
    expect(refs(await elenco(a, '', AMM_RETI))).toEqual(RETI_TUTTI);
    expect(refs(await elenco(a, '', ASS_HEY))).toEqual(['t5', 't9']);
    const nessuna = await elenco(a, '', SENZA_ATTIVITA);
    expect(nessuna.stato).toBe(200);
    expect(nessuna.corpo.ticket).toEqual([]);
    // Filtrando per attività il ticket senza attività sparisce anche per l'owner.
    expect(refs(await elenco(a, `?business=${RETI}`))).toEqual(RETI_TUTTI);
    // Chi è limitato a un'attività non può allargare la vista chiedendone un'altra.
    expect((await elenco(a, `?business=${HEY}`, ASS_RETI)).corpo.ticket).toEqual([]);
  });

  it('il dettaglio e la conversazione fuori ambito sono 404', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    for (const url of ['/ticket/t7', '/ticket/t6', '/ticket/t7/conversazione', '/ticket/inesistente', '/ticket/c-reti1']) {
      expect((await ottieni(a, url, ASS_RETI)).stato, url).toBe(404);
    }
    expect((await ottieni(a, '/ticket/t6')).stato).toBe(200);
    expect((await ottieni(a, '/ticket/t1', ASS_RETI)).stato).toBe(200);
    expect((await ottieni(a, '/ticket/t1/conversazione', AMM_RETI)).stato).toBe(200);
    // Una task della lista dei clienti non è un ticket, nemmeno per l'owner.
    expect((await ottieni(a, '/ticket/c-reti1')).stato).toBe(404);
  });

  it('filtri: stato, priorità, ricerca, assegnati, cliente, piano; valori sconosciuti: 400', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect(refs(await elenco(a, '?stato=risolto'))).toEqual(['t8']);
    expect(refs(await elenco(a, '?stato=bozza'))).toEqual(['t5']);
    expect(refs(await elenco(a, `?priorita=normale&stato=aperto&business=${RETI}`))).toEqual(['t1', 't10', 't3', 't4']);
    expect(refs(await elenco(a, '?q=router'))).toEqual(['t2']);
    expect(refs(await elenco(a, '?q=mario'))).toEqual(['t1']);
    expect(refs(await elenco(a, '?assegnato=ass-reti@example.org'))).toEqual(['t7']);
    expect(refs(await elenco(a, '?assegnato=assistente'))).toEqual(['t7']);
    expect(refs(await elenco(a, '?cliente=c-reti1'))).toEqual(['t1', 't2']);
    expect(refs(await elenco(a, '?piano=48h'))).toEqual(['t9']);
    const nonAss = await elenco(a, '?non_assegnati=true&stato=aperto');
    expect(nonAss.corpo.ticket.every((t) => t.assegnato_a === null)).toBe(true);
    expect(refs(nonAss)).not.toContain('t7');
    expect(refs(nonAss)).toContain('t1');
    for (const q of ['?stato=inesistente', '?priorita=boh', '?ordine=boh', '?scaduti=forse', '?limite=0', '?limite=201']) expect((await elenco(a, q)).stato, q).toBe(400);
  });

  it('ordine e pagina', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const rec = await elenco(a, '?ordine=recenti&limite=3');
    expect(rec.corpo.totale).toBe(10);
    expect(rec.corpo.ticket.map((t) => t.ref)).toEqual(['t1', 't10', 't6']);
    const vecchi = await elenco(a, '?ordine=vecchi&limite=2&offset=1');
    expect(vecchi.corpo.ticket.map((t) => t.ref)).toEqual(['t8', 't2']);
    expect(vecchi.corpo.totale).toBe(10);
    // Per scadenza: prima chi scade prima (la risposta scritta due giorni fa, poi quella di 6 ore fa, poi quelle a venire).
    const sc = await elenco(a, `?ordine=scadenza&stato=aperto&business=${RETI}`);
    expect(sc.corpo.ticket.map((t) => t.ref)).toEqual(['t10', 't3', 't4', 't1']);
  });

  it('viste con i conteggi: la bozza non conta, i risolti solo negli ultimi 7 giorni', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await ottieni(a, '/ticket-viste')).corpo).toEqual({ aperti: 8, da_prendere: 6, non_assegnati: 7, miei: 0, in_attesa: 0, sla_scaduti: 2, sla_a_rischio: 1, risolti_7g: 1 });
    // Assistenza di reti: solo i suoi ticket (t1 t2 t3 t4 t10 aperti, t8 risolto).
    const ass = (await ottieni(a, '/ticket-viste', ASS_RETI)).corpo;
    expect(ass).toMatchObject({ aperti: 5, da_prendere: 4, sla_scaduti: 2, sla_a_rischio: 1, risolti_7g: 1 });
    // "Miei" = assegnati a chi chiede, riconosciuto dall'email della sessione.
    finto.membriFinti.push({ id: '503', nome: 'amm', email: 'ass-hey@example.org' });
    finto.aggiungiCrm(T, { id: 'tm', nome: 'Mio', stato: stato('aperto'), campi: { 't-biz': 'heyciar' }, assegnatiId: ['503'], assegnati: ['amm'], creata: new Date(ORA - H) });
    const { app: b } = await app({ clickup: finto });
    expect((await ottieni(b, '/ticket-viste', ASS_HEY)).corpo.miei).toBe(1);
    expect((await ottieni(b, '/ticket-viste', ASS_RETI)).corpo.miei).toBe(0);
  });

  it('senza ClickUp: elenco vuoto, dettaglio 501, nessuna scrittura', async () => {
    const { app: a } = await app();
    expect((await elenco(a)).corpo).toMatchObject({ totale: 0, ticket: [] });
    expect((await ottieni(a, '/ticket/t1')).stato).toBe(501);
    expect((await scrivi(a, 'POST', '/ticket', { business: RETI, oggetto: 'x' })).stato).toBe(501);
    expect((await ottieni(a, '/ticket-viste')).corpo.aperti).toBe(0);
  });
});

describe('SLA calcolato dal servizio dall\'ora di creazione (#138, #140, #48)', () => {
  it('scadenza scritta con data e ora: è la fonte; senza scadenza scritta si calcola dalla creazione, senza scrivere in lettura', async () => {
    const { finto, creata } = scenario();
    const { app: a } = await app({ clickup: finto });
    const t1 = (await ottieni(a, '/ticket/t1')).corpo as unknown as Ticket;
    expect(t1.scadenze_scritte).toBe(true);
    expect(t1.inizio_approssimato).toBe(false);
    expect(t1.scade_prima_risposta).toBe(new Date(creata.t1!.getTime() + 24 * H).toISOString());
    expect(t1.scade_risoluzione).toBe(new Date(creata.t1!.getTime() + 72 * H).toISOString());
    expect(t1.sla_attivo).toBe(true);
    expect(t1.sla_risposta_scaduta).toBe(false);
    const t3 = (await ottieni(a, '/ticket/t3')).corpo as unknown as Ticket;
    expect(t3.scadenze_scritte).toBe(false);
    expect(t3.scade_prima_risposta).toBe(new Date(creata.t3!.getTime() + 24 * H).toISOString());
    // Né le letture né l'elenco scrivono qualcosa su ClickUp.
    await elenco(a);
    await ottieni(a, '/ticket-viste');
    expect(finto.campiImpostati).toEqual([]);
    expect(finto.aggiornamenti).toEqual([]);
  });

  it('inizio approssimato: scadenze calcolate dalla creazione su un ticket modificato molto dopo (bozza aperta da ClickUp)', async () => {
    const { finto } = scenario();
    finto.aggiungiCrm(T, { id: 'ta', nome: 'Aperto da ClickUp', stato: stato('aperto'), campi: { 't-biz': 'reti' }, creata: new Date(ORA - 30 * H), modificata: new Date(ORA - 2 * H) });
    finto.aggiungiCrm(T, { id: 'tb', nome: 'Aperto subito', stato: stato('aperto'), campi: { 't-biz': 'reti' }, creata: new Date(ORA - 30 * H), modificata: new Date(ORA - 30 * H + 60_000) });
    finto.aggiungiCrm(T, { id: 'tc', nome: 'Già scritto', stato: stato('aperto'), campi: { 't-biz': 'reti', 't-sr': String(ORA + H), 't-sd': String(ORA + 5 * H) }, creata: new Date(ORA - 30 * H), modificata: new Date(ORA - 2 * H) });
    const { app: a } = await app({ clickup: finto });
    const t = async (r: string) => (await ottieni(a, `/ticket/${r}`)).corpo as unknown as Ticket;
    expect(await t('ta')).toMatchObject({ inizio_approssimato: true, scadenze_scritte: false });
    expect(await t('tb')).toMatchObject({ inizio_approssimato: false });
    // Con le scadenze scritte l'inizio non conta più: la scritta è la fonte.
    const tc = await t('tc');
    expect(tc).toMatchObject({ inizio_approssimato: false, scadenze_scritte: true, scade_prima_risposta: new Date(ORA + H).toISOString() });
    expect(finto.campiImpostati).toEqual([]);
  });

  it('scaduto, a rischio, preso in carico', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const t = async (r: string) => (await ottieni(a, `/ticket/${r}`)).corpo as unknown as Ticket;
    expect(await t('t3')).toMatchObject({ sla_risposta_scaduta: true, sla_risoluzione_scaduta: false, preso_in_carico: false });
    expect(await t('t4')).toMatchObject({ sla_a_rischio: true, sla_risposta_scaduta: false });
    // In lavorazione da 30 ore: la risposta non è più in gioco, la risoluzione (72 ore) non è scaduta.
    expect(await t('t2')).toMatchObject({ preso_in_carico: true, sla_risposta_scaduta: false, sla_risoluzione_scaduta: false, sla_a_rischio: false });
    expect(refs(await elenco(a, '?scaduti=true'))).toEqual(['t10', 't3']);
    expect(refs(await elenco(a, '?a_rischio=true'))).toEqual(['t4']);
  });

  it('la bozza non ha SLA, non scade e non conta; il ticket risolto non ha scadenze pendenti', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const t5 = (await ottieni(a, '/ticket/t5')).corpo as unknown as Ticket;
    expect(t5).toMatchObject({ stato: 'bozza', sla_attivo: false, scade_prima_risposta: null, scade_risoluzione: null, sla_risposta_scaduta: false, sla_a_rischio: false });
    const t8 = (await ottieni(a, '/ticket/t8')).corpo as unknown as Ticket;
    expect(t8).toMatchObject({ stato: 'risolto', sla_attivo: false, sla_risposta_scaduta: false });
    expect(refs(await elenco(a, '?scaduti=true'))).not.toContain('t5');
  });

  it('il piano del ticket vince sulle regole dell\'attività; la scadenza scritta non si ricalcola (#48, #145)', async () => {
    const { finto, creata } = scenario();
    const { app: a } = await app({ clickup: finto });
    const t9 = (await ottieni(a, '/ticket/t9')).corpo as unknown as Ticket;
    // Piano 48h di heyciar: prima risposta 24 ore, risoluzione 48 ore dalla creazione.
    expect(t9.scade_prima_risposta).toBe(new Date(creata.t9!.getTime() + 24 * H).toISOString());
    expect(t9.scade_risoluzione).toBe(new Date(creata.t9!.getTime() + 48 * H).toISOString());
    // t10: la scadenza di risposta scritta è di due giorni fa e non coincide con quella che darebbero le regole: vale l'istante scritto, il ticket è scaduto.
    const t10 = (await ottieni(a, '/ticket/t10')).corpo as unknown as Ticket;
    expect(t10.sla_risposta_scaduta).toBe(true);
    expect(t10.scade_prima_risposta).toBe(new Date(ORA - 2 * GG).toISOString());
    expect(t10.scade_prima_risposta).not.toBe(new Date(creata.t10!.getTime() + 24 * H).toISOString());
    // La risoluzione non è scritta: si calcola dalla creazione.
    expect(t10.scade_risoluzione).toBe(new Date(creata.t10!.getTime() + 72 * H).toISOString());
  });

  it('piano non valido per l\'attività: nessuna scadenza calcolata, segnalato', async () => {
    const { finto } = scenario();
    finto.aggiungiCrm(T, { id: 'tp', nome: 'Piano sbagliato', stato: stato('aperto'), campi: { 't-biz': 'reti', 't-piano': '7d' }, creata: new Date(ORA - H) });
    const { app: a } = await app({ clickup: finto });
    expect((await ottieni(a, '/ticket/tp')).corpo).toMatchObject({ piano_non_valido: true, scade_prima_risposta: null, scade_risoluzione: null });
  });
});

describe('creazione', () => {
  it('scrive attività, priorità, assegnatario, minuti e le scadenze con data e ora; cliente e pacchetto come relazioni', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const prima = Date.now();
    const r = await scrivi(a, 'POST', '/ticket', { business: RETI, oggetto: 'Nuovo guasto', testo: 'Dettagli del guasto', priorita: 'alta', cliente_task_id: 'c-reti1', assegnato_a: 'ass-reti@example.org', minuti_telefono: 15, pacchetto_id: 'pk1' }, ASS_RETI);
    expect(r.stato).toBe(201);
    expect(r.corpo.avvisi).toEqual([]);
    const task = finto.task.get(r.corpo.ref as string)!;
    expect(task.lista).toBe(T);
    expect(task.t).toMatchObject({ nome: 'Nuovo guasto', descrizione: 'Dettagli del guasto', stato: 'aperto', priorita: 2, assegnatari: ['502'] });
    const campi = Object.fromEntries(task.t!.campi.map((c) => [c.id, c]));
    expect(campi['t-biz']!.value).toBe('o-reti');
    expect(campi['t-min']!.value).toBe(15);
    // Priorità alta = metà del tempo (12 ore la risposta, 36 la risoluzione): istante preciso dall'apertura, con l'ora (mai time false, #145).
    const dopo = Date.now();
    const tra = (v: unknown, ore: number) => typeof v === 'number' && v >= prima + ore * H && v <= dopo + ore * H;
    expect(tra(campi['t-sr']!.value, 12)).toBe(true);
    expect(tra(campi['t-sd']!.value, 36)).toBe(true);
    expect(campi['t-sr']!.value_options).toEqual({ time: true });
    expect(campi['t-sd']!.value_options).toEqual({ time: true });
    expect(finto.collegamenti.filter((c) => c.taskId === r.corpo.ref)).toEqual([
      { taskId: r.corpo.ref, campoId: 't-cli', target: 'c-reti1' },
      { taskId: r.corpo.ref, campoId: 't-pk', target: 'pk1' },
    ]);
    // Il registro operazioni ha il sub e i nomi dei campi, mai il testo.
    const [riga] = await audit();
    expect(riga).toMatchObject({ chi: 'ass-reti', ruolo: 'assistenza', azione: 'ticket.crea', oggetto: r.corpo.ref, business: RETI });
    expect(JSON.stringify(riga)).not.toMatch(/Nuovo guasto|Dettagli del guasto|example\.org/);
  });

  it('bozza: nessuna scadenza scritta; piano di heyciar: voce del menu e scadenze del piano', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const b = await scrivi(a, 'POST', '/ticket', { business: HEY, oggetto: 'Bozza', stato: 'bozza', piano_sla: '3d' });
    expect(b.stato).toBe(201);
    const tb = finto.task.get(b.corpo.ref as string)!.t!;
    expect(tb.stato).toBe('bozza');
    expect(tb.campi.map((c) => c.id).sort()).toEqual(['t-biz', 't-piano']);
    const prima = Date.now();
    const p = await scrivi(a, 'POST', '/ticket', { business: HEY, oggetto: 'Con piano', piano_sla: '3d' });
    const dopo = Date.now();
    const tp = Object.fromEntries(finto.task.get(p.corpo.ref as string)!.t!.campi.map((c) => [c.id, c.value]));
    expect(tp['t-piano']).toBe('o-3d');
    // Piano 3d di heyciar: prima risposta dopo 36 ore, risoluzione dopo 72, con data e ora.
    expect(tp['t-sr']).toBeGreaterThanOrEqual(prima + 36 * H);
    expect(tp['t-sr']).toBeLessThanOrEqual(dopo + 36 * H);
    expect(tp['t-sd']).toBeGreaterThanOrEqual(prima + 72 * H);
    expect(tp['t-sd']).toBeLessThanOrEqual(dopo + 72 * H);
  });

  it('controlli: attività, cliente, pacchetto, piano, assegnatario', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const crea = (extra: Record<string, unknown>, h: H = OWNER) => scrivi(a, 'POST', '/ticket', { business: RETI, oggetto: 'X', ...extra }, h);
    expect((await crea({ business: HEY }, ASS_RETI)).stato).toBe(403);
    expect((await crea({}, SENZA_ATTIVITA)).stato).toBe(403);
    expect((await crea({ cliente_task_id: 'c-hey1' })).corpo.codice).toBe('cliente_altra_attivita');
    expect((await crea({ cliente_task_id: 'inesistente' })).stato).toBe(404);
    expect((await crea({ pacchetto_id: 'pk1' })).corpo.codice).toBe('serve_cliente');
    expect((await crea({ cliente_task_id: 'c-reti1', pacchetto_id: 'pk2' })).corpo.codice).toBe('pacchetto_chiuso');
    expect((await crea({ cliente_task_id: 'c-reti1', pacchetto_id: 'pk4' })).corpo.codice).toBe('pacchetto_di_altro_cliente');
    expect((await crea({ cliente_task_id: 'c-reti1', pacchetto_id: 'pk5' })).corpo.codice).toBe('pacchetto_di_altra_attivita');
    expect((await crea({ cliente_task_id: 'c-reti1', pacchetto_id: 'inesistente' })).stato).toBe(404);
    expect((await crea({ piano_sla: 'nessuno' })).corpo.codice).toBe('piano_sconosciuto');
    expect((await crea({ piano_sla: '7d' })).corpo.codice).toBe('piano_sconosciuto');
    expect((await crea({ assegnato_a: 'sconosciuto@example.org' })).corpo.codice).toBe('assegnatario_sconosciuto');
    expect((await crea({ oggetto: '' })).stato).toBe(400);
    expect((await crea({ priorita: 'boh' })).stato).toBe(400);
    expect((await crea({ minuti_telefono: -1 })).stato).toBe(400);
    expect((await crea({ business: 'attivita-inventata' })).stato).toBe(422);
    // Nessuna di queste ha creato una task né scritto nel registro.
    expect([...finto.task.values()].filter((x) => x.lista === T)).toHaveLength(0);
    expect(await audit()).toEqual([]);
  });

  it('campo mancante o ambiguo in ClickUp: fail closed, nessuna task creata', async () => {
    const { finto } = scenario();
    finto.campiPerLista.set(T, CAMPI_TICKET().filter((c) => c.name !== 'scad-risposta'));
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/ticket', { business: RETI, oggetto: 'X' });
    expect(r.stato).toBe(422);
    expect(r.corpo.codice).toBe('campo_non_scrivibile');
    expect([...finto.task.values()].filter((x) => x.lista === T)).toHaveLength(0);
    // La bozza non ha scadenze: si può creare comunque. La lettura dell'elenco resta possibile.
    expect((await scrivi(a, 'POST', '/ticket', { business: RETI, oggetto: 'Bozza', stato: 'bozza' })).stato).toBe(201);
    expect((await elenco(a)).stato).toBe(200);
    // Campo doppio: ambiguo, quindi non scrivibile.
    const f2 = scenario().finto;
    f2.campiPerLista.set(T, [...CAMPI_TICKET(), campo('t-piano2', 'piano-sla', 'drop_down', ['48h'])]);
    const { app: b } = await app({ clickup: f2 });
    expect((await scrivi(b, 'POST', '/ticket', { business: HEY, oggetto: 'X', piano_sla: '3d' })).corpo.codice).toBe('campo_non_scrivibile');
    // Tipo diverso dall'atteso: come mancante.
    const f3 = scenario().finto;
    f3.campiPerLista.set(T, CAMPI_TICKET().map((c) => (c.name === 'minuti-telefono' ? { ...c, type: 'short_text' } : c)));
    const { app: c } = await app({ clickup: f3 });
    expect((await scrivi(c, 'POST', '/ticket', { business: RETI, oggetto: 'X', minuti_telefono: 5 })).corpo.codice).toBe('campo_non_scrivibile');
  });

  it('una relazione che non si scrive non annulla il ticket: avviso, nessun secondo ticket', async () => {
    const { finto } = scenario();
    finto.faiFallire = (op) => (op === 'collega' ? new ErroreClickUp(500, 'boom') : undefined);
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/ticket', { business: RETI, oggetto: 'X', cliente_task_id: 'c-reti1' });
    expect(r.stato).toBe(201);
    expect(r.corpo.avvisi).toEqual(['cliente_non_collegato']);
    expect([...finto.task.values()].filter((x) => x.lista === T)).toHaveLength(1);
  });

  it('la voce dell\'attività manca nel campo Business: 422, nessuna task', async () => {
    const { finto } = scenario();
    finto.campiPerLista.set(T, CAMPI_TICKET().map((c) => (c.name === 'Business' ? campo('t-biz', 'Business', 'drop_down', ['visual', 'reti']) : c)));
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'POST', '/ticket', { business: HEY, oggetto: 'X' })).corpo.codice).toBe('voce_business_mancante');
    expect([...finto.task.values()]).toHaveLength(0);
  });
});

describe('modifica', () => {
  it('stato: scrive lo stato e, sul ticket aperto senza scadenze scritte, le scadenze con data e ora dalla creazione', async () => {
    const { finto, creata } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'PATCH', '/ticket/t3', { stato: 'in_lavorazione' }, ASS_RETI);
    expect(r.stato).toBe(200);
    expect(r.corpo.modificati).toEqual(['stato', 'scadenze']);
    expect(finto.aggiornamenti).toEqual([{ taskId: 't3', mod: { stato: 'in lavorazione' } }]);
    expect(ids(finto, 't3')).toEqual([
      { taskId: 't3', campoId: 't-sr', valore: creata.t3!.getTime() + 24 * H },
      { taskId: 't3', campoId: 't-sd', valore: creata.t3!.getTime() + 72 * H },
    ]);
    expect(finto.opzioniCampi.filter((o) => o.taskId === 't3').map((o) => o.opzioni)).toEqual([{ time: true }, { time: true }]);
    // Riletto: preso in carico, la risposta non è più scaduta.
    expect((await ottieni(a, '/ticket/t3')).corpo).toMatchObject({ stato: 'in_lavorazione', preso_in_carico: true, sla_risposta_scaduta: false, scadenze_scritte: true });
    expect((await audit()).map((x) => [x.azione, x.oggetto, x.business, x.dettagli])).toEqual([['ticket.modifica', 't3', RETI, { campi: ['stato', 'scadenze'], stato: 'in_lavorazione' }]]);
  });

  it('una bozza aperta dal portale riceve le scadenze dall\'ora di apertura (non dalla creazione) e dal piano dell\'attività', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const prima = Date.now();
    expect((await scrivi(a, 'PATCH', '/ticket/t5', { stato: 'aperto' })).corpo.modificati).toEqual(['stato', 'scadenze']);
    const dopo = Date.now();
    // heyciar: 48 ore e 72 ore dall'apertura; t5 è stata creata 100 ore fa e lo SLA non è già consumato.
    const [sr, sd] = ids(finto, 't5');
    expect([sr!.campoId, sd!.campoId]).toEqual(['t-sr', 't-sd']);
    expect(sr!.valore).toBeGreaterThanOrEqual(prima + 48 * H);
    expect(sr!.valore).toBeLessThanOrEqual(dopo + 48 * H);
    expect(sd!.valore).toBeGreaterThanOrEqual(prima + 72 * H);
    expect(sd!.valore).toBeLessThanOrEqual(dopo + 72 * H);
    expect(finto.opzioniCampi.filter((o) => o.taskId === 't5').map((o) => o.opzioni)).toEqual([{ time: true }, { time: true }]);
    const aperto = (await ottieni(a, '/ticket/t5')).corpo as unknown as Ticket;
    expect(aperto).toMatchObject({ stato: 'aperto', sla_attivo: true, sla_risposta_scaduta: false, scadenze_scritte: true, inizio_approssimato: false });
    // Bozza -> bozza non scrive nulla; risolvere non scrive scadenze.
    expect((await scrivi(a, 'PATCH', '/ticket/t3', { stato: 'risolto' })).corpo.modificati).toEqual(['stato']);
  });

  it('piano e priorità riscrivono le scadenze; "standard" toglie il piano; un piano non ammesso non scrive nulla', async () => {
    const { finto, creata } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'PATCH', '/ticket/t9', { piano_sla: '5d' })).corpo.modificati).toEqual(['piano', 'scadenze']);
    expect(ids(finto, 't9')).toEqual([
      { taskId: 't9', campoId: 't-piano', valore: 'o-5d' },
      { taskId: 't9', campoId: 't-sr', valore: creata.t9!.getTime() + 60 * H },
      { taskId: 't9', campoId: 't-sd', valore: creata.t9!.getTime() + 120 * H },
    ]);
    expect((await ottieni(a, '/ticket/t9')).corpo).toMatchObject({ piano_sla: '5d', scade_prima_risposta: new Date(creata.t9!.getTime() + 60 * H).toISOString() });
    finto.campiImpostati.length = 0;
    expect((await scrivi(a, 'PATCH', '/ticket/t9', { piano_sla: 'standard' })).corpo.modificati).toEqual(['piano', 'scadenze']);
    expect(ids(finto, 't9')[0]).toEqual({ taskId: 't9', campoId: 't-piano', valore: null });
    // Il ricalcolo parte dall'inizio dello SLA ricavato dalle scadenze scritte (qui la creazione): 48 e 72 ore standard di heyciar.
    expect(ids(finto, 't9').slice(1)).toEqual([
      { taskId: 't9', campoId: 't-sr', valore: creata.t9!.getTime() + 48 * H },
      { taskId: 't9', campoId: 't-sd', valore: creata.t9!.getTime() + 72 * H },
    ]);
    // Priorità urgente su t1 (6 ore dalla creazione): giorni riscritti, priorità nativa 1.
    finto.campiImpostati.length = 0;
    expect((await scrivi(a, 'PATCH', '/ticket/t1', { priorita: 'urgente' })).corpo.modificati).toEqual(['priorita', 'scadenze']);
    expect(finto.aggiornamenti.at(-1)).toEqual({ taskId: 't1', mod: { priorita: 1 } });
    expect(ids(finto, 't1')[0]).toEqual({ taskId: 't1', campoId: 't-sr', valore: creata.t1!.getTime() + 6 * H });
    // Piano non ammesso (reti non ha piani, "nessuno" non è per ticket): 422 e nessuna scrittura.
    const n = finto.aggiornamenti.length;
    const m = finto.campiImpostati.length;
    for (const piano of ['48h', 'nessuno']) expect((await scrivi(a, 'PATCH', '/ticket/t4', { piano_sla: piano })).corpo.codice).toBe('piano_sconosciuto');
    expect([finto.aggiornamenti.length, finto.campiImpostati.length]).toEqual([n, m]);
  });

  it('modifica vuota (PATCH o bulk): 400 senza leggere né scrivere su ClickUp', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const chiamate = finto.chiamate;
    const r1 = await scrivi(a, 'PATCH', '/ticket/t1', {});
    const r2 = await scrivi(a, 'POST', '/ticket/bulk', { refs: ['t1', 't3'] });
    expect([r1.stato, r2.stato]).toEqual([400, 400]);
    expect(finto.chiamate).toBe(chiamate);
    expect(finto.aggiornamenti).toEqual([]);
    expect(await audit()).toEqual([]);
    // Chi non può scrivere riceve 403 prima del 400.
    expect((await scrivi(a, 'PATCH', '/ticket/t1', {}, AMM_RETI)).stato).toBe(403);
  });

  it('una scadenza identica a quella già scritta non si riscrive (#145)', async () => {
    const { finto } = scenario();
    // Piano 48h di heyciar: 24 e 48 ore dalla creazione, già scritte.
    finto.aggiungiCrm(T, { id: 'tw', nome: 'Piano scritto', stato: stato('aperto'), campi: { 't-biz': 'heyciar', 't-piano': '48h', 't-sr': String(ORA - 5 * H + 24 * H), 't-sd': String(ORA - 5 * H + 48 * H) }, creata: new Date(ORA - 5 * H), modificata: new Date(ORA - 5 * H) });
    const { app: a } = await app({ clickup: finto });
    // La priorità non cambia i termini di un piano a pagamento: nessuna richiesta sui campi data.
    const r = await scrivi(a, 'PATCH', '/ticket/tw', { priorita: 'urgente' });
    expect(r.corpo.modificati).toEqual(['priorita']);
    expect(finto.campiImpostati).toEqual([]);
    // Il piano a cui il ticket è già (48h) non è una modifica.
    expect((await scrivi(a, 'PATCH', '/ticket/tw', { piano_sla: '48h' })).corpo.modificati).toEqual([]);
    expect(finto.campiImpostati).toEqual([]);
  });

  it('scadenze non scrivibili: una modifica qualsiasi riesce comunque (con avviso), un cambio di priorità o piano no', async () => {
    const { finto } = scenario();
    finto.campiPerLista.set(T, CAMPI_TICKET().filter((c) => c.name !== 'scad-risposta'));
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'PATCH', '/ticket/t3', { assegnato_a: 'ass-reti@example.org' });
    expect([r.stato, r.corpo.modificati]).toEqual([200, ['assegnatario']]);
    expect(finto.campiImpostati).toEqual([]);
    const n = finto.aggiornamenti.length;
    const p = await scrivi(a, 'PATCH', '/ticket/t4', { priorita: 'urgente' });
    expect([p.stato, p.corpo.codice]).toEqual([422, 'campo_non_scrivibile']);
    expect(finto.aggiornamenti.length).toBe(n);
  });

  it('assegnatario per email o nome utente, e rimozione', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'PATCH', '/ticket/t1', { assegnato_a: 'ass-reti@example.org' })).corpo.modificati).toEqual(['assegnatario']);
    expect(finto.aggiornamenti.at(-1)).toEqual({ taskId: 't1', mod: { assegnatari: { aggiungi: ['502'], togli: [] } } });
    expect((await ottieni(a, '/ticket/t1')).corpo.assegnato_a).toBe('ass-reti@example.org');
    // t7 non ha ancora i giorni scritti: la prima modifica di un ticket aperto li scrive.
    expect((await scrivi(a, 'PATCH', '/ticket/t7', { assegnato_a: null })).corpo.modificati).toEqual(['assegnatario', 'scadenze']);
    expect(finto.aggiornamenti.at(-1)).toEqual({ taskId: 't7', mod: { assegnatari: { aggiungi: [], togli: ['502'] } } });
    expect((await ottieni(a, '/ticket/t7')).corpo.assegnato_a).toBeNull();
    // Lo stesso assegnatario di prima non scrive nulla; uno sconosciuto è 422.
    expect((await scrivi(a, 'PATCH', '/ticket/t1', { assegnato_a: 'assistente' })).corpo.modificati).toEqual([]);
    expect((await scrivi(a, 'PATCH', '/ticket/t1', { assegnato_a: 'nessuno@example.org' })).corpo.codice).toBe('assegnatario_sconosciuto');
  });

  it('minuti di telefono e saldo del pacchetto; collegamento e scollegamento del pacchetto', async () => {
    const { finto } = scenario();
    finto.aggiungiCrm(T, { id: 't11', nome: 'Senza pacchetto', stato: stato('aperto'), campi: { 't-biz': 'reti' }, relazioni: rel('t-cli', { id: 'c-reti1' }), creata: new Date(ORA - H) });
    const { app: a } = await app({ clickup: finto });
    const saldo = async () => (await ottieni(a, '/pacchetti/pk1')).corpo.saldo;
    expect(await saldo()).toEqual({ ore_acquistate: 10, minuti_acquistati: 600, minuti_usati: 120, minuti_residui: 480, esaurito: false });
    expect((await scrivi(a, 'PATCH', '/ticket/t11', { pacchetto_id: 'pk1' })).corpo.modificati).toContain('pacchetto');
    expect(finto.collegamenti.at(-1)).toEqual({ taskId: 't11', campoId: 't-pk', target: 'pk1' });
    expect((await scrivi(a, 'PATCH', '/ticket/t11', { minuti_telefono: 60 })).corpo.modificati).toEqual(['minuti']);
    expect(ids(finto, 't11').at(-1)).toEqual({ taskId: 't11', campoId: 't-min', valore: 60 });
    expect(await saldo()).toEqual({ ore_acquistate: 10, minuti_acquistati: 600, minuti_usati: 180, minuti_residui: 420, esaurito: false });
    expect((await ottieni(a, '/ticket/t11')).corpo).toMatchObject({ pacchetto_id: 'pk1', pacchetto_nome: 'Pacchetto 10 ore', minuti_telefono: 60 });
    // Scollegando il pacchetto i minuti non pesano più sul saldo.
    expect((await scrivi(a, 'PATCH', '/ticket/t11', { pacchetto_id: null })).corpo.modificati).toEqual(['pacchetto']);
    expect(finto.relazioniTolte.at(-1)).toEqual({ taskId: 't11', campoId: 't-pk', target: 'pk1' });
    expect((await saldo()).minuti_usati).toBe(120);
    // Regole di collegamento anche in modifica.
    expect((await scrivi(a, 'PATCH', '/ticket/t11', { pacchetto_id: 'pk2' })).corpo.codice).toBe('pacchetto_chiuso');
    expect((await scrivi(a, 'PATCH', '/ticket/t11', { pacchetto_id: 'pk4' })).corpo.codice).toBe('pacchetto_di_altro_cliente');
    expect((await scrivi(a, 'PATCH', '/ticket/t4', { pacchetto_id: 'pk1' })).corpo.codice).toBe('serve_cliente');
    expect((await scrivi(a, 'PATCH', '/ticket/t11', { minuti_telefono: -5 })).stato).toBe(400);
  });

  it('oggetto, nessun cambiamento, fuori ambito, campi mancanti', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await scrivi(a, 'PATCH', '/ticket/t1', { oggetto: 'Nuovo titolo' })).corpo.modificati).toEqual(['oggetto']);
    expect(finto.aggiornamenti.at(-1)).toEqual({ taskId: 't1', mod: { nome: 'Nuovo titolo' } });
    expect((await scrivi(a, 'PATCH', '/ticket/t1', { priorita: 'normale' })).corpo.modificati).toEqual([]);
    expect((await scrivi(a, 'PATCH', '/ticket/t7', { stato: 'chiuso' }, ASS_RETI)).stato).toBe(404);
    expect((await scrivi(a, 'PATCH', '/ticket/inesistente', { stato: 'chiuso' })).stato).toBe(404);
    expect((await scrivi(a, 'PATCH', '/ticket/t4', { stato: 'boh' })).stato).toBe(400);
    // Una scrittura che richiede un campo non configurato in ClickUp non scrive nulla.
    const f2 = scenario().finto;
    f2.campiPerLista.set(T, CAMPI_TICKET().filter((c) => c.name !== 'minuti-telefono'));
    const { app: b } = await app({ clickup: f2 });
    const r = await scrivi(b, 'PATCH', '/ticket/t4', { minuti_telefono: 10, oggetto: 'Altro' });
    expect([r.stato, r.corpo.codice]).toEqual([422, 'campo_non_scrivibile']);
    expect(f2.aggiornamenti).toEqual([]);
  });

  it('ClickUp rifiuta un valore (400): 422 senza il valore; il registro non scrive nulla', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.faiFallire = (op) => (op === 'aggiorna' ? new ErroreClickUp(400, 'status non valido: Il modem del cliente') : undefined);
    const r = await scrivi(a, 'PATCH', '/ticket/t4', { stato: 'chiuso' });
    expect([r.stato, r.corpo.codice]).toEqual([422, 'valore_rifiutato']);
    expect(r.testo).not.toContain('modem');
    expect(await audit()).toEqual([]);
  });

  it('modifica in blocco: uno alla volta, esito per ticket, fuori ambito fallisce da solo', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scrivi(a, 'POST', '/ticket/bulk', { refs: ['t4', 't7', 't3', 't4'], assegnato_a: 'ass-reti@example.org' }, ASS_RETI);
    expect(r.stato).toBe(200);
    expect(r.corpo.risultati.map((x: { ref: string; ok: boolean }) => [x.ref, x.ok])).toEqual([['t4', true], ['t7', false], ['t3', true]]);
    expect(finto.aggiornamenti.map((x) => x.taskId)).toEqual(['t4', 't3']);
    expect((await scrivi(a, 'POST', '/ticket/bulk', { refs: [] })).stato).toBe(400);
    // Il limite è 20 ticket per volta: 21 sono rifiutati subito, 20 sono ammessi (qui sconosciuti: ognuno fallisce da solo).
    expect((await scrivi(a, 'POST', '/ticket/bulk', { refs: Array.from({ length: 21 }, (_, i) => `x${i}`), stato: 'chiuso' })).stato).toBe(400);
    const venti = await scrivi(a, 'POST', '/ticket/bulk', { refs: Array.from({ length: 20 }, (_, i) => `x${i}`), stato: 'chiuso' });
    expect([venti.stato, venti.corpo.risultati.length, venti.corpo.risultati.every((x: { ok: boolean }) => !x.ok)]).toEqual([200, 20, true]);
    expect((await scrivi(a, 'POST', '/ticket/bulk', { refs: ['t4'], stato: 'chiuso' }, AMM_RETI)).stato).toBe(403);
  });
});

describe('conversazione: commenti interni (#126)', () => {
  it('si leggono in ordine e si aggiunge un commento interno; nel registro solo la lunghezza', async () => {
    const { finto } = scenario();
    finto.commentiDi.set('t1', [
      { id: 'c2', testo: 'Secondo', autore: 'assistente', data: new Date(ORA - 30 * 60_000) },
      { id: 'c1', testo: 'Primo', autore: 'elia', data: new Date(ORA - H) },
    ]);
    const { app: a } = await app({ clickup: finto });
    const c = (await ottieni(a, '/ticket/t1/conversazione', ASS_RETI)).corpo.messaggi as { id: string; testo: string; interno: boolean; da: string }[];
    expect(c.map((m) => m.id)).toEqual(['c1', 'c2']);
    expect(c.every((m) => m.interno && m.da === 'staff')).toBe(true);
    const r = await scrivi(a, 'POST', '/ticket/t1/messaggi', { testo: 'Ho richiamato il cliente', interno: false }, ASS_RETI);
    expect(r.stato).toBe(201);
    expect(finto.commentiAggiunti).toEqual([{ taskId: 't1', testo: 'Ho richiamato il cliente' }]);
    expect(((await ottieni(a, '/ticket/t1/conversazione', ASS_RETI)).corpo.messaggi as unknown[]).length).toBe(3);
    const [riga] = await audit();
    expect(riga).toMatchObject({ azione: 'ticket.commento', oggetto: 't1', chi: 'ass-reti', dettagli: { lunghezza: 24 } });
    expect(JSON.stringify(riga)).not.toContain('richiamato');
    expect((await scrivi(a, 'POST', '/ticket/t1/messaggi', { testo: '   ' }, ASS_RETI)).stato).toBe(400);
    expect((await scrivi(a, 'POST', '/ticket/t7/messaggi', { testo: 'x' }, ASS_RETI)).stato).toBe(404);
  });
});

describe('pacchetti ore (#126, #141)', () => {
  it('elenco con saldo, filtri e ambito', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const el = (await ottieni(a, '/pacchetti')).corpo;
    expect(el.totale).toBe(5);
    const per = (id: string) => (el.pacchetti as { id: string; saldo: unknown; stato: string; scadenza: string | null }[]).find((p) => p.id === id)!;
    expect(per('pk1').saldo).toEqual({ ore_acquistate: 10, minuti_acquistati: 600, minuti_usati: 120, minuti_residui: 480, esaurito: false });
    // pk3: 2 ore acquistate e 150 minuti usati dal ticket heyciar: saldo negativo, esaurito.
    expect(per('pk3').saldo).toEqual({ ore_acquistate: 2, minuti_acquistati: 120, minuti_usati: 150, minuti_residui: -30, esaurito: true });
    expect(per('pk2').stato).toBe('chiuso');
    expect(per('pk1').stato).toBe('attivo');
    const attivi = (await ottieni(a, '/pacchetti?attivi=true')).corpo.pacchetti as { id: string }[];
    expect(attivi.map((p) => p.id).sort()).toEqual(['pk1', 'pk3', 'pk4', 'pk5']);
    expect(((await ottieni(a, '/pacchetti?cliente=c-reti1')).corpo.pacchetti as { id: string }[]).map((p) => p.id).sort()).toEqual(['pk1', 'pk2', 'pk5']);
    expect(((await ottieni(a, '/pacchetti', ASS_RETI)).corpo.pacchetti as { id: string }[]).map((p) => p.id).sort()).toEqual(['pk1', 'pk2', 'pk4']);
    expect(((await ottieni(a, '/pacchetti', SENZA_ATTIVITA)).corpo.pacchetti as unknown[]).length).toBe(0);
  });

  it('dettaglio con i ticket che lo consumano; fuori ambito 404; nel dettaglio del ticket il saldo del pacchetto', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const d = (await ottieni(a, '/pacchetti/pk1', ASS_RETI)).corpo;
    expect((d.ticket as { ref: string; minuti: number }[]).map((t) => [t.ref, t.minuti]).sort()).toEqual([['t1', 90], ['t2', 30]]);
    expect((await ottieni(a, '/pacchetti/pk1', ASS_HEY)).stato).toBe(404);
    expect((await ottieni(a, '/pacchetti/inesistente')).stato).toBe(404);
    const t1 = (await ottieni(a, '/ticket/t1', ASS_RETI)).corpo;
    expect(t1.pacchetto).toMatchObject({ id: 'pk1', saldo: { minuti_residui: 480 } });
    // Del cliente si vedono i pacchetti aperti nell'ambito di chi guarda: pk5 è di heyciar, pk2 è chiuso.
    expect((t1.pacchetti_cliente as { id: string }[]).map((p) => p.id)).toEqual(['pk1']);
    const tOwner = (await ottieni(a, '/ticket/t1')).corpo;
    expect((tOwner.pacchetti_cliente as { id: string }[]).map((p) => p.id).sort()).toEqual(['pk1', 'pk5']);
    expect(t1.cliente).toMatchObject({ clickup_task_id: 'c-reti1', email: 'mario@rossi.example' });
  });

  it('senza i campi dei minuti il saldo non si inventa', async () => {
    const { finto } = scenario();
    finto.campiPerLista.set(T, CAMPI_TICKET().filter((c) => c.name !== 'minuti-telefono'));
    const { app: a } = await app({ clickup: finto });
    const el = (await ottieni(a, '/pacchetti')).corpo.pacchetti as { id: string; saldo: unknown }[];
    expect(el.every((p) => p.saldo === null)).toBe(true);
  });
});

describe('permessi e OTP', () => {
  it('scrivono owner e assistenza; l\'amministrazione legge soltanto', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const corpi: ['POST' | 'PATCH', string, unknown][] = [
      ['POST', '/ticket', { business: RETI, oggetto: 'X' }],
      ['PATCH', '/ticket/t4', { stato: 'chiuso' }],
      ['POST', '/ticket/t4/messaggi', { testo: 'x' }],
      ['POST', '/ticket/bulk', { refs: ['t4'], stato: 'chiuso' }],
    ];
    for (const [m, u, c] of corpi) expect((await scrivi(a, m, u, c, AMM_RETI)).stato, u).toBe(403);
    expect(finto.aggiornamenti).toEqual([]);
    expect([...finto.task.values()]).toHaveLength(0);
    expect((await scrivi(a, 'PATCH', '/ticket/t4', { stato: 'chiuso' }, ASS_RETI)).stato).toBe(200);
    expect((await scrivi(a, 'PATCH', '/ticket/t3', { stato: 'chiuso' })).stato).toBe(200);
    for (const u of ['/ticket', '/ticket-opzioni', '/pacchetti', '/ticket-viste', '/kpi/ticket', '/kpi/assegnatari']) expect((await ottieni(a, u, AMM_RETI)).stato, u).toBe(200);
  });

  it('senza sessione 401; senza l\'intestazione di scrittura rifiutata; con OTP scaduto 401 otp_richiesto', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto, otp: true });
    expect((await a.inject({ method: 'GET', url: '/dashboard/api/ticket' })).statusCode).toBe(401);
    const adesso = Math.floor(Date.now() / 1000);
    const scaduto = cookie(['owner'], null, 'owner', { auth_time: adesso - 3600 });
    const recente = cookie(['owner'], null, 'owner', { auth_time: adesso - 30 });
    for (const [m, u, c] of [['GET', '/ticket', undefined], ['GET', '/pacchetti', undefined], ['PATCH', '/ticket/t4', { stato: 'chiuso' }], ['POST', '/ticket', { business: RETI, oggetto: 'X' }], ['POST', '/ticket/t4/messaggi', { testo: 'x' }]] as const) {
      const r = await a.inject({ method: m, url: `/dashboard/api${u}`, headers: { ...scaduto, 'x-richiesta': 'portale' }, payload: c as never });
      expect([r.statusCode, r.json().codice], `${m} ${u}`).toEqual([401, 'otp_richiesto']);
    }
    expect(finto.aggiornamenti).toEqual([]);
    expect((await elenco(a, '', recente)).stato).toBe(200);
    expect((await scrivi(a, 'PATCH', '/ticket/t4', { stato: 'chiuso' }, recente)).stato).toBe(200);
    // Senza l'intestazione che il browser aggiunge a ogni scrittura (CSRF) la richiesta non passa.
    const senza = await a.inject({ method: 'PATCH', url: '/dashboard/api/ticket/t3', headers: recente, payload: { stato: 'chiuso' } });
    expect(senza.statusCode).toBeGreaterThanOrEqual(400);
    expect(finto.aggiornamenti.map((x) => x.taskId)).toEqual(['t4']);
  });
});

describe('ClickUp giù o a limite', () => {
  it('elenco, dettaglio e scritture rispondono 502 con il codice chiaro; tornato su i dati tornano', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.giu = true;
    for (const [m, u, c] of [['GET', '/ticket', undefined], ['GET', '/ticket/t1', undefined], ['GET', '/ticket-viste', undefined], ['GET', '/pacchetti', undefined], ['PATCH', '/ticket/t1', { stato: 'chiuso' }], ['POST', '/ticket', { business: RETI, oggetto: 'X' }], ['POST', '/ticket/t1/messaggi', { testo: 'x' }]] as const) {
      const r = await a.inject({ method: m, url: `/dashboard/api${u}`, headers: { ...OWNER, 'x-richiesta': 'portale' }, payload: c as never });
      expect([r.statusCode, r.json()], `${m} ${u}`).toEqual([502, { errore: 'clickup_non_disponibile' }]);
    }
    expect(await audit()).toEqual([]);
    finto.giu = false;
    expect((await elenco(a)).corpo.totale).toBe(10);
  });

  it('un errore 403 di ClickUp sulla lettura è un 502, mai un 500', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.elencaTaskCrm = async () => {
      throw new ErroreClickUp(403, 'token senza permessi');
    };
    expect((await elenco(a)).stato).toBe(502);
  });

  it('la home resta in piedi se ClickUp non risponde: ticket vuoti, nessun errore', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.giu = true;
    const r = await ottieni(a, '/oggi');
    expect(r.stato).toBe(200);
    expect(r.corpo.da_risolvere.sla_scaduti.n).toBe(0);
  });

  it('la seconda lettura e le pagine successive escono dalla cache: richieste costanti', async () => {
    const { finto } = scenario();
    const n = { elenchi: 0, task: 0 };
    const el = finto.elencaTaskCrm.bind(finto);
    const lt = finto.leggiTask.bind(finto);
    finto.elencaTaskCrm = (async (...x: Parameters<typeof el>) => (n.elenchi++, el(...x))) as typeof el;
    finto.leggiTask = (async (...x: Parameters<typeof lt>) => (n.task++, lt(...x))) as typeof lt;
    const { app: a } = await app({ clickup: finto });
    await elenco(a);
    // Un elenco per la lista dei ticket e uno per quella dei pacchetti (nomi nelle righe), non una richiesta per ticket.
    expect(n).toEqual({ elenchi: 2, task: 0 });
    await elenco(a, '?limite=3');
    await elenco(a, '?limite=3&offset=3');
    await elenco(a, '?stato=risolto');
    await ottieni(a, '/ticket-viste');
    await ottieni(a, '/oggi');
    expect(n).toEqual({ elenchi: 2, task: 0 });
  });

  it('la lettura va sulla corsia interattiva del portale, non su quella di fondo', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    await elenco(a);
    expect(finto.perCategoria.interattiva).toBeGreaterThan(0);
    expect(finto.perCategoria.background).toBe(0);
  });
});

describe('home, KPI, esportazione, opzioni', () => {
  it('la home usa i ticket di ClickUp: da risolvere, SLA, ripartizione per stato', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = (await ottieni(a, '/oggi')).corpo;
    expect(r.da_risolvere.ticket_da_prendere.n).toBe(6);
    expect(r.da_risolvere.sla_scaduti.n).toBe(2);
    expect(r.da_risolvere.sla_scaduti.righe.map((x: { ref: string }) => x.ref).sort()).toEqual(['t10', 't3']);
    expect(r.da_risolvere.sla_a_rischio.n).toBe(1);
    expect(r.ticket.aperti).toBe(8);
    expect(r.ticket.per_stato).toEqual(expect.arrayContaining([{ voce: 'aperto', n: 7 }, { voce: 'in_lavorazione', n: 1 }, { voce: 'risolto', n: 1 }]));
    expect((r.ticket.per_stato as { voce: string }[]).some((x) => x.voce === 'bozza')).toBe(false);
    // Un ticket senza attività resta fuori dalla home di chi non è owner.
    const ass = (await ottieni(a, '/oggi', ASS_RETI)).corpo;
    expect(ass.da_risolvere.ticket_da_prendere.n).toBe(4);
  });

  it('KPI dei ticket e per assegnatario: prima risposta non inventata', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const k = (await ottieni(a, '/kpi/ticket?giorni=7')).corpo;
    expect(k.ticket).toMatchObject({ da_prendere: 6, backlog: 8, risolti: 1, sla_risposta_scaduti: 2, prima_risposta_media_ore: null, prima_risposta_mediana_ore: null, sla_risposta_pct: null });
    const as = (await ottieni(a, '/kpi/assegnatari?giorni=7')).corpo.assegnatari as { assegnato_a: string | null; aperti_ora: number }[];
    expect(as.find((x) => x.assegnato_a === 'ass-reti@example.org')?.aperti_ora).toBe(1);
  });

  it('esportazione CSV con gli stessi filtri e l\'ambito; opzioni dei menu', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await a.inject({ method: 'GET', url: '/dashboard/api/export/ticket?stato=risolto', headers: ASS_RETI });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/csv');
    expect(r.body).toContain('t8');
    expect(r.body).not.toContain('t7');
    const o = (await ottieni(a, '/ticket-opzioni', ASS_RETI)).corpo;
    expect(o.assegnatari).toEqual([{ valore: 'owner@example.org', nome: 'elia' }, { valore: 'ass-reti@example.org', nome: 'assistente' }]);
    expect(o.business).toEqual([RETI]);
    expect((await ottieni(a, '/ticket-opzioni')).corpo.business).toEqual(expect.arrayContaining([RETI, VISUAL, HEY]));
    // Chi non può assegnare (amministrazione) non riceve l'elenco dei membri né le loro email; il server non legge nemmeno i membri.
    const chiamate = finto.chiamate;
    const amm = await ottieni(a, '/ticket-opzioni', AMM_RETI);
    expect(amm.corpo).toEqual({ assegnatari: [], business: [RETI] });
    expect(amm.testo).not.toContain('example.org');
    expect(finto.chiamate).toBe(chiamate);
  });
});

describe('nessun dato personale nei log né nel DB (#59, #74, #97)', () => {
  it('letture, scritture ed errori non lasciano nomi, email o testi nei log; il registro ha solo id e nomi di campi', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = scenario();
    finto.commentiDi.set('t1', [{ id: 'c1', testo: 'Il modem del cliente non si accende', autore: 'elia', data: new Date(ORA - H) }]);
    const { app: a } = await app({ clickup: finto, logger });
    await elenco(a);
    await ottieni(a, '/ticket/t1');
    await ottieni(a, '/ticket/t1/conversazione');
    await ottieni(a, '/pacchetti');
    await scrivi(a, 'PATCH', '/ticket/t1', { stato: 'in_lavorazione', assegnato_a: 'ass-reti@example.org' });
    await scrivi(a, 'POST', '/ticket/t1/messaggi', { testo: 'Il modem del cliente non si accende' });
    await scrivi(a, 'POST', '/ticket', { business: RETI, oggetto: 'Mario Rossi chiama', cliente_task_id: 'c-reti1' });
    finto.faiFallire = () => new ErroreClickUp(400, 'valore Mario Rossi non valido');
    await scrivi(a, 'PATCH', '/ticket/t4', { stato: 'chiuso' });
    finto.faiFallire = undefined;
    finto.giu = true;
    await scrivi(a, 'PATCH', '/ticket/t4', { stato: 'chiuso' });
    const log = righe.join('\n');
    for (const s of [...SENSIBILI, 'ass-reti@example.org', 'owner@example.org']) expect(log, s).not.toContain(s);
    const tabelle = await admin.query(`SELECT row_to_json(a)::text AS r FROM audit_log a UNION ALL SELECT row_to_json(d)::text FROM documenti d UNION ALL SELECT row_to_json(i)::text FROM impostazioni i UNION ALL SELECT row_to_json(v)::text FROM avvisi v`);
    const db = tabelle.rows.map((x) => x.r as string).join('\n');
    for (const s of [...SENSIBILI, 'ass-reti@example.org', 'owner@example.org', 'Mario Rossi chiama']) expect(db, s).not.toContain(s);
  });
});

describe('configurazione', () => {
  it('le liste dei ticket e dei pacchetti hanno un default e si cambiano dalle Variabili', () => {
    expect(cfgTest(ENV_DASH).ticketing).toEqual({ listaTicket: LISTA_TICKET_DEFAULT, listaPacchetti: LISTA_PACCHETTI_DEFAULT });
    expect(cfgTest({ ...ENV_DASH, CLICKUP_LIST_ID_TICKET: 'abc123', CLICKUP_LIST_ID_PACCHETTI: 'def456' }).ticketing).toEqual({ listaTicket: 'abc123', listaPacchetti: 'def456' });
    const voci = catalogoVariabili().map((v) => v.chiave);
    expect(voci).toEqual(expect.arrayContaining(['CLICKUP_LIST_ID_TICKET', 'CLICKUP_LIST_ID_PACCHETTI']));
  });

  it('una lista diversa da quella configurata non è un ticket', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto, env: { CLICKUP_LIST_ID_TICKET: 'altra-lista' } });
    finto.campiPerLista.set('altra-lista', CAMPI_TICKET());
    expect(refs(await elenco(a))).toEqual([]);
    expect((await ottieni(a, '/ticket/t1')).stato).toBe(404);
  });
});

describe('regole pure: SLA, saldo, stati', () => {
  it('stato di ClickUp: per nome, altrimenti per tipo', () => {
    expect(statoDaClickUp('Bozza', 'open')).toBe('bozza');
    expect(statoDaClickUp('in attesa cliente', 'open')).toBe('in_attesa_cliente');
    expect(statoDaClickUp('In Lavorazione', 'custom')).toBe('in_lavorazione');
    expect(statoDaClickUp('strano', 'closed')).toBe('chiuso');
    expect(statoDaClickUp('strano', 'done')).toBe('risolto');
    expect(statoDaClickUp('strano', 'open')).toBe('aperto');
  });

  it('saldo: ore per 60 meno i minuti; può andare sotto zero', () => {
    expect(saldoPacchetto(10, [90, 30])).toEqual({ ore_acquistate: 10, minuti_acquistati: 600, minuti_usati: 120, minuti_residui: 480, esaurito: false });
    expect(saldoPacchetto(1.5, [])).toMatchObject({ minuti_acquistati: 90, minuti_residui: 90, esaurito: false });
    expect(saldoPacchetto(1, [60])).toMatchObject({ minuti_residui: 0, esaurito: true });
    expect(saldoPacchetto(1, [45.5, 30])).toMatchObject({ minuti_usati: 75.5, minuti_residui: -15.5, esaurito: true });
  });

  it('le regole cambiate dopo non ricalcolano i ticket già aperti: la scadenza scritta è la fonte (#48, #145)', async () => {
    const t0 = new Date('2026-11-03T10:00:00Z');
    const base = { business: '901510121735', creata: t0, priorita: 'normale' as const, stato: 'aperto' as const, piano: null, scritteRisposta: null as Date | null, scritteRisoluzione: null as Date | null };
    const regole = await leggiSla(admin);
    const adesso = new Date('2026-11-03T12:00:00Z');
    const v1 = slaTicket(regole, base, adesso);
    expect(v1.scadePrimaRisposta!.toISOString()).toBe('2026-11-04T10:00:00.000Z');
    // Scadenze scritte all'apertura con le regole di allora (data e ora).
    const scritti = { ...base, scritteRisposta: v1.scadePrimaRisposta, scritteRisoluzione: v1.scadeRisoluzione };
    // Regole nuove, molto più corte: il ticket scritto resta com'era, istante preciso.
    await admin.query(`UPDATE sla_business SET prima_risposta_ore = 1, risoluzione_ore = 2 WHERE business = '*'`);
    const nuove = await leggiSla(admin);
    const congelato = slaTicket(nuove, scritti, adesso);
    expect(congelato.scadePrimaRisposta!.toISOString()).toBe('2026-11-04T10:00:00.000Z');
    expect(congelato.scadeRisoluzione!.toISOString()).toBe(v1.scadeRisoluzione!.toISOString());
    expect(congelato).toMatchObject({ rispostaScaduta: false, scadenzeScritte: true, inizioApprossimato: false });
    // Un ticket senza scadenze scritte usa le regole nuove, dalla creazione.
    const senza = slaTicket(nuove, base, new Date('2026-11-03T12:00:00Z'));
    expect(senza.scadePrimaRisposta!.toISOString()).toBe('2026-11-03T11:00:00.000Z');
    expect(senza.rispostaScaduta).toBe(true);
    // Solo una delle due scritta: l'altra si calcola dalla creazione.
    const meta = slaTicket(nuove, { ...base, scritteRisposta: v1.scadePrimaRisposta }, adesso);
    expect([meta.scadePrimaRisposta!.toISOString(), meta.scadeRisoluzione!.toISOString()]).toEqual(['2026-11-04T10:00:00.000Z', '2026-11-03T12:00:00.000Z']);
  });

  it('inizioSla: ricava l\'inizio dalle scadenze scritte e piano o priorità di prima; fuori da creazione e adesso vale la creazione', async () => {
    const regole = await leggiSla(admin);
    const creata = new Date('2026-11-01T08:00:00Z');
    const adesso = new Date('2026-11-03T08:00:00Z');
    const t = { business: '901510121735', creata, priorita: 'normale' as const, piano: null, scritteRisposta: null as Date | null, scritteRisoluzione: null as Date | null };
    // Aperta da bozza il 2 novembre alle 10 con le regole di partenza (24 e 72 ore).
    const aperta = new Date('2026-11-02T10:00:00Z');
    const scritte = { ...t, scritteRisposta: new Date(aperta.getTime() + 24 * H), scritteRisoluzione: new Date(aperta.getTime() + 72 * H) };
    expect(inizioSla(regole, scritte, adesso).toISOString()).toBe(aperta.toISOString());
    // Priorità di prima: urgente (un quarto del tempo).
    const urgente = { ...t, priorita: 'urgente' as const, scritteRisposta: new Date(aperta.getTime() + 6 * H), scritteRisoluzione: new Date(aperta.getTime() + 18 * H) };
    expect(inizioSla(regole, urgente, adesso).toISOString()).toBe(aperta.toISOString());
    // Senza scadenze scritte: la creazione.
    expect(inizioSla(regole, t, adesso).toISOString()).toBe(creata.toISOString());
    // Un inizio ricavato prima della creazione o nel futuro non è credibile: la creazione.
    expect(inizioSla(regole, { ...t, scritteRisposta: new Date(creata.getTime() + H), scritteRisoluzione: new Date(creata.getTime() + H) }, adesso).toISOString()).toBe(creata.toISOString());
    expect(inizioSla(regole, { ...t, scritteRisoluzione: new Date(adesso.getTime() + 100 * H) }, adesso).toISOString()).toBe(creata.toISOString());
    // Piano sconosciuto per l'attività: la creazione, senza errore.
    expect(inizioSla(regole, { ...scritte, piano: '48h' }, adesso).toISOString()).toBe(creata.toISOString());
  });

  it('bozza, risolto e chiuso non hanno scadenze pendenti; preso in carico = stato diverso da aperto', async () => {
    const regole = await leggiSla(admin);
    const base = { business: '901510121735', creata: new Date('2026-11-01T10:00:00Z'), priorita: 'normale' as const, piano: null, scritteRisposta: null, scritteRisoluzione: null };
    const dopo = new Date('2026-12-01T10:00:00Z');
    expect(slaTicket(regole, { ...base, stato: 'bozza' }, dopo)).toMatchObject({ attivo: false, scaduto: false, scadePrimaRisposta: null, presoInCarico: false });
    expect(slaTicket(regole, { ...base, stato: 'risolto' }, dopo)).toMatchObject({ attivo: false, scaduto: false, presoInCarico: true });
    expect(slaTicket(regole, { ...base, stato: 'chiuso' }, dopo).scaduto).toBe(false);
    expect(slaTicket(regole, { ...base, stato: 'aperto' }, dopo)).toMatchObject({ attivo: true, scaduto: true, rispostaScaduta: true, presoInCarico: false });
    expect(slaTicket(regole, { ...base, stato: 'in_attesa_cliente' }, dopo)).toMatchObject({ rispostaScaduta: false, risoluzioneScaduta: true, presoInCarico: true });
  });

  it('un piano che l\'attività non ha dà piano non valido, senza scadenze', async () => {
    const regole = await leggiSla(admin);
    const r = slaTicket(regole, { business: '901510121735', creata: new Date(), priorita: 'normale', stato: 'aperto', piano: '48h', scritteRisposta: null, scritteRisoluzione: null }, new Date());
    expect(r).toMatchObject({ pianoNonValido: true, scadePrimaRisposta: null, scadeRisoluzione: null });
  });
});

// S3-B (#89): elenco clienti e scheda cliente del CRM, in sola lettura da ClickUp (ClickUpFinto, cache in RAM), con l'ambito per attività (#67, #88, #90).
// Nessun dato del cliente nel DB, nei log o su file (#59, #74). Postgres reale; nessun servizio vero.
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { _perTest } from '../src/dashboard-ui.js';
import { creaClientiCrm } from '../src/clienti-crm.js';
import { CacheClickUp, creaPortaleClickUp } from '../src/clickup-cache.js';
import { creaClientiDocumenti } from '../src/clienti-documenti.js';
import { ErroreClickUp, ErroreCodaClickUpPiena, type CampoLista, type RelazioneCampo, type TaskCrm } from '../src/clickup.js';
import { AUTH, ClickUpFinto, admin, cfgTest, costruisci, logCatturato, poolApp, riservaTest, svuota } from './helpers.js';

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
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: 'lista-doc',
  CLICKUP_LIST_ID_PROFORMA: 'lista-doc',
  // I campi dei clienti si trovano per nome, come in ClickUp: nessuna sovrascrittura.
  CLICKUP_CLIENTI_CAMPO_EMAIL_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_PIVA_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_CF_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_TELEFONO_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: undefined,
};
const cookie = (ruoli: ('owner' | 'amministrazione' | 'assistenza')[], business: string[] | null, sub: string) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const AMM_RETI = cookie(['amministrazione'], [RETI], 'amm-reti');
const AMM_HEY = cookie(['amministrazione'], [HEY], 'amm-hey');
const ASS_RETI = cookie(['assistenza'], [RETI], 'ass-reti');
const SENZA_ATTIVITA = cookie(['amministrazione'], [], 'amm-nessuna');

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI_DOC = [campo('cf-cliente', 'cliente-rif', 'tasks')];
/** Campi della lista CLIENTI, con i nomi reali di ClickUp (#80). */
const CAMPI_CLIENTI = (): CampoLista[] => [
  campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('f-az', 'Azienda', 'short_text'),
  campo('f-piva', 'P.iva', 'short_text'),
  campo('f-mail', 'email lavoro', 'email'),
  campo('f-tel', 'telefono', 'phone'),
  campo('f-cel', 'cellulare', 'phone'),
  campo('f-ind', 'Indirizzo', 'short_text'),
  campo('f-pec', 'pec', 'short_text'),
  campo('f-sdi', 'sdi', 'short_text'),
  campo('f-note', 'note interne', 'text'),
  campo('f-prj', 'progetti collegati', 'tasks'),
  campo('f-cf', 'C.F.', 'short_text'),
  campo('f-ruolo', 'Ruolo', 'drop_down', ['titolare', 'tecnico']),
];

// Dati personali di prova: non devono comparire in DB, log o file.
const DATI_SENSIBILI = [
  'Mario Rossi', 'Rossi Srl', 'Bianchi', 'Verdi', 'Gialli', 'Arancio', 'Luca Referente', 'Anna Referente', 'Senza Attivita', 'Voce Strana',
  '01234567890', 'mario@rossi.example', 'luca@referente.example', 'Chiamare il lunedì', 'Via Roma 1', '+39 333 1234567', '+39 06 1234567', 'Progetto Alfa', 'rossi.pec', 'SDI0001',
];

interface Scenario {
  finto: ClickUpFinto;
}
/**
 * Clienti: due di reti (uno con tutti i campi, due referenti, note, progetti), uno di visual, uno di heyciar, uno con il titolo vuoto e l'Azienda (visual),
 * uno senza Business, uno con una voce che non è un'attività. Documenti: d1 e d2 (reti) e d3 (heyciar) del primo cliente, d4 (reti) del secondo, d5 (reti) con due clienti.
 */
async function scenario(o: { campiClienti?: CampoLista[] } = {}): Promise<Scenario> {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set('lista-doc', CAMPI_DOC);
  finto.campiPerLista.set('lista-clienti', o.campiClienti ?? CAMPI_CLIENTI());
  const cli = (id: string, nome: string, campi: Record<string, string | null> = {}, extra: Partial<TaskCrm> = {}) => finto.aggiungiCrm('lista-clienti', { id, nome, campi, ...extra });
  cli('c-reti1', 'Mario Rossi', {
    'f-biz': 'reti', 'f-az': 'Rossi Srl', 'f-piva': 'IT01234567890', 'f-mail': 'mario@rossi.example', 'f-tel': '+39 06 1234567', 'f-cel': '+39 333 1234567',
    'f-ind': 'Via Roma 1', 'f-pec': 'rossi.pec@example.org', 'f-sdi': 'SDI0001', 'f-note': 'Chiamare il lunedì\nsenza fretta',
  }, { relazioni: { 'f-prj': [{ id: 'prj1', nome: 'Progetto Alfa' }, { id: 'prj2' }] }, creata: new Date('2025-03-04T10:00:00Z') });
  cli('c-reti2', 'Bianchi SRL', { 'f-biz': 'reti', 'f-mail': 'info@bianchi.example' });
  cli('c-vis1', 'Verdi Spa', { 'f-biz': 'visual', 'f-piva': 'IT09876543210' });
  cli('c-hey1', 'Gialli Delta', { 'f-biz': 'heyciar', 'f-tel': '+39 011 7654321' });
  cli('c-vuoto', '', { 'f-biz': 'visual', 'f-az': 'Arancio Spa' });
  cli('c-nobiz', 'Senza Attivita Sas', { 'f-piva': 'IT11111111111' });
  cli('c-strana', 'Voce Strana Srl', { 'f-biz': 'altro' });
  // Referenti: subtask del primo cliente; non sono clienti.
  cli('ref-luca', 'Luca Referente', { 'f-mail': 'luca@referente.example', 'f-tel': '+39 06 1234567' }, { parent: 'c-reti1' });
  cli('ref-anna', 'Anna Referente', {}, { parent: 'c-reti1' });
  // Una task di un'altra lista (un progetto): mai una scheda cliente.
  finto.aggiungiCrm('lista-progetti', { id: 'prj1', nome: 'Progetto Alfa' });

  const rel = (...ids: string[]): Record<string, RelazioneCampo[]> => ({ 'cf-cliente': ids.map((id) => ({ id })) });
  const doc: [string, 'fattura' | 'proforma', string, string, string[]][] = [
    ['d1', 'fattura', RETI, 'doc1', ['c-reti1']],
    ['d2', 'proforma', RETI, 'doc2', ['c-reti1']],
    ['d3', 'fattura', HEY, 'doc3', ['c-reti1']],
    ['d4', 'fattura', RETI, 'doc4', ['c-reti2']],
    ['d5', 'fattura', RETI, 'doc5', ['c-reti1', 'c-reti2']],
  ];
  for (const [ref, tipo, business, task, clienti] of doc) {
    await riservaTest(pool, { ref, tipo, fonte: 'clickup', business, payload: { righe: [{ importo: 100 }] } });
    await admin.query('UPDATE documenti SET clickup_task_id = $2 WHERE ref = $1', [ref, task]);
    finto.aggiungiCrm('lista-doc', { id: task, nome: `F-${ref}`, relazioni: rel(...clienti) });
  }
  return { finto };
}

const app = (o: { clickup?: ClickUpFinto; env?: Record<string, string | undefined>; logger?: unknown } = {}) =>
  costruisci({ pool, cfg: cfgTest({ ...ENV_DASH, ...o.env }), clickup: o.clickup, logger: o.logger });
type App = Awaited<ReturnType<typeof app>>['app'];
type Cliente = { clickup_task_id: string; nome: string; azienda: string | null; business: string | null; business_nome: string | null; partita_iva: string | null; email: string | null; telefono: string | null };
type Elenco = { totale: number; clienti: Cliente[]; campi: string[]; vecchio: boolean; errore?: string };
const elenco = async (a: App, query = '', h: Record<string, string> = OWNER) => {
  const r = await a.inject({ method: 'GET', url: `/dashboard/api/clienti${query}`, headers: h });
  return { stato: r.statusCode, corpo: r.json() as Elenco, testo: r.body };
};
const scheda = async (a: App, id: string, h: Record<string, string> = OWNER) => {
  const r = await a.inject({ method: 'GET', url: `/dashboard/api/clienti/${encodeURIComponent(id)}/scheda`, headers: h });
  return { stato: r.statusCode, corpo: r.json(), testo: r.body };
};
const nomi = (e: { corpo: Elenco }) => e.corpo.clienti.map((c) => c.nome);
/** Quante richieste a ClickUp, divise per tipo: gli elenchi di task, le task singole, il resto (struttura dei campi, nomi degli spazi). */
const conta = (finto: ClickUpFinto) => {
  const n = { elenchi: 0, task: 0 };
  const el = finto.elencaTaskCrm.bind(finto);
  const lt = finto.leggiTask.bind(finto);
  finto.elencaTaskCrm = (async (...a: Parameters<typeof el>) => (n.elenchi++, el(...a))) as typeof el;
  finto.leggiTask = (async (...a: Parameters<typeof lt>) => (n.task++, lt(...a))) as typeof lt;
  return n;
};

describe('elenco: solo i clienti, dalla lista CLIENTI', () => {
  it('solo task padre (i referenti non compaiono), in ordine di nome, con attività, P.IVA, email e telefono', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await elenco(a);
    expect(r.stato).toBe(200);
    expect(r.corpo.totale).toBe(7);
    expect(nomi(r)).toEqual(['Arancio Spa', 'Bianchi SRL', 'Gialli Delta', 'Mario Rossi', 'Senza Attivita Sas', 'Verdi Spa', 'Voce Strana Srl']);
    expect(r.testo).not.toContain('Referente');
    expect(finto.ultimiFiltri?.soloPadri).toBe(true);
    const mario = r.corpo.clienti.find((c) => c.clickup_task_id === 'c-reti1')!;
    expect(mario).toEqual({
      clickup_task_id: 'c-reti1', nome: 'Mario Rossi', azienda: 'Rossi Srl', business: RETI, business_nome: 'reti',
      partita_iva: 'IT01234567890', email: 'mario@rossi.example', telefono: '+39 06 1234567',
    });
    // titolo vuoto: il nome è l'Azienda (e non si ripete)
    const vuoto = r.corpo.clienti.find((c) => c.clickup_task_id === 'c-vuoto')!;
    expect(vuoto).toMatchObject({ nome: 'Arancio Spa', azienda: null, business: VISUAL });
    expect(r.corpo.campi).toEqual(['business', 'azienda', 'partita_iva', 'email', 'telefono']);
    expect(r.testo).not.toContain('333 1234567'); // il cellulare non si legge più
    expect(r.corpo.vecchio).toBe(false);
    await a.close();
  });

  it('paginazione lato server: il totale è quello dei filtri, la pagina rispetta limite e offset', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const p1 = await elenco(a, '?limite=3&offset=0');
    const p2 = await elenco(a, '?limite=3&offset=3');
    const p3 = await elenco(a, '?limite=3&offset=6');
    expect([p1, p2, p3].map((p) => p.corpo.totale)).toEqual([7, 7, 7]);
    expect([nomi(p1).length, nomi(p2).length, nomi(p3).length]).toEqual([3, 3, 1]);
    expect(new Set([...nomi(p1), ...nomi(p2), ...nomi(p3)]).size).toBe(7);
    expect((await elenco(a, '?limite=0')).stato).toBe(400);
    expect((await elenco(a, '?limite=201')).stato).toBe(400);
    expect((await elenco(a, '?offset=-1')).stato).toBe(400);
    await a.close();
  });
});

describe('ambito per attività (#67, #88, #90)', () => {
  it('ogni ruolo vede solo i clienti della sua attività; senza Business o con voce non traducibile solo l\'owner', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const owner = await elenco(a);
    expect(nomi(owner)).toContain('Senza Attivita Sas');
    expect(nomi(owner)).toContain('Voce Strana Srl');
    expect(owner.corpo.clienti.find((c) => c.nome === 'Senza Attivita Sas')).toMatchObject({ business: null, business_nome: null });
    expect(owner.corpo.clienti.find((c) => c.nome === 'Voce Strana Srl')).toMatchObject({ business: null, business_nome: 'altro' });

    const reti = await elenco(a, '', AMM_RETI);
    expect(nomi(reti)).toEqual(['Bianchi SRL', 'Mario Rossi']);
    expect(reti.corpo.totale).toBe(2);
    const hey = await elenco(a, '', AMM_HEY);
    expect(nomi(hey)).toEqual(['Gialli Delta']);
    // L'assistenza legge il CRM come tutti i ruoli (letture aperte), ma sempre nella sua attività.
    expect(nomi(await elenco(a, '', ASS_RETI))).toEqual(['Bianchi SRL', 'Mario Rossi']);
    // Nessuna attività consentita: niente.
    expect((await elenco(a, '', SENZA_ATTIVITA)).corpo).toMatchObject({ totale: 0, clienti: [] });
    // Il browser non riceve mai i clienti fuori ambito, nemmeno come id o in parte.
    for (const fuori of ['Verdi', 'Gialli', 'Arancio', 'Senza Attivita', 'Voce Strana', 'c-vis1', 'c-hey1', 'c-nobiz', 'c-strana', 'c-vuoto', 'altro']) expect(reti.testo).not.toContain(fuori);
    for (const fuori of ['Rossi', 'Bianchi', 'Verdi', 'Arancio', 'Senza Attivita', 'Voce Strana', 'c-reti1', 'c-reti2']) expect(hey.testo).not.toContain(fuori);
    await a.close();
  });

  it('il filtro attività del portale restringe ma non allarga: un ruolo limitato non esce dal suo ambito', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    expect(nomi(await elenco(a, `?business=${VISUAL}`))).toEqual(['Arancio Spa', 'Verdi Spa']);
    expect(nomi(await elenco(a, `?business=${RETI},${HEY}`))).toEqual(['Bianchi SRL', 'Gialli Delta', 'Mario Rossi']);
    // Con un filtro, un cliente senza attività riconosciuta non passa nemmeno all'owner.
    expect(nomi(await elenco(a, `?business=${RETI}`))).not.toContain('Senza Attivita Sas');
    expect(nomi(await elenco(a, `?business=${HEY}`, AMM_RETI))).toEqual([]);
    expect(nomi(await elenco(a, `?business=${RETI},${HEY}`, AMM_RETI))).toEqual(['Bianchi SRL', 'Mario Rossi']);
    await a.close();
  });

  it('campo Business ambiguo (due campi con lo stesso nome): nessuna attività riconosciuta, i ruoli limitati non vedono nulla, l\'owner tutto; un solo avviso', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = await scenario({ campiClienti: [...CAMPI_CLIENTI(), campo('f-biz2', 'Business', 'drop_down', ['reti'])] });
    const { app: a } = await app({ clickup: finto, logger });
    for (let i = 0; i < 3; i++) {
      expect((await elenco(a, '', AMM_RETI)).corpo.totale).toBe(0);
      const o = await elenco(a);
      expect(o.corpo.totale).toBe(7);
      expect(o.corpo.clienti.every((c) => c.business === null)).toBe(true);
      expect(o.corpo.campi).not.toContain('business');
    }
    await a.close();
    const avvisi = righe.filter((l) => l.includes('clienti_crm_campo_ignorato'));
    expect(avvisi.filter((l) => l.includes('"campo":"business"') && l.includes('"motivo":"ambiguo"'))).toHaveLength(1);
    for (const v of DATI_SENSIBILI) expect(righe.join('')).not.toContain(v);
  });
});

describe('ricerca per nome', () => {
  it('nel titolo o nell\'Azienda, senza maiuscole e simboli, solo tra i clienti dell\'ambito', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    expect(nomi(await elenco(a, '?q=ROSSI'))).toEqual(['Mario Rossi']);
    expect(nomi(await elenco(a, '?q=rossi%20s.r.l.'))).toEqual(['Mario Rossi']); // dall'Azienda "Rossi Srl"
    expect(nomi(await elenco(a, '?q=bianchi'))).toEqual(['Bianchi SRL']);
    expect(nomi(await elenco(a, '?q=arancio'))).toEqual(['Arancio Spa']); // titolo vuoto: Azienda
    expect((await elenco(a, '?q=luca')).corpo.totale).toBe(0); // un referente non è un cliente
    // Si combina con l'ambito: il ruolo limitato non trova i clienti degli altri.
    expect(nomi(await elenco(a, '?q=verdi', AMM_RETI))).toEqual([]);
    expect(nomi(await elenco(a, '?q=rossi', AMM_RETI))).toEqual(['Mario Rossi']);
    await a.close();
  });

  it('almeno 2 caratteri utili; parametro ripetuto o troppo lungo: 400, mai 500', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await elenco(a, '?q=a')).stato).toBe(400);
    expect((await elenco(a, '?q=--')).stato).toBe(400);
    expect((await elenco(a, '?q=ro&q=ma')).stato).toBe(400);
    expect((await elenco(a, `?q=${'x'.repeat(201)}`)).stato).toBe(400);
    expect((await elenco(a, '?q=%20%20')).stato).toBe(200); // spazi soli: nessuna ricerca
    await a.close();
  });

  it('nessun oracolo: un nome esistente fuori ambito e uno inesistente danno la stessa risposta, anche con ClickUp in errore', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const esistenteFuori = await elenco(a, '?q=verdi', AMM_RETI); // cliente di visual
    const inesistente = await elenco(a, '?q=zzzzqq', AMM_RETI);
    expect([esistenteFuori.stato, esistenteFuori.testo]).toEqual([inesistente.stato, inesistente.testo]);
    expect(esistenteFuori.corpo).toMatchObject({ totale: 0, clienti: [] });
    // Stesse richieste a ClickUp (nessuna ramificazione sul nome): primo giro per riscaldare, poi il confronto.
    const n1 = finto.chiamate;
    await elenco(a, '?q=verdi', AMM_RETI);
    const spesa1 = finto.chiamate - n1;
    const n2 = finto.chiamate;
    await elenco(a, '?q=zzzzqq', AMM_RETI);
    expect(finto.chiamate - n2).toBe(spesa1);
    await a.close();
    // Con un errore di ClickUp (cache nuova): stesso stato per entrambi.
    finto.elencaTaskCrm = (async () => {
      throw new ErroreClickUp(403, 'vietato');
    }) as never;
    const { app: b } = await app({ clickup: finto });
    const a1 = (await elenco(b, '?q=verdi', AMM_RETI)).stato;
    const a2 = (await elenco(b, '?q=zzzzqq', AMM_RETI)).stato;
    expect([a1, a2]).toEqual([502, 502]);
    await b.close();
  });
});

describe('campi mancanti, ambigui o incerti non si mostrano', () => {
  it('P.IVA mancante, email ambigua, telefono di tipo incerto: nessun valore in risposta, gli altri campi restano, un solo avviso per campo', async () => {
    const { righe, logger } = logCatturato();
    const base = CAMPI_CLIENTI().filter((c) => !['f-piva', 'f-mail', 'f-tel'].includes(c.id));
    const { finto } = await scenario({
      campiClienti: [...base, campo('m1', 'email lavoro', 'email'), campo('m2', 'email lavoro', 'email'), campo('t1', 'telefono', 'short_text')],
    });
    // I valori stanno nei campi presenti in ClickUp (anche quelli scartati): non devono comparire.
    finto.crm.get('lista-clienti')![0]!.campi = { ...finto.crm.get('lista-clienti')![0]!.campi, m1: 'mario@rossi.example', t1: '+39 06 1234567', 'f-piva': 'IT01234567890' };
    const { app: a } = await app({ clickup: finto, logger });
    for (let i = 0; i < 3; i++) {
      const r = await elenco(a);
      expect(r.corpo.campi).toEqual(['business', 'azienda']);
      const mario = r.corpo.clienti.find((c) => c.clickup_task_id === 'c-reti1')!;
      expect(mario).toMatchObject({ partita_iva: null, email: null, business: RETI });
      expect(mario.telefono).toBeNull(); // il telefono è scartato e non c'è più il ripiego sul cellulare
      for (const v of ['01234567890', 'mario@rossi.example', '+39 06 1234567']) expect(r.testo).not.toContain(v);
      const s = await scheda(a, 'c-reti1');
      expect(s.stato).toBe(200);
      expect(s.corpo.campi).not.toContain('partita_iva');
      expect(s.corpo.campi).not.toContain('email');
      expect(s.corpo.campi).not.toContain('telefono');
      expect(s.corpo.campi).not.toContain('cellulare');
      for (const v of ['01234567890', 'mario@rossi.example', '+39 06 1234567']) expect(s.testo).not.toContain(v);
    }
    await a.close();
    const avvisi = righe.filter((l) => l.includes('clienti_crm_campo_ignorato'));
    const per = (campo: string, motivo: string) => avvisi.filter((l) => l.includes(`"campo":"${campo}"`) && l.includes(`"motivo":"${motivo}"`));
    expect(per('partitaIva', 'mancante')).toHaveLength(1);
    expect(per('email', 'ambiguo')).toHaveLength(1);
    expect(per('telefono', 'incerto')).toHaveLength(1);
    for (const v of DATI_SENSIBILI) expect(righe.join('')).not.toContain(v);
  });

  it('note interne mancanti: la scheda non le mostra', async () => {
    const { finto } = await scenario({ campiClienti: CAMPI_CLIENTI().filter((c) => c.id !== 'f-note') });
    const { app: a } = await app({ clickup: finto });
    const s = await scheda(a, 'c-reti1');
    expect(s.corpo.campi).not.toContain('note');
    expect(s.corpo.note).toBeNull();
    expect(s.testo).not.toContain('Chiamare il');
    await a.close();
  });
});

describe('scheda cliente', () => {
  it('dati, referenti, note interne, progetti collegati e documenti (owner)', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await scheda(a, 'c-reti1');
    expect(r.stato).toBe(200);
    const c = r.corpo;
    expect(c).toMatchObject({
      clickup_task_id: 'c-reti1', nome: 'Mario Rossi', azienda: 'Rossi Srl', business: RETI, business_nome: 'reti', partita_iva: 'IT01234567890',
      email: 'mario@rossi.example', telefono: '+39 06 1234567', codice_fiscale: null, indirizzo: 'Via Roma 1', pec: 'rossi.pec@example.org', sdi: 'SDI0001',
      note: 'Chiamare il lunedì\nsenza fretta', creato_il: '2025-03-04T10:00:00.000Z', vecchio: false, documenti_stato: 'ok', documenti_totale: 3,
    });
    expect(c.campi).toEqual(['business', 'azienda', 'partita_iva', 'codice_fiscale', 'email', 'telefono', 'indirizzo', 'pec', 'sdi', 'note', 'progetti', 'ruolo']);
    expect(r.testo).not.toContain('333 1234567');
    expect(c.referenti).toEqual([
      { id: 'ref-anna', nome: 'Anna Referente', email: null, telefono: null, ruolo: null },
      { id: 'ref-luca', nome: 'Luca Referente', email: 'luca@referente.example', telefono: '+39 06 1234567', ruolo: null },
    ]);
    // Voci dei menu per il modulo: l'owner può scegliere tra le attività attive con la voce che hanno in ClickUp; i ruoli dal campo Ruolo.
    expect(c.menu.business).toEqual([{ id: RETI, nome: 'reti' }, { id: VISUAL, nome: 'visual' }, { id: HEY, nome: 'heyciar' }].sort((a, b) => a.id.localeCompare(b.id)));
    expect(c.menu.ruolo).toEqual([{ id: 'o-titolare', nome: 'titolare' }, { id: 'o-tecnico', nome: 'tecnico' }]);
    expect(c.progetti).toEqual([{ nome: 'Progetto Alfa' }, { nome: null }]);
    // Documenti del cliente (non quello con due clienti): per l'owner anche quello di un'altra attività; dal più recente.
    expect((c.documenti as { ref: string }[]).map((d) => d.ref).sort()).toEqual(['d1', 'd2', 'd3']);
    expect(c.documenti[0]).toEqual(expect.objectContaining({ tipo: expect.any(String), anno: expect.any(Number), numero: expect.any(Number), stato: expect.any(String), totale: '100.00' }));
    // Lo schermo usa il gruppo, con la stessa funzione di Fatturazione (#197): mai il valore del DB.
    for (const d of c.documenti) expect(['bozza', 'da_pagare', 'pagato', 'completo', 'annullato', null]).toContain(d.gruppo);
    expect(Object.keys(c.documenti[0]).sort()).not.toContain('clickup_task_id');
    // /clienti/:id è la stessa scheda.
    const alt = await a.inject({ method: 'GET', url: '/dashboard/api/clienti/c-reti1', headers: OWNER });
    expect(alt.statusCode).toBe(200);
    expect(alt.json().nome).toBe('Mario Rossi');
    await a.close();
  });

  it('i documenti rispettano l\'ambito del ruolo; il ruolo senza importi non li riceve', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const amm = await scheda(a, 'c-reti1', AMM_RETI);
    expect(amm.stato).toBe(200);
    expect(amm.corpo.documenti.map((d: { ref: string }) => d.ref).sort()).toEqual(['d1', 'd2']); // d3 è di heyciar
    expect(amm.corpo.documenti_totale).toBe(2);
    const ass = await scheda(a, 'c-reti1', ASS_RETI);
    expect(ass.stato).toBe(200);
    expect(ass.corpo).toMatchObject({ documenti: null, documenti_stato: 'riservato', documenti_totale: 0, nome: 'Mario Rossi' });
    expect(ass.testo).not.toContain('"ref"');
    // Un cliente con un solo documento a due clienti collegati: niente (come in tabella).
    expect((await scheda(a, 'c-reti2')).corpo.documenti.map((d: { ref: string }) => d.ref)).toEqual(['d4']);
    await a.close();
  });

  it('fuori ambito, inesistente, referente o task di un\'altra lista: 404 identico, senza leggere altro', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const inesistente = await scheda(a, 'non-esiste');
    expect(inesistente.stato).toBe(404);
    for (const [id, h] of [
      ['c-vis1', AMM_RETI], // di un'altra attività
      ['c-hey1', AMM_RETI],
      ['c-nobiz', AMM_RETI], // senza Business: solo l'owner
      ['c-strana', AMM_HEY], // voce non traducibile: solo l'owner
      ['c-reti1', AMM_HEY],
      ['c-reti1', SENZA_ATTIVITA],
      ['ref-luca', OWNER], // un referente non è un cliente
      ['prj1', OWNER], // un progetto, non un cliente
      ['doc1', OWNER], // un documento
    ] as [string, Record<string, string>][]) {
      const r = await scheda(a, id, h);
      expect([id, r.stato, r.testo]).toEqual([id, 404, inesistente.testo]);
    }
    expect(JSON.parse(inesistente.testo)).toEqual({ errore: 'cliente non trovato' });
    // L'owner vede quelli senza attività riconosciuta.
    expect((await scheda(a, 'c-nobiz')).corpo).toMatchObject({ nome: 'Senza Attivita Sas', business: null });
    expect((await scheda(a, 'c-strana')).corpo).toMatchObject({ nome: 'Voce Strana Srl', business: null, business_nome: 'altro' });
    // Un identificativo che non è di una task: 404 senza chiamare ClickUp.
    const prima = finto.chiamate;
    for (const id of ['../x', 'a b', 'x'.repeat(41), "a'b"]) {
      const r = await a.inject({ method: 'GET', url: `/dashboard/api/clienti/${encodeURIComponent(id)}/scheda`, headers: OWNER });
      expect([id, r.statusCode]).toEqual([id, 404]);
    }
    expect(finto.chiamate).toBe(prima);
    await a.close();
  });

  it('una task archiviata non è un cliente', async () => {
    const { finto } = await scenario();
    finto.archiviate.add('c-reti2');
    const { app: a } = await app({ clickup: finto });
    expect((await scheda(a, 'c-reti2')).stato).toBe(404);
    await a.close();
  });
});

describe('ClickUp non risponde, CRM spento', () => {
  it('ClickUp giù: elenco e scheda rispondono 502 con il codice chiaro; tornato su, i dati tornano', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    finto.giu = true;
    for (const r of [await elenco(a), await scheda(a, 'c-reti1')]) {
      expect(r.stato).toBe(502);
      expect(JSON.parse(r.testo)).toEqual({ errore: 'clickup_non_disponibile' });
    }
    finto.giu = false;
    expect((await elenco(a)).stato).toBe(200);
    expect((await scheda(a, 'c-reti1')).stato).toBe(200);
    await a.close();
  });

  it('con l\'elenco già in cache (scaduto ma entro il massimo) e ClickUp che non lo rilegge si serve il dato vecchio, segnalato', async () => {
    const { finto } = await scenario();
    const cfg = cfgTest(ENV_DASH);
    let ora = 1_000_000;
    const portale = creaPortaleClickUp(finto, new CacheClickUp({ ttlMs: 1000, maxVecchioMs: 3_600_000, ora: () => ora }));
    const log = { warn() {} };
    const crm = creaClientiCrm({ pool, portale, cfg, documenti: creaClientiDocumenti({ portale, cfg, log }), log });
    const owner = { business: null, soldi: true };
    const primo = (await crm.elenco(owner, {})) as { totale: number; vecchio: boolean };
    expect(primo).toMatchObject({ totale: 7, vecchio: false });
    ora += 10_000; // oltre il TTL
    finto.elencaTaskCrm = (async () => {
      throw new ErroreClickUp(0, 'ClickUp giù');
    }) as never;
    expect(await crm.elenco(owner, {})).toMatchObject({ totale: 7, vecchio: true });
  });

  it('un errore di ClickUp che non è un guasto di rete (403) è un 502, mai un 500; un bug resta un 500', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const el = finto.elencaTaskCrm.bind(finto);
    finto.elencaTaskCrm = (async () => {
      throw new ErroreClickUp(403, 'vietato');
    }) as never;
    expect((await elenco(a)).stato).toBe(502);
    finto.elencaTaskCrm = (async () => {
      throw new TypeError('bug');
    }) as never;
    expect((await elenco(a)).stato).toBe(500);
    finto.elencaTaskCrm = el;
    finto.leggiTask = (async () => {
      throw new ErroreClickUp(403, 'vietato');
    }) as never;
    expect((await scheda(a, 'c-reti1')).stato).toBe(502);
    await a.close();
  });

  it('coda ClickUp piena: l\'errore sale com\'è (503 dal gestore degli errori), non diventa un 502 né un 500', async () => {
    const portale = {
      elenco: async () => {
        throw new ErroreCodaClickUpPiena();
      },
    } as never;
    const cfg = cfgTest(ENV_DASH);
    const log = { warn() {} };
    const documenti = creaClientiDocumenti({ portale, cfg, log });
    const crm = creaClientiCrm({ pool, portale, cfg, documenti, log });
    await expect(crm.elenco({ business: null, soldi: true }, {})).rejects.toBeInstanceOf(ErroreCodaClickUpPiena);
  });

  it('i documenti non disponibili (ClickUp rifiuta la lista dei documenti) non rompono la scheda', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const el = finto.elencaTaskCrm.bind(finto);
    finto.elencaTaskCrm = (async (lista: string, ...r: unknown[]) => {
      if (lista === 'lista-doc') throw new ErroreClickUp(500, 'giù');
      return (el as (l: string, ...x: unknown[]) => unknown)(lista, ...r);
    }) as never;
    const r = await scheda(a, 'c-reti1');
    expect(r.stato).toBe(200);
    expect(r.corpo).toMatchObject({ nome: 'Mario Rossi', documenti: null, documenti_stato: 'non_disponibile' });
    await a.close();
  });

  it('campo cliente dei documenti assente: documenti non disponibili, il resto della scheda c\'è', async () => {
    const { finto } = await scenario();
    finto.campiPerLista.set('lista-doc', [campo('altro', 'progetto-rif', 'tasks')]);
    const { app: a } = await app({ clickup: finto });
    expect((await scheda(a, 'c-reti1')).corpo).toMatchObject({ nome: 'Mario Rossi', documenti_stato: 'non_disponibile' });
    await a.close();
  });

  it('CRM spento (nessuna lista CLIENTI) o senza ClickUp: elenco vuoto, scheda 501 come prima', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto, env: { CLICKUP_LIST_ID_CLIENTI: undefined } });
    const prima = finto.chiamate;
    expect((await elenco(a)).corpo).toEqual({ totale: 0, clienti: [] });
    const s = await scheda(a, 'c-reti1');
    expect(s.stato).toBe(501);
    expect(s.corpo.codice).toBe('non_disponibile');
    expect(finto.chiamate).toBe(prima);
    await a.close();

    const { app: b } = await app(); // lista configurata ma niente strato ClickUp
    expect((await elenco(b)).corpo).toEqual({ totale: 0, clienti: [] });
    expect((await scheda(b, 'c-reti1')).stato).toBe(501);
    await b.close();
  });
});

describe('richieste a ClickUp costanti per pagina', () => {
  it('elenco: lo stesso numero di richieste con 7 o 200 clienti; il secondo giro entro il TTL non rilegge gli elenchi', async () => {
    const misura = async (extra: number) => {
      await svuota();
      const { finto } = await scenario();
      for (let i = 0; i < extra; i++) finto.aggiungiCrm('lista-clienti', { id: `x${i}`, nome: `Cliente ${i}`, campi: { 'f-biz': i % 2 ? 'reti' : 'visual', 'f-mail': `x${i}@example.org` } });
      const { app: a } = await app({ clickup: finto });
      const n = conta(finto);
      const prima = finto.chiamate;
      const r = await elenco(a, '?limite=200');
      expect(r.corpo.totale).toBe(7 + extra);
      const primo = { richieste: finto.chiamate - prima, elenchi: n.elenchi, task: n.task };
      const di = finto.chiamate;
      await elenco(a, '?limite=10&offset=10&q=cliente');
      expect(n.elenchi).toBe(primo.elenchi); // stessa cache
      const secondo = finto.chiamate - di;
      expect(finto.perCategoria.background).toBe(0); // solo corsia interattiva
      await a.close();
      return { primo, secondo };
    };
    const poche = await misura(0);
    const molte = await misura(200);
    expect(molte).toEqual(poche);
    // Un elenco, la struttura dei campi, i nomi delle attività attive (5 nel DB di prova); mai una richiesta per cliente.
    expect(poche.primo).toEqual({ richieste: 7, elenchi: 1, task: 0 });
  });

  it('scheda: una task (con i referenti), i campi, i nomi delle attività e la mappa dei documenti: uguale con pochi o molti referenti e documenti', async () => {
    const misura = async (extra: number) => {
      await svuota();
      const { finto } = await scenario();
      for (let i = 0; i < extra; i++) {
        finto.aggiungiCrm('lista-clienti', { id: `r${i}`, nome: `Ref ${i}`, parent: 'c-reti1' });
        finto.aggiungiCrm('lista-doc', { id: `xd${i}`, nome: `F-x${i}`, relazioni: { 'cf-cliente': [{ id: 'c-reti1' }] } });
        await riservaTest(pool, { ref: `x${i}`, tipo: 'fattura', fonte: 'clickup', business: RETI, payload: { righe: [{ importo: 1 }] } });
        await admin.query('UPDATE documenti SET clickup_task_id = $2 WHERE ref = $1', [`x${i}`, `xd${i}`]);
      }
      const { app: a } = await app({ clickup: finto });
      const n = conta(finto);
      const prima = finto.chiamate;
      const r = await scheda(a, 'c-reti1');
      expect(r.corpo.referenti.length).toBe(Math.min(2 + extra, 100));
      expect(r.corpo.documenti_totale).toBe(3 + extra);
      expect(r.corpo.documenti.length).toBeLessThanOrEqual(50);
      const primo = { richieste: finto.chiamate - prima, elenchi: n.elenchi, task: n.task };
      const di = finto.chiamate;
      await scheda(a, 'c-reti1');
      expect(n.task).toBe(primo.task); // la task è in cache
      expect(n.elenchi).toBe(primo.elenchi);
      const secondo = finto.chiamate - di;
      await a.close();
      return { primo, secondo };
    };
    const poche = await misura(0);
    const molte = await misura(60);
    expect(molte).toEqual(poche);
    // task (con subtask) + campi di CLIENTI + 5 nomi di attività + campi della lista documenti + elenco documenti.
    expect(poche.primo).toEqual({ richieste: 9, elenchi: 1, task: 1 });
  });
});

describe('niente dati del cliente nel DB, nei log, su file; nessun dato alle rotte a token', () => {
  it('dopo elenco, ricerca, scheda e guasti: nessuna tabella contiene i dati dei clienti; i log non li riportano', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto, logger });
    await elenco(a);
    await elenco(a, '?q=rossi');
    await elenco(a, '?q=verdi', AMM_RETI);
    await scheda(a, 'c-reti1');
    await scheda(a, 'c-vis1', AMM_RETI);
    await scheda(a, 'ref-luca');
    finto.giu = true;
    await elenco(a, '?q=rossi');
    await scheda(a, 'c-reti2');
    finto.giu = false;
    await a.close();

    const tabelle = (await admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)).rows as { table_name: string }[];
    expect(tabelle.length).toBeGreaterThan(5);
    for (const { table_name } of tabelle) {
      for (const v of DATI_SENSIBILI) {
        const r = await admin.query(`SELECT count(*)::int AS n FROM "${table_name}" t WHERE t::text ILIKE $1`, [`%${v}%`]);
        expect(r.rows[0].n, `${table_name} contiene "${v}"`).toBe(0);
      }
    }
    const log = righe.join('');
    expect(log.length).toBeGreaterThan(0);
    for (const v of [...DATI_SENSIBILI, 'rossi', 'verdi']) expect(log, `il log contiene "${v}"`).not.toContain(v);
  });

  it('il modulo non usa il file system né scrive altrove (solo lettura da ClickUp, memoria e DB dei documenti)', () => {
    const src = readFileSync(new URL('../src/clienti-crm.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/from 'node:(fs|child_process|net|http|https)|require\(|console\./);
    expect(src).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });

  it('le rotte a token (/v1) restano vuote: n8n non riceve dati dei clienti, anche con il CRM acceso', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await a.inject({ method: 'GET', url: '/v1/clienti', headers: AUTH.owner });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ totale: 0, clienti: [] });
    expect((await a.inject({ method: 'GET', url: '/v1/clienti/c-reti1', headers: AUTH.owner })).statusCode).toBe(501);
    await a.close();
  });

  it('senza sessione: 401 senza chiamare ClickUp', async () => {
    const { finto } = await scenario();
    const { app: a } = await app({ clickup: finto });
    const prima = finto.chiamate;
    expect((await elenco(a, '', {})).stato).toBe(401);
    expect((await scheda(a, 'c-reti1', {})).stato).toBe(401);
    expect(finto.chiamate).toBe(prima);
    await a.close();
  });
});

describe('interfaccia', () => {
  const S = _perTest.SCRIPT;
  it('elenco con attività, P.IVA, contatto e ricerca per nome; "Nuovo cliente" acceso solo a chi può scrivere l\'anagrafica', () => {
    expect(S).not.toContain('crm_prossimamente');
    expect(S).not.toContain('disponibile a breve');
    expect(S).toContain("puo('crmAnagrafica')?btn('Nuovo cliente',nuovoCliente,'pri','piu')");
    expect(S).toContain("placeholder:'Cerca per nome del cliente'");
    expect(S).toContain('function crm_attivita(');
    expect(S).toContain('puntoBiz(x.business)');
    expect(S).toContain("if(t!==''&&t.length<2){avviso('Scrivi almeno 2 caratteri',true);return;}c.q=t;rifai();");
    expect(S).toContain("if(e&&e.status===400&&c.q){var m=e.message;c.q='';c.offset=0;avviso(m,true);return clienti();}");
    // le colonne e i filtri dell'anagrafica nel DB non ci sono più
    const i = S.indexOf('function clienti(');
    const elencoJs = S.slice(i, S.indexOf('\n}\n', i));
    for (const x of ['fatturato_12m', 'ticket_aperti', 'senza_fatture', 'stati_cliente', 'Esporta']) expect(elencoJs).not.toContain(x);
  });
  it('scheda a tre colonne: informazioni, referenti, note, documenti, progetti; Modifica e referenti secondo il permesso', () => {
    for (const t of ["'Informazioni'", "'Referenti'", "'Note interne'", "'Documenti'", "'Progetti collegati'", "'Aggiungi referente'"]) expect(S).toContain(t);
    expect(S).not.toContain('Sola lettura');
    expect(S).toContain("puo('crmAnagrafica')?E('button',{type:'button',class:'btn sm',id:'crm-modifica'");
    expect(S).toContain("puo('crmScrive')&&x.id!=='nuovo'");
    expect(S).toContain("c.documenti_stato!=='riservato'");
    expect(S).toContain('Documenti non disponibili');
    expect(S).toContain('Non esiste, oppure non è tra i clienti della tua attività.');
    expect(S).not.toContain("'Cellulare'");
    for (const f of ['function modificaCliente(', 'function compositoreCliente(', 'function pannelloContatti(', 'function pannelloAttivita(', 'function ticketPerCliente(', 'function schedaInfo(']) expect(S).not.toContain(f);
    // Restano le parti comuni usate da Fatturazione e dalle altre viste.
    for (const f of ['function barraViste(', 'function chipToggle(']) expect(S).toContain(f);
  });
  it('moduli: Business obbligatorio alla creazione, menu da voci di ClickUp, modifica ottimistica con ritorno al valore precedente, referenti archiviati e non cancellati', () => {
    for (const f of ['function nuovoCliente(', 'function crm_form(', 'function crm_modulo(', 'function crm_ottimistico(', 'function crm_modificaCliente(', 'function crm_modificaReferente(', 'function crm_archiviaReferente(', 'function crm_disegna(']) expect(S).toContain(f);
    expect(S).toContain("api('/clienti-menu')");
    expect(S).toContain("{k:'business',t:'Attività',voci:m.business,obbl:true,attuale:pre}");
    expect(S).toContain("chiama('POST','/clienti',v)");
    expect(S).toContain("chiama('PATCH','/clienti/'+enc(c.clickup_task_id),v)");
    expect(S).toContain("chiama('DELETE','/contatti/'+enc(x.id))");
    // Nessuna cancellazione di clienti dal portale.
    expect(S).not.toMatch(/chiama\('DELETE','\/clienti/);
    // Il cambio di attività si offre solo all'owner.
    expect(S).toContain('var proprietario=S.me.business===null;');
    // Ottimistico: copia di prima, ridisegno, ritorno al valore precedente in caso di errore.
    const i = S.indexOf('function crm_ottimistico(');
    const js = S.slice(i, S.indexOf('\n}\n', i));
    expect(js).toContain('JSON.parse(JSON.stringify(c))');
    expect(js).toContain('crm_disegna(prima)');
    // Il cellulare non è nel modulo.
    expect(S).not.toContain("k:'cellulare'");
  });
  it('dopo una richiesta lenta la scheda si ridisegna solo se la pagina è ancora quella (rilettura e ritorno al valore precedente)', () => {
    expect(S).toContain('function crm_inScheda(');
    const i = S.indexOf('function crm_ottimistico(');
    const js = S.slice(i, S.indexOf('\n}\n', i));
    expect(js).toContain('if(crm_inScheda(id)){S.cl.dati=n;crm_disegna(n);}');
    expect(js).toContain('if(crm_inScheda(id)){S.cl.dati=prima;crm_disegna(prima);}');
    expect(js).not.toMatch(/if\(S\.cl&&S\.cl\.id===id\)/);
    const k = S.indexOf('function crm_inScheda(');
    expect(S.slice(k, S.indexOf('\n}\n', k))).toContain("R.sez==='crm'&&R.sub==='clienti'&&R.id===id");
  });
  it('menu a tendina facoltativi (ruolo): la voce vuota c\'è sempre, anche in modifica; quello obbligatorio (attività) no se ha già un valore', () => {
    expect(S).toContain("m.obbl?(m.attuale?null:'Scegli…'):'Nessuno'");
    expect(S).toContain("m.attuale||(m.obbl&&m.voci.length===1?m.voci[0].id:'')");
    expect(S).toContain("voci:c.menu.business,obbl:true,attuale:c.business||''");
    expect(S).not.toContain("m.obbl||m.attuale?");
  });
  it('ClickUp giù o coda piena: messaggio chiaro con Riprova (502 e 503), mai una pagina rotta', () => {
    expect(S).toContain('function crm_guasto(');
    expect(S).toContain('ClickUp non risponde in questo momento: riprova tra poco.');
    expect(S).toContain('ClickUp ha troppe richieste in coda');
    expect(S).toContain("if(e&&(e.status===502||e.status===503)){crm_guasto('Clienti',e);return;}");
    expect(S).toContain("if(e&&(e.status===502||e.status===503)){crm_guasto('Cliente',e);return;}");
  });
  it('accessibilità: campi con etichetta collegata, errore annunciato (role alert) e campo segnato aria-invalid, intestazioni di colonna, trattino letto "non indicato"', () => {
    expect(S).toContain("E('label',{for:pref+d.k");
    expect(S).toContain("id:'crm-err',role:'alert'");
    expect(S).toContain("setAttribute('aria-invalid','true')");
    expect(S).toContain("'aria-required':d.obbl?'true':null");
    expect(S).toContain("'Modifica il referente '+x.nome");
    expect(S).toContain("E('th',{scope:'col',text:'Cliente'})");
    expect(S).toContain("text:'non indicato'");
    expect(S).toContain("role:'alert'");
  });
});

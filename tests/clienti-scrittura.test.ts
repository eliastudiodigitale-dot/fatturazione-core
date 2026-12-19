// S3-C: creazione e modifica dei clienti e dei referenti dal portale, scritti su ClickUp (ClickUpFinto, cache in RAM) con l'ambito per attività (#67, #88, #90).
// Nessun dato di persone o aziende nel DB, nei log o su file (#59, #74): il DB riceve solo il registro operazioni con i NOMI dei campi. Postgres di test; nessun servizio vero.
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { creaStratoPortale } from '../src/clickup-cache.js';
import { creaAmbitoClienti } from '../src/clienti-ambito.js';
import { creaClientiScrittura } from '../src/clienti-scrittura.js';
import { cifraPivaValida } from '../src/clienti-validazione.js';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { ClickUpFinto, admin, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const SEGRETO = 's'.repeat(40);
const RETI = '901510121735';
const VISUAL = '90158195857';
const HEY = '1201170000006998';
const PIVA_CENTRO = '1201170000003146'; // lo spazio P.Iva: centro comune, non è un'attività
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: 'https://gestione.example.org',
  CLICKUP_LIST_ID_FATTURA: 'lista-doc',
  CLICKUP_LIST_ID_PROFORMA: 'lista-doc',
  CLICKUP_CLIENTI_CAMPO_EMAIL_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_PIVA_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_CF_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_TELEFONO_ID: undefined,
  CLICKUP_CLIENTI_CAMPO_BUSINESS_ID: undefined,
};
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
/** `accesso`: secondi fa dell'ultima autenticazione (undefined = sessione senza auth_time, cioè accesso non recente). */
const cookie = (ruoli: Ruolo[], business: string[] | null, sub: string, accesso?: number) => ({
  cookie: `__Host-dash_sess=${firma({ sub, nome: sub, email: `${sub}@example.org`, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600, ...(accesso === undefined ? {} : { auth_time: Math.floor(Date.now() / 1000) - accesso }) }, SEGRETO)}`,
});
const OWNER = cookie(['owner'], null, 'owner');
const OWNER_RECENTE = cookie(['owner'], null, 'owner', 30);
const AMM_RETI = cookie(['amministrazione'], [RETI], 'amm-reti');
const AMM_HEY = cookie(['amministrazione'], [HEY], 'amm-hey');
const ASS_RETI = cookie(['assistenza'], [RETI], 'ass-reti');
const ASS_HEY = cookie(['assistenza'], [HEY], 'ass-hey');

const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI = (): CampoLista[] => [
  campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  campo('f-az', 'Azienda', 'short_text'),
  campo('f-piva', 'P.iva', 'short_text'),
  campo('f-cf', 'C.F.', 'short_text'),
  campo('f-mail', 'email lavoro', 'email'),
  campo('f-tel', 'telefono', 'phone'),
  campo('f-cel', 'cellulare', 'phone'),
  campo('f-ind', 'Indirizzo', 'short_text'),
  campo('f-pec', 'pec', 'short_text'),
  campo('f-sdi', 'sdi', 'short_text'),
  campo('f-note', 'note interne', 'text'),
  campo('f-prj', 'progetti collegati', 'tasks'),
  campo('f-ruolo', 'Ruolo', 'drop_down', ['titolare', 'tecnico']),
];

const PIVA_1 = '12345678903'; // valida
const PIVA_2 = '00000000018'; // valida
const PIVA_3 = '00000000026'; // valida
const pivaSbagliata = '12345678900';

// Dati personali di prova: non devono comparire in DB o log.
const DATI_SENSIBILI = [
  'Mario Rossi', 'Rossi Srl', 'Verdi Spa', 'mario@rossi.example', 'Nuovo Cliente Srl', 'nuovo@cliente.example', 'Via Nuova 5', '+393331234567', '333 1234567',
  'Referente Nuovo', 'nuovo.ref@example.org', 'Chiamare il lunedì', 'PEC.NUOVA', 'pec.nuova@example.org', 'Luca Referente', PIVA_1, PIVA_2, 'RSSMRA80A01H501U',
];

/**
 * Il valore compare nel testo? Le sequenze di sole cifre (le P.IVA di prova) si cercano come numero a sé, non come pezzo di un altro numero: il log di Fastify
 * ha `responseTime` come float (es. 0.01675000000000182), che ogni tanto contiene per caso "00000000018". Gli altri valori restano una ricerca di sottostringa.
 */
const contieneDato = (testo: string, v: string): boolean => (/^\d+$/.test(v) ? new RegExp(`(?<![\\d.])${v}(?!\\d|\\.\\d)`).test(testo) : testo.includes(v));

interface Scenario {
  finto: ClickUpFinto;
}
function scenario(o: { campi?: CampoLista[] } = {}): Scenario {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set('lista-clienti', o.campi ?? CAMPI());
  const cli = (id: string, nome: string, campi: Record<string, string | null>, extra: Record<string, unknown> = {}) => finto.aggiungiCrm('lista-clienti', { id, nome, campi, ...extra });
  cli('c-reti1', 'Mario Rossi', { 'f-biz': 'reti', 'f-az': 'Rossi Srl', 'f-piva': `IT${PIVA_1}`, 'f-mail': 'mario@rossi.example', 'f-tel': '+39 333 1234567', 'f-sdi': 'xx', 'f-note': 'Chiamare il lunedì' });
  cli('c-vis1', 'Verdi Spa', { 'f-biz': 'visual', 'f-piva': PIVA_2, 'f-mail': 'info@verdi.example' });
  cli('c-nobiz', 'Senza Attivita Sas', {});
  cli('ref-luca', 'Luca Referente', { 'f-mail': 'luca@referente.example' }, { parent: 'c-reti1' });
  cli('ref-vis', 'Referente Visual', {}, { parent: 'c-vis1' });
  return { finto };
}

const app = (o: { clickup?: ClickUpFinto; logger?: unknown } = {}) => costruisci({ pool, cfg: cfgTest({ ...ENV_DASH }), clickup: o.clickup, logger: o.logger });
type App = Awaited<ReturnType<typeof app>>['app'];
const chiama = async (a: App, metodo: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, corpo?: unknown, h: Record<string, string> = OWNER, csrf = true) => {
  const r = await a.inject({ method: metodo, url: `/dashboard/api${url}`, headers: { ...h, ...(csrf ? { 'x-richiesta': 'portale' } : {}) }, payload: corpo as never });
  return { stato: r.statusCode, corpo: r.json() as Record<string, any>, testo: r.body };
};
const nuovoCliente = (extra: Record<string, string> = {}) => ({ nome: 'Nuovo Cliente Srl', business: RETI, ...extra });
const audit = async () => (await admin.query('SELECT chi, ruolo, azione, oggetto, business, dettagli FROM audit_log ORDER BY id')).rows as { chi: string; ruolo: string; azione: string; oggetto: string; business: string | null; dettagli: Record<string, unknown> }[];
/** Task create dal portale (non quelle del test). */
const create = (finto: ClickUpFinto) => [...finto.task].filter(([, v]) => v.t);
const campiDi = (finto: ClickUpFinto, id: string) => Object.fromEntries(finto.task.get(id)!.t!.campi.map((c) => [c.id, c.value]));

describe('le partite IVA di prova sono valide (e una sbagliata no)', () => {
  it('cifra di controllo', () => {
    expect([PIVA_1, PIVA_2, PIVA_3].map(cifraPivaValida)).toEqual([true, true, true]);
    expect(cifraPivaValida(pivaSbagliata)).toBe(false);
    expect(cifraPivaValida('1234567890')).toBe(false);
  });
});

describe('permessi per ruolo', () => {
  it('clienti: owner e amministrazione sì, assistenza 403 (senza chiamare ClickUp); referenti: anche l\'assistenza', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const prima = finto.chiamate;
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente(), ASS_RETI)).stato).toBe(403);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { azienda: 'X' }, ASS_RETI)).stato).toBe(403);
    expect(finto.chiamate).toBe(prima);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente(), AMM_RETI)).stato).toBe(201);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ nome: 'Altro Cliente' }), OWNER)).stato).toBe(201);
    expect((await chiama(a, 'POST', '/clienti/c-reti1/contatti', { nome: 'Referente Nuovo' }, ASS_RETI)).stato).toBe(201);
    expect((await chiama(a, 'PATCH', '/contatti/ref-luca', { telefono: '3331234567' }, ASS_RETI)).stato).toBe(200);
    expect((await chiama(a, 'DELETE', '/contatti/ref-luca', undefined, ASS_RETI)).stato).toBe(200);
    await a.close();
  });

  it('senza sessione 401, senza il segnale CSRF 403: ClickUp non viene toccato', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const prima = finto.chiamate;
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente(), {})).stato).toBe(401);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente(), OWNER, false)).stato).toBe(403);
    expect((await chiama(a, 'DELETE', '/contatti/ref-luca', undefined, OWNER, false)).stato).toBe(403);
    expect(finto.chiamate).toBe(prima);
    expect(create(finto)).toHaveLength(0);
    await a.close();
  });

  it('un cliente non si archivia né si cancella dal portale: nessuna rotta', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await chiama(a, 'DELETE', '/clienti/c-reti1')).stato).toBe(404);
    expect(finto.archiviate.size).toBe(0);
    await a.close();
  });

  it('CRM spento (senza ClickUp): le scritture rispondono 501 dopo il controllo del ruolo', async () => {
    const { app: a } = await app({});
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente())).stato).toBe(501);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente(), ASS_RETI)).stato).toBe(403);
    await a.close();
  });
});

describe('creazione del cliente', () => {
  it('stato "in lavorazione", Business scritto con l\'id della voce, valori normalizzati, subito nell\'elenco; audit solo con i nomi dei campi', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    await chiama(a, 'GET', '/clienti'); // l'elenco in cache non deve nascondere il nuovo cliente
    const r = await chiama(a, 'POST', '/clienti', nuovoCliente({ partita_iva: ` it ${PIVA_3.slice(0, 5)} ${PIVA_3.slice(5)}`, email: 'Nuovo@Cliente.example', telefono: '333 1234567', indirizzo: 'Via Nuova 5', codice_fiscale: 'rssmra80a01h501u', sdi: 'abc1234', pec: 'PEC.NUOVA@example.org' }), OWNER);
    expect(r.stato).toBe(201);
    const id = r.corpo.clickup_task_id as string;
    const [[idCreato, t]] = create(finto);
    expect(idCreato).toBe(id);
    expect(t.t!.stato).toBe('in lavorazione');
    expect(t.t!.nome).toBe('Nuovo Cliente Srl');
    expect(t.t!.parent).toBeUndefined();
    expect(campiDi(finto, id)).toEqual({ 'f-biz': 'o-reti', 'f-piva': PIVA_3, 'f-mail': 'nuovo@cliente.example', 'f-tel': '+393331234567', 'f-ind': 'Via Nuova 5', 'f-cf': 'RSSMRA80A01H501U', 'f-sdi': 'ABC1234', 'f-pec': 'pec.nuova@example.org' });
    const el = await chiama(a, 'GET', '/clienti?q=nuovo%20cliente');
    expect(el.corpo.clienti.map((c: { clickup_task_id: string }) => c.clickup_task_id)).toEqual([id]);
    const righe = await audit();
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({ chi: 'owner', azione: 'cliente.creato', oggetto: id, business: RETI });
    expect(righe[0]!.dettagli).toEqual({ campi: ['nome', 'business', 'partita_iva', 'email', 'telefono', 'indirizzo', 'codice_fiscale', 'sdi', 'pec'] });
    expect(JSON.stringify(righe)).not.toMatch(/Nuovo|example|333|Via/);
    await a.close();
  });

  it('nessun campo obbligatorio tranne il nome e il Business (anche per l\'owner); i campi vuoti non si scrivono; il cellulare non esiste', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await chiama(a, 'POST', '/clienti', { business: RETI })).corpo).toMatchObject({ campo: 'nome' });
    expect((await chiama(a, 'POST', '/clienti', { nome: '   ', business: RETI })).stato).toBe(400);
    const senzaBusiness = await chiama(a, 'POST', '/clienti', { nome: 'Nuovo Cliente Srl' });
    expect(senzaBusiness.stato).toBe(400);
    expect(senzaBusiness.corpo.campo).toBe('business');
    expect((await chiama(a, 'POST', '/clienti', { nome: 'Nuovo Cliente Srl', business: '' })).stato).toBe(400);
    expect((await chiama(a, 'POST', '/clienti', { nome: 'X', business: RETI, cellulare: '+393331234567' })).stato).toBe(400); // campo non previsto
    expect(create(finto)).toHaveLength(0);
    const minimo = await chiama(a, 'POST', '/clienti', { nome: 'Solo Nome', business: RETI, azienda: '', email: '', telefono: '' });
    expect(minimo.stato).toBe(201);
    expect(campiDi(finto, minimo.corpo.clickup_task_id)).toEqual({ 'f-biz': 'o-reti' });
    await a.close();
  });

  it('ambito: chi non è owner sceglie solo tra le proprie attività; lo spazio P.Iva e le attività inventate non valgono; voce mancante = rifiuto', async () => {
    const { finto } = scenario();
    finto.nomiSpazio.set('900000000001', 'altro'); // un'attività attiva senza voce nel menu Business
    finto.nomiSpazio.set(PIVA_CENTRO, 'P.Iva');
    const { app: a } = await app({ clickup: finto });
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ business: HEY }), AMM_RETI)).stato).toBe(403);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ business: VISUAL }), AMM_RETI)).stato).toBe(403);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ business: PIVA_CENTRO }), AMM_RETI)).stato).toBe(403);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ business: PIVA_CENTRO }), OWNER)).stato).toBe(400);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ business: '999999' }), OWNER)).stato).toBe(400);
    const senzaVoce = await chiama(a, 'POST', '/clienti', nuovoCliente({ business: '900000000001' }), OWNER);
    expect(senzaVoce.stato).toBe(422);
    expect(senzaVoce.corpo.codice).toBe('voce_business_mancante');
    expect(create(finto)).toHaveLength(0);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ business: RETI }), AMM_RETI)).stato).toBe(201);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ nome: 'Per Heyciar', business: HEY }), OWNER)).stato).toBe(201);
    await a.close();
  });

  const NON_VALIDI: [string, string, string][] = [
    ['partita_iva', pivaSbagliata, 'cifra di controllo'],
    ['partita_iva', '1234567', 'corto'],
    ['partita_iva', 'ABCDEFGHIJK', 'lettere'],
    ['email', 'non-una-email', 'senza chiocciola'],
    ['email', 'a@b', 'senza dominio'],
    ['email', 'a b@example.org', 'spazio'],
    ['pec', 'pec@@example.org', 'pec doppia chiocciola'],
    ['telefono', '12ab34', 'lettere'],
    ['telefono', '+39 12', 'troppo corto'],
    ['telefono', '+0123456789', 'prefisso 0'],
    ['sdi', 'ABC12', 'corto'],
    ['sdi', 'ABC1234!', 'simbolo'],
    ['codice_fiscale', 'ABC', 'corto'],
    ['nome', 'Nome\u0007con campanello', 'controllo'],
    ['azienda', 'x'.repeat(201), 'lungo'],
    ['indirizzo', 'a\nb', 'a capo'],
    ['note', 'x'.repeat(4001), 'lunghe'],
  ];
  it.each(NON_VALIDI)('validazione: %s non valido (%s) = 400 con il nome del campo e senza il valore', async (campoErrato, valore) => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await chiama(a, 'POST', '/clienti', nuovoCliente({ [campoErrato]: valore }));
    expect(r.stato).toBe(400);
    expect(r.testo).not.toContain(valore.slice(0, 12));
    if (r.corpo.campo) expect(r.corpo.campo).toBe(campoErrato);
    expect(create(finto)).toHaveLength(0);
    await a.close();
  });

  it('valori accettati: telefono con 00 o +39 aggiunto, P.IVA con IT, C.F. di 11 cifre, note a capo', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await chiama(a, 'POST', '/clienti', nuovoCliente({ telefono: '0039 06 1234567', partita_iva: `IT${PIVA_3}`, codice_fiscale: PIVA_3, note: 'riga uno\r\nriga due' }));
    expect(r.stato).toBe(201);
    expect(campiDi(finto, r.corpo.clickup_task_id)).toMatchObject({ 'f-tel': '+39061234567', 'f-piva': PIVA_3, 'f-cf': PIVA_3, 'f-note': 'riga uno\nriga due' });
    await a.close();
  });
});

describe('doppioni', () => {
  it('stessa P.IVA (anche con IT e spazi) o stessa email (maiuscole): 409; l\'owner riceve id e campo, gli altri solo "cliente già presente"', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const tentativi: [Record<string, string>, string][] = [
      [{ partita_iva: `IT ${PIVA_1}` }, 'partita_iva'],
      [{ email: ' MARIO@Rossi.example ' }, 'email'],
    ];
    for (const [extra, campoAtteso] of tentativi) {
      const owner = await chiama(a, 'POST', '/clienti', nuovoCliente(extra), OWNER);
      expect(owner.stato).toBe(409);
      expect(owner.corpo).toEqual({ errore: 'cliente già presente', codice: 'cliente_gia_presente', id: 'c-reti1', campo: campoAtteso });
      const amm = await chiama(a, 'POST', '/clienti', nuovoCliente(extra), AMM_RETI);
      expect(amm.stato).toBe(409);
      expect(amm.corpo).toEqual({ errore: 'cliente già presente', codice: 'cliente_gia_presente' });
    }
    // Un doppione in un'altra attività si segnala allo stesso modo, senza dire che è di un'altra attività né chi è.
    const fuori = await chiama(a, 'POST', '/clienti', nuovoCliente({ partita_iva: PIVA_2 }), AMM_RETI);
    expect(fuori.stato).toBe(409);
    expect(fuori.testo).not.toMatch(/c-vis1|Verdi|visual/);
    expect(create(finto)).toHaveLength(0);
    await a.close();
  });

  it('due richieste insieme con la stessa P.IVA: una crea, l\'altra riceve il 409 (lucchetto in RAM)', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await Promise.all([chiama(a, 'POST', '/clienti', nuovoCliente({ partita_iva: PIVA_3 })), chiama(a, 'POST', '/clienti', nuovoCliente({ nome: 'Altro', partita_iva: PIVA_3 }), AMM_RETI)]);
    expect(r.map((x) => x.stato).sort()).toEqual([201, 409]);
    expect(create(finto)).toHaveLength(1);
    await a.close();
  });

  it('un cliente archiviato non conta come doppione; il referente con la stessa email non è un cliente', async () => {
    const { finto } = scenario();
    finto.archiviate.add('c-vis1');
    const { app: a } = await app({ clickup: finto });
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ email: 'luca@referente.example' }))).stato).toBe(201);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ nome: 'Altro', partita_iva: PIVA_2 }))).stato).toBe(201);
    await a.close();
  });
});

describe('campi mancanti, ambigui o incerti: rifiuto (fail closed)', () => {
  it('P.IVA mancante, email ambigua, telefono di tipo incerto: 422 con un solo avviso per campo, senza valori; gli altri campi si scrivono', async () => {
    const { righe, logger } = logCatturato();
    const base = CAMPI().filter((c) => !['f-piva', 'f-mail', 'f-tel'].includes(c.id));
    const { finto } = scenario({ campi: [...base, campo('m1', 'email lavoro', 'email'), campo('m2', 'email lavoro', 'email'), campo('t1', 'telefono', 'short_text')] });
    const { app: a } = await app({ clickup: finto, logger });
    for (let i = 0; i < 3; i++) {
      for (const extra of [{ partita_iva: PIVA_3 }, { email: 'nuovo@cliente.example' }, { telefono: '333 1234567' }] as Record<string, string>[]) {
        const r = await chiama(a, 'POST', '/clienti', nuovoCliente(extra));
        expect(r.stato).toBe(422);
        expect(r.corpo.codice).toBe('campo_non_scrivibile');
        expect(r.testo).not.toMatch(/nuovo@|333|1234567/);
      }
      expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { partita_iva: PIVA_3 })).stato).toBe(422);
    }
    expect(create(finto)).toHaveLength(0);
    expect(finto.campiImpostati).toHaveLength(0);
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente({ indirizzo: 'Via Nuova 5' }))).stato).toBe(201);
    await a.close();
    const avvisi = righe.filter((l) => l.includes('clienti_crm_campo_non_scrivibile'));
    const per = (c: string, m: string) => avvisi.filter((l) => l.includes(`"campo":"${c}"`) && l.includes(`"motivo":"${m}"`));
    expect(per('partitaIva', 'mancante')).toHaveLength(1);
    expect(per('email', 'ambiguo')).toHaveLength(1);
    expect(per('telefono', 'incerto')).toHaveLength(1);
    // Una sola riga per campo scartato: solo "campo_non_scrivibile", mai anche "campo_ignorato".
    expect(righe.filter((l) => l.includes('clienti_crm_campo_ignorato'))).toHaveLength(0);
    for (const campoK of ['partitaIva', 'email', 'telefono']) expect(righe.filter((l) => l.includes(`"campo":"${campoK}"`)), campoK).toHaveLength(1);
    for (const v of DATI_SENSIBILI) expect(contieneDato(righe.join(''), v), `il log contiene "${v}"`).toBe(false);
  });

  it('campo Business mancante: nessuna creazione', async () => {
    const { finto } = scenario({ campi: CAMPI().filter((c) => c.id !== 'f-biz') });
    const { app: a } = await app({ clickup: finto });
    const r = await chiama(a, 'POST', '/clienti', nuovoCliente());
    expect(r.stato).toBe(422);
    expect(create(finto)).toHaveLength(0);
    await a.close();
  });
});

describe('errori di ClickUp', () => {
  it('un 400 di ClickUp su un valore è un 422 senza il valore (non un 502); rete, 5xx e 403 restano 502; coda piena 502 come per le letture', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto, logger });
    finto.faiFallire = (op) => (op === 'crea' ? new ErroreClickUp(400, 'valore non valido: nuovo@cliente.example') : undefined);
    const r = await chiama(a, 'POST', '/clienti', nuovoCliente({ email: 'nuovo@cliente.example' }));
    expect(r.stato).toBe(422);
    expect(r.corpo.codice).toBe('valore_rifiutato');
    expect(r.testo).not.toContain('nuovo@cliente.example');
    finto.faiFallire = (op) => (op === 'campo' ? new ErroreClickUp(400, 'x') : undefined);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { indirizzo: 'Via Nuova 5' })).stato).toBe(422);
    for (const e of [new ErroreClickUp(503, 'x'), new ErroreClickUp(403, 'x'), new ErroreClickUp(0, 'rete')]) {
      finto.faiFallire = (op) => (op === 'crea' ? e : undefined);
      expect([e.status, (await chiama(a, 'POST', '/clienti', nuovoCliente())).stato]).toEqual([e.status, 502]);
    }
    finto.faiFallire = undefined;
    finto.giu = true;
    expect((await chiama(a, 'POST', '/clienti', nuovoCliente())).stato).toBe(502);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { indirizzo: 'Via Nuova 5' })).stato).toBe(502);
    finto.giu = false;
    await a.close();
    expect(create(finto)).toHaveLength(0);
    expect(await audit()).toHaveLength(0); // niente scritto, niente nel registro
    for (const v of DATI_SENSIBILI) expect(contieneDato(righe.join(''), v), `il log contiene "${v}"`).toBe(false);
  });
});

describe('modifica del cliente', () => {
  it('si scrivono solo i campi cambiati; un campo vuoto lo svuota; il nome è il titolo; audit con i soli nomi', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await chiama(a, 'PATCH', '/clienti/c-reti1', {
      nome: 'Mario Rossi Nuovo',
      email: 'MARIO@rossi.example', // uguale (maiuscole): non cambia
      telefono: '+393331234567', // uguale con altra formattazione: non cambia
      indirizzo: 'Via Nuova 5',
      note: '', // svuota
      pec: 'pec.nuova@example.org',
    });
    expect(r.stato).toBe(200);
    expect(r.corpo.modificati.sort()).toEqual(['indirizzo', 'nome', 'note', 'pec']);
    expect(finto.aggiornamenti).toEqual([{ taskId: 'c-reti1', mod: { nome: 'Mario Rossi Nuovo' } }]);
    expect(finto.campiImpostati.map((c) => [c.campoId, c.valore]).sort()).toEqual([['f-ind', 'Via Nuova 5'], ['f-note', null], ['f-pec', 'pec.nuova@example.org']]);
    const righe = await audit();
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({ chi: 'owner', azione: 'cliente.modificato', oggetto: 'c-reti1', business: RETI });
    expect(new Set(righe[0]!.dettagli.campi as string[])).toEqual(new Set(['nome', 'indirizzo', 'note', 'pec']));
    expect(JSON.stringify(righe)).not.toMatch(/Via|Rossi|example|\+39/);
    // la scheda rilegge i valori nuovi (cache invalidata)
    const s = await chiama(a, 'GET', '/clienti/c-reti1/scheda');
    expect(s.corpo).toMatchObject({ nome: 'Mario Rossi Nuovo', indirizzo: 'Via Nuova 5', note: null, pec: 'pec.nuova@example.org' });
    await a.close();
  });

  it('nulla di cambiato: 200 senza scrivere né registrare; corpo vuoto o campo non previsto: 400; dati storici non conformi non bloccano gli altri campi', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { email: 'mario@rossi.example' })).corpo).toEqual({ modificati: [] });
    expect(finto.campiImpostati).toHaveLength(0);
    expect(await audit()).toHaveLength(0);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', {})).stato).toBe(400);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { cellulare: '+39333' })).stato).toBe(400);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { nome: '' })).stato).toBe(400);
    // lo SDI storico "xx" non è valido, ma non si tocca: la modifica dell'indirizzo passa
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { indirizzo: 'Via Nuova 5' })).stato).toBe(200);
    // se invece si manda uno SDI non valido, 400
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { sdi: 'xx' })).stato).toBe(400);
    await a.close();
  });

  it('ambito: un cliente di un\'altra attività, senza Business, un referente o un inesistente rispondono tutti lo stesso 404 e non si scrive nulla', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const inesistente = await chiama(a, 'PATCH', '/clienti/non-esiste', { indirizzo: 'x' }, AMM_RETI);
    expect(inesistente.stato).toBe(404);
    for (const [id, h] of [['c-vis1', AMM_RETI], ['c-nobiz', AMM_RETI], ['ref-luca', OWNER], ['ref-luca', AMM_RETI], ['c-reti1', AMM_HEY]] as [string, Record<string, string>][]) {
      const r = await chiama(a, 'PATCH', `/clienti/${id}`, { indirizzo: 'Via Nuova 5' }, h);
      expect([id, r.stato, r.testo]).toEqual([id, 404, inesistente.testo]);
    }
    for (const id of ['../x', 'a b', 'x'.repeat(41)]) expect((await chiama(a, 'PATCH', `/clienti/${encodeURIComponent(id)}`, { indirizzo: 'x' })).stato).toBe(404);
    expect(finto.campiImpostati).toHaveLength(0);
    expect(finto.aggiornamenti).toHaveLength(0);
    // l'owner tocca anche un cliente senza attività
    expect((await chiama(a, 'PATCH', '/clienti/c-nobiz', { indirizzo: 'Via Nuova 5' })).stato).toBe(200);
    await a.close();
  });

  it('l\'ambito si decide sul valore di adesso: un cliente spostato in ClickUp da un minuto non si modifica con la cache vecchia', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await chiama(a, 'GET', '/clienti/c-reti1/scheda', undefined, AMM_RETI)).stato).toBe(200); // ora è in cache
    const t = finto.crm.get('lista-clienti')!.find((x) => x.id === 'c-reti1')!;
    t.campi['f-biz'] = 'visual'; // spostato direttamente in ClickUp
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { indirizzo: 'Via Nuova 5' }, AMM_RETI)).stato).toBe(404);
    expect(finto.campiImpostati).toHaveLength(0);
    await a.close();
  });

  it('cambio di Business: solo owner con accesso recente; chi non è owner 403, anche verso la propria attività; il valore scritto è l\'id della voce; stesso valore = nessuna scrittura', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const corpo = { business: VISUAL };
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', corpo, AMM_RETI)).stato).toBe(403);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { business: HEY }, AMM_RETI)).stato).toBe(403);
    // owner con accesso non recente: 401 con l'invito a riautenticarsi, nulla scritto
    const vecchio = await chiama(a, 'PATCH', '/clienti/c-reti1', corpo, OWNER);
    expect(vecchio.stato).toBe(401);
    expect(vecchio.corpo).toMatchObject({ rifai_login: true, url_login: expect.stringContaining('/dashboard/login') });
    expect(finto.campiImpostati).toHaveLength(0);
    // un'attività inesistente o non attiva: 400 anche con accesso recente
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { business: PIVA_CENTRO }, OWNER_RECENTE)).stato).toBe(400);
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { business: '' }, OWNER_RECENTE)).stato).toBe(400);
    // stessa attività: niente da fare, nemmeno l'accesso recente
    expect((await chiama(a, 'PATCH', '/clienti/c-reti1', { business: RETI }, OWNER)).corpo).toEqual({ modificati: [] });
    const ok = await chiama(a, 'PATCH', '/clienti/c-reti1', corpo, OWNER_RECENTE);
    expect(ok.corpo).toEqual({ modificati: ['business'] });
    expect(finto.campiImpostati).toEqual([{ taskId: 'c-reti1', campoId: 'f-biz', valore: 'o-visual' }]);
    expect((await audit())[0]).toMatchObject({ azione: 'cliente.modificato', oggetto: 'c-reti1', business: VISUAL, dettagli: { campi: ['business'] } });
    // ora il cliente è di visual: chi lavora su reti non lo vede più
    expect((await chiama(a, 'GET', '/clienti/c-reti1/scheda', undefined, AMM_RETI)).stato).toBe(404);
    await a.close();
  });

  it('scrittura a metà: i campi già scritti restano nel registro con "parziale", e l\'errore sale', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    finto.faiFallire = (op, arg) => (op === 'campo' && arg.campoId === 'f-pec' ? new ErroreClickUp(400, 'x') : undefined);
    const r = await chiama(a, 'PATCH', '/clienti/c-reti1', { nome: 'Mario Rossi Nuovo', indirizzo: 'Via Nuova 5', pec: 'pec.nuova@example.org' });
    expect(r.stato).toBe(422);
    const righe = await audit();
    expect(righe).toHaveLength(1);
    expect(righe[0]!.dettagli).toEqual({ campi: ['nome', 'indirizzo'], parziale: true });
    await a.close();
  });
});

describe('referenti', () => {
  it('creazione: subtask del cliente (parent), campi e ruolo da menu con l\'id della voce; ambito ereditato; mai sotto un referente', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await chiama(a, 'POST', '/clienti/c-reti1/contatti', { nome: 'Referente Nuovo', email: 'nuovo.ref@example.org', telefono: '333 1234567', ruolo: 'o-tecnico' }, AMM_RETI);
    expect(r.stato).toBe(201);
    const id = r.corpo.clickup_task_id as string;
    const t = finto.task.get(id)!.t!;
    expect(t.parent).toBe('c-reti1');
    expect(t.nome).toBe('Referente Nuovo');
    expect(t.stato).toBeUndefined(); // lo stato "in lavorazione" è deciso solo per i clienti
    expect(campiDi(finto, id)).toEqual({ 'f-mail': 'nuovo.ref@example.org', 'f-tel': '+393331234567', 'f-ruolo': 'o-tecnico' });
    const s = await chiama(a, 'GET', '/clienti/c-reti1/scheda', undefined, AMM_RETI);
    expect(s.corpo.referenti.find((x: { id: string }) => x.id === id)).toEqual({ id, nome: 'Referente Nuovo', email: 'nuovo.ref@example.org', telefono: '+393331234567', ruolo: 'tecnico' });
    expect(await audit()).toMatchObject([{ chi: 'amm-reti', azione: 'contatto.creato', oggetto: id, business: RETI, dettagli: { campi: ['nome', 'email', 'telefono', 'ruolo'], cliente: 'c-reti1' } }]);
    // fuori ambito, inesistente, sotto un referente: lo stesso 404
    const inesistente = await chiama(a, 'POST', '/clienti/non-esiste/contatti', { nome: 'Referente Nuovo' }, AMM_RETI);
    for (const [cliente, h] of [['c-vis1', AMM_RETI], ['c-reti1', ASS_HEY], ['ref-luca', OWNER], ['c-nobiz', ASS_RETI]] as [string, Record<string, string>][]) {
      const x = await chiama(a, 'POST', `/clienti/${cliente}/contatti`, { nome: 'Referente Nuovo' }, h);
      expect([cliente, x.stato, x.testo]).toEqual([cliente, 404, inesistente.testo]);
    }
    expect(create(finto)).toHaveLength(1);
    // ruolo che non è una voce del menu: 400
    expect((await chiama(a, 'POST', '/clienti/c-reti1/contatti', { nome: 'Referente Nuovo', ruolo: 'o-inventato' }, AMM_RETI)).stato).toBe(400);
    expect((await chiama(a, 'POST', '/clienti/c-reti1/contatti', { email: 'nuovo.ref@example.org' }, AMM_RETI)).stato).toBe(400); // il nome serve
    await a.close();
  });

  it('modifica: solo i campi cambiati, ruolo da menu o svuotato; referente di un altro cliente, cliente fuori ambito o già archiviato = 404', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await chiama(a, 'PATCH', '/contatti/ref-luca', { nome: 'Luca Referente', email: 'luca@referente.example', telefono: '3331234567', ruolo: 'o-titolare' }, ASS_RETI);
    expect(r.corpo.modificati.sort()).toEqual(['ruolo', 'telefono']);
    expect(finto.campiImpostati.map((c) => [c.taskId, c.campoId, c.valore]).sort()).toEqual([['ref-luca', 'f-ruolo', 'o-titolare'], ['ref-luca', 'f-tel', '+393331234567']]);
    expect((await chiama(a, 'PATCH', '/contatti/ref-luca', { ruolo: '' }, ASS_RETI)).corpo.modificati).toEqual(['ruolo']);
    expect(finto.campiImpostati.at(-1)).toEqual({ taskId: 'ref-luca', campoId: 'f-ruolo', valore: null });
    const inesistente = await chiama(a, 'PATCH', '/contatti/non-esiste', { telefono: '3331234567' }, ASS_RETI);
    for (const [id, h] of [['ref-vis', ASS_RETI], ['ref-luca', ASS_HEY], ['c-reti1', OWNER]] as [string, Record<string, string>][]) {
      const x = await chiama(a, 'PATCH', `/contatti/${id}`, { telefono: '3331234567' }, h);
      expect([id, x.stato, x.testo]).toEqual([id, 404, inesistente.testo]);
    }
    expect((await chiama(a, 'PATCH', '/contatti/ref-luca', { telefono: 'abc' }, ASS_RETI)).stato).toBe(400);
    expect((await chiama(a, 'PATCH', '/contatti/ref-luca', { ruolo: 'o-inventato' }, ASS_RETI)).stato).toBe(400);
    expect((await chiama(a, 'PATCH', '/contatti/ref-luca', { cellulare: '1' }, ASS_RETI)).stato).toBe(400);
    finto.archiviate.add('ref-luca');
    expect((await chiama(a, 'PATCH', '/contatti/ref-luca', { telefono: '3331234568' }, ASS_RETI)).stato).toBe(404);
    await a.close();
  });

  it('archiviazione: la task si archivia (mai cancellata) e sparisce dalla scheda; l\'audit lo registra; fuori ambito 404', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    expect((await chiama(a, 'GET', '/clienti/c-reti1/scheda')).corpo.referenti.map((x: { id: string }) => x.id)).toEqual(['ref-luca']);
    expect((await chiama(a, 'DELETE', '/contatti/ref-luca', undefined, ASS_HEY)).stato).toBe(404);
    expect(finto.archiviate.size).toBe(0);
    const r = await chiama(a, 'DELETE', '/contatti/ref-luca', undefined, ASS_RETI);
    expect(r).toMatchObject({ stato: 200, corpo: { archiviato: true } });
    expect([...finto.archiviate]).toEqual(['ref-luca']);
    expect(finto.crm.get('lista-clienti')!.some((x) => x.id === 'ref-luca')).toBe(true); // la task esiste ancora: archiviata, non cancellata
    expect((await chiama(a, 'GET', '/clienti/c-reti1/scheda')).corpo.referenti).toEqual([]);
    expect(await audit()).toMatchObject([{ chi: 'ass-reti', azione: 'contatto.archiviato', oggetto: 'ref-luca', business: RETI, dettagli: { cliente: 'c-reti1' } }]);
    expect((await chiama(a, 'DELETE', '/contatti/ref-luca', undefined, ASS_RETI)).stato).toBe(404); // già archiviato
    await a.close();
  });
});

describe('menu dei moduli', () => {
  it('le voci sono quelle lette da ClickUp, limitate alle attività di chi chiede; i campi scrivibili escludono il cellulare e i progetti', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const owner = await chiama(a, 'GET', '/clienti-menu');
    expect(owner.corpo.business).toEqual([{ id: HEY, nome: 'heyciar' }, { id: RETI, nome: 'reti' }, { id: VISUAL, nome: 'visual' }]);
    expect(owner.corpo.ruolo).toEqual([{ id: 'o-titolare', nome: 'titolare' }, { id: 'o-tecnico', nome: 'tecnico' }]);
    expect(owner.corpo.campi).toEqual(['business', 'azienda', 'partita_iva', 'codice_fiscale', 'email', 'telefono', 'indirizzo', 'pec', 'sdi', 'note', 'ruolo']);
    expect((await chiama(a, 'GET', '/clienti-menu', undefined, AMM_RETI)).corpo.business).toEqual([{ id: RETI, nome: 'reti' }]);
    expect((await chiama(a, 'GET', '/clienti-menu', undefined, ASS_RETI)).stato).toBe(200);
    expect((await chiama(a, 'GET', '/clienti-menu', undefined, {})).stato).toBe(401);
    await a.close();
  });
});

describe('registro operazioni e privacy', () => {
  it('se il registro non si scrive (es. migrazione 006 assente) la modifica resta e l\'errore va nel log senza dati personali', async () => {
    const finto = scenario().finto;
    const righe: string[] = [];
    const { portale } = creaStratoPortale(finto, cfgTest({ ...ENV_DASH }).clickup!.cache);
    const cfg = cfgTest({ ...ENV_DASH });
    const log = { warn: (o: object) => void righe.push(JSON.stringify(o)), error: (o: object) => void righe.push(JSON.stringify(o)) };
    const senzaAudit = { query: (sql: string, p?: unknown[]) => (/audit_log/.test(sql) ? Promise.reject(Object.assign(new Error('relation "audit_log" does not exist (Via Nuova 5)'), { code: '42P01' })) : pool.query(sql, p as never)) } as never;
    const ambito = creaAmbitoClienti({ pool: senzaAudit, portale, cfg, log });
    const s = creaClientiScrittura({ pool: senzaAudit, portale, cfg, ambito, log });
    const r = await s.modificaCliente({ business: null, soldi: true }, { sub: 'owner', ruoli: 'owner' }, 'c-reti1', { indirizzo: 'Via Nuova 5' });
    expect(r.modificati).toEqual(['indirizzo']);
    expect(finto.campiImpostati).toHaveLength(1);
    const testo = righe.join('');
    expect(testo).toContain('crm_audit_non_scritto');
    expect(testo).toContain('42P01');
    for (const v of ['Via Nuova 5', 'Rossi']) expect(testo).not.toContain(v);
  });

  it('dopo creazioni, modifiche, referenti, errori e rifiuti: nessuna tabella contiene i dati inseriti (solo i nomi dei campi nel registro) e i log non li riportano', async () => {
    const { righe, logger } = logCatturato();
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto, logger });
    const c = await chiama(a, 'POST', '/clienti', nuovoCliente({ partita_iva: PIVA_3, email: 'nuovo@cliente.example', telefono: '333 1234567', indirizzo: 'Via Nuova 5', pec: 'pec.nuova@example.org', codice_fiscale: 'RSSMRA80A01H501U' }));
    await chiama(a, 'POST', '/clienti', nuovoCliente({ email: 'nuovo@cliente.example' })); // doppione
    await chiama(a, 'POST', '/clienti', nuovoCliente({ partita_iva: pivaSbagliata, email: 'nuovo@cliente.example' })); // non valida
    await chiama(a, 'PATCH', `/clienti/${c.corpo.clickup_task_id}`, { indirizzo: 'Via Nuova 5', note: 'Chiamare il lunedì' });
    await chiama(a, 'POST', '/clienti/c-reti1/contatti', { nome: 'Referente Nuovo', email: 'nuovo.ref@example.org', telefono: '333 1234567' }, AMM_RETI);
    await chiama(a, 'PATCH', '/clienti/c-vis1', { indirizzo: 'Via Nuova 5' }, AMM_RETI); // fuori ambito
    finto.faiFallire = () => new ErroreClickUp(400, 'valore nuovo@cliente.example rifiutato');
    await chiama(a, 'PATCH', '/clienti/c-reti1', { indirizzo: 'Via Nuova 5' });
    finto.faiFallire = undefined;
    finto.giu = true;
    await chiama(a, 'POST', '/clienti', nuovoCliente({ nome: 'Nuovo Cliente Srl', email: 'altra@cliente.example' }));
    finto.giu = false;
    await a.close();

    const tabelle = (await admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)).rows as { table_name: string }[];
    expect(tabelle.length).toBeGreaterThan(5);
    for (const { table_name } of tabelle) {
      for (const v of [...DATI_SENSIBILI, 'Via Nuova', 'Nuovo Cliente', 'cliente.example', 'ref.example']) {
        const r = await admin.query(`SELECT count(*)::int AS n FROM "${table_name}" t WHERE t::text ILIKE $1`, [`%${v}%`]);
        expect(r.rows[0].n, `${table_name} contiene "${v}"`).toBe(0);
      }
    }
    const log = righe.join('');
    expect(log.length).toBeGreaterThan(0);
    for (const v of [...DATI_SENSIBILI, 'Via Nuova', 'Nuovo Cliente', 'cliente.example']) expect(contieneDato(log, v), `il log contiene "${v}"`).toBe(false);
    // Il registro ha solo nomi di campi, id, ruolo e sub: nessun nome, email o valore.
    const registro = JSON.stringify(await audit());
    for (const v of ['example.org', 'Rossi', 'Nuovo', '+39']) expect(registro).not.toContain(v);
  });

  it('il modulo di scrittura non usa file system, rete o processi e non ha SQL di scrittura sui dati del cliente', () => {
    for (const f of ['../src/clienti-scrittura.ts', '../src/clienti-validazione.ts', '../src/clienti-ambito.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/from 'node:(fs|child_process|net|http|https|dgram|tls)|require\(|console\.|fetch\(/);
      expect(src, f).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b\s/);
    }
  });

  it('le rotte a token (/v1) non scrivono clienti: n8n non tratta dati dei clienti', async () => {
    const { finto } = scenario();
    const { app: a } = await app({ clickup: finto });
    const r = await a.inject({ method: 'POST', url: '/v1/clienti', headers: { authorization: 'Bearer x', 'content-type': 'application/json' }, payload: nuovoCliente() });
    expect([404, 401, 403, 501]).toContain(r.statusCode);
    expect(create(finto)).toHaveLength(0);
    await a.close();
  });
});

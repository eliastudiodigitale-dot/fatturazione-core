// SIMULAZIONE dei tempi di anteprima e Approva (fuori dalla suite): client ClickUp vero col suo limitatore, ClickUp finto via fetch con latenze
// ipotizzate, Postgres di prova, Gotenberg e Brevo finti. Non sono misure della produzione.
//   npx vitest run -c scripts/test/tempi.config.ts
import { afterAll, it } from 'vitest';
import { creaClickUp } from '../../src/clickup.js';
import { firma } from '../../src/dashboard-auth.js';
import { creaClienteEmailFinto } from '../../src/email-brevo.js';
import { admin, cfgConListe, costruisci, poolApp, svuota } from '../../tests/helpers.js';

const LATENZA = { task: 500, elenco: 2000, lettura: 500, scrittura: 600, gotenberg: 2000, brevo: 1000 };
/** Attesa prima dello scenario: il secchiello si riempie (il pod gira da un po'). */
const RIPOSO_MS = 31_000;
const dormi = (ms: number) => new Promise((r) => setTimeout(r, ms));

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});

const VISUAL = '90158195857';
const LISTA = '901517931489';
const DOC = 'lista-doc';
const CLIENTI = 'lista-clienti';
const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);

type Campo = { id: string; name: string; type: string; type_config?: { options: { id: string; name: string }[] } };
const c = (id: string, name: string, type: string, options: string[] = []): Campo => ({ id, name, type, ...(options.length ? { type_config: { options: options.map((o) => ({ id: `o-${o}`, name: o })) } } : {}) });
const BIZ = ['visual', 'reti', 'heyciar'];
const CAMPI: Record<string, Campo[]> = {
  [LISTA]: [c('f-pub', 'pubTrackId', 'short_text'), c('f-pf', 'proforma', 'checkbox'), c('f-pfc', 'pf-creata', 'checkbox'), c('f-cli', 'cliente', 'tasks'), c('f-firm', 'Firmato per', 'currency'), c('f-sc', 'Sconto appl.', 'currency'), c('f-ex', 'Extra', 'currency'), c('f-sp', 'spese', 'currency'), c('f-biz', 'Business', 'drop_down', BIZ), c('f-vpf', 'valorepf', 'formula'), c('f-prev', 'Preventivo', 'currency'), c('f-rel', 'rel-ft-pf', 'tasks')],
  [CLIENTI]: [c('c-az', 'Azienda', 'short_text'), c('cc-piva', 'P.iva', 'short_text'), c('cc-cf', 'C.F.', 'short_text'), c('c-ind', 'Indirizzo', 'short_text'), c('c-sdi', 'sdi', 'short_text'), c('c-pec', 'pec', 'short_text'), c('cc-tel', 'telefono', 'phone'), c('cc-email', 'email lavoro', 'email'), c('cc-business', 'Business', 'drop_down', BIZ)],
  [DOC]: ['campo-chiave', 'campo-anno', 'campo-nr-f', 'campo-nr-p', 'campo-flag-f', 'campo-flag-p', 'campo-tot-f', 'campo-tot-p', 'campo-data', 'campo-email', 'campo-ragione', 'campo-pagata', 'campo-incasso']
    .map((id) => c(id, id, 'short_text'))
    .concat([c('campo-business', 'Business', 'drop_down', BIZ), c('d-prog', 'progetto-rif', 'tasks'), c('d-cli', 'cliente-rif', 'tasks'), c('d-pub', 'pubtrackid-rif', 'short_text')]),
};

interface Task {
  id: string;
  lista: string;
  nome: string;
  parent: string | null;
  stato: { status: string; type: string };
  campi: Record<string, unknown>;
}
const tasks = new Map<string, Task>();
const metti = (id: string, lista: string, nome: string, campi: Record<string, unknown>, parent: string | null = null, status = 'to do') =>
  tasks.set(id, { id, lista, nome, parent, campi, stato: { status, type: status === 'done' ? 'done' : 'open' } });

const grezza = (t: Task) => ({
  id: t.id,
  name: t.nome,
  parent: t.parent,
  list: { id: t.lista },
  status: t.stato,
  date_created: '1767000000000',
  date_updated: '1767000000000',
  markdown_description: '',
  custom_fields: (CAMPI[t.lista] ?? []).map((f) => ({ ...f, value: t.campi[f.id] })),
});

let principali = 0;
let diSfondo = 0;
let nuove = 0;
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
const fetchFinto = (async (indirizzo: string, init: { method?: string; body?: string }) => {
  const u = new URL(indirizzo);
  const percorso = u.pathname.replace('/api/v2', '');
  const metodo = init.method ?? 'GET';
  const corpo = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
  if (percorso.includes('/list/sfondo/')) {
    diSfondo++;
    await dormi(LATENZA.elenco);
    return json({ tasks: [], last_page: true });
  }
  principali++;
  const p = percorso.split('/').slice(1);
  if (metodo === 'GET') {
    if (p[0] === 'list' && p[2] === 'task') {
      await dormi(LATENZA.elenco);
      const soloPadri = u.searchParams.get('subtasks') === 'false';
      const stati = u.searchParams.getAll('statuses[]');
      return json({ tasks: [...tasks.values()].filter((t) => t.lista === p[1] && (!soloPadri || !t.parent) && (!stati.length || stati.includes(t.stato.status))).map(grezza), last_page: true });
    }
    if (p[0] === 'task') {
      await dormi(LATENZA.task);
      const t = tasks.get(p[1]!)!;
      return json({ ...grezza(t), subtasks: [...tasks.values()].filter((x) => x.parent === t.id).map(grezza) });
    }
    await dormi(LATENZA.lettura);
    if (p[0] === 'list' && p[2] === 'field') return json({ fields: CAMPI[p[1]!] ?? [] });
    if (p[0] === 'list') return json({ statuses: [{ status: 'to do', type: 'open', orderindex: 0 }, { status: 'pf inviata', type: 'custom', orderindex: 1 }, { status: 'done', type: 'done', orderindex: 2 }] });
    if (p[0] === 'space') return json({ name: 'visual' });
    return json({ teams: [{ id: 'w1' }], tasks: [] });
  }
  await dormi(LATENZA.scrittura);
  if (metodo === 'POST' && p[0] === 'list') {
    const id = `doc${++nuove}`;
    const campi = corpo.custom_fields as { id: string; value: unknown }[];
    metti(id, p[1]!, String(corpo.name), Object.fromEntries(campi.map((f) => [f.id, typeof f.value === 'object' && f.value && 'add' in f.value ? (f.value as { add: string[] }).add.map((x) => ({ id: x })) : f.value])), null, String(corpo.status ?? 'to do'));
    return json(grezza(tasks.get(id)!));
  }
  if (p[0] === 'task' && p[2] === 'field') tasks.get(p[1]!)!.campi[p[3]!] = corpo.value;
  return json({});
}) as unknown as typeof fetch;

it('simulazione: apertura pagina, anteprima, anteprima da Approva, Approva con email', { timeout: 600_000 }, async () => {
  await svuota();
  const studio = { ragione_sociale: 'Studio Prova', partita_iva: '12345678903', codice_fiscale: 'RSSMRA80A01H501U', indirizzo: 'Via Studio 1', citta: 'Roma', telefono: '+39 06 0000', email: 'info@studio.example', pec: 'p@pec.example', iban: 'IT60X0542811101000000123456', testo_fiscale: 'Testo.' };
  await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.dati', $1::jsonb)`, [JSON.stringify(studio)]);
  const rel = (id: string) => [{ id, name: 'Cliente finto' }];
  metti('p1', LISTA, 'Progetto finto', { 'f-pf': true, 'f-pub': 'a', 'f-firm': '1000', 'f-vpf': '1000', 'f-cli': rel('cli') });
  // Come il progetto misurato in produzione: 18 sottotask; in più due di 3° livello. La GET di una task dà solo i figli diretti.
  for (let i = 1; i <= 18; i++) metti(`s${i}`, LISTA, `Fase ${i}`, { 'f-firm': '100' }, 'p1', 'done');
  for (let i = 1; i <= 2; i++) metti(`n${i}`, LISTA, `Dettaglio ${i}`, { 'f-firm': '10' }, 's1', 'done');
  metti('cli', CLIENTI, 'Cliente finto', { 'c-az': 'Cliente finto Srl', 'cc-piva': '09876543217', 'c-ind': 'Via 1', 'cc-email': 'c@example.org' });

  const cfg = cfgConListe(
    {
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
      EMAIL_MITTENTE: 'fatture@studio.example',
    },
    [{ attivita: VISUAL, lista: LISTA }],
  );
  // Stessa configurazione di produzione: 90 al minuto, raffica predefinita del codice (nessun `raffica` passato).
  const api = creaClickUp({ token: 't', apiUrl: 'https://cu.test/api/v2', rpm: 90, campi: cfg.clickup!.campi, fetchFn: fetchFinto });
  const gotenberg = (async (url: string) => {
    if (url.endsWith('/health')) return Response.json({ details: { chromium: { status: 'up' } } });
    await dormi(LATENZA.gotenberg);
    return new Response(Buffer.from('%PDF-1.4'), { status: 200 });
  }) as unknown as typeof fetch;
  const finta = creaClienteEmailFinto();
  const email = { ...finta, inviaEmail: async (m: Parameters<typeof finta.inviaEmail>[0]) => (await dormi(LATENZA.brevo), finta.inviaEmail(m)) };
  const { app } = await costruisci({ pool, cfg, clickup: api, dashboard: { gotenbergFetch: gotenberg, email } });

  // Lavori di sfondo (scanner e allineamento): una lettura di elenco ogni 5 secondi, 12 al minuto.
  let n = 0;
  const sfondo = () => void api.elencaTaskCrm('sfondo', { archiviate: false }).catch(() => undefined);
  await dormi(RIPOSO_MS);
  sfondo();
  sfondo();
  const giro = setInterval(() => (n++, sfondo()), 5000);

  const adesso = Math.floor(Date.now() / 1000);
  const headers = { cookie: `__Host-dash_sess=${firma({ sub: 'owner', nome: 'o', email: 'o@example.org', ruoli: ['owner'], business: null, exp: adesso + 3600, auth_time: adesso }, SEGRETO)}`, 'x-richiesta': 'portale', origin: URL_BASE };
  const righe: string[] = [];
  const misura = async (nome: string, f: () => Promise<{ statusCode: number; body: string }>) => {
    const t0 = Date.now();
    const q0 = principali;
    const r = await f();
    if (r.statusCode !== 200) throw new Error(`${nome}: ${r.statusCode} ${r.body.slice(0, 200)}`);
    righe.push(`${nome}: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${principali - q0} richieste ClickUp`);
  };
  const get = (url: string) => app.inject({ method: 'GET', url: `/dashboard/api/proforme${url}`, headers });

  await misura('apertura pagina (tre chiamate in fila)', async () => {
    await get('/da-approvare?fresco=1');
    await get('/bozze');
    return get('/email-da-riprovare');
  });
  await misura('anteprima subito dopo', () => get('/p1/anteprima'));
  await dormi(5000);
  await misura('anteprima riaperta da Approva', () => get('/p1/anteprima'));
  await dormi(5000);
  await misura('Approva con email', () => app.inject({ method: 'POST', url: '/dashboard/api/proforme/p1/approva', headers, payload: { note: 'ciao' } }));
  clearInterval(giro);
  process.stdout.write(['', 'SIMULAZIONE (latenze ipotizzate)', ...righe, `richieste di sfondo nello stesso tempo: ${diSfondo}`, ''].join('\n'));
  await app.close();
});

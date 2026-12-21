// P5 (#149, #68, #125, #133): la lista dei progetti di ogni attività si sceglie in Impostazioni > Proforme e sta nel DB (impostazioni). Modulo, composizione all'avvio,
// avviso sulla vecchia PROFORME_LISTE e API del portale (solo owner, CSRF, OTP, 400/404/409, riavvio). Postgres reale (Docker di prova). Tutti i dati sono FINTI.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErroreClickUp } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import {
  ErroreProformeListe, chiaveLista, componiListe, controllaLista, leggiScelte, leggiVecchiaVariabile, listaDaValore, salvaScelte, vecchieVoci,
} from '../src/proforme-liste.js';
import { caricaConfigAttiva } from '../src/variabili-attive.js';
import { ENV_TEST } from './setup/env.js';
import { ClickUpFinto, admin, cfgConListe, costruisci, logCatturato, notificheFinte, poolApp, svuota } from './helpers.js';
import type { CampoLista } from '../src/clickup.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const RETI = '901510121735';
const VISUAL = '90158195857';
const HEYCIAR = '1201170000006998';
const LISTA_V = '901517931489';
const LISTA_R = '901517931111';
const ATTORE = { chi: 'sub-owner-1', ruolo: 'owner', rete: '203.0.113.5' };

const righeScelte = async () => (await admin.query(`SELECT chiave, valore FROM impostazioni WHERE chiave LIKE 'proforme.lista:%' ORDER BY chiave`)).rows as { chiave: string; valore: unknown }[];
const auditListe = async () => (await admin.query(`SELECT chi, azione, oggetto, dettagli FROM audit_log WHERE azione = 'proforme.lista_impostata' ORDER BY id`)).rows as { chi: string; azione: string; oggetto: string; dettagli: Record<string, unknown> }[];

describe('modulo: valori, composizione e salvataggio', () => {
  it('forma del valore: {lista: id} o {lista: null}; il resto non è valido', () => {
    expect(listaDaValore({ lista: LISTA_V })).toBe(LISTA_V);
    expect(listaDaValore({ lista: null })).toBeNull();
    for (const v of [null, 'x', [], {}, { lista: '' }, { lista: 5 }, { lista: 'a b' }, { lista: 'x'.repeat(65) }]) expect(listaDaValore(v), JSON.stringify(v)).toBeUndefined();
  });

  it('senza scelte nessuna lista; dopo il salvataggio le liste sono quelle delle attività attive; «nessuna» non compone nulla', async () => {
    expect((await componiListe(pool)).liste).toEqual([]);
    const r = await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }, { attivita: HEYCIAR, lista: null }, { attivita: RETI, lista: LISTA_R }], ATTORE);
    expect(r.cambiate.sort()).toEqual([HEYCIAR, RETI, VISUAL].sort());
    const c = await componiListe(pool);
    expect(c.liste).toEqual([{ attivita: RETI, lista: LISTA_R }, { attivita: VISUAL, lista: LISTA_V }]);
    expect(c.scelte).toBe(3);
    expect(await righeScelte()).toEqual([
      { chiave: chiaveLista(HEYCIAR), valore: { lista: null } },
      { chiave: chiaveLista(RETI), valore: { lista: LISTA_R } },
      { chiave: chiaveLista(VISUAL), valore: { lista: LISTA_V } },
    ]);
  });

  it('una scelta uguale a quella salvata non si riscrive e non si registra; il cambio sì', async () => {
    await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }], ATTORE);
    expect((await auditListe()).length).toBe(1);
    expect((await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }], ATTORE)).cambiate).toEqual([]);
    expect((await auditListe()).length).toBe(1);
    expect((await salvaScelte(pool, [{ attivita: VISUAL, lista: null }], ATTORE)).cambiate).toEqual([VISUAL]);
    const a = await auditListe();
    expect(a.length).toBe(2);
    expect(a[1]).toMatchObject({ chi: 'sub-owner-1', oggetto: chiaveLista(VISUAL), dettagli: { attivita: VISUAL, lista: null, prima: LISTA_V } });
    expect((await componiListe(pool)).liste).toEqual([]);
  });

  it('registro: solo id (attività, lista, lista precedente), mai altro', async () => {
    await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }], ATTORE);
    const a = (await auditListe())[0]!;
    expect(Object.keys(a.dettagli).sort()).toEqual(['attivita', 'lista', 'prima']);
    expect(a.dettagli.prima).toBe('assente');
  });

  it('validazioni: lista non valida, attività ripetuta o non valida, nessuna modifica: 400 senza valori nel messaggio', async () => {
    const prova = async (m: { attivita: string; lista: string | null }[]) => {
      try {
        await salvaScelte(pool, m, ATTORE);
        return undefined;
      } catch (e) {
        expect(e).toBeInstanceOf(ErroreProformeListe);
        return e as ErroreProformeListe;
      }
    };
    for (const m of [[], [{ attivita: VISUAL, lista: 'a b' }], [{ attivita: VISUAL, lista: 'x'.repeat(65) }], [{ attivita: VISUAL, lista: LISTA_V }, { attivita: VISUAL, lista: null }], [{ attivita: 'MAIUSC', lista: null }]]) {
      const e = await prova(m);
      expect(e?.codice, JSON.stringify(m)).toBe(400);
      expect(e!.message).not.toContain(LISTA_V);
    }
    expect(await righeScelte()).toEqual([]);
  });

  it('attività inesistente o archiviata: 404 e nessuna scelta salvata (tutto o niente)', async () => {
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = $1`, [HEYCIAR]);
    for (const att of ['999999999', HEYCIAR]) {
      await expect(salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }, { attivita: att, lista: LISTA_R }], ATTORE)).rejects.toMatchObject({ codice: 404 });
    }
    expect(await righeScelte()).toEqual([]);
    expect(await auditListe()).toEqual([]);
  });

  it('la stessa lista a due attività: 409, anche rispetto a una scelta già salvata', async () => {
    await expect(salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }, { attivita: RETI, lista: LISTA_V }], ATTORE)).rejects.toMatchObject({ codice: 409 });
    expect(await righeScelte()).toEqual([]);
    await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }], ATTORE);
    await expect(salvaScelte(pool, [{ attivita: RETI, lista: LISTA_V }], ATTORE)).rejects.toMatchObject({ codice: 409 });
    expect((await componiListe(pool)).liste).toEqual([{ attivita: VISUAL, lista: LISTA_V }]);
  });

  it('un’attività archiviata dopo la scelta non legge più la sua lista; le righe non valide si ignorano e si contano', async () => {
    await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }, { attivita: RETI, lista: LISTA_R }], ATTORE);
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = $1`, [RETI]);
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, '{"lista": 12}'::jsonb, 'u:x')`, [chiaveLista(HEYCIAR)]);
    const c = await componiListe(pool);
    expect(c.liste).toEqual([{ attivita: VISUAL, lista: LISTA_V }]);
    expect(c.ignorate).toEqual([RETI]);
    expect(c.nonValide).toBe(1);
    expect((await leggiScelte(pool)).scelte.map((s) => s.attivita).sort()).toEqual([RETI, VISUAL].sort());
  });

  it('due righe salvate a mano con la stessa lista: la seconda si ignora (mai una lista ambigua)', async () => {
    for (const a of [RETI, VISUAL]) await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, 'u:x')`, [chiaveLista(a), JSON.stringify({ lista: LISTA_V })]);
    const c = await componiListe(pool);
    expect(c.liste).toEqual([{ attivita: RETI, lista: LISTA_V }]);
    expect(c.ignorate).toEqual([VISUAL]);
  });

  it('due salvataggi insieme con la stessa lista: uno solo riesce', async () => {
    const r = await Promise.allSettled([salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }], ATTORE), salvaScelte(pool, [{ attivita: RETI, lista: LISTA_V }], ATTORE)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.filter((x) => x.status === 'rejected')).toHaveLength(1);
    expect((await componiListe(pool)).liste).toHaveLength(1);
  });
});

describe('la vecchia variabile PROFORME_LISTE', () => {
  it('vecchieVoci legge con prudenza: voci valide, mai errori, spazio ripetuto saltato', () => {
    expect(vecchieVoci(`${VISUAL}=${LISTA_V}, ${RETI}=abc`)).toEqual([{ attivita: VISUAL, lista: LISTA_V }, { attivita: RETI, lista: 'abc' }]);
    expect(vecchieVoci(`${VISUAL}=a,${VISUAL}=b,visual=x,${RETI}=`)).toEqual([{ attivita: VISUAL, lista: 'a' }]);
    for (const v of [undefined, null, 5, '', '   ']) expect(vecchieVoci(v)).toEqual([]);
  });

  it('si trova nelle Variabili del portale (prevale) o nell’ambiente; assente = non presente', async () => {
    expect(await leggiVecchiaVariabile(pool, {})).toEqual({ presente: false, voci: [] });
    expect(await leggiVecchiaVariabile(pool, { PROFORME_LISTE: `${VISUAL}=${LISTA_V}` })).toEqual({ presente: true, origine: 'ambiente', voci: [{ attivita: VISUAL, lista: LISTA_V }] });
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('PROFORME_LISTE', $1::jsonb, 'u:x')`, [JSON.stringify(`${RETI}=${LISTA_R}`)]);
    expect(await leggiVecchiaVariabile(pool, { PROFORME_LISTE: `${VISUAL}=${LISTA_V}` })).toEqual({ presente: true, origine: 'portale', voci: [{ attivita: RETI, lista: LISTA_R }] });
  });

  it('il primo salvataggio dalle Impostazioni azzera la riga delle Variabili (resta solo l’eventuale valore dell’ambiente)', async () => {
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('PROFORME_LISTE', $1::jsonb, 'u:x')`, [JSON.stringify(`${VISUAL}=${LISTA_V}`)]);
    await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }], ATTORE);
    expect((await admin.query(`SELECT valore FROM impostazioni WHERE chiave = 'PROFORME_LISTE'`)).rows[0].valore).toBeNull();
    expect((await leggiVecchiaVariabile(pool, {})).presente).toBe(false);
    expect((await admin.query(`SELECT 1 FROM audit_log WHERE azione = 'impostazione.rimossa' AND oggetto = 'PROFORME_LISTE'`)).rowCount).toBe(1);
  });
});

describe('avvio: le liste vengono dal DB, mai dall’ambiente (caricaConfigAttiva)', () => {
  const carica = async (env: Record<string, string | undefined>) => {
    const notif = notificheFinte();
    const voci: { livello: string; o: unknown; m: unknown }[] = [];
    const f = (livello: string) => (o: unknown, m?: unknown) => void voci.push({ livello, o, m });
    const r = await caricaConfigAttiva({ env: { ...ENV_TEST, ...env }, pool, log: { info: f('info'), warn: f('warn'), error: f('error') } as never, creaNotifica: () => notif });
    return { ...r, notif, voci, testo: () => JSON.stringify(voci) };
  };

  it('senza scelte: nessuna lista, nessun avviso', async () => {
    const r = await carica({});
    expect(r.cfg.proforme.liste).toEqual([]);
    expect(r.cfg.proforme.listeSuggerite).toEqual([]);
    expect(r.notif.lista.filter((x) => x.codice === 'proforme_liste_variabile_obsoleta')).toEqual([]);
  });

  it('con le scelte nel DB: le liste dell’attività, anche se l’ambiente ne ha di diverse', async () => {
    await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }], ATTORE);
    const r = await carica({ PROFORME_FLUSSO_ATTIVO: 'true', PROFORME_LISTE: `${RETI}=lista-che-non-conta` });
    expect(r.cfg.proforme.liste).toEqual([{ attivita: VISUAL, lista: LISTA_V }]);
    expect(r.cfg.proforme.attivo).toBe(true);
  });

  it('PROFORME_LISTE nell’ambiente: ignorata con un avviso (log e centro avvisi); le sue voci diventano un suggerimento, mai una lista', async () => {
    const r = await carica({ PROFORME_LISTE: `${VISUAL}=${LISTA_V}` });
    expect(r.cfg.proforme.liste).toEqual([]);
    expect(r.cfg.proforme.listeSuggerite).toEqual([{ attivita: VISUAL, lista: LISTA_V }]);
    const a = r.notif.lista.filter((x) => x.codice === 'proforme_liste_variabile_obsoleta');
    expect(a).toHaveLength(1);
    expect(JSON.stringify(a[0]!.dettagli)).not.toContain(LISTA_V);
    expect(r.voci.some((v) => v.livello === 'warn' && (v.o as { evento?: string }).evento === 'proforme_liste_obsoleta')).toBe(true);
    expect(r.testo()).not.toContain(LISTA_V);
  });

  it('PROFORME_LISTE nelle Variabili del portale: stesso avviso e stesso suggerimento; con scelte già salvate nessun suggerimento', async () => {
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('PROFORME_LISTE', $1::jsonb, 'u:x')`, [JSON.stringify(`${VISUAL}=${LISTA_V}`)]);
    const r = await carica({});
    expect(r.cfg.proforme.liste).toEqual([]);
    expect(r.cfg.proforme.listeSuggerite).toEqual([{ attivita: VISUAL, lista: LISTA_V }]);
    expect(r.notif.lista.filter((x) => x.codice === 'proforme_liste_variabile_obsoleta')).toHaveLength(1);
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, '{"lista": null}'::jsonb, 'u:x')`, [chiaveLista(HEYCIAR)]);
    const r2 = await carica({ PROFORME_LISTE: `${VISUAL}=${LISTA_V}` });
    expect(r2.cfg.proforme.listeSuggerite).toEqual([]);
    expect(r2.cfg.proforme.liste).toEqual([]);
  });

  it('un valore non valido nella variabile obsoleta non ferma l’avvio (prima era un errore)', async () => {
    const r = await carica({ PROFORME_LISTE: 'valore non valido' });
    expect(r.cfg.proforme.liste).toEqual([]);
    expect(r.cfg.proforme.listeSuggerite).toEqual([]);
    expect(r.notif.lista.some((x) => x.codice === 'proforme_liste_variabile_obsoleta')).toBe(true);
  });
});

// ---------------------------------------------------------------- esito dei campi
const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
const CAMPI = (): CampoLista[] => [
  campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
  campo('f-firm', 'Firmato per', 'currency'), campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
];

describe('esito dei campi di una lista scelta', () => {
  it('lista con i campi attesi e il Business: ok; senza il campo Business o la voce: lo dice', async () => {
    const f = new ClickUpFinto();
    f.campiPerLista.set(LISTA_V, CAMPI());
    expect(await controllaLista(f, VISUAL, LISTA_V)).toMatchObject({ stato: 'ok', business: 'ok', campi_mancanti: [] });
    f.campiPerLista.set(LISTA_R, CAMPI().filter((c) => c.id !== 'f-biz'));
    expect((await controllaLista(f, VISUAL, LISTA_R)).business).toBe('campo_mancante');
    f.campiPerLista.set('altra', CAMPI().map((c) => (c.id === 'f-biz' ? campo('f-biz', 'Business', 'drop_down', ['reti']) : c)));
    expect((await controllaLista(f, VISUAL, 'altra')).business).toBe('voce_mancante');
  });

  it('campi mancanti, ambigui o di tipo inatteso: campi_non_affidabili con i nomi come li vede Elia', async () => {
    const f = new ClickUpFinto();
    f.campiPerLista.set(LISTA_V, CAMPI().filter((c) => c.id !== 'f-cli' && c.id !== 'f-firm'));
    expect(await controllaLista(f, VISUAL, LISTA_V)).toMatchObject({ stato: 'campi_non_affidabili', campi_mancanti: ['cliente', 'Firmato per'] });
    f.campiPerLista.set(LISTA_R, [...CAMPI(), campo('f-cli2', 'cliente', 'tasks')]);
    expect(await controllaLista(f, VISUAL, LISTA_R)).toMatchObject({ stato: 'campi_non_affidabili', campi_ambigui: ['cliente'] });
    f.campiPerLista.set('tipo', CAMPI().map((c) => (c.id === 'f-pf' ? campo('f-pf', 'proforma', 'short_text') : c)));
    expect(await controllaLista(f, VISUAL, 'tipo')).toMatchObject({ stato: 'campi_non_affidabili', campi_incerti: ['proforma'] });
  });

  it('un rifiuto 4xx di ClickUp è un esito; un guasto risale', async () => {
    const f = new ClickUpFinto();
    f.campiRifiutati.add('sbagliata');
    expect(await controllaLista(f, VISUAL, 'sbagliata')).toMatchObject({ stato: 'rifiutata', status: 404 });
    f.giu = true;
    await expect(controllaLista(f, VISUAL, LISTA_V)).rejects.toBeInstanceOf(ErroreClickUp);
  });
});

// ---------------------------------------------------------------- API
const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
};
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], accesso = 30) => {
  const adesso = Math.floor(Date.now() / 1000);
  return { cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Elia Prova', email: 'elia@example.org', ruoli, business: ruoli.includes('owner') ? null : [VISUAL], exp: adesso + 3600, auth_time: adesso - accesso }, SEGRETO)}` };
};
const OWNER = { ...cookie(['owner']), 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/impostazioni/proforme';

function finto() {
  const f = new ClickUpFinto();
  f.listePerSpazio.set(VISUAL, [
    { id: LISTA_V, nome: '3d e Rendering', cartella: 'Progetti' },
    { id: '901517939999', nome: 'Archivio', cartella: null },
  ]);
  f.campiPerLista.set(LISTA_V, CAMPI());
  return f;
}
async function portale(o: { clickup?: ClickUpFinto; liste?: { attivita: string; lista: string }[]; suggerite?: { attivita: string; lista: string }[]; riavvio?: boolean; logger?: unknown } = {}) {
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  const richiedi = vi.fn(async (_chiave: string) => undefined);
  const riavvio = { richiedi, stato: () => ({ avvio_id: 'p1', avviato_il: '2026-12-19T08:00:00.000Z', riavvio_in_attesa: false }) };
  const cfg = cfgConListe(ENV, o.liste ?? []);
  cfg.proforme.listeSuggerite = o.suggerite ?? [];
  const r = await costruisci({ pool, cfg, clickup: o.clickup, logger: o.logger, variabili: o.riavvio === false ? undefined : { riavvio } });
  return { ...r, richiedi };
}

describe('API: permessi, CSRF e OTP', () => {
  it('senza sessione 401; amministrazione e assistenza 403 su tutte le rotte; owner 200 con no-store', async () => {
    const { app } = await portale({ clickup: finto() });
    const s = { 'x-richiesta': 'portale', origin: URL_BASE };
    const corpo = { liste: [{ attivita: VISUAL, lista: LISTA_V }] };
    expect((await app.inject({ method: 'GET', url: P })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: P, headers: s, payload: corpo })).statusCode).toBe(401);
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      const h = { ...cookie([ruolo]), ...s };
      for (const [m, u] of [['GET', P], ['GET', `${P}/liste?spazio=${VISUAL}`], ['GET', `${P}/controllo?spazio=${VISUAL}&lista=${LISTA_V}`]] as const) expect((await app.inject({ method: m, url: u, headers: h })).statusCode, u).toBe(403);
      expect((await app.inject({ method: 'PUT', url: P, headers: h, payload: corpo })).statusCode).toBe(403);
    }
    const r = await app.inject({ method: 'GET', url: P, headers: OWNER });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(await righeScelte()).toEqual([]);
  });

  it('la scrittura senza protezione CSRF è rifiutata', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: P, headers: cookie(['owner']), payload: { liste: [{ attivita: VISUAL, lista: LISTA_V }] } });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(r.statusCode).not.toBe(200);
    expect(await righeScelte()).toEqual([]);
  });

  it('OTP non recente: 401 otp_richiesto, nessuna scrittura e nessun riavvio; la validazione viene prima (400 senza rifare il login)', async () => {
    const { app, richiedi } = await portale();
    const vecchio = { ...cookie(['owner'], 3600), 'x-richiesta': 'portale', origin: URL_BASE };
    const r = await app.inject({ method: 'PUT', url: P, headers: vecchio, payload: { liste: [{ attivita: VISUAL, lista: LISTA_V }] } });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ rifai_login: true, otp_richiesto: true, codice: 'otp_richiesto' });
    expect((await app.inject({ method: 'PUT', url: P, headers: vecchio, payload: { liste: [{ attivita: VISUAL, lista: 'non valida!' }] } })).statusCode).toBe(400);
    expect(await righeScelte()).toEqual([]);
    expect(richiedi).not.toHaveBeenCalled();
    const recente = { ...cookie(['owner'], 240), 'x-richiesta': 'portale', origin: URL_BASE };
    expect((await app.inject({ method: 'PUT', url: P, headers: recente, payload: { liste: [{ attivita: VISUAL, lista: LISTA_V }] } })).statusCode).toBe(200);
  });
});

describe('API: stato, liste dello spazio ed esito dei campi', () => {
  it('stato: le attività attive con la scelta salvata, quella in uso e il suggerimento (solo se non salvata); archiviate escluse', async () => {
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = $1`, ['900000000001']);
    await salvaScelte(pool, [{ attivita: VISUAL, lista: LISTA_V }, { attivita: HEYCIAR, lista: null }], ATTORE);
    const { app } = await portale({ clickup: finto(), liste: [{ attivita: VISUAL, lista: LISTA_R }], suggerite: [{ attivita: VISUAL, lista: 'sug1' }, { attivita: RETI, lista: 'sug2' }] });
    const j = (await app.inject({ method: 'GET', url: P, headers: OWNER })).json();
    expect(j).toMatchObject({ clickup: true, flusso_attivo: false, riavvio_automatico: true, scelte_non_valide: 0 });
    const per = (id: string) => j.attivita.find((a: { id: string }) => a.id === id);
    expect(j.attivita.map((a: { id: string }) => a.id)).not.toContain('900000000001');
    expect(per(VISUAL)).toMatchObject({ lista: LISTA_V, salvata: true, in_uso: LISTA_R, suggerita: null });
    expect(per(HEYCIAR)).toMatchObject({ lista: null, salvata: true, in_uso: null });
    expect(per(RETI)).toMatchObject({ lista: null, salvata: false, in_uso: null, suggerita: 'sug2' });
    expect(per(VISUAL).nome).toBe('visual'); // il nome si legge da ClickUp (#73)
  });

  it('liste dello spazio: dalla lettura di ClickUp, solo per attività attive; id non valido 400; spazio sconosciuto 404; ClickUp giù 502', async () => {
    const f = finto();
    const { app } = await portale({ clickup: f });
    const r = await app.inject({ method: 'GET', url: `${P}/liste?spazio=${VISUAL}`, headers: OWNER });
    expect(r.json().liste).toEqual([{ id: LISTA_V, nome: '3d e Rendering', cartella: 'Progetti' }, { id: '901517939999', nome: 'Archivio', cartella: null }]);
    expect((await app.inject({ method: 'GET', url: `${P}/liste?spazio=NON%20VALIDO`, headers: OWNER })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `${P}/liste`, headers: OWNER })).statusCode).toBe(400);
    const chiamate = f.listeSpazioChiamate;
    expect((await app.inject({ method: 'GET', url: `${P}/liste?spazio=999999999`, headers: OWNER })).statusCode).toBe(404);
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = $1`, [HEYCIAR]);
    expect((await app.inject({ method: 'GET', url: `${P}/liste?spazio=${HEYCIAR}`, headers: OWNER })).statusCode).toBe(404);
    expect(f.listeSpazioChiamate).toBe(chiamate); // il portale non fa da lettore libero di ClickUp
    const g = finto();
    g.giu = true;
    const { app: b } = await portale({ clickup: g });
    expect((await b.inject({ method: 'GET', url: `${P}/liste?spazio=${VISUAL}`, headers: OWNER })).statusCode).toBe(502);
  });

  it('senza ClickUp: 503 clickup_non_configurato sulle letture; lo stato si legge lo stesso e dice clickup=false', async () => {
    const { app } = await portale();
    expect((await app.inject({ method: 'GET', url: P, headers: OWNER })).json()).toMatchObject({ clickup: false });
    const r = await app.inject({ method: 'GET', url: `${P}/liste?spazio=${VISUAL}`, headers: OWNER });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ codice: 'clickup_non_configurato' });
    expect((await app.inject({ method: 'GET', url: `${P}/controllo?spazio=${VISUAL}&lista=${LISTA_V}`, headers: OWNER })).statusCode).toBe(503);
  });

  it('controllo: esito dei campi (ok, da sistemare, rifiutata); spazio non attivo 404; parametri non validi 400', async () => {
    const f = finto();
    f.campiPerLista.set(LISTA_R, CAMPI().filter((c) => c.id !== 'f-cli'));
    f.campiRifiutati.add('sbagliata');
    const { app } = await portale({ clickup: f });
    const url = (lista: string, spazio = VISUAL) => `${P}/controllo?spazio=${spazio}&lista=${lista}`;
    expect((await app.inject({ method: 'GET', url: url(LISTA_V), headers: OWNER })).json()).toMatchObject({ spazio: VISUAL, lista: LISTA_V, stato: 'ok', business: 'ok' });
    expect((await app.inject({ method: 'GET', url: url(LISTA_R), headers: OWNER })).json()).toMatchObject({ stato: 'campi_non_affidabili', campi_mancanti: ['cliente'] });
    expect((await app.inject({ method: 'GET', url: url('sbagliata'), headers: OWNER })).json()).toMatchObject({ stato: 'rifiutata', status: 404 });
    expect((await app.inject({ method: 'GET', url: url(LISTA_V, '999999999'), headers: OWNER })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `${P}/controllo?spazio=${VISUAL}&lista=a%20b`, headers: OWNER })).statusCode).toBe(400);
  });
});

describe('API: salvataggio', () => {
  it('salva, registra (solo id), chiede il riavvio e restituisce lo stato; il log ha solo gli id delle attività', async () => {
    const log = logCatturato();
    const { app, richiedi } = await portale({ clickup: finto(), logger: log.logger });
    const r = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { liste: [{ attivita: VISUAL, lista: LISTA_V }, { attivita: HEYCIAR, lista: null }] } });
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j).toMatchObject({ riavvio: true });
    expect(j.cambiate.sort()).toEqual([HEYCIAR, VISUAL].sort());
    expect(j.attivita.find((a: { id: string }) => a.id === VISUAL)).toMatchObject({ lista: LISTA_V, salvata: true });
    expect(richiedi).toHaveBeenCalledTimes(1);
    expect(richiedi.mock.calls[0]![0]).toMatch(/^proforme\.lista:/);
    expect((await componiListe(pool)).liste).toEqual([{ attivita: VISUAL, lista: LISTA_V }]);
    expect((await auditListe()).map((a) => a.oggetto).sort()).toEqual([chiaveLista(HEYCIAR), chiaveLista(VISUAL)].sort());
    const testoLog = log.righe.join('');
    expect(testoLog).toContain('proforme_liste');
    expect(testoLog).not.toContain(LISTA_V);
  });

  it('nessuna modifica: nessun riavvio; un secondo Salva uguale non riavvia di nuovo', async () => {
    const { app, richiedi } = await portale();
    const corpo = { liste: [{ attivita: VISUAL, lista: LISTA_V }] };
    expect((await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: corpo })).json()).toMatchObject({ riavvio: true });
    const r2 = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: corpo });
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ riavvio: false, cambiate: [] });
    expect(richiedi).toHaveBeenCalledTimes(1);
  });

  it('senza riavvio cablato (prove) salva lo stesso e dice riavvio=false', async () => {
    const { app } = await portale({ riavvio: false });
    expect((await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { liste: [{ attivita: VISUAL, lista: LISTA_V }] } })).json()).toMatchObject({ riavvio: false, cambiate: [VISUAL] });
  });

  it('400: corpo vuoto, lista non valida, attività non valida o ripetuta, campi in più; nessuna scrittura né riavvio', async () => {
    const { app, richiedi } = await portale();
    const casi: unknown[] = [
      {},
      { liste: [] },
      { liste: [{ attivita: VISUAL, lista: 'non valida!' }] },
      { liste: [{ attivita: VISUAL, lista: 'x'.repeat(65) }] },
      { liste: [{ attivita: VISUAL, lista: 5 }] },
      { liste: [{ attivita: 'NO PE', lista: null }] },
      { liste: [{ attivita: VISUAL, lista: LISTA_V }, { attivita: VISUAL, lista: null }] },
      { liste: [{ attivita: VISUAL }] },
      { liste: [{ attivita: VISUAL, lista: LISTA_V, extra: 1 }] },
    ];
    for (const payload of casi) expect((await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: payload as never })).statusCode, JSON.stringify(payload)).toBe(400);
    expect(await righeScelte()).toEqual([]);
    expect(richiedi).not.toHaveBeenCalled();
  });

  it('attività inesistente o archiviata: 404; stessa lista a due attività: 409; nulla salvato', async () => {
    const { app, richiedi } = await portale();
    await admin.query(`UPDATE business SET stato = 'archiviato' WHERE id = $1`, [HEYCIAR]);
    for (const att of ['999999999', HEYCIAR]) expect((await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { liste: [{ attivita: att, lista: LISTA_V }] } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { liste: [{ attivita: VISUAL, lista: LISTA_V }, { attivita: RETI, lista: LISTA_V }] } })).statusCode).toBe(409);
    expect(await righeScelte()).toEqual([]);
    expect(richiedi).not.toHaveBeenCalled();
  });

  it('il cambio di Business e le altre rotte non sono toccate: la pagina Variabili non mostra più PROFORME_LISTE e non la accetta', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: '/dashboard/api/impostazioni/variabili/PROFORME_LISTE', headers: OWNER, payload: { valore: `${VISUAL}=${LISTA_V}` } });
    expect(r.statusCode).toBe(400);
  });
});


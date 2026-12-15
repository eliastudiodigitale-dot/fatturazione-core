// Flusso proforme P1 (#103): lavoro periodico. Interruttore spento = nessuna lettura; avviso solo al cambio e senza dati; passa dal centro avvisi e da Telegram;
// i critici restano gli unici con la soluzione completa; nessun dato nel DB, nei log o su Telegram; lock ClickUp condiviso. Postgres reale, ClickUp e Telegram finti.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { CampoLista } from '../src/clickup.js';
import { LOCK_CLICKUP } from '../src/db.js';
import { creaNotificatore } from '../src/notifiche.js';
import { creaArchivioAvvisi } from '../src/avvisi.js';
import { CATALOGO, messaggioProforme, messaggioTelegram, voceDi } from '../src/avvisi-catalogo.js';
import { caricaConfig } from '../src/config.js';
import { catalogoVariabili, validaValore } from '../src/config-store.js';
import { creaFlussoProforme } from '../src/proforme-flusso.js';
import { ClickUpFinto, admin, cfgTest, logMuto, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const VISUAL = '90158195857';
const LISTA = '901517931489';
const campo = (id: string, name: string, type: string): CampoLista => ({ id, name, type, options: [] });
const CAMPI: CampoLista[] = [
  campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
  campo('f-firm', 'Firmato per', 'currency'), campo('f-mail', 'email lavoro', 'email'),
];
// Dati personali e importi di prova: non devono comparire in DB, avvisi, Telegram o log.
const SENSIBILI = ['Mario Rossi', 'Bianchi SRL', 'Render Villa Bianchi', 'Studio Verdi', '4321,50', '4321.5', 'mario@rossi.example', 'cli-rossi', 'cli-bianchi'];

function scenario() {
  const finto = new ClickUpFinto();
  finto.campiPerLista.set(LISTA, CAMPI);
  const progetto = (id: string, nome: string, cliente: { id: string; nome: string }, firmato = '4321,50') =>
    finto.aggiungiCrm(LISTA, { id, nome, campi: { 'f-pf': 'true', 'f-pub': `pub-${id}`, 'f-firm': firmato, 'f-mail': 'mario@rossi.example' }, relazioni: { 'f-cli': [cliente] } });
  return { finto, progetto };
}

const telegram = { token: 'TOKEN-SEGRETO-DI-PROVA', chatId: '42' };
function ambiente(o: { attivo?: boolean; liste?: { attivita: string; lista: string }[]; finto: ClickUpFinto }) {
  const inviati: string[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    inviati.push((JSON.parse(String(init.body)) as { text: string }).text);
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  const notif = creaNotificatore(logMuto, { telegram, fetchFn, archivio: creaArchivioAvvisi(pool) });
  const log: string[] = [];
  const reg = (...a: unknown[]) => void log.push(JSON.stringify(a));
  let adesso = new Date('2026-12-12T10:35:00Z');
  const flusso = creaFlussoProforme({
    pool,
    api: o.finto,
    cfg: { attivo: o.attivo ?? true, liste: o.liste ?? [{ attivita: VISUAL, lista: LISTA }], gotenbergUrl: 'http://gotenberg:3000' },
    log: { info: reg, warn: reg, error: reg },
    notif,
    ora: () => adesso,
  });
  return { flusso, notif, inviati, log, passa: (minuti: number) => (adesso = new Date(adesso.getTime() + minuti * 60_000)) };
}
const avvisi = async () => (await admin.query(`SELECT codice, gravita, testo FROM avvisi ORDER BY id`)).rows as { codice: string; gravita: string; testo: string }[];
const flush = () => new Promise((ok) => setTimeout(ok, 20));

describe('interruttore', () => {
  it('spento (o senza liste): nessuna lettura di ClickUp, nessun avviso', async () => {
    const { finto, progetto } = scenario();
    progetto('p1', 'Render', { id: 'c1', nome: 'Rossi' });
    for (const o of [{ attivo: false }, { attivo: true, liste: [] }]) {
      const a = ambiente({ ...o, finto });
      expect(await a.flusso.giro()).toEqual({ stato: 'spento' });
      await a.notif.attendi!();
    }
    expect(finto.chiamate).toBe(0);
    expect(await avvisi()).toEqual([]);
  });
  it('di default è spento: PROFORME_FLUSSO_ATTIVO e PROFORME_LISTE si leggono dalla configurazione, con messaggi senza valori', () => {
    expect(cfgTest().proforme).toEqual({ attivo: false, liste: [], gotenbergUrl: 'http://gotenberg:3000' });
    const c = caricaConfig({ ...ENV_TEST, PROFORME_FLUSSO_ATTIVO: 'true', PROFORME_LISTE: `${VISUAL}=${LISTA}, 901510121735=lista-reti` });
    expect(c.proforme).toEqual({ attivo: true, liste: [{ attivita: VISUAL, lista: LISTA }, { attivita: '901510121735', lista: 'lista-reti' }], gotenbergUrl: 'http://gotenberg:3000' });
    expect(() => caricaConfig({ ...ENV_TEST, PROFORME_LISTE: 'reti.gazzolaelia.it=abc' })).toThrow(/PROFORME_LISTE, voce 1/);
    expect(() => caricaConfig({ ...ENV_TEST, PROFORME_LISTE: `${VISUAL}=a,${VISUAL}=b` })).toThrow(/spazio ripetuto/);
    expect(() => caricaConfig({ ...ENV_TEST, PROFORME_FLUSSO_ATTIVO: 'forse' })).toThrow(/PROFORME_FLUSSO_ATTIVO/);
  });
  it('le due variabili sono nel catalogo delle Variabili del portale, con controllo del formato', () => {
    const cat = catalogoVariabili();
    const attivo = cat.find((v) => v.chiave === 'PROFORME_FLUSSO_ATTIVO')!;
    const liste = cat.find((v) => v.chiave === 'PROFORME_LISTE')!;
    expect([attivo.tipo, attivo.segreto, liste.tipo, liste.segreto]).toEqual(['booleano', false, 'testo', false]);
    expect(validaValore(attivo, true)).toBe(true);
    expect(validaValore(liste, `${VISUAL}=${LISTA}`)).toBe(`${VISUAL}=${LISTA}`);
    expect(() => validaValore(liste, 'visual=lista')).toThrow();
  });
  it('PROFORME_LISTE: al salvataggio le stesse regole di caricaConfig (max 20 voci, spazio ripetuto rifiutato), messaggi senza valori', () => {
    const liste = catalogoVariabili().find((v) => v.chiave === 'PROFORME_LISTE')!;
    const voce = (i: number) => `${1000 + i}=lista${i}`;
    const venti = Array.from({ length: 20 }, (_, i) => voce(i)).join(',');
    const ventuno = Array.from({ length: 21 }, (_, i) => voce(i)).join(',');
    expect(validaValore(liste, venti)).toBe(venti);
    expect(() => validaValore(liste, ventuno)).toThrow(/al massimo 20 voci/);
    expect(() => caricaConfig({ ...ENV_TEST, PROFORME_LISTE: ventuno })).toThrow(/al massimo 20 voci/);
    const ripetuto = `${VISUAL}=segretoUno,${VISUAL}=segretoDue`;
    let msg = '';
    try {
      validaValore(liste, ripetuto);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toMatch(/spazio ripetuto/);
    expect(msg).not.toContain(VISUAL);
    expect(msg).not.toContain('segreto');
    expect(() => caricaConfig({ ...ENV_TEST, PROFORME_LISTE: ripetuto })).toThrow(/spazio ripetuto/);
    // ciò che passa al salvataggio passa anche all'avvio, e viceversa
    for (const v of [venti, `${VISUAL}=${LISTA}`, `${VISUAL}=a, 123=b`]) {
      expect(() => validaValore(liste, v)).not.toThrow();
      expect(() => caricaConfig({ ...ENV_TEST, PROFORME_LISTE: v })).not.toThrow();
    }
    for (const v of ['visual=lista', `${VISUAL}=`, `${VISUAL}=a=b`, ripetuto, ventuno]) {
      expect(() => validaValore(liste, v)).toThrow();
      expect(() => caricaConfig({ ...ENV_TEST, PROFORME_LISTE: v })).toThrow();
    }
  });
});

describe('avviso Telegram e centro avvisi', () => {
  it('avvisa quando ci sono proforme e solo quando arrivano nuove o il numero cambia: non ogni 5 minuti', async () => {
    const { finto, progetto } = scenario();
    progetto('p1', 'Render Villa Bianchi', { id: 'cli-rossi', nome: 'Mario Rossi' });
    progetto('p2', 'Altro lavoro', { id: 'cli-bianchi', nome: 'Bianchi SRL' });
    const a = ambiente({ finto });

    const g1 = await a.flusso.giro();
    expect(g1).toMatchObject({ stato: 'ok', in_attesa: 2, nuove: 2, avvisato: true });
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toHaveLength(1);

    a.passa(5);
    expect(await a.flusso.giro()).toMatchObject({ in_attesa: 2, nuove: 0, avvisato: false }); // stesso elenco: silenzio
    a.passa(5);
    expect(await a.flusso.giro()).toMatchObject({ avvisato: false });
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toHaveLength(1);

    progetto('p3', 'Terzo', { id: 'c3', nome: 'Studio Verdi' }); // ne arriva una nuova
    a.passa(5);
    expect(await a.flusso.giro()).toMatchObject({ in_attesa: 3, nuove: 1, avvisato: true });
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toHaveLength(2);

    // Una esce dall'elenco (casella tolta): il numero cambia e si avvisa; con zero non si avvisa più.
    finto.crm.set(LISTA, finto.crm.get(LISTA)!.map((t) => (t.id === 'p3' ? { ...t, campi: { ...t.campi, 'f-pf': 'false' } } : t)));
    a.passa(5);
    expect(await a.flusso.giro()).toMatchObject({ in_attesa: 2, nuove: 0, avvisato: true });
    finto.crm.set(LISTA, finto.crm.get(LISTA)!.map((t) => ({ ...t, campi: { ...t.campi, 'f-pf': 'false' } })));
    a.passa(5);
    expect(await a.flusso.giro()).toMatchObject({ in_attesa: 0, avvisato: false });
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toHaveLength(3);
    // Quando arrivano di nuovo con lo stesso numero di prima (e nella stessa finestra di 6 ore) si avvisa lo stesso: ogni avviso porta l'ora.
    finto.crm.set(LISTA, finto.crm.get(LISTA)!.map((t) => (t.id === 'p1' ? { ...t, campi: { ...t.campi, 'f-pf': 'true' } } : t)));
    a.passa(5);
    expect(await a.flusso.giro()).toMatchObject({ in_attesa: 1, nuove: 1, avvisato: true });
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toHaveLength(4);
  });

  it('il messaggio Telegram ha solo il numero e il percorso del portale; l’avviso nel centro è normale; nessun dato in DB, Telegram, log o tabelle', async () => {
    const { finto, progetto } = scenario();
    progetto('p1', 'Render Villa Bianchi', { id: 'cli-rossi', nome: 'Mario Rossi' });
    progetto('p2', 'Altro lavoro', { id: 'cli-bianchi', nome: 'Bianchi SRL' });
    const a = ambiente({ finto });
    await a.flusso.giro();
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toEqual(['Proforme da approvare: 2 proforme in attesa (2 nuove).\nApri il portale: voce Proforme da approvare (#/proforme).']);
    const r = await avvisi();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ codice: 'proforme_da_approvare', gravita: 'normale' });
    expect(r[0]!.testo).toContain('numero: 2');
    // Nessuna traccia dei dati: né nell'avviso, né su Telegram, né nei log, né nelle altre tabelle.
    const tabelle = JSON.stringify([
      (await admin.query(`SELECT * FROM avvisi`)).rows, (await admin.query(`SELECT * FROM documenti`)).rows, (await admin.query(`SELECT * FROM audit_log`)).rows,
      (await admin.query(`SELECT * FROM eventi_ricevuti`)).rows, (await admin.query(`SELECT * FROM storico`)).rows,
    ]);
    for (const s of SENSIBILI) {
      expect(tabelle, s).not.toContain(s);
      expect(a.inviati.join('\n'), s).not.toContain(s);
      expect(a.log.join('\n'), s).not.toContain(s);
    }
    expect(a.log.join('\n')).toContain('proforme_giro'); // solo conteggi
    expect((await admin.query(`SELECT count(*)::int AS n FROM documenti`)).rows[0].n).toBe(0); // nessun documento, nessun numero riservato
  });

  it('Telegram resta ai critici e a questa sola eccezione: un avviso "errore" non parte, un critico parte con la soluzione completa', async () => {
    expect(voceDi('proforme_da_approvare')).toMatchObject({ gravita: 'normale', noto: true });
    expect(Object.entries(CATALOGO).filter(([, v]) => v.gravita !== 'critico' && v.telegram).map(([k]) => k)).toEqual(['proforme_da_approvare']);
    const finto = new ClickUpFinto();
    const a = ambiente({ finto });
    a.notif.anomalia('riconciliazione', { dettaglio: 'prova' });
    a.notif.anomalia('proforme_campi_non_affidabili', { risorsa: LISTA, dettaglio: 'mancanti: pf-creata' });
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toEqual([]);
    a.notif.anomalia('avvio_bloccato', { causa: 'prova' });
    await a.notif.attendi!();
    await flush();
    expect(a.inviati).toHaveLength(1);
    expect(a.inviati[0]).toContain('Cosa fare:');
    expect(a.inviati[0]).toContain('Comando (copia e incolla):');
  });

  it('messaggioProforme: singolare e plurale, senza "nuove" se non ce ne sono', () => {
    expect(messaggioProforme({ numero: 1, nuove: 1 })).toBe('Proforme da approvare: 1 proforma in attesa (1 nuova).\nApri il portale: voce Proforme da approvare (#/proforme).');
    expect(messaggioProforme({ numero: 3, nuove: 0 })).toContain('3 proforme in attesa.');
    expect(messageLen(messaggioTelegram('proforme_da_approvare', { numero: 3, nuove: 1, dettaglio: 'rilevate il 2026-12-12 11:35' }))).toBeLessThan(200);
  });
});

const messageLen = (s: string) => s.length;

describe('configurazione di ClickUp e guasti', () => {
  it('campi mancanti: nessun progetto, avviso "errore" con soli nomi di campo (non su Telegram)', async () => {
    const { finto, progetto } = scenario();
    progetto('p1', 'Render Villa Bianchi', { id: 'cli-rossi', nome: 'Mario Rossi' });
    finto.campiPerLista.set(LISTA, CAMPI.filter((c) => c.id !== 'f-pfc'));
    const a = ambiente({ finto });
    expect(await a.flusso.giro()).toMatchObject({ stato: 'ok', in_attesa: 0, avvisato: false });
    await a.notif.attendi!();
    await flush();
    const r = await avvisi();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ codice: 'proforme_campi_non_affidabili', gravita: 'errore' });
    expect(r[0]!.testo).toContain('mancanti: pf-creata');
    expect(a.inviati).toEqual([]);
    for (const s of SENSIBILI) expect(JSON.stringify(r), s).not.toContain(s);
  });
  it('ClickUp giù: il giro non lancia, dà "errore", nel log solo lo stato; nessun avviso', async () => {
    const { finto, progetto } = scenario();
    progetto('p1', 'Render Villa Bianchi', { id: 'cli-rossi', nome: 'Mario Rossi' });
    finto.giu = true;
    const a = ambiente({ finto });
    expect(await a.flusso.giro()).toEqual({ stato: 'errore' });
    expect(a.log.join('\n')).toContain('proforme_giro_fallito');
    expect(a.log.join('\n')).not.toContain('ClickUp giù'); // mai il messaggio dell'errore
    await a.notif.attendi!();
    expect(await avvisi()).toEqual([]);
    finto.giu = false;
    expect(await a.flusso.giro()).toMatchObject({ stato: 'ok', in_attesa: 1 }); // si riprova al giro dopo
    await a.notif.attendi!(); // l'avviso del giro riuscito si salva prima della prossima pulizia del DB
  });
  it('usa il lock ClickUp del worker: se è occupato non legge nulla', async () => {
    const { finto, progetto } = scenario();
    progetto('p1', 'Render Villa Bianchi', { id: 'cli-rossi', nome: 'Mario Rossi' });
    const altro = await pool.connect();
    try {
      await altro.query('SELECT pg_advisory_lock($1)', [LOCK_CLICKUP]);
      const a = ambiente({ finto });
      expect(await a.flusso.giro()).toEqual({ stato: 'occupato' });
      expect(finto.chiamate).toBe(0);
    } finally {
      await altro.query('SELECT pg_advisory_unlock($1)', [LOCK_CLICKUP]);
      altro.release();
    }
  });
  it('legge in corsia background con un filtro sul campo: due richieste per lista, niente lista intera con le subtask', async () => {
    const { finto, progetto } = scenario();
    for (let i = 0; i < 40; i++) finto.aggiungiCrm(LISTA, { id: `x${i}`, nome: 'altro', campi: { 'f-pf': 'false' } });
    progetto('p1', 'Render', { id: 'c1', nome: 'Rossi' });
    const a = ambiente({ finto });
    await a.flusso.giro();
    await a.notif.attendi!();
    expect(finto.chiamate).toBe(2);
    expect(finto.perCategoria).toEqual({ interattiva: 0, background: 2 });
    expect(finto.ultimiFiltri).toMatchObject({ campi: [{ campoId: 'f-pf', valore: true }], soloPadri: true, archiviate: false });
  });
});

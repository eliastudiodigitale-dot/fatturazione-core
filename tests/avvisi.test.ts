// Centro avvisi (#101, #102): archivio con deduplica persistente, notificatore (Telegram solo per i critici, mai dati personali), catalogo, pulizia oraria
// e rotte del portale (solo owner, CSRF, filtri, conteggio, segna letto con registro). Postgres reale (Docker di prova); Telegram, ClickUp e il resto sono finti.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firma } from '../src/dashboard-auth.js';
import { creaNotificatore, type Notificatore } from '../src/notifiche.js';
import { CATALOGO, MAX_TELEGRAM, REPO, messaggioTelegram, soluzioneDi, voceDi } from '../src/avvisi-catalogo.js';
import { creaArchivioAvvisi, improntaAvviso, pianificaPulizia, pulisciAvvisi, type ArchivioAvvisi } from '../src/avvisi.js';
import { avvisaBlocco } from '../src/blocco.js';
import { LavoriInVolo, creaPianificatore } from '../src/ciclo-vita.js';
import { admin, cfgTest, costruisci, logCatturato, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
afterEach(() => vi.useRealTimers());
beforeEach(svuota);

const telegram = { token: 'TOKEN-SEGRETO-DI-PROVA', chatId: '42' };
function telegramFinto() {
  const inviati: string[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    inviati.push((JSON.parse(String(init.body)) as { text: string }).text);
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;
  return { inviati, fetchFn };
}
/** Notificatore con archivio vero (DB di prova) e Telegram finto. Un "riavvio" = un notificatore nuovo sullo stesso DB. */
const notificatore = (extra: { archivio?: ArchivioAvvisi; finestraMs?: number } = {}) => {
  const t = telegramFinto();
  const n = creaNotificatore(logMuto, { telegram, fetchFn: t.fetchFn, archivio: extra.archivio ?? creaArchivioAvvisi(pool), finestraMs: extra.finestraMs });
  return { n, ...t };
};
const righe = async () => (await admin.query(`SELECT * FROM avvisi ORDER BY id`)).rows;
const attendi = (n: Notificatore) => n.attendi!();
const flush = () => new Promise((ok) => setTimeout(ok, 20));

describe('archivio e deduplica persistente', () => {
  it('un avviso nuovo si salva con gravità, codice, testo e impronta; senza la 008 nessun errore e niente DB: vedi sotto', async () => {
    const { n } = notificatore();
    n.anomalia('stripe_valuta_non_eur', { invoice: 'in_1', business: '901510121735' });
    await attendi(n);
    const r = await righe();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ gravita: 'errore', codice: 'stripe_valuta_non_eur', business: '901510121735', ripetizioni: 1, letto_il: null, letto_da: null });
    expect(r[0].testo).toContain('Stripe: valuta diversa dall’euro');
    expect(r[0].testo).toContain('invoice: in_1');
    expect(r[0].impronta).toMatch(/^[0-9a-f]{64}$/);
  });

  it('stessa impronta: ripetizioni+1 e ultimo_il, nessuna riga nuova', async () => {
    const { n } = notificatore();
    for (let i = 0; i < 3; i++) n.anomalia('stripe_valuta_non_eur', { invoice: 'in_1' });
    await attendi(n);
    const r = await righe();
    expect(r).toHaveLength(1);
    expect(r[0].ripetizioni).toBe(3);
    expect(r[0].ultimo_il >= r[0].creato_il).toBe(true);
    n.anomalia('stripe_valuta_non_eur', { invoice: 'in_2' }); // dettagli diversi = avviso diverso
    await attendi(n);
    expect(await righe()).toHaveLength(2);
  });

  it('dopo un riavvio (notificatore nuovo) niente riga nuova e niente nuovo Telegram entro la finestra di 6 ore; oltre la finestra sì', async () => {
    const a = notificatore();
    a.n.anomalia('avvio_bloccato', { causa: 'prova' });
    await attendi(a.n);
    expect(a.inviati).toHaveLength(1);
    const b = notificatore(); // "riavvio": nessuna memoria in comune
    b.n.anomalia('avvio_bloccato', { causa: 'prova' });
    await attendi(b.n);
    expect(b.inviati).toHaveLength(0);
    const r = await righe();
    expect(r).toHaveLength(1);
    expect(r[0].ripetizioni).toBe(2);
    // passano più di 6 ore dall'ultima ripetizione: avviso nuovo e Telegram di nuovo
    await admin.query(`UPDATE avvisi SET ultimo_il = now() - interval '7 hours', creato_il = now() - interval '7 hours'`);
    const c = notificatore();
    c.n.anomalia('avvio_bloccato', { causa: 'prova' });
    await attendi(c.n);
    expect(c.inviati).toHaveLength(1);
    expect(await righe()).toHaveLength(2);
  });

  it('un avviso già segnato letto resta letto quando si ripete entro la finestra', async () => {
    const { n } = notificatore();
    n.anomalia('stripe_valuta_non_eur', { invoice: 'in_1' });
    await attendi(n);
    await admin.query(`UPDATE avvisi SET letto_il = now(), letto_da = 'sub-1'`);
    n.anomalia('stripe_valuta_non_eur', { invoice: 'in_1' });
    await attendi(n);
    const r = await righe();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ ripetizioni: 2, letto_da: 'sub-1' });
  });

  it('chiamate concorrenti con la stessa impronta: una riga sola', async () => {
    const { n } = notificatore();
    for (let i = 0; i < 25; i++) n.anomalia('riconciliazione', { buchi: 1 });
    await attendi(n);
    const r = await righe();
    expect(r).toHaveLength(1);
    expect(r[0].ripetizioni).toBe(25);
  });

  it('l’impronta dipende da codice e dettagli ripuliti, non dall’ordine delle chiavi', () => {
    expect(improntaAvviso('x', { a: '1', b: 2 })).toBe(improntaAvviso('x', { b: 2, a: '1' }));
    expect(improntaAvviso('x', { a: '1' })).not.toBe(improntaAvviso('y', { a: '1' }));
  });

  it('gli avvisi di accesso si salvano con ruolo, rete e motivo: mai nome, mai IP intero, mai sub; dedup persistente; nessun Telegram', async () => {
    const { n, inviati } = notificatore();
    n.accesso!({ motivo: 'mfa_mancante', sub: 'abc-123', ruolo: 'owner', ip: '203.0.113.77' });
    n.accesso!({ motivo: 'login_owner', sub: 'abc-123', ruolo: 'owner', ip: '203.0.113.77' });
    await attendi(n);
    const dopo = notificatore();
    dopo.n.accesso!({ motivo: 'mfa_mancante', sub: 'altro-sub', ruolo: 'owner', ip: '203.0.113.9' }); // stessa rete /24, stesso ruolo e motivo
    await attendi(dopo.n);
    const r = await righe();
    expect(r.map((x) => [x.codice, x.gravita, x.ripetizioni])).toEqual([['accesso_mfa_mancante', 'errore', 2], ['accesso_login_owner', 'normale', 1]]);
    const tutto = JSON.stringify(r);
    for (const vietato of ['203.0.113.77', '203.0.113.9"', 'abc-123', 'altro-sub', 'Elia']) expect(tutto).not.toContain(vietato);
    expect(r[0].testo).toContain('rete: 203.0.113.0/24');
    expect(r[0].testo).toContain('ruolo: owner');
    expect(inviati).toHaveLength(0);
    expect(dopo.inviati).toHaveLength(0);
  });
});

describe('anomalia() non fallisce mai: 42P01 e guasti del DB', () => {
  const archivioChe = (errore: unknown, sincrono = false): ArchivioAvvisi => ({
    registra: sincrono
      ? () => {
          throw errore;
        }
      : () => Promise.reject(errore),
  });
  const log = () => {
    const warn: unknown[][] = [];
    const error: unknown[][] = [];
    return { warn, error, l: { ...(logMuto as object), warn: (...a: unknown[]) => void warn.push(a), error: (...a: unknown[]) => void error.push(a) } as never };
  };

  it('migrazione 008 mancante (42P01): ripiego sul log e, per i critici, su Telegram come prima; i non critici solo nel log; un solo avviso sulla migrazione', async () => {
    const { warn, error, l } = log();
    const t = telegramFinto();
    const n = creaNotificatore(l, { telegram, fetchFn: t.fetchFn, archivio: archivioChe(Object.assign(new Error('relation "avvisi" does not exist'), { code: '42P01' })) });
    expect(() => {
      n.anomalia('avvio_bloccato', { causa: 'prova' });
      n.anomalia('stripe_valuta_non_eur', { invoice: 'in_1' });
      n.anomalia('stripe_valuta_non_eur', { invoice: 'in_2' });
    }).not.toThrow();
    await attendi(n);
    await flush();
    expect(t.inviati).toHaveLength(1);
    expect(t.inviati[0]).toContain('CRITICO');
    expect(warn.filter((a) => String(a[1] ?? a[0]).includes('ANOMALIA'))).toHaveLength(3);
    expect(warn.filter((a) => String(a[0]).includes('migrazione 008'))).toHaveLength(1);
    expect(error).toHaveLength(0);
    // la stessa anomalia critica non si ripete su Telegram entro la finestra
    n.anomalia('avvio_bloccato', { causa: 'prova' });
    await attendi(n);
    await flush();
    expect(t.inviati).toHaveLength(1);
  });

  it('altri errori del DB (anche lanciati in modo sincrono): ripiego sul log, errore registrato solo con il codice, mai il messaggio (può citare valori)', async () => {
    for (const sincrono of [false, true]) {
      const { error, l } = log();
      const t = telegramFinto();
      const n = creaNotificatore(l, { telegram, fetchFn: t.fetchFn, archivio: archivioChe(Object.assign(new Error('Failing row contains (mario@esempio.it)'), { code: '23514' }), sincrono) });
      n.anomalia('contatore', { dettaglio: 'contatore 2026|fattura = 5 < massimo trovato 9' });
      await attendi(n);
      await flush();
      expect(t.inviati).toHaveLength(1);
      expect(JSON.stringify(error)).toContain('23514');
      expect(JSON.stringify(error)).not.toContain('mario');
    }
  });

  it('un codice o dettagli strani non fanno mai lanciare anomalia()', async () => {
    const { n } = notificatore();
    expect(() => {
      n.anomalia('CODICE con spazi E Maiuscole', { x: 'y' });
      n.anomalia('', {});
      n.anomalia('x'.repeat(500), { errore: 'z'.repeat(5000) });
    }).not.toThrow();
    await attendi(n);
    const r = await righe();
    expect(r.every((x) => x.gravita === 'errore')).toBe(true);
    expect(r.map((x) => x.codice)).toContain('codice_non_valido');
    expect(r.every((x) => x.testo.length <= 1000)).toBe(true);
  });

  it('retro-compatibilità: senza archivio il notificatore lavora come prima (log; sincrono); notificheFinte con la sola anomalia funziona', async () => {
    const t = telegramFinto();
    const { warn, l } = log();
    const n = creaNotificatore(l, { telegram, fetchFn: t.fetchFn });
    n.anomalia('contatore', { dettaglio: 'x' });
    n.anomalia('contatore', { dettaglio: 'x' });
    expect(warn).toHaveLength(1);
    expect(t.inviati).toHaveLength(1); // sincrono: nessuna attesa
    const finte = notificheFinte();
    finte.anomalia('qualsiasi', { a: 1 });
    expect(finte.lista).toEqual([{ codice: 'qualsiasi', dettagli: { a: 1 } }]);
    // l'app funziona con il notificatore finto (sola anomalia) e senza accesso()/attendi()
    const { app } = await costruisci({ pool });
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
    await app.close();
  });
});

describe('Telegram: solo i critici, con la soluzione e il comando', () => {
  it('un critico manda il messaggio: prima riga gravità e titolo, poi i passi, poi il comando con cd assoluto; mai token nel testo', async () => {
    const { n, inviati } = notificatore();
    n.anomalia('pagamenti_migrazione_006_mancante', { fonte: 'stripe', evento: 'evt_1' });
    await attendi(n);
    await flush();
    expect(inviati).toHaveLength(1);
    const m = inviati[0]!;
    const righeM = m.split('\n');
    expect(righeM[0]).toBe('CRITICO: Migrazione 006 mancante: gli eventi Stripe e GoCardless restano da elaborare');
    expect(m.indexOf('Cosa fare:')).toBeGreaterThan(0);
    expect(m.indexOf('1. ')).toBeLessThan(m.indexOf('Comando'));
    expect(m).toContain(`cd ${REPO} && scripts/rilascio/migra.sh 006_impostazioni_business_pagata.sql`);
    expect(m.indexOf('Comando')).toBeLessThan(m.indexOf('Dettaglio:'));
    expect(m).toContain('evento: evt_1');
    expect(m.length).toBeLessThan(MAX_TELEGRAM + 1);
    expect(m).not.toContain(telegram.token);
    expect(m).not.toMatch(/[⚠️🔐]/u);
  });

  it('i sette critici hanno Telegram, più la sola eccezione voluta delle proforme da approvare (#103); tutti gli altri codici del catalogo e quelli sconosciuti mai', async () => {
    const critici = Object.entries(CATALOGO).filter(([, v]) => v.gravita === 'critico').map(([k]) => k);
    expect(critici.sort()).toEqual(['avvio_bloccato', 'blocco_campi_numerazione', 'chiave_kid_mancante', 'contatore', 'export_in_ritardo', 'pagamenti_migrazione_006_mancante', 'variabili_ripiego']);
    // L'unica voce non critica con Telegram: se ne compare un'altra, va decisa (#103), non aggiunta in silenzio.
    expect(Object.entries(CATALOGO).filter(([, v]) => v.gravita !== 'critico' && v.telegram).map(([k]) => k)).toEqual(['proforme_da_approvare']);
    const { n, inviati } = notificatore();
    for (const c of Object.keys(CATALOGO)) n.anomalia(c, { causa: 'prova' });
    n.anomalia('codice_mai_visto', { causa: 'prova' });
    await attendi(n);
    await flush();
    expect(inviati).toHaveLength(8);
    expect(inviati.filter((m) => m.startsWith('CRITICO: '))).toHaveLength(7); // i critici portano ancora la soluzione completa
    expect(inviati.filter((m) => !m.startsWith('CRITICO: '))).toEqual(['Proforme da approvare: 0 proforme in attesa.\nApri il portale: voce Proforme da approvare (#/proforme).']);
    // gli altri sono comunque nel DB, per gravità
    const r = await righe();
    expect(r).toHaveLength(Object.keys(CATALOGO).length + 1);
    expect(r.find((x) => x.codice === 'codice_mai_visto')!.gravita).toBe('errore');
    expect(r.filter((x) => x.gravita === 'critico')).toHaveLength(7);
    expect(r.filter((x) => x.gravita === 'normale').map((x) => x.codice).sort()).toEqual(
      Object.entries(CATALOGO).filter(([, v]) => v.gravita === 'normale').map(([k]) => k).sort(),
    );
  });

  it('servizio fermo per campi spariti: avviso critico con campo e lista nel titolo, niente riallineamento, una volta sola', async () => {
    const { n, inviati } = notificatore();
    const problemi = ['lista 1: campi della numerazione non trovati in ClickUp (Anno, nr-fattura): controllare gli id CLICKUP_CAMPO_*'];
    const assenti = [{ lista: 'Elenco documenti', campi: ['Anno', 'nr-fattura'] }];
    avvisaBlocco(n, problemi, assenti);
    avvisaBlocco(n, problemi, assenti);
    await attendi(n);
    await flush();
    expect(inviati).toHaveLength(1);
    const m = inviati[0]!;
    expect(m.split('\n')[0]).toBe('CRITICO: Servizio fermo: in ClickUp mancano i campi «Anno, nr-fattura» nella lista «Elenco documenti»');
    expect(m).toContain(`cd ${REPO} && scripts/rilascio/correggi-config.sh`);
    expect(m).toContain(`cd ${REPO} && git add k8s/app.yaml && git commit -m`);
    expect(m).toMatch(/git log --oneline @\{u\}\.\.HEAD; S=\$\(git diff --name-only/);
    expect(m.indexOf('commit -m')).toBeLessThan(m.indexOf('commit da inviare'));
    expect(m).not.toContain('togli-campo');
    expect(m.length).toBeLessThanOrEqual(MAX_TELEGRAM);
    expect(m).toContain('Numerazione ferma');
    expect(m).not.toContain('riallinea');
    expect(m).toContain('campi: Anno, nr-fattura');
    const [r, ...altre] = await righe();
    expect(altre).toEqual([]);
    expect(r).toMatchObject({ codice: 'blocco_campi_numerazione', gravita: 'critico' });
  });

  it('il contatore indietro dà il comando di riallineamento già compilato (anno, tipo, massimo), sia su Telegram sia nel portale', async () => {
    const { n, inviati } = notificatore();
    n.anomalia('contatore', { dettaglio: 'contatore 2026|fattura = 5 < massimo trovato 9' });
    await attendi(n);
    await flush();
    const atteso = `cd ${REPO} && scripts/rilascio/riallinea.sh 2026 fattura 9`;
    expect(inviati[0]).toContain(atteso);
    const [r] = await righe();
    expect(soluzioneDi('contatore', r.testo)!.comando).toBe(atteso);
    // testo non riconosciuto: ripiego sul comando di sola lettura
    expect(soluzioneDi('contatore', 'altro')!.comando).toBe(`cd ${REPO} && scripts/rilascio/verifica.sh`);
  });

  it('il messaggio sta sotto i 3500 caratteri anche con dettagli lunghi, e il comando non viene mai tagliato', () => {
    const dettagli = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i % 2 ? 'errore' : 'dettaglio', 'x'.repeat(120)]));
    const m = messaggioTelegram('pagamenti_migrazione_006_mancante', { ...dettagli, causa: 'y'.repeat(120) });
    expect(m.length).toBeLessThanOrEqual(MAX_TELEGRAM);
    expect(m).toContain(`cd ${REPO} && scripts/rilascio/migra.sh 006_impostazioni_business_pagata.sql`);
  });

  it('nessun valore, email o nome nel DB, nel log e su Telegram', async () => {
    const { righe: logRighe, logger } = logCatturato();
    const { app } = await costruisci({ pool, logger });
    const t = telegramFinto();
    const n = creaNotificatore(app.log, { telegram, fetchFn: t.fetchFn, archivio: creaArchivioAvvisi(pool) });
    n.anomalia('contatore', { nome: 'Mario Rossi', cliente: 'Rossi Srl', email: 'mario@esempio.it', errore: 'risposta di mario.rossi@esempio.it non valida', dettaglio: 'scrive a luigi@esempio.it', ref: 'dashboard|1|fattura', clientiInCache: 7 });
    await attendi(n);
    await flush();
    await app.close();
    const tutto = JSON.stringify(await righe()) + t.inviati.join('') + logRighe.join('');
    for (const vietato of ['Mario', 'Rossi', 'mario', 'luigi', 'esempio.it']) expect(tutto, vietato).not.toContain(vietato);
    expect(tutto).toContain('[email]');
    expect(tutto).toContain('nome: [omesso]');
    expect(tutto).toContain('dashboard|1|fattura');
  });
});

describe('catalogo', () => {
  const sorgenti = (cartella: string): string[] =>
    readdirSync(new URL(`../${cartella}`, import.meta.url), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sorgenti(`${cartella}/${e.name}`) : e.name.endsWith('.ts') ? [`${cartella}/${e.name}`] : []));

  it('ogni codice usato nel sorgente (anomalia e Rifiuto) è nel catalogo; uno sconosciuto cade su "errore"', () => {
    const usati = new Set<string>();
    for (const f of sorgenti('src')) {
      const t = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      for (const m of t.matchAll(/(?:anomalia|new Rifiuto)\('([a-z0-9_]+)'/g)) usati.add(m[1]!);
    }
    expect(usati.size).toBeGreaterThan(30);
    const mancanti = [...usati].filter((c) => !voceDi(c).noto);
    expect(mancanti).toEqual([]);
    expect(voceDi('un_codice_che_non_esiste')).toMatchObject({ gravita: 'errore', noto: false, titolo: 'un_codice_che_non_esiste' });
    expect(voceDi('constructor').noto).toBe(false);
  });

  it('i codici di accesso hanno una voce per ogni motivo; nessuna voce ha titolo vuoto o gravità fuori elenco', () => {
    for (const m of ['mfa_mancante', 'ruolo_mancante', 'tentativi_ripetuti', 'login_owner']) expect(voceDi(`accesso_${m}`).noto).toBe(true);
    for (const [k, v] of Object.entries(CATALOGO)) {
      expect(k).toMatch(/^[a-z0-9_]{1,80}$/);
      expect(v.titolo.length, k).toBeGreaterThan(5);
      expect(['critico', 'errore', 'normale']).toContain(v.gravita);
      expect(v.titolo, k).not.toMatch(/@/);
    }
  });

  it('ogni critico ha una soluzione con cd assoluto del repo e uno script che esiste davvero (con gli argomenti giusti)', () => {
    for (const [k, v] of Object.entries(CATALOGO).filter(([, x]) => x.gravita === 'critico')) {
      const s = v.soluzione;
      expect(s, k).toBeDefined();
      expect(['Mac', 'VPS', 'portale']).toContain(s!.dove);
      expect(s!.passi.length, k).toBeGreaterThanOrEqual(2);
      const comandi = [s!.comando, s!.comandoDa?.('contatore 2026|fattura = 5 < massimo trovato 9')].filter((c): c is string => Boolean(c));
      expect(comandi.length, k).toBeGreaterThan(0);
      for (const c of comandi) {
        const m = /^cd (\/[^ ]+) && (scripts\/(?:rilascio|vps)\/([a-z0-9-]+\.sh))(?: (.+))?$/.exec(c);
        expect(m, `${k}: ${c}`).not.toBeNull();
        expect(m![1]).toBe('/Users/elia/offline/REPO-locali/fatturazione-core');
        expect(existsSync(new URL(`../${m![2]}`, import.meta.url)), `${k}: manca ${m![2]}`).toBe(true);
        const args = (m![4] ?? '').split(' ').filter(Boolean);
        if (m![3] === 'migra.sh') {
          expect(args).toHaveLength(1);
          expect(existsSync(new URL(`../migrations/${args[0]}`, import.meta.url)), `${k}: manca migrations/${args[0]}`).toBe(true);
          expect(args[0]).toMatch(/^0(0[3-9]|[1-9][0-9])_[a-z0-9_]+\.sql$/); // lo stesso controllo che fa lo script
        }
        if (m![3] === 'riallinea.sh') {
          // gli stessi controlli di scripts/rilascio/riallinea.sh: anno 20xx, tipo fattura|proforma|nota_credito, numero fino a 6 cifre
          expect(args[0]).toMatch(/^20[0-9]{2}$/);
          expect(args[1]).toMatch(/^(fattura|proforma|nota_credito)$/);
          expect(args[2]).toMatch(/^[0-9]{1,6}$/);
        }
        if (['verifica.sh', 'correggi-config.sh', 'log-backup.sh'].includes(m![3]!)) expect(args).toEqual([]);
        if (m![3] === 'chiave-riserva.sh') expect(['verifica', 'ripristina', 'esporta']).toContain(args[0]);
      }
      // ogni occorrenza di scripts/rilascio/*.sh, nei passi come nei comandi, e' preceduta da "cd <repo> && " (comando intero, copiabile)
      for (const testo of [...s!.passi, ...comandi]) {
        for (const o of testo.matchAll(/scripts\/(?:rilascio|vps)\/[a-z0-9-]+\.sh/g)) {
          expect(testo.slice(Math.max(0, o.index - `cd ${REPO} && `.length), o.index), `${k}: script nudo in "${testo}"`).toBe(`cd ${REPO} && `);
        }
      }
      // anche gli script citati nei passi esistono
      for (const p of s!.passi) for (const sc of p.matchAll(/scripts\/(rilascio|vps)\/([a-z0-9-]+\.sh)/g)) expect(existsSync(new URL(`../scripts/${sc[1]}/${sc[2]}`, import.meta.url)), `${k}: ${sc[2]}`).toBe(true);
      // nessun valore di segreto: solo nomi
      expect(JSON.stringify(s)).not.toMatch(/sk_|whsec_|Bearer|password/i);
    }
  });

  it('contatore: il massimo e\' di al piu\' 6 cifre (come riallinea.sh); con 7 cifre il comando compilato non c\'e\' e resta verifica.sh', () => {
    const s = soluzioneDi('contatore', 'contatore 2026|fattura = 5 < massimo trovato 999999');
    expect(s?.comando).toBe(`cd ${REPO} && scripts/rilascio/riallinea.sh 2026 fattura 999999`);
    expect(soluzioneDi('contatore', 'contatore 2026|nota_credito = 1 < massimo trovato 4')?.comando).toBe(`cd ${REPO} && scripts/rilascio/riallinea.sh 2026 nota_credito 4`);
    const lungo = soluzioneDi('contatore', 'contatore 2026|fattura = 5 < massimo trovato 1234567');
    expect(lungo?.comando).toBe(`cd ${REPO} && scripts/rilascio/verifica.sh`);
  });

  it('pagamenti_migrazione_006_mancante: nei passi i tre comandi completi (backup, applicazione, verifica)', () => {
    const passi = CATALOGO.pagamenti_migrazione_006_mancante!.soluzione!.passi.join('\n');
    for (const c of ['log-backup.sh', 'migra.sh 006_impostazioni_business_pagata.sql', 'verifica-006.sh']) expect(passi).toContain(`cd ${REPO} && scripts/rilascio/${c}`);
  });

  it('la verifica degli script esiste per la 006 citata nei passi e il file della migrazione 006', () => {
    expect(existsSync(new URL('../scripts/rilascio/verifica-006.sh', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../migrations/006_impostazioni_business_pagata.sql', import.meta.url))).toBe(true);
  });
});

describe('pulizia oraria', () => {
  const vecchia = (giorni: number, codice = 'vecchio') =>
    admin.query(`INSERT INTO avvisi (creato_il, ultimo_il, gravita, codice, testo, impronta) VALUES (now() - make_interval(days => $1), now() - make_interval(days => $1), 'normale', $2, 'avviso', $3)`, [giorni, codice, `${giorni}`.padStart(32, 'b')]);

  it('pulisciAvvisi cancella solo le righe oltre 90 giorni (ultimo_il)', async () => {
    await vecchia(10);
    await vecchia(89);
    await vecchia(91);
    await vecchia(400);
    expect(await pulisciAvvisi(pool)).toBe(2);
    expect((await righe()).map((x) => x.impronta.slice(-2)).sort()).toEqual(['10', '89']);
    // un avviso vecchio ma ripetuto di recente resta
    await vecchia(200, 'ripetuto');
    await admin.query(`UPDATE avvisi SET ultimo_il = now() WHERE codice = 'ripetuto'`);
    expect(await pulisciAvvisi(pool)).toBe(0);
  });

  it('con la 008 mancante (42P01) la pulizia non fa nulla e non lancia; un altro errore sale', async () => {
    const senza = { query: () => Promise.reject(Object.assign(new Error('x'), { code: '42P01' })) } as never;
    await expect(pulisciAvvisi(senza)).resolves.toBe(0);
    const rotto = { query: () => Promise.reject(Object.assign(new Error('x'), { code: '57P01' })) } as never;
    await expect(pulisciAvvisi(rotto)).rejects.toThrow();
  });

  it('il lavoro gira ogni ora con il pianificatore del servizio: dopo 59 minuti non ancora, dopo 60 sì; scrive nel log quanti ne ha cancellati', async () => {
    vi.useFakeTimers();
    await vecchia(120);
    const info: unknown[] = [];
    const p = creaPianificatore({ error: () => undefined }, new LavoriInVolo());
    pianificaPulizia(p.ogni, pool, { info: (o) => void info.push(o) });
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(await righe()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(61_000);
    vi.useRealTimers();
    await flush();
    await flush();
    expect(await righe()).toHaveLength(0);
    expect(info).toEqual([{ evento: 'pulizia_avvisi', cancellati: 1 }]);
    p.ferma();
  });

  it('un guasto della pulizia non ferma il pianificatore: viene registrato come errore del lavoro', async () => {
    vi.useFakeTimers();
    const errori: unknown[] = [];
    const p = creaPianificatore({ error: (...a: unknown[]) => void errori.push(a) } as never, new LavoriInVolo());
    pianificaPulizia(p.ogni, { query: () => Promise.reject(Object.assign(new Error('boom'), { code: '57P01' })) } as never, { info: () => undefined });
    await vi.advanceTimersByTimeAsync(3600_000 + 10);
    expect(errori).toHaveLength(1);
    p.ferma();
  });
});

// ------------------------------------------------------------------ rotte del portale
const URL_BASE = 'https://gestione.example.org';
const SEGRETO_SESSIONE = 's'.repeat(40);
const ENV_DASH = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO_SESSIONE,
  DASHBOARD_URL_BASE: URL_BASE,
};
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], sub = 'sub-owner-1') => {
  const adesso = Math.floor(Date.now() / 1000);
  return { cookie: `__Host-dash_sess=${firma({ sub, nome: 'Elia Prova', email: 'elia@example.org', ruoli, business: ruoli.includes('owner') ? null : ['1201170000006998'], exp: adesso + 3600, auth_time: adesso - 30 }, SEGRETO_SESSIONE)}` };
};
const OWNER = cookie(['owner']);
const scrive = { 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/avvisi';

async function portale() {
  return costruisci({ pool, cfg: cfgTest(ENV_DASH) });
}
async function semina() {
  await admin.query(`INSERT INTO avvisi (gravita, codice, testo, impronta, ultimo_il, creato_il) VALUES
    ('critico','avvio_bloccato','Avvio bloccato. causa: x', '${'1'.repeat(32)}', now() - interval '1 hour', now() - interval '1 hour'),
    ('errore','stripe_valuta_non_eur','Stripe valuta', '${'2'.repeat(32)}', now() - interval '2 hours', now() - interval '2 hours'),
    ('normale','accesso_login_owner','Accesso come owner', '${'3'.repeat(32)}', now() - interval '3 hours', now() - interval '3 hours'),
    ('errore','riconciliazione','Riconciliazione', '${'4'.repeat(32)}', now() - interval '4 hours', now() - interval '4 hours')`);
  await admin.query(`UPDATE avvisi SET letto_il = now(), letto_da = 'sub-x' WHERE codice = 'riconciliazione'`);
}

describe('rotte: permessi e CSRF', () => {
  it('solo l’owner: amministrazione e assistenza ricevono 403 su ogni rotta; senza sessione 401; il permesso è in /me', async () => {
    const { app } = await portale();
    await semina();
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      const h = cookie([ruolo], `sub-${ruolo}`);
      for (const [metodo, url] of [['GET', P], ['GET', `${P}/conteggio`], ['POST', `${P}/letti`], ['POST', `${P}/1/letto`]] as const) {
        const r = await app.inject({ method: metodo, url, headers: { ...h, ...scrive }, ...(metodo === 'POST' ? { payload: {} } : {}) });
        expect(r.statusCode, `${ruolo} ${metodo} ${url}`).toBe(403);
      }
      expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: h })).json().permessi.avvisi).toBe(false);
    }
    expect((await app.inject({ method: 'GET', url: P })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/dashboard/api/me', headers: OWNER })).json().permessi.avvisi).toBe(true);
    expect((await admin.query(`SELECT count(*)::int AS n FROM avvisi WHERE letto_il IS NOT NULL`)).rows[0].n).toBe(1); // nessuno ha segnato niente
    await app.close();
  });

  it('le scritture richiedono l’intestazione CSRF e l’origine del portale', async () => {
    const { app } = await portale();
    await semina();
    const id = (await admin.query(`SELECT id FROM avvisi WHERE codice = 'avvio_bloccato'`)).rows[0].id;
    for (const [url, headers] of [
      [`${P}/${id}/letto`, { ...OWNER }],
      [`${P}/${id}/letto`, { ...OWNER, 'x-richiesta': 'portale', origin: 'https://altro.example.org' }],
      [`${P}/letti`, { ...OWNER }],
    ] as const) {
      const r = await app.inject({ method: 'POST', url, headers, payload: {} });
      expect(r.statusCode, url).toBe(403);
    }
    expect((await admin.query(`SELECT count(*)::int AS n FROM avvisi WHERE letto_il IS NOT NULL`)).rows[0].n).toBe(1);
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log`)).rows[0].n).toBe(0);
    await app.close();
  });
});

describe('rotte: elenco, filtri e conteggio', () => {
  it('elenco dal più recente con gravità, titolo del catalogo, soluzione dei critici e stato di lettura; mai dati personali', async () => {
    const { app } = await portale();
    await semina();
    const r = await app.inject({ method: 'GET', url: P, headers: OWNER });
    expect(r.statusCode).toBe(200);
    const c = r.json();
    expect(c.totale).toBe(4);
    expect(c.voci.map((v: { codice: string }) => v.codice)).toEqual(['avvio_bloccato', 'stripe_valuta_non_eur', 'accesso_login_owner', 'riconciliazione']);
    const crit = c.voci[0];
    expect(crit).toMatchObject({ gravita: 'critico', letto: false, titolo: CATALOGO.avvio_bloccato!.titolo, ripetizioni: 1 });
    expect(crit.soluzione.dove).toBe('Mac');
    expect(crit.soluzione.comando).toBe(`cd ${REPO} && scripts/rilascio/verifica.sh`);
    expect(c.voci[1].soluzione).toBeNull();
    expect(c.voci[3]).toMatchObject({ letto: true, letto_da: 'sub-x' });
    expect(Object.keys(crit).sort()).toEqual(['business', 'codice', 'creato_il', 'gravita', 'id', 'letto', 'letto_da', 'letto_il', 'ripetizioni', 'soluzione', 'testo', 'titolo', 'ultimo_il']);
    await app.close();
  });

  it('filtri per gravità (anche più valori) e per stato letto/non letto, combinati; paginazione con totale', async () => {
    const { app } = await portale();
    await semina();
    const codici = async (q: string) => (await app.inject({ method: 'GET', url: `${P}?${q}`, headers: OWNER })).json().voci.map((v: { codice: string }) => v.codice);
    expect(await codici('gravita=critico')).toEqual(['avvio_bloccato']);
    expect((await codici('gravita=errore,normale')).sort()).toEqual(['accesso_login_owner', 'riconciliazione', 'stripe_valuta_non_eur']);
    expect(await codici('stato=letti')).toEqual(['riconciliazione']);
    expect(await codici('stato=non_letti')).toEqual(['avvio_bloccato', 'stripe_valuta_non_eur', 'accesso_login_owner']);
    expect(await codici('gravita=errore&stato=non_letti')).toEqual(['stripe_valuta_non_eur']);
    expect(await codici('stato=tutti')).toHaveLength(4);
    const p1 = (await app.inject({ method: 'GET', url: `${P}?limite=3&offset=0`, headers: OWNER })).json();
    const p2 = (await app.inject({ method: 'GET', url: `${P}?limite=3&offset=3`, headers: OWNER })).json();
    expect([p1.totale, p1.voci.length, p2.voci.length]).toEqual([4, 3, 1]);
    // filtri non validi: 400, mai 500
    for (const q of ['gravita=grave', 'stato=boh', 'limite=abc', 'limite=-1', 'gravita=critico&gravita=errore']) expect((await app.inject({ method: 'GET', url: `${P}?${q}`, headers: OWNER })).statusCode, q).toBe(400);
    await app.close();
  });

  it('conteggio: non letti e critici tra i non letti; scende quando si legge', async () => {
    const { app } = await portale();
    expect((await app.inject({ method: 'GET', url: `${P}/conteggio`, headers: OWNER })).json()).toEqual({ non_letti: 0, critici: 0, disponibile: true });
    await semina();
    expect((await app.inject({ method: 'GET', url: `${P}/conteggio`, headers: OWNER })).json()).toEqual({ non_letti: 3, critici: 1, disponibile: true });
    const id = (await admin.query(`SELECT id FROM avvisi WHERE codice = 'avvio_bloccato'`)).rows[0].id;
    await app.inject({ method: 'POST', url: `${P}/${id}/letto`, headers: { ...OWNER, ...scrive }, payload: {} });
    expect((await app.inject({ method: 'GET', url: `${P}/conteggio`, headers: OWNER })).json()).toMatchObject({ non_letti: 2, critici: 0 });
    await app.close();
  });
});

describe('rotte: segna letto', () => {
  it('segna letto un avviso: letto_il e letto_da = sub; registro con azione e oggetto, senza valori; ripetendo non cambia e non registra di nuovo', async () => {
    const { app } = await portale();
    await semina();
    const id = (await admin.query(`SELECT id FROM avvisi WHERE codice = 'stripe_valuta_non_eur'`)).rows[0].id;
    const r = await app.inject({ method: 'POST', url: `${P}/${id}/letto`, headers: { ...OWNER, ...scrive }, payload: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ aggiornati: 1 });
    const riga = (await admin.query(`SELECT letto_il, letto_da FROM avvisi WHERE id = $1`, [id])).rows[0];
    expect(riga.letto_da).toBe('sub-owner-1');
    expect(riga.letto_il).toBeInstanceOf(Date);
    const audit = (await admin.query(`SELECT chi, ruolo, azione, oggetto, dettagli, rete::text AS rete FROM audit_log`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ chi: 'sub-owner-1', ruolo: 'owner', azione: 'avviso.letto', oggetto: String(id), dettagli: {} });
    expect(audit[0].rete).toMatch(/\/24$/);
    const di_nuovo = await app.inject({ method: 'POST', url: `${P}/${id}/letto`, headers: { ...OWNER, ...scrive }, payload: {} });
    expect(di_nuovo.json()).toEqual({ aggiornati: 0 });
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log`)).rows[0].n).toBe(1);
    // chi ha letto la prima volta resta registrato
    const altro = cookie(['owner'], 'sub-owner-2');
    await app.inject({ method: 'POST', url: `${P}/${id}/letto`, headers: { ...altro, ...scrive }, payload: {} });
    expect((await admin.query(`SELECT letto_da FROM avvisi WHERE id = $1`, [id])).rows[0].letto_da).toBe('sub-owner-1');
    await app.close();
  });

  it('avviso inesistente: 404; id non numerico: 400', async () => {
    const { app } = await portale();
    expect((await app.inject({ method: 'POST', url: `${P}/999999/letto`, headers: { ...OWNER, ...scrive }, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `${P}/abc/letto`, headers: { ...OWNER, ...scrive }, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${P}/0/letto`, headers: { ...OWNER, ...scrive }, payload: {} })).statusCode).toBe(400);
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log`)).rows[0].n).toBe(0);
    await app.close();
  });

  it('segna tutti letti: solo i non letti, con il numero nel registro; il corpo non ammette campi estranei', async () => {
    const { app } = await portale();
    await semina();
    const r = await app.inject({ method: 'POST', url: `${P}/letti`, headers: { ...OWNER, ...scrive }, payload: {} });
    expect(r.json()).toEqual({ aggiornati: 3 });
    const righeDb = await righe();
    expect(righeDb.every((x) => x.letto_il !== null)).toBe(true);
    expect(righeDb.find((x) => x.codice === 'riconciliazione')!.letto_da).toBe('sub-x'); // già letto: invariato
    expect(righeDb.filter((x) => x.letto_da === 'sub-owner-1')).toHaveLength(3);
    const audit = (await admin.query(`SELECT azione, oggetto, dettagli FROM audit_log`)).rows;
    expect(audit).toEqual([{ azione: 'avvisi.letti', oggetto: null, dettagli: { aggiornati: 3 } }]);
    expect((await app.inject({ method: 'POST', url: `${P}/letti`, headers: { ...OWNER, ...scrive }, payload: { gravita: 'critico' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${P}/letti`, headers: { ...OWNER, ...scrive }, payload: {} })).json()).toEqual({ aggiornati: 0 });
    await app.close();
  });

  it('segna tutti letti con fino_a_id: gli avvisi arrivati dopo l\'id visto dalla lista restano non letti; l\'elenco dice l\'id massimo', async () => {
    const { app } = await portale();
    await semina();
    const el = (await app.inject({ method: 'GET', url: P, headers: OWNER })).json();
    const visto = el.id_massimo as number;
    expect(visto).toBe(Math.max(...(await righe()).map((x) => x.id as number)));
    // arriva un avviso nuovo dopo che la pagina e' stata caricata
    await admin.query(`INSERT INTO avvisi (gravita, codice, testo, impronta) VALUES ('errore', 'riconciliazione', 'nuovo', $1)`, ['c'.repeat(32)]);
    const r = await app.inject({ method: 'POST', url: `${P}/letti`, headers: { ...OWNER, ...scrive }, payload: { fino_a_id: visto } });
    expect(r.json()).toEqual({ aggiornati: 3 });
    const dopo = await righe();
    expect(dopo.filter((x) => x.letto_il === null).map((x) => x.testo)).toEqual(['nuovo']);
    const audit = (await admin.query(`SELECT dettagli FROM audit_log`)).rows;
    expect(audit).toEqual([{ dettagli: { aggiornati: 3, fino_a_id: visto } }]);
    // id non valido: 400
    for (const fino_a_id of [0, -1, 1.5, 'x']) expect((await app.inject({ method: 'POST', url: `${P}/letti`, headers: { ...OWNER, ...scrive }, payload: { fino_a_id } })).statusCode).toBe(400);
    // senza id: tutti i non letti
    expect((await app.inject({ method: 'POST', url: `${P}/letti`, headers: { ...OWNER, ...scrive }, payload: {} })).json()).toEqual({ aggiornati: 1 });
    await app.close();
  });
});

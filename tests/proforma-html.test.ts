// Proforma P2: template HTML (src/proforma-html.ts) e logica di righe e totali (src/proforma-righe.ts), funzioni pure. Dati FINTI.
import { describe, expect, it } from 'vitest';
import type { TaskCrm, TaskDettaglio } from '../src/clickup.js';
import { escapeHtml, euro, htmlProforma, type ModelloProforma } from '../src/proforma-html.js';
import { ProblemaProforma, MAX_SOTTOTASK_LIVELLO2, figliDiretti, righeETotali, sottotaskSecondoLivello, eDone, type Livello2 } from '../src/proforma-righe.js';
import { importoDi, numeroStretto } from '../src/proforme-da-approvare.js';

const PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('finto')]).toString('base64')}`;
const STUDIO = {
  ragione_sociale: 'Studio Prova',
  partita_iva: '12345678903',
  codice_fiscale: 'RSSMRA80A01H501U',
  indirizzo: 'Via Prova 1, Roma',
  citta: 'Roma',
  telefono: '+39 06 1234 5678',
  email: 'info@studio-prova.example',
  pec: 'studio@pec.studio-prova.example',
  iban: 'IT60X0542811101000000123456',
  testo_fiscale: 'Testo fiscale di prova.',
};
const modello = (o: Partial<ModelloProforma> = {}): ModelloProforma => ({
  studio: STUDIO,
  logo: PNG,
  cliente: { ragioneSociale: 'Cliente Prova Srl', indirizzo: 'Via Cliente 2, Milano', piva: '09876543217', cf: '', sdi: 'ABCDEFG', pec: 'cliente@pec.example', telefono: '+39 02 0000000' },
  righe: [{ tipo: 'progetto', titolo: 'Progetto uno', descrizione: 'riga 1\nriga 2', importo: 1000 }],
  totali: { preventivo: 900, firmatoPer: 1000, extra: 50, spese: 20, sconto: 100, totale: 970 },
  numero: 'B1',
  anteprima: true,
  data: new Date('2026-12-14T10:00:00Z'),
  ...o,
});

describe('htmlProforma', () => {
  it('la riga del progetto non ha importo, le sottotask sì (#217)', () => {
    const h = htmlProforma(modello({ righe: [{ tipo: 'progetto', titolo: 'Progetto uno', descrizione: '', importo: 1000 }, { tipo: 'sottotask', titolo: 'Fase', descrizione: '', importo: 300 }] as never }));
    const importi = [...h.matchAll(/<td class="imp">(.*?)<\/td>/g)].map((m) => m[1]);
    expect(importi).toEqual(['', escapeHtml(euro(300))]);
  });

  it('struttura del documento: intestazione con logo, Spett.le, titolo con luogo e data, prestazioni, totali, note, bonifico, piede fiscale', () => {
    const h = htmlProforma(modello());
    expect(h).toContain('<img class="avatar" src="data:image/png;base64,');
    expect(h).toContain('Studio Prova');
    expect(h).toContain('Partita IVA: 12345678903');
    expect(h).toContain('Tel. +39 06 1234 5678');
    expect(h).toContain('Email: info@studio-prova.example');
    expect(h).toContain('<div class="left">Spett.le</div><div class="right">Cliente Prova Srl</div>');
    expect(h).toContain('cliente@pec.example | ABCDEFG');
    expect(h).toContain('Proforma&nbsp;&nbsp;<span class="num">B1</span>');
    expect(h).toContain('Roma, lì&nbsp;&nbsp;<b>14/12/2026</b>');
    expect(h).toContain('Elenco prestazioni:');
    expect(h).toContain(escapeHtml(euro(1000)));
    expect(h).toContain('Note al cliente:');
    expect(h).toContain('Bonifico a favore di:');
    expect(h).toContain('IT60X0542811101000000123456');
    expect(h).toContain('Causale:</div><div class="v">Proforma B1 Cliente Prova Srl</div>');
    expect(h).toContain('Testo fiscale di prova.');
    expect(h).toContain('P. IVA: 12345678903 - CODICE FISCALE: RSSMRA80A01H501U - pec: studio@pec.studio-prova.example');
    // totali: Preventivo, Totale Provvisorio, Extra, Spese, Sconto con il segno, Totale
    for (const x of ['Preventivo', 'Totale Provvisorio', 'Extra', 'Spese', 'Sconto', 'Totale fattura proforma']) expect(h).toContain(`<div class="k">${x}</div>`);
    expect(h).toContain(`- ${escapeHtml(euro(100))}`);
    expect(h).toContain(escapeHtml(euro(970)));
  });
  it('anteprima: banner con il motivo del segnaposto; per il PDF (P3) niente banner e numero reale con spazi attorno alla barra', () => {
    expect(htmlProforma(modello())).toContain('class="anteprima"');
    const pdf = htmlProforma(modello({ anteprima: false, numero: '05/2026' }));
    expect(pdf).not.toContain('class="anteprima"');
    expect(pdf).toContain('<span class="num">05 / 2026</span>');
    expect(pdf).toContain('Proforma 05/2026 Cliente Prova Srl'); // la causale tiene il numero com'è
  });
  it('niente cellulare: nel box del cliente solo il telefono; nessun URL esterno, nessuno script, nessun attributo style', () => {
    const h = htmlProforma(modello());
    expect(h).toContain('<div class="left">Tel:</div><div>+39 02 0000000</div>');
    expect(h).not.toMatch(/Cell/i);
    expect(h).not.toMatch(/https?:\/\//i);
    expect(h).not.toMatch(/<script/i);
    expect(h).not.toMatch(/\sstyle=/i);
    expect(h).not.toMatch(/\son[a-z]+=/i);
    expect(h).not.toMatch(/<link|<iframe|<object|@import|url\(/i);
  });
  it('escape su OGNI valore: studio, cliente, righe, descrizioni, note, causale, numero', () => {
    const veleno = (s: string) => `"><img src=x onerror=alert(1)>${s}<script>alert('${s}')</script>`;
    const h = htmlProforma(
      modello({
        studio: Object.fromEntries(Object.entries(STUDIO).map(([k, v]) => [k, veleno(v)])) as typeof STUDIO,
        cliente: { ragioneSociale: veleno('nome'), indirizzo: veleno('ind'), piva: veleno('piva'), cf: veleno('cf'), sdi: veleno('sdi'), pec: veleno('pec@x'), telefono: veleno('tel') },
        righe: [
          { tipo: 'progetto', titolo: veleno('titolo'), descrizione: veleno('desc'), importo: 10 },
          { tipo: 'sottotask', titolo: veleno('sub'), descrizione: veleno('descsub'), importo: 5 },
          { tipo: 'subsottotask', titolo: veleno('subsub'), descrizione: '', importo: 1 },
        ],
        note: veleno('nota'),
        numero: veleno('num'),
        causale: veleno('causale'),
      }),
    );
    expect(h).not.toContain('<script');
    expect(h).not.toContain('<img src=x');
    expect(h).not.toMatch(/<[^>]*\sonerror=/);
    expect(h).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
    expect(h).toContain('&lt;script&gt;alert(&#039;nome&#039;)&lt;/script&gt;');
    // l'unico tag <img> è quello del logo (data URI)
    expect([...h.matchAll(/<img /g)]).toHaveLength(1);
  });
  it('logo non valido (SVG, URL esterno, base64 sporco) non compare mai', () => {
    for (const logo of ['https://example.org/l.png', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/png;base64,"><x>', null]) {
      const h = htmlProforma(modello({ logo }));
      expect(h).not.toContain('<img');
    }
  });
  it('campi vuoti: P.IVA, C.F., recapito e telefono del cliente diventano "-"; telefono, email e pec dello studio si omettono', () => {
    const h = htmlProforma(modello({ cliente: { ragioneSociale: 'X', indirizzo: '', piva: '', cf: '', sdi: '-', pec: '-', telefono: '' }, studio: { ...STUDIO, telefono: undefined, email: undefined, pec: undefined } }));
    expect(h).toContain('<div class="left">P. iva:</div><div>-</div>');
    expect(h).toContain('<div class="left">Pec | SDI:</div><div>-</div>');
    expect(h).toContain('<div class="left">Tel:</div><div>-</div>');
    expect(h).toContain('<div class="left">C.F.:</div><div>-</div>');
    expect(h).not.toContain('Tel. ');
    expect(h).not.toContain('Email: ');
    expect(h).not.toContain('pec:');
  });
  it('livelli: progetto, sottotask con marcatore e classe, sottotask di 3° livello; importo zero = trattino; extra, spese e sconto nulli non compaiono', () => {
    const h = htmlProforma(
      modello({
        righe: [
          { tipo: 'progetto', titolo: 'P', descrizione: '', importo: 100 },
          { tipo: 'sottotask', titolo: 'S', descrizione: '', importo: 0 },
          { tipo: 'subsottotask', titolo: 'SS', descrizione: '', importo: 20 },
        ],
        totali: { preventivo: 0, firmatoPer: 100, extra: 0, spese: 0, sconto: -5, totale: 105 },
      }),
    );
    expect(h).toContain('<tr class="subrow">');
    expect(h).toContain('<tr class="subsubrow">');
    expect(h).toContain('class="prest-title sub"><span class="marker">↳</span>S');
    expect(h).toContain('class="prest-title subsub"><span class="marker">↳</span>SS');
    expect(h).toContain('<td class="imp">&mdash;</td>');
    expect(h).not.toContain('<div class="k">Extra</div>');
    expect(h).not.toContain('<div class="k">Spese</div>');
    expect(h).not.toContain('<div class="k">Sconto</div>'); // sconto negativo: non si mostra (come n8n)
  });
  it('lo stile ha il nonce della risposta se c’è; senza (Gotenberg) nessun attributo', () => {
    expect(htmlProforma(modello(), { nonce: 'abc+/=' })).toContain('<style nonce="abc+/=">');
    expect(htmlProforma(modello())).toContain('<style>');
    expect(htmlProforma(modello(), { nonce: '"><script>' })).not.toContain('<script>');
  });
  it('note al cliente: vuote in P2 (il riquadro c’è), con testo se presenti (P3)', () => {
    expect(htmlProforma(modello())).toContain('<div class="box"></div>');
    expect(htmlProforma(modello({ note: 'Pagamento a 30 giorni' }))).toContain('<div class="box"><div class="txt">Pagamento a 30 giorni</div></div>');
  });
});

// ---------------------------------------------------------------- righe e totali
const IDS = { firmatoPer: 'f-firm', sconto: 'f-sc', extra: 'f-ex', spese: 'f-sp', valorepf: 'f-vpf', preventivo: 'f-prev' };
const task = (id: string, o: Partial<TaskCrm & { descrizione: string }> = {}): TaskCrm => ({
  id,
  nome: `Task ${id}`,
  stato: { nome: 'open', tipo: 'open' },
  priorita: null,
  creata: null,
  modificata: null,
  chiusa: null,
  assegnati: [],
  tag: [],
  campi: { 'f-firm': null },
  parent: null,
  relazioni: {},
  ...o,
});
const chiusa = { nome: 'done', tipo: 'done' };
const dettaglio = (t: TaskCrm, sottotask: TaskCrm[] = [], descrizione = ''): TaskDettaglio => ({ ...t, descrizione, lista: 'L', archiviata: false, sottotask });
const progetto = (campi: Record<string, string | null>, sottotask: TaskCrm[] = []) => dettaglio(task('P', { nome: 'Progetto', campi }), sottotask, 'Descrizione del progetto');

describe('stato "done" (il nome, non il tipo)', () => {
  it('vale solo il nome "done", senza badare a maiuscole e spazi', () => {
    for (const n of ['done', 'Done', ' DONE ']) expect(eDone({ stato: { nome: n, tipo: 'custom' } }), n).toBe(true);
    for (const n of ['complete', 'completo', 'mandata pf', 'da fatturare', 'da creare pf', 'archiviato', '']) expect(eDone({ stato: { nome: n, tipo: 'done' } }), n).toBe(false);
  });
});

describe('numeri di ClickUp', () => {
  it('punto decimale o scritto all’italiana, 2 decimali; il resto è null', () => {
    expect(numeroStretto('970')).toBe(970);
    expect(numeroStretto(1234.567)).toBe(1234.57);
    expect(numeroStretto('970.0000000001')).toBe(970);
    expect(numeroStretto('1.005')).toBe(1.01);
    expect(numeroStretto('1.234,56')).toBe(1234.56);
    expect(numeroStretto('€ 0,44')).toBe(0.44);
    for (const v of ['12abc', 'abc', '', '  ', '1,234.56', '1.234.567', null, undefined, ['5']]) expect(numeroStretto(v), String(v)).toBeNull();
    for (const v of ['0', '0,00', '-5', '12abc', '']) expect(importoDi(v), v).toBeNull();
  });
});

const BASE = { 'f-firm': '1000', 'f-vpf': '970', 'f-sc': '100', 'f-ex': '50', 'f-sp': '20', 'f-prev': '900' };
const codice = (f: () => unknown) => {
  try {
    f();
    return 'nessuno';
  } catch (e) {
    return (e as ProblemaProforma).codice;
  }
};

describe('righe e totali', () => {
  it('solo il progetto: una riga con Firmato per, totale = valorepf, nessun avviso', () => {
    const r = righeETotali(progetto(BASE), [], IDS);
    expect(r.righe).toEqual([{ tipo: 'progetto', titolo: 'Progetto', descrizione: 'Descrizione del progetto', importo: 1000 }]);
    expect(r.totali).toEqual({ preventivo: 900, firmatoPer: 1000, extra: 50, spese: 20, sconto: 100, totale: 970 });
    expect(r.sommaNonCoincide).toBe(false);
  });
  it('il totale non si ricalcola: è valorepf, arrotondato a 2 decimali; voci vuote = 0', () => {
    expect(righeETotali(progetto({ 'f-firm': '1000', 'f-vpf': '123.456' }), [], IDS).totali).toMatchObject({ totale: 123.46, extra: 0, spese: 0, sconto: 0, preventivo: 0 });
  });
  it('righe solo "done" con Firmato per > 0, riga per riga, importo = Firmato per; la somma diversa dà solo l’avviso', () => {
    const s1 = task('s1', { nome: 'Fase 1', stato: chiusa, parent: 'P', campi: { 'f-firm': '300' } });
    const s2 = task('s2', { nome: 'Fase 2 aperta', stato: { nome: 'mandata pf', tipo: 'done' }, parent: 'P', campi: { 'f-firm': '999' } });
    const s3 = task('s3', { nome: 'Fase 3', stato: chiusa, parent: 'P', campi: { 'f-firm': '12abc' } });
    const c1 = task('c1', { nome: 'Dettaglio A', stato: chiusa, parent: 's1', campi: { 'f-firm': '120' } });
    const c2 = task('c2', { nome: 'Dettaglio B', stato: chiusa, parent: 's1', campi: { 'f-firm': '0,00' } });
    const c3 = task('c3', { nome: 'Dettaglio C', parent: 's1', campi: { 'f-firm': '50' } });
    const c4 = task('c4', { nome: 'Sotto la aperta', stato: chiusa, parent: 's2', campi: { 'f-firm': '80' } });
    const p = progetto(BASE, [s1, s2, s3]);
    expect(sottotaskSecondoLivello(p).map((x) => x.id)).toEqual(['s1', 's2', 's3']);
    const l2: Livello2[] = [
      { task: dettaglio(s1, [c1, c2, c3], 'desc s1'), figli: figliDiretti(p, dettaglio(s1, [c1, c2, c3])) },
      { task: dettaglio(s2), figli: [c4] },
      { task: dettaglio(s3), figli: [] },
    ];
    const r = righeETotali(p, l2, IDS);
    expect(r.righe.map((x) => [x.tipo, x.titolo, x.importo])).toEqual([
      ['progetto', 'Progetto', 1000],
      ['sottotask', 'Fase 1', 300],
      ['subsottotask', 'Dettaglio A', 120],
      ['subsottotask', 'Sotto la aperta', 80],
    ]);
    expect(r.righe[1]!.descrizione).toBe('desc s1');
    expect(r.totali.totale).toBe(970);
    expect(r.sommaNonCoincide).toBe(true);
    expect(righeETotali(progetto({ ...BASE, 'f-firm': '500' }, [s1, s2, s3]), l2, IDS).sommaNonCoincide).toBe(false);
  });
  it('le sottotask archiviate non entrano; i figli diretti si uniscono da progetto e sottotask senza doppioni', () => {
    const s1 = task('s1', { parent: 'P' });
    const arch = task('s4', { parent: 'P', archiviata: true });
    const nipote = task('n1', { parent: 's1', campi: { 'f-firm': '5' } });
    const nipoteDoppio = { ...nipote, nome: 'più recente' };
    const altroLivello = task('x', { parent: 'n1', campi: { 'f-firm': '9' } });
    const p = progetto(BASE, [s1, arch, nipote, altroLivello]);
    expect(sottotaskSecondoLivello(p).map((x) => x.id)).toEqual(['s1']);
    const f = figliDiretti(p, dettaglio(s1, [nipoteDoppio]));
    expect(f.map((x) => [x.id, x.nome])).toEqual([['n1', 'più recente']]); // il nipote non è figlio diretto; quello letto dalla sottotask vince
  });
  it('fail closed: Firmato per vuoto o non positivo', () => {
    for (const v of [null, '', '0', '-5', 'abc']) {
      const p = progetto({ 'f-firm': v });
      expect(() => righeETotali(p, [], IDS), String(v)).toThrow(ProblemaProforma);
      try {
        righeETotali(p, [], IDS);
      } catch (e) {
        expect((e as ProblemaProforma).codice).toBe('firmato_per_mancante');
      }
    }
  });
  it('fail closed: valorepf, campi dei totali, campi della sottotask non letti, troppe sottotask', () => {
    for (const v of [null, '  ', '0', '-3', 'abc']) expect(codice(() => righeETotali(progetto({ ...BASE, 'f-vpf': v }), [], IDS)), String(v)).toBe('valorepf_mancante');
    const { valorepf: _v, ...senzaValorepf } = IDS;
    expect(codice(() => righeETotali(progetto(BASE), [], senzaValorepf))).toBe('valorepf_campo_mancante');
    expect(codice(() => righeETotali(progetto(BASE), [], { ...IDS, preventivo: undefined }))).toBe('totali_non_leggibili');
    // Extra, spese e sconto senza campo non si stampano: valgono zero. Doppi: si blocca.
    for (const k of ['sconto', 'extra', 'spese'] as const) {
      expect(righeETotali(progetto(BASE), [], { ...IDS, [k]: undefined }).totali[k], k).toBe(0);
      expect(codice(() => righeETotali(progetto(BASE), [], { ...IDS, [k]: undefined }, [k])), k).toBe('totali_non_leggibili');
    }
    expect(codice(() => righeETotali(progetto({ ...BASE, 'f-ex': '1x' }), [], IDS))).toBe('totali_non_leggibili');
    const l = (nome: string): Livello2 => ({ task: dettaglio(task('s', { parent: 'P', stato: { nome, tipo: 'done' }, campi: {} })), figli: [] });
    expect(codice(() => righeETotali(progetto(BASE), [l('done')], IDS))).toBe('campi_sottotask_non_letti');
    expect(codice(() => righeETotali(progetto(BASE), [l('open')], IDS))).toBe('nessuno'); // non "done": non sarebbe comunque una riga
    const molte = Array.from({ length: MAX_SOTTOTASK_LIVELLO2 + 1 }, () => l('open'));
    expect(codice(() => righeETotali(progetto(BASE), molte, IDS))).toBe('troppe_sottotask');
  });
  it('i codici di problema non contengono valori né nomi', () => {
    const p = progetto({ 'f-firm': null });
    try {
      righeETotali(p, [], IDS);
    } catch (e) {
      expect(String((e as Error).message)).toBe('firmato_per_mancante');
    }
  });
});

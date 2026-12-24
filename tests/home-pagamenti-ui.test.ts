// Home (U-H): voci "Fatture da incassare" e "Pagamenti scaduti" di Oggi e colore delle attività (S.opz.colori_business).
// Prove statiche sullo script del portale: le funzioni si estraggono dal sorgente e si compilano con new Function, con finti E, S2, vai (stesso stile di imp-business-ui.test.ts).
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';

const S = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};
const compila = <T>(nomi: string[], ritorno: string, ambiente: Record<string, unknown> = {}, prima = ''): T =>
  new Function(...Object.keys(ambiente), `${prima}\n${nomi.map(blocco).join('\n')}\nreturn ${ritorno};`)(...Object.values(ambiente)) as T;

type Voce = { id: string; g: string; n: number; tono: string; chip: string; corto: string; titolo: string; vai?: () => void };
type Riga = { k: string; grav: number; voci: string[]; titolo: string; scad: string; vai: (() => void) | null; business: string };
type Dati = Record<string, unknown>;

const vuota = { n: 0, righe: [] as unknown[] };
const doc = (ref: string, numero: number, extra: Record<string, unknown> = {}) => ({ ref, tipo: 'fattura', anno: 2026, numero, stato: 'creato', fonte: 'clickup', business: 'x.it', data_riserva: '2026-11-01T10:00:00Z', cliente_nome: 'Cliente', totale: '10.00', ...extra });
const dati = (fat: Dati | null): Dati => ({
  sla_scaduti: vuota, sla_a_rischio: vuota, ticket_da_prendere: vuota, attivita: { n: 0, scadute: 0, righe: [] }, trattative_ferme: { n: 0, giorni: 14, righe: [] },
  fatturazione: fat,
});
const fatBase = (extra: Dati = {}): Dati => ({
  riservati_vecchi: { ...vuota, ore: 2 }, da_fatturare: { ...vuota, giorni: 7 }, pagamento_non_tracciato: { ...vuota, giorni: 90, fonti: ['clickup', 'stripe'] },
  buchi_numerazione: null, eventi_non_elaborati: null, ...extra,
});

/** Ambiente di prova: vai() registra la rotta, giorniFa() è fisso, S.f è la memoria dei filtri di Fatturazione. */
function funzioni() {
  const st = { f: {} as Record<string, unknown> };
  const rotte: string[] = [];
  const env = {
    S: st, vai: (r: string) => void rotte.push(r), giorniFa: (n: number) => `g-${n}`, enc: encodeURIComponent, giorno: (x: string) => `G(${x})`, fa: () => 'poco fa',
    num: (n: number) => String(n), statoSla: () => null, rigaTicket: () => ({}), vociTicket: () => [],
    ordinaRighe: (r: unknown[]) => r, impostaBusiness: () => {}, S2: () => ({}),
  };
  const f = compila<{ vociOggi: (D: Dati) => Voce[]; codaOggi: (D: Dati) => Riga[] }>(['vaiFatture', 'vociOggi', 'codaOggi'], '{vociOggi:vociOggi,codaOggi:codaOggi}', env);
  return { ...f, S: st, rotte };
}

describe('Oggi: voci dei pagamenti', () => {
  it('"Fatture da incassare" con il suo link (da_pagare e scaduta, senza fonte) e "Pagamenti scaduti" separata e rossa', () => {
    const { vociOggi, S: st, rotte } = funzioni();
    const F = fatBase({ pagamento_non_tracciato: { n: 3, righe: [], giorni: 90, fonti: ['clickup', 'stripe'] }, pagamenti_scaduti: { n: 1, righe: [] } });
    const v = vociOggi(dati(F));
    const inc = v.find((x) => x.id === 'pag:incassare')!;
    expect(inc).toMatchObject({ g: 'pag', n: 3, tono: 'amb', chip: 'da incassare', titolo: 'Fatture da incassare: ultimi 90 giorni' });
    inc.vai!();
    expect(rotte).toEqual(['fatture']);
    expect(st.f).toEqual({ anno: '', tipo: 'fattura', pagamento: 'da_pagare,scaduta', da: 'g-90', ordine: 'recenti' });
    expect(st.f).not.toHaveProperty('fonte');
    expect(st.f).not.toHaveProperty('stato');
    const sc = v.find((x) => x.id === 'pag:scadute')!;
    expect(sc).toMatchObject({ g: 'pag', n: 1, tono: 'red', chip: 'scadute', titolo: 'Pagamenti scaduti' });
    sc.vai!();
    expect(st.f).toEqual({ anno: '', tipo: 'fattura', pagamento: 'scaduta', ordine: 'vecchi' });
    expect(v.some((x) => x.id === 'pag:verificare')).toBe(false);
  });

  it('una risposta vecchia senza pagamenti_scaduti non rompe nulla: voce a zero e coda senza righe', () => {
    const { vociOggi, codaOggi } = funzioni();
    const D = dati(fatBase());
    const v = vociOggi(D);
    expect(v.find((x) => x.id === 'pag:scadute')!.n).toBe(0);
    expect(() => codaOggi(D)).not.toThrow();
    expect(codaOggi(D)).toEqual([]);
  });

  it('senza importi (fatturazione null) non ci sono voci di pagamento', () => {
    const { vociOggi, codaOggi } = funzioni();
    expect(vociOggi(dati(null)).filter((x) => x.g === 'pag')).toEqual([]);
    expect(codaOggi(dati(null))).toEqual([]);
  });

  it('la coda: le scadute hanno gravità 0 e voce pag:scadute; una fattura anche non tracciata conserva tutte e due le voci', () => {
    const { codaOggi } = funzioni();
    const a = doc('a', 1);
    const b = doc('b', 2);
    const F = fatBase({
      pagamento_non_tracciato: { n: 2, righe: [a, b], giorni: 90, fonti: ['clickup'] },
      pagamenti_scaduti: { n: 1, righe: [a] },
    });
    const righe = codaOggi(dati(F));
    const ra = righe.find((r) => r.k === 'Da')!;
    const rb = righe.find((r) => r.k === 'Db')!;
    expect(ra.grav).toBe(0);
    expect(ra.voci).toEqual(['pag:scadute', 'pag:incassare']);
    expect(ra.scad).toContain('scaduta');
    expect(rb).toMatchObject({ grav: 1, voci: ['pag:incassare'] });
    expect(righe).toHaveLength(2);
  });
});

describe('espansione della coda: documenti da incassare', () => {
  const b = blocco('estendiCoda');
  it('chiede /documenti con il filtro pagamento (non più stato e fonte) e le scadute da sole', () => {
    expect(b).toContain("pagamento:'da_pagare,scaduta'");
    expect(b).toContain("pagamento:'scaduta',ordine:'vecchi'");
    expect(b).not.toMatch(/nt\.fonti/);
    expect(b).not.toMatch(/fonte:nt/);
    expect(b).toContain("sost(F2,'pagamenti_scaduti'");
  });
});

describe('colore delle attività (puntoBiz)', () => {
  type Nodo = { tag: string; a: Record<string, unknown>; k: Nodo[]; appendChild: (x: Nodo) => void; txt?: string };
  function costruisci(opz: unknown) {
    const E = (tag: string, a?: Record<string, unknown> | null) => ({ tag, a: a ?? {}, k: [] as Nodo[] });
    const S2 = (tag: string, a: Record<string, unknown>, txt?: string): Nodo => {
      const n: Nodo = { tag, a, k: [], txt, appendChild: (x) => void n.k.push(x) };
      return n;
    };
    return compila<(n?: string) => Nodo | null>(['hashN', 'coloreBiz', 'nomeBiz', 'puntoBiz'], 'puntoBiz', { S: { opz }, E, S2 }, 'var COLORE_BZ=/^#[0-9a-fA-F]{6}$/;');
  }
  it('con un colore valido disegna un cerchio SVG con fill, decorativo e con la stessa classe base del pallino automatico', () => {
    const p = costruisci({ colori_business: { 'a.it': '#2f6fed' } })('a.it')!;
    expect(p.tag).toBe('svg');
    expect(p.a).toMatchObject({ width: 8, height: 8, 'aria-hidden': 'true', focusable: 'false' });
    expect(String(p.a.class).split(' ')).toContain('bz');
    const cerchio = p.k.find((x) => x.tag === 'circle')!;
    expect(cerchio.a).toMatchObject({ fill: '#2f6fed', stroke: 'currentColor' });
    // senza un nome noto il testo non è mai l'etichetta grezza (#187)
    expect(p.k.find((x) => x.tag === 'title')?.txt).toBe('Da verificare');
    expect(JSON.stringify(p.a)).not.toMatch(/style/);
  });
  it('senza colore (o senza mappa) tiene il pallino automatico bz cN, con titolo e aria-hidden', () => {
    for (const opz of [{ colori_business: {} }, { colori_business: { 'b.it': '#2f6fed' } }, {}, undefined, { colori_business: null }]) {
      const p = costruisci(opz)('a.it')!;
      expect(p.tag).toBe('i');
      expect(p.a.class).toMatch(/^bz c[0-7]$/);
      expect(p.a).toMatchObject({ title: 'Da verificare', 'aria-hidden': 'true' });
    }
  });
  it('un colore non valido è ignorato (nessun valore finisce in un attributo)', () => {
    for (const strano of ['red', '#12', '#2f6fedaa', 'url(#a)', '#2f6fed;x', '"><script>', 12, null, { a: 1 }]) {
      const p = costruisci({ colori_business: { 'a.it': strano } })('a.it')!;
      expect(p.tag, String(strano)).toBe('i');
    }
  });
  it('senza nome nessun pallino; un nome come "constructor" non pesca dal prototipo', () => {
    const f = costruisci({ colori_business: { 'a.it': '#2f6fed' } });
    expect(f('')).toBeNull();
    expect(f(undefined)).toBeNull();
    expect(f('constructor')!.tag).toBe('i');
  });
  it('il titolo del pallino è il nome letto da ClickUp, il colore resta sull\'id (#159)', () => {
    const opz = { nomi_business: { '901510121735': 'reti' }, colori_business: { '901510121735': '#2f6fed' } };
    const col = costruisci(opz)('901510121735')!;
    expect(col.k.find((x) => x.tag === 'title')?.txt).toBe('reti');
    expect(col.k.find((x) => x.tag === 'circle')!.a).toMatchObject({ fill: '#2f6fed' });
    const auto = costruisci({ nomi_business: { '901510121735': 'reti' } })('901510121735')!;
    expect(auto.a).toMatchObject({ title: 'reti', 'aria-hidden': 'true' });
    expect(auto.a.class).toMatch(/^bz c[0-7]$/);
    // senza nome (mappa assente o id non presente) il titolo è l'id
    expect(costruisci({})('901510121735')!.a.title).toBe('901510121735');
    expect(costruisci({ nomi_business: { altro: 'x' } })('901510121735')!.a.title).toBe('901510121735');
  });
  it('la barra per attività usa lo stesso colore; la classe automatica resta come ripiego', () => {
    const b = blocco('tabellaAttivita');
    expect(b).toContain('coloreBiz(r.business)');
    expect(b).toContain("'bz c'+hashN(r.business)");
  });
});

describe('nome visibile delle attività (nomeBiz, #159)', () => {
  const crea = (opz: unknown) => {
    const S: { opz?: unknown } = { opz };
    const f = compila<{ nomeBiz: (id: unknown) => string; uniNomiBiz: (m: unknown) => void }>(['nomeBiz', 'uniNomiBiz'], '{nomeBiz:nomeBiz,uniNomiBiz:uniNomiBiz}', { S });
    return { S, ...f };
  };
  it('il nome letto da ClickUp, altrimenti l\'id numerico, mai un\'etichetta grezza (#187); vuoto per id mancante', () => {
    const { nomeBiz } = crea({ nomi_business: { '901510121735': 'reti', vuoto: '' } });
    expect(nomeBiz('901510121735')).toBe('reti');
    expect(nomeBiz('altro')).toBe('Da verificare');
    expect(nomeBiz('vuoto')).toBe('Da verificare');
    expect(nomeBiz('constructor')).toBe('Da verificare'); // niente prototipo
    expect(nomeBiz('')).toBe('');
    expect(nomeBiz(null)).toBe('');
    expect(crea(undefined).nomeBiz('1')).toBe('1');
    expect(crea({ nomi_business: 'strano' }).nomeBiz('1')).toBe('1');
  });
  it('uniNomiBiz unisce le mappe di più rotte e ignora i valori non testuali', () => {
    const { nomeBiz, uniNomiBiz, S } = crea({ nomi_business: { a: 'A' } });
    uniNomiBiz({ b: 'B', c: 5, d: '' });
    uniNomiBiz(null);
    expect(nomeBiz('a')).toBe('A');
    expect(nomeBiz('b')).toBe('B');
    expect(nomeBiz('c')).toBe('Da verificare');
    expect(nomeBiz('d')).toBe('Da verificare');
    const senza = crea(undefined);
    senza.uniNomiBiz({ z: 'Z' });
    expect(senza.nomeBiz('z')).toBe('Z');
    expect(S.opz).toBeDefined();
  });
  it('i punti col testo dell\'attività usano il nome, i colori e i filtri restano sull\'id', () => {
    expect(S).toContain("{testo:nomeBiz(b),punto:b,on:S.business===b");
    expect(S).toContain("S.business?iniziali(nomeBiz(S.business)):I('livelli')");
    expect(blocco('tabellaAttivita')).toContain("text:nomeBiz(r.business)");
    expect(blocco('tabellaAttivita')).toContain("title:nomeBiz(r.business)+': '");
    expect(blocco('tabellaAttivita')).toContain('impostaBusiness(r.business)');
    expect(blocco('tabellaAttivita')).toContain('coloreBiz(r.business)');
    expect(S).toContain("[puntoBiz(r.business),nomeBiz(r.business)]");
    expect(S).toContain("bs.map(function(x){return [x,nomeBiz(x)];})");
    expect(S).toContain("bs.sort(function(a,b){return nomeBiz(a).localeCompare(nomeBiz(b));})"); // voci del filtro ordinate per nome, valore = id
    expect(S).toContain("return y.k==='business'?nomeBiz(x.business):x[y.k];"); // CSV del confronto tra attività col nome
    expect(S).toContain("s.businesses.map(function(b){return tag(nomeBiz(b),'blu');})"); // pagina duplicati
    expect(S).toContain("(u.business||[]).map(function(b){return nomeBiz(b);}).join(' ')"); // ricerca Utenti anche per nome
  });
});

describe('regole del portale', () => {
  it('niente backtick o ${ nelle parti toccate; innerHTML una volta, style: due', () => {
    expect(S.split('innerHTML').length - 1).toBe(1);
    expect(S.match(/style:\s*['"]/g)?.length).toBe(2);
    expect(S).not.toMatch(/style="/);
    for (const n of ['puntoBiz', 'coloreBiz', 'vociOggi', 'codaOggi', 'estendiCoda']) {
      expect(blocco(n), n).not.toContain('`');
      expect(blocco(n), n).not.toContain('${');
    }
    expect(blocco('puntoBiz') + blocco('coloreBiz')).not.toMatch(/heyciar|serrandasu|gazzolaelia/i);
  });
});

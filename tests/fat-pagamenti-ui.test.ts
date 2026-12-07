// Fatturazione, stato pagata nell'interfaccia (U-F1): prove statiche sullo script del portale, senza browser.
// FAT_PAGAMENTI si compila con new Function con finti E, chiama, modale, ecc.; le funzioni di fatture.ts si estraggono dallo script assemblato.
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { FATTURE } from '../src/ui/fatture.js';
import { FAT_PAGAMENTI } from '../src/ui/fat-pagamenti.js';

const S = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};

type Nodo = { tag: string; a: Record<string, unknown>; k: unknown };
const E = (tag: string, a?: Record<string, unknown> | null, k?: unknown): Nodo & { appendChild: (x: unknown) => void; setAttribute: (n: string, v: string) => void; focus: () => void } => {
  const n = {
    tag,
    a: a ?? {},
    k: k ?? [],
    appendChild: (x: unknown) => void ((Array.isArray(n.k) ? n.k : (n.k = [n.k])) as unknown[]).push(x),
    set textContent(_v: string) {
      n.k = [];
    },
    setAttribute: (nome: string, v: string) => void (n.a[nome] = v),
    focus: () => undefined,
  };
  return n as never;
};
const visita = (n: unknown, out: Nodo[] = []): Nodo[] => {
  if (Array.isArray(n)) n.forEach((x) => visita(x, out));
  else if (n && typeof n === 'object' && 'tag' in n) {
    out.push(n as Nodo);
    visita((n as Nodo).k, out);
  }
  return out;
};
const testi = (n: unknown): string[] =>
  visita(n).flatMap((x) => [x.a.text as string | undefined, ...(Array.isArray(x.k) ? x.k : [x.k]).filter((y) => typeof y === 'string')]).filter((t): t is string => typeof t === 'string');
const tutto = (n: unknown): string => JSON.stringify(n);
const flush = () => new Promise((r) => setTimeout(r, 0));

type Azione = { testo: string; pri?: boolean; fn?: () => void };
type Modale = { titolo: string; corpo: unknown; azioni: Azione[] };

/** Ambiente finto con le funzioni reali di FAT_PAGAMENTI. `risposta` decide cosa risponde ogni chiamata a chiama. */
function crea(opz: { permessi?: string[]; risposta?: (m: string, p: string, b?: unknown) => Promise<unknown>; rotta?: { sez: string; sub: string } } = {}) {
  const log: string[] = [];
  const chiamate: { metodo: string; path: string; body: unknown }[] = [];
  const modali: Modale[] = [];
  const valori: Record<string, string> = {};
  const hash: string[] = [];
  const amb = {
    E,
    I: (n: string) => ({ tag: 'icona', a: { n }, k: null }),
    tag: (t: string, tono?: string) => ({ tag: 'tag', a: { text: t, tono }, k: [] }),
    kv: (r: ([string, unknown] | null)[]) => E('dl', null, r.flatMap((x) => (x ? [E('dt', { text: x[0] }), E('dd', null, x[1])] : []))),
    btn: (testo: string, fn: () => void, cls?: string) => ({ tag: 'btn', a: { text: testo, cls, fn }, k: [] }),
    campo: (t: string, c: unknown) => ({ tag: 'campo', a: { text: t }, k: [c] }),
    inp: (id: string, v: string, tipo: string, extra?: Record<string, unknown>) => ((valori[id] ??= v ?? ''), { tag: 'input', a: { id, value: v, type: tipo, ...extra }, k: [] }),
    sel: (id: string, opz2: [string, string][], corrente: string) => ((valori[id] ??= corrente), { tag: 'select', a: { id }, k: opz2 }),
    val: (id: string) => valori[id] ?? '',
    $: () => null,
    $$: () => [],
    euro2: (v: number) => `€ ${v.toFixed(2)}`,
    enc: encodeURIComponent,
    puo: (n: string) => (opz.permessi ?? []).includes(n),
    modale: (titolo: string, corpo: unknown, azioni: Azione[]) => void modali.push({ titolo, corpo, azioni }),
    chiudiModale: () => log.push('chiudi'),
    avviso: (m: string) => log.push(`avviso ${m}`),
    fallita: (e: { message: string }) => log.push(`fallita ${e.message}`),
    carica: () => log.push('carica'),
    chiama: (metodo: string, path: string, body?: unknown) => {
      chiamate.push({ metodo, path, body });
      return (opz.risposta ?? (() => Promise.resolve({})))(metodo, path, body);
    },
    rotta: () => opz.rotta ?? { sez: 'fatture', sub: '' },
    history: { replaceState: (_a: unknown, _b: string, h: string) => hash.push(h) },
    location: { hash: '' },
    dettaglioDocumento: (ref: string) => log.push(`dettaglio ${ref}`),
    window: {},
  };
  const f = new Function(
    ...Object.keys(amb),
    `${FAT_PAGAMENTI}\nreturn {fat_giorno,fat_oggi,fat_chi,fat_errore,fat_segnaPagata,fat_togliPagata,fat_impostaScadenza,fat_storico,fat_blocco,fat_hash,fat_ricarica,fat_tagPagamento,FAT_PAGST,FAT_PAGAMENTO_OPZ,FAT_ERRORI};`,
  )(...Object.values(amb)) as Record<string, (...a: never[]) => unknown> & { FAT_PAGST: Record<string, string[]>; FAT_PAGAMENTO_OPZ: string[][]; FAT_ERRORI: Record<string, string> };
  return { f, log, chiamate, modali, valori, hash, amb };
}
const errore = (stato: number, codice: string | undefined, messaggio = 'messaggio del servizio') => Object.assign(new Error(messaggio), { status: stato, dati: codice ? { codice } : {} });
const FATTURA = { ref: 'dashboard|abc|fattura', tipo: 'fattura', numero: 7, anno: 2026, stato: 'creato', totale: '150.50', data_pagamento: null, scadenza: null, metodo_pagamento: null, stato_pagamento: 'da_pagare', pagamenti: [] };
const PAGATA = { ...FATTURA, stato_pagamento: 'pagata', data_pagamento: '2026-03-05', metodo_pagamento: 'bonifico', scadenza: '2026-03-31' };
const ora = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const domani = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 36 * 3600_000));

describe('regole del portale per il nuovo pezzo', () => {
  it('niente innerHTML, stili in linea, backtick, ${, nomi di attività, host o dati di esempio', () => {
    for (const parte of [FAT_PAGAMENTI, FATTURE]) {
      expect(parte).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|style=|style:|setAttribute\(['"]style/);
      expect(parte).not.toMatch(/heyciar|serrandasu|gazzolaelia|example\.org|Rossi/i);
      expect(parte).not.toContain('`');
      expect(parte).not.toContain('${');
      expect(parte).not.toMatch(/https?:\/\/[a-z]/i);
    }
    expect(S.split('innerHTML').length - 1).toBe(1);
    expect(S.match(/style:\s*['"]/g)?.length).toBe(2);
  });

  it('funzioni e variabili di FAT_PAGAMENTI hanno il prefisso fat_ (o FAT_); i nuovi pezzi di fatture.ts pure', () => {
    for (const m of FAT_PAGAMENTI.matchAll(/^function ([A-Za-z0-9_]+)\(/gm)) expect(m[1], m[1]).toMatch(/^fat_/);
    for (const m of FAT_PAGAMENTI.matchAll(/^var ([A-Za-z0-9_]+)=/gm)) expect(m[1], m[1]).toMatch(/^(fat_|FAT_)/);
    for (const nome of ['fat_cellaPagamento', 'fat_collegata']) expect(FATTURE).toContain(`function ${nome}(`);
  });

  it('viene dopo FATTURE e prima dell’avvio; sorgenti senza i vecchi testi', () => {
    expect(S.indexOf('var FAT_PAGST=')).toBeGreaterThan(S.indexOf('function fatture('));
    expect(S.indexOf('var FAT_PAGST=')).toBeLessThan(S.indexOf('function avvia('));
    expect(FATTURE).not.toContain('sola lettura');
  });

  it('ogni chiamata a chiama è chiusa da un catch (la finestra comune ha il suo)', () => {
    expect(FAT_PAGAMENTI.split('chiama(').length - 1).toBe(4);
    expect(FAT_PAGAMENTI).toContain('.catch(function(e)');
    expect(FAT_PAGAMENTI).toMatch(/else fallita\(e\)/);
  });
});

describe('elenco: parametri, filtro e colonna Pagamento', () => {
  it('parametriFatture passa pagamento, scadenza_da e scadenza_a', () => {
    const f = { q: 'x', pagamento: 'da_pagare,scaduta', scadenza_da: '2026-01-01', scadenza_a: '2026-01-31' };
    const parametri = new Function('S', 'bz', `${blocco('parametriFatture')}\nreturn parametriFatture;`)({ f }, () => undefined) as () => Record<string, unknown>;
    expect(parametri()).toMatchObject({ pagamento: 'da_pagare,scaduta', scadenza_da: '2026-01-01', scadenza_a: '2026-01-31', ordine: 'recenti' });
  });

  it('il chip Pagamento ha le quattro opzioni e scrive S.f.pagamento (la chiave che imposta la home)', () => {
    const t = crea();
    expect(t.f.FAT_PAGAMENTO_OPZ).toEqual([['da_pagare', 'Da incassare'], ['scaduta', 'Scadute'], ['pagata', 'Pagate'], ['da_pagare,scaduta', 'Non pagate']]);
    expect(blocco('fatture')).toContain("fchip('Pagamento',FAT_PAGAMENTO_OPZ,f.pagamento,function(v){f.pagamento=v;rifai();})");
    expect(blocco('fatture')).toContain("'Stato','Pagamento'");
  });

  it('gli stati hanno etichetta e colore: pagata verde, scaduta rosso, da incassare ambra', () => {
    const t = crea();
    expect(t.f.FAT_PAGST).toEqual({ pagata: ['Pagata', 'verde'], scaduta: ['Scaduta', 'rosso'], da_pagare: ['Da incassare', 'ambra'] });
    expect(t.f.fat_tagPagamento('pagata' as never)).toMatchObject({ a: { text: 'Pagata', tono: 'verde' } });
    expect(t.f.fat_tagPagamento(null as never)).toBeNull(); // proforme e annullate: niente tag
  });

  it('la cella Pagamento mostra il tag e la scadenza (o la data di incasso se pagata), formattata senza fusi', () => {
    const amb = { E, tag: (t: string, tono: string) => ({ tag: 'tag', a: { text: t, tono }, k: [] }), fat_tagPagamento: (s: string) => (s ? { tag: 'tag', a: { text: s }, k: [] } : null), fat_giorno: (s: string) => s.split('-').reverse().join('/') };
    const cella = new Function(...Object.keys(amb), `${blocco('fat_cellaPagamento')}\nreturn fat_cellaPagamento;`)(...Object.values(amb)) as (x: unknown) => unknown;
    expect(testi(cella({ stato_pagamento: 'scaduta', scadenza: '2026-02-05' }))).toContain('scade il 05/02/2026');
    expect(testi(cella({ stato_pagamento: 'pagata', data_pagamento: '2026-03-05', scadenza: '2026-02-05' }))).toContain('il 05/03/2026');
    expect(cella({ stato_pagamento: null })).toBeNull();
    expect(blocco('fatture')).toContain("'Stato','Pagamento'");
  });

  it('il punto d’aggancio per U-F2 c’è: azioni della pagina in un array', () => {
    expect(blocco('fatture')).toMatch(/var azioniPagina=\[btn\('Esporta'/);
    expect(blocco('fatture')).toContain("pagina('Fatturazione',azioniPagina,");
  });
});

describe('date AAAA-MM-GG', () => {
  const { f } = crea();
  it('si formattano con split/reverse, senza Date', () => {
    expect(f.fat_giorno('2026-03-05' as never)).toBe('05/03/2026');
    expect(f.fat_giorno('2026-12-31' as never)).toBe('31/12/2026');
    for (const strano of [null, undefined, '', '2026-3-5', '2026-03-05T00:00:00Z', 'ciao']) expect(f.fat_giorno(strano as never), String(strano)).toBe('-');
    expect(blocco('fat_giorno')).not.toContain('new Date');
  });
  it('fat_oggi è la data di Roma', () => {
    expect(f.fat_oggi()).toBe(ora());
  });
});

describe('Segna pagata', () => {
  it('la finestra mostra l’importo in sola lettura, data predefinita oggi non oltre oggi, e metodo bonifico/contanti/altro', () => {
    const t = crea({ permessi: ['fatturePagamenti'] });
    t.f.fat_segnaPagata(FATTURA as never);
    const m = t.modali[0]!;
    expect(m.titolo).toContain('Fattura 7/2026');
    const campi = visita(m.corpo);
    const data = campi.find((n) => n.a.id === 'fat-pag-data')!;
    expect(data.a).toMatchObject({ type: 'date', value: ora(), max: ora() });
    expect(campi.find((n) => n.a.id === 'fat-pag-metodo')!.k).toEqual([['bonifico', 'Bonifico'], ['contanti', 'Contanti'], ['altro', 'Altro']]);
    expect(testi(m.corpo).join('|')).toContain('€ 150.50');
    expect(campi.some((n) => n.tag === 'input' && String(n.a.id).includes('importo'))).toBe(false); // niente campo importo
    expect(m.azioni.map((a) => a.testo)).toEqual(['Annulla', 'Segna pagata']);
    expect(t.chiamate).toEqual([]);
  });

  it('data futura bloccata: nessuna richiesta e messaggio dentro la finestra', () => {
    const t = crea();
    t.f.fat_segnaPagata(FATTURA as never);
    t.valori['fat-pag-data'] = domani();
    t.modali[0]!.azioni[1]!.fn!();
    expect(t.chiamate).toEqual([]);
    const area = visita(t.modali[0]!.corpo).find((n) => n.a.role === 'alert')!;
    expect(testi(area).join('|')).toContain('non può essere futura');
    expect(t.log).toEqual([]);
  });

  it('data mancante: nessuna richiesta', () => {
    const t = crea();
    t.f.fat_segnaPagata(FATTURA as never);
    t.valori['fat-pag-data'] = '';
    t.modali[0]!.azioni[1]!.fn!();
    expect(t.chiamate).toEqual([]);
    expect(testi(visita(t.modali[0]!.corpo).find((n) => n.a.role === 'alert')).join('|')).toContain('Scegli la data');
  });

  it('manda solo data e metodo (l’importo lo mette il servizio), poi chiude, avvisa e ricarica riaprendo il documento', async () => {
    const t = crea();
    t.f.fat_segnaPagata(FATTURA as never);
    t.valori['fat-pag-data'] = '2026-03-05';
    t.valori['fat-pag-metodo'] = 'contanti';
    t.modali[0]!.azioni[1]!.fn!();
    await flush();
    expect(t.chiamate).toEqual([{ metodo: 'POST', path: '/documenti/dashboard%7Cabc%7Cfattura/pagamento', body: { data: '2026-03-05', metodo: 'contanti' } }]);
    expect(t.log).toEqual(['chiudi', 'avviso Fattura segnata come pagata', 'carica']);
    expect(t.hash).toEqual(['#/fatture/dashboard%7Cabc%7Cfattura']); // l'indirizzo porta il documento, così carica() lo riapre
  });

  it('un secondo clic mentre la richiesta è in corso non ne manda un’altra', async () => {
    let sblocca: (v: unknown) => void = () => undefined;
    const t = crea({ risposta: () => new Promise((r) => (sblocca = r)) });
    t.f.fat_segnaPagata(FATTURA as never);
    const ok = t.modali[0]!.azioni[1]!.fn!;
    ok();
    ok();
    ok();
    expect(t.chiamate).toHaveLength(1);
    sblocca({});
    await flush();
    expect(t.log.filter((l) => l === 'carica')).toHaveLength(1);
  });

  it('i pulsanti della finestra si spengono durante la richiesta', () => {
    expect(blocco('fat_modale')).toContain('fat_occupato(true)');
    expect(blocco('fat_occupato')).toContain('b.disabled=on');
  });
});

describe('errori dentro la finestra', () => {
  const casi: [number, string, RegExp][] = [
    [409, 'gia_pagata', /già pagata/],
    [400, 'data_futura', /non può essere futura/],
    [400, 'data_non_valida', /non è valida/],
    [400, 'importo_diverso_dal_totale', /non coincide con il totale/],
    [409, 'documento_annullato', /annullato/],
    [400, 'non_fattura', /solo le fatture/],
    [409, 'non_pagata', /non risulta pagata/],
  ];
  for (const [stato, codice, atteso] of casi) {
    it(`${stato} ${codice}: testo in italiano nell’area alert, la finestra resta aperta, niente fallita né ricarica`, async () => {
      const t = crea({ risposta: () => Promise.reject(errore(stato, codice, 'testo grezzo del servizio')) });
      t.f.fat_segnaPagata(FATTURA as never);
      t.valori['fat-pag-data'] = '2026-03-05';
      t.modali[0]!.azioni[1]!.fn!();
      await flush();
      const area = visita(t.modali[0]!.corpo).find((n) => n.a.role === 'alert')!;
      const tt = testi(area).join('|');
      expect(tt).toMatch(atteso);
      expect(tt).not.toContain('testo grezzo');
      expect(t.log).toEqual([]);
    });
  }

  it('un 400 senza codice mostra il messaggio del servizio', async () => {
    const t = crea({ risposta: () => Promise.reject(errore(400, undefined, 'richiesta non valida')) });
    t.f.fat_segnaPagata(FATTURA as never);
    t.valori['fat-pag-data'] = '2026-03-05';
    t.modali[0]!.azioni[1]!.fn!();
    await flush();
    expect(testi(visita(t.modali[0]!.corpo).find((n) => n.a.role === 'alert')).join('|')).toContain('richiesta non valida');
  });

  it('dopo un errore si può riprovare (il blocco del doppio clic si toglie)', async () => {
    const t = crea({ risposta: () => Promise.reject(errore(409, 'gia_pagata')) });
    t.f.fat_segnaPagata(FATTURA as never);
    t.valori['fat-pag-data'] = '2026-03-05';
    t.modali[0]!.azioni[1]!.fn!();
    await flush();
    t.modali[0]!.azioni[1]!.fn!();
    await flush();
    expect(t.chiamate).toHaveLength(2);
  });

  it('401 con rifai_login, 503 ed errori di rete vanno a fallita (nessun testo nella finestra)', async () => {
    for (const e of [Object.assign(new Error('Conferma di nuovo l’accesso'), { status: 401, dati: { rifai_login: true } }), errore(503, 'migrazione_006_mancante', 'migrazione 006 non applicata'), Object.assign(new Error('rete'), { status: 500 })]) {
      const t = crea({ risposta: () => Promise.reject(e) });
      t.f.fat_togliPagata(PAGATA as never);
      t.modali[0]!.azioni[1]!.fn!();
      await flush();
      expect(t.log).toEqual([`fallita ${e.message}`]);
      expect(testi(visita(t.modali[0]!.corpo).find((n) => n.a.role === 'alert')).join('')).toBe('');
    }
  });
});

describe('Togli pagata', () => {
  it('chiede conferma: la DELETE parte solo dal pulsante principale, e il testo dice che lo storico resta', async () => {
    const t = crea();
    t.f.fat_togliPagata(PAGATA as never);
    expect(t.chiamate).toEqual([]);
    const m = t.modali[0]!;
    expect(m.titolo).toMatch(/Togliere lo stato pagata/);
    expect(m.azioni.map((a) => a.testo)).toEqual(['Annulla', 'Togli lo stato pagata']);
    expect(m.azioni[0]!.fn).toBeUndefined();
    const tt = testi(m.corpo).join('|');
    expect(tt).toMatch(/storico dei pagamenti resta/);
    expect(tt).toContain('05/03/2026');
    expect(tt).toContain('Bonifico');
    m.azioni[1]!.fn!();
    await flush();
    expect(t.chiamate).toEqual([{ metodo: 'DELETE', path: '/documenti/dashboard%7Cabc%7Cfattura/pagamento', body: undefined }]);
    expect(t.log).toEqual(['chiudi', 'avviso Stato pagata tolto', 'carica']);
  });
});

describe('Imposta scadenza', () => {
  it('salva una data; senza data chiede di sceglierla; “Rimuovi scadenza” c’è solo se esiste e manda null', async () => {
    const t = crea();
    t.f.fat_impostaScadenza(FATTURA as never);
    expect(t.modali[0]!.azioni.map((a) => a.testo)).toEqual(['Annulla', 'Salva scadenza']);
    t.valori['fat-scad-data'] = '';
    t.modali[0]!.azioni[1]!.fn!();
    expect(t.chiamate).toEqual([]);
    expect(testi(visita(t.modali[0]!.corpo).find((n) => n.a.role === 'alert')).join('|')).toContain('Rimuovi scadenza');
    t.valori['fat-scad-data'] = '2026-04-30';
    t.modali[0]!.azioni[1]!.fn!();
    await flush();
    expect(t.chiamate).toEqual([{ metodo: 'PATCH', path: '/documenti/dashboard%7Cabc%7Cfattura/scadenza', body: { scadenza: '2026-04-30' } }]);

    const u = crea();
    u.f.fat_impostaScadenza({ ...FATTURA, scadenza: '2026-02-05' } as never);
    expect(u.modali[0]!.azioni.map((a) => a.testo)).toEqual(['Annulla', 'Rimuovi scadenza', 'Salva scadenza']);
    u.modali[0]!.azioni[1]!.fn!();
    await flush();
    expect(u.chiamate[0]).toMatchObject({ metodo: 'PATCH', body: { scadenza: null } });
    expect(u.log).toEqual(['chiudi', 'avviso Scadenza rimossa', 'carica']);
  });
});

describe('blocco Pagamento nel dettaglio', () => {
  const bottoni = (n: unknown) => visita(n).filter((x) => x.tag === 'btn').map((x) => x.a.text);
  it('fattura non pagata: stato, scadenza e “Segna pagata” + “Imposta scadenza”', () => {
    const t = crea({ permessi: ['fatturePagamenti'] });
    const b = t.f.fat_blocco({ ...FATTURA, scadenza: '2026-02-05' } as never);
    const tt = testi(b).join('|');
    expect(tt).toContain('Pagamento');
    expect(tt).toContain('05/02/2026');
    expect(tutto(b)).toContain('Da incassare');
    expect(bottoni(b)).toEqual(['Segna pagata', 'Imposta scadenza']);
  });
  it('fattura pagata: pagata il, metodo e “Togli pagata”', () => {
    const t = crea({ permessi: ['fatturePagamenti'] });
    const b = t.f.fat_blocco(PAGATA as never);
    const tt = testi(b).join('|');
    expect(tt).toContain('05/03/2026');
    expect(tt).toContain('Bonifico');
    expect(bottoni(b)).toEqual(['Togli pagata', 'Imposta scadenza']);
  });
  it('senza il permesso fatturePagamenti nessuna azione', () => {
    const t = crea({ permessi: [] });
    expect(bottoni(t.f.fat_blocco(FATTURA as never))).toEqual([]);
    expect(bottoni(t.f.fat_blocco(PAGATA as never))).toEqual([]);
  });
  it('fattura annullata: nessuna azione, anche con il permesso; proforma: nessun blocco', () => {
    const t = crea({ permessi: ['fatturePagamenti'] });
    const b = t.f.fat_blocco({ ...FATTURA, stato: 'annullato', stato_pagamento: null } as never);
    expect(bottoni(b)).toEqual([]);
    expect(testi(b).join('|')).toContain('annullato');
    expect(t.f.fat_blocco({ ...FATTURA, tipo: 'proforma', stato_pagamento: null } as never)).toBeNull();
  });
});

describe('storico dei pagamenti: mai il sub grezzo', () => {
  it('registrato_da diventa Stripe, GoCardless o Utente', () => {
    const t = crea();
    expect(t.f.fat_chi('servizio:stripe' as never)).toBe('Stripe');
    expect(t.f.fat_chi('servizio:gocardless' as never)).toBe('GoCardless');
    for (const sub of ['3f9c2a10-aaaa-bbbb-cccc-1234567890ab', 'utente@esempio.test', '', null, 'servizio:altro']) expect(t.f.fat_chi(sub as never)).toBe('Utente');
  });
  it('la tabella mostra data, metodo, chi e importo; il sub non compare in nessun nodo', () => {
    const t = crea({ permessi: ['fatturePagamenti'] });
    const sub = '3f9c2a10-aaaa-bbbb-cccc-1234567890ab';
    const righe = [
      { importo: '150.50', data: '2026-03-05', metodo: 'bonifico', registrato_da: sub },
      { importo: '150.50', data: '2026-03-06', metodo: 'stripe', registrato_da: 'servizio:stripe' },
      { importo: '150.50', data: '2026-03-07', metodo: 'gocardless', registrato_da: 'servizio:gocardless' },
    ];
    const blocchi = t.f.fat_blocco({ ...PAGATA, pagamenti: righe } as never);
    const tt = testi(blocchi);
    for (const atteso of ['05/03/2026', '06/03/2026', '07/03/2026', 'Utente', 'Stripe', 'GoCardless', 'Bonifico']) expect(tt, atteso).toContain(atteso);
    expect(tutto(blocchi)).not.toContain(sub);
    expect(tutto(blocchi)).not.toContain('servizio:');
    expect(testi(t.f.fat_storico([] as never)).join('')).toContain('Nessun pagamento registrato');
  });
});

describe('dettaglio: link alla fattura collegata, indirizzo e chiusura', () => {
  it('una proforma convertita mostra “Convertita in fattura N/AAAA” che apre quel dettaglio (senza cambiare pagina)', () => {
    const amb = { E, enc: encodeURIComponent, dettaglioDocumento: (r: string) => (aperti.push(r), Promise.resolve()) };
    const aperti: string[] = [];
    const collegata = new Function(...Object.keys(amb), `${blocco('fat_collegata')}\nreturn fat_collegata;`)(...Object.values(amb)) as (x: unknown) => [string, Nodo] | null;
    expect(collegata(null)).toBeNull();
    const r = collegata({ ref: 'dashboard|conv:5|fattura', numero: 12, anno: 2026 })!;
    expect(r[0]).toBe('Fattura');
    expect(r[1].a.text).toBe('Convertita in fattura 12/2026');
    expect(r[1].a.href).toBe('#/fatture/dashboard%7Cconv%3A5%7Cfattura');
    let fermato = false;
    (r[1].a.on as { click: (e: { preventDefault: () => void }) => void }).click({ preventDefault: () => (fermato = true) });
    expect(fermato).toBe(true);
    expect(aperti).toEqual(['dashboard|conv:5|fattura']);
  });

  it('dettaglioDocumento usa il link, il blocco pagamento, l’indirizzo e l’osservatore di chiusura', () => {
    const b = blocco('dettaglioDocumento');
    for (const parte of ['fat_collegata(d.fattura_collegata)', 'fat_blocco(d)', 'fat_hash(d.ref)', 'fat_osservaChiusura()', 'fat_tagPagamento(d.stato_pagamento)']) expect(b, parte).toContain(parte);
    expect(b).toContain('.catch(function(e)');
    expect(b).toContain('fallita(e)');
  });

  it('l’indirizzo si aggiorna con replaceState (nessun hashchange) e solo nella sezione Fatturazione', () => {
    const t = crea();
    t.f.fat_hash('dashboard|abc|fattura' as never);
    expect(t.hash).toEqual(['#/fatture/dashboard%7Cabc%7Cfattura']);
    const altro = crea({ rotta: { sez: 'ticket', sub: '' } });
    altro.f.fat_hash('x' as never);
    expect(altro.hash).toEqual([]);
    expect(blocco('fat_hash')).not.toContain('location.hash=');
  });

  it('chiudendo il pannello l’indirizzo torna a #/fatture (altrimenti un filtro lo riaprirebbe)', () => {
    const b = blocco('fat_osservaChiusura');
    expect(b).toContain('MutationObserver');
    expect(b).toContain("attributeFilter:['hidden']");
    expect(b).toContain("history.replaceState(null,'','#/fatture')");
  });

  it('carica() non chiude il pannello su #/fatture/<rif>: lo lascia e fatture() lo riapre aggiornato', () => {
    const carica = S.slice(S.indexOf('function carica('), S.indexOf('function piedePagina'));
    expect(carica).toContain("if(!(R.sez==='fatture'&&R.sub))chiudiDrawer();");
    expect(blocco('fatture')).toContain('if(R.sub)dettaglioDocumento(R.sub);');
  });
});

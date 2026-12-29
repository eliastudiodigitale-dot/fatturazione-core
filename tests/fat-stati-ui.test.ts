// Fatturazione, pillole Tipo e Stato (#196, #197): la pagina gira su un DOM finto, senza browser.
import { describe, expect, it } from 'vitest';
import { FAT_PAGAMENTI } from '../src/ui/fat-pagamenti.js';
import { VISTE_ESPANSE } from '../src/ui/espansi.js';
import { FATTURE } from '../src/ui/fatture.js';

class Nodo {
  figli: (Nodo | string)[] = [];
  attr: Record<string, unknown> = {};
  ascolti: Record<string, (e?: unknown) => void> = {};
  hidden = false;
  value = '';
  className = '';
  padre: Nodo | null = null;
  constructor(readonly tag: string) {}
  appendChild(x: Nodo | string) {
    if (x instanceof Nodo) x.padre = this;
    this.figli.push(x);
    return x;
  }
  replaceChild(nuovo: Nodo, vecchio: Nodo) {
    const i = this.figli.indexOf(vecchio);
    if (i < 0) throw new Error('nodo assente');
    this.figli[i] = nuovo;
  }
  setAttribute(n: string, v: string) {
    this.attr[n] = v;
  }
  getAttribute(n: string) {
    return this.attr[n] ?? null;
  }
  removeAttribute(n: string) {
    delete this.attr[n];
  }
  addEventListener(n: string, f: (e?: unknown) => void) {
    this.ascolti[n] = f;
  }
  set textContent(t: string) {
    this.figli = t ? [t] : [];
  }
  get textContent(): string {
    return this.figli.map((f) => (typeof f === 'string' ? f : f.textContent)).join(' ');
  }
  tutti(): Nodo[] {
    return [this, ...this.figli.flatMap((f) => (f instanceof Nodo ? f.tutti() : []))];
  }
}

type Attr = Record<string, unknown> | null | undefined;
function E(tag: string, a?: Attr, k?: unknown): Nodo {
  const n = new Nodo(tag);
  for (const [chiave, v] of Object.entries(a ?? {})) {
    if (chiave === 'on') Object.assign(n.ascolti, v);
    else if (chiave === 'text') n.textContent = String(v);
    else if (chiave === 'class') n.className = String(v);
    else if (chiave === 'value') n.value = String(v ?? '');
    else n.attr[chiave] = v;
  }
  for (const f of ([] as unknown[]).concat(k ?? [])) if (f !== null && f !== false && f !== undefined) n.appendChild(f instanceof Nodo ? f : String(f));
  return n;
}

const riga = (numero: number, gruppo: string | null) => ({ ref: `r${numero}`, tipo: 'proforma', numero, anno: 2000, gruppo, stato: 'creato', totale: '10', data_riserva: '', fonte: 'dashboard', business: 'x' });

async function monta(filtro: Record<string, unknown> = {}, esito = 'aggiornato') {
  const chiamate: { path: string; p: Record<string, unknown>; ok: (d: unknown) => void; no: (e: unknown) => void }[] = [];
  const annunci: string[] = [];
  const errori: unknown[] = [];
  const pg = E('div');
  const azioni: Nodo[] = [];
  const S = { f: { anno: '', ...filtro } as Record<string, unknown>, viste: [], tasti: null };
  const avvisi: [string, boolean | undefined][] = [];
  const punti: string[] = [];
  // L'attività scelta in alto a sinistra e il ricaricamento della pagina, come fa carica() nel portale.
  const scelta: { business?: string; pagina?: () => Promise<void> } = {};
  const amb = {
    S, E,
    S2: (tag: string, a: Attr, k?: unknown) => E(tag, a, k), tipSu: (_n: Nodo, mese: string, nome: string, v: string) => punti.push(`${mese} ${nome} ${v}`),
    T: (t: string) => t,
    I: () => E('svg'),
    api: (path: string, p: Record<string, unknown>) =>
      new Promise((ok, no) => chiamate.push({ path, p, ok, no })),
    PAG: 40, MESI_L: [], DOCST: { bozza: 'Bozza', da_pagare: 'Da pagare', pagato: 'Pagato', completo: 'Completo', annullato: 'Annullato' }, FAT_PAGAMENTO_OPZ: [],
    bz: () => scelta.business, rotta: () => ({ sez: 'fatture', sub: '' }), pagina: (_t: string, a: Nodo[]) => ((pg.figli = []), (azioni.length = 0), azioni.push(...a), pg), btn: (t: string, fn: () => void) => E('button', { text: t, on: { click: fn } }),
    kpiCard: (o: Record<string, unknown>) => E('div', { text: `${String(o.titolo)}: ${String(o.valore ?? o.valoreNum)}` }),
    fchip: (t: string) => E('button', { text: t }), chipRimovibile: (e: string, v: string) => E('button', { text: `${e}: ${v}` }),
    barraViste: () => E('span'), chiama: () => new Promise((ok) => ok({ esito })), vuoto: (t: string) => E('div', { text: t }), avviso: (t: string, e?: boolean) => avvisi.push([t, e]), annuncia: (t: string) => annunci.push(t), fallita: (e: unknown) => errori.push(e),
    euro: String, euro2: String, num: String, giorno: String, bizDoc: String, tag: (t: string) => E('span', { text: t }), adatta: (n: Nodo) => n,
    fat_tagPagamento: () => null, dettaglioDocumento: () => {}, $: () => ({ hidden: true }), document: { activeElement: null }, carica: () => void scelta.pagina!(),
  };
  const [fatture, disegnaColonne] = new Function(...Object.keys(amb), `${FAT_PAGAMENTI.slice(FAT_PAGAMENTI.indexOf('function fat_pagamento('), FAT_PAGAMENTI.indexOf('var FAT_METODO_TESTO='))}\n${FATTURE}\nreturn [fatture,disegnaColonne];`)(...Object.values(amb)) as [() => Promise<void>, (w: number, mesi: unknown[]) => Nodo];
  scelta.pagina = fatture;
  const pronta = fatture();
  const risposta = (righe: unknown[], totale = righe.length) => ({ documenti: righe, totale, somma: totale * 10, clienti_stato: 'ok' });
  chiamate[0]!.ok(risposta([riga(1, 'da_pagare'), riga(2, null)]));
  chiamate[1]!.ok({ mesi: [] });
  chiamate[2]!.ok({ viste: [] });
  await pronta;
  chiamate.length = 0;
  const pillola = (chiave: string) => pg.tutti().find((n) => n.attr['data-p'] === chiave)!;
  const righe = () => pg.tutti().find((n) => n.tag === 'tbody')!.figli.map((r) => (r as Nodo).textContent);
  const clic = (chiave: string) => pillola(chiave).ascolti.click!();
  const attesa = () => new Promise((r) => setTimeout(r, 0));
  const bottone = (testo: string) => azioni.find((b) => b.textContent === testo)!;
  return { scelta, S, pg, punti, disegnaColonne, avvisi, bottone, chiamate, annunci, errori, pillola, righe, clic, risposta, attesa };
}

describe('pillole di Fatturazione', () => {
  it('due gruppi di pillole, "Annullato" una volta sola; senza gruppo "Non verificato"', async () => {
    const t = await monta();
    const chiavi = t.pg.tutti().map((n) => n.attr['data-p']).filter(Boolean);
    expect(chiavi).toEqual(['Tipo:', 'Tipo:proforma', 'Tipo:fattura', 'Tipo:nota_credito', 'Stato:', 'Stato:bozza', 'Stato:da_pagare', 'Stato:pagato', 'Stato:completo', 'Stato:annullato']);
    expect(t.pillola('Stato:').attr['aria-pressed']).toBe('true');
    expect(t.righe()[0]).toContain('Da pagare');
    expect(t.righe()[1]).toContain('Non verificato');
    expect(t.pg.textContent).not.toMatch(/riservato|concluso-cash|\bcreato\b/i);
  });

  it('il clic chiede solo l’elenco, lascia gli stessi pulsanti, aggiorna conteggio e annuncio', async () => {
    const t = await monta();
    const prima = t.pillola('Stato:pagato');
    t.clic('Stato:pagato');
    expect(t.chiamate.map((c) => [c.path, c.p.gruppo, c.p.offset])).toEqual([['/documenti', 'pagato', 0]]);
    expect(t.pillola('Stato:pagato')).toBe(prima);
    expect(prima.attr['aria-pressed']).toBe('true');
    t.chiamate[0]!.ok(t.risposta([riga(3, 'pagato')]));
    await t.attesa();
    expect(t.righe()).toHaveLength(1);
    expect(t.pg.textContent).toContain('Documenti selezionati: 1');
    expect(t.pg.textContent).not.toContain('Importo selezionato');
    expect(t.pg.tutti().find((n) => n.className === 'kpis fat-kpis')!.figli).toHaveLength(2);
    expect(t.annunci).toEqual(['1 documento']);
  });

  it('una risposta vecchia non sovrascrive la più recente', async () => {
    const t = await monta();
    t.clic('Stato:pagato');
    t.clic('Tipo:fattura');
    t.chiamate[1]!.ok(t.risposta([riga(8, 'pagato')]));
    await t.attesa();
    t.chiamate[0]!.ok(t.risposta([riga(7, 'pagato'), riga(9, 'pagato')]));
    await t.attesa();
    expect(t.righe()).toHaveLength(1);
    expect(t.righe()[0]).toContain('8/2000');
    expect(t.annunci).toEqual(['1 documento']);
  });

  it('se la richiesta fallisce tornano il filtro e le righe di prima', async () => {
    const t = await monta();
    t.clic('Stato:bozza');
    t.chiamate[0]!.no(new Error('rete'));
    await t.attesa();
    expect(t.S.f.gruppo).toBeUndefined();
    expect(t.pillola('Stato:').attr['aria-pressed']).toBe('true');
    expect(t.righe()).toHaveLength(2);
    expect(t.errori).toHaveLength(1);
  });

  it('un filtro sui valori del DB (Oggi, viste) è visibile con i nomi dei gruppi e una pillola Stato lo toglie', async () => {
    const t = await monta({ stato: 'creato,inviato_sdi,consegnato' });
    expect(t.pg.textContent).toContain('Stato: Bozza, Da pagare, Pagato, Completo');
    expect(t.pillola('Stato:').attr['aria-pressed']).toBe('false');
    t.clic('Stato:');
    expect(t.S.f.stato).toBe('');
    expect(t.chiamate).toHaveLength(1);
    expect(t.pg.textContent).not.toContain('Stato: Bozza');
  });

  it('i filtri sui valori grezzi non mostrano il nome grezzo', async () => {
    expect((await monta({ stato: 'riservato' })).pg.textContent).toContain('Stato: Bozza');
    const t = await monta({ stato: 'cu:concluso-cash' });
    expect(t.pg.textContent).toContain('Stato: vista salvata');
    expect(t.pg.textContent).not.toContain('concluso');
  });

  it('"Aggiorna": un clic alla volta, poi ricarica elenco, Fatturato e grafico con gli stessi filtri e dice l’esito', async () => {
    for (const [esito, testo, errore] of [['aggiornato', 'Dati aggiornati da ClickUp', false], ['recente', 'ClickUp letto pochi secondi fa. Per le ultime modifiche riprova tra 30 secondi.', false], ['clickup_non_risponde', 'ClickUp non risponde: restano i dati di prima', true]] as const) {
      const t = await monta({ gruppo: 'pagato' }, esito);
      const b = t.bottone('Aggiorna');
      b.ascolti.click!();
      expect(b.attr['aria-disabled']).toBe('true');
      b.ascolti.click!();
      await t.attesa();
      expect(b.attr['aria-disabled']).toBeUndefined();
      expect(t.chiamate.map((c) => [c.path, c.p.gruppo])).toEqual([['/documenti', 'pagato'], ['/documenti-riepilogo', undefined]]);
      expect(t.avvisi).toEqual([[testo, errore]]);
      // Un clic su una pillola nel frattempo non lascia vecchi Fatturato e grafico, e non li ricarica da sé.
      t.clic('Tipo:fattura');
      t.chiamate[1]!.ok({ mesi: [{ mese: '01', tipo: 'fattura', n: 2, totale: '300' }] });
      t.chiamate[2]!.ok(t.risposta([riga(4, 'pagato')]));
      await t.attesa();
      expect(t.chiamate).toHaveLength(3);
      expect(t.pg.textContent).toContain(`Fatturato ${new Date().getFullYear()}: 300`);
      expect(t.pg.textContent).toContain('Documenti selezionati: 1');
      expect(t.punti).toEqual([]);
    }
  });

  it('i vecchi valori di pagamento delle viste salvate valgono "da incassare"', async () => {
    for (const v of ['scaduta', 'da_pagare,scaduta']) expect((await monta({ pagamento: v })).S.f.pagamento).toBe('da_pagare');
  });

  it('"Aggiorna" dopo "Carica altri" rilegge le righe già caricate, non solo la prima pagina', async () => {
    const t = await monta();
    t.S.f.offset = 40;
    t.S.f.righe = Array.from({ length: 250 }, (_x, i) => riga(i, 'pagato'));
    t.bottone('Aggiorna').ascolti.click!();
    await t.attesa();
    expect([t.chiamate[0]!.p.limite, t.chiamate[0]!.p.offset]).toEqual([200, 0]);
    t.chiamate[0]!.ok(t.risposta(Array.from({ length: 200 }, (_x, i) => riga(i, 'pagato')), 260));
    await t.attesa();
    const seconda = t.chiamate.filter((c) => c.path === '/documenti')[1]!;
    expect([seconda.p.limite, seconda.p.offset]).toEqual([50, 200]);
    seconda.ok(t.risposta(Array.from({ length: 50 }, (_x, i) => riga(200 + i, 'pagato')), 260));
    await t.attesa();
    expect(t.righe()).toHaveLength(250);
  });

  it('il grafico per mese segue il Fatturato: fatture meno note di credito, mai proforme (#204)', async () => {
    const t = await monta();
    expect(t.pg.textContent).toContain(`Fatturato per mese, ${new Date().getFullYear()}`);
    expect(t.pg.textContent).not.toContain('Importi per mese');
    t.disegnaColonne(720, [
      { mese: '01', tipo: 'fattura', n: 1, totale: '300' },
      { mese: '01', tipo: 'nota_credito', n: 1, totale: '100' },
      { mese: '01', tipo: 'proforma', n: 1, totale: '999' },
      { mese: '02', tipo: 'proforma', n: 1, totale: '50' },
    ]);
    expect(t.punti.slice(0, 2)).toEqual(['Gen Fatturato 200', 'Feb Fatturato 0']);
  });

  it('"Tutti" su Anno resta su tutti gli anni', () => {
    expect(FATTURE).toContain("fchip('Anno',anni,f.anno,function(v){f.anno=v;rifai();})");
  });
});

describe('pillole a scelta multipla e Origine (#212)', () => {
  const premute = (t: Awaited<ReturnType<typeof monta>>, legenda: string) =>
    t.pg.tutti().filter((n) => String(n.attr['data-p']).startsWith(`${legenda}:`) && n.attr['aria-pressed'] === 'true').map((n) => String(n.attr['data-p']).split(':')[1]);
  const ultima = (t: Awaited<ReturnType<typeof monta>>) => t.chiamate.at(-1)!.p;

  it('ogni pillola si accende e si spegne da sola; nessuna o tutte = "Tutti", senza parametro', async () => {
    const t = await monta();
    t.clic('Tipo:fattura');
    t.clic('Tipo:proforma');
    expect([ultima(t).tipo, premute(t, 'Tipo')]).toEqual(['proforma,fattura', ['proforma', 'fattura']]);
    t.clic('Tipo:fattura');
    expect([ultima(t).tipo, premute(t, 'Tipo')]).toEqual(['proforma', ['proforma']]);
    t.clic('Tipo:proforma');
    expect([ultima(t).tipo, premute(t, 'Tipo')]).toEqual(['', ['']]);
    t.clic('Tipo:fattura');
    t.clic('Tipo:');
    expect([ultima(t).tipo, premute(t, 'Tipo')]).toEqual(['', ['']]);
    for (const k of ['proforma', 'fattura', 'nota_credito']) t.clic(`Tipo:${k}`);
    expect([ultima(t).tipo, t.S.f.tipo, premute(t, 'Tipo')]).toEqual(['', '', ['']]);
    for (const k of ['bozza', 'da_pagare', 'pagato', 'completo', 'annullato']) t.clic(`Stato:${k}`);
    expect([ultima(t).gruppo, t.S.f.gruppo, premute(t, 'Stato')]).toEqual(['', '', ['']]);
    const prima = t.chiamate.length;
    t.clic('Stato:');
    expect(t.chiamate).toHaveLength(prima);
  });

  it('tutto tranne le annullate: chiede anche le righe "Non verificato", senza una pillola in più', async () => {
    const t = await monta();
    for (const k of ['completo', 'bozza', 'pagato']) t.clic(`Stato:${k}`);
    expect(ultima(t).gruppo).toBe('bozza,pagato,completo');
    t.clic('Stato:da_pagare');
    expect(ultima(t).gruppo).toBe('bozza,da_pagare,pagato,completo,non_verificato');
    expect(t.S.f.gruppo).toBe('bozza,da_pagare,pagato,completo');
    expect(premute(t, 'Stato')).toEqual(['bozza', 'da_pagare', 'pagato', 'completo']);
    expect(t.pg.tutti().filter((n) => String(n.attr['data-p']).startsWith('Stato:'))).toHaveLength(6);
    // Quattro accese con "Annullato" tra loro: solo i gruppi scelti.
    t.clic('Stato:annullato');
    expect(ultima(t).gruppo).toBe('');
    for (const k of ['bozza', 'da_pagare', 'pagato', 'annullato']) t.clic(`Stato:${k}`);
    expect(ultima(t).gruppo).toBe('bozza,da_pagare,pagato,annullato');
  });

  it('un filtro arrivato da un collegamento (tipo singolo, stato grezzo) accende la pillola giusta', async () => {
    const t = await monta({ tipo: 'fattura' });
    expect(premute(t, 'Tipo')).toEqual(['fattura']);
    t.clic('Tipo:proforma');
    expect(ultima(t).tipo).toBe('proforma,fattura');
    const oggi = await monta({ tipo: 'proforma', stato: 'creato,inviato_sdi,consegnato' });
    expect([premute(oggi, 'Tipo'), premute(oggi, 'Stato')]).toEqual([['proforma'], []]);
    oggi.clic('Stato:pagato');
    expect([ultima(oggi).gruppo, ultima(oggi).stato, ultima(oggi).tipo]).toEqual(['pagato', '', 'proforma']);
  });

  it('Origine: tre voci, le viste vecchie diventano ClickUp e una sola funzione dà l’etichetta', async () => {
    for (const v of ['dashboard', 'n8n', 'storico', 'clickup']) expect((await monta({ fonte: v })).S.f.fonte).toBe('clickup');
    for (const v of ['stripe', 'gocardless']) expect((await monta({ fonte: v })).S.f.fonte).toBe(v);
    expect(FATTURE).toContain("var FAT_ORIGINI=[['stripe','Stripe'],['gocardless','GoCardless'],['clickup','ClickUp']];");
    expect(FATTURE).toContain("fchip('Origine',FAT_ORIGINI,f.fonte,");
    const t = await monta();
    expect(t.righe()[0]).toContain('ClickUp');
    expect(t.righe()[0]).not.toContain('dashboard');
    expect(FATTURE).toContain('tag(fat_nomeOrigine(d.fonte))');
    expect(VISTE_ESPANSE).toContain('tag(fat_nomeOrigine(x.fonte))');
  });
});

describe('numeri doppi in elenco (#194)', () => {
  const soloCu = { tipo: 'proforma', numero: 2, anno: 2000, gruppo: 'bozza', totale: null, data_riserva: null, business: null, numero_doppio: true, url: 'https://app.clickup.com/t/b', cliente: 'Cliente Finto' };
  const conClickUp = async (righe: unknown[], extra: Record<string, unknown>) => {
    const t = await monta();
    t.clic('Stato:bozza');
    t.chiamate[0]!.ok({ ...t.risposta(righe), ...extra });
    await t.attesa();
    return t;
  };

  it('riga solo ClickUp in testa con etichetta e collegamento; da sola non dice "Nessun documento"', async () => {
    const t = await conClickUp([{ ...riga(2, 'da_pagare'), numero_doppio: true }], { solo_clickup: [soloCu] });
    expect(t.righe()).toHaveLength(2);
    expect(t.righe()[0]).toMatch(/Proforma 2\/2000.*Numero doppio.*Cliente Finto.*Apri in ClickUp.*Bozza/);
    expect(t.righe()[1]).toContain('Numero doppio');
    const solo = await conClickUp([], { solo_clickup: [soloCu] });
    expect(solo.righe()).toHaveLength(1);
    expect(solo.pg.textContent).not.toContain('Nessun documento');
  });
});

describe('"Carica altri" e ricarica della pagina', () => {
  const uno = (n: number) => riga(n, 'pagato');
  /** Carica due pagine con "Carica altri" (45 righe su 45), come farebbe l'utente. */
  const dueViste = async () => {
    const t = await monta();
    const servi = async (righe: unknown[], totale: number) => {
      const [docs, riepilogo, viste] = t.chiamate.splice(0);
      docs!.ok(t.risposta(righe, totale));
      riepilogo!.ok({ mesi: [] });
      viste!.ok({ viste: [] });
      await t.attesa();
      return docs!.p;
    };
    t.scelta.pagina!();
    await servi([uno(1), uno(2)], 3);
    t.pg.tutti().find((n) => n.tag === 'button' && n.textContent.startsWith('Carica altri'))!.ascolti.click!();
    const seconda = await servi([uno(3)], 3);
    expect(seconda.offset).toBe(2);
    expect(t.righe()).toHaveLength(3);
    return { t, servi };
  };

  it('al cambio di attività si riparte dalla prima pagina: le righe di prima non restano', async () => {
    const { t, servi } = await dueViste();
    t.scelta.business = 'altra';
    t.scelta.pagina!();
    const p = await servi([uno(7)], 1);
    expect([p.business, p.offset]).toEqual(['altra', 0]);
    expect(t.righe()).toHaveLength(1);
    expect(t.righe()[0]).toContain('7/2000');
  });

  it('anche tornando nella sezione o dopo una Modifica: nessuna riga ripetuta', async () => {
    const { t, servi } = await dueViste();
    t.scelta.pagina!();
    const p = await servi([uno(1), uno(2)], 3);
    expect(p.offset).toBe(0);
    expect(t.righe()).toHaveLength(2);
  });
});

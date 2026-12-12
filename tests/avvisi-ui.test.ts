// Centro avvisi, interfaccia (#101, #102): campanella, voce di menu, pagina Avvisi. Prove sullo script del portale senza browser e senza jsdom: le funzioni vere
// si estraggono dal sorgente e girano su un DOM finto minimo; fetch è finto, quindi si vedono le richieste reali (metodo, percorso, corpo).
import { describe, expect, it } from 'vitest';
import { _perTest, paginaDashboard } from '../src/dashboard-ui.js';
import { AVVISI } from '../src/ui/avvisi.js';

const S_ = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S_.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S_.slice(i, S_.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S_.slice(i, S_.indexOf('\n}\n', i) + 2);
};
const NOMI = [...AVVISI.matchAll(/^function ((?:av_[a-z_]+)|avvisiPagina)\(/gm)].map((m) => m[1]!);
const VAR = [...AVVISI.matchAll(/^var (AV_GRAVITA|AV_PAG|av_st)=.*$/gm)].map((m) => m[0]).join('\n');

// ------------------------------------------------------------------ DOM finto
type Ev = { key?: string; preventDefault: () => void };
class Testo {
  nodeType = 3;
  parentNode: Nodo | null = null;
  constructor(public testo: string) {}
  get textContent(): string {
    return this.testo;
  }
}
let attivo: Nodo | null = null;
class Nodo {
  nodeType = 1;
  parentNode: Nodo | null = null;
  figli: (Nodo | Testo)[] = [];
  attrs = new Map<string, string>();
  ascolti: Record<string, ((ev: Ev) => void)[]> = {};
  disabled = false;
  constructor(public tagName: string) {}
  get textContent(): string {
    return this.figli.map((f) => f.textContent).join('');
  }
  set textContent(s: string) {
    this.figli.forEach((f) => (f.parentNode = null));
    this.figli = [];
    if (s !== '') this.appendChild(new Testo(String(s)));
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(s: string) {
    this.attrs.set('class', s);
  }
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  get nextSibling(): Nodo | null {
    const f = this.parentNode?.figli ?? [];
    return (f[f.indexOf(this) + 1] as Nodo | undefined) ?? null;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  appendChild<T extends Nodo | Testo>(n: T): T {
    if (n.parentNode) n.parentNode.removeChild(n);
    n.parentNode = this;
    this.figli.push(n);
    return n;
  }
  removeChild(n: Nodo | Testo): void {
    this.figli = this.figli.filter((f) => f !== n);
    n.parentNode = null;
  }
  replaceChild(nuovo: Nodo, vecchio: Nodo): void {
    if (nuovo.parentNode) nuovo.parentNode.removeChild(nuovo);
    this.figli = this.figli.map((f) => (f === vecchio ? nuovo : f));
    nuovo.parentNode = this;
    vecchio.parentNode = null;
  }
  contains(n: Nodo | null): boolean {
    return n === this || this.figli.some((f) => f instanceof Nodo && f.contains(n));
  }
  querySelector(sel: string): Nodo | null {
    const classe = sel.startsWith('.') ? sel.slice(1) : null;
    return tutti(this, (n) => n !== this && (classe ? n.className.split(' ').includes(classe) : n.tagName === sel))[0] ?? null;
  }
  addEventListener(t: string, f: (ev: Ev) => void): void {
    (this.ascolti[t] ??= []).push(f);
  }
  dispatch(t: string, ev: Partial<Ev> = {}): void {
    for (const f of this.ascolti[t] ?? []) f({ preventDefault: () => undefined, ...ev });
  }
  focus(): void {
    attivo = this;
  }
}
const documento = {
  createElement: (t: string) => new Nodo(t),
  createTextNode: (s: string) => new Testo(s),
  get activeElement() {
    return attivo;
  },
};
const tutti = (r: Nodo, p: (n: Nodo) => boolean): Nodo[] => {
  const out: Nodo[] = [];
  const giro = (n: Nodo) => {
    if (p(n)) out.push(n);
    for (const f of n.figli) if (f instanceof Nodo) giro(f);
  };
  giro(r);
  return out;
};
const bottoni = (r: Nodo, testo: string) => tutti(r, (n) => n.tagName === 'button' && n.textContent.trim() === testo);
const bottone = (r: Nodo, testo: string): Nodo => {
  const b = bottoni(r, testo);
  expect(b, `pulsante «${testo}»`).toHaveLength(1);
  return b[0]!;
};
const flush = () => new Promise((ok) => setTimeout(ok, 0));

// ------------------------------------------------------------------ ambiente
interface VoceAvviso {
  id: number;
  creato_il: string;
  ultimo_il: string;
  gravita: 'critico' | 'errore' | 'normale';
  codice: string;
  titolo: string;
  testo: string;
  business: string | null;
  ripetizioni: number;
  letto: boolean;
  letto_il: string | null;
  letto_da: string | null;
  soluzione: { dove: string; passi: string[]; comando?: string } | null;
}
const voce = (id: number, o: Partial<VoceAvviso> = {}): VoceAvviso => ({
  id, creato_il: '2026-12-12T08:00:00Z', ultimo_il: '2026-12-12T08:00:00Z', gravita: 'errore', codice: 'stripe_valuta_non_eur', titolo: `Titolo ${id}`, testo: `Testo ${id}`,
  business: null, ripetizioni: 1, letto: false, letto_il: null, letto_da: null, soluzione: null, ...o,
});
const COMANDO = 'cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/verifica.sh';
const ELENCO = [
  voce(1, { gravita: 'critico', codice: 'avvio_bloccato', titolo: 'Avvio bloccato', testo: 'Avvio bloccato. causa: x', soluzione: { dove: 'Mac', passi: ['Primo passo', 'Secondo passo'], comando: COMANDO } }),
  voce(2, { ripetizioni: 3 }),
  voce(3, { gravita: 'normale', letto: true, letto_il: '2026-12-12T09:00:00Z', letto_da: 'sub-1' }),
];

interface Richiesta {
  metodo: string;
  url: string;
  corpo?: unknown;
}
const monta = (o: { permessi?: Record<string, boolean>; elenco?: VoceAvviso[]; conteggio?: { non_letti: number; critici: number } } = {}) => {
  const richieste: Richiesta[] = [];
  const toast: string[] = [];
  const annunci: { testo: string; urgente: boolean }[] = [];
  const copiati: string[] = [];
  const vai: string[] = [];
  const stato = { elenco: o.elenco ?? ELENCO, conteggio: o.conteggio ?? { non_letti: 2, critici: 1 }, menu: 0, fallisce503: false };
  const fetch = (url: string, init: { method: string; body?: string }) => {
    const r: Richiesta = { metodo: init.method, url, corpo: init.body ? JSON.parse(init.body) : undefined };
    richieste.push(r);
    let status = 200;
    let corpo: unknown = {};
    if (init.method === 'GET' && url.startsWith('/dashboard/api/avvisi/conteggio')) corpo = { ...stato.conteggio, disponibile: true };
    else if (init.method === 'GET') {
      if (stato.fallisce503) {
        status = 503;
        corpo = { errore: 'Gli avvisi non sono ancora disponibili: la migrazione 008 non è stata applicata.' };
      } else {
        const q = new URL(url, 'http://x').searchParams;
        const g = q.get('gravita');
        const st = q.get('stato');
        const v = stato.elenco.filter((x) => (!g || x.gravita === g) && (st === 'non_letti' ? !x.letto : st === 'letti' ? x.letto : true));
        corpo = { totale: v.length, limite: 30, offset: 0, id_massimo: Math.max(0, ...stato.elenco.map((x) => x.id)), voci: v };
      }
    } else if (/\/avvisi\/\d+\/letto$/.test(url)) {
      const id = Number(/avvisi\/(\d+)\/letto/.exec(url)![1]);
      stato.elenco = stato.elenco.map((x) => (x.id === id ? { ...x, letto: true } : x));
      const nl = stato.elenco.filter((x) => !x.letto);
      stato.conteggio = { non_letti: nl.length, critici: nl.filter((x) => x.gravita === 'critico').length };
      corpo = { aggiornati: 1 };
    } else if (url.endsWith('/avvisi/letti')) {
      const n = stato.elenco.filter((x) => !x.letto).length;
      stato.elenco = stato.elenco.map((x) => ({ ...x, letto: true }));
      stato.conteggio = { non_letti: 0, critici: 0 };
      corpo = { aggiornati: n };
    }
    const copia: unknown = JSON.parse(JSON.stringify(corpo));
    return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(copia) });
  };
  const barra = new Nodo('header');
  let radice = new Nodo('div');
  const S = { me: { permessi: { avvisi: true, ...o.permessi } }, badge: {} as Record<string, number>, avvisi: undefined as { non_letti: number; critici: number } | undefined, oggiVivo: false };
  const amb = {
    document: documento,
    fetch,
    window: {},
    location: { href: '', hash: '#/avvisi' },
    navigator: { clipboard: { writeText: (t: string) => (copiati.push(t), Promise.resolve()) } },
    NOMI_ICONE: {},
    S,
    I: (n: string) => new Nodo('svg-' + n),
    num: (v: number) => String(v),
    puo: (n: string) => Boolean((S.me.permessi as Record<string, boolean>)[n]),
    $: (sel: string) => (sel.startsWith('#') ? tutti(barra, (n) => n.getAttribute('id') === sel.slice(1))[0] ?? tutti(radice, (n) => n.getAttribute('id') === sel.slice(1))[0] ?? null : null),
    $$: (sel: string, r: Nodo) => tutti(r, (n) => n.tagName === sel),
    rotta: () => ({ sez: 'avvisi', sub: '', id: '', par: '', qs: Object.fromEntries(new URL(amb.location.hash.replace('#/avvisi', 'http://x/p'), 'http://x').searchParams) }),
    pagina: (titolo: string) => {
      radice = new Nodo('div');
      radice.appendChild(new Nodo('h1')).textContent = titolo;
      return radice;
    },
    annuncia: (testo: string, urgente: boolean) => void annunci.push({ testo, urgente: Boolean(urgente) }),
    avviso: (m: string) => void toast.push(m),
    menu: () => void stato.menu++,
    vai: (p: string) => void vai.push(p),
    aggiornaBadge: () => undefined,
    segnaScaduta: () => undefined,
    sessioneScaduta: () => false,
    riautentica: () => undefined,
  };
  const base = ['T', 'add', 'E', 'enc', 'qs', 'chiama', 'api', 'btn', 'tag', 'vuoto', 'data', 'fallita'];
  const f = new Function(...Object.keys(amb), `'use strict';${base.map(blocco).join('\n')}\n${VAR}\n${NOMI.map(blocco).join('\n')}\nreturn {${NOMI.map((n) => `${n}:${n}`).join(',')},av_st:av_st};`)(...Object.values(amb)) as Record<string, (...a: unknown[]) => unknown> & { av_st: { gravita: string; stato: string } };
  return { f, S, barra, richieste, toast, annunci, copiati, vai, stato, amb, radice: () => radice };
};

describe('campanella e conteggio', () => {
  it('etichetta accessibile: sempre il numero dei non letti e dei critici, mai solo un colore', () => {
    const { f } = monta();
    const e = f.av_etichetta as (c?: { non_letti: number; critici: number }) => string;
    expect(e(undefined)).toBe('Avvisi: nessun avviso non letto');
    expect(e({ non_letti: 0, critici: 0 })).toBe('Avvisi: nessun avviso non letto');
    expect(e({ non_letti: 1, critici: 0 })).toBe('Avvisi: 1 non letto');
    expect(e({ non_letti: 5, critici: 1 })).toBe('Avvisi: 5 non letti, di cui 1 critico');
    expect(e({ non_letti: 5, critici: 2 })).toBe('Avvisi: 5 non letti, di cui 2 critici');
  });

  it('la campanella c’è solo per chi ha il permesso; è un pulsante con aria-label, il badge è nascosto a zero e mostra 99+ oltre 99', () => {
    const senza = monta({ permessi: { avvisi: false } });
    expect((senza.f.av_campanella as () => Nodo | null)()).toBeNull();
    const t = monta();
    const b = (t.f.av_campanella as () => Nodo)();
    t.barra.appendChild(b);
    expect(b.tagName).toBe('button');
    expect(b.getAttribute('type')).toBe('button');
    expect(b.getAttribute('aria-label')).toBe('Avvisi: nessun avviso non letto');
    const n = tutti(b, (x) => x.getAttribute('id') === 'av-camp-n')[0]!;
    expect(n.hidden).toBe(true);
    expect(n.getAttribute('aria-hidden')).toBe('true'); // il numero è già nell'aria-label
    t.S.avvisi = { non_letti: 3, critici: 1 };
    (t.f.av_campanella_aggiorna as () => void)();
    expect(b.getAttribute('aria-label')).toBe('Avvisi: 3 non letti, di cui 1 critico');
    expect(n.textContent).toBe('3');
    expect(n.hidden).toBe(false);
    expect(b.className).toContain('crit');
    t.S.avvisi = { non_letti: 120, critici: 0 };
    (t.f.av_campanella_aggiorna as () => void)();
    expect(n.textContent).toBe('99+');
    expect(b.className).not.toContain('crit');
    b.dispatch('click');
    expect(t.vai).toEqual(['avvisi?stato=non_letti']);
  });

  it('av_conteggio: GET del conteggio; la prima lettura non annuncia; nuovi non letti = annuncio; nuovi critici = allarme; stesso numero = silenzio', async () => {
    const t = monta({ conteggio: { non_letti: 2, critici: 0 } });
    t.barra.appendChild((t.f.av_campanella as () => Nodo)());
    const conta = t.f.av_conteggio as () => Promise<void>;
    await conta();
    expect(t.richieste).toEqual([{ metodo: 'GET', url: '/dashboard/api/avvisi/conteggio', corpo: undefined }]);
    expect(t.annunci).toEqual([]);
    expect(t.S.badge.avvisi).toBe(2);
    t.stato.conteggio = { non_letti: 2, critici: 0 };
    await conta();
    expect(t.annunci).toEqual([]);
    t.stato.conteggio = { non_letti: 4, critici: 0 };
    await conta();
    expect(t.annunci).toEqual([{ testo: 'Nuovi avvisi: 2. Non letti: 4', urgente: false }]);
    t.stato.conteggio = { non_letti: 5, critici: 1 };
    await conta();
    expect(t.annunci[1]).toEqual({ testo: 'Nuovo avviso critico. Avvisi non letti: 5', urgente: true });
    t.stato.conteggio = { non_letti: 1, critici: 0 }; // letti: nessun annuncio
    await conta();
    expect(t.annunci).toHaveLength(2);
    expect(t.S.badge.avvisi).toBe(1);
  });

  it('senza permesso non fa nessuna richiesta', async () => {
    const t = monta({ permessi: { avvisi: false } });
    await (t.f.av_conteggio as () => Promise<void>)();
    expect(t.richieste).toEqual([]);
  });
});

describe('pagina Avvisi', () => {
  it('senza permesso: «Non disponibile per il tuo ruolo», nessuna richiesta', async () => {
    const t = monta({ permessi: { avvisi: false } });
    await (t.f.avvisiPagina as () => Promise<void>)();
    expect(t.radice().textContent).toContain('Non disponibile per il tuo ruolo');
    expect(t.richieste).toEqual([]);
  });

  it('elenca gli avvisi con la gravità scritta a parole, «Non letto» sui nuovi e la ripetizione', async () => {
    const t = monta();
    await (t.f.avvisiPagina as () => Promise<void>)();
    expect(t.richieste[0]).toEqual({ metodo: 'GET', url: '/dashboard/api/avvisi?limite=30&offset=0', corpo: undefined });
    const righe = tutti(t.radice(), (n) => n.tagName === 'li' && n.className.startsWith('av-voce'));
    expect(righe).toHaveLength(3);
    expect(righe[0]!.textContent).toContain('Critico');
    expect(righe[0]!.textContent).toContain('Non letto');
    expect(righe[1]!.textContent).toContain('Errore');
    expect(righe[1]!.textContent).toContain('ripetuto 3 volte');
    expect(righe[2]!.textContent).toContain('Normale');
    expect(righe[2]!.textContent).not.toContain('Non letto');
    expect(righe[2]!.className).not.toContain('nl');
    expect(tutti(t.radice(), (n) => n.tagName === 'ul')[0]!.getAttribute('aria-label')).toBe('Elenco degli avvisi');
    expect(t.radice().textContent).toContain('Mostrati 3 di 3');
  });

  it('filtri a chip: pulsanti con aria-pressed; scegliere la gravità fa una GET filtrata, annuncia il risultato e compare «Azzera filtri»', async () => {
    const t = monta();
    await (t.f.avvisiPagina as () => Promise<void>)();
    const radice = t.radice();
    expect(tutti(radice, (n) => n.getAttribute('aria-pressed') !== null).map((n) => `${n.textContent}:${n.getAttribute('aria-pressed')}`)).toEqual([
      'Tutte:true', 'Critici:false', 'Errori:false', 'Normali:false', 'Tutti:true', 'Non letti:false', 'Letti:false',
    ]);
    expect(bottoni(radice, 'Azzera filtri')).toHaveLength(0);
    bottone(radice, 'Critici').dispatch('click');
    await flush();
    expect(t.richieste.at(-1)!.url).toBe('/dashboard/api/avvisi?gravita=critico&limite=30&offset=0');
    expect(bottone(t.radice(), 'Critici').getAttribute('aria-pressed')).toBe('true');
    expect(bottone(t.radice(), 'Tutte').getAttribute('aria-pressed')).toBe('false');
    expect(tutti(t.radice(), (n) => n.className.startsWith('av-voce'))).toHaveLength(1);
    expect(t.annunci.at(-1)!.testo).toBe('Mostrati 1 di 1');
    bottone(t.radice(), 'Non letti').dispatch('click');
    await flush();
    expect(t.richieste.at(-1)!.url).toBe('/dashboard/api/avvisi?gravita=critico&stato=non_letti&limite=30&offset=0');
    bottone(t.radice(), 'Azzera filtri').dispatch('click');
    await flush();
    expect(t.richieste.at(-1)!.url).toBe('/dashboard/api/avvisi?limite=30&offset=0');
    expect(bottoni(t.radice(), 'Azzera filtri')).toHaveLength(0);
    expect(tutti(t.radice(), (n) => n.className.startsWith('av-voce'))).toHaveLength(3);
  });

  it('nessun risultato: messaggio vuoto che dice se è colpa dei filtri', async () => {
    const t = monta({ elenco: [] });
    await (t.f.avvisiPagina as () => Promise<void>)();
    expect(t.radice().textContent).toContain('Nessun avviso');
    bottone(t.radice(), 'Critici').dispatch('click');
    await flush();
    expect(t.radice().textContent).toContain('Nessun avviso con questi filtri');
  });

  it('dettaglio: i passi in elenco numerato, il comando completo in evidenza e «Copia il comando» che lo copia', async () => {
    const t = monta();
    await (t.f.avvisiPagina as () => Promise<void>)();
    const riga = tutti(t.radice(), (n) => n.className.startsWith('av-voce'))[0]!;
    const det = bottone(riga, 'Dettagli');
    const corpo = tutti(riga, (n) => n.className === 'av-corpo')[0]!;
    expect(corpo.hidden).toBe(true);
    expect(det.getAttribute('aria-expanded')).toBe('false');
    expect(det.getAttribute('aria-controls')).toBe(corpo.getAttribute('id'));
    det.dispatch('click');
    expect(corpo.hidden).toBe(false);
    expect(det.getAttribute('aria-expanded')).toBe('true');
    expect(corpo.textContent).toContain('Come risolvere (dove: Mac)');
    expect(tutti(corpo, (n) => n.tagName === 'ol')[0]!.figli.map((x) => x.textContent)).toEqual(['Primo passo', 'Secondo passo']);
    expect(tutti(corpo, (n) => n.tagName === 'code')[0]!.textContent).toBe(COMANDO);
    bottone(corpo, 'Copia il comando').dispatch('click');
    await flush();
    expect(t.copiati).toEqual([COMANDO]);
    expect(t.toast).toContain('Comando copiato');
    // un avviso senza soluzione lo dice a parole
    const r2 = tutti(t.radice(), (n) => n.className.startsWith('av-voce'))[1]!;
    bottone(r2, 'Dettagli').dispatch('click');
    expect(r2.textContent).toContain('Nessuna azione prevista');
  });

  it('segna come letto: POST sull’avviso, riga aggiornata sul posto, conteggio riletto, menu ridisegnato, fuoco sul pulsante della riga', async () => {
    const t = monta();
    t.barra.appendChild((t.f.av_campanella as () => Nodo)());
    await (t.f.avvisiPagina as () => Promise<void>)();
    const riga = tutti(t.radice(), (n) => n.className.startsWith('av-voce'))[1]!;
    bottone(riga, 'Segna come letto').dispatch('click');
    await flush();
    await flush();
    expect(t.richieste.some((r) => r.metodo === 'POST' && r.url === '/dashboard/api/avvisi/2/letto' && JSON.stringify(r.corpo) === '{}')).toBe(true);
    expect(t.richieste.at(-1)!.url).toBe('/dashboard/api/avvisi/conteggio');
    expect(t.stato.menu).toBeGreaterThan(0);
    const aggiornata = tutti(t.radice(), (n) => n.className.startsWith('av-voce'))[1]!;
    expect(aggiornata.textContent).not.toContain('Non letto');
    expect(bottoni(aggiornata, 'Segna come letto')).toHaveLength(0);
    expect(t.annunci.at(-1)!.testo).toBe('Avviso segnato come letto');
    expect(attivo && aggiornata.contains(attivo)).toBe(true);
  });

  it('con il filtro «non letti» la riga letta sparisce e il fuoco passa alla riga dopo', async () => {
    const t = monta();
    await (t.f.avvisiPagina as () => Promise<void>)();
    bottone(t.radice(), 'Non letti').dispatch('click');
    await flush();
    const righe = tutti(t.radice(), (n) => n.className.startsWith('av-voce'));
    expect(righe).toHaveLength(2);
    attivo = bottone(righe[0]!, 'Segna come letto');
    bottone(righe[0]!, 'Segna come letto').dispatch('click');
    await flush();
    await flush();
    const dopo = tutti(t.radice(), (n) => n.className.startsWith('av-voce'));
    expect(dopo).toHaveLength(1);
    expect(attivo && dopo[0]!.contains(attivo)).toBe(true);
  });

  it('«Segna tutti come letti»: POST su /avvisi/letti con il numero nel testo, poi elenco riletto e annuncio', async () => {
    const t = monta();
    await (t.f.avvisiPagina as () => Promise<void>)();
    t.S.avvisi = { non_letti: 2, critici: 1 };
    (t.f.av_aggiorna_testata as (c: unknown) => void)({ n: new Nodo('span'), piu: new Nodo('div'), piuBt: new Nodo('button'), tutti: new Nodo('button') });
    const tutto = tutti(t.radice(), (n) => n.tagName === 'button' && n.textContent.startsWith('Segna tutti'))[0]!;
    tutto.dispatch('click');
    await flush();
    await flush();
    await flush();
    const post = t.richieste.filter((r) => r.metodo === 'POST' && r.url === '/dashboard/api/avvisi/letti');
    expect(post).toHaveLength(1);
    // la pagina rimanda l'id piu' alto che conosceva: gli avvisi arrivati dopo non vengono segnati letti
    expect(post[0]!.corpo).toEqual({ fino_a_id: Math.max(...ELENCO.map((x) => x.id)) });
    expect(t.annunci.at(-1)!.testo).toBe('2 avvisi segnati come letti');
    expect(tutti(t.radice(), (n) => n.className.startsWith('av-voce') && n.className.includes('nl'))).toHaveLength(0);
  });

  it('migrazione 008 mancante (503): messaggio chiaro, non un errore generico', async () => {
    const t = monta();
    t.stato.fallisce503 = true;
    await (t.f.avvisiPagina as () => Promise<void>)();
    expect(t.radice().textContent).toContain('Avvisi non ancora disponibili');
    expect(t.radice().textContent).toContain('migrazione 008');
  });
});

describe('collegamento nel portale', () => {
  const nucleo = S_;
  it('la campanella sta nella barra dopo lo spazio flessibile e prima della ricerca; è aggiornata da aggiornaBadge e non ridisegna la barra', () => {
    const barra = blocco('disegnaBarra');
    const iSp = barra.indexOf("class:'sp'");
    const iCamp = barra.indexOf('av_campanella()');
    const iCmd = barra.indexOf("class:'cmd'");
    expect(iSp).toBeGreaterThan(0);
    expect(iCamp).toBeGreaterThan(iSp);
    expect(iCmd).toBeGreaterThan(iCamp);
    expect(blocco('aggiornaBadge')).toContain("puo('avvisi')");
    expect(blocco('aggiornaBadge')).toContain('av_conteggio(');
    expect(blocco('av_conteggio')).not.toContain('disegnaBarra');
    expect(nucleo.match(/disegnaBarra\(\)/g)!.length).toBe(2); // la definizione e l'unica chiamata di avvia()
  });

  it('voce «Avvisi» in Gestione con badge e permesso; rotta della pagina; ricerca comandi; aggiornamento al ritorno sulla scheda', () => {
    expect(nucleo).toContain("{id:'avvisi',nome:'Avvisi',ic:'campana',perm:'avvisi',badge:'avvisi'}");
    expect(nucleo.indexOf("{sec:'Gestione'}")).toBeLessThan(nucleo.indexOf("{id:'avvisi'"));
    expect(nucleo).toContain("else if(R.sez==='avvisi')f=avvisiPagina");
    expect(nucleo).toContain("c.push(['Vai a','Avvisi'");
    expect(AVVISI).toContain("addEventListener('visibilitychange'");
    expect(AVVISI).toContain('aggiornaBadge()');
  });

  it('la pagina completa ha le regioni per i lettori di schermo; lo script non usa backtick né "${" e usa solo l’icona campana già presente', () => {
    const html = paginaDashboard('NONCE');
    expect(html).toContain('id="annuncio"');
    expect(html).toContain('id="allarme"');
    expect(AVVISI).not.toMatch(/\$\{/);
    expect(AVVISI).not.toContain('`');
    expect(AVVISI).not.toMatch(/innerHTML|style=/);
    expect(_perTest.CSS).toContain('.av-camp');
    expect(_perTest.CSS).toContain('.av-voce');
  });
});

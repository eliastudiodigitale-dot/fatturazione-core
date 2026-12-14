// Flusso proforme P1 e P2 (#103, #105), interfaccia: voce di menu con il numero in attesa, pagina #/proforme con la tabella, Anteprima attiva (finestra con un
// iframe sandbox), Approva e Rifiuta presenti ma disattivati. Prove sullo script del portale senza browser e senza jsdom: le funzioni vere si estraggono dal sorgente e girano su un DOM finto minimo; fetch è finto.
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { PROFORME } from '../src/ui/proforme.js';

const S_ = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S_.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S_.slice(i, S_.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S_.slice(i, S_.indexOf('\n}\n', i) + 2);
};
const NOMI = [...PROFORME.matchAll(/^function ((?:pf_[a-z_]+)|proformePagina)\(/gm)].map((m) => m[1]!);
const VAR = [...PROFORME.matchAll(/^var (PF_[A-Z]+)=.*$/gm)].map((m) => m[0]).join('\n');

// ------------------------------------------------------------------ DOM finto
class Testo {
  nodeType = 3;
  parentNode: Nodo | null = null;
  constructor(public testo: string) {}
  get textContent(): string {
    return this.testo;
  }
}
class Nodo {
  nodeType = 1;
  parentNode: Nodo | null = null;
  figli: (Nodo | Testo)[] = [];
  attrs = new Map<string, string>();
  ascolti: Record<string, (() => void)[]> = {};
  classi: string[] = [];
  classList = { add: (c: string) => void this.classi.push(c) };
  constructor(public tagName: string) {}
  get textContent(): string {
    return this.figli.map((f) => f.textContent).join(' ').replace(/\s+/g, ' ').trim();
  }
  set textContent(s: string) {
    this.figli = [];
    if (s !== '') this.appendChild(new Testo(String(s)));
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(s: string) {
    this.attrs.set('class', s);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  has(k: string): boolean {
    return this.attrs.has(k);
  }
  appendChild<T extends Nodo | Testo>(n: T): T {
    n.parentNode = this;
    this.figli.push(n);
    return n;
  }
  addEventListener(t: string, f: () => void): void {
    (this.ascolti[t] ??= []).push(f);
  }
}
const documento = { createElement: (t: string) => new Nodo(t), createTextNode: (s: string) => new Testo(s) };
const tutti = (r: Nodo, p: (n: Nodo) => boolean): Nodo[] => {
  const out: Nodo[] = [];
  const giro = (n: Nodo) => {
    if (p(n)) out.push(n);
    for (const f of n.figli) if (f instanceof Nodo) giro(f);
  };
  giro(r);
  return out;
};
const perTag = (r: Nodo, tag: string) => tutti(r, (n) => n.tagName === tag);
const flush = () => new Promise((ok) => setTimeout(ok, 0));

// ------------------------------------------------------------------ ambiente
interface Riga {
  numero: string;
  task_id: string;
  progetto: string;
  cliente: string | null;
  totale: number;
  attivita: string;
  attivita_nome: string | null;
  richiesta_il: string | null;
  problemi: string[];
}
const riga = (numero: string, o: Partial<Riga> = {}): Riga => ({ numero, task_id: `t-${numero}`, progetto: `Progetto ${numero}`, cliente: `Cliente ${numero}`, totale: 970, attivita: '90158195857', attivita_nome: 'visual', richiesta_il: '2026-12-10T09:00:00.000Z', problemi: [], ...o });
const BASE = { attivo: true, configurato: true, vecchio: false, liste: [{ attivita: '90158195857', lista: '901517931489', stato: 'ok', campi_mancanti: [], campi_ambigui: [], campi_incerti: [], business: 'ok', trovate: 2 }] };

function monta(o: { permessi?: Record<string, boolean>; risposta?: unknown; status?: number; conteggio?: unknown } = {}) {
  const richieste: string[] = [];
  const annunci: string[] = [];
  const finestre: { titolo: string; corpo: Nodo; azioni: { testo: string; fn?: () => void }[] }[] = [];
  const dialogo = new Nodo('div');
  const stato = { risposta: o.risposta, conteggio: o.conteggio, status: o.status ?? 200, menu: 0, carica: 0 };
  const fetch = (url: string) => {
    richieste.push(url);
    const corpo = url.includes('/conteggio') ? stato.conteggio : stato.risposta;
    return Promise.resolve({ ok: stato.status < 300, status: stato.status, json: () => Promise.resolve(JSON.parse(JSON.stringify(corpo ?? {}))) });
  };
  let radice = new Nodo('div');
  const S = { me: { permessi: { proforme: true, ...o.permessi } }, badge: {} as Record<string, number>, oggiVivo: false };
  const ef = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
  const amb = {
    document: documento,
    fetch,
    window: {},
    S,
    puo: (n: string) => Boolean((S.me.permessi as Record<string, boolean>)[n]),
    I: (n: string) => new Nodo('svg-' + n),
    euro2: (v: number) => ef.format(v),
    puntoBiz: (n: string | null) => (n ? new Nodo('i') : null),
    pagina: (titolo: string) => {
      radice = new Nodo('div');
      radice.appendChild(new Nodo('h1')).textContent = titolo;
      return radice;
    },
    annuncia: (t: string) => void annunci.push(t),
    menu: () => void stato.menu++,
    carica: () => void stato.carica++,
    segnaScaduta: () => undefined,
    modale: (titolo: string, corpo: Nodo, azioni: { testo: string; fn?: () => void }[]) => void finestre.push({ titolo, corpo, azioni }),
    $: (sel: string) => (sel === '#modale .sc2' ? dialogo : null),
  };
  const base = ['T', 'add', 'E', 'enc', 'qs', 'chiama', 'api', 'btn', 'tag', 'vuoto'];
  const f = new Function(...Object.keys(amb), `'use strict';${base.map(blocco).join('\n')}\n${VAR}\n${NOMI.map(blocco).join('\n')}\nreturn {${NOMI.map((n) => `${n}:${n}`).join(',')}};`)(...Object.values(amb)) as Record<string, (...a: unknown[]) => unknown>;
  return { f, S, richieste, annunci, stato, finestre, dialogo, radice: () => radice };
}

describe('sorgente', () => {
  it('regole del portale: niente backtick né ${ (è String.raw), niente stili in linea, niente memoria nel browser (#65), DOM solo con E/T', () => {
    expect(PROFORME).not.toMatch(/`/);
    expect(PROFORME).not.toContain('${');
    expect(PROFORME).not.toMatch(/style\s*[=:]\s*['"]/);
    expect(PROFORME).not.toMatch(/localStorage|sessionStorage|indexedDB|innerHTML|insertAdjacentHTML/);
  });
  it('è nello script del portale: voce di menu per il solo permesso proforme (con badge), rotta, titolo, comando della palette e badge ogni minuto', () => {
    expect(S_).toContain("{id:'proforme',nome:'Proforme da approvare',ic:'documento',perm:'proforme',badge:'proforme'}");
    expect(S_).toContain("proforme:'Proforme da approvare'");
    expect(S_).toContain("else if(R.sez==='proforme')f=proformePagina;");
    expect(S_).toContain("if(puo('proforme'))p.push(pf_conteggio(opz));");
    expect(S_).toContain("vai('proforme')");
    // la voce sta subito dopo Fatturazione
    expect(S_.indexOf("{id:'proforme'")).toBeGreaterThan(S_.indexOf("{id:'fatture'"));
    expect(S_.indexOf("{id:'proforme'")).toBeLessThan(S_.indexOf("{sec:'Gestione'}"));
  });
  it('il percorso dell’avviso Telegram (#/proforme) è una rotta vera: sez = proforme', () => {
    expect(S_).toMatch(/function rotta\(\)/);
    expect('#/proforme'.replace(/^#\/?/, '').split('/')[0]).toBe('proforme');
  });
});

describe('badge del menu', () => {
  it('etichetta singolare e plurale', () => {
    const { f } = monta();
    expect(f.pf_etichetta!(1)).toBe('1 proforma da approvare');
    expect(f.pf_etichetta!(3)).toBe('3 proforme da approvare');
  });
  it('legge il conteggio solo con il permesso; spento o non configurato = zero; annuncia solo quando sale; un errore non cambia il numero', async () => {
    const senza = monta({ permessi: { proforme: false } });
    await senza.f.pf_conteggio!();
    expect(senza.richieste).toEqual([]);

    const t = monta({ conteggio: { attivo: true, configurato: true, da_approvare: 2, vecchio: false } });
    await t.f.pf_conteggio!();
    expect(t.richieste).toEqual(['/dashboard/api/proforme/da-approvare/conteggio']);
    expect(t.S.badge.proforme).toBe(2);
    expect(t.annunci).toEqual([]); // la prima lettura non annuncia
    t.stato.conteggio = { attivo: true, configurato: true, da_approvare: 3 };
    await t.f.pf_conteggio!();
    expect(t.annunci).toEqual(['Nuove proforme da approvare. In attesa: 3']);
    t.stato.conteggio = { attivo: true, configurato: true, da_approvare: 1 };
    await t.f.pf_conteggio!();
    expect(t.annunci).toHaveLength(1); // scende: nessun annuncio
    t.stato.status = 502;
    await t.f.pf_conteggio!();
    expect(t.S.badge.proforme).toBe(1);

    const spento = monta({ conteggio: { attivo: false, configurato: false, da_approvare: 0 } });
    spento.S.badge.proforme = 4;
    await spento.f.pf_conteggio!();
    expect(spento.S.badge.proforme).toBe(0);
  });
});

describe('pagina Proforme da approvare', () => {
  it('tabella accessibile: caption, intestazioni di colonna, B#, progetto, cliente, totale, attività, problemi scritti a parole', async () => {
    const t = monta({ risposta: { ...BASE, totale: 2, proforme: [riga('B1'), riga('B2', { cliente: null, totale: 0, problemi: ['email_mancante', 'totale_zero', 'business_non_riconosciuto'] })] } });
    await t.f.proformePagina!();
    const r = t.radice();
    expect(t.richieste).toEqual(['/dashboard/api/proforme/da-approvare']);
    expect(perTag(r, 'h1')[0]!.textContent).toBe('Proforme da approvare');
    const tab = perTag(r, 'table')[0]!;
    expect(perTag(tab, 'caption')[0]!.textContent).toBe('Proforme da approvare');
    const th = perTag(tab, 'th');
    expect(th.map((x) => x.textContent)).toEqual(['N.', 'Progetto', 'Cliente', 'Totale', 'Attività', 'Problemi', 'Azioni']);
    expect(th.every((x) => x.getAttribute('scope') === 'col')).toBe(true);
    const righe = perTag(perTag(tab, 'tbody')[0]!, 'tr');
    expect(righe).toHaveLength(2);
    const [a, b] = righe.map((x) => perTag(x, 'td').map((c) => c.textContent));
    expect(a!.slice(0, 5)).toEqual(['B1', 'Progetto B1', 'Cliente B1', '970,00 €', 'visual']);
    expect(a![5]).toBe('Nessuno');
    expect(b![2]).toBe('non letto da ClickUp');
    expect(b![5]).toBe('Email mancante Totale zero Business non riconosciuto');
    expect(t.stato.menu).toBe(1);
    expect(t.S.badge.proforme).toBe(2);
    expect(t.annunci).toEqual(['2 proforme da approvare']);
    // Riepilogo: numero e totale.
    expect(r.textContent).toContain('2 proforme da approvare');
    expect(r.textContent).toContain('Totale 970,00 €');
  });

  it('Anteprima è attiva e accessibile; Approva e Rifiuta restano disattivati, spiegano il perché e non fanno nessuna richiesta', async () => {
    const t = monta({ risposta: { ...BASE, totale: 1, proforme: [riga('B1')] } });
    await t.f.proformePagina!();
    const bt = perTag(t.radice(), 'button').filter((b) => ['Anteprima', 'Approva', 'Rifiuta'].includes(b.textContent));
    expect(bt.map((b) => b.textContent)).toEqual(['Anteprima', 'Approva', 'Rifiuta']);
    for (const b of bt) {
      expect(b.getAttribute('type')).toBe('button');
      expect(b.getAttribute('aria-label')).toBe(`${b.textContent} proforma B1`);
    }
    const [ant, ...fermi] = bt;
    expect(ant!.has('disabled')).toBe(false);
    expect(ant!.getAttribute('aria-haspopup')).toBe('dialog');
    expect(ant!.ascolti.click).toHaveLength(1);
    for (const b of fermi) {
      expect(b.has('disabled')).toBe(true);
      expect(b.getAttribute('aria-describedby')).toBe('pf-nota');
      expect(b.ascolti.click).toBeUndefined();
    }
    const nota = tutti(t.radice(), (n) => n.getAttribute('id') === 'pf-nota')[0]!;
    expect(nota.textContent).toContain('Approvazione e rifiuto arrivano nel prossimo passo');
    expect(nota.textContent).toContain('non numeri di documento');
    expect(t.richieste).toHaveLength(1);
  });

  it('Anteprima apre una finestra con un iframe sandbox vuoto (nessuno script), con titolo, che carica da solo la pagina del servizio; nessuna richiesta fetch, nessun campo note', async () => {
    const t = monta({ risposta: { ...BASE, totale: 2, proforme: [riga('B1'), riga('B2', { task_id: 'a b/c' })] } });
    await t.f.proformePagina!();
    const anteprima = (n: string) => perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === `Anteprima proforma ${n}`)[0]!;
    anteprima('B1').ascolti.click![0]!();
    expect(t.finestre).toHaveLength(1);
    const w = t.finestre[0]!;
    expect(w.titolo).toBe('Anteprima proforma B1');
    expect(w.azioni.map((a) => a.testo)).toEqual(['Chiudi']); // Chiudi = chiudiModale (nessuna azione propria): Esc e il pulsante chiudono, il fuoco torna al pulsante Anteprima
    expect(w.azioni[0]!.fn).toBeUndefined();
    const fr = perTag(w.corpo, 'iframe');
    expect(fr).toHaveLength(1);
    expect(fr[0]!.getAttribute('src')).toBe('/dashboard/api/proforme/t-B1/anteprima');
    expect(fr[0]!.has('sandbox')).toBe(true);
    expect(fr[0]!.getAttribute('sandbox')).toBe(''); // vuoto: nessun permesso
    expect(fr[0]!.getAttribute('title')).toBe('Anteprima della proforma B1');
    expect(fr[0]!.getAttribute('tabindex')).toBe('0');
    expect(t.dialogo.classi).toContain('pf-ant');
    // niente campi di scrittura (le note arrivano dopo l'approvazione), nessuna richiesta oltre alla lista
    expect(perTag(w.corpo, 'input')).toHaveLength(0);
    expect(perTag(w.corpo, 'textarea')).toHaveLength(0);
    expect(t.richieste).toHaveLength(1);
    // stato per i lettori di schermo: prima "caricamento", poi "terminato"
    const stato = tutti(w.corpo, (n) => n.getAttribute('role') === 'status')[0]!;
    expect(stato.textContent).toContain('Caricamento');
    fr[0]!.ascolti.load![0]!();
    expect(stato.textContent).toContain('Caricamento terminato');
    // l'identificativo della task nell'indirizzo è codificato
    anteprima('B2').ascolti.click![0]!();
    expect(perTag(t.finestre[1]!.corpo, 'iframe')[0]!.getAttribute('src')).toBe('/dashboard/api/proforme/a%20b%2Fc/anteprima');
  });

  it('su schermi stretti la tabella scorre in una regione con nome e raggiungibile da tastiera', async () => {
    const t = monta({ risposta: { ...BASE, totale: 1, proforme: [riga('B1')] } });
    await t.f.proformePagina!();
    const reg = tutti(t.radice(), (n) => n.getAttribute('role') === 'region')[0]!;
    expect(reg.getAttribute('tabindex')).toBe('0');
    expect(reg.getAttribute('aria-label')).toBe('Tabella delle proforme da approvare');
    expect(reg.className).toContain('scroll');
    expect(perTag(reg, 'table')).toHaveLength(1);
  });

  it('flusso spento o non configurato: un messaggio chiaro, nessuna tabella', async () => {
    const spento = monta({ risposta: { attivo: false, configurato: false, totale: 0, proforme: [], liste: [], vecchio: false } });
    await spento.f.proformePagina!();
    expect(spento.radice().textContent).toContain('Il flusso proforme è spento');
    expect(perTag(spento.radice(), 'table')).toHaveLength(0);
    expect(spento.S.badge.proforme).toBe(0);
    const nonConf = monta({ risposta: { attivo: true, configurato: false, totale: 0, proforme: [], liste: [], vecchio: false } });
    await nonConf.f.proformePagina!();
    expect(nonConf.radice().textContent).toContain('Flusso proforme non configurato');
    expect(nonConf.radice().textContent).toContain('PROFORME_LISTE');
  });

  it('nessuna proforma: messaggio vuoto; con ClickUp in cache scaduta un avviso di stato', async () => {
    const vuota = monta({ risposta: { ...BASE, totale: 0, proforme: [] } });
    await vuota.f.proformePagina!();
    expect(vuota.radice().textContent).toContain('Nessuna proforma da approvare');
    const vecchia = monta({ risposta: { ...BASE, vecchio: true, totale: 1, proforme: [riga('B1')] } });
    await vecchia.f.proformePagina!();
    const nota = tutti(vecchia.radice(), (n) => n.getAttribute('role') === 'status' && n.textContent.includes('ClickUp non risponde'));
    expect(nota).toHaveLength(1);
  });

  it('lista con campi mancanti o rifiutata: avviso (role alert) con i nomi dei campi, mai dati; le altre liste si vedono', async () => {
    const liste = [
      { attivita: '1', lista: 'L1', stato: 'campi_non_affidabili', campi_mancanti: ['pfCreata', 'cliente'], campi_ambigui: ['proforma'], campi_incerti: [], business: 'non_verificato', trovate: 0 },
      { attivita: '2', lista: 'L2', stato: 'rifiutata', campi_mancanti: [], campi_ambigui: [], campi_incerti: [], business: 'non_verificato', trovate: 0, status: 404 },
      BASE.liste[0],
    ];
    const t = monta({ risposta: { ...BASE, liste, totale: 1, proforme: [riga('B1')] } });
    await t.f.proformePagina!();
    const allarmi = tutti(t.radice(), (n) => n.getAttribute('role') === 'alert').map((n) => n.textContent);
    expect(allarmi).toHaveLength(2);
    expect(allarmi[0]).toContain('Lista L1 non si legge');
    expect(allarmi[0]).toContain('mancano i campi pf-creata, cliente');
    expect(allarmi[0]).toContain('più campi con lo stesso nome: proforma');
    expect(allarmi[1]).toContain('Lista L2 rifiutata da ClickUp');
    expect(perTag(t.radice(), 'table')).toHaveLength(1);
  });

  it('senza permesso: nessuna richiesta e un messaggio; ClickUp non risponde (502): errore chiaro con Riprova', async () => {
    const senza = monta({ permessi: { proforme: false } });
    await senza.f.proformePagina!();
    expect(senza.richieste).toEqual([]);
    expect(senza.radice().textContent).toContain('Non disponibile per il tuo ruolo');

    const giu = monta({ status: 502, risposta: { errore: 'clickup_non_disponibile' } });
    await giu.f.proformePagina!();
    await flush();
    const allarme = tutti(giu.radice(), (n) => n.getAttribute('role') === 'alert')[0]!;
    expect(allarme.textContent).toContain('ClickUp non risponde: riprova tra poco.');
    expect(perTag(allarme, 'button').map((b) => b.textContent)).toEqual(['Riprova']);
  });
});

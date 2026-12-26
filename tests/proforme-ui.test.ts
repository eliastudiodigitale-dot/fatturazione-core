// Flusso proforme P1, P2 e P3 (#103, #105, #110), interfaccia: voce di menu con il numero in attesa, pagina #/proforme con la tabella, Anteprima attiva (finestra con un
// iframe sandbox), Approva e Rifiuta attivi con conferma, numero assegnato, note facoltative e "Invia email" ancora spento (P4). Prove sullo script del portale senza browser e senza jsdom: le funzioni vere si estraggono dal sorgente e girano su un DOM finto minimo; fetch è finto.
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
const VAR = [...PROFORME.matchAll(/^var (PF_[A-Z_]+)=.*$/gm)].map((m) => m[0]).join('\n');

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
  hidden = false;
  classList = { add: (c: string) => void this.classi.push(c) };
  disabled = false;
  value = '';
  focalizzato = false;
  focus(): void {
    this.focalizzato = true;
  }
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

const BOZZE_NON_CONFIGURATE = { attivo: true, configurato: false, totale: 0, bozze: [], liste: [], vecchio: false };
const INVIARE_VUOTO = { attivo: true, configurato: true, email_configurata: true, totale: 0, documenti: [], vecchio: false };
function monta(o: { permessi?: Record<string, boolean>; risposta?: unknown; status?: number; conteggio?: unknown; inviare?: unknown; statoInviare?: number; bozze?: unknown; statoBozze?: number } = {}) {
  const richieste: string[] = [];
  const annunci: string[] = [];
  const finestre: { titolo: string; corpo: Nodo; azioni: { testo: string; fn?: () => void }[] }[] = [];
  const dialogo = new Nodo('div');
  const modaleEl = new Nodo('div');
  const stato = { bozze: o.bozze ?? BOZZE_NON_CONFIGURATE, statoBozze: o.statoBozze ?? 200, risposta: o.risposta, conteggio: o.conteggio, inviare: o.inviare ?? INVIARE_VUOTO, statoInviare: o.statoInviare ?? 200, status: o.status ?? 200, menu: 0, carica: 0, scrittura: { status: 200, corpo: {} as unknown } };
  const chiusure = { modale: 0, avvisi: [] as { msg: string; err: boolean }[], fallite: [] as unknown[], otp: [] as unknown[] };
  const chiamate: { url: string; metodo: string; corpo?: unknown; intestazioni: Record<string, string> }[] = [];
  const fetch = (url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    richieste.push(url);
    const metodo = init.method ?? 'GET';
    if (metodo !== 'GET') {
      chiamate.push({ url, metodo, corpo: init.body === undefined ? undefined : JSON.parse(init.body), intestazioni: init.headers ?? {} });
      return Promise.resolve({ ok: stato.scrittura.status < 300, status: stato.scrittura.status, json: () => Promise.resolve(JSON.parse(JSON.stringify(stato.scrittura.corpo ?? {}))) });
    }
    if (url.includes('/bozze')) return Promise.resolve({ ok: stato.statoBozze < 300, status: stato.statoBozze, json: () => Promise.resolve(JSON.parse(JSON.stringify(stato.bozze))) });
    if (url.includes('/da-inviare')) return Promise.resolve({ ok: stato.statoInviare < 300, status: stato.statoInviare, json: () => Promise.resolve(JSON.parse(JSON.stringify(stato.inviare))) });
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
    giorno: (iso: string) => iso,
    puntoBiz: (n: string | null) => (n ? new Nodo('i') : null),
    nomeBiz: (id: string) => id,
    pagina: (titolo: string) => {
      radice = new Nodo('div');
      radice.appendChild(new Nodo('h1')).textContent = titolo;
      return radice;
    },
    annuncia: (t: string) => void annunci.push(t),
    menu: () => void stato.menu++,
    carica: () => void stato.carica++,
    chiudiModale: () => void chiusure.modale++,
    avviso: (msg: string, err?: boolean) => void chiusure.avvisi.push({ msg, err: Boolean(err) }),
    fallita: (e: unknown) => void chiusure.fallite.push(e),
    // Riquadro dell'OTP (#188): qui si rinuncia.
    riautentica: (d: unknown) => (chiusure.otp.push(d), Promise.resolve(false)),
    campo: (testo: string, ctrl: Nodo) => {
      const l = new Nodo('label');
      l.appendChild(new Testo(testo));
      l.appendChild(ctrl);
      return l;
    },
    segnaScaduta: () => undefined,
    sdi_approvate: () => undefined, // modulo del flusso fattura (src/ui/fattura-sdi.ts): qui non si prova
    modale: (titolo: string, corpo: Nodo, azioni: { testo: string; fn?: () => void }[]) => void finestre.push({ titolo, corpo, azioni }),
    $: (sel: string) => (sel === '#modale .sc2' ? dialogo : sel === '#modale' ? modaleEl : null),
  };
  const base = ['T', 'add', 'E', 'enc', 'qs', 'chiama', 'api', 'btn', 'tag', 'vuoto'];
  const f = new Function(...Object.keys(amb), `'use strict';${base.map(blocco).join('\n')}\n${VAR}\n${NOMI.map(blocco).join('\n')}\nreturn {${NOMI.map((n) => `${n}:${n}`).join(',')}};`)(...Object.values(amb)) as Record<string, (...a: unknown[]) => unknown>;
  return { f, S, modaleEl, richieste, chiamate, chiusure, annunci, stato, finestre, dialogo, radice: () => radice };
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
    expect(t.richieste).toEqual(['/dashboard/api/proforme/da-approvare?fresco=1', '/dashboard/api/proforme/bozze?fresco=1', '/dashboard/api/proforme/da-inviare?fresco=1']);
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
    expect(b![5]).toBe('Email mancante valorepf mancante Business non riconosciuto');
    expect(t.stato.menu).toBe(1);
    expect(t.S.badge.proforme).toBe(2);
    expect(t.annunci).toEqual(['2 proforme da approvare']);
    // Riepilogo: numero e totale.
    expect(r.textContent).toContain('2 proforme da approvare');
    expect(r.textContent).toContain('Totale 970,00 €');
  });

  it('Anteprima, Approva e Rifiuta sono attivi e accessibili; aprire la pagina non fa nessuna richiesta di scrittura', async () => {
    const t = monta({ risposta: { ...BASE, totale: 1, proforme: [riga('B1')] } });
    await t.f.proformePagina!();
    const bt = perTag(t.radice(), 'button').filter((b) => ['Anteprima', 'Approva', 'Rifiuta'].includes(b.textContent));
    expect(bt.map((b) => b.textContent)).toEqual(['Anteprima', 'Approva', 'Rifiuta']);
    for (const b of bt) {
      expect(b.getAttribute('type')).toBe('button');
      expect(b.getAttribute('aria-label')).toBe(`${b.textContent} proforma B1`);
      expect(b.has('disabled')).toBe(false);
      expect(b.getAttribute('aria-haspopup')).toBe('dialog');
      expect(b.ascolti.click).toHaveLength(1);
    }
    const nota = tutti(t.radice(), (n) => n.getAttribute('id') === 'pf-nota')[0]!;
    expect(nota.textContent).toContain('Approva assegna il numero vero');
    expect(nota.textContent).toContain('Rifiuta non consuma numeri');
    expect(t.richieste).toHaveLength(3); // elenco da approvare + bozze da creare + elenco da inviare
    expect(t.chiamate).toEqual([]);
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
    expect(t.richieste).toHaveLength(3);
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
    expect(nonConf.radice().textContent).toContain('Impostazioni > Proforme');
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

describe('Approva e Rifiuta (P3)', () => {
  const pulsante = (n: Nodo, testo: string) => perTag(n, 'button').filter((b) => b.textContent === testo)[0]!;
  const apri = async (azione: 'Approva' | 'Rifiuta', o: Parameters<typeof monta>[0] = {}) => {
    const t = monta({ risposta: { ...BASE, totale: 1, proforme: [riga('B1')] }, ...o });
    await t.f.proformePagina!();
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === `${azione} proforma B1`)[0]!.ascolti.click![0]!();
    return t;
  };

  it('Approva: finestra di conferma con Annulla e Approva, nessuna richiesta prima del clic; Annulla chiude', async () => {
    const t = await apri('Approva');
    expect(t.finestre).toHaveLength(1);
    const w = t.finestre[0]!;
    expect(w.titolo).toBe('Approva la proforma B1');
    expect(w.azioni).toEqual([]);
    expect(w.corpo.textContent).toContain('assegna il numero vero');
    expect(perTag(w.corpo, 'button').map((b) => b.textContent)).toEqual(['Annulla', 'Approva']);
    expect(tutti(w.corpo, (n) => n.getAttribute('role') === 'status')).toHaveLength(1);
    expect(tutti(w.corpo, (n) => n.getAttribute('role') === 'alert')).toHaveLength(1);
    expect(t.chiamate).toEqual([]);
    pulsante(w.corpo, 'Annulla').ascolti.click![0]!();
    expect(t.chiusure.modale).toBe(1);
  });

  it('il fuoco entra nella finestra di conferma, sul pulsante Annulla (non sull\u2019azione)', async () => {
    for (const az of ['Approva', 'Rifiuta'] as const) {
      const t = await apri(az);
      const w = t.finestre[0]!;
      expect(pulsante(w.corpo, 'Annulla').focalizzato).toBe(true);
      expect(pulsante(w.corpo, az).focalizzato).toBe(false);
    }
  });

  it('finestra chiusa con Esc mentre la richiesta è in corso: l\u2019errore si vede in un avviso; con la finestra aperta resta nella finestra', async () => {
    const chiusa = await apri('Approva');
    chiusa.stato.scrittura = { status: 502, corpo: { errore: 'clickup_non_disponibile' } };
    pulsante(chiusa.finestre[0]!.corpo, 'Approva').ascolti.click![0]!();
    chiusa.modaleEl.hidden = true; // Esc mentre si aspetta
    await flush();
    await flush();
    expect(chiusa.chiusure.avvisi).toEqual([{ msg: 'ClickUp non risponde: riprova tra poco.', err: true }]);
    const aperta = await apri('Approva');
    aperta.stato.scrittura = { status: 502, corpo: { errore: 'clickup_non_disponibile' } };
    pulsante(aperta.finestre[0]!.corpo, 'Approva').ascolti.click![0]!();
    await flush();
    await flush();
    expect(aperta.chiusure.avvisi).toEqual([]);
    expect(tutti(aperta.finestre[0]!.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('ClickUp non risponde');
  });

  it('Approva: POST una sola volta (anche con due clic), pulsanti spenti durante l’attesa; poi il numero, le note (con etichetta, 2000 caratteri) e Invia email attivo', async () => {
    const t = await apri('Approva');
    t.stato.scrittura = { status: 200, corpo: { numero: '16/2026', anno: 2026, task_id: 'doc1', stato: 'creato', ripresa: false, gia_completa: false, pdf_pronto: true } };
    const w = t.finestre[0]!;
    const ok = pulsante(w.corpo, 'Approva');
    const annulla = pulsante(w.corpo, 'Annulla');
    ok.ascolti.click![0]!();
    ok.ascolti.click![0]!(); // secondo clic: ignorato
    expect(ok.disabled).toBe(true);
    expect(annulla.disabled).toBe(true);
    expect(w.corpo.textContent).toContain('Operazione in corso');
    await flush();
    await flush();
    expect(t.chiamate).toHaveLength(1);
    expect(t.chiamate[0]).toMatchObject({ url: '/dashboard/api/proforme/t-B1/approva', metodo: 'POST', corpo: {} });
    expect(t.chiamate[0]!.intestazioni['X-Richiesta']).toBe('portale');
    expect(t.stato.carica).toBe(1); // l'elenco dietro la finestra si aggiorna: il progetto non c'è più
    // seconda finestra: numero e note
    expect(t.finestre).toHaveLength(2);
    const n = t.finestre[1]!;
    expect(n.titolo).toBe('Proforma 16/2026 approvata');
    expect(n.corpo.textContent).toContain('Numero assegnato: 16/2026');
    const area = perTag(n.corpo, 'textarea')[0]!;
    expect(area.getAttribute('maxlength')).toBe('2000');
    expect(area.parentNode!.tagName).toBe('label');
    expect(area.parentNode!.textContent).toContain('Note per il cliente (facoltative)');
    expect(n.corpo.textContent).toContain('solo nell’email, non nel PDF');
    const email = pulsante(n.corpo, 'Invia email');
    expect(email.disabled).toBe(false); // P4: l'invio è attivo (Brevo configurato)
    expect(tutti(n.corpo, (x) => x.getAttribute('id') === 'pf-email-h')[0]!.textContent).toContain('con il PDF, copia all’amministrazione');
    // Salva note: POST con il testo; Chiudi chiude
    (area as unknown as { value: string }).value = 'Grazie per la pazienza';
    pulsante(n.corpo, 'Salva note').ascolti.click![0]!();
    await flush();
    await flush();
    expect(t.chiamate[1]).toMatchObject({ url: '/dashboard/api/proforme/t-B1/note', metodo: 'POST', corpo: { testo: 'Grazie per la pazienza' } });
    expect(n.corpo.textContent).toContain('Note salvate.');
    pulsante(n.corpo, 'Chiudi').ascolti.click![0]!();
    expect(t.chiusure.modale).toBe(1);
  });

  it('Approva con un guasto dopo la riserva: messaggio nella finestra, pulsante "Riprova", nessuna seconda finestra', async () => {
    const t = await apri('Approva');
    t.stato.scrittura = { status: 502, corpo: { errore: 'ClickUp non risponde. Il numero 16/2026 è riservato: riprova tra poco.', codice: 'clickup_non_disponibile', numero_riservato: true } };
    const w = t.finestre[0]!;
    const ok = pulsante(w.corpo, 'Approva');
    ok.ascolti.click![0]!();
    await flush();
    await flush();
    const er = tutti(w.corpo, (n) => n.getAttribute('role') === 'alert')[0]!;
    expect(er.textContent).toContain('Il numero 16/2026 è riservato');
    expect(ok.textContent).toBe('Riprova');
    expect(ok.disabled).toBe(false);
    expect(pulsante(w.corpo, 'Annulla').disabled).toBe(false);
    expect(t.finestre).toHaveLength(1);
    expect(t.stato.carica).toBe(0);
  });

  it('Approva: i codici dello strato ClickUp diventano frasi; 409 aggiorna l’elenco; 401 con rifai_login apre il riquadro, senza chiudere la finestra', async () => {
    const giu = await apri('Approva');
    giu.stato.scrittura = { status: 502, corpo: { errore: 'clickup_non_disponibile' } };
    pulsante(giu.finestre[0]!.corpo, 'Approva').ascolti.click![0]!();
    await flush();
    await flush();
    expect(tutti(giu.finestre[0]!.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('ClickUp non risponde: riprova tra poco.');
    const piena = await apri('Approva');
    piena.stato.scrittura = { status: 503, corpo: { errore: 'clickup_coda_piena' } };
    pulsante(piena.finestre[0]!.corpo, 'Approva').ascolti.click![0]!();
    await flush();
    await flush();
    expect(tutti(piena.finestre[0]!.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('ClickUp è occupato: riprova tra qualche secondo.');

    const conflitto = await apri('Approva');
    conflitto.stato.scrittura = { status: 409, corpo: { errore: 'Il progetto non risulta più da approvare in ClickUp.', codice: 'non_piu_da_approvare' } };
    pulsante(conflitto.finestre[0]!.corpo, 'Approva').ascolti.click![0]!();
    await flush();
    await flush();
    expect(tutti(conflitto.finestre[0]!.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('non risulta più da approvare');
    expect(conflitto.stato.carica).toBe(1);

    const login = await apri('Approva');
    login.stato.scrittura = { status: 401, corpo: { errore: 'conferma di nuovo l’accesso', rifai_login: true, url_login: '/x' } };
    pulsante(login.finestre[0]!.corpo, 'Approva').ascolti.click![0]!();
    await flush();
    await flush();
    expect(login.chiusure.otp).toHaveLength(1);
    expect(login.chiusure.modale).toBe(0);
    expect(login.finestre).toHaveLength(1);
  });

  it('Rifiuta: conferma, POST rifiuta, poi chiude la finestra, avvisa che nessun numero è consumato e aggiorna l’elenco', async () => {
    const t = await apri('Rifiuta');
    const w = t.finestre[0]!;
    expect(w.titolo).toBe('Rifiuta la proforma B1');
    expect(w.corpo.textContent).toContain('Non si consuma nessun numero');
    expect(t.chiamate).toEqual([]);
    t.stato.scrittura = { status: 200, corpo: { rifiutata: true } };
    pulsante(w.corpo, 'Rifiuta').ascolti.click![0]!();
    await flush();
    await flush();
    expect(t.chiamate).toHaveLength(1);
    expect(t.chiamate[0]).toMatchObject({ url: '/dashboard/api/proforme/t-B1/rifiuta', metodo: 'POST' });
    expect(t.chiusure.modale).toBe(1);
    expect(t.chiusure.avvisi).toEqual([{ msg: 'Proforma rifiutata: nessun numero consumato.', err: false }]);
    expect(t.stato.carica).toBe(1);
  });

  it('Rifiuta con ClickUp giù: messaggio nella finestra, la finestra resta aperta e si può riprovare', async () => {
    const t = await apri('Rifiuta');
    t.stato.scrittura = { status: 502, corpo: { errore: 'clickup_non_disponibile' } };
    const w = t.finestre[0]!;
    const ok = pulsante(w.corpo, 'Rifiuta');
    ok.ascolti.click![0]!();
    await flush();
    await flush();
    expect(tutti(w.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('ClickUp non risponde: riprova tra poco.');
    expect(ok.disabled).toBe(false);
    expect(t.chiusure.modale).toBe(0);
  });
});

describe('Approvate da inviare e Invia email (P4)', () => {
  const pulsante = (n: Nodo, testo: string) => perTag(n, 'button').filter((b) => b.textContent === testo)[0]!;
  const doc = (numero: string, o: Record<string, unknown> = {}) => ({ task_id: `p-${numero.slice(0, 2)}`, numero, anno: 2026, data: '2026-12-15', totale: 970, documento: `F-Progetto-2026`, cliente: null, attivita: '90158195857', attivita_nome: 'visual', pdf_pronto: true, note_salvate: false, ...o });
  const DA_INVIARE = (documenti: unknown[], o: Record<string, unknown> = {}) => ({ attivo: true, configurato: true, email_configurata: true, totale: documenti.length, documenti, vecchio: false, ...o });
  const apri = async (inviare: unknown) => {
    const t = monta({ risposta: { ...BASE, totale: 0, proforme: [] }, inviare });
    await t.f.proformePagina!();
    return t;
  };

  it('la sezione elenca le proforme approvate in una tabella accessibile (caption, intestazioni) con un pulsante "Invia email" per riga', async () => {
    const t = await apri(DA_INVIARE([doc('16/2026'), doc('17/2026', { cliente: 'Cliente 17' })]));
    const tab = perTag(t.radice(), 'table')[0]!;
    expect(perTag(tab, 'caption')[0]!.textContent).toBe('Proforme approvate da inviare');
    expect(perTag(tab, 'th').map((x) => x.textContent)).toEqual(['N.', 'Documento', 'Cliente', 'Totale', 'Attività', 'Data', 'Azioni']);
    expect(perTag(tab, 'tbody')[0]!.figli).toHaveLength(2);
    expect(perTag(t.radice(), 'h2')[0]!.textContent).toBe('Approvate da inviare');
    const b = perTag(tab, 'button');
    expect(b.map((x) => x.getAttribute('aria-label'))).toEqual(['Invia email della proforma 16/2026', 'Invia email della proforma 17/2026']);
    expect(b[0]!.getAttribute('aria-haspopup')).toBe('dialog');
    expect(t.richieste).toEqual(['/dashboard/api/proforme/da-approvare?fresco=1', '/dashboard/api/proforme/bozze?fresco=1', '/dashboard/api/proforme/da-inviare?fresco=1']);
    expect(t.chiamate).toEqual([]);
  });

  it('nessuna proforma da inviare: lo dice a parole; un guasto dell’elenco non toglie la tabella delle proforme da approvare', async () => {
    const vuota = await apri(DA_INVIARE([]));
    expect(vuota.radice().textContent).toContain('Nessuna proforma approvata aspetta l’email.');
    const guasto = monta({ risposta: { ...BASE, totale: 1, proforme: [riga('B1')] }, inviare: {}, statoInviare: 502 });
    await guasto.f.proformePagina!();
    expect(perTag(guasto.radice(), 'table')).toHaveLength(1);
    expect(tutti(guasto.radice(), (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('Le proforme approvate da inviare non si leggono.');
  });

  it('Brevo non configurato: avviso a parole e "Invia email" spento con spiegazione nella finestra', async () => {
    const t = await apri(DA_INVIARE([doc('16/2026')], { email_configurata: false }));
    expect(tutti(t.radice(), (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('Email non configurate');
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === 'Invia email della proforma 16/2026')[0]!.ascolti.click![0]!();
    const w = t.finestre[0]!;
    const invia = pulsante(w.corpo, 'Invia email');
    expect(invia.disabled).toBe(true);
    expect(tutti(w.corpo, (x) => x.getAttribute('id') === invia.getAttribute('aria-describedby'))[0]!.textContent).toContain('BREVO_API_KEY');
  });

  it('dalla riga: finestra con le note facoltative; Invia email = un solo POST (anche con due clic) con le note, pulsanti spenti durante l’attesa, poi chiude, avvisa e aggiorna l’elenco', async () => {
    const t = await apri(DA_INVIARE([doc('16/2026', { note_salvate: true })]));
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === 'Invia email della proforma 16/2026')[0]!.ascolti.click![0]!();
    const w = t.finestre[0]!;
    expect(w.titolo).toBe('Invia la proforma 16/2026');
    expect(w.corpo.textContent).toContain('restano quelle salvate');
    expect(w.corpo.textContent).toContain('solo nell’email, non nel PDF');
    const area = perTag(w.corpo, 'textarea')[0]!;
    expect(area.getAttribute('maxlength')).toBe('2000');
    expect(area.parentNode!.textContent).toContain('Note per il cliente (facoltative)');
    t.stato.scrittura = { status: 200, corpo: { numero: '16/2026', gia_inviata: false, solo_stato: false, stato: 'pf inviata' } };
    (area as unknown as { value: string }).value = 'Una nota';
    const invia = pulsante(w.corpo, 'Invia email');
    invia.ascolti.click![0]!();
    invia.ascolti.click![0]!(); // secondo clic: ignorato
    expect(invia.disabled).toBe(true);
    expect(pulsante(w.corpo, 'Salva note').disabled).toBe(true);
    expect(pulsante(w.corpo, 'Chiudi').disabled).toBe(true);
    expect(w.corpo.textContent).toContain('Invio dell’email in corso');
    await flush();
    await flush();
    expect(t.chiamate).toHaveLength(1);
    expect(t.chiamate[0]).toMatchObject({ url: '/dashboard/api/proforme/p-16/invia', metodo: 'POST', corpo: { note: 'Una nota' } });
    expect(t.chiamate[0]!.intestazioni['X-Richiesta']).toBe('portale');
    expect(t.chiusure.modale).toBe(1);
    expect(t.chiusure.avvisi).toEqual([{ msg: 'Email inviata: la proforma 16/2026 è ora "pf inviata".', err: false }]);
    expect(t.stato.carica).toBe(1);
  });

  it('senza note scritte il POST non porta il campo note (restano quelle salvate); "già inviata" e "solo stato" si dicono con parole diverse', async () => {
    const t = await apri(DA_INVIARE([doc('16/2026')]));
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === 'Invia email della proforma 16/2026')[0]!.ascolti.click![0]!();
    t.stato.scrittura = { status: 200, corpo: { numero: '16/2026', gia_inviata: true, solo_stato: false, stato: 'pf inviata' } };
    pulsante(t.finestre[0]!.corpo, 'Invia email').ascolti.click![0]!();
    await flush();
    await flush();
    expect(t.chiamate[0]!.corpo).toEqual({});
    expect(t.chiusure.avvisi[0]!.msg).toBe('La proforma 16/2026 risultava già inviata: nessuna email nuova.');
  });

  it('errore dell’invio: messaggio nella finestra (role alert), la finestra resta aperta e si può riprovare; se l’email è già partita il pulsante diventa "Aggiorna lo stato"', async () => {
    const t = await apri(DA_INVIARE([doc('16/2026')]));
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === 'Invia email della proforma 16/2026')[0]!.ascolti.click![0]!();
    const w = t.finestre[0]!;
    const invia = pulsante(w.corpo, 'Invia email');
    t.stato.scrittura = { status: 422, corpo: { errore: 'Nella scheda del cliente manca l’email di lavoro. L’email non è partita.', codice: 'email_cliente_mancante' } };
    invia.ascolti.click![0]!();
    await flush();
    await flush();
    expect(tutti(w.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('manca l’email di lavoro');
    expect(invia.disabled).toBe(false);
    expect(invia.textContent).toBe('Invia email');
    expect(t.chiusure.modale).toBe(0);
    t.stato.scrittura = { status: 502, corpo: { errore: 'L’email è stata inviata, ma lo stato non si è aggiornato. Non rimandarla.', codice: 'stato_non_aggiornato', email_inviata: true } };
    invia.ascolti.click![0]!();
    await flush();
    await flush();
    expect(invia.textContent).toBe('Aggiorna lo stato');
    expect(tutti(w.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('Non rimandarla');
  });

  it('finestra chiusa con Esc mentre l’email è in invio: l’errore si dice con un avviso (mai in silenzio) e l’elenco si aggiorna', async () => {
    const t = await apri(DA_INVIARE([doc('16/2026')]));
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === 'Invia email della proforma 16/2026')[0]!.ascolti.click![0]!();
    t.stato.scrittura = { status: 502, corpo: { errore: 'Brevo non ha risposto: l’email potrebbe essere partita.', codice: 'email_esito_incerto' } };
    pulsante(t.finestre[0]!.corpo, 'Invia email').ascolti.click![0]!();
    t.modaleEl.hidden = true; // Esc mentre si aspetta
    await flush();
    await flush();
    expect(t.chiusure.avvisi).toEqual([{ msg: 'Brevo non ha risposto: l’email potrebbe essere partita.', err: true }]);
    expect(t.stato.carica).toBe(1);
  });

  it('login troppo vecchio (rifai_login): apre il riquadro e la finestra con le note resta', async () => {
    const t = await apri(DA_INVIARE([doc('16/2026')]));
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === 'Invia email della proforma 16/2026')[0]!.ascolti.click![0]!();
    t.stato.scrittura = { status: 401, corpo: { errore: 'Conferma di nuovo l’accesso', rifai_login: true } };
    pulsante(t.finestre[0]!.corpo, 'Invia email').ascolti.click![0]!();
    await flush();
    await flush();
    expect(t.chiusure.otp).toHaveLength(1);
    expect(t.chiusure.modale).toBe(0);
  });

  it('dopo Approva il pulsante Invia email della finestra delle note funziona sullo stesso progetto', async () => {
    const t = monta({ risposta: { ...BASE, totale: 1, proforme: [riga('B1')] } });
    await t.f.proformePagina!();
    perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === 'Approva proforma B1')[0]!.ascolti.click![0]!();
    t.stato.scrittura = { status: 200, corpo: { numero: '16/2026', anno: 2026, task_id: 'doc1', stato: 'creato', ripresa: false, gia_completa: false, pdf_pronto: true } };
    pulsante(t.finestre[0]!.corpo, 'Approva').ascolti.click![0]!();
    await flush();
    await flush();
    const n = t.finestre[1]!;
    t.stato.scrittura = { status: 200, corpo: { numero: '16/2026', gia_inviata: false, solo_stato: false, stato: 'pf inviata' } };
    pulsante(n.corpo, 'Invia email').ascolti.click![0]!();
    await flush();
    await flush();
    expect(t.chiamate[1]).toMatchObject({ url: '/dashboard/api/proforme/t-B1/invia', metodo: 'POST', corpo: {} });
  });
});

describe('Bozze da creare (#123, #131)', () => {
  const bozza = (id: string, o: Record<string, unknown> = {}) => ({
    task_id: id, progetto: `Lavoro ${id}`, cliente: `Cliente ${id}`, firmato_per: 1000, valorepf: null, totale: 970, attivita: '90158195857', attivita_nome: 'visual',
    stato: 'da_creare', creabile: true, problemi: [], ...o,
  });
  const BOZZE = (bozze: unknown[], o: Record<string, unknown> = {}) => ({ ...BASE, totale: bozze.length, bozze, ...o });
  const pulsante = (n: Nodo, testo: string) => perTag(n, 'button').filter((b) => b.textContent === testo)[0]!;
  const crea = (t: ReturnType<typeof monta>, id: string) => perTag(t.radice(), 'button').filter((b) => b.getAttribute('aria-label') === `Crea proforma di Lavoro ${id}`)[0]!;
  const apri = async (o: Parameters<typeof monta>[0] = {}) => {
    const t = monta({ risposta: { ...BASE, totale: 0, proforme: [] }, bozze: BOZZE([bozza('b1'), bozza('b2', { problemi: ['email_mancante'], valorepf: 480 })]), ...o });
    await t.f.proformePagina!();
    return t;
  };

  it('tabella accessibile con i dati per il controllo (progetto, cliente, Firmato per, valorepf, totale) e un pulsante Crea proforma per riga', async () => {
    const t = await apri();
    const titoli = perTag(t.radice(), 'h2').map((x) => x.textContent);
    expect(titoli).toContain('Bozze da creare');
    const reg = tutti(t.radice(), (n) => n.getAttribute('aria-label') === 'Tabella delle bozze da creare')[0]!;
    expect(reg.getAttribute('tabindex')).toBe('0');
    const tab = perTag(reg, 'table')[0]!;
    expect(perTag(tab, 'caption')[0]!.textContent).toBe('Bozze di proforma da creare');
    expect(perTag(tab, 'th').map((x) => x.textContent)).toEqual(['Progetto', 'Cliente', 'Firmato per', 'valorepf', 'Totale', 'Attività', 'Stato e problemi', 'Azioni']);
    expect(perTag(tab, 'th').every((x) => x.getAttribute('scope') === 'col')).toBe(true);
    expect(perTag(tab, 'tbody')[0]!.figli).toHaveLength(2);
    const riga1 = perTag(tab, 'tr')[1]!.textContent;
    expect(riga1).toContain('Lavoro b1');
    expect(riga1).toContain('Cliente b1');
    expect(riga1).toContain('mancante');
    expect(perTag(tab, 'tr')[2]!.textContent).toContain('Email mancante'); // il problema è scritto a parole
    expect(crea(t, 'b1').disabled).toBe(false);
    expect(crea(t, 'b2').disabled).toBe(false);
    expect(t.richieste).toContain('/dashboard/api/proforme/bozze?fresco=1');
    expect(t.chiamate).toEqual([]); // aprire la pagina non scrive
  });

  it('Crea proforma: conferma con Annulla e Crea proforma (nessuna richiesta prima del clic), poi POST crea, chiude, avvisa e aggiorna l’elenco', async () => {
    const t = await apri();
    crea(t, 'b1').ascolti.click![0]!();
    const w = t.finestre[0]!;
    expect(w.titolo).toBe('Crea la proforma di Lavoro b1');
    expect(w.corpo.textContent).toContain('Non si consuma nessun numero');
    expect(perTag(w.corpo, 'button').map((b) => b.textContent)).toEqual(['Annulla', 'Crea proforma']);
    expect(t.chiamate).toEqual([]);
    t.stato.scrittura = { status: 200, corpo: { esito: 'richiesta', in_elenco: true } };
    pulsante(w.corpo, 'Crea proforma').ascolti.click![0]!();
    await flush();
    await flush();
    expect(t.chiamate).toHaveLength(1);
    expect(t.chiamate[0]).toMatchObject({ url: '/dashboard/api/proforme/b1/crea', metodo: 'POST', corpo: {} });
    expect(t.chiusure.modale).toBe(1);
    expect(t.chiusure.avvisi).toEqual([{ msg: 'Proforma creata: il progetto è tra le proforme da approvare. Il numero si assegna con Approva.', err: false }]);
    expect(t.stato.carica).toBe(1);
  });

  it('messaggi per gli altri esiti: già richiesta, già creata, rilettura non riuscita', async () => {
    const casi: [unknown, string][] = [
      [{ esito: 'gia_richiesta', in_elenco: true }, 'La casella proforma era già attiva: il progetto è tra le proforme da approvare.'],
      [{ esito: 'gia_creata', in_elenco: null }, 'La proforma di questo progetto risulta già creata: nessuna scrittura.'],
      [{ esito: 'richiesta', in_elenco: null }, 'Casella proforma attivata in ClickUp. Se il progetto non compare tra le proforme da approvare, aggiorna l’elenco.'],
    ];
    for (const [corpo, msg] of casi) {
      const t = await apri();
      crea(t, 'b1').ascolti.click![0]!();
      t.stato.scrittura = { status: 200, corpo };
      pulsante(t.finestre[0]!.corpo, 'Crea proforma').ascolti.click![0]!();
      await flush();
      await flush();
      expect(t.chiusure.avvisi).toEqual([{ msg, err: false }]);
    }
  });

  it('interruttore spento: il pulsante è disattivato e rimanda alla spiegazione (n8n è ancora acceso); l’elenco si vede', async () => {
    const t = await apri({ risposta: { attivo: false, configurato: false, totale: 0, proforme: [], liste: [], vecchio: false }, bozze: BOZZE([bozza('b1')], { attivo: false }) });
    expect(t.radice().textContent).toContain('Il flusso proforme è spento'); // il messaggio delle da approvare
    const b = crea(t, 'b1');
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-describedby')).toBe('pf-bozze-spento');
    const spiega = tutti(t.radice(), (n) => n.getAttribute('id') === 'pf-bozze-spento')[0]!;
    expect(spiega.textContent).toContain('n8n è acceso');
    expect(spiega.textContent).toContain('PROFORME_FLUSSO_ATTIVO');
  });

  it('bozza già richiesta o con problemi bloccanti: pulsante disattivato con la spiegazione, problemi scritti a parole', async () => {
    const t = await apri({ bozze: BOZZE([bozza('b1', { stato: 'gia_richiesta', creabile: false }), bozza('b2', { creabile: false, problemi: ['cliente_mancante', 'pubtrackid_mancante'] })]) });
    expect(crea(t, 'b1').disabled).toBe(true);
    expect(crea(t, 'b1').getAttribute('aria-describedby')).toBe('pf-bozze-nota');
    expect(crea(t, 'b2').disabled).toBe(true);
    const testo = t.radice().textContent;
    expect(testo).toContain('Già tra le proforme da approvare');
    expect(testo).toContain('Cliente non collegato');
    expect(testo).toContain('pubTrackId mancante');
  });

  it('errori: OTP scaduto apre il riquadro; ClickUp giù resta nella finestra e si può riprovare; 409 aggiorna l’elenco', async () => {
    const otp = await apri();
    crea(otp, 'b1').ascolti.click![0]!();
    otp.stato.scrittura = { status: 401, corpo: { errore: 'otp_richiesto', codice: 'otp_richiesto', otp_richiesto: true, rifai_login: true, url_login: '/dashboard/login?riautentica=1' } };
    pulsante(otp.finestre[0]!.corpo, 'Crea proforma').ascolti.click![0]!();
    await flush();
    await flush();
    expect(otp.chiusure.otp).toHaveLength(1);
    expect(otp.chiusure.modale).toBe(0);

    const giu = await apri();
    crea(giu, 'b1').ascolti.click![0]!();
    giu.stato.scrittura = { status: 502, corpo: { errore: 'clickup_non_disponibile' } };
    const ok = pulsante(giu.finestre[0]!.corpo, 'Crea proforma');
    ok.ascolti.click![0]!();
    await flush();
    await flush();
    expect(tutti(giu.finestre[0]!.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('ClickUp non risponde: riprova tra poco.');
    expect(ok.disabled).toBe(false);
    expect(giu.chiusure.modale).toBe(0);

    const spento = await apri();
    crea(spento, 'b1').ascolti.click![0]!();
    spento.stato.scrittura = { status: 409, corpo: { errore: 'Il progetto non è più nello stato «da creare pf» in ClickUp: aggiorna l’elenco.', codice: 'non_in_bozze' } };
    pulsante(spento.finestre[0]!.corpo, 'Crea proforma').ascolti.click![0]!();
    await flush();
    await flush();
    expect(spento.stato.carica).toBe(1);
  });

  it('nessuna bozza: messaggio vuoto; lettura delle bozze non riuscita: errore con Riprova, le altre tabelle restano', async () => {
    const vuota = await apri({ bozze: BOZZE([]) });
    expect(vuota.radice().textContent).toContain('Nessun progetto è nello stato "da creare pf"');
    expect(perTag(vuota.radice(), 'table')).toHaveLength(0);
    const guasta = monta({ risposta: { ...BASE, totale: 1, proforme: [riga('B1')] }, bozze: {}, statoBozze: 502 });
    await guasta.f.proformePagina!();
    expect(tutti(guasta.radice(), (n) => n.getAttribute('role') === 'alert').some((n) => n.textContent.includes('Le bozze da creare non si leggono'))).toBe(true);
    expect(perTag(guasta.radice(), 'table')).toHaveLength(1); // le da approvare si vedono comunque
  });

  it('non configurato: la sezione non c’è', async () => {
    const t = await apri({ bozze: { attivo: true, configurato: false, totale: 0, bozze: [], liste: [], vecchio: false } });
    expect(perTag(t.radice(), 'h2').map((x) => x.textContent)).not.toContain('Bozze da creare');
  });
});

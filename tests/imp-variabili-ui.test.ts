// Impostazioni > Variabili (U-I1): prove sullo script del portale senza browser e senza jsdom. Le funzioni vere si estraggono dal sorgente e girano
// su un DOM finto minimo; fetch è finto, quindi si vedono le richieste reali (metodo, percorso, corpo) e il loro ordine rispetto alle conferme.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { IMP_VARIABILI } from '../src/ui/imp-variabili.js';

const S = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};
const NOMI_IMP = [...IMP_VARIABILI.matchAll(/^function (imp_[a-z_]+)\(/gm)].map((m) => m[1]!);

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
  proprio?: string;
  checked = false;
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
  get type(): string {
    return this.attrs.get('type') ?? '';
  }
  get value(): string {
    if (this.proprio !== undefined) return this.proprio;
    if (this.tagName === 'select') {
      const op = this.opzioni();
      return (op.find((o) => o.attrs.has('selected')) ?? op[0])?.value ?? '';
    }
    return this.attrs.get('value') ?? '';
  }
  set value(v: string | number) {
    this.proprio = String(v);
  }
  opzioni(): Nodo[] {
    return this.figli.filter((f): f is Nodo => f instanceof Nodo && f.tagName === 'option');
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === 'disabled') this.disabled = true;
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
const bottoni = (r: Nodo, testo: string) => tutti(r, (n) => n.tagName === 'button' && n.textContent.trim() === testo);
const bottone = (r: Nodo, testo: string): Nodo => {
  const b = bottoni(r, testo);
  expect(b, `pulsante «${testo}»`).toHaveLength(1);
  return b[0]!;
};
const riga = (r: Nodo, k: string): Nodo => {
  const x = tutti(r, (n) => n.className === 'li' && n.getAttribute('aria-labelledby') === `imp-k-${k}`);
  expect(x, `riga ${k}`).toHaveLength(1);
  return x[0]!;
};
const ctrlDi = (r: Nodo, k: string): Nodo => tutti(r, (n) => n.getAttribute('id') === `imp-c-${k}`)[0]!;
const righeVisibili = (r: Nodo): string[] => tutti(r, (n) => n.className === 'li').map((n) => n.getAttribute('aria-labelledby')!.slice(6));
const gruppiVisibili = (r: Nodo): string[] => tutti(r, (n) => n.tagName === 'section').map((n) => n.figli[0] instanceof Nodo ? (n.figli[0].figli[0] as Nodo).textContent : '');
const tuttiITesti = (r: Nodo): string => [r.textContent, ...tutti(r, () => true).flatMap((n) => [...n.attrs.values(), n.proprio ?? ''])].join('\n');
const flush = () => new Promise((ok) => setTimeout(ok, 0));

// ------------------------------------------------------------------ ambiente
interface Voce {
  chiave: string;
  descrizione: string;
  gruppo: string;
  segreta: boolean;
  tipo: string;
  valori?: string[];
  min?: number;
  max?: number;
  impostata?: boolean;
  valore?: unknown;
  impostata_il?: string;
  impostata_da?: string;
  revocata_il?: string;
  revocata_da?: string;
  stato?: string;
  lunghezza_min?: number;
  lunghezza_max?: number;
}
const base = { descrizione: 'x', segreta: false, tipo: 'testo' };
const VOCI: Voce[] = [
  { ...base, chiave: 'STRIPE_API_KEY', descrizione: 'Chiave API di Stripe', gruppo: 'Stripe', segreta: true, lunghezza_min: 16, impostata: true, impostata_il: '2026-12-01T10:00:00Z', impostata_da: 'utente-uno' },
  { ...base, chiave: 'STRIPE_WEBHOOK_SECRET', descrizione: 'Segreto di firma del webhook', gruppo: 'Stripe', segreta: true, lunghezza_min: 8, impostata: false },
  { ...base, chiave: 'STRIPE_LIVEMODE', descrizione: 'Eventi di produzione o di prova', gruppo: 'Stripe', tipo: 'booleano', impostata: false },
  { ...base, chiave: 'GC_TRIGGER_ACTION', descrizione: 'Quando nasce la fattura', gruppo: 'Pagamenti', tipo: 'enum', valori: ['confirmed', 'paid_out'], impostata: true, valore: 'paid_out', impostata_il: '2026-12-02T09:00:00Z', impostata_da: 'utente-due' },
  { ...base, chiave: 'CLICKUP_RPM', descrizione: 'Richieste al minuto usate dal servizio', gruppo: 'Code', tipo: 'intero', min: 1, max: 10000, impostata: true, valore: 40, impostata_il: '2026-12-02T09:00:00Z', impostata_da: 'utente-due' },
  { ...base, chiave: 'CLICKUP_API_URL', descrizione: 'Indirizzo dell’API', gruppo: 'Code', tipo: 'url', lunghezza_max: 500, impostata: false },
  { ...base, chiave: 'TELEGRAM_BOT_TOKEN', descrizione: 'Token del bot degli avvisi', gruppo: 'Avvisi', segreta: true, impostata: false, revocata_il: '2026-12-03T08:00:00Z', revocata_da: 'utente-tre' },
];
const SEGRETO = 'segreto-di-prova-1234567890';

interface Richiesta {
  metodo: string;
  url: string;
  corpo?: { valore?: unknown };
}
type Risposta = { status: number; corpo: unknown };

const monta = (voci: Voce[] = VOCI, cifratura = true, getFallisce = false, extraLista: Record<string, unknown> = {}) => {
  const richieste: Richiesta[] = [];
  const toast: string[] = [];
  const conferme: { titolo: string; testo: string; ok: string; fn: () => void }[] = [];
  const riautenticazioni: unknown[] = [];
  const stato = { rispondi: (_r: Richiesta): Risposta | undefined => undefined, getFallisce, rispondiGet: (_r: Richiesta): Risposta | undefined => undefined, extraLista };
  const fetch = (url: string, init: { method: string; body?: string }) => {
    const r: Richiesta = { metodo: init.method, url, corpo: init.body ? (JSON.parse(init.body) as Richiesta['corpo']) : undefined };
    richieste.push(r);
    let x: Risposta;
    if (init.method === 'GET') x = stato.rispondiGet(r) ?? (stato.getFallisce ? { status: 500, corpo: { errore: 'errore del server' } } : { status: 200, corpo: { cifratura, voci, ...stato.extraLista } });
    else x = stato.rispondi(r) ?? { status: 200, corpo: voci.find((v) => url.endsWith(`/${v.chiave}`)) };
    // copia come farebbe la rete: il codice può modificare la risposta senza toccare i dati del test
    const corpoRete: unknown = x.corpo === undefined ? undefined : JSON.parse(JSON.stringify(x.corpo));
    return Promise.resolve({ ok: x.status < 300, status: x.status, json: () => Promise.resolve(corpoRete) });
  };
  const amb = {
    document: documento,
    fetch,
    window: {},
    location: { href: '' },
    NOMI_ICONE: {},
    I: () => new Nodo('svg'),
    avviso: (m: string) => void toast.push(m),
    chiedi: (titolo: string, testo: string, ok: string, fn: () => void) => void conferme.push({ titolo, testo, ok, fn }),
    riautentica: (d: unknown) => void riautenticazioni.push(d),
  };
  const nomi = ['T', 'add', 'E', 'enc', 'qs', 'chiama', 'api', 'sel', 'inp', 'btn', 'tag', 'vuoto', 'data', 'fallita', ...NOMI_IMP];
  const f = new Function(...Object.keys(amb), `'use strict';${nomi.map(blocco).join('\n')}\nreturn {${NOMI_IMP.map((n) => `${n}:${n}`).join(',')}};`)(...Object.values(amb)) as Record<string, (...a: unknown[]) => unknown>;
  const corpo = new Nodo('div');
  const pronto = f.imp_variabili!(corpo) as Promise<void>;
  return { f, corpo, pronto, richieste, toast, conferme, riautenticazioni, stato, posizione: amb.location };
};
const scrivi = (n: Nodo, v: string) => {
  n.value = v;
  n.dispatch('input');
};

describe('Impostazioni > Variabili: caricamento', () => {
  it('skeleton con stato di caricamento, poi la pagina; la richiesta è una GET sull’API', async () => {
    const t = monta();
    expect(t.corpo.getAttribute('aria-busy')).toBe('true');
    expect(tutti(t.corpo, (n) => n.className.startsWith('skel')).length).toBeGreaterThan(0);
    expect(t.corpo.textContent).toContain('Caricamento delle variabili');
    await t.pronto;
    expect(t.richieste).toEqual([{ metodo: 'GET', url: '/dashboard/api/impostazioni/variabili', corpo: undefined }]);
    expect(t.corpo.getAttribute('aria-busy')).toBeNull();
    expect(tutti(t.corpo, (n) => n.className.startsWith('skel'))).toHaveLength(0);
  });

  it('nota fissa in cima; voci raggruppate nell’ordine del servizio, con la chiave e lo stato di ognuna', async () => {
    const t = monta();
    await t.pronto;
    expect(t.corpo.textContent).toContain('I valori salvati qui prevalgono su quelli dell’ambiente e il servizio li legge quando si avvia: dopo ogni salvataggio si riavvia da solo');
    expect(gruppiVisibili(t.corpo)).toEqual(['Stripe', 'Pagamenti', 'Code', 'Avvisi']);
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_LIVEMODE', 'GC_TRIGGER_ACTION', 'CLICKUP_RPM', 'CLICKUP_API_URL', 'TELEGRAM_BOT_TOKEN']);
    const testo = (k: string) => riga(t.corpo, k).textContent;
    expect(testo('STRIPE_API_KEY')).toMatch(/Impostata il .+ da utente-uno/);
    expect(testo('STRIPE_LIVEMODE')).toContain('Non impostata: vale l’ambiente');
    expect(testo('TELEGRAM_BOT_TOKEN')).toMatch(/Revocata il .+ da utente-tre/);
    // la chiave resta un solo testo continuo (i punti di a capo sono elementi, non caratteri)
    expect(tutti(riga(t.corpo, 'CLICKUP_RPM'), (n) => n.tagName === 'code')[0]!.textContent).toBe('CLICKUP_RPM');
    // senza avviso di cifratura quando la chiave c’è
    expect(t.corpo.textContent).not.toContain('manca la chiave di cifratura');
  });

  it('errore di caricamento: messaggio e «Riprova», che ricarica e rimette il fuoco sulla ricerca', async () => {
    const t = monta(VOCI, true, true);
    await t.pronto;
    expect(tutti(t.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('Non riesco a caricare le variabili. errore del server');
    expect(t.corpo.getAttribute('aria-busy')).toBeNull();
    expect(righeVisibili(t.corpo)).toEqual([]);
    t.stato.getFallisce = false;
    bottone(t.corpo, 'Riprova').dispatch('click');
    expect(t.corpo.getAttribute('aria-busy')).toBe('true');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'GET')).toHaveLength(2);
    expect(righeVisibili(t.corpo)).toHaveLength(7);
    expect(attivo).toBe(tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]);
  });
});

describe('Impostazioni > Variabili: ricerca e filtri', () => {
  it('imp_var_filtra: parole su chiave e descrizione, senza maiuscole né accenti; i chip combinano con la ricerca', () => {
    const { f } = monta();
    const filtra = f.imp_var_filtra as (v: Voce[], q: string, fl: string) => Voce[];
    const k = (x: Voce[]) => x.map((v) => v.chiave);
    expect(k(filtra(VOCI, '', 'tutte'))).toHaveLength(7);
    expect(k(filtra(VOCI, 'clickup', 'tutte'))).toEqual(['CLICKUP_RPM', 'CLICKUP_API_URL']);
    expect(k(filtra(VOCI, 'clickup rpm', 'tutte'))).toEqual(['CLICKUP_RPM']);
    expect(k(filtra(VOCI, 'AL MINUTO', 'tutte'))).toEqual(['CLICKUP_RPM']);
    expect(k(filtra(VOCI, 'indirizzo dell’api', 'tutte'))).toEqual(['CLICKUP_API_URL']);
    expect(k(filtra(VOCI, 'API', 'tutte'))).toEqual(['STRIPE_API_KEY', 'CLICKUP_API_URL']);
    expect(k(filtra(VOCI, 'stripe', 'segreti'))).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET']);
    expect(k(filtra(VOCI, '', 'impostate'))).toEqual(['STRIPE_API_KEY', 'GC_TRIGGER_ACTION', 'CLICKUP_RPM']);
    expect(k(filtra(VOCI, '', 'non'))).toEqual(['STRIPE_WEBHOOK_SECRET', 'STRIPE_LIVEMODE', 'CLICKUP_API_URL', 'TELEGRAM_BOT_TOKEN']);
    expect(k(filtra(VOCI, 'zzz', 'tutte'))).toEqual([]);
  });

  it('un segreto con stato sconosciuto (cifratura spenta) non è né impostato né non impostato', () => {
    const { f } = monta();
    const filtra = f.imp_var_filtra as (v: Voce[], q: string, fl: string) => Voce[];
    const spento: Voce[] = [{ ...VOCI[0]!, impostata: undefined, impostata_il: undefined, stato: 'cifratura non configurata' }, VOCI[2]!];
    expect(filtra(spento, '', 'impostate')).toHaveLength(0);
    expect(filtra(spento, '', 'non').map((v) => v.chiave)).toEqual(['STRIPE_LIVEMODE']);
    expect(filtra(spento, '', 'segreti')).toHaveLength(1);
  });

  it('digitando nella ricerca restano solo le righe e i gruppi che corrispondono, con l’esito nella regione live', async () => {
    const t = monta();
    await t.pronto;
    const q = tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]!;
    scrivi(q, 'clickup');
    expect(righeVisibili(t.corpo)).toEqual(['CLICKUP_RPM', 'CLICKUP_API_URL']);
    expect(gruppiVisibili(t.corpo)).toEqual(['Code']);
    expect(tutti(t.corpo, (n) => n.getAttribute('role') === 'status' && n.className === 'sr' && n.getAttribute('aria-live') === 'polite')[0]!.textContent).toBe('2 variabili mostrate');
    scrivi(q, 'clickup rpm');
    expect(tutti(t.corpo, (n) => n.getAttribute('aria-live') === 'polite')[0]!.textContent).toBe('1 variabile mostrata');
    scrivi(q, 'nessunacorrispondenza');
    expect(righeVisibili(t.corpo)).toEqual([]);
    expect(t.corpo.textContent).toContain('Nessuna variabile trovata');
    // «Azzera ricerca e filtri» riporta tutto
    bottone(t.corpo, 'Azzera ricerca e filtri').dispatch('click');
    expect(q.value).toBe('');
    expect(righeVisibili(t.corpo)).toHaveLength(7);
  });

  it('i chip filtrano, mostrano i conteggi, segnano quello attivo con aria-pressed e si combinano con la ricerca', async () => {
    const t = monta();
    await t.pronto;
    const chip = (nome: string) => tutti(t.corpo, (n) => n.tagName === 'button' && n.className.startsWith('fchip') && n.textContent.startsWith(nome))[0]!;
    expect(chip('Tutte').textContent).toBe('Tutte 7');
    expect(chip('Impostate').textContent).toBe('Impostate 3');
    expect(chip('Non impostate').textContent).toBe('Non impostate 4');
    expect(chip('Segreti').textContent).toBe('Segreti 3');
    expect(chip('Tutte').getAttribute('aria-pressed')).toBe('true');
    chip('Segreti').dispatch('click');
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN']);
    expect(chip('Segreti').getAttribute('aria-pressed')).toBe('true');
    expect(chip('Segreti').className).toContain('on');
    expect(chip('Tutte').getAttribute('aria-pressed')).toBe('false');
    scrivi(tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]!, 'webhook');
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_WEBHOOK_SECRET']);
    chip('Impostate').dispatch('click');
    expect(righeVisibili(t.corpo)).toEqual([]);
    chip('Non impostate').dispatch('click');
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_WEBHOOK_SECRET']);
  });

  it('filtrare non butta via una modifica non salvata', async () => {
    const t = monta();
    await t.pronto;
    scrivi(ctrlDi(t.corpo, 'CLICKUP_RPM'), '90');
    const q = tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]!;
    scrivi(q, 'stripe');
    scrivi(q, '');
    expect(ctrlDi(t.corpo, 'CLICKUP_RPM').value).toBe('90');
  });
});

describe('Impostazioni > Variabili: editor per tipo e voci non segrete', () => {
  it('un editor adatto a ogni tipo, con nome accessibile che include la chiave', async () => {
    const t = monta();
    await t.pronto;
    const sw = ctrlDi(t.corpo, 'STRIPE_LIVEMODE');
    expect([sw.tagName, sw.getAttribute('type'), sw.getAttribute('role'), sw.checked]).toEqual(['input', 'checkbox', 'switch', false]);
    const en = ctrlDi(t.corpo, 'GC_TRIGGER_ACTION');
    expect(en.tagName).toBe('select');
    expect(en.value).toBe('paid_out');
    expect(en.opzioni().map((o) => o.value)).toEqual(['', 'confirmed', 'paid_out']);
    const n = ctrlDi(t.corpo, 'CLICKUP_RPM');
    expect([n.getAttribute('type'), n.getAttribute('min'), n.getAttribute('max'), n.value]).toEqual(['number', '1', '10000', '40']);
    expect(ctrlDi(t.corpo, 'CLICKUP_API_URL').getAttribute('type')).toBe('url');
    for (const v of VOCI) {
      const c = ctrlDi(t.corpo, v.chiave);
      expect(c.getAttribute('aria-labelledby'), v.chiave).toContain(`imp-k-${v.chiave}`);
      expect(tutti(t.corpo, (x) => x.getAttribute('id') === `imp-k-${v.chiave}`), v.chiave).toHaveLength(1);
    }
  });

  it('Salva resta spento finché non c’è una modifica; Annulla compare solo con una modifica e la toglie', async () => {
    const t = monta();
    await t.pronto;
    const r = riga(t.corpo, 'CLICKUP_RPM');
    expect(bottone(r, 'Salva').disabled).toBe(true);
    expect(bottoni(r, 'Annulla')).toHaveLength(0);
    scrivi(ctrlDi(r, 'CLICKUP_RPM'), '60');
    expect(bottone(r, 'Salva').disabled).toBe(false);
    bottone(r, 'Annulla').dispatch('click');
    expect(ctrlDi(r, 'CLICKUP_RPM').value).toBe('40');
    expect(bottone(r, 'Salva').disabled).toBe(true);
    expect(bottoni(r, 'Annulla')).toHaveLength(0);
  });

  it('Salva invia il tipo giusto (numero, testo, sì/no) a PUT sul percorso della chiave e aggiorna la riga con la risposta', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = (r) => ({ status: 200, corpo: { ...VOCI.find((v) => r.url.endsWith(`/${v.chiave}`))!, impostata: true, valore: r.corpo!.valore, impostata_il: '2026-12-05T10:00:00Z', impostata_da: 'utente-uno' } });
    const r = riga(t.corpo, 'CLICKUP_RPM');
    scrivi(ctrlDi(r, 'CLICKUP_RPM'), ' 60 ');
    bottone(r, 'Salva').dispatch('click');
    const sw = ctrlDi(t.corpo, 'STRIPE_LIVEMODE');
    sw.checked = true;
    sw.dispatch('change');
    bottone(riga(t.corpo, 'STRIPE_LIVEMODE'), 'Salva').dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'PUT')).toEqual([
      { metodo: 'PUT', url: '/dashboard/api/impostazioni/variabili/CLICKUP_RPM', corpo: { valore: 60 } },
      { metodo: 'PUT', url: '/dashboard/api/impostazioni/variabili/STRIPE_LIVEMODE', corpo: { valore: true } },
    ]);
    expect(t.toast).toEqual(['CLICKUP_RPM salvata', 'STRIPE_LIVEMODE salvata']);
    expect(riga(t.corpo, 'CLICKUP_RPM').textContent).toContain('Impostata il');
    expect(bottone(riga(t.corpo, 'CLICKUP_RPM'), 'Salva').disabled).toBe(true);
    expect(attivo).toBe(ctrlDi(t.corpo, 'STRIPE_LIVEMODE'));
    // il conteggio dei chip segue
    expect(tutti(t.corpo, (n) => n.className.startsWith('fchip') && n.textContent.startsWith('Impostate'))[0]!.textContent).toBe('Impostate 4');
  });

  it('validazione lato client come il servizio: intero, intervallo, enum, url; se non vale non parte nessuna richiesta', async () => {
    const t = monta();
    await t.pronto;
    const err = (k: string) => tutti(riga(t.corpo, k), (n) => n.getAttribute('role') === 'alert')[0]!.textContent;
    const prova = (k: string, valore: string) => {
      scrivi(ctrlDi(t.corpo, k), valore);
      bottone(riga(t.corpo, k), 'Salva').dispatch('click');
      return err(k);
    };
    expect(prova('CLICKUP_RPM', '0')).toBe('Il valore deve essere tra 1 e 10000');
    expect(prova('CLICKUP_RPM', '10001')).toBe('Il valore deve essere tra 1 e 10000');
    expect(prova('CLICKUP_RPM', '1.5')).toBe('Il valore deve essere un numero intero');
    expect(ctrlDi(t.corpo, 'CLICKUP_RPM').getAttribute('aria-invalid')).toBe('true');
    expect(prova('CLICKUP_API_URL', 'http://esempio.invalid')).toBe('Serve un indirizzo https (http solo dentro il cluster)');
    expect(prova('CLICKUP_API_URL', 'https://utente:pw@esempio.invalid')).toBe('Niente credenziali nell’indirizzo');
    expect(prova('CLICKUP_API_URL', 'non un indirizzo')).toBe('Indirizzo non valido');
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
    // un valore corretto toglie l'errore e invia
    scrivi(ctrlDi(t.corpo, 'CLICKUP_RPM'), '45');
    bottone(riga(t.corpo, 'CLICKUP_RPM'), 'Salva').dispatch('click');
    expect(err('CLICKUP_RPM')).toBe('');
    expect(ctrlDi(t.corpo, 'CLICKUP_RPM').getAttribute('aria-invalid')).toBeNull();
    const { f } = t;
    const errore = f.imp_var_errore as (v: Voce, raw: unknown) => string;
    expect(errore(VOCI[3]!, 'altro')).toBe('Valori ammessi: confirmed, paid_out');
    expect(errore(VOCI[3]!, 'confirmed')).toBe('');
    expect(errore(VOCI[5]!, 'http://servizio.ns.svc.cluster.local/x')).toBe('');
    expect(errore(VOCI[5]!, 'http://localhost:4381')).toBe('');
    expect(errore({ ...VOCI[5]!, tipo: 'testo' }, '   ')).toMatch(/non può essere vuoto/);
    expect(errore({ ...VOCI[5]!, tipo: 'testo' }, 'a\u0007b')).toBe('Il valore contiene caratteri non ammessi');
  });

  it('un errore del servizio compare vicino al campo senza il prefisso della chiave, con aria-invalid, e il campo non perde il valore', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 400, corpo: { errore: 'CLICKUP_RPM: il valore deve essere tra 1 e 10000' } });
    const r = riga(t.corpo, 'CLICKUP_RPM');
    scrivi(ctrlDi(r, 'CLICKUP_RPM'), '60');
    bottone(r, 'Salva').dispatch('click');
    await flush();
    expect(tutti(r, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('Il valore deve essere tra 1 e 10000');
    expect(ctrlDi(r, 'CLICKUP_RPM').getAttribute('aria-invalid')).toBe('true');
    expect(ctrlDi(r, 'CLICKUP_RPM').value).toBe('60');
    expect(ctrlDi(r, 'CLICKUP_RPM').disabled).toBe(false);
    expect(bottone(r, 'Salva').disabled).toBe(false);
  });

  it('Ripristina chiede conferma e solo dopo la conferma parte la DELETE; senza conferma niente', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 200, corpo: { ...VOCI[4]!, impostata: false, valore: undefined } });
    const r = riga(t.corpo, 'CLICKUP_RPM');
    bottone(r, 'Ripristina').dispatch('click');
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([]);
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.titolo).toContain('CLICKUP_RPM');
    expect(t.conferme[0]!.testo).toContain('ambiente');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([]); // annullata: nessuna richiesta
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([{ metodo: 'DELETE', url: '/dashboard/api/impostazioni/variabili/CLICKUP_RPM', corpo: undefined }]);
    expect(t.toast).toEqual(['CLICKUP_RPM ripristinata']);
    expect(riga(t.corpo, 'CLICKUP_RPM').textContent).toContain('Non impostata: vale l’ambiente');
    expect(bottoni(riga(t.corpo, 'CLICKUP_RPM'), 'Ripristina')).toHaveLength(0);
  });

  it('401 con rifai_login: si apre la riautenticazione, nessun errore nel campo, i pulsanti tornano attivi', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 401, corpo: { errore: 'conferma di nuovo l’accesso', rifai_login: true, url_login: '/dashboard/login?riautentica=1' } });
    const r = riga(t.corpo, 'CLICKUP_RPM');
    scrivi(ctrlDi(r, 'CLICKUP_RPM'), '60');
    bottone(r, 'Salva').dispatch('click');
    await flush();
    expect(t.riautenticazioni).toHaveLength(1);
    expect(tutti(r, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('');
    expect(bottone(r, 'Salva').disabled).toBe(false);
  });
});

describe('Impostazioni > Variabili: segreti di sola scrittura', () => {
  const campoSegreto = (t: ReturnType<typeof monta>, k: string) => ctrlDi(riga(t.corpo, k), k);

  it('campo password di sola scrittura: autocomplete spento, mai precompilato, nessuna etichetta che chieda o mostri il valore', async () => {
    const t = monta();
    await t.pronto;
    for (const k of ['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN']) {
      const c = campoSegreto(t, k);
      expect([c.getAttribute('type'), c.getAttribute('autocomplete'), c.value, c.getAttribute('spellcheck')], k).toEqual(['password', 'new-password', '', 'false']);
    }
    expect(bottone(riga(t.corpo, 'STRIPE_API_KEY'), 'Sostituisci')).toBeDefined();
    expect(bottone(riga(t.corpo, 'STRIPE_API_KEY'), 'Revoca')).toBeDefined();
    expect(bottone(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Imposta')).toBeDefined();
    expect(bottoni(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Revoca')).toHaveLength(0); // niente da revocare
    expect(bottone(riga(t.corpo, 'TELEGRAM_BOT_TOKEN'), 'Imposta')).toBeDefined(); // revocata: si reimposta
  });

  it('non si legge mai «valore» di un segreto: una risposta con un valore di troppo non arriva né al testo né agli attributi né ai campi', async () => {
    const trappola = 'TRAPPOLA-NON-DEVE-COMPARIRE';
    const voci = VOCI.map((v) => (v.segreta ? { ...v, valore: trappola } : v));
    const t = monta(voci);
    await t.pronto;
    expect(tuttiITesti(t.corpo)).not.toContain(trappola);
    // nemmeno dopo una scrittura: la risposta del PUT porta il valore di troppo e la riga rifatta non lo mostra
    t.stato.rispondi = () => ({ status: 200, corpo: { ...voci[1]!, impostata: true, impostata_il: '2026-12-05T10:00:00Z', impostata_da: 'utente-uno', valore: trappola } });
    scrivi(campoSegreto(t, 'STRIPE_WEBHOOK_SECRET'), SEGRETO);
    bottone(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Imposta').dispatch('click');
    t.conferme[0]!.fn();
    await flush();
    expect(tuttiITesti(t.corpo)).not.toContain(trappola);
    expect(tuttiITesti(t.corpo)).not.toContain(SEGRETO);
    // nel sorgente: nessuna lettura di .valore fuori dalle voci non segrete (solo imp_var_controllo, ramo non segreto)
    const righe = IMP_VARIABILI.split('\n').filter((l) => /\.valore\b/.test(l) && !l.trim().startsWith('//'));
    for (const l of righe) expect(l, l).toMatch(/v\.valore|\{valore:|nuova/);
    expect(blocco('imp_var_stato')).not.toMatch(/\.valore\b/);
    expect(blocco('imp_var_riga')).not.toMatch(/\.valore\b/);
  });

  it('Imposta: validazione, poi conferma; il PUT parte solo dopo la conferma e il campo è vuoto subito dopo l’invio (successo)', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 200, corpo: { ...VOCI[1]!, impostata: true, impostata_il: '2026-12-05T10:00:00Z', impostata_da: 'utente-uno' } });
    const k = 'STRIPE_WEBHOOK_SECRET';
    scrivi(campoSegreto(t, k), SEGRETO);
    bottone(riga(t.corpo, k), 'Imposta').dispatch('click');
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.testo).toContain('non si potrà più leggere');
    expect(t.richieste.filter((x) => x.metodo === 'PUT')).toEqual([]); // niente prima della conferma
    const campo = campoSegreto(t, k);
    expect(campo.value).toBe(SEGRETO); // finché non si conferma il campo resta com'è
    t.conferme[0]!.fn();
    expect(campo.value).toBe(''); // subito, prima ancora della risposta
    expect(t.richieste.filter((x) => x.metodo === 'PUT')).toEqual([{ metodo: 'PUT', url: `/dashboard/api/impostazioni/variabili/${k}`, corpo: { valore: SEGRETO } }]);
    await flush();
    expect(campoSegreto(t, k).value).toBe('');
    expect(riga(t.corpo, k).textContent).toMatch(/Impostata il .+ da utente-uno/);
    expect(bottone(riga(t.corpo, k), 'Sostituisci')).toBeDefined();
    expect(t.toast).toEqual([`${k} impostata`]);
    expect(tuttiITesti(t.corpo)).not.toContain(SEGRETO);
    expect(t.toast.join(' ')).not.toContain(SEGRETO);
  });

  it('il campo si svuota subito anche se il servizio risponde con un errore (400, 503, rete) e il valore non compare mai nella pagina', async () => {
    for (const risposta of [{ status: 400, corpo: { errore: 'STRIPE_API_KEY: valore troppo corto (almeno 16 caratteri)' } }, { status: 503, corpo: { errore: 'cifratura non configurata' } }, { status: 500, corpo: {} }]) {
      const t = monta();
      await t.pronto;
      t.stato.rispondi = () => risposta;
      const k = 'STRIPE_API_KEY';
      scrivi(campoSegreto(t, k), SEGRETO);
      bottone(riga(t.corpo, k), 'Sostituisci').dispatch('click');
      expect(t.conferme[0]!.testo).toContain('sovrascritto');
      t.conferme[0]!.fn();
      const campo = campoSegreto(t, k);
      expect(campo.value, String(risposta.status)).toBe('');
      await flush();
      expect(campoSegreto(t, k).value).toBe('');
      expect(tutti(riga(t.corpo, k), (n) => n.getAttribute('role') === 'alert')[0]!.textContent.length).toBeGreaterThan(0);
      expect(campoSegreto(t, k).getAttribute('aria-invalid')).toBe('true');
      expect(tuttiITesti(t.corpo)).not.toContain(SEGRETO);
      expect(t.toast).toEqual([]);
      expect(bottone(riga(t.corpo, k), 'Sostituisci').disabled).toBe(false);
    }
    // il servizio non ha ricevuto altro che il valore nel corpo del PUT
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 400, corpo: { errore: 'x' } });
    scrivi(campoSegreto(t, 'STRIPE_API_KEY'), SEGRETO);
    bottone(riga(t.corpo, 'STRIPE_API_KEY'), 'Sostituisci').dispatch('click');
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => JSON.stringify(x).includes(SEGRETO))).toEqual([{ metodo: 'PUT', url: '/dashboard/api/impostazioni/variabili/STRIPE_API_KEY', corpo: { valore: SEGRETO } }]);
  });

  it('un valore che non passa il controllo (troppo corto) non parte, il campo si svuota e non si apre la conferma', async () => {
    const t = monta();
    await t.pronto;
    const k = 'STRIPE_WEBHOOK_SECRET';
    scrivi(campoSegreto(t, k), 'corto');
    bottone(riga(t.corpo, k), 'Imposta').dispatch('click');
    expect(t.conferme).toHaveLength(0);
    expect(campoSegreto(t, k).value).toBe('');
    expect(tutti(riga(t.corpo, k), (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('Valore troppo corto (almeno 8 caratteri)');
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
  });

  it('Invio nel campo equivale a Imposta (apre la conferma, non invia)', async () => {
    const t = monta();
    await t.pronto;
    scrivi(campoSegreto(t, 'STRIPE_WEBHOOK_SECRET'), SEGRETO);
    campoSegreto(t, 'STRIPE_WEBHOOK_SECRET').dispatch('keydown', { key: 'Enter' });
    expect(t.conferme).toHaveLength(1);
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
  });

  it('Revoca: la DELETE parte solo dopo la conferma; annullando non parte nulla', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 200, corpo: { ...VOCI[0]!, impostata: false, impostata_il: undefined, revocata_il: '2026-12-05T10:00:00Z', revocata_da: 'utente-uno' } });
    const k = 'STRIPE_API_KEY';
    bottone(riga(t.corpo, k), 'Revoca').dispatch('click');
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.titolo).toContain(k);
    expect(t.conferme[0]!.testo).toContain('non si può recuperare');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([]);
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([{ metodo: 'DELETE', url: `/dashboard/api/impostazioni/variabili/${k}`, corpo: undefined }]);
    expect(t.toast).toEqual([`${k} revocata`]);
    expect(riga(t.corpo, k).textContent).toMatch(/Revocata il .+ da utente-uno/);
    expect(bottoni(riga(t.corpo, k), 'Revoca')).toHaveLength(0);
    expect(campoSegreto(t, k).value).toBe('');
  });

  it('401 con rifai_login su un segreto: riautenticazione, il campo resta vuoto', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 401, corpo: { errore: 'conferma di nuovo l’accesso', rifai_login: true, url_login: '/dashboard/login?riautentica=1' } });
    scrivi(campoSegreto(t, 'STRIPE_WEBHOOK_SECRET'), SEGRETO);
    bottone(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Imposta').dispatch('click');
    t.conferme[0]!.fn();
    await flush();
    expect(t.riautenticazioni).toHaveLength(1);
    expect(campoSegreto(t, 'STRIPE_WEBHOOK_SECRET').value).toBe('');
    expect(tuttiITesti(t.corpo)).not.toContain(SEGRETO);
  });
});

describe('Impostazioni > Variabili: cifratura non configurata', () => {
  const voci: Voce[] = VOCI.map((v) => (v.segreta ? { ...v, impostata: undefined, impostata_il: undefined, impostata_da: undefined, revocata_il: undefined, revocata_da: undefined, stato: 'cifratura non configurata' } : v));

  it('avviso in cima con il testo richiesto; i segreti sono disabilitati (campo e pulsanti), le voci non segrete restano utilizzabili', async () => {
    const t = monta(voci, false);
    await t.pronto;
    expect(t.corpo.textContent).toContain('I segreti non si possono salvare: manca la chiave di cifratura nel Secret');
    for (const k of ['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN']) {
      const r = riga(t.corpo, k);
      expect(ctrlDi(r, k).disabled, k).toBe(true);
      const b = tutti(r, (n) => n.tagName === 'button');
      expect(b.length, k).toBeGreaterThan(0);
      for (const x of b) expect(x.disabled, `${k} ${x.textContent}`).toBe(true);
      expect(r.textContent).toContain('Stato non disponibile: manca la chiave di cifratura');
    }
    for (const k of ['STRIPE_LIVEMODE', 'GC_TRIGGER_ACTION', 'CLICKUP_RPM', 'CLICKUP_API_URL']) expect(ctrlDi(t.corpo, k).disabled, k).toBe(false);
    scrivi(ctrlDi(t.corpo, 'CLICKUP_RPM'), '50');
    expect(bottone(riga(t.corpo, 'CLICKUP_RPM'), 'Salva').disabled).toBe(false);
  });

  it('con i segreti spenti nemmeno un clic (o Invio) manda richieste', async () => {
    const t = monta(voci, false);
    await t.pronto;
    const r = riga(t.corpo, 'STRIPE_WEBHOOK_SECRET');
    for (const b of tutti(r, (n) => n.tagName === 'button')) b.dispatch('click');
    ctrlDi(r, 'STRIPE_WEBHOOK_SECRET').dispatch('keydown', { key: 'Enter' });
    expect(t.conferme).toHaveLength(0);
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
  });

  it('i segreti di stato sconosciuto non finiscono tra «Impostate» né tra «Non impostate»', async () => {
    const t = monta(voci, false);
    await t.pronto;
    const chip = (nome: string) => tutti(t.corpo, (n) => n.className.startsWith('fchip') && n.textContent.startsWith(nome))[0]!;
    expect(chip('Impostate').textContent).toBe('Impostate 2');
    expect(chip('Non impostate').textContent).toBe('Non impostate 2');
    expect(chip('Segreti').textContent).toBe('Segreti 3');
  });
});

describe('Impostazioni > Variabili: limiti di lunghezza dal servizio', () => {
  it('segreti: il minimo è quello della voce (lunghezza_min), 8 se il servizio non lo dice', () => {
    const { f } = monta();
    const errore = f.imp_var_errore as (v: Voce, raw: unknown) => string;
    const k16 = { ...VOCI[0]!, lunghezza_min: 16 };
    expect(errore(k16, 'a'.repeat(15))).toBe('Valore troppo corto (almeno 16 caratteri)');
    expect(errore(k16, ` ${'a'.repeat(15)} `)).toBe('Valore troppo corto (almeno 16 caratteri)'); // gli spazi ai lati non contano, come sul servizio
    expect(errore(k16, 'a'.repeat(16))).toBe('');
    const senza = { ...VOCI[0]!, lunghezza_min: undefined };
    expect(errore(senza, 'a'.repeat(7))).toBe('Valore troppo corto (almeno 8 caratteri)');
    expect(errore(senza, 'a'.repeat(8))).toBe('');
    expect(errore(senza, 'a'.repeat(4097))).toBe('Valore troppo lungo (al massimo 4096 caratteri)');
  });

  it('testo e url: il massimo è quello della voce (lunghezza_max), 5000 se il servizio non lo dice', () => {
    const { f } = monta();
    const errore = f.imp_var_errore as (v: Voce, raw: unknown) => string;
    const t10 = { ...VOCI[5]!, tipo: 'testo', lunghezza_max: 10 };
    expect(errore(t10, 'a'.repeat(10))).toBe('');
    expect(errore(t10, 'a'.repeat(11))).toBe('Valore troppo lungo (al massimo 10 caratteri)');
    expect(errore({ ...t10, lunghezza_max: undefined }, 'a'.repeat(5000))).toBe('');
    expect(errore({ ...t10, lunghezza_max: undefined }, 'a'.repeat(5001))).toBe('Valore troppo lungo (al massimo 5000 caratteri)');
  });

  it('nella pagina: un segreto di 10 caratteri è troppo corto per una voce da 16 e non parte nulla', async () => {
    const t = monta();
    await t.pronto;
    scrivi(ctrlDi(t.corpo, 'STRIPE_API_KEY'), 'a'.repeat(10));
    bottone(riga(t.corpo, 'STRIPE_API_KEY'), 'Sostituisci').dispatch('click');
    expect(t.conferme).toHaveLength(0);
    expect(tutti(riga(t.corpo, 'STRIPE_API_KEY'), (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('Valore troppo corto (almeno 16 caratteri)');
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
  });
});

describe('Impostazioni > Variabili: casi limite delle azioni', () => {
  it('il segreto diventa troppo corto tra il clic e la conferma: nessuna richiesta, il campo si svuota e l’errore è vicino al campo', async () => {
    const t = monta();
    await t.pronto;
    const k = 'STRIPE_API_KEY';
    scrivi(ctrlDi(t.corpo, k), 'a'.repeat(20));
    bottone(riga(t.corpo, k), 'Sostituisci').dispatch('click');
    expect(t.conferme).toHaveLength(1);
    ctrlDi(t.corpo, k).value = 'a'.repeat(10); // il campo cambia mentre la finestra di conferma è aperta
    t.conferme[0]!.fn();
    expect(ctrlDi(t.corpo, k).value).toBe('');
    await flush();
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
    expect(tutti(riga(t.corpo, k), (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('Valore troppo corto (almeno 16 caratteri)');
    expect(ctrlDi(t.corpo, k).getAttribute('aria-invalid')).toBe('true');
    expect(bottone(riga(t.corpo, k), 'Sostituisci').disabled).toBe(false);
    expect(t.toast).toEqual([]);
  });

  it('Ripristina con una modifica non salvata: la conferma lo dice, parte la DELETE (mai un PUT) e la modifica non resta', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 200, corpo: { ...VOCI[4]!, impostata: false, valore: undefined } });
    const r = riga(t.corpo, 'CLICKUP_RPM');
    scrivi(ctrlDi(r, 'CLICKUP_RPM'), '90');
    bottone(r, 'Ripristina').dispatch('click');
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.testo).toContain('Le modifiche non salvate andranno perse.');
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([{ metodo: 'DELETE', url: '/dashboard/api/impostazioni/variabili/CLICKUP_RPM', corpo: undefined }]);
    const nuova = riga(t.corpo, 'CLICKUP_RPM');
    expect(ctrlDi(nuova, 'CLICKUP_RPM').value).toBe('');
    expect(bottone(nuova, 'Salva').disabled).toBe(true);
    expect(nuova.textContent).toContain('Non impostata: vale l’ambiente');
  });

  it('Ripristina senza modifiche non parla di modifiche perse', async () => {
    const t = monta();
    await t.pronto;
    bottone(riga(t.corpo, 'CLICKUP_RPM'), 'Ripristina').dispatch('click');
    expect(t.conferme[0]!.testo).not.toContain('non salvate');
  });
});

describe('Impostazioni > Variabili: errore di campo (.imp-err)', () => {
  const CSS = _perTest.CSS;
  const lum = (h: string): number => {
    const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
  };
  const contrasto = (a: string, b: string): number => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };
  const token = (blocco: string, nome: string): string => {
    const m = new RegExp(`${nome}:#([0-9a-fA-F]{3,6})[;}]`).exec(blocco);
    expect(m, `manca il token ${nome}`).not.toBeNull();
    const h = m![1]!;
    return '#' + (h.length === 3 ? [...h].map((c) => c + c).join('') : h);
  };
  const regola = /(?:^|\})\.imp-err\{([^}]*)\}/m.exec(CSS);

  it('la classe esiste, va a capo (niente nowrap, altezza fissa o ellissi), usa il corpo da 14 px e il colore d’errore del tema', () => {
    expect(regola, 'manca .imp-err').not.toBeNull();
    const r = regola![1]!;
    expect(r).toContain('display:flex');
    expect(r).toContain('align-items:flex-start');
    expect(r).toContain('font:var(--t-body)');
    expect(r).toContain('color:var(--redInk)');
    expect(r).not.toMatch(/nowrap|height|ellipsis|overflow:\s*hidden/);
    expect(CSS).toMatch(/--t-body:400 14px\//);
    // nessuna regola di .imp-err, nemmeno nelle query di larghezza, toglie l'a capo
    for (const m of CSS.matchAll(/\.imp-err[^{]*\{([^}]*)\}/g)) expect(m[1]).not.toMatch(/nowrap|ellipsis|height/);
  });

  it('contrasto AA (4,5:1) del colore d’errore sui fondi dove può comparire, nei due temi e nel tema automatico con sistema scuro', () => {
    const chiaro = /:root,html\[data-tema="chiaro"\]\{([^}]*)\}/.exec(CSS)![1]!;
    const scuro = /html\[data-tema="scuro"\]\{([^}]*)\}/.exec(CSS)![1]!;
    const autoScuro = /@media \(prefers-color-scheme:dark\)\{\s*html\[data-tema="auto"\]\{([^}]*)\}/.exec(CSS)![1]!;
    for (const [tema, t] of [['chiaro', chiaro], ['scuro', scuro], ['auto scuro', autoScuro]] as const)
      for (const fondo of ['--sup', '--hov', '--bg', '--sup2']) expect(contrasto(token(t, '--redInk'), token(t, fondo)), `${tema} --redInk su ${fondo}`).toBeGreaterThanOrEqual(4.5);
  });

  it('l’errore di una riga usa .imp-err con il testo intero (non più il banner a una riga)', async () => {
    const t = monta();
    await t.pronto;
    const lungo = 'il valore deve essere tra 1 e 10000, controlla anche che il numero sia intero e senza spazi';
    t.stato.rispondi = () => ({ status: 400, corpo: { errore: `CLICKUP_RPM: ${lungo}` } });
    const r = riga(t.corpo, 'CLICKUP_RPM');
    scrivi(ctrlDi(r, 'CLICKUP_RPM'), '60');
    bottone(r, 'Salva').dispatch('click');
    await flush();
    const e = tutti(r, (n) => n.className === 'imp-err');
    expect(e).toHaveLength(1);
    expect(e[0]!.textContent).toBe(lungo.charAt(0).toUpperCase() + lungo.slice(1));
    expect(tutti(r, (n) => n.className.includes('ag-ban'))).toHaveLength(0);
    expect(IMP_VARIABILI).not.toContain('ag-ban');
  });
});

describe('Impostazioni > Variabili: regole del portale per questo file', () => {
  it('nello script, niente innerHTML, stili in linea, backtick, "${", console né nomi di attività, host o dati di esempio', () => {
    expect(IMP_VARIABILI).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|style=|style:|setAttribute\(['"]style|console\./);
    expect(IMP_VARIABILI).not.toMatch(/heyciar|serrandasu|gazzolaelia|example\.org|@locale|Rossi/i);
    expect(IMP_VARIABILI).not.toMatch(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(IMP_VARIABILI).not.toContain('`');
    expect(IMP_VARIABILI).not.toContain('${');
    expect(S.split('innerHTML').length - 1).toBe(1);
  });

  it('tutte le funzioni hanno il prefisso imp_ e stanno nello script prima dell’avvio; ogni chiamata di rete ha la sua gestione dell’errore', () => {
    expect(NOMI_IMP.length).toBeGreaterThan(10);
    for (const n of NOMI_IMP) {
      expect(S).toContain(`function ${n}(`);
      expect(S.indexOf(`function ${n}(`)).toBeLessThan(S.indexOf('function avvia('));
    }
    expect([...IMP_VARIABILI.matchAll(/^function ([a-z_]+)\(/gm)].every((m) => m[1]!.startsWith('imp_'))).toBe(true);
    // ogni chiama() è dentro un percorso che finisce in imp_var_esegui (then con errore) oppure ha il suo catch
    expect(IMP_VARIABILI.match(/api\(/g)!.length).toBe(2); // elenco delle variabili e verifica delle integrazioni
    expect(blocco('imp_var_carica')).toContain('.catch(');
    expect(blocco('imp_var_verifica')).toMatch(/\.then\(function\(d\)[\s\S]*function\(e\)/);
    expect(blocco('imp_var_giro')).toMatch(/\.then\(function\(d\)[\s\S]*function\(e\)/);
    expect(blocco('imp_var_esegui')).toMatch(/\.then\(function\(nuova\)[\s\S]*function\(e\)/);
  });

  it('il tasto Invio sul campo non è gestito per l’interruttore, e il campo segreto non ha mai l’attributo value', () => {
    const r = blocco('imp_var_controllo');
    expect(r).toContain("type:'password'");
    expect(r).not.toMatch(/value:/);
    expect(blocco('imp_var_riga')).toContain("c.ctrl.type!=='checkbox'");
  });
});

// ------------------------------------------------------------------ variabili attive (#91, #100): origine, riavvio, verifica delle integrazioni
describe('Impostazioni > Variabili: variabili attive', () => {
  afterEach(() => void vi.useRealTimers());
  const URL_SERVIZIO = '/dashboard/api/impostazioni/variabili/servizio';
  const URL_STATO = '/dashboard/api/impostazioni/variabili/stato';
  const ESITI = {
    controllato_il: '2026-12-12T08:30:00Z',
    integrazioni: [
      { id: 'clickup', nome: 'ClickUp', esito: 'ok', origine: 'env' },
      { id: 'stripe', nome: 'Stripe', esito: 'errore', motivo: 'credenziali rifiutate', origine: 'db' },
      { id: 'telegram', nome: 'Telegram', esito: 'non_configurata', origine: 'nessuna' },
      { id: 'brevo', nome: 'Email (Brevo)', esito: 'non_verificabile', motivo: 'configurata, ma non si può provare senza inviare un messaggio', origine: 'mista' },
    ],
  };
  const salvaRpm = (t: ReturnType<typeof monta>) => {
    t.stato.rispondi = (r) => ({ status: 200, corpo: { ...VOCI.find((v) => r.url.endsWith(`/${v.chiave}`))!, impostata: true, valore: r.corpo!.valore, riavvio: true } });
    const r = riga(t.corpo, 'CLICKUP_RPM');
    scrivi(ctrlDi(r, 'CLICKUP_RPM'), '60');
    bottone(r, 'Salva').dispatch('click');
  };
  /** Risposte di /servizio in sequenza (ultima ripetuta); `null` = servizio spento (errore 502). */
  const servizio = (t: ReturnType<typeof monta>, sequenza: (string | null)[]) => {
    let n = 0;
    t.stato.rispondiGet = (r) => {
      if (r.url === URL_SERVIZIO) {
        const x = sequenza[Math.min(n++, sequenza.length - 1)];
        return x === null ? { status: 502, corpo: { errore: 'bad gateway' } } : { status: 200, corpo: { avvio_id: x, avviato_il: '2026-12-12T08:00:00Z', riavvio_in_attesa: true } };
      }
      if (r.url === URL_STATO) return { status: 200, corpo: ESITI };
      return undefined;
    };
  };
  const chiamate = (t: ReturnType<typeof monta>, url: string) => t.richieste.filter((x) => x.url === url).length;

  it('per ogni variabile dice da dove viene il valore in uso (portale, ambiente, scartata, salvata ma non ancora in uso) senza mai mostrare valori', async () => {
    const voci: Voce[] = [
      { ...VOCI[0]!, origine: 'db' } as Voce,
      { ...VOCI[4]!, origine: 'env' } as Voce,
      { ...VOCI[3]!, origine: 'env', scartata: 'non_valido' } as Voce,
      { ...VOCI[2]!, origine: 'env' } as Voce,
      { ...VOCI[5]!, origine: 'nessuna' } as Voce,
      { ...VOCI[1]!, origine: 'db' } as Voce,
      { ...VOCI[6]! },
    ];
    const t = monta(voci);
    await t.pronto;
    const uso = (k: string) => tutti(riga(t.corpo, k), (n) => n.getAttribute('id') === `imp-u-${k}`)[0]?.textContent ?? '';
    expect(uso('STRIPE_API_KEY')).toBe('In uso' + 'In uso: valore del portale');
    expect(uso('CLICKUP_RPM')).toBe('In attesa' + 'Salvata, non ancora in uso: lo sarà dopo il riavvio');
    expect(uso('GC_TRIGGER_ACTION')).toMatch(/^Scartata.*non valido.*vale l’ambiente/);
    expect(uso('STRIPE_LIVEMODE')).toBe('In uso' + 'In uso: valore dell’ambiente');
    expect(uso('CLICKUP_API_URL')).toContain('predefinito del servizio');
    expect(uso('STRIPE_WEBHOOK_SECRET')).toBe('In attesa' + 'Ancora in uso fino al riavvio: il valore del portale è stato tolto');
    expect(uso('TELEGRAM_BOT_TOKEN')).toBe(''); // il servizio non ha mandato l'origine: nessuna riga
    // il campo descrive anche la riga di origine, e nessun valore compare nella pagina
    expect(ctrlDi(t.corpo, 'STRIPE_API_KEY').getAttribute('aria-describedby')).toContain('imp-u-STRIPE_API_KEY');
  });

  it('il testo in cima parla del riavvio automatico e dell’ambiente come ripiego', async () => {
    const t = monta();
    await t.pronto;
    expect(t.corpo.textContent).toContain('dopo ogni salvataggio si riavvia da solo');
    expect(t.corpo.textContent).toContain('Se un valore del portale non è valido, il servizio usa quello dell’ambiente e ti avvisa.');
    expect(t.corpo.textContent).not.toContain('oggi vale ancora l’ambiente');
  });

  it('se la configurazione con i valori del portale non si caricava, lo dice in cima', async () => {
    const t = monta(VOCI, true, false, { ripiego: true });
    await t.pronto;
    expect(t.corpo.textContent).toContain('Valori del portale non in uso');
    expect(t.corpo.textContent).toContain('il servizio usa solo l’ambiente');
  });

  it('dopo il salvataggio: «Riavvio in corso», attesa del processo nuovo (cambia avvio_id), poi ricarica la pagina e mostra l’esito delle integrazioni', async () => {
    vi.useFakeTimers();
    const t = monta(VOCI, true, false, { servizio: { avvio_id: 'processo-1' } });
    servizio(t, ['processo-1', null, 'processo-2']);
    await t.pronto;
    salvaRpm(t);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.toast).toEqual(['CLICKUP_RPM salvata']);
    expect(t.corpo.textContent).toContain('Riavvio in corso');
    expect(t.corpo.textContent).toContain('la pagina si aggiorna da sola');
    const annuncio = tutti(t.corpo, (n) => n.getAttribute('role') === 'status' && n.getAttribute('aria-live') === 'polite' && n.textContent === 'Riavvio del servizio in corso');
    expect(annuncio).toHaveLength(1);
    // prima prova a 3 s: ancora il processo vecchio; poi il servizio non risponde; poi risponde un processo nuovo
    await vi.advanceTimersByTimeAsync(2999);
    expect(chiamate(t, URL_SERVIZIO)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(chiamate(t, URL_SERVIZIO)).toBe(1);
    expect(t.corpo.textContent).toContain('Riavvio in corso');
    await vi.advanceTimersByTimeAsync(2000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(2);
    expect(t.corpo.textContent).toContain('Riavvio in corso');
    await vi.advanceTimersByTimeAsync(2000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(3);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    // ricaricata la lista e fatta la verifica, in quest'ordine
    const ordine = t.richieste.map((x) => `${x.metodo} ${x.url}`).filter((x) => !x.startsWith('PUT'));
    expect(ordine.slice(-3)).toEqual([`GET ${URL_SERVIZIO}`, 'GET /dashboard/api/impostazioni/variabili', `GET ${URL_STATO}`]);
    expect(chiamate(t, '/dashboard/api/impostazioni/variabili')).toBe(2);
    expect(t.corpo.textContent).toContain('Servizio riavviato');
    expect(t.corpo.textContent).not.toContain('Riavvio in corso');
    // tabella: testo oltre al colore, motivo, origine dei valori
    const tab = tutti(t.corpo, (n) => n.tagName === 'table')[0]!;
    const righeTab = tutti(tab, (n) => n.tagName === 'tr' && n.figli.some((f) => f instanceof Nodo && f.tagName === 'td')).map((tr) => (tr.figli as Nodo[]).map((c) => c.textContent));
    expect(righeTab).toEqual([
      ['ClickUp', 'Funziona', '', 'Valori dell’ambiente'],
      ['Stripe', 'Non funziona', 'credenziali rifiutate', 'Valori del portale'],
      ['Telegram', 'Non configurata', '', 'Nessun valore'],
      ['Email (Brevo)', 'Non verificabile', 'configurata, ma non si può provare senza inviare un messaggio', 'Valori del portale e dell’ambiente'],
    ]);
    expect(tutti(tab, (n) => n.tagName === 'caption')[0]!.textContent).toBe('Esito della verifica delle integrazioni');
    expect(tutti(tab, (n) => n.tagName === 'th' && n.getAttribute('scope') === 'col')).toHaveLength(4);
    // il verde e il rosso stanno nei tag, sempre con il testo accanto
    expect(tutti(tab, (n) => n.className === 'tag verde').map((n) => n.textContent)).toEqual(['Funziona']);
    expect(tutti(tab, (n) => n.className === 'tag rosso').map((n) => n.textContent)).toEqual(['Non funziona']);
    expect(tutti(t.corpo, (n) => n.getAttribute('aria-live') === 'polite').some((n) => n.textContent === 'Verifica finita: 1 integrazione non funziona')).toBe(true);
  });

  it('più salvataggi di fila non avviano più attese: una sola sequenza di prove', async () => {
    vi.useFakeTimers();
    const t = monta(VOCI, true, false, { servizio: { avvio_id: 'processo-1' } });
    servizio(t, ['processo-1']);
    await t.pronto;
    salvaRpm(t);
    await vi.advanceTimersByTimeAsync(0);
    salvaRpm(t);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(2);
  });

  it('se il servizio non torna entro cinque minuti: «Riavvio lento» e «Controlla ora»', async () => {
    vi.useFakeTimers();
    const t = monta(VOCI, true, false, { servizio: { avvio_id: 'processo-1' } });
    servizio(t, [null]);
    await t.pronto;
    salvaRpm(t);
    await vi.advanceTimersByTimeAsync(3000 + 150 * 2000 + 1000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(150);
    expect(t.corpo.textContent).toContain('Riavvio lento');
    expect(t.corpo.textContent).not.toContain('Riavvio in corso');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(150); // ha smesso
    bottone(t.corpo, 'Controlla ora').dispatch('click');
    expect(t.corpo.textContent).toContain('Riavvio in corso');
    await vi.advanceTimersByTimeAsync(3000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(151);
  });

  it('sessione scaduta durante l’attesa: «Accedi di nuovo» con il pulsante per accedere, senza reindirizzare da solo', async () => {
    vi.useFakeTimers();
    const t = monta(VOCI, true, false, { servizio: { avvio_id: 'processo-1' } });
    await t.pronto;
    t.stato.rispondiGet = (r) => (r.url === URL_SERVIZIO ? { status: 401, corpo: {} } : undefined);
    salvaRpm(t);
    await vi.advanceTimersByTimeAsync(3000);
    expect(t.corpo.textContent).toContain('Accedi di nuovo');
    expect(t.corpo.textContent).toContain('La sessione è scaduta durante il riavvio.');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chiamate(t, URL_SERVIZIO)).toBe(1);
    bottone(t.corpo, 'Accedi').dispatch('click');
    expect(t.posizione.href).toBe('/dashboard/login');
  });

  it('il pulsante «Verifica» chiede lo stato, ignora il doppio clic e dice l’esito a parole; un errore si mostra senza il testo del servizio', async () => {
    const t = monta();
    t.stato.rispondiGet = (r) => (r.url === URL_STATO ? { status: 200, corpo: ESITI } : undefined);
    await t.pronto;
    expect(t.corpo.textContent).toContain('Premi «Verifica»');
    const b = bottone(t.corpo, 'Verifica');
    b.dispatch('click');
    b.dispatch('click');
    expect(bottone(t.corpo, 'Verifica in corso…').disabled).toBe(true);
    await flush();
    expect(chiamate(t, URL_STATO)).toBe(1);
    expect(t.corpo.textContent).toContain('Non funziona');
    expect(t.corpo.textContent).toContain('Prove in sola lettura, senza inviare nulla');
    // di nuovo, ma il servizio non risponde
    t.stato.rispondiGet = (r) => (r.url === URL_STATO ? { status: 500, corpo: { errore: 'errore interno' } } : undefined);
    bottone(t.corpo, 'Verifica').dispatch('click');
    await flush();
    const al = tutti(t.corpo, (n) => n.getAttribute('role') === 'alert' && n.textContent.includes('Non riesco a eseguire la verifica.'));
    expect(al).toHaveLength(1);
    expect(al[0]!.textContent).toContain('errore interno');
  });

  it('nello script: nessuna prova si manda da qui (solo GET alle rotte del servizio), nessun valore nei testi dello stato', () => {
    for (const nome of ['imp_var_verifica', 'imp_var_giro']) expect(blocco(nome)).not.toMatch(/'(PUT|POST|DELETE)'/);
    expect(IMP_VARIABILI).not.toMatch(/sendMessage|getMe|api\.stripe|api\.telegram/);
    expect(blocco('imp_var_uso')).not.toMatch(/\.valore/);
  });
});

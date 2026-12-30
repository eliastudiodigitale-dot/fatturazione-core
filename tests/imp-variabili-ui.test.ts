// Impostazioni > Variabili (U-I1): prove sullo script del portale senza browser e senza jsdom. Le funzioni vere si estraggono dal sorgente e girano
// su un DOM finto minimo; fetch è finto, quindi si vedono le richieste reali (metodo, percorso, corpo) e il loro ordine rispetto alle conferme.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { IMP_VARIABILI } from '../src/ui/imp-variabili.js';
import { presentazione } from '../src/variabili-guida.js';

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
  origine?: string;
  scartata?: string;
  in_attesa?: boolean;
  valore_in_uso?: unknown;
  predefinita?: boolean;
  per_nome?: boolean;
  in_vista?: boolean;
  nome?: string;
  sezione?: string;
  posizione?: number;
  formato?: unknown;
  guida?: unknown;
}
const base = { descrizione: 'x', segreta: false, tipo: 'testo' };
const VOCI: Voce[] = [
  { ...base, origine: 'db', chiave: 'STRIPE_API_KEY', nome: 'Chiave API Stripe', descrizione: 'Chiave API di Stripe', gruppo: 'Stripe', segreta: true, lunghezza_min: 16, impostata: true, impostata_il: '2026-12-01T10:00:00Z', impostata_da: 'utente-uno' },
  { ...base, origine: 'env', chiave: 'STRIPE_WEBHOOK_SECRET', nome: 'Chiave webhook Stripe', descrizione: 'Segreto di firma del webhook', gruppo: 'Stripe', segreta: true, lunghezza_min: 8, impostata: false },
  { ...base, origine: 'nessuna', chiave: 'STRIPE_LIVEMODE', nome: 'Pagamenti Stripe veri', descrizione: 'Eventi di produzione o di prova', gruppo: 'Stripe', tipo: 'booleano', impostata: false },
  { ...base, origine: 'db', chiave: 'GC_TRIGGER_ACTION', nome: 'Quando nasce la fattura GoCardless', descrizione: 'Quando nasce la fattura', gruppo: 'Pagamenti', tipo: 'enum', valori: ['confirmed', 'paid_out'], impostata: true, valore: 'paid_out', impostata_il: '2026-12-02T09:00:00Z', impostata_da: 'utente-due' },
  { ...base, origine: 'db', chiave: 'PROVA_INTERO', nome: 'Numero di prova', descrizione: 'Richieste al minuto usate dal servizio', gruppo: 'Code', tipo: 'intero', min: 1, max: 10000, impostata: true, valore: 40, impostata_il: '2026-12-02T09:00:00Z', impostata_da: 'utente-due' },
  { ...base, origine: 'env', chiave: 'PROVA_URL', nome: 'Indirizzo di prova', descrizione: 'Indirizzo dell’API', gruppo: 'Code', tipo: 'url', lunghezza_max: 500, impostata: false },
  { ...base, origine: 'env', chiave: 'TELEGRAM_BOT_TOKEN', nome: 'Token del bot Telegram', descrizione: 'Token del bot degli avvisi', gruppo: 'Avvisi', segreta: true, impostata: false, revocata_il: '2026-12-03T08:00:00Z', revocata_da: 'utente-tre' },
];
const SEGRETO = 'segreto-di-prova-1234567890';

interface Richiesta {
  metodo: string;
  url: string;
  corpo?: { valore?: unknown };
}
type Risposta = { status: number; corpo: unknown };

/** sessionStorage finto: passando lo stesso `memoria` a due monta() si simula il ritorno dalla riautenticazione (la pagina si ricarica). */
const monta = (voci: Voce[] = VOCI, cifratura = true, getFallisce = false, extraLista: Record<string, unknown> = {}, memoria: Map<string, string> = new Map()) => {
  const richieste: Richiesta[] = [];
  const toast: string[] = [];
  const conferme: { titolo: string; testo: string; ok: string; fn: () => void }[] = [];
  const riautenticazioni: unknown[] = [];
  const popup: { titolo: string; corpo: Nodo; azioni: { testo: string }[] }[] = [];
  const stato = { otp: false, rispondi: (_r: Richiesta): Risposta | undefined => undefined, getFallisce, rispondiGet: (_r: Richiesta): Risposta | undefined => undefined, extraLista };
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
    sessionStorage: { getItem: (k: string) => memoria.get(k) ?? null, setItem: (k: string, v: string) => void memoria.set(k, v) },
    NOMI_ICONE: {},
    I: () => new Nodo('svg'),
    avviso: (m: string) => void toast.push(m),
    chiedi: (titolo: string, testo: string, ok: string, fn: () => void) => void conferme.push({ titolo, testo, ok, fn }),
    modale: (titolo: string, corpo: Nodo, azioni: { testo: string }[]) => void popup.push({ titolo, corpo, azioni }),
    // il popup dell'OTP: `stato.otp` dice se il codice viene accettato (di norma si rinuncia)
    riautentica: (d: unknown) => (riautenticazioni.push(d), Promise.resolve(stato.otp)),
  };
  const nomi = ['T', 'add', 'E', 'enc', 'qs', 'chiama', 'api', 'sel', 'inp', 'btn', 'tag', 'vuoto', 'data', 'fallita', ...NOMI_IMP];
  const f = new Function(...Object.keys(amb), `'use strict';${nomi.map(blocco).join('\n')}\nreturn {${NOMI_IMP.map((n) => `${n}:${n}`).join(',')}};`)(...Object.values(amb)) as Record<string, (...a: unknown[]) => unknown>;
  const corpo = new Nodo('div');
  const pronto = f.imp_variabili!(corpo) as Promise<void>;
  return { f, corpo, pronto, richieste, toast, conferme, popup, riautenticazioni, stato, posizione: amb.location, memoria };
};
const conId = (r: Nodo, id: string) => tutti(r, (n) => n.getAttribute('id') === id)[0]?.textContent ?? '';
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

  it('nessun blocco di spiegazioni in cima; voci raggruppate nell’ordine del servizio, con il nome e lo stato di ognuna', async () => {
    const t = monta();
    await t.pronto;
    expect(t.corpo.textContent).not.toMatch(/prevalgono|I segreti si scrivono soltanto/);
    expect(gruppiVisibili(t.corpo)).toEqual(['Stripe', 'Pagamenti', 'Code', 'Avvisi']);
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_LIVEMODE', 'GC_TRIGGER_ACTION', 'PROVA_INTERO', 'PROVA_URL', 'TELEGRAM_BOT_TOKEN']);
    const testo = (k: string) => riga(t.corpo, k).textContent;
    expect(conId(t.corpo, 'imp-s-STRIPE_API_KEY')).toMatch(/^Portale, \d{2}\/\d{2}\/26, \d{2}:\d{2}$/);
    expect(conId(t.corpo, 'imp-s-STRIPE_WEBHOOK_SECRET')).toBe('Server');
    expect(conId(t.corpo, 'imp-s-STRIPE_LIVEMODE')).toBe('');
    expect(testo('STRIPE_LIVEMODE')).toContain('Non impostata');
    expect(t.corpo.textContent).not.toMatch(/utente-(uno|due|tre)/);
    // nella riga il nome semplice, mai quello tecnico né la descrizione (#186, #210)
    for (const v of VOCI) {
      expect(conId(t.corpo, `imp-k-${v.chiave}`)).toBe(v.nome);
      expect(testo(v.chiave)).not.toContain(v.chiave);
      expect(conId(t.corpo, `imp-d-${v.chiave}`)).toBe('');
    }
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
    expect(k(filtra(VOCI, 'prova_', 'tutte'))).toEqual(['PROVA_INTERO', 'PROVA_URL']);
    expect(k(filtra(VOCI, 'prova intero', 'tutte'))).toEqual(['PROVA_INTERO']);
    expect(k(filtra(VOCI, 'AL MINUTO', 'tutte'))).toEqual(['PROVA_INTERO']);
    expect(k(filtra(VOCI, 'indirizzo dell’api', 'tutte'))).toEqual(['PROVA_URL']);
    expect(k(filtra(VOCI, 'API', 'tutte'))).toEqual(['STRIPE_API_KEY', 'PROVA_URL']);
    expect(k(filtra(VOCI, 'stripe', 'segreti'))).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET']);
    expect(k(filtra(VOCI, '', 'db'))).toEqual(['STRIPE_API_KEY', 'GC_TRIGGER_ACTION', 'PROVA_INTERO']);
    expect(k(filtra(VOCI, '', 'env'))).toEqual(['STRIPE_WEBHOOK_SECRET', 'PROVA_URL', 'TELEGRAM_BOT_TOKEN']);
    expect(k(filtra(VOCI, '', 'nessuna'))).toEqual(['STRIPE_LIVEMODE']);
    expect(k(filtra(VOCI, 'zzz', 'tutte'))).toEqual([]);
  });

  it('un segreto con stato sconosciuto (cifratura spenta) si filtra solo per origine', () => {
    const { f } = monta();
    const filtra = f.imp_var_filtra as (v: Voce[], q: string, fl: string) => Voce[];
    const spento: Voce[] = [{ ...VOCI[0]!, impostata: undefined, impostata_il: undefined, stato: 'cifratura non configurata' }, VOCI[2]!];
    expect(filtra(spento, '', 'db').map((v) => v.chiave)).toEqual(['STRIPE_API_KEY']);
    expect(filtra(spento, '', 'nessuna').map((v) => v.chiave)).toEqual(['STRIPE_LIVEMODE']);
    expect(filtra(spento, '', 'segreti')).toHaveLength(1);
  });

  it('«Senza valore»: fuori le predefinite e quella trovata per nome, conteggio compreso; la pillola lo dice (#206, #210)', async () => {
    const vuota = (chiave: string, extra: Partial<Voce> = {}): Voce => ({ ...base, chiave, nome: `Voce ${chiave.length}`, gruppo: 'G', origine: 'nessuna', impostata: false, ...extra });
    const voci = [vuota('MANCA'), vuota('PREDEFINITA', { predefinita: true, valore_in_uso: 'x1' }), vuota('PER_NOME_XX', { per_nome: true })];
    const t = monta(voci);
    await t.pronto;
    const filtra = t.f.imp_var_filtra as (v: Voce[], q: string, f: string) => Voce[];
    expect(filtra(voci, '', 'nessuna').map((v) => v.chiave)).toEqual(['MANCA']);
    expect(filtra(voci, '', 'tutte')).toHaveLength(3);
    const chip = tutti(t.corpo, (n) => n.className.startsWith('fchip') && n.textContent.startsWith('Senza valore'))[0]!;
    expect(chip.textContent).toBe('Senza valore 1');
    expect(conId(t.corpo, 'imp-o-PER_NOME_XX')).toBe('Stato: Attiva (trovata per nome)');
    expect(conId(t.corpo, 'imp-o-PREDEFINITA')).toBe('Stato: Attiva (predefinita)');
    expect(conId(t.corpo, 'imp-o-MANCA')).toBe('Stato: Non impostata');
    expect(ctrlDi(t.corpo, 'PER_NOME_XX').value).toBe('');
    expect(ctrlDi(t.corpo, 'PREDEFINITA').value).toBe('x1');
  });

  it('digitando nella ricerca restano solo le righe e i gruppi che corrispondono, con l’esito nella regione live', async () => {
    const t = monta();
    await t.pronto;
    const q = tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]!;
    scrivi(q, 'prova_');
    expect(righeVisibili(t.corpo)).toEqual(['PROVA_INTERO', 'PROVA_URL']);
    expect(gruppiVisibili(t.corpo)).toEqual(['Code']);
    expect(tutti(t.corpo, (n) => n.getAttribute('role') === 'status' && n.className === 'sr' && n.getAttribute('aria-live') === 'polite')[0]!.textContent).toBe('2 variabili mostrate');
    scrivi(q, 'prova intero');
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
    expect(chip('Dal portale').textContent).toBe('Dal portale 3');
    expect(chip('Dal server').textContent).toBe('Dal server 3');
    expect(chip('Senza valore').textContent).toBe('Senza valore 1');
    expect(chip('Segreti').textContent).toBe('Segreti 3');
    expect(chip('Tutte').getAttribute('aria-pressed')).toBe('true');
    chip('Segreti').dispatch('click');
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN']);
    expect(chip('Segreti').getAttribute('aria-pressed')).toBe('true');
    expect(chip('Segreti').className).toContain('on');
    expect(chip('Tutte').getAttribute('aria-pressed')).toBe('false');
    scrivi(tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]!, 'webhook');
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_WEBHOOK_SECRET']);
    chip('Dal portale').dispatch('click');
    expect(righeVisibili(t.corpo)).toEqual([]);
    chip('Dal server').dispatch('click');
    expect(righeVisibili(t.corpo)).toEqual(['STRIPE_WEBHOOK_SECRET']);
  });

  it('filtrare non butta via una modifica non salvata', async () => {
    const t = monta();
    await t.pronto;
    scrivi(ctrlDi(t.corpo, 'PROVA_INTERO'), '90');
    const q = tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]!;
    scrivi(q, 'stripe');
    scrivi(q, '');
    expect(ctrlDi(t.corpo, 'PROVA_INTERO').value).toBe('90');
  });
});

describe('Impostazioni > Variabili: editor per tipo e voci non segrete', () => {
  it('un editor adatto a ogni tipo, con nome accessibile dal nome della voce', async () => {
    const t = monta();
    await t.pronto;
    const sw = ctrlDi(t.corpo, 'STRIPE_LIVEMODE');
    expect([sw.tagName, sw.getAttribute('type'), sw.getAttribute('role'), sw.checked]).toEqual(['input', 'checkbox', 'switch', false]);
    const en = ctrlDi(t.corpo, 'GC_TRIGGER_ACTION');
    expect(en.tagName).toBe('select');
    expect(en.value).toBe('paid_out');
    expect(en.opzioni().map((o) => o.value)).toEqual(['', 'confirmed', 'paid_out']);
    const n = ctrlDi(t.corpo, 'PROVA_INTERO');
    expect([n.getAttribute('type'), n.getAttribute('min'), n.getAttribute('max'), n.value]).toEqual(['number', '1', '10000', '40']);
    expect(ctrlDi(t.corpo, 'PROVA_URL').getAttribute('type')).toBe('url');
    for (const v of VOCI) {
      const c = ctrlDi(t.corpo, v.chiave);
      expect(c.getAttribute('aria-labelledby'), v.chiave).toContain(`imp-k-${v.chiave}`);
      expect(tutti(t.corpo, (x) => x.getAttribute('id') === `imp-k-${v.chiave}`), v.chiave).toHaveLength(1);
    }
  });

  it('Salva resta spento finché non c’è una modifica; Annulla compare solo con una modifica e la toglie', async () => {
    const t = monta();
    await t.pronto;
    const r = riga(t.corpo, 'PROVA_INTERO');
    expect(bottone(r, 'Salva').disabled).toBe(true);
    expect(bottoni(r, 'Annulla')).toHaveLength(0);
    scrivi(ctrlDi(r, 'PROVA_INTERO'), '60');
    expect(bottone(r, 'Salva').disabled).toBe(false);
    bottone(r, 'Annulla').dispatch('click');
    expect(ctrlDi(r, 'PROVA_INTERO').value).toBe('40');
    expect(bottone(r, 'Salva').disabled).toBe(true);
    expect(bottoni(r, 'Annulla')).toHaveLength(0);
  });

  it('Salva invia il tipo giusto (numero, testo, sì/no) a PUT sul percorso della chiave e aggiorna la riga con la risposta', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = (r) => ({ status: 200, corpo: { ...VOCI.find((v) => r.url.endsWith(`/${v.chiave}`))!, impostata: true, valore: r.corpo!.valore, impostata_il: '2026-12-05T10:00:00Z', impostata_da: 'utente-uno' } });
    const r = riga(t.corpo, 'PROVA_INTERO');
    scrivi(ctrlDi(r, 'PROVA_INTERO'), ' 60 ');
    bottone(r, 'Salva').dispatch('click');
    const sw = ctrlDi(t.corpo, 'STRIPE_LIVEMODE');
    sw.checked = true;
    sw.dispatch('change');
    bottone(riga(t.corpo, 'STRIPE_LIVEMODE'), 'Salva').dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'PUT')).toEqual([
      { metodo: 'PUT', url: '/dashboard/api/impostazioni/variabili/PROVA_INTERO', corpo: { valore: 60 } },
      { metodo: 'PUT', url: '/dashboard/api/impostazioni/variabili/STRIPE_LIVEMODE', corpo: { valore: true } },
    ]);
    expect(t.toast).toEqual(['Numero di prova: salvata', 'Pagamenti Stripe veri: salvata']);
    expect(riga(t.corpo, 'PROVA_INTERO').textContent).toContain('Portale, ');
    expect(bottone(riga(t.corpo, 'PROVA_INTERO'), 'Salva').disabled).toBe(true);
    expect(attivo).toBe(ctrlDi(t.corpo, 'STRIPE_LIVEMODE'));
    // il conteggio dei chip segue
    expect(tutti(t.corpo, (n) => n.className.startsWith('fchip') && n.textContent.startsWith('Dal portale'))[0]!.textContent).toBe('Dal portale 3'); // il valore salvato si usa dal riavvio;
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
    expect(prova('PROVA_INTERO', '0')).toBe('Il valore deve essere tra 1 e 10000');
    expect(prova('PROVA_INTERO', '10001')).toBe('Il valore deve essere tra 1 e 10000');
    expect(prova('PROVA_INTERO', '1.5')).toBe('Il valore deve essere un numero intero');
    expect(ctrlDi(t.corpo, 'PROVA_INTERO').getAttribute('aria-invalid')).toBe('true');
    expect(prova('PROVA_URL', 'http://esempio.invalid')).toBe('Serve un indirizzo https (http solo dentro il cluster)');
    expect(prova('PROVA_URL', 'https://utente:pw@esempio.invalid')).toBe('Niente credenziali nell’indirizzo');
    expect(prova('PROVA_URL', 'non un indirizzo')).toBe('Indirizzo non valido');
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
    // un valore corretto toglie l'errore e invia
    scrivi(ctrlDi(t.corpo, 'PROVA_INTERO'), '45');
    bottone(riga(t.corpo, 'PROVA_INTERO'), 'Salva').dispatch('click');
    expect(err('PROVA_INTERO')).toBe('');
    expect(ctrlDi(t.corpo, 'PROVA_INTERO').getAttribute('aria-invalid')).toBeNull();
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
    t.stato.rispondi = () => ({ status: 400, corpo: { errore: 'PROVA_INTERO: il valore deve essere tra 1 e 10000' } });
    const r = riga(t.corpo, 'PROVA_INTERO');
    scrivi(ctrlDi(r, 'PROVA_INTERO'), '60');
    bottone(r, 'Salva').dispatch('click');
    await flush();
    expect(tutti(r, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('Il valore deve essere tra 1 e 10000');
    expect(ctrlDi(r, 'PROVA_INTERO').getAttribute('aria-invalid')).toBe('true');
    expect(ctrlDi(r, 'PROVA_INTERO').value).toBe('60');
    expect(ctrlDi(r, 'PROVA_INTERO').disabled).toBe(false);
    expect(bottone(r, 'Salva').disabled).toBe(false);
  });

  it('Ripristina chiede conferma e solo dopo la conferma parte la DELETE; senza conferma niente', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 200, corpo: { ...VOCI[4]!, impostata: false, valore: undefined } });
    const r = riga(t.corpo, 'PROVA_INTERO');
    bottone(r, 'Ripristina').dispatch('click');
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([]);
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.titolo).toContain('Numero di prova');
    expect(t.conferme[0]!.testo).toContain('quello del server');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([]); // annullata: nessuna richiesta
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([{ metodo: 'DELETE', url: '/dashboard/api/impostazioni/variabili/PROVA_INTERO', corpo: undefined }]);
    expect(t.toast).toEqual(['Numero di prova: ripristinata']);
    expect(conId(t.corpo, 'imp-o-PROVA_INTERO')).toBe('Stato: Attiva dal portale');
    expect(bottoni(riga(t.corpo, 'PROVA_INTERO'), 'Ripristina')).toHaveLength(0);
  });

  it('401 con rifai_login: si apre la riautenticazione, nessun errore nel campo, i pulsanti tornano attivi', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 401, corpo: { errore: 'conferma di nuovo l’accesso', rifai_login: true, url_login: '/dashboard/login?riautentica=completa' } });
    const r = riga(t.corpo, 'PROVA_INTERO');
    scrivi(ctrlDi(r, 'PROVA_INTERO'), '60');
    bottone(r, 'Salva').dispatch('click');
    await flush();
    expect(t.riautenticazioni).toHaveLength(1);
    expect(tutti(r, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('');
    expect(bottone(r, 'Salva').disabled).toBe(false);
  });

  it('codice accettato nel popup: la stessa richiesta riparte una sola volta, segreto compreso, e il valore non finisce in nessuna memoria (#188)', async () => {
    const t = monta();
    await t.pronto;
    t.stato.otp = true;
    let rifiuti = 1;
    t.stato.rispondi = () => (rifiuti-- > 0 ? { status: 401, corpo: { errore: 'x', rifai_login: true, otp_richiesto: true, url_login: '/dashboard/login?riautentica=completa' } } : undefined);
    scrivi(ctrlDi(t.corpo, 'STRIPE_API_KEY'), SEGRETO);
    bottone(riga(t.corpo, 'STRIPE_API_KEY'), 'Sostituisci').dispatch('click');
    t.conferme[0]!.fn();
    await flush();
    await flush();
    const scritture = t.richieste.filter((r) => r.metodo === 'PUT');
    expect(scritture).toHaveLength(2);
    expect(scritture.map((r) => r.corpo)).toEqual([{ valore: SEGRETO }, { valore: SEGRETO }]);
    expect(t.riautenticazioni).toHaveLength(1);
    expect(t.toast).toContain('Chiave API Stripe: sostituita');
    expect([...t.memoria.values()].join('')).not.toContain(SEGRETO);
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
    expect(bottone(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Salva nel portale')).toBeDefined();
    expect(bottoni(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Revoca')).toHaveLength(0); // niente da revocare
    expect(bottone(riga(t.corpo, 'TELEGRAM_BOT_TOKEN'), 'Salva nel portale')).toBeDefined(); // revocata: si reimposta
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
    bottone(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Salva nel portale').dispatch('click');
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
    bottone(riga(t.corpo, k), 'Salva nel portale').dispatch('click');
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
    expect(conId(t.corpo, `imp-s-${k}`)).toMatch(/^Portale, /);
    expect(bottone(riga(t.corpo, k), 'Sostituisci')).toBeDefined();
    expect(t.toast).toEqual(['Chiave webhook Stripe: salvata nel portale']);
    expect(tuttiITesti(t.corpo)).not.toContain(SEGRETO);
    expect(t.toast.join(' ')).not.toContain(SEGRETO);
  });

  it('«Imposta» se il segreto manca ovunque, «Salva nel portale» se vale solo dal server: conferma e messaggio coerenti (#210)', async () => {
    const casi = [
      { origine: 'nessuna', pulsante: 'Imposta', titolo: 'Impostare «Chiave webhook Stripe»?', fatto: 'Chiave webhook Stripe: impostata' },
      { origine: 'env', pulsante: 'Salva nel portale', titolo: 'Salvare «Chiave webhook Stripe» nel portale?', fatto: 'Chiave webhook Stripe: salvata nel portale' },
    ];
    for (const c of casi) {
      const v = { ...VOCI[1]!, origine: c.origine };
      const t = monta([v]);
      await t.pronto;
      t.stato.rispondi = () => ({ status: 200, corpo: { ...v, impostata: true } });
      const r = riga(t.corpo, v.chiave);
      scrivi(campoSegreto(t, v.chiave), SEGRETO);
      bottone(r, c.pulsante).dispatch('click');
      expect([t.conferme[0]!.titolo, t.conferme[0]!.ok]).toEqual([c.titolo, c.pulsante]);
      t.conferme[0]!.fn();
      await flush();
      expect(t.toast).toEqual([c.fatto]);
    }
  });

  it('il campo si svuota subito anche se il servizio risponde con un errore (400, 503, rete) e il valore non compare mai nella pagina', async () => {
    for (const risposta of [{ status: 400, corpo: { errore: 'STRIPE_API_KEY: valore troppo corto (almeno 16 caratteri)' } }, { status: 503, corpo: { errore: 'cifratura non configurata' } }, { status: 500, corpo: {} }]) {
      const t = monta();
      await t.pronto;
      t.stato.rispondi = () => risposta;
      const k = 'STRIPE_API_KEY';
      scrivi(campoSegreto(t, k), SEGRETO);
      bottone(riga(t.corpo, k), 'Sostituisci').dispatch('click');
      expect(t.conferme[0]!.testo).toContain('non si può recuperare');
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
    bottone(riga(t.corpo, k), 'Salva nel portale').dispatch('click');
    expect(t.conferme).toHaveLength(0);
    expect(campoSegreto(t, k).value).toBe('');
    expect(tutti(riga(t.corpo, k), (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toBe('Valore troppo corto (almeno 8 caratteri)');
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
  });

  it('Invio nel campo equivale al pulsante (apre la conferma, non invia)', async () => {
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
    expect(t.conferme[0]!.titolo).toContain('Chiave API Stripe');
    expect(t.conferme[0]!.testo).toContain('non si può recuperare');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([]);
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toEqual([{ metodo: 'DELETE', url: `/dashboard/api/impostazioni/variabili/${k}`, corpo: undefined }]);
    expect(t.toast).toEqual(['Chiave API Stripe: revocata']);
    expect(conId(t.corpo, `imp-s-${k}`)).toBe('Portale'); // il valore del portale resta in uso in questo processo
    expect(bottoni(riga(t.corpo, k), 'Revoca')).toHaveLength(0);
    expect(campoSegreto(t, k).value).toBe('');
  });

  it('401 con rifai_login su un segreto: riautenticazione, il campo resta vuoto', async () => {
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 401, corpo: { errore: 'conferma di nuovo l’accesso', rifai_login: true, url_login: '/dashboard/login?riautentica=completa' } });
    scrivi(campoSegreto(t, 'STRIPE_WEBHOOK_SECRET'), SEGRETO);
    bottone(riga(t.corpo, 'STRIPE_WEBHOOK_SECRET'), 'Salva nel portale').dispatch('click');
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
      expect(r.textContent).toContain('Manca la chiave di cifratura');
    }
    for (const k of ['STRIPE_LIVEMODE', 'GC_TRIGGER_ACTION', 'PROVA_INTERO', 'PROVA_URL']) expect(ctrlDi(t.corpo, k).disabled, k).toBe(false);
    scrivi(ctrlDi(t.corpo, 'PROVA_INTERO'), '50');
    expect(bottone(riga(t.corpo, 'PROVA_INTERO'), 'Salva').disabled).toBe(false);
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

  it('con la cifratura spenta i filtri seguono l’origine del valore', async () => {
    const t = monta(voci, false);
    await t.pronto;
    const chip = (nome: string) => tutti(t.corpo, (n) => n.className.startsWith('fchip') && n.textContent.startsWith(nome))[0]!;
    expect(chip('Dal portale').textContent).toBe('Dal portale 3');
    expect(chip('Dal server').textContent).toBe('Dal server 3');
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
    const r = riga(t.corpo, 'PROVA_INTERO');
    scrivi(ctrlDi(r, 'PROVA_INTERO'), '90');
    bottone(r, 'Ripristina').dispatch('click');
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.testo).toContain('Le modifiche non salvate andranno perse.');
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([{ metodo: 'DELETE', url: '/dashboard/api/impostazioni/variabili/PROVA_INTERO', corpo: undefined }]);
    const nuova = riga(t.corpo, 'PROVA_INTERO');
    expect(ctrlDi(nuova, 'PROVA_INTERO').value).toBe('');
    expect(bottone(nuova, 'Salva').disabled).toBe(true);
    expect(conId(nuova, 'imp-s-PROVA_INTERO')).toBe('Portale');
  });

  it('Ripristina senza modifiche non parla di modifiche perse', async () => {
    const t = monta();
    await t.pronto;
    bottone(riga(t.corpo, 'PROVA_INTERO'), 'Ripristina').dispatch('click');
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
    t.stato.rispondi = () => ({ status: 400, corpo: { errore: `PROVA_INTERO: ${lungo}` } });
    const r = riga(t.corpo, 'PROVA_INTERO');
    scrivi(ctrlDi(r, 'PROVA_INTERO'), '60');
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
    const r = riga(t.corpo, 'PROVA_INTERO');
    scrivi(ctrlDi(r, 'PROVA_INTERO'), '60');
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

  it('una sola pillola per variabile, con pallino, testo per i lettori di schermo e precedenza', async () => {
    const t = monta();
    await t.pronto;
    const pillola = t.f.imp_var_pillola as (v: Partial<Voce>, C: object) => { testo: string; tono: string; motivo?: string };
    const ok = { ripiego: false, letturaDb: true };
    const salvata = { impostata: true, origine: 'db' };
    const casi: [Partial<Voce>, object, string, string][] = [
      [{ stato: 'cifratura non configurata', scartata: 'cifratura_assente', in_attesa: true }, ok, 'Non disponibile', 'ambra'],
      [{ ...salvata, origine: 'env', scartata: 'non_valido' }, ok, 'Non valida', 'rosso'],
      [{ ...salvata, origine: 'env', scartata: 'non_valido' }, { ripiego: true, letturaDb: true }, 'Non valida', 'rosso'],
      [{ ...salvata, origine: 'env', scartata: 'non_valido', in_attesa: true }, ok, 'In attesa del riavvio', 'ambra'],
      [{ ...salvata, origine: 'env', in_attesa: true }, { ripiego: true, letturaDb: true }, 'Non in uso', 'ambra'],
      [{ ...salvata, origine: 'env' }, { ripiego: false, letturaDb: false }, 'Non in uso', 'ambra'],
      [{ impostata: false, origine: 'env' }, { ripiego: true, letturaDb: true }, 'Attiva dal server', 'verde'],
      [{ ...salvata, in_attesa: true }, ok, 'In attesa del riavvio', 'ambra'], // sostituzione di un valore già dal portale
      [{ impostata: false, origine: 'db', in_attesa: true }, ok, 'In attesa del riavvio', 'ambra'], // tolta o revocata
      [salvata, ok, 'Attiva dal portale', 'verde'],
      [salvata, { ripiego: true, letturaDb: true }, 'Attiva dal portale', 'verde'], // in ripiego resta in uso la chiave che c’è solo nel portale
      [{ impostata: false, origine: 'env' }, ok, 'Attiva dal server', 'verde'],
      [{ impostata: false, origine: 'nessuna', predefinita: true }, ok, 'Attiva (predefinita)', 'verde'],
      [{ impostata: false, origine: 'nessuna' }, ok, 'Non impostata', ''],
      [{ tipo: 'booleano', ...salvata, valore_in_uso: true }, ok, 'Acceso (dal portale)', 'verde'],
      [{ tipo: 'booleano', ...salvata, valore_in_uso: false }, ok, 'Spento (dal portale)', ''],
      [{ tipo: 'booleano', impostata: false, origine: 'env', valore_in_uso: true }, ok, 'Acceso (dal server)', 'verde'],
      [{ tipo: 'booleano', impostata: false, origine: 'env', valore_in_uso: false }, ok, 'Spento (dal server)', ''],
      [{ tipo: 'booleano', impostata: false, origine: 'nessuna', valore_in_uso: false, predefinita: true }, ok, 'Spento (predefinito)', ''],
    ];
    for (const [v, C, testo, tono] of casi) expect(pillola(v, C), JSON.stringify([v, C])).toMatchObject({ testo, tono });
    expect(pillola({ scartata: 'non_decifrabile' }, ok).motivo).toBe('non si decifra');
    for (const v of VOCI) {
      const p = tutti(riga(t.corpo, v.chiave), (n) => n.className.startsWith('tag dot imp-pill'));
      expect(p, v.chiave).toHaveLength(1);
      expect(conId(t.corpo, `imp-o-${v.chiave}`)).toBe(`Stato: ${p[0]!.textContent}`);
      const descritto = ctrlDi(t.corpo, v.chiave).getAttribute('aria-describedby')!.split(' ');
      expect(descritto).toContain(`imp-o-${v.chiave}`);
      for (const id of descritto) expect(tutti(t.corpo, (n) => n.getAttribute('id') === id), id).toHaveLength(1);
    }
    expect(riga(t.corpo, 'STRIPE_API_KEY').textContent).not.toMatch(/Dal portale|Dal server|Senza valore|In attesa|Scartata/);
    expect(_perTest.CSS).toContain('.tag.imp-pill{font:var(--t-body-m)}');
    expect(_perTest.CSS).toMatch(/--t-body-m:500 14px\//);
  });

  it('la riga mostra il motivo accanto a «Non valida» e «Non in uso» quando il DB non è stato letto', async () => {
    const voci: Voce[] = [{ ...VOCI[3]!, origine: 'env', scartata: 'non_valido', valore_in_uso: 'confirmed' }];
    const t = monta(voci);
    await t.pronto;
    expect(conId(t.corpo, 'imp-o-GC_TRIGGER_ACTION')).toBe('Stato: Non valida');
    expect(conId(t.corpo, 'imp-u-GC_TRIGGER_ACTION')).toBe('valore non accettato');
    const u = monta(voci.map((v) => ({ ...v, scartata: undefined })), true, false, { lettura_db: false });
    await u.pronto;
    expect(conId(u.corpo, 'imp-o-GC_TRIGGER_ACTION')).toBe('Stato: Non in uso');
  });

  it('segreto già impostato (portale o server): campo vuoto con «Già impostato»', async () => {
    const t = monta();
    await t.pronto;
    const p = (k: string) => [ctrlDi(t.corpo, k).value, ctrlDi(t.corpo, k).getAttribute('placeholder')];
    expect(p('STRIPE_API_KEY')).toEqual(['', 'Già impostato']);
    expect(p('STRIPE_WEBHOOK_SECRET')).toEqual(['', 'Già impostato']);
    expect(p('TELEGRAM_BOT_TOKEN')).toEqual(['', 'Già impostato']); // revocata nel portale, vale quella del server
    const u = monta([{ ...VOCI[6]!, origine: 'nessuna' }]);
    await u.pronto;
    expect(ctrlDi(u.corpo, 'TELEGRAM_BOT_TOKEN').getAttribute('placeholder')).toBe('Scrivi il nuovo valore');
  });

  it('interruttori e campi mostrano il valore in uso dal server, senza copiarlo nel portale se non cambia', async () => {
    const t = monta([
      { ...VOCI[2]!, origine: 'env', valore_in_uso: true },
      { ...VOCI[3]!, origine: 'env', impostata: false, valore: undefined, valore_in_uso: 'confirmed' },
      { ...VOCI[5]!, valore_in_uso: 'http://localhost:9999' },
      { ...VOCI[4]!, origine: 'env', impostata: false, valore: undefined, valore_in_uso: 55 },
    ]);
    await t.pronto;
    expect(ctrlDi(t.corpo, 'STRIPE_LIVEMODE').checked).toBe(true);
    expect([ctrlDi(t.corpo, 'GC_TRIGGER_ACTION').value, ctrlDi(t.corpo, 'PROVA_URL').value, ctrlDi(t.corpo, 'PROVA_INTERO').value]).toEqual(['confirmed', 'http://localhost:9999', '55']);
    for (const k of ['STRIPE_LIVEMODE', 'GC_TRIGGER_ACTION', 'PROVA_URL', 'PROVA_INTERO']) {
      expect(bottone(riga(t.corpo, k), 'Salva').disabled, k).toBe(true);
      expect(bottoni(riga(t.corpo, k), 'Ripristina'), k).toHaveLength(0);
      ctrlDi(t.corpo, k).dispatch('keydown', { key: 'Enter' });
    }
    await flush();
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
    // spegnere l'interruttore è una modifica: parte false
    const c = ctrlDi(t.corpo, 'STRIPE_LIVEMODE');
    c.checked = false;
    c.dispatch('change');
    bottone(riga(t.corpo, 'STRIPE_LIVEMODE'), 'Salva').dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'PUT').map((x) => x.corpo)).toEqual([{ valore: false }]);
  });

  it('interruttore: un valore salvato ma non usato non nasconde quello in uso; in attesa mostra quello salvato', async () => {
    const v = { ...VOCI[2]!, origine: 'env', impostata: true, valore: false, valore_in_uso: true };
    const t = monta([v], true, false, { ripiego: true });
    await t.pronto;
    expect(ctrlDi(t.corpo, 'STRIPE_LIVEMODE').checked).toBe(true);
    const u = monta([{ ...v, in_attesa: true }]);
    await u.pronto;
    expect(ctrlDi(u.corpo, 'STRIPE_LIVEMODE').checked).toBe(false);
  });

  it('OTP scaduto su un segreto: la riga dice «Non salvata», anche dopo il ricaricamento; il valore non è conservato da nessuna parte', async () => {
    const k = 'STRIPE_API_KEY';
    const t = monta();
    await t.pronto;
    t.stato.rispondi = () => ({ status: 401, corpo: { errore: 'x', rifai_login: true, otp_richiesto: true, url_login: '/dashboard/login?riautentica=completa' } });
    const errore = (x: ReturnType<typeof monta>) => tutti(riga(x.corpo, k), (n) => n.getAttribute('role') === 'alert')[0]!.textContent;
    scrivi(ctrlDi(t.corpo, k), SEGRETO);
    bottone(riga(t.corpo, k), 'Sostituisci').dispatch('click');
    t.conferme[0]!.fn();
    await flush();
    expect(errore(t)).toBe('Non salvata: riscrivi il valore');
    expect(ctrlDi(t.corpo, k).value).toBe('');
    expect(t.riautenticazioni).toHaveLength(1);
    expect([...t.memoria.keys()]).toEqual(['portale.nonsalvata']);
    expect(Object.keys(JSON.parse(t.memoria.get('portale.nonsalvata')!) as object)).toEqual([k]);
    expect([...t.memoria.values()].join('')).not.toContain(SEGRETO);
    // la pagina si ricarica dopo la riautenticazione
    const u = monta(VOCI, true, false, {}, t.memoria);
    await u.pronto;
    expect(errore(u)).toBe('Non salvata: riscrivi il valore');
    scrivi(ctrlDi(u.corpo, k), SEGRETO);
    bottone(riga(u.corpo, k), 'Sostituisci').dispatch('click');
    u.conferme[0]!.fn();
    await flush();
    expect(errore(u)).toBe('');
    expect(JSON.parse(u.memoria.get('portale.nonsalvata')!)).toEqual({});
  });

  it('il segno «Non salvata» scade dopo 10 minuti', async () => {
    const t = monta(VOCI, true, false, {}, new Map([['portale.nonsalvata', JSON.stringify({ STRIPE_API_KEY: Date.now() - 601_000 })]]));
    await t.pronto;
    expect(t.corpo.textContent).not.toContain('Non salvata');
  });

  it('se la configurazione con i valori del portale non si caricava, lo dice in cima', async () => {
    const t = monta(VOCI, true, false, { ripiego: true });
    await t.pronto;
    expect(t.corpo.textContent).toContain('Valori del portale non in uso');
    expect(t.corpo.textContent).toContain('si usano quelli del server');
  });

  it('dopo il salvataggio: «Riavvio in corso», attesa del processo nuovo (cambia avvio_id), poi ricarica la pagina e mostra l’esito delle integrazioni', async () => {
    vi.useFakeTimers();
    const t = monta(VOCI, true, false, { servizio: { avvio_id: 'processo-1' } });
    servizio(t, ['processo-1', null, 'processo-2']);
    await t.pronto;
    salvaRpm(t);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.toast).toEqual(['Numero di prova: salvata']);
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
      ['ClickUp', 'Funziona', '', 'Dal server'],
      ['Stripe', 'Non funziona', 'credenziali rifiutate', 'Dal portale'],
      ['Telegram', 'Non configurata', '', 'Senza valore'],
      ['Email (Brevo)', 'Non verificabile', 'configurata, ma non si può provare senza inviare un messaggio', 'Dal portale e dal server'],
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
    expect(t.corpo.textContent).not.toContain('Premi «Verifica»');
    const b = bottone(t.corpo, 'Verifica');
    b.dispatch('click');
    b.dispatch('click');
    expect(bottone(t.corpo, 'Verifica in corso…').disabled).toBe(true);
    await flush();
    expect(chiamate(t, URL_STATO)).toBe(1);
    expect(t.corpo.textContent).toContain('Non funziona');
    expect(t.corpo.textContent).toContain('Controllo del ');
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
    expect(blocco('imp_var_pillola')).not.toMatch(/\.valore/);
  });
});

describe('Impostazioni > Variabili: voci in vista, «Avanzate» e istruzioni (#210)', () => {
  const nominata = (v: Voce): Voce => ({ ...v, ...(presentazione(v.chiave, 'https://gestione.example.org') as Partial<Voce>) });
  const conNomi = () => VOCI.map(nominata);
  const dettagli = (r: Nodo) => tutti(r, (n) => n.tagName === 'details');
  const info = (r: Nodo, k: string) => tutti(riga(r, k), (n) => n.tagName === 'button' && n.className.includes('imp-info'));
  const coda = 'valore-di-prova-0123456789';

  it('in vista i nomi semplici per servizio; il resto nel riquadro chiuso «Avanzate», anche lì col nome e la (i)', async () => {
    const t = monta(conNomi());
    await t.pronto;
    expect(gruppiVisibili(t.corpo).slice(0, 2)).toEqual(['Stripe', 'Telegram']);
    expect(dettagli(t.corpo)).toHaveLength(1);
    const av = dettagli(t.corpo)[0]!;
    expect(av.getAttribute('open')).toBeNull();
    expect(av.figli[0]!.textContent).toBe('Avanzate 4');
    expect(righeVisibili(av)).toEqual(['STRIPE_LIVEMODE', 'GC_TRIGGER_ACTION', 'PROVA_INTERO', 'PROVA_URL']);
    expect(righeVisibili(t.corpo).slice(0, 3)).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN']);
    for (const [k, nome] of [['STRIPE_API_KEY', 'Chiave API Stripe'], ['STRIPE_WEBHOOK_SECRET', 'Chiave webhook Stripe'], ['TELEGRAM_BOT_TOKEN', 'Token del bot Telegram']] as const) {
      expect(conId(t.corpo, `imp-k-${k}`)).toBe(nome);
      expect(riga(t.corpo, k).textContent).not.toContain(k);
      expect(info(t.corpo, k)[0]!.getAttribute('aria-label')).toBe(`Istruzioni: ${nome}`);
      expect(info(t.corpo, k)[0]!.getAttribute('type')).toBe('button');
    }
    for (const [k, nome] of [['STRIPE_LIVEMODE', 'Pagamenti Stripe veri'], ['GC_TRIGGER_ACTION', 'Quando nasce la fattura GoCardless']] as const) {
      expect(conId(t.corpo, `imp-k-${k}`)).toBe(nome);
      expect(riga(t.corpo, k).textContent).not.toContain(k);
      expect(info(t.corpo, k)[0]!.getAttribute('aria-label')).toBe(`Istruzioni: ${nome}`);
    }
  });

  it('il tag «Segreto» resta sui segreti di «Avanzate», non su quelli in vista', async () => {
    const t = monta(['B2_EXPORT_APP_KEY', 'STRIPE_API_KEY'].map((chiave) => nominata({ ...base, chiave, gruppo: 'G', segreta: true, impostata: false, origine: 'nessuna' })));
    await t.pronto;
    expect(riga(t.corpo, 'B2_EXPORT_APP_KEY').textContent).toContain('Segreto');
    expect(riga(t.corpo, 'STRIPE_API_KEY').textContent).not.toContain('Segreto');
    expect(conId(t.corpo, 'imp-k-B2_EXPORT_APP_KEY')).toBe('Chiave segreta Backblaze');
  });

  it('anche i due interruttori hanno la (i), con un testo breve e senza collegamenti', async () => {
    const voci = ['PROFORME_FLUSSO_ATTIVO', 'FATTURE_SCANNER_ATTIVO'].map((chiave) => nominata({ ...base, chiave, gruppo: 'Interruttori', tipo: 'booleano', impostata: false, origine: 'nessuna', valore_in_uso: false, predefinita: true }));
    const t = monta(voci);
    await t.pronto;
    for (const v of voci) info(t.corpo, v.chiave)[0]!.dispatch('click');
    expect(t.popup[0]!.corpo.textContent).toContain('Il flusso n8n deve essere spento.');
    expect(t.popup[1]!.corpo.textContent).toContain('ft-inviata');
    expect(t.popup[1]!.corpo.textContent).toContain('5-10 minuti');
    for (const p of t.popup) expect(tutti(p.corpo, (n) => n.tagName === 'a')).toHaveLength(0);
  });

  it('cercando, «Avanzate» si apre', async () => {
    const t = monta(conNomi());
    await t.pronto;
    scrivi(tutti(t.corpo, (n) => n.getAttribute('type') === 'search')[0]!, 'prova_');
    expect(dettagli(t.corpo)[0]!.getAttribute('open')).toBe('');
  });

  it('l’icona (i) apre il popup con le istruzioni, l’indirizzo del webhook e il collegamento ufficiale in una nuova scheda', async () => {
    const t = monta(conNomi());
    await t.pronto;
    info(t.corpo, 'STRIPE_WEBHOOK_SECRET')[0]!.dispatch('click');
    expect(t.popup).toHaveLength(1);
    const p = t.popup[0]!;
    expect(p.titolo).toBe('Chiave webhook Stripe');
    expect(p.azioni.map((a) => a.testo)).toEqual(['Chiudi']);
    expect(p.corpo.textContent).toContain('https://gestione.example.org/webhooks/stripe');
    expect(p.corpo.textContent).toContain('charge.dispute.created');
    expect(p.corpo.textContent).toContain('Nome tecnico: STRIPE_WEBHOOK_SECRET');
    for (const etichetta of ['A cosa serve: ', 'Dove si trova: ', 'Esempio: ', 'Se resta vuota: ']) expect(p.corpo.textContent).toContain(etichetta);
    const a = tutti(p.corpo, (n) => n.tagName === 'a');
    expect(a).toHaveLength(1);
    expect([a[0]!.getAttribute('href'), a[0]!.getAttribute('target'), a[0]!.getAttribute('rel')]).toEqual(['https://docs.stripe.com/webhooks', '_blank', 'noopener noreferrer']);
    expect(t.richieste).toHaveLength(1); // solo il caricamento
  });

  it('una chiave incollata al posto sbagliato si ferma nella pagina: messaggio senza il valore, nessuna richiesta', async () => {
    const t = monta(conNomi());
    await t.pronto;
    const errore = t.f.imp_var_errore as (v: Voce, raw: string) => string;
    const stripe = conNomi()[0]!;
    const webhook = `${'whsec'}_${coda}`;
    expect(errore(stripe, webhook)).toContain('Chiave webhook Stripe');
    expect(errore(stripe, webhook)).not.toContain(coda);
    expect(errore(stripe, `${['sk', 'org'].join('_')}_${coda}`)).toBe('');
    const r = riga(t.corpo, 'STRIPE_API_KEY');
    scrivi(ctrlDi(r, 'STRIPE_API_KEY'), webhook);
    bottone(r, 'Sostituisci').dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
    expect(t.conferme).toEqual([]);
    expect(r.textContent).toContain('Chiave webhook Stripe');
    expect(r.textContent).not.toContain(coda);
  });

  it('chiave Stripe non di organizzazione: si può salvare, con l’avviso nella conferma e il nome nel messaggio', async () => {
    const t = monta(conNomi());
    await t.pronto;
    const r = riga(t.corpo, 'STRIPE_API_KEY');
    scrivi(ctrlDi(r, 'STRIPE_API_KEY'), `${'rk'}_${coda}`);
    bottone(r, 'Sostituisci').dispatch('click');
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.titolo).toContain('Chiave API Stripe');
    expect(t.conferme[0]!.testo).toContain('sk_org_');
    expect(t.conferme[0]!.testo).not.toContain(coda);
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'PUT')).toHaveLength(1);
    expect(t.toast.join(' ')).toContain('Chiave API Stripe: ');
    expect(t.toast.join(' ')).not.toContain(coda);
  });
});

describe('Impostazioni > Variabili: voci dell’attività', () => {
  const voce = (extra: Partial<Voce> & Record<string, unknown>) =>
    ({ ...base, origine: 'env', chiave: 'GC_BUSINESS_PREDEFINITO', nome: 'Attività di GoCardless', gruppo: 'GoCardless', tipo: 'attivita', impostata: false, opzioni: [{ valore: '111', nome: 'reti' }, { valore: '222', nome: 'visual' }], ...extra }) as unknown as Voce;
  const opzioni = (c: Nodo) => tutti(c, (n) => n.tagName === 'option').map((n) => [n.value || n.getAttribute('value'), n.textContent]);

  it('menu con i nomi; si salva l’id', async () => {
    const t = monta([voce({ valore_in_uso: '111' })]);
    await t.pronto;
    const r = riga(t.corpo, 'GC_BUSINESS_PREDEFINITO');
    const c = ctrlDi(r, 'GC_BUSINESS_PREDEFINITO');
    expect(c.tagName).toBe('select');
    expect(opzioni(c).map((o) => o[1])).toEqual(['Nessun valore nel portale', 'reti', 'visual']);
    expect(c.value).toBe('111');
    scrivi(c, '222');
    bottone(r, 'Salva').dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'PUT').map((x) => x.corpo)).toEqual([{ valore: '222' }]);
  });

  it('un valore che non è un’attività si mostra com’è e non si cambia da solo', async () => {
    const t = monta([voce({ valore_in_uso: 'reti.example.org' })]);
    await t.pronto;
    const r = riga(t.corpo, 'GC_BUSINESS_PREDEFINITO');
    const c = ctrlDi(r, 'GC_BUSINESS_PREDEFINITO');
    expect(c.value).toBe('reti.example.org');
    expect(opzioni(c).map((o) => o[1])).toContain('reti.example.org (non è un’attività del portale)');
    expect(bottone(r, 'Salva').disabled).toBe(true);
    expect(t.richieste.filter((x) => x.metodo !== 'GET')).toEqual([]);
  });
});

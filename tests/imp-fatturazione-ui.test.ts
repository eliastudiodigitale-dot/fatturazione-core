// Impostazioni > Fatturazione (#104, #105): prove sullo script del portale senza browser e senza jsdom, come per Variabili. Le funzioni vere si estraggono
// dal sorgente e girano su un DOM finto; fetch e FileReader sono finti, quindi si vedono le richieste reali (metodo, percorso, corpo).
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { IMP_FATTURAZIONE } from '../src/ui/imp-fatturazione.js';

const S = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};
const VARIABILI_IMP = IMP_FATTURAZIONE.slice(IMP_FATTURAZIONE.indexOf('var IMP_FAT_TIPI_LOGO'), IMP_FATTURAZIONE.indexOf('function imp_fat_kb('));
const NOMI_IMP = [...IMP_FATTURAZIONE.matchAll(/^function (imp_[a-z_]+)\(/gm)].map((m) => m[1]!);

type Ev = { preventDefault: () => void };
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
  disabled = false;
  files?: { name: string; type: string; size: number }[];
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
  get value(): string {
    if (this.proprio !== undefined) return this.proprio;
    return this.attrs.get('value') ?? '';
  }
  set value(v: string | number) {
    this.proprio = String(v);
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
const perId = (r: Nodo, id: string): Nodo => {
  const x = tutti(r, (n) => n.getAttribute('id') === id);
  expect(x, `id ${id}`).toHaveLength(1);
  return x[0]!;
};
const bottone = (r: Nodo, testo: string): Nodo => {
  const b = tutti(r, (n) => n.tagName === 'button' && n.textContent.trim() === testo);
  expect(b, `pulsante «${testo}»`).toHaveLength(1);
  return b[0]!;
};
const flush = () => new Promise((ok) => setTimeout(ok, 0));
const scrivi = (n: Nodo, v: string) => {
  n.value = v;
  n.dispatch('input');
};

const CAMPI = [
  { chiave: 'ragione_sociale', etichetta: 'Ragione sociale', obbligatorio: true, lunghezza_max: 120 },
  { chiave: 'partita_iva', etichetta: 'Partita IVA', obbligatorio: true, lunghezza_max: 11 },
  { chiave: 'iban', etichetta: 'IBAN', obbligatorio: true, lunghezza_max: 34 },
  { chiave: 'telefono', etichetta: 'Telefono', obbligatorio: false, lunghezza_max: 30 },
  { chiave: 'testo_fiscale', etichetta: 'Testo fiscale', obbligatorio: true, lunghezza_max: 600 },
];
interface Stato {
  dati: Record<string, string>;
  completo: boolean;
  mancanti: string[];
  logo: { presente: boolean; data_uri?: string };
  campi: typeof CAMPI;
  logo_max_byte: number;
  aggiornato_il?: string;
  aggiornato_da?: string;
}
const STATO: Stato = {
  dati: { ragione_sociale: 'Studio di prova', partita_iva: '', iban: '', telefono: '', testo_fiscale: '' },
  completo: false,
  mancanti: ['Partita IVA', 'IBAN', 'Testo fiscale'],
  logo: { presente: false },
  campi: CAMPI,
  logo_max_byte: 22000,
};
interface Richiesta {
  metodo: string;
  url: string;
  corpo?: Record<string, unknown>;
}
type Risposta = { status: number; corpo: unknown };

const monta = (stato: Stato = STATO, getFallisce = false) => {
  const richieste: Richiesta[] = [];
  const toast: string[] = [];
  const conferme: { titolo: string; testo: string; ok: string; fn: () => void }[] = [];
  const riautenticazioni: unknown[] = [];
  const letture: string[] = [];
  const ctl = { rispondi: (_r: Richiesta): Risposta | undefined => undefined, getFallisce, file: 'data:image/png;base64,AAAA' };
  const fetch = (url: string, init: { method: string; body?: string }) => {
    const r: Richiesta = { metodo: init.method, url, corpo: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined };
    richieste.push(r);
    let x: Risposta;
    if (init.method === 'GET') x = ctl.getFallisce ? { status: 500, corpo: { errore: 'errore del server' } } : { status: 200, corpo: stato };
    else x = ctl.rispondi(r) ?? { status: 200, corpo: stato };
    const corpoRete: unknown = JSON.parse(JSON.stringify(x.corpo));
    return Promise.resolve({ ok: x.status < 300, status: x.status, json: () => Promise.resolve(corpoRete) });
  };
  class LettoreFinto {
    result = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(f: { name: string }): void {
      letture.push(f.name);
      this.result = ctl.file;
      this.onload?.();
    }
  }
  const amb = {
    document: documento,
    fetch,
    FileReader: LettoreFinto,
    window: {},
    location: { href: '' },
    NOMI_ICONE: {},
    I: () => new Nodo('svg'),
    avviso: (m: string) => void toast.push(m),
    annuncia: (m: string) => void toast.push(`annuncio: ${m}`),
    chiedi: (titolo: string, testo: string, ok: string, fn: () => void) => void conferme.push({ titolo, testo, ok, fn }),
    // Riquadro dell'OTP (#188): qui si rinuncia (false), salvo che il test dica altrimenti.
    riautentica: (d: unknown) => (riautenticazioni.push(d), Promise.resolve(false)),
  };
  const nomi = ['T', 'add', 'E', 'enc', 'qs', 'chiama', 'api', 'inp', 'btn', 'tag', 'vuoto', 'data', 'fallita', ...NOMI_IMP];
  const f = new Function(...Object.keys(amb), `'use strict';${VARIABILI_IMP}\n${nomi.map(blocco).join('\n')}\nreturn {${NOMI_IMP.map((n) => `${n}:${n}`).join(',')}};`)(...Object.values(amb)) as Record<string, (...a: unknown[]) => unknown>;
  const corpo = new Nodo('div');
  const pronto = f.imp_fatturazione!(corpo) as Promise<void>;
  return { corpo, pronto, richieste, toast, conferme, riautenticazioni, letture, ctl };
};
const ctrl = (r: Nodo, k: string) => perId(r, `imp-fat-c-${k}`);
const errDi = (r: Nodo, k: string) => perId(r, `imp-fat-e-${k}`);

describe('Impostazioni > Fatturazione: caricamento e pagina', () => {
  it('skeleton con stato, poi una sola GET; un campo per voce del catalogo del servizio, con etichetta, obbligatorietà e descrizione', async () => {
    const t = monta();
    expect(t.corpo.getAttribute('aria-busy') ?? tutti(t.corpo, (n) => n.getAttribute('aria-busy') === 'true')[0]?.getAttribute('aria-busy')).toBe('true');
    expect(t.corpo.textContent).toContain('Caricamento dei dati dello studio');
    await t.pronto;
    expect(t.richieste).toEqual([{ metodo: 'GET', url: '/dashboard/api/impostazioni/studio', corpo: undefined }]);
    for (const c of CAMPI) {
      const x = ctrl(t.corpo, c.chiave);
      expect(x.getAttribute('maxlength')).toBe(String(c.lunghezza_max));
      expect(x.getAttribute('aria-required')).toBe(c.obbligatorio ? 'true' : null);
      expect(x.getAttribute('aria-describedby')).toContain(`imp-fat-e-${c.chiave}`);
      expect(t.corpo.textContent).toContain(c.etichetta + (c.obbligatorio ? ' (obbligatorio)' : ''));
    }
    expect(ctrl(t.corpo, 'testo_fiscale').tagName).toBe('textarea');
    expect(ctrl(t.corpo, 'iban').tagName).toBe('input');
    expect(ctrl(t.corpo, 'ragione_sociale').value).toBe('Studio di prova');
  });

  it('stato dei dati: incompleti con l’elenco di ciò che manca; completi senza elenco', async () => {
    const t = monta();
    await t.pronto;
    expect(t.corpo.textContent).toContain('Incompleti');
    expect(perId(t.corpo, 'imp-fat-esito').getAttribute('role')).toBe('status');
    expect(perId(t.corpo, 'imp-fat-esito').textContent).toContain('Da compilare: Partita IVA, IBAN, Testo fiscale.');
    const ok = monta({ ...STATO, completo: true, mancanti: [], aggiornato_il: '2026-12-14T10:00:00Z', aggiornato_da: 'utente-uno' });
    await ok.pronto;
    expect(ok.corpo.textContent).toContain('Completi');
    expect(perId(ok.corpo, 'imp-fat-esito').textContent).toContain('I dati sono completi');
    expect(ok.corpo.textContent).toContain('Ultimo salvataggio');
    expect(ok.corpo.textContent).toContain('da utente-uno');
  });

  it('errore di caricamento: messaggio in un avviso con «Riprova», che ricarica', async () => {
    const t = monta(STATO, true);
    await t.pronto;
    expect(tutti(t.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('Non riesco a caricare i dati dello studio. errore del server');
    t.ctl.getFallisce = false;
    bottone(t.corpo, 'Riprova').dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'GET')).toHaveLength(2);
    expect(ctrl(t.corpo, 'iban')).toBeDefined();
  });
});

describe('Impostazioni > Fatturazione: salvataggio dei dati', () => {
  it('Salva e Annulla sono spenti finché nulla cambia; si accendono con la modifica e si spengono se si torna al valore di partenza', async () => {
    const t = monta();
    await t.pronto;
    const salva = bottone(t.corpo, 'Salva');
    const annulla = bottone(t.corpo, 'Annulla modifiche');
    expect(salva.disabled).toBe(true);
    expect(annulla.disabled).toBe(true);
    scrivi(ctrl(t.corpo, 'iban'), 'IT00X');
    expect(salva.disabled).toBe(false);
    expect(annulla.disabled).toBe(false);
    scrivi(ctrl(t.corpo, 'iban'), '');
    expect(salva.disabled).toBe(true);
    // gli spazi attorno non contano
    scrivi(ctrl(t.corpo, 'ragione_sociale'), '  Studio di prova  ');
    expect(salva.disabled).toBe(true);
  });

  it('Salva: una PUT con tutti i campi (tolti gli spazi ai bordi), avviso di riuscita, pagina ridisegnata con la risposta del servizio', async () => {
    const t = monta();
    await t.pronto;
    t.ctl.rispondi = () => ({ status: 200, corpo: { ...STATO, dati: { ...STATO.dati, partita_iva: '01234567890' }, completo: true, mancanti: [] } });
    scrivi(ctrl(t.corpo, 'partita_iva'), ' 01234567890 ');
    bottone(t.corpo, 'Salva').dispatch('click');
    await flush();
    const put = t.richieste.filter((x) => x.metodo === 'PUT');
    expect(put).toHaveLength(1);
    expect(put[0]!.url).toBe('/dashboard/api/impostazioni/studio');
    expect(put[0]!.corpo).toEqual({ dati: { ragione_sociale: 'Studio di prova', partita_iva: '01234567890', iban: '', telefono: '', testo_fiscale: '' } });
    expect(t.toast).toContain('Dati dello studio salvati');
    expect(t.corpo.textContent).toContain('Completi');
    expect(ctrl(t.corpo, 'partita_iva').value).toBe('01234567890');
    expect(bottone(t.corpo, 'Salva').disabled).toBe(true);
    // nessun riavvio né altre chiamate: solo GET iniziale e PUT
    expect(t.richieste.map((x) => x.metodo)).toEqual(['GET', 'PUT']);
  });

  it('errori per campo (400): accanto al campo, aria-invalid, fuoco sul primo; il campo corretto si ripulisce al salvataggio successivo', async () => {
    const t = monta();
    await t.pronto;
    t.ctl.rispondi = () => ({ status: 400, corpo: { errore: 'Alcuni campi non sono validi', campi: { partita_iva: 'Partita IVA non valida', iban: 'IBAN non valido' } } });
    scrivi(ctrl(t.corpo, 'partita_iva'), '1');
    scrivi(ctrl(t.corpo, 'iban'), 'x');
    bottone(t.corpo, 'Salva').dispatch('click');
    await flush();
    expect(errDi(t.corpo, 'partita_iva').textContent).toContain('Partita IVA non valida');
    expect(errDi(t.corpo, 'iban').textContent).toContain('IBAN non valido');
    expect(errDi(t.corpo, 'partita_iva').getAttribute('role')).toBe('alert');
    expect(ctrl(t.corpo, 'partita_iva').getAttribute('aria-invalid')).toBe('true');
    expect(ctrl(t.corpo, 'iban').getAttribute('aria-invalid')).toBe('true');
    expect(ctrl(t.corpo, 'telefono').getAttribute('aria-invalid')).toBeNull();
    expect(attivo).toBe(ctrl(t.corpo, 'partita_iva'));
    // i valori digitati restano, il pulsante torna disponibile
    expect(ctrl(t.corpo, 'iban').value).toBe('x');
    expect(bottone(t.corpo, 'Salva').disabled).toBe(false);
    // secondo tentativo riuscito: gli errori spariscono
    t.ctl.rispondi = () => ({ status: 200, corpo: STATO });
    bottone(t.corpo, 'Salva').dispatch('click');
    await flush();
    expect(t.corpo.textContent).not.toContain('Partita IVA non valida');
  });

  it('errore senza campi: messaggio generale; accesso non recente: si apre il riquadro dell’OTP e, rinunciando, si dice che l’azione non è stata eseguita', async () => {
    const t = monta();
    await t.pronto;
    t.ctl.rispondi = () => ({ status: 500, corpo: { errore: 'Errore del server' } });
    scrivi(ctrl(t.corpo, 'iban'), 'x');
    bottone(t.corpo, 'Salva').dispatch('click');
    await flush();
    expect(perId(t.corpo, 'imp-fat-e').textContent).toContain('Errore del server');
    t.ctl.rispondi = () => ({ status: 401, corpo: { errore: 'rifai_login', rifai_login: true } });
    bottone(t.corpo, 'Salva').dispatch('click');
    await flush();
    expect(t.riautenticazioni).toHaveLength(1);
    expect(perId(t.corpo, 'imp-fat-e').textContent).toContain('Serve il codice OTP: azione non eseguita.');
    expect(bottone(t.corpo, 'Salva').disabled).toBe(false);
  });

  it('Annulla modifiche rimette i valori e toglie gli errori, senza richieste', async () => {
    const t = monta();
    await t.pronto;
    t.ctl.rispondi = () => ({ status: 400, corpo: { errore: 'Dati non validi', campi: { iban: 'IBAN non valido' } } });
    scrivi(ctrl(t.corpo, 'iban'), 'x');
    bottone(t.corpo, 'Salva').dispatch('click');
    await flush();
    const n = t.richieste.length;
    bottone(t.corpo, 'Annulla modifiche').dispatch('click');
    expect(ctrl(t.corpo, 'iban').value).toBe('');
    expect(ctrl(t.corpo, 'iban').getAttribute('aria-invalid')).toBeNull();
    expect(errDi(t.corpo, 'iban').textContent).toBe('');
    expect(bottone(t.corpo, 'Salva').disabled).toBe(true);
    expect(t.richieste).toHaveLength(n);
  });
});

describe('Impostazioni > Fatturazione: logo', () => {
  const file = (t: ReturnType<typeof monta>) => perId(t.corpo, 'imp-fat-logo-f');
  const scegli = (t: ReturnType<typeof monta>, f: { name: string; type: string; size: number }) => {
    file(t).files = [f];
    file(t).dispatch('change');
  };

  it('senza logo: campo file con i tipi ammessi, niente anteprima né «Togli il logo»; con logo: anteprima con testo alternativo e «Togli il logo»', async () => {
    const t = monta();
    await t.pronto;
    expect(file(t).getAttribute('accept')).toBe('image/png,image/jpeg,image/webp');
    expect(tutti(t.corpo, (n) => n.tagName === 'img')).toHaveLength(0);
    expect(t.corpo.textContent).toContain('Nessun logo');
    expect(t.corpo.textContent).not.toContain('Togli il logo');
    expect(t.corpo.textContent).toContain('SVG non ammesso');
    const c = monta({ ...STATO, logo: { presente: true, data_uri: 'data:image/png;base64,AAAA' } });
    await c.pronto;
    const img = tutti(c.corpo, (n) => n.tagName === 'img');
    expect(img).toHaveLength(1);
    expect(img[0]!.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(img[0]!.getAttribute('alt')).toBe('Logo attuale dei documenti');
    expect(bottone(c.corpo, 'Togli il logo')).toBeDefined();
  });

  it('tipo non ammesso (SVG) o file troppo grande: errore accanto al campo e nessuna richiesta, nessuna lettura del file', async () => {
    const t = monta();
    await t.pronto;
    scegli(t, { name: 'a.svg', type: 'image/svg+xml', size: 100 });
    expect(perId(t.corpo, 'imp-fat-logo-e').textContent).toContain('PNG, JPEG o WebP (SVG non ammesso)');
    expect(file(t).getAttribute('aria-invalid')).toBe('true');
    scegli(t, { name: 'grande.png', type: 'image/png', size: 22001 });
    expect(perId(t.corpo, 'imp-fat-logo-e').textContent).toContain('troppo grande');
    expect(t.letture).toEqual([]);
    expect(t.richieste.map((x) => x.metodo)).toEqual(['GET']);
  });

  it('file valido: letto come data URI e mandato con una PUT; avviso, pagina ridisegnata', async () => {
    const t = monta();
    await t.pronto;
    t.ctl.rispondi = () => ({ status: 200, corpo: { ...STATO, logo: { presente: true, data_uri: 'data:image/png;base64,AAAA' } } });
    scegli(t, { name: 'logo.png', type: 'image/png', size: 5000 });
    await flush();
    expect(t.letture).toEqual(['logo.png']);
    const put = t.richieste.filter((x) => x.metodo === 'PUT');
    expect(put).toEqual([{ metodo: 'PUT', url: '/dashboard/api/impostazioni/studio/logo', corpo: { immagine: 'data:image/png;base64,AAAA' } }]);
    expect(t.toast).toContain('Logo salvato');
    expect(tutti(t.corpo, (n) => n.tagName === 'img')).toHaveLength(1);
  });

  it('il servizio rifiuta il logo: messaggio accanto al campo; accesso non recente: riautenticazione', async () => {
    const t = monta();
    await t.pronto;
    t.ctl.rispondi = () => ({ status: 400, corpo: { errore: 'Il file non è un’immagine valida' } });
    scegli(t, { name: 'logo.png', type: 'image/png', size: 5000 });
    await flush();
    expect(perId(t.corpo, 'imp-fat-logo-e').textContent).toContain('Il file non è un’immagine valida');
    t.ctl.rispondi = () => ({ status: 401, corpo: { errore: 'rifai_login', rifai_login: true } });
    scegli(t, { name: 'logo.png', type: 'image/png', size: 5000 });
    await flush();
    expect(t.riautenticazioni).toHaveLength(1);
  });

  it('«Togli il logo» chiede conferma e solo dopo manda la DELETE', async () => {
    const t = monta({ ...STATO, logo: { presente: true, data_uri: 'data:image/png;base64,AAAA' } });
    await t.pronto;
    bottone(t.corpo, 'Togli il logo').dispatch('click');
    expect(t.conferme).toHaveLength(1);
    expect(t.conferme[0]!.titolo).toBe('Togliere il logo?');
    expect(t.richieste.filter((x) => x.metodo === 'DELETE')).toHaveLength(0);
    t.ctl.rispondi = () => ({ status: 200, corpo: STATO });
    t.conferme[0]!.fn();
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'DELETE').map((x) => x.url)).toEqual(['/dashboard/api/impostazioni/studio/logo']);
    expect(t.toast).toContain('Logo tolto');
    expect(tutti(t.corpo, (n) => n.tagName === 'img')).toHaveLength(0);
  });
});

describe('Impostazioni > Fatturazione: regole del sorgente', () => {
  it('niente backtick né ${ nel codice del portale, niente stili in linea né innerHTML, prefisso imp_fat_ per le funzioni di supporto', () => {
    const corpo = IMP_FATTURAZIONE.replace(/^export const[^`]*`/, '');
    expect(corpo).not.toContain('${');
    expect(corpo).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(corpo).not.toMatch(/\.style\b|style\s*:|\bstyle=/);
    expect(NOMI_IMP.length).toBeGreaterThan(0);
    for (const n of NOMI_IMP) expect(n).toMatch(/^imp_fat(_|turazione$)/);
  });

  it('la voce è registrata in Impostazioni e nel nucleo', () => {
    expect(S).toContain('function imp_fatturazione(');
    expect(S).toContain("'fatturazione'");
    expect(S).toContain('impostazioniFatturazione');
  });
});

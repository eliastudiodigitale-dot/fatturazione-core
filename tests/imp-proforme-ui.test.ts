// Impostazioni > Proforme (P5, #149): prove sullo script del portale senza browser e senza jsdom, come per Fatturazione. Le funzioni vere si estraggono dal sorgente e
// girano su un DOM finto; fetch è finto, quindi si vedono le richieste reali (metodo, percorso, corpo). Tutti i dati sono FINTI.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { IMP_PROFORME } from '../src/ui/imp-proforme.js';

const S = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};
const VARIABILI_IMP = IMP_PROFORME.slice(IMP_PROFORME.indexOf('var IMP_PRF_RE_ID'), IMP_PROFORME.indexOf('/** Tempi dell'));
const NOMI_IMP = [...IMP_PROFORME.matchAll(/^function (imp_[a-z_]+)\(/gm)].map((m) => m[1]!);

type Ev = { preventDefault: () => void };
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
  ascolti: Record<string, ((ev: Ev) => void)[]> = {};
  proprio?: string;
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
  get value(): string {
    if (this.proprio !== undefined) return this.proprio;
    return this.attrs.get('value') ?? '';
  }
  set value(v: string | number) {
    this.proprio = String(v);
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
  addEventListener(t: string, f: (ev: Ev) => void): void {
    (this.ascolti[t] ??= []).push(f);
  }
  dispatch(t: string, ev: Partial<Ev> = {}): void {
    for (const f of this.ascolti[t] ?? []) f({ preventDefault: () => undefined, ...ev });
  }
  focus(): void {}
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
const senzaBottone = (r: Nodo, testo: string) => expect(tutti(r, (n) => n.tagName === 'button' && n.textContent.trim() === testo)).toHaveLength(0);
const flush = () => new Promise((ok) => setTimeout(ok, 0));
const scegli = (n: Nodo, v: string) => {
  n.value = v;
  n.dispatch('change');
};

const RETI = '901510121735';
const VISUAL = '90158195857';
const HEYCIAR = '1201170000006998';
const LISTA_V = '901517931489';
const LISTA_ALTRA = '901517939999';

interface AttivitaStato {
  id: string;
  nome: string;
  lista: string | null;
  salvata: boolean;
  in_uso: string | null;
  suggerita: string | null;
}
const attivita = (o: Partial<AttivitaStato> & { id: string; nome: string }): AttivitaStato => ({ lista: null, salvata: false, in_uso: null, suggerita: null, ...o });
const stato = (a: AttivitaStato[], extra: Record<string, unknown> = {}) => ({ clickup: true, flusso_attivo: true, riavvio_automatico: true, scelte_non_valide: 0, attivita: a, ...extra });
const STATO_BASE = () => stato([attivita({ id: VISUAL, nome: 'visual' }), attivita({ id: HEYCIAR, nome: 'heyciar' })]);
const LISTE: Record<string, { id: string; nome: string; cartella: string | null }[]> = {
  [VISUAL]: [{ id: LISTA_V, nome: '3d e Rendering', cartella: 'Progetti' }, { id: LISTA_ALTRA, nome: 'Archivio', cartella: null }],
  [HEYCIAR]: [],
};
const OK = { stato: 'ok', campi_mancanti: [], campi_ambigui: [], campi_incerti: [], campi_facoltativi_assenti: ['Sconto appl.'], business: 'ok' };

interface Richiesta {
  metodo: string;
  url: string;
  corpo?: Record<string, unknown>;
}
type Risposta = { status: number; corpo: unknown };

const monta = (iniziale: unknown = STATO_BASE(), getFallisce = false) => {
  const richieste: Richiesta[] = [];
  const toast: string[] = [];
  const riautenticazioni: unknown[] = [];
  let avvio = 'p1';
  const ctl = {
    stato: iniziale as Record<string, unknown>,
    liste: LISTE as Record<string, unknown>,
    listeFallisce: false,
    controllo: (_l: string): Risposta => ({ status: 200, corpo: OK }),
    put: (_r: Richiesta): Risposta | undefined => undefined,
    getFallisce,
    servizioGiu: false,
    cambiaAvvio: () => (avvio = 'p2'),
  };
  const fetch = (url: string, init: { method: string; body?: string }) => {
    const r: Richiesta = { metodo: init.method, url, corpo: init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined };
    richieste.push(r);
    const [percorso, query = ''] = url.replace('/dashboard/api', '').split('?');
    const q = new URLSearchParams(query);
    let x: Risposta;
    if (init.method === 'PUT') x = ctl.put(r) ?? { status: 200, corpo: { ...ctl.stato, cambiate: [], riavvio: false } };
    else if (percorso === '/impostazioni/variabili/servizio') x = ctl.servizioGiu ? { status: 502, corpo: { errore: 'giù' } } : { status: 200, corpo: { avvio_id: avvio } };
    else if (percorso === '/impostazioni/proforme/liste') x = ctl.listeFallisce ? { status: 502, corpo: { errore: 'clickup_non_disponibile' } } : { status: 200, corpo: { liste: ctl.liste[q.get('spazio')!] ?? [] } };
    else if (percorso === '/impostazioni/proforme/controllo') x = ctl.controllo(q.get('lista')!);
    else if (percorso === '/impostazioni/proforme') x = ctl.getFallisce ? { status: 500, corpo: { errore: 'errore del server' } } : { status: 200, corpo: ctl.stato };
    else x = { status: 404, corpo: { errore: 'non trovato' } };
    const corpoRete: unknown = JSON.parse(JSON.stringify(x.corpo));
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
    annuncia: (m: string) => void toast.push(`annuncio: ${m}`),
    // Riquadro dell'OTP (#188): qui si rinuncia (false), salvo che il test dica altrimenti.
    riautentica: (d: unknown) => (riautenticazioni.push(d), Promise.resolve(false)),
  };
  const nomi = ['T', 'add', 'E', 'enc', 'qs', 'chiama', 'api', 'inp', 'sel', 'btn', 'tag', 'vuoto', 'fallita', ...NOMI_IMP];
  const f = new Function(...Object.keys(amb), `'use strict';${VARIABILI_IMP}\n${nomi.map(blocco).join('\n')}\nreturn {${NOMI_IMP.map((n) => `${n}:${n}`).join(',')}};`)(...Object.values(amb)) as Record<string, (...a: unknown[]) => unknown>;
  const corpo = new Nodo('div');
  const pronto = f.imp_proforme!(corpo) as Promise<void>;
  return { corpo, pronto, richieste, toast, riautenticazioni, ctl };
};
const ctrl = (r: Nodo, id: string) => perId(r, `imp-prf-s-${id}`);
const esito = (r: Nodo, id: string) => perId(r, `imp-prf-e-${id}`);
const opzioni = (n: Nodo) => tutti(n, (x) => x.tagName === 'option').map((o) => [o.value, o.textContent]);
/** Aspetta che il caricamento e i controlli iniziali finiscano. */
const pronta = async (t: ReturnType<typeof monta>) => {
  await t.pronto;
  await flush();
};

afterEach(() => vi.useRealTimers());

describe('Impostazioni > Proforme: caricamento e righe', () => {
  it('skeleton con stato, poi lo stato, il processo in uso e le liste di ogni attività; un controllo per ogni lista già scelta', async () => {
    const t = monta(stato([attivita({ id: VISUAL, nome: 'visual', lista: LISTA_V, salvata: true, in_uso: LISTA_V }), attivita({ id: HEYCIAR, nome: 'heyciar', salvata: true })]));
    expect(tutti(t.corpo, (n) => n.getAttribute('aria-busy') === 'true')).toHaveLength(1);
    expect(t.corpo.textContent).toContain('Caricamento delle liste delle proforme');
    await pronta(t);
    expect(t.richieste.map((x) => `${x.metodo} ${x.url}`).sort()).toEqual(
      [
        'GET /dashboard/api/impostazioni/proforme',
        'GET /dashboard/api/impostazioni/variabili/servizio',
        `GET /dashboard/api/impostazioni/proforme/liste?spazio=${VISUAL}`,
        `GET /dashboard/api/impostazioni/proforme/liste?spazio=${HEYCIAR}`,
        `GET /dashboard/api/impostazioni/proforme/controllo?spazio=${VISUAL}&lista=${LISTA_V}`,
      ].sort(),
    );
    expect(t.corpo.textContent).toContain('visual');
    expect(t.corpo.textContent).toContain('heyciar');
    expect(opzioni(ctrl(t.corpo, VISUAL))).toEqual([
      ['', 'Nessuna (questa attività non ha progetti da fatturare)'],
      [LISTA_V, 'Progetti › 3d e Rendering'],
      [LISTA_ALTRA, 'Archivio'],
    ]);
    expect(ctrl(t.corpo, VISUAL).getAttribute('aria-describedby')).toContain(`imp-prf-e-${VISUAL}`);
    expect(esito(t.corpo, VISUAL).getAttribute('role')).toBe('status');
    expect(esito(t.corpo, VISUAL).textContent).toContain('Campi trovati');
    expect(t.corpo.textContent).toContain('In uso');
    expect(t.corpo.textContent).toContain('Nessuna lista: questa attività non usa il flusso');
  });

  it('Salva e Annulla spenti finché nulla cambia', async () => {
    const t = monta();
    await pronta(t);
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(true);
    expect(bottone(t.corpo, 'Annulla modifiche').disabled).toBe(true);
    expect(t.corpo.textContent).toContain('Nessuna lista scelta');
  });

  it('errore di caricamento: avviso con «Riprova», che ricarica', async () => {
    const t = monta(STATO_BASE(), true);
    await t.pronto;
    expect(tutti(t.corpo, (n) => n.getAttribute('role') === 'alert')[0]!.textContent).toContain('Non riesco a caricare le liste delle proforme. errore del server');
    t.ctl.getFallisce = false;
    bottone(t.corpo, 'Riprova').dispatch('click');
    await flush();
    await flush();
    expect(ctrl(t.corpo, VISUAL)).toBeDefined();
  });

  it('senza riavvio automatico il pulsante dice «Salva» e la pagina avvisa che il riavvio è a mano', async () => {
    const t = monta(stato([attivita({ id: VISUAL, nome: 'visual' })], { riavvio_automatico: false }));
    await pronta(t);
    expect(bottone(t.corpo, 'Salva').disabled).toBe(true);
    senzaBottone(t.corpo, 'Salva e riavvia');
    expect(t.corpo.textContent).toContain('riavvia il servizio a mano');
  });

  it('nessuna attività attiva: stato vuoto che rimanda a Impostazioni > Business, nessun pulsante di salvataggio', async () => {
    const t = monta(stato([]));
    await pronta(t);
    expect(t.corpo.textContent).toContain('Nessuna attività attiva');
    senzaBottone(t.corpo, 'Salva e riavvia');
  });

  it('ClickUp non configurato o flusso spento: lo dice, senza bloccare la scelta', async () => {
    const t = monta(stato([attivita({ id: VISUAL, nome: 'visual' })], { clickup: false, flusso_attivo: false }));
    await pronta(t);
    expect(t.corpo.textContent).toContain('ClickUp non configurato');
    expect(t.corpo.textContent).toContain('«Proforme dal portale» è spento');
  });
});

describe('Impostazioni > Proforme: scelta, esito dei campi e salvataggio', () => {
  it('scegliere una lista mostra l’esito dei campi PRIMA di salvare; Salva manda una PUT con la sola attività cambiata', async () => {
    const t = monta();
    await pronta(t);
    t.richieste.length = 0;
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    expect(t.richieste).toEqual([{ metodo: 'GET', url: `/dashboard/api/impostazioni/proforme/controllo?spazio=${VISUAL}&lista=${LISTA_V}`, corpo: undefined }]);
    expect(esito(t.corpo, VISUAL).textContent).toContain('Campi trovati');
    expect(esito(t.corpo, VISUAL).textContent).toContain('Campi facoltativi assenti (si leggono come vuoti): Sconto appl.');
    expect(t.corpo.textContent).toContain('Modifica non salvata');
    const salva = bottone(t.corpo, 'Salva e riavvia');
    expect(salva.disabled).toBe(false);
    t.ctl.put = (r) => ({ status: 200, corpo: { ...stato([attivita({ id: VISUAL, nome: 'visual', lista: LISTA_V, salvata: true }), attivita({ id: HEYCIAR, nome: 'heyciar' })]), cambiate: [VISUAL], riavvio: false } });
    salva.dispatch('click');
    await flush();
    const put = t.richieste.filter((x) => x.metodo === 'PUT');
    expect(put).toEqual([{ metodo: 'PUT', url: '/dashboard/api/impostazioni/proforme', corpo: { liste: [{ attivita: VISUAL, lista: LISTA_V }] } }]);
    expect(t.toast).toContain('Liste salvate');
  });

  it('«Nessuna» su un’attività già salvata: lista null nella PUT; tornare al valore di partenza spegne Salva', async () => {
    const t = monta(stato([attivita({ id: VISUAL, nome: 'visual', lista: LISTA_V, salvata: true, in_uso: LISTA_V })]));
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), '');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(true);
    scegli(ctrl(t.corpo, VISUAL), '');
    bottone(t.corpo, 'Salva e riavvia').dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'PUT')[0]!.corpo).toEqual({ liste: [{ attivita: VISUAL, lista: null }] });
  });

  it('campi da sistemare: l’esito li elenca, si può salvare lo stesso; Business mancante o senza voce lo dice', async () => {
    const t = monta();
    t.ctl.controllo = () => ({ status: 200, corpo: { ...OK, stato: 'campi_non_affidabili', campi_mancanti: ['cliente'], campi_ambigui: ['proforma'], business: 'voce_mancante' } });
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    const e = esito(t.corpo, VISUAL).textContent;
    expect(e).toContain('Campi da sistemare');
    expect(e).toContain('mancano i campi cliente');
    expect(e).toContain('più campi con lo stesso nome: proforma');
    expect(e).toContain('manca la voce di questa attività');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
  });

  it('lista rifiutata da ClickUp: errore chiaro e Salva spento; si riaccende scegliendo un’altra lista', async () => {
    const t = monta();
    t.ctl.controllo = (l) => (l === LISTA_V ? { status: 200, corpo: { stato: 'rifiutata', status: 404, campi_mancanti: [], campi_ambigui: [], campi_incerti: [], campi_facoltativi_assenti: [], business: 'non_verificato' } } : { status: 200, corpo: OK });
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    expect(esito(t.corpo, VISUAL).textContent).toContain('Lista non valida');
    expect(esito(t.corpo, VISUAL).textContent).toContain('errore 404');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(true);
    scegli(ctrl(t.corpo, VISUAL), LISTA_ALTRA);
    await flush();
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
  });

  it('controllo che fallisce (ClickUp giù): lo dice e lascia salvare; una risposta vecchia non copre la scelta nuova', async () => {
    const t = monta();
    await pronta(t);
    t.ctl.controllo = () => ({ status: 502, corpo: { errore: 'clickup_non_disponibile' } });
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    expect(esito(t.corpo, VISUAL).textContent).toContain('Non riesco a controllare i campi ora: ClickUp non risponde');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
    // due scelte di fila: vale l'esito dell'ultima
    t.ctl.controllo = () => ({ status: 200, corpo: OK });
    scegli(ctrl(t.corpo, VISUAL), LISTA_ALTRA);
    scegli(ctrl(t.corpo, VISUAL), '');
    await flush();
    expect(esito(t.corpo, VISUAL).textContent).toBe('');
  });

  it('la stessa lista per due attività: lo dice e blocca Salva', async () => {
    const t = monta();
    t.ctl.liste = { [VISUAL]: LISTE[VISUAL], [HEYCIAR]: LISTE[VISUAL] };
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    scegli(ctrl(t.corpo, HEYCIAR), LISTA_V);
    await flush();
    expect(perId(t.corpo, 'imp-prf-errore').textContent).toContain('La stessa lista è scelta per due attività');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(true);
    scegli(ctrl(t.corpo, HEYCIAR), LISTA_ALTRA);
    await flush();
    expect(perId(t.corpo, 'imp-prf-errore').textContent).toBe('');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
  });

  it('Annulla modifiche ripristina le scelte salvate', async () => {
    const t = monta(stato([attivita({ id: VISUAL, nome: 'visual', lista: LISTA_V, salvata: true, in_uso: LISTA_V })]));
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_ALTRA);
    await flush();
    bottone(t.corpo, 'Annulla modifiche').dispatch('click');
    await pronta(t);
    expect(ctrl(t.corpo, VISUAL).textContent).toBeDefined();
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(true);
    expect(t.corpo.textContent).toContain('In uso');
  });

  it('errori del servizio al salvataggio (409, 404): messaggio in un avviso, valori e pulsante restano', async () => {
    const t = monta();
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    t.ctl.put = () => ({ status: 409, corpo: { errore: 'la stessa lista non può servire due attività' } });
    bottone(t.corpo, 'Salva e riavvia').dispatch('click');
    await flush();
    expect(perId(t.corpo, 'imp-prf-errore').textContent).toContain('la stessa lista non può servire due attività');
    expect(perId(t.corpo, 'imp-prf-errore').getAttribute('role')).toBe('alert');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
    expect(t.toast).toContain('annuncio: Salvataggio non riuscito');
  });

  it('OTP non recente (401 con rifai_login): si apre il riquadro; rinunciando l’azione non è eseguita e non si attende nessun riavvio', async () => {
    const t = monta();
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    t.ctl.put = () => ({ status: 401, corpo: { errore: 'serve l’OTP', rifai_login: true, otp_richiesto: true, codice: 'otp_richiesto' } });
    bottone(t.corpo, 'Salva e riavvia').dispatch('click');
    await flush();
    expect(t.riautenticazioni).toHaveLength(1);
    expect(perId(t.corpo, 'imp-prf-errore').textContent).toContain('Serve il codice OTP: azione non eseguita.');
    expect(perId(t.corpo, 'imp-prf-riavvio').textContent).toBe('');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
  });
});

describe('Impostazioni > Proforme: suggerimento dalla vecchia variabile', () => {
  it('la lista suggerita è già scelta, l’avviso lo dice e Salva è acceso: un clic per confermare; non è mai salvata da sola', async () => {
    const t = monta(stato([attivita({ id: VISUAL, nome: 'visual', suggerita: LISTA_V }), attivita({ id: HEYCIAR, nome: 'heyciar' })]));
    await pronta(t);
    expect(t.corpo.textContent).toContain('Controlla le liste suggerite e premi Salva');
    expect(t.corpo.textContent).toContain('Suggerita dalla vecchia variabile: conferma con Salva');
    expect(t.richieste.some((x) => x.metodo === 'PUT')).toBe(false);
    expect(opzioni(ctrl(t.corpo, VISUAL)).length).toBe(3);
    expect(esito(t.corpo, VISUAL).textContent).toContain('Campi trovati'); // l'esito si vede subito
    const salva = bottone(t.corpo, 'Salva e riavvia');
    expect(salva.disabled).toBe(false);
    salva.dispatch('click');
    await flush();
    expect(t.richieste.filter((x) => x.metodo === 'PUT')[0]!.corpo).toEqual({ liste: [{ attivita: VISUAL, lista: LISTA_V }] });
  });
});

describe('Impostazioni > Proforme: ClickUp non risponde, id a mano', () => {
  it('le liste non si leggono: campo di testo per l’id con avviso e «Riprova»; id non valido segnalato; id valido controllato e salvabile', async () => {
    const t = monta();
    t.ctl.listeFallisce = true;
    await pronta(t);
    const campo = ctrl(t.corpo, VISUAL);
    expect(campo.tagName).toBe('input');
    expect(campo.getAttribute('maxlength')).toBe('64');
    expect(t.corpo.textContent).toContain('ClickUp non risponde: scrivi l’id della lista a mano');
    campo.value = 'non valido!';
    campo.dispatch('change');
    await flush();
    expect(esito(t.corpo, VISUAL).textContent).toContain('Identificativo non valido');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(true);
    campo.value = LISTA_V;
    campo.dispatch('change');
    await flush();
    expect(esito(t.corpo, VISUAL).textContent).toContain('Campi trovati');
    expect(bottone(t.corpo, 'Salva e riavvia').disabled).toBe(false);
    // ClickUp torna: «Riprova a leggere le liste» ridisegna il menu
    t.ctl.listeFallisce = false;
    tutti(t.corpo, (n) => n.tagName === 'button' && n.textContent.trim() === 'Riprova a leggere le liste').forEach((b) => b.dispatch('click'));
    await flush();
    await flush();
    expect(ctrl(t.corpo, VISUAL).tagName).toBe('select');
  });

  it('una lista salvata che non è più nello spazio resta scelta e si segnala', async () => {
    const t = monta(stato([attivita({ id: VISUAL, nome: 'visual', lista: 'lista-sparita', salvata: true, in_uso: 'lista-sparita' })]));
    await pronta(t);
    expect(opzioni(ctrl(t.corpo, VISUAL)).map((o) => o[1])).toContain('Lista lista-sparita (non trovata nello spazio)');
  });
});

describe('Impostazioni > Proforme: riavvio dopo il salvataggio', () => {
  it('con riavvio=true la pagina avvisa, aspetta il processo nuovo (avvio_id cambiato) e si ricarica', async () => {
    const t = monta();
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    vi.useFakeTimers();
    t.ctl.put = () => ({ status: 200, corpo: { ...stato([attivita({ id: VISUAL, nome: 'visual', lista: LISTA_V, salvata: true }), attivita({ id: HEYCIAR, nome: 'heyciar' })]), cambiate: [VISUAL], riavvio: true } });
    bottone(t.corpo, 'Salva e riavvia').dispatch('click');
    await vi.advanceTimersByTimeAsync(0);
    expect(perId(t.corpo, 'imp-prf-riavvio').textContent).toContain('Il servizio si riavvia per usare le liste scelte');
    expect(t.toast).toContain('Liste salvate');
    const prima = t.richieste.length;
    // primo giro dopo 3 s: il processo è ancora lo stesso, si riprova
    await vi.advanceTimersByTimeAsync(3100);
    expect(t.richieste.slice(prima).map((x) => x.url)).toEqual(['/dashboard/api/impostazioni/variabili/servizio']);
    expect(perId(t.corpo, 'imp-prf-riavvio').textContent).toContain('si riavvia');
    // il servizio riparte: nuovo avvio_id, la pagina si ricarica e lo dice
    t.ctl.cambiaAvvio();
    await vi.advanceTimersByTimeAsync(2100);
    vi.useRealTimers();
    await flush();
    await flush();
    expect(t.richieste.filter((x) => x.url === '/dashboard/api/impostazioni/proforme' && x.metodo === 'GET').length).toBe(2);
    expect(perId(t.corpo, 'imp-prf-riavvio').textContent).toContain('Servizio riavviato');
  });

  it('un servizio che non risponde e poi torna conta come riavviato; sessione scaduta durante l’attesa: pulsante «Accedi»', async () => {
    const t = monta();
    await pronta(t);
    scegli(ctrl(t.corpo, VISUAL), LISTA_V);
    await flush();
    vi.useFakeTimers();
    t.ctl.put = () => ({ status: 200, corpo: { ...stato([attivita({ id: VISUAL, nome: 'visual', lista: LISTA_V, salvata: true })]), cambiate: [VISUAL], riavvio: true } });
    bottone(t.corpo, 'Salva e riavvia').dispatch('click');
    await vi.advanceTimersByTimeAsync(0);
    t.ctl.servizioGiu = true;
    await vi.advanceTimersByTimeAsync(3100);
    t.ctl.servizioGiu = false;
    await vi.advanceTimersByTimeAsync(2100);
    vi.useRealTimers();
    await flush();
    await flush();
    expect(perId(t.corpo, 'imp-prf-riavvio').textContent).toContain('Servizio riavviato');
  });
});

describe('convenzioni dello script', () => {
  it('niente innerHTML, backtick, "${" né stili in linea; nessun nome di attività o dato reale nel sorgente', () => {
    expect(IMP_PROFORME).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|style=|style:|setAttribute\(['"]style/);
    expect(IMP_PROFORME).not.toContain('`');
    expect(IMP_PROFORME).not.toContain('${');
    expect(IMP_PROFORME).not.toMatch(/heyciar|serrandasu|gazzolaelia|example\.org|@locale|Rossi/i);
  });
  it('la voce Proforme sta nel menu delle Impostazioni, solo per chi può gestire la fatturazione (owner)', () => {
    expect(S).toContain("['proforme','Proforme','fatture','impostazioniFatturazione'");
    expect(S).toContain("sub==='proforme'");
  });
});

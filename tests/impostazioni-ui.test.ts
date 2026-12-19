// Impostazioni (U-0): terreno comune per Variabili, Business, Utenti e Registro. Prove statiche sullo script del portale, senza browser:
// le funzioni si estraggono dal sorgente e si compilano con new Function, con finti fetch, location e finestre (stesso stile di dashboard.test.ts).
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { IMP_BUSINESS } from '../src/ui/imp-business.js';
import { IMP_VARIABILI } from '../src/ui/imp-variabili.js';

const S = _perTest.SCRIPT;
// una funzione di primo livello: su una riga sola oppure fino alla "}" a inizio riga
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};
const compila = <T>(nomi: string[], ritorno: string, ambiente: Record<string, unknown> = {}): T =>
  new Function(...Object.keys(ambiente), `${nomi.map(blocco).join('\n')}\nreturn ${ritorno};`)(...Object.values(ambiente)) as T;

interface Dati {
  errore?: string;
  rifai_login?: boolean;
  url_login?: string;
}
interface Errore extends Error {
  status?: number;
  dati?: Dati;
  gestita?: boolean;
}
const risposta = (status: number, corpo: unknown, nonJson = false) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => (nonJson ? Promise.reject(new Error('non json')) : Promise.resolve(corpo)),
  blob: () => Promise.resolve({ finto: 'blob' }),
});
const RIFAI = { errore: 'conferma di nuovo l’accesso', rifai_login: true, url_login: '/dashboard/login?riautentica=1' };

describe('chiama: 401 e riautenticazione (#58 D11)', () => {
  const crea = (r: unknown) => {
    const location = { href: '' };
    const chiama = compila<(m: string, p: string, b?: unknown, o?: unknown) => Promise<unknown>>(['chiama'], 'chiama', {
      fetch: () => Promise.resolve(r),
      location,
      window: {},
    });
    return { chiama, location };
  };

  it('401 con rifai_login: nessun reindirizzamento, errore con status e dati', async () => {
    const { chiama, location } = crea(risposta(401, RIFAI));
    const e = (await chiama('PUT', '/impostazioni/variabili/X', { valore: 1 }).catch((x: Errore) => x)) as Errore;
    expect(e).toBeInstanceOf(Error);
    expect(e.status).toBe(401);
    expect(e.dati).toEqual(RIFAI);
    expect(e.dati?.rifai_login).toBe(true);
    expect(location.href).toBe('');
  });

  it('401 senza rifai_login: porta ancora al login', async () => {
    for (const r of [risposta(401, { errore: 'non autenticato' }), risposta(401, {}, true)]) {
      const { chiama, location } = crea(r);
      const e = (await chiama('GET', '/me').catch((x: Errore) => x)) as Errore;
      expect(e.message).toBe('sessione scaduta');
      expect(location.href).toBe('/dashboard/login');
    }
  });

  it('senzaLogin: resta un errore 401 senza reindirizzamento, come prima', async () => {
    const { chiama, location } = crea(risposta(401, {}));
    const e = (await chiama('GET', '/oggi', undefined, { senzaLogin: true }).catch((x: Errore) => x)) as Errore;
    expect(e.status).toBe(401);
    expect(location.href).toBe('');
  });

  it('gli altri errori e le risposte buone non cambiano', async () => {
    const { chiama } = crea(risposta(403, { errore: 'vietato' }));
    const e = (await chiama('GET', '/x').catch((x: Errore) => x)) as Errore;
    expect([e.message, e.status]).toEqual(['vietato', 403]);
    expect(await crea(risposta(200, { ok: 1 })).chiama('GET', '/x')).toEqual({ ok: 1 });
  });

  it('fallita apre riautentica per rifai_login, non mostra nulla se già gestita, altrimenti avvisa', () => {
    const chiamate: string[] = [];
    const fallita = compila<(e: unknown) => void>(['fallita'], 'fallita', {
      riautentica: (d: Dati) => chiamate.push(`riautentica:${d.url_login}`),
      avviso: (m: string, err: boolean) => chiamate.push(`avviso:${m}:${err}`),
    });
    fallita(Object.assign(new Error('x'), { dati: RIFAI }));
    fallita(Object.assign(new Error('gia mostrata'), { gestita: true, dati: RIFAI }));
    fallita(new Error('boom'));
    fallita('testo');
    expect(chiamate).toEqual(['riautentica:/dashboard/login?riautentica=1', 'avviso:boom:true', 'avviso:testo:true']);
  });
});

describe('riautentica e ritorno alla pagina', () => {
  const finti = () => {
    const mem: Record<string, string> = {};
    const stato = { sostituito: '' };
    const modali: { titolo: string; corpo: { a?: { text?: string } }; azioni: { testo: string; pri?: boolean; fn?: () => void }[] }[] = [];
    const amb = {
      location: { href: '', hash: '#/impostazioni/variabili', pathname: '/dashboard' },
      sessionStorage: {
        getItem: (k: string) => (k in mem ? mem[k] : null),
        setItem: (k: string, v: string) => void (mem[k] = v),
        removeItem: (k: string) => void delete mem[k],
      },
      history: { replaceState: (_a: unknown, _b: unknown, u: string) => void (stato.sostituito = u) },
      E: (tag: string, a?: { text?: string }) => ({ tag, a }),
      modale: (titolo: string, corpo: { a?: { text?: string } }, azioni: { testo: string; pri?: boolean; fn?: () => void }[]) => void modali.push({ titolo, corpo, azioni }),
    };
    return { mem, modali, amb, stato };
  };

  it('riautentica: un modale con testo chiaro e un pulsante che porta a url_login; Annulla chiude', () => {
    const { amb, modali, mem } = finti();
    const riautentica = compila<(d: Dati) => void>(['salvaRitorno', 'riautentica'], 'riautentica', amb);
    riautentica(RIFAI);
    expect(modali).toHaveLength(1);
    const m = modali[0]!;
    expect(m.titolo).toMatch(/Conferma di nuovo l’accesso/);
    expect(m.corpo.a?.text).toBe('Per questa azione serve confermare di nuovo l’accesso. Tornerai a questa pagina, poi potrai ripetere l’azione.');
    expect(m.azioni.map((a) => a.testo)).toEqual(['Annulla', 'Conferma l’accesso']);
    expect(m.azioni[0]!.fn).toBeUndefined(); // modale() chiude da sé
    expect(m.azioni[1]!.pri).toBe(true);
    m.azioni[1]!.fn!();
    expect(amb.location.href).toBe('/dashboard/login?riautentica=1');
    // prima di partire ricorda la pagina (solo la parte dopo il #)
    expect(JSON.parse(mem['portale.ritorno']!).h).toBe('#/impostazioni/variabili');
  });

  it('url_login esterno o mancante: si usa sempre quello del portale (nessun open redirect)', () => {
    for (const d of [{ url_login: 'https://altro.example.net/login' }, { url_login: '//altro.example.net' }, { url_login: 'javascript:alert(1)' }, {}, undefined]) {
      const { amb, modali } = finti();
      const riautentica = compila<(d?: Dati) => void>(['salvaRitorno', 'riautentica'], 'riautentica', amb);
      riautentica(d);
      modali[0]!.azioni[1]!.fn!();
      expect(amb.location.href).toBe('/dashboard/login?riautentica=1');
    }
  });

  it('salvaRitorno accetta solo rotte del portale; ripristinaRitorno le rimette una volta, solo a pagina senza rotta e non scadute', () => {
    const f = () => {
      const x = finti();
      const fn = compila<{ salva: () => void; ripristina: () => void }>(['salvaRitorno', 'ripristinaRitorno'], '{salva:salvaRitorno,ripristina:ripristinaRitorno}', x.amb);
      return { ...x, ...fn };
    };
    // rotta valida con parametri
    let t = f();
    t.amb.location.hash = '#/ticket?stato=aperto,in_lavorazione';
    t.salva();
    expect(t.mem['portale.ritorno']).toBeDefined();
    t.amb.location.hash = '';
    t.ripristina();
    expect(t.stato.sostituito).toBe('/dashboard#/ticket?stato=aperto,in_lavorazione');
    expect(t.mem['portale.ritorno']).toBeUndefined(); // una sola volta
    // niente di pericoloso né fuori dal portale
    for (const h of ['#/x?u=javascript:alert(1)', '#/<script>', 'https://altro.example.net', '#', '', '#/a\\b', '#/' + 'a'.repeat(400)]) {
      t = f();
      t.amb.location.hash = h;
      t.salva();
      expect(t.mem['portale.ritorno'], h).toBeUndefined();
    }
    // già in una rotta: non si tocca
    t = f();
    t.mem['portale.ritorno'] = JSON.stringify({ h: '#/crm/clienti', t: Date.now() });
    t.amb.location.hash = '#/report';
    t.ripristina();
    expect(t.stato.sostituito).toBe('');
    // scaduto oppure manomesso in sessionStorage
    for (const v of [JSON.stringify({ h: '#/crm', t: Date.now() - 11 * 60000 }), JSON.stringify({ h: 'https://altro.example.net', t: Date.now() }), JSON.stringify({ h: '#/x?u=javascript:1', t: Date.now() }), 'non json']) {
      t = f();
      t.mem['portale.ritorno'] = v;
      t.amb.location.hash = '';
      t.ripristina();
      expect(t.stato.sostituito, v).toBe('');
      expect(t.mem['portale.ritorno']).toBeUndefined();
    }
  });

  it("l'avvio ripristina la rotta prima di disegnare la pagina", () => {
    const avvia = blocco('avvia');
    expect(avvia.indexOf('ripristinaRitorno()')).toBeGreaterThan(0);
    expect(avvia.indexOf('ripristinaRitorno()')).toBeLessThan(avvia.indexOf('carica();aggiornaBadge()'));
  });
});

describe('scaricaSicuro', () => {
  const crea = (r: unknown) => {
    const log: string[] = [];
    const location = { href: '' };
    const chiamate: { url: string; init: { method: string; credentials: string; headers: Record<string, string> } }[] = [];
    const a = { tag: 'a', click: () => log.push('click') };
    const amb = {
      fetch: (url: string, init: never) => (chiamate.push({ url, init }), Promise.resolve(r)),
      location,
      qs: compila<(p: unknown) => string>(['qs'], 'qs', {}),
      URL: { createObjectURL: () => (log.push('url'), 'blob:finto'), revokeObjectURL: () => log.push('revoca') },
      E: (_t: string, at: { href: string; download: string }) => Object.assign(a, at),
      document: { body: { appendChild: () => log.push('aggiunto'), removeChild: () => log.push('tolto') } },
      setTimeout: (f: () => void) => f(),
      riautentica: (d: Dati) => log.push(`riautentica:${d.url_login}`),
    };
    const scarica = compila<(p: string, q: unknown, n?: string) => Promise<void>>(['scaricaSicuro'], 'scaricaSicuro', amb);
    return { scarica, log, location, chiamate, a };
  };

  it('scarica con la sessione, passa dal blob e dà il nome al file', async () => {
    const { scarica, log, chiamate, a } = crea(risposta(200, {}));
    await scarica('/audit/csv', { da: '2026-01-01', vuoto: '' }, 'registro.csv');
    expect(chiamate[0]!.url).toBe('/dashboard/api/audit/csv?da=2026-01-01');
    expect(chiamate[0]!.init).toMatchObject({ method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } });
    expect(a).toMatchObject({ href: 'blob:finto', download: 'registro.csv' });
    expect(log).toEqual(['url', 'aggiunto', 'click', 'tolto', 'revoca']);
  });

  it('401 rifai_login: apre riautentica, errore già gestito, nessun reindirizzamento', async () => {
    const { scarica, log, location } = crea(risposta(401, RIFAI));
    const e = (await scarica('/audit/csv', {}).catch((x: Errore) => x)) as Errore;
    expect(log).toEqual(['riautentica:/dashboard/login?riautentica=1']);
    expect(e.gestita).toBe(true);
    expect(e.status).toBe(401);
    expect(location.href).toBe('');
  });

  it('401 semplice porta al login; altri errori lanciano il messaggio del server', async () => {
    const r1 = crea(risposta(401, { errore: 'no' }));
    const e1 = (await r1.scarica('/x', {}).catch((x: Errore) => x)) as Errore;
    expect([r1.location.href, e1.message, e1.gestita]).toEqual(['/dashboard/login', 'sessione scaduta', undefined]);
    const r2 = crea(risposta(403, { errore: 'vietato' }));
    const e2 = (await r2.scarica('/x', {}).catch((x: Errore) => x)) as Errore;
    expect([r2.location.href, e2.message, e2.status]).toEqual(['', 'vietato', 403]);
  });

  it('scarica (esportazioni) passa da scaricaSicuro e da fallita: con l\u2019OTP scaduto (#112) si apre la riautenticazione, non una pagina d\u2019errore', () => {
    expect(blocco('scarica')).toBe('function scarica(path,p){return scaricaSicuro(path,p).catch(fallita);}');
  });

  it('senza nome dato, il file prende il nome dell\u2019intestazione Content-Disposition del servizio (solo caratteri sicuri), altrimenti esportazione.csv', async () => {
    const conIntestazione = (cd: string | null) => ({ ...risposta(200, {}), headers: { get: (n: string) => (n === 'Content-Disposition' ? cd : null) } });
    for (const [cd, atteso] of [
      ['attachment; filename="documenti-2026-12-15.csv"', 'documenti-2026-12-15.csv'],
      ['attachment; filename="../../x\\y.csv"', 'esportazione.csv'],
      [null, 'esportazione.csv'],
    ] as const) {
      const { scarica, a } = crea(conIntestazione(cd));
      await scarica('/export/documenti', {});
      expect(a).toMatchObject({ download: atteso });
    }
  });
});

describe('Impostazioni: voci e dispatch per permesso (#58 D15)', () => {
  type Nodo = { tag: string; a?: Record<string, unknown>; k?: unknown; appendChild?: (x: unknown) => void };
  const monta = (sub: string, permessi: Record<string, boolean>) => {
    const chiamate: string[] = [];
    const figli: Nodo[] = [];
    let nav: Nodo | undefined;
    const corpoFinto = { corpo: true };
    const E = (tag: string, a?: Record<string, unknown>, k?: unknown): Nodo => ({ tag, a, k, appendChild: () => undefined });
    const amb = {
      E,
      I: (n: string) => `icona:${n}`,
      rotta: () => ({ sub }),
      puo: (n: string) => Boolean(permessi[n]),
      pagina: () => ({
        appendChild: (x: Nodo) => {
          figli.push(x);
          nav = (x.k as Nodo[])[0];
        },
      }),
      vai: (p: string) => chiamate.push(`vai:${p}`),
      S: { tasti: 1 },
      vuoto: (t: string) => (chiamate.push(`vuoto:${t}`), { vuoto: true }),
      personalizza: () => chiamate.push('personalizza'),
      risposteRapide: () => (chiamate.push('risposte'), Promise.resolve()),
      slaImpostazioni: () => (chiamate.push('sla'), Promise.resolve()),
      imp_variabili: (c: unknown) => (chiamate.push(`imp_variabili:${c === undefined ? 'x' : 'corpo'}`), Promise.resolve()),
      imp_business: () => (chiamate.push('imp_business'), Promise.resolve()),
      imp_utenti: () => (chiamate.push('imp_utenti'), Promise.resolve()),
      imp_registro: () => (chiamate.push('imp_registro'), Promise.resolve()),
    };
    const impostazioni = compila<() => Promise<void>>(['impostazioni'], 'impostazioni', amb);
    const fine = impostazioni();
    const bottoni = ((nav?.k ?? []) as Nodo[]).map((b) => ({ voce: (b.k as unknown[])[1] as string, on: b.a?.class === 'on', corrente: b.a?.['aria-current'] ?? null }));
    return { chiamate, bottoni, fine, nav, corpoFinto };
  };
  const OWNER = { impostazioni: true, impostazioniVariabili: true, impostazioniBusiness: true, utenti: true, audit: true };

  it('owner: tutte le voci, nell’ordine, con la corrente segnata anche per i lettori di schermo', () => {
    const r = monta('variabili', OWNER);
    expect(r.bottoni.map((b) => b.voce)).toEqual(['SLA', 'Risposte rapide', 'Variabili', 'Sicurezza', 'Business', 'Utenti', 'Registro attività', 'Personalizza']);
    expect(r.bottoni.filter((b) => b.on).map((b) => b.voce)).toEqual(['Variabili']);
    expect(r.bottoni.filter((b) => b.corrente === 'page').map((b) => b.voce)).toEqual(['Variabili']);
  });

  it('senza permessi: solo Personalizza; ogni voce compare solo con il suo permesso', () => {
    expect(monta('', {}).bottoni.map((b) => b.voce)).toEqual(['Personalizza']);
    expect(monta('', { impostazioniVariabili: true }).bottoni.map((b) => b.voce)).toEqual(['Variabili', 'Sicurezza', 'Personalizza']);
    expect(monta('', { impostazioniBusiness: true }).bottoni.map((b) => b.voce)).toEqual(['Business', 'Personalizza']);
    expect(monta('', { utenti: true }).bottoni.map((b) => b.voce)).toEqual(['Utenti', 'Personalizza']);
    expect(monta('', { audit: true }).bottoni.map((b) => b.voce)).toEqual(['Registro attività', 'Personalizza']);
    expect(monta('', { impostazioni: true }).bottoni.map((b) => b.voce)).toEqual(['SLA', 'Risposte rapide', 'Personalizza']);
  });

  it('il clic su una voce porta alla sua rotta', () => {
    const r = monta('sla', OWNER);
    const bottone = ((r.nav!.k as Nodo[])[2]!.a!.on as { click: () => void }).click;
    bottone();
    expect(r.chiamate).toContain('vai:impostazioni/variabili');
  });

  it('il dispatch chiama imp_variabili, imp_business, imp_utenti, imp_registro con il corpo', async () => {
    for (const [sub, atteso] of [['variabili', 'imp_variabili:corpo'], ['business', 'imp_business'], ['utenti', 'imp_utenti'], ['registro', 'imp_registro']] as const) {
      const r = monta(sub, OWNER);
      await r.fine;
      expect(r.chiamate, sub).toEqual([atteso]);
    }
  });

  it('senza il permesso della voce la pagina dice "Non disponibile", anche se si scrive la rotta a mano', async () => {
    for (const sub of ['variabili', 'business', 'utenti', 'registro']) {
      const r = monta(sub, { impostazioni: true, impostazioniVariabili: sub !== 'variabili', impostazioniBusiness: sub !== 'business', utenti: sub !== 'utenti', audit: sub !== 'registro' });
      await r.fine;
      expect(r.chiamate, sub).toEqual(['vuoto:Non disponibile per il tuo ruolo']);
    }
    // le voci di prima funzionano come prima
    const sla = monta('sla', { impostazioni: true });
    await sla.fine;
    expect(sla.chiamate).toEqual(['sla']);
    const risposte = monta('risposte', { impostazioni: true });
    await risposte.fine;
    expect(risposte.chiamate).toEqual(['risposte']);
    const nega = monta('sla', {});
    await nega.fine;
    expect(nega.chiamate).toEqual(['vuoto:Non disponibile per il tuo ruolo']);
  });
});

describe('nuovi file di interfaccia: regole del portale', () => {
  it('gli stub sono nello script, dopo Impostazioni e prima dell’avvio, con prefisso imp_', () => {
    for (const nome of ['imp_variabili', 'imp_business', 'imp_utenti', 'imp_registro']) {
      expect(S).toContain(`function ${nome}(corpo)`);
      expect(S.indexOf(`function ${nome}(`)).toBeGreaterThan(S.indexOf('function impostazioni('));
      expect(S.indexOf(`function ${nome}(`)).toBeLessThan(S.indexOf('function avvia('));
    }
    // il documento delle rotte ha i titoli
    for (const t of ["variabili:'Variabili'", "business:'Business'", "utenti:'Utenti'", "registro:'Registro attività'"]) expect(S).toContain(t);
  });

  it('niente innerHTML, stili in linea, backtick, nomi di attività o host nei nuovi pezzi', () => {
    for (const pezzo of [IMP_VARIABILI, IMP_BUSINESS, blocco('riautentica'), blocco('scaricaSicuro'), blocco('salvaRitorno'), blocco('ripristinaRitorno'), blocco('impostazioni')]) {
      expect(pezzo).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|style=|style:|setAttribute\(['"]style/);
      expect(pezzo).not.toMatch(/heyciar|serrandasu|gazzolaelia|example\.org|@locale|Rossi/i);
      expect(pezzo).not.toContain('`');
      expect(pezzo).not.toContain('${');
    }
    expect(S.split('innerHTML').length - 1).toBe(1);
    expect(S.match(/style:\s*['"]/g)?.length).toBe(2);
  });
});

// Impostazioni > Business, Utenti, Registro attività (U-I2): prove statiche sullo script del portale, senza browser.
// Le funzioni si estraggono dal sorgente e si compilano con new Function, con finti E, api, chiama, modale (stesso stile di impostazioni-ui.test.ts).
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { IMP_BUSINESS } from '../src/ui/imp-business.js';

const S = _perTest.SCRIPT;
const blocco = (nome: string): string => {
  const i = S.indexOf(`function ${nome}(`);
  expect(i, `manca function ${nome}`).toBeGreaterThanOrEqual(0);
  const riga = S.slice(i, S.indexOf('\n', i));
  return /\}\s*$/.test(riga) && riga.split('{').length === riga.split('}').length ? riga : S.slice(i, S.indexOf('\n}\n', i) + 2);
};
const compila = <T>(nomi: string[], ritorno: string, ambiente: Record<string, unknown> = {}, prima = ''): T =>
  new Function(...Object.keys(ambiente), `${prima}\n${nomi.map(blocco).join('\n')}\nreturn ${ritorno};`)(...Object.values(ambiente)) as T;

type Nodo = { tag: string; a: Record<string, unknown>; k: unknown };
const E = (tag: string, a?: Record<string, unknown> | null, k?: unknown): Nodo & { appendChild: (x: unknown) => void } => {
  const n = { tag, a: a ?? {}, k: k ?? [], appendChild: (x: unknown) => void ((Array.isArray(n.k) ? n.k : (n.k = [n.k])) as unknown[]).push(x) };
  return n;
};
/** Tutti i nodi dell'albero finto, in ordine. */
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

const PREFISSO = /^(IMP_|imp_)/;

describe('regole del portale per il nuovo pezzo', () => {
  it('niente innerHTML, stili in linea, backtick, ${, nomi di attività, host o dati di esempio', () => {
    expect(IMP_BUSINESS).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|style=|style:|setAttribute\(['"]style/);
    expect(IMP_BUSINESS).not.toMatch(/heyciar|serrandasu|gazzolaelia|example\.org|@locale|Rossi/i);
    expect(IMP_BUSINESS).not.toContain('`');
    expect(IMP_BUSINESS).not.toContain('${');
    expect(IMP_BUSINESS).not.toMatch(/https?:\/\/[a-z]/i); // nessuna risorsa o indirizzo esterno
    expect(S.split('innerHTML').length - 1).toBe(1);
    expect(S.match(/style:\s*['"]/g)?.length).toBe(2);
  });

  it('le funzioni e le variabili del pezzo hanno il prefisso imp_ (o IMP_), tranne nulla', () => {
    const funzioni = [...IMP_BUSINESS.matchAll(/^function ([A-Za-z0-9_]+)\(/gm)].map((m) => m[1]!);
    expect(funzioni.length).toBeGreaterThan(20);
    for (const f of funzioni) expect(f, f).toMatch(PREFISSO);
    const variabili = [...IMP_BUSINESS.matchAll(/^var ([A-Za-z0-9_]+)=/gm)].map((m) => m[1]!);
    for (const v of variabili) expect(v, v).toMatch(PREFISSO);
  });

  it('ogni richiesta di scrittura e di dettaglio è chiusa da un catch; le liste hanno Riprova', () => {
    const chiamate = IMP_BUSINESS.split('chiama(').length - 1;
    expect(chiamate).toBeGreaterThanOrEqual(4);
    expect(IMP_BUSINESS).toContain('.catch(fallita)');
    expect(IMP_BUSINESS).toMatch(/btn\('Riprova'/);
    // nessuna chiamata API senza un catch nella stessa funzione
    for (const nome of ['imp_bz_archivia', 'imp_bz_form', 'imp_bz_config', 'imp_bz_riepilogo', 'imp_bz_lista', 'imp_ut_carica', 'imp_rg_cerca', 'imp_rg_altri', 'imp_rg_esporta', 'imp_bz_conferma']) expect(blocco(nome), nome).toContain('.catch(');
  });

  it('gli stub sono sostituiti e restano tra Impostazioni e l’avvio', () => {
    for (const nome of ['imp_business', 'imp_utenti', 'imp_registro']) {
      expect(S).toContain(`function ${nome}(corpo)`);
      expect(S.indexOf(`function ${nome}(`)).toBeGreaterThan(S.indexOf('function impostazioni('));
      expect(S.indexOf(`function ${nome}(`)).toBeLessThan(S.indexOf('function avvia('));
    }
    expect(IMP_BUSINESS).not.toContain('In arrivo');
  });
});

describe('Business: id scritto a mano (solo senza ClickUp): solo cifre', () => {
  const valida = compila<(id: string | null) => { campo: string; msg: string } | null>(['imp_bz_valida'], 'imp_bz_valida', {}, `var IMP_BZ_SPAZIO=${/^[0-9]{1,20}$/.toString()};`);
  it('il controllo del client è quello degli id degli spazi ClickUp (numeri)', () => {
    const m = /var IMP_BZ_SPAZIO=(\/.*\/);/.exec(IMP_BUSINESS);
    expect(m?.[1]).toBe('/^[0-9]{1,20}$/');
  });
  it('accetta id numerici', () => {
    for (const id of ['1', '90158195857', '1201170000006998', '9'.repeat(20)]) expect(valida(id), id).toBeNull();
  });
  it('rifiuta tutto il resto e dice quale campo', () => {
    for (const id of ['', 'a', 'nome.dominio', '12a', '-1', ' 1', '1 2', '1.5', '9'.repeat(21), 'à']) expect(valida(id)?.campo, JSON.stringify(id)).toBe('imp-bz-id');
  });
  it('in modifica l’id non si controlla (null)', () => {
    expect(valida(null)).toBeNull();
  });
});

describe('Business: archiviazione con dettaglio e conferma prima della POST', () => {
  // imp_bz_archivia e imp_bz_conferma sono quelli reali dello script; E, api, chiama e modale sono finti
  const creaVera = (post: () => Promise<unknown> = () => Promise.resolve({ business: {}, avvisi: ['avviso dal servizio'] })) => {
    const log: string[] = [];
    const modali: { titolo: string; corpo: unknown; azioni: { testo: string; pri?: boolean; fn?: () => void }[] }[] = [];
    const amb = {
      E,
      I: (n: string) => ({ tag: 'icona', a: { n }, k: null }),
      kv: (r: unknown) => ({ tag: 'kv', a: {}, k: r }),
      num: (n: number) => String(n),
      nomeBiz: (id: string) => id,
      enc: encodeURIComponent,
      api: (p: string) => (log.push(`GET ${p}`), Promise.resolve({ business: { id: 'a.b', documenti: 3 }, avvisi_archiviazione: ['3 documenti collegati restano nello storico'] })),
      chiama: (m: string, p: string) => (log.push(`${m} ${p}`), post()),
      modale: (titolo: string, corpo: unknown, azioni: { testo: string; pri?: boolean; fn?: () => void }[]) => void modali.push({ titolo, corpo, azioni }),
      chiudiModale: () => log.push('chiudi'),
      fallita: (e: unknown) => log.push(`fallita ${(e as Error).message}`),
      imp_bz_fatto: (_c: unknown, msg: string, av: string[]) => log.push(`fatto ${msg} ${JSON.stringify(av)}`),
      imp_bz_lista: () => log.push('lista'),
    };
    const archivia = compila<(x: { id: string }, c: unknown) => Promise<void>>(['imp_bz_archivia', 'imp_bz_conferma'], 'imp_bz_archivia', amb);
    return { log, modali: () => modali, archivia };
  };

  it('prima GET del dettaglio, poi il modale; la POST parte solo dal pulsante principale', async () => {
    const t = creaVera();
    await t.archivia({ id: 'a.b' }, {});
    expect(t.log).toEqual(['GET /impostazioni/business/a.b']);
    const m = t.modali();
    expect(m).toHaveLength(1);
    expect(m[0]!.titolo).toMatch(/Archiviare/);
    expect(m[0]!.azioni.map((a) => a.testo)).toEqual(['Annulla', 'Archivia attività']);
    expect(m[0]!.azioni[0]!.fn).toBeUndefined(); // Annulla: chiude il modale e basta
    expect(t.log.some((l) => l.startsWith('POST'))).toBe(false);
    // conteggi e avvisi del dettaglio nel modale, come testo
    const tt = testi(m[0]!.corpo).join('|');
    expect(tt).toMatch(/i documenti emessi restano/);
    expect(tt).toContain('3 documenti collegati restano nello storico');
    const kvRighe = visita(m[0]!.corpo).find((n) => n.tag === 'kv')!.k as string[][];
    expect(kvRighe).toEqual([['Documenti', '3']]);
    // conferma esplicita: solo ora la POST
    m[0]!.azioni[1]!.fn!();
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.log).toEqual(['GET /impostazioni/business/a.b', 'POST /impostazioni/business/a.b/archivia', 'chiudi', 'fatto Attività archiviata ["avviso dal servizio"]']);
  });

  it('un secondo clic mentre la richiesta è in corso non ne manda un’altra', async () => {
    let sblocca: (v: unknown) => void = () => undefined;
    const t = creaVera(() => new Promise((r) => (sblocca = r)));
    await t.archivia({ id: 'a.b' }, {});
    const ok = t.modali()[0]!.azioni[1]!.fn!;
    ok();
    ok();
    expect(t.log.filter((l) => l.startsWith('POST'))).toHaveLength(1);
    sblocca({ business: {}, avvisi: [] });
  });

  it('409 "ultima attività": resta nel modale, in chiaro, e non chiude né dà il via a un avviso di successo', async () => {
    const errore = Object.assign(new Error('non puoi archiviare l’ultima attività attiva: crea o ripristina prima un’altra attività'), { status: 409 });
    const t = creaVera(() => Promise.reject(errore));
    await t.archivia({ id: 'a.b' }, {});
    t.modali()[0]!.azioni[1]!.fn!();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.log).not.toContain('chiudi');
    expect(t.log.some((l) => l.startsWith('fatto'))).toBe(false);
    expect(t.log).toContain('lista');
    // il messaggio del servizio è nell'area alert del modale, come testo
    const area = visita(t.modali()[0]!.corpo).find((n) => n.a.role === 'alert')!;
    const tt = testi(area).join('|');
    expect(tt).toMatch(/Ultima attività attiva/);
    expect(tt).toContain('non puoi archiviare l’ultima attività attiva');
  });

  it('un errore di rete o 401 va a fallita (riautenticazione compresa)', async () => {
    const t = creaVera(() => Promise.reject(Object.assign(new Error('boom'), { status: 500 })));
    await t.archivia({ id: 'a.b' }, {});
    t.modali()[0]!.azioni[1]!.fn!();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.log).toContain('fallita boom');
  });
});

describe('Business: colori, banner di ricarica, nessuno stile in linea', () => {
  it('il campione è un pulsante con ruolo radio, aria-label e aria-checked; la palette arriva dal servizio', () => {
    const b = blocco('imp_bz_colori');
    expect(b).toContain("role:'radio'");
    expect(b).toContain("'aria-checked'");
    expect(b).toContain("'aria-label'");
    expect(b).toContain("role:'radiogroup'");
    expect(b).toContain('ArrowRight');
    expect(IMP_BUSINESS).not.toMatch(/#[0-9a-fA-F]{6}['"]/); // nessun colore scritto nel codice
  });
  it('il pallino usa un cerchio SVG con fill solo se il colore è esadecimale, altrimenti il pallino automatico', () => {
    const creaDot = () => {
      const cerchi: Record<string, unknown>[] = [];
      const S2 = (tag: string, a: Record<string, unknown>) => ({ tag, a, appendChild: (x: { a: Record<string, unknown> }) => cerchi.push(x.a) });
      return { cerchi, imp_bz_dot: compila<(c: unknown, id: string) => unknown>(['imp_bz_dot'], 'imp_bz_dot', { S2, puntoBiz: (id: string) => `auto:${id}`, IMP_BZ_COLORE: /^#[0-9a-fA-F]{6}$/ }) };
    };
    const t = creaDot();
    const s = t.imp_bz_dot('#2f6fed', 'x') as { a: Record<string, unknown> };
    expect(s.a['aria-hidden']).toBe('true');
    expect(t.cerchi[0]).toMatchObject({ fill: '#2f6fed' });
    expect(creaDot().imp_bz_dot(null, 'x')).toBe('auto:x');
    for (const strano of ['red', '#12', 'url(#a)', '#2f6fed;x', '"><script>']) expect(creaDot().imp_bz_dot(strano, 'x'), strano).toBe('auto:x');
  });
  it('dopo ogni modifica riuscita compare l’invito a ricaricare, con un pulsante che fa location.reload()', () => {
    expect(blocco('imp_bz_fatto')).toContain('imp_bz_banner');
    const b = blocco('imp_bz_banner');
    expect(b).toContain('Ricarica il portale per aggiornare i selettori delle attività');
    expect(b).toContain('location.reload()');
    // nuova, modifica, archivia e ripristina passano tutte da imp_bz_fatto
    expect(blocco('imp_bz_form')).toContain('imp_bz_fatto');
    expect(blocco('imp_bz_archivia')).toContain('imp_bz_fatto');
    expect(blocco('imp_bz_ripristina')).toContain('imp_bz_fatto');
  });
  it('la modifica manda solo i campi cambiati e la creazione solo l’id scelto e il colore', () => {
    const b = blocco('imp_bz_form');
    expect(b).toContain("chiama('PATCH'");
    expect(b).toContain("chiama('POST','/impostazioni/business'");
    expect(b).toContain('cambi.colore');
    expect(b).not.toContain('cambi.nome'); // il nome non è nel DB (#73)
    expect(b).not.toContain('cambi.id'); // l’id non si cambia mai (#150)
    // 400, 404, 409 e 422 restano nel modale (anche un 404 sul PATCH: attività sparita nel frattempo); gli altri errori vanno a fallita
    expect(b).toContain('if(e&&(e.status===409||e.status===400||e.status===404||e.status===422))mostra(e.message,null);');
    expect(b.indexOf('e.status===404')).toBeLessThan(b.indexOf('else fallita(e)'));
    expect(b).toContain('if(cv)b.colore=cv');
    expect(b).toContain('if(err){mostra(err.msg,err.campo);return;}'); // la validazione precede la richiesta
    expect(b.indexOf('imp_bz_valida')).toBeLessThan(b.indexOf("chiama('POST'"));
  });
});

/** Nodo finto con i metodi del DOM che il modulo usa: basta a provare la logica senza browser. */
const EF = (tag: string, a?: Record<string, unknown> | null, k?: unknown) => {
  const n: Nodo & { value: unknown; textContent: string; setAttribute: (n: string, v: string) => void; addEventListener: (t: string, f: (e?: unknown) => void) => void; attrs: Record<string, string>; ascolti: Record<string, (e?: unknown) => void>; appendChild: (x: unknown) => void } = {
    tag, a: a ?? {}, k: k ?? [], value: (a ?? {}).value ?? '', textContent: '', attrs: {}, ascolti: {},
    setAttribute: (nome, v) => void (n.attrs[nome] = v),
    addEventListener: (t, f) => void (n.ascolti[t] = f),
    appendChild: (x: unknown) => void ((Array.isArray(n.k) ? n.k : (n.k = [n.k])) as unknown[]).push(x),
  };
  return n;
};
type Modale = { titolo: string; corpo: unknown; azioni: { testo: string; pri?: boolean; fn?: () => void }[] };
const soloCodice = (n: unknown) => visita(n).filter((x) => x.tag === 'code').map((x) => x.a.text);

describe('Nuova attività: lo spazio si sceglie da un elenco con i nomi (#150, #159)', () => {
  function crea(post: (b: unknown) => Promise<unknown> = (b) => Promise.resolve({ business: { id: (b as { id: string }).id } })) {
    const log: string[] = [];
    const corpiPost: unknown[] = [];
    const modali: Modale[] = [];
    const selezioni: { id: string; opz: unknown[]; tutte: string | undefined; nodo: ReturnType<typeof EF> }[] = [];
    const amb = {
      E: EF,
      I: (n: string) => ({ tag: 'icona', a: { n }, k: null }),
      kv: (r: unknown) => ({ tag: 'kv', a: {}, k: r }),
      campo: (t: string, ctrl: unknown) => ({ tag: 'campo', a: { text: t }, k: [ctrl] }),
      sel: (id: string, opz: unknown[], _c: unknown, tutte?: string) => {
        const nodo = EF('select', { id });
        selezioni.push({ id, opz, tutte, nodo });
        return nodo;
      },
      nomeBiz: (id: string) => `nome-${id}`,
      enc: encodeURIComponent,
      $: () => null,
      imp_bz: { palette: ['#2f6fed'] },
      IMP_BZ_SPAZIO: /^[0-9]{1,20}$/,
      imp_bz_colori: () => ({ nodo: EF('div'), valore: () => '' }),
      modale: (titolo: string, corpo: unknown, azioni: Modale['azioni']) => void modali.push({ titolo, corpo, azioni }),
      chiudiModale: () => log.push('chiudi'),
      avviso: (m: string) => log.push(`avviso ${m}`),
      fallita: (e: unknown) => log.push(`fallita ${(e as Error).message}`),
      chiama: (m: string, p: string, b?: unknown) => (log.push(`${m} ${p}`), corpiPost.push(b), post(b)),
      imp_bz_fatto: (_c: unknown, m: string) => log.push(`fatto ${m}`),
      imp_bz_config: (id: string, nuova: boolean) => log.push(`config ${id} ${nuova}`),
    };
    const form = compila<(x: unknown, c: unknown, sp: unknown) => void>(['imp_bz_valida', 'imp_bz_form'], 'imp_bz_form', amb);
    return { log, corpiPost, modali, selezioni, form };
  }
  const premi = async (m: Modale) => {
    m.azioni[1]!.fn!();
    await new Promise((r) => setTimeout(r, 0));
  };
  const alert = (m: Modale) => visita(m.corpo).find((n) => n.a.role === 'alert')!;

  it('con ClickUp: menu con il nome visibile e l’id come valore; nessun campo per scrivere l’id', async () => {
    const t = crea();
    t.form(null, {}, { disponibile: true, spazi: [{ id: '900200', nome: 'gamma' }, { id: '900201', nome: '' }] });
    const m = t.modali[0]!;
    expect(m.titolo).toBe('Nuova attività');
    expect(t.selezioni).toHaveLength(1);
    expect(t.selezioni[0]!.opz).toEqual([['900200', 'gamma'], ['900201', '900201']]); // senza nome resta l'id
    expect(t.selezioni[0]!.tutte).toBe('Scegli uno spazio');
    expect(visita(m.corpo).some((n) => n.tag === 'input')).toBe(false);
    // scegliendo uno spazio compare il suo identificativo e l'avvertenza che non cambia
    const aiuto = visita(m.corpo).find((n) => n.a.id === 'imp-bz-id-h') as ReturnType<typeof EF>;
    t.selezioni[0]!.nodo.value = '900200';
    t.selezioni[0]!.nodo.ascolti.change!();
    expect(aiuto.textContent).toContain('900200');
    expect(aiuto.textContent).toContain('non si può cambiare');
  });

  it('senza scelta non parte nessuna richiesta; con la scelta parte solo l’id (e il colore, se c’è)', async () => {
    const t = crea();
    t.form(null, {}, { disponibile: true, spazi: [{ id: '900200', nome: 'gamma' }] });
    const m = t.modali[0]!;
    await premi(m);
    expect(t.corpiPost).toEqual([]);
    expect(testi(alert(m)).join(' ')).toMatch(/Scegli lo spazio/);
    t.selezioni[0]!.nodo.value = '900200';
    await premi(m);
    expect(t.corpiPost).toEqual([{ id: '900200' }]);
    expect(t.log).toEqual(['POST /impostazioni/business', 'chiudi', 'fatto Attività creata', 'config 900200 true']); // poi la checklist
  });

  it('un secondo clic mentre la richiesta è in corso non ne manda un’altra', async () => {
    let sblocca: (v: unknown) => void = () => undefined;
    const t = crea(() => new Promise((r) => (sblocca = r)));
    t.form(null, {}, { disponibile: true, spazi: [{ id: '900200', nome: 'gamma' }] });
    t.selezioni[0]!.nodo.value = '900200';
    t.modali[0]!.azioni[1]!.fn!();
    t.modali[0]!.azioni[1]!.fn!();
    expect(t.corpiPost).toHaveLength(1);
    sblocca({ business: { id: '900200' } });
  });

  it('nessuno spazio da aggiungere: lo dice, senza campo libero', () => {
    const t = crea();
    t.form(null, {}, { disponibile: true, spazi: [] });
    const tt = testi(t.modali[0]!.corpo).join('|');
    expect(tt).toMatch(/tutti quelli del workspace sono già registrati/);
    expect(tt).toMatch(/P\.Iva/);
    expect(visita(t.modali[0]!.corpo).some((n) => n.tag === 'input')).toBe(false);
  });

  it('ClickUp non risponde: avviso e campo per l’id, solo cifre; un id non numerico non parte', async () => {
    const t = crea();
    t.form(null, {}, { disponibile: false, motivo: 'clickup_non_disponibile', spazi: [] });
    const m = t.modali[0]!;
    expect(testi(m.corpo).join('|')).toMatch(/ClickUp non risponde/);
    const input = visita(m.corpo).find((n) => n.tag === 'input') as ReturnType<typeof EF>;
    expect(input.a).toMatchObject({ id: 'imp-bz-id', inputmode: 'numeric' });
    input.value = 'nome.dominio';
    await premi(m);
    expect(t.corpiPost).toEqual([]);
    expect(testi(alert(m)).join(' ')).toMatch(/solo cifre/);
    input.value = ' 90158195857 ';
    await premi(m);
    expect(t.corpiPost).toEqual([{ id: '90158195857' }]);
  });

  it('ClickUp non collegato: l’avviso lo dice', () => {
    const t = crea();
    t.form(null, {}, { disponibile: false, motivo: 'clickup_non_configurato', spazi: [] });
    expect(testi(t.modali[0]!.corpo).join('|')).toMatch(/ClickUp non è collegato/);
  });

  it('un rifiuto del servizio (409, 422, 400, 404) resta nella finestra, senza avviso di successo né checklist', async () => {
    for (const status of [409, 422, 400, 404]) {
      const t = crea(() => Promise.reject(Object.assign(new Error('quest’attività è già registrata ma archiviata: ripristinala'), { status })));
      t.form(null, {}, { disponibile: true, spazi: [{ id: '900200', nome: 'gamma' }] });
      t.selezioni[0]!.nodo.value = '900200';
      await premi(t.modali[0]!);
      expect(t.log, String(status)).toEqual(['POST /impostazioni/business']);
      expect(testi(alert(t.modali[0]!)).join(' ')).toMatch(/ripristinala/);
    }
    const t = crea(() => Promise.reject(Object.assign(new Error('boom'), { status: 500 })));
    t.form(null, {}, { disponibile: true, spazi: [{ id: '900200', nome: 'gamma' }] });
    t.selezioni[0]!.nodo.value = '900200';
    await premi(t.modali[0]!);
    expect(t.log).toContain('fallita boom');
  });

  it('modifica: l’identificativo si vede ma non si cambia (nessun campo), si manda solo il colore cambiato', async () => {
    const t = crea();
    t.form({ id: '900200', colore: null }, {}, null);
    const m = t.modali[0]!;
    expect(m.titolo).toBe('Modifica attività');
    expect(soloCodice(m.corpo)).toEqual(['900200']);
    expect(visita(m.corpo).some((n) => n.tag === 'input' || n.tag === 'select')).toBe(false);
    await premi(m); // colore invariato: niente richiesta
    expect(t.corpiPost).toEqual([]);
    expect(t.log).toEqual(['chiudi', 'avviso Nessuna modifica da salvare']);
  });

  it('imp_bz_modale: legge gli spazi prima di aprire; il campo dell\u2019id compare solo se il servizio dice disponibile=false, ogni errore va a fallita', async () => {
    const aperte: unknown[] = [];
    const errori: string[] = [];
    const prova = (api: (p: string) => Promise<unknown>) => compila<(x: unknown, c: unknown) => Promise<void>>(['imp_bz_modale'], 'imp_bz_modale', { api, fallita: (e: Error) => void errori.push(e.message), imp_bz_form: (x: unknown, _c: unknown, sp: unknown) => void aperte.push([x, sp]) });
    await prova((p) => (expect(p).toBe('/impostazioni/spazi-clickup'), Promise.resolve({ disponibile: true, spazi: [] })))(null, {});
    await prova(() => Promise.resolve({ disponibile: false, motivo: 'clickup_non_disponibile', spazi: [] }))(null, {});
    await prova(() => Promise.reject(new Error('mai chiamata')))({ id: 'x' }, {});
    expect(aperte).toEqual([
      [null, { disponibile: true, spazi: [] }],
      [null, { disponibile: false, motivo: 'clickup_non_disponibile', spazi: [] }],
      [{ id: 'x' }, null], // la modifica non legge gli spazi
    ]);
    await prova(() => Promise.reject(new Error('502 clickup_non_disponibile')))(null, {});
    expect(aperte).toHaveLength(3); // nessun modulo con il campo libero: l'errore va a fallita
    expect(errori).toEqual(['502 clickup_non_disponibile']);
  });
});

describe('Configurazione: cosa resta da compilare', () => {
  const dati = {
    id: '900200',
    nome: 'gamma',
    esito: 'da_completare',
    da_completare: 3,
    voci: [
      { chiave: 'nome', stato: 'ok', obbligatoria: true },
      { chiave: 'lista_progetti', stato: 'da_scegliere', obbligatoria: true },
      { chiave: 'business_clienti', stato: 'ok', obbligatoria: true },
      { chiave: 'business_documenti', stato: 'voce_mancante', obbligatoria: true },
      { chiave: 'business_preclienti', stato: 'campo_mancante', obbligatoria: true },
      { chiave: 'business_outreach', stato: 'non_verificabile', obbligatoria: true },
      { chiave: 'sla', stato: 'predefiniti', obbligatoria: false },
      { chiave: 'colore', stato: 'automatico', obbligatoria: false },
    ],
  };
  const amb = (azioni: string[] = []) => ({
    E: EF,
    tag: (t: string, tono?: string) => ({ tag: 'tag', a: { text: t, tono }, k: [] }),
    btn: (testo: string, fn: () => void) => ({ tag: 'btn', a: { text: testo }, k: [], fn }),
    nomeBiz: (id: string) => id,
    chiudiModale: () => azioni.push('chiudi'),
    vai: (p: string) => azioni.push(`vai ${p}`),
    IMP_BZ_VOCI: new Function(`${/var IMP_BZ_VOCI=\{[\s\S]*?\n\};/.exec(IMP_BUSINESS)![0]} return IMP_BZ_VOCI;`)(),
  });
  const corpo = (azioni: string[] = []) => compila<(d: unknown) => Nodo>(['imp_bz_stato', 'imp_bz_aiuto', 'imp_bz_riepilogo_testo', 'imp_bz_config_corpo'], 'imp_bz_config_corpo', amb(azioni))(dati);

  it('ogni voce ha il suo stato scritto a parole, e le voci facoltative lo dicono', () => {
    const nodi = visita(corpo());
    const tags = nodi.filter((n) => n.tag === 'tag').map((n) => [n.a.text, n.a.tono]);
    expect(tags).toEqual([['Fatto', 'verde'], ['Da scegliere', 'ambra'], ['Fatto', 'verde'], ['Voce mancante', 'ambra'], ['Campo mancante', 'ambra'], ['Non verificabile', ''], ['Valori di partenza', ''], ['Automatico', '']]);
    const tt = testi(corpo()).join('|');
    expect(tt).toContain('Voce nel campo Business: Proforme e fatture');
    expect(tt.match(/\(facoltativo\)/g)).toHaveLength(2);
    expect(tt).toContain('Da completare: 3 voci.');
  });

  it('dice dove mettere le mani: la voce da aggiungere porta il nome dello spazio, i pulsanti aprono Proforme e SLA', () => {
    const azioni: string[] = [];
    const nodi = visita(corpo(azioni));
    const tt = testi(nodi).join('|');
    expect(tt).toContain('aggiungi la voce “gamma”');
    expect(tt).toContain('non ha il campo a tendina “Business”');
    const bottoni = nodi.filter((n) => n.tag === 'btn') as unknown as { a: { text: string }; fn: () => void }[];
    expect(bottoni.map((b) => b.a.text)).toEqual(['Apri Proforme', 'Apri SLA']);
    bottoni.forEach((b) => b.fn());
    expect(azioni).toEqual(['chiudi', 'vai impostazioni/proforme', 'chiudi', 'vai impostazioni/sla']);
  });

  it('riepilogo: completa, da completare (singolare e plurale) e non verificabile', () => {
    const r = compila<(d: unknown) => string>(['imp_bz_riepilogo_testo'], 'imp_bz_riepilogo_testo');
    expect(r({ esito: 'completa' })).toBe('Tutto compilato.');
    expect(r({ esito: 'da_completare', da_completare: 1 })).toBe('Da completare: 1 voce.');
    expect(r({ esito: 'da_completare', da_completare: 2 })).toBe('Da completare: 2 voci.');
    expect(r({ esito: 'non_verificabile' })).toMatch(/Non verificabile/);
  });

  it('la cella del riepilogo scrive lo stato a parole e il pulsante lo ripete nel nome accessibile; senza dati dice "Non disponibile"', () => {
    const attributi: Record<string, string> = {};
    const e = { ...amb(), btn: () => ({ tag: 'btn', a: {}, k: [], setAttribute: (n: string, v: string) => void (attributi[n] = v) }) };
    const riempi = compila<(c: unknown, x: unknown, d: unknown) => void>(['imp_bz_riempi'], 'imp_bz_riempi', { ...e, imp_bz_config: () => undefined });
    const cella = EF('td', null, ['vecchio']);
    riempi(cella, { id: '900200' }, { esito: 'da_completare', da_completare: 2 });
    expect(testi(cella)).toContain('Da completare (2)');
    expect(attributi['aria-label']).toBe('Configurazione di 900200: Da completare (2)');
    const vuota = EF('td');
    riempi(vuota, { id: '900200' }, null);
    expect(testi(vuota)).toEqual(['Non disponibile']);
  });

  it('la cella dice cosa manca e tiene a parte le voci facoltative', () => {
    const e = { ...amb(), btn: () => ({ tag: 'btn', a: {}, k: [], setAttribute: () => undefined }) };
    const brevi = new Function(`${/var IMP_BZ_BREVI=[\s\S]*?var IMP_BZ_MANCANTI=[^\n]*/.exec(IMP_BUSINESS)![0]} return {IMP_BZ_BREVI, IMP_BZ_MANCANTI};`)() as Record<string, unknown>;
    const riempi = compila<(c: unknown, x: unknown, d: unknown) => void>(['imp_bz_riempi'], 'imp_bz_riempi', { ...e, ...brevi, imp_bz_config: () => undefined });
    const voci = [
      { chiave: 'nome', stato: 'ok', obbligatoria: true },
      { chiave: 'lista_progetti', stato: 'da_scegliere', obbligatoria: true },
      { chiave: 'sla', stato: 'predefiniti', obbligatoria: false },
      { chiave: 'colore', stato: 'automatico', obbligatoria: false },
    ];
    const cella = EF('td');
    riempi(cella, { id: '900200' }, { esito: 'da_completare', da_completare: 1, voci });
    expect(testi(cella)).toContain('Manca: lista progetti');
    expect(testi(cella)).toContain('Facoltativi: SLA, colore');
  });

  it('il riepilogo si chiede una volta sola per tutte le attività attive; un errore non rompe l’elenco; una risposta vecchia si scarta', async () => {
    const celle: Record<string, string[]> = { a: [], b: [] };
    const richieste: string[] = [];
    const imp_bz = { seq: 1, celle: { a: {} } as Record<string, unknown> }; // l'archiviata non ha cella
    const prova = (api: (p: string) => Promise<unknown>) => compila<(r: unknown[], n: number) => void>(['imp_bz_riepilogo'], 'imp_bz_riepilogo', {
      api: (p: string) => (richieste.push(p), api(p)),
      imp_bz,
      imp_bz_riempi: (_c: unknown, x: { id: string }, d: unknown) => celle[x.id]!.push(d ? 'dati' : 'vuota'),
    });
    const righe = [{ id: 'a', stato: 'attivo' }, { id: 'b', stato: 'archiviato' }];
    prova(() => Promise.resolve({ attivita: [{ id: 'a' }] }))(righe, 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(richieste).toEqual(['/impostazioni/business-configurazione']);
    expect(celle).toEqual({ a: ['dati'], b: [] }); // l'archiviata non ha cella: nessuna riga
    imp_bz.seq = 2;
    prova(() => Promise.reject(new Error('rete')))(righe, 2);
    await new Promise((r) => setTimeout(r, 0));
    expect(celle.a).toEqual(['dati', 'vuota']);
    prova(() => Promise.resolve({ attivita: [{ id: 'a' }] }))(righe, 1); // numero vecchio
    await new Promise((r) => setTimeout(r, 0));
    expect(celle.a).toEqual(['dati', 'vuota']);
    // senza attività attive non si chiede nulla
    richieste.length = 0;
    prova(() => Promise.resolve({}))([{ id: 'b', stato: 'archiviato' }], 2);
    expect(richieste).toEqual([]);
  });

  it('la finestra della configurazione legge l’attività al momento e si apre con il nome; il titolo cambia dopo la creazione', async () => {
    const modali: { titolo: string }[] = [];
    const richieste: string[] = [];
    const apri = compila<(id: string, nuova: boolean) => Promise<void>>(['imp_bz_config'], 'imp_bz_config', {
      api: (p: string) => (richieste.push(p), Promise.resolve({ configurazione: dati })),
      enc: encodeURIComponent,
      nomeBiz: (id: string) => id,
      modale: (titolo: string) => void modali.push({ titolo }),
      imp_bz_config_corpo: () => ({}),
      fallita: () => undefined,
    });
    await apri('900200', true);
    await apri('900200', false);
    expect(richieste).toEqual(['/impostazioni/business/900200/configurazione', '/impostazioni/business/900200/configurazione']);
    expect(modali.map((m) => m.titolo)).toEqual(['Attività creata: gamma', 'Configurazione di gamma']);
  });
});

describe('Utenti: sola lettura e link a Keycloak solo con un url', () => {
  const amb = { E, I: (n: string) => ({ tag: 'icona', a: { n }, k: null }) };
  const link = compila<(gk: unknown) => Nodo | null>(['imp_ut_keycloak'], 'imp_ut_keycloak', amb);
  it('con un url https: collegamento con target _blank e rel noopener', () => {
    const a = link({ etichetta: 'Gestisci su Keycloak', url: 'https://idp.nome.dominio/admin' })!;
    expect(a.tag).toBe('a');
    expect(a.a).toMatchObject({ href: 'https://idp.nome.dominio/admin', target: '_blank' });
    expect(String(a.a.rel)).toContain('noopener');
    expect(testi(a).join(' ')).toContain('Gestisci su Keycloak');
  });
  it('senza url (null, vuoto, assente) non c’è alcun collegamento', () => {
    for (const gk of [{ etichetta: 'Gestisci su Keycloak', url: null }, { etichetta: 'x', url: '' }, { etichetta: 'x' }, null, undefined]) expect(link(gk), JSON.stringify(gk)).toBeNull();
  });
  it('un url che non è https (javascript:, http, relativo) non diventa mai un collegamento', () => {
    for (const url of ['javascript:alert(1)', 'http://idp.nome.dominio', '//idp.nome.dominio', '/admin', 'data:text/html,x']) expect(link({ etichetta: 'x', url }), url).toBeNull();
  });
  it('senza link la pagina spiega che ruoli e MFA si gestiscono su Keycloak; nessuna scrittura', () => {
    const c = blocco('imp_ut_carica');
    expect(c).toContain('si gestiscono su Keycloak');
    expect(c).toContain('indirizzo della console non impostato');
    const tutto = blocco('imp_ut_carica') + blocco('imp_utenti') + blocco('imp_ut_tabella') + blocco('imp_ut_disegna');
    expect(tutto).not.toMatch(/chiama\(/);
  });
  it('la ricerca locale cerca solo in sub, ruoli e attività (nessun nome né email, #76), senza distinguere le maiuscole', () => {
    const filtra = compila<(u: unknown[], q: string) => { sub: string }[]>(['imp_ut_filtra'], 'imp_ut_filtra', { nomeBiz: (id: string) => (id === 'a.b' ? 'Nome Attività' : id) });
    const u = [
      { sub: 'Ada-1', nome: 'non usato', email: 'nascosta@nome.dominio', ruoli: ['owner'], business: ['a.b'] },
      { sub: 'bruno-2', ruoli: ['assistenza'], business: null },
    ];
    expect(filtra(u, 'ADA').map((x) => x.sub)).toEqual(['Ada-1']);
    expect(filtra(u, 'assist').map((x) => x.sub)).toEqual(['bruno-2']);
    expect(filtra(u, 'a.b').map((x) => x.sub)).toEqual(['Ada-1']);
    expect(filtra(u, 'nome attività').map((x) => x.sub)).toEqual(['Ada-1']); // anche per il nome letto da ClickUp (#159)
    expect(filtra(u, 'nascosta')).toEqual([]);
    expect(filtra(u, '  ').length).toBe(2);
    expect(filtra(u, 'zzz')).toEqual([]);
  });
});

describe('Registro: dettagli come testo, filtri, paginazione ed export', () => {
  const dettagli = compila<(d: unknown) => string[][]>(['imp_rg_dettagli', 'imp_rg_testo'], 'imp_rg_dettagli');
  it('i dettagli sono coppie chiave/valore di solo testo, anche con markup o oggetti annidati', () => {
    const r = dettagli({ nome: '<img src=x onerror=alert(1)>', cambi: { nome: ['a', 'b'] }, n: 3, vuoto: null, ok: true });
    expect(r).toEqual([['nome', '<img src=x onerror=alert(1)>'], ['cambi', '{"nome":["a","b"]}'], ['n', '3'], ['vuoto', '-'], ['ok', 'true']]);
    for (const [k, v] of r) {
      expect(typeof k).toBe('string');
      expect(typeof v).toBe('string');
    }
    expect(dettagli(null)).toEqual([]);
    expect(dettagli({})).toEqual([]);
    expect(dettagli('testo <b>')).toEqual([['Dettagli', 'testo <b>']]);
    expect(dettagli(['a'])).toEqual([['Dettagli', '["a"]']]);
    expect(dettagli({ lungo: 'x'.repeat(5000) })[0]![1]).toHaveLength(4001);
  });
  it('la riga espandibile passa i dettagli a kv (testo), mai a innerHTML', () => {
    const b = blocco('imp_rg_riga');
    expect(b).toContain('kv(det)');
    expect(b).toContain("'aria-expanded'");
    expect(b).toContain("'aria-controls'");
    expect(b).not.toMatch(/innerHTML|insertAdjacentHTML/);
    expect(blocco('imp_rg_dettagli')).not.toMatch(/innerHTML/);
  });
  it('i parametri sono i filtri applicati e l’esportazione usa scaricaSicuro con quelli, senza limite né offset', async () => {
    const stato = { chi: 'u1', azione: 'segreto.impostato', oggetto: '', business: 'a.b', da: '2026-01-01', a: '2026-02-01', righe: [1, 2, 3], totale: 9, seq: 0 };
    const chiamate: unknown[][] = [];
    const f = compila<{ param: () => Record<string, string>; esporta: () => Promise<void> }>(['imp_rg_param', 'imp_rg_esporta'], '{param:imp_rg_param,esporta:imp_rg_esporta}', {
      imp_rg: stato,
      scaricaSicuro: (...a: unknown[]) => (chiamate.push(a), Promise.resolve()),
      avviso: () => undefined,
      fallita: () => undefined,
    });
    expect(f.param()).toEqual({ chi: 'u1', azione: 'segreto.impostato', oggetto: '', business: 'a.b', da: '2026-01-01', a: '2026-02-01' });
    await f.esporta();
    expect(chiamate).toHaveLength(1);
    expect(chiamate[0]![0]).toBe('/impostazioni/audit/export');
    expect(chiamate[0]![1]).toEqual(f.param());
    expect(Object.keys(chiamate[0]![1] as object)).not.toContain('limite');
    expect(Object.keys(chiamate[0]![1] as object)).not.toContain('offset');
    expect(chiamate[0]![2]).toMatch(/^registro-attivita-\d{4}-\d{2}-\d{2}\.csv$/);
  });
  it('l’esportazione con 401 rifai_login passa da fallita (che apre la riautenticazione)', async () => {
    const visti: unknown[] = [];
    const e = Object.assign(new Error('x'), { gestita: true });
    const esporta = compila<() => Promise<void>>(['imp_rg_esporta', 'imp_rg_param'], 'imp_rg_esporta', {
      imp_rg: { chi: '', azione: '', oggetto: '', business: '', da: '', a: '' },
      scaricaSicuro: () => Promise.reject(e),
      avviso: () => undefined,
      fallita: (x: unknown) => visti.push(x),
    });
    await esporta();
    expect(visti).toEqual([e]);
  });
  it('paginazione: 50 per pagina, offset = righe già mostrate, righe accodate; risposte vecchie scartate', async () => {
    const stato = { chi: '', azione: '', oggetto: '', business: '', da: '', a: '', righe: [] as number[], totale: 0, seq: 0 };
    const richieste: Record<string, unknown>[] = [];
    let prossima: unknown[] = [];
    const f = compila<{ pagina: () => Promise<unknown> }>(['imp_rg_param', 'imp_rg_pagina'], '{pagina:imp_rg_pagina}', {
      imp_rg: stato,
      IMP_BZ_RG_PAG: 50,
      api: (_p: string, q: Record<string, unknown>) => (richieste.push(q), Promise.resolve({ totale: 120, limite: 50, offset: q.offset, voci: prossima })),
    });
    prossima = Array.from({ length: 50 }, (_, i) => i);
    await f.pagina();
    prossima = Array.from({ length: 50 }, (_, i) => 50 + i);
    await f.pagina();
    expect(richieste.map((r) => [r.limite, r.offset])).toEqual([[50, 0], [50, 50]]);
    expect(stato.righe).toHaveLength(100);
    expect(stato.totale).toBe(120);
    // se i filtri cambiano mentre la richiesta è in volo, la risposta non si accoda
    prossima = [999];
    const volo = f.pagina();
    stato.seq++;
    expect(await volo).toBeNull();
    expect(stato.righe).toHaveLength(100);
  });
  it('"Carica altri" mostra quante ne restano e sparisce a fine elenco, come in Fatturazione', () => {
    const b = blocco('imp_rg_aggiorna');
    expect(b).toContain("'Carica altri ('");
    expect(b).toContain('c.piu.hidden=resta<=0');
    expect(blocco('imp_rg_altri')).toContain('imp_rg_pagina()');
    expect(S).toContain('IMP_BZ_RG_PAG=50');
  });
  it('"Carica altri": il nodo con hidden non ha la classe more (che ha display:flex e vincerebbe su hidden)', () => {
    const b = blocco('imp_registro');
    expect(b).toContain("c.piu=E('div',{hidden:true},E('div',{class:'more'},c.piuBt))");
    expect(b).not.toMatch(/\{class:'more',hidden/);
    expect(b).not.toMatch(/\{hidden:true,class:'more'/);
    // il nodo che c.piu.hidden spegne è quello esterno: porta hidden e non ha classi; la classe more sta sul figlio
    const riga = /c\.piu=(E\('div',\{hidden:true\},E\('div',\{class:'more'\},c\.piuBt\)\));/.exec(b);
    expect(riga).not.toBeNull();
    const piu = new Function('E', 'c', `return ${riga![1]};`)(E, { piuBt: 'bt' }) as Nodo & { k: Nodo };
    expect(piu.a).toEqual({ hidden: true });
    expect(piu.k.a.class).toBe('more');
  });
  it('dopo "Carica altri" a fine elenco il fuoco va sulla prima riga nuova, anche senza Dettagli', async () => {
    const fuochi: string[] = [];
    const piuBt = { setAttribute: () => undefined, removeAttribute: () => undefined };
    const c = { occupato: false, piuBt, piu: { hidden: false } };
    const f = compila<(c: unknown) => void>(['imp_rg_altri'], 'imp_rg_altri', {
      document: { activeElement: piuBt },
      imp_rg_pagina: () => Promise.resolve({ voci: [{ id: 1 }, { id: 2 }] }),
      imp_rg_riga: (_c: unknown, v: { id: number }) => ({ focus: () => fuochi.push(`riga${v.id}`) }),
      imp_rg_aggiorna: (x: { piu: { hidden: boolean } }) => void (x.piu.hidden = true),
      fallita: () => undefined,
    });
    f(c);
    await new Promise((r) => setTimeout(r, 0));
    expect(fuochi).toEqual(['riga1']);
    // la riga è un tr focalizzabile da programma (tabindex -1): il pulsante Dettagli può mancare
    expect(blocco('imp_rg_riga')).toContain("E('tr',{tabindex:'-1'},celle)");
    expect(blocco('imp_rg_riga')).toContain('return tr;');
  });
  it('i filtri sono chi, azione, oggetto, attività e intervallo di date; l’intervallo rovesciato non parte', () => {
    const b = blocco('imp_registro');
    for (const k of ["'chi'", "'azione'", "'oggetto'", "'business'", "type:'date'", 'imp-rg-da', 'imp-rg-a']) expect(b).toContain(k);
    expect(b).toContain('da.value>a.value');
    expect(b).toContain('S.opz');
    expect(b).toContain("'/impostazioni/business'");
    expect(b).toContain("'Esporta CSV'");
  });
  it('stato vuoto con testo chiaro', () => {
    expect(blocco('imp_rg_cerca')).toContain('Nessuna voce nel registro');
  });
});

describe('accessibilità: regioni live, scheletro, errore con Riprova', () => {
  it('scheletro con testo per i lettori e righe nascoste; errore con ruolo alert e Riprova', () => {
    const sk = compila<(t: string) => Nodo>(['imp_bz_skel'], 'imp_bz_skel', { E })('Caricamento in corso');
    expect(sk.a['aria-busy']).toBe('true');
    const nodi = visita(sk);
    expect(nodi.some((n) => n.a.role === 'status' && /in corso/.test(String(n.a.text)))).toBe(true);
    expect(nodi.filter((n) => n.a['aria-hidden'] === 'true').length).toBeGreaterThanOrEqual(3);
    const e = blocco('imp_bz_errore');
    expect(e).toContain("role:'alert'");
    expect(e).toContain("btn('Riprova'");
  });
  it('conteggi e stati annunciati in regioni polite; i campi hanno etichetta', () => {
    expect(S.match(/role:'status','aria-live':'polite'/g)?.length).toBeGreaterThanOrEqual(3);
    expect(blocco('imp_business')).toContain("'aria-label':'Cerca attività'");
    expect(blocco('imp_utenti')).toContain("'aria-label':'Cerca utenti'");
    expect(blocco('imp_business')).toContain("'aria-pressed'");
    expect(blocco('imp_registro')).toContain("role:'search'");
  });
  it('nessuna larghezza fissa o stile in linea: il reflow a 320 px è affidato alle classi del portale', () => {
    expect(IMP_BUSINESS).not.toMatch(/\.style\b|min-width|width:\s*\d{3}/);
    expect(blocco('imp_bz_tabella')).toContain("class:'scroll'");
    expect(blocco('imp_rg_cerca')).toContain("class:'scroll'");
    expect(blocco('imp_ut_tabella')).toContain("class:'scroll'");
  });
});

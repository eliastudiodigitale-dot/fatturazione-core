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
    for (const nome of ['imp_bz_archivia', 'imp_bz_modale', 'imp_bz_lista', 'imp_ut_carica', 'imp_rg_cerca', 'imp_rg_altri', 'imp_rg_esporta', 'imp_bz_conferma']) expect(blocco(nome), nome).toContain('.catch(');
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

describe('Business: validazione dell’id e dei campi', () => {
  const valida = compila<(id: string | null, nome: string, etic: string) => { campo: string; msg: string } | null>(['imp_bz_valida'], 'imp_bz_valida', {}, `var IMP_BZ_ID=${/^[a-z0-9][a-z0-9._-]{0,63}$/.toString()};`);
  it('la regex del client è quella del servizio', () => {
    const m = /var IMP_BZ_ID=(\/.*\/);/.exec(IMP_BUSINESS);
    expect(m?.[1]).toBe('/^[a-z0-9][a-z0-9._-]{0,63}$/');
  });
  it('accetta id validi', () => {
    for (const id of ['a', 'nome.dominio', 'a-b_c.d', '0abc', 'a'.repeat(64)]) expect(valida(id, 'Nome', 'Et'), id).toBeNull();
  });
  it('rifiuta id non validi e dice quale campo', () => {
    for (const id of ['', 'A', 'Nome', '-a', '.a', '_a', 'a b', 'a/b', 'à', 'a'.repeat(65), 'a@b']) expect(valida(id, 'Nome', 'Et')?.campo, JSON.stringify(id)).toBe('imp-bz-id');
  });
  it('nome ed etichetta: obbligatori e con i massimi del servizio (120 e 40)', () => {
    expect(valida('a', '', 'Et')?.campo).toBe('imp-bz-nome');
    expect(valida('a', 'x'.repeat(121), 'Et')?.campo).toBe('imp-bz-nome');
    expect(valida('a', 'x'.repeat(120), 'Et')).toBeNull();
    expect(valida('a', 'N', '')?.campo).toBe('imp-bz-etic');
    expect(valida('a', 'N', 'x'.repeat(41))?.campo).toBe('imp-bz-etic');
    expect(valida('a', 'N', 'x'.repeat(40))).toBeNull();
  });
  it('in modifica l’id non si controlla (null)', () => {
    expect(valida(null, 'N', 'E')).toBeNull();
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
      enc: encodeURIComponent,
      api: (p: string) => (log.push(`GET ${p}`), Promise.resolve({ business: { id: 'a.b', nome: 'Nome', documenti: 3, ticket: 2, clienti: 1 }, avvisi_archiviazione: ['3 documenti collegati restano nello storico'] })),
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
    expect(kvRighe).toEqual([['Documenti', '3'], ['Ticket', '2'], ['Clienti', '1']]);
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
    expect(blocco('imp_bz_modale')).toContain('imp_bz_fatto');
    expect(blocco('imp_bz_archivia')).toContain('imp_bz_fatto');
    expect(blocco('imp_bz_ripristina')).toContain('imp_bz_fatto');
  });
  it('la modifica manda solo i campi cambiati e la creazione solo il colore scelto', () => {
    const b = blocco('imp_bz_modale');
    expect(b).toContain("chiama('PATCH'");
    expect(b).toContain("chiama('POST','/impostazioni/business'");
    expect(b).toContain('cambi.nome');
    // 400, 404 e 409 restano nel modale (anche un 404 sul PATCH: attività sparita nel frattempo); gli altri errori vanno a fallita
    expect(b).toContain('if(e&&(e.status===409||e.status===400||e.status===404))mostra(e.message,null);');
    expect(b.indexOf('e.status===404')).toBeLessThan(b.indexOf('else fallita(e)'));
    expect(b).toContain('if(cv)b.colore=cv');
    expect(b).toContain('if(err){mostra(err.msg,err.campo);return;}'); // la validazione precede la richiesta
    expect(b.indexOf('imp_bz_valida')).toBeLessThan(b.indexOf("chiama('POST'"));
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
    expect(c).toContain('l’indirizzo della console non è impostato');
    const tutto = blocco('imp_ut_carica') + blocco('imp_utenti') + blocco('imp_ut_tabella') + blocco('imp_ut_disegna');
    expect(tutto).not.toMatch(/chiama\(/);
  });
  it('la ricerca locale cerca in nome, email, ruoli e attività senza distinguere le maiuscole', () => {
    const filtra = compila<(u: unknown[], q: string) => { nome: string }[]>(['imp_ut_filtra'], 'imp_ut_filtra');
    const u = [
      { nome: 'Ada', email: 'ada@nome.dominio', ruoli: ['owner'], business: ['a.b'] },
      { nome: 'Bruno', email: 'b@nome.dominio', ruoli: ['assistenza'], business: null },
    ];
    expect(filtra(u, 'ADA').map((x) => x.nome)).toEqual(['Ada']);
    expect(filtra(u, 'assist').map((x) => x.nome)).toEqual(['Bruno']);
    expect(filtra(u, 'a.b').map((x) => x.nome)).toEqual(['Ada']);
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

// Flusso proforme P1 (#103): selezione dei progetti con la casella "proforma" vera, totale come nel flusso n8n, ordine B#, problemi per riga, campi per nome
// con fail closed, quota di ClickUp. ClickUp è finto (ClickUpFinto); nessun DB, nessuna rete.
import { describe, expect, it } from 'vitest';
import { ErroreClickUp, type CampoLista } from '../src/clickup.js';
import { fonteDaApi } from '../src/proforme-flusso.js';
import { leggiProformeDaApprovare, normNome, numeroDi, scopriCampiProgetto, totaleProforma, vero, type FonteProforme } from '../src/proforme-da-approvare.js';
import { ClickUpFinto } from './helpers.js';

const VISUAL = '90158195857';
const LISTA = '901517931489';
const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
/** Campi della lista "3d e Rendering" come li legge il flusso n8n (nomi e alias). */
const CAMPI = (): CampoLista[] => [
  campo('f-pub', 'pubTrackId', 'short_text'),
  campo('f-pf', 'proforma', 'checkbox'),
  campo('f-pfc', 'pf-creata', 'checkbox'),
  campo('f-cli', 'cliente', 'tasks'),
  campo('f-firm', 'Firmato per', 'currency'),
  campo('f-sc', 'Sconto appl.', 'currency'),
  campo('f-ex', 'Extra', 'currency'),
  campo('f-sp', 'spese', 'currency'),
  campo('f-inv', 'inviapf', 'date'),
  campo('f-mail', 'email lavoro', 'email'),
  campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
];

interface Prog {
  nome?: string;
  campi?: Record<string, string | null>;
  cliente?: string | null;
  nomeCliente?: string;
  parent?: string;
  modificata?: Date;
  creata?: Date;
}
/** Progetto ammissibile (casella vera, pubTrackId, cliente collegato, email, Firmato per 1000) con le modifiche date. */
function progetto(f: ClickUpFinto, id: string, o: Prog = {}) {
  const campi: Record<string, string | null> = { 'f-pf': 'true', 'f-pub': `pub-${id}`, 'f-firm': '1000', 'f-mail': 'cliente@example.org', ...o.campi };
  return f.aggiungiCrm(LISTA, {
    id,
    nome: o.nome ?? `Progetto ${id}`,
    campi,
    relazioni: o.cliente === null ? {} : { 'f-cli': [{ id: o.cliente ?? `cli-${id}`, ...(o.nomeCliente === undefined ? { nome: `Cliente ${id}` } : o.nomeCliente ? { nome: o.nomeCliente } : {}) }] },
    ...(o.parent ? { parent: o.parent } : {}),
    ...(o.modificata ? { modificata: o.modificata } : {}),
    ...(o.creata ? { creata: o.creata } : {}),
  });
}
const nuovo = () => {
  const f = new ClickUpFinto();
  f.campiPerLista.set(LISTA, CAMPI());
  return f;
};
const leggi = (f: ClickUpFinto, o: { verificaBusiness?: boolean } = {}) => leggiProformeDaApprovare(fonteDaApi(f), [{ attivita: VISUAL, lista: LISTA }], o);

describe('valori come nel flusso n8n', () => {
  it('numeroDi: virgola italiana, migliaia, decimali, euro, testo non numerico', () => {
    expect(numeroDi('717,80')).toBe(717.8);
    expect(numeroDi('1.234,56')).toBe(1234.56);
    expect(numeroDi('1,234.56')).toBe(1234.56);
    expect(numeroDi('€ 50')).toBe(50);
    expect(numeroDi('1.234')).toBe(1234);
    expect(numeroDi('717.80')).toBe(717.8);
    expect(numeroDi('1.234.567')).toBe(1234567);
    expect(numeroDi(12.5)).toBe(12.5);
    expect(numeroDi('abc')).toBe(0);
    expect(numeroDi(null)).toBe(0);
    expect(numeroDi('')).toBe(0);
  });
  it('totale = Firmato per - sconto + extra + spese, mai sotto zero, zero se Firmato per non è positivo', () => {
    expect(totaleProforma(1000, 100, 50, 20)).toBe(970);
    expect(totaleProforma(100, 500, 0, 0)).toBe(0);
    expect(totaleProforma(0, 0, 300, 20)).toBe(0);
    expect(totaleProforma(-5, 0, 10, 0)).toBe(0);
    expect(totaleProforma(100.1, 0.2, 0, 0)).toBe(99.9); // niente rumore dei decimali
  });
  it('vero: la casella di ClickUp e le forme che accettava n8n', () => {
    for (const v of ['true', true, 1, '1', 'si', 'SI', 'checked']) expect(vero(v), String(v)).toBe(true);
    for (const v of ['false', false, 0, '', null, undefined, 'no']) expect(vero(v), String(v)).toBe(false);
  });
  it('normNome: senza accenti, minuscolo, separatori come spazi', () => {
    expect(normNome('PF-Creata')).toBe('pf creata');
    expect(normNome('Sconto appl.')).toBe('sconto appl');
    expect(normNome('Perché')).toBe('perche');
  });
});

describe('campi per nome', () => {
  it('trova tutto con i nomi e gli alias del flusso n8n', () => {
    const r = scopriCampiProgetto(CAMPI());
    expect(r.mancanti).toEqual([]);
    expect(r.ambigui).toEqual([]);
    expect(r.incerti).toEqual([]);
    expect(r.ids).toMatchObject({ pubTrackId: 'f-pub', proforma: 'f-pf', pfCreata: 'f-pfc', cliente: 'f-cli', firmatoPer: 'f-firm', sconto: 'f-sc', extra: 'f-ex', spese: 'f-sp', inviapf: 'f-inv', emailLavoro: 'f-mail' });
    expect(scopriCampiProgetto([campo('a', 'Pub Track Id', 'text'), campo('b', 'Stato proforma', 'checkbox'), campo('c', 'pf creata', 'checkbox'), campo('d', 'Cliente', 'list_relationship'), campo('e', 'firmato per', 'number')]).mancanti).toEqual([]);
  });
  it('obbligatorio mancante, ambiguo o di tipo inatteso: segnalato; facoltativo assente: si legge come vuoto', () => {
    const senza = CAMPI().filter((c) => c.id !== 'f-pfc' && c.id !== 'f-sc');
    const r = scopriCampiProgetto(senza);
    expect(r.mancanti).toEqual(['pfCreata']);
    expect(r.assentiFacoltativi).toContain('sconto');
    const doppio = scopriCampiProgetto([...CAMPI(), campo('f-pf2', 'proforma', 'checkbox')]);
    expect(doppio.ambigui).toEqual(['proforma']);
    expect(doppio.ids.proforma).toBeUndefined();
    const tipo = scopriCampiProgetto(CAMPI().map((c) => (c.id === 'f-pf' ? campo('f-pf', 'proforma', 'short_text') : c.id === 'f-cli' ? campo('f-cli', 'cliente', 'short_text') : c)));
    expect(tipo.incerti.sort()).toEqual(['cliente', 'proforma']);
  });
});

describe('selezione dei progetti', () => {
  it('ammessi solo: casella vera, pubTrackId non vuoto, pf-creata non vera, cliente collegato, task padre, non archiviata', async () => {
    const f = nuovo();
    progetto(f, 'ok');
    progetto(f, 'casella-falsa', { campi: { 'f-pf': 'false' } });
    progetto(f, 'pub-vuoto', { campi: { 'f-pub': '   ' } });
    progetto(f, 'pub-assente', { campi: { 'f-pub': null } });
    progetto(f, 'gia-creata', { campi: { 'f-pfc': 'true' } });
    progetto(f, 'senza-cliente', { cliente: null });
    progetto(f, 'sottotask', { parent: 'ok' });
    progetto(f, 'archiviato');
    f.archiviate.add('archiviato');
    const r = await leggi(f);
    expect(r.proforme.map((p) => p.task_id)).toEqual(['ok']);
    expect(r.liste[0]).toMatchObject({ stato: 'ok', trovate: 1, business: 'non_verificato' });
  });
  it('una proforma per progetto, con nome, cliente, attività e totale calcolato come n8n', async () => {
    const f = nuovo();
    progetto(f, 'p1', { nome: 'Render Villa Bianchi', nomeCliente: 'Bianchi', campi: { 'f-firm': '1.234,50', 'f-sc': '34,50', 'f-ex': '100', 'f-sp': '20' } });
    const r = await leggi(f);
    expect(r.proforme).toHaveLength(1);
    expect(r.proforme[0]).toMatchObject({ numero: 'B1', task_id: 'p1', progetto: 'Render Villa Bianchi', cliente: 'Bianchi', totale: 1320, attivita: VISUAL, problemi: [] });
  });
  it('ordine B1, B2…: dalla richiesta più vecchia (inviapf, altrimenti ultima modifica), a parità per id', async () => {
    const f = nuovo();
    const d = (s: string) => new Date(s);
    progetto(f, 'c', { campi: { 'f-inv': String(d('2026-12-10T10:00:00Z').getTime()) }, modificata: d('2026-12-12T10:00:00Z') });
    progetto(f, 'a', { campi: { 'f-inv': String(d('2026-12-11T10:00:00Z').getTime()) } });
    progetto(f, 'b', { modificata: d('2026-12-09T08:00:00Z') }); // senza inviapf: vale la modifica
    progetto(f, 'e', { campi: { 'f-inv': String(d('2026-12-11T10:00:00Z').getTime()) } }); // stessa data di "a": per id
    const r = await leggi(f);
    expect(r.proforme.map((p) => [p.numero, p.task_id])).toEqual([['B1', 'b'], ['B2', 'c'], ['B3', 'a'], ['B4', 'e']]);
    expect(r.proforme[0]!.richiesta_il).toBe('2026-12-09T08:00:00.000Z');
  });
  it('più liste: un solo elenco ordinato per data, con l’attività di ciascuna', async () => {
    const f = nuovo();
    f.campiPerLista.set('lista-2', CAMPI());
    f.aggiungiCrm('lista-2', { id: 'x', nome: 'Altro', campi: { 'f-pf': 'true', 'f-pub': 'p', 'f-firm': '50', 'f-inv': String(new Date('2026-01-01').getTime()) }, relazioni: { 'f-cli': [{ id: 'c9', nome: 'Verdi' }] } });
    progetto(f, 'p1', { campi: { 'f-inv': String(new Date('2026-02-01').getTime()) } });
    const r = await leggiProformeDaApprovare(fonteDaApi(f), [{ attivita: '901510121735', lista: 'lista-2' }, { attivita: VISUAL, lista: LISTA }]);
    expect(r.proforme.map((p) => [p.numero, p.task_id, p.attivita])).toEqual([['B1', 'x', '901510121735'], ['B2', 'p1', VISUAL]]);
  });
});

describe('problemi per riga (non bloccano l’elenco)', () => {
  it('email mancante e totale zero', async () => {
    const f = nuovo();
    progetto(f, 'senza-mail', { campi: { 'f-mail': null } });
    progetto(f, 'mail-strana', { campi: { 'f-mail': 'non-una-email' } });
    progetto(f, 'zero', { campi: { 'f-firm': '0' } });
    progetto(f, 'tutto-ok');
    const r = await leggi(f);
    const per = Object.fromEntries(r.proforme.map((p) => [p.task_id, p.problemi]));
    expect(per).toEqual({ 'senza-mail': ['email_mancante'], 'mail-strana': ['email_mancante'], zero: ['totale_zero'], 'tutto-ok': [] });
    expect(r.proforme).toHaveLength(4);
  });
  it('Business: riconosciuto dal nome dello spazio; non riconosciuto con una voce mancante o senza il campo', async () => {
    const f = nuovo();
    progetto(f, 'p1');
    const ok = await leggi(f, { verificaBusiness: true });
    expect(ok.liste[0]!.business).toBe('ok');
    expect(ok.proforme[0]).toMatchObject({ problemi: [], attivita_nome: 'visual' });

    f.nomiSpazio.set(VISUAL, 'Spazio Nuovo'); // nessuna voce con questo nome
    f.campiPerLista.set(LISTA, CAMPI()); // la cache dello strato non c'è nel finto
    const voce = await leggi(f, { verificaBusiness: true });
    expect(voce.liste[0]!.business).toBe('voce_mancante');
    expect(voce.proforme[0]!.problemi).toEqual(['business_non_riconosciuto']);

    f.campiPerLista.set(LISTA, CAMPI().filter((c) => c.id !== 'f-biz'));
    const senzaCampo = await leggi(f, { verificaBusiness: true });
    expect(senzaCampo.liste[0]!.business).toBe('campo_mancante');
    expect(senzaCampo.proforme[0]!.problemi).toEqual(['business_non_riconosciuto']);
  });
  it('nome del cliente: dalla relazione; se manca, dalla scheda (solo se la fonte lo sa fare), altrimenti null', async () => {
    const f = nuovo();
    progetto(f, 'p1', { nomeCliente: '' });
    expect((await leggi(f)).proforme[0]!.cliente).toBeNull();
    const fonte: FonteProforme = { ...fonteDaApi(f), nomeCliente: async (id) => (id === 'cli-p1' ? 'Rossi Srl' : null) };
    const r = await leggiProformeDaApprovare(fonte, [{ attivita: VISUAL, lista: LISTA }]);
    expect(r.proforme[0]!.cliente).toBe('Rossi Srl');
  });
});

describe('fail closed e guasti', () => {
  it('campi obbligatori mancanti o ambigui: la lista non si legge (nessuna richiesta dell’elenco) e l’esito lo dice', async () => {
    const f = nuovo();
    progetto(f, 'p1');
    f.campiPerLista.set(LISTA, CAMPI().filter((c) => c.id !== 'f-pfc'));
    let r = await leggi(f);
    expect(r.proforme).toEqual([]);
    expect(r.liste[0]).toMatchObject({ stato: 'campi_non_affidabili', campi_mancanti: ['pfCreata'] });
    expect(f.ultimiFiltri).toBeUndefined(); // l'elenco non è stato letto
    f.campiPerLista.set(LISTA, [...CAMPI(), campo('f-cli2', 'Cliente', 'tasks')]);
    r = await leggi(f);
    expect(r.proforme).toEqual([]);
    expect(r.liste[0]).toMatchObject({ stato: 'campi_non_affidabili', campi_ambigui: ['cliente'] });
  });
  it('un rifiuto 4xx di ClickUp su una lista la segna rifiutata e le altre si leggono; un guasto (rete, 5xx) risale', async () => {
    const f = nuovo();
    progetto(f, 'p1');
    const base = fonteDaApi(f);
    const fonte: FonteProforme = { ...base, campiLista: async (l) => (l === 'lista-sbagliata' ? Promise.reject(new ErroreClickUp(404, 'x')) : base.campiLista(l)) };
    const r = await leggiProformeDaApprovare(fonte, [{ attivita: '901510121735', lista: 'lista-sbagliata' }, { attivita: VISUAL, lista: LISTA }]);
    expect(r.liste.map((l) => [l.lista, l.stato, l.status ?? null])).toEqual([['lista-sbagliata', 'rifiutata', 404], [LISTA, 'ok', null]]);
    expect(r.proforme.map((p) => p.task_id)).toEqual(['p1']);
    f.giu = true;
    await expect(leggi(f)).rejects.toMatchObject({ status: 0 });
  });
});

describe('quota di ClickUp', () => {
  it('niente lettura di tutta la lista con le subtask: filtro sul campo, solo task padre, niente archiviate; due richieste per lista', async () => {
    const f = nuovo();
    for (let i = 0; i < 30; i++) progetto(f, `altro${i}`, { campi: { 'f-pf': 'false' } });
    progetto(f, 'p1');
    const r = await leggi(f);
    expect(r.proforme).toHaveLength(1);
    expect(f.ultimiFiltri).toMatchObject({ campi: [{ campoId: 'f-pf', valore: true }], soloPadri: true, archiviate: false });
    expect(f.chiamate).toBe(2); // campi della lista + un elenco filtrato
    expect(f.perCategoria.background).toBe(2); // il lavoro periodico usa la corsia background
    expect(f.perCategoria.interattiva).toBe(0);
  });
});

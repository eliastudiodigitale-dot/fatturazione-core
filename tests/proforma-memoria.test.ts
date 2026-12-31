// Copia delle anteprime in RAM cifrata (src/proforma-memoria.ts): per utente e progetto, con scadenza, tetto e scarto.
import { describe, expect, it } from 'vitest';
import type { TaskDettaglio } from '../src/clickup.js';
import { DURATA_ANTEPRIMA_MS, MemoriaAnteprime, firmaProgetto, type CopiaAnteprima } from '../src/proforma-memoria.js';
import { ArchivioTransito } from '../src/transito.js';

const copia = (html: string): CopiaAnteprima => ({ html, segno: 'X', progetto: 'p', studio: 's', giorno: '2026-12-31', campi: {} });

function nuova(max?: number) {
  let ora = 0;
  const transito = new ArchivioTransito({ ora: () => ora, pulizieMs: 0 });
  return { m: new MemoriaAnteprime(transito, max), transito, avanti: (ms: number) => (ora += ms) };
}

describe('memoria delle anteprime', () => {
  it('per utente e progetto: un altro utente o un altro progetto non la vedono', () => {
    const { m } = nuova();
    m.metti('u1', 'p1', copia('a'));
    expect(m.leggi('u1', 'p1')?.html).toBe('a');
    expect(m.leggi('u2', 'p1')).toBeUndefined();
    expect(m.leggi('u1', 'p2')).toBeUndefined();
  });
  it('scade dopo 4 minuti', () => {
    const { m, avanti } = nuova();
    expect(DURATA_ANTEPRIMA_MS).toBe(240_000);
    m.metti('u1', 'p1', copia('a'));
    avanti(DURATA_ANTEPRIMA_MS - 1);
    expect(m.leggi('u1', 'p1')).toBeDefined();
    avanti(1);
    expect(m.leggi('u1', 'p1')).toBeUndefined();
  });
  it('tetto di voci: esce la più vecchia', () => {
    const { m, transito } = nuova(2);
    for (const p of ['p1', 'p2', 'p3']) m.metti('u1', p, copia(p));
    expect(m.leggi('u1', 'p1')).toBeUndefined();
    expect(m.leggi('u1', 'p3')?.html).toBe('p3');
    expect(transito.dimensione).toBe(2);
  });
  it('dopo Approva o Rifiuta si scarta per tutti gli utenti di quel progetto, non per gli altri progetti', () => {
    const { m } = nuova();
    m.metti('u1', 'p1', copia('a'));
    m.metti('u2', 'p1', copia('b'));
    m.metti('u1', 'p10', copia('c'));
    m.togli('p1');
    expect(m.leggi('u1', 'p1')).toBeUndefined();
    expect(m.leggi('u2', 'p1')).toBeUndefined();
    expect(m.leggi('u1', 'p10')).toBeDefined();
  });
  it('la firma del progetto non dipende dall’ordine delle sottotask e delle chiavi, ma cambia con campi, stato e date', () => {
    const base = { id: 'p', nome: 'n', campi: { a: '1', b: '2' }, stato: { nome: 'x' }, modificata: 1, sottotask: [{ id: 's1', campi: {} }, { id: 's2', campi: {} }] } as unknown as TaskDettaglio;
    const rigirata = { ...base, campi: { b: '2', a: '1' }, sottotask: [...base.sottotask].reverse() } as unknown as TaskDettaglio;
    expect(firmaProgetto(rigirata)).toBe(firmaProgetto(base));
    for (const cambio of [{ campi: { a: '1', b: '3' } }, { stato: { nome: 'y' } }, { modificata: 2 }, { sottotask: [base.sottotask[0]] }])
      expect(firmaProgetto({ ...base, ...cambio } as unknown as TaskDettaglio)).not.toBe(firmaProgetto(base));
  });
});

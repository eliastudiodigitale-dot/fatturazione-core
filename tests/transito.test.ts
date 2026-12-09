// Archivio in RAM dei dati in transito (#75, #81): cifratura, scadenza, cancellazione, limite.
import { describe, expect, it } from 'vitest';
import { ArchivioTransito, type DatiDocumento } from '../src/transito.js';

const dati: DatiDocumento = { cliente: { nome: 'Mario Rossi', email: 'mario@example.com' }, righe: [{ descrizione: 'Consulenza', importo: 100 }] };

function nuovo(o: ConstructorParameters<typeof ArchivioTransito>[0] = {}) {
  return new ArchivioTransito({ pulizieMs: 0, ...o });
}

describe('archivio dei dati in transito', () => {
  it('rende i dati messi e non li consuma alla lettura', () => {
    const a = nuovo();
    a.metti('r1', dati);
    expect(a.leggi('r1')).toEqual(dati);
    expect(a.leggi('r1')).toEqual(dati);
    expect(a.ha('r1')).toBe(true);
    a.chiudi();
  });

  it('non tiene il chiaro: la voce interna è cifrata (nessun frammento dei dati in chiaro)', () => {
    const a = nuovo();
    a.metti('r1', dati);
    const voce = (a as unknown as { voci: Map<string, { cifrato: Buffer }> }).voci.get('r1')!;
    expect(voce.cifrato.toString('utf8')).not.toContain('Mario');
    expect(voce.cifrato.toString('latin1')).not.toContain('example.com');
    a.chiudi();
  });

  it('due archivi hanno chiavi diverse: la voce di uno non si legge nell altro', () => {
    const a = nuovo();
    const b = nuovo();
    a.metti('r1', dati);
    const voce = (a as unknown as { voci: Map<string, unknown> }).voci.get('r1')!;
    (b as unknown as { voci: Map<string, unknown> }).voci.set('r1', voce);
    expect(b.leggi('r1')).toBeUndefined();
    expect(b.dimensione).toBe(0); // la voce illeggibile si butta
    a.chiudi();
    b.chiudi();
  });

  it('il ref è dato autenticato: una voce spostata su un altro ref non si legge', () => {
    const a = nuovo();
    a.metti('r1', dati);
    const voci = (a as unknown as { voci: Map<string, unknown> }).voci;
    voci.set('r2', voci.get('r1')!);
    expect(a.leggi('r2')).toBeUndefined();
    a.chiudi();
  });

  it('scade: dopo il tempo il dato non c è più', () => {
    let t = 1_000;
    const a = nuovo({ ttlMs: 500, ora: () => t });
    a.metti('r1', dati);
    t += 499;
    expect(a.ha('r1')).toBe(true);
    t += 1;
    expect(a.leggi('r1')).toBeUndefined();
    expect(a.ha('r1')).toBe(false);
    expect(a.dimensione).toBe(0);
    a.chiudi();
  });

  it('pulisci butta solo le voci scadute', () => {
    let t = 0;
    const a = nuovo({ ora: () => t });
    a.metti('breve', dati, 100);
    a.metti('lunga', dati, 10_000);
    t = 200;
    a.pulisci();
    expect(a.ha('breve')).toBe(false);
    expect(a.ha('lunga')).toBe(true);
    a.chiudi();
  });

  it('togli cancella e azzera i buffer', () => {
    const a = nuovo();
    a.metti('r1', dati);
    const voce = (a as unknown as { voci: Map<string, { cifrato: Buffer; iv: Buffer; tag: Buffer }> }).voci.get('r1')!;
    a.togli('r1');
    expect(a.leggi('r1')).toBeUndefined();
    expect(voce.cifrato.every((x) => x === 0)).toBe(true);
    expect(voce.iv.every((x) => x === 0)).toBe(true);
    expect(voce.tag.every((x) => x === 0)).toBe(true);
    a.chiudi();
  });

  it('sostituire un ref azzera la voce precedente', () => {
    const a = nuovo();
    a.metti('r1', dati);
    const prima = (a as unknown as { voci: Map<string, { cifrato: Buffer }> }).voci.get('r1')!;
    a.metti('r1', { ...dati, righe: [] });
    expect(prima.cifrato.every((x) => x === 0)).toBe(true);
    expect(a.leggi('r1')?.righe).toEqual([]);
    a.chiudi();
  });

  it('oltre il massimo scarta la voce più vecchia, mai un errore', () => {
    const a = nuovo({ max: 2 });
    a.metti('r1', dati);
    a.metti('r2', dati);
    a.metti('r3', dati);
    expect(a.ha('r1')).toBe(false);
    expect(a.ha('r2')).toBe(true);
    expect(a.ha('r3')).toBe(true);
    expect(a.dimensione).toBe(2);
    a.chiudi();
  });

  it('svuota e chiudi cancellano tutto', () => {
    const a = nuovo();
    a.metti('r1', dati);
    a.metti('r2', dati);
    a.svuota();
    expect(a.dimensione).toBe(0);
    a.metti('r3', dati);
    a.chiudi();
    expect(a.dimensione).toBe(0);
  });
});

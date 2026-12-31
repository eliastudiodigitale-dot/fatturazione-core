// Letture in parallelo (src/insieme.ts): errore deterministico (il primo nell'ordine dato) e nessuna promessa senza gestione.
import { describe, expect, it } from 'vitest';
import { aGruppi, insieme, presto } from '../src/insieme.js';

const dopo = (ms: number, errore: string) => new Promise<never>((_, ko) => setTimeout(() => ko(new Error(errore)), ms));

describe('insieme', () => {
  it('lancia il primo errore nell’ordine dato, non il primo arrivato, dopo che tutte sono finite', async () => {
    let finita = false;
    const lenta = new Promise<void>((ok) => setTimeout(() => ((finita = true), ok()), 30));
    await expect(insieme([dopo(20, 'primo'), dopo(1, 'secondo'), lenta])).rejects.toThrow('primo');
    expect(finita).toBe(true);
  });
  it('senza errori restituisce i valori nell’ordine', async () => {
    expect(await insieme([Promise.resolve(1), Promise.resolve('due')])).toEqual([1, 'due']);
  });
  it('presto: l’errore esce solo quando si chiede il valore; se non lo si chiede non resta niente di non gestito', async () => {
    const mai = presto(dopo(1, 'ignorato'));
    const chiesta = presto(dopo(1, 'chiesto'));
    await new Promise((ok) => setTimeout(ok, 20));
    await expect(chiesta()).rejects.toThrow('chiesto');
    expect(mai).toBeTypeOf('function');
  });
});

describe('aGruppi', () => {
  const pausa = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  it('al massimo N insieme, risultati nell’ordine degli elementi', async () => {
    let inVolo = 0;
    let massimo = 0;
    const r = await aGruppi([30, 1, 20, 1, 10, 1, 1], 3, async (ms) => {
      massimo = Math.max(massimo, ++inVolo);
      await pausa(ms);
      inVolo--;
      return ms * 2;
    });
    expect(massimo).toBe(3);
    expect(r).toEqual([60, 2, 40, 2, 20, 2, 2]);
  });
  it('dopo un errore non parte altro e vince l’elemento più in alto', async () => {
    const partiti: number[] = [];
    const p = aGruppi([0, 1, 2, 3, 4, 5], 3, async (i) => {
      partiti.push(i);
      await pausa(i === 0 ? 20 : 1);
      if (i === 0 || i === 2) throw new Error(`errore ${i}`);
      return i;
    });
    await expect(p).rejects.toThrow('errore 0');
    expect(partiti).not.toContain(5);
  });
});

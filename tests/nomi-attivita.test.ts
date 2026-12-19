// Nomi visibili delle attività (#73, #159): id dello spazio ClickUp -> nome letto da ClickUp, con ripiego all'id.
import { describe, expect, it, vi } from 'vitest';
import { nomiVisibiliAttivita } from '../src/business-clickup.js';
import { ErroreClickUp } from '../src/clickup.js';
import { ClickUpFinto } from './helpers.js';

describe('nomiVisibiliAttivita', () => {
  it('traduce gli id degli spazi nel nome letto da ClickUp', async () => {
    const m = await nomiVisibiliAttivita(new ClickUpFinto(), ['901510121735', '90158195857']);
    expect(m).toEqual({ '901510121735': 'reti', '90158195857': 'visual' });
  });

  it('senza ClickUp (locale) resta l\'id; id duplicati o vuoti non fanno danni', async () => {
    expect(await nomiVisibiliAttivita(undefined, ['901510121735', '901510121735', ''])).toEqual({ '901510121735': '901510121735' });
  });

  it('ClickUp giù o spazio non trovato: ripiego all\'id, nessun errore', async () => {
    const finto = new ClickUpFinto();
    expect(await nomiVisibiliAttivita(finto, ['901510121735', '999'])).toEqual({ '901510121735': 'reti', '999': '999' });
    finto.giu = true;
    expect(await nomiVisibiliAttivita(finto, ['901510121735'])).toEqual({ '901510121735': '901510121735' });
  });

  it('un nome vuoto o solo spazi non sostituisce l\'id; gli alias non numerici non chiamano ClickUp', async () => {
    const api = { nomeSpazio: vi.fn(async (id: string) => (id === '1' ? '   ' : 'x')) };
    expect(await nomiVisibiliAttivita(api, ['1', 'reti.gazzolaelia.it'])).toEqual({ '1': '1', 'reti.gazzolaelia.it': 'reti.gazzolaelia.it' });
    expect(api.nomeSpazio).toHaveBeenCalledTimes(1);
  });

  it('errore qualunque di una lettura: gli altri nomi arrivano comunque', async () => {
    const api = {
      nomeSpazio: async (id: string) => {
        if (id === '2') throw new ErroreClickUp(500, 'boom');
        if (id === '3') throw new Error('rete');
        return `n${id}`;
      },
    };
    expect(await nomiVisibiliAttivita(api, ['1', '2', '3'])).toEqual({ '1': 'n1', '2': '2', '3': '3' });
  });

  it('troppo lenta: dopo l\'attesa massima ripiega sugli id senza bloccare', async () => {
    vi.useFakeTimers();
    try {
      const api = { nomeSpazio: () => new Promise<string>(() => undefined) };
      const p = nomiVisibiliAttivita(api, ['5']);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await p).toEqual({ '5': '5' });
    } finally {
      vi.useRealTimers();
    }
  });
});

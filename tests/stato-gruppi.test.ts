// I cinque stati mostrati in Fatturazione (#197, #207: lo stato noto di ClickUp comanda): tabella completa della funzione dei gruppi.
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { ETICHETTE, GRUPPI, gruppoDocumento, gruppoStato, type Gruppo } from '../src/stato-gruppi.js';
import type { Stato } from '../src/stati.js';
import type { SignificatoStato } from '../src/storico-clickup.js';

const LETTERE: Record<string, Gruppo | null> = { B: 'bozza', D: 'da_pagare', P: 'pagato', C: 'completo', A: 'annullato', '-': null };
const SIGNIFICATI: (SignificatoStato | null)[] = [null, 'aperta', 'pagata', 'completata', 'conclusa_contanti', 'annullata', 'bozza'];
const STATI: Stato[] = ['riservato', 'creato', 'inviato_sdi', 'consegnato', 'annullato'];

/** Una colonna per significato, nell'ordine di SIGNIFICATI; prima senza data_pagamento, poi con. */
const CON_TASK: Record<Stato, [string, string]> = {
  riservato: ['BBBBBAB', 'BBBBBAB'],
  creato: ['-DPC-AD', 'PDPCPAP'],
  inviato_sdi: ['-DPC-A-', 'PDPCPAP'],
  consegnato: ['-DPC-A-', 'PDPCPAP'],
  annullato: ['AAAAAAA', 'AAAAAAA'],
};
/** Senza task: [senza data_pagamento, con]. */
const SENZA_TASK: Record<Stato, string> = { riservato: 'BB', creato: 'DP', inviato_sdi: 'CC', consegnato: 'CC', annullato: 'AA' };

describe('gruppoStato', () => {
  it.each(STATI)('documento con task, stato %s', (stato) => {
    for (const [i, pagato] of [false, true].entries()) {
      const ottenuti = SIGNIFICATI.map((significato) => gruppoStato({ stato, conTask: true, significato, pagato }));
      expect(ottenuti, `pagato=${pagato}`).toEqual([...CON_TASK[stato][i]!].map((l) => LETTERE[l]));
    }
  });

  it.each(STATI)('documento senza task, stato %s', (stato) => {
    const ottenuti = [false, true].map((pagato) => gruppoStato({ stato, conTask: false, significato: null, pagato }));
    expect(ottenuti).toEqual([...SENZA_TASK[stato]].map((l) => LETTERE[l]));
  });

  it('gruppoDocumento: senza ClickUp in uso la task non conta; con ClickUp vale ciò che ha letto', () => {
    const d = { stato: 'creato', clickup_task_id: 't', data_pagamento: null };
    expect(gruppoDocumento(d)).toBe('da_pagare');
    expect(gruppoDocumento(d, { significato: () => null })).toBeNull();
    expect(gruppoDocumento(d, { significato: () => 'completata' })).toBe('completo');
    expect(gruppoDocumento({ ...d, clickup_task_id: null }, { significato: () => 'completata' })).toBe('da_pagare');
  });

  it('il portale usa gli stessi cinque gruppi, con le stesse etichette e nello stesso ordine', () => {
    const riga = /var DOCST=(\{[^}]*\});/.exec(_perTest.SCRIPT)![1]!;
    const docst = new Function(`return ${riga};`)() as Record<string, string>;
    expect(Object.keys(docst)).toEqual([...GRUPPI]);
    expect(docst).toEqual(ETICHETTE);
  });
});

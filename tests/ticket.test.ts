// Regole pure dei ticket (scadenze SLA). I ticket non stanno più nel DB (#74): niente tabelle, niente API /v1/ticket da provare qui;
// il ticketing sarà ricostruito in ClickUp (#72, S3).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { leggiSla } from '../src/sla.js';
import { admin, poolApp, svuota } from './helpers.js';
import { scadenze } from '../src/ticket.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

describe('regole pure', () => {
  it('scadenze: la priorità scala i tempi', async () => {
    const sla = await leggiSla(admin);
    const t0 = new Date('2026-11-01T10:00:00Z');
    expect(scadenze(sla, 'x.it', 'normale', t0).primaRisposta!.toISOString()).toBe('2026-11-02T10:00:00.000Z');
    expect(scadenze(sla, 'x.it', 'bassa', t0).primaRisposta!.toISOString()).toBe('2026-11-03T10:00:00.000Z');
    expect(scadenze(sla, 'x.it', 'urgente', t0).risoluzione!.toISOString()).toBe('2026-11-02T04:00:00.000Z');
  });
});

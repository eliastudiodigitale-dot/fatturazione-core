// KPI e ambiti (attività e importi visibili). CRM e ticket non sono nel DB (#59, #74): i loro KPI sono a zero finché non saranno su ClickUp (S3).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { riserva } from '../src/documenti.js';
import { kpiAssegnatari, kpiClienti, kpiFatturato, kpiTicket, panoramica, serie, perBusiness, distribuzioni, statoSync, ErroreKpi } from '../src/kpi.js';
import { AMBITO_TOTALE, type Ambito } from '../src/sql.js';
import { mezzanotteRoma, periodo } from '../src/api-crm.js';
import { AUTH, admin, costruisci, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const ORE = 3600_000;
const ADESSO = new Date();
const periodo30 = () => ({ da: new Date(ADESSO.getTime() - 30 * 24 * ORE), a: new Date(ADESSO.getTime() + ORE) });
const SOLO_SERRANDA: Ambito = { business: ['900000000001'], soldi: false };
const AMMINISTRAZIONE_HEYCIAR: Ambito = { business: ['1201170000006998'], soldi: true };

async function documento(ref: string, tipo: 'fattura' | 'proforma', business: string, cliente: Record<string, unknown>, importi: number[], giorniFa = 1, annullato = false) {
  const d = await riserva(pool, { ref, tipo, fonte: 'clickup', business, payload: { cliente, righe: importi.map((importo, i) => ({ descrizione: `r${i}`, importo })) } });
  await admin.query(`UPDATE documenti SET data_riserva = now() - make_interval(days => $2), stato = $3 WHERE id = $1`, [d.id, giorniFa, annullato ? 'annullato' : 'creato']);
}

async function scenario() {
  await documento('p1|fattura|unica', 'fattura', '1201170000006998', { ragione_sociale: 'Rossi Srl', partita_iva: 'IT12345678901', email: 'info@rossi.it' }, [100, 50]);
  await documento('p2|fattura|unica', 'fattura', '900000000001', { nome: 'Bianchi', email: 'B@Bianchi.it' }, [200], 2);
  await documento('p3|fattura|unica', 'fattura', '1201170000006998', { nome: 'Rossi Srl', email: 'info@rossi.it' }, [999], 3, true); // annullata: non conta
  await documento('p4|proforma|unica', 'proforma', '1201170000006998', { nome: 'Rossi Srl', email: 'info@rossi.it' }, [70]);
  await documento('p5|fattura|unica', 'fattura', '901510121735', { nome: 'Verdi', email: 'v@verdi.it' }, [30], 400); // oltre 12 mesi
}

describe('KPI ticket e clienti da CRM: a zero finché non sono su ClickUp', () => {
  it('KPI ticket a zero, con la forma di sempre', async () => {
    await scenario();
    const k = await kpiTicket(pool, AMBITO_TOTALE, periodo30());
    expect(k).toMatchObject({ da_prendere: 0, in_lavorazione: 0, in_attesa_cliente: 0, backlog: 0, backlog_urgenti: 0, arrivati: 0, risolti: 0, prima_risposta_media_ore: null, sla_risposta_pct: null, sla_risoluzione_pct: null });
    expect(Object.keys(k)).toContain('sla_risoluzione_scaduti');
    expect(await kpiAssegnatari(pool, AMBITO_TOTALE, periodo30())).toEqual({ assegnatari: [] });
  });

  it('distribuzioni dei ticket vuote e nessuna sincronizzazione', async () => {
    const d = await distribuzioni(pool, AMBITO_TOTALE, periodo30());
    expect(d).toEqual({ per_fonte: [], per_priorita: [], per_categoria: [], per_assegnato: [], per_stato: [] });
    expect(await statoSync(pool)).toEqual([]);
  });
});

describe('KPI fatturato e clienti', () => {
  it('fatturato per attività: escluse annullate e proforme dal totale fatture; primi clienti', async () => {
    await scenario();
    const f = (await kpiFatturato(pool, AMBITO_TOTALE, periodo30()))!;
    expect(f.fatture).toBe(2);
    expect(f.fatturato).toBe(350); // 150 heyciar + 200 serrandasu
    expect(f.media_fattura).toBe(175);
    expect(f.per_business).toEqual([
      { business: '900000000001', fatture: 1, fatturato: 200, proforme: 0, proforme_importo: 0 },
      { business: '1201170000006998', fatture: 1, fatturato: 150, proforme: 1, proforme_importo: 70 },
    ]);
    expect(f.top_clienti.map((c) => [c.nome, c.fatturato])).toEqual([['Bianchi', 200], ['Rossi Srl', 150]]);
    // stato di pagamento (A-F1): nessuna fattura pagata, due da incassare, nessuna scaduta (nessuna scadenza impostata)
    expect(f.pagamenti).toEqual({ pagate: { n: 0, importo: 0 }, da_incassare: { n: 2, importo: 350 }, scadute: { n: 0, importo: 0 } });
    await admin.query(`UPDATE documenti SET data_pagamento = current_date, metodo_pagamento = 'bonifico', pagato_registrato_da = 'u' WHERE ref = 'p1|fattura|unica'`);
    await admin.query(`UPDATE documenti SET scadenza = current_date - 1 WHERE ref = 'p2|fattura|unica'`);
    const g = (await kpiFatturato(pool, AMBITO_TOTALE, periodo30()))!;
    expect(g.pagamenti).toEqual({ pagate: { n: 1, importo: 150 }, da_incassare: { n: 1, importo: 200 }, scadute: { n: 1, importo: 200 } });
    expect(g.fatturato).toBe(350); // il fatturato non dipende dal pagamento
  });

  it('chi non vede gli importi non ottiene fatturato', async () => {
    await scenario();
    expect(await kpiFatturato(pool, SOLO_SERRANDA, periodo30())).toBeNull();
    const k = await kpiClienti(pool, SOLO_SERRANDA, periodo30());
    expect(k.attivi_12m).toBeNull();
  });

  it('clienti: l\'anagrafica è in ClickUp (zero); gli attivi si ricavano dalle fatture', async () => {
    await scenario();
    const k = await kpiClienti(pool, AMBITO_TOTALE, periodo30());
    expect(k).toMatchObject({ totali: 0, nuovi: 0, multi_business: 0, con_ticket_aperti: 0 });
    // Rossi (fattura 1 giorno fa) e Bianchi (2 giorni fa) sì; Verdi ha solo una fattura di 400 giorni fa; l'annullata e la proforma non contano
    expect(k.attivi_12m).toBe(2);
    expect((await kpiClienti(pool, AMMINISTRAZIONE_HEYCIAR, periodo30())).attivi_12m).toBe(1);
  });

  it('per attività: una riga per attività con il fatturato (ticket e clienti a zero)', async () => {
    await scenario();
    const r = await perBusiness(pool, AMBITO_TOTALE, periodo30());
    const h = r.find((x) => x.business === '1201170000006998')!;
    expect(h).toMatchObject({ backlog: 0, sla_scaduti: 0, arrivati: 0, risolti: 0, clienti: 0, fatture: 1, fatturato: 150 });
    const senzaSoldi = await perBusiness(pool, SOLO_SERRANDA, periodo30());
    expect(senzaSoldi.map((x) => x.business)).toEqual(['900000000001']);
    expect(senzaSoldi[0]).toMatchObject({ fatture: null, fatturato: null });
  });
});

describe('serie e panoramica', () => {
  it('serie giornaliera con tutti i giorni del periodo, anche quelli vuoti', async () => {
    await scenario();
    const f = { da: new Date(Date.now() - 6 * 24 * ORE), a: new Date(Date.now() + 1 * ORE) };
    const s = await serie(pool, AMBITO_TOTALE, f, 'giorno');
    expect(s.length).toBeGreaterThanOrEqual(7);
    expect(s.reduce((n, p) => n + p.ticket_arrivati, 0)).toBe(0);
    expect(s.reduce((n, p) => n + (p.fatturato ?? 0), 0)).toBe(350);
    expect(s.reduce((n, p) => n + p.ticket_risolti + p.nuovi_clienti, 0)).toBe(0);
    const senzaSoldi = await serie(pool, SOLO_SERRANDA, f, 'giorno');
    expect(senzaSoldi.every((p) => p.fatturato === null)).toBe(true);
  });

  it('serie mensile e limite ai punti', async () => {
    await scenario();
    const m = await serie(pool, AMBITO_TOTALE, { da: new Date(Date.now() - 400 * 24 * ORE), a: new Date() }, 'mese');
    expect(m.length).toBeGreaterThanOrEqual(13);
    await expect(serie(pool, AMBITO_TOTALE, { da: new Date(Date.now() - 800 * 24 * ORE), a: new Date() }, 'giorno')).rejects.toBeInstanceOf(ErroreKpi);
    await expect(serie(pool, AMBITO_TOTALE, { da: new Date(), a: new Date(Date.now() - ORE) }, 'giorno')).rejects.toBeInstanceOf(ErroreKpi);
  });

  it('panoramica: tutto insieme, con distribuzioni vuote', async () => {
    await scenario();
    const p = await panoramica(pool, AMBITO_TOTALE, periodo30(), 'settimana');
    expect(p.ticket.backlog).toBe(0);
    expect(p.fatturato!.fatturato).toBe(350);
    expect(p.distribuzioni.per_stato).toEqual([]);
    expect(p.per_business.length).toBe(2);
    expect(p.serie.length).toBeGreaterThan(0);
    expect(p.sync).toEqual([]);
  });
});

describe('API KPI, ticket e clienti', () => {
  it('rotte /v1: token owner/dashboard/n8n sì, fonti no; parametri validati', async () => {
    await scenario();
    const { app } = await costruisci({ pool });
    const get = (url: string, headers: Record<string, string> = AUTH.dashboard) => app.inject({ method: 'GET', url, headers });
    const p = await get('/v1/kpi/panoramica?giorni=30&granularita=settimana');
    expect(p.statusCode).toBe(200);
    expect(p.json().ticket.backlog).toBe(0);
    expect(p.json().fatturato.fatturato).toBe(350);
    expect((await get('/v1/kpi/panoramica', {})).statusCode).toBe(401);
    expect((await get('/v1/kpi/panoramica?granularita=anno')).statusCode).toBe(400);
    expect((await get('/v1/kpi/panoramica?giorni=0')).statusCode).toBe(400);
    expect((await get('/v1/kpi/panoramica?da=ieri')).statusCode).toBe(400);
    expect((await get('/v1/kpi/serie?giorni=3000&granularita=giorno')).statusCode).toBe(400);
    expect((await get('/v1/kpi/serie?giorni=14')).json().serie.length).toBeGreaterThanOrEqual(14);
    expect((await get('/v1/kpi/business?business=1201170000006998')).json().per_business).toHaveLength(1);
    expect((await get('/v1/kpi/ticket')).json().distribuzioni.per_fonte).toEqual([]);
    expect((await get('/v1/kpi/clienti')).json().clienti.totali).toBe(0);
    const filtri = (await get('/v1/filtri')).json();
    expect(filtri.business).toEqual(['1201170000006998', '900000000001', '901510121735']);
    expect(filtri.fonti).toEqual([]);
    expect(filtri.stati_ticket).toContain('in_attesa_cliente');
    // campo additivo: mappa attività -> colore (solo i colori impostati; i test non ne impostano)
    expect(filtri.colori_business).toEqual({});
    await app.close();
  });

  it('ticket e clienti: elenchi vuoti, dettagli e scritture 501 non_disponibile (sarà su ClickUp, S3)', async () => {
    const { app } = await costruisci({ pool });
    const get = (url: string) => app.inject({ method: 'GET', url, headers: AUTH.dashboard });
    expect((await get('/v1/ticket')).json()).toEqual({ totale: 0, ticket: [] });
    expect((await get('/v1/clienti?q=rossi')).json()).toEqual({ totale: 0, clienti: [] });
    for (const url of ['/v1/ticket/heyciar%7CA', '/v1/clienti/c1']) {
      const r = await get(url);
      expect(r.statusCode).toBe(501);
      expect(r.json().codice).toBe('non_disponibile');
    }
    expect((await get('/v1/sync/stato')).json()).toEqual({ sync: [] });
    // le scritture dei ticket: stessa autenticazione di prima, poi 501
    const post = (url: string, headers: Record<string, string>) => app.inject({ method: 'POST', url, headers, payload: { id_esterno: 'x', oggetto: 'prova' } });
    expect((await post('/v1/ticket', {})).statusCode).toBe(401);
    expect((await post('/v1/ticket', AUTH.dashboard)).statusCode).toBe(403);
    const r = await post('/v1/ticket', AUTH.n8n);
    expect(r.statusCode).toBe(501);
    expect(r.json().codice).toBe('non_disponibile');
    expect((await post('/v1/ticket/heyciar%7CA/messaggi', AUTH.owner)).statusCode).toBe(501);
    // la sincronizzazione a richiesta non esiste più
    expect((await app.inject({ method: 'POST', url: '/v1/sync/esegui', headers: AUTH.owner, payload: {} })).statusCode).toBe(404);
    await app.close();
  });
});

describe('date e periodi', () => {
  it('mezzanotte di Roma, in inverno e in estate', () => {
    expect(mezzanotteRoma('2026-01-15').toISOString()).toBe('2026-01-14T23:00:00.000Z');
    expect(mezzanotteRoma('2026-07-15').toISOString()).toBe('2026-07-14T22:00:00.000Z');
    expect(mezzanotteRoma('2026-03-29').toISOString()).toBe('2026-03-28T23:00:00.000Z'); // giorno del cambio all'ora legale: mezzanotte ancora a +1
    expect(mezzanotteRoma('2026-10-25').toISOString()).toBe('2026-10-24T22:00:00.000Z');
  });

  it('"a" con la sola data è inclusiva; giorni e date si combinano', () => {
    const ora = new Date('2026-11-20T12:00:00Z');
    const p = periodo({ da: '2026-11-01', a: '2026-11-10' }, ora);
    expect(p.da.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(p.a.toISOString()).toBe('2026-11-10T23:00:00.000Z');
    const g = periodo({ giorni: '7' }, ora);
    expect(g.a.toISOString()).toBe(ora.toISOString());
    expect(g.da.toISOString()).toBe('2026-11-13T12:00:00.000Z');
    expect(() => periodo({ da: 'boh' }, ora)).toThrow();
  });
});

// Home del portale (#51): da risolvere, fatturazione con problemi (solo SQL), fatturato con stima a media mobile, ambiti e rotta.
// Ticket, attività e trattative non sono più nel DB (#59, #74): le loro sezioni tornano a zero, con la forma di sempre, finché non saranno su ClickUp (S3, #72).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { riserva } from '../src/documenti.js';
import { cruscotto, stimaMediaMobile } from '../src/cruscotto.js';
import { firma } from '../src/dashboard-auth.js';
import { AMBITO_TOTALE, type Ambito } from '../src/sql.js';
import { admin, cfgTest, costruisci, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const ORE = 3600_000;
const CHI = 'owner@example.org';
const SOLO_SERRANDA: Ambito = { business: ['900000000001'], soldi: false };
const AMMINISTRAZIONE_HEYCIAR: Ambito = { business: ['1201170000006998'], soldi: true };
const opz = (extra: Record<string, unknown> = {}) => ({ chi: CHI, riservatoMaxOre: 24, ...extra });

/** Documento con data e stato forzati; `fonte` e `rif` per i casi di fatturazione. */
async function documento(ref: string, tipo: 'fattura' | 'proforma', business: string | null, importi: number[], o: { giorniFa?: number; stato?: string; fonte?: string; rif?: string; pagata?: boolean } = {}) {
  const d = await riserva(pool, {
    ref, tipo, fonte: o.fonte ?? 'clickup', business,
    payload: { cliente: { nome: `Cliente ${ref}`, email: `${ref.replace(/\W/g, '')}@cliente.it` }, righe: importi.map((importo, i) => ({ descrizione: `r${i}`, importo })), ...(o.rif ? { rif_proforma: o.rif } : {}) },
  });
  await admin.query(`UPDATE documenti SET data_riserva = now() - make_interval(days => $2), stato = $3 WHERE id = $1`, [d.id, o.giorniFa ?? 1, o.stato ?? 'creato']);
  // Come dopo i webhook di Stripe e GoCardless (A-F1): l'incasso registra la data di pagamento.
  if (o.pagata) await admin.query(`UPDATE documenti SET data_pagamento = current_date, metodo_pagamento = $2, pagato_registrato_da = $3 WHERE id = $1`, [d.id, o.fonte ?? 'altro', `servizio:${o.fonte ?? 'x'}`]);
}

/** Fattura inserita direttamente con data fissa (per le prove sul fatturato mensile). */
let progressivo = 0;
async function fatturaIl(data: string, importo: number, business = '1201170000006998') {
  const anno = Number(data.slice(0, 4));
  await admin.query(
    `INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, stato, payload, data_riserva, totale) VALUES ($1,$2,'fattura',$3,'stripe',$4,'creato',$5,$6::timestamptz,$7)`,
    [`f${++progressivo}`, anno, 1000 + progressivo, business, JSON.stringify({ cliente: { nome: 'X' }, righe: [{ descrizione: 'r', importo }] }), `${data}T10:00:00Z`, importo],
  );
}

async function scenario() {
  await documento('rv-vecchio', 'proforma', '1201170000006998', [10], { stato: 'riservato', giorniFa: 3 });
  await documento('rv-vecchio-40g', 'proforma', '1201170000006998', [10], { stato: 'riservato', giorniFa: 40 }); // riservata da 40 giorni: è bloccata, non "da fatturare"
  await documento('rv-recente', 'proforma', '1201170000006998', [10], { stato: 'riservato', giorniFa: 0 });
  await documento('pf-da-fatturare', 'proforma', '1201170000006998', [100], { giorniFa: 40 });
  await documento('pf-fatturata', 'proforma', '1201170000006998', [100], { giorniFa: 41 });
  await documento('fa-da-proforma', 'fattura', '1201170000006998', [100], { giorniFa: 20, fonte: 'stripe', rif: 'pf-fatturata', pagata: true });
  await documento('pf-annullata', 'proforma', '1201170000006998', [100], { giorniFa: 42, stato: 'annullato' });
  await documento('pf-serranda', 'proforma', '900000000001', [250], { giorniFa: 45 });
  await documento('fa-stripe', 'fattura', '1201170000006998', [50], { giorniFa: 5, fonte: 'stripe', pagata: true });
  await documento('fa-gc', 'fattura', '901510121735', [60], { giorniFa: 6, fonte: 'gocardless', pagata: true });
  await documento('fa-clickup', 'fattura', '1201170000006998', [70], { giorniFa: 7, fonte: 'clickup' });
  await documento('fa-clickup-vecchia', 'fattura', '1201170000006998', [70], { giorniFa: 200, fonte: 'clickup' }); // fuori dai 90 giorni
  await documento('fa-dashboard', 'fattura', '900000000001', [80], { giorniFa: 8, fonte: 'dashboard' });
  // eventi: uno fermo da due ore, uno appena arrivato, uno elaborato
  await admin.query(`INSERT INTO eventi_ricevuti (fonte, evento_id, ricevuto_il, elaborato, raw) VALUES
    ('stripe','evt_fermo', now() - interval '2 hours', false, '{}'), ('stripe','evt_nuovo', now() - interval '5 minutes', false, '{}'), ('stripe','evt_ok', now() - interval '3 hours', true, '{}')`);
}

describe('cruscotto: da risolvere', () => {
  it('ambito totale: conta e mostra ciò che richiede azione, con i criteri della decisione #51', async () => {
    await scenario();
    const c = await cruscotto(pool, AMBITO_TOTALE, opz());
    const d = c.da_risolvere;
    expect(d.attivita).toEqual({ n: 0, scadute: 0, righe: [] });
    expect([d.ticket_da_prendere.n, d.sla_scaduti.n, d.sla_a_rischio.n, d.trattative_ferme.n]).toEqual([0, 0, 0, 0]);

    const f = d.fatturazione!;
    expect(f.riservati_vecchi.n).toBe(2);
    expect(f.riservati_vecchi.righe.map((x) => x.ref).sort()).toEqual(['rv-vecchio', 'rv-vecchio-40g']);
    // proforme non annullate, senza fattura collegata, oltre 30 giorni: la fatturata, l'annullata e le recenti non contano; la riservata da 3 giorni no (è più giovane di 30 giorni)
    expect(f.da_fatturare.righe.map((x) => x.ref).sort()).toEqual(['pf-da-fatturare', 'pf-serranda']);
    // fatture non pagate (senza data di pagamento) negli ultimi 90 giorni: Stripe e GoCardless si segnano pagate da sole, le altre no
    expect(f.pagamento_non_tracciato.righe.map((x) => x.ref).sort()).toEqual(['fa-clickup', 'fa-dashboard']);
    expect(f.pagamento_non_tracciato.fonti).toEqual(['clickup', 'dashboard']);
    expect(f.eventi_non_elaborati!.n).toBe(1);
    expect(f.eventi_non_elaborati!.righe[0]!.evento_id).toBe('evt_fermo');
    expect(f.buchi_numerazione!.n).toBe(0);
  });

  it('fatture scadute: non pagate con scadenza passata, anche oltre i 90 giorni; pagate, annullate e senza scadenza no', async () => {
    await scenario();
    await admin.query(`UPDATE documenti SET scadenza = current_date - 3 WHERE ref IN ('fa-clickup', 'fa-clickup-vecchia', 'fa-stripe')`); // fa-stripe è pagata
    await admin.query(`UPDATE documenti SET scadenza = current_date + 3 WHERE ref = 'fa-dashboard'`);
    const f = (await cruscotto(pool, AMBITO_TOTALE, opz())).da_risolvere.fatturazione!;
    expect(f.pagamenti_scaduti.n).toBe(2);
    expect(f.pagamenti_scaduti.righe.map((x) => x.ref).sort()).toEqual(['fa-clickup', 'fa-clickup-vecchia']);
    expect(f.pagamento_non_tracciato.scadute).toBe(2);
    expect(f.pagamento_non_tracciato.n).toBe(2); // fa-clickup e fa-dashboard: la vecchia è fuori dai 90 giorni
    // distinti: fa-clickup, fa-dashboard, fa-clickup-vecchia
    expect((await cruscotto(pool, AMBITO_TOTALE, opz())).da_risolvere.gruppi.pagamenti).toEqual({ n_unici: 3 });
  });

  it('filtro per attività: solo le sue cose; eventi e buchi (non appartengono a un\'attività) spariscono', async () => {
    await scenario();
    const c = await cruscotto(pool, AMBITO_TOTALE, opz({ business: ['900000000001'] }));
    expect(c.da_risolvere.ticket_da_prendere.n).toBe(0);
    expect(c.da_risolvere.fatturazione!.da_fatturare.righe.map((x) => x.ref)).toEqual(['pf-serranda']);
    expect(c.da_risolvere.fatturazione!.riservati_vecchi.n).toBe(0);
    expect(c.da_risolvere.fatturazione!.eventi_non_elaborati).toBeNull();
    expect(c.da_risolvere.fatturazione!.buchi_numerazione).toBeNull();
    expect(c.per_attivita).toBeNull();
  });

  it('ambito ristretto senza importi: nessuna parte economica, solo la sua attività', async () => {
    await scenario();
    const c = await cruscotto(pool, SOLO_SERRANDA, opz());
    expect(c.da_risolvere.fatturazione).toBeNull();
    expect(c.fatturato).toBeNull();
    expect(c.clienti.attivi_12m).toBeNull();
    expect(c.da_risolvere.ticket_da_prendere.n).toBe(0);
    expect(c.per_attivita!.map((x) => x.business)).toEqual(['900000000001']);
    expect(c.per_attivita![0]!.fatturato_anno).toBeNull();
    expect(JSON.stringify(c)).not.toMatch(/"totale"|fatturato_anno":[1-9]/);
  });

  it('amministrazione di un\'attività: vede importi ma solo della sua attività; niente buchi né eventi', async () => {
    await scenario();
    const c = await cruscotto(pool, AMMINISTRAZIONE_HEYCIAR, opz());
    const f = c.da_risolvere.fatturazione!;
    expect(f.da_fatturare.righe.map((x) => x.ref)).toEqual(['pf-da-fatturare']);
    expect(f.pagamento_non_tracciato.righe.map((x) => x.ref)).toEqual(['fa-clickup']);
    expect(f.eventi_non_elaborati).toBeNull();
    expect(f.buchi_numerazione).toBeNull();
    expect(c.fatturato).not.toBeNull();
    expect(c.per_attivita!.map((x) => x.business)).toEqual(['1201170000006998']);
  });

  it('amministrazione di un\'attività: fatturato, totale da inizio anno e ripartizione contano solo la sua attività', async () => {
    const adesso = new Date('2026-06-15T12:00:00Z');
    await fatturaIl('2026-03-10', 100, '1201170000006998');
    await fatturaIl('2026-03-12', 5000, '900000000001'); // altra attività, stesso mese: non deve entrare
    const c = await cruscotto(pool, AMMINISTRAZIONE_HEYCIAR, opz({ adesso }));
    expect(c.fatturato!.anni[2]!.mesi[2]).toBe(100);
    expect(c.fatturato!.da_inizio_anno.corrente).toBe(100);
    expect(c.per_attivita!).toHaveLength(1);
    expect(c.per_attivita![0]!.business).toBe('1201170000006998');
    expect(c.per_attivita![0]!.fatturato_anno).toBe(100);
    // con ambito totale ci sono entrambe
    const t = await cruscotto(pool, AMBITO_TOTALE, opz({ adesso }));
    expect(t.fatturato!.anni[2]!.mesi[2]).toBe(5100);
  });

  it('buchi di numerazione: solo i numeri mancanti dal primo emesso al contatore; le annullate non sono buchi', async () => {
    const anno = new Date().getFullYear();
    const ins = (n: number, stato = 'creato') =>
      admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, stato, payload, totale) VALUES ($1,$2,'fattura',$3,'stripe','1201170000006998',$4,'{"cliente":{},"righe":[]}',0)`, [`n${n}`, anno, n, stato]);
    // 1-4 fatti a mano (riallineamento: il servizio parte dal 5), 6 mancante, 7 annullata, 9 mancante
    await ins(5);
    await ins(7, 'annullato');
    await ins(8);
    await ins(10);
    await admin.query(`INSERT INTO contatori (anno, tipo, ultimo) VALUES ($1,'fattura',10)`, [anno]);
    const c = await cruscotto(pool, AMBITO_TOTALE, opz());
    const b = c.da_risolvere.fatturazione!.buchi_numerazione!;
    expect(b.n).toBe(2);
    expect(b.righe).toEqual([{ anno, tipo: 'fattura', numero: 6 }, { anno, tipo: 'fattura', numero: 9 }]);
  });

  it('totali per gruppo senza doppioni: un documento in più liste conta una volta, le liste restano invariate', async () => {
    await scenario();
    // una proforma riservata da 40 giorni è già in "documenti bloccati": non è anche "da fatturare" (escluse a monte), quindi nessun doppione
    const c = await cruscotto(pool, AMBITO_TOTALE, opz());
    const d = c.da_risolvere;
    // documenti bloccati (2) + da fatturare (2) + evento fermo (1) + buchi (0)
    expect(d.gruppi.fatturazione).toEqual({ n_unici: 5 });
    // fa-clickup e fa-dashboard non pagate negli ultimi 90 giorni, nessuna scaduta
    expect(d.gruppi.pagamenti).toEqual({ n_unici: 2 });
    expect(d.gruppi.ticket).toEqual({ n_unici: 0 });
    expect(d.gruppi.attivita).toEqual({ n_unici: 0 });
    // una fattura sia non pagata sia scaduta conta una volta sola
    await admin.query(`UPDATE documenti SET scadenza = current_date - 3 WHERE ref = 'fa-clickup'`);
    expect((await cruscotto(pool, AMBITO_TOTALE, opz())).da_risolvere.gruppi.pagamenti).toEqual({ n_unici: 2 });
  });

  it('totali per gruppo: contano tutte le righe, non solo le prime 5 mostrate', async () => {
    for (let i = 0; i < 8; i++) await documento(`rv-${i}`, 'proforma', '1201170000006998', [10], { stato: 'riservato', giorniFa: 3 });
    const c = await cruscotto(pool, AMBITO_TOTALE, opz());
    expect(c.da_risolvere.fatturazione!.riservati_vecchi.righe).toHaveLength(5);
    expect(c.da_risolvere.gruppi.fatturazione!.n_unici).toBe(8);
  });

  it('totali per gruppo con filtro attività e con ambito ristretto', async () => {
    await scenario();
    const f = await cruscotto(pool, AMBITO_TOTALE, opz({ business: ['900000000001'] }));
    // fatturazione: pf-serranda, senza eventi né buchi; pagamenti: fa-dashboard
    expect(f.da_risolvere.gruppi).toEqual({ ticket: { n_unici: 0 }, attivita: { n_unici: 0 }, fatturazione: { n_unici: 1 }, pagamenti: { n_unici: 1 } });
    const a = await cruscotto(pool, AMMINISTRAZIONE_HEYCIAR, opz());
    // fatturazione: 2 bloccati + pf-da-fatturare; pagamenti: fa-clickup
    expect(a.da_risolvere.gruppi).toEqual({ ticket: { n_unici: 0 }, attivita: { n_unici: 0 }, fatturazione: { n_unici: 3 }, pagamenti: { n_unici: 1 } });
  });

  it('totali per gruppo senza permesso importi: fatturazione e pagamenti sono null, ticket e attività restano a zero', async () => {
    await scenario();
    const c = await cruscotto(pool, SOLO_SERRANDA, opz());
    expect(c.da_risolvere.gruppi).toEqual({ ticket: { n_unici: 0 }, attivita: { n_unici: 0 }, fatturazione: null, pagamenti: null });
  });

  it('tutto in ordine: tutti i conteggi a zero', async () => {
    const c = await cruscotto(pool, AMBITO_TOTALE, opz());
    const d = c.da_risolvere;
    expect([d.attivita.n, d.ticket_da_prendere.n, d.sla_scaduti.n, d.sla_a_rischio.n, d.trattative_ferme.n]).toEqual([0, 0, 0, 0, 0]);
    const f = d.fatturazione!;
    expect([f.riservati_vecchi.n, f.da_fatturare.n, f.pagamento_non_tracciato.n, f.eventi_non_elaborati!.n, f.buchi_numerazione!.n]).toEqual([0, 0, 0, 0, 0]);
    expect(c.fatturato!.stima).toBeNull();
  });
});

describe('cruscotto: in lettura', () => {
  it('stima a media mobile a 3 mesi: ogni mese stimato è la media degli ultimi tre (reali o già stimati)', () => {
    expect(stimaMediaMobile([100, 200, 300], 2)).toEqual([200, 233.33]);
    expect(stimaMediaMobile([100, 200], 3)).toBeNull(); // dati insufficienti
    expect(stimaMediaMobile([0, 0, 0], 3)).toBeNull(); // niente da stimare
    expect(stimaMediaMobile([100, 200, 300], 0)).toBeNull();
  });

  it('fatturato per mese con confronto sugli anni precedenti, totale da inizio anno contro lo stesso periodo e stima dei mesi futuri', async () => {
    const adesso = new Date('2026-06-15T12:00:00Z');
    await fatturaIl('2025-03-10', 500);
    await fatturaIl('2025-07-10', 900); // dopo il 15 giugno: non entra nel confronto "stesso periodo"
    for (const [m, v] of [['01', 100], ['02', 200], ['03', 300], ['04', 400], ['05', 500]] as const) await fatturaIl(`2026-${m}-10`, v);
    await fatturaIl('2026-06-10', 50); // mese in corso, parziale
    await documento('annullata', 'fattura', '1201170000006998', [9999], { stato: 'annullato', giorniFa: 3 }); // non conta mai
    const f = (await cruscotto(pool, AMBITO_TOTALE, opz({ adesso }))).fatturato!;
    expect(f.anno).toBe(2026);
    expect(f.mese_corrente).toBe(6);
    expect(f.anni.map((a) => a.anno)).toEqual([2024, 2025, 2026]);
    expect(f.anni[1]!.mesi[2]).toBe(500);
    expect(f.anni[1]!.mesi[6]).toBe(900);
    expect(f.anni[2]!.mesi.slice(0, 6)).toEqual([100, 200, 300, 400, 500, 50]);
    expect(f.anni[2]!.mesi.slice(6)).toEqual([0, 0, 0, 0, 0, 0]);
    // da inizio anno fino al 15 giugno: 100+200+300+400+500+50 = 1550; stesso periodo 2025: solo 500
    expect(f.da_inizio_anno).toEqual({ corrente: 1550, anno_precedente: 500, delta_pct: 210 });
    // stima per i mesi giugno-dicembre (7 valori) dalla media mobile dei mesi chiusi (mar, apr, mag): 400, poi 433.33, 444.44...
    expect(f.stima_dal_mese).toBe(6);
    expect(f.stima).toHaveLength(7);
    expect(f.stima![0]).toBe(400);
    expect(f.stima![1]).toBe(433.33);
    expect(f.stima![2]).toBe(444.44);
  });

  it('senza abbastanza mesi chiusi la stima non c\'è', async () => {
    await fatturaIl('2026-01-10', 100);
    const f = (await cruscotto(pool, AMBITO_TOTALE, opz({ adesso: new Date('2026-02-15T12:00:00Z') }))).fatturato!;
    expect(f.stima).toBeNull();
    expect(f.anni[2]!.mesi[0]).toBe(100);
  });

  it('clienti, ticket e torta per stato: a zero finché non sono su ClickUp; ripartizione per attività solo senza filtro', async () => {
    await scenario();
    const c = await cruscotto(pool, AMBITO_TOTALE, opz());
    expect(c.clienti).toMatchObject({ totali: 0, nuovi_30g: 0, nuovi_30g_precedenti: 0, con_ticket_aperti: 0 });
    expect(c.clienti.attivi_12m).toBeGreaterThan(0); // dalle fatture dei documenti
    expect(c.ticket.aperti).toBe(0);
    expect(c.ticket.per_stato).toEqual([]);
    expect(c.per_attivita!.map((x) => x.business)).toEqual(['1201170000006998', '900000000001', '901510121735']);
    const heyciar = c.per_attivita!.find((x) => x.business === '1201170000006998')!;
    expect(heyciar.ticket_aperti).toBe(0);
    expect(typeof heyciar.fatturato_anno).toBe('number');
    expect((await cruscotto(pool, AMBITO_TOTALE, opz({ business: ['1201170000006998'] }))).per_attivita).toBeNull();
  });
});

describe('cruscotto: periodo e anni scelti', () => {
  it('giorni=7: il periodo è nella risposta (il predefinito è 30); i numeri di clienti e ticket restano a zero', async () => {
    const base = await cruscotto(pool, AMBITO_TOTALE, opz());
    expect(base.clienti.giorni).toBe(30);
    expect(base.ticket.giorni).toBe(30);
    const sette = await cruscotto(pool, AMBITO_TOTALE, opz({ giorni: 7 }));
    expect(sette.clienti.giorni).toBe(7);
    expect(sette.ticket.giorni).toBe(7);
    expect((await cruscotto(pool, AMBITO_TOTALE, opz({ giorni: 90 }))).clienti.giorni).toBe(90);
    expect([sette.clienti.nuovi_30g, sette.ticket.risolti_30g]).toEqual([0, 0]);
  });

  it('anni_confronto: 4 dà 5 serie annuali, il predefinito 3 (corrente + 2); la stima resta coerente', async () => {
    const adesso = new Date('2026-06-15T12:00:00Z');
    await fatturaIl('2022-05-10', 70);
    await fatturaIl('2025-03-10', 500);
    for (const [m, v] of [['01', 100], ['02', 200], ['03', 300], ['04', 400], ['05', 500]] as const) await fatturaIl(`2026-${m}-10`, v);
    const quattro = (await cruscotto(pool, AMBITO_TOTALE, opz({ adesso, anni_confronto: 4 }))).fatturato!;
    expect(quattro.anni.map((a) => a.anno)).toEqual([2022, 2023, 2024, 2025, 2026]);
    expect(quattro.anni[0]!.mesi[4]).toBe(70);
    expect(quattro.anni[3]!.mesi[2]).toBe(500);
    expect(quattro.stima![0]).toBe(400);
    const uno = (await cruscotto(pool, AMBITO_TOTALE, opz({ adesso, anni_confronto: 1 }))).fatturato!;
    expect(uno.anni.map((a) => a.anno)).toEqual([2025, 2026]);
    const predefinito = (await cruscotto(pool, AMBITO_TOTALE, opz({ adesso }))).fatturato!;
    expect(predefinito.anni.map((a) => a.anno)).toEqual([2024, 2025, 2026]);
  });

  it('senza importi i parametri non fanno uscire nulla di economico', async () => {
    await fatturaIl('2026-03-10', 123);
    const c = await cruscotto(pool, SOLO_SERRANDA, opz({ giorni: 7, anni_confronto: 4 }));
    expect(c.fatturato).toBeNull();
    expect(c.da_risolvere.fatturazione).toBeNull();
    expect(c.clienti.giorni).toBe(7);
    expect(JSON.stringify(c)).not.toContain('123');
  });
});

describe('rotta /dashboard/api/oggi', () => {
  const SEGRETO = 's'.repeat(40);
  const URL_BASE = 'https://gestione.example.org';
  const ENV_DASH = {
    KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
    KEYCLOAK_CLIENT_ID: 'gestione',
    KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
    DASHBOARD_SESSION_SECRET: SEGRETO,
    DASHBOARD_URL_BASE: URL_BASE,
  };
  const cookie = (ruoli: string[], business: string[] | null = null) => ({
    cookie: `dash_sess=${firma({ sub: 'u1', nome: 'Utente', email: CHI, ruoli, business, exp: Math.floor(Date.now() / 1000) + 3600 } as never, SEGRETO)}`,
  });

  it('senza sessione 401; con sessione risponde nell\'ambito del ruolo', async () => {
    await scenario();
    const { app } = await costruisci({ pool, cfg: cfgTest(ENV_DASH) });
    const url = '/dashboard/api/oggi';
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);

    const owner = await app.inject({ method: 'GET', url, headers: cookie(['owner']) });
    expect(owner.statusCode).toBe(200);
    expect(owner.json().da_risolvere.fatturazione).not.toBeNull();
    expect(owner.json().da_risolvere.sla_scaduti.n).toBe(0);

    const filtrato = await app.inject({ method: 'GET', url: `${url}?business=900000000001`, headers: cookie(['owner']) });
    expect(filtrato.json().da_risolvere.sla_scaduti.n).toBe(0);
    expect(filtrato.json().per_attivita).toBeNull();

    // assistenza: solo le sue attività e nessun importo, anche se chiede un'attività che non è sua
    const assistenza = await app.inject({ method: 'GET', url: `${url}?business=1201170000006998`, headers: cookie(['assistenza'], ['900000000001']) });
    expect(assistenza.statusCode).toBe(200);
    const j = assistenza.json();
    expect(j.da_risolvere.fatturazione).toBeNull();
    expect(j.fatturato).toBeNull();
    expect(j.da_risolvere.ticket_da_prendere.n).toBe(0);
    expect(j.ticket.aperti).toBe(0);

    const amm = await app.inject({ method: 'GET', url, headers: cookie(['amministrazione'], ['1201170000006998']) });
    expect(amm.json().da_risolvere.fatturazione.da_fatturare.righe.map((x: { ref: string }) => x.ref)).toEqual(['pf-da-fatturare']);
    expect(amm.json().da_risolvere.fatturazione.eventi_non_elaborati).toBeNull();

    expect((await app.inject({ method: 'GET', url: `${url}?business=${'x'.repeat(300)}`, headers: cookie(['owner']) })).statusCode).toBe(400);
    await app.close();
  });

  it('giorni e anni: valori ammessi cambiano la risposta, gli altri danno 400; ambito e importi restano controllati', async () => {
    await scenario();
    const { app } = await costruisci({ pool, cfg: cfgTest(ENV_DASH) });
    const url = '/dashboard/api/oggi';
    const owner = cookie(['owner']);
    const base = await app.inject({ method: 'GET', url, headers: owner });
    expect(base.json().ticket.giorni).toBe(30);
    expect(base.json().clienti.giorni).toBe(30);
    expect(base.json().fatturato.anni).toHaveLength(3);

    const sette = await app.inject({ method: 'GET', url: `${url}?giorni=7&anni=4`, headers: owner });
    expect(sette.statusCode).toBe(200);
    expect(sette.json().ticket.giorni).toBe(7);
    expect(sette.json().clienti.giorni).toBe(7);
    expect(sette.json().fatturato.anni).toHaveLength(5);

    for (const q of ['giorni=8', 'giorni=0', 'giorni=abc', 'giorni=7.5', 'giorni=', 'anni=0', 'anni=5', 'anni=x', 'x=1']) {
      expect((await app.inject({ method: 'GET', url: `${url}?${q}`, headers: owner })).statusCode, q).toBe(400);
    }

    // assistenza: i parametri non allargano né l'ambito né gli importi
    const ass = await app.inject({ method: 'GET', url: `${url}?giorni=90&anni=4&business=1201170000006998`, headers: cookie(['assistenza'], ['900000000001']) });
    expect(ass.statusCode).toBe(200);
    expect(ass.json().fatturato).toBeNull();
    expect(ass.json().da_risolvere.fatturazione).toBeNull();
    expect(ass.json().ticket.giorni).toBe(90);
    expect(ass.json().ticket.aperti).toBe(0);
    expect((await app.inject({ method: 'GET', url: `${url}?giorni=7` })).statusCode).toBe(401);
    await app.close();
  });
});

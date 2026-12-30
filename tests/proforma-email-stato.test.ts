// Segno persistente dell'invio (#219): quali rifiuti sono certi, qual è l'ultima riga, e l'esito che non si riesce a scrivere.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { esitoCerto, scriviEsitoInvio, scriviInvio, ultimoInvio } from '../src/proforma-email-stato.js';
import { admin, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const documento = async () =>
  (await admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, data_riserva, stato, fonte, business, payload, totale) VALUES ('dashboard|pf-x|proforma', 2026, 'proforma', 1, now(), 'creato', 'dashboard', '90158195857', '{}', 10) RETURNING id::text AS id`)).rows[0].id as string;

describe('esito certo o incerto', () => {
  it('certi solo i rifiuti noti di Brevo', () => {
    for (const c of ['dati_non_validi', 'chiave_errata', 'rifiutata', 'troppe_richieste'] as const) expect(esitoCerto(c), c).toBe(true);
    for (const c of ['tempo_scaduto', 'non_raggiungibile', 'servizio_non_disponibile', 'risposta_inattesa'] as const) expect(esitoCerto(c), c).toBe(false);
  });
});

describe('righe dell’invio', () => {
  it('vale l’ultima; lo stato del documento non cambia; un valore sconosciuto vale incerto', async () => {
    const id = await documento();
    expect(await ultimoInvio(pool, id)).toBeUndefined();
    await scriviInvio(pool, id, 'previsto');
    const due = await scriviInvio(pool, id, 'fallita', 'rifiutata');
    expect(await ultimoInvio(pool, id)).toEqual({ id: due, stato: 'fallita', codice: 'rifiutata' });
    const righe = (await admin.query(`SELECT da_stato, a_stato, dettaglio FROM storico WHERE documento_id = $1 ORDER BY id`, [id])).rows;
    expect(righe.map((r) => [r.da_stato, r.a_stato])).toEqual([['creato', 'creato'], ['creato', 'creato']]);
    expect(righe[1].dettaglio).toEqual({ da: 'email', invio: 'fallita', codice: 'rifiutata' });
    await admin.query(`INSERT INTO storico (documento_id, da_stato, a_stato, dettaglio) VALUES ($1, 'creato', 'creato', '{"invio":"boh"}')`, [id]);
    expect((await ultimoInvio(pool, id))!.stato).toBe('incerta');
  });

  it('documento inesistente: errore, niente invio', async () => {
    await expect(scriviInvio(pool, '999999', 'iniziato')).rejects.toThrow();
  });

  it('l’esito che non si scrive si ritenta e poi si rinuncia senza lanciare', async () => {
    let chiamate = 0;
    const errori: object[] = [];
    const rotto = { query: () => { chiamate++; return Promise.reject(new Error('giù')); } };
    expect(await scriviEsitoInvio(rotto as never, '1', 'inviata', undefined, { error: (o) => void errori.push(o) }, 1)).toBeUndefined();
    expect(chiamate).toBe(4);
    expect(errori).toHaveLength(1);
  });
});

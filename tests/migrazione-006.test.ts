// Migrazione 006 (bozza): business, impostazioni, segreti, audit_log, sessioni, pagamenti (nessuna colonna cifrata o di dati personali, #59). La 005 riscritta ha un test a parte qui sotto. Postgres reale (Docker di prova).
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { creaCifratura } from '../src/cifratura.js';
import { riservaTest as riserva } from './helpers.js';
import { admin, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const doc = (ref: string) => ({ ref, tipo: 'fattura' as const, fonte: 'clickup', business: 'x', payload: { cliente: { nome: 'a' }, righe: [{ descrizione: 'r', importo: 1 }] } });
// Valori cifrati VERI, prodotti da src/cifratura.ts con chiavi di prova: il CHECK del DB deve accettare esattamente il suo formato.
const cifr = creaCifratura({ chiavi: new Map([[0, Buffer.alloc(32, 1)], [1, Buffer.alloc(32, 2)], [7, Buffer.alloc(32, 3)]]), attiva: 1 });
const cifr0 = creaCifratura({ chiavi: new Map([[0, Buffer.alloc(32, 1)]]), attiva: 0 });
const CIFRATO = cifr.cifra('valore', 'segreto:k'); // kid 1
const PARTI = CIFRATO.split('.'); // [c1, kid, iv, ct, tag]

/** Esegue SQL come uno dei ruoli del DB di prova (superutente che fa SET LOCAL ROLE), dentro una transazione. */
async function comeRuolo<T>(ruolo: string, f: (q: (sql: string, v?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>): Promise<T> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL ROLE ${ruolo}`);
    return await f((sql, v) => c.query(sql, v));
  } finally {
    await c.query('ROLLBACK').catch(() => undefined);
    c.release();
  }
}

describe('migrazione 006: business (id dello spazio ClickUp, #73)', () => {
  it('nessun seed nella migrazione (le righe arrivano con una migrazione separata); colonne solo di impostazione, nessun nome', async () => {
    const testo = readFileSync(new URL('../migrations/006_impostazioni_business_pagata.sql', import.meta.url), 'utf8');
    expect(testo).not.toMatch(/INSERT\s+INTO\s+business/i);
    const c = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'business' ORDER BY column_name`);
    expect(c.rows.map((x) => x.column_name)).toEqual(['aggiornato_da', 'aggiornato_il', 'colore', 'creato_il', 'id', 'stato']);
  });

  it('CHECK su id e stato; archiviare è consentito, cancellare no', async () => {
    await expect(pool.query(`INSERT INTO business (id) VALUES ('Maiuscole')`)).rejects.toThrow(/check/i);
    await expect(pool.query(`INSERT INTO business (id, stato) VALUES ('900001', 'cancellato')`)).rejects.toThrow(/check/i);
    await pool.query(`INSERT INTO business (id) VALUES ('900001')`);
    await expect(pool.query(`UPDATE business SET stato = 'sospeso' WHERE id = '900001'`)).rejects.toThrow(/check/i);
    await pool.query(`UPDATE business SET stato = 'archiviato', aggiornato_da = 'test' WHERE id = '900001'`);
    await expect(pool.query(`UPDATE business SET id = '900002' WHERE id = '900001'`)).rejects.toThrow(/permission denied/);
    await expect(pool.query('DELETE FROM business')).rejects.toThrow(/permission denied/);
    await admin.query(`DELETE FROM business WHERE id = '900001'`);
  });
});

describe('migrazione 005: nessun dato di persone o aziende nel DB (#59, #74)', () => {
  it('le tabelle CRM e ticket non esistono più', async () => {
    const r = await admin.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
        AND table_name IN ('crm_clienti','crm_contatti','crm_note','crm_attivita','crm_opportunita','crm_viste','crm_sync','ticket','ticket_eventi','ticket_messaggi')`,
    );
    expect(r.rows).toEqual([]);
  });

  it('utenti_dashboard tiene solo sub, ruoli, attività e ultimo accesso (#76)', async () => {
    const c = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'utenti_dashboard' ORDER BY column_name`);
    expect(c.rows.map((x) => x.column_name)).toEqual(['business', 'ruoli', 'sub', 'ultimo_accesso']);
  });

  it('nessuna colonna di dati personali in nessuna tabella (nome, email, telefono, partita IVA, codice fiscale, cliente_*)', async () => {
    const r = await admin.query(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name NOT IN ('segreti', 'segreti_meta') -- i segreti cifrati sono impostazioni dello studio, non dati di terzi (#54.1)
        AND (column_name IN ('email','telefono','partita_iva','codice_fiscale','indirizzo') OR column_name LIKE 'cliente\_%' OR column_name LIKE '%\_cifrat%' OR column_name LIKE '%\_idx')`,
    );
    expect(r.rows).toEqual([]);
  });

  it('SLA di partenza nella migrazione: solo la regola generale "*", nessuna regola di un\'attività', () => {
    const testo = readFileSync(new URL('../migrations/005_sla_risposte_utenti.sql', import.meta.url), 'utf8');
    const seed = testo.match(/INSERT INTO sla_business[\s\S]*?;/)![0];
    expect(seed).toContain(`'*'`);
    expect(seed).not.toMatch(/\.it'/);
  });
});

describe('migrazione 006: impostazioni e segreti', () => {
  it('impostazioni: upsert consentito, DELETE no', async () => {
    await pool.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('tema.prova', '{"a":1}', 't')`);
    await pool.query(`UPDATE impostazioni SET valore = '{"a":2}' WHERE chiave = 'tema.prova'`);
    await expect(pool.query('DELETE FROM impostazioni')).rejects.toThrow(/permission denied/);
  });

  it('segreti: accetta il formato di src/cifratura.ts (anche kid 0), DELETE no, la vista non espone il cifrato', async () => {
    await pool.query(`INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ('k', $1, 1, 't')`, [CIFRATO]);
    await pool.query(`INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ('k0', $1, 0, 't')`, [cifr0.cifra('x', 'segreto:k0')]);
    await pool.query(`INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ('vuoto', $1, 1, 't')`, [cifr.cifra('', 'segreto:vuoto')]); // testo cifrato vuoto
    await pool.query(`UPDATE segreti SET valore_cifrato = $1, kid = 1, impostata_il = now(), impostata_da = 'u' WHERE chiave = 'k'`, [cifr.cifra('nuovo', 'segreto:k')]);
    await expect(pool.query('DELETE FROM segreti')).rejects.toThrow(/permission denied/);
    const m = await pool.query('SELECT * FROM segreti_meta');
    expect(Object.keys(m.rows[0]).sort()).toEqual(['chiave', 'impostata_da', 'impostata_il', 'kid']);
  });

  it('segreti: rifiuta valori in chiaro, con 4 parti, iv o tag di lunghezza sbagliata, kid non canonico o incoerente', async () => {
    const ins = (v: string, kid = 1) => pool.query(`INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ('x', $1, $2, 't')`, [v, kid]);
    await expect(ins('sk_live_in_chiaro')).rejects.toThrow(/check/i);
    await expect(ins(PARTI.slice(0, 4).join('.'))).rejects.toThrow(/check/i); // 4 parti: manca il tag
    await expect(ins([PARTI[0], PARTI[1], PARTI[2]!.slice(1), PARTI[3], PARTI[4]].join('.'))).rejects.toThrow(/check/i); // iv di 15
    await expect(ins([PARTI[0], PARTI[1], PARTI[2], PARTI[3], PARTI[4]!.slice(1)].join('.'))).rejects.toThrow(/check/i); // tag di 21
    await expect(ins([PARTI[0], PARTI[1], PARTI[2], PARTI[3], PARTI[4] + 'A'].join('.'))).rejects.toThrow(/check/i); // tag di 23
    await expect(ins(['c1', '01', PARTI[2], PARTI[3], PARTI[4]].join('.'), 1)).rejects.toThrow(/check/i); // kid con zero iniziale
    await expect(ins(['c2', PARTI[1], PARTI[2], PARTI[3], PARTI[4]].join('.'))).rejects.toThrow(/check/i); // versione sconosciuta
    await expect(ins(CIFRATO, 2)).rejects.toThrow(/check/i); // kid della colonna diverso da quello nel testo
    await expect(pool.query(`INSERT INTO segreti (chiave, valore_cifrato, impostata_da) VALUES ('x', $1, 't')`, [CIFRATO])).rejects.toThrow(/not-null|null value/i); // kid obbligatorio
  });

  it('segreti: un UPDATE con kid incoerente col testo cifrato è rifiutato', async () => {
    await pool.query(`INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ('k', $1, 1, 't')`, [CIFRATO]);
    await expect(pool.query(`UPDATE segreti SET kid = 2 WHERE chiave = 'k'`)).rejects.toThrow(/check/i);
    await expect(pool.query(`UPDATE segreti SET valore_cifrato = $1 WHERE chiave = 'k'`, [cifr.cifra('y', 'segreto:k').replace('c1.1.', 'c1.7.')])).rejects.toThrow(/check/i);
    await pool.query(`UPDATE segreti SET valore_cifrato = $1, kid = 0 WHERE chiave = 'k'`, [cifr0.cifra('y', 'segreto:k')]); // coerente: ok
  });
});

describe('migrazione 006: audit_log', () => {
  it('append-only: INSERT sì, UPDATE e DELETE rifiutati (anche per il superutente), TRUNCATE rifiutato', async () => {
    await pool.query(`INSERT INTO audit_log (chi, ruolo, azione, oggetto, dettagli, rete) VALUES ('sub1', 'owner', 'impostazione.modificata', 'tema', '{"da":"a"}', '10.1.2.0/24')`);
    await pool.query(`INSERT INTO audit_log (chi, azione, rete) VALUES ('sub1', 'accesso.ok', '2001:db8:1::/48')`);
    await expect(pool.query(`UPDATE audit_log SET azione = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(pool.query('DELETE FROM audit_log')).rejects.toThrow(/permission denied/);
    await expect(pool.query('TRUNCATE audit_log')).rejects.toThrow(/permission denied/);
    await expect(admin.query(`UPDATE audit_log SET azione = 'x'`)).rejects.toThrow(/operazione non consentita/);
    await expect(admin.query('DELETE FROM audit_log')).rejects.toThrow(/operazione non consentita/);
    await expect(admin.query('TRUNCATE audit_log')).rejects.toThrow(/operazione non consentita/);
    const n = await pool.query('SELECT count(*)::int AS n FROM audit_log');
    expect(n.rows[0].n).toBe(2);
  });

  it('retention (dalla 011): DELETE solo di righe oltre 30 giorni ed esportate, e solo da parte dell\'owner della tabella', async () => {
    await admin.query(`INSERT INTO audit_log (chi, azione, quando) VALUES ('vecchio', 'a', now() - interval '40 days'), ('recente', 'a', now() - interval '10 days')`);
    // Dalla 011 (applicata al DB di prova) si cancellano solo le righe già esportate: qui l'export le copre entrambe.
    // Il cursore si accetta solo sotto lo xmin del cluster: un processo interno può trattenerlo per un istante, quindi si attende.
    for (let i = 0; ; i++) {
      try {
        const u = await admin.query(
          `UPDATE export_cursore e SET sequenza = 1, ultimo_hash = repeat('a', 64), cursore_txid = a.txid, cursore_id = a.id
             FROM (SELECT txid, id FROM audit_log ORDER BY txid DESC, id DESC LIMIT 1) a WHERE e.flusso = 'operazioni'`,
        );
        expect(u.rowCount).toBe(1);
        break;
      } catch (e) {
        if (i >= 100 || !/oltre le transazioni concluse/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // superutente (non proprietario): bloccato anche sulla riga vecchia
    await expect(admin.query(`DELETE FROM audit_log WHERE chi = 'vecchio'`)).rejects.toThrow(/operazione non consentita/);
    // owner: la riga recente è protetta, la vecchia no
    await comeRuolo('fatturazione', async (q) => {
      await expect(q(`DELETE FROM audit_log WHERE chi = 'recente'`)).rejects.toThrow(/operazione non consentita/);
    });
    await comeRuolo('fatturazione', async (q) => {
      await q(`DELETE FROM audit_log WHERE chi = 'vecchio'`);
      // l'UPDATE resta vietato anche all'owner, e il TRUNCATE pure
      await expect(q(`UPDATE audit_log SET azione = 'x'`)).rejects.toThrow(/operazione non consentita/);
    });
    await comeRuolo('fatturazione', async (q) => {
      await expect(q('TRUNCATE audit_log')).rejects.toThrow(/operazione non consentita/);
    });
    // comeRuolo annulla sempre la transazione: tutte le righe sono ancora lì
    const r = await admin.query('SELECT chi FROM audit_log ORDER BY chi');
    expect(r.rows.map((x) => x.chi)).toEqual(['recente', 'vecchio']);
    // e questa volta il DELETE dell'owner si conferma davvero
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE fatturazione');
      const d = await c.query(`DELETE FROM audit_log WHERE quando < now() - interval '30 days'`);
      expect(d.rowCount).toBe(1);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const dopo = await admin.query('SELECT chi FROM audit_log');
    expect(dopo.rows.map((x) => x.chi)).toEqual(['recente']);
  });

  it('colonne: fatturazione_app non può scrivere quando né id (nessuna riga retrodatata), le altre sì', async () => {
    await expect(pool.query(`INSERT INTO audit_log (chi, azione, quando) VALUES ('a', 'b', now() - interval '2 years')`)).rejects.toThrow(/permission denied/);
    await expect(pool.query(`INSERT INTO audit_log (id, chi, azione) VALUES (999, 'a', 'b')`)).rejects.toThrow(/permission denied/);
    await pool.query(`INSERT INTO audit_log (chi, ruolo, azione, oggetto, business, dettagli, rete) VALUES ('a', 'owner', 'b', 'o', '1201170000006998', '{}', NULL)`);
    const r = await pool.query('SELECT chi FROM audit_log');
    expect(r.rows).toHaveLength(1);
  });

  it('rete: solo /24 (IPv4) e /48 (IPv6), anche su sessioni; /25, /32, /64 e /16 rifiutati', async () => {
    const audit = (rete: string) => pool.query(`INSERT INTO audit_log (chi, azione, rete) VALUES ('s', 'a', $1)`, [rete]);
    for (const r of ['10.1.2.3', '10.1.2.128/25', '10.1.0.0/16', '10.1.2.0/23', '2001:db8:1:2::/64', '2001:db8::/32', '2001:db8:1:2::1']) {
      await expect(audit(r), `audit_log ${r}`).rejects.toThrow(/check|has bits set/i);
    }
    await audit('192.0.2.0/24');
    await audit('2001:db8:1::/48');
    let n = 0;
    const sess = (rete: string) =>
      pool.query(`INSERT INTO sessioni (id_hash, sub, scade_il, rete) VALUES ($1, 's', now() + interval '1 hour', $2)`, [`h${n++}`.padEnd(43, 'x'), rete]);
    for (const r of ['10.1.2.3', '10.1.2.128/25', '2001:db8:1:2::/64', '2001:db8::/32']) {
      await expect(sess(r), `sessioni ${r}`).rejects.toThrow(/check|has bits set/i);
    }
    await sess('192.0.2.0/24');
    await sess('2001:db8:1::/48');
  });
});

describe('migrazione 006: sessioni', () => {
  it('unica tabella con DELETE; scade_il non si allunga', async () => {
    const h = 'a'.repeat(43);
    await pool.query(`INSERT INTO sessioni (id_hash, sub, scade_il, amr, ruoli) VALUES ($1, 's', now() + interval '8 hours', '{otp}', '{owner}')`, [h]);
    await pool.query(`UPDATE sessioni SET ultimo_uso = now(), revocata_il = now() WHERE id_hash = $1`, [h]);
    await expect(pool.query(`UPDATE sessioni SET scade_il = now() + interval '30 days'`)).rejects.toThrow(/permission denied/);
    await pool.query('DELETE FROM sessioni WHERE scade_il < now() OR revocata_il IS NOT NULL');
    const n = await pool.query('SELECT count(*)::int AS n FROM sessioni');
    expect(n.rows[0].n).toBe(0);
  });
});

describe('migrazione 006: pagamenti', () => {
  it('fatturazione_app aggiorna le colonne di pagamento; i trigger esistenti non bloccano', async () => {
    const d = await riserva(pool, doc('p1|fattura|unica'));
    await pool.query(`UPDATE documenti SET data_pagamento = '2026-12-01', scadenza = '2026-12-31', metodo_pagamento = 'bonifico', pagato_registrato_da = 'sub1' WHERE id = $1`, [d.id]);
    const r = await pool.query('SELECT data_pagamento::text AS dp, metodo_pagamento FROM documenti WHERE id = $1', [d.id]);
    expect(r.rows[0]).toEqual({ dp: '2026-12-01', metodo_pagamento: 'bonifico' });
    await expect(pool.query(`UPDATE documenti SET metodo_pagamento = 'assegno' WHERE id = $1`, [d.id])).rejects.toThrow(/check/i);
  });

  it('documenti: nessuna colonna di numerazione o identità è modificabile dall\'app', async () => {
    await riserva(pool, doc('p1|fattura|unica'));
    const vietate: [string, string][] = [
      ['id', '999'],
      ['ref', `'x'`],
      ['anno', '2000'],
      ['tipo', `'proforma'`],
      ['numero', '99'],
      ['fonte', `'x'`],
      ['payload', `'{}'::jsonb`],
    ];
    for (const [col, val] of vietate) {
      await expect(pool.query(`UPDATE documenti SET ${col} = ${val}`), col).rejects.toThrow(/permission denied/);
    }
    await expect(pool.query('TRUNCATE documenti')).rejects.toThrow(/permission denied/);
  });

  it('documenti: le colonne con UPDATE per fatturazione_app sono esattamente quelle attese (information_schema.column_privileges)', async () => {
    const r = await admin.query(
      `SELECT column_name FROM information_schema.column_privileges
       WHERE grantee = 'fatturazione_app' AND table_schema = 'public' AND table_name = 'documenti' AND privilege_type = 'UPDATE'
       ORDER BY column_name`,
    );
    // `business` arriva con la 012 (#191), `totale` e `data_riserva` con la 013 (#207).
    expect(r.rows.map((x) => x.column_name)).toEqual(['business', 'clickup_task_id', 'data_pagamento', 'data_riserva', 'metodo_pagamento', 'note_annullo', 'pagato_registrato_da', 'scadenza', 'stato', 'totale']);
  });

  it('pagamenti: riferimento esterno unico, importo positivo, metodo con CHECK, DELETE e UPDATE no', async () => {
    const d = await riserva(pool, doc('p1|fattura|unica'));
    const ins = (rif: string | null, metodo = 'stripe', importo = 10) =>
      pool.query(`INSERT INTO pagamenti (documento_id, importo, data, metodo, riferimento_esterno, registrato_da) VALUES ($1, $2, '2026-12-01', $3, $4, 'servizio:stripe')`, [d.id, importo, metodo, rif]);
    await ins('stripe:pi_1');
    await expect(ins('stripe:pi_1')).rejects.toThrow(/duplicate key|unique/i);
    await ins(null, 'contanti');
    await ins(null, 'contanti'); // i pagamenti manuali senza riferimento sono ammessi
    await expect(ins('x', 'assegno')).rejects.toThrow(/check/i);
    await expect(ins('y', 'stripe', 0)).rejects.toThrow(/check/i);
    await expect(pool.query('DELETE FROM pagamenti')).rejects.toThrow(/permission denied/);
    await expect(pool.query('UPDATE pagamenti SET importo = 1')).rejects.toThrow(/permission denied/);
  });
});

describe('migrazione 006: privilegi dell\'app', () => {
  it('DELETE concesso solo su sessioni (e, dalla 008, su avvisi: limitato dal trigger alle righe oltre 90 giorni)', async () => {
    const r = await admin.query(
      `SELECT table_name FROM information_schema.role_table_grants
       WHERE grantee = 'fatturazione_app' AND privilege_type = 'DELETE' AND table_schema = 'public'`,
    );
    expect(r.rows.map((x) => x.table_name).sort()).toEqual(['avvisi', 'sessioni']);
  });

  it('nessun TRUNCATE per l\'app, su nessuna tabella', async () => {
    const r = await admin.query(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND has_table_privilege('fatturazione_app', c.oid, 'TRUNCATE')`,
    );
    expect(r.rows).toEqual([]);
    for (const t of ['business', 'impostazioni', 'segreti', 'audit_log', 'sessioni', 'pagamenti']) {
      await expect(pool.query(`TRUNCATE ${t}`), t).rejects.toThrow(/permission denied/);
    }
  });
});

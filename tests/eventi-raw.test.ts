// #85: nel DB dell'evento resta solo l'id. Il contenuto (raw) si svuota a ogni esito definitivo, nella stessa istruzione che segna l'evento elaborato,
// e riprendi svuota gli eventi già elaborati o usciti dalla finestra di ripresa. Un evento in riprova tiene il contenuto finché è in finestra.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { GIORNI_FINESTRA_EVENTI, Rifiuto, creaEventi, type Elaboratore } from '../src/eventi.js';
import { admin, logMuto, notificheFinte, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const SEGRETO = { cliente: 'Mario Rossi', email: 'mario@example.com' };
const raw = async (id: string) => (await admin.query(`SELECT raw, elaborato FROM eventi_ricevuti WHERE id = $1`, [id])).rows[0] as { raw: unknown; elaborato: boolean };

function eventiCon(elaboratori: Record<string, Elaboratore>, bloccato = false) {
  const notif = notificheFinte();
  return { notif, ev: creaEventi(pool, logMuto, notif, elaboratori, () => bloccato) };
}

describe('contenuto degli eventi svuotato (#85)', () => {
  it('esito fatto: elaborato e raw vuoto nella stessa istruzione', async () => {
    const { ev } = eventiCon({ prova: async () => 'fatto' });
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    expect((await raw(id)).raw).toEqual(SEGRETO); // finché non si elabora il contenuto c'è
    expect(await ev.elabora(id)).toBe('fatto');
    expect(await raw(id)).toEqual({ raw: {}, elaborato: true });
  });

  it('esito riprova: resta in coda col contenuto (serve al giro dopo)', async () => {
    const { ev } = eventiCon({ prova: async () => 'riprova' });
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    expect(await ev.elabora(id)).toBe('riprova');
    expect(await raw(id)).toEqual({ raw: SEGRETO, elaborato: false });
  });

  it('errore generico: resta in riprova col contenuto', async () => {
    const { ev } = eventiCon({ prova: async () => { throw new Error('rete'); } });
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    expect(await ev.elabora(id)).toBe('riprova');
    expect((await raw(id)).raw).toEqual(SEGRETO);
  });

  it('rifiuto (fail closed): avvisa e resta in riprova; il contenuto esce solo a fine finestra', async () => {
    const { ev, notif } = eventiCon({ prova: async () => { throw new Rifiuto('dati_mancanti'); } });
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    expect(await ev.elabora(id)).toBe('riprova');
    expect(notif.lista.map((a) => a.codice)).toContain('dati_mancanti');
    expect((await raw(id)).raw).toEqual(SEGRETO);
  });

  it('modalità bloccata: nessuna elaborazione, il contenuto resta', async () => {
    const { ev } = eventiCon({ prova: async () => 'fatto' }, true);
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    expect(await ev.elabora(id)).toBe('riprova');
    expect((await raw(id)).raw).toEqual(SEGRETO);
  });

  it('fonte senza elaboratore: non è definitivo, avviso e l evento resta non elaborato col contenuto; riprendi lo svuota oltre la finestra', async () => {
    const { ev, notif } = eventiCon({});
    const id = (await ev.registra('sconosciuta', 'e1', SEGRETO))!;
    expect(await ev.elabora(id)).toBe('riprova');
    expect(notif.lista.map((a) => a.codice)).toContain('fonte_senza_elaboratore');
    expect(await raw(id)).toEqual({ raw: SEGRETO, elaborato: false });
    await ev.riprendi(); // ancora in finestra: resta
    expect(await raw(id)).toEqual({ raw: SEGRETO, elaborato: false });
    await admin.query(`UPDATE eventi_ricevuti SET ricevuto_il = now() - make_interval(days => $2) WHERE id = $1`, [id, GIORNI_FINESTRA_EVENTI + 1]);
    await ev.riprendi();
    expect(await raw(id)).toEqual({ raw: {}, elaborato: false });
  });

  it('evento già elaborato ma col contenuto ancora dentro: elabora lo svuota senza rielaborare', async () => {
    let chiamate = 0;
    const { ev } = eventiCon({ prova: async () => { chiamate++; return 'fatto'; } });
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    await admin.query(`UPDATE eventi_ricevuti SET elaborato = true WHERE id = $1`, [id]);
    expect(await ev.elabora(id)).toBe('fatto');
    expect(chiamate).toBe(0);
    expect(await raw(id)).toEqual({ raw: {}, elaborato: true });
  });

  it('riprendi: svuota gli elaborati col contenuto, elabora quelli in finestra e svuota quelli fuori finestra', async () => {
    const { ev } = eventiCon({ prova: async () => 'fatto' });
    const vecchio = (await ev.registra('prova', 'vecchio', SEGRETO))!;
    const elaborato = (await ev.registra('prova', 'elaborato', SEGRETO))!;
    const recente = (await ev.registra('prova', 'recente', SEGRETO))!;
    await admin.query(`UPDATE eventi_ricevuti SET ricevuto_il = now() - make_interval(days => $2) WHERE id = $1`, [vecchio, GIORNI_FINESTRA_EVENTI + 1]);
    await admin.query(`UPDATE eventi_ricevuti SET elaborato = true WHERE id = $1`, [elaborato]);

    expect(await ev.riprendi()).toBe(1); // solo il recente
    expect(await raw(recente)).toEqual({ raw: {}, elaborato: true });
    expect(await raw(elaborato)).toEqual({ raw: {}, elaborato: true });
    expect(await raw(vecchio)).toEqual({ raw: {}, elaborato: false }); // fuori finestra: non si ritenta più e il contenuto esce
  });

  it('riprendi: un evento in riprova ancora in finestra tiene il contenuto', async () => {
    const { ev } = eventiCon({ prova: async () => 'riprova' });
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    expect(await ev.riprendi()).toBe(0);
    expect(await raw(id)).toEqual({ raw: SEGRETO, elaborato: false });
  });

  it('il dedupe resta: lo stesso evento_id non si registra due volte, anche dopo lo svuotamento', async () => {
    const { ev } = eventiCon({ prova: async () => 'fatto' });
    const id = (await ev.registra('prova', 'e1', SEGRETO))!;
    await ev.elabora(id);
    expect(await ev.registra('prova', 'e1', SEGRETO)).toBeNull();
  });
});

// API del portale: centro avvisi (#101, #102). Solo owner (permesso `avvisi`). Registrata da registraOperativo (src/dashboard-api.ts).
// Elenco con filtri (gravità, letti/non letti) e paginazione, conteggio per la campanella, segna letto (uno o tutti) con CSRF e registro senza valori.
// Gli avvisi non contengono dati personali (#59): testi costruiti dal codice. Senza la migrazione 008 (42P01) il conteggio è zero e le altre rotte rispondono 503.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, idNum, obj, type Guardie } from './api-comune.js';
import { ErroreRichiesta } from './api-crm.js';
import { ErroreCrm } from './crm-ops.js';
import { scriviAudit } from './audit.js';
import { GRAVITA, type Gravita } from './avvisi-catalogo.js';
import { conteggioAvvisi, elencoAvvisi, migrazione008Mancante, segnaLetto, segnaTuttiLetti, type StatoLetto } from './avvisi.js';
import { inTransazione } from './db.js';

const P = '/dashboard/api/avvisi';
export const MESSAGGIO_008 = 'Gli avvisi non sono ancora disponibili: la migrazione 008 non è stata applicata.';
const STATI: readonly StatoLetto[] = ['tutti', 'non_letti', 'letti'];

/** Un parametro ripetuto (?x=1&x=2) arriva come array: 400, mai 500. */
const unico = (v: unknown, nome: string): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new ErroreRichiesta(`${nome} non valido (parametro ripetuto)`);
  return v;
};
const intero = (v: unknown, nome: string): number | undefined => {
  const s = unico(v, nome);
  if (s === undefined || s === '') return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0) throw new ErroreRichiesta(`${nome} non valido`);
  return n;
};

export function registraAvvisi(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const { pool } = deps;
  const { lettura, scrittura } = guardie;
  const accesso = (req: FastifyRequest) => consenti(ctx(req).p.avvisi, 'vedere gli avvisi');
  /** La 008 manca: 503 con un messaggio chiaro, mai 500. */
  const senza008 = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (migrazione008Mancante(e)) throw new ErroreCrm(503, MESSAGGIO_008, { codice: 'migrazione_008_mancante' });
      throw e;
    }
  };

  app.get<{ Querystring: Record<string, unknown> }>(P, { preHandler: lettura }, async (req) => {
    accesso(req);
    const q = req.query;
    const g = unico(q.gravita, 'gravita');
    const gravita = g ? g.split(',').map((x) => x.trim()).filter(Boolean) : undefined;
    for (const x of gravita ?? []) if (!(GRAVITA as readonly string[]).includes(x)) throw new ErroreRichiesta(`gravita non valida: ${x} (critico, errore, normale)`);
    const stato = unico(q.stato, 'stato') ?? 'tutti';
    if (!(STATI as readonly string[]).includes(stato)) throw new ErroreRichiesta('stato non valido (tutti, non_letti, letti)');
    return senza008(() => elencoAvvisi(pool, { gravita: gravita as Gravita[] | undefined, stato: stato as StatoLetto, limite: intero(q.limite, 'limite'), offset: intero(q.offset, 'offset') }));
  });

  // Conteggio per la campanella: chiamato ogni minuto. Senza la 008 è zero (nessun errore ogni minuto nel browser).
  app.get(`${P}/conteggio`, { preHandler: lettura }, async (req) => {
    accesso(req);
    try {
      return { ...(await conteggioAvvisi(pool)), disponibile: true };
    } catch (e) {
      if (migrazione008Mancante(e)) return { non_letti: 0, critici: 0, disponibile: false };
      throw e;
    }
  });

  // Segna letti tutti i non letti: il percorso fisso `letti` viene prima di `:id/letto` solo per chiarezza (i due non si sovrappongono).
  // Corpo facoltativo: { fino_a_id } = l'id massimo che la lista mostrata conosceva (id_massimo dell'elenco); senza, tutti i non letti.
  app.post<{ Body: { fino_a_id?: number } | undefined }>(`${P}/letti`, { preHandler: scrittura, schema: { body: obj({ fino_a_id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } }) } }, async (req) => {
    accesso(req);
    const c = ctx(req);
    const fino = req.body?.fino_a_id;
    const aggiornati = await senza008(() =>
      inTransazione(pool, async (db) => {
        const n = await segnaTuttiLetti(db, c.s.sub, fino);
        await scriviAudit(db, { chi: c.s.sub, ruolo: c.s.ruoli.join(','), azione: 'avvisi.letti', dettagli: { aggiornati: n, ...(fino !== undefined ? { fino_a_id: fino } : {}) }, rete: req.ip });
        return n;
      }),
    );
    return { aggiornati };
  });

  app.post<{ Params: { id: string } }>(`${P}/:id/letto`, { preHandler: scrittura, schema: { params: obj({ id: { type: 'string', pattern: '^[0-9]{1,15}$' } }, ['id']) } }, async (req) => {
    accesso(req);
    const c = ctx(req);
    const id = idNum(req.params.id);
    const aggiornati = await senza008(() =>
      inTransazione(pool, async (db) => {
        const n = await segnaLetto(db, id, c.s.sub);
        if (n === null) throw new ErroreCrm(404, 'avviso non trovato');
        if (n > 0) await scriviAudit(db, { chi: c.s.sub, ruolo: c.s.ruoli.join(','), azione: 'avviso.letto', oggetto: String(id), dettagli: {}, rete: req.ip });
        return n;
      }),
    );
    return { aggiornati };
  });
}

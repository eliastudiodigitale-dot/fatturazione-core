// API del portale: sezione ticket. Registrato da registraOperativo (src/dashboard-api.ts).
// Le rotte nuove stanno sotto /dashboard/api; ogni scrittura usa guardie.scrittura (sessione + CSRF) e controlla i permessi con consenti(ctx(req).p.<permesso>, ...).
import type { FastifyInstance } from 'fastify';
import { ErroreRichiesta } from './api-crm.js';
import { businessSchema, consenti, ctx, obj, testoOVuoto, type Guardie } from './api-comune.js';
import { scriviAudit } from './audit.js';
import type { DepsOperativo } from './dashboard-api.js';
import { kpiAssegnatari } from './kpi.js';
import { PRIORITA, STATI_TICKET, ErroreTicket, ticketPerRef, type ModificaTicket } from './ticket.js';
import { modifica, type DepsOps } from './ticket-ops.js';

/** Quanti ticket si modificano in una sola richiesta. */
export const MAX_BULK = 200;
/** Chiamate ai backend in parallelo: poche, per non martellare il backend di un business. */
const PARALLELE = 4;
const GIORNI_KPI = ['7', '30', '90'];

export const AZIONI_BULK = ['assegna', 'stato', 'priorita'] as const;
type AzioneBulk = (typeof AZIONI_BULK)[number];

export interface EsitoBulk {
  ref: string;
  ok: boolean;
  /** Il ticket aveva già il valore chiesto: nessuna modifica (e nessuna chiamata al backend). */
  invariato?: boolean;
  codice?: number;
  errore?: string;
}

/** Valida valore e azione e li traduce nella modifica da applicare a ogni ticket. */
function modificaBulk(azione: AzioneBulk, valore: string): ModificaTicket {
  if (azione === 'assegna') return { assegnato_a: valore.trim() };
  if (azione === 'stato') {
    if (!(STATI_TICKET as readonly string[]).includes(valore)) throw new ErroreRichiesta(`stato non valido: ${valore}`);
    return { stato: valore as ModificaTicket['stato'] };
  }
  if (!(PRIORITA as readonly string[]).includes(valore)) throw new ErroreRichiesta(`priorita non valida: ${valore}`);
  return { priorita: valore as ModificaTicket['priorita'] };
}

/** Esegue `f` su ogni elemento con al massimo `n` esecuzioni insieme; i risultati restano nell'ordine di partenza. */
async function conParallelismo<T, R>(voci: T[], n: number, f: (v: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(voci.length);
  let i = 0;
  const lavoratore = async () => {
    while (i < voci.length) {
      const k = i++;
      out[k] = await f(voci[k]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, voci.length) }, lavoratore));
  return out;
}

export function registraTicketOps(app: FastifyInstance, d: DepsOperativo, guardie: Guardie): void {
  const ops: DepsOps = { pool: d.pool, cfg: d.cfg, sla: d.sla, backends: d.backends, notif: d.notif };
  const P = '/dashboard/api';

  // ------------------------------------------------------------ azioni su più ticket
  // Come PATCH /ticket/:ref ma su un elenco: per ogni ticket prima il backend del business (se il ticket vive lì), poi la copia (ticket-ops.modifica).
  // Un errore su un ticket non ferma gli altri: la risposta dà l'esito di ciascuno. Il 200 non vuol dire "tutto riuscito": si guarda `falliti`.
  app.post<{ Body: { refs: string[]; azione: AzioneBulk; valore: string } }>(
    `${P}/ticket/bulk`,
    {
      preHandler: guardie.scrittura,
      schema: {
        body: obj(
          {
            refs: { type: 'array', minItems: 1, maxItems: MAX_BULK, items: { type: 'string', minLength: 1, maxLength: 200 } },
            azione: { type: 'string', enum: [...AZIONI_BULK] },
            // "assegna" con valore vuoto toglie l'assegnatario.
            valore: testoOVuoto(200),
          },
          ['refs', 'azione', 'valore'],
        ),
      },
    },
    async (req) => {
      const { ambito, p, chi } = ctx(req);
      consenti(p.ticketScrive, 'modificare i ticket');
      const mod = modificaBulk(req.body.azione, req.body.valore);
      const refs = [...new Set(req.body.refs)];
      const esiti = await conParallelismo(refs, PARALLELE, async (ref): Promise<EsitoBulk> => {
        try {
          const t = await ticketPerRef(d.pool, ref);
          if (!t) throw new ErroreTicket(404, 'ticket non trovato');
          // Attività non visibile: stessa risposta di un ticket che non esiste (come il PATCH singolo), così non si rivela che c'è.
          if (ambito.business !== null && !ambito.business.includes(t.business)) throw new ErroreTicket(404, 'ticket non trovato');
          const uguale =
            (mod.stato !== undefined && mod.stato === t.stato) ||
            (mod.priorita !== undefined && mod.priorita === t.priorita) ||
            (mod.assegnato_a !== undefined && (mod.assegnato_a === '' ? null : mod.assegnato_a) === t.assegnato_a);
          if (uguale) return { ref, ok: true, invariato: true };
          await modifica(ops, ref, mod, chi);
          return { ref, ok: true };
        } catch (e) {
          if (e instanceof ErroreTicket) return { ref, ok: false, codice: e.codice, errore: e.message };
          req.log.error({ err: { message: (e as Error).message } }, 'bulk ticket: errore inatteso');
          return { ref, ok: false, codice: 500, errore: 'errore interno' };
        }
      });
      const riusciti = esiti.filter((e) => e.ok).length;
      // Una riga di registro per richiesta: azione, valore e conteggi, senza l'elenco dei ref.
      try {
        const { s } = ctx(req);
        await scriviAudit(d.pool, {
          chi: s.sub,
          ruolo: s.ruoli.join(','),
          azione: 'ticket.bulk',
          rete: req.ip,
          // Per "assegna" non si scrive la persona (email o nome): solo se è stato assegnato o tolto l'assegnatario.
          dettagli: { azione: req.body.azione, valore: req.body.azione === 'assegna' ? (mod.assegnato_a ? 'assegnato' : 'rimosso') : req.body.valore, riusciti, falliti: esiti.length - riusciti },
        });
      } catch (e) {
        // Le modifiche sono già fatte (anche sui backend): non si nasconde l'esito, ma l'errore resta nei log.
        req.log.error({ err: { message: (e as Error).message } }, 'bulk ticket: audit non scritto');
      }
      return { azione: req.body.azione, valore: req.body.valore, totale: esiti.length, riusciti, falliti: esiti.length - riusciti, esiti };
    },
  );

  // ------------------------------------------------------------ KPI per assegnatario
  app.get<{ Querystring: { giorni?: string; business?: string } }>(
    `${P}/kpi/assegnatari`,
    { preHandler: guardie.lettura, schema: { querystring: obj({ giorni: { type: 'string', maxLength: 4 }, business: { type: 'string', maxLength: 400 } }) } },
    async (req) => {
      const giorni = req.query.giorni ?? '30';
      if (!GIORNI_KPI.includes(giorni)) throw new ErroreRichiesta('giorni non valido (7, 30 o 90)');
      const business = req.query.business
        ?.split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 20);
      for (const b of business ?? []) if (!new RegExp(businessSchema.pattern).test(b)) throw new ErroreRichiesta(`business non valido: ${b}`);
      const a = new Date();
      const da = new Date(a.getTime() - Number(giorni) * 86_400_000);
      const r = await kpiAssegnatari(d.pool, ctx(req).ambito, { business: business?.length ? business : undefined, da, a });
      return { giorni: Number(giorni), da: da.toISOString(), a: a.toISOString(), ...r };
    },
  );
}

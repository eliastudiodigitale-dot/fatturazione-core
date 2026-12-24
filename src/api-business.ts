// API del portale: Impostazioni > Business, Utenti e Registro attività (#54.4, #54.5, #58 D10, D14, D15). Solo owner.
// Registrata da registraOperativo (src/dashboard-api.ts). Le scritture richiedono sessione + CSRF, il permesso `impostazioniBusiness`
// e un accesso recente (15 minuti, #58 D11); ogni scrittura finisce nel registro nella stessa transazione.
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, type Guardie } from './api-comune.js';
import { ErroreRichiesta, mezzanotteRoma } from './api-crm.js';
import { nomiVisibiliAttivita, SPAZIO_PIVA, spaziDisponibili } from './business-clickup.js';
import { configurazioneAttivita } from './business-configurazione.js';
import { clickUpNonDisponibile, ErroreClickUpNonDisponibile } from './clickup-cache.js';
import { ErroreClickUp } from './clickup.js';
import { elencoAudit, scriviAudit, type FiltroAudit } from './audit.js';
import { avvisiCollegati, cambiaStatoBusiness, creaBusiness, dettaglioBusiness, elencoBusiness, ID_BUSINESS, modificaBusiness, PALETTE_BUSINESS, type StatoBusiness } from './business.js';
import { richiediAccessoRecente } from './dashboard-auth.js';
import { inTransazione } from './db.js';
import { ErroreCrm, inCsv } from './crm-ops.js';
import { DA_VERIFICARE } from './sql.js';

type Q = Record<string, string | undefined>;
const MINUTI_ACCESSO_RECENTE = 15;
/** Righe massime di un'esportazione del registro. */
const MAX_CSV = 5000;
/** Impostazione (non segreta, tabella `impostazioni`) con l'indirizzo della console Keycloak: non è mai inventato, se manca il portale mostra solo il testo. */
export const CHIAVE_URL_KEYCLOAK = 'utenti.keycloak_url';

const schemaId = { type: 'string', pattern: ID_BUSINESS.source };
const schemaColore = { anyOf: [{ type: 'string', enum: [...PALETTE_BUSINESS] }, { type: 'null' }] };
const paramsId = obj({ id: schemaId }, ['id']);

/**
 * Solo un vero guasto di ClickUp (rete, 5xx, 429, coda piena) autorizza il ripiego sull'id a mano. Un rifiuto 4xx (401, 403, token revocato, richiesta sbagliata)
 * è un problema di configurazione: sale come 502 e non si scrive nulla (#4). Ogni altro errore (bug) sale com'è.
 */
function soloGuasto(e: unknown): void {
  if (clickUpNonDisponibile(e)) return;
  if (e instanceof ErroreClickUp) throw new ErroreClickUpNonDisponibile();
  throw e;
}

/** Un parametro ripetuto (?x=1&x=2) arriva come array: 400, mai 500. */
const unico = (v: unknown, nome: string): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new ErroreRichiesta(`${nome} non valido (parametro ripetuto)`);
  return v;
};
const giorno = (v: unknown, nome: string, fine = false): string | undefined => {
  const s = unico(v, nome);
  if (!s) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ErroreRichiesta(`${nome} non valida (AAAA-MM-GG)`);
  const d = mezzanotteRoma(s);
  if (Number.isNaN(d.getTime())) throw new ErroreRichiesta(`${nome} non valida (AAAA-MM-GG)`);
  // "a" è inclusiva: arriva alla mezzanotte seguente.
  return (fine ? mezzanotteRoma(new Date(d.getTime() + 36 * 3600_000).toISOString().slice(0, 10)) : d).toISOString();
};
const corto = (s: unknown, nome: string, max = 200): string | undefined => {
  const v = unico(s, nome)?.trim();
  if (!v) return undefined;
  if (v.length > max) throw new ErroreRichiesta(`${nome} troppo lungo`);
  return v;
};
const numeroQ = (v: unknown, nome: string): number | undefined => {
  const s = unico(v, nome);
  if (s === undefined || s === '') return undefined;
  const n = Number(s);
  if (!Number.isInteger(n)) throw new ErroreRichiesta(`${nome} non valido`);
  return n;
};
const filtroAudit = (q: Q): FiltroAudit => ({
  chi: corto(q.chi, 'chi'),
  azione: corto(q.azione, 'azione', 100),
  oggetto: corto(q.oggetto, 'oggetto'),
  business: corto(q.business, 'business', 64),
  da: giorno(q.da, 'da'),
  a: giorno(q.a, 'a', true),
  limite: numeroQ(q.limite, 'limite'),
  offset: numeroQ(q.offset, 'offset'),
});

/** Deadlock (40P01) o errore di serializzazione (40001) tra richieste concorrenti: 409, mai 500. */
const conflitti = async <T>(f: () => Promise<T>): Promise<T> => {
  try {
    return await f();
  } catch (e) {
    const c = (e as { code?: string }).code;
    if (c === '40P01' || c === '40001') throw new ErroreCrm(409, 'un\u2019altra modifica è in corso: riprova tra un istante');
    throw e;
  }
};

export function registraBusiness(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const { pool } = deps;
  const P = '/dashboard/api/impostazioni';
  const { lettura, scrittura } = guardie;

  /** 401 con l'invito a confermare di nuovo l'accesso, se quello della sessione è più vecchio di 15 minuti. */
  const accessoRecente = (req: FastifyRequest, reply: FastifyReply): FastifyReply | undefined => {
    const r = richiediAccessoRecente(req.sessione!, MINUTI_ACCESSO_RECENTE);
    return r ? reply.code(r.stato).send(r.corpo) : undefined;
  };
  /** Chi scrive nel registro: il sub (come prescrive la 006), il ruolo e la rete ridotta. */
  const autore = (req: FastifyRequest) => {
    const s = req.sessione!;
    return { chi: s.sub, ruolo: s.ruoli.join(','), rete: req.ip };
  };

  // ------------------------------------------------------------ business
  app.get<{ Querystring: Q }>(`${P}/business`, { preHandler: lettura }, async (req) => {
    consenti(ctx(req).p.impostazioniBusiness, 'vedere le attività');
    const stato = unico(req.query.stato, 'stato');
    if (stato !== undefined && stato !== '' && stato !== 'attivo' && stato !== 'archiviato') throw new ErroreRichiesta('stato non valido (attivo o archiviato)');
    const business = await elencoBusiness(pool, { stato: (stato || undefined) as StatoBusiness | undefined, q: corto(req.query.q, 'q') });
    // Nomi letti da ClickUp (#73, #159), ripiego all'id: solo per il testo del portale.
    return { business, palette: [...PALETTE_BUSINESS], nomi_business: await nomiVisibiliAttivita(deps.clickup, business.map((b) => b.id)) };
  });

  /** Spazi ClickUp ancora registrabili come attività (#150, #159): tolti lo spazio P.Iva e quelli già registrati. Sempre 200: se ClickUp non c'è o non risponde `disponibile` è false e il portale ripiega sull'id scritto a mano. */
  app.get(`${P}/spazi-clickup`, { preHandler: lettura }, async (req, reply) => {
    consenti(ctx(req).p.impostazioniBusiness, 'vedere gli spazi di ClickUp');
    reply.header('Cache-Control', 'no-store');
    if (!deps.clickup) return { disponibile: false, motivo: 'clickup_non_configurato', spazi: [] };
    try {
      const spazi = await deps.clickup.elencaSpazi();
      const registrati = (await elencoBusiness(pool)).map((b) => b.id);
      return { disponibile: true, spazi: spaziDisponibili(spazi, registrati) };
    } catch (e) {
      soloGuasto(e);
      return { disponibile: false, motivo: 'clickup_non_disponibile', spazi: [] };
    }
  });

  /** Cosa resta da compilare per ogni attività attiva (solo struttura e scelte, mai dati personali); letture di ClickUp con la cache di 3 minuti. */
  const configurazione = async (ids?: string[]) => {
    const tutte = await elencoBusiness(pool, ids ? {} : { stato: 'attivo' });
    const voci = ids ? tutte.filter((b) => ids.includes(b.id)) : tutte;
    return configurazioneAttivita({ db: pool, cfg: deps.cfg, sla: await deps.sla.get(), fonte: deps.clickup }, voci);
  };
  app.get(`${P}/business-configurazione`, { preHandler: lettura }, async (req, reply) => {
    consenti(ctx(req).p.impostazioniBusiness, 'vedere la configurazione delle attività');
    reply.header('Cache-Control', 'no-store');
    return { attivita: await configurazione() };
  });
  app.get<{ Params: { id: string } }>(`${P}/business/:id/configurazione`, { preHandler: lettura, schema: { params: paramsId } }, async (req, reply) => {
    consenti(ctx(req).p.impostazioniBusiness, 'vedere la configurazione delle attività');
    reply.header('Cache-Control', 'no-store');
    await dettaglioBusiness(pool, req.params.id); // 404 se non esiste
    const [c] = await configurazione([req.params.id]);
    return { configurazione: c };
  });

  /**
   * Crea un'attività da uno spazio ClickUp (#150, #159): lo spazio deve essere del workspace (se ClickUp risponde) e non essere lo spazio P.Iva (#66).
   * Con ClickUp che non c'è o è in guasto (rete, 5xx, 429) l'id non si può verificare: si accetta quello scritto a mano, ma solo numerico come gli id degli spazi, e il registro lo segnala.
   * Un rifiuto 4xx di ClickUp (token revocato) non è un guasto: 502, nulla scritto.
   */
  app.post<{ Body: { id: string; colore?: string | null } }>(
    `${P}/business`,
    { preHandler: scrittura, schema: { body: obj({ id: schemaId, colore: schemaColore }, ['id']) } },
    async (req, reply) => {
      consenti(ctx(req).p.impostazioniBusiness, 'creare attività');
      if (accessoRecente(req, reply)) return reply;
      if (req.body.id === SPAZIO_PIVA) throw new ErroreCrm(422, 'lo spazio P.Iva è il centro comune di clienti, CRM e documenti: non è un’attività');
      let verificato = false;
      if (deps.clickup) {
        try {
          const spazi = await deps.clickup.elencaSpazi();
          if (!spazi.some((s) => s.id === req.body.id)) throw new ErroreCrm(422, 'questo spazio non risulta nel workspace di ClickUp: scegline uno dall’elenco');
          verificato = true;
        } catch (e) {
          if (e instanceof ErroreCrm) throw e;
          soloGuasto(e);
          req.log.warn({ evento: 'business_spazio_non_verificato' }, 'spazio non verificato: ClickUp non risponde');
        }
      }
      if (!verificato && !/^\d+$/.test(req.body.id)) throw new ErroreCrm(422, 'senza il controllo di ClickUp l’identificativo deve essere quello numerico dello spazio (solo cifre)');
      const a = autore(req);
      const b = await conflitti(() => inTransazione(pool, async (c) => {
        const nuovo = await creaBusiness(c, req.body, a.chi);
        await scriviAudit(c, { ...a, azione: 'business.creato', oggetto: nuovo.id, business: nuovo.id, dettagli: { colore: nuovo.colore, verificato_in_clickup: verificato } });
        return nuovo;
     }));
      return reply.code(201).send({ business: b, verificato_in_clickup: verificato });
    },
  );

  app.patch<{ Params: { id: string }; Body: { colore?: string | null } }>(
    `${P}/business/:id`,
    { preHandler: scrittura, schema: { params: paramsId, body: { ...obj({ colore: schemaColore }), minProperties: 1 } } },
    async (req, reply) => {
      consenti(ctx(req).p.impostazioniBusiness, 'modificare le attività');
      if (accessoRecente(req, reply)) return reply;
      const a = autore(req);
      const { business, cambi } = await conflitti(() => inTransazione(pool, async (c) => {
        const r = await modificaBusiness(c, req.params.id, req.body, a.chi);
        if (Object.keys(r.cambi).length) await scriviAudit(c, { ...a, azione: 'business.modificato', oggetto: req.params.id, business: req.params.id, dettagli: { cambi: r.cambi } });
        return r;
     }));
      return { business, modificato: Object.keys(cambi).length > 0 };
    },
  );

  // Elimina = archivia: nessun DELETE. Si archivia comunque, anche con documenti collegati: restano nello storico e `avvisi` lo dice.
  for (const [azione, nuovo] of [['archivia', 'archiviato'], ['ripristina', 'attivo']] as const) {
    app.post<{ Params: { id: string } }>(`${P}/business/:id/${azione}`, { preHandler: scrittura, schema: { params: paramsId } }, async (req, reply) => {
      consenti(ctx(req).p.impostazioniBusiness, nuovo === 'archiviato' ? 'archiviare le attività' : 'ripristinare le attività');
      if (accessoRecente(req, reply)) return reply;
      const a = autore(req);
      const b = await conflitti(() => inTransazione(pool, async (c) => {
        const cambiata = await cambiaStatoBusiness(c, req.params.id, nuovo, a.chi);
        await scriviAudit(c, {
          ...a,
          azione: `business.${nuovo === 'archiviato' ? 'archiviato' : 'ripristinato'}`,
          oggetto: cambiata.id,
          business: cambiata.id,
          dettagli: { documenti: cambiata.documenti },
        });
        return cambiata;
     }));
      return { business: b, avvisi: nuovo === 'archiviato' ? avvisiCollegati(b) : [] };
    });
  }

  // Dettaglio di una sola attività (con i collegati): serve alla scheda di conferma prima di archiviare.
  app.get<{ Params: { id: string } }>(`${P}/business/:id`, { preHandler: lettura, schema: { params: paramsId } }, async (req) => {
    consenti(ctx(req).p.impostazioniBusiness, 'vedere le attività');
    const b = await dettaglioBusiness(pool, req.params.id);
    return { business: b, avvisi_archiviazione: avvisiCollegati(b) };
  });

  // ------------------------------------------------------------ utenti (sola lettura: i ruoli restano su Keycloak, #58 D10)
  app.get(`${P}/utenti`, { preHandler: lettura }, async (req) => {
    consenti(ctx(req).p.utenti, 'vedere gli utenti');
    const note = new Set((await pool.query<{ id: string }>('SELECT id FROM business')).rows.map((x) => x.id));
    const [u, k] = await Promise.all([
      pool.query(`SELECT sub, ruoli, business, ultimo_accesso FROM utenti_dashboard ORDER BY sub LIMIT 500`),
      pool.query<{ valore: unknown }>(`SELECT valore FROM impostazioni WHERE chiave = $1`, [CHIAVE_URL_KEYCLOAK]),
    ]);
    let url: string | null = null;
    const v = k.rows[0]?.valore;
    if (typeof v === 'string') {
      try {
        if (new URL(v).protocol === 'https:') url = v;
      } catch {
        /* non è un indirizzo valido: resta il solo testo */
      }
    }
    return {
      // Le attività che non sono nella tabella (attributi Keycloak da sistemare) non escono (#187).
      utenti: u.rows.map((x: { business: unknown }) => (Array.isArray(x.business) ? { ...x, business: x.business.map((b: string) => (b === '*' || note.has(b) ? b : DA_VERIFICARE)) } : x)),
      // Ruoli e attività si cambiano su Keycloak. L'indirizzo è un campo di configurazione (impostazione utenti.keycloak_url), mai dedotto.
      gestione_keycloak: { etichetta: 'Gestisci su Keycloak', url },
    };
  });

  // ------------------------------------------------------------ registro attività
  app.get<{ Querystring: Q }>(`${P}/audit`, { preHandler: lettura }, async (req) => {
    consenti(ctx(req).p.audit, 'vedere il registro attività');
    return elencoAudit(pool, filtroAudit(req.query));
  });

  app.get<{ Querystring: Q }>(`${P}/audit/export`, { preHandler: lettura }, async (req, reply) => {
    consenti(ctx(req).p.audit, 'esportare il registro attività');
    if (accessoRecente(req, reply)) return reply; // l'esportazione è un'azione sensibile (#58 D11)
    const f = filtroAudit(req.query);
    const r = await elencoAudit(pool, { ...f, limite: MAX_CSV, offset: 0 }, MAX_CSV);
    // L'esportazione è un'azione sensibile: si registrano solo i NOMI dei filtri usati, mai i valori digitati né dati esportati (#59). Se la scrittura fallisce, il CSV non esce.
    const filtri = ['chi', 'azione', 'oggetto', 'business', 'da', 'a'].filter((k) => req.query[k]?.trim());
    await scriviAudit(pool, { ...autore(req), azione: 'audit.esportato', oggetto: 'audit', dettagli: { filtri } });
    const csv = inCsv(r.voci, [
      { chiave: 'quando', titolo: 'Quando' }, { chiave: 'chi', titolo: 'Chi' }, { chiave: 'ruolo', titolo: 'Ruolo' }, { chiave: 'azione', titolo: 'Azione' },
      { chiave: 'oggetto', titolo: 'Oggetto' }, { chiave: 'business', titolo: 'Attività' }, { chiave: 'rete', titolo: 'Rete' }, { chiave: 'dettagli', titolo: 'Dettagli' },
    ]);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`)
      .header('Cache-Control', 'no-store')
      .send(csv);
  });
}

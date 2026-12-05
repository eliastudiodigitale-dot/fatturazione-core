// API del portale: Impostazioni > Business, Utenti e Registro attività (#54.4, #54.5, #58 D10, D14, D15). Solo owner.
// Registrata da registraOperativo (src/dashboard-api.ts). Le scritture richiedono sessione + CSRF, il permesso `impostazioniBusiness`
// e un accesso recente (15 minuti, #58 D11); ogni scrittura finisce nel registro nella stessa transazione.
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, testo, type Guardie } from './api-comune.js';
import { ErroreRichiesta, mezzanotteRoma } from './api-crm.js';
import { elencoAudit, scriviAudit, type FiltroAudit } from './audit.js';
import { avvisiCollegati, cambiaStatoBusiness, creaBusiness, dettaglioBusiness, elencoBusiness, ID_BUSINESS, modificaBusiness, PALETTE_BUSINESS, type StatoBusiness } from './business.js';
import { richiediAccessoRecente } from './dashboard-auth.js';
import { inTransazione } from './db.js';
import { ErroreCrm, inCsv } from './crm-ops.js';

type Q = Record<string, string | undefined>;
const MINUTI_ACCESSO_RECENTE = 15;
/** Righe massime di un'esportazione del registro. */
const MAX_CSV = 5000;
/** Impostazione (non segreta, tabella `impostazioni`) con l'indirizzo della console Keycloak: non è mai inventato, se manca il portale mostra solo il testo. */
export const CHIAVE_URL_KEYCLOAK = 'utenti.keycloak_url';

const schemaId = { type: 'string', pattern: ID_BUSINESS.source };
const schemaColore = { anyOf: [{ type: 'string', enum: [...PALETTE_BUSINESS] }, { type: 'null' }] };
const paramsId = obj({ id: schemaId }, ['id']);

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
  const { pool, cfg } = deps;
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
    // `fonti_ticket`: attività già configurate come fonte ticket nel servizio; archiviate restano nei selettori finché la configurazione le elenca.
    return { business, palette: [...PALETTE_BUSINESS], fonti_ticket: [...new Set(Object.values(cfg.ticket.fonti).map((f) => f.business))].sort() };
  });

  app.post<{ Body: { id: string; nome: string; etichetta: string; colore?: string | null } }>(
    `${P}/business`,
    { preHandler: scrittura, schema: { body: obj({ id: schemaId, nome: testo(120), etichetta: testo(40), colore: schemaColore }, ['id', 'nome', 'etichetta']) } },
    async (req, reply) => {
      consenti(ctx(req).p.impostazioniBusiness, 'creare attività');
      if (accessoRecente(req, reply)) return reply;
      const a = autore(req);
      const b = await conflitti(() => inTransazione(pool, async (c) => {
        const nuovo = await creaBusiness(c, req.body, a.chi);
        await scriviAudit(c, { ...a, azione: 'business.creato', oggetto: nuovo.id, business: nuovo.id, dettagli: { nome: nuovo.nome, etichetta: nuovo.etichetta, colore: nuovo.colore } });
        return nuovo;
     }));
      return reply.code(201).send({ business: b });
    },
  );

  app.patch<{ Params: { id: string }; Body: { nome?: string; etichetta?: string; colore?: string | null } }>(
    `${P}/business/:id`,
    { preHandler: scrittura, schema: { params: paramsId, body: { ...obj({ nome: testo(120), etichetta: testo(40), colore: schemaColore }), minProperties: 1 } } },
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

  // Elimina = archivia: nessun DELETE. Si archivia comunque, anche con documenti o ticket collegati: restano nello storico e `avvisi` lo dice.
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
          dettagli: { documenti: cambiata.documenti, ticket: cambiata.ticket, clienti: cambiata.clienti },
        });
        return cambiata;
     }));
      const avvisi = nuovo === 'archiviato' ? avvisiCollegati(b) : [];
      const fonte = Object.values(cfg.ticket.fonti).some((f) => f.business === b.id);
      if (nuovo === 'archiviato' && fonte) avvisi.push('è ancora configurata come fonte ticket: resta nei selettori finché la configurazione non cambia');
      return { business: b, avvisi };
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
    const [u, k] = await Promise.all([
      pool.query(`SELECT sub, nome, email, ruoli, business, ultimo_accesso FROM utenti_dashboard ORDER BY lower(nome), sub LIMIT 500`),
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
      utenti: u.rows,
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
    // L'esportazione è un'azione sensibile: si registra con i soli filtri usati (nessun dato esportato). Se la scrittura fallisce, il CSV non esce.
    const filtri = Object.fromEntries(['chi', 'azione', 'oggetto', 'business', 'da', 'a'].flatMap((k) => (req.query[k]?.trim() ? [[k, req.query[k]!.trim()]] : [])));
    await scriviAudit(pool, { ...autore(req), azione: 'audit.esportato', oggetto: 'audit', dettagli: { filtri } });
    const csv = inCsv(r.voci, [
      { chiave: 'quando', titolo: 'Quando' }, { chiave: 'chi', titolo: 'Chi' }, { chiave: 'chi_nome', titolo: 'Nome' }, { chiave: 'ruolo', titolo: 'Ruolo' }, { chiave: 'azione', titolo: 'Azione' },
      { chiave: 'oggetto', titolo: 'Oggetto' }, { chiave: 'business', titolo: 'Attività' }, { chiave: 'rete', titolo: 'Rete' }, { chiave: 'dettagli', titolo: 'Dettagli' },
    ]);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`)
      .header('Cache-Control', 'no-store')
      .send(csv);
  });
}

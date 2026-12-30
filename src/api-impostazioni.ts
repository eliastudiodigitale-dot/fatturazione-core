// API del portale: sezione impostazioni. Registrato da registraOperativo (src/dashboard-api.ts).
// Le rotte nuove stanno sotto /dashboard/api; ogni scrittura usa guardie.scrittura (sessione + CSRF) e controlla i permessi con consenti(ctx(req).p.<permesso>, ...).
//
// Variabili (#54.1, #58 D7-D9, D15): solo owner. I segreti si scrivono e si revocano ma non si rileggono mai.
// Le scritture richiedono un accesso recente (15 minuti, #58 D11) e finiscono in audit_log senza il valore.
// Variabili attive (#91, #99, #100): dopo ogni scrittura riuscita il servizio pianifica il proprio riavvio (src/riavvio.ts); `/stato` fa una prova in sola
// lettura per integrazione (src/integrazioni.ts); `/servizio` dice solo quale processo risponde, per riconoscere il riavvio. Sempre solo owner.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, obj, type Guardie } from './api-comune.js';
import { ConfigStore, ErroreConfig, creaConfigStore, validaValore, type Attore, type MetaSegreto, type ValoreImpostazione, type VoceCatalogo } from './config-store.js';
import { KEYCLOAK_EVENTI_CLIENT_ID_DEFAULT, LISTA_LEAD_OUTREACH_DEFAULT, LISTA_PACCHETTI_DEFAULT, LISTA_PRECLIENTI_B2B_DEFAULT, LISTA_TICKET_DEFAULT } from './config.js';
import { richiediAccessoRecente } from './dashboard-auth.js';
import { erroreFormato, nomeVoce, presentazione, type Attivita } from './variabili-guida.js';
import { origineDi } from './variabili-attive.js';
import { businessAttivi } from './business.js';
import { nomiVisibiliAttivita } from './business-clickup.js';

const MINUTI_ACCESSO_RECENTE = 15;
const P = '/dashboard/api/impostazioni/variabili';
/** Interruttori: ciò che il codice fa quando la variabile non c'è (src/config.ts; le prove controllano che coincidano). */
export const PREDEFINITI_INTERRUTTORI: Readonly<Record<string, boolean>> = { STRIPE_LIVEMODE: true, PROFORME_FLUSSO_ATTIVO: false, FATTURE_SCANNER_ATTIVO: false };

/** Le altre voci con un valore di partenza nel codice: senza valore impostato valgono quello (#206). Sono le costanti di src/config.ts, mai riscritte. */
export const PREDEFINITI_TESTI: Readonly<Record<string, string>> = {
  CLICKUP_LIST_ID_TICKET: LISTA_TICKET_DEFAULT,
  CLICKUP_LIST_ID_PACCHETTI: LISTA_PACCHETTI_DEFAULT,
  CLICKUP_LIST_ID_LEAD_OUTREACH: LISTA_LEAD_OUTREACH_DEFAULT,
  CLICKUP_LIST_ID_PRECLIENTI_B2B: LISTA_PRECLIENTI_B2B_DEFAULT,
  KEYCLOAK_EVENTI_CLIENT_ID: KEYCLOAK_EVENTI_CLIENT_ID_DEFAULT,
};
/** Campi ClickUp che senza identificativo il servizio trova da sé per nome (src/clickup-campi.ts): la voce vuota non manca (#210). */
const TROVATE_PER_NOME: ReadonlySet<string> = new Set(['CLICKUP_CAMPO_CLIENTE_ID']);

const schemaChiave = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' };

/** Chi agisce, per audit_log: sub, ruoli e IP (scriviAudit lo riduce a /24 o /48: nel DB non finisce mai l'IP intero). */
function attoreDi(req: FastifyRequest): Attore {
  const c = ctx(req);
  return { chi: c.s.sub, ruolo: c.s.ruoli.join(','), rete: req.ip };
}

type Meta = MetaSegreto & { revocata: boolean };

/** Una voce del catalogo con il suo stato. Per i segreti mai il valore: solo chi/quando. */
function vista(v: VoceCatalogo, valore: ValoreImpostazione | undefined, meta: Meta | undefined, cifraturaPronta = true, uso: Record<string, unknown> = {}, urlPubblico?: string, attivita: Attivita[] = []) {
  const base = {
    ...uso,
    ...presentazione(v.chiave, urlPubblico, attivita),
    chiave: v.chiave,
    descrizione: v.descrizione,
    gruppo: v.gruppo,
    segreta: v.segreto,
    tipo: v.tipo,
    ...(v.valori ? { valori: v.valori } : {}),
    ...(v.tipo === 'attivita' ? { opzioni: attivita } : {}),
    ...(v.min !== undefined ? { min: v.min, max: v.max } : {}),
    // Limiti di lunghezza che il servizio applica davvero, perché l'interfaccia controlli prima di inviare (mai il valore).
    ...(v.segreto ? { lunghezza_min: v.minLen ?? 8 } : {}),
    ...(!v.segreto && (v.tipo === 'testo' || v.tipo === 'url') ? { lunghezza_max: v.maxLen ?? 500 } : {}),
  };
  if (v.segreto) {
    // Senza chiave di cifratura non si può dire nulla dei segreti: lo stato è esplicito.
    if (!cifraturaPronta) return { ...base, stato: 'cifratura non configurata' };
    if (!meta) return { ...base, impostata: false };
    if (meta.revocata) return { ...base, impostata: false, revocata_il: meta.impostata_il, revocata_da: meta.da };
    return { ...base, impostata: true, impostata_il: meta.impostata_il, impostata_da: meta.da };
  }
  if (!valore) return { ...base, impostata: false };
  return { ...base, impostata: true, valore: valore.valore, impostata_il: valore.aggiornata_il, impostata_da: valore.aggiornata_da };
}

export function registraImpostazioni(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie, store: ConfigStore = deps.configStore ?? creaConfigStore(deps.pool, deps.cfg)): void {
  /** Solo il permesso (403): le voci non segrete funzionano anche senza chiave di cifratura. */
  const accesso = (req: FastifyRequest) => consenti(ctx(req).p.impostazioniVariabili, 'gestire le variabili');
  /** Ogni operazione sui segreti senza chiave di cifratura: 503, fail closed (#4). */
  const serveCifratura = (v: VoceCatalogo) => {
    if (v.segreto && !store.pronta) throw new ErroreConfig(503, 'cifratura non configurata');
  };
  const senzaErroriConfig = async (reply: FastifyReply, f: () => Promise<unknown>) => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreConfig) return reply.code(e.codice).send({ errore: e.message });
      throw e;
    }
  };
  /**
   * Cosa vale davvero in questo processo (non nel DB adesso): da dove viene il valore, se quello del portale è stato scartato all'avvio e se dopo l'avvio
   * qualcosa è stato scritto, rimosso o revocato (confronto con la fotografia dell'avvio, stesso orologio del DB). Il valore in uso solo per le non segrete.
   */
  const uso = (v: VoceCatalogo, versioni: ReadonlyMap<string, number>): Record<string, unknown> => {
    const st = deps.statoVariabili;
    if (!st) return {};
    const scartata = st.scartate.get(v.chiave);
    const origine = origineDi(st, v.chiave);
    const adesso = versioni.get(v.chiave);
    const inAttesa = st.versioni !== undefined && adesso !== undefined && adesso !== st.versioni.get(v.chiave);
    return { origine, ...(scartata ? { scartata } : {}), ...(inAttesa ? { in_attesa: true } : {}), ...(v.segreto ? {} : valoreInUso(v, origine)) };
  };
  const valoreInUso = (v: VoceCatalogo, origine: string): Record<string, unknown> => {
    const inUso = deps.statoVariabili?.inUso;
    if (v.segreto || !inUso) return {};
    const x = inUso.get(v.chiave);
    if (x !== undefined) return { valore_in_uso: v.tipo === 'booleano' ? x === 'true' : v.tipo === 'intero' ? Number(x) : x };
    if (origine !== 'nessuna') return {};
    if (TROVATE_PER_NOME.has(v.chiave)) return { per_nome: true };
    const def = PREDEFINITI_INTERRUTTORI[v.chiave] ?? PREDEFINITI_TESTI[v.chiave];
    return def !== undefined ? { valore_in_uso: def, predefinita: true } : {};
  };
  /** Le attività attive con il nome che si vede nel portale (con ClickUp giù, l'id). */
  const attivitaPortale = async (): Promise<Attivita[]> => {
    const ids = await businessAttivi(deps.pool);
    const nomi = await nomiVisibiliAttivita(deps.clickup, ids);
    return ids.map((id) => ({ valore: id, nome: nomi[id] ?? id }));
  };
  const una = async (chiave: string) => {
    const v = store.voce(chiave)!;
    return vista(v, v.segreto ? undefined : await store.dettaglio(chiave), v.segreto && store.pronta ? await store.metaDi(chiave) : undefined, store.pronta, uso(v, await store.versioni()), deps.cfg.dashboard?.urlBase, await attivitaPortale());
  };
  /** Dopo una scrittura riuscita: pianifica il riavvio (i valori nuovi si leggono all'avvio, #91). Senza riavvio cablato (prove) non fa nulla. */
  const dopoScrittura = async (chiave: string) => {
    if (!deps.riavvio) return {};
    await deps.riavvio.richiedi(chiave);
    return { riavvio: true };
  };

  app.get(P, { preHandler: guardie.lettura }, async (req, reply) =>
    senzaErroriConfig(reply, async () => {
      accesso(req);
      const meta = new Map((store.pronta ? await store.elenco() : []).map((m) => [m.chiave, m]));
      const versioni = await store.versioni();
      const attivita = await attivitaPortale();
      const voci = [];
      for (const v of store.catalogo) voci.push(vista(v, v.segreto ? undefined : await store.dettaglio(v.chiave), meta.get(v.chiave), store.pronta, uso(v, versioni), deps.cfg.dashboard?.urlBase, attivita));
      const st = deps.statoVariabili;
      return {
        cifratura: store.pronta,
        voci,
        ...(deps.riavvio ? { servizio: deps.riavvio.stato() } : {}),
        ...(st ? { lettura_db: st.letturaDb, ripiego: st.ripiego } : {}),
      };
    }),
  );

  app.put<{ Params: { chiave: string }; Body: { valore: string | number | boolean } }>(
    `${P}/:chiave`,
    {
      preHandler: guardie.scrittura,
      schema: { params: obj({ chiave: schemaChiave }, ['chiave']), body: obj({ valore: { anyOf: [{ type: 'string', maxLength: 5000 }, { type: 'number' }, { type: 'boolean' }] } }, ['valore']) },
    },
    async (req, reply) =>
      senzaErroriConfig(reply, async () => {
        accesso(req);
        const { chiave } = req.params;
        const voce = store.voce(chiave);
        if (!voce) throw new ErroreConfig(400, 'chiave non ammessa');
        // Prima la validazione (l'errore non richiede di rifare il login), poi la cifratura (segreti), poi l'accesso recente, poi la scrittura.
        const valido = validaValore(voce, req.body.valore);
        // Formato delle chiavi (#210): solo qui, al salvataggio; il messaggio non ripete mai il valore.
        const formato = voce.segreto ? erroreFormato(chiave, String(valido)) : undefined;
        if (formato) throw new ErroreConfig(400, `${nomeVoce(chiave)}: ${formato}`);
        // Solo un'attività attiva del portale: un valore vecchio già in uso non si tocca, ma non se ne salvano di nuovi sbagliati.
        if (voce.tipo === 'attivita' && !(await businessAttivi(deps.pool)).includes(String(valido))) throw new ErroreConfig(400, `${nomeVoce(chiave)}: non è un’attività attiva del portale`);
        serveCifratura(voce);
        const recente = richiediAccessoRecente(req.sessione!, MINUTI_ACCESSO_RECENTE);
        if (recente) return reply.code(recente.stato).send(recente.corpo);
        // La chiave di ClickUp sbagliata fermerebbe la numerazione al riavvio: si prova prima (#210). Il valore non va mai nei log.
        if (chiave === 'CLICKUP_TOKEN' && deps.provaChiaveClickUp) {
          const esito = await deps.provaChiaveClickUp(String(valido));
          if (esito === 'rifiutata') throw new ErroreConfig(400, `${nomeVoce(chiave)}: ClickUp rifiuta questa chiave o non le mostra la lista delle fatture. Non è stata salvata.`);
          if (esito === 'irraggiungibile') throw new ErroreConfig(503, 'ClickUp non risponde: la chiave non è stata salvata, riprova tra poco.');
        }
        if (voce.segreto) await store.imposta(chiave, req.body.valore, attoreDi(req));
        else await store.set(chiave, req.body.valore, attoreDi(req));
        req.log.info({ evento: 'variabile', azione: voce.segreto ? 'segreto.impostato' : 'impostazione.modificata', chiave }, 'impostazioni');
        return { ...(await una(chiave)), ...(await dopoScrittura(chiave)) };
      }),
  );

  app.delete<{ Params: { chiave: string } }>(`${P}/:chiave`, { preHandler: guardie.scrittura, schema: { params: obj({ chiave: schemaChiave }, ['chiave']) } }, async (req, reply) =>
    senzaErroriConfig(reply, async () => {
      accesso(req);
      const { chiave } = req.params;
      const voce = store.voce(chiave);
      if (!voce) throw new ErroreConfig(400, 'chiave non ammessa');
      serveCifratura(voce);
      const recente = richiediAccessoRecente(req.sessione!, MINUTI_ACCESSO_RECENTE);
      if (recente) return reply.code(recente.stato).send(recente.corpo);
      // Senza la copia sul server la revoca lascerebbe il servizio senza chiave di ClickUp, con la numerazione ferma (#210).
      if (chiave === 'CLICKUP_TOKEN' && !deps.statoVariabili?.inEnv.has(chiave))
        throw new ErroreConfig(409, `${nomeVoce(chiave)}: sul server non c’è una copia, revocandola la numerazione si fermerebbe. Per cambiarla usa «Sostituisci».`);
      // Un segreto si revoca (valore sovrascritto); una impostazione non segreta torna "non impostata" (vale la variabile d'ambiente).
      if (voce.segreto) await store.revoca(chiave, attoreDi(req));
      else await store.rimuovi(chiave, attoreDi(req));
      req.log.info({ evento: 'variabile', azione: voce.segreto ? 'segreto.revocato' : 'impostazione.rimossa', chiave }, 'impostazioni');
      return { ...(await una(chiave)), ...(await dopoScrittura(chiave)) };
    }),
  );

  // ------------------------------------------------------------ servizio e integrazioni (solo owner)
  /** Quale processo risponde: l'interfaccia lo chiama dopo un salvataggio per accorgersi che il servizio si è riavviato. Nessun dato oltre a questo. */
  app.get(`${P}/servizio`, { preHandler: guardie.lettura }, async (req, reply) =>
    senzaErroriConfig(reply, async () => {
      accesso(req);
      return deps.riavvio?.stato() ?? { avvio_id: null, avviato_il: null, riavvio_in_attesa: false };
    }),
  );

  /** Verifica delle integrazioni: una prova in sola lettura ciascuna (src/integrazioni.ts), esito e origine dei valori, mai valori né corpi di risposta. */
  app.get(`${P}/stato`, { preHandler: guardie.lettura }, async (req, reply) =>
    senzaErroriConfig(reply, async () => {
      accesso(req);
      if (!deps.verificaIntegrazioni) return reply.code(501).send({ errore: 'verifica non disponibile' });
      return deps.verificaIntegrazioni();
    }),
  );
}

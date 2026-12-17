// CRM del portale, scrittura (S3-C): creazione e modifica dei clienti nella lista ClickUp "CLIENTI" (#67, #80); creazione, modifica e archiviazione dei
// referenti (le subtask del cliente). Si scrive in diretta su ClickUp con lo strato del portale (corsia interattiva, la cache si invalida da sola, #65):
// nessun dato di persone o aziende nel DB, su disco o nei log (#59, #74). In questo file non c'è SQL sui dati del cliente: il solo accesso al DB è il
// registro operazioni (scriviAudit) con id della task e NOMI dei campi cambiati, mai i valori.
//
// Regole (decise da Elia):
// - Nessun campo obbligatorio tranne il nome e, alla creazione del cliente, il Business (anche per l'owner). Stato iniziale del cliente: "in lavorazione".
// - Ambito: chi non è owner tocca solo clienti della propria attività (la stessa regola della scheda, src/clienti-ambito.ts: fuori ambito = 404) e non può
//   cambiare il Business di un cliente. Il cambio di Business è solo dell'owner, con accesso recente (#58 D11). I referenti ereditano l'ambito del cliente.
// - Fail closed (#4): se un campo che la richiesta vuole scrivere è mancante, ambiguo o di tipo incerto in ClickUp, si rifiuta (422) con un solo avviso.
// - Doppioni (P.IVA ed email normalizzate) tra i clienti non archiviati: 409; a chi non è owner solo "cliente già presente", all'owner anche l'id.
//   Un lucchetto in RAM per chiave evita che due richieste insieme creino lo stesso cliente.
// - I clienti non si archiviano né si cancellano dal portale; i referenti si archiviano soltanto (mai cancellati).
import type { Config } from './config.js';
import type { Interrogabile } from './db.js';
import { ErroreClickUp, type NuovaTask, type ValoreCampo } from './clickup.js';
import type { PortaleClickUp } from './clickup-cache.js';
import { campiAffidabili } from './clickup-campi.js';
import { scriviAudit } from './audit.js';
import type { RispostaRifaiLogin } from './dashboard-auth.js';
import { DA_CLICKUP, idDi, type AmbitoClienti, type CampiLetti, type ChiaveRisposta, type IdCampi, type MenuCrm, type Traduzioni } from './clienti-ambito.js';
import { testoDi } from './clienti-documenti.js';
import { normalizzaCampi, uguali, type CampoCliente, type CampoReferente, type Normalizzati } from './clienti-validazione.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';
import { businessEffettivi, normalizzaEmail, normalizzaPiva, type Ambito } from './sql.js';

/** Stato iniziale di un cliente nuovo: lo stato predefinito della lista è "template", quindi va passato esplicito. */
export const STATO_CLIENTE_NUOVO = 'in lavorazione';

/** Chi scrive, per il registro operazioni: solo il sub (mai nome o email, #76), i ruoli e la rete (si riduce al salvataggio). */
export interface ContestoScrittura {
  sub: string;
  ruoli: string;
  rete?: string;
  /** Risposta "conferma di nuovo l'accesso" se l'accesso della sessione è più vecchio di 15 minuti (richiediAccessoRecente), altrimenti assente. */
  rifaiLogin?: RispostaRifaiLogin;
}

export type DatiCliente = Partial<Record<CampoCliente, string>>;
export type DatiReferente = Partial<Record<CampoReferente, string>>;

export interface ClientiScrittura {
  /** Vero se il CRM è acceso (ClickUp e lista CLIENTI configurati); spento: ogni scrittura risponde 501 come prima di S3. */
  readonly attivo: boolean;
  /** Voci dei menu per i moduli (attività consentite a chi chiede, ruoli) e campi scrivibili. */
  menu(ambito: Ambito): Promise<MenuCrm & { campi: ChiaveRisposta[] }>;
  creaCliente(ambito: Ambito, ctx: ContestoScrittura, dati: DatiCliente): Promise<{ clickup_task_id: string }>;
  modificaCliente(ambito: Ambito, ctx: ContestoScrittura, id: string, dati: DatiCliente): Promise<{ modificati: string[] }>;
  creaReferente(ambito: Ambito, ctx: ContestoScrittura, clienteId: string, dati: DatiReferente): Promise<{ clickup_task_id: string }>;
  modificaReferente(ambito: Ambito, ctx: ContestoScrittura, id: string, dati: DatiReferente): Promise<{ modificati: string[] }>;
  archiviaReferente(ambito: Ambito, ctx: ContestoScrittura, id: string): Promise<{ archiviato: true }>;
}

export interface DepsClientiScrittura {
  /** Solo per il registro operazioni. */
  pool: Interrogabile;
  portale?: PortaleClickUp;
  cfg: Pick<Config, 'clickup' | 'crm'>;
  ambito: AmbitoClienti;
  /** Solo codici, nomi di campi e id: mai valori. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void };
}

/** Campi (chiavi dell'API) che sono campi personalizzati di ClickUp: tutti tranne il nome, che è il titolo della task. */
const comeRisposta = (campo: string) => campo as ChiaveRisposta;
const CAMPI_CLIENTE_TUTTI: ChiaveRisposta[] = ['business', 'azienda', 'partita_iva', 'codice_fiscale', 'email', 'telefono', 'indirizzo', 'pec', 'sdi', 'note'];

/** Lucchetti in RAM per chiave (valore normalizzato di P.IVA o email): chi arriva mentre un'altra richiesta sta creando lo stesso cliente aspetta e poi vede il doppione. */
const occupate = new Map<string, Promise<void>>();
export async function conLucchetti<T>(chiavi: string[], f: () => Promise<T>): Promise<T> {
  const ordinate = [...new Set(chiavi)].sort();
  const rilascia: (() => void)[] = [];
  try {
    for (const k of ordinate) {
      while (occupate.has(k)) await occupate.get(k);
      let apri!: () => void;
      occupate.set(k, new Promise<void>((r) => (apri = r)));
      rilascia.push(() => {
        occupate.delete(k);
        apri();
      });
    }
    return await f();
  } finally {
    for (const r of rilascia) r();
  }
}

export function creaClientiScrittura(deps: DepsClientiScrittura): ClientiScrittura {
  const { pool, portale, ambito: am, log } = deps;
  const lista = am.lista;
  const attivo = am.attivo;

  /** ClickUp rifiuta il valore (400): all'utente 422 senza il valore; un 404 è "non trovato". Gli altri errori (rete, 429, 5xx, 401/403) salgono e `proteggi` li fa 502. */
  const scrivi = async <T>(operazione: string, f: () => Promise<T>, nonTrovata: string): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof ErroreClickUp && e.status === 400) {
        log.warn({ evento: 'clienti_crm_valore_rifiutato', operazione, status: 400 }, 'ClickUp ha rifiutato un valore');
        throw new ErroreCrm(422, 'ClickUp ha rifiutato uno dei valori: controlla i dati e riprova', { codice: 'valore_rifiutato' });
      }
      if (e instanceof ErroreClickUp && e.status === 404) throw new ErroreCrm(404, nonTrovata);
      throw e;
    }
  };

  /** Registro operazioni dopo la scrittura riuscita. Se non si scrive (es. 006 assente) la modifica resta e l'errore va nel log senza dati personali. */
  const registra = async (c: ContestoScrittura, azione: string, oggetto: string, business: string | null, dettagli: Record<string, unknown>) => {
    try {
      await scriviAudit(pool, { chi: c.sub, ruolo: c.ruoli, rete: c.rete, azione, oggetto, business, dettagli });
    } catch (e) {
      log.error({ evento: 'crm_audit_non_scritto', azione, pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
  };

  /** Fail closed: un campo che si vuole scrivere deve essere affidabile (trovato per nome, senza dubbi). Altrimenti 422 e un solo avviso per campo, senza valori. */
  const richiediCampi = (c: CampiLetti, chiavi: ChiaveRisposta[]): IdCampi => {
    const { ids, scartati } = campiAffidabili(c.risolti, chiavi.map((k) => DA_CLICKUP[k]));
    if (scartati.length) {
      for (const s of scartati) am.avvisa('campo_non_scrivibile', { campo: s.campo, motivo: s.motivo });
      throw new ErroreCrm(422, 'Non si può salvare: un campo della scheda non è configurato in modo chiaro in ClickUp (manca, è doppio o ha un tipo diverso dal previsto).', {
        codice: 'campo_non_scrivibile',
        campi: scartati.map((s) => s.campo),
      });
    }
    return ids;
  };

  const soloOwner = (a: Ambito) => a.business === null;
  const campiPresenti = (n: Normalizzati<string>): ChiaveRisposta[] => Object.keys(n).filter((k) => k !== 'nome').map(comeRisposta);

  /** Un cliente non archiviato con la stessa P.IVA o la stessa email (normalizzate): l'elenco del portale, in cache. Tra i clienti, mai tra i referenti. */
  const cercaDoppione = async (p: PortaleClickUp, ids: IdCampi, piva: string | null, mail: string | null): Promise<{ id: string; campo: 'partita_iva' | 'email' } | undefined> => {
    if (!piva && !mail) return undefined;
    const el = await p.elenco(lista!, { soloPadri: true });
    for (const t of el.valore) {
      if (t.archiviata) continue;
      if (piva && ids.partitaIva && normalizzaPiva(testoDi(t.campi[ids.partitaIva])) === piva) return { id: t.id, campo: 'partita_iva' };
      if (mail && ids.email && normalizzaEmail(testoDi(t.campi[ids.email])) === mail) return { id: t.id, campo: 'email' };
    }
    return undefined;
  };

  /** Valore di un campo com'è ora in ClickUp (solo trim: le note vanno a capo), per capire se è cambiato. */
  const valoreAttuale = (t: { campi: Record<string, string | string[] | null> }, ids: IdCampi, k: ChiaveRisposta): string | null => {
    const id = idDi(ids, k);
    const v = id ? t.campi[id] : null;
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
  };

  /** Campi di ClickUp da scrivere (id del campo e valore) per i dati normalizzati; `business` e `ruolo` sono già id di voci di menu. */
  const campiNuovi = (n: Normalizzati<string>, ids: IdCampi, voci: Partial<Record<ChiaveRisposta, string>>): NuovaTask['campi'] => {
    const out: NuovaTask['campi'] = [];
    for (const k of campiPresenti(n)) {
      const v = voci[k] ?? n[k];
      const id = idDi(ids, k);
      if (id && typeof v === 'string') out.push({ id, value: v });
    }
    return out;
  };

  /** Voce del campo Ruolo scelta con l'id della voce: deve essere una delle voci del campo. */
  const ruoloValido = (c: CampiLetti, idVoce: string): { id: string; nome: string } => {
    const o = c.risolti.campoRuolo?.options.find((x) => x.id === idVoce);
    if (!o) throw new ErroreCrm(400, 'Il ruolo non è tra quelli disponibili', { campo: 'ruolo' });
    return { id: o.id, nome: o.name };
  };

  /** Attività da scrivere nel campo Business: consentita a chi chiede, attiva, collegata a una voce del menu. Restituisce l'id della voce da scrivere. */
  const voceBusiness = (ambito: Ambito, c: CampiLetti, trad: Traduzioni, business: string): { opzioneId: string; nome: string } => {
    if (!(businessEffettivi(ambito, [business]) ?? []).includes(business)) throw new ErroreCrm(403, 'attività non consentita');
    if (!trad.attive.includes(business)) throw new ErroreCrm(400, 'L’attività scelta non è valida', { campo: 'business' });
    const v = am.voceBusinessDi(c.risolti, trad, business);
    if (!v) {
      am.avvisa('voce_business_mancante', {});
      throw new ErroreCrm(422, 'L’attività scelta non ha una voce corrispondente nel campo Business di ClickUp', { codice: 'voce_business_mancante' });
    }
    return v;
  };

  const spento = () => {
    if (!portale || !lista || !attivo) throw nonDisponibile();
    return { p: portale, l: lista };
  };

  return {
    attivo,

    async menu(ambito) {
      const { p } = spento();
      return am.proteggi(async () => {
        const c = await am.campi(p, [...CAMPI_CLIENTE_TUTTI, 'ruolo']);
        const trad = await am.traduttore(p, ambito, new Set(), true);
        return { ...am.menuDi(ambito, c, trad), campi: (Object.keys(DA_CLICKUP) as ChiaveRisposta[]).filter((k) => idDi(c.ids, k) !== undefined && k !== 'progetti') };
      });
    },

    async creaCliente(ambito, ctx, dati) {
      const { p, l } = spento();
      const n = normalizzaCampi<CampoCliente>(dati, { creazione: true, nonSvuotabili: ['business'] });
      if (!n.business) throw new ErroreCrm(400, 'Scegli l’attività del cliente', { campo: 'business' });
      const business = n.business;
      return am.proteggi(async () => {
        const chiavi = campiPresenti(n);
        const c = await am.campi(p, chiavi, null);
        const ids = richiediCampi(c, chiavi);
        const trad = await am.traduttore(p, ambito, new Set(), true);
        const voce = voceBusiness(ambito, c, trad, business);
        const piva = n.partita_iva ?? null;
        const mail = n.email ? normalizzaEmail(n.email) : null;
        const lucchetti = [...(piva ? [`piva:${piva}`] : []), ...(mail ? [`email:${mail}`] : [])];
        const id = await conLucchetti(lucchetti, async () => {
          const doppione = await cercaDoppione(p, ids, piva, mail);
          if (doppione) throw new ErroreCrm(409, 'cliente già presente', { codice: 'cliente_gia_presente', ...(soloOwner(ambito) ? { id: doppione.id, campo: doppione.campo } : {}) });
          return scrivi('crea_cliente', () => p.crea(l, { nome: n.nome!, descrizione: '', campi: campiNuovi(n, ids, { business: voce.opzioneId }), stato: STATO_CLIENTE_NUOVO }), 'cliente non trovato');
        });
        await registra(ctx, 'cliente.creato', id, business, { campi: Object.keys(n) });
        return { clickup_task_id: id };
      });
    },

    async modificaCliente(ambito, ctx, id, dati) {
      const { p, l } = spento();
      const n = normalizzaCampi<CampoCliente>(dati, { creazione: false, nonSvuotabili: ['business'] });
      if (!Object.keys(n).length) throw new ErroreCrm(400, 'Niente da modificare');
      return am.proteggi(async () => {
        const chiavi = campiPresenti(n);
        // Task riletta ora da ClickUp: ambito, Business e valori attuali sono quelli di adesso, non di qualche minuto fa.
        const cl = await am.clienteInAmbito(p, ambito, id, { fresca: true, voluti: chiavi, senzaAvvisi: true });
        const ids = richiediCampi(cl.campi, chiavi);
        const da: { campo: string; campoId?: string; valore: string | null }[] = [];
        let attivitaFinale = cl.attivita;
        if (n.nome && n.nome !== cl.t.nome.trim()) da.push({ campo: 'nome', valore: n.nome });
        for (const k of chiavi) {
          if (k === 'business') continue;
          if (!uguali(k, valoreAttuale(cl.t, ids, k), n[k as CampoCliente] ?? null)) da.push({ campo: k, campoId: idDi(ids, k), valore: n[k as CampoCliente] ?? null });
        }
        if (n.business && n.business !== cl.attivita) {
          // Spostare un cliente in un'altra attività: solo l'owner, e solo con un accesso recente (#58 D11).
          if (!soloOwner(ambito)) throw new ErroreCrm(403, 'solo il proprietario può cambiare l’attività di un cliente');
          if (ctx.rifaiLogin) throw new ErroreCrm(ctx.rifaiLogin.stato, ctx.rifaiLogin.corpo.errore, { rifai_login: true, url_login: ctx.rifaiLogin.corpo.url_login });
          const voce = voceBusiness(ambito, cl.campi, cl.trad, n.business);
          da.push({ campo: 'business', campoId: ids.business, valore: voce.opzioneId });
          attivitaFinale = n.business;
        }
        if (!da.length) return { modificati: [] };
        const scritti: string[] = [];
        try {
          for (const w of da) {
            if (w.campo === 'nome') await scrivi('modifica_cliente', () => p.aggiorna(id, l, { nome: w.valore! }), 'cliente non trovato');
            else await scrivi('modifica_cliente', () => p.impostaCampo(id, l, w.campoId!, w.valore as ValoreCampo | null), 'cliente non trovato');
            scritti.push(w.campo);
          }
        } catch (e) {
          // Scrittura a metà: i campi già scritti restano in ClickUp e vanno nel registro.
          if (scritti.length) await registra(ctx, 'cliente.modificato', id, attivitaFinale ?? null, { campi: scritti, parziale: true });
          throw e;
        }
        await registra(ctx, 'cliente.modificato', id, attivitaFinale ?? null, { campi: scritti });
        return { modificati: scritti };
      });
    },

    async creaReferente(ambito, ctx, clienteId, dati) {
      const { p, l } = spento();
      const n = normalizzaCampi<CampoReferente>(dati, { creazione: true, nonSvuotabili: [] });
      return am.proteggi(async () => {
        const chiavi = campiPresenti(n);
        const cl = await am.clienteInAmbito(p, ambito, clienteId, { fresca: true, voluti: chiavi, senzaAvvisi: true });
        const ids = richiediCampi(cl.campi, chiavi);
        const voci: Partial<Record<ChiaveRisposta, string>> = {};
        if (n.ruolo) voci.ruolo = ruoloValido(cl.campi, n.ruolo).id;
        // Stato lasciato a quello predefinito della lista: lo stato "in lavorazione" è deciso solo per i clienti.
        const id = await scrivi('crea_referente', () => p.crea(l, { nome: n.nome!, descrizione: '', campi: campiNuovi(n, ids, voci), parent: clienteId }), 'cliente non trovato');
        await registra(ctx, 'contatto.creato', id, cl.attivita ?? null, { campi: Object.keys(n), cliente: clienteId });
        return { clickup_task_id: id };
      });
    },

    async modificaReferente(ambito, ctx, id, dati) {
      const { p, l } = spento();
      const n = normalizzaCampi<CampoReferente>(dati, { creazione: false, nonSvuotabili: [] });
      if (!Object.keys(n).length) throw new ErroreCrm(400, 'Niente da modificare');
      return am.proteggi(async () => {
        const chiavi = campiPresenti(n);
        const { ref, cliente } = await am.referenteInAmbito(p, ambito, id, chiavi, true);
        const ids = richiediCampi(cliente.campi, chiavi);
        const padre = cliente.t.id;
        const da: { campo: string; campoId?: string; valore: string | null }[] = [];
        if (n.nome && n.nome !== ref.nome.trim()) da.push({ campo: 'nome', valore: n.nome });
        for (const k of chiavi) {
          const nuovo = n[k as CampoReferente] ?? null;
          if (k === 'ruolo') {
            const voce = nuovo === null ? null : ruoloValido(cliente.campi, nuovo);
            if ((valoreAttuale(ref, ids, 'ruolo') ?? null) !== (voce?.nome ?? null)) da.push({ campo: 'ruolo', campoId: ids.ruolo, valore: voce?.id ?? null });
          } else if (!uguali(k, valoreAttuale(ref, ids, k), nuovo)) da.push({ campo: k, campoId: idDi(ids, k), valore: nuovo });
        }
        if (!da.length) return { modificati: [] };
        const scritti: string[] = [];
        try {
          for (const w of da) {
            if (w.campo === 'nome') await scrivi('modifica_referente', () => p.aggiorna(id, l, { nome: w.valore! }, padre), 'contatto non trovato');
            else await scrivi('modifica_referente', () => p.impostaCampo(id, l, w.campoId!, w.valore as ValoreCampo | null, padre), 'contatto non trovato');
            scritti.push(w.campo);
          }
        } catch (e) {
          if (scritti.length) await registra(ctx, 'contatto.modificato', id, cliente.attivita ?? null, { campi: scritti, cliente: padre, parziale: true });
          throw e;
        }
        await registra(ctx, 'contatto.modificato', id, cliente.attivita ?? null, { campi: scritti, cliente: padre });
        return { modificati: scritti };
      });
    },

    async archiviaReferente(ambito, ctx, id) {
      const { p, l } = spento();
      return am.proteggi(async () => {
        const { cliente } = await am.referenteInAmbito(p, ambito, id, [], true);
        await scrivi('archivia_referente', () => p.archivia(id, l, cliente.t.id), 'contatto non trovato');
        await registra(ctx, 'contatto.archiviato', id, cliente.attivita ?? null, { cliente: cliente.t.id });
        return { archiviato: true as const };
      });
    },
  };
}


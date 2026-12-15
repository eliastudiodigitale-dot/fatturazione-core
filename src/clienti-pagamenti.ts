// Scheda cliente dei pagamenti Stripe e GoCardless (#111.5, #42, #67): per ogni fattura nata da un pagamento il worker cerca la scheda del cliente nella lista
// CLIENTI per P.IVA o email, con le stesse regole dei doppioni del portale (#96, #98), e la collega alla task del documento (campo cliente-rif). Se la scheda
// non c'è, la crea in stato "in lavorazione" (#95) col Business dell'attività dell'account. Nel DB non resta nulla (#59, #74, #97): né il cliente né il legame;
// il solo accesso al DB è il registro operazioni, con id della task e NOMI dei campi, mai valori (#96). Il risultato (l'id della scheda) lo tiene il chiamante
// nell'archivio in RAM (clienteTaskId, #81).
//
// Regole:
// - Ricerca sempre sulla lista intera letta ora da ClickUp (corsia background, nessuna cache, #65): i campi P.IVA ed email si confrontano normalizzati.
//   Niente "ricerca diretta": si guardano tutte le schede non archiviate di ClickUp; una scheda nello stato "archiviato" della lista conta come presente (#98).
// - Fail closed (#4): se un dato non è affidabile (campo ambiguo, mancante o di tipo incerto in ClickUp; più schede corrispondenti; P.IVA ed email che portano
//   a schede diverse; attività senza voce nel campo Business) non si crea e non si collega: la task del documento resta senza cliente-rif e parte un avviso
//   non critico, senza dati personali (catalogo: `pagamento_cliente_non_collegato`). Senza P.IVA né email non si crea nulla (niente chiave per ritrovarla).
// - Idempotenza: la ricerca si ripete a ogni tentativo, prima di creare. Dopo un crash tra la creazione e il collegamento la scheda c'è già e si trova.
// - ClickUp non disponibile (rete, 429, 5xx): l'errore sale, il worker ritenta al giro dopo. Un rifiuto definitivo (4xx) è un avviso, il documento va avanti.
import type { CrmConfig } from './config.js';
import type { Interrogabile } from './db.js';
import { ErroreClickUp, type ClickUpApi, type NuovaTask } from './clickup.js';
import { campiAffidabili, scopriCampiCliente, type ChiaveCampoCliente } from './clickup-campi.js';
import { erroreDefinitivo, nomiDellAttivita, opzionePerNome } from './business-clickup.js';
import { scriviAudit } from './audit.js';
import { STATO_CLIENTE_NUOVO } from './clienti-scrittura.js';
import { testoDi } from './clienti-documenti.js';
import { LUNGHEZZE, normalizzaCampi, type CampoCliente } from './clienti-validazione.js';
import { ErroreCrm } from './crm-ops.js';
import type { Notificatore } from './notifiche.js';
import { normalizzaEmail, normalizzaPiva } from './sql.js';
import type { DatiDocumento } from './transito.js';

export type MotivoNonCollegato =
  | 'senza_identificativi'
  | 'cliente_ambiguo'
  | 'campi_non_affidabili'
  | 'attivita_mancante'
  | 'voce_business_mancante'
  | 'nome_mancante'
  | 'clickup_rifiutato';

export type EsitoCliente =
  | { esito: 'trovato' | 'creato'; clienteTaskId: string }
  | { esito: 'saltato'; motivo: MotivoNonCollegato };

export interface DepsClientiPagamenti {
  /** Corsia background (il worker): mai la corsia del portale. Senza cache: ogni chiamata legge ClickUp. */
  api: ClickUpApi;
  crm: CrmConfig;
  /** Solo per il registro operazioni. */
  pool: Interrogabile;
  notif: Notificatore;
  /** Solo codici e id: mai valori. */
  log: { error(o: object, msg: string): void };
  /** Riferimento tecnico del documento (ref) e fonte (stripe, gocardless): compaiono negli avvisi e nel registro, non sono dati di persone. */
  ref: string;
  fonte: string;
}

/** Campo normalizzato come nel portale (stessa validazione); un valore non valido (es. partita IVA estera) vale "assente", mai un errore e mai il valore nei messaggi. */
function normalizzato(campo: CampoCliente, v: unknown, max: number): string | null {
  if (typeof v !== 'string' || v.trim() === '') return null;
  try {
    return normalizzaCampi<CampoCliente>({ [campo]: v.trim().slice(0, max) }, { creazione: false, nonSvuotabili: [] })[campo] ?? null;
  } catch (e) {
    if (e instanceof ErroreCrm) return null;
    throw e;
  }
}

const testoPulito = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** Indirizzo della fonte (via, cap, città, provincia, paese) su una riga sola. */
function indirizzoDi(v: unknown): string | null {
  if (!v || typeof v !== 'object') return null;
  const a = v as Record<string, unknown>;
  const cittaCap = [testoPulito(a.cap), testoPulito(a.citta)].filter(Boolean).join(' ');
  const prov = testoPulito(a.provincia);
  const riga = [testoPulito(a.via), prov && cittaCap ? `${cittaCap} (${prov})` : cittaCap || prov, testoPulito(a.paese)].filter(Boolean).join(', ');
  return normalizzato('indirizzo', riga, LUNGHEZZE.indirizzo);
}

/** Dati della scheda da creare, già normalizzati; i campi non validi o assenti non ci sono. */
interface DatiScheda {
  nome: string;
  azienda?: string;
  partitaIva?: string;
  email?: string;
  indirizzo?: string;
}

export interface Identificativi {
  piva: string | null;
  email: string | null;
  scheda: Partial<DatiScheda>;
}

/** P.IVA ed email (normalizzate come nei doppioni, #96) e dati per una scheda nuova, dal cliente in transito. Mai nei log. */
export function identificativiDi(dati: Pick<DatiDocumento, 'cliente'>): Identificativi {
  const c = dati.cliente as Record<string, unknown>;
  const piva = normalizzaPiva(normalizzato('partita_iva', c.partita_iva, LUNGHEZZE.partita_iva));
  const mailValida = normalizzato('email', c.email, LUNGHEZZE.email);
  const email = mailValida ? normalizzaEmail(mailValida) : null;
  // Titolo della scheda: ragione sociale se c'è, altrimenti il nome. Azienda = ragione sociale; per Stripe (un solo nome) solo se c'è una P.IVA (cliente aziendale).
  const ragione = normalizzato('azienda', c.ragione_sociale, LUNGHEZZE.nome);
  const nome = normalizzato('nome', c.nome, LUNGHEZZE.nome);
  const titolo = ragione ?? nome ?? undefined;
  const azienda = ragione ?? (piva ? (normalizzato('azienda', c.nome, LUNGHEZZE.azienda) ?? undefined) : undefined);
  const indirizzo = indirizzoDi(c.indirizzo) ?? undefined;
  return {
    piva,
    email,
    scheda: { ...(titolo ? { nome: titolo } : {}), ...(azienda ? { azienda } : {}), ...(piva ? { partitaIva: piva } : {}), ...(email ? { email } : {}), ...(indirizzo ? { indirizzo } : {}) },
  };
}

/**
 * Cerca la scheda del cliente di un pagamento e, se manca, la crea. `attivita` è l'attività del documento (id dello spazio, #73): serve alla voce Business
 * della scheda nuova. Non scrive nel DB altro che il registro operazioni. Lancia solo per un guasto di ClickUp (da ritentare al giro dopo).
 */
export async function cercaOCreaCliente(dati: Pick<DatiDocumento, 'cliente'>, attivita: string | null, deps: DepsClientiPagamenti): Promise<EsitoCliente> {
  const salta = (motivo: MotivoNonCollegato, dettaglio?: string, extra: Record<string, string | number> = {}): EsitoCliente => {
    deps.notif.anomalia('pagamento_cliente_non_collegato', {
      ref: deps.ref,
      fonte: deps.fonte,
      causa: motivo,
      ...(dettaglio ? { dettaglio } : {}),
      ...extra,
      azione: 'collegare la scheda cliente alla task del documento a mano in ClickUp (o crearla in CLIENTI)',
    });
    return { esito: 'saltato', motivo };
  };
  try {
    return await cerca(dati, attivita, deps, salta);
  } catch (e) {
    // Un 4xx (diverso da 429) è una richiesta rifiutata per questo cliente (lista o valore): si segnala e il documento va avanti. Il resto è ClickUp non disponibile: sale.
    if (erroreDefinitivo(e)) return salta('clickup_rifiutato', undefined, { status: (e as ErroreClickUp).status });
    throw e;
  }
}

async function cerca(dati: Pick<DatiDocumento, 'cliente'>, attivita: string | null, deps: DepsClientiPagamenti, salta: (m: MotivoNonCollegato, dettaglio?: string) => EsitoCliente): Promise<EsitoCliente> {
  const { api, crm } = deps;
  const lista = crm.clientiListId;
  if (!lista) return salta('campi_non_affidabili', 'lista_clienti_non_configurata');
  const { piva, email, scheda } = identificativiDi(dati);
  if (!piva && !email) return salta('senza_identificativi');

  // Campi della lista CLIENTI per nome: quelli con cui si cerca devono essere affidabili (trovati, non ambigui, di tipo atteso), altrimenti non si può escludere una scheda già presente.
  const risolti = await scopriCampiCliente(api, crm);
  const perCercare: ChiaveCampoCliente[] = [...(piva ? (['partitaIva'] as const) : []), ...(email ? (['email'] as const) : [])];
  const cerca = campiAffidabili(risolti, perCercare);
  const nomiScartati = (s: { campo: string; motivo: string }[]) => s.map((x) => `${x.campo}:${x.motivo}`).join(',');
  if (cerca.scartati.length) return salta('campi_non_affidabili', nomiScartati(cerca.scartati));

  // Ricerca: tutte le schede non archiviate in ClickUp (lo stato "archiviato" della lista conta come presente, #98), niente cache.
  const trovate = new Set<string>();
  for (const t of await api.elencaTaskCrm(lista, { soloPadri: true, archiviate: false })) {
    if (t.archiviata || t.parent) continue;
    if (piva && cerca.ids.partitaIva && normalizzaPiva(testoDi(t.campi[cerca.ids.partitaIva])) === piva) trovate.add(t.id);
    if (email && cerca.ids.email && normalizzaEmail(testoDi(t.campi[cerca.ids.email])) === email) trovate.add(t.id);
  }
  if (trovate.size > 1) return salta('cliente_ambiguo');
  const gia = [...trovate][0];
  if (gia) return { esito: 'trovato', clienteTaskId: gia };

  // Non c'è: si crea, ma solo con tutto in regola (nome, attività con la sua voce, campi da scrivere affidabili).
  if (!scheda.nome) return salta('nome_mancante');
  if (!attivita) return salta('attivita_mancante');
  const daScrivere: ChiaveCampoCliente[] = [
    'business',
    ...(scheda.azienda ? (['azienda'] as const) : []),
    ...(scheda.partitaIva ? (['partitaIva'] as const) : []),
    ...(scheda.email ? (['email'] as const) : []),
    ...(scheda.indirizzo ? (['indirizzo'] as const) : []),
  ];
  const scrivibili = campiAffidabili(risolti, daScrivere);
  if (scrivibili.scartati.length) return salta('campi_non_affidabili', nomiScartati(scrivibili.scartati));
  const { nomi } = await nomiDellAttivita(api, attivita);
  const voce = opzionePerNome(risolti.campoBusiness, nomi);
  if (!voce || !scrivibili.ids.business) return salta('voce_business_mancante');

  const campi: NuovaTask['campi'] = [{ id: scrivibili.ids.business, value: voce }];
  const aggiungi = (k: ChiaveCampoCliente, v: string | undefined) => {
    const id = scrivibili.ids[k];
    if (id && v) campi.push({ id, value: v });
  };
  aggiungi('azienda', scheda.azienda);
  aggiungi('partitaIva', scheda.partitaIva);
  aggiungi('email', scheda.email);
  aggiungi('indirizzo', scheda.indirizzo);
  const id = await api.creaTask(lista, { nome: scheda.nome, descrizione: '', campi, stato: STATO_CLIENTE_NUOVO });
  await registra(deps, id, attivita, ['nome', ...daScrivere]);
  return { esito: 'creato', clienteTaskId: id };
}

/** Registro operazioni dopo la creazione: id della task e NOMI dei campi scritti, mai valori (#96). Se non si scrive la scheda resta e l'errore va nel log senza dati. */
async function registra(deps: DepsClientiPagamenti, id: string, attivita: string, campi: string[]): Promise<void> {
  try {
    await scriviAudit(deps.pool, {
      chi: `servizio:${deps.fonte}`,
      azione: 'cliente.creato',
      oggetto: id,
      business: attivita,
      dettagli: { origine: 'pagamento', campi },
    });
  } catch (e) {
    deps.log.error({ evento: 'crm_audit_non_scritto', azione: 'cliente.creato', pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
  }
}

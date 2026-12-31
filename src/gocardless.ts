import { createHmac } from 'node:crypto';
import type pg from 'pg';
import type { GcTrigger, Tipo } from './config.js';
import { hmacUguale } from './auth.js';
import { inTransazione } from './db.js';
import { ErroreTotale, riserva, type Documento } from './documenti.js';
import { businessAttivo } from './business.js';
import { ArchivioTransito, transitoProcesso, type DatiDocumento } from './transito.js';
import { ErroreMigrazioneMancante, avvisaMigrazioneMancante, giornoValido, oggiRoma, registraPagamento, traduciErrorePagamenti } from './pagamenti.js';
import { verificaPrimaDiRiservare, type ControlloFatture } from './fattura-controllo.js';
import { Rifiuto, type Elaboratore } from './eventi.js';
import type { Notificatore } from './notifiche.js';

type Obj = Record<string, any>;

export interface GcApi {
  pagamento(id: string): Promise<Obj>;
  mandato(id: string): Promise<Obj>;
  cliente(id: string): Promise<Obj>;
  abbonamento(id: string): Promise<Obj>;
  /** Pagamenti con lo stato dato creati dopo `dal` (per la riconciliazione). */
  pagamentiPerStato(stato: string, dal: Date): Promise<Obj[]>;
}

/** Risposta di errore di GoCardless: lo stato HTTP serve a riconoscere il permesso mancante (403). */
export class ErroreGc extends Error {
  constructor(
    message: string,
    readonly stato: number,
  ) {
    super(message);
  }
}

/** Pagine da 500 eventi lette al massimo: oltre, il controllo non è riuscito. */
export const MAX_PAGINE_EVENTI_GC = 20;

/** Solo per il controllo giornaliero dei pagamenti senza fattura: lettura (GET) degli eventi dei pagamenti con una data azione. */
export interface GcElenco {
  eventiPagamenti(azione: string, dal: Date, al: Date): Promise<Obj[]>;
}

/** Webhook-Signature = HMAC-SHA256 esadecimale del body grezzo. */
export function firmaGcValida(body: Buffer, firma: string | undefined, segreto: string): boolean {
  if (!firma || !/^[0-9a-f]{64}$/i.test(firma)) return false;
  const atteso = createHmac('sha256', segreto).update(body).digest();
  return hmacUguale(Buffer.from(firma, 'hex'), atteso);
}

export function creaGc(apiUrl: string, token: string, fetchFn: typeof fetch = fetch): GcApi & GcElenco {
  async function get(path: string): Promise<Obj> {
    const res = await fetchFn(`${apiUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}`, 'GoCardless-Version': '2015-07-06', Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new ErroreGc(`GoCardless GET ${path.split('?')[0]} -> ${res.status}`, res.status);
    return (await res.json()) as Obj;
  }
  return {
    pagamento: async (id) => (await get(`/payments/${encodeURIComponent(id)}`)).payments,
    mandato: async (id) => (await get(`/mandates/${encodeURIComponent(id)}`)).mandates,
    cliente: async (id) => (await get(`/customers/${encodeURIComponent(id)}`)).customers,
    abbonamento: async (id) => (await get(`/subscriptions/${encodeURIComponent(id)}`)).subscriptions,
    async eventiPagamenti(azione, dal, al) {
      const out: Obj[] = [];
      let after: string | undefined;
      for (let i = 0; i < MAX_PAGINE_EVENTI_GC; i++) {
        const q = new URLSearchParams({ resource_type: 'payments', action: azione, 'created_at[gte]': dal.toISOString(), 'created_at[lte]': al.toISOString(), limit: '500' });
        if (after) q.set('after', after);
        const r = await get(`/events?${q}`);
        out.push(...(r.events as Obj[]));
        after = r.meta?.cursors?.after ?? undefined;
        if (!after) return out;
      }
      throw new Error('troppi eventi: tetto di pagine superato');
    },
    async pagamentiPerStato(stato, dal) {
      const out: Obj[] = [];
      let after: string | undefined;
      for (let i = 0; i < 100; i++) {
        const q = new URLSearchParams({ status: stato, 'created_at[gte]': dal.toISOString(), limit: '500' });
        if (after) q.set('after', after);
        const r = await get(`/payments?${q}`);
        out.push(...(r.payments as Obj[]));
        after = r.meta?.cursors?.after ?? undefined;
        if (!after) break;
      }
      return out;
    },
  };
}

/** Stati del pagamento compatibili con l'azione scelta come trigger. */
export const STATI_OK: Record<GcTrigger, string[]> = { confirmed: ['confirmed', 'paid_out'], paid_out: ['paid_out'] };

/** Pagamento tornato indietro o rimborsato: serve una nota di credito se la fattura era già stata emessa. */
const CORREZIONI: Record<string, string[]> = {
  payments: ['charged_back', 'late_failure_settled', 'chargeback_settled'],
  refunds: ['created', 'paid', 'refund_settled'],
};

export function refGc(paymentId: string, tipo: Tipo) {
  return `gocardless|${paymentId}|${tipo}`;
}

/** Data dell'incasso (Europe/Rome): quella dell'evento paid_out; per gli eventi sintetici della riconciliazione la data di addebito del pagamento; altrimenti oggi. */
function dataIncasso(eventoCreatoIl: unknown, dataAddebito: unknown): string {
  if (typeof eventoCreatoIl === 'string' && !Number.isNaN(Date.parse(eventoCreatoIl))) return oggiRoma(new Date(eventoCreatoIl));
  if (giornoValido(dataAddebito)) return dataAddebito;
  return oggiRoma();
}

/** Cliente e riga di un pagamento GoCardless, come passano in transito (#81): mai nel DB. */
export function datiDaGc(p: Obj, c: Obj): DatiDocumento {
  const nome = c.company_name || [c.given_name, c.family_name].filter(Boolean).join(' ') || undefined;
  return {
    cliente: {
      [c.company_name ? 'ragione_sociale' : 'nome']: nome,
      email: c.email ?? undefined,
      indirizzo: { via: [c.address_line1, c.address_line2].filter(Boolean).join(', ') || undefined, citta: c.city ?? undefined, cap: c.postal_code ?? undefined, paese: c.country_code ?? undefined },
    },
    righe: [{ descrizione: p.description ?? 'Pagamento', importo: p.amount / 100 }],
  };
}

/** Rilegge da GoCardless i dati di un documento già riservato quando l'archivio in RAM non li ha più (riavvio, scadenza, #81). undefined se non è un documento GoCardless. */
export async function rileggiDatiGc(api: GcApi, d: Pick<Documento, 'payload'>): Promise<DatiDocumento | undefined> {
  const pid = (d.payload.dati_fonte as { gocardless?: { payment_id?: string } } | undefined)?.gocardless?.payment_id;
  if (!pid) return undefined;
  const p = await api.pagamento(pid);
  const m = await api.mandato(p.links.mandate);
  return datiDaGc(p, await api.cliente(m.links.customer));
}

export function elaboratoreGc(deps: { pool: pg.Pool; api: GcApi; tipo: Tipo; trigger: GcTrigger; notif: Notificatore; businessPredefinito?: string; transito?: ArchivioTransito; /** Come per Stripe (#4, #117). */ controlloFatture?: ControlloFatture }): Elaboratore {
  const transito = deps.transito ?? transitoProcesso;
  return async (raw, giro) => {
    const ev = raw as Obj;
    if (CORREZIONI[ev.resource_type]?.includes(ev.action)) {
      const pid = ev.links?.payment ?? null;
      deps.notif.anomalia('gc_correzione_da_fare', { evento: String(ev.id), risorsa: ev.resource_type, azione_gc: ev.action, pagamento: pid, azione: 'valutare nota di credito' });
      return 'fatto';
    }
    if (ev.resource_type !== 'payments' || ev.action !== deps.trigger) return 'fatto';
    const pid = ev.links?.payment;
    if (typeof pid !== 'string') throw new Rifiuto('gc_evento_senza_pagamento', { evento: String(ev.id) });
    // Eventi duplicati e fuori ordine: si decide sullo stato corrente letto dall'API.
    const p = await deps.api.pagamento(pid);
    if (!STATI_OK[deps.trigger].includes(p.status)) {
      deps.notif.anomalia('gc_stato_incoerente', { pagamento: pid, stato: String(p.status) });
      return 'fatto';
    }
    if (String(p.currency).toUpperCase() !== 'EUR') throw new Rifiuto('gc_valuta_non_eur', { pagamento: pid });
    if (!(p.amount > 0)) return 'fatto';
    const m = await deps.api.mandato(p.links.mandate);
    const c = await deps.api.cliente(m.links.customer);
    // Business: pagamento, poi abbonamento (i pagamenti degli abbonamenti non hanno metadata propri), mandato, cliente, default.
    let business: string | null = p.metadata?.business ?? null;
    if (!business && p.links?.subscription) business = (await deps.api.abbonamento(p.links.subscription)).metadata?.business ?? null;
    business = business ?? m.metadata?.business ?? c.metadata?.business ?? deps.businessPredefinito ?? null;
    if (!business) throw new Rifiuto('gc_business_mancante', { pagamento: pid, azione: 'aggiungere metadata.business o GC_BUSINESS_PREDEFINITO' });
    const dati = datiDaGc(p, c);
    const payload = { dati_fonte: { gocardless: { payment_id: pid, subscription_id: p.links?.subscription ?? null } } };
    // Attività valida (#4): un id sconosciuto o archiviato non crea documenti; l'evento si ritenta dopo la correzione.
    if (!(await businessAttivo(deps.pool, business))) throw new Rifiuto('gc_business_non_attivo', { pagamento: pid, attivita: business, azione: 'attività sconosciuta o archiviata: controllare metadata.business o GC_BUSINESS_PREDEFINITO' });
    // Lo stato "pagata" si segna solo all'incasso reale, cioè al versamento (paid_out, #26): con un altro trigger (es. confirmed) il denaro non è ancora arrivato
    // e la fattura resta non pagata. Documento e incasso nella stessa transazione: un ritentativo (o la riconciliazione) non duplica niente (riferimento_esterno).
    if (deps.tipo === 'fattura') await verificaPrimaDiRiservare(deps.pool, refGc(pid, deps.tipo), deps.controlloFatture, { evento: String(ev.id), pagamento: pid }, giro);
    let esito;
    let daCreare = false;
    try {
      esito = await inTransazione(deps.pool, async (db) => {
        const d = await riserva(db, { ref: refGc(pid, deps.tipo), tipo: deps.tipo, fonte: 'gocardless', business, payload, righe: dati.righe });
        daCreare = d.stato === 'riservato';
        if (deps.trigger !== 'paid_out' || d.tipo !== 'fattura') return undefined;
        if (d.stato === 'annullato') return 'annullato' as const;
        return registraPagamento(db, d.id, { importo: p.amount / 100, data: dataIncasso(ev.created_at, p.charge_date), metodo: 'gocardless', riferimento: `gocardless:${pid}`, da: 'servizio:gocardless' });
      });
    } catch (e) {
      // Se qualcosa va storto la transazione torna indietro: il numero non resta bruciato e l'evento si ritenta (fail closed, #4).
      if (e instanceof ErroreTotale) throw new Rifiuto('gc_totale_non_calcolabile', { pagamento: pid, azione: 'importo non valido: nessun documento emesso' });
      const t = traduciErrorePagamenti(e);
      if (t instanceof ErroreMigrazioneMancante) avvisaMigrazioneMancante(deps.notif, { fonte: 'gocardless', evento: String(ev.id) });
      throw t;
    }
    // Dopo il commit: cliente e riga in RAM cifrata fino alla creazione della task (#81); se non ci sono più, il worker li rilegge da GoCardless.
    if (daCreare) transito.metti(refGc(pid, deps.tipo), dati);
    if (esito === 'annullato') deps.notif.anomalia('gc_incasso_su_documento_annullato', { evento: String(ev.id), pagamento: pid });
    // Già pagata in altro modo (es. segnata dal portale prima del webhook): l'incasso è registrato ma lo stato resta com'è. Da guardare a mano.
    else if (esito?.inserito && !esito.aggiornato) deps.notif.anomalia('gc_incasso_su_fattura_gia_pagata', { evento: String(ev.id), pagamento: pid });
    return 'fatto';
  };
}

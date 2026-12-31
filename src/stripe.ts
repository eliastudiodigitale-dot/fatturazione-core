import Stripe from 'stripe';
import type pg from 'pg';
import type { FastifyBaseLogger } from 'fastify';
import type { Tipo } from './config.js';
import { inTransazione } from './db.js';
import { ErroreTotale, riserva, type Documento, type Payload } from './documenti.js';
import { businessAttivo } from './business.js';
import { ArchivioTransito, transitoProcesso, type DatiDocumento } from './transito.js';
import { avvisaMigrazioneMancante, oggiRoma, registraPagamento, traduciErrorePagamenti, ErroreMigrazioneMancante } from './pagamenti.js';
import { verificaPrimaDiRiservare, type ControlloFatture } from './fattura-controllo.js';
import { Rifiuto, type Elaboratore, type Giro } from './eventi.js';
import type { Notificatore } from './notifiche.js';

/** Riga in centesimi già al netto degli sconti. */
export type RigaCent = { descrizione: string; centesimi: number };
type Cliente = Record<string, unknown>;
type Obj = Record<string, any>;

/** Ciò che serve da Stripe (chiave ristretta in sola lettura). Nei test si sostituisce. */
export interface StripeApi {
  /** Verifica la firma sul body grezzo e restituisce l'evento; lancia se non valida. */
  verifica(body: Buffer, firma: string): Promise<{ id: string; type: string; created?: number; livemode?: boolean; account?: string; context?: string; data: { object: unknown } }>;
  // `ctx` = account dell'organizzazione su cui leggere (Stripe-Context), obbligatorio con la chiave di organizzazione.
  /** true se il payment_intent è collegato a una invoice (allora vale solo invoice.paid). */
  piHaFattura(piId: string, ctx?: string): Promise<boolean>;
  righeFattura(invoiceId: string, ctx?: string): Promise<RigaCent[]>;
  clienteDaCharge(chargeId: string, ctx?: string): Promise<Cliente>;
  /** metadata.business del prodotto Stripe (impostato una volta per prodotto). */
  businessDaProdotto(productId: string, ctx?: string): Promise<string | undefined>;
  /** Invoice per intero (per rileggere cliente e righe dopo un riavvio, quando l'archivio in RAM non le ha più, #81). */
  fattura(invoiceId: string, ctx?: string): Promise<Obj>;
  /** PaymentIntent per intero (come sopra, per i pagamenti senza invoice). */
  paymentIntent(piId: string, ctx?: string): Promise<Obj>;
}

/** Riferimento del documento di un incasso Stripe (id della invoice o del payment intent): la stessa regola per il webhook e per il controllo giornaliero. */
export const refStripe = (idOggetto: string, tipo: Tipo): string => `stripe|${idOggetto}|${tipo}`;

/** Eventi da cui nasce un documento. */
export const EVENTI_INCASSO = ['invoice.paid', 'payment_intent.succeeded'];

/** La parte della regola che si decide dal solo oggetto dell'evento: invoice pagata di importo positivo, o pagamento senza invoice di importo positivo. */
export function daFatturare(tipoEvento: string, o: Obj): boolean {
  if (tipoEvento === 'invoice.paid') return o.status === 'paid' && (o.total ?? 0) > 0;
  if (tipoEvento === 'payment_intent.succeeded') return !o.invoice && o.amount_received > 0;
  return false;
}

export type EventoStripe = { id: string; type: string; created: number; livemode?: boolean; account?: string; data: { object: Obj } };
/** Pagine da 100 eventi lette al massimo per account: oltre, il controllo non è riuscito. */
export const MAX_PAGINE_EVENTI_STRIPE = 20;
export class ErroreTetto extends Error {
  constructor() {
    super('troppi eventi: tetto di pagine superato');
  }
}

/** Solo per il controllo giornaliero dei pagamenti senza fattura: lettura (GET) degli eventi di incasso, tra due istanti in secondi. */
export interface StripeElenco {
  eventiIncassi(dal: number, al: number, ctx?: string): Promise<EventoStripe[]>;
}

/** ID dei prodotti delle righe di una invoice (campo diverso tra versioni API). */
export function prodottiRighe(righe: Obj[]): string[] {
  const ids = righe.map((l) => l.price?.product ?? l.pricing?.price_details?.product ?? l.plan?.product).map((p) => (typeof p === 'string' ? p : p?.id)).filter(Boolean);
  return [...new Set(ids as string[])];
}

/** Importo netto di una riga di invoice: amount meno gli sconti applicati alla riga. */
export function nettoRiga(l: Obj): number {
  const sconti = (l.discount_amounts ?? []).reduce((s: number, d: Obj) => s + (d.amount ?? 0), 0);
  return (l.amount ?? 0) - sconti;
}

export function indirizzoStripe(a: Obj | null | undefined) {
  if (!a) return undefined;
  return { via: [a.line1, a.line2].filter(Boolean).join(', ') || undefined, cap: a.postal_code ?? undefined, citta: a.city ?? undefined, provincia: a.state ?? undefined, paese: a.country ?? undefined };
}

/** Partita IVA / codice fiscale dai tax id del cliente Stripe (eu_vat, it_cf...). */
export function idFiscaliStripe(ids: Obj[] | null | undefined) {
  const out: { partita_iva?: string; codice_fiscale?: string } = {};
  for (const t of ids ?? []) {
    if (t.type === 'eu_vat' && typeof t.value === 'string') out.partita_iva = t.value.replace(/^IT/, '');
    if ((t.type === 'it_cf' || t.type === 'it_tin') && typeof t.value === 'string') out.codice_fiscale = t.value;
  }
  return out;
}

/** Cliente di un pagamento senza invoice: prima i dati del Customer (ragione sociale, indirizzo, tax id), poi quelli del pagamento. */
export function clienteDaPagamento(ch: Obj, cust?: Obj | null) {
  const c = cust && !cust.deleted ? cust : undefined;
  const b = ch.billing_details ?? {};
  const idCliente = typeof ch.customer === 'string' ? ch.customer : (ch.customer?.id ?? undefined);
  return {
    nome: c?.name ?? b.name ?? undefined,
    email: c?.email ?? b.email ?? undefined,
    indirizzo: indirizzoStripe(c?.address ?? b.address),
    ...idFiscaliStripe(c?.tax_ids?.data),
    stripe_customer: idCliente,
  };
}

const numeroOnullo = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

export function creaStripe(apiKey: string, webhookSecret: string, opzioni: Stripe.StripeConfig = {}): StripeApi & StripeElenco {
  const s = new Stripe(apiKey, { maxNetworkRetries: 2, timeout: 15_000, ...opzioni });
  const opz = (ctx?: string) => (ctx ? { stripeContext: ctx } : {});
  return {
    async verifica(body, firma) {
      const ev = await s.webhooks.constructEventAsync(body, firma, webhookSecret);
      return ev as unknown as Awaited<ReturnType<StripeApi['verifica']>>;
    },
    async eventiIncassi(dal, al, ctx) {
      const out: EventoStripe[] = [];
      let dopo: string | undefined;
      for (let i = 0; i < MAX_PAGINE_EVENTI_STRIPE; i++) {
        const r = await s.events.list({ types: EVENTI_INCASSO, created: { gte: dal, lte: al }, limit: 100, ...(dopo ? { starting_after: dopo } : {}) }, opz(ctx));
        out.push(...(r.data as unknown as EventoStripe[]));
        if (!r.has_more) return out;
        dopo = r.data.at(-1)?.id;
        if (!dopo) break;
      }
      throw new ErroreTetto();
    },
    async piHaFattura(piId, ctx) {
      const r = await s.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: piId }, limit: 1 }, opz(ctx));
      return r.data.length > 0;
    },
    async righeFattura(id, ctx) {
      const out: RigaCent[] = [];
      for await (const l of s.invoices.listLineItems(id, { limit: 100 }, opz(ctx))) out.push({ descrizione: l.description ?? 'Voce', centesimi: nettoRiga(l as unknown as Obj) });
      return out;
    },
    async businessDaProdotto(id, ctx) {
      const p = await s.products.retrieve(id, {}, opz(ctx));
      return p.metadata?.business || undefined;
    },
    async fattura(id, ctx) {
      return (await s.invoices.retrieve(id, {}, opz(ctx))) as unknown as Obj;
    },
    async paymentIntent(id, ctx) {
      return (await s.paymentIntents.retrieve(id, {}, opz(ctx))) as unknown as Obj;
    },
    async clienteDaCharge(chargeId, ctx) {
      const ch = await s.charges.retrieve(chargeId, {}, opz(ctx));
      const idCliente = typeof ch.customer === 'string' ? ch.customer : (ch.customer?.id ?? undefined);
      // Pagamento senza invoice: P.IVA, ragione sociale e indirizzo stanno sul Customer, non sul pagamento.
      const cust = idCliente ? await s.customers.retrieve(idCliente, { expand: ['tax_ids'] }, opz(ctx)) : undefined;
      return clienteDaPagamento(ch as unknown as Obj, cust as unknown as Obj | undefined);
    },
  };
}

/** Cliente e righe di una invoice pagata, come passano in transito (#81): mai nel DB. */
export function datiDaInvoice(o: Obj, righe: RigaCent[]): DatiDocumento {
  return {
    cliente: {
      nome: o.customer_name ?? undefined,
      email: o.customer_email ?? undefined,
      indirizzo: indirizzoStripe(o.customer_address),
      ...idFiscaliStripe(o.customer_tax_ids),
    },
    righe: righe.map((r) => ({ descrizione: r.descrizione, importo: r.centesimi / 100 })),
  };
}

/** Cliente e riga di un pagamento senza invoice. */
export function datiDaPagamento(o: Obj, cliente: Cliente): DatiDocumento {
  return { cliente, righe: [{ descrizione: o.description ?? 'Pagamento', importo: (o.amount_received ?? 0) / 100 }] };
}

/**
 * Rilegge da Stripe i dati di un documento già riservato quando l'archivio in RAM non li ha più (riavvio, scadenza, #81): invoice o payment intent
 * indicati in dati_fonte.stripe. undefined se il documento non è di Stripe o non c'è modo di ritrovarli.
 */
export async function rileggiDatiStripe(api: StripeApi, d: Pick<Documento, 'payload'>): Promise<DatiDocumento | undefined> {
  const f = (d.payload.dati_fonte as { stripe?: { invoice_id?: string; payment_intent_id?: string; account?: string | null } } | undefined)?.stripe;
  if (!f) return undefined;
  const ctx = f.account ?? undefined;
  if (f.invoice_id) {
    const o = await api.fattura(f.invoice_id, ctx);
    let righe: RigaCent[] = (o.lines?.data ?? []).map((l: Obj) => ({ descrizione: l.description ?? 'Voce', centesimi: nettoRiga(l) }));
    if (o.lines?.has_more || righe.length === 0) righe = await api.righeFattura(f.invoice_id, ctx);
    return datiDaInvoice(o, righe);
  }
  if (f.payment_intent_id) {
    const o = await api.paymentIntent(f.payment_intent_id, ctx);
    const charge = typeof o.latest_charge === 'string' ? o.latest_charge : o.latest_charge?.id;
    if (!charge) return undefined;
    return datiDaPagamento(o, await api.clienteDaCharge(charge, ctx));
  }
  return undefined;
}

/** Eventi che non generano documenti ma richiedono una nota di credito o un controllo manuale. */
const EVENTI_CORREZIONE = new Set(['charge.refunded', 'charge.dispute.created', 'credit_note.created', 'invoice.marked_uncollectible']);

export function elaboratoreStripe(deps: {
  pool: pg.Pool;
  api: StripeApi;
  tipo: Tipo;
  log: FastifyBaseLogger;
  notif: Notificatore;
  livemode: boolean;
  businessPredefinito?: string;
  /** Un account Stripe per attività (organizzazione): l'account che ha incassato decide l'attività. */
  businessPerAccount?: Record<string, string>;
  /** Con la chiave di organizzazione ogni lettura va fatta "per conto" dell'account dell'evento. */
  chiaveOrganizzazione?: boolean;
  /** Archivio in RAM per cliente e righe fino alla creazione della task; se manca si usa quello del processo. */
  transito?: ArchivioTransito;
  /** Numeri di fattura in ClickUp contro il contatore, prima di riservare (#4, #117). Manca = ClickUp non configurato. */
  controlloFatture?: ControlloFatture;
}): Elaboratore {
  const transito = deps.transito ?? transitoProcesso;
  const euro = (c: number) => c / 100;
  /** Riserva il numero e, se il documento è una fattura (#15), registra l'incasso nella stessa transazione: o c'è tutto o niente, e un ritentativo non duplica (riferimento_esterno). */
  async function riservaEIncassa(r: { ref: string; business: string; payload: Payload; dati: DatiDocumento }, incasso: { riferimento: string; importo: number; secondi?: number; evento: string }, giro?: Giro) {
    // Attività valida (#4): un id sconosciuto o archiviato non crea documenti; l'evento si ritenta dopo la correzione.
    if (!(await businessAttivo(deps.pool, r.business))) throw new Rifiuto('stripe_business_non_attivo', { evento: incasso.evento, attivita: r.business, azione: 'attività sconosciuta o archiviata: controllare STRIPE_BUSINESS_PER_ACCOUNT o metadata.business' });
    // Prima di un numero nuovo (mai per una ref già riservata): se ClickUp non torna col contatore l'evento resta in coda.
    if (deps.tipo === 'fattura') await verificaPrimaDiRiservare(deps.pool, r.ref, deps.controlloFatture, { evento: incasso.evento }, giro);
    let esito;
    let daCreare = false;
    try {
      esito = await inTransazione(deps.pool, async (c) => {
        const d = await riserva(c, { ref: r.ref, tipo: deps.tipo, fonte: 'stripe', business: r.business, payload: r.payload, righe: r.dati.righe });
        daCreare = d.stato === 'riservato';
        if (d.tipo !== 'fattura') return undefined; // le proforme non si pagano (PAGAMENTI_TIPO_DOCUMENTO=proforma: nessun incasso da segnare)
        if (d.stato === 'annullato') return 'annullato' as const;
        // Data dell'incasso a Roma: l'istante in cui Stripe ha segnato il pagamento, altrimenti quello dell'evento, altrimenti oggi.
        return registraPagamento(c, d.id, { importo: incasso.importo, data: oggiRoma(incasso.secondi ? new Date(incasso.secondi * 1000) : new Date()), metodo: 'stripe', riferimento: incasso.riferimento, da: 'servizio:stripe' });
      });
    } catch (e) {
      // Se qualcosa va storto la transazione torna indietro: il numero non resta bruciato e l'evento si ritenta (fail closed, #4).
      if (e instanceof ErroreTotale) throw new Rifiuto('stripe_totale_non_calcolabile', { evento: incasso.evento, azione: 'importi delle righe non validi: nessun documento emesso' });
      const t = traduciErrorePagamenti(e);
      if (t instanceof ErroreMigrazioneMancante) avvisaMigrazioneMancante(deps.notif, { fonte: 'stripe', evento: incasso.evento });
      throw t;
    }
    // Dopo il commit: cliente e righe in RAM cifrata fino alla creazione della task (#81); se non ci sono più, il worker li rilegge da Stripe.
    if (daCreare) transito.metti(r.ref, r.dati);
    // Il documento esiste ma è annullato: l'incasso non si registra. Va guardato a mano.
    if (esito === 'annullato') deps.notif.anomalia('stripe_incasso_su_documento_annullato', { evento: incasso.evento, riferimento: incasso.riferimento });
    // Già pagata in altro modo (es. segnata dal portale prima del webhook): l'incasso è registrato ma lo stato resta com'è. Da guardare a mano.
    else if (esito?.inserito && !esito.aggiornato) deps.notif.anomalia('stripe_incasso_su_fattura_gia_pagata', { evento: incasso.evento, riferimento: incasso.riferimento });
  }

  return async (raw, giro) => {
    const ev = raw as { id: string; type: string; created?: number; livemode?: boolean; account?: string; context?: string; data: { object: Obj } };
    const o = ev.data.object;
    const ctx = ev.context;
    const perAccount = ctx ? deps.businessPerAccount?.[ctx] : undefined;

    // Eventi di test in produzione (o live in un ambiente di prova): mai un numero.
    if (Boolean(ev.livemode) !== deps.livemode) {
      deps.log.warn({ evento: ev.id, livemode: ev.livemode }, 'evento Stripe di altra modalità: ignorato');
      return 'fatto';
    }
    if (ev.account) {
      deps.notif.anomalia('stripe_evento_account_collegato', { evento: ev.id });
      return 'fatto';
    }
    if (EVENTI_CORREZIONE.has(ev.type)) {
      deps.notif.anomalia('stripe_correzione_da_fare', { evento: ev.id, tipo_evento: ev.type, id_oggetto: String(o.id ?? ''), azione: 'valutare nota di credito' });
      return 'fatto';
    }

    if ((ev.type === 'invoice.paid' || ev.type === 'payment_intent.succeeded') && deps.chiaveOrganizzazione && !ctx)
      throw new Rifiuto('stripe_evento_senza_account', { evento: ev.id, azione: 'la destinazione degli eventi va creata a livello di organizzazione' });
    if ((ev.type === 'invoice.paid' || ev.type === 'payment_intent.succeeded') && ctx && deps.businessPerAccount && Object.keys(deps.businessPerAccount).length && !perAccount)
      throw new Rifiuto('stripe_account_sconosciuto', { evento: ev.id, account: ctx, azione: 'aggiungere l\'account a STRIPE_BUSINESS_PER_ACCOUNT' });

    if (ev.type === 'invoice.paid') {
      if (!daFatturare(ev.type, o)) {
        if (o.status === 'paid') deps.log.info({ evento: ev.id, invoice: o.id }, 'invoice a importo zero: nessun documento');
        return 'fatto';
      }
      const totale: number = o.total;
      if (String(o.currency).toLowerCase() !== 'eur') throw new Rifiuto('stripe_valuta_non_eur', { invoice: o.id });
      const iva = (o.tax ?? 0) + (o.total_taxes ?? []).reduce((s: number, t: Obj) => s + (t.amount ?? 0), 0);
      if (iva > 0) throw new Rifiuto('stripe_iva_presente', { invoice: o.id, azione: 'regime forfettario: togliere le tasse in Stripe' });
      if ((o.amount_paid ?? 0) !== totale) throw new Rifiuto('stripe_pagato_diverso_dal_totale', { invoice: o.id, pagato: o.amount_paid ?? 0, totale });
      let business: string | null = perAccount ?? o.metadata?.business ?? o.parent?.subscription_details?.metadata?.business ?? o.subscription_details?.metadata?.business ?? null;
      if (!business) {
        // Più attività sullo stesso account Stripe: metadata.business sul PRODOTTO, una volta sola.
        const prodotti = prodottiRighe(o.lines?.data ?? []);
        const trovati = [...new Set((await Promise.all(prodotti.map((p) => deps.api.businessDaProdotto(p, ctx)))).filter(Boolean))] as string[];
        if (trovati.length > 1) throw new Rifiuto('stripe_business_ambiguo', { invoice: o.id, attivita: trovati.join(','), azione: 'una invoice deve riguardare una sola attività' });
        business = trovati[0] ?? deps.businessPredefinito ?? null;
      }
      if (!business) throw new Rifiuto('stripe_business_mancante', { invoice: o.id, azione: 'aggiungere metadata business al prodotto in Stripe' });

      let righe: RigaCent[] = (o.lines?.data ?? []).map((l: Obj) => ({ descrizione: l.description ?? 'Voce', centesimi: nettoRiga(l) }));
      if (o.lines?.has_more || righe.length === 0) righe = await deps.api.righeFattura(o.id, ctx);
      const somma = righe.reduce((s, r) => s + r.centesimi, 0);
      if (somma !== totale) throw new Rifiuto('stripe_righe_diverse_dal_totale', { invoice: o.id, righe: somma, totale });

      await riservaEIncassa(
        {
          ref: refStripe(o.id, deps.tipo),
          business,
          payload: { dati_fonte: { stripe: { invoice_id: o.id, numero_stripe: o.number ?? null, account: ctx ?? null } } },
          dati: datiDaInvoice(o, righe),
        },
        { riferimento: `stripe:${o.id}`, importo: euro(o.amount_paid), secondi: numeroOnullo(o.status_transitions?.paid_at) ?? numeroOnullo(ev.created), evento: ev.id },
        giro,
      );
      return 'fatto';
    }

    if (ev.type === 'payment_intent.succeeded') {
      // Primo pagamento di un abbonamento: arrivano entrambi gli eventi; vale solo invoice.paid.
      if (o.invoice || (await deps.api.piHaFattura(o.id, ctx))) return 'fatto';
      if (String(o.currency).toLowerCase() !== 'eur') throw new Rifiuto('stripe_valuta_non_eur', { payment_intent: o.id });
      if (!daFatturare(ev.type, o)) return 'fatto';
      const business = perAccount ?? o.metadata?.business ?? deps.businessPredefinito ?? null;
      if (!business) throw new Rifiuto('stripe_business_mancante', { payment_intent: o.id, azione: 'aggiungere metadata.business o STRIPE_BUSINESS_PREDEFINITO' });
      const charge = typeof o.latest_charge === 'string' ? o.latest_charge : o.latest_charge?.id;
      if (!charge) throw new Rifiuto('stripe_charge_mancante', { payment_intent: o.id });
      const cliente = await deps.api.clienteDaCharge(charge, ctx);
      await riservaEIncassa(
        {
          ref: refStripe(o.id, deps.tipo),
          business,
          payload: { dati_fonte: { stripe: { payment_intent_id: o.id, account: ctx ?? null } } },
          dati: datiDaPagamento(o, cliente),
        },
        { riferimento: `stripe:${o.id}`, importo: euro(o.amount_received), secondi: numeroOnullo(ev.created), evento: ev.id },
        giro,
      );
      return 'fatto';
    }
    return 'fatto'; // altri tipi di evento: ignorati
  };
}

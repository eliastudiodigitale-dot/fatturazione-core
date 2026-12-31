// Controllo giornaliero dei pagamenti incassati senza fattura: se un webhook non arriva, qualcuno deve saperlo. SOLO AVVISO e sola lettura: su Stripe e
// GoCardless solo GET, nessuna emissione, nessun numero, nessuna scrittura su ClickUp. Si leggono gli stessi eventi che il webhook riceverebbe e si
// confrontano con `documenti` ed `eventi_ricevuti`. Negli avvisi solo id tecnici, date e id dell'attività: mai nomi, email né importi (#59, #63).
// Nel DB: gli avvisi (che fanno anche da memoria dei pagamenti già segnalati) e, in `impostazioni`, da quale giorno il controllo fallisce.
import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import type { GcTrigger, Tipo } from './config.js';
import { improntaAvviso, type ArchivioAvvisi } from './avvisi.js';
import { voceDi } from './avvisi-catalogo.js';
import { ErroreGc, STATI_OK, refGc, type GcApi, type GcElenco } from './gocardless.js';
import { oggiRoma } from './pagamenti.js';
import { daFatturare, refStripe, type StripeApi, type StripeElenco } from './stripe.js';

/** Si guardano gli incassi tra 14 giorni e 2 ore fa (Stripe rimanda dal pannello entro 15 giorni). */
export const GIORNI_CONTROLLO = 14;
export const MARGINE_MS = 2 * 3600_000;
/** Un evento ricevuto e non ancora elaborato è "in lavorazione" per questo tempo. */
const IN_LAVORAZIONE_MS = 24 * 3600_000;
const PER_AVVISO = 8;

export type Fonte = 'stripe' | 'gocardless';
export type EsitoControllo = { riuscito: boolean; senzaFattura: number };

interface Mancante {
  /** Id del pagamento (in_, pi_, PM). */
  id: string;
  evento: string;
  quando: Date;
  attivita: string | null;
  ricevuto: boolean;
}
interface Candidato extends Omit<Mancante, 'ricevuto'> {
  ref: string;
  /** Controllo che costa una lettura in più: si fa solo per chi risulta senza fattura. false = non va fatturato. */
  conferma: () => Promise<boolean>;
}

export interface DepsControlloPagamenti {
  pool: pg.Pool;
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>;
  archivio: ArchivioAvvisi;
  tipo: Tipo;
  stripe?: { api: StripeApi & StripeElenco; livemode: boolean; chiaveOrganizzazione: boolean; businessPerAccount: Record<string, string>; businessPredefinito?: string };
  gc?: { api: GcApi & GcElenco; trigger: GcTrigger; businessPredefinito?: string };
  ora?: () => Date;
}

const RE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const RE_ATTIVITA = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const idPulito = (x: unknown): string => (typeof x === 'string' && RE_ID.test(x) ? x : 'id_non_leggibile');
const attivitaValida = (x: unknown): string | null => (typeof x === 'string' && RE_ATTIVITA.test(x) ? x : null);

export function creaControlloPagamenti(d: DepsControlloPagamenti) {
  const ora = d.ora ?? (() => new Date());
  const chiaveStato = (fonte: Fonte) => `controllo-pagamenti.${fonte}`;

  async function leggiStato(fonte: Fonte): Promise<{ attivo_dal?: string; fallito_dal?: string | null }> {
    const r = await d.pool.query<{ valore: { attivo_dal?: string; fallito_dal?: string | null } }>('SELECT valore FROM impostazioni WHERE chiave = $1', [chiaveStato(fonte)]);
    return r.rows[0]?.valore ?? {};
  }
  async function scriviStato(fonte: Fonte, valore: object): Promise<void> {
    await d.pool.query(
      `INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, 'servizio:controllo')
       ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, aggiornato_il = now(), aggiornato_da = EXCLUDED.aggiornato_da`,
      [chiaveStato(fonte), JSON.stringify(valore)],
    );
  }

  /** Da quando il servizio lavora, dai suoi dati (lo storico importato non conta); senza dati, dal primo controllo. Prima non si segnala niente (#192). */
  async function partenza(attivoDal: string): Promise<Date> {
    const r = await d.pool.query<{ p: Date }>(
      `SELECT LEAST((SELECT min(data_riserva) FROM documenti WHERE fonte <> 'storico'), (SELECT min(ricevuto_il) FROM eventi_ricevuti), $1::timestamptz) AS p`,
      [attivoDal],
    );
    return r.rows[0]!.p;
  }

  /** `errore` = la prima conferma fallita: quel candidato resta fuori (si riprova al giro dopo), gli altri si valutano lo stesso. */
  async function senzaFattura(fonte: Fonte, candidati: Candidato[]): Promise<{ mancanti: Mancante[]; errore?: unknown }> {
    if (!candidati.length) return { mancanti: [] };
    const unici = [...new Map(candidati.map((c) => [c.ref, c])).values()];
    const fatti = new Set((await d.pool.query<{ ref: string }>('SELECT ref FROM documenti WHERE ref = ANY($1::text[])', [unici.map((c) => c.ref)])).rows.map((r) => r.ref));
    const restanti = unici.filter((c) => !fatti.has(c.ref));
    if (!restanti.length) return { mancanti: [] };
    // Eventi già arrivati: quello stesso id, oppure uno ancora in coda (col contenuto) per lo stesso pagamento, anche della riconciliazione.
    const percorso = fonte === 'stripe' ? '{data,object,id}' : '{links,payment}';
    const eventi = (
      await d.pool.query<{ evento_id: string; oggetto: string | null; elaborato: boolean; ricevuto_il: Date }>(
        `SELECT evento_id, raw #>> $3::text[] AS oggetto, elaborato, ricevuto_il FROM eventi_ricevuti
          WHERE fonte = $1 AND (evento_id = ANY($2::text[]) OR (NOT elaborato AND raw #>> $3::text[] = ANY($4::text[])))`,
        [fonte, restanti.map((c) => c.evento), percorso, restanti.map((c) => c.id)],
      )
    ).rows;
    const out: Mancante[] = [];
    let errore: unknown;
    for (const c of restanti) {
      const suoi = eventi.filter((e) => e.evento_id === c.evento || e.oggetto === c.id);
      if (suoi.some((e) => !e.elaborato && ora().getTime() - e.ricevuto_il.getTime() < IN_LAVORAZIONE_MS)) continue;
      try {
        if (!(await c.conferma())) continue;
      } catch (e) {
        errore ??= e;
        continue;
      }
      // Dopo la conferma, che può completare l'attività.
      out.push({ id: c.id, evento: c.evento, quando: c.quando, attivita: c.attivita, ricevuto: suoi.length > 0 });
    }
    return { mancanti: out, errore };
  }

  async function registra(codice: string, chiave: Record<string, string>, testo: string, business: string | null): Promise<void> {
    const v = voceDi(codice);
    const { nuovo } = await d.archivio.registraUnaVolta!({ gravita: v.gravita, codice, testo: `${v.titolo}. ${testo}`.slice(0, 1000), business, impronta: improntaAvviso(codice, chiave) });
    if (nuovo) d.log.warn({ anomalia: codice, ...chiave }, `ANOMALIA ${codice}`);
  }

  /** Un avviso per attività (diviso in più parti se sono tanti) con i soli pagamenti mai segnalati prima. */
  async function avvisa(fonte: Fonte, mancanti: Mancante[]): Promise<void> {
    const codice = fonte === 'stripe' ? 'stripe_pagamenti_senza_fattura' : 'gc_pagamenti_senza_fattura';
    const gia = new Set(
      (await d.pool.query<{ id: string }>(`SELECT x AS id FROM unnest($2::text[]) x WHERE EXISTS (SELECT 1 FROM avvisi a WHERE a.codice = $1 AND strpos(a.testo, ' ' || x || ' del ') > 0)`, [codice, mancanti.map((m) => m.id)])).rows.map((r) => r.id),
    );
    const nuovi = mancanti.filter((m) => !gia.has(m.id)).sort((a, b) => a.quando.getTime() - b.quando.getTime() || a.id.localeCompare(b.id));
    for (const attivita of new Set(nuovi.map((m) => m.attivita))) {
      const suoi = nuovi.filter((m) => m.attivita === attivita);
      for (let i = 0; i < suoi.length; i += PER_AVVISO) {
        const parte = suoi.slice(i, i + PER_AVVISO);
        const elenco = parte.map((m) => `${m.id} del ${oggiRoma(m.quando)} (${m.evento}${m.ricevuto ? ', già ricevuto' : ''})`).join(', ');
        await registra(
          codice,
          { fonte, attivita: attivita ?? '', pagamento: parte.map((m) => m.id).join(',') },
          `quanti: ${suoi.length}; attività: ${attivita ?? 'da verificare'}; pagamenti: ${elenco}`,
          attivita,
        );
      }
    }
  }

  async function candidatiStripe(dal: Date, al: Date, trovati: Candidato[]): Promise<void> {
    const s = d.stripe!;
    const account: (string | undefined)[] = s.chiaveOrganizzazione ? Object.keys(s.businessPerAccount) : [undefined];
    if (!account.length) throw new Error('chiave di organizzazione senza account in mappa');
    let primo: unknown;
    for (const ctx of account) {
      try {
        const eventi = await s.api.eventiIncassi(Math.ceil(dal.getTime() / 1000), Math.floor(al.getTime() / 1000), ctx);
        for (const ev of eventi) {
          const o = ev.data.object;
          if (ev.account || Boolean(ev.livemode) !== s.livemode || !daFatturare(ev.type, o)) continue;
          const meta = o.metadata?.business ?? o.parent?.subscription_details?.metadata?.business ?? o.subscription_details?.metadata?.business;
          const id = idPulito(o.id);
          trovati.push({
            id,
            evento: idPulito(ev.id),
            quando: new Date(ev.created * 1000),
            attivita: attivitaValida((ctx ? s.businessPerAccount[ctx] : undefined) ?? meta ?? s.businessPredefinito),
            ref: refStripe(id, d.tipo),
            // Il pagamento di una invoice ha già il suo evento invoice.paid (stessa regola del worker).
            conferma: async () => ev.type !== 'payment_intent.succeeded' || !(await s.api.piHaFattura(id, ctx)),
          });
        }
      } catch (e) {
        primo ??= e; // gli altri account si leggono comunque
      }
    }
    if (primo) throw primo;
  }

  async function candidatiGc(dal: Date, al: Date, trovati: Candidato[]): Promise<void> {
    const g = d.gc!;
    for (const ev of await g.api.eventiPagamenti(g.trigger, dal, al)) {
      const id = idPulito(ev.links?.payment);
      let pagamento: Record<string, any> | undefined;
      const c: Candidato = {
        id,
        evento: idPulito(ev.id),
        quando: new Date(ev.created_at),
        attivita: attivitaValida(g.businessPredefinito),
        ref: refGc(id, d.tipo),
        // Come il worker: conta lo stato di adesso (uno stornato non si fattura) e l'importo positivo.
        conferma: async () => {
          pagamento = await g.api.pagamento(id);
          c.attivita = attivitaValida(pagamento.metadata?.business) ?? c.attivita;
          return STATI_OK[g.trigger].includes(pagamento.status) && pagamento.amount > 0;
        },
      };
      trovati.push(c);
    }
  }

  async function controlla(fonte: Fonte, leggi: (dal: Date, al: Date, trovati: Candidato[]) => Promise<void>): Promise<EsitoControllo> {
    const adesso = ora();
    const stato = await leggiStato(fonte);
    const attivoDal = stato.attivo_dal ?? adesso.toISOString();
    const inizio = new Date(Math.max(adesso.getTime() - GIORNI_CONTROLLO * 86_400_000, (await partenza(attivoDal)).getTime()));
    const al = new Date(adesso.getTime() - MARGINE_MS);
    const candidati: Candidato[] = [];
    let errore: unknown;
    let mancanti: Mancante[] = [];
    try {
      if (inizio < al) await leggi(inizio, al, candidati);
    } catch (e) {
      errore = e;
    }
    // Ciò che si è letto si segnala anche se il controllo è incompleto.
    try {
      const esito = await senzaFattura(fonte, candidati);
      mancanti = esito.mancanti;
      errore ??= esito.errore;
      await avvisa(fonte, mancanti);
    } catch (e) {
      errore ??= e;
    }
    if (!errore) {
      await scriviStato(fonte, { attivo_dal: attivoDal, fallito_dal: null });
      d.log.info({ fonte, senza_fattura: mancanti.length }, 'controllo pagamenti senza fattura completato');
      return { riuscito: true, senzaFattura: mancanti.length };
    }

    const oggi = oggiRoma(adesso);
    const dal = stato.fallito_dal ?? oggi;
    await scriviStato(fonte, { attivo_dal: attivoDal, fallito_dal: dal });
    // Mai il messaggio dell'errore nel log: quelli di Stripe citano parti della chiave.
    const http = errore instanceof ErroreGc ? errore.stato : (errore as { statusCode?: number }).statusCode;
    d.log.warn({ fonte, status: http ?? null }, 'controllo pagamenti senza fattura non riuscito');
    if (http === 403) {
      // Stripe nomina il permesso nel messaggio (rak_...): si riporta solo quel nome.
      const nominato = /\brak_[a-z0-9_]{1,60}\b/.exec((errore as Error).message)?.[0];
      const permesso = fonte === 'stripe' ? `Events, sola lettura${nominato ? ` (${nominato})` : ''}` : 'lettura (events e payments)';
      await registra('controllo_pagamenti_permesso', { fonte, dal }, `fonte: ${fonte}; permesso: ${permesso}`, null);
    } else if (oggi > dal) await registra('controllo_pagamenti_non_riuscito', { fonte, dal }, `fonte: ${fonte}; dal: ${dal}`, null);
    return { riuscito: false, senzaFattura: mancanti.length };
  }

  return {
    /** Un giro sulle fonti configurate. Non lancia: un errore di una fonte non ferma l'altra. */
    async giro(): Promise<Partial<Record<Fonte, EsitoControllo>>> {
      const esiti: Partial<Record<Fonte, EsitoControllo>> = {};
      const fonti = [
        ['stripe', d.stripe && candidatiStripe],
        ['gocardless', d.gc && candidatiGc],
      ] as const;
      for (const [fonte, leggi] of fonti) {
        if (!leggi) continue;
        try {
          esiti[fonte] = await controlla(fonte, leggi);
        } catch (e) {
          d.log.warn({ fonte, codicePg: (e as { code?: string }).code ?? null }, 'controllo pagamenti senza fattura interrotto');
          esiti[fonte] = { riuscito: false, senzaFattura: 0 };
        }
      }
      return esiti;
    },
  };
}

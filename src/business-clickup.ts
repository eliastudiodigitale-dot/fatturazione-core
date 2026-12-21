// Attività (id dello spazio ClickUp, #73) <-> voce del campo a tendina "Business" (#67, #80, #86). Condiviso tra worker e portale.
// Nessuna variabile e nessun id nel codice: il campo si trova per nome nella lista, la voce confrontando il nome dello spazio con le voci del menu.
import { ErroreClickUp, type CampoLista, type ClickUpApi, type SpazioClickUp } from './clickup.js';

/** Nome (normalizzato) del campo a tendina nelle liste [DA VERIFICARE: Elia conferma che il nome reale è "Business" in tutte le liste]. */
export const NOME_CAMPO_BUSINESS = 'business';

/** Minuscole e solo lettere e cifre: "Serrandasu.it", "serrandasu it" e "SERRANDASU-IT" si equivalgono. */
export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Opzione di un menu a tendina scelta per nome: "serrandasu.it" trova "Serrandasu.it", "serrandasu" o "SERRANDASU". */
export function opzionePerNome(campo: CampoLista | undefined, nomi: string[]): string | undefined {
  if (!campo) return undefined;
  const cerca = nomi.flatMap((n) => [norm(n), norm(n.replace(/\.[a-z]{2,}$/i, ''))]).filter(Boolean);
  return campo.options.find((o) => cerca.includes(norm(o.name)))?.id;
}

/** Il campo "Business" tra i campi di una lista (per nome, senza variabili: #86). */
export function campoBusiness(campiLista: CampoLista[]): CampoLista | undefined {
  return campiLista.find((x) => norm(x.name) === NOME_CAMPO_BUSINESS);
}

/** Errore 4xx diverso da 429: la richiesta è sbagliata (es. spazio inesistente), non è un guasto di ClickUp. */
export const erroreDefinitivo = (e: unknown) => e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && e.status !== 429;

/**
 * Nomi con cui cercare la voce del menu per un'attività: l'id dello spazio si traduce nel nome dello spazio (cache di 3 minuti in `nomeSpazio`);
 * un alias vecchio (es. reti.gazzolaelia.it, che n8n manda ancora) vale com'è, anche senza il dominio. Spazio non trovato: nomi vuoti.
 * ClickUp non disponibile: l'errore sale (si ritenta).
 */
export async function nomiDellAttivita(api: Pick<ClickUpApi, 'nomeSpazio'>, business: string): Promise<{ nomi: string[]; spazio: string }> {
  if (/^\d+$/.test(business)) {
    try {
      const spazio = await api.nomeSpazio(business);
      return { nomi: [spazio, spazio.split('.')[0] ?? ''].filter(Boolean), spazio };
    } catch (e) {
      if (!erroreDefinitivo(e)) throw e;
      return { nomi: [], spazio: '' };
    }
  }
  return { nomi: [business, business.split('.')[0] ?? ''].filter(Boolean), spazio: '' };
}

export type EsitoBusiness = { ok: true; campoId: string; opzioneId: string } | { ok: false; motivo: 'campo_mancante' | 'voce_mancante'; spazio: string };

/** Id spazio (o alias) -> campo Business della lista e id della voce da scrivere. */
export async function businessDiAttivita(api: Pick<ClickUpApi, 'nomeSpazio'>, campiLista: CampoLista[], business: string): Promise<EsitoBusiness> {
  const campo = campoBusiness(campiLista);
  if (!campo) return { ok: false, motivo: 'campo_mancante', spazio: '' };
  const { nomi, spazio } = await nomiDellAttivita(api, business);
  const opzioneId = opzionePerNome(campo, nomi);
  return opzioneId ? { ok: true, campoId: campo.id, opzioneId } : { ok: false, motivo: 'voce_mancante', spazio };
}

/** Nomi con cui si cerca la voce del menu per ogni attività (una lettura per attività, cache di 3 minuti in `nomeSpazio`). Gli spazi non trovati (4xx) hanno nomi vuoti; ClickUp non disponibile: l'errore sale. */
export async function nomiDelleAttivita(api: Pick<ClickUpApi, 'nomeSpazio'>, attivita: string[]): Promise<Map<string, string[]>> {
  const nomi = new Map<string, string[]>();
  for (const id of new Set(attivita)) nomi.set(id, (await nomiDellAttivita(api, id)).nomi);
  return nomi;
}

/** Funzione voce Business -> id dello spazio, dai nomi già letti: undefined se nessuna attività coincide o se coincidono più attività (ambiguo). */
export function traduttoreDaNomi(nomi: Map<string, string[]>): (voce: string) => string | undefined {
  return (voce) => {
    const campo: CampoLista = { id: '', name: NOME_CAMPO_BUSINESS, type: 'drop_down', options: [{ id: 'voce', name: voce }] };
    const trovate = [...nomi].filter(([, n]) => opzionePerNome(campo, n)).map(([id]) => id);
    return trovate.length === 1 ? trovate[0] : undefined;
  };
}

/**
 * Verso opposto, per tanti clienti con una sola lettura dei nomi: legge una volta il nome di ogni attività data (cache di 3 minuti in `nomeSpazio`) e
 * restituisce la funzione voce Business -> id dello spazio. Le richieste dipendono dalle attività, non dai clienti.
 * Gli spazi non trovati (4xx) si saltano; ClickUp non disponibile: l'errore sale.
 */
export async function traduttoreVoci(api: Pick<ClickUpApi, 'nomeSpazio'>, attivita: string[]): Promise<(voce: string) => string | undefined> {
  return traduttoreDaNomi(await nomiDelleAttivita(api, attivita));
}

/**
 * Verso opposto: voce Business (come la restituisce `valoreCampo` per un menu a tendina: il nome della voce, es. "reti") -> id dello spazio
 * tra le attività date. undefined se nessuna attività ha un nome che coincide con la voce, o se coincidono più attività (ambiguo: non si indovina).
 * Gli spazi non trovati (4xx) si saltano; ClickUp non disponibile: l'errore sale.
 */
export async function attivitaDiVoce(api: Pick<ClickUpApi, 'nomeSpazio'>, voce: string, attivita: string[]): Promise<string | undefined> {
  return (await traduttoreVoci(api, attivita))(voce);
}

/** Attesa massima per leggere i nomi delle attività: oltre, si ripiega sugli id (il portale non aspetta ClickUp per i nomi). */
const ATTESA_NOMI_MS = 4000;

/**
 * Nome visibile di ogni attività (id dello spazio ClickUp -> nome dello spazio, #73, #159), per il testo del portale. Una lettura per attività (cache di 3 minuti in `nomeSpazio`, #65).
 * Mai un errore: senza ClickUp (locale), con ClickUp giù, con lo spazio non trovato o troppo lento il valore è l'id stesso (ripiego); gli id non numerici (alias vecchi) restano come sono.
 * I nomi degli spazi non sono dati personali (#59).
 */
export async function nomiVisibiliAttivita(api: Pick<ClickUpApi, 'nomeSpazio'> | undefined, ids: Iterable<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const unici = [...new Set(ids)].filter((x) => typeof x === 'string' && x !== '');
  for (const id of unici) out[id] = id;
  if (!api) return out;
  let timer: NodeJS.Timeout | undefined;
  const scaduto = new Promise<'scaduto'>((ok) => {
    timer = setTimeout(() => ok('scaduto'), ATTESA_NOMI_MS);
    timer.unref?.();
  });
  const letture = Promise.all(
    unici
      .filter((id) => /^\d+$/.test(id))
      .map(async (id) => {
        try {
          const nome = (await api.nomeSpazio(id)).trim();
          if (nome) out[id] = nome;
        } catch {
          /* ripiego all'id: mai bloccare il portale per un nome */
        }
      }),
  );
  const esito = await Promise.race([letture.then(() => 'ok' as const), scaduto]);
  clearTimeout(timer);
  // Se è scaduto il tempo, le letture ancora in corso scrivono in `out` solo dopo: lavoriamo su una copia.
  return esito === 'ok' ? out : { ...out };
}

/**
 * Spazio P.Iva del workspace (#66, #80): il centro comune di clienti, CRM, documenti e FINOPS. Non è un'attività del portale e non si può registrare come tale.
 * L'id è quello letto da Elia il 2026-12-08 (#80), come gli id delle liste in `src/config.ts`: non è una variabile (#86).
 */
export const SPAZIO_PIVA = '1201170000003146';

/** Spazi che si possono ancora registrare come attività (#150): tolti lo spazio P.Iva e quelli già nella tabella (attivi o archiviati: un'archiviata si ripristina). */
export function spaziDisponibili(spazi: SpazioClickUp[], registrati: Iterable<string>): SpazioClickUp[] {
  const gia = new Set(registrati);
  return spazi.filter((s) => s.id !== SPAZIO_PIVA && !gia.has(s.id));
}

import type pg from 'pg';
import type { Tipo, TipoLista } from './config.js';
import { ErroreClickUp, listeUniche, type ClickUpApi } from './clickup.js';
import { campiNumerazioneAssenti } from './clickup-campi.js';
import type { Notificatore } from './notifiche.js';

/**
 * Modalità bloccata (SPEC 7): finché è attiva /readyz risponde 503 e nessuna riserva è consentita.
 * Si parte sempre bloccati; si sblocca solo se il controllo dei contatori passa e FORZA_BLOCCO non è attivo.
 */
export class Blocco {
  bloccato = true;
  motivo = 'avvio';
  constructor(private readonly forza: boolean) {
    if (forza) this.motivo = 'FORZA_BLOCCO';
  }
  esito(problemi: string[]) {
    if (this.forza) {
      this.bloccato = true;
      this.motivo = 'FORZA_BLOCCO';
    } else if (problemi.length > 0) {
      this.bloccato = true;
      this.motivo = problemi.join('; ');
    } else {
      this.bloccato = false;
      this.motivo = '';
    }
  }
}

/** Perché ClickUp mancante blocca (#4, #210). AVVIO_SENZA_CLICKUP non vale quando manca solo la chiave: i numeri a mano esistono e non si possono confrontare. */
export function problemaSenzaClickUp(cfg: { avvioSenzaClickup?: boolean; clickupSenzaToken?: boolean }, haClickUp: boolean, motivoChiave?: string): string | undefined {
  if (haClickUp || (cfg.avvioSenzaClickup && !cfg.clickupSenzaToken)) return undefined;
  return motivoChiave ?? 'ClickUp non configurato: impossibile confrontare i numeri già usati';
}

/** Il controllo dei contatori è andato in errore: il motivo del blocco e la causa dell'avviso. Mai il messaggio di ClickUp nella causa. */
export function motivoControlloFallito(e: unknown): { problema: string; causa: string } {
  if (e instanceof ErroreClickUp && [401, 403, 404].includes(e.status)) {
    const t = `la Chiave API ClickUp è rifiutata o non vede le liste (HTTP ${e.status})`;
    return { problema: t, causa: t };
  }
  return { problema: `controllo non eseguibile: ${(e as Error).message}`, causa: 'controllo contatori non eseguibile (DB o ClickUp non raggiungibili)' };
}

/** La riga in cima al portale a servizio bloccato, secondo la causa vera (#210). Nessun dettaglio tecnico. */
export function messaggioBlocco(motivo: string): string {
  const fermo = (t: string) => `Numerazione ferma: ${t}`;
  if (motivo.includes('FORZA_BLOCCO')) return fermo('blocco acceso a mano nella configurazione');
  if (motivo.includes('non si leggono (database)')) return fermo('le variabili del portale non si leggono (database), il servizio riprova da solo');
  if (motivo.includes('Chiave API ClickUp')) return fermo('controlla la Chiave API ClickUp');
  if (motivo.includes('campi della numerazione')) return fermo('in ClickUp mancano campi della numerazione (vedi Avvisi)');
  if (motivo.includes('massimo trovato')) return fermo('il contatore è indietro rispetto a un numero già usato (vedi Avvisi)');
  if (motivo.includes('ClickUp non configurato')) return fermo('ClickUp non è configurato');
  if (motivo === 'avvio') return fermo('controllo all’avvio in corso');
  return fermo('il controllo dei numeri non riesce (ClickUp o database), il servizio riprova ogni minuto');
}

/** Campi della numerazione che una lista non ha più: nome della lista letto da ClickUp (l'id se non si legge) e ruoli dei campi. */
export interface CampiAssenti {
  lista: string;
  campi: string[];
}

/**
 * Avvisi di un blocco (#101, #192): i campi spariti hanno il loro avviso critico, perché riallineare il contatore non c'entra; il resto è il contatore.
 * La riga di problema dei campi resta solo nel motivo del blocco (log e riepilogo).
 */
export function avvisaBlocco(notif: Pick<Notificatore, 'anomalia'>, problemi: string[], assenti: CampiAssenti[]) {
  for (const a of assenti) notif.anomalia('blocco_campi_numerazione', { campi: a.campi.join(', '), lista: a.lista });
  for (const p of problemi) if (!p.includes('campi della numerazione non trovati')) notif.anomalia('contatore', { dettaglio: p });
}

/**
 * Contatore >= massimo numero in documenti e >= massimo numero trovato in ClickUp, per ogni (anno, tipo).
 * Richiede SELECT su contatori (migrazione 003). Mai correzioni automatiche: si segnala e basta.
 */
export async function controlloContatori(
  pool: pg.Pool,
  clickup?: { api: ClickUpApi; listId: Record<TipoLista, string> },
  /** Riempito con le liste a cui mancano campi della numerazione. */
  campiAssenti: CampiAssenti[] = [],
): Promise<string[]> {
  const problemi: string[] = [];
  const cont = new Map<string, number>();
  for (const r of (await pool.query<{ anno: number; tipo: Tipo; ultimo: number }>('SELECT anno, tipo, ultimo FROM contatori')).rows)
    cont.set(`${r.anno}|${r.tipo}`, r.ultimo);

  const massimi = new Map<string, number>();
  const su = (k: string, n: number) => massimi.set(k, Math.max(massimi.get(k) ?? 0, n));
  for (const r of (await pool.query<{ anno: number; tipo: Tipo; m: number }>('SELECT anno, tipo, max(numero) AS m FROM documenti GROUP BY 1, 2')).rows)
    su(`${r.anno}|${r.tipo}`, r.m);
  if (clickup) {
    // Anche le task create a mano prima del servizio (numeri nei campi Anno / nr-fattura / nr-proforma):
    // se il contatore è indietro rispetto a loro, il servizio resta bloccato invece di riemettere numeri già usati.
    const campi = clickup.api.campiConfigurati;
    for (const lista of listeUniche(clickup.listId)) {
      // Un campo della numerazione sparito dalla lista (ricreato con un altro id) non vuol dire "nessun numero": si resta bloccati (#4, #192).
      if (campi) {
        const tipi = (['fattura', 'proforma'] as const).filter((t) => clickup.listId[t] === lista);
        const assenti = campiNumerazioneAssenti(await clickup.api.campiLista(lista), campi, tipi);
        if (assenti.length) {
          problemi.push(`lista ${lista}: campi della numerazione non trovati in ClickUp (${assenti.join(', ')}): controllare gli id CLICKUP_CAMPO_*`);
          const nome = await clickup.api.nomeLista?.(lista).catch(() => undefined);
          campiAssenti.push({ lista: nome ?? lista, campi: assenti });
          continue;
        }
      }
      for (const t of await clickup.api.elencaTask(lista)) for (const c of t.numeri) su(`${c.anno}|${c.tipo}`, c.numero);
    }
  }
  // Contano solo l'anno in corso e i successivi (Europe/Rome): il servizio numera sempre nell'anno della riserva,
  // quindi i numeri a mano degli anni passati non possono mai scontrarsi con quelli nuovi.
  const annoCorrente = Number(new Intl.DateTimeFormat('en', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date()));
  for (const [k, m] of massimi) {
    if (Number(k.split('|')[0]) < annoCorrente) continue;
    const u = cont.get(k) ?? 0;
    if (u < m) problemi.push(`contatore ${k} = ${u} < massimo trovato ${m}`);
  }
  return problemi;
}

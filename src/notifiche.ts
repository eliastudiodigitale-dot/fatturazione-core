import type { FastifyBaseLogger } from 'fastify';
import { potaTesta } from './ratelimit.js';
import { dettagliAnonimi, senzaEmail } from './anonimizza.js';
import { MAX_TELEGRAM, MAX_TESTO, codiceValido, messaggioTelegram, testoAvviso, voceDi } from './avvisi-catalogo.js';
import { businessDi, improntaAvviso, migrazione008Mancante, type ArchivioAvvisi } from './avvisi.js';
import { codicePromemoria, messaggioPromemoria, type Promemoria } from './promemoria-fatturazione.js';

/**
 * Canale degli avvisi del servizio (decisioni #21, #101, #102): sempre nei log con tag ANOMALIA e, se c'è l'archivio, salvati nel DB (tabella `avvisi`,
 * migrazione 008) per il centro avvisi del portale, con deduplica persistente. Su Telegram vanno gli avvisi critici del catalogo
 * (src/avvisi-catalogo.ts), con la soluzione e il comando da lanciare, e l'unica eccezione voluta (#103) delle voci con `telegram` (proforme da
 * approvare: solo il numero e il percorso del portale); tutti gli altri si leggono nel portale.
 * Mai PII nei dettagli (#59): `anomalia` lascia passare solo le chiavi tecniche di CHIAVI_DETTAGLIO_AMMESSE (e numeri/booleani,
 * cioè conteggi); le altre chiavi diventano "[omesso]", sia nel log sia nel DB sia su Telegram. I valori ammessi sono ripuliti dagli indirizzi email.
 * La stessa anomalia non si ripete prima di `finestraMs` (6 ore): con l'archivio la deduplica regge anche a un riavvio (impronta, ripetizioni, ultimo_il).
 * `anomalia` non fallisce mai e non aspetta il DB: se l'archivio non risponde (o la 008 manca, 42P01) si ripiega sul log e, per i critici, su Telegram.
 * I promemoria di Fatturazione (#203) hanno una strada loro (`promemoria`): una riga per documento e soglia, mai ripetuta, e un solo Telegram per giro.
 */
export interface Notificatore {
  anomalia(codice: string, dettagli: Record<string, string | number | boolean | null>): void;
  /** Avviso sugli accessi al portale (#54.5). Facoltativo: un notificatore di prova può ometterlo. */
  accesso?(evento: EventoAccesso): void;
  /**
   * I promemoria dovuti in questo giro (#203), anche se vuoti: registra i nuovi nel portale e li manda in un solo Telegram. `sospese`: task che il giro
   * non ha valutato; un invio non riuscito che le riguarda resta in coda. Facoltativo.
   */
  promemoria?(dovuti: readonly Promemoria[], sospese: ReadonlySet<string>): void;
  /** Aspetta che i salvataggi degli avvisi già richiesti siano finiti (prove e arresto). Facoltativo. */
  attendi?(): Promise<void>;
}

export type MotivoAccesso = 'mfa_mancante' | 'ruolo_mancante' | 'tentativi_ripetuti' | 'login_owner';
export interface EventoAccesso {
  motivo: MotivoAccesso;
  /** Identificativo Keycloak (solo per la deduplica in memoria, mai nell'avviso né nel log; il nome della persona non si passa nemmeno, #76). */
  sub?: string;
  ruolo?: string;
  /** IP del client: nell'avviso e nel log compare solo la rete (/24 per IPv4, /48 per IPv6). L'IP intero non viene più registrato da nessuna parte (#58 D12, #59). */
  ip?: string;
}

/** Rete dell'IP per gli avvisi: a.b.c.0/24 (IPv4) o i primi 48 bit (IPv6). Mai l'indirizzo intero. */
export function reteDi(ip: string | undefined): string {
  if (!ip) return 'sconosciuta';
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/i.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (!/^[0-9a-f:]+$/i.test(ip) || !ip.includes(':')) return 'sconosciuta';
  const [testa = '', coda = ''] = ip.split('::') as [string?, string?];
  const a = testa ? testa.split(':') : [];
  const b = ip.includes('::') && coda ? coda.split(':') : [];
  const gruppi = ip.includes('::') ? [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return gruppi.length === 8 ? `${gruppi.slice(0, 3).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/48` : 'sconosciuta';
}

export { CHIAVI_DETTAGLIO_AMMESSE, senzaEmail, dettagliAnonimi } from './anonimizza.js';

/** Tetto di utenti/reti ricordati per la deduplica degli avvisi sugli accessi. */
const MAX_VOCI_ACCESSI = 2000;

/** Codice dell'avviso di un accesso: accesso_<motivo>. */
const codiceAccesso = (m: MotivoAccesso) => `accesso_${m}`;
const pulito = (x: string | undefined, max: number) => senzaEmail((x ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ')).trim().slice(0, max);

export function creaNotificatore(
  log: FastifyBaseLogger,
  o: { telegram?: { token: string; chatId: string }; fetchFn?: typeof fetch; finestraMs?: number; finestraAccessiMs?: number; archivio?: ArchivioAvvisi } = {},
): Notificatore {
  const finestra = o.finestraMs ?? 6 * 3600_000;
  const f = o.fetchFn ?? fetch;
  const finestraAccessi = o.finestraAccessiMs ?? 3600_000;
  const ultime = new Map<string, number>();
  const ultimeAccessi = new Map<string, number>();
  let coda: Promise<void> = Promise.resolve();
  let migrazioneSegnalata = false;
  /** Vero solo se Telegram ha accettato il messaggio; non lancia mai. */
  const invia = async (text: string): Promise<boolean> => {
    if (!o.telegram) return false;
    // L'URL contiene il token: non va mai nei log, nemmeno negli errori.
    return f(`https://api.telegram.org/bot${o.telegram.token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: o.telegram.chatId, text: text.slice(0, 3500), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    })
      .then((r) => {
        if (!r.ok) log.error({ status: r.status }, 'invio Telegram rifiutato');
        return r.ok;
      })
      .catch(() => {
        log.error('Telegram non raggiungibile');
        return false;
      });
  };
  /** Promemoria già nel portale il cui Telegram non è ancora partito (impronta -> voce). Solo in RAM: a un riavvio si perde. */
  const daInviare = new Map<string, Promemoria>();
  /** True se questa chiave è già stata vista in memoria entro la finestra (e la segna vista adesso). Le voci scadute e oltre il tetto si potano. */
  const giaVista = (mappa: Map<string, number>, k: string, finestraMs: number): boolean => {
    const t = Date.now();
    const prima = mappa.get(k);
    if (prima !== undefined && t - prima < finestraMs) return true;
    mappa.delete(k);
    potaTesta(mappa, (v) => t - v >= finestraMs, MAX_VOCI_ACCESSI);
    mappa.set(k, t);
    return false;
  };
  /** Log e (solo per i critici e per le voci con `telegram`, #103) Telegram di un avviso nuovo. */
  const emetti = (codice: string, dettagli: Record<string, string | number | boolean | null>, suTelegram: boolean) => {
    log.warn({ anomalia: codice, ...dettagli }, `ANOMALIA ${codice}`);
    if (suTelegram) void invia(messaggioTelegram(codice, dettagli));
  };
  const accoda = (lavoro: () => Promise<void>) => {
    coda = coda.then(lavoro).catch(() => undefined);
  };
  /** Il DB non ha salvato l'avviso: 42P01 = migrazione 008 mancante (stato normale prima del rilascio), altrimenti un errore; mai il messaggio (può citare valori). */
  const archivioKo = (e: unknown) => {
    if (migrazione008Mancante(e)) {
      if (!migrazioneSegnalata) log.warn('avvisi non salvati nel DB: migrazione 008 non applicata, restano nei log');
      migrazioneSegnalata = true;
    } else log.error({ codicePg: (e as { code?: string })?.code ?? null }, 'avviso non salvato nel DB: resta nei log');
  };
  return {
    anomalia(codiceGrezzo, dettagliGrezzi) {
      try {
        const codice = codiceValido(String(codiceGrezzo));
        const dettagli = dettagliAnonimi(dettagliGrezzi);
        const v = voceDi(codice);
        // Su Telegram vanno i critici e, per eccezione voluta (#103), le voci del catalogo con `telegram` (proforme da approvare, solo il numero).
        const suTelegram = v.gravita === 'critico' || v.telegram !== undefined;
        const k = `${codice}|${JSON.stringify(dettagli)}`;
        if (!o.archivio) {
          if (!giaVista(ultime, k, finestra)) emetti(codice, dettagli, suTelegram);
          return;
        }
        const archivio = o.archivio;
        accoda(async () => {
          let nuovo: boolean;
          try {
            ({ nuovo } = await archivio.registra({ gravita: v.gravita, codice, testo: testoAvviso(codice, dettagli), business: businessDi(dettagli), impronta: improntaAvviso(codice, dettagli) }, finestra));
          } catch (e) {
            archivioKo(e);
            if (!giaVista(ultime, k, finestra)) emetti(codice, dettagli, suTelegram);
            return;
          }
          // Avviso già visto (qui o prima di un riavvio): niente log né Telegram nuovi. Il controllo in memoria evita un secondo Telegram se la riga è stata tolta a mano.
          const vistaInMemoria = giaVista(ultime, k, finestra);
          if (nuovo && !vistaInMemoria) emetti(codice, dettagli, suTelegram);
        });
      } catch {
        // Mai un'eccezione al chiamante: un avviso che non si riesce a costruire non deve fermare il lavoro che lo ha generato.
        log.error('avviso non costruibile');
      }
    },
    accesso(e) {
      try {
        const rete = reteDi(e.ip);
        const codice = codiceAccesso(e.motivo);
        // Nessun dato personale (#21, #76): solo ruolo, rete e motivo. Mai il nome, né l'identificativo.
        const ruolo = pulito(e.ruolo, 60);
        const scrivi = () => log.warn({ accesso: e.motivo, ruolo: ruolo || null, rete }, `ACCESSO ${e.motivo}`);
        // Stesso utente e stesso motivo: un solo avviso all'ora. Senza utente (tentativi ripetuti) vale la rete.
        const k = `${e.sub ?? rete}|${e.motivo}`;
        const archivio = o.archivio;
        if (!archivio) {
          if (!giaVista(ultimeAccessi, k, finestraAccessi)) scrivi();
          return;
        }
        const v = voceDi(codice);
        const testo = `${v.titolo}. ${[ruolo && `ruolo: ${ruolo}`, `rete: ${rete}`, `motivo: ${e.motivo}`].filter(Boolean).join('; ')}`.slice(0, MAX_TESTO);
        const impronta = improntaAvviso(codice, { ruolo: ruolo || null, rete, motivo: e.motivo });
        accoda(async () => {
          try {
            const { nuovo } = await archivio.registra({ gravita: v.gravita, codice, testo, business: null, impronta }, finestraAccessi);
            if (nuovo) scrivi();
          } catch (err) {
            archivioKo(err);
            if (!giaVista(ultimeAccessi, k, finestraAccessi)) scrivi();
          }
        });
      } catch {
        log.error('avviso di accesso non costruibile');
      }
    },
    promemoria(dovuti, sospese) {
      const archivio = o.archivio;
      // Senza archivio "una volta sola" non si può garantire: non si avvisa.
      if (!archivio?.registraUnaVolta) return;
      accoda(async () => {
        const attuali = new Map(dovuti.map((v) => [improntaAvviso(codicePromemoria(v.soglia), { task: v.taskId }), v]));
        // Un invio in sospeso la cui condizione non c'è più non parte.
        for (const [k, v] of daInviare) if (!attuali.has(k) && !sospese.has(v.taskId)) daInviare.delete(k);
        for (const [impronta, v] of attuali) {
          const codice = codicePromemoria(v.soglia);
          const voce = voceDi(codice);
          try {
            const { nuovo } = await archivio.registraUnaVolta!({ gravita: voce.gravita, codice, testo: `${voce.titolo}: ${v.tipo} ${v.numero}/${v.anno}`, business: null, impronta });
            if (!nuovo) continue;
          } catch (e) {
            archivioKo(e);
            break;
          }
          log.warn({ anomalia: codice, tipo: v.tipo, numero: v.numero, anno: v.anno }, `ANOMALIA ${codice}`);
          if (o.telegram) daInviare.set(impronta, v);
        }
        // Partono solo le voci valutate in questo giro: quelle delle task sospese restano in coda per il prossimo.
        const pronte = [...daInviare].filter(([k]) => attuali.has(k));
        if (pronte.length && (await invia(messaggioPromemoria(pronte.map(([, v]) => v), MAX_TELEGRAM)))) for (const [k] of pronte) daInviare.delete(k);
      });
    },
    attendi: () => coda,
  };
}

/** Compatibilità: solo log. */
export const notificatoreLog = (log: FastifyBaseLogger, finestraMs?: number) => creaNotificatore(log, { finestraMs });

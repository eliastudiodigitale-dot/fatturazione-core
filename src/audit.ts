// Registro delle attività (audit_log, migrazione 006, #54.5, #58 D12): scrittura e lettura.
// Regole che il DB non può far rispettare e il codice sì: l'IP si riduce SEMPRE a /24 (IPv4) o /48 (IPv6) prima di scrivere
// (la 006 rifiuta il resto) e i dettagli non contengono mai segreti, password, token né valori cifrati.
import { isIPv4, isIPv6 } from 'node:net';
import type { Interrogabile } from './db.js';
import { Condizioni, DA_VERIFICARE, limiteOffset, perIlike, etichetteIgnote, senzaEtichette } from './sql.js';

export class ErroreAudit extends Error {}

export interface VoceAudit {
  /** sub Keycloak dell'utente, oppure "servizio:<fonte>" (sync, webhook, n8n). */
  chi: string;
  ruolo?: string | null;
  /** Es. business.creato, impostazione.modificata, segreto.impostato. */
  azione: string;
  oggetto?: string | null;
  business?: string | null;
  /** Solo dati non segreti: chiavi come password, token o secret sono rifiutate. */
  dettagli?: Record<string, unknown>;
  /** Indirizzo IP (o rete già ridotta) di chi ha fatto la richiesta: viene sempre ridotto prima di scrivere. */
  rete?: string | null;
}

/**
 * Riduce un indirizzo IP alla rete da registrare: a.b.c.0/24 per IPv4 (anche ::ffff:a.b.c.d), i primi 48 bit per IPv6.
 * Accetta anche una rete già ridotta ("a.b.c.0/24") o "sconosciuta" (restituisce null). Mai l'indirizzo intero.
 */
export function riduciRete(valore: string | null | undefined): string | null {
  if (!valore) return null;
  let v = valore.trim();
  const barra = v.indexOf('/');
  if (barra >= 0) v = v.slice(0, barra);
  const zona = v.indexOf('%');
  if (zona >= 0) v = v.slice(0, zona);
  const mappato = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(v);
  if (mappato) v = mappato[1]!;
  if (isIPv4(v)) {
    const [a, b, c] = v.split('.').map(Number) as [number, number, number];
    return `${a}.${b}.${c}.0/24`;
  }
  if (!isIPv6(v)) return null;
  // Coda IPv4 incorporata (es. 64:ff9b::1.2.3.4): diventa due gruppi esadecimali.
  const coda = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v);
  if (coda) {
    const [, testa, a, b, c, d] = coda as unknown as [string, string, string, string, string, string];
    v = `${testa}${((Number(a) << 8) | Number(b)).toString(16)}:${((Number(c) << 8) | Number(d)).toString(16)}`;
  }
  const [sx = '', dx = ''] = v.split('::') as [string?, string?];
  const sinistra = sx ? sx.split(':') : [];
  const destra = v.includes('::') && dx ? dx.split(':') : [];
  const gruppi = v.includes('::') ? [...sinistra, ...Array<string>(Math.max(0, 8 - sinistra.length - destra.length)).fill('0'), ...destra] : sinistra;
  if (gruppi.length !== 8) return null;
  return `${gruppi.slice(0, 3).map((g) => parseInt(g, 16).toString(16)).join(':')}::/48`;
}

/**
 * REGOLA PER TUTTI I MODULI: le chiavi di `dettagli` non devono contenere "token", "secret"/"segreto", "cifrat", "password" e simili:
 * scriviAudit le rifiuta (ErroreAudit) anche se il valore è innocuo. Nei dettagli vanno solo metadati (nomi di chiave, esiti, conteggi,
 * prima/dopo di valori non segreti), mai il valore di un segreto né materiale cifrato.
 * Nomi di chiave che non devono mai finire nel registro (si confrontano senza maiuscole né separatori). */
const CHIAVE_SENSIBILE = /password|passwd|passphrase|pwd|token|secret|segret|apikey|authorization|cookie|credential|privatekey|cifrat|bearer/;
/** Valori che hanno la forma di un segreto: materiale cifrato (src/cifratura.ts), intestazione Bearer con un vero token (non "Bearer Shop SRL"), JWT. */
const VALORE_SENSIBILE = /^(c1\.\d+\.[A-Za-z0-9_-]{16}\.|bearer\s+[A-Za-z0-9._~+/-]{20,}=*$|eyJ[\w-]+\.[\w-]+\.[\w-]+$)/i;
const MAX_DETTAGLI = 6000; // byte UTF-8 del JSON; il DB rifiuta oltre 8192
const MAX_PROFONDITA = 6;

function controllaDettagli(x: unknown, percorso: string, profondita: number): void {
  if (profondita > MAX_PROFONDITA) throw new ErroreAudit(`dettagli dell'audit troppo annidati (${percorso})`);
  if (typeof x === 'string') {
    if (x.includes('\u0000')) throw new ErroreAudit(`dettagli dell'audit: carattere nullo non ammesso (${percorso})`);
    if (VALORE_SENSIBILE.test(x.trim())) throw new ErroreAudit(`dettagli dell'audit: valore che sembra un segreto (${percorso})`);
    return;
  }
  if (Array.isArray(x)) {
    x.forEach((v, i) => controllaDettagli(v, `${percorso}[${i}]`, profondita + 1));
    return;
  }
  if (x !== null && typeof x === 'object') {
    for (const [k, v] of Object.entries(x)) {
      if (k.includes('\u0000')) throw new ErroreAudit(`dettagli dell'audit: carattere nullo non ammesso in una chiave (${percorso})`);
      if (CHIAVE_SENSIBILE.test(k.toLowerCase().replace(/[^a-z0-9]/g, ''))) throw new ErroreAudit(`dettagli dell'audit: la chiave "${k}" non è ammessa (segreti mai nel registro)`);
      controllaDettagli(v, `${percorso}.${k}`, profondita + 1);
    }
  }
}

/** Scrive una riga nel registro. Passare la stessa transazione della modifica, così le due cose riescono o falliscono insieme. */
export async function scriviAudit(db: Interrogabile, v: VoceAudit): Promise<void> {
  if (!v.chi?.trim()) throw new ErroreAudit('audit: chi mancante');
  if (!v.azione || v.azione.length > 100) throw new ErroreAudit('audit: azione mancante o troppo lunga');
  for (const t of [v.chi, v.ruolo, v.azione, v.oggetto, v.business]) if (t?.includes('\u0000')) throw new ErroreAudit('audit: carattere nullo non ammesso');
  const dettagli = v.dettagli ?? {};
  if (typeof dettagli !== 'object' || dettagli === null || Array.isArray(dettagli)) throw new ErroreAudit('audit: i dettagli devono essere un oggetto');
  controllaDettagli(dettagli, 'dettagli', 0);
  const json = JSON.stringify(dettagli);
  if (Buffer.byteLength(json, 'utf8') > MAX_DETTAGLI) throw new ErroreAudit('audit: dettagli troppo grandi');
  await db.query('INSERT INTO audit_log (chi, ruolo, azione, oggetto, business, dettagli, rete) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::cidr)', [
    v.chi.trim(),
    v.ruolo ?? null,
    v.azione,
    v.oggetto ?? null,
    v.business ?? null,
    json,
    riduciRete(v.rete),
  ]);
}

// ------------------------------------------------------------------ lettura

export interface FiltroAudit {
  /** Sub di chi ha agito (contiene). Nome ed email non sono nel DB (#76). */
  chi?: string;
  /** Azione (contiene), es. "business." per tutte le azioni sulle attività. */
  azione?: string;
  oggetto?: string;
  business?: string;
  /** Intervallo (ISO, da incluso, a escluso). */
  da?: string;
  a?: string;
  limite?: number;
  offset?: number;
}

/** Righe del registro, dalla più recente; chi ha agito è identificato dal sub (nessun nome nel DB, #76). `max` = tetto del limite (200 nelle liste, di più per il CSV). */
export async function elencoAudit(db: Interrogabile, f: FiltroAudit, max = 200) {
  const c = new Condizioni();
  if (f.chi) c.aggiungi('a.chi ILIKE ?', perIlike(f.chi));
  if (f.azione) c.aggiungi('a.azione ILIKE ?', perIlike(f.azione));
  if (f.oggetto) c.aggiungi('a.oggetto ILIKE ?', perIlike(f.oggetto));
  if (f.business) c.aggiungi('a.business = ?', f.business);
  if (f.da) c.aggiungi('a.quando >= ?::timestamptz', f.da);
  if (f.a) c.aggiungi('a.quando < ?::timestamptz', f.a);
  const dove = c.where;
  const { limite, offset } = limiteOffset(f.limite, f.offset, max);
  const paramsFiltri = [...c.params]; // copia: i segnaposto di LIMIT e OFFSET si aggiungono solo alla seconda query
  const [tot, righe] = await Promise.all([
    db.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log a ${dove}`, paramsFiltri),
    db.query(
      `SELECT a.id, a.quando, a.chi, a.ruolo, a.azione, a.oggetto,
              CASE WHEN a.business IS NULL OR EXISTS (SELECT 1 FROM business bz WHERE bz.id = a.business) THEN a.business ELSE '${DA_VERIFICARE}' END AS business,
              a.dettagli, a.rete::text AS rete
         FROM audit_log a ${dove}
        ORDER BY a.quando DESC, a.id DESC LIMIT ${c.parametro(limite)} OFFSET ${c.parametro(offset)}`,
      c.params,
    ),
  ]);
  // Le vecchie etichette delle attività restano nel registro (append-only) ma non escono (#187).
  const ignote = await etichetteIgnote(db);
  const voci = (righe.rows as Record<string, unknown>[]).map((v) => ({ ...v, oggetto: senzaEtichette(v.oggetto, ignote), dettagli: senzaEtichette(v.dettagli, ignote) }));
  return { totale: tot.rows[0]!.n, limite, offset, voci };
}

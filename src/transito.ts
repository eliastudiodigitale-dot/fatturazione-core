// Dati in transito (#75, #78, #81, #82): i dati del cliente e le righe di un documento tra la riserva del numero e la creazione della task in ClickUp.
// Non stanno nel DB (#59, #74): stanno solo in questo archivio in RAM, cifrato con una chiave temporanea generata all'avvio del processo (AES-256-GCM,
// node:crypto), con scadenza, e si cancella a fine procedura (i buffer si azzerano). Mai su disco, mai nel DB, mai nei log.
// Limite noto (#75): Node non garantisce la sovrascrittura di ogni copia delle stringhe (il JSON letto torna stringa): restano in RAM fino al riuso o
// al riavvio, mai su disco (swap e dump di memoria spenti, #65). Dopo un riavvio o una scadenza il dato non c'è più: il chiamante lo rilegge dalla
// fonte (Stripe, GoCardless) o crea una task minima e avvisa; il numero non si blocca e non si libera mai (#4, #6).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Ciò che serve alla task e all'email di un documento e che non può stare nel DB. */
export interface DatiDocumento {
  cliente: Record<string, unknown>;
  righe: { descrizione: string; importo: number }[];
  /** Nome, indirizzo e cliente del progetto ClickUp (dati_fonte della busta): servono al nome della task e ai collegamenti. */
  nomeProgetto?: string;
  urlProgetto?: string;
  clienteTaskId?: string;
}

interface Voce {
  iv: Buffer;
  tag: Buffer;
  cifrato: Buffer;
  scade: number;
}

export interface OpzioniTransito {
  /** Quanto vive un dato (ms). Predefinito: 2 ore (più dell'attesa del worker per le task create da n8n, WORKER_ATTESA_CLICKUP_MIN). */
  ttlMs?: number;
  /** Numero massimo di voci: oltre, si scarta la più vecchia (mai un blocco). */
  max?: number;
  ora?: () => number;
  /** Ogni quanto si buttano le voci scadute (ms); 0 = solo ad ogni accesso. */
  pulizieMs?: number;
}

export const TTL_TRANSITO_MS = 2 * 3600_000;

/** Archivio in RAM, cifrato, con scadenza. Una istanza per processo (`transitoProcesso`); nei test se ne creano di proprie. */
export class ArchivioTransito {
  private readonly chiave: Buffer = randomBytes(32);
  private readonly voci = new Map<string, Voce>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly ora: () => number;
  private timer: NodeJS.Timeout | undefined;

  constructor(o: OpzioniTransito = {}) {
    this.ttlMs = o.ttlMs ?? TTL_TRANSITO_MS;
    this.max = o.max ?? 5000;
    this.ora = o.ora ?? Date.now;
    const pulizie = o.pulizieMs ?? 60_000;
    if (pulizie > 0) {
      this.timer = setInterval(() => this.pulisci(), pulizie);
      this.timer.unref(); // non tiene vivo il processo
    }
  }

  /**
   * Mette (o sostituisce) i dati di un documento. `ref` è anche il dato autenticato: una voce non si può spostare su un altro ref.
   * Di norma sono i `DatiDocumento` di un ref; il flusso proforme (#110) tiene sotto `<ref>|pf` anche il PDF e le note, con una forma sua (`T`).
   */
  metti<T extends object = DatiDocumento>(ref: string, dati: T, ttlMs = this.ttlMs): void {
    this.pulisci();
    this.togli(ref);
    while (this.voci.size >= this.max) {
      const vecchia = this.voci.keys().next().value;
      if (vecchia === undefined) break;
      this.togli(vecchia);
    }
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.chiave, iv);
    c.setAAD(Buffer.from(ref, 'utf8'));
    const chiaro = Buffer.from(JSON.stringify(dati), 'utf8');
    const cifrato = Buffer.concat([c.update(chiaro), c.final()]);
    chiaro.fill(0);
    this.voci.set(ref, { iv, tag: c.getAuthTag(), cifrato, scade: this.ora() + ttlMs });
  }

  /** Legge senza consumare. undefined se manca, è scaduto o non si decifra (mai un errore con dati dentro). */
  leggi<T extends object = DatiDocumento>(ref: string): T | undefined {
    const v = this.voci.get(ref);
    if (!v) return undefined;
    if (v.scade <= this.ora()) {
      this.togli(ref);
      return undefined;
    }
    try {
      const d = createDecipheriv('aes-256-gcm', this.chiave, v.iv);
      d.setAAD(Buffer.from(ref, 'utf8'));
      d.setAuthTag(v.tag);
      const chiaro = Buffer.concat([d.update(v.cifrato), d.final()]);
      try {
        return JSON.parse(chiaro.toString('utf8')) as T;
      } finally {
        chiaro.fill(0);
      }
    } catch {
      this.togli(ref);
      return undefined;
    }
  }

  ha(ref: string): boolean {
    const v = this.voci.get(ref);
    if (!v) return false;
    if (v.scade <= this.ora()) {
      this.togli(ref);
      return false;
    }
    return true;
  }

  /** Cancella i dati di un documento (fine procedura): i buffer si azzerano prima di lasciarli andare. */
  togli(ref: string): void {
    const v = this.voci.get(ref);
    if (!v) return;
    v.cifrato.fill(0);
    v.iv.fill(0);
    v.tag.fill(0);
    this.voci.delete(ref);
  }

  /** Butta le voci scadute. */
  pulisci(): void {
    const adesso = this.ora();
    for (const [ref, v] of this.voci) if (v.scade <= adesso) this.togli(ref);
  }

  /** Cancella tutto (spegnimento, prove). */
  svuota(): void {
    for (const ref of [...this.voci.keys()]) this.togli(ref);
  }

  get dimensione(): number {
    return this.voci.size;
  }

  chiudi(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.svuota();
  }
}

/** L'archivio del processo: la chiave nasce qui e muore col processo. */
export const transitoProcesso = new ArchivioTransito();

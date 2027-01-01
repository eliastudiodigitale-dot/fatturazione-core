// Copia delle anteprime già generate, per riaprirle senza rifare tutte le letture: solo RAM cifrata (src/transito.ts, #75, #65), 4 minuti,
// per utente e progetto, con un tetto di voci. Mai su disco, DB o log. La usa solo l'anteprima: Approva rilegge tutto e confronta l'impronta (#105).
// Qui si ricorda anche per quali progetti l'anteprima deve leggere come Approva (dopo un 409 «cambiata»).
import { createHash, randomBytes } from 'node:crypto';
import type { TaskDettaglio } from './clickup.js';
import type { CampiProgetto } from './proforme-da-approvare.js';
import type { StudioLetto } from './studio.js';
import type { ArchivioTransito } from './transito.js';

export const DURATA_ANTEPRIMA_MS = 4 * 60_000;
export const MAX_ANTEPRIME = 20;

export interface CopiaAnteprima {
  /** HTML con `segno` al posto del nonce: ogni risposta ci mette il suo. */
  html: string;
  segno: string;
  avviso?: string;
  impronta?: string;
  /** Firme di progetto (con le sottotask) e dati dello studio al momento della generazione. */
  progetto: string;
  studio: string;
  /** La data è nel documento: il giorno dopo si rigenera. */
  giorno: string;
  /** Id dei campi della lista, per ricontrollare la casella senza rileggerli. */
  campi: CampiProgetto['ids'];
}

export const segnaposto = (): string => `NONCE${randomBytes(12).toString('hex')}`;

/** Chiavi ordinate, così due letture uguali danno la stessa firma. */
const stabile = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
const impronta = (s: string): string => createHash('sha256').update(s).digest('base64url');

export function firmaProgetto(p: TaskDettaglio): string {
  return impronta(stabile({ ...p, sottotask: [...p.sottotask].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) }));
}
export const firmaStudio = (s: StudioLetto): string => impronta(stabile([s.dati, s.logo]));

export class MemoriaAnteprime {
  /** Solo le chiavi (sub e id del progetto), in ordine di scrittura: servono al tetto e allo scarto per progetto. */
  private readonly chiavi = new Set<string>();

  /** Progetti (solo id) la cui anteprima usa le letture di Approva: fino ad Approva o Rifiuta riusciti, o al riavvio. */
  private readonly autorevoli = new Set<string>();

  constructor(
    private readonly transito: ArchivioTransito,
    private readonly max = MAX_ANTEPRIME,
  ) {}

  private chiave(sub: string, taskId: string): string {
    return `anteprima|${taskId}|${sub}`;
  }

  leggi(sub: string, taskId: string): CopiaAnteprima | undefined {
    return this.transito.leggi<CopiaAnteprima>(this.chiave(sub, taskId));
  }

  metti(sub: string, taskId: string, copia: CopiaAnteprima): void {
    const k = this.chiave(sub, taskId);
    this.chiavi.delete(k);
    this.chiavi.add(k);
    for (const vecchia of this.chiavi) {
      if (this.chiavi.size <= this.max) break;
      this.scarta(vecchia);
    }
    this.transito.metti<CopiaAnteprima>(k, copia, DURATA_ANTEPRIMA_MS);
  }

  /** Scarta la copia di un utente, o (senza `sub`) di tutti per quel progetto: dopo Approva o Rifiuta. */
  togli(taskId: string, sub?: string): void {
    if (sub !== undefined) return this.scarta(this.chiave(sub, taskId));
    for (const k of this.chiavi) if (k.startsWith(`anteprima|${taskId}|`)) this.scarta(k);
  }

  segnaAutorevole(taskId: string): void {
    this.autorevoli.add(taskId);
  }

  autorevole(taskId: string): boolean {
    return this.autorevoli.has(taskId);
  }

  dimenticaAutorevole(taskId: string): void {
    this.autorevoli.delete(taskId);
  }

  private scarta(k: string): void {
    this.transito.togli(k);
    this.chiavi.delete(k);
  }
}

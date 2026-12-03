/**
 * Potatura delle mappe in memoria dei limiti, senza scansioni complete: la Map conserva l'ordine di inserimento, quindi chi
 * scade per primo sta in testa (chi aggiorna una voce la cancella e la reinserisce). Prima di aggiungere una voce nuova si tolgono
 * dalla testa le voci scadute e, se si è comunque al tetto, le più vecchie: costo ammortizzato O(1) a richiesta, memoria limitata.
 */
export function potaTesta<V>(m: Map<string, V>, scaduta: (v: V) => boolean, maxVoci: number): void {
  for (const [k, v] of m) {
    if (m.size < maxVoci && !scaduta(v)) return;
    m.delete(k);
  }
}

/** Tetto predefinito di chiavi distinte tenute in memoria (un IP per chiave): ordine di grandezza di pochi MB. */
export const MAX_CHIAVI_LIMITE = 10_000;

/**
 * Finestra fissa di un minuto per chiave (fonte). In memoria: il servizio gira con una replica.
 * Le finestre scadute vengono tolte e le chiavi non superano `maxChiavi` (al tetto si scarta la più vecchia, che riparte da zero).
 */
export function creaRateLimit(perMinuto: number, ora: () => number = Date.now, maxChiavi: number = MAX_CHIAVI_LIMITE) {
  const finestre = new Map<string, { inizio: number; n: number }>();
  const verifica = (chiave: string): boolean => {
    const t = ora();
    const f = finestre.get(chiave);
    if (!f || t - f.inizio >= 60_000) {
      // Nuova finestra: la voce va in coda (ordine = inizio della finestra) dopo aver potato la testa.
      finestre.delete(chiave);
      potaTesta(finestre, (v) => t - v.inizio >= 60_000, maxChiavi);
      finestre.set(chiave, { inizio: t, n: 1 });
      return true;
    }
    f.n += 1;
    return f.n <= perMinuto;
  };
  /** Chiavi in memoria (per i test e per controllare che il tetto regga). */
  return Object.assign(verifica, { dimensione: () => finestre.size });
}

/**
 * Blocco dopo troppi rifiuti dalla stessa chiave (IP): `max` rifiuti entro `finestraMs` bloccano la chiave per `bloccoMs`.
 * In memoria, una sola replica. Un riuscito non azzera il conteggio: solo la scadenza della finestra.
 * Al massimo `maxChiavi` chiavi in memoria (al tetto si scarta la meno recente); per chiave non si tengono più di `max` rifiuti.
 */
export function creaBloccoRifiuti(o: { max: number; finestraMs: number; bloccoMs: number; ora?: () => number; maxChiavi?: number }) {
  const ora = o.ora ?? Date.now;
  const maxChiavi = o.maxChiavi ?? MAX_CHIAVI_LIMITE;
  const stato = new Map<string, { rifiuti: number[]; finoA: number }>();
  const scaduta = (t: number) => (v: { rifiuti: number[]; finoA: number }) => v.finoA <= t && v.rifiuti.every((x) => t - x >= o.finestraMs);
  return {
    /** Chiavi in memoria (per i test e per controllare che il tetto regga). */
    dimensione: () => stato.size,
    /** True se la chiave è oggi bloccata. */
    bloccato(chiave: string): boolean {
      const v = stato.get(chiave);
      return v !== undefined && v.finoA > ora();
    },
    /** Registra un rifiuto. True se questo rifiuto ha appena fatto scattare il blocco. */
    rifiuto(chiave: string): boolean {
      const t = ora();
      const v = stato.get(chiave) ?? { rifiuti: [], finoA: 0 };
      if (v.finoA > t) return false;
      // Voce aggiornata o nuova: in coda, dopo aver potato la testa.
      stato.delete(chiave);
      potaTesta(stato, scaduta(t), maxChiavi);
      v.rifiuti = v.rifiuti.filter((x) => t - x < o.finestraMs).slice(-(o.max - 1));
      v.rifiuti.push(t);
      stato.set(chiave, v);
      if (v.rifiuti.length < o.max) return false;
      v.finoA = t + o.bloccoMs;
      v.rifiuti = [];
      return true;
    },
  };
}

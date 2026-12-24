// Client minimo di Gotenberg (#103, #110): HTML -> PDF con Chromium. Gotenberg è un servizio interno del cluster (GOTENBERG_URL, solo indirizzi interni:
// src/config.ts). fetch e FormData sono quelli nativi di Node: nessuna dipendenza. Il documento passa solo in RAM: né l'HTML né il PDF toccano il disco o il DB,
// e nei messaggi d'errore non c'è mai il contenuto (né della richiesta né della risposta).
export class ErroreGotenberg extends Error {
  constructor(readonly motivo: 'rete' | 'rifiutato' | 'risposta_non_valida') {
    super(`Gotenberg: ${motivo}`);
    this.name = 'ErroreGotenberg';
  }
}

/** Converte un documento HTML (un solo file index.html, senza risorse esterne) in PDF. */
export type ConvertiInPdf = ((html: string) => Promise<Buffer>) & {
  /** Prova leggera (`GET /health`): fallisce se Gotenberg non risponde o se Chromium è giù. Serve prima di riservare un numero. */
  pronto(): Promise<void>;
};

export interface OpzioniGotenberg {
  /** Indirizzo interno senza barra finale, es. http://gotenberg:3000. */
  url: string;
  /** Per le prove. */
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/** Un PDF di una proforma pesa poche centinaia di KB: oltre questo limite la risposta non è quella attesa. */
const PDF_MAX_BYTE = 20 * 1024 * 1024;

export function creaGotenberg(o: OpzioniGotenberg): ConvertiInPdf {
  const f = o.fetchFn ?? fetch;
  const converti = async (html: string): Promise<Buffer> => {
    const form = new FormData();
    form.append('files', new Blob([html], { type: 'text/html; charset=utf-8' }), 'index.html');
    form.append('preferCssPageSize', 'true');
    let res: Response;
    try {
      res = await f(`${o.url}/forms/chromium/convert/html`, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(o.timeoutMs ?? 30_000) });
    } catch {
      throw new ErroreGotenberg('rete');
    }
    if (!res.ok) throw new ErroreGotenberg('rifiutato');
    // Dimensione dichiarata oltre il tetto: si rifiuta subito, senza leggere il corpo. Poi si legge a blocchi fermandosi al tetto (mai tutto in memoria).
    const dichiarata = Number(res.headers.get('content-length'));
    if (Number.isFinite(dichiarata) && dichiarata > PDF_MAX_BYTE) {
      await res.body?.cancel().catch(() => undefined);
      throw new ErroreGotenberg('risposta_non_valida');
    }
    const blocchi: Uint8Array[] = [];
    let totale = 0;
    try {
      const lettore = res.body?.getReader();
      while (lettore) {
        const { done, value } = await lettore.read();
        if (done) break;
        totale += value.length;
        if (totale > PDF_MAX_BYTE) {
          await lettore.cancel().catch(() => undefined);
          throw new ErroreGotenberg('risposta_non_valida');
        }
        blocchi.push(value);
      }
    } catch (e) {
      if (e instanceof ErroreGotenberg) throw e;
      throw new ErroreGotenberg('rete');
    }
    const pdf = Buffer.concat(blocchi);
    if (pdf.length < 8 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new ErroreGotenberg('risposta_non_valida');
    return pdf;
  };
  const pronto = async (): Promise<void> => {
    let res: Response;
    try {
      res = await f(`${o.url}/health`, { redirect: 'error', signal: AbortSignal.timeout(5_000) });
    } catch {
      throw new ErroreGotenberg('rete');
    }
    // Conta solo Chromium (LibreOffice giù dà 503 ma i PDF da HTML escono). Senza /health o senza il dettaglio dei moduli: il servizio risponde, si prosegue.
    const salute = (await res.json().catch(() => undefined)) as { details?: { chromium?: { status?: unknown } } } | null | undefined;
    if (salute?.details?.chromium?.status === 'down') throw new ErroreGotenberg('rifiutato');
  };
  return Object.assign(converti, { pronto });
}

// Prova di una Chiave API ClickUp prima di salvarla dal portale (#210): una sola lettura dei campi della lista delle fatture. Mai scritture, mai il valore nei log.
export type EsitoProvaChiave = 'ok' | 'rifiutata' | 'irraggiungibile';
export type ProvaChiaveClickUp = (token: string) => Promise<EsitoProvaChiave>;

export function creaProvaChiaveClickUp(o: { apiUrl: string; lista: string; fetchFn?: typeof fetch; timeoutMs?: number }): ProvaChiaveClickUp {
  return async (token) => {
    try {
      const r = await (o.fetchFn ?? fetch)(`${o.apiUrl}/list/${encodeURIComponent(o.lista)}/field`, {
        headers: { Authorization: token.trim() },
        redirect: 'manual',
        signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
      });
      await r.body?.cancel();
      if (r.status === 200) return 'ok';
      return r.status >= 400 && r.status < 500 && r.status !== 429 ? 'rifiutata' : 'irraggiungibile';
    } catch {
      return 'irraggiungibile';
    }
  };
}

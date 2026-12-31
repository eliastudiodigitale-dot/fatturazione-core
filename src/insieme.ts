// Letture e scritture indipendenti in parallelo, con l'errore sempre uguale: si aspettano tutte e si lancia il primo nell'ordine dato, non il primo arrivato.
type Valori<T extends readonly unknown[]> = { -readonly [K in keyof T]: Awaited<T[K]> };

export async function insieme<T extends readonly unknown[] | []>(promesse: T): Promise<Valori<T>> {
  const esiti = await Promise.allSettled(promesse);
  for (const e of esiti) if (e.status === 'rejected') throw e.reason;
  return esiti.map((e) => (e as PromiseFulfilledResult<unknown>).value) as Valori<T>;
}

/**
 * Una lettura partita in anticipo: l'errore (se c'è) esce solo quando la si chiede, nel punto in cui la si leggeva prima. Se non la si chiede non resta
 * nessuna promessa senza gestione.
 */
export function presto<T>(p: Promise<T>): () => Promise<T> {
  const esito = p.then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e }),
  );
  return async () => {
    const x = await esito;
    if (!x.ok) throw x.e;
    return x.v;
  };
}

/**
 * Come `insieme`, ma al massimo `quante` insieme (la coda di ClickUp ha un tetto). Dopo il primo errore non parte altro; si aspetta chi è in volo
 * e si lancia l'errore dell'elemento più in alto nell'elenco: partono in ordine, quindi è sempre lo stesso.
 */
export async function aGruppi<T, R>(elementi: readonly T[], quante: number, f: (e: T) => Promise<R>): Promise<R[]> {
  const esiti: R[] = new Array<R>(elementi.length);
  let prossimo = 0;
  const errori: { i: number; errore: unknown }[] = [];
  const lavora = async () => {
    while (errori.length === 0 && prossimo < elementi.length) {
      const i = prossimo++;
      try {
        esiti[i] = await f(elementi[i]!);
      } catch (errore) {
        errori.push({ i, errore });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(quante, elementi.length) }, lavora));
  if (errori.length > 0) throw errori.sort((a, b) => a.i - b.i)[0]!.errore;
  return esiti;
}

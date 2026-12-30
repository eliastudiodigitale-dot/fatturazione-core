// Segno persistente dell'email di una proforma (#219): righe in `storico` (append-only, senza scadenza), con `da_stato = a_stato` e nel dettaglio solo
// `{ da: 'email', invio, codice? }`. Mai indirizzi, note o importi; mai le chiavi che la pulizia conta come dati personali. Vale l'ultima riga con `invio`.
//   previsto = approvata, invio mai cominciato; iniziato = salvata PRIMA di chiamare Brevo (senza seguito: esito incerto); inviata; fallita (rifiuto certo);
//   incerta (Brevo non ha risposto in modo certo). Con `inviata` non si rimanda mai; con `iniziato` e `incerta` solo con conferma esplicita.
import type { Interrogabile } from './db.js';
import type { CodiceErroreEmail } from './email-brevo.js';

export type StatoInvio = 'previsto' | 'iniziato' | 'inviata' | 'fallita' | 'incerta';
export interface UltimoInvio {
  /** Id della riga di storico: la pagina lo rimanda con "Riprova email", così due schede non inviano due volte. */
  id: string;
  stato: StatoInvio;
  codice: string | null;
}

/** Rifiuti di cui si è certi che l'email non è partita. Ogni altro codice, anche nuovo, vale incerto. */
const CERTI: ReadonlySet<CodiceErroreEmail> = new Set<CodiceErroreEmail>(['dati_non_validi', 'chiave_errata', 'rifiutata', 'troppe_richieste']);
export const esitoCerto = (codice: CodiceErroreEmail): boolean => CERTI.has(codice);

const NOTI: ReadonlySet<string> = new Set<StatoInvio>(['previsto', 'iniziato', 'inviata', 'fallita', 'incerta']);

export async function ultimoInvio(db: Interrogabile, documentoId: string): Promise<UltimoInvio | undefined> {
  const r = await db.query<{ id: string; invio: string | null; codice: string | null }>(
    `SELECT id::text AS id, dettaglio->>'invio' AS invio, dettaglio->>'codice' AS codice FROM storico WHERE documento_id = $1 AND dettaglio ? 'invio' ORDER BY storico.id DESC LIMIT 1`,
    [documentoId],
  );
  const x = r.rows[0];
  if (!x) return undefined;
  // Un valore sconosciuto vale incerto: nel dubbio non si rimanda da soli.
  return { id: x.id, stato: (NOTI.has(x.invio ?? '') ? x.invio : 'incerta') as StatoInvio, codice: x.codice };
}

/** Aggiunge la riga (lo stato del documento non cambia). Restituisce il suo id. */
export async function scriviInvio(db: Interrogabile, documentoId: string, invio: StatoInvio, codice?: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) SELECT d.id, d.stato, d.stato, $2::jsonb FROM documenti d WHERE d.id = $1 RETURNING id::text AS id`,
    [documentoId, JSON.stringify({ da: 'email', invio, ...(codice ? { codice } : {}) })],
  );
  const id = r.rows[0]?.id;
  if (!id) throw new Error('riga dell’invio non scritta');
  return id;
}

/**
 * L'esito dopo Brevo: se non si riesce a scriverlo si riprova 3 volte, poi resta `iniziato`, cioè incerto (mai un reinvio automatico).
 * Restituisce l'id della riga scritta, undefined se non si è riusciti.
 */
export async function scriviEsitoInvio(db: Interrogabile, documentoId: string, invio: 'inviata' | 'fallita' | 'incerta', codice: string | undefined, log: { error(o: object, msg: string): void }, attesaMs = 200): Promise<string | undefined> {
  for (let tentativo = 0; tentativo <= 3; tentativo++) {
    try {
      return await scriviInvio(db, documentoId, invio, codice);
    } catch (e) {
      if (tentativo === 3) log.error({ evento: 'proforma_esito_email_non_scritto', invio, pg: (e as { code?: string }).code }, 'proforma: esito dell’email non scritto');
      else await new Promise((ok) => setTimeout(ok, attesaMs));
    }
  }
  return undefined;
}

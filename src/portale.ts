// Funzioni di servizio del portale: conteggi delle viste dei ticket (vuoti, S3), ricerca globale, risposte rapide.
import type { Interrogabile } from './db.js';
import { ErroreCrm } from './crm-ops.js';
import { ATTIVITA_DOC, TOT_DOC, Condizioni, businessDocumenti, escludiNascosti, perIlike, type Ambito } from './sql.js';

/** Numeri accanto alle viste dei ticket: tutti a zero, i ticket non sono nel DB (#74) e saranno su ClickUp (S3, #72). */
export async function conteggiViste(_pool: Interrogabile, _ambito: Ambito, _chi: string, _business?: string[]) {
  return { aperti: 0, da_prendere: 0, non_assegnati: 0, miei: 0, in_attesa: 0, sla_scaduti: 0, sla_a_rischio: 0, risolti_7g: 0 } as Record<string, number>;
}

/** Ricerca globale: solo documenti, per numero o riferimento (nome e P.IVA del cliente non sono nel DB, #84; ticket e clienti sono in ClickUp, S3: gruppi vuoti), pochi risultati, solo nell'ambito di chi cerca. */
export async function cerca(pool: Interrogabile, ambito: Ambito, q: string, business?: string[], nascosti: readonly string[] = []) {
  const testo = q.trim();
  if (testo.length < 2) return { ticket: [], clienti: [], documenti: [] };
  const like = perIlike(testo);
  const b = await businessDocumenti(pool, ambito, business);
  const cond = new Condizioni();
  if (b !== null) cond.aggiungi('d.business = ANY(?)', b);
  cond.aggiungi(`(d.ref ILIKE ? OR (d.numero::text || '/' || d.anno::text) ILIKE ?)`, like);
  escludiNascosti(cond, nascosti);
  const d = ambito.soldi
    ? await pool.query(
        `SELECT d.ref, d.tipo, d.numero, d.anno, d.stato, ${ATTIVITA_DOC} AS business, ${TOT_DOC} AS totale
           FROM documenti d ${cond.where}
          ORDER BY d.data_riserva DESC LIMIT 6`,
        cond.params,
      )
    : { rows: [] };
  return { ticket: [], clienti: [], documenti: d.rows };
}

// ------------------------------------------------------------------ risposte rapide

export interface DatiRisposta {
  nome?: string;
  testo?: string;
  business?: string | null;
}

/** Risposte valide per l'ambito: quelle di tutte le attività e quelle delle attività consentite. */
export async function elencoRisposte(pool: Interrogabile, ambito: Ambito) {
  const r = await pool.query(
    `SELECT id, nome, testo, business FROM risposte_rapide
      WHERE attivo AND ($1::text[] IS NULL OR business IS NULL OR business = ANY($1::text[])) ORDER BY lower(nome)`,
    [ambito.business],
  );
  return r.rows as { id: string; nome: string; testo: string; business: string | null }[];
}

export async function creaRisposta(pool: Interrogabile, r: DatiRisposta & { nome: string; testo: string }, chi: string): Promise<number> {
  const x = await pool.query<{ id: string }>('INSERT INTO risposte_rapide (nome, testo, business, creato_da) VALUES ($1,$2,$3,$4) RETURNING id', [r.nome.trim(), r.testo.trim(), r.business ?? null, chi]);
  return Number(x.rows[0]!.id);
}

export async function aggiornaRisposta(pool: Interrogabile, id: number, r: DatiRisposta): Promise<void> {
  const x = await pool.query(
    `UPDATE risposte_rapide SET nome = COALESCE($2, nome), testo = COALESCE($3, testo), business = CASE WHEN $4::boolean THEN $5 ELSE business END WHERE id = $1 AND attivo`,
    [id, r.nome?.trim() ?? null, r.testo?.trim() ?? null, r.business !== undefined, r.business ?? null],
  );
  if (!x.rowCount) throw new ErroreCrm(404, 'risposta non trovata');
}

export async function eliminaRisposta(pool: Interrogabile, id: number): Promise<void> {
  const x = await pool.query('UPDATE risposte_rapide SET attivo = false WHERE id = $1 AND attivo', [id]);
  if (!x.rowCount) throw new ErroreCrm(404, 'risposta non trovata');
}

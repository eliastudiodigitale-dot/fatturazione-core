// Parti comuni del portale rimaste dopo che CRM e ticket sono usciti dal DB (#59, #74): CRM e ticket vivono solo in ClickUp e
// saranno costruiti lì (S3, #72). Qui restano: l'errore delle API, la risposta "non disponibile" per le funzioni non ancora
// ricostruite, gli utenti del portale (solo sub e ruoli, #76) e l'esportazione CSV.
import type { Interrogabile } from './db.js';
import type { Ambito } from './sql.js';

export class ErroreCrm extends Error {
  constructor(
    readonly codice: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 501 | 502 | 503,
    msg: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(msg);
  }
}

/** Messaggio mostrato dal portale per le funzioni di CRM e ticket in attesa di ClickUp. */
export const MESSAGGIO_NON_DISPONIBILE = 'Funzione non ancora disponibile: CRM e ticket saranno su ClickUp (S3, #72).';

/** 501 con codice `non_disponibile`: scritture e dettagli di CRM e ticket finché non sono ricostruiti su ClickUp. */
export const nonDisponibile = (): ErroreCrm => new ErroreCrm(501, MESSAGGIO_NON_DISPONIBILE, { codice: 'non_disponibile' });

/** Chi ha fatto accesso al portale: i possibili assegnatari. Un ruolo ristretto vede solo chi lavora sulle sue stesse attività. Solo sub e ruoli (#76). */
export async function utentiAssegnabili(pool: Interrogabile, ambito: Ambito) {
  const r = await pool.query(
    `SELECT sub, ruoli FROM utenti_dashboard WHERE ($1::text[] IS NULL OR business IS NULL OR business && $1::text[]) ORDER BY sub LIMIT 100`,
    [ambito.business],
  );
  return r.rows;
}

/** Registra l'accesso: solo sub, ruoli e attività consentite. Nome ed email non si salvano (#76). */
export async function registraUtente(pool: Interrogabile, s: { sub: string; ruoli: string[]; business: string[] | null }): Promise<void> {
  await pool.query(
    `INSERT INTO utenti_dashboard (sub, ruoli, business, ultimo_accesso) VALUES ($1,$2,$3, now())
     ON CONFLICT (sub) DO UPDATE SET ruoli = EXCLUDED.ruoli, business = EXCLUDED.business, ultimo_accesso = now()`,
    [s.sub, s.ruoli, s.business],
  );
}

// ------------------------------------------------------------------ esportazione CSV

/** CSV per Excel italiano: separatore ";", BOM, virgolette doppie e protezione dalle formule (=, +, -, @ in testa a un testo). */
export function inCsv(righe: Record<string, unknown>[], colonne: { chiave: string; titolo: string }[]): string {
  const cella = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `﻿${[colonne.map((c) => cella(c.titolo)).join(';'), ...righe.map((r) => colonne.map((c) => cella(r[c.chiave])).join(';'))].join('\r\n')}\r\n`;
}

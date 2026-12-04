// Helper condivisi dalle API del portale (sessione, permessi, schemi JSON). Ri-esportati da dashboard-api.ts: i file api-*.ts delle sezioni
// importano da qui, così non c'è un ciclo di import con dashboard-api.ts che li registra.
import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { ErroreCrm } from './crm-ops.js';
import { ErroreRichiesta } from './api-crm.js';
import { ambitoDiSessione, permessiDiSessione, type Permessi, type Sessione } from './dashboard-auth.js';
import type { Ambito } from './sql.js';

/** Controlli da mettere come preHandler: `lettura` = sessione; `scrittura` = sessione + protezione CSRF. */
export interface Guardie {
  lettura: preHandlerAsyncHookHandler[];
  scrittura: preHandlerAsyncHookHandler[];
}

export const testo = (max: number) => ({ type: 'string', minLength: 1, maxLength: max });
export const testoOVuoto = (max: number) => ({ type: 'string', maxLength: max });
export const businessSchema = { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' };
export const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', additionalProperties: false, required, properties });

export const idNum = (s: string): number => {
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1) throw new ErroreRichiesta('id non valido');
  return n;
};

/** Sessione, ambito, permessi e nome di chi sta chiedendo (per i registri delle modifiche). */
export const ctx = (req: FastifyRequest): { s: Sessione; ambito: Ambito; p: Permessi; chi: string } => {
  const s = req.sessione!;
  return { s, ambito: ambitoDiSessione(s), p: permessiDiSessione(s), chi: s.email ?? s.nome };
};
/** 403 se il ruolo non ha il permesso. */
export const consenti = (ok: boolean, cosa: string) => {
  if (!ok) throw new ErroreCrm(403, `il tuo ruolo non può ${cosa}`);
};
/** 403 se l'attività non è tra quelle visibili a chi chiede. */
export const attivitaConsentita = (ambito: Ambito, b: string) => {
  if (ambito.business !== null && !ambito.business.includes(b)) throw new ErroreCrm(403, 'attività non consentita');
};

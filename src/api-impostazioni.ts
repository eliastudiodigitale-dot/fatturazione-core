// API del portale: sezione impostazioni. Vuoto per ora, registrato da registraOperativo (src/dashboard-api.ts).
// Le rotte nuove stanno sotto /dashboard/api; ogni scrittura usa guardie.scrittura (sessione + CSRF) e controlla i permessi con consenti(ctx(req).p.<permesso>, ...).
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import type { Guardie } from './api-comune.js';

export function registraImpostazioni(_app: FastifyInstance, _deps: DepsOperativo, _guardie: Guardie): void {
  // rotte della sezione: da aggiungere qui
}

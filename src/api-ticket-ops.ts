// API del portale: sezione ticket. Registrata da registraOperativo (src/dashboard-api.ts).
// I ticket non hanno tabelle nel DB (#59, #74): vivranno in ClickUp (#72, S3). Per ora le letture sono vuote e le scritture rispondono
// 501 `non_disponibile` (src/crm-ops.ts), con la stessa autenticazione e lo stesso CSRF di sempre, così il portale non si rompe.
// Ogni scrittura controlla prima il ruolo (403, come in tutte le altre rotte con consenti e ctx) e poi risponde 501. Le letture richiedono la sessione:
// la sezione Ticket è visibile a tutti i ruoli (solo ticketScrive limita le scritture, src/dashboard-auth.ts).
// Il controllo dell'attività (attivitaConsentita) si metterà con S3, quando le rotte avranno il corpo della richiesta.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, type Guardie } from './api-comune.js';
import { nonDisponibile } from './crm-ops.js';

export function registraTicketOps(app: FastifyInstance, _deps: DepsOperativo, guardie: Guardie): void {
  const P = '/dashboard/api';
  const { lettura, scrittura } = guardie;

  // KPI per assegnatario: vuoto.
  app.get(`${P}/kpi/assegnatari`, { preHandler: lettura }, async () => ({ assegnatari: [] }));

  app.get(`${P}/ticket/:ref/conversazione`, { preHandler: lettura }, async () => {
    throw nonDisponibile();
  });

  const scritture: [method: 'POST' | 'PATCH', url: string, cosa: string][] = [
    ['POST', '/ticket', 'aprire ticket'],
    ['PATCH', '/ticket/:ref', 'modificare i ticket'],
    ['POST', '/ticket/:ref/messaggi', 'rispondere ai ticket'],
    ['POST', '/ticket/bulk', 'modificare i ticket'],
  ];
  for (const [method, url, cosa] of scritture) {
    app.route({
      method,
      url: `${P}${url}`,
      preHandler: scrittura,
      handler: async (req) => {
        consenti(ctx(req).p.ticketScrive, cosa);
        throw nonDisponibile();
      },
    });
  }
}

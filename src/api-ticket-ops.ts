// API del portale: sezione ticket. Registrata da registraOperativo (src/dashboard-api.ts).
// I ticket non hanno tabelle nel DB (#59, #74): vivranno in ClickUp (#72, S3). Per ora le letture sono vuote e le scritture rispondono
// 501 `non_disponibile` (src/crm-ops.ts), con la stessa autenticazione e lo stesso CSRF di sempre, così il portale non si rompe.
// DA RIMETTERE in S3/#72: quando il ticketing sarà ricostruito in ClickUp, queste rotte devono riavere consenti(p.ticketScrive) per le scritture e il
// controllo di ambito business. Oggi basta la sessione (e il CSRF sulle scritture) perché rispondono solo 501 o liste vuote.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import type { Guardie } from './api-comune.js';
import { nonDisponibile } from './crm-ops.js';

export function registraTicketOps(app: FastifyInstance, _deps: DepsOperativo, guardie: Guardie): void {
  const P = '/dashboard/api';
  const { lettura, scrittura } = guardie;

  // KPI per assegnatario: vuoto.
  app.get(`${P}/kpi/assegnatari`, { preHandler: lettura }, async () => ({ assegnatari: [] }));

  app.get(`${P}/ticket/:ref/conversazione`, { preHandler: lettura }, async () => {
    throw nonDisponibile();
  });

  const scritture: [method: 'POST' | 'PATCH', url: string][] = [
    ['POST', '/ticket'],
    ['PATCH', '/ticket/:ref'],
    ['POST', '/ticket/:ref/messaggi'],
    ['POST', '/ticket/bulk'],
  ];
  for (const [method, url] of scritture) {
    app.route({
      method,
      url: `${P}${url}`,
      preHandler: scrittura,
      handler: async () => {
        throw nonDisponibile();
      },
    });
  }
}

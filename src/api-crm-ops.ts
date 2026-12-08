// API del portale: sezione CRM (clienti, contatti, note, attività, trattative, viste salvate). Registrata da registraOperativo (src/dashboard-api.ts).
// Il CRM non ha tabelle nel DB (#59, #74): vive solo in ClickUp e sarà ricostruito lì (S3, #72). Per ora le liste sono vuote e le scritture e
// i dettagli rispondono 501 `non_disponibile` (src/crm-ops.ts), con la stessa autenticazione e lo stesso CSRF di sempre, così il portale non si rompe.
// DA RIMETTERE in S3/#72: quando il CRM sarà ricostruito su ClickUp, queste rotte devono riavere i controlli di prima: consenti(p.crmScrive | p.crmAnagrafica)
// secondo la rotta e il controllo di ambito business. Oggi basta la sessione (e il CSRF sulle scritture) perché rispondono solo 501 o liste vuote.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import type { Guardie } from './api-comune.js';
import { nonDisponibile } from './crm-ops.js';

const FASI = ['nuova', 'contattato', 'proposta', 'trattativa', 'vinta', 'persa'] as const;

export function registraCrmOps(app: FastifyInstance, _deps: DepsOperativo, guardie: Guardie): void {
  const P = '/dashboard/api';
  const { lettura, scrittura } = guardie;

  // Liste: vuote, con la forma di sempre.
  app.get(`${P}/clienti-duplicati`, { preHandler: lettura }, async () => ({ duplicati: [] }));
  app.get(`${P}/attivita`, { preHandler: lettura }, async () => ({ totale: 0, attivita: [] }));
  app.get(`${P}/opportunita`, { preHandler: lettura }, async () => ({ opportunita: [], per_fase: FASI.map((fase) => ({ fase, n: 0, valore: null })) }));
  app.get(`${P}/viste`, { preHandler: lettura }, async () => ({ viste: [] }));

  // Dettagli: 501.
  app.get(`${P}/clienti/:id/scheda`, { preHandler: lettura }, async () => {
    throw nonDisponibile();
  });

  // Scritture: 501.
  const scritture: [method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string][] = [
    ['POST', '/clienti'],
    ['PATCH', '/clienti/:id'],
    ['PUT', '/clienti/:id/piano-sla'],
    ['POST', '/clienti/:id/contatti'],
    ['PATCH', '/contatti/:id'],
    ['DELETE', '/contatti/:id'],
    ['POST', '/clienti/:id/note'],
    ['PATCH', '/note/:id'],
    ['DELETE', '/note/:id'],
    ['POST', '/attivita'],
    ['PATCH', '/attivita/:id'],
    ['DELETE', '/attivita/:id'],
    ['POST', '/opportunita'],
    ['PATCH', '/opportunita/:id'],
    ['POST', '/viste'],
    ['DELETE', '/viste/:id'],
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

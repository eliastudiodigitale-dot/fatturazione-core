// API del portale: sezione CRM (clienti, contatti, note, attività, trattative, viste salvate). Registrata da registraOperativo (src/dashboard-api.ts).
// Il CRM non ha tabelle nel DB (#59, #74): vive solo in ClickUp e sarà ricostruito lì (S3, #72). Clienti e scheda cliente si leggono da ClickUp in sola
// lettura (S3-B, #89: src/clienti-crm.ts); il resto ha liste vuote e le scritture rispondono 501 `non_disponibile` (src/crm-ops.ts), con la stessa
// autenticazione e lo stesso CSRF di sempre, così il portale non si rompe.
// Ogni scrittura controlla prima il ruolo (403, come in tutte le altre rotte con consenti e ctx) e poi risponde 501: CSRF, sessione e ruolo restano
// quelli di sempre quando il CRM sarà su ClickUp. Le letture richiedono la sessione: tutti i ruoli del portale vedono il CRM (src/dashboard-auth.ts).
// Il controllo dell'attività (attivitaConsentita) si metterà con S3, quando le rotte avranno il corpo della richiesta.
import type { FastifyInstance } from 'fastify';
import type { DepsOperativo } from './dashboard-api.js';
import { consenti, ctx, type Guardie } from './api-comune.js';
import type { Permessi } from './dashboard-auth.js';
import { nonDisponibile } from './crm-ops.js';

const FASI = ['nuova', 'contattato', 'proposta', 'trattativa', 'vinta', 'persa'] as const;

export function registraCrmOps(app: FastifyInstance, deps: DepsOperativo, guardie: Guardie): void {
  const P = '/dashboard/api';
  const { lettura, scrittura } = guardie;

  // Liste: vuote, con la forma di sempre.
  app.get(`${P}/clienti-duplicati`, { preHandler: lettura }, async () => ({ duplicati: [] }));
  app.get(`${P}/attivita`, { preHandler: lettura }, async () => ({ totale: 0, attivita: [] }));
  app.get(`${P}/opportunita`, { preHandler: lettura }, async () => ({ opportunita: [], per_fase: FASI.map((fase) => ({ fase, n: 0, valore: null })) }));
  app.get(`${P}/viste`, { preHandler: lettura }, async () => ({ viste: [] }));

  // Scheda cliente (S3-B, sola lettura da ClickUp, con l'ambito della sessione): CRM spento = 501 come prima; fuori ambito o inesistente = 404.
  app.get<{ Params: { id: string } }>(`${P}/clienti/:id/scheda`, { preHandler: lettura }, async (req) => {
    if (!deps.clientiCrm) throw nonDisponibile();
    return deps.clientiCrm.scheda(ctx(req).ambito, req.params.id);
  });

  // Scritture: prima il ruolo (403), poi 501. /viste (viste salvate) resta con la sola sessione e il CSRF.
  type Scrittura = [method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, permesso: keyof Permessi | null, cosa: string];
  const scritture: Scrittura[] = [
    ['POST', '/clienti', 'crmAnagrafica', 'creare clienti'],
    ['PATCH', '/clienti/:id', 'crmAnagrafica', 'modificare i clienti'],
    ['PUT', '/clienti/:id/piano-sla', 'crmAnagrafica', 'cambiare il piano di assistenza'],
    ['POST', '/clienti/:id/contatti', 'crmScrive', 'modificare i contatti'],
    ['PATCH', '/contatti/:id', 'crmScrive', 'modificare i contatti'],
    ['DELETE', '/contatti/:id', 'crmScrive', 'modificare i contatti'],
    ['POST', '/clienti/:id/note', 'crmScrive', 'scrivere note'],
    ['PATCH', '/note/:id', 'crmScrive', 'modificare le note'],
    ['DELETE', '/note/:id', 'crmScrive', 'modificare le note'],
    ['POST', '/attivita', 'crmScrive', 'creare attività'],
    ['PATCH', '/attivita/:id', 'crmScrive', 'modificare le attività'],
    ['DELETE', '/attivita/:id', 'crmScrive', 'modificare le attività'],
    ['POST', '/opportunita', 'crmAnagrafica', 'creare trattative'],
    ['PATCH', '/opportunita/:id', 'crmAnagrafica', 'modificare le trattative'],
    ['POST', '/viste', null, ''],
    ['DELETE', '/viste/:id', null, ''],
  ];
  for (const [method, url, permesso, cosa] of scritture) {
    app.route({
      method,
      url: `${P}${url}`,
      preHandler: scrittura,
      handler: async (req) => {
        if (permesso) consenti(ctx(req).p[permesso], cosa);
        throw nonDisponibile();
      },
    });
  }
}

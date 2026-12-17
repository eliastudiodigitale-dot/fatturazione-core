// Possibili doppioni tra i clienti (lista CLIENTI in ClickUp, #96, #98): schede con la stessa partita IVA o la stessa email, normalizzate come nel controllo
// della creazione (src/clienti-scrittura.ts). Sola lettura: le schede si uniscono a mano in ClickUp, il portale non cancella né archivia clienti.
// Un cliente archiviato nello stato "archiviato" conta come doppione (#98); le task archiviate con l'archiviazione di ClickUp non si leggono.
// Ambito (#90): chi non è owner vede solo le schede della propria attività e solo i gruppi in cui ne ha almeno due; una scheda di un'altra attività non si rivela.
// Nessun dato di cliente nel DB, nei log o su disco (#59, #74): partita IVA ed email si leggono da ClickUp e restano nella risposta e nella cache di 3 minuti.
import type { PortaleClickUp } from './clickup-cache.js';
import { idDi, type AmbitoClienti } from './clienti-ambito.js';
import { nomeDi, testoDi } from './clienti-documenti.js';
import { nonDisponibile } from './crm-ops.js';
import { businessEffettivi, normalizzaEmail, normalizzaPiva, type Ambito } from './sql.js';

const GRUPPI_MAX = 200;

export interface GruppoDuplicati {
  motivo: 'email' | 'partita_iva';
  /** Valore normalizzato in comune. */
  valore: string;
  schede: { id: string; nome: string; businesses: string[] }[];
}

export interface ClientiDuplicati {
  readonly attivo: boolean;
  duplicati(ambito: Ambito): Promise<{ duplicati: GruppoDuplicati[]; vecchio: boolean }>;
}

export interface DepsDuplicati {
  portale?: PortaleClickUp;
  ambito: AmbitoClienti;
}

export function creaClientiDuplicati(deps: DepsDuplicati): ClientiDuplicati {
  const { portale, ambito: am } = deps;
  const lista = am.lista;
  const attivo = am.attivo;
  return {
    attivo,
    async duplicati(ambito) {
      if (!portale || !lista || !attivo) throw nonDisponibile();
      return am.proteggi(async () => {
        const letto = await portale.elenco(lista, { soloPadri: true });
        const ids = await am.leggiCampi(portale, ['business', 'azienda', 'partita_iva', 'email']);
        const voci = new Map(letto.valore.map((t) => [t.id, am.voceDi(t, ids.business)]));
        const { traduci } = await am.traduttore(portale, ambito, new Set([...voci.values()].filter((v): v is string => v !== null)));
        const eff = businessEffettivi(ambito);
        const gruppi = new Map<string, GruppoDuplicati>();
        for (const t of letto.valore) {
          if (t.archiviata) continue;
          const voce = voci.get(t.id) ?? null;
          const attivita = voce ? traduci(voce) : undefined;
          if (!am.ammesso(eff, attivita)) continue;
          const chiavi: [GruppoDuplicati['motivo'], string | null][] = [
            ['partita_iva', normalizzaPiva(testoDi(idDi(ids, 'partita_iva') ? t.campi[idDi(ids, 'partita_iva')!] : null))],
            ['email', normalizzaEmail(testoDi(idDi(ids, 'email') ? t.campi[idDi(ids, 'email')!] : null))],
          ];
          for (const [motivo, valore] of chiavi) {
            if (!valore) continue;
            const k = `${motivo}:${valore}`;
            const g = gruppi.get(k) ?? { motivo, valore, schede: [] };
            g.schede.push({ id: t.id, nome: nomeDi(t, ids.azienda) ?? '(senza nome)', businesses: attivita ? [attivita] : [] });
            gruppi.set(k, g);
          }
        }
        const duplicati = [...gruppi.values()]
          .filter((g) => g.schede.length > 1)
          .map((g) => ({ ...g, schede: g.schede.sort((a, b) => a.nome.localeCompare(b.nome, 'it', { sensitivity: 'base' }) || a.id.localeCompare(b.id)) }))
          .sort((a, b) => a.motivo.localeCompare(b.motivo) || a.valore.localeCompare(b.valore))
          .slice(0, GRUPPI_MAX);
        return { duplicati, vecchio: letto.vecchio };
      });
    },
  };
}

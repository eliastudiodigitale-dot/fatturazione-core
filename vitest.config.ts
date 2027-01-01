import { readdirSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Tre gruppi (docs/proposta-test-veloci.md). `npm test` li lancia insieme, un processo vitest per gruppo (scripts/test/tutti.mjs):
// in un processo solo vitest non fa girare in parallelo gruppi con un numero diverso di lavoratori.
// Un file nuovo finisce da sé nel gruppo "db", un file alla volta: va in SENZA_DB solo se non usa database, porte fisse né cartelle condivise.
const SENZA_DB = [
  'avvisi-ui',
  'chiave-principale-script',
  'cifratura',
  'clickup-business',
  'clickup-esplora',
  'crea-chiave-b2',
  'cronjob-offsite',
  'email-fattura-copia',
  'email-proforma',
  'fat-pagamenti-ui',
  'fat-stati-ui',
  'home-pagamenti-ui',
  'imp-business-ui',
  'imp-fatturazione-ui',
  'imp-proforme-ui',
  'imp-variabili-ui',
  'impostazioni-ui',
  'keycloak-aggiorna',
  'keycloak-otp',
  'keycloak-tema',
  'proforma-html',
  'proforma-lettura-lista',
  'proforme-ui',
  'rbac-elia',
  'script-rilascio',
  'stato-gruppi',
  'stripe-cliente',
  'togli-chiavi-server',
  'transito',
].map((n) => `tests/${n}.test.ts`);
// Ha un Postgres di prova tutto suo (usa e getta): i suoi Job eseguono SQL e toccano i trigger mentre il gruppo "db" lavora.
const RILASCIO = 'tests/pacchetto-rilascio.test.ts';

// Un nome scritto male nell'elenco lascerebbe il file, in silenzio, in un altro gruppo.
const presenti = new Set(readdirSync(new URL('./tests', import.meta.url)).map((f) => `tests/${f}`));
for (const f of [...SENZA_DB, RILASCIO]) if (!presenti.has(f)) throw new Error(`vitest.config.ts: ${f} non esiste`);

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 120_000,
    projects: [
      {
        extends: true,
        test: { name: 'db', include: ['tests/**/*.test.ts'], exclude: [...SENZA_DB, RILASCIO], globalSetup: ['tests/setup/globalSetup.ts'], fileParallelism: false },
      },
      {
        extends: true,
        test: { name: 'rilascio', include: [RILASCIO], globalSetup: ['tests/setup/globalSetupIsolato.ts'], setupFiles: ['tests/setup/usaPgIsolato.ts'], fileParallelism: false },
      },
      {
        extends: true,
        // 3 lavoratori: quanti sono i file lunghi di Keycloak; di più toglierebbe processore ai due gruppi con il database.
        test: { name: 'senza-db', include: SENZA_DB, maxWorkers: 3 },
      },
    ],
  },
});

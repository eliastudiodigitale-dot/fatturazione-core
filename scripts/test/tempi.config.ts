// Solo per la simulazione dei tempi (tempi-proforme.prova.ts): non fa parte di `npm test`.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: new URL('../..', import.meta.url).pathname,
  test: { include: ['scripts/test/*.prova.ts'], globalSetup: ['tests/setup/globalSetup.ts'], hookTimeout: 120_000 },
});

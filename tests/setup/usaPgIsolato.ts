// Gira prima del file di prova, quindi prima che env.ts legga contenitore e porta.
import { inject } from 'vitest';

const { container, porta } = inject('pgIsolato');
process.env.TEST_PG_CONTAINER = container;
process.env.TEST_PG_PORTA = String(porta);

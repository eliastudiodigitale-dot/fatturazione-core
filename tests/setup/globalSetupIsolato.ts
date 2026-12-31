// Secondo Postgres di prova, solo per pacchetto-rilascio: istanza separata perché ruoli e trigger valgono per tutta l'istanza.
// Porta libera scelta da Docker, contenitore tolto a fine prove.
import { spawn } from 'node:child_process';
import type { TestProject } from 'vitest/node';
import { prepara, sh } from './globalSetup.js';

declare module 'vitest' {
  export interface ProvidedContext {
    pgIsolato: { container: string; porta: number };
  }
}

export default function setup(project: TestProject) {
  const container = `fatturazione-test-pg-isolato-${process.pid}`;
  // Se vitest muore senza fare la pulizia (interruzione forzata, kill), la fa questo processo a parte.
  spawn('sh', ['-c', 'while kill -0 "$1" 2>/dev/null; do sleep 1; done; docker rm -f -v "$2"', 'guardiano', String(process.pid), container], { detached: true, stdio: 'ignore' }).unref();
  const togli = () => void sh(['rm', '-f', '-v', container]);
  try {
    sh(['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=test', '-p', '127.0.0.1::5432', 'postgres:16']);
    const porta = Number(sh(['port', container, '5432/tcp']).trim().split(':').pop());
    prepara(container);
    project.provide('pgIsolato', { container, porta });
  } catch (e) {
    togli();
    throw e;
  }
  return togli;
}

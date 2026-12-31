// `npm test`: i tre gruppi di vitest.config.ts insieme, un processo ciascuno, con un solo esito.
// Con argomenti (`npm test -- tests/x.test.ts`, `-t nome`) passa tutto a un vitest solo, come prima.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const VITEST = join(REPO, 'node_modules/vitest/vitest.mjs');
const GRUPPI = ['db', 'rilascio', 'senza-db'];
const argomenti = process.argv.slice(2);

const figli = new Set();
let interrotto = false;
// Ctrl+C arriva già a tutto il gruppo di processi: rimandarlo farebbe uscire vitest senza pulizia.
process.on('SIGINT', () => (interrotto = true));
for (const segnale of ['SIGTERM', 'SIGHUP']) {
  process.on(segnale, () => {
    interrotto = true;
    for (const f of figli) f.kill('SIGTERM');
  });
}

function vitest(args, opzioni) {
  const figlio = spawn(process.execPath, [VITEST, 'run', ...args], { cwd: REPO, ...opzioni });
  figli.add(figlio);
  const uscito = new Promise((ok) => {
    figlio.on('error', () => ok(1));
    figlio.on('close', (codice) => (figli.delete(figlio), ok(codice ?? 1)));
  });
  return { figlio, uscito };
}

if (argomenti.length) {
  process.exitCode = await vitest(argomenti, { stdio: 'inherit' }).uscito;
} else {
  const inizio = Date.now();
  const secondi = () => `${((Date.now() - inizio) / 1000).toFixed(1)} s`;
  const cartella = mkdtempSync(join(tmpdir(), 'prove-'));
  console.log(`Gruppi in parallelo: ${GRUPPI.join(', ')}. L'uscita di ciascuno compare quando finisce.`);
  const esiti = await Promise.all(
    GRUPPI.map(async (gruppo) => {
      const rapporto = join(cartella, `${gruppo}.json`);
      const env = { ...process.env, ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {}) };
      const { figlio, uscito } = vitest(['--project', gruppo, '--reporter=default', '--reporter=json', `--outputFile.json=${rapporto}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      const uscita = [];
      figlio.stdout.on('data', (d) => uscita.push(d));
      figlio.stderr.on('data', (d) => uscita.push(d));
      const codice = await uscito;
      process.stdout.write(`\n===== gruppo ${gruppo}: ${codice === 0 ? 'OK' : 'FALLITO'} dopo ${secondi()} =====\n${Buffer.concat(uscita)}`);
      let dati = null;
      try {
        dati = JSON.parse(readFileSync(rapporto, 'utf8'));
      } catch {
        // il gruppo è morto prima di scrivere il rapporto
      }
      return { gruppo, codice, dati };
    }),
  );
  rmSync(cartella, { recursive: true, force: true });

  const somma = (campo) => esiti.reduce((s, e) => s + (e.dati?.[campo] ?? 0), 0);
  const file = esiti.reduce((s, e) => s + (e.dati?.testResults.length ?? 0), 0);
  const attesi = readdirSync(join(REPO, 'tests'), { recursive: true }).filter((f) => f.endsWith('.test.ts')).length;
  const falliti = esiti.filter((e) => e.codice !== 0 || !e.dati).map((e) => e.gruppo);
  if (file !== attesi) falliti.push(`eseguiti ${file} file su ${attesi}`);
  console.log(`\n===== totale =====\nFile: ${file} su ${attesi}. Test: ${somma('numPassedTests')} passati, ${somma('numFailedTests')} falliti, ${somma('numPendingTests') + somma('numTodoTests')} saltati, ${somma('numTotalTests')} in tutto. Durata: ${secondi()}.`);
  console.log(falliti.length || interrotto ? `ESITO: FALLITO (${interrotto ? 'interrotto' : falliti.join(', ')})` : 'ESITO: OK');
  process.exitCode = interrotto ? 130 : falliti.length ? 1 : 0;
}

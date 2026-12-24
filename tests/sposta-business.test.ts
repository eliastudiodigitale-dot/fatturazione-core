// scripts/rilascio/sposta-business.sh (#187): le due SQL su Postgres vero e il corpo remoto con un kubectl finto. Lo script non viene lanciato.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { admin, svuota } from './helpers.js';

const leggi = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** La SQL come la esegue psql -1: senza i comandi \pset, in una transazione. */
const sql = (f: string) => leggi(`scripts/rilascio/${f}`).split('\n').filter((r) => !r.startsWith('\\')).join('\n');
const esegui = async (f: string): Promise<string[]> => {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    const r = (await c.query(sql(f))) as unknown as { rows: Record<string, string>[] }[];
    await c.query('COMMIT');
    return r.flatMap((x) => (x.rows ?? []).map((y) => String(Object.values(y)[0])));
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
};
const DIR = mkdtempSync(join(tmpdir(), 'sposta-'));
afterAll(async () => {
  rmSync(DIR, { recursive: true, force: true });
  await admin.end();
});
beforeEach(async () => {
  await svuota();
  await admin.query(`INSERT INTO business (id, aggiornato_da) VALUES ('90158195857', 'test') ON CONFLICT (id) DO UPDATE SET stato = 'attivo'`);
});

const documento = (tipo: string, numero: number, business: string, stato = 'creato') =>
  admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, stato, payload, totale) VALUES ($1, 2026, $2, $3, 'clickup', $4, $5, '{}', 10)`, [`${tipo}-${numero}`, tipo, numero, business, stato]);
const attivita = async () => (await admin.query(`SELECT ref, business FROM documenti ORDER BY ref`)).rows.map((r: { ref: string; business: string }) => `${r.ref}=${r.business}`);

describe('SQL', () => {
  it('sposta solo le proforme 16 e 17 del 2026, mostra prima e dopo, e rilanciata non cambia nulla', async () => {
    await documento('proforma', 16, 'gazzolaelia.it', 'annullato');
    await documento('proforma', 17, 'gazzolaelia.it');
    await documento('proforma', 15, 'gazzolaelia.it');
    await documento('fattura', 16, 'gazzolaelia.it');
    const prima = await esegui('sposta-business-righe.sql');
    expect(prima).toEqual([
      'RIGA proforma 16/2026 stato=annullato attivita=gazzolaelia.it',
      'RIGA proforma 17/2026 stato=creato attivita=gazzolaelia.it',
      'OK righe attese, da spostare: 2',
    ]);
    const dopo = await esegui('sposta-business.sql');
    expect(dopo).toEqual(['DOPO proforma 16/2026 stato=annullato attivita=90158195857', 'DOPO proforma 17/2026 stato=creato attivita=90158195857']);
    expect(await attivita()).toEqual(['fattura-16=gazzolaelia.it', 'proforma-15=gazzolaelia.it', 'proforma-16=90158195857', 'proforma-17=90158195857']);
    expect((await esegui('sposta-business-righe.sql')).at(-1)).toBe('OK righe attese, da spostare: 0');
    await esegui('sposta-business.sql');
    expect(await attivita()).toContain('proforma-17=90158195857');
  });

  it.each([
    ['manca la 17', [['proforma', 16, 'gazzolaelia.it']]],
    ['la 17 ha un’altra attività', [['proforma', 16, 'gazzolaelia.it'], ['proforma', 17, '901510121735']]],
  ] as const)('%s: KO in lettura, rifiuto in scrittura, nulla cambia', async (_, righe) => {
    for (const [t, n, b] of righe) await documento(t, n, b);
    const prima = await attivita();
    expect((await esegui('sposta-business-righe.sql')).at(-1)).toMatch(/^KO /);
    await expect(esegui('sposta-business.sql')).rejects.toThrow(/RIFIUTATO/);
    expect(await attivita()).toEqual(prima);
  });
});

describe('corpo remoto', () => {
  const PREAMBOLO = /<<'PREAMBOLO'\n([\s\S]*?)\nPREAMBOLO\n/.exec(leggi('scripts/rilascio/lib-remoto.sh'))![1]!;
  const corpo = /cat >> "\$CORPO" <<'EOF'\n([\s\S]*?)\nEOF\n/.exec(leggi('scripts/rilascio/sposta-business.sh'))![1]!;
  const lancia = (o: { righe: string; risposta?: string; riuscito?: string; fallito?: string }) => {
    writeFileSync(join(DIR, 'job.yaml'), 'file: DA_IMPOSTARE.sql\n');
    return spawnSync('bash', ['-c', `set -euo pipefail
D='${DIR}'; LOG=""
finto() { case "$*" in
  *"{.status.active}"*) ;;
  *"{.status.succeeded}"*) printf '%s' "$RIUSCITO";;
  *Failed*) printf '%s' "$FALLITO";;
  *" logs "*) printf '%s\\n' "$RIGHE";;
  *"apply -f $D/job-"*) echo "LANCIATO $*";;
esac; }
K=finto
${PREAMBOLO.slice(PREAMBOLO.indexOf('ignoto()'))}
${corpo}`], { encoding: 'utf8', input: o.risposta ?? '', env: { ...process.env, RIGHE: o.righe, RIUSCITO: o.riuscito ?? '1', FALLITO: o.fallito ?? '' } });
  };
  const DA_SPOSTARE = 'OK righe attese, da spostare: 2';

  it('mostra le righe e cambia solo con SI', () => {
    const si = lancia({ righe: DA_SPOSTARE, risposta: 'SI\n' });
    expect(si.status, si.stderr).toBe(0);
    expect(si.stdout).toContain('/job-sposta_business.sql.yaml');
    expect(si.stdout).toContain('ESITO: OK proforme 16 e 17/2026 su 90158195857');
    const no = lancia({ righe: DA_SPOSTARE, risposta: 'no\n' });
    expect(no.status).toBe(1);
    expect(no.stdout).toContain('ESITO: ANNULLATO');
    expect(no.stdout).not.toContain('/job-sposta_business.sql.yaml');
  });

  it('righe non attese: rifiutato; già a posto: nulla da fare; in nessuno dei due casi si scrive', () => {
    const ko = lancia({ righe: 'KO righe non attese', risposta: 'SI\n' });
    expect(ko.status).toBe(1);
    expect(ko.stdout).toContain('ESITO: RIFIUTATO');
    const fatto = lancia({ righe: 'OK righe attese, da spostare: 0', risposta: 'SI\n' });
    expect(fatto.status, fatto.stderr).toBe(0);
    expect(fatto.stdout).toContain('nulla da fare');
    for (const r of [ko, fatto]) expect(r.stdout).not.toContain('/job-sposta_business.sql.yaml');
  });

  it.each([[4], [255], [1], [0]])('uscita %i: il rilancio si suggerisce solo con esito sconosciuto, e la pulizia tiene il codice', (codice) => {
    const trappola = /^trap 'r=\$\?;.*' EXIT$/m.exec(leggi('scripts/rilascio/sposta-business.sh'))![0];
    const r = spawnSync('bash', ['-c', `set -euo pipefail
pulizia() { local r=$?; echo "PULITO $r"; exit "$r"; }
${trappola}
exit ${codice}`], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(codice);
    expect(r.stdout).toContain(`PULITO ${codice}`);
    expect(r.stdout.includes('si può rilanciare')).toBe(codice === 4 || codice === 255);
  });

  it('Job non concluso: ESITO SCONOSCIUTO, uscita 4', () => {
    const r = lancia({ righe: DA_SPOSTARE, riuscito: '' });
    expect(r.status, r.stderr).toBe(4);
    expect(r.stdout).toContain('ESITO: SCONOSCIUTO');
  });
});

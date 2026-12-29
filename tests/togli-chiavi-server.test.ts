// scripts/vps/togli-chiavi-server.sh (#210): gira con k3s (kubectl), id e sleep finti, python3 e coreutils veri. Nessun cluster.
// Lo stato del "Secret" finto sta in un file yaml sotto $F; i valori sono un segnaposto che non deve mai comparire nell'output né negli argomenti.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHIAVI_SERVER } from '../src/verifica-chiavi.js';

const SCRIPT = new URL('../scripts/vps/togli-chiavi-server.sh', import.meta.url).pathname;
const VALORE = 'VmFsb3JlLWRpLXByb3Zh';
const NEL_SECRET = ['CIFRATURA_CHIAVI', 'CLICKUP_TOKEN', 'GC_API_TOKEN', 'N8N_TOKEN', 'STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'TELEGRAM_BOT_TOKEN'];

// I finti si guidano con ROTTO (elenco di guasti separati da spazio).
const FINTI: Record<string, string> = {
  id: 'if [ "$1" = -u ]; then case " $ROTTO " in *" utente "*) echo 1000 ;; *) echo 0 ;; esac; fi',
  sleep: 'exit 0',
  // macOS non ha flock: stessa chiamata di sistema.
  flock: `[ "$1" = -n ] && shift\nexec python3 -I -c 'import fcntl, sys\nfcntl.flock(int(sys.argv[1]), fcntl.LOCK_EX | fcntl.LOCK_NB)' "$1" 2>/dev/null`,
  k3s: `rotto() { case " $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
shift; [ "$1" = -n ] && shift 2
C="$1"; shift
echo "kubectl $C $*" >> "$F/argv"
case "$C" in
  get) case "$*" in
      *--raw*) rotto fermo && exit 1; rotto non_pronto_dopo && [ -f "$F/tolte" ] && exit 1; echo ok ;;
      *go-template*) sed -n 's/^  \\([A-Z0-9_]*\\): .*/\\1/p' <(sed -n '/^data:/,/^kind:/p' "$F/secret.yaml") ;;
      *"-o yaml"*) cat "$F/secret.yaml" ;;
      *"-o json"*) rotto carichi && exit 1; cat "$F/carichi.json" ;;
    esac ;;
  exec) rotto versione_vecchia && exit 1
    if rotto prova_dopo && [ -f "$F/tolte" ]; then sed 's/^\\(CHIAVE CLICKUP_TOKEN\\) .*/\\1 prova_fallita/' "$F/pod"; else cat "$F/pod"; fi ;;
  patch) rotto patch && { : > "$F/tolte"; exit 1; }
    python3 -I -c 'import json,sys
f,p=sys.argv[1],json.loads(sys.argv[2])
via={k for k,v in p["data"].items() if v is None}
righe=[r for r in open(f).read().split("\\n") if not (r.startswith("  ") and r.strip().split(":")[0] in via)]
open(f,"w").write("\\n".join(righe))' "$F/secret.yaml" "\${@: -1}"
    : > "$F/tolte" ;;
  replace) cp "\${@: -1}" "$F/secret.yaml"; cp "\${@: -1}" "$F/rimesso"; rm -f "$F/tolte" ;;
  rollout) if [ "$1" = status ] && [ -f "$F/tolte" ] && [ ! -f "$F/segnalato" ]; then
      for s in HUP INT; do rotto "segnale_$s" && { : > "$F/segnalato"; kill -$s $PPID; }; done
    fi; exit 0 ;;
esac`,
};

let d: string;
let f: string;
let copie: string;
const segreto = () => readFileSync(join(f, 'secret.yaml'), 'utf8');
const nomi = () => NEL_SECRET.filter((n) => segreto().includes(`\n  ${n}: `));
const argv = () => readFileSync(join(f, 'argv'), 'utf8');

const contenitore = (env: unknown[] = [], envFrom: unknown[] = []) => ({ template: { spec: { containers: [{ env, envFrom }] } } });
const nostro = { kind: 'Deployment', metadata: { name: 'fatturazione-core' }, spec: contenitore([], [{ secretRef: { name: 'fatturazione-api-secrets' } }]) };
const cron = {
  kind: 'CronJob',
  metadata: { name: 'altro-lavoro' },
  spec: { jobTemplate: { spec: contenitore([{ valueFrom: { secretKeyRef: { name: 'fatturazione-api-secrets', key: 'TELEGRAM_BOT_TOKEN' } } }]) } },
};
const carichi = (...items: unknown[]) => writeFileSync(join(f, 'carichi.json'), JSON.stringify({ items }));
const esiti = (o: Record<string, string> = {}) => {
  const e = { CLICKUP_TOKEN: 'ok', STRIPE_API_KEY: 'ok', STRIPE_WEBHOOK_SECRET: 'salvata', GC_API_TOKEN: 'prova_fallita', GC_WEBHOOK_SECRET: 'assente', BREVO_API_KEY: 'assente', TELEGRAM_BOT_TOKEN: 'ok', ...o };
  writeFileSync(join(f, 'pod'), `${Object.entries(e).map(([k, v]) => `CHIAVE ${k} ${v}`).join('\n')}\nFINE\n`);
};

const lancia = (o: { rotto?: string; scrive?: string; args?: string[] } = {}) => {
  const r = spawnSync('bash', [SCRIPT, ...(o.args ?? [])], {
    input: o.scrive ?? '',
    encoding: 'utf8',
    env: { PATH: `${join(d, 'bin')}:${process.env.PATH}`, F: f, ROTTO: o.rotto ?? '', CHIAVI_DIR: copie, CHIAVI_GIRI: '2', FATT_BASE: join(d, 'base'), TMPDIR: d },
  });
  return { codice: r.status, out: `${r.stdout}${r.stderr}` };
};

beforeEach(() => {
  d = mkdtempSync(join(tmpdir(), 'togli-chiavi-'));
  f = join(d, 'stato');
  copie = join(d, 'copie');
  mkdirSync(join(d, 'bin'));
  mkdirSync(f);
  for (const [n, corpo] of Object.entries(FINTI)) {
    writeFileSync(join(d, 'bin', n), `#!/usr/bin/env bash\n${corpo}\n`);
    chmodSync(join(d, 'bin', n), 0o755);
  }
  writeFileSync(
    join(f, 'secret.yaml'),
    `apiVersion: v1\ndata:\n${NEL_SECRET.map((n) => `  ${n}: ${VALORE}`).join('\n')}\nkind: Secret\nmetadata:\n  name: fatturazione-api-secrets\n  resourceVersion: "7"\n  uid: abc\n`,
  );
  writeFileSync(join(f, 'argv'), '');
  carichi(nostro, cron);
  esiti();
});
afterEach(() => rmSync(d, { recursive: true, force: true }));

describe('togli-chiavi-server.sh', () => {
  it("un'altra operazione in corso: STOP senza toccare nulla; finita, si rilancia", async () => {
    mkdirSync(join(d, 'base/stato'), { recursive: true });
    const altra = spawn('python3', ['-I', '-c', 'import fcntl, sys, time\nf = open(sys.argv[1], "a")\nfcntl.flock(f, fcntl.LOCK_EX)\nprint(1, flush=True)\ntime.sleep(60)', join(d, 'base/stato/blocco')]);
    await new Promise((ok) => altra.stdout.once('data', ok));
    const r = lancia({ scrive: 'TOGLI\n' });
    const fine = new Promise((ok) => altra.once('exit', ok));
    altra.kill();
    await fine;
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain("un'altra operazione è in corso");
    expect(argv()).toBe('');
    expect(lancia({ scrive: 'no\n' }).out).not.toContain("un'altra operazione");
  });

  it('la sintassi è valida e l’elenco delle chiavi è quello che il controllo nel pod sa esaminare', () => {
    expect(spawnSync('bash', ['-n', SCRIPT]).status).toBe(0);
    const riga = /^CHIAVI=\(([^)]*)\)/m.exec(readFileSync(SCRIPT, 'utf8'))![1]!;
    expect(riga.split(' ')).toEqual(Object.keys(CHIAVI_SERVER));
  });

  it('mostra l’elenco con i motivi e senza conferma non cambia nulla', () => {
    const r = lancia({ scrive: 'no\n' });
    expect(r.codice).toBe(1);
    expect(r.out).toContain('- CLICKUP_TOKEN (prova riuscita)');
    expect(r.out).toContain('- STRIPE_WEBHOOK_SECRET (salvata e leggibile; per i webhook non esiste una prova)');
    expect(r.out).toContain('GC_API_TOKEN: la prova con il valore del portale non riesce');
    expect(r.out).toContain('TELEGRAM_BOT_TOKEN: la usa anche cronjob/altro-lavoro');
    expect(r.out).toContain('BREVO_API_KEY: sul server non c\'è già più');
    expect(r.out).toContain('annullato');
    expect(nomi()).toEqual(NEL_SECRET);
    expect(argv()).not.toMatch(/kubectl (patch|replace|rollout)/);
    expect(existsSync(copie)).toBe(false);
  });

  it('con TOGLI toglie solo le chiavi provate, lascia tutto il resto, salva la copia 600 e non mostra mai valori', () => {
    const r = lancia({ scrive: 'TOGLI\n' });
    expect(r.codice, r.out).toBe(0);
    expect(nomi()).toEqual(['CIFRATURA_CHIAVI', 'GC_API_TOKEN', 'N8N_TOKEN', 'TELEGRAM_BOT_TOKEN']);
    const [copia, ...altre] = readdirSync(copie).filter((n) => n.startsWith('secret-prima-'));
    expect(altre).toEqual([]);
    expect(statSync(copie).mode & 0o777).toBe(0o700);
    expect(statSync(join(copie, copia!)).mode & 0o777).toBe(0o600);
    // lo script si mette accanto alle copie: il ripristino ha un percorso che resta
    const fisso = join(copie, 'togli-chiavi-server.sh');
    expect(readFileSync(fisso, 'utf8')).toBe(readFileSync(SCRIPT, 'utf8'));
    expect(r.out).toContain(`bash ${fisso} ripristina ${join(copie, copia!)}`);
    expect(r.out).toContain(`shred -u ${join(copie, copia!)}`);
    expect(argv()).toContain('rollout restart deployment/fatturazione-core');
    expect(r.out).not.toContain(VALORE);
    expect(argv()).not.toContain(VALORE);

    // ripetibile: ciò che è già tolto non si tocca
    const due = lancia({ scrive: 'TOGLI\n' });
    expect(due.codice, due.out).toBe(0);
    expect(due.out).toContain('niente da togliere');

    // e si torna indietro a mano dalla copia
    const tre = lancia({ args: ['ripristina', join(copie, copia!)], scrive: 'RIPRISTINA\n' });
    expect(tre.codice, tre.out).toBe(0);
    expect(nomi()).toEqual(NEL_SECRET);
    expect(readFileSync(join(f, 'rimesso'), 'utf8')).not.toMatch(/resourceVersion|uid:/);
  });

  it('se dopo il riavvio il servizio non è pronto o una prova non riesce, rimette il Secret da solo', () => {
    for (const rotto of ['non_pronto_dopo', 'prova_dopo']) {
      const r = lancia({ rotto, scrive: 'TOGLI\n' });
      expect(r.codice, rotto).not.toBe(0);
      expect(r.out, rotto).toContain('ESITO: RIPRISTINATO');
      expect(nomi(), rotto).toEqual(NEL_SECRET);
      expect(r.out).not.toContain(VALORE);
    }
  });

  it('sessione caduta, Ctrl-C o patch non riuscita dopo la copia: rimette il Secret', () => {
    for (const rotto of ['segnale_HUP', 'segnale_INT', 'patch']) {
      rmSync(join(f, 'segnalato'), { force: true });
      const r = lancia({ rotto, scrive: 'TOGLI\n' });
      expect(r.codice, rotto).not.toBe(0);
      expect(r.out, rotto).toContain('ESITO: RIPRISTINATO');
      expect(nomi(), rotto).toEqual(NEL_SECRET);
      expect(existsSync(join(f, 'rimesso')), rotto).toBe(true);
      rmSync(join(f, 'rimesso'));
    }
  });

  it('prima della conferma avvisa degli script a mano che leggono ancora il Secret', () => {
    const r = lancia({ scrive: 'no\n' });
    const avviso = r.out.indexOf('segna-pagate-storiche.sh');
    expect(avviso).toBeGreaterThan(0);
    expect(r.out).toContain('tasse-automatiche.sh');
    expect(r.out).toContain('heyciar-catalogo.mjs');
    expect(avviso).toBeLessThan(r.out.indexOf('Scrivi TOGLI'));
  });

  it('si ferma senza cambiare nulla: non root, servizio fermo, versione senza il controllo, controllo incompleto, uso del Secret illeggibile', () => {
    for (const rotto of ['utente', 'fermo', 'versione_vecchia', 'carichi']) {
      const r = lancia({ rotto, scrive: 'TOGLI\n' });
      expect(r.codice, rotto).toBe(1);
      expect(r.out, rotto).toContain('STOP');
      expect(nomi(), rotto).toEqual(NEL_SECRET);
    }
    writeFileSync(join(f, 'pod'), 'ERRORE lettura\n');
    expect(lancia({ scrive: 'TOGLI\n' }).out).toContain('STOP');
    expect(argv()).not.toMatch(/kubectl (patch|replace|rollout)/);
  });

  it('un altro carico che monta l’intero Secret tiene tutte le chiavi', () => {
    carichi(nostro, { kind: 'Job', metadata: { name: 'migrazione' }, spec: contenitore([], [{ secretRef: { name: 'fatturazione-api-secrets' } }]) });
    const r = lancia({ scrive: 'TOGLI\n' });
    expect(r.codice).toBe(0);
    expect(r.out).toContain('CLICKUP_TOKEN: la usa anche job/migrazione');
    expect(nomi()).toEqual(NEL_SECRET);
  });
});

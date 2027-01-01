// Rilascio con un comando sul Mac e uno sul VPS da root (#208), pulizia dei vecchi dati (#209) e documenti di prova (#211): scripts/rilascio/mac.sh e
// scripts/rilascio/vps/. Nulla esce dal computer: git, npm, docker, ssh, k3s, id, df, setsid e sleep sono finti. I Job di "k3s" eseguono l'SQL vero sul
// Postgres di prova in Docker, con le migrazioni del repo.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pulisciPayload } from '../scripts/rilascio/pulisci-dati-storici.js';
import { ErroreClickUp, type ClickUpApi } from '../src/clickup.js';
import { GIORNI_FINESTRA_EVENTI } from '../src/eventi.js';
import type { CampoLista } from '../src/clickup.js';
import { firma } from '../src/dashboard-auth.js';
import { contestoEmissione } from '../src/emissione.js';
import { creaScannerFatture } from '../src/fatture-scanner.js';
import { transitoProcesso } from '../src/transito.js';
import { MOTIVI_NOTA } from '../src/nota-credito.js';
import { leggiArgomentiTask, verificaTask } from '../src/verifica-task.js';
import { CONTAINER } from './setup/env.js';
import { ClickUpFinto, STATI_DOCUMENTI, admin, cfgConListe, costruisci, notificheFinte, poolApp, riservaTest, svuota } from './helpers.js';
import { creaClienteEmailFinto } from '../src/email-brevo.js';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const leggi = (p: string) => readFileSync(join(REPO, p), 'utf8');
const SQL_VPS = 'scripts/rilascio/vps/sql';
const BASE_DIR = mkdtempSync(join(tmpdir(), 'pacchetto-'));
let pool: pg.Pool;

/** k3s finto: stato in file sotto $F, guasti in $ROTTO (parole separate da spazio). */
const K3S = `#!/usr/bin/env bash
rotto() { case " $(cat "$F/rotto" 2>/dev/null) $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
echo "$*" >> "$F/argv"
case "$1" in
  ctr) case "$*" in
      *"images import"*) cat >/dev/null; rotto import && exit 1; echo "docker.io/library/fatturazione-core:0.2.9" >> "$F/immagini" ;;
      *"images ls"*) cat "$F/immagini" ;;
      *"images label"*) : ;;
    esac; exit 0 ;;
  crictl) python3 -I -c 'import json,sys; print(json.dumps({"images":[{"repoTags":[r],"pinned":True} for r in open(sys.argv[1]).read().split()]}))' "$F/immagini"; exit 0 ;;
esac
shift
[ "$1" = -n ] && shift 2
C="$1"; shift
A="$*"
case "$C" in
  get) case "$A" in
      *--raw*) if rotto non_pronto || [ -f "$F/non-pronto" ]; then exit 1; fi; echo ok ;;
      "deployment fatturazione-core -o jsonpath={.spec.template"*) printf '%s' "$(cat "$F/immagine")" ;;
      "deployment fatturazione-core -o jsonpath={.spec.replicas}") printf '%s' "$(cat "$F/repliche")" ;;
      "secret fatturazione-api-secrets"*) cat "$F/nomi-api" ;;
      "secret fatturazione-cifratura"*) echo cifratura ;;
      "secret fatturazione-secrets"*) printf '%s\\n' PG_DB PG_USER PG_PASS APP_PG_USER APP_PG_PASS ;;
      cronjob*) echo cronjob/fatturazione-backup ;;
      "configmap fatturazione-core-config -o go-template"*) cat "$F/cm"; if rotto differenze; then printf 'IN_PIU\\t"SEGRETO-VALORE"\\n'; fi ;;
      "job fatturazione-backup"*) if rotto backup; then printf ''; else printf 1; fi ;;
      "job fatturazione-migrazione"*) case "$A" in
          *status.active*) printf '%s' "$(cat "$F/job-attivo" 2>/dev/null)" ;;
          *status.succeeded*) if [ "$(cat "$F/job-esito")" = 0 ]; then printf 1; fi ;;
          *) if [ "$(cat "$F/job-esito")" = 1 ]; then echo True; fi ;;
        esac ;;
      pods*job-name=*) : ;;
      pods*name*) if [ "$(cat "$F/repliche")" != 0 ]; then echo pod/fatturazione-core-x; fi ;;
      pods*) echo "pod Running" ;;
      *"-o yaml"*) set -- $A; v=$(cat "$F/immagine"); printf 'apiVersion: v1\\nkind: %s\\nmetadata:\\n  name: %s\\n  resourceVersion: "1"\\n  uid: x\\nspec:\\n      - image: %s\\n' "$1" "$2" "$v" ;;
    esac ;;
  create) case "$A" in
      *--from-cronjob*|*--from=cronjob*) rotto backup_avvio && exit 1; echo creato ;;
      configmap*) f=\${A#*--from-file=}; f=\${f%% *}; cp "$f" "$F/job.sql"; basename "$f" >> "$F/job-nomi"; echo "kind: ConfigMap" ;;
      --dry-run=client*) cat "$F/cm-repo" 2>/dev/null || cat "$F/cm" ;;
    esac ;;
  wait) : ;;
  logs) case "$A" in
      job/fatturazione-migrazione) cat "$F/job-log" ;;
      job/*) echo "fatturazione-$(date -u +%Y%m%d-%H%M%S).dump" ;;
      *) cat "$F/servizio" 2>/dev/null ;;
    esac ;;
  delete) case "$A" in *--cascade=foreground*) echo DELETE-JOB >> "$F/fatti"; if rotto delete_job; then exit 1; fi ;; esac ;;
  apply) case "$A" in
      *job-*.yaml) f="$(echo "$A" | sed 's/.*-f //')"
        nome=$(tail -n 1 "$F/job-nomi")
        if rotto "job_$nome"; then echo "errore finto" > "$F/job-log"; echo 1 > "$F/job-esito"; exit 0; fi
        # Job che non si conclude: senza aver fatto nulla, o dopo aver eseguito. "kill_": il processo dello script muore di colpo.
        if rotto "appeso_$nome"; then echo "" > "$F/job-log"; echo "?" > "$F/job-esito"; exit 0; fi
        if rotto "kill_$nome"; then kill -9 "$PPID"; exit 0; fi
        uno=""; grep -q ' -1 -f ' "$f" && uno=-1
        echo "$nome $uno" >> "$F/job-lanciati"
        r=0; docker exec -i ${CONTAINER} psql -U fatturazione -d fatturazione -v ON_ERROR_STOP=1 $uno -f - < "$F/job.sql" > "$F/job-log" 2>&1 || r=1
        if rotto "eseguito_appeso_$nome"; then echo "?" > "$F/job-esito"; else echo $r > "$F/job-esito"; fi ;;
      *app.yaml*) echo APPLY >> "$F/fatti"
        if rotto caduta; then kill -HUP 0; fi
        rotto apply && exit 1
        echo fatturazione-core:0.2.9 > "$F/immagine"
        if rotto parte_fermo; then : > "$F/non-pronto"; fi ;;
      *) : ;;
    esac ;;
  rollout) rotto rollout && exit 1; echo "rollout ok" ;;
  replace) f="$(echo "$A" | sed 's/.*-f //')"; echo "REPLACE $(basename "$f")" >> "$F/fatti"
    rotto replace && exit 1
    case "$f" in *deployment.yaml) sed -n 's/^ *- image: //p' "$f" > "$F/immagine"
        if rotto parte_fermo; then : > "$F/non-pronto"; fi ;; esac ;;
  patch) echo PATCH >> "$F/fatti"; rotto patch && exit 1; p=\${A#*--patch-file }; grep -q '"CLICKUP_TOKEN"' "\${p%% *}" && echo CLICKUP_TOKEN >> "$F/nomi-api" ;;
  scale) n=\${A##*--replicas=}; if [ "$n" = 1 ] && rotto accendi; then exit 1; fi; echo "SCALE $n" >> "$F/fatti"; echo "$n" > "$F/repliche" ;;
  exec) case "$A" in
      *verifica-task.js*) t=\${A#*verifica-task.js }; t=\${t%% *}
        if [ -f "$F/pod-$t" ]; then cat "$F/pod-$t"; else cat "$F/pod" 2>/dev/null; fi; rotto pod && exit 1; exit 0 ;;
      *) rotto keycloak && { echo "non raggiungibile"; exit 1; }; echo "HTTP 200" ;;
    esac ;;
esac
`;

const FINTI: Record<string, string> = {
  id: '#!/bin/sh\nif [ "$1" = -u ]; then echo "${UTENTE:-0}"; fi\n',
  df: '#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted"\necho "/dev/x 100 50 ${LIBERI:-9000000} ${USATO:-40}% /"\n',
  setsid: '#!/bin/sh\n[ "$1" = -w ] && shift\nexec "$@"\n',
  sleep: '#!/bin/sh\nexec /bin/sleep 0.05\n',
  k3s: K3S,
  caffeinate: '#!/bin/sh\nexit 0\n',
  // macOS non ha flock: stessa chiamata di sistema (il blocco resta sul descrittore ereditato anche dopo che questo processo è uscito).
  flock: '#!/bin/sh\n[ "$1" = -n ] && shift\nexec python3 -I -c \'import fcntl, sys\nfcntl.flock(int(sys.argv[1]), fcntl.LOCK_EX | fcntl.LOCK_NB)\' "$1" 2>/dev/null\n',
  // Il sha256sum di macOS non legge l'elenco dallo standard input come quello di Linux (quello del VPS): qui si usa shasum, che lo fa.
  sha256sum: '#!/bin/sh\nexec shasum -a 256 "$@"\n',
};
const scriviFinti = (dir: string, finti: Record<string, string>) => {
  mkdirSync(dir, { recursive: true });
  for (const [n, t] of Object.entries(finti)) writeFileSync(join(dir, n), t, { mode: 0o755 });
};

/** Ciò che "git ls-tree -r HEAD" restituisce: il codice, i quattro percorsi della memoria e un altro documento. */
const ALBERO = (o: { codice?: string; memoria?: string; altro?: string } = {}) =>
  [
    `100644 blob ${o.codice ?? 'c1'}\\tsrc/app.ts`,
    ...['docs/STATO.md', 'docs/decisions.md', 'docs/decisions-archivio.md', 'docs/diario/2027-01-01.md'].map((p) => `100644 blob ${o.memoria ?? 'm1'}\\t${p}`),
    `100644 blob ${o.altro ?? 'd1'}\\tdocs/deploy.manifest.md`,
    '',
  ].join('\\n');

/** mac.sh (o mac-togli-prova.sh) vero con git, npm, docker e ssh finti: il "VPS" è una cartella. */
function lanciaMac(o: { script?: 'mac-togli-prova.sh'; fase?: 'invia' | 'prepara'; immagine?: string; testa?: string; albero?: string; sporco?: string; origine?: string; invioRotto?: boolean; testRotti?: boolean; guasta?: (repo: string) => void } = {}) {
  const radice = mkdtempSync(join(BASE_DIR, 'mac-'));
  const bin = join(radice, 'bin');
  const casa = join(radice, 'casa-vps');
  mkdirSync(casa);
  mkdirSync(join(radice, 'repo/scripts/rilascio'), { recursive: true });
  const script = o.script ?? 'mac.sh';
  writeFileSync(join(radice, 'repo/scripts/rilascio', script), leggi(`scripts/rilascio/${script}`));
  // Ciò che "git archive HEAD" restituisce: i file veri del repo (copiati, così un test può guastarli).
  const sorgente = join(radice, 'sorgente');
  mkdirSync(sorgente);
  const c = spawnSync('bash', ['-c', `cd '${REPO}' && tar -c package.json package-lock.json k8s scripts migrations | tar -x -C '${sorgente}'`]);
  expect(c.status).toBe(0);
  o.guasta?.(sorgente);
  const immagine = o.immagine ?? join(radice, 'immagine');
  const chiamate = join(radice, 'chiamate');
  writeFileSync(chiamate, '');
  scriviFinti(bin, {
    caffeinate: FINTI.caffeinate!,
    git: `#!/usr/bin/env bash
case "$1 $2" in
  "fetch -q") echo "git fetch" >> '${chiamate}' ;;
  "rev-parse HEAD") echo "$TESTA" ;;
  "rev-parse origin/main") echo "\${ORIGINE:-$TESTA}" ;;
  "ls-tree -r") printf '%b' "$ALBERO" ;;
  "status --porcelain") printf '%b' "$SPORCO" ;;
  "archive $TESTA" | "archive HEAD") tar -c -C '${sorgente}' . ;;
  *) exit 9 ;;
esac`,
    npm: `#!/bin/sh\necho "npm $*" >> '${chiamate}'\n[ -z "$TEST_ROTTI" ] || { [ "$1" != test ]; }\n`,
    docker: `#!/usr/bin/env bash
case "$1" in
  image) [ -f "$IMMAGINE" ] && cat "$IMMAGINE" ;;
  build) echo "docker $*" >> '${chiamate}'
    A="$*"
    l() { sed -n "s/.*--label fatturazione\\\\.$1=\\\\([^ ]*\\\\).*/\\\\1/p" <<<"$A"; }
    echo "$(l impronta) $(l prove) $(l versione) amd64" > "$IMMAGINE" ;;
  save) echo "docker save" >> '${chiamate}'; echo immagine-finta ;;
  *) echo "docker $*" >> '${chiamate}' ;;
esac`,
    ssh: `#!/usr/bin/env bash
echo "ssh $*" >> '${chiamate}'
C="\${@: -1}"
[ "$C" = true ] && exit 0
[ -z "$INVIO_ROTTO" ] || { cat >/dev/null; exit 255; }
cd '${casa}' && HOME='${casa}' bash -c "$C"`,
  });
  const argomenti = o.script ? [] : ['0.2.9', ...(o.fase ? [o.fase] : [])];
  const r = spawnSync('bash', [join(radice, 'repo/scripts/rilascio', script), ...argomenti], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: radice, SPORCO: o.sporco ?? ' M .DS_Store\\n?? a7.out\\n?? .claude/worktrees/\\n?? a7-shots.mjs\\n?? n8n/.DS_Store\\n', ORIGINE: o.origine ?? '', INVIO_ROTTO: o.invioRotto ? '1' : '', TEST_ROTTI: o.testRotti ? '1' : '', IMMAGINE: immagine, TESTA: o.testa ?? 'abc123', ALBERO: o.albero ?? ALBERO() },
  });
  return { ...r, casa, chiamate: readFileSync(chiamate, 'utf8'), pacchetto: join(casa, 'pacchetto-fatturazione', o.script ? 'togli-prova' : '0.2.9') };
}

/** Un "VPS": pacchetto vero fatto da mac.sh, stato del cluster in file. */
let PACCHETTO = '';
let COMANDO_VPS = '';
beforeAll(() => {
  const r = lanciaMac();
  expect(r.status, r.stdout + r.stderr).toBe(0);
  PACCHETTO = r.pacchetto;
  COMANDO_VPS = r.stdout.split('\n').find((l) => l.startsWith('install -d -m 700 /root/fatturazione'))!.replaceAll('/home/elia', r.casa);
});

interface Vps {
  d: string;
  f: string;
  base: string;
  chiavi: string;
  pkg: string;
  env: NodeJS.ProcessEnv;
}
function vps(): Vps {
  const d = mkdtempSync(join(BASE_DIR, 'vps-'));
  const [f, bin, base, chiavi] = ['f', 'bin', 'root', 'chiavi'].map((x) => join(d, x)) as [string, string, string, string];
  const pkg = join(base, '0.2.9'); // la copia di root: gli script girano solo da lì
  scriviFinti(bin, FINTI);
  for (const x of [f, base, chiavi]) mkdirSync(x);
  expect(spawnSync('cp', ['-R', PACCHETTO, pkg]).status).toBe(0);
  writeFileSync(join(f, 'immagine'), 'fatturazione-core:0.2.5\n');
  writeFileSync(join(f, 'immagini'), 'docker.io/library/fatturazione-core:0.2.5\n');
  writeFileSync(join(f, 'repliche'), '1\n');
  writeFileSync(join(f, 'cm'), 'PG_HOST\t"services-postgres"\n');
  writeFileSync(join(f, 'nomi-api'), ['N8N_TOKEN', 'DASHBOARD_TOKEN', 'OWNER_TOKEN', 'KEYCLOAK_CLIENT_SECRET', 'DASHBOARD_SESSION_SECRET', 'CLICKUP_TOKEN'].join('\n') + '\n');
  return { d, f, base, chiavi, pkg, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, F: f, FATT_BASE: base, CHIAVI_DIR: chiavi, FATT_GIRI: '3', TMPDIR: d, ROTTO: '' } };
}
function lancia(v: Vps, script: string, o: { args?: string[]; input?: string; rotto?: string; env?: Record<string, string> } = {}) {
  const r = spawnSync('bash', [join(v.pkg, script), ...(o.args ?? [])], { encoding: 'utf8', input: o.input ?? '', env: { ...v.env, ROTTO: o.rotto ?? '', ...o.env }, timeout: 120_000 });
  return { ...r, tutto: r.stdout + r.stderr };
}
/** Nessuno tiene il blocco delle operazioni. */
const libero = (v: Vps) => spawnSync('python3', ['-I', '-c', 'import fcntl, sys\nfcntl.flock(open(sys.argv[1], "a"), fcntl.LOCK_EX | fcntl.LOCK_NB)', join(v.base, 'stato/blocco')]).status === 0;
const file = (v: Vps, n: string) => (existsSync(join(v.f, n)) ? readFileSync(join(v.f, n), 'utf8') : '');
const rilascia = (v: Vps, o: Parameters<typeof lancia>[2] = {}) => lancia(v, 'rilascio.sh', { input: 'SI\n', ...o });

beforeAll(() => {
  pool = poolApp();
});
beforeEach(svuota);
afterAll(async () => {
  await pool.end();
  rmSync(BASE_DIR, { recursive: true, force: true });
});

describe('script del pacchetto', () => {
  const SCRIPT = ['scripts/rilascio/mac.sh', 'scripts/rilascio/mac-togli-prova.sh', ...readdirSync(join(REPO, 'scripts/rilascio/vps')).filter((x) => x.endsWith('.sh')).map((x) => `scripts/rilascio/vps/${x}`), 'scripts/vps/togli-chiavi-server.sh', 'scripts/vps/keycloak-tema/installa.sh', 'scripts/vps/keycloak-otp/installa.sh'];
  it.each(SCRIPT)('%s: sintassi valida', (s) => {
    expect(spawnSync('bash', ['-n', join(REPO, s)], { encoding: 'utf8' }).stderr).toBe('');
  });
  // Il comando di push di Elia (docs/deploy.manifest.md) si ferma su questi nomi.
  it('nessun file del pacchetto ha un nome che ferma il push', () => {
    const vietati = /\.env|secret|\.key|\.pem|credential|token/i;
    const nomi = (d: string) => (readdirSync(join(REPO, d), { recursive: true }) as string[]).map((x) => `${d}/${x}`);
    const tutti = [...nomi('scripts/rilascio/vps'), 'scripts/rilascio/mac.sh', 'scripts/rilascio/mac-togli-prova.sh', 'src/verifica-task.ts', 'tests/pacchetto-rilascio.test.ts', 'scripts/vps/togli-chiavi-server.sh', ...nomi('scripts/vps/keycloak-tema'), ...nomi('scripts/vps/keycloak-otp'), 'tests/keycloak-otp.test.ts'];
    expect(tutti.filter((x) => vietati.test(x))).toEqual([]);
    const caricati = readdirSync(PACCHETTO, { recursive: true }) as string[];
    expect(caricati.filter((x) => vietati.test(x))).toEqual([]);
  });
  it('sul VPS niente sudo', () => {
    for (const s of SCRIPT.filter((x) => x.includes('/vps/'))) {
      expect(leggi(s).split('\n').filter((r) => !/^\s*#/.test(r)).join('\n'), s).not.toMatch(/\bsudo\b/);
    }
  });
});

describe('mac.sh', () => {
  it('pacchetto completo con impronte che tornano, e un comando per il VPS', () => {
    for (const f of ['IMPRONTE', 'VERSIONE', 'COMMIT', 'immagine.tar.gz', 'comune.sh', 'rilascio.sh', 'ritorno.sh', 'pulizia.sh', 'togli-prova.sh', 'tempi-proforme.sh', 'lib-job.sh', 'backup.sh', 'confronta.sh', 'cm.yaml', 'togli-chiavi-server.sh', 'keycloak-tema/installa.sh', 'keycloak-otp/installa.sh', 'keycloak-tema/tema/login/theme.properties', 'k8s/app.yaml', 'k8s/migrazione-job.yaml', 'sql/voci-fuori-pagina.sql', 'sql/verifica_013.sql', 'sql/verifica_007.sql']) {
      expect(existsSync(join(PACCHETTO, f)), f).toBe(true);
    }
    expect(spawnSync('sha256sum', ['-c', '--quiet', 'IMPRONTE'], { cwd: PACCHETTO }).status).toBe(0);
    const elencati = readFileSync(join(PACCHETTO, 'IMPRONTE'), 'utf8').trim().split('\n').length;
    expect(elencati).toBe(Number(spawnSync('bash', ['-c', `cd '${PACCHETTO}' && find . -type f ! -name IMPRONTE | wc -l`], { encoding: 'utf8' }).stdout));
    expect(readFileSync(join(PACCHETTO, 'sql/verifica_007.sql'), 'utf8')).not.toContain('heyciar archiviato');
    // nessuna migrazione da applicare e nessun file del riquadro
    expect(readdirSync(join(PACCHETTO, 'sql')).filter((x) => /^\d/.test(x))).toEqual([]);
    expect(existsSync(join(PACCHETTO, 'keycloak-tema/tema/login/resources/js'))).toBe(false);
    expect(readFileSync(join(PACCHETTO, 'backup.sh'), 'utf8')).toContain('create job --from=cronjob/fatturazione-backup');
    expect(readFileSync(join(PACCHETTO, 'cm.yaml'), 'utf8')).toMatch(/^apiVersion: v1\n[\s\S]*kind: ConfigMap/);
    expect(COMANDO_VPS).toMatch(/&& bash rilascio\.sh$/);
  });

  it('test e build prima del caricamento; il Mac non usa sudo', () => {
    const r = lanciaMac();
    const i = (x: string) => r.chiamate.indexOf(x);
    expect(i('AddKeysToAgent')).toBeLessThan(i('npm ci'));
    expect(i('npm test')).toBeLessThan(i('docker build'));
    expect(i('docker build')).toBeLessThan(i('docker save'));
    expect(r.chiamate).toContain('--label fatturazione.commit=abc123');
    expect(r.chiamate).toContain('--label fatturazione.prove=ok');
    expect(r.chiamate).toMatch(/--label fatturazione\.impronta=[0-9a-f]{64}/);
    expect(r.chiamate).not.toContain('sudo');
  });

  it('la cartella .vscode non tracciata non ferma; altri file di .vscode tracciati e modificati sì', () => {
    expect(lanciaMac({ sporco: '?? .vscode/\\n' }).status).toBe(0);
    expect(lanciaMac({ sporco: ' M .vscode/settings.json\\n' }).status).toBe(1);
  });

  it.each([
    ['cartella non pulita', { sporco: ' M src/app.ts\\n' }, /la cartella non è pulita/],
    ['HEAD diverso da origin/main', { origine: 'zzz' }, /HEAD non è uguale a origin\/main/],
    ['versione non coerente', { guasta: (s: string) => writeFileSync(join(s, 'k8s/app.yaml'), leggi('k8s/app.yaml').replace('fatturazione-core:0.2.9', 'fatturazione-core:0.2.5')) }, /app\.yaml non indica/],
    ['test falliti', { testRotti: true }, /test o build falliti/],
  ])('%s: si ferma e non carica nulla', (_, o, atteso) => {
    const r = lanciaMac(o);
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toMatch(atteso);
    expect(existsSync(r.pacchetto)).toBe(false);
  });

  it('caricamento caduto: nessun pacchetto col nome buono e il comando per riprendere; "invia" non rifà i test', () => {
    const r = lanciaMac({ invioRotto: true });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('scripts/rilascio/mac.sh 0.2.9 invia');
    expect(existsSync(r.pacchetto)).toBe(false);
    // l'immagine del primo giro è provata: "invia" la riusa; con altro codice si rifiuta
    const immagine = join(mkdtempSync(join(BASE_DIR, 'img-')), 'immagine');
    lanciaMac({ immagine, invioRotto: true });
    const altro = lanciaMac({ fase: 'invia', immagine, albero: ALBERO({ codice: 'c2' }) });
    expect(altro.status).toBe(1);
    expect(altro.stdout).toContain("rilancia senza 'invia'");
    const di_nuovo = lanciaMac({ fase: 'invia', immagine });
    expect(di_nuovo.status, di_nuovo.stdout + di_nuovo.stderr).toBe(0);
    expect(di_nuovo.chiamate).not.toContain('npm ');
  });
});

describe('mac.sh prepara e salto di test e build', () => {
  const nuovaImmagine = () => join(mkdtempSync(join(BASE_DIR, 'img-')), 'immagine');
  const preparata = () => {
    const immagine = nuovaImmagine();
    const r = lanciaMac({ fase: 'prepara', immagine });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    return immagine;
  };
  const saltato = (r: ReturnType<typeof lanciaMac>) => !r.chiamate.includes('npm ') && !r.chiamate.includes('docker build');

  it('prepara: prove, build e immagine senza collegarsi né fare fetch, anche prima del push', () => {
    const r = lanciaMac({ fase: 'prepara', origine: 'zzz' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    for (const x of ['npm ci', 'npm run -s typecheck:test', 'npm test', 'npm run -s build', 'docker build']) expect(r.chiamate).toContain(x);
    expect(r.chiamate).not.toMatch(/ssh |git fetch|docker save/);
    expect(r.stdout).toContain('ESITO: OK prepara 0.2.9');
    expect(existsSync(r.pacchetto)).toBe(false);
  });

  it('prepara con cartella sporca: si ferma senza prove', () => {
    const r = lanciaMac({ fase: 'prepara', sporco: ' M src/app.ts\\n' });
    expect(r.status).toBe(1);
    expect(r.chiamate).not.toContain('npm ');
  });

  it.each([
    ['stesso commit', {}],
    ['commit di sola memoria', { testa: 'def456', albero: ALBERO({ memoria: 'm2' }) }],
  ] as [string, { testa?: string; albero?: string }][])('%s: salta test e build, lo dice e carica col commit di adesso', (_, o) => {
    const r = lanciaMac({ immagine: preparata(), ...o });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(saltato(r)).toBe(true);
    expect(r.stdout).toContain('test e build già fatti per questo codice');
    expect(readFileSync(join(r.pacchetto, 'COMMIT'), 'utf8').trim()).toBe(o.testa ?? 'abc123');
    expect(spawnSync('sha256sum', ['-c', '--quiet', 'IMPRONTE'], { cwd: r.pacchetto }).status).toBe(0);
  });

  it.each([
    ['codice diverso', { albero: ALBERO({ codice: 'c2' }) }, undefined],
    ['un documento che non è memoria', { albero: ALBERO({ altro: 'd2' }) }, undefined],
    ['prove non ok', {}, (s: string) => s.replace(' ok ', '  ')],
    ['altra architettura', {}, (s: string) => s.replace('amd64', 'arm64')],
  ] as [string, { albero?: string }, ((s: string) => string) | undefined][])('%s: rifà test e build', (_, o, guasta) => {
    const immagine = preparata();
    if (guasta) writeFileSync(immagine, guasta(readFileSync(immagine, 'utf8')));
    const r = lanciaMac({ immagine, ...o });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(saltato(r)).toBe(false);
    expect(r.chiamate).toContain('npm test');
  });
});

describe('rilascio.sh', () => {
  it('il comando stampato dal Mac, dall’inizio alla fine: un solo SI, verifiche vere delle migrazioni, salvataggio, applica', () => {
    const v = vps();
    const comando = COMANDO_VPS.replaceAll('/root/fatturazione', v.base);
    const r = spawnSync('bash', ['-c', comando], { encoding: 'utf8', input: 'SI\n', env: v.env, timeout: 120_000 });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('ESITO: OK rilascio 0.2.9');
    expect(r.stdout.match(/scrivi SI/g)).toHaveLength(1);
    expect(r.stdout).toContain('nessuna migrazione nuova');
    expect(r.stdout).not.toMatch(/APPROVI/);
    expect(file(v, 'job-nomi').split('\n').filter(Boolean)).toEqual(['fotografia.sql', 'voci_fuori_pagina.sql', 'verifica_013.sql', 'verifica_005.sql', 'verifica_007.sql', 'verifica_008.sql', 'verifica_010.sql', 'verifica_012.sql', 'fotografia.sql']);
    expect(r.stdout).toContain('contatori uguali a prima');
    const prima = join(v.base, 'stato/0.2.9/prima');
    expect(readFileSync(join(prima, 'deployment.yaml'), 'utf8')).toContain('fatturazione-core:0.2.5');
    expect(readFileSync(join(prima, 'deployment.yaml'), 'utf8')).not.toContain('resourceVersion');
    expect(libero(v)).toBe(true);
    expect(r.stdout).toContain('Ctrl-C non ferma il lavoro');

    // rilanciato: ricontrolla e non sovrascrive il salvataggio con la versione nuova
    const due = spawnSync('bash', [join(v.base, '0.2.9/rilascio.sh')], { encoding: 'utf8', input: 'SI\n', env: v.env, timeout: 120_000 });
    expect(due.status, due.stdout + due.stderr).toBe(0);
    expect(due.stdout).toContain('la riuso');
    expect(readFileSync(join(prima, 'deployment.yaml'), 'utf8')).toContain('fatturazione-core:0.2.5');
    const esito = spawnSync('bash', [join(v.base, '0.2.9/rilascio.sh'), 'esito'], { encoding: 'utf8', env: v.env });
    expect(esito.stdout).toContain('ESITO: OK rilascio 0.2.9');
  });

  it('impronta sbagliata: si ferma prima di tutto, sia nel comando stampato sia nello script', () => {
    const v = vps();
    writeFileSync(join(v.pkg, 'k8s/app.yaml'), 'manomesso\n');
    const r = rilascia(v);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('le impronte del pacchetto non tornano');
    expect(file(v, 'argv')).toBe('');
    const altro = vps();
    const comando = COMANDO_VPS.replaceAll('/root/fatturazione', altro.base).replace(/echo "[0-9a-f]{64}/, `echo "${'0'.repeat(64)}`);
    const s = spawnSync('bash', ['-c', comando], { encoding: 'utf8', input: 'SI\n', env: altro.env });
    expect(s.status).not.toBe(0);
    expect(file(altro, 'argv')).toBe('');
  });

  const quota = (v: Vps, cluster: string, repo: string) => {
    writeFileSync(join(v.f, 'cm'), `PG_HOST\t"services-postgres"\nCLICKUP_RPM\t"${cluster}"\n`);
    writeFileSync(join(v.f, 'cm-repo'), `PG_HOST\t"services-postgres"\nCLICKUP_RPM\t"${repo}"\n`);
  };

  it('CLICKUP_RPM da 40 a 90 è atteso: lo dice, non ferma il rilascio e applica i manifest', () => {
    const v = vps();
    quota(v, '40', '90');
    const r = rilascia(v);
    expect(r.status, r.tutto).toBe(0);
    expect(r.tutto).toContain('Atteso in questo rilascio: CLICKUP_RPM passa da 40 a 90');
    expect(r.tutto).not.toContain('Differenze accettate');
    expect(file(v, 'fatti')).not.toBe('');
  });

  it.each([
    ['un altro valore nel cluster', '50', '90', {}],
    ['un altro valore nel repo', '40', '100', {}],
    ['insieme a un’altra differenza', '40', '90', { rotto: 'differenze' }],
  ] as [string, string, string, Parameters<typeof lancia>[2]][])('CLICKUP_RPM, %s: FERMO come ogni differenza', (_, cluster, repo, o) => {
    const v = vps();
    quota(v, cluster, repo);
    const r = rilascia(v, o);
    expect(r.status, r.tutto).toBe(1);
    expect(r.tutto).toContain('la configurazione del cluster è diversa');
    expect(file(v, 'fatti')).toBe('');
  });

  it.each([
    ['non root', { env: { UTENTE: '1000' } }, /serve una sessione già aperta come root/],
    ['disco pieno', { env: { LIBERI: '1000' } }, /meno di 1,5 GB liberi/],
    ['configurazione diversa', { rotto: 'differenze' }, /solo nel cluster: IN_PIU/],
    ['import fallito', { rotto: 'import' }, /import dell'immagine fallito/],
    ['conferma negata', { input: 'no\n' }, /annullato: non hai scritto SI/],
    ['nessuna risposta', { input: '' }, /annullato/],
    ['backup fallito', { rotto: 'backup' }, /il backup non è riuscito/],
    ['verifica 013', { rotto: 'job_verifica_013.sql' }, /la migrazione 013 non risulta/],
    ['verifica 010', { rotto: 'job_verifica_010.sql' }, /la migrazione 010 non risulta/],
  ] as [string, Parameters<typeof lancia>[2], RegExp][])('%s: FERMO, niente applicato', (_, o, atteso) => {
    const v = vps();
    const r = rilascia(v, o);
    expect(r.status, r.tutto).toBe(1);
    expect(r.tutto).toMatch(atteso);
    expect(file(v, 'fatti')).toBe('');
    expect(file(v, 'immagine')).toBe('fatturazione-core:0.2.5\n');
    expect(r.tutto).not.toContain('SEGRETO-VALORE');
    if (existsSync(join(v.base, 'stato'))) expect(libero(v)).toBe(true);
  });

  it('il popup OTP è il primo passo dopo il rilascio, poi chiavi e prove; niente tema', () => {
    const r = rilascia(vps());
    const fine = r.stdout.slice(r.stdout.indexOf('ESITO: OK rilascio'));
    const posizioni = ['keycloak-otp/installa.sh', 'togli-chiavi-server.sh', 'togli-prova.sh', 'docs/guida-dopo-0.2.9.md'].map((x) => fine.indexOf(x));
    expect(posizioni.every((p) => p >= 0)).toBe(true);
    expect(posizioni).toEqual([...posizioni].sort((a, b) => a - b));
    expect(fine).not.toContain('keycloak-tema');
    expect(fine).toContain('togli-prova.sh <anno> <proforma> [fattura] [nota]');
  });

  it('partendo dalla 0.2.6 il popup OTP, già installato, non viene chiesto', () => {
    const v = vps();
    writeFileSync(join(v.f, 'immagine'), 'fatturazione-core:0.2.6\n');
    writeFileSync(join(v.f, 'immagini'), 'docker.io/library/fatturazione-core:0.2.6\n');
    const r = rilascia(v);
    const fine = r.stdout.slice(r.stdout.indexOf('ESITO: OK rilascio'));
    expect(fine).toContain('docs/guida-dopo-0.2.9.md');
    expect(fine).not.toContain('popup OTP');
    expect(fine).not.toContain('keycloak-otp/installa.sh');
  });

  it('voci uscite dalle Variabili e salvate dal portale: elenca solo i nomi e non ferma', async () => {
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('CLICKUP_RPM', '"VALORE-SEGRETO-37"', 'test'), ('GOTENBERG_URL', '"http://segreto:3000"', 'test'), ('TELEGRAM_CHAT_ID', '"1"', 'test'), ('CLICKUP_RAFFICA', 'null'::jsonb, 'test')`);
    const r = rilascia(vps());
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('  - CLICKUP_RPM\n  - GOTENBERG_URL\n');
    expect(r.stdout).toContain('vale il valore del server o quello predefinito');
    expect(r.stdout).not.toContain('- TELEGRAM_CHAT_ID');
    expect(r.stdout).not.toContain('CLICKUP_RAFFICA');
    expect(r.tutto).not.toMatch(/VALORE-SEGRETO|segreto:3000/);
    expect(r.stdout.indexOf('CLICKUP_RPM')).toBeLessThan(r.stdout.indexOf('scrivi SI'));
  });

  it('voci delle Variabili: nessuna salvata, o lettura fallita: lo dice e prosegue', () => {
    const nessuna = rilascia(vps());
    expect(nessuna.stdout).toContain('Nessuna salvata dal portale');
    const rotta = rilascia(vps(), { rotto: 'job_voci_fuori_pagina.sql' });
    expect(rotta.status, rotta.tutto).toBe(0);
    expect(rotta.stdout).toContain('Non riesco a leggerle: vado avanti');
  });

  it('BREVO_API_KEY assente dal Secret: avvisa e non si ferma', () => {
    const r = rilascia(vps());
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('ATTENZIONE: BREVO_API_KEY non è nel Secret');
  });

  it('manca un Secret: FERMO con il solo nome', () => {
    const v = vps();
    writeFileSync(join(v.f, 'nomi-api'), 'N8N_TOKEN\nCLICKUP_TOKEN\n');
    const r = rilascia(v);
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toContain('MANCA OWNER_TOKEN nel Secret fatturazione-api-secrets');
  });

  it('CLICKUP_TOKEN tolto dal Secret: si prosegue solo se è salvata nel portale', async () => {
    const senza = () => {
      const v = vps();
      writeFileSync(join(v.f, 'nomi-api'), file(v, 'nomi-api').replace('CLICKUP_TOKEN\n', ''));
      return v;
    };
    const no = rilascia(senza());
    expect(no.status, no.tutto).toBe(1);
    expect(no.stdout).toContain('MANCA CLICKUP_TOKEN');
    await admin.query(`INSERT INTO segreti (chiave, valore_cifrato, kid, impostata_da) VALUES ('CLICKUP_TOKEN', $1, 1, 'test')`, [`c1.1.${'a'.repeat(16)}.aa.${'a'.repeat(22)}`]);
    const si = rilascia(senza());
    expect(si.status, si.tutto).toBe(0);
  });

  it('un Job di migrazione ancora in corso: SCONOSCIUTO, niente applicato', () => {
    const v = vps();
    writeFileSync(join(v.f, 'job-attivo'), '1');
    const r = rilascia(v);
    expect(r.status, r.tutto).toBe(4);
    expect(r.stdout).toContain('ESITO: SCONOSCIUTO');
    expect(file(v, 'fatti')).toBe('');
  });

  it.each([
    ['applica in errore', 'apply', 3, /ESITO: PARZIALE[\s\S]*ritorno\.sh/],
    ['il servizio non diventa pronto', 'parte_fermo', 3, /non è pronto[\s\S]*ritorno\.sh/],
    ['Keycloak irraggiungibile', 'keycloak', 3, /NON raggiunge Keycloak/],
  ])('%s: PARZIALE', (_, rotto, codice, atteso) => {
    const v = vps();
    const r = rilascia(v, { rotto });
    expect(r.status, r.tutto).toBe(codice);
    expect(r.stdout).toMatch(atteso);
  });

  it('numerazione ferma: esito dedicato, comando di riallineo, nessun ritorno proposto', () => {
    const v = vps();
    writeFileSync(join(v.f, 'servizio'), `${JSON.stringify({ level: 40, motivo: 'contatore 2026|fattura = 9 < massimo trovato 12', msg: 'modalità bloccata' })}\n`);
    const r = rilascia(v, { rotto: 'parte_fermo' });
    expect(r.status, r.tutto).toBe(5);
    expect(r.stdout).toContain('ESITO: FERMO PER LA NUMERAZIONE');
    expect(r.stdout).toContain('scripts/rilascio/riallinea.sh 2026 fattura 12');
    expect(r.stdout).not.toContain('ritorno.sh');
  });

  it('il collegamento cade durante l’applica: il lavoro finisce e l’esito si rilegge', async () => {
    const v = vps();
    const figlio = spawn('bash', [join(v.pkg, 'rilascio.sh')], { env: { ...v.env, ROTTO: 'caduta' }, detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    figlio.stdin!.end('SI\n');
    const segnale = await new Promise<NodeJS.Signals | null>((ok) => figlio.on('exit', (_, s) => ok(s)));
    expect(segnale).toBe('SIGHUP');
    const esito = join(v.base, 'stato/0.2.9/rilascio.esito');
    for (let i = 0; i < 600 && !(existsSync(esito) && libero(v)); i++) await new Promise((r) => setTimeout(r, 100));
    expect(readFileSync(esito, 'utf8')).toContain('ESITO: OK rilascio 0.2.9');
    const r = lancia(v, 'rilascio.sh', { args: ['esito'] });
    expect(r.stdout).toContain('ESITO: OK rilascio 0.2.9');
  });

  it('un’altra operazione in corso: non fa nulla; finita quella, si procede', async () => {
    const v = vps();
    mkdirSync(join(v.base, 'stato'), { recursive: true });
    const altra = spawn('python3', ['-I', '-c', 'import fcntl, sys, time\nf = open(sys.argv[1], "a")\nfcntl.flock(f, fcntl.LOCK_EX)\nprint(1, flush=True)\ntime.sleep(60)', join(v.base, 'stato/blocco')]);
    await new Promise((ok) => altra.stdout.once('data', ok));
    const r = rilascia(v);
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toContain('un\'altra operazione è in corso');
    expect(file(v, 'argv')).toBe('');
    altra.kill('SIGKILL');
    await new Promise((ok) => altra.once('exit', ok));
    expect(rilascia(v).status).toBe(0);
  });

  it.each([
    ['un file non elencato', (v: Vps) => writeFileSync(join(v.pkg, 'sql/in_piu.sql'), 'SELECT 1;\n'), /file non elencati in IMPRONTE/],
    ['un file elencato che manca', (v: Vps) => rmSync(join(v.pkg, 'cm.yaml')), /file non elencati in IMPRONTE \(o ne mancano\)/],
    ['un collegamento simbolico', (v: Vps) => symlinkSync('/etc/hosts', join(v.pkg, 'collegamento')), /collegamento simbolico/],
  ])('nella copia di root c’è %s: FERMO', (_, guasta, atteso) => {
    const v = vps();
    guasta(v);
    const r = rilascia(v);
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toMatch(atteso);
    expect(file(v, 'argv')).toBe('');
  });

  it('lanciato da una cartella che non è la copia di root: FERMO', () => {
    const v = vps();
    const altrove = join(v.d, 'caricato');
    expect(spawnSync('cp', ['-R', v.pkg, altrove]).status).toBe(0);
    const r = rilascia({ ...v, pkg: altrove });
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toContain('solo dalla copia di root');
    expect(file(v, 'argv')).toBe('');
  });

  it('la fase di lavoro non si avvia senza conferma', () => {
    const v = vps();
    const r = lancia(v, 'rilascio.sh', { args: ['--esegui'] });
    expect(r.status).toBe(1);
    expect(file(v, 'argv')).toBe('');
  });
});

describe('ritorno.sh', () => {
  const rilasciato = (da = '0.2.5') => {
    const v = vps();
    writeFileSync(join(v.f, 'immagine'), `fatturazione-core:${da}\n`);
    writeFileSync(join(v.f, 'immagini'), `docker.io/library/fatturazione-core:${da}\n`);
    const r = rilascia(v);
    expect(r.status, r.tutto).toBe(0);
    writeFileSync(join(v.f, 'fatti'), '');
    return v;
  };
  const ritorna = (v: Vps, o: Parameters<typeof lancia>[2] = {}) => lancia(v, 'ritorno.sh', { input: 'RITORNA\n', ...o });
  const copiaSecret = (v: Vps) => writeFileSync(join(v.chiavi, 'secret-prima-20260101-000000-1.yaml'), 'apiVersion: v1\ndata:\n  CLICKUP_TOKEN: U0VHUkVUTw==\n  N8N_TOKEN: eA==\nkind: Secret\n');

  it('rimette tutta la configurazione salvata, Deployment per ultimo, e aspetta /readyz', () => {
    const v = rilasciato();
    const r = ritorna(v);
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('ESITO: OK ritorno: in funzione la 0.2.5');
    expect(file(v, 'fatti').trim().split('\n')).toEqual(['REPLACE configmap.yaml', 'REPLACE networkpolicy.yaml', 'REPLACE ingress.yaml', 'REPLACE ingress-crm.yaml', 'REPLACE deployment.yaml']);
    expect(file(v, 'argv')).not.toContain('set image');
    expect(file(v, 'immagine')).toBe('fatturazione-core:0.2.5\n');
  });

  it('ritorno alla 0.2.5 senza CLICKUP_TOKEN e senza copie: accettato, il Secret non si tocca', () => {
    const v = rilasciato();
    writeFileSync(join(v.f, 'nomi-api'), file(v, 'nomi-api').replace('CLICKUP_TOKEN\n', ''));
    const r = ritorna(v);
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('keycloak-otp/installa.sh ritorna');
    expect(r.stdout).toContain('rispondi no (o esci con Ctrl-C)');
    expect(r.stdout).toContain('tiene il blocco');
    expect(file(v, 'fatti')).not.toContain('PATCH');
  });

  it('alla 0.2.4 con CLICKUP_TOKEN tolto: la rimette prima di tutto, senza mostrarla né passarla come argomento', () => {
    const v = rilasciato('0.2.4');
    writeFileSync(join(v.f, 'nomi-api'), file(v, 'nomi-api').replace('CLICKUP_TOKEN\n', ''));
    copiaSecret(v);
    const r = ritorna(v);
    expect(r.status, r.tutto).toBe(0);
    expect(file(v, 'fatti').trim().split('\n')[0]).toBe('PATCH');
    expect(r.tutto + file(v, 'argv')).not.toContain('U0VHUkVUTw');
    expect(file(v, 'argv')).toContain('--patch-file /dev/stdin');
    // il valore resta solo nella copia di root da cui si legge: in nessun file di lavoro
    expect(spawnSync('grep', ['-rl', 'U0VHUkVUTw', v.d], { encoding: 'utf8' }).stdout.trim().split('\n')).toEqual([join(v.chiavi, 'secret-prima-20260101-000000-1.yaml')]);
    expect(file(v, 'nomi-api')).toContain('CLICKUP_TOKEN');
  });

  it('alla 0.2.4 con CLICKUP_TOKEN tolto e nessuna copia: FERMO senza toccare nulla', () => {
    const v = rilasciato('0.2.4');
    writeFileSync(join(v.f, 'nomi-api'), 'N8N_TOKEN\n');
    const r = ritorna(v);
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toContain('non c\'è una copia');
    expect(file(v, 'fatti')).toBe('');
  });

  it('numerazione ferma: si rifiuta', () => {
    const v = rilasciato();
    writeFileSync(join(v.f, 'non-pronto'), '');
    writeFileSync(join(v.f, 'servizio'), `${JSON.stringify({ level: 40, motivo: 'contatore 2026|proforma = 1 < massimo trovato 4', msg: 'modalità bloccata' })}\n`);
    const r = ritorna(v);
    expect(r.status, r.tutto).toBe(5);
    expect(r.stdout).toContain('ESITO: FERMO PER LA NUMERAZIONE ritorno 0.2.9: NON torno alla 0.2.5');
    expect(r.stdout).toContain('resta in funzione la 0.2.9');
    expect(r.stdout).toContain('riallinea.sh');
    expect(r.stdout).not.toContain('Il servizio è installato ma non assegna numeri');
    expect(file(v, 'fatti')).toBe('');
  });

  it('numerazione ferma dopo il ripristino: lo dice con un testo proprio, codice 5', () => {
    const v = rilasciato();
    writeFileSync(join(v.f, 'servizio'), `${JSON.stringify({ level: 40, motivo: 'contatore 2026|proforma = 1 < massimo trovato 4', msg: 'modalità bloccata' })}\n`);
    const r = ritorna(v, { rotto: 'parte_fermo' });
    expect(r.status, r.tutto).toBe(5);
    expect(r.stdout).toContain('ESITO: FERMO PER LA NUMERAZIONE ritorno 0.2.9: configurazione della 0.2.5 rimessa, in funzione la 0.2.5, ma la numerazione è ferma');
    expect(r.stdout).toContain('riallinea.sh 2026 proforma 4');
    expect(r.stdout).not.toContain('Il servizio è installato');
    expect(r.stdout).not.toContain('NON tornare');
    expect(file(v, 'fatti')).toContain('REPLACE deployment.yaml');
  });

  it.each([
    ['senza salvataggio', () => vps(), /non c'è la configurazione salvata/],
    ['salvataggio sotto la 0.2.4', () => { const v = rilasciato(); writeFileSync(join(v.base, 'stato/0.2.9/prima/deployment.yaml'), '      - image: fatturazione-core:0.2.3\n'); return v; }, /non si torna mai sotto la 0\.2\.4/],
    ['immagine di prima sparita', () => { const v = rilasciato(); writeFileSync(join(v.f, 'immagini'), 'docker.io/library/fatturazione-core:0.2.9\n'); return v; }, /non c'è più in k3s/],
  ] as [string, () => Vps, RegExp][])('%s: FERMO', (_, prepara, atteso) => {
    const v = prepara();
    const r = ritorna(v);
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toMatch(atteso);
    expect(file(v, 'fatti')).toBe('');
  });

  it.each([
    ['replace in errore', 'replace', /ESITO: PARZIALE/],
    ['il rollout riesce ma /readyz no', 'non_pronto', /non risulta pronto/],
  ])('%s: PARZIALE', (_, rotto, atteso) => {
    const v = rilasciato();
    const r = ritorna(v, { rotto });
    expect(r.status, r.tutto).toBe(3);
    expect(r.stdout).toMatch(atteso);
  });
});

// ------------------------------------------------------------------------------------------------------------------ pulizia e documenti di prova
const PAYLOADS: unknown[] = [
  { cliente: { nome: 'SEGRETO-NOME', email: 'segreto@cliente.example' }, righe: [{ descrizione: 'SEGRETO-RIGA', importo: 100 }], rata: 'unica', note: 'SEGRETO-NOTE', rif_proforma: 'x', dati_fonte: { clickup: { task_progetto_id: 'tp1', nome_progetto: 'SEGRETO-PROGETTO', campo_relationship_id: 'c' }, altra: { nome: 'SEGRETO' } } },
  { rata: { nome: 'SEGRETO' }, impronta: 'abc', versione: 2, dati_fonte: { stripe: { invoice_id: 'in_1', customer: 'cus_SEGRETO', account: null, numero_stripe: ['SEGRETO'] }, gocardless: 'SEGRETO' } },
  { dati_fonte: 'SEGRETO', rata: 'unica' },
  { dati_fonte: {} },
  { dati_fonte: { gocardless: { payment_id: 'PM1', subscription_id: true } } },
  {},
  ['SEGRETO'],
  { impronta: 'abc', rata: 'unica', dati_fonte: { clickup: { task_progetto_id: 'tp' } } },
];

async function documento(ref: string, payload: unknown, task: string | null, extra: { tipo?: 'fattura' | 'proforma'; fonte?: string } = {}) {
  const d = await riservaTest(pool, { ref, tipo: extra.tipo ?? 'fattura', fonte: extra.fonte ?? 'dashboard', business: '901510121735', payload: { righe: [{ importo: 100 }] } });
  await admin.query('UPDATE documenti SET payload = $2::jsonb, clickup_task_id = $3 WHERE id = $1', [d.id, JSON.stringify(payload), task]);
  return d;
}
const righe = async (sql: string) => (await admin.query(sql)).rows;

describe('pulizia.sh', () => {
  async function scenario() {
    for (const [i, p] of PAYLOADS.entries()) await documento(`tp${i}|fattura`, p, i === 4 ? null : `task-${i}`);
    for (const [id, raw, elaborato, giorni] of [['e1', '{"a":"SEGRETO"}', true, 0], ['e2', '{"a":"SEGRETO"}', false, 0], ['e3', '{"a":"SEGRETO"}', false, GIORNI_FINESTRA_EVENTI + 1], ['e4', '{}', true, 0]] as const) {
      await admin.query('INSERT INTO eventi_ricevuti (fonte, evento_id, raw, elaborato, ricevuto_il) VALUES (\'stripe\', $1, $2::jsonb, $3, now() - make_interval(days => $4))', [id, raw, elaborato, giorni]);
    }
  }
  const invarianti = () => righe('SELECT id, ref, anno, tipo, numero, data_riserva, stato, totale, business, clickup_task_id FROM documenti ORDER BY id');
  const pulisci = (v: Vps, o: Parameters<typeof lancia>[2] = {}) => lancia(v, 'pulizia.sh', { input: 'PULISCI\n', ...o });

  it('conta, cancella solo quei contenuti (stessa regola dello script in TypeScript), VACUUM fuori transazione, verifica-007 OK', async () => {
    await scenario();
    const prima = { doc: await invarianti(), cont: await righe('SELECT * FROM contatori ORDER BY anno, tipo'), eventi: await righe('SELECT id, evento_id, elaborato FROM eventi_ricevuti ORDER BY id') };
    const v = vps();
    const r = pulisci(v);
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('ESITO: OK pulizia');
    expect(r.tutto).not.toContain('SEGRETO');
    expect(r.stdout).toContain('documenti_non_abbinati 1');
    expect(r.stdout).toContain('eventi_da_svuotare 2');
    const dopo = (await righe('SELECT ref, payload FROM documenti ORDER BY id')).map((x) => x.payload as unknown);
    for (const [i, p] of PAYLOADS.entries()) {
      const atteso = i === 4 ? p : (pulisciPayload(p).pulito ?? p);
      expect(dopo[i], `payload ${i}`).toEqual(atteso);
    }
    expect((await righe('SELECT evento_id, raw FROM eventi_ricevuti ORDER BY id')).map((x) => [x.evento_id, JSON.stringify(x.raw) !== '{}'])).toEqual([['e1', false], ['e2', true], ['e3', false], ['e4', false]]);
    expect(await invarianti()).toEqual(prima.doc);
    expect(await righe('SELECT * FROM contatori ORDER BY anno, tipo')).toEqual(prima.cont);
    expect(await righe('SELECT id, evento_id, elaborato FROM eventi_ricevuti ORDER BY id')).toEqual(prima.eventi);
    expect(await righe(`SELECT dettagli FROM audit_log WHERE azione = 'dati_storici.puliti'`)).toHaveLength(1);
    expect(file(v, 'job-lanciati')).toContain('pulizia_vacuum.sql \n');
    expect(file(v, 'job-lanciati')).toContain('pulizia_scrivi.sql -1');
    expect(file(v, 'job-nomi').trim().split('\n').at(-1)).toBe('verifica_007.sql');
    // di nuovo: niente da fare, nessuna conferma
    const due = lancia(v, 'pulizia.sh');
    expect(due.status, due.tutto).toBe(0);
    expect(due.stdout).toContain('niente da cancellare');
  });

  it.each([
    ['conferma negata', { input: 'no\n' }, 1],
    ['verifica-007 non OK prima', { rotto: 'job_verifica_007.sql' }, 1],
    ['backup fallito', { rotto: 'backup' }, 1],
    ['cancellazione fallita', { rotto: 'job_pulizia_scrivi.sql' }, 1],
  ] as [string, Parameters<typeof lancia>[2], number][])('%s: FERMO e nessun dato cambiato', async (_, o, codice) => {
    await scenario();
    const prima = await righe('SELECT payload FROM documenti ORDER BY id');
    const r = pulisci(vps(), o);
    expect(r.status, r.tutto).toBe(codice);
    expect(await righe('SELECT payload FROM documenti ORDER BY id')).toEqual(prima);
  });

  it('VACUUM fallito: PARZIALE, i dati restano cancellati', async () => {
    await scenario();
    const r = pulisci(vps(), { rotto: 'job_pulizia_vacuum.sql' });
    expect(r.status, r.tutto).toBe(3);
    expect(r.stdout).toContain('VACUUM non è riuscito');
  });
});

// ------------------------------------------------------------------------------------------ un progetto finto per far nascere i documenti dal codice vero
const VISUAL = '90158195857';
const LISTA = '901517931489';
const DOC = 'lista-doc';
const CLIENTI = 'lista-clienti';
const URL_BASE = 'https://gestione.example.org';
const FIRMA_PROVA = 's'.repeat(40);
const AMBIENTE_PROVA = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: FIRMA_PROVA,
  DASHBOARD_URL_BASE: URL_BASE,
  CLICKUP_LIST_ID_FATTURA: DOC,
  CLICKUP_LIST_ID_PROFORMA: DOC,
  CLICKUP_LIST_ID_CLIENTI: CLIENTI,
  PROFORME_FLUSSO_ATTIVO: 'true',
  BREVO_API_KEY: 'chiave-brevo-di-prova',
  EMAIL_MITTENTE: 'fatture@studio-prova.example',
};
const ORA = Math.floor(Date.now() / 1000);
const OWNER = {
  cookie: `__Host-dash_sess=${firma({ sub: 'owner', nome: 'owner', email: 'owner@example.org', ruoli: ['owner'], business: null, exp: ORA + 3600, auth_time: ORA - 30 }, FIRMA_PROVA)}`,
  'x-richiesta': 'portale',
  origin: URL_BASE,
};
const campo = (id: string, name: string, type: string, options: string[] = []): CampoLista => ({ id, name, type, options: options.map((o) => ({ id: `o-${o}`, name: o })) });
function clickupProva() {
  const finto = new ClickUpFinto();
  finto.statiPerLista.set(DOC, STATI_DOCUMENTI);
  finto.campiPerLista.set(LISTA, [
    campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
    campo('f-firm', 'Firmato per', 'currency'), campo('f-sc', 'Sconto appl.', 'currency'), campo('f-ex', 'Extra', 'currency'), campo('f-sp', 'spese', 'currency'),
    campo('f-inv', 'inviapf', 'date'), campo('f-mail', 'email lavoro', 'email'), campo('f-biz', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
    campo('f-vpf', 'valorepf', 'formula'), campo('f-prev', 'Preventivo', 'currency'), campo('f-rel', 'rel-ft-pf', 'tasks'),
  ]);
  finto.campiPerLista.set(CLIENTI, [
    campo('c-az', 'Azienda', 'short_text'), campo('cc-piva', 'P.iva', 'short_text'), campo('cc-cf', 'C.F.', 'short_text'), campo('c-ind', 'Indirizzo', 'short_text'),
    campo('c-sdi', 'sdi', 'short_text'), campo('c-pec', 'pec', 'short_text'), campo('cc-tel', 'telefono', 'phone'), campo('c-cel', 'cellulare', 'phone'),
    campo('cc-email', 'email lavoro', 'email'), campo('cc-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
  ]);
  finto.campiPerLista.set(DOC, [
    campo('campo-chiave', 'Chiave documento', 'short_text'), campo('campo-anno', 'Anno', 'number'), campo('campo-nr-p', 'nr-proforma', 'number'),
    campo('campo-flag-p', 'pro-forma', 'checkbox'), campo('campo-tot-p', 't-proforma', 'currency'), campo('campo-data', 'd-documento', 'date'),
    campo('campo-ragione', 'ragione', 'short_text'), campo('campo-business', 'Business', 'drop_down', ['visual', 'reti', 'heyciar']),
    campo('d-prog', 'progetto-rif', 'tasks'), campo('d-cli', 'cliente-rif', 'tasks'), campo('d-pub', 'pubtrackid-rif', 'short_text'),
    campo('campo-nr-f', 'nr-fattura', 'number'), campo('campo-flag-f', 'fattura', 'checkbox'), campo('campo-tot-f', 't-fattura', 'currency'),
    campo('campo-pagata', 'pagata', 'checkbox'), campo('campo-incasso', 'd-incasso', 'date'), campo('d-fatt', 'd-fattura', 'date'),
    campo('campo-tipo-doc', 'tipo-doc', 'drop_down', ['proforma', 'fattura', 'nota-credito']),
    campo('campo-nr-nota', 'nr-nota', 'number'), campo('campo-tot-n', 't-nota', 'currency'), campo('campo-data-n', 'd-nota', 'date'), campo('d-nota-fatt', 'nota-fatt', 'tasks'),
  ]);
  finto.aggiungiCrm(LISTA, {
    id: 'prova',
    nome: 'Progetto di prova',
    stato: { nome: 'da creare pf', tipo: 'done' },
    campi: { 'f-pub': 'a', 'f-firm': '100', 'f-vpf': '100' },
    relazioni: { 'f-cli': [{ id: 'cli-prova', nome: 'Cliente di prova' }] },
  });
  finto.aggiungiCrm(CLIENTI, { id: 'cli-prova', nome: 'Cliente di prova', campi: { 'c-az': 'Prova Srl', 'cc-piva': '01234567897', 'c-ind': 'Via Prova 1', 'cc-email': 'prova@example.org' } });
  return finto;
}
async function salvaStudio() {
  const dati = { ragione_sociale: 'Studio Prova', partita_iva: '12345678903', codice_fiscale: 'RSSMRA80A01H501U', indirizzo: 'Via Studio 1, Roma', citta: 'Roma', telefono: '+39 06 0000 0000', email: 'info@studio-prova.example', pec: 'studio@pec.studio-prova.example', iban: 'IT60X0542811101000000123456', testo_fiscale: 'Testo fiscale di prova.' };
  await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.dati', $1::jsonb) ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore`, [JSON.stringify(dati)]);
}

describe('togli-prova.sh', () => {
  const ANNO = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date()));
  const contatori = async () => Object.fromEntries((await righe('SELECT tipo, ultimo FROM contatori ORDER BY tipo')).map((x) => [x.tipo, x.ultimo])) as Record<string, number>;
  const documenti = async () => (await righe('SELECT tipo, numero FROM documenti ORDER BY tipo, numero')).map((x) => `${x.tipo} ${x.numero}`);
  async function scenario() {
    await documento('vera|proforma', {}, 'task-vera', { tipo: 'proforma' });
    await documento('vera|fattura', {}, 'task-vera');
    const pf = await documento('prova|proforma', {}, 'task-prova', { tipo: 'proforma' });
    const ft = await documento(`dashboard|conv:${pf.id}|fattura`, {}, 'task-prova');
    await admin.query(`INSERT INTO pagamenti (documento_id, importo, data, metodo, registrato_da) VALUES ($1, 100, current_date, 'bonifico', 'test')`, [ft.id]);
    return { pf, ft };
  }
  const POD = 'TASK assente\nNUMERI liberi\nFINE\n';
  const notaDi = (idFattura: string | number, task: string | null = 'task-nota') => documento(`dashboard|nc:${idFattura}|nota_credito`, {}, task, { tipo: 'nota_credito' as never });
  async function conNota(task: string | null = 'task-nota') {
    const s = await scenario();
    return { ...s, nc: await notaDi(s.ft.id, task) };
  }
  const CON_NOTA = { args: [String(ANNO), '2', '2', '1'] };
  const togli = (v: Vps, o: Parameters<typeof lancia>[2] = {}) => {
    writeFileSync(join(v.f, 'immagine'), 'fatturazione-core:0.2.9\n');
    if (!existsSync(join(v.f, 'pod'))) writeFileSync(join(v.f, 'pod'), POD);
    return lancia(v, 'togli-prova.sh', { args: [String(ANNO), '2', '2'], input: 'TOGLI\n', ...o });
  };
  const rifiutato = async (atteso: RegExp, o: Parameters<typeof lancia>[2] = {}, pod?: string) => {
    const prima = { d: await documenti(), c: await contatori() };
    const v = vps();
    if (pod !== undefined) writeFileSync(join(v.f, 'pod'), pod);
    const r = togli(v, o);
    expect(r.status, r.tutto).toBe(1);
    expect(r.tutto).toMatch(atteso);
    expect(await documenti()).toEqual(prima.d);
    expect(await contatori()).toEqual(prima.c);
    expect(file(v, 'repliche')).toBe('1\n');
    return v;
  };

  it('toglie proforma, fattura e righe collegate, riporta i contatori, a servizio fermo; il numero dopo è quello giusto', async () => {
    await scenario();
    const v = vps();
    const r = togli(v);
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('ESITO: OK togli-prova');
    expect(await documenti()).toEqual(['fattura 1', 'proforma 1']);
    expect(await contatori()).toEqual({ fattura: 1, proforma: 1 });
    expect(await righe('SELECT 1 FROM pagamenti')).toEqual([]);
    expect(await righe(`SELECT chi, oggetto FROM audit_log WHERE azione = 'documento.prova_rimosso'`)).toEqual([{ chi: 'servizio:togli-prova', oggetto: `proforma 2/${ANNO}` }]);
    expect(file(v, 'fatti').trim().split('\n')).toEqual(['SCALE 0', 'SCALE 1']);
    expect(file(v, 'argv')).toContain(`dist/verifica-task.js task-prova ${ANNO} 2 2`);
    // i divieti di cancellazione sono tornati, e il numero riparte da quello tolto
    await expect(admin.query('DELETE FROM documenti')).rejects.toThrow(/non consentita/);
    await expect(admin.query('DELETE FROM storico')).rejects.toThrow(/non consentita/);
    expect((await documento('dopo|proforma', {}, 'x', { tipo: 'proforma' })).numero).toBe(2);
  });

  it('solo la proforma', async () => {
    await documento('prova|proforma', {}, 'task-prova', { tipo: 'proforma' });
    const v = vps();
    const r = togli(v, { args: [String(ANNO), '1'] });
    expect(r.status, r.tutto).toBe(0);
    expect(await documenti()).toEqual([]);
    expect(await contatori()).toEqual({ proforma: 0 });
  });

  it('è arrivato un documento vero dopo la prova: rifiutato, e lo dice', async () => {
    await scenario();
    await documento('vera2|proforma', {}, 'task-vera2', { tipo: 'proforma' });
    await rifiutato(/NO il contatore delle proforme non è fermo alla 2[\s\S]*FERMO/);
  });
  it('fattura vera successiva', async () => {
    await scenario();
    await documento('vera2|fattura', {}, 'task-vera2');
    await rifiutato(/NO il contatore delle fatture non è fermo alla 2/);
  });
  it('numero inesistente', async () => {
    await scenario();
    await rifiutato(/NO la proforma 7\/\d+ non esiste/, { args: [String(ANNO), '7'] });
  });
  it('fattura non indicata ma presente sulla stessa task', async () => {
    await scenario();
    await rifiutato(/NO sulla stessa task c'è anche fattura 2/, { args: [String(ANNO), '2'] });
  });
  it('task diverse', async () => {
    const { ft } = await scenario();
    await admin.query(`UPDATE documenti SET clickup_task_id = 'altra' WHERE id = $1`, [ft.id]);
    await rifiutato(/NO proforma e fattura non sono sulla stessa task/);
  });
  it('proforma senza task', async () => {
    const { pf } = await scenario();
    await admin.query('UPDATE documenti SET clickup_task_id = NULL WHERE id = $1', [pf.id]);
    await rifiutato(/NO la proforma non ha una task/);
  });
  it('nota di credito presente ma non indicata: rifiutato, e suggerisce il quarto argomento', async () => {
    await conNota();
    await rifiutato(/NO esiste una nota di credito collegata o successiva alla fattura \(se è quella di prova, indica il suo numero come quarto argomento\)/);
  });

  it('proforma, fattura e nota di credito: tolte insieme, i tre contatori indietro, il pod interrogato per le due task', async () => {
    const { ft } = await conNota();
    const v = vps();
    const r = togli(v, CON_NOTA);
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain(`Tolgo proforma 2/${ANNO}, fattura 2/${ANNO} e nota di credito 1/${ANNO}`);
    expect(r.stdout).toContain(`ESITO: OK togli-prova: tolte la proforma 2/${ANNO}, la fattura 2/${ANNO} e la nota di credito 1/${ANNO}`);
    expect(await documenti()).toEqual(['fattura 1', 'proforma 1']);
    expect(await contatori()).toEqual({ fattura: 1, nota_credito: 0, proforma: 1 });
    expect(await righe('SELECT 1 FROM pagamenti')).toEqual([]);
    expect(await righe('SELECT 1 FROM storico s LEFT JOIN documenti d ON d.id = s.documento_id WHERE d.id IS NULL')).toEqual([]);
    expect((await righe(`SELECT dettagli FROM audit_log WHERE azione = 'documento.prova_rimosso'`))[0].dettagli).toMatchObject({ nota: 1, task: 'task-prova', task_nota: 'task-nota' });
    expect(file(v, 'fatti').trim().split('\n')).toEqual(['SCALE 0', 'SCALE 1']);
    for (const t of ['task-prova', 'task-nota']) expect(file(v, 'argv')).toContain(`dist/verifica-task.js ${t} ${ANNO} 2 2`);
    await expect(admin.query('DELETE FROM documenti')).rejects.toThrow(/non consentita/);
    await expect(admin.query('DELETE FROM storico')).rejects.toThrow(/non consentita/);
    expect((await documento('dopo|proforma', {}, 'x', { tipo: 'proforma' })).numero).toBe(2);
    expect((await documento('dopo|fattura', {}, 'x')).numero).toBe(2);
    expect((await notaDi(ft.id)).numero).toBe(1);
  });

  it.each([
    ['di un’altra fattura', async () => notaDi((await righe(`SELECT id FROM documenti WHERE ref = 'vera|fattura'`))[0].id), /NO la nota di credito 1\/\d+ non si riferisce alla fattura 2/],
    ['con il contatore avanti', async (ft: string) => { await notaDi(ft); await admin.query(`UPDATE contatori SET ultimo = 2 WHERE tipo = 'nota_credito'`); }, /NO il contatore delle note di credito non è fermo alla 1/],
    ['con una nota successiva', async (ft: string) => { await notaDi(ft); await notaDi('999999', 'altra-nota'); }, /NO esiste una nota di credito con un numero successivo alla 1/],
    ['inesistente', async () => {}, /NO la nota di credito 1\/\d+ non esiste/],
    ['senza task', async (ft: string) => notaDi(ft, null), /NO la nota di credito non ha una task/],
    ['sulla task della fattura', async (ft: string) => notaDi(ft, 'task-prova'), /NO la nota di credito è sulla stessa task della fattura/],
    ['con un altro documento sulla sua task', async (ft: string) => { await notaDi(ft); await documento('altro|fattura', {}, 'task-nota', { tipo: 'proforma' }); }, /NO sulla task della nota di credito c'è anche proforma 3/],
  ] as [string, (ft: string) => Promise<unknown>, RegExp][])('nota %s: rifiutato senza cambiare nulla', async (_, prepara, atteso) => {
    const { ft } = await scenario();
    await prepara(String(ft.id));
    await rifiutato(atteso, CON_NOTA);
  });

  it('la task della nota esiste ancora: nulla cambia', async () => {
    await conNota();
    const prima = { d: await documenti(), c: await contatori() };
    const v = vps();
    writeFileSync(join(v.f, 'pod-task-nota'), 'TASK presente\nNUMERI liberi\nFINE\n');
    const r = togli(v, CON_NOTA);
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toContain('la task task-nota esiste ancora in ClickUp');
    expect(await documenti()).toEqual(prima.d);
    expect(await contatori()).toEqual(prima.c);
    expect(file(v, 'fatti')).toBe('');
  });

  it('nota senza la fattura negli argomenti: uso, nulla cambia', async () => {
    await conNota();
    await rifiutato(/uso:/, { args: [String(ANNO), '2', '0', '1'] });
  });

  it.each([
    ['non ha tolto nulla', 'appeso_togli_scrivi.sql', /NON risultano tolti[\s\S]*Rilancia: {2}bash [^\n]*togli-prova\.sh \d+ 2 2 1 /, 5],
    ['aveva già tolto', 'eseguito_appeso_togli_scrivi.sql', /risultano TOLTI/, 2],
  ])('con la nota, il Job non si conclude e %s', async (_, rotto, atteso, restano) => {
    await conNota();
    const r = togli(vps(), { ...CON_NOTA, rotto });
    expect(r.status, r.tutto).toBe(3);
    expect(r.stdout).toMatch(atteso);
    expect(await documenti()).toHaveLength(restano);
  });

  it.each([
    ['sulla stessa task', 'task-prova'],
    ['su un’altra task', 'task-altra'],
  ])('una proforma annullata si toglie da sola, poi un secondo lancio toglie quella precedente (%s)', async (_, task) => {
    await documento('vera|proforma', {}, 'task-vera', { tipo: 'proforma' });
    await documento('prova|proforma', {}, 'task-prova', { tipo: 'proforma' });
    await documento('prova2|proforma', {}, task, { tipo: 'proforma' });
    await admin.query(`UPDATE documenti SET stato = 'annullato' WHERE numero > 1`);
    const v = vps();
    const uno = togli(v, { args: [String(ANNO), '3'] });
    expect(uno.status, uno.tutto).toBe(0);
    expect(await documenti()).toEqual(['proforma 1', 'proforma 2']);
    expect(await contatori()).toEqual({ proforma: 2 });
    const due = togli(v, { args: [String(ANNO), '2'] });
    expect(due.status, due.tutto).toBe(0);
    expect(await documenti()).toEqual(['proforma 1']);
    expect(await contatori()).toEqual({ proforma: 1 });
  });
  it.each(['stripe', 'gocardless'])('fonte o incasso %s', async (fornitore) => {
    const { ft } = await scenario();
    await admin.query(`UPDATE documenti SET payload = jsonb_build_object('dati_fonte', jsonb_build_object($2::text, '{}'::jsonb)) WHERE id = $1`, [ft.id, fornitore]);
    await admin.query(`UPDATE pagamenti SET riferimento_esterno = $1 || ':x'`, [fornitore]);
    await rifiutato(/NO [^\n]*(Stripe o GoCardless)/);
  });
  it('documento arrivato da n8n', async () => {
    const { pf } = await scenario();
    await admin.query(`UPDATE documenti SET payload = payload WHERE id = $1`, [pf.id]);
    await admin.query(`ALTER TABLE documenti DISABLE TRIGGER documenti_no_delete`);
    await admin.query(`ALTER TABLE documenti ENABLE TRIGGER documenti_no_delete`);
    await admin.query(`UPDATE documenti SET fonte = 'n8n' WHERE id = $1`, [pf.id]);
    await rifiutato(/arriva da n8n/);
  });
  it.each(['proforma', 'fattura'])('%s presa da ClickUp (fonte storico): non si toglie', async (tipo) => {
    const { pf, ft } = await scenario();
    await admin.query(`UPDATE documenti SET fonte = 'storico' WHERE id = $1`, [tipo === 'proforma' ? pf.id : ft.id]);
    await rifiutato(/arriva da storico: si tolgono solo i documenti nati dal portale/);
  });

  const ACCENDI = 'k3s kubectl -n platform scale deployment/fatturazione-core --replicas=1';
  it.each([
    ['alla fine', 'accendi', /documenti tolti e verificati/],
    ['dopo un errore', 'accendi job_togli_scrivi.sql', /FERMO \(prima di cambiare\)/],
  ])('la riaccensione fallisce %s: PARZIALE con il comando', async (_, rotto, atteso) => {
    await scenario();
    const v = vps();
    const r = togli(v, { rotto });
    expect(r.status, r.tutto).toBe(3);
    const esito = readFileSync(join(v.base, 'stato/0.2.9/togli-prova.esito'), 'utf8');
    expect(esito).toMatch(/^ESITO: PARZIALE togli-prova 0\.2\.9: il servizio è FERMO/);
    expect(esito).toContain(ACCENDI);
    expect(esito).toMatch(atteso);
    expect(file(v, 'repliche')).toBe('0\n');
  });

  it.each([
    ['non ha tolto nulla', 'appeso_togli_scrivi.sql', /NON risultano tolti/, 4],
    ['aveva già tolto', 'eseguito_appeso_togli_scrivi.sql', /risultano TOLTI/, 2],
  ])('il Job non si conclude e %s: prima lo elimina e guarda il database, poi riaccende', async (_, rotto, atteso, restano) => {
    await scenario();
    const v = vps();
    const r = togli(v, { rotto });
    expect(r.status, r.tutto).toBe(3);
    expect(r.stdout).toMatch(atteso);
    expect(await documenti()).toHaveLength(restano);
    expect(file(v, 'fatti').trim().split('\n')).toEqual(['SCALE 0', 'DELETE-JOB', 'SCALE 1']);
  });

  it.each([
    ['fallisce', 'job_togli_verifica.sql'],
    ['non si conclude', 'appeso_togli_verifica.sql'],
  ])('il Job non si conclude e il controllo del database %s: dice che non lo sa, non che non sono tolti', async (_, verifica) => {
    await scenario();
    const v = vps();
    const r = togli(v, { rotto: `appeso_togli_scrivi.sql ${verifica}` });
    expect(r.status, r.tutto).toBe(3);
    expect(r.stdout).toContain('non sono riuscito a controllare il database');
    expect(r.stdout).toContain(`togli-prova.sh ${ANNO} 2 2`);
    expect(r.stdout).not.toContain('NON risultano tolti');
    expect(r.stdout).not.toContain('risultano TOLTI');
    expect(file(v, 'repliche')).toBe('1\n');
  });

  const sqlVerifica = () => leggi(`${SQL_VPS}/togli-verifica.sql`).replaceAll('__ANNO__', String(ANNO)).replaceAll('__PF__', '2').replaceAll('__FT__', '2').replaceAll('__NC__', '0');

  it('il controllo dopo aspetta la transazione ancora aperta di chi toglie (stesso blocco)', async () => {
    await scenario();
    const blocco = /pg_advisory_xact_lock\(hashtext\('[^']+'\)\)/;
    expect(sqlVerifica().match(blocco)?.[0]).toBe(leggi(`${SQL_VPS}/togli-scrivi-testa.sql`).match(blocco)?.[0]);
    const c = await admin.connect();
    await c.query('BEGIN');
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('sdi|ordine-data'))`);
    let finita = false;
    const p = psql(sqlVerifica()).then((r) => ((finita = true), r));
    await new Promise((r) => setTimeout(r, 1500));
    expect(finita).toBe(false);
    await c.query('COMMIT');
    c.release();
    const r = await p;
    expect(r.stato, r.testo).toBe(0);
    expect(r.testo).toMatch(/^KO i documenti di prova non ci sono più$/m);
    expect(r.testo).toMatch(/^OK trigger/m);
  });

  it('blocco tenuto oltre il tempo: il controllo scade e l’esito dice che non lo sa', { timeout: 90_000 }, async () => {
    await scenario();
    const v = vps();
    const c = await admin.connect();
    await c.query('BEGIN');
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('sdi|ordine-data'))`);
    try {
      const r = togli(v, { rotto: 'appeso_togli_scrivi.sql' });
      expect(r.status, r.tutto).toBe(3);
      expect(r.stdout).toContain('lock timeout');
      expect(r.stdout).toContain('non sono riuscito a controllare il database');
      expect(r.stdout).not.toContain('NON risultano tolti');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('il Job non si conclude e non si riesce a eliminarlo: il servizio resta fermo', async () => {
    await scenario();
    const v = vps();
    const r = togli(v, { rotto: 'appeso_togli_scrivi.sql delete_job' });
    expect(r.status, r.tutto).toBe(4);
    expect(r.stdout).toContain('NON riaccendo il servizio');
    expect(r.stdout).toContain(ACCENDI);
    expect(file(v, 'fatti').trim().split('\n')).toEqual(['SCALE 0', 'DELETE-JOB']);
    expect(file(v, 'repliche')).toBe('0\n');
  });

  it('processo ucciso a metà (o VPS riavviato): l’esito dice di controllare le repliche e come riaccendere', async () => {
    await scenario();
    const v = vps();
    const r = togli(v, { rotto: 'kill_togli_scrivi.sql' });
    expect(r.status, r.tutto).toBe(4);
    const dopo = lancia(v, 'togli-prova.sh', { args: ['esito'] });
    expect(dopo.status, dopo.tutto).toBe(4);
    for (const testo of [r.stdout, dopo.stdout]) {
      expect(testo).toContain('interrotto senza esito');
      expect(testo).toContain('k3s kubectl -n platform get deployment fatturazione-core');
      expect(testo).toContain('k3s kubectl -n platform get job fatturazione-migrazione');
      expect(testo).toContain(ACCENDI);
    }
    expect(file(v, 'repliche')).toBe('0\n');
    expect(libero(v)).toBe(true);
  });

  // La prova completa di #211 con documenti creati dal codice del servizio, non inseriti a mano.
  describe('documenti creati dal codice vero', () => {
    async function portale() {
      const finto = clickupProva();
      await salvaStudio();
      const cfg = cfgConListe(AMBIENTE_PROVA, [{ attivita: VISUAL, lista: LISTA }]);
      const fetchFn = (async (url: string) => (url.endsWith('/health') ? Response.json({ details: { chromium: { status: 'up' } } }) : new Response(Buffer.from('%PDF-1.4 finto')))) as unknown as typeof fetch;
      const m = await costruisci({ pool, cfg, clickup: finto, dashboard: { gotenbergFetch: fetchFn, email: creaClienteEmailFinto() } });
      const post = async (url: string) => {
        const r = await m.app.inject({ method: 'POST', url, headers: OWNER, payload: {} });
        expect(r.statusCode, `${url} ${r.body}`).toBe(200);
      };
      const emettiNota = async (ref: string) => {
        const r = await m.app.inject({ method: 'POST', url: `/dashboard/api/documenti/${encodeURIComponent(ref)}/nota-credito`, headers: OWNER, payload: { motivo: MOTIVI_NOTA[0]![0] } });
        expect(r.statusCode, r.body).toBeLessThan(300);
      };
      return { finto, post, emettiNota, chiudi: () => m.app.close() };
    }
    const taskDellaProforma = async () => (await righe(`SELECT clickup_task_id AS t, ref FROM documenti WHERE tipo = 'proforma'`))[0] as { t: string; ref: string };
    const nati = async () => (await righe('SELECT tipo, numero, fonte FROM documenti ORDER BY tipo DESC')).map((x) => `${x.tipo} ${x.numero} ${x.fonte}`);
    async function togliEControlla() {
      expect(await nati()).toEqual(['proforma 1 dashboard', 'fattura 1 dashboard']);
      // Anche con le righe dell'email nello storico (#219) lo script toglie tutto.
      expect((await righe(`SELECT dettaglio->>'invio' AS i FROM storico WHERE dettaglio ? 'invio' ORDER BY id`)).map((x) => x.i)).toEqual(['previsto', 'iniziato', 'inviata']);
      const v = vps();
      const r = togli(v, { args: [String(ANNO), '1', '1'] });
      expect(r.status, r.tutto).toBe(0);
      expect(r.stdout).toContain('ESITO: OK togli-prova');
      expect(await documenti()).toEqual([]);
      expect(await contatori()).toEqual({ fattura: 0, proforma: 0 });
      expect(await righe('SELECT 1 FROM storico')).toEqual([]);
    }

    it('"Crea proforma", Approva e "Inviata SDI" dal portale', async () => {
      const p = await portale();
      await p.post('/dashboard/api/proforme/prova/crea');
      await p.post('/dashboard/api/proforme/prova/approva');
      const { ref } = await taskDellaProforma();
      await p.post(`/dashboard/api/documenti/${encodeURIComponent(ref)}/segna-sdi`);
      await p.chiudi();
      await togliEControlla();
    });

    it('"Crea proforma", Approva, "Inviata SDI" e nota di credito dal portale', async () => {
      const p = await portale();
      await p.post('/dashboard/api/proforme/prova/crea');
      await p.post('/dashboard/api/proforme/prova/approva');
      const { ref } = await taskDellaProforma();
      await p.post(`/dashboard/api/documenti/${encodeURIComponent(ref)}/segna-sdi`);
      const [ft] = await righe(`SELECT ref FROM documenti WHERE tipo = 'fattura'`);
      await p.emettiNota(ft.ref);
      await p.chiudi();
      expect(await documenti()).toEqual(['fattura 1', 'nota_credito 1', 'proforma 1']);
      const [{ t: taskNota }] = await righe(`SELECT clickup_task_id AS t FROM documenti WHERE tipo = 'nota_credito'`);
      const v = vps();
      const r = togli(v, { args: [String(ANNO), '1', '1', '1'] });
      expect(r.status, r.tutto).toBe(0);
      expect(file(v, 'argv')).toContain(`dist/verifica-task.js ${taskNota} ${ANNO} 1 1`);
      expect(await documenti()).toEqual([]);
      expect(await contatori()).toEqual({ fattura: 0, nota_credito: 0, proforma: 0 });
      expect(await righe('SELECT 1 FROM storico')).toEqual([]);
    });

    it('"Crea proforma", Approva e fattura numerata dallo scanner dopo il clic in ClickUp', async () => {
      const p = await portale();
      await p.post('/dashboard/api/proforme/prova/crea');
      await p.post('/dashboard/api/proforme/prova/approva');
      const { t } = await taskDellaProforma();
      await p.finto.impostaCampo(t, 'campo-flag-f', true);
      const cfg = cfgConListe({ ...AMBIENTE_PROVA, FATTURE_SCANNER_ATTIVO: 'true' }, [{ attivita: VISUAL, lista: LISTA }]);
      const log = { info() {}, warn() {}, error() {} };
      const scanner = creaScannerFatture({ pool, api: p.finto, cfg, log, notif: notificheFinte(), contesto: contestoEmissione(cfg, transitoProcesso) });
      expect(await scanner.giro()).toMatchObject({ stato: 'ok', assegnate: 1 });
      await p.chiudi();
      await togliEControlla();
    });
  });

  it.each([
    ['la task esiste ancora', 'TASK presente\nNUMERI liberi\nFINE\n', /esiste ancora in ClickUp/],
    ['ClickUp risponde con un altro errore', 'TASK errore 500\nNUMERI liberi\nFINE\n', /non dà una risposta certa/],
    ['un’altra task porta il numero', `TASK assente\nNUMERO presente proforma 2/${ANNO} task=altra\nFINE\n`, /un'altra task porta questi numeri/],
    ['controllo interrotto', 'TASK assente\nNUMERI liberi\n', /non è arrivato in fondo/],
    ['il pod non risponde', '', /non è arrivato in fondo/],
  ])('%s: non si tocca nulla', async (_, pod, atteso) => {
    await scenario();
    await rifiutato(atteso, {}, pod);
  });

  it.each([
    ['conferma negata', { input: 'no\n' }, /annullato/],
    ['backup fallito', { rotto: 'backup' }, /il backup non è riuscito/],
    ['la transazione fallisce', { rotto: 'job_togli_scrivi.sql' }, /non ho tolto nulla/],
    ['argomenti non validi', { args: ['2026', 'x'] }, /uso:/],
  ] as [string, Parameters<typeof lancia>[2], RegExp][])('%s: nulla tolto e servizio acceso', async (_, o, atteso) => {
    await scenario();
    await rifiutato(atteso, o);
  });

  it('con la 0.2.4 in funzione (il controllo nel pod non c’è): si rifiuta', async () => {
    await scenario();
    const v = vps();
    writeFileSync(join(v.f, 'immagine'), 'fatturazione-core:0.2.4\n');
    const r = lancia(v, 'togli-prova.sh', { args: [String(ANNO), '2', '2'], input: 'TOGLI\n' });
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toContain('il controllo sulla task c\'è dalla 0.2.5');
    expect(await documenti()).toHaveLength(4);
    expect(file(v, 'fatti')).toBe('');
  });

  it('verifica dopo non OK: PARZIALE e il servizio si riaccende', async () => {
    await scenario();
    const v = vps();
    const r = togli(v, { rotto: 'job_togli_verifica.sql' });
    expect(r.status, r.tutto).toBe(3);
    expect(r.stdout).toContain('ESITO: PARZIALE');
    expect(file(v, 'repliche')).toBe('1\n');
  });

  const sqlScrivi = (task: string, nota: { numero: number; task: string } = { numero: 0, task: '' }) =>
    ['togli-scrivi-testa.sql', 'togli-controlli.sql', 'togli-scrivi-coda.sql']
      .map((f) => leggi(`${SQL_VPS}/${f}`))
      .join('')
      .replaceAll('__ANNO__', String(ANNO))
      .replaceAll('__PF__', '2')
      .replaceAll('__FT__', '2')
      .replaceAll('__NC__', String(nota.numero))
      .replaceAll('__TASKNC__', nota.task)
      .replaceAll('__TASK__', task);
  const psql = (sql: string) =>
    new Promise<{ stato: number | null; testo: string }>((ok) => {
      const p = spawn('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'fatturazione', '-d', 'fatturazione', '-v', 'ON_ERROR_STOP=1', '-1', '-f', '-']);
      let testo = '';
      p.stdout.on('data', (x) => (testo += x));
      p.stderr.on('data', (x) => (testo += x));
      p.on('close', (stato) => ok({ stato, testo }));
      p.stdin.end(sql);
    });

  it('concorrenza con riserva_numero: la riserva in corso finisce prima, poi la rimozione si rifiuta', async () => {
    await scenario();
    const c = await admin.connect();
    await c.query('BEGIN');
    await c.query(`SELECT riserva_numero('in-corso', 'proforma', 'dashboard', '901510121735', '{}'::jsonb, 1.00)`);
    let finita = false;
    const p = psql(sqlScrivi('task-prova')).then((r) => ((finita = true), r));
    await new Promise((r) => setTimeout(r, 1500));
    expect(finita).toBe(false);
    await c.query('COMMIT');
    c.release();
    const r = await p;
    expect(r.stato, r.testo).not.toBe(0);
    expect(r.testo).toMatch(/RIFIUTO: .*contatore delle proforme/);
    expect(await documenti()).toEqual(['fattura 1', 'fattura 2', 'proforma 1', 'proforma 2', 'proforma 3']);
  });

  it('dentro la transazione anche la task della nota cambiata viene rifiutata', async () => {
    await conNota();
    const r = await psql(sqlScrivi('task-prova', { numero: 1, task: 'nota-di-prima' }));
    expect(r.testo).toContain('la task della nota di credito è cambiata');
    expect(await documenti()).toHaveLength(5);
    expect((await righe(`SELECT tgenabled FROM pg_trigger WHERE tgname IN ('documenti_no_delete', 'storico_append_only')`)).map((x) => x.tgenabled)).toEqual(['O', 'O']);
  });

  it('dentro la transazione la task cambiata viene rifiutata e i trigger restano accesi', async () => {
    await scenario();
    const r = await psql(sqlScrivi('task-di-prima'));
    expect(r.testo).toContain('la task della proforma è cambiata');
    expect((await righe(`SELECT tgenabled FROM pg_trigger WHERE tgname IN ('documenti_no_delete', 'storico_append_only')`)).map((x) => x.tgenabled)).toEqual(['O', 'O']);
  });
});

describe('tempi-proforme.sh: sola lettura', () => {
  const log = [
    { time: 1798700000000, reqId: 'req-1', req: { method: 'GET', url: '/dashboard/api/proforme/86c0abc123/anteprima' }, msg: 'incoming request' },
    { time: 1798700012000, reqId: 'req-1', res: { statusCode: 200 }, responseTime: 12034.7, msg: 'request completed' },
    { time: 1798700020000, reqId: 'req-2', req: { method: 'GET', url: '/dashboard/api/clienti/segreto-42' }, msg: 'incoming request' },
    { time: 1798700021000, reqId: 'req-2', res: { statusCode: 200 }, responseTime: 999, msg: 'request completed' },
    { time: 1798700030000, evento: 'proforma_tempi', tipo: 'approva', esito: 'ok', memoria: false, ms: 8100, fasi: { letture: 2000, pdf: 3000, 'mario@rossi.example': 1 }, richieste: 9, attesa_ms: 10, clickup_ms: 4000, gotenberg_ms: 2500, brevo_ms: 800, cliente: 'Mario Rossi' },
    { time: 1798700031000, evento: 'proforma_sottotask_singole', singole: { livelli_non_provati: 6 } },
    { time: 1798700032000, evento: 'proforma_livelli', esito: 'provati' },
    { time: 1798700033000, evento: 'altro', nome: 'Mario Rossi', totale: 970 },
  ];
  const prepara = () => {
    const v = vps();
    writeFileSync(join(v.f, 'servizio'), `riga non json\n${log.map((r) => JSON.stringify(r)).join('\n')}\n`);
    return v;
  };

  it('stampa solo orari, durate, conteggi e fasi: mai id, indirizzi, nomi o importi; non cambia nulla', () => {
    const v = prepara();
    const r = lancia(v, 'tempi-proforme.sh');
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('richiesta anteprima: 12034 ms (risposta 200)');
    expect(r.stdout).toContain('approva ok  totale 8100 ms, 9 richieste ClickUp');
    expect(r.stdout).toContain('fasi ms: letture=2000 pdf=3000 ?=1');
    expect(r.stdout).toContain('sottotask rilette una per una: livelli_non_provati=6');
    expect(r.stdout).toContain('prova dei livelli delle sottotask: provati');
    expect(r.stdout).toContain('ESITO: OK tempi-proforme');
    for (const s of ['86c0abc123', 'segreto-42', 'mario', 'Mario', '970', 'req-1', '999 ms']) expect(r.tutto, s).not.toContain(s);
    expect(file(v, 'argv').trim().split('\n')).toEqual(['kubectl -n platform logs deployment/fatturazione-core --since=1440m']);
    expect(file(v, 'fatti')).toBe('');
  });

  it('le righe nuove dicono attese della finestra dei 40 e del 429, totali e per fase; quelle vecchie restano come prima', () => {
    const v = vps();
    const nuova = { time: 1798700040000, evento: 'proforma_tempi', tipo: 'approva', esito: 'ok', memoria: false, ms: 9000, fasi: { task: 5000 }, richieste: 12, attesa_ms: 4100, clickup_ms: 3000, finestra_ms: 4000, attesa_429_ms: 100, n_429: 1, in_finestra: 40, in_finestra_fondo: 3, attese_fasi: { task: { finestra_ms: 4000, attesa_429_ms: 100, n_429: 1 }, 'mario@rossi.example': { finestra_ms: 1 } }, cliente: 'Mario Rossi' };
    writeFileSync(join(v.f, 'servizio'), `${JSON.stringify(log[4])}\n${JSON.stringify(nuova)}\n`);
    const r = lancia(v, 'tempi-proforme.sh');
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('attese: finestra al minuto 4000 ms, 429 100 ms (1 risposte 429); già in finestra all\'inizio: 40 (di fondo 3)');
    expect(r.stdout).toContain('fase task: finestra 4000 ms, 429 100 ms (1)');
    expect(r.stdout.match(/attese:/g)).toHaveLength(1);
    for (const x of ['mario', 'Mario']) expect(r.tutto).not.toContain(x);
  });

  it('senza eventi lo dice; non root o ore non valide: non legge nulla', () => {
    const v = vps();
    writeFileSync(join(v.f, 'servizio'), '');
    expect(lancia(v, 'tempi-proforme.sh', { args: ['2'] }).stdout).toContain('Nessuna anteprima o approvazione');
    const no = lancia(v, 'tempi-proforme.sh', { env: { UTENTE: '1000' } });
    expect(no.status).toBe(1);
    expect(no.stdout).toContain('serve una sessione già aperta come root');
    const male = lancia(prepara(), 'tempi-proforme.sh', { args: ['1; rm'] });
    expect(male.status).toBe(1);
    expect(male.stdout).toContain('ESITO: FERMO tempi-proforme');
  });
});

describe('mac-togli-prova.sh: consegna senza rilascio', () => {
  const ANNO = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric' }).format(new Date()));
  const consegna = (v: Vps) => {
    const m = lanciaMac({ script: 'mac-togli-prova.sh', sporco: '' });
    expect(m.status, m.stdout + m.stderr).toBe(0);
    const comando = m.stdout.split('\n').find((l) => l.startsWith('install -d -m 700 /root/fatturazione'))!.replaceAll('/home/elia', m.casa).replaceAll('/root/fatturazione', v.base);
    return { m, comando };
  };
  const esegui = (v: Vps, comando: string) => spawnSync('bash', ['-c', comando], { encoding: 'utf8', env: v.env });

  it('pacchetto minimo con impronte che tornano; copiato in <base>/togli-prova toglie tutto, senza toccare la copia del rilascio', async () => {
    const pf = await documento('prova|proforma', {}, 'task-prova', { tipo: 'proforma' });
    const ft = await documento(`dashboard|conv:${pf.id}|fattura`, {}, 'task-prova');
    await documento(`dashboard|nc:${ft.id}|nota_credito`, {}, 'task-nota', { tipo: 'nota_credito' as never });
    const v = vps();
    const { m, comando } = consegna(v);
    expect((readdirSync(m.pacchetto, { recursive: true }) as string[]).sort()).toEqual([
      'COMMIT', 'IMPRONTE', 'VERSIONE', 'backup.sh', 'comune.sh', 'k8s', 'k8s/migrazione-job.yaml', 'lib-job.sh', 'sql',
      ...readdirSync(join(REPO, SQL_VPS)).filter((x) => x.startsWith('togli-')).map((x) => `sql/${x}`), 'togli-prova.sh',
    ].sort());
    expect(spawnSync('sha256sum', ['-c', '--quiet', 'IMPRONTE'], { cwd: m.pacchetto }).status).toBe(0);
    expect(readFileSync(join(m.pacchetto, 'VERSIONE'), 'utf8')).toBe('togli-prova\n');
    expect(m.chiamate).not.toMatch(/npm|docker|sudo|push/);
    expect(comando).not.toContain('togli-prova.sh');
    expect(m.stdout).toContain('cd /root && bash /root/fatturazione/togli-prova/togli-prova.sh <anno> <proforma> <fattura> <nota>');

    const prima = readFileSync(join(v.pkg, 'IMPRONTE'), 'utf8');
    const c = esegui(v, comando);
    expect(c.status, c.stdout + c.stderr).toBe(0);
    expect(await righe('SELECT 1 FROM documenti')).toHaveLength(3); // la copia non toglie nulla
    writeFileSync(join(v.f, 'immagine'), 'fatturazione-core:0.2.9\n');
    writeFileSync(join(v.f, 'pod'), 'TASK assente\nNUMERI liberi\nFINE\n');
    const r = lancia({ ...v, pkg: join(v.base, 'togli-prova') }, 'togli-prova.sh', { args: [String(ANNO), '1', '1', '1'], input: 'TOGLI\n' });
    expect(r.status, r.tutto).toBe(0);
    expect(r.stdout).toContain('ESITO: OK togli-prova');
    expect(await righe('SELECT 1 FROM documenti')).toEqual([]);
    expect(readFileSync(join(v.base, 'stato/togli-prova/togli-prova.esito'), 'utf8')).toContain('ESITO: OK');
    expect(readFileSync(join(v.base, '0.2.9/IMPRONTE'), 'utf8')).toBe(prima);
  });

  it('un file alterato viene rifiutato, sia dal comando di copia sia dallo script', () => {
    const v = vps();
    const { m, comando } = consegna(v);
    writeFileSync(join(m.pacchetto, 'sql/togli-verifica.sql'), 'SELECT 1;\n');
    expect(esegui(v, comando).status).not.toBe(0);
    const r = lancia({ ...v, pkg: join(v.base, 'togli-prova') }, 'togli-prova.sh', { args: [String(ANNO), '1'] });
    expect(r.status, r.tutto).toBe(1);
    expect(r.stdout).toContain('le impronte del pacchetto non tornano');
    expect(file(v, 'argv')).toBe('');
  });

  it('modifiche non committate nei file del pacchetto: si ferma e non carica nulla', () => {
    const r = lanciaMac({ script: 'mac-togli-prova.sh', sporco: ' M scripts/rilascio/vps/togli-prova.sh\\n' });
    expect(r.status, r.stdout + r.stderr).toBe(1);
    expect(r.stdout).toContain('modifiche non committate');
    expect(existsSync(r.pacchetto)).toBe(false);
  });
});

describe('verifica-task (nel pod)', () => {
  const LISTE = { fattura: 'L', proforma: 'L' };
  const api = (o: { errore?: unknown; numeri?: { tipo: string; anno: number; numero: number }[]; listaRotta?: boolean }) =>
    ({
      campiLista: async () => {
        if (o.listaRotta) throw new ErroreClickUp(401, 'no');
        return [];
      },
      leggiTask: async () => {
        if (o.errore) throw o.errore;
        return {};
      },
      elencaTask: async () => [{ id: 't1', numeri: o.numeri ?? [] }],
    }) as unknown as ClickUpApi;
  const p = { taskId: 't', anno: 2026, proforma: 5, fattura: 3 };

  it('solo un 404 vale come assente', async () => {
    expect(await verificaTask(api({ errore: new ErroreClickUp(404, 'x') }), LISTE, p)).toEqual(['TASK assente', 'NUMERI liberi']);
    expect((await verificaTask(api({ errore: new ErroreClickUp(401, 'x') }), LISTE, p))[0]).toBe('TASK errore 401');
    expect((await verificaTask(api({ errore: new Error('rete') }), LISTE, p))[0]).toBe('TASK errore 0');
    expect((await verificaTask(api({}), LISTE, p))[0]).toBe('TASK presente');
  });
  it('numeri uguali o successivi ancora in ClickUp', async () => {
    const r = await verificaTask(api({ errore: new ErroreClickUp(404, 'x'), numeri: [{ tipo: 'proforma', anno: 2026, numero: 4 }, { tipo: 'fattura', anno: 2026, numero: 3 }, { tipo: 'proforma', anno: 2025, numero: 9 }] }), LISTE, p);
    expect(r).toEqual(['TASK assente', 'NUMERO presente fattura 3/2026 task=t1']);
  });
  it('se le liste non rispondono non si conclude nulla', async () => {
    await expect(verificaTask(api({ listaRotta: true }), LISTE, p)).rejects.toThrow();
  });
  it('argomenti', () => {
    expect(leggiArgomentiTask(['ab1', '2026', '18', '0'])).toEqual({ taskId: 'ab1', anno: 2026, proforma: 18, fattura: 0 });
    for (const a of [[], ['a;b', '2026', '1', '0'], ['a', '26', '1', '0'], ['a', '2026', '0', '0'], ['a', '2026', '1']]) expect(leggiArgomentiTask(a)).toBeUndefined();
  });
});

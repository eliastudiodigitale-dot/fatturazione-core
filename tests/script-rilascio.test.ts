// Rilascio 0.2.4: controlli su manifest, script di rilascio e guida. Nessuno script di rilascio viene lanciato e nulla esce dal computer:
// si controlla la sintassi (bash -n), si provano in locale i pezzi puri (awk, funzioni di verifica con un kubectl finto) e si carica la ConfigMap con caricaConfig.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { caricaConfig } from '../src/config.js';

const leggi = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const senzaCommenti = (t: string) => t.split('\n').filter((r) => !/^\s*#/.test(r)).join('\n');
const sintassi = (testo: string) => spawnSync('bash', ['-n'], { input: testo, encoding: 'utf8' });

const DIR = mkdtempSync(join(tmpdir(), 'rilascio-'));
afterAll(() => rmSync(DIR, { recursive: true, force: true }));

const SCRIPT = readdirSync(new URL('../scripts/rilascio/', import.meta.url)).filter((f) => f.endsWith('.sh'));
const LIB = leggi('scripts/rilascio/lib-remoto.sh');
const PREAMBOLO = /<<'PREAMBOLO'\n([\s\S]*?)\nPREAMBOLO\n/.exec(LIB)![1]!;
const SU_LIBRERIA = SCRIPT.filter((f) => f !== 'lib-remoto.sh' && leggi(`scripts/rilascio/${f}`).includes('source scripts/rilascio/lib-remoto.sh'));
const corpiRemoti = (t: string) => [...t.matchAll(/cat >> "\$CORPO" <<'EOF'\n([\s\S]*?)\nEOF\n/g)].map((m) => m[1]!);

describe('scripts/rilascio', () => {
  it.each(SCRIPT)('%s: sintassi valida', (f) => {
    const r = sintassi(leggi(`scripts/rilascio/${f}`));
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  it('gli script sulla libreria comune ci sono tutti', () => {
    for (const f of ['rilascia.sh', 'confronta-config.sh', 'backup-fresco.sh', 'offsite.sh', 'migra.sh', 'riallinea.sh', 'verifica.sh', 'log-backup.sh', 'documenti.sh', 'annulla.sh', 'correggi-config.sh']) {
      expect(SU_LIBRERIA).toContain(f);
    }
    for (const n of ['006', '007', '008', '010', '012']) expect(SU_LIBRERIA).toEqual(expect.arrayContaining([`verifica-${n}.sh`, `rollback-${n}.sh`]));
  });

  it.each(SU_LIBRERIA)('%s: lo script che gira sul VPS è sintatticamente valido e usa solo "sudo k3s kubectl"', (f) => {
    const testo = leggi(`scripts/rilascio/${f}`);
    const corpi = corpiRemoti(testo);
    expect(corpi.length).toBeGreaterThan(0);
    const r = sintassi([PREAMBOLO, ...corpi].join('\n'));
    expect(r.stderr).toBe('');
    const attivo = senzaCommenti(testo);
    expect(attivo).not.toMatch(/sudo -n\b/);
    expect(attivo).not.toMatch(/bash -s\b/);
    // nessun kubectl "nudo" a inizio comando: sul VPS solo $K o sudo k3s kubectl
    expect(senzaCommenti(corpi.join('\n'))).not.toMatch(/(^\s*|\$\(|[;&|]\s*)kubectl\s/m);
  });

  it('il preambolo remoto chiede sudo, usa k3s e cancella i file temporanei', () => {
    expect(PREAMBOLO).toContain('set -euo pipefail');
    expect(PREAMBOLO).toContain('umask 077');
    expect(PREAMBOLO).toContain('K="sudo k3s kubectl"');
    expect(PREAMBOLO).toMatch(/trap '.*rm -rf "\$D" "\$0"' EXIT/);
    expect(LIB).toContain('ssh -t "$VPS"');
  });

  it('verifica_sql vale solo con Job riuscito, almeno un OK e nessun KO', () => {
    const funzioni = PREAMBOLO.slice(PREAMBOLO.indexOf('ignoto()'));
    writeFileSync(join(DIR, 'job.yaml'), 'file: DA_IMPOSTARE.sql\n');
    const prova = (log: string, riuscito: string) =>
      spawnSync('bash', ['-c', `set -euo pipefail
D='${DIR}'; LOG=""
finto() { case "$*" in *" logs "*) printf '%s\\n' "$LOG_FINTO";; *"{.status.succeeded}"*) printf '%s' "$RIUSCITO";; *Failed*) echo True;; esac; }
K=finto
${funzioni}
verifica_sql v.sql >/dev/null`], { env: { ...process.env, LOG_FINTO: log, RIUSCITO: riuscito } }).status;
    expect(prova('OK tabella', '1')).toBe(0);
    expect(prova('OK uno\nKO due', '1')).not.toBe(0);
    expect(prova('niente', '1')).not.toBe(0);
    expect(prova('OK tabella', '')).not.toBe(0);
  });

  /** Corpo remoto vero (di default quello di migra.sh) sopra le funzioni del preambolo, con un kubectl finto. `guasto` = la chiamata che dà errore. */
  const migrazione = (stato: { attivi?: string; riuscito?: string; fallito?: string; guasto?: string }, corpo = corpiRemoti(leggi('scripts/rilascio/migra.sh'))[0]!) => {
    writeFileSync(join(DIR, 'job.yaml'), 'file: DA_IMPOSTARE.sql\n');
    return spawnSync('bash', ['-c', `set -euo pipefail
D='${DIR}'; LOG=""; F=005_x.sql
rotto() { [ "$GUASTO" != "$1" ]; }
finto() { case "$*" in
  *"{.status.active}"*) rotto attivi || return 1; printf '%s' "$ATTIVI";;
  *"{.status.succeeded}"*) rotto stato || return 1; printf '%s' "$RIUSCITO";;
  *Failed*) rotto condizione || return 1; printf '%s' "$FALLITO";;
  *" logs "*) rotto log || return 1;;
  *"delete job"*) echo CANCELLATO;;
  *"apply -f $D/job-"*) rotto avvio || return 1; echo LANCIATO;;
  *" wait "*) return 1;;
esac; }
K=finto
${PREAMBOLO.slice(PREAMBOLO.indexOf('ignoto()'))}
${corpo}`], { encoding: 'utf8', env: { ...process.env, ATTIVI: stato.attivi ?? '', RIUSCITO: stato.riuscito ?? '', FALLITO: stato.fallito ?? '', GUASTO: stato.guasto ?? '' } });
  };

  it('migrazione: OK solo se il Job è riuscito, FALLITA solo se il Job è fallito davvero', () => {
    const ok = migrazione({ riuscito: '1' });
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('ESITO: OK 005_x.sql');
    const ko = migrazione({ fallito: 'True' });
    expect(ko.status).toBe(1);
    expect(ko.stdout).toContain('ESITO: FALLITA 005_x.sql');
    expect(ko.stdout).not.toContain('SCONOSCIUTO');
  });

  it.each([
    ['Job non concluso', {}],
    ['stato illeggibile', { guasto: 'stato' }],
    ['condizione illeggibile', { guasto: 'condizione' }],
    ['avvio in errore', { guasto: 'avvio' }],
  ])('migrazione, %s: ESITO SCONOSCIUTO, uscita 4, mai FALLITA', (_, stato) => {
    const r = migrazione(stato);
    expect(r.status, r.stderr).toBe(4);
    expect(r.stdout).toContain('ESITO: SCONOSCIUTO');
    expect(r.stdout).toContain('NON rilanciare la migrazione');
    expect(r.stdout).toContain('scripts/rilascio/verifica-NNN.sh');
    expect(r.stdout).not.toMatch(/FALLIT|ESITO: OK|non è cambiato|non ho cambiato/i);
  });

  it('con un Job di migrazione ancora in corso, o se non si sa, non lo si cancella e non si lancia nulla', () => {
    for (const stato of [{ attivi: '1' }, { guasto: 'attivi' }]) {
      const r = migrazione(stato);
      expect(r.status, JSON.stringify(stato)).toBe(4);
      expect(r.stdout).toContain('ESITO: SCONOSCIUTO');
      expect(r.stdout).not.toMatch(/CANCELLATO|LANCIATO|FALLIT/);
    }
  });

  it('verifica: log illeggibile con Job riuscito è SCONOSCIUTO, non "KO non applicata"', () => {
    const r = migrazione({ riuscito: '1', guasto: 'log' }, corpiRemoti(leggi('scripts/rilascio/verifica-007.sh'))[0]!);
    expect(r.status, r.stderr).toBe(4);
    expect(r.stdout).toContain('ESITO: SCONOSCIUTO');
    expect(r.stdout).not.toContain('ESITO: KO');
  });

  const RILASCIA = leggi('scripts/rilascio/rilascia.sh');
  const PROTETTA = corpiRemoti(RILASCIA).find((c) => c.startsWith('protetta()'))!;
  const nome = (v: string) => `docker.io/library/fatturazione-core:${v}`;
  const crictl = (versioni: string[], nonProtette: string[]) =>
    JSON.stringify({ images: versioni.map((v) => ({ repoTags: [nome(v)], pinned: !nonProtette.includes(v) })) });
  // sudo finto: solo i comandi k3s sulle immagini
  const SUDO = `sleep() { :; }
sudo() { case "$*" in
  *"images ls -q"*) for v in $PRESENTI; do echo "docker.io/library/fatturazione-core:$v"; done;;
  *"crictl images -o json"*) printf '%s' "$CRICTL";;
  *"images label"*) echo "ETICHETTA $*"; [ "$ETICHETTA_ROTTA" != 1 ];;
  *"images import"*) cat >/dev/null;;
  *) return 9;;
esac; }`;
  const riga = (msg: string, motivo?: string) => JSON.stringify({ level: 40, ...(motivo ? { motivo } : {}), msg });
  const BLOCCATA = (motivo: string) => riga('modalità bloccata', motivo);

  type Stato = {
    attivi?: string;
    log?: string;
    logRotto?: string;
    presenti?: string[];
    nonProtette?: string[];
    inUso?: string;
    rollout?: 'ok' | 'ko';
    servizio?: string;
    tag?: string;
    senzaToken?: boolean;
    pronto?: 'ko';
  };
  /** Corpo remoto vero di "applica" sopra le funzioni del preambolo: immagini, Secret, Job e servizio finti. */
  const applica = (stato: Stato = {}) => {
    const casa = mkdtempSync(join(DIR, 'applica-'));
    const d = mkdtempSync(join(DIR, 'applica-d-'));
    mkdirSync(join(casa, 'rilascio-fatturazione'));
    const tag = stato.tag ?? '0.2.2';
    writeFileSync(join(casa, `rilascio-fatturazione/${tag}.commit`), 'abc\n');
    writeFileSync(join(d, 'job.yaml'), 'file: DA_IMPOSTARE.sql\n');
    const corpo = corpiRemoti(RILASCIA).find((c) => c.includes('APPLICATI=0'))!;
    const presenti = stato.presenti ?? ['0.2.2', '0.2.0'];
    return spawnSync('bash', ['-c', `set -euo pipefail
HOME='${casa}'; D='${d}'; LOG=""; TAG=${tag}; COMMIT=abc; FASE=applica
${SUDO}
finto() { case "$*" in
  *"get secret"*) [ "$SENZA_CLICKUP" = 1 ] || echo CLICKUP_TOKEN; printf '%s\\n' N8N_TOKEN DASHBOARD_TOKEN OWNER_TOKEN KEYCLOAK_CLIENT_SECRET DASHBOARD_SESSION_SECRET cifratura PG_DB PG_USER PG_PASS APP_PG_USER APP_PG_PASS;;
  *"{.status.active}"*) printf '%s' "$ATTIVI";;
  *"{.status.succeeded}"*) printf 1;;
  *"logs job/"*) [ "$LOG_ROTTO" != 1 ] || return 1; printf '%s\\n' "$LOG_FINTO";;
  *"logs deployment/"*) printf '%s\\n' "$SERVIZIO";;
  *"get deployment"*"-o yaml"*) printf '    last-applied: {"image":"fatturazione-core:9.9.9"}\\n      - image: %s\\n' "$IN_USO_FINTA";;
  *"{.spec.replicas}"*) printf 1;;
  *"get deployment"*) printf '%s' "$IN_USO_FINTA";;
  *"apply -f $D/app.yaml"*) echo MANIFEST-APPLICATI;;
  *"rollout status"*) [ "$ROLLOUT" = ok ];;
  *"get --raw"*readyz*) [ "$PRONTO" != ko ];;
esac; }
K=finto
${PREAMBOLO.slice(PREAMBOLO.indexOf('ignoto()'))}
${PROTETTA}
${corpo}`, join(casa, 'finto-remoto')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ATTIVI: stato.attivi ?? '',
        LOG_FINTO: stato.log ?? 'OK x\nstorico=0',
        LOG_ROTTO: stato.logRotto ?? '',
        PRESENTI: presenti.join(' '),
        CRICTL: crictl(presenti, stato.nonProtette ?? []),
        ETICHETTA_ROTTA: '',
        IN_USO_FINTA: stato.inUso ?? 'fatturazione-core:0.2.0',
        ROLLOUT: stato.rollout ?? 'ok',
        SERVIZIO: stato.servizio ?? '',
        SENZA_CLICKUP: stato.senzaToken ? '1' : '',
        PRONTO: stato.pronto ?? '',
      },
    });
  };

  it.each([
    ['ci sono righe importate', 'OK x\nstorico=3', /nel database ci sono 3 righe importate/],
    ['il controllo non riesce', 'OK x', /non sono riuscito a controllare/],
  ])('ritorno, se %s: non si propone l’immagine precedente e si dice come fermare il servizio', (_, log, atteso) => {
    const r = applica({ rollout: 'ko', log, servizio: '' });
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toMatch(atteso);
    expect(r.stdout).not.toMatch(/set image/);
    expect(r.stdout).toContain('scale deployment/fatturazione-core --replicas=0');
    expect(r.stdout).toContain('webhook di Stripe e GoCardless');
    expect(r.stdout).toContain('--replicas=1');
    // il comando di riaccensione controlla anche /readyz: il rollout riesce anche a numerazione ferma (#210)
    const riaccendi = r.stdout.split('\n').find((l) => l.includes('--replicas=1'))!;
    expect(riaccendi).toMatch(/rollout status [^']*until k3s kubectl [^']*\/proxy\/readyz [^']*NON PRONTO/);
  });

  it('ritorno, se la versione di prima è la 0.2.3: solo l’immagine, anche con righe importate, senza fermare né contare', () => {
    const r = applica({ rollout: 'ko', log: 'OK x\nstorico=3', servizio: '', inUso: 'fatturazione-core:0.2.3', presenti: ['0.2.4', '0.2.3'], tag: '0.2.4' });
    expect(r.status, r.stdout + r.stderr).toBe(20);
    expect(r.stdout).toContain('set image deployment/fatturazione-core app=fatturazione-core:0.2.3 && ');
    expect(r.stdout).not.toMatch(/--replicas|conta-storico|righe importate|NON TORNARE/);
  });

  it('conta-storico.sh: sola lettura', () => {
    const sql = leggi('scripts/rilascio/conta-storico.sql');
    expect(sql).toContain('SET TRANSACTION READ ONLY');
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/);
  });

  it('applica riuscita: verifiche, manifest, pronto', () => {
    const r = applica();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain('MANIFEST-APPLICATI');
    expect(r.stdout).toContain('ESITO: OK applica 0.2.2');
  });

  it('CLICKUP_TOKEN tolto dal Secret (#210): si prosegue solo se è salvato nel portale', () => {
    const si = applica({ senzaToken: true });
    expect(si.status, si.stdout + si.stderr).toBe(0);
    expect(si.stdout).toContain('controllo che sia salvata nel portale');
    expect(si.stdout).toContain('ESITO: OK applica 0.2.2');
    const no = applica({ senzaToken: true, log: 'KO Chiave API ClickUp salvata nel portale' });
    expect(no.status, no.stdout + no.stderr).not.toBe(0);
    expect(no.stdout).toContain('MANCA CLICKUP_TOKEN');
    expect(no.stdout).not.toContain('MANIFEST-APPLICATI');
    expect(applica().stdout).not.toContain('salvata nel portale');
  });

  it('se la versione di prima non parte senza CLICKUP_TOKEN e sul server non c’è, il ritorno avvisa di ripristinare prima il Secret', () => {
    const r = applica({ rollout: 'ko', servizio: '', senzaToken: true, inUso: 'fatturazione-core:0.2.4', presenti: ['0.2.5', '0.2.4'], tag: '0.2.5' });
    expect(r.stdout).toContain('non parte senza CLICKUP_TOKEN nel Secret');
    expect(r.stdout).toContain('togli-chiavi-server.sh ripristina');
  });

  it('rollout riuscito ma numerazione ferma (#210): si attende /readyz e il rilascio non risulta riuscito', () => {
    const r = applica({ pronto: 'ko', servizio: BLOCCATA('FORZA_BLOCCO') });
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toContain('FERMO PER FORZA_BLOCCO');
    expect(r.stdout).not.toContain('ESITO: OK applica');
  });

  it('correggi-config.sh e aggiorna-chiave.sh attendono /readyz fino a 300 s prima di dare un esito', () => {
    for (const f of ['scripts/rilascio/correggi-config.sh', 'scripts/vps/aggiorna-chiave.sh']) {
      const t = leggi(f);
      expect(t, f).toMatch(/for \(\(i = 0; i < 60; i\+\+\)\); do[\s\S]*?readyz[\s\S]*?sleep 5\n\s*done/);
    }
    expect(leggi('scripts/rilascio/correggi-config.sh')).toContain('[ "$PRONTO" = 1 ] || exit 1\nEOF');
  });

  it.each([
    ['nuova non protetta', { nonProtette: ['0.2.2'] }, /0\.2\.2 non è protetta\. Rifai la fase prepara/],
    ['in funzione non protetta', { nonProtette: ['0.2.0'] }, /0\.2\.0 non è protetta[\s\S]*images label docker\.io\/library\/fatturazione-core:0\.2\.0 io\.cri-containerd\.pinned=pinned/],
    ['in funzione assente', { presenti: ['0.2.2'] }, /0\.2\.0 non presente in k3s/],
  ] as [string, Stato, RegExp][])('immagine %s: STOP prima dei manifest', (_, stato, atteso) => {
    const r = applica(stato);
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toMatch(atteso);
    expect(r.stdout).toContain('Non ho cambiato il servizio');
    expect(r.stdout).not.toMatch(/MANIFEST-APPLICATI|set image/);
  });

  it('fermo per la numerazione: comando di riallineo per ogni coppia e nessun ritorno', () => {
    const r = applica({ rollout: 'ko', servizio: BLOCCATA('contatore 2026|fattura = 9 < massimo trovato 12; contatore 2026|nota_credito = 0 < massimo trovato 3') });
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toContain('FERMO PER LA NUMERAZIONE');
    const cartella = 'cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio';
    expect(r.stdout).toContain(`${cartella}/riallinea.sh 2026 fattura 12\n`);
    expect(r.stdout).toContain(`${cartella}/riallinea.sh 2026 nota_credito 3\n`);
    expect(r.stdout).toContain(`${cartella}/verifica.sh`);
    expect(r.stdout).not.toMatch(/set image|IL RILASCIO NON È RIUSCITO/);
  });

  it.each([
    ['controllo dei contatori fallito', riga('controllo contatori fallito: resto bloccato'), 'IL CONTROLLO DEI CONTATORI NON RIESCE'],
    ['FORZA_BLOCCO', BLOCCATA('FORZA_BLOCCO'), 'FERMO PER FORZA_BLOCCO'],
    ['campo di ClickUp sparito', BLOCCATA('lista 1: campi della numerazione non trovati in ClickUp (Anno): controllare gli id; contatore 2026|fattura = 9 < massimo trovato 12'), 'un campo della numerazione configurato'],
    ['altro motivo', BLOCCATA('ClickUp non configurato'), 'SERVIZIO BLOCCATO per un altro motivo'],
  ])('fermo, %s: né riallineo né ritorno', (_, servizio, atteso) => {
    const r = applica({ rollout: 'ko', servizio });
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toContain(atteso);
    expect(r.stdout).not.toMatch(/riallinea\.sh|set image/);
  });

  it.each([
    ['il servizio non parte', 'Error: avvio'],
    ['il blocco si è sciolto e il guasto è un altro', `${BLOCCATA('FORZA_BLOCCO')}\n${riga('controllo contatori superato: servizio sbloccato')}`],
  ])('ritorno, se %s: solo l’immagine precedente, presa dal salvataggio', (_, servizio) => {
    const r = applica({ rollout: 'ko', servizio });
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toContain("set image deployment/fatturazione-core app=fatturazione-core:0.2.0'");
    expect(r.stdout).not.toMatch(/9\.9\.9|rollback|delete ingress|riallinea/);
    // ordine: log, fermo, conteggio a servizio fermo, immagine, riaccensione
    const passi = ['logs deployment/fatturazione-core', '--replicas=0', 'scripts/rilascio/conta-storico.sh', 'set image', '--replicas=1', 'rollout status'].map((x) => r.stdout.lastIndexOf(x));
    expect(passi.every((p) => p >= 0)).toBe(true);
    expect(passi).toEqual([...passi].sort((a, b) => a - b));
  });

  /** Corpo remoto vero di "prepara": import, protezione e marcatore. */
  it.each([
    ['protetta', {}, true],
    ['etichetta rifiutata', { ETICHETTA_ROTTA: '1' }, false],
    ['protezione che non risulta', { nonProtette: true }, false],
  ] as [string, { ETICHETTA_ROTTA?: string; nonProtette?: boolean }, boolean][])('prepara, %s: il marcatore si scrive solo con l’immagine protetta', (_, stato, scritto) => {
    const casa = mkdtempSync(join(DIR, 'prepara-'));
    const corpo = corpiRemoti(RILASCIA).find((c) => c.includes('images import'))!;
    const v = '0.99.7'; // il corpo cancella l'archivio in /tmp: una versione che non esiste
    const r = spawnSync('bash', ['-c', `set -euo pipefail
HOME='${casa}'; D='${casa}'; TAG=${v}; COMMIT=abc; FASE=prepara
gunzip() { :; }
${SUDO}
${PROTETTA}
${corpo}`], { encoding: 'utf8', env: { ...process.env, PRESENTI: v, CRICTL: crictl([v], stato.nonProtette ? [v] : []), ETICHETTA_ROTTA: stato.ETICHETTA_ROTTA ?? '' } });
    expect(r.status, r.stdout + r.stderr).toBe(scritto ? 0 : 1);
    expect(r.stdout).toContain(`ETICHETTA k3s ctr -n k8s.io images label docker.io/library/fatturazione-core:${v} io.cri-containerd.pinned=pinned`);
    expect(existsSync(join(casa, `rilascio-fatturazione/${v}.commit`))).toBe(scritto);
  });

  /** rilascia.sh intero, in una cartella di prova, con git, npm, docker, ssh e scp finti: nulla esce dal computer. */
  const fasi = (fase: 'prepara' | 'invia', stato: { etichetta?: string; invioRotto?: boolean; senzaImmagine?: boolean } = {}) => {
    const radice = mkdtempSync(join(DIR, 'fasi-'));
    for (const d of ['scripts/rilascio', 'k8s', 'src', 'bin']) mkdirSync(join(radice, d), { recursive: true });
    for (const f of ['scripts/rilascio/rilascia.sh', 'scripts/rilascio/lib-remoto.sh', 'k8s/app.yaml', 'k8s/networkpolicy.yaml', 'src/config-store.ts', 'package.json']) writeFileSync(join(radice, f), leggi(f));
    const chiamate = join(radice, 'chiamate');
    writeFileSync(chiamate, '');
    const finto = (nome: string, corpo: string) => writeFileSync(join(radice, 'bin', nome), `#!/usr/bin/env bash\n${corpo}\n`, { mode: 0o755 });
    finto('git', `case "$1 $2" in
  "fetch -q" | "diff --quiet") exit 0;;
  "rev-parse HEAD" | "rev-parse origin/main") echo abc123;;
  "archive HEAD") tar -c -C '${radice}' k8s src package.json;;
  *) exit 9;;
esac`);
    finto('npm', `echo "npm $*" >> '${chiamate}'`);
    finto('docker', `case "$1" in
  image) [ -z "$SENZA_IMMAGINE" ] || exit 1; printf '%s\\n' "$ETICHETTA";;
  save) echo "docker save" >> '${chiamate}'; echo immagine;;
  *) echo "docker $*" >> '${chiamate}';;
esac`);
    finto('ssh', `echo "ssh $*" >> '${chiamate}'
case "$*" in
  *mktemp*) echo /tmp/finto;;
  *"cat >"*) cat >/dev/null; [ -z "$INVIO_ROTTO" ] || exit 1;;
esac`);
    // "scp -q <corpo> <destinazione>": il corpo remoto resta qui, per guardarlo.
    const corpo = join(radice, 'corpo-remoto');
    writeFileSync(corpo, '');
    finto('scp', `cat "$2" >> '${corpo}'`);
    const r = spawnSync('bash', [join(radice, 'scripts/rilascio/rilascia.sh'), '0.2.4', fase], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${join(radice, 'bin')}:${process.env.PATH}`, TMPDIR: radice, ETICHETTA: stato.etichetta ?? 'abc123 amd64', INVIO_ROTTO: stato.invioRotto ? '1' : '', SENZA_IMMAGINE: stato.senzaImmagine ? '1' : '' },
    });
    return { ...r, chiamate: readFileSync(chiamate, 'utf8'), corpo: readFileSync(corpo, 'utf8') };
  };
  const RIPRENDI = 'cd /Users/elia/offline/REPO-locali/fatturazione-core && scripts/rilascio/rilascia.sh 0.2.4 invia';

  it('prepara: si collega prima dei test e mette il commit nell’etichetta dell’immagine', () => {
    const r = fasi('prepara');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.chiamate.indexOf('AddKeysToAgent=1h')).toBeGreaterThanOrEqual(0);
    expect(r.chiamate.indexOf('AddKeysToAgent=1h')).toBeLessThan(r.chiamate.indexOf('npm ci'));
    expect(r.chiamate).toMatch(/docker build .*--label fatturazione\.commit=abc123/);
    expect(r.stdout).not.toContain(RIPRENDI);
  });

  it('prepara con l’invio che cade: stampa il comando per riprendere', () => {
    const r = fasi('prepara', { invioRotto: true });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain(RIPRENDI);
  });

  it('invia: rimanda l’immagine di questo commit senza test né build', () => {
    const r = fasi('invia');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.chiamate).toContain('docker save');
    // La riga d'esito remota dice la fase davvero lanciata, che deve arrivare al corpo remoto (dove vale set -u).
    expect(r.corpo).toContain('TAG=0.2.4 COMMIT=abc123 FASE=invia\n');
    expect(r.corpo).toContain('echo "ESITO: OK $FASE $TAG (commit');
    expect(fasi('prepara').corpo).toContain('TAG=0.2.4 COMMIT=abc123 FASE=prepara\n');
    expect(r.chiamate).not.toMatch(/npm |docker build/);
    expect(fasi('invia', { invioRotto: true }).stdout).toContain(RIPRENDI);
  });

  it.each([
    ['di un altro commit', { etichetta: 'def456 amd64' }],
    ['senza etichetta', { etichetta: ' amd64' }],
    ['per un’altra architettura', { etichetta: 'abc123 arm64' }],
    ['assente', { senzaImmagine: true }],
  ])('invia, immagine %s: si ferma senza inviare', (_, stato) => {
    const r = fasi('invia', stato);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^STOP:.*prepara/m);
    expect(r.chiamate).not.toMatch(/docker save|ssh /);
  });

  it('il controllo 7 di verifica-007 (attività accese o spente) non ferma il rilascio; gli altri restano', () => {
    const filtro = /sed '(\/UNION ALL SELECT 7,[^']*)'/.exec(RILASCIA)![1]!;
    const sql = spawnSync('sed', [filtro], { input: leggi('scripts/rilascio/verifica-007.sql'), encoding: 'utf8' }).stdout;
    expect(sql).not.toContain('heyciar archiviato');
    for (const n of [1, 2, 3, 4, 5, 6, 8, 9, 10]) expect(sql).toMatch(new RegExp(`SELECT ${n}, '`));
    expect(sql).toMatch(/= ARRAY\['clickup_task_id'[^\n]*\n {2}UNION ALL SELECT 8,/);
    expect(sql).toContain("SELECT CASE WHEN ok THEN 'OK '");
  });

  it.each([
    ['Job di migrazione ancora in corso', { attivi: '1' }],
    ['log illeggibile con Job riuscito', { logRotto: '1' }],
  ])('applica, %s: SCONOSCIUTO senza alcun consiglio di ritorno', (_, stato) => {
    const r = applica(stato);
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toContain('ESITO: SCONOSCIUTO');
    expect(r.stdout).toContain('Non ho cambiato il servizio');
    expect(r.stdout).toContain('get pods -l job-name=fatturazione-migrazione');
    expect(r.stdout).not.toMatch(/rollback-007|backup-fresco|set image|MANIFEST-APPLICATI/);
  });

  it('applica, verifica fallita davvero: il servizio non è cambiato, nulla da annullare', () => {
    const r = applica({ log: 'KO x' });
    expect(r.status, r.stderr).toBe(20);
    expect(r.stdout).toContain('non c\'è nulla da annullare');
    expect(r.stdout).not.toMatch(/SCONOSCIUTO|rollback|set image|MANIFEST-APPLICATI/);
  });

  it('se cade il collegamento ssh il Mac dice SCONOSCIUTO e conserva il codice di uscita; con gli altri esiti non aggiunge nulla', () => {
    // ssh e scp finti nel PATH: nulla esce dal computer
    const bin = mkdtempSync(join(DIR, 'ssh-'));
    writeFileSync(join(bin, 'ssh'), '#!/bin/sh\ncase "$*" in *mktemp*) echo /tmp/finto;; *bash*) exit "$ESITO_SSH";; esac\n', { mode: 0o755 });
    writeFileSync(join(bin, 'scp'), '#!/bin/sh\n', { mode: 0o755 });
    const lancia = (esito: string) =>
      spawnSync('bash', ['-c', `set -euo pipefail\n${LIB}\nCORPO=$(mktemp)\nlancia_remoto\necho DOPO`], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ESITO_SSH: esito, TMPDIR: DIR } });
    expect(lancia('0')).toMatchObject({ status: 0, stdout: 'DOPO\n' });
    for (const esito of ['1', '4', '20']) expect(lancia(esito)).toMatchObject({ status: Number(esito), stdout: '' });
    const caduto = lancia('255');
    expect(caduto.status).toBe(255);
    expect(caduto.stdout).toContain('ESITO: SCONOSCIUTO');
    expect(caduto.stdout).toContain('NON rilanciarlo');
    expect(caduto.stdout).not.toContain('DOPO');
  });

  it('confronta-config stampa solo i nomi, mai i valori', () => {
    const programma = /awk -F '\\t' '\n([\s\S]*?)' "\$D\/cluster"/.exec(leggi('scripts/rilascio/confronta-config.sh'))![1]!;
    writeFileSync(join(DIR, 'cluster'), 'A\t"segreto-uno"\nB\t"uguale"\nSOLO_C\t"tre"\n');
    writeFileSync(join(DIR, 'repo'), 'A\t"segreto-due"\nB\t"uguale"\nSOLO_R\t"quattro"\n');
    const r = spawnSync('awk', ['-F', '\t', programma, join(DIR, 'cluster'), join(DIR, 'repo')], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split('\n').sort()).toEqual(['solo nel cluster: SOLO_C', 'solo nel repo: SOLO_R', 'valore diverso: A', 'voci uguali: 1']);
    expect(r.stdout).not.toMatch(/segreto|quattro|tre"/);
  });

  it('rilascia.sh: le fasi, solo il commit di origin/main, verifiche prima di applicare, nessun ritorno automatico', () => {
    const t = leggi('scripts/rilascio/rilascia.sh');
    const attivo = senzaCommenti(t);
    expect(attivo).toContain('^(prepara|invia|controlla|applica)$');
    expect(attivo).toContain('git rev-parse origin/main');
    expect(attivo).toContain('git archive HEAD');
    expect(attivo).toContain('[ "$R" = "SI" ]');
    for (const s of ['for n in 005 007 008 010', 'ingress-crm', 'rollout status', '/readyz']) expect(attivo).toContain(s);
    expect(attivo.indexOf('verifica_sql "verifica_$n.sql"')).toBeLessThan(attivo.indexOf('$K apply -f "$D/app.yaml"'));
    // il comando di ritorno è solo testo da stampare (heredoc RITORNO)
    const fuori = attivo.replace(/cat <<RITORNO\n[\s\S]*?\nRITORNO\n/g, '').replace(/^\s*echo .*$/gm, '');
    expect(fuori).not.toMatch(/set image|rollout undo/);
  });

  it('rilascia.sh non nomina il rollback del database, non cancella ingress e non ferma repliche', () => {
    const t = leggi('scripts/rilascio/rilascia.sh');
    expect(t).not.toMatch(/rollback-0|rollback_0|delete ingress|rollout undo/);
    // le repliche si nominano solo nei passi stampati per Elia (heredoc RITORNO), mai nel codice che gira
    expect(t.replace(/cat <<RITORNO\n[\s\S]*?\nRITORNO\n/g, '')).not.toContain('--replicas');
  });

  it('il salvataggio della versione precedente non viene mai sovrascritto dalla nuova', () => {
    const t = leggi('scripts/rilascio/rilascia.sh');
    const funzioni = /\nsalva\(\) \{[\s\S]*?\nsalva_precedente \|\| exit 1\n/.exec(t)![0];
    const casa = mkdtempSync(join(DIR, 'casa-'));
    const prova = (immagine: string, repliche = '1') =>
      spawnSync('bash', ['-c', `set -euo pipefail
HOME='${casa}'; D='${casa}'; TAG=0.2.0
finto() { case "$*" in
  *".image}"*) printf '%s' "$IMMAGINE";;
  *".spec.replicas}"*) printf '%s' "$REPLICHE";;
  *) printf 'kind: x\\nimmagine: %s\\n' "$IMMAGINE";;
esac; }
K=finto
${funzioni}
echo "B=$B"`], { encoding: 'utf8', env: { ...process.env, IMMAGINE: immagine, REPLICHE: repliche } });

    // gira già la versione nuova e non c'è un salvataggio: ci si ferma
    expect(prova('docker.io/library/fatturazione-core:0.2.0').status).not.toBe(0);
    expect(prova('fatturazione-core:0.1.4', '0').status).not.toBe(0);
    const primo = prova('fatturazione-core:0.1.4');
    expect(primo.status, primo.stderr).toBe(0);
    const dir = /B=(.*)/.exec(primo.stdout)![1]!;
    const secondo = prova('fatturazione-core:0.2.0');
    expect(secondo.status, secondo.stderr).toBe(0);
    expect(/B=(.*)/.exec(secondo.stdout)![1]).toBe(dir);
    expect(readFileSync(join(dir, 'deployment.yaml'), 'utf8')).toContain('0.1.4');
  });

  it('migra.sh si ferma se il commit non è origin/main o se il file ha modifiche, prima di arrivare al VPS', () => {
    // copia dello script in una cartella con un git finto e, al posto della libreria del VPS, un file che stampa solo un segnale
    const radice = mkdtempSync(join(DIR, 'migra-'));
    for (const d of ['scripts/rilascio', 'migrations', 'bin']) mkdirSync(join(radice, d), { recursive: true });
    writeFileSync(join(radice, 'scripts/rilascio/migra.sh'), leggi('scripts/rilascio/migra.sh'));
    writeFileSync(join(radice, 'scripts/rilascio/lib-remoto.sh'), 'echo OLTRE-I-CONTROLLI; exit 0\n');
    writeFileSync(join(radice, 'migrations/005_x.sql'), 'SELECT 1;\n');
    writeFileSync(join(radice, 'bin/git'), `#!/usr/bin/env bash
case "$1 $2" in
  "fetch -q") exit "\${G_FETCH:-0}";;
  "rev-parse HEAD") echo aaa;;
  "rev-parse origin/main") echo "\${G_ORIGINE:-aaa}";;
  "ls-files --error-unmatch") exit "\${G_TRACCIATO:-0}";;
  "diff --quiet") exit "\${G_DIFF:-0}";;
  *) exit 9;;
esac
`, { mode: 0o755 });
    const prova = (env: Record<string, string>) =>
      spawnSync('bash', [join(radice, 'scripts/rilascio/migra.sh'), '005_x.sql'], { encoding: 'utf8', env: { ...process.env, PATH: `${join(radice, 'bin')}:${process.env.PATH}`, ...env } });
    expect(prova({})).toMatchObject({ status: 0, stdout: 'OLTRE-I-CONTROLLI\n' });
    const guasti: Record<string, string>[] = [{ G_FETCH: '1' }, { G_ORIGINE: 'bbb' }, { G_TRACCIATO: '1' }, { G_DIFF: '1' }];
    for (const guasto of guasti) {
      const r = prova(guasto);
      expect(r.status, JSON.stringify(guasto)).toBe(1);
      expect(r.stdout).toMatch(/^STOP:/);
    }
  });

  it('rilascia.sh: avviso di fermo, catalogo BREVO, esito distinto per Keycloak', () => {
    const t = leggi('scripts/rilascio/rilascia.sh');
    expect(t).toContain('[ "$FASE" != applica ] || avviso_fermo');
    expect(t).toContain('trap fine EXIT');
    expect(t).toMatch(/BREVO_\(SMTP\|MITTENTE\)_/);
    expect(t).toMatch(/ESITO: PARZIALE applica[^\n]*\n\s+exit 3\n/);
  });

  it('rollback 007: rifiuta, prima di modificare, se un totale non si ricava dal payload (solo controllo del testo, non provato su Postgres)', () => {
    const sql = leggi('scripts/rilascio/rollback-007.sql');
    expect(sql).toMatch(/d\.totale IS DISTINCT FROM COALESCE/);
    expect(sql).toContain("RAISE EXCEPTION 'rollback 007 rifiutato");
    expect(sql.indexOf('rollback 007 rifiutato')).toBeLessThan(sql.indexOf('UPDATE documenti'));
    expect(sql.indexOf('rollback 007 rifiutato')).toBeLessThan(sql.indexOf('DROP COLUMN totale'));
  });

  it('l’avviso "nulla da annullare" esce solo prima dei manifest; Keycloak conserva il suo codice', () => {
    const t = leggi('scripts/rilascio/rilascia.sh');
    const remoto = /\nAPPLICATI=0\n[\s\S]*?\ntrap fine EXIT\n/.exec(t)![0];
    const prova = (applicati: string, uscita: string) =>
      spawnSync('bash', ['-c', `set -euo pipefail
FASE=applica; D=$(mktemp -d)
${remoto}
APPLICATI=${applicati}
exit ${uscita}`, join(DIR, 'finto-remoto')], { encoding: 'utf8', env: { ...process.env, TMPDIR: DIR } });
    const prima = prova('0', '1');
    expect(prima.status).toBe(20);
    expect(prima.stdout).toContain('non c\'è nulla da annullare');
    expect(prova('1', '1')).toMatchObject({ status: 20, stdout: '' });
    expect(prova('1', '3')).toMatchObject({ status: 3, stdout: '' });
  });

  it('se cadono ssh, scp o sudo il Mac dice come controllare, senza consigliare il rollback', () => {
    const t = leggi('scripts/rilascio/rilascia.sh');
    const ignoto = /\navviso_ignoto\(\) \{\n[\s\S]*?\n\}\n/.exec(t)![0];
    const fine = /\n {2}fine_locale\(\) \{\n[\s\S]*?trap fine_locale EXIT\n/.exec(t)![0];
    const prova = (uscita: number) =>
      spawnSync('bash', ['-c', `set -euo pipefail
pulizia() { local r=$?; echo "pulizia $r"; exit "$r"; }
${ignoto}${fine}
exit ${uscita}`], { encoding: 'utf8' });
    for (const r of [1, 255]) {
      const e = prova(r);
      expect(e.status).toBe(r);
      expect(e.stdout).toContain('NON cambiare nulla adesso');
      expect(e.stdout).toContain('get deployment fatturazione-core -o wide');
      expect(e.stdout).not.toMatch(/rollback|set image/);
      expect(e.stdout).toContain(`pulizia ${r}`);
    }
    for (const r of [0, 3, 20]) expect(prova(r)).toMatchObject({ status: r, stdout: `pulizia ${r}\n` });
  });

  it('rollback-007.sh si rifiuta se è accesa una versione diversa dalla 0.1.4', () => {
    const corpo = corpiRemoti(leggi('scripts/rilascio/rollback-007.sh'))[0]!;
    const prova = (immagine: string, repliche: string) =>
      spawnSync('bash', ['-c', `set -euo pipefail
finto() { [ -n "$IMMAGINE" ] || return 1; case "$*" in *".image}"*) printf '%s' "$IMMAGINE";; *) printf '%s' "$REPLICHE";; esac; }
job_sql() { echo JOB-LANCIATO; }
K=finto
${corpo}`], { encoding: 'utf8', env: { ...process.env, IMMAGINE: immagine, REPLICHE: repliche } });
    for (const [img, rep] of [['fatturazione-core:0.1.4', '1'], ['docker.io/library/fatturazione-core:0.1.4', '1'], ['fatturazione-core:0.2.0', '0']]) {
      expect(prova(img!, rep!).stdout).toContain('JOB-LANCIATO');
    }
    // ogni altra immagine è rifiutata anche a servizio spento
    for (const [img, rep] of [['fatturazione-core:0.2.0', '1'], ['', '1'], ['fatturazione-core:0.2.2', '0'], ['fatturazione-core:0.2.2', '1'], ['docker.io/library/fatturazione-core:0.1.40', '0']]) {
      const r = prova(img!, rep!);
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/^STOP:/);
      expect(r.stdout).not.toContain('JOB-LANCIATO');
    }
  });

  it('il comando di ritorno della guida legge la versione dal salvataggio e cambia solo l’immagine', () => {
    const comando = /ssh -t vps-se '(P=\$\(sed [^']*)'/.exec(leggi('docs/deploy.manifest.md'))![1]!;
    const casa = mkdtempSync(join(DIR, 'ritorno-'));
    mkdirSync(join(casa, 'rilascio-fatturazione'));
    writeFileSync(join(casa, 'rilascio-fatturazione/0.2.4.backup'), `${casa}\n`);
    writeFileSync(join(casa, 'deployment.yaml'), '    a: {"image":"fatturazione-core:9.9.9"}\n        image: docker.io/library/fatturazione-core:0.2.3\n');
    const r = spawnSync('bash', ['-c', `sudo() { echo "$*"; }\n${comando}`], { encoding: 'utf8', env: { ...process.env, HOME: casa } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.split('\n')[0]).toBe('k3s kubectl -n platform set image deployment/fatturazione-core app=fatturazione-core:0.2.3');
  });

  it('la guida torna indietro in quest’ordine: log, immagine, attesa; mai sotto la 0.2.2', () => {
    const t = leggi('docs/deploy.manifest.md');
    const parte = t.slice(t.indexOf('## Ritorno alla versione di prima'), t.indexOf('## Lezioni'));
    const comandi = [...parte.matchAll(/```\n([\s\S]*?)```/g)].map((m) => m[1]!);
    expect(comandi).toHaveLength(3);
    ['logs deployment/', 'set image', 'rollout status'].forEach((x, i) => expect(comandi[i]).toContain(x));
    expect(parte).toContain('Mai la 0.2.1');
    expect(parte).toContain('La versione di prima è la **0.2.3**');
    expect(parte).toContain('testo fiscale');
    expect(parte).toContain('"pagato"');
  });

  it.each(SCRIPT.filter((f) => f !== 'lib-remoto.sh'))('%s si lancia a mano: è eseguibile', (f) => {
    expect(statSync(new URL(`../scripts/rilascio/${f}`, import.meta.url)).mode & 0o111).toBe(0o111);
  });

  it('documenti.sh: righe prese da ClickUp per anno e tipo, anche con la versione che non le dà', () => {
    const programma = /jq -r '\n([\s\S]*?)'\nEOF/.exec(leggi('scripts/rilascio/documenti.sh'))![1]!;
    const righe = (storico?: { anno: number; tipo: string; n: number }[]) => {
      const r = spawnSync('jq', ['-r', programma], { encoding: 'utf8', input: JSON.stringify({ servizio: { bloccato: false }, ultimi: [], conteggi: [], recenti: [], storico }) });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.split('== righe prese da ClickUp\n')[1]!.split('\n== ')[0];
    };
    expect(righe([{ anno: 2025, tipo: 'fattura', n: 7 }, { anno: 2025, tipo: 'proforma', n: 6 }])).toBe('  fattura 2025: 7\n  proforma 2025: 6');
    expect(righe([])).toBe('  nessuna');
    expect(righe()).toBe('  non disponibile con la versione in funzione');
  });

  it('verifica-011.sh pretende almeno un OK; gli script delle chiavi non scrivono il segreto su file', () => {
    expect(leggi('scripts/rilascio/verifica-011.sh')).toContain(`grep -q '^OK ' <<<"\\$LOG"`);
    for (const f of ['scripts/vps/imposta-chiavi-crm.sh', 'scripts/vps/aggiorna-chiave.sh']) {
      const attivo = senzaCommenti(leggi(f));
      expect(attivo, f).not.toContain('mktemp');
      expect(attivo, f).toContain('--patch-file /dev/stdin');
    }
    expect(leggi('scripts/rilascio/annulla.sh')).toContain('--fail-with-body');
  });

  it('correggi-config.sh si rifiuta se l\'immagine in funzione è diversa da quella di app.yaml', () => {
    const t = senzaCommenti(leggi('scripts/rilascio/correggi-config.sh'));
    expect(t).toMatch(/image/);
    expect(t).toMatch(/STOP/);
    expect(t.indexOf('STOP')).toBeLessThan(t.lastIndexOf('apply -f'));
  });
});

// ConfigMap di k8s/app.yaml: valori semplici tra virgolette.
const APP = leggi('k8s/app.yaml');
const DATI = Object.fromEntries(
  [...APP.slice(APP.indexOf('kind: ConfigMap')).matchAll(/^ {2}([A-Z][A-Z0-9_]*): "([^"]*)"/gm)].map((m) => [m[1]!, m[2]!]),
);

describe('controlli statici di rilascia.sh 0.2.4 sul repo (lo script non viene eseguito)', () => {
  it('package.json e package-lock.json hanno la versione 0.2.4', () => {
    expect(JSON.parse(leggi('package.json')).version).toBe('0.2.4');
    const lock = JSON.parse(leggi('package-lock.json'));
    expect([lock.version, lock.packages[''].version]).toEqual(['0.2.4', '0.2.4']);
  });

  it('il catalogo delle Variabili non ha più BREVO_SMTP_* né BREVO_MITTENTE_* (#153); BREVO_API_KEY resta', () => {
    const catalogo = leggi('src/config-store.ts');
    expect(catalogo).not.toMatch(/BREVO_(SMTP|MITTENTE)_/);
    expect(catalogo).toContain("'BREVO_API_KEY'");
  });

  it('la NetworkPolicy consente l’uscita verso i pod di Traefik sulla 8443', () => {
    const uscita = leggi('k8s/networkpolicy.yaml').split(/^ {2}egress:$/m)[1]!;
    const regola = uscita.split(/^ {4}- to:$/m).find((r) => /port: 8443([^0-9]|$)/m.test(r))!;
    expect(regola).toContain('kubernetes.io/metadata.name: kube-system');
    expect(regola).toContain('app.kubernetes.io/name: traefik');
    expect(regola).toContain('{protocol: TCP, port: 8443}');
  });
});

describe('k8s/app.yaml per la 0.2.4', () => {
  const finto = 'x'.repeat(40);
  const env = {
    ...DATI,
    PG_DB: 'db',
    APP_PG_USER: 'u',
    APP_PG_PASS: 'p',
    N8N_TOKEN: finto,
    DASHBOARD_TOKEN: finto,
    OWNER_TOKEN: finto,
    CLICKUP_TOKEN: finto,
    STRIPE_API_KEY: finto,
    STRIPE_WEBHOOK_SECRET: finto,
    GC_API_TOKEN: finto,
    GC_WEBHOOK_SECRET: finto,
    TELEGRAM_BOT_TOKEN: finto,
    KEYCLOAK_CLIENT_SECRET: finto,
    DASHBOARD_SESSION_SECRET: finto,
  };

  it('immagine 0.2.4', () => {
    expect(APP).toMatch(/^ +image: fatturazione-core:0\.2\.4( |$)/m);
  });

  it('ConfigMap più Secret danno una configurazione completa: portale, clienti, flussi automatici spenti', () => {
    const cfg = caricaConfig(env);
    expect(cfg.dashboard?.issuer).toBe('https://auth.gazzolaelia.it/realms/p-gestione');
    expect(cfg.dashboard?.urlBase).toBe('https://gestione.gazzolaelia.it');
    expect(cfg.crm?.clientiListId).toBe('901517949675');
    expect(cfg.proforme?.attivo).toBe(false);
    expect(cfg.fatture?.scannerAttivo).toBe(false);
    expect(cfg.stripe?.businessPerAccount).toEqual({ acct_1QckZ6D55CvX97Iq: '901510121735', acct_1UZQkwDv9CxsNeAa: '1201170000006998' });
    expect(cfg.gocardless?.businessPredefinito).toBe('901510121735');
    expect(cfg.telegram).toBeDefined();
  });

  it('senza CLICKUP_TOKEN il servizio parte senza ClickUp e lo dice (#210); con ClickUp configurato a metà no', () => {
    const senza = caricaConfig({ ...env, CLICKUP_TOKEN: '' });
    expect(senza.clickup).toBeUndefined();
    expect(senza.clickupSenzaToken).toBe(true);
    expect(() => caricaConfig({ ...env, CLICKUP_TOKEN: '', CLICKUP_CAMPO_CHIAVE_ID: '' })).toThrow(/ClickUp configurato a metà/);
  });

  it('ogni voce della ConfigMap è letta dal servizio', () => {
    const sorgenti = leggi('src/config.ts') + leggi('src/config-store.ts');
    expect(Object.keys(DATI).length).toBeGreaterThan(30);
    expect(Object.keys(DATI).filter((k) => !new RegExp(`\\b${k}\\b`).test(sorgenti))).toEqual([]);
  });

  it('nessun segreto nella ConfigMap e il file di esempio elenca il token Telegram senza valore', () => {
    expect(Object.keys(DATI).filter((k) => /TOKEN|SECRET|PASS|_KEY$/.test(k))).toEqual([]);
    expect(leggi('k8s/secret-api.example.yaml')).toMatch(/^\s*TELEGRAM_BOT_TOKEN: ""/m);
  });
});

describe('docs/deploy.manifest.md', () => {
  const GUIDA = leggi('docs/deploy.manifest.md');
  const blocchi = [...GUIDA.matchAll(/^```[a-z]*\n([\s\S]*?)^```/gm)].map((m) => m[1]!);

  it('ogni blocco di comandi ha sintassi valida e parte dalla cartella del progetto', () => {
    expect(blocchi.length).toBeGreaterThan(7);
    for (const b of blocchi) {
      expect(sintassi(b).stderr).toBe('');
      expect(b).toMatch(/^cd \/Users\/elia\/offline\/REPO-locali\/fatturazione-core && /);
    }
  });

  it('non fa mai lanciare "crea-secret.sh api"', () => {
    expect(blocchi.join('\n')).not.toMatch(/crea-secret\.sh api\b/);
  });

  it('gli script citati nei comandi esistono', () => {
    const citati = [...blocchi.join('\n').matchAll(/scripts\/[a-z]+\/[A-Za-z0-9_-]+\.sh/g)].map((m) => m[0]);
    expect(citati.length).toBeGreaterThan(5);
    for (const c of citati) expect(existsSync(new URL(`../${c}`, import.meta.url)), c).toBe(true);
  });

  it('ordine: push, confronto della configurazione, prepara, invia, controlla, documenti, backup, applica, verifica', () => {
    const t = blocchi.join('\n');
    const passi = ['push origin', 'confronta-config.sh', 'rilascia.sh 0.2.4 prepara', 'rilascia.sh 0.2.4 invia', 'rilascia.sh 0.2.4 controlla', 'documenti.sh', 'backup-fresco.sh', 'rilascia.sh 0.2.4 applica', 'verifica.sh'];
    const posizioni = passi.map((p) => t.indexOf(p));
    expect(posizioni.every((p) => p >= 0)).toBe(true);
    expect(posizioni).toEqual([...posizioni].sort((a, b) => a - b));
  });

  it('nessuna migrazione, nessun rollback del database, nessun fermo, backup obbligatorio; la guida 0.2.0 è segnata come storico', () => {
    expect(blocchi.join('\n')).not.toMatch(/migra\.sh|rollback-0|delete ingress|--replicas/);
    expect(GUIDA).toContain('Backup fresco (obbligatorio)');
    expect(GUIDA).toContain('le righe inserite non si cancellano');
    expect(leggi('docs/rilascio-0.2.0.md').split('\n')[0]).toMatch(/STORICO, NON ESEGUIRE/);
  });
});

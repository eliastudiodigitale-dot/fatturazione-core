// Aggiornamento guidato di Keycloak (#175): lo script viene lanciato con sudo, k3s (kubectl, crictl), curl, psql, pg_dump e pg_restore finti. Nessun cluster, nessun DB.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const SCRIPT = new URL('../scripts/vps/keycloak-aggiorna.sh', import.meta.url).pathname;
const VECCHIA = 'quay.io/keycloak/keycloak:26.0';
const NUOVA = 'quay.io/keycloak/keycloak:26.8.4';
const DIGEST = `quay.io/keycloak/keycloak@sha256:${'a'.repeat(64)}`;
const PASSWORD = 'pa"ss\\word-SEGRETA';
const UTENTE = 'admin-RISERVATO';

// Il comportamento dei finti si guida con la variabile ROTTO (elenco di guasti separati da spazio).
const FINTI: Record<string, string> = {
  sudo: `[ "$1" = -v ] && exit 0
exec "$@"`,
  sleep: 'exit 0',
  tmux: `case "$1" in
  has-session) case " $ROTTO " in *" sessione "*) exit 0 ;; esac; exit 1 ;;
  new-session) shift 3; echo "tmux new-session $1" >> "$F/argv"; bash -c "$1" ;;
  attach) echo AGGANCIATO ;;
esac`,
  'systemd-run': `echo "systemd-run $*" >> "$F/argv"
while [ $# -gt 0 ]; do case "$1" in --setenv=*) export "\${1#--setenv=}"; shift ;; --*) shift ;; *) break ;; esac; done
exec "$@"`,
  k3s: `rotto() { case " $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
echo "k3s $*" >> "$F/argv"
if [ "$1" = crictl ]; then rotto pull && exit 1; exit 0; fi
shift
[ "$1" = -n ] && shift 2
C="$1"; shift
case "$C" in
  get)
    case "$*" in
      "deploy keycloak -o yaml") echo "kind: Deployment" ;;
      *image}*) cat "$F/immagine" ;;
      *strategy*) echo RollingUpdate ;;
      *spec.replicas*) cat "$F/repliche" ;;
      *Probe*) : ;;
      "pods -o name") echo pod/postgres-5bb45f4456-lfz6r
        if [ "$(cat "$F/repliche")" != 0 ] || rotto pod_resta; then echo pod/keycloak-abc123-xyz12; fi ;;
      *imageID*) rotto digest || printf '%s' "${DIGEST}" ;;
      *restartCount*) echo 0 ;;
      *clusterIP*) echo 10.43.0.9 ;;
      *ports*) echo 8080 ;;
    esac ;;
  scale) case "$*" in *replicas=0*) rotto hup && kill -HUP $PPID; rotto scala0 && exit 1; echo 0 > "$F/repliche" ;; *) rotto scala1 && exit 1; echo 1 > "$F/repliche" ;; esac ;;
  set) v="\${3#keycloak=}"; if [ "$v" = "${NUOVA}" ]; then rotto setimage && exit 1; else rotto setvecchia && exit 1; fi; echo "$v" > "$F/immagine" ;;
  patch) rotto patch && exit 1; exit 0 ;;
  logs)
    if [ "$(cat "$F/immagine")" = "${NUOVA}" ]; then
      if rotto avvio; then echo "2026 ERROR [x] Failed to start server: user 'mario' mario@example.com password=abc"
      else echo "2026 INFO [io.quarkus] Keycloak 26.8.4 on JVM (powered by Quarkus) started in 9s"; fi
      rotto chiave && echo "2026 ERROR [x] duplicate key: Key (username, realm_id)=(mario, arch) already exists."
      rotto indice && echo "2026 WARN please run: CREATE INDEX idx ON user_entity (x)"
      echo "2026 ERROR [org.keycloak.events] type=LOGIN_ERROR username=mario"
    else echo "2026 INFO [io.quarkus] Keycloak 26.0.8 on JVM (powered by Quarkus) started in 9s"; fi ;;
  exec)
    while [ "$1" != -- ]; do shift; done; shift
    PATH="$F/pod:$PATH" "$@"; exit $? ;;
esac
exit 0`,
  curl: `rotto() { case " $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
echo "curl $*" >> "$F/argv"
case "$*" in
  */resources/*) if rotto css; then printf 404; else printf 200; fi ;;
  */protocol/openid-connect/auth*)
    if rotto pagina500; then printf 'errore\\n500'; exit 0; fi
    for a; do case "$a" in */realms/*) realm="\${a#*/realms/}" ;; esac; done; realm="\${realm%%/*}"
    tema=$(sed -n "s/^$realm|\\\\([^|]*\\\\)|.*/\\\\1/p" "$F/temi"); [ -n "$tema" ] || tema=keycloak.v2
    if rotto "tema_$realm"; then tema=keycloak.v2; fi
    if rotto tema_nuovo && [ "$realm" = arch ] && [ "$(cat "$F/immagine")" = "${NUOVA}" ]; then tema=keycloak.v2; fi
    printf '<link href="/resources/ab1cd/login/%s/css/styles.css" rel="stylesheet" />\\n<form action="https://x/realms/%s/login-actions/authenticate">\\n200' "$tema" "$realm" ;;
  *well-known*) if rotto http || { rotto http_nuovo && [[ "$*" == */realms/p-gestione/* ]]; }; then printf 000; else printf 200; fi ;;
  */protocol/openid-connect/token*) cat > "$F/login"; if rotto login; then echo '{"error":"invalid_grant"}'; else echo '{"access_token":"TOKENSEGRETO"}'; fi ;;
  *"-X PUT"*) cat >/dev/null; if rotto put; then printf 403; else echo "$*" >> "$F/assegnati"; printf 204; fi ;;
  *"-X DELETE"*) cat >/dev/null ;;
  */default-client-scopes*) cat >/dev/null; if rotto gia; then echo '[{"id":"SC","name":"kc-admin-api"}]'; else echo '[]'; fi ;;
  */client-scopes*) cat >/dev/null; if rotto senza_scope; then echo '[]'; else echo '[{"id":"SC","name":"kc-admin-api"}]'; fi ;;
  */clients) cat >/dev/null; c=""; for a in "$@"; do case "$a" in clientId=*) c="\${a#clientId=}" ;; esac; done; echo "[{\\"id\\":\\"ID\\",\\"clientId\\":\\"$c\\",\\"secret\\":\\"SEGRETOCLIENT\\"}]" ;;
esac`,
};

const POD: Record<string, string> = {
  psql: `rotto() { case " $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
db=""; q=()
while [ $# -gt 0 ]; do case "$1" in -d) db="$2"; shift ;; -c) q+=("$2"); shift ;; -U|-v|-F) shift ;; esac; shift; done
for s in "\${q[@]}"; do
  case "$s" in
    "show server_version_num") cat "$F/pgver" ;;
    "select name from realm order by name") if rotto elenco_prima_volta && [ ! -e "$F/letto" ]; then : > "$F/letto"; exit 1; fi; cat "$F/db/$db" 2>/dev/null ;;
    "select datname"*) ls "$F/db" ;;
    "select rolname"*) echo kcutente ;;
    "select pg_get_userbyid"*) l=c; n=0; rotto icu && l=i; rotto impostazioni && n=2; echo "kcutente|UTF8|en_US.utf8|en_US.utf8|$l|$n" ;;
    "select coalesce(string_agg"*) echo "PUBLIC:CONNECT:-,kcutente:CREATE:g" ;;
    "select r.name, coalesce(r.login_theme"*) cat "$F/temi" ;;
    "select (select count(*) from pg_tables"*) if rotto conteggi && [ "$db" != keycloak ]; then echo "90|3|9|20"; else echo "90|3|10|20"; fi ;;
    "select count(*) from pg_stat_activity"*) if rotto inuso; then echo 1; else echo 0; fi ;;
    "DROP DATABASE"*) a=\${s#*'"'}; a=\${a%%'"'*}; echo "$s" >> "$F/sql"; rm -f "$F/db/$a" ;;
    REVOKE*|GRANT*) echo "$s" >> "$F/sql" ;;
    "select tableowner"*) echo kcutente ;;
    *pg_database_size*) echo 2048 ;;
    *to_regclass*) echo t ;;
    "select count(*)"*) echo 12 ;;
    *realm_smtp_config*) echo "arch|si" ;;
    "WITH RECURSIVE"*) cat "$F/clienti" ;;
    "ALTER DATABASE"*) rotto rinomina && exit 1; a=\${s#*'"'}; a=\${a%%'"'*}; b=\${s%'"'}; b=\${b##*'"'}; [ -f "$F/db/$a" ] && [ ! -e "$F/db/$b" ] || exit 1; mv "$F/db/$a" "$F/db/$b" ;;
    "CREATE DATABASE"*) rotto crea && exit 1; echo "$s" >> "$F/sql"; a=\${s#*'"'}; a=\${a%%'"'*}; : > "$F/db/$a" ;;
  esac
done`,
  pg_dump: `case " $ROTTO " in *" dump "*) exit 1 ;; esac
for a; do db="$a"; done; cat "$F/db/$db"`,
  pg_restore: `db=""; prova=0
while [ $# -gt 0 ]; do case "$1" in -d) db="$2"; shift ;; -f) prova=1; shift ;; -U) shift ;; esac; shift; done
if [ $prova = 1 ]; then cat >/dev/null; case " $ROTTO " in *" dumpkaputt "*) exit 1 ;; esac; exit 0; fi
case " $ROTTO " in *" restore "*) cat >/dev/null; exit 1 ;; esac
cat > "$F/db/$db"`,
  df: `echo "Filesystem 1024-blocks Used Available Capacity Mounted"; case " $ROTTO " in *" disco "*) echo "x 1 1 10 1% /" ;; *) echo "x 1 1 99999999 1% /" ;; esac`,
};

const CLIENTI = [
  'arch|arch-client-portal|no|ruoli',
  'heyciar|claude-agent|no|ruoli',
  'heyciar|heyciar-servizio|no|ruoli',
  'hotspot|hotspot-backend|no|ruoli',
  'hotspot-staging|hotspot-backend|no|ruoli',
  'logs|onboard-cli|no|ruoli',
].join('\n');

let dir = '';
let casa = '';
let finto = '';

const file = (nome: string) => readFileSync(join(finto, nome), 'utf8');
const immagine = () => file('immagine').trim();
const repliche = () => file('repliche').trim();
const database = () => readdirSync(join(finto, 'db')).sort();
const stato = () => readFileSync(join(casa, 'keycloak-aggiorna/stato'), 'utf8');

function lancia(comando: string, ingresso = '', rotto = '', altro: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT, comando], {
    encoding: 'utf8',
    input: ingresso,
    env: { PATH: `${join(finto, 'bin')}:${process.env.PATH}`, HOME: casa, F: finto, ROTTO: rotto, DIGEST, KC_AGG_GIRI: '3', ...altro },
  });
  return { codice: r.status, out: `${r.stdout}${r.stderr}` };
}
const aggiorna = (rotto = '') => lancia('aggiorna', 'AGGIORNA\n', rotto);
const ritorna = (rotto = '') => lancia('ritorna', 'RITORNA\n', rotto);

// Lo script fa decine di processi per prova: margine largo, sul Mac sotto carico può rallentare molto.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

// I finti si scrivono una volta sola e ogni prova li collega: macOS controlla ogni eseguibile nuovo alla prima esecuzione e rallenta. Nessuna prova li modifica
// (lo stato sta nei file di `finto`, proprio di ogni prova).
let comuni = '';
beforeAll(() => {
  comuni = mkdtempSync(join(tmpdir(), 'kc-agg-finti-'));
  for (const [cartella, elenco] of [['bin', FINTI], ['pod', POD]] as const) {
    mkdirSync(join(comuni, cartella));
    for (const [nome, testo] of Object.entries(elenco)) {
      writeFileSync(join(comuni, cartella, nome), `#!/usr/bin/env bash\n${testo}\n`);
      chmodSync(join(comuni, cartella, nome), 0o755);
    }
  }
});
afterAll(() => rmSync(comuni, { recursive: true, force: true }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kc-agg-'));
  casa = join(dir, 'casa');
  finto = join(dir, 'finto');
  for (const d of [casa, join(finto, 'bin'), join(finto, 'pod'), join(finto, 'db')]) mkdirSync(d, { recursive: true });
  for (const [cartella, elenco] of [['bin', FINTI], ['pod', POD]] as const) {
    for (const nome of Object.keys(elenco)) symlinkSync(join(comuni, cartella, nome), join(finto, cartella, nome));
  }
  writeFileSync(join(finto, 'immagine'), `${VECCHIA}\n`);
  writeFileSync(join(finto, 'repliche'), '1\n');
  writeFileSync(join(finto, 'pgver'), '160011\n');
  writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nmaster\n');
  writeFileSync(join(finto, 'clienti'), `${CLIENTI}\n`);
  writeFileSync(join(finto, 'temi'), 'arch|heyciar|si\nheyciar||si\nmaster||si\n');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('script', () => {
  it('bash -n senza errori; senza sottocomando mostra l’uso', () => {
    expect(spawnSync('bash', ['-n', SCRIPT]).status).toBe(0);
    const r = lancia('');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('controlla | aggiorna | permessi | verifica | ritorna');
    expect(r.out.trim().endsWith('== FINE')).toBe(true);
  });
});

describe('controlla', () => {
  it('riporta lo stato senza modificare nulla', () => {
    const r = lancia('controlla');
    expect(r.codice, r.out).toBe(0);
    for (const t of ['PostgreSQL 16', DIGEST, 'user_entity: 12', 'Realm: 3', 'arch: si', 'logs / onboard-cli: no', 'NON provate', '== FINE']) expect(r.out).toContain(t);
    expect(file('argv')).not.toMatch(/ (scale|set|patch) /);
    expect(immagine()).toBe(VECCHIA);
  });

  it.each([
    ['pull', 'non si scarica'],
    ['digest', 'digest'],
    ['disco', 'spazio insufficiente'],
  ])('si ferma con il guasto %s', (guasto, testo) => {
    const r = lancia('controlla', '', guasto);
    expect(r.codice).toBe(1);
    expect(r.out).toContain(testo);
  });

  it('rifiuta PostgreSQL più vecchio della 14 e un database senza realm arch', () => {
    writeFileSync(join(finto, 'pgver'), '130005\n');
    expect(lancia('controlla').out).toContain('almeno la 14');
    writeFileSync(join(finto, 'pgver'), '160011\n');
    writeFileSync(join(finto, 'db/keycloak'), 'master\n');
    expect(lancia('controlla').out).toContain('non ha il realm arch');
  });
});

describe('aggiorna', () => {
  it('senza conferma non tocca nulla', () => {
    const r = lancia('aggiorna', 'si\n');
    expect(r.codice).toBe(1);
    expect(file('argv')).not.toMatch(/ (scale|set|patch) /);
  });

  it('strada buona: dump, manifest e stato a 600, immagine nuova, digest annotato', () => {
    const r = aggiorna();
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('DUMP OK');
    expect(immagine()).toBe(NUOVA);
    expect(repliche()).toBe('1');
    expect(stato()).toContain(`VECCHIA_IMMAGINE=${DIGEST}`);
    expect(stato()).toContain('FASE=aggiornato');
    const d = join(casa, 'keycloak-aggiorna');
    expect(statSync(d).mode & 0o777).toBe(0o700);
    const creati = readdirSync(d);
    expect(creati.some((n) => n.endsWith('.dump'))).toBe(true);
    for (const n of creati) expect(statSync(join(d, n)).mode & 0o777, n).toBe(0o600);
    expect(file('argv')).toContain('"type":"Recreate"');
  });

  it('un secondo lancio non riscrive l’immagine di ritorno', () => {
    aggiorna();
    const prima = stato();
    const r = aggiorna();
    expect(r.codice).toBe(1);
    expect(r.out).toContain('già stato avviato');
    expect(stato()).toBe(prima);
  });

  it.each(['scala0', 'pod_resta', 'dump', 'dumpkaputt', 'patch', 'setimage'])('guasto %s prima dell’avvio: riaccende la vecchia', (guasto) => {
    const r = aggiorna(guasto);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('Versione di prima riaccesa');
    expect(immagine()).toBe(DIGEST);
    expect(repliche()).toBe('1');
    expect(stato()).toContain('FASE=annullato');
    expect(database()).toEqual(['keycloak']);
  });

  it('se non riesce a fissare il digest ma l’immagine è ancora quella, riaccende comunque', () => {
    const r = aggiorna('dump setvecchia');
    expect(r.out).toContain('Versione di prima riaccesa');
    expect(immagine()).toBe(VECCHIA);
    expect(repliche()).toBe('1');
  });

  it('se la nuova non parte NON torna indietro da solo e non mostra utenti, email o password', () => {
    const r = aggiorna('avvio');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('NON torno indietro da solo');
    expect(r.out).not.toMatch(/mario|example\.com|password=abc/);
    expect(immagine()).toBe(NUOVA);
    expect(stato()).toContain('FASE=nuova_avviata');
  });
});

describe('permessi', () => {
  const risposte = `SI\n${UTENTE}\n${PASSWORD}\n`; // una sola conferma per tutti, arch compreso (#179)
  beforeEach(() => expect(aggiorna().codice).toBe(0));

  it('una sola conferma assegna tutti e sei, arch compreso; password e utente mai tra i parametri né a schermo; nessun file con la password', () => {
    const r = lancia('permessi', risposte);
    expect(r.codice, r.out).toBe(0);
    expect(file('assegnati').trim().split('\n')).toHaveLength(6);
    expect(file('assegnati')).toContain('/realms/arch/');
    expect(r.out.match(/scrivi SI/g)).toHaveLength(1);
    for (const testo of [file('argv'), r.out]) {
      expect(testo).not.toContain('SEGRETA');
      expect(testo).not.toContain(UTENTE);
      expect(testo).not.toContain('TOKENSEGRETO');
      expect(testo).not.toContain('SEGRETOCLIENT');
    }
    expect(file('login')).toContain('data-urlencode = "password=pa\\"ss\\\\word-SEGRETA"');
  });

  it('già assegnati: non riscrive', () => {
    const r = lancia('permessi', risposte, 'gia');
    expect(r.codice, r.out).toBe(0);
    expect(existsSync(join(finto, 'assegnati'))).toBe(false);
  });

  it.each([
    ['login', 'Accesso non riuscito'],
    ['put', 'NON assegnato'],
    ['senza_scope', 'non c\'è in questo realm'],
  ])('guasto %s: spiega i passi a mano', (guasto, testo) => {
    const r = lancia('permessi', risposte, guasto);
    expect(r.codice).toBe(1);
    expect(r.out).toContain(testo);
    expect(r.out).toContain('Add client scope');
  });

  it('senza SI non chiede la password e non modifica nulla', () => {
    const r = lancia('permessi', '\n');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('Non ho modificato nulla');
    expect(r.out).not.toContain('Password');
    expect(existsSync(join(finto, 'assegnati'))).toBe(false);
  });

});

describe('verifica', () => {
  beforeEach(() => expect(aggiorna().codice).toBe(0));
  const assegnati = () => writeFileSync(join(finto, 'clienti'), `${CLIENTI.replaceAll('|no|', '|si|')}\n`);

  it('tutto a posto', () => {
    assegnati();
    const r = lancia('verifica');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('Prove a mano');
  });

  it('segnala i programmi senza scope', () => {
    const r = lancia('verifica');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('senza lo scope');
  });

  it.each([
    ['http', 'HTTP 000'],
    ['indice', 'CREATE INDEX'],
  ])('guasto %s', (guasto, testo) => {
    assegnati();
    const r = lancia('verifica', '', guasto);
    expect(r.codice).toBe(1);
    expect(r.out).toContain(testo);
  });

  it('segnala per nome un realm sparito e si ferma, anche se ce n’è uno nuovo', () => {
    assegnati();
    writeFileSync(join(finto, 'db/keycloak'), 'arch\nmaster\np-gestione\n');
    const r = lancia('verifica', 'PROVATO\n');
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain("PROBLEMA: mancano dei realm che c'erano prima: heyciar\n");
    expect(r.out).toContain("Realm nuovi, creati dopo l'aggiornamento: p-gestione");
    expect(r.out).toContain('STOP');
    expect(stato()).toContain('VERIFICATA=no');
  });

  it('un realm nuovo è accettato e si arriva a PROVATO', () => {
    assegnati();
    writeFileSync(join(finto, 'temi'), 'arch|heyciar|no\nheyciar||si\nmaster||si\np-gestione||si\n');
    writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nmaster\np-gestione\n');
    const r = lancia('verifica', 'PROVATO\n');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain("Realm nuovi, creati dopo l'aggiornamento: p-gestione");
    expect(r.out).toContain('realm p-gestione: accesso OK');
    expect(r.out).toContain('ESITO: DA CONTROLLARE A MANO: arch\n');
    expect(r.out).not.toContain('PROBLEMA');
    expect(stato()).toContain('VERIFICATA=si');
  });

  it.each([
    ['p-gestione|mio|si', 'tema_p-gestione', 'accesso che non va: p-gestione.'],
    ['p-gestione||si', 'http_nuovo', 'accesso che non va: p-gestione.'],
    ['p-gestione||no', '', "Realm nuovi con l'accesso NON PROVATO (da controllare quando vuoi): p-gestione"],
  ])('un realm nuovo con accesso rotto o non provato è solo una nota (%s, %s)', (riga, guasto, testo) => {
    assegnati();
    writeFileSync(join(finto, 'temi'), `arch|heyciar|si\nheyciar||si\nmaster||si\n${riga}\n`);
    writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nmaster\np-gestione\n');
    const r = lancia('verifica', '', guasto);
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain(testo);
    expect(r.out).not.toContain('PROBLEMA');
    expect(r.out).not.toContain('PROVATO?');
    expect(r.out).toContain('ESITO: OK');
    expect(stato()).toContain('VERIFICATA=si');
  });

  it.each([
    ['con un realm nuovo', 'arch\nheyciar\nmaster\np-gestione\n', true],
    ['senza realm nuovi', 'arch\nheyciar\nmaster\n', false],
  ])('errori nel log %s: resta un PROBLEMA', (_caso, realm, avviso) => {
    assegnati();
    writeFileSync(join(finto, 'db/keycloak'), realm);
    const r = lancia('verifica', '', 'chiave');
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('PROBLEMA: errori nel log');
    expect(r.out).toContain("STOP: ci sono problemi: incolla l'output. Se Keycloak non funziona: 'ritorna'.");
    expect(r.out.includes('possono venire da un realm nuovo (p-gestione)')).toBe(avviso);
    expect(r.out.includes("Incolla l'output PRIMA di lanciare 'ritorna'")).toBe(avviso);
  });

  it('hotspot sparito con hotspot-staging presente è un PROBLEMA', () => {
    assegnati();
    conStato(stato().replace(/^REALM=.*$/m, 'REALM=arch,heyciar,hotspot,hotspot-staging,master'));
    writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nhotspot-staging\nmaster\n');
    const r = lancia('verifica');
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain("PROBLEMA: mancano dei realm che c'erano prima: hotspot\n");
    expect(r.out).not.toContain('Realm nuovi');
  });

  it('nomi simili non sono confusi (hotspot e hotspot-staging)', () => {
    assegnati();
    conStato(stato().replace(/^REALM=.*$/m, 'REALM=arch,heyciar,hotspot-staging,master'));
    writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nhotspot\nmaster\n');
    const r = lancia('verifica');
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain("mancano dei realm che c'erano prima: hotspot-staging\n");
    expect(r.out).toContain("Realm nuovi, creati dopo l'aggiornamento: hotspot\n");
  });
});

describe('ritorna', () => {
  it('senza un aggiornamento non fa nulla', () => {
    const r = ritorna();
    expect(r.codice).toBe(1);
    expect(r.out).toContain('nessun aggiornamento');
  });

  describe('dopo un aggiornamento', () => {
    beforeEach(() => {
      expect(aggiorna().codice).toBe(0);
      writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nmaster\nmigrato\n');
    });

    it('da un lancio nuovo: rinomina (non cancella), ripristina il dump, rimette il digest; ripetibile', () => {
      const r = ritorna();
      expect(r.codice, r.out).toBe(0);
      expect(immagine()).toBe(DIGEST);
      expect(repliche()).toBe('1');
      expect(file('db/keycloak')).toBe('arch\nheyciar\nmaster\n');
      expect(database().filter((d) => d.startsWith('keycloak_fallita_'))).toHaveLength(1);
      expect(stato()).toContain('FASE=ritornato');
      expect(ritorna().out).toContain('già stato completato');
    });

    it('prima della conferma avvisa per nome dei realm nuovi che spariranno', () => {
      writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nmaster\np-gestione\n');
      const r = lancia('ritorna', 'no\n');
      expect(r.codice, r.out).toBe(1);
      expect(r.out).toMatch(/spariscono dal Keycloak in uso: p-gestione\n[\s\S]*scrivi RITORNA/);
      expect(file('db/keycloak')).toContain('p-gestione');
    });

    it('senza realm nuovi non avvisa', () => {
      writeFileSync(join(finto, 'db/keycloak'), 'arch\nheyciar\nmaster\n');
      const r = ritorna();
      expect(r.codice, r.out).toBe(0);
      expect(r.out).not.toContain('ATTENZIONE: tornando indietro');
    });

    it('se non legge l’elenco dei realm lo dice e torna indietro lo stesso', () => {
      const r = ritorna('elenco_prima_volta');
      expect(r.codice, r.out).toBe(0);
      expect(r.out).toContain("non riesco a leggere l'elenco dei realm");
      expect(stato()).toContain('FASE=ritornato');
    });

    it.each(['restore', 'crea'])('guasto %s: rimette il database di prima e riaccende la nuova', (guasto) => {
      const r = ritorna(guasto);
      expect(r.codice, r.out).toBe(1);
      expect(file('db/keycloak')).toContain('migrato');
      expect(immagine()).toBe(NUOVA);
      expect(repliche()).toBe('1');
      expect(stato()).toContain('FASE=aggiornato');
      expect(ritorna().codice).toBe(0); // si può riprovare
    });

    it('se non riesce a rinominare, il database resta dov’è', () => {
      const r = ritorna('rinomina');
      expect(r.codice).toBe(1);
      expect(database()).toEqual(['keycloak']);
      expect(file('db/keycloak')).toContain('migrato');
    });

    it('tentativo precedente interrotto a metà (database vuoto): non riaccende su quello, recupera e completa', () => {
      writeFileSync(join(finto, 'db/keycloak_fallita_20260101000000'), file('db/keycloak'));
      writeFileSync(join(finto, 'db/keycloak'), '');
      writeFileSync(join(casa, 'keycloak-aggiorna/stato'), `${stato().replace('FASE=aggiornato', 'FASE=ritorno_db')}FALLITA=keycloak_fallita_20260101000000\n`);
      writeFileSync(join(finto, 'repliche'), '0\n');
      const r = ritorna();
      expect(r.codice, r.out).toBe(0);
      expect(r.out).toContain('spariscono dal Keycloak in uso: migrato'); // letto dal database messo da parte
      expect(file('db/keycloak')).toBe('arch\nheyciar\nmaster\n');
      expect(database().some((d) => d.startsWith('keycloak_parziale_'))).toBe(true);
    });

    it('ritorno a metà senza il database messo da parte: l’avviso legge quello in uso e non blocca', () => {
      writeFileSync(join(casa, 'keycloak-aggiorna/stato'), `${stato().replace('FASE=aggiornato', 'FASE=ritorno_db')}FALLITA=keycloak_fallita_20260101000000\n`);
      const r = ritorna();
      expect(r.codice, r.out).toBe(0);
      expect(r.out).toContain('spariscono dal Keycloak in uso: migrato');
      expect(r.out).not.toContain("non riesco a leggere l'elenco dei realm");
      expect(stato()).toContain('FASE=ritornato');
    });

    it('se non trova il database giusto, Keycloak resta fermo', () => {
      writeFileSync(join(finto, 'db/keycloak'), '');
      writeFileSync(join(casa, 'keycloak-aggiorna/stato'), `${stato().replace('FASE=aggiornato', 'FASE=ritorno_db')}FALLITA=keycloak_fallita_sparito\n`);
      const r = ritorna();
      expect(r.codice).toBe(1);
      expect(repliche()).toBe('0');
    });

    it('vecchia immagine non impostata: resta fermo e il rilancio completa solo l’ultimo passo', () => {
      const r = ritorna('setvecchia');
      expect(r.codice).toBe(1);
      expect(repliche()).toBe('0');
      expect(stato()).toContain('FASE=ripristinato');
      const secondo = ritorna('restore'); // il ripristino non si rifà
      expect(secondo.codice, secondo.out).toBe(0);
      expect(immagine()).toBe(DIGEST);
      expect(database().filter((d) => d.startsWith('keycloak_fallita_'))).toHaveLength(1);
    });

    it.each(['dumpkaputt', 'pull', 'scala0', 'pod_resta'])('guasto %s: il database non viene toccato', (guasto) => {
      const r = ritorna(guasto);
      expect(r.codice, r.out).toBe(1);
      expect(database()).toEqual(['keycloak']);
      expect(file('db/keycloak')).toContain('migrato');
      expect(immagine()).toBe(NUOVA);
    });
  });
});

const agg = () => join(casa, 'keycloak-aggiorna');
const creati = () => readdirSync(agg());
const conStato = (testo: string) => writeFileSync(join(agg(), 'stato'), testo);
const senzaModifiche = () => expect(file('argv')).not.toMatch(/ (scale|set|patch) /);
const scopeAssegnato = () => writeFileSync(join(finto, 'clienti'), `${CLIENTI.replaceAll('|no|', '|si|')}\n`);

describe('pagine di login e temi', () => {
  it('controlla prova ogni realm, con curl senza file di configurazione né proxy', () => {
    const r = lancia('controlla');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('realm arch: accesso OK (tema heyciar)');
    expect(file('argv')).toContain('code_challenge_method=S256');
    for (const riga of file('argv').split('\n').filter((l) => l.startsWith('curl '))) expect(riga).toMatch(/^curl -q --noproxy \* /);
  });

  it('un accesso già rotto prima è segnalato da controlla e non è attribuito all’aggiornamento', () => {
    expect(lancia('controlla', '', 'tema_arch').out).toContain('rotti GIÀ ADESSO');
    expect(aggiorna('tema_arch').codice).toBe(0);
    scopeAssegnato();
    const r = lancia('verifica', '', 'tema_arch');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain("GIÀ PRIMA dell'aggiornamento (restano da sistemare): arch");
  });

  it.each([
    ['tema_nuovo', 'non usa il tema heyciar'],
    ['css', 'foglio di stile'],
  ])('%s dopo l’aggiornamento: verifica non dice OK', (guasto, testo) => {
    expect(aggiorna().codice).toBe(0);
    scopeAssegnato();
    const r = lancia('verifica', '', guasto);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain(testo);
    expect(r.out).not.toContain('ESITO: OK');
  });

  it('account-console spento: "non provato", non OK', () => {
    writeFileSync(join(finto, 'temi'), 'arch|heyciar|no\nheyciar||si\nmaster||si\n');
    expect(aggiorna().codice).toBe(0);
    scopeAssegnato();
    const r = lancia('verifica');
    expect(r.out).toContain('realm arch: NON PROVATO');
    expect(r.out).not.toContain('realm arch: accesso OK');
    expect(r.out).toContain('Accessi NON PROVATI (provali a mano): arch');
  });
});

describe('programmi mancanti o in più', () => {
  beforeEach(() => expect(aggiorna().codice).toBe(0));
  const senzaUno = (scope: string) => writeFileSync(join(finto, 'clienti'), `${CLIENTI.split('\n').slice(0, 5).join('\n').replaceAll('|no|', `|${scope}|`)}\n`);

  it('verifica conta il programma mancante', () => {
    senzaUno('si');
    const r = lancia('verifica');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('mancano dei programmi in elenco: logs/onboard-cli');
  });

  it('permessi assegna gli altri e poi esce con errore', () => {
    senzaUno('no');
    const r = lancia('permessi', `SI\n${UTENTE}\n${PASSWORD}\n\n`);
    expect(r.codice, r.out).toBe(1);
    expect(file('assegnati').trim().split('\n')).toHaveLength(5);
    expect(r.out).toContain('mancano dei programmi');
  });

  it.each([
    ['', 6],
    ['ALTRI', 7],
  ])('un programma non in elenco serve una seconda conferma (risposta "%s")', (seconda, quanti) => {
    writeFileSync(join(finto, 'clienti'), `${CLIENTI}\narch|sconosciuto|no|ruoli\n`);
    const r = lancia('permessi', `SI\n${seconda}\n${UTENTE}\n${PASSWORD}\n\n`);
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('NON in elenco');
    expect(file('assegnati').trim().split('\n')).toHaveLength(quanti);
  });

  it('il codice OTP, se dato, passa solo dallo standard input', () => {
    const r = lancia('permessi', `SI\n${UTENTE}\n${PASSWORD}\n918273\n`);
    expect(r.codice, r.out).toBe(0);
    expect(file('login')).toContain('data-urlencode = "totp=918273"');
    expect(file('argv')).not.toContain('918273');
  });
});

describe('prima del fermo', () => {
  it('master non risponde 200 con la versione attuale: STOP senza fermare', () => {
    const r = aggiorna('http');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('con la versione attuale');
    senzaModifiche();
  });

  it.each([
    ['icu', 'ordinamento'],
    ['impostazioni', 'pg_db_role_setting'],
  ])('proprietà del database non ricreabili (%s): STOP senza fermare', (guasto, testo) => {
    const r = aggiorna(guasto);
    expect(r.codice).toBe(1);
    expect(r.out).toContain(testo);
    senzaModifiche();
  });

  it.each(['restore', 'conteggi', 'crea'])('prova di ripristino fallita (%s): niente versione nuova, database temporaneo eliminato', (guasto) => {
    const r = aggiorna(guasto);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('prova di ripristino non è riuscita');
    expect(immagine()).toBe(DIGEST);
    expect(repliche()).toBe('1');
    expect(database()).toEqual(['keycloak']);
    expect(file('argv')).not.toContain(`set image deploy/keycloak keycloak=${NUOVA}`);
  });

  it('prova riuscita: elimina solo il temporaneo; ritorna ricrea proprietario, codifica e permessi', () => {
    expect(aggiorna().codice).toBe(0);
    expect(database()).toEqual(['keycloak']);
    expect(file('sql').match(/^DROP DATABASE.*$/gm)).toEqual([expect.stringMatching(/"keycloak_prova_\d{14}_\d+"$/)]);
    writeFileSync(join(finto, 'sql'), '');
    expect(ritorna().codice).toBe(0);
    for (const t of ['CREATE DATABASE "keycloak" OWNER "kcutente"', "ENCODING 'UTF8'", "LC_COLLATE 'en_US.utf8'", 'REVOKE ALL ON DATABASE "keycloak" FROM PUBLIC', 'GRANT CONNECT ON DATABASE "keycloak" TO PUBLIC', 'TO "kcutente" WITH GRANT OPTION']) expect(file('sql')).toContain(t);
  });

  it('dump fallito: nessun .parziale lasciato', () => {
    expect(aggiorna('dump').codice).toBe(1);
    expect(creati().filter((n) => n.endsWith('.parziale'))).toEqual([]);
  });
});

describe('caduta di ssh e lanci doppi', () => {
  it('con tmux gira dentro la sessione, con il resoconto in un file a 600; segui lo rilegge', () => {
    expect(aggiorna().codice).toBe(0);
    expect(file('argv')).toMatch(/tmux new-session sudo env KC_AGG_PROTETTO=tmux .*aggiorna/);
    const log = creati().find((n) => n.startsWith('output-'))!;
    expect(statSync(join(agg(), log)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(agg(), log), 'utf8')).toContain('DUMP OK');
    expect(lancia('segui').out).toContain('DUMP OK');
    expect(lancia('segui', '', 'sessione').out).toContain('AGGANCIATO');
  });

  it('un segnale di disconnessione (HUP) non interrompe la procedura', () => {
    const r = aggiorna('hup');
    expect(r.codice, r.out).toBe(0);
    expect(stato()).toContain('FASE=aggiornato');
  });

  it('senza tmux usa un’unità di systemd-run', () => {
    const r = lancia('aggiorna', 'AGGIORNA\n', '', { KC_AGG_TMUX: 'assente' });
    expect(r.codice, r.out).toBe(0);
    expect(file('argv')).toContain('systemd-run --unit=keycloak-aggiorna-op');
    expect(stato()).toContain('FASE=aggiornato');
  });

  it.each(['aggiorna', 'ritorna'])('%s si rifiuta senza tmux e senza systemd-run', (comando) => {
    const r = lancia(comando, 'AGGIORNA\n', '', { KC_AGG_TMUX: 'assente', KC_AGG_SDRUN: 'assente' });
    expect(r.codice).toBe(1);
    expect(r.out).toContain('senza una sessione protetta');
    expect(existsSync(join(finto, 'argv'))).toBe(false);
  });

  it('una procedura già aperta o un blocco attivo fermano il secondo lancio', () => {
    expect(aggiorna('sessione').out).toContain('già una procedura aperta');
    mkdirSync(join(agg(), 'in-corso'), { recursive: true });
    writeFileSync(join(agg(), 'in-corso/pid'), `${process.pid}\n`);
    const r = aggiorna();
    expect(r.codice).toBe(1);
    expect(r.out).toContain('un altro lancio');
    expect(existsSync(join(finto, 'argv')) ? file('argv') : '').not.toMatch(/ (scale|set|patch) /);
  });
});

describe('ritorna in fase fermo', () => {
  beforeEach(() => {
    mkdirSync(agg(), { recursive: true });
    conStato(`VECCHIA_IMMAGINE=${DIGEST}\nVECCHIO_TAG=${VECCHIA}\nFASE=fermo\n`);
    writeFileSync(join(finto, 'repliche'), '0\n');
  });

  it('riaccende e lo dice con un ESITO', () => {
    const r = ritorna();
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('ESITO: OK Keycloak è tornato');
    expect(repliche()).toBe('1');
  });

  it('se la riaccensione fallisce esce con errore e si può rilanciare', () => {
    const r = ritorna('scala1');
    expect(r.codice, r.out).toBe(1);
    expect(stato()).toContain('FASE=fermo');
    expect(ritorna().codice).toBe(0);
  });
});

it('il log mostrato maschera i valori di Key (...)=(...)', () => {
  const r = aggiorna('avvio chiave');
  expect(r.out).toContain('Key (username, realm_id)=([nascosto])');
  expect(r.out).not.toContain('mario');
});

describe('pulisci', () => {
  beforeEach(() => {
    expect(aggiorna().codice).toBe(0);
    expect(ritorna().codice).toBe(0);
    writeFileSync(join(agg(), 'x.dump.parziale'), 'x');
    writeFileSync(join(agg(), 'log-1.txt'), 'x');
    writeFileSync(join(agg(), 'stato.precedente-1'), 'x');
    writeFileSync(join(finto, 'db/keycloak_parziale_20260101000000'), '');
  });

  it('senza CANCELLA non tocca nulla', () => {
    const r = lancia('pulisci', 'si\n');
    expect(r.codice).toBe(1);
    expect(creati()).toContain('log-1.txt');
    expect(database()).toHaveLength(3);
  });

  it('con CANCELLA toglie copie, resoconti e database messi da parte, mai quello in uso', () => {
    const r = lancia('pulisci', 'CANCELLA\n');
    expect(r.codice, r.out).toBe(0);
    expect(creati()).toEqual(['stato']);
    expect(database()).toEqual(['keycloak']);
  });

  it('salta un database ancora in uso', () => {
    lancia('pulisci', 'CANCELLA\n', 'inuso');
    expect(database()).toHaveLength(3);
  });

  it('dopo un aggiornamento serve una verifica riuscita', () => {
    conStato('FASE=aggiornato\n');
    const r = lancia('pulisci', 'CANCELLA\n');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('non ha una verifica riuscita');
    conStato('FASE=aggiornato\nVERIFICATA=si\n');
    expect(lancia('pulisci', 'CANCELLA\n').codice).toBe(0);
  });

  it('con un’operazione a metà non cancella', () => {
    conStato('FASE=nuova_avviata\n');
    const r = lancia('pulisci', 'CANCELLA\n');
    expect(r.codice).toBe(1);
    expect(creati()).toContain('log-1.txt');
  });
});

describe('verifica riuscita, conferma a mano e motivo dei login rotti', () => {
  const verificata = () => stato().match(/^VERIFICATA=(.*)$/m)?.[1];

  it('la scrive solo con esito buono; una verifica fallita la azzera, come ritorna', () => {
    expect(aggiorna().codice).toBe(0);
    expect(verificata()).toBe('no');
    scopeAssegnato();
    expect(lancia('verifica').codice).toBe(0);
    expect(verificata()).toBe('si');
    expect(lancia('verifica', '', 'http').codice).toBe(1);
    expect(verificata()).toBe('no');
    lancia('verifica');
    expect(ritorna().codice).toBe(0);
    expect(verificata()).toBe('no');
  });

  it('da controllare a mano: mai OK, e vale solo se Elia scrive PROVATO', () => {
    writeFileSync(join(finto, 'temi'), 'arch|heyciar|no\nheyciar||si\nmaster||si\n');
    expect(aggiorna().codice).toBe(0);
    scopeAssegnato();
    const r = lancia('verifica', '\n');
    expect(r.out).toContain('ESITO: DA CONTROLLARE A MANO: arch');
    expect(r.out).not.toContain('ESITO: OK');
    expect(verificata()).toBe('no');
    expect(lancia('pulisci', 'CANCELLA\n').codice).toBe(1);
    expect(lancia('verifica', 'PROVATO\n').codice).toBe(0);
    expect(verificata()).toBe('si');
  });

  it('rotto prima per il tema, 500 dopo: è un PROBLEMA', () => {
    expect(aggiorna('tema_arch').codice).toBe(0);
    scopeAssegnato();
    const r = lancia('verifica', '', 'pagina500');
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain("l'accesso al realm arch si è rotto");
  });

  it('il file con la versione vecchia è ripetuto nella nota finale', () => {
    expect(aggiorna().codice).toBe(0);
    scopeAssegnato();
    writeFileSync(join(casa, 'kc.yaml'), `image: ${VECCHIA}\n`);
    expect(lancia('verifica').out).toMatch(/ESITO: OK[\s\S]*correggi il file PRIMA di riavviare/);
  });

  it('un lancio rifiutato non lascia un resoconto vuoto e segui salta quelli vuoti', () => {
    aggiorna('sessione');
    expect(creati().filter((n) => n.startsWith('output-'))).toEqual([]);
    expect(aggiorna().codice).toBe(0);
    writeFileSync(join(agg(), 'output-99999999.log'), '');
    expect(lancia('segui').out).toContain('DUMP OK');
  });
});

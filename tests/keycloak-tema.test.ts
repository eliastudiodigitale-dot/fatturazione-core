// Tema di accesso del realm p-gestione e cornice per il riquadro dell'OTP (#188): lo script gira con k3s (kubectl), curl, psql e id finti, python3 vero.
// Nessun cluster, nessun Keycloak.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const SCRIPT = new URL('../scripts/vps/keycloak-tema/installa.sh', import.meta.url).pathname;
const TEMA = new URL('../scripts/vps/keycloak-tema/tema/login/', import.meta.url).pathname;
const PORTALE = 'https://gestione.example.org';
const PASSWORD = 'pa"ss\\word-SEGRETA';
const UTENTE = 'admin-RISERVATO';
const CSP_NUOVA = `frame-src 'self'; frame-ancestors 'self' ${PORTALE}; object-src 'none';`;
const REALM_PRIMA = {
  realm: 'p-gestione',
  loginTheme: null,
  displayName: 'Gestione',
  browserSecurityHeaders: { contentSecurityPolicy: "frame-src 'self'; frame-ancestors 'self'; object-src 'none';", xFrameOptions: 'SAMEORIGIN', xContentTypeOptions: 'nosniff' },
};

// I finti si guidano con ROTTO (elenco di guasti separati da spazio). Lo stato del "cluster" sta nei file di $F.
const FINTI: Record<string, string> = {
  id: 'if [ "$1" = -u ]; then case " $ROTTO " in *" utente "*) echo 1000 ;; *) echo 0 ;; esac; fi',
  sleep: 'exit 0',
  k3s: `rotto() { case " $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
shift; [ "$1" = -n ] && shift 2
C="$1"; shift
echo "kubectl $C $*" >> "$F/argv"
case "$C" in
  get) case "$*" in
      *clusterIP*) echo 10.43.0.9 ;;
      *ports*) echo 8080 ;;
      *volumeMounts*) printf 'dati=/opt/keycloak/data;'; rotto altro_volume && printf 'x=/opt/keycloak/themes/portale;'; [ -f "$F/montato" ] && printf 'tema-portale=/opt/keycloak/themes/portale;'; echo ;;
      *impronta*) cat "$F/montato" 2>/dev/null || true ;;
      *"-o yaml"*) echo "kind: Deployment" ;;
    esac ;;
  create) echo "kind: ConfigMap" ;;
  apply) cat >/dev/null; rotto configmap && exit 1; : > "$F/configmap" ;;
  patch) rotto patch && exit 1
    case "$*" in *'$patch'*) rm -f "$F/montato" ;; *) python3 -I -c 'import sys,json; d=json.loads(sys.argv[1]); print(d["spec"]["template"]["metadata"]["annotations"]["tema-portale/impronta"])' "\${@: -1}" > "$F/montato"; echo "\${@: -1}" > "$F/patch" ;; esac ;;
  rollout) case "$1" in
      status) for s in INT TERM; do rotto "segnale_$s" && [ -f "$F/montato" ] && kill -$s $PPID; done
        rotto avvio && [ -f "$F/montato" ] && exit 1; exit 0 ;;
      undo) rm -f "$F/montato" ;;
    esac ;;
  delete) rm -f "$F/configmap" ;;
  exec) case "$*" in
      *"name = 'p-gestione'"*) python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("loginTheme") or "")' "$F/realm.json" ;;
      *theme.properties*) rotto tema_assente && exit 1; [ -f "$F/montato" ] ;;
      *) printf 'arch|heyciar|si\\nmaster||si\\np-gestione|%s|si\\n' "$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("loginTheme") or "")' "$F/realm.json")" ;;
    esac ;;
esac`,
  curl: `rotto() { case " $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
echo "curl $*" >> "$F/argv"
tema() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("loginTheme") or "keycloak.v2")' "$F/realm.json"; }
corpo=""; intestazioni=""; uscita=""; prec=""
for a; do case "$prec" in --data-binary) corpo="\${a#@}" ;; -D) intestazioni="$a" ;; -o) uscita="$a" ;; esac; prec="$a"; done
case "$*" in
  */resources/*) printf 200 ;;
  */protocol/openid-connect/auth*)
    for a; do case "$a" in */realms/*) realm="\${a#*/realms/}" ;; esac; done; realm="\${realm%%/*}"
    t=keycloak.v2; [ "$realm" = arch ] && t=heyciar
    if [ "$realm" = p-gestione ]; then
      t=$(tema)
      python3 -I -c 'import json,sys
h=json.load(open(sys.argv[1]))["browserSecurityHeaders"]
print("Content-Security-Policy: "+h.get("contentSecurityPolicy","")+"\\r")
if h.get("xFrameOptions"): print("X-Frame-Options: "+h["xFrameOptions"]+"\\r")' "$F/realm.json" > "$intestazioni"
      rotto intestazioni && [ "$t" = portale ] && printf 'X-Frame-Options: DENY\\r\\n' >> "$intestazioni"
      rotto login_rotto && [ "$t" = portale ] && { printf 'errore\\n500'; exit 0; }
    else
      printf "Content-Security-Policy: frame-ancestors 'self';\\r\\nX-Frame-Options: SAMEORIGIN\\r\\n" > "$intestazioni"
      rotto altri_cambiati && [ "$(tema)" = portale ] && printf "Content-Security-Policy: frame-ancestors *;\\r\\n" > "$intestazioni"
    fi
    printf '<link href="/resources/ab1cd/login/%s/css/styles.css" rel="stylesheet" />\\n<form action="https://x/realms/%s/login-actions/authenticate">\\n200' "$t" "$realm" ;;
  *well-known*) if rotto http || { rotto fermo && [ -f "$F/montato" ]; }; then printf 000; else printf 200; fi ;;
  */protocol/openid-connect/token*) cat > "$F/login"; if rotto login; then echo '{"error":"invalid_grant"}'; else echo '{"access_token":"TOKENSEGRETO"}'; fi ;;
  *"-X PUT"*) cat >/dev/null; echo x >> "$F/put"
    if rotto scaduto1 && [ "$(wc -l < "$F/put" | tr -d ' ')" = 1 ]; then printf 401
    elif rotto scaduto2 && [ "$(wc -l < "$F/put" | tr -d ' ')" = 2 ]; then printf 401
    elif rotto put; then printf 403; else
      python3 -I -c 'import json,sys
a=json.load(open(sys.argv[1])); b=json.load(open(sys.argv[2])); a.update(b); json.dump(a,open(sys.argv[1],"w"))' "$F/realm.json" "$corpo"
      printf 204; fi ;;
  */clients*) cat >/dev/null; if rotto due_origini; then echo '[{"redirectUris":["https://a.example.org/x","https://b.example.org/y"]}]'; else echo '[{"redirectUris":["${PORTALE}/dashboard/callback"],"secret":"SEGRETOCLIENT"}]'; fi ;;
  */admin/realms/p-gestione*) cat >/dev/null; cp "$F/realm.json" "$uscita" ;;
esac`,
};

let comuni = '';
let dir = '';
let finto = '';
let casa = '';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

beforeAll(() => {
  comuni = mkdtempSync(join(tmpdir(), 'kc-tema-finti-'));
  for (const [nome, testo] of Object.entries(FINTI)) {
    writeFileSync(join(comuni, nome), `#!/usr/bin/env bash\n${testo}\n`);
    chmodSync(join(comuni, nome), 0o755);
  }
  // Su macOS non c'è sha256sum: uno equivalente.
  writeFileSync(join(comuni, 'sha256sum'), '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n');
  chmodSync(join(comuni, 'sha256sum'), 0o755);
});
afterAll(() => rmSync(comuni, { recursive: true, force: true }));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kc-tema-'));
  finto = join(dir, 'finto');
  casa = join(dir, 'casa');
  mkdirSync(finto);
  mkdirSync(casa);
  writeFileSync(join(finto, 'realm.json'), JSON.stringify(REALM_PRIMA));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function lancia(comando: string, ingresso = '', rotto = '') {
  const r = spawnSync('bash', comando ? [SCRIPT, comando] : [SCRIPT], {
    encoding: 'utf8',
    input: ingresso,
    env: { PATH: `${comuni}:${process.env.PATH}`, HOME: casa, F: finto, ROTTO: rotto, KC_TEMA_GIRI: '2', KC_TEMA_DIR: join(casa, 'keycloak-tema-stato') },
  });
  return { codice: r.status, out: `${r.stdout}${r.stderr}` };
}
const CREDENZIALI = `${UTENTE}\n${PASSWORD}\n123456\n`;
const installa = (rotto = '') => lancia('', `INSTALLA\n${CREDENZIALI}`, rotto);
const realm = () => JSON.parse(readFileSync(join(finto, 'realm.json'), 'utf8')) as typeof REALM_PRIMA & Record<string, unknown>;
const argv = () => (existsSync(join(finto, 'argv')) ? readFileSync(join(finto, 'argv'), 'utf8') : '');
const montato = () => existsSync(join(finto, 'montato'));
const stato = () => join(casa, 'keycloak-tema-stato');

describe('script del tema', () => {
  it('bash -n senza errori; sottocomando sconosciuto mostra l’uso', () => {
    expect(spawnSync('bash', ['-n', SCRIPT]).status).toBe(0);
    const r = lancia('boh');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('installa | ritorna | verifica');
  });

  it('non usa sudo (#208) e da utente normale si ferma senza toccare nulla', () => {
    expect(readFileSync(SCRIPT, 'utf8').split('\n').filter((r) => !r.trimStart().startsWith('#')).join('\n')).not.toMatch(/\bsudo\b/);
    const r = lancia('', 'INSTALLA\n', 'utente');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('root');
    expect(argv()).toBe('');
  });

  it('un comando solo: monta il tema in sola lettura, riavvia, cambia solo p-gestione e salva i valori di prima; nessun segreto a schermo o tra i parametri', () => {
    const r = installa();
    expect(r.out).toContain('ESITO: OK');
    expect(r.codice).toBe(0);
    expect(montato()).toBe(true);
    const patch = JSON.parse(readFileSync(join(finto, 'patch'), 'utf8')) as { spec: { template: { spec: { volumes: { configMap: { items: { path: string }[] } }[]; containers: { volumeMounts: { mountPath: string; readOnly: boolean }[] }[] } } } };
    expect(patch.spec.template.spec.containers[0]!.volumeMounts[0]).toMatchObject({ mountPath: '/opt/keycloak/themes/portale', readOnly: true });
    expect(patch.spec.template.spec.volumes[0]!.configMap.items.map((i) => i.path).sort()).toEqual(['login/messages/messages_it.properties', 'login/resources/css/portale.css', 'login/resources/fonts/portalesans.woff2', 'login/resources/js/fuoco.js', 'login/theme.properties']);
    expect(realm()).toMatchObject({ loginTheme: 'portale', internationalizationEnabled: true, supportedLocales: ['it'], defaultLocale: 'it', displayName: 'Gestione' });
    expect(realm().browserSecurityHeaders).toEqual({ contentSecurityPolicy: CSP_NUOVA, xFrameOptions: '', xContentTypeOptions: 'nosniff' });
    const prima = JSON.parse(readFileSync(join(stato(), 'realm-prima.json'), 'utf8')) as Record<string, unknown>;
    expect(prima).toMatchObject({ loginTheme: '', browserSecurityHeaders: REALM_PRIMA.browserSecurityHeaders });
    expect(statSync(stato()).mode & 0o777).toBe(0o700);
    expect(statSync(join(stato(), 'realm-prima.json')).mode & 0o777).toBe(0o600);
    for (const segreto of [PASSWORD, 'SEGRETA', UTENTE, 'TOKENSEGRETO', 'SEGRETOCLIENT']) {
      expect(r.out, segreto).not.toContain(segreto);
      expect(argv(), segreto).not.toContain(segreto);
    }
    // nessuna scrittura su altri realm
    expect(argv().split('\n').filter((l) => l.includes('-X PUT')).every((l) => l.endsWith('/admin/realms/p-gestione'))).toBe(true);
    expect(readdirSync(stato()).some((f) => f.startsWith('deployment-prima-'))).toBe(true);
  });

  it('rilanciato non riavvia, non richiede conferme e non sovrascrive i valori di prima', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'argv'));
    const r = lancia('', CREDENZIALI);
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('già installato: nessun riavvio');
    expect(argv()).not.toContain('kubectl patch');
    const prima = JSON.parse(readFileSync(join(stato(), 'realm-prima.json'), 'utf8')) as Record<string, unknown>;
    expect(prima).toMatchObject({ loginTheme: '' });
  });

  it('senza INSTALLA non tocca nulla', () => {
    const r = lancia('', 'no\n');
    expect(r.codice).toBe(1);
    expect(argv()).not.toMatch(/kubectl (patch|apply)|-X PUT/);
  });

  it('un altro volume già in quel percorso, o Keycloak che non risponde: si ferma prima', () => {
    for (const guasto of ['altro_volume', 'http']) {
      const r = installa(guasto);
      expect(r.codice, guasto).toBe(1);
      expect(argv(), guasto).not.toMatch(/kubectl (patch|apply)|-X PUT/);
    }
  });

  it('lo stato sta in un percorso fisso sotto /root, non in HOME', () => {
    expect(readFileSync(SCRIPT, 'utf8')).toContain('DIR="${KC_TEMA_DIR:-/root/keycloak-tema-stato}"');
  });

  it('il realm usa già il tema ma mancano i valori di prima: installa e ritorna si fermano senza toccare nulla e senza OK', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(stato(), 'realm-prima.json'));
    rmSync(join(finto, 'argv'));
    for (const [comando, ingresso] of [['', `INSTALLA\n${CREDENZIALI}`], ['ritorna', `RITORNA\n${CREDENZIALI}`]] as const) {
      const r = lancia(comando, ingresso);
      expect(r.codice, r.out).toBe(1);
      expect(r.out).toContain('manca');
      expect(r.out).not.toContain('ESITO: OK');
    }
    expect(argv()).not.toMatch(/kubectl (patch|apply|delete)|-X PUT/);
    expect(montato()).toBe(true);
  });

  it('accesso di amministratore scaduto al momento del ripristino: nuovo accesso e secondo tentativo, in installa e in ritorna', () => {
    const r = lancia('', `INSTALLA\n${CREDENZIALI}${CREDENZIALI}`, 'login_rotto scaduto2');
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('realm ripristinato');
    expect(realm().browserSecurityHeaders).toEqual(REALM_PRIMA.browserSecurityHeaders);
    rmSync(join(finto, 'put'));
    expect(lancia('', CREDENZIALI).codice).toBe(0);
    rmSync(join(finto, 'put'));
    const indietro = lancia('ritorna', `RITORNA\n${CREDENZIALI}${CREDENZIALI}`, 'scaduto1');
    expect(indietro.codice, indietro.out).toBe(0);
    expect(indietro.out).toContain('Riprovo con un nuovo accesso');
    expect(realm().browserSecurityHeaders).toEqual(REALM_PRIMA.browserSecurityHeaders);
  });

  it.each(['INT', 'TERM'])('%s durante il riavvio: toglie il volume, il realm non cambia', (segnale) => {
    const r = installa(`segnale_${segnale}`);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('Interrotto: tolgo il volume del tema');
    expect(r.out).toContain('ripartito senza il tema');
    expect(montato()).toBe(false);
    expect(realm()).toEqual(REALM_PRIMA);
    expect(argv()).not.toContain('-X PUT');
  });

  it('Keycloak fermo: ritorna toglie il volume solo se il realm non usa il tema', () => {
    writeFileSync(join(finto, 'montato'), 'vecchia');
    const r = lancia('ritorna', 'RITORNA\n', 'fermo');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('tolgo solo il volume');
    expect(montato()).toBe(false);
    expect(argv()).not.toContain('-X PUT');

    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'argv'));
    const modificato = lancia('ritorna', `RITORNA\n${CREDENZIALI}`, 'fermo');
    expect(modificato.codice, modificato.out).toBe(1);
    expect(modificato.out).toContain('risulta modificato');
    expect(argv()).not.toMatch(/kubectl (patch|delete)|-X PUT/);
    expect(montato()).toBe(true);
  });

  it('Keycloak non riparte: torna da solo alla configurazione di prima e il realm non cambia', () => {
    const r = installa('avvio');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('ripartito senza il tema');
    // patch inversa, non rollout undo né apply della copia salvata
    expect(argv()).toContain('"$patch":"delete"');
    expect(argv()).not.toMatch(/rollout undo|replace/);
    expect(montato()).toBe(false);
    expect(realm()).toEqual(REALM_PRIMA);
  });

  it('tema non visibile nel pod, accesso non riuscito o due indirizzi nel client: il realm non cambia', () => {
    for (const guasto of ['tema_assente', 'login', 'due_origini']) {
      const r = lancia('', `INSTALLA\n${CREDENZIALI}${CREDENZIALI}${CREDENZIALI}`, guasto);
      expect(r.codice, guasto).toBe(1);
      expect(realm(), guasto).toEqual(REALM_PRIMA);
    }
  });

  it.each(['login_rotto', 'intestazioni', 'altri_cambiati'])('controllo finale non superato (%s): il realm torna com’era', (guasto) => {
    const r = installa(guasto);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('realm ripristinato');
    expect(realm().loginTheme).toBe('');
    expect(realm().browserSecurityHeaders).toEqual(REALM_PRIMA.browserSecurityHeaders);
  });

  it('ritorna: rimette il realm com’era, poi toglie volume e ConfigMap', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'argv'));
    const r = lancia('ritorna', `RITORNA\n${CREDENZIALI}`);
    expect(r.codice, r.out).toBe(0);
    expect(realm().browserSecurityHeaders).toEqual(REALM_PRIMA.browserSecurityHeaders);
    expect(realm()).toMatchObject({ loginTheme: '', internationalizationEnabled: false, supportedLocales: [], defaultLocale: '' });
    expect(montato()).toBe(false);
    expect(existsSync(join(finto, 'configmap'))).toBe(false);
    const ordine = argv();
    expect(ordine.indexOf('-X PUT')).toBeLessThan(ordine.indexOf('kubectl patch'));
    expect(existsSync(join(stato(), 'realm-prima.json'))).toBe(false);
  });

  it('ritorna senza la conferma, o con il realm che non si ripristina, lascia il tema installato', () => {
    expect(installa().codice).toBe(0);
    expect(lancia('ritorna', 'no\n').codice).toBe(1);
    expect(lancia('ritorna', `RITORNA\n${CREDENZIALI}`, 'put').codice).toBe(1);
    expect(montato()).toBe(true);
    expect(existsSync(join(stato(), 'realm-prima.json'))).toBe(true);
  });

  it('verifica non modifica nulla', () => {
    const r = lancia('verifica');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('Volume del tema: assente');
    expect(argv()).not.toMatch(/kubectl (patch|apply|delete|rollout)|-X PUT/);
  });
});

describe('file del tema', () => {
  const testo = (f: string) => readFileSync(join(TEMA, f), 'utf8');

  it('eredita da keycloak.v2, tiene il suo foglio di stile e usa solo risorse incorporate', () => {
    expect(testo('theme.properties')).toMatch(/^parent=keycloak\.v2$/m);
    expect(testo('theme.properties')).toMatch(/^styles=css\/styles\.css css\/portale\.css$/m);
    const css = testo('resources/css/portale.css');
    expect(css).toContain('prefers-color-scheme:dark');
    expect(css).toContain('SIL Open Font License');
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/https?:|@import/);
    expect(statSync(join(TEMA, 'resources/fonts/portalesans.woff2')).size).toBeGreaterThan(10_000);
  });

  const esegui = (dentro: boolean) => {
    const inviati: unknown[] = [];
    const tasti: ((e: { key: string }) => void)[] = [];
    const window: Record<string, unknown> = { addEventListener: () => undefined };
    window.parent = dentro ? { postMessage: (d: unknown) => void inviati.push(d) } : window;
    const classi: string[] = [];
    runInNewContext(testo('resources/js/fuoco.js'), {
      window,
      document: { documentElement: { classList: { add: (c: string) => void classi.push(c) } }, getElementById: () => null, addEventListener: (_t: string, f: (e: { key: string }) => void) => void tasti.push(f) },
    });
    for (const f of tasti) for (const key of ['1', 'Escape', 'Enter']) f({ key });
    return { inviati, classi };
  };

  it('lo script del tema: nel riquadro Esc manda solo «chiudi», nessun tasto né codice; fuori dal riquadro non fa nulla', () => {
    expect(esegui(true)).toEqual({ inviati: [{ tipo: 'portale-otp', esito: 'chiudi' }], classi: ['in-riquadro'] });
    expect(esegui(false)).toEqual({ inviati: [], classi: [] });
  });
});

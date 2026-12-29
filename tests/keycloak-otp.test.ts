// Popup OTP su Keycloak (#213): scripts/vps/keycloak-otp/installa.sh gira con k3s (kubectl), curl, id e sleep finti e python3 vero.
// Il finto Keycloak tiene lo stato in $F. Nessun cluster, nessun Keycloak vero.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const SCRIPT = new URL('../scripts/vps/keycloak-otp/installa.sh', import.meta.url).pathname;
const PASSWORD = 'pa"ss\\word-AMMINISTRATORE';
const ADMIN = 'admin-RISERVATO';
const UTENTE = 'c01-UTENTE';
const SEGRETO = 'SegretoDelClientOTP123';
const CODICE = '654321';
const CODICE_ADMIN = '123456';
const CSP_PORTALE = "frame-src 'self'; frame-ancestors 'self' https://gestione.example.org; object-src 'none';";
const CSP_PRIMA = "frame-src 'self'; frame-ancestors 'self'; object-src 'none';";

const REALM = {
  realm: 'p-gestione',
  bruteForceProtected: true,
  permanentLockout: false,
  failureFactor: 5,
  waitIncrementSeconds: 60,
  maxFailureWaitSeconds: 900,
  minimumQuickLoginWaitSeconds: 60,
  quickLoginCheckMilliSeconds: 1000,
  maxDeltaTimeSeconds: 43200,
  maxSecondaryAuthFailures: 0,
  otpPolicyType: 'totp',
  otpPolicyDigits: 6,
  otpPolicyPeriod: 30,
  otpPolicyCodeReusable: false,
  browserSecurityHeaders: { contentSecurityPolicy: CSP_PORTALE, xFrameOptions: '', xContentTypeOptions: 'nosniff' },
};

const FLOCK = '#!/bin/sh\n[ "$1" = -n ] && shift\nexec python3 -I -c \'import fcntl, sys\nfcntl.flock(int(sys.argv[1]), fcntl.LOCK_EX | fcntl.LOCK_NB)\' "$1" 2>/dev/null\n';

const CURL = `#!/usr/bin/env python3
import sys, os, json, base64, re, urllib.parse
F = os.environ['F']
ROTTO = os.environ.get('ROTTO', '').split()
a = sys.argv[1:]
open(F + '/argv', 'a').write('curl ' + ' '.join(a) + chr(10))
method = None; data = None; out = None; w = None; dump = None; fail = False; heads = []; form = []; url = ''
i = 0
while i < len(a):
    x = a[i]
    if x == '-X': method = a[i+1]; i += 1
    elif x == '-K':
        for line in sys.stdin.read().splitlines():
            m = re.match(r'^(header|data-urlencode) = "(.*)"$', line)
            if not m: continue
            v = re.sub(r'\\\\(.)', r'\\1', m.group(2))
            (heads if m.group(1) == 'header' else form).append(v)
        i += 1
    elif x == '-H': heads.append(a[i+1]); i += 1
    elif x == '--data-binary': data = open(a[i+1][1:]).read(); i += 1
    elif x == '-o': out = a[i+1]; i += 1
    elif x == '-w': w = a[i+1]; i += 1
    elif x == '-D': dump = a[i+1]; i += 1
    elif x in ('--max-time', '--noproxy'): i += 1
    elif x == '-f': fail = True
    elif x.startswith('http://'): url = x
    i += 1
if method is None: method = 'POST' if (form or data is not None) else 'GET'
state = json.load(open(F + '/kc.json'))
def save(): json.dump(state, open(F + '/kc.json', 'w'))
def reply(code, body='', headers=None):
    if fail and code >= 400: sys.exit(22)
    if dump is not None: open(dump, 'w').write(''.join('%s: %s\\r\\n' % h for h in (headers or [])))
    text = body if isinstance(body, str) else json.dumps(body)
    if out is None: sys.stdout.write(text)
    elif out != '/dev/null': open(out, 'w').write(text)
    if w: sys.stdout.write(w.replace('\\\\n', chr(10)).replace('%{http_code}', '%03d' % code))
    sys.exit(0)
def jwt(c):
    e = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip('=')
    return e({'alg': 'RS256'}) + '.' + e(c) + '.FIRMA'
path = url.split('://', 1)[1]; path = path[path.index('/'):]
p = urllib.parse.urlsplit(path); path = p.path; query = dict(urllib.parse.parse_qsl(p.query))
formd = dict(f.split('=', 1) for f in form)
if path.startswith('/resources/'): reply(200)
if path.endswith('/.well-known/openid-configuration'):
    if 'http' in ROTTO: sys.stdout.write('000'); sys.exit(7)
    reply(200)
if path.endswith('/protocol/openid-connect/auth'):
    realm = path.split('/')[2]
    h = state['realm']['browserSecurityHeaders']
    theme = 'portale' if realm == 'p-gestione' else 'keycloak.v2'
    changed = 'gestione.example.org' not in h.get('contentSecurityPolicy', '')
    if realm == 'p-gestione':
        hs = [('Content-Security-Policy', h.get('contentSecurityPolicy', ''))]
        if h.get('xFrameOptions'): hs.append(('X-Frame-Options', h['xFrameOptions']))
        if 'login_rotto' in ROTTO and changed: reply(500, 'errore', hs)
    else:
        hs = [('Content-Security-Policy', 'frame-ancestors *;' if ('altri_cambiati' in ROTTO and changed) else "frame-ancestors 'self';")]
    reply(200, '<link href="/resources/ab/login/%s/css/styles.css" />' % theme + chr(10) + '<form action="https://x/realms/%s/login-actions/a">' % realm, hs)
if path == '/realms/master/protocol/openid-connect/token':
    if formd.get('grant_type') == 'refresh_token':
        if 'refresh_una' in ROTTO and not state.get('refresh_fallito'):
            state['refresh_fallito'] = True; save(); reply(400, {'error': 'invalid_grant'})
        if formd.get('refresh_token') != state.get('refresh'): reply(400, {'error': 'invalid_grant'})
    else:
        if 'login' in ROTTO: reply(401, {'error': 'invalid_grant'})
    state['n'] = state.get('n', 0) + 1
    state['token'] = 'ADMTOKEN%d' % state['n']; state['refresh'] = 'ADMREFRESH%d' % state['n']
    if os.path.exists(F + '/scaduti'): os.remove(F + '/scaduti')
    save()
    reply(200, {'access_token': state['token'], 'refresh_token': state['refresh']})
if path == '/realms/master/protocol/openid-connect/logout':
    open(F + '/fatti', 'a').write('ADMIN-LOGOUT' + chr(10)); reply(204)
def basic_ok():
    for h in heads:
        if h.startswith('Authorization: Basic '):
            cid, sec = base64.b64decode(h.split()[-1]).decode().split(':', 1)
            for c in state['clients']:
                if c['clientId'] == cid and c.get('secret') == sec and c.get('enabled'): return True
    return False
def tokens():
    c = {'azp': 'p-gestione-otp', 'sub': 'u-1'}
    if 'con_ruoli' in ROTTO: c['realm_access'] = {'roles': ['owner']}
    if 'azp_sbagliato' in ROTTO: c['azp'] = 'altro'
    d = {'access_token': jwt(c), 'refresh_token': 'OTPREFRESHSEGRETO'}
    if 'con_id_token' in ROTTO: d['id_token'] = 'x'
    return d
if path == '/realms/p-gestione/protocol/openid-connect/token':
    open(F + '/scaduti', 'w').close()
    open(F + '/fatti', 'a').write('PROVA %s' % ('con-codice' if 'otp' in formd else 'senza-codice') + chr(10))
    if not basic_ok(): reply(401, {'error': 'unauthorized_client'})
    if formd.get('username') != '${UTENTE}': reply(400, {'error': 'invalid_grant'})
    def fallito():
        state['errori'] = state.get('errori', 0) + 1; save(); reply(400, {'error': 'invalid_grant'})
    def riuscito():
        state['errori'] = 0; save(); reply(200, tokens())
    if state.get('errori', 0) >= state['realm']['failureFactor']:
        state['bloccato'] = True; fallito()
    if 'otp' not in formd:
        if 'negativa_token' in ROTTO: riuscito()
        fallito()
    if formd['otp'] != '${CODICE}': fallito()
    riuscito()
if path == '/realms/p-gestione/protocol/openid-connect/logout':
    open(F + '/fatti', 'a').write('LOGOUT-OTP' + chr(10))
    reply(500 if 'logout' in ROTTO else 204)
if not path.startswith('/admin/realms/p-gestione'): reply(404)
if ('Authorization: Bearer %s' % state.get('token')) not in heads or os.path.exists(F + '/scaduti'): reply(401, {'error': 'HTTP 401 Unauthorized'})
r = path[len('/admin/realms/p-gestione'):]
body = json.loads(data) if data else None
if method != 'GET': open(F + '/fatti', 'a').write('%s %s' % (method, r or '/') + chr(10))
def public(c): return dict((k, v) for k, v in c.items() if k not in ('def', 'opt'))
def client(cid):
    for c in state['clients']:
        if c['id'] == cid: return c
    reply(404)
if r == '':
    if method == 'GET': reply(200, state['realm'])
    if 'put_realm' in ROTTO: reply(403)
    state['realm'].update(body); save(); reply(204)
if r == '/authentication/flows':
    if method == 'GET': reply(200, state['flows'])
    state['flows'].append(dict(body, id='flusso-%d' % len(state['flows']))); state['exec'][body['alias']] = []; save(); reply(201)
m = re.match(r'^/authentication/flows/([^/]+)/executions/execution$', r)
if m:
    e = state['exec'][m.group(1)]
    e.append({'id': 'e%d' % len(e), 'providerId': body['provider'], 'index': len(e), 'level': 0, 'requirement': 'REQUIRED' if body['provider'] == 'direct-grant-validate-username' else 'DISABLED'}); save(); reply(201)
m = re.match(r'^/authentication/flows/([^/]+)/executions$', r)
if m:
    e = state['exec'].get(m.group(1))
    if e is None: reply(404)
    if method == 'GET': reply(200, e)
    cambiato = False
    for x in e:
        if x['id'] == body['id'] and not ('otp_disabled' in ROTTO and x['providerId'] == 'direct-grant-validate-otp'):
            cambiato = x['requirement'] != body['requirement']; x['requirement'] = body['requirement']
    save(); reply(202 if cambiato else 204)
m = re.match(r'^/authentication/flows/([^/]+)$', r)
if m and method == 'DELETE':
    for f in list(state['flows']):
        if f['id'] == m.group(1): state['flows'].remove(f); state['exec'].pop(f['alias'], None); save(); reply(204)
    reply(404)
if r == '/client-scopes': reply(200, [{'id': 's-basic', 'name': 'basic'}, {'id': 's-roles', 'name': 'roles'}])
if r == '/clients':
    if method == 'GET': reply(200, [public(c) for c in state['clients'] if c['clientId'] == query.get('clientId')])
    c = dict(body, id='cid-otp', secret='${SEGRETO}')
    if 'senza_override' in ROTTO: c['authenticationFlowBindingOverrides'] = {}
    c['def'] = c.pop('defaultClientScopes'); c['opt'] = c.pop('optionalClientScopes')
    if 'scope_in_piu' in ROTTO: c['def'] = c['def'] + ['roles']; c['opt'] = ['roles']
    state['clients'].append(c); save(); reply(201)
m = re.match(r'^/clients/([^/]+)(/.*)?$', r)
if m:
    c = client(m.group(1)); sub = m.group(2) or ''
    if sub == '':
        if method == 'GET': reply(200, public(c))
        if method == 'DELETE': state['clients'].remove(c); save(); reply(204)
        if 'secret' in body: reply(400)
        c.update(body); save(); reply(204)
    if sub == '/client-secret': reply(200, {'type': 'secret', 'value': c['secret']})
    n = {'s-basic': 'basic', 's-roles': 'roles'}
    ids = {'basic': 's-basic', 'roles': 's-roles'}
    mm = re.match(r'^/(default|optional)-client-scopes(?:/(.+))?$', sub)
    if mm:
        k = 'def' if mm.group(1) == 'default' else 'opt'
        if method == 'GET': reply(200, [{'id': ids[x], 'name': x} for x in c[k]])
        x = n[mm.group(2)]
        if method == 'DELETE': c[k] = [y for y in c[k] if y != x]
        elif x not in c[k]: c[k] = c[k] + [x]
        save(); reply(204)
reply(404)
`;

const K3S = `#!/usr/bin/env bash
rotto() { case " $ROTTO " in *" $1 "*) return 0 ;; esac; return 1; }
shift; [ "$1" = -n ] && shift 2
C="$1"; shift
echo "kubectl $C $*" >> "$F/argv"
case "$C" in
  get) case "$*" in
      *clusterIP*) echo 10.43.0.9 ;;
      *ports*) echo 8080 ;;
      "deployment fatturazione-core"*) printf 'docker.io/library/fatturazione-core:%s' "$(cat "$F/versione")" ;;
      --raw*/healthz) rotto malato && exit 1; echo ok ;;
      --raw*/readyz) rotto numerazione && exit 1; echo ok ;;
      "secret fatturazione-api-secrets"*) A="$*"; n=\${A##*.data \\"}; n=\${n%%\\"*}; cat "$F/secret/$n" 2>/dev/null; exit 0 ;;
    esac ;;
  patch) rotto patch && exit 1
    python3 -I -c 'import json,sys,os
d=json.load(sys.stdin)["data"]
for k,v in d.items():
    p=sys.argv[1]+"/secret/"+k
    if v is None:
        if os.path.exists(p): os.remove(p)
    else: open(p,"w").write(v)' "$F"; echo PATCH-SECRET >> "$F/fatti" ;;
  rollout) case "$1" in
      restart) echo RESTART >> "$F/fatti"; : > "$F/scaduti"; rm -rf "$F/pod"; cp -R "$F/secret" "$F/pod" ;;
      status) n=$(grep -c '^RESTART' "$F/fatti")
        for s in INT TERM; do rotto "segnale_$s" && [ "$n" = 1 ] && kill -$s $PPID; done
        rotto non_riparte && [ "$n" = 1 ] && exit 1; exit 0 ;;
    esac ;;
  exec) case "$*" in
      deploy/postgres*) printf 'arch||si\\nmaster||si\\np-gestione|portale|si\\n' ;;
      *"/nodejs/bin/node"*) if rotto pod_invalid_client; then echo invalid_client
        elif [ ! -f "$F/pod/KEYCLOAK_OTP_CLIENT_SECRET" ]; then echo variabili_assenti; else echo invalid_request; fi ;;
    esac ;;
esac
exit 0
`;

let comuni = '';
let dir = '';
let finto = '';
let casa = '';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

beforeAll(() => {
  comuni = mkdtempSync(join(tmpdir(), 'kc-otp-finti-'));
  const finti: Record<string, string> = {
    curl: CURL,
    k3s: K3S,
    id: '#!/bin/sh\nif [ "$1" = -u ]; then case " $ROTTO " in *" utente "*) echo 1000 ;; *) echo 0 ;; esac; fi\n',
    sleep: '#!/bin/sh\necho "$1" >> "$F/attese"\nexit 0\n',
    flock: FLOCK, // macOS non ha flock: stessa chiamata di sistema
  };
  for (const [nome, testo] of Object.entries(finti)) {
    writeFileSync(join(comuni, nome), testo);
    chmodSync(join(comuni, nome), 0o755);
  }
});
afterAll(() => rmSync(comuni, { recursive: true, force: true }));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kc-otp-'));
  finto = join(dir, 'finto');
  casa = join(dir, 'casa');
  mkdirSync(join(finto, 'secret'), { recursive: true });
  mkdirSync(join(casa, 'keycloak-tema-stato'), { recursive: true });
  writeFileSync(join(finto, 'versione'), '0.2.6');
  scriviKc();
  scriviTema(CSP_PRIMA);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function scriviKc(realm: Record<string, unknown> = REALM, portale: Record<string, unknown> = {}) {
  writeFileSync(join(finto, 'kc.json'), JSON.stringify({ realm, flows: [], exec: {}, clients: [{ id: 'cid-portale', clientId: 'p-gestione', directAccessGrantsEnabled: false, ...portale }] }));
}
function scriviTema(csp: string | undefined) {
  const f = join(casa, 'keycloak-tema-stato/realm-prima.json');
  if (csp === undefined) return rmSync(f, { force: true });
  writeFileSync(f, JSON.stringify({ realm: 'p-gestione', browserSecurityHeaders: { contentSecurityPolicy: csp, xFrameOptions: 'SAMEORIGIN' } }));
}

function lancia(comando: string, ingresso = '', rotto = '') {
  const r = spawnSync('bash', comando ? [SCRIPT, comando] : [SCRIPT], {
    encoding: 'utf8',
    input: ingresso,
    env: { PATH: `${comuni}:${process.env.PATH}`, HOME: casa, F: finto, ROTTO: rotto, KC_OTP_GIRI: '2', KC_OTP_DIR: join(casa, 'keycloak-otp-stato'), FATT_BASE: join(casa, 'fatturazione'), KC_TEMA_DIR: join(casa, 'keycloak-tema-stato') },
    timeout: 120_000,
  });
  return { codice: r.status, out: `${r.stdout}${r.stderr}` };
}
const CRED = `${ADMIN}\n${PASSWORD}\n${CODICE_ADMIN}\n`;
const INGRESSO = `${CRED}ATTIVA\n${UTENTE}\n${CODICE}\n`;
const installa = (rotto = '', ingresso = INGRESSO) => lancia('', ingresso, rotto);

interface Kc {
  realm: typeof REALM;
  flows: { id: string; alias: string }[];
  exec: Record<string, { providerId: string; requirement: string }[]>;
  clients: (Record<string, unknown> & { id: string; clientId: string; enabled?: boolean; def?: string[]; opt?: string[] })[];
  errori?: number;
  bloccato?: boolean;
}
const kc = () => JSON.parse(readFileSync(join(finto, 'kc.json'), 'utf8')) as Kc;
const otp = () => kc().clients.find((c) => c.clientId === 'p-gestione-otp');
const leggi = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const fatti = () => leggi(join(finto, 'fatti')).split('\n').filter(Boolean);
const argv = () => leggi(join(finto, 'argv'));
const secret = () => readdirSync(join(finto, 'secret')).sort();
const stato = (n = '') => join(casa, 'keycloak-otp-stato', n);
const intatti = () => {
  expect(secret()).toEqual([]);
  expect(kc().realm.browserSecurityHeaders).toEqual(REALM.browserSecurityHeaders);
};
const tolto = () => {
  expect(otp()).toBeUndefined();
  expect(kc().flows).toEqual([]);
  intatti();
};

describe('keycloak-otp/installa.sh', () => {
  it('sintassi, uso, niente sudo; da utente normale si ferma senza toccare nulla', () => {
    expect(spawnSync('bash', ['-n', SCRIPT]).status).toBe(0);
    expect(lancia('boh').out).toContain('installa | ritorna | verifica');
    expect(readFileSync(SCRIPT, 'utf8').split('\n').filter((r) => !r.trimStart().startsWith('#')).join('\n')).not.toMatch(/\bsudo\b/);
    const r = installa('utente');
    expect(r.codice).toBe(1);
    expect(r.out).toContain('root');
    expect(argv()).toBe('');
  });

  it('esecuzione pulita: flusso, client conforme e acceso dopo i controlli, due voci nel Secret, cornice tolta per ultima', () => {
    const r = installa();
    expect(r.out).toContain('ESITO: OK popup OTP attivo');
    expect(r.codice).toBe(0);
    const k = kc();
    expect(k.exec['otp-portale']!.map((e) => [e.providerId, e.requirement])).toEqual([['direct-grant-validate-username', 'REQUIRED'], ['direct-grant-validate-otp', 'REQUIRED']]);
    expect(otp()).toMatchObject({
      enabled: true, publicClient: false, directAccessGrantsEnabled: true, standardFlowEnabled: false, implicitFlowEnabled: false, serviceAccountsEnabled: false,
      fullScopeAllowed: false, consentRequired: false, redirectUris: [], webOrigins: [], def: ['basic'], opt: [],
      attributes: {
        'access.token.lifespan': '60', 'use.refresh.tokens': 'true', 'client.session.max.lifespan': '60',
        'oauth2.jwt.authorization.grant.enabled': 'false', 'external.token.enabled': 'false',
      },
      authenticationFlowBindingOverrides: { direct_grant: k.flows[0]!.id },
    });
    expect(secret()).toEqual(['KEYCLOAK_OTP_CLIENT_ID', 'KEYCLOAK_OTP_CLIENT_SECRET']);
    expect(Buffer.from(leggi(join(finto, 'secret/KEYCLOAK_OTP_CLIENT_SECRET')), 'base64').toString()).toBe(SEGRETO);
    expect(Buffer.from(leggi(join(finto, 'secret/KEYCLOAK_OTP_CLIENT_ID')), 'base64').toString()).toBe('p-gestione-otp');
    expect(k.realm.browserSecurityHeaders).toEqual({ contentSecurityPolicy: CSP_PRIMA, xFrameOptions: 'SAMEORIGIN', xContentTypeOptions: 'nosniff' });
    const f = fatti();
    const i = (x: string) => f.indexOf(x);
    // creato spento, provato con il codice e poi senza, quindi Secret, riavvio e per ultima la cornice
    expect(i('POST /clients')).toBeLessThan(i('PUT /clients/cid-otp'));
    expect(i('PUT /clients/cid-otp')).toBeLessThan(i('PROVA con-codice'));
    expect(i('LOGOUT-OTP')).toBeLessThan(i('PROVA senza-codice'));
    expect(i('PROVA senza-codice')).toBeLessThan(i('PATCH-SECRET'));
    expect(k.errori).toBe(1); // resta solo l'errore della prova senza codice
    expect(i('PATCH-SECRET')).toBeLessThan(i('RESTART'));
    expect(i('RESTART')).toBeLessThan(i('PUT /'));
    expect(f.at(-1)).toBe('ADMIN-LOGOUT');
    // nessuna scrittura fuori da p-gestione, nessun riavvio di Keycloak
    expect(argv()).not.toMatch(/admin\/realms\/(?!p-gestione)/);
    expect(argv()).not.toContain('deploy/keycloak ');
    expect(argv()).not.toContain('restart deployment/keycloak');
    expect(statSync(stato()).mode & 0o777).toBe(0o700);
    expect(statSync(stato('intestazioni-prima.json')).mode & 0o777).toBe(0o600);
    expect(r.out).toContain('maxSecondaryAuthFailures: 0');
  });

  it('segretezza: password, codici, token, segreto e nome utente mai a schermo, negli argomenti o nei file di stato', () => {
    const uscite = [installa(), lancia('verifica', CRED), lancia('ritorna', `RITORNA\n${CRED}`), installa('logout'), installa('', `${CRED}ATTIVA\n${UTENTE}\n000000\n111111\n`)].map((r) => r.out).join('\n');
    // solo le cartelle di stato degli script (in HOME il macOS lascia cache binarie sue)
    const file = [stato(), join(casa, 'keycloak-tema-stato')]
      .flatMap((d) => readdirSync(d).map((n) => readFileSync(join(d, n), 'utf8')))
      .join('\n');
    expect(file).toContain('contentSecurityPolicy');
    const segreti = [PASSWORD, 'AMMINISTRATORE', ADMIN, UTENTE, SEGRETO, Buffer.from(SEGRETO).toString('base64').slice(0, 20), Buffer.from(`p-gestione-otp:${SEGRETO}`).toString('base64').slice(0, 24), CODICE, CODICE_ADMIN, 'ADMTOKEN', 'ADMREFRESH', 'OTPREFRESHSEGRETO', 'eyJ'];
    for (const s of segreti) {
      expect(uscite, s).not.toContain(s);
      expect(argv(), s).not.toContain(s);
      expect(file, s).not.toContain(s);
    }
  });

  it('cornice: senza i valori di prima del tema, o se nominano un indirizzo, si mettono quelli predefiniti', () => {
    for (const csp of [undefined, CSP_PORTALE]) {
      scriviKc();
      scriviTema(csp);
      rmSync(stato(), { recursive: true, force: true });
      rmSync(join(finto, 'secret'), { recursive: true, force: true });
      mkdirSync(join(finto, 'secret'));
      const r = installa();
      expect(r.codice, r.out).toBe(0);
      expect(kc().realm.browserSecurityHeaders).toMatchObject({ contentSecurityPolicy: CSP_PRIMA, xFrameOptions: 'SAMEORIGIN' });
    }
  });

  it('rilanciato: niente doppioni, nessun riavvio, intestazioni di prima non sovrascritte', () => {
    expect(installa().codice).toBe(0);
    const prima = leggi(stato('intestazioni-prima.json'));
    rmSync(join(finto, 'fatti'));
    const r = installa();
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('nessun riavvio');
    expect(kc().flows).toHaveLength(1);
    expect(kc().clients).toHaveLength(2);
    expect(fatti().filter((x) => /^(POST|DELETE|PATCH|RESTART|PUT)/.test(x))).toEqual([]);
    expect(leggi(stato('intestazioni-prima.json'))).toBe(prima);
  });

  it('client o flusso esistenti ma diversi: elenca i campi e si ferma senza correggere', () => {
    expect(installa().codice).toBe(0);
    const k = kc();
    Object.assign(k.clients[1]!, { fullScopeAllowed: true, standardFlowEnabled: true });
    writeFileSync(join(finto, 'kc.json'), JSON.stringify(k));
    rmSync(join(finto, 'fatti'));
    const r = installa();
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('fullScopeAllowed');
    expect(r.out).toContain('standardFlowEnabled');
    expect(fatti().filter((x) => /^(POST|DELETE|PATCH|RESTART|PUT)/.test(x))).toEqual([]);
    k.clients.pop();
    k.exec['otp-portale']![1]!.requirement = 'DISABLED';
    writeFileSync(join(finto, 'kc.json'), JSON.stringify(k));
    const f = installa();
    expect(f.codice, f.out).toBe(1);
    expect(f.out).toContain('il flusso otp-portale esiste già ma è diverso');
    expect(kc().flows).toHaveLength(1);
  });

  it('scope in più alla creazione: si lasciano solo «basic» a client ancora spento', () => {
    const r = installa('scope_in_piu');
    expect(r.codice, r.out).toBe(0);
    expect(otp()).toMatchObject({ def: ['basic'], opt: [] });
  });

  it.each([
    ['otp_disabled', /non è quello atteso[\s\S]*direct-grant-validate-otp=DISABLED/],
    ['senza_override', /authenticationFlowBindingOverrides/],
    ['negativa_token', /GRAVE: senza codice OTP/],
    ['con_ruoli', /non è quello atteso \(con_ruoli\)/],
    ['con_id_token', /con_id_token/],
    ['azp_sbagliato', /\(azp\)/],
    ['logout', /non si chiude/],
  ])('%s: STOP, tolto ciò che ha creato, Secret e cornice intatti', (guasto, atteso) => {
    const r = installa(guasto);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toMatch(atteso);
    tolto();
    expect(fatti()).not.toContain('PATCH-SECRET');
    if (guasto === 'negativa_token') {
      expect(r.out).toContain('Client p-gestione-otp spento');
      expect(r.out).not.toContain('ESITO: OK');
      expect(fatti().indexOf('PROVA con-codice')).toBeLessThan(fatti().indexOf('PROVA senza-codice'));
    }
  });

  it('codice sbagliato due volte: si ferma e toglie ciò che ha creato', () => {
    const r = installa('', `${CRED}ATTIVA\n${UTENTE}\n000000\n111111\n`);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('non accettato due volte');
    expect(fatti().filter((x) => x === 'PROVA con-codice')).toHaveLength(2);
    tolto();
  });

  it('accesso di amministratore non rinnovabile a metà: lo richiede', () => {
    const r = installa('refresh_una', `${CRED}${CRED}ATTIVA\n${UTENTE}\n${CODICE}\n`);
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('è scaduto: serve rifarlo');
  });

  it.each([
    ['protezione spenta', { bruteForceProtected: false }, /protezione dai tentativi spenta/],
    ['blocco permanente', { permanentLockout: true }, /blocco permanente/],
    ['soglia bassa', { failureFactor: 3 }, /minore di 4/],
    ['codice riusabile', { otpPolicyCodeReusable: true }, /riusabile/],
    ['hotp', { otpPolicyType: 'hotp' }, /non è totp/],
    ['cifre', { otpPolicyDigits: 4 }, /cifre/],
  ])('realm non adatto (%s): STOP senza scrivere', (_, cambio, atteso) => {
    scriviKc({ ...REALM, ...cambio });
    const r = installa();
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toMatch(atteso);
    expect(fatti().filter((x) => /^(POST|DELETE|PATCH|RESTART|PUT)/.test(x))).toEqual([]);
  });

  it('maxSecondaryAuthFailures maggiore di zero: STOP senza scritture; direct grant acceso sul client del portale: STOP', () => {
    scriviKc({ ...REALM, maxSecondaryAuthFailures: 2 });
    const r = installa();
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toContain('maxSecondaryAuthFailures: 2');
    expect(r.out).toContain('disabilita l’utente in modo permanente');
    expect(r.out).toContain('«Maximum Secondary Authentication Failures», poi Save');
    expect(r.out).not.toContain('ATTIVA');
    expect(fatti().filter((x) => /^(POST|DELETE|PATCH|RESTART|PUT)/.test(x))).toEqual([]);
    scriviKc(REALM, { directAccessGrantsEnabled: true });
    const g = installa();
    expect(g.codice, g.out).toBe(1);
    expect(g.out).toContain('direct grant acceso');
  });

  it.each([
    ['portale 0.2.5', '0.2.5', '', /il popup c'è dalla 0\.2\.6/],
    ['portale che non risponde', '0.2.6', 'malato', /healthz/],
    ['Keycloak che non risponde', '0.2.6', 'http', /Keycloak non risponde/],
  ])('%s: STOP prima di toccare qualcosa', (_, versione, guasto, atteso) => {
    writeFileSync(join(finto, 'versione'), versione);
    const r = installa(guasto);
    expect(r.codice, r.out).toBe(1);
    expect(r.out).toMatch(atteso);
    expect(fatti()).toEqual([]);
  });

  it.each(['non_riparte', 'pod_invalid_client', 'segnale_INT', 'segnale_TERM'])('%s: Secret di prima, portale riavviato, client e flusso tolti', (guasto) => {
    const r = installa(guasto);
    expect(r.codice, r.out).not.toBe(0);
    expect(r.out).toContain('com\'era prima; portale riavviato');
    tolto();
    expect(fatti().filter((x) => x === 'RESTART')).toHaveLength(2);
  });

  it('con voci già presenti nel Secret e riavvio fallito: tornano i valori di prima', () => {
    for (const n of ['KEYCLOAK_OTP_CLIENT_ID', 'KEYCLOAK_OTP_CLIENT_SECRET']) writeFileSync(join(finto, 'secret', n), 'dmVjY2hpbw==');
    const r = installa('non_riparte');
    expect(r.codice, r.out).toBe(1);
    for (const n of secret()) expect(leggi(join(finto, 'secret', n))).toBe('dmVjY2hpbw==');
    expect(secret()).toHaveLength(2);
    expect(leggi(stato('nomi-gia-presenti'))).toBe('KEYCLOAK_OTP_CLIENT_ID\nKEYCLOAK_OTP_CLIENT_SECRET\n');
  });

  it('numerazione ferma: esito OK con avviso', () => {
    const r = installa('numerazione');
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('la numerazione è ferma');
    expect(r.out).toContain('ESITO: OK');
  });

  it.each(['login_rotto', 'altri_cambiati', 'put_realm'])('ultimo passo fallito (%s): PARZIALE, il popup resta e le intestazioni tornano', (guasto) => {
    const r = installa(guasto);
    expect(r.codice, r.out).toBe(3);
    expect(r.out).toContain('ESITO: PARZIALE');
    expect(otp()!.enabled).toBe(true);
    expect(secret()).toHaveLength(2);
    expect(kc().realm.browserSecurityHeaders).toEqual(REALM.browserSecurityHeaders);
  });

  it('ritorna: toglie le voci, riavvia, elimina client e poi flusso, rimette le intestazioni', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'fatti'));
    const r = lancia('ritorna', `RITORNA\n${CRED}`);
    expect(r.codice, r.out).toBe(0);
    tolto();
    expect(fatti()).toEqual(['PATCH-SECRET', 'RESTART', 'DELETE /clients/cid-otp', 'DELETE /authentication/flows/flusso-0', 'PUT /', 'ADMIN-LOGOUT']);
    expect(existsSync(stato('intestazioni-prima.json'))).toBe(false);
    // rilanciato: niente da fare
    rmSync(join(finto, 'fatti'));
    expect(lancia('ritorna', `RITORNA\n${CRED}`).codice).toBe(0);
    expect(fatti()).toEqual(['ADMIN-LOGOUT']);
    expect(lancia('ritorna', 'no\n').codice).toBe(1);
  });

  it('verifica: non modifica nulla', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'fatti'));
    const r = lancia('verifica', CRED);
    expect(r.codice, r.out).toBe(0);
    expect(r.out).toContain('ESITO: OK');
    expect(fatti()).toEqual(['ADMIN-LOGOUT']);
    rmSync(join(finto, 'secret'), { recursive: true });
    mkdirSync(join(finto, 'secret'));
    expect(lancia('verifica', CRED).codice).toBe(1);
  });

  it('soglia minima (4) e due lanci falliti: il terzo con il codice giusto riesce, senza blocchi', () => {
    scriviKc({ ...REALM, failureFactor: 4 });
    const sbagliati = `${CRED}ATTIVA\n${UTENTE}\n000000\n111111\n`;
    const primo = installa('', sbagliati);
    expect(primo.codice, primo.out).toBe(1);
    expect(primo.out).toContain('rientra con password e OTP');
    expect(primo.out).toContain('cambio password');
    expect(primo.out).toContain('già usato');
    expect(primo.out).toContain('installa.sh verifica');
    // un errore in più dal portale: tre in tutto, sotto la soglia
    const k = kc();
    k.errori = 3;
    writeFileSync(join(finto, 'kc.json'), JSON.stringify(k));
    const r = installa();
    expect(r.codice, r.out).toBe(0);
    expect(kc().errori).toBe(1);
    expect(kc().bloccato).toBeUndefined();
  });

  it('attesa tra le richieste: un secondo più della finestra di Keycloak, mai meno di 3', () => {
    scriviKc({ ...REALM, quickLoginCheckMilliSeconds: 7500 });
    expect(installa().codice).toBe(0);
    expect(leggi(join(finto, 'attese'))).toContain('9\n');
    scriviKc();
    rmSync(join(finto, 'attese'));
    expect(installa().codice).toBe(0);
    expect(leggi(join(finto, 'attese')).split('\n')).toContain('3');
  });

  it('cornice non cambiata (Keycloak rifiuta la modifica): lo dice e non riscrive il realm', () => {
    const r = installa('put_realm');
    expect(r.codice, r.out).toBe(3);
    expect(r.out).toContain('non sono state toccate');
    expect(r.out).not.toContain('rimesse com');
    expect(fatti().filter((x) => x === 'PUT /')).toHaveLength(1);
  });

  it('ritorna interrotto prima del riavvio: rilanciato, riavvia il portale prima di dire OK', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'secret'), { recursive: true });
    mkdirSync(join(finto, 'secret'));
    rmSync(join(finto, 'fatti'));
    const r = lancia('ritorna', `RITORNA\n${CRED}`);
    expect(r.codice, r.out).toBe(0);
    expect(fatti()[0]).toBe('RESTART');
    expect(r.out).toContain('ESITO: OK');
  });

  it("un'altra operazione in corso: installa e ritorna si fermano, verifica no", async () => {
    mkdirSync(join(casa, 'fatturazione/stato'), { recursive: true });
    const altra = spawn('python3', ['-I', '-c', 'import fcntl, sys, time\nf = open(sys.argv[1], "a")\nfcntl.flock(f, fcntl.LOCK_EX)\nprint(1, flush=True)\ntime.sleep(120)', join(casa, 'fatturazione/stato/blocco')]);
    try {
      await new Promise((ok) => altra.stdout.once('data', ok));
      for (const r of [installa(), lancia('ritorna', `RITORNA\n${CRED}`)]) {
        expect(r.codice, r.out).toBe(1);
        expect(r.out).toContain("un'altra operazione è in corso");
      }
      expect(fatti()).toEqual([]);
      expect(lancia('verifica', CRED).out).not.toContain("un'altra operazione");
    } finally {
      altra.kill();
    }
  });

  const sbagliati = `${CRED}ATTIVA\n${UTENTE}\n000000\n111111\n`;

  it('client rimasto acceso senza le voci nel Secret: se si ferma, lo spegne', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'secret'), { recursive: true });
    mkdirSync(join(finto, 'secret'));
    expect(otp()!.enabled).toBe(true);
    const r = installa('', sbagliati);
    expect(r.codice, r.out).toBe(1);
    expect(otp()!.enabled).toBe(false);
    expect(r.out).toContain('spento: il popup non è in uso');
  });

  it('popup in uso (voci nel Secret): se si ferma, il client resta acceso', () => {
    expect(installa().codice).toBe(0);
    rmSync(join(finto, 'fatti'));
    const r = installa('', sbagliati);
    expect(r.codice, r.out).toBe(1);
    expect(otp()!.enabled).toBe(true);
    expect(secret()).toHaveLength(2);
    expect(fatti().filter((x) => /^(POST|DELETE|PATCH|RESTART|PUT)/.test(x))).toEqual([]);
  });
});

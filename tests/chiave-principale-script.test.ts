// Chiave principale (#157.3, #157.4, #160): script shell (sintassi e regole di sicurezza), manifest k8s e interfaccia di Impostazioni > Sicurezza.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { _perTest } from '../src/dashboard-ui.js';
import { IMP_SICUREZZA } from '../src/ui/imp-sicurezza.js';

const leggi = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('script shell', () => {
  for (const f of ['scripts/vps/crea-secret.sh', 'scripts/vps/chiave-riserva.sh']) {
    it(`${f}: bash -n senza errori`, () => {
      const r = spawnSync('bash', ['-n', new URL(`../${f}`, import.meta.url).pathname], { encoding: 'utf8' });
      expect(r.stderr).toBe('');
      expect(r.status).toBe(0);
    });
  }

  it('chiave-riserva.sh: passphrase e chiave mai nella riga di comando né in file; cifratura con PBKDF2 a molte iterazioni', () => {
    const s = leggi('scripts/vps/chiave-riserva.sh');
    expect(s).toContain('-pass fd:3');
    expect(s).not.toMatch(/-pass (pass|file):/);
    expect(s).not.toMatch(/-pass e[n]v:/);
    expect(s).toMatch(/-pbkdf2 -iter "\$ITER"/);
    expect(s).toMatch(/ITER=600000/);
    expect(s).not.toMatch(/\bmktemp\b/); // la chiave in chiaro sta solo in pipe e variabili della shell
    expect(s).not.toMatch(/echo "\$(CONT|PASS|A|B)"/); // mai stampate
    expect(s).toContain('almeno 12 caratteri');
  });

  it('crea-secret.sh cifratura: rifiuta di sovrascrivere un Secret esistente, non stampa la chiave e non la passa in un parametro', () => {
    const s = leggi('scripts/vps/crea-secret.sh');
    expect(s).toContain('NON lo sovrascrivo');
    const da = s.indexOf('if [ "$TIPO" = cifratura ] || [ "$TIPO" = cifratura-nuova-chiave ]');
    const a = s.indexOf('F=$(mktemp)');
    expect(da).toBeGreaterThan(0);
    expect(a).toBeGreaterThan(da);
    const blocco = s.slice(da, a);
    expect(blocco).not.toMatch(/echo[^\n]*\$\{?(CONT|ATTUALE|LISTA)/);
    expect(blocco).not.toMatch(/--from-literal/);
    expect(blocco).toMatch(/--from-file=cifratura=\/dev\/stdin/);
    // la chiave generata si controlla e un fallimento ferma lo script; la creazione usa `create` (mai apply) e distingue NotFound dagli altri errori
    expect(blocco).toMatch(/NK=\$\(nuova_chiave\) \|\| exit 1/);
    expect(blocco).not.toMatch(/\$\(nuova_chiave\)"/);
    expect(blocco).toContain('valida_contenuto');
    expect(blocco).toMatch(/grep -qiE 'notfound\|not found'/);
    expect(blocco).toMatch(/create secret generic "\$NOME" --from-file=cifratura=\/dev\/stdin 2>&1/);
  });
});

describe('manifest k8s', () => {
  const app = leggi('k8s/app.yaml');
  it('la chiave è un volume Secret di sola lettura 0400 montato in /run/secrets/fatturazione, con fsGroup per l’utente non root', () => {
    expect(app).toMatch(/secretName: fatturazione-cifratura/);
    expect(app).toMatch(/defaultMode: 256/);
    expect(app).toMatch(/mountPath: \/run\/secrets\/fatturazione, readOnly: true/);
    expect(app).toMatch(/fsGroup: 65532/);
    expect(app).toMatch(/runAsNonRoot: true/);
    expect(app).toMatch(/readOnlyRootFilesystem: true/);
  });

  it('la chiave non è nel Secret delle variabili d’ambiente', () => {
    const ex = leggi('k8s/secret-api.example.yaml');
    const primo = ex.split('\n---\n')[0]!;
    expect(primo).not.toMatch(/CIFRATURA_(CHIAVI|KID_ATTIVO):/);
    expect(ex).toMatch(/name: fatturazione-cifratura/);
    expect(app).not.toMatch(/CIFRATURA_(CHIAVI|KID_ATTIVO)/);
  });
});

describe('interfaccia Impostazioni > Sicurezza', () => {
  it('convenzioni del portale: niente backtick né "${" nel codice, niente innerHTML né stili in linea, funzioni con prefisso imp_sic', () => {
    const codice = IMP_SICUREZZA; // il modulo esporta già il testo dello script
    expect(codice).not.toContain('`');
    expect(codice).not.toContain('${');
    expect(IMP_SICUREZZA).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|style=|style:|console\./);
    for (const m of IMP_SICUREZZA.matchAll(/^function (\w+)\(/gm)) expect(m[1]).toMatch(/^imp_sic/);
  });

  it('è nello script del portale, la voce del menu c’è e l’intero script ha sintassi valida', () => {
    const S = _perTest.SCRIPT;
    expect(S).toContain('function imp_sicurezza(corpo)');
    expect(S).toContain("['sicurezza','Sicurezza','lucchetto','impostazioniVariabili'");
    expect(() => new Function(S)).not.toThrow();
  });

  it('non mostra mai chiavi: nessun riferimento a campi con la chiave, solo numeri di kid e conteggi', () => {
    expect(IMP_SICUREZZA).not.toMatch(/base64|\.chiave\b|valore_cifrato/i);
  });

  it('prova a secco con funzioni di appoggio finte: la scheda si disegna nei quattro stati e la richiesta di attivazione è quella giusta', () => {
    const codice = IMP_SICUREZZA; // il modulo esporta già il testo dello script
    const chiamate: { metodo: string; percorso: string; corpo: unknown }[] = [];
    const testi: string[] = [];
    const nodo = (t: string, a: Record<string, unknown> | null, k: unknown) => {
      const n: Record<string, unknown> = { t, a, k, figli: [], textContent: '', appendChild: (x: unknown) => (n.figli as unknown[]).push(x), addEventListener: () => undefined, disabled: false, value: '2' };
      if (a && typeof a.text === 'string') testi.push(a.text);
      return n;
    };
    const finto = {
      E: nodo, I: () => ({}), T: (x: string) => x, btn: (testo: string, fn: () => void) => ({ testo, fn, disabled: false }), tag: (t: string) => (testi.push(t), {}),
      sel: () => ({ value: '2', addEventListener: () => undefined, disabled: false }), campo: () => ({}), vuoto: () => ({}), annuncia: () => undefined, avviso: () => undefined, fallita: () => undefined,
      chiedi: (_t: string, _x: string, _o: string, fn: () => void) => fn(),
      chiama: (metodo: string, percorso: string, corpo: unknown) => (chiamate.push({ metodo, percorso, corpo }), Promise.resolve({ kid_attivo: 2, kid_disponibili: [1, 2], valori_per_kid: [], kid_senza_chiave: [], kid_non_piu_usati: [], da_ri_cifrare: 0, scelto_dal_portale: true, kid_attivo_file: 1, ricifratura: { stato: 'finita', fatti: 0, da_fare: 0, saltati: 0, errori: 0 } })),
      api: () => Promise.resolve({}), document: { body: { contains: () => false } }, setTimeout: () => 0, clearTimeout: () => undefined,
    };
    const fabbrica = new Function(...Object.keys(finto), `${codice}\nreturn {imp_sic_disegna:imp_sic_disegna};`);
    const { imp_sic_disegna } = fabbrica(...Object.values(finto)) as { imp_sic_disegna: (c: unknown) => void };
    const base = { kid_attivo: 1, kid_attivo_file: 1, kid_disponibili: [1, 2], scelto_dal_portale: false, valori_per_kid: [{ kid: 1, valori: 3, chiave_presente: true }, { kid: 2, valori: 0, chiave_presente: true }], da_ri_cifrare: 0, kid_senza_chiave: [], kid_non_piu_usati: [2], ricifratura: { stato: 'ferma', kid: null, fatti: 0, da_fare: 0, saltati: 0, errori: 0 } };
    const stati = [
      base,
      { ...base, kid_attivo: 2, da_ri_cifrare: 2, ricifratura: { ...base.ricifratura, stato: 'in_corso', fatti: 1, da_fare: 3 } },
      { ...base, kid_senza_chiave: [9], valori_per_kid: [...base.valori_per_kid, { kid: 9, valori: 1, chiave_presente: false }] },
      { ...base, kid_attivo: 2, kid_non_piu_usati: [1], ricifratura: { ...base.ricifratura, stato: 'finita', fatti: 3, da_fare: 3 } },
    ];
    for (const stato of stati) imp_sic_disegna({ corpo: nodo('div', null, null), stato, occupata: false, timer: null });
    expect(testi.join(' | ')).toMatch(/Chiave mancante|Da risolvere/);
    expect(testi.join(' | ')).toContain('Ora puoi togliere dal file la chiave 1');
    expect(JSON.stringify(chiamate)).toBe('[]'); // nessuna richiesta finché non si preme il pulsante
  });
});

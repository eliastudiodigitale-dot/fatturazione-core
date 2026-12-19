// RBAC ridotto di elia (#157.7): la Role di k8s/rbac-elia.yaml è di sola lettura e non tocca i Secret né log, exec, port-forward.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const leggi = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const ATTIVO = leggi('k8s/rbac-elia.yaml')
  .split('\n')
  .filter((r) => !/^\s*#/.test(r))
  .join('\n');

describe('k8s/rbac-elia.yaml', () => {
  it('nessun accesso ai Secret, ai log, a exec, attach e port-forward, ai token e ai ruoli', () => {
    expect(ATTIVO).not.toMatch(/secrets/);
    expect(ATTIVO).not.toMatch(/pods\/(log|exec|attach|portforward)/);
    expect(ATTIVO).not.toMatch(/serviceaccounts\/token|\broles\b|rolebindings\b/);
    expect(ATTIVO).not.toMatch(/\*/);
  });

  it('solo verbi di lettura', () => {
    const verbi = [...ATTIVO.matchAll(/verbs:\s*\[([^\]]*)\]/g)].flatMap((m) => m[1]!.split(',').map((v) => v.trim()));
    expect(verbi.length).toBeGreaterThan(0);
    for (const v of verbi) expect(['get', 'list', 'watch'], v).toContain(v);
  });

  it('il ClusterRole legge solo il namespace platform', () => {
    expect(ATTIVO).toMatch(/resourceNames: \[platform\]/);
    expect(ATTIVO).toMatch(/resources: \[namespaces\]/);
  });

  it('la guida avverte del NOPASSWD, ha il ritorno indietro e il token non passa da una riga di comando', () => {
    const g = leggi('docs/sicurezza/rbac-elia.md');
    expect(g).toContain('NOPASSWD');
    expect(g).toContain('Tornare indietro');
    expect(g).toContain('kubectl auth can-i');
    expect(g).not.toMatch(/set-credentials[^\n]*--token/);
  });
});

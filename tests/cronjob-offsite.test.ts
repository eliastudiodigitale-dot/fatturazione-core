// CronJob offsite (#157.6): il token Telegram non compare mai negli argomenti di un processo. Controlli statici sul manifesto e sugli script.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const leggi = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const CRON = leggi('k8s/backup-offsite-cronjob.yaml');
const senzaCommenti = (t: string) => t.split('\n').filter((r) => !/^\s*#/.test(r)).join('\n');
const ATTIVO = senzaCommenti(CRON);

describe('k8s/backup-offsite-cronjob.yaml', () => {
  it('il token Telegram non è una variabile d\'ambiente né compare in nessun comando', () => {
    expect(ATTIVO).not.toMatch(/\$\{?TELEGRAM_BOT_TOKEN/);
    expect(ATTIVO).not.toMatch(/name:\s*TELEGRAM_BOT_TOKEN/); // nessun env con quel nome
    expect(ATTIVO).not.toMatch(/secretKeyRef:[^\n]*TELEGRAM/);
    expect(ATTIVO).not.toMatch(/wget/);
    expect(ATTIVO).not.toMatch(/api\.telegram\.org\/bot\$/); // mai l'indirizzo con il token in una riga di comando
    expect(ATTIVO).not.toMatch(/--post-data|-d "[^"]*token/i);
  });

  it('il token arriva da un file di un volume Secret 0400 con un solo elemento, e passa a curl dallo standard input', () => {
    expect(ATTIVO).toMatch(/secretName:\s*fatturazione-offsite-telegram/);
    expect(ATTIVO).toMatch(/defaultMode:\s*256/);
    const items = ATTIVO.match(/items:\n((?:\s+- \{key: [^\n]+\}\n?)+)/g) ?? [];
    expect(items.some((i) => (i.match(/key:/g) ?? []).length === 1 && i.includes('TELEGRAM_BOT_TOKEN'))).toBe(true);
    expect(ATTIVO).toMatch(/\| curl [^\n]*-K -/);
    expect(ATTIVO).toMatch(/printf 'url = "https:\/\/api\.telegram\.org\/bot%s\/sendMessage"/);
    expect(ATTIVO).toMatch(/\$\(cat \/telegram\/TELEGRAM_BOT_TOKEN\)/);
    expect(ATTIVO).toMatch(/2>\/dev\/null \|\| true/); // l'errore di curl non si mostra
  });

  it('il contenitore della copia non vede il token; quello dell\'avviso ha curl con impronta fissata', () => {
    const [offsite, avviso] = ATTIVO.split(/\n\s+- name: avviso\n/);
    expect(offsite).toContain('rclone/rclone');
    expect(offsite).not.toMatch(/TELEGRAM/);
    expect(avviso).toMatch(/image:\s*curlimages\/curl:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}/);
    expect(avviso).toMatch(/runAsNonRoot|readOnlyRootFilesystem: true/);
    // l'esito passa da un volume condiviso, scritto solo a fine copia
    expect(offsite).toContain("trap 'echo ko > /esito/esito' EXIT");
    expect(offsite).toMatch(/echo ok > \/esito\/esito\n\s+trap - EXIT/);
  });

  it('nessun manifesto di k8s/ mette TELEGRAM_BOT_TOKEN in una riga di comando', () => {
    for (const f of readdirSync(new URL('../k8s', import.meta.url)).filter((x) => x.endsWith('.yaml'))) {
      const t = senzaCommenti(leggi(`k8s/${f}`));
      expect(t, f).not.toMatch(/\$\{?TELEGRAM_BOT_TOKEN/);
    }
  });
});

describe('script', () => {
  it('crea-secret.sh: modo offsite-telegram con il solo token, e bash -n', () => {
    const f = new URL('../scripts/vps/crea-secret.sh', import.meta.url).pathname;
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    const s = leggi('scripts/vps/crea-secret.sh');
    expect(s).toContain('offsite-telegram) NOME=fatturazione-offsite-telegram');
    expect(s).toMatch(/elif \[ "\$TIPO" = offsite-telegram \]; then\n[^\n]*\n\s+chiedi TELEGRAM_BOT_TOKEN/);
  });

  it('log-backup.sh: legge il log del contenitore offsite e bash -n', () => {
    const f = new URL('../scripts/rilascio/log-backup.sh', import.meta.url).pathname;
    expect(spawnSync('bash', ['-n', f], { encoding: 'utf8' }).status).toBe(0);
    expect(leggi('scripts/rilascio/log-backup.sh')).toContain('logs "$p" -c offsite');
  });
});

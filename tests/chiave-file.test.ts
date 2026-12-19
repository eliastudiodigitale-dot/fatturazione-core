// Chiave principale letta da un file di sola lettura (#157.4, #160): permessi, formato, ripiego sull'ambiente, nessuna chiave nei messaggi.
// Le chiavi qui sono casuali a ogni esecuzione e vivono solo in una cartella temporanea del test: non sono segreti.
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analizzaFileChiavi, leggiFileChiavi, motivoPermessiNonSicuri } from '../src/chiave-file.js';
import { caricaConfig, riassuntoConfig } from '../src/config.js';
import { ENV_TEST } from './setup/env.js';

const cartella = mkdtempSync(join(tmpdir(), 'chiave-file-'));
afterAll(() => rmSync(cartella, { recursive: true, force: true }));

const chiave = () => randomBytes(32).toString('base64');
const K1 = chiave();
const K2 = chiave();
let n = 0;
/** Scrive un file di prova con i permessi dati e ne restituisce il percorso. */
function file(contenuto: string, mode = 0o400): string {
  const p = join(cartella, `f${++n}`);
  writeFileSync(p, contenuto, { mode: 0o600 });
  chmodSync(p, mode);
  return p;
}
const VALIDO = `CIFRATURA_CHIAVI=1:${K1}\nCIFRATURA_KID_ATTIVO=1\n`;
const MIO = { gid: 4242, gruppi: [4242, 100] };

describe('permessi del file', () => {
  const st = (mode: number, gid = 4242, isFile = true) => ({ mode, gid, isFile });

  it('0400 e 0600 passano; qualunque accesso per altri, o scrittura e esecuzione del gruppo, no', () => {
    expect(motivoPermessiNonSicuri(st(0o400), MIO)).toBeUndefined();
    expect(motivoPermessiNonSicuri(st(0o600), MIO)).toBeUndefined();
    for (const m of [0o004, 0o404, 0o444, 0o644, 0o666, 0o401, 0o407, 0o020, 0o420, 0o460, 0o410, 0o470]) {
      expect(motivoPermessiNonSicuri(st(m), MIO), m.toString(8)).toBeTypeOf('string');
    }
  });

  it('con fsGroup di k8s il file è 0440 del gruppo del pod: passa solo se il gruppo è del servizio', () => {
    expect(motivoPermessiNonSicuri(st(0o440, 4242), MIO)).toBeUndefined();
    expect(motivoPermessiNonSicuri(st(0o440, 100), MIO)).toBeUndefined(); // gruppo supplementare del processo
    expect(motivoPermessiNonSicuri(st(0o440, 0), MIO)).toMatch(/gruppo che non è del servizio/);
    expect(motivoPermessiNonSicuri(st(0o660, 4242), MIO)).toMatch(/gruppo può scriverlo/);
  });

  it('non è un file regolare: rifiutato', () => {
    expect(motivoPermessiNonSicuri(st(0o400, 4242, false), MIO)).toMatch(/file regolare/);
  });

  it('su un file vero: 0400 si legge, 0644 e 0604 no, e il messaggio non contiene la chiave', () => {
    expect(leggiFileChiavi(file(VALIDO, 0o400), { obbligatorio: true })).toEqual({ lista: `1:${K1}`, attiva: '1' });
    for (const m of [0o644, 0o604, 0o666]) {
      const p = file(VALIDO, m);
      let msg = '';
      try {
        leggiFileChiavi(p, { obbligatorio: true });
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg, m.toString(8)).toMatch(/CIFRATURA_FILE: rifiutato/);
      expect(msg).not.toContain(K1);
    }
  });

  it('una cartella al posto del file è rifiutata', () => {
    const d = join(cartella, 'cartella');
    mkdirSync(d);
    chmodSync(d, 0o700);
    expect(() => leggiFileChiavi(d, { obbligatorio: true })).toThrow(/CIFRATURA_FILE/);
  });

  it('un link simbolico verso un file 0400 si segue (i volumi Secret di k8s lo usano)', () => {
    const vero = file(VALIDO, 0o400);
    const link = join(cartella, `link${++n}`);
    symlinkSync(vero, link);
    expect(leggiFileChiavi(link, { obbligatorio: true })?.attiva).toBe('1');
  });
});

describe('formato del file', () => {
  it('commenti e righe vuote ammessi, virgolette semplici o doppie attorno al valore tolte, ordine libero', () => {
    const c = analizzaFileChiavi(`# chiavi\n\nCIFRATURA_KID_ATTIVO="2"\r\nCIFRATURA_CHIAVI='1:${K1},2:${K2}'\n`);
    expect(c).toEqual({ lista: `1:${K1},2:${K2}`, attiva: '2' });
  });

  it('righe sconosciute, voci ripetute, mancanti o vuote: errore con il numero di riga e senza valori', () => {
    const casi: [string, RegExp][] = [
      [`CIFRATURA_CHIAVI=1:${K1}\nALTRO=x\nCIFRATURA_KID_ATTIVO=1\n`, /riga 2 non riconosciuta/],
      [`CIFRATURA_CHIAVI=1:${K1}\nCIFRATURA_CHIAVI=1:${K1}\nCIFRATURA_KID_ATTIVO=1\n`, /ripetuta alla riga 2/],
      [`CIFRATURA_CHIAVI=1:${K1}\n`, /servono sia/],
      [`CIFRATURA_KID_ATTIVO=1\n`, /servono sia/],
      [`CIFRATURA_CHIAVI=\nCIFRATURA_KID_ATTIVO=1\n`, /vuota alla riga 1/],
      [`1:${K1}\n`, /riga 1 non riconosciuta/],
      ['', /servono sia/],
    ];
    for (const [testo, re] of casi) {
      let msg = '';
      try {
        analizzaFileChiavi(testo);
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(re);
      expect(msg).not.toContain(K1);
    }
  });

  it('file troppo grande rifiutato', () => {
    expect(() => leggiFileChiavi(file(`# ${'x'.repeat(5000)}\n${VALIDO}`), { obbligatorio: true })).toThrow(/troppo grande/);
  });
});

describe('configurazione: file, ambiente e ripiego', () => {
  const con = (extra: Record<string, string>) => caricaConfig({ ...ENV_TEST, ...extra });

  it('dal file: più chiavi, kid attivo, origine e percorso; il riassunto per i log non contiene chiavi', () => {
    const p = file(`CIFRATURA_CHIAVI=1:${K1},2:${K2}\nCIFRATURA_KID_ATTIVO=2\n`);
    const c = con({ CIFRATURA_FILE: p }).cifratura!;
    expect([...c.chiavi.keys()]).toEqual([1, 2]);
    expect(c.attiva).toBe(2);
    expect(c).toMatchObject({ origine: 'file', file: p, envIgnorata: false });
    const r = JSON.stringify(riassuntoConfig(con({ CIFRATURA_FILE: p })));
    expect(r).toContain('"cifraturaOrigine":"file"');
    expect(r).not.toContain(K1);
    expect(r).not.toContain(K2);
  });

  it('dal file valgono le stesse regole delle variabili: chiave non valida, kid attivo mancante; l’errore non cita la chiave', () => {
    for (const contenuto of [`CIFRATURA_CHIAVI=1:${K1.slice(0, 20)}\nCIFRATURA_KID_ATTIVO=1\n`, `CIFRATURA_CHIAVI=1:${K1}\nCIFRATURA_KID_ATTIVO=2\n`, `CIFRATURA_CHIAVI=1:${K1},2:${K1}\nCIFRATURA_KID_ATTIVO=1\n`]) {
      let msg = '';
      try {
        con({ CIFRATURA_FILE: file(contenuto) });
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/CIFRATURA_/);
      expect(msg).not.toContain(K1);
    }
  });

  it('se il file c’è, le variabili d’ambiente si ignorano (e si segnala) anche se diverse', () => {
    const p = file(VALIDO);
    const c = con({ CIFRATURA_FILE: p, CIFRATURA_CHIAVI: `7:${K2}`, CIFRATURA_KID_ATTIVO: '7' }).cifratura!;
    expect([...c.chiavi.keys()]).toEqual([1]);
    expect(c.envIgnorata).toBe(true);
  });

  it('senza file (percorso predefinito assente) valgono le variabili, con origine env: locale e prove', () => {
    const c = con({ CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: '1' }).cifratura!;
    expect(c).toMatchObject({ origine: 'env', attiva: 1 });
    expect(con({}).cifratura).toBeUndefined();
  });

  it('CIFRATURA_FILE impostato ma file assente: errore di avvio, nessun ripiego sull’ambiente', () => {
    expect(() => con({ CIFRATURA_FILE: join(cartella, 'non-esiste'), CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: '1' })).toThrow(/file non trovato/);
  });

  it('file con permessi larghi: errore di avvio, nessun ripiego sull’ambiente (fail closed)', () => {
    const p = file(VALIDO, 0o644);
    expect(() => con({ CIFRATURA_FILE: p, CIFRATURA_CHIAVI: `1:${K1}`, CIFRATURA_KID_ATTIVO: '1' })).toThrow(/rifiutato/);
  });
});

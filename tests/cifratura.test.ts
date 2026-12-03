// Cifratura a livello di campo (#54): round trip, manomissioni, AAD, indici, rotazione.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { creaCifratura, ErroreCifratura, normalizzaPerIndice } from '../src/cifratura.js';

const AAD = 'crm_clienti.email:123';
const chiavi = () => new Map<number, Buffer>([[1, randomBytes(32)]]);
const crea = () => creaCifratura({ chiavi: chiavi(), attiva: 1 });

describe('cifra e decifra', () => {
  it('tornano al valore di partenza', () => {
    const c = crea();
    const valori = ['mario@example.org', '', 'àèì òù € 漢字 🎉', 'x'.repeat(10 * 1024), 'con.punti.e.virgole'];
    for (const v of valori) expect(c.decifra(c.cifra(v, AAD), AAD)).toBe(v);
  });

  it('1000 cifrature dello stesso valore hanno 1000 IV distinti', () => {
    const c = crea();
    const iv = new Set<string>();
    for (let i = 0; i < 1000; i++) iv.add(c.cifra('stesso valore', AAD).split('.')[2]!);
    expect(iv.size).toBe(1000);
  });

  it('formato c1.<kid>.<iv>.<ct>.<tag>', () => {
    const c = crea();
    const p = c.cifra('ciao', AAD).split('.');
    expect(p).toHaveLength(5);
    expect(p[0]).toBe('c1');
    expect(p[1]).toBe('1');
    expect(Buffer.from(p[2]!, 'base64url')).toHaveLength(12);
    expect(Buffer.from(p[4]!, 'base64url')).toHaveLength(16);
  });

  it('due cifrature dello stesso valore sono diverse, ma con lo stesso indice', () => {
    const c = crea();
    const a = c.cifra('mario@example.org', AAD);
    const b = c.cifra('mario@example.org', AAD);
    expect(a).not.toBe(b);
    expect(c.indice('mario@example.org', 'email')).toBe(c.indice('mario@example.org', 'email'));
  });

  it('errori: tag, ct, AAD, formato', () => {
    const c = crea();
    const t = c.cifra('segreto', AAD);
    const p = t.split('.');
    const tocca = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
    expect(() => c.decifra([...p.slice(0, 4), tocca(p[4]!)].join('.'), AAD)).toThrow(ErroreCifratura);
    expect(() => c.decifra([...p.slice(0, 3), tocca(p[3]!), p[4]].join('.'), AAD)).toThrow(ErroreCifratura);
    expect(() => c.decifra(t, 'crm_clienti.email:124')).toThrow(ErroreCifratura);
    expect(() => c.decifra(t, '')).toThrow(ErroreCifratura);
    expect(() => c.cifra('x', '')).toThrow(ErroreCifratura);
    for (const male of ['', 'abc', 'c2.1.a.b.c', `c1.1.${p[2]}.${p[3]}`, `c1.01.${p[2]}.${p[3]}.${p[4]}`, `c1.2147483648.${p[2]}.${p[3]}.${p[4]}`, `c1.x.${p[2]}.${p[3]}.${p[4]}`, `c1.1.!!.${p[3]}.${p[4]}`, `c1.1.${p[2]}.${p[3]}.corto`]) {
      expect(() => c.decifra(male, AAD)).toThrow(ErroreCifratura);
    }
  });

  it('i messaggi d\'errore non contengono valore né chiavi', () => {
    const k = randomBytes(32);
    const c = creaCifratura({ chiavi: new Map([[1, k]]), attiva: 1 });
    const t = c.cifra('valore-riservato-xyz', AAD);
    let msg = '';
    try {
      c.decifra(t, 'altra-aad');
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).not.toBe('');
    expect(msg).not.toContain('valore-riservato-xyz');
    expect(msg).not.toContain(k.toString('hex'));
    expect(msg).not.toContain(k.toString('base64'));
    expect(msg).not.toContain(AAD);
  });
});

describe('normalizzazioni (valori letterali: non cambiare senza rigenerare gli indici)', () => {
  it('forme canoniche', () => {
    expect(normalizzaPerIndice('  Mario.Rossi@Example.ORG ', 'email')).toBe('mario.rossi@example.org');
    expect(normalizzaPerIndice('IT 01234567890', 'piva')).toBe('01234567890');
    expect(normalizzaPerIndice('it01234567890', 'piva')).toBe('01234567890');
    expect(normalizzaPerIndice(' rssmra80a01 h501u ', 'cf')).toBe('RSSMRA80A01H501U');
    expect(normalizzaPerIndice('+39 333 123 4567', 'telefono')).toBe('393331234567');
    expect(normalizzaPerIndice('0039 333 123 4567', 'telefono')).toBe('393331234567');
    expect(normalizzaPerIndice(' Example.ORG. ', 'dominio')).toBe('example.org');
    expect(normalizzaPerIndice('non-una-email', 'email')).toBeNull();
    expect(normalizzaPerIndice('   ', 'piva')).toBeNull();
  });
});

describe('indici', () => {
  const c = crea();
  it('email: maiuscole e spazi', () => {
    expect(c.indice('  Mario.Rossi@Example.ORG ', 'email')).toBe(c.indice('mario.rossi@example.org', 'email'));
  });
  it('P.IVA: prefisso IT e spazi', () => {
    expect(c.indice('IT 01234567890', 'piva')).toBe(c.indice('01234567890', 'piva'));
    expect(c.indice('it01234567890', 'piva')).toBe(c.indice('01234567890', 'piva'));
  });
  it('CF: maiuscolo e senza spazi', () => {
    expect(c.indice(' rssmra80a01 h501u ', 'cf')).toBe(c.indice('RSSMRA80A01H501U', 'cf'));
  });
  it('telefono: solo cifre, 00 come +', () => {
    expect(c.indice('+39 333 123 4567', 'telefono')).toBe(c.indice('393331234567', 'telefono'));
    expect(c.indice('0039-333-123-4567', 'telefono')).toBe(c.indice('+393331234567', 'telefono'));
  });
  it('dominio: minuscolo, senza punto finale', () => {
    expect(c.indice(' Example.ORG. ', 'dominio')).toBe(c.indice('example.org', 'dominio'));
  });
  it('22 caratteri base64url; valori diversi e tipi diversi danno indici diversi', () => {
    const i = c.indice('mario@example.org', 'email')!;
    expect(i).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(c.indice('luigi@example.org', 'email')).not.toBe(i);
    expect(c.indice('0123456789', 'telefono')).not.toBe(c.indice('0123456789', 'cf'));
  });
  it('valore non normalizzabile: null', () => {
    expect(c.indice('non-una-email', 'email')).toBeNull();
    expect(c.indice('', 'piva')).toBeNull();
    expect(c.indice('abc', 'telefono')).toBeNull();
    expect(c.indiciTutti('', 'cf')).toEqual([]);
  });
  it('chiavi diverse danno indici diversi (chiave indice distinta da quella di cifratura)', () => {
    const altra = crea();
    expect(altra.indice('mario@example.org', 'email')).not.toBe(c.indice('mario@example.org', 'email'));
  });
});

describe('rotazione', () => {
  it('si leggono i valori di entrambe le chiavi, la scrittura usa la attiva', () => {
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const vecchia = creaCifratura({ chiavi: new Map([[1, k1]]), attiva: 1 });
    const v1 = vecchia.cifra('dato vecchio', AAD);
    const nuova = creaCifratura({ chiavi: new Map([[1, k1], [2, k2]]), attiva: 2 });
    const v2 = nuova.cifra('dato nuovo', AAD);
    expect(nuova.kidDi(v1)).toBe(1);
    expect(nuova.kidDi(v2)).toBe(2);
    expect(nuova.decifra(v1, AAD)).toBe('dato vecchio');
    expect(nuova.decifra(v2, AAD)).toBe('dato nuovo');
    const tutti = nuova.indiciTutti('mario@example.org', 'email');
    expect(tutti).toHaveLength(2);
    expect(tutti[0]).toBe(vecchia.indice('mario@example.org', 'email'));
    expect(tutti).toContain(nuova.indice('mario@example.org', 'email'));
  });

  it('kid senza chiave: ErroreCifratura e verificaKid lo segnala', () => {
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const doppia = creaCifratura({ chiavi: new Map([[1, k1], [2, k2]]), attiva: 2 });
    const solo1 = creaCifratura({ chiavi: new Map([[1, k1]]), attiva: 1 });
    const t = doppia.cifra('x', AAD);
    expect(() => solo1.decifra(t, AAD)).toThrow(ErroreCifratura);
    expect(solo1.verificaKid([1, 2, 2, 3])).toEqual([2, 3]);
    expect(doppia.verificaKid([1, 2])).toEqual([]);
  });
});

describe('chiavi master', () => {
  it('non di 32 byte: errore', () => {
    for (const n of [0, 16, 31, 33, 64]) {
      expect(() => creaCifratura({ chiavi: new Map([[1, randomBytes(n)]]), attiva: 1 })).toThrow(ErroreCifratura);
    }
  });
  it('attiva assente, nessuna chiave, kid non valido: errore', () => {
    expect(() => creaCifratura({ chiavi: chiavi(), attiva: 2 })).toThrow(ErroreCifratura);
    expect(() => creaCifratura({ chiavi: new Map(), attiva: 1 })).toThrow(ErroreCifratura);
    expect(() => creaCifratura({ chiavi: new Map([[-1, randomBytes(32)]]), attiva: -1 })).toThrow(ErroreCifratura);
  });
  it('l\'errore non contiene la chiave', () => {
    const k = randomBytes(16);
    expect.assertions(3);
    try {
      creaCifratura({ chiavi: new Map([[1, k]]), attiva: 1 });
    } catch (e) {
      expect((e as Error).message).not.toBe('');
      expect((e as Error).message).not.toContain(k.toString('hex'));
      expect((e as Error).message).not.toContain(k.toString('base64'));
    }
  });
  it('kid oltre il tetto 2**31-1: errore', () => {
    expect(() => creaCifratura({ chiavi: new Map([[1e15, randomBytes(32)]]), attiva: 1e15 })).toThrow(ErroreCifratura);
    expect(() => creaCifratura({ chiavi: new Map([[2 ** 31, randomBytes(32)]]), attiva: 2 ** 31 })).toThrow(ErroreCifratura);
    expect(creaCifratura({ chiavi: new Map([[2 ** 31 - 1, randomBytes(32)]]), attiva: 2 ** 31 - 1 }).attiva).toBe(2 ** 31 - 1);
  });
});

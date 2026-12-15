// Testo dell'email della proforma (#103, #109): funzione pura. Tutti i valori sono di PROVA, nessun dato reale.
import { describe, expect, it } from 'vitest';
import { ErroreEmailProforma, costruisciEmailProforma, type DatiEmailProforma } from '../src/email-proforma.js';

const STUDIO = {
  ragione_sociale: 'STUDIO DI PROVA SRL',
  partita_iva: '12345678903',
  codice_fiscale: 'RSSMRA80A01H501U',
  indirizzo: 'Via di Prova 1',
  citta: 'Cittàdiprova',
  telefono: '+39 000 000 000',
  email: 'studio@esempio.test',
  iban: 'IT00X0000000000000000000000',
  testo_fiscale: 'Operazione senza IVA',
};
const dati = (extra: Partial<DatiEmailProforma> = {}): DatiEmailProforma => ({ numero: '05/2026', cliente: 'Cliente Prova SpA', progetto: 'Rendering villa', totale: 1234.5, studio: STUDIO, ...extra });

describe('costruisciEmailProforma', () => {
  it('oggetto esatto "Hai una nuova fattura proforma NN/anno"', () => {
    expect(costruisciEmailProforma(dati()).oggetto).toBe('Hai una nuova fattura proforma 05/2026');
    expect(costruisciEmailProforma(dati({ numero: '16/2027' })).oggetto).toBe('Hai una nuova fattura proforma 16/2027');
  });

  it('corpo: saluto, progetto, totale, riquadro bonifico con intestatario, IBAN e causale, firma', () => {
    const { html, testo } = costruisciEmailProforma(dati());
    expect(html).toContain('Buongiorno <strong>Cliente Prova SpA</strong>,');
    expect(html).toContain('rif. progetto <strong>Rendering villa</strong>');
    expect(html).toMatch(/Totale: <strong>1234,50\s€<\/strong>/);
    expect(html).toContain('Pagamento (bonifico)');
    expect(html).toContain('Intestatario: <strong>STUDIO DI PROVA SRL</strong>');
    expect(html).toContain('IBAN: <strong>IT00X0000000000000000000000</strong>');
    expect(html).toContain('Causale: <strong>Proforma 05/2026 Cliente Prova SpA</strong>');
    expect(html).toContain('Grazie!');
    // firma dai dati dello studio
    expect(html).toContain('+39 000 000 000 | studio@esempio.test');
    expect(html).toContain('Via di Prova 1, Cittàdiprova');
    expect(html).toContain('P.IVA 12345678903');
    expect(testo).toContain('Buongiorno Cliente Prova SpA,');
    expect(testo).toContain('Causale: Proforma 05/2026 Cliente Prova SpA');
    expect(testo).toContain('IBAN: IT00X0000000000000000000000');
    expect(testo).toContain('Totale: ');
  });

  it('senza note niente riquadro Note; con note il riquadro c’è e gli a capo diventano <br>', () => {
    expect(costruisciEmailProforma(dati()).html).not.toContain('>Note<');
    expect(costruisciEmailProforma(dati({ note: '   \n  ' })).html).not.toContain('>Note<');
    const r = costruisciEmailProforma(dati({ note: 'Prima riga\r\nSeconda riga\nTerza' }));
    expect(r.html).toContain('>Note<');
    expect(r.html).toContain('<div>Prima riga<br>Seconda riga<br>Terza</div>');
    expect(r.testo).toContain('Note:\nPrima riga\nSeconda riga\nTerza');
  });

  it('escape: le note non possono iniettare HTML o script', () => {
    const r = costruisciEmailProforma(dati({ note: '<script>alert(1)</script><img src=x onerror=alert(2)>\n"citato" & \'apice\'' }));
    expect(r.html).not.toContain('<script>');
    expect(r.html).not.toContain('<img');
    expect(r.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;<br>&quot;citato&quot; &amp; &#039;apice&#039;');
  });

  it('escape: nome del cliente, del progetto e dati dello studio, anche nella causale', () => {
    const cliente = 'Rossi "<b>Srl</b>" & C. <a href="https://evil.test">x</a>';
    const r = costruisciEmailProforma(dati({ cliente, progetto: '<i onmouseover=1>Villa</i>', studio: { ...STUDIO, ragione_sociale: 'Studio <u>X</u>', telefono: '<script>1</script>', iban: 'IT00"><b>' } }));
    for (const crudo of ['<b>Srl</b>', '<a href', '<i onmouseover', '<u>X</u>', '<script>', 'IT00"><b>']) expect(r.html, crudo).not.toContain(crudo);
    expect(r.html).toContain('Rossi &quot;&lt;b&gt;Srl&lt;/b&gt;&quot; &amp; C. &lt;a href=&quot;https://evil.test&quot;&gt;x&lt;/a&gt;');
    expect(r.html).toContain('Causale: <strong>Proforma 05/2026 Rossi &quot;&lt;b&gt;Srl');
    // l'unico tag <a> o <img> ammesso sarebbe del template: non ce ne sono
    expect(r.html).not.toMatch(/<a\s|<img|<script/);
  });

  it('un cliente con a capo non spezza l’oggetto, la causale né il testo', () => {
    const r = costruisciEmailProforma(dati({ cliente: 'Rossi\r\nBcc: spia@esempio.test' }));
    expect(r.oggetto).not.toMatch(/[\r\n]/);
    expect(r.html).toContain('Causale: <strong>Proforma 05/2026 Rossi Bcc: spia@esempio.test</strong>');
    expect(r.testo).toContain('Causale: Proforma 05/2026 Rossi Bcc: spia@esempio.test');
    expect(r.testo).not.toContain('Rossi\n');
  });

  it('le note stanno solo nel corpo: nessun riferimento al PDF e nessun link o immagine esterna', () => {
    const r = costruisciEmailProforma(dati({ note: 'Nota di prova' }));
    expect(r.html).not.toMatch(/https?:\/\//);
    expect(r.html).not.toMatch(/<img|<a\s|<script/);
  });

  it('nessun valore reale dello studio nel testo senza dati: intestatario e IBAN vengono solo dai parametri', () => {
    const r = costruisciEmailProforma(dati({ studio: { ...STUDIO, ragione_sociale: 'ALTRA RAGIONE', iban: 'IT99Z9999999999999999999999' } }));
    expect(r.html).toContain('ALTRA RAGIONE');
    expect(r.html).toContain('IT99Z9999999999999999999999');
    expect(r.html).not.toContain('STUDIO DI PROVA SRL');
    expect(r.html).not.toContain('IT00X0000000000000000000000');
  });

  it('IBAN scritto con spazi: nel messaggio compatto', () => {
    expect(costruisciEmailProforma(dati({ studio: { ...STUDIO, iban: 'IT00 X000 0000 0000 0000 0000 000' } })).html).toContain('IBAN: <strong>IT00X0000000000000000000000</strong>');
  });

  it('la firma salta le voci mancanti', () => {
    const r = costruisciEmailProforma(dati({ studio: { ragione_sociale: 'Solo Nome', iban: STUDIO.iban } }));
    expect(r.html).toContain('Solo Nome');
    expect(r.html).not.toContain('P.IVA');
    expect(r.html).not.toContain(' | ');
  });

  describe('fail closed', () => {
    const rifiuta = (extra: Partial<DatiEmailProforma>, codice: string) => {
      let e: unknown;
      try {
        costruisciEmailProforma(dati(extra));
      } catch (x) {
        e = x;
      }
      expect(e, codice).toBeInstanceOf(ErroreEmailProforma);
      expect((e as ErroreEmailProforma).codice).toBe(codice);
      return e as Error;
    };
    it('numero non nel formato NN/anno (anche con a capo)', () => {
      for (const numero of ['B1', '5', '05/26', '05/2026\nBcc: x@y.test', '']) rifiuta({ numero }, 'numero_non_valido');
    });
    it('cliente o progetto mancanti', () => {
      rifiuta({ cliente: '  ' }, 'cliente_mancante');
      rifiuta({ progetto: '' }, 'progetto_mancante');
    });
    it('totale non valido', () => {
      rifiuta({ totale: Number.NaN }, 'totale_non_valido');
      rifiuta({ totale: -1 }, 'totale_non_valido');
    });
    it('studio senza intestatario o IBAN: l’errore dice quale campo, non il valore', () => {
      const e = rifiuta({ studio: { ...STUDIO, iban: undefined } }, 'studio_incompleto');
      expect(e.message).toContain('iban');
      expect(e.message).not.toContain('STUDIO DI PROVA');
      rifiuta({ studio: { ...STUDIO, ragione_sociale: '' } }, 'studio_incompleto');
    });
  });
});

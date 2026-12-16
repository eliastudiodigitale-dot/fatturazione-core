// Testo dell'email "Copia di cortesia fattura NN/anno" (#111.3, #121, #130): funzione pura. Dati FINTI.
import { describe, expect, it } from 'vitest';
import { ErroreEmailCopia, costruisciEmailCopia } from '../src/email-fattura-copia.js';
import { COPIA_PDF_MAX_BYTE, decodificaPdf, nomeFileCopia } from '../src/fattura-copia.js';

const STUDIO = {
  ragione_sociale: 'Studio Prova',
  partita_iva: '12345678903',
  indirizzo: 'Via Studio 1, Roma',
  citta: 'Roma',
  telefono: '+39 06 0000 0000',
  email: 'info@studio-prova.example',
};

describe('costruisciEmailCopia', () => {
  it('oggetto, saluto, frasi del flusso n8n, firma dallo studio; niente immagini né link esterni', () => {
    const e = costruisciEmailCopia({ numero: '8/2026', cliente: 'Mario Rossi Srl', studio: STUDIO });
    expect(e.oggetto).toBe('Copia di cortesia fattura 8/2026');
    expect(e.html).toContain('Buongiorno Mario Rossi Srl,');
    expect(e.html).toContain('con la presente inoltro copia di cortesia della fattura');
    expect(e.html).toContain('<strong>n. 8/2026</strong>');
    expect(e.html).toContain('in allegato in formato PDF.');
    expect(e.html).toContain('La fattura elettronica è stata trasmessa tramite Sistema di Interscambio e sarà disponibile nel cassetto fiscale.');
    expect(e.html).toContain('Resto a disposizione per qualsiasi chiarimento.');
    expect(e.html).toContain('Grazie!');
    expect(e.html).toContain('Studio Prova');
    expect(e.html).toContain('P.IVA 12345678903');
    expect(e.html).not.toMatch(/<img|https?:\/\//i);
    expect(e.testo).toContain('Buongiorno Mario Rossi Srl,');
    expect(e.testo).toContain('con la presente inoltro copia di cortesia della fattura n. 8/2026, in allegato in formato PDF.');
    expect(e.testo).toContain('Studio Prova');
  });

  it('ogni valore è escapato nell’HTML; a capo e caratteri di controllo nel nome non entrano', () => {
    const e = costruisciEmailCopia({ numero: '8/2026', cliente: 'A <script>x</script> & "B"\nC', studio: { ...STUDIO, ragione_sociale: 'Studio <b>Prova</b>' } });
    expect(e.html).not.toContain('<script>');
    expect(e.html).toContain('A &lt;script&gt;x&lt;/script&gt; &amp; &quot;B&quot; C');
    expect(e.html).not.toContain('<b>Prova</b>');
  });

  it('numero non valido, cliente mancante e studio senza ragione sociale: errore con codice, mai il valore (fail closed)', () => {
    expect(() => costruisciEmailCopia({ numero: '8', cliente: 'X', studio: STUDIO })).toThrowError(ErroreEmailCopia);
    expect(() => costruisciEmailCopia({ numero: '8/2026\nBcc: a@b.c', cliente: 'X', studio: STUDIO })).toThrowError(/numero della fattura non valido/);
    expect(() => costruisciEmailCopia({ numero: '8/2026', cliente: '   ', studio: STUDIO })).toThrowError(/nome del cliente mancante/);
    try {
      costruisciEmailCopia({ numero: '8/2026', cliente: 'Mario', studio: { ...STUDIO, ragione_sociale: '' } });
      expect.unreachable();
    } catch (e) {
      expect((e as ErroreEmailCopia).codice).toBe('studio_incompleto');
      expect((e as Error).message).not.toContain('Mario');
    }
  });
});

describe('decodificaPdf', () => {
  const pdfDi = (byte: number): string => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(byte - 9, 0x20)]).toString('base64');

  it('un PDF valido si decodifica; il limite di 5 MB è incluso, un byte in più è 413', () => {
    const ok = decodificaPdf(Buffer.from('%PDF-1.4 finto').toString('base64'));
    expect(ok.subarray(0, 5).toString()).toBe('%PDF-');
    expect(decodificaPdf(pdfDi(COPIA_PDF_MAX_BYTE)).length).toBe(COPIA_PDF_MAX_BYTE);
    try {
      decodificaPdf(pdfDi(COPIA_PDF_MAX_BYTE + 1));
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ codice: 413, extra: { codice: 'pdf_troppo_grande' } });
    }
  });

  it('senza "%PDF-" in testa, base64 non valido o vuoto: 400 pdf_non_valido', () => {
    for (const x of [Buffer.from('<html>non un pdf</html>').toString('base64'), 'non-base64!!', '', 'abc', undefined, 42]) {
      try {
        decodificaPdf(x);
        expect.unreachable();
      } catch (e) {
        expect(e).toMatchObject({ codice: 400, extra: { codice: 'pdf_non_valido' } });
      }
    }
  });

  it('il nome del file è generato dal numero, mai da chi carica', () => {
    expect(nomeFileCopia({ numero: 8, anno: 2026 })).toBe('Fattura_8_2026.pdf');
  });
});

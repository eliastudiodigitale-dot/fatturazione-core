// Lettura del token ClickUp con prompt nascosto sul terminale (#148): i caratteri non vengono mai mostrati, il valore non si scrive né si stampa.
// Il token entra solo in questo processo (mai nell'ambiente di npm, npx o tsx). Parti con flusso iniettabile, così si provano senza terminale vero.

export interface FlussoIn {
  isTTY?: boolean;
  setRawMode?(raw: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(ev: 'data', f: (b: Buffer | string) => void): unknown;
  removeListener(ev: 'data', f: (b: Buffer | string) => void): unknown;
}
export interface FlussoOut {
  write(s: string): unknown;
}

/**
 * Chiede una riga nascosta. Solo da terminale vero (raw mode): senza TTY rifiuta, perché non si può nascondere l'input.
 * Backspace cancella, Invio conferma, Ctrl+C e Ctrl+D annullano (rifiuta con 'annullato'). Un incolla con più caratteri in un colpo solo è gestito.
 * Il prompt va sull'output; nessun carattere del token vi arriva mai, nemmeno come asterischi.
 */
export function leggiNascosto(domanda: string, input: FlussoIn, output: FlussoOut): Promise<string> {
  return new Promise((ok, ko) => {
    if (!input.isTTY || typeof input.setRawMode !== 'function') {
      ko(new Error('senza_terminale'));
      return;
    }
    let testo = '';
    output.write(domanda);
    const fine = (f: () => void) => {
      input.removeListener('data', alDato);
      input.setRawMode?.(false);
      input.pause();
      output.write('\n');
      f();
    };
    function alDato(b: Buffer | string) {
      for (const c of b.toString('utf8')) {
        if (c === '\r' || c === '\n') return fine(() => ok(testo));
        if (c === '\u0003' || c === '\u0004') return fine(() => ko(new Error('annullato')));
        if (c === '\u007f' || c === '\b') testo = testo.slice(0, -1);
        else if (c >= ' ') testo += c;
      }
    }
    input.setRawMode(true);
    input.resume();
    input.on('data', alDato);
  });
}

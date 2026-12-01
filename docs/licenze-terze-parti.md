# Componenti di terze parti incorporati nel portale

Nessuna libreria esterna a runtime e nessuna risorsa caricata da internet (la CSP del portale non lo ammette): font e icone sono incorporati nei file generati `src/ui/font.ts` e `src/ui/icone.ts`.

| Componente | Uso | Licenza |
|---|---|---|
| **Inter** (variabile, sottoinsieme latino) © The Inter Project Authors, https://github.com/rsms/inter | carattere del portale, incorporato come data URI in `src/ui/font.ts` | SIL Open Font License 1.1, https://openfontlicense.org |
| **Lucide** (sottoinsieme di 67 icone) © Lucide Contributors, https://lucide.dev; derivate da Feather © Cole Bemis | icone, in `src/ui/icone.ts` | ISC License (testo sotto) |

Testo della ISC License (Lucide): *Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.*

Come rigenerare i file: si scaricano i pacchetti npm `@fontsource-variable/inter` e `lucide-static` in una cartella fuori dal progetto e si legge il sottoinsieme (nessuna dipendenza del progetto). L'elenco delle icone è la mappa `nomi` dello script di generazione; per aggiungerne una si estende la mappa e si rigenera.

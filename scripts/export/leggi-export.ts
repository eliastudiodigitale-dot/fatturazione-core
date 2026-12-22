// Lettura sul Mac dei file dell'archivio su B2 già scaricati in una cartella (#156, #169): verifica la catena di hash, decifra e, solo se richiesto,
// scrive il JSONL in chiaro. Non parla con B2 né col servizio.
//   npm run export:leggi -- <cartella> [--copia <file.enc>] [--parziale] [--scrivi <cartella di uscita>]
// La chiave si prende dalla copia di riserva cifrata (--copia: chiede la passphrase) oppure si digita (riga "kid:base64[,kid:base64]").
// Passphrase e chiave si chiedono nascoste: mai negli argomenti, mai stampate, mai scritte su disco.
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analizzaFileChiavi } from '../../src/chiave-file.js';
import { analizzaFile, creaCifratura, type Cifratura } from '../../src/cifratura.js';
import { analizzaCifratura } from '../../src/config.js';
import { leggiNascosto } from '../locale/chiedi-chiave-nascosta.js';

/** Le stesse regole di scripts/vps/chiave-riserva.sh: openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt. */
const ITERAZIONI = 600_000;

export function apriCopiaRiserva(file: Buffer, passphrase: string): string {
  if (file.length < 32 || file.subarray(0, 8).toString('latin1') !== 'Salted__') throw new Error('il file non è una copia di riserva cifrata');
  const k = pbkdf2Sync(passphrase, file.subarray(8, 16), ITERAZIONI, 48, 'sha256');
  try {
    const d = createDecipheriv('aes-256-cbc', k.subarray(0, 32), k.subarray(32, 48));
    return Buffer.concat([d.update(file.subarray(16)), d.final()]).toString('utf8');
  } catch {
    throw new Error('passphrase sbagliata o file danneggiato');
  }
}

/** Dal testo di due righe della chiave (copia di riserva) o dalla sola lista digitata. */
export function cifraturaDaTesto(testo: string): Cifratura {
  if (testo.includes('CIFRATURA_')) {
    const c = analizzaFileChiavi(testo);
    return creaCifratura(analizzaCifratura(c.lista, c.attiva));
  }
  const lista = testo.trim();
  return creaCifratura(analizzaCifratura(lista, lista.split(':')[0]!));
}

interface FileLetto {
  nome: string;
  flusso: string;
  sequenza: number;
  precedente: string | null;
  hash: string;
  chiaro: string;
  righe: number;
}

export interface FlussoVerificato {
  flusso: string;
  primo: number;
  ultimo: number;
  file: number;
  /** Righe JSON in chiaro, in ordine di file. */
  righe: string[];
}
export interface Verifica {
  errori: string[];
  avvisi: string[];
  flussi: FlussoVerificato[];
}

const RE_NOME = /^(\d{10})-([0-9a-f]{16})\.jsonl\.enc$/;

export function verificaCartella(cartella: string, cif: Cifratura, o: { parziale?: boolean } = {}): Verifica {
  const errori: string[] = [];
  const avvisi: string[] = [];
  const letti: FileLetto[] = [];
  const percorsi = (readdirSync(cartella, { recursive: true }) as string[]).filter((p) => p.endsWith('.enc') && p.includes('.jsonl')).sort();
  for (const p of percorsi) {
    const dati = readFileSync(join(cartella, p));
    const hash = createHash('sha256').update(dati).digest('hex');
    const nome = basename(p);
    const m = RE_NOME.exec(nome);
    if (m && m[2] !== hash.slice(0, 16)) errori.push(`${p}: ALTERATO (il contenuto non corrisponde al nome)`);
    let aperto: ReturnType<Cifratura['decifraFile']>;
    try {
      analizzaFile(dati);
      aperto = cif.decifraFile(dati);
    } catch (e) {
      errori.push(`${p}: non si apre (${(e as Error).message}): alterato, incompleto o chiave sbagliata`);
      continue;
    }
    const h = aperto.intestazione;
    const chiaro = aperto.chiaro.toString('utf8');
    const righe = chiaro.split('\n').filter(Boolean).length;
    if (righe !== h.righe) errori.push(`${p}: il numero di righe non corrisponde all'intestazione`);
    if (m && Number(m[1]) !== h.sequenza) errori.push(`${p}: FUORI ORDINE (il nome dice file ${Number(m[1])}, il contenuto ${Number(h.sequenza)}: rinominato o scambiato)`);
    if (!m) avvisi.push(`${p}: nome non riconosciuto, controllo solo il contenuto`);
    letti.push({ nome: p, flusso: String(h.flusso), sequenza: Number(h.sequenza), precedente: h.precedente === null ? null : String(h.precedente), hash, chiaro, righe });
  }
  if (percorsi.length === 0) errori.push('nessun file .jsonl.enc nella cartella');

  const flussi: FlussoVerificato[] = [];
  for (const flusso of [...new Set(letti.map((x) => x.flusso))].sort()) {
    // Lo stesso file scaricato due volte conta una volta.
    const unici = [...new Map(letti.filter((x) => x.flusso === flusso).map((x) => [x.hash, x])).values()];
    const per = new Map<number, FileLetto[]>();
    for (const x of unici) per.set(x.sequenza, [...(per.get(x.sequenza) ?? []), x]);
    const numeri = [...per.keys()].sort((a, b) => a - b);
    const primo = numeri[0]!;
    const ultimo = numeri.at(-1)!;
    const scelti = new Map<number, FileLetto[]>();
    // Dall'ultimo al primo: il file valido di un numero è quello che il successivo indica come precedente. Gli altri sono doppioni di un tentativo interrotto.
    let dopo: FileLetto[] | undefined;
    for (let n = ultimo; n >= primo; n--) {
      const gruppo = per.get(n);
      if (!gruppo) {
        errori.push(`${flusso}: MANCA il file numero ${n}`);
        dopo = undefined;
        continue;
      }
      if (!dopo) {
        scelti.set(n, gruppo);
        if (gruppo.length > 1) avvisi.push(`${flusso}: ${gruppo.length} file per il numero ${n}, nessun successivo dice quale è quello confermato: li leggo tutti`);
      } else {
        const attesi = new Set(dopo.map((x) => x.precedente));
        const validi = gruppo.filter((x) => attesi.has(x.hash));
        if (validi.length === 0) errori.push(`${flusso}: catena INTERROTTA tra i file ${n} e ${n + 1} (il file ${n} giusto manca o è alterato)`);
        if (validi.length > 1 || attesi.size > 1) errori.push(`${flusso}: catena BIFORCATA al numero ${n + 1}`);
        for (const x of gruppo.filter((y) => !attesi.has(y.hash) && validi.length > 0)) avvisi.push(`${x.nome}: doppione non collegato alla catena, ignorato`);
        scelti.set(n, validi.length > 0 ? validi : gruppo);
      }
      dopo = scelti.get(n);
    }
    if (primo > 1) {
      if (o.parziale) avvisi.push(`${flusso}: inizio parziale dichiarato, controllo dal file numero ${primo}`);
      else errori.push(`${flusso}: MANCA l'inizio (il primo file è il numero ${primo}); se hai scaricato solo una parte usa --parziale`);
    } else if (per.get(1)!.some((x) => x.precedente !== null)) errori.push(`${flusso}: il file numero 1 ha un precedente: catena alterata`);
    const inOrdine = [...scelti.entries()].sort(([a], [b]) => a - b).flatMap(([, x]) => x);
    flussi.push({ flusso, primo, ultimo, file: inOrdine.length, righe: inOrdine.flatMap((x) => x.chiaro.split('\n').filter(Boolean)) });
  }
  return { errori, avvisi, flussi };
}

/** La catena non può accorgersi di ciò che manca in fondo: va confrontato con il database. */
export function notaCompletezza(flussi: FlussoVerificato[]): string[] {
  const assenti = ['operazioni', 'accessi', 'accessi_admin'].filter((f) => !flussi.some((x) => x.flusso === f));
  return [
    'NOTA la catena NON rileva se mancano gli ultimi file di un flusso, né un flusso intero.',
    `NOTA confronta l'ultimo numero di ogni flusso (${flussi.map((f) => `${f.flusso}: ${f.ultimo}`).join(', ') || 'nessuno letto'}${assenti.length > 0 ? `; nessun file di: ${assenti.join(', ')}` : ''}) con le righe "INFO export" di scripts/rilascio/verifica-011.sh.`,
  ];
}

async function principale(argomenti: string[]): Promise<number> {
  const opzioni: { cartella?: string; copia?: string; scrivi?: string; parziale: boolean } = { parziale: false };
  for (let i = 0; i < argomenti.length; i++) {
    const a = argomenti[i]!;
    if (a === '--parziale') opzioni.parziale = true;
    else if (a === '--copia' || a === '--scrivi') opzioni[a === '--copia' ? 'copia' : 'scrivi'] = argomenti[++i];
    else if (!a.startsWith('--') && !opzioni.cartella) opzioni.cartella = a;
    else {
      // Mai ripetere l'argomento: potrebbe essere una chiave incollata per errore.
      console.error('argomento non riconosciuto (la chiave e la passphrase non si passano mai sulla riga di comando)');
      return 2;
    }
  }
  if (!opzioni.cartella) {
    console.error('uso: npm run export:leggi -- <cartella> [--copia <file.enc>] [--parziale] [--scrivi <cartella di uscita>]');
    return 2;
  }
  const chiedi = (domanda: string) => leggiNascosto(domanda, process.stdin, process.stdout);
  const cif = cifraturaDaTesto(
    opzioni.copia
      ? apriCopiaRiserva(readFileSync(opzioni.copia), await chiedi('Passphrase della copia di riserva (non si vede): '))
      : await chiedi('Chiave principale, kid:base64 (non si vede): '),
  );
  const v = verificaCartella(resolve(opzioni.cartella), cif, { parziale: opzioni.parziale });
  for (const f of v.flussi) console.log(`${f.flusso}: file da ${f.primo} a ${f.ultimo} (${f.file} letti), ${f.righe.length} righe`);
  for (const a of v.avvisi) console.log(`AVVISO ${a}`);
  for (const e of v.errori) console.log(`ERRORE ${e}`);
  for (const riga of notaCompletezza(v.flussi)) console.log(riga);
  if (opzioni.scrivi) {
    mkdirSync(opzioni.scrivi, { recursive: true, mode: 0o700 });
    for (const f of v.flussi) {
      const dove = join(opzioni.scrivi, `${f.flusso.replace(/[^a-z_]/g, '_')}.jsonl`);
      writeFileSync(dove, f.righe.map((r) => `${r}\n`).join(''), { mode: 0o600, flag: 'wx' });
      console.log(`scritto ${dove}`);
    }
  }
  console.log(v.errori.length === 0 ? 'ESITO: OK catena e file verificati' : `ESITO: PROBLEMI ${v.errori.length}`);
  return v.errori.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principale(process.argv.slice(2)).then(
    (codice) => (process.exitCode = codice),
    (e: Error) => {
      console.error(`ESITO: FALLITO ${e.message}`);
      process.exitCode = 1;
    },
  );
}

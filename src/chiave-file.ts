// Chiave principale di cifratura letta da un file di sola lettura (#157.4, #160): in k8s è un Secret montato 0400, non una variabile d'ambiente
// (le variabili si vedono con `kubectl describe pod`, nell'ambiente del processo e nei dump; il file no).
// Formato (testo, una voce per riga, # per i commenti):
//   CIFRATURA_CHIAVI=1:<base64 di 32 byte>[,2:<base64 di 32 byte>]
//   CIFRATURA_KID_ATTIVO=1
// I valori sono validati da analizzaCifratura (src/config.ts), le stesse regole delle variabili d'ambiente.
// Regola di sicurezza: il file non deve essere accessibile ad altri utenti (fail closed: se lo è, il servizio NON parte con quella chiave).
// Nessuna chiave nei messaggi d'errore: si cita al più il numero di riga.
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

/** Percorso predefinito del file (volume Secret montato in sola lettura, k8s/app.yaml). */
export const CIFRATURA_FILE_PREDEFINITO = '/run/secrets/fatturazione/cifratura';
const MAX_BYTE = 4096;
const NOMI_AMMESSI = ['CIFRATURA_CHIAVI', 'CIFRATURA_KID_ATTIVO'] as const;
type Nome = (typeof NOMI_AMMESSI)[number];

export interface ContenutoChiavi {
  lista: string;
  attiva: string;
}

export interface IdentitaProcesso {
  gid: number;
  /** gid primario più i gruppi supplementari (in k8s l'fsGroup del pod). */
  gruppi: readonly number[];
}

/**
 * Permessi accettati: nessun accesso per "altri"; il gruppo può solo leggere (mai scrivere né eseguire) e solo se è un gruppo del processo.
 * Il gruppo del processo serve a k8s: con `fsGroup` il kubelet porta un file 0400 a 0440 (root:fsGroup) perché l'utente non-root lo possa leggere.
 * Restituisce il motivo del rifiuto, oppure undefined se va bene. Non lancia.
 */
export function motivoPermessiNonSicuri(st: { mode: number; gid: number; isFile: boolean }, io: IdentitaProcesso): string | undefined {
  if (!st.isFile) return 'non è un file regolare';
  if (st.mode & 0o007) return 'è accessibile ad altri utenti (servono permessi 0400)';
  if (st.mode & 0o030) return 'il gruppo può scriverlo o eseguirlo (servono permessi 0400)';
  if (st.mode & 0o040 && !io.gruppi.includes(st.gid)) return 'è leggibile da un gruppo che non è del servizio (servono permessi 0400)';
  return undefined;
}

function identitaCorrente(): IdentitaProcesso {
  const gid = process.getegid?.() ?? -1;
  const supplementari = process.getgroups?.() ?? [];
  return { gid, gruppi: [gid, ...supplementari] };
}

/** Il contenuto del file, già diviso nelle due voci (non ancora validate). */
export function analizzaFileChiavi(testo: string): ContenutoChiavi {
  const trovate = new Map<Nome, string>();
  testo.split(/\r?\n/).forEach((riga, i) => {
    const r = riga.trim();
    if (r === '' || r.startsWith('#')) return;
    const eq = r.indexOf('=');
    const nome = eq > 0 ? r.slice(0, eq).trim() : '';
    if (!(NOMI_AMMESSI as readonly string[]).includes(nome)) throw new Error(`CIFRATURA_FILE: riga ${i + 1} non riconosciuta (attese CIFRATURA_CHIAVI e CIFRATURA_KID_ATTIVO)`);
    if (trovate.has(nome as Nome)) throw new Error(`CIFRATURA_FILE: ${nome} ripetuta alla riga ${i + 1}`);
    let valore = r.slice(eq + 1).trim();
    if (/^(".*"|'.*')$/.test(valore)) valore = valore.slice(1, -1).trim();
    if (valore === '') throw new Error(`CIFRATURA_FILE: ${nome} vuota alla riga ${i + 1}`);
    trovate.set(nome as Nome, valore);
  });
  const lista = trovate.get('CIFRATURA_CHIAVI');
  const attiva = trovate.get('CIFRATURA_KID_ATTIVO');
  if (lista === undefined || attiva === undefined) throw new Error('CIFRATURA_FILE: servono sia CIFRATURA_CHIAVI sia CIFRATURA_KID_ATTIVO');
  return { lista, attiva };
}

export interface OpzioniLettura {
  /** true = il file DEVE esserci (percorso scelto con CIFRATURA_FILE): se manca è un errore di avvio. false = se manca, si usa l'ambiente. */
  obbligatorio: boolean;
  /** Prove. */
  identita?: IdentitaProcesso;
}

/**
 * Legge il file delle chiavi. undefined = il file non esiste e non era obbligatorio. Lancia (senza citare valori) se esiste ma ha permessi non sicuri,
 * non si può leggere, è troppo grande o ha un formato errato: nessun ripiego silenzioso sull'ambiente.
 * Si apre una volta sola e i controlli sono sul file aperto (fstat), così il file non può cambiare tra controllo e lettura.
 */
export function leggiFileChiavi(percorso: string, o: OpzioniLettura): ContenutoChiavi | undefined {
  let fd: number;
  try {
    fd = openSync(percorso, constants.O_RDONLY) // segue i link: i volumi Secret di k8s espongono il file come link simbolico;
  } catch (e) {
    const codice = (e as NodeJS.ErrnoException).code;
    if (codice === 'ENOENT' || codice === 'ENOTDIR') {
      if (o.obbligatorio) throw new Error('CIFRATURA_FILE: file non trovato');
      return undefined;
    }
    if (codice === 'EACCES') throw new Error('CIFRATURA_FILE: file non leggibile dal servizio (permessi: in k8s serve fsGroup nel pod, vedi docs/sicurezza/chiave-principale.md)');
    throw new Error(`CIFRATURA_FILE: file non apribile (${codice ?? 'errore'})`);
  }
  try {
    const st = fstatSync(fd);
    const motivo = motivoPermessiNonSicuri({ mode: st.mode & 0o777, gid: st.gid, isFile: st.isFile() }, o.identita ?? identitaCorrente());
    if (motivo) throw new Error(`CIFRATURA_FILE: rifiutato, ${motivo}`);
    if (st.size > MAX_BYTE) throw new Error('CIFRATURA_FILE: file troppo grande');
    return analizzaFileChiavi(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

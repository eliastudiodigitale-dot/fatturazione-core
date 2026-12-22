// Crea la chiave B2 dell'archivio (#151, #156, #169): limitata al solo bucket indicato e con le sole capability usate da src/b2.ts.
// La lancia Elia sul Mac (guida docs/export-b2.md):  node_modules/.bin/tsx scripts/export/crea-chiave-b2.ts <nome del bucket>
// La chiave principale di Backblaze si chiede nascosta: mai negli argomenti, nell'ambiente, su disco o nei log. La chiave nuova si mostra
// una sola volta, solo su un terminale vero, e poi lo schermo si pulisce. Nessun errore cita chiavi, token o indirizzi: solo un codice.
import { pathToFileURL } from 'node:url';
import { ErroreB2, URL_AUTORIZZAZIONE, creaB2 } from '../../src/b2.js';
import { RE_BUCKET_B2 } from '../../src/config.js';
import { leggiNascosto, type FlussoIn } from '../locale/chiedi-chiave-nascosta.js';

/** Le sole che controllaChiave di src/b2.ts pretende: elenco del bucket, sua retention, elenco dei file, caricamento. */
export const CAPACITA = ['listBuckets', 'readBucketRetentions', 'listFiles', 'writeFiles'];
export const NOME_CHIAVE = 'fatturazione-export';
/** Cancella schermo e righe già scorse, poi torna in alto. */
export const PULISCI_SCHERMO = '\u001b[2J\u001b[3J\u001b[H';

export interface Ambiente {
  input: FlussoIn;
  output: { isTTY?: boolean; write(s: string): unknown };
  fetchFn?: typeof fetch;
}

async function chiama(f: typeof fetch, url: string, init: RequestInit): Promise<Record<string, unknown>> {
  let r: Response;
  try {
    r = await f(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error('b2_non_raggiungibile');
  }
  const corpo = (await r.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  if (r.status === 401) throw new Error('chiave_principale_rifiutata');
  // Il codice di B2 è una parola fissa (bad_request, duplicate...): utile per capire, senza segreti.
  if (r.status !== 200 || !corpo) throw new Error(`b2_ha_risposto_${r.status}_${String(corpo?.code ?? '').replace(/[^a-z_]/g, '')}`);
  return corpo;
}

/** Il token non va mandato fuori da Backblaze, qualunque cosa dica la risposta. */
function indirizzoBackblaze(x: unknown): string {
  const u = URL.canParse(String(x)) ? new URL(String(x)) : undefined;
  if (!u || u.protocol !== 'https:' || u.username || u.password || !/(^|\.)(backblazeb2\.com|backblaze\.com)$/.test(u.hostname)) throw new Error('b2_indirizzo');
  return u.origin;
}

/** Crea la chiave e la prova con lo stesso controllo del servizio; se non passa la cancella e non la restituisce. */
export async function creaChiave(o: { bucket: string; keyId: string; chiave: string; fetchFn?: typeof fetch }): Promise<{ keyId: string; appKey: string }> {
  const f = o.fetchFn ?? fetch;
  const basic = Buffer.from(`${o.keyId}:${o.chiave}`).toString('base64');
  const a = (await chiama(f, URL_AUTORIZZAZIONE, { method: 'GET', headers: { Authorization: `Basic ${basic}` } })) as {
    accountId?: string;
    authorizationToken?: string;
    apiInfo?: { storageApi?: { apiUrl?: string; allowed?: { capabilities?: string[] } } };
  };
  const s = a.apiInfo?.storageApi;
  if (!a.accountId || !a.authorizationToken || !s) throw new Error('b2_risposta_inattesa');
  if (!s.allowed?.capabilities?.includes('writeKeys')) throw new Error('questa_chiave_non_puo_creare_chiavi');
  const api = `${indirizzoBackblaze(s.apiUrl)}/b2api/v4`;
  const headers = { Authorization: a.authorizationToken };

  const elenco = (await chiama(f, `${api}/b2_list_buckets?${new URLSearchParams({ accountId: a.accountId, bucketName: o.bucket })}`, { method: 'GET', headers })) as { buckets?: { bucketId?: string; bucketName?: string }[] };
  const bucketId = elenco.buckets?.find((x) => x.bucketName === o.bucket)?.bucketId;
  if (!bucketId) throw new Error('bucket_non_trovato');

  const k = (await chiama(f, `${api}/b2_create_key`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ accountId: a.accountId, capabilities: CAPACITA, keyName: NOME_CHIAVE, bucketIds: [bucketId] }),
  })) as { applicationKeyId?: string; applicationKey?: string };
  if (!k.applicationKeyId || !k.applicationKey) throw new Error('b2_risposta_inattesa');

  try {
    await creaB2({ keyId: k.applicationKeyId, appKey: k.applicationKey, bucket: o.bucket, fetchFn: f }).controlla();
  } catch (e) {
    const codice = e instanceof ErroreB2 ? e.codice : 'controllo_non_riuscito';
    const tolta = await chiama(f, `${api}/b2_delete_key`, { method: 'POST', headers, body: JSON.stringify({ applicationKeyId: k.applicationKeyId }) }).then(
      () => true,
      () => false,
    );
    throw new Error(`${codice} (${tolta ? 'la chiave appena creata è stata cancellata' : `cancella a mano la chiave "${NOME_CHIAVE}" dalla console`})`);
  }
  return { keyId: k.applicationKeyId, appKey: k.applicationKey };
}

export async function principale(argomenti: string[], amb: Ambiente): Promise<number> {
  const scrivi = (riga: string) => void amb.output.write(`${riga}\n`);
  const [bucket, ...altri] = argomenti;
  // Mai ripetere gli argomenti: potrebbe esserci una chiave incollata per errore.
  if (!bucket || altri.length > 0 || !RE_BUCKET_B2.test(bucket)) {
    scrivi('uso: node_modules/.bin/tsx scripts/export/crea-chiave-b2.ts <nome del bucket> (solo il nome: le chiavi non si passano mai qui)');
    return 2;
  }
  if (!amb.input.isTTY || !amb.output.isTTY) {
    scrivi('ESITO: FALLITO serve un terminale vero, senza reindirizzare l’uscita su file o altri programmi');
    return 2;
  }
  try {
    const keyId = (await leggiNascosto('keyID della chiave principale di Backblaze (non si vede): ', amb.input, amb.output)).trim();
    const chiave = (await leggiNascosto('applicationKey della chiave principale (non si vede): ', amb.input, amb.output)).trim();
    const nuova = await creaChiave({ bucket, keyId, chiave, ...(amb.fetchFn ? { fetchFn: amb.fetchFn } : {}) });
    scrivi('');
    scrivi('Chiave creata e provata. Si vede SOLO ADESSO. NON fotografarla e NON incollare questa schermata in chat.');
    scrivi(`  B2_EXPORT_KEY_ID   ${nuova.keyId}`);
    scrivi(`  B2_EXPORT_APP_KEY  ${nuova.appKey}`);
    scrivi(`  B2_EXPORT_BUCKET   ${bucket}`);
    await leggiNascosto('Copia le due chiavi nel gestore di password, poi premi Invio: lo schermo si pulisce. ', amb.input, amb.output).catch(() => undefined);
    amb.output.write(PULISCI_SCHERMO);
    scrivi(`ESITO: OK chiave "${NOME_CHIAVE}" creata per il bucket ${bucket}`);
    return 0;
  } catch (e) {
    scrivi(`ESITO: FALLITO ${(e as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principale(process.argv.slice(2), { input: process.stdin, output: process.stdout }).then((codice) => (process.exitCode = codice));
}

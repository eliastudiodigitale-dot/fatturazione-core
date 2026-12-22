// Script che crea la chiave B2 dell'archivio: B2 e terminale sono finti, valori di PROVA. Non usa Postgres.
import { describe, expect, it } from 'vitest';
import { CAPACITA, PULISCI_SCHERMO, principale } from '../scripts/export/crea-chiave-b2.js';
import { creaB2 } from '../src/b2.js';

const BUCKET = 'registro-prova';
const MASTER = 'MASTER-SEGRETA-DI-PROVA';
const NUOVA = 'NUOVA-SEGRETA-DI-PROVA';
const json = (c: unknown, status = 200) => new Response(JSON.stringify(c), { status });

function b2Finto(o: { giorni?: number; capacitaNuova?: string[]; capacitaPrincipale?: string[]; buckets?: string[]; rete?: boolean } = {}) {
  const richieste: { nome: string; corpo?: Record<string, unknown> }[] = [];
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (o.rete) throw new TypeError(`fetch fallita verso ${url.href} con ${MASTER}`);
    const nome = url.pathname.split('/').pop()!;
    richieste.push({ nome, ...(init.body ? { corpo: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    if (nome === 'b2_authorize_account') {
      const [keyId] = Buffer.from((init.headers as Record<string, string>).Authorization!.slice(6), 'base64').toString().split(':');
      const allowed =
        keyId === 'id-principale'
          ? { buckets: null, capabilities: o.capacitaPrincipale ?? ['writeKeys', 'listBuckets'] }
          : { buckets: [{ id: 'bk1', name: BUCKET }], capabilities: o.capacitaNuova ?? CAPACITA };
      return json({ accountId: 'acc', authorizationToken: 'TOKEN', apiInfo: { storageApi: { apiUrl: 'https://api005.backblazeb2.com', allowed } } });
    }
    if (nome === 'b2_list_buckets')
      return json({
        buckets: (o.buckets ?? [BUCKET]).map((bucketName) => ({
          bucketId: 'bk1',
          bucketName,
          fileLockConfiguration: { isClientAuthorizedToRead: true, value: { isFileLockEnabled: true, defaultRetention: { mode: 'compliance', period: { duration: o.giorni ?? 365, unit: 'days' } } } },
        })),
      });
    if (nome === 'b2_create_key') return json({ applicationKeyId: 'id-nuova', applicationKey: NUOVA });
    if (nome === 'b2_delete_key') return json({});
    return json({ code: 'not_found' }, 404);
  }) as typeof fetch;
  return { richieste, fetchFn, nomi: () => richieste.map((x) => x.nome) };
}

/** Terminale finto: a ogni domanda "digita" la risposta successiva. */
function terminale(risposte = ['id-principale', MASTER, ''], tty = true) {
  let ascolta: ((b: string) => void) | undefined;
  const uscita: string[] = [];
  return {
    uscita: () => uscita.join(''),
    input: {
      isTTY: tty,
      setRawMode: () => undefined,
      resume: () => undefined,
      pause: () => undefined,
      removeListener: () => void (ascolta = undefined),
      on: (_e: 'data', f: (b: string) => void) => {
        ascolta = f;
        const r = risposte.shift() ?? '';
        queueMicrotask(() => ascolta?.(`${r}\r`));
      },
    },
    output: { isTTY: tty, write: (s: string) => void uscita.push(s) },
  };
}

const lancia = async (b2: ReturnType<typeof b2Finto>, t = terminale(), argomenti = [BUCKET]) => ({ codice: await principale(argomenti, { input: t.input, output: t.output, fetchFn: b2.fetchFn }), uscita: t.uscita() });

describe('crea-chiave-b2', () => {
  it('chiede a B2 le sole quattro capability sul solo bucket, mostra la chiave una volta e poi pulisce lo schermo', async () => {
    const b2 = b2Finto();
    const r = await lancia(b2);
    expect(r.codice).toBe(0);
    expect(b2.richieste.find((x) => x.nome === 'b2_create_key')!.corpo).toEqual({ accountId: 'acc', capabilities: ['listBuckets', 'readBucketRetentions', 'listFiles', 'writeFiles'], keyName: 'fatturazione-export', bucketIds: ['bk1'] });
    expect(r.uscita.split(NUOVA)).toHaveLength(2);
    expect(r.uscita).not.toContain(MASTER);
    const dopo = r.uscita.split(PULISCI_SCHERMO)[1]!;
    expect(dopo).toContain('ESITO: OK');
    expect(dopo).not.toContain(NUOVA);
    expect(b2.nomi()).not.toContain('b2_delete_key');
  });

  it('ognuna delle quattro capability serve davvero al controllo del servizio', async () => {
    for (const tolta of CAPACITA) {
      const b2 = b2Finto({ capacitaNuova: CAPACITA.filter((x) => x !== tolta) });
      await expect(creaB2({ keyId: 'id-nuova', appKey: NUOVA, bucket: BUCKET, fetchFn: b2.fetchFn }).controlla(), tolta).rejects.toThrow(/^b2_/);
    }
  });

  it.each([
    ['retention sbagliata', { giorni: 30 }, 'b2_object_lock'],
    ['chiave nata troppo ampia', { capacitaNuova: [...CAPACITA, 'deleteFiles'] }, 'b2_chiave_troppo_ampia'],
  ])('%s: la chiave appena creata si cancella e non si mostra', async (_n, opzioni, codice) => {
    const b2 = b2Finto(opzioni);
    const r = await lancia(b2);
    expect(r.codice).toBe(1);
    expect(r.uscita).toContain(`ESITO: FALLITO ${codice}`);
    expect(r.uscita).not.toContain(NUOVA);
    expect(b2.richieste.at(-1)).toEqual({ nome: 'b2_delete_key', corpo: { applicationKeyId: 'id-nuova' } });
  });

  it.each([
    ['chiave che non può creare chiavi', { capacitaPrincipale: ['listBuckets'] }, 'questa_chiave_non_puo_creare_chiavi'],
    ['bucket inesistente', { buckets: ['altro-bucket'] }, 'bucket_non_trovato'],
    ['rete giù', { rete: true }, 'b2_non_raggiungibile'],
  ])('%s: non crea nulla e non cita chiavi né indirizzi', async (_n, opzioni, codice) => {
    const b2 = b2Finto(opzioni);
    const r = await lancia(b2);
    expect(r.codice).toBe(1);
    expect(r.uscita).toContain(`ESITO: FALLITO ${codice}`);
    expect(r.uscita).not.toContain(MASTER);
    expect(r.uscita).not.toContain('https://');
    expect(b2.nomi()).not.toContain('b2_create_key');
  });

  it('senza terminale vero o con argomenti in più si ferma prima di chiedere o chiamare qualcosa, senza ripeterli', async () => {
    for (const [t, argomenti] of [
      [terminale(undefined, false), [BUCKET]],
      [terminale(), [BUCKET, MASTER]],
      [terminale(), []],
    ] as const) {
      const b2 = b2Finto();
      const r = await lancia(b2, t, [...argomenti]);
      expect(r.codice).toBe(2);
      expect(r.uscita).not.toContain(MASTER);
      expect(b2.richieste).toEqual([]);
    }
  });
});

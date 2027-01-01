// Prova locale con ClickUp vero in sola lettura (#148): client senza scritture, gestore degli errori, guardia del proxy a lista bianca, configurazione.
// Nessuna rete: fetch finto che, se chiamato dove non deve, fa fallire il test. Nessun token vero (valore di prova).
import { readFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErroreClickUp, ErroreClickUpSolaLettura, creaClickUp } from '../src/clickup.js';
import { caricaConfig } from '../src/config.js';
import { leggiNascosto, type FlussoIn } from '../scripts/locale/chiedi-chiave-nascosta.js';
import { CAMPI_REALI, ID_REALI, SCRITTURE_AMMESSE, decidiRichiesta, envClickUpVero } from '../scripts/locale/sola-lettura.js';
import { admin, costruisci, poolApp, svuota } from './helpers.js';
import { ENV_TEST } from './setup/env.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

type CampiClickUp = Parameters<typeof creaClickUp>[0]['campi'];
const CAMPI = { chiave: 'campo-chiave', numero: {}, flag: {}, totale: {} } as unknown as CampiClickUp;
const TOKEN_PROVA = 'pk_token_di_prova_non_vero';
const rispostaVuota = () => new Response(JSON.stringify({ tasks: [], last_page: true }), { status: 200, headers: { 'content-type': 'application/json' } });

function client(extra: { soloLettura?: boolean } = {}) {
  const fetchFn = vi.fn(async () => rispostaVuota());
  const api = creaClickUp({ token: TOKEN_PROVA, apiUrl: 'https://clickup.invalid/api/v2', rpm: 40, raffica: 8, campi: CAMPI, fetchFn: fetchFn as unknown as typeof fetch, ...extra });
  return { api, fetchFn };
}
const metodiChiamati = (f: ReturnType<typeof client>['fetchFn']) => (f.mock.calls as unknown as [string, { method: string }][]).map((c) => c[1].method);

describe('client ClickUp in sola lettura', () => {
  it('rifiuta ogni scrittura (POST, PUT, DELETE) senza nessuna chiamata di rete, né sulla corsia background né su quella interattiva', async () => {
    const { api, fetchFn } = client({ soloLettura: true });
    for (const a of [api, api.interattivo()]) {
      const scritture: Promise<unknown>[] = [
        a.creaTask('lista', { nome: 'x', descrizione: '', campi: [] }), // POST
        a.aggiornaTask('t1', { nome: 'y' }), // PUT
        a.modificaRelazione('t1', 'campo', { aggiungi: ['a'], togli: [] }), // POST
        a.impostaCampo('t1', 'campo', 'valore'), // POST
        a.impostaCampo('t1', 'campo', null), // DELETE
        a.collegaProgetto('t1', 'campo', 't2'), // POST
        a.aggiungiCommento('t1', 'ciao'), // POST
        a.archiviaTask('t1'), // PUT
      ];
      for (const p of scritture) {
        const e = await p.then(
          () => undefined,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(ErroreClickUpSolaLettura);
        expect((e as ErroreClickUpSolaLettura).status).toBe(403);
        expect((e as ErroreClickUpSolaLettura).message).toBe('locale_sola_lettura');
        // non è un ErroreClickUp 4xx: i chiamanti non la scambiano per "task non trovata"
        expect(e).not.toBeInstanceOf(ErroreClickUp);
      }
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('lascia passare le letture (GET)', async () => {
    const { api, fetchFn } = client({ soloLettura: true });
    await expect(api.interattivo().elencaTaskCrm('lista')).resolves.toEqual([]);
    expect(fetchFn).toHaveBeenCalled();
    expect(new Set(metodiChiamati(fetchFn))).toEqual(new Set(['GET']));
  });

  it("il messaggio dell'errore non contiene percorsi, id né il token", async () => {
    const { api } = client({ soloLettura: true });
    const e = (await api.aggiungiCommento('task-segreta-123', 'testo riservato').catch((x: unknown) => x)) as Error;
    expect(`${e.message} ${JSON.stringify(e)}`).not.toMatch(/task-segreta|riservato|token|pk_/i);
  });

  it('default: senza soloLettura (produzione) le scritture partono davvero', async () => {
    const { api, fetchFn } = client();
    await api.aggiornaTask('t1', { nome: 'y' });
    await api.creaTask('lista', { nome: 'x', descrizione: '', campi: [] }).catch(() => undefined); // la risposta finta non ha id: qui conta solo la chiamata
    expect(metodiChiamati(fetchFn)).toEqual(['PUT', 'POST']);
  });

  it('soloLettura=false esplicito si comporta come il default', async () => {
    const { api, fetchFn } = client({ soloLettura: false });
    await api.aggiornaTask('t1', { nome: 'y' });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('il codice di produzione non imposta soloLettura (src/index.ts)', () => {
    expect(readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')).not.toMatch(/soloLettura/);
  });
});

describe("gestore degli errori dell'app", () => {
  it('ErroreClickUpSolaLettura diventa 403 { errore: "locale_sola_lettura" }, mai 500', async () => {
    const { api, fetchFn } = client({ soloLettura: true });
    const { app } = await costruisci({ pool });
    app.post('/__prova-sola-lettura', async () => api.aggiungiCommento('t1', 'x'));
    const r = await app.inject({ method: 'POST', url: '/__prova-sola-lettura' });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ errore: 'locale_sola_lettura' });
    expect(fetchFn).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('guardia del proxy locale (lista bianca)', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('%s passa su qualsiasi percorso', (m) => {
    expect(decidiRichiesta(m, '/dashboard/api/ticket?x=1')).toEqual({ ammessa: true });
    expect(decidiRichiesta(m.toLowerCase(), '/dashboard')).toEqual({ ammessa: true });
  });

  // Rotte reali che scriverebbero su ClickUp o riserverebbero numeri (da src/api-*.ts), più quelle per token e i webhook.
  const BLOCCATE: [string, string][] = [
    ['POST', '/dashboard/api/proforme/86abc/approva'],
    ['POST', '/dashboard/api/proforme/86abc/rifiuta'],
    ['POST', '/dashboard/api/proforme/86abc/crea'],
    ['POST', '/dashboard/api/proforme/86abc/riprova-email'],
    ['POST', '/dashboard/api/documenti'],
    ['POST', '/dashboard/api/documenti/ref1/converti'],
    ['POST', '/dashboard/api/documenti/ref1/annulla'],
    ['POST', '/dashboard/api/documenti/ref1/segna-pagata'],
    ['POST', '/dashboard/api/documenti/ref1/segna-sdi'],
    ['POST', '/dashboard/api/documenti/ref1/copia-cortesia'],
    ['POST', '/dashboard/api/documenti/ref1/nota-credito'],
    ['DELETE', '/dashboard/api/documenti/ref1/pagamento'],
    ['POST', '/dashboard/api/ticket/bulk'],
    ['PATCH', '/dashboard/api/ticket/ref1'],
    ['POST', '/dashboard/api/ticket/ref1/commenti'],
    ['POST', '/dashboard/api/clienti'],
    ['PATCH', '/dashboard/api/clienti/c1'],
    ['POST', '/dashboard/api/clienti/c1/contatti'],
    ['PATCH', '/dashboard/api/contatti/k1'],
    ['DELETE', '/dashboard/api/contatti/k1'],
    ['POST', '/dashboard/api/clienti/c1/email'],
    ['PATCH', '/dashboard/api/crm/lead/l1'],
    ['POST', '/dashboard/api/crm/lead/l1/note'],
    ['POST', '/dashboard/api/crm/lead/l1/converti'],
    ['POST', '/dashboard/api/crm/lead/l1/email'],
    ['POST', '/dashboard/api/viste'],
    ['DELETE', '/dashboard/api/viste/v1'],
    ['PUT', '/dashboard/api/impostazioni/variabili/CLICKUP_LIST_ID_TICKET'],
    ['DELETE', '/dashboard/api/impostazioni/variabili/CLICKUP_LIST_ID_TICKET'],
    ['PUT', '/dashboard/api/impostazioni/studio/logo'],
    ['POST', '/dashboard/api/impostazioni/business'],
    ['PATCH', '/dashboard/api/impostazioni/business/b1'],
    ['POST', '/dashboard/api/risposte-rapide'],
    ['PUT', '/dashboard/api/impostazioni/sla'],
    ['PUT', '/dashboard/api/impostazioni/proforme'],
    ['POST', '/documenti'],
    ['POST', '/documenti/ref1/annulla'],
    ['POST', '/webhooks/stripe'],
    ['POST', '/webhooks/gocardless'],
  ];
  it.each(BLOCCATE)('blocca %s %s', (m, url) => {
    expect(decidiRichiesta(m, url)).toEqual({ ammessa: false, codice: 'locale_sola_lettura' });
    expect(decidiRichiesta(m, `${url}?forza=1`)).toEqual({ ammessa: false, codice: 'locale_sola_lettura' });
  });

  it('ammette solo le tre scritture elencate, nessuna verso ClickUp né sui numeri', () => {
    expect(SCRITTURE_AMMESSE.map((v) => `${v.metodo} ${v.percorso.source}`)).toEqual(['POST ^\\/dashboard\\/logout$', 'POST ^\\/dashboard\\/api\\/avvisi\\/letti$', 'POST ^\\/dashboard\\/api\\/avvisi\\/[0-9]{1,15}\\/letto$']);
    expect(decidiRichiesta('POST', '/dashboard/logout')).toEqual({ ammessa: true });
    expect(decidiRichiesta('POST', '/dashboard/api/avvisi/letti')).toEqual({ ammessa: true });
    expect(decidiRichiesta('POST', '/dashboard/api/avvisi/42/letto?x=1')).toEqual({ ammessa: true });
  });

  it('la lista bianca vale per metodo E percorso, esatti', () => {
    for (const m of ['PUT', 'PATCH', 'DELETE', 'TRACE', 'PURGE', 'MKCOL', '']) {
      expect(decidiRichiesta(m, '/dashboard/logout').ammessa).toBe(false);
      expect(decidiRichiesta(m, '/dashboard/api/avvisi/letti').ammessa).toBe(false);
    }
    expect(decidiRichiesta(undefined, undefined).ammessa).toBe(false);
    const furbi = [
      '/dashboard/logout/',
      '//dashboard/logout',
      '/dashboard/logout/../api/ticket/bulk',
      '/dashboard/api/avvisi/letti/x',
      '/dashboard/api/avvisi/1a/letto',
      '/dashboard/api/avvisi/1234567890123456/letto',
      '/DASHBOARD/logout',
      '/dashboard/%6cogout',
      'http://evil.example/dashboard/logout',
      '/x?y=/dashboard/logout',
      '/dashboard/api/avvisi/letti%2f..%2f..%2fproforme%2f1%2fapprova',
    ];
    for (const url of furbi) expect(decidiRichiesta('POST', url).ammessa, url).toBe(false);
  });

  it('metodo scritto in minuscolo: POST resta bloccato', () => {
    expect(decidiRichiesta('post', '/dashboard/api/proforme/1/approva').ammessa).toBe(false);
  });
});

describe('configurazione ClickUp vero', () => {
  const variabili = envClickUpVero(ENV_TEST, TOKEN_PROVA);
  const cfg = caricaConfig(variabili);

  it('quota 40 al minuto, raffica 20, liste e campi reali', () => {
    expect(cfg.clickup?.token).toBe(TOKEN_PROVA);
    expect(cfg.clickup?.apiUrl).toBe('https://api.clickup.com/api/v2');
    expect(cfg.clickup?.rpm).toBe(40);
    expect(cfg.clickup?.raffica).toBe(20);
    expect(cfg.clickup?.listId).toEqual({ fattura: '901518874514', proforma: '901518874514' });
    expect(cfg.crm?.clientiListId).toBe('901517949675');
    expect(variabili.PROFORME_LISTE).toBeUndefined(); // la lista dei progetti sta nelle impostazioni del DB locale, non nell'ambiente (#149)
    expect(ID_REALI.proformeSpazio).toBe('90158195857');
    expect(ID_REALI.proformeLista).toBe('901517931489');
    expect(cfg.ticketing).toEqual({ listaTicket: '1201170000010237', listaPacchetti: '1201170000010238' });
    expect(cfg.pipelineCrm).toEqual({ listaOutreach: '901524333690', listaPreclienti: '901524245091' });
  });

  it('nessun valore di prova di ClickUp rimasto', () => {
    const ammessi = new Set<string>([...Object.values(CAMPI_REALI), ...Object.values(ID_REALI), '40', '8']);
    for (const k of Object.keys(ENV_TEST).filter((x) => x.startsWith('CLICKUP_') && x !== 'CLICKUP_TOKEN')) {
      const v = variabili[k];
      if (v !== undefined) expect(ammessi.has(v), k).toBe(true);
    }
    expect(variabili.CLICKUP_CLIENTI_CAMPO_EMAIL_ID).toBeUndefined();
    expect(cfg.crm?.campiClienti.email).toBeUndefined();
  });

  it('scanner delle fatture spento', () => {
    expect(cfg.fatture.scannerAttivo).toBe(false);
  });

  it('gli id coincidono con la ConfigMap di k8s/app.yaml (solo nomi e id)', () => {
    const yaml = readFileSync(new URL('../k8s/app.yaml', import.meta.url), 'utf8');
    const dal = (k: string) => new RegExp(`^\\s+${k}:\\s*"([^"]*)"`, 'm').exec(yaml)?.[1];
    for (const [k, v] of Object.entries(CAMPI_REALI)) expect(dal(k), k).toBe(v);
    expect(dal('CLICKUP_LIST_ID_FATTURA')).toBe(ID_REALI.listaDocumenti);
    expect(dal('CLICKUP_LIST_ID_PROFORMA')).toBe(ID_REALI.listaDocumenti);
    expect(dal('CLICKUP_RPM')).toBe('90');
  });
});

describe('token ClickUp con prompt nascosto', () => {
  function terminale(tty = true) {
    let ascolta: ((b: Buffer | string) => void) | undefined;
    const raw: boolean[] = [];
    const scritto: string[] = [];
    const input: FlussoIn = {
      isTTY: tty,
      setRawMode: (v: boolean) => void raw.push(v),
      resume: () => undefined,
      pause: () => undefined,
      on: (_ev, f) => void (ascolta = f),
      removeListener: () => void (ascolta = undefined),
    };
    return { input, output: { write: (x: string) => void scritto.push(x) }, digita: (x: string) => ascolta?.(Buffer.from(x)), raw, scritto, ascoltando: () => ascolta !== undefined };
  }

  it('legge la riga senza mostrarla mai: sull\'output solo la domanda e un a capo', async () => {
    const t = terminale();
    const p = leggiNascosto('Token: ', t.input, t.output);
    t.digita('pk_ab');
    t.digita('cd\x7fE'); // backspace toglie la "d"
    t.digita('F\r');
    await expect(p).resolves.toBe('pk_abcEF');
    expect(t.scritto.join('')).toBe('Token: \n');
    expect(t.scritto.join('')).not.toMatch(/pk_|abc|\*/);
    expect(t.raw).toEqual([true, false]);
    expect(t.ascoltando()).toBe(false);
  });

  it('gestisce un incolla in un colpo solo con a capo finale', async () => {
    const t = terminale();
    const p = leggiNascosto('T: ', t.input, t.output);
    t.digita('pk_incollato\n');
    await expect(p).resolves.toBe('pk_incollato');
  });

  const E = '\u001b';
  it.each([
    ['incolla racchiuso dal terminale', [`${E}[200~pk_ab${E}[201~`, '\r']],
    ['sequenze spezzate tra due blocchi', [E, '[20', '0~pk_ab', `${E}[2`, '01~\r']],
    ['a capo prima del testo dentro l’incolla', [`${E}[200~\r\n`, `pk_ab${E}[201~`, '\r']],
    ['a capo dopo il testo dentro l’incolla', [`${E}[200~pk_ab\n${E}[201~`]],
    ['frecce e tasti funzione', [`pk_${E}[A${E}[1;5D${E}OPab${E}[3~\r`]],
    ['ESC isolato', ['pk_', E, 'ab\r']],
  ])('escape: %s', async (_nome, blocchi) => {
    const t = terminale();
    const p = leggiNascosto('T: ', t.input, t.output);
    for (const b of blocchi) t.digita(b);
    await expect(p).resolves.toBe('pk_ab');
  });

  it('Ctrl+C annulla e ripristina il terminale', async () => {
    const t = terminale();
    const p = leggiNascosto('T: ', t.input, t.output);
    t.digita('pk_x\u0003');
    await expect(p).rejects.toThrow('annullato');
    expect(t.raw).toEqual([true, false]);
  });

  it('senza terminale rifiuta e non legge nulla', async () => {
    const t = terminale(false);
    await expect(leggiNascosto('T: ', t.input, t.output)).rejects.toThrow('senza_terminale');
    expect(t.scritto).toEqual([]);
    expect(t.raw).toEqual([]);
  });

  it('il lanciatore non legge né esporta il token nella shell', () => {
    const sh = readFileSync(new URL('../scripts/locale/clickup-vero.sh', import.meta.url), 'utf8');
    expect(sh.replace(/^#.*$/gm, '')).not.toMatch(/CLICKUP_API_TOKEN|export|read /);
  });
});

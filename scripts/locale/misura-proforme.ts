// Misura delle letture di anteprima e Approva con il ClickUp VERO, in SOLA LETTURA (`npm run misura:proforme`). La lancia Elia sul Mac.
// Usa il codice e la coda veri: l'anteprima (righe dalla lettura della lista) e le letture di Approva (righe dalle sole letture singole), e confronta le righe.
// Mai più di 50 richieste in 60 secondi: la quota è condivisa col servizio in produzione.
// Il token si chiede nascosto, sta solo in memoria. Solo GET (client `soloLettura`). Niente database, Docker o altri servizi.
// In uscita SOLO tempi, conteggi e codici: mai nomi, importi, testi, id, né i messaggi di ClickUp.
import { pathToFileURL } from 'node:url';
import { caricaConfig } from '../../src/config.js';
import { ErroreClickUp, creaClickUp, type TaskCrm, type TaskDettaglio } from '../../src/clickup.js';
import { creaStratoPortale } from '../../src/clickup-cache.js';
import { insieme, presto } from '../../src/insieme.js';
import { ProblemaCliente, controllaProgetto, leggiCliente, leggiRighe, leggiRigheSingole } from '../../src/proforma-anteprima.js';
import type { RigaProforma } from '../../src/proforma-html.js';
import { ProblemaProforma, eDone, figliDiretti } from '../../src/proforma-righe.js';
import { campiAffidabili, importoDi, scopriCampiProgetto, type CampiProgetto } from '../../src/proforme-da-approvare.js';
import { conTempi, nuoviTempi, type Tempi } from '../../src/tempi.js';
import { ENV_TEST } from '../../tests/setup/env.js';
import { leggiNascosto } from './chiedi-chiave-nascosta.js';
import { ID_REALI, envClickUpVero } from './sola-lettura.js';

export interface OpzioniMisura {
  token: string;
  scrivi: (riga: string) => void;
  /** Per le prove. */
  fetchFn?: typeof fetch;
  rpm?: number;
  attendi?: (ms: number) => Promise<unknown>;
  limiteMs?: number;
}

const DURATA_MAX_MS = 180_000;
const FINESTRA_MS = 60_000;
/** Tetto della coda durante la misura: al massimo tante richieste in qualunque finestra di 60 s. */
export const RICHIESTE_MISURA = 50;
/** Richieste che una parte della misura può fare, oltre alle sottotask. */
const MARGINE = 8;

class Fermo extends Error {
  constructor(readonly codice: string) {
    super(codice);
  }
}

/** Codice da stampare al posto dell'errore: mai il suo messaggio. */
export function codiceErrore(e: unknown): string {
  if (e instanceof Fermo || e instanceof ProblemaProforma || e instanceof ProblemaCliente) return e.codice;
  const causa = e instanceof ErroreClickUp ? e : (e as { cause?: unknown } | undefined)?.cause;
  if (causa instanceof ErroreClickUp) {
    if (causa.status === 401) return 'chiave_rifiutata';
    if (causa.status === 403 || causa.status === 404) return 'accesso_negato';
    if (causa.status === 429) return 'troppe_richieste';
    if (causa.status === 0) return 'rete_assente';
    if (causa.status >= 500) return 'clickup_non_risponde';
    return 'clickup_ha_rifiutato';
  }
  return (e as { code?: unknown } | undefined)?.code === 'clickup_non_disponibile' ? 'clickup_non_risponde' : 'errore_interno';
}

export type Differenze = Record<'ordine' | 'mancante' | 'in_piu' | 'descrizione' | 'importo', number>;

/** Differenze tra le righe di oggi (letture singole) e quelle nuove: solo conteggi. */
export function confrontaRighe(oggi: RigaProforma[], nuove: RigaProforma[]): Differenze {
  const d: Differenze = { ordine: 0, mancante: 0, in_piu: 0, descrizione: 0, importo: 0 };
  const usate = new Set<number>();
  const dove = new Map<number, number>();
  const stessa = (a: RigaProforma, b: RigaProforma) => a.tipo === b.tipo && a.titolo === b.titolo;
  const abbina = (uguali: (a: RigaProforma, b: RigaProforma) => boolean) =>
    oggi.forEach((a, i) => {
      if (dove.has(i)) return;
      const j = nuove.findIndex((b, k) => !usate.has(k) && uguali(a, b));
      if (j >= 0) (usate.add(j), dove.set(i, j));
    });
  abbina((a, b) => stessa(a, b) && a.descrizione === b.descrizione && a.importo === b.importo);
  abbina(stessa);
  let ultimo = -1;
  oggi.forEach((a, i) => {
    const j = dove.get(i);
    if (j === undefined) return void d.mancante++;
    if (a.descrizione !== nuove[j]!.descrizione) d.descrizione++;
    if (a.importo !== nuove[j]!.importo) d.importo++;
    if (j < ultimo) d.ordine++;
    ultimo = Math.max(ultimo, j);
  });
  d.in_piu = nuove.length - usate.size;
  return d;
}

const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const costo = (t: Tempi, ms: number) =>
  `${sec(ms)}, ${t.richieste} richieste (attese sommate: coda ${sec(t.attesaMs)}, di cui finestra al minuto ${sec(t.finestraMs)} e 429 ${sec(t.attesa429Ms)}; risposte 429: ${t.n429})`;

async function cronometrata<T>(f: () => Promise<T>): Promise<{ valore: T; t: Tempi; ms: number }> {
  const t = nuoviTempi('misura');
  const dal = performance.now();
  const valore = await conTempi(t, f);
  return { valore, t, ms: performance.now() - dal };
}
const esitoDi = <T>(p: Promise<T>) => p.then((v) => ({ v, errore: undefined }), (errore: unknown) => ({ v: undefined, errore }));

interface Scelto {
  id: string;
  clienteId: string;
  fatte: number;
  terzo: boolean;
}

/** La sottotask dà una riga: "done" e con «Firmato per» valido, come in src/proforma-righe.ts (#193). */
const daRiga = (t: TaskCrm, campi: CampiProgetto): boolean => eDone(t) && importoDi(t.campi[campi.ids.firmatoPer!]) !== null;

/** Progetti della lista con almeno una riga di sottotask e i dati per una proforma: prima quelli con più righe, e uno col 3° livello se c'è. */
export function scegliProgetti(tasks: TaskCrm[], campi: CampiProgetto, lista: string): Scelto[] {
  const figliDi = new Map<string, TaskCrm[]>();
  for (const t of tasks) if (t.parent) figliDi.set(t.parent, [...(figliDi.get(t.parent) ?? []), t]);
  const candidati: Scelto[] = [];
  for (const p of tasks) {
    const clienteId = p.relazioni[campi.ids.cliente!]?.[0]?.id;
    if (p.parent || p.archiviata || !clienteId) continue;
    const secondo = figliDi.get(p.id) ?? [];
    const terzo = secondo.flatMap((c) => figliDi.get(c.id) ?? []);
    const progetto: TaskDettaglio = { ...p, descrizione: '', lista, archiviata: false, sottotask: secondo };
    try {
      controllaProgetto(progetto, campi);
    } catch {
      continue;
    }
    const fatte = [...secondo, ...terzo].filter((t) => daRiga(t, campi)).length;
    if (fatte > 0) candidati.push({ id: p.id, clienteId, fatte, terzo: terzo.some((t) => daRiga(t, campi)) });
  }
  candidati.sort((a, b) => b.fatte - a.fatte || a.id.localeCompare(b.id));
  const primo = candidati[0];
  if (!primo) return [];
  const resto = candidati.slice(1);
  const secondo = (primo.terzo ? undefined : resto.find((c) => c.terzo)) ?? resto[0];
  return secondo ? [primo, secondo] : [primo];
}

/** Righe di sottotask di cui l'anteprima ha preso qualcosa dalla lista, cioè quelle delle madri non rilette una per una. Solo conteggi. */
function confrontate(progetto: TaskDettaglio, lette: Map<string, TaskDettaglio>, rilette: Set<string>, campi: CampiProgetto): { righe: number; terzo: number } {
  let secondo = 0;
  let terzo = 0;
  for (const c of controllaProgetto(progetto, campi)) {
    const t = lette.get(c.id);
    if (rilette.has(c.id) || !t || t.archiviata) continue;
    if (daRiga(t, campi)) secondo++;
    terzo += figliDiretti(progetto, t).filter((f) => daRiga(f, campi)).length;
  }
  return { righe: secondo + terzo, terzo };
}

async function passi(o: OpzioniMisura, fermato: () => boolean, rifiuto: { workspace: boolean }): Promise<number> {
  const { scrivi } = o;
  const attendi = o.attendi ?? ((ms: number) => new Promise((ok) => setTimeout(ok, ms)));
  const cfg = caricaConfig(envClickUpVero(ENV_TEST, o.token));
  if (!cfg.clickup || !cfg.crm) throw new Fermo('configurazione');
  const istanti: number[] = [];
  /** Id delle task chieste una per una, per sapere quali sottotask l'anteprima ha riletto. */
  const chieste: string[] = [];
  const vero = o.fetchFn ?? fetch;
  const soloGet: typeof fetch = async (url, init) => {
    if (fermato()) return Promise.reject(new Error('fermato'));
    if ((init?.method ?? 'GET').toUpperCase() !== 'GET') return Promise.reject(new Error('solo lettura'));
    istanti.push(performance.now());
    const percorso = new URL(String(url)).pathname.split('/');
    if (percorso.at(-2) === 'task') chieste.push(decodeURIComponent(percorso.at(-1)!));
    const risposta = await vero(url, init);
    // ClickUp usa 401 anche per il workspace non autorizzato: si guarda il corpo, mai stampato.
    if (risposta.status === 401) {
      const corpo = (await risposta.clone().json().catch(() => ({}))) as { ECODE?: unknown; err?: unknown };
      if (/^OAUTH_02[367]$/.test(String(corpo.ECODE)) || /team not authorized/i.test(String(corpo.err))) rifiuto.workspace = true;
    }
    return risposta;
  };
  const c = cfg.clickup;
  const api = creaClickUp({ token: c.token, apiUrl: c.apiUrl, rpm: o.rpm ?? RICHIESTE_MISURA, raffica: c.raffica, campi: c.campi, fetchFn: soloGet, soloLettura: true });
  const { portale } = creaStratoPortale(api, c.cache);
  // Prima di ogni parte si fa posto nella finestra, così l'attesa non finisce nei tempi misurati.
  const attendiFinestra = async (previste: number) => {
    const recenti = istanti.filter((t) => t > performance.now() - FINESTRA_MS);
    if (recenti.length + previste <= RICHIESTE_MISURA) return;
    const ms = Math.max(0, Math.ceil(recenti.at(-1)! + FINESTRA_MS + 500 - performance.now()));
    scrivi(`Fatte ${recenti.length} richieste nell'ultimo minuto: aspetto ${sec(ms)} per restare sotto ${RICHIESTE_MISURA} e non falsare i tempi.`);
    await attendi(ms);
  };

  scrivi('Misura delle proforme: ClickUp VERO, sola lettura. La quota di ClickUp è condivisa col servizio in produzione: meglio non usare il portale intanto.');
  const lista = ID_REALI.proformeLista;
  const campi = scopriCampiProgetto(await portale.campiLista(lista));
  if (!campiAffidabili(campi)) throw new Fermo('campi_lista_non_affidabili');
  const scelta = await cronometrata(() => api.interattivo().elencaTaskCrm(lista, { archiviate: false }));
  const scelti = scegliProgetti(scelta.valore, campi, lista);
  scrivi(`Scelta dei progetti: ${scelti.length} (${scelta.t.richieste} richieste, ${sec(scelta.ms)}; non contano nei tempi sotto).`);
  if (scelti.length === 0) throw new Fermo('nessun_progetto_adatto');

  // 1. L'anteprima, per prima.
  const misurati = [];
  for (const [i, s] of scelti.entries()) {
    await attendiFinestra(MARGINE);
    let motivi: Record<string, number> = {};
    const log = { info: (x: object) => void (motivi = (x as { singole?: Record<string, number> }).singole ?? motivi) };
    const prima = chieste.length;
    const m = await cronometrata(async () => {
      const progetto = await portale.taskDiretta(s.id);
      const [righe, cliente] = await insieme([esitoDi(leggiRighe(portale, progetto, campi, log)), esitoDi(leggiCliente(portale, cfg.crm, s.clienteId, { conEmail: true }))]);
      return { progetto, righe, cliente };
    });
    const { righe, cliente } = m.valore;
    // Un guasto ferma tutto; un problema dei dati si confronta.
    if (righe.errore && !(righe.errore instanceof ProblemaProforma)) throw righe.errore;
    if (cliente.errore && !(cliente.errore instanceof ProblemaCliente)) throw cliente.errore;
    const codici = Object.entries(motivi).map(([k, n]) => `${k}=${n}`).join(' ');
    const livello2 = controllaProgetto(m.valore.progetto, campi).length;
    const riletture = Object.values(motivi).reduce((a, b) => a + b, 0);
    const strada = riletture === 0 ? 'lettura della lista' : riletture >= livello2 ? `RIPIEGO sulle letture singole (${codici})` : `lettura della lista, con riletture singole (${codici})`;
    scrivi(`Progetto ${i + 1} (sottotask "done" di 3° livello: ${s.terzo ? 'sì' : 'no'})`);
    scrivi(`  anteprima: ${costo(m.t, m.ms)}`);
    scrivi(`  usata: ${strada}`);
    if (cliente.errore) scrivi(`  scheda cliente: ${codiceErrore(cliente.errore)}`);
    const rilette = new Set(chieste.slice(prima));
    misurati.push({ ...m, i, problemaCliente: cliente.errore, rilette, ripiego: riletture > 0 && riletture >= livello2 });
  }

  scrivi('Le scritture di Approva, il PDF e l’email NON sono provati.');

  // 2. Le letture di Approva (le righe dalle sole letture singole, come oggi) e il confronto con l'anteprima.
  let diverso = false;
  let problema: string | undefined;
  // Progetti in cui qualcosa venuto dalla lista è stato davvero confrontato, e righe di 3° livello tra queste.
  let significativi = 0;
  let terzoConfrontate = 0;
  for (const m of misurati) {
    await attendiFinestra(controllaProgetto(m.valore.progetto, campi).length + MARGINE);
    const clienteId = scelti[m.i]!.clienteId;
    const lette = new Map<string, TaskDettaglio>();
    const spia = {
      ...portale,
      taskDiretta: async (id: string) => {
        const t = await portale.taskDiretta(id);
        lette.set(id, t);
        return t;
      },
    };
    const s = await cronometrata(async () => {
      // Come Approva: campi e stati della lista dei documenti, il progetto adesso, poi righe, scheda cliente e nome dell'attività insieme.
      const documenti = presto(insieme([portale.campiLista(c.listId.proforma), portale.statiLista(c.listId.proforma)]));
      const progetto = await portale.taskDiretta(scelti[m.i]!.id);
      await portale.campiLista(lista);
      await documenti();
      const [righe] = await insieme([esitoDi(leggiRigheSingole(spia, progetto, campi)), esitoDi(leggiCliente(portale, cfg.crm, clienteId, { conEmail: true })), portale.nomeSpazio(ID_REALI.proformeSpazio)]);
      return { progetto, righe };
    });
    const { v: oggi, errore } = s.valore.righe;
    if (errore && !(errore instanceof ProblemaProforma)) throw errore;
    const nuove = m.valore.righe;
    scrivi(`Progetto ${m.i + 1}, letture di Approva: ${costo(s.t, s.ms)}`);
    if (oggi && nuove.v) {
      const diff = Object.entries(confrontaRighe(oggi.righe, nuove.v.righe)).filter(([, n]) => n > 0);
      if (diff.length) diverso = true;
      const n = confrontate(s.valore.progetto, lette, m.rilette, campi);
      terzoConfrontate += n.terzo;
      if (n.righe > 0) significativi++;
      if (m.ripiego && !diff.length) scrivi('  confronto non significativo: l’anteprima ha usato le letture singole');
      else {
        scrivi(`  righe uguali a quelle di oggi: ${diff.length ? `no (${diff.map(([k, q]) => `${k}=${q}`).join(' ')})` : 'sì'}`);
        scrivi(`  confrontate con la lista: ${n.righe} righe di sottotask, di cui ${n.terzo} di 3° livello`);
      }
    } else {
      const a = errore ? codiceErrore(errore) : 'nessuno';
      const b = nuove.errore ? codiceErrore(nuove.errore) : 'nessuno';
      if (a === b) problema ??= a;
      else diverso = true;
      scrivi(a === b ? `  le due strade si fermano allo stesso modo: ${a}` : `  righe uguali a quelle di oggi: no (problema di oggi=${a}, della strada nuova=${b})`);
    }
    if (m.problemaCliente) problema ??= codiceErrore(m.problemaCliente);
  }
  if (terzoConfrontate === 0) scrivi('3° livello non provato');
  if (diverso) {
    scrivi('ESITO: DIVERSO misura-proforme');
    return 2;
  }
  if (problema) throw new Fermo(problema);
  if (significativi === 0) {
    scrivi('ESITO: NON_CONFRONTATO misura-proforme');
    return 3;
  }
  scrivi('ESITO: OK misura-proforme');
  return 0;
}

/** Codice di uscita: 0 OK, 2 DIVERSO, 3 NON_CONFRONTATO (nessuna riga venuta dalla lista è stata confrontata), 1 ERRORE. L'ultima riga è sempre l'esito. */
export async function misura(o: OpzioniMisura): Promise<number> {
  // Controllo prima di qualsiasi richiesta: un incolla sbagliato non deve arrivare a ClickUp. Del testo non si stampa nulla.
  const token = o.token.trim();
  if (!/^pk_[A-Za-z0-9_]+$/.test(token)) {
    o.scrivi('Il testo incollato non è una chiave ClickUp: deve iniziare con pk_ e non avere spazi.');
    o.scrivi('ESITO: ERRORE chiave_formato_errato misura-proforme');
    return 1;
  }
  const rifiuto = { workspace: false };
  let scaduto = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<never>((_ok, ko) => {
    timer = setTimeout(() => {
      scaduto = true;
      ko(new Fermo('tempo_scaduto'));
    }, o.limiteMs ?? DURATA_MAX_MS);
  });
  try {
    return await Promise.race([passi({ ...o, token, scrivi: (r) => void (scaduto || o.scrivi(r)) }, () => scaduto, rifiuto), limite]);
  } catch (e) {
    const codice = codiceErrore(e);
    o.scrivi(`ESITO: ERRORE ${codice === 'chiave_rifiutata' && rifiuto.workspace ? 'workspace_non_autorizzato' : codice} misura-proforme`);
    return 1;
  } finally {
    clearTimeout(timer);
  }
}

async function principale(): Promise<number> {
  const errore = (codice: string) => {
    console.log(`ESITO: ERRORE ${codice} misura-proforme`);
    return 1;
  };
  delete process.env.CLICKUP_API_TOKEN;
  process.on('SIGINT', () => {
    errore('interrotto');
    process.exit(130);
  });
  process.on('uncaughtException', () => process.exit(errore('errore_interno')));
  process.on('unhandledRejection', () => process.exit(errore('errore_interno')));
  let token: string;
  try {
    token = (await leggiNascosto('Token ClickUp (non si vede mentre scrivi, non viene salvato): ', process.stdin, process.stderr)).trim();
  } catch (e) {
    return errore((e as Error).message === 'senza_terminale' ? 'senza_terminale' : 'annullato');
  }
  if (!token) return errore('token_vuoto');
  return misura({ token, scrivi: (r) => console.log(r) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await principale());

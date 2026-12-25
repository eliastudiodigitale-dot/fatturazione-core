// Nota di credito dal portale (#9, #24, #115, #124, #132, #142): storno TOTALE di una fattura già inviata allo SDI. Solo owner, OTP recente (#112).
//
// Il servizio NON genera nessun PDF e non parla con lo SDI: assegna il numero (contatore proprio per anno, parte da 1, #1), crea la task in ClickUp e dice a Elia
// quale numero usare: la nota la emette lui sulla piattaforma del commercialista con LO STESSO numero (NN/anno). Totale sempre positivo, il segno lo dà il tipo.
//
// Regole (#132): una sola nota per fattura, importo uguale al totale della fattura (non c'è un importo da scegliere), la fattura deve essere 'inviato_sdi' o
// 'consegnato'. Le fatture non si annullano mai (#9): una proforma o una fattura non ancora inviata allo SDI si rifiutano.
//
// Nel DB nessun legame con la fattura (#74): l'idempotenza sta sul ref della nota (`dashboard|nc:<id fattura>|nota_credito`, refNotaCredito), che dipende solo dalla
// fattura. Un ref che esiste già e non è più da completare dà 409 `nota_gia_emessa`; un ref ancora 'riservato' (ClickUp era giù) si riprende con lo stesso numero.
// Motivo (elenco chiuso, come l'annullo della proforma) e nota libera NON stanno nel DB, né nel registro, né nei log, né negli avvisi: vanno solo nella descrizione
// della task in ClickUp, dove stanno i dati di persone e aziende (#59, #97).
//
// Passi nell'ordine (ogni passo si può ripetere con lo stesso numero):
//   1 controlli e letture (fattura, task della fattura riletta senza cache, campi trovati per nome, voce `nota-credito` di tipo-doc): se qualcosa manca o è doppio
//     NON si riserva nessun numero (#4);
//   2 DB, una transazione: riserva del numero (ref della nota) e registro delle attività (senza audit niente numero);
//   3 ClickUp: task nuova in "proforme e fatture" (cercata prima per chiave `nota_credito|anno|numero`, #16) con tipo-doc, nr-nota, t-nota, d-nota, Business; poi le
//     relazioni nota-fatt (verso la fattura) e cliente-rif (copiato dalla fattura); per ultimo lo stato "complete" (#142);
//   4 DB: stato 'creato'.
// Se ClickUp cade dopo la riserva il numero resta (#6) e il clic successivo riprende da lì. Il worker non tocca le note (src/worker.ts): le completa solo questo file.
import { campiNumerazioneAssenti } from './clickup-campi.js';
import type pg from 'pg';
import { scriviAudit } from './audit.js';
import { mezzanotteRoma } from './api-crm.js';
import { controllaBusta, type Busta } from './busta.js';
import { businessAttivo } from './business.js';
import { businessDiAttivita, norm, opzionePerNome } from './business-clickup.js';
import { ErroreClickUp, chiaveDocumento, contieneChiave, type CampoLista, type NuovaTask, type TaskCrm } from './clickup.js';
import { ErroreClickUpNonDisponibile, clickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import type { Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { inTransazione } from './db.js';
import { cambiaStato, perRef, refNotaCredito, type Documento } from './documenti.js';
import { riservaBusta, type ContestoEmissione } from './emissione.js';
import { T_DATA, T_IMPORTO, T_NUMERO, TIPI_RELAZIONE, scopriCampoClienteDocumenti, trova } from './clickup-campi.js';
import { conLockDocumento } from './lock-documento.js';
import type { Notificatore } from './notifiche.js';
import { controllaStoricaInClickUp, taskDellaFattura } from './fattura-storica.js';
import { annoTask, testoCampo } from './fattura-sdi.js';
import { significato } from './storico-clickup.js';
import { numeroScritto } from './clickup-campi.js';
import { oggiRoma } from './pagamenti.js';
import { MOTIVI_ANNULLO, type MotivoAnnullo } from './proforma-annullo.js';
import { numeroDocumento, type Richiedente } from './proforma-approvazione.js';

/** Stato della task della nota dopo l'emissione (#142): esiste già in "proforme e fatture" (struttura 2026-12-16). Il confronto ignora maiuscole e punteggiatura. */
export const STATO_NOTA = 'complete';
/** Voce del campo tipo-doc (#142). */
export const TIPO_DOC_NOTA = 'nota-credito';
/** Stati della fattura da cui si può emettere la nota (#132). */
export const STATI_FATTURA_CON_NOTA = ['inviato_sdi', 'consegnato'] as const;
/** Motivi: gli stessi dell'annullo della proforma (elenco chiuso, #122), così il portale ha un solo elenco. */
export const MOTIVI_NOTA = MOTIVI_ANNULLO;
export const CODICI_MOTIVO_NOTA: string[] = MOTIVI_NOTA.map((m) => m[0]);

/** #124: la nota non storna né rimborsa l'incasso (Stripe, GoCardless o segnata pagata). */
export const AVVISO_INCASSO = 'Questa fattura risulta incassata (Stripe/GoCardless o segnata pagata): il servizio non storna né rimborsa l\'incasso, va rimborsato a mano.';

const ko = (stato: 400 | 404 | 409 | 422 | 502 | 503, codice: string, messaggio: string, extra: Record<string, unknown> = {}) => new ErroreCrm(stato, messaggio, { codice, ...extra });

export interface DepsNota {
  portale: PortaleClickUp;
  pool: pg.Pool;
  cfg: Pick<Config, 'clickup'>;
  notif: Pick<Notificatore, 'anomalia'>;
  /** Solo la chiave dell'impronta: la nota non mette dati in transito. */
  contesto: ContestoEmissione;
  /** Solo codici e id: mai valori. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void };
}

export interface EsitoNota {
  /** "NN/anno" della nota: il numero da usare sulla piattaforma del commercialista. */
  numero: string;
  anno: number;
  /** Ref della nota nel DB. */
  ref: string;
  /** Id della task della nota in ClickUp. */
  task_id: string;
  /** "NN/anno" della fattura stornata. */
  fattura: string;
  /** Vero se il numero c'era già (un clic precedente era arrivato alla riserva ma non alla fine): nessun numero nuovo. */
  ripresa: boolean;
  /** Frasi da mostrare accanto all'esito (es. fattura senza cliente collegato in ClickUp). */
  avvisi: string[];
}

// ---------------------------------------------------------------- errori

/** Errore pg del CHECK di tipo di `contatori` o `documenti` (23514): la migrazione 010 non è applicata. */
const eMigrazione010Mancante = (e: unknown): boolean => {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  return code === '23514' && typeof message === 'string' && /relation "(contatori|documenti)"/.test(message);
};
/** Errore pg 42883 (funzione inesistente) di `riserva_numero` a 6 parametri: la migrazione 007 non è applicata. */
const eMigrazione007Mancante = (e: unknown): boolean => {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  return code === '42883' && typeof message === 'string' && /riserva_numero/.test(message);
};

/** Un guasto di ClickUp PRIMA della riserva: 502 chiaro, nessun numero in gioco. */
function guastoPrima(deps: DepsNota, e: unknown): unknown {
  if (e instanceof ErroreCrm) return e;
  if (e instanceof ErroreClickUpNonDisponibile || clickUpNonDisponibile(e)) {
    deps.log.warn({ evento: 'nota_credito_clickup_non_disponibile' }, 'nota di credito: ClickUp non disponibile');
    return ko(502, 'clickup_non_disponibile', 'ClickUp non risponde: riprova tra poco. Nessun numero consumato.');
  }
  return e;
}

/** Guasti dopo la riserva: il numero resta e il clic successivo riprende da lì (#6, #110.4). */
function dopoRiserva(deps: DepsNota, e: unknown, numero: string, taskId: string): unknown {
  const extra = { numero, numero_riservato: true };
  if (e instanceof ErroreCrm) return e;
  if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && e.status !== 429 && !clickUpNonDisponibile(e)) {
    deps.notif.anomalia('clickup_documento_rifiutato', { task: taskId, status: e.status });
    deps.log.warn({ evento: 'nota_credito_clickup_rifiuta', status: e.status }, 'nota di credito: ClickUp ha rifiutato un valore');
    return ko(422, 'clickup_ha_rifiutato', `ClickUp ha rifiutato un valore della task della nota (un campo o lo stato "${STATO_NOTA}"). Il numero ${numero} è riservato: controlla la lista "proforme e fatture" e riprova, riprende dallo stesso numero.`, extra);
  }
  if (e instanceof ErroreClickUpNonDisponibile || e instanceof ErroreClickUp) {
    deps.log.warn({ evento: 'nota_credito_clickup_non_disponibile' }, 'nota di credito: ClickUp non disponibile dopo la riserva');
    return ko(502, 'clickup_non_disponibile', `ClickUp non risponde. Il numero ${numero} è riservato: riprova tra poco, riprende dallo stesso numero senza consumarne altri.`, extra);
  }
  return e;
}

// ---------------------------------------------------------------- fattura

/** La fattura da stornare: visibile a chi chiede (altrimenti 404), di tipo fattura, già inviata allo SDI, con la sua task e un'attività. Nessuna scrittura. */
async function caricaFattura(pool: pg.Pool, chi: Pick<Richiedente, 'ambito'>, ref: string): Promise<Documento> {
  const f = await perRef(pool, ref);
  if (!f || (chi.ambito.business !== null && (f.business === null || !chi.ambito.business.includes(f.business)))) throw ko(404, 'documento_non_trovato', 'documento non trovato');
  if (f.tipo === 'nota_credito') throw ko(400, 'non_fattura', 'Una nota di credito non si storna: si emette solo sulle fatture.');
  if (f.tipo !== 'fattura') throw ko(400, 'non_fattura', 'La nota di credito si emette solo su una fattura: una proforma si annulla.');
  if (!(STATI_FATTURA_CON_NOTA as readonly string[]).includes(f.stato))
    throw ko(409, 'fattura_non_inviata', 'La nota di credito si emette solo su una fattura già inviata allo SDI: questa non lo è ancora.');
  if (!f.clickup_task_id) throw ko(409, 'task_mancante', 'La fattura non ha la task in "proforme e fatture": non si può collegare la nota.');
  if (!f.business) throw ko(409, 'business_mancante', 'La fattura non ha un’attività: non si può procedere.');
  return f;
}

// ---------------------------------------------------------------- campi per nome

export interface CampiNota {
  tipoDoc?: { id: string; tipo: string; valore?: string };
  nrNota?: string;
  tNota?: string;
  dNota?: string;
  notaFatt?: string;
  clienteRif?: string;
  /** Nomi dei campi non utilizzabili (mancanti, doppi o di tipo diverso): mai valori. */
  mancanti: string[];
}

/**
 * Campi della lista "proforme e fatture" per la nota (#142), trovati per nome. Il campo del cliente segue la regola dei documenti (variabile CLICKUP_CAMPO_CLIENTE_ID
 * o un solo campo relazione chiamato cliente-rif). tipo-doc può essere un menu (serve la voce "nota-credito") o un testo.
 */
export async function scopriCampiNota(portale: Pick<PortaleClickUp, 'campiLista'>, lista: string, cu: NonNullable<Config['clickup']>, campiLista?: CampoLista[]): Promise<CampiNota> {
  const campi = campiLista ?? (await portale.campiLista(lista));
  const mancanti: string[] = [];
  const out: CampiNota = { mancanti };
  const t = trova(campi, ['tipo-doc'], ['drop_down', 'short_text', 'text']);
  if (!t.id) mancanti.push('tipo-doc');
  else {
    const campo = campi.find((x) => x.id === t.id)!;
    if (campo.type === 'drop_down') {
      const voce = opzionePerNome(campo, [TIPO_DOC_NOTA, 'nota di credito']);
      if (!voce) mancanti.push('tipo-doc (voce nota-credito)');
      else out.tipoDoc = { id: t.id, tipo: campo.type, valore: voce };
    } else out.tipoDoc = { id: t.id, tipo: campo.type, valore: TIPO_DOC_NOTA };
  }
  const uno = (nomi: string[], tipi: readonly string[], etichetta: string): string | undefined => {
    const r = trova(campi, nomi, tipi);
    if (!r.id) mancanti.push(etichetta);
    return r.id;
  };
  out.nrNota = uno(['nr-nota'], T_NUMERO, 'nr-nota');
  out.tNota = uno(['t-nota'], T_IMPORTO, 't-nota');
  out.dNota = uno(['d-nota'], T_DATA, 'd-nota');
  out.notaFatt = uno(['nota-fatt'], TIPI_RELAZIONE, 'nota-fatt');
  const cliente = await scopriCampoClienteDocumenti({ campiLista: async () => campi }, lista, { sovrascrittura: cu.campi.cliente });
  if (!cliente.id) mancanti.push('cliente-rif');
  else out.clienteRif = cliente.id;
  return out;
}

// ---------------------------------------------------------------- task

/** Descrizione della task: numero da usare sulla piattaforma del commercialista, fattura stornata, motivo e nota (solo qui, mai nel DB né nei log). */
function descrizioneNota(nota: Documento, fattura: Documento, motivo: { codice: MotivoAnnullo; nota?: string }): string {
  const etichetta = MOTIVI_NOTA.find((m) => m[0] === motivo.codice)?.[1] ?? motivo.codice;
  return [
    `Nota di credito ${numeroDocumento(nota)}: storno totale della fattura ${numeroDocumento(fattura)}.`,
    `Motivo: ${etichetta}`,
    ...(motivo.nota?.trim() ? [`Nota: ${motivo.nota.trim()}`] : []),
    '',
    `Da emettere sulla piattaforma del commercialista con il numero ${numeroDocumento(nota)}. Il servizio non genera nessun PDF.`,
  ].join('\n');
}

export function taskNota(nota: Documento, fattura: Documento, c: CampiNota, chiave: string, motivo: { codice: MotivoAnnullo; nota?: string }, business?: { campoId: string; opzioneId: string }): NuovaTask {
  const campi: NuovaTask['campi'] = [{ id: chiave, value: chiaveDocumento('nota_credito', nota.anno, nota.numero) }];
  campi.push({ id: c.tipoDoc!.id, value: c.tipoDoc!.valore! });
  campi.push({ id: c.nrNota!, value: nota.numero });
  campi.push({ id: c.tNota!, value: Number(nota.totale) });
  campi.push({ id: c.dNota!, value: mezzanotteRoma(oggiRoma(new Date(nota.data_riserva))).getTime(), value_options: { time: false } });
  if (business) campi.push({ id: business.campoId, value: business.opzioneId });
  return { nome: `NC-${nota.numero}-${nota.anno}`, descrizione: descrizioneNota(nota, fattura, motivo), campi };
}

/** Numeri di nota già in ClickUp (anche fatte a mano) oltre il contatore dell'anno: nessun numero, come per le fatture (#4, #117). */
async function controllaContatoreNote(deps: DepsNota, tutte: TaskCrm[], campiLista: CampoLista[], cu: NonNullable<Config['clickup']>, idNumero: string, idData: string): Promise<void> {
  const anno = Number(oggiRoma().slice(0, 4));
  const ultimo = (await deps.pool.query<{ ultimo: number }>(`SELECT ultimo FROM contatori WHERE anno = $1 AND tipo = 'nota_credito'`, [anno])).rows[0]?.ultimo ?? 0;
  let massimo = 0;
  for (const t of tutte) {
    const nr = testoCampo(t as Parameters<typeof testoCampo>[0], idNumero);
    if (numeroScritto(nr) && annoTask(t, campiLista, cu, idData) === anno) massimo = Math.max(massimo, Number(nr) || 0);
  }
  if (massimo <= ultimo) return;
  deps.notif.anomalia('contatore', { dettaglio: `contatore ${anno}|nota_credito = ${ultimo} < massimo trovato ${massimo}` });
  throw ko(409, 'contatore_indietro', `In ClickUp c’è già una nota di credito ${anno} con un numero più alto (${massimo}) di quello del contatore (${ultimo}). Nessun numero consumato.`, { massimo, contatore: ultimo, anno });
}

// ---------------------------------------------------------------- emissione

/**
 * Emette (o riprende) la nota di credito della fattura `fatturaRef`. Vedi l'intestazione per i passi. Il chiamante controlla permesso, OTP e blocco del servizio.
 * I controlli prima della riserva non consumano numeri; dopo la riserva ogni guasto si riprende con lo stesso numero.
 */
export async function emettiNotaCredito(deps: DepsNota, chi: Richiedente, fatturaRef: string, motivo: { codice: MotivoAnnullo; nota?: string }): Promise<EsitoNota> {
  const cu = deps.cfg.clickup;
  if (!cu) throw ko(409, 'flusso_non_attivo', 'ClickUp non è configurato: la nota di credito non può funzionare.');
  const f0 = await caricaFattura(deps.pool, chi, fatturaRef);
  const refNota = refNotaCredito(f0.id);
  return conLockDocumento(deps.pool, refNota, async () => {
    const f = await caricaFattura(deps.pool, chi, fatturaRef); // riletta sotto il lock
    const esistente = await perRef(deps.pool, refNota);
    if (esistente && esistente.stato !== 'riservato')
      throw ko(409, 'nota_gia_emessa', `Per la fattura ${numeroDocumento(f)} esiste già la nota di credito ${numeroDocumento(esistente)}: una sola nota per fattura.`, { numero: numeroDocumento(esistente), anno: esistente.anno, nota_ref: esistente.ref });
    if (!(await businessAttivo(deps.pool, f.business!))) throw ko(400, 'business_non_valido', 'attività sconosciuta o archiviata');

    // --- 1 controlli e letture: nessun numero in gioco. La task della fattura è riletta adesso (mai dalla cache).
    const lista = cu.listId.fattura;
    let campiLista: CampoLista[];
    let task: Awaited<ReturnType<PortaleClickUp['taskDiretta']>>;
    let campi: CampiNota;
    let business: Awaited<ReturnType<typeof businessDiAttivita>>;
    try {
      try {
        task = await deps.portale.taskDiretta(f.clickup_task_id!);
      } catch (e) {
        if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && !clickUpNonDisponibile(e)) throw ko(409, 'task_non_trovata', 'La task della fattura non si trova più in ClickUp: controlla la lista "proforme e fatture".');
        throw e;
      }
      if (task.archiviata) throw ko(409, 'task_non_valida', 'La task della fattura è archiviata in ClickUp.');
      campiLista = await deps.portale.campiLista(lista);
      if (!taskDellaFattura(task, campiLista, cu, f)) throw ko(409, 'task_non_corrisponde', `La task non porta la chiave o il numero della fattura ${numeroDocumento(f)}: la nota non si emette.`);
      campi = await scopriCampiNota(deps.portale, lista, cu, campiLista);
      // La nota legge e scrive la Chiave documento: se quella configurata è sparita dalla lista, nessun numero (#192). Il campo Anno non lo usa.
      if (campiNumerazioneAssenti(campiLista, cu.campi, []).includes('Chiave documento')) campi.mancanti.push('Chiave documento');
      business = await businessDiAttivita(deps.portale, campiLista, f.business!);
    } catch (e) {
      throw guastoPrima(deps, e);
    }
    if (campi.mancanti.length) {
      deps.notif.anomalia('nota_credito_bloccata', { codice: 'campi_mancanti', fattura: numeroDocumento(f), attivita: f.business });
      throw ko(422, 'campi_nota_mancanti', `Nella lista "proforme e fatture" mancano i campi ${campi.mancanti.join(', ')} (o sono doppi o di tipo diverso): controlla i campi in ClickUp. Nessun numero consumato.`, { mancanti: campi.mancanti });
    }
    if (!business.ok) deps.notif.anomalia(business.motivo === 'campo_mancante' ? 'clickup_campo_business_mancante' : 'clickup_business_voce_mancante', { attivita: f.business, azione: 'aggiungere il campo o la voce Business alla lista dei documenti' });
    try {
      const tutte = await deps.portale.taskDocumenti(lista);
      if (f.fonte === 'storico') controllaStoricaInClickUp(task, tutte, campiLista, cu, f, { totale: true });
      // Una nota già in ClickUp (fatta a mano, relazione nota-fatt verso la fattura): sarebbe la seconda.
      const nostra = esistente ? chiaveDocumento('nota_credito', esistente.anno, esistente.numero) : undefined;
      const altra = tutte.some(
        (x) =>
          !x.archiviata &&
          significato(x.stato) !== 'annullata' &&
          (x.relazioni[campi.notaFatt!] ?? []).some((r) => r.id === f.clickup_task_id) &&
          !(nostra && contieneChiave(testoCampo(x as typeof task, cu.campi.chiave), nostra)) &&
          x.id !== esistente?.clickup_task_id,
      );
      if (altra) throw ko(409, 'nota_gia_in_clickup', 'In ClickUp c’è già una nota di credito collegata a questa fattura: una sola nota per fattura. Nessun numero consumato.');
      if (!esistente) await controllaContatoreNote(deps, tutte, campiLista, cu, campi.nrNota!, campi.dNota!);
    } catch (e) {
      throw guastoPrima(deps, e);
    }
    const clienti = task.relazioni[campi.clienteRif!] ?? [];
    const avvisi = clienti.length === 0 ? ['La fattura non ha un cliente collegato in ClickUp (campo cliente-rif): collegalo anche alla nota.'] : [];
    // #124: nessuno storno automatico degli incassi, solo un avviso. Solo dati del DB (data pagamento, fonte), mai dati del cliente.
    const incassata = (await deps.pool.query<{ pagata: boolean }>('SELECT data_pagamento IS NOT NULL AS pagata FROM documenti WHERE id = $1', [f.id])).rows[0]?.pagata === true;
    if (incassata || f.fonte === 'stripe' || f.fonte === 'gocardless') avvisi.push(AVVISO_INCASSO);

    // --- 2 riserva del numero + registro, in una transazione
    let nota = esistente;
    if (!nota) {
      try {
        nota = await inTransazione(deps.pool, async (db) => {
          const busta: Busta = {
            fonte: 'dashboard',
            ref: refNota,
            tipo: 'nota_credito',
            business: f.business!,
            // Il cliente non è nel DB (#74): contenuto fisso, così l'impronta resta stabile ai ritentativi. Importo = totale della fattura (#132).
            cliente: { ragione_sociale: 'Cliente' },
            righe: [{ descrizione: 'Nota di credito', importo: Number(f.totale) }],
          };
          const errore = controllaBusta(busta, 'dashboard');
          if (errore) throw ko(400, 'busta_non_valida', errore);
          const esito = await riservaBusta(db, busta, deps.contesto);
          if (!esito.ok) throw ko(409, esito.codice, esito.errore);
          // Solo numeri e tipo: mai motivo, nota, nomi o importi (#59, #97).
          await scriviAudit(db, {
            chi: chi.sub,
            ruolo: chi.ruoli,
            rete: chi.rete,
            azione: 'nota_credito.emessa',
            oggetto: refNota,
            business: f.business,
            dettagli: { numero: esito.d.numero, anno: esito.d.anno, tipo: 'nota_credito', fattura: numeroDocumento(f) },
          });
          return esito.d;
        });
      } catch (e) {
        if (eMigrazione010Mancante(e)) {
          deps.notif.anomalia('nota_credito_migrazione_010_mancante', { azione: 'applicare la migrazione 010 col Job (docs/migrazione-010.md): finché manca, nessuna nota di credito riceve un numero' });
          throw ko(503, 'migrazione_010_mancante', 'Migrazione 010 non applicata: le note di credito non si possono emettere. Nessun numero consumato.');
        }
        if (eMigrazione007Mancante(e)) {
          deps.notif.anomalia('fattura_migrazione_007_mancante', { azione: 'applicare la migrazione 007 col Job (docs/migrazione-007.md): finché manca, nessun documento riceve un numero dal servizio' });
          throw ko(503, 'migrazione_007_mancante', 'Migrazione 007 non applicata: non si assegnano numeri. Nessun numero consumato.');
        }
        throw e;
      }
    }
    const numero = numeroDocumento(nota);

    // --- 3 ClickUp: task (cercata per chiave prima di crearla), relazioni, stato per ultimo
    try {
      const chiave = chiaveDocumento('nota_credito', nota.anno, nota.numero);
      let docId = nota.clickup_task_id ?? undefined;
      if (!docId && esistente) {
        const trovate = await deps.portale.cercaPerChiave(lista, chiave);
        if (trovate.length > 1) {
          deps.notif.anomalia('clickup_task_doppie', { chiave, task: trovate.join(',') });
          throw ko(409, 'task_doppie', `In "proforme e fatture" ci sono più task con la chiave della nota ${numero}: sistemale a mano in ClickUp e riprova.`, { numero, numero_riservato: true });
        }
        docId = trovate[0];
      }
      const creata = !docId;
      docId ??= await deps.portale.crea(lista, taskNota(nota, f, campi, cu.campi.chiave, motivo, business.ok ? { campoId: business.campoId, opzioneId: business.opzioneId } : undefined));
      await deps.portale.collegaRelazione(docId, lista, campi.notaFatt!, f.clickup_task_id!);
      for (const cl of clienti) await deps.portale.collegaRelazione(docId, lista, campi.clienteRif!, cl.id);
      if (creata || norm((await deps.portale.taskDiretta(docId)).stato.nome) !== norm(STATO_NOTA)) await deps.portale.aggiorna(docId, lista, { stato: STATO_NOTA });

      // --- 4 DB: la nota è completa
      let d = nota;
      if (d.stato === 'riservato') d = await cambiaStato(deps.pool, refNota, 'creato', { clickupTaskId: docId, dettaglio: { da: 'dashboard', clickup_task_id: docId } });
      return { numero, anno: d.anno, ref: refNota, task_id: docId, fattura: numeroDocumento(f), ripresa: Boolean(esistente), avvisi };
    } catch (e) {
      throw dopoRiserva(deps, e, numero, f.clickup_task_id!);
    }
  });
}

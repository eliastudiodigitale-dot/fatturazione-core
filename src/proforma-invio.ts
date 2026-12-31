// Flusso proforme P4 (#103, #106, #109, #110, #219): Approva con email, "Riprova email" e le proforme approvate la cui email non è partita.
//
// approvaEInvia, sotto un solo lock del documento (src/lock-documento.ts): approvazione (src/proforma-approvazione.ts, approvaSenzaLock) e subito l'email
// con le stesse letture e lo stesso PDF. Un errore dell'email NON è un errore di Approva: il numero e la task ci sono già.
// Email, nell'ordine: PDF e note dalla RAM cifrata, testo; riga `iniziato` salvata PRIMA di chiamare Brevo (se non si salva, non si invia); Brevo (oggetto
// "Hai una nuova fattura proforma NN/anno", copia nascosta all'amministrazione, PDF in allegato, note solo nel corpo, #109); riga con l'esito
// (src/proforma-email-stato.ts); registro (solo numero e anno); PDF e note tolti dalla RAM.
// Mai due email: con `inviata` non si rimanda; con un esito incerto solo con conferma esplicita; "Riprova email" porta l'id dell'ultima riga vista.
//
// Proforme approvate col flusso di prima (nessuna riga `invio`): inviate se c'è l'audit `proforma.inviata` o la task è "pf inviata" o più avanti; con la
// task ancora bozza si possono inviare a mano, con conferma. Nessuna scrittura automatica.
//
// Nei log, negli avvisi e nel registro: solo codici, id di task e numeri di documento, mai nomi, importi, indirizzi o testi (#59, #74, #97).
import type { Allineamento } from './allineamento-clickup.js';
import { SIGNIFICATO_NASCOSTO, significato } from './storico-clickup.js';
import { scriviAudit } from './audit.js';
import { ErroreClickUp, type TaskDettaglio } from './clickup.js';
import { clickUpNonDisponibile } from './clickup-cache.js';
import { ErroreCrm } from './crm-ops.js';
import { ErroreEmail, type ClienteEmail } from './email-brevo.js';
import { ErroreEmailProforma, costruisciEmailProforma, type EmailProforma } from './email-proforma.js';
import { perRef, type Documento } from './documenti.js';
import { conLockDocumento, documentiInLavorazione } from './lock-documento.js';
import {
  STATO_PF_INVIATA,
  approvaSenzaLock,
  conservaNote,
  datiStudio,
  flussoAttivo,
  ko,
  leggiDati,
  leggiProgetto,
  noteValide,
  numeroDocumento,
  preparaPdf,
  refCorrente,
  refVocePf,
  type DepsApprovazione,
  type EsitoApprovazione,
  type LettureProforma,
  type Richiedente,
} from './proforma-approvazione.js';
import { esitoCerto, scriviEsitoInvio, scriviInvio, ultimoInvio, type UltimoInvio } from './proforma-email-stato.js';
import type { Config } from './config.js';
import { cronometra } from './tempi.js';
import { ATTIVITA_DOC } from './sql.js';
import { ERRORE_EMAIL_NON_CONFIGURATA, ERRORE_MITTENTE_MANCANTE } from './variabili-guida.js';

export type DepsInvio = Omit<DepsApprovazione, 'cfg'> & {
  cfg: DepsApprovazione['cfg'] & Pick<Config, 'email'>;
  /** Chi invia le email (Brevo, o il finto dei test). Senza, l'invio è impossibile (409). */
  email?: ClienteEmail;
};

const EMAIL_VALIDA = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Ref delle proforme approvate dal portale: `dashboard|pf-<id del progetto>|proforma`, con `|v2`, `|v3`... per i rifacimenti dopo un annullo (#122; src/proforma-approvazione.ts, refProforma). */
const RE_REF = /^dashboard\|pf-([A-Za-z0-9_-]{1,64})\|proforma(?:\|v\d{1,2})?$/;
/** Quante proforme approvate si considerano al massimo (le più recenti). */
const MAX_DOCUMENTI = 100;

export const MESSAGGIO_INCERTO = 'L’email potrebbe essere partita: controlla su Brevo prima di riprovare.';

export interface EsitoEmail {
  /** `non_inviata`: non si è arrivati a Brevo; `non_prevista`: la proforma risulta già avanti in ClickUp, da qui non si invia. */
  esito: 'inviata' | 'gia_inviata' | 'fallita' | 'incerta' | 'non_inviata' | 'non_prevista';
  messaggio?: string;
  codice?: string;
  /** Id dell'ultima riga di storico dell'invio: lo si rimanda con "Riprova email". */
  ultimo: string | null;
}

export interface EsitoApprovaEInvia extends EsitoApprovazione {
  email: EsitoEmail;
}

// ---------------------------------------------------------------- configurazione e testo

interface Posta {
  trasporto: ClienteEmail;
  mittente: string;
  bcc?: string;
}

function postaDi(deps: DepsInvio): Posta {
  const cfg = deps.cfg.email;
  if (!deps.email || !cfg) throw ko(409, 'email_non_configurata', ERRORE_EMAIL_NON_CONFIGURATA);
  if (!cfg.mittente) throw ko(409, 'mittente_mancante', ERRORE_MITTENTE_MANCANTE);
  return { trasporto: deps.email, mittente: cfg.mittente, bcc: cfg.bccAmministrazione };
}

const noteNonValide = () => ko(400, 'note_non_valide', 'Le note sono troppo lunghe o contengono caratteri non ammessi.');

/** Avviso senza dati personali (solo codice, id di task e numero). */
function nonInviata(deps: DepsInvio, taskId: string, numero: string, codice: string): void {
  deps.notif.anomalia('proforma_email_non_inviata', { codice, task: taskId, numero });
}

function componi(l: LettureProforma, numero: string, totale: number, note: string): EmailProforma {
  return costruisciEmailProforma({ numero, cliente: l.dati.cliente.ragioneSociale, progetto: l.p.progetto.nome, totale, note, studio: l.studio.dati });
}
const nonComponibile = (e: ErroreEmailProforma) => ko(422, 'email_non_costruibile', `L’email non si può comporre: ${e.message}. Controlla Impostazioni > Fatturazione e i dati del progetto.`);

// ---------------------------------------------------------------- stato della task

const statoFinito = (t: Pick<TaskDettaglio, 'stato'>): boolean =>
  t.stato.tipo === 'closed' || t.stato.tipo === 'done' || ['pagata', 'completata', 'annullata', SIGNIFICATO_NASCOSTO].includes(significato(t.stato) ?? '');

async function auditInviata(deps: DepsInvio, ref: string): Promise<boolean> {
  return Boolean((await deps.pool.query(`SELECT 1 FROM audit_log WHERE azione = 'proforma.inviata' AND oggetto = $1 LIMIT 1`, [ref])).rows[0]);
}

async function leggiTaskDocumento(deps: DepsInvio, docId: string): Promise<TaskDettaglio> {
  try {
    return await deps.portale.taskDiretta(docId);
  } catch (e) {
    if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && !clickUpNonDisponibile(e)) throw ko(404, 'task_documento_non_trovata', 'La task di questa proforma non si trova più in "proforme e fatture".');
    throw e;
  }
}

/** Stato della task a "pf inviata". Se non riesce lo si dice con un avviso: non ferma niente. */
async function aggiornaStato(deps: DepsInvio, taskId: string, docId: string, lista: string, numero: string): Promise<boolean> {
  try {
    await deps.portale.aggiorna(docId, lista, { stato: STATO_PF_INVIATA });
    return true;
  } catch (e) {
    deps.notif.anomalia('proforma_email_stato_non_aggiornato', { task: taskId, numero, ...(e instanceof ErroreClickUp ? { status: e.status } : {}) });
    deps.log.warn({ evento: 'proforma_stato_non_aggiornato' }, 'proforma: stato della task non aggiornato');
    return false;
  }
}

// ---------------------------------------------------------------- invio

/**
 * Invia l'email di una proforma 'creato', SENZA prendere il lock: lo tiene chi chiama, che ha già deciso che si può inviare. Lancia per ciò che ferma
 * prima di Brevo (nessuna riga nuova); dopo `iniziato` risponde sempre con un esito.
 */
async function inviaSenzaLock(deps: DepsInvio, posta: Posta, taskId: string, d: Documento, l: LettureProforma, chi: Richiedente, note: string | undefined): Promise<EsitoEmail> {
  const numero = numeroDocumento(d);
  if (!EMAIL_VALIDA.test(l.dati.email)) {
    nonInviata(deps, taskId, numero, 'email_cliente_mancante');
    throw ko(422, 'email_cliente_mancante', 'Nella scheda del cliente manca l’email di lavoro (o non è valida): compilala in ClickUp e riprova.');
  }
  if (Number(d.totale).toFixed(2) !== l.dati.totali.totale.toFixed(2)) {
    throw ko(409, 'totale_cambiato', `Il totale del progetto è cambiato dopo l'assegnazione del numero ${numero}: riportalo com'era prima di inviare. Il PDF usa i valori del progetto: un totale modificato a mano va riportato anche lì.`);
  }
  conservaNote(deps, d.ref, note);
  const { pdf, nomeFile, note: notaRam } = await preparaPdf(deps, taskId, d, l);
  let email: EmailProforma;
  try {
    email = componi(l, numero, Number(d.totale), notaRam);
  } catch (e) {
    if (!(e instanceof ErroreEmailProforma)) throw e;
    nonInviata(deps, taskId, numero, e.codice);
    throw nonComponibile(e);
  }

  // Il segno si salva PRIMA di Brevo: se il servizio cade durante l'invio, l'esito risulta incerto e non si rimanda da soli.
  let iniziato: string;
  try {
    iniziato = await scriviInvio(deps.pool, d.id, 'iniziato');
  } catch (e) {
    deps.log.error({ evento: 'proforma_invio_non_registrato', pg: (e as { code?: string }).code }, 'proforma: invio non registrato, email non mandata');
    nonInviata(deps, taskId, numero, 'invio_non_registrato');
    throw ko(503, 'invio_non_registrato', 'Non riesco a registrare l’invio: l’email non è partita. Riprova.');
  }
  try {
    const trasporto = posta.trasporto;
    await cronometra('brevoMs', () => trasporto.inviaEmail({
      mittente: { email: posta.mittente, ...(l.studio.dati.ragione_sociale ? { nome: l.studio.dati.ragione_sociale } : {}) },
      a: [{ email: l.dati.email }],
      ...(posta.bcc ? { bcc: [{ email: posta.bcc }] } : {}),
      oggetto: email.oggetto,
      html: email.html,
      testo: email.testo,
      allegati: [{ nome: nomeFile, base64: pdf.toString('base64') }],
    }));
  } catch (e) {
    // Certo solo un rifiuto noto di Brevo; tutto il resto (timeout, rete, 5xx, errore imprevisto) è incerto.
    const codice = e instanceof ErroreEmail ? e.codice : 'errore_imprevisto';
    const certo = e instanceof ErroreEmail && esitoCerto(e.codice);
    const riga = await scriviEsitoInvio(deps.pool, d.id, certo ? 'fallita' : 'incerta', codice, deps.log);
    nonInviata(deps, taskId, numero, codice);
    deps.log.warn({ evento: 'proforma_email_non_inviata', codice }, 'proforma: email non inviata');
    if (!certo) return { esito: 'incerta', codice, messaggio: MESSAGGIO_INCERTO, ultimo: riga ?? iniziato };
    return { esito: 'fallita', codice, messaggio: messaggioFallita(codice), ultimo: riga ?? iniziato };
  }

  // Da qui l'email è partita.
  const riga = await scriviEsitoInvio(deps.pool, d.id, 'inviata', undefined, deps.log);
  try {
    await scriviAudit(deps.pool, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'proforma.inviata', oggetto: d.ref, business: d.business ?? undefined, dettagli: { numero: d.numero, anno: d.anno, tipo: 'proforma' } });
  } catch (e) {
    deps.log.error({ evento: 'proforma_audit_non_scritto', azione: 'proforma.inviata', pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
  }
  deps.contesto.transito.togli(refVocePf(d.ref));
  return { esito: 'inviata', ultimo: riga ?? iniziato };
}

/** Perché Brevo ha rifiutato, in parole brevi. */
export function messaggioFallita(codice: string | null | undefined): string {
  if (codice === 'dati_non_validi') return 'Brevo non ha accettato l’email: controlla l’indirizzo del cliente e la dimensione del PDF.';
  if (codice === 'chiave_errata') return 'La chiave di Brevo non è valida.';
  if (codice === 'troppe_richieste') return 'Brevo è occupato: riprova tra poco.';
  return 'Brevo ha rifiutato l’email.';
}

/** Cosa dire di un invio già scritto in storico (clic ripetuto su Approva): nessuna email. */
function esitoDaUltimo(u: UltimoInvio): EsitoEmail {
  if (u.stato === 'inviata') return { esito: 'gia_inviata', ultimo: u.id };
  if (u.stato === 'fallita') return { esito: 'fallita', codice: u.codice ?? undefined, messaggio: messaggioFallita(u.codice), ultimo: u.id };
  if (u.stato === 'previsto') return { esito: 'non_inviata', ultimo: u.id };
  return { esito: 'incerta', messaggio: MESSAGGIO_INCERTO, ultimo: u.id };
}

// ---------------------------------------------------------------- approva e invia

/**
 * Approva la proforma del progetto `taskId` e manda subito l'email (con le note, se ci sono). Gli errori prima del documento 'creato' escono come errori HTTP
 * (con `numero_riservato` se il numero c'è); dopo, l'esito dell'email sta nella risposta.
 */
export async function approvaEInvia(deps: DepsInvio, taskId: string, chi: Richiedente, o: { note?: string; impronta?: string } = {}): Promise<EsitoApprovaEInvia> {
  const cu = flussoAttivo(deps);
  if (o.note !== undefined && !noteValide(o.note)) throw noteNonValide();
  const posta = postaDi(deps);
  // Versione corrente (#122): dopo un annullo la proforma del progetto si rifà con un ref nuovo e quindi un numero nuovo.
  const { ref, versione } = await refCorrente(deps.pool, taskId);
  return conLockDocumento(deps.pool, ref, async () => {
    // Le note si tengono da subito: se Approva si ferma dopo la riserva, la ripresa le trova. Finché il documento non c'è, invece, un clic senza note
    // scarta quelle di un tentativo di prima: la finestra non le mostra e non devono partire.
    conservaNote(deps, ref, o.note ?? ((await perRef(deps.pool, ref)) ? undefined : ''));
    const a = await approvaSenzaLock(deps, taskId, chi, ref, versione, {
      impronta: o.impronta,
      primaDelNumero: (l) => {
        try {
          componi(l, `1/${new Date().getFullYear()}`, l.dati.totali.totale, o.note ?? '');
        } catch (e) {
          if (e instanceof ErroreEmailProforma) throw nonComponibile(e);
          throw e;
        }
      },
      taskEsistente: async (docId, d) => {
        const task = await leggiTaskDocumento(deps, docId);
        if (statoFinito(task)) return false;
        const sig = significato(task.stato);
        if (sig === 'bozza') {
          await deps.portale.aggiorna(docId, cu.listId.proforma, { stato: STATO_PF_INVIATA });
          return !(await auditInviata(deps, d.ref));
        }
        // Già "pf inviata": con il documento ancora riservato l'ha messa questo flusso, prima dell'email; altrimenti vale lo storico.
        return sig === 'aperta' && (d.stato === 'riservato' || (await ultimoInvio(deps.pool, d.id))?.stato === 'previsto');
      },
    });
    const numero = a.esito.numero;
    const u = await ultimoInvio(deps.pool, a.d.id);
    if (u && u.stato !== 'previsto') return { ...a.esito, email: esitoDaUltimo(u) };
    if (!u || !a.inviabile) return { ...a.esito, email: { esito: 'non_prevista', messaggio: 'La proforma risulta già avanti in ClickUp: nessuna email da qui.', ultimo: null } };

    deps.passo?.('email', numero);
    let email: EsitoEmail;
    try {
      let l = a.letture;
      if (!l) {
        const studio = await datiStudio(deps);
        const p = await leggiProgetto(deps, taskId);
        l = { studio, p, dati: await leggiDati(deps, p, taskId, { conEmail: true }) };
      }
      email = await inviaSenzaLock(deps, posta, taskId, a.d, l, chi, o.note);
    } catch (e) {
      // Il numero e la task ci sono già: l'email si riprova da "Riprova email".
      conservaNote(deps, ref, o.note);
      deps.log.warn({ evento: 'proforma_email_non_inviata', codice: e instanceof ErroreCrm ? String(e.extra?.codice ?? '') : 'errore' }, 'proforma: email non inviata');
      email = {
        esito: 'non_inviata',
        codice: e instanceof ErroreCrm ? String(e.extra?.codice ?? '') || undefined : undefined,
        messaggio: e instanceof ErroreCrm ? e.message : 'L’email non è partita: riprova tra poco.',
        ultimo: (await ultimoInvio(deps.pool, a.d.id).catch(() => undefined))?.id ?? null,
      };
    }
    return { ...a.esito, pdf_pronto: deps.contesto.transito.ha(refVocePf(ref)), email };
  });
}

// ---------------------------------------------------------------- riprova email

export interface RichiestaRiprova {
  note?: string;
  /** Id dell'ultima riga dell'invio che la pagina ha visto (null = nessuna). */
  ultimo: string | null;
  conferma_incerto?: boolean;
}

export async function riprovaEmail(deps: DepsInvio, taskId: string, chi: Richiedente, r: RichiestaRiprova): Promise<{ numero: string; email: EsitoEmail }> {
  const cu = flussoAttivo(deps);
  if (r.note !== undefined && !noteValide(r.note)) throw noteNonValide();
  const posta = postaDi(deps);
  const { ref } = await refCorrente(deps.pool, taskId);
  return conLockDocumento(deps.pool, ref, async () => {
    const d = await perRef(deps.pool, ref);
    if (!d || d.stato !== 'creato' || !d.clickup_task_id) throw ko(409, 'non_approvata', 'La proforma non è ancora stata approvata.');
    const numero = numeroDocumento(d);
    const u = await ultimoInvio(deps.pool, d.id);
    // Due schede: chi arriva con una riga vecchia non invia.
    if ((u?.id ?? null) !== r.ultimo) throw ko(409, 'esito_cambiato', 'L’esito dell’invio è cambiato: la pagina si aggiorna.');
    if (u?.stato === 'inviata') return { numero, email: { esito: 'gia_inviata', ultimo: u.id } };
    const gia = { numero, email: { esito: 'gia_inviata' as const, ultimo: u?.id ?? null } };
    if (!u && (await auditInviata(deps, ref))) return gia;
    const task = await leggiTaskDocumento(deps, d.clickup_task_id);
    const sig = significato(task.stato);
    // Flusso di prima: "pf inviata" vuol dire che l'email è partita.
    if (!u && sig === 'aperta') return gia;
    const fattura = (await deps.pool.query(`SELECT 1 FROM documenti WHERE tipo = 'fattura' AND stato <> 'annullato' AND clickup_task_id = $1 LIMIT 1`, [d.clickup_task_id])).rows[0];
    if (fattura || statoFinito(task) || (sig !== 'bozza' && sig !== 'aperta')) throw ko(409, 'stato_non_ammesso', 'La proforma è annullata, pagata o già fatturata: l’email non si invia da qui.');
    const incerto = !u || u.stato === 'iniziato' || u.stato === 'incerta';
    if (incerto && r.conferma_incerto !== true) throw ko(409, 'conferma_richiesta', u ? MESSAGGIO_INCERTO : 'Approvata col flusso di prima: conferma che l’email non è partita.');
    const studio = await datiStudio(deps);
    const p = await leggiProgetto(deps, taskId);
    const dati = await leggiDati(deps, p, taskId, { conEmail: true });
    const email = await inviaSenzaLock(deps, posta, taskId, d, { studio, p, dati }, chi, r.note);
    if (email.esito === 'inviata' && sig === 'bozza') await aggiornaStato(deps, taskId, d.clickup_task_id, cu.listId.proforma, numero);
    return { numero, email };
  });
}

// ---------------------------------------------------------------- email da riprovare

export interface EmailDaRiprovare {
  /** Id del progetto in ClickUp: è l'id della rotta. */
  task_id: string;
  /** "NN/anno". */
  numero: string;
  anno: number;
  /** Data della riserva (AAAA-MM-GG, fuso di Roma, #5). */
  data: string;
  totale: number;
  attivita: string | null;
  /** `vecchia`: approvata col flusso di prima; `non_verificato`: ClickUp non si legge, nessun pulsante. */
  esito: 'non_partita' | 'fallita' | 'incerta' | 'vecchia' | 'non_verificato';
  codice: string | null;
  ultimo: string | null;
  /** Ci sono note per l'email ancora in RAM. */
  note_salvate: boolean;
}

const giornoRoma = (d: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

interface RigaDb {
  id: string;
  ref: string;
  numero: number;
  anno: number;
  data_riserva: Date;
  business: string | null;
  clickup_task_id: string;
  totale: string;
}

/** Significati dello stato di ClickUp con cui una proforma non ha più un'email da riprovare. */
const CHIUSE = new Set<string>(['pagata', 'completata', 'conclusa_contanti', 'annullata']);

/**
 * Le proforme approvate dal portale la cui email non risulta partita. Per chi ha righe `invio` basta il DB; ClickUp (elenco della lista, in cache 3 minuti)
 * serve solo per quelle approvate col flusso di prima. Quelle con un lavoro in corso non compaiono. Solo lettura.
 */
export async function elencaDaRiprovare(deps: DepsInvio & { allineamento?: Pick<Allineamento, 'significato'> }): Promise<{ documenti: EmailDaRiprovare[]; vecchio: boolean }> {
  const cu = flussoAttivo(deps);
  const righe = (
    await deps.pool.query<RigaDb>(
      `SELECT d.id::text AS id, d.ref, d.numero, d.anno, d.data_riserva, ${ATTIVITA_DOC} AS business, d.clickup_task_id, d.totale::text AS totale
         FROM documenti d
        WHERE d.tipo = 'proforma' AND d.stato = 'creato' AND d.data_pagamento IS NULL AND d.clickup_task_id IS NOT NULL AND (d.ref LIKE 'dashboard|pf-%|proforma' OR d.ref LIKE 'dashboard|pf-%|proforma|v%')
          AND NOT EXISTS (SELECT 1 FROM documenti f WHERE f.tipo = 'fattura' AND f.stato <> 'annullato' AND f.clickup_task_id = d.clickup_task_id)
        ORDER BY d.anno DESC, d.numero DESC
        LIMIT $1`,
      [MAX_DOCUMENTI],
    )
  ).rows;
  if (righe.length === 0) return { documenti: [], vecchio: false };
  const inCorso = await documentiInLavorazione(deps.pool, righe.map((r) => r.ref));
  const documenti: EmailDaRiprovare[] = [];
  let lista: { stati: Map<string, TaskDettaglio['stato']>; vecchio: boolean } | null | undefined;
  const statiTask = async () => {
    if (lista !== undefined) return lista;
    try {
      const letto = await deps.portale.elencoCompleto(cu.listId.proforma);
      lista = { stati: new Map(letto.valore.filter((t) => !t.archiviata).map((t) => [t.id, t.stato])), vecchio: letto.vecchio };
    } catch (e) {
      if (!clickUpNonDisponibile(e) && !(e instanceof ErroreClickUp)) throw e;
      lista = null;
    }
    return lista;
  };
  for (const r of righe) {
    const progetto = RE_REF.exec(r.ref)?.[1];
    if (!progetto || inCorso.has(r.ref)) continue;
    // Pagata, completata o annullata secondo lo stato di ClickUp già in memoria (nel DB l'incasso di una proforma non c'è): l'email non serve più.
    if (CHIUSE.has(deps.allineamento?.significato(r.clickup_task_id) ?? '')) continue;
    const u = await ultimoInvio(deps.pool, r.id);
    let esito: EmailDaRiprovare['esito'];
    if (u) {
      if (u.stato === 'inviata') continue;
      esito = u.stato === 'previsto' ? 'non_partita' : u.stato === 'fallita' ? 'fallita' : 'incerta';
    } else {
      if (await auditInviata(deps, r.ref)) continue;
      const l = await statiTask();
      if (!l) esito = 'non_verificato';
      else {
        const stato = l.stati.get(r.clickup_task_id);
        if (!stato || statoFinito({ stato }) || significato(stato) !== 'bozza') continue;
        esito = 'vecchia';
      }
    }
    documenti.push({
      task_id: progetto,
      numero: numeroDocumento(r),
      anno: r.anno,
      data: giornoRoma(new Date(r.data_riserva)),
      totale: Number(r.totale),
      attivita: r.business,
      esito,
      codice: u?.codice ?? null,
      ultimo: u?.id ?? null,
      note_salvate: Boolean(deps.contesto.transito.leggi<{ note?: string }>(refVocePf(r.ref))?.note),
    });
  }
  return { documenti, vecchio: Boolean(lista?.vecchio) };
}

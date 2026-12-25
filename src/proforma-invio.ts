// Flusso proforme P4 (#103, #105, #106, #109, #110): le proforme approvate da inviare e l'invio dell'email al cliente con Brevo.
//
// "Approvata da inviare" = documento proforma 'creato' approvato dal portale (ref `dashboard|pf-<progetto>|proforma`) la cui task in "proforme e fatture" non è
// ancora "pf inviata". Nessuna migrazione e nessuno stato nuovo nel DB (#110.2): che l'email manchi lo dice lo stato della task in ClickUp.
//
// Invia email, nell'ordine (un solo lavoro alla volta sul documento: src/lock-documento.ts):
//   1 controlli senza effetti: Brevo configurato, mittente, task già "pf inviata"? (allora non si rimanda: idempotenza), dati dello studio, progetto e scheda
//     cliente riletti da ClickUp (email del destinatario: mai salvata), totale invariato, testo dell'email;
//   2 PDF dalla RAM cifrata, o rigenerato identico da ClickUp con Gotenberg (preparaPdf); note dalla RAM (o dal corpo della richiesta);
//   3 invio con Brevo (oggetto "Hai una nuova fattura proforma NN/anno", copia nascosta all'amministrazione, PDF in allegato, note solo nel corpo, #109);
//   4 registro (solo numero e anno), PDF e note tolti dalla RAM, stato della task "pf inviata".
// Se l'email è partita ma lo stato della task non si aggiorna, la voce in RAM ricorda `inviata`: il clic successivo aggiorna solo lo stato, senza rimandare.
//
// Fail closed (#4): senza email del cliente, senza Brevo, con un errore di Brevo, nessun cambio di stato e un avviso senza dati personali.
// Nei log, negli avvisi e nel registro: solo codici, id di task e numeri di documento, mai nomi, importi, indirizzi o testi (#59, #74, #97).
import { SIGNIFICATO_NASCOSTO, significato } from './storico-clickup.js';
import { scriviAudit } from './audit.js';
import { ErroreClickUp, type TaskCrm } from './clickup.js';
import { clickUpNonDisponibile } from './clickup-cache.js';
import { ErroreEmail, type ClienteEmail } from './email-brevo.js';
import { ErroreEmailProforma, costruisciEmailProforma } from './email-proforma.js';
import { perRef, type Documento } from './documenti.js';
import { conLockDocumento } from './lock-documento.js';
import {
  STATO_PF_INVIATA,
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
  salvaNoteSenzaLock,
  scopriRelazioni,
  type DepsApprovazione,
  type Richiedente,
  type VocePf,
} from './proforma-approvazione.js';
import type { Config } from './config.js';
import { ATTIVITA_DOC } from './sql.js';

export type DepsInvio = Omit<DepsApprovazione, 'cfg'> & {
  cfg: DepsApprovazione['cfg'] & Pick<Config, 'email'>;
  /** Chi invia le email (Brevo, o il finto dei test). Senza, l'invio è impossibile (409). */
  email?: ClienteEmail;
};

const EMAIL_VALIDA = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Ref delle proforme approvate dal portale: `dashboard|pf-<id del progetto>|proforma`, con `|v2`, `|v3`... per i rifacimenti dopo un annullo (#122; src/proforma-approvazione.ts, refProforma). */
const RE_REF = /^dashboard\|pf-([A-Za-z0-9_-]{1,64})\|proforma(?:\|v\d{1,2})?$/;
/** Quante proforme approvate si considerano al massimo (le più recenti). */
const MAX_DA_INVIARE = 100;

const confrontabile = (s: string): string => s.trim().toLowerCase();
const giaInviata = (stato: { nome: string }): boolean => confrontabile(stato.nome) === confrontabile(STATO_PF_INVIATA);
/** Stati di una task finita (pagata, completata): una proforma già trasformata in fattura non è più "da inviare". */
const statoFinito = (stato: { tipo: string }): boolean => stato.tipo === 'closed' || stato.tipo === 'done';

// ---------------------------------------------------------------- elenco "approvate da inviare"

export interface DocumentoDaInviare {
  /** Id del progetto in ClickUp: è l'id delle rotte (approva, note, invia). */
  task_id: string;
  /** "NN/anno". */
  numero: string;
  anno: number;
  /** Data della riserva (AAAA-MM-GG, fuso di Roma, #5). */
  data: string;
  totale: number;
  /** Nome della task del documento in "proforme e fatture". */
  documento: string;
  /** Nome del cliente dalla relazione della task, se ClickUp lo manda (null = da vedere in ClickUp). */
  cliente: string | null;
  attivita: string | null;
  attivita_nome: string | null;
  /** Il PDF è già in RAM (se no si rigenera all'invio). */
  pdf_pronto: boolean;
  /** Ci sono note salvate in RAM per l'email. */
  note_salvate: boolean;
}

const giornoRoma = (d: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

interface RigaDb {
  ref: string;
  numero: number;
  anno: number;
  data_riserva: Date;
  business: string | null;
  clickup_task_id: string;
  totale: string;
}

/**
 * Le proforme approvate dal portale che aspettano l'email. Il DB dice quali documenti sono 'creato' (senza fattura sulla stessa task); ClickUp dice a che punto
 * è la task (una sola lettura dell'elenco della lista, in cache 3 minuti, invalidata da ogni scrittura del portale). Task non trovate nell'elenco (archiviate,
 * tolte) e task già "pf inviata" o finite non compaiono. Solo lettura.
 */
export async function elencaDaInviare(deps: DepsInvio): Promise<{ documenti: DocumentoDaInviare[]; vecchio: boolean }> {
  const cu = flussoAttivo(deps);
  const righe = (
    await deps.pool.query<RigaDb>(
      `SELECT d.ref, d.numero, d.anno, d.data_riserva, ${ATTIVITA_DOC} AS business, d.clickup_task_id, d.totale::text AS totale
         FROM documenti d
        WHERE d.tipo = 'proforma' AND d.stato = 'creato' AND d.clickup_task_id IS NOT NULL AND (d.ref LIKE 'dashboard|pf-%|proforma' OR d.ref LIKE 'dashboard|pf-%|proforma|v%')
          AND NOT EXISTS (SELECT 1 FROM documenti f WHERE f.tipo = 'fattura' AND f.stato <> 'annullato' AND f.clickup_task_id = d.clickup_task_id)
        ORDER BY d.anno DESC, d.numero DESC
        LIMIT $1`,
      [MAX_DA_INVIARE],
    )
  ).rows;
  if (righe.length === 0) return { documenti: [], vecchio: false };

  const letto = await deps.portale.elencoCompleto(cu.listId.proforma);
  const perId = new Map<string, TaskCrm>(letto.valore.map((t) => [t.id, t]));
  const campoCliente = scopriRelazioni(await deps.portale.campiLista(cu.listId.proforma), [], cu.campi).documento.clienteRif;
  const nomiAttivita = new Map<string, string | null>();
  const nomeAttivita = async (id: string | null): Promise<string | null> => {
    if (!id) return null;
    if (!nomiAttivita.has(id)) {
      try {
        nomiAttivita.set(id, await deps.portale.nomeSpazio(id));
      } catch (e) {
        if (clickUpNonDisponibile(e) || e instanceof ErroreClickUp) nomiAttivita.set(id, null); // il nome è un di più
        else throw e;
      }
    }
    return nomiAttivita.get(id) ?? null;
  };

  const documenti: DocumentoDaInviare[] = [];
  for (const r of righe) {
    const progetto = RE_REF.exec(r.ref)?.[1];
    const t = perId.get(r.clickup_task_id);
    if (!progetto || !t || t.archiviata || giaInviata(t.stato) || statoFinito(t.stato) || significato(t.stato) === SIGNIFICATO_NASCOSTO) continue;
    const voce = deps.contesto.transito.leggi<VocePf>(refVocePf(r.ref));
    documenti.push({
      task_id: progetto,
      numero: numeroDocumento(r),
      anno: r.anno,
      data: giornoRoma(new Date(r.data_riserva)),
      totale: Number(r.totale),
      documento: t.nome,
      cliente: (campoCliente ? t.relazioni[campoCliente]?.[0]?.nome : undefined) || null,
      attivita: r.business,
      attivita_nome: await nomeAttivita(r.business),
      pdf_pronto: Boolean(voce?.pdf),
      note_salvate: Boolean(voce?.note),
    });
  }
  return { documenti, vecchio: letto.vecchio };
}

// ---------------------------------------------------------------- invio

export interface EsitoInvio {
  /** "NN/anno". */
  numero: string;
  /** Vero se la task era già "pf inviata": nessuna email nuova (doppio clic, due finestre). */
  gia_inviata: boolean;
  /** Vero se l'email era già partita in un tentativo precedente e questa volta si è solo aggiornato lo stato. */
  solo_stato: boolean;
  stato: typeof STATO_PF_INVIATA;
}

/** Avviso senza dati personali (solo codice, id di task e numero) e la risposta di chi chiede. */
function nonInviata(deps: DepsInvio, taskId: string, numero: string, codice: string): void {
  deps.notif.anomalia('proforma_email_non_inviata', { codice, task: taskId, numero });
}

/**
 * Invia l'email della proforma approvata del progetto `taskId` e porta la task del documento a "pf inviata". `note` (facoltativa): se c'è (non vuota) sostituisce
 * le note in RAM; se manca si usano quelle già salvate. Vedi l'intestazione del file per i passi e i casi di guasto.
 */
export async function inviaProforma(deps: DepsInvio, taskId: string, chi: Richiedente, note?: string): Promise<EsitoInvio> {
  const cu = flussoAttivo(deps);
  const cfgEmail = deps.cfg.email;
  const trasporto = deps.email;
  const mittente = cfgEmail?.mittente;
  if (!trasporto || !cfgEmail) throw ko(409, 'email_non_configurata', 'Brevo non è configurato (BREVO_API_KEY in Impostazioni > Variabili): l’email non si può inviare.');
  if (!mittente) throw ko(409, 'mittente_mancante', 'Manca il mittente delle email (EMAIL_MITTENTE in Impostazioni > Variabili): l’email non si può inviare.');
  if (note !== undefined && !noteValide(note)) throw ko(400, 'note_non_valide', 'Le note sono troppo lunghe o contengono caratteri non ammessi.');
  const { ref } = await refCorrente(deps.pool, taskId);

  return conLockDocumento(deps.pool, ref, async () => {
    const d: Documento | undefined = await perRef(deps.pool, ref);
    if (!d || d.stato !== 'creato' || !d.clickup_task_id) throw ko(409, 'non_approvata', 'La proforma non è ancora stata approvata: prima si approva, poi si invia.');
    const docId = d.clickup_task_id;
    const numero = numeroDocumento(d);
    const esito = (g: boolean, s: boolean): EsitoInvio => ({ numero, gia_inviata: g, solo_stato: s, stato: STATO_PF_INVIATA });
    const transito = deps.contesto.transito;

    // Idempotenza: la verità è lo stato della task in ClickUp, riletto adesso (mai dalla cache).
    let task;
    try {
      task = await deps.portale.taskDiretta(docId);
    } catch (e) {
      if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && !clickUpNonDisponibile(e)) throw ko(404, 'task_documento_non_trovata', 'La task di questa proforma non si trova più in "proforme e fatture".');
      throw e;
    }
    if (giaInviata(task.stato)) {
      transito.togli(refVocePf(ref));
      return esito(true, false);
    }
    // L'email è già partita ma lo stato non si era aggiornato: si aggiorna solo lo stato, senza rimandarla.
    if (transito.leggi<VocePf>(refVocePf(ref))?.inviata) {
      await aggiornaStato(deps, taskId, docId, cu.listId.proforma, numero);
      transito.togli(refVocePf(ref));
      return esito(false, true);
    }

    // Controlli senza effetti: dati dello studio, progetto, scheda cliente (email), totale, testo.
    const studio = await datiStudio(deps);
    const p = await leggiProgetto(deps, taskId);
    const dati = await leggiDati(deps, p, taskId, { conEmail: true });
    if (!EMAIL_VALIDA.test(dati.email)) {
      nonInviata(deps, taskId, numero, 'email_cliente_mancante');
      throw ko(422, 'email_cliente_mancante', 'Nella scheda del cliente manca l’email di lavoro (o non è valida): compilala in ClickUp e riprova. L’email non è partita.');
    }
    if (Number(d.totale).toFixed(2) !== dati.totali.totale.toFixed(2)) {
      throw ko(409, 'totale_cambiato', `Il totale del progetto è cambiato dopo l'assegnazione del numero ${numero}: riportalo com'era prima di inviare. Il PDF usa i valori del progetto: un totale modificato a mano va riportato anche lì.`);
    }
    if (note !== undefined && note.trim() !== '') await salvaNoteSenzaLock(deps, taskId, note);
    const { pdf, nomeFile, note: notaRam } = await preparaPdf(deps, taskId, d, { studio, p, dati });

    let email;
    try {
      email = costruisciEmailProforma({ numero, cliente: dati.cliente.ragioneSociale, progetto: p.progetto.nome, totale: Number(d.totale), note: notaRam, studio: studio.dati });
    } catch (e) {
      if (!(e instanceof ErroreEmailProforma)) throw e;
      nonInviata(deps, taskId, numero, e.codice);
      throw ko(422, 'email_non_costruibile', `L’email non si può comporre: ${e.message}. Controlla Impostazioni > Fatturazione e i dati del progetto. L’email non è partita.`);
    }

    // Invio. Un errore di Brevo = nessun cambio di stato (si può riprovare): il PDF e le note restano in RAM.
    const bcc = cfgEmail.bccAmministrazione;
    try {
      await trasporto.inviaEmail({
        mittente: { email: mittente, ...(studio.dati.ragione_sociale ? { nome: studio.dati.ragione_sociale } : {}) },
        a: [{ email: dati.email }],
        ...(bcc ? { bcc: [{ email: bcc }] } : {}),
        oggetto: email.oggetto,
        html: email.html,
        testo: email.testo,
        allegati: [{ nome: nomeFile, base64: pdf.toString('base64') }],
      });
    } catch (e) {
      if (!(e instanceof ErroreEmail)) throw e;
      nonInviata(deps, taskId, numero, e.codice);
      deps.log.warn({ evento: 'proforma_email_non_inviata', codice: e.codice }, 'proforma: email non inviata');
      if (e.codice === 'dati_non_validi') throw ko(422, 'email_non_valida', 'Brevo non ha accettato l’email: controlla l’indirizzo del cliente e la dimensione del PDF. L’email non è partita.');
      // Timeout o rete caduta: l'esito è INCERTO (la richiesta può essere arrivata a Brevo). Non si dice "non è partita": prima di riprovare si guarda il registro dei transazionali.
      if (e.codice === 'tempo_scaduto' || e.codice === 'non_raggiungibile') {
        throw ko(502, 'email_esito_incerto', `Brevo non ha risposto: l’email della proforma ${numero} potrebbe essere partita. Controlla il registro dei transazionali su Brevo prima di riprovare; lo stato della task non è cambiato.`, { numero, esito_incerto: true });
      }
      throw ko(e.riprovabile ? 502 : 422, 'email_non_inviata', `${e.message[0]!.toUpperCase()}${e.message.slice(1)}. L’email non è partita e lo stato non è cambiato: riprova.`, { numero });
    }

    // Da qui l'email è partita. Le note servivano solo all'email: si cancellano; il PDF resta finché lo stato non è aggiornato.
    transito.metti<VocePf>(refVocePf(ref), { pdf: pdf.toString('base64'), nomeFile, inviata: true });
    try {
      await scriviAudit(deps.pool, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'proforma.inviata', oggetto: ref, business: d.business ?? undefined, dettagli: { numero: d.numero, anno: d.anno, tipo: 'proforma' } });
    } catch (e) {
      deps.log.error({ evento: 'proforma_audit_non_scritto', azione: 'proforma.inviata', pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
    await aggiornaStato(deps, taskId, docId, cu.listId.proforma, numero);
    transito.togli(refVocePf(ref));
    return esito(false, false);
  });
}

/** Stato della task del documento a "pf inviata". Se non riesce, l'email è già partita: lo si dice chiaro (non rimandarla) e si avvisa il centro avvisi. */
async function aggiornaStato(deps: DepsInvio, taskId: string, docId: string, lista: string, numero: string): Promise<void> {
  try {
    await deps.portale.aggiorna(docId, lista, { stato: STATO_PF_INVIATA });
  } catch (e) {
    deps.notif.anomalia('proforma_email_stato_non_aggiornato', { task: taskId, numero, ...(e instanceof ErroreClickUp ? { status: e.status } : {}) });
    deps.log.warn({ evento: 'proforma_stato_non_aggiornato' }, 'proforma: email inviata ma stato della task non aggiornato');
    throw ko(502, 'stato_non_aggiornato', `L’email della proforma ${numero} è stata inviata, ma lo stato della task in ClickUp non si è aggiornato. Non rimandarla: riprova a premere Invia email, aggiornerà solo lo stato.`, { numero, email_inviata: true });
  }
}

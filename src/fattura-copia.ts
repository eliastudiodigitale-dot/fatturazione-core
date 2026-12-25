// Copia di cortesia della fattura dal portale (#111.3, #121, #130): Elia carica il PDF della fattura nel dettaglio di una fattura emessa e il servizio lo invia
// al cliente con Brevo (oggetto "Copia di cortesia fattura NN/anno", copia nascosta all'amministrazione), poi segna invio-copia = vero sulla task in ClickUp.
//
// Il PDF vive SOLO in RAM, dentro la richiesta: serve solo all'email e poi si azzera (Buffer.fill(0), a cura di chi chiama). Mai su disco, mai nel DB, mai in
// ClickUp (#130: nessun allegato in doc-allegati, nessuna lettura di doc-allegati, nessuno scanner: la via ClickUp resta al flusso n8n, che Elia cancellerà).
//
// Passi, nell'ordine (un solo lavoro alla volta sul documento: src/lock-documento.ts):
//   1 controlli senza effetti: Brevo configurato, mittente, documento = fattura già inviata allo SDI con la sua task, task riletta senza cache (chiave del
//     documento), campo "invio-copia" (checkbox) trovato per nome, copia già inviata?, scheda cliente riletta da ClickUp (email di lavoro: mai salvata), dati dello
//     studio, testo dell'email;
//   2 invio con Brevo; un errore = nessuna scrittura (si può riprovare);
//   3 registro (solo numero, anno, tipo) e invio-copia = vero sulla task. Se l'email è partita ma il campo non si scrive, la voce in RAM ricorda `inviata`: il
//     clic successivo scrive solo il campo, senza rimandare l'email.
// Già inviata (invio-copia vero): 409 copia_gia_inviata; con `forza` (conferma esplicita nella finestra) si rimanda e il registro lo dice (`forzata`).
//
// Fail closed (#4): nel dubbio l'email non parte. Nei log, negli avvisi e nel registro: solo codici, id di task e numeri di documento, mai nomi, indirizzi o PDF.
import { scriviAudit } from './audit.js';
import { ErroreClickUp, type CampoLista, type TaskDettaglio } from './clickup.js';
import { clickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import { scopriCampoClienteDocumenti } from './clickup-campi.js';
import type { Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { perRef, type Documento } from './documenti.js';
import { controllaStoricaInClickUp, taskDellaFattura } from './fattura-storica.js';
import { ErroreEmail, type ClienteEmail } from './email-brevo.js';
import { ErroreEmailCopia, costruisciEmailCopia } from './email-fattura-copia.js';
import { T_FLAG, testoCampo, trova } from './fattura-sdi.js';
import { conLockDocumento } from './lock-documento.js';
import type { Notificatore } from './notifiche.js';
import { ProblemaCliente, leggiCliente } from './proforma-anteprima.js';
import { ko, numeroDocumento, type Richiedente } from './proforma-approvazione.js';
import { vero } from './proforme-da-approvare.js';
import { leggiStudio } from './studio.js';
import type { ArchivioTransito } from './transito.js';
import type pg from 'pg';

/** Dimensione massima del PDF (decodificato): 5 MB. */
export const COPIA_PDF_MAX_BYTE = 5 * 1024 * 1024;
/** Limite del corpo della richiesta: il PDF in base64 (+33%) con la busta JSON, 7 MiB. Oltre, Fastify risponde 413 da solo. */
export const COPIA_CORPO_MAX_BYTE = 7 * 1024 * 1024;

export interface DepsCopia {
  portale: PortaleClickUp;
  pool: pg.Pool;
  cfg: Pick<Config, 'clickup' | 'crm' | 'email'>;
  notif: Pick<Notificatore, 'anomalia'>;
  /** Solo per ricordare "email partita, campo non scritto" (nessun dato del cliente né PDF). */
  transito: ArchivioTransito;
  /** Chi invia le email (Brevo, o il finto dei test). Senza, l'invio è impossibile (409). */
  email?: ClienteEmail;
  /** Solo codici e id: mai valori. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void };
}

export interface EsitoCopia {
  /** "NN/anno" della fattura. */
  numero: string;
  anno: number;
  /** Vero se era già stata inviata e si è rimandata su conferma esplicita. */
  forzata: boolean;
  /** Vero se l'email era già partita in un tentativo precedente e questa volta si è solo scritto il campo invio-copia. */
  solo_stato: boolean;
}

const EMAIL_VALIDA = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const refCopia = (ref: string): string => `${ref}|copia`;
interface VoceCopia {
  inviata: true;
}

/**
 * Dal base64 della richiesta al PDF in un Buffer. 400 `pdf_non_valido` (non è base64 o non comincia con "%PDF-"), 413 `pdf_troppo_grande` (oltre 5 MB, calcolato
 * prima di decodificare). Il chiamante azzera il Buffer a fine uso.
 */
export function decodificaPdf(base64: unknown): Buffer {
  if (typeof base64 !== 'string' || base64.length === 0 || base64.length % 4 !== 0 || !RE_BASE64.test(base64)) throw ko(400, 'pdf_non_valido', 'Il file non è un PDF valido.');
  const stimati = (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
  if (stimati > COPIA_PDF_MAX_BYTE) throw new ErroreCrm(413, `Il PDF è troppo grande: al massimo ${COPIA_PDF_MAX_BYTE / (1024 * 1024)} MB.`, { codice: 'pdf_troppo_grande' });
  const pdf = Buffer.from(base64, 'base64');
  if (pdf.length < 5 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    pdf.fill(0);
    throw ko(400, 'pdf_non_valido', 'Il file non è un PDF valido.');
  }
  return pdf;
}

/** Nome del file in allegato: generato, mai quello scelto da chi carica (potrebbe contenere il nome del cliente). */
export const nomeFileCopia = (d: Pick<Documento, 'numero' | 'anno'>): string => `Fattura_${d.numero}_${d.anno}.pdf`;

/** Fattura visibile a chi chiede (altrimenti 404: non si rivela che esiste), già inviata allo SDI e con la sua task. */
async function caricaFattura(deps: DepsCopia, chi: Richiedente, ref: string): Promise<Documento> {
  const d = await perRef(deps.pool, ref);
  if (!d || (chi.ambito.business !== null && (d.business === null || !chi.ambito.business.includes(d.business)))) throw ko(404, 'documento_non_trovato', 'documento non trovato');
  if (d.tipo !== 'fattura') throw ko(400, 'non_fattura', 'La copia di cortesia si invia solo per le fatture.');
  if (d.stato !== 'inviato_sdi' && d.stato !== 'consegnato') throw ko(409, 'fattura_non_inviata', 'La copia di cortesia si invia dopo "Inviata SDI": questa fattura non è ancora stata inviata allo SDI.');
  if (!d.clickup_task_id) throw ko(409, 'task_mancante', 'La fattura non ha la task in "proforme e fatture": la copia non si può segnare come inviata.');
  return d;
}

/** Avviso senza dati personali (solo codice, id di task e numero). */
function nonInviata(deps: DepsCopia, taskId: string, numero: string, codice: string): void {
  deps.notif.anomalia('fattura_copia_non_inviata', { codice, task: taskId, numero });
}

/**
 * Invia la copia di cortesia della fattura `ref` con il PDF `pdf` (già controllato da `decodificaPdf`) e segna invio-copia sulla task.
 * Vedi l'intestazione del file per i passi e i casi di guasto.
 */
export async function inviaCopiaCortesia(deps: DepsCopia, ref: string, chi: Richiedente, o: { pdf: Buffer; forza?: boolean }): Promise<EsitoCopia> {
  const cu = deps.cfg.clickup;
  const cfgEmail = deps.cfg.email;
  const trasporto = deps.email;
  const mittente = cfgEmail?.mittente;
  if (!cu) throw ko(409, 'flusso_non_attivo', 'ClickUp non è configurato: la copia di cortesia non può funzionare.');
  if (!trasporto || !cfgEmail) throw ko(409, 'email_non_configurata', 'Brevo non è configurato (BREVO_API_KEY in Impostazioni > Variabili): l’email non si può inviare.');
  if (!mittente) throw ko(409, 'mittente_mancante', 'Manca il mittente delle email (EMAIL_MITTENTE in Impostazioni > Variabili): l’email non si può inviare.');
  await caricaFattura(deps, chi, ref); // 404 / 400 / 409 prima di mettersi in fila

  return conLockDocumento(deps.pool, ref, async () => {
    const d = await caricaFattura(deps, chi, ref);
    const docId = d.clickup_task_id!;
    const numero = numeroDocumento(d);
    const transito = deps.transito;

    // La verità è la task in ClickUp, riletta adesso (mai dalla cache).
    let task: TaskDettaglio;
    try {
      task = await deps.portale.taskDiretta(docId);
    } catch (e) {
      if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && !clickUpNonDisponibile(e)) throw ko(409, 'task_non_trovata', 'La task di questa fattura non si trova più in ClickUp: controlla la lista "proforme e fatture".');
      throw e;
    }
    const lista = task.lista ?? cu.listId.fattura;
    if (task.archiviata) throw ko(409, 'task_non_valida', 'La task della fattura è archiviata in ClickUp.');
    const campiLista: CampoLista[] = await deps.portale.campiLista(lista);
    if (!taskDellaFattura(task, campiLista, cu, d)) throw ko(409, 'task_non_corrisponde', `La task non porta la chiave o il numero della fattura ${numero}: la copia non si invia.`);
    if (d.fonte === 'storico') controllaStoricaInClickUp(task, await deps.portale.taskDocumenti(lista), campiLista, cu, d);
    const campo = trova(campiLista, ['invio-copia'], T_FLAG);
    if (!campo.id) throw ko(422, 'campo_invio_copia_mancante', 'Nella lista "proforme e fatture" manca il campo invio-copia (casella), o è doppio o di tipo diverso: senza non si può segnare la copia come inviata, quindi non parte.', { mancanti: ['invio-copia'] });
    const campoId = campo.id;
    const giaSegnata = vero(testoCampo(task, campoId));
    const inRam = Boolean(transito.leggi<VoceCopia>(refCopia(ref))?.inviata);

    // L'email è già partita ma il campo non si era scritto: si scrive solo il campo, senza rimandare (anche con `forza`).
    if (inRam) {
      if (!giaSegnata) await segnaInvioCopia(deps, lista, campoId, docId, numero);
      transito.togli(refCopia(ref));
      return { numero, anno: d.anno, forzata: false, solo_stato: true };
    }
    if (giaSegnata && !o.forza) throw ko(409, 'copia_gia_inviata', `La copia di cortesia della fattura ${numero} risulta già inviata (invio-copia è già segnato in ClickUp). Per rimandarla serve una conferma esplicita.`, { numero, copia_gia_inviata: true });

    // Scheda cliente da ClickUp (relazione cliente-rif del documento): email di lavoro e nome, letti adesso e mai salvati.
    const rel = await scopriCampoClienteDocumenti(deps.portale, lista, { sovrascrittura: cu.campi.cliente });
    const clienti = rel.id ? task.relazioni[rel.id] : undefined;
    if (!rel.id || !clienti || clienti.length !== 1) {
      nonInviata(deps, docId, numero, 'cliente_non_collegato');
      throw ko(422, 'cliente_non_collegato', 'La task della fattura deve avere un solo cliente collegato (campo cliente-rif): sistemalo in ClickUp e riprova. L’email non è partita.');
    }
    let scheda;
    try {
      scheda = await leggiCliente(deps.portale, deps.cfg.crm, clienti[0]!.id, { conEmail: true });
    } catch (e) {
      if (!(e instanceof ProblemaCliente)) throw e;
      nonInviata(deps, docId, numero, e.codice);
      throw ko(422, e.codice, 'La scheda del cliente non si legge (o i suoi campi in ClickUp non sono affidabili): controlla la scheda in CLIENTI. L’email non è partita.');
    }
    const destinatario = scheda.email.trim();
    if (!EMAIL_VALIDA.test(destinatario)) {
      nonInviata(deps, docId, numero, 'email_cliente_mancante');
      throw ko(422, 'email_cliente_mancante', 'Nella scheda del cliente manca l’email di lavoro (o non è valida): compilala in ClickUp e riprova. L’email non è partita.');
    }

    const studio = await leggiStudio(deps.pool);
    let email;
    try {
      email = costruisciEmailCopia({ numero, cliente: scheda.cliente.ragioneSociale, studio: studio.dati });
    } catch (e) {
      if (!(e instanceof ErroreEmailCopia)) throw e;
      nonInviata(deps, docId, numero, e.codice);
      throw ko(422, 'email_non_costruibile', `L’email non si può comporre: ${e.message}. Controlla Impostazioni > Fatturazione e la scheda del cliente. L’email non è partita.`);
    }

    // Invio. Un errore di Brevo = nessuna scrittura (si può riprovare).
    const bcc = cfgEmail.bccAmministrazione;
    try {
      await trasporto.inviaEmail({
        mittente: { email: mittente, ...(studio.dati.ragione_sociale ? { nome: studio.dati.ragione_sociale } : {}) },
        a: [{ email: destinatario }],
        ...(bcc ? { bcc: [{ email: bcc }] } : {}),
        oggetto: email.oggetto,
        html: email.html,
        testo: email.testo,
        allegati: [{ nome: nomeFileCopia(d), base64: o.pdf.toString('base64') }],
      });
    } catch (e) {
      if (!(e instanceof ErroreEmail)) throw e;
      nonInviata(deps, docId, numero, e.codice);
      deps.log.warn({ evento: 'fattura_copia_non_inviata', codice: e.codice }, 'copia di cortesia: email non inviata');
      if (e.codice === 'dati_non_validi') throw ko(422, 'email_non_valida', 'Brevo non ha accettato l’email: controlla l’indirizzo del cliente e la dimensione del PDF. L’email non è partita.');
      // Timeout o rete caduta: l'esito è INCERTO (la richiesta può essere arrivata a Brevo): prima di riprovare si guarda il registro dei transazionali.
      if (e.codice === 'tempo_scaduto' || e.codice === 'non_raggiungibile') {
        throw ko(502, 'email_esito_incerto', `Brevo non ha risposto: la copia della fattura ${numero} potrebbe essere partita. Controlla il registro dei transazionali su Brevo prima di riprovare; invio-copia non è stato segnato.`, { numero, esito_incerto: true });
      }
      throw ko(e.riprovabile ? 502 : 422, 'email_non_inviata', `${e.message[0]!.toUpperCase()}${e.message.slice(1)}. L’email non è partita e invio-copia non è stato segnato: riprova.`, { numero });
    }

    // Da qui l'email è partita: se il campo non si scrive, il clic successivo scrive solo il campo.
    transito.metti<VoceCopia>(refCopia(ref), { inviata: true });
    try {
      await scriviAudit(deps.pool, {
        chi: chi.sub,
        ruolo: chi.ruoli,
        rete: chi.rete,
        azione: 'fattura.copia_inviata',
        oggetto: ref,
        business: d.business ?? undefined,
        dettagli: { numero: d.numero, anno: d.anno, tipo: 'fattura', ...(giaSegnata ? { forzata: true } : {}) },
      });
    } catch (e) {
      deps.log.error({ evento: 'fattura_copia_audit_non_scritto', azione: 'fattura.copia_inviata', pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
    if (!giaSegnata) await segnaInvioCopia(deps, lista, campoId, docId, numero);
    transito.togli(refCopia(ref));
    return { numero, anno: d.anno, forzata: giaSegnata, solo_stato: false };
  });
}

/** invio-copia = vero sulla task. Se non riesce l'email è già partita: lo si dice chiaro (non rimandarla) e si avvisa il centro avvisi. */
async function segnaInvioCopia(deps: DepsCopia, lista: string, campoId: string, docId: string, numero: string): Promise<void> {
  try {
    await deps.portale.impostaCampo(docId, lista, campoId, true);
  } catch (e) {
    deps.notif.anomalia('fattura_copia_flag_non_scritto', { task: docId, numero, ...(e instanceof ErroreClickUp ? { status: e.status } : {}) });
    deps.log.warn({ evento: 'fattura_copia_flag_non_scritto' }, 'copia di cortesia: email inviata ma invio-copia non scritto');
    throw ko(502, 'stato_non_aggiornato', `La copia della fattura ${numero} è stata inviata, ma invio-copia non si è segnato in ClickUp. Non rimandarla: riprova a premere Invia, scriverà solo il segno (serve di nuovo il file, non verrà rimandato).`, { numero, email_inviata: true });
  }
}

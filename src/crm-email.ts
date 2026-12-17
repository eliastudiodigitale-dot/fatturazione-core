// Email singola dal portale a un lead o a un cliente (#134, #106): Brevo TRANSAZIONALE, un messaggio alla volta; nessuna lista, nessuna campagna, nessun contatto
// caricato su Brevo. Oggetto e testo li scrive l'utente; il destinatario non si sceglie: è l'email della scheda (campo email del lead, "email lavoro" del cliente),
// letta adesso da ClickUp. Copia nascosta all'amministrazione come per i documenti.
//
// Privacy (#59, #75, #97, #106): indirizzo, oggetto e testo passano solo in RAM verso Brevo e non si salvano: né nel DB, né nei log, né negli avvisi, né nel registro
// operazioni (che riceve solo l'id della task e il tipo di destinatario). Gli errori portano un codice, mai il testo della risposta di Brevo.
// Dopo l'invio si scrive sulla task il commento "Email inviata il <data>" (senza oggetto né testo): se non si scrive, l'email è partita lo stesso e la risposta lo dice.
import type { Config } from './config.js';
import type { Interrogabile } from './db.js';
import type { PortaleClickUp } from './clickup-cache.js';
import { ErroreClickUpNonDisponibile } from './clickup-cache.js';
import { scriviAudit } from './audit.js';
import type { AmbitoClienti } from './clienti-ambito.js';
import { guasto, testoDi } from './clienti-documenti.js';
import type { ContestoScrittura } from './clienti-scrittura.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';
import type { ServizioPipeline } from './crm-pipeline.js';
import { ErroreEmail, type ClienteEmail } from './email-brevo.js';
import { escapeHtml } from './proforma-html.js';
import { leggiStudio, type DatiStudio } from './studio.js';
import { giornoRomaDi } from './ticket.js';
import { normalizzaEmail, type Ambito } from './sql.js';

export const OGGETTO_EMAIL_MAX = 200;
export const TESTO_EMAIL_MAX = 8000;

const CONTROLLO = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const CONTROLLO_TESTO = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/;
const FONT = 'font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111;';
const unaRiga = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();

export interface MessaggioLibero {
  oggetto: string;
  testo: string;
}
export interface EmailLibera {
  oggetto: string;
  html: string;
  testo: string;
}

/** Controlla oggetto e testo scritti dall'utente. 400 con il nome del campo, mai il contenuto. */
export function validaMessaggioLibero(m: MessaggioLibero): { oggetto: string; testo: string } {
  const oggetto = typeof m?.oggetto === 'string' ? m.oggetto.trim() : '';
  if (!oggetto) throw new ErroreCrm(400, 'serve l’oggetto dell’email', { campo: 'oggetto' });
  if (oggetto.length > OGGETTO_EMAIL_MAX || CONTROLLO.test(oggetto)) throw new ErroreCrm(400, 'oggetto dell’email non valido', { campo: 'oggetto' });
  const testo = typeof m?.testo === 'string' ? m.testo.replace(/\r\n?/g, '\n').trim() : '';
  if (!testo) throw new ErroreCrm(400, 'scrivi il testo dell’email', { campo: 'testo' });
  if (testo.length > TESTO_EMAIL_MAX || CONTROLLO_TESTO.test(testo)) throw new ErroreCrm(400, 'testo dell’email non valido', { campo: 'testo' });
  return { oggetto, testo };
}

/**
 * Testo dell'email: i paragrafi (righe vuote) diventano `<p>`, gli a capo semplici `<br>`; ogni valore passa da escapeHtml, nessun link né immagine aggiunti
 * (niente da tracciare, #106); la firma viene dai dati dello studio (#104) se ci sono. Funzione PURA.
 */
export function costruisciEmailLibera(m: MessaggioLibero, studio: DatiStudio): EmailLibera {
  const { oggetto, testo } = validaMessaggioLibero(m);
  const paragrafi = testo.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const corpo = paragrafi.map((p) => `<p>${p.split('\n').map(escapeHtml).join('<br>')}</p>`).join('\n  ');
  const intestatario = unaRiga(studio.ragione_sociale ?? '');
  const contatti = [studio.telefono, studio.email].map((x) => unaRiga(x ?? '')).filter(Boolean).join(' | ');
  const luogo = [studio.indirizzo, studio.citta].map((x) => unaRiga(x ?? '')).filter(Boolean).join(', ');
  const piva = unaRiga(studio.partita_iva ?? '');
  const righeFirma = [intestatario, contatti, luogo, piva ? `P.IVA ${piva}` : ''].filter(Boolean);
  const firmaHtml = righeFirma
    .map((r, i) => (i === 0 ? `<div style="font-size:17px;color:#231E15;line-height:1.3;">${escapeHtml(r)}</div>` : `<div style="font-size:13px;color:#6b6b6b;line-height:1.4;">${escapeHtml(r)}</div>`))
    .join('\n  ');
  const html = `<div style="${FONT}">\n  ${corpo}\n</div>${righeFirma.length ? `\n<div style="font-family:Helvetica,Arial,sans-serif;max-width:640px;padding:0 4px;">\n  ${firmaHtml}\n</div>` : ''}`;
  return { oggetto, html, testo: [testo, ...(righeFirma.length ? ['', ...righeFirma] : [])].join('\n') };
}

export interface EsitoEmailCrm {
  inviata: true;
  copia_nascosta: boolean;
  /** Falso se l'email è partita ma il commento "Email inviata" non si è scritto sulla task. */
  commento_scritto: boolean;
}

export interface ServizioEmailCrm {
  readonly attivo: boolean;
  inviaALead(ambito: Ambito, c: ContestoScrittura, id: string, m: MessaggioLibero, trasporto: ClienteEmail | undefined): Promise<EsitoEmailCrm>;
  inviaACliente(ambito: Ambito, c: ContestoScrittura, id: string, m: MessaggioLibero, trasporto: ClienteEmail | undefined): Promise<EsitoEmailCrm>;
}

export interface DepsEmailCrm {
  pool: Interrogabile;
  portale?: PortaleClickUp;
  cfg: Pick<Config, 'clickup' | 'email'>;
  /** Pipeline dei lead (email del lead, ambito) e regole dei clienti (email della scheda). */
  lead: Pick<ServizioPipeline, 'attivo' | 'destinatario'>;
  clienti: AmbitoClienti;
  /** Solo codici e id: mai indirizzi, oggetto o testo. */
  log: { warn(o: object, msg: string): void; error(o: object, msg: string): void };
  ora?: () => Date;
}

export function creaServizioEmailCrm(deps: DepsEmailCrm): ServizioEmailCrm {
  const { pool, portale, cfg, log } = deps;
  const attivo = Boolean(portale && cfg.clickup);
  const ora = deps.ora ?? (() => new Date());

  const invia = async (ambito: Ambito, c: ContestoScrittura, tipo: 'lead' | 'cliente', id: string, m: MessaggioLibero, trasporto: ClienteEmail | undefined, leggi: () => Promise<{ email: string | null; business: string | null }>): Promise<EsitoEmailCrm> => {
    if (!attivo) throw nonDisponibile();
    const p = portale!;
    // Prima i controlli senza effetti: il testo, la configurazione di Brevo, poi il destinatario (404 fuori ambito).
    validaMessaggioLibero(m);
    const mittente = cfg.email?.mittente;
    if (!trasporto || !cfg.email) throw new ErroreCrm(409, 'Brevo non è configurato (BREVO_API_KEY in Impostazioni > Variabili): l’email non si può inviare.', { codice: 'email_non_configurata' });
    if (!mittente) throw new ErroreCrm(409, 'Manca il mittente delle email (EMAIL_MITTENTE in Impostazioni > Variabili): l’email non si può inviare.', { codice: 'mittente_mancante' });
    let dest: { email: string | null; business: string | null };
    try {
      dest = await leggi();
    } catch (e) {
      if (guasto(e)) throw new ErroreClickUpNonDisponibile();
      throw e;
    }
    const indirizzo = normalizzaEmail(dest.email);
    if (!indirizzo) throw new ErroreCrm(422, 'La scheda non ha un’email valida: compilala e riprova. L’email non è partita.', { codice: 'email_destinatario_mancante' });
    const studio = await leggiStudio(pool);
    const email = costruisciEmailLibera(m, studio.dati);
    const bcc = cfg.email.bccAmministrazione;
    try {
      await trasporto.inviaEmail({
        mittente: { email: mittente, ...(studio.dati.ragione_sociale ? { nome: studio.dati.ragione_sociale } : {}) },
        a: [{ email: indirizzo }],
        ...(bcc ? { bcc: [{ email: bcc }] } : {}),
        oggetto: email.oggetto,
        html: email.html,
        testo: email.testo,
      });
    } catch (e) {
      if (!(e instanceof ErroreEmail)) throw e;
      log.warn({ evento: 'crm_email_non_inviata', tipo, codice: e.codice }, 'CRM: email non inviata');
      if (e.codice === 'dati_non_validi') throw new ErroreCrm(422, 'Brevo non ha accettato l’email: controlla l’indirizzo della scheda, l’oggetto e il testo. L’email non è partita.', { codice: 'email_non_valida' });
      // Timeout o rete caduta: l'esito è INCERTO (la richiesta può essere arrivata a Brevo): prima di riprovare si guarda il registro dei transazionali.
      if (e.codice === 'tempo_scaduto' || e.codice === 'non_raggiungibile') {
        throw new ErroreCrm(502, 'Brevo non ha risposto: l’email potrebbe essere partita lo stesso. Controlla il registro delle email transazionali di Brevo prima di riprovare.', { codice: 'email_esito_incerto', esito_incerto: true });
      }
      throw new ErroreCrm(502, 'Brevo non ha inviato l’email: riprova più tardi.', { codice: 'email_non_inviata', motivo: e.codice });
    }
    try {
      await scriviAudit(pool, { chi: c.sub, ruolo: c.ruoli, rete: c.rete, azione: `${tipo}.email`, oggetto: id, business: dest.business, dettagli: { copia_nascosta: Boolean(bcc) } });
    } catch (e) {
      log.error({ evento: 'crm_audit_non_scritto', azione: `${tipo}.email`, pg: (e as { code?: string }).code }, 'Registro operazioni non scritto');
    }
    let commento = true;
    try {
      const [y, mm, g] = giornoRomaDi(ora()).split('-') as [string, string, string];
      await p.commenta(id, `Email inviata il ${g}/${mm}/${y}`);
    } catch (e) {
      if (!(guasto(e) || e instanceof ErroreClickUpNonDisponibile)) throw e;
      commento = false;
      log.warn({ evento: 'crm_email_commento_non_scritto', tipo }, 'CRM: commento di invio non scritto');
    }
    return { inviata: true, copia_nascosta: Boolean(bcc), commento_scritto: commento };
  };

  return {
    attivo,
    inviaALead: (ambito, c, id, m, trasporto) => {
      if (!deps.lead.attivo) throw nonDisponibile();
      return invia(ambito, c, 'lead', id, m, trasporto, async () => {
        const d = await deps.lead.destinatario(ambito, id);
        return { email: d.email, business: d.business };
      });
    },
    inviaACliente: (ambito, c, id, m, trasporto) => {
      if (!deps.clienti.attivo) throw nonDisponibile();
      return invia(ambito, c, 'cliente', id, m, trasporto, () =>
        deps.clienti.proteggi(async () => {
          // Scheda riletta adesso (ambito e indirizzo di adesso); il campo email deve essere affidabile in ClickUp, altrimenti niente invio.
          const cl = await deps.clienti.clienteInAmbito(portale!, ambito, id, { voluti: ['email'], fresca: true, senzaAvvisi: true });
          const idMail = cl.campi.ids.email;
          return { email: idMail ? testoDi(cl.t.campi[idMail], 254) : null, business: cl.attivita ?? null };
        }),
      );
    },
  };
}

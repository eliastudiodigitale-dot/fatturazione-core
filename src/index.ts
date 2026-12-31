import { creaControlloFatture } from './fattura-controllo.js';
import { opDaApi } from './fattura-sdi.js';
import { caricaConfig, riassuntoConfig } from './config.js';
import { creaPool } from './db.js';
import { caricaConfigAttiva, motivoSenzaChiaveClickUp, riavviaSeTornateLeggibili } from './variabili-attive.js';
import { LavoriInVolo, creaArresto, creaPianificatore } from './ciclo-vita.js';
import { auditRiavvio, creaRiavvio } from './riavvio.js';
import { creaVerificaIntegrazioni } from './integrazioni.js';
import { creaProvaChiaveClickUp } from './prova-chiave-clickup.js';
import { transitoProcesso } from './transito.js';
import { Blocco, avvisaBlocco, controlloContatori, motivoControlloFallito, problemaSenzaClickUp, type CampiAssenti } from './blocco.js';
import { creaApp } from './app.js';
import { creaEventi, type Elaboratore } from './eventi.js';
import { creaNotificatore } from './notifiche.js';
import { creaArchivioAvvisi, pianificaPulizia } from './avvisi.js';
import { creaStripe, elaboratoreStripe } from './stripe.js';
import { creaGc, elaboratoreGc } from './gocardless.js';
import { creaClickUp } from './clickup.js';
import { creaStratoPortale } from './clickup-cache.js';
import { FONTI_ESTERNE, FONTI_INTERNE, giroWorker, type DepsWorker } from './worker.js';
import { riconcilia } from './riconciliazione.js';
import { creaControlloPagamenti } from './controllo-pagamenti.js';
import { SlaStore } from './sla.js';
import { INTERVALLO_ALLINEAMENTO_SEC, INTERVALLO_PRONTEZZA_SEC, creaAllineamento, osservaScritture } from './allineamento-clickup.js';
import { INTERVALLO_PROFORME_SEC, creaFlussoProforme } from './proforme-flusso.js';
import { INTERVALLO_FATTURE_SEC, creaScannerFatture } from './fatture-scanner.js';
import { contestoEmissione } from './emissione.js';
import type { CifraturaRotabile } from './cifratura.js';
import { creaRotazioneChiave } from './rotazione-chiave.js';
import { INTERVALLO_EXPORT_SEC, creaExportRegistro } from './export-registro.js';

// Configurazione: l'ambiente serve al pool e come ripiego; sopra si applicano i valori salvati dal portale (Impostazioni > Variabili, #91), che prevalgono.
// Se il DB non si legge, un valore non vale o la configurazione risultante non si carica, il servizio parte con l'ambiente e avvisa (src/variabili-attive.ts).
const cfgEnv = caricaConfig();
const pool = creaPool(cfgEnv.pg);
// Centro avvisi (#101, #102): ogni avviso del servizio si salva anche nel DB (migrazione 008); senza la 008 restano i log e, per i critici, Telegram.
const archivioAvvisi = creaArchivioAvvisi(pool);

// Logger provvisorio per costruire le dipendenze; l'app ha il suo (stessa configurazione).
const { default: Fastify } = await import('fastify');
const boot = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } }).log;
const { cfg, store: configStore, stato: statoVariabili } = await caricaConfigAttiva({ env: process.env, pool, log: boot, creaNotifica: (c) => creaNotificatore(boot, { telegram: c.telegram, archivio: archivioAvvisi }) });
const blocco = new Blocco(cfg.forzaBlocco);
const notif = creaNotificatore(boot, { telegram: cfg.telegram, archivio: archivioAvvisi });

const stripe = cfg.stripe ? creaStripe(cfg.stripe.apiKey, cfg.stripe.webhookSecret) : undefined;
const gc = cfg.gocardless ? creaGc(cfg.gocardless.apiUrl, cfg.gocardless.apiToken) : undefined;
// Ogni scrittura riuscita di uno stato passa anche alla vista di ClickUp in RAM (`allineamento`, creato più sotto).
const clickup = cfg.clickup ? osservaScritture(creaClickUp({ token: cfg.clickup.token, apiUrl: cfg.clickup.apiUrl, rpm: cfg.clickup.rpm, raffica: cfg.clickup.raffica, campi: cfg.clickup.campi }), (id, stato, lista) => allineamento?.scritto(id, stato, lista), (id): (() => void) | undefined => allineamento?.scrivendo(id)) : undefined;

// Numeri di fattura in ClickUp contro il contatore, prima di riservare per un pagamento (#4, #117).
const controlloFatture = clickup && cfg.clickup ? creaControlloFatture({ pool, notif, cu: cfg.clickup, ops: opDaApi(clickup) }) : undefined;

const elaboratori: Record<string, Elaboratore> = {};
if (stripe && cfg.pagamentiTipo) elaboratori.stripe = elaboratoreStripe({ pool, api: stripe, tipo: cfg.pagamentiTipo, log: boot, notif, livemode: cfg.stripe!.livemode, businessPredefinito: cfg.stripe!.businessPredefinito, businessPerAccount: cfg.stripe!.businessPerAccount, chiaveOrganizzazione: cfg.stripe!.chiaveOrganizzazione, controlloFatture });
if (gc && cfg.gocardless && cfg.pagamentiTipo) elaboratori.gocardless = elaboratoreGc({ pool, api: gc, tipo: cfg.pagamentiTipo, trigger: cfg.gocardless.trigger, notif, businessPredefinito: cfg.gocardless.businessPredefinito, controlloFatture });
const eventi = creaEventi(pool, boot, notif, elaboratori, () => blocco.bloccato);

// CRM e ticket non sono nel DB (#59, #74): nessuna sincronizzazione con ClickUp né con i backend dei business. Torneranno su ClickUp (S3, #72).
const sla = new SlaStore(pool);

// Strato ClickUp del portale: corsia interattiva + cache in memoria (#59, #65); nel log solo conteggi e tempi. Il worker e la riconciliazione usano
// `clickup` così com'è (corsia background, senza cache). Senza ClickUp configurato il portale funziona come prima.
const portaleClickUp = clickup && cfg.clickup ? creaStratoPortale(clickup, cfg.clickup.cache, boot).portale : undefined;

// Riavvio automatico dopo il salvataggio delle Variabili (#91) e verifica delle integrazioni (#100). Il riavvio usa chiudi() e aspetta i lavori in corso.
const lavori = new LavoriInVolo();
const pianificatore = creaPianificatore(boot, lavori);
const riavvio = creaRiavvio({
  log: boot,
  esci: (motivo) => chiudi(motivo),
  inVolo: () => lavori.conta + transitoProcesso.dimensione,
  audit: auditRiavvio(pool),
});
const verificaIntegrazioni = creaVerificaIntegrazioni({ cfg, stato: statoVariabili, clickup });
// La Chiave API ClickUp si prova sulla lista delle fatture prima di salvarla (#210).
const provaChiaveClickUp = cfg.clickupProva ? creaProvaChiaveClickUp(cfg.clickupProva) : undefined;

// Chiave principale (#157.4, #157.5, #161): in produzione si legge dal file montato di sola lettura; le variabili d'ambiente sono solo un ripiego per locale e prove.
if (cfg.cifratura?.origine === 'env' && process.env['NODE_ENV'] === 'production') boot.warn({ evento: 'cifratura_da_ambiente' }, 'chiave principale letta da variabili d’ambiente: in produzione va nel file montato 0400 (docs/sicurezza/chiave-principale.md)');
if (cfg.cifratura?.envIgnorata) boot.warn({ evento: 'cifratura_ambiente_ignorata' }, 'la chiave principale è nel file: CIFRATURA_CHIAVI e CIFRATURA_KID_ATTIVO nell’ambiente sono ignorate e vanno tolte dal Secret');
// Rotazione dal portale: kid attivo scelto dal portale, controllo dei kid presenti nel DB e ripresa di una ri-cifratura rimasta a metà.
const cifraturaInUso = configStore.cifraturaInUso;
const rotazioneChiave =
  cfg.cifratura && cifraturaInUso && 'impostaAttiva' in cifraturaInUso
    ? creaRotazioneChiave({ pool, cifratura: cifraturaInUso as CifraturaRotabile, kidFile: cfg.cifratura.attiva, fileChiavi: cfg.cifratura.file, lavori, notif, log: boot, invalida: () => configStore.invalida() })
    : undefined;
await rotazioneChiave?.avvia();

// Aggiornamento automatico da ClickUp (#191): il giro periodico usa la corsia in secondo piano, l'apertura di Fatturazione quella del portale.
const allineamento =
  clickup && cfg.clickup && portaleClickUp
    ? creaAllineamento({ pool, cu: cfg.clickup, lettore: { campiLista: (l) => clickup.campiLista(l), nomeSpazio: (s) => clickup.nomeSpazio(s), taskDocumenti: (l) => clickup.elencaTaskCrm(l) }, lettorePagina: portaleClickUp, notif, log: boot, pronto: async () => !blocco.bloccato && (await pool.query('SELECT 1').then(() => true, () => false)) })
    : undefined;

const app = await creaApp({ cfg, pool, blocco, eventi, stripe, notif, sla, clickup: portaleClickUp, allineamento, variabili: { configStore, statoVariabili, riavvio, verificaIntegrazioni, rotazioneChiave, provaChiaveClickUp } });
app.log.info({ config: riassuntoConfig(cfg) }, 'avvio');
if ((cfg.stripe || cfg.gocardless) && !cfg.pagamentiTipo) app.log.warn('PAGAMENTI_TIPO_DOCUMENTO non impostata: webhook di pagamento disattivati');
if (!clickup) app.log.warn('ClickUp non configurato: worker e confronto ClickUp disattivati');

const depsWorker: DepsWorker | undefined = clickup && cfg.clickup ? { pool, api: clickup, cfg: cfg.clickup, log: app.log, notif, stripe, gc, crm: cfg.crm } : undefined;

async function controllo() {
  try {
    const assenti: CampiAssenti[] = [];
    const problemi = await controlloContatori(pool, depsWorker ? { api: depsWorker.api, listId: depsWorker.cfg.listId } : undefined, assenti);
    // Senza ClickUp non si vedono i numeri già usati a mano: mai sbloccare alla cieca.
    const senzaChiave = motivoSenzaChiaveClickUp(cfg, statoVariabili);
    const senzaClickUp = problemaSenzaClickUp(cfg, Boolean(depsWorker), senzaChiave);
    if (senzaClickUp) problemi.push(senzaClickUp);
    const prima = blocco.bloccato;
    blocco.esito(problemi);
    if (blocco.bloccato) app.log.warn({ motivo: blocco.motivo }, 'modalità bloccata');
    else if (prima) app.log.info('controllo contatori superato: servizio sbloccato');
    // Chiave ClickUp mancante (#210): un avviso che dice quello, non un problema dei contatori.
    if (senzaChiave && problemi.includes(senzaChiave)) notif.anomalia('avvio_bloccato', { causa: senzaChiave });
    avvisaBlocco(notif, problemi.filter((p) => p !== senzaChiave), assenti);
  } catch (e) {
    const m = motivoControlloFallito(e);
    blocco.esito([m.problema]);
    notif.anomalia('avvio_bloccato', { causa: m.causa });
    app.log.error({ err: (e as Error).message }, 'controllo contatori fallito: resto bloccato');
  }
}

const { ogni } = pianificatore;

await controllo();
ogni(60, 'controllo', async () => {
  if (blocco.bloccato) await controllo(); // ritenta lo sblocco finché il controllo non passa
});
ogni(300, 'ripresa eventi', () => eventi.riprendi());
// Database non leggibile all'avvio: le chiavi salvate nel portale non sono in uso. Appena si rilegge, un riavvio le prende (#210).
if (!statoVariabili.letturaDb)
  // Il riavvio va per la strada di sempre (src/riavvio.ts): non si attende qui, così il giro finisce e l'uscita aspetta i lavori e i dati in transito.
  ogni(60, 'variabili non lette', () => riavviaSeTornateLeggibili(statoVariabili, configStore, riavvio));
// Pulizia degli avvisi oltre 90 giorni, ogni ora (#101, #102); senza la 008 non fa nulla.
pianificaPulizia(ogni, pool, app.log);
if (depsWorker) {
  ogni(cfg.worker.interniSec, 'worker interni', async () => !blocco.bloccato && giroWorker(depsWorker, FONTI_INTERNE, cfg.worker.attesaClickupMin));
  ogni(cfg.worker.esterniSec, 'worker esterni', async () => !blocco.bloccato && giroWorker(depsWorker, FONTI_ESTERNE));
}
// Flusso proforme, pezzo P1 (#103): solo con l'interruttore acceso (PROFORME_FLUSSO_ATTIVO) e ClickUp configurato; legge, non scrive. Tracciato come gli
// altri lavori (arresto e riavvio per le Variabili aspettano il giro in corso). Con il servizio bloccato (#4) non parte: non serve un numero, ma un
// servizio bloccato non deve nemmeno avvisare di documenti da emettere.
if (clickup && cfg.proforme.attivo && cfg.proforme.liste.length > 0) {
  const flussoProforme = creaFlussoProforme({ pool, api: clickup, cfg: cfg.proforme, log: app.log, notif });
  ogni(INTERVALLO_PROFORME_SEC, 'proforme da approvare', async () => !blocco.bloccato && flussoProforme.giro());
} else if (cfg.proforme.attivo) app.log.warn('PROFORME_FLUSSO_ATTIVO acceso ma ClickUp o le liste dei progetti (Impostazioni > Proforme) mancano: il flusso proforme non parte');
// Flusso fattura (#111.1): scanner delle task con la casella fattura vera; solo con l'interruttore acceso (FATTURE_SCANNER_ATTIVO) e ClickUp configurato. Con il
// servizio bloccato (#4) non parte: assegna numeri.
if (clickup && cfg.clickup && cfg.fatture.scannerAttivo) {
  const scannerFatture = creaScannerFatture({ pool, api: clickup, cfg, log: app.log, notif, contesto: contestoEmissione(cfg, transitoProcesso) });
  ogni(INTERVALLO_FATTURE_SEC, 'fatture da assegnare', async () => !blocco.bloccato && scannerFatture.giro());
} else if (cfg.fatture.scannerAttivo) app.log.warn('FATTURE_SCANNER_ATTIVO acceso ma ClickUp non è configurato: lo scanner delle fatture non parte');
// Export del registro e degli accessi su B2 (#156): ogni 5 minuti, ogni flusso una volta l'ora. Spento senza variabili o senza la 011. Non dipende dal
// blocco dei numeri e non tiene transazioni aperte: non rallenta l'emissione.
const exportRegistro = creaExportRegistro({ pool, cfg, cifratura: configStore.cifraturaInUso, notif, log: app.log, lavori });
ogni(INTERVALLO_EXPORT_SEC, 'export registro', () => exportRegistro.giro());
void exportRegistro.giro();
// Prima lettura subito, senza ritardare l'ascolto; poi ogni 5 minuti. Non dipende dal blocco dei numeri: non ne riserva.
if (allineamento) {
  ogni(INTERVALLO_PRONTEZZA_SEC, 'prontezza', () => allineamento.osserva());
  await allineamento.osserva();
  ogni(INTERVALLO_ALLINEAMENTO_SEC, 'aggiornamento da ClickUp', () => allineamento.giro());
  lavori.traccia(allineamento.giro());
}
// Pagamenti incassati senza fattura: solo lettura e avvisi, una volta al giorno dopo la riconciliazione (che può recuperare quelli GoCardless).
const controlloPagamenti = cfg.pagamentiTipo
  ? creaControlloPagamenti({
      pool,
      log: app.log,
      archivio: archivioAvvisi,
      tipo: cfg.pagamentiTipo,
      stripe: stripe && cfg.stripe ? { api: stripe, ...cfg.stripe } : undefined,
      gc: gc && cfg.gocardless ? { api: gc, trigger: cfg.gocardless.trigger, businessPredefinito: cfg.gocardless.businessPredefinito } : undefined,
    })
  : undefined;
let ultimoGiorno = '';
ogni(60, 'riconciliazione', async () => {
  const ora = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: 'numeric', hourCycle: 'h23' }).format(new Date());
  const giorno = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(new Date());
  if (Number(ora) !== cfg.riconciliazione.oraRoma || giorno === ultimoGiorno) return;
  ultimoGiorno = giorno;
  await riconcilia({
    pool,
    notif,
    log: app.log,
    riservatoMaxOre: cfg.riconciliazione.riservatoMaxOre,
    clickup: depsWorker,
    gc: gc && cfg.gocardless && cfg.pagamentiTipo ? { api: gc, trigger: cfg.gocardless.trigger, tipo: cfg.pagamentiTipo, eventi } : undefined,
  }).finally(() => controlloPagamenti?.giro());
});

// Arresto ordinato (SIGTERM, SIGINT e riavvio per le variabili): timer fermati, richieste e lavori in corso aspettati con un tetto, poi pool e uscita.
const chiudi = creaArresto({
  log: app.log,
  ferma: () => {
    pianificatore.ferma();
    rotazioneChiave?.ferma();
    exportRegistro.ferma();
  },
  chiudiApp: () => app.close(),
  chiudiPool: async () => {
    await notif.attendi?.(); // gli avvisi già richiesti arrivano nel DB prima che il pool si chiuda
    await pool.end();
  },
  lavori,
  uscita: (codice) => process.exit(codice),
});
process.on('SIGTERM', () => void chiudi('SIGTERM'));
process.on('SIGINT', () => void chiudi('SIGINT'));

await app.listen({ host: '0.0.0.0', port: cfg.port });

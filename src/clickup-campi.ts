// Scoperta dei campi delle liste ClickUp per nome (#86: variabili nuove solo se indispensabili). Gli id si leggono da `campiLista` (cache di 3 minuti
// nello strato ClickUp), mai dal codice. Le variabili già esistenti (CLICKUP_CLIENTI_CAMPO_*, CLICKUP_CAMPO_CLIENTE_ID) restano come sovrascrittura.
// Qui non si scrive nei log: sono solo nomi di campi e id, niente valori.
import type { CampiClickUp, CrmConfig, TipoLista } from './config.js';
import type { CampoLista, ClickUpApi } from './clickup.js';
import { norm } from './business-clickup.js';

/** Campi della scheda cliente nella lista CLIENTI. */
export type ChiaveCampoCliente =
  | 'business'
  | 'note'
  | 'partitaIva'
  | 'email'
  | 'telefono'
  | 'cellulare'
  | 'codiceFiscale'
  | 'azienda'
  | 'nome'
  | 'cognome'
  | 'indirizzo'
  | 'pec'
  | 'sdi'
  | 'progettiCollegati'
  | 'ruolo';

export interface AttesoCampo {
  /** Nomi accettati, confrontati con `norm` (minuscole, solo lettere e cifre): "P. IVA" e "p.iva" sono uguali. */
  nomi: string[];
  /** Tipi ClickUp preferiti se più campi hanno lo stesso nome; con un solo campo il tipo non conta per la scelta, ma un tipo fuori elenco finisce in `incerti`. */
  tipi: string[];
}

/** Tipi ClickUp dei campi relazione (collegano una task ad altre task). */
export const TIPI_RELAZIONE = ['tasks', 'list_relationship'];

/**
 * Nomi attesi dei campi della lista CLIENTI, come letti da Elia nella struttura reale il 2026-12-08 (#80); un campo non trovato finisce in
 * `mancanti`, mai un id inventato. Le note interne stanno in un campo di testo, non nei commenti (#65.2); l'id del campo lo scopre il servizio,
 * non è nel codice. "telefono" e "cellulare" sono due campi distinti. "Azienda" è la ragione sociale.
 */
export const CAMPI_CLIENTE_ATTESI: Record<ChiaveCampoCliente, AttesoCampo> = {
  business: { nomi: ['Business'], tipi: ['drop_down'] },
  note: { nomi: ['note interne'], tipi: ['text', 'short_text'] },
  partitaIva: { nomi: ['P.iva'], tipi: ['short_text', 'text'] },
  email: { nomi: ['email lavoro'], tipi: ['email'] },
  telefono: { nomi: ['telefono'], tipi: ['phone'] },
  cellulare: { nomi: ['cellulare'], tipi: ['phone'] },
  codiceFiscale: { nomi: ['C.F.'], tipi: ['short_text', 'text'] },
  azienda: { nomi: ['Azienda', 'Ragione sociale'], tipi: ['short_text', 'text'] },
  nome: { nomi: ['nome'], tipi: ['short_text', 'text'] },
  cognome: { nomi: ['Cognome'], tipi: ['short_text', 'text'] },
  indirizzo: { nomi: ['Indirizzo'], tipi: ['short_text', 'text'] },
  pec: { nomi: ['pec', 'PEC'], tipi: ['short_text', 'text'] },
  sdi: { nomi: ['sdi', 'Codice SDI'], tipi: ['short_text', 'text'] },
  progettiCollegati: { nomi: ['progetti collegati'], tipi: TIPI_RELAZIONE },
  /** Ruolo del referente (menu a tendina): sta sulle subtask di CLIENTI. */
  ruolo: { nomi: ['Ruolo'], tipi: ['drop_down'] },
};

/** Variabili esistenti che, se impostate, valgono più della scoperta per nome (`CampiClienti` di config.ts). Per gli altri campi (note, cellulare, azienda, nome, cognome, indirizzo, pec, sdi, progetti collegati) non c'è variabile: solo nome (#86). */
const SOVRASCRITTURA: Record<ChiaveCampoCliente, keyof CrmConfig['campiClienti'] | undefined> = {
  business: 'business',
  note: undefined,
  partitaIva: 'partitaIva',
  email: 'email',
  telefono: 'telefono',
  cellulare: undefined,
  codiceFiscale: 'codiceFiscale',
  azienda: undefined,
  nome: undefined,
  cognome: undefined,
  indirizzo: undefined,
  pec: undefined,
  sdi: undefined,
  progettiCollegati: undefined,
  ruolo: undefined,
};

export interface CampiClienteRisolti {
  /** Id di ogni campo trovato (sovrascrittura o nome). */
  ids: Partial<Record<ChiaveCampoCliente, string>>;
  /** Campi non trovati: chi li usa decide se è un errore. */
  mancanti: ChiaveCampoCliente[];
  /** Campi per cui più campi della lista avevano un nome valido e il tipo non ha chiarito: si è preso il primo. */
  ambigui: ChiaveCampoCliente[];
  /** Campi trovati per nome ma di un tipo diverso da quelli attesi (`CAMPI_CLIENTE_ATTESI`): l'id c'è, ma chi lo usa deve verificare prima di scrivere. */
  incerti: ChiaveCampoCliente[];
  /** Il campo Business com'è nella lista (con le voci), se si è trovato nella lista; serve per tradurre le attività in voci. */
  campoBusiness?: CampoLista;
  /** Il campo Ruolo com'è nella lista (con le voci), se trovato: serve per scegliere il ruolo di un referente da menu. */
  campoRuolo?: CampoLista;
}

/**
 * Campo di una lista per nome. Con più campi dello stesso nome vince il primo tipo preferito (nell'ordine di `atteso.tipi`) che ne ha uno solo;
 * se nemmeno il tipo basta a scegliere, si prende il primo e `ambiguo` è vero.
 */
export function perNome(campi: CampoLista[], atteso: AttesoCampo): { campo?: CampoLista; ambiguo: boolean } {
  const nomi = atteso.nomi.map(norm);
  const candidati = campi.filter((c) => nomi.includes(norm(c.name)));
  if (candidati.length <= 1) return { campo: candidati[0], ambiguo: false };
  for (const tipo of atteso.tipi) {
    const delTipo = candidati.filter((c) => c.type === tipo);
    if (delTipo.length === 1) return { campo: delTipo[0], ambiguo: false };
    if (delTipo.length > 1) return { campo: delTipo[0], ambiguo: true };
  }
  return { campo: candidati[0], ambiguo: true };
}

/**
 * Campi della scheda cliente: per ognuno la variabile `CLICKUP_CLIENTI_CAMPO_*` se impostata, altrimenti il nome nella lista CLIENTI.
 * Senza lista CLIENTI (CRM spento) non si chiama ClickUp: tutti mancanti.
 */
export async function scopriCampiCliente(api: Pick<ClickUpApi, 'campiLista'>, crm: CrmConfig | undefined): Promise<CampiClienteRisolti> {
  const chiavi = Object.keys(CAMPI_CLIENTE_ATTESI) as ChiaveCampoCliente[];
  if (!crm?.clientiListId) return { ids: {}, mancanti: chiavi, ambigui: [], incerti: [] };
  const campi = await api.campiLista(crm.clientiListId);
  const out: CampiClienteRisolti = { ids: {}, mancanti: [], ambigui: [], incerti: [] };
  for (const k of chiavi) {
    const sov = SOVRASCRITTURA[k] ? crm.campiClienti[SOVRASCRITTURA[k]!] : undefined;
    if (sov) {
      out.ids[k] = sov;
      continue;
    }
    const { campo, ambiguo } = perNome(campi, CAMPI_CLIENTE_ATTESI[k]);
    if (!campo) {
      out.mancanti.push(k);
      continue;
    }
    out.ids[k] = campo.id;
    if (ambiguo) out.ambigui.push(k);
    if (!CAMPI_CLIENTE_ATTESI[k].tipi.includes(campo.type)) out.incerti.push(k);
  }
  const idBusiness = out.ids.business;
  out.campoBusiness = idBusiness ? campi.find((c) => c.id === idBusiness) : undefined;
  const idRuolo = out.ids.ruolo;
  out.campoRuolo = idRuolo ? campi.find((c) => c.id === idRuolo) : undefined;
  return out;
}

export type MotivoCampoScartato = 'mancante' | 'ambiguo' | 'incerto';

/**
 * Un campo della scheda cliente si usa (si mostra, si confronta) solo se trovato per nome senza dubbi: mancante, ambiguo o di tipo incerto = scartato.
 * Chi chiama avvisa una volta per campo, con il nome del campo e il motivo, mai con valori.
 */
export function campiAffidabili(r: CampiClienteRisolti, voluti: ChiaveCampoCliente[]): { ids: Partial<Record<ChiaveCampoCliente, string>>; scartati: { campo: ChiaveCampoCliente; motivo: MotivoCampoScartato }[] } {
  const ids: Partial<Record<ChiaveCampoCliente, string>> = {};
  const scartati: { campo: ChiaveCampoCliente; motivo: MotivoCampoScartato }[] = [];
  for (const k of voluti) {
    const motivo: MotivoCampoScartato | undefined = r.mancanti.includes(k) ? 'mancante' : r.ambigui.includes(k) ? 'ambiguo' : r.incerti.includes(k) ? 'incerto' : undefined;
    if (motivo || !r.ids[k]) scartati.push({ campo: k, motivo: motivo ?? 'mancante' });
    else ids[k] = r.ids[k];
  }
  return { ids, scartati };
}

/** Nomi attesi del campo relazione verso la scheda cliente nella lista dei documenti ("proforme e fatture": cliente-rif, #80). */
export const NOMI_CAMPO_CLIENTE_DOCUMENTI = ['Cliente', 'Clienti', 'cliente-rif'];

/** Nomi attesi del campo relazione verso il progetto nella lista dei documenti ("proforme e fatture": progetto-rif, #80). */
export const NOMI_CAMPO_PROGETTO_DOCUMENTI = ['progetto-rif'];

export interface CampoRelazioneDocumenti {
  id?: string;
  /** Come si è trovato: variabile di sovrascrittura o nome. Mai per tipo: nel dubbio `assente` (fail closed, #4). */
  origine: 'sovrascrittura' | 'nome' | 'assente';
  /** Più campi relazione hanno uno dei nomi attesi: non se ne sceglie nessuno (`origine` è `assente`, nessun id). */
  ambiguo?: true;
}
export type CampoClienteDocumenti = CampoRelazioneDocumenti;
export type CampoProgettoDocumenti = CampoRelazioneDocumenti;

async function scopriRelazioneDocumenti(api: Pick<ClickUpApi, 'campiLista'>, listaDocumenti: string, nomiAttesi: string[], sovrascrittura: string | undefined): Promise<CampoRelazioneDocumenti> {
  if (sovrascrittura) return { id: sovrascrittura, origine: 'sovrascrittura' };
  const relazioni = (await api.campiLista(listaDocumenti)).filter((c) => TIPI_RELAZIONE.includes(c.type));
  const nomi = nomiAttesi.map(norm);
  const trovati = relazioni.filter((c) => nomi.includes(norm(c.name)));
  if (trovati.length > 1) return { origine: 'assente', ambiguo: true };
  if (trovati.length === 1) return { id: trovati[0]!.id, origine: 'nome' };
  return { origine: 'assente' };
}

/**
 * Campo relazione cliente nella lista dei documenti ("proforme e fatture", #42, #74: il documento si collega alla scheda cliente, non nel DB).
 * Solo due vie: 1) `CLICKUP_CAMPO_CLIENTE_ID` se impostata; 2) un campo di tipo relazione con nome Cliente, Clienti o cliente-rif. Nessun ripiego sul tipo
 * (un campo relazione qualunque potrebbe essere il progetto): se non c'è, o ce n'è più d'uno con quei nomi, `assente` e chi chiama non scrive.
 */
export async function scopriCampoClienteDocumenti(api: Pick<ClickUpApi, 'campiLista'>, listaDocumenti: string, o: { sovrascrittura?: string } = {}): Promise<CampoClienteDocumenti> {
  return scopriRelazioneDocumenti(api, listaDocumenti, NOMI_CAMPO_CLIENTE_DOCUMENTI, o.sovrascrittura);
}

/**
 * Campo relazione progetto nella lista dei documenti (progetto-rif, #80). Stessa logica fail closed del cliente: `CLICKUP_CAMPO_PROGETTO_ID` se
 * impostata, altrimenti il nome tra i campi relazione; mai per tipo, mai il campo del cliente.
 * Il worker oggi usa ancora solo la variabile: questa funzione non è cablata.
 */
export async function scopriCampoProgettoDocumenti(api: Pick<ClickUpApi, 'campiLista'>, listaDocumenti: string, o: { sovrascrittura?: string } = {}): Promise<CampoProgettoDocumenti> {
  return scopriRelazioneDocumenti(api, listaDocumenti, NOMI_CAMPO_PROGETTO_DOCUMENTI, o.sovrascrittura);
}


// ------------------------------------------------------------------ ticketing (#126, #137): campi delle liste "Ticket" e "Pacchetti ore", trovati per nome

export type ChiaveCampoTicket = 'business' | 'cliente' | 'piano' | 'scadRisposta' | 'scadRisoluzione' | 'minuti' | 'pacchetto';
export type ChiaveCampoPacchetto = 'business' | 'ore' | 'cliente';

/** Nomi reali letti da Elia nella struttura del 2026-12-16 (docs/clickup/struttura-2026-12-16.md). La priorità è quella nativa di ClickUp, la scadenza del pacchetto la due date nativa (#140, #141). */
export const CAMPI_TICKET_ATTESI: Record<ChiaveCampoTicket, AttesoCampo> = {
  business: { nomi: ['Business'], tipi: ['drop_down'] },
  cliente: { nomi: ['cliente-rif'], tipi: TIPI_RELAZIONE },
  piano: { nomi: ['piano-sla'], tipi: ['drop_down'] },
  scadRisposta: { nomi: ['scad-risposta'], tipi: ['date'] },
  scadRisoluzione: { nomi: ['scad-risoluzione'], tipi: ['date'] },
  minuti: { nomi: ['minuti-telefono'], tipi: ['number'] },
  pacchetto: { nomi: ['pacchetto-rif'], tipi: TIPI_RELAZIONE },
};
export const CAMPI_PACCHETTO_ATTESI: Record<ChiaveCampoPacchetto, AttesoCampo> = {
  business: { nomi: ['Business'], tipi: ['drop_down'] },
  ore: { nomi: ['ore-acquistate'], tipi: ['number'] },
  cliente: { nomi: ['cliente-rif-p'], tipi: TIPI_RELAZIONE },
};

export interface CampiListaRisolti<K extends string> {
  /** Solo i campi trovati senza dubbi (un nome, un tipo atteso): gli altri non si usano né si scrivono (fail closed, #4). */
  ids: Partial<Record<K, string>>;
  campi: Partial<Record<K, CampoLista>>;
  scartati: { campo: K; motivo: MotivoCampoScartato }[];
}

/** Campi di una lista per nome: mancante, ambiguo o di tipo diverso dall'atteso = scartato, con il motivo (mai valori). */
export async function scopriCampiLista<K extends string>(api: Pick<ClickUpApi, 'campiLista'>, lista: string, attesi: Record<K, AttesoCampo>): Promise<CampiListaRisolti<K>> {
  const campi = await api.campiLista(lista);
  const out: CampiListaRisolti<K> = { ids: {}, campi: {}, scartati: [] };
  for (const k of Object.keys(attesi) as K[]) {
    const { campo, ambiguo } = perNome(campi, attesi[k]);
    if (!campo) out.scartati.push({ campo: k, motivo: 'mancante' });
    else if (ambiguo) out.scartati.push({ campo: k, motivo: 'ambiguo' });
    else if (!attesi[k].tipi.includes(campo.type)) out.scartati.push({ campo: k, motivo: 'incerto' });
    else {
      out.ids[k] = campo.id;
      out.campi[k] = campo;
    }
  }
  return out;
}

// ------------------------------------------------------------------ pipeline CRM (#143, #144): campi delle liste Lead-Outreach e pre-CLIENTI-B2B, trovati per nome

/**
 * Campi con un significato per il servizio, nelle due liste dei lead (gli altri campi si mostrano e si modificano in modo generico, per tipo, da `campiLista`).
 * Nomi reali letti da Elia nella struttura del 2026-12-16 (docs/clickup/struttura-2026-12-16.md): `value` e `data_followup` li ha aggiunti o li aggiunge Elia;
 * se mancano o sono ambigui la funzione che li usa si spegne (fail closed, #4), il resto della pipeline funziona.
 */
export type ChiaveCampoLead = 'business' | 'valore' | 'followup' | 'email' | 'telefono' | 'cellulare' | 'azienda';
export const CAMPI_LEAD_ATTESI: Record<ChiaveCampoLead, AttesoCampo> = {
  business: { nomi: ['Business'], tipi: ['drop_down'] },
  valore: { nomi: ['value'], tipi: ['currency', 'number'] },
  followup: { nomi: ['data_followup'], tipi: ['date'] },
  email: { nomi: ['email-precliente'], tipi: ['email'] },
  telefono: { nomi: ['Tel'], tipi: ['phone'] },
  cellulare: { nomi: ['cellulare'], tipi: ['phone'] },
  azienda: { nomi: ['Azienda'], tipi: ['short_text', 'text'] },
};


// ------------------------------------------------------------------ campi dei documenti trovati per nome (#86), condivisi da fatture, proforme e note di credito

export type Tipi = readonly string[];
export interface Trovato {
  id?: string;
  /** mancante: nessun campo con quel nome; ambiguo: più campi con lo stesso nome; tipo: trovato ma di un tipo non adatto. */
  problema?: 'mancante' | 'ambiguo' | 'tipo';
}

/**
 * Il campo di una lista: l'id già configurato (variabile CLICKUP_CAMPO_*) vale di più, altrimenti il nome (senza maiuscole né punteggiatura, #86). Nel dubbio non se ne
 * sceglie uno. Un id configurato che la lista non ha più è `mancante` (#192): nessun ripiego silenzioso, chi lo usa si ferma o avvisa.
 */
export function trova(campi: CampoLista[], nomi: string[], tipi: Tipi, configurato?: string): Trovato {
  if (configurato) return campi.some((c) => c.id === configurato) ? { id: configurato } : { problema: 'mancante' };
  const cercati = nomi.map(norm);
  const t = campi.filter((c) => cercati.includes(norm(c.name)));
  if (t.length === 0) return { problema: 'mancante' };
  if (t.length > 1) return { problema: 'ambiguo' };
  const c = t[0]!;
  return tipi.includes(c.type) ? { id: c.id } : { problema: 'tipo' };
}

/** Un campo numero di documento (nr-proforma, nr-fattura, nr-nota): vuoto o 0 vogliono dire "nessun numero". */
export const numeroScritto = (v: string): boolean => v.trim() !== '' && Number(v.trim().replace(',', '.')) !== 0;

export const T_FLAG: Tipi = ['checkbox'];
export const T_DATA: Tipi = ['date'];
export const T_NUMERO: Tipi = ['number', 'currency', 'short_text', 'text'];
export const T_IMPORTO: Tipi = ['currency', 'number'];


/**
 * Il campo tipo-doc (#132, #142) per scrivere "proforma" o "fattura" sulle task nuove: l'id e il valore (per un menu, l'id della voce con quel nome). `undefined` se il campo
 * manca, è doppio, di un tipo che non va o se il menu non ha la voce: chi lo usa NON si blocca, avvisa soltanto.
 */
export function campoTipoDoc(campi: CampoLista[], tipo: 'proforma' | 'fattura'): { id: string; valore: string } | undefined {
  const t = trova(campi, ['tipo-doc'], ['drop_down', 'short_text', 'text']);
  if (!t.id) return undefined;
  const campo = campi.find((x) => x.id === t.id);
  if (!campo || campo.type !== 'drop_down') return { id: t.id, valore: tipo };
  const voce = campo.options.find((o) => norm(o.name) === norm(tipo))?.id;
  return voce ? { id: t.id, valore: voce } : undefined;
}

// ------------------------------------------------------------------ id configurati (CLICKUP_CAMPO_*) contro i campi veri della lista (#192)

/**
 * Campi della numerazione configurati che la lista non ha più: solo nomi, mai id né valori. Se non è vuoto non si legge né si scrive nessun numero (#4): un campo
 * sparito non vuol dire "nessun numero". `tipi` sono i documenti che stanno in quella lista.
 */
export function campiNumerazioneAssenti(campiLista: CampoLista[], c: CampiClickUp, tipi: readonly TipoLista[]): string[] {
  const attesi: [string, string | undefined][] = [
    ['Chiave documento', c.chiave],
    ['Anno', c.anno],
    ...tipi.flatMap((t): [string, string | undefined][] => [
      [`nr-${t}`, c.numero[t]],
      [t === 'fattura' ? 'fattura' : 'pro-forma', c.flag[t]],
    ]),
  ];
  const presenti = new Set(campiLista.map((x) => x.id));
  return attesi.filter(([, id]) => id && !presenti.has(id)).map(([nome]) => nome);
}

type Facoltativo = { nome: string; per?: [string[], Tipi]; leggi: (c: CampiClickUp) => string | undefined; metti: (c: CampiClickUp, id: string | undefined) => void };
const semplice = (nome: string, k: 'dataDocumento' | 'dataFattura' | 'email' | 'ragione' | 'progetto' | 'cliente' | 'pagata' | 'dataIncasso' | 'area' | 'metodo' | 'rata', per?: [string[], Tipi]): Facoltativo => ({
  nome,
  per,
  leggi: (c) => c[k],
  metti: (c, id) => (c[k] = id),
});
const totale = (t: TipoLista): Facoltativo => ({ nome: `t-${t}`, per: [[`t-${t}`], T_IMPORTO], leggi: (c) => c.totale[t], metti: (c, id) => (c.totale = { ...c.totale, [t]: id }) });
const FACOLTATIVI: Facoltativo[] = [
  totale('fattura'),
  totale('proforma'),
  semplice('d-documento', 'dataDocumento', [['d-documento'], T_DATA]),
  semplice('d-fattura', 'dataFattura', [['d-fattura'], T_DATA]),
  semplice('emailcliente', 'email', [['emailcliente'], ['email', 'short_text', 'text']]),
  semplice('ragione', 'ragione', [['ragione'], ['short_text', 'text']]),
  semplice('progetto-rif', 'progetto', [NOMI_CAMPO_PROGETTO_DOCUMENTI, TIPI_RELAZIONE]),
  semplice('cliente-rif', 'cliente', [NOMI_CAMPO_CLIENTE_DOCUMENTI, TIPI_RELAZIONE]),
  semplice('pagata', 'pagata', [['pagata'], T_FLAG]),
  semplice('d-incasso', 'dataIncasso', [['d-incasso'], T_DATA]),
  semplice('AREA', 'area'),
  semplice('metodo-pag', 'metodo', [['metodo-pag'], ['drop_down']]),
  semplice('rata', 'rata'),
];

/**
 * Id facoltativi configurati che la lista non ha più: si usa il campo con lo stesso nome se è uno solo e del tipo atteso, altrimenti si salta. Non blocca niente;
 * `ripiegati` e `saltati` (solo nomi) sono da avvisare. Numeri e chiave restano com'erano: per quelli c'è `campiNumerazioneAssenti`.
 */
export function campiFacoltativiVerificati(campiLista: CampoLista[], c: CampiClickUp, solo?: readonly string[]): { campi: CampiClickUp; ripiegati: string[]; saltati: string[] } {
  const campi: CampiClickUp = { ...c };
  const ripiegati: string[] = [];
  const saltati: string[] = [];
  const presenti = new Set(campiLista.map((x) => x.id));
  for (const f of FACOLTATIVI) {
    if (solo && !solo.includes(f.nome)) continue;
    const id = f.leggi(c);
    if (!id || presenti.has(id)) continue;
    const nuovo = f.per ? trova(campiLista, f.per[0], f.per[1]).id : undefined;
    f.metti(campi, nuovo);
    (nuovo ? ripiegati : saltati).push(f.nome);
  }
  return { campi, ripiegati, saltati };
}

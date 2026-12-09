// Scoperta dei campi delle liste ClickUp per nome (#86: variabili nuove solo se indispensabili). Gli id si leggono da `campiLista` (cache di 3 minuti
// nello strato ClickUp), mai dal codice. Le variabili già esistenti (CLICKUP_CLIENTI_CAMPO_*, CLICKUP_CAMPO_CLIENTE_ID) restano come sovrascrittura.
// Qui non si scrive nei log: sono solo nomi di campi e id, niente valori.
import type { CrmConfig } from './config.js';
import type { CampoLista, ClickUpApi } from './clickup.js';
import { norm } from './business-clickup.js';

/** Campi della scheda cliente nella lista CLIENTI. */
export type ChiaveCampoCliente = 'business' | 'note' | 'partitaIva' | 'email' | 'telefono' | 'codiceFiscale';

interface AttesoCampo {
  /** Nomi accettati, confrontati con `norm` (minuscole, solo lettere e cifre): "P. IVA" e "p.iva" sono uguali. */
  nomi: string[];
  /** Tipi ClickUp preferiti se più campi hanno lo stesso nome; con un solo campo il tipo non conta. */
  tipi: string[];
}

/**
 * Nomi attesi dei campi della lista CLIENTI. [DA VERIFICARE]: Elia conferma i nomi reali (lo script di esplorazione li elenca in
 * `/Users/elia/clickup-struttura/`); un campo non trovato finisce in `mancanti`, mai un id inventato.
 * Le note interne stanno in un campo di testo, non nei commenti (#65.2); l'id del campo reale lo scopre il servizio, non è nel codice.
 */
export const CAMPI_CLIENTE_ATTESI: Record<ChiaveCampoCliente, AttesoCampo> = {
  business: { nomi: ['Business'], tipi: ['drop_down'] },
  note: { nomi: ['Note interne', 'Note'], tipi: ['text', 'short_text'] },
  partitaIva: { nomi: ['P.IVA', 'Partita IVA', 'PIVA'], tipi: ['short_text', 'text'] },
  email: { nomi: ['Email', 'E-mail', 'Mail'], tipi: ['email', 'short_text'] },
  telefono: { nomi: ['Telefono', 'Cellulare', 'Tel'], tipi: ['phone', 'short_text'] },
  codiceFiscale: { nomi: ['Codice fiscale', 'CF'], tipi: ['short_text', 'text'] },
};

/** Variabili esistenti che, se impostate, valgono più della scoperta per nome (`CampiClienti` di config.ts). Per le note non c'è variabile: solo nome. */
const SOVRASCRITTURA: Record<ChiaveCampoCliente, keyof CrmConfig['campiClienti'] | undefined> = {
  business: 'business',
  note: undefined,
  partitaIva: 'partitaIva',
  email: 'email',
  telefono: 'telefono',
  codiceFiscale: 'codiceFiscale',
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
}

/**
 * Campo di una lista per nome. Con più campi dello stesso nome vince il primo tipo preferito (nell'ordine di `atteso.tipi`) che ne ha uno solo;
 * se nemmeno il tipo basta a scegliere, si prende il primo e `ambiguo` è vero.
 */
function perNome(campi: CampoLista[], atteso: AttesoCampo): { campo?: CampoLista; ambiguo: boolean } {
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
  return out;
}

/** Tipi ClickUp dei campi relazione (collegano una task ad altre task). */
export const TIPI_RELAZIONE = ['tasks', 'list_relationship'];

/** Nomi attesi del campo relazione verso la scheda cliente nella lista dei documenti. [DA VERIFICARE]: Elia conferma il nome reale. */
export const NOMI_CAMPO_CLIENTE_DOCUMENTI = ['Cliente', 'Clienti'];

export interface CampoClienteDocumenti {
  id?: string;
  /** Come si è trovato: variabile `CLICKUP_CAMPO_CLIENTE_ID` o nome. Mai per tipo: nel dubbio `assente` (fail closed, #4). */
  origine: 'sovrascrittura' | 'nome' | 'assente';
  /** Più campi relazione si chiamano Cliente o Clienti: non se ne sceglie nessuno (`origine` è `assente`, nessun id). */
  ambiguo?: true;
}

/**
 * Campo relazione cliente nella lista dei documenti ("proforme e fatture", #42, #74: il documento si collega alla scheda cliente, non nel DB).
 * Solo due vie: 1) `CLICKUP_CAMPO_CLIENTE_ID` se impostata; 2) un campo di tipo relazione con nome Cliente o Clienti. Nessun ripiego sul tipo
 * (un campo relazione qualunque potrebbe essere il progetto): se non c'è, o ce n'è più d'uno con quel nome, `assente` e chi chiama non scrive.
 */
export async function scopriCampoClienteDocumenti(api: Pick<ClickUpApi, 'campiLista'>, listaDocumenti: string, o: { sovrascrittura?: string } = {}): Promise<CampoClienteDocumenti> {
  if (o.sovrascrittura) return { id: o.sovrascrittura, origine: 'sovrascrittura' };
  const relazioni = (await api.campiLista(listaDocumenti)).filter((c) => TIPI_RELAZIONE.includes(c.type));
  const nomi = NOMI_CAMPO_CLIENTE_DOCUMENTI.map(norm);
  const trovati = relazioni.filter((c) => nomi.includes(norm(c.name)));
  if (trovati.length > 1) return { origine: 'assente', ambiguo: true };
  if (trovati.length === 1) return { id: trovati[0]!.id, origine: 'nome' };
  return { origine: 'assente' };
}

// Prova locale con ClickUp VERO in sola lettura (decisione #148). Qui stanno le parti pure, senza effetti all'import, così i test le provano da sole:
//  - `envClickUpVero`: la configurazione ClickUp reale (solo id e nomi, nessun segreto; il token arriva dal chiamante);
//  - `decidiRichiesta`: la guardia del proxy locale, a LISTA BIANCA: ogni metodo che non è di sola lettura passa solo se è elencato in SCRITTURE_AMMESSE.
// Il lanciatore è scripts/locale/portale-locale.ts con --clickup-vero.

/** Id reali del workspace (#80), gli stessi della ConfigMap di k8s/app.yaml: un test li confronta. Nessun segreto. */
export const ID_REALI = {
  listaDocumenti: '901518874514', // "proforme e fatture"
  listaClienti: '901517949675', // CLIENTI
  proformeSpazio: '90158195857', // spazio visual
  proformeLista: '901517931489', // visual = lista "3d e Rendering" (la scelta sta nelle impostazioni del DB locale, #149)
  listaTicket: '1201170000010237',
  listaPacchetti: '1201170000010238',
  listaLeadOutreach: '901524333690',
  listaPreclientiB2b: '901524245091',
} as const;

/** Campi custom di "proforme e fatture" (nomi e id come in k8s/app.yaml). I campi dei clienti restano vuoti come nella ConfigMap: si trovano per nome (#86). */
export const CAMPI_REALI: Record<string, string> = {
  CLICKUP_CAMPO_CHIAVE_ID: '15b011be-27c9-494e-ad07-0edbd1864098', // Chiave documento
  CLICKUP_CAMPO_ANNO_ID: '9f151028-e075-474c-b81f-caea96e7bdcf', // Anno
  CLICKUP_CAMPO_NUMERO_FATTURA_ID: 'b6cc96f9-c1a3-4254-b04c-19ace0b93955', // nr-fattura
  CLICKUP_CAMPO_NUMERO_PROFORMA_ID: 'c728c9f3-10c2-4e05-8fcd-055a3d1a09a9', // nr-proforma
  CLICKUP_CAMPO_FLAG_FATTURA_ID: '5a271c02-0ddd-4d76-8f68-b8c007705558', // fattura
  CLICKUP_CAMPO_FLAG_PROFORMA_ID: '29fe2276-c5ee-4189-8c0c-f223a9b52c75', // pro-forma
  CLICKUP_CAMPO_TOTALE_FATTURA_ID: '128a2f38-e474-455d-b8bd-7381c77e4e2e', // t-fattura
  CLICKUP_CAMPO_TOTALE_PROFORMA_ID: 'b7fd17d7-2d75-454d-adae-44e709d367e9', // t-proforma
  CLICKUP_CAMPO_DATA_DOCUMENTO_ID: 'f85f9bd7-a471-489e-a0ae-83072e96b645', // d-documento
  CLICKUP_CAMPO_DATA_FATTURA_ID: '8a04a5bf-7819-4ef7-9f11-8dc287dd5945', // d-fattura
  CLICKUP_CAMPO_EMAIL_ID: 'c5a096ff-7dba-480d-a502-eea693d827ad', // emailcliente
  CLICKUP_CAMPO_RAGIONE_ID: '25ff92cf-cb5f-4a42-9942-fb511af9191c', // ragione
  CLICKUP_CAMPO_PROGETTO_ID: 'ce95ab64-a43b-4a75-bc93-ec8a4cbb8410', // progetto-rif
  CLICKUP_CAMPO_PAGATA_ID: '528f9b5b-2556-4677-bd6c-f4131a34db46', // pagata
  CLICKUP_CAMPO_DATA_INCASSO_ID: 'c7b2c204-69b1-4b83-b576-03f53944ff32', // d-incasso
  CLICKUP_CAMPO_METODO_ID: 'b82c93df-8c62-4890-83c6-de430f82c598', // metodo-pag
};

/**
 * Variabili d'ambiente per `caricaConfig` in modalità ClickUp vero. Parte da `base` (i valori di prova del DB locale) TOGLIENDO ogni variabile
 * CLICKUP_* di prova, poi mette quelle reali. Quota: 40 richieste al minuto (#148), raffica 20, per lasciare margine alla produzione. Interruttori:
 *  - FATTURE_SCANNER_ATTIVO=false: nessuno scanner delle fatture;
 *  - PROFORME_FLUSSO_ATTIVO=true: SOLO perché le pagine Proforme (da approvare, bozze) leggano ClickUp; il lavoro periodico del flusso non parte mai nel
 *    lanciatore locale (nessun pianificatore) e ogni scrittura è bloccata (proxy e client).
 */
export function envClickUpVero(base: Record<string, string>, token: string): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(Object.entries(base).filter(([k]) => !k.startsWith('CLICKUP_')));
  return {
    ...env,
    CLICKUP_TOKEN: token,
    CLICKUP_LIST_ID_FATTURA: ID_REALI.listaDocumenti,
    CLICKUP_LIST_ID_PROFORMA: ID_REALI.listaDocumenti,
    ...CAMPI_REALI,
    CLICKUP_LIST_ID_CLIENTI: ID_REALI.listaClienti,
    CLICKUP_LIST_ID_TICKET: ID_REALI.listaTicket,
    CLICKUP_LIST_ID_PACCHETTI: ID_REALI.listaPacchetti,
    CLICKUP_LIST_ID_LEAD_OUTREACH: ID_REALI.listaLeadOutreach,
    CLICKUP_LIST_ID_PRECLIENTI_B2B: ID_REALI.listaPreclientiB2b,
    CLICKUP_RPM: '40',
    CLICKUP_RAFFICA: '20',
    PROFORME_FLUSSO_ATTIVO: 'true',
    FATTURE_SCANNER_ATTIVO: 'false',
  };
}

// ------------------------------------------------------------------ guardia del proxy (lista bianca)

/**
 * Le UNICHE richieste non di sola lettura che il proxy locale lascia passare: non toccano ClickUp né riservano numeri.
 * Il login locale non ha POST (la sessione la mette il proxy, senza Keycloak) e il CSRF è un controllo sull'origine, non una rotta.
 * Tutto il resto (approva, crea, segna pagata/SDI, annulla, nota di credito, copia, ticket, clienti, CRM, bozze, impostazioni, ...) è bloccato.
 */
export const SCRITTURE_AMMESSE: readonly { metodo: string; percorso: RegExp; perche: string }[] = [
  { metodo: 'POST', percorso: /^\/dashboard\/logout$/, perche: 'chiude la sessione locale' },
  { metodo: 'POST', percorso: /^\/dashboard\/api\/avvisi\/letti$/, perche: 'segna letti gli avvisi nel DB locale' },
  { metodo: 'POST', percorso: /^\/dashboard\/api\/avvisi\/[0-9]{1,15}\/letto$/, perche: 'segna letto un avviso nel DB locale' },
];

const SOLA_LETTURA = new Set(['GET', 'HEAD', 'OPTIONS']);

export type DecisioneRichiesta = { ammessa: true } | { ammessa: false; codice: 'locale_sola_lettura' };

/**
 * Decide se il proxy inoltra la richiesta. Metodi di lettura (GET, HEAD, OPTIONS): sempre. Qualsiasi altro metodo (POST, PUT, PATCH, DELETE ma anche
 * metodi inventati): solo se metodo e percorso coincidono con una voce di SCRITTURE_AMMESSE. Il percorso si confronta grezzo (senza query né frammento,
 * senza decodifica né normalizzazione): tutto ciò che non coincide esattamente è bloccato.
 */
export function decidiRichiesta(metodo: string | undefined, url: string | undefined): DecisioneRichiesta {
  const m = (metodo ?? '').toUpperCase();
  if (SOLA_LETTURA.has(m)) return { ammessa: true };
  const percorso = (url ?? '').split('#')[0]!.split('?')[0]!;
  if (SCRITTURE_AMMESSE.some((v) => v.metodo === m && v.percorso.test(percorso))) return { ammessa: true };
  return { ammessa: false, codice: 'locale_sola_lettura' };
}

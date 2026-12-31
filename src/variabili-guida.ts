// Impostazioni > Variabili (#210, #215): nome semplice e istruzioni dell'icona (i) di OGNI voce, quali stanno in vista e il controllo del formato delle chiavi.
// Sta sul servizio e non nella pagina perché la pagina non contiene indirizzi esterni e l'indirizzo dei webhook viene dalla configurazione (#192).
// Il formato si controlla SOLO quando si salva dal portale: le chiavi già salvate restano valide. Nessun messaggio ripete mai il valore.

import { KEYCLOAK_EVENTI_CLIENT_ID_DEFAULT } from './config.js';

/** Regola di formato: espressione regolare (sorgente) e messaggio. La stessa regola vale nella pagina e sul servizio. */
type Regola = readonly [re: string, messaggio: string];
export interface Formato {
  /** Forme che dicono con certezza che è stata incollata un'altra chiave. */
  rifiuta: readonly Regola[];
  /** Forma obbligatoria. */
  richiede: Regola;
  /** Forma consigliata: se manca si salva lo stesso, con un avviso. */
  consiglia?: Regola;
}

export interface Guida {
  /** I quattro obbligatori: a cosa serve, dove si trova o si crea, formato (con un valore palesemente inventato), cosa succede se resta vuota. */
  serve: string;
  dove: string;
  esempio: string;
  vuota: string;
  tipo?: string;
  permessi?: string;
  inizia?: string;
  note?: string[];
  /** Indirizzo da scrivere nel servizio esterno (webhook). */
  indirizzo?: string;
  eventi?: string[];
  pagina?: string;
}

/** Un'attività del portale: l'id dello spazio ClickUp e il nome che si vede. */
export interface Attivita {
  valore: string;
  nome: string;
}

/** Nome e guida sono obbligatori per il tipo: una voce del catalogo senza di loro la trovano le prove. */
export interface VoceGuida {
  chiave: string;
  nome: string;
  formato?: Formato;
  guida: (urlPubblico: string | undefined, attivita: Attivita[]) => Guida;
}
export interface VoceInVista extends VoceGuida {
  sezione: string;
}

const CLICKUP_TOKEN_RE = '^pk_';
const STRIPE_PUBBLICA = '^pk_(live|test)_';
const STRIPE_SEGRETA = '^(sk|rk)_';
const WHSEC = '^whsec_';
const BREVO = '^xkeysib-';
const BREVO_SMTP = '^xsmtpsib-';
const TELEGRAM = '^[0-9]{3,20}:[A-Za-z0-9_-]{20,}$';

const E_STRIPE_API: Regola = [STRIPE_SEGRETA, 'Questa è la chiave API di Stripe: va in «Chiave API Stripe».'];
const E_STRIPE_WEBHOOK: Regola = [WHSEC, 'Questo è il segreto del webhook di Stripe (whsec_): va in «Chiave webhook Stripe».'];
const E_STRIPE_PUBBLICA: Regola = [STRIPE_PUBBLICA, 'Questa è la chiave pubblica di Stripe (pk_), che qui non serve.'];
const E_BREVO: Regola = [BREVO, 'Questa è la chiave di Brevo: va in «Chiave API Brevo».'];
const E_TELEGRAM: Regola = [TELEGRAM, 'Questo è il token di Telegram: va in «Token del bot Telegram».'];

const webhook = (urlPubblico: string | undefined, percorso: string) => (urlPubblico ? `${urlPubblico.replace(/\/+$/, '')}${percorso}` : `indirizzo pubblico del servizio + ${percorso}`);

export const EVENTI_STRIPE = ['invoice.paid', 'payment_intent.succeeded', 'charge.refunded', 'charge.dispute.created', 'credit_note.created', 'invoice.marked_uncollectible'];

// Frasi comuni ai testi «Se resta vuota».
const DEL_SERVER = 'Vale il valore del server.';
const SENZA = 'Senza neanche quello,';
const SENZA_CHIAVE = 'Senza neanche quella,';
const O_PREDEFINITO = 'Vale il valore del server o, se non c’è, quello predefinito';

/** Le voci in vista, nell'ordine in cui compaiono. Le altre stanno in IN_AVANZATE, nel riquadro «Avanzate». */
export const IN_VISTA: readonly VoceInVista[] = [
  {
    chiave: 'CLICKUP_TOKEN',
    nome: 'Chiave API ClickUp',
    sezione: 'ClickUp',
    formato: { rifiuta: [E_STRIPE_PUBBLICA, E_STRIPE_API, E_STRIPE_WEBHOOK, E_BREVO, E_TELEGRAM], richiede: [CLICKUP_TOKEN_RE, 'La chiave API di ClickUp inizia con pk_.'] },
    guida: () => ({
      serve: 'Fa leggere e scrivere al portale clienti, proforme, fatture e ticket su ClickUp.',
      dove: 'In ClickUp: avatar > Settings > Apps (o «ClickUp API») > API Token.',
      esempio: 'pk_…',
      vuota: `Vale la chiave del server. ${SENZA_CHIAVE} ClickUp è spento e la numerazione resta ferma.`,
      tipo: 'Token personale di un utente che può modificare gli spazi.',
      inizia: 'pk_',
      note: ['Se la usano anche altri programmi, copiala senza premere Regenerate.'],
      pagina: 'https://developer.clickup.com/docs/authentication',
    }),
  },
  {
    chiave: 'STRIPE_API_KEY',
    nome: 'Chiave API Stripe',
    sezione: 'Stripe',
    formato: {
      rifiuta: [['^pk_', 'Inizia con pk_: è la chiave pubblica di Stripe (o il token di ClickUp), non la chiave API segreta.'], E_STRIPE_WEBHOOK, E_BREVO, E_TELEGRAM],
      richiede: [STRIPE_SEGRETA, 'La chiave API di Stripe inizia con sk_org_ (o con un altro prefisso segreto, sk_ o rk_).'],
      consiglia: ['^sk_org_', 'Non inizia con sk_org_: serve la chiave dell’organizzazione, non di un singolo account. Si può salvare lo stesso.'],
    },
    guida: () => ({
      serve: 'Fa leggere al servizio incassi, fatture, clienti e prodotti di Stripe.',
      dove: 'In Stripe, pagina Chiavi API dell’organizzazione (non di un singolo account) > Crea chiave privata > Livello di organizzazione > autorizzazioni personalizzate.',
      esempio: 'sk_org_live_…',
      vuota: `Vale la chiave del server. ${SENZA_CHIAVE} Stripe è spento: i pagamenti non creano documenti.`,
      tipo: 'Chiave privata dell’organizzazione.',
      permessi: 'Sola lettura per Invoices, PaymentIntents, Charges, Customers, Products, Events (serve al controllo giornaliero dei pagamenti senza fattura).',
      inizia: 'sk_org_live_',
      note: ['Si vede una volta sola.', 'Non usare pk_ (chiave pubblica) né whsec_ (è la chiave webhook).'],
      pagina: 'https://docs.stripe.com/keys/organization-api-keys',
    }),
  },
  {
    chiave: 'STRIPE_WEBHOOK_SECRET',
    nome: 'Chiave webhook Stripe',
    sezione: 'Stripe',
    formato: { rifiuta: [E_STRIPE_API, E_STRIPE_PUBBLICA, E_BREVO, E_TELEGRAM], richiede: [WHSEC, 'La chiave webhook di Stripe inizia con whsec_.'] },
    guida: (url) => ({
      serve: 'Fa riconoscere al servizio che un avviso di pagamento arriva davvero da Stripe.',
      dove: 'In Stripe: Workbench > Webhook > Crea una destinazione di eventi.',
      esempio: 'whsec_…',
      vuota: `Vale la chiave del server. ${SENZA_CHIAVE} Stripe è spento: i pagamenti non creano documenti.`,
      tipo: 'Per gli account dell’organizzazione, formato completo (Saliente, non Leggero). Poi «Rivela segreto».',
      indirizzo: webhook(url, '/webhooks/stripe'),
      eventi: EVENTI_STRIPE,
      inizia: 'whsec_',
      pagina: 'https://docs.stripe.com/webhooks',
    }),
  },
  {
    chiave: 'GC_API_TOKEN',
    nome: 'Chiave API GoCardless',
    sezione: 'GoCardless',
    guida: () => ({
      serve: 'Fa leggere al servizio pagamenti e clienti di GoCardless.',
      dove: 'Nel pannello GoCardless: Developers > Create > Access token.',
      esempio: 'Una lunga serie di lettere e cifre, come abc…',
      vuota: `Vale la chiave del server. ${SENZA_CHIAVE} GoCardless è spento.`,
      tipo: 'Access token del conto live.',
      permessi: 'Basta la sola lettura. Solo un Admin può crearlo.',
      note: ['Si vede una volta sola.'],
      pagina: 'https://docs.gocardless.com/docs/getting-started/set-up',
    }),
  },
  {
    chiave: 'GC_WEBHOOK_SECRET',
    nome: 'Chiave webhook GoCardless',
    sezione: 'GoCardless',
    guida: (url) => ({
      serve: 'Fa riconoscere al servizio che un avviso di pagamento arriva davvero da GoCardless.',
      dove: 'Nel pannello GoCardless: Developers > webhook endpoint.',
      esempio: 'Una lunga serie di lettere e cifre, come abc…',
      vuota: `Vale la chiave del server. ${SENZA_CHIAVE} GoCardless è spento.`,
      tipo: 'Il secret dell’endpoint: si copia da lì.',
      indirizzo: webhook(url, '/webhooks/gocardless'),
      pagina: 'https://docs.gocardless.com/docs/api-reference/webhooks.md',
    }),
  },
  {
    chiave: 'BREVO_API_KEY',
    nome: 'Chiave API Brevo',
    sezione: 'Email (Brevo)',
    formato: {
      rifiuta: [[BREVO_SMTP, 'Questa è la chiave SMTP di Brevo: serve la chiave API, che inizia con xkeysib-.'], E_STRIPE_API, E_STRIPE_WEBHOOK, E_TELEGRAM],
      richiede: [BREVO, 'La chiave API di Brevo inizia con xkeysib-.'],
    },
    guida: () => ({
      serve: 'Fa inviare le email di proforme, copie di fattura e CRM.',
      dove: 'In Brevo: Settings > SMTP & API > API keys > Generate.',
      esempio: 'xkeysib-…',
      vuota: `Vale la chiave del server. ${SENZA_CHIAVE} il servizio non invia email.`,
      tipo: 'Chiave API (la chiave SMTP è un’altra cosa).',
      permessi: 'Con accesso completo funziona. Con accesso limitato servono almeno «Transactional email: All» e «Account: Read» (questa via non è stata provata).',
      inizia: 'xkeysib-',
      note: ['Si vede una volta sola.'],
      pagina: 'https://developers.brevo.com/docs/api-key-authentication',
    }),
  },
  {
    chiave: 'EMAIL_MITTENTE',
    nome: 'Mittente email',
    sezione: 'Email (Brevo)',
    guida: () => ({
      serve: 'È l’indirizzo da cui partono le email.',
      dove: 'È un mittente verificato nel tuo account Brevo.',
      esempio: 'mittente@esempio.invalid',
      vuota: `${DEL_SERVER} ${SENZA} nessuna email parte.`,
    }),
  },
  {
    chiave: 'EMAIL_BCC_AMMINISTRAZIONE',
    nome: 'Copia all’amministrazione',
    sezione: 'Email (Brevo)',
    guida: () => ({
      serve: 'Riceve in copia nascosta le email di proforme, copie di fattura e CRM.',
      dove: 'È un tuo indirizzo email: lo scrivi qui.',
      esempio: 'amministrazione@esempio.invalid',
      vuota: `${DEL_SERVER} ${SENZA} le email partono senza copia nascosta.`,
    }),
  },
  {
    chiave: 'TELEGRAM_BOT_TOKEN',
    nome: 'Token del bot Telegram',
    sezione: 'Telegram',
    formato: { rifiuta: [E_STRIPE_PUBBLICA, E_STRIPE_API, E_STRIPE_WEBHOOK, E_BREVO], richiede: [TELEGRAM, 'Il token del bot è un numero, due punti e una serie di lettere.'] },
    guida: () => ({
      serve: 'Fa mandare gli avvisi del servizio su Telegram.',
      dove: 'In Telegram: @BotFather > /newbot, oppure /token (genera un token nuovo).',
      esempio: '123456789:AbC…',
      vuota: `${DEL_SERVER} ${SENZA} niente avvisi su Telegram: restano nel portale.`,
      tipo: 'Token del bot.',
      inizia: 'un numero, poi due punti e lettere',
      pagina: 'https://core.telegram.org/bots/features',
    }),
  },
  {
    chiave: 'TELEGRAM_CHAT_ID',
    nome: 'Chat Telegram',
    sezione: 'Telegram',
    guida: () => ({
      serve: 'Dice a quale chat mandare gli avvisi.',
      dove: 'È l’id della chat che riceve gli avvisi; quello dei gruppi è negativo.',
      esempio: '123456789, oppure -100000000 per un gruppo',
      vuota: `${DEL_SERVER} ${SENZA} niente avvisi su Telegram: restano nel portale.`,
      tipo: 'Un numero oppure @nome.',
      note: ['Di solito è già impostata: non cambiarla.'],
      pagina: 'https://core.telegram.org/api/bots/ids',
    }),
  },
  {
    chiave: 'PROFORME_FLUSSO_ATTIVO',
    nome: 'Proforme dal portale',
    sezione: 'Interruttori',
    guida: () => ({
      serve: '«Crea proforma» e «Inviapf» fanno comparire la proforma da approvare.',
      dove: 'Si accende o si spegne qui.',
      esempio: 'Acceso o spento.',
      vuota: `${O_PREDEFINITO}: spento.`,
      note: ['Il flusso n8n deve essere spento.'],
    }),
  },
  {
    chiave: 'FATTURE_SCANNER_ATTIVO',
    nome: 'Numero alle fatture da ClickUp',
    sezione: 'Interruttori',
    guida: () => ({
      serve: 'Quando in ClickUp clicchi ft-inviata, il servizio assegna il numero dopo 5-10 minuti.',
      dove: 'Si accende o si spegne qui.',
      esempio: 'Acceso o spento.',
      vuota: `${O_PREDEFINITO}: spento.`,
    }),
  },
];

const DOVE_ATTIVITA = 'È l’id dello spazio ClickUp: in Impostazioni > Business > Modifica, riga «Identificativo».';
const ESEMPIO_ATTIVITA = 'Il nome di un’attività del portale.';

const lista = (chiave: string, nome: string, serve: string, vuota: string): VoceGuida => ({
  chiave,
  nome,
  guida: () => ({
    serve,
    dove: 'In ClickUp: tasto destro sulla lista > Copy link. L’id è il numero in fondo al collegamento.',
    esempio: '000000000000',
    vuota,
    pagina: 'https://developer.clickup.com/reference/getlist',
  }),
});
const LISTA_OBBLIGATORIA = `${DEL_SERVER} ${SENZA} con il resto di ClickUp configurato, il servizio non parte.`;
const LISTA_PREDEFINITA = `${O_PREDEFINITO} nel programma.`;

const campo = (chiave: string, nome: string, serve: string, senza: string): VoceGuida => ({
  chiave,
  nome,
  guida: () => ({
    serve,
    dove: 'L’id del campo si legge con le API di ClickUp: non risulta un posto nei menu. Di norma non si tocca.',
    esempio: '00000000-0000-0000-0000-000000000000',
    vuota: `${DEL_SERVER} ${senza}`,
    pagina: 'https://developer.clickup.com/docs/customfields',
  }),
});

const ANNO_MANCANTE = 'Il controllo dei numeri all’avvio può non contare le task senza Anno.';
const B2_VUOTA = `${DEL_SERVER} L’archivio è rimandato: vuota è normale. Se manca una delle tre voci di Backblaze, la copia non parte.`;
const ACCESSI_VUOTA = `${DEL_SERVER} ${SENZA} gli accessi non si copiano.`;
const B2_CHIAVE = 'In Backblaze è una chiave applicativa limitata al solo bucket dell’archivio, senza cancellazione: la si crea con la procedura di docs/export-b2.md.';

/** Le voci del riquadro «Avanzate»: stessi campi obbligatori di quelle in vista; il gruppo è quello del catalogo. */
export const IN_AVANZATE: readonly VoceGuida[] = [
  {
    chiave: 'STRIPE_LIVEMODE',
    nome: 'Pagamenti Stripe veri',
    guida: () => ({
      serve: 'Sceglie quali eventi di Stripe si elaborano: quelli veri o quelli di prova.',
      dove: 'Si accende o si spegne qui.',
      esempio: 'Acceso.',
      vuota: `${O_PREDEFINITO}: acceso.`,
      note: ['Acceso: solo gli eventi veri. Spento: solo quelli di prova, quindi i pagamenti veri non creano fatture.', 'Va lasciato acceso.'],
    }),
  },
  {
    chiave: 'STRIPE_BUSINESS_PREDEFINITO',
    nome: 'Attività di riserva per Stripe',
    guida: () => ({
      serve: 'Dice l’attività di un pagamento quando non la dicono né gli account né i dati di Stripe.',
      dove: 'Si sceglie qui.',
      esempio: ESEMPIO_ATTIVITA,
      vuota: `È normale. ${DEL_SERVER} ${SENZA} un pagamento senza attività non crea il documento e parte un avviso.`,
    }),
  },
  {
    chiave: 'STRIPE_BUSINESS_PER_ACCOUNT',
    nome: 'Attività di ogni account Stripe',
    guida: (_url, attivita) => ({
      serve: 'Dice a quale attività appartiene ogni account Stripe.',
      dove: `L’id acct_ è nelle impostazioni dell’account Stripe. ${attivita.length ? 'Gli id delle attività sono scritti qui sotto.' : `Per l’attività: ${DOVE_ATTIVITA}`}`,
      esempio: 'acct_…=000000000000, acct_…=111111111111',
      vuota: `${DEL_SERVER} ${SENZA} l’attività si legge dai dati di Stripe (metadata.business), poi dalla voce «Attività di riserva per Stripe».`,
      note: [
        ...(attivita.length ? [`Attività: ${attivita.map((a) => `${a.nome} = ${a.valore}`).join(', ')}.`] : []),
        'Se l’elenco c’è e un account non è dentro, il pagamento non crea il documento e parte un avviso.',
        'Di norma è già impostata sul server: non si tocca.',
      ],
      pagina: 'https://docs.stripe.com/get-started/account',
    }),
  },
  {
    chiave: 'PAGAMENTI_TIPO_DOCUMENTO',
    nome: 'Documento creato dai pagamenti',
    guida: () => ({
      serve: 'Dice quale documento nasce da un pagamento Stripe o GoCardless.',
      dove: 'Si sceglie qui.',
      esempio: 'fattura (l’altra scelta è proforma)',
      vuota: `${DEL_SERVER} ${SENZA} gli avvisi di pagamento di Stripe e GoCardless sono spenti: nessun documento.`,
      note: ['Va lasciato su fattura.'],
    }),
  },
  {
    chiave: 'GC_TRIGGER_ACTION',
    nome: 'Quando nasce la fattura GoCardless',
    guida: () => ({
      serve: 'Dice in quale momento di un pagamento GoCardless nasce il documento.',
      dove: 'Si sceglie qui.',
      esempio: 'paid_out',
      vuota: `${DEL_SERVER} ${SENZA} GoCardless è spento.`,
      note: ['paid_out: versato sul tuo conto. confirmed: incassato ma ancora presso GoCardless.', 'Solo con paid_out la fattura risulta anche pagata. Va lasciato su paid_out.'],
      pagina: 'https://docs.gocardless.com/docs/api-reference/events/payment',
    }),
  },
  {
    chiave: 'GC_BUSINESS_PREDEFINITO',
    nome: 'Attività di GoCardless',
    guida: () => ({
      serve: 'Dice l’attività dei pagamenti GoCardless che non la indicano.',
      dove: 'Si sceglie qui.',
      esempio: ESEMPIO_ATTIVITA,
      vuota: `${DEL_SERVER} ${SENZA} un pagamento senza attività non crea il documento e parte un avviso.`,
    }),
  },
  lista('CLICKUP_LIST_ID_FATTURA', 'Lista ClickUp delle fatture', 'La lista di ClickUp dove il servizio crea e legge le fatture.', LISTA_OBBLIGATORIA),
  lista('CLICKUP_LIST_ID_PROFORMA', 'Lista ClickUp delle proforme', 'La lista di ClickUp dove il servizio crea e legge le proforme.', LISTA_OBBLIGATORIA),
  lista('CLICKUP_LIST_ID_CLIENTI', 'Lista ClickUp dei clienti', 'La lista di ClickUp con i clienti.', `${DEL_SERVER} ${SENZA} si fermano l’elenco clienti, la scheda cliente dai pagamenti, anteprima e approvazione delle proforme e la copia di cortesia della fattura.`),
  lista('CLICKUP_LIST_ID_TICKET', 'Lista ClickUp dei ticket', 'La lista di ClickUp con i ticket.', LISTA_PREDEFINITA),
  lista('CLICKUP_LIST_ID_PACCHETTI', 'Lista ClickUp dei pacchetti ore', 'La lista di ClickUp con i pacchetti ore.', LISTA_PREDEFINITA),
  lista('CLICKUP_LIST_ID_LEAD_OUTREACH', 'Lista ClickUp Lead-Outreach', 'La lista di ClickUp con i contatti Lead-Outreach del CRM.', LISTA_PREDEFINITA),
  lista('CLICKUP_LIST_ID_PRECLIENTI_B2B', 'Lista ClickUp pre-CLIENTI-B2B', 'La lista di ClickUp con i contatti pre-CLIENTI-B2B del CRM.', LISTA_PREDEFINITA),
  campo('CLICKUP_CAMPO_TOTALE_FATTURA_ID', 'Campo ClickUp: totale fattura', 'Il campo di ClickUp con il totale della fattura.',
    `${SENZA} Inviata SDI e Modifica trovano t-fattura per nome; le fatture create dai pagamenti non lo compilano.`),
  campo('CLICKUP_CAMPO_TOTALE_PROFORMA_ID', 'Campo ClickUp: totale proforma', 'Il campo di ClickUp con il totale della proforma.',
    `${SENZA} l’approvazione, Inviata SDI e Modifica trovano t-proforma per nome; le altre task nuove non lo compilano.`),
  campo('CLICKUP_CAMPO_DATA_DOCUMENTO_ID', 'Campo ClickUp: data documento', 'Il campo di ClickUp con la data del documento.',
    `${SENZA} l’approvazione, Inviata SDI e Modifica trovano d-documento per nome; le altre task nuove non lo compilano. ${ANNO_MANCANTE}`),
  campo('CLICKUP_CAMPO_DATA_FATTURA_ID', 'Campo ClickUp: data fattura', 'Il campo di ClickUp con la data della fattura.',
    `${SENZA} Inviata SDI e Modifica trovano d-fattura per nome; le fatture create dai pagamenti non lo compilano. ${ANNO_MANCANTE}`),
  campo('CLICKUP_CAMPO_EMAIL_ID', 'Campo ClickUp: email cliente', 'Il campo di ClickUp con l’email del cliente.', `${SENZA} le task nuove non compilano l’email.`),
  campo('CLICKUP_CAMPO_RAGIONE_ID', 'Campo ClickUp: ragione sociale', 'Il campo di ClickUp con la ragione sociale del cliente.',
    `${SENZA} l’approvazione di una proforma trova il campo ragione per nome; le altre task nuove non lo compilano.`),
  campo('CLICKUP_CAMPO_PROGETTO_ID', 'Campo ClickUp: progetto', 'Il campo di ClickUp che collega il documento al progetto.',
    `${SENZA} l’approvazione di una proforma trova progetto-rif per nome; le altre task nuove non si collegano al progetto.`),
  campo('CLICKUP_CAMPO_CLIENTE_ID', 'Campo ClickUp: cliente', 'Il campo di ClickUp che collega il documento alla scheda del cliente.',
    `${SENZA} l’approvazione cerca per nome solo cliente-rif, pagamenti e copia di cortesia anche Cliente o Clienti; le altre task nuove non si collegano al cliente.`),
  campo('CLICKUP_CAMPO_PAGATA_ID', 'Campo ClickUp: pagata', 'La casella di ClickUp che segna il documento pagato.',
    `${SENZA} Segna come pagata, Inviata SDI e Modifica la trovano per nome (pagata); le fatture create dai pagamenti non la spuntano.`),
  campo('CLICKUP_CAMPO_DATA_INCASSO_ID', 'Campo ClickUp: data incasso', 'Il campo di ClickUp con la data dell’incasso.',
    `${SENZA} Segna come pagata, Inviata SDI e Modifica trovano d-incasso per nome; le fatture create dai pagamenti non lo compilano.`),
  campo('CLICKUP_CAMPO_METODO_ID', 'Campo ClickUp: metodo di pagamento', 'Il campo di ClickUp con il metodo di pagamento.', `${SENZA} le task nuove non compilano il metodo di pagamento.`),
  {
    chiave: 'B2_EXPORT_KEY_ID',
    nome: 'ID chiave Backblaze',
    guida: () => ({
      serve: 'Identifica la chiave con cui il portale copia il registro su Backblaze.',
      dove: B2_CHIAVE,
      esempio: '0000000000000000000000000',
      vuota: B2_VUOTA,
      pagina: 'https://www.backblaze.com/docs/cloud-storage-create-and-manage-app-keys',
    }),
  },
  {
    chiave: 'B2_EXPORT_APP_KEY',
    nome: 'Chiave segreta Backblaze',
    guida: () => ({
      serve: 'È la parte segreta della chiave con cui il portale copia il registro su Backblaze.',
      dove: B2_CHIAVE,
      esempio: 'K000…',
      vuota: B2_VUOTA,
      note: ['Si vede una volta sola.'],
      pagina: 'https://www.backblaze.com/docs/cloud-storage-create-and-manage-app-keys',
    }),
  },
  {
    chiave: 'B2_EXPORT_BUCKET',
    nome: 'Bucket Backblaze dell’archivio',
    guida: () => ({
      serve: 'È lo spazio di Backblaze dove finisce la copia del registro.',
      dove: 'In Backblaze: B2 Cloud Storage > Buckets. Privato, con Object Lock in modalità Compliance per 12 mesi.',
      esempio: 'bucket-di-esempio',
      vuota: B2_VUOTA,
      pagina: 'https://www.backblaze.com/docs/cloud-storage-object-lock',
    }),
  },
  {
    chiave: 'KEYCLOAK_EVENTI_URL',
    nome: 'Indirizzo interno di Keycloak',
    guida: () => ({
      serve: 'È l’indirizzo da cui il servizio legge gli accessi, dentro il cluster.',
      dove: 'È il nome del servizio Keycloak nel cluster con la sua porta, senza percorso.',
      esempio: 'http://keycloak-di-esempio:8080',
      vuota: ACCESSI_VUOTA,
    }),
  },
  {
    chiave: 'KEYCLOAK_EVENTI_CLIENT_ID',
    nome: 'Client Keycloak per gli accessi',
    guida: () => ({
      serve: 'È il client di sola lettura con cui si leggono gli accessi.',
      dove: 'Console Keycloak > Clients.',
      esempio: 'client-di-esempio',
      vuota: `${O_PREDEFINITO} (${KEYCLOAK_EVENTI_CLIENT_ID_DEFAULT}).`,
      pagina: 'https://www.keycloak.org/docs/latest/server_admin/',
    }),
  },
  {
    chiave: 'KEYCLOAK_EVENTI_SECRET',
    nome: 'Segreto del client Keycloak',
    guida: () => ({
      serve: 'È la password del client di sola lettura degli accessi.',
      dove: 'Console Keycloak > Clients > il client > Credentials.',
      esempio: 'Una lunga serie di lettere e cifre, come abc…',
      vuota: ACCESSI_VUOTA,
      pagina: 'https://www.keycloak.org/docs/latest/server_admin/',
    }),
  },
];

const PER_CHIAVE = new Map<string, VoceGuida & { sezione?: string; posizione?: number }>([
  ...IN_VISTA.map((v, posizione) => [v.chiave, { ...v, posizione }] as const),
  ...IN_AVANZATE.map((v) => [v.chiave, v] as const),
]);

/** Il nome con cui la voce si vede nel portale (#210); per una chiave fuori dal catalogo resta la chiave. */
export const nomeVoce = (chiave: string): string => PER_CHIAVE.get(chiave)?.nome ?? chiave;

/** Nel testo di una sezione della pagina mette al posto di ogni @CHIAVE@ il nome della voce. */
export const conNomi = (js: string): string => js.replace(/@([A-Z][A-Z0-9_]*)@/g, (_, chiave: string) => nomeVoce(chiave));

export const ERRORE_EMAIL_NON_CONFIGURATA = `Brevo non è configurato («${nomeVoce('BREVO_API_KEY')}» in Impostazioni > Variabili): l’email non si può inviare.`;
export const ERRORE_MITTENTE_MANCANTE = `Manca «${nomeVoce('EMAIL_MITTENTE')}» in Impostazioni > Variabili: l’email non si può inviare.`;

/** Ciò che la pagina riceve per una voce: nome e istruzioni; `in_vista`, sezione e posizione solo per quelle fuori da «Avanzate». */
export function presentazione(chiave: string, urlPubblico: string | undefined, attivita: Attivita[] = []): Record<string, unknown> {
  const v = PER_CHIAVE.get(chiave);
  if (!v) return {};
  return { nome: v.nome, ...(v.posizione !== undefined ? { in_vista: true, sezione: v.sezione, posizione: v.posizione } : {}), ...(v.formato ? { formato: v.formato } : {}), guida: v.guida(urlPubblico, attivita) };
}

/** Il messaggio se il valore non ha il formato di quella chiave (mai il valore), altrimenti undefined. */
export function erroreFormato(chiave: string, valore: string): string | undefined {
  const f = PER_CHIAVE.get(chiave)?.formato;
  if (!f) return undefined;
  const s = valore.trim();
  const altra = f.rifiuta.find(([re]) => new RegExp(re).test(s));
  if (altra) return altra[1];
  return new RegExp(f.richiede[0]).test(s) ? undefined : f.richiede[1];
}

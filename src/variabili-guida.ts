// Impostazioni > Variabili (#210): quali voci stanno in vista, con che nome, le istruzioni dell'icona (i) e il controllo del formato delle chiavi.
// Sta sul servizio e non nella pagina perché la pagina non contiene indirizzi esterni e l'indirizzo dei webhook viene dalla configurazione (#192).
// Il formato si controlla SOLO quando si salva dal portale: le chiavi già salvate restano valide. Nessun messaggio ripete mai il valore.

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
  dove: string;
  tipo?: string;
  permessi?: string;
  inizia?: string;
  note?: string[];
  /** Indirizzo da scrivere nel servizio esterno (webhook). */
  indirizzo?: string;
  eventi?: string[];
  pagina?: string;
}

export interface VoceInVista {
  chiave: string;
  nome: string;
  sezione: string;
  formato?: Formato;
  guida?: (urlPubblico: string | undefined) => Guida;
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

/** Nell'ordine in cui compaiono. Tutto ciò che non è qui sta nel riquadro «Avanzate». */
export const IN_VISTA: readonly VoceInVista[] = [
  {
    chiave: 'CLICKUP_TOKEN',
    nome: 'Chiave API ClickUp',
    sezione: 'ClickUp',
    formato: { rifiuta: [E_STRIPE_PUBBLICA, E_STRIPE_API, E_STRIPE_WEBHOOK, E_BREVO, E_TELEGRAM], richiede: [CLICKUP_TOKEN_RE, 'La chiave API di ClickUp inizia con pk_.'] },
    guida: () => ({
      dove: 'In ClickUp: avatar > Settings > Apps (o «ClickUp API») > API Token.',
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
      dove: 'In Stripe, pagina Chiavi API dell’organizzazione (non di un singolo account) > Crea chiave privata > Livello di organizzazione > autorizzazioni personalizzate.',
      tipo: 'Chiave privata dell’organizzazione.',
      permessi: 'Sola lettura per Invoices, PaymentIntents, Charges, Customers, Products.',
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
      dove: 'In Stripe: Webhook > Crea una destinazione di eventi.',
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
      dove: 'Nel pannello GoCardless: Developers > Create > Create access token.',
      tipo: 'Access token del conto live.',
      permessi: 'Basta la sola lettura. Solo un Admin può crearlo.',
      note: ['Si vede una volta sola.'],
      pagina: 'https://docs.gocardless.com',
    }),
  },
  {
    chiave: 'GC_WEBHOOK_SECRET',
    nome: 'Chiave webhook GoCardless',
    sezione: 'GoCardless',
    guida: (url) => ({
      dove: 'Nel pannello GoCardless: Developers > webhook endpoint.',
      tipo: 'Il secret dell’endpoint: si copia da lì.',
      indirizzo: webhook(url, '/webhooks/gocardless'),
      pagina: 'https://docs.gocardless.com',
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
      dove: 'In Brevo: Settings > SMTP & API > API keys > Generate.',
      tipo: 'Chiave API (la chiave SMTP è un’altra cosa).',
      permessi: 'Con accesso completo funziona. Con accesso limitato servono almeno «Transactional email: All» e «Account: Read» (questa via non è stata provata).',
      inizia: 'xkeysib-',
      note: ['Si vede una volta sola.'],
      pagina: 'https://developers.brevo.com/docs/api-key-authentication',
    }),
  },
  { chiave: 'EMAIL_MITTENTE', nome: 'Mittente email', sezione: 'Email (Brevo)' },
  { chiave: 'EMAIL_BCC_AMMINISTRAZIONE', nome: 'Copia all’amministrazione', sezione: 'Email (Brevo)' },
  {
    chiave: 'TELEGRAM_BOT_TOKEN',
    nome: 'Token del bot Telegram',
    sezione: 'Telegram',
    formato: { rifiuta: [E_STRIPE_PUBBLICA, E_STRIPE_API, E_STRIPE_WEBHOOK, E_BREVO], richiede: [TELEGRAM, 'Il token del bot è un numero, due punti e una serie di lettere.'] },
    guida: () => ({
      dove: 'In Telegram: @BotFather > /newbot, oppure /token (genera un token nuovo).',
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
      dove: 'La chat che riceve gli avvisi.',
      tipo: 'Un numero oppure @nome.',
      note: ['Di solito è già impostata: non cambiarla.'],
      pagina: 'https://core.telegram.org/bots/features',
    }),
  },
  {
    chiave: 'PROFORME_FLUSSO_ATTIVO',
    nome: 'Proforme dal portale',
    sezione: 'Interruttori',
    guida: () => ({ dove: '«Crea proforma» e «Inviapf» fanno comparire la proforma da approvare.', note: ['Il flusso n8n deve essere spento.'] }),
  },
  {
    chiave: 'FATTURE_SCANNER_ATTIVO',
    nome: 'Numero alle fatture da ClickUp',
    sezione: 'Interruttori',
    guida: () => ({ dove: 'Quando in ClickUp clicchi ft-inviata, il servizio assegna il numero dopo 5-10 minuti.' }),
  },
];

const PER_CHIAVE = new Map(IN_VISTA.map((v, posizione) => [v.chiave, { ...v, posizione }]));

/** Il nome con cui la voce si vede nel portale (#210); per le voci di «Avanzate» resta la chiave. */
export const nomeVoce = (chiave: string): string => PER_CHIAVE.get(chiave)?.nome ?? chiave;

/** Nel testo di una sezione della pagina mette al posto di ogni @CHIAVE@ il nome della voce. */
export const conNomi = (js: string): string => js.replace(/@([A-Z][A-Z0-9_]*)@/g, (_, chiave: string) => nomeVoce(chiave));

export const ERRORE_EMAIL_NON_CONFIGURATA = `Brevo non è configurato («${nomeVoce('BREVO_API_KEY')}» in Impostazioni > Variabili): l’email non si può inviare.`;
export const ERRORE_MITTENTE_MANCANTE = `Manca «${nomeVoce('EMAIL_MITTENTE')}» in Impostazioni > Variabili: l’email non si può inviare.`;

/** Ciò che la pagina riceve per una voce in vista; vuoto per le altre. */
export function presentazione(chiave: string, urlPubblico: string | undefined): Record<string, unknown> {
  const v = PER_CHIAVE.get(chiave);
  if (!v) return {};
  return { nome: v.nome, sezione: v.sezione, posizione: v.posizione, ...(v.formato ? { formato: v.formato } : {}), ...(v.guida ? { guida: v.guida(urlPubblico) } : {}) };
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

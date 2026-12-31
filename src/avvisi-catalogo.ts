// Catalogo degli avvisi del servizio (#101, #102): per ogni codice di anomalia la gravità, il titolo e, per i critici, la soluzione da applicare.
// Un codice che non è nel catalogo è un "errore" (mai ignorato, mai critico): serve solo un nome più parlante. I critici sono gli unici che vanno anche
// su Telegram, con i passi e il comando completo da lanciare; tutti gli altri si leggono solo nel portale (Gestione > Avvisi).
// Fanno eccezione le proforme da approvare (#103) e i promemoria di incasso e SDI (#203, messaggio unico di src/promemoria-fatturazione.ts).
// Nessun valore né dato personale qui dentro: i comandi contengono solo percorsi del repo e nomi di script (scripts/rilascio/). I valori dei segreti non compaiono mai.
import { dettagliAnonimi } from './anonimizza.js';
import { nomeVoce } from './variabili-guida.js';

export type Gravita = 'critico' | 'errore' | 'normale';
export const GRAVITA: readonly Gravita[] = ['critico', 'errore', 'normale'];
export const ETICHETTA_GRAVITA: Record<Gravita, string> = { critico: 'Critico', errore: 'Errore', normale: 'Normale' };

/** Cartella del repo sul Mac di Elia: i comandi partono sempre da qui (cd assoluto). */
export const REPO = '/Users/elia/offline/REPO-locali/fatturazione-core';
const DA_REPO = (comando: string) => `cd ${REPO} && ${comando}`;

export interface Soluzione {
  /** Dove si lavora: sul Mac (terminale), sul VPS o dal portale. */
  dove: 'Mac' | 'VPS' | 'portale';
  passi: string[];
  /** Comando intero da copiare e incollare: parte da `cd <repo assoluto> && scripts/rilascio/<script esistente> ...`. */
  comando?: string;
  /** Comando già compilato con i numeri dell'avviso (ricavati dal suo testo, che il codice stesso ha scritto); se non si riesce vale `comando`. */
  comandoDa?: (testo: string) => string | undefined;
}
export interface VoceCatalogo {
  gravita: Gravita;
  titolo: string;
  /** Titolo compilato con i dettagli dell'avviso (letti dal suo testo); se non si riesce vale `titolo`. */
  titoloDa?: (testo: string) => string | undefined;
  soluzione?: Soluzione;
  /**
   * Eccezione voluta (#103): un avviso non critico che va anche su Telegram, con un messaggio suo (breve, senza soluzione). `testo` riceve i dettagli
   * già ripuliti e non deve mai citare nomi, importi o id di clienti. Gli avvisi critici restano gli unici che portano la soluzione completa.
   */
  telegram?: { testo: (dettagli: Record<string, string | number | boolean | null>) => string };
}

/** Messaggio Telegram delle proforme da approvare (#77, #103): solo il numero e il percorso del portale. */
export const messaggioProforme = (d: Record<string, string | number | boolean | null>): string => {
  const n = Number(d.numero) || 0;
  const nuove = Number(d.nuove) || 0;
  const quante = n === 1 ? '1 proforma in attesa' : `${n} proforme in attesa`;
  return `Gestione proforme: ${quante}${nuove > 0 ? ` (${nuove} ${nuove === 1 ? 'nuova' : 'nuove'})` : ''}.\nApri il portale: voce Gestione proforme (#/proforme).`;
};

/** contatore: il testo dice "contatore 2026|fattura = 5 < massimo trovato 9" (src/blocco.ts): anno, tipo e massimo vanno al riallineamento. */
const RIALLINEA = /contatore (20\d{2})\|(fattura|proforma|nota_credito) = \d{1,7} < massimo trovato (\d{1,6})(?!\d)/;
const riallineaDa = (testo: string): string | undefined => {
  const m = RIALLINEA.exec(testo);
  return m ? DA_REPO(`scripts/rilascio/riallinea.sh ${m[1]} ${m[2]} ${m[3]}`) : undefined;
};

/** blocco_campi_numerazione: il testo finisce con "campi: <ruoli>; lista: <nome letto da ClickUp>" (src/blocco.ts). */
const titoloCampi = (testo: string): string | undefined => {
  const m = /campi: ([^;]+); lista: (.+)$/.exec(testo);
  return m ? `Servizio fermo: in ClickUp ${m[1]!.includes(',') ? 'mancano i campi' : 'manca il campo'} «${m[1]}» nella lista «${m[2]}»` : undefined;
};
const ESPLORA = 'source ~/.nvm/nvm.sh && nvm use 24 >/dev/null && node scripts/clickup/esplora-struttura.ts --uscita /Users/elia/clickup-struttura';
/** Invio a GitHub nel formato del CLAUDE.md: è testo per Elia, il servizio non lo esegue. */
const INVIA =
  'B=$(git branch --show-current); echo "commit da inviare:"; git log --oneline @{u}..HEAD; S=$(git diff --name-only @{u}..HEAD | grep -ciE \'\\.env|secret|\\.key|\\.pem|credential|token\'); if [ "$S" = 0 ]; then git push origin "$B"; else echo "STOP: file sensibili, non pusho"; fi';

export const CATALOGO: Readonly<Record<string, VoceCatalogo>> = {
  // ---------------------------------------------------------------- critici (anche su Telegram, con la soluzione)
  contatore: {
    gravita: 'critico',
    titolo: 'Contatore dei numeri indietro rispetto ai documenti già usati: il servizio è bloccato',
    soluzione: {
      dove: 'Mac',
      passi: [
        'Il servizio resta bloccato e non emette numeri finché il contatore non è riallineato: nessun numero viene consumato.',
        'Il dettaglio dell’avviso dice anno, tipo e il massimo numero trovato (nel DB o scritto a mano in ClickUp). Controlla che coincida con il cassetto fiscale.',
        `Il riallineamento porta il contatore al massimo trovato (può solo salire) e chiede di scrivere SI. Se il comando qui sotto non è già compilato, sostituisci anno, tipo e massimo trovato: ${DA_REPO('scripts/rilascio/riallinea.sh <anno> <fattura|proforma> <massimo trovato>')}`,
        `Entro un minuto il servizio ripete il controllo e si sblocca da solo. Per vedere lo stato: ${DA_REPO('scripts/rilascio/verifica.sh')}`,
      ],
      comando: DA_REPO('scripts/rilascio/verifica.sh'),
      comandoDa: riallineaDa,
    },
  },
  blocco_campi_numerazione: {
    gravita: 'critico',
    titolo: 'Servizio fermo: in ClickUp mancano campi della numerazione',
    titoloDa: titoloCampi,
    soluzione: {
      dove: 'Mac',
      passi: [
        'Nessun numero viene emesso né consumato. Il portale resta raggiungibile, con la riga «Numerazione ferma» in cima: si risolve da ClickUp e, se serve, dal Mac.',
        'In ClickUp apri la lista indicata nel dettaglio. Se il campo esiste ancora ma è stato tolto dalla lista, rimetti quello stesso campo (non crearne uno nuovo): il servizio si sblocca da solo in pochi minuti e non serve altro.',
        'Se è stato cancellato, ripristinalo se ClickUp lo consente: l’id resta e il servizio si sblocca da solo. Se devi ricrearlo, l’id cambia: servono anche i passi seguenti.',
        `Leggi il nuovo id (sola lettura, chiede il token ClickUp nascosto): ${DA_REPO(ESPLORA)}`,
        'Scrivi il nuovo id in k8s/app.yaml nella variabile del campo: Chiave documento = CLICKUP_CAMPO_CHIAVE_ID, Anno = CLICKUP_CAMPO_ANNO_ID, nr-fattura = CLICKUP_CAMPO_NUMERO_FATTURA_ID, nr-proforma = CLICKUP_CAMPO_NUMERO_PROFORMA_ID, fattura = CLICKUP_CAMPO_FLAG_FATTURA_ID, pro-forma = CLICKUP_CAMPO_FLAG_PROFORMA_ID.',
        `Registra la modifica: ${DA_REPO('git add k8s/app.yaml && git commit -m "Id di un campo ClickUp aggiornato" -- k8s/app.yaml')}`,
        `Invia a GitHub (se trova file sensibili si ferma): ${DA_REPO(INVIA)}`,
        `Applica e riavvia: ${DA_REPO('scripts/rilascio/correggi-config.sh')}. Se si ferma perché l’immagine è diversa da quella in esecuzione, non forzare e incolla l’output.`,
        `Controlla (sola lettura): ${DA_REPO('scripts/rilascio/verifica.sh')}`,
      ],
      comando: DA_REPO('scripts/rilascio/verifica.sh'),
    },
  },
  avvio_bloccato: {
    gravita: 'critico',
    titolo: 'Avvio bloccato: il controllo dei contatori non è riuscito (DB o ClickUp non raggiungibili)',
    soluzione: {
      dove: 'Mac',
      passi: [
        'Il servizio resta bloccato (nessun numero emesso) e ritenta il controllo ogni minuto.',
        'Guarda lo stato del pod, l’esito di readyz e gli ultimi errori con il comando qui sotto (sola lettura).',
        'Se l’errore riguarda il DB, controlla che services-postgres sia attivo; se riguarda ClickUp, controlla che ClickUp risponda e che il token sia valido.',
        'Se manca o è sbagliata la Chiave API ClickUp: nel portale, Impostazioni > Variabili, «Chiave API ClickUp». Il portale resta raggiungibile anche a numerazione ferma; la chiave si prova prima di salvarla e il servizio si riavvia da solo.',
        `Se l’errore è di configurazione, riapplicala e riavvia il servizio: ${DA_REPO('scripts/rilascio/correggi-config.sh')}`,
        'Appena il controllo passa il servizio si sblocca da solo.',
      ],
      comando: DA_REPO('scripts/rilascio/verifica.sh'),
    },
  },
  pagamenti_migrazione_006_mancante: {
    gravita: 'critico',
    titolo: 'Migrazione 006 mancante: gli eventi Stripe e GoCardless restano da elaborare',
    soluzione: {
      dove: 'Mac',
      passi: [
        'Finché manca la migrazione 006 gli eventi Stripe e GoCardless non vengono elaborati: restano in coda e si riprovano da soli, nessun incasso va perso.',
        `Controlla che ci sia un backup recente (sola lettura): ${DA_REPO('scripts/rilascio/log-backup.sh')}`,
        `Applica la 006 (Job di migrazione, una sola transazione); deve finire con ESITO: OK 006_impostazioni_business_pagata.sql: ${DA_REPO('scripts/rilascio/migra.sh 006_impostazioni_business_pagata.sql')}`,
        `Verifica in sola lettura; deve finire con ESITO: OK verifica 006: ${DA_REPO('scripts/rilascio/verifica-006.sh')}`,
        'Gli eventi in coda si riprendono entro 5 minuti.',
      ],
      comando: DA_REPO('scripts/rilascio/migra.sh 006_impostazioni_business_pagata.sql'),
    },
  },
  variabili_ripiego: {
    gravita: 'critico',
    titolo: 'Variabili del portale non caricate: il servizio è partito solo con i valori dell’ambiente',
    soluzione: {
      dove: 'portale',
      passi: [
        'I valori salvati dal portale non si caricano insieme: il servizio usa solo quelli dell’ambiente (Secret e ConfigMap). Il dettaglio dell’avviso dice il motivo (solo nomi di variabili, mai valori).',
        'Apri Impostazioni > Variabili: le voci con origine "portale" sono quelle salvate. Correggi il valore sbagliato oppure usa «Ripristina» per tornare al valore dell’ambiente.',
        'Dopo ogni salvataggio il servizio si riavvia da solo e rilegge le Variabili.',
        'Controlla lo stato dal Mac con il comando qui sotto (sola lettura): l’avviso non deve più comparire.',
      ],
      comando: DA_REPO('scripts/rilascio/verifica.sh'),
    },
  },
  chiave_kid_mancante: {
    gravita: 'critico',
    titolo: 'Chiave principale di cifratura mancante: alcuni valori cifrati nel DB non si possono leggere',
    soluzione: {
      dove: 'Mac',
      passi: [
        'Nel DB ci sono valori cifrati con una chiave (il kid nel dettaglio dell’avviso) che non è nel file delle chiavi del servizio: finché manca, quei valori non si decifrano e non vengono toccati. Nessun dato è perso se la chiave torna.',
        'Non togliere altre chiavi dal file e non attivare altri kid finché non è risolto.',
        `Controlla la copia di riserva cifrata (chiede la passphrase, non mostra la chiave): ${DA_REPO('scripts/vps/chiave-riserva.sh verifica')}`,
        `Se il Secret del VPS ha perso la chiave, ricrealo dalla copia di riserva (guida docs/sicurezza/chiave-principale.md, sezione Ripristino): ${DA_REPO('scripts/vps/chiave-riserva.sh ripristina')}`,
        'Poi riavvia il servizio (kubectl -n platform rollout restart deployment/fatturazione-core); l’avviso deve sparire.',
      ],
      comando: DA_REPO('scripts/vps/chiave-riserva.sh verifica'),
    },
  },

  export_in_ritardo: {
    gravita: 'critico',
    titolo: 'Archivio su B2 fermo da oltre 24 ore: il registro o gli accessi non vengono copiati',
    soluzione: {
      dove: 'Mac',
      passi: [
        'Il servizio funziona e nel database non si cancella nulla che non sia già copiato. Gli accessi però restano in Keycloak solo 30 giorni: va risolto entro quel termine.',
        'Nel portale apri Impostazioni > Variabili e premi «Verifica»: le righe «Archivio B2» ed «Eventi Keycloak» dicono cosa non funziona. Il codice preciso è negli avvisi «Archivio su B2» (Gestione > Avvisi).',
        `Guarda a che punto è ogni copia (sola lettura): ${DA_REPO('scripts/rilascio/verifica-011.sh')}`,
        `Se l’avviso parla di database ripristinato non riattivare nulla a mano: segui "Dopo un ripristino del database" in ${REPO}/docs/migrazione-011.md.`,
        'Risolta la causa, la copia riparte da sola entro 5 minuti da dove si era fermata.',
      ],
      comando: DA_REPO('scripts/rilascio/verifica-011.sh'),
    },
  },

  // ---------------------------------------------------------------- errori (solo nel portale)
  export_config_incompleta: { gravita: 'errore', titolo: 'Archivio su B2 spento: le variabili sono impostate solo in parte o non sono valide (Impostazioni > Variabili, gruppo "Archivio su B2")' },
  export_fallito: { gravita: 'errore', titolo: 'Archivio su B2: copia del registro non riuscita, si riprova da sola' },
  export_keycloak_rifiutato: { gravita: 'errore', titolo: 'Archivio su B2: Keycloak rifiuta la lettura degli eventi; controllare lo scope kc-admin-api e il ruolo view-events del client di sola lettura' },
  export_registro_bloccato: { gravita: 'errore', titolo: 'Archivio su B2: righe del registro non copiate da oltre 24 ore, c’è probabilmente una transazione rimasta aperta nel Postgres (anche di un altro database)' },
  export_database_ripristinato: { gravita: 'errore', titolo: 'Archivio su B2 fermo: il database sembra ripristinato da un backup (B2 è più avanti); seguire docs/migrazione-011.md, "Dopo un ripristino"' },
  variabili_db_non_lette: { gravita: 'errore', titolo: 'Variabili del portale non lette dal DB: il servizio è partito con i valori dell’ambiente' },
  variabili_scartate: { gravita: 'errore', titolo: 'Valori delle Variabili del portale scartati perché non utilizzabili: vale l’ambiente' },
  rotazione_chiave_errore: { gravita: 'errore', titolo: 'Ri-cifratura della chiave principale non completata: alcuni valori non sono stati convertiti; riprovare dal portale (Impostazioni > Sicurezza)' },
  riconciliazione: { gravita: 'errore', titolo: 'La riconciliazione notturna ha trovato differenze da guardare' },
  fonte_senza_elaboratore: { gravita: 'errore', titolo: 'Evento ricevuto da una fonte non attiva: resta in coda' },
  stripe_incasso_su_documento_annullato: { gravita: 'errore', titolo: 'Incasso Stripe su un documento annullato: da guardare a mano' },
  stripe_correzione_da_fare: { gravita: 'errore', titolo: 'Stripe: rimborso o contestazione, valutare una nota di credito' },
  stripe_business_non_attivo: { gravita: 'errore', titolo: 'Stripe: attività sconosciuta o archiviata, l’evento resta in coda' },
  stripe_totale_non_calcolabile: { gravita: 'errore', titolo: 'Stripe: importi non validi, nessun documento emesso' },
  stripe_evento_senza_account: { gravita: 'errore', titolo: 'Stripe: evento senza account, la destinazione va creata a livello di organizzazione' },
  stripe_account_sconosciuto: { gravita: 'errore', titolo: `Stripe: account non presente nella voce «${nomeVoce('STRIPE_BUSINESS_PER_ACCOUNT')}» (Impostazioni > Variabili)` },
  stripe_valuta_non_eur: { gravita: 'errore', titolo: 'Stripe: valuta diversa dall’euro, nessun documento emesso' },
  stripe_iva_presente: { gravita: 'errore', titolo: 'Stripe: IVA presente, ma il regime è forfettario' },
  stripe_pagato_diverso_dal_totale: { gravita: 'errore', titolo: 'Stripe: importo pagato diverso dal totale della fattura' },
  stripe_business_ambiguo: { gravita: 'errore', titolo: 'Stripe: una fattura riguarda più attività' },
  stripe_business_mancante: { gravita: 'errore', titolo: 'Stripe: attività non indicata, nessun documento emesso' },
  stripe_righe_diverse_dal_totale: { gravita: 'errore', titolo: 'Stripe: la somma delle righe non coincide con il totale' },
  stripe_charge_mancante: { gravita: 'errore', titolo: 'Stripe: pagamento senza addebito, nessun documento emesso' },
  gc_correzione_da_fare: { gravita: 'errore', titolo: 'GoCardless: rimborso o storno, valutare una nota di credito' },
  gc_stato_incoerente: { gravita: 'errore', titolo: 'GoCardless: stato del pagamento incoerente con l’evento' },
  gc_evento_senza_pagamento: { gravita: 'errore', titolo: 'GoCardless: evento senza pagamento collegato' },
  gc_valuta_non_eur: { gravita: 'errore', titolo: 'GoCardless: valuta diversa dall’euro, nessun documento emesso' },
  gc_business_mancante: { gravita: 'errore', titolo: 'GoCardless: attività non indicata, nessun documento emesso' },
  gc_business_non_attivo: { gravita: 'errore', titolo: 'GoCardless: attività sconosciuta o archiviata, l’evento resta in coda' },
  gc_totale_non_calcolabile: { gravita: 'errore', titolo: 'GoCardless: importo non valido, nessun documento emesso' },
  gc_incasso_su_documento_annullato: { gravita: 'errore', titolo: 'Incasso GoCardless su un documento annullato: da guardare a mano' },
  // Controllo giornaliero dei pagamenti incassati senza fattura (src/controllo-pagamenti.ts): solo nel portale, anche con la soluzione.
  stripe_pagamenti_senza_fattura: {
    gravita: 'errore',
    titolo: 'Stripe: pagamenti incassati senza fattura',
    soluzione: {
      dove: 'portale',
      passi: [
        'Cerca ogni pagamento nel pannello Stripe dell’account di quell’attività, con l’id scritto nel dettaglio.',
        'Prima di tutto controlla che la fattura non sia già stata fatta in altro modo (Fatturazione e ClickUp): rimandare l’evento ne creerebbe una seconda.',
        'Se la fattura manca, nel pannello Stripe apri l’evento (id che inizia con evt_) e rimandalo alla destinazione del portale, entro 15 giorni. La fattura nasce con la data di oggi.',
        'Se accanto all’id c’è «già ricevuto», rimandarlo non serve: il motivo è in un altro avviso o il caso va segnalato.',
      ],
    },
  },
  gc_pagamenti_senza_fattura: {
    gravita: 'errore',
    titolo: 'GoCardless: pagamenti incassati senza fattura',
    soluzione: {
      dove: 'portale',
      passi: [
        'Cerca ogni pagamento nel pannello GoCardless con l’id scritto nel dettaglio.',
        'Prima di tutto controlla che la fattura non sia già stata fatta in altro modo (Fatturazione e ClickUp).',
        'Se la fattura manca, in Developers cerca il webhook che contiene l’evento (id che inizia con EV) e rimandalo: un evento già ricevuto non crea doppioni. Se non c’è un webhook da rimandare, va fatta a mano.',
        'Se accanto all’id c’è «già ricevuto», rimandarlo non serve: il motivo è in un altro avviso o il caso va segnalato.',
      ],
    },
  },
  controllo_pagamenti_permesso: {
    gravita: 'errore',
    titolo: 'Controllo dei pagamenti senza fattura non eseguito: la chiave API non ha il permesso di lettura',
    soluzione: {
      dove: 'portale',
      passi: [
        'Il dettaglio dice il servizio e il permesso che manca.',
        'Nel pannello di quel servizio modifica i permessi della chiave e aggiungi la sola lettura indicata (per Stripe: Events). Se serve una chiave nuova, inseriscila in Impostazioni > Variabili.',
        'Il controllo riprova il giorno dopo.',
      ],
    },
  },
  controllo_pagamenti_non_riuscito: {
    gravita: 'errore',
    titolo: 'Controllo dei pagamenti senza fattura non riuscito da almeno due giorni: non è possibile dire se manca qualche fattura',
    soluzione: {
      dove: 'portale',
      passi: [
        'Apri Impostazioni > Variabili e premi «Verifica» per il servizio indicato nel dettaglio.',
        'Nel frattempo confronta a mano gli ultimi incassi nel pannello del servizio con Fatturazione.',
      ],
    },
  },
  proforme_campi_non_affidabili: { gravita: 'errore', titolo: 'Proforme: la lista dei progetti non ha i campi attesi (o sono ambigui): la lista non si legge' },
  proforme_liste_variabile_obsoleta: { gravita: 'normale', titolo: 'PROFORME_LISTE non è più usata: le liste dei progetti si scelgono in Impostazioni > Proforme (togliere la variabile dall’ambiente)' },
  proforme_lista_rifiutata: { gravita: 'errore', titolo: 'Proforme: ClickUp ha rifiutato la lista dei progetti (id da controllare in Impostazioni > Proforme)' },
  proforma_anteprima_bloccata: { gravita: 'errore', titolo: 'Proforma: anteprima non generata per dati mancanti nel progetto (Firmato per, valorepf) o nella scheda cliente' },
  proforma_approvazione_bloccata: { gravita: 'errore', titolo: 'Proforma: approvazione bloccata, mancano campi collegati (progetto-rif, cliente-rif, rel-ft-pf) o dati nel progetto o nella scheda cliente; nessun numero consumato' },
  proforma_migrazione_007_mancante: { gravita: 'errore', titolo: 'Migrazione 007 mancante: le proforme non si possono approvare (nessun numero consumato)' },
  proforma_pdf_non_generato: { gravita: 'errore', titolo: 'Proforma: il PDF non si genera (Gotenberg non risponde o rifiuta), il numero resta riservato: si riprende con lo stesso numero' },
  proforma_email_non_inviata: { gravita: 'errore', titolo: 'Proforma: approvata ma l’email al cliente non risulta partita (email del cliente mancante, Brevo che rifiuta) o l’esito è incerto (Brevo non ha risposto: controllare prima su Brevo). Si rimanda con «Riprova email» in Gestione proforme' },
  proforma_email_stato_non_aggiornato: { gravita: 'errore', titolo: 'Proforma: l’email è partita ma la task in ClickUp non è passata a "pf inviata": non rimandarla, cambiare lo stato a mano in ClickUp' },
  proforma_stato_pf_inviata_mancante: { gravita: 'errore', titolo: 'Proforma: nella lista "proforme e fatture" manca lo stato "pf inviata": aggiungerlo in ClickUp' },
  fattura_copia_non_inviata: { gravita: 'errore', titolo: 'Fattura: la copia di cortesia non è stata inviata (email del cliente mancante, cliente non collegato, campo invio-copia mancante, Brevo che rifiuta) o l’esito è incerto (Brevo non ha risposto: controllare il registro dei transazionali su Brevo prima di riprovare); invio-copia non segnato' },
  fattura_copia_flag_non_scritto: { gravita: 'errore', titolo: 'Fattura: la copia di cortesia è stata inviata ma invio-copia non è stato segnato sulla task in ClickUp: non rimandarla, riprovare "Invia copia di cortesia" (scrive solo il segno) o segnarlo a mano in ClickUp' },
  proforma_annullo_clickup_non_aggiornato: { gravita: 'errore', titolo: 'Proforma annullata nel servizio ma ClickUp non aggiornato del tutto (stato "annullata" mancante nella lista, ClickUp che non risponde, task o campo pf-creata non trovati): il numero non torna libero; sistemare in ClickUp e premere "Riprova ClickUp" nel dettaglio della proforma' },
  fattura_controllo_clickup_fallito: { gravita: 'errore', titolo: 'Fattura non emessa: i numeri di fattura in ClickUp non si leggono; nessun numero consumato' },
  fattura_numero_non_verificato: { gravita: 'errore', titolo: 'Pagamento senza fattura: controllo dei numeri in ClickUp non superato; l’evento resta in coda e si riprova solo per 30 giorni: va recuperato entro quel termine' },
  fattura_gia_nella_task: { gravita: 'errore', titolo: 'Fattura non emessa: la task della proforma ha già un numero di fattura' },
  fattura_scanner_bloccata: { gravita: 'errore', titolo: 'Fattura: una task con la casella fattura vera non ha ricevuto il numero (il codice dice perché: importo diverso, numero già scritto, data fuori ordine, campi mancanti, proforma non trovata); nessun numero consumato. Se l’errore non riguarda d-fattura, le fatture con data successiva aspettano fino a 24 ore: poi a questa va cambiata d-fattura' },
  fatture_scanner_campi_non_affidabili: { gravita: 'errore', titolo: 'Fatture: la lista "proforme e fatture" non ha i campi fattura e nr-fattura (o sono doppi o di tipo diverso): lo scanner non legge la lista' },
  fattura_migrazione_007_mancante: { gravita: 'errore', titolo: 'Migrazione 007 mancante: le fatture non ricevono il numero dal servizio (nessun numero consumato)' },
  documento_tipo_doc_non_scritto: { gravita: 'normale', titolo: 'ClickUp: la lista "proforme e fatture" non ha il campo tipo-doc (o la voce proforma / fattura): la task è stata creata o aggiornata senza' },
  nota_credito_migrazione_010_mancante: { gravita: 'errore', titolo: 'Migrazione 010 mancante: le note di credito non si possono emettere (nessun numero consumato); applicarla col Job (docs/migrazione-010.md)' },
  nota_credito_bloccata: { gravita: 'errore', titolo: 'Nota di credito non emessa: nella lista "proforme e fatture" mancano o sono doppi alcuni campi (tipo-doc, nr-nota, t-nota, d-nota, nota-fatt, cliente-rif) o la voce nota-credito di tipo-doc; nessun numero consumato' },
  fattura_pagata_senza_data_incasso: { gravita: 'errore', titolo: 'Fattura: la task è segnata pagata ma la data di incasso è vuota, quindi nel DB la fattura non risulta pagata: compilare d-incasso in ClickUp' },
  migrazione_012_mancante: { gravita: 'errore', titolo: 'Migrazione 012 mancante: l’attività dei documenti non si aggiorna nel database da ClickUp (a schermo si vede comunque); applicarla col Job (docs/migrazione-012.md)' },
  documento_diverso_in_clickup: { gravita: 'errore', titolo: 'ClickUp: il numero di un documento non coincide con quello registrato; nel database non è stato cambiato nulla' },
  allineamento_frenato: { gravita: 'errore', titolo: 'ClickUp: la lettura trova molte meno task del solito; documenti non aggiornati finché non tornano' },
  allineamento_fallito: { gravita: 'errore', titolo: 'ClickUp: l’aggiornamento dei documenti non riesce da più tentativi; in Fatturazione lo stato risulta "Non verificato"' },
  clickup_documenti_da_sistemare: { gravita: 'normale', titolo: 'ClickUp: ci sono documenti da sistemare (elenco in Fatturazione)' },
  documento_business_sconosciuto: { gravita: 'errore', titolo: 'Documento rifiutato: l’attività inviata non è tra quelle registrate; nessun numero consumato' },
  clickup_task_doppie: { gravita: 'errore', titolo: 'ClickUp: più task con la stessa chiave documento' },
  clickup_documento_rifiutato: { gravita: 'errore', titolo: 'ClickUp ha rifiutato la task del documento: lista o campi da controllare' },
  clickup_campi_numerazione_mancanti: { gravita: 'errore', titolo: 'Campi della numerazione non trovati in ClickUp: documento non scritto' },
  clickup_campo_configurato_mancante: { gravita: 'errore', titolo: 'Un campo configurato non esiste più nella lista di ClickUp' },
  clickup_stato_completato_mancante: { gravita: 'errore', titolo: 'ClickUp: la lista dei documenti non ha lo stato "complete" (o "completato"): la fattura già incassata è stata creata senza stato, da completare a mano' },
  clickup_campo_business_mancante: { gravita: 'errore', titolo: 'ClickUp: la lista non ha il campo Business' },
  clickup_business_voce_mancante: { gravita: 'errore', titolo: 'ClickUp: manca la voce del campo Business per l’attività' },
  pagamento_cliente_non_collegato: { gravita: 'errore', titolo: 'Pagamento Stripe o GoCardless senza scheda cliente collegata (non trovata in modo sicuro o non creabile): da collegare a mano in ClickUp' },
  documento_cliente_non_collegato: { gravita: 'errore', titolo: 'Documento senza collegamento alla scheda cliente: da collegare a mano in ClickUp' },
  documento_task_minima: { gravita: 'errore', titolo: 'Documento creato in ClickUp senza cliente né righe: da completare a mano' },
  accesso_mfa_mancante: { gravita: 'errore', titolo: 'Accesso rifiutato: verifica in due passaggi (MFA) mancante' },
  accesso_ruolo_mancante: { gravita: 'errore', titolo: 'Accesso rifiutato: ruolo o attività mancante' },
  accesso_tentativi_ripetuti: { gravita: 'errore', titolo: 'Troppi accessi rifiutati: rete bloccata per 15 minuti' },

  // ---------------------------------------------------------------- normali (solo nel portale)
  export_non_configurato: { gravita: 'normale', titolo: 'Archivio su B2 spento: le variabili del gruppo "Archivio su B2" non sono impostate' },
  export_senza_011: { gravita: 'normale', titolo: 'Archivio su B2 spento: la migrazione 011 non è applicata (docs/migrazione-011.md)' },
  export_accessi_non_configurati: { gravita: 'normale', titolo: `Archivio su B2: si copia solo il registro; gli accessi non si esportano finché non sono impostate le voci «${nomeVoce('KEYCLOAK_EVENTI_URL')}» e «${nomeVoce('KEYCLOAK_EVENTI_SECRET')}» (e KEYCLOAK_ISSUER sul server)` },
  export_eventi_in_ritardo: { gravita: 'normale', titolo: 'Archivio su B2: copiati eventi di accesso arrivati in Keycloak oltre il margine di un’ora (nei file sono possibili doppioni)' },
  stripe_incasso_su_fattura_gia_pagata: { gravita: 'normale', titolo: 'Incasso Stripe su una fattura già pagata: registrato, stato invariato' },
  gc_incasso_su_fattura_gia_pagata: { gravita: 'normale', titolo: 'Incasso GoCardless su una fattura già pagata: registrato, stato invariato' },
  stripe_evento_account_collegato: { gravita: 'normale', titolo: 'Evento Stripe di un account collegato: ignorato' },
  clickup_task_dal_servizio: { gravita: 'normale', titolo: 'Task creata dal servizio senza conferma del flusso n8n: controllare l’invio della proforma' },
  rotazione_chiave_finita: { gravita: 'normale', titolo: 'Ri-cifratura della chiave principale completata' },
  accesso_login_owner: { gravita: 'normale', titolo: 'Accesso come owner' },
  promemoria_incasso_10: { gravita: 'normale', titolo: 'Da incassare da 10 giorni' },
  promemoria_incasso_20: { gravita: 'normale', titolo: 'Da incassare da 20 giorni' },
  promemoria_sdi_10: { gravita: 'normale', titolo: 'Da inviare allo SDI' },
  proforme_da_approvare: { gravita: 'normale', titolo: 'Gestione proforme', telegram: { testo: messaggioProforme } },
};

const RE_CODICE = /^[a-z0-9_]{1,80}$/;
/** Il codice come si salva (la tabella accetta solo minuscole, cifre e trattino basso). */
export const codiceValido = (codice: string): string => (RE_CODICE.test(codice) ? codice : 'codice_non_valido');

/** Voce del catalogo; un codice sconosciuto è un errore con il codice stesso come titolo. */
export function voceDi(codice: string): VoceCatalogo & { noto: boolean } {
  const v = Object.hasOwn(CATALOGO, codice) ? CATALOGO[codice] : undefined;
  return v ? { ...v, noto: true } : { gravita: 'errore', titolo: codice, noto: false };
}

export const MAX_TESTO = 1000;
/** Testo dell'avviso: titolo del catalogo e dettagli già ripuliti (chiave: valore). Mai valori grezzi: passa sempre da dettagliAnonimi. */
export function testoAvviso(codice: string, dettagli: Record<string, unknown>): string {
  const righe = Object.entries(dettagliAnonimi(dettagli))
    .filter(([, v]) => v !== null && v !== '')
    .map(([k, v]) => `${k}: ${v}`);
  const titolo = voceDi(codice).titolo;
  return (righe.length ? `${titolo}. ${righe.join('; ')}` : titolo).slice(0, MAX_TESTO);
}

/** Il titolo da mostrare per un avviso con questo testo (portale e Telegram). */
export function titoloDi(codice: string, testo = ''): string {
  const v = voceDi(codice);
  return v.titoloDa?.(testo) ?? v.titolo;
}

/** Soluzione come la vede il portale: i passi e il comando (compilato dal testo dell'avviso, se il catalogo sa farlo). */
export function soluzioneDi(codice: string, testo = ''): { dove: Soluzione['dove']; passi: string[]; comando?: string } | undefined {
  const s = voceDi(codice).soluzione;
  if (!s) return undefined;
  const comando = s.comandoDa?.(testo) ?? s.comando;
  return { dove: s.dove, passi: [...s.passi], ...(comando ? { comando } : {}) };
}

/** Telegram: sotto questa lunghezza (il limite del servizio è 4096). */
export const MAX_TELEGRAM = 3500;
/**
 * Messaggio Telegram di un avviso critico, testo semplice: prima riga gravità e titolo, poi i passi, poi il comando, in fondo il dettaglio (già ripulito).
 * Se supera il limite si accorcia il dettaglio, mai il comando. Senza soluzione (non succede per i critici del catalogo) resta titolo e dettaglio.
 */
export function messaggioTelegram(codice: string, dettagli: Record<string, unknown>): string {
  const v = voceDi(codice);
  if (v.telegram) return v.telegram.testo(dettagliAnonimi(dettagli)).slice(0, MAX_TELEGRAM);
  const testo = testoAvviso(codice, dettagli);
  const sol = soluzioneDi(codice, testo);
  const righeDett = Object.entries(dettagliAnonimi(dettagli))
    .filter(([, x]) => x !== null && x !== '')
    .map(([k, x]) => `${k}: ${x}`);
  const testa = `${ETICHETTA_GRAVITA[v.gravita].toUpperCase()}: ${titoloDi(codice, testo)}`;
  const corpo: string[] = [];
  if (sol) {
    corpo.push('', `Dove: ${sol.dove}`, 'Cosa fare:', ...sol.passi.map((p, i) => `${i + 1}. ${p}`));
    if (sol.comando) corpo.push('', 'Comando (copia e incolla):', sol.comando);
  }
  corpo.push('', 'Tutti gli avvisi: portale > Gestione > Avvisi.');
  const base = [testa, ...corpo].join('\n');
  if (!righeDett.length) return base.slice(0, MAX_TELEGRAM);
  const intestazione = '\n\nDettaglio:\n';
  const spazio = Math.max(0, MAX_TELEGRAM - base.length - intestazione.length);
  const dett = righeDett.join('\n').slice(0, spazio);
  return (dett ? base + intestazione + dett : base).slice(0, MAX_TELEGRAM);
}

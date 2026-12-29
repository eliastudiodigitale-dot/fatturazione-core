# Accessibilità del portale (P9, WCAG 2.2 AA)

Rapporto breve della verifica fatta il 2026-12-03/04. Riguarda solo l'interfaccia (`src/ui/*`, `src/dashboard-ui.ts`), con priorità a Oggi e ai pannelli di espansione. Nessun dato sensibile: tutto è stato provato sul portale locale con dati demo.

## Come è stato verificato
- Banco di prova fuori dal repo (nessuna dipendenza aggiunta): playwright-core con Brave in modalità headless contro `npm run locale` su una copia con porte libere. Controlli scritti a mano nella pagina: contrasto calcolato sui colori reali (anche in sovrapposizione di sfondi), nomi accessibili, dimensione degli obiettivi con l'eccezione di spaziatura di WCAG 2.5.8, scorrimento del Tab con controllo dell'anello del fuoco e del fuoco coperto, overflow a 320 px e a 640 px (200% di zoom su 1280), prove di tastiera su menu, finestre, palette, toast, tabelle e trattative.
- Pagine e viste controllate, tema chiaro e scuro: Oggi, i sei pannelli di espansione (fatturato, coda, ticket, andamento, stati, clienti), Ticket, CRM (clienti, pipeline, da fare, duplicati), Fatturazione, Report, Impostazioni (SLA, risposte rapide, personalizza).
- Non è stato usato un lettore di schermo vero (VoiceOver, NVDA): i ruoli e le regioni live sono verificati sul DOM, non sull'annuncio sentito. Vedi i limiti.
- Test automatici nel repo: blocco "accessibilità (P9)" in `tests/dashboard.test.ts`. Controllano sul sorgente le regole (contrasti calcolati dai token CSS dei due temi e del tema automatico con sistema scuro (`@media prefers-color-scheme:dark`), dimensioni degli obiettivi, ruoli, aria-*, titolo per rotta). Non provano il comportamento nel browser.

## Cosa c'era e cosa è stato corretto
- **Salto al contenuto**: mancava. Aggiunto "Vai al contenuto" come primo elemento; sposta solo il fuoco su `main` (il router vive nell'hash, un `href` vero lo cambierebbe).
- **Titolo della pagina**: era sempre "Gestione". Ora cambia con la rotta ("Clienti · CRM · Gestione", "Da fare adesso · Oggi · Gestione") e il cambio è annunciato in una regione di stato.
- **Lingua**: `lang="it"` c'era già.
- **Fuoco**: anello visibile ovunque salvo l'arco della ciambella, dove era blu su blu: ora è `var(--ink)`. Il tooltip della ciambella da tastiera copriva il titolo del widget: ora si ancora all'intero widget (sopra, o sotto se manca posto) e non copre titolo, legenda né ciambella. Esc nasconde i tooltip (WCAG 1.4.13); sulle serie del grafico Esc nasconde solo il tooltip senza chiudere il pannello.
- **Menu (popover)**: da tastiera il fuoco non entrava nel menu e Esc non lo riportava al pulsante. Ora aria-expanded, fuoco sulla prima voce se aperto da tastiera, frecce su e giù, Home e Fine, Tab ed Esc chiudono e riportano il fuoco.
- **Finestre**: modale e palette hanno aria-modal, nome, Tab intrappolato e fuoco restituito alla chiusura; il pannello laterale ha ruolo dialog e porta il fuoco sul titolo. La palette è un combobox con `aria-activedescendant` e conteggio dei risultati. Il popup dell'OTP (#213, aggiunto dopo questa verifica, non provato in un browser né con lettore di schermo) ha ruolo dialog, fuoco nel campo, Tab intrappolato, Esc = Annulla, etichetta visibile, errori in `role="alert"`.
- **Messaggi**: il toast con `hidden` non veniva letto. Ora due regioni sempre presenti (`#annuncio` status, `#allarme` alert); il toast resta mentre il mouse o il fuoco sono sopra (WCAG 2.2.1); l'errore di pagina è `role=alert`; l'avviso con Annulla dice "Premi Z per annullare".
- **Caricamento**: aria-busy sulla pagina, testo "Caricamento in corso" per i lettori, scheletri nascosti.
- **Righe cliccabili solo col mouse** (WCAG 2.1.1): elenchi di clienti e fatture, ticket, schede cliente, duplicati e tabella "Per attività" ora hanno un pulsante o un link nella riga, raggiungibile con Tab. Le intestazioni ordinabili dei clienti erano celle cliccabili: ora pulsanti con `aria-sort`.
- **Trascinamento** (WCAG 2.5.7): i lead della pipeline si spostavano solo trascinando. Ogni carta ha ora un menu "Sposta in…" con gli stati letti da ClickUp.
- **Scorciatoie a un tasto** (WCAG 2.1.4): ora si spengono in Impostazioni > Personalizza (preferenza di questo browser); Esc e Cmd/Ctrl+K restano. Nella coda di Oggi le frecce su e giù funzionano come j e k con il fuoco dentro l'elenco.
- **Nomi accessibili**: pulsanti solo icona con nome esplicito (prima il nome dell'icona, per esempio "chiudi"), avatar decorativi accanto al nome (immagine col nome solo se da soli), pallino dell'attività decorativo (il nome è sempre scritto accanto), campi del ticket e della lista "Da fare" con etichetta, `h1` nascosto nella pagina Ticket, `aria-current` sulla voce di menu e nelle briciole, fuoco conservato quando il menu laterale si ridisegna (cambio pagina e badge ogni minuto).
- **Tabelle**: caption e `scope` ovunque (c'erano solo nei pannelli di espansione), `scope=row` e `col` nelle tabelle dei dati dei grafici.
- **Contrasti**: avatar arancione 4,38:1 portato a 5,6:1. Bordo dei campi e interruttori spenti a 1,4:1 portati a 3,5:1 (nuovo token `--ctl`). Serie dei grafici teal e arancio del tema chiaro sotto 3:1 scurite (3,5 e 3,3). Tutti i testi dei due temi, compresi gli stati ambra e rosso e i chip, risultano a 4,5:1 o più (test automatico sui token).
- **Obiettivi 24×24** (WCAG 2.5.8): riquadri "da risolvere" (20 → 24 px), "Vedi tutti", link nelle tabelle, intestazioni ordinabili, interruttori (34×20 → 40×24), caselle di selezione (15 → 18 px, 24 nella tabella della coda), pulsanti del banner. La spaziatura dei riquadri della home è stata ripresa per restare nella griglia di 1280×800.
- **Reflow a 320 px** (WCAG 1.4.10): prima 13 viste su 13 scorrevano in orizzontale (barra, intestazioni, riquadri, pannelli). Ora una colonna sotto i 560 px; le tabelle larghe scorrono dentro la loro scheda. A 640 px (zoom 200% su 1280) già non c'erano problemi.
- **Movimento ridotto**: la regola CSS c'era già; ora anche l'animazione fatta da JavaScript segue la preferenza se cambia a pagina aperta. **Contrasto forzato** (Windows): aggiunte regole di base per anello del fuoco e bordi.
- **Tooltip dei grafici hoverable** (WCAG 1.4.13): il puntatore può entrare nel tooltip e leggerlo senza che sparisca. Il tooltip ha `pointer-events` attivi solo quando è visibile; esce 300 ms dopo che il puntatore lascia sia l'elemento sia il tooltip (il timer si annulla se entra nel tooltip o in un altro elemento con tooltip). Esc, scorrimento, cambio pagina e perdita del fuoco lo chiudono subito. Provato nel browser: resta sopra il tooltip dopo 600 ms, sparisce 650 ms dopo l'uscita. Il tooltip può coprire in parte la legenda finché è aperto; si chiude con Esc o spostando il puntatore.
- **Avviso con Annulla e scorciatoie spente** (WCAG 2.1.4, 2.2.1): senza scorciatoie il pulsante non mostra `Z`, non ha `aria-keyshortcuts` né "(z)" nel titolo; l'annuncio dice "Annulla è disponibile." invece di "Premi Z per annullare." e l'avviso resta il doppio (12 s invece di 6).
- **Popover**: `aria-haspopup` e ruolo dipendono dal contenuto: `menu` solo se ci sono voci `menuitem`, altrimenti `dialog` (per esempio il popover "Aggiornato alle"). Se la barra laterale si ridisegna con un popover aperto sul selettore delle attività o sulla scheda utente, il popover resta agganciato al pulsante nuovo (aria-expanded e ritorno del fuoco restano corretti).
- **Selettore attività**: il nome accessibile è "Attività: Tutte le attività" (prima "Attività: tutte").
- **Avatar**: accanto a un nome sono decorativi (`aria-hidden`); restano immagini col nome solo quando sono da soli (assegnatario nella riga del ticket e del lead).

## Esiti
- Controlli statici sulle 17 viste nei due temi: nessun contrasto sotto soglia, nessun controllo senza nome, nessun obiettivo sotto 24 px senza spaziatura sufficiente, nessun overflow a 320 e 640 px, titolo, lingua, `main`, un `h1` per vista.
- Prove di tastiera: tutte superate (salto al contenuto, menu, modale, palette, toast, titolo, fuoco nel menu laterale, ticket, cliente, pipeline).
- Screenshot con prefisso `p9-` (1280×800 e 1440×900, chiaro e scuro, più 320 px) nella cartella di lavoro dello scratchpad, non nel repo.

## Limiti noti e punti aperti
- **Testi sotto i 14 px** (decisione aperta di Elia, #57): non toccati. Restano a 13 px i testi secondari (`--t-small`, sottotitoli, tooltip, righe di dettaglio) e a 12 px assi dei grafici, etichette `.cap`, chip, avatar, `kbd`, intestazioni di tabella, legende e badge. Tutti superano il contrasto 4,5:1; WCAG AA non fissa una dimensione minima.
- **Lettori di schermo non provati con software reale**: ruoli, regioni live e ordine dei nomi sono stati controllati solo sul DOM. Da provare con VoiceOver almeno su Oggi, sulla palette e sul pannello di espansione.
- **Tooltip dei grafici**: ora hoverable (vedi sopra). Resta aperto finché il puntatore è sul tooltip: nessun modo di fissarlo; i valori sono comunque nella tabella nascosta del grafico e nelle legende.
- **Coda di Oggi**: l'elenco è un `role=grid` con un solo punto di Tab; le altre righe si raggiungono con j, k o le frecce. Se le scorciatoie sono spente restano le frecce.
- **Trascinamento nel kanban**: resta come scorciatoia per il mouse; l'alternativa da tastiera è il menu "Sposta in…".
- **Grafici**: la differenza tra serie si legge anche dal tooltip e dalla tabella; le linee del tema chiaro "ch2" e "ch4" arrivano a 3,1:1 e 3,3:1, appena sopra la soglia di 3:1.
- **Viewport sotto i 320 px o altezza ridotta** non verificati. L'ordine del Tab nella home segue il documento: barra laterale prima dei contenuti (il salto al contenuto evita il giro).
- **Contrasto forzato**: regole di base non provate su Windows.
- Non è stato provato il login Keycloak reale: la pagina di accesso è fuori da questo portale.

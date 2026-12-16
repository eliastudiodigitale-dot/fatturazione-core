# Struttura del workspace ClickUp

Generato: 2026-12-16T20:25:50.495Z. Richieste fatte: 133. Nomi anonimizzati: no.
Questo file contiene solo struttura e conteggi, nessun valore (task, campi, commenti, email).

## Workspace Business-Elia (id 90151964706)

- Membri (solo conteggio): 1
- Piano: Core (id 18)
- Webhook: 0
- Automazioni: [DA VERIFICARE] l'API v2 pubblica non espone, per quanto si sa, le automazioni (nessuna richiesta fatta); da guardare nell'interfaccia di ClickUp. Un pulsante che lancia un'automazione si può intercettare solo con un webhook o con un campo/stato che cambia.

### Spazio P.Iva (id 1201170000003146)

#### cartella FINANCE (id 901512712626)

##### Lista FINOPS (id 901519031012)

- Task: 0 (attive 0, archiviate 0); subtask 0; task con subtask 0
- Assegnatari (solo conteggi): task con assegnatari 0, assegnazioni 0, persone distinte 0
- Commenti (solo conteggio, campione di 0): task con commenti 0
- Stati: da fare [open], ignorato [unstarted], in attesa [custom], fatto [done], risolto [closed]

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| c05f3711-1b32-4e82-9a9d-d384afaf19ea | Tipo-fin | drop_down | - | Incasso non riconciliato, Fattura scaduta, Trans. non categorizzata, Scostamento, Anomalia |
| 5cc1e3a2-b05d-465f-b9ab-14bc190b082b | Importo-fin | currency | - | - |
| 82247727-677c-43bc-9896-e65b2d6fa38a | Conto Actual | short_text | - | - |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |
| 6c3d47b8-5bba-44b1-8490-fa1387d7fd88 | FT-rif | short_text | - | - |
| 4919aa08-9227-411d-917e-28dfcfc5dfec | Link-clickup | url | - | - |
| 8d994f78-31b0-4f9a-af2c-562b0ea707f6 | Link-actual | url | - | - |
| 49e45c8d-08c4-451f-9d07-9e189c270e29 | finops_action_key | short_text | - | - |

#### cartella Documenti (id 901512540508)

##### Lista proforme e fatture (id 901518874514)

- Task: 32 (attive 32, archiviate 0); subtask 6; task con subtask 2
- Assegnatari (solo conteggi): task con assegnatari 0, assegnazioni 0, persone distinte 0
- Commenti (solo conteggio, campione di 20): task con commenti 0
- Stati: bozza [open], annullata [unstarted], pf inviata [custom], pagata [done], concluso-cash [done], complete [closed]
- Campo proforma "pro-forma" (29fe2276-c5ee-4189-8c0c-f223a9b52c75, checkbox): task con campo vero 32; con campo valorizzato 32
- Campo proforma "nr-proforma" (c728c9f3-10c2-4e05-8fcd-055a3d1a09a9, number): task con campo vero n/d (non checkbox); con campo valorizzato n/d
- Campo proforma "t-proforma" (b7fd17d7-2d75-454d-adae-44e709d367e9, currency): task con campo vero n/d (non checkbox); con campo valorizzato n/d

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| 29fe2276-c5ee-4189-8c0c-f223a9b52c75 | pro-forma | checkbox | proforma | - |
| 353da7b8-ed24-49b4-8a3c-b3e82e8c4564 | notifiche | checkbox | - | - |
| 46e7275b-5fc7-4e98-a5d7-c03cf2fb50e2 | Business | drop_down | business | visual, reti, heyciar |
| 5a271c02-0ddd-4d76-8f68-b8c007705558 | fattura | checkbox | - | - |
| 9f151028-e075-474c-b81f-caea96e7bdcf | Anno | number | - | - |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |
| c728c9f3-10c2-4e05-8fcd-055a3d1a09a9 | nr-proforma | number | proforma | - |
| b6cc96f9-c1a3-4254-b04c-19ace0b93955 | nr-fattura | number | - | - |
| 25ff92cf-cb5f-4a42-9942-fb511af9191c | ragione | short_text | - | - |
| c5a096ff-7dba-480d-a502-eea693d827ad | emailcliente | email | - | - |
| f85f9bd7-a471-489e-a0ae-83072e96b645 | d-documento | date | - | - |
| 528f9b5b-2556-4677-bd6c-f4131a34db46 | pagata | checkbox | - | - |
| c7b2c204-69b1-4b83-b576-03f53944ff32 | d-incasso | date | - | - |
| b82c93df-8c62-4890-83c6-de430f82c598 | metodo-pag | drop_down | - | contanti, bonifico, paypal, pos, altro |
| b7fd17d7-2d75-454d-adae-44e709d367e9 | t-proforma | currency | proforma | - |
| 128a2f38-e474-455d-b8bd-7381c77e4e2e | t-fattura | currency | - | - |
| 1956f924-c8b5-4664-816e-09a3960ef011 | cliente-rif | list_relationship | - | lista: 901517949675 CLIENTI ; type_config: fields/subcategory_id/subcategory_inverted_name [DA VERIFICARE] |
| ce95ab64-a43b-4a75-bc93-ec8a4cbb8410 | progetto-rif | list_relationship | - | lista: 901517931489 3d e Rendering ; type_config: fields/subcategory_id/subcategory_inverted_name [DA VERIFICARE] |
| 8a04a5bf-7819-4ef7-9f11-8dc287dd5945 | d-fattura | date | - | - |
| ffcffb5d-8ab4-404c-8a20-fd107e45c3f6 | doc-pagato | button | - | - |
| 63d642a3-3d6b-494b-8d5c-8e62761d8712 | doc-allegati | attachment | - | - |
| f3d59f27-6b95-4568-9ead-57855b263445 | ft-inviata | button | - | - |
| d1442fbf-5307-4ba2-b4e5-2b5360e28652 | invio-copia | checkbox | - | - |
| 15b011be-27c9-494e-ad07-0edbd1864098 | Chiave documento | short_text | - | - |

#### cartella CRM (id 901514487232)

##### Lista pre-CLIENTI-B2B (id 901524245091)

- Task: 1 (attive 1, archiviate 0); subtask 0; task con subtask 0
- Assegnatari (solo conteggi): task con assegnatari 0, assegnazioni 0, persone distinte 0
- Commenti (solo conteggio, campione di 1): task con commenti 0
- Stati: nuovo [open], pre-cliente [unstarted], freddo [custom], caldo [custom], acquisito [done], archiviato [closed]

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| fb5b26ce-6fdc-4e69-b54e-1fd279a99fbd | Respondent ID | short_text | - | - |
| 0fb1104a-c472-4896-be26-50a1d3b3f2be | profilo | drop_down | - | Privato, P.IVA, Azienda, b&b, Hotel, Ristorante, bar-cafe, Altro |
| 197a259c-8248-4908-b9e1-0790fabadb12 | pagante | drop_down | - | 0, 199, 249, 349, Rate, 399, 499, 699 |
| 1e2dcc9b-f20b-49f7-8eed-204e65bee689 | da quanto | drop_down | - | meno 1 mese, 1-6 mesi, 6-12 mesi, piu 1 anno |
| 1f74c075-09f6-4fa7-8285-74bccccdc8fb | zona | drop_down | - | Città, Periferia, Campagna, Borgo, montagna/cima |
| 22bbb122-f97a-434b-8c79-de3807c917ae | come | drop_down | - | caldo, freddo |
| 46e7275b-5fc7-4e98-a5d7-c03cf2fb50e2 | Business | drop_down | business | visual, reti, heyciar |
| 65b9c5de-8691-4899-8b3b-212607957bf6 | speso finora | drop_down | - | 0, 1-49, 50-99, 100-299, piu 300 |
| 71b3d1df-4f1c-4ec2-a147-04dd66a32e38 | canone-ass | drop_down | - | 0, 10-15, 15-20, 20-25, 25-30, piu 30, 30-35, 35-40, 40-45, 45-50, piu 50 |
| 76ee9de1-82c0-4196-8539-63d65e3cfce3 | Data | date | - | - |
| 8a167265-589b-4071-9de9-bc527d6babae | impatto | emoji | - | - |
| 9d6a10c6-e4cd-4d39-a5a8-b2fa560051ba | problema spec | short_text | - | - |
| b416cdac-2687-4ade-b9b6-b05c1bc44654 | Problema | drop_down | - | copertura wifi, rete instabile, velocità bassa, ping alto, sera non va, altro, internet va giù, clienti lamentano wifi, dispositivi inutilizzabili, disconnessioni continue, centralino non va bene, non ho problemi di rete |
| b746af5c-9711-47a4-b142-012f7cfc4b76 | uso internet | drop_down | - | SW, Streaming, Gaming, mix, ufficio, azienda, struttura, horeca, non so, altro |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |
| 48f30de2-c8b4-4d50-b957-5a9d5df74f66 | email-precliente | email | - | - |
| dbf8ba1f-c5a7-41d0-b08b-f3f59a8351d8 | cellulare | phone | - | - |
| f786136a-941e-4645-ab9d-8945e67bb633 | Tipo | drop_down | - | Disegno tecnico 2D, 2D + 3D, Rendering esterni, Interior Design , Rendering + Inserimento, Render prodotto |
| a95711e3-78ad-42b6-9d90-c65d20618cd6 | lead_id | short_text | - | - |
| e60ec72d-6abb-46df-bc22-6c81f3385e96 | forse-prezzo | text | - | - |
| 5c5e586a-f261-4438-881b-2f5b7baa745f | canone-mens | drop_down | - | 0, 15-20, 20-25, 25-30, 30+, dipende, 25-29, 30-39, 40-49, 50-59, 60-69, 70-99, 99+ |
| 12b226fb-dcc0-4628-8ea6-bd54824d01af | lead_w | drop_down | - | esterno, outreach, altro |
| a8df2247-2527-4894-bccc-b0e1cc4ce859 | concorrente | short_text | - | - |

##### Lista Lead-Outreach (id 901524333690)

- Task: 37 (attive 37, archiviate 0); subtask 0; task con subtask 0
- Assegnatari (solo conteggi): task con assegnatari 1, assegnazioni 1, persone distinte 1
- Commenti (solo conteggio, campione di 20): task con commenti 0
- Stati: da contattare [open], contattato [custom], risposto [custom], non risposto [custom], qualificato (go) [custom], sopralluogo fissato [custom], proposta inviata [custom], contratto firmato [done], rifiutato [done], non idoneo (no-go) [done], escluso [closed]

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| 35c3c740-db35-4a80-bec7-82f35b378511 | segmento | drop_down | - | horeca, pmi, piva, altro |
| 46e7275b-5fc7-4e98-a5d7-c03cf2fb50e2 | Business | drop_down | business | visual, reti, heyciar |
| 0b755778-277f-45f7-abf1-64e434ed7683 | Comune | short_text | - | - |
| a62afbd6-4e5a-4cb1-8be8-b21643b85805 | Provincia | short_text | - | - |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |
| 3412f5ce-672e-460d-b0c6-c5a568e14a2a | Distanza | number | - | - |
| 36b62e4c-1298-48b7-995c-c522805d8b72 | Tel | phone | - | - |
| 48f30de2-c8b4-4d50-b957-5a9d5df74f66 | email-precliente | email | - | - |
| 1a1a0223-fada-49c7-818d-3a6c6ccb8432 | canale | drop_down | - | Telefono, IG DM, Email, Whatsapp |
| d8bceb34-3bd3-4d66-830e-106733aed958 | sito attivita | url | - | - |
| ffee6a60-c894-4af7-b105-ca38ba5717dc | IG | short_text | - | - |
| 00bd971a-496d-4911-8b24-757b2aa9a4e5 | copertura fibra | drop_down | - | coperto, in attesa, non coperto, da verificare |
| 6091e476-6d40-4dff-aa54-3a7fcb137cf3 | copertura mobile | drop_down | - | 5g, 4g, non coperto, in attesa, da verificare |
| 7be3b3ea-bc06-481a-acc4-1540c23a1e6b | priorità | drop_down | - | A, B, C |
| 69b2ede5-3609-4dc3-a615-c6c7831b5796 | Note | text | - | - |
| a95711e3-78ad-42b6-9d90-c65d20618cd6 | lead_id | short_text | - | - |
| aabf78ca-d7b3-499e-bdde-f74170964009 | link_q_b2b | short_text | - | - |
| 6e09e68c-1728-4265-8b0a-c0e8ec773b1b | data_invio | date | - | - |
| dde26d78-9016-4262-857f-d8b1ee4feb8c | data_followup | date | - | - |
| 12b226fb-dcc0-4628-8ea6-bd54824d01af | lead_w | drop_down | - | esterno, outreach, altro |
| a4e6f737-0379-4758-a8b5-2346ff7ae29c | esito | drop_down | - | inviata, bounce, nessuna risposta, rifiuto, risposta, compilato |
| a8df2247-2527-4894-bccc-b0e1cc4ce859 | concorrente | short_text | - | - |

#### cartella Clienti Totali (id 1201170000004351)

##### Lista CLIENTI (id 901517949675)

- Task: 22 (attive 17, archiviate 5); subtask 9; task con subtask 2
- Assegnatari (solo conteggi): task con assegnatari 1, assegnazioni 1, persone distinte 1
- Commenti (solo conteggio, campione di 20): task con commenti 0
- Stati: template [open], bozza [unstarted], in lavorazione [unstarted], acquisito [done], archiviato [closed]

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| 77441244-d39b-4667-bc6c-5f1b8fbadb99 | cod. cliente | short_text | - | - |
| a286e2db-7cb7-4dc7-a955-6f96388da7a1 | nome | short_text | - | - |
| 0fb1104a-c472-4896-be26-50a1d3b3f2be | profilo | drop_down | - | Privato, P.IVA, Azienda, b&b, Hotel, Ristorante, bar-cafe, Altro |
| 1f74c075-09f6-4fa7-8285-74bccccdc8fb | zona | drop_down | - | Città, Periferia, Campagna, Borgo, montagna/cima |
| 27d8aa37-65a2-4fab-b69f-ebf86706583f | Azienda | short_text | - | - |
| 353da7b8-ed24-49b4-8a3c-b3e82e8c4564 | notifiche | checkbox | - | - |
| 46e7275b-5fc7-4e98-a5d7-c03cf2fb50e2 | Business | drop_down | business | visual, reti, heyciar |
| b746af5c-9711-47a4-b142-012f7cfc4b76 | uso internet | drop_down | - | SW, Streaming, Gaming, mix, ufficio, azienda, struttura, horeca, non so, altro |
| da97b0dd-701e-493b-972f-be8ed73947f4 | Ruolo | drop_down | - | Titolare, Amministratore, Disegnatore , Referente, Marketing, HR, altro |
| 5b4b6f4b-69df-45e4-88b0-07a9dae90b35 | tipologia | drop_down | - | potenziale, attivo, ricorretne, ex cliente |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |
| f80cde29-da71-4884-91e7-42444834ffb4 | note interne | text | - | - |
| 433eb000-ab08-4102-b973-0c7e26973a2f | canali pref. | drop_down | - | whatsapp, Email, Telefono, Instagram, altro |
| 3038c110-5e1b-4e8c-bc52-944e86feaa5e | email lavoro | email | - | - |
| 4adfea4f-9c3d-4835-b3e3-1c2ef130919c | telefono | phone | - | - |
| 38298ca7-eb55-4d0a-8029-c4ba14683ee9 | sito | url | - | - |
| 12a4fd0d-889e-4062-a172-ceb284f3ad12 | Indirizzo | short_text | - | - |
| 22a8a887-789d-43f8-8229-fce39f3bf643 | P.iva | short_text | - | - |
| b3561952-838b-44d4-ac42-c9461fc365fd | C.F. | short_text | - | - |
| 074a4ba2-bb50-439a-89aa-34cdb79221e0 | pec | short_text | - | - |
| ac33c158-09b6-4c92-9ae9-e2c74d7679b7 | sdi | short_text | - | - |
| dbf8ba1f-c5a7-41d0-b08b-f3f59a8351d8 | cellulare | phone | - | - |
| 3374d007-478b-4a08-93d6-a0b8fc8ac83a | categoria | drop_down | - | Geometra, Architetto, Interior Designer, Falegname, Carpentiere, Privato, Agenzia immobiliare, altro |
| af15f33d-f5df-4910-a756-3a54434b040b | serv. abituali | drop_down | - | Render esterni, Render interni, Inserimenti, Disegno tecnico, consulenza, prog. grafica |
| 3cb5fcc3-e1dc-4ac8-8d97-aac83a359119 | valore | drop_down | - | Basso, Medio, Alto |
| 3fff0a1a-b84c-4301-91e7-1979f4f5be39 | sconto % | drop_down | - | video test., 5, 10, 15, 20, nullo |
| 0817ec9d-3e6c-4bed-aa75-84120cde6b1d | metodo pag. | drop_down | - | Bonifico, Paypal, contanti, Pos |
| 9add47fa-be96-48fb-9918-82a663193b56 | co | drop_down | - | Caldo, Tiepido, Freddo, Da recuperare |
| ea82cec7-2e3f-408c-aa1f-76b5a586892c | freq. contatto | drop_down | - | ogni progetto, ogni 3 mesi, annuo, nullo |
| 71a98736-7c2b-40bd-90ed-94f471f1e152 | note stile comun. | text | - | - |
| 48ece0f2-a3ab-4407-9656-3f8b66bef435 | progetti collegati | tasks | - | - |
| 5e73582d-0273-4047-9df3-5b6d2b74efa1 | ID Brevo | short_text | - | - |
| a22feabb-bef2-4ab9-8e7b-6bb6f6824a2f | Segmento | drop_down | - | B2B tecnico, B2B creativo, B2C privato, Collab./partner, fornitore |
| 4898b703-24af-4dd3-ba42-7eca6662a41e | Prior. cliente | drop_down | - | A (top cliente), B (buono), C (ok ma non prior.), D (da evitare) |
| caaa9425-ed4a-4913-9c0b-a1275f88f564 | tag | labels | - | zona citta, zona montagna, zona campagna, paga in anticipo, paga dopo lavoro, non paga subito, solo esterni, solo interni, solo 2d, esige qualità |
| e1a2702b-f6d2-4e00-b913-cdf6dffe49ef | Cognome | short_text | - | - |
| c727bfb6-cd9c-4f98-858a-cf848ac9a13a | cartella | url | - | - |
| b42dd8cc-bd1d-4d3b-b38d-844085bcf52f | modulistica | url | - | - |

#### cartella Assistenza (id 1201170000008518)

##### Lista Ticket (id 1201170000010237)

- Task: 1 (attive 1, archiviate 0); subtask 0; task con subtask 0
- Assegnatari (solo conteggi): task con assegnatari 1, assegnazioni 1, persone distinte 1
- Commenti (solo conteggio, campione di 1): task con commenti 0
- Stati: bozza [open], aperto [custom], in lavorazione [custom], in attesa cliente [custom], risolto [done], chiuso [closed]

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| 46e7275b-5fc7-4e98-a5d7-c03cf2fb50e2 | Business | drop_down | business | visual, reti, heyciar |
| 9f3b6f73-2266-4405-ae3b-a3d0c7bcd387 | cliente-rif | list_relationship | - | lista: 901517949675 CLIENTI ; type_config: fields/subcategory_id/subcategory_inverted_name [DA VERIFICARE] |
| 0eaaf669-0ea9-4705-ad36-b2db6cc33bb4 | piano-sla | drop_down | - | 48h, 3d, 5d, 7d |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |
| 94715001-4e26-47a1-a15f-ba32e9619170 | scad-risposta | date | - | - |
| c6f8beee-0529-493e-9172-19a2e6c71bde | scad-risoluzione | date | - | - |
| dec1420b-d6d5-4687-9ded-54c33ef84a01 | minuti-telefono | number | - | - |
| 890b04b4-2e21-4da4-834d-cd58a416db96 | pacchetto-rif | list_relationship | - | lista: 1201170000010238 Pacchetti ore ; type_config: fields/subcategory_id/subcategory_inverted_name [DA VERIFICARE] |

##### Lista Pacchetti ore (id 1201170000010238)

- Task: 0 (attive 0, archiviate 0); subtask 0; task con subtask 0
- Assegnatari (solo conteggi): task con assegnatari 0, assegnazioni 0, persone distinte 0
- Commenti (solo conteggio, campione di 0): task con commenti 0
- Stati: to do [open], in progress [custom], complete [closed]

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| 46e7275b-5fc7-4e98-a5d7-c03cf2fb50e2 | Business | drop_down | business | visual, reti, heyciar |
| 4070338b-b44a-4c92-a485-dbd690c10e35 | ore-acquistate | number | - | - |
| 23e7c50d-63b8-49de-bcea-46aeba16d063 | cliente-rif-p | list_relationship | - | lista: 901517949675 CLIENTI ; type_config: fields/subcategory_id/subcategory_inverted_name [DA VERIFICARE] |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |

### Spazio visual (id 90158195857)

#### cartella Progetti attivi (id 901511835026)

##### Lista 3d e Rendering (id 901517931489)

- Task: 381 (attive 362, archiviate 19); subtask 352; task con subtask 98
- Assegnatari (solo conteggi): task con assegnatari 42, assegnazioni 42, persone distinte 2
- Commenti (solo conteggio, campione di 20): task con commenti 0
- Stati: zero [open], preparazione [unstarted], roadmap [unstarted], in corso [custom], in lavorazione [custom], in attesa cliente [custom], applico modifiche [custom], pronto consegna [custom], da creare pf [done], mandata pf [done], da fatturare [done], done [done], completo [done], archiviato [closed]
- Campo proforma "proforma" (d6da9b04-6a1e-4ac3-8eb6-b3a3344a1c69, checkbox): task con campo vero 0; con campo valorizzato 0
- Campo proforma "Inviapf" (ed4f6de4-08d7-4659-8eee-6264d457c557, button): task con campo vero n/d (non checkbox); con campo valorizzato n/d

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| 77441244-d39b-4667-bc6c-5f1b8fbadb99 | cod. cliente | short_text | - | - |
| a286e2db-7cb7-4dc7-a955-6f96388da7a1 | nome | short_text | - | - |
| 353da7b8-ed24-49b4-8a3c-b3e82e8c4564 | notifiche | checkbox | - | - |
| 46e7275b-5fc7-4e98-a5d7-c03cf2fb50e2 | Business | drop_down | business | visual, reti, heyciar |
| c370a35a-0776-4d96-9f8d-0a4a42baae70 | progress | automatic_progress | - | - |
| 4e5d1f2a-1a33-4b1e-906d-0f360c6a6f2f | Preventivo | currency | - | - |
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |
| f80cde29-da71-4884-91e7-42444834ffb4 | note interne | text | - | - |
| 3038c110-5e1b-4e8c-bc52-944e86feaa5e | email lavoro | email | - | - |
| 4a56b9d1-5606-441f-b1e7-5c7a83936a3d | # fattura | short_text | - | - |
| 69b2ede5-3609-4dc3-a615-c6c7831b5796 | Note | text | - | - |
| f786136a-941e-4645-ab9d-8945e67bb633 | Tipo | drop_down | - | Disegno tecnico 2D, 2D + 3D, Rendering esterni, Interior Design , Rendering + Inserimento, Render prodotto |
| 716e085a-6f99-4aba-ba61-16d01065c9b2 | cliente | list_relationship | - | lista: 901517949675 CLIENTI ; type_config: fields/subcategory_id/subcategory_inverted_name [DA VERIFICARE] |
| 7782860d-1340-414f-99d2-6e38bf3544c9 | spese | currency | - | - |
| 8ba8e67b-7f87-41c8-a42d-f2dd343cd6e3 | email inviata | checkbox | - | - |
| c727bfb6-cd9c-4f98-858a-cf848ac9a13a | cartella | url | - | - |
| 315cbe72-9b67-4b63-8e71-a32747214c21 | calcolo | formula | - | - |
| 01e583da-c515-42f7-a2c2-552bfb2ade86 | paga oraria | currency | - | - |
| 84f3e374-7efe-460c-9fef-f48e1fb263f4 | effettivo | formula | - | - |
| 507ef952-282f-412f-8f5d-b504f143110b | proposta | attachment | - | - |
| 33705ee9-9a06-459c-b14b-8b85873b1240 | sconto appl. | currency | - | - |
| e345d130-9af1-4f76-b1de-2f28d15c294b | valorepf | formula | - | - |
| d6da9b04-6a1e-4ac3-8eb6-b3a3344a1c69 | proforma | checkbox | proforma | - |
| 59d3609c-ca6f-4e2a-afb3-9d1fcc4704f5 | pubTrackId | short_text | - | - |
| 5cac5d6d-2d02-426e-886e-6434f64aea90 | pf-creata | checkbox | - | - |
| 2ea204e5-0b43-4490-a491-ba49fc3bd2ac | versione | drop_down | - | v1, v2, v3, v4, v5, v6, v7, v8, v9, v10 |
| 87437e40-a1b7-41d3-8fcb-b77c81a3e008 | Firmato per | currency | - | - |
| 8abc8b90-c6b4-4111-ae6b-d69758f5d230 | rev.incl | number | - | - |
| 2deeb191-a21f-4d51-ae82-1f6159547773 | rev.usate | number | - | - |
| ec73eaa4-346e-417e-a929-9ad6e7ac402b | extra | currency | - | - |
| ed36df5b-a4ae-4394-aafd-bc5d3fc2cd90 | margine | drop_down | - | Ottimo, Adeguato, Tirato, Disastro |
| faa57e3c-2751-405a-ace8-7b1ac1ec09df | status | url | - | - |
| c9e4b303-77c2-4801-863c-9cbe3685b8c7 | rel-ft-pf | list_relationship | - | lista: 901518874514 proforme e fatture ; type_config: fields/subcategory_id/subcategory_inverted_name [DA VERIFICARE] |
| 31f1b3ce-5946-40ca-88b2-a5440e2be001 | riepilogo | checkbox | - | - |
| 67120e53-8d13-480c-a234-2f15d31827cf | file-riepilogo | url | - | - |
| 26aa37e5-743a-4931-9065-6c5013a79d5e | Emetti documento | drop_down | - | Proforma, Fattura |
| ed4f6de4-08d7-4659-8eee-6264d457c557 | Inviapf | button | proforma | - |

### Spazio reti (id 901510121735)

### Spazio heyciar (id 1201170000006998)

#### (senza cartella)

##### Lista List (id 1201170000009615)

- Task: 0 (attive 0, archiviate 0); subtask 0; task con subtask 0
- Assegnatari (solo conteggi): task con assegnatari 0, assegnazioni 0, persone distinte 0
- Commenti (solo conteggio, campione di 0): task con commenti 0
- Stati: to do [open], planning [custom], in progress [custom], at risk [custom], update required [custom], on hold [custom], complete [done], cancelled [closed]

| id | nome | tipo | ruoli | opzioni / liste collegate |
|---|---|---|---|---|
| dceab1e6-72dc-4f34-bf13-a0e85ca4c6f2 | AREA | drop_down | - | Edilizia, Carpenteria, Falegnameria, Immobiliare, altro |

## Totali

- Liste: 9
- Task (attive + archiviate, subtask comprese): 474

**Superato da #213** (vedi `docs/progetto-otp-nativo.md`).

# Progetto: finestra OTP sopra il portale (#188)

**Stato: realizzato il 2026-12-26, non provato dal vivo** (né browser né Keycloak vero; non rilasciato). Ciò che segue sotto «Scelta» è il progetto di partenza, dalla ricognizione del 2026-12-25: i numeri di riga sono quelli di allora.

Differenze rispetto al progetto:
- L'azione rifiutata per l'OTP (letture e scritture) riparte da sola **una volta** dopo il codice: il rifiuto avviene prima di qualunque elaborazione. Con «Annulla» non viene eseguita.
- Sessione del portale scaduta: resta il login di sempre (con `Clear-Site-Data`), non il riquadro. La sessione di Keycloak scaduta si rinnova invece nel riquadro, con il login completo.
- L'intestazione del realm (pezzo 3) non si imposta a mano dalla console: la imposta lo script insieme al tema (`scripts/vps/keycloak-tema/installa.sh`, guida in `docs/keycloak-mfa.md`, passo 15).
- Indirizzo breve: `/` esatto nell'Ingress e rimando a `/dashboard` (la rotta `/` non esisteva); anche `/dashboard/` rimanda.
- Due schede: il cookie di login è uno solo, quindi il secondo riquadro sostituisce il tentativo del primo, che risponde «Accesso non riuscito» con «Riprova»; tornando sulla scheda, con l'OTP già valido il riquadro si chiude da solo.
- Ritorno nel riquadro con il cookie di login mancante (scaduto dopo 10 minuti) o di un altro tentativo (`state` diverso), senza `error` di Keycloak: il codice non si scambia, il cookie non si azzera e il ritorno non conta per il blocco dell'IP (il limite di 10 al minuto resta). Persona diversa ed errori di accesso contano come prima. «Nel riquadro» lo dice il cookie o, se manca, `Sec-Fetch-Dest: iframe`, che decide solo la presentazione e questa esenzione: chi lo falsifica non arriva comunque a Keycloak.
- «Se il riquadro resta vuoto, apri nella pagina» è un testo fisso accanto al collegamento: il caricamento di un riquadro rifiutato spesso risulta riuscito.

## Scelta
- iframe in un livello sopra la pagina (scelta dell'agente su delega di Elia). Il codice OTP lo raccoglie Keycloak, mai il portale.
- Scartata la finestra `window.open`: COOP `same-origin` taglia `opener`, i popup vengono bloccati, la chiusura è incerta, su telefono si apre una scheda.
- Riavvio di Keycloak per il tema: confermato da Elia il 2026-12-25, in qualunque momento di questi giorni; lo lancia Elia.

## Fatti: flusso attuale
- Hook su `/dashboard/api` (`src/dashboard.ts:134-143`, `src/dashboard-auth.ts:35-70`): risponde 401 `otp_richiesto` con `url_login`.
- `/dashboard/login?riautentica=1` (`src/dashboard.ts:156-183`): cookie `__Host-dash_oidc`, `acr_values=mfa`, `max_age=28800`.
- Callback (`src/dashboard.ts:185-242`): controllo di `sub` e di `auth_time` entro 120 s, un solo ripiego `riautentica=completa` (228-229), redirect a `/dashboard` (241).
- UI in `src/ui/nucleo.ts`: `chiama` 78-100, `salvaRitorno` 128-141, `riautentica` 143-153, `fallita` 370, `modale` 390, `errVista` 417. Altri ingressi: `src/ui/oggi.ts:694`, `src/ui/proforme.ts:62-63`.

## Fatti: cosa si perde oggi
- Tutto lo stato della pagina.
- `modale()` svuota l'unico `#modale` e distrugge il modulo aperto.
- `src/ui/proforme.ts:99,146`, `src/ui/fattura-sdi.ts:45,158,228` e `src/ui/nota-credito.ts:65` chiamano `chiudiModale()` prima di `fallita`.
- Il 401 di sessione scaduta manda `Clear-Site-Data` di cache e storage.

## Pezzi
1. Livello OTP separato da `#modale`, moduli conservati, via i `chiudiModale()` prima di `fallita`.
2. `login?riautentica=1&finestra=1`: flag nel tentativo di login, conservato anche nel ripiego e nella scorciatoia "OTP valido"; pagina di ritorno propria (es. `/dashboard/otp-fatto`) con `frame-ancestors 'self'` e `X-Frame-Options: SAMEORIGIN`, anche per gli errori.
3. Keycloak, solo realm `p-gestione`, console > Realm settings > Security defenses > Headers. Nessun riavvio, reversibile, da fare prima del rilascio del pezzo 4 (lo fa Elia).
   - Content-Security-Policy: `frame-src 'self'; frame-ancestors 'self' https://gestione.gazzolaelia.it; object-src 'none';`
   - X-Frame-Options: da svuotare.
4. iframe nel portale:
   - `frame-src 'self'` più l'origine di `cfg.issuer` (mai un valore fisso, #192);
   - `postMessage` con controllo di `origin` e `source`;
   - dopo il rinnovo rilegge `/me` e rifà le letture; le scritture le ripete l'utente;
   - collegamento "Apri nella pagina" (flusso di oggi) sempre presente;
   - stessa finestra per la sessione scaduta;
   - più 401 insieme aprono una sola finestra; da considerare il caso di due schede.
5. Tema Keycloak solo per `p-gestione`:
   - parent `keycloak.v2`, CSS dai colori di `src/ui/stile.ts:7-45`, font PortaleSans (OFL, licenza in `docs/licenze-terze-parti.md`);
   - pagine OTP, login ed errori, testi italiani, chiaro e scuro da `prefers-color-scheme`;
   - il volume nuovo richiede un riavvio di Keycloak, con interruzione di tutti i realm (strategia `Recreate`);
   - ritorno: rimettere in Login theme il valore di prima;
   - come sono montati oggi i temi non è nel repo [DA VERIFICARE con un comando in sola lettura].

`/dashboard` resta con `frame-ancestors 'none'`.

## Test
- Da imitare: `tests/otp-step-up.test.ts`, `tests/dashboard.test.ts:452-471`, `tests/imp-variabili-ui.test.ts` (DOM finto).
- Si rompono: `tests/dashboard.test.ts:460` (vieta `https:` nella CSP: asserire il `frame-src` esatto e tenere il divieto sul resto) e `tests/otp-step-up.test.ts:590-626`.
- Nuovi: flag conservato, intestazioni, `frame-src` dall'issuer, modale non svuotato, una sola finestra, messaggi di origine errata ignorati, fuoco (WCAG).

## Ipotesi e cose da provare [DA VERIFICARE]
- Fuoco del campo in Chrome (autofocus bloccato negli iframe di altra origine) e su telefono.
- Cookie in Safari.
- Prevalenza di `frame-ancestors` su `X-Frame-Options`.
- In locale Keycloak non c'è: serve un finto Keycloak o la prova in produzione.
- Prima di costruire il pezzo 4: prova di 5 minuti con l'intestazione impostata.

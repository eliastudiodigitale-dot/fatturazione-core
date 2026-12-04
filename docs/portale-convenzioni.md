# Convenzioni del portale: parti nuove

Servono a far lavorare più agenti in parallelo su file separati, senza conflitti.

## Server
- Ogni sezione ha un file API proprio: `src/api-impostazioni.ts`, `src/api-fatture.ts`, `src/api-crm-ops.ts`, `src/api-ticket-ops.ts`. Ognuno esporta `registra<Nome>(app, deps, { lettura, scrittura })`, chiamata da `registraOperativo` in `src/dashboard-api.ts` (una riga ciascuno).
- Gli helper comuni (`ctx`, `consenti`, `attivitaConsentita`, `obj`, `idNum`, `testo`, `testoOVuoto`, `businessSchema`, tipo `Guardie`) stanno in `src/api-comune.ts` e sono ri-esportati da `src/dashboard-api.ts`. I file nuovi importano da `api-comune.ts` (nessun ciclo di import).
- `lettura` = sessione; `scrittura` = sessione + protezione CSRF. Ogni scrittura controlla il permesso con `consenti(ctx(req).p.<permesso>, '...')`.
- Permessi (in `permessiDiSessione`, esposti in `/dashboard/api/me`): `impostazioniBusiness`, `impostazioniVariabili`, `impostazioniFatturazione`, `impostazioniCrm`, `utenti`, `audit` solo owner (#58 D15); `fattureScrive` e `fatturePagamenti` owner e amministrazione.

## Interfaccia (da usare dopo P9)
- Le funzioni UI delle sezioni nuove hanno un prefisso, per non collidere nello stesso scope del portale: `imp_` (Impostazioni), `fat_` (Fatturazione), `crm_` (CRM), `tk_` (Ticket).
- Ogni pezzo di interfaccia sta in un file proprio `src/ui/<sezione>-<nome>.ts` (es. `src/ui/imp-business.ts`, `src/ui/fat-pagamenti.ts`), assemblato da `src/dashboard-ui.ts` con una riga.

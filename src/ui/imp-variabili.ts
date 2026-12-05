// Impostazioni > Variabili (#54.1, #58 D15, solo owner). Segnaposto del pezzo U-0: l'interfaccia vera la scrive U-I1 in questo file.
// Convenzioni: prefisso imp_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
export const IMP_VARIABILI = String.raw`
// ---------------------------------------------------------------- Impostazioni > Variabili
/** corpo: contenitore a destra del menu di Impostazioni, già creato da impostazioni(). Ritorna una promessa. */
function imp_variabili(corpo){
  corpo.appendChild(vuoto('In arrivo','Qui si impostano chiavi e variabili del servizio. I segreti si scrivono soltanto: non si possono rileggere.','lucchetto'));
  return Promise.resolve();
}
`;

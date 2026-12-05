// Impostazioni > Business, Utenti e Registro attività (#54.4, #54.5, #58 D12 e D15, solo owner). Segnaposto del pezzo U-0: l'interfaccia vera la scrive U-I2 in questo file.
// Convenzioni: prefisso imp_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
export const IMP_BUSINESS = String.raw`
// ---------------------------------------------------------------- Impostazioni > Business, Utenti, Registro
/** corpo: contenitore a destra del menu di Impostazioni, già creato da impostazioni(). Ognuna ritorna una promessa. */
function imp_business(corpo){
  corpo.appendChild(vuoto('In arrivo','Qui si creano e si modificano le attività. Un’attività non si elimina: si archivia.','azienda'));
  return Promise.resolve();
}
function imp_utenti(corpo){
  corpo.appendChild(vuoto('In arrivo','Qui si vedono gli utenti che possono entrare nel portale e il loro ruolo.','utente'));
  return Promise.resolve();
}
function imp_registro(corpo){
  corpo.appendChild(vuoto('In arrivo','Qui si consulta il registro delle azioni e degli accessi.','documento'));
  return Promise.resolve();
}
`;

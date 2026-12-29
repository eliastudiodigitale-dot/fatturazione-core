// Popup OTP nativo del portale (#213): il codice si scrive qui e va solo a POST /dashboard/api/otp. Chi è l'utente lo dice la sessione, mai la pagina.
// La pagina sotto non si tocca (moduli, campi e richieste in attesa restano dove sono): diventa inerte finché il popup è aperto.
// Quando il codice non basta (o la sessione è finita) si offre l'accesso completo in una scheda nuova. Il codice sta solo nel campo.
// Regola per chi modifica: niente backtick né "${" (è String.raw).

export const OTP = String.raw`
var OTP={att:null};
var OTP_TROPPE='Troppe richieste: aspetta un minuto e riprova.';
var OTP_ACCEDI='/dashboard/login?riautentica=completa&scheda=1';
var OTP_MOTIVI={
  non_configurato:'Serve l’accesso con password e codice.',
  sessione_vecchia:'Serve un nuovo accesso dopo l’aggiornamento.',
  mfa_mancante:'Serve un nuovo accesso con password e codice.',
  otp_vecchio:'È passata più di un’ora: serve un nuovo accesso.',
  troppi_errori:'Troppi codici sbagliati: serve un nuovo accesso.',
  uscita:'Sei uscito: serve un nuovo accesso.',
  finita:'La sessione è finita: accedi di nuovo.'
};
function otp_aperto(){return Boolean(OTP.att);}
/** Apre il popup (uno solo, anche con più richieste insieme) e risponde vero quando l'accesso è rinnovato, falso se si rinuncia. */
function otp_chiedi(dati){
  var finita=Boolean(dati&&dati.sessione_finita);
  if(OTP.att){if(finita)otp_completo('finita');return OTP.att.promessa;}
  // visto: l'ultimo auth_time letto; base: quello di quando si è passati alla vista dell'accesso completo.
  var A={sub:S.me&&S.me.sub||'',visto:S.me&&S.me.otp&&S.me.otp.auth_time,finita:false,invio:false,inerti:[],origine:document.activeElement};
  A.promessa=new Promise(function(ok){A.fatto=ok;});
  A.promessa.dal=Date.now(); // chiama: una scrittura aspettata troppo non riparte
  OTP.att=A;
  chiudiPop();
  if(typeof tipNascondi!=='undefined')tipNascondi();
  A.titolo=E('h3',{id:'otp-t',text:'Codice OTP'});
  A.corpo=E('div',{class:'otp-c'});
  var box=E('div',{class:'otp-box',role:'dialog','aria-modal':'true','aria-labelledby':'otp-t'},[A.titolo,A.corpo]);
  box.addEventListener('keydown',function(ev){trappolaTab(ev,box);});
  var h=$('#otp');h.textContent='';h.className='';h.appendChild(box);h.hidden=false;
  Array.prototype.slice.call(document.body.children).forEach(function(n){
    var id=n.getAttribute('id');
    if(id==='otp'||id==='annuncio'||id==='allarme'||n.getAttribute('inert')!==null)return;
    n.setAttribute('inert','');A.inerti.push(n);
  });
  if(finita)otp_completo('finita');else otp_codice();
  otp_verifica(true);
  return A.promessa;
}
/** Vista con il campo del codice. */
function otp_codice(){
  var A=OTP.att;if(!A)return;
  A.vista='codice';A.finita=false;A.invio=false;
  A.titolo.textContent='Codice OTP';$('#otp').className='';
  A.campo=E('input',{type:'text',id:'otp-n',inputmode:'numeric',autocomplete:'one-time-code',autocapitalize:'off',spellcheck:'false','aria-describedby':'otp-e'});
  A.campo.addEventListener('input',function(){var v=otp_cifre(A.campo.value);if(v!==A.campo.value)A.campo.value=v;});
  A.errore=E('p',{class:'pf-er',id:'otp-e',role:'alert'});
  A.stato=E('p',{class:'mut',role:'status'});
  A.ok=E('button',{type:'submit',class:'btn pri',text:'Conferma'});
  var no=E('button',{type:'button',class:'btn',text:'Annulla',on:{click:function(){otp_fine(false);}}});
  var f=E('form',{novalidate:true},[E('label',{for:'otp-n',text:'Codice OTP'}),A.campo,A.errore,A.stato,E('div',{class:'otp-az'},[no,A.ok])]);
  f.addEventListener('submit',function(ev){ev.preventDefault();otp_invia();});
  A.corpo.textContent='';A.corpo.appendChild(f);
  A.campo.focus();
}
/** Vista dell'accesso completo in una scheda nuova. motivo 'finita': sessione finita, velo opaco e niente «Annulla». */
function otp_completo(motivo){
  var A=OTP.att;if(!A)return;
  var finita=motivo==='finita';
  if(A.vista==='completo'&&(A.finita||!finita))return;
  if(A.campo)A.campo.value='';
  if(A.vista!=='completo')A.base=A.visto;
  A.campo=null;A.vista='completo';A.finita=finita;A.invio=false;
  A.titolo.textContent='Accedi di nuovo';$('#otp').className=finita?'opaco':'';
  A.stato=E('p',{class:'pf-er',role:'status'});
  var via=E('a',{class:'btn pri',href:OTP_ACCEDI,target:'_blank',rel:'noopener'},'Accedi di nuovo');
  var fatto=E('button',{type:'button',class:'btn',text:'Ho fatto l’accesso',on:{click:function(){otp_verifica(false);}}});
  var no=E('button',{type:'button',class:'btn',text:finita?'Esci':'Annulla',on:{click:function(){if(finita)esci(function(t){A.stato.textContent=t;});else otp_fine(false);}}});
  A.corpo.textContent='';
  A.corpo.appendChild(E('p',{text:OTP_MOTIVI[motivo]||OTP_MOTIVI.mfa_mancante}));
  A.corpo.appendChild(A.stato);
  A.corpo.appendChild(E('div',{class:'otp-az'},[no,fatto,via]));
  via.focus();
}
/** Solo cifre, al massimo 8: così si può incollare «123 456». */
function otp_cifre(v){return String(v).replace(/\D/g,'').slice(0,8);}
function otp_occupato(si){
  var A=OTP.att;if(!A||A.vista!=='codice')return;
  A.invio=si;A.ok.setAttribute('aria-disabled',si?'true':'false');
  A.stato.textContent=si?'Controllo il codice…':'';
}
function otp_errore(testo){
  var A=OTP.att;if(!A||A.vista!=='codice')return;
  A.errore.textContent=testo;A.campo.value='';
  if(testo)A.campo.setAttribute('aria-invalid','true');else A.campo.removeAttribute('aria-invalid');
  A.campo.focus();
}
function otp_invia(){
  var A=OTP.att;if(!A||A.vista!=='codice'||A.invio)return;
  var codice=otp_cifre(A.campo.value);
  if(codice.length<6){otp_errore('Scrivi il codice di 6 cifre.');return;}
  otp_errore('');otp_occupato(true);
  // senzaLogin: un 401 non porta via la pagina.
  chiama('POST','/otp',{codice:codice},{senzaLogin:true,timeoutMs:20000}).then(function(r){
    // Dopo «Annulla» l'operazione non riparte, anche se il codice è andato bene.
    if(OTP.att!==A)return;
    if(r&&r.otp)S.otpFino=Date.now()+r.otp.residuo_s*1000;
    // Il cookie può essere di un'altra persona entrata da un'altra scheda: prima di riprendere lo dice /me.
    otp_verifica(false);
  }).catch(function(e){
    if(OTP.att!==A)return;
    otp_occupato(false);
    var d=e&&e.dati||{},st=e&&e.status;
    if(st===401){otp_completo('finita');return;}
    if(st===403&&d.codice==='accesso_completo'){otp_completo(d.motivo);return;}
    if(st===422){otp_errore(e.message+(typeof d.tentativi_rimasti==='number'?' Tentativi rimasti: '+d.tentativi_rimasti+'.':''));otp_verifica(true);}
    // 429: attesa del popup (codice 'attendi') o limite generale delle richieste.
    else if(st===429){otp_errore(d.codice==='attendi'?e.message:OTP_TROPPE);otp_verifica(true);}
    else if(st===503)otp_errore(e.message);
    else if(!st)otp_errore('Il servizio non risponde. Riprova.');
    else otp_errore('Qualcosa non va. Riprova.');
  });
}
/** Chiude il popup, ridà la pagina e il fuoco, e fa ripartire chi aspettava (una volta sola). */
function otp_fine(ok){
  var A=OTP.att;if(!A||A.ricarica)return; // in ricarica il velo resta
  OTP.att=null;
  if(A.campo)A.campo.value='';
  A.inerti.forEach(function(n){n.removeAttribute('inert');});
  var h=$('#otp');h.hidden=true;h.textContent='';h.className='';
  if(A.origine&&A.origine.isConnected&&A.origine.focus){try{A.origine.focus({preventScroll:true});}catch(e){}}
  A.fatto(ok);
  if(!ok)return;
  annuncia('Accesso confermato',false);
  // Oggi si era fermata per l'OTP o per la sessione: riparte.
  if(typeof POLL!=='undefined'&&(POLL.otp||POLL.scaduta)){POLL.scaduta=false;POLL.otp=false;if(S.oggiVivo){oggiIndicatore();oggiAggiorna(false);}}
  if(S.me)aggiornaBadge();
}
/** Esc: come «Annulla»; con la sessione finita non fa nulla. */
function otp_esc(){if(OTP.att&&!OTP.att.finita)otp_fine(false);}
/**
 * Chiede a /me come stanno le cose: decide lui se riprendere. zitto: controllo di cortesia (apertura, ritorno sulla scheda), senza messaggi.
 * senzaLogin: a sessione finita il popup resta aperto, non porta via la pagina.
 */
function otp_verifica(zitto){
  var A=OTP.att;if(!A)return;
  function manca(){if(A.vista==='completo'){if(!zitto)A.stato.textContent='L’accesso non risulta ancora fatto.';}else if(!zitto){otp_occupato(false);otp_errore('Il codice non risulta accettato. Riprova.');}}
  chiama('GET','/me',undefined,{sfondo:true,senzaLogin:true}).then(function(m){
    if(OTP.att!==A||A.ricarica)return;
    // Un'altra persona è entrata nel frattempo: niente ripresa a suo nome e niente pagina scoperta, si ricarica sotto il velo.
    if(!A.sub)A.sub=m.sub||''; // primo caricamento: si fissa qui
    else if(m.sub!==A.sub){A.ricarica=true;$('#otp').className='opaco';location.reload();return;}
    var o=m.otp||{};
    if(o.auth_time)A.visto=o.auth_time;
    if(o.attivo&&!o.valido){
      if(o.rinnovabile===false){if(A.vista==='codice')otp_completo(o.motivo);else manca();}
      // Accesso completo rifatto ma più di 5 minuti fa: un auth_time più recente riporta al campo. «rinnovabile» da solo non basta.
      else if(A.finita||(A.vista==='completo'&&o.auth_time>A.base))otp_codice();
      else manca();
      return;
    }
    S.otpFino=o.attivo?Date.now()+o.residuo_s*1000:null;
    otp_fine(true);
  }).catch(function(e){
    if(OTP.att!==A)return;
    if(e&&e.status===401){otp_completo('finita');if(!zitto)A.stato.textContent='L’accesso non risulta ancora fatto.';return;}
    if(zitto)return;
    if(e&&e.status===429){if(A.vista==='completo')A.stato.textContent=OTP_TROPPE;else{otp_occupato(false);otp_errore(OTP_TROPPE);}return;}
    if(A.vista==='completo')A.stato.textContent='Non riesco a controllare. Riprova.';
    else{otp_occupato(false);otp_errore('Non riesco a controllare il codice. Riprova.');}
  });
}
document.addEventListener('visibilitychange',function(){if(!document.hidden&&OTP.att)otp_verifica(true);});
// Con due finestre affiancate il documento non cambia visibilità: vale anche il fuoco della finestra.
window.addEventListener('focus',function(){if(OTP.att)otp_verifica(true);});
`;

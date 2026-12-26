// Riquadro dell'OTP sopra la pagina (#188). Il codice lo raccoglie il servizio di accesso dentro un iframe: il portale non lo vede mai.
// La pagina sotto non si tocca (moduli, campi e richieste in attesa restano dove sono): diventa inerte finché il riquadro è aperto.
// Il messaggio che arriva dal riquadro è solo un invito a ricontrollare: fa fede /me (OTP valido e stessa persona).
// Regola per chi modifica: niente backtick né "${" (è String.raw).

export const OTP = String.raw`
var OTP={att:null};
/** Oltre questo tempo senza che il riquadro finisca di caricarsi si indica il collegamento. */
var OTP_ATTESA_MS=10000;
function otp_aperto(){return Boolean(OTP.att);}
/** Apre il riquadro (uno solo, anche con più richieste insieme) e risponde vero quando il codice è accettato, falso se si rinuncia. */
function otp_chiedi(dati){
  if(OTP.att)return OTP.att.promessa;
  var url=dati&&typeof dati.url_login==='string'&&dati.url_login.indexOf('/dashboard/login?riautentica=')===0?dati.url_login:'/dashboard/login?riautentica=1';
  var titolo=dati&&dati.otp_richiesto?'Inserisci di nuovo il codice OTP':'Conferma di nuovo l’accesso';
  var A={sub:S.me&&S.me.sub||'',kc:S.me&&S.me.accesso_origine||'',inerti:[],origine:document.activeElement,timer:0};
  A.promessa=new Promise(function(ok){A.fatto=ok;});
  OTP.att=A;
  chiudiPop();
  var src=url+'&finestra=1';
  var fr=E('iframe',{title:'Codice OTP, pagina del servizio di accesso',sandbox:'allow-scripts allow-same-origin allow-forms',referrerpolicy:'no-referrer'});
  var st=E('p',{class:'mut',id:'otp-st',role:'status',text:'Inserisci il codice nel riquadro: poi l’operazione riprende da sola.'});
  var er=E('p',{class:'pf-er',role:'alert'});
  var riprova=E('button',{type:'button',class:'btn',text:'Riprova',hidden:true});
  var no=E('button',{type:'button',class:'btn',text:'Annulla',on:{click:function(){otp_fine(false);}}});
  var via=E('a',{class:'btn',href:url,'aria-describedby':'otp-via',on:{click:function(){salvaRitorno();}}},'Apri nella pagina');
  var box=E('div',{class:'otp-box',role:'dialog','aria-modal':'true','aria-labelledby':'otp-t','aria-describedby':'otp-st'},[
    E('h3',{id:'otp-t',tabindex:'-1',text:titolo}),st,fr,er,
    E('p',{class:'mut',id:'otp-via',text:'Se il riquadro resta vuoto, apri nella pagina.'}),
    E('div',{class:'otp-az'},[via,riprova,no])]);
  A.fr=fr;
  A.errore=function(testo){er.textContent=testo;riprova.hidden=!testo;};
  A.carica=function(){
    A.errore('');clearTimeout(A.timer);
    A.timer=setTimeout(function(){if(OTP.att===A)A.errore('Il riquadro non si carica: riprova o usa «Apri nella pagina».');},OTP_ATTESA_MS);
    fr.setAttribute('src',src);
  };
  riprova.addEventListener('click',function(){A.carica();});
  // Il fuoco va nel riquadro, dove si scrive il codice. "load" arriva spesso anche per un riquadro rifiutato dal browser: per questo l'indicazione
  // accanto ad «Apri nella pagina» è fissa e l'attesa qui sopra copre solo il caso di un caricamento che non finisce.
  fr.addEventListener('load',function(){if(OTP.att!==A)return;clearTimeout(A.timer);fr.focus();});
  var h=$('#otp');h.textContent='';h.appendChild(box);h.hidden=false;
  Array.prototype.slice.call(document.body.children).forEach(function(n){
    var id=n.getAttribute('id');
    if(id==='otp'||id==='annuncio'||id==='allarme'||n.getAttribute('inert')!==null)return;
    n.setAttribute('inert','');A.inerti.push(n);
  });
  no.focus();
  A.carica();
  if(!A.kc)chiama('GET','/me',undefined,{sfondo:true}).then(function(m){A.kc=m.accesso_origine||'';A.sub=A.sub||m.sub||'';}).catch(function(){});
  return A.promessa;
}
/** Chiude il riquadro, ridà la pagina e il fuoco, e fa ripartire chi aspettava (una volta sola). */
function otp_fine(ok){
  var A=OTP.att;if(!A)return;
  OTP.att=null;clearTimeout(A.timer);
  A.inerti.forEach(function(n){n.removeAttribute('inert');});
  var h=$('#otp');h.hidden=true;h.textContent='';
  if(A.origine&&A.origine.isConnected&&A.origine.focus){try{A.origine.focus({preventScroll:true});}catch(e){}}
  A.fatto(ok);
  if(!ok)return;
  annuncia('Codice accettato',false);
  // Oggi si era fermata per l'OTP: riparte.
  if(typeof POLL!=='undefined'&&POLL.otp){POLL.scaduta=false;POLL.otp=false;if(S.oggiVivo){oggiIndicatore();oggiAggiorna(false);}}
  if(S.me)aggiornaBadge();
}
/** Ricontrolla con il servizio. zitto: controllo di cortesia (si torna sulla scheda dopo aver inserito il codice altrove), senza messaggi d'errore. */
function otp_verifica(zitto){
  var A=OTP.att;if(!A)return;
  chiama('GET','/me',undefined,{sfondo:true}).then(function(m){
    if(OTP.att!==A)return;
    // Un'altra persona è entrata nel frattempo: niente ripresa a suo nome, la pagina si ricarica.
    if(A.sub&&m.sub!==A.sub){otp_fine(false);location.reload();return;}
    var o=m.otp||{};
    if(o.attivo&&!o.valido){if(!zitto)A.errore('Il codice non risulta accettato: riprova.');return;}
    S.otpFino=o.attivo?Date.now()+o.residuo_s*1000:null;
    otp_fine(true);
  }).catch(function(){if(OTP.att===A&&!zitto)A.errore('Non riesco a controllare il codice: riprova.');});
}
/** Messaggi: solo dal riquadro aperto (stessa finestra), e solo dalle due origini attese, ognuna con le sue parole. */
function otp_messaggio(ev){
  var A=OTP.att;if(!A||!A.fr||!ev.source||ev.source!==A.fr.contentWindow)return;
  var d=ev.data;if(!d||d.tipo!=='portale-otp')return;
  if(ev.origin===location.origin){
    if(d.esito==='ok')otp_verifica(false);
    else if(d.esito==='negato')A.errore('Accesso non riuscito.');
    else if(d.esito==='errore')A.errore('Il servizio di accesso non risponde.');
  }else if(A.kc&&ev.origin===A.kc&&d.esito==='chiudi')otp_fine(false); // Esc premuto dentro il riquadro
}
window.addEventListener('message',otp_messaggio);
document.addEventListener('visibilitychange',function(){if(!document.hidden&&OTP.att)otp_verifica(true);});
`;

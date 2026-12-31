// Gestione proforme (flusso proforme P1 e P2, #103, #105, solo owner): voce di menu con il numero in attesa, pagina #/proforme con la tabella dei progetti
// che hanno la casella "proforma" vera in ClickUp (B#, progetto, cliente, totale, attività, problemi). Anteprima (P2): apre una finestra con il documento
// generato dal servizio in un iframe con sandbox vuoto (nessuno script, nessun accesso alla pagina del portale). Approva (#219): una finestra con totale e note
// facoltative; "Approva e invia" assegna il numero e manda l'email in una richiesta sola, mostrando i passi veri (GET .../avanzamento) e i secondi.
// Rifiuta: conferma, nessun numero consumato. Sotto, "Email da riprovare" (solo se c'è qualcosa): approvate la cui email non è partita o è incerta; con esito
// incerto si riprova solo confermando di aver controllato.
// "Bozze da creare": sotto la tabella delle da approvare, i progetti con lo stato ClickUp "da creare pf" (anche se di tipo done) con i dati per il controllo e il
// pulsante "Crea proforma" (conferma, poi casella proforma vera e proforma subito tra le da approvare; nessun numero consumato). Restano in tabella solo le
// bozze da creare; ciò che è a metà sta sotto, con il motivo e cosa fare in ClickUp. Spento l'interruttore del flusso
// il pulsante è disattivato e la pagina dice perché (n8n è ancora acceso).
// Le proforme da approvare si leggono da ClickUp a ogni apertura; bozze e email da riprovare vengono dalla cache salvo "Aggiorna". Niente si salva nel browser
// (#65): le note restano nel riquadro e partono con la richiesta.
// Convenzioni: prefisso pf_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Accessibilità (docs/accessibilita.md): tabella con caption e th scope, i problemi sono scritti a parole (mai solo un colore), i pulsanti disattivati
// spiegano il perché con aria-describedby, la tabella scorre in orizzontale su schermi stretti in una regione raggiungibile da tastiera. La finestra
// dell'anteprima è quella del portale (modale: titolo, fuoco sul pulsante Chiudi, Tab che non esce, Esc chiude, il fuoco torna al pulsante Anteprima); l'iframe ha
// un titolo e tabindex 0 per scorrerlo con le frecce (Tab lo lascia).
import { conNomi } from '../variabili-guida.js';

export const PROFORME = conNomi(String.raw`
// ---------------------------------------------------------------- Gestione proforme
var PF_CAMPI={pubTrackId:'pubTrackId',proforma:'proforma',pfCreata:'pf-creata',cliente:'cliente',firmatoPer:'Firmato per'};
var PF_PROBLEMI={email_mancante:'Email mancante',totale_zero:'valorepf mancante',business_non_riconosciuto:'Business non riconosciuto'};
var PF_NOTA='Approva assegna il numero e invia l’email.';
var PF_PASSI={letture:'Lettura da ClickUp',numero:'Assegnazione del numero',pdf:'Creazione del PDF',task:'Task in ClickUp',collegamenti:'Collegamenti in ClickUp',email:'Invio dell’email'};
var PF_EMAIL={non_partita:'Non partita',fallita:'Rifiutata: non partita',incerta:'Forse partita: controlla su Brevo',vecchia:'Approvata col flusso di prima',non_verificato:'Non verificata: ClickUp non risponde'};
var PF_SENZA_EMAIL='Le email non sono configurate: servono «@BREVO_API_KEY@» e «@EMAIL_MITTENTE@» in Impostazioni > Variabili.';
var PF_NOTE_MAX=2000;
function pf_campi(l){return (l||[]).map(function(k){return PF_CAMPI[k]||k;}).join(', ');}
/** Testo accessibile del numero in attesa. */
function pf_etichetta(n){return n===1?'1 proforma da approvare':n+' proforme da approvare';}
/** Conteggio per il badge della voce di menu: un errore non rompe nulla (il numero resta quello di prima). Annuncia solo quando il numero sale. */
function pf_conteggio(opz){
  if(!puo('proforme'))return Promise.resolve();
  return api('/proforme/da-approvare/conteggio',null,opz).then(function(c){
    var prima=S.badge.proforme;
    var n=c&&c.attivo&&c.configurato?(c.da_approvare||0):0;
    S.badge.proforme=n;
    if(prima!==undefined&&n>prima)annuncia('Nuove proforme da approvare. In attesa: '+n,false);
  }).catch(function(e){if(e&&e.status===401&&S.oggiVivo)segnaScaduta(e);});
}
function pf_errore(el,e,riprova){
  el.textContent='';
  var testo=e&&e.status===502?'ClickUp non risponde: riprova tra poco.':(e&&e.message?e.message:String(e));
  el.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare le proforme. '}),testo]),E('span',{class:'sp'}),btn('Riprova',riprova,'sm')]));
}
/** Avvisi sulle liste dei progetti: campi attesi mancanti, ambigui o di tipo inatteso, lista rifiutata da ClickUp. Solo nomi di campo, mai dati. */
function pf_avvisi_liste(d){
  var out=[];
  (d.liste||[]).forEach(function(l){
    var nome='Lista '+l.lista;
    if(l.stato==='campi_non_affidabili'){
      var parti=[];
      if(l.campi_mancanti.length)parti.push('mancano i campi '+pf_campi(l.campi_mancanti));
      if(l.campi_ambigui.length)parti.push('ci sono più campi con lo stesso nome: '+pf_campi(l.campi_ambigui));
      if(l.campi_incerti.length)parti.push('il tipo non è quello atteso: '+pf_campi(l.campi_incerti));
      out.push(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:nome+' non si legge. '}),parti.join('; ')+'. Per prudenza nessun progetto di questa lista viene mostrato.'])]));
    }else if(l.stato==='rifiutata'){
      out.push(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:nome+' rifiutata da ClickUp. '}),'Controlla l’id della lista in Impostazioni > Proforme.'])]));
    }
  });
  return out;
}
/** Anteprima: il documento è una pagina del servizio (GET, solo owner) mostrata in un iframe senza permessi: i dati del cliente restano nel documento, mai nella pagina del portale. */
function pf_anteprima(p,torna){
  // L'iframe non sa gestire un 401 (#112): se per l'orologio della pagina l'OTP e' scaduto (S.otpFino, calcolato da /me), prima si chiede di inserirlo. Nessuna richiesta in piu'.
  if(typeof S.otpFino==='number'&&Date.now()>=S.otpFino){riautentica({otp_richiesto:true,rifai_login:true}).then(function(ok){if(ok)pf_anteprima_apri(p,torna);});return;}
  pf_anteprima_apri(p,torna);
}
function pf_anteprima_apri(p,torna){
  var url='/dashboard/api/proforme/'+enc(p.task_id)+'/anteprima';
  var stato=E('p',{class:'mut',role:'status',text:'Caricamento dell’anteprima…'});
  var fr=E('iframe',{class:'pf-fr',src:url,sandbox:true,title:'Anteprima della proforma '+p.numero,tabindex:'0',referrerpolicy:'no-referrer'});
  var avv=E('p',{class:'pf-er',role:'status'});
  var sec=E('span',{class:'mut'}),caricata=false,dal=Date.now();
  function conta(){
    var s=Math.round((Date.now()-dal)/1000);
    if(caricata||s>180||pf_persa(stato))return;
    sec.textContent='Leggo da ClickUp… '+s+' s';
    setTimeout(conta,1000);
  }
  fr.addEventListener('load',function(){
    caricata=true;sec.textContent='';
    api('/proforme/'+enc(p.task_id)+'/avanzamento',undefined,{sfondo:true}).then(function(r){
      var a=r&&r.avanzamento;
      if(a&&a.tipo==='anteprima'&&a.esito&&!a.esito.ok)stato.textContent='Anteprima non riuscita: il motivo è nel riquadro. Chiudi e riprova.';
    }).catch(function(){});
    stato.textContent='Caricamento terminato: nel riquadro c’è l’anteprima, oppure il motivo per cui non è disponibile.';
    api('/proforme/'+enc(p.task_id)+'/anteprima/avviso',undefined,{sfondo:true}).then(function(r){
      avv.textContent=r&&r.avviso?r.avviso:'';
      // L'impronta di ciò che si è visto: Approva la rimanda e, se il progetto è cambiato, non assegna il numero.
      var viste=S.pfImpronta||(S.pfImpronta={});
      if(r&&r.impronta)viste[p.task_id]=r.impronta;else delete viste[p.task_id];
    }).catch(function(){});
  });
  modale('Anteprima proforma '+p.numero,E('div',{class:'col'},[E('p',{class:'mut',text:'Il numero è un segnaposto.'}),stato,sec,avv,fr]),torna?[{testo:'Chiudi'},{testo:'Torna ad Approva',pri:true,fn:function(){chiudiModale();torna();}}]:[{testo:'Chiudi'}]);
  conta();
  var dlg=$('#modale .sc2');
  if(dlg)dlg.classList.add('pf-ant');
}
/** Messaggio per chi legge: i codici di guasto dello strato ClickUp diventano frasi; le altre risposte del servizio sono già frasi complete (mai dati del cliente). */
function pf_msg(e){
  var m=e&&e.message?e.message:'';
  if(m==='clickup_non_disponibile')return 'ClickUp non risponde: riprova tra poco.';
  if(m==='clickup_coda_piena')return 'ClickUp è occupato: riprova tra qualche secondo.';
  return m||'Operazione non riuscita.';
}
/** Finestra di conferma con avanzamento: il pulsante principale parte una volta sola, durante l'attesa i pulsanti sono spenti e il fuoco resta sul riquadro di stato. */
function pf_conferma(titolo,testo,okTesto,vai,dopo){
  var corso=false;
  var st=E('p',{class:'pf-st mut',id:'pf-st',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'pf-er',role:'alert'});
  var no=E('button',{type:'button',class:'btn',on:{click:function(){if(!corso)chiudiModale();}},text:'Annulla'});
  var ok=E('button',{type:'button',class:'btn pri',text:okTesto});
  ok.addEventListener('click',function(){
    if(corso)return;
    corso=true;ok.disabled=true;no.disabled=true;er.textContent='';
    st.textContent='Operazione in corso… può richiedere qualche secondo.';st.focus();
    vai().then(function(r){corso=false;st.textContent='';dopo(r);},function(e){
      corso=false;ok.disabled=false;no.disabled=false;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      var chiusa=$('#modale');
      if(chiusa&&chiusa.hidden){avviso(pf_msg(e),true);if(e&&e.status===409)carica();return;} // finestra chiusa con Esc durante l'attesa: l'errore si dice con un avviso, mai in silenzio
      er.textContent=pf_msg(e);
      if(e&&e.dati&&e.dati.numero_riservato)ok.textContent='Riprova';
      if(e&&e.status===409)carica(); // il progetto non è più com'era: l'elenco si aggiorna dietro la finestra
      ok.focus();
    });
  });
  modale(titolo,E('div',{class:'col'},[E('p',{text:testo}),st,er,E('div',{class:'row w'},[no,ok])]),[]);
  no.focus(); // modale() senza azioni non sa dove mettere il fuoco: parte dal pulsante meno rischioso
}
/** La finestra di chi ha fatto la richiesta non è più a video (chiusa, o un'altra al suo posto): si parla con un avviso, senza chiudere quella degli altri. */
function pf_persa(nodo){var m=$('#modale');return nodo.isConnected===false||Boolean(m&&m.hidden);}
/** Area delle note: facoltative, solo nel corpo dell'email. */
function pf_note(valore,salvate,riprova){
  var area=E('textarea',{id:'pf-note',rows:'5',maxlength:String(PF_NOTE_MAX),'aria-describedby':'pf-note-h'});
  if(valore)area.value=valore;
  return {area:area,el:[campo('Note per il cliente (facoltative)',area,'l'),E('p',{class:'mut',id:'pf-note-h',text:'Le note vanno solo nell’email, non nel PDF.'+(!riprova||valore?'':salvate?' Vuoto: restano quelle di prima.':' Nessuna nota salvata.')})]};
}
/** I passi di Approva con il loro stato: fatto, in corso, da fare. La fase 'fine' = tutti fatti. */
function pf_passi(lista,fase){
  var ordine=Object.keys(PF_PASSI),i=fase==='fine'?ordine.length:ordine.indexOf(fase);
  lista.textContent='';lista.hidden=false;
  ordine.forEach(function(k,j){lista.appendChild(E('li',{class:j===i?'':'mut',text:PF_PASSI[k]+': '+(j<i?'fatto':j===i?'in corso':'da fare')}));});
}
/** Passi e secondi, ogni 1,5 secondi, finché non si chiama ferma. Il lettore di schermo sente solo il cambio di passo. Dopo una connessione persa
 *  attendi(dopo) continua a leggere finché c'è un esito (dopo(null) se il servizio non sta facendo nulla o non risponde per 10 minuti). */
function pf_segui(taskId,st,sec,lista){
  var vivo=true,dal=Date.now(),ultimo='',dopo=null,vuoti=0;
  pf_passi(lista,'letture');
  function chiudi(esito){vivo=false;sec.textContent='';if(dopo)dopo(esito);}
  function giro(){
    if(!vivo)return;
    sec.textContent=Math.round((Date.now()-dal)/1000)+' s';
    api('/proforme/'+enc(taskId)+'/avanzamento',undefined,{sfondo:true}).then(function(r){
      var a=r&&r.avanzamento;
      if(!vivo)return;
      if(!a||a.tipo!=='approva'){if(dopo&&++vuoti>=3)chiudi(null);return;}
      vuoti=0;
      if(a.fase==='fine'){if(dopo){if(a.esito&&a.esito.ok)pf_passi(lista,'fine');chiudi(a.esito||null);}return;}
      pf_passi(lista,a.fase);
      var t=(a.numero?'Numero '+a.numero+'. ':'')+(PF_PASSI[a.fase]||'Operazione in corso')+'…';
      if(t!==ultimo){ultimo=t;st.textContent=t;}
    }).catch(function(){}).then(function(){
      if(!vivo)return;
      if(dopo&&Date.now()-dal>600000){chiudi(null);return;}
      setTimeout(giro,1500);
    });
  }
  setTimeout(giro,1500);
  return {ferma:function(){vivo=false;sec.textContent='';},attendi:function(f){dopo=f;}};
}
/** Esito di Approva: con l'email partita basta un avviso, altrimenti resta una finestra con "Riprova email". */
function pf_esito(taskId,r,note,nodo){
  var persa=pf_persa(nodo),chiudi=function(){if(!persa)chiudiModale();};
  var testa='Proforma '+r.numero+' approvata';
  var m=r.email||{};
  if(m.esito==='inviata'){chiudi();avviso(testa+'. Email inviata.');return;}
  if(m.esito==='gia_inviata'){chiudi();avviso(testa+'. L’email risultava già inviata.');return;}
  if(m.esito==='non_prevista'){chiudi();avviso(testa+'. Nessuna email da qui: in ClickUp è già avanti.');return;}
  var testo=m.esito==='incerta'?testa+', ma l’email potrebbe essere partita: controlla su Brevo prima di riprovare.':testa+', email non partita: '+(m.messaggio||'riprova tra poco.');
  if(persa){avviso(testo,true);return;}
  var no=E('button',{type:'button',class:'btn',text:'Chiudi',on:{click:function(){chiudiModale();}}});
  var si=E('button',{type:'button',class:'btn pri',text:'Riprova email',on:{click:function(){pf_riprova({task_id:taskId,numero:r.numero,esito:m.esito==='incerta'?'incerta':'non_partita',ultimo:m.ultimo||null,note_salvate:Boolean(note)},note);}}});
  modale(testa,E('div',{class:'col'},[E('p',{role:'alert',text:testo}),E('div',{class:'row w'},[no,si])]),[]);
  no.focus();
}
/** Approva e invia in un passo: totale, note facoltative, avanzamento vero. */
function pf_approva(p){
  var emailOk=S.pfEmailOk!==false,corso=false;
  function vista(){return S.pfImpronta?S.pfImpronta[p.task_id]:null;}
  var bozze=S.pfNote||(S.pfNote={}),mandate=S.pfNoteMandate||(S.pfNoteMandate={});
  var n=pf_note(bozze[p.task_id]||'',false);
  var passi=E('ul',{class:'pf-passi',hidden:true});
  var st=E('p',{class:'pf-st mut',id:'pf-st',role:'status','aria-live':'polite',tabindex:'-1'});
  var sec=E('span',{class:'mut'});
  var er=E('p',{class:'pf-er',id:'pf-er',role:'alert'});
  var no=E('button',{type:'button',class:'btn',text:'Annulla',on:{click:function(){if(!corso)chiudiModale();}}});
  var ok=E('button',{type:'button',class:'btn pri',text:'Approva e invia'});
  // Dall'anteprima si torna qui: le note restano.
  function anteprima(){if(corso)return;bozze[p.task_id]=n.area.value;chiudiModale();pf_anteprima(p,function(){pf_approva(p);});}
  var apri=E('div',{class:'row w'},[vista()?null:E('span',{class:'mut',text:'Anteprima non aperta.'}),E('button',{type:'button',class:'btn sm',text:'Apri anteprima',on:{click:anteprima}})]);
  if(!emailOk){ok.disabled=true;ok.setAttribute('aria-describedby','pf-email-h');}
  ok.addEventListener('click',function(){
    if(corso||ok.disabled||!emailOk)return;
    corso=true;ok.disabled=true;no.disabled=true;er.textContent='';st.textContent='Operazione in corso…';st.focus();
    var note=n.area.value.trim()?n.area.value:'';
    var corpo={};
    // Vuoto dopo averle mandate = note cancellate: si dice al servizio, che le aveva tenute.
    if(note){corpo.note=note;mandate[p.task_id]=true;}else if(mandate[p.task_id])corpo.note='';
    bozze[p.task_id]=n.area.value;
    var impronta=vista();
    if(impronta)corpo.impronta=impronta;
    var seguito=pf_segui(p.task_id,st,sec,passi);
    function fine(){seguito.ferma();corso=false;ok.disabled=false;no.disabled=false;st.textContent='';}
    function mostra(testo){
      if(pf_persa(er)){avviso(testo,true);return;} // finestra chiusa durante l'attesa: mai in silenzio
      er.textContent=testo;ok.focus();
    }
    function dimentica(){delete bozze[p.task_id];delete mandate[p.task_id];}
    chiama('POST','/proforme/'+enc(p.task_id)+'/approva',corpo).then(function(r){
      fine();if(S.pfImpronta)delete S.pfImpronta[p.task_id];
      dimentica();pf_passi(passi,'fine');carica();pf_esito(p.task_id,r,note,er);
    },function(e){
      if(e&&!e.status){
        // Connessione persa: la richiesta può essere andata avanti. Si continua a chiedere al servizio finché c'è un esito.
        corso=false;no.disabled=false;
        st.textContent='Connessione persa: continuo a controllare…';
        seguito.attendi(function(x){
          st.textContent='';carica();
          if(x&&x.ok){dimentica();mostra('La proforma '+x.numero+' risulta approvata'+(x.email==='inviata'?' e l’email è partita.':': controlla “Email da riprovare”.'));return;}
          ok.disabled=false;
          mostra((x?'Approvazione non riuscita':'Esito non disponibile')+': controlla l’elenco prima di riprovare.');
        });
        return;
      }
      fine();
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      if(e.dati&&e.dati.numero_riservato)ok.textContent='Riprova';
      if(e.dati&&e.dati.codice==='cambiata_dopo_anteprima'){
        if(S.pfImpronta)delete S.pfImpronta[p.task_id];
        er.textContent='';
        if(pf_persa(er)){avviso(pf_msg(e),true);return;}
        er.appendChild(T(pf_msg(e)+' '));
        er.appendChild(E('button',{type:'button',class:'btn sm',text:'Apri anteprima',on:{click:anteprima}}));
        return;
      }
      mostra(pf_msg(e));
      if(e.status===409)carica(); // il progetto non è più com'era: l'elenco si aggiorna dietro la finestra
    });
  });
  modale('Approva la proforma '+p.numero,E('div',{class:'col'},[
    E('p',{text:'Totale: '+euro2(p.totale)+'. Assegna il numero, che poi non si toglie, e invia l’email al cliente con il PDF, copia all’amministrazione.'}),
    apri
  ].concat(n.el).concat([emailOk?null:E('p',{class:'pf-er',id:'pf-email-h',text:PF_SENZA_EMAIL}),st,sec,passi,er,E('div',{class:'row w'},[no,ok])])),[]);
  no.focus(); // si parte dal pulsante meno rischioso
}
/** "Riprova email" di una proforma già approvata. Con l'esito incerto serve confermare di aver controllato che non sia partita. */
function pf_riprova(x,note){
  var emailOk=S.pfEmailOk!==false,corso=false,ultimo=x.ultimo,serve=x.esito==='incerta'||x.esito==='vecchia';
  var n=pf_note(note,x.note_salvate,true),mandata=Boolean(note);
  var cb=E('input',{type:'checkbox',id:'pf-conf'});
  var conf=E('div',{hidden:!serve},E('label',{class:'row w'},[cb,T('Ho controllato su Brevo: l’email non è partita.')]));
  var st=E('p',{class:'pf-st mut',id:'pf-nst',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'pf-ner',role:'alert'});
  var no=E('button',{type:'button',class:'btn',text:'Chiudi',on:{click:function(){if(!corso)chiudiModale();}}});
  var ok=E('button',{type:'button',class:'btn pri',text:'Riprova email'});
  if(!emailOk){ok.disabled=true;ok.setAttribute('aria-describedby','pf-email-h');}
  function mostra(testo){
    if(pf_persa(er)){avviso(testo,true);return;}
    er.textContent=testo;ok.focus();
  }
  ok.addEventListener('click',function(){
    if(corso||!emailOk)return;
    er.textContent='';
    if(serve&&!cb.checked){er.textContent='Prima conferma di aver controllato.';cb.focus();return;}
    corso=true;ok.disabled=true;no.disabled=true;st.textContent='Invio dell’email in corso…';st.focus();
    var corpo={ultimo:ultimo};
    // Campo precompilato e svuotato: nota cancellata.
    if(n.area.value.trim()){corpo.note=n.area.value;mandata=true;}else if(mandata)corpo.note='';
    if(serve)corpo.conferma_incerto=true;
    chiama('POST','/proforme/'+enc(x.task_id)+'/riprova-email',corpo).then(function(r){
      corso=false;ok.disabled=false;no.disabled=false;st.textContent='';
      var m=r.email||{},persa=pf_persa(er),chiudi=function(){if(!persa)chiudiModale();};
      carica();
      if(m.esito==='inviata'){chiudi();avviso('Email inviata: proforma '+r.numero+'.');return;}
      if(m.esito==='gia_inviata'){chiudi();avviso('La proforma '+r.numero+' risultava già inviata: nessuna email nuova.');return;}
      ultimo=m.ultimo||null;serve=m.esito==='incerta';cb.checked=false;conf.hidden=!serve;
      mostra(m.messaggio||'L’email non è partita.');
    },function(e){
      corso=false;ok.disabled=false;no.disabled=false;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      if(e&&e.dati&&e.dati.codice==='conferma_richiesta'){serve=true;conf.hidden=false;}
      mostra(e&&!e.status?'Connessione persa: controlla l’elenco prima di riprovare.':pf_msg(e));
      if(!e||!e.status||e.status===409)carica();
    });
  });
  modale('Email della proforma '+x.numero,E('div',{class:'col'},n.el.concat([conf,emailOk?null:E('p',{class:'pf-er',id:'pf-email-h',text:PF_SENZA_EMAIL}),st,er,E('div',{class:'row w'},[no,ok])])),[]);
  n.area.focus();
}
function pf_rifiuta(p){
  pf_conferma('Rifiuta la proforma '+p.numero,'La casella proforma del progetto viene tolta in ClickUp. Non si consuma nessun numero e non si crea nessun documento.','Rifiuta',
    function(){return chiama('POST','/proforme/'+enc(p.task_id)+'/rifiuta',{});},
    function(){chiudiModale();avviso('Proforma rifiutata: nessun numero consumato.');carica();});
}
function pf_riga(p){
  var etichette=(p.problemi||[]).map(function(k){return PF_PROBLEMI[k]||k;});
  var az=E('div',{class:'row w'},[
    E('button',{type:'button',class:'btn sm','aria-label':'Anteprima proforma '+p.numero,'aria-haspopup':'dialog',on:{click:function(){pf_anteprima(p);}},text:'Anteprima'})
  ].concat([['Approva',pf_approva],['Rifiuta',pf_rifiuta]].map(function(a){
    return E('button',{type:'button',class:'btn sm','aria-label':a[0]+' proforma '+p.numero,'aria-haspopup':'dialog','aria-describedby':'pf-nota',on:{click:function(){a[1](p);}},text:a[0]});
  })));
  return E('tr',{'data-id':p.task_id},[
    E('td',{class:'nb'},E('b',{text:p.numero})),
    E('td',{text:p.progetto}),
    E('td',null,p.cliente?T(p.cliente):E('span',{class:'mut',text:'non letto da ClickUp'})),
    E('td',{class:'n num',text:euro2(p.totale)}),
    E('td',null,[puntoBiz(p.attivita),p.attivita_nome||nomeBiz(p.attivita)]),
    E('td',null,etichette.length?E('div',{class:'row w'},etichette.map(function(t){return tag(t,'ambra');})):E('span',{class:'mut',text:'Nessuno'})),
    E('td',null,az)
  ]);
}
/** Riga di "Email da riprovare": proforma con il numero già assegnato la cui email non risulta partita. */
function pf_riga_email(x){
  var az=x.esito==='non_verificato'?E('span',{class:'mut',text:'Riprova più tardi'}):E('button',{type:'button',class:'btn sm','aria-label':'Riprova email della proforma '+x.numero,'aria-haspopup':'dialog',on:{click:function(){pf_riprova(x,'');}},text:'Riprova email'});
  return E('tr',{'data-id':x.task_id},[
    E('td',{class:'nb'},E('b',{text:x.numero})),
    E('td',{text:giorno(x.data)}),
    E('td',null,[puntoBiz(x.attivita),nomeBiz(x.attivita)]),
    E('td',{class:'n num',text:euro2(x.totale)}),
    E('td',null,tag(PF_EMAIL[x.esito]||x.esito,'ambra')),
    E('td',null,az)
  ]);
}
/** La sezione compare solo se c'è qualcosa da riprovare. */
function pf_disegna_email(pg,d){
  S.pfEmailOk=d.email_configurata;
  if(!d.attivo||!d.configurato||!d.documenti.length)return;
  var tab=E('table',{class:'tbl pf-t'},[
    E('caption',{class:'sr',text:'Email di proforme da riprovare'}),
    E('thead',null,E('tr',null,[['N.',0],['Data',0],['Attività',0],['Totale',1],['Email',0],['Azioni',0]].map(function(h){return E('th',{scope:'col',class:h[1]?'n':'',text:h[0]});}))),
    E('tbody',null,d.documenti.map(pf_riga_email))
  ]);
  var avv=d.email_configurata?[]:[E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Email non configurate. '}),PF_SENZA_EMAIL])])];
  pg.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},[E('h2',{class:'pf-h2',text:'Email da riprovare'}),E('span',{class:'sp'}),E('span',{class:'mut',text:String(d.documenti.length)})])
  ].concat(avv).concat([
    E('div',{class:'scroll pf-scorri',role:'region','aria-label':'Tabella delle email da riprovare',tabindex:'0'},tab)
  ])));
}
function pf_disegna_approvare(pg,d){
  if(!d.attivo){pg.appendChild(vuoto('Il flusso proforme è spento','Si accende da Impostazioni > Variabili, «@PROFORME_FLUSSO_ATTIVO@».','fatture'));return;}
  if(!d.configurato){pg.appendChild(vuoto('Flusso proforme non configurato','Servono ClickUp e la lista dei progetti di almeno un’attività, da scegliere in Impostazioni > Proforme.','fatture'));return;}
  pf_avvisi_liste(d).forEach(function(n){pg.appendChild(n);});
  if(d.vecchio)pg.appendChild(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: i dati vengono dalla memoria e potrebbero non essere aggiornati.'}));
  if(!d.proforme.length){pg.appendChild(vuoto('Nessuna proforma da approvare','Compaiono qui i progetti con la casella proforma attiva, un pubTrackId e un cliente collegato.','fatture'));return;}
  var somma=d.proforme.reduce(function(s,p){return s+p.totale;},0);
  var corpo=E('tbody',null,d.proforme.map(pf_riga));
  var tab=E('table',{class:'tbl pf-t'},[
    E('caption',{class:'sr',text:'Proforme da approvare'}),
    E('thead',null,E('tr',null,['N.','Progetto','Cliente'].map(function(h){return E('th',{scope:'col',text:h});}).concat([E('th',{scope:'col',class:'n',text:'Totale'})]).concat(['Attività','Problemi','Azioni'].map(function(h){return E('th',{scope:'col',text:h});})))),
    corpo
  ]);
  pg.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},[pf_etichetta(d.proforme.length),E('span',{class:'sp'}),E('span',{class:'mut',text:'Totale '+euro2(somma)})]),
    E('p',{class:'mut pf-nota',id:'pf-nota',text:PF_NOTA}),
    E('div',{class:'scroll pf-scorri',role:'region','aria-label':'Tabella delle proforme da approvare',tabindex:'0'},tab)
  ]));
  annuncia(pf_etichetta(d.proforme.length),false);
}
/** Messaggio dopo "Crea proforma": dice se il progetto è già tra le da approvare o se la casella era già a posto (nessuna scrittura). */
function pf_crea_esito(r){
  if(r&&r.esito==='gia_creata')return 'La proforma di questo progetto risulta già creata: nessuna scrittura.';
  if(r&&r.esito==='gia_richiesta')return 'La casella proforma era già attiva: il progetto è tra le proforme da approvare.';
  if(r&&r.in_elenco===true)return 'Proforma creata: il progetto è tra le proforme da approvare. Il numero si assegna con Approva.';
  return 'Casella proforma attivata in ClickUp. Se il progetto non compare tra le proforme da approvare, aggiorna l’elenco.';
}
function pf_crea(b){
  pf_conferma('Crea la proforma di '+b.progetto,'Il progetto va tra le proforme da approvare. Il numero si assegna solo con Approva. Totale: '+euro2(b.totale)+'.','Crea proforma',
    function(){return chiama('POST','/proforme/'+enc(b.task_id)+'/crea',{});},
    function(r){chiudiModale();avviso(pf_crea_esito(r));carica();});
}
function pf_riga_bozza(b,spento){
  var etichette=(b.problemi||[]).map(function(k){return PF_PROBLEMI[k]||k;});
  var crea=E('button',{type:'button',class:'btn sm pri','aria-label':'Crea proforma di '+b.progetto,'aria-haspopup':'dialog',on:{click:function(){pf_crea(b);}},text:'Crea proforma'});
  if(spento){crea.disabled=true;crea.setAttribute('aria-describedby','pf-bozze-spento');}
  return E('tr',{'data-id':b.task_id},[
    E('td',{text:b.progetto}),
    E('td',null,b.cliente?T(b.cliente):E('span',{class:'mut',text:'non letto da ClickUp'})),
    E('td',{class:'n num',text:euro2(b.firmato_per)}),
    E('td',{class:'n num'},b.valorepf===null||b.valorepf===undefined?E('span',{class:'mut',text:'mancante'}):T(euro2(b.valorepf))),
    E('td',{class:'n num',text:euro2(b.totale)}),
    E('td',null,[puntoBiz(b.attivita),b.attivita_nome||nomeBiz(b.attivita)]),
    E('td',null,etichette.length?E('div',{class:'row w'},etichette.map(function(t){return tag(t,'ambra');})):E('span',{class:'mut',text:'Nessuno'})),
    E('td',null,crea)
  ]);
}
/** Progetti "da creare pf" che da qui non si possono creare: nome, motivo e cosa fare in ClickUp. Nessun pulsante. */
function pf_note_bozze(note){
  if(!note.length)return [];
  return [E('p',{class:'mut pf-nota',id:'pf-bozze-altri',text:'Da sistemare in ClickUp:'}),E('ul',{class:'mut pf-altri','aria-labelledby':'pf-bozze-altri'},note.map(function(x){return E('li',{text:x.progetto+': '+x.motivo+'. Cosa fare: '+x.cosa+'.'});}))];
}
/** Sezione "Bozze da creare": progetti nello stato "da creare pf" da controllare e avviare. b nullo = la lettura non è riuscita (si dice, con "Riprova"). */
function pf_disegna_bozze(pg,b,avvisiListe){
  var titolo=E('h2',{class:'pf-h2',text:'Bozze da creare'});
  if(!b){var c=E('div');pg.appendChild(c);pf_errore(c,{message:'Le bozze da creare non si leggono.'},function(){carica();});return;}
  if(!b.configurato)return;
  if(avvisiListe)pf_avvisi_liste(b).forEach(function(n){pg.appendChild(n);});
  var spento=!b.attivo;
  var righe=b.bozze||[];
  var testa=E('div',{class:'h'},[titolo,E('span',{class:'sp'}),E('span',{class:'mut',text:righe.length===1?'1 bozza':righe.length+' bozze'})]);
  var avv=spento?[E('p',{class:'err',id:'pf-bozze-spento',role:'status'},[I('allarme'),E('span',null,[E('b',{text:'Flusso proforme spento. '}),'Spegni prima n8n, poi accendi da Impostazioni > Variabili, «@PROFORME_FLUSSO_ATTIVO@».'])])]:[];
  var altri=pf_note_bozze(b.note||[]);
  if(b.vecchio)avv.push(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: i dati vengono dalla memoria e potrebbero non essere aggiornati.'}));
  if(!righe.length){pg.appendChild(E('div',{class:'card sp0'},[testa].concat(avv).concat([E('p',{class:'mut pf-nota',text:'Nessuna bozza da creare.'})]).concat(altri)));return;}
  var tab=E('table',{class:'tbl pf-t'},[
    E('caption',{class:'sr',text:'Bozze di proforma da creare'}),
    E('thead',null,E('tr',null,[['Progetto',0],['Cliente',0],['Firmato per',1],['valorepf',1],['Totale',1],['Attività',0],['Problemi',0],['Azioni',0]].map(function(h){return E('th',{scope:'col',class:h[1]?'n':'',text:h[0]});}))),
    E('tbody',null,righe.map(function(x){return pf_riga_bozza(x,spento);}))
  ]);
  pg.appendChild(E('div',{class:'card sp0'},[testa].concat(avv).concat([E('div',{class:'scroll pf-scorri',role:'region','aria-label':'Tabella delle bozze da creare',tabindex:'0'},tab)]).concat(altri)));
}
function pf_disegna(d,di,bz){
  var pg=pagina('Gestione proforme',[btn('Aggiorna',function(){S.pfFresco=true;carica();},'','riapri','Aggiorna')]);
  pf_disegna_approvare(pg,d);
  pf_disegna_bozze(pg,bz,!d.attivo);
  if(di)pf_disegna_email(pg,di);
  else{var c=E('div');pg.appendChild(c);pf_errore(c,{message:'Le email da riprovare non si leggono.'},function(){carica();});}
}
function proformePagina(){
  if(!puo('proforme')){var p0=pagina('Gestione proforme');p0.appendChild(vuoto('Non disponibile per il tuo ruolo','','lucchetto'));return Promise.resolve();}
  // Solo le proforme da approvare si rileggono sempre da ClickUp; il resto viene dalla cache, salvo dopo "Aggiorna".
  var altre=S.pfFresco?{fresco:'1'}:{};
  S.pfFresco=false;
  return api('/proforme/da-approvare',{fresco:'1'}).then(function(d){
    S.badge.proforme=d.attivo&&d.configurato?d.totale:0;
    // Bozze ed email da riprovare: un guasto lì non toglie la tabella delle proforme da approvare (si dice sotto, con "Riprova").
    return api('/proforme/bozze',altre).catch(function(e){if(e&&e.status===401)throw e;return null;}).then(function(bz){
      return api('/proforme/email-da-riprovare',altre).catch(function(e){if(e&&e.status===401)throw e;return null;}).then(function(di){
        pf_disegna(d,di,bz);
        menu();
        sdi_approvate(); // fattura (#111.1): sotto l'elenco, le proforme approvate da incassare e fatturare (modulo sdi_, src/ui/fattura-sdi.ts)
      });
    });
  }).catch(function(e){
    if(e&&e.dati&&e.dati.rifai_login){riautentica(e.dati);return;} // OTP scaduto (#112): si apre la riautenticazione, non l'errore generico
    var pg=pagina('Gestione proforme');
    var c=E('div');pg.appendChild(c);
    pf_errore(c,e,function(){carica();});
  });
}
`);

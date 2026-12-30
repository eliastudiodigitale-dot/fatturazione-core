// Flusso fattura (#111.1, #113, #219): "Segna come pagata" e "Inviata SDI" sulle proforme approvate, che non hanno ancora la fattura. Due posti: il dettaglio di una proforma
// in Fatturazione (blocco "Dopo l'invio della proforma") e, nella pagina Proforme, la tabella "Approvate, da incassare e fatturare". Le rotte sono in
// src/api-fattura-sdi.ts: POST /documenti/:ref/segna-pagata e /segna-sdi (permessi fatturePagamenti e fattureScrive: owner e amministrazione).
// Convenzioni: prefisso sdi_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Accessibilità (docs/accessibilita.md): finestre del portale (titolo, fuoco, Esc), campo data con etichetta e limite massimo, errori in una regione alert, avanzamento in una
// regione status, pulsanti spenti durante la richiesta, pulsanti della tabella con il numero nel nome accessibile. Nessun dato del cliente nella pagina oltre al nome già letto
// da ClickUp per l'elenco dei documenti (S3-D).
export const FATTURA_SDI = String.raw`
// ---------------------------------------------------------------- Fatturazione: dopo l'invio della proforma
/** Errori del servizio (campo codice) che meritano una frase più chiara di quella del server; gli altri mostrano il messaggio del servizio, già in italiano. */
var SDI_PAGINA=100; // righe per richiesta della tabella "Approvate": nessun tetto, le altre si caricano con "Carica altre"
var SDI_ERRORI={
  data_futura:'La data non può essere futura.',
  data_non_valida:'La data non è valida: scegli un giorno del calendario.',
  documento_in_lavorazione:'Un altro lavoro sta già lavorando su questo documento: riprova tra qualche secondo.'
};
function sdi_errore(e){
  var c=e&&e.dati&&e.dati.codice;
  if(c&&SDI_ERRORI[c])return SDI_ERRORI[c];
  if(e&&e.status===502)return 'ClickUp non risponde: riprova tra poco.'+(e.dati&&e.dati.numero_riservato?' Il numero è già riservato: si riprende dallo stesso numero.':'');
  return e&&e.message?e.message:'Operazione non riuscita.';
}
/**
 * Finestra di un passo del flusso fattura: campo data (oggi, mai futura), spiegazione, avanzamento e errori dentro la finestra (anche 422 e 502, che dicono se il numero è già
 * riservato). Il pulsante parte una volta sola; se l'OTP è scaduto si apre il popup sopra la finestra e la richiesta riparte (chiama, #213). Dopo il successo si ricarica la pagina (riapre il dettaglio se era aperto).
 */
function sdi_finestra(titolo,spiega,etichettaData,okTesto,url,d,fatto){
  var oggi=fat_oggi(),corso=false;
  var dt=inp('sdi-data',oggi,'date',{max:oggi,required:'required','aria-describedby':'sdi-h'});
  var st=E('p',{class:'pf-st mut',id:'sdi-st',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'sdi-er',role:'alert'});
  var no=E('button',{type:'button',class:'btn',text:'Annulla',on:{click:function(){if(!corso)chiudiModale();}}});
  var ok=E('button',{type:'button',class:'btn pri',text:okTesto});
  ok.addEventListener('click',function(){
    if(corso)return;
    var v=val('sdi-data');
    er.textContent='';dt.removeAttribute('aria-invalid');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(v)){er.textContent='Scegli la data.';dt.setAttribute('aria-invalid','true');dt.focus();return;}
    if(v>fat_oggi()){er.textContent=SDI_ERRORI.data_futura;dt.setAttribute('aria-invalid','true');dt.focus();return;}
    corso=true;ok.disabled=true;no.disabled=true;st.textContent='Operazione in corso… può richiedere qualche secondo.';st.focus();
    chiama('POST',url,{data:v}).then(function(r){
      corso=false;chiudiModale();avviso(fatto(r));fat_ricarica(d.ref);
    },function(e){
      corso=false;ok.disabled=false;no.disabled=false;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      var viva=$('#modale');
      if(viva&&viva.hidden){avviso(sdi_errore(e),true);return;} // finestra chiusa con Esc durante l'attesa: l'errore non si perde
      er.textContent=sdi_errore(e);
      if(e&&e.dati&&e.dati.numero_riservato)ok.textContent='Riprova';
      ok.focus();
    });
  });
  modale(titolo,E('div',{class:'col'},[
    E('p',{text:spiega}),
    campo(etichettaData,dt),
    E('p',{class:'mut',id:'sdi-h',text:'Di solito è oggi. Non può essere futura.'}),
    st,er,
    E('div',{class:'row w'},[no,ok])
  ]),[]);
  dt.focus();
}
/** Segna come pagata: la task passa da "pf inviata" a "pagata" con la data di incasso. Nel DB l'incasso entra quando nasce la fattura. */
function sdi_pagata(d){
  sdi_finestra('Segna come pagata: '+fat_nomeDoc(d),
    'Segna la proforma pagata in ClickUp. Il numero di fattura arriva con "Inviata SDI".',
    'Data di incasso','Segna come pagata','/documenti/'+enc(d.ref)+'/segna-pagata',d,
    function(r){return r.gia_completa?'Era già segnata pagata.':'Proforma '+r.numero+' segnata pagata.';});
}
/** Inviata SDI: assegna il numero di fattura e porta la task a "completato". L'importo è quello della proforma. */
function sdi_inviata(d){
  sdi_finestra('Inviata SDI: '+fat_nomeDoc(d),
    'Assegna il prossimo numero alla fattura di '+euro2(Number(d.totale))+': il numero non si toglie più.',
    'Data della fattura','Inviata SDI','/documenti/'+enc(d.ref)+'/segna-sdi',d,
    function(r){return r.gia_completa?'Fattura '+r.numero+' già a posto.':'Fattura '+r.numero+' segnata inviata allo SDI.';});
}
/**
 * Una proforma approvata che aspetta ancora un passo: senza fattura, oppure con la fattura già riservata o creata ma non ancora inviata allo SDI (un guasto di ClickUp a metà:
 * il numero è riservato e si riprende da lì, #4). Con la fattura già inviata allo SDI non c'è più niente da fare da qui.
 */
function sdi_daFatturare(d){
  if(d.tipo!=='proforma'||d.stato!=='creato'||!d.clickup_task_id)return false;
  if(sdi_inCorso(d))return true;
  // Presa da ClickUp: solo se lì è "pf inviata" o "pagata".
  if(d.fonte==='storico'&&d.gruppo!=='da_pagare'&&d.gruppo!=='pagato')return false;
  // Già fatturata o annullata in ClickUp: nessun passo da proporre, anche se il DB non è ancora aggiornato.
  return !d.fattura_collegata&&!(d.clickup&&(d.clickup.fatturata||d.clickup.annullata));
}
/** La fattura di questa proforma ha già il numero ma il passo non è finito (stato riservato o creato). */
function sdi_inCorso(d){
  var f=d.fattura_collegata;
  return Boolean(f)&&(f.stato==='riservato'||f.stato==='creato');
}
/**
 * Pulsanti dei passi, secondo i permessi: "Segna come pagata" (fatturePagamenti) e "Inviata SDI" (fattureScrive). Con il numero già riservato resta solo
 * "Riprendi". Nell'elenco della pagina Proforme (inElenco) c'è un passo alla volta: da incassare = "Annulla" e "Segna come pagata", pagata = "Inviata SDI".
 */
function sdi_pulsanti(d,inElenco){
  var az=[];
  if(sdi_inCorso(d)){
    if(puo('fattureScrive'))az.push(E('button',{type:'button',class:'btn pri sm','aria-label':'Riprendi la fattura '+d.fattura_collegata.numero+'/'+d.fattura_collegata.anno+' della proforma '+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){sdi_inviata(d);}},text:'Riprendi'}));
    return az;
  }
  var pagata=d.gruppo==='pagato'||Boolean(d.clickup&&d.clickup.pagata);
  if(inElenco&&!pagata&&sdi_annullabile(d))az.push(E('button',{type:'button',class:'btn sm','aria-label':'Annulla proforma '+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){sdi_annulla(d,false);}},text:'Annulla'}));
  // Su una bozza "Segna come pagata" non si offre: il servizio la accetta solo da "pf inviata".
  if(puo('fatturePagamenti')&&d.gruppo!=='bozza'&&!(inElenco?pagata:d.clickup&&d.clickup.pagata))az.push(E('button',{type:'button',class:'btn sm','aria-label':'Segna come pagata: proforma '+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){sdi_pagata(d);}},text:'Segna come pagata'}));
  if(puo('fattureScrive')&&(!inElenco||pagata))az.push(E('button',{type:'button',class:'btn pri sm','aria-label':'Inviata SDI: proforma '+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){sdi_inviata(d);}},text:'Inviata SDI'}));
  return az;
}
/** Blocco del dettaglio di una proforma approvata: cosa fare dopo l'invio. Niente blocco per le fatture, le proforme annullate o già inviate allo SDI, né senza permesso. */
function sdi_blocco(d){
  if(!sdi_daFatturare(d))return null;
  var az=sdi_pulsanti(d);
  if(!az.length)return null;
  var testo=sdi_inCorso(d)?'Numero '+d.fattura_collegata.numero+'/'+d.fattura_collegata.anno+' già assegnato: Riprendi usa lo stesso.':'';
  return E('div',{class:'col'},[
    E('div',{class:'cap',text:'Dopo l’invio della proforma'}),
    testo?E('p',{class:'mut',text:testo}):null,
    E('div',{class:'row w'},az)
  ]);
}

// ---------------------------------------------------------------- Annullo di una proforma (#111.4, #122)
/** Motivi dell'annullo: stessi codici del servizio (src/proforma-annullo.ts, MOTIVI_ANNULLO: un test li confronta). */
var ANN_MOTIVI=[['errore_importi','Errore negli importi'],['cliente_sbagliato','Cliente sbagliato'],['lavoro_annullato','Lavoro annullato'],['doppione','Doppione'],['altro','Altro']];
var ANN_NOTA_MAX=200;
/** "codice" o "codice: nota" (come lo salva il servizio) in una frase leggibile: l'etichetta del motivo, poi l'eventuale nota. */
function sdi_annulloTesto(s){
  var t=String(s||''),i=t.indexOf(': '),cod=i<0?t:t.slice(0,i),nota=i<0?'':t.slice(i+2);
  var m=ANN_MOTIVI.filter(function(x){return x[0]===cod;})[0];
  if(!m)return t; // annulli fatti prima (testo libero)
  return m[1]+(nota?' · '+nota:'');
}
/**
 * Annulla proforma (solo owner, OTP recente): motivo da elenco, nota facoltativa di 200 caratteri (niente nomi né dati dei clienti), nessun numero torna libero.
 * Con ripeti (proforma già annullata) la stessa richiesta rifà solo il passo ClickUp: nessun motivo da scegliere.
 * Il servizio può annullare nel DB e non riuscire con ClickUp: lo dice la risposta (clickup non_aggiornato + messaggio) e la finestra resta aperta con l'avviso.
 */
function sdi_annulla(d,ripeti){
  var corso=false;
  var mt=E('select',{id:'ann-motivo','aria-describedby':'ann-h ann-er'});
  ANN_MOTIVI.forEach(function(m){mt.appendChild(E('option',{value:m[0],text:m[1]}));});
  var nota=inp('ann-nota','','text',{maxlength:String(ANN_NOTA_MAX),'aria-describedby':'ann-nota-h ann-er'});
  var st=E('p',{class:'pf-st mut',id:'ann-st',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'ann-er',role:'alert'});
  var no=E('button',{type:'button',class:'btn',text:'Chiudi',on:{click:function(){if(!corso)chiudiModale();}}});
  var ok=E('button',{type:'button',class:'btn pri',text:ripeti?'Riprova ClickUp':'Annulla proforma'});
  ok.addEventListener('click',function(){
    if(corso)return;
    er.textContent='';
    corso=true;ok.disabled=true;no.disabled=true;st.textContent=ripeti?'Aggiornamento di ClickUp in corso…':'Annullo in corso… può richiedere qualche secondo.';st.focus();
    var corpo={motivo:ripeti?'altro':mt.value};
    if(!ripeti&&nota.value.trim())corpo.nota=nota.value.trim();
    chiama('POST','/documenti/'+enc(d.ref)+'/annulla',corpo).then(function(r){
      corso=false;st.textContent='';no.disabled=false;
      fat_ricarica(d.ref);
      if(r.clickup==='non_aggiornato'||r.messaggio){
        // L'annullo c'è, ClickUp no o resta qualcosa da fare a mano: il messaggio resta nella finestra finché non lo si chiude.
        ok.hidden=true;er.textContent=r.messaggio||'La proforma è annullata, ma ClickUp non è stato aggiornato.';no.focus();
        return;
      }
      chiudiModale();
      avviso(r.gia_annullata?'ClickUp aggiornato per '+fat_nomeDoc(d)+'.':fat_nomeDoc(d)+' annullata.'+(d.fonte==='storico'?'':' Per rifarla rimetti Inviapf in ClickUp: prenderà un numero nuovo.'));
    },function(e){
      corso=false;ok.disabled=false;no.disabled=false;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;} // OTP scaduto (#112)
      var viva=$('#modale');
      if(viva&&viva.hidden){avviso(sdi_errore(e),true);return;}
      er.textContent=sdi_errore(e);
      ok.focus();
    });
  });
  var corpoDlg=ripeti
    ?[E('p',{id:'ann-h',text:fat_nomeDoc(d)+' è già annullata: aggiorna solo ClickUp.'})]
    :[E('p',{id:'ann-h',text:fat_nomeDoc(d)+' viene annullata: il numero non torna libero e l’annullo non si disfa.'}),
      campo('Motivo',mt),
      campo('Nota (facoltativa, al massimo '+ANN_NOTA_MAX+' caratteri)',nota),
      E('p',{class:'mut',id:'ann-nota-h',text:'Niente nomi né dati dei clienti.'})];
  modale((ripeti?'Riprova ClickUp: ':'Annulla ')+fat_nomeDoc(d),E('div',{class:'col'},corpoDlg.concat([st,er,E('div',{class:'row w'},[no,ok])])),[]);
  (ripeti?ok:mt).focus();
}
/** Si può annullare: solo owner, proforma approvata, senza fattura e non già pagata, fatturata o annullata. */
function sdi_annullabile(d){
  if(!puo('proforme')||d.tipo!=='proforma'||d.stato!=='creato'||d.fattura_collegata)return false;
  if(d.fonte==='storico'&&d.gruppo!=='bozza'&&d.gruppo!=='da_pagare'&&d.gruppo!=='pagato')return false;
  var c=d.clickup;
  return !(c&&(c.fatturata||c.pagata||c.annullata));
}
/** Blocco "Annulla proforma" del dettaglio; se è già annullata e ha la task, "Riprova ClickUp". */
function sdi_annullo(d){
  if(!puo('proforme')||d.tipo!=='proforma')return null;
  if(sdi_annullabile(d)){
    return E('div',{class:'col'},[
      E('div',{class:'cap',text:'Annullo'}),
      E('div',{class:'row w'},E('button',{type:'button',class:'btn sm','aria-label':'Annulla proforma '+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){sdi_annulla(d,false);}},text:'Annulla proforma'}))
    ]);
  }
  if(d.stato==='annullato'&&d.clickup_task_id&&!(d.fonte==='storico'&&!d.note_annullo)){
    return E('div',{class:'col'},[
      E('div',{class:'cap',text:'Annullo'}),
      E('div',{class:'row w'},E('button',{type:'button',class:'btn sm','aria-label':'Riprova ClickUp per la proforma annullata '+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){sdi_annulla(d,true);}},text:'Riprova ClickUp'}))
    ]);
  }
  return null;
}

// ---------------------------------------------------------------- Copia di cortesia della fattura (#111.3, #121, #130)
/** Dimensione massima del PDF (come il servizio: 5 MB). Il file resta solo nella pagina e nella richiesta: il servizio lo usa per l'email e lo butta. */
var COP_MAX=5*1024*1024;
/**
 * Finestra "Invia copia di cortesia": scelta del PDF (accept application/pdf), invio una volta sola, errori in una regione alert, avanzamento in una regione status.
 * Se la copia risulta già inviata (409 copia_gia_inviata) il pulsante diventa "Invia di nuovo" e rimandarla richiede un secondo clic esplicito. Se l'OTP è scaduto (#112) si apre il
 * popup sopra la finestra e la richiesta riparte (chiama, #213). Il nome del destinatario non compare: l'email va all'indirizzo della scheda cliente in ClickUp.
 */
function sdi_copia(d){
  var corso=false,forza=false;
  var num=d.numero+'/'+d.anno;
  var f=E('input',{type:'file',id:'cop-file',accept:'application/pdf,.pdf','aria-describedby':'cop-h cop-er'});
  var st=E('p',{class:'pf-st mut',id:'cop-st',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'cop-er',role:'alert'});
  var no=E('button',{type:'button',class:'btn',text:'Chiudi',on:{click:function(){if(!corso)chiudiModale();}}});
  var ok=E('button',{type:'button',class:'btn pri',text:'Invia copia'});
  function libera(){corso=false;ok.disabled=false;no.disabled=false;f.disabled=false;st.textContent='';}
  function errore(testo){er.textContent=testo;f.setAttribute('aria-invalid','true');}
  ok.addEventListener('click',function(){
    if(corso)return;
    er.textContent='';f.removeAttribute('aria-invalid');
    var file=f.files&&f.files[0];
    if(!file){errore('Scegli il PDF della fattura.');f.focus();return;}
    if(file.type!=='application/pdf'&&!/\.pdf$/i.test(file.name)){errore('Il file deve essere un PDF.');f.focus();return;}
    if(file.size>COP_MAX){errore('Il PDF è troppo grande: al massimo 5 MB.');f.focus();return;}
    corso=true;ok.disabled=true;no.disabled=true;f.disabled=true;st.textContent='Invio in corso… può richiedere qualche secondo.';st.focus();
    var r=new FileReader();
    r.onerror=function(){libera();errore('Non riesco a leggere il file.');f.focus();};
    r.onload=function(){
      var b64=String(r.result).split(',')[1]||'';
      chiama('POST','/documenti/'+enc(d.ref)+'/copia-cortesia',{pdf:b64,forza:forza}).then(function(x){
        b64='';f.value='';corso=false;chiudiModale();
        avviso(x.solo_stato?'Copia della fattura '+x.numero+': invio-copia segnato in ClickUp (l’email era già partita).':x.forzata?'Copia di cortesia della fattura '+x.numero+' rimandata.':'Copia di cortesia della fattura '+x.numero+' inviata.');
      },function(e){
        b64='';libera();
        if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;} // OTP scaduto (#112)
        var testo=e&&e.status===413?'Il PDF è troppo grande: al massimo 5 MB.':(e&&e.message?e.message:'Operazione non riuscita.');
        var viva=$('#modale');
        if(viva&&viva.hidden){avviso(testo,true);return;} // finestra chiusa con Esc durante l'attesa: l'errore non si perde
        if(e&&e.dati&&e.dati.codice==='copia_gia_inviata'){
          forza=true;ok.textContent='Invia di nuovo';
          er.textContent='La copia risulta già inviata (invio-copia è già segnato in ClickUp). Per rimandarla premi «Invia di nuovo».';
        }else if(e&&e.dati&&e.dati.email_inviata){
          ok.textContent='Riprova il segno';
          er.textContent=testo;
        }else er.textContent=testo;
        ok.focus();
      });
    };
    r.readAsDataURL(file);
  });
  modale('Copia di cortesia: '+fat_nomeDoc(d),E('div',{class:'col'},[
    E('p',{id:'cop-h',text:'Il PDF della fattura '+num+' va per email al cliente, con copia all’amministrazione. Non viene salvato.'}),
    campo('PDF della fattura (al massimo 5 MB)',f),
    st,er,
    E('div',{class:'row w'},[no,ok])
  ]),[]);
  f.focus();
}
/** Blocco "Copia di cortesia" del dettaglio: solo fatture già inviate allo SDI (o consegnate) con la task in ClickUp, e solo con il permesso fattureScrive. */
function sdi_copiaBlocco(d){
  if(d.tipo!=='fattura'||(d.stato!=='inviato_sdi'&&d.stato!=='consegnato')||!d.clickup_task_id||!puo('fattureScrive'))return null;
  return E('div',{class:'col'},[
    E('div',{class:'cap',text:'Copia di cortesia'}),
    E('div',{class:'row w'},E('button',{type:'button',class:'btn sm','aria-label':'Invia la copia di cortesia della fattura '+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){sdi_copia(d);}},text:'Invia copia di cortesia'}))
  ]);
}

// ---------------------------------------------------------------- Pagina Proforme: approvate, da incassare e fatturare
/**
 * Tabella sotto l'elenco da approvare: le proforme approvate e non ancora fatturate, dalla più vecchia (dati del DB più il nome del cliente letto da ClickUp, mai salvato).
 * Il filtro lavora sul server (da_fatturare=1, stessa regola di sdi_daFatturare) e la tabella cresce a pagine con "Carica altre": nessun tetto fisso.
 */
function sdi_approvate(){
  var pg=$('#vista .pg');
  if(!pg||!puo('fattureScrive'))return Promise.resolve();
  var corpo=E('div',{class:'card sp0'});
  var sez=E('section',{'aria-labelledby':'sdi-t'},[E('h2',{id:'sdi-t',class:'cap',text:'Approvate, da incassare e fatturare'}),corpo]);
  pg.appendChild(sez);
  corpo.appendChild(E('p',{class:'mut',role:'status',text:'Caricamento…'}));
  var st={righe:0,totale:0,occupato:false,tbody:null,piu:null,piuBt:null,esito:null};
  function riga(x){
    return E('tr',{'data-ref':x.ref},[
      E('td',{class:'nb'},E('b',{text:x.numero+'/'+x.anno})),
      E('td',{class:'mut',text:giorno(x.data_riserva)}),
      E('td',null,x.cliente?T(x.cliente):E('span',{class:'mut',text:'non letto da ClickUp'})),
      E('td',{text:bizDoc(x.business)}),
      E('td',{class:'n num',text:euro2(Number(x.totale))}),
      E('td',null,E('div',{class:'row w'},sdi_pulsanti(x,true).concat([E('button',{type:'button',class:'btn sm','aria-label':'Apri la proforma '+x.numero+'/'+x.anno,on:{click:function(){dettaglioDocumento(x.ref);}},text:'Apri'})])))
    ]);
  }
  function pagina(){return api('/documenti',{tipo:'proforma',stato:'creato',da_fatturare:'1',ordine:'vecchi',limite:SDI_PAGINA,offset:st.righe});}
  function aggiornaPiu(){
    var resta=st.totale-st.righe;
    st.piu.hidden=!(resta>0);
    if(resta>0)st.piuBt.textContent='Carica altre ('+num(resta)+')';
    st.esito.textContent='Mostrate '+num(st.righe)+' proforme su '+num(st.totale)+', dalla più vecchia.';
  }
  function altre(){
    if(st.occupato)return;
    st.occupato=true;st.piuBt.setAttribute('aria-disabled','true');
    pagina().then(function(r){
      st.occupato=false;st.piuBt.removeAttribute('aria-disabled');
      var v=r.documenti||[],primo=null,aveva=document.activeElement===st.piuBt;
      v.forEach(function(x){var tr=riga(x);if(!primo)primo=tr;st.tbody.appendChild(tr);});
      st.righe+=v.length;st.totale=v.length?r.totale:st.righe; // pagina vuota: la lista si è accorciata, niente altre da chiedere
      aggiornaPiu();
      if(aveva&&st.piu.hidden&&primo){var b=primo.querySelector('button');if(b)b.focus();}
    }).catch(function(e){
      st.occupato=false;st.piuBt.removeAttribute('aria-disabled');
      if(e&&e.dati&&e.dati.rifai_login){riautentica(e.dati);return;} // OTP scaduto (#112)
      fallita(e);
    });
  }
  return pagina().then(function(r){
    var righe=r.documenti||[];
    corpo.textContent='';
    if(!righe.length){corpo.appendChild(vuoto('Nessuna proforma da fatturare','Le proforme approvate compaiono qui finché non hanno la fattura.','fatture'));return;}
    st.tbody=E('tbody',null,righe.map(riga));
    st.righe=righe.length;st.totale=r.totale;
    var tab=E('table',{class:'tbl'},[
      E('caption',{class:'sr',text:'Proforme approvate, da incassare e fatturare'}),
      E('thead',null,E('tr',null,['N.','Data','Cliente','Attività'].map(function(h){return E('th',{scope:'col',text:h});}).concat([E('th',{scope:'col',class:'n',text:'Totale'}),E('th',{scope:'col',text:'Azioni'})]))),
      st.tbody
    ]);
    corpo.appendChild(E('div',{class:'scroll',role:'region','aria-label':'Tabella delle proforme approvate',tabindex:'0'},tab));
    st.esito=E('p',{class:'mut',role:'status','aria-live':'polite'});
    st.piuBt=E('button',{type:'button',class:'btn sm',text:'Carica altre',on:{click:altre}});
    st.piu=E('div',{hidden:true},E('div',{class:'more'},st.piuBt)); // hidden sul wrapper: .more ha display:flex e batterebbe l'attributo
    corpo.appendChild(st.esito);corpo.appendChild(st.piu);
    aggiornaPiu();
  }).catch(function(e){
    if(e&&e.dati&&e.dati.rifai_login){riautentica(e.dati);return;} // OTP scaduto (#112): si apre la riautenticazione, non l'errore generico
    corpo.textContent='';
    corpo.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare le proforme approvate. '}),e&&e.message?e.message:String(e)])]));
  });
}
`;

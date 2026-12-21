// Impostazioni > Proforme (P5, #149, solo owner): per ogni attività attiva la lista dei progetti con la casella proforma, scelta tra le liste dello spazio lette da ClickUp
// (sola lettura) oppure "Nessuna". Prima di salvare la pagina mostra l'esito dei campi della lista scelta. Salva = OTP degli ultimi 5 minuti (gestito da fallita/riautentica);
// poi il servizio si riavvia da solo (le liste si leggono all'avvio) e la pagina aspetta il processo nuovo.
// Convenzioni: prefisso imp_prf_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Accessibilità: ogni controllo ha la sua etichetta, gli esiti stanno in regioni role=status/alert collegate con aria-describedby.
export const IMP_PROFORME = String.raw`
// ---------------------------------------------------------------- Impostazioni > Proforme
var IMP_PRF_RE_ID=/^[A-Za-z0-9_-]{1,64}$/;
/** Tempi dell'attesa del riavvio (ms): prima prova, tra una prova e l'altra, e quante prove. */
function imp_prf_tempi(){return {primo:3000,attesa:2000,prove:150};}
function imp_prf_nome_lista(l){return (l.cartella?l.cartella+' › ':'')+l.nome;}
function imp_prf_errore(box,msg){
  box.textContent='';
  if(!msg)return;
  box.appendChild(E('div',{class:'imp-err'},[I('allarme','s'),E('span',{text:msg})]));
}
function imp_prf_non_caricata(corpo,e,riprova){
  corpo.textContent='';
  if(e&&e.dati&&e.dati.rifai_login){fallita(e);}
  corpo.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare le liste delle proforme. '}),e&&e.message?e.message:String(e)]),E('span',{class:'sp'}),btn('Riprova',riprova,'sm')]));
}
function imp_prf_riga_nuova(a){
  var sel0=a.salvata?(a.lista||''):(a.suggerita||'');
  return {id:a.id,nome:a.nome,salvata:a.salvata,lista:a.lista,in_uso:a.in_uso,suggerita:a.suggerita,sel:sel0,liste:null,caricamento:true,manuale:false,errore:'',seq:0,slot:null,esitoBox:null,statoBox:null};
}
/** Valore che la riga ha nel DB (vuoto = nessuna scelta o "nessuna"). */
function imp_prf_salvato(R){return R.salvata?(R.lista||''):'';}
function imp_prf_da_salvare(R){return R.sel!==imp_prf_salvato(R);}
function imp_prf_valida(R){return R.sel===''||IMP_PRF_RE_ID.test(R.sel);}
function imp_prf_opzioni(R){
  var o=[['','Nessuna (questa attività non ha progetti da fatturare)']],trovata=false;
  (R.liste||[]).forEach(function(l){if(l.id===R.sel)trovata=true;o.push([l.id,imp_prf_nome_lista(l)]);});
  if(R.sel!==''&&!trovata)o.push([R.sel,'Lista '+R.sel+' (non trovata nello spazio)']);
  return o;
}
/** Etichetta di stato: cosa vale adesso e cosa succede dopo il Salva. */
function imp_prf_stato_testo(R){
  if(!R.salvata&&R.suggerita&&R.sel===R.suggerita)return {t:'Suggerita dalla vecchia variabile: conferma con Salva',tono:'ambra'};
  if(imp_prf_da_salvare(R))return {t:'Modifica non salvata',tono:'ambra'};
  if(!R.salvata)return {t:'Nessuna lista scelta',tono:''};
  if((R.lista||'')!==(R.in_uso||''))return {t:'Salvata, in uso dopo il riavvio',tono:'ambra'};
  return R.lista?{t:'In uso',tono:'verde'}:{t:'Nessuna lista: questa attività non usa il flusso',tono:''};
}
function imp_prf_stato(R){
  if(!R.statoBox)return;
  var s=imp_prf_stato_testo(R);
  R.statoBox.textContent='';
  R.statoBox.appendChild(tag(s.t,s.tono));
}
function imp_prf_esito(R,d){
  var b=R.esitoBox;
  b.textContent='';
  if(!d)return;
  if(d.errore){b.appendChild(E('div',{class:'imp-err'},[I('allarme','s'),E('span',{text:d.errore})]));return;}
  var righe=[];
  if(d.stato==='rifiutata'){
    b.appendChild(E('div',{class:'imp-err'},[I('allarme','s'),E('span',null,[E('b',{text:'Lista non valida. '}),'ClickUp ha rifiutato questo identificativo'+(d.status?' (errore '+d.status+')':'')+': scegli un’altra lista.'])]));
    return;
  }
  if(d.stato==='campi_non_affidabili'){
    if(d.campi_mancanti.length)righe.push('mancano i campi '+d.campi_mancanti.join(', '));
    if(d.campi_ambigui.length)righe.push('più campi con lo stesso nome: '+d.campi_ambigui.join(', '));
    if(d.campi_incerti.length)righe.push('tipo diverso dall’atteso: '+d.campi_incerti.join(', '));
    b.appendChild(E('div',null,[tag('Campi da sistemare','ambra'),' ',E('span',{text:'Puoi salvare, ma finché in ClickUp '+righe.join('; ')+' il flusso non legge questa lista.'})]));
  }else{
    b.appendChild(E('div',null,[tag('Campi trovati','verde'),' ',E('span',{text:'Tutti i campi attesi ci sono: la lista si può leggere.'})]));
  }
  if(d.business==='campo_mancante')b.appendChild(E('div',{class:'mut',text:'Manca il campo Business nella lista: le proforme di questa attività non si potranno approvare.'}));
  else if(d.business==='voce_mancante')b.appendChild(E('div',{class:'mut',text:'Nel campo Business della lista manca la voce di questa attività: le proforme non si potranno approvare.'}));
  if(d.campi_facoltativi_assenti&&d.campi_facoltativi_assenti.length)b.appendChild(E('div',{class:'mut',text:'Campi facoltativi assenti (si leggono come vuoti): '+d.campi_facoltativi_assenti.join(', ')+'.'}));
}
/** Esito dei campi della lista scelta, in sola lettura. Una risposta vecchia (la scelta è cambiata nel frattempo) si scarta. */
function imp_prf_controlla(C,R){
  var n=++R.seq;
  if(R.sel===''){imp_prf_esito(R,null);return Promise.resolve();}
  if(!IMP_PRF_RE_ID.test(R.sel)){imp_prf_esito(R,{errore:'Identificativo non valido: lettere, cifre, - e _, al massimo 64 caratteri.'});return Promise.resolve();}
  R.esitoBox.textContent='';
  R.esitoBox.appendChild(E('span',{class:'mut',text:'Controllo dei campi in corso…'}));
  return api('/impostazioni/proforme/controllo',{spazio:R.id,lista:R.sel}).then(function(d){
    if(n!==R.seq)return;
    R.rifiutata=d.stato==='rifiutata';
    imp_prf_esito(R,d);imp_prf_aggiorna(C);
  },function(e){
    if(n!==R.seq)return;
    if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
    R.rifiutata=false;
    imp_prf_esito(R,{errore:'Non riesco a controllare i campi ora'+(e&&e.status===502?': ClickUp non risponde':'')+'. Puoi salvare lo stesso: la lista viene controllata a ogni lettura.'});
  });
}
function imp_prf_controllo(C,R){
  R.slot.textContent='';
  var id='imp-prf-s-'+R.id,desc='imp-prf-a-'+R.id+' imp-prf-e-'+R.id;
  var ctrl;
  if(R.caricamento){
    ctrl=E('select',{id:id,disabled:true},E('option',{value:'',text:'Caricamento delle liste…'}));
  }else if(R.liste&&!R.manuale){
    ctrl=sel(id,imp_prf_opzioni(R),R.sel,null);
  }else{
    ctrl=inp(id,R.sel,'text',{maxlength:'64',autocomplete:'off',spellcheck:'false',placeholder:'id della lista'});
  }
  ctrl.setAttribute('aria-describedby',desc);
  var cambia=function(){R.sel=ctrl.value.trim();R.rifiutata=false;imp_prf_stato(R);imp_prf_aggiorna(C);imp_prf_controlla(C,R);};
  ctrl.addEventListener('change',cambia);
  if(!R.liste||R.manuale)ctrl.addEventListener('input',function(){R.sel=ctrl.value.trim();imp_prf_stato(R);imp_prf_aggiorna(C);});
  R.ctrl=ctrl;
  var parti=[E('label',{class:'f'},[E('span',{text:'Lista dei progetti'}),ctrl])];
  if(R.errore)parti.push(E('div',{class:'imp-err',role:'alert'},[I('allarme','s'),E('span',{text:R.errore})]));
  if(!R.caricamento&&(R.manuale||!R.liste))parti.push(E('div',{class:'row'},btn('Riprova a leggere le liste',function(){imp_prf_carica_liste(C,R);},'sm')));
  if(!R.caricamento&&R.liste&&!R.manuale)parti.push(E('div',{class:'row'},btn('Scrivi l’id a mano',function(){R.manuale=true;R.errore='Hai scelto di scrivere l’id a mano: non è confrontato con le liste dello spazio.';imp_prf_controllo(C,R);},'sm ghost')));
  parti.forEach(function(p){R.slot.appendChild(p);});
}
function imp_prf_carica_liste(C,R){
  R.caricamento=true;R.manuale=false;R.errore='';
  imp_prf_controllo(C,R);
  return api('/impostazioni/proforme/liste',{spazio:R.id}).then(function(d){
    R.liste=Array.isArray(d.liste)?d.liste:[];R.caricamento=false;
  },function(e){
    if(e&&e.dati&&e.dati.rifai_login){fallita(e);}
    R.liste=null;R.caricamento=false;R.manuale=true;
    R.errore=(e&&e.status===502?'ClickUp non risponde: ':e&&e.status===503?'ClickUp non è configurato: ':'Non riesco a leggere le liste dello spazio: ')+'scrivi l’id della lista a mano. Non è confrontato con ClickUp finché non risponde.';
  }).then(function(){imp_prf_controllo(C,R);return imp_prf_controlla(C,R);});
}
function imp_prf_riga(C,R){
  R.slot=E('div',{class:'col'});
  R.esitoBox=E('div',{role:'status',id:'imp-prf-e-'+R.id});
  R.statoBox=E('span');
  var scheda=E('section',{class:'card sp0','aria-labelledby':'imp-prf-t-'+R.id},[
    E('div',{class:'h'},[E('span',{id:'imp-prf-t-'+R.id,text:R.nome}),E('span',{class:'sp'}),R.statoBox]),
    E('div',{class:'b col'},[
      R.slot,
      E('div',{class:'mut',id:'imp-prf-a-'+R.id,text:'Un’attività usa una sola lista, e la stessa lista non può servire due attività.'}),
      R.esitoBox
    ])
  ]);
  imp_prf_controllo(C,R);
  imp_prf_stato(R);
  return scheda;
}
function imp_prf_aggiorna(C){
  if(!C.salva)return;
  var sporche=C.righe.filter(imp_prf_da_salvare);
  var valide=sporche.every(imp_prf_valida)&&!sporche.some(function(R){return R.rifiutata;});
  C.salva.disabled=C.occupata||!sporche.length||!valide;
  C.annulla.disabled=C.occupata||!sporche.length;
  imp_prf_doppie(C);
}
/** Stessa lista scelta per due attività: lo dice la pagina prima del Salva (il servizio lo rifiuta comunque, 409). */
function imp_prf_doppie(C){
  var viste={},doppia=false;
  C.righe.forEach(function(R){if(R.sel!==''){if(viste[R.sel])doppia=true;viste[R.sel]=true;}});
  imp_prf_errore(C.errore,doppia?'La stessa lista è scelta per due attività: ogni attività usa una lista diversa.':'');
  if(doppia)C.salva.disabled=true;
}
function imp_prf_salva(C){
  var sporche=C.righe.filter(imp_prf_da_salvare);
  if(C.occupata||!sporche.length)return;
  C.occupata=true;imp_prf_aggiorna(C);
  chiama('PUT','/impostazioni/proforme',{liste:sporche.map(function(R){return {attivita:R.id,lista:R.sel===''?null:R.sel};})}).then(function(nuovo){
    C.occupata=false;C.stato=nuovo;
    avviso(nuovo.cambiate&&nuovo.cambiate.length?'Liste salvate':'Nessuna modifica da salvare');
    if(nuovo.riavvio===true){imp_prf_disegna(C);imp_prf_riavvio(C);}
    else imp_prf_disegna(C);
  },function(e){
    C.occupata=false;imp_prf_aggiorna(C);
    if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
    imp_prf_errore(C.errore,e&&e.message?e.message:String(e));
    annuncia('Salvataggio non riuscito',true);
  });
}
/** Dopo un salvataggio: aspetta il processo nuovo (cambia avvio_id, oppure il servizio sparisce e torna) e ricarica la pagina. Una sola attesa alla volta. */
function imp_prf_riavvio(C){
  if(C.attesa)return;
  var A={prove:0,giu:false};
  C.attesa=A;
  imp_prf_avviso(C,'Il servizio si riavvia per usare le liste scelte: la pagina si aggiorna da sola.');
  imp_prf_giro(C,A);
}
function imp_prf_avviso(C,testo,azione){
  var b=C.riavvioBox;
  if(!b)return;
  b.textContent='';
  if(!testo)return;
  b.appendChild(E('div',{class:'row w'},[I('nota','s'),E('span',{text:testo}),azione?btn(azione.testo,azione.fn,'sm'):null]));
}
function imp_prf_giro(C,A){
  setTimeout(function(){
    if(C.attesa!==A)return;
    A.prove++;
    chiama('GET','/impostazioni/variabili/servizio',undefined,{senzaLogin:true,timeoutMs:4000}).then(function(d){
      if(C.attesa!==A)return;
      var nuovo=d&&d.avvio_id&&C.avvio&&d.avvio_id!==C.avvio;
      if(nuovo||(A.giu&&d&&d.avvio_id)){C.attesa=null;C.avvio=d.avvio_id;imp_prf_carica(C).then(function(){imp_prf_avviso(C,'Servizio riavviato: le liste sono in uso.');});return;}
      imp_prf_avanti(C,A);
    },function(e){
      if(C.attesa!==A)return;
      if(e&&e.status===401){C.attesa=null;imp_prf_avviso(C,'La sessione è scaduta durante il riavvio.',{testo:'Accedi',fn:function(){location.href='/dashboard/login';}});return;}
      A.giu=true;imp_prf_avanti(C,A);
    });
  },A.prove===0?imp_prf_tempi().primo:imp_prf_tempi().attesa);
}
function imp_prf_avanti(C,A){
  if(A.prove<imp_prf_tempi().prove){imp_prf_giro(C,A);return;}
  C.attesa=null;
  imp_prf_avviso(C,'Il servizio non ha ancora risposto dopo il riavvio. Controlla di nuovo tra poco.',{testo:'Controlla ora',fn:function(){imp_prf_riavvio(C);}});
}
function imp_prf_disegna(C){
  var d=C.stato;
  C.corpo.textContent='';
  C.righe=d.attivita.map(imp_prf_riga_nuova);
  C.riavvioBox=E('div',{role:'status',id:'imp-prf-riavvio'});
  C.errore=E('div',{role:'alert',id:'imp-prf-errore'});
  C.salva=btn(d.riavvio_automatico===false?'Salva':'Salva e riavvia',function(){imp_prf_salva(C);},'pri');
  C.annulla=btn('Annulla modifiche',function(){imp_prf_disegna(C);},'ghost');
  var intro=[E('p',{class:'mut',text:'Ogni attività legge i progetti da proforma da una sola lista di ClickUp, scelta qui. Scegli «Nessuna» per le attività che non usano il flusso (per esempio chi incassa solo con Stripe).'})];
  if(!d.clickup)intro.push(E('p',{role:'alert',text:'ClickUp non è configurato: le liste dello spazio non si possono leggere, scrivi gli id a mano.'}));
  if(!d.flusso_attivo)intro.push(E('p',{class:'mut',text:'Il flusso proforme è spento (Impostazioni > Variabili, PROFORME_FLUSSO_ATTIVO): le liste si possono scegliere lo stesso.'}));
  if(d.attivita.some(function(a){return !a.salvata&&a.suggerita;}))intro.push(E('p',{role:'status',text:'La vecchia variabile PROFORME_LISTE è ancora presente e non è più usata: i suoi valori sono già scelti qui sotto come suggerimento. Controllali e premi Salva per confermarli.'}));
  if(d.scelte_non_valide>0)intro.push(E('p',{class:'mut',text:d.scelte_non_valide+(d.scelte_non_valide===1?' scelta salvata non è valida e viene ignorata.':' scelte salvate non sono valide e vengono ignorate.')}));
  C.corpo.appendChild(E('div',{class:'card'},[E('div',{class:'h',text:'Liste dei progetti per le proforme'}),E('div',{class:'b col'},intro.concat([C.riavvioBox]))]));
  if(!d.attivita.length)C.corpo.appendChild(E('div',{class:'card'},vuoto('Nessuna attività attiva','Le attività si gestiscono in Impostazioni > Business.','azienda')));
  C.righe.forEach(function(R){C.corpo.appendChild(imp_prf_riga(C,R));});
  if(d.attivita.length)C.corpo.appendChild(E('div',{class:'col'},[C.errore,E('div',{class:'row w'},[C.salva,C.annulla]),E('div',{class:'mut',text:'Il salvataggio richiede il codice OTP'+(d.riavvio_automatico===false?'. Le liste si leggono all’avvio: il servizio va riavviato a mano.':' e riavvia il servizio da solo (ci vuole qualche decina di secondi): le liste si leggono all’avvio.')+''})]));
  imp_prf_aggiorna(C);
  if(C.attesa)imp_prf_avviso(C,'Il servizio si riavvia per usare le liste scelte: la pagina si aggiorna da sola.');
  return imp_prf_carica_liste_tutte(C);
}
function imp_prf_carica_liste_tutte(C){
  return Promise.all(C.righe.map(function(R){return imp_prf_carica_liste(C,R);}));
}
function imp_prf_carica(C){
  C.corpo.textContent='';
  C.corpo.appendChild(E('div',{class:'b','aria-busy':'true'},E('div',{class:'sr',role:'status',text:'Caricamento delle liste delle proforme…'})));
  return api('/impostazioni/proforme').then(function(s){
    C.stato=s;
    return chiama('GET','/impostazioni/variabili/servizio',undefined,{senzaLogin:true,timeoutMs:4000}).then(function(x){if(x&&x.avvio_id&&!C.avvio)C.avvio=x.avvio_id;},function(){});
  }).then(function(){return imp_prf_disegna(C);},function(e){imp_prf_non_caricata(C.corpo,e,function(){imp_prf_carica(C);});});
}
function imp_proforme(corpo){
  var C={corpo:corpo,stato:null,righe:[],occupata:false,attesa:null,avvio:null,salva:null,annulla:null,errore:null,riavvioBox:null};
  return imp_prf_carica(C);
}
`;

// Impostazioni > Variabili (#54.1, #58 D7 D9 D11 D15, solo owner): voci raggruppate, ricerca e filtri, editor per tipo, segreti di sola scrittura.
// Convenzioni: prefisso imp_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Ogni voce ha nome e icona (i) delle istruzioni (#210, src/variabili-guida.ts). In vista quelle con `in_vista`, per servizio; le altre nel riquadro chiuso «Avanzate».
// I segreti non si leggono mai: il campo password è solo di scrittura, si svuota appena parte la richiesta e il valore non finisce in nessuno stato.
// Variabili attive (#91, #100): dopo un salvataggio il servizio si riavvia da solo; la pagina lo dice, aspetta il processo nuovo (rotta /servizio, che cambia
// avvio_id a ogni avvio: /healthz risponderebbe anche dal processo vecchio che sta per chiudersi), ricarica e mostra l'esito delle integrazioni (verde/rosso,
// sempre anche a parole). Per ogni variabile una sola pillola di stato (#206: pallino e testo) e l'origine con la data; mai il valore di un segreto.
export const IMP_VARIABILI = String.raw`
// ---------------------------------------------------------------- Impostazioni > Variabili
function imp_var_norm(s){return String(s==null?'':s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'');}
function imp_var_filtri(){return [['tutte','Tutte'],['db','Dal portale'],['env','Dal server'],['nessuna','Senza valore'],['segreti','Segreti']];}
/** Da dove viene il valore in uso: 'db' (portale), 'env' (server) o 'nessuna'. Se il servizio non lo dice si sa solo di quelli salvati nel portale ('' = ignoto). */
function imp_var_da(v){return v.origine||(v.impostata===true?'db':'');}
function imp_var_in_filtro(v,f){
  if(f==='segreti')return v.segreta===true;
  // «Senza valore»: non chi vale già da sé (predefinito del codice o campo trovato per nome).
  if(f==='nessuna'&&(v.predefinita===true||v.per_nome===true))return false;
  return f==='tutte'||imp_var_da(v)===f;
}
/** Ricerca su chiave e descrizione (tutte le parole, senza maiuscole e accenti) e filtro a chip. */
function imp_var_filtra(voci,q,f){
  var t=imp_var_norm(q).split(/\s+/).filter(Boolean);
  return voci.filter(function(v){
    if(!imp_var_in_filtro(v,f))return false;
    var h=imp_var_norm((v.nome||'')+' '+v.chiave+' '+String(v.chiave).replace(/_/g,' ')+' '+v.descrizione);
    return t.every(function(x){return h.indexOf(x)>=0;});
  });
}
function imp_var_conta(voci,f){return voci.filter(function(v){return imp_var_in_filtro(v,f);}).length;}
/** Come si chiama la voce a parole (il servizio manda il nome per ogni voce). */
function imp_var_nome(v){return v.nome||v.chiave;}
function imp_var_detto(v,cosa){return imp_var_nome(v)+': '+cosa;}
/** true = segreto che per ora vale solo dal server: salvarlo lo porta nel portale. */
function imp_var_dal_server(v){return v.impostata!==true&&v.origine==='env';}
/** Formato della chiave, con le regole mandate dal servizio. Il messaggio non contiene mai il valore. */
function imp_var_formato(v,raw){
  var f=v.formato,s=String(raw).trim(),x={errore:'',avviso:''};
  if(!f)return x;
  function ha(r){return new RegExp(r[0]).test(s);}
  var altra=f.rifiuta.filter(ha)[0];
  if(altra)x.errore=altra[1];
  else if(!ha(f.richiede))x.errore=f.richiede[1];
  else if(f.consiglia&&!ha(f.consiglia))x.avviso=f.consiglia[1];
  return x;
}
/** Stesse regole del servizio (config-store): https, http solo in cluster o su localhost, niente credenziali. */
function imp_var_errore_url(s){
  var u;
  try{u=new URL(s);}catch(e){return 'Indirizzo non valido';}
  var h=u.hostname,interno=h==='localhost'||h==='127.0.0.1'||/\.svc(\.cluster\.local)?$/.test(h);
  if(u.protocol!=='https:'&&!(u.protocol==='http:'&&interno))return 'Serve un indirizzo https (http solo dentro il cluster)';
  if(u.username||u.password)return 'Niente credenziali nell’indirizzo';
  return '';
}
/** Controllo lato client allineato al servizio. Ritorna il messaggio, o '' se va bene. Per i segreti non ritorna mai il valore. */
function imp_var_errore(v,raw){
  var CTL=/[\u0000-\u001f\u007f]/;
  if(v.segreta){
    var n=typeof raw==='string'?raw.trim().length:0,mn=v.lunghezza_min||8;
    if(n<mn)return 'Valore troppo corto (almeno '+mn+' caratteri)';
    if(n>4096)return 'Valore troppo lungo (al massimo 4096 caratteri)';
    if(CTL.test(raw.trim()))return 'Il valore contiene caratteri non ammessi';
    return imp_var_formato(v,raw).errore;
  }
  if(v.tipo==='booleano')return typeof raw==='boolean'?'':'Il valore deve essere sì o no';
  var s=typeof raw==='string'?raw.trim():'';
  if(v.tipo==='intero'){
    if(!/^-?\d+$/.test(s))return 'Il valore deve essere un numero intero';
    var mi=v.min==null?0:v.min,ma=v.max==null?Number.MAX_SAFE_INTEGER:v.max,x=Number(s);
    return x<mi||x>ma?'Il valore deve essere tra '+mi+' e '+ma:'';
  }
  if(v.tipo==='enum'){
    var ok=v.valori||[];
    if(s==='')return 'Scegli un valore';
    return ok.indexOf(s)>=0?'':'Valori ammessi: '+ok.join(', ');
  }
  if(v.tipo==='attivita')return s===''?'Scegli un valore':'';
  if(s==='')return 'Il valore non può essere vuoto: per tornare a quello del server usa «Ripristina»';
  var mx=v.lunghezza_max||5000;
  if(s.length>mx)return 'Valore troppo lungo (al massimo '+mx+' caratteri)';
  if(CTL.test(s))return 'Il valore contiene caratteri non ammessi';
  return v.tipo==='url'?imp_var_errore_url(s):'';
}
/** Valore da inviare per una voce non segreta (già controllato da imp_var_errore). */
function imp_var_valore(v,raw){
  if(v.tipo==='booleano')return raw===true;
  var s=String(raw).trim();
  return v.tipo==='intero'?Number(s):s;
}
/** Solo per gli interruttori: true o false come valgono adesso nel servizio, undefined se non si sa o non è un interruttore. */
function imp_var_acceso(v){
  if(v.tipo!=='booleano')return undefined;
  var x=v.valore_in_uso!==undefined?v.valore_in_uso:imp_var_da(v)==='db'?v.valore:undefined;
  return x===true||x===false?x:undefined;
}
/** La pillola della voce (#206), in ordine di precedenza. "In attesa" lo dice il servizio (in_attesa): qui non si confrontano date. */
function imp_var_pillola(v,C){
  if(v.stato)return {testo:'Non disponibile',tono:'ambra'};
  var attesa=v.in_attesa===true;
  if(v.scartata&&!attesa){
    var perche=v.scartata==='non_valido'?'valore non accettato':v.scartata==='non_decifrabile'?'non si decifra':'cifratura non configurata';
    return {testo:'Non valida',tono:'rosso',motivo:perche};
  }
  if(v.impostata===true&&(C.letturaDb===false||(C.ripiego&&v.origine!=='db')))return {testo:'Non in uso',tono:'ambra'};
  if(attesa)return {testo:'In attesa del riavvio',tono:'ambra'};
  var o=imp_var_da(v);
  // Interruttori: si dice se è acceso, e da dove; verde solo se acceso.
  var x=imp_var_acceso(v);
  if(x!==undefined)return {testo:(x?'Acceso':'Spento')+(o==='db'?' (dal portale)':o==='env'?' (dal server)':' (predefinito)'),tono:x?'verde':''};
  if(o==='db')return {testo:'Attiva dal portale',tono:'verde'};
  if(o==='env')return {testo:'Attiva dal server',tono:'verde'};
  if(v.predefinita===true)return {testo:'Attiva (predefinita)',tono:'verde'};
  if(v.per_nome===true)return {testo:'Attiva (trovata per nome)',tono:'verde'};
  return {testo:'Non impostata',tono:''};
}
/** Riga grigia: origine (e data, se salvata nel portale). Mai chi ha scritto, mai valori. */
function imp_var_stato(v){
  if(v.stato)return 'Manca la chiave di cifratura';
  if(v.impostata===true)return 'Portale'+(v.impostata_il?', '+data(v.impostata_il):'');
  var o=imp_var_da(v);
  return o==='db'?'Portale':o==='env'?'Server':'';
}
/** Segreti il cui salvataggio è stato fermato dalla richiesta dell'OTP: solo il NOME della chiave e l'ora, per 10 minuti. Mai il valore. */
function imp_var_non_salvate(){
  var o=Object.create(null);
  try{
    var x=JSON.parse(sessionStorage.getItem('portale.nonsalvata')||'{}');
    Object.keys(x).forEach(function(k){if(Date.now()-x[k]<600000)o[k]=x[k];});
  }catch(e){}
  return o;
}
function imp_var_segna(C,k,si){
  if(si)C.nonSalvate[k]=Date.now();
  else if(C.nonSalvate[k])delete C.nonSalvate[k];
  else return;
  try{sessionStorage.setItem('portale.nonsalvata',JSON.stringify(C.nonSalvate));}catch(e){}
}
/** Messaggio d'errore del servizio senza il prefisso "CHIAVE: " (la chiave è già lì accanto). */
function imp_var_msg(k,e){
  var m=e&&e.message?String(e.message):String(e);
  if(m.indexOf(k+': ')===0)m=m.slice(k.length+2);
  return m.charAt(0).toUpperCase()+m.slice(1);
}
/** Popup dell'icona (i): dove si crea la chiave, di che tipo, con quali permessi. I contenuti arrivano dal servizio. */
function imp_var_guida(v){
  var g=v.guida,c=[['A cosa serve',g.serve],['Dove si trova',g.dove],['Esempio',g.esempio],['Se resta vuota',g.vuota]].map(function(x){return E('p',null,[E('b',{text:x[0]+': '}),x[1]]);});
  if(g.tipo)c.push(E('p',{text:g.tipo}));
  if(g.indirizzo)c.push(E('p',null,['Indirizzo (URL): ',E('code',{text:g.indirizzo})]));
  if(g.eventi)c.push(E('div',null,[E('div',{text:'Eventi:'}),E('ul',null,g.eventi.map(function(x){return E('li',null,E('code',{text:x}));}))]));
  if(g.permessi)c.push(E('p',{text:'Permessi: '+g.permessi}));
  if(g.inizia)c.push(E('p',null,['Inizia con: ',E('code',{text:g.inizia})]));
  (g.note||[]).forEach(function(x){c.push(E('p',{text:x}));});
  if(g.pagina&&g.pagina.indexOf('https:')===0)c.push(E('a',{href:g.pagina,target:'_blank',rel:'noopener noreferrer',text:'Pagina ufficiale (si apre in una nuova scheda)'}));
  c.push(E('p',{class:'imp-nota'},['Nome tecnico: ',E('code',{text:v.chiave})]));
  modale(imp_var_nome(v),E('div',{class:'col imp-guida'},c),[{testo:'Chiudi',pri:true}]);
}
/**
 * Editor adatto al tipo. Ritorna {nodo, ctrl, leggi(), iniz}. cambio: richiamata a ogni modifica. Senza un valore salvato nel portale si mostra quello in uso
 * (solo non segrete); un interruttore mostra quello in uso anche quando il valore salvato non è usato (fermo).
 */
function imp_var_controllo(v,cambio,fermo,motivo){
  var k=v.chiave,idc='imp-c-'+k,idl='imp-l-'+k,lab='imp-k-'+k+' '+idl,ctrl,nodo,leggi,iniz;
  if(v.segreta){
    ctrl=E('input',{type:'password',id:idc,autocomplete:'new-password',autocapitalize:'off',autocorrect:'off',spellcheck:'false',maxlength:'4096','data-lpignore':'true','data-1p-ignore':'true','aria-labelledby':lab,placeholder:v.impostata===true||v.origine==='env'?'Già impostato':'Scrivi il nuovo valore'});
    nodo=E('label',{class:'f'},[E('span',{id:idl,text:'Nuovo valore (sola scrittura)'}),ctrl]);
    leggi=function(){return ctrl.value;};iniz='';
  }else if(v.tipo==='booleano'){
    ctrl=E('input',{type:'checkbox',class:'sw',role:'switch',id:idc,'aria-labelledby':lab});
    var salvato=v.impostata===true&&!(fermo&&v.valore_in_uso!==undefined);
    ctrl.checked=salvato?v.valore===true:v.valore_in_uso===true;
    nodo=E('label',{class:'ck'},[ctrl,E('span',{id:idl,text:'Attivo'})]);
    leggi=function(){return ctrl.checked;};iniz=ctrl.checked;
  }else if(v.tipo==='enum'){
    ctrl=sel(idc,(v.valori||[]).map(function(x){return [x,x];}),v.impostata?v.valore:v.valore_in_uso,'Nessun valore nel portale');
    ctrl.setAttribute('aria-labelledby',lab);
    nodo=E('label',{class:'f'},[E('span',{id:idl,text:'Valore'}),ctrl]);
    leggi=function(){return ctrl.value;};iniz=ctrl.value;
  }else if(v.tipo==='attivita'){
    // Menu con i nomi delle attività, si salva l'id. Un valore che non è un'attività si mostra com'è e non si cambia da solo.
    var att=v.impostata?v.valore:v.valore_in_uso,op=(v.opzioni||[]).map(function(x){return [x.valore,x.nome];});
    if(att!=null&&att!==''&&!op.some(function(x){return x[0]===att;}))op.push([att,att+' (non è un’attività del portale)']);
    ctrl=sel(idc,op,att,'Nessun valore nel portale');
    ctrl.setAttribute('aria-labelledby',lab);
    nodo=E('label',{class:'f'},[E('span',{id:idl,text:'Attività'}),ctrl]);
    leggi=function(){return ctrl.value;};iniz=ctrl.value;
  }else{
    var ex={'aria-labelledby':lab,autocomplete:'off',spellcheck:'false'};
    if(v.tipo==='intero'){ex.step='1';ex.inputmode='numeric';if(v.min!=null)ex.min=String(v.min);if(v.max!=null)ex.max=String(v.max);}
    ctrl=inp(idc,v.impostata&&v.valore!=null?v.valore:v.valore_in_uso,v.tipo==='intero'?'number':v.tipo==='url'?'url':'text',ex);
    nodo=E('label',{class:'f'},[E('span',{id:idl,text:'Valore'}),ctrl]);
    leggi=function(){return ctrl.value;};iniz=ctrl.value;
  }
  ctrl.addEventListener('input',cambio);ctrl.addEventListener('change',cambio);
  ctrl.setAttribute('aria-describedby','imp-o-'+k+' imp-s-'+k+(motivo?' imp-u-'+k:'')+' imp-e-'+k);
  return {nodo:nodo,ctrl:ctrl,leggi:leggi,iniz:iniz};
}
/** Una riga: a sinistra nome e stato, a destra editor, pulsanti ed errore. Ritorna {nodo, ctrl, agg, errore, voce, occupata}. */
function imp_var_riga(C,v){
  var k=v.chiave,segreta=v.segreta===true,p=imp_var_pillola(v,C),spento=segreta&&(C.cifratura===false||Boolean(v.stato));
  var R={voce:v,occupata:false,toccato:false};
  var errBox=E('div',{role:'alert',id:'imp-e-'+k}),acts=E('div',{class:'row w'});
  var c=imp_var_controllo(v,function(){R.toccato=true;aggiorna();},p.testo==='Non valida'||p.testo==='Non in uso',Boolean(p.motivo));
  var url='/impostazioni/variabili/'+enc(k);
  function sporca(){
    if(segreta)return false;
    if(v.tipo==='booleano')return v.impostata===true||v.valore_in_uso!==undefined?c.leggi()!==c.iniz:R.toccato;
    return String(c.leggi()).trim()!==String(c.iniz).trim();
  }
  function errore(msg){
    errBox.textContent='';c.ctrl.removeAttribute('aria-invalid');
    if(!msg)return;
    errBox.appendChild(E('div',{class:'imp-err'},[I('allarme','s'),E('span',{text:msg})]));
    c.ctrl.setAttribute('aria-invalid','true');
  }
  function aggiorna(){
    acts.textContent='';
    var bs=[];
    if(segreta){
      bs.push(btn(v.impostata?'Sostituisci':imp_var_dal_server(v)?'Salva nel portale':'Imposta',imposta,'pri'));
      if(v.impostata)bs.push(btn('Revoca',revoca,'rosso'));
    }else{
      var s=btn('Salva',salva,'pri');
      s.disabled=!sporca();
      bs.push(s);
      if(sporca())bs.push(btn('Annulla',annulla,'ghost'));
      if(v.impostata)bs.push(btn('Ripristina',ripristina));
    }
    bs.forEach(function(b){if(R.occupata||spento)b.disabled=true;acts.appendChild(b);});
    c.ctrl.disabled=R.occupata||spento;
  }
  function annulla(){
    if(v.tipo==='booleano'){c.ctrl.checked=c.iniz;R.toccato=false;}
    else c.ctrl.value=c.iniz;
    errore('');aggiorna();c.ctrl.focus();
  }
  function salva(){
    if(R.occupata||!sporca())return;
    var raw=c.leggi(),e=imp_var_errore(v,raw);
    if(e){errore(e);c.ctrl.focus();return;}
    imp_var_esegui(C,R,function(){return chiama('PUT',url,{valore:imp_var_valore(v,raw)});},imp_var_detto(v,'salvata'));
  }
  function ripristina(){
    chiedi('Ripristinare «'+imp_var_nome(v)+'»?','Il valore del portale viene tolto: vale quello del server o, se non c’è, quello predefinito.'+(sporca()?' Le modifiche non salvate andranno perse.':''),'Ripristina',function(){
      imp_var_esegui(C,R,function(){return chiama('DELETE',url);},imp_var_detto(v,'ripristinata'));
    });
  }
  // Segreti: il campo si svuota appena la richiesta è costruita (chiama serializza il corpo subito), anche se poi fallisce; il valore non passa da nessuna variabile.
  function imposta(){
    if(R.occupata||spento)return;
    var e=imp_var_errore(v,c.ctrl.value);
    if(e){c.ctrl.value='';errore(e);c.ctrl.focus();return;}
    var nota=imp_var_formato(v,c.ctrl.value).avviso;
    var t=v.impostata?{titolo:'Sostituire «'+imp_var_nome(v)+'»?',ok:'Sostituisci',fatto:'sostituita'}
      :imp_var_dal_server(v)?{titolo:'Salvare «'+imp_var_nome(v)+'» nel portale?',ok:'Salva nel portale',fatto:'salvata nel portale'}
      :{titolo:'Impostare «'+imp_var_nome(v)+'»?',ok:'Imposta',fatto:'impostata'};
    chiedi(t.titolo,(nota?nota+' ':'')+(v.impostata?'Il valore attuale non si può recuperare. ':'')+'Il nuovo valore non si potrà più leggere.',t.ok,function(){
      imp_var_esegui(C,R,function(){
        var e2=imp_var_errore(v,c.ctrl.value),p=e2?Promise.reject(new Error(e2)):chiama('PUT',url,{valore:c.ctrl.value});
        c.ctrl.value='';
        return p;
      },imp_var_detto(v,t.fatto),true);
    });
  }
  function revoca(){
    if(R.occupata||spento)return;
    chiedi('Revocare «'+imp_var_nome(v)+'»?','Il valore salvato nel portale non si può recuperare.','Revoca',function(){
      imp_var_esegui(C,R,function(){c.ctrl.value='';return chiama('DELETE',url);},imp_var_detto(v,'revocata'));
    });
  }
  c.ctrl.addEventListener('keydown',function(ev){
    if(ev.key==='Enter'&&c.ctrl.type!=='checkbox'){ev.preventDefault();if(segreta)imposta();else salva();}
  });
  R.ctrl=c.ctrl;R.agg=aggiorna;R.errore=errore;
  aggiorna();
  if(segreta&&C.nonSalvate[k])errore('Non salvata: riscrivi il valore');
  var testo=imp_var_stato(v),nome=imp_var_nome(v);
  var info=E('div',{class:'col'},[
    E('div',{class:'row w'},[
      E('b',{id:'imp-k-'+k,text:nome}),
      v.guida?E('button',{type:'button',class:'btn sm ghost imp-info','aria-label':'Istruzioni: '+nome,title:'Istruzioni','aria-haspopup':'dialog',on:{click:function(){imp_var_guida(v);}}},E('span',{class:'imp-i','aria-hidden':'true',text:'i'})):null,
      segreta&&v.in_vista!==true?tag('Segreto'):null
    ]),
    E('div',{class:'row w'},[
      E('span',{id:'imp-o-'+k},[E('span',{class:'sr',text:'Stato: '}),E('span',{class:'tag dot imp-pill'+(p.tono?' '+p.tono:''),text:p.testo})]),
      p.motivo?E('span',{class:'imp-nota',id:'imp-u-'+k,text:p.motivo}):null
    ]),
    E('div',{class:'imp-nota',id:'imp-s-'+k,text:testo})
  ]);
  R.nodo=E('div',{class:'li',role:'group','aria-labelledby':'imp-k-'+k},E('div',{class:'sp'},E('div',{class:'campi'},[info,E('div',{class:'col'},[c.nodo,acts,errBox])])));
  return R;
}
/** Esegue la richiesta di una riga: blocca i pulsanti, poi sostituisce la riga con la risposta o mostra l'errore vicino al campo. */
function imp_var_esegui(C,R,fn,ok,segreto){
  R.occupata=true;R.errore('');R.agg();
  var p;
  try{p=fn();}catch(e){p=Promise.reject(e);}
  return p.then(function(nuova){
    R.occupata=false;
    imp_var_segna(C,R.voce.chiave,false);
    imp_var_sostituisci(C,R,nuova);
    avviso(ok);
    if(nuova&&nuova.riavvio===true)imp_var_riavvio(C);
  },function(e){
    R.occupata=false;R.agg();
    if(e&&(e.annullataOtp||(e.dati&&e.dati.rifai_login))){
      // Codice OTP non inserito: il campo del segreto è già vuoto, si dice sulla riga (e resta detto anche dopo un ricaricamento).
      if(segreto){imp_var_segna(C,R.voce.chiave,true);R.errore('Non salvata: riscrivi il valore');}
      fallita(e);return;
    }
    R.errore(imp_var_msg(R.voce.chiave,e));
    R.ctrl.focus();
  });
}
function imp_var_sostituisci(C,R,nuova){
  var k=R.voce.chiave,i=-1;
  C.voci.forEach(function(x,j){if(x.chiave===k)i=j;});
  if(i<0||!nuova||nuova.chiave!==k){imp_var_carica(C);return;}
  C.voci[i]=nuova;
  var n=imp_var_riga(C,nuova),vecchio=C.righe[k];
  C.righe[k]=n.nodo;
  if(vecchio&&vecchio.parentNode)vecchio.parentNode.replaceChild(n.nodo,vecchio);
  imp_var_chip_aggiorna(C);
  n.ctrl.focus();
}
/**
 * Disegna secondo ricerca e filtro: prima le voci in vista, per servizio; poi il riquadro «Avanzate», chiuso (si apre da solo se si sta cercando o filtrando).
 * Le righe sono quelle già costruite (le modifiche non salvate restano).
 */
function imp_var_lista(C,annuncio){
  var vis=imp_var_filtra(C.voci,C.q,C.filtro),box=C.lista,n=0;
  box.textContent='';
  function schede(voci,campo){
    var gruppi=[],mappa=Object.create(null);
    voci.forEach(function(v){var g=v[campo];if(!mappa[g]){mappa[g]=[];gruppi.push(g);}mappa[g].push(v);});
    return gruppi.map(function(g){
      var id='imp-g-'+(n++);
      return E('section',{class:'card sp0','aria-labelledby':id},[
        E('div',{class:'h'},[E('span',{id:id,text:g}),E('span',{class:'sp'}),tag(String(mappa[g].length))]),
        E('div',{class:'b'},mappa[g].map(function(v){return C.righe[v.chiave];}))
      ]);
    });
  }
  var inVista=vis.filter(function(v){return v.in_vista===true;}).sort(function(a,b){return a.posizione-b.posizione;}),altre=vis.filter(function(v){return v.in_vista!==true;});
  schede(inVista,'sezione').forEach(function(x){box.appendChild(x);});
  if(altre.length){
    var tutto=C.q===''&&C.filtro==='tutte';
    var d=E('details',{class:'imp-av'},[E('summary',null,['Avanzate ',tag(String(altre.length))]),E('div',{class:'col'},schede(altre,'gruppo'))]);
    if(C.avanzate||!tutto)d.setAttribute('open','');
    d.addEventListener('toggle',function(){if(C.q===''&&C.filtro==='tutte')C.avanzate=d.open===true;});
    box.appendChild(d);
  }
  if(!vis.length){
    box.appendChild(E('div',{class:'card'},E('div',{class:'b col'},[
      C.voci.length?vuoto('Nessuna variabile trovata','Cambia la ricerca o il filtro.','cerca'):vuoto('Nessuna variabile','Il servizio non ha ancora voci configurabili da qui.','lucchetto'),
      C.voci.length?E('div',{class:'row'},btn('Azzera ricerca e filtri',function(){C.q='';C.filtro='tutte';C.cerca.value='';imp_var_chip_aggiorna(C);imp_var_lista(C,true);C.cerca.focus();})):null
    ])));
  }
  if(annuncio)C.live.textContent=vis.length===1?'1 variabile mostrata':vis.length+' variabili mostrate';
}
function imp_var_chip_aggiorna(C){
  imp_var_filtri().forEach(function(f){
    var b=C.chips[f[0]],on=C.filtro===f[0];
    b.className='fchip'+(on?' on':'');
    b.setAttribute('aria-pressed',on?'true':'false');
    b.textContent='';b.appendChild(T(f[1]+' '));b.appendChild(E('span',{class:'vv',text:String(imp_var_conta(C.voci,f[0]))}));
  });
}
function imp_var_barra(C){
  var q=E('input',{type:'search',id:'imp-v-q',placeholder:'Cerca per nome o descrizione','aria-label':'Cerca variabili',autocomplete:'off',size:'30'});
  q.addEventListener('input',function(){C.q=q.value;imp_var_lista(C,true);});
  C.cerca=q;C.chips={};
  var gr=E('div',{class:'row w',role:'group','aria-label':'Filtra per stato'},imp_var_filtri().map(function(f){
    var b=E('button',{type:'button','aria-pressed':'false',on:{click:function(){C.filtro=f[0];imp_var_chip_aggiorna(C);imp_var_lista(C,true);}}});
    C.chips[f[0]]=b;
    return b;
  }));
  imp_var_chip_aggiorna(C);
  return E('div',{class:'row w'},[q,gr]);
}
function imp_var_disegna(C){
  var corpo=C.corpo;
  corpo.textContent='';corpo.removeAttribute('aria-busy');
  C.righe={};
  C.voci.forEach(function(v){C.righe[v.chiave]=imp_var_riga(C,v).nodo;});
  if(!C.cifratura)corpo.appendChild(E('div',{class:'card'},E('div',{class:'b row w'},[tag('Cifratura non configurata','ambra'),E('div',{text:'I segreti non si possono salvare: manca la chiave di cifratura nel Secret.'})])));
  C.pannello=E('div',{class:'col'});
  C.annuncio=E('div',{class:'sr',role:'status','aria-live':'polite'});
  corpo.appendChild(C.pannello);
  imp_var_pannello(C);
  C.lista=E('div',{class:'col'});
  C.live=E('div',{class:'sr',role:'status','aria-live':'polite'});
  corpo.appendChild(imp_var_barra(C));
  corpo.appendChild(C.live);
  corpo.appendChild(C.annuncio);
  corpo.appendChild(C.lista);
  imp_var_lista(C,false);
}
/** Esito di una prova: testo (sempre a parole, il colore non basta), tono e icona. */
function imp_var_esito(e){
  if(e==='ok')return {testo:'Funziona',tono:'verde',icona:'ok'};
  if(e==='errore')return {testo:'Non funziona',tono:'rosso',icona:'allarme'};
  if(e==='non_verificabile')return {testo:'Non verificabile',tono:'ambra',icona:'nota'};
  return {testo:'Non configurata',tono:'',icona:null};
}
function imp_var_origine(o){return o==='db'?'Dal portale':o==='env'?'Dal server':o==='mista'?'Dal portale e dal server':'Senza valore';}
function imp_var_tabella_esiti(C){
  var tb=E('tbody',null,C.esiti.map(function(x){
    var e=imp_var_esito(x.esito);
    return E('tr',null,[
      E('th',{scope:'row',text:x.nome}),
      E('td',null,E('span',{class:'row'},[e.icona?I(e.icona,'s'):null,tag(e.testo,e.tono)])),
      E('td',{text:x.motivo||''}),
      E('td',{text:imp_var_origine(x.origine)})
    ]);
  }));
  return E('div',{class:'scroll'},E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Esito della verifica delle integrazioni'}),E('thead',null,E('tr',null,['Integrazione','Esito','Dettaglio','Valori in uso'].map(function(h){return E('th',{scope:'col',text:h});}))),tb]));
}
/** Riquadro in alto: avviso di riavvio (se c'è) e verifica delle integrazioni. Si ridisegna dallo stato di C, così sopravvive al ricaricamento della pagina. */
function imp_var_pannello(C){
  var p=C.pannello;
  if(!p)return;
  p.textContent='';
  if(C.ripiego)p.appendChild(E('div',{class:'card'},E('div',{class:'b row w'},[I('allarme','s'),tag('Valori del portale non in uso','rosso'),E('div',{text:'All’avvio non si sono caricati tutti: si usano quelli del server, più quelli che ci sono solo nel portale. Controllali.'})])));
  var r=C.riavvio;
  if(r)p.appendChild(E('div',{class:'card'},E('div',{class:'b row w'},[I(r.tono==='rosso'?'allarme':r.tono==='verde'?'ok':'nota','s'),tag(r.titolo,r.tono),E('div',{text:r.testo}),r.azione?btn(r.azione.testo,r.azione.fn,'sm'):null])));
  var bv=btn(C.verificaInCorso?'Verifica in corso…':'Verifica',function(){imp_var_verifica(C);},'sm');
  if(C.verificaInCorso)bv.disabled=true;
  var corpo=[E('div',{class:'row w'},[E('b',{id:'imp-v-int',text:'Integrazioni'}),E('span',{class:'sp'}),bv])];
  if(C.verificaErrore)corpo.push(E('div',{class:'imp-err',role:'alert'},[I('allarme','s'),E('span',{text:C.verificaErrore})]));
  if(C.esiti&&C.esiti.length){
    corpo.push(imp_var_tabella_esiti(C));
    corpo.push(E('div',{class:'mut',text:C.controllatoIl?'Controllo del '+data(C.controllatoIl):''}));
  }
  p.appendChild(E('div',{class:'card',role:'group','aria-labelledby':'imp-v-int'},E('div',{class:'b col'},corpo)));
}
/** Chiede al servizio la prova di ogni integrazione e mostra l'esito. Una alla volta. Ritorna una promessa che non fallisce mai. */
function imp_var_verifica(C){
  if(C.verificaInCorso)return Promise.resolve();
  C.verificaInCorso=true;C.verificaErrore='';
  imp_var_pannello(C);
  if(C.annuncio)C.annuncio.textContent='Verifica delle integrazioni in corso';
  return api('/impostazioni/variabili/stato',undefined,{senzaLogin:true,timeoutMs:30000}).then(function(d){
    C.esiti=Array.isArray(d.integrazioni)?d.integrazioni:[];C.controllatoIl=d.controllato_il||'';
    var ko=C.esiti.filter(function(x){return x.esito==='errore';}).length,ok=C.esiti.filter(function(x){return x.esito==='ok';}).length;
    if(C.annuncio)C.annuncio.textContent=ko?'Verifica finita: '+ko+(ko===1?' integrazione non funziona':' integrazioni non funzionano'):'Verifica finita: '+ok+(ok===1?' integrazione funziona':' integrazioni funzionano');
  },function(e){
    C.verificaErrore=e&&e.status===401?'La sessione è scaduta: accedi di nuovo.':'Non riesco a eseguire la verifica. '+(e&&e.message?e.message:'');
    if(C.annuncio)C.annuncio.textContent='Verifica non riuscita';
  }).then(function(){C.verificaInCorso=false;imp_var_pannello(C);});
}
/** Tempi dell'attesa del riavvio (ms): prima prova, tra una prova e l'altra, e quante prove (150 x 2 s = 5 minuti). */
function imp_var_tempi(){return {primo:3000,attesa:2000,prove:150};}
/** Dopo un salvataggio: avvisa del riavvio e aspetta il processo nuovo (cambia avvio_id; oppure il servizio è sparito e poi tornato). Una sola attesa alla volta. */
function imp_var_riavvio(C){
  if(C.attesa)return;
  var A={prove:0,giu:false};
  C.attesa=A;
  C.riavvio={titolo:'Riavvio in corso',tono:'ambra',testo:'Attendi: la pagina si aggiorna da sola.'};
  imp_var_pannello(C);
  if(C.annuncio)C.annuncio.textContent='Riavvio del servizio in corso';
  imp_var_giro(C,A);
}
function imp_var_giro(C,A){
  setTimeout(function(){
    if(C.attesa!==A)return;
    A.prove++;
    chiama('GET','/impostazioni/variabili/servizio',undefined,{senzaLogin:true,timeoutMs:4000}).then(function(d){
      if(C.attesa!==A)return;
      var nuovo=d&&d.avvio_id&&C.avvio&&d.avvio_id!==C.avvio;
      if(nuovo||(A.giu&&d&&d.avvio_id)){imp_var_riavviato(C);return;}
      imp_var_avanti(C,A);
    },function(e){
      if(C.attesa!==A)return;
      if(e&&e.status===401){
        C.attesa=null;
        C.riavvio={titolo:'Accedi di nuovo',tono:'rosso',testo:'La sessione è scaduta durante il riavvio.',azione:{testo:'Accedi',fn:function(){location.href='/dashboard/login';}}};
        imp_var_pannello(C);return;
      }
      A.giu=true;imp_var_avanti(C,A);
    });
  },A.prove===0?imp_var_tempi().primo:imp_var_tempi().attesa);
}
function imp_var_avanti(C,A){
  if(A.prove<imp_var_tempi().prove){imp_var_giro(C,A);return;}
  C.attesa=null;
  C.riavvio={titolo:'Riavvio lento',tono:'rosso',testo:'Il servizio non ha ancora risposto dopo il riavvio. Controlla di nuovo tra poco.',azione:{testo:'Controlla ora',fn:function(){C.riavvio=null;imp_var_riavvio(C);}}};
  imp_var_pannello(C);
  if(C.annuncio)C.annuncio.textContent='Il riavvio richiede più del previsto';
}
function imp_var_riavviato(C){
  C.attesa=null;
  C.riavvio={titolo:'Servizio riavviato',tono:'verde',testo:'Valori salvati in uso.'};
  imp_var_pannello(C);
  if(C.annuncio)C.annuncio.textContent='Servizio riavviato';
  return imp_var_carica(C).then(function(){return imp_var_verifica(C);});
}
function imp_var_carica(C){
  var corpo=C.corpo;
  corpo.textContent='';corpo.setAttribute('aria-busy','true');
  corpo.appendChild(E('div',{class:'sr',role:'status',text:'Caricamento delle variabili'}));
  corpo.appendChild(E('div',{class:'skel t','aria-hidden':'true'}));
  corpo.appendChild(E('div',{class:'skel b','aria-hidden':'true'}));
  return api('/impostazioni/variabili').then(function(d){
    C.voci=Array.isArray(d.voci)?d.voci:[];C.cifratura=d.cifratura!==false;
    C.avvio=d.servizio&&d.servizio.avvio_id?d.servizio.avvio_id:C.avvio||null;
    C.ripiego=d.ripiego===true;
    C.letturaDb=d.lettura_db!==false;
    imp_var_disegna(C);
    if(C.rifocalizza){C.rifocalizza=false;C.cerca.focus();}
  }).catch(function(e){
    corpo.textContent='';corpo.removeAttribute('aria-busy');
    corpo.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare le variabili. '}),e&&e.message?e.message:String(e)]),E('span',{class:'sp'}),btn('Riprova',function(){C.rifocalizza=true;imp_var_carica(C);},'sm')]));
  });
}
/** corpo: contenitore a destra del menu di Impostazioni, già creato da impostazioni(). Ritorna una promessa che non fallisce mai (gli errori sono nella pagina). */
function imp_variabili(corpo){
  var C={corpo:corpo,avanzate:false,voci:[],righe:{},cifratura:true,q:'',filtro:'tutte',chips:{},lista:null,live:null,cerca:null,rifocalizza:false,avvio:null,ripiego:false,letturaDb:true,nonSalvate:imp_var_non_salvate(),pannello:null,annuncio:null,riavvio:null,attesa:null,esiti:null,controllatoIl:'',verificaInCorso:false,verificaErrore:''};
  return imp_var_carica(C);
}
`;

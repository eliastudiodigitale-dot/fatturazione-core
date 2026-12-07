// Impostazioni > Variabili (#54.1, #58 D7 D9 D11 D15, solo owner): voci raggruppate, ricerca e filtri, editor per tipo, segreti di sola scrittura.
// Convenzioni: prefisso imp_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// I segreti non si leggono mai: il campo password è solo di scrittura, si svuota appena parte la richiesta e il valore non finisce in nessuno stato.
export const IMP_VARIABILI = String.raw`
// ---------------------------------------------------------------- Impostazioni > Variabili
function imp_var_norm(s){return String(s==null?'':s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'');}
function imp_var_filtri(){return [['tutte','Tutte'],['impostate','Impostate'],['non','Non impostate'],['segreti','Segreti']];}
/** Un segreto con la cifratura spenta ha stato sconosciuto: non è né "impostato" né "non impostato". */
function imp_var_in_filtro(v,f){
  if(f==='impostate')return v.impostata===true;
  if(f==='non')return v.impostata===false;
  if(f==='segreti')return v.segreta===true;
  return true;
}
/** Ricerca su chiave e descrizione (tutte le parole, senza maiuscole e accenti) e filtro a chip. */
function imp_var_filtra(voci,q,f){
  var t=imp_var_norm(q).split(/\s+/).filter(Boolean);
  return voci.filter(function(v){
    if(!imp_var_in_filtro(v,f))return false;
    var h=imp_var_norm(v.chiave+' '+String(v.chiave).replace(/_/g,' ')+' '+v.descrizione);
    return t.every(function(x){return h.indexOf(x)>=0;});
  });
}
function imp_var_conta(voci,f){return voci.filter(function(v){return imp_var_in_filtro(v,f);}).length;}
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
    return '';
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
  if(s==='')return 'Il valore non può essere vuoto: per tornare all’ambiente usa «Ripristina»';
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
/** Testo e tono dello stato di una voce. */
function imp_var_stato(v){
  var da=function(x){return x?' da '+x:'';};
  if(v.stato)return {testo:'Stato non disponibile: manca la chiave di cifratura',etichetta:'Non disponibile',tono:'ambra'};
  if(v.impostata)return {testo:'Impostata'+(v.impostata_il?' il '+data(v.impostata_il):'')+da(v.impostata_da),etichetta:'Impostata',tono:'verde'};
  if(v.revocata_il)return {testo:'Revocata il '+data(v.revocata_il)+da(v.revocata_da)+': vale l’ambiente',etichetta:'Revocata',tono:'rosso'};
  return {testo:'Non impostata: vale l’ambiente',etichetta:'Non impostata',tono:''};
}
/** Messaggio d'errore del servizio senza il prefisso "CHIAVE: " (la chiave è già lì accanto). */
function imp_var_msg(k,e){
  var m=e&&e.message?String(e.message):String(e);
  if(m.indexOf(k+': ')===0)m=m.slice(k.length+2);
  return m.charAt(0).toUpperCase()+m.slice(1);
}
/** La chiave in carattere a larghezza fissa, con punti di a capo dopo ogni "_" (a 320 px non esce dalla scheda). */
function imp_var_chiave(k,id){
  var c=E('code',{id:id});
  String(k).split('_').forEach(function(p,i){if(i){c.appendChild(T('_'));c.appendChild(E('wbr'));}c.appendChild(T(p));});
  return c;
}
/** Editor adatto al tipo. Ritorna {nodo, ctrl, leggi(), iniz}. cambio: richiamata a ogni modifica. */
function imp_var_controllo(v,cambio){
  var k=v.chiave,idc='imp-c-'+k,idl='imp-l-'+k,lab='imp-k-'+k+' '+idl,ctrl,nodo,leggi,iniz;
  if(v.segreta){
    ctrl=E('input',{type:'password',id:idc,autocomplete:'new-password',autocapitalize:'off',autocorrect:'off',spellcheck:'false',maxlength:'4096','data-lpignore':'true','data-1p-ignore':'true','aria-labelledby':lab,placeholder:'Scrivi il nuovo valore'});
    nodo=E('label',{class:'f'},[E('span',{id:idl,text:'Nuovo valore (sola scrittura)'}),ctrl]);
    leggi=function(){return ctrl.value;};iniz='';
  }else if(v.tipo==='booleano'){
    ctrl=E('input',{type:'checkbox',class:'sw',role:'switch',id:idc,'aria-labelledby':lab});
    ctrl.checked=v.impostata===true&&v.valore===true;
    nodo=E('label',{class:'ck'},[ctrl,E('span',{id:idl,text:'Attivo'})]);
    leggi=function(){return ctrl.checked;};iniz=ctrl.checked;
  }else if(v.tipo==='enum'){
    ctrl=sel(idc,(v.valori||[]).map(function(x){return [x,x];}),v.impostata?v.valore:'','Non impostata (vale l’ambiente)');
    ctrl.setAttribute('aria-labelledby',lab);
    nodo=E('label',{class:'f'},[E('span',{id:idl,text:'Valore'}),ctrl]);
    leggi=function(){return ctrl.value;};iniz=ctrl.value;
  }else{
    var ex={'aria-labelledby':lab,autocomplete:'off',spellcheck:'false'};
    if(v.tipo==='intero'){ex.step='1';ex.inputmode='numeric';if(v.min!=null)ex.min=String(v.min);if(v.max!=null)ex.max=String(v.max);}
    ctrl=inp(idc,v.impostata&&v.valore!=null?v.valore:'',v.tipo==='intero'?'number':v.tipo==='url'?'url':'text',ex);
    nodo=E('label',{class:'f'},[E('span',{id:idl,text:'Valore'}),ctrl]);
    leggi=function(){return ctrl.value;};iniz=ctrl.value;
  }
  ctrl.addEventListener('input',cambio);ctrl.addEventListener('change',cambio);
  ctrl.setAttribute('aria-describedby','imp-d-'+k+' imp-s-'+k+' imp-e-'+k);
  return {nodo:nodo,ctrl:ctrl,leggi:leggi,iniz:iniz};
}
/** Una riga: a sinistra chiave, descrizione e stato, a destra editor, pulsanti ed errore. Ritorna {nodo, ctrl, agg, errore, voce, occupata}. */
function imp_var_riga(C,v){
  var k=v.chiave,segreta=v.segreta===true,st=imp_var_stato(v),spento=segreta&&(C.cifratura===false||Boolean(v.stato));
  var R={voce:v,occupata:false,toccato:false};
  var errBox=E('div',{role:'alert',id:'imp-e-'+k}),acts=E('div',{class:'row w'});
  var c=imp_var_controllo(v,function(){R.toccato=true;aggiorna();});
  var url='/impostazioni/variabili/'+enc(k);
  function sporca(){
    if(segreta)return false;
    if(v.tipo==='booleano')return v.impostata===true?c.leggi()!==c.iniz:R.toccato;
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
      bs.push(btn(v.impostata?'Sostituisci':'Imposta',imposta,'pri'));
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
    imp_var_esegui(C,R,function(){return chiama('PUT',url,{valore:imp_var_valore(v,raw)});},k+' salvata');
  }
  function ripristina(){
    chiedi('Ripristinare «'+k+'»?','Il valore salvato nel portale viene tolto e la voce torna a non essere impostata: vale il valore dell’ambiente.'+(sporca()?' Le modifiche non salvate andranno perse.':''),'Ripristina',function(){
      imp_var_esegui(C,R,function(){return chiama('DELETE',url);},k+' ripristinata');
    });
  }
  // Segreti: il campo si svuota appena la richiesta è costruita (chiama serializza il corpo subito), anche se poi fallisce; il valore non passa da nessuna variabile.
  function imposta(){
    if(R.occupata||spento)return;
    var e=imp_var_errore(v,c.ctrl.value);
    if(e){c.ctrl.value='';errore(e);c.ctrl.focus();return;}
    chiedi((v.impostata?'Sostituire':'Impostare')+' «'+k+'»?',(v.impostata?'Il valore attuale viene sovrascritto e non si può recuperare. ':'')+'Il nuovo valore viene cifrato e salvato: dopo non si potrà più leggere.',v.impostata?'Sostituisci':'Imposta',function(){
      imp_var_esegui(C,R,function(){
        var e2=imp_var_errore(v,c.ctrl.value),p=e2?Promise.reject(new Error(e2)):chiama('PUT',url,{valore:c.ctrl.value});
        c.ctrl.value='';
        return p;
      },k+(v.impostata?' sostituita':' impostata'));
    });
  }
  function revoca(){
    if(R.occupata||spento)return;
    chiedi('Revocare «'+k+'»?','Il valore salvato nel portale viene sovrascritto e non si può recuperare. Per usare di nuovo il segreto dovrai inserirne uno nuovo.','Revoca',function(){
      imp_var_esegui(C,R,function(){c.ctrl.value='';return chiama('DELETE',url);},k+' revocata');
    });
  }
  c.ctrl.addEventListener('keydown',function(ev){
    if(ev.key==='Enter'&&c.ctrl.type!=='checkbox'){ev.preventDefault();if(segreta)imposta();else salva();}
  });
  R.ctrl=c.ctrl;R.agg=aggiorna;R.errore=errore;
  aggiorna();
  var info=E('div',{class:'col'},[
    E('div',{class:'row w'},[imp_var_chiave(k,'imp-k-'+k),tag(st.etichetta,st.tono),segreta?tag('Segreto'):null]),
    E('div',{id:'imp-d-'+k,text:v.descrizione}),
    E('div',{class:'mut',id:'imp-s-'+k,text:st.testo})
  ]);
  R.nodo=E('div',{class:'li',role:'group','aria-labelledby':'imp-k-'+k},E('div',{class:'sp'},E('div',{class:'campi'},[info,E('div',{class:'col'},[c.nodo,acts,errBox])])));
  return R;
}
/** Esegue la richiesta di una riga: blocca i pulsanti, poi sostituisce la riga con la risposta o mostra l'errore vicino al campo. */
function imp_var_esegui(C,R,fn,ok){
  R.occupata=true;R.errore('');R.agg();
  var p;
  try{p=fn();}catch(e){p=Promise.reject(e);}
  return p.then(function(nuova){
    R.occupata=false;
    imp_var_sostituisci(C,R,nuova);
    avviso(ok);
  },function(e){
    R.occupata=false;R.agg();
    if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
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
/** Disegna le schede dei gruppi secondo ricerca e filtro; le righe sono quelle già costruite (le modifiche non salvate restano). */
function imp_var_lista(C,annuncio){
  var vis=imp_var_filtra(C.voci,C.q,C.filtro),box=C.lista,gruppi=[],mappa=Object.create(null);
  box.textContent='';
  vis.forEach(function(v){if(!mappa[v.gruppo]){mappa[v.gruppo]=[];gruppi.push(v.gruppo);}mappa[v.gruppo].push(v);});
  gruppi.forEach(function(g,i){
    box.appendChild(E('section',{class:'card sp0','aria-labelledby':'imp-g-'+i},[
      E('div',{class:'h'},[E('span',{id:'imp-g-'+i,text:g}),E('span',{class:'sp'}),tag(String(mappa[g].length))]),
      E('div',{class:'b'},mappa[g].map(function(v){return C.righe[v.chiave];}))
    ]));
  });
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
  corpo.appendChild(E('div',{class:'card'},E('div',{class:'b col'},[
    E('div',{class:'row',role:'note'},[I('nota','s'),E('div',{text:'I valori salvati qui saranno usati dal servizio quando leggerà la configurazione dal portale; oggi vale ancora l’ambiente.'})]),
    E('div',{class:'mut',text:'I segreti si scrivono soltanto: dopo il salvataggio il valore non si può più leggere, nemmeno da qui. Si possono sostituire o revocare.'})
  ])));
  if(!C.cifratura)corpo.appendChild(E('div',{class:'card'},E('div',{class:'b row w'},[tag('Cifratura non configurata','ambra'),E('div',{text:'I segreti non si possono salvare: manca la chiave di cifratura nel Secret.'})])));
  C.lista=E('div',{class:'col'});
  C.live=E('div',{class:'sr',role:'status','aria-live':'polite'});
  corpo.appendChild(imp_var_barra(C));
  corpo.appendChild(C.live);
  corpo.appendChild(C.lista);
  imp_var_lista(C,false);
}
function imp_var_carica(C){
  var corpo=C.corpo;
  corpo.textContent='';corpo.setAttribute('aria-busy','true');
  corpo.appendChild(E('div',{class:'sr',role:'status',text:'Caricamento delle variabili'}));
  corpo.appendChild(E('div',{class:'skel t','aria-hidden':'true'}));
  corpo.appendChild(E('div',{class:'skel b','aria-hidden':'true'}));
  return api('/impostazioni/variabili').then(function(d){
    C.voci=Array.isArray(d.voci)?d.voci:[];C.cifratura=d.cifratura!==false;
    imp_var_disegna(C);
    if(C.rifocalizza){C.rifocalizza=false;C.cerca.focus();}
  }).catch(function(e){
    corpo.textContent='';corpo.removeAttribute('aria-busy');
    corpo.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare le variabili. '}),e&&e.message?e.message:String(e)]),E('span',{class:'sp'}),btn('Riprova',function(){C.rifocalizza=true;imp_var_carica(C);},'sm')]));
  });
}
/** corpo: contenitore a destra del menu di Impostazioni, già creato da impostazioni(). Ritorna una promessa che non fallisce mai (gli errori sono nella pagina). */
function imp_variabili(corpo){
  var C={corpo:corpo,voci:[],righe:{},cifratura:true,q:'',filtro:'tutte',chips:{},lista:null,live:null,cerca:null,rifocalizza:false};
  return imp_var_carica(C);
}
`;
